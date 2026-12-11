import type { AiReplier, AiResult } from '../ai/chatClient';
import { specialistById, specialistLabel, SPECIALISTS } from '../data/specialists';
import { caseForSpecialist, hubConfirmation, hubHospitals } from '../logic/hub';
import { gcsOf } from '../logic/gcs';
import { activeOrders, looksLikeOrder, mergeParsed, numbersIn, orderCaution, parseSpecialistNote } from '../logic/orders';

/** "What can we give him?", "what should we avoid?", "which drugs" - a request for orders, not an order. */
const WHAT_TO_GIVE = /\b(?:what|which)\b.*\b(?:give|drugs?|medicines?|meds|avoid|treatment|start|do)\b|\bkya (?:dein|de|dena|dijiye)\b|क्या दें/i;
/** An AI line claiming something went out - only the app may say that, from committed state. */
const CLAIMS_SENT = /\b(?:send|sending|sent|forward(?:ed|ing)?|passing|relay(?:ed|ing)?)\b.*\b(?:EMT|ER|ambulance|crew)\b/i;
/** An AI line recommending treatment (the specialists decide, not the coordinator). */
const PRESCRIBES = /\b(?:give|administer|can receive|should receive|start|recommend|IV fluids?|crystalloids?|intubat\w*|RSI|mannitol|saline|oxygen via|non-rebreather)\b/i;
import type { StoreHandle } from '../state/storeCore';
import type { HubMessage, Speaker } from '../types';
import { makeId } from '../utils/id';
import { speak } from '../voice/tts';
import { whenFloorFree } from '../voice/voiceFloor';
import { DashboardVoice, isStopCommand } from './dashboardVoice';

/**
 * Doctor's Hub - the 4th agent, in the specialists' WhatsApp group.
 *  - When the ER sends its report, the case card + a 1-2 sentence brief land in the group, and
 *    the brief is spoken on the Hub screen (once, through the cross-tab voice floor).
 *  - A specialist's voice note (tap-to-talk, Sarvam STT), text or quick-protocol chip becomes
 *    orders + do-not-give warnings: the rule-based parser always runs; the AI's extraction is
 *    added only where every number was actually said. Anything unclear is HELD and asked again.
 *  - Orders reach the EMT (card, red banner, read-out, acknowledge) and the ER strip and PDFs.
 */
export class HubEngine extends DashboardVoice {
  protected autoListen = false;
  private spokenReportAt: number | null = null;

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}) {
    super(store, 'hub', opts);
    store.subscribe((a) => {
      if (a.type === 'RESET' || a.type === 'START') this.spokenReportAt = null;
      if (a.type === 'SEND_HUB_REPORT') queueMicrotask(() => this.speakBriefIfNew());
    });
  }

  protected onEnterView(): void {
    this.speakBriefIfNew();
  }

  /** Who the presenter is replying as (chip in the composer). */
  get specialistId(): string {
    return this.store.getLocal().hubSpecialist ?? SPECIALISTS[0].id;
  }

  private speakBriefIfNew(): void {
    const r = this.store.getState().hubReport;
    if (!r || !this.owned || this.spokenReportAt === r.sentAt) return;
    this.spokenReportAt = r.sentAt;
    whenFloorFree(() => this.owned && void speak(r.brief, 'en-IN', undefined, { role: 'emt' }));
  }

  /** One voice note (tap-to-talk): the mic closes after it. */
  handleUtterance(rawText: string): void {
    const text = rawText.trim();
    if (!text) return;
    this.setSnap({ lastHeard: text, ignored: false });
    this.setMic(false);
    if (isStopCommand(text)) return;
    if (this.ignoredBackground(text, false)) return;
    void this.specialistNote(text, 'voice');
  }

  /** A specialist's note (voice / text / quick chip) -> orders to the EMT and ER. */
  async specialistNote(text: string, kind: 'voice' | 'text', specialistId = this.specialistId): Promise<void> {
    const s0 = this.store.getState();
    if (!s0.started) return;
    const doc = specialistById(specialistId) ?? SPECIALISTS[0];
    const by = specialistLabel(doc);
    const dr = `Dr. ${doc.name.split(' ').slice(-1)[0]}`;
    const noteId = makeId();
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: noteId, from: 'specialist', by, specialistId: doc.id, kind, text } });

    const det = parseSpecialistNote(text);
    // A question ("what can we give?", "can you tell...") is never treated as an order to repeat.
    const question = WHAT_TO_GIVE.test(text) || /\?\s*$/.test(text.trim()) || /^(?:what|which|how|why|when|can|could|should|is|are|do|does|tell me|kya|kaun)\b/i.test(text.trim());
    const orderLike = looksLikeOrder(text) && !question;
    let res: AiResult | null = null;
    if (this.ai.status() === 'on') {
      const ctx = {
        report: s0.hubReport,
        orders: activeOrders(s0.specialistOrders).map((o) => ({ text: o.text, by: o.by, status: o.status })),
        doNotGive: s0.doNotGive.map((d) => d.text),
        specialist: by,
        hospitals: hubHospitals(),
      };
      res = await this.thinking(this.ai.ask({ utterance: text, role: 'hub', memoryContext: '{}', context: ctx }).catch(() => null));
      if (this.store.getState().caseId !== s0.caseId) return;
    }
    // Background speech the model chose to ignore (nothing order-like was said): silence.
    if (res?.ignore && !orderLike && !det.orders.length && !det.dont.length && kind === 'voice') {
      this.silentIgnore(text, 'ai');
      return;
    }
    const parsed = mergeParsed(det, res ?? undefined, text);
    // The AI may only ask for a repeat of something that was actually ordered (no "say the drip
    // rate again?" to a question that never mentioned a drip).
    const aiRepeat = orderLike && !parsed.orders.length ? (res?.needsRepeat ?? []).filter((r) => /dose|rate|flow|angle|target/i.test(r)) : [];
    const repeat = [...new Set([...parsed.needsRepeat, ...aiRepeat])];

    if (parsed.orders.length || parsed.dont.length) {
      const st = this.store.getState();
      const ctx = { sbp: st.vitals.sbp, dbp: st.vitals.dbp, gcs: gcsOf(st.vitals), afterCpr: st.flags.includes('breathing_restored') || st.flags.includes('not_breathing') };
      const orders = parsed.orders.map((o) => ({ ...o, id: makeId(), caution: orderCaution(o.key, ctx) }));
      const dont = parsed.dont.map((d) => ({ ...d, id: makeId() }));
      this.store.dispatch({ type: 'ADD_SPECIALIST_NOTE', note: { noteId, by, specialistId: doc.id, orders, dont } });
      // The confirmation describes ONLY what was committed to the shared case (never the AI's
      // own "sending ..." line, which once announced orders that were never saved).
      const after = this.store.getState();
      const committed = after.specialistOrders.filter((o) => o.noteId === noteId && o.status !== 'superseded');
      const committedDont = after.doNotGive.filter((d) => d.noteId === noteId);
      if (committed.length || committedDont.length) {
        this.agentSay(hubConfirmation(doc.id, committed, committedDont), 'orders', committed.map((o) => o.id), noteId);
        if (repeat.length) this.agentSay(`${dr}, I still need ${repeat[0]} — say it once more? I have held that one back.`);
        return;
      }
    }
    if (repeat.length) {
      this.agentSay(`${dr}, I need ${repeat[0]} — say it once more? Nothing has gone to the ambulance yet.`);
      return;
    }
    if (orderLike) {
      this.agentSay(`${dr}, I didn't capture an order — say the drug, dose and route. Nothing has gone to the ambulance yet.`);
      return;
    }
    // A question. The agent coordinates - it never prescribes: "what can we give?" gets the case
    // facts and a prompt for the specialist's own order.
    if (WHAT_TO_GIVE.test(text)) {
      this.agentSay(caseForSpecialist(this.store.getState(), dr));
      return;
    }
    const known = [...numbersIn(JSON.stringify(s0.hubReport ?? {})), ...numbersIn(text)];
    const ok = res?.reply && numbersIn(res.reply).every((n) => known.includes(n)) && !CLAIMS_SENT.test(res.reply) && !PRESCRIBES.test(res.reply);
    this.agentSay(ok ? res!.reply : `${dr}, say the drug, dose and route, or tap a quick protocol — I'll send it to the EMT and ER.`);
  }

  /** Agent line in the group; spoken only on the Hub screen. */
  private agentSay(text: string, kind: HubMessage['kind'] = 'text', orderIds?: string[], noteId?: string): void {
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: makeId(), from: 'agent', kind, text, orderIds, ...(noteId ? { noteId } : {}) } });
    if (this.owned) void speak(text, 'en-IN', undefined, { role: 'emt' });
  }

  protected speaker(): Speaker {
    return 'er';
  }
}

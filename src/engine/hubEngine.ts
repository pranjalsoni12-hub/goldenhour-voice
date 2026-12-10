import type { AiReplier, AiResult } from '../ai/chatClient';
import { specialistById, specialistLabel, SPECIALISTS } from '../data/specialists';
import { hubConfirmation, hubHospitals } from '../logic/hub';
import { activeOrders, mergeParsed, numbersIn, parseSpecialistNote } from '../logic/orders';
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
    this.setSnap({ lastHeard: text });
    this.setMic(false);
    if (isStopCommand(text)) return;
    void this.specialistNote(text, 'voice');
  }

  /** A specialist's note (voice / text / quick chip) -> orders to the EMT and ER. */
  async specialistNote(text: string, kind: 'voice' | 'text', specialistId = this.specialistId): Promise<void> {
    const s0 = this.store.getState();
    if (!s0.started) return;
    const doc = specialistById(specialistId) ?? SPECIALISTS[0];
    const by = specialistLabel(doc);
    const noteId = makeId();
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: noteId, from: 'specialist', by, specialistId: doc.id, kind, text } });

    const det = parseSpecialistNote(text);
    let res: AiResult | null = null;
    if (this.ai.status() === 'on') {
      const ctx = {
        report: s0.hubReport,
        orders: activeOrders(s0.specialistOrders).map((o) => ({ text: o.text, by: o.by, status: o.status })),
        doNotGive: s0.doNotGive.map((d) => d.text),
        specialist: by,
        hospitals: hubHospitals(),
      };
      res = await this.ai.ask({ utterance: text, role: 'hub', memoryContext: '{}', context: ctx }).catch(() => null);
      if (this.store.getState().caseId !== s0.caseId) return;
    }
    const parsed = mergeParsed(det, res ?? undefined, text);
    const repeat = [...new Set([...parsed.needsRepeat, ...(res?.needsRepeat ?? []).filter((r) => !parsed.orders.length || /dose|rate|flow|angle|target/i.test(r))])];

    if (parsed.orders.length || parsed.dont.length) {
      const orders = parsed.orders.map((o) => ({ ...o, id: makeId() }));
      const dont = parsed.dont.map((d) => ({ ...d, id: makeId() }));
      this.store.dispatch({ type: 'ADD_SPECIALIST_NOTE', note: { noteId, by, specialistId: doc.id, orders, dont } });
      const scripted = hubConfirmation(doc.id, orders, dont);
      // The AI's confirmation only if every number in it was said or is already on screen.
      const known = new Set([...numbersIn(text), ...numbersIn(JSON.stringify(s0.hubReport ?? {}))]);
      const ai = res?.reply && numbersIn(res.reply).every((n) => known.has(n)) && /\b(?:EMT|ER|ambulance)\b/i.test(res.reply) ? res.reply : null;
      this.agentSay(ai ?? scripted, 'orders', orders.map((o) => o.id));
      if (repeat.length) this.agentSay(`${doc.name.split(' ').slice(-1)[0] ? `Dr. ${doc.name.split(' ').slice(-1)[0]}, ` : ''}say ${repeat[0]} again? I have held it back.`);
      return;
    }
    if (repeat.length) {
      this.agentSay(`Dr. ${doc.name.split(' ').slice(-1)[0]}, say ${repeat[0]} again? Nothing has gone to the ambulance yet.`);
      return;
    }
    // A question or remark: the AI's answer if grounded, else a clear prompt.
    const answer = res?.reply && numbersIn(res.reply).every((n) => numbersIn(JSON.stringify(s0.hubReport ?? {})).includes(n) || numbersIn(text).includes(n)) ? res.reply : null;
    this.agentSay(answer ?? 'No order heard — say the drug, dose and route, or tap a quick protocol.');
  }

  /** Agent line in the group; spoken only on the Hub screen. */
  private agentSay(text: string, kind: HubMessage['kind'] = 'text', orderIds?: string[]): void {
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: makeId(), from: 'agent', kind, text, orderIds } });
    if (this.owned) void speak(text, 'en-IN', undefined, { role: 'emt' });
  }

  protected speaker(): Speaker {
    return 'er';
  }
}

import type { AiReplier, AiResult } from '../ai/chatClient';
import { specialistById, specialistLabel, SPECIALISTS } from '../data/specialists';
import { buildHubReport, caseForSpecialist, HUB_SEND_CLAIM, hubBrief, hubConfirmation, hubHospitals, liveCase, NO_CASE_LINE } from '../logic/hub';
import { isBareHearingCheck } from '../logic/keywords';
import { gcsOf } from '../logic/gcs';
import { activeOrders, isNonDrugWord, looksLikeOrder, mergeParsed, numbersIn, orderCaution, parseSpecialistNote, type ParsedNote } from '../logic/orders';
import type { StoreHandle } from '../state/storeCore';
import type { HubMessage, SharedState, Speaker } from '../types';
import { makeId } from '../utils/id';
import { formatTime } from '../utils/time';
import { speak } from '../voice/tts';
import { whenFloorFree } from '../voice/voiceFloor';
import { DashboardVoice, isStopCommand } from './dashboardVoice';

/** "What can we give him?", "what should we avoid?", "which drugs" - a request for orders, not an order. */
const WHAT_TO_GIVE = /\b(?:what|which)\b.*\b(?:give|drugs?|medicines?|meds|avoid|treatment|start|do|suggest|contraindications?)\b|\bkya (?:dein|de|dena|dijiye)\b|क्या दें/i;
/** An AI line claiming something went out - only the app may say that, from committed state. */
const CLAIMS_SENT = /\b(?:send|sending|sent|forward(?:ed|ing)?|passing|relay(?:ed|ing)?)\b.*\b(?:EMT|ER|ambulance|crew)\b/i;
/** An AI line recommending treatment (the specialists decide, not the coordinator). */
const PRESCRIBES = /\b(?:give|administer|can receive|should receive|start|recommend|IV fluids?|crystalloids?|intubat\w*|RSI|mannitol|saline|oxygen via|non-rebreather)\b/i;
/** An AI line acknowledging an order the app did NOT commit ("Leg elevation noted" in a live test). */
const CLAIMS_TAKEN = /\b(?:noted|added|captured|logged|recorded|got it|will do|done|updated|marked)\b/i;
/** "Can you send it to the ambulance?", "I already told you the doses" - a status request. */
/**
 * Conversation, not an order: "is there a patient?", "do you have patient information?", "brief
 * me", "what are the injuries?", "what's the status?" (a live test answered each with "say the
 * drug, dose and route").
 */
const CASE_ASK =
  /\b(?:is there|any|do you have|have you got|got)\b[^?]{0,40}\b(?:patients?|cases?|emergenc(?:y|ies))\b|\bpatient'?s? (?:info(?:rmation)?|details|condition|status)\b|\bbrief me\b|\bwhat(?:'s| is| are)? (?:the )?(?:status|situation|case|update)\b|\bwhat (?:are the )?injur|\binjur(?:y|ies)\b[^.]*\?|\bupdate me\b|\bwho is (?:the )?patient\b|मरीज़|मरीज|kya hua/i;

const STATUS_ASK = /\b(?:send|sent|forward|tell|pass)\b.*\b(?:ambulance|emt|crew|er|them)\b|\balready (?:told|said|gave|given)\b|\bwhy (?:aren ?t|are not|don ?t|didn ?t|is it not)\b|\bdid (?:you|it) (?:send|go)\b/i;

interface PendingItem {
  /** Display name of the drug whose dose was asked for ("Metoprolol"). */
  name: string;
}

/**
 * Doctor's Hub - the specialist trauma consult, hands-free like the EMT and ER screens.
 *  - When the ER sends its report, the case + a 1-2 sentence brief is spoken on the Hub screen.
 *  - A specialist's speech (or text / quick protocol) becomes orders + do-not-give warnings: the
 *    rule-based parser always runs (misheard drug names such as "metaprolol" / "metabolo" are
 *    corrected); the AI is asked only when the rules found nothing, and its extraction is kept
 *    only where every number and the drug itself were actually said.
 *  - Never a loop: a dose is asked for ONCE; a following "dose is 30 drops per minute" completes
 *    that drug; a second miss sends the drug flagged "dose to confirm by phone".
 *  - Never a false status: "nothing has gone" only when nothing ever went; a re-stated order that
 *    is already with the EMT is answered with its live status (acknowledged / started).
 */
export class HubEngine extends DashboardVoice {
  private spokenReportAt: number | null = null;
  private pendingItem: PendingItem | null = null;

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}) {
    super(store, 'hub', opts);
    store.subscribe((a) => {
      if (a.type === 'RESET' || a.type === 'START') {
        this.spokenReportAt = null;
        this.pendingItem = null;
      }
      if (a.type === 'SEND_HUB_REPORT') queueMicrotask(() => this.speakBriefIfNew());
    });
  }

  protected onEnterView(): void {
    this.speakBriefIfNew();
  }

  /** Who the presenter is speaking as ("Speaking as Dr. Arvind Nair ▾"). */
  get specialistId(): string {
    return this.store.getLocal().hubSpecialist ?? SPECIALISTS[0].id;
  }

  private speakBriefIfNew(): void {
    const r = this.store.getState().hubReport;
    if (!r || !this.owned || this.spokenReportAt === r.sentAt) return;
    this.spokenReportAt = r.sentAt;
    whenFloorFree(() => this.owned && void speak(r.brief, 'en-IN', undefined, { role: 'emt' }));
  }

  handleUtterance(rawText: string): void {
    const text = rawText.trim();
    if (!text) return;
    this.setSnap({ lastHeard: text, ignored: false });
    if (isStopCommand(text)) {
      this.pauseByVoice();
      return;
    }
    // No case at all yet: a hearing check or a case question still gets an honest answer.
    if (!this.store.getState().started && (isBareHearingCheck(text) || CASE_ASK.test(text))) {
      if (this.owned) void speak(NO_CASE_LINE, 'en-IN', undefined, { role: 'emt' });
      return;
    }
    if (!this.store.getState().started) return;
    if (this.ignoredBackground(text, this.pendingItem !== null)) return;
    this.turnGen += 1;
    this.beginTurn();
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

    // "Dose is 30 drops per minute" right after "I need the Metoprolol dose": THAT drug's dose.
    let parseText = text;
    let det = parseSpecialistNote(text);
    const pending = this.pendingItem;
    if (pending && /\d/.test(text) && !det.orders.length) {
      const joined = parseSpecialistNote(`give ${pending.name} ${text}`);
      if (joined.orders.length) {
        det = { ...joined, dont: [...joined.dont, ...det.dont] };
        parseText = `${pending.name} ${text}`;
      }
    }
    // A question ("what can we give?", "can you tell...") is never treated as an order to repeat.
    const question = WHAT_TO_GIVE.test(text) || /\?\s*$/.test(text) || /^(?:what|which|how|why|when|can|could|should|is|are|do|does|tell me|kya|kaun)\b/i.test(text);
    const found = det.orders.length > 0 || det.dont.length > 0;
    const orderLike = found || (looksLikeOrder(parseText) && !question);
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: noteId, from: 'specialist', by, specialistId: doc.id, kind, text } });

    // Conversation (hearing check, "is there a patient?", "brief me", status, injuries): answered
    // from the live case at once - never forced through the order parser.
    if (!found && !orderLike) {
      const conv = this.conversation(text, dr);
      if (conv) {
        this.agentSay(conv);
        return;
      }
    }

    let res: AiResult | null = null;
    // Zero-LLM fast path: a clear order is committed at once; the AI only helps when the rules
    // found nothing.
    if (this.ai.status() === 'on' && !found) {
      const ctx = {
        // The live case even before the ER escalates (the AI told a specialist "I do not have
        // patient information" mid-emergency because only the ER's report was sent).
        report: s0.hubReport ?? (liveCase(s0) ? buildHubReport(s0) : null),
        orders: activeOrders(s0.specialistOrders).map((o) => ({ text: o.text, by: o.by, status: o.status })),
        doNotGive: s0.doNotGive.map((d) => d.text),
        specialist: by,
        hospitals: hubHospitals(),
      };
      res = await this.thinking(this.ai.ask({ utterance: text, role: 'hub', memoryContext: '{}', context: ctx }).catch(() => null));
      if (this.store.getState().caseId !== s0.caseId) return;
      if (res?.ignore && !orderLike) {
        this.silentIgnore(text, 'ai');
        return;
      }
    }
    const parsed: ParsedNote = mergeParsed(det, res && !res.ignore ? res : undefined, parseText);
    // The AI may only ask for a repeat of something that was actually ordered.
    const aiRepeat =
      orderLike && !parsed.orders.length
        ? (res?.needsRepeat ?? []).filter((r) => /dose|rate|flow|angle|target/i.test(r) && !isNonDrugWord(/^the (.+?) (?:dose|rate|flow)/i.exec(r)?.[1] ?? ''))
        : [];
    const repeat = [...new Set([...parsed.needsRepeat, ...aiRepeat])];

    if (parsed.orders.length || parsed.dont.length) {
      const st = this.store.getState();
      // Already with the EMT exactly as said: answer with its live status, never re-send.
      const active = activeOrders(st.specialistOrders);
      const already = parsed.orders.filter((o) => active.some((a) => a.key === o.key && a.text === o.text));
      const freshOrders = parsed.orders.filter((o) => !already.includes(o));
      const freshDont = parsed.dont.filter((d) => !st.doNotGive.some((x) => x.key === d.key));
      if (!freshOrders.length && !freshDont.length) {
        this.pendingItem = null;
        this.agentSay(`${dr}, already with the EMT: ${this.statusOf(already.map((o) => o.key), st, !already.length)}.`);
        return;
      }
      const ctx = {
        sbp: st.vitals.sbp,
        dbp: st.vitals.dbp,
        gcs: gcsOf(st.vitals),
        afterCpr: st.flags.includes('breathing_restored') || st.flags.includes('not_breathing'),
        headInjury: st.flags.includes('suspected_head_injury'),
      };
      const orders = freshOrders.map((o) => ({ ...o, id: makeId(), caution: orderCaution(o.key, ctx) }));
      const dont = freshDont.map((d) => ({ ...d, id: makeId() }));
      this.store.dispatch({ type: 'ADD_SPECIALIST_NOTE', note: { noteId, by, specialistId: doc.id, orders, dont } });
      // The confirmation describes ONLY what was committed to the shared case.
      const after = this.store.getState();
      const committed = after.specialistOrders.filter((o) => o.noteId === noteId && o.status !== 'superseded');
      const committedDont = after.doNotGive.filter((d) => d.noteId === noteId);
      if (committed.length || committedDont.length) {
        if (pending && committed.some((o) => o.text.toLowerCase().startsWith(pending.name.toLowerCase()))) this.pendingItem = null;
        this.agentSay(hubConfirmation(doc.id, committed, committedDont), 'orders', committed.map((o) => o.id), noteId);
        if (repeat.length) this.askRepeat(dr, repeat[0], true);
        return;
      }
    }
    if (repeat.length) {
      this.askRepeat(dr, repeat[0], false);
      return;
    }
    if (orderLike) {
      this.agentSay(`${dr}, I didn't capture an order — say the drug, dose and route.${this.sentTail()}`);
      return;
    }
    // "Can you send it to the ambulance?" / "I already told you": the live status, not a menu.
    if (STATUS_ASK.test(text)) {
      const st = this.store.getState();
      const have = activeOrders(st.specialistOrders);
      const need = this.pendingItem ? ` I still need the ${this.pendingItem.name} dose with its unit, for example "30 drops per minute".` : '';
      this.agentSay(
        have.length || st.doNotGive.length
          ? `${dr}, the EMT has: ${this.statusOf(have.map((o) => o.key), st, true)}.${need}`
          : `${dr}, nothing has gone to the ambulance yet — say the drug, dose and route.`,
      );
      return;
    }
    // A question. The agent coordinates - it never prescribes.
    if (WHAT_TO_GIVE.test(text)) {
      this.agentSay(caseForSpecialist(this.store.getState(), dr));
      return;
    }
    const known = [...numbersIn(JSON.stringify(s0.hubReport ?? {})), ...numbersIn(text)];
    const ok =
      res?.reply &&
      numbersIn(res.reply).every((n) => known.includes(n)) &&
      !CLAIMS_SENT.test(res.reply) &&
      !HUB_SEND_CLAIM.test(res.reply) &&
      !PRESCRIBES.test(res.reply) &&
      !CLAIMS_TAKEN.test(res.reply);
    if (ok) {
      this.agentSay(res!.reply);
      return;
    }
    // Never the same prompt twice in a row - that is how the order loop sounded.
    const prompt = `${dr}, say the drug, dose and route, or tap a quick protocol — I'll send it to the EMT and ER.`;
    this.agentSay(this.lastAgentLine() === prompt ? `Go ahead, ${dr} — I'm listening.` : prompt);
  }

  private lastAgentLine(): string | null {
    const m = this.store.getState().hubMessages;
    for (let i = m.length - 1; i >= 0; i--) if (m[i].from === 'agent') return m[i].text ?? null;
    return null;
  }

  /** Hearing check / case questions, answered from the live case (or honestly: none yet). */
  private conversation(text: string, dr: string): string | null {
    const s = this.store.getState();
    if (isBareHearingCheck(text)) return `Yes, I can hear you clearly, ${dr}.${liveCase(s) && !this.lastAgentLine() ? ` ${this.caseLine(s)}` : ''}`;
    if (!CASE_ASK.test(text)) return null;
    if (!liveCase(s)) return NO_CASE_LINE;
    return `${dr}, ${this.caseLine(s)}`;
  }

  private caseLine(s: SharedState): string {
    const r = s.hubReport ?? buildHubReport(s);
    const brief = hubBrief(s, r);
    return s.hubReport ? brief : `${brief} Live from the 108 call — the ER has not escalated yet.`;
  }

  /**
   * Ask for a missing dose ONCE. The second miss for the same drug never asks again: the drug is
   * sent flagged "dose to confirm by phone" (a live test asked "say the dose again" 3 times).
   */
  private askRepeat(dr: string, what: string, partlySent: boolean): void {
    const raw = /^the (.+?) (?:dose|rate|flow)/i.exec(what)?.[1] ?? null;
    const name = raw && !isNonDrugWord(raw) ? raw : null; // never "Give - dose to confirm by phone"
    if (name && this.pendingItem?.name.toLowerCase() === name.toLowerCase()) {
      this.pendingItem = null;
      const noteId = makeId();
      const doc = specialistById(this.specialistId) ?? SPECIALISTS[0];
      this.store.dispatch({
        type: 'ADD_SPECIALIST_NOTE',
        note: {
          noteId,
          by: specialistLabel(doc),
          specialistId: doc.id,
          orders: [{ id: makeId(), key: name.toLowerCase(), text: `${name} — dose to confirm by phone`, caution: `dose not captured — confirm with ${dr} by phone` }],
          dont: [],
        },
      });
      this.agentSay(`${dr}, I've sent ${name} to the EMT with the dose to confirm by phone — I won't ask again.`, 'orders', undefined, noteId);
      return;
    }
    if (name) this.pendingItem = { name };
    this.agentSay(`${dr}, I need ${what} — say it once more?${partlySent ? ' The rest has gone to the EMT.' : this.sentTail()}`);
  }

  /** " Nothing has gone to the ambulance yet." only when that is true. */
  private sentTail(): string {
    const st = this.store.getState();
    const have = activeOrders(st.specialistOrders);
    if (!have.length && !st.doNotGive.length) return ' Nothing has gone to the ambulance yet.';
    return ` Nothing new sent — the EMT already has ${this.statusOf(have.map((o) => o.key), st, true)}.`;
  }

  /** "Metoprolol — 30 drops/min · acknowledged 14:47; NO antibiotics" */
  private statusOf(keys: readonly string[], st: SharedState, withDont = false): string {
    const orders = activeOrders(st.specialistOrders).filter((o) => keys.includes(o.key));
    const parts = orders.map(
      (o) => `${o.text}${o.status === 'started' && o.startedAt ? ` · started ${formatTime(o.startedAt)}` : o.ackAt ? ` · acknowledged ${formatTime(o.ackAt)}` : ` · sent ${formatTime(o.at)}`}`,
    );
    if (withDont) parts.push(...st.doNotGive.map((d) => d.text));
    return parts.slice(0, 4).join('; ');
  }

  /** Agent line in the consult; spoken only on the Hub screen. */
  private agentSay(text: string, kind: HubMessage['kind'] = 'text', orderIds?: string[], noteId?: string): void {
    this.store.dispatch({ type: 'HUB_MESSAGE', message: { id: makeId(), from: 'agent', kind, text, orderIds, ...(noteId ? { noteId } : {}) } });
    if (this.owned) void speak(text, 'en-IN', undefined, { role: 'emt' });
  }

  protected speaker(): Speaker {
    return 'er';
  }
}

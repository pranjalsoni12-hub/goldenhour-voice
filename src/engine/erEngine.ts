import { formatTime } from '../utils/time';
import { buildAiContext } from '../ai/aiContext';
import type { AiReplier, AiResult } from '../ai/chatClient';
import { clinicalReplyOk } from '../ai/guards';
import { buildMemoryContext } from '../memory/incidentMemory';
import { answerClinicalQuestion, isQuestion, recommendedDiversion, spokenHospital } from '../logic/clinicalQa';
import { briefingKey, divertTarget, erBriefing, hasReferVerb, hospitalNamed, hospitalOptions, hospitalOptionsReply, isNegatedCommand, negatedCommandReply, parseErCommand, routeSecondsTo, type ErCommand } from '../logic/erBrief';
import { DOOR_TARGETS, homeHospital, isReadinessGapQuestion, parseDoorTarget, readinessGapAnswer, referredAway } from '../logic/erHome';
import { triageForState } from '../logic/triage';
import { buildHubReport, HUB_SEND_CLAIM, isHubRequest } from '../logic/hub';
import { isConfirm } from '../logic/keywords';
import { buildReadiness, parseReadinessCommand } from '../logic/readiness';
import { capabilityGaps, destinationOf } from '../logic/referral';
import { hospitalById } from '../data/hospitals';
import type { StoreHandle } from '../state/storeCore';
import type { Speaker } from '../types';
import { isStopCommand } from './dashboardVoice';
import { EmtEngine } from './emtEngine';
import { isLowConfidence } from './micState';

/** Short spoken names for the readiness checklist items. */
const READINESS_NAME: Record<string, string> = {
  bay: 'the resus bay',
  team: 'the trauma team',
  airway: 'the airway tray',
  resus: 'the defibrillator',
  blood: 'blood',
  txa: 'TXA',
  ct: 'CT',
  cspine: 'the C-spine team',
  xray: 'X-ray',
  ecg: 'the ECG',
};

const BRIEF_REQUEST = /\b(?:brief me|briefing|summary|summari[sz]e|recommend|recommendation|what do you (?:suggest|recommend)|what should (?:we|i) do|repeat that|say that again)\b/;

/**
 * Hands-free ER on-duty doctor assistant (en-IN), on the ER Trauma Bay screen:
 *  - proactively briefs on opening the screen and on every critical update from the ambulance,
 *    advising Accept or Divert from the capability check (capabilityGaps / rankDiversions);
 *  - "accept" / "divert" / "refer to Electronic City" act at once - but questions ("why should we
 *    divert?") and negations ("don't divert") are answered instead, never executed;
 *  - vitals / ABCDE updates use the same parsers as the EMT (logged as "ER Doctor");
 *  - "stop" / "mute" pauses, exactly like the EMT screen.
 */
/** The doctor was talking about admitting / keeping the patient (an AI "accept" may then be asked about). */
const ADMIT_TALK = /\b(?:accept|admit|admission|keep|take (?:him|her|the patient|it)|bed|here)\b|भर्ती|रख/i;

/** "Did you send the report?", "has it been sent?" - a status question, not a send command. */
const HUB_STATUS_Q = /\b(?:did|have|has|was|is)\b[^.]*\b(?:sent|gone|received)\b|\bdid (?:you|it) send\b/i;

export class ErEngine extends EmtEngine {
  protected notifiesEr = false; // the doctor is the ER
  private lastBriefKey: string | null = null;
  /** Case for which the "check readiness, then accept or refer" prompt was given. */
  private readinessPrompted: string | null = null;

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}) {
    super(store, opts, 'er');
    store.subscribe((a) => {
      if (a.type === 'RESET' || a.type === 'START') this.lastBriefKey = null;
      // Options read out earlier are stale once the destination is decided or the case changes.
      if (['RESET', 'START', 'DIVERT', 'ACCEPT_PATIENT'].includes(a.type) && store.getLocal().erOptions) store.setLocal({ erOptions: null });
      // A critical change in the ambulance: tell the doctor now, with a fresh recommendation.
      // The update already states its vital and trend: the briefing after it does not repeat SpO2.
      if (a.type === 'ER_UPDATE') {
        // An urgent update is a discrete event: always announced, never de-duplicated away.
        if (a.critical) this.brief({ prefix: `Urgent update from the ambulance: ${a.text}.`, spo2: !/spo2/i.test(a.text), force: true });
        else this.brief();
        return;
      }
      // A spoken trend is always followed by its own ER_UPDATE (possibly as a separate message
      // from another tab): that update drives the briefing, so it is never pre-empted here.
      if (a.type === 'SAVE_VITALS' && a.trend) return;
      // New findings or confirmed vitals: brief again only if what the doctor should hear changed.
      if (a.type === 'ADD_FLAGS' || a.type === 'CONFIRM_VITALS' || a.type === 'SAVE_VITALS') queueMicrotask(() => this.brief());
    });
  }

  protected speaker(): Speaker {
    return 'er';
  }

  protected onEnterView(): void {
    this.brief();
  }

  /**
   * Speak the briefing on this screen when something worth hearing changed (or when asked).
   * Returns true if it spoke.
   */
  brief(opts: { force?: boolean; prefix?: string; spo2?: boolean } = {}): boolean {
    const s = this.store.getState();
    if (!this.owned || !s.started) return false;
    if (!opts.force && !s.erAlert && !s.flags.length) return false; // nothing to brief yet
    const key = briefingKey(s);
    if (!opts.force && key === this.lastBriefKey) return false;
    this.lastBriefKey = key;
    // A critical incoming patient: once per case, point the doctor at the readiness list before
    // the accept / refer decision.
    let tail = '';
    const text0 = opts.prefix ? '' : erBriefing(s);
    if (!opts.prefix && !/\bready\b/i.test(text0) && s.caseId && this.readinessPrompted !== s.caseId && triageForState(s).level === 'RED' && !s.erDecision.acceptedHospitalId && !s.referral) {
      this.readinessPrompted = s.caseId;
      tail = ' Check the readiness list, then accept or refer.';
    }
    // Proactive briefings carry exact numbers: never held back for (or re-worded by) the AI.
    this.uncaptured(() => this.reply(`${opts.prefix ? `${opts.prefix} ${erBriefing(s, { spo2: opts.spo2 })}` : erBriefing(s)}${tail}`, { protect: !opts.prefix }));
    return true;
  }

  handleUtterance(rawText: string, confidence = 1): void {
    const text = rawText.trim();
    if (!text) return;
    this.setSnap({ lastHeard: text, ignored: false });
    if (!this.store.getState().started) {
      // No active case: only "stop" does anything (no replies to background chatter).
      if (isStopCommand(text)) this.pauseByVoice();
      return;
    }
    if (isStopCommand(text)) {
      this.logHuman('er', text);
      this.pauseByVoice();
      return;
    }
    // "Okay." / "So here we go." / a boarding call / a Telugu-script transcript: silence (a live
    // test answered each with "To admit here, say accept patient…").
    if (this.ignoredBackground(text, Object.keys(this.store.getState().pendingVitals).length > 0)) return;
    this.logHuman('er', text);
    if (isLowConfidence(confidence)) {
      this.replyOnce("Sorry, I didn't catch that. Say accept, refer, or brief me.");
      return;
    }

    this.turnGen += 1;
    this.beginTurn();
    const s = this.store.getState();
    if (this.answerHearingCheck(text)) return;
    if (this.handleUndo(text)) return; // "undo" is never an accept / divert command
    // "What is missing from hospital readiness?" / "why should we refer?": the missing
    // capabilities here and the nearest capable hospital - never the available list.
    if (isReadinessGapQuestion(text)) {
      this.reply(readinessGapAnswer(s));
      return;
    }
    // "Send report to Doctor's Hub" / "escalate to specialists": the same as the button - and
    // "refer to Electronic City AND send the report to the Hub" does both, in that order.
    // A polite request is still a request: "Yeah, can you please also send the report to the
    // Doctor's hub?" (a live test treated it as a question and nothing was sent). Only "did you /
    // has it been sent?" is a status question.
    if (isHubRequest(text) && !isNegatedCommand(text) && isQuestion(text) && HUB_STATUS_Q.test(text)) {
      const r = s.hubReport;
      this.reply(r ? `Yes — sent to Doctor's Hub at ${formatTime(r.sentAt)}.` : 'Not yet — say "send the report to Doctor\'s Hub".');
      return;
    }
    if (isHubRequest(text) && !isNegatedCommand(text)) {
      if (hasReferVerb(text)) {
        this.referAndSendToHub(text);
        return;
      }
      this.sendHubReport();
      return;
    }
    const cmd = parseErCommand(text, s, this.store.getLocal().erOptions?.ids[0]);
    // "triage done", "OT ready", "CT ready": door-to targets; "airway tray ready", "CT and blood
    // ready", "we're ready": readiness ticks (a CT tick moves both). Instant and scripted.
    if (!cmd && this.handleDoorAndReadiness(text)) return;
    // "Pure battery ready" (misheard "airway tray ready"): ask which item - never invent a tick.
    if (!cmd && /\bready\b|तैयार|रेडी/i.test(text) && !isQuestion(text)) {
      this.reply('Which item is ready — airway tray, resus bay, blood or CT?');
      return;
    }
    if (this.ai.status() === 'on') {
      this.erAiTurn(text, cmd);
      return;
    }
    if (cmd) {
      this.execute(cmd);
      return;
    }
    if (isNegatedCommand(text)) {
      this.reply(negatedCommandReply(text, s));
      return;
    }
    if (this.handleClinicalUpdate(text)) return;
    if (isConfirm(text) && Object.keys(s.pendingVitals).length) {
      this.confirm();
      return;
    }
    if (BRIEF_REQUEST.test(text.toLowerCase())) {
      this.brief({ force: true });
      return;
    }
    const answer = answerClinicalQuestion(text, s, 'er');
    if (answer) {
      this.reply(answer);
      return;
    }
    this.fallback();
  }

  /**
   * AI turn for the doctor. Exact commands ("divert", "keep same") and vitals still apply at
   * once, with their replies held back; otherwise the AI's command is applied after the same
   * guards (a question or a negation never accepts or diverts; "find" only reads options). The
   * AI's own words are spoken when they pass the checks AND match what actually happened.
   */
  private erAiTurn(text: string, cmd: ErCommand | null): void {
    const s = this.store.getState();
    if (BRIEF_REQUEST.test(text.toLowerCase())) {
      this.brief({ force: true }); // a proactive briefing: exact numbers, never re-worded
      return;
    }
    if (isConfirm(text) && Object.keys(s.pendingVitals).length) {
      this.confirm();
      return;
    }
    const gen = this.turnGen;
    const caseId = s.caseId;
    const done: { executed: ErCommand['type'] | null; fell: boolean } = { executed: null, fell: false };
    const script = this.captured(() => {
      if (cmd) {
        this.execute(cmd);
        done.executed = cmd.type;
        return;
      }
      if (isNegatedCommand(text)) {
        this.reply(negatedCommandReply(text, s));
        return;
      }
      if (this.handleClinicalUpdate(text)) return;
      const answer = answerClinicalQuestion(text, s, 'er');
      if (answer) this.reply(answer);
      else {
        done.fell = true;
        this.fallback();
      }
    });
    // Zero-LLM fast path: a command, a clinical update or a live-state answer is spoken now; the
    // AI is only asked when the script had nothing to say.
    if (!done.fell) {
      this.replay(script);
      return;
    }
    const ctx = buildAiContext(this.store.getState(), { role: 'er', plannedInstruction: script.join(' ') || undefined, erOptions: this.store.getLocal().erOptions });
    void this.thinking(this.ai.ask({ utterance: text, role: 'er', memoryContext: buildMemoryContext(this.store.getState(), { role: 'er' }), context: ctx }).catch(() => null))
      .then((res) => {
        if (this.store.getState().caseId !== caseId || this.turnGen !== gen) return;
        this.finishErTurn(res, { text, script, ctx, executed: done.executed });
      });
  }

  private finishErTurn(res: AiResult | null, t: { text: string; script: string[]; ctx: Record<string, unknown>; executed: ErCommand['type'] | null }): void {
    let { script, executed } = t;
    // Background speech the model chose to ignore: silence, nothing changes.
    if (res?.ignore && !executed) {
      this.silentIgnore(t.text, 'ai');
      return;
    }
    if (res?.command === 'hub' && !executed && /\b(?:hub|specialists?|escalate|neuro ?surgeon|consult)\b|हब|स्पेशलिस्ट/i.test(t.text) && !isNegatedCommand(t.text) && !isQuestion(t.text)) {
      this.sendHubReport();
      return;
    }
    const aiAction = res?.command === 'accept' || res?.command === 'divert' || res?.command === 'find' ? res.command : null;
    // A divert only from what the doctor actually said: a refer verb or a hospital from the known
    // list ("Esco Airport" moved the patient in a live test). Otherwise ask, change nothing.
    if (res && aiAction === 'divert' && !executed && !hasReferVerb(t.text) && !hospitalNamed(t.text) && !this.store.getLocal().erOptions) {
      const s = this.store.getState();
      const rec = recommendedDiversion(s) ?? hospitalById(res.targetHospitalId ?? null);
      this.replyOnce(rec ? `Did you mean refer to ${spokenHospital(rec)}? Say "refer" to confirm.` : 'Which hospital should I refer to?');
      return;
    }
    // Accept only when the doctor said it (the explicit phrases are parsed before the AI): an AI
    // "accept" from test talk once locked the bay at a hospital without neurosurgery.
    if (res && aiAction === 'accept' && !executed) {
      // Only when the doctor was talking about admitting at all - "Okay." / "So here we go." got
      // this line twice in a live test. Anything else is side talk: silence.
      if (ADMIT_TALK.test(t.text)) this.replyOnce('To admit here, say "accept patient" — or say "refer" to send the patient on.');
      else this.silentIgnore(t.text, 'ai');
      return;
    }
    if (res && aiAction && !executed && this.store.getState().started) {
      // G4 on AI output: questions and negations are answered, never executed.
      const blocked = isQuestion(t.text) || isNegatedCommand(t.text);
      if (!blocked) {
        const s = this.store.getState();
        const command: ErCommand =
          aiAction === 'divert' ? { type: 'divert', to: divertTarget(s, this.store.getLocal().erOptions?.ids[0], res.targetHospitalId ?? null) } : { type: aiAction };
        script = this.captured(() => this.execute(command));
        executed = aiAction;
      }
    }
    // The AI's words must describe what really happened (no "diverting" when nothing changed).
    const consistent = executed ? aiAction === executed : !aiAction;
    const ctx = executed ? { before: t.ctx, after: buildAiContext(this.store.getState(), { role: 'er', erOptions: this.store.getLocal().erOptions }) } : t.ctx;
    // Never "Sending to Doctor's Hub now" without the report actually going: a request is
    // executed for real; anything else drops the claim.
    if (res && HUB_SEND_CLAIM.test(res.reply) && this.store.getState().hubReport === null) {
      if (/hub|specialist|हब|स्पेशलिस्ट/i.test(t.text) && !isNegatedCommand(t.text) && !HUB_STATUS_Q.test(t.text)) this.sendHubReport();
      else for (const line of script) this.replyOnce(line);
      return;
    }
    if (res && consistent && clinicalReplyOk(res.reply, { utterance: t.text, plannedInstruction: script.join(' '), ctx }).ok) {
      this.reply(res.reply);
      return;
    }
    for (const line of script) this.replyOnce(line);
  }

  private handleReadiness(text: string): boolean {
    const items = buildReadiness(this.store.getState());
    const cmd = parseReadinessCommand(text, items);
    if (!cmd) return false;
    this.store.dispatch({ type: 'SET_ER_READY', ids: cmd.ids, ready: cmd.ready });
    const ready = new Set(this.store.getState().erReady);
    const open = items.filter((it) => !ready.has(it.id));
    const name = (id: string) => READINESS_NAME[id] ?? id;
    const what = cmd.ids.length === items.length && cmd.ready ? 'Everything' : cmd.ids.map(name).join(' and ');
    const status = `${items.length - open.length} of ${items.length} ready`;
    const head = `${what[0].toUpperCase()}${what.slice(1)}`;
    const is = cmd.ids.length > 1 && what !== 'Everything' ? 'are' : 'is';
    this.reply(
      !cmd.ready
        ? `${head} marked not ready — ${status}.`
        : open.length
          ? `${head} ${is} ready — ${status}; still open: ${open.map((it) => name(it.id)).join(', ')}.`
          : `${head} ${is} ready — the bay is fully prepared.`,
    );
    return true;
  }

  /** Never a dead end: say what the assistant can do, with the current recommendation. */
  protected fallback(): void {
    const s = this.store.getState();
    this.replyOnce(s.started ? 'Say accept, refer, brief me, or ask what is missing here.' : 'No incoming patient yet. I will brief you as soon as the ambulance sends one.');
  }

  private execute(cmd: ErCommand): void {
    const s = this.store.getState();
    if (!s.started) {
      this.reply('No incoming patient yet.');
      return;
    }
    const dest = destinationOf(s);
    if (cmd.type === 'find') {
      // Read the nearest better-equipped options; the destination only changes on "divert".
      const options = hospitalOptions(s);
      this.store.setLocal({ erOptions: options.length ? { ids: options.map((o) => o.hospital.id), at: Date.now() } : null });
      this.reply(hospitalOptionsReply(options));
      return;
    }
    if (cmd.type === 'accept' && referredAway(s)) {
      // Already diverted elsewhere: this ER refers (it cannot accept for another hospital).
      this.refer(dest.id);
      return;
    }
    if (cmd.type === 'accept') {
      if (s.erDecision.acceptedHospitalId === dest.id) {
        this.reply('Already accepted — the bay is locked.');
        return;
      }
      this.store.dispatch({ type: 'ACCEPT_PATIENT' });
      this.reply(`Accepted at ${spokenHospital(dest)}. The bay is locked and the crew can see it.`);
      return;
    }
    const to = hospitalById(cmd.to);
    if (!to) {
      this.reply('There is no other hospital to refer to.');
      return;
    }
    if (to.id === homeHospital(s).id) {
      // "Keep him here" after an earlier diversion: back to this hospital, accepted here.
      this.store.dispatch({ type: 'DIVERT', to: to.id, reason: 'kept at the pre-alerted hospital' });
      this.store.dispatch({ type: 'ACCEPT_PATIENT' });
      this.reply(`Back to ${spokenHospital(to)} — accepted here, the bay is locked.`);
      return;
    }
    const gaps = capabilityGaps(dest, s.flags);
    if (to.id !== dest.id) this.store.dispatch({ type: 'DIVERT', to: to.id, reason: gaps.length ? `needs ${gaps.map((g) => g.specialty).join(', ')}` : 'referred by on-duty doctor' });
    this.refer(to.id);
  }

  /** Compound voice command: refer (named hospital, else the recommended one) + Hub report. */
  private referAndSendToHub(text: string): void {
    const s = this.store.getState();
    const cmd = parseErCommand(text, s, this.store.getLocal().erOptions?.ids[0]);
    const to = cmd?.type === 'divert' ? cmd.to : divertTarget(s, this.store.getLocal().erOptions?.ids[0], hospitalNamed(text)?.id ?? null);
    const target = hospitalById(to);
    if (!target || target.id === homeHospital(s).id) {
      this.sendHubReport();
      return;
    }
    // Both actions run now; one short confirmation covers both.
    this.captured(() => {
      this.execute({ type: 'divert', to: target.id });
      this.sendHubReport();
    });
    const referred = this.store.getState().referral?.to === target.id;
    this.reply(referred ? `Referred to ${spokenHospital(target)}. Report sent to Doctor's Hub — the referral email is ready on screen.` : "Report sent to Doctor's Hub.");
  }

  /** Send Report to Doctor's Hub (button or voice): the live case bundle goes to the specialists. */
  sendHubReport(): void {
    const s = this.store.getState();
    if (!s.started) {
      this.reply('No incoming patient yet.');
      return;
    }
    this.store.dispatch({ type: 'SEND_HUB_REPORT', report: buildHubReport(s) });
    this.reply("Report sent to Doctor's Hub. Six specialists notified — their orders come to the EMT and here.");
  }

  /** Refer Patient (the referring side): logged, the ambulance re-routed, the referral email ready. */
  private refer(toId: string): void {
    const s = this.store.getState();
    const to = hospitalById(toId);
    if (!to) return;
    if (s.referral?.to === to.id) {
      this.reply(`Already referred to ${spokenHospital(to)} — their team accepts on arrival.`);
      return;
    }
    this.store.dispatch({ type: 'REFER_PATIENT', to: to.id });
    const mins = s.ambulance ? Math.max(1, Math.round(routeSecondsTo(this.store.getState(), to, Date.now()) / 60)) : to.etaMins;
    this.reply(`Referred to ${spokenHospital(to)}. ETA ${mins} minutes — the referral email is ready on screen.`);
  }

  /** Door-to targets by voice ("triage done", "OT ready", "CT ready"), alongside readiness ticks. */
  private handleDoorAndReadiness(text: string): boolean {
    const moves = parseDoorTarget(text);
    const readiness = parseReadinessCommand(text, buildReadiness(this.store.getState()));
    for (const m of moves) this.store.dispatch({ type: 'SET_DOOR_TARGET', target: m.target, status: m.status });
    // "CT and blood ready": the readiness reply covers it (the CT target moved silently above).
    if (readiness && readiness.ids.some((id) => id !== 'ct')) return this.handleReadiness(text);
    if (!moves.length) return this.handleReadiness(text);
    if (moves.some((m) => m.target === 'ct' && m.status === 'ready') && buildReadiness(this.store.getState()).some((it) => it.id === 'ct')) {
      this.store.dispatch({ type: 'SET_ER_READY', ids: ['ct'], ready: true });
    }
    const label = (id: string) => DOOR_TARGETS.find((d) => d.id === id)?.label.replace('Door-to-', '') ?? id;
    this.reply(`${moves.map((m) => `${label(m.target)} ${m.status}`).join(', ')} — marked on the door-to board.`);
    return true;
  }
}

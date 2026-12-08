import type { AiReplier } from '../ai/chatClient';
import { answerClinicalQuestion, spokenHospital } from '../logic/clinicalQa';
import { briefingKey, erBriefing, erRecommendation, hospitalOptions, hospitalOptionsReply, parseErCommand, routeSecondsTo, type ErCommand } from '../logic/erBrief';
import { isConfirm } from '../logic/keywords';
import { capabilityGaps, destinationOf } from '../logic/referral';
import { hospitalById } from '../data/hospitals';
import type { StoreHandle } from '../state/storeCore';
import type { Speaker } from '../types';
import { isStopCommand } from './dashboardVoice';
import { EmtEngine } from './emtEngine';
import { isLowConfidence } from './micState';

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
export class ErEngine extends EmtEngine {
  protected notifiesEr = false; // the doctor is the ER
  private lastBriefKey: string | null = null;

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
    this.reply(opts.prefix ? `${opts.prefix} ${erBriefing(s, { spo2: opts.spo2 })}` : erBriefing(s));
    return true;
  }

  handleUtterance(rawText: string, confidence = 1): void {
    const text = rawText.trim();
    if (!text) return;
    this.setSnap({ lastHeard: text });
    if (!this.store.getState().started) {
      // No active case: only "stop" does anything (no replies to background chatter).
      if (isStopCommand(text)) this.pauseByVoice();
      return;
    }
    this.logHuman('er', text);

    if (isStopCommand(text)) {
      this.pauseByVoice();
      return;
    }
    if (isLowConfidence(confidence)) {
      this.reply("Sorry, I didn't catch that. Say accept, divert, or brief me.");
      return;
    }

    const s = this.store.getState();
    const cmd = parseErCommand(text, s, this.store.getLocal().erOptions?.ids[0]);
    if (cmd) {
      this.execute(cmd);
      return;
    }
    if (this.handleUndo(text)) return;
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
    if (this.askAi(text)) return;
    this.fallback();
  }

  /** Never a dead end: say what the assistant can do, with the current recommendation. */
  protected fallback(): void {
    const s = this.store.getState();
    this.reply(s.started ? `I can brief you, accept, divert, or log vitals. ${erRecommendation(s).text}` : 'No incoming patient yet. I will brief you as soon as the ambulance sends one.');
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
      this.reply('There is no other hospital to divert to.');
      return;
    }
    const gaps = capabilityGaps(dest, s.flags);
    this.store.dispatch({ type: 'DIVERT', to: to.id, reason: gaps.length ? `needs ${gaps.map((g) => g.specialty).join(', ')}` : 'referred by on-duty doctor' });
    const mins = s.ambulance ? Math.max(1, Math.round(routeSecondsTo(s, to, Date.now()) / 60)) : to.etaMins;
    this.reply(`Diverting to ${spokenHospital(to)}, ${mins} minutes away. The crew and the new team have the full brief.`);
  }
}

import { buildAiContext } from '../ai/aiContext';
import type { AiReplier, AiResult } from '../ai/chatClient';
import { clinicalReplyOk, groundedVitals } from '../ai/guards';
import { ambulanceEtaAnswer, answerClinicalQuestion, crewQuestionAnswer, vitalGlossary } from '../logic/clinicalQa';
import { isBareConfirm, isBareDiscard, isConfirm } from '../logic/keywords';
import { AMBULANCE_KIT, gearBrief, gearForState, isGearStatusQuestion, parseGearApplied, parseGearCommand } from '../logic/gear';
import { formatTime } from '../utils/time';
import { emtOrderAnnouncement, isOrderAck, parseOrderStarted } from '../logic/hub';
import { hasConflict } from '../logic/orders';
import { whenFloorFree } from '../voice/voiceFloor';
import { gcsTotal, UNRESPONSIVE } from '../logic/gcs';
import {
  emtHint,
  emtMissLine,
  gcsReply,
  normalizeEmtText,
  isCriticalTrend,
  mergeNotes,
  notesReply,
  parseAbcdeNotes,
  parseTrend,
  parseVitals,
  readbackText,
  savedPrompt,
  trendReply,
  trendSummary,
  trendValues,
  validateVitals,
  VITAL_LABEL,
  type TrendUpdate,
} from '../logic/vitals';
import { buildMemoryContext } from '../memory/incidentMemory';
import type { StoreHandle } from '../state/storeCore';
import { FLAG_META, type Flag, type ScenePhotoTag, type Speaker, type View, type VitalsValues } from '../types';
import { makeId } from '../utils/id';
import { compressScenePhoto, makeDemoScenePhoto } from '../utils/image';
import { nextDemoTag, SCENE_PHOTO_CAP } from '../logic/scenePhotos';
import { DashboardVoice, isStopCommand, isUndo } from './dashboardVoice';
import { isLowConfidence } from './micState';

export { EMT_HINT } from '../logic/vitals';

/** New crew findings that make an update urgent for the ER. */
const CRITICAL_FINDINGS = new Set<Flag>(['not_breathing', 'severe_bleeding', 'suspected_head_injury', 'unconscious']);

/** The crew says the patient has stopped breathing (English, Hinglish or Hindi). Never a question. */
const CREW_NOT_BREATHING = /\b(?:not breathing|no breathing|stopped breathing|apnoe?ic|apneic|saa?ns nahi(?:n)?(?: aa| chal| le)?)\b|साँस नहीं|सांस नहीं|साँस बंद|सांस बंद/;
/**
 * Breathing, but not enough: "not breathing properly", "shallow / laboured breathing", "ठीक से साँस
 * नहीं ले रहा". Assist ventilation - this is NOT an arrest (a live test with SpO2 90 confirmed got
 * "start CPR now" and the bystander's "breathing back after CPR" history was erased).
 */
const CREW_INADEQUATE_BREATHING =
  /\b(?:not breathing (?:properly|well|adequately|normally|enough|right)|breathing (?:is )?(?:not (?:proper|adequate|enough)|shallow|laboured|labored|weak|poor|inadequate|irregular|gasping)|(?:shallow|laboured|labored|weak|poor|inadequate|irregular) breathing|theek se saa?ns nahi|saa?ns (?:kam|dheere|dheemi|ruk ruk ke))\b|ठीक से (?:साँस|सांस) नहीं|(?:साँस|सांस) (?:कम|धीमी|रुक रुक)/;
const BREATHING_BACK = /\b(?:breathing (?:again|back|now)|saa?ns aa gayi|saans wapas)\b|साँस आ गई|सांस आ गई/;

const GCS_KEYS = ['gcsE', 'gcsV', 'gcsM', 'gcs'] as const;

/**
 * Hands-free EMT voice assistant (en-IN):
 *  - auto-listens on the EMT screen; "stop" / "mute" pauses it until the pill is tapped;
 *  - trend updates ("SpO2 is dropping, it was 90 now 80") are saved at once, pushed to the
 *    ER as an urgent update and confirmed aloud ("say undo to correct");
 *  - plain dictation keeps the read-back -> "confirm" step (unconfirmed values never reach triage);
 *  - ABCDE observations ("bleeding controlled", "pupils equal", "GCS 9") are noted directly;
 *  - natural questions (ETA, destination, what's missing, summary) are answered from live state,
 *    others go to the optional /api/chat clinical prompt.
 */
/** An AI line that says something was saved / marked / confirmed - only true if state changed. */
export const AI_STATE_CLAIM = /\b(?:saved|logged|noted|marked|ticked|applied|all (?:abcde|items|vitals)\b[^.]*\bconfirmed)\b/i;

/** Spoken short names for gear ("Applied: collar, spine board, dressings, suction, O2, BVM, AED"). */
const GEAR_SHORT: Record<string, string> = {
  'Cervical collar': 'collar',
  'Spine board': 'spine board',
  'Trauma dressings': 'dressings',
  'Suction unit': 'suction',
  Oxygen: 'O2',
  BVM: 'BVM',
  AED: 'AED',
  Tourniquet: 'tourniquet',
  'IV fluids': 'IV fluids',
  'Air splint': 'air splint',
};
const gearShortName = (item: string) => GEAR_SHORT[item] ?? item.toLowerCase();

export class EmtEngine extends DashboardVoice {
  /** Trend updates from this screen are pushed to the ER as urgent updates. */
  protected notifiesEr = true;

  /** Gear items the spoken prep brief last covered (once per set of open items). */
  /** Kit items already named in a prep brief this case. */
  private briefedGear = new Set<string>();
  /** Specialist notes already read out on the EMT screen. */
  private announcedNotes = new Set<string>();

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}, view: View = 'emt') {
    super(store, view, opts);
    store.subscribe((a) => {
      if (a.type === 'RESET' || a.type === 'START') this.briefedGear.clear();
      // A bystander report with new findings (or a low SpO2) reaches the EMT: one prep line.
      if (a.type === 'ADD_FLAGS' || a.type === 'SAVE_VITALS' || a.type === 'CONFIRM_VITALS') queueMicrotask(() => this.gearBriefIfNew());
      if (a.type === 'RESET' || a.type === 'START') this.announcedNotes.clear();
      // Doctor's Hub orders reach the ambulance: read out on the EMT screen (voice floor first).
      if (a.type === 'ADD_SPECIALIST_NOTE') queueMicrotask(() => this.announceOrders());
    });
  }

  protected onEnterView(): void {
    this.gearBriefIfNew();
    this.announceOrders();
  }

  /** New specialist orders + do-not-give, two short sentences, once per note, EMT screen only. */
  private announceOrders(): void {
    if (this.speaker() !== 'emt' || !this.owned) return;
    const s = this.store.getState();
    if (!s.started || s.ambulance?.status === 'at_hospital') return; // handed over: the ER has them
    const notes = [...new Set([...s.specialistOrders.map((o) => o.noteId), ...s.doNotGive.map((d) => d.noteId)])].filter((id) => !this.announcedNotes.has(id));
    if (!notes.length) return;
    notes.forEach((id) => this.announcedNotes.add(id));
    const orders = s.specialistOrders.filter((o) => notes.includes(o.noteId) || o.status === 'conflict');
    const dont = s.doNotGive.filter((d) => notes.includes(d.noteId));
    const line = emtOrderAnnouncement(orders, dont);
    if (line) whenFloorFree(() => this.owned && this.uncaptured(() => this.reply(line)));
  }

  /** "orders acknowledged" / "ऑर्डर मिल गया" / "Mannitol started" (Hub + ER see the status). */
  protected handleOrderStatus(text: string): boolean {
    const s = this.store.getState();
    if (!s.specialistOrders.length || this.speaker() !== 'emt') return false;
    const conflict = hasConflict(s.specialistOrders) ? ' Hold the conflicting order — the Hub is confirming it.' : '';
    const started = parseOrderStarted(text, s.specialistOrders);
    if (started) {
      this.store.dispatch({ type: 'ORDER_STATUS', ids: started, status: 'started' });
      const names = s.specialistOrders.filter((o) => started.includes(o.id)).map((o) => o.text.split(' —')[0]);
      this.reply(`${names.slice(0, 2).join(' and ')}${names.length > 2 ? ` and ${names.length - 2} more` : ''} marked started at ${formatTime(Date.now())} — the Hub and ER can see it.${conflict}`);
      return true;
    }
    if (isOrderAck(text)) {
      this.store.dispatch({ type: 'ORDER_STATUS', ids: null, status: 'acknowledged' });
      this.reply(conflict ? `Orders acknowledged.${conflict}` : 'Orders acknowledged — the Hub and ER can see it. Say started when the drip is running.');
      return true;
    }
    return false;
  }

  /**
   * "Head injury and not breathing reported — prep the collar, suction, BVM, AED and oxygen."
   * Spoken on the EMT screen once per set of open gear items (the same items glow in the
   * checklist); never repeated while nothing new is needed.
   */
  private gearBriefIfNew(): void {
    if (this.speaker() !== 'emt') return;
    const s = this.store.getState();
    if (!this.owned || !s.started || s.handoffAt !== null) return;
    const open = gearForState(s)
      .map((g) => g.item)
      .filter((item) => !s.gearReady.includes(item))
      .sort();
    // Only a NEW item makes it worth saying again: items coming off the list (applied / ready)
    // or a tab switch never replay the brief (a live test heard it twice, word for word).
    const fresh = open.filter((item) => !this.briefedGear.has(item));
    if (!open.length || !fresh.length) return;
    open.forEach((item) => this.briefedGear.add(item));
    const line = gearBrief(s, (f) => FLAG_META[f].label, open);
    if (line) this.uncaptured(() => this.reply(line, { protect: true }));
  }

  /** "collar ready", "oxygen and suction ready", "BVM not ready", "all gear ready" - and
   * "collar applied", "oxygen lagaya hai", "IV chalu" (Applied, synced to the ER). */
  protected handleGear(text: string): boolean {
    const used = parseGearApplied(text, gearForState(this.store.getState()).map((g) => g.item));
    if (used) {
      this.store.dispatch({ type: 'APPLY_GEAR', items: used.items, applied: used.applied });
      if (used.applied) this.store.dispatch({ type: 'SET_GEAR_READY', items: used.items, ready: true });
      if (used.applied && used.items.includes('Cervical collar')) {
        const v = this.store.getState().vitals;
        if (!(v.airway ?? '').includes('C-collar on')) this.store.dispatch({ type: 'SAVE_VITALS', values: { airway: mergeNotes(v.airway, 'C-collar on') } });
      }
      const at = formatTime(Date.now());
      const list = used.items.map(gearShortName).join(', ');
      if (used.applied && this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: `Pre-hospital: ${list} applied ${at}`, critical: false });
      this.reply(
        !used.applied
          ? `${list[0].toUpperCase()}${list.slice(1)} removed.`
          : used.bulk
            ? `All ${used.items.length} recommended items applied at ${at} — on the ER board.`
            : used.items.length > 1
              ? `Applied: ${list} — on the ER board.`
              : `${used.items[0]} applied at ${at} — on the ER board.`,
      );
      return true;
    }
    const s = this.store.getState();
    const listed = gearForState(s).map((g) => g.item);
    // The whole kit on board counts (the header used to say "0/7" while 9 items were listed).
    const kit = [...new Set([...listed, ...AMBULANCE_KIT])];
    const isDone = (i: string, st = this.store.getState()) => st.gearReady.includes(i) || st.gearApplied.some((g) => g.item === i);
    if (isGearStatusQuestion(text)) {
      const done = kit.filter((i) => isDone(i)).length;
      this.reply(`All ${kit.length} kit items are on board — ${done}/${kit.length} ready. Say "mark all ready" to tick them.`);
      return true;
    }
    const cmd = parseGearCommand(text, listed);
    if (!cmd) return false;
    this.store.dispatch({ type: 'SET_GEAR_READY', items: cmd.items, ready: cmd.ready });
    const after = this.store.getState();
    const open = kit.filter((i) => !isDone(i, after));
    // No prep brief for what was just listed / ticked.
    listed.forEach((i) => this.briefedGear.add(i));
    const all = cmd.ready && cmd.items.length >= kit.length;
    const what = cmd.items.map((i) => i.toLowerCase()).join(' and ');
    const status = `${kit.length - open.length}/${kit.length} ready`;
    this.reply(
      all
        ? `All gear marked ready. ${status}.`
        : cmd.ready
          ? open.length
            ? `${what[0].toUpperCase()}${what.slice(1)} ready — ${status}.`
            : `${what[0].toUpperCase()}${what.slice(1)} ready — all ${kit.length} prepped.`
          : `${what[0].toUpperCase()}${what.slice(1)} marked not ready — ${status}.`,
    );
    return true;
  }

  protected speaker(): Speaker {
    return 'emt';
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
      this.logHuman(this.speaker(), text);
      this.pauseByVoice(); // silence is the answer
      return;
    }
    // PA announcements, other-script noise, a bare "okay" with nothing pending: silence.
    if (this.ignoredBackground(text, Object.keys(this.store.getState().pendingVitals).length > 0)) return;
    this.logHuman(this.speaker(), text);

    if (isLowConfidence(confidence)) {
      this.missReply();
      return;
    }

    this.turnGen += 1;
    this.beginTurn();
    if (this.answerHearingCheck(text)) return;
    // "What is RR?" is answered at once, AI or not (never "Didn't catch a number").
    const gloss = vitalGlossary(text);
    if (gloss) {
      this.setSnap({ hint: null });
      this.reply(gloss);
      return;
    }
    if (this.handleUndo(text)) return;
    if (this.ai.status() === 'on') {
      this.aiTurn(text);
      return;
    }
    this.deterministicTurn(text);
  }

  /** The scripted turn. 'command' = confirm / discard (instant, never re-worded by the AI). */
  /** This utterance also says "confirm" (inside a longer sentence): readings in it are saved now. */
  private confirmInline = false;
  /** The waiting reading was just saved by this utterance: the same values are not read back again. */
  private justConfirmed = false;

  protected deterministicTurn(text: string): 'update' | 'command' | 'answer' | 'fallback' {
    if (this.handleOrderStatus(text)) return 'command';
    // "Yeah, confirm. And I have put on cervical collar, suction, oxygen…": the waiting reading
    // is saved FIRST, then the rest of the sentence is handled (a live test lost the SpO2 and
    // answered "Didn't catch a number").
    const pendingBefore = Object.keys(this.store.getState().pendingVitals).length > 0;
    const longConfirm = isConfirm(text) && !isBareConfirm(text) && text.trim().split(/\s+/).length > 3;
    let confirmedFirst = false;
    if (pendingBefore && longConfirm) {
      this.setSnap({ hint: null });
      this.confirm();
      confirmedFirst = true;
    }
    this.confirmInline = longConfirm;
    this.justConfirmed = confirmedFirst;
    try {
      // "SpO2 94, oxygen ready": the gear tick AND the reading are both handled.
      const gear = this.handleGear(text);
      if (this.handleClinicalUpdate(text)) return 'update';
      if (gear || confirmedFirst) return 'command';
      return this.restOfTurn(text);
    } finally {
      this.confirmInline = false;
      this.justConfirmed = false;
    }
  }

  private restOfTurn(text: string): 'update' | 'command' | 'answer' | 'fallback' {
    const pending = Object.keys(this.store.getState().pendingVitals).length > 0;
    if ((pending && isConfirm(text)) || (pending && isBareConfirm(text))) {
      this.setSnap({ hint: null });
      this.confirm();
      return 'command';
    }
    // "Nothing pending to confirm" only for a bare "confirm" - never for a sentence that
    // happens to start with "हाँ" (a live test answered a gear request with it).
    if (!pending && (isBareConfirm(text) || (isConfirm(text) && text.trim().split(/\s+/).length <= 3))) {
      this.setSnap({ hint: null });
      this.reply('Nothing pending to confirm.');
      return 'command';
    }
    // Only a bare "no" / "discard" / "गलत है" discards - never a clinical sentence that happens
    // to contain "no" ("there is no airway working" is parsed above as an airway finding).
    if (this.store.getState().readback && isBareDiscard(text)) {
      this.setSnap({ hint: null });
      this.discard();
      return 'command';
    }
    // Hindi / Hinglish crew questions ("मैं और क्या लगा दूँ?", "airway में क्या बताना है?") get a
    // scripted English answer - never silence, never "Didn't catch a number".
    const crew = crewQuestionAnswer(text, this.store.getState());
    if (crew) {
      this.setSnap({ hint: null });
      this.reply(crew);
      return 'answer';
    }
    const answer = answerClinicalQuestion(text, this.store.getState(), 'emt');
    if (answer) {
      this.setSnap({ hint: null });
      this.reply(answer);
      return 'answer';
    }
    this.fallback();
    return 'fallback';
  }

  /** "undo": restore the values before the last instant save. */
  protected handleUndo(text: string): boolean {
    if (!isUndo(text)) return false;
    this.setSnap({ hint: null });
    if (this.store.getState().undoVitals) {
      this.store.dispatch({ type: 'UNDO_VITALS' });
      this.reply('Undone. Back to the previous values.');
    } else {
      this.reply('Nothing to undo.');
    }
    return true;
  }

  /**
   * Vitals, trends and ABCDE notes from one utterance. Returns true when anything was
   * understood (and answered).
   */
  protected handleClinicalUpdate(text: string): boolean {
    let handled = false;
    const t = normalizeEmtText(text);

    // 0a. Breathing but inadequate: assist with the BVM - never CPR, never "not breathing".
    if (CREW_INADEQUATE_BREATHING.test(t) && !/\?\s*$/.test(text.trim())) {
      this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes: { B: 'Inadequate breathing (crew) — BVM assist' } });
      if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: 'Breathing inadequate (crew) - assisting with BVM', critical: true });
      this.reply(`Breathing inadequate — assist with the BVM and high-flow oxygen. No breathing or pulse: start CPR.${this.notifiesEr ? ' ER is alerted.' : ''}`);
      handled = true;
    }
    // 0. "saans nahi aa rahi" / "not breathing": an emergency, not a vital to read back.
    else if (CREW_NOT_BREATHING.test(t) && !BREATHING_BACK.test(t) && !/\?\s*$/.test(text.trim())) {
      const s = this.store.getState();
      if (!s.flags.includes('not_breathing')) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['not_breathing'] });
      this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes: { B: 'Not breathing (crew)' } });
      if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: 'Patient not breathing - CPR started (crew)', critical: true });
      this.reply(`No breathing — start CPR now and ventilate with the BVM.${this.notifiesEr ? ' ER is alerted.' : ''}`);
      handled = true;
    }

    // 1. Trend: saved at once, urgent update to the ER, confirmed aloud - except a BP said the
    // wrong way round ("60 by 100"), which is read back corrected for a confirm, never saved.
    const rawTrend = parseTrend(text);
    const trend = rawTrend && validateVitals(trendValues(rawTrend)).invertedBp ? null : rawTrend;
    if (trend) handled = this.saveTrend(trend) || handled;

    // 2. Plain vitals: read-back, saved on "confirm" (the trend's own key is already handled).
    const parsed = parseVitals(text);
    if (trend) {
      delete parsed[trend.key];
      if (trend.key === 'sbp') delete parsed.dbp;
    }
    const { valid, rejected, invertedBp } = validateVitals(parsed);
    // GCS is an observation, not a number to read back: saved at once (say "undo" to correct).
    const gcs: VitalsValues = {};
    for (const k of GCS_KEYS) {
      if (valid[k] !== undefined) {
        gcs[k] = valid[k];
        delete valid[k];
      }
    }
    if (Object.keys(gcs).length) {
      this.saveGcs(gcs, UNRESPONSIVE.test(t));
      // "motor gir raha hai": a motor finding without a score - ask, never guess.
      if (gcs.gcsM === undefined && /\bmotor\b|मोटर/.test(t)) this.reply('Motor score — what number? Obeys 6, localises 5, withdraws 4, flexion 3, extension 2, none 1.');
      handled = true;
    }
    if (valid.airway && /obstructed/i.test(valid.airway)) {
      // Airway compromised: an emergency, saved at once (A tile + alert + urgent ER update).
      const s = this.store.getState();
      this.store.dispatch({ type: 'SAVE_VITALS', values: { airway: mergeNotes(s.vitals.airway?.replace(/\s*·?\s*Airway patent/, ''), 'Airway obstructed') } });
      this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes: { A: 'Airway compromised (crew)' } });
      if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: 'Airway compromised (crew) - suction / adjunct, prepare to secure airway', critical: true });
      this.reply(`Airway compromised — suction, airway adjunct and ventilate with the BVM.${this.notifiesEr ? ' ER is alerted.' : ''}`);
      delete valid.airway;
      handled = true;
    }
    if (valid.airway === 'C-collar on' && (this.store.getState().vitals.airway ?? '').includes('C-collar on')) delete valid.airway; // saved as Applied gear
    if (valid.airway) {
      const s = this.store.getState();
      valid.airway = mergeNotes(s.pendingVitals.airway ?? s.vitals.airway, valid.airway);
    }
    if (rejected.length) {
      const what = rejected.map((r) => `${VITAL_LABEL[r.key]} ${r.value}`).join(', ');
      this.reply(`${what} out of range — say it again.`);
      handled = true;
    }

    // 3. ABCDE observations: noted directly (they are findings, not numbers to range-check).
    const notes = parseAbcdeNotes(text);
    if (Object.keys(notes).length) {
      this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes });
      this.reply(notesReply(notes));
      handled = true;
    }

    // A gear sentence ("I have put on cervical collar, suction…") marks the collar Applied - it is
    // not an airway reading to read back.
    if (valid.airway === 'C-collar on' && this.store.getState().gearApplied.some((g) => g.item === 'Cervical collar')) delete valid.airway;
    if (this.justConfirmed) {
      const saved = this.store.getState().vitals as Record<string, unknown>;
      for (const k of Object.keys(valid)) if (saved[k] === (valid as Record<string, unknown>)[k]) delete (valid as Record<string, unknown>)[k];
    }
    if (Object.keys(valid).length) {
      // A new reading joins the one still waiting ("SpO2 90, BP 100 by 80, confirm?"), never replaces it.
      const readback = readbackText({ ...this.store.getState().pendingVitals, ...valid });
      this.store.dispatch({ type: 'SET_PENDING_VITALS', values: valid, readback });
      if (this.confirmInline) {
        // "SpO2 is 90, kindly confirm": said and confirmed in one breath - saved now.
        this.confirm();
      } else if (invertedBp && valid.sbp !== undefined && valid.dbp !== undefined) {
        // Never saved as 60/100: the correction is named, and the crew confirms it.
        this.reply(`Caught inverted BP ${invertedBp.sbp}/${invertedBp.dbp} — normalized to ${valid.sbp}/${valid.dbp} mmHg. Say confirm to save.`);
      } else this.reply(readback);
      handled = true;
    }
    if (handled) this.setSnap({ hint: null });
    return handled;
  }

  private saveGcs(gcs: VitalsValues, unresponsive: boolean): void {
    this.store.dispatch({ type: 'SAVE_VITALS', values: gcs });
    const s = this.store.getState();
    if (unresponsive && !s.flags.includes('unconscious')) this.store.dispatch({ type: 'ADD_FLAGS', flags: ['unconscious'] });
    const all = this.store.getState().vitals;
    const total = gcsTotal(all.gcsE, all.gcsV, all.gcsM) ?? all.gcs ?? null;
    if (this.notifiesEr && total !== null) this.store.dispatch({ type: 'ER_UPDATE', text: `GCS ${total} (crew)`, critical: total <= 8 });
    this.reply(gcsReply(gcs, all));
  }

  private saveTrend(trend: TrendUpdate): boolean {
    const { valid, rejected } = validateVitals(trendValues(trend));
    if (rejected.length) {
      this.reply(`${rejected.map((r) => `${VITAL_LABEL[r.key]} ${r.value}`).join(', ')} out of range — say it again.`);
      return true;
    }
    const critical = isCriticalTrend(trend);
    this.store.dispatch({ type: 'SAVE_VITALS', values: valid, trend: { key: trend.key, trend: trend.trend } });
    if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: trendSummary(trend), critical });
    this.reply(trendReply(trend, critical && this.notifiesEr));
    return true;
  }

  /** Role for /api/chat (the ER doctor screen reuses this engine). */
  protected aiRole(): 'emt' | 'er' {
    return this.speaker() === 'er' ? 'er' : 'emt';
  }

  /**
   * AI turn (when /api/chat is on): the scripted logic runs now with its replies held back
   * (read-back, trend save, answers), then the AI's own words are spoken if they pass the
   * checks. What the AI heard that the parser missed (grounded vitals, findings) is saved and
   * sent to the ER. Confirm / discard stay instant and scripted.
   */
  protected aiTurn(text: string): void {
    const gen = this.turnGen;
    const caseId = this.store.getState().caseId;
    const out: { branch: ReturnType<EmtEngine['deterministicTurn']> } = { branch: 'fallback' };
    const script = this.captured(() => {
      out.branch = this.deterministicTurn(text);
    });
    const branch = out.branch;
    // Zero-LLM fast path: whatever the scripted logic understood (confirm / discard, gear, vitals,
    // trends, GCS, airway, orders, live-state answers) is answered NOW - the AI is only asked
    // when the script found nothing.
    if (branch !== 'fallback') {
      this.replay(script);
      return;
    }
    // Keys the parser already handled from this utterance: the AI never overrides them.
    const trend = parseTrend(text);
    const covered = new Set<string>([...Object.keys(parseVitals(text)), ...(trend ? [trend.key, ...(trend.key === 'sbp' ? ['dbp'] : [])] : [])]);
    const role = this.aiRole();
    const ctx = buildAiContext(this.store.getState(), { role, plannedInstruction: script.join(' ') || undefined, erOptions: this.store.getLocal().erOptions });
    void this.thinking(this.ai.ask({ utterance: text, role, memoryContext: buildMemoryContext(this.store.getState(), { role }), context: ctx }).catch(() => null))
      .then((res) => {
        if (this.store.getState().caseId !== caseId || this.turnGen !== gen) return; // newer turn / new case
        this.finishClinicalTurn(res, { text, script, ctx, covered, fallbackOnly: branch === 'fallback' });
      });
  }

  protected finishClinicalTurn(res: AiResult | null, t: { text: string; script: string[]; ctx: Record<string, unknown>; covered: Set<string>; fallbackOnly: boolean }): void {
    // Background speech the model chose to ignore: no reply, no state change, no "didn't catch".
    if (res?.ignore && t.fallbackOnly) {
      this.setSnap({ hint: null });
      this.silentIgnore(t.text, 'ai');
      return;
    }
    const applied = res && !res.ignore ? this.applyAiFindings(res, t.text, t.covered) : null;
    const planned = [...t.script, applied ?? ''].join(' ').trim();
    const ctx = applied ? { before: t.ctx, after: buildAiContext(this.store.getState(), { role: this.aiRole() }) } : t.ctx;
    // The AI never claims a save the state did not make ("GCS M1 saved — total 3. All ABCDE
    // items now confirmed" in a live test, with nothing saved): such a reply is dropped.
    const falseClaim = !applied && res ? AI_STATE_CLAIM.test(res.reply) : false;
    // A reading now waiting for "confirm" is announced by the app's own read-back, never the AI.
    const awaitsConfirm = Boolean(applied && /Say confirm to save\.|confirm\?$/.test(applied));
    if (res && !res.ignore && !falseClaim && !awaitsConfirm && clinicalReplyOk(res.reply, { utterance: t.text, plannedInstruction: planned, ctx }).ok) {
      this.setSnap({ hint: null });
      this.reply(res.reply);
      return;
    }
    if (applied) {
      if (!t.fallbackOnly) this.replay(t.script); // the hint is moot once something was saved
      this.setSnap({ hint: null });
      this.reply(applied);
      return;
    }
    this.replay(t.script);
  }

  /**
   * Vitals / findings the AI heard and the parser did not: only values actually said, inside the
   * clinical ranges. Saved at once (undo works), sent to the ER, and summarised for the fallback.
   */
  protected applyAiFindings(res: AiResult, text: string, covered: Set<string>): string | null {
    const s = this.store.getState();
    const patch = groundedVitals(res.vitalsPatch, text);
    for (const k of covered) delete (patch as Record<string, number>)[k];
    const { gcs, ...rest } = patch;
    const { valid, invertedBp } = validateVitals(rest as VitalsValues);
    // A blood pressure only the AI heard is never saved blind: it goes to the read-back, so the
    // crew confirms (a live test posted "BP 60/100, dropping" to the ER that way).
    let bpReadback: string | null = null;
    if (valid.sbp !== undefined) {
      const bp: VitalsValues = { sbp: valid.sbp, ...(valid.dbp !== undefined ? { dbp: valid.dbp } : {}) };
      delete valid.sbp;
      delete valid.dbp;
      const readback = readbackText({ ...s.pendingVitals, ...bp });
      this.store.dispatch({ type: 'SET_PENDING_VITALS', values: bp, readback });
      bpReadback = invertedBp && bp.dbp !== undefined ? `Caught inverted BP ${invertedBp.sbp}/${invertedBp.dbp} — normalized to ${bp.sbp}/${bp.dbp} mmHg. Say confirm to save.` : readback;
    }
    const flags = (res.flags ?? []).filter((f): f is Flag => f in FLAG_META && !s.flags.includes(f as Flag));
    const vitalKeys = Object.keys(valid) as Array<keyof VitalsValues>;
    if (!vitalKeys.length && gcs === undefined && !flags.length) return bpReadback;
    if (vitalKeys.length) this.store.dispatch({ type: 'SAVE_VITALS', values: valid });
    if (flags.length) this.store.dispatch({ type: 'ADD_FLAGS', flags });
    if (gcs !== undefined && gcs >= 3 && gcs <= 15) {
      // A GCS total without E / V / M: saved as the reported total (triage and the panel use it).
      this.store.dispatch({ type: 'SAVE_VITALS', values: { gcs } });
    }
    const v = valid as Record<string, number>;
    const vitalsText = [...vitalKeys.map((k) => `${VITAL_LABEL[k]} ${v[k as string]}`), ...(gcs !== undefined ? [`GCS ${gcs}`] : [])].join(', ');
    const flagsText = flags.map((f) => FLAG_META[f].label.toLowerCase()).join(', ');
    const summary = [vitalsText, flagsText].filter(Boolean).join('; ');
    const critical =
      (v.spo2 ?? 100) < 90 ||
      (v.sbp ?? 120) < 90 ||
      (v.rr ?? 16) > 30 ||
      (v.hr ?? 80) >= 130 ||
      (v.hr ?? 80) < 40 ||
      (gcs ?? 15) <= 8 ||
      flags.some((f) => CRITICAL_FINDINGS.has(f));
    if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: `${summary} (crew update)`, critical });
    const saved = vitalsText ? `Saved ${vitalsText}.` : '';
    const noted = flagsText ? ` ${flagsText[0].toUpperCase()}${flagsText.slice(1)} noted.` : '';
    return `${saved}${noted}${this.notifiesEr ? ' ER updated.' : ''}${bpReadback ? ` ${bpReadback}` : ''}`.trim();
  }

  /** Off-script: never fail silently - name what is still needed (the examples are on screen). */
  protected fallback(): void {
    this.missReply();
  }

  /**
   * "Didn't catch a number": spoken once. A second miss in a row only refreshes the on-screen
   * hint - saying it again and again is what turned a live test into a loop.
   */
  private missReply(): void {
    const v = this.store.getState().vitals;
    const missedLastTurn = Boolean(this.getSnapshot().hint);
    this.setSnap({ hint: emtHint(v) });
    if (!missedLastTurn) this.reply(emtMissLine(v));
  }

  /** Manual ER pre-alert (the reducer also auto-sends on RED / head injury / not breathing). */
  sendErAlert(): void {
    this.store.dispatch({ type: 'SEND_ER_ALERT' });
  }

  adjustEta(deltaMinutes: number): void {
    const s = this.store.getState();
    if (s.ambulance) {
      // With live 108 telemetry the ETA is never a manual estimate.
      this.reply(`ETA is live from the ambulance GPS. ${ambulanceEtaAnswer(s, Date.now()) ?? ''}`.trim());
      return;
    }
    this.store.dispatch({ type: 'SET_ETA', deltaMs: deltaMinutes * 60_000 });
  }

  dismissHint(): void {
    this.setSnap({ hint: null });
  }

  confirm(): void {
    const s = this.store.getState();
    if (!Object.keys(s.pendingVitals).length) {
      this.reply('Nothing pending to confirm.');
      return;
    }
    this.store.dispatch({ type: 'CONFIRM_VITALS' });
    // A confirmed critical reading reaches the ER at once (SpO2 89 was only on the EMT screen).
    const p = s.pendingVitals;
    const crit = [p.spo2 !== undefined && p.spo2 < 90 ? `SpO2 ${p.spo2}` : '', p.sbp !== undefined && p.sbp < 90 ? `BP ${p.sbp}${p.dbp !== undefined ? `/${p.dbp}` : ''}` : ''].filter(Boolean);
    if (this.notifiesEr && crit.length) this.store.dispatch({ type: 'ER_UPDATE', text: `${crit.join(', ')} (crew, confirmed)`, critical: true });
    // Proactive guidance: what the WHO ABCDE survey still needs.
    this.reply(savedPrompt(this.store.getState().vitals));
  }

  discard(): void {
    this.store.dispatch({ type: 'DISCARD_PENDING_VITALS' });
    this.reply('Discarded. Dobara boliye.');
  }

  /**
   * Scene / injury photo for the ER: a camera or gallery file compressed to a 480 px JPEG
   * (~30 KB), or the 1-tap demo image (tag alternates scene -> injury). Syncs live to the ER
   * Trauma Bay and the handover / MLC report. Returns false when not added (no case, 4/4
   * already, or the file could not be read - a real photo is never swapped for the demo one).
   */
  async addScenePhoto(file: File | null, tag?: ScenePhotoTag): Promise<boolean> {
    const s = this.store.getState();
    if (!s.started || s.scenePhotos.length >= SCENE_PHOTO_CAP) return false;
    const useTag = tag ?? nextDemoTag(s.scenePhotos);
    let dataUrl: string;
    try {
      dataUrl = file ? await compressScenePhoto(file) : await makeDemoScenePhoto(useTag);
    } catch {
      return false;
    }
    const id = makeId();
    this.store.dispatch({ type: 'ADD_SCENE_PHOTO', photo: { id, tag: useTag, dataUrl } });
    return this.store.getState().scenePhotos.some((p) => p.id === id);
  }

  removeScenePhoto(id: string): void {
    this.store.dispatch({ type: 'REMOVE_SCENE_PHOTO', photoId: id });
  }

  markArrived(): void {
    if (!this.store.getState().started) return;
    this.store.dispatch({ type: 'SET_ARRIVED' });
  }

  setWalking(value: boolean): void {
    this.store.dispatch({ type: 'SET_WALKING', value });
  }
}

import type { AiReplier } from '../ai/chatClient';
import { ambulanceEtaAnswer, answerClinicalQuestion } from '../logic/clinicalQa';
import { isConfirm, isNo } from '../logic/keywords';
import {
  emtHint,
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
import type { AbcdeLetter, ScenePhotoTag, Speaker, View, VitalsValues } from '../types';
import { makeId } from '../utils/id';
import { compressScenePhoto, makeDemoScenePhoto } from '../utils/image';
import { nextDemoTag, SCENE_PHOTO_CAP } from '../logic/scenePhotos';
import { DashboardVoice, isStopCommand, isUndo } from './dashboardVoice';
import { isLowConfidence } from './micState';

export { EMT_HINT } from '../logic/vitals';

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
export class EmtEngine extends DashboardVoice {
  /** Trend updates from this screen are pushed to the ER as urgent updates. */
  protected notifiesEr = true;

  constructor(store: StoreHandle, opts: { ai?: AiReplier } = {}, view: View = 'emt') {
    super(store, view, opts);
  }

  protected speaker(): Speaker {
    return 'emt';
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
    this.logHuman(this.speaker(), text);

    if (isStopCommand(text)) {
      this.pauseByVoice(); // silence is the answer
      return;
    }

    if (isLowConfidence(confidence)) {
      const hint = emtHint(this.store.getState().vitals);
      this.setSnap({ hint });
      this.reply(`Saaf nahi suna. ${hint}`);
      return;
    }

    if (this.handleUndo(text)) return;
    if (this.handleClinicalUpdate(text)) return;

    if (isConfirm(text)) {
      this.setSnap({ hint: null });
      this.confirm();
      return;
    }
    if (isNo(text) && this.store.getState().readback) {
      this.setSnap({ hint: null });
      this.discard();
      return;
    }

    const answer = answerClinicalQuestion(text, this.store.getState(), 'emt');
    if (answer) {
      this.setSnap({ hint: null });
      this.reply(answer);
      return;
    }
    if (this.askAi(text)) return;
    this.fallback();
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

    // 1. Trend: saved at once, urgent update to the ER, confirmed aloud.
    const trend = parseTrend(text);
    if (trend) handled = this.saveTrend(trend) || handled;

    // 2. Plain vitals: read-back, saved on "confirm" (the trend's own key is already handled).
    const parsed = parseVitals(text);
    if (trend) {
      delete parsed[trend.key];
      if (trend.key === 'sbp') delete parsed.dbp;
    }
    const { valid, rejected } = validateVitals(parsed);
    if (valid.airway) {
      const s = this.store.getState();
      valid.airway = mergeNotes(s.pendingVitals.airway ?? s.vitals.airway, valid.airway);
    }
    if (rejected.length) {
      const what = rejected.map((r) => `${VITAL_LABEL[r.key]} ${r.value}`).join(', ');
      this.reply(`${what} out of range. Dobara boliye.`);
      handled = true;
    }

    // 3. ABCDE observations: noted directly (they are findings, not numbers to range-check).
    const notes = parseAbcdeNotes(text);
    if (Object.keys(notes).length) {
      this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes });
      this.reply(notesReply(notes));
      handled = true;
    }

    if (Object.keys(valid).length) {
      const readback = readbackText(valid);
      this.store.dispatch({ type: 'SET_PENDING_VITALS', values: valid, readback });
      this.reply(readback);
      handled = true;
    }
    if (handled) this.setSnap({ hint: null });
    return handled;
  }

  private saveTrend(trend: TrendUpdate): boolean {
    const { valid, rejected } = validateVitals(trendValues(trend));
    if (rejected.length) {
      this.reply(`${rejected.map((r) => `${VITAL_LABEL[r.key]} ${r.value}`).join(', ')} out of range. Dobara boliye.`);
      return true;
    }
    const critical = isCriticalTrend(trend);
    this.store.dispatch({ type: 'SAVE_VITALS', values: valid, trend: { key: trend.key, trend: trend.trend } });
    if (this.notifiesEr) this.store.dispatch({ type: 'ER_UPDATE', text: trendSummary(trend), critical });
    this.reply(trendReply(trend, critical && this.notifiesEr));
    return true;
  }

  /** Optional AI follow-up (clinical prompt); its vitals still go through range checks + read-back. */
  protected askAi(text: string): boolean {
    if (this.ai.status() !== 'on') return false;
    const caseId = this.store.getState().caseId;
    void this.ai
      .ask({ utterance: text, role: this.speaker() === 'er' ? 'er' : 'emt', memoryContext: buildMemoryContext(this.store.getState(), { role: this.speaker() === 'er' ? 'er' : 'emt' }) })
      .catch(() => null)
      .then((res) => {
        if (this.store.getState().caseId !== caseId) return;
        if (!res?.reply) {
          this.fallback();
          return;
        }
        this.reply(res.reply);
        if (res.abcde) this.store.dispatch({ type: 'SET_ABCDE_NOTES', notes: res.abcde as Partial<Record<AbcdeLetter, string>> });
        if (res.vitals) {
          const { valid } = validateVitals(res.vitals as VitalsValues);
          if (Object.keys(valid).length) {
            const readback = readbackText(valid);
            this.store.dispatch({ type: 'SET_PENDING_VITALS', values: valid, readback });
            this.reply(readback);
          }
        }
      });
    return true;
  }

  /** Off-script: never fail silently - name what is still needed and how to say it. */
  protected fallback(): void {
    const hint = emtHint(this.store.getState().vitals);
    this.setSnap({ hint });
    this.reply(hint);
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

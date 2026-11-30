import { isConfirm, isNo } from '../logic/keywords';
import { mergeNotes, parseVitals, readbackText, validateVitals, VITAL_LABEL } from '../logic/vitals';
import type { StoreHandle } from '../state/storeCore';
import { Emitter } from '../utils/misc';
import { speechRecognitionSupported, VoiceInput } from '../voice/recognition';
import { speak } from '../voice/tts';
import { initialMicState, isLowConfidence, type MicState } from './micState';

export const EMT_HINT = 'Didn’t catch vitals — try: SpO2 90, BP 95 by 60, RR 28, eyes open to pain';

/**
 * EMT handoff: en-IN speech -> plain-code vitals parser -> range check ->
 * spoken read-back -> saved only on "confirm" / "haan".
 */
export class EmtEngine extends Emitter<MicState> {
  private store: StoreHandle;
  private voice: VoiceInput | null = null;

  constructor(store: StoreHandle) {
    super(initialMicState());
    this.store = store;
    store.subscribe((a) => {
      if (a.type === 'RESET') this.setMic(false);
    });
  }

  handleUtterance(rawText: string, confidence = 1): void {
    const text = rawText.trim();
    if (!text) return;
    this.setSnap({ lastHeard: text });
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker: 'emt', text } });

    if (isLowConfidence(confidence)) {
      this.setSnap({ hint: EMT_HINT });
      this.reply('Saaf nahi suna. Dobara boliye.');
      return;
    }

    const { valid, rejected } = validateVitals(parseVitals(text));
    if (valid.airway) {
      const s = this.store.getState();
      valid.airway = mergeNotes(s.pendingVitals.airway ?? s.vitals.airway, valid.airway);
    }

    if (rejected.length) {
      const what = rejected.map((r) => `${VITAL_LABEL[r.key]} ${r.value}`).join(', ');
      this.reply(`${what} out of range. Dobara boliye.`);
    }

    if (Object.keys(valid).length) {
      this.setSnap({ hint: null });
      const readback = readbackText(valid);
      this.store.dispatch({ type: 'SET_PENDING_VITALS', values: valid, readback });
      this.reply(readback);
      return;
    }
    if (rejected.length) {
      this.setSnap({ hint: null });
      return;
    }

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
    // Off-script: never fail silently - show an inline helper and say it.
    this.setSnap({ hint: EMT_HINT });
    this.reply(EMT_HINT);
  }

  /** Manual ER pre-alert (the reducer also auto-sends on RED / head injury / not breathing). */
  sendErAlert(): void {
    this.store.dispatch({ type: 'SEND_ER_ALERT' });
  }

  adjustEta(deltaMinutes: number): void {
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
    this.reply('Saved.');
  }

  discard(): void {
    this.store.dispatch({ type: 'DISCARD_PENDING_VITALS' });
    this.reply('Discarded. Dobara boliye.');
  }

  markArrived(): void {
    if (!this.store.getState().started) return;
    this.store.dispatch({ type: 'SET_ARRIVED' });
  }

  setWalking(value: boolean): void {
    this.store.dispatch({ type: 'SET_WALKING', value });
  }

  setMic(on: boolean): void {
    if (!on) {
      this.voice?.stop();
      this.setSnap({ on: false, listening: false });
      return;
    }
    if (!speechRecognitionSupported()) {
      this.setSnap({ on: false, error: 'Voice input needs Chrome or Edge. Type the handoff below instead.' });
      return;
    }
    if (!this.voice) {
      this.voice = new VoiceInput({
        lang: 'en-IN',
        onResult: (t, c) => this.handleUtterance(t, c),
        onListeningChange: (listening) => this.setSnap({ listening }),
        onError: (error) => this.setSnap({ error }),
        onStopped: () => this.setSnap({ on: false, listening: false }),
      });
    }
    this.setSnap({ on: true, error: null });
    this.voice.start();
  }

  toggleMic(): void {
    this.setMic(!this.snap.on);
  }

  private reply(text: string) {
    this.store.dispatch({ type: 'ADD_TRANSCRIPT', entry: { speaker: 'system', text } });
    void speak(text, 'en-IN');
  }
}

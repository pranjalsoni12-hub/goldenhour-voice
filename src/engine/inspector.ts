import type { StoreHandle } from '../state/storeCore';
import { releaseBystanderAudio } from '../voice/audioOwner';
import { cancelSpeech } from '../voice/tts';
import type { DashboardVoice } from './dashboardVoice';

/**
 * Eval Inspector: an engineering verification overlay outside the clinical workflow.
 * Opening it stops every mic and every sound on all three screens at once; closing it
 * returns to the clinical screen that was showing (its engine resumes by itself).
 */
export function openInspector(store: StoreHandle, dashboards: { emt: DashboardVoice; er: DashboardVoice }): void {
  releaseBystanderAudio();
  dashboards.emt.setMic(false);
  dashboards.er.setMic(false);
  cancelSpeech();
  store.setLocal({ inspector: true }); // the bystander engine suspends; dashboards release ownership
}

export function closeInspector(store: StoreHandle): void {
  store.setLocal({ inspector: false });
}

export function toggleInspector(store: StoreHandle, dashboards: { emt: DashboardVoice; er: DashboardVoice }): void {
  if (store.getLocal().inspector) closeInspector(store);
  else openInspector(store, dashboards);
}

import type { LocalState, View } from '../types';

/** The clinical workflow: four screens (four agents). The Eval Inspector is NOT one of them. */
export const PRIMARY_VIEWS: ReadonlyArray<{ id: View; label: string; short: string }> = [
  { id: 'bystander', label: '108 Bystander Call', short: '108 Call' },
  { id: 'emt', label: 'EMT Dashboard', short: 'EMT' },
  { id: 'er', label: 'ER Trauma Bay', short: 'ER' },
  { id: 'hub', label: "Doctor's Hub", short: 'Hub' },
];

/**
 * The clinical screen that owns audio in this tab right now - null while the Eval Inspector
 * overlay is open, so every engine stays silent with its mic off until it closes.
 */
export const activeScreen = (local: Pick<LocalState, 'view' | 'inspector'>): View | null => (local.inspector ? null : local.view);

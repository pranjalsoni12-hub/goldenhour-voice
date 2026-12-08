import type { LocalState, View } from '../types';

/** The clinical workflow: exactly three screens. The Eval Inspector is NOT one of them. */
export const PRIMARY_VIEWS: ReadonlyArray<{ id: View; label: string }> = [
  { id: 'bystander', label: 'Bystander WhatsApp' },
  { id: 'emt', label: 'EMT Dashboard' },
  { id: 'er', label: 'ER Trauma Bay' },
];

/**
 * The clinical screen that owns audio in this tab right now - null while the Eval Inspector
 * overlay is open, so every engine stays silent with its mic off until it closes.
 */
export const activeScreen = (local: Pick<LocalState, 'view' | 'inspector'>): View | null => (local.inspector ? null : local.view);

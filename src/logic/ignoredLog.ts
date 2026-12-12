import type { IgnoreReason } from './ambient';
import type { SttDropReason } from '../ai/sttFilter';

/**
 * Utterances the agents deliberately ignored as background speech (PA, other-script noise,
 * bare filler, or the AI's {"ignore": true}). Kept out of the clinical transcript; the Eval
 * Dashboard reads it to show that noise was dropped silently instead of answered.
 */
export interface IgnoredTurn {
  at: number;
  screen: string;
  text: string;
  /** 'echo' = a protected briefing's own words heard back on a clinical screen. */
  reason: IgnoreReason | SttDropReason | 'ai' | 'echo';
}

let log: IgnoredTurn[] = [];

export function noteIgnored(screen: string, text: string, reason: IgnoredTurn['reason'], at = Date.now()): void {
  log = [...log, { at, screen, text, reason }].slice(-100);
}

export const ignoredTurns = (): readonly IgnoredTurn[] => log;

export function resetIgnoredLog(): void {
  log = [];
}

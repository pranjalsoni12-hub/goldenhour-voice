import type { Speaker } from '../types';

/**
 * Who said it, in words the crew reads at a glance. The assistant's own turns and timeline
 * events (accept, divert) are both "GoldenHour Voice"; events are styled apart in the UI.
 */
export const TRANSCRIPT_LABEL: Record<Speaker, string> = {
  bystander: 'Bystander',
  emt: 'EMT',
  er: 'ER Doctor',
  bot: 'GoldenHour Voice',
  system: 'GoldenHour Voice',
};

export const transcriptLabel = (speaker: Speaker): string => TRANSCRIPT_LABEL[speaker];

/** "EMT: SpO2 is dropping…" - one scannable line per turn. */
export const transcriptLine = (t: { speaker: Speaker; text: string }): string => `${transcriptLabel(t.speaker)}: ${t.text}`;

/** Timeline events (accept, divert, alerts) rather than spoken turns. */
export const isTimelineEvent = (speaker: Speaker) => speaker === 'system';

import type { Flag, GuideId, ScriptLine, SharedState } from '../types';
import { LINES } from './firstAid';

/**
 * Visual first-aid guides (Red Cross / IFRC bystander manuals), bundled locally as small
 * animated SVGs in /public/guides/ - nothing streams from the network. Each is pushed to
 * the companion feed once per case and announced by voice at the same moment.
 */
export interface GuideCard {
  id: GuideId;
  src: string;
  /** Feed caption (Devanagari) - also the WhatsApp mirror text. */
  text: string;
  /** Same caption in Bundeli (bystander dialect mode). */
  bun: string;
  subtitle: string;
  announce: ScriptLine;
}

export const GUIDE_CARDS: Record<GuideId, GuideCard> = {
  cpr: {
    id: 'cpr',
    src: '/guides/cpr.svg',
    text: '🎬 सीपीआर गाइड: दोनों हाथ छाती के बीच, ज़ोर से और तेज़, 100–120 प्रति मिनट।',
    bun: '🎬 सीपीआर गाइड: दोई हात छाती के बीच, जोर से और तेज़, 100–120 हर मिनट।',
    subtitle: 'CPR guide: centre of the chest, hard and fast, 100–120 per minute.',
    announce: LINES.guideCpr,
  },
  bleeding: {
    id: 'bleeding',
    src: '/guides/bleeding.svg',
    text: '🎬 खून रोकने की गाइड: साफ़ कपड़े से ज़ोर से दबाइए, ऊपर और कपड़ा रखिए।',
    bun: '🎬 खून रोकबे की गाइड: साफ़ कपड़ा जोर से दबाओ, ऊपर और कपड़ा राखो।',
    subtitle: 'Bleeding guide: firm direct pressure with a clean cloth; add more on top.',
    announce: LINES.guideBleeding,
  },
  recovery: {
    id: 'recovery',
    src: '/guides/recovery.svg',
    text: '🎬 करवट गाइड: सिर्फ़ उल्टी या घरघराहट हो तब, सिर-गर्दन एक सीध में।',
    bun: '🎬 करवट गाइड: बस उल्टी या घरघराहट होय तब, मूँड़-गरदन सूदी।',
    subtitle: 'Recovery position: only if vomiting / gurgling, head and neck in line.',
    announce: LINES.guideRecovery,
  },
};

/** CPR pulse ring period: one ring per compression at 110 / min. */
export const cprPulseSeconds = (bpm: number) => Number((60 / bpm).toFixed(3));

/** Possible spine / head trauma: the person must not be moved (IFRC), so no recovery-position guide. */
const DO_NOT_MOVE: readonly Flag[] = ['suspected_spine', 'suspected_head_injury', 'helmet_on', 'suspected_fracture'];

/**
 * Recovery position guide only for an unconscious person who IS breathing and shows no
 * sign of spine, head or limb trauma - and even then the card says "only if vomiting".
 */
export function recoveryGuideSafe(s: Pick<SharedState, 'flags' | 'breathing'>): boolean {
  return s.breathing === 'yes' && s.flags.includes('unconscious') && !s.flags.some((f) => DO_NOT_MOVE.includes(f));
}

export const guideAlreadySent = (s: Pick<SharedState, 'messages'>, id: GuideId) =>
  s.messages.some((m) => m.kind === 'guide' && m.guide === id);

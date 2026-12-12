import type { IndicatorGear, VoiceIndicatorId, VoiceTraumaIndicator } from '../types';

/**
 * Voice-reported trauma indicators (0 ms, deterministic, no LLM). On a basic phone there are no
 * photos - but the caller's words ("कान से खून", "कमर टेढ़ी है", "ट्रक के नीचे फँसा है") already
 * tell the crew and the ER what to prepare. Each cue becomes a structured indicator:
 * "Suspected … (from bystander call)" + a field caution + the gear to stage. Never a diagnosis.
 */
type Indicator = Omit<VoiceTraumaIndicator, 'at'>;

interface Rule {
  id: VoiceIndicatorId;
  suspectedInjury: string;
  caution: string;
  recommendedGear: IndicatorGear[];
  severity: 'red' | 'amber';
  cue: RegExp;
  /** In the same clause, cancels the cue ("खून नहीं है", "no bleeding", "होश में है"). */
  negation?: RegExp;
}

export const INDICATOR_RULES: readonly Rule[] = [
  {
    id: 'ear_nose_bleed',
    suspectedInjury: 'Suspected Skull Base / Head Injury',
    caution: 'Do not pack ear/nose; avoid nasal airway',
    recommendedGear: ['collar', 'suction', 'oxygen'],
    severity: 'red',
    cue: /(?:कान|नाक)\s*(?:से|में\s*से|मे\s*से|में|मे)?\s*(?:भी\s*)?(?:खून|ख़ून|पानी|तरल)|(?:kaan|kan|naak|nak)\s*(?:se|mein\s*se|me\s*se)?\s*(?:bhi\s*)?(?:khoon|khun|blood|paani|pani)|(?:ear|nose)\s*(?:is\s*)?bleed|bleeding\s*(?:from|out\s*of)\s*(?:the\s*|his\s*|her\s*)?(?:ear|nose)|(?:blood|fluid)\s*(?:from|coming\s*(?:out\s*)?(?:of|from)|in)\s*(?:the\s*|his\s*|her\s*)?(?:ear|nose)/i,
    negation: /(?:खून|ख़ून|khoon|khun|blood)\s*(?:नहीं|नही|nahi|nahin)(?!\s*(?:रुक|ruk))|\bno\s*(?:blood|bleeding)\b|\bnot\s*bleeding\b/i,
  },
  {
    id: 'head_trauma',
    suspectedInjury: 'Suspected Head Trauma / Airway Risk',
    caution: 'Protect airway; prioritize early GCS',
    recommendedGear: ['collar', 'suction', 'oxygen', 'dressings'],
    severity: 'red',
    cue: /(?:सर|सिर)\s*(?:से|में|मे|पर|पे)?\s*(?:भी\s*)?(?:खून|ख़ून|चोट|फट)|उल्टी|बेहोश|होश\s*(?:नहीं|नही)|(?:\bsar|\bsir)\s*(?:se|mein|me|par|pe)?\s*(?:bhi\s*)?(?:khoon|khun|chot|phat|fat)|\bult(?:i|ee)\b|\bbehosh|hosh\s*(?:nahi|nahin)|head\s*(?:injury|wound|trauma|bleed)|bleeding\s*from\s*(?:the\s*|his\s*|her\s*)?head|hit\s*(?:his|her|the)\s*head|vomit|unconscious|not\s*responding|unresponsive/i,
    negation: /होश\s*में\s*(?:है|हैं)|hosh\s*(?:mein|me)\s*hai|is\s*conscious|उल्टी\s*(?:नहीं|नही)|ulti\s*nahi|no\s*(?:head\s*injury|vomiting)|not\s*unconscious/i,
  },
  {
    id: 'spinal_limb',
    suspectedInjury: 'Suspected Spinal / Pelvic / Limb Trauma',
    caution: 'Strict spinal immobilization — log-roll only',
    recommendedGear: ['collar', 'spine_board'],
    severity: 'amber',
    cue: /कमर\s*(?:भी\s*)?(?:टेढ़ी|टेढी|मुड़ी|मुडी)|(?:पैर|टांग|टाँग|हाथ)\s*(?:भी\s*)?(?:टेढ़ा|टेढा|टेढ़ी|मुड़ा|मुडा|मुड़\s*गया)|रीढ़|रीढ|पीठ\s*(?:में|मे)?\s*(?:चोट|दर्द)|गर्दन\s*(?:में|मे)?\s*(?:चोट|दर्द)|हिल\s*(?:नहीं|नही)\s*(?:पा|रहा|रही|सक)|सुन्न|kamar\s*(?:bhi\s*)?(?:tedhi|terhi|tedi|mudi)|(?:pair|taang|tang|haath)\s*(?:bhi\s*)?(?:tedha|terha|teda|muda)|reedh|\bridh|peeth\s*(?:mein|me)?\s*(?:chot|dard)|gardan\s*(?:mein|me)?\s*(?:chot|dard)|hil\s*(?:nahi|nahin)\s*(?:pa|raha|rahi|sak)|\bsunn\b|waist\s*(?:is\s*)?(?:tilted|twisted|bent)|leg\s*(?:is\s*)?(?:bent|twisted|broken)|\btwisted\b|spinal|\bspine\b|back\s*pain|neck\s*pain|can'?t\s*move\s*(?:his|her|the)\s*(?:legs?|body)|\bnumb/i,
    negation: /no\s*(?:back|neck)\s*pain|not\s*twisted|हिल\s*(?:रहा|रही)\s*(?:है|हैं)|hil\s*(?:raha|rahi)\s*hai/i,
  },
  {
    id: 'severe_bleeding',
    suspectedInjury: 'Suspected Major Hemorrhage / Shock Risk',
    caution: 'Prep pressure control & rapid IV access',
    recommendedGear: ['dressings', 'iv'],
    severity: 'red',
    cue: /बहुत\s*(?:सारा\s*|ज़्यादा\s*|ज्यादा\s*)?(?:खून|ख़ून)|(?:खून|ख़ून)\s*(?:बहुत|रुक\s*(?:नहीं|नही)|(?:नहीं|नही)\s*रुक)|(?:खून|ख़ून)\s*(?:की\s*)?(?:धार|फव्वारा)|bahut\s*(?:sara\s*|zyada\s*)?(?:khoon|khun)|(?:khoon|khun)\s*(?:bahut|ruk\s*(?:nahi|nahin)|(?:nahi|nahin)\s*ruk)|heavy\s*bleeding|bleeding\s*(?:a\s*lot|heavily|badly|profusely)|lot\s*of\s*blood|spurting|won'?t\s*stop\s*bleeding|bleeding\s*won'?t\s*stop/i,
    negation: /(?:खून|ख़ून|khoon|khun|bleeding)\s*(?:रुक\s*गया|ruk\s*gaya|stopped|has\s*stopped)|\bno\s*(?:heavy\s*)?bleeding\b/i,
  },
  {
    id: 'airway_chest',
    suspectedInjury: 'Suspected Airway / Cardiac / Chest Emergency',
    caution: 'Keep BVM, O2 & AED ready at door open',
    recommendedGear: ['aed', 'bvm', 'oxygen', 'suction'],
    severity: 'red',
    cue: /(?:साँस|सांस|श्वास)\s*(?:नहीं|नही|अटक|रुक)|(?:साँस|सांस)\s*(?:लेने\s*में\s*)?(?:तकलीफ|तकलीफ़|दिक्कत)|हाँफ|हांफ|(?:सीने|सीना|छाती)\s*(?:में|मे|पर|पे)?\s*(?:चोट|दर्द)|(?:saa?ns|swaas)\s*(?:nahi|nahin|atak|ruk)|gasping|not\s*breathing|chest\s*(?:injury|pain|wound|trauma)|chok(?:ing|e)|can'?t\s*breathe|(?:seene|chhati|chati)\s*(?:mein|me|par|pe)?\s*(?:chot|dard)/i,
    negation: /(?:साँस|सांस|saa?ns)\s*(?:आ\s*रही|चल\s*रही|ले\s*रहा|ले\s*रही|aa\s*rahi|chal\s*rahi|le\s*raha|le\s*rahi)|is\s*breathing|breathing\s*(?:normally|fine)/i,
  },
  {
    id: 'high_energy',
    suspectedInjury: 'High-Energy Multi-Trauma Mechanism',
    caution: 'Anticipate hidden internal injury / extrication',
    recommendedGear: ['collar', 'spine_board', 'dressings', 'oxygen'],
    severity: 'amber',
    cue: /फँसा|फंसा|फँसी|फंसी|उछल\s*कर|उछलकर|उड़\s*कर\s*गिर|ट्रक|हाईवे|तेज़\s*रफ़्तार|तेज\s*रफ्तार|(?:fansa|phansa|phasa|fasa|fansi|phansi)\b|uchhal\s*kar|uchal\s*kar|\btruck\b|highway|trapped|stuck\s*(?:inside|under)|pinned|thrown\s*(?:off|out|from)|flew\s*off|high\s*speed|rolled\s*over|overturned/i,
    negation: /(?:नहीं|नही)\s*फँस|nahi\s*(?:fansa|phansa)|not\s*trapped/i,
  },
];

/** Ambulance-kit names (logic/gear AMBULANCE_KIT) for each indicator gear id. */
export const INDICATOR_GEAR_KIT: Record<IndicatorGear, string> = {
  collar: 'Cervical collar',
  suction: 'Suction unit',
  oxygen: 'Oxygen',
  dressings: 'Trauma dressings',
  spine_board: 'Spine board',
  iv: 'IV fluids',
  aed: 'AED',
  bvm: 'BVM',
};

const CLAUSES = /[,.;!?।]|\s(?:और|लेकिन|मगर|and|but|aur|lekin|magar)\s/i;

/** Every indicator the utterance reports (one per kind, the first cue's clause as the quote). */
export function extractIndicators(raw: string): Indicator[] {
  const clauses = raw.replace(/\s+/g, ' ').split(CLAUSES).map((c) => c.trim()).filter(Boolean);
  const out: Indicator[] = [];
  for (const rule of INDICATOR_RULES) {
    const clause = clauses.find((c) => rule.cue.test(c) && !rule.negation?.test(c));
    if (!clause) continue;
    out.push({
      id: rule.id,
      cueQuote: clause.slice(0, 80),
      suspectedInjury: rule.suspectedInjury,
      caution: rule.caution,
      recommendedGear: [...rule.recommendedGear],
      severity: rule.severity,
    });
  }
  return out;
}

/** "Suspected Skull Base / Head Injury (from bystander call)". */
export const indicatorLabel = (v: Pick<VoiceTraumaIndicator, 'suspectedInjury'>) => `${v.suspectedInjury} (from bystander call)`;

/** Kit items the call's indicators recommend - staged first on the EMT checklist. */
export function recommendedFromCall(list: readonly Pick<VoiceTraumaIndicator, 'recommendedGear'>[] | undefined): Set<string> {
  return new Set((list ?? []).flatMap((v) => v.recommendedGear.map((g) => INDICATOR_GEAR_KIT[g])));
}

/** One plain-text line per indicator (referral email, MLC / handover reports, Hub case). */
export const indicatorLines = (list: readonly VoiceTraumaIndicator[] | undefined): string[] =>
  (list ?? []).map((v) => `Reported: "${v.cueQuote}" → ${indicatorLabel(v)} · ${v.caution}`);

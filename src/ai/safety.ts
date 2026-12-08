/**
 * Deterministic safety and persona backstops, shared by the server (`api/chat.ts`, every
 * provider reply) and the browser (every AI reply is checked again before it is spoken).
 */
export type SafetyRole = 'bystander' | 'emt' | 'er';

const EAR_NOSE = /(\bkaan\b|\bkan\b|\bnaak\b|\bnak\b|\bears?\b|\bnose\b|कान|नाक)/i;
const BLOCK = /(daba|press|plug|pack|thoos|thoons|\brui\b|cotton|band kar|bandh kar|block|\brok|दबा|ठूँस|ठूंस|ठूस|रुई|बंद कर|रोक)/i;
const NEGATION = /(\bmat\b|\bnahi\b|\bnahin\b|\bna\b|मत|नहीं|\bnever\b|\bdon'?t\b|\bdo not\b)/i;
const CPR_CONTEXT = /(\bcpr\b|सीपीआर|chhaati|chhati|छाती|\bchest|daba|दबा|\bpush|\bpress)/i;
const CPR_SLOW = /(dheere|dhire|धीरे|slowly|\bslow\b)/i;
const CPR_HOLD = /(\bhold|\brok|pakad|रोक|पकड़|दबाए रख|दबा के रख|daba ?(?:ke|ye|kar) rakh)/i;
const SECONDS = /(second|sec\b|सेकंड|सेकेंड)/i;
const MEDICINE = /(\bdawa\b|\bdawai\b|\bdava\b|\bdavai\b|tablet|\bgoli\b|paracetamol|painkiller|injection|medicine|ointment|दवा|दवाई|गोली|इंजेक्शन)/i;

/**
 * Deterministic backstop for the hard safety rules: an unsafe reply is treated as a
 * provider failure (next provider, or the app's scripted reply).
 */
export function violatesSafety(reply: string): boolean {
  // Judge each sentence on its own, so "koi dawai mat dijiye" (correct advice) passes while
  // "Naak mat chhuiye. Kaan mein rui daba dijiye." is still caught in its second sentence.
  const sentences = reply.split(/(?<=[.!?।])\s+/).filter(Boolean);
  return sentences.some((x) => {
    if (NEGATION.test(x)) return false;
    if (MEDICINE.test(x) || (EAR_NOSE.test(x) && BLOCK.test(x))) return true;
    // CPR must be fast and continuous: no "slowly", no "hold it for 1-2 seconds".
    return CPR_CONTEXT.test(x) && (CPR_SLOW.test(x) || (CPR_HOLD.test(x) && SECONDS.test(x)));
  });
}

// Persona/script backstop: the reply is spoken by a female hi-IN voice, so it must be
// Devanagari-only and never use male first-person forms.
const LATIN = /[A-Za-z]/;
const MALE_SELF = [
  /(?:रहा|गया|सकता|चुका)\s*(?:हूँ|हूं)/, // सुन रहा हूँ, समझ गया हूँ, बता सकता हूँ
  /(?:^|[\s,।!?"'])(?:मैं\s+)?समझ\s+गया(?=$|[\s,।!?."'])/, // "जी, समझ गया"
  /[ऊू][ँं]?गा(?=$|[\s,।!?."'])/, // करूँगा, बताऊँगा, दूँगा
];

/**
 * True when a reply would be a script or persona slip. Bystander (hi-IN voice): any Roman letter,
 * or a male self-reference. EMT / ER (en-IN voice, English expected): a male Hindi self-reference.
 */
export function violatesPersona(reply: string, role: SafetyRole = 'bystander'): boolean {
  const male = MALE_SELF.some((re) => re.test(reply));
  return role === 'bystander' ? LATIN.test(reply) || male : male;
}

/**
 * Deterministic safety and persona backstops, shared by the server (`api/chat.ts`, every
 * provider reply) and the browser (every AI reply is checked again before it is spoken).
 */
export type SafetyRole = 'bystander' | 'emt' | 'er';

const EAR_NOSE = /(\bkaan\b|\bkan\b|\bnaak\b|\bnak\b|\bears?\b|\bnose\b|कान|नाक)/i;
const BLOCK = /(daba|press|plug|pack|thoos|thoons|\brui\b|cotton|band kar|bandh kar|block|\brok|दबा|ठूँस|ठूंस|ठूस|रुई|बंद कर|रोक)/i;
const NEGATION = /(\bmat\b|\bnahi\b|\bnahin\b|\bna\b|मत|नहीं|\bnever\b|\bdon'?t\b|\bdo not\b)/i;
/**
 * An EXPLANATION of why not ("दबाने से खून अंदर जाता है", "pressing it can push blood back in") is the
 * answer to "खून क्यों न दबाऊँ?", never an instruction to press - a live probe lost exactly that answer.
 */
const EXPLAINS = /(?:दबाने|ठूँसने|ठूंसने|रोकने|बंद\s*करने)\s*से|(?:dabane|thoosne|rokne)\s*se|\b(?:pressing|plugging|packing|blocking)\b[^.!?]*\b(?:can|could|may|might|will|would)\b|क्योंकि|because/i;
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
    if (MEDICINE.test(x) || (EAR_NOSE.test(x) && BLOCK.test(x) && !EXPLAINS.test(x))) return true;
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

/**
 * Everyday English words a Hindi reply legitimately carries ("आपकी location", "ambulance", "CPR"),
 * written the way the hi-IN voice says them. Applied before the persona check, so a good answer
 * is never thrown away for one Latin word - a live test lost "location" answers that way and the
 * old warning was replayed instead. Real Roman Hindi ("aap theek hain") still fails the check.
 */
const LATIN_TERMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bGood\s+Samaritan\b/gi, 'गुड समैरिटन'],
  [/\blocations?\b/gi, 'लोकेशन'],
  [/\bambulances?\b/gi, 'एम्बुलेंस'],
  [/\blinks?\b/gi, 'लिंक'],
  [/\bphotos?\b/gi, 'फोटो'],
  [/\bvideos?\b/gi, 'वीडियो'],
  [/\bSMS\b/gi, 'एसएमएस'],
  [/\bGPS\b/gi, 'जीपीएस'],
  [/\bCPR\b/gi, 'सीपीआर'],
  [/\bhelmets?\b/gi, 'हेलमेट'],
  [/\bvisors?\b/gi, 'वाइज़र'],
  [/\bpetrol\b/gi, 'पेट्रोल'],
  [/\bpolice\b/gi, 'पुलिस'],
  [/\bhospital\b/gi, 'अस्पताल'],
  [/\blandmark\b/gi, 'लैंडमार्क'],
  [/\bSection\b/gi, 'सेक्शन'],
  [/\b(?:km|kilometres?|kilometers?)\b/gi, 'किलोमीटर'],
  [/\bminutes?\b/gi, 'मिनट'],
  [/\bEMT\b/g, 'ईएमटी'],
  [/\bOK\b|\bokay\b/gi, 'ठीक है'],
];
/**
 * A live call heard "is the patient talking or LAUGHING?" - the response check is "हिल रहा" (moving).
 * The laughing verb is matched by code point only, so the word itself appears nowhere in the repo.
 */
const LAUGH_FOR_MOVE = /(?:\u0939\u0901\u0938|\u0939\u0902\u0938)\s*(रहा|रही|रहे)/g;

/** Clean a Hindi bystander reply for speech: common English terms in Devanagari, "laughing" → "हिल रहा" (moving). */
export function cleanBystanderReply(reply: string): string {
  let out = reply.replace(LAUGH_FOR_MOVE, 'हिल $1');
  for (const [re, dev] of LATIN_TERMS) out = out.replace(re, dev);
  return out;
}

import type { Flag } from '../types';

/**
 * Deterministic keyword matching for Hindi / Hinglish / Bundelkhandi speech.
 * Chrome's hi-IN recogniser may return Latin (Hinglish) or Devanagari, so every
 * phrase is listed in both scripts. No ML, no LLM: same input -> same output.
 */
/**
 * Common Hinglish speech-to-text / SMS spellings, mapped to the forms the phrase lists use:
 * "saans nhi chal rhi" -> "saans nahi chal rahi", "khoon beh rha" -> "khoon beh raha".
 */
const ASR_SPELLINGS: ReadonlyArray<readonly [RegExp, string]> = [
  // Chrome writes 'ambulance' several ways in Devanagari (anusvara / half-n / ai matra): one form.
  [/(?:एंबुलेंस|अंबुलेंस|अम्बुलेंस|एम्बुलेन्स|एंबुलेन्स|ऐंबुलेंस|ऐम्बुलेंस|एम्बुलैंस|एंबुलैंस|एम्बूलेंस)/g, 'एम्बुलेंस'],
  [/\bambulence\b|\bambulanse\b|\bambulans\b/g, 'ambulance'],
  [/\bnhi\b/g, 'nahi'],
  [/\bnhin\b/g, 'nahin'],
  [/\bnahee\b/g, 'nahi'],
  [/\brhi\b/g, 'rahi'],
  [/\brha\b/g, 'raha'],
  [/\brhe\b/g, 'rahe'],
  [/\bgyi\b/g, 'gayi'],
  [/\bgya\b/g, 'gaya'],
  [/\bgye\b/g, 'gaye'],
  [/\bkr\b/g, 'kar'],
  [/\bbhot\b|\bbht\b/g, 'bahut'],
  [/\bsaas\b|\bsans\b|\bswaas\b|\bswas\b/g, 'saans'],
  // "सांस नहीं आ रही" is often written as "साथ नहीं आ रही" (साथ = with) - in a crash call that is the
  // breathing report, unless a vehicle / person is the subject ("एम्बुलेंस साथ नहीं आ रही").
  [/(?<!(?:एम्बुलेंस|ambulance|गाड़ी|गाडी|कोई|वो|वह|पुलिस|डॉक्टर)\s)(?:साथ|सात|साद|स्वास|स्वांस|श्वांस|सांसे|साँसें|सांसें)\s+नहीं\s+(आ|चल|ले)\s+(रही|रहा|रहे)/g, 'साँस नहीं $1 $2'],
  [/(?<!(?:ambulance|gaadi|gadi|koi|police|doctor)\s)\bsaath\s+nahi\s+(aa|chal|le)\s+(rahi|raha|rahe)\b/g, 'saans nahi $1 $2'],
  [/\bbreathing\s+(?:nahi|nahin|nhi)\b|\bbreath\s+(?:nahi|nahin)\b/g, 'not breathing'],
  [/\bkhun\b/g, 'khoon'],
];

export function normalize(text: string): string {
  let out = text
    .toLowerCase()
    .replace(/[।॥,.!?;:"“”‘’'()[\]{}]/g, ' ')
    .replace(/[-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, to] of ASR_SPELLINGS) out = out.replace(re, to);
  return out;
}

const tokens = (normalized: string) => normalized.split(' ').filter(Boolean);
const containsAny = (normalized: string, phrases: readonly string[]) => phrases.some((p) => normalized.includes(p));

export const HEAD_INJURY_PHRASES: readonly string[] = [
  'sar fat', 'sir fat', 'sar phat', 'sir phat', 'सर फट', 'सिर फट',
  'kaan se khoon', 'kaan mein khoon', 'kaan me khoon', 'कान में खून', 'कान से खून',
  'ear se khoon', 'naak se khoon', 'नाक से खून',
  'head injury', 'sir mein chot', 'sar mein chot', 'sir me chot', 'सर में चोट', 'सिर में चोट',
];

/**
 * Bleeding from the head itself, or a blow to it: a head-injury sign. Unlike ear / nose bleeding
 * these are NOT removed before bleeding is matched - a scalp wound still needs firm pressure.
 */
export const SCALP_INJURY_PHRASES: readonly string[] = [
  'sir se khoon', 'sar se khoon', 'sir se bahut khoon', 'sar se bahut khoon',
  'sir pe chot', 'sir par chot', 'sar pe chot', 'sar par chot',
  'सिर से खून', 'सर से खून', 'सिर से बहुत खून', 'सर से बहुत खून',
  'सिर पर चोट', 'सिर पे चोट', 'सर पर चोट', 'सर पे चोट',
];

/** "Helmet toot gaya": the helmet is still on and the head took a hard blow. */
export const BROKEN_HELMET_PHRASES: readonly string[] = [
  'helmet toot', 'helmet tut', 'helmet phat', 'helmet fat', 'हेलमेट टूट', 'हेलमेट फट',
];

export const FLAG_KEYWORDS: ReadonlyArray<{ flag: Flag; phrases: readonly string[] }> = [
  {
    flag: 'unconscious',
    phrases: [
      'behosh', 'hosh nahi', 'hosh nahin', 'hosh mein nahi', 'hosh me nahi', 'unconscious', 'बेहोश', 'होश नहीं', 'होश में नहीं',
      'आँख नहीं खोल', 'आंख नहीं खोल', 'aankh nahi khol', 'ankh nahi khol', 'जवाब नहीं दे रहा', 'जवाब नहीं दे रही', 'jawab nahi de raha', 'jawab nahi de rahi',
      // Bundeli
      'behos', 'hos naiyan', 'बेहोस', 'होस नइयाँ', 'होश नइयाँ', 'होस में नइयाँ',
    ],
  },
  {
    flag: 'helmet_on',
    phrases: [
      'helmet pehna', 'helmet pehne', 'helmet pahna', 'helmet pahne', 'helmet laga', 'helmet on', 'हेलमेट पहना', 'हेलमेट पहने', 'हेलमेट लगा',
      // A broken / cracked helmet is still on the head
      ...BROKEN_HELMET_PHRASES,
    ],
  },
  {
    flag: 'severe_bleeding',
    phrases: [
      'khoon beh raha', 'khoon beh rahi', 'khoon bah raha', 'khoon nikal raha', 'khun beh raha',
      'lohu beh rao', 'lohu bah rao', 'lohu beh raho', 'mora ke lohu beh rao', 'bleeding',
      'खून बह रहा', 'ख़ून बह रहा', 'खून निकल रहा', 'लोहू बह रओ', 'लोहू बह रहो', 'लहू बह रहा',
      // Bundeli
      'khoon beh rao', 'khoon bah rao', 'खून बह रओ', 'खून बै रओ', 'खून निकर रओ', 'लोहू बै रओ',
    ],
  },
  {
    flag: 'suspected_spine',
    phrases: ['gardan', 'kamar mein dard', 'kamar me dard', 'kamar main dard', 'गर्दन', 'गरदन', 'कमर में दर्द'],
  },
  {
    flag: 'suspected_fracture',
    phrases: [
      'haddi tooti', 'haddi toot', 'haddi tuti', 'ghutna', 'fracture', 'tedha', 'tedhi',
      'हड्डी टूट', 'घुटना', 'टेढ़ा', 'टेढा', 'टेढ़ी', 'टेढी',
    ],
  },
  {
    flag: 'not_breathing',
    phrases: [
      'saans nahi', 'saans nahin', 'sans nahi', 'saas nahi', 'swas nahi', 'not breathing', 'stopped breathing',
      'saans ruk', 'sans ruk', 'saans band', 'saans nahi le',
      'सांस नहीं', 'साँस नहीं', 'सास नहीं', 'श्वास नहीं', 'साँस रुक', 'सांस रुक', 'साँस बंद', 'सांस बंद',
      // Bundeli
      'saans naiyan', 'saans nai chal', 'साँस नइयाँ', 'सांस नइयाँ', 'साँस नईं', 'सांस नईं', 'साँस नई चल', 'सांस नई चल',
    ],
  },
  {
    flag: 'chest_pain',
    phrases: ['chhaati mein dard', 'chhati mein dard', 'chaati mein dard', 'chhati me dard', 'seene mein dard', 'chest pain', 'छाती में दर्द', 'सीने में दर्द'],
  },
  {
    flag: 'suspected_head_injury',
    phrases: [...HEAD_INJURY_PHRASES, ...SCALP_INJURY_PHRASES, ...BROKEN_HELMET_PHRASES, 'मूँड़ फट', 'मूड़ फट', 'मूँड़ में चोट', 'मूड़ में चोट'],
  },
];

/**
 * Bleeding from the ear / nose is a head-injury sign, NOT "severe bleeding to press on"
 * (IFRC: never plug the ear). Those phrases are removed before bleeding is matched, so
 * "kaan se khoon nikal raha" -> head injury only, while
 * "kaan se khoon aur pair se khoon beh raha" -> both.
 */
function withoutHeadPhrases(n: string): string {
  return HEAD_INJURY_PHRASES.reduce((acc, p) => acc.split(p).join(' '), n);
}

const BLOOD_WORDS = ['khoon', 'khun', 'blood', 'bleeding', 'खून', 'ख़ून', 'रक्त'];
/**
 * Blood mentioned ONLY as an ear / nose / head-wound bleed ("कान से खून निकल रहा है"): a head-injury
 * sign, never "severe bleeding" to press on - the AI's flag is dropped for such utterances.
 */
export function bloodOnlyFromHead(text: string): boolean {
  const n = normalize(text);
  return containsAny(n, BLOOD_WORDS) && !containsAny(withoutHeadPhrases(n), BLOOD_WORDS);
}

/**
 * "Not breathing" said naturally (live tests: "इसके सांस भी नहीं आ रही है" and the re-arrest
 * "फिर से नहीं आ रही साँस" were both missed - the phrase list needs the words side by side):
 *  - noun, up to 3 small words, then the negation: "सांस भी नहीं", "saans to bilkul nahi";
 *  - verb first: "नहीं आ रही सांस", "nahi le raha saans";
 *  - stopped: "सांस फिर रुक गई", "saans band ho gayi", "stopped breathing again".
 * Devanagari has no \b word boundaries: lookarounds on spaces instead.
 */
const BREATH = '(?:सांस|साँस|सास|श्वास|saans|breath)';
const BREATH_NEG = '(?:नहीं|नही|nahi|nahin)';
const BREATH_FILL = '(?:\\s+(?:भी|तो|फिर|से|बिल्कुल|अभी|अब|इसकी|उसकी|इसका|उसका|इनकी|उनकी|bhi|to|phir|se|bilkul|abhi|ab|iski|uski|inki|unki)){0,3}';
const NOT_BREATHING_RE = new RegExp(
  [
    `(?:^|\\s)${BREATH}${BREATH_FILL}\\s+${BREATH_NEG}(?=\\s|$)`,
    `(?:^|\\s)${BREATH_NEG}\\s+(?:आ|ले|चल|aa|le|chal)\\s+(?:रही|रहा|रहे|rahi|raha|rahe)(?:\\s+(?:है|हैं|hai|hain))?(?:\\s+(?:इसकी|उसकी|इसके|उसके|iski|uski|iske|uske))?\\s+${BREATH}(?=\\s|$)`,
    `(?:^|\\s)${BREATH}(?:\\s+(?:फिर से|फिर|दोबारा|phir se|phir|dobara))?\\s+(?:रुक|बंद|ruk|band)`,
    '\\b(?:stopped|stops) breathing\\b|\\bnot breathing\\b|\\bbreathing (?:has )?stopped\\b|\\bno breathing\\b',
  ].join('|'),
);
export const saysNotBreathing = (text: string) => NOT_BREATHING_RE.test(normalize(text));

/** All flags mentioned in an utterance (input may be raw or normalised). */
export function detectFlags(text: string): Flag[] {
  const n = normalize(text);
  const flags = FLAG_KEYWORDS.filter(({ flag, phrases }) =>
    containsAny(flag === 'severe_bleeding' ? withoutHeadPhrases(n) : n, phrases),
  ).map(({ flag }) => flag);
  if (!flags.includes('not_breathing') && NOT_BREATHING_RE.test(n)) flags.push('not_breathing');
  return flags;
}

/**
 * "Step finished, go on" phrases. Matched on WORD boundaries so "kar di" does not
 * fire on "kar dijiye" ("please do it"). Checked before every other step intent.
 */
const DONE = [
  'ho gaya', 'ho gya', 'hogaya', 'ho gayi', 'ho gaye', 'kar diya', 'kar di', 'kar liya', 'kar li', 'done', 'next',
  'aage bataiye', 'aage bataye', 'aage batao', 'aage kya', 'ab aage', 'agla', 'agla step',
  'हो गया', 'हो गई', 'हो गए', 'कर दिया', 'कर दी', 'कर लिया', 'कर ली',
  'आगे बताइए', 'आगे बताइये', 'आगे बताओ', 'आगे क्या', 'अब आगे', 'अगला',
  // Bundeli
  'ho gao', 'kar dao', 'kar lao', 'हो गओ', 'कर दओ', 'कर लओ', 'आगे को बताओ',
];
const BREATHING_YES = [
  'saans chal rahi', 'sans chal rahi', 'saans chal raha', 'saans aa rahi', 'saans aa gayi', 'saans le raha', 'saans le rahi',
  // English: a REPORT that breathing is back - never the bare word ("mouth to mouth breathing दे
  // दूँ?" and "is he breathing?" both ended CPR in a live test).
  'breathing again', 'breathing is back', 'breathing came back', 'he s breathing', 'she s breathing', 'is breathing now', 'सांस चल रही', 'साँस चल रही', 'सांस आ रही', 'साँस आ रही', 'सांस आ गई', 'साँस आ गई', 'सांस ले रहा',
  // "आने लगी" - breathing coming back: stop CPR on the FIRST hit (a live test needed it 3 times).
  'सांस आने लगी', 'साँस आने लगी', 'सांस आने लगा', 'साँस आने लगा', 'saans aane lagi', 'sans aane lagi', 'saans aane laga',
  'सांस लौट आई', 'साँस लौट आई', 'saans laut aayi', 'breathing now', 'he is breathing', 'she is breathing', 'started breathing',
  // Bundeli
  'saans chal rai', 'साँस चल रई', 'सांस चल रई', 'साँस आ रई', 'सांस आ रई',
];
const CPR_UNKNOWN = ['cpr nahi', 'cpr nahin', 'cpr नहीं', 'सीपीआर नहीं', 'सी पी आर नहीं', 'don t know cpr', 'dont know cpr'];
const YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'haji', 'ji', 'yes', 'yeah', 'yep', 'हाँ', 'हां', 'हा', 'जी', 'हाँजी', 'hao', 'हओ', 'हौ']);
const NO = new Set(['na', 'nahi', 'nahin', 'nai', 'no', 'nope', 'ना', 'नहीं', 'नही', 'नई', 'naiyan', 'नइयाँ', 'नईं']);
const CONFIRM = new Set(['confirm', 'confirmed', 'correct', 'haan', 'han', 'haa', 'yes', 'sahi', 'affirmative', 'हाँ', 'हां']);

const containsWord = (normalized: string, phrases: readonly string[]) => {
  const padded = ` ${normalized} `;
  return phrases.some((p) => padded.includes(` ${p} `));
};
export const isDone = (text: string) => containsWord(normalize(text), DONE);
/** "मुझे CPR देना नहीं आता", "CPR nahi aata", "I don't know CPR". */
const CPR_UNKNOWN_RE = /(?:\bcpr\b|सीपीआर|सी पी आर)\s*(?:(?:देना|dena|करना|karna|dene|karne)\s*)?(?:नहीं|नही|nahi|nahin)(?=\s|$)|(?:don ?t|do not) know (?:how to (?:do|give) )?cpr/;
export const isCprUnknown = (text: string) => {
  const n = normalize(text);
  return containsAny(n, CPR_UNKNOWN) || CPR_UNKNOWN_RE.test(n);
};

/** "आप गिनती गिनिए", "गिनती करो", "count karo", "count kijiye", "मेरे साथ गिनिए". */
const COUNT_REQUEST = /गिनती|गिनिए|गिनिये|गिनो|गिन के|\bginti\b|\bginiye\b|\bgino\b|\bcount (?:karo|kijiye|kariye|karna|for me|with me|out loud|aloud)\b|\b(?:you|please) count\b/;
export const isCountRequest = (text: string) => COUNT_REQUEST.test(normalize(text));

/**
 * During CPR: "I don't know how / teach me". Chrome often hears "सीपीआर देना नहीं आता" as
 * "प्यार देना नहीं आता" - only checked while CPR is running, where it can mean nothing else.
 */
const CPR_HOWTO = /(?:(?:cpr|सीपीआर|सी पी आर|पी आर|प्यार|pyaar|pyar|सीपीआर)\s*(?:देना|dena|करना|karna|kaise|कैसे)?\s*(?:नहीं आता|नहीं आती|nahi aata|nahi aati|कैसे|kaise))|(?:कैसे करूँ|कैसे करूं|कैसे दबाऊँ|कैसे दबाऊं|\bkaise (?:karu|karun|dabau|dabaun)\b|सिखाइए|सिखाइये|सिखाए|सिखाओ|\bsikhaiye\b|\bsikhao\b|\bteach me\b|\bhow do i (?:do|press|push)\b)/;
export const isCprHowTo = (text: string) => CPR_HOWTO.test(normalize(text));
export const isYes = (text: string) => tokens(normalize(text)).some((t) => YES.has(t));
const UNSURE = [
  'pata nahi', 'pata nahin', 'maloom nahi', 'malum nahi', 'samajh nahi', 'pakka nahi', 'पता नहीं', 'मालूम नहीं', 'समझ नहीं',
  // Bundeli
  'pato naiyan', 'pata naiyan', 'पतो नइयाँ', 'पता नइयाँ', 'पतो नईं', 'समझ नइयाँ',
];
/** "Pata nahi" = "I don't know" - must never be read as a NO (that would start CPR). */
export const isUnsure = (text: string) => containsAny(normalize(text), UNSURE);
export const isNo = (text: string) => !isYes(text) && !isUnsure(text) && tokens(normalize(text)).some((t) => NO.has(t));
/** A bare answer ("haan", "nahi ji", "haan hai") - long sentences that merely contain "na" are not answers. */
export const isShortAnswer = (text: string) => tokens(normalize(text)).length <= 4;
const NEGATED_CONFIRM = /\b(?:don ?t|do not|dont|nahi|nahin|mat|no)\b|मत|नहीं/;
/**
 * EMT read-back answers while a reading waits to be saved: a WHOLE short utterance that means
 * yes - "ठीक है", "ok", "haan ji", "save karo" - and Chrome's en-IN spelling of "हाँ" ("Huh").
 */
const BARE_CONFIRM =
  /^(?:ok|okay|ok ji|theek hai|thik hai|theek|ठीक है|ठीक|haan ji|han ji|ji haan|ji han|हाँ जी|हां जी|जी हाँ|जी हां|save|save it|save karo|सेव करो|सेव कर दो|huh|hmm|hm|ha|haa|ji|jee|जी|yes please|yeah|yep|sahi hai|correct hai|सही है|हाँ सही है|हां सही है)$/;
export const isBareConfirm = (text: string) => BARE_CONFIRM.test(normalize(text));
/** Discard only on a bare command (<= 3 words): "no", "nahi", "discard", "cancel", "गलत है", "don't save". */
const DISCARD_WORDS = new Set(['no', 'nope', 'nahi', 'nahin', 'नहीं', 'नही', 'na', 'ना', 'discard', 'cancel', 'wrong', 'galat', 'गलत', 'ग़लत', 'delete', 'scrap']);
export function isBareDiscard(text: string): boolean {
  const words = tokens(normalize(text));
  if (!words.length || words.length > 3) return false;
  return words.some((w) => DISCARD_WORDS.has(w)) || /^(?:don ?t|do not|mat) save/.test(words.join(' '));
}

/** "confirm" / "haan" / "yes, save it" - never "don't save". */
export const isConfirm = (text: string) => {
  const n = normalize(text);
  if (NEGATED_CONFIRM.test(n)) return false;
  return tokens(n).some((t) => CONFIRM.has(t)) || /\bsave (?:it|that|them)\b|\bgo ahead\b|\bsave karo\b/.test(n);
};

const PHOTO_QUESTION = ['photo dekh', 'photo dekha', 'फोटो देख', 'फ़ोटो देख', 'kya lag raha', 'क्या लग रहा'];
const BREATHING_HOW_TO = ['naak', 'नाक', 'kaise dekh', 'kaise check', 'कैसे देख', 'कैसे चेक'];

const HEARING_CHECK = [
  'sunai de raha', 'sunai de rahi', 'sunai de rhi', 'sunayi de raha', 'सुनाई दे रहा', 'सुनाई दे रही',
  'hello', 'helo', 'हेलो', 'हैलो', 'हलो',
  'aawaz aa rahi', 'awaaz aa rahi', 'awaz aa rahi', 'aawaj aa rahi', 'आवाज़ आ रही', 'आवाज आ रही',
  'samajh aa raha', 'samajh aa rahi', 'समझ आ रहा', 'समझ आ रही',
  'sun pa rahi', 'sun pa rahe', 'sun pa raha', 'सुन पा रही', 'सुन पा रहे', 'सुन पा रहा',
  // Bundeli
  'सुनाई दे रओ', 'सुनाई पर रओ', 'सुन रए का', 'आवाज़ आ रई', 'आवाज आ रई', 'हमारी आवाज़ आ रही', 'हमारी आवाज आ रही',
  // English (clinical screens: "can you listen to me?" went unanswered on the EMT and the Hub)
  'can you hear me', 'can you listen to me', 'are you listening', 'do you hear me', 'are you there', 'can you hear us',
  'सुन पा रही हैं', 'सुन रही हैं', 'sun rahi ho', 'sun rahe ho',
];
const PHOTO_OFFER = [
  'photo bheju', 'photo bhejun', 'photo bhej dun', 'photo bhej du', 'photo bhej doon',
  'फोटो भेजूं', 'फ़ोटो भेजूं', 'फोटो भेजूँ', 'फ़ोटो भेजूँ', 'फोटो भेज दूं', 'फ़ोटो भेज दूं', 'फोटो भेज दूँ', 'फ़ोटो भेज दूँ',
  // Sarvam codemix keeps English words in Latin script inside Hindi
  'photo भेजूं', 'photo भेजूँ', 'photo भेजू', 'photo भेज दूं', 'photo भेज दूँ', 'photo bhej sakta', 'फोटो भेज सकता', 'photo भेज सकता', 'send a photo', 'send photo',
];
const ASK_WHAT_TO_DO = [
  'kya karu', 'kya karun', 'kya kru', 'kya karoon', 'bataiye', 'bataye',
  'क्या करूं', 'क्या करूँ', 'क्या करू', 'बताइए', 'बताइये', 'बताएं',
  // Bundeli
  'का करें', 'का करूँ', 'का करों', 'अब का करें',
];

/** "Hello? Sunai de raha hai?" - the bystander is checking the line works. */
export const isHearingCheck = (text: string) => containsAny(normalize(text), HEARING_CHECK);
/**
 * A pure line check ("Hi, can you listen to me?", "क्या आप मुझे सुन पा रही हैं?") - nothing else
 * in it: answered at once on every screen, never sent to a parser or left silent.
 */
export const isBareHearingCheck = (text: string) => isHearingCheck(text) && tokens(normalize(text)).length <= 9 && !/\d/.test(text);
/** "Photo bheju?" - offering a photo (answer: use the camera icon). */
export const isPhotoOffer = (text: string) => containsAny(normalize(text), PHOTO_OFFER);
/** "Ab kya karu?" / "bataiye" - read the pinned card's instruction again. */
export const isAskWhatToDo = (text: string) => containsAny(normalize(text), ASK_WHAT_TO_DO);

/** Words that make an utterance a direct question to answer (not a report to acknowledge). */
const QUESTION_WORDS = [
  'क्या करूँ', 'क्या करूं', 'क्या करू', 'करना क्या', 'क्या करना', 'क्या करें', 'कैसे', 'कितनी', 'कितना', 'टाइम', 'कब ', 'बताइए', 'बताइये', 'बताओ',
  'kya karu', 'kya karun', 'kya karna', 'karna kya', 'kya karein', 'kaise', 'kitni', 'kitna', 'time', 'kab ', 'bataiye', 'batao',
  'what ', 'how ', 'when ',
];

/** A direct question ("करना क्या है?", "कितनी देर…", "टाइम बताइए") - it gets an answer, never a filler ack. */
export function isQuestionLike(text: string): boolean {
  if (/[?？]/.test(text)) return true;
  const n = ` ${normalize(text)} `;
  return QUESTION_WORDS.some((w) => n.includes(w.endsWith(' ') ? ` ${w}` : w));
}

/** "Photo dekh ke batao kya lag raha hai?" */
export const isPhotoQuestion = (text: string) => containsAny(normalize(text), PHOTO_QUESTION);

/** "Naak ke paas haath rakhun?" / "kaise dekhu?" - but not "naak se khoon" (that's a head-injury sign). */
export function isBreathingHowTo(text: string): boolean {
  const n = normalize(text);
  return containsAny(n, BREATHING_HOW_TO) && !containsAny(n, HEAD_INJURY_PHRASES);
}

/** "haan, saans chal rahi hai" -> true. Never true if the same utterance says "saans nahi". */
export function isBreathingYes(text: string): boolean {
  // A question ("is he breathing?", "क्या साँस आ रही है?") or a rescue-breath question is never a report.
  if (isMouthToMouth(text) || /\?\s*$/.test(text.trim()) || /^\s*(?:is|does|can|should)\b/i.test(text.trim()) || /^\s*क्या\s/.test(text.trim())) return false;
  const n = normalize(text);
  return containsAny(n, BREATHING_YES) && !detectFlags(n).includes('not_breathing');
}

/** A bare "आने लगी" / "aane lagi" - during CPR that can only mean breathing is coming back. */
export const isComingBack = (text: string) => /(?:^|\s)(?:आने लगी|आने लगा|aane lagi|aane laga|aa rahi hai ab|आ रही है अब)(?:\s|$)/.test(normalize(text)) && !detectFlags(normalize(text)).includes('not_breathing');

/**
 * The bystander could NOT do the step: "नहीं हो पा रहा", "कपड़ा नहीं है", "मैं नहीं कर पा रहा",
 * "patient trapped", "can't do it". Returns why (crew-facing) or null.
 */
const UNABLE_RE =
  /नहीं हो पा (?:रहा|रही)|नहीं कर पा (?:रहा|रही|रहे|या|यी)|नहीं कर सक(?:ता|ती|ते)|कपड़ा नहीं|कपडा नहीं|फँस|फंस|nahi ho pa (?:raha|rahi)|nahi kar pa (?:raha|rahi|ya)|nahi kar sak|kapda nahi|kapde nahi|phans|fans gaya|trapped|stuck|can ?t do|cannot do|can not do|unable|not able|couldn ?t|could not|no cloth|nothing to press|hath nahi pahunch|हाथ नहीं पहुँच|हाथ नहीं पहुंच|traffic (?:bahut|zyada)|ट्रैफ़िक बहुत|ट्रैफिक बहुत/;
export function unableReason(text: string): string | null {
  const n = normalize(text);
  if (!UNABLE_RE.test(n)) return null;
  if (/कपड़ा|कपडा|kapd|cloth|nothing to press/.test(n)) return 'no cloth on scene';
  if (/फँस|फंस|phans|fans gaya|trapped|stuck/.test(n)) return 'patient trapped';
  if (/हाथ नहीं पहु|hath nahi pahunch/.test(n)) return 'cannot reach the patient';
  if (/traffic|ट्रैफ/.test(n)) return 'scene not safe (traffic)';
  return 'bystander unable';
}

/**
 * "Ambulance aa gayi" / "doctor aa gaye" / "handoff done" - the crew has taken over.
 * Only arrival (aa gayi / pahunch gayi) counts; "ambulance aa rahi hai" (on its way) does not.
 */
const ARRIVED = [
  'ambulance aa gayi', 'ambulance aa gai', 'ambulance aa gaya', 'ambulance aa gaye', 'ambulance agayi', 'ambulance aagayi',
  'ambulance pahunch gayi', 'ambulance pahuch gayi', 'ambulance arrived', 'ambulance is here', 'ambulance aa go',
  'doctor aa gaye', 'doctor aa gaya', 'doctor aa gayi', 'doctor sahab aa gaye', 'handoff done', 'handover done', 'hand over done',
  'आ गई है एम्बुलेंस', 'आ गई एम्बुलेंस', 'आ गयी एम्बुलेंस', 'aa gayi ambulance', 'aa gai ambulance',
  'एम्बुलेंस आ गई', 'एम्बुलेंस आ गयी', 'एम्बुलेंस आ गया', 'एम्बुलेंस आ गए', 'एंबुलेंस आ गई', 'एंबुलेंस आ गया', 'एम्बुलेंस पहुँच गई',
  'एम्बुलेंस पहुंच गई', 'एम्बुलेंस आ गओ', 'एम्बुलेंस आ गई है', 'डॉक्टर आ गए', 'डॉक्टर आ गया', 'डॉक्टर साहब आ गए', 'डाक्टर आ गए',
  'हैंडओवर हो गया',
];
/** Who arrives: the ambulance / 108 / the vehicle / the doctor. */
const ARRIVAL_SUBJECT = /(?:ambulance|एम्बुलेंस|\b108\b|१०८|गाड़ी|गाडी|\bgaadi\b|\bgadi\b|doctor|डॉक्टर|डाक्टर)/;
/** ...has come (any word order around the subject). */
const ARRIVAL_VERB = /(?:आ गई|आ गयी|आ गया|आ गए|आ गओ|आ गईं|आ चुकी|पहुँच गई|पहुंच गई|पहुँच गया|पहुंच गया|पहुँच गए|पहुंच गए|\baa (?:gayi|gai|gaya|gaye|go|chuki)\b|\b(?:agayi|aagayi|agai)\b|\bpahu?n?ch (?:gayi|gai|gaya|gaye)\b|\bis here\b|\bare here\b|\bhas arrived\b|\barrived\b|\bhas come\b|\bhas reached\b|\breached\b|\bhere now\b)/;
/** Not (yet) / a question. */
const NOT_ARRIVAL = /(?:नहीं आई|नहीं आया|नहीं आए|नहीं पहुँच|नहीं पहुंच|अभी तक नहीं|\bnahi (?:aayi|ayi|aai|aaya|pahunchi)\b|\bnot (?:here|arrived|yet|come)\b|\bhasn'?t\b|\bkab\b|कब|क्या|\bkya\b|\bwhen\b)/;
/** The crash story ("पीछे से गाड़ी आ गई और टक्कर मार दी") - only matters when the subject is just "गाड़ी". */
const CRASH_STORY = /(?:टक्कर|takkar|ठोक|मार दी|मार दिया|\bhit\b|\bcrash|accident|एक्सीडेंट|पीछे से|सामने से|\bpeeche se\b|\bsamne se\b)/;
const CREW_WORD = /(?:ambulance|एम्बुलेंस|\b108\b|१०८|doctor|डॉक्टर|डाक्टर)/;

/**
 * The crew is here: a fixed phrase, or the ambulance / vehicle / doctor + "has come" in ANY word
 * order ("आ गई एंबुलेंस", "एम्बुलेंस आ गई", "गाड़ी आ गई", "ambulance is here", "ambulance arrived").
 * Questions, negations and the crash story never count.
 */
export function isAmbulanceArrived(text: string): boolean {
  if (/[?？]/.test(text)) return false;
  const n = normalize(text);
  if (NOT_ARRIVAL.test(n)) return false;
  if (CRASH_STORY.test(n) && !CREW_WORD.test(n)) return false;
  if (containsAny(n, ARRIVED)) return true;
  return ARRIVAL_SUBJECT.test(n) && ARRIVAL_VERB.test(n);
}

// ---------------------------------------------------------------- off-script scene realities

const WATER_FOOD: readonly string[] = [
  'paani', 'pani ', 'pani?', 'पानी', 'khana', 'khaana', 'खाना', 'chai', 'चाय', 'juice', 'जूस', 'glucose', 'ग्लूकोज', 'ग्लूकोज़',
  'pila', 'पिला', 'pilau', 'पिलाऊँ', 'पिलाएँ', 'पिलाएं', 'khila', 'खिला', 'muh mein kuch', 'मुँह में कुछ', 'मुंह में कुछ',
  'dawa de', 'dawai de', 'दवा दे', 'दवाई दे', 'दवा दूँ', 'दवाई दूँ', 'goli de', 'गोली दे', 'painkiller', 'medicine de',
  // Bundeli
  'पिवा', 'पिया दें', 'पिया दओ', 'खवा',
];
const VOMITING: readonly string[] = [
  'ulti', 'ulati', 'उल्टी', 'उलटी', 'vomit', 'ukai', 'उबकाई', 'ओकाई', 'jhaag', 'झाग', 'gurgl', 'घरघर',
];
const CROWD: readonly string[] = [
  'bheed', 'bheer', 'bhid', 'भीड़', 'भीड', 'crowd', 'log jama', 'log ikattha', 'लोग जमा', 'लोग इकट्ठा', 'लोग घेर', 'सब लोग देख',
  'लोगन की भीड़', 'भीड़ लग',
];
const FEAR: readonly string[] = [
  'dar lag', 'darr lag', 'डर लग', 'ghabra raha', 'ghabra rahi', 'घबरा रहा', 'घबरा रही', 'घबराहट', 'mujhse nahi hoga', 'मुझसे नहीं होगा',
  'haath kaanp', 'हाथ काँप', 'हाथ कांप', 'scared', 'panic', 'रोना आ', 'kya karun kuch samajh', 'डर रओ', 'डर लग रओ', 'घबरा रए',
];
const MOVE_PATIENT: readonly string[] = [
  'utha ke', 'utha kar', 'uthakar', 'uthaun', 'utha le', 'उठा के', 'उठाके', 'उठा कर', 'उठाकर', 'उठाऊँ', 'उठाएँ', 'उठाएं', 'उठा लें', 'उठा लूँ',
  'gaadi mein daal', 'gadi mein daal', 'gaadi me daal', 'गाड़ी में डाल', 'गाडी में डाल', 'गाड़ी में ले', 'auto mein', 'ऑटो में',
  'hospital le ja', 'hospital le chal', 'अस्पताल ले जा', 'अस्पताल ले चल', 'side mein kar', 'सड़क से हटा', 'किनारे कर',
  // Bundeli
  'उठा लें का', 'गाड़ी में धर', 'ले चलें का',
];

export type OffScriptIntent = 'move' | 'vomit' | 'water' | 'crowd' | 'fear' | 'eta';

/** "When will the ambulance come / how far is it?" - needs the ambulance (or "it") AND a when / how-far word. */
const AMBULANCE_WORD = /(?:ambulance|ambulans|एम्बुलेंस|एंबुलेंस|अम्बुलेंस|\b108\b|१०८|gaadi|गाड़ी|गाडी)/;
const WHEN_FAR = /(?:\bkab\b|कब|kitni (?:der|door|dur)|कितनी (?:देर|दूर)|कितना (?:time|टाइम|समय|वक्त|वक़्त)|kitna (?:time|samay|waqt)|आने में|aane mein|aane me|kitti door|कितेक|how far|how long|when will|\beta\b|pahunchegi|पहुँचेगी|पहुंचेगी|aayegi|ayegi|aaegi|आएगी|आयेगी|आहे)/;
/** Standalone "how far is it?" while waiting for the ambulance. */
const HOW_FAR_ALONE = ['कितनी दूर है', 'kitni door hai', 'kitni dur hai', 'how far is it', 'कितेक दूर है'];

/**
 * "How long?" said on its own while waiting - callers rarely repeat the word ambulance:
 * "कितनी देर में आ रही है", "टाइम बताइए", "कब तक पहुँचेगी".
 */
const ETA_ALONE = [
  'कितनी देर में', 'कितनी देर लगेगी', 'कितनी देर और', 'कितना टाइम', 'कितना समय', 'टाइम बताइए', 'टाइम बताइये', 'टाइम बताओ', 'टाइम बता दो',
  'कब तक आ', 'कब तक पहुँच', 'कब तक पहुंच', 'कब पहुँचेगी', 'कब पहुंचेगी', 'कब आएगी', 'कब आयेगी',
  'kitni der mein', 'kitni der me', 'kitni der lagegi', 'kitni der aur', 'kitna time', 'kitna samay', 'time bataiye', 'time batao', 'time bata do',
  'kab tak aa', 'kab tak pahunch', 'kab tak pahuch', 'kab aayegi', 'kab ayegi', 'kab pahunchegi',
];
/** "How long do I keep pressing?" is about first aid, not the ambulance. */
const FIRST_AID_DURATION = /(?:दबा|दबाऊँ|दबाऊं|पकड़|रखूँ|रखूं|रखना|रोक|daba|pakad|rakhu|rakhna|press|hold|cpr|सीपीआर)/;

/** True for a question about when the 108 ambulance will arrive. Arrival itself ("aa gayi") never matches. */
export function isAmbulanceEtaQuestion(text: string): boolean {
  const n = ` ${normalize(text)} `;
  if (isAmbulanceArrived(text)) return false;
  if ((AMBULANCE_WORD.test(n) && WHEN_FAR.test(n)) || containsAny(n, HOW_FAR_ALONE)) return true;
  return containsAny(n, ETA_ALONE) && !FIRST_AID_DURATION.test(n);
}

/**
 * Common off-script crash-scene questions, most safety-critical first: lifting / moving the
 * patient, vomiting, giving water / food / medicine, the crowd, the caller's own fear.
 */
export function offScriptIntent(text: string): OffScriptIntent | null {
  const n = ` ${normalize(text)} `;
  if (isAmbulanceEtaQuestion(text)) return 'eta';
  if (containsAny(n, MOVE_PATIENT)) return 'move';
  if (containsAny(n, VOMITING)) return 'vomit';
  if (containsAny(n, WATER_FOOD)) return 'water';
  if (containsAny(n, CROWD)) return 'crowd';
  if (containsAny(n, FEAR)) return 'fear';
  return null;
}

// ---------------------------------------------------------------- WhatsApp check

const WA_YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'haji', 'yes', 'yeah', 'yep', 'हाँ', 'हां', 'हा', 'हाँजी', 'hao', 'हओ', 'हौ']);
const WA_NO = new Set(['na', 'nahi', 'nahin', 'nai', 'no', 'nope', 'ना', 'नहीं', 'नही', 'नई', 'naiyan', 'नइयाँ', 'नईं']);
/** Words that may surround the answer ("No, I don't have WhatsApp", "हाँ, मेरे फ़ोन में WhatsApp है"). */
const WA_FILLER = new Set([
  'ji', 'जी', 'है', 'हैं', 'hai', 'hain', 'मेरे', 'मेरा', 'पास', 'mere', 'mera', 'paas', 'pass', 'में', 'mein', 'me',
  'whatsapp', 'whatsap', 'watsapp', 'व्हाट्सऐप', 'वॉट्सऐप', 'व्हाट्सएप', 'वाट्सएप', 'वाट्सऐप', 'smartphone', 'smart', 'phone', 'mobile',
  'फ़ोन', 'फोन', 'मोबाइल', 'i', 'have', 'has', 'don', 't', 'dont', 'do', 'not', 'got', 'a', 'an', 'on', 'my', 'it', 'sir', 'madam',
  // Bundeli
  'तुमाए', 'हमाए', 'हमाओ', 'लिंगा',
]);

/** A basic / keypad phone (no WhatsApp). */
const BASIC_PHONE = [
  'कीपैड', 'keypad', 'key pad', 'बटन वाला', 'बटन वाले', 'button wala', 'button phone', 'सादा फ़ोन', 'सादा फोन', 'saada phone', 'sada phone',
  'छोटा फ़ोन', 'छोटा फोन', 'chhota phone', 'basic phone', 'basic mobile', 'simple phone', 'feature phone', 'jio phone', 'जियो फ़ोन', 'जियो फोन',
  'smartphone nahi', 'स्मार्टफ़ोन नहीं', 'स्मार्टफोन नहीं', 'smart phone nahi',
  'नंबर वाला फोन', 'नंबर वाला फ़ोन', 'नंबर वाले फोन', '9 नंबर वाला', 'number wala phone', 'number wala fone', 'number vala phone',
];
const SMARTPHONE_YES = ['स्मार्टफ़ोन है', 'स्मार्टफोन है', 'smartphone hai', 'smart phone hai', 'android hai', 'एंड्रॉइड है'];

/**
 * Answer to "क्या आपके पास WhatsApp है?": true / false, or null when the utterance is anything
 * else. Only a short reply made entirely of yes or no words plus fillers counts, so a scene
 * report such as "साँस नहीं ले रहा" is never taken as the answer.
 */
export function whatsappReply(text: string): boolean | null {
  if (detectFlags(text).length || isUnsure(text) || isAmbulanceArrived(text)) return null;
  // Natural phone descriptions: "मेरे पास छोटा कीपैड फ़ोन है" (no) / "स्मार्टफ़ोन है" (yes).
  const n = ` ${normalize(text)} `;
  if (containsAny(n, BASIC_PHONE)) return false;
  if (containsAny(n, SMARTPHONE_YES)) return true;
  const words = tokens(normalize(text));
  if (!words.length || words.length > 8) return null;
  let yes = false;
  let no = false;
  for (const w of words) {
    if (WA_YES.has(w)) yes = true;
    else if (WA_NO.has(w)) no = true;
    else if (!WA_FILLER.has(w)) return null;
  }
  if (yes && no) return null;
  if (no) return false;
  if (yes) return true;
  if (words.every((w) => w === 'ji' || w === 'जी')) return true; // a bare "जी"
  // "है" / "WhatsApp है" / "व्हाट्सएप hai": only fillers, saying it exists.
  if (words.some((w) => w === 'है' || w === 'हैं' || w === 'hai' || w === 'hain')) return true;
  // "I have WhatsApp" -> yes; "I don't have WhatsApp" -> no.
  if (!words.includes('have')) return null;
  return words.some((w) => w === 'don' || w === 'dont' || w === 'not') ? false : true;
}


// ---------------------------------------------------------------- Pass I: CPR + call control

/** "माउथ टू माउथ", "मुँह से साँस दूँ?", "rescue breaths?" - hands-only CPR answers it. */
export const isMouthToMouth = (text: string) =>
  /mouth\s*to\s*mouth|माउथ\s*टू\s*माउथ|मुँह\s*से\s*(?:मुँह|साँस|सांस)|मुंह\s*से\s*(?:मुंह|साँस|सांस)|muh\s*se\s*(?:muh|saans|sans)|munh\s*se\s*(?:munh|saans)|rescue\s*breath|kiss\s*of\s*life|मुँह\s*में\s*(?:साँस|हवा)|मुंह\s*में\s*(?:सांस|हवा)/i.test(text);

/** "बंद कर दीजिए CPR", "CPR रोक दीजिए", "रोक दो", "stop CPR" - the caller stops compressions. */
export const isStopCpr = (text: string) =>
  /(?:बंद|रोक)\s*(?:कर\s*)?(?:दीजिए|दीजिये|दो|दें|दे|दिया|करो|करें)?\s*(?:cpr|सीपीआर|गिनती)|(?:cpr|सीपीआर|गिनती)\s*(?:को\s*)?(?:बंद|रोक)|stop\s*(?:the\s*)?(?:cpr|counting|compressions)|(?:cpr|counting)\s*stop|^\s*(?:रोक\s*दो|रोक\s*दीजिए|बंद\s*करो|बंद\s*कर\s*दीजिए|ruk\s*jao|rok\s*do|band\s*karo|stop)\s*[.!।]?\s*$/i.test(text);

/** "फिर से शुरू", "resume CPR", "CPR चालू करो" - compressions start again after a pause. */
export const isResumeCpr = (text: string) =>
  /(?:फिर\s*से|दोबारा|वापस)\s*(?:शुरू|चालू)|(?:cpr|सीपीआर|गिनती)\s*(?:फिर\s*से\s*)?(?:शुरू|चालू)|resume\s*(?:the\s*)?(?:cpr|counting)?|start\s*(?:the\s*)?(?:cpr|counting)\s*again|phir\s*se\s*(?:shuru|chalu)/i.test(text);

/** Rescuer fatigue / "I tried, still nothing" - encouragement, never the full CPR intro again. */
export const isCprFatigue = (text: string) =>
  /थक\s*(?:गया|गई|गयी|गए|चुका|चुकी)|thak\s*(?:gaya|gayi|gaye)|tired|try\s*कर\s*(?:लिया|ली)|try\s*kar\s*liya|कोशिश\s*कर\s*(?:ली|लिया)|हाथ\s*(?:दुख|थक)|नहीं\s*हो\s*(?:रहा|पा\s*रहा)|can'?t\s*(?:go\s*on|continue|do\s*this)/i.test(text);

/**
 * "हाँ पहुँच गई है" / "पहुंच गई" / "आ गई है" - answering "has the ambulance reached you?" (no
 * subject needed: the question already named the ambulance).
 */
/**
 * The answer to "has it reached you?". Only explicit arrival words count - "एम्बुलेंस आ गई",
 * "पहुँच गई", "ambulance arrived", or a bare "हाँ / yes". Never "हो गया" (a step done) and never
 * anything about breathing: "हो गया, आ गई सांस" once handed a CPR call off.
 */
const BREATH_WORD = /साँस|सांस|स्वास|श्वास|\bsaa?ns\b|\bsaa?nse\b|\bbreath/i;
const STEP_DONE_WORD = /हो\s*गया|हो\s*गयी|हो\s*गई|कर\s*दिया|\bho\s*gaya\b|\bho\s*gayi\b|\bdone\b/i;
const BARE_YES = /^(?:जी\s*)?(?:हाँ|हां|हा|haan|haa|han|yes|ji\s*haan|हाँ\s*जी|हां\s*जी)(?:\s*जी)?[\s,.!।]*$/i;
/** "आ गई है" as the WHOLE answer to "has it reached you?" (nothing else in the sentence). */
const BARE_CAME = /^(?:(?:हाँ|हां|जी)[\s,]*)*(?:आ\s*(?:गई|गयी|गए|गया)|aa\s*(?:gayi|gai|gaye))(?:\s*(?:है|हैं|hai))?[\s,.!।]*$/i;
export const isArrivalConfirm = (text: string) =>
  !/[?？]/.test(text) &&
  !/(?:नहीं|नही|nahi|not)\s*(?:पहुँच|पहुंच|आई|aayi|arrived)|अभी\s*(?:नहीं|तक)/i.test(text) &&
  !BREATH_WORD.test(text) &&
  (isAmbulanceArrived(text) ||
    BARE_YES.test(text.trim()) ||
    BARE_CAME.test(text.trim()) ||
    (!STEP_DONE_WORD.test(text) &&
      /पहुँच\s*(?:गई|गयी|गए|गया)|पहुंच\s*(?:गई|गयी|गए|गया)|pahu(?:n)?ch\s*(?:gayi|gai|gaye)|(?:has\s*)?(?:arrived|reached|is\s*here)/i.test(text)));

/** "आपको मेरी लोकेशन चाहिए?", "location chahiye?", "do you need my location?" */
export const isLocationQuestion = (text: string) =>
  /(?:location|लोकेशन|लोकेशन|जगह|पता|address)\s*(?:भी\s*)?(?:चाहिए|चाहिये|chahiye|chahie|भेजूँ|भेजूं|भेजू|bheju|दूँ|दूं|बताऊँ|बताऊं)|(?:need|want)\s*(?:my\s*)?(?:location|address)|(?:मेरी|meri)\s*(?:क्या\s*|kya\s*)?(?:location|लोकेशन|जगह)\s*(?:क्या\s*)?(?:मिल|पता|मालूम|maloom|malum|mil|है|hai)|(?:location|लोकेशन)\s*(?:मिली|mili|मिल\s*गई|लॉक)|(?:got|have)\s*(?:my\s*)?location|where\s*am\s*i/i.test(text) || isWhereIsAmbulance(text);

/**
 * "लेकिन कहाँ आ रही है?", "एम्बुलेंस कहाँ भेज रही हो?", "where is the ambulance going?" - WHERE, not
 * when: answered with the locked place (or the truth that there is no location yet).
 */
export const isWhereIsAmbulance = (text: string) =>
  /(?:कहाँ|कहां|kahan|kaha)\s*(?:पर\s*|par\s*)?(?:आ\s*रही|aa\s*rahi|जा\s*रही|ja\s*rahi|भेज\s*रही|bhej\s*rahi|भेजोगी|भेजेंगी|पहुँच|पहुंच)|(?:एम्बुलेंस|ambulance)\s*(?:को\s*)?(?:कहाँ|कहां|kahan)|where\s*(?:is|will)\s*(?:the\s*)?ambulance\s*(?:going|coming|come|go)|where\s*(?:are\s*you|is\s*it)\s*(?:sending|coming)/i.test(text);

/**
 * "कीपैड फ़ोन है", "स्मार्टफोन नहीं है", "लिंक नहीं खुल रहा": a basic phone - no live link, the call
 * goes on by voice only (the companion closes at once).
 */
export function isBasicPhone(text: string): boolean {
  const n = ` ${normalize(text)} `;
  return containsAny(n, BASIC_PHONE) || /(?:लिंक|link)\s*(?:नहीं|nahi|नही|nahin)\s*(?:खुल|khul)|link\s*(?:is\s*)?not\s*open|no\s*smart\s*phone|don'?t\s*have\s*a\s*smart\s*phone/i.test(text);
}

/** A question about pressing / covering a wound ("कपड़ा दबा के रखूँ?", "should I press the injury?"). */
export const isPressureQuestion = (text: string) =>
  /दबा|दबाव|press|pressure|कपड़ा\s*(?:रख|लगा|बाँध|बांध)|cloth|पट्टी|bandage|खून\s*(?:कैसे\s*)?(?:रोक|बंद)|stop\s*the\s*bleeding|bleeding\s*stops?/i.test(text);

/** Bystander language switch: "talk to me in English" / "हिंदी में बोलिए". */
export const asksForEnglish = (text: string) =>
  /(?:speak|talk|reply|answer|guide)\s*(?:to\s*me\s*|with\s*me\s*)?in\s*english|english\s*(?:please|plz|mein|me|में)\b|in\s*english\s*please|अंग्रेज़ी\s*में|अंग्रेजी\s*में|इंग्लिश\s*में/i.test(text);
export const asksForHindi = (text: string) =>
  /hindi\s*(?:mein|me|में)\s*(?:bolo|boliye|baat|bolie)|हिंदी\s*में\s*(?:बोल|बात)|हिन्दी\s*में\s*(?:बोल|बात)|(?:speak|talk|reply)\s*(?:to\s*me\s*)?in\s*hindi/i.test(text);

/** "हाँ मेरे पास WhatsApp है" / "नहीं, WhatsApp नहीं है" - the WhatsApp answer, whenever it comes. */
export const mentionsWhatsapp = (text: string) => /whatsapp|व्हाट्सएप|व्हाट्सऐप|वॉट्सऐप|वाट्सएप|वॉट्सएप/i.test(text);

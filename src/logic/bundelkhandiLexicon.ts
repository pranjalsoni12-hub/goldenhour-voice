/**
 * Bundeli (Bundelkhandi) emergency lexicon - curated phrases, not a trained model.
 *
 * Every phrase is written in phonetic Devanagari so a Hindi voice (Sarvam bulbul,
 * "Google हिन्दी", or an optional ElevenLabs regional voice) pronounces it cleanly.
 * Used for: the bystander-only dialect mode's scripted lines (see `bun` in firstAid.ts),
 * the few-shot appendix for the optional AI dispatcher, and Bundeli speech matching.
 * The EMT / ER screens never use it: they stay in standard Hindi / Indian English.
 *
 * Safety: the same Red Cross rules apply - CPR fast and continuous, never plug the ear
 * or nose, no water / food / medicine, don't move a possible spine injury. Every phrase
 * passes violatesSafety() and violatesPersona() (unit-tested).
 */
export type BundeliIntent =
  | 'reassure'
  | 'listening'
  | 'ask_status'
  | 'ask_breathing'
  | 'ask_bleeding'
  | 'ask_conscious'
  | 'scene_safety'
  | 'cpr'
  | 'bleeding'
  | 'head_injury'
  | 'spine'
  | 'no_water'
  | 'monitoring'
  | 'guide_sent'
  | 'ambulance'
  | 'handoff'
  | 'answer'
  | 'photo';

export interface BundeliPhrase {
  bun: string;
  hi: string;
  en: string;
  intent: BundeliIntent;
  /** Only true when a real video clip was sent (GUIDE_MEDIA_BASE_URL); never used as an AI example. */
  onlyWithMedia?: boolean;
}

export const BUNDELI_LEXICON: readonly BundeliPhrase[] = [
  // reassurance + listening
  { bun: 'घबराओ नइयाँ, हम तुमाए संग हैं।', hi: 'घबराइए मत, मैं आपके साथ हूँ।', en: "Don't panic, I'm with you.", intent: 'reassure' },
  { bun: 'धीरज राखो, सब ठीक हो जैहै।', hi: 'हिम्मत रखिए, सब ठीक होगा।', en: 'Stay calm, it will be okay.', intent: 'reassure' },
  { bun: 'तुम भौत अच्छो कर रए हो।', hi: 'आप बहुत अच्छा कर रहे हैं।', en: 'You are doing really well.', intent: 'reassure' },
  { bun: 'तुम कानून में सुरक्षित हो, डरो नइयाँ।', hi: 'आप क़ानून में सुरक्षित हैं, डरिए मत।', en: 'You are legally protected, do not be afraid.', intent: 'reassure' },
  { bun: 'हम सुन रए हैं, बताओ का भओ?', hi: 'मैं सुन रही हूँ, बताइए क्या हुआ?', en: "I'm listening, tell me what happened.", intent: 'listening' },
  { bun: 'हओ, हम तुमाई बात साफ़ सुन रए हैं।', hi: 'हाँ, मैं आपकी बात साफ़ सुन रही हूँ।', en: 'Yes, I can hear you clearly.', intent: 'listening' },
  { bun: 'हम टेर रए हैं, तुम फ़ोन पे बने रओ।', hi: 'मैं बुला रही हूँ, आप फ़ोन पर बने रहिए।', en: "I'm calling for help, stay on the line.", intent: 'listening' },
  { bun: 'टेर रहो, फ़ोन मत काटियो।', hi: 'लाइन पर रहिए, फ़ोन मत काटिए।', en: "Stay on the call, don't hang up.", intent: 'listening' },
  { bun: 'फ़ोन मों के पास लाओ, फिर बोलो।', hi: 'फ़ोन मुँह के पास लाइए, फिर बोलिए।', en: 'Bring the phone close to your mouth and speak.', intent: 'listening' },
  { bun: 'बस हओ या नइयाँ बोलो।', hi: 'बस हाँ या ना बोलिए।', en: 'Just say yes or no.', intent: 'answer' },
  // status questions
  { bun: 'मरीज़ की का हालत है?', hi: 'मरीज़ की क्या हालत है?', en: 'How is the injured person?', intent: 'ask_status' },
  { bun: 'बे होस में हैं का?', hi: 'क्या वो होश में हैं?', en: 'Are they conscious?', intent: 'ask_conscious' },
  { bun: 'बे बोल रए का, आँखें खोल रए का?', hi: 'क्या वो बोल रहे हैं, आँखें खोल रहे हैं?', en: 'Are they talking or opening their eyes?', intent: 'ask_conscious' },
  { bun: 'साँस चल रई का?', hi: 'क्या साँस चल रही है?', en: 'Are they breathing?', intent: 'ask_breathing' },
  { bun: 'छाती दस सेकंड देखो, उठ-गिर रई का?', hi: 'छाती दस सेकंड देखिए, उठ-गिर रही है?', en: 'Watch the chest for ten seconds - is it rising and falling?', intent: 'ask_breathing' },
  { bun: 'नाक के पास हात राखो, हवा आ रई का?', hi: 'नाक के पास हाथ रखिए, हवा आ रही है?', en: 'Hold your hand near the nose - is air coming out?', intent: 'ask_breathing' },
  { bun: 'खून बह रओ का?', hi: 'क्या खून बह रहा है?', en: 'Is there bleeding?', intent: 'ask_bleeding' },
  { bun: 'खून कितै से निकर रओ?', hi: 'खून कहाँ से निकल रहा है?', en: 'Where is the blood coming from?', intent: 'ask_bleeding' },
  { bun: 'जो दिख रओ, बो बताओ।', hi: 'जो दिख रहा है, वो बताइए।', en: 'Tell me what you can see.', intent: 'ask_status' },
  // scene safety
  { bun: 'पैलें गाड़ियन खों देखो, खुद बचके रओ।', hi: 'पहले ट्रैफ़िक देखिए, ख़ुद सुरक्षित रहिए।', en: 'Check the traffic first, keep yourself safe.', intent: 'scene_safety' },
  { bun: 'हैज़र्ड लाइट जला दो।', hi: 'हैज़र्ड लाइट जलाइए।', en: 'Turn on the hazard lights.', intent: 'scene_safety' },
  { bun: 'सड़क किनारे खड़े रओ, बीच में मत जाओ।', hi: 'सड़क किनारे रहिए, बीच में मत जाइए।', en: 'Stay at the roadside, not in the middle.', intent: 'scene_safety' },
  // CPR - always fast and continuous
  { bun: 'छाती के बीच में जोर से दबाओ।', hi: 'छाती के बीच में ज़ोर से दबाइए।', en: 'Push hard on the centre of the chest.', intent: 'cpr' },
  { bun: 'दोई हात छाती के बीच में राखो।', hi: 'दोनों हाथ छाती के बीच में रखिए।', en: 'Both hands on the centre of the chest.', intent: 'cpr' },
  { bun: 'जोर से और तेज़ दबाओ, रुको नइयाँ।', hi: 'ज़ोर से और तेज़ दबाइए, रुकिए मत।', en: "Push hard and fast, don't stop.", intent: 'cpr' },
  { bun: 'हमाए संगे गिनो: एक, दो, तीन, चार।', hi: 'मेरे साथ गिनिए: एक, दो, तीन, चार।', en: 'Count with me: one, two, three, four.', intent: 'cpr' },
  { bun: 'हात सूदे राखो, पूरो जोर लगाओ।', hi: 'हाथ सीधे रखिए, पूरा ज़ोर लगाइए।', en: 'Keep your arms straight, use your body weight.', intent: 'cpr' },
  { bun: 'थक जाओ तो कोऊ और खों बुला लो, पर दबाबो बंद मत करो।', hi: 'थक जाएँ तो किसी और को बुला लीजिए, पर दबाना बंद मत कीजिए।', en: "If you tire, swap with someone - don't stop compressions.", intent: 'cpr' },
  { bun: 'साँस आ जाए तो बताइयो।', hi: 'साँस आ जाए तो बताइए।', en: 'Tell me if they start breathing.', intent: 'cpr' },
  // bleeding
  { bun: 'साफ़ कपड़ा घाव पे जोर से दबाओ।', hi: 'साफ़ कपड़ा घाव पर ज़ोर से दबाइए।', en: 'Press a clean cloth firmly on the wound.', intent: 'bleeding' },
  { bun: 'कपड़ा मत हटाओ, ऊपर से और राखो।', hi: 'कपड़ा मत हटाइए, ऊपर से और रखिए।', en: "Don't remove the cloth, add more on top.", intent: 'bleeding' },
  { bun: 'घुसी चीज़ मत खेंचो।', hi: 'घुसी चीज़ मत खींचिए।', en: "Don't pull out anything stuck in the wound.", intent: 'bleeding' },
  // head + spine
  { bun: 'कान-नाक को खून मत रोको, कपड़ा मत ठूँसो।', hi: 'कान-नाक से खून मत रोकिए, कपड़ा मत ठूँसिए।', en: "Don't block ear or nose bleeding, don't stuff cloth in.", intent: 'head_injury' },
  { bun: 'हेलमेट मत उतारियो।', hi: 'हेलमेट मत उतारिए।', en: "Don't remove the helmet.", intent: 'head_injury' },
  { bun: 'मूँड़ और गरदन सूदी राखो।', hi: 'सिर और गर्दन सीधी रखिए।', en: 'Keep the head and neck straight.', intent: 'spine' },
  { bun: 'गरदन मत हलाओ।', hi: 'गर्दन मत हिलाइए।', en: "Don't move the neck.", intent: 'spine' },
  { bun: 'गोड़ पकड़ के मत उठाओ।', hi: 'पैर पकड़कर मत उठाइए।', en: "Don't lift them by the legs.", intent: 'spine' },
  { bun: 'उल्टी होय तबई मूँड़-गरदन सूदी राख के करवट दिलाओ।', hi: 'उल्टी हो तभी सिर-गर्दन सीधी रखते हुए करवट दिलाइए।', en: 'Only if they vomit, roll them onto their side keeping head and neck in line.', intent: 'spine' },
  // no water / food / medicine
  { bun: 'पानी या कछू खाबे खों मत दइयो।', hi: 'पानी या कुछ भी खाने को मत दीजिए।', en: "Don't give water or food.", intent: 'no_water' },
  { bun: 'कौनऊ दवाई मत दइयो।', hi: 'कोई दवाई मत दीजिए।', en: "Don't give any medicine.", intent: 'no_water' },
  // monitoring
  { bun: 'नज़र राखो, हलाओ मत।', hi: 'नज़र रखिए, हिलाइए मत।', en: "Keep watching, don't move them.", intent: 'monitoring' },
  { bun: 'साँस पे नज़र राखो।', hi: 'साँस पर नज़र रखिए।', en: 'Keep an eye on the breathing.', intent: 'monitoring' },
  { bun: 'उनके पास बने रओ, बात करत रओ।', hi: 'उनके पास रहिए, बात करते रहिए।', en: 'Stay with them and keep talking to them.', intent: 'monitoring' },
  { bun: 'ठंड लग रई होय तो कपड़ा ओढ़ा दो।', hi: 'ठंड लग रही हो तो कपड़ा ओढ़ा दीजिए।', en: 'If they are cold, cover them.', intent: 'monitoring' },
  // guides sent on WhatsApp
  { bun: 'व्हाट्सऐप पे सीपीआर को तरीका भेज दओ है, देख लओ।', hi: 'व्हाट्सऐप पर सीपीआर का तरीका भेज दिया है, देख लीजिए।', en: 'The CPR guide is on WhatsApp, have a look.', intent: 'guide_sent' },
  { bun: 'व्हाट्सऐप पे खून रोकबे को तरीका भेज दओ है।', hi: 'व्हाट्सऐप पर खून रोकने का तरीका भेज दिया है।', en: 'The bleeding guide is on WhatsApp.', intent: 'guide_sent' },
  { bun: 'व्हाट्सऐप पे २० सेकंड को वीडियो भेज दओ है, देख लओ।', hi: 'व्हाट्सऐप पर २० सेकंड का वीडियो भेज दिया है, देख लीजिए।', en: 'A 20-second video is on WhatsApp, have a look.', intent: 'guide_sent', onlyWithMedia: true },
  { bun: 'हमने भेज दओ है, देख लओ।', hi: 'मैंने भेज दिया है, देख लीजिए।', en: "I've sent it, have a look.", intent: 'guide_sent' },
  { bun: 'हम गिनती गिनहैं, तुम दबात रओ।', hi: 'मैं गिनती गिनूँगी, आप दबाते रहिए।', en: "I'll count, you keep pushing.", intent: 'guide_sent' },
  // ambulance + handoff
  { bun: 'एम्बुलेंस आ रई है।', hi: 'एम्बुलेंस आ रही है।', en: 'The ambulance is on its way.', intent: 'ambulance' },
  { bun: 'एम्बुलेंस थोड़ी देर में पोंच जैहै।', hi: 'एम्बुलेंस थोड़ी देर में पहुँच जाएगी।', en: 'The ambulance will arrive shortly.', intent: 'ambulance' },
  { bun: 'एम्बुलेंस आ जाए तो बताइयो।', hi: 'एम्बुलेंस आ जाए तो बताइए।', en: 'Tell me when the ambulance arrives.', intent: 'ambulance' },
  { bun: 'अब एम्बुलेंस वारे सम्हार लैहैं।', hi: 'अब एम्बुलेंस टीम संभाल लेगी।', en: 'The ambulance team will take over now.', intent: 'handoff' },
  { bun: 'भौत अच्छो करो तुमने, धन्यवाद।', hi: 'आपने बहुत अच्छा किया, धन्यवाद।', en: 'You did really well, thank you.', intent: 'handoff' },
  // short answers + photos
  { bun: 'हओ।', hi: 'हाँ।', en: 'Yes.', intent: 'answer' },
  { bun: 'नइयाँ।', hi: 'नहीं।', en: 'No.', intent: 'answer' },
  { bun: 'समझ गए, लिख लओ है।', hi: 'समझ गई, लिख लिया है।', en: 'Understood, noted.', intent: 'answer' },
  { bun: 'अब आगे को काम करो, फिर बताओ।', hi: 'अब अगला काम करिए, फिर बताइए।', en: 'Now do the next thing, then tell me.', intent: 'answer' },
  { bun: 'फ़ोटो मिल गई, एम्बुलेंस टीम खों भेज दई।', hi: 'फ़ोटो मिल गई, एम्बुलेंस टीम को भेज दी।', en: 'Photo received and sent to the ambulance team.', intent: 'photo' },
  { bun: 'नैचे कैमरा वारो बटन दबा के फ़ोटो भेज दो।', hi: 'नीचे कैमरा बटन दबाकर फ़ोटो भेज दीजिए।', en: 'Tap the camera button below to send a photo.', intent: 'photo' },
];

/** Few-shot appendix for the optional AI dispatcher in Bundeli mode (bystander only). */
export const BUNDELI_PROMPT = [
  'DIALECT: the caller chose Bundeli (Bundelkhandi). Reply ONLY in natural spoken Bundeli written in phonetic Devanagari - never Roman letters, never standard textbook Hindi.',
  'Speak about yourself with the respectful Bundeli "हम" (e.g. "हम सुन रए हैं", "हम गिनती गिनहैं"), call the caller "तुम", and use Bundeli forms: का (क्या), नइयाँ (नहीं), रओ/रई (रहा/रही), दओ/लओ (दिया/लिया), तुमाए (तुम्हारे), भौत (बहुत), अबै (अभी), इतै/उतै (यहाँ/वहाँ), मूँड़ (सिर), गरदन, गोड़ (पैर), हात (हाथ).',
  'All the same Red Cross safety rules apply: CPR is fast and continuous, never block ear or nose bleeding, no water / food / medicine, do not move the head and neck.',
  'Examples (Bundeli <- standard Hindi):',
  ...BUNDELI_LEXICON.filter((p) => !p.onlyWithMedia)
    .slice(0, 40)
    .map((p) => `- ${p.bun} <- ${p.hi}`),
].join('\n');

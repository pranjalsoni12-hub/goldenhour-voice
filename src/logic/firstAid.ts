import type { FirstAidStep, Flag, ScriptLine, SharedState, StepId } from '../types';

/**
 * Scripts follow IFRC (Red Cross) first aid and WHO Basic Emergency Care
 * bystander guidance only. Nothing here diagnoses. Every step is <= 12 words.
 */
export const STEPS: Record<StepId, FirstAidStep> = {
  safety: {
    id: 'safety',
    roman: 'Pehle traffic dekhiye. Khud surakshit rahiye, hazard light jalaiye.',
    dev: 'पहले ट्रैफ़िक देखिए। ख़ुद सुरक्षित रहिए, हैज़र्ड लाइट जलाइए।',
    en: 'Watch traffic first. Stay safe, switch on hazard lights.',
  },
  helmet: {
    id: 'helmet',
    roman: 'Helmet mat utaariye. Sar aur gardan seedhi rakhiye.',
    dev: 'हेलमेट मत उतारिए। सिर और गर्दन सीधी रखिए।',
    en: 'Keep the helmet on. Keep head and neck straight.',
  },
  head: {
    id: 'head',
    roman: 'Kaan-naak se khoon mat rokiye, kapda mat thoosiye. Sir-gardan mat hilaaiye.',
    dev: 'कान-नाक से खून मत रोकिए, कपड़ा मत ठूँसिए। सिर-गर्दन मत हिलाइए।',
    en: 'Don’t stop ear/nose bleeding or plug it. Keep head and neck still.',
  },
  spine: {
    id: 'spine',
    roman: 'Gardan mat hilaaiye. Pair pakadkar mat uthaaiye.',
    dev: 'गर्दन मत हिलाइए। पैर पकड़कर मत उठाइए।',
    en: 'Do not move the neck. Never lift by the legs.',
  },
  bleeding: {
    id: 'bleeding',
    roman: 'Saaf kapda ghaav par zor se dabaiye. Ghusi cheez mat kheenchiye.',
    dev: 'साफ़ कपड़ा घाव पर ज़ोर से दबाइए। घुसी चीज़ मत खींचिए।',
    en: 'Press cloth hard on the bleeding. Never pull out stuck objects.',
  },
  water: {
    id: 'water',
    roman: 'Paani ya kuch bhi khaane ko mat dijiye.',
    dev: 'पानी या कुछ भी खाने को मत दीजिए।',
    en: 'Give no water, food or drink.',
  },
  breathing_check: {
    id: 'breathing_check',
    roman: 'Chhaati das second dekhiye. Kya saans chal rahi hai?',
    dev: 'छाती दस सेकंड देखिए। क्या साँस चल रही है?',
    en: 'Watch the chest for 10 seconds. Are they breathing?',
  },
};

export const LINES = {
  callback: {
    roman: 'Namaste, main 108 GoldenHour Bot hoon. Aapki 108 call ke baad yeh chat shuru hui hai. Live voice shuru kariye, main step-by-step madad karungi.',
    dev: 'नमस्ते, मैं 108 गोल्डनआवर बॉट हूँ। आपकी 108 कॉल के बाद यह चैट शुरू हुई है। लाइव वॉइस शुरू करिए, मैं स्टेप-बाय-स्टेप मदद करूँगी।',
    en: 'Hello, I’m the 108 GoldenHour Bot, following up on your 108 call. Start live voice and I’ll guide you step by step.',
  },
  greeting: {
    roman:
      'Aap Good Samaritan kanoon (Section 134A) ke tahat surakshit hain. Ghabraiye mat. Jo dikh raha hai boliye, aur WhatsApp par photo bhejiye.',
    dev: 'आप गुड समैरिटन क़ानून, सेक्शन एक सौ चौंतीस ए, के तहत सुरक्षित हैं। घबराइए मत। जो दिख रहा है बोलिए, और व्हाट्सऐप पर फ़ोटो भेजिए।',
    en: 'You are legally protected under the Good Samaritan law (Section 134A). Don’t panic. Say what you see, and send a photo on WhatsApp.',
  },
  intakeCard: {
    roman: 'Ghabraiye mat. Jo dikh raha hai boliye, photo bhejiye.',
    dev: 'घबराइए मत। जो दिख रहा है बोलिए, फ़ोटो भेजिए।',
    en: 'Don’t panic. Say what you see and send a photo.',
  },
  askBleeding: {
    roman: 'Kya khoon beh raha hai?',
    dev: 'क्या खून बह रहा है?',
    en: 'Is there any bleeding?',
  },
  monitoring: {
    roman: 'Nazar rakhiye, hilaaiye mat, ambulance aa rahi hai.',
    dev: 'नज़र रखिए, हिलाइए मत, एम्बुलेंस आ रही है।',
    en: 'Keep watching, don’t move them, the ambulance is coming.',
  },
  cprIntro: {
    roman: 'Dono haath chhaati ke beech. Zor se aur tez dabaiye, mere saath: ek, do, teen...',
    dev: 'दोनों हाथ छाती के बीच। ज़ोर से और तेज़ दबाइए, मेरे साथ: एक, दो, तीन...',
    en: 'Both hands on the centre of the chest. Push hard, with me: one, two, three...',
  },
  cprCount: {
    roman: 'Ek, do, teen, chaar, paanch, chhe, saat, aath, nau, das.',
    dev: 'एक, दो, तीन, चार, पाँच, छह, सात, आठ, नौ, दस।',
    en: 'One to ten - keep pushing hard and fast.',
  },
  cprStopped: {
    roman: 'Shabaash! Saans par nazar rakhiye, hilaaiye mat, ambulance aa rahi hai.',
    dev: 'शाबाश! साँस पर नज़र रखिए, हिलाइए मत, एम्बुलेंस आ रही है।',
    en: 'Well done! Watch the breathing, don’t move them, ambulance is coming.',
  },
  noise: {
    roman: 'Shor zyada hai. Phone munh ke paas laaiye, sirf haan ya na boliye: kya saans chal rahi hai?',
    dev: 'शोर ज़्यादा है। फ़ोन मुँह के पास लाइए, सिर्फ़ हाँ या ना बोलिए: क्या साँस चल रही है?',
    en: 'It’s too noisy. Bring the phone close, say only yes or no: are they breathing?',
  },
  blurry: {
    roman: 'Photo saaf nahi. Koi baat nahi, boliye kya dikh raha hai.',
    dev: 'फ़ोटो साफ़ नहीं। कोई बात नहीं, बोलिए क्या दिख रहा है।',
    en: 'Photo not clear. No problem - continue by voice.',
  },
  photoAnswer: {
    roman: 'Photo ambulance team aur doctor ko bhej di hai. Main diagnose nahi kar sakti, bas safe first aid bataungi.',
    dev: 'फ़ोटो एम्बुलेंस टीम और डॉक्टर को भेज दी है। मैं डायग्नोस नहीं कर सकती, बस सुरक्षित फ़र्स्ट एड बताऊँगी।',
    en: 'Photo sent to the ambulance team and doctor. I can’t diagnose - I’ll only give safe first aid.',
  },
  breathingHowTo: {
    roman: 'Haan, naak ke paas haath rakhiye aur chhaati uthti-girti dekhiye 10 second.',
    dev: 'हाँ, नाक के पास हाथ रखिए और छाती उठती-गिरती देखिए, दस सेकंड।',
    en: 'Yes - hold your hand near the nose and watch the chest rise and fall for 10 seconds.',
  },
  ackStep: {
    roman: 'Samajh gayi, note kar liya hai. Ab upar likha step kariye, phir bataiye.',
    dev: 'समझ गई, नोट कर लिया है। अब ऊपर लिखा स्टेप करिए, फिर बताइए।',
    en: 'Got it, noted. Now do the step written above, then tell me.',
  },
  ackStepAlt: {
    roman: 'Theek hai, maine likh liya. Abhi pinned card wala kaam kariye.',
    dev: 'ठीक है, मैंने लिख लिया। अभी पिन किए कार्ड वाला काम करिए।',
    en: 'Okay, I’ve written that down. Please do the step on the pinned card.',
  },
  ackMonitor: {
    roman: 'Samajh gayi, note kar liya hai. Nazar rakhiye, ambulance aa rahi hai.',
    dev: 'समझ गई, नोट कर लिया है। नज़र रखिए, एम्बुलेंस आ रही है।',
    en: 'Got it, noted. Keep watching - the ambulance is on its way.',
  },
  ackMonitorAlt: {
    roman: 'Theek hai, EMT team ko bata diya. Hilaaiye mat, saath rahiye.',
    dev: 'ठीक है, ईएमटी टीम को बता दिया। हिलाइए मत, साथ रहिए।',
    en: 'Okay, I’ve told the EMT team. Don’t move them, stay with them.',
  },
  askBreathingYesNo: {
    roman: 'Samajh gayi. Bas itna boliye: haan ya na, saans chal rahi hai?',
    dev: 'समझ गई। बस इतना बोलिए: हाँ या ना, साँस चल रही है?',
    en: 'Got it. Just say yes or no: are they breathing?',
  },
  askBreathingYesNoAlt: {
    roman: 'Chhaati dekhiye: uth-gir rahi hai? Haan ya na boliye.',
    dev: 'छाती देखिए: उठ-गिर रही है? हाँ या ना बोलिए।',
    en: 'Look at the chest: is it rising and falling? Say yes or no.',
  },
  hearingOk: {
    roman: 'Haan, main aapko bilkul saaf sun rahi hoon. Bataiye mareez ki kya haalat hai?',
    dev: 'हाँ, मैं आपको बिल्कुल साफ़ सुन रही हूँ। बताइए मरीज़ की क्या हालत है?',
    en: 'Yes, I can hear you clearly. Tell me how the injured person is doing.',
  },
  photoOffer: {
    roman: 'Haan, neeche camera icon dabakar photo bhej dijiye — seedha ambulance team ko dikh jayegi.',
    dev: 'हाँ, नीचे कैमरा आइकन दबाकर फ़ोटो भेज दीजिए, सीधा एम्बुलेंस टीम को दिख जाएगी।',
    en: 'Yes - tap the camera icon below to send a photo; the ambulance team will see it directly.',
  },
  photoOk: {
    roman: 'Photo mil gayi, ambulance team ko bhej di.',
    dev: 'फ़ोटो मिल गई, एम्बुलेंस टीम को भेज दी।',
    en: 'Photo received and shared with the ambulance team.',
  },
  // Spoken the moment a visual guide is pushed to the companion feed. The action comes
  // first (time-critical), the "I've sent it" note second.
  guideCpr: {
    roman: 'Dono haath chhaati ke beech, zor se aur tez dabaiye. Maine WhatsApp par CPR ka tareeka bhej diya hai, main ginti ginungi.',
    dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए। मैंने व्हाट्सऐप पर सीपीआर का तरीका भेज दिया है, मैं गिनती गिनूँगी।',
    en: 'Both hands on the centre of the chest, push hard and fast. I have sent the CPR guide on WhatsApp; I will count.',
  },
  guideBleeding: {
    roman: 'Maine WhatsApp par khoon rokne ka tareeka bhej diya hai. Kapda mat hataiye, zarurat ho to upar aur rakhiye.',
    dev: 'मैंने व्हाट्सऐप पर खून रोकने का तरीका भेज दिया है। कपड़ा मत हटाइए, ज़रूरत हो तो ऊपर और रखिए।',
    en: 'I have sent the bleeding guide on WhatsApp. Do not remove the cloth; add more on top if needed.',
  },
  guideRecovery: {
    roman: 'Maine WhatsApp par karvat ka tareeka bheja hai. Sirf ulti ya gharghrahat ho tab, sir-gardan seedhi rakhte hue karvat dilaiye.',
    dev: 'मैंने व्हाट्सऐप पर करवट का तरीका भेजा है। सिर्फ़ उल्टी या घरघराहट हो तब, सिर-गर्दन सीधी रखते हुए करवट दिलाइए।',
    en: 'I have sent the recovery-position guide on WhatsApp. Only if they vomit or gurgle, roll them onto their side keeping head and neck in line.',
  },
  handoffClose: {
    roman: 'Shukriya, aapne bahut achha kiya. Ab ambulance team sambhal legi.',
    dev: 'शुक्रिया, आपने बहुत अच्छा किया। अब एम्बुलेंस टीम संभाल लेगी।',
    en: 'Thank you, you did really well. The ambulance team is taking over now.',
  },
} satisfies Record<string, ScriptLine>;

/**
 * Build the ordered step queue (head-injury step slots in after the helmet step).
 * Steps 3, 5 and 6 always play as the safety
 * baseline; 2 and 4 depend on flags.
 */
export function buildSteps(flags: readonly Flag[], opts: { skipBreathingCheck?: boolean } = {}): FirstAidStep[] {
  const has = (f: Flag) => flags.includes(f);
  const steps: FirstAidStep[] = [STEPS.safety];
  if (has('helmet_on')) steps.push(STEPS.helmet);
  if (has('suspected_head_injury')) steps.push(STEPS.head);
  steps.push(STEPS.spine);
  if (has('severe_bleeding')) steps.push(STEPS.bleeding);
  steps.push(STEPS.water);
  if (!opts.skipBreathingCheck) steps.push(STEPS.breathing_check);
  return steps;
}

export const wordCount = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * What the pinned card shows right now - also what the bot reads out when the
 * bystander asks "ab kya karu?". One source of truth for the card and the voice.
 */
export function currentCardLine(
  s: Pick<SharedState, 'phase' | 'steps' | 'stepIndex' | 'noiseFallback' | 'pendingQuestion'>,
): { line: ScriptLine; badge: string } {
  if (s.noiseFallback) return { line: LINES.noise, badge: 'Noisy scene' };
  const step = s.phase === 'steps' ? s.steps[s.stepIndex] : undefined;
  if (step) return { line: step, badge: `Step ${s.stepIndex + 1}/${s.steps.length}` };
  if (s.phase === 'monitoring') return { line: LINES.monitoring, badge: 'Monitoring' };
  if (s.phase === 'cpr') return { line: LINES.cprIntro, badge: 'CPR' };
  if (s.pendingQuestion === 'bleeding') return { line: LINES.askBleeding, badge: 'Question' };
  return { line: LINES.intakeCard, badge: 'Intake' };
}

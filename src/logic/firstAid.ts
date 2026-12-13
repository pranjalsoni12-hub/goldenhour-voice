import type { Ambulance, ChatMessage, Dialect, FirstAidStep, Flag, ScriptLine, SharedState, StepId } from '../types';
import type { OffScriptIntent } from './keywords';

/**
 * Scripts follow IFRC (Red Cross) first aid and WHO Basic Emergency Care
 * bystander guidance only. Nothing here diagnoses. Every step is <= 12 words.
 */
export const STEPS: Record<StepId, FirstAidStep> = {
  safety: {
    id: 'safety',
    roman: 'Pehle traffic dekhiye. Khud surakshit rahiye, hazard light jalaiye.',
    dev: 'पहले ट्रैफ़िक देखिए। ख़ुद सुरक्षित रहिए, हैज़र्ड लाइट जलाइए।',
    bun: 'पैलें गाड़ियन खों देखो। खुद बचके रओ, हैज़र्ड लाइट जला दो।',
    en: 'Watch traffic first. Stay safe, switch on hazard lights.',
  },
  helmet: {
    id: 'helmet',
    roman: 'Helmet mat utaariye. Sar aur gardan seedhi rakhiye.',
    dev: 'हेलमेट मत उतारिए। सिर और गर्दन सीधी रखिए।',
    bun: 'हेलमेट मत उतारियो। मूँड़ और गरदन सूदी राखो।',
    en: 'Keep the helmet on. Keep head and neck straight.',
  },
  // Indian Red Cross / IFRC: ear, nose and an open skull are the exception to firm pressure.
  head: {
    id: 'head',
    roman: 'Kaan ya naak ke andar kapda mat thoonsiye, khoon ko bahar nikalne dijiye; aur phate hue sir par zor se mat dabaaiye, bas halke se saaf kapda rakhiye. Haath-pair ke ghaav par hi zor se dabaate hain.',
    dev: 'कान या नाक के अंदर कपड़ा मत ठूँसिए, खून को बाहर निकलने दीजिए; और फटे हुए सिर पर ज़ोर से मत दबाइए, बस हल्के से साफ़ कपड़ा रखिए। हाथ-पैर के घाव पर ही ज़ोर से दबाते हैं।',
    bun: 'कान या नाक के भीतर कपड़ा मत ठूँसो, खून खों बाहर निकरन देओ; और फटे मूँड़ पे जोर से मत दबाओ, बस हलके से साफ कपड़ा राखो। हात-पाँव के घाव पे ई जोर से दबाउत।',
    en: 'Don’t pack the ear or nose - let the blood drain. Don’t press on a split head; lay a clean cloth gently. Firm pressure is for arm and leg wounds only.',
  },
  spine: {
    id: 'spine',
    roman: 'Mareez ko bilkul mat hilaaiye, gardan seedhi rakhiye — sirf aag, petrol leak ya aati gaadiyon ka khatra ho tabhi hataaiye.',
    dev: 'मरीज़ को बिल्कुल मत हिलाइए, गर्दन सीधी रखिए — सिर्फ़ आग, पेट्रोल लीक या आती गाड़ियों का खतरा हो तभी हटाइए।',
    bun: 'मरीज खों बिलकुल मत हलाओ, गरदन सूदी राखो — बस आग, पेट्रोल लीक या आत गाड़ियन को खतरा होय तबई हटाओ।',
    en: 'Do not move the patient; keep the neck straight. Move only for fire, a fuel leak or oncoming traffic.',
  },
  bleeding: {
    id: 'bleeding',
    roman: 'Saaf kapde se ghaav par zor se aur lagaataar dabaaye rakhein — kapda bheeg jaaye to upar doosra kapda rakh dein, hataayein nahin.',
    dev: 'साफ़ कपड़े से घाव पर ज़ोर से और लगातार दबाए रखें — कपड़ा भीग जाए तो ऊपर दूसरा कपड़ा रख दें, हटाएँ नहीं।',
    bun: 'साफ कपड़ा से घाव पे जोर से और लगातार दबाए राखो — कपड़ा भींज जाए तो ऊपर दूसरो कपड़ा धर देओ, हटाओ नईं।',
    en: 'Press a clean cloth firmly and continuously on the wound; if it soaks through, add another on top. Never remove it.',
  },
  water: {
    id: 'water',
    roman: 'Paani ya kuch bhi khaane ko mat dijiye.',
    dev: 'पानी या कुछ भी खाने को मत दीजिए।',
    bun: 'पानी या कछू खाबे खों मत दइयो।',
    en: 'Give no water, food or drink.',
  },
  breathing_check: {
    id: 'breathing_check',
    roman: 'Chhaati das second dekhiye. Kya saans chal rahi hai?',
    dev: 'छाती दस सेकंड देखिए। क्या साँस चल रही है?',
    bun: 'छाती दस सेकंड देखो। साँस चल रई का?',
    en: 'Watch the chest for 10 seconds. Are they breathing?',
  },
};

export const LINES = {
  /** The ringing screen before the call connects (the 108 call-back). */
  callback: {
    roman: '108 emergency call. Uthaiye - main aapke saath hoon, step-by-step madad karungi.',
    dev: '108 इमरजेंसी कॉल। उठाइए - मैं आपके साथ हूँ, स्टेप-बाय-स्टेप मदद करूँगी।',
    bun: '108 इमरजेंसी कॉल। उठाओ - हम आपके संगे हैं, एक-एक कदम बताहैं।',
    en: '108 emergency call. Answer - I will stay with you and guide you step by step.',
  },
  greeting: {
    roman:
      'Aap 108 emergency se jude hain, Good Samaritan kanoon ke tahat aap poori tarah surakshit hain. Record ke liye sabse pehle aapka naam kya hai, aur accident kis jagah ya landmark ke paas hua hai?',
    dev: 'आप 108 इमरजेंसी से जुड़े हैं, गुड समैरिटन कानून के तहत आप पूरी तरह सुरक्षित हैं। रिकॉर्ड के लिए सबसे पहले आपका नाम क्या है, और एक्सीडेंट किस जगह या लैंडमार्क के पास हुआ है?',
    bun: 'आप 108 इमरजेंसी से जुड़े हो, गुड समैरिटन कानून के तहत आप पूरे सुरक्षित हो। रिकॉर्ड के लाने सबसे पैलें तुमाओ नाम का है, और एक्सीडेंट कौन जगा या लैंडमार्क के लिंगां भओ?',
    en: 'You are connected to 108 emergency, and fully protected under the Good Samaritan law. For the records, first, what is your name, and near which place or landmark did the accident happen?',
  },
  /** The SMS live link (smartphone callers): said once, after the caller's first reply. */
  smsLink: {
    roman: 'Humne aapke phone par ek link SMS kiya hai — agar smartphone hai to use kholkar location, photo aur video bhej dijiye.',
    dev: 'हमने आपके फ़ोन पर एक लिंक एसएमएस किया है — अगर स्मार्टफोन है तो उसे खोलकर लोकेशन, फोटो और वीडियो भेज दीजिए।',
    bun: 'हमने तुमाए फ़ोन पे एक लिंक एसएमएस करो है — अगर स्मार्टफोन है तो ऊखों खोल के लोकेशन, फोटो और वीडियो भेज देओ।',
    en: 'We have sent a link to your phone by SMS — if you have a smartphone, open it and send your location, a photo and a video.',
  },
  /** Declined to give a name (Section 134A): never asked again. */
  anonymousOk: {
    roman: 'Koi baat nahin, naam zaroori nahin hai — aap poori tarah surakshit hain.',
    dev: 'कोई बात नहीं, नाम ज़रूरी नहीं है — आप पूरी तरह सुरक्षित हैं।',
    bun: 'कोई बात नईं, नाम जरूरी नइयाँ — आप पूरे सुरक्षित हो।',
    en: 'That is fine, your name is not required — you are fully protected.',
  },
  /** Basic / keypad phone: everything by voice on this call. */
  basicPhoneOk: {
    roman: 'Theek hai, koi baat nahin — main phone par hi bolkar sab bataungi.',
    dev: 'ठीक है, कोई बात नहीं — मैं फ़ोन पर ही बोलकर सब बताऊँगी।',
    bun: 'ठीक है, कोई बात नईं — हम फ़ोन पे ई बोल के सब बताहैं।',
    en: 'Okay, no problem — I will guide you by voice on this call.',
  },
  /** The caller opened the live link: the call itself carries on, hands-free. */
  linkOpened: {
    roman: 'Link khul gaya — wahan se location, photo ya video bhej dijiye, call chalti rahegi.',
    dev: 'लिंक खुल गया — वहाँ से लोकेशन, फोटो या वीडियो भेज दीजिए, कॉल चलती रहेगी।',
    bun: 'लिंक खुल गओ — उतै से लोकेशन, फोटो या वीडियो भेज देओ, कॉल चलत रैहै।',
    en: 'The link is open — send your location, a photo or a video from there; this call stays on.',
  },
  /** Red Cross primary check, after the name and place: response AND normal breathing. */
  askResponse: {
    roman: 'Kya mareez hosh mein hai, bol raha hai ya hil raha hai, aur kya saans saamaanya chal rahi hai?',
    dev: 'क्या मरीज़ होश में है, बोल रहा है या हिल रहा है, और क्या साँस सामान्य चल रही है?',
    bun: 'का मरीज होस में है, बोल रओ या हिल रओ है, और का साँस ठीक से चल रई है?',
    en: 'Is the patient conscious — talking or moving — and are they breathing normally?',
  },
  /** No location yet, asked again (non-blocking): the unit cannot leave without it. */
  askLandmarkAgain: {
    roman: 'Ambulance bhejne ke liye jagah chahiye — aap kis jagah ya landmark ke paas hain?',
    dev: 'एम्बुलेंस भेजने के लिए जगह चाहिए — आप किस जगह या लैंडमार्क के पास हैं?',
    bun: 'एम्बुलेंस भेजबे के लाने जगा चाहिए — आप कौन जगा या लैंडमार्क के लिंगां हो?',
    en: 'To send the ambulance I need the place — which place or landmark are you near?',
  },
  /** Asked where the ambulance is (or whether we have the location) while nothing is locked. */
  locationUnknownTruth: {
    roman: 'Abhi aapki location nahin mili hai — kripya jagah ya landmark bataiye ya link se location bhejiye, tabhi ambulance bhej paaungi.',
    dev: 'अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए या लिंक से लोकेशन भेजिए, तभी एम्बुलेंस भेज पाऊँगी।',
    bun: 'अबै तुमाई लोकेशन नईं मिली — जगा या लैंडमार्क बताओ या लिंक से लोकेशन भेजो, तबई एम्बुलेंस भेज पाहैं।',
    en: 'I do not have your location yet — please tell me the place or a landmark, or send it from the link, so I can send the ambulance.',
  },
  locationUnknownTruthVoice: {
    roman: 'Abhi aapki location nahin mili hai — kripya jagah ya landmark bataiye, tabhi ambulance bhej paaungi.',
    dev: 'अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए, तभी एम्बुलेंस भेज पाऊँगी।',
    bun: 'अबै तुमाई लोकेशन नईं मिली — जगा या लैंडमार्क बताओ, तबई एम्बुलेंस भेज पाहैं।',
    en: 'I do not have your location yet — please tell me the place or a landmark so I can send the ambulance.',
  },
  /** Missing-item nudges (once each, never stalling first aid). */
  nudgeLocationAfterPhoto: {
    roman: 'Photo mil gayi hai, lekin location nahin aayi — kripya location bhi bhej dijiye.',
    dev: 'फोटो मिल गई है, लेकिन लोकेशन नहीं आई — कृपया लोकेशन भी भेज दीजिए।',
    bun: 'फोटो मिल गई, पर लोकेशन नईं आई — लोकेशन भी भेज देओ।',
    en: 'The photo has arrived, but not your location — please send the location too.',
  },
  nudgeLocationAfterVideo: {
    roman: 'Video mil gaya hai, lekin location nahin aayi — kripya location bhi bhej dijiye.',
    dev: 'वीडियो मिल गया है, लेकिन लोकेशन नहीं आई — कृपया लोकेशन भी भेज दीजिए।',
    bun: 'वीडियो मिल गओ, पर लोकेशन नईं आई — लोकेशन भी भेज देओ।',
    en: 'The video has arrived, but not your location — please send the location too.',
  },
  nudgeMedia: {
    roman: 'Location mil gayi hai, agar sambhav ho to ek photo ya chhota video bhi bhej dijiye.',
    dev: 'लोकेशन मिल गई है, अगर संभव हो तो एक फोटो या छोटा वीडियो भी भेज दीजिए।',
    bun: 'लोकेशन मिल गई, हो सके तो एक फोटो या छोटो वीडियो भी भेज देओ।',
    en: 'Your location has arrived — if you can, send a photo or a short video too.',
  },
  videoOk: {
    roman: 'Video mil gaya, ambulance team aur doctor ko bhej diya.',
    dev: 'वीडियो मिल गया, एम्बुलेंस टीम और डॉक्टर को भेज दिया।',
    bun: 'वीडियो मिल गओ, एम्बुलेंस टीम और डाक्टर खों भेज दओ।',
    en: 'Video received and shared with the ambulance team and the doctor.',
  },
  /** "साँस नहीं आ रही, CPR बंद करिए": the count pauses at once (the caller is in charge) - calm, how to restart. */
  cprPausedNoBreath: {
    roman: "Theek hai, CPR ginti rok di hai. Agar aap ya koi aur jaari rakh sake to 'shuru' boliye, main phir ginti shuru kar doongi.",
    dev: "ठीक है, सीपीआर गिनती रोक दी है। अगर आप या कोई और जारी रख सके तो 'शुरू' बोलिए, मैं फिर गिनती शुरू कर दूँगी।",
    bun: "ठीक है, सीपीआर गिनती रोक दई है। अगर आप या कोऊ और जारी रख सकें तो 'सुरू' बोलो, हम फिर गिनती सुरू कर दैहैं।",
    en: "Okay, CPR count paused. If you or someone else can continue, say 'start' and I will resume counting.",
  },
  /** Kept for reference: no longer spoken (an explicit stop always pauses). */
  cprMustContinue: {
    roman: 'Saans nahin aa rahi to CPR rokna nahin hai — meri ginti ke saath dabaate rahiye.',
    dev: 'साँस नहीं आ रही तो सीपीआर रोकना नहीं है — मेरी गिनती के साथ दबाते रहिए।',
    bun: 'साँस नईं आ रई तो सीपीआर रोकने नइयाँ — हमाई गिनती के संगे दबाउत रओ।',
    en: 'If they are not breathing, CPR must not stop — keep pushing with my count.',
  },
  /** CPR paused with no breathing reported: prompted to restart (20 s, then every 30 s). */
  cprPausedReminder: {
    roman: 'Saans ab bhi nahin aa rahi to CPR phir se shuru kijiye — "shuru" boliye, main ginti ginungi.',
    dev: 'साँस अब भी नहीं आ रही तो सीपीआर फिर से शुरू कीजिए — "शुरू" बोलिए, मैं गिनती गिनूँगी।',
    bun: 'साँस अबै भी नईं आ रई तो सीपीआर फिर से सुरू करो — "सुरू" बोलो, हम गिनती गिनहैं।',
    en: 'If they are still not breathing, restart CPR — say "start" and I will count.',
  },
  /** "Reconnect Call" after End was tapped by mistake. */
  reconnected: {
    roman: 'Main phir se jud gayi hoon, aapke saath hoon.',
    dev: 'मैं फिर से जुड़ गई हूँ, आपके साथ हूँ।',
    bun: 'हम फिर से जुड़ गए, आपके संगे हैं।',
    en: 'I am back on the line with you.',
  },
  /** AI unavailable and nothing scripted answers the question: ask again, never loop a warning. */
  sayAgain: {
    roman: 'Maaf kijiye, ek baar phir se boliye?',
    dev: 'माफ़ कीजिए, एक बार फिर से बोलिए?',
    bun: 'माफ करियो, एक बेर फिर से बोलो?',
    en: 'Sorry, could you say that once more?',
  },
  intakeCard: {
    roman: 'Ghabraiye mat. Jo dikh raha hai boliye, link se photo bhejiye.',
    dev: 'घबराइए मत। जो दिख रहा है बोलिए, लिंक से फ़ोटो भेजिए।',
    bun: 'घबराओ नइयाँ। जो दिख रओ बताओ, लिंक से फ़ोटो भेजो।',
    en: 'Don’t panic. Say what you see and send a photo from the link.',
  },
  /** Intake card on a voice-only call (basic phone, so no photo request). */
  intakeCardVoice: {
    roman: 'Ghabraiye mat. Jo dikh raha hai boliye.',
    dev: 'घबराइए मत। जो दिख रहा है बोलिए।',
    bun: 'घबराओ नइयाँ। जो दिख रओ बताओ।',
    en: 'Don’t panic. Say what you see.',
  },
  askBleeding: {
    roman: 'Kya khoon beh raha hai?',
    dev: 'क्या खून बह रहा है?',
    bun: 'खून बह रओ का?',
    en: 'Is there any bleeding?',
  },
  // No "ambulance is coming" in fixed lines: that is said only from the live, locked dispatch.
  monitoring: {
    roman: 'Nazar rakhiye, hilaaiye mat, main aapke saath hoon.',
    dev: 'नज़र रखिए, हिलाइए मत, मैं आपके साथ हूँ।',
    bun: 'नज़र राखो, हलाओ मत, हम आपके संगे हैं।',
    en: 'Keep watching, don’t move them, I am with you.',
  },
  cprIntro: {
    roman: 'Dono haath chhaati ke beech, zor se aur tez dabaiye. Main abhi ek, do, teen, chaar ginungi — meri ginti ke saath dabaiye.',
    dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए। मैं अभी एक, दो, तीन, चार गिनूँगी — मेरी गिनती के साथ दबाइए।',
    bun: 'दोई हात छाती के बीच, जोर से और तेज़ दबाओ। हम अबई एक, दो, तीन, चार गिनहैं — हमाई गिनती के संगे दबाओ।',
    en: 'Both hands on the centre of the chest, push hard and fast. I will count one, two, three, four — push with my count.',
  },
  cprCount: {
    roman: 'Ek, do, teen, chaar, paanch, chhe, saat, aath, nau, das.',
    dev: 'एक, दो, तीन, चार, पाँच, छह, सात, आठ, नौ, दस।',
    bun: 'एक, दो, तीन, चार, पाँच, छह, सात, आठ, नौ, दस।',
    en: 'One to ten - keep pushing hard and fast.',
  },
  cprTeach: {
    roman: 'Koi baat nahi, main saath mein karwaati hoon. Dono haath chhaati ke beech, kohni seedhi, zor se aur tez dabaiye, meri ginti ke saath.',
    dev: 'कोई बात नहीं, मैं साथ में करवाती हूँ। दोनों हाथ छाती के बीच, कोहनी सीधी, ज़ोर से और तेज़ दबाइए, मेरी गिनती के साथ।',
    bun: 'कोई बात नइयाँ, हम संगे करवा रए। दोई हात छाती के बीच, कोहनी सीधी, जोर से और तेज़ दबाओ, हमाई गिनती के संगे।',
    en: "That's okay, I'll talk you through it. Both hands on the centre of the chest, elbows straight, push hard and fast with my count.",
  },
  /** CPR is paused and the caller does not know how: one clear sentence, then she waits for "शुरू". */
  cprPausedTeach: {
    roman: 'Dono haath ek ke upar ek chhaati ke bilkul beech mein rakhein, kohni seedhi rakhein aur zor se tez dabaayein - taiyaar hon to shuru boliye, main ginti ginungi.',
    dev: 'दोनों हाथ एक के ऊपर एक छाती के बिल्कुल बीच में रखें, कोहनी सीधी रखें और ज़ोर से तेज़ दबाएँ — तैयार हों तो शुरू बोलिए, मैं गिनती गिनूँगी।',
    bun: 'दोई हात एक के ऊपर एक छाती के ठीक बीच में रखो, कोहनी सीधी रखो और जोर से तेज़ दबाओ — तैयार हो तो शुरू बोलो, हम गिनती गिनबी।',
    en: "Place both hands, one on top of the other, right in the centre of the chest, keep your elbows straight and push hard and fast. Say 'start' when you're ready and I'll count.",
  },
  cprStopped: {
    roman: 'Shabaash! Saans par nazar rakhiye, hilaaiye mat.',
    dev: 'शाबाश! साँस पर नज़र रखिए, हिलाइए मत।',
    bun: 'साबास! साँस पे नज़र राखो, हलाओ मत।',
    en: 'Well done! Watch the breathing, don’t move them.',
  },
  noise: {
    roman: 'Shor zyada hai. Phone munh ke paas laaiye, sirf haan ya na boliye: kya saans chal rahi hai?',
    dev: 'शोर ज़्यादा है। फ़ोन मुँह के पास लाइए, सिर्फ़ हाँ या ना बोलिए: क्या साँस चल रही है?',
    bun: 'भौत सोर है। फ़ोन मों के पास लाओ, बस हओ या नइयाँ बोलो: साँस चल रई का?',
    en: 'It’s too noisy. Bring the phone close, say only yes or no: are they breathing?',
  },
  blurry: {
    roman: 'Photo saaf nahi. Koi baat nahi, boliye kya dikh raha hai.',
    dev: 'फ़ोटो साफ़ नहीं। कोई बात नहीं, बोलिए क्या दिख रहा है।',
    bun: 'फ़ोटो साफ़ नइयाँ। कौनऊ बात नइयाँ, बताओ का दिख रओ।',
    en: 'Photo not clear. No problem - continue by voice.',
  },
  photoAnswer: {
    roman: 'Photo ambulance team aur doctor ko bhej di hai. Main diagnose nahi kar sakti, bas safe first aid bataungi.',
    dev: 'फ़ोटो एम्बुलेंस टीम और डॉक्टर को भेज दी है। मैं डायग्नोस नहीं कर सकती, बस सुरक्षित फ़र्स्ट एड बताऊँगी।',
    bun: 'फ़ोटो एम्बुलेंस टीम और डॉक्टर खों भेज दई है। हम बीमारी नईं बता सकत, बस सही फ़र्स्ट एड बताहैं।',
    en: 'Photo sent to the ambulance team and doctor. I can’t diagnose - I’ll only give safe first aid.',
  },
  breathingHowTo: {
    roman: 'Haan, naak ke paas haath rakhiye aur chhaati uthti-girti dekhiye 10 second.',
    dev: 'हाँ, नाक के पास हाथ रखिए और छाती उठती-गिरती देखिए, दस सेकंड।',
    bun: 'हओ, नाक के पास हात राखो और छाती उठत-गिरत देखो, दस सेकंड।',
    en: 'Yes - hold your hand near the nose and watch the chest rise and fall for 10 seconds.',
  },
  // Short, human acknowledgements; the engine follows them with the current step itself
  // (never a dead-end "do the step written above").
  ackStep: {
    roman: 'Ji, main saath hoon.',
    dev: 'जी, मैं साथ हूँ।',
    bun: 'हओ, हम संगे हैं।',
    en: 'Yes, I’m with you.',
  },
  ackStepAlt: {
    roman: 'Theek hai, main aapke saath hoon.',
    dev: 'ठीक है, मैं आपके साथ हूँ।',
    bun: 'ठीक है, हम आपके संगे हैं।',
    en: 'Okay, I’m right here with you.',
  },
  // The card was read moments ago: a short nudge instead of reading it again.
  keepGoing: {
    roman: 'Ji, bas yahi karte rahiye, main aapke saath hoon.',
    dev: 'जी, बस यही करते रहिए, मैं आपके साथ हूँ।',
    bun: 'हओ, बस जेई करत रओ, हम संगे हैं।',
    en: 'Yes, just keep doing this - I’m right here with you.',
  },
  ackMonitor: {
    roman: 'Saans par nazar rakhiye. Ruk jaaye to turant boliye — main CPR karwaungi.',
    dev: 'साँस पर नज़र रखिए। रुक जाए तो तुरंत बोलिए — मैं सीपीआर करवाऊँगी।',
    bun: 'साँस पे नज़र राखो। रुक जाए तो तुरतई बोलो — हम सीपीआर करवाहैं।',
    en: 'Watch the breathing. If it stops, tell me at once — I will guide CPR.',
  },
  ackMonitorAlt: {
    roman: 'Theek hai, EMT team ko bata diya. Hilaaiye mat, saath rahiye.',
    dev: 'ठीक है, ईएमटी टीम को बता दिया। हिलाइए मत, साथ रहिए।',
    bun: 'ठीक है, ईएमटी टीम खों बता दओ। हलाओ मत, संगे रओ।',
    en: 'Okay, I’ve told the EMT team. Don’t move them, stay with them.',
  },
  askBreathingYesNo: {
    roman: 'Samajh gayi. Bas itna boliye: haan ya na, saans chal rahi hai?',
    dev: 'समझ गई। बस इतना बोलिए: हाँ या ना, साँस चल रही है?',
    bun: 'समझ गए। बस इत्तो बोलो: हओ या नइयाँ, साँस चल रई का?',
    en: 'Got it. Just say yes or no: are they breathing?',
  },
  askBreathingYesNoAlt: {
    roman: 'Chhaati dekhiye: uth-gir rahi hai? Haan ya na boliye.',
    dev: 'छाती देखिए: उठ-गिर रही है? हाँ या ना बोलिए।',
    bun: 'छाती देखो: उठ-गिर रई का? हओ या नइयाँ बोलो।',
    en: 'Look at the chest: is it rising and falling? Say yes or no.',
  },
  hearingOk: {
    roman: 'Haan, main aapko bilkul saaf sun rahi hoon. Bataiye mareez ki kya haalat hai?',
    dev: 'हाँ, मैं आपको बिल्कुल साफ़ सुन रही हूँ। बताइए मरीज़ की क्या हालत है?',
    bun: 'हओ, हम तुमाई बात साफ़ सुन रए हैं। बताओ, मरीज़ की का हालत है?',
    en: 'Yes, I can hear you clearly. Tell me how the injured person is doing.',
  },
  photoOffer: {
    roman: 'Haan, SMS wale link mein "Send Photo" dabakar photo bhej dijiye — seedha ambulance team ko dikh jayegi.',
    dev: 'हाँ, एसएमएस वाले लिंक में "सेंड फ़ोटो" दबाकर फ़ोटो भेज दीजिए, सीधा एम्बुलेंस टीम को दिख जाएगी।',
    bun: 'हओ, एसएमएस वारे लिंक में "सेंड फ़ोटो" दबा के फ़ोटो भेज दो, सीधी एम्बुलेंस टीम खों दिख जैहै।',
    en: 'Yes - tap "Send Photo" in the SMS link; the ambulance team will see it directly.',
  },
  photoOk: {
    roman: 'Photo mil gayi, ambulance team ko bhej di.',
    dev: 'फ़ोटो मिल गई, एम्बुलेंस टीम को भेज दी।',
    bun: 'फ़ोटो मिल गई, एम्बुलेंस टीम खों भेज दई।',
    en: 'Photo received and shared with the ambulance team.',
  },
  // Spoken the moment a visual guide is pushed to the companion feed. The action comes
  // first (time-critical), the "I've sent it" note second.
  guideCpr: {
    roman: 'Dono haath chhaati ke beech, zor se aur tez dabaiye. Main abhi ek, do, teen, chaar ginungi — meri ginti ke saath dabaiye. Link par CPR ka tareeka bhi dikh raha hai.',
    dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए। मैं अभी एक, दो, तीन, चार गिनूँगी — मेरी गिनती के साथ दबाइए। लिंक पर सीपीआर का तरीका भी दिख रहा है।',
    bun: 'दोई हात छाती के बीच, जोर से और तेज़ दबाओ। लिंक पे सीपीआर को तरीका दिख रओ है, हम गिनती गिनहैं।',
    en: 'Both hands on the centre of the chest, push hard and fast. The CPR guide is on the link too; I will count.',
  },
  guideBleeding: {
    roman: 'Link par khoon rokne ka tareeka bhi dikh raha hai. Kapda mat hataiye, zarurat ho to upar aur rakhiye.',
    dev: 'लिंक पर खून रोकने का तरीका भी दिख रहा है। कपड़ा मत हटाइए, ज़रूरत हो तो ऊपर और रखिए।',
    bun: 'लिंक पे खून रोकबे को तरीका दिख रओ है। कपड़ा मत हटाओ, जरूरत होय तो ऊपर और राखो।',
    en: 'The bleeding guide is on the link too. Do not remove the cloth; add more on top if needed.',
  },
  guideRecovery: {
    roman: 'Link par karvat ka tareeka bhi dikh raha hai. Sirf ulti ya gharghrahat ho tab, sir-gardan seedhi rakhte hue karvat dilaiye.',
    dev: 'लिंक पर करवट का तरीका भी दिख रहा है। सिर्फ़ उल्टी या घरघराहट हो तब, सिर-गर्दन सीधी रखते हुए करवट दिलाइए।',
    bun: 'लिंक पे करवट को तरीका दिख रओ है। बस उल्टी या घरघराहट होय तब, मूँड़-गरदन सूदी राख के करवट दिलाओ।',
    en: 'The recovery-position guide is on the link too. Only if they vomit or gurgle, roll them onto their side keeping head and neck in line.',
  },
  // Voice-only call (basic phone, no link): the same instructions, with no "it is on the link" note.
  guideCprVoice: {
    roman: 'Dono haath chhaati ke beech, zor se aur tez dabaiye. Main abhi ek, do, teen, chaar ginungi — meri ginti ke saath dabaiye.',
    dev: 'दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए। मैं अभी एक, दो, तीन, चार गिनूँगी — मेरी गिनती के साथ दबाइए।',
    bun: 'दोई हात छाती के बीच, जोर से और तेज़ दबाओ। हम गिनती गिनहैं, संगे दबाउत रओ।',
    en: 'Both hands on the centre of the chest, push hard and fast. I will count; keep pushing with me.',
  },
  guideBleedingVoice: {
    roman: 'Saaf kapde se ghaav par zor se dabaaye rakhiye. Kapda mat hataiye, zarurat ho to upar aur rakhiye.',
    dev: 'साफ़ कपड़े से घाव पर ज़ोर से दबाए रखिए। कपड़ा मत हटाइए, ज़रूरत हो तो ऊपर और रखिए।',
    bun: 'साफ कपड़ा से घाव पे जोर से दबाए राखो। कपड़ा मत हटाओ, जरूरत होय तो ऊपर और राखो।',
    en: 'Keep firm pressure on the wound with a clean cloth. Do not remove it; add more on top if needed.',
  },
  guideRecoveryVoice: {
    roman: 'Sirf ulti ya gharghrahat ho tab, sir-gardan seedhi rakhte hue karvat dilaiye.',
    dev: 'सिर्फ़ उल्टी या घरघराहट हो तब, सिर-गर्दन सीधी रखते हुए करवट दिलाइए।',
    bun: 'बस उल्टी या घरघराहट होय तब, मूँड़-गरदन सूदी राख के करवट दिलाओ।',
    en: 'Only if they vomit or gurgle, roll them onto their side keeping head and neck in line.',
  },
  photoAnswerVoice: {
    roman: 'Photo ki zarurat nahi, ambulance team khud photo legi. Aap bas bolkar bataiye, kya dikh raha hai.',
    dev: 'फ़ोटो की ज़रूरत नहीं, एम्बुलेंस टीम खुद फ़ोटो लेगी। आप बस बोलकर बताइए, क्या दिख रहा है।',
    bun: 'फ़ोटो की जरूरत नइयाँ, एम्बुलेंस टीम खुदई फ़ोटो लैहै। तुम बस बोल के बताओ, का दिख रओ।',
    en: 'No photo needed; the ambulance team will take photos. Just tell me what you see.',
  },
  // ---- off-script realities at a crash scene (answered first, then back to the current step)
  offWater: {
    roman: 'Paani, khaana ya koi dawa, kuch bhi muh mein mat dijiye. Gale mein atakne ka khatra hai, doctor hi denge.',
    dev: 'पानी, खाना या कोई दवा, कुछ भी मुँह में मत दीजिए। गले में अटकने का खतरा है, डॉक्टर ही देंगे।',
    bun: 'पानी, खाना या कोई दवाई, कछू भी मों में मत दइओ। गरे में अटकबे को खतरा है, डाक्टर ई दैहें।',
    en: 'No water, food or medicine - nothing by mouth. It can choke them; the doctors will give what is needed.',
  },
  offVomitSide: {
    roman: 'Ulti ho rahi hai to unhe ek karvat lita dijiye, taaki ulti bahar nikle aur saans chalti rahe. Muh mein ungli mat daaliye.',
    dev: 'उल्टी हो रही है तो उन्हें एक करवट लिटा दीजिए, ताकि उल्टी बाहर निकले और साँस चलती रहे। मुँह में उँगली मत डालिए।',
    bun: 'उलटी हो रई है तो उने एक करवट लिटा देओ, जीसे उलटी बाहर निकरे और साँस चलत रहे। मों में उँगरी मत डारो।',
    en: 'If they are vomiting, lay them on their side so it drains and they keep breathing. Don’t put fingers in the mouth.',
  },
  offVomitSpine: {
    roman: 'Ulti ho to do-teen log milkar sir, gardan aur shareer ek saath seedha rakhte hue karvat dilaiye. Gardan alag se bilkul mat modiye.',
    dev: 'उल्टी हो तो दो-तीन लोग मिलकर सिर, गर्दन और शरीर एक साथ सीधा रखते हुए करवट दिलाइए। गर्दन अलग से बिल्कुल मत मोड़िए।',
    bun: 'उलटी हो तो दो-तीन जने मिलके मूँड़, गरदन और देह एक संगे सूदी राखत भए करवट दिलाओ। गरदन अलग से बिलकुल मत मोड़ो।',
    en: 'If they vomit, two or three people roll them together, keeping head, neck and body in one line. Never twist the neck on its own.',
  },
  offVomitCpr: {
    roman: 'Ulti ho to sabki madad se poore shareer ko ek saath karvat dilaiye, muh saaf hote hi seedha litakar phir se chhaati dabaiye.',
    dev: 'उल्टी हो तो सबकी मदद से पूरे शरीर को एक साथ करवट दिलाइए, मुँह साफ़ होते ही सीधा लिटाकर फिर से छाती दबाइए।',
    bun: 'उलटी होय तो सबकी मदद से पूरी देह खों एक संगे करवट दिलाओ, मों साफ होतई सूदो लिटा के फिर से छाती दबाओ।',
    en: 'If they vomit, roll the whole body together onto its side; once the mouth is clear, lay them flat and push on the chest again.',
  },
  offCrowd: {
    roman: 'Logon se kahiye ki thoda peeche hatein aur hawa aane dein. Aap mareez ke paas rahiye, ek vyakti traffic rokne mein madad kare.',
    dev: 'लोगों से कहिए कि थोड़ा पीछे हटें और हवा आने दें। आप मरीज़ के पास रहिए, एक व्यक्ति ट्रैफ़िक रोकने में मदद करे।',
    bun: 'लोगन से कओ के तनक पाछें हटें और हवा आन दें। आप मरीज के लिंगा रओ, एक जनो गाड़ियन खों रोकबे में मदद करे।',
    en: 'Ask people to step back and give them air. Stay beside the patient; have one person help hold back the traffic.',
  },
  offFear: {
    roman: 'Ghabraiye mat, aap bahut achha kar rahe hain aur main aapke saath hoon. Ek gehri saans lijiye, hum milkar karenge.',
    dev: 'घबराइए मत, आप बहुत अच्छा कर रहे हैं और मैं आपके साथ हूँ। एक गहरी साँस लीजिए, हम मिलकर करेंगे।',
    bun: 'घबराओ मत, आप भौत अच्छो कर रए हो और हम आपके संगे हैं। एक गहरी साँस लेओ, हम मिलके करहैं।',
    en: 'Don’t panic - you’re doing really well, and I’m right here with you. Take one deep breath; we’ll do this together.',
  },
  offMove: {
    roman: 'Unhe uthaiye mat aur gaadi mein mat daaliye, reedh ya gardan ki chot badh sakti hai. Sirf aag, petrol leak ya traffic ka khatra ho tabhi hataiye.',
    dev: 'उन्हें उठाइए मत और गाड़ी में मत डालिए, रीढ़ या गर्दन की चोट बढ़ सकती है। सिर्फ़ आग, पेट्रोल लीक या ट्रैफ़िक का खतरा हो तभी हटाइए।',
    bun: 'उने उठाओ मत और गाड़ी में मत डारो, रीढ़ या गरदन की चोट बढ़ सकत है। बस आग, पेट्रोल लीक या गाड़ियन को खतरा होय तबई हटाओ।',
    en: 'Don’t lift them or put them in a car - it can worsen a spine or neck injury. Move them only if there is fire, a fuel leak or traffic danger.',
  },
  // ---- simulated 108 ambulance (telemetry)
  cprCountNow: {
    roman: 'Theek hai, main gin rahi hoon — meri ginti ke saath dabaiye.',
    dev: 'ठीक है, मैं गिन रही हूँ — मेरी गिनती के साथ दबाइए।',
    bun: 'ठीक है, हम गिन रए — हमाई गिनती के संगे दबाओ।',
    en: 'Okay, I am counting — push with my count.',
  },
  countNeedsCheck: {
    roman: 'Pehle dekhiye, saans chal rahi hai? Nahi chal rahi to boliye "saans nahi" — main turant ginti shuru karti hoon.',
    dev: 'पहले देखिए, साँस चल रही है? नहीं चल रही तो बोलिए "साँस नहीं" — मैं तुरंत गिनती शुरू करती हूँ।',
    bun: 'पहले देखो, साँस चल रई है? नईं चल रई तो बोलो "साँस नईं" — हम तुरतई गिनती शुरू करत।',
    en: 'First check — is he breathing? If not, say "not breathing" and I will start counting at once.',
  },
  ambulanceAtScene: {
    roman: '108 ambulance pahunch gayi hai. Team ko haath hilaakar bulaaiye — ab woh sambhaal lenge.',
    dev: '108 एम्बुलेंस पहुँच गई है। टीम को हाथ हिलाकर बुलाइए — अब वे संभाल लेंगे।',
    bun: '108 एम्बुलेंस पहुँच गई है। टीम खों हात हिला के बुलाओ — अब वे सम्हार लैहें।',
    en: 'The 108 ambulance has arrived. Wave the team over — they will take over now.',
  },
  ambulanceNear: {
    roman: '108 ambulance kareeb 2 minute mein pahunch rahi hai. Raasta saaf rakhiye aur haath hilaakar bulaaiye.',
    dev: '108 एम्बुलेंस करीब 2 मिनट में पहुँच रही है। रास्ता साफ़ रखिए और हाथ हिलाकर बुलाइए।',
    bun: '108 एम्बुलेंस करीब 2 मिनट में आ रई है। रस्ता साफ राखो और हात हिला के बुलाओ।',
    en: 'The 108 ambulance is about 2 minutes away. Keep the road clear and wave them in.',
  },
  // ---- CPR started before the bleeding step: a second helper presses the wound, compressions never pause
  cprBleedHelper: {
    roman: 'Khoon rokne ke liye kisi doosre vyakti se kahiye ki ghaav par kapda rakhkar zor se dabaaye. Aap chhaati dabaana mat rokiye.',
    dev: 'खून रोकने के लिए किसी दूसरे व्यक्ति से कहिए कि घाव पर कपड़ा रखकर ज़ोर से दबाए। आप छाती दबाना मत रोकिए।',
    bun: 'खून रोकबे के लाने कोनऊ दूसरे जने से कओ के घाव पे कपड़ा राख के जोर से दबाए। आप छाती दबाबो मत रोको।',
    en: 'To stop the bleeding, ask someone else to press a cloth hard on the wound. Don’t stop pushing on the chest.',
  },
  handoffClose: {
    roman: 'Shukriya, aapne bahut achha kiya. Ab ambulance team sambhal legi.',
    dev: 'शुक्रिया, आपने बहुत अच्छा किया। अब एम्बुलेंस टीम संभाल लेगी।',
    bun: 'भौत अच्छो करो तुमने, धन्यवाद। अब एम्बुलेंस वारे सम्हार लैहैं।',
    en: 'Thank you, you did really well. The ambulance team is taking over now.',
  },
  // Pass G: "ambulance aa gayi" while the live unit is still far away - ask once, never end the call
  /** Pass I: hands-only CPR - a rescue-breath question gets this in full, between counts. */
  mouthToMouth: {
    roman: 'Nahin, munh se saans dene ki zaroorat nahin hai — sirf chhaati ke beech tez aur lagaataar dabaate rahiye.',
    dev: 'नहीं, मुँह से साँस देने की ज़रूरत नहीं है — सिर्फ़ छाती के बीच तेज़ और लगातार दबाते रहिए।',
    bun: 'नईं, मूँ से साँस दैबे की जरूरत नइयाँ — बस छाती के बीच तेज और लगातार दबाउत रओ।',
    en: 'No, rescue breaths are not needed — just keep pushing hard and fast in the centre of the chest.',
  },
  /** Every ~25 s of counting: a short nudge (the full intro again sounded like a restart). */
  cprKeepGoing: {
    roman: 'Zor se aur tez dabaate rahiye, main ginti gin rahi hoon.',
    dev: 'ज़ोर से और तेज़ दबाते रहिए, मैं गिनती गिन रही हूँ।',
    bun: 'जोर से और तेज दबाउत रओ, हम गिनती गिन रए।',
    en: 'Keep pushing hard and fast, I am counting.',
  },
  cprResume: {
    roman: 'Theek hai, phir se shuru — dono haath chhaati ke beech, zor se aur tez. Main ginti gin rahi hoon.',
    dev: 'ठीक है, फिर से शुरू — दोनों हाथ छाती के बीच, ज़ोर से और तेज़। मैं गिनती गिन रही हूँ।',
    bun: 'ठीक है, फिर से शुरू — दोई हात छाती के बीच, जोर से और तेज। हम गिनती गिन रए।',
    en: 'Okay, starting again — both hands on the centre of the chest, hard and fast. I am counting.',
  },
  /** Head / ear / nose / skull: a gentle cloth only - firm pressure is for limb wounds. */
  headBleedRule: {
    roman: 'Kaan, naak ya phate hue sir par zor se dabaav mat daaliye aur kapda mat thoonsiye — sirf halke se saaf kapda rakhiye. Haath-pair ke ghaav par hi seedha dabaav daalte hain.',
    dev: 'कान, नाक या फटे हुए सिर पर ज़ोर से दबाव मत डालिए और कपड़ा मत ठूँसिए — सिर्फ़ हल्के से साफ़ कपड़ा रखिए। हाथ-पैर के घाव पर ही सीधा दबाव डालते हैं।',
    bun: 'कान, नाक या फटे मूँड़ पे जोर से दबाव मत डारो और कपड़ा मत ठूँसो — बस हलके से साफ कपड़ा राखो। हात-पाँव के घाव पे ई सीधो दबाव डारत।',
    en: 'Do not press hard on the ear, nose or a split head and do not plug them — just lay a clean cloth gently. Firm direct pressure is only for arm and leg wounds.',
  },
  limbBleedRule: {
    roman: 'Haan, saaf kapde se ghaav par lagaataar seedha dabaav daaliye; kapda bheeg jaaye to upar aur kapda rakhiye, pehla mat hataaiye.',
    dev: 'हाँ, साफ़ कपड़े से घाव पर लगातार सीधा दबाव डालिए; कपड़ा भीग जाए तो ऊपर और कपड़ा रखिए, पहला मत हटाइए।',
    bun: 'हओ, साफ कपड़ा से घाव पे लगातार सीधो दबाव डारो; कपड़ा भींज जाए तो ऊपर और कपड़ा राखो, पहलो मत हटाओ।',
    en: 'Yes, keep firm, continuous pressure on the wound with a clean cloth; if it soaks through, add more on top and never remove the first.',
  },
  hindiBack: {
    roman: 'Theek hai, ab main Hindi mein bataungi.',
    dev: 'ठीक है, अब मैं हिंदी में बताऊँगी।',
    bun: 'ठीक है, अब हम हिंदी में बताहैं।',
    en: 'Okay, I will guide you in Hindi now.',
  },
  /** No location yet - asked where the crash is. */
  askLandmark: {
    roman: 'Aap kis jagah ya landmark ke paas hain?',
    dev: 'आप किस जगह या लैंडमार्क के पास हैं?',
    bun: 'आप कौन जगा या कौन से लैंडमार्क के लिंगां हो?',
    en: 'Which place or landmark are you near?',
  },
  arrivalCheck: {
    roman: 'Kya ambulance aapke paas pahunch gayi hai? Haan boliye.',
    dev: 'क्या एम्बुलेंस आपके पास पहुँच गई है? हाँ बोलिए।',
    bun: 'का एम्बुलेंस तुमाए लिंगां आ गई? हाँ बोलो।',
    en: 'Has the ambulance reached you? Say yes.',
  },
  // Pass G: step confirmation
  stepUnable: {
    roman: 'Koi baat nahi, maine ambulance team ko bata diya hai. Ab agla kadam suniye.',
    dev: 'कोई बात नहीं, मैंने एम्बुलेंस टीम को बता दिया है। अब अगला कदम सुनिए।',
    bun: 'कोई बात नईं, हमने एम्बुलेंस वारन खों बता दओ। अब अगलो काम सुनो।',
    en: 'That is okay, I have told the ambulance team. Here is the next step.',
  },
  stepUnableLast: {
    roman: 'Koi baat nahi, maine ambulance team ko bata diya hai. Mareez ke paas rahiye.',
    dev: 'कोई बात नहीं, मैंने एम्बुलेंस टीम को बता दिया है। मरीज़ के पास रहिए।',
    bun: 'कोई बात नईं, हमने एम्बुलेंस वारन खों बता दओ। मरीज़ के लिंगां रओ।',
    en: 'That is okay, I have told the ambulance team. Stay with the patient.',
  },
  stepCheckInTail: {
    roman: 'Agar nahi ho pa raha to bataiye, main agla kadam bataungi.',
    dev: 'अगर नहीं हो पा रहा तो बताइए, मैं अगला कदम बताऊँगी।',
    bun: 'जो नईं हो पा रओ तो बताओ, हम अगलो काम बताहें।',
    en: 'If you cannot do it, tell me and I will give the next step.',
  },
  stepDoneHint: {
    roman: 'Ho jaaye to "ho gaya" boliye.',
    dev: 'हो जाए तो "हो गया" बोलिए।',
    bun: 'हो जाए तो "हो गओ" बोलो।',
    en: 'Say "done" when it is done.',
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
  s: Pick<SharedState, 'phase' | 'steps' | 'stepIndex' | 'noiseFallback' | 'pendingQuestion'> & Partial<Pick<SharedState, 'smartphone'>>,
): { line: ScriptLine; badge: string } {
  if (s.noiseFallback) return { line: LINES.noise, badge: 'Noisy scene' };
  const step = s.phase === 'steps' ? s.steps[s.stepIndex] : undefined;
  if (step) return { line: step, badge: `Step ${s.stepIndex + 1}/${s.steps.length}` };
  if (s.phase === 'monitoring') return { line: LINES.monitoring, badge: 'Monitoring' };
  if (s.phase === 'cpr') return { line: LINES.cprIntro, badge: 'CPR' };
  if (s.pendingQuestion === 'bleeding') return { line: LINES.askBleeding, badge: 'Question' };
  return { line: s.smartphone === false ? LINES.intakeCardVoice : LINES.intakeCard, badge: 'Intake' };
}

// ---------------------------------------------------------------- off-script answers

/** A road-crash patient with any of these is turned only as one unit (log-roll), never by the head. */
const SPINE_RISK: readonly Flag[] = ['suspected_spine', 'suspected_head_injury', 'suspected_fracture', 'helmet_on', 'unconscious'];

/** Direct, safe answer to an off-script scene question (water, vomiting, crowd, fear, lifting). */
export function offScriptLine(intent: OffScriptIntent, s: Pick<SharedState, 'flags' | 'phase'> & { ambulance?: Ambulance | null }): ScriptLine {
  switch (intent) {
    case 'eta':
      return ambulanceEtaLine(s.ambulance ?? null); // pass the LIVE unit (liveAmbulance) for current numbers
    case 'move':
      return LINES.offMove;
    case 'vomit':
      if (s.phase === 'cpr') return LINES.offVomitCpr;
      return s.flags.some((f) => SPINE_RISK.includes(f)) ? LINES.offVomitSpine : LINES.offVomitSide;
    case 'water':
      return LINES.offWater;
    case 'crowd':
      return LINES.offCrowd;
    case 'fear':
      return LINES.offFear;
  }
}

// ---------------------------------------------------------------- step confirmation (Pass G)

/**
 * Before the next step, the bystander confirms the last one: "क्या आपने सिर स्थिर रख लिया है?".
 * Spoken after ~11 s of silence on a step, or when the reply is only "ठीक है". A yes / "हो गया"
 * marks the step done; "नहीं हो पा रहा" / "कपड़ा नहीं है" logs it as a gap for the EMT.
 */
export const STEP_CONFIRM: Partial<Record<StepId, ScriptLine>> = {
  safety: { roman: 'Kya aap surakshit jagah par hain?', dev: 'क्या आप सुरक्षित जगह पर हैं?', bun: 'का तुम बचके ठाड़े हो?', en: 'Are you in a safe spot?' },
  helmet: { roman: 'Kya helmet waise hi rakha hai, sir seedha hai?', dev: 'क्या हेलमेट वैसे ही रखा है, सिर सीधा है?', bun: 'हेलमेट वैसई राखो है, मूँड़ सूदो है?', en: 'Is the helmet still on and the head straight?' },
  head: { roman: 'Kya sir par bas halke se saaf kapda rakh diya hai?', dev: 'क्या सिर पर बस हल्के से साफ़ कपड़ा रख दिया है?', bun: 'मूँड़ पे बस हलके से साफ कपड़ा धर दओ का?', en: 'Have you laid a clean cloth gently on the head?' },
  spine: { roman: 'Kya mareez bina hilaaye, gardan seedhi hai?', dev: 'क्या मरीज़ बिना हिलाए, गर्दन सीधी है?', bun: 'मरीज बिना हलाए, गरदन सूदी है का?', en: 'Is the patient left unmoved, neck straight?' },
  bleeding: { roman: 'Kya kapda rakhkar dabaav daal liya?', dev: 'क्या कपड़ा रखकर दबाव डाल लिया?', bun: 'कपड़ा धर के दबा दओ का?', en: 'Have you pressed a cloth on the wound?' },
  water: { roman: 'Samajh gaye? Paani nahi dena hai.', dev: 'समझ गए? पानी नहीं देना है।', bun: 'समझ गए? पानी नईं देने।', en: 'Understood? No water.' },
};

/** Crew-facing name of each coached step (EMT "Bystander First-Aid Gaps" strip). */
export const STEP_GAP_LABEL: Record<string, string> = {
  safety: 'Scene safety',
  helmet: 'Helmet / head kept straight',
  head: 'Ear / nose / head wound — no packing',
  spine: 'Not moved · neck kept straight',
  bleeding: 'Bleeding pressure',
  water: 'No food or water',
  breathing_check: 'Breathing check',
};

/** "⚠ Bleeding pressure not applied — no cloth on scene" */
export function stepGapText(g: { stepId: string; label: string; reason?: string }): string {
  const what = g.stepId === 'bleeding' ? 'Bleeding pressure not applied' : g.stepId === 'safety' ? 'Scene not secured' : g.stepId === 'spine' || g.stepId === 'head' ? `${g.label} — not done` : `${g.label} — not done`;
  return `${what}${g.reason ? ` — ${g.reason}` : ''}`;
}


// ---------------------------------------------------------------- dialect + line keys

const KEY_BY_LINE = new Map<ScriptLine, string>();
const LINE_BY_KEY = new Map<string, ScriptLine>();
for (const [k, v] of Object.entries(STEPS)) {
  KEY_BY_LINE.set(v, `STEPS.${k}`);
  LINE_BY_KEY.set(`STEPS.${k}`, v);
}
for (const [k, v] of Object.entries(LINES)) {
  KEY_BY_LINE.set(v, `LINES.${k}`);
  LINE_BY_KEY.set(`LINES.${k}`, v);
}

/** Stable key of a script line ("LINES.monitoring"), stored on its chat bubble. */
export const lineKeyOf = (line: ScriptLine): string | undefined => KEY_BY_LINE.get(line);
export const lineByKey = (key: string): ScriptLine | undefined => LINE_BY_KEY.get(key);

/** What the bystander screen shows for a line: Bundeli Devanagari in बुंदेली mode, else romanised Hindi. */
export const lineText = (line: ScriptLine, dialect: Dialect): string => (dialect === 'bun' && line.bun ? line.bun : line.roman);

/**
 * Text of a chat bubble on the bystander screen. Shared state always keeps the standard
 * Hindi text (the EMT / ER screens and the PDF never use a dialect); a bubble that came
 * from a script line is re-rendered in Bundeli for a bystander in बुंदेली mode.
 */
export function displayText(m: Pick<ChatMessage, 'text' | 'lineKey' | 'bun'>, dialect: Dialect): string | undefined {
  if (dialect === 'bun' && m.bun) return m.bun;
  if (dialect === 'bun' && m.lineKey) {
    const line = LINE_BY_KEY.get(m.lineKey);
    if (line?.bun) return line.bun;
  }
  return m.text;
}

/** The line as it should be SPOKEN in a dialect (Bundeli goes to the voice as Devanagari). */
export function spokenLine(line: ScriptLine, dialect: Dialect): ScriptLine {
  return dialect === 'bun' && line.bun ? { ...line, dev: line.bun } : line;
}

// ---------------------------------------------------------------- 108 ambulance ETA (spoken from live telemetry)

/** Whole minutes for speech (at least 1 while the unit is still moving). */
const speechMinutes = (seconds: number) => (seconds <= 0 ? 0 : Math.max(1, Math.round(seconds / 60)));

/** Spoken right after the greeting when the 108 unit is dispatched. */
export function ambulanceDispatchLine(etaSeconds: number): ScriptLine {
  const n = speechMinutes(etaSeconds);
  return {
    roman: `108 ambulance nikal chuki hai, kareeb ${n} minute mein pahunch rahi hai.`,
    dev: `108 एम्बुलेंस निकल चुकी है, करीब ${n} मिनट में पहुँच रही है।`,
    bun: `108 एम्बुलेंस निकर चुकी है, करीब ${n} मिनट में आ जैहै।`,
    en: `The 108 ambulance is on its way, about ${n} minutes away.`,
  };
}

/** Answer to "एम्बुलेंस कब आएगी?" / "kitni door hai?" from the live position. */
export function ambulanceEtaLine(amb: Pick<Ambulance, 'status' | 'toScene'> | null): ScriptLine {
  // Nothing is dispatched until the location is locked: never "on its way" before that.
  if (!amb) return LINES.locationUnknownTruth;
  if (amb.status === 'at_scene' || amb.toScene.etaSeconds <= 0) {
    return {
      roman: '108 ambulance aapke paas pahunch gayi hai. Team ko mareez tak raasta dikhaaiye.',
      dev: '108 एम्बुलेंस आपके पास पहुँच गई है। टीम को मरीज़ तक रास्ता दिखाइए।',
      bun: '108 एम्बुलेंस आपके लिंगा आ गई है। टीम खों मरीज लौं रस्ता दिखाओ।',
      en: 'The 108 ambulance has reached you. Show the team the way to the patient.',
    };
  }
  const n = speechMinutes(amb.toScene.etaSeconds);
  const km = amb.toScene.distanceKm;
  const far = km < 1 ? 'एक किलोमीटर से भी कम' : `करीब ${Math.round(km)} किलोमीटर`;
  const farBun = km < 1 ? 'एक किलोमीटर से भी कम' : `करीब ${Math.round(km)} किलोमीटर`;
  const farRoman = km < 1 ? 'ek kilometre se bhi kam' : `kareeb ${Math.round(km)} kilometre`;
  return {
    roman: `108 ambulance abhi ${farRoman} door hai, kareeb ${n} minute mein pahunch jaayegi. Aap saath bane rahiye.`,
    dev: `108 एम्बुलेंस अभी ${far} दूर है, करीब ${n} मिनट में पहुँच जाएगी। आप साथ बने रहिए।`,
    bun: `108 एम्बुलेंस अबै ${farBun} दूर है, करीब ${n} मिनट में आ जैहै। आप संगे बने रओ।`,
    en: `The 108 ambulance is ${km < 1 ? 'under a kilometre' : `about ${Math.round(km)} km`} away, about ${n} minutes. Stay with them.`,
  };
}

/**
 * Periodic ETA on a voice-only call (no live-link card to look at): short, from the live
 * position. Null once the unit is at the scene (nothing left to count down).
 */
export function ambulancePeriodicEtaLine(amb: Pick<Ambulance, 'status' | 'toScene'> | null): ScriptLine | null {
  if (!amb || (amb.status !== 'dispatched' && amb.status !== 'en_route_scene') || amb.toScene.etaSeconds <= 0) return null;
  const n = speechMinutes(amb.toScene.etaSeconds);
  const km = amb.toScene.distanceKm;
  const far = km < 1 ? 'एक किलोमीटर से भी कम' : `करीब ${Math.round(km)} किलोमीटर`;
  const farRoman = km < 1 ? 'ek kilometre se bhi kam' : `kareeb ${Math.round(km)} kilometre`;
  return {
    roman: `Ambulance ki khabar: abhi ${farRoman} door hai, lagbhag ${n} minute mein pahunchegi.`,
    dev: `एम्बुलेंस की खबर: अभी ${far} दूर है, लगभग ${n} मिनट में पहुँचेगी।`,
    bun: `एम्बुलेंस की खबर: अबै ${far} दूर है, लगभग ${n} मिनट में आ जैहै।`,
    en: `Ambulance update: ${km < 1 ? 'under a kilometre' : `about ${Math.round(km)} km`} away, about ${n} minutes.`,
  };
}

/** "लोकेशन नोट कर ली — Silk Board के पास।" - the once-only confirmation of a spoken landmark. */
export function landmarkNotedLine(place: string): ScriptLine {
  return {
    roman: `Location note kar li — ${place} ke paas.`,
    dev: `लोकेशन नोट कर ली — ${place} के पास।`,
    bun: `लोकेशन लिख लई — ${place} के लिंगां।`,
    en: `Location noted — near ${place}.`,
  };
}

/** "बंद कर दीजिए CPR": the count stops - and what to do next, with the live ETA. */
export function cprPausedLine(mins: number | null): ScriptLine {
  const eta = mins !== null ? ` — एम्बुलेंस ${mins} मिनट में आ रही है` : '';
  const etaR = mins !== null ? ` — ambulance ${mins} minute mein aa rahi hai` : '';
  const etaE = mins !== null ? ` — the ambulance is ${mins} minutes away` : '';
  return {
    roman: `Theek hai, ginti rok di hai. Agar paas koi hai to baari badlein ya sambhav ho to phir shuru karein${etaR}.`,
    dev: `ठीक है, गिनती रोक दी है। अगर पास कोई है तो बारी बदलें या संभव हो तो फिर शुरू करें${eta}।`,
    en: `Okay, I have stopped the count. If someone is nearby, swap over, or restart when you can${etaE}.`,
  };
}

/** Rescuer fatigue during CPR: one encouraging aside between counts (never the intro again). */
export function cprFatigueLine(mins: number | null): ScriptLine {
  // The ETA only from a real (locked) dispatch - never "on its way" without a location.
  const eta = mins !== null ? `, एम्बुलेंस ${mins} मिनट में पहुँच रही है` : '';
  const etaR = mins !== null ? `, ambulance ${mins} minute mein pahunch rahi hai` : '';
  const etaE = mins !== null ? `, the ambulance is ${mins} minutes away` : '';
  return {
    roman: `Main samajh rahi hoon — paas kisi se madad lekar baari-baari dabaiye${etaR}, dabaate rahiye.`,
    dev: `मैं समझ रही हूँ — पास किसी से मदद लेकर बारी-बारी दबाइए${eta}, दबाते रहिए।`,
    en: `I understand — take turns with someone nearby${etaE}, keep pushing.`,
  };
}

/**
 * "आपको मेरी लोकेशन मिली?" / "कहाँ आ रही है?" - the exact truth: the locked place and the live
 * ETA, or that there is no location yet (and how to give it).
 */
export function locationAnswerLine(locked: { place: string; mins: number | null } | null, opts: { link?: boolean } = {}): ScriptLine {
  if (!locked) return opts.link === false ? LINES.locationUnknownTruthVoice : LINES.locationUnknownTruth;
  const m = locked.mins;
  const at = locked.place ? ` ${locked.place}` : '';
  return {
    roman: `Ji, aapki location${at} hamaare paas hai — ambulance wahin aa rahi hai${m !== null ? `, kareeb ${m} minute mein pahunchegi` : ''}.`,
    dev: `जी, आपकी लोकेशन${at} हमारे पास है — एम्बुलेंस वहीं आ रही है${m !== null ? `, करीब ${m} मिनट में पहुँचेगी` : ''}।`,
    en: `Yes, we have your location${locked.place ? `, ${locked.place}` : ''} — the ambulance is heading there${m !== null ? `, about ${m} minutes away` : ''}.`,
  };
}

/** The moment the location locks: dispatch announced once, with the live ETA from now. */
export function locationLockedLine(place: string | null, mins: number): ScriptLine {
  const at = place ? `${place} ` : '';
  return {
    roman: `Location ${place ? `${place} ` : ''}lock ho gayi hai — 108 ambulance nikal chuki hai, kareeb ${mins} minute mein pahunchegi. Tab tak khud traffic se surakshit rahein aur mareez ko bilkul mat hilaaiye.`,
    dev: `लोकेशन ${at}लॉक हो गई है — 108 एम्बुलेंस निकल चुकी है, करीब ${mins} मिनट में पहुँचेगी। तब तक खुद ट्रैफ़िक से सुरक्षित रहें और मरीज़ को बिल्कुल मत हिलाइए।`,
    bun: `लोकेशन ${at}लॉक हो गई — 108 एम्बुलेंस निकर चुकी है, करीब ${mins} मिनट में आ जैहै। तब लौं खुद गाड़ियन से बचके रओ और मरीज खों बिलकुल मत हलाओ।`,
    en: `Location ${place ? `${place} ` : ''}is locked — the 108 ambulance has left and will reach you in about ${mins} minutes. Until then keep yourself safe from traffic and do not move the patient at all.`,
  };
}

/** "मेरा नाम प्रांजल है" on its own: thanks, then the place (and the link, said right after). */
export function nameThanksLine(name: string, askPlace: boolean): ScriptLine {
  return {
    roman: `Dhanyavaad ${name} ji.${askPlace ? ' Ab bataiye, accident kis jagah ya landmark ke paas hua hai?' : ''}`,
    dev: `धन्यवाद ${name} जी।${askPlace ? ' अब बताइए, एक्सीडेंट किस जगह या लैंडमार्क के पास हुआ है?' : ''}`,
    bun: `धन्यवाद ${name} जी।${askPlace ? ' अब बताओ, एक्सीडेंट कौन जगा या लैंडमार्क के लिंगां भओ?' : ''}`,
    en: `Thank you, ${name}.${askPlace ? ' Now tell me, near which place or landmark did the accident happen?' : ''}`,
  };
}

/** The caller asked for English: confirmed IN English (spoken from `en` in English mode). */
export const ENGLISH_ON: ScriptLine = { roman: 'Sure, I will guide you in English now.', dev: '', en: 'Sure, I will guide you in English now.' };

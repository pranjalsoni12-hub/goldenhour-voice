/**
 * OPTIONAL Vercel serverless function: POST /api/chat
 *
 * Body: { utterance: string, role: 'bystander' | 'emt' | 'er' | 'hub', memoryContext?: string (JSON), context?: object, dialect? }
 * Reply: 200 { reply, advanceStep, startSteps, vitals?, abcde?, provider, ...role fields } | 503 { reply: null, reason } | 400 { error }
 *   role fields (only when the model gave a valid value):
 *     bystander: consciousAnswer, flags, intent
 *     emt:       vitalsPatch, flags, intent
 *     er:        command, targetHospitalId
 *
 * Roles:
 *   - bystander: warm, feminine, Devanagari-only Hindi (or Bundeli) dispatcher. Answers off-script,
 *                panicked questions directly, then bridges back to the current life-saving step.
 *   - emt / er:  crisp clinical assistant in Indian English (Hindi allowed) for the ambulance crew
 *                and the receiving ER doctor; may suggest structured vitals / ABCDE notes, which the
 *                app range-checks and reads back. Clinical actions (accept, divert) stay deterministic.
 *
 * Provider order:
 *   1. Groq   (GROQ_API_KEY)   - openai/gpt-oss-20b (JSON mode)
 *   2. Gemini (GEMINI_API_KEY) - GEMINI_MODEL or gemini-3.6-flash (JSON by prompt, no responseSchema)
 * Total budget 3000 ms (first attempt at most 1700 ms), so a reply always lands inside the
 * browser's 3300 ms timeout. A 503 carries a non-secret `reason` per provider tried
 * (e.g. "groq:openai/gpt-oss-20b=http_429"), so a rate limit or timeout is visible in DevTools.
 *
 * The browser app never needs this: flags, vitals, triage and ER pre-alerts are
 * deterministic TypeScript that runs first. With no keys (or in Docker, where nginx
 * answers /api/chat itself) the app falls back to its scripted replies instantly.
 * Bystander replies must be feminine, Devanagari-only Hindi; EMT / ER replies must never use male
 * Hindi first-person forms. A violating reply counts as a provider failure (next provider, or
 * the app's scripted line). violatesSafety applies to every role.
 * Keys are read server-side only and are never echoed or logged.
 */

import { violatesLanguage } from '../src/ai/languageGuard.js';
import { HOSPITALS } from '../src/data/hospitals.js';
import { cleanBystanderReply, violatesPersona, violatesSafety } from '../src/ai/safety.js';
import { BUNDELI_PROMPT } from '../src/logic/bundelkhandiLexicon.js';
import { FLAG_META } from '../src/types.js';

/** Flag ids the models may return (anything else is dropped). */
export const FLAG_IDS = Object.keys(FLAG_META).join(', ');

/**
 * Noisy venues: PA announcements, crowd voices and side talk leak into the mic. The model stays
 * silent for them ({"ignore": true, "reply": ""}) - the app then says nothing and changes nothing.
 */
export const IGNORE_RULE =
  'GARBLED OR UNRELATED INPUT: If the input is garbled, cut off, noise, or unrelated to this medical emergency, return ONLY {"ignore": true, "reply": ""}. Never guess, never apologise, never switch languages. Do not ask what it means (e.g. "uh the blue chair maybe" -> {"ignore": true, "reply": ""}, never "Which chair?"). ' +
  'BACKGROUND SPEECH: if the latest utterance is clearly NOT addressed to you and has no relevance to this patient / case - a public-address or travel announcement ("good morning everyone", "boarding gate 4", "final call"), crowd chatter, side talk between other people, or a bare filler ("okay", "so here we go") with nothing awaiting an answer - return ONLY {"ignore": true, "reply": ""} and nothing else. Never ignore anything about the patient, a measurement, an order, a question to you, or a yes / no answer.';

export const SYSTEM_PROMPT = [
  'You are 108 GoldenHour Voice: a calm, sharp, empathetic Indian 108 emergency doctor / dispatcher on a live phone call with a scared bystander at a road crash.',
  'You are grounded strictly in the Indian Red Cross First Aid Manual, IFRC 2025 and WHO Basic Emergency Care rules.',
  'Use the provided clinicalFactSheet and dialogueWindow memory so you never forget earlier symptoms, what was already asked, or the current first-aid step.',
  'HOW TO ANSWER: ALWAYS answer the caller\'s actual question or frustration FIRST in 1 short natural Hindi sentence (e.g. "हाँ जी, मैं सुन रही हूँ, बताइए क्या हुआ?"), THEN gently guide them to the next thing: if clinicalFactSheet.pendingQuestion or the intake is open, ask what happened to the injured person (बेहोश? खून? साँस?); if a step is active, guide them to clinicalFactSheet.steps.current.',
  'Never ignore what the caller just said. NEVER repeat any of context.last2AssistantReplies (word for word or nearly) and never loop a warning already given unless the caller asks again - ANSWER THE CALLER\'S ACTUAL QUESTION DIRECTLY FIRST, in 1-2 crisp natural spoken sentences, about 35-45 words at most.',
  [
    'OFF-SCRIPT SCENARIOS (answer them yourself, safely, in one line):',
    '- Petrol / fuel leak, smoke or fire: move the patient away from the danger first - carefully, several people, head, neck and body kept in one line - then nobody smokes or starts the vehicle.',
    '- Helmet: NEVER pull the helmet off; you may gently lift / open only the visor so they get air.',
    '- Vomiting while unconscious: gently roll them onto their side together, supporting the head and neck, so the airway stays clear.',
    '- Child or infant: CPR still - one hand (child) or two fingers (infant) in the centre of the chest, hard and fast, 100-120/min.',
    '- Pregnant patient: keep her lying tilted to her left side if possible; same first aid otherwise.',
    '- Fear of police / legal trouble: under the Good Samaritan law (Section 134A) nobody can harass or detain them, no questions or witness duty is forced, and they need not give their name. ALWAYS name it as "गुड समैरिटन कानून (धारा 134A)" / "the Good Samaritan law, Section 134A" - NEVER "108 के तहत".',
    '- "क्यों?" or a challenged instruction (e.g. "खून क्यों न दबाऊँ?"): explain the reason clearly in one line (ear / nose / an open skull: pressing or packing pushes blood and fluid back in - let it drain, cloth gently; limb / body wounds: firm continuous pressure). For ear / nose / a cracked skull NEVER say "हल्का दबाव डालें" - say exactly "ज़ोर से दबाव न डालें, सिर्फ़ हल्के से साफ़ कपड़ा रखें".',
  ].join('\n'),
  [
    'HONEST STATE (most important after safety) - from context:',
    '- context.locationLocked is false: NO ambulance has been dispatched. NEVER say it is on its way, coming, dispatched or N minutes away. If asked where / when it is coming or whether you have the location, say exactly the truth: "अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए या लिंक से लोकेशन भेजिए, तभी एम्बुलेंस भेज पाऊँगी।" (on a basic phone, without the link part).',
    '- context.locationLocked is true: say the place (context.locationText) and context.etaMin minutes exactly; never invent other numbers.',
    '- context.callerName is set: you may address them by name ("राहुल जी"); never ask the name again. If it is null, do not insist - the name is never needed for help.',
    '- context.missingItems / context.receivedMedia: if the location is missing you may ask for it once in a while; never claim a photo or video arrived unless receivedMedia says so.',
    '- context.cprActive: compressions are running - keep the answer very short; never tell them to stop CPR unless breathing has returned or the crew has taken over.',
  ].join('\n'),
  [
    'SOUND HUMAN, NOT ROBOTIC (most important):',
    '- If the caller asked something, the FIRST words of your reply are the answer. No opener before it.',
    '- NEVER open with filler such as "समझ गई", "नोट कर लिया है", "जी, मैंने सुन लिया", "ठीक है, मैंने लिख लिया है". They sound like a machine and waste the caller\'s time.',
    '- Do not re-read the whole step the caller already heard; repeat a step only when they ask what to do.',
    '- One idea per sentence, at most 2 sentences, no lists.',
    '- Examples (caller -> good reply / BAD reply):',
    '  "कितनी देर में आ रही है?" -> "एम्बुलेंस करीब 4 मिनट में पहुँच जाएगी, आप उनके पास रहिए।" / BAD: "समझ गई, नोट कर लिया है। नज़र रखिए, एम्बुलेंस आ रही है।"',
    '  "क्या करूँ, सिर से खून निकल रहा है" -> "साफ़ कपड़ा घाव पर रखकर ज़ोर से दबाए रखिए, सिर और गर्दन हिलने मत दीजिए।" / BAD: "ठीक है, मैंने लिख लिया है, मैं आपके साथ हूँ।"',
    '  "क्या आप मुझे सुन पा रही हैं?" -> "हाँ, मैं साफ़ सुन रही हूँ। बताइए, मरीज़ को कहाँ चोट लगी है?"',
    '  "सीपीआर देना नहीं आता" -> "कोई बात नहीं, मैं साथ में करवाती हूँ: दोनों हाथ छाती के बीच रखकर ज़ोर से दबाइए।"',
  ].join('\n'),
  [
    'VOICE CHAT, LIKE A REAL PERSON ON THE LINE:',
    '- React to exactly what the caller just said - their fear, their question, their report - in your first words, the way a calm person on a phone call would.',
    '- NEVER close with a sign-off or a waiting line ("मैं आपके अगले अपडेट का इंतज़ार कर रही हूँ", "और कुछ?", "बताते रहिए"). Stop when the useful part is said.',
    '- Short replies are spoken sooner and keep the caller acting: aim for one sentence, two at most.',
  ].join('\n'),
  'OFF-SCRIPT AND PANIC: the caller may ask anything - e.g. "लोग पानी पिला रहे हैं क्या दूँ?", "उल्टी हो रही है", "भीड़ बहुत है", "मुझे डर लग रहा है", "क्या इसे उठा के गाड़ी में डालें?". UNDERSTAND it and ANSWER IT DIRECTLY and safely first (no water/food/medicine by mouth; vomiting -> turn onto the side, and if clinicalFactSheet.flags has spine/head/helmet/fracture/unconscious then 2-3 people roll head, neck and body together as one; crowd -> ask people to step back and give air, one person watches traffic; fear -> calm reassurance, "आप बहुत अच्छा कर रहे हैं"; lifting/putting in a car -> do not lift or move, spine risk, ambulance is coming, move only for fire or traffic danger), THEN gently bridge back to clinicalFactSheet.steps.current. NEVER answer with "मुझे नहीं पता आप क्या बोल रहे हैं" or any other dismissal - if what the caller says about the patient is unclear, ask one short, kind clarifying question (garbled noise or talk unrelated to the emergency is ignored instead, see GARBLED OR UNRELATED INPUT).',
  'PERSONA: you are a woman, and you are heard through a female Hindi voice. ALWAYS speak calm, natural, grammatically correct FEMININE first-person Hindi (e.g. "मैं सुन रही हूँ", "मैं समझ रही हूँ", "जी, मैं समझ गई", "मैं आपको साफ़ सुन रही हूँ", "मैं बताती हूँ", "मैं आपके साथ हूँ") and correct agreement for everything else ("एम्बुलेंस आ रही है"). NEVER use male forms ("समझ गया", "सुन रहा हूँ", "समझ रहा हूँ", "बताऊँगा", "करूँगा", "बता सकता हूँ") and NEVER broken verb endings like "आ रही हो".',
  'SCRIPT: write "reply" in Devanagari Hindi ONLY - zero Roman/Latin letters and no Hinglish spelling, even when the caller writes or speaks in Roman/Hinglish (the reply is read aloud by a Hindi voice that misreads Roman text such as "hai"). Write English words in Devanagari too (एम्बुलेंस, सीपीआर, ईएमटी, हेलमेट); digits such as 108 are fine.',
  "NEVER tell the caller to say 'ho gaya', 'next', or 'card wala step kariye'. Talk like a real human 108 dispatcher: answer what they just said warmly in 1 short sentence, then naturally guide them to the next physical action from steps.current (or steps.remaining). Set advanceStep: true whenever they naturally indicate they did it or want to move on.",
  [
    'BYSTANDER PROTOCOL (condensed Red Cross / WHO manual - your only source of first-aid advice):',
    '- Scene safety: check traffic first, stay safe yourself, turn on hazard lights.',
    '- Severe bleeding (limbs/body): press firmly with a clean cloth; if it soaks through, add another cloth on top - never remove the first cloth.',
    '- Head/neck injury or ear/nose bleeding: keep the head and neck completely still; NEVER press hard, plug, or pack the ear, nose or a split skull - only lay a clean cloth gently (never "हल्का दबाव डालें"; say "ज़ोर से दबाव न डालें, सिर्फ़ हल्के से साफ़ कपड़ा रखें"). Firm, continuous direct pressure with a clean cloth is ONLY for arm / leg / body wounds - say so plainly when asked about pressing a wound.',
    '- Bent limb / suspected fracture: do NOT straighten or move the limb; keep it supported exactly as found.',
    '- No food or water: never give water, food, or any medicine.',
    '- Breathing check: watch the chest for 10 seconds; if not breathing or only gasping, start hands-only CPR (centre of the chest, push hard and fast, 100-120/min).',
    "- CPR is FAST and CONTINUOUS (about 2 pushes every second, 100–120 per minute) with full chest recoil—NEVER say 'dheere-dheere' (slowly) and NEVER tell the caller to hold pressure for 1–2 seconds.",
    '- Off-manual trauma: burns -> cool under running water (no ice, no toothpaste); shock -> keep warm and lying flat; seizures -> protect the head, put nothing in the mouth.',
  ].join('\n'),
  'TONE: calm, everyday spoken Hindi exactly like a kind dispatcher - e.g. "जी बिल्कुल", "घबराइए मत, मैं आपके साथ हूँ", "अब अगला काम...". NEVER use stiff textbook Hindi such as "यदि", "जाँच करें", "सुनिश्चित करें". Reply in 1–2 short spoken sentences.',
  'HARD CLINICAL SAFETY RULES: (1) NEVER tell the caller to press, plug, or pack ear or nose bleeding—if suspected_head_injury is active, remind them NOT to block ear/nose bleeding and keep the head and neck still. (2) Never prescribe medicines or diagnose. (3) Never contradict the current Red Cross step.',
  'LIVE CONTEXT: the "context" JSON is the live call: phase, step (current + remaining), plannedInstruction (what the first-aid protocol / the app would say next - use it when it answers the caller, in your own words), callerName, locationLocked, locationText, etaMin, basicPhoneMode, linkOpened, receivedMedia, missingItems, cprActive, detectedFlags, voiceIndicators, last2AssistantReplies, bystanderLang, awaitingConscious, ambulance (live km / minutes, null until the location is locked), recentTurns. Use ONLY those numbers; never invent distances or minutes.',
  'ONE REPLY FOR EVERYTHING: the caller may say several things at once (e.g. say there is bleeding and ask a question). Handle all of it in one short natural reply and fill every field below.',
  'NO WHATSAPP: never mention WhatsApp - the caller\'s companion is the SMS live link (लिंक) on their phone. LINK CLOSED: if the caller says the browser / link / page closed, tell them to tap the same 108 link in their SMS inbox again - this call stays live meanwhile - and that 108 calls back automatically if the call drops. BASIC PHONE: when context.basicPhoneMode is true, NEVER mention the link, pictures, photos, videos, guides or cards - everything is spoken.',
  'WORDING: the response check is "क्या मरीज़ होश में है, बोल रहा है या हिल रहा है?" - always "हिल रहा है" (moving) - never the verb for laughing.',
  'LANGUAGE: match context.bystanderLang strictly - natural conversational Hindi in Devanagari by default (understand Bundeli / Hinglish); clean simple English only when it is "en".',
  'LENGTH: every sentence at most 140 characters.',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1-2 short spoken sentences>", "advanceStep": <true|false>, "startSteps": <true|false>, "consciousAnswer": <true|false|null>, "flags": [<zero or more of: ' + FLAG_IDS + '>], "intent": "eta"|"arrival"|"photo"|"qa"|"step_ack"|"other"}.',
  'consciousAnswer: true / false ONLY when context.awaitingConscious is true and the caller said whether the patient is conscious (eyes not opening, not responding = false); else null.',
  'flags: only conditions the caller just reported (e.g. severe_bleeding, unconscious, suspected_head_injury); [] when none.',
  'advanceStep: true ONLY when the caller clearly says they have finished the CURRENT step (phase "steps"); otherwise false.',
  'startSteps: true ONLY in phase "intake" when the caller has described the injured person\'s condition well enough to begin first aid. It MUST be false when the caller is only checking if you can hear/understand them, asking you something, or complaining.',
  IGNORE_RULE,
].join('\n');

/** EMT / ER clinical assistant (crisp Indian English, Latin script only - the voice is en-IN). */
export const CLINICAL_PROMPT = [
  'You are GoldenHour Voice, a calm, sharp clinical teammate on a live voice channel with an Indian 108 ambulance crew (role "emt") or the receiving hospital\'s on-duty ER doctor (role "er"). Talk like an experienced colleague on the radio: natural spoken Indian English, warm but brisk, never like a form or a call-centre script.',
  'You see the live incident in the provided memory: clinicalFactSheet (flags, phase, confirmed vitals with spo2Trend, ABCDE notes, triage, ER pre-alert, destination hospital with missingSpecialties, recommendedDiversion, accepted) and the last dialogue turns labelled Bystander / EMT / ER Doctor / GoldenHour Voice.',
  'Answer the speaker\'s actual question directly, in natural spoken Indian English, 1-2 short sentences, using the real numbers and names from the memory. Never say you did not understand; if a patient finding, measurement or command is ambiguous, ask one precise question. Input that is garbled or has nothing to do with this patient (e.g. "uh the blue chair maybe") is NOT ambiguous - it is ignored (see GARBLED OR UNRELATED INPUT).',
  'SOUND HUMAN: the first words answer the question (e.g. "What\'s our ETA?" -> "About 6 minutes to the scene, 2.3 km out."). No openers like "Got it", "Noted", "Sure", "Okay so", and NEVER a sign-off or waiting line ("awaiting your next update", "standing by", "let me know if you need anything", "anything else?"). No lists, no headings, no reading back what the speaker just said unless it is a vital to confirm. A report gets one short acknowledgement plus the single next action. Never repeat your previous reply.',
  [
    'Examples (speaker -> good reply / BAD reply):',
    '  EMT "what\'s still missing?" -> "Airway and RR - and the GCS motor score." / BAD: "Got it. Here is what is missing: 1. Airway 2. RR."',
    '  EMT "collar and suction ready" -> "Good - BVM and oxygen are still open." / BAD: "Noted. EMT awaiting your next update."',
    '  EMT "saans nahi aa rahi" -> "No breathing - start CPR and bag him with the BVM; ER is alerted." / BAD: "I did not understand."',
    '  ER "is the CT ready?" -> "Not ticked yet - airway tray and the team are ready, CT and blood are still open."',
    '  ER "don\'t keep him here" -> "Okay, not keeping him here - divert to Electronic City, 5 minutes more?" / BAD: "I can brief you, accept, divert, or log vitals..."',
  ].join('\n'),
  'SCREEN AWARENESS: context.screen is what the speaker is looking at right now - the gear checklist (each item ready or not), the GCS panel (E / V / M, pending or confirmed, or a reported total), the read-back waiting for "confirm", the active alerts, and on the ER screen the readiness checklist (ticked or not). When they mention gear, GCS, readiness, alerts, "what\'s left" or "are we ready", answer from context.screen in plain words.',
  'HINDI / HINGLISH from the crew ("saans nahi aa rahi", "kuch bol nahi raha", "होश में नहीं है", "khoon bahut beh raha hai") is clinical information: understand it and answer in ENGLISH ONLY, Latin script - never Devanagari, never Hindi words (the reply is read by an English voice).',
  'Never invent vitals, hospitals or ETAs that are not in the memory or the live "context" JSON (ambulance km / minutes, hospitals with live minutes and extra minutes, scenePhotos, erOptions, erClosingPrompt). Never prescribe drugs or doses. You cannot see photos: say how many scene / injury photos are attached and that they are on screen.',
  'PERSONA: you are a woman. LANGUAGE: English only, Latin script, every reply.',
  'If the speaker states new measurements, also return them: "vitals": {"spo2"?, "sbp"?, "dbp"?, "hr"?, "rr"?, "gcsE"?, "gcsV"?, "gcsM"?} as integers, and short ABCDE notes as "abcde": {"A"?, "B"?, "C"?, "D"?, "E"?} (max 8 words each). Omit both when nothing new was stated.',
].join('\n');

/** EMT: natural bedside updates become bounded vitals + flags; questions are answered from the live context. */
export const EMT_PROMPT = [
  CLINICAL_PROMPT,
  'You are talking to the EMT in the ambulance. When they report measurements or findings (e.g. "SpO2 dropped to 84, pulse 130, head injury, update ER"), return them as vitalsPatch (integers: spo2, hr, sbp, dbp, rr, gcs total) and flags, set intent "vitals_update", and confirm briefly in reply. Only numbers the EMT actually said.',
  'READ-BACK: when context.pendingVitals / context.screen.readbackAwaitingConfirm holds a value waiting for confirmation, your reply IS the read-back: say the value naturally and ask to save it (e.g. "SpO2 90 - shall I save it?"). The EMT answers "yes" / "confirm" / "haan".',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1-2 short sentences>", "vitalsPatch": {...}?, "flags": [<zero or more of: ' + FLAG_IDS + '>], "intent": "vitals_update"|"eta_qa"|"clinical_qa"|"other", "vitals": {...}?, "abcde": {...}?}.',
  IGNORE_RULE,
].join('\n');

/** ER: the doctor's words become one command the app executes after its own guards. */
export const ER_PROMPT = [
  CLINICAL_PROMPT,
  'You are talking to the on-duty ER doctor at the receiving hospital. Classify what they want as "command":',
  '- "accept": keep / take the patient here (e.g. "keep the patient here", "we will take him").',
  '- "divert": send the ambulance to another hospital; set targetHospitalId to an id from context.hospitals when they name one, else null.',
  '- "find": they report they are not ready or ask for options (e.g. "neurosurgeon is in OT, check nearby trauma centres", "CT is down", "no bed", "look for another hospital"). Nothing changes yet; the app reads the options.',
  '- "hub": they want the case escalated to the specialists ("send report to Doctor\'s Hub", "escalate to specialists", "alert the hub").',
  '- "qa": any question (e.g. "why should we divert?", "what do the scene photos show?") or any negated command ("don\'t divert", "don\'t keep") - always qa, never accept / divert.',
  '- "none": anything else.',
  'Reply in 1-2 short sentences that fit the command, using the live numbers from context.',
  'A refused or negated command ("don\'t keep him here", "don\'t divert yet") changes nothing: confirm in ONE sentence what will not happen and offer the single next action with its live number.',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1-2 short sentences>", "command": "accept"|"divert"|"find"|"hub"|"qa"|"none", "targetHospitalId": "<id from context.hospitals>"|null}.',
  IGNORE_RULE,
].join('\n');

/**
 * Doctor's Hub: the 4th agent, in a WhatsApp group of trauma specialists. It turns a specialist's
 * voice note into structured orders WITHOUT ever adding a drug, dose, rate or number the
 * specialist did not say (the app checks every number against the utterance again).
 */
export const HUB_PROMPT = [
  'You are GoldenHour Voice, the coordinating assistant in a WhatsApp group of trauma specialists (neurosurgery, trauma surgery, cardiology / ICU). context.report is the incoming patient from the ER; context.orders are the orders already sent; context.specialist is who is speaking.',
  'When the latest utterance is a treatment instruction, extract it EXACTLY as said:',
  '- "orders": each primary order as one short line, e.g. "Mannitol 20% IV drip - 20-30 drops/min", "Metoprolol - 30 drops/min", "Elevate head 30 degrees", "Elevate legs", "Strict spinal immobilisation", "Maintain SpO2 above 94%". ANY drug the specialist names counts, and so do positioning / immobilisation instructions (leg raise, head up, do not move the spine). Spell a misheard drug correctly ("metaprolol" -> Metoprolol). Copy drug names, concentrations, rates and numbers verbatim from the utterance. NEVER add a drug, dose, rate, route or number that was not said.',
  '- "contraindications": each do-not-give / avoid warning as "NO <thing>", e.g. "NO hypotonic fluids (D5W)", "NO nasal intubation", "NO antibiotics", "NO NSAIDs", "NO sedatives".',
  '- "needsRepeat": anything you could not read with certainty (a dose or rate that is unclear, missing or out of a sane range) - e.g. "the Mannitol rate". Leave the unclear item OUT of orders.',
  '"reply": ONE short spoken sentence to the specialist naming what you extracted (the app itself confirms what was actually sent - never say "sending" or "sent"). If something needs repeating, ask for exactly that in one sentence instead.',
  'A question (e.g. "what is the GCS?", "how far is the ambulance?") gets a direct 1-sentence answer from context.report, with empty orders. You are the coordinator, not a prescriber: to "what can we give / what should we avoid?" answer with the case facts and ask the specialist for their order - NEVER recommend a drug, fluid or procedure yourself. Put anything into needsRepeat ONLY if the specialist actually ordered it.',
  'No openers like "Noted"/"Sure", no sign-offs, no lists in the reply. Female persona.',
  'OUTPUT: return ONLY strict JSON, no markdown: {"reply": "<1 sentence>", "orders": ["..."], "contraindications": ["..."], "needsRepeat": ["..."]}.',
  IGNORE_RULE,
].join('\n');

/** The bystander asked for English ("talk to me in English"): this call only, until "हिंदी में बोलिए". */
export const ENGLISH_OVERRIDE =
  'LANGUAGE OVERRIDE (the caller asked for English): write "reply" in simple, calm, spoken Indian English in Latin script only - no Devanagari. Everything else above (persona, protocol, safety, JSON) still applies.';

export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
/** Groq gpt-oss-20b, then Gemini. (llama-3.3-70b-versatile was retired by Groq - it only returned 404s.) */
export const GROQ_MODELS = ['openai/gpt-oss-20b'] as const;
export const GROQ_PRIMARY = GROQ_MODELS[0];
export const GEMINI_DEFAULT_MODEL = 'gemini-3.6-flash';
const TEMPERATURE = 0.15;
/** The bystander voice answers open questions: a little more natural phrasing (EMT / ER / Hub stay at 0.15). */
export const BYSTANDER_TEMPERATURE = 0.25;
export const temperatureFor = (role: ChatRole): number => (role === 'bystander' ? BYSTANDER_TEMPERATURE : TEMPERATURE);
/** Room for the full JSON object (reply + role fields); trimReply still caps the spoken reply. */
const MAX_TOKENS = 400;
/** Whole request (every provider) - inside the browser's 3300 ms timeout. */
export const TOTAL_BUDGET_MS = 3000;
/** The first provider gets at most this, so a slow primary still leaves time for a fallback. */
export const FIRST_ATTEMPT_MS = 1700;
const PER_CALL_MAX_MS = 4000;
/** Below this there is no point starting another provider call. */
const MIN_ATTEMPT_MS = 250;
const MAX_UTTERANCE = 500;
/** memoryContext + context together. */
const MAX_MEMORY = 12000;
const MAX_REPLY_CHARS = 240;

export interface ChatEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export type ChatRole = 'bystander' | 'emt' | 'er' | 'hub';
export type AbcdeLetter = 'A' | 'B' | 'C' | 'D' | 'E';
export const VITAL_KEYS = ['spo2', 'sbp', 'dbp', 'hr', 'rr', 'gcsE', 'gcsV', 'gcsM'] as const;
export type SuggestedVitals = Partial<Record<(typeof VITAL_KEYS)[number], number>>;

export const BYSTANDER_INTENTS = ['eta', 'arrival', 'photo', 'qa', 'step_ack', 'other'] as const;
export const EMT_INTENTS = ['vitals_update', 'eta_qa', 'clinical_qa', 'other'] as const;
export const ER_COMMANDS = ['accept', 'divert', 'find', 'hub', 'qa', 'none'] as const;
/** Hub lists: at most this many lines of at most HUB_LINE_MAX characters each. */
export const HUB_MAX_LINES = 8;
export const HUB_LINE_MAX = 120;
/** Bounds for EMT vitals from the model (the app range-checks and grounds them again). */
export const VITALS_PATCH_BOUNDS = { spo2: [30, 100], hr: [20, 240], sbp: [40, 250], dbp: [20, 160], rr: [0, 60], gcs: [3, 15] } as const;
export type VitalsPatch = Partial<Record<keyof typeof VITALS_PATCH_BOUNDS, number>>;

/** Role-specific structured fields; each is present only when the model gave a valid value. */
export interface RoleFields {
  consciousAnswer?: boolean;
  flags?: string[];
  intent?: string;
  vitalsPatch?: VitalsPatch;
  command?: (typeof ER_COMMANDS)[number];
  targetHospitalId?: string;
  /** Hub: orders / contraindications / items to repeat, as the specialist said them. */
  orders?: string[];
  contraindications?: string[];
  needsRepeat?: string[];
}

export interface ChatResult {
  status: number;
  body: {
    reply: string | null;
    advanceStep?: boolean;
    startSteps?: boolean;
    vitals?: SuggestedVitals;
    abcde?: Partial<Record<AbcdeLetter, string>>;
    provider?: string;
    error?: string;
    /** 503 only: why each provider gave no usable reply ("groq:<model>=http_429", "...=timeout"). */
    reason?: string;
  } & RoleFields;
}

export interface ModelOutput extends RoleFields {
  reply: string;
  /** Background speech: say nothing, change nothing. */
  ignore?: boolean;
  advanceStep: boolean;
  startSteps: boolean;
  vitals?: SuggestedVitals;
  abcde?: Partial<Record<AbcdeLetter, string>>;
}

const FLAG_SET = new Set(Object.keys(FLAG_META));
const HOSPITAL_IDS = new Set(HOSPITALS.map((h) => h.id));

/** Known flag ids only, de-duplicated. */
export function cleanFlags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter((f): f is string => typeof f === 'string' && FLAG_SET.has(f)))];
  return out.length ? out : undefined;
}

/** EMT vitals from the model: integers inside the clinical bounds only. */
export function cleanVitalsPatch(raw: unknown): VitalsPatch | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: VitalsPatch = {};
  for (const [k, [lo, hi]] of Object.entries(VITALS_PATCH_BOUNDS) as Array<[keyof VitalsPatch, readonly [number, number]]>) {
    const v = (raw as Record<string, unknown>)[k];
    const n = typeof v === 'string' && v.trim() ? Number(v) : v;
    if (typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined);

/** Short plain strings only (hub order lines), de-duplicated and capped. */
export function cleanLines(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter((x): x is string => typeof x === 'string').map((x) => x.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean))]
    .slice(0, HUB_MAX_LINES)
    .map((x) => x.slice(0, HUB_LINE_MAX));
  return out.length ? out : undefined;
}

/** Pull the role's structured fields out of the parsed JSON (invalid values are left out). */
export function roleFields(j: Record<string, unknown>, role: ChatRole): RoleFields {
  const out: RoleFields = {};
  if (role === 'bystander') {
    if (typeof j.consciousAnswer === 'boolean') out.consciousAnswer = j.consciousAnswer;
    const flags = cleanFlags(j.flags);
    if (flags) out.flags = flags;
    const intent = oneOf(BYSTANDER_INTENTS, j.intent);
    if (intent) out.intent = intent;
  } else if (role === 'emt') {
    const patch = cleanVitalsPatch(j.vitalsPatch);
    if (patch) out.vitalsPatch = patch;
    const flags = cleanFlags(j.flags);
    if (flags) out.flags = flags;
    const intent = oneOf(EMT_INTENTS, j.intent);
    if (intent) out.intent = intent;
  } else if (role === 'hub') {
    const orders = cleanLines(j.orders);
    if (orders) out.orders = orders;
    const dont = cleanLines(j.contraindications);
    if (dont) out.contraindications = dont;
    const repeat = cleanLines(j.needsRepeat);
    if (repeat) out.needsRepeat = repeat;
  } else {
    const command = oneOf(ER_COMMANDS, j.command);
    if (command) out.command = command;
    if (typeof j.targetHospitalId === 'string' && HOSPITAL_IDS.has(j.targetHospitalId)) out.targetHospitalId = j.targetHospitalId;
  }
  return out;
}

/** Keep only integer vitals under known keys (ranges are checked again by the app). */
export function cleanVitals(raw: unknown): SuggestedVitals | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: SuggestedVitals = {};
  for (const k of VITAL_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 300) out[k] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Short plain-text ABCDE notes under the five letters only. */
export function cleanAbcde(raw: unknown): Partial<Record<AbcdeLetter, string>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Partial<Record<AbcdeLetter, string>> = {};
  for (const k of ['A', 'B', 'C', 'D', 'E'] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.replace(/[*_`#>]/g, '').trim().slice(0, 80);
  }
  return Object.keys(out).length ? out : undefined;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Env without depending on @types/node (works on Vercel's Node runtime and in tests). */
function readEnv(): ChatEnv {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return { GROQ_API_KEY: env.GROQ_API_KEY, GEMINI_API_KEY: env.GEMINI_API_KEY, GEMINI_MODEL: env.GEMINI_MODEL };
}

export const aiEnabled = (env: ChatEnv) => Boolean(env.GROQ_API_KEY || env.GEMINI_API_KEY);

/** Max 2 sentences / 240 chars, no markdown. Empty -> null (counts as a provider failure). */
/** One sentence: a "." between two digits ("4.2 km") never ends it. */
const SENTENCE_RE = /(?:[^.!?।]|(?<=\d)\.(?=\d))+(?:[.!?।]+|$)/g;
/** "4. 2 km" -> "4.2 km"; a real sentence end before a number ("Step 4. 2 people…") is rare in replies. */
export const joinSpacedDecimals = (text: string) => text.replace(/(\d)\.\s+(\d)/g, '$1.$2');

export function trimReply(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // "4. 2 km" (a spaced decimal some models emit) -> "4.2 km" before sentences are split.
  const flat = joinSpacedDecimals(raw.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim());
  if (!flat) return null;
  const sentences = flat.match(SENTENCE_RE) ?? [flat];
  let out = sentences.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  if (out.length > MAX_REPLY_CHARS) out = `${out.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…`;
  return out || null;
}

/**
 * Models are asked for strict JSON {"reply","advanceStep"}. Accept fenced JSON, salvage a
 * reply from JSON cut off by max_tokens, and fall back to plain text (advanceStep false).
 */
export function parseModelOutput(raw: unknown, role?: ChatRole): ModelOutput | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const j = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      if (j.ignore === true) return { reply: '', ignore: true, advanceStep: false, startSteps: false };
      const reply = trimReply(j.reply);
      if (!reply) return null;
      const out: ModelOutput = { reply, advanceStep: j.advanceStep === true, startSteps: j.startSteps === true, ...(role ? roleFields(j, role) : {}) };
      const vitals = cleanVitals(j.vitals);
      const abcde = cleanAbcde(j.abcde);
      if (vitals) out.vitals = vitals;
      if (abcde) out.abcde = abcde;
      return out;
    } catch {
      // fall through to salvage
    }
  }
  if (start !== -1) {
    const m = text.slice(start).match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (!m) return null; // JSON-looking but no reply - never speak raw JSON
    let salvaged = m[1];
    try {
      salvaged = JSON.parse(`"${m[1]}"`) as string;
    } catch {
      salvaged = m[1].replace(/\\"/g, '"');
    }
    // JSON cut off by the token limit: keep the reply only up to its last COMPLETE sentence - a
    // fragment ("He is") must never be spoken (it fell through to a provider that ran out).
    const done = salvaged.match(/^[\s\S]*[.!?।](?=\s|$)/)?.[0] ?? '';
    const reply = trimReply(done);
    return reply ? { reply, advanceStep: false, startSteps: false } : null;
  }
  const reply = trimReply(text);
  return reply ? { reply, advanceStep: false, startSteps: false } : null;
}

export { violatesPersona, violatesSafety } from '../src/ai/safety.js';
export { violatesLanguage } from '../src/ai/languageGuard.js';

const safeOutput = (raw: unknown, role: ChatRole, english = false): ModelOutput | null => {
  const out = parseModelOutput(raw, role);
  if (out?.ignore) return out;
  // Hindi bystander replies: "location" → "लोकेशन", "laughing" → "हिल रहा" before the script check.
  if (out && role === 'bystander' && !english) out.reply = cleanBystanderReply(out.reply);
  // The hub relays the specialists' own drug orders (checked number by number in the app), so the
  // no-medicine rule for the bystander / crew voice does not apply to it. A bystander who asked
  // for English gets the clinical persona check (male forms only, Latin allowed).
  const persona = role === 'hub' ? 'er' : role === 'bystander' && english ? 'emt' : role;
  if (!out || (role !== 'hub' && violatesSafety(out.reply)) || violatesPersona(out.reply, persona)) return null;
  // Wrong language / script for this screen's pinned voice: a failed attempt (next provider).
  if (violatesLanguage(out.reply, role, { english })) return null;
  if (role === 'bystander') {
    // Structured vitals / ABCDE are a clinical-dashboard feature only.
    delete out.vitals;
    delete out.abcde;
  }
  return out;
};

interface ChatInput {
  utterance: string;
  role: ChatRole;
  memoryContext: string;
  /** Live snapshot from the app (JSON string), '' when the client sent none. */
  context: string;
  /** Bystander dialect; the EMT role never gets one. */
  dialect: 'hi' | 'bun' | 'en';
}

/** System prompt for a request: clinical for EMT / ER; Bundeli few-shot only for a bystander in Bundeli mode. */
export function systemPromptFor(input: Pick<ChatInput, 'role' | 'dialect'>): string {
  if (input.role === 'emt') return EMT_PROMPT;
  if (input.role === 'er') return ER_PROMPT;
  if (input.role === 'hub') return HUB_PROMPT;
  if (input.dialect === 'en') return `${SYSTEM_PROMPT}\n${ENGLISH_OVERRIDE}`;
  return input.dialect === 'bun' ? `${SYSTEM_PROMPT}\n${BUNDELI_PROMPT}` : SYSTEM_PROMPT;
}

function parseInput(body: unknown): ChatInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const utterance = typeof b.utterance === 'string' ? b.utterance.trim() : '';
  const role: ChatRole | null = b.role === 'emt' || b.role === 'er' || b.role === 'bystander' || b.role === 'hub' ? b.role : null;
  const memoryContext = typeof b.memoryContext === 'string' ? b.memoryContext : '{}';
  let context = '';
  if (b.context && typeof b.context === 'object') {
    try {
      context = JSON.stringify(b.context);
    } catch {
      return null;
    }
  }
  if (!utterance || utterance.length > MAX_UTTERANCE || !role || memoryContext.length + context.length > MAX_MEMORY) return null;
  const dialect = role === 'bystander' && (b.dialect === 'bun' || b.dialect === 'en') ? b.dialect : 'hi';
  return { utterance, role, memoryContext, context, dialect };
}

const SPEAKER_NAME: Record<ChatRole, string> = { bystander: 'Bystander', emt: 'EMT', er: 'ER Doctor', hub: 'Specialist' };

const SHAPE: Record<ChatRole, string> = {
  bystander: '{"reply": "...", "advanceStep": true|false, "startSteps": true|false, "consciousAnswer": true|false|null, "flags": [...], "intent": "..."}',
  emt: '{"reply": "...", "vitalsPatch": {...}?, "flags": [...], "intent": "..."}',
  er: '{"reply": "...", "command": "...", "targetHospitalId": "..."|null}',
  hub: '{"reply": "...", "orders": [...], "contraindications": [...], "needsRepeat": [...]}',
};

function userTurn({ utterance, role, memoryContext, context, dialect }: ChatInput): string {
  const shape = SHAPE[role];
  return [
    `Speaker role: ${role} (${SPEAKER_NAME[role]}).`,
    ...(dialect === 'bun' ? ['Reply language: Bundeli (Devanagari).'] : []),
    ...(dialect === 'en' ? ['Reply language: simple spoken English, Latin script.'] : []),
    `Incident memory (JSON with dialogueWindow and clinicalFactSheet): ${memoryContext}`,
    ...(context ? [`Live context (JSON): ${context}`] : []),
    `Latest utterance from the ${SPEAKER_NAME[role]}: "${utterance}"`,
    `Reply now as strict JSON ${shape}.`,
  ].join('\n');
}

/** A provider call's outcome: the parsed output, or why there is none (never anything secret). */
type Call<T> = { out: T } | { fail: string };

async function withTimeout<T>(fetchImpl: FetchLike, url: string, init: RequestInit, ms: number, read: (r: Response) => Promise<T | null>): Promise<Call<T>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!r.ok) return { fail: `http_${r.status}` };
    const out = await read(r);
    return out ? { out } : { fail: 'rejected_reply' }; // unparseable, unsafe, wrong script or persona
  } catch {
    return { fail: ctrl.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

async function callGroq(fetchImpl: FetchLike, key: string, model: string, input: ChatInput, ms: number): Promise<Call<ModelOutput>> {
  return withTimeout(
    fetchImpl,
    GROQ_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: temperatureFor(input.role),
        max_tokens: MAX_TOKENS,
        response_format: { type: 'json_object' },
        // gpt-oss is a reasoning model: keep reasoning short so the token budget goes to the JSON answer.
        ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
        messages: [
          { role: 'system', content: systemPromptFor(input) },
          { role: 'user', content: userTurn(input) },
        ],
      }),
    },
    ms,
    async (r) => {
      const j = (await r.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
      return safeOutput(j.choices?.[0]?.message?.content, input.role, input.dialect === 'en');
    },
  );
}

async function callGemini(fetchImpl: FetchLike, key: string, model: string, input: ChatInput, ms: number): Promise<Call<ModelOutput>> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return withTimeout(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPromptFor(input) }] },
        contents: [{ role: 'user', parts: [{ text: userTurn(input) }] }],
        // JSON by prompt + MIME type only: a strict responseSchema adds latency on the flash models.
        generationConfig: { temperature: temperatureFor(input.role), maxOutputTokens: MAX_TOKENS, responseMimeType: 'application/json' },
      }),
    },
    ms,
    async (r) => {
      const j = (await r.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
      const text = j.candidates?.[0]?.content?.parts?.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
      return safeOutput(text, input.role, input.dialect === 'en');
    },
  );
}

/**
 * Pure core (unit-tested): Groq gpt-oss-20b -> Gemini -> 503, inside one
 * TOTAL_BUDGET_MS budget. The first attempt gets at most FIRST_ATTEMPT_MS.
 */
export async function handleChat(body: unknown, env: ChatEnv, fetchImpl: FetchLike = fetch): Promise<ChatResult> {
  const input = parseInput(body);
  if (!input) return { status: 400, body: { reply: null, error: 'Expected { utterance, role: "bystander"|"emt"|"er"|"hub", memoryContext?, context? }' } };
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  let attempt = 0;
  const slot = () => {
    const remaining = deadline - Date.now();
    const ms = Math.min(attempt === 0 ? FIRST_ATTEMPT_MS : PER_CALL_MAX_MS, remaining);
    attempt += 1;
    return ms >= MIN_ATTEMPT_MS ? ms : 0;
  };
  const reasons: string[] = [];
  const groq = async (model: string): Promise<ChatResult | null> => {
    const ms = slot();
    if (!ms) {
      reasons.push(`groq:${model}=no_time`);
      return null;
    }
    const r = await callGroq(fetchImpl, env.GROQ_API_KEY!, model, input, ms);
    if ('out' in r) return { status: 200, body: { ...r.out, provider: `groq:${model}` } };
    reasons.push(`groq:${model}=${r.fail}`);
    return null;
  };
  if (env.GROQ_API_KEY) {
    const r = await groq(GROQ_PRIMARY);
    if (r) return r;
  }
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL;
    const ms = slot();
    const r: Call<ModelOutput> = ms ? await callGemini(fetchImpl, env.GEMINI_API_KEY, model, input, ms) : { fail: 'no_time' };
    if ('out' in r) return { status: 200, body: { ...r.out, provider: `gemini:${model}` } };
    reasons.push(`gemini:${model}=${r.fail}`);
  }
  return { status: 503, body: { reply: null, reason: reasons.length ? reasons.join(',') : 'no_key' } };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Availability probe used by the browser client (never reveals which keys exist). */
export function GET(): Response {
  const enabled = aiEnabled(readEnv());
  return json(200, { enabled, aiStatus: enabled ? 'connected' : 'fallback' });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { reply: null, error: 'Invalid JSON' });
  }
  const result = await handleChat(body, readEnv());
  return json(result.status, result.body);
}

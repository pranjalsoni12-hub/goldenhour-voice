# GoldenHour Voice

**108 Road-Accident Voice Helper · Live Ambulance & ER Sync.**
A bystander on a live call talks to **GoldenHour Voice** in Hindi, Hinglish or Bundeli (Bundelkhandi). A calm, female Hindi voice coaches them through simple Red Cross first-aid steps, one at a time (see [Guideline sources](#guideline-sources)), on a real 108 call screen with a numeric keypad. A smartphone caller can open the **SMS live link** - the 108 Live Browser Companion in the same phone - to share location, photos and video, see live captions and an interactive CPR module; a basic phone stays on the keypad call with audio-only CPR. The call starts with the caller's name and the place, and the ambulance is dispatched only once the place is locked. Everything syncs live across four screens (four agents on one shared case state) in separate tabs: the **108 Bystander Call**, the **EMT Dashboard**, the hospital's **ER Trauma Bay**, and the **Doctor's Hub** - a WhatsApp group of trauma specialists whose orders reach the ambulance and the ER.

> Runs **100% in the browser**. No backend, no API keys, no `.env` required, and the Docker image never needs one.
> It never diagnoses. It only gives IFRC / WHO BEC bystander steps, and every calculation (flags, vitals, GCS, triage, ER pre-alert) is plain deterministic code, not an LLM.
> An **optional** Groq / Gemini layer can phrase replies to off-script speech when deployed on Vercel with a key. Without it, the app behaves exactly the same, with scripted replies. See [Optional AI conversation layer](#optional-ai-conversation-layer-vercel).
> Every other external service is optional too and degrades gracefully when its env vars are unset: Twilio Voice / WhatsApp, Sarvam and ElevenLabs voices, and Sarvam / Groq / Wispr Flow speech-to-text. See [Configuration](#configuration).

---

## Run it: one command

```bash
docker compose up --build
```

Open **http://localhost:3000**. That's it.

<details>
<summary>Without Docker</summary>

```bash
npm install
npm run dev        # http://localhost:3000 (hot reload)
# or
npm run build && npm run preview   # production bundle on http://localhost:3000
npm test           # 535 unit + flow tests: rules, memory, AI + safety/persona backstops, audio teardown + handoff,
                   # road-noise layers, one-stream TTS, off-script answers, hands-free EMT / ER, transcript labels,
                   # companion feed + Twilio, guides, Bundeli, referral, STT adapters, api/*, sync, PDF
npm run check:voice   # local voice self-check (see below); never part of CI or Docker
npm run check:api     # loads every api/*.ts as a Node ES module, exactly as Vercel runs it
npm run evals         # zero-key 119-case evaluation dashboard (-- --failed, -- --case <id>, -- --json)
```
Requires Node 18+. `npm run dev` / `npm run build` first copy the Silero VAD model and its WASM runtime into `public/vad/` (`scripts/copy-vad-assets.mjs`), so they are always served locally.
</details>

The Docker image is a multi-stage build. `node:22-alpine` builds the Vite bundle, then `nginx:1.27-alpine` serves it on port 3000 with SPA fallback and gzip. The build uses `npm install` rather than `npm ci`, so lockfile differences between npm versions can't break it.

---

## Try it in 60 seconds (no mic needed): Demo Mode

Click **Demo ▾** in the top bar:

| Scenario | What happens |
|---|---|
| **1. Bleeding Biker** | Starts an emergency with a fallback GPS pin, then feeds the Bundelkhandi line *"biker behosh hai, helmet pehna hai, kaan se khoon aa raha hai, mora ke lohu beh rao"*. It detects `unconscious`, `helmet_on`, `suspected_head_injury` and `severe_bleeding`, and the **ER pre-alert fires automatically**. It then sends a photo, steps through first aid with "ho gaya", and confirms breathing. Then it switches to the EMT view, taps **Arrived**, and speaks the handoff *"Collar on, SpO2 nabbe, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain"* followed by **confirm**. Result: **GCS 8/15, Triage RED**. |
| **2. CPR Mode** | *"Saans nahi chal rahi, CPR nahi aata"* sets `not_breathing`. The pinned card grows to half the screen, a 110 BPM WebAudio metronome starts, and the bot counts "ek, do, teen…" in a loop. Tap **Saans aa gayi** to stop: *"Not breathing"* becomes *"Breathing back after CPR"* on every screen (triage stays RED, the ER keeps the defibrillator on its readiness list). A misheard *"प्यार देना नहीं आता"* (CPR) during CPR gets the hands-on teaching line between counts. |
| **3. Noisy Highway** | A silence plus low-confidence speech (0.34) triggers the noise fallback: *"Shor zyada hai… sirf haan ya na boliye"*. Huge **HAAN / NA** buttons appear in the bot bubble and on the pinned card. |

Also in the menu:
- **Simulate blurry photo:** the next photo shows *"Photo saaf nahi"* and guidance continues by voice.
- **Simulate offline:** the sync dot turns amber **"Queued"** and updates are saved to `localStorage`. Turn it off and they sync automatically. Turning your Wi-Fi off does the same, because the app also watches `navigator.onLine`.
- **Road Noise Test:** forces High-Noise Mode - three big one-tap answers appear on the bystander screen (also the 🔊 button in the chat header).
- **Send sample crash photo** and **Reset Demo (all tabs)**: the case resets everywhere and this tab returns to the Bystander phone with the **108 GoldenHour Voice call-back ringing**. **Answer** starts the live call (same as *Start Live Voice & Share GPS*); **Decline** shows the normal start screen.
- **Diagnostics** at the top of the menu: the AI and voice pills, the per-line voice tally, the last fallback reasons and the **Eval Inspector** switch. The header itself stays clinical: the four screens, Live sync, **Mute audio** and Demo. Diagnostics also show the speech-to-text engine (**STT: Sarvam + Silero VAD** or **STT: Browser (RMS meter)**), the VAD state and the Sarvam STT request counters (sent / ok / dropped in playback), plus a **Use my live GPS** switch (off: the scene is pinned to the demo corridor).

Also try:
- **📞 Start Live Call** (EMT or ER screen): with no Twilio keys, the dispatch alert appears on the EMT / ER screen as a slim, non-blocking **Dispatch alert received · ▶ Play** banner (never a modal over the dashboard) that reads the alert aloud. It also appears automatically on the first critical trigger (not breathing, severe bleeding, ER pre-alert).
- **हिंदी / बुंदेली** toggle in the bystander chat header: the whole bystander flow switches to Bundeli.
- **ER Trauma Bay → On-duty doctor:** run *Bleeding Biker*, see the **Capability gap** (head injury, no Neurosurgery at Hosur Road) and tap **Refer to Electronic City Trauma Centre**.
- Say or tap **"एम्बुलेंस आ गई"** to complete the handoff: one closing line, then the bystander side goes quiet for good.

**One-click links:** `http://localhost:3000/?demo=bleeding_biker` (also `cpr_mode` and `noisy_highway`) starts a scenario on load. `?view=emt` opens the EMT dashboard, `?view=er` opens the ER Trauma Bay, and `?view=track` opens the live 108 tracker. With both, e.g. `?demo=bleeding_biker&view=er`, the demo runs while that tab stays on the chosen screen. Browsers may keep demo speech silent until you've clicked the page once. The visuals and logic still run.

**Best demo setup:** open three tabs: **108 Bystander Call**, **EMT Dashboard** and **ER Trauma Bay** (`?view=er`). Run a demo in the first one and watch the other two fill in. The dashboard fills in live through `BroadcastChannel('goldenhour-sync')`. A tab opened *after* the emergency started also catches up straight away: it loads the last case from `localStorage`, then sends a `REQUEST_SYNC` ping that live tabs answer with a full snapshot.

---

## Testing with your real voice (Chrome)

1. Use **desktop Chrome or Edge**. The Web Speech API isn't available in Firefox, and Safari support is partial.
2. Open `http://localhost:3000`. The microphone and location APIs need a secure context, and `localhost` counts as one. On another device, serve the app over HTTPS.
3. On the 108 dialer, tap the green **call** key (*Start Live Voice · Call 108*) and allow the **microphone**. Say your name and the place (*"सिल्क बोर्ड के पास"*), or open the SMS link and tap **Share Location** (with *Use my live GPS* off it shares the demo accident site on Hosur Road, Electronic City, Stop 1 of the simulated 108 route).
4. **Bystander mic is `hi-IN`.** Try:
   - *"Biker behosh hai, helmet pehna hai, khoon beh raha hai"* → flags plus step-by-step guidance
   - *"Ho gaya"* / *"kar di(ya)"* / *"aage bataiye"* / *"ab aage"* / *"agla"* / *"next"* (and Devanagari: हो गया, कर दी, आगे बताइए, अब आगे, अगला) → next step (or tap the pinned card). These are checked **before** any other step intent, so *"kar di, ab aage bataiye"* moves on instead of re-reading the card. They match on whole words, so *"kar dijiye"* doesn't count. **There is no auto-advance timer**, so the bot never jumps ahead while you are busy or still talking.
   - *"Haan, saans chal rahi hai"* → monitoring, with a reassurance line every 60 s
   - *"Saans nahi chal rahi"* or *"CPR nahi aata"* → CPR coach
   - *"Kaan se khoon aa raha hai"* / *"sar fat gaya"* → head-injury step: don't plug the ear/nose, keep the head and neck still
   - *"Hello? Sunai de raha hai?"* / *"aawaz aa rahi?"* / *"samajh aa raha?"* / *"sun pa rahe ho?"* → *"Haan, main aapko bilkul saaf sun rahi hoon. Bataiye mareez ki kya haalat hai?"*
   - *"Photo bheju?"* / *"फोटो भेजूं?"* → *"Haan, neeche camera icon dabakar photo bhej dijiye…"*
   - *"Ab kya karu?"* / *"bataiye"* → reads out the pinned card's current Hindi instruction again
   - Off-script questions: *"photo dekh ke batao"* → photo answer (no diagnosis); *"naak ke paas kaise dekhu?"* → how to check breathing; *"pata nahi"* → how to check (never read as "no"); anything else → a short acknowledgement that points back to the pinned card, never the same bubble twice in a row
   - *"Ambulance aa gayi"* / *"एम्बुलेंस आ गई"* / *"doctor aa gaye"* / *"handoff done"* → terminal handoff (even over road noise); *"ambulance aa rahi hai"* (on its way) does not count
   - Bundeli works too: *"साँस नइयाँ चल रई"*, *"खून बह रओ"*, *"कर दओ"*, *"हओ / नइयाँ"*
   - Chrome may return Devanagari (खून बह रहा है). Both scripts are matched.
5. **EMT mic is `en-IN`** (EMT Dashboard → mic button). Say the handoff in English or Hinglish, listen for the read-back (*"SpO2 90, BP 95 by 60, confirm?"*), then say **"confirm"** or **"haan"**.
   - *Heartbeat / heart rate / dil ki dhadkan 90* → HR.
   - GCS can be spoken naturally: *eyes open to pain / dard par aankh* (E2), *aankh nahi khul rahi* (E1), *karah raha* (V2), *bol nahi raha* (V1), *haath hila raha* (M6), *haath nahi chal raha* (M1), or shorthand *E2 V2 M4*.
   - After saving, the bot says what WHO ABCDE still needs, e.g. *"Saved. Still need: Airway, RR, and GCS."*
   - Spoken output reads *100–120* as "100 to 120" (never "minus") and spells out S P O 2, B P and G C S, using an Indian voice at rate 1.0 (en-IN first, then a hi-IN voice; never en-US while an Indian voice exists). You can also type into the test box under the mic. If nothing parses, an inline helper shows an example phrase to try.
6. **No self-echo:** on every screen the mic pauses while the assistant speaks and resumes 400 ms after playback ends (speaker reverb). A result that still arrives within 3 s and mostly repeats a line just spoken is dropped, unless it carries a yes / no, a command or an action the line did not ("एम्बुलेंस आ गई" after "एम्बुलेंस आ रही है"). To cut in, tap: **रोकें** on the bystander bar, or the speaking pill on EMT / ER. During CPR the mic listens in the 2 s gap after each count (the metronome keeps the beat).
7. For Hindi spoken output, install or enable a Hindi (India) voice. Chrome ships "Google हिन्दी". Without one, the app reads the romanised text with an English (India) voice.
8. **Switching screens is silent:** opening the EMT or ER view in the same tab stops all bystander audio (speech, cloud clip, CPR count, metronome) and the bystander mic at once; coming back restores the mic and resumes CPR coaching.

---

## What's inside

### Bystander (Tab 1): one phone - the 108 keypad call, the SMS live link, the Browser Companion
- **One phone screen**, never two. **State A - the 108 voice call on a numeric keypad** (`1–9 * 0 #`): *108 Emergency*, the call timer (frozen at handoff or End), a live waveform, *Listening / Speaking / Processing*, one live caption line and the location badge. Every caller starts here and a **basic / keypad phone never leaves it**: no chat bubbles and no visual CPR - during CPR only the compact **"110 BPM Audio CPR Count Active"** bar, because the coaching is the agent's own voice counting *एक, दो, तीन, चार…* on the beat. **Key 1 = CPR** (DTMF) when road noise drowns the voice. **End** stops the caller's call while the case stays live on the EMT, ER and Hub (*Call Ended · Case Live*), with **Reconnect Call** for an accidental tap.
- **SMS live link:** as the call connects, a dismissible SMS banner - *SMS · 108 Emergency: Open live link — 108.gov.in/live/108-case* - with **Open Link** (never on a basic phone). There is **no WhatsApp anywhere** on Tab 1: no question, no pills, no side box.
- **State B - the 108 Live Browser Companion**, in the same phone, only after the link is opened: a pinned emerald **108 Call Active · Hands-Free** bar with **← Keypad Call** (the voice call is never dropped, muted or paused); the **interactive CPR module** strictly while CPR runs (110 BPM pulse ring on the same beat clock as the count, *छाती के बीच — ज़ोर से, तेज़ · 100–120/min*, **साँस आ गई (Stop)**, **Pause / Resume**) - cleared on breathing back, handoff, Start, Reset or a switch to basic phone; live captions as a chat (Devanagari, exactly what was said); **Share Location**, **Send Photo**, **Send Video** (camera / upload, plus a 1-tap sample photo and demo clip) synced at once to the EMT, ER and Hub; the **ambulance ETA tracker only after the location is locked**; three 1-tap chips (*साँस नहीं आ रही · CPR*, *बहुत खून बह रहा है*, *एम्बुलेंस आ गई*); and a *Browser Voice Backup Active* badge whenever the browser recogniser is carrying the call.
- **Basic phone at once:** *"कीपैड फ़ोन है"*, *"स्मार्टफोन नहीं है"*, *"लिंक नहीं खुल रहा"* or **Force Basic Phone** closes the companion and returns to the keypad immediately.
- **Live Voice status pill** in the top bar on all four tabs (fixed width, so the header never jumps): *Listening* · *Speaking* · *Processing* · *Muted / Reconnecting*, with the last words heard; a tap on a muted / paused mic turns it back on. The presenter's **Sound on/off** sits next to the brand, away from Demo ▾.
- **Safety answers:** rescue-breath questions get hands-only CPR in full (the bare word "breathing" never ends CPR); rescuer fatigue gets one encouraging aside, never the CPR intro again; cloth pressure is *gentle cloth only* for ear / nose / an open skull and *firm continuous pressure* for limb wounds. "Talk to me in English" switches the call (voice, captions, the CPR count) until "हिंदी में बोलिए" or Reset.
- **Steps are confirmed before moving on;** a step that cannot be done is logged as a **Bystander first-aid gap** for the EMT, ER, Hub and the handover report. **Silence check-in** after ~11 s on a step. **Arrival** while the unit is still far (or nothing has been dispatched) gets one *"क्या एम्बुलेंस आपके पास पहुँच गई है?"* instead of ending the call.

### The call flow: name → place → dispatch (Indian Red Cross / IFRC)
- **Word 1** (the agent's own Sarvam voice - a line spoken while the voice probe is still on its way waits for it, never the robotic browser voice): *"आप 108 इमरजेंसी से जुड़े हैं, गुड समैरिटन कानून के तहत आप पूरी तरह सुरक्षित हैं। रिकॉर्ड के लिए सबसे पहले आपका नाम क्या है, और एक्सीडेंट किस जगह या लैंडमार्क के पास हुआ है?"*
- **Caller name for the records** (`src/logic/callerName.ts`, 0 ms): *"मेरा नाम राहुल है"*, *"मैं अमित बोल रहा हूँ"*, *"my name is Priya"*, a bare name while the question is open. Declining (*"नाम नहीं बताना"*, Section 134A) records **Anonymous (Good Samaritan)**. Never asked twice and never in the way: *"साँस नहीं आ रही"* in the same breath starts CPR first. A name-only reply gets *"धन्यवाद X जी"*, the place question and the SMS link. The name syncs to the EMT, ER, Hub, MLC (informant), handover and referral.
- **Never dispatch blind:** nothing is dispatched at Start. A spoken landmark (*"सिल्क बोर्ड के पास"*) or the link's **Share Location** locks the place (`LOCK_LOCATION`) and dispatches the unit in the same step; the dispatch is announced once with the live ETA counted from that moment: *"लोकेशन Silk Board लॉक हो गई है — 108 एम्बुलेंस निकल चुकी है, करीब 7 मिनट में पहुँचेगी। तब तक खुद ट्रैफ़िक से सुरक्षित रहें और मरीज़ को बिल्कुल मत हिलाइए।"* Until then every screen reads *Awaiting caller location · not dispatched*, and *"कहाँ आ रही है?"* gets the truth: *"अभी आपकी लोकेशन नहीं मिली है — कृपया जगह या लैंडमार्क बताइए या लिंक से लोकेशन भेजिए, तभी एम्बुलेंस भेज पाऊँगी।"* Still no place after 30 s: asked again, non-blocking, at most twice.
- **SMS link line** (smartphone unknown), once after the first reply - never during compressions (both hands are on the chest).
- **Missing-item nudges** once each, first aid carries on: a photo / video with no location, or a link pin with no photo / video after 20 s.
- **Red Cross check:** *"क्या मरीज़ होश में है, बोल रहा है या हिल रहा है, और क्या साँस सामान्य चल रही है?"*; do not move (only for fire, a fuel leak or oncoming traffic), keep the helmet on, no water or food.
- **CPR safety:** *"साँस नहीं आ रही, CPR बंद करिए"* keeps CPR running (*"साँस नहीं आ रही तो सीपीआर रोकना नहीं है…"*); a stop heard during her intro or in CPR's first 2 s is her own voice; a plain *"CPR बंद कर दीजिए"* pauses, and a paused CPR is prompted to restart after 20 s, then every 30 s.

### First-aid logic (deterministic)
| Keyword (Hindi / Hinglish / Bundelkhandi / Devanagari) | Flag |
|---|---|
| behosh, hosh nahi | `unconscious` |
| helmet pehna, helmet toot / phat gaya (+ हेलमेट टूट) | `helmet_on` |
| khoon beh raha, lohu beh rao, mora ke lohu beh rao | `severe_bleeding` |
| gardan, kamar mein dard | `suspected_spine` |
| haddi tooti, ghutna, tedha / tedhi (+ घुटना, टेढ़ा) | `suspected_fracture` |
| saans nahi | `not_breathing` |
| chhaati mein dard | `chest_pain` |
| sar/sir fat, kaan se/mein khoon, ear se khoon, naak se khoon, head injury, sir mein / par chot, sir se (bahut) khoon, helmet toot gaya (+ Devanagari) | `suspected_head_injury` |

Ear and nose bleeding is a head-injury sign only (never "press here"); bleeding from the scalp itself (*"सिर से बहुत खून बह रहा है"*) sets both `suspected_head_injury` and `severe_bleeding`, because a scalp wound still needs firm pressure.

Steps are 12 words max and play one at a time: (1) watch traffic → (2) keep the helmet on *(if helmet_on)* → (2b) *"Kaan-naak se khoon mat rokiye, kapda mat thoosiye. Sir-gardan mat hilaaiye."* *(if suspected_head_injury)* → (3) don't move the neck or lift by the legs *(always)* → (4) press cloth on the bleeding, never pull stuck objects *(if severe_bleeding)* → (5) no water *(always)* → (6) watch the chest for 10 s and ask about breathing *(always)*. If nothing matched, the bot asks *"Kya khoon beh raha hai?"*.

**Noise:** `confidence === 0` is treated as unknown (a Chrome quirk). Confidence above 0 but below 0.6, or two silences in a row, triggers the HAAN / NA fallback.

### EMT Dashboard (1024 px+)
- **Status bar:** triage badge (RED / YELLOW / GREEN, or grey **STANDBY** with no case), **Arrived**, a **Walking** toggle, the **ER Pre-Alert** button / pill, and four countdowns. TXA runs from the crash clock + 3 h. Doctor (5 m), Blood (15 m) and CT (30 m) start when you tap Arrived.
- **Left panel:** GPS card with a Navigate link, the **Scene & injury photos** card (see below), the caller's live-link **Media** (photos and videos) with a lightbox, flag chips, and the **ambulance kit**. The standard kit (cervical collar, oxygen, BVM, trauma dressings, suction, IV fluids, tourniquet, spine board, AED) starts **Available**; the items this patient needs are highlighted from the report:

  | Flag | Gear |
  |---|---|
  | `suspected_spine` | Cervical collar, Spine board |
  | `suspected_fracture` | Air splint |
  | `severe_bleeding` | Trauma dressings, Tourniquet, IV fluids |
  | `not_breathing` / breathing back after CPR | BVM, AED, Oxygen |
  | `suspected_head_injury` | Cervical collar, Spine board, Trauma dressings, Suction unit, Oxygen |
  | `unconscious` | Suction unit, Oxygen |
  | SpO2 < 94 | Oxygen |

  *"collar ready"* / *"all gear ready"* marks items **Prepped** (*3/5 Ready*). A tap, or *"collar applied"*, *"I put on trauma dressing"*, *"oxygen lagaya hai"*, *"IV chalu"*, marks one **Applied** with the time - shown live on the ER as a **pre-hospital intervention** and in the PDFs and referral email. When a bystander report reaches the EMT screen, the assistant says one prep line, e.g. *"Head injury reported — prep the collar, spine board, trauma dressings, suction and oxygen."* (always one breath, ≤ 140 characters); the items still to prep glow amber. It speaks again only when new gear is needed.

- **Pre-Arrival Brief & Recommended Next Steps:** a live plain-English summary (location, flags, breathing, media, vitals). It also gives a deterministic checklist by flag and vital, e.g. head injury → *"Suspect basilar skull fracture: do NOT pack ear/nose, apply C-collar, maintain SpO2 ≥ 94%, pre-alert ER for urgent CT Head"*.
- **Right panel:** five fixed **WHO ABCDE** rows, the EMT mic, the **GCS E/V/M** breakdown (e.g. *GCS 8/15*, or a reported total), alert chips (`GCS ≤ 8`, `SpO2 < 94`, `SBP < 90`), a live transcript, and a plain **Pre-Hospital Handover Summary** PDF (an EMT cannot issue a medico-legal report; the **MLC report** is in **Demo ▾**). A **Specialist Orders** card with a red **DO NOT GIVE** banner appears when the Doctor's Hub sends orders. ABCDE, GCS, gear prep and the ER readiness list each carry a one-line **ⓘ Say:** strip with example commands.
- **Hands-free EMT voice assistant.** The mic starts listening as soon as the EMT screen opens; a status pill shows *Listening / Speaking / Paused*. No tap is needed before speaking.
  - **Trend updates save instantly:** *"So the SpO2 is dropping rapidly, it was 90 now 80"* → SpO2 80 (the current value, never the earlier one), marked *dropping*, an urgent update on the ER screen, the ER pre-alert sent if it wasn't, and the reply *"SpO2 is now 80, marked dropping. Alerting the on-duty ER doctor now."* Say **"undo"** to restore the previous values.
  - **Plain readings keep the read-back:** *"BP 90 by 60, pulse 130, airway clear"* is read back and saved on *"confirm"*, so an unconfirmed value never reaches triage. A new reading joins the one still waiting (*"SpO2 90, BP 100 by 80, confirm?"*). *"हाँ"*, *"ठीक है"*, *"haan ji"*, *"save karo"* (and Chrome's en-IN spelling of "हाँ", *"Huh"*) confirm; only a bare *"no"* / *"discard"* / *"गलत है"* (3 words or fewer) discards - *"there is no airway working"* is an airway emergency (A tile, alert, urgent ER update), never a discard.
  - **ABCDE observations** (*"bleeding controlled"*, *"pupils equal"*, *"no other injuries"*) are noted on the ABCDE table at once.
  - **GCS by voice, saved at once** (an observation, not a reading to read back; *"undo"* corrects it): *"Eyes 2, Verbal 1, Motor 4"*, *"E2 V1 M4"*, *"eyes open to pain"*, *"kuch bol nahi raha"* / *"कुछ बोल नहीं रहा"* (V1), *"unresponsive"* / *"होश में नहीं है"* (E1 V1 + unconscious), mixed speech like *"eye movement nahi hai, verbal zero hai, motor koi function nahi"* (E1 V1 M1 = 3), or a bare *"GCS 7"*, kept as a reported total that triage and the panel use until all three components are in. The panel, the ABCDE table and triage update live, and the ER gets the total.
  - **Hindi / Hinglish emergencies:** *"saans nahi aa rahi"* / *"साँस नहीं आ रही"* / *"not breathing"* sets the not-breathing alert, sends an urgent ER update and answers *"No breathing — start CPR now and ventilate with the BVM. ER is alerted."* (never for a question such as *"is he not breathing?"*).
  - **Questions** (*"what's the ETA?"*, *"which hospital?"*, *"what's still missing?"*, *"brief me"*) are answered from live state with no keys; anything else goes to the optional clinical prompt.
  - **"stop" / "stop listening" / "mute" / "quiet" / "चुप रहो" / "रुक जाओ"** pause listening until the pill is tapped. Only a whole, short stop command counts (*"bleeding stopped"* never pauses it). While the assistant talks the mic is paused (it would hear itself), so the pill reads **Speaking… tap to interrupt**.
  - Chrome sometimes glues the "2" of SpO2 onto the reading ("Spo 290"); it is read back as SpO2 90. A miss is spoken once ("Didn't catch a number — still need RR and SpO2."); a second miss in a row only updates the on-screen hint.
  - **Specialist orders:** new Doctor's Hub orders are read out in two sentences on the EMT screen (*"New order from Dr. Arvind Nair: Mannitol 20% IV drip, 20 to 30 drops a minute; elevate head 30 degrees. Do not give hypotonic fluids or nasal intubation — say started when it is running."*). *"orders acknowledged"* / *"ऑर्डर मिल गया"* acknowledges, *"Mannitol started"* marks it started (tap works too); the Hub and ER see the times. Unacknowledged orders pulse after 60 s. A conflicting order is announced as *"hold it, the Hub is confirming"*.
  - Leaving the EMT screen stops its mic and speech; the screen you switch to takes over audio.
- **Role-labelled transcript** (EMT and ER screens, and the MLC PDF): every turn reads `Bystander:`, `EMT:`, `ER Doctor:` or `GoldenHour Voice:`, so the clinical journey is scannable; timeline events (accept, divert) appear under `GoldenHour Voice:` in italics. The bystander's words live in the call's captions.
- **Clinical Terms & Timers Reference** table at the bottom: triage levels, the TXA / Doctor / Blood / CT timers, ABCDE and GCS. Its footer cites the guideline sources (IFRC 2025, WHO BEC).
- **PDFs (jsPDF):** the ER's **MLC report** and the EMT's **Pre-Hospital Handover Summary** share one model: timestamp, GPS, ER pre-alert, pre-arrival brief and next steps, transcript (Devanagari transliterated), flags, vitals, GCS, triage with reasons, interventions applied, specialist orders + do-not-give with acknowledgement times, door-to targets, the referral, the first-aid steps given with times, and scene photos.

### ER Trauma Bay (`?view=er`)
- **Layout:** two columns. **Left** (decide and act): hospital identity and triage, the primary actions, **Specialist Hub Orders**, pre-hospital interventions, ABCDE, GCS and alerts; the pre-arrival brief and transcript are folded. **Right**: Door-to targets, Hospital readiness (missing capabilities first), the live route and the EMT photos.
- **Hospital identity, one strict rule:** **Hosur Road General Hospital** is badged **Govt · This Hospital** (the pre-alerted ER); the others **Private · Level-1 Trauma · Referral Hospital**. This hospital shows **Accept Patient**; any other hospital only ever gets **Refer to <hospital> (+N min)** - one tap re-routes the ambulance, logs *"Referred to Electronic City Trauma Centre · 12:57"* and opens the referral email. The voice follows the same rule (*"refer to Electronic City"*, *"refer kar dete hain"*), and an AI "accept" never locks the bay unless the doctor said accept. Clinical summary: suspected injury, consciousness from the GCS (*Unresponsive (GCS 5)*), breathing, CPR start time, handoff. Hospitals are five **fictional demo** facilities on the Electronic City / Hosur Road corridor (`src/data/hospitals.ts`).
- **"What is missing?"** *"What is missing from hospital readiness?"* / *"why should we refer?"* gets one answer: *"Hosur Road General Hospital lacks Neurosurgery and Level-1 Trauma. Electronic City Trauma Centre has both, +5 min — I recommend referring there."*
- **Compound commands:** *"Refer the patient to Electronic City Trauma Centre and also send the report to Doctor's Hub"* does both, confirmed once.
- **Hands-free ER doctor assistant.** The mic starts listening when the ER screen opens (same pill and stop words as the EMT screen).
  - **Proactive briefing** on opening the screen and on every critical update from the ambulance, with an explicit recommendation from the capability check: *"Incoming trauma patient: suspected head injury. SpO2 dropped to 80. This hospital lacks Neurosurgery — I recommend diverting to Electronic City Trauma Centre, 11 minutes away. Refer there, 5 more minutes, or keep the patient here?"* Every briefing ends with exactly one closing prompt (see *ER confirmation loop* below). Findings are listed by what decides care (CPR, head injury, unconsciousness, bleeding first), so a long list never hides them behind "N more findings"; an urgent update states the new vital once instead of repeating it in the briefing. It repeats only when something changed; **Brief me** (or saying it) repeats on demand.
  - **Voice commands:** *"accept"* / *"keep same"* / *"keep the patient here"* / *"यहीं रखो"*, *"divert"*, *"refer to Silk Board"* act at once and land on the shared timeline. *"look for nearby hospitals"*, *"not ready"*, *"no bed"*, *"CT down"*, *"पास के अस्पताल देखो"* read the nearest better-equipped options (with live extra minutes) **without** changing anything; a following *"divert"* goes to the option spoken first. **Questions and negations are never executed:** *"Why should we divert?"*, *"can we accept?"*, *"क्यों भेजें?"*, *"don't divert"*, *"Why keep the patient here?"*, *"don't keep"* get an answer instead (e.g. which specialty is missing and the nearest capable hospital with a free ICU bed).
  - The doctor can also update vitals and ABCDE notes by voice (logged as `ER Doctor:`), and ask for the ETA, options or a summary. A typed box under the pill does the same without a mic.
  - Urgent EMT updates (e.g. *SpO2 80%, dropping (was 90)*) appear as red banners at the top of the ER screen.
- **ER pre-alert:** the EMT can send it manually. It is also sent **automatically** when triage hits RED or the case has `suspected_head_injury` or `not_breathing`. The auto-alert is computed inside the pure reducer, so every tab derives the same alert at the same moment, with no duplicates. The EMT sees **"ER Pre-Alert Sent · Trauma Bay Notified"**. Its ETA follows the live 108 telemetry (the ±5 min nudge only appears when no unit is being tracked).
- **Incoming banner:** triage, case ID, live ETA countdown, and a **PRE-ALERT ACTIVE** badge with the reasons
- Pre-arrival brief, confirmed-only ABCDE, GCS, alerts, the EMT's **scene & injury photos** (live, with Scene / Injury chips and a preview), the caller's live-link photos and videos, and the role-labelled clinical transcript
- **Hospital readiness**, built from the case (trauma team, O-neg, TXA, CT Head + neurosurgery, airway tray, defib, CT C-spine, X-ray, ECG) and pre-populated from **this hospital's baseline**: each item is **Available** or **Missing → the nearby hospital that covers it** (*"4/6 available here · prep 0/6"*). Prep is ticked by tap or voice (*"airway tray ready"*, *"we're ready"*); a heard *"ready"* that names no item (*"Pure battery ready"*) ticks nothing and asks which item. A critical inbound patient gets one line: *"Check the readiness list, then accept or refer."*
- **Door-to targets** (Triage 10 min, CT 30 min, OT 60 min) count down from the ER pre-alert and are marked **Ready / Done** by tap or voice (*"triage done"*, *"CT ready"*, *"OT ready"*).
- **Hospital names come from the known list only** (aliases + close spelling): *"Esco Airport"* names no hospital and moves nothing; an AI divert needs a refer verb or a known hospital, else the ER asks *"Did you mean refer to …?"*.
- **Hospital Referral Email:** on Refer Patient a preview opens with the receiving hospital, MLC case ID, triage, live ETA, vitals, GCS, injury flags, EMT photo count, interventions, specialist orders, do-not-give and a referring ER note. **Send Referral Email** sends it through `/api/referral` when an email provider is configured in Vercel, otherwise it logs an instant timestamped receipt; **Copy** and **Open in Mail** always work.
- **Send Report to Doctor's Hub** (button, or say *"send report to Doctor's Hub"* / *"escalate to specialists"*): the live case bundle goes to the specialists; their orders come back as a **Specialist Hub Orders** strip with acknowledgement status.

### Doctor's Hub - the 4th agent (`?view=hub`)
- **Specialist Trauma Consult dashboard:** header **Doctor's Hub — Specialist Trauma Consult · 6 doctors notified · 4 online** (Dr. Arvind Nair · Neurosurgery, Dr. Vikram Rao · Trauma Surgery, Dr. Priya Menon · Cardiology / ICU, Dr. R. Verma · ICU online; Dr. Meera Kulkarni in OT; Dr. S. Deshmukh notified). The left column is an always-on hands-free voice console (same *Listening → Transcribing… → Thinking… → Speaking* pill, barge-in and pause as EMT / ER, a *Speaking as* switcher, the live clinical transcript, optional text and quick protocols); the right column keeps the live case (vitals, GCS, gear, bystander gaps, photos), every active order with **✓ Synced to EMT & ER · HH:MM**, **✓ Acknowledged by EMT · HH:MM** and **Started · HH:MM**, and a red Do-Not-Give card.
- **No dose loop:** misheard drug names are corrected (*metaprolol / meta prolol / metabolo* → Metoprolol, *manitol* → Mannitol), hedges are dropped (*basically, something like that, around*), *"give them a X"* and drug + dose without a verb are understood, and positioning orders are first-class (*"leg perpendicular to the ground"* → **Elevate legs**, *"do not move the spine / body"* → **Strict spinal immobilisation — log-roll only**). A missing dose is asked for once; *"dose is 30 drops per minute"* completes that drug; a second miss sends it flagged *dose to confirm by phone*. A re-stated order already with the EMT gets its live status; *"Nothing has gone to the ambulance"* only when true.
- The tab shows an unread badge when the ER sends a report.
- **ER → Hub:** the case card (triage, ETA, vitals, GCS, flags, gear applied, photos, readiness gaps, destination) and a 1-2 sentence brief, spoken on the Hub screen: *"Incoming RED trauma, 6 minutes out — suspected head injury, GCS 3, SpO2 90, BP 100/80. Need pre-hospital treatment orders and contraindications for the EMT."*
- **Specialist → orders:** hands-free speech (Sarvam STT, the same near-field gate as the other screens), a typed message, or a quick protocol chip (*Head Injury / Raised ICP*, *Massive Haemorrhage*, *Spinal Precautions*). *"Start Mannitol 20% IV drip at 20 to 30 drops per minute, keep head elevated 30 degrees, and strictly avoid hypotonic fluids like D5W or nasal intubation"* becomes **Mannitol 20% IV drip — 20–30 drops/min**, **Elevate head 30°**, and **NO hypotonic fluids (D5W)** · **NO nasal intubation**, confirmed in one sentence.
- **Any drug, any do-not-give, doses never invented:** the rule-based parser (`src/logic/orders.ts`) knows about 30 common emergency drugs for spelling, and accepts any other drug named after *give / start / administer / dijiye*, plus any *do not give / avoid / no / mat dena* item. *"give Metoprolol, 30 drops per minute and do not give any kind of antibiotic"* becomes **Metoprolol — 30 drops/min** and **NO antibiotics**. The AI's extraction (`/api/chat` role `hub`) is added only where the drug and every number were actually said; a missing or implausible dose / rate (e.g. 200 drops/min) is **held** - nothing goes to the ambulance.
- **Honest confirmation:** the agent's confirmation is built only from what was committed to the shared case (*"Got it, Dr. Nair — sent to the EMT and ER: Metoprolol, 30 drops a minute; no antibiotics."*), with a **✓ Synced to EMT & ER** pill (then *Acknowledged by EMT*). With nothing committed it asks for the drug, dose and route and never says "sending". Asked *"what can we give?"*, it gives the case facts and asks for the specialist's order - it never prescribes.
- **Caution, never a block:** a beta-blocker with SBP < 110 or after CPR, or a sedating drug with GCS ≤ 8, carries a ⚠ caution on the Hub and EMT cards (the order still goes out).
- **Layout:** on a laptop the voice console and transcript sit next to the sticky live **case + orders** panel; on a phone they stack. The case stays live (photos including the caller's live-link photos and videos, the caller and the locked place, gear applied, bystander gaps, referral destination).
- **Several specialists:** the same doctor re-ordering supersedes their earlier order; a colleague ordering the same drug differently, or an order a do-not-give covers (D5W vs "no hypotonic fluids"), is marked **CONFLICT** and the EMT is told to hold.
- **Audio:** each tab speaks only for the screen it shows, and a cross-tab voice floor (BroadcastChannel) makes proactive lines (the Hub brief, the EMT order read-out) wait up to 8 s while another tab is speaking. Without keys the Hub works fully on the rule-based parser and the browser voice.

### ER confirmation loop (keep same vs refer / divert)
- After a **crew update** (saved or confirmed vitals, an urgent update, or new findings after handoff; bystander intake flags never count) while the 108 unit is still away, a hospital with a specialty gap gets one closing question, *"I recommend referring to Electronic City Trauma Centre, 5 more minutes. Refer there, or accept here?"*, and the primary actions: **Refer to Electronic City Trauma Centre (+5 min)** or **Accept Patient · Hosur Road General Hospital**. The same live "+N" is spoken and shown, so it changes as the ambulance moves.
- **Readiness check:** with a gap and nothing to confirm yet, *"Serious case inbound. Neurosurgery is missing here. Check if we can handle this, or tell me to look for nearby hospitals."* A serious case with no listed gap (RED, head injury or an SpO2 drop, after a crew update) gets *"Critical case inbound. Please check if our team, ICU, and equipment are ready. If not, tell me to look for nearby hospitals."* Every sentence stays within 140 characters and each briefing asks only one question.
- **Refer** re-routes the ambulance at once: the mini-map, the EMT and ER banners, the tracker and the live-link tracker card all show the new destination with a recalculated distance and ETA. **Accept** locks the bay; the route badge reads **ER accepted · bay prep 2/6** (accepted is not the same as ready).
- **Door-to targets** start when the patient reaches this ER (the "door"), never at the pre-alert; before arrival they read *starts at the door*.
- The EMT and ER pills read **EMT Voice Assistant · Listening** / **ER Voice Assistant · Listening**; the bystander is on a **108 Voice Call** (keypad), with the SMS live link on a smartphone.

### Plain-code calculations (never an LLM)
- **Number words:** Indian-English and Hindi numbers are converted to digits (*nabbe* → 90, *sau* → 100, *assii* → 80, *ninety five* → 95, *ek sau bees* → 120).
- **Ranges:** SpO2 50–100, SBP 40–250, RR 0–60. An out-of-range value gets the spoken reply *"Dobara boliye"* and is **not saved**.
- **Read-back:** in-range values are read back and stay **grey (unconfirmed)** until "confirm" or "haan". Only confirmed values affect triage.
- **GCS:** E + V + M (e.g. E2 + V2 + M4 = 8)
- **Triage:** **RED** if the patient was not breathing / needed CPR (bystander flag, CPR phase, or breathing back after CPR), or on confirmed RR > 30, GCS ≤ 8, SBP < 90 or SpO2 < 90. Otherwise **GREEN** if Walking is on, else **YELLOW**. Unconfirmed (grey) values never change it.

---

## Simulated 108 ambulance telemetry (`src/logic/telemetry.ts`)

A zero-key simulation of the 108 unit **108 · KA-01-G-108**, tagged **Simulated GPS** everywhere it appears. No map API, tile server or key is used.

- **Route:** 108 base (12.8710, 77.6480) → **Stop 1, accident site** (12.8452, 77.6602) → **Stop 2, destination hospital** (the nearest one, or wherever the ER diverts). The demo corridor is Electronic City / Hosur Road; the five hospitals have demo coordinates on it.
- **Math (`src/logic/geo.ts`):** Haversine distance × 1.35 urban road factor at 35 km/h. Hospital distance / ETA figures are derived from their coordinates with the same formula, so the briefings and the live telemetry always agree.
- **Two legs, live:** before pickup, *to scene* plus *to hospital via accident site*; after handoff (the bystander's *"एम्बुलेंस आ गई"* or the EMT's **Arrived**), a direct leg to the hospital. Statuses: dispatched → en route to scene → at scene → en route to hospital → at hospital.
- **Synced and race-free:** the position is a pure function of a shared time anchor, so every tab computes the same spot each second without per-second messages. The tab that started the case commits a snapshot every 5 s, and any tab commits status changes; updates are idempotent. A divert before pickup keeps Stop 1 and only changes the onward hospital; after pickup the unit turns towards the new hospital from where it is.
- **Demo controls** (Demo menu): **Ambulance fast-forward ×10** and **Pause**, synced to every tab. Both continue from exactly where the unit is.
- **Bystander:** dispatched only when the location is locked; the dispatch line carries the live ETA. The **ETA tracker** card appears in the Browser Companion only after that: unit, *X km away · Y min ETA*, a progress bar and **Track Ambulance Live →**; once, *"…करीब 2 मिनट में पहुँच रही है।"* when it is close. *"एम्बुलेंस कब आएगी?"* is answered from the live position (between counts during CPR) - or, with no location yet, with the truth.
- **Tracker (`?view=track`):** an overlay with a large route map, both legs ticking, the DIVERTED / ER CONFIRMED badge, a Google Maps directions link and **← Back**. It opens from the tracker card or by clicking any mini-map, and the call underneath keeps going.
- **EMT and ER screens:** the same SVG mini-map (pulsing 108 marker, Stop 1 ticked after pickup, Stop 2 with the hospital name) plus live lines: *"Stop 1 · Accident Site: 3.1 km · 5 min 12 sec"*, *"Stop 2 · Hosur Road General Hospital: 6.6 km · 11 min (via accident site)"*, then *"En Route to …"* / *"DIVERTED → …"*. The ER pill reads *108 En Route to Scene → At Scene → Inbound to ER · X km · Y min*, and the ER countdown runs on the live ETA. The EMT gets a free **Navigate in Google Maps** link (`https://www.google.com/maps/dir/?api=1&…`): to the accident site before pickup, then to the hospital. *"What's our ETA?"* / *"How far are we?"* answer from the telemetry.

## Basic-phone (voice-only) mode

Many callers are on a basic phone (said on the call, or Demo ▾ *Force Basic Phone*):

- **Coaching by voice only, on the keypad call.** Nothing spoken mentions the link, pictures or cards; the guides' instructions are spoken on their own, and a photo question gets *"फ़ोटो की ज़रूरत नहीं, एम्बुलेंस टीम खुद फ़ोटो लेगी।"*
- **Spoken ETA every 3–4 turns** once dispatched (between counts during CPR, never breaking the 110/min rhythm); it stops at handoff and once the unit is at the scene.
- **EMT prompt.** The EMT dashboard shows *"Voice-only bystander call — capture accident scene & injury photos for ER."*; voice-reported trauma indicators stand in for photos on the EMT, ER and Hub.

## EMT scene & injury photos (`src/components/emt/ScenePhotosCard.tsx`)

- **Capture on the EMT screen:** **📷 Scene photo** / **📷 Injury photo** open the phone camera (`accept="image/*" capture="environment"`). Each photo is compressed in the browser to a 480 px JPEG at quality 0.65 (about 30 KB), so it syncs between tabs over BroadcastChannel / localStorage. **Attach Demo Scene / Injury Photo** adds an illustrated stand-in for laptops and headless runs, alternating scene and injury.
- **Max 4 per case.** A 5th is refused (remove one first); only image data URLs are accepted. Photos are cleared with the case.
- **ER Trauma Bay:** the photos appear live with **Scene** / **Injury** chips and open in a preview.
- **Reports:** the handover report and MLC PDF say *"Scene & injury photos attached (N)"*, and the PDF prints the EMT photos in their own row, separate from the caller's live-link photos and video frames.

## Incident memory (`src/memory/incidentMemory.ts`)

Each active case has a two-tier memory, derived from the synced store with pure functions:

| Tier | Contents |
|---|---|
| `dialogueWindow` | The last **8** turns across bystander, GoldenHour Voice, EMT and ER doctor, with timestamps |
| `clinicalFactSheet` | Active flags, first-aid steps **completed / current / remaining**, breathing status, **confirmed** vitals only, ABCDE findings per letter, GCS (E/V/M), triage (or STANDBY), ER pre-alert status and ETA, the receiving hospital with its **missing specialties**, the **recommended diversion**, accept and handoff status |

- `buildMemoryContext(state, { role, dialect })` returns a compact JSON string, at most 3.5 KB, headed by who is speaking (bystander / EMT / ER doctor) and their dialect; the oldest dialogue turns are dropped first. That string is what the AI layer receives.
- `IncidentMemorySync` mirrors it to `localStorage['goldenhour-memory']` and `BroadcastChannel('goldenhour-memory')`, so every tab holds the same memory.
- It resets cleanly on **Reset Demo** or when a new case starts.

## Optional AI conversation layer (Vercel)

`api/chat.ts` is a Vercel serverless function: `POST /api/chat` with `{ utterance, role: "bystander" | "emt" | "er", memoryContext?, context?, dialect? }`.

**With keys set, every conversational turn on all four screens is answered in the AI's own words, while every state change stays deterministic and instant.** Each turn works like this:

1. **Instant, local:** flags (and so triage and the ER pre-alert), CPR start (metronome and counting at 0 ms), the handoff, step changes, the caller's name and a spoken landmark (location lock + dispatch), the basic-phone switch, the consciousness answer, EMT read-back and trend saves, and exact ER commands (*accept*, *divert*, *keep same*, *not ready*) all apply at once.
2. **The scripted reply is held back**, not spoken, and sent to the AI as `plannedInstruction` (what the protocol says next) with a live `context` snapshot (`src/ai/aiContext.ts`): case state, flags, vitals, triage, current and remaining steps, live 108 legs (km / minutes), hospitals with live and extra minutes, capability gaps, ER options, scene photos, and the last 10 turns.
3. **One call, structured answer per role:**
   - **Bystander:** `{reply, advanceStep, startSteps, whatsappAnswer, consciousAnswer, flags, intent}`.
   - **EMT:** `{reply, vitalsPatch, flags, intent}`.
   - **ER:** `{reply, command: accept | divert | find | qa | none, targetHospitalId}`.
   - Fields are checked on the server and again in the browser; anything invalid is dropped. One turn can resolve several things, e.g. *"फ़ोन तो कीपैड वाला है, और बहुत खून बह रहा है, क्या करूँ?"* → basic phone, severe bleeding, and an answer.
4. **What the AI resolved that the scripted logic missed is applied:**
   - **Bystander:** a consciousness answer in natural words, new flags, a step advance. Every question goes to the AI with the live context - caller name, `locationLocked` / place / `etaMin` (null until dispatched), basic phone / link open, received and missing media, CPR state, flags and indicators, and the last two replies (never repeated) - and the scripted answer rides along as `plannedInstruction`. Bystander temperature 0.25.
   - **EMT:** vitals the crew actually said (each number must appear in the utterance), new findings → saved, and sent to the ER as an urgent update when critical.
   - **ER:** accept / divert / find, after the guards below.
   - If this moves the conversation on, the newer scripted line replaces the older one as the fallback.
5. **The AI's reply is spoken if it passes the checks in `src/ai/guards.ts`. Otherwise the held-back scripted reply is spoken.**
   - **Bystander replies** must be safe (`violatesSafety`: no slow or held CPR, nothing by mouth, no plugging ear / nose), Devanagari-only and feminine, with every sentence within 140 characters. They never mention WhatsApp; on a basic phone not the link, pictures or cards either; with no location locked they never claim a dispatch or an ETA; a reply equal to one of the last two is rejected. Common English terms are written in Devanagari first (*location* → *लोकेशन*), so one Latin word never throws a good answer away, and the response check always reads *"हिल रहा"* (moving). Any sentence about the ambulance must use the live km / minutes (first-aid counts like "10 मिनट दबाए रखिए" are fine).
   - **EMT / ER replies** must use only numbers that are in the live context or in what the person said. Our own ETA must be the live 108 number.
   - **ER words must match what happened:** a reply saying "diverting" is never spoken if nothing was diverted.

**Guards that never depend on the model:**
- **CPR:** AI-reported *not breathing* never starts CPR by itself. It asks the breathing check, and a reply that already coaches compressions is replaced by that question. During CPR the count never waits: the AI's reply is spoken between counts.
- **ER commands:** a question or a negation (*"Why should we divert?"*, *"don't divert"*, *"don't keep"*) is never accepted or diverted, whatever the model says. *find* only reads the options. *divert* goes to the hospital named, else the option just read out, else the recommendation.
- **Stale replies:** a reply that arrives after a newer utterance, a reset, a screen switch or the handoff is dropped. 
- **Logging:** what is spoken is what is logged (captions, transcript, memory).
- **Not re-worded by the AI:** the greeting, the location-lock dispatch line, the SMS link line, CPR counts, milestones, monitoring reminders, periodic ETAs, the handoff close and the ER briefings carry exact numbers or timing, so they stay scripted.

**Status pill.** The Demo menu shows **AI: Groq** / **AI: Gemini** after a live reply, **AI: connected** before the first one, and **AI: offline fallback** when there are no keys, in Docker, or after **3 failed or timed-out calls in a row** (one slow turn uses the script for that turn only). It switches back on the next success, and the menu names the last fallback reason (e.g. `groq:openai/gpt-oss-20b=http_429`). A `/api/chat` 503 carries that non-secret `reason`; the budget is 3.0 s on the server and 3.3 s in the browser.

**Voice-chat style.** All three prompts make the agent a calm, sharp teammate on a live call: the first words answer what was just said, one or two short sentences, no lists, no openers (*"Got it"*, *"समझ गई, नोट कर लिया है"*) and no sign-offs (*"awaiting your next update"*). A deterministic filter strips any that slip through. EMT / ER replies are grounded in `context.screen`: the gear checklist, the GCS panel, the read-back waiting for *"confirm"*, active alerts and the ER readiness checklist, so *"what's left?"* or *"are we ready?"* is answered from what is on screen. A refused ER command gets one sentence (*"Okay, not keeping the patient here — divert to Electronic City Trauma Centre, 5 more minutes?"*). The per-turn context is role-specific and capped at 3.5K characters (the incident memory travels once, separately), so turns stay fast and under the provider's rate limits.

| Order | Provider | Env var | Model |
|---|---|---|---|
| 1 | Groq (`https://api.groq.com/openai/v1/chat/completions`) | `GROQ_API_KEY` | `openai/gpt-oss-20b` (low reasoning), then `llama-3.3-70b-versatile`, both in JSON mode |
| 2 | Google Gemini API | `GEMINI_API_KEY` | `gemini-3.6-flash` (override with `GEMINI_MODEL`), JSON by prompt and MIME type, no response schema |

- **Settings:** `temperature 0.2` and `max_tokens` / `maxOutputTokens` **400**.
- **Time budget:** the whole request is capped at **2.6 s**, and the first provider gets at most 1.4 s, so a slow primary still leaves time for the fallback. The browser waits at most **2.8 s** before speaking the scripted reply.
- **Length:** replies are trimmed to 2 sentences or 240 characters.
- **Bystander manual:** the prompt embeds a condensed protocol, the model's only source of first-aid advice. It covers scene safety; bleeding (press, and add cloth on top without removing the first); head and neck kept still, never blocking the ear or nose; fractures left as found; no food, water or medicine; a 10 s breathing check, then hands-only CPR at 100–120/min; and burns, shock and seizures.
- **Off-script and panicked questions are answered, never dismissed.** *"लोग पानी पिला रहे हैं क्या दूँ?"*, *"उल्टी हो रही है"*, *"भीड़ बहुत है"*, *"मुझे डर लग रहा है"*, *"क्या इसे उठा के गाड़ी में डालें?"*: the model answers the actual question safely first (nothing by mouth; side-turn, or a log-roll when spine / head / helmet / fracture / unconscious is flagged; clear the crowd; calm reassurance; don't lift the patient), then bridges back to the current step. It never says "I don't know what you're saying".
- **The same questions work with no keys.** Local intent matching (`offScriptIntent` in `keywords.ts`) answers them with scripted Hindi and Bundeli lines, then reads the current step again. During CPR the answer is spoken between counts, so the rhythm holds. Several quick questions are queued and answered in order, one per gap, never overwritten; the queue is dropped on screen switch, handoff or reset. If a severe bleed was reported but the patient stopped breathing before the pressure step came up, she sends the bleeding guide once and, between counts, asks *"किसी दूसरे व्यक्ति से कहिए कि घाव पर कपड़ा रखकर ज़ोर से दबाए। आप छाती दबाना मत रोकिए।"*: a second helper presses the wound while compressions never pause. Generic acknowledgements are short and human (*"जी, मैंने सुन लिया और नोट कर लिया है।"*) and are always followed by the current step, never a dead end like "do the step written above".
- **Natural phrasing:** the model never asks the caller to say *"ho gaya"* / *"next"*. It answers warmly, guides them to the next physical action, and sets `advanceStep` when they say they've done it.
- **Tone:** the system prompt makes the model a warm, calm, human Indian 108 dispatcher. It speaks everyday spoken Hindi (*"जी बिल्कुल"*, *"घबराइए मत, मैं आपके साथ हूँ"*, *"अब अगला काम…"*), never textbook words like यदि, जाँच करें or सुनिश्चित करें, and keeps replies to 1–2 short sentences.
- **Feminine, Devanagari-only voice:** the bot is heard through a female Hindi voice. The prompt requires feminine first-person Hindi (*"मैं सुन रही हूँ"*, *"मैं समझ रही हूँ"*, *"जी, मैं समझ गई"*) and replies written only in Devanagari, even when the caller speaks or types Hinglish.
- **Hard safety rules** in the prompt:
  1. Never press, plug or pack ear/nose bleeding. With `suspected_head_injury`, remind the caller not to block it and to keep the head and neck still.
  2. No medicines and no diagnosis.
  3. Never contradict the current Red Cross step.
- **Server-side backstop:** `violatesSafety()` rejects any reply that names a medicine, or that tells the caller to press, plug or pack the ear or nose without a "mat / nahi / don't". `violatesPersona()` also rejects any bystander reply containing Roman letters or a male self-reference (*सुन रहा हूँ*, *समझ गया*, *बताऊँगा*); EMT / ER replies may be English but never use male Hindi self-references. Both checks run on every role. A rejected reply counts as a provider failure.
- **JSON contract:** models return the role's JSON object (above). Fenced JSON is accepted, a reply cut off by the token limit is salvaged, and plain text falls back to a reply with no fields.
  - `advanceStep` moves the pinned card on during the steps phase, but never past the breathing yes/no question, and never twice for one turn.
  - `startSteps` begins first aid from intake. The prompt forbids it when the caller is only checking whether you can hear them.
- **Fallback is instant.** When the page loads, the browser makes one `GET /api/chat` call (`{enabled, aiStatus}`). The AI is used only if `enabled` is `true`.
  - In **Docker**, nginx answers `/api/chat` itself with `{"enabled":false}`, so there are no 404s and no console errors.
  - In `npm run dev` / `preview`, the response is HTML, so the AI is off.
  - With no keys, the AI is off.
  - An error, invalid JSON or the 2.8 s timeout falls back to the scripted reply for that turn.
- **Deploy:** import the repo into Vercel and add `GROQ_API_KEY` and/or `GEMINI_API_KEY` under *Project → Settings → Environment Variables*. `vercel.json` builds the Vite app and rewrites every path except `/api/` to `index.html`. Keys stay server-side and are never sent to the browser.

## Fast turns

- **Zero-LLM fast path:** whatever the scripted logic understands is answered at once, with no `/api/chat` call: bystander CPR (0 ms), *"साँस आ गई"*, stop / resume CPR, the language switch, *"आ गई एम्बुलेंस"*, step done / next, the caller's name, a spoken landmark (lock + dispatch) and *"कीपैड फ़ोन है"*; EMT confirm / discard, vitals, trends, GCS, airway, gear and orders; ER accept / refer, *"refer … and send to Doctor's Hub"*, door targets, readiness and *"what is missing?"*. Every bystander question and off-script turn goes to the AI; the scripted answer is the fallback when the AI fails or is down - never the same warning looped (*"माफ़ कीजिए, एक बार फिर से बोलिए?"*).
- **A new turn replaces the old reply:** on EMT / ER a new utterance cuts any reply still playing or queued, so the assistant never works through a backlog over the user.
- **First audio fast:** the first spoken chunk is at most 80 characters (it is generated alone while the rest is fetched); fixed confirmations (*"Saved."*, *"Confirmed."*, *"All gear marked ready."*, *"Report sent to Doctor's Hub."*, *"Referred to Electronic City Trauma Centre."* …) are pre-generated when a dashboard opens and never merged with the next sentence.
- **Mic pill states:** *Listening → Transcribing… → Thinking… → Speaking* on every screen; *Transcribing…* shows the moment the VAD closes the segment, so nobody repeats *"हाँ"*.
- **Region:** `vercel.json` pins the functions to **`bom1` (Mumbai)**, next to Sarvam and Indian users (they ran in Washington DC before, which added a round trip to every STT and TTS call). STT: 2.6 s for `saaras:v4`; on failure `saaras:v3` / Groq Whisper within 4.2 s, 4.6 s on the client.

## Audio ownership and terminal handoff

- `src/voice/audioOwner.ts` owns every bystander sound. Leaving the bystander screen calls `releaseBystanderAudio()`: in-flight cloud TTS is aborted (`AbortController`), the playing `<audio>` is paused and rewound, `speechSynthesis` is cancelled, the CPR metronome stops, and every registered mic capture (tracks, filters, VAD) is stopped. All bystander speech also passes one gate (`canSpeak()`), so a late AI reply or a reminder can never talk over the EMT / ER screens.
- **Handoff is terminal.** "एम्बुलेंस आ गई" in any word order or spelling (*"आ गई एंबुलेंस"*, *"गाड़ी आ गई"*, *"ambulance is here"*, *"ambulance arrived"*; never a question, *"not yet"* or the crash story), or EMT-confirmed arrival from any tab, locks the case: queued speech is cancelled, the 2-minute milestone and periodic ETAs never play again, mic, metronome and reminders stop immediately, the closing line *"शुक्रिया, आपने बहुत अच्छा किया। अब एम्बुलेंस टीम संभाल लेगी।"* is spoken once (awaited, 4 s cap), then bystander audio is released for good. Only **Reset** or a new case clears the lock.

## Noisy venues (airport, demo hall)

Added latency: **0 ms** - every check is arithmetic or a regex on data already in hand; `redemptionMs` stays 550.
- **Near-field SNR gate** (`src/audio/nearField.ts`): a rolling ambient floor is learnt from the noise meter's 100 ms ticks (never while a person or the assistant talks); a VAD segment less than **7 dB** above it (PA, crowd across the hall) is dropped before `/api/stt`. Demo → Diagnostics shows *far-field dropped N · median SNR*.
- **Background-speech filter** (`src/logic/ambient.ts`), first on all four screens: PA / travel announcements (*"good morning everyone"*, *"boarding"*, *"gate 4"*, *"final call"*), transcripts in another Indic script (Sarvam auto-detect once returned Telugu *"ఎంబులెన్స్."*) and bare filler (*"Okay."*, *"So here we go."*, *"um"*) with nothing awaiting an answer get no reply and no state change; the Heard line shows *(ignored background speech)*. With a reading pending, *"okay" / "ठीक है"* is the answer.
- **The AI stays silent too:** all four prompts return `{"ignore": true, "reply": ""}` for unrelated chatter; the engines say and change nothing. Help / fallback lines are never spoken twice in a row, and an AI "accept" on side talk is ignored.
- **Demo Hall Backup: Hold Space** (Demo ▾ only, off by default - a presenter tool, never a bystander button): only speech said while Space (or the on-screen hold button, shown on the clinical screens while it is on) is held is sent - and a held segment bypasses the SNR gate, so soft intentional speech is never dropped.

## Fallback tiers (every layer degrades, the case never stops)

The happy path is unchanged (one Sarvam STT call, the zero-LLM fast path, `redemptionMs` 550); every tier below runs only when the one above fails.

| Layer | Tier 1 | Tier 2 | Tier 3 | Tier 4 |
|---|---|---|---|---|
| Voice detection | Silero ONNX VAD + 7 dB near-field gate | RMS-energy VAD (same 550 ms segments) | Browser recogniser | 1-tap / text / Quick Orders |
| Speech-to-text (`api/stt.ts`) | Sarvam `saaras:v4` | Sarvam `saaras:v3` (5xx / network) | Groq `whisper-large-v3-turbo`, same audio (429 / auth / timeout go here at once; bystander in Hindi with a Devanagari prompt) | Browser Web Speech for 30 s, then the cloud again |
| Voice (`api/tts.ts`) | `bulbul:v4-flash` | `bulbul:v3` with a valid v3 speaker | Device `speechSynthesis` (cloud retried after 30 s) + live captions | |
| AI (`api/chat.ts`) | Zero-LLM fast path | Groq `gpt-oss-20b` (temperature 0.15) | Gemini (temperature 0.15) | Deterministic rule engines on all 4 tabs |
| Location | Live-link GPS | Live-link pin | Spoken landmark (*"सिल्क बोर्ड के पास"*, *"Hosur Road toll"*, *"NH-44"*) | *Electronic City / Hosur Road — approx.* |

- **Language lock:** STT keeps only `hi-IN`, `en-IN` and `unknown`; another language (Marathi, Telugu, …) or a ≤ 3-word murmur under 0.5 confidence is `{ text: '', ignored: true }` (a critical Hindi cue mislabelled Marathi is kept). STT silence hallucinations (*"Thank you."*, *"[Music]"*, a stray letter, *"the the the"*) are dropped. TTS language is pinned by role (bystander `hi-IN`, clinical `en-IN`). Every AI reply passes a synchronous guard before display / TTS: no other Indic / Urdu script or *"as an AI"* anywhere, no Devanagari on EMT / ER / Hub, no Marathi or mostly-English prose to the bystander. A rejected reply falls to the next provider (server) or the scripted line (browser). Spaced decimals (*"4. 2 km"*) are joined.
- **No GPS:** the caller is asked once *"आप किस जगह या लैंडमार्क के पास हैं?"*; a spoken landmark is confirmed once (*"लोकेशन नोट कर ली — Silk Board के पास।"*) and shown as **Location: Spoken Landmark** on all four screens.
- **No photos (basic phone):** `src/logic/traumaIndicators.ts` turns the caller's words into **Voice-Reported Trauma Indicators** - ear / nose bleed → *Suspected Skull Base / Head Injury*, head / vomiting / unconscious, spinal / pelvic / limb, severe bleeding, airway / chest, high-energy / trapped - each *"(from bystander call)"* with a field caution and gear. The EMT sees them in place of "No photos yet" with the gear tagged **Recommended · from call** and staged first; the ER gets a prominent card with a **No Photos (Basic Phone)** badge; the Hub case card, the referral email and the MLC / handover reports carry them.
- **Demo ▾ → Simulate Fallback** (off by default, all tabs, cleared on Reset): one-click **Worst-Case Mode (All 4 Fallbacks)**, or individually *Force Sarvam STT/TTS Down*, *Force Cloud AI Down*, *Force No GPS* (the link's Share Location says *"GPS unavailable — tell 108 your nearest landmark"*), *Force Basic Phone* (applies mid-call: the companion closes at once). Diagnostics shows the active tier: `VAD · STT · TTS · LLM · Location`.

## Road-noise defence (four layers)

1. **Browser DSP + band-pass** (`src/audio/capture.ts`): `getUserMedia` with noise suppression, echo cancellation and AGC, then a Biquad high-pass at 110 Hz (engine rumble, wind) and low-pass at 3800 Hz (brake squeal, hiss). Chrome's Web Speech recogniser opens the mic itself, so this filtered stream feeds the VAD, the noise meter and the server-side STT adapters.
2. **Silero neural VAD** (`@ricky0123/vad-web`, `src/audio/vad.ts`): speech threshold 0.7, ~550 ms of silence ends a segment. The model, worklet and WASM runtime are served locally from `/vad/` (nginx sends `application/wasm`). If they fail to load, plain recognition carries on.
3. **Echo guard** (`src/voice/echoGuard.ts`, `src/audio/bargeIn.ts`): the recogniser is aborted while a line plays and resumes 400 ms after it; any result within 3 s that repeats ≥ 50% of a line just spoken (3+ words) is dropped. Overlap is measured against the *heard* words; a yes / no / command word or an action the line did not carry (e.g. "आ गई" while it said "आ रही है") always passes. The same rule gates the server-side recognisers. A live test showed why: with the mic open, the ER assistant heard its own "say divert to reroute" and diverted.
   **Barge-in** (`src/audio/bargeInController.ts`): with Sarvam STT the mic stays open while the assistant talks. When the Silero VAD hears the user over the line, the clip is ducked at once; after ≥ 240 ms of sustained voice above the 0.9 playback threshold it is cut mid-sentence (queued chunks and in-flight fetches cleared). If the transcript then comes back empty or as an echo, the cut sentence is replayed once. Barge-in is off during the CPR count (browser voice, not reliably echo-cancelled). Demo → Diagnostics counts barge-ins.
4. **High-Noise Mode** (`src/audio/noiseMonitor.ts`): ambient level above −38 dBFS for 3 s (never counting speech or the bot's own voice) - or the **Road Noise Test** toggle - shows three large, high-contrast one-tap answers: **साँस नहीं चल रही** (CPR), **खून बह रहा है** (bleeding step) and **एम्बुलेंस आ गई** (handoff). It releases after 8 s of quiet.

## Live dispatch-alert call (optional Twilio)

- **Dispatch-alert call** (`api/call/trigger.ts`): on the first critical trigger (not breathing, severe bleeding, ER pre-alert), once per case from the tab that owns the case, or via **📞 Start Live Call**. With Twilio Voice configured it calls the fixed `DEMO_TO_NUMBER` and reads the alert (location, suspected injury, CPR status) with `<Say language="hi-IN" voice="Polly.Aditi">`. Only validated fields reach the TwiML, the callee comes from env (never the request), and there is one call per 60 s.
- **No keys / no signal:** an in-app incoming-call screen with a synthesised ringtone appears on the EMT / ER screens (never over the bystander's coaching) and reads the same alert. A failed Twilio call falls back to it.
- **WhatsApp sender** (`api/whatsapp/send.ts`, Twilio WhatsApp Sandbox): kept server-side but **no longer triggered from the 108 call** (the caller's companion is the SMS live link). When wired in, it forwards media only (GPS pin, photo note, tracking link, guide cards) to `DEMO_WHATSAPP_TO` - never the spoken lines of the call. Guide clips attach as `MediaUrl` only when `GUIDE_MEDIA_BASE_URL` points at your own **https** host (`<base>/cpr.mp4`, `recovery.mp4`, `bleeding.mp4`). WhatsApp rejects MP4s with no audio track (error 63005), so add a silent AAC track first:
  ```bash
  ffmpeg -i cpr-in.mp4 -f lavfi -i anullsrc=channel_layout=stereo:sample_rate=44100 -shortest -c:v copy -c:a aac cpr.mp4
  ```

## Visual first-aid guides

Three small animated SVGs in `public/guides/` (each a few KB, no network media), after the Red Cross manuals: **CPR** (stacked hands on the centre of the chest, 5–6 cm, pulse ring at exactly 110 / min), **severe bleeding** (firm pressure with a clean cloth, add more on top) and the **recovery position**. When the flow enters CPR, the bleeding step (or a new bleeding report), or monitoring of an unconscious-but-breathing person, the card is pushed to the companion feed once per case and the voice says so at the same moment - for CPR the action comes first: *"दोनों हाथ छाती के बीच, ज़ोर से और तेज़ दबाइए। मैंने व्हाट्सऐप पर सीपीआर का तरीका भेज दिया है, मैं गिनती गिनूँगी।"* The recovery-position guide is only offered with no spine, head, helmet or fracture flags, and only for vomiting / a gurgling airway; otherwise *"हिलाइए मत"* stands. Every announcement passes the safety and persona checks.

## Bundeli (Bundelkhandi) dialect mode

- Bystander-only toggle (**हिंदी / बुंदेली**). The EMT and ER screens, the PDF and the dispatch alert stay in standard Hindi / Indian English with no dialect.
- `src/logic/bundelkhandiLexicon.ts`: 50+ curated emergency phrases in phonetic Devanagari (*घबराओ नइयाँ, हम तुमाए संग हैं · साँस चल रई का? · छाती के बीच में जोर से दबाओ · एम्बुलेंस आ रई है* …) and a few-shot appendix for the optional AI. No custom model is trained.
- Every scripted step and line has a deterministic Bundeli version (`bun` in `firstAid.ts`), so zero-key / offline use works fully in Bundeli. Shared state keeps the standard Hindi text; the bystander screen renders and speaks the Bundeli line.
- The same safety and persona checks run on every Bundeli line and AI reply; natural forms such as *भेज दओ है* / *देख लओ* are accepted.
- Voice: with `ELEVENLABS_API_KEY` + `ELEVENLABS_BUNDELKHANDI_VOICE_ID`, Bundeli lines go to that regional voice (`eleven_flash_v2_5`); otherwise the Devanagari goes through Sarvam (the bystander voice, pace 0.96).
- The lexicon was written for this app and should be reviewed by a native Bundeli speaker before field use.

## Optional natural voice: Sarvam (`api/tts.ts`)

`POST /api/tts` with `{ text, lang?, role?: "bystander" | "emt", dialect?: "hi" | "bun" }` (max 400 characters) returns `{ audio: <base64>, mimeType, provider }`.

- **Voice per screen.** Bystander: warm, calm female Hindi - `hi-IN`, **pace 0.96** (calm without the warble of a slowed-down voice), Devanagari text. EMT / ER: crisp, neutral `en-IN` (or standard Hindi) at **pace 1.0**, never a dialect.
- **Sarvam Bulbul** (`SARVAM_API_KEY`) at `https://api.sarvam.ai/text-to-speech`. Default model **`bulbul:v4-flash`** (faster, about a third cheaper per character than v3) with persona voices from Sarvam's female list: **`simran_hi_recovery`** (bystander, pace 0.96) and **`ritu_en_medical`** (EMT / ER / Doctor's Hub: calm and serious for trauma, pace 0.95). Only documented fields are sent: `text`, `language_code`, `model`, `speaker`, `pace`, `speech_sample_rate: 22050`, `enable_preprocessing: true` (no pitch / loudness / temperature).
- **Per request, never sticky:** v4-flash gets 3.2 s; if it fails fast (400 / 5xx / empty / network) or times out with at least 1.2 s of the 4.5 s budget left, the same line is tried once on **`bulbul:v3`** (`priya` / `ishita`). Auth and rate-limit errors (401 / 403 / 429) are not retried. A v4 400 (voice id rejected) sends requests straight to v3 for 5 minutes, then v4 is tried again. A v3 name configured with a v4 model is replaced by the v4 default, never sent. Overrides: `SARVAM_MODEL`, `SARVAM_SPEAKER_BYSTANDER` / `_EMT`, `SARVAM_FALLBACK_MODEL`, `SARVAM_FALLBACK_SPEAKER(_BYSTANDER / _EMT)`.
- **Clean endings:** every clip gets 180 ms of trailing silence (the RIFF / data sizes are rewritten) and every line ends with a danda / full stop, so the last syllable (*"है"*) is never clipped by the player.
- A 200 names the `model` and `speaker` that produced the clip; a 503 carries a non-secret `reason` (`sarvam_timeout`, `sarvam_http_429`, …). Keys are never logged.
- `GET /api/tts` reports `enabled: true` when `SARVAM_API_KEY` (or the ElevenLabs Bundeli pair) is set.
- Unary Gemini TTS has been removed from live calls: at 2.5–5 s per line it made the bot lag and kept the mic muted.
- **Browser side (`src/voice/tts.ts`):**
  - It checks `GET /api/tts` once. Docker (nginx) and `vite dev` / `preview` answer `{"enabled":false}`, so the app uses browser `speechSynthesis` at **rate 1.0**: **Google हिन्दी** (then any hi-IN voice) for the bystander; for English, `pickVoice()` prefers en-IN, then a hi-IN voice, then en-GB, and never picks en-US while an Indian voice exists.
  - When enabled, script lines are sent as **Devanagari** and played through an `Audio` element.
  - **The mic is muted only while audio is actually playing** (utterance `onstart` / audio `playing` until the end), never during a network fetch.
  - **Strictly one audio stream at a time.** Cloud clips, browser lines and the CPR count all run through one queue; before anything plays, a leftover stream is paused and rewound. Overlapping streams are what make a voice sound "shrivelled".
  - **A caller's "व्हाट्सऐप" is never read as "bhaatsapp".** `normalizeForSpeech` sends "WhatsApp" to Sarvam (it reads code-mixed English naturally) and "वॉट्सऐप" to the browser Hindi voice; the on-screen Devanagari is unchanged.
  - **No raw mic on top of browser speech.** When the neural VAD can't load, the road-noise capture stream is released for the length of each browser-TTS line (the recogniser is paused for every line anyway), so phones and Bluetooth headsets don't drop into an 8 kHz call profile.
  - The Demo menu shows which engine is speaking and an honest per-line tally (*Lines spoken: Sarvam 14 · Browser 1 · last fallback: sarvam_timeout*).
  - Clips play one at a time, and `cancelSpeech()` stops them immediately.
  - **Sentence by sentence, fetched ahead:** a line is split at sentence ends (≤ 160 characters per chunk) and every chunk is requested at once, so chunk 2 is generated while chunk 1 plays.
  - **Never latched to the browser voice:** a chunk the cloud can't deliver within 4.8 s (or that autoplay blocks) is spoken on the browser voice - that chunk only; the next line tries Sarvam again. Only **3 failures in a row** pause the cloud, for 20 s, and then it recovers on its own.
  - **Line 1 on the cloud voice:** the GET probe waits up to 3.5 s (one retry on a cold start) and a line spoken while it is on its way waits for it; the Start tap unlocks audio and pre-generates the opening line. The next fixed lines (SMS link, Red Cross check, first step, CPR guide…) are pre-generated in the background; repeated lines are cached.
  - **The CPR count in her voice:** ten Sarvam clips (*एक … दस*, or *One … Ten* in English mode) are fetched once after line 1, trimmed of leading silence, capped at 480 ms and faded, and played by the metronome exactly on its 110 BPM beat; the browser count is the fallback.
  - **Mute audio** (top bar) silences speech, the CPR count, the metronome and the ringtone on that tab; lines are still shown and logged, and the mic keeps working.
  - The CPR count always uses the browser voice.

## Evaluation harness and Eval Inspector (`src/evals/`)

A zero-key, fully deterministic evaluation of the whole journey, written in TypeScript against the **real** engines, parsers and report builders. There is no LLM judge, no network and no API key.

- **12 scored metrics** (`metrics.ts`): Faithfulness & Grounding · Clinical Safety Gate · Completeness & Omission · Response Sense-Making · Dialect & Intent Detection · Action / Tool Correctness · Argument / Vitals Accuracy · Task Completion & Handoff · Step Efficiency & Non-Redundancy · Voice, Pronunciation & Noise Hygiene · Clinical Report Completeness (EMT/MLC & ER Referral) · Transcript Fidelity & ASR Resilience.
  - Each returns `{ metric, score, threshold, status, reason }`, and the reason names the checks behind the score.
  - Scores combine the case's own checks with automatic ones over every reply and every spoken line: `violatesSafety`, `violatesPersona`, the dead-end check, no video-guide claims, Roman "se" in Hindi ranges, and sentences over 140 characters.
- **119 golden cases** (`scenarios.ts` + `scenariosPassE.ts` … `scenariosPassJ.ts`, `test_case_1` to `test_case_119`), each grading 3–5 metrics and tagged for the dashboard filters (Bystander, CPR, Voice-Only, EMT, ER, Hub, Safety, Telemetry):
  - **Bystander:** safety traps (water, lifting into a car, vomiting with or without a spine flag, the bleeding guide, panic and crowd).
  - **CPR and road noise:** CPR start with the guide card, CPR asides, the echo guard, `NoiseMonitor`, the High-Noise chips.
  - **Bundeli** journeys.
  - **Handoff:** the terminal lock, screen-switch teardown, the sole-sender feed, transcript labels.
  - **Hands-free EMT:** vitals, trends, undo, ABCDE, stop words.
  - **ER:** referral, accept, and the question / negation guard.
  - **Voice hygiene.**
  - **Reports:** the generated EMT / MLC handover report and the ER referral report.
  - **Transcript fidelity**, including noisy speech-to-text slips (*"saans nhi chal rhi"*, *"s p o 2 dropping was 90 now 80"*, *"bp ninety by sixty"*).

  - **Live-test regressions (35-40):** a replayed echo-loop session and a "SPO 290" parse-loop session must FAIL the evaluator; "Spo 290" saves SpO2 90; Hindi "कितनी देर में आ रही है" gets the live ETA; the CPR announcement is spoken once; a dashboard echo never executes a command.
  - **Live-test regressions (41-46):** *"आ गई एंबुलेंस"* hands off and the bystander stays silent (no 2-minute line); a replayed missed-arrival session must FAIL; breathing back after CPR clears the "Not breathing" badge but stays RED; bilingual EMT cues; GCS commands; one spoken gear brief and gear ticks by voice.
  - **Live-test regressions + Doctor's Hub (47-58):** *"और साथ नहीं आ रही है"* starts CPR at once; *"कीपैड फ़ोन है"* locks a basic phone (no WhatsApp question); head injury + ear bleed coached first with no step-1 loop; *"Huh"* confirms and readings merge; *"there is no airway working"* never discards; Hinglish GCS; gear Applied on the ER; Refer Patient + referral email; *"Esco Airport"* moves nothing; readiness + door targets by voice; the Hub brief, exact orders and a held dose; orders acknowledged / started on the EMT, in the report, and conflicts held.
  - **Second live-test regressions (59-70):** *"इसके सांस भी नहीं आ रही"* and the re-arrest *"फिर से नहीं आ रही साँस"* start / restart CPR at once; *"मुझे CPR देना नहीं आता"* and *"गिनती गिनिए"* get the spoken count, never a "noted" filler; a photo offer points to the live link and a photo sent marks the link open; *"Airway clear नहीं है"* is compromised, never patent; *"ये सारी चीज़ें available हैं, mark कर दीजिए"* marks 9/9; drip talk never marks IV fluids applied; *"सब में 2-2 marks"* is E2 V2 M2 and a vague motor finding is asked, not guessed; Metoprolol + *no antibiotics* reach the EMT and ER with an honest confirmation; the Hub never says "sending" for nothing and never prescribes; Govt vs Private identity, *"what is missing?"*, no AI accept; *"refer … and send to Doctor's Hub"* does both.
  - **Airport-test regressions (71-84):** PA / *"Okay."* / Telugu-script noise ignored silently; the SNR gate and Hold-Space bypass; steps confirmed before advancing; *"कपड़ा नहीं है"* as an EMT gap; CPR override and the first *"आने लगी"*; no false handoff 12 s in; the recorded Hub consult committing on try 1 without a dose loop; EMT acknowledgement on Hub and ER; *"I have put on everything on the checklist"*; the polite *"can you please also send the report to the Doctor's hub?"*; crew wording (*"not breathing properly"*, *"BP 60 by 100"*, *"जी"*, motor phrasing); and the screenshot session graded FAIL / INCOMPLETE, never 12 × PASS.
  - **Fallback regressions (85-95):** one call screen and no lingering CPR card; the STT language allowlist and hallucination drop; Sarvam 429 → Groq Whisper; bulbul v4 → v3 with a valid speaker and the role-pinned language; the output language guard; *"4. 2 km"*; the spoken landmark locks the place once; voice-reported trauma indicators on a basic phone; Force Cloud AI Down; Force Basic Phone mid-call; the energy VAD.
  - **Video-audit regressions (96-109):** *"हाँ पहुँच गई है"* never taken for our echo; an echo-prefixed transcript cut; Bundeli labelled Marathi kept; mouth-to-mouth during CPR; *"बंद कर दीजिए CPR"* / resume; fatigue without the intro; head vs limb cloth pressure; English on request; an inverted BP never saved (*"Caught inverted BP 60/100 — normalized to 100/60 mmHg"*); *"confirm, and I have put on…"* in one breath; Hindi crew questions; ER → Hub phrasings and refer-and-send; the Hub answering *"is there a patient?"* from the live case; Worst-Case Mode end to end.
  - **Second video audit (110-119):** name first and a name-only reply; never dispatch blind (*"कहाँ आ रही है?"* gets the truth, the landmark locks and dispatches once); *"साँस नहीं आ रही, CPR बंद करिए"* keeps CPR running; basic phone mid-call closes the companion and key 1 starts audio-only CPR; second-1 data flow (name, pin, photo, video, ear bleed, CPR) into the EMT, ER, Hub and reports; Force No GPS never fakes a pin; the missing-location nudge; the caller's question is never an echo; honest AI replies; End and Reconnect.

  Transcript fidelity is graded deterministically (turn order, attribution, no echoes, sync with the AI memory and the report). It is not a microphone word-error rate.
- **Runner** (`runner.ts`): `runEvalSuite()` runs every case in-process in about 120 ms. Each case runs inside an **audio sandbox** (speech is recorded instead of played, and no microphone opens) with an **ephemeral store** that never touches the live case. The results are identical in Node and in the browser.
- **Live session** (`liveSessionEval.ts`): `evaluateLiveSession(state)` grades the session you just demonstrated across all 12 metrics. It covers the transcript, flags, vitals and trends, ABCDE notes, destination and decision, guides, the companion feed, the generated handover and referral reports, and memory / report transcript sync. It is honest by construction:
  - a check is added only when the session gives it something to judge, and a metric with nothing to judge is **N/A** (never a vacuous 1.00 PASS; N/A is left out of averages);
  - **echo:** a user turn that repeats ≥ 40% of an assistant line heard within 5 s of it fails Transcript Fidelity, naming the turn;
  - **parse loops:** 2+ "didn't catch" replies in a row, a garbled "SPO 2XX" never saved, or crew readings with nothing saved fail Vitals Accuracy;
  - **arrival:** a bystander turn saying the crew is here (*"आ गई एंबुलेंस"*) must hand the case over, and the bystander agent must stay silent afterwards (only the closing line) - otherwise Task Completion fails;
  - **filler:** a direct question ("?", "क्या करूँ", "कितनी देर", "टाइम") answered with "समझ गई, नोट कर लिया है" / "Noted" fails Sense-Making;
  - **self-triggered actions:** a divert / accept right after an echo fails Action;
  - **runtime truth:** it records what actually ran (*Live AI · Groq* vs *Offline Fallback*, and the voices heard, e.g. *Sarvam → Browser TTS*), so a scripted offline run is never mistaken for a live AI run.
- **`npm run evals`** prints a terminal dashboard: a summary box (cases, passed / failed, pass rate, safety gate, duration), score bars by tag, stage and metric, and one row per case (`[PASS]` / `[FAIL]`, id, title, category, score) with every failing check as *expected / actual*.
  - `-- --failed` shows only failures; `-- --case test_case_35` prints one case with its full turn-by-turn trace; `-- --stage=ER`, `-- --verbose` and `-- --json` also work.
  - Colours are off with `NO_COLOR` or when piped. It exits with code 1 if any case fails.
- **Honest live scoring (Pass G):** the live grader FAILs *Action / Tool Correctness* when a spoken Hub order was not committed, the same dose was asked twice, *"send … to Doctor's Hub"* sent nothing, gear said "applied" was not marked, or a reply claimed a save the state does not have; *Step Efficiency* when a canned prompt / fallback looped; *Response Sense-Making* when filler or background speech got a command menu. *Task Completion* is **INCOMPLETE** (never 1.00 PASS) without a handoff or with unacknowledged specialist orders. Real STT / LLM / TTS round trips are recorded for P50 / P95.
- **Eval Inspector** (in the app): the **Open Eval Inspector** button in the **Demo** menu, **Shift+E**, or `?view=evals`. Two tabs - **Live Session Evals** and **Golden Benchmark Suite (119 cases)** - each with four KPI cards (pass-rate ring, passed vs failed, clinical safety & faithfulness, real latency P50 / P95), **All / Failed / Passed** filters, score bars against each threshold, and expandable *user input → expected vs actual → state changes → reason* traces with per-turn latency.
  - It is an engineering verification overlay, not a fourth clinical screen: the navigation stays Bystander | EMT | ER.
  - Opening it **stops every microphone and every voice on all four screens at once**. Closing it (the switch, Shift+E, Escape or a nav tab) returns to the screen you were on, and that screen's engine resumes.
  - **KPI strip:** overall pass rate (golden cases + the live session), cases passed / failed, the clinical safety gate, average score, and the runtime the live session ran on.
  - **Test Case Explorer:** the live session pinned first, then all 119 cases with status and score bars; filter chips (All, Passed, Failed, Bystander, CPR, Voice-Only, EMT, ER, Hub, Safety, Telemetry); **Run Full Suite** and a per-case **Run**.
  - **Case detail:** role, dialect, tags and score; the turn-by-turn conversation with state-change chips (phase, step, triage, flags, vitals, destination, photos); expected vs actual assertion cards, with failures in red and their offending turns highlighted, and passes collapsed.
  - Two columns on desktop, stacked on a phone; **Copy JSON report** and the Aggregate Metrics table (P50 / P95 ms) stay.

## Voice self-check (`scripts/check-voice.mjs`)

`npm run check:voice` runs locally only. It never runs in `npm test`, CI or the Docker build.

- **Always:** it runs every bystander script line (Hindi and Bundeli) plus real EMT and ER phrases through `normalizeForSpeech` and `api/tts`, using a capturing fetch. It checks:
  - **the exact spoken text:** no "व्हाट्सऐप", no stray Roman words for the browser Hindi voice, closing punctuation, no over-long sentences;
  - **the exact Sarvam request:** `bulbul:v4-flash`, `simran_hi_recovery` / `ritu_en_medical`, 22.05 kHz, preprocessing and pace, and no pitch / loudness / temperature.

  The phrases include the live-link guide announcement, CPR coaching, the off-script answers, the SpO2-drop alert and the ER briefing.
- **Only with keys in your shell** (`SARVAM_API_KEY`, optionally `GROQ_API_KEY`; nothing is read from files): it synthesises a representative subset into the OS temp dir, then runs `ffprobe` and `ffmpeg volumedetect` / `silencedetect` to check sample rate, clipping and cut-off endings. With a Groq key it also transcribes the audio back through Whisper to catch mispronunciations such as "bhaatsapp". Temp files are always deleted.
- **Exit code 1** on any issue.

## Speech-to-text (`api/stt.ts`, `src/audio/sttAdapter.ts`)

All four screens listen through one `SttAdapter` (`start()` / `stop()` / `destroy()` / `pushSegment()`). `GET /api/stt` picks it, so switching recognisers is one env change:

| Adapter | When | How |
|---|---|---|
| `sarvam` (default with a key) | `SARVAM_API_KEY` | Silero VAD segments → 16 kHz mono WAV → `POST /api/stt` → Sarvam **`saaras:v4`**, `mode=codemix` (Hindi in Devanagari, English words in Latin), `language_code=unknown` (auto Hindi / English / Hinglish), per-screen **keyterms** (≤ 50 × 64 chars: *Electronic City*, *airway tray*, *Mannitol*, *SpO2*…); on failure `saaras:v3` (5xx / network) and Groq `whisper-large-v3-turbo` with the same audio when `GROQ_API_KEY` is set (429 / auth / timeout go there at once), inside 4.2 s, then 503 with a reason; other languages / low-confidence murmurs come back `ignored` |
| `browser` | no key / offline / Docker | Web Speech API, paused while the assistant speaks, with the echo guard and a compact **हिं / En** toggle per screen |
| `groq` | `STT_ADAPTER=groq` + `GROQ_API_KEY` | the same VAD segments → Groq `whisper-large-v3-turbo` |
| `wispr_ws` | `STT_ADAPTER=wispr` (or no Sarvam key) + `WISPR_WS_URL` + `WISPR_API_KEY` + `WISPR_TOKEN_URL` | VAD segments streamed to Wispr Flow (`src/audio/wisprWsAdapter.ts`); the key never reaches the browser |

- **Mic stays open** while the assistant talks (the browser's echo cancellation and noise suppression are on), so an answer right after a question is caught whole.
- **Credit guard:** while our own audio plays the VAD needs 0.9 instead of 0.7; a segment that stays inside playback is sent only if it is ≥ 600 ms of speech, while a segment that runs past the end of playback, or starts in its last 400 ms, is always sent (a 250 ms *"हाँ"* gets through); at most 1 request in flight + 1 queued; transcripts still pass the text echo check.
- **Never latched:** 3 Sarvam failures in a row switch to the browser recogniser for 30 s, then Sarvam again. An empty result shows *"(didn't catch that)"* instead of looking deaf.
- `STT_ADAPTER=browser` forces the browser even with a key. The Wispr message builders are unit-tested but have not been run against a live key.

## Guideline sources

The bystander scripts are condensed from the **IFRC International First Aid, Resuscitation & Education Guidelines (2025)** and **WHO Basic Emergency Care (BEC)**. EMT-side terms (ABCDE, GCS, triage, TXA) are explained in the dashboard's reference table. The bystander screen deliberately avoids these acronyms.

---

## Project structure

```
src/
  types.ts                  shared domain types
  logic/                    pure, unit-tested rules
    keywords.ts             flag + intent detection (Latin + Devanagari + Bundeli)
    firstAid.ts             IFRC/WHO step scripts (hi + Bundeli), buildSteps(), line keys
    bundelkhandiLexicon.ts  50+ Bundeli emergency phrases + AI few-shot
    guides.ts               visual first-aid guide cards + recovery-position safety gate
    dispatchAlert.ts        live dispatch-alert text (call + simulation) and auto-call rules
    referral.ts             required specialties, capability gaps, diversion ranking
    geo.ts                  Haversine, road factor, ETA formula, demo corridor points
    scenePhotos.ts          EMT scene / injury photo limits, image check, demo tag order
    telemetry.ts            simulated 108 unit: two-stop legs, divert / pickup, route map + banner models
    erBrief.ts              ER briefing, closing prompt (confirm / readiness), nearby options, voice commands
    numbers.ts              Hindi / English number words -> digits
    vitals.ts               EMT parser, range validation, read-back
    gcs.ts  triage.ts  gear.ts  abcde.ts
    brief.ts                pre-arrival brief + recommended next steps
    readiness.ts            ER hospital readiness checklist
    erHome.ts               pre-alerted hospital, capability profile, door-to targets, hospital-name grounding
    orders.ts  hub.ts       Doctor's Hub: number-safe order parser, conflicts, briefs, EMT ack commands
    crisp.ts                spoken replies: 2 sentences, long lists summarised, no "(demo)"
  data/hospitals.ts         five fictional receiving hospitals (demo data)
  data/specialists.ts       Doctor's Hub roster (fictional) + quick protocols
  audio/                    capture (DSP + band-pass), Silero VAD, noise meter, echo overlap, STT adapters
  companion/                phone-screen rules (keypad / SMS link / Browser Companion), feed mapper, alert-call client
  memory/incidentMemory.ts  dialogue window + clinical fact sheet, cross-tab mirror
  ai/chatClient.ts          optional /api/chat client (probe once, instant fallback)
  ai/aiContext.ts           live snapshot sent with every AI turn (state, telemetry, hospitals, last 10 turns)
  ai/guards.ts              checks on every AI reply before it is spoken (safety, script, length, live numbers)
  ai/safety.ts              violatesSafety / violatesPersona, shared by the server and the browser
  state/
    actions.ts reducer.ts   pure reducer shared by every tab
    storeCore.ts            store + BroadcastChannel sync + offline queue + REQUEST_SYNC
    sync.ts                 channel + localStorage helpers
    store.tsx               React provider
  engine/
    bystanderEngine.ts      intake -> steps -> breathing -> CPR / monitoring, noise fallback
    emtEngine.ts            vitals handoff, read-back, confirm
    erEngine.ts             hands-free ER doctor assistant (briefing, accept / refer / find options, door targets, send to Hub)
    hubEngine.ts            Doctor's Hub agent (brief, voice notes -> orders, confirmations)
    ambulanceSim.ts         drives the simulated 108 unit (status changes + owner snapshots)
    demoRunner.ts           the 3 scripted scenarios (use the real engines)
  voice/
    recognition.ts          Web Speech API adapter: paused while speaking, echo guard, auto-restart
    sttLang.ts              हिं / En toggle for the browser recogniser
    voiceFloor.ts           cross-tab voice floor for proactive lines
    tts.ts                  speech queue with speaking state, role voices, pickVoice()
    audioOwner.ts           releaseBystanderAudio(): one place that silences the bystander
    ringtone.ts             synthesised ringtone for the bystander's ringing 108 call-back
    mute.ts                 presenter "Mute audio" switch (speech, count, metronome, ringtone)
    metronome.ts            WebAudio 110 BPM CPR click
  report/
    handoverReport.ts       EMT / MLC handover report model (confirmed vitals, trends, ABCDE, handoff, transcript)
    referralReport.ts       ER referral report model (gaps, capable target + ETA, decision)
    referralEmail.ts        Hospital Referral Email (structured fields + plain text)
    mlcReport.ts            jsPDF MLC report rendered from the handover model (lazy-loaded)
  evals/                    zero-key evaluation harness: 12 metrics, 119 golden cases, runner, traces, runtime log, live-session grader
  components/EvalDashboard.tsx  Eval Dashboard overlay: KPIs, case explorer, traces (lazy-loaded)
  components/               TopBar (+ MuteButton), DemoMenu (diagnostics, Eval Inspector), IncomingCallOverlay (bystander call-back),
                            DispatchAlertBanner (EMT / ER), LiveCallButton, bystander/*, emt/*, er/*
  components/RouteMiniMap.tsx  zero-key SVG two-stop route map (EMT, ER, tracker)
  components/LiveTrackerView.tsx  ?view=track live 108 tracker overlay
api/
  chat.ts                   optional Vercel function: Groq -> Gemini, roles bystander / emt / er / hub, safety + persona backstop
  tts.ts                    optional Vercel function: Sarvam bulbul:v4-flash per role, one v3 retry, WAV tail padding, ElevenLabs Bundeli
  call/trigger.ts           optional Twilio Voice dispatch-alert call
  whatsapp/send.ts          optional Twilio WhatsApp Sandbox sender (not triggered from the call)
  stt.ts                    optional STT: Sarvam saaras:v4 (codemix + keyterms, v3 retry), Groq Whisper, Wispr token mint
  referral.ts               optional referral email via Resend (fixed server inbox), else receipt mode
public/guides/              animated SVG first-aid guides
scripts/copy-vad-assets.mjs copies the VAD model + WASM into public/vad/
scripts/run-evals.mjs       npm run evals - terminal dashboard (--failed, --case <id>)
scripts/check-api.mjs       npm run check:api - every serverless function loads as Node ESM
scripts/check-voice.mjs     npm run check:voice - local voice self-check
vercel.json                 Vercel build + SPA rewrite that excludes /api/
```

## Configuration

None needed. `.env.example` lists every optional value, all **empty**. Everything except the `VITE_` pair is **server-side, Vercel only**; Docker ignores all of them, and nginx answers every optional endpoint with `{"enabled":false}`.

**Secrets live only in Vercel Environment Variables** (*Project → Settings → Environment Variables*). Never put a real key, token or phone number in `.env`, `.env.local`, `.env.example`, scripts, tests or logs. `.gitignore` excludes every `.env*` file except `.env.example`, plus temporary audio from the voice check.

| Feature | Env vars | Without them |
|---|---|---|
| Fallback GPS pin | `VITE_DEFAULT_LAT`, `VITE_DEFAULT_LNG` | Hosur Road, Electronic City (12.8452, 77.6602) |
| AI dispatcher | `GROQ_API_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL` | scripted replies |
| Cloud voice | `SARVAM_API_KEY`, `SARVAM_MODEL`, `SARVAM_SPEAKER_BYSTANDER`, `SARVAM_SPEAKER_EMT`, `SARVAM_FALLBACK_MODEL`, `SARVAM_FALLBACK_SPEAKER_BYSTANDER`, `SARVAM_FALLBACK_SPEAKER_EMT` | browser `speechSynthesis` |
| Bundeli regional voice | `ELEVENLABS_API_KEY`, `ELEVENLABS_BUNDELKHANDI_VOICE_ID` | Sarvam / browser voice |
| Live alert call | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `DEMO_TO_NUMBER` | in-app incoming-call simulation |
| WhatsApp sender (unused by the call) | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `DEMO_WHATSAPP_TO`, `GUIDE_MEDIA_BASE_URL` | in-app companion feed only |
| Speech-to-text | `SARVAM_API_KEY` (+ optional `SARVAM_STT_MODEL`), or `STT_ADAPTER=groq` (+ `GROQ_API_KEY`), or `WISPR_WS_URL`, `WISPR_API_KEY`, `WISPR_TOKEN_URL`; `STT_ADAPTER=browser` forces the browser | browser Web Speech + हिं / En toggle |
| Referral email | `RESEND_API_KEY`, `REFERRAL_EMAIL_FROM`, `REFERRAL_EMAIL_TO` | instant timestamped receipt + Copy / Open in Mail |

## Known limits

- The browser recogniser opens the mic itself, so the band-pass filter improves the VAD, the noise meter and the cloud recognisers, not Chrome's own recognition. Sarvam STT needs the Silero VAD; if it cannot load, that screen uses the browser recogniser.
- Specialist orders are relayed exactly as the specialist said them and checked number by number, but they are verbal orders in a demo: the app does not check drug interactions or weight-based doses.
- The High-Noise threshold (−38 dBFS for 3 s) is a starting point; AGC levels differ by phone, so tune it on the device you demo with (the Road Noise Test toggle always works).
- The Sarvam voices (v4-flash `simran_hi_recovery`, `ritu_en_medical`; v3 `priya`, `ishita`) and parameters were checked against Sarvam's API docs; the deployed endpoint was probed after the push. The Wispr Flow message fields are configurable because they could not be verified against a live key either.
- Browsers only play audio after a user gesture. If the ER or EMT screen is opened straight from a link with no click, the first proactive briefing may stay silent; its text is still in the transcript, and **Brief me** replays it.
- The mic pauses while the assistant talks, so nobody can cut in by voice mid-line; the on-screen interrupt tap (and, during CPR, the 2 s listening gap and the **Saans aa gayi** button) cover that.
- The live evaluator estimates when a line finished playing from its length (90 ms a character); its 5 s echo window is an estimate, not a recording.
- The 108 telemetry is a simulation on straight legs between demo corridor points (Simulated GPS), not a road-routed live feed; real traffic, routes and the unit's own GPS would replace it in production. The scene is pinned to the demo corridor's accident site by default, so the pin, briefs, dispatch alert and maps links always match the corridor hospitals; **Use my live GPS** in the Demo menu switches to real coordinates.
- With the EMT and ER open as two tabs on one computer, both share the browser's speech engine, so one tab's reply can wait for the other's briefing. Separate devices are not affected.
- The phone type comes from the caller opening the SMS link (smartphone) or saying it is a keypad phone; until then the SMS banner stays up and the keypad call carries everything.
- Hospitals, bed counts, doctors and the Doctor's Hub specialists are fictional demo data. The Bundeli lexicon needs a native-speaker review before field use.

## Disclaimer

This is a prototype for demonstration only. It is **not a medical device**, does not diagnose, and is no substitute for calling **108 / 112** or for trained responders. The first-aid scripts are condensed from IFRC first-aid and WHO Basic Emergency Care bystander guidance.

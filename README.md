# GoldenHour Voice

**108 Road-Accident Voice Helper · Live Ambulance & ER Sync.**
A bystander talks to a WhatsApp-style "108 GoldenHour Bot" in Hindi, Hinglish or Bundelkhandi. The bot coaches them through simple Red Cross first-aid steps, one at a time (see [Guideline sources](#guideline-sources)). Everything syncs live across three screens in separate tabs: **Bystander WhatsApp**, the **EMT Dashboard**, and the hospital's **ER Trauma Bay**.

> Runs **100% in the browser**. No backend, no API keys, no `.env` required, and the Docker image never needs one.
> It never diagnoses. It only gives IFRC / WHO BEC bystander steps, and every calculation (flags, vitals, GCS, triage, ER pre-alert) is plain deterministic code, not an LLM.
> An **optional** Groq / Gemini layer can phrase replies to off-script speech when deployed on Vercel with a key. Without it, the app behaves exactly the same, with scripted replies. See [Optional AI conversation layer](#optional-ai-conversation-layer-vercel).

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
npm test           # 116 unit + flow tests (keywords, step phrases, intents, memory, AI-every-turn + fallback + advanceStep/startSteps + safety, api/chat, api/tts, vitals, GCS, triage, ER alert, sync, PDF)
```
Requires Node 18+.
</details>

The Docker image is a multi-stage build. `node:22-alpine` builds the Vite bundle, then `nginx:1.27-alpine` serves it on port 3000 with SPA fallback and gzip. The build uses `npm install` rather than `npm ci`, so lockfile differences between npm versions can't break it.

---

## Try it in 60 seconds (no mic needed): Demo Mode

Click **Demo ▾** in the top bar:

| Scenario | What happens |
|---|---|
| **1. Bleeding Biker** | Starts an emergency with a fallback GPS pin, then feeds the Bundelkhandi line *"biker behosh hai, helmet pehna hai, kaan se khoon aa raha hai, mora ke lohu beh rao"*. It detects `unconscious`, `helmet_on`, `suspected_head_injury` and `severe_bleeding`, and the **ER pre-alert fires automatically**. It then sends a photo, steps through first aid with "ho gaya", and confirms breathing. Then it switches to the EMT view, taps **Arrived**, and speaks the handoff *"Collar on, SpO2 nabbe, BP 95 by 60, RR 28, eyes open to pain, incomprehensible sounds, withdraws from pain"* followed by **confirm**. Result: **GCS 8/15, Triage RED**. |
| **2. CPR Mode** | *"Saans nahi chal rahi, CPR nahi aata"* sets `not_breathing`. The pinned card grows to half the screen, a 110 BPM WebAudio metronome starts, and the bot counts "ek, do, teen…" in a loop. Tap **Saans aa gayi** to stop. |
| **3. Noisy Highway** | A silence plus low-confidence speech (0.34) triggers the noise fallback: *"Shor zyada hai… sirf haan ya na boliye"*. Huge **HAAN / NA** buttons appear in the bot bubble and on the pinned card. |

Also in the menu:
- **Simulate blurry photo:** the next photo shows *"Photo saaf nahi"* and guidance continues by voice.
- **Simulate offline:** the sync dot turns amber **"Queued"** and updates are saved to `localStorage`. Turn it off and they sync automatically. Turning your Wi-Fi off does the same, because the app also watches `navigator.onLine`.
- **Send sample crash photo** and **Reset case (all tabs)**.

**One-click links:** `http://localhost:3000/?demo=bleeding_biker` (also `cpr_mode` and `noisy_highway`) starts a scenario on load. `?view=emt` opens the EMT dashboard and `?view=er` opens the ER Trauma Bay. With both, e.g. `?demo=bleeding_biker&view=er`, the demo runs while that tab stays on the chosen screen. Browsers may keep demo speech silent until you've clicked the page once. The visuals and logic still run.

**Best demo setup:** open three tabs: **Bystander WhatsApp**, **EMT Dashboard** and **ER Trauma Bay** (`?view=er`). Run a demo in the first one and watch the other two fill in. The dashboard fills in live through `BroadcastChannel('goldenhour-sync')`. A tab opened *after* the emergency started also catches up straight away: it loads the last case from `localStorage`, then sends a `REQUEST_SYNC` ping that live tabs answer with a full snapshot.

---

## Testing with your real voice (Chrome)

1. Use **desktop Chrome or Edge**. The Web Speech API isn't available in Firefox, and Safari support is partial.
2. Open `http://localhost:3000`. The microphone and location APIs need a secure context, and `localhost` counts as one. On another device, serve the app over HTTPS.
3. In the WhatsApp chat, tap the green **Start Live Voice & Share GPS** button and allow **microphone** and **location**. If location is denied, the pin falls back to Bhopal (23.2599, 77.4126).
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
   - Chrome may return Devanagari (खून बह रहा है). Both scripts are matched.
5. **EMT mic is `en-IN`** (EMT Dashboard → mic button). Say the handoff in English or Hinglish, listen for the read-back (*"SpO2 90, BP 95 by 60, confirm?"*), then say **"confirm"** or **"haan"**.
   - *Heartbeat / heart rate / dil ki dhadkan 90* → HR.
   - GCS can be spoken naturally: *eyes open to pain / dard par aankh* (E2), *aankh nahi khul rahi* (E1), *karah raha* (V2), *bol nahi raha* (V1), *haath hila raha* (M6), *haath nahi chal raha* (M1), or shorthand *E2 V2 M4*.
   - After saving, the bot says what WHO ABCDE still needs, e.g. *"Saved. Still need: Airway, RR, and GCS."*
   - Spoken output reads *100–120* as "100 to 120" (never "minus") and spells out S P O 2, B P and G C S, using a Google English voice at 1.08. You can also type into the test box under the mic. If nothing parses, an inline helper shows an example phrase to try.
6. **No echo:** recognition pauses while the app is speaking, ignores anything heard within 300 ms after speech ends, and then resumes automatically.
7. For Hindi spoken output, install or enable a Hindi (India) voice. Chrome ships "Google हिन्दी". Without one, the app reads the romanised text with an English (India) voice.

---

## What's inside

### Bystander WhatsApp (390 px mobile frame)
- Opens as the WhatsApp chat the bystander gets after calling 108: an incoming bot message plus a native green **Start Live Voice & Share GPS** button
- Green **108 GoldenHour Bot · Emergency Voice Helper** header (no medical acronyms on the bystander screen), where the native **phone icon = Call 108**, and an **AI call 00:42 · GPS OK** strip with a live timer
- **Pinned Red Cross card**, max 180 px. It shows one step at a time and only moves on when the bystander says *"ho gaya"* / *"kar diya"* / *"next"* or taps it. There is no timer. In CPR it expands to 50 % height with a pulsing 110 BPM beat counter.
- Detected-flag chips, a WhatsApp thread with `#DCF8C6` bubbles for the bystander, white bot bubbles with a grey English subtitle, and GPS and photo media bubbles
- **Native-style bottom bar, voice only:** a camera icon and a read-only status pill on the left, and a 96 px WhatsApp-green mic on the right. There is no text box.
- **Monitoring** reminds the bystander by voice every 60 s, and the pinned card shows the timer, so the chat isn't spammed

### First-aid logic (deterministic)
| Keyword (Hindi / Hinglish / Bundelkhandi / Devanagari) | Flag |
|---|---|
| behosh, hosh nahi | `unconscious` |
| helmet pehna | `helmet_on` |
| khoon beh raha, lohu beh rao, mora ke lohu beh rao | `severe_bleeding` |
| gardan, kamar mein dard | `suspected_spine` |
| haddi tooti, ghutna, tedha / tedhi (+ घुटना, टेढ़ा) | `suspected_fracture` |
| saans nahi | `not_breathing` |
| chhaati mein dard | `chest_pain` |
| sar/sir fat, kaan se/mein khoon, ear se khoon, naak se khoon, head injury, sir mein chot (+ Devanagari) | `suspected_head_injury` |

Steps are 12 words max and play one at a time: (1) watch traffic → (2) keep the helmet on *(if helmet_on)* → (2b) *"Kaan-naak se khoon mat rokiye, kapda mat thoosiye. Sir-gardan mat hilaaiye."* *(if suspected_head_injury)* → (3) don't move the neck or lift by the legs *(always)* → (4) press cloth on the bleeding, never pull stuck objects *(if severe_bleeding)* → (5) no water *(always)* → (6) watch the chest for 10 s and ask about breathing *(always)*. If nothing matched, the bot asks *"Kya khoon beh raha hai?"*.

**Noise:** `confidence === 0` is treated as unknown (a Chrome quirk). Confidence above 0 but below 0.6, or two silences in a row, triggers the HAAN / NA fallback.

### EMT Dashboard (1024 px+)
- **Status bar:** triage badge (RED / YELLOW / GREEN, or grey **STANDBY** with no case), **Arrived**, a **Walking** toggle, the **ER Pre-Alert** button / pill, and four countdowns. TXA runs from the crash clock + 3 h. Doctor (5 m), Blood (15 m) and CT (30 m) start when you tap Arrived.
- **Left panel:** GPS card with a Navigate link, a **Media** card (WhatsApp photos plus **+ Add Ambulance Photo**, which uses the same compression and is tagged *EMT photo*; these sync live to the ER Trauma Bay and the MLC PDF but never appear in the bystander's chat) with a lightbox, flag chips, and an auto-built **gear prep checklist**:

  | Flag | Gear |
  |---|---|
  | `suspected_spine` | Cervical collar, Spine board |
  | `suspected_fracture` | Air splint |
  | `severe_bleeding` | Tourniquet, IV fluids |
  | `not_breathing` | BVM, AED |
  | `suspected_head_injury` | Cervical collar, Spine board, Suction unit |

- **Pre-Arrival Brief & Recommended Next Steps:** a live plain-English summary (location, flags, breathing, media, vitals). It also gives a deterministic checklist by flag and vital, e.g. head injury → *"Suspect basilar skull fracture: do NOT pack ear/nose, apply C-collar, maintain SpO2 ≥ 94%, pre-alert ER for urgent CT Head"*.
- **Right panel:** five fixed **WHO ABCDE** rows, the EMT mic, the **GCS E/V/M** breakdown (e.g. *GCS 8/15*), alert chips (`GCS ≤ 8`, `SpO2 < 94`, `SBP < 90`), a live transcript, and **Export MLC Report**.
- **Clinical Terms & Timers Reference** table at the bottom: triage levels, the TXA / Doctor / Blood / CT timers, ABCDE and GCS. Its footer cites the guideline sources (IFRC 2025, WHO BEC).
- **MLC PDF (jsPDF):** timestamp, GPS, ER pre-alert, pre-arrival brief and next steps, transcript (Devanagari transliterated), flags, vitals, GCS, triage with reasons, the first-aid steps given with times, and scene photos.

### ER Trauma Bay (`?view=er`)
- **ER pre-alert:** the EMT can send it manually. It is also sent **automatically** when triage hits RED or the case has `suspected_head_injury` or `not_breathing`. The auto-alert is computed inside the pure reducer, so every tab derives the same alert at the same moment, with no duplicates. The EMT sees **"ER Pre-Alert Sent · Trauma Bay Notified"** and can adjust the estimated ETA by ±5 min.
- **Incoming banner:** triage, case ID, live ETA countdown, and a **PRE-ALERT ACTIVE** badge with the reasons
- Pre-arrival brief, confirmed-only ABCDE, GCS, alerts and WhatsApp photos
- **Hospital readiness checklist**, built from the case: trauma team / surgeon standby, O-neg release, TXA, CT Head slot, airway / intubation tray, defib, CT C-spine, X-ray, ECG. It sits next to the Doctor (5 m), Blood (15 m) and CT (30 m) door-to timers.

### Plain-code calculations (never an LLM)
- **Number words:** Indian-English and Hindi numbers are converted to digits (*nabbe* → 90, *sau* → 100, *assii* → 80, *ninety five* → 95, *ek sau bees* → 120).
- **Ranges:** SpO2 50–100, SBP 40–250, RR 0–60. An out-of-range value gets the spoken reply *"Dobara boliye"* and is **not saved**.
- **Read-back:** in-range values are read back and stay **grey (unconfirmed)** until "confirm" or "haan". Only confirmed values affect triage.
- **GCS:** E + V + M (e.g. E2 + V2 + M4 = 8)
- **Triage:** **RED** if RR > 30, GCS ≤ 8 or SBP < 90. Otherwise **GREEN** if Walking is on, else **YELLOW**.

---

## Incident memory (`src/memory/incidentMemory.ts`)

Each active case has a two-tier memory, derived from the synced store with pure functions:

| Tier | Contents |
|---|---|
| `dialogueWindow` | The last **10** turns across bystander, bot and EMT, with timestamps |
| `clinicalFactSheet` | Active flags, first-aid steps **completed / current / remaining**, breathing status, **confirmed** ABCDE vitals only, GCS (E/V/M), triage (or STANDBY), ER pre-alert status and ETA |

- `buildMemoryContext(state)` returns a compact JSON string, at most 2 KB; the oldest dialogue turns are dropped first. That string is what the AI layer receives.
- `IncidentMemorySync` mirrors it to `localStorage['goldenhour-memory']` and `BroadcastChannel('goldenhour-memory')`, so every tab holds the same memory.
- It resets cleanly on **Reset case** or when a new case starts.

## Optional AI conversation layer (Vercel)

`api/chat.ts` is a Vercel serverless function: `POST /api/chat` with `{ utterance, role: "bystander" | "emt", memoryContext }`.

**Deterministic first, always.** Every utterance first runs through the local engine:
- flag extraction, which updates triage and the ER pre-alert at once
- CPR triggers
- step completion (*ho gaya*, *kar di*, *aage bataiye*…)
- breathing answers
- a bare *haan / nahi* to the bleeding question

Those transitions never wait on the network.

**When the AI is on, it handles every other conversational turn:** intake, the open bleeding question, steps and monitoring. Only CPR and taps stay local. The dispatcher model receives the incident memory, so it doesn't forget earlier symptoms. It answers what the caller actually said first, then guides them back to the intake question or the current Red Cross step. If injury flags were detected, or the model returns `startSteps: true`, first aid begins **after** its reply. So *"kya aap sun rahe ho?"* is never answered with *"Pehle traffic dekhiye"*. If the AI call fails, the same utterance goes through the scripted router, so the caller always gets an answer. With the AI off (Docker, tests), the scripted flow is unchanged. AI bubbles carry a small **AI** tag.

| Order | Provider | Env var | Model |
|---|---|---|---|
| 1 | Groq (`https://api.groq.com/openai/v1/chat/completions`) | `GROQ_API_KEY` | `openai/gpt-oss-20b`, then `openai/gpt-oss-120b` |
| 2 | Google Gemini API | `GEMINI_API_KEY` | `gemini-3.5-flash-lite` (override with `GEMINI_MODEL`) |

- Settings are `temperature 0.2` and `max_tokens` / `maxOutputTokens` **220** (room for the whole JSON object), with a 4 s timeout per provider. Replies are trimmed to 2 sentences or 240 characters.
- **Bystander manual:** the prompt embeds a condensed protocol, the model's only source of first-aid advice. It covers scene safety; bleeding (press, and add cloth on top without removing the first); head and neck kept still, never blocking the ear or nose; fractures left as found; no food, water or medicine; a 10 s breathing check, then hands-only CPR at 100–120/min; and burns, shock and seizures.
- **Natural phrasing:** the model never asks the caller to say *"ho gaya"* / *"next"*. It answers warmly, guides them to the next physical action, and sets `advanceStep` when they say they've done it.
- **Tone:** the system prompt makes the model a warm, calm, human Indian 108 dispatcher. It speaks everyday spoken Hindi (*"जी बिल्कुल"*, *"घबराइए मत, मैं आपके साथ हूँ"*, *"अब अगला काम…"*), never textbook words like यदि, जाँच करें or सुनिश्चित करें, and keeps replies to 1–2 short sentences.
- **Feminine, Devanagari-only voice:** the bot is heard through a female Hindi voice. The prompt requires feminine first-person Hindi (*"मैं सुन रही हूँ"*, *"मैं समझ रही हूँ"*, *"जी, मैं समझ गई"*) and replies written only in Devanagari, even when the caller speaks or types Hinglish.
- **Hard safety rules** in the prompt:
  1. Never press, plug or pack ear/nose bleeding. With `suspected_head_injury`, remind the caller not to block it and to keep the head and neck still.
  2. No medicines and no diagnosis.
  3. Never contradict the current Red Cross step.
- **Server-side backstop:** `violatesSafety()` rejects any reply that names a medicine, or that tells the caller to press, plug or pack the ear or nose without a "mat / nahi / don't". `violatesPersona()` also rejects any reply containing Roman letters or a male self-reference (*सुन रहा हूँ*, *समझ गया*, *बताऊँगा*). A rejected reply counts as a provider failure.
- **JSON contract:** models return `{"reply": "...", "advanceStep": true|false, "startSteps": true|false}`, with Gemini set to `responseMimeType: application/json`. Fenced JSON is accepted, a reply cut off by the token limit is salvaged, and plain text falls back to both flags being false.
  - `advanceStep` moves the pinned card on during the steps phase, but never past the breathing yes/no question.
  - `startSteps` begins first aid from intake. The prompt forbids it when the caller is only checking whether you can hear them.
  - A late reply is ignored.
- **Fallback is instant.** When the page loads, the browser makes one `GET /api/chat` call. The AI is used only if that returns JSON `{"enabled": true}`.
  - In **Docker**, nginx answers `/api/chat` itself with `{"enabled":false}`, so there are no 404s and no console errors.
  - In `npm run dev` / `preview`, the response is HTML, so the AI is off.
  - With no keys, the AI is off.
  - Any error or timeout (3.5 s client side) falls back to the scripted reply, and an AI reply that arrives after the bystander has spoken again is discarded.
- **Deploy:** import the repo into Vercel and add `GROQ_API_KEY` and/or `GEMINI_API_KEY` under *Project → Settings → Environment Variables*. `vercel.json` builds the Vite app and rewrites every path except `/api/` to `index.html`. Keys stay server-side and are never sent to the browser.

## Optional natural voice: Sarvam (`api/tts.ts`)

`POST /api/tts` with `{ text, lang? }` (max 400 characters) returns `{ audio: <base64 WAV>, mimeType: "audio/wav", provider: "sarvam" }`.

- **Sarvam Bulbul V4 Flash only** (`SARVAM_API_KEY`). It calls `https://api.sarvam.ai/text-to-speech` with `model: bulbul:v4-flash`, `speaker: simran_en_customer`, `pace: 1.1`, `enable_preprocessing: true` and `language_code` hi-IN / en-IN.
- There is a **2 s hard timeout**. A 429, an error or empty audio returns 503 `{ audio: null }`. Keys are never logged.
- `GET /api/tts` reports `enabled: true` **only** when `SARVAM_API_KEY` is set.
- Unary Gemini TTS has been removed from live calls: at 2.5–5 s per line it made the bot lag and kept the mic muted.
- **Browser side (`src/voice/tts.ts`):**
  - It checks `GET /api/tts` once. Docker (nginx) and `vite dev` / `preview` answer `{"enabled":false}`, so the app uses browser `speechSynthesis`, preferring **Google हिन्दी** at a crisp **rate of 1.12**.
  - When enabled, script lines are sent as **Devanagari** and played through an `Audio` element.
  - **The mic is muted only while audio is actually playing** (utterance `onstart` / audio `playing` until the end), never during a network fetch.
  - Clips play one at a time, and `cancelSpeech()` stops them immediately.
  - If a clip fails, takes longer than 2.5 s or is blocked from autoplaying, the browser voice speaks the same words, and the cloud voice is skipped for 60 s.
  - Repeated lines are cached.
  - The CPR count always uses the browser voice.

## Voice adapter (`src/voice/recognition.ts`)

All speech input goes through one small adapter, `VoiceInput`. It has `start()` / `stop()` and calls `onResult(text, confidence)`, `onSilence()`, `onListeningChange()` and `onError()`. The engines only depend on those callbacks. Today the adapter wraps the browser Web Speech API (with the echo guard). For production EMT units it can be swapped for a streaming adapter on the **Wispr Flow Voice Interface API** (`/ws` WebSocket) without touching any engine or rule code. Only that adapter file changes.

## Guideline sources

The bystander scripts are condensed from the **IFRC International First Aid, Resuscitation & Education Guidelines (2025)** and **WHO Basic Emergency Care (BEC)**. EMT-side terms (ABCDE, GCS, triage, TXA) are explained in the dashboard's reference table. The bystander screen deliberately avoids these acronyms.

---

## Project structure

```
src/
  types.ts                  shared domain types
  logic/                    pure, unit-tested rules
    keywords.ts             flag + intent detection (Latin + Devanagari)
    firstAid.ts             IFRC/WHO step scripts, buildSteps()
    numbers.ts              Hindi / English number words -> digits
    vitals.ts               EMT parser, range validation, read-back
    gcs.ts  triage.ts  gear.ts  abcde.ts
    brief.ts                pre-arrival brief + recommended next steps
    readiness.ts            ER hospital readiness checklist
  memory/incidentMemory.ts  dialogue window + clinical fact sheet, cross-tab mirror
  ai/chatClient.ts          optional /api/chat client (probe once, instant fallback)
  state/
    actions.ts reducer.ts   pure reducer shared by every tab
    storeCore.ts            store + BroadcastChannel sync + offline queue + REQUEST_SYNC
    sync.ts                 channel + localStorage helpers
    store.tsx               React provider
  engine/
    bystanderEngine.ts      intake -> steps -> breathing -> CPR / monitoring, noise fallback
    emtEngine.ts            vitals handoff, read-back, confirm
    demoRunner.ts           the 3 scripted scenarios (use the real engines)
  voice/
    recognition.ts          Web Speech API wrapper with echo guard + auto-restart
    tts.ts                  SpeechSynthesis queue with speaking state
    metronome.ts            WebAudio 110 BPM CPR click
  report/mlcReport.ts       jsPDF MLC report (lazy-loaded)
  components/               TopBar, DemoMenu, bystander/*, emt/*, er/*
api/
  chat.ts                   optional Vercel function: Groq -> Gemini, JSON {reply, advanceStep}, safety backstop
  tts.ts                    optional Vercel function: Sarvam Bulbul V4 Flash (2 s timeout)
vercel.json                 Vercel build + SPA rewrite that excludes /api/
```

## Configuration

None needed. `.env.example` lists every optional value:
- `VITE_DEFAULT_LAT` / `VITE_DEFAULT_LNG`: override the fallback GPS pin for local `npm run dev` / `npm run build`.
- `GROQ_API_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`: **Vercel only**, server-side, for the optional AI chat layer.
- `SARVAM_API_KEY`: **Vercel only**, for the optional natural voice. Docker ignores all of them.

## Disclaimer

This is a hackathon prototype for demonstration only. It is **not a medical device**, does not diagnose, and is no substitute for calling **108 / 112** or for trained responders. The first-aid scripts are condensed from IFRC first-aid and WHO Basic Emergency Care bystander guidance.

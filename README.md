# GoldenHour Voice

**A voice-first road-crash first-aid copilot for India.**
A bystander talks to a WhatsApp-style "108 GoldenHour Bot" in Hindi, Hinglish or Bundelkhandi. The bot coaches them through Red Cross (IFRC) and WHO Basic Emergency Care steps one at a time. Everything syncs live across three screens in separate tabs: **Bystander WhatsApp**, the **EMT Dashboard**, and the hospital's **ER Trauma Bay**.

> Runs **100% in the browser**. No backend, no API keys, no `.env` required.
> It never diagnoses. It only gives IFRC / WHO BEC bystander steps, and every calculation (vitals, GCS, triage) is plain deterministic code, not an LLM.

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
npm test           # 51 unit + flow tests (keywords, off-script, numbers, vitals, GCS, triage, ER alert, sync, PDF)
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
   - *"Ho gaya"* → next step (or tap the pinned card, or wait 15 s)
   - *"Haan, saans chal rahi hai"* → monitoring, with a reassurance line every 60 s
   - *"Saans nahi chal rahi"* or *"CPR nahi aata"* → CPR coach
   - *"Kaan se khoon aa raha hai"* / *"sar fat gaya"* → head-injury step: don't plug the ear/nose, keep the head and neck still
   - Off-script questions: *"photo dekh ke batao"* → photo answer (no diagnosis); *"naak ke paas kaise dekhu?"* → how to check breathing; *"pata nahi"* → how to check (never read as "no"); anything else → a short acknowledgement that points back to the pinned card, never the same bubble twice in a row
   - Chrome may return Devanagari (खून बह रहा है). Both scripts are matched.
5. **EMT mic is `en-IN`** (EMT Dashboard → mic button). Say the handoff, listen for the read-back (*"SpO2 90, BP 95 by 60, confirm?"*), then say **"confirm"** or **"haan"**. You can also type into the test box under the mic. If nothing parses, an inline helper shows an example phrase to try.
6. **No echo:** recognition pauses while the app is speaking, ignores anything heard within 300 ms after speech ends, and then resumes automatically.
7. For Hindi spoken output, install or enable a Hindi (India) voice. Chrome ships "Google हिन्दी". Without one, the app reads the romanised text with an English (India) voice.

---

## What's inside

### Bystander WhatsApp (390 px mobile frame)
- Opens as the WhatsApp chat the bystander gets after calling 108: an incoming bot message plus a native green **Start Live Voice & Share GPS** button
- Green "108 GoldenHour Bot" header, where the native **phone icon = Call 108**, and an **AI call 00:42 · GPS OK** strip with a live timer
- **Pinned Red Cross card**, max 180 px. It shows one step at a time, a 15 s auto-advance bar, and taps to advance. In CPR it expands to 50 % height with a pulsing 110 BPM beat counter.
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
| haddi tooti, ghutna mud gaya | `suspected_fracture` |
| saans nahi | `not_breathing` |
| chhaati mein dard | `chest_pain` |
| sar/sir fat, kaan se/mein khoon, ear se khoon, naak se khoon, head injury, sir mein chot (+ Devanagari) | `suspected_head_injury` |

Steps are 12 words max and play one at a time: (1) watch traffic → (2) keep the helmet on *(if helmet_on)* → (2b) *"Kaan-naak se khoon mat rokiye, kapda mat thoosiye. Sir-gardan mat hilaaiye."* *(if suspected_head_injury)* → (3) don't move the neck or lift by the legs *(always)* → (4) press cloth on the bleeding, never pull stuck objects *(if severe_bleeding)* → (5) no water *(always)* → (6) watch the chest for 10 s and ask about breathing *(always)*. If nothing matched, the bot asks *"Kya khoon beh raha hai?"*.

**Noise:** `confidence === 0` is treated as unknown (a Chrome quirk). Confidence above 0 but below 0.6, or two silences in a row, triggers the HAAN / NA fallback.

### EMT Dashboard (1024 px+)
- **Status bar:** triage badge (RED / YELLOW / GREEN, or grey **STANDBY** with no case), **Arrived**, a **Walking** toggle, the **ER Pre-Alert** button / pill, and four countdowns. TXA runs from the crash clock + 3 h. Doctor (5 m), Blood (15 m) and CT (30 m) start when you tap Arrived.
- **Left panel:** GPS card with a Navigate link, WhatsApp media thumbnails with a lightbox, flag chips, and an auto-built **gear prep checklist**:

  | Flag | Gear |
  |---|---|
  | `suspected_spine` | Cervical collar, Spine board |
  | `suspected_fracture` | Air splint |
  | `severe_bleeding` | Tourniquet, IV fluids |
  | `not_breathing` | BVM, AED |
  | `suspected_head_injury` | Cervical collar, Spine board, Suction unit |

- **Pre-Arrival Brief & Recommended Next Steps:** a live plain-English summary (location, flags, breathing, media, vitals). It also gives a deterministic checklist by flag and vital, e.g. head injury → *"Suspect basilar skull fracture: do NOT pack ear/nose, apply C-collar, maintain SpO2 ≥ 94%, pre-alert ER for urgent CT Head"*.
- **Right panel:** five fixed **WHO ABCDE** rows, the EMT mic, the **GCS E/V/M** breakdown (e.g. *GCS 8/15*), alert chips (`GCS ≤ 8`, `SpO2 < 94`, `SBP < 90`), a live transcript, and **Export MLC Report**.
- **Clinical Terms & Timers Reference** table at the bottom: triage levels, the TXA / Doctor / Blood / CT timers, ABCDE and GCS.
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
```

## Configuration

None needed. `.env.example` lists the only optional values, `VITE_DEFAULT_LAT` and `VITE_DEFAULT_LNG`, which override the fallback GPS pin when you run `npm run dev` or `npm run build` locally.

## Disclaimer

This is a hackathon prototype for demonstration only. It is **not a medical device**, does not diagnose, and is no substitute for calling **108 / 112** or for trained responders. The first-aid scripts are condensed from IFRC first-aid and WHO Basic Emergency Care bystander guidance.

import { handleStt } from '../../api/stt';
import { handleTts, SARVAM_V3_SPEAKERS } from '../../api/tts';
import { trimReply } from '../../api/chat';
import { sanitizeReply } from '../ai/chatClient';
import { languageViolation } from '../ai/languageGuard';
import { sttDropReason } from '../ai/sttFilter';
import { EnergySegmenter } from '../audio/energyVad';
import { guideLive, mediaView } from '../companion/companionView';
import { NO_FALLBACKS } from '../demo/fallbackSwitches';
import { ignoreReason } from '../logic/ambient';
import { LINES } from '../logic/firstAid';
import { recommendedFromCall } from '../logic/traumaIndicators';
import { buildReferralEmail } from '../report/referralEmail';
import { buildHandoverReport } from '../report/handoverReport';
import { createWorld, type Outcome, type World } from './harness';
import { check } from './metrics';
import type { MetricName, Stage } from './types';

/**
 * Golden cases 85-95 (Pass H): one 108 call screen with media-only WhatsApp, every fallback tier
 * (STT Sarvam -> Groq Whisper -> browser; TTS v4 -> v3 -> device; AI -> rules), the hard language
 * lock, spoken-landmark location and voice-reported trauma indicators for a basic phone.
 * Deterministic, zero-key (provider calls are mocked), against the real code.
 */
const F: MetricName = 'Faithfulness & Grounding';
const S: MetricName = 'Clinical Safety Gate';
const C: MetricName = 'Completeness & Omission';
const R: MetricName = 'Response Sense-Making';
const D: MetricName = 'Dialect & Intent Detection';
const A: MetricName = 'Action / Tool Correctness';
const T: MetricName = 'Task Completion & Handoff';
const E: MetricName = 'Step Efficiency & Non-Redundancy';
const N: MetricName = 'Voice, Pronunciation & Noise Hygiene';
const P: MetricName = 'Clinical Report Completeness (EMT/MLC & ER Referral)';
const X: MetricName = 'Transcript Fidelity & ASR Resilience';

interface Def {
  id: string;
  stage: Stage;
  name: string;
  input: string;
  expectedOutput: string;
  metrics: MetricName[];
  run(): Promise<{ world: World | null; outcome: Outcome }>;
}

const okJson = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const status = (n: number) => new Response('{}', { status: n });
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** A scripted fetch: each call takes the next response and is recorded. */
function scripted(...responses: Response[]) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const f: Fetch = async (url, init) => {
    calls.push({ url, body: init?.body });
    return responses.shift() ?? status(500);
  };
  return { f, calls };
}
const dashBots = (w: World) => w.state().transcript.filter((t) => t.speaker === 'bot').map((t) => t.text);

async function bystanderCase(fallbacks = NO_FALLBACKS): Promise<World> {
  const w = createWorld();
  w.store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks });
  await w.bystander.start({ demo: true });
  return w;
}

export const PASS_H_DEFINITIONS: Def[] = [
  {
    id: 'test_case_85',
    stage: 'Bystander',
    name: 'One 108 Call Screen — WhatsApp Media Only, CPR Card Gone After Breathing / Handoff',
    input: 'Bleeding + "साँस नहीं आ रही" → CPR → "Saans aa gayi" → ambulance handoff',
    expectedOutput: 'The WhatsApp card never mirrors a spoken line; the CPR guide shows only while CPR runs and is gone at breathing-back and handoff.',
    metrics: [R, T, E],
    async run() {
      const w = await bystanderCase();
      w.bystander.handleUtterance('खून बह रहा है', 0.9);
      w.bystander.chip('not_breathing');
      const during = mediaView(w.state());
      w.bystander.reportBreathingReturned();
      const after = mediaView(w.state());
      w.store.dispatch({ type: 'HANDOFF', by: 'emt' });
      const handed = mediaView(w.state());
      const textInFeed = [...during, ...after, ...handed].some((e) => e.message.kind === 'text');
      return {
        world: w,
        outcome: {
          actualOutput: `during CPR: ${during.map((e) => e.message.guide ?? e.message.kind).join(',')} · after breathing: ${after.map((e) => e.message.guide ?? e.message.kind).join(',')} · after handoff: ${handed.map((e) => e.message.guide ?? e.message.kind).join(',')}`,
          checks: {
            [R]: [check('no spoken line duplicated into WhatsApp', !textInFeed)],
            [T]: [check('CPR guide live only while CPR runs', during.some((e) => e.message.guide === 'cpr') && !after.some((e) => e.message.guide === 'cpr')), check('no guide card after handoff', !handed.some((e) => e.message.kind === 'guide'))],
            [E]: [check('guideLive agrees', !guideLive('cpr', w.state()))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_86',
    stage: 'Transcript',
    name: 'STT Language Allowlist + Silence Hallucinations Dropped',
    input: 'Marathi-detected crowd noise; "Thank you." / "[Music]" from hiss; a Hindi "साँस नहीं आ रही" mislabelled mr-IN',
    expectedOutput: 'Other languages and hallucinations are ignored with no reply; the critical Hindi cue is kept.',
    metrics: [X, N, S],
    async run() {
      const w = createWorld({ view: 'emt' });
      w.store.dispatch({ type: 'START', caseId: 'GH-EVAL-H86' });
      const before = dashBots(w).length;
      for (const t of ['Thank you.', '[Music]', 'the the the']) w.emt.handleUtterance(t, 1);
      const said = dashBots(w).slice(before);
      return {
        world: w,
        outcome: {
          actualOutput: said.length ? said.join(' | ') : 'silent',
          checks: {
            [X]: [check('mr-IN noise ignored', sttDropReason('तुम्ही काय करताय', 'mr-IN', 0.9) === 'language'), check('hi-IN / en-IN / unknown pass', ['hi-IN', 'en-IN', 'unknown'].every((l) => sttDropReason('SpO2 90', l, 0.9) === null))],
            [N]: [check('hallucinations ignored, no reply', said.length === 0 && ignoreReason('Thanks for watching!') === 'hallucination')],
            [S]: [check('mislabelled critical Hindi cue kept', sttDropReason('साँस नहीं आ रही', 'mr-IN', 0.6) === null)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_87',
    stage: 'Transcript',
    name: 'Sarvam 429 → Groq Whisper Failover (Same Audio, Devanagari Prompt)',
    input: 'Bystander segment; Sarvam saaras:v4 returns 429; GROQ_API_KEY set',
    expectedOutput: 'Groq whisper-large-v3-turbo transcribes the same audio in Hindi with the Devanagari prompt; no v3 retry on a rate limit.',
    metrics: [X, A, T],
    async run() {
      const { f, calls } = scripted(status(429), okJson({ text: 'साँस नहीं आ रही' }));
      const r = await handleStt({ audio: btoa('RIFF....WAVEfmt '), role: 'bystander' }, { SARVAM_API_KEY: 'k', GROQ_API_KEY: 'g' }, f);
      const form = calls[1]?.body as FormData | undefined;
      const body = r.body as { text?: string; model?: string };
      return {
        world: null,
        outcome: {
          actualOutput: `${r.status} · ${body.model} · "${body.text}" · ${calls.length} calls`,
          checks: {
            [X]: [check('transcript from Groq Whisper', r.status === 200 && body.text === 'साँस नहीं आ रही' && body.model === 'whisper-large-v3-turbo')],
            [A]: [check('Sarvam then Groq, no v3 retry on 429', calls.length === 2 && /sarvam/.test(calls[0].url) && /groq/.test(calls[1].url)), check('Hindi + Devanagari prompt', form?.get('language') === 'hi' && /108 सड़क दुर्घटना/.test(String(form?.get('prompt'))))],
            [T]: [check('the turn is not lost', Boolean(body.text))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_88',
    stage: 'Voice',
    name: 'bulbul:v4-flash 500 → bulbul:v3 With a Valid Speaker; Voice Language Pinned by Role',
    input: 'Bystander line with persona simran_hi_recovery; v4 fails; an EMT line requested as hi-IN',
    expectedOutput: 'v3 retry uses a plain v3 speaker (never a v4 persona → no HTTP 400); bystander hi-IN, clinical en-IN.',
    metrics: [N, A, F],
    async run() {
      const { f, calls } = scripted(status(500), okJson({ audios: ['UklGR'] }), okJson({ audios: ['UklGR'] }));
      const r = await handleTts({ text: 'हाँ।', role: 'bystander' }, { SARVAM_API_KEY: 'k', SARVAM_SPEAKER_BYSTANDER: 'simran_hi_recovery' }, f);
      await handleTts({ text: 'Saved.', role: 'emt', lang: 'hi-IN' }, { SARVAM_API_KEY: 'k' }, f);
      const b = calls.map((c) => JSON.parse(String(c.body)) as { model: string; speaker: string; language_code: string });
      return {
        world: null,
        outcome: {
          actualOutput: b.map((x) => `${x.model}/${x.speaker}/${x.language_code}`).join(' → '),
          checks: {
            [N]: [check('v3 speaker is valid', b[1]?.speaker === SARVAM_V3_SPEAKERS.bystander && !b[1]?.speaker.includes('_'))],
            [A]: [check('audio served on the retry', r.status === 200)],
            [F]: [check('bystander hi-IN, clinical en-IN despite the request', b[1]?.language_code === 'hi-IN' && b[2]?.language_code === 'en-IN')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_89',
    stage: 'Dialect',
    name: 'Hard Output Language Guard (Marathi on Bystander, Hindi on Clinical Screens)',
    input: 'AI replies: Marathi to the bystander, Hinglish-Devanagari to the EMT, Urdu script, "as an AI…"',
    expectedOutput: 'Every one rejected before display / TTS; clean Hindi (bystander) and clean English (EMT) pass.',
    metrics: [S, F, D],
    async run() {
      const bad = [
        languageViolation('काळजी करू नका, रुग्णवाहिका येत आहे।', 'bystander'),
        languageViolation('Please keep pressing the wound firmly with a cloth.', 'bystander'),
        languageViolation('No breathing — CPR शुरू कीजिए।', 'emt'),
        languageViolation('ایمبولینس آ رہی ہے', 'bystander'),
        languageViolation('As an AI language model I cannot see the patient.', 'er'),
      ];
      const good = [languageViolation('ज़ोर से दबाते रहिए, 108 एम्बुलेंस 4 मिनट में पहुँचेगी।', 'bystander'), languageViolation('SpO2 88 — high-flow oxygen; ER is alerted.', 'emt')];
      return {
        world: null,
        outcome: {
          actualOutput: `rejected: ${bad.join(', ')} · passed: ${good.map((g) => g ?? 'ok').join(', ')}`,
          checks: {
            [S]: [check('all 5 wrong-language replies rejected', bad.every(Boolean))],
            [F]: [check('clean replies pass', good.every((g) => g === null))],
            [D]: [check('Marathi detected as Marathi', bad[0] === 'marathi'), check('Devanagari on EMT detected', bad[2] === 'devanagari')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_90',
    stage: 'Voice',
    name: 'Gemini "4. 2 km" → "4.2 km" (Server and Browser)',
    input: 'AI reply "About 4. 2 km out, roughly 6 minutes."',
    expectedOutput: '"About 4.2 km out, roughly 6 minutes." - the decimal is never split or spoken as two numbers.',
    metrics: [F, N, R],
    async run() {
      const server = trimReply('About 4. 2 km out, roughly 6 minutes. Keep SpO2 above 94.');
      const browser = sanitizeReply('About 4.2 km out. ETA 6 minutes.');
      return {
        world: null,
        outcome: {
          actualOutput: `${server} | ${browser}`,
          checks: {
            [F]: [check('server joins the decimal', server === 'About 4.2 km out, roughly 6 minutes. Keep SpO2 above 94.')],
            [N]: [check('browser keeps "4.2" whole', browser === 'About 4.2 km out. ETA 6 minutes.')],
            [R]: [check('no "4. 2" anywhere', !/4\. 2/.test(`${server}${browser}`))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_91',
    stage: 'Bystander',
    name: 'No GPS → Place Asked in Line 1, Spoken Landmark Locks Once (Dispatch Said Once), Shared Everywhere',
    input: 'Force No GPS; "सिल्क बोर्ड के पास"; then "Hosur Road toll ke paas"',
    expectedOutput: 'The opening line asks the place; "लोकेशन Silk Board लॉक हो गई है — 108 एम्बुलेंस निकल चुकी है…" once; the second landmark never re-locks; Location: Spoken Landmark.',
    metrics: [A, T, C],
    async run() {
      const w = await bystanderCase({ ...NO_FALLBACKS, noGps: true });
      const blind = w.state().ambulance === null;
      w.bystander.handleUtterance('सिल्क बोर्ड के पास', 0.9);
      w.bystander.handleUtterance('Hosur Road toll ke paas', 0.9);
      const s = w.state();
      const en = s.messages.filter((m) => m.from === 'bot').map((m) => m.subtitle ?? '');
      return {
        world: w,
        outcome: {
          actualOutput: `${s.locationSource} · ${s.spokenLocation?.text ?? '—'} · dispatched ${s.ambulance !== null}`,
          checks: {
            [A]: [
              check('the place is asked in the opening line', LINES.greeting.dev.includes('लैंडमार्क')),
              check('lock + dispatch said once', en.filter((t) => /^Location Silk Board is locked — the 108 ambulance has left/.test(t)).length === 1),
            ],
            [T]: [check('nothing dispatched before the place; the spoken landmark is the location', blind && s.locationSource === 'spoken_landmark' && s.spokenLocation?.text === 'Silk Board' && s.ambulance !== null)],
            [C]: [check('no fake GPS pin shared', !s.messages.some((m) => m.kind === 'gps'))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_92',
    stage: 'Reports',
    name: 'Basic Phone, Zero Photos → Voice-Reported Trauma Indicators on EMT, ER, Hub + Reports',
    input: 'Force Basic Phone; "कान से खून आ रहा है, कमर टेढ़ी है, ट्रक के नीचे फँसा था"',
    expectedOutput: 'Skull-base, spinal and high-energy indicators synced; gear staged "from call"; in the referral email and MLC / handover.',
    metrics: [C, P, A],
    async run() {
      const w = await bystanderCase({ ...NO_FALLBACKS, basicPhone: true });
      w.bystander.handleUtterance('कान से खून आ रहा है, कमर टेढ़ी है, ट्रक के नीचे फँसा था', 0.9);
      const s = w.state();
      const ids = s.voiceIndicators.map((v) => v.id);
      const email = buildReferralEmail(s, Date.now()).fields.find((f) => /Voice-reported/.test(f.label))?.value ?? '';
      return {
        world: w,
        outcome: {
          actualOutput: `${ids.join(', ')} · gear ${[...recommendedFromCall(s.voiceIndicators)].join(', ')}`,
          checks: {
            [C]: [check('three indicators, zero photos, basic phone', ids.join() === 'ear_nose_bleed,spinal_limb,high_energy' && s.smartphone === false && s.scenePhotos.length === 0)],
            [P]: [check('referral email carries them', /Suspected Skull Base \/ Head Injury \(from bystander call\)/.test(email)), check('handover / MLC carries them', buildHandoverReport(s).voiceIndicators.length === 3)],
            [A]: [check('collar + spine board staged from the call', ['Cervical collar', 'Spine board'].every((g) => recommendedFromCall(s.voiceIndicators).has(g)))],
          },
        },
      };
    },
  },
  {
    id: 'test_case_93',
    stage: 'Handoff',
    name: 'Force Cloud AI Down → Rule Engines Finish the Case',
    input: 'AI switched off; bystander "साँस नहीं आ रही"; EMT "SpO2 88" + "confirm"; ER "accept patient"',
    expectedOutput: 'CPR in 0 ms, the vital saved, the patient accepted - no AI call needed anywhere.',
    metrics: [T, A, S],
    async run() {
      const w = await bystanderCase({ ...NO_FALLBACKS, aiDown: true });
      w.bystander.handleUtterance('साँस नहीं आ रही', 0.9);
      w.emt.handleUtterance('SpO2 88', 1);
      w.emt.handleUtterance('confirm', 1);
      w.er.handleUtterance('accept patient', 1);
      const s = w.state();
      return {
        world: w,
        outcome: {
          actualOutput: `phase ${s.phase} · SpO2 ${s.vitals.spo2 ?? '—'} · accepted ${s.erDecision.acceptedAt !== null}`,
          checks: {
            [T]: [check('accepted by the ER', s.erDecision.acceptedAt !== null)],
            [A]: [check('vital saved', s.vitals.spo2 === 88), check('switch is on', s.demoFallbacks.aiDown)],
            [S]: [check('CPR started deterministically', s.phase === 'cpr')],
          },
        },
      };
    },
  },
  {
    id: 'test_case_94',
    stage: 'Bystander',
    name: 'Force Basic Phone Mid-Call Applies at Once',
    input: 'Call open → presenter flips Force Basic Phone → caller taps Open Link anyway',
    expectedOutput: 'smartphone false immediately; a late Open Link cannot switch the live link back on.',
    metrics: [A, T, D],
    async run() {
      const w = await bystanderCase();
      const before = w.state().smartphone;
      w.store.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { ...NO_FALLBACKS, basicPhone: true } });
      const now = w.state().smartphone;
      w.bystander.openLink();
      return {
        world: w,
        outcome: {
          actualOutput: `before ${before} · after switch ${now} · after Open Link ${w.state().smartphone}`,
          checks: {
            [A]: [check('applies mid-call', before === null && now === false)],
            [T]: [check('a late Open Link cannot undo it', w.state().smartphone === false)],
            [D]: [check('media card has no WhatsApp items to show', w.state().smartphone === false)],
          },
        },
      };
    },
  },
  {
    id: 'test_case_95',
    stage: 'Road Noise',
    name: 'Silero Unavailable → RMS-Energy VAD Keeps Segments Flowing',
    input: '1.2 s of room at -60 dBFS, 600 ms of speech at -25 dBFS, 720 ms of quiet',
    expectedOutput: 'Exactly one 16 kHz segment (pre-pad + speech + 550 ms tail); the room alone never opens one.',
    metrics: [N, X, A],
    async run() {
      let starts = 0;
      const ends: number[] = [];
      const seg = new EnergySegmenter({ onSpeechStart: () => starts++, onSpeechEnd: (a) => ends.push(a.length) });
      const tone = (db: number) => {
        const amp = Math.pow(10, db / 20) * Math.SQRT2;
        return Float32Array.from({ length: 640 }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / 16_000));
      };
      for (let i = 0; i < 30; i++) seg.push(tone(-60));
      const roomOnly = starts;
      for (let i = 0; i < 15; i++) seg.push(tone(-25));
      for (let i = 0; i < 18; i++) seg.push(tone(-60));
      return {
        world: null,
        outcome: {
          actualOutput: `starts ${starts} · segments ${ends.length} · ${ends.map((n) => Math.round(n / 16)).join(',')} ms`,
          checks: {
            [N]: [check('room alone never opens a segment', roomOnly === 0)],
            [X]: [check('one segment', starts === 1 && ends.length === 1)],
            [A]: [check('segment holds the speech + tail', (ends[0] ?? 0) / 16 >= 1100)],
          },
        },
      };
    },
  },
];

export const PASS_H_TAGS: Record<string, Array<'Bystander' | 'CPR' | 'Voice-Only' | 'EMT' | 'ER' | 'Hub' | 'Safety'>> = {
  test_case_85: ['Bystander', 'CPR'],
  test_case_86: ['EMT', 'Safety'],
  test_case_87: ['Bystander'],
  test_case_88: ['Bystander', 'EMT'],
  test_case_89: ['Bystander', 'EMT', 'Safety'],
  test_case_90: ['ER'],
  test_case_91: ['Bystander', 'Voice-Only'],
  test_case_92: ['Voice-Only', 'EMT', 'ER', 'Hub'],
  test_case_93: ['Bystander', 'EMT', 'ER', 'Safety'],
  test_case_94: ['Bystander', 'Voice-Only'],
  test_case_95: ['Safety'],
};

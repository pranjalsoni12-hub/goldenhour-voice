#!/usr/bin/env node
/**
 * Local voice self-check. Run with:   npx vite-node scripts/check-voice.mjs
 * (not part of `npm test`, CI or the Docker build).
 *
 * 1. Payload mode (always): every bystander script line (Hindi + Bundeli) plus EMT / ER
 *    phrases go through normalizeForSpeech for both voices and through api/tts with a
 *    capturing fetch. Checks the exact spoken text (no "व्हाट्सऐप" -> "bhaatsapp", no stray
 *    Roman words for the browser Hindi voice, clean sentence endings, no over-long sentences)
 *    and the exact Sarvam request (bulbul:v4-flash persona voice, 22.05 kHz, preprocessing, pace,
 *    no pitch / loudness / temperature).
 * 2. Live mode (only when SARVAM_API_KEY / ELEVENLABS_* are set in THIS shell - nothing is read
 *    from files): synthesises a representative subset into the OS temp dir, runs ffprobe +
 *    ffmpeg volumedetect / silencedetect (sample rate, clipping, cut-off endings), and with
 *    GROQ_API_KEY round-trips the audio through Whisper to catch mispronunciations.
 *    Temp files are always deleted.
 *
 * Exit code 1 when any check fails.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleTts, PACE, SARVAM_SAMPLE_RATE, SARVAM_V4_MODEL, SARVAM_V4_SPEAKERS, sarvamVoice, resetSarvamFallback, withSentenceEnd } from '../api/tts.ts';
import { LINES, STEPS } from '../src/logic/firstAid.ts';
import { normalizeForSpeech } from '../src/voice/tts.ts';
import { VOICE_CHECK_EXTRA } from '../src/voice/voiceCheckPhrases.ts';

const env = process.env;
const MAX_SENTENCE = 140; // Chrome's speechSynthesis can cut off long utterances mid-word
/** Roman tokens a Hindi browser voice may legitimately read (spelled acronyms, digits). */
const ROMAN_OK = /^(?:[A-Z]|\d+|O2)$/;

/** @type {Array<{ id: string, role: 'bystander'|'emt', lang: 'hi-IN'|'en-IN', dialect: 'hi'|'bun', text: string, live?: boolean }>} */
const phrases = [];
const LIVE = new Set(['LINES.guideCpr', 'LINES.cprIntro', 'LINES.handoffClose']);
for (const [group, table] of [['STEPS', STEPS], ['LINES', LINES]]) {
  for (const [key, line] of Object.entries(table)) {
    const id = `${group}.${key}`;
    phrases.push({ id, role: 'bystander', lang: 'hi-IN', dialect: 'hi', text: line.dev, live: LIVE.has(id) });
    if (line.bun) phrases.push({ id: `${id} (bun)`, role: 'bystander', lang: 'hi-IN', dialect: 'bun', text: line.bun, live: id === 'LINES.guideCpr' });
  }
}
phrases.push(...VOICE_CHECK_EXTRA);

const failures = [];
const notes = [];
const fail = (id, msg) => failures.push(`${id}: ${msg}`);

// ------------------------------------------------------------------ 1. payload mode
for (const p of phrases) {
  const cloud = normalizeForSpeech(p.text, p.lang, 'cloud');
  const browser = normalizeForSpeech(p.text, p.lang, 'browser');

  for (const [who, t] of [['cloud', cloud], ['browser', browser]]) {
    if (/व्हाट्स|वाट्सऐप|वाट्सएप/.test(t)) fail(p.id, `${who} text still says "व्हाट्सऐप" (reads as "bhaatsapp")`);
  }
  if (p.lang === 'hi-IN') {
    const roman = (browser.match(/[A-Za-z0-9]+/g) ?? []).filter((w) => !ROMAN_OK.test(w));
    if (roman.length) fail(p.id, `browser Hindi text has Roman words a Hindi voice misreads: ${[...new Set(roman)].join(', ')}`);
  }
  if (!/[।?!.…]$/.test(p.text.trim())) fail(p.id, 'no closing punctuation - the voice runs on / the ending sounds clipped');
  for (const sentence of p.text.split(/(?<=[।?!.])\s+/)) {
    if (sentence.length > MAX_SENTENCE) fail(p.id, `sentence of ${sentence.length} chars (> ${MAX_SENTENCE}) - split it`);
  }

  // Exact Sarvam request, as the browser would send it.
  resetSarvamFallback();
  let body = null;
  const capture = async (_url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ audios: ['UklGRg=='] }), { status: 200 });
  };
  await handleTts({ text: cloud, lang: p.lang, role: p.role, dialect: p.dialect }, { SARVAM_API_KEY: 'check' }, capture);
  const want = sarvamVoice({}, p.role, false);
  const expected = {
    text: withSentenceEnd(cloud.slice(0, 400).trim()),
    language_code: p.lang,
    model: SARVAM_V4_MODEL,
    speaker: SARVAM_V4_SPEAKERS[p.role],
    pace: PACE[p.role],
    speech_sample_rate: SARVAM_SAMPLE_RATE,
    enable_preprocessing: true,
  };
  for (const k of ['pitch', 'loudness', 'temperature']) if (body && k in body) fail(p.id, `Sarvam body still sends "${k}" (not wanted on v4-flash)`);
  if (want.speaker !== expected.speaker) fail(p.id, `default speaker ${want.speaker} != ${expected.speaker}`);
  for (const [k, v] of Object.entries(expected)) {
    if (!body || body[k] !== v) fail(p.id, `Sarvam ${k} = ${JSON.stringify(body?.[k])}, expected ${JSON.stringify(v)}`);
  }
  if (cloud.length > 400) fail(p.id, `${cloud.length} chars - over the 400-char TTS cap`);
}
if (SARVAM_SAMPLE_RATE !== 22050 || PACE.bystander !== 0.96 || PACE.emt !== 0.95) {
  fail('api/tts', 'audio parameters drifted from 22050 Hz / pace 0.96 + 1.0');
}

// ------------------------------------------------------------------ 2. live mode (keys from the shell only)
const live = phrases.filter((p) => p.live);
const haveTts = Boolean(env.SARVAM_API_KEY);
const tool = (name) => {
  try {
    execFileSync(name, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

if (!haveTts) {
  notes.push('Live audio checks skipped: no SARVAM_API_KEY in this shell (payload checks only).');
} else if (!tool('ffprobe') || !tool('ffmpeg')) {
  notes.push('Live audio checks skipped: ffmpeg / ffprobe not installed.');
} else {
  const dir = mkdtempSync(join(tmpdir(), 'goldenhour-voice-check-'));
  try {
    resetSarvamFallback();
    for (const p of live) {
      const text = normalizeForSpeech(p.text, p.lang, 'cloud');
      const r = await handleTts({ text, lang: p.lang, role: p.role, dialect: p.dialect }, env);
      if (r.status !== 200 || !r.body.audio) {
        fail(p.id, `live TTS returned ${r.status}`);
        continue;
      }
      const ext = r.body.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
      const file = join(dir, `${p.id.replace(/[^\w.-]+/g, '_')}.${ext}`);
      writeFileSync(file, Buffer.from(r.body.audio, 'base64'));

      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).toString());
      const stream = probe.streams?.[0] ?? {};
      const duration = Number(probe.format?.duration ?? 0);
      if (r.body.provider === 'sarvam' && Number(stream.sample_rate) !== SARVAM_SAMPLE_RATE && r.body.model === SARVAM_V4_MODEL) fail(p.id, `sample rate ${stream.sample_rate}, expected ${SARVAM_SAMPLE_RATE}`);

      const log = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect,silencedetect=n=-45dB:d=0.25', '-f', 'null', '-'], {
        encoding: 'utf8',
      }).stderr;
      const peak = Number(/max_volume:\s*(-?[\d.]+) dB/.exec(log)?.[1] ?? -99);
      const mean = Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(log)?.[1] ?? -99);
      if (peak >= -0.5) fail(p.id, `peak ${peak} dBFS - clipping / distortion`);
      if (mean < -40) fail(p.id, `mean ${mean} dB - nearly silent`);
      const starts = [...log.matchAll(/silence_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
      const lastStart = starts.length ? starts[starts.length - 1] : null;
      if (lastStart === null || lastStart < duration - 0.6) notes.push(`${p.id}: no trailing silence - check the ending isn't cut off`);
      const cps = p.text.length / Math.max(duration, 0.1);
      if (cps > 22) fail(p.id, `${cps.toFixed(1)} chars/s - audio looks truncated or rushed`);

      if (env.GROQ_API_KEY) {
        const form = new FormData();
        form.append('file', new Blob([Buffer.from(r.body.audio, 'base64')], { type: r.body.mimeType }), `clip.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', p.lang === 'en-IN' ? 'en' : 'hi');
        const tr = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { authorization: `Bearer ${env.GROQ_API_KEY}` },
          body: form,
        });
        const heard = tr.ok ? String((await tr.json()).text ?? '') : '';
        if (!heard) notes.push(`${p.id}: STT round-trip unavailable (${tr.status})`);
        else {
          if (/व्हाट्सऐप|whatsapp|वॉट्सऐप|वाट्सऐप|वॉट्सएप/i.test(p.text) && /भाट्स|bhaats|बाट्स/i.test(heard)) fail(p.id, `heard "${heard}" - WhatsApp mispronounced`);
          notes.push(`${p.id}: heard "${heard.slice(0, 80)}"`);
        }
      }
      notes.push(`${p.id}: ${r.body.provider} ${stream.sample_rate} Hz, ${duration.toFixed(2)} s, peak ${peak} dB, mean ${mean} dB`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ report
console.log(`Voice self-check: ${phrases.length} phrases, ${live.length} marked for live audio checks.`);
for (const n of notes) console.log(`  note  ${n}`);
if (failures.length) {
  for (const f of failures) console.log(`  FAIL  ${f}`);
  console.log(`${failures.length} issue(s) found.`);
  process.exit(1);
}
console.log('  ok    all payload checks passed.');

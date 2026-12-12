import { useEffect, useRef, useState } from 'react';
import { DEMO_SCENARIOS } from '../engine/demoRunner';
import { sttEngineLabel } from '../audio/sttStats';
import { ExportButton } from './emt/ExportButton';
import { useAiFailure, useEngines, useSttStats, useVoiceStats } from '../hooks/useEngines';
import { useStore } from '../state/store';
import { AiStatusPill } from './AiStatusPill';
import { VoiceEngineChip } from './VoiceEngineChip';
import { ChevronDownIcon } from './ui/Icons';
import { Switch } from './ui/Switch';
import { liveGpsEnabled, onLiveGpsChange, setLiveGps } from '../logic/liveGps';
import { useSyncExternalStore } from 'react';
import { NoisyVenueToggle } from './voice/NoisyVenueToggle';
import { useAiConnection } from '../hooks/useEngines';
import { NO_FALLBACKS, worstCase, type DemoFallbacks } from '../demo/fallbackSwitches';
import { ttsTier } from '../voice/tts';
import type { LocationSource } from '../types';

const LOCATION_TIER: Record<LocationSource, string> = { gps: 'GPS', link_pin: 'Live link pin', spoken_landmark: 'Spoken landmark', corridor_approx: 'Approx. corridor' };

const FALLBACK_SWITCHES: ReadonlyArray<{ key: keyof DemoFallbacks; label: string; hint: string }> = [
  { key: 'sarvamDown', label: 'Force Sarvam STT/TTS Down', hint: 'Speech-to-text fails over to Groq Whisper (or the browser); the voice uses device speech' },
  { key: 'aiDown', label: 'Force Cloud AI Down', hint: 'No AI calls: the zero-LLM path and the rule engines run all 4 tabs' },
  { key: 'noGps', label: 'Force No GPS', hint: 'From the next Start: no pin, the caller is asked for a landmark; approx. corridor until then' },
  { key: 'basicPhone', label: 'Force Basic Phone (No WhatsApp)', hint: 'Voice-only 108 call (applies mid-call); trauma cues reach EMT & ER by voice' },
];

export function DemoMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { state, local, handle } = useStore();
  const { demo, bystander, resetCase, toggleInspector } = useEngines();
  const stats = useVoiceStats();
  const aiFailure = useAiFailure();
  const stt = useSttStats();
  const liveGps = useSyncExternalStore(onLiveGpsChange, liveGpsEnabled, liveGpsEnabled);
  const ai = useAiConnection();
  const fallbacks = state.demoFallbacks ?? NO_FALLBACKS;
  // One line: which tier is answering right now.
  const tiers = [
    `VAD ${stt.vadKind === 'silero' ? 'Silero' : stt.vadKind === 'energy' ? 'RMS energy' : 'off'}`,
    `STT ${stt.engine === 'sarvam' ? (fallbacks.sarvamDown ? (stt.model ?? 'Groq Whisper / browser') : (stt.model ?? 'Sarvam')) : 'browser'}`,
    `TTS ${fallbacks.sarvamDown ? 'device speech' : ttsTier()}`,
    `LLM ${fallbacks.aiDown ? 'rules (AI off)' : ai.connection === 'connected' ? (ai.provider ?? 'AI') : 'rules'}`,
    `Location ${state.locationSource ? LOCATION_TIER[state.locationSource] : '—'}`,
  ].join(' · ');

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const running = DEMO_SCENARIOS.find((d) => d.id === local.demo);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-full bg-amber-400 px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-amber-300"
      >
        {running ? `Demo: ${running.label}` : 'Demo'}
        <ChevronDownIcon className="h-4 w-4" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 max-h-[calc(100dvh-5rem)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl bg-white p-2 text-slate-800 shadow-2xl ring-1 ring-black/10">
          <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Diagnostics</p>
          <div className="space-y-1.5 rounded-xl bg-slate-900 px-3 py-2.5" data-testid="demo-diagnostics">
            <p className="text-[11px] font-semibold leading-snug text-emerald-200" data-testid="tier-line">
              {tiers}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <AiStatusPill />
              <VoiceEngineChip />
            </div>
            <p className="text-[11px] leading-snug text-slate-300" data-testid="voice-stats">
              Lines spoken: Sarvam {stats.cloud} · Browser {stats.browser}
              {stats.lastReason && stats.browser > 0 && <> · last fallback: {stats.lastReason}</>}
            </p>
            {aiFailure && <p className="text-[11px] leading-snug text-slate-400">Last AI fallback: {aiFailure}</p>}
            <p className="text-[11px] leading-snug text-slate-300" data-testid="stt-stats">
              <span className={stt.engine === 'sarvam' && stt.vad === 'on' ? 'font-semibold text-emerald-300' : 'font-semibold text-amber-200'}>{sttEngineLabel(stt)}</span>
              {' '}· barge-ins {stt.bargeIns}
              <br />
              Sarvam STT: sent {stt.sent} · ok {stt.ok}
              {stt.failed > 0 && <> · failed {stt.failed}</>} · dropped in playback {stt.droppedInPlayback}
              {stt.droppedBusy > 0 && <> · busy {stt.droppedBusy}</>}
              {stt.lastMs !== null && <> · last {stt.lastMs} ms</>}
              {stt.lastReason && stt.failed > 0 && <> · last error {stt.lastReason}</>}
              <br />
              <span data-testid="near-field-stats">
                Far-field dropped {stt.droppedFarField}
                {stt.droppedPtt > 0 && <> · PTT not held {stt.droppedPtt}</>}
                {stt.medianSnrDb !== null && <> · median SNR {stt.medianSnrDb} dB</>}
              </span>
            </p>
          </div>
          <div className="mt-2 px-1">
            <NoisyVenueToggle />
          </div>
          <p className="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Simulate Fallback · all tabs, cleared on Reset</p>
          {/* One click for the whole worst case: every fallback at once (and off again). */}
          <Switch
            testId="fallback-worstCase"
            label="Worst-Case Mode (All 4 Fallbacks)"
            hint="Sarvam down, cloud AI down, no GPS and a basic phone - all at once"
            checked={worstCase(fallbacks)}
            onChange={(v) => handle.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { sarvamDown: v, aiDown: v, noGps: v, basicPhone: v } })}
          />
          {FALLBACK_SWITCHES.map((f) => (
            <Switch
              key={f.key}
              testId={`fallback-${f.key}`}
              label={f.label}
              hint={f.hint}
              checked={fallbacks[f.key]}
              onChange={(v) => handle.dispatch({ type: 'SET_DEMO_FALLBACKS', fallbacks: { ...fallbacks, [f.key]: v } })}
            />
          ))}
          {/* Unmissable during a pitch: zero-key verification of the whole journey. */}
          <button
            type="button"
            data-testid="open-eval-inspector"
            aria-pressed={local.inspector}
            onClick={() => {
              setOpen(false);
              toggleInspector();
            }}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-3 py-2.5 text-sm font-bold text-white shadow ring-2 ring-violet-300 hover:bg-violet-500"
          >
            {local.inspector ? 'Close Eval Inspector (Shift+E)' : 'Open Eval Inspector (Shift+E)'}
          </button>
          <div className="mt-2 px-1">
            <ExportButton kind="mlc" />
          </div>
          <hr className="my-2 border-slate-100" />
          <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Scripted scenarios · no mic needed</p>
          {DEMO_SCENARIOS.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setOpen(false);
                void demo.run(s.id);
              }}
              className="w-full rounded-xl px-3 py-2 text-left hover:bg-slate-100"
            >
              <span className="block text-sm font-semibold">
                {i + 1}. {s.label}
                {local.demo === s.id && <span className="ml-2 text-xs font-medium text-emerald-600">running</span>}
              </span>
              <span className="block text-xs text-slate-500">{s.description}</span>
            </button>
          ))}

          <hr className="my-2 border-slate-100" />
          <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Simulations</p>
          <Switch
            label="Simulate blurry photo"
            hint='Next photo shows "Photo saaf nahi" and voice continues'
            checked={local.simulateBlurry}
            onChange={(v) => handle.setLocal({ simulateBlurry: v })}
          />
          <Switch
            label="Caller dialect: बुंदेली"
            hint="The 108 caller hears and sees Bundeli (off: standard Hindi)"
            testId="dialect-bundeli"
            checked={local.dialect === 'bun'}
            onChange={(v) => handle.setLocal({ dialect: v ? 'bun' : 'hi' })}
          />
          <Switch
            label="Road Noise Test"
            hint="Noisy scene now: the call falls back to a yes / no breathing question (key 1 = CPR on the keypad)"
            checked={local.noiseTest}
            disabled={!state.started || state.handoffAt !== null}
            onChange={(v) => {
              handle.setLocal({ noiseTest: v });
              if (v) bystander.triggerNoiseFallback();
            }}
          />
          <Switch
            label="Ambulance fast-forward ×10"
            hint="Simulated 108 unit drives ten times faster (synced to every tab)"
            checked={state.ambulance?.rate === 10}
            disabled={!state.ambulance}
            onChange={(v) => handle.dispatch({ type: 'SET_AMBULANCE_RATE', rate: v ? 10 : 1 })}
          />
          <Switch
            label="Pause ambulance"
            hint="Freeze the simulated 108 unit where it is"
            checked={state.ambulance?.rate === 0}
            disabled={!state.ambulance}
            onChange={(v) => handle.dispatch({ type: 'SET_AMBULANCE_RATE', rate: v ? 0 : 1 })}
          />
          <Switch
            label="Use my live GPS"
            hint="Off: the scene is pinned to the Electronic City / Hosur Road demo corridor (matches the hospitals)"
            checked={liveGps}
            onChange={(v) => setLiveGps(v)}
          />
          <Switch
            label="Simulate offline"
            hint="Queue the EMT brief in localStorage, auto-sync on reconnect"
            checked={local.simulateOffline}
            onChange={(v) => handle.setLocal({ simulateOffline: v })}
          />
          <button
            type="button"
            disabled={!state.started}
            onClick={() => {
              setOpen(false);
              void bystander.handlePhoto(null);
            }}
            className="w-full rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-slate-100 disabled:opacity-40"
          >
            Send sample crash photo
          </button>

          <hr className="my-2 border-slate-100" />
          {local.demo && (
            <button
              type="button"
              onClick={() => demo.stop()}
              className="w-full rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-slate-100"
            >
              Stop demo script
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              resetCase();
            }}
            className="w-full rounded-xl px-3 py-2 text-left text-sm font-semibold text-red-600 hover:bg-red-50"
          >
            Reset Demo (all tabs)
          </button>
        </div>
      )}
    </div>
  );
}

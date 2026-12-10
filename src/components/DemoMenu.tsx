import { useEffect, useRef, useState } from 'react';
import { DEMO_SCENARIOS } from '../engine/demoRunner';
import { sttEngineLabel } from '../audio/sttStats';
import { useAiFailure, useEngines, useSttStats, useVoiceStats } from '../hooks/useEngines';
import { useStore } from '../state/store';
import { AiStatusPill } from './AiStatusPill';
import { VoiceEngineChip } from './VoiceEngineChip';
import { ChevronDownIcon } from './ui/Icons';
import { Switch } from './ui/Switch';
import { liveGpsEnabled, onLiveGpsChange, setLiveGps } from '../logic/liveGps';
import { useSyncExternalStore } from 'react';

export function DemoMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { state, local, handle } = useStore();
  const { demo, bystander, resetCase, toggleInspector } = useEngines();
  const stats = useVoiceStats();
  const aiFailure = useAiFailure();
  const stt = useSttStats();
  const liveGps = useSyncExternalStore(onLiveGpsChange, liveGpsEnabled, liveGpsEnabled);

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
            </p>
            <button
              type="button"
              role="switch"
              aria-checked={local.inspector}
              onClick={() => {
                setOpen(false);
                toggleInspector();
              }}
              title="Eval Inspector: zero-key verification of the whole journey (Shift+E)"
              className="inline-flex items-center gap-2 rounded-full py-1 text-[12px] font-medium text-slate-200 hover:text-white"
            >
              <span className={`relative h-3.5 w-6 rounded-full transition ${local.inspector ? 'bg-violet-500/80' : 'bg-slate-700'}`}>
                <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-slate-200 transition-all ${local.inspector ? 'left-3' : 'left-0.5'}`} />
              </span>
              Eval Inspector
            </button>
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
            label="Road Noise Test"
            hint="Force High-Noise Mode: big one-tap answers on the bystander screen"
            checked={local.noiseTest}
            onChange={(v) => handle.setLocal({ noiseTest: v })}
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

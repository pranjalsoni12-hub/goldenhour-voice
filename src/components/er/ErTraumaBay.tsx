import { useNow } from '../../hooks/useNow';
import { InterventionsStrip } from './InterventionsStrip';
import { ExportButton } from '../emt/ExportButton';
import { liveAmbulance } from '../../logic/telemetry';
import { displayTriage, triageForState } from '../../logic/triage';
import { useStore } from '../../state/store';
import { cn } from '../../utils/misc';
import { formatClock, formatTime } from '../../utils/time';
import { AbcdeTable } from '../emt/AbcdeTable';
import { AlertChips } from '../emt/AlertChips';
import { Countdown } from '../emt/Countdown';
import { GcsPanel } from '../emt/GcsPanel';
import { MediaThumbs } from '../emt/MediaThumbs';
import { ScenePhotosCard } from '../emt/ScenePhotosCard';
import { PreArrivalBrief } from '../emt/PreArrivalBrief';
import { TranscriptPanel } from '../emt/TranscriptPanel';
import { LiveCallButton } from '../LiveCallButton';
import { TriageBadge } from '../TriageBadge';
import { Card } from '../ui/Card';
import { ErDoctorPanel } from './ErDoctorPanel';
import { ErRouteBanner } from './ErRouteBanner';
import { ErUpdatesFeed } from './ErUpdatesFeed';
import { ReadinessChecklist } from './ReadinessChecklist';

const MIN = 60_000;

/** Hospital receiving screen, synced live over the same BroadcastChannel. */
export function ErTraumaBay() {
  const { state } = useStore();
  const now = useNow(1000);
  const level = displayTriage(state);
  const alert = state.erAlert;
  // With live 108 telemetry: "arrived" means at THIS hospital, and the countdown is the live GPS ETA.
  const live = liveAmbulance(state, now);
  const arrived = live ? (live.status === 'at_hospital' ? live.updatedAt : null) : state.arrivedAt;
  const etaLeft = live ? live.toHospital.etaSeconds * 1000 : alert ? alert.etaAt - now : null;

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 p-4">
      {/* Incoming patient banner */}
      <section
        className={cn(
          'flex flex-wrap items-center gap-5 rounded-2xl p-4 text-white shadow-md',
          alert ? 'bg-slate-900' : 'bg-slate-700',
        )}
      >
        <TriageBadge level={level} large />
        <div className="min-w-[14rem]">
          <div className="text-xs font-bold uppercase tracking-widest text-slate-300">
            {state.started ? 'Incoming trauma patient' : 'Trauma bay · standby'}
          </div>
          <div className="font-mono text-xl font-bold">{state.caseId ?? 'No active case'}</div>
          <div className="text-xs text-slate-300">
            {state.started ? (triageForState(state).reasons.join(' · ') || '—') : 'Waiting for an EMT pre-alert.'}
          </div>
        </div>

        {alert && (
          <span className="inline-flex items-center gap-2 rounded-full bg-red-600 px-4 py-2 text-sm font-black uppercase tracking-wide shadow ring-4 ring-red-500/30">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-white" />
            </span>
            Pre-alert active
          </span>
        )}

        <div className="ml-auto text-right">
          {arrived ? (
            <>
              <div className="text-xs font-bold uppercase tracking-widest text-emerald-300">Patient arrived</div>
              <div className="font-mono text-4xl font-black">{formatTime(arrived)}</div>
            </>
          ) : (alert || live) && etaLeft !== null ? (
            <>
              <div className="text-xs font-bold uppercase tracking-widest text-slate-300">{live ? 'ETA · live 108 GPS' : 'ETA (est.)'}</div>
              <div className={cn('font-mono text-4xl font-black tabular-nums', etaLeft <= 2 * MIN && 'text-amber-300')}>
                {etaLeft > 0 ? formatClock(etaLeft) : 'Due now'}
              </div>
              <div className="text-[11px] text-slate-400">
                {alert ? `Alert ${formatTime(alert.sentAt)} · ${alert.mode === 'auto' ? 'auto-sent' : 'sent by EMT'}` : 'No pre-alert yet'}
              </div>
            </>
          ) : (
            <>
              <div className="text-xs font-bold uppercase tracking-widest text-slate-300">ETA</div>
              <div className="font-mono text-4xl font-black text-slate-400">--:--</div>
            </>
          )}
        </div>
      </section>

      <ErRouteBanner />

      <ErUpdatesFeed />
      <LiveCallButton />

      {alert && (
        <div className="flex flex-wrap gap-2">
          {alert.reasons.map((r) => (
            <span key={r} className="rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-800 ring-1 ring-red-200">
              {r}
            </span>
          ))}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_minmax(320px,400px)]">
        <div className="space-y-4">
          <ErDoctorPanel />
          <InterventionsStrip />
          <PreArrivalBrief />
          <AbcdeTable confirmedOnly />
          <div className="grid gap-4 xl:grid-cols-2">
            <GcsPanel />
            <AlertChips />
          </div>
          <TranscriptPanel title="Clinical transcript" />
        </div>
        <div className="space-y-4">
          <Card title="Door-to targets" right={<span className="text-xs text-slate-400">{arrived ? 'running' : 'start on arrival'}</span>}>
            <div className="grid grid-cols-3 gap-2">
              <Countdown label="Doctor" sub="5m" now={now} totalMs={5 * MIN} deadline={arrived ? arrived + 5 * MIN : null} idleText="on arrival" />
              <Countdown label="Blood" sub="15m" now={now} totalMs={15 * MIN} deadline={arrived ? arrived + 15 * MIN : null} idleText="on arrival" />
              <Countdown label="CT" sub="30m" now={now} totalMs={30 * MIN} deadline={arrived ? arrived + 30 * MIN : null} idleText="on arrival" />
            </div>
          </Card>
          <ReadinessChecklist />
          <ExportButton kind="mlc" />
          <ScenePhotosCard mode="er" />
          <MediaThumbs />
        </div>
      </div>
    </div>
  );
}

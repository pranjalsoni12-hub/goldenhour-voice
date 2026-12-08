import { EmtRouteBanner } from './EmtRouteBanner';
import { useStore } from '../../state/store';
import { FlagChips } from '../FlagChips';
import { LiveCallButton } from '../LiveCallButton';
import { DestinationChip } from './DestinationChip';
import { Card } from '../ui/Card';
import { AbcdeTable } from './AbcdeTable';
import { AlertChips } from './AlertChips';
import { EmtVoicePanel } from './EmtVoicePanel';
import { ExportButton } from './ExportButton';
import { GcsPanel } from './GcsPanel';
import { GearChecklist } from './GearChecklist';
import { GpsCard } from './GpsCard';
import { MediaThumbs } from './MediaThumbs';
import { PreArrivalBrief } from './PreArrivalBrief';
import { ReferenceTable } from './ReferenceTable';
import { StatusBar } from './StatusBar';
import { TranscriptPanel } from './TranscriptPanel';

export function EmtDashboard() {
  const { state } = useStore();
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 p-4">
      {!state.started && (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-4 text-sm text-slate-600">
          <b>Waiting for a bystander case…</b> Open the <i>Bystander WhatsApp</i> view in another tab and tap <b>Start Live Voice &amp; Share GPS</b>, or
          run a scenario from <b>Demo ▾</b>. This dashboard updates live across tabs.
        </div>
      )}

      <StatusBar />
      <EmtRouteBanner />
      <div className="flex flex-wrap items-center gap-2">
        <LiveCallButton />
        <DestinationChip />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(300px,380px)_1fr]">
        <div className="space-y-4">
          <GpsCard />
          <MediaThumbs allowUpload />
          <Card title="Detected flags">
            <FlagChips flags={state.flags} emptyText="No flags yet - detected from bystander speech." />
          </Card>
          <GearChecklist />
        </div>

        <div className="space-y-4">
          <PreArrivalBrief />
          <AbcdeTable />
          <div className="grid gap-4 xl:grid-cols-2">
            <EmtVoicePanel />
            <div className="space-y-4">
              <GcsPanel />
              <AlertChips />
              <ExportButton />
            </div>
          </div>
          <TranscriptPanel />
        </div>
      </div>

      <ReferenceTable />
    </div>
  );
}

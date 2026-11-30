import { useState } from 'react';
import { useStore } from '../../state/store';
import { DownloadIcon } from '../ui/Icons';

export function ExportButton() {
  const { state } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onExport = async () => {
    setBusy(true);
    setError(null);
    try {
      // Code-split: jsPDF only loads when a report is requested.
      const { exportMlcReport } = await import('../../report/mlcReport');
      exportMlcReport(state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create PDF');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button
        type="button"
        disabled={!state.started || busy}
        onClick={onExport}
        className="flex w-full items-center justify-center gap-2 rounded-2xl bg-red-700 px-4 py-3.5 text-base font-bold text-white shadow hover:bg-red-800 disabled:opacity-40"
      >
        <DownloadIcon className="h-5 w-5" />
        {busy ? 'Generating PDF…' : 'Export MLC Report'}
      </button>
      <p className="mt-1 text-center text-[11px] text-slate-500">
        PDF: timestamp, GPS, transcript, flags, vitals, GCS, triage, first-aid steps.
      </p>
      {error && <p className="mt-1 text-center text-xs text-red-600">{error}</p>}
    </div>
  );
}

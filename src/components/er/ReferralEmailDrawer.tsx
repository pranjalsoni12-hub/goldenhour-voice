import { useState } from 'react';
import { postOptional } from '../../companion/optionalApi';
import { buildReferralEmail } from '../../report/referralEmail';
import { useStore } from '../../state/store';
import { formatTime } from '../../utils/time';

/**
 * Hospital Referral Email preview + send. With an email provider configured on the server
 * (/api/referral) it is really sent; otherwise (zero-key, Docker) a timestamped receipt is
 * logged at once. Copy and Open in Mail always work.
 */
export function ReferralEmailDrawer({ onClose }: { onClose: () => void }) {
  const { state, handle } = useStore();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const email = buildReferralEmail(state, Date.now(), note);
  const sent = state.referral?.email;

  const send = async () => {
    setBusy(true);
    const res = await postOptional('/api/referral', { subject: email.subject, text: email.text, recipient: email.recipient }, 8000);
    handle.dispatch({ type: 'REFERRAL_EMAIL', mode: res?.sent === true ? 'sent' : 'receipt', recipient: email.recipient });
    setBusy(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${email.subject}\n\n${email.text}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    // A compact drawer (no backdrop): the top bar and the rest of the ER screen stay usable.
    <div className="fixed bottom-0 right-0 z-[55] w-full p-0 sm:bottom-4 sm:right-4 sm:w-[34rem] sm:p-0" role="dialog" aria-label="Hospital referral email" data-testid="referral-email">
      <div className="max-h-[75dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl ring-1 ring-slate-300 sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Hospital referral email</p>
            <h3 className="text-base font-bold text-slate-900">To: {email.recipient}</h3>
            <p className="truncate text-xs text-slate-500">{email.subject}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full px-2 py-1 text-slate-500 hover:bg-slate-100">
            ✕
          </button>
        </div>
        <dl className="mt-3 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
          {email.fields
            .filter((f) => f.label !== 'Referring ER note')
            .map((f) => (
              <div key={f.label} className="grid grid-cols-[9.5rem_1fr] gap-2 px-3 py-1.5 text-sm">
                <dt className="text-[11px] font-semibold uppercase text-slate-400">{f.label}</dt>
                <dd className={f.label === 'Do NOT give' ? 'font-semibold text-red-700' : 'text-slate-800'}>{f.value}</dd>
              </div>
            ))}
        </dl>
        <label className="mt-3 block text-[11px] font-semibold uppercase text-slate-400">
          Referring ER note
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder={email.fields.find((f) => f.label === 'Referring ER note')?.value}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal normal-case text-slate-800 outline-none focus:border-sky-500"
          />
        </label>
        {sent && (
          <p data-testid="referral-receipt" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-200">
            ✓ Referral email {sent.mode === 'sent' ? 'sent' : 'sent (receipt logged)'} to {sent.recipient} · {formatTime(sent.at)}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="send-referral-email"
            disabled={busy}
            onClick={() => void send()}
            className="rounded-full bg-sky-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-sky-500 disabled:opacity-50"
          >
            {busy ? 'Sending…' : sent ? 'Send again' : 'Send Referral Email'}
          </button>
          <button type="button" onClick={() => void copy()} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
            {copied ? 'Copied ✓' : 'Copy'}
          </button>
          <a
            href={`mailto:?subject=${encodeURIComponent(email.subject)}&body=${encodeURIComponent(email.text)}`}
            className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
          >
            Open in Mail
          </a>
        </div>
      </div>
    </div>
  );
}

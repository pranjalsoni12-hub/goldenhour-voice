import type { ReactNode } from 'react';
import { Card } from '../ui/Card';

type Row = { term: ReactNode; meaning: string };

const TRIAGE: Row[] = [
  { term: <Pill className="bg-red-600 text-white">RED</Pill>, meaning: 'Immediate - not breathing / CPR, RR > 30, GCS ≤ 8, SBP < 90, or SpO2 < 90.' },
  { term: <Pill className="bg-amber-400 text-amber-950">YELLOW</Pill>, meaning: 'Urgent - not walking, no RED criteria.' },
  { term: <Pill className="bg-emerald-600 text-white">GREEN</Pill>, meaning: 'Delayed - walking, no RED criteria.' },
  { term: <Pill className="bg-slate-200 text-slate-600">STANDBY</Pill>, meaning: 'No active case.' },
];

const TIMERS: Row[] = [
  { term: 'TXA', meaning: '3-hour window from the crash to give Tranexamic Acid (bleeding trauma).' },
  { term: 'Doctor', meaning: '5-minute target for the ER physician at the bedside after arrival.' },
  { term: 'Blood', meaning: '15-minute target for blood cross-match / emergency release.' },
  { term: 'CT', meaning: '30-minute target for the trauma CT scan.' },
];

const SURVEY: Row[] = [
  { term: 'A · Airway', meaning: 'Is the airway open and protected? C-spine control in trauma.' },
  { term: 'B · Breathing', meaning: 'Rate, effort, SpO2 - is oxygenation adequate?' },
  { term: 'C · Circulation', meaning: 'Pulse, BP, bleeding control - is there shock?' },
  { term: 'D · Disability', meaning: 'Consciousness (GCS), pupils, glucose.' },
  { term: 'E · Exposure', meaning: 'Find all injuries, then keep the patient warm.' },
  { term: 'GCS', meaning: 'Eyes (1–4) + Verbal (1–5) + Motor (1–6) = 3–15. ≤ 8 = severe head injury / airway at risk.' },
];

function Pill({ className, children }: { className: string; children: ReactNode }) {
  return <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-black ${className}`}>{children}</span>;
}

function Table({ caption, rows }: { caption: string; rows: Row[] }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="mb-1.5 text-left text-xs font-bold uppercase tracking-wide text-slate-500">{caption}</caption>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r, i) => (
          <tr key={i} className="align-top">
            <th scope="row" className="w-32 py-1.5 pr-3 font-semibold text-slate-800">
              {r.term}
            </th>
            <td className="py-1.5 text-slate-600">{r.meaning}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ReferenceTable() {
  return (
    <Card title="Clinical terms & timers reference">
      <div className="grid gap-6 lg:grid-cols-3">
        <Table caption="Triage levels" rows={TRIAGE} />
        <Table caption="Timers" rows={TIMERS} />
        <Table caption="WHO ABCDE & GCS" rows={SURVEY} />
      </div>
      <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
        Guidance sources: IFRC International First Aid, Resuscitation &amp; Education Guidelines 2025 · WHO Basic Emergency Care (BEC).
        Bystander scripts are condensed from these; the bot never diagnoses.
      </p>
    </Card>
  );
}

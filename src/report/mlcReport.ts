import { jsPDF } from 'jspdf';
import { hospitalById } from '../data/hospitals';
import { buildHandoverReport } from './handoverReport';
import { SCENE_TAG_LABEL } from '../logic/scenePhotos';
import { buildBrief, buildNextSteps } from '../logic/brief';
import { describeGcs, gcsOf } from '../logic/gcs';
import { triageForState } from '../logic/triage';
import { FLAG_META, type SharedState, type TriageLevel, type VitalsValues } from '../types';
import { formatDateTime, formatTime } from '../utils/time';
import { pdfSafe } from '../utils/translit';

const TRIAGE_RGB: Record<TriageLevel, [number, number, number]> = {
  RED: [220, 38, 38],
  YELLOW: [234, 179, 8],
  GREEN: [22, 163, 74],
};

function vitalsLine(v: VitalsValues): string {
  const parts: string[] = [];
  if (v.airway) parts.push(`Airway: ${v.airway}`);
  if (v.spo2 !== undefined) parts.push(`SpO2 ${v.spo2}%`);
  if (v.sbp !== undefined) parts.push(`BP ${v.sbp}/${v.dbp ?? '-'} mmHg`);
  if (v.rr !== undefined) parts.push(`RR ${v.rr}/min`);
  if (v.hr !== undefined) parts.push(`HR ${v.hr}/min`);
  if (v.gcsE !== undefined || v.gcsV !== undefined || v.gcsM !== undefined) {
    parts.push(`GCS E${v.gcsE ?? '?'} V${v.gcsV ?? '?'} M${v.gcsM ?? '?'}`);
  }
  return parts.join(' | ') || '-';
}

/** Build the Medico-Legal Case report as a jsPDF document. */
/**
 * 'mlc' = the ER's Medico-Legal Case report (a doctor issues it). 'handover' = the crew's plain
 * Pre-Hospital Handover Summary - same facts, no MLC wording (an EMT cannot issue an MLC).
 */
export type ReportKind = 'mlc' | 'handover';

export function buildMlcPdf(state: SharedState, now = Date.now(), kind: ReportKind = 'mlc'): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 15;
  const CW = W - 2 * M;
  const LINE = 4.6;
  let y = 0;

  const ensure = (h: number) => {
    if (y + h > H - 18) {
      doc.addPage();
      y = M;
    }
  };

  const section = (title: string) => {
    ensure(14);
    y += 4;
    doc.setFillColor(241, 245, 249);
    doc.rect(M, y - 4.8, CW, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title.toUpperCase(), M + 2, y);
    y += 6.5;
  };

  const kv = (label: string, value: string) => {
    doc.setFontSize(9.5);
    const lines = doc.splitTextToSize(pdfSafe(value || '-'), CW - 48) as string[];
    ensure(lines.length * LINE + 1);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(pdfSafe(label), M + 2, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(lines, M + 48, y);
    y += lines.length * LINE + 0.8;
  };

  const para = (text: string, opts: { indent?: number; color?: [number, number, number]; size?: number } = {}) => {
    const indent = opts.indent ?? 2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(opts.size ?? 9.2);
    doc.setTextColor(...(opts.color ?? [15, 23, 42]));
    const lines = doc.splitTextToSize(pdfSafe(text), CW - indent - 2) as string[];
    ensure(lines.length * LINE);
    doc.text(lines, M + indent, y);
    y += lines.length * LINE + 0.6;
  };

  // ---------- Header band ----------
  doc.setFillColor(153, 27, 27);
  doc.rect(0, 0, W, 27, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(kind === 'mlc' ? 'MEDICO-LEGAL CASE (MLC) REPORT' : 'PRE-HOSPITAL HANDOVER SUMMARY', M, 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    kind === 'mlc'
      ? 'GoldenHour Voice - issued by the receiving ER doctor (prehospital log attached; not a diagnosis)'
      : 'GoldenHour Voice - ambulance crew handover (not a medico-legal report; the receiving ER issues the MLC)',
    M,
    19,
  );
  doc.text(`Generated ${formatDateTime(now)}`, W - M, 19, { align: 'right' });
  y = 36;

  const report = buildHandoverReport(state);

  // ---------- Triage pill ----------
  const triage = triageForState(state);
  doc.setFillColor(...TRIAGE_RGB[triage.level]);
  doc.roundedRect(M, y - 6, 42, 10, 2, 2, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`TRIAGE ${triage.level}`, M + 21, y + 0.6, { align: 'center' });
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(pdfSafe(triage.reasons.join('; ')), M + 46, y + 0.4);
  y += 10;

  // ---------- Case ----------
  section('Case details');
  kv('Case ID', state.caseId ?? '-');
  kv(kind === 'mlc' ? 'Informant (108 caller)' : '108 caller', `${report.caller}${state.callerName?.anonymous ? ' - declined to give a name (Section 134A)' : ''}`);
  kv('Scene location', report.location);
  kv('Caller media (live link)', report.callerMedia);
  kv('Report timestamp', formatDateTime(now));
  kv('Crash clock start', state.crashTime ? formatDateTime(state.crashTime) : '-');
  kv('TXA window ends', state.crashTime ? formatDateTime(state.crashTime + 3 * 3600_000) : '-');
  kv('Ambulance arrived', state.arrivedAt ? formatDateTime(state.arrivedAt) : 'Not yet marked');
  kv(
    'ER pre-alert',
    state.erAlert
      ? `${formatDateTime(state.erAlert.sentAt)} (${state.erAlert.mode}) - ${state.erAlert.reasons.join('; ')}`
      : 'Not sent',
  );
  kv('Patient walking', state.walking ? 'Yes' : 'No');
  kv('Handoff', report.handoff);
  kv('Destination', report.destination);
  if (report.photos) kv('Photos', report.photos);
  if (report.bystanderGaps.length) kv('Bystander first-aid gaps', report.bystanderGaps.join('; '));
  if (report.voiceIndicators.length) kv('Voice-reported trauma indicators (108 call)', report.voiceIndicators.join('; '));
  kv('Interventions', report.interventions.length ? report.interventions.map((g) => `${g.item} ${formatTime(g.at)}`).join(', ') : 'None recorded');
  kv(
    'GPS',
    state.gps
      ? `${state.gps.lat.toFixed(5)}, ${state.gps.lng.toFixed(5)} (${state.gps.source === 'device' ? `device GPS, +/-${state.gps.accuracy ?? '?'} m` : 'fallback location'}) - https://maps.google.com/?q=${state.gps.lat},${state.gps.lng}`
      : '-',
  );

  // ---------- Pre-arrival brief ----------
  section('Pre-arrival brief & recommended next steps');
  buildBrief(state, now).forEach((line) => para(`- ${line}`));
  y += 1;
  buildNextSteps(state, now).forEach((st, i) => para(`${i + 1}. ${st.text}  [${st.because}]`, { indent: 4 }));

  // ---------- Flags ----------
  section('Detected flags (from bystander speech)');
  para(state.flags.length ? state.flags.map((f) => `${FLAG_META[f].label} [${f}]`).join(', ') : 'None detected');

  // ---------- Vitals ----------
  section('Vitals (EMT voice handoff)');
  const v = state.vitals;
  kv('Airway', v.airway ?? '-');
  kv('SpO2', v.spo2 !== undefined ? `${v.spo2}%` : '-');
  kv('Blood pressure', v.sbp !== undefined ? `${v.sbp}/${v.dbp ?? '-'} mmHg` : '-');
  kv('Respiratory rate', v.rr !== undefined ? `${v.rr}/min` : '-');
  kv('Heart rate', v.hr !== undefined ? `${v.hr}/min` : '-');
  if (report.trends.length) kv('Spoken trends', report.trends.map((t) => `${t.label} ${t.trend}`).join(', '));
  if (Object.keys(state.pendingVitals).length) {
    kv('UNCONFIRMED', `${vitalsLine(state.pendingVitals)} (not read back / not confirmed - excluded from triage)`);
  }

  // ---------- GCS ----------
  section('Glasgow Coma Scale');
  const total = gcsOf(v);
  kv('Eyes (E)', v.gcsE !== undefined ? `E${v.gcsE} - ${describeGcs('E', v.gcsE)}` : '-');
  kv('Verbal (V)', v.gcsV !== undefined ? `V${v.gcsV} - ${describeGcs('V', v.gcsV)}` : '-');
  kv('Motor (M)', v.gcsM !== undefined ? `M${v.gcsM} - ${describeGcs('M', v.gcsM)}` : '-');
  kv('Total', total !== null ? `GCS ${total}/15` : 'Incomplete');

  if (report.abcdeNotes.length) {
    section('ABCDE observations (by voice)');
    report.abcdeNotes.forEach((n) => kv(n.letter, n.note));
  }

  if (state.vitalsLog.length) {
    section('Confirmed vitals log');
    state.vitalsLog.forEach((entry) => para(`${formatTime(entry.ts, true)}  ${vitalsLine(entry.values)}`));
  }

  // ---------- Doctor's Hub ----------
  if (report.specialistOrders.length || report.doNotGive.length) {
    section("Specialist orders (Doctor's Hub) - verbal, as said by the specialist");
    report.specialistOrders.forEach((o) =>
      para(
        `[${formatTime(o.at, true)}] ${pdfSafe(o.text)}  -  ${pdfSafe(o.by)}  -  ${o.status}${o.ackAt ? `, EMT ack ${formatTime(o.ackAt, true)}` : ''}${o.startedAt ? `, started ${formatTime(o.startedAt, true)}` : ''}`,
      ),
    );
    report.doNotGive.forEach((d) => para(`DO NOT GIVE: ${pdfSafe(d.text.replace(/^NO /, ''))}  -  ${pdfSafe(d.by)} ${formatTime(d.at, true)}`));
  }
  if (Object.keys(state.doorTargets ?? {}).length) {
    section('Door-to targets');
    for (const [id, t] of Object.entries(state.doorTargets)) {
      if (t) para(`${id.toUpperCase()}: ${t.readyAt ? `ready ${formatTime(t.readyAt, true)}` : ''}${t.doneAt ? `, done ${formatTime(t.doneAt, true)}` : ''}`);
    }
  }
  if (state.referral) {
    section('Referral');
    const to = hospitalById(state.referral.to)?.name ?? state.referral.to;
    para(`Referred to ${pdfSafe(to)} at ${formatTime(state.referral.at, true)}${state.referral.email ? `; referral email ${state.referral.email.mode} ${formatTime(state.referral.email.at, true)}` : ''}`);
  }

  // ---------- First aid ----------
  section('First-aid steps given (IFRC / WHO BEC)');
  if (state.stepsGiven.length === 0) para('None');
  state.stepsGiven.forEach((st, i) => para(`${i + 1}. [${formatTime(st.ts, true)}] ${st.roman}  -  ${st.en}`));

  // ---------- Photos ----------
  // Two blocks, each with its own row: the EMT's tagged evidence always prints, however many
  // photos / video frames the caller sent from the live link.
  type PdfPhoto = { url: string; caption: string };
  const photoRow = (title: string, items: PdfPhoto[]) => {
    ensure(50);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(pdfSafe(title), M + 2, y);
    y += 3;
    items.forEach((p, i) => {
      const x = M + 2 + i * 45;
      const format = p.url.startsWith('data:image/jpeg') ? 'JPEG' : p.url.startsWith('data:image/png') ? 'PNG' : null;
      let drawn = false;
      if (format) {
        try {
          doc.addImage(p.url, format, x, y, 42, 31);
          drawn = true;
        } catch {
          // unreadable image - placeholder below
        }
      }
      if (!drawn) {
        doc.setDrawColor(203, 213, 225);
        doc.rect(x, y, 42, 31);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.setTextColor(100, 116, 139);
        doc.text('image attached (preview not embeddable)', x + 2, y + 16, { maxWidth: 38 });
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(71, 85, 105);
      doc.text(pdfSafe(p.caption), x, y + 35);
    });
    doc.setTextColor(15, 23, 42);
    y += 40;
  };
  const scenePhotos: PdfPhoto[] = state.scenePhotos.map((p) => ({ url: p.dataUrl, caption: `${SCENE_TAG_LABEL[p.tag]} ${formatTime(p.capturedAt)}` }));
  const chatPhotos: PdfPhoto[] = state.messages
    .filter((m) => (m.kind === 'photo' && m.imageUrl?.startsWith('data:image/jpeg')) || (m.kind === 'video' && m.posterUrl?.startsWith('data:image/jpeg')))
    .slice(0, 4)
    .map((m) => ({ url: (m.kind === 'video' ? m.posterUrl : m.imageUrl) as string, caption: `${m.from === 'emt' ? 'EMT photo' : m.kind === 'video' ? 'Caller video (frame)' : 'Caller photo'} ${formatTime(m.ts)}` }));
  if (scenePhotos.length || chatPhotos.length) {
    section('Scene & ambulance photos');
    if (scenePhotos.length) photoRow(`EMT scene & injury photos (${scenePhotos.length})`, scenePhotos);
    if (chatPhotos.length) photoRow(`Caller live-link media (${chatPhotos.length})`, chatPhotos);
  }

  // ---------- Transcript ----------
  section('Transcript');
  if (state.transcript.length === 0) para('No transcript.');
  report.transcript.forEach((t, i) => {
    const en = state.transcript[i]?.en;
    para(`[${formatTime(t.ts, true)}] ${t.label}: ${t.text}${en ? `  (${en})` : ''}`, {
      color: t.speaker === 'bot' || t.speaker === 'system' ? [71, 85, 105] : [15, 23, 42],
    });
  });

  // ---------- Footer on every page ----------
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(M, H - 12, W - M, H - 12);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('GoldenHour Voice prototype - guidance limited to IFRC / WHO Basic Emergency Care steps. No diagnosis.', M, H - 7);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 7, { align: 'right' });
  }

  return doc;
}

export function exportMlcReport(state: SharedState, kind: ReportKind = 'mlc'): void {
  const now = Date.now();
  const doc = buildMlcPdf(state, now, kind);
  const stamp = formatDateTime(now).replace(/[: ]/g, '-');
  doc.save(`${kind === 'mlc' ? 'MLC' : 'Handover'}_${state.caseId ?? 'case'}_${stamp}.pdf`);
}

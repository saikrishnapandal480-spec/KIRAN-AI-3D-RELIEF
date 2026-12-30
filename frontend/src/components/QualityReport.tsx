import { CheckCircle2, AlertTriangle, XCircle, ShieldCheck } from 'lucide-react';
import type { QualityReport } from '../types';

interface QualityReportProps {
  report?: QualityReport | null;
}

export function QualityReportView({ report }: QualityReportProps) {
  if (!report) {
    return (
      <div className="rounded-xl border border-white/[0.06] bg-obsidian-950/60 p-4 text-center text-xs text-slate-400">
        Quality report not yet generated.
      </div>
    );
  }

  const badge =
    report.overall_status === 'pass'
      ? { bg: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200', label: 'VERIFIED PASS' }
      : report.overall_status === 'warn'
      ? { bg: 'bg-amber-500/15 border-amber-500/35 text-amber-200', label: 'PASS WITH ADVISORIES' }
      : { bg: 'bg-rose-500/15 border-rose-500/35 text-rose-200', label: 'DEFECT DETECTED' };

  return (
    <div className="space-y-3">
      <div className={`flex items-center justify-between rounded-xl border p-3 ${badge.bg}`}>
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" />
          <div>
            <div className="font-display text-xs font-bold tracking-wider">{badge.label}</div>
            <div className="text-[10px] opacity-80">12-Point Geometric, AI Depth & CNC Check</div>
          </div>
        </div>
        <div className="font-mono text-xl font-bold">{report.overall_score.toFixed(0)}</div>
      </div>

      <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
        {report.checks.map((c) => (
          <div
            key={c.key}
            className="rounded-lg border border-white/[0.06] bg-obsidian-950/75 px-3 py-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                {c.status === 'pass' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                {c.status === 'warn' && <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />}
                {c.status === 'fail' && <XCircle className="h-3.5 w-3.5 text-rose-400" />}
                {c.label}
              </div>
              <span className="font-mono text-[10px] text-bronze-200">{c.value}</span>
            </div>
            <p className="mt-1 pl-5 text-[10px] leading-snug text-slate-400">{c.message}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

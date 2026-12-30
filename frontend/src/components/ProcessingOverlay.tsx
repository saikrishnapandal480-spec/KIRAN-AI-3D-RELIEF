import { CheckCircle2, Loader2, XCircle, Clock, StopCircle, AlertTriangle } from 'lucide-react';
import type { ProjectDetail } from '../types';

interface ProcessingOverlayProps {
  projects: ProjectDetail[];
  onCancel: (id: string) => void;
  onDismiss: () => void;
  onOpenProject: (project: ProjectDetail) => void;
}

export function ProcessingOverlay({
  projects,
  onCancel,
  onDismiss,
  onOpenProject,
}: ProcessingOverlayProps) {
  if (projects.length === 0) return null;

  const allDone = projects.every((p) => ['completed', 'failed', 'cancelled'].includes(p.status));

  return (
    <div className="fixed inset-x-0 bottom-0 z-50 border-t border-bronze-400/25 bg-obsidian-950/95 shadow-2xl backdrop-blur-lg">
      <div className="mx-auto max-w-[1600px] px-4 py-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {!allDone ? (
              <Loader2 className="h-4 w-4 animate-spin text-bronze-300" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            )}
            <span className="font-display text-xs font-bold tracking-wide text-slate-100">
              {allDone ? 'AI RELIEF PIPELINE FINISHED' : '16-STAGE AI BAS-RELIEF PIPELINE ACTIVE'}
            </span>
          </div>
          {allDone && (
            <button
              onClick={onDismiss}
              className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-white/[0.06] hover:text-white"
            >
              Dismiss
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {projects.map((p) => (
            <div
              key={p.id}
              className="rounded-lg border border-white/[0.08] bg-obsidian-900 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        p.engine === 'face'
                          ? 'bg-bronze-500/20 text-bronze-200'
                          : 'bg-sky-500/20 text-sky-200'
                      }`}
                    >
                      {p.engine === 'face' ? 'Engine A' : 'Engine B'}
                    </span>
                    <span className="truncate text-xs font-semibold text-white">{p.name}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-400">
                    {p.error ? (
                      <span className="text-rose-400">{p.error}</span>
                    ) : (
                      p.current_stage
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-bronze-200">
                    {p.progress.toFixed(0)}%
                  </span>
                  {p.status === 'processing' || p.status === 'queued' ? (
                    <button
                      onClick={() => onCancel(p.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                      title="Cancel job"
                    >
                      <StopCircle className="h-3.5 w-3.5" />
                    </button>
                  ) : p.status === 'completed' ? (
                    <button
                      onClick={() => onOpenProject(p)}
                      className="rounded-md bg-bronze-500/25 px-2.5 py-1 text-[11px] font-semibold text-bronze-200 ring-1 ring-bronze-400/40 hover:bg-bronze-500/35"
                    >
                      Open 3D
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-obsidian-950">
                <div
                  className={`h-full transition-all duration-300 ${
                    p.status === 'failed'
                      ? 'bg-rose-500'
                      : p.status === 'completed'
                      ? 'bg-emerald-400'
                      : 'bg-gradient-to-r from-bronze-500 to-bronze-300'
                  }`}
                  style={{ width: `${Math.max(2, p.progress)}%` }}
                />
              </div>

              <div className="mt-2 flex flex-wrap gap-1">
                {p.stages.map((s) => (
                  <span
                    key={s.id}
                    title={`${s.label}${s.detail ? ` — ${s.detail}` : ''}${s.duration_ms ? ` (${(s.duration_ms / 1000).toFixed(2)}s)` : ''}`}
                    className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                      s.status === 'done'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : s.status === 'running'
                        ? 'bg-bronze-500/25 text-bronze-200 ring-1 ring-bronze-400/40'
                        : s.status === 'error'
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-white/[0.03] text-slate-500'
                    }`}
                  >
                    {s.status === 'done' && <CheckCircle2 className="h-2.5 w-2.5" />}
                    {s.status === 'running' && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                    {s.status === 'error' && <XCircle className="h-2.5 w-2.5" />}
                    {s.status === 'pending' && <Clock className="h-2.5 w-2.5" />}
                    {s.id.split('_')[1]}
                  </span>
                ))}
              </div>

              {p.status === 'failed' && (
                <div className="mt-1.5 flex items-center gap-1 text-[10px] text-rose-300">
                  <AlertTriangle className="h-3 w-3" /> Check backend logs or try a lower quality preset / CPU fallback model.
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

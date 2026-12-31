import { useState } from 'react';
import { Trash2, ExternalLink, Download, CheckCircle2, Clock, XCircle, Layers } from 'lucide-react';
import { api } from '../api/client';
import type { ProjectSummary } from '../types';

interface ProjectHistoryProps {
  projects: ProjectSummary[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onDownloadLocal?: (projectId: string, fmt: 'stl') => Promise<void>;
  onRefresh: () => void;
}

export function ProjectHistory({
  projects,
  onOpen,
  onDelete,
  onDownloadLocal,
  onRefresh,
}: ProjectHistoryProps) {
  const [filter, setFilter] = useState<'all' | 'face' | 'complete'>('all');

  const items = projects.filter((p) => (filter === 'all' ? true : p.engine === filter));

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 lg:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
        <div>
          <h2 className="font-display text-xl font-bold text-white">Project History</h2>
          <p className="text-xs text-slate-400">
            Persistent archive of generated Engine A (Face Relief) and Engine B (Complete Photo Relief) models.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-white/[0.07] bg-obsidian-900 p-1">
            {(['all', 'face', 'complete'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition ${
                  filter === f ? 'bg-bronze-500/25 text-bronze-200' : 'text-slate-400 hover:text-white'
                }`}
              >
                {f === 'all' ? 'All Models' : f === 'face' ? 'Engine A · Face' : 'Engine B · Complete'}
              </button>
            ))}
          </div>
          <button
            onClick={onRefresh}
            className="rounded-lg border border-white/[0.08] bg-obsidian-900 px-3 py-1.5 text-xs text-slate-300 hover:border-bronze-400/40"
          >
            Refresh
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-xl py-20 text-center">
          <Layers className="mb-3 h-10 w-10 text-slate-600" />
          <div className="text-sm font-semibold text-slate-300">No relief models yet</div>
          <p className="mt-1 text-xs text-slate-500">
            Upload a photograph in the Studio tab and generate Engine A, Engine B, or both.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((p) => (
            <div
              key={p.id}
              className="glass-panel group flex flex-col overflow-hidden rounded-xl transition hover:border-bronze-400/40"
            >
              {/* Split Photo / Depth Preview Thumbnail */}
              <div className="relative grid h-44 grid-cols-2 bg-obsidian-950">
                {p.thumbnail_url ? (
                  <img src={p.thumbnail_url} alt={p.name} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex items-center justify-center text-[10px] text-slate-600">Photo</div>
                )}
                {p.depth_preview_url ? (
                  <img src={p.depth_preview_url} alt="Depth" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex items-center justify-center text-[10px] text-slate-600">
                    {p.status}
                  </div>
                )}
                <span
                  className={`absolute left-2 top-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase backdrop-blur ${
                    p.engine === 'face'
                      ? 'bg-bronze-500/80 text-obsidian-950'
                      : 'bg-sky-500/80 text-obsidian-950'
                  }`}
                >
                  {p.engine === 'face' ? 'Face A' : 'Full B'}
                </span>
                {p.overall_score !== null && p.overall_score !== undefined && (
                  <span className="absolute right-2 top-2 rounded bg-obsidian-950/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 backdrop-blur">
                    QC {p.overall_score.toFixed(0)}
                  </span>
                )}
              </div>

              <div className="flex flex-1 flex-col justify-between p-3">
                <div>
                  <div className="truncate text-xs font-semibold text-white">{p.name}</div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-400">
                    {p.status === 'completed' && <CheckCircle2 className="h-3 w-3 text-emerald-400" />}
                    {(p.status === 'processing' || p.status === 'queued') && <Clock className="h-3 w-3 text-bronze-300" />}
                    {p.status === 'failed' && <XCircle className="h-3 w-3 text-rose-400" />}
                    <span className="capitalize">{p.status}</span>
                    <span>·</span>
                    <span className="capitalize">{p.quality}</span>
                    {p.watertight && <span className="text-emerald-300">· Watertight</span>}
                  </div>
                  {p.dimensions_mm && (
                    <div className="mt-1 font-mono text-[10px] text-bronze-200/85">
                      {p.dimensions_mm.width_mm} × {p.dimensions_mm.height_mm} × {p.dimensions_mm.total_thickness_mm} mm
                    </div>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-1.5">
                  <button
                    onClick={() => onOpen(p.id)}
                    className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-bronze-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-bronze-200 ring-1 ring-bronze-400/35 hover:bg-bronze-500/30"
                  >
                    <ExternalLink className="h-3 w-3" /> Open
                  </button>
                  {p.status === 'completed' && (
                    <a
                      href={api.downloadUrl(p.id, 'stl')}
                      download
                      onClick={(e) => {
                        if (onDownloadLocal) {
                          e.preventDefault();
                          onDownloadLocal(p.id, 'stl');
                        }
                      }}
                      className="rounded-lg border border-white/[0.1] p-1.5 text-slate-300 hover:border-bronze-400/40 hover:text-bronze-200"
                      title="Download STL (local browser copy when saved)"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <button
                    onClick={() => onDelete(p.id)}
                    className="rounded-lg border border-white/[0.1] p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-400"
                    title="Delete project"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

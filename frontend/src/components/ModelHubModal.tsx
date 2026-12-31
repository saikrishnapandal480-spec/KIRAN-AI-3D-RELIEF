import { useState } from 'react';
import { X, Download, CheckCircle2, HardDrive, Loader2, Cpu } from 'lucide-react';
import type { HardwareStatus, ModelInfo } from '../types';

interface ModelHubModalProps {
  open: boolean;
  onClose: () => void;
  models: ModelInfo[];
  downloadsEnabled: boolean;
  hardware: HardwareStatus | null;
  onDownload: (modelId: string) => Promise<void>;
}

export function ModelHubModal({
  open,
  onClose,
  models,
  downloadsEnabled,
  hardware,
  onDownload,
}: ModelHubModalProps) {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!open) return null;

  const handleDl = async (id: string) => {
    setDownloadingId(id);
    setErr(null);
    try {
      await onDownload(id);
    } catch (e: any) {
      setErr(e?.message || 'Download failed');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="max-h-[88vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-white/[0.1] bg-obsidian-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div>
            <h2 className="font-display text-base font-bold text-white">AI Foundation Model Hub</h2>
            <p className="text-xs text-slate-400">
              Compute: {hardware?.device?.toUpperCase() || 'UNKNOWN'}
              {hardware?.ram_total_gb ? ` · ${hardware.ram_total_gb} GB RAM` : ''}
              {hardware?.onnx_providers?.length
                ? ` · ONNX providers: ${hardware.onnx_providers.join(', ')}`
                : ''}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[72vh] overflow-y-auto p-5">
          {err && (
            <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {err}
            </div>
          )}

          <div className="space-y-3">
            {models.map((m) => (
              <div
                key={m.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.07] bg-obsidian-950/70 p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-white">{m.name}</span>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                      {m.task.replace('_', ' ')}
                    </span>
                    {m.available_local ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Cached Locally
                      </span>
                    ) : (
                      <span className="rounded bg-slate-700/50 px-1.5 py-0.5 text-[10px] text-slate-300">
                        Not Cached
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{m.description}</p>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <HardDrive className="h-3 w-3" /> ~{m.size_mb} MB
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Cpu className="h-3 w-3" /> VRAM {m.vram_gb} GB / RAM {m.ram_gb} GB
                    </span>
                    <span>License: {m.license}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-bronze-200/80">{m.status_note}</div>
                </div>

                <div className="shrink-0">
                  {m.available_local ? (
                    <span className="inline-block rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300">
                      Ready
                    </span>
                  ) : !downloadsEnabled ? (
                    <span
                      className="inline-block rounded-lg border border-white/[0.1] bg-obsidian-900 px-3 py-1.5 text-[11px] font-medium text-slate-400"
                      title="Public model downloads are disabled on this backend. Download locally with scripts/download_models.py."
                    >
                      Server Managed
                    </span>
                  ) : (
                    <button
                      disabled={!m.runtime_ready || downloadingId !== null}
                      onClick={() => handleDl(m.id)}
                      className="flex items-center gap-1.5 rounded-lg border border-bronze-400/40 bg-bronze-500/15 px-3 py-1.5 text-xs font-semibold text-bronze-200 transition hover:bg-bronze-500/25 disabled:opacity-40"
                    >
                      {downloadingId === m.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {m.runtime_ready ? 'Download' : 'Missing Runtime'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

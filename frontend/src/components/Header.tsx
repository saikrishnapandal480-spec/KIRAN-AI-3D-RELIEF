import { Cpu, Layers, History, Sliders, Upload, Box, Sparkles, Database, HardDrive } from 'lucide-react';
import type { HardwareStatus } from '../types';
import type { LocalStorageStatus } from '../storage';
import { formatBytes } from '../storage';

export type WorkspaceTab = 'studio' | 'depth' | 'viewport' | 'history';

interface HeaderProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  hardware: HardwareStatus | null;
  storageStatus: LocalStorageStatus | null;
  onRequestPersist: () => void;
  onOpenModels: () => void;
  hasActiveProject: boolean;
  runningCount: number;
}

export function Header({
  activeTab,
  onSelectTab,
  hardware,
  storageStatus,
  onRequestPersist,
  onOpenModels,
  hasActiveProject,
  runningCount,
}: HeaderProps) {
  const tabs: { id: WorkspaceTab; label: string; icon: typeof Upload; disabled?: boolean }[] = [
    { id: 'studio', label: 'Studio', icon: Upload },
    { id: 'depth', label: 'Depth Editor', icon: Sliders, disabled: !hasActiveProject },
    { id: 'viewport', label: '3D Relief & CNC', icon: Box, disabled: !hasActiveProject },
    { id: 'history', label: 'History', icon: History },
  ];

  const isGpu =
    hardware?.device === 'cuda' ||
    hardware?.device === 'gpu' ||
    hardware?.device === 'directml';
  const computeBadge = isGpu
    ? hardware?.gpu_name?.split(' ').slice(0, 3).join(' ') || 'GPU Ready'
    : hardware?.cpu_count && hardware.cpu_count > 0
    ? `CPU · ${hardware.cpu_count}T`
    : 'CPU Mode';
  const computeTitle =
    hardware?.warnings?.join(' ') ||
    (hardware?.ram_total_gb
      ? `${hardware.device.toUpperCase()} ready (${hardware.ram_total_gb} GB RAM)`
      : `${(hardware?.device || 'cpu').toUpperCase()} compute backend ready`);

  return (
    <header className="sticky top-0 z-40 h-14 border-b border-white/[0.07] bg-obsidian-950/90 backdrop-blur-md">
      <div className="mx-auto flex h-full max-w-[1920px] items-center justify-between gap-3 px-4">
        {/* Brand */}
        <button
          onClick={() => onSelectTab('studio')}
          className="flex shrink-0 items-center gap-2.5 text-left transition-opacity hover:opacity-90"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-bronze-400/40 bg-gradient-to-br from-bronze-400/25 via-bronze-500/10 to-obsidian-900 shadow-inner">
            <Layers className="h-4 w-4 text-bronze-300" />
          </div>
          <div className="leading-none">
            <div className="font-display text-sm font-bold tracking-[0.12em] text-slate-100">
              KIRAN <span className="text-bronze-300">AI</span> 3D RELIEF
            </div>
            <div className="mt-0.5 text-[10px] tracking-[0.16em] text-slate-400 uppercase hidden sm:block">
              Photorealistic Bas-Relief · CNC STL Studio
            </div>
          </div>
        </button>

        {/* Center Navigation */}
        <nav className="flex items-center gap-1 rounded-lg border border-white/[0.06] bg-obsidian-900/90 p-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                disabled={tab.disabled}
                onClick={() => onSelectTab(tab.id)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? 'bg-gradient-to-r from-bronze-500/25 to-bronze-400/15 text-bronze-200 ring-1 ring-bronze-400/35'
                    : tab.disabled
                    ? 'cursor-not-allowed text-slate-600'
                    : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-2">
          {runningCount > 0 && (
            <span className="flex items-center gap-1.5 rounded-full border border-bronze-400/35 bg-bronze-500/10 px-2.5 py-1 text-[11px] font-medium text-bronze-200">
              <Sparkles className="h-3 w-3 animate-pulse" />
              {runningCount} running
            </span>
          )}

          {storageStatus && (
            <button
              onClick={onRequestPersist}
              className={`hidden md:flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[10px] transition ${
                !storageStatus.available
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                  : storageStatus.persisted
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-white/[0.08] bg-obsidian-900 text-slate-300 hover:border-bronze-400/40'
              }`}
              title={
                !storageStatus.available
                  ? storageStatus.error || 'Local browser storage unavailable'
                  : `${storageStatus.quota?.summary || 'Local IndexedDB ready'} · ${
                      storageStatus.persisted ? 'Persistent storage granted' : 'Click to request persistent storage'
                    }`
              }
            >
              <HardDrive className="h-3 w-3 shrink-0" />
              <span>
                {!storageStatus.available
                  ? 'Storage N/A'
                  : storageStatus.quota?.supported && storageStatus.quota.quotaBytes > 0
                  ? `${formatBytes(storageStatus.quota.usageBytes)} / ${formatBytes(storageStatus.quota.quotaBytes)}`
                  : 'Local DB'}
              </span>
              {storageStatus.available && (
                <span className="opacity-75">
                  · {storageStatus.persisted ? 'Persist' : 'Temp'}
                </span>
              )}
            </button>
          )}

          <button
            onClick={onOpenModels}
            className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-obsidian-900 px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-bronze-400/40 hover:text-bronze-200"
            title="Inspect AI Depth & Segmentation Models"
          >
            <Database className="h-3.5 w-3.5 text-bronze-300" />
            <span className="hidden lg:inline">AI Models</span>
          </button>

          <div
            className={`hidden sm:flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] ${
              isGpu
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/25 bg-amber-500/10 text-amber-200'
            }`}
            title={computeTitle}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>{computeBadge}</span>
          </div>
        </div>
      </div>
    </header>
  );
}

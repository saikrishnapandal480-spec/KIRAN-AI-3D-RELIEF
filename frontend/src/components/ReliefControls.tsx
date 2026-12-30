import { Loader2, RefreshCw } from 'lucide-react';
import type { ReliefGeometrySettings } from '../types';

interface ReliefControlsProps {
  geometry: ReliefGeometrySettings;
  onChange: (next: ReliefGeometrySettings) => void;
  onRebuild: () => void;
  rebuilding: boolean;
}

export function ReliefControls({ geometry, onChange, onRebuild, rebuilding }: ReliefControlsProps) {
  const set = <K extends keyof ReliefGeometrySettings>(k: K, v: ReliefGeometrySettings[K]) => {
    const next = { ...geometry, [k]: v };
    // Keep total thickness >= base + relief
    if (k === 'relief_depth_mm' || k === 'base_thickness_mm') {
      next.total_thickness_mm = Math.max(
        next.total_thickness_mm,
        Number((next.base_thickness_mm + next.relief_depth_mm).toFixed(1))
      );
    }
    onChange(next);
  };

  return (
    <div className="space-y-4">
      {/* Physical Dimensions (mm) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-bronze-200">
            Physical Dimensions (mm)
          </span>
          <label className="flex items-center gap-1.5 text-[10px] text-slate-400">
            <input
              type="checkbox"
              checked={geometry.keep_aspect_ratio}
              onChange={(e) => set('keep_aspect_ratio', e.target.checked)}
              className="h-3 w-3 accent-bronze-400"
            />
            Lock aspect
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {[
            { k: 'width_mm' as const, label: 'Width (mm)' },
            { k: 'height_mm' as const, label: 'Height (mm)' },
            { k: 'total_thickness_mm' as const, label: 'Total Thickness (mm)' },
            { k: 'relief_depth_mm' as const, label: 'Relief Depth (mm)' },
            { k: 'base_thickness_mm' as const, label: 'Base Thickness (mm)' },
            { k: 'machining_margin_mm' as const, label: 'Machining Margin (mm)' },
          ].map((f) => (
            <label key={f.k} className="block">
              <span className="mb-1 block text-[10px] text-slate-400">{f.label}</span>
              <input
                type="number"
                step="0.5"
                min={f.k === 'machining_margin_mm' ? 0 : 1}
                value={geometry[f.k]}
                onChange={(e) => set(f.k, Math.max(0, parseFloat(e.target.value) || 0))}
                className="w-full rounded-lg border border-white/[0.1] bg-obsidian-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-bronze-400"
              />
            </label>
          ))}
        </div>
      </div>

      {/* Frame Style */}
      <div>
        <span className="mb-1.5 block text-[10px] uppercase tracking-wider text-slate-400">
          Border / Frame Profile
        </span>
        <div className="grid grid-cols-3 gap-1.5">
          {(['flat', 'beveled', 'oval'] as const).map((st) => (
            <button
              key={st}
              onClick={() => set('frame_style', st)}
              className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium capitalize transition ${
                geometry.frame_style === st
                  ? 'border-bronze-300/70 bg-bronze-500/20 text-bronze-100'
                  : 'border-white/[0.07] bg-obsidian-950/70 text-slate-400 hover:text-white'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Geometry Sliders */}
      <div className="space-y-3 border-t border-white/[0.06] pt-3">
        {[
          { k: 'mesh_density' as const, label: 'Mesh Density (grid)', min: 120, max: 860, step: 20, fmt: (v: number) => `${v} px` },
          { k: 'detail_intensity' as const, label: 'Detail Intensity', min: 0.0, max: 1.4, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
          { k: 'surface_smoothness' as const, label: 'Surface Smoothness', min: 0.0, max: 0.9, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
          { k: 'background_depth' as const, label: 'Background Depth', min: 0.0, max: 1.0, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
          { k: 'edge_refinement' as const, label: 'Edge Refinement', min: 0.0, max: 1.0, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
          { k: 'draft_angle_deg' as const, label: 'Wall Draft Angle', min: 0.0, max: 20.0, step: 0.5, fmt: (v: number) => `${v.toFixed(1)}°` },
          { k: 'depth_gamma' as const, label: 'Depth Curve (Gamma)', min: 0.5, max: 1.8, step: 0.02, fmt: (v: number) => v.toFixed(2) },
        ].map((s) => (
          <div key={s.k}>
            <div className="mb-1 flex justify-between text-[11px]">
              <span className="text-slate-300">{s.label}</span>
              <span className="font-mono text-bronze-200">{s.fmt(geometry[s.k] as number)}</span>
            </div>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={geometry[s.k] as number}
              onChange={(e) => set(s.k, parseFloat(e.target.value) as any)}
              className="kiran-slider"
            />
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2 text-xs text-slate-300">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={geometry.adaptive_mesh}
            onChange={(e) => set('adaptive_mesh', e.target.checked)}
            className="h-3.5 w-3.5 accent-bronze-400"
          />
          Adaptive Mesh Density (more detail on faces/leaves)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={geometry.invert_depth}
            onChange={(e) => set('invert_depth', e.target.checked)}
            className="h-3.5 w-3.5 accent-bronze-400"
          />
          Invert Relief (Intaglio / Mold cavity mode)
        </label>
      </div>

      <button
        disabled={rebuilding}
        onClick={onRebuild}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-bronze-500 to-bronze-300 px-4 py-2.5 text-xs font-bold text-obsidian-950 shadow-lg shadow-bronze-500/20 transition hover:brightness-110 disabled:opacity-45"
      >
        {rebuilding ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        {rebuilding ? 'Rebuilding Geometry...' : 'Rebuild 3D Mesh & Validate'}
      </button>
    </div>
  );
}

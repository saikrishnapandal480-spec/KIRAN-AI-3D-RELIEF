import { AlertTriangle, Info, Loader2, Wrench } from 'lucide-react';
import type { CNCSettings, MaterialKey, ProjectDetail } from '../types';
import { MATERIAL_LIST, MATERIAL_MAP } from '../utils/materials';

interface CNCPanelProps {
  project: ProjectDetail;
  cnc: CNCSettings;
  onChange: (next: CNCSettings) => void;
  onMaterialSync: (m: MaterialKey) => void;
  onRevalidate: () => void;
  rebuilding: boolean;
}

export function CNCPanel({
  project,
  cnc,
  onChange,
  onMaterialSync,
  onRevalidate,
  rebuilding,
}: CNCPanelProps) {
  const set = <K extends keyof CNCSettings>(k: K, v: CNCSettings[K]) => {
    onChange({ ...cnc, [k]: v });
  };

  const mat = MATERIAL_MAP[cnc.material] || MATERIAL_MAP.teak;
  const metrics = project.report?.metrics || project.manifest?.mesh_meta || {};
  const advisories = project.report?.cnc_advisories || [];

  return (
    <div className="space-y-4">
      <div>
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-bronze-200">
          Stock Material Selection
        </span>
        <select
          value={cnc.material}
          onChange={(e) => {
            const mk = e.target.value as MaterialKey;
            const info = MATERIAL_MAP[mk];
            onChange({
              ...cnc,
              material: mk,
              stepover_mm: info ? info.recommended_stepover : cnc.stepover_mm,
            });
            onMaterialSync(mk);
          }}
          className="w-full rounded-lg border border-white/[0.1] bg-obsidian-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-bronze-400"
        >
          {MATERIAL_LIST.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label} ({m.density_g_cm3} g/cm³ · rec. stepover {m.recommended_stepover} mm)
            </option>
          ))}
        </select>
      </div>

      {/* Board & Tool Dimensions */}
      <div className="grid grid-cols-2 gap-2.5">
        {[
          { k: 'board_width_mm' as const, label: 'Board Width (mm)' },
          { k: 'board_height_mm' as const, label: 'Board Height (mm)' },
          { k: 'board_thickness_mm' as const, label: 'Board Thickness (mm)' },
          { k: 'safe_margin_mm' as const, label: 'Safe Clamp Margin (mm)' },
          { k: 'tool_diameter_mm' as const, label: 'Finish Tool Ø (mm)' },
          { k: 'roughing_tool_mm' as const, label: 'Roughing Tool Ø (mm)' },
          { k: 'stepover_mm' as const, label: 'Stepover (mm)' },
          { k: 'min_feature_target_mm' as const, label: 'Min Feature Size (mm)' },
        ].map((f) => (
          <label key={f.k} className="block">
            <span className="mb-1 block text-[10px] text-slate-400">{f.label}</span>
            <input
              type="number"
              step={f.k === 'stepover_mm' || f.k === 'min_feature_target_mm' ? '0.05' : '0.5'}
              min={0.05}
              value={cnc[f.k]}
              onChange={(e) => set(f.k, Math.max(0.05, parseFloat(e.target.value) || 0.05))}
              className="w-full rounded-lg border border-white/[0.1] bg-obsidian-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-bronze-400"
            />
          </label>
        ))}
      </div>

      {/* Estimated Specs */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.07] bg-obsidian-950/70 p-3">
        <div>
          <div className="text-[10px] text-slate-500">Est. Model Dimensions</div>
          <div className="font-mono text-xs font-semibold text-white">
            {metrics.width_mm ?? '—'}×{metrics.height_mm ?? '—'}×{metrics.total_thickness_mm ?? '—'} mm
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Relief Depth</div>
          <div className="font-mono text-xs font-semibold text-bronze-200">
            {metrics.max_relief_height_mm ?? '—'} mm
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Est. Volume / Weight ({mat.label})</div>
          <div className="font-mono text-xs font-semibold text-white">
            {metrics.volume_cm3 ?? '—'} cm³ · {metrics.estimated_weight_g ?? '—'} g
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Rough Finish Time</div>
          <div className="font-mono text-xs font-semibold text-white">
            ~{metrics.estimated_finishing_minutes ?? '—'} min
          </div>
        </div>
      </div>

      <button
        disabled={rebuilding}
        onClick={onRevalidate}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-bronze-400/45 bg-bronze-500/15 px-3 py-2 text-xs font-semibold text-bronze-200 transition hover:bg-bronze-500/25 disabled:opacity-45"
      >
        {rebuilding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
        Re-Run CNC Compatibility Check
      </button>

      {/* Advisories */}
      {advisories.length > 0 && (
        <div className="space-y-1.5">
          {advisories.map((adv, idx) => (
            <div key={idx} className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-100">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>{adv}</span>
            </div>
          ))}
        </div>
      )}

      {/* Explicit Honest CAM Disclaimer */}
      <div className="flex items-start gap-2 rounded-lg border border-sky-500/20 bg-sky-500/5 p-2.5 text-[11px] leading-relaxed text-sky-100/80">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-300" />
        <span>
          {project.report?.cam_disclaimer ||
            'No single STL is automatically ready for every CNC machine. Import this validated watertight STL into your CAM software to generate machine-specific toolpaths, feeds, speeds, and G-code.'}
        </span>
      </div>
    </div>
  );
}

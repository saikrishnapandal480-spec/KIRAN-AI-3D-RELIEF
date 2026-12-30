import { useRef, useState } from 'react';
import {
  Upload,
  User,
  Image as ImageIcon,
  Layers,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  X,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  EngineType,
  HardwareStatus,
  ModelInfo,
  ProcessingSettings,
  QualityPresetKey,
  UploadRecord,
} from '../types';

interface UploadPanelProps {
  uploads: UploadRecord[];
  activeUploadId: string | null;
  onSelectUpload: (id: string) => void;
  onRemoveUpload: (id: string) => void;
  onFilesUploaded: (files: File[]) => Promise<void>;
  uploading: boolean;
  settings: ProcessingSettings;
  onChangeSettings: (next: ProcessingSettings) => void;
  hardware: HardwareStatus | null;
  models: ModelInfo[];
  onGenerate: (engineOverride?: EngineType) => void;
  onBatchGenerate: () => void;
  generating: boolean;
}

const QUALITY_CARDS: { key: QualityPresetKey; label: string; desc: string; grid: string }[] = [
  { key: 'draft', label: 'Draft Preview', desc: 'Fast AI depth preview', grid: '260px grid' },
  { key: 'high', label: 'High Quality', desc: 'Depth Anything V2 Large + tiling', grid: '420px grid' },
  { key: 'ultra', label: 'Ultra Quality', desc: 'Multi-scale fusion + crisp face', grid: '620px grid' },
  { key: 'maximum', label: 'Maximum Detail', desc: 'Full tiled CNC micro-relief', grid: '860px grid' },
];

export function UploadPanel({
  uploads,
  activeUploadId,
  onSelectUpload,
  onRemoveUpload,
  onFilesUploaded,
  uploading,
  settings,
  onChangeSettings,
  hardware,
  models,
  onGenerate,
  onBatchGenerate,
  generating,
}: UploadPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(true);

  const activeUpload = uploads.find((u) => u.id === activeUploadId) || uploads[0] || null;
  const depthModels = models.filter((m) => m.task === 'depth_estimation');

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) await onFilesUploaded(files);
  };

  const handlePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) await onFilesUploaded(files);
    e.target.value = '';
  };

  const setField = <K extends keyof ProcessingSettings>(k: K, v: ProcessingSettings[K]) => {
    onChangeSettings({ ...settings, [k]: v });
  };

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 lg:px-6">
      {/* Hero banner */}
      <div className="mb-6 flex flex-col justify-between gap-4 border-b border-white/[0.06] pb-5 md:flex-row md:items-end">
        <div>
          <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-bronze-400/30 bg-bronze-500/10 px-2.5 py-0.5 text-[11px] font-medium text-bronze-200">
            <ShieldCheck className="h-3 w-3" />
            Genuine AI Neural Depth · Zero Brightness-Based Fake 3D
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Transform Photographs into <span className="text-bronze-300">Museum-Grade 3D Bas-Relief</span>
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Two independent AI sculpting engines from one photo — Ultra Realistic Face Relief and Complete Photo 3D Relief — exporting watertight, manifold, CNC-ready STL meshes in millimeters.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            disabled={!activeUpload || generating}
            onClick={() => onGenerate('face')}
            className="flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-obsidian-850 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:border-bronze-400/50 hover:text-bronze-200 disabled:opacity-40"
          >
            <User className="h-3.5 w-3.5 text-bronze-300" />
            Face Relief Only
          </button>
          <button
            disabled={!activeUpload || generating}
            onClick={() => onGenerate('complete')}
            className="flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-obsidian-850 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:border-bronze-400/50 hover:text-bronze-200 disabled:opacity-40"
          >
            <ImageIcon className="h-3.5 w-3.5 text-sky-300" />
            Complete Photo Only
          </button>
          <button
            disabled={!activeUpload || generating}
            onClick={() => onGenerate('both')}
            className="flex items-center gap-2 rounded-lg bg-gradient-to-r from-bronze-500 to-bronze-300 px-4 py-2 text-xs font-bold text-obsidian-950 shadow-lg shadow-bronze-500/20 transition hover:brightness-110 disabled:opacity-40"
          >
            <Layers className="h-4 w-4" />
            Generate Both Engines
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Upload + Image Diagnostics + Batch Queue */}
        <div className="space-y-4 xl:col-span-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`relative overflow-hidden rounded-xl border-2 border-dashed transition-all ${
              dragging
                ? 'border-bronze-300 bg-bronze-500/10'
                : 'border-white/[0.12] bg-obsidian-900/70 hover:border-bronze-400/40'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={handlePick}
            />

            {!activeUpload ? (
              <div
                onClick={() => inputRef.current?.click()}
                className="flex min-h-[340px] cursor-pointer flex-col items-center justify-center px-6 py-12 text-center"
              >
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-bronze-400/35 bg-bronze-500/10">
                  <Upload className="h-6 w-6 text-bronze-300" />
                </div>
                <div className="font-display text-lg font-semibold text-white">
                  {uploading ? 'Analyzing photograph...' : 'Drop photograph(s) here'}
                </div>
                <p className="mt-1.5 max-w-xs text-xs text-slate-400">
                  Supports JPG, PNG, WebP, BMP, TIFF up to 60 MB. Drop multiple files for batch queue processing.
                </p>
                <span className="mt-4 rounded-lg border border-white/[0.12] bg-obsidian-800 px-4 py-1.5 text-xs font-medium text-bronze-200">
                  Browse Local Files
                </span>
              </div>
            ) : (
              <div className="p-3">
                <div className="relative overflow-hidden rounded-lg bg-obsidian-950">
                  <img
                    src={activeUpload.url}
                    alt={activeUpload.filename}
                    className="max-h-[420px] w-full object-contain"
                  />
                  <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2 rounded-lg bg-obsidian-950/85 px-3 py-1.5 text-[11px] backdrop-blur-md">
                    <span className="truncate font-medium text-slate-100">{activeUpload.filename}</span>
                    <span className="shrink-0 font-mono text-bronze-200">
                      {activeUpload.width}×{activeUpload.height}px · {activeUpload.analysis.megapixels} MP
                    </span>
                  </div>
                  <button
                    onClick={() => inputRef.current?.click()}
                    className="absolute right-2 top-2 flex items-center gap-1 rounded-md border border-white/15 bg-obsidian-950/85 px-2.5 py-1 text-[11px] font-medium text-slate-200 backdrop-blur hover:border-bronze-400/50 hover:text-bronze-200"
                  >
                    <Plus className="h-3 w-3" /> Add Photo
                  </button>
                </div>

                {/* Image Analysis Bar */}
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-white/[0.06] bg-obsidian-950/70 p-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">Sharpness</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
                      {activeUpload.analysis.sharpness_laplacian}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-obsidian-950/70 p-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">Noise σ</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
                      {activeUpload.analysis.estimated_noise_sigma}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-obsidian-950/70 p-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">Edge Density</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
                      {(activeUpload.analysis.edge_density * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-obsidian-950/70 p-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">Rec. Size</div>
                    <div className="mt-0.5 font-mono text-xs font-semibold text-bronze-200">
                      {activeUpload.analysis.recommended_width_mm}×{activeUpload.analysis.recommended_height_mm}mm
                    </div>
                  </div>
                </div>

                {activeUpload.analysis.quality_notes.length > 0 && (
                  <div className="mt-2.5 space-y-1">
                    {activeUpload.analysis.quality_notes.map((n, i) => (
                      <div key={i} className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span>{n}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Batch Queue Strip */}
          {uploads.length > 1 && (
            <div className="glass-panel rounded-xl p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Batch Queue ({uploads.length} photos)
                </span>
                <button
                  disabled={generating}
                  onClick={onBatchGenerate}
                  className="flex items-center gap-1 rounded-md bg-bronze-500/20 px-2.5 py-1 text-[11px] font-semibold text-bronze-200 ring-1 ring-bronze-400/35 hover:bg-bronze-500/30 disabled:opacity-40"
                >
                  <Sparkles className="h-3 w-3" />
                  Process All ({uploads.length})
                </button>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {uploads.map((u) => (
                  <div
                    key={u.id}
                    onClick={() => onSelectUpload(u.id)}
                    className={`group relative h-16 w-16 shrink-0 cursor-pointer overflow-hidden rounded-lg border transition ${
                      u.id === activeUpload?.id
                        ? 'border-bronze-300 ring-2 ring-bronze-400/30'
                        : 'border-white/10 hover:border-white/30'
                    }`}
                  >
                    <img src={u.url} alt={u.filename} className="h-full w-full object-cover" />
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveUpload(u.id);
                      }}
                      className="absolute right-0.5 top-0.5 hidden rounded bg-obsidian-950/90 p-0.5 text-slate-300 hover:text-rose-400 group-hover:block"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Dual Engines + Quality + Ultra Detail Settings */}
        <div className="space-y-4 xl:col-span-7">
          {/* Dual Engine Selector */}
          <div className="glass-panel rounded-xl p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-white">
                Two Independent AI Relief Engines
              </h2>
              <span className="font-mono text-[10px] uppercase tracking-wider text-bronze-300">
                1 Photo → 2 Independent Models
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                {
                  key: 'face' as EngineType,
                  title: 'Engine A · Face Relief',
                  desc: '478-landmark anatomical geometry + Depth Anything V2 for ultra-realistic portraits, skin, eyes, nose, lips, hair, beard & jewelry.',
                  icon: User,
                },
                {
                  key: 'complete' as EngineType,
                  title: 'Engine B · Complete Photo',
                  desc: 'Full scene preserved — never removes background. All people, clothing folds, trees, leaves, flowers, animals & architecture.',
                  icon: ImageIcon,
                },
                {
                  key: 'both' as EngineType,
                  title: 'Generate Both',
                  desc: 'Runs Engine A AND Engine B independently from the same photo for side-by-side comparison and dual STL export.',
                  icon: Layers,
                },
              ].map((item) => {
                const Icon = item.icon;
                const active = settings.engine === item.key;
                return (
                  <button
                    key={item.key}
                    onClick={() => setField('engine', item.key)}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      active
                        ? 'border-bronze-300/70 bg-gradient-to-br from-bronze-500/20 to-obsidian-900 ring-1 ring-bronze-400/35'
                        : 'border-white/[0.07] bg-obsidian-950/60 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Icon className={`h-4 w-4 ${active ? 'text-bronze-200' : 'text-slate-400'}`} />
                      {active && <CheckCircle2 className="h-3.5 w-3.5 text-bronze-300" />}
                    </div>
                    <div className="mt-2 text-xs font-semibold text-white">{item.title}</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{item.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quality Preset + AI Model */}
          <div className="glass-panel rounded-xl p-4">
            <div className="mb-3 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-200">
                  Quality Tier
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {QUALITY_CARDS.map((q) => {
                    const active = settings.quality === q.key;
                    return (
                      <button
                        key={q.key}
                        onClick={() => setField('quality', q.key)}
                        className={`rounded-lg border px-2.5 py-2 text-left transition ${
                          active
                            ? 'border-bronze-300/60 bg-bronze-500/15 text-bronze-100'
                            : 'border-white/[0.07] bg-obsidian-950/60 text-slate-300 hover:border-white/20'
                        }`}
                      >
                        <div className="text-xs font-semibold">{q.label}</div>
                        <div className="mt-0.5 text-[10px] text-slate-400">{q.grid}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col justify-between gap-3">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-200">
                    AI Foundation Depth Model
                  </label>
                  <select
                    value={settings.depth_model}
                    onChange={(e) => setField('depth_model', e.target.value)}
                    className="w-full rounded-lg border border-white/[0.1] bg-obsidian-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-bronze-400"
                  >
                    <option value="auto">
                      Auto (Best Local: {hardware?.recommended_model || 'Depth Anything V2 Large'})
                    </option>
                    {depthModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} {m.available_local ? '✓ Cached' : '(Download)'}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.06] bg-obsidian-950/60 px-3 py-2">
                  <div>
                    <div className="text-xs font-medium text-slate-200">Multi-Model Ensemble Fusion</div>
                    <div className="text-[10px] text-slate-400">Fuse DA-V2 Large + Small affine depth passes</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.enable_ensemble}
                    onChange={(e) => setField('enable_ensemble', e.target.checked)}
                    className="h-4 w-4 accent-bronze-400"
                  />
                </label>
              </div>
            </div>

            {/* Ultra Quality Detail Controls */}
            <div className="border-t border-white/[0.06] pt-3">
              <button
                onClick={() => setShowAdvanced((v) => !v)}
                className="mb-2 flex w-full items-center justify-between text-xs font-semibold text-slate-200"
              >
                <span className="flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-bronze-300" />
                  Ultra Quality & Multi-Scale Detail Controls
                </span>
                <span className="text-[10px] text-slate-400">{showAdvanced ? 'Hide' : 'Show'}</span>
              </button>

              {showAdvanced && (
                <div className="grid grid-cols-1 gap-x-6 gap-y-3 pt-1 sm:grid-cols-2">
                  {[
                    { k: 'face_detail_enhancement', label: 'Face Detail Enhancement' },
                    { k: 'micro_detail_preservation', label: 'Micro Detail Preservation' },
                    { k: 'fine_surface_refinement', label: 'Fine Surface Refinement' },
                    { k: 'edge_preservation', label: 'Edge Preservation' },
                    { k: 'detail_preserving_smoothness', label: 'Detail-Preserving Smoothness' },
                    { k: 'natural_depth_enhancement', label: 'Natural Depth Enhancement' },
                    { k: 'face_background_fade', label: 'Engine A Backdrop Fade' },
                  ].map((s) => {
                    const key = s.k as keyof ProcessingSettings;
                    const val = settings[key] as number;
                    return (
                      <div key={s.k}>
                        <div className="mb-1 flex justify-between text-[11px]">
                          <span className="text-slate-300">{s.label}</span>
                          <span className="font-mono text-bronze-200">{Math.round(val * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={val}
                          onChange={(e) => setField(key, parseFloat(e.target.value))}
                          className="kiran-slider"
                        />
                      </div>
                    );
                  })}

                  <div className="flex flex-col justify-center gap-2">
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={settings.adaptive_mesh_resolution}
                        onChange={(e) => setField('adaptive_mesh_resolution', e.target.checked)}
                        className="h-3.5 w-3.5 accent-bronze-400"
                      />
                      Adaptive Mesh Resolution (higher density on faces/detail)
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={settings.face_auto_frame}
                        onChange={(e) => setField('face_auto_frame', e.target.checked)}
                        className="h-3.5 w-3.5 accent-bronze-400"
                      />
                      Auto-frame portrait bust in Engine A (Face Relief)
                    </label>
                  </div>
                </div>
              )}

              {/* Optional Photo Corrections (clearly separated from AI depth!) */}
              <div className="mt-4 rounded-lg border border-white/[0.05] bg-obsidian-950/50 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-300">
                    Optional Pre-Inference Photographic Correction
                  </span>
                  <span className="text-[10px] text-slate-500">
                    Exposure clean-up only — NEVER used as depth
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <div className="mb-1 flex justify-between text-[10px] text-slate-400">
                      <span>Brightness Corr.</span>
                      <span className="font-mono">{settings.photo_brightness_corr.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={-0.3}
                      max={0.3}
                      step={0.02}
                      value={settings.photo_brightness_corr}
                      onChange={(e) => setField('photo_brightness_corr', parseFloat(e.target.value))}
                      className="kiran-slider"
                    />
                  </div>
                  <div>
                    <div className="mb-1 flex justify-between text-[10px] text-slate-400">
                      <span>Contrast Corr.</span>
                      <span className="font-mono">{settings.photo_contrast_corr.toFixed(2)}×</span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.4}
                      step={0.02}
                      value={settings.photo_contrast_corr}
                      onChange={(e) => setField('photo_contrast_corr', parseFloat(e.target.value))}
                      className="kiran-slider"
                    />
                  </div>
                  <label className="flex items-center gap-2 self-center text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={settings.photo_denoise}
                      onChange={(e) => setField('photo_denoise', e.target.checked)}
                      className="h-3.5 w-3.5 accent-bronze-400"
                    />
                    Denoise RGB input
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Hardware advisory */}
          {hardware?.warnings && hardware.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3.5 py-2.5 text-[11px] text-amber-200/90">
              {hardware.warnings[0]}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

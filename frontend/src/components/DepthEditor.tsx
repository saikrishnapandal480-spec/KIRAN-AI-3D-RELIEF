import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brush,
  Undo2,
  Redo2,
  RotateCcw,
  Sparkles,
  Loader2,
  Columns2,
  ArrowUpCircle,
  ArrowDownCircle,
  Wind,
  Zap,
  History,
  Minus,
} from 'lucide-react';
import type { DepthEditPayload, ProjectDetail } from '../types';

type BrushMode = 'raise' | 'lower' | 'smooth' | 'sharpen' | 'restore' | 'flatten';
type PreviewMode = 'depth' | 'compare' | 'normal' | 'source';

interface DepthEditorProps {
  project: ProjectDetail;
  onApplyRebuild: (payload: DepthEditPayload) => Promise<void>;
  rebuilding: boolean;
}

const BRUSH_TOOLS: { id: BrushMode; label: string; icon: typeof Brush; hint: string }[] = [
  { id: 'raise', label: 'Raise', icon: ArrowUpCircle, hint: 'Pull region closer (higher relief)' },
  { id: 'lower', label: 'Lower', icon: ArrowDownCircle, hint: 'Push region deeper (lower relief)' },
  { id: 'smooth', label: 'Smooth', icon: Wind, hint: 'Soften noise or rough transitions' },
  { id: 'sharpen', label: 'Sharpen', icon: Zap, hint: 'Accentuate local edges & ridges' },
  { id: 'restore', label: 'Restore AI', icon: History, hint: 'Paint back original AI depth detail' },
  { id: 'flatten', label: 'Flatten', icon: Minus, hint: 'Blend region toward brush center level' },
];

export function DepthEditor({ project, onApplyRebuild, rebuilding }: DepthEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalDataRef = useRef<ImageData | null>(null);
  const historyRef = useRef<ImageData[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const drawingRef = useRef<boolean>(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const flattenTargetRef = useRef<number>(128);

  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 512, h: 512 });
  const [loaded, setLoaded] = useState(false);
  const [brushMode, setBrushMode] = useState<BrushMode>('smooth');
  const [brushSize, setBrushSize] = useState(28);
  const [brushStrength, setBrushStrength] = useState(0.35);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('depth');
  const [splitPos, setSplitPos] = useState(50);
  const [colorize, setColorize] = useState(true);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [dirtyBrushes, setDirtyBrushes] = useState(false);

  // Depth adjustment sliders
  const [fgDepth, setFgDepth] = useState(project.geometry.foreground_depth ?? 1.0);
  const [bgDepth, setBgDepth] = useState(project.geometry.background_depth ?? 0.18);
  const [rangeMin, setRangeMin] = useState(0.0);
  const [rangeMax, setRangeMax] = useState(1.0);
  const [subjectSep, setSubjectSep] = useState(0.0);
  const [faceRef, setFaceRef] = useState(0.0);
  const [hairRef, setHairRef] = useState(0.0);

  const syncHistoryFlags = () => {
    setCanUndo(historyIdxRef.current > 0);
    setCanRedo(historyIdxRef.current < historyRef.current.length - 1);
  };

  // Render working grayscale depth buffer into display canvas (optional Inferno ramp for clarity!)
  const renderDisplay = useCallback(() => {
    const src = canvasRef.current;
    const dst = displayCanvasRef.current;
    if (!src || !dst) return;
    const sctx = src.getContext('2d');
    const dctx = dst.getContext('2d');
    if (!sctx || !dctx) return;

    const w = src.width;
    const h = src.height;
    if (dst.width !== w || dst.height !== h) {
      dst.width = w;
      dst.height = h;
    }

    const sData = sctx.getImageData(0, 0, w, h);
    const out = dctx.createImageData(w, h);
    const d = sData.data;
    const o = out.data;

    for (let i = 0; i < d.length; i += 4) {
      let v = d[i] / 255;
      // Preview range remap non-destructively
      v = Math.max(0, Math.min(1, (v - rangeMin) / Math.max(0.05, rangeMax - rangeMin)));
      if (colorize) {
        // Sculptural warm bronze/inferno-inspired ramp
        const r = Math.min(255, Math.max(0, Math.round(255 * Math.pow(v, 0.72) * 1.05)));
        const g = Math.min(255, Math.max(0, Math.round(255 * Math.pow(Math.max(0, v - 0.08) / 0.92, 1.35) * 0.86)));
        const b = Math.min(255, Math.max(0, Math.round(255 * (0.28 * Math.sin(v * Math.PI) + 0.65 * Math.pow(v, 3.0)))));
        o[i] = r;
        o[i + 1] = g;
        o[i + 2] = b;
      } else {
        const g = Math.round(v * 255);
        o[i] = g;
        o[i + 1] = g;
        o[i + 2] = g;
      }
      o[i + 3] = 255;
    }
    dctx.putImageData(out, 0, 0);
  }, [colorize, rangeMin, rangeMax]);

  // Load editable grayscale depth PNG from backend whenever project changes
  useEffect(() => {
    setLoaded(false);
    setDirtyBrushes(false);
    setFgDepth(project.geometry.foreground_depth ?? 1.0);
    setBgDepth(project.geometry.background_depth ?? 0.18);
    setRangeMin(0.0);
    setRangeMax(1.0);
    setSubjectSep(0.0);
    setFaceRef(0.0);
    setHairRef(0.0);

    if (!project.depth_editable_url) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = canvasRef.current;
      if (!c) return;
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const snap = ctx.getImageData(0, 0, c.width, c.height);
      originalDataRef.current = new ImageData(new Uint8ClampedArray(snap.data), c.width, c.height);
      historyRef.current = [new ImageData(new Uint8ClampedArray(snap.data), c.width, c.height)];
      historyIdxRef.current = 0;
      setImgSize({ w: c.width, h: c.height });
      syncHistoryFlags();
      setLoaded(true);
      renderDisplay();
    };
    img.src = `${project.depth_editable_url}?t=${encodeURIComponent(project.updated_at)}`;
  }, [project.id, project.depth_editable_url, project.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (loaded) renderDisplay();
  }, [loaded, colorize, rangeMin, rangeMax, renderDisplay]);

  const pushHistory = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const snap = ctx.getImageData(0, 0, c.width, c.height);
    const trimmed = historyRef.current.slice(0, historyIdxRef.current + 1);
    trimmed.push(new ImageData(new Uint8ClampedArray(snap.data), c.width, c.height));
    if (trimmed.length > 25) trimmed.shift();
    historyRef.current = trimmed;
    historyIdxRef.current = trimmed.length - 1;
    syncHistoryFlags();
  };

  const applyUndo = () => {
    if (historyIdxRef.current <= 0 || !canvasRef.current) return;
    historyIdxRef.current -= 1;
    const snap = historyRef.current[historyIdxRef.current];
    canvasRef.current.getContext('2d')!.putImageData(snap, 0, 0);
    setDirtyBrushes(historyIdxRef.current > 0);
    syncHistoryFlags();
    renderDisplay();
  };

  const applyRedo = () => {
    if (historyIdxRef.current >= historyRef.current.length - 1 || !canvasRef.current) return;
    historyIdxRef.current += 1;
    const snap = historyRef.current[historyIdxRef.current];
    canvasRef.current.getContext('2d')!.putImageData(snap, 0, 0);
    setDirtyBrushes(true);
    syncHistoryFlags();
    renderDisplay();
  };

  const handleReset = () => {
    if (!originalDataRef.current || !canvasRef.current) return;
    canvasRef.current.getContext('2d')!.putImageData(originalDataRef.current, 0, 0);
    pushHistory();
    setDirtyBrushes(false);
    setRangeMin(0.0);
    setRangeMax(1.0);
    setSubjectSep(0.0);
    setFaceRef(0.0);
    setHairRef(0.0);
    setFgDepth(1.0);
    setBgDepth(project.engine === 'face' ? 0.14 : 0.25);
    renderDisplay();
  };

  const canvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const dst = displayCanvasRef.current!;
    const rect = dst.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * dst.width;
    const y = ((e.clientY - rect.top) / rect.height) * dst.height;
    return { x, y };
  };

  const applyDab = (cx: number, cy: number) => {
    const c = canvasRef.current;
    const orig = originalDataRef.current;
    if (!c || !orig) return;
    const ctx = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    const rad = Math.max(4, Math.round(brushSize));
    const x0 = Math.max(0, Math.floor(cx - rad));
    const y0 = Math.max(0, Math.floor(cy - rad));
    const x1 = Math.min(w - 1, Math.ceil(cx + rad));
    const y1 = Math.min(h - 1, Math.ceil(cy + rad));
    const rw = x1 - x0 + 1;
    const rh = y1 - y0 + 1;
    if (rw <= 2 || rh <= 2) return;

    const patch = ctx.getImageData(x0, y0, rw, rh);
    const copy = new Uint8ClampedArray(patch.data);
    const p = patch.data;
    const od = orig.data;
    const alphaScale = brushStrength * 0.45;

    for (let py = 0; py < rh; py++) {
      const gy = y0 + py;
      const dy = gy - cy;
      for (let px = 0; px < rw; px++) {
        const gx = x0 + px;
        const dx = gx - cx;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist >= rad) continue;
        // Smooth raised cosine falloff
        const falloff = 0.5 * (1 + Math.cos((Math.PI * dist) / rad));
        const a = falloff * alphaScale;
        const idx = (py * rw + px) * 4;
        const cur = copy[idx];
        let nextVal = cur;

        if (brushMode === 'raise') {
          nextVal = cur + a * 90;
        } else if (brushMode === 'lower') {
          nextVal = cur - a * 90;
        } else if (brushMode === 'flatten') {
          nextVal = cur * (1 - a) + flattenTargetRef.current * a;
        } else if (brushMode === 'restore') {
          const gidx = (gy * w + gx) * 4;
          nextVal = cur * (1 - a * 1.6) + od[gidx] * (a * 1.6);
        } else if (brushMode === 'smooth' || brushMode === 'sharpen') {
          // 3x3 neighborhood average
          let sum = 0;
          let cnt = 0;
          for (let ky = -1; ky <= 1; ky++) {
            const ny = py + ky;
            if (ny < 0 || ny >= rh) continue;
            for (let kx = -1; kx <= 1; kx++) {
              const nx = px + kx;
              if (nx < 0 || nx >= rw) continue;
              sum += copy[(ny * rw + nx) * 4];
              cnt++;
            }
          }
          const avg = sum / Math.max(1, cnt);
          if (brushMode === 'smooth') {
            nextVal = cur * (1 - a * 1.4) + avg * (a * 1.4);
          } else {
            nextVal = cur + (cur - avg) * (a * 2.2);
          }
        }

        const clamped = Math.max(0, Math.min(255, Math.round(nextVal)));
        p[idx] = clamped;
        p[idx + 1] = clamped;
        p[idx + 2] = clamped;
      }
    }
    ctx.putImageData(patch, x0, y0);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!loaded || (previewMode !== 'depth' && previewMode !== 'compare')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = canvasCoords(e);
    if (brushMode === 'flatten' && canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d')!;
      const px = Math.min(canvasRef.current.width - 1, Math.max(0, Math.round(pt.x)));
      const py = Math.min(canvasRef.current.height - 1, Math.max(0, Math.round(pt.y)));
      flattenTargetRef.current = ctx.getImageData(px, py, 1, 1).data[0];
    }
    drawingRef.current = true;
    lastPtRef.current = pt;
    applyDab(pt.x, pt.y);
    renderDisplay();
    setDirtyBrushes(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const pt = canvasCoords(e);
    const prev = lastPtRef.current || pt;
    const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
    const step = Math.max(2, brushSize * 0.25);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      applyDab(prev.x + (pt.x - prev.x) * t, prev.y + (pt.y - prev.y) * t);
    }
    lastPtRef.current = pt;
    renderDisplay();
  };

  const handlePointerUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    pushHistory();
  };

  const handleApply = async () => {
    const editedB64 = dirtyBrushes && canvasRef.current ? canvasRef.current.toDataURL('image/png') : undefined;
    await onApplyRebuild({
      foreground_depth: fgDepth,
      background_depth: bgDepth,
      depth_range_min: rangeMin,
      depth_range_max: rangeMax,
      subject_separation: subjectSep,
      face_depth_refinement: faceRef,
      hair_detail_refinement: hairRef,
      edited_depth_png_b64: editedB64,
    });
    setDirtyBrushes(false);
  };

  return (
    <div className="mx-auto grid max-w-[1700px] grid-cols-1 gap-4 px-4 py-4 lg:grid-cols-12">
      {/* Hidden grayscale working buffer */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Left: Interactive Canvas Viewport */}
      <div className="flex flex-col gap-3 lg:col-span-8">
        {/* Toolbar */}
        <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'depth', label: 'Depth Map' },
                { id: 'compare', label: 'Before / After' },
                { id: 'normal', label: 'Normal Map' },
                { id: 'source', label: 'Source Photo' },
              ] as { id: PreviewMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                onClick={() => setPreviewMode(m.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  previewMode === m.id
                    ? 'bg-bronze-500/25 text-bronze-200 ring-1 ring-bronze-400/40'
                    : 'text-slate-400 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={colorize}
                onChange={(e) => setColorize(e.target.checked)}
                className="h-3.5 w-3.5 accent-bronze-400"
              />
              Bronze Heat Ramp
            </label>
            <button
              onClick={applyUndo}
              disabled={!canUndo}
              className="rounded-md border border-white/[0.08] p-1.5 text-slate-300 hover:border-bronze-400/40 disabled:opacity-30"
              title="Undo brush stroke"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={applyRedo}
              disabled={!canRedo}
              className="rounded-md border border-white/[0.08] p-1.5 text-slate-300 hover:border-bronze-400/40 disabled:opacity-30"
              title="Redo brush stroke"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleReset}
              className="flex items-center gap-1 rounded-md border border-white/[0.08] px-2 py-1 text-[11px] text-slate-300 hover:border-bronze-400/40"
              title="Reset to original AI depth"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          </div>
        </div>

        {/* Canvas container */}
        <div className="glass-panel studio-grid-bg relative flex min-h-[480px] items-center justify-center overflow-hidden rounded-xl p-4">
          {!loaded ? (
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-bronze-300" />
              Loading lossless AI depth map...
            </div>
          ) : (
            <div className="relative inline-block max-h-[68vh] max-w-full overflow-hidden rounded-lg shadow-2xl ring-1 ring-white/10">
              <canvas
                ref={displayCanvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className={`block max-h-[68vh] max-w-full select-none object-contain ${
                  previewMode === 'depth' || previewMode === 'compare' ? 'cursor-crosshair' : 'hidden'
                }`}
              />

              {previewMode === 'normal' && project.normal_preview_url && (
                <img
                  src={`${project.normal_preview_url}?t=${encodeURIComponent(project.updated_at)}`}
                  alt="Normal Map"
                  className="block max-h-[68vh] max-w-full object-contain"
                />
              )}

              {previewMode === 'source' && project.thumbnail_url && (
                <img
                  src={project.thumbnail_url}
                  alt="Source Photo"
                  className="block max-h-[68vh] max-w-full object-contain"
                />
              )}

              {previewMode === 'compare' && project.thumbnail_url && (
                <>
                  <img
                    src={project.thumbnail_url}
                    alt="Before"
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                    style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
                  />
                  <div
                    className="pointer-events-none absolute inset-y-0 w-0.5 bg-bronze-300 shadow-[0_0_8px_rgba(232,193,121,0.9)]"
                    style={{ left: `${splitPos}%` }}
                  />
                </>
              )}
            </div>
          )}

          <div className="absolute bottom-3 left-3 rounded bg-obsidian-950/85 px-2.5 py-1 font-mono text-[10px] text-slate-300 backdrop-blur">
            {imgSize.w}×{imgSize.h}px · {project.engine === 'face' ? 'Engine A: Face Relief' : 'Engine B: Complete Photo'}
            {dirtyBrushes ? ' · Unsaved brush edits' : ''}
          </div>
        </div>

        {previewMode === 'compare' && (
          <div className="glass-panel flex items-center gap-3 rounded-xl px-4 py-2">
            <Columns2 className="h-4 w-4 text-bronze-300" />
            <span className="text-xs text-slate-400">Source Photo</span>
            <input
              type="range"
              min={0}
              max={100}
              value={splitPos}
              onChange={(e) => setSplitPos(parseInt(e.target.value, 10))}
              className="kiran-slider flex-1"
            />
            <span className="text-xs text-bronze-200">AI Depth Relief</span>
          </div>
        )}
      </div>

      {/* Right: Brush Tools & Depth Balance Sliders */}
      <div className="space-y-4 lg:col-span-4">
        <div className="glass-panel rounded-xl p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">Interactive Depth Brushes</h3>
            <span className="text-[10px] text-slate-400">Paint directly on map</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {BRUSH_TOOLS.map((t) => {
              const Icon = t.icon;
              const active = brushMode === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setBrushMode(t.id)}
                  title={t.hint}
                  className={`flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-[11px] font-medium transition ${
                    active
                      ? 'border-bronze-300/70 bg-bronze-500/20 text-bronze-100'
                      : 'border-white/[0.07] bg-obsidian-950/60 text-slate-300 hover:border-white/20'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <div className="mb-1 flex justify-between text-[11px]">
                <span className="text-slate-300">Brush Size</span>
                <span className="font-mono text-bronze-200">{brushSize} px</span>
              </div>
              <input
                type="range"
                min={6}
                max={120}
                value={brushSize}
                onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                className="kiran-slider"
              />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[11px]">
                <span className="text-slate-300">Brush Strength</span>
                <span className="font-mono text-bronze-200">{Math.round(brushStrength * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.01}
                value={brushStrength}
                onChange={(e) => setBrushStrength(parseFloat(e.target.value))}
                className="kiran-slider"
              />
            </div>
          </div>
        </div>

        <div className="glass-panel rounded-xl p-4">
          <h3 className="mb-3 font-display text-sm font-semibold text-white">
            Depth Range & Semantic Refinement
          </h3>
          <div className="space-y-3">
            {[
              { label: 'Foreground Depth', val: fgDepth, set: setFgDepth, min: 0.2, max: 1.5, step: 0.02, fmt: (v: number) => `${v.toFixed(2)}×` },
              { label: 'Background Depth', val: bgDepth, set: setBgDepth, min: 0.0, max: 1.0, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
              { label: 'Depth Range Min (Clip Far)', val: rangeMin, set: (v: number) => setRangeMin(Math.min(v, rangeMax - 0.08)), min: 0.0, max: 0.85, step: 0.01, fmt: (v: number) => v.toFixed(2) },
              { label: 'Depth Range Max (Clip Near)', val: rangeMax, set: (v: number) => setRangeMax(Math.max(v, rangeMin + 0.08)), min: 0.15, max: 1.0, step: 0.01, fmt: (v: number) => v.toFixed(2) },
              { label: 'Subject Separation', val: subjectSep, set: setSubjectSep, min: -0.4, max: 0.7, step: 0.02, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
              { label: 'Face Depth Refinement', val: faceRef, set: setFaceRef, min: -0.4, max: 0.8, step: 0.02, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
              { label: 'Hair Detail Refinement', val: hairRef, set: setHairRef, min: -0.4, max: 0.8, step: 0.02, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
            ].map((s) => (
              <div key={s.label}>
                <div className="mb-1 flex justify-between text-[11px]">
                  <span className="text-slate-300">{s.label}</span>
                  <span className="font-mono text-bronze-200">{s.fmt(s.val)}</span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={s.val}
                  onChange={(e) => s.set(parseFloat(e.target.value))}
                  className="kiran-slider"
                />
              </div>
            ))}
          </div>

          <button
            disabled={rebuilding || !loaded}
            onClick={handleApply}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-bronze-500 to-bronze-300 px-4 py-2.5 text-xs font-bold text-obsidian-950 shadow-lg shadow-bronze-500/20 transition hover:brightness-110 disabled:opacity-45"
          >
            {rebuilding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {rebuilding ? 'Rebuilding Watertight STL...' : 'Apply Edits & Rebuild 3D STL'}
          </button>
        </div>
      </div>
    </div>
  );
}

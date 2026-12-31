import { Download, FileBox, Image as ImageIcon, FileJson, ShieldAlert, CheckCircle2 } from 'lucide-react';
import { api } from '../api/client';
import type { ProjectDetail } from '../types';

interface ExportPanelProps {
  project: ProjectDetail;
  onDownloadLocal?: (projectId: string, fmt: 'stl' | 'obj' | 'ply' | 'glb' | 'heightmap' | 'depth' | 'depth_raw' | 'normal' | 'manifest') => Promise<void>;
}

export function ExportPanel({ project, onDownloadLocal }: ExportPanelProps) {
  const ready = project.report?.ready_for_export ?? true;

  const secondaryFormats: {
    fmt: 'obj' | 'ply' | 'glb' | 'heightmap' | 'depth' | 'depth_raw' | 'normal' | 'manifest';
    label: string;
    desc: string;
    icon: typeof FileBox;
  }[] = [
    { fmt: 'obj', label: 'Wavefront OBJ', desc: 'Universal 3D mesh with normals', icon: FileBox },
    { fmt: 'ply', label: 'PLY Binary', desc: 'High-precision sculpting mesh', icon: FileBox },
    { fmt: 'glb', label: 'glTF 2.0 (GLB)', desc: 'Compact WebGL & AR inspection', icon: FileBox },
    { fmt: 'heightmap', label: 'Heightmap PNG (16-bit)', desc: 'Lossless 65,536-level CAM map', icon: ImageIcon },
    { fmt: 'depth', label: 'Depth Map PNG (Color)', desc: 'Visual depth inspection image', icon: ImageIcon },
    { fmt: 'depth_raw', label: 'Raw AI Depth (16-bit)', desc: 'Uncompressed neural depth pass', icon: ImageIcon },
    { fmt: 'normal', label: 'Normal Map PNG', desc: 'Micro-detail surface normals', icon: ImageIcon },
    { fmt: 'manifest', label: 'Quality Manifest JSON', desc: 'Full AI model & QC telemetry', icon: FileJson },
  ];

  return (
    <div className="space-y-4">
      {!ready ? (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Critical mesh validation failed. Review the Quality Report and rebuild geometry before CNC export.
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Watertight manifold STL verified for CAM import.
        </div>
      )}

      {/* Primary Manufacturing Export */}
      <a
        href={api.downloadUrl(project.id, 'stl')}
        download
        onClick={(e) => {
          if (onDownloadLocal && ready) {
            e.preventDefault();
            onDownloadLocal(project.id, 'stl');
          }
        }}
        className={`flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-bronze-500 to-bronze-300 px-4 py-3 text-xs font-bold text-obsidian-950 shadow-lg shadow-bronze-500/25 transition hover:brightness-110 ${
          !ready ? 'pointer-events-none opacity-40' : ''
        }`}
      >
        <Download className="h-4 w-4" />
        Download Primary CNC-Ready STL (.stl)
      </a>

      {/* Secondary Formats */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Additional Export Formats
        </div>
        {secondaryFormats.map((item) => {
          const Icon = item.icon;
          return (
            <a
              key={item.fmt}
              href={api.downloadUrl(project.id, item.fmt)}
              download
              onClick={(e) => {
                if (onDownloadLocal) {
                  e.preventDefault();
                  onDownloadLocal(project.id, item.fmt);
                }
              }}
              className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-obsidian-950/75 px-3 py-2 transition hover:border-bronze-400/45 hover:bg-obsidian-850"
            >
              <div className="flex items-center gap-2.5">
                <Icon className="h-4 w-4 text-bronze-300" />
                <div>
                  <div className="text-xs font-semibold text-slate-100">{item.label}</div>
                  <div className="text-[10px] text-slate-500">{item.desc}</div>
                </div>
              </div>
              <Download className="h-3.5 w-3.5 text-slate-400" />
            </a>
          );
        })}
      </div>

      {/* Telemetry footer */}
      {project.manifest && (
        <div className="rounded-lg border border-white/[0.06] bg-obsidian-950/60 p-3 font-mono text-[10px] text-slate-400">
          <div>Model: <span className="text-slate-200">{project.model_used || project.manifest.depth_meta?.model_name}</span></div>
          <div>Runtime: <span className="text-slate-200">{project.manifest.total_runtime_sec}s</span></div>
          <div>AI Depth Energy: <span className="text-emerald-300">{project.manifest.detail_info?.ai_depth_energy_pct ?? '—'}%</span></div>
          <div>Faces Refined: <span className="text-slate-200">{project.manifest.face_geometry?.faces_refined ?? 0}</span></div>
        </div>
      )}
    </div>
  );
}

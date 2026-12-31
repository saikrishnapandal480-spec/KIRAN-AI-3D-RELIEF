import { useCallback, useEffect, useRef, useState } from 'react';
import { Sliders, Wrench, ShieldCheck, Download, Columns2, AlertCircle, X } from 'lucide-react';
import { api } from './api/client';
import {
  ObjectUrlRegistry,
  deleteProject as deleteLocalProject,
  downloadLocalArtifact,
  initializeLocalDatabase,
  loadLocalProjectHistory,
  openLocalProject,
  persistCompletedProjectLocally,
  persistLocalUpload,
  recordLocalJobProgress,
  recordLocalJobStart,
  refreshLocalStorageStatus,
  requestPersistentStorage,
  type LocalArtifactKind,
  type LocalStorageStatus,
} from './storage';
import { CNCPanel } from './components/CNCPanel';
import { DepthEditor } from './components/DepthEditor';
import { ExportPanel } from './components/ExportPanel';
import { Header, type WorkspaceTab } from './components/Header';
import { ModelHubModal } from './components/ModelHubModal';
import { ProcessingOverlay } from './components/ProcessingOverlay';
import { ProjectHistory } from './components/ProjectHistory';
import { QualityReportView } from './components/QualityReport';
import { ReliefControls } from './components/ReliefControls';
import { UploadPanel } from './components/UploadPanel';
import { Viewport3D } from './components/Viewport3D';
import type {
  CNCSettings,
  DepthEditPayload,
  EngineType,
  HardwareStatus,
  MaterialKey,
  ModelInfo,
  ProcessingSettings,
  ProjectDetail,
  ProjectSummary,
  ReliefGeometrySettings,
  UploadRecord,
} from './types';

type InspectorTab = 'relief' | 'cnc' | 'quality' | 'export';

const DEFAULT_SETTINGS: ProcessingSettings = {
  engine: 'both',
  quality: 'high',
  depth_model: 'auto',
  enable_ensemble: false,
  face_detail_enhancement: 0.75,
  micro_detail_preservation: 0.65,
  fine_surface_refinement: 0.60,
  edge_preservation: 0.80,
  adaptive_mesh_resolution: true,
  detail_preserving_smoothness: 0.22,
  natural_depth_enhancement: 0.55,
  photo_brightness_corr: 0.0,
  photo_contrast_corr: 1.0,
  photo_denoise: false,
  face_auto_frame: true,
  face_background_fade: 0.85,
};

const DEFAULT_GEOMETRY: ReliefGeometrySettings = {
  width_mm: 180,
  height_mm: 240,
  keep_aspect_ratio: true,
  total_thickness_mm: 22,
  relief_depth_mm: 14,
  base_thickness_mm: 8,
  machining_margin_mm: 5,
  draft_angle_deg: 4,
  surface_smoothness: 0.18,
  mesh_density: 420,
  adaptive_mesh: true,
  detail_intensity: 0.65,
  foreground_depth: 1.0,
  background_depth: 0.22,
  depth_gamma: 1.0,
  edge_refinement: 0.75,
  invert_depth: false,
  frame_style: 'flat',
};

const DEFAULT_CNC: CNCSettings = {
  material: 'teak',
  board_width_mm: 220,
  board_height_mm: 280,
  board_thickness_mm: 25,
  tool_diameter_mm: 1.5,
  roughing_tool_mm: 6.0,
  stepover_mm: 0.12,
  safe_margin_mm: 8,
  min_feature_target_mm: 0.4,
};

export default function App() {
  const [tab, setTab] = useState<WorkspaceTab>('studio');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('relief');
  const [hardware, setHardware] = useState<HardwareStatus | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [downloadsEnabled, setDownloadsEnabled] = useState(false);
  const [modelsModalOpen, setModelsModalOpen] = useState(false);

  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [activeUploadId, setActiveUploadId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const [settings, setSettings] = useState<ProcessingSettings>(DEFAULT_SETTINGS);
  const [geometry, setGeometry] = useState<ReliefGeometrySettings>(DEFAULT_GEOMETRY);
  const [cnc, setCnc] = useState<CNCSettings>(DEFAULT_CNC);
  const [material, setMaterial] = useState<MaterialKey>('teak');

  const [trackedJobs, setTrackedJobs] = useState<ProjectDetail[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectDetail | null>(null);
  const [siblingProject, setSiblingProject] = useState<ProjectDetail | null>(null);
  const [history, setHistory] = useState<ProjectSummary[]>([]);
  const [storageStatus, setStorageStatus] = useState<LocalStorageStatus | null>(null);

  const [generating, setGenerating] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);
  const unsubsRef = useRef<Record<string, () => void>>({});
  const urlRegistryRef = useRef<ObjectUrlRegistry>(new ObjectUrlRegistry());

  const refreshStorageStatus = useCallback(async () => {
    const status = await refreshLocalStorageStatus();
    setStorageStatus(status);
  }, []);

  const refreshHistory = useCallback(async () => {
    let localItems: ProjectSummary[] = [];
    try {
      localItems = await loadLocalProjectHistory(urlRegistryRef.current);
    } catch {
      // Local storage unavailable; status indicator surfaces the error
    }

    let remoteItems: ProjectSummary[] = [];
    try {
      const res = await api.listProjects();
      remoteItems = res.projects;
    } catch {
      // Backend may be offline — local IndexedDB history still renders!
    }

    // Local-first merge: keep local IndexedDB records ahead of remote summaries
    const seen = new Set(localItems.map((p) => p.id));
    const merged = [...localItems, ...remoteItems.filter((p) => !seen.has(p.id))];
    merged.sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
    setHistory(merged);
  }, []);

  const refreshSystem = useCallback(async () => {
    try {
      const [hw, mod] = await Promise.all([api.getHardware(), api.getModels()]);
      setHardware(hw);
      setModels(mod.models);
      setDownloadsEnabled(Boolean(mod.downloads_enabled));
      setSettings((prev) => ({
        ...prev,
        quality: hw.recommended_quality || prev.quality,
      }));
    } catch (e: any) {
      setToastError(
        `Cannot connect to KIRAN AI backend (${e?.message || 'offline'}). Saved local browser projects remain available in History.`
      );
    }
  }, []);

  useEffect(() => {
    const registry = urlRegistryRef.current;
    initializeLocalDatabase().then((status) => {
      setStorageStatus(status);
      refreshHistory();
    });
    refreshSystem();
    return () => {
      Object.values(unsubsRef.current).forEach((fn) => fn());
      registry.revokeAll();
    };
  }, [refreshSystem, refreshHistory]);

  const watchJob = useCallback(
    (proj: ProjectDetail) => {
      if (unsubsRef.current[proj.id]) return;
      const unsub = api.subscribeProjectEvents(
        proj.id,
        (updated) => {
          setTrackedJobs((prev) => {
            const exists = prev.some((x) => x.id === updated.id);
            return exists ? prev.map((x) => (x.id === updated.id ? updated : x)) : [...prev, updated];
          });

          if (updated.status === 'completed') {
            persistCompletedProjectLocally(updated, fetch, 'generate')
              .then(async () => {
                await refreshStorageStatus();
                await refreshHistory();
                const hydrated =
                  (await openLocalProject(updated.id, urlRegistryRef.current)) || updated;
                setActiveProject((curr) => {
                  if (!curr || curr.id === hydrated.id) {
                    setGeometry(hydrated.geometry);
                    setCnc(hydrated.cnc);
                    return hydrated;
                  }
                  if (curr.upload_id === hydrated.upload_id && curr.engine !== hydrated.engine) {
                    setSiblingProject(hydrated);
                  }
                  return curr;
                });
              })
              .catch((err: any) => {
                // Never claim saved when Blob download or IndexedDB write fails
                setToastError(
                  `Generated successfully, but failed to save locally in browser storage: ${
                    err?.message || 'Storage error'
                  }. Existing saved projects were preserved.`
                );
                refreshHistory();
                setActiveProject((curr) => {
                  if (!curr || curr.id === updated.id) {
                    setGeometry(updated.geometry);
                    setCnc(updated.cnc);
                    return updated;
                  }
                  return curr;
                });
              });
          } else {
            recordLocalJobProgress(updated).catch(() => {
              // Non-fatal during intermediate SSE progress ticks
            });
          }
        },
        () => {
          delete unsubsRef.current[proj.id];
          refreshHistory();
        }
      );
      unsubsRef.current[proj.id] = unsub;
    },
    [refreshHistory, refreshStorageStatus]
  );

  const handleFilesUploaded = async (files: File[]) => {
    setUploading(true);
    setToastError(null);
    try {
      const uploaded: UploadRecord[] = [];
      for (const f of files) {
        const rec = await api.uploadPhoto(f);
        try {
          await persistLocalUpload(f, rec);
          const localPreviewUrl = urlRegistryRef.current.create(`upload:${rec.id}`, f);
          uploaded.push({ ...rec, url: localPreviewUrl });
        } catch (storageErr: any) {
          setToastError(
            `Photo uploaded for processing, but could not be saved locally in browser storage: ${
              storageErr?.message || 'Storage quota error'
            }`
          );
          uploaded.push(rec);
        }
      }
      await refreshStorageStatus();
      setUploads((prev) => [...prev, ...uploaded]);
      const latest = uploaded[uploaded.length - 1];
      setActiveUploadId(latest.id);
      setGeometry((g) => ({
        ...g,
        width_mm: latest.analysis.recommended_width_mm,
        height_mm: latest.analysis.recommended_height_mm,
      }));
    } catch (e: any) {
      setToastError(e?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleGenerate = async (engineOverride?: EngineType) => {
    const uid = activeUploadId || uploads[0]?.id;
    if (!uid) return;
    setGenerating(true);
    setToastError(null);
    const runSettings = engineOverride ? { ...settings, engine: engineOverride } : settings;
    if (engineOverride) setSettings(runSettings);

    try {
      const res = await api.generate({
        upload_id: uid,
        settings: runSettings,
        geometry,
        cnc,
      });
      setTrackedJobs(res.projects);
      for (const p of res.projects) {
        try {
          await recordLocalJobStart(p);
        } catch (storageErr: any) {
          setToastError(
            `Job started, but local browser metadata could not be saved: ${
              storageErr?.message || 'Storage error'
            }`
          );
        }
        watchJob(p);
      }
      refreshStorageStatus();
    } catch (e: any) {
      setToastError(e?.message || 'Failed to launch AI relief pipeline');
    } finally {
      setGenerating(false);
    }
  };

  const handleBatchGenerate = async () => {
    if (uploads.length === 0) return;
    setGenerating(true);
    setToastError(null);
    try {
      const res = await api.batchGenerate({
        upload_ids: uploads.map((u) => u.id),
        settings,
        geometry,
        cnc,
      });
      setTrackedJobs(res.projects.slice(0, 4));
      for (const p of res.projects) {
        recordLocalJobStart(p).catch(() => {});
        watchJob(p);
      }
      refreshHistory();
      refreshStorageStatus();
    } catch (e: any) {
      setToastError(e?.message || 'Batch submission failed');
    } finally {
      setGenerating(false);
    }
  };

  const openProjectById = async (id: string) => {
    try {
      // Local-first: reopen directly from IndexedDB Blob storage with zero backend requests
      const localDetail = await openLocalProject(id, urlRegistryRef.current).catch(() => null);
      const detail = localDetail || (await api.getProject(id));

      setActiveProject(detail);
      setGeometry(detail.geometry);
      setCnc(detail.cnc);
      setMaterial(detail.cnc.material || 'teak');

      // Find paired Engine A / Engine B model from the same photo for 1-click compare
      const pair = history.find(
        (h) => h.upload_id === detail.upload_id && h.engine !== detail.engine && h.status === 'completed'
      );
      if (pair) {
        const localPair = await openLocalProject(pair.id, urlRegistryRef.current).catch(() => null);
        if (localPair) {
          setSiblingProject(localPair);
        } else {
          api.getProject(pair.id).then(setSiblingProject).catch(() => setSiblingProject(null));
        }
      } else {
        setSiblingProject(null);
      }

      if (detail.status === 'completed') {
        setTab('viewport');
      } else {
        setTrackedJobs([detail]);
        watchJob(detail);
      }
    } catch (e: any) {
      setToastError(e?.message || 'Could not load project');
    }
  };

  const handleRebuildFromDepth = async (payload: DepthEditPayload) => {
    if (!activeProject) return;
    setRebuilding(true);
    setToastError(null);
    try {
      const updated = await api.rebuildProject(activeProject.id, {
        ...payload,
        geometry,
        cnc,
      });
      try {
        await persistCompletedProjectLocally(updated, fetch, 'rebuild');
        await refreshStorageStatus();
        const hydrated =
          (await openLocalProject(updated.id, urlRegistryRef.current)) || updated;
        setActiveProject(hydrated);
        setGeometry(hydrated.geometry);
        setCnc(hydrated.cnc);
      } catch (storageErr: any) {
        setToastError(
          `Rebuilt on backend, but failed to save updated files locally: ${
            storageErr?.message || 'Storage error'
          }`
        );
        setActiveProject(updated);
        setGeometry(updated.geometry);
        setCnc(updated.cnc);
      }
      refreshHistory();
    } catch (e: any) {
      setToastError(e?.message || 'Rebuild failed');
    } finally {
      setRebuilding(false);
    }
  };

  const handleDownloadArtifact = async (projectId: string, fmt: LocalArtifactKind) => {
    try {
      const localResult = await downloadLocalArtifact(projectId, fmt);
      if (localResult) return;
    } catch (err: any) {
      setToastError(`Local download failed: ${err?.message || 'Storage error'}`);
      return;
    }
    // Fallback to backend download URL only if artifact isn't stored locally
    const url = api.downloadUrl(projectId, fmt as any);
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleRequestPersist = async () => {
    const granted = await requestPersistentStorage();
    await refreshStorageStatus();
    if (!granted) {
      setToastError(
        'Browser did not grant persistent storage permission. Your projects remain saved locally, though the browser may evict data under low disk space.'
      );
    }
  };

  const handleRebuildGeometryOnly = async () => {
    if (!activeProject) return;
    await handleRebuildFromDepth({
      foreground_depth: geometry.foreground_depth,
      background_depth: geometry.background_depth,
      depth_range_min: 0.0,
      depth_range_max: 1.0,
      subject_separation: 0.0,
      face_depth_refinement: 0.0,
      hair_detail_refinement: 0.0,
      geometry,
      cnc,
    });
  };

  const runningCount =
    trackedJobs.filter((j) => j.status === 'processing' || j.status === 'queued').length;

  return (
    <div className="min-h-screen bg-obsidian-950 text-slate-100">
      <Header
        activeTab={tab}
        onSelectTab={setTab}
        hardware={hardware}
        storageStatus={storageStatus}
        onRequestPersist={handleRequestPersist}
        onOpenModels={() => setModelsModalOpen(true)}
        hasActiveProject={Boolean(activeProject)}
        runningCount={runningCount}
      />

      {toastError && (
        <div className="mx-auto mt-3 max-w-[1600px] px-4">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {toastError}
            </span>
            <button onClick={() => setToastError(null)} className="text-rose-300 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <main className={trackedJobs.length > 0 ? 'pb-44' : 'pb-8'}>
        {tab === 'studio' && (
          <UploadPanel
            uploads={uploads}
            activeUploadId={activeUploadId}
            onSelectUpload={(id) => {
              setActiveUploadId(id);
              const u = uploads.find((x) => x.id === id);
              if (u) {
                setGeometry((g) => ({
                  ...g,
                  width_mm: u.analysis.recommended_width_mm,
                  height_mm: u.analysis.recommended_height_mm,
                }));
              }
            }}
            onRemoveUpload={(id) => {
              setUploads((prev) => prev.filter((x) => x.id !== id));
              if (activeUploadId === id) setActiveUploadId(null);
            }}
            onFilesUploaded={handleFilesUploaded}
            uploading={uploading}
            settings={settings}
            onChangeSettings={setSettings}
            hardware={hardware}
            models={models}
            onGenerate={handleGenerate}
            onBatchGenerate={handleBatchGenerate}
            generating={generating}
          />
        )}

        {tab === 'depth' && activeProject && (
          <DepthEditor
            project={activeProject}
            onApplyRebuild={handleRebuildFromDepth}
            rebuilding={rebuilding}
          />
        )}

        {tab === 'viewport' && activeProject && (
          <div className="mx-auto max-w-[1920px] px-4 py-4">
            {/* Project Bar + Quick Engine A <-> Engine B Switcher */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2 className="font-display text-base font-bold text-white">{activeProject.name}</h2>
                <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[10px] text-slate-300">
                  {activeProject.model_used}
                </span>
              </div>

              {siblingProject && (
                <button
                  onClick={() => {
                    const prev = activeProject;
                    setActiveProject(siblingProject);
                    setSiblingProject(prev);
                    setGeometry(siblingProject.geometry);
                    setCnc(siblingProject.cnc);
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-bronze-400/35 bg-bronze-500/10 px-3 py-1.5 text-xs font-semibold text-bronze-200 transition hover:bg-bronze-500/20"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  Switch to {siblingProject.engine === 'face' ? 'Engine A · Face Relief' : 'Engine B · Complete Photo'}
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              {/* Left 8 cols: Real Three.js 3D Viewport */}
              <div className="xl:col-span-8">
                <Viewport3D
                  project={activeProject}
                  material={material}
                  onChangeMaterial={(m) => {
                    setMaterial(m);
                    setCnc((c) => ({ ...c, material: m }));
                  }}
                />
              </div>

              {/* Right 4 cols: Tabbed Relief / CNC / QC / Export Inspector */}
              <div className="xl:col-span-4">
                <div className="glass-panel flex h-full flex-col rounded-xl">
                  <div className="grid grid-cols-4 border-b border-white/[0.07] p-1">
                    {(
                      [
                        { id: 'relief', label: 'Relief', icon: Sliders },
                        { id: 'cnc', label: 'CNC', icon: Wrench },
                        { id: 'quality', label: 'QC', icon: ShieldCheck },
                        { id: 'export', label: 'Export', icon: Download },
                      ] as { id: InspectorTab; label: string; icon: typeof Sliders }[]
                    ).map((t) => {
                      const Icon = t.icon;
                      const active = inspectorTab === t.id;
                      return (
                        <button
                          key={t.id}
                          onClick={() => setInspectorTab(t.id)}
                          className={`flex items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-semibold transition ${
                            active
                              ? 'bg-bronze-500/20 text-bronze-200 ring-1 ring-bronze-400/30'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {t.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex-1 overflow-y-auto p-4">
                    {inspectorTab === 'relief' && (
                      <ReliefControls
                        geometry={geometry}
                        onChange={setGeometry}
                        onRebuild={handleRebuildGeometryOnly}
                        rebuilding={rebuilding}
                      />
                    )}
                    {inspectorTab === 'cnc' && (
                      <CNCPanel
                        project={activeProject}
                        cnc={cnc}
                        onChange={setCnc}
                        onMaterialSync={setMaterial}
                        onRevalidate={handleRebuildGeometryOnly}
                        rebuilding={rebuilding}
                      />
                    )}
                    {inspectorTab === 'quality' && <QualityReportView report={activeProject.report} />}
                    {inspectorTab === 'export' && (
                      <ExportPanel
                        project={activeProject}
                        onDownloadLocal={handleDownloadArtifact}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'history' && (
          <ProjectHistory
            projects={history}
            onOpen={openProjectById}
            onDownloadLocal={handleDownloadArtifact}
            onDelete={async (id) => {
              // Delete strictly the selected project locally & revoke only its preview URLs
              try {
                await deleteLocalProject(id);
                urlRegistryRef.current.revokeGroup(`proj:${id}:`);
                urlRegistryRef.current.revokeGroup(`hist:${id}:`);
              } catch (err: any) {
                setToastError(`Failed to delete local project: ${err?.message || 'Storage error'}`);
              }
              api.deleteProject(id).catch(() => {
                // Local deletion still succeeds even when backend is offline
              });
              if (activeProject?.id === id) setActiveProject(null);
              if (siblingProject?.id === id) setSiblingProject(null);
              await refreshStorageStatus();
              await refreshHistory();
            }}
            onRefresh={refreshHistory}
          />
        )}
      </main>

      <ProcessingOverlay
        projects={trackedJobs}
        onCancel={async (id) => {
          await api.cancelProject(id);
          refreshHistory();
        }}
        onDismiss={() => setTrackedJobs([])}
        onOpenProject={(p) => {
          setActiveProject(p);
          setGeometry(p.geometry);
          setCnc(p.cnc);
          setTab('viewport');
        }}
      />

      <ModelHubModal
        open={modelsModalOpen}
        onClose={() => setModelsModalOpen(false)}
        models={models}
        downloadsEnabled={downloadsEnabled}
        hardware={hardware}
        onDownload={async (id) => {
          await api.downloadModel(id);
          await refreshSystem();
        }}
      />
    </div>
  );
}

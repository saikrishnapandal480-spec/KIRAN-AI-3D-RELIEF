import { api } from '../api/client';
import type { ProjectDetail, ProjectSummary, UploadRecord } from '../types';
import {
  getAllProjects,
  getProject,
  getProjectArtifacts,
  getStorageEstimate,
  openDatabase,
  requestPersistentStorage,
  saveArtifact,
  saveJob,
  saveProject,
  saveUpload,
  updateJob,
  updateProject,
} from './localStore';
import type {
  LocalArtifactKind,
  LocalArtifactRecord,
  LocalJobRecord,
  LocalProjectRecord,
  StorageQuotaInfo,
} from './types';

export interface LocalStorageStatus {
  available: boolean;
  persisted: boolean;
  quota: StorageQuotaInfo | null;
  error: string | null;
}

/**
 * Tracks created blob: object URLs per group key so previews never leak memory.
 */
export class ObjectUrlRegistry {
  private readonly urls = new Map<string, string>();
  private readonly createFn: (blob: Blob) => string;
  private readonly revokeFn: (url: string) => void;

  constructor(
    createFn: (blob: Blob) => string = (b) => URL.createObjectURL(b),
    revokeFn: (url: string) => void = (u) => URL.revokeObjectURL(u)
  ) {
    this.createFn = createFn;
    this.revokeFn = revokeFn;
  }

  create(key: string, blob: Blob): string {
    const existing = this.urls.get(key);
    if (existing) {
      this.revokeFn(existing);
    }
    const next = this.createFn(blob);
    this.urls.set(key, next);
    return next;
  }

  revokeGroup(prefix: string): void {
    for (const [k, url] of Array.from(this.urls.entries())) {
      if (k.startsWith(prefix)) {
        this.revokeFn(url);
        this.urls.delete(k);
      }
    }
  }

  revokeAll(): void {
    for (const url of this.urls.values()) {
      this.revokeFn(url);
    }
    this.urls.clear();
  }

  get size(): number {
    return this.urls.size;
  }
}

export async function initializeLocalDatabase(): Promise<LocalStorageStatus> {
  try {
    await openDatabase();
    const persisted = await requestPersistentStorage();
    const quota = await getStorageEstimate();
    return {
      available: true,
      persisted: persisted || quota.persisted,
      quota: { ...quota, persisted: persisted || quota.persisted },
      error: null,
    };
  } catch (err) {
    return {
      available: false,
      persisted: false,
      quota: null,
      error:
        err instanceof Error
          ? err.message
          : 'Browser local storage (IndexedDB) is unavailable.',
    };
  }
}

export async function refreshLocalStorageStatus(): Promise<LocalStorageStatus> {
  try {
    await openDatabase();
    const quota = await getStorageEstimate();
    return {
      available: true,
      persisted: quota.persisted,
      quota,
      error: null,
    };
  } catch (err) {
    return {
      available: false,
      persisted: false,
      quota: null,
      error:
        err instanceof Error
          ? err.message
          : 'Browser local storage (IndexedDB) is unavailable.',
    };
  }
}

export function mapProjectToLocalRecord(project: ProjectDetail): LocalProjectRecord {
  const now = new Date().toISOString();
  return {
    id: project.id,
    name: project.name,
    uploadId: project.upload_id,
    engine: project.engine,
    quality: project.quality,
    status: project.status,
    progress: project.progress,
    currentStage: project.current_stage,
    modelUsed: project.model_used || '',
    settings: project.settings,
    geometry: project.geometry,
    cnc: project.cnc,
    stages: project.stages || [],
    report: project.report ?? null,
    manifest: project.manifest ?? null,
    error: project.error ?? null,
    createdAt: project.created_at || now,
    updatedAt: project.updated_at || now,
  };
}

export function hydrateProjectDetail(
  rec: LocalProjectRecord,
  artifacts: LocalArtifactRecord[],
  registry: ObjectUrlRegistry
): ProjectDetail {
  const prefix = `proj:${rec.id}:`;
  registry.revokeGroup(prefix);

  const byKey = new Map<string, LocalArtifactRecord>();
  for (const a of artifacts) {
    byKey.set(a.name, a);
    byKey.set(a.kind, a);
  }

  const urlFor = (key: string): string | null => {
    const art = byKey.get(key);
    return art ? registry.create(`${prefix}${key}`, art.blob) : null;
  };

  const masks: Record<string, string> = {};
  for (const mk of ['subject_mask', 'face_skin_mask', 'hair_mask', 'clothing_mask', 'foliage_mask']) {
    const art = artifacts.find((a) => a.kind === 'mask' && a.name === mk);
    if (art) {
      masks[mk] = registry.create(`${prefix}mask:${mk}`, art.blob);
    }
  }

  return {
    id: rec.id,
    name: rec.name,
    upload_id: rec.uploadId,
    engine: rec.engine,
    quality: rec.quality,
    status: rec.status,
    progress: rec.progress,
    current_stage: rec.currentStage,
    model_used: rec.modelUsed,
    settings: rec.settings,
    geometry: rec.geometry,
    cnc: rec.cnc,
    stages: rec.stages,
    report: rec.report ?? null,
    manifest: rec.manifest ?? null,
    error: rec.error ?? null,
    created_at: rec.createdAt,
    updated_at: rec.updatedAt,
    thumbnail_url: urlFor('source_framed'),
    depth_preview_url: urlFor('depth'),
    depth_editable_url: urlFor('depth_editable'),
    normal_preview_url: urlFor('normal'),
    glb_url: urlFor('glb'),
    stl_url: urlFor('stl'),
    masks,
  };
}

export async function loadLocalProjectHistory(
  registry: ObjectUrlRegistry
): Promise<ProjectSummary[]> {
  const projects = await getAllProjects();
  const summaries: ProjectSummary[] = [];

  for (const rec of projects) {
    const artifacts = await getProjectArtifacts(rec.id);
    const thumbArt = artifacts.find((a) => a.kind === 'source_framed');
    const depthArt = artifacts.find((a) => a.kind === 'depth');
    const metrics = rec.report?.metrics || {};
    const dims = metrics.width_mm
      ? {
          width_mm: metrics.width_mm,
          height_mm: metrics.height_mm,
          total_thickness_mm: metrics.total_thickness_mm,
        }
      : null;

    summaries.push({
      id: rec.id,
      name: rec.name,
      upload_id: rec.uploadId,
      engine: rec.engine,
      quality: rec.quality,
      status: rec.status,
      progress: rec.progress,
      current_stage: rec.currentStage,
      created_at: rec.createdAt,
      updated_at: rec.updatedAt,
      model_used: rec.modelUsed,
      thumbnail_url: thumbArt ? registry.create(`hist:${rec.id}:thumb`, thumbArt.blob) : null,
      depth_preview_url: depthArt ? registry.create(`hist:${rec.id}:depth`, depthArt.blob) : null,
      overall_score: rec.report?.overall_score ?? null,
      watertight: rec.report ? metrics.boundary_edges === 0 : null,
      dimensions_mm: dims,
      error: rec.error ?? null,
    });
  }

  return summaries;
}

export async function openLocalProject(
  projectId: string,
  registry: ObjectUrlRegistry
): Promise<ProjectDetail | null> {
  const rec = await getProject(projectId);
  if (!rec) return null;
  const artifacts = await getProjectArtifacts(projectId);
  return hydrateProjectDetail(rec, artifacts, registry);
}

export async function persistLocalUpload(file: File, serverRecord: UploadRecord): Promise<void> {
  await saveUpload({
    id: serverRecord.id,
    filename: serverRecord.filename || file.name,
    contentType: serverRecord.content_type || file.type || 'application/octet-stream',
    sizeBytes: file.size,
    width: serverRecord.width,
    height: serverRecord.height,
    analysis: serverRecord.analysis,
    blob: file,
    createdAt: serverRecord.created_at || new Date().toISOString(),
  });
}

export async function recordLocalJobStart(project: ProjectDetail): Promise<LocalJobRecord> {
  await saveProject(mapProjectToLocalRecord(project));
  const now = new Date().toISOString();
  return saveJob({
    id: `job-${project.id}`,
    projectId: project.id,
    jobType: 'generate',
    status: project.status === 'processing' ? 'running' : 'queued',
    progress: project.progress,
    currentStage: project.current_stage || 'Queued',
    createdAt: now,
    updatedAt: now,
  });
}

export async function recordLocalJobProgress(project: ProjectDetail): Promise<void> {
  const jobStatus =
    project.status === 'processing'
      ? 'running'
      : project.status === 'completed'
      ? 'completed'
      : project.status === 'failed'
      ? 'failed'
      : project.status === 'cancelled'
      ? 'cancelled'
      : 'queued';

  await updateProject(project.id, {
    status: project.status,
    progress: project.progress,
    currentStage: project.current_stage,
    stages: project.stages,
    error: project.error ?? null,
    modelUsed: project.model_used || '',
  });
  await updateJob(`job-${project.id}`, {
    status: jobStatus,
    progress: project.progress,
    currentStage: project.current_stage,
    error: project.error ?? null,
    finishedAt: ['completed', 'failed', 'cancelled'].includes(jobStatus)
      ? new Date().toISOString()
      : null,
  });
}

interface ArtifactSpec {
  kind: LocalArtifactKind;
  name: string;
  url: string | null | undefined;
  filename: string;
  required: boolean;
}

function safeDownloadStem(name: string, fallbackId: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  return `KIRAN_${cleaned || fallbackId}`;
}

/**
 * Fetch real artifact Blobs from the backend and store them in IndexedDB.
 * Throws if any required Blob download or IndexedDB write fails — NEVER claims saved on failure.
 */
export async function persistCompletedProjectLocally(
  project: ProjectDetail,
  fetchFn: typeof fetch = fetch,
  jobType: 'generate' | 'rebuild' = 'generate'
): Promise<{ savedCount: number; totalBytes: number }> {
  const stem = safeDownloadStem(project.name, project.id);
  const specs: ArtifactSpec[] = [
    { kind: 'stl', name: 'stl', url: api.downloadUrl(project.id, 'stl'), filename: `${stem}.stl`, required: true },
    { kind: 'glb', name: 'glb', url: api.downloadUrl(project.id, 'glb'), filename: `${stem}.glb`, required: true },
    { kind: 'obj', name: 'obj', url: api.downloadUrl(project.id, 'obj'), filename: `${stem}.obj`, required: false },
    { kind: 'ply', name: 'ply', url: api.downloadUrl(project.id, 'ply'), filename: `${stem}.ply`, required: false },
    { kind: 'heightmap', name: 'heightmap', url: api.downloadUrl(project.id, 'heightmap'), filename: `${stem}_heightmap_16bit.png`, required: false },
    { kind: 'depth', name: 'depth', url: api.downloadUrl(project.id, 'depth'), filename: `${stem}_depth_preview.png`, required: false },
    { kind: 'depth_raw', name: 'depth_raw', url: api.downloadUrl(project.id, 'depth_raw'), filename: `${stem}_depth_raw_16bit.png`, required: false },
    { kind: 'normal', name: 'normal', url: api.downloadUrl(project.id, 'normal'), filename: `${stem}_normal_map.png`, required: false },
    { kind: 'manifest', name: 'manifest', url: api.downloadUrl(project.id, 'manifest'), filename: `${stem}_manifest.json`, required: false },
    { kind: 'source_framed', name: 'source_framed', url: project.thumbnail_url, filename: `${stem}_source.png`, required: false },
    { kind: 'depth_editable', name: 'depth_editable', url: project.depth_editable_url, filename: `${stem}_depth_editable.png`, required: false },
  ];

  if (project.masks) {
    for (const [maskName, maskUrl] of Object.entries(project.masks)) {
      specs.push({
        kind: 'mask',
        name: maskName,
        url: maskUrl,
        filename: `${stem}_${maskName}.png`,
        required: false,
      });
    }
  }

  let savedCount = 0;
  let totalBytes = 0;
  const ts = new Date().toISOString();

  // Save project metadata first (fails fast if IndexedDB is unavailable/quota-full)
  await saveProject(mapProjectToLocalRecord(project));

  for (const spec of specs) {
    if (!spec.url) {
      if (spec.required) {
        throw new Error(`Missing required ${spec.kind.toUpperCase()} artifact URL.`);
      }
      continue;
    }

    const res = await fetchFn(spec.url);
    if (!res.ok) {
      if (spec.required) {
        throw new Error(`Failed to fetch ${spec.kind.toUpperCase()} artifact (HTTP ${res.status}).`);
      }
      continue;
    }

    const blob = await res.blob();
    if (blob.size === 0 && spec.required) {
      throw new Error(`Downloaded ${spec.kind.toUpperCase()} artifact was empty.`);
    }

    await saveArtifact({
      id: `${project.id}:${spec.name}`,
      projectId: project.id,
      kind: spec.kind,
      name: spec.name,
      filename: spec.filename,
      contentType: blob.type || res.headers.get('content-type') || 'application/octet-stream',
      sizeBytes: blob.size,
      blob,
      createdAt: ts,
      updatedAt: ts,
    });

    savedCount += 1;
    totalBytes += blob.size;
  }

  await saveJob({
    id: jobType === 'rebuild' ? `rebuild-${project.id}-${Date.now()}` : `job-${project.id}`,
    projectId: project.id,
    jobType,
    status: 'completed',
    progress: 100,
    currentStage: jobType === 'rebuild' ? 'Rebuilt & saved locally' : 'Completed & saved locally',
    createdAt: ts,
    updatedAt: ts,
    finishedAt: ts,
  });

  return { savedCount, totalBytes };
}

export async function downloadLocalArtifact(
  projectId: string,
  fmt: LocalArtifactKind
): Promise<{ filename: string; sizeBytes: number } | null> {
  const artifacts = await getProjectArtifacts(projectId);
  const found = artifacts.find((a) => a.kind === fmt || a.name === fmt);
  if (!found) return null;

  const url = URL.createObjectURL(found.blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = found.filename || `${projectId}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Allow browser download manager to consume blob URL before revoking
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { filename: found.filename, sizeBytes: found.sizeBytes };
}

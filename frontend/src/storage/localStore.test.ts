import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  STORES,
  StorageQuotaExceededError,
  clearAllLocalData,
  closeDatabase,
  deleteProject,
  deleteProjectArtifacts,
  formatBytes,
  getAllProjects,
  getProject,
  getProjectArtifacts,
  getProjectJobs,
  getSetting,
  getStorageEstimate,
  getUpload,
  openDatabase,
  requestPersistentStorage,
  saveArtifact,
  saveJob,
  saveProject,
  saveSetting,
  saveUpload,
  updateJob,
  updateProject,
} from './index';
import type {
  LocalArtifactRecord,
  LocalJobRecord,
  LocalProjectRecord,
  LocalUploadRecord,
} from './types';

function makeProject(id: string, name: string, updatedAt = '2026-12-31T10:00:00.000Z'): LocalProjectRecord {
  return {
    id,
    name,
    uploadId: `upload-${id}`,
    engine: 'face',
    quality: 'high',
    status: 'completed',
    progress: 100,
    currentStage: 'Completed',
    modelUsed: 'Depth Anything V2 Large (ONNX)',
    settings: {
      engine: 'face',
      quality: 'high',
      depth_model: 'auto',
      enable_ensemble: false,
      face_detail_enhancement: 0.75,
      micro_detail_preservation: 0.65,
      fine_surface_refinement: 0.6,
      edge_preservation: 0.8,
      adaptive_mesh_resolution: true,
      detail_preserving_smoothness: 0.22,
      natural_depth_enhancement: 0.55,
      photo_brightness_corr: 0,
      photo_contrast_corr: 1,
      photo_denoise: false,
      face_auto_frame: true,
      face_background_fade: 0.85,
    },
    geometry: {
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
      foreground_depth: 1,
      background_depth: 0.22,
      depth_gamma: 1,
      edge_refinement: 0.75,
      invert_depth: false,
      frame_style: 'flat',
    },
    cnc: {
      material: 'teak',
      board_width_mm: 220,
      board_height_mm: 280,
      board_thickness_mm: 25,
      tool_diameter_mm: 1.5,
      roughing_tool_mm: 6,
      stepover_mm: 0.12,
      safe_margin_mm: 8,
      min_feature_target_mm: 0.4,
    },
    stages: [],
    createdAt: updatedAt,
    updatedAt,
  };
}

describe('KiranReliefLocalDB (Phase 3A IndexedDB Storage)', () => {
  beforeEach(async () => {
    closeDatabase();
    await new Promise<void>((resolve) => {
      const del = indexedDB.deleteDatabase(DB_NAME);
      del.onsuccess = () => resolve();
      del.onerror = () => resolve();
      del.onblocked = () => resolve();
    });
  });

  it('creates versioned database with all 5 required object stores', async () => {
    const db = await openDatabase();
    expect(db.name).toBe('KiranReliefLocalDB');
    expect(db.version).toBe(DB_VERSION);
    const names = Array.from(db.objectStoreNames).sort();
    expect(names).toEqual(Object.values(STORES).sort());
  });

  it('supports full project CRUD and cascades delete without touching other projects', async () => {
    await saveProject(makeProject('p1', 'Portrait A', '2026-12-31T09:00:00.000Z'));
    await saveProject(makeProject('p2', 'Landscape B', '2026-12-31T10:00:00.000Z'));

    const all = await getAllProjects();
    expect(all.map((p) => p.id)).toEqual(['p2', 'p1']); // newest first

    const updated = await updateProject('p1', { name: 'Portrait A Updated', progress: 95 });
    expect(updated?.name).toBe('Portrait A Updated');
    expect(updated?.progress).toBe(95);

    // Attach artifact and job to BOTH projects
    await saveArtifact({
      id: 'a1',
      projectId: 'p1',
      kind: 'stl',
      name: 'model.stl',
      filename: 'p1.stl',
      contentType: 'application/sla',
      sizeBytes: 3,
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'application/sla' }),
      createdAt: '',
      updatedAt: '',
    });
    await saveArtifact({
      id: 'a2',
      projectId: 'p2',
      kind: 'stl',
      name: 'model.stl',
      filename: 'p2.stl',
      contentType: 'application/sla',
      sizeBytes: 3,
      blob: new Blob([new Uint8Array([4, 5, 6])], { type: 'application/sla' }),
      createdAt: '',
      updatedAt: '',
    });
    await saveJob({
      id: 'j1',
      projectId: 'p1',
      jobType: 'generate',
      status: 'completed',
      progress: 100,
      currentStage: 'Done',
      createdAt: '',
      updatedAt: '',
    });

    const deleted = await deleteProject('p1');
    expect(deleted).toBe(true);
    expect(await getProject('p1')).toBeNull();
    expect(await getProjectArtifacts('p1')).toHaveLength(0);
    expect(await getProjectJobs('p1')).toHaveLength(0);
    // p2 must remain untouched
    expect(await getProject('p2')).not.toBeNull();
    expect(await getProjectArtifacts('p2')).toHaveLength(1);
  });

  it('stores and retrieves image upload Blobs byte-for-byte', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 42, 99]);
    const rec: LocalUploadRecord = {
      id: 'u1',
      filename: 'portrait.png',
      contentType: 'image/png',
      sizeBytes: pngBytes.byteLength,
      width: 900,
      height: 643,
      blob: new Blob([pngBytes], { type: 'image/png' }),
      createdAt: '2026-12-31T10:00:00.000Z',
    };
    await saveUpload(rec);
    const loaded = await getUpload('u1');
    expect(loaded).not.toBeNull();
    expect(loaded!.filename).toBe('portrait.png');
    expect(loaded!.contentType).toBe('image/png');
    expect(loaded!.blob).toBeInstanceOf(Blob);
    const outBytes = new Uint8Array(await loaded!.blob.arrayBuffer());
    expect(Array.from(outBytes)).toEqual(Array.from(pngBytes));
  });

  it('stores and retrieves 3D STL/GLB artifact Blobs byte-for-byte', async () => {
    const stlBytes = new Uint8Array([84, 83, 84, 76, 0, 1, 2, 3, 255]);
    const glbBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);

    const stl: LocalArtifactRecord = {
      id: 'p1-stl',
      projectId: 'p1',
      kind: 'stl',
      name: 'model.stl',
      filename: 'relief.stl',
      contentType: 'application/sla',
      sizeBytes: stlBytes.byteLength,
      blob: new Blob([stlBytes], { type: 'application/sla' }),
      createdAt: '',
      updatedAt: '',
    };
    const glb: LocalArtifactRecord = {
      id: 'p1-glb',
      projectId: 'p1',
      kind: 'glb',
      name: 'model.glb',
      filename: 'relief.glb',
      contentType: 'model/gltf-binary',
      sizeBytes: glbBytes.byteLength,
      blob: new Blob([glbBytes], { type: 'model/gltf-binary' }),
      createdAt: '',
      updatedAt: '',
    };

    await saveArtifact(stl);
    await saveArtifact(glb);

    const list = await getProjectArtifacts('p1');
    expect(list).toHaveLength(2);
    const loadedStl = list.find((a) => a.kind === 'stl')!;
    const loadedGlb = list.find((a) => a.kind === 'glb')!;
    expect(Array.from(new Uint8Array(await loadedStl.blob.arrayBuffer()))).toEqual(Array.from(stlBytes));
    expect(Array.from(new Uint8Array(await loadedGlb.blob.arrayBuffer()))).toEqual(Array.from(glbBytes));

    const removed = await deleteProjectArtifacts('p1');
    expect(removed).toBe(2);
    expect(await getProjectArtifacts('p1')).toHaveLength(0);
  });

  it('tracks job lifecycle updates and settings storage', async () => {
    const job: LocalJobRecord = {
      id: 'j1',
      projectId: 'p1',
      jobType: 'generate',
      status: 'queued',
      progress: 0,
      currentStage: 'Queued',
      createdAt: '',
      updatedAt: '',
    };
    await saveJob(job);
    const updated = await updateJob('j1', {
      status: 'running',
      progress: 55,
      currentStage: 'AI Depth Estimation',
    });
    expect(updated?.status).toBe('running');
    expect(updated?.progress).toBe(55);

    const jobs = await getProjectJobs('p1');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].currentStage).toBe('AI Depth Estimation');

    await saveSetting('preferredMaterial', 'rosewood');
    expect(await getSetting<string>('preferredMaterial')).toBe('rosewood');
  });

  it('clears all stores only when clearAllLocalData is explicitly called', async () => {
    await saveProject(makeProject('p1', 'Keep Until Cleared'));
    await saveSetting('theme', 'obsidian');
    await clearAllLocalData();
    expect(await getAllProjects()).toHaveLength(0);
    expect(await getSetting('theme')).toBeNull();
  });

  it('handles QuotaExceededError gracefully without deleting existing projects', async () => {
    await saveProject(makeProject('safe1', 'Existing Safe Project'));

    const quotaErr = new DOMException('Storage quota exceeded', 'QuotaExceededError');
    const origPut = IDBObjectStore.prototype.put;
    const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function () {
      throw quotaErr;
    });

    try {
      await expect(saveProject(makeProject('big1', 'Too Large Project'))).rejects.toBeInstanceOf(
        StorageQuotaExceededError
      );
    } finally {
      putSpy.mockRestore();
      expect(IDBObjectStore.prototype.put).toBe(origPut);
    }

    // Existing project MUST still be intact
    expect(await getProject('safe1')).not.toBeNull();
    expect(await getProject('big1')).toBeNull();
  });

  it('reports storage estimate and persistent storage gracefully', async () => {
    const mockEstimate = vi.fn().mockResolvedValue({ usage: 25 * 1024 * 1024, quota: 500 * 1024 * 1024 });
    const mockPersisted = vi.fn().mockResolvedValue(true);
    const mockPersist = vi.fn().mockResolvedValue(true);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        storage: {
          estimate: mockEstimate,
          persisted: mockPersisted,
          persist: mockPersist,
        },
      },
    });

    const est = await getStorageEstimate();
    expect(est.supported).toBe(true);
    expect(est.persisted).toBe(true);
    expect(est.usagePercent).toBe(5);
    expect(est.summary).toContain('25.0 MB');
    expect(est.summary).toContain('500 MB');

    expect(await requestPersistentStorage()).toBe(true);
    expect(formatBytes(1536)).toBe('1.5 KB');
  });
});

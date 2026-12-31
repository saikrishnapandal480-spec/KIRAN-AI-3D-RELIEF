import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DB_NAME,
  ObjectUrlRegistry,
  StorageQuotaExceededError,
  closeDatabase,
  deleteProject,
  downloadLocalArtifact,
  getAllProjects,
  getProject,
  getProjectArtifacts,
  getProjectJobs,
  getUpload,
  initializeLocalDatabase,
  loadLocalProjectHistory,
  openLocalProject,
  persistCompletedProjectLocally,
  persistLocalUpload,
  recordLocalJobProgress,
  recordLocalJobStart,
} from './index';
import type { ProjectDetail, UploadRecord } from '../types';

function makeProjectDetail(id: string, name: string): ProjectDetail {
  return {
    id,
    name,
    upload_id: `u-${id}`,
    engine: 'face',
    quality: 'high',
    status: 'completed',
    progress: 100,
    current_stage: 'Completed',
    model_used: 'Depth Anything V2 Large (ONNX)',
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
    created_at: '2026-12-31T10:00:00.000Z',
    updated_at: '2026-12-31T10:05:00.000Z',
    thumbnail_url: `/api/projects/${id}/files/source_framed.png`,
    depth_preview_url: `/api/projects/${id}/files/depth_preview.png`,
    depth_editable_url: `/api/projects/${id}/files/depth_editable.png`,
    normal_preview_url: `/api/projects/${id}/files/normal_preview.png`,
    glb_url: `/api/projects/${id}/files/model.glb`,
    stl_url: `/api/projects/${id}/download/stl`,
    masks: {
      subject_mask: `/api/projects/${id}/files/subject_mask.png`,
    },
  };
}

describe('Phase 3B Local-First Frontend Integration', () => {
  beforeEach(async () => {
    closeDatabase();
    await new Promise<void>((resolve) => {
      const del = indexedDB.deleteDatabase(DB_NAME);
      del.onsuccess = () => resolve();
      del.onerror = () => resolve();
      del.onblocked = () => resolve();
    });
  });

  it('initializes DB, requests persistent storage, and reports quota status', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        storage: {
          persist: vi.fn().mockResolvedValue(true),
          persisted: vi.fn().mockResolvedValue(true),
          estimate: vi.fn().mockResolvedValue({ usage: 1024 * 1024, quota: 100 * 1024 * 1024 }),
        },
      },
    });
    const status = await initializeLocalDatabase();
    expect(status.available).toBe(true);
    expect(status.persisted).toBe(true);
    expect(status.quota?.usagePercent).toBe(1);
    expect(status.error).toBeNull();
  });

  it('persists upload Blob, job lifecycle, and generated 3D artifacts, then restores after page refresh', async () => {
    const fileBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const file = new File([fileBytes], 'demo.png', { type: 'image/png' });
    const uploadRec: UploadRecord = {
      id: 'u-proj1',
      filename: 'demo.png',
      content_type: 'image/png',
      path: '',
      width: 100,
      height: 100,
      size_bytes: file.size,
      created_at: '2026-12-31T09:59:00.000Z',
      url: '/static/uploads/u-proj1.png',
      analysis: {
        width: 100,
        height: 100,
        aspect_ratio: 1,
        megapixels: 0.01,
        sharpness_laplacian: 100,
        estimated_noise_sigma: 1,
        mean_luma: 120,
        median_luma: 120,
        dynamic_range: 200,
        clipped_dark_pct: 0,
        clipped_bright_pct: 0,
        edge_density: 0.1,
        colorfulness: 20,
        recommended_width_mm: 180,
        recommended_height_mm: 180,
        quality_notes: [],
        auto_denoise_recommended: false,
      },
    };
    await persistLocalUpload(file, uploadRec);
    const storedUpload = await getUpload('u-proj1');
    expect(storedUpload).not.toBeNull();
    expect(Array.from(new Uint8Array(await storedUpload!.blob.arrayBuffer()))).toEqual(Array.from(fileBytes));

    // Job start -> progress -> completion with real Blob downloads
    const proj = makeProjectDetail('proj1', 'Portrait Relief');
    await recordLocalJobStart({ ...proj, status: 'queued', progress: 0, current_stage: 'Queued' });
    await recordLocalJobProgress({ ...proj, status: 'processing', progress: 55, current_stage: 'AI Depth' });

    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('stl')) return new Response(new Uint8Array([83, 84, 76, 1]), { status: 200, headers: { 'content-type': 'application/sla' } });
      if (s.includes('glb')) return new Response(new Uint8Array([71, 76, 66, 2]), { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } });
    }) as unknown as typeof fetch;

    const saved = await persistCompletedProjectLocally(proj, mockFetch, 'generate');
    expect(saved.savedCount).toBeGreaterThanOrEqual(10);
    expect(saved.totalBytes).toBeGreaterThan(0);

    // Simulate FULL PAGE REFRESH: close DB + create fresh ObjectUrlRegistry
    closeDatabase();
    let urlCounter = 0;
    const revoked: string[] = [];
    const registry = new ObjectUrlRegistry(
      () => `blob:mock-${++urlCounter}`,
      (u) => revoked.push(u)
    );

    const history = await loadLocalProjectHistory(registry);
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe('proj1');
    expect(history[0].thumbnail_url?.startsWith('blob:mock-')).toBe(true);
    expect(history[0].depth_preview_url?.startsWith('blob:mock-')).toBe(true);

    const reopened = await openLocalProject('proj1', registry);
    expect(reopened).not.toBeNull();
    expect(reopened!.glb_url?.startsWith('blob:mock-')).toBe(true);
    expect(reopened!.stl_url?.startsWith('blob:mock-')).toBe(true);
    expect(reopened!.masks?.subject_mask?.startsWith('blob:mock-')).toBe(true);

    // Scoped revoke releases only target group URLs
    registry.revokeGroup('proj:proj1:');
    expect(revoked.length).toBeGreaterThan(0);

    // Jobs persisted cleanly
    const jobs = await getProjectJobs('proj1');
    expect(jobs[0].status).toBe('completed');
  });

  it('downloads saved STL artifact locally from IndexedDB without hitting backend', async () => {
    const proj = makeProjectDetail('dl1', 'Offline Download Test');
    const mockFetch = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
    ) as unknown as typeof fetch;
    await persistCompletedProjectLocally(proj, mockFetch, 'generate');

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const u = 'blob:local-stl';
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => revokedUrls.push(u));

    const clicked: string[] = [];
    const origDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        href: '',
        download: '',
        click() {
          clicked.push(this.download);
        },
        remove() {},
      }),
      body: { appendChild() {} },
    } as unknown as Document;

    try {
      const res = await downloadLocalArtifact('dl1', 'stl');
      expect(res).not.toBeNull();
      expect(res!.sizeBytes).toBe(4);
      expect(createdUrls).toEqual(['blob:local-stl']);
      expect(clicked[0]).toContain('.stl');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      globalThis.document = origDoc;
    }
  });

  it('fails truthfully when required Blob download fails and never overwrites existing projects', async () => {
    const existing = makeProjectDetail('keep1', 'Safe Existing');
    const okFetch = vi.fn(async () => new Response(new Uint8Array([9, 9]), { status: 200 })) as unknown as typeof fetch;
    await persistCompletedProjectLocally(existing, okFetch);

    const broken = makeProjectDetail('bad1', 'Failed Fetch');
    const failFetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('stl')) return new Response('boom', { status: 500 });
      return new Response(new Uint8Array([1, 2]), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(persistCompletedProjectLocally(broken, failFetch)).rejects.toThrow(/STL/i);
    // Existing project still completely intact
    expect(await getProject('keep1')).not.toBeNull();
    expect(await getProjectArtifacts('keep1')).not.toHaveLength(0);
    // No STL artifact stored for failed project
    expect((await getProjectArtifacts('bad1')).find((a) => a.kind === 'stl')).toBeUndefined();
  });

  it('handles QuotaExceededError without deleting existing user projects', async () => {
    const existing = makeProjectDetail('safe1', 'Existing Safe');
    const okFetch = vi.fn(async () => new Response(new Uint8Array([5, 6]), { status: 200 })) as unknown as typeof fetch;
    await persistCompletedProjectLocally(existing, okFetch);

    const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Quota full', 'QuotaExceededError');
    });

    try {
      await expect(persistCompletedProjectLocally(makeProjectDetail('new1', 'Too Big'), okFetch)).rejects.toBeInstanceOf(
        StorageQuotaExceededError
      );
    } finally {
      putSpy.mockRestore();
    }

    expect(await getProject('safe1')).not.toBeNull();
    expect((await getAllProjects()).map((p) => p.id)).toEqual(['safe1']);
  });

  it('scopes delete strictly to the selected project', async () => {
    const okFetch = vi.fn(async () => new Response(new Uint8Array([7, 8]), { status: 200 })) as unknown as typeof fetch;
    await persistCompletedProjectLocally(makeProjectDetail('a', 'Project A'), okFetch);
    await persistCompletedProjectLocally(makeProjectDetail('b', 'Project B'), okFetch);

    await deleteProject('a');
    expect(await getProject('a')).toBeNull();
    expect(await getProjectArtifacts('a')).toHaveLength(0);
    expect(await getProject('b')).not.toBeNull();
    expect((await getProjectArtifacts('b')).length).toBeGreaterThan(0);
  });
});

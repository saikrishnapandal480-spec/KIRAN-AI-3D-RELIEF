import type {
  CNCSettings,
  DepthEditPayload,
  HardwareStatus,
  ModelInfo,
  ProcessingSettings,
  ProjectDetail,
  ProjectSummary,
  ReliefGeometrySettings,
  UploadRecord,
} from '../types';

/**
 * Resolve backend base URL in priority order:
 *   1. Electron desktop preload bridge (`window.kiranDesktop.apiBaseUrl`)
 *   2. Explicit `VITE_API_BASE_URL` environment variable
 *   3. Empty string (local Vite dev proxy `/api` & `/static` -> `127.0.0.1:8000`)
 * Never store secrets or API keys in VITE_* variables or preload bridges.
 */
const DESKTOP_BASE =
  typeof window !== 'undefined' && window.kiranDesktop?.apiBaseUrl
    ? window.kiranDesktop.apiBaseUrl
    : '';
const RAW_BASE = (DESKTOP_BASE || import.meta.env.VITE_API_BASE_URL || '').trim();
export const API_BASE_URL = RAW_BASE.replace(/\/+$/, '');

export function resolveApiUrl(path?: string | null): string | null {
  if (!path) return null;
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalized}`;
}

function normalizeUpload(u: UploadRecord): UploadRecord {
  return {
    ...u,
    url: resolveApiUrl(u.url) || u.url,
  };
}

function normalizeProjectSummary(p: ProjectSummary): ProjectSummary {
  return {
    ...p,
    thumbnail_url: resolveApiUrl(p.thumbnail_url),
    depth_preview_url: resolveApiUrl(p.depth_preview_url),
  };
}

function normalizeProjectDetail(p: ProjectDetail): ProjectDetail {
  const masks: Record<string, string> = {};
  if (p.masks) {
    for (const [k, v] of Object.entries(p.masks)) {
      const resolved = resolveApiUrl(v);
      if (resolved) masks[k] = resolved;
    }
  }
  return {
    ...p,
    thumbnail_url: resolveApiUrl(p.thumbnail_url),
    depth_preview_url: resolveApiUrl(p.depth_preview_url),
    depth_editable_url: resolveApiUrl(p.depth_editable_url),
    normal_preview_url: resolveApiUrl(p.normal_preview_url),
    glb_url: resolveApiUrl(p.glb_url),
    stl_url: resolveApiUrl(p.stl_url),
    masks,
  };
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const target = resolveApiUrl(url) || url;
  const res = await fetch(target, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = data.detail || data.message || msg;
    } catch {
      msg = await res.text().catch(() => msg);
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getHardware: () => reqJson<HardwareStatus>('/api/system/hardware'),
  getModels: () =>
    reqJson<{ models: ModelInfo[]; downloads_enabled?: boolean }>('/api/models'),
  downloadModel: (modelId: string) =>
    reqJson<{ model: ModelInfo }>(`/api/models/${encodeURIComponent(modelId)}/download`, {
      method: 'POST',
    }),
  getPresets: () =>
    reqJson<{ quality_presets: Record<string, any>; materials: Record<string, any> }>('/api/presets'),

  uploadPhoto: async (file: File): Promise<UploadRecord> => {
    const fd = new FormData();
    fd.append('file', file);
    const rec = await reqJson<UploadRecord>('/api/uploads', { method: 'POST', body: fd });
    return normalizeUpload(rec);
  },

  generate: async (payload: {
    upload_id: string;
    project_name?: string;
    settings: ProcessingSettings;
    geometry: ReliefGeometrySettings;
    cnc: CNCSettings;
  }) => {
    const res = await reqJson<{ projects: ProjectDetail[] }>('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { projects: res.projects.map(normalizeProjectDetail) };
  },

  batchGenerate: async (payload: {
    upload_ids: string[];
    settings: ProcessingSettings;
    geometry: ReliefGeometrySettings;
    cnc: CNCSettings;
  }) => {
    const res = await reqJson<{ batch_id: string; projects: ProjectDetail[] }>('/api/batch/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { batch_id: res.batch_id, projects: res.projects.map(normalizeProjectDetail) };
  },

  listProjects: async () => {
    const res = await reqJson<{ projects: ProjectSummary[] }>('/api/projects');
    return { projects: res.projects.map(normalizeProjectSummary) };
  },

  getProject: async (id: string) => {
    const p = await reqJson<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`);
    return normalizeProjectDetail(p);
  },

  cancelProject: (id: string) =>
    reqJson<{ status: string }>(`/api/projects/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteProject: (id: string) =>
    reqJson<{ deleted: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  rebuildProject: async (id: string, payload: DepthEditPayload) => {
    const p = await reqJson<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}/rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return normalizeProjectDetail(p);
  },

  downloadUrl: (
    id: string,
    fmt: 'stl' | 'obj' | 'ply' | 'glb' | 'heightmap' | 'depth' | 'depth_raw' | 'normal' | 'manifest'
  ) => resolveApiUrl(`/api/projects/${encodeURIComponent(id)}/download/${fmt}`)!,

  subscribeProjectEvents: (id: string, onUpdate: (p: ProjectDetail) => void, onDone?: () => void) => {
    const url = resolveApiUrl(`/api/projects/${encodeURIComponent(id)}/events`)!;
    const es = new EventSource(url);
    es.onmessage = (evt) => {
      try {
        const raw = JSON.parse(evt.data) as ProjectDetail;
        const data = normalizeProjectDetail(raw);
        onUpdate(data);
        if (['completed', 'failed', 'cancelled'].includes(data.status)) {
          es.close();
          onDone?.();
        }
      } catch {
        // Ignore parse glitch or keepalive comment
      }
    };
    es.onerror = () => {
      es.close();
      onDone?.();
    };
    return () => es.close();
  },
};

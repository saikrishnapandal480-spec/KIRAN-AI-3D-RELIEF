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

const BASE = '';

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, init);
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
  getModels: () => reqJson<{ models: ModelInfo[] }>('/api/models'),
  downloadModel: (modelId: string) =>
    reqJson<{ model: ModelInfo }>(`/api/models/${encodeURIComponent(modelId)}/download`, {
      method: 'POST',
    }),
  getPresets: () =>
    reqJson<{ quality_presets: Record<string, any>; materials: Record<string, any> }>('/api/presets'),

  uploadPhoto: async (file: File): Promise<UploadRecord> => {
    const fd = new FormData();
    fd.append('file', file);
    return reqJson<UploadRecord>('/api/uploads', { method: 'POST', body: fd });
  },

  generate: (payload: {
    upload_id: string;
    project_name?: string;
    settings: ProcessingSettings;
    geometry: ReliefGeometrySettings;
    cnc: CNCSettings;
  }) =>
    reqJson<{ projects: ProjectDetail[] }>('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  batchGenerate: (payload: {
    upload_ids: string[];
    settings: ProcessingSettings;
    geometry: ReliefGeometrySettings;
    cnc: CNCSettings;
  }) =>
    reqJson<{ batch_id: string; projects: ProjectDetail[] }>('/api/batch/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  listProjects: () => reqJson<{ projects: ProjectSummary[] }>('/api/projects'),
  getProject: (id: string) => reqJson<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`),
  cancelProject: (id: string) =>
    reqJson<{ status: string }>(`/api/projects/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteProject: (id: string) =>
    reqJson<{ deleted: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  rebuildProject: (id: string, payload: DepthEditPayload) =>
    reqJson<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}/rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  downloadUrl: (id: string, fmt: 'stl' | 'obj' | 'ply' | 'glb' | 'heightmap' | 'depth' | 'depth_raw' | 'normal' | 'manifest') =>
    `/api/projects/${encodeURIComponent(id)}/download/${fmt}`,

  subscribeProjectEvents: (id: string, onUpdate: (p: ProjectDetail) => void, onDone?: () => void) => {
    const es = new EventSource(`/api/projects/${encodeURIComponent(id)}/events`);
    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data) as ProjectDetail;
        onUpdate(data);
        if (['completed', 'failed', 'cancelled'].includes(data.status)) {
          es.close();
          onDone?.();
        }
      } catch {
        // Ignore parse glitch
      }
    };
    es.onerror = () => {
      es.close();
      onDone?.();
    };
    return () => es.close();
  },
};

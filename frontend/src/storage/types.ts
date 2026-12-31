import type {
  CNCSettings,
  ImageAnalysis,
  ProcessingSettings,
  QualityPresetKey,
  QualityReport,
  ReliefGeometrySettings,
  StageProgress,
} from '../types';

export type LocalArtifactKind =
  | 'stl'
  | 'obj'
  | 'ply'
  | 'glb'
  | 'heightmap'
  | 'depth'
  | 'depth_raw'
  | 'depth_editable'
  | 'normal'
  | 'source_framed'
  | 'mask'
  | 'manifest';

export type LocalJobType = 'generate' | 'rebuild';
export type LocalJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface LocalProjectRecord {
  id: string;
  name: string;
  uploadId: string;
  engine: 'face' | 'complete';
  quality: QualityPresetKey;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  currentStage: string;
  modelUsed: string;
  settings: ProcessingSettings;
  geometry: ReliefGeometrySettings;
  cnc: CNCSettings;
  stages: StageProgress[];
  report?: QualityReport | null;
  manifest?: Record<string, any> | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalUploadRecord {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  width: number;
  height: number;
  analysis?: ImageAnalysis | null;
  blob: Blob;
  createdAt: string;
}

export interface LocalArtifactRecord {
  id: string;
  projectId: string;
  kind: LocalArtifactKind;
  name: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  blob: Blob;
  createdAt: string;
  updatedAt: string;
}

export interface LocalJobRecord {
  id: string;
  projectId: string;
  jobType: LocalJobType;
  status: LocalJobStatus;
  progress: number;
  currentStage: string;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string | null;
}

export interface LocalSettingRecord<T = unknown> {
  key: string;
  value: T;
  updatedAt: string;
}

export interface StorageQuotaInfo {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  availableBytes: number;
  usagePercent: number;
  persisted: boolean;
  summary: string;
}

export class StorageQuotaExceededError extends Error {
  readonly usageBytes?: number;
  readonly quotaBytes?: number;

  constructor(
    message = 'Browser storage quota exceeded. Export or delete older projects to free space.',
    usageBytes?: number,
    quotaBytes?: number
  ) {
    super(message);
    this.name = 'StorageQuotaExceededError';
    this.usageBytes = usageBytes;
    this.quotaBytes = quotaBytes;
  }
}

export class StorageUnavailableError extends Error {
  constructor(message = 'IndexedDB local storage is not available in this browser context.') {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}

export type EngineType = 'face' | 'complete' | 'both';
export type QualityPresetKey = 'draft' | 'high' | 'ultra' | 'maximum';

export type MaterialKey =
  | 'teak'
  | 'rosewood'
  | 'mdf'
  | 'natural_wood'
  | 'marble'
  | 'stone'
  | 'brass'
  | 'bronze'
  | 'silver'
  | 'custom';

export interface HardwareStatus {
  device: string;
  cuda_available: boolean;
  gpu_name?: string | null;
  vram_total_gb: number;
  vram_free_gb: number;
  cpu_count: number;
  ram_total_gb: number;
  ram_available_gb: number;
  disk_free_gb: number;
  onnx_providers: string[];
  torch_version?: string | null;
  recommended_quality: QualityPresetKey;
  recommended_model: string;
  recommended_tile_size: number;
  warnings: string[];
}

export interface ModelInfo {
  id: string;
  name: string;
  family: string;
  task: string;
  repo_id: string;
  backend: string;
  license: string;
  vram_gb: number;
  ram_gb: number;
  size_mb: number;
  quality_rank: number;
  description: string;
  available_local: boolean;
  local_path?: string | null;
  runtime_ready: boolean;
  status_note: string;
}

export interface ImageAnalysis {
  width: number;
  height: number;
  aspect_ratio: number;
  megapixels: number;
  sharpness_laplacian: number;
  estimated_noise_sigma: number;
  mean_luma: number;
  median_luma: number;
  dynamic_range: number;
  clipped_dark_pct: number;
  clipped_bright_pct: number;
  edge_density: number;
  colorfulness: number;
  recommended_width_mm: number;
  recommended_height_mm: number;
  quality_notes: string[];
  auto_denoise_recommended: boolean;
}

export interface UploadRecord {
  id: string;
  filename: string;
  content_type: string;
  path: string;
  width: number;
  height: number;
  size_bytes: number;
  analysis: ImageAnalysis;
  created_at: string;
  url: string;
}

export interface ProcessingSettings {
  engine: EngineType;
  quality: QualityPresetKey;
  depth_model: string;
  enable_ensemble: boolean;
  face_detail_enhancement: number;
  micro_detail_preservation: number;
  fine_surface_refinement: number;
  edge_preservation: number;
  adaptive_mesh_resolution: boolean;
  detail_preserving_smoothness: number;
  natural_depth_enhancement: number;
  photo_brightness_corr: number;
  photo_contrast_corr: number;
  photo_denoise: boolean;
  face_auto_frame: boolean;
  face_background_fade: number;
}

export interface ReliefGeometrySettings {
  width_mm: number;
  height_mm: number;
  keep_aspect_ratio: boolean;
  total_thickness_mm: number;
  relief_depth_mm: number;
  base_thickness_mm: number;
  machining_margin_mm: number;
  draft_angle_deg: number;
  surface_smoothness: number;
  mesh_density: number;
  adaptive_mesh: boolean;
  detail_intensity: number;
  foreground_depth: number;
  background_depth: number;
  depth_gamma: number;
  edge_refinement: number;
  invert_depth: boolean;
  frame_style: 'flat' | 'beveled' | 'oval';
}

export interface CNCSettings {
  material: MaterialKey;
  board_width_mm: number;
  board_height_mm: number;
  board_thickness_mm: number;
  tool_diameter_mm: number;
  roughing_tool_mm: number;
  stepover_mm: number;
  safe_margin_mm: number;
  min_feature_target_mm: number;
}

export interface StageProgress {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'error';
  progress: number;
  duration_ms: number;
  detail: string;
}

export interface QualityCheckItem {
  key: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  value: string;
  message: string;
}

export interface QualityReport {
  overall_status: 'pass' | 'warn' | 'fail';
  overall_score: number;
  ready_for_export: boolean;
  ready_for_cam_review: boolean;
  checks: QualityCheckItem[];
  metrics: Record<string, any>;
  cnc_advisories: string[];
  cam_disclaimer: string;
}

export interface ProjectDetail {
  id: string;
  name: string;
  upload_id: string;
  engine: 'face' | 'complete';
  quality: QualityPresetKey;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  current_stage: string;
  batch_id?: string | null;
  model_used: string;
  settings: ProcessingSettings;
  geometry: ReliefGeometrySettings;
  cnc: CNCSettings;
  stages: StageProgress[];
  report?: QualityReport | null;
  manifest?: Record<string, any> | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
  thumbnail_url?: string | null;
  depth_preview_url?: string | null;
  depth_editable_url?: string | null;
  normal_preview_url?: string | null;
  glb_url?: string | null;
  stl_url?: string | null;
  masks?: Record<string, string>;
}

export interface ProjectSummary {
  id: string;
  name: string;
  upload_id: string;
  engine: 'face' | 'complete';
  quality: QualityPresetKey;
  status: string;
  progress: number;
  current_stage: string;
  created_at: string;
  updated_at: string;
  model_used: string;
  thumbnail_url?: string | null;
  depth_preview_url?: string | null;
  overall_score?: number | null;
  watertight?: boolean | null;
  dimensions_mm?: { width_mm: number; height_mm: number; total_thickness_mm: number } | null;
  batch_id?: string | null;
  error?: string | null;
}

export interface DepthEditPayload {
  foreground_depth: number;
  background_depth: number;
  depth_range_min: number;
  depth_range_max: number;
  subject_separation: number;
  face_depth_refinement: number;
  hair_detail_refinement: number;
  edited_depth_png_b64?: string | null;
  geometry?: ReliefGeometrySettings;
  cnc?: CNCSettings;
}

export interface MaterialPreset {
  key: MaterialKey;
  label: string;
  density_g_cm3: number;
  color: string;
  secondaryColor: string;
  roughness: number;
  metalness: number;
  recommended_stepover: number;
  pattern: 'wood' | 'marble' | 'stone' | 'mdf' | 'metal' | 'custom';
}

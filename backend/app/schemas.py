"""Pydantic schemas for KIRAN AI 3D RELIEF REST API."""

from __future__ import annotations

from enum import Enum
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class EngineType(str, Enum):
    FACE = "face"
    COMPLETE = "complete"
    BOTH = "both"


class QualityPreset(str, Enum):
    DRAFT = "draft"
    HIGH = "high"
    ULTRA = "ultra"
    MAXIMUM = "maximum"


class ProcessingSettings(BaseModel):
    engine: EngineType = EngineType.BOTH
    quality: QualityPreset = QualityPreset.HIGH
    depth_model: str = Field(default="auto", description="auto or model ID from MODEL_REGISTRY")
    enable_ensemble: bool = Field(default=False, description="Fuse Large + Small models for maximum multi-scale stability")
    # Ultra quality detail controls
    face_detail_enhancement: float = Field(default=0.75, ge=0.0, le=1.0)
    micro_detail_preservation: float = Field(default=0.65, ge=0.0, le=1.0)
    fine_surface_refinement: float = Field(default=0.60, ge=0.0, le=1.0)
    edge_preservation: float = Field(default=0.80, ge=0.0, le=1.0)
    adaptive_mesh_resolution: bool = Field(default=True)
    detail_preserving_smoothness: float = Field(default=0.22, ge=0.0, le=1.0)
    natural_depth_enhancement: float = Field(default=0.55, ge=0.0, le=1.0)
    # Optional photographic correction ONLY (never used as primary depth!)
    photo_brightness_corr: float = Field(default=0.0, ge=-0.4, le=0.4)
    photo_contrast_corr: float = Field(default=1.0, ge=0.6, le=1.5)
    photo_denoise: bool = Field(default=False)
    # Engine A framing mode
    face_auto_frame: bool = Field(default=True, description="Automatically frame bust portrait around detected face(s) in Face Relief mode")
    face_background_fade: float = Field(default=0.85, ge=0.0, le=1.0, description="Softly compress distant background behind portrait bust in Engine A")


class ReliefGeometrySettings(BaseModel):
    width_mm: float = Field(default=180.0, gt=10.0, le=2000.0)
    height_mm: float = Field(default=240.0, gt=10.0, le=2000.0)
    keep_aspect_ratio: bool = Field(default=True)
    total_thickness_mm: float = Field(default=22.0, gt=2.0, le=300.0)
    relief_depth_mm: float = Field(default=14.0, gt=0.5, le=250.0)
    base_thickness_mm: float = Field(default=8.0, ge=1.0, le=200.0)
    machining_margin_mm: float = Field(default=5.0, ge=0.0, le=100.0)
    draft_angle_deg: float = Field(default=4.0, ge=0.0, le=30.0)
    surface_smoothness: float = Field(default=0.18, ge=0.0, le=1.0)
    mesh_density: int = Field(default=420, ge=64, le=1024, description="Target resolution along the longer edge")
    adaptive_mesh: bool = Field(default=True)
    detail_intensity: float = Field(default=0.65, ge=0.0, le=1.5)
    foreground_depth: float = Field(default=1.0, ge=0.2, le=1.5)
    background_depth: float = Field(default=0.18, ge=0.0, le=1.0)
    depth_gamma: float = Field(default=1.0, ge=0.4, le=2.2)
    edge_refinement: float = Field(default=0.75, ge=0.0, le=1.0)
    invert_depth: bool = Field(default=False)
    frame_style: str = Field(default="flat", description="flat, beveled, or oval")


class CNCSettings(BaseModel):
    material: str = Field(default="teak")
    board_width_mm: float = Field(default=220.0, gt=10.0, le=3000.0)
    board_height_mm: float = Field(default=280.0, gt=10.0, le=3000.0)
    board_thickness_mm: float = Field(default=25.0, gt=2.0, le=300.0)
    tool_diameter_mm: float = Field(default=1.5, gt=0.1, le=25.0)
    roughing_tool_mm: float = Field(default=6.0, gt=0.5, le=50.0)
    stepover_mm: float = Field(default=0.15, gt=0.01, le=5.0)
    safe_margin_mm: float = Field(default=8.0, ge=0.0, le=100.0)
    min_feature_target_mm: float = Field(default=0.4, gt=0.05, le=10.0)


class DepthEditRequest(BaseModel):
    foreground_depth: float = Field(default=1.0, ge=0.2, le=1.5)
    background_depth: float = Field(default=0.18, ge=0.0, le=1.0)
    depth_range_min: float = Field(default=0.0, ge=0.0, le=0.95)
    depth_range_max: float = Field(default=1.0, ge=0.05, le=1.0)
    subject_separation: float = Field(default=0.0, ge=-0.5, le=0.8)
    face_depth_refinement: float = Field(default=0.0, ge=-0.5, le=0.8)
    hair_detail_refinement: float = Field(default=0.0, ge=-0.5, le=0.8)
    edited_depth_png_b64: Optional[str] = Field(
        default=None,
        description="Optional base64 8-bit or 16-bit grayscale PNG from interactive brush editor",
    )
    geometry: Optional[ReliefGeometrySettings] = None
    cnc: Optional[CNCSettings] = None


class GenerateRequest(BaseModel):
    upload_id: str
    project_name: Optional[str] = None
    settings: ProcessingSettings = Field(default_factory=ProcessingSettings)
    geometry: ReliefGeometrySettings = Field(default_factory=ReliefGeometrySettings)
    cnc: CNCSettings = Field(default_factory=CNCSettings)


class BatchGenerateRequest(BaseModel):
    upload_ids: List[str]
    settings: ProcessingSettings = Field(default_factory=ProcessingSettings)
    geometry: ReliefGeometrySettings = Field(default_factory=ReliefGeometrySettings)
    cnc: CNCSettings = Field(default_factory=CNCSettings)


class StageProgress(BaseModel):
    id: str
    label: str
    status: str = "pending"  # pending | running | done | skipped | error
    progress: float = 0.0
    duration_ms: float = 0.0
    detail: str = ""


class QualityCheckItem(BaseModel):
    key: str
    label: str
    status: str  # pass | warn | fail
    value: str
    message: str


class QualityReport(BaseModel):
    overall_status: str  # pass | warn | fail
    overall_score: float
    ready_for_export: bool
    ready_for_cam_review: bool
    checks: List[QualityCheckItem]
    metrics: Dict[str, Any]
    cnc_advisories: List[str]
    cam_disclaimer: str


class HardwareStatus(BaseModel):
    device: str
    cuda_available: bool
    gpu_name: Optional[str] = None
    vram_total_gb: float = 0.0
    vram_free_gb: float = 0.0
    cpu_count: int
    ram_total_gb: float
    ram_available_gb: float
    disk_free_gb: float
    onnx_providers: List[str]
    torch_version: Optional[str] = None
    recommended_quality: str
    recommended_model: str
    recommended_tile_size: int
    warnings: List[str] = Field(default_factory=list)


class ModelInfo(BaseModel):
    id: str
    name: str
    family: str
    task: str
    repo_id: str
    backend: str
    license: str
    vram_gb: float
    ram_gb: float
    size_mb: int
    quality_rank: int
    description: str
    available_local: bool
    local_path: Optional[str] = None
    runtime_ready: bool
    status_note: str = ""


class ProjectSummary(BaseModel):
    id: str
    name: str
    upload_id: str
    engine: str
    quality: str
    status: str
    created_at: str
    updated_at: str
    model_used: str = ""
    thumbnail_url: Optional[str] = None
    depth_preview_url: Optional[str] = None
    overall_score: Optional[float] = None
    watertight: Optional[bool] = None
    dimensions_mm: Optional[Dict[str, float]] = None
    batch_id: Optional[str] = None
    error: Optional[str] = None

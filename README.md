# KIRAN AI 3D RELIEF

**Ultra Photorealistic AI Photo-to-3D Bas-Relief Generator · Maximum Detail · CNC-Ready STL**

KIRAN AI 3D RELIEF is a full-stack AI sculpting platform that converts photographs into genuine, watertight, manifold, physically-dimensioned 3D bas-relief models — with **two independent AI relief engines** from a single uploaded photograph.

---

## Strict Engineering Guarantee: Zero Brightness-Based Fake 3D

Brightness, contrast, and grayscale embossing are **never** used as the primary source of 3D depth.

Every relief mesh is reconstructed from:
1. **Genuine AI Monocular Depth Estimation** — Depth Anything V2 Large (ViT-L) / Small (ViT-S), plus optional PyTorch/Transformers/Diffusers adapters for **Marigold v1.1**, **ZoeDepth**, and **MiDaS DPT-Hybrid**.
2. **Seamless Tiled High-Resolution Inference** — overlapping patch inference aligned to global perspective via IRLS affine least-squares fitting and cosine feather blending.
3. **478-Point 3D Facial Landmark Geometry** — MediaPipe Face Mesh harmonizing anatomical nose bridge, nostrils, eyeballs, eyelids, eyebrows, lips, mouth cavity/teeth recess, cheekbones, chin, and forehead with AI depth while preserving identity.
4. **Semantic Segmentation** — SegFormer human/face/hair/clothing parsing, Torchvision DeepLabV3, and AI-depth-prior GrabCut.
5. **Multi-Scale Zero-Mean Detail Preservation Engine** — bounded, edge-coherence-gated micro-relief (≤ ±3.2% on skin, ≤ ±6.8% on hair/foliage/ornaments; >95% of surface elevation energy comes strictly from AI depth).
6. **Watertight 2-Manifold Solid Mesh Generator** — physically dimensioned in millimeters with machining margin, draft-angle side walls, outward normals, and a 12-point QC validation gate before export.

---

## Two Independent Relief Engines

| Engine | Module | Purpose |
| :--- | :--- | :--- |
| **Engine A: Ultra Realistic Face Relief** | `backend/app/pipelines/face_relief_engine.py` | Museum-grade portrait bust bas-relief preserving facial identity, eyes/eyelids, nose/nostrils, lips/teeth, ears, skin, beard/moustache, hair strands, neck, shoulders, clothing, and jewelry. |
| **Engine B: Complete Photo 3D Relief** | `backend/app/pipelines/complete_photo_engine.py` | Full-scene 3D bas-relief preserving **every** element — people, clothing folds, ornaments, trees, branches, individual leaves, flowers, animals, birds, buildings, and background depth. **Never removes the background.** |

---

## 16-Stage Processing Pipeline

1. Original Image Analysis (EXIF, sharpness, noise, dynamic range)
2. Subject Detection
3. Face Detection & 478 3D Facial Landmarks
4. Semantic Segmentation (face/skin/hair/clothing/foliage/background)
5. AI Depth Estimation (global + overlapping affine-aligned tiles + optional ensemble)
6. Edge-Aware Depth Map Refinement (chrominance-guided filter + anti-halo clamping)
7. Facial Geometry Refinement (anatomical 3D landmark fusion)
8. Hair & Clothing Detail Reconstruction
9. Background Depth Reconstruction (compressed bas-relief hierarchy)
10. Fine-Detail Enhancement (bounded zero-mean DoG micro-relief)
11. Multi-Scale Depth Refinement
12. Continuous Surface Reconstruction
13. 3D Mesh Generation (adaptive ROI-weighted manifold solid in mm)
14. Mesh Optimization (normal/winding verification, unreferenced vertex cleanup)
15. CNC Validation (12-point geometric, AI-authenticity, stock-fit & tool-size QC)
16. STL & Multi-Format Export (`STL`, `OBJ`, `PLY`, `GLB`, 16-bit Heightmap PNG, Depth PNG, Normal Map PNG)

---

## Quick Start (Windows PowerShell)

### 1. Automated Setup (CPU Default + Auto-CUDA Ready)
```powershell
.\scripts\setup.ps1
```

### 2. NVIDIA RTX GPU Setup (including RTX 4050 6 GB VRAM)
```powershell
.\scripts\setup_gpu.ps1
```
This installs PyTorch CUDA 12.4 wheels, `onnxruntime-gpu`, and `diffusers` (enabling Marigold v1.1 FP16 with CPU offload and attention slicing).

### 3. Check & Download AI Models
```powershell
.\.venv\Scripts\python.exe scripts\download_models.py
.\.venv\Scripts\python.exe scripts\download_models.py --recommended
```
> **Already cached?** The backend automatically discovers existing Hugging Face Hub models in `%USERPROFILE%\.cache\huggingface\hub`, including `onnx-community/depth-anything-v2-large` and `onnx-community/depth-anything-v2-small`.

### 4. Launch Backend + Frontend
```powershell
.\scripts\start_all.ps1
```
Or launch individually:
```powershell
.\scripts\start_backend.ps1   # FastAPI at http://127.0.0.1:8000 (Swagger docs at /docs)
.\scripts\start_frontend.ps1  # React Studio at http://127.0.0.1:5173
```

---

## Model Registry & Licensing Notes

| Model ID | Backend | VRAM | License | Best For |
| :--- | :--- | :---: | :--- | :--- |
| `depth-anything-v2-large-onnx` | ONNX Runtime | ~2.5 GB | CC-BY-NC-4.0 | Maximum detail faces & scenes |
| `depth-anything-v2-small-onnx` | ONNX Runtime | ~0.8 GB | Apache-2.0 | Fast drafts & commercial use |
| `marigold-depth-v1-1` | Diffusers FP16 | ~5.5 GB | Apache-2.0 | Sharp micro-edges (RTX 4050+) |
| `zoedepth-nyu-kitti` | Transformers | ~3.0 GB | MIT | Metric outdoor/architecture depth |
| `midas-dpt-hybrid` | Transformers | ~1.8 GB | MIT | Lightweight permissive fallback |
| `segformer-b2-human` | Transformers | ~1.2 GB | MIT | Face/hair/clothing parsing |
| `deeplabv3-resnet50` | Torchvision | ~1.0 GB | BSD-3-Clause | People/animals/plants segmentation |
| `mediapipe-face-mesh` | MediaPipe | ~0.1 GB | Apache-2.0 | 478-point 3D facial geometry |

---

## CNC Manufacturing Note

Every exported `.stl` is validated by Trimesh for watertight closure, 2-manifold edges, positive signed volume, consistent outward normals, zero disconnected fragments, physical mm dimensions, and tool-size advisories. **No single STL is automatically ready for every CNC machine** — import into your CAM software (Vectric Aspire/VCarve, ArtCAM, Carveco, Fusion 360) to configure workholding, roughing/finishing feeds, speeds, spindle RPM, and machine-specific toolpaths.

---

## Acceptance Tests

Run the 5-category end-to-end acceptance suite:
```powershell
.\.venv\Scripts\python.exe backend\tests\test_acceptance.py
```
This tests close-up portrait, full-body photo, family group photo, trees & leaves, and complex background scenes through both independent engines, validates STL watertight manifold geometry, checks AI-depth authenticity (non-brightness), and verifies HTTP download endpoints.

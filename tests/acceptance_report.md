# KIRAN AI 3D RELIEF — Final Acceptance Test Report

- **Device:** `cpu` (14 CPUs, 15.52 GB RAM)
- **ONNX Providers:** `AzureExecutionProvider, CPUExecutionProvider`
- **Tests Run:** 8 | **Failures:** 0

| Photo | Engine | AI Model | Faces | AI Energy | Tris | STL MB | Dims (mm) | Watertight | Open/NM | QC | Time | Sheet |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 01_portrait_closeup.png | FACE | Depth Anything V2 Large (ONNX) | 1 | 99.97% | 130,446 | 6.22 | 240.4x171.9x22.0 | YES | 0/0 | 100.0 | 36.3s | `01_portrait_closeup_face_comparison.png` |
| 01_portrait_closeup.png | COMPLETE | Depth Anything V2 Large (ONNX) | 1 | 99.95% | 130,446 | 6.22 | 240.4x171.9x22.0 | YES | 0/0 | 100.0 | 31.55s | `01_portrait_closeup_complete_comparison.png` |
| 02_full_body.png | FACE | Depth Anything V2 Large (ONNX) | 0 | 99.9% | 121,990 | 5.82 | 160.4x240.4x21.9 | YES | 0/0 | 100.0 | 40.89s | `02_full_body_face_comparison.png` |
| 02_full_body.png | COMPLETE | Depth Anything V2 Large (ONNX) | 0 | 99.82% | 121,990 | 5.82 | 160.4x240.4x21.9 | YES | 0/0 | 100.0 | 43.57s | `02_full_body_complete_comparison.png` |
| 03_family_group.png | FACE | Depth Anything V2 Large (ONNX) | 6 | 99.84% | 121,990 | 5.82 | 240.4x160.4x22.0 | YES | 0/0 | 100.0 | 11.25s | `03_family_group_face_comparison.png` |
| 03_family_group.png | COMPLETE | Depth Anything V2 Large (ONNX) | 6 | 99.77% | 121,990 | 5.82 | 240.4x160.4x22.0 | YES | 0/0 | 100.0 | 11.63s | `03_family_group_complete_comparison.png` |
| 04_trees_and_leaves.png | COMPLETE | Depth Anything V2 Large (ONNX) | 0 | 99.93% | 141,318 | 6.74 | 186.0x240.4x21.9 | YES | 0/0 | 100.0 | 27.49s | `04_trees_and_leaves_complete_comparison.png` |
| 05_complex_background.png | COMPLETE | Depth Anything V2 Large (ONNX) | 1 | 99.8% | 137,090 | 6.54 | 180.4x240.4x21.9 | YES | 0/0 | 100.0 | 28.27s | `05_complex_background_complete_comparison.png` |

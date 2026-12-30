"""
Optional Blender Python (bpy) bridge for advanced quad remeshing or voxel smoothing.
Automatically activates when Blender is installed on the system; otherwise cleanly skips.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Optional


def find_blender_executable() -> Optional[str]:
    """Locate Blender binary on PATH or standard Windows/macOS/Linux installation paths."""
    found = shutil.which("blender")
    if found:
        return found
    candidates = [
        Path("C:/Program Files/Blender Foundation"),
        Path("/Applications/Blender.app/Contents/MacOS/Blender"),
        Path("/usr/bin/blender"),
    ]
    for c in candidates:
        if c.is_file():
            return str(c)
        if c.is_dir():
            exes = sorted(c.rglob("blender.exe"), reverse=True)
            if exes:
                return str(exes[0])
    return None


def smooth_remesh_with_blender(
    input_stl: Path,
    output_stl: Path,
    voxel_size_mm: float = 0.45,
    smooth_iterations: int = 3,
    timeout_sec: int = 180,
) -> bool:
    """Invoke headless Blender to voxel-remesh & lightly polish a relief STL if Blender is present."""
    blender = find_blender_executable()
    if not blender:
        return False

    bpy_script = f"""
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.stl_import(filepath=r"{input_stl}")
obj = bpy.context.selected_objects[0]
mod = obj.modifiers.new("Remesh", type='REMESH')
mod.mode = 'VOXEL'
mod.voxel_size = {voxel_size_mm}
bpy.ops.object.modifier_apply(modifier=mod.name)
sm = obj.modifiers.new("Smooth", type='CORRECTIVE_SMOOTH')
sm.iterations = {smooth_iterations}
bpy.ops.object.modifier_apply(modifier=sm.name)
bpy.ops.wm.stl_export(filepath=r"{output_stl}")
"""
    try:
        res = subprocess.run(
            [blender, "--background", "--python-expr", bpy_script],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout_sec,
        )
        return res.returncode == 0 and output_stl.exists() and output_stl.stat().st_size > 100
    except Exception:
        return False

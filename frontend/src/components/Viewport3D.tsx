import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  Camera,
  Loader2,
  Sun,
  Grid,
  Scan,
  Maximize2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { MaterialKey, ProjectDetail } from '../types';
import { createPreviewMaterial, MATERIAL_LIST } from '../utils/materials';

type CameraView = 'front' | 'back' | 'left' | 'right' | 'top' | 'iso';

interface Viewport3DProps {
  project: ProjectDetail;
  material: MaterialKey;
  onChangeMaterial: (m: MaterialKey) => void;
}

export function Viewport3D({ project, material, onChangeMaterial }: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const meshGroupRef = useRef<THREE.Group | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const perspCamRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCamRef = useRef<THREE.OrthographicCamera | null>(null);
  const activeCamRef = useRef<THREE.Camera | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const boundsRef = useRef<{ size: THREE.Vector3; radius: number }>({
    size: new THREE.Vector3(200, 200, 20),
    radius: 140,
  });

  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [projection, setProjection] = useState<'perspective' | 'orthographic'>('perspective');
  const [wireframe, setWireframe] = useState(false);
  const [normalView, setNormalView] = useState(false);
  const [lightAzimuth, setLightAzimuth] = useState(42);
  const [lightElevation, setLightElevation] = useState(34);
  const [customColor, setCustomColor] = useState('#c49b63');
  const [customRoughness, setCustomRoughness] = useState(0.42);
  const [customMetalness, setCustomMetalness] = useState(0.25);

  const applyCameraPreset = (view: CameraView) => {
    const cam = activeCamRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const r = boundsRef.current.radius;
    const dist = r * 2.15;
    ctrl.target.set(0, 0, 0);

    // Note: backend GLB is Z-up (front of relief faces +Z!)
    const pos: Record<CameraView, [number, number, number]> = {
      front: [0, 0, dist],
      back: [0, 0, -dist],
      left: [-dist, 0, dist * 0.1],
      right: [dist, 0, dist * 0.1],
      top: [0, dist, dist * 0.12],
      iso: [dist * 0.65, -dist * 0.52, dist * 0.78],
    };
    cam.position.set(...pos[view]);
    cam.up.set(0, 1, 0);
    if (view === 'top') cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    ctrl.update();
  };

  // Initialize Three.js WebGL scene once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const w = Math.max(300, el.clientWidth);
    const h = Math.max(300, el.clientHeight);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#090b10');
    sceneRef.current = scene;

    const persp = new THREE.PerspectiveCamera(36, w / h, 0.5, 5000);
    persp.position.set(160, -120, 260);
    perspCamRef.current = persp;

    const aspect = w / h;
    const ortho = new THREE.OrthographicCamera(-150 * aspect, 150 * aspect, 150, -150, 0.5, 5000);
    ortho.position.copy(persp.position);
    orthoCamRef.current = ortho;
    activeCamRef.current = persp;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    el.innerHTML = '';
    el.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const controls = new OrbitControls(persp, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controlsRef.current = controls;

    // Dramatic museum raking studio lighting to reveal micro-relief pores, hair, and leaf veins
    const hemi = new THREE.HemisphereLight('#d8e2f5', '#2a221c', 0.58);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#fff2dc', 2.4);
    keyLight.position.set(220, 180, 180);
    scene.add(keyLight);
    keyLightRef.current = keyLight;

    const rimLight = new THREE.DirectionalLight('#8ab4f8', 0.85);
    rimLight.position.set(-220, -140, 160);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight('#f3d5a5', 0.45);
    fillLight.position.set(-140, 180, 90);
    scene.add(fillLight);

    // Subtle reference grid behind the slab
    const grid = new THREE.GridHelper(520, 26, '#2a3140', '#181c26');
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -18;
    scene.add(grid);

    const meshGroup = new THREE.Group();
    scene.add(meshGroup);
    meshGroupRef.current = meshGroup;

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      if (activeCamRef.current) {
        renderer.render(scene, activeCamRef.current);
      }
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!containerRef.current || !rendererRef.current) return;
      const nw = Math.max(200, containerRef.current.clientWidth);
      const nh = Math.max(200, containerRef.current.clientHeight);
      rendererRef.current.setSize(nw, nh);
      const asp = nw / nh;
      if (perspCamRef.current) {
        perspCamRef.current.aspect = asp;
        perspCamRef.current.updateProjectionMatrix();
      }
      if (orthoCamRef.current) {
        const half = boundsRef.current.radius * 1.25;
        orthoCamRef.current.left = -half * asp;
        orthoCamRef.current.right = half * asp;
        orthoCamRef.current.top = half;
        orthoCamRef.current.bottom = -half;
        orthoCamRef.current.updateProjectionMatrix();
      }
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
    };
  }, []);

  // Load real GLB mesh exported from backend whenever project/update changes
  useEffect(() => {
    const group = meshGroupRef.current;
    if (!group || !project.glb_url) return;

    setLoading(true);
    setLoadErr(null);

    const loader = new GLTFLoader();
    const url = `${project.glb_url}?t=${encodeURIComponent(project.updated_at)}`;
    loader.load(
      url,
      (gltf) => {
        // Dispose previous meshes
        while (group.children.length > 0) {
          const child = group.children[0] as THREE.Mesh;
          if (child.geometry) child.geometry.dispose();
          group.remove(child);
        }

        const root = gltf.scene;
        const previewMat = createPreviewMaterial(material, {
          customColor,
          customRoughness,
          customMetalness,
          wireframe,
          normalView,
        });

        root.traverse((obj: any) => {
          if (obj.isMesh) {
            obj.geometry.computeVertexNormals();
            // Generate clean planar UVs from XY bounds so wood grain & marble veins map seamlessly
            const pos = obj.geometry.attributes.position;
            obj.geometry.computeBoundingBox();
            const bb = obj.geometry.boundingBox!;
            const dx = Math.max(1e-3, bb.max.x - bb.min.x);
            const dy = Math.max(1e-3, bb.max.y - bb.min.y);
            const uvs = new Float32Array(pos.count * 2);
            for (let i = 0; i < pos.count; i++) {
              uvs[i * 2] = (pos.getX(i) - bb.min.x) / dx;
              uvs[i * 2 + 1] = (pos.getY(i) - bb.min.y) / dy;
            }
            obj.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
            obj.material = previewMat;
          }
        });

        // Center slab neatly at origin
        const box = new THREE.Box3().setFromObject(root);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        root.position.sub(center);
        group.add(root);

        const radius = Math.max(30, size.length() * 0.52);
        boundsRef.current = { size, radius };
        if (orthoCamRef.current && containerRef.current) {
          const asp = containerRef.current.clientWidth / Math.max(1, containerRef.current.clientHeight);
          const half = radius * 1.25;
          orthoCamRef.current.left = -half * asp;
          orthoCamRef.current.right = half * asp;
          orthoCamRef.current.top = half;
          orthoCamRef.current.bottom = -half;
          orthoCamRef.current.updateProjectionMatrix();
        }
        applyCameraPreset('iso');
        setLoading(false);
      },
      undefined,
      (err) => {
        console.error('GLB load failed:', err);
        setLoadErr('Failed to load 3D mesh GLB from backend.');
        setLoading(false);
      }
    );
  }, [project.id, project.glb_url, project.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps

  // Update preview material live without reloading mesh or modifying STL!
  useEffect(() => {
    const group = meshGroupRef.current;
    if (!group) return;
    const mat = createPreviewMaterial(material, {
      customColor,
      customRoughness,
      customMetalness,
      wireframe,
      normalView,
    });
    group.traverse((obj: any) => {
      if (obj.isMesh) {
        obj.material = mat;
      }
    });
  }, [material, wireframe, normalView, customColor, customRoughness, customMetalness]);

  // Switch Perspective <-> Orthographic camera
  useEffect(() => {
    const ctrl = controlsRef.current;
    const persp = perspCamRef.current;
    const ortho = orthoCamRef.current;
    if (!ctrl || !persp || !ortho) return;

    const prevPos = (activeCamRef.current || persp).position.clone();
    const target = projection === 'perspective' ? persp : ortho;
    target.position.copy(prevPos);
    target.lookAt(ctrl.target);
    activeCamRef.current = target;
    ctrl.object = target;
    ctrl.update();
  }, [projection]);

  // Dynamic raking directional studio light
  useEffect(() => {
    const l = keyLightRef.current;
    if (!l) return;
    const az = THREE.MathUtils.degToRad(lightAzimuth);
    const el = THREE.MathUtils.degToRad(lightElevation);
    const dist = 420;
    l.position.set(
      dist * Math.cos(el) * Math.sin(az),
      dist * Math.cos(el) * Math.cos(az),
      Math.max(40, dist * Math.sin(el))
    );
  }, [lightAzimuth, lightElevation]);

  const metrics = project.report?.metrics || project.manifest?.mesh_meta || {};

  return (
    <div className="flex flex-col gap-2.5">
      {/* Top Camera & View Mode Toolbar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <Camera className="mr-1 h-3.5 w-3.5 text-bronze-300" />
          {(
            [
              { id: 'front', label: 'Front' },
              { id: 'back', label: 'Back' },
              { id: 'left', label: 'Left' },
              { id: 'right', label: 'Right' },
              { id: 'top', label: 'Top' },
              { id: 'iso', label: '3D Iso' },
            ] as { id: CameraView; label: string }[]
          ).map((v) => (
            <button
              key={v.id}
              onClick={() => applyCameraPreset(v.id)}
              className="rounded-md bg-obsidian-950/70 px-2 py-1 text-[11px] font-medium text-slate-300 ring-1 ring-white/[0.06] transition hover:text-bronze-200 hover:ring-bronze-400/40"
            >
              {v.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setProjection((p) => (p === 'perspective' ? 'orthographic' : 'perspective'))}
            className="flex items-center gap-1 rounded-md border border-white/[0.08] bg-obsidian-950/70 px-2 py-1 text-[11px] text-slate-200 hover:border-bronze-400/40"
          >
            <Maximize2 className="h-3 w-3 text-bronze-300" />
            {projection === 'perspective' ? 'Perspective' : 'Orthographic'}
          </button>
          <button
            onClick={() => setWireframe((v) => !v)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              wireframe
                ? 'border-bronze-300/60 bg-bronze-500/20 text-bronze-100'
                : 'border-white/[0.08] bg-obsidian-950/70 text-slate-300'
            }`}
          >
            <Grid className="h-3 w-3" /> Wire
          </button>
          <button
            onClick={() => setNormalView((v) => !v)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              normalView
                ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                : 'border-white/[0.08] bg-obsidian-950/70 text-slate-300'
            }`}
          >
            <Scan className="h-3 w-3" /> Normals
          </button>
        </div>
      </div>

      {/* Main 3D WebGL Canvas */}
      <div className="relative h-[500px] w-full overflow-hidden rounded-xl border border-white/[0.08] bg-obsidian-950 shadow-2xl xl:h-[580px]">
        <div ref={containerRef} className="h-full w-full" />

        {loading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-obsidian-950/80 backdrop-blur-sm">
            <Loader2 className="h-6 w-6 animate-spin text-bronze-300" />
            <span className="text-xs text-slate-300">Loading high-resolution 3D relief geometry...</span>
          </div>
        )}

        {loadErr && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-obsidian-950/90 text-rose-300">
            <AlertCircle className="h-6 w-6" />
            <span className="text-xs">{loadErr}</span>
          </div>
        )}

        {/* HUD Badges */}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
          <span
            className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider backdrop-blur ${
              project.engine === 'face'
                ? 'bg-bronze-500/30 text-bronze-100 ring-1 ring-bronze-300/40'
                : 'bg-sky-500/25 text-sky-100 ring-1 ring-sky-300/40'
            }`}
          >
            {project.engine === 'face' ? 'Engine A · Face Relief' : 'Engine B · Complete Photo'}
          </span>
          {metrics.boundary_edges === 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 ring-1 ring-emerald-400/35 backdrop-blur">
              <CheckCircle2 className="h-3 w-3" /> Watertight Manifold
            </span>
          )}
        </div>

        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[10px]">
          <div className="rounded-md bg-obsidian-950/80 px-2.5 py-1 font-mono text-slate-300 backdrop-blur">
            {metrics.width_mm ?? '—'} × {metrics.height_mm ?? '—'} × {metrics.total_thickness_mm ?? '—'} mm ·{' '}
            {metrics.face_count ? `${Number(metrics.face_count).toLocaleString()} tris` : '—'}
          </div>
          <div className="rounded-md bg-obsidian-950/80 px-2.5 py-1 text-slate-400 backdrop-blur">
            Drag to rotate 360° · Scroll to zoom · Right-drag to pan
          </div>
        </div>
      </div>

      {/* Bottom Bar: Material Preview (Zero STL impact!) + Raking Light Inspector */}
      <div className="glass-panel grid grid-cols-1 gap-3 rounded-xl p-3 xl:grid-cols-12">
        <div className="xl:col-span-8">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-200">
              Material Preview
            </span>
            <span className="text-[10px] text-slate-500">
              Visual preview only — never alters STL geometry
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {MATERIAL_LIST.map((m) => {
              const active = material === m.key;
              return (
                <button
                  key={m.key}
                  onClick={() => onChangeMaterial(m.key)}
                  className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                    active
                      ? 'border-bronze-300/70 bg-bronze-500/20 text-bronze-100'
                      : 'border-white/[0.07] bg-obsidian-950/60 text-slate-300 hover:border-white/20'
                  }`}
                >
                  <span
                    className="h-3 w-3 rounded-full ring-1 ring-white/25"
                    style={{ background: m.color }}
                  />
                  {m.label}
                </button>
              );
            })}
          </div>
          {material === 'custom' && (
            <div className="mt-2.5 flex flex-wrap items-center gap-4 border-t border-white/[0.06] pt-2 text-[11px] text-slate-300">
              <label className="flex items-center gap-2">
                Color
                <input
                  type="color"
                  value={customColor}
                  onChange={(e) => setCustomColor(e.target.value)}
                  className="h-6 w-8 cursor-pointer rounded border border-white/20 bg-transparent"
                />
              </label>
              <label className="flex items-center gap-2">
                Roughness
                <input
                  type="range"
                  min={0.05}
                  max={1}
                  step={0.02}
                  value={customRoughness}
                  onChange={(e) => setCustomRoughness(parseFloat(e.target.value))}
                  className="kiran-slider w-24"
                />
              </label>
              <label className="flex items-center gap-2">
                Metalness
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={customMetalness}
                  onChange={(e) => setCustomMetalness(parseFloat(e.target.value))}
                  className="kiran-slider w-24"
                />
              </label>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-center gap-2 border-t border-white/[0.06] pt-2 xl:col-span-4 xl:border-l xl:border-t-0 xl:pl-3 xl:pt-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Sun className="h-3.5 w-3.5 text-bronze-300" />
            Raking Inspection Light
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="mb-1 flex justify-between text-[10px] text-slate-400">
                <span>Angle</span>
                <span className="font-mono">{lightAzimuth}°</span>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                value={lightAzimuth}
                onChange={(e) => setLightAzimuth(parseInt(e.target.value, 10))}
                className="kiran-slider"
              />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[10px] text-slate-400">
                <span>Elevation</span>
                <span className="font-mono">{lightElevation}°</span>
              </div>
              <input
                type="range"
                min={8}
                max={85}
                value={lightElevation}
                onChange={(e) => setLightElevation(parseInt(e.target.value, 10))}
                className="kiran-slider"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

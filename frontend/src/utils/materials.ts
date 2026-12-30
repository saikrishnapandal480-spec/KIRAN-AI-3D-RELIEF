import * as THREE from 'three';
import type { MaterialKey, MaterialPreset } from '../types';

export const MATERIAL_LIST: MaterialPreset[] = [
  { key: 'teak', label: 'Teak Wood', density_g_cm3: 0.66, color: '#8f5b2d', secondaryColor: '#563315', roughness: 0.56, metalness: 0.04, recommended_stepover: 0.12, pattern: 'wood' },
  { key: 'rosewood', label: 'Rosewood', density_g_cm3: 0.85, color: '#5c241b', secondaryColor: '#2d0f0b', roughness: 0.42, metalness: 0.06, recommended_stepover: 0.10, pattern: 'wood' },
  { key: 'mdf', label: 'MDF', density_g_cm3: 0.72, color: '#b79c76', secondaryColor: '#a28661', roughness: 0.90, metalness: 0.02, recommended_stepover: 0.15, pattern: 'mdf' },
  { key: 'natural_wood', label: 'Natural Wood', density_g_cm3: 0.58, color: '#cfa974', secondaryColor: '#a67f4d', roughness: 0.68, metalness: 0.03, recommended_stepover: 0.14, pattern: 'wood' },
  { key: 'marble', label: 'Marble', density_g_cm3: 2.71, color: '#e9e7e2', secondaryColor: '#a9acb2', roughness: 0.22, metalness: 0.04, recommended_stepover: 0.08, pattern: 'marble' },
  { key: 'stone', label: 'Stone', density_g_cm3: 2.50, color: '#8a8d89', secondaryColor: '#5e615d', roughness: 0.88, metalness: 0.03, recommended_stepover: 0.12, pattern: 'stone' },
  { key: 'brass', label: 'Brass', density_g_cm3: 8.50, color: '#cfa447', secondaryColor: '#9c7322', roughness: 0.25, metalness: 0.94, recommended_stepover: 0.06, pattern: 'metal' },
  { key: 'bronze', label: 'Bronze', density_g_cm3: 8.80, color: '#9c6a3b', secondaryColor: '#5d3918', roughness: 0.29, metalness: 0.90, recommended_stepover: 0.06, pattern: 'metal' },
  { key: 'silver', label: 'Silver', density_g_cm3: 10.49, color: '#dfe3e8', secondaryColor: '#b0b8c2', roughness: 0.18, metalness: 0.97, recommended_stepover: 0.05, pattern: 'metal' },
  { key: 'custom', label: 'Custom', density_g_cm3: 1.20, color: '#c49b63', secondaryColor: '#7a5c34', roughness: 0.42, metalness: 0.25, recommended_stepover: 0.10, pattern: 'custom' },
];

export const MATERIAL_MAP: Record<MaterialKey, MaterialPreset> = Object.fromEntries(
  MATERIAL_LIST.map((m) => [m.key, m])
) as Record<MaterialKey, MaterialPreset>;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const v = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function hash2d(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2d(ix, iy);
  const b = hash2d(ix + 1, iy);
  const c = hash2d(ix, iy + 1);
  const d = hash2d(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, octaves = 4): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    val += smoothNoise(x * freq, y * freq) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return val;
}

const textureCache = new Map<string, THREE.CanvasTexture>();

function buildProceduralTexture(preset: MaterialPreset, customColor?: string): THREE.CanvasTexture | null {
  if (preset.pattern === 'custom') return null;
  const cacheKey = `${preset.key}:${customColor || ''}`;
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const [r1, g1, b1] = hexToRgb(customColor || preset.color);
  const [r2, g2, b2] = hexToRgb(preset.secondaryColor);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;
      let t = 0.5;

      if (preset.pattern === 'wood') {
        const warp = fbm(nx * 4, ny * 2.5, 4) * 3.8;
        const grain = Math.sin((ny * 26 + warp) * Math.PI);
        const fine = fbm(nx * 24, ny * 6, 2) * 0.25;
        t = Math.min(1, Math.max(0, 0.5 + 0.34 * grain + fine - 0.1));
      } else if (preset.pattern === 'marble') {
        const vein = Math.abs(Math.sin((nx * 3.5 + ny * 2.2 + fbm(nx * 5, ny * 5, 4) * 3.2) * Math.PI));
        t = Math.pow(Math.min(1, vein), 0.35) * 0.85 + 0.12;
      } else if (preset.pattern === 'stone') {
        t = 0.25 + 0.65 * fbm(nx * 14, ny * 14, 4);
      } else if (preset.pattern === 'mdf') {
        t = 0.42 + 0.18 * hash2d(x * 0.7, y * 0.7) + 0.22 * fbm(nx * 18, ny * 18, 2);
      } else if (preset.pattern === 'metal') {
        const brush = smoothNoise(nx * 4, ny * 110) * 0.14;
        t = 0.72 + brush - 0.05;
      }

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(r2 + (r1 - r2) * t);
      img.data[idx + 1] = Math.round(g2 + (g1 - g2) * t);
      img.data[idx + 2] = Math.round(b2 + (b1 - b2) * t);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

export function createPreviewMaterial(
  key: MaterialKey,
  options?: {
    customColor?: string;
    customRoughness?: number;
    customMetalness?: number;
    wireframe?: boolean;
    normalView?: boolean;
  }
): THREE.Material {
  if (options?.normalView) {
    return new THREE.MeshNormalMaterial({ flatShading: false });
  }
  const preset = MATERIAL_MAP[key] || MATERIAL_MAP.teak;
  const color = key === 'custom' && options?.customColor ? options.customColor : preset.color;
  const roughness = key === 'custom' && options?.customRoughness !== undefined ? options.customRoughness : preset.roughness;
  const metalness = key === 'custom' && options?.customMetalness !== undefined ? options.customMetalness : preset.metalness;
  const tex = buildProceduralTexture(preset, key === 'custom' ? color : undefined);

  return new THREE.MeshStandardMaterial({
    color: tex ? new THREE.Color('#ffffff') : new THREE.Color(color),
    map: tex || undefined,
    roughness,
    metalness,
    wireframe: Boolean(options?.wireframe),
    side: THREE.FrontSide,
  });
}

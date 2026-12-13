import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as CANNON from 'cannon-es';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createNet } from './net.js';
import { TICK_HZ } from './wire.js';

/* ============================================================
   SUNSET DRIVE — open-world racer on real Big Sur terrain
   World data: USGS / AWS Terrain Tiles, USGS NAIP, OpenStreetMap, Poly Haven
   (see assets/CREDITS.md — run tools/build_world.py to rebuild)
   ============================================================ */

// ---------- helpers ----------
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
const wrapA = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
const $ = id => document.getElementById(id);
const fmt = n => Math.round(n).toLocaleString('en-US');
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtTime = t => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2); };
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const isTouch = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;

// ---------- save ----------
const SAVE_KEY = 'sunsetdrive_bigsur_v1';
const save = Object.assign({
  credits: 3000, owned: ['concept', 'kestrel'], car: 'concept', colors: {}, best: {},
  quality: isTouch ? 'low' : 'high', tilt: false, sound: true,
  name: 'Driver ' + Math.floor(100 + Math.random() * 900), driving: 'standard', gearbox: 'auto', abs: true, tcs: true,
}, JSON.parse(localStorage.getItem(SAVE_KEY) || '{}'));
if (!['standard', 'sim'].includes(save.driving)) save.driving = 'standard';
if (!['auto', 'manual'].includes(save.gearbox)) save.gearbox = 'auto';
const persist = () => localStorage.setItem(SAVE_KEY, JSON.stringify(save));
const HIGH = save.quality === 'high';

// ---------- cars ----------
// Every car is an unbranded glTF model: Concept GT (Khronos sample, CC BY 4.0) and four "Collect Cars"
// concepts by drcollect (github.com/drcollect/collect-cars, CC BY 4.0). See CREDITS.
// Real cars (Porsche 911, Ferrari 458, Dodge Challenger) are trademarked designs: PRIVATE USE ONLY, never publish
// them. Converted from Sketchfab/three.js downloads with tools/import_real_car.mjs into assets/cars/real/.
const CARS = {
  porsche911: { name: 'Porsche 911 Carrera 4S', cls: 'Sports Car', price: 0, top: 306, accel: 15.5, grip: 9.0, steer: 1.08, offroad: 0.4, drift: 0.5, awd: true, model: 'porsche911', color: '#c9ccd1' },
  challenger: { name: 'Dodge Challenger', cls: 'Muscle Car', price: 5000, top: 280, accel: 13.0, grip: 7.2, steer: 1.0, offroad: 0.45, drift: 0.9, model: 'challenger', color: '#e5530f' },
  ferrari458: { name: 'Ferrari 458 Italia', cls: 'Supercar', price: 15000, top: 325, accel: 16.5, grip: 9.3, steer: 1.06, offroad: 0.25, drift: 0.5, shape: 'hyper', model: 'ferrari458', color: '#b3121a' },
  concept: { name: 'Concept GT', cls: 'Grand Tourer', price: 0, top: 300, accel: 14.5, grip: 8.6, steer: 1.08, offroad: 0.45, drift: 0.6, model: 'concept', color: '#a3121c' },
  kestrel: { name: 'Kestrel Raid', cls: 'Rally-Raid', price: 0, top: 215, accel: 11.5, grip: 7.5, steer: 1.1, offroad: 1.0, drift: 0.55, shape: 'rally', model: 'rally', color: '#d9d4c7' },
  sakura: { name: 'Sakura 80s Wedge', cls: 'Drift Coupe', price: 6000, top: 255, accel: 11.5, grip: 6.4, steer: 1.18, offroad: 0.35, drift: 0.85, shape: 'coupe', model: 'wedge', color: '#f4f4f4' },
  bulldog: { name: 'Apex LM', cls: 'Endurance Racer', price: 12000, top: 320, accel: 14.5, grip: 9.2, steer: 1.0, offroad: 0.2, drift: 0.45, shape: 'hyper', model: 'endurance', color: '#1d6fd8' },
  vortex: { name: 'Vortex GT-X', cls: 'Hypercar', price: 30000, top: 372, accel: 17.5, grip: 9.5, steer: 1.05, offroad: 0.22, drift: 0.35, shape: 'hyper', model: 'hypercar', color: '#c1121f' },
};
save.owned = save.owned.map(k => k === 'nomad' ? 'kestrel' : k).filter((k, i, a) => CARS[k] && a.indexOf(k) === i);
if (!CARS[save.car] || !save.realCars) { save.car = 'porsche911'; save.realCars = 1; }
if (!save.owned.includes('porsche911')) save.owned.push('porsche911');
if (!save.owned.includes('concept')) save.owned.push('concept');
const PAINTS = ['#a3121c', '#e85d04', '#ffba08', '#4a7c2c', '#2ec4b6', '#1d6fd8', '#14213d', '#5a189a', '#f4f4f4', '#8d99ae', '#1a1a1a', '#b08d57'];

const SHAPES = {
  rally: { w: 1.84, wr: 0.36, wb: [1.32, -1.3], hl: 0.78, tl: 0.85,
    body: [[-2.0, 0.38], [2.0, 0.38], [2.12, 0.74], [1.1, 0.95], [-2.0, 1.02]],
    cabin: [[1.02, 0.95], [0.2, 1.48], [-1.75, 1.48], [-1.98, 1.02]], extras: ['roofwing', 'lightbar', 'mudflaps'] },
  coupe: { w: 1.86, wr: 0.34, wb: [1.35, -1.32], hl: 0.62, tl: 0.72,
    body: [[-2.15, 0.32], [2.15, 0.32], [2.26, 0.6], [1.2, 0.78], [-1.9, 0.86], [-2.2, 0.8]],
    cabin: [[1.1, 0.78], [0.2, 1.22], [-1.0, 1.22], [-1.72, 0.86]], extras: ['wing'] },
  muscle: { w: 1.98, wr: 0.38, wb: [1.45, -1.4], hl: 0.78, tl: 0.82,
    body: [[-2.4, 0.36], [2.4, 0.36], [2.46, 0.86], [1.0, 0.97], [-2.05, 0.97], [-2.42, 0.9]],
    cabin: [[0.9, 0.97], [0.05, 1.36], [-1.1, 1.36], [-1.75, 0.97]], extras: ['scoop', 'ducktail', 'stripes'] },
  truck: { w: 2.1, wr: 0.52, wb: [1.55, -1.55], hl: 1.15, tl: 1.2,
    body: [[-2.4, 0.62], [2.4, 0.62], [2.52, 1.18], [1.35, 1.34], [-2.4, 1.34]],
    cabin: [[1.22, 1.34], [0.62, 2.0], [-0.85, 2.0], [-0.92, 1.34]], extras: ['rollbar', 'lightbar', 'bullbar'] },
  hyper: { w: 2.02, wr: 0.36, wb: [1.45, -1.42], hl: 0.52, tl: 0.74,
    body: [[-2.25, 0.3], [2.2, 0.28], [2.36, 0.42], [1.6, 0.68], [-1.6, 0.84], [-2.3, 0.88]],
    cabin: [[1.42, 0.7], [0.25, 1.14], [-0.9, 1.14], [-1.72, 0.84]], extras: ['wing', 'intakes'] },
};

/* ============================================================
   RENDERER
   ============================================================ */
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: HIGH, powerPreference: 'high-performance' });
const DPR_MAX = Math.min(devicePixelRatio, HIGH ? 1.5 : 1.25), DPR_MIN = HIGH ? 0.65 : 0.55;
renderer.setPixelRatio(DPR_MAX);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = HIGH ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
// post-processing (high quality only): HDR render with MSAA, bloom on the sun, lights and exhaust flames, then tone mapping
let composer = null;
function setupComposer(scene, camera) {
  if (!HIGH) return;
  const rt = new THREE.WebGLRenderTarget(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio(), { type: THREE.HalfFloatType, samples: 2 });
  composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.45, 1.05));
  composer.addPass(new OutputPass());
  // filmic grade in display space: a touch more contrast and saturation, warm highlights, soft vignette
  composer.addPass(new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, 1.12);                                   // saturation
        c = (c - 0.5) * 1.06 + 0.5;                                  // contrast
        c *= mix(vec3(0.98, 0.99, 1.03), vec3(1.04, 1.01, 0.96), smoothstep(0.3, 0.9, l));   // cool shadows, warm highlights
        vec2 d = vUv - 0.5; c *= 1.0 - smoothstep(0.35, 0.85, length(d * vec2(1.3, 1.0))) * 0.32;   // vignette
        gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
      }`,
  }));
}

/* ============================================================
   LOAD REAL-WORLD DATA
   ============================================================ */
const LOAD = $('loading');
const texLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  .setDRACOLoader(new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/'));
const tex = (url, srgb = true, repeat = false) => texLoader.loadAsync(url).then(t => {
  if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = MAX_ANISO;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
});
let meta, hBuf, oBuf, orthoTex, outerTex, skyTex, envHdr, asphaltTex, asphaltNor, dirtTex, dirtNor, detailTex, conceptGltf;
const TX = {}, PROPS = {}, CAR_GLTF = {};
{
  const jobs = [
    fetch('assets/world/world.json').then(r => r.json()),
    fetch('assets/world/height.bin').then(r => r.arrayBuffer()),
    fetch('assets/world/outer.bin').then(r => r.arrayBuffer()),
    tex(HIGH ? 'assets/world/ortho.jpg' : 'assets/world/ortho_2k.jpg'),
    tex('assets/world/outer.jpg'),
    tex(HIGH ? 'assets/tex/sky_4k.jpg' : 'assets/tex/sky_2k.jpg'),
    new RGBELoader().loadAsync('assets/tex/sky_1k.hdr'),
    tex('assets/tex/asphalt_02_diff.jpg', true, true),
    tex('assets/tex/asphalt_02_nor_gl.jpg', false, true),
    tex('assets/tex/dirt_diff.jpg', true, true),
    tex('assets/tex/dirt_nor_gl.jpg', false, true),
    Promise.resolve(null),
    gltfLoader.loadAsync('assets/cars/concept.glb'),
  ];
  // CC0 Poly Haven ground textures (colour + normal) and props
  for (const n of ['sparse_grass', 'rock_face', 'rocky_gravel', 'coast_sand_01'])
    for (const k of ['diff', 'nor_gl']) jobs.push(tex(`assets/tex/${n}_${k}.jpg`, k === 'diff', true).then(t => (TX[n + '_' + k] = t)));
  // Collect Cars (CC BY 4.0), simplified with tools/pack_cars.mjs
  for (const n of ['rally', 'wedge', 'endurance', 'hypercar'])
    jobs.push(gltfLoader.loadAsync(`assets/cars/${n}.glb`).then(g => (CAR_GLTF[n] = g)));
  // real cars, private use only (tools/import_real_car.mjs)
  for (const n of ['porsche911', 'challenger', 'ferrari458'])
    jobs.push(gltfLoader.loadAsync(`assets/cars/real/${n}.glb`).then(g => (CAR_GLTF[n] = g)));
  // ez-tree (MIT): trees baked from its presets + its grass and rock models
  for (const n of ['pine', 'oak', 'bush', 'grass', 'rock1', 'rock2', 'rock3'])
    jobs.push(gltfLoader.loadAsync(`assets/eztree/${n}.glb`).then(g => (PROPS[n] = g)));
  let done = 0;
  try {
    [meta, hBuf, oBuf, orthoTex, outerTex, skyTex, envHdr, asphaltTex, asphaltNor, dirtTex, dirtNor, detailTex, conceptGltf] =
      await Promise.all(jobs.map(p => p.then(v => { LOAD.textContent = `Loading Big Sur… ${Math.round(++done / jobs.length * 100)}%`; return v; })));
  } catch (e) {
    LOAD.textContent = 'Could not load game data (' + e.message + '). Serve the folder over http — see README.';
    LOAD.style.color = '#ff9090'; throw e;
  }
  LOAD.textContent = 'Building the world…';
  await new Promise(r => setTimeout(r, 30));
}

/* ============================================================
   TERRAIN DATA
   ============================================================ */
const HALF = meta.half, WORLD = HALF * 2, SEG = meta.seg, CELL = WORLD / SEG, N1 = SEG + 1;
const WATER = 0, ROAD_LIFT = 0.12;
const H = new Float32Array(hBuf);
const deepen = h => h < 1 ? h - 14 * clamp((1 - h) / 3, 0, 1) : h;   // make the Pacific properly deep
for (let k = 0; k < H.length; k++) H[k] = deepen(H[k]);
const RD = new Float32Array(N1 * N1).fill(1e4), RT = new Float32Array(N1 * N1), RP = new Uint8Array(N1 * N1), RI = new Int32Array(N1 * N1).fill(-1);
const RD2 = new Float32Array(N1 * N1).fill(1e4), RT2 = new Float32Array(N1 * N1);   // second-nearest road, for smooth junctions
function sampleGrid(arr, x, z) {
  const gx = clamp((x + HALF) / CELL, 0, SEG - 1e-4), gz = clamp((z + HALF) / CELL, 0, SEG - 1e-4);
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, k = j * N1 + i;
  return lerp(lerp(arr[k], arr[k + 1], fx), lerp(arr[k + N1], arr[k + N1 + 1], fx), fz);
}
// Terrain height as the RENDERED triangle mesh interpolates it (not bilinear). On steep hillsides the
// bilinear value can sit up to half a metre under a rendered triangle, which buried the car's wheels in
// some places. Physics, camera and props now use the exact same surface you see.
const heightAt = (x, z) => {
  const gx = clamp((x + HALF) / CELL, 0, SEG - 1e-4), gz = clamp((z + HALF) / CELL, 0, SEG - 1e-4);
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, k = j * N1 + i;
  const h00 = H[k], h10 = H[k + 1], h01 = H[k + N1], h11 = H[k + N1 + 1];
  return fx + fz <= 1
    ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
    : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
};
const roadEdgeDist = (x, z) => sampleGrid(RD, x, z);          // <0 means on the road surface
const pavedAt = (x, z) => RP[Math.round(clamp((z + HALF) / CELL, 0, SEG)) * N1 + Math.round(clamp((x + HALF) / CELL, 0, SEG))] === 1;
function stamp(x, z, h, rw, paved, radius, id) {
  const ci = (x + HALF) / CELL, cj = (z + HALF) / CELL, rr = Math.ceil((radius + rw) / CELL);
  for (let j = Math.max(0, Math.floor(cj) - rr); j <= Math.min(SEG, Math.ceil(cj) + rr); j++)
    for (let i = Math.max(0, Math.floor(ci) - rr); i <= Math.min(SEG, Math.ceil(ci) + rr); i++) {
      const dx = -HALF + i * CELL - x, dz = -HALF + j * CELL - z, k = j * N1 + i;
      const d = Math.sqrt(dx * dx + dz * dz) - rw;
      if (d < RD[k]) {
        if (RI[k] !== id && RI[k] !== -1) { RD2[k] = RD[k]; RT2[k] = RT[k]; }
        RD[k] = d; RT[k] = h; RP[k] = paved ? 1 : 0; RI[k] = id;
      } else if (RI[k] !== id && d < RD2[k]) { RD2[k] = d; RT2[k] = h; }
    }
}

/* ============================================================
   ROADS (OpenStreetMap)
   ============================================================ */
const RW_BY = { motorway: 7, trunk: 6.5, primary: 6, secondary: 5.2, tertiary: 5, unclassified: 4.4, residential: 4, track: 3.3 };
const RANK = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5, residential: 6, track: 7 };
function chaikin(pts, br) {
  const P = [pts[0]], B = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const q = [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], r = [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75];
    if (i === 0) { B.push(br[0]); } else { B.push(br[i - 1] && br[i] ? 1 : 0); }
    P.push(q); B.push(br[i]); P.push(r);
  }
  B.push(br[br.length - 1]); P.push(pts[pts.length - 1]);
  return { pts: P, br: B };
}
function resample(pts, br, step) {
  const out = [], ob = [];
  let acc = 0;
  out.push(pts[0]); ob.push(br[0]);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t = step - acc;
    while (t <= L) { out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); ob.push(br[i]); t += step; }
    acc = L - (t - step);
  }
  const last = pts[pts.length - 1];
  if (Math.hypot(last[0] - out[out.length - 1][0], last[1] - out[out.length - 1][1]) > step * 0.3) { out.push(last); ob.push(br[br.length - 1]); }
  return { pts: out, br: ob };
}
const routes = [], bridges = [];
function buildRoute(road) {
  let pts = road.pts.map(p => [p[0], p[1]]), br = road.br.slice();
  if (pts[0][1] > pts[pts.length - 1][1]) { pts.reverse(); br.reverse(); }   // all roads run north -> south
  for (let k = 0; k < 2; k++) ({ pts, br } = chaikin(pts, br));
  ({ pts, br } = resample(pts, br, 2));
  const m = pts.length, rw = road.rw || RW_BY[road.hw] || 4;
  // heights: terrain along the road, bridges interpolated, junctions pinned to existing roads
  let hs = pts.map((p, i) => br[i] ? NaN : Math.max(heightAt(p[0], p[1]), 1.5));
  const pin = pts.map(p => { const d = sampleGrid(RD, p[0], p[1]); return d < 0.5 ? sampleGrid(RT, p[0], p[1]) : NaN; });
  for (let i = 0; i < m; i++) if (Number.isNaN(hs[i])) {
    let a = i; while (a > 0 && Number.isNaN(hs[a])) a--; let b = i; while (b < m - 1 && Number.isNaN(hs[b])) b++;
    const ha = Number.isNaN(hs[a]) ? hs[b] : hs[a], hb = Number.isNaN(hs[b]) ? ha : hs[b];
    for (let k = a + 1; k < b; k++) hs[k] = lerp(ha, hb, (k - a) / (b - a)); i = b;
  }
  hs = hs.map((h, i) => Number.isNaN(pin[i]) ? h : pin[i]);
  for (let pass = 0; pass < 6; pass++) {
    const nh = new Array(m);
    for (let i = 0; i < m; i++) {
      if (!Number.isNaN(pin[i])) { nh[i] = pin[i]; continue; }
      let s = 0, c = 0; for (let k = -12; k <= 12; k++) { const j = i + k; if (j < 0 || j >= m) continue; s += hs[j]; c++; }
      nh[i] = s / c;
    }
    hs = nh;
  }
  const P = pts.map((p, i) => new THREE.Vector3(p[0], hs[i], p[1]));
  const tan = P.map((p, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(m - 1, i + 1)]; return new THREE.Vector2(b.x - a.x, b.z - a.z).normalize(); });
  const latA = road.paved ? 11 : 8;
  const safe = P.map((p, i) => { const ang = Math.acos(clamp(tan[Math.max(0, i - 6)].dot(tan[Math.min(m - 1, i + 6)]), -1, 1)); return clamp(Math.sqrt(latA * 24 / Math.max(ang, 1e-3)), 14, 105); });
  const sp = 2, len = (m - 1) * sp;
  const r = { name: road.name, hw: road.hw, paved: road.paved, rw, pts: P, tan, safe, br, len, sp, m, closed: false };
  r.at = (s) => {
    const u = clamp(s / sp, 0, m - 1.0001), i = Math.floor(u), f = u - i, a = P[i], b = P[i + 1];
    return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f), tx: lerp(tan[i].x, tan[i + 1].x, f), tz: lerp(tan[i].y, tan[i + 1].y, f), i, rw };
  };
  // stamp terrain (not under bridges)
  const rid = routes.length;
  for (let i = 0; i < m; i++) if (!br[i]) stamp(P[i].x, P[i].z, P[i].y, rw, road.paved, 1.5 * CELL + 30, rid);
  // bridge spans
  for (let i = 0; i < m; i++) if (br[i]) {
    let j = i; while (j < m - 1 && br[j + 1]) j++;
    const a = Math.max(0, i - 1), b = Math.min(m - 1, j + 1), bp = P.slice(a, b + 1);
    let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9; for (const p of bp) { minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x); minz = Math.min(minz, p.z); maxz = Math.max(maxz, p.z); }
    bridges.push({ pts: bp, tan: tan.slice(a, b + 1), rw, minx: minx - rw - 4, maxx: maxx + rw + 4, minz: minz - rw - 4, maxz: maxz + rw + 4, name: road.name });
    i = j;
  }
  routes.push(r); return r;
}
const roadsSorted = meta.roads.slice().sort((a, b) => (RANK[a.hw] - RANK[b.hw]) || (b.len - a.len));
const mainRoad = buildRoute(roadsSorted[0]);

// festival hub: flatten a plaza and connect it to the highway
const HUB = new THREE.Vector3(meta.hub[0], 0, meta.hub[1]);
HUB.y = Math.max(heightAt(HUB.x, HUB.z), 4);
const HUB_R = 38;
stamp(HUB.x, HUB.z, HUB.y, HUB_R, true, 1.5 * CELL + 30, 9999);
{
  let best = 0, bd = 1e12;
  mainRoad.pts.forEach((p, i) => { if (mainRoad.br[i]) return; const d = (p.x - HUB.x) ** 2 + (p.z - HUB.z) ** 2; if (d < bd) { bd = d; best = i; } });
  const e = mainRoad.pts[best];
  buildRoute({ name: 'Festival Access', hw: 'tertiary', paved: true, rw: 5, pts: [[HUB.x, HUB.z], [e.x, e.z]], br: [0] });
}
for (const road of roadsSorted.slice(1)) buildRoute(road);
const accessRoad = routes[1];

// ---- remove the ground that could swallow the car ----
// The terrain grid is 10 m, so one awkward cell becomes a wall or a knife-edge crest that the car body
// (which sits much lower than the physics box) clipped into. Instead of trusting the renderer, erode the
// few cells that are steeper than ~35°: a vertex is never allowed to rise more than MAXS per cell above
// any of its eight neighbours, so the cliff gets pushed down into a drivable bank. Only lowering happens,
// sea-level vertices are skipped (the coastline keeps its drama) and the road blend below re-pins the
// tarmac, so no road is ever left floating.
{
  const MAXS = 0.72, lim = MAXS * CELL, dlim = lim * Math.SQRT2;   // MAXS = rise/run (~35°)
  const NB = [-1, 1, -N1, N1, -N1 - 1, -N1 + 1, N1 - 1, N1 + 1], NL = [lim, lim, lim, lim, dlim, dlim, dlim, dlim];
  for (let pass = 0; pass < 8; pass++) {
    let moved = 0;
    for (let s = 0; s < 2; s++) {                       // forward then backward: keeps the sweep unbiased
      const fwd = s === 0;
      for (let jj = 1; jj < SEG; jj++) {
        const j = fwd ? jj : SEG - jj, row = j * N1;
        for (let ii = 1; ii < SEG; ii++) {
          const k = row + (fwd ? ii : SEG - ii), h = H[k];
          if (h < 1) continue;                          // sea floor and shoreline are left alone
          let hi = Infinity;
          for (let o = 0; o < 8; o++) {
            const v = H[k + NB[o]];
            if (v > 0.5) { const L = v + NL[o]; if (L < hi) hi = L; }   // ignore the sea as a neighbour
          }
          if (h > hi) { H[k] = hi; moved++; }
        }
      }
    }
    if (!moved) break;
  }
}
for (let k = 0; k < H.length; k++) {
  const w = 1 - smooth(1.5 * CELL, 1.5 * CELL + 28, RD[k]);
  if (w <= 0) continue;
  let target = RT[k];
  if (RD2[k] < 1e3) target = lerp((RT[k] + RT2[k]) / 2, RT[k], smooth(0, 14, RD2[k] - RD[k]));   // blend where two roads meet
  H[k] = lerp(H[k], target, w);
}
// cut the hillside below bridge decks (abutments) so terrain never pokes through a deck
for (const b of bridges) for (const p of b.pts) {
  const ci = Math.round((p.x + HALF) / CELL), cj = Math.round((p.z + HALF) / CELL), rr = Math.ceil((b.rw + 4) / CELL);
  for (let j = Math.max(0, cj - rr); j <= Math.min(SEG, cj + rr); j++) for (let i = Math.max(0, ci - rr); i <= Math.min(SEG, ci + rr); i++) {
    const dx = -HALF + i * CELL - p.x, dz = -HALF + j * CELL - p.z; if (dx * dx + dz * dz > (b.rw + 4) ** 2) continue;
    const k = j * N1 + i; H[k] = Math.min(H[k], p.y - 0.6);
  }
}
function bridgeAt(x, z) {
  for (const b of bridges) {
    if (x < b.minx || x > b.maxx || z < b.minz || z > b.maxz) continue;
    let bi = -1, bd = 1e12;
    for (let i = 0; i < b.pts.length; i++) { const p = b.pts[i], d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; bi = i; } }
    const d = Math.sqrt(bd);
    if (d < b.rw + 3) {
      // interpolate the deck height along the span (projection onto the neighbouring segment)
      const p = b.pts[bi], t = b.tan[bi], along = (x - p.x) * t.x + (z - p.z) * t.y, nb = b.pts[clamp(bi + Math.sign(along), 0, b.pts.length - 1)];
      const seg = Math.hypot(nb.x - p.x, nb.z - p.z) || 1, y = lerp(p.y, nb.y, clamp(Math.abs(along) / seg, 0, 1));
      return { b, i: bi, d, y: y + ROAD_LIFT, end: bi === 0 || bi === b.pts.length - 1 };
    }
  }
  return null;
}
// ground height under a point; y (current height) decides whether we are on or under a bridge deck
// The road you see is drawn from each route's own 2 m-spaced, smoothed heights, but the terrain grid is 10 m: on
// curves, slopes and junctions the two disagree and cars sank into the tarmac. Wheels therefore ride on the exact
// road surface: a spatial hash of every road segment, at the same height (and per-road lift) as the road mesh.
const roadLift = ri => ROAD_LIFT - 0.02 + (ri % 4) * 0.008;   // must match the road mesh below
const RB = 12, roadHash = new Map(), rbKey = (i, j) => (i + 4096) * 8192 + (j + 4096);
routes.forEach((r, ri) => {
  for (let i = 0; i < r.m - 1; i++) {
    if (r.br[i] && r.br[i + 1]) continue;   // bridge decks are handled by bridgeAt (the end segments stay here)
    const a = r.pts[i], b = r.pts[i + 1], pad = r.rw + 1;
    const seg = { ri, ax: a.x, az: a.z, ay: a.y, bx: b.x, bz: b.z, by: b.y, rw: r.rw, lift: roadLift(ri) };
    for (let bi = Math.floor((Math.min(a.x, b.x) - pad) / RB); bi <= Math.floor((Math.max(a.x, b.x) + pad) / RB); bi++)
      for (let bj = Math.floor((Math.min(a.z, b.z) - pad) / RB); bj <= Math.floor((Math.max(a.z, b.z) + pad) / RB); bj++) {
        const k = rbKey(bi, bj); let l = roadHash.get(k); if (!l) roadHash.set(k, l = []); l.push(seg);
      }
  }
});
// road surface at x,z. Within one road the NEAREST segment gives the height (on a slope, segments a few metres
// along are also "within the width" and would lift the car); where different roads overlap, the highest is the one
// you see. Returns { y, e } with e = metres past the edge (0 on the road), or null if > 0.6 m from any road.
const _rsBest = new Map();
function roadSurface(x, z, yRef = Infinity) {
  const l = roadHash.get(rbKey(Math.floor(x / RB), Math.floor(z / RB))); if (!l) return null;
  _rsBest.clear();
  for (const s of l) {
    const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz || 1;
    const t = clamp(((x - s.ax) * dx + (z - s.az) * dz) / L2, 0, 1), px = s.ax + dx * t - x, pz = s.az + dz * t - z;
    const d = px * px + pz * pz, cur = _rsBest.get(s.ri);
    if (!cur || d < cur.d) _rsBest.set(s.ri, { d, y: s.ay + (s.by - s.ay) * t + s.lift, rw: s.rw });
  }
  // where roads cross at different levels, take the highest surface that isn't above the car (yRef)
  let onY = -Infinity, lowY = Infinity, nearE = 0.6, nearY = 0;
  for (const v of _rsBest.values()) {
    const e = Math.sqrt(v.d) - v.rw;
    if (e <= 0) { if (v.y <= yRef + 0.6 && v.y > onY) onY = v.y; lowY = Math.min(lowY, v.y); } else if (e < nearE) { nearE = e; nearY = v.y; }
  }
  if (onY > -Infinity) return { y: onY, e: 0 };
  if (lowY < Infinity) return { y: lowY, e: 0 };
  return nearE < 0.6 ? { y: nearY, e: nearE } : null;
}
function groundAt(x, z, y = Infinity) {
  const rs = roadSurface(x, z, y);
  if (bridges.length) {
    // the bridge deck, except at its two ends: there bridgeAt reports the end height for points metres beyond the
    // span (a 1.6 m drop at Bixby Creek), so the road surface takes over
    const bd = bridgeAt(x, z);
    if (bd && bd.d < bd.b.rw + 0.4 && y > bd.y - 3 && !(bd.end && rs && rs.e <= 0)) return bd.y;
  }
  const t = heightAt(x, z) + ROAD_LIFT * (1 - smooth(0, 1.5, roadEdgeDist(x, z)));
  if (!rs) return t;
  if (rs.e <= 0) return rs.y;                       // on the tarmac / gravel: exactly the drawn surface
  return lerp(rs.y, t, smooth(0, 0.6, rs.e));        // 0.6 m shoulder blends into the terrain
}

/* ============================================================
   SCENE, SKY & LIGHT
   ============================================================ */
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.3, 30000);
camera.layers.enable(1);   // layer 1 = grass and close-up foliage: drawn by the main view and shadows, skipped by reflections
skyTex.mapping = THREE.EquirectangularReflectionMapping;
scene.background = skyTex;
envHdr.mapping = THREE.EquirectangularReflectionMapping;
{ const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromEquirectangular(envHdr).texture; pm.dispose(); }
scene.environmentIntensity = 0.75;
// fog tinted like the photographed horizon
const FOG_COL = new THREE.Color(0xbfcad6);
{
  const c = document.createElement('canvas'); c.width = 256; c.height = 128; const g = c.getContext('2d');
  g.drawImage(skyTex.image, 0, 0, 256, 128); const d = g.getImageData(0, 60, 256, 4).data;
  let r = 0, gg = 0, b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4; FOG_COL.setRGB(r / n / 255, gg / n / 255, b / n / 255, THREE.SRGBColorSpace);
}
scene.fog = new THREE.Fog(FOG_COL, 500, HIGH ? 9000 : 6000);
setupComposer(scene, camera);
const sunDir = new THREE.Vector3(...meta.sun).normalize();   // direction the shadow light comes from (sun or moon)
const hemi = new THREE.HemisphereLight(0xdfeaff, 0x6b6040, 0.25); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dc, 2.8);
sun.castShadow = true;
sun.shadow.mapSize.set(HIGH ? 2048 : 1024, HIGH ? 2048 : 1024);
const SH = HIGH ? 42 : 60, sc = sun.shadow.camera; sc.left = -SH; sc.right = SH; sc.top = SH; sc.bottom = -SH; sc.near = 10; sc.far = 500;
sun.shadow.radius = 3;
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
sun.shadow.camera.layers.enable(1);
scene.add(sun, sun.target);

/* ---------- time of day: morning → noon → evening → night ----------
   The photographed Poly Haven sky is kept for daytime clouds; a sky-dome shader removes its baked sun,
   draws the real sun/moon for the current hour, tints sunrise/sunset and fades to a starry night. */
const DAY_SECONDS = 16 * 60;    // one full in-game day = 16 real minutes
const TIME_PRESETS = { auto: null, morning: 7.2, noon: 12.5, evening: 18.8, night: 22.5 };
if (!(save.timeMode in TIME_PRESETS)) save.timeMode = 'auto';
let gameHour = save.timeMode === 'auto' ? 7.5 : TIME_PRESETS[save.timeMode];
const hdrSun = new THREE.Vector3(...meta.sun).normalize();
const skyU = {
  tSky: { value: skyTex }, uSun: { value: new THREE.Vector3() }, uMoon: { value: new THREE.Vector3() }, uHdrSun: { value: hdrSun },
  uDay: { value: 1 }, uDusk: { value: 0 }, uTime: { value: 0 },
};
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(24000, 48, 24), new THREE.ShaderMaterial({
  uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
  fragmentShader: `
    uniform sampler2D tSky; uniform vec3 uSun, uMoon, uHdrSun; uniform float uDay, uDusk, uTime; varying vec3 vDir;
    float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    void main() {
      vec3 d = normalize(vDir);
      vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
      vec3 c = texture2D(tSky, uv).rgb;
      // remove the sun baked into the photo (we draw our own)
      float hs = smoothstep(0.985, 0.9995, dot(d, uHdrSun));
      c = mix(c, vec3(0.42, 0.55, 0.78) * 0.85, hs);
      float lum = dot(c, vec3(0.299, 0.587, 0.114));
      float cloud = clamp(1.0 - (c.b - c.r) * 3.5, 0.0, 1.0) * smoothstep(0.25, 0.7, lum);
      float h = clamp(d.y, 0.0, 1.0);
      vec3 sunFlat = normalize(vec3(uSun.x, 0.0, uSun.z) + 1e-4);
      float toSun = max(dot(normalize(vec3(d.x, 0.0, d.z) + 1e-4), sunFlat), 0.0);
      // sunrise / sunset
      vec3 duskSky = mix(vec3(1.0, 0.42, 0.16), vec3(0.24, 0.22, 0.42), pow(h, 0.45));
      duskSky = mix(duskSky, vec3(1.0, 0.62, 0.3), pow(toSun, 6.0) * (1.0 - h));
      vec3 duskCloud = lum * mix(vec3(0.85, 0.45, 0.45), vec3(1.25, 0.62, 0.3), toSun);
      vec3 dusk = mix(duskSky * 0.8, duskCloud, cloud);
      // night: deep blue gradient, moonlit clouds, stars
      vec3 night = mix(vec3(0.025, 0.04, 0.08), vec3(0.004, 0.008, 0.02), pow(h, 0.5));
      vec3 sp = d * 420.0; float st = hash(floor(sp));
      float star = step(0.9965, st) * smoothstep(0.5, 0.1, length(fract(sp) - 0.5)) * (0.6 + 0.4 * sin(uTime * 2.0 + st * 400.0));
      night += vec3(0.9, 0.92, 1.0) * star * smoothstep(0.02, 0.2, d.y) * (1.0 - cloud);
      night = mix(night, vec3(0.05, 0.06, 0.085) * (0.4 + lum), cloud * 0.85);
      vec3 col = mix(night, mix(c, dusk, uDusk), uDay);
      // sun and moon discs with glow
      float sd = dot(d, uSun);
      col += vec3(1.0, 0.85, 0.6) * (smoothstep(0.99975, 0.9999, sd) * 18.0 + pow(max(sd, 0.0), 300.0) * 1.2 + pow(max(sd, 0.0), 12.0) * 0.25 * uDusk) * step(-0.02, uSun.y);
      float md = dot(d, uMoon);
      col += vec3(0.85, 0.9, 1.0) * (smoothstep(0.99965, 0.9998, md) * 2.5 + pow(max(md, 0.0), 80.0) * 0.08) * (1.0 - uDay);
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}));
skyDome.frustumCulled = false; skyDome.renderOrder = -1; scene.add(skyDome);
scene.background = null;
const FOG_DAY = FOG_COL.clone(), FOG_DUSK = new THREE.Color(0xc98a6a), FOG_NIGHT = new THREE.Color(0x0a1220);
const SUN_WARM = new THREE.Color(0xff8a40), SUN_WHITE = new THREE.Color(0xfff1dc), MOON_COL = new THREE.Color(0x9db4ff);
const HEMI_SKY = new THREE.Color(0xdfeaff), HEMI_GND = new THREE.Color(0x6b6040), HEMI_SKY_N = new THREE.Color(0x30406e), HEMI_GND_N = new THREE.Color(0x0e0e14);
const _sun = new THREE.Vector3(), _moon = new THREE.Vector3();
let nightF = 0;
function sunAt(hour, out) {
  // solar position for the world's latitude (declination of early summer)
  const lat = THREE.MathUtils.degToRad(meta.lat || 36), dec = THREE.MathUtils.degToRad(15), ha = (hour - 12) / 12 * Math.PI;
  const el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha));
  let az = Math.acos(clamp((Math.sin(dec) - Math.sin(el) * Math.sin(lat)) / (Math.cos(el) * Math.cos(lat)), -1, 1));
  if (ha > 0) az = 2 * Math.PI - az;               // azimuth from north, clockwise
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));   // x = east, -z = north
}
function updateTimeOfDay(dt) {
  if (save.timeMode === 'auto') gameHour = (gameHour + dt * 24 / DAY_SECONDS) % 24;
  else gameHour = damp(gameHour, TIME_PRESETS[save.timeMode], 3, dt);
  sunAt(gameHour, _sun); sunAt((gameHour + 12.4) % 24, _moon); _moon.y = Math.abs(_moon.y) * 0.8 + 0.25; _moon.normalize();
  const e = _sun.y, day = THREE.MathUtils.smoothstep(e, -0.22, 0.04);
  const dusk = (1 - THREE.MathUtils.smoothstep(e, 0.06, 0.3)) * THREE.MathUtils.smoothstep(e, -0.24, -0.04);
  nightF = 1 - day;
  skyU.uSun.value.copy(_sun); skyU.uMoon.value.copy(_moon); skyU.uDay.value = day; skyU.uDusk.value = dusk; skyU.uTime.value += dt;
  // key light: the sun by day, the moon by night (one shadow-casting light)
  const sunUp = THREE.MathUtils.smoothstep(e, -0.03, 0.18);
  if (e > -0.03) { sunDir.copy(_sun); if (sunDir.y < 0.06) { sunDir.y = 0.06; sunDir.normalize(); } sun.color.copy(SUN_WARM).lerp(SUN_WHITE, THREE.MathUtils.smoothstep(e, 0.02, 0.4)); sun.intensity = 2.8 * sunUp; }
  else { sunDir.copy(_moon); sun.color.copy(MOON_COL); sun.intensity = 0.5 * THREE.MathUtils.smoothstep(-e, 0.03, 0.2); }
  hemi.color.copy(HEMI_SKY_N).lerp(HEMI_SKY, day); hemi.groundColor.copy(HEMI_GND_N).lerp(HEMI_GND, day);
  hemi.intensity = 0.25 * day + 0.5 * nightF;
  scene.environmentIntensity = 0.75 * day + 0.04;
  scene.fog.color.copy(FOG_NIGHT).lerp(FOG_DAY, day).lerp(FOG_DUSK, dusk * 0.6);
  renderer.toneMappingExposure = 0.9 + 0.45 * nightF;
  grassMat && (grassMat.emissiveIntensity = 0.18 * day);
  // headlights
  const hl = THREE.MathUtils.smoothstep(nightF, 0.35, 0.7);
  for (const l of headLights) l.intensity = hl * 140;
  const ems = 1.2 + hl * 5;
  if (car.mesh) car.mesh.heads?.forEach(m => m.emissiveIntensity = ems);
  if (race && race.rivals) race.rivals.forEach(r => r.mesh.heads?.forEach(m => m.emissiveIntensity = ems));
  for (const r of remotes.values()) r.mesh.heads?.forEach(m => m.emissiveIntensity = ems);
  const hh = Math.floor(gameHour), mm = Math.floor((gameHour - hh) * 60);
  const clk = document.getElementById('clock'); if (clk && frame % 15 === 0) clk.textContent = (nightF > 0.5 ? '🌙 ' : '☀️ ') + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
// two headlight spotlights that follow the player car (no shadows: cheap)
const headLights = [-1, 1].map(() => { const l = new THREE.SpotLight(0xfff1d6, 0, 110, 0.42, 0.55, 1.4); scene.add(l, l.target); return l; });
let grassMat = null;

function canvasTex(w, h, draw, repeat = true, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = MAX_ANISO; return t;
}
function labelTex(text, bg, fg, w = 512, h = 128) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.strokeStyle = fg; g.lineWidth = 8; g.strokeRect(6, 6, w - 12, h - 12);
    g.fillStyle = fg; g.font = `italic 900 ${h * 0.5}px Segoe UI, Arial`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + 4);
  }, false);
}

// ---------- terrain material: real aerial photo for colour + tiled PBR ground materials for close-up detail ----------
function meanLinear(t) {   // average colour of a texture (linear), used to transfer the aerial photo's colour onto tiled detail
  const c = document.createElement('canvas'); c.width = c.height = 16; const g = c.getContext('2d'); g.drawImage(t.image, 0, 0, 16, 16);
  const d = g.getImageData(0, 0, 16, 16).data, col = new THREE.Color(), acc = new THREE.Vector3();
  for (let i = 0; i < d.length; i += 4) { col.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace); acc.x += col.r; acc.y += col.g; acc.z += col.b; }
  return acc.multiplyScalar(1 / 256);
}
// road-distance field as a texture (metres from road edge, -10..30 packed in a byte)
const roadTex = (() => {
  const d = new Uint8Array(N1 * N1); for (let k = 0; k < d.length; k++) d[k] = clamp((RD[k] + 10) / 40 * 255, 0, 255);
  const t = new THREE.DataTexture(d, N1, N1, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
})();
function terrainSplat(sh) {
  const L = ['sparse_grass', 'rock_face', 'rocky_gravel', 'coast_sand_01'];
  Object.assign(sh.uniforms, {
    tGrass: { value: TX.sparse_grass_diff }, tRock: { value: TX.rock_face_diff }, tGravel: { value: TX.rocky_gravel_diff }, tSand: { value: TX.coast_sand_01_diff },
    nGrass: { value: TX.sparse_grass_nor_gl }, nRock: { value: TX.rock_face_nor_gl }, nGravel: { value: TX.rocky_gravel_nor_gl },
    mGrass: { value: meanLinear(TX.sparse_grass_diff) }, mRock: { value: meanLinear(TX.rock_face_diff) },
    tRoad: { value: roadTex }, worldHalf: { value: HALF },
  });
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * normal);');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vWPos; varying vec3 vWNrm;
      uniform sampler2D tGrass, tRock, tGravel, tSand, nGrass, nRock, nGravel, tRoad;
      uniform vec3 mGrass, mRock; uniform float worldHalf;
      vec3 tri(sampler2D t, vec3 p, vec3 w, float s) { return texture2D(t, p.zy / s).rgb * w.x + texture2D(t, p.xz / s).rgb * w.y + texture2D(t, p.xy / s).rgb * w.z; }`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      vec3 ortho = diffuseColor.rgb;
      float ol = dot(ortho, vec3(0.2126, 0.7152, 0.0722));
      ortho = max(mix(vec3(ol), ortho, 1.4), 0.0);                       // NAIP is hazy: restore saturation
      vec3 wn = normalize(vWNrm);
      float slope = 1.0 - wn.y, camDist = length(vViewPosition);
      float near = 1.0 - smoothstep(120.0, 650.0, camDist);
      float rdist = texture2D(tRoad, (vWPos.xz + worldHalf) / (2.0 * worldHalf)).r * 40.0 - 10.0;
      float wRock = smoothstep(0.30, 0.52, slope);
      float wSand = (1.0 - smoothstep(2.0, 5.5, vWPos.y)) * (1.0 - wRock);
      float wGrav = (1.0 - smoothstep(0.6, 3.2, rdist)) * (1.0 - wRock * 0.7);
      // near the road the photo shows the real road cut (pale) - pull it back to dry coastal grass
      vec3 dry = vec3(0.16, 0.15, 0.07);
      vec3 tint = mix(ortho, dry, (1.0 - smoothstep(3.0, 14.0, rdist)) * smoothstep(0.16, 0.32, ol) * (1.0 - wRock));
      vec2 gp = vWPos.xz;
      vec3 grass = (texture2D(tGrass, gp / 5.0).rgb * 0.6 + texture2D(tGrass, gp / 21.0).rgb * 0.4);
      grass *= clamp(tint / max(mGrass, vec3(0.01)), 0.0, 3.0);
      vec3 bw = pow(abs(wn), vec3(4.0)); bw /= (bw.x + bw.y + bw.z);
      vec3 rock = tri(tRock, vWPos, bw, 9.0);
      rock *= mix(vec3(1.0), clamp(tint / max(mRock, vec3(0.01)), 0.3, 2.5), 0.55);
      vec3 grav = texture2D(tGravel, gp / 3.5).rgb * mix(vec3(1.0), tint / max(vec3(ol), 0.05) , 0.15);
      vec3 sand = texture2D(tSand, gp / 6.0).rgb;
      vec3 detailCol = grass;
      detailCol = mix(detailCol, sand, wSand);
      detailCol = mix(detailCol, rock, wRock);
      detailCol = mix(detailCol, grav, wGrav);
      // macro variation so large slopes don't look flat
      float macro = 0.85 + 0.3 * texture2D(tGrass, gp / 180.0).g;
      diffuseColor.rgb = mix(ortho * mix(1.0, macro, 0.5), detailCol * macro, near);`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      {
        vec3 ng = texture2D(nGrass, gp / 5.0).xyz * 2.0 - 1.0;
        vec3 nr = texture2D(nRock, vWPos.xz / 9.0).xyz * 2.0 - 1.0;
        vec3 nv = texture2D(nGravel, gp / 3.5).xyz * 2.0 - 1.0;
        vec3 dn = mix(mix(ng, nr, wRock), nv, wGrav);
        vec3 pw = normalize(wn + vec3(dn.x, 0.0, -dn.y) * 0.9 * near);
        normal = normalize((viewMatrix * vec4(pw, 0.0)).xyz);
      }`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.95, 0.8, wRock);');
}

// ---------- terrain mesh: real elevation draped with real aerial photography ----------
function terrainMesh(heights, seg, half, map, detail, lowerInside) {
  const n1 = seg + 1, cell = 2 * half / seg;
  const pos = new Float32Array(n1 * n1 * 3), uv = new Float32Array(n1 * n1 * 2);
  for (let j = 0; j < n1; j++) for (let i = 0; i < n1; i++) {
    const k = j * n1 + i, x = -half + i * cell, z = -half + j * cell;
    let y = heights[k];
    if (lowerInside && Math.abs(x) < lowerInside && Math.abs(z) < lowerInside) y -= 60;
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; uv[k * 2] = i / seg; uv[k * 2 + 1] = 1 - j / seg;
  }
  const idx = new Uint32Array(seg * seg * 6); let p = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a = j * n1 + i, b = a + 1, c = a + n1, d = c + 1;
    idx[p++] = a; idx[p++] = c; idx[p++] = b; idx[p++] = b; idx[p++] = c; idx[p++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.96, envMapIntensity: 0.5 });
  if (detail) mat.onBeforeCompile = terrainSplat;
  return new THREE.Mesh(g, mat);
}
const terrain = terrainMesh(H, SEG, HALF, orthoTex, true, 0);
terrain.receiveShadow = true; scene.add(terrain);
{
  const OH = new Float32Array(oBuf).map(deepen);
  const outer = terrainMesh(OH, meta.outerSeg, meta.outerHalf, outerTex, null, HALF - 5);
  outer.material.envMapIntensity = 0.3; scene.add(outer);
}
// ---------- ocean ----------
const waterNor = canvasTex(256, 256, (g, w, h) => {
  const img = g.createImageData(w, h), R = rng(11), waves = Array.from({ length: 14 }, () => ({ fx: Math.round((R() - 0.5) * 12), fz: Math.round((R() - 0.5) * 12), p: R() * 6.28, a: 0.3 + R() }));
  const ht = (x, z) => waves.reduce((s, q) => s + q.a * Math.sin((q.fx * x + q.fz * z) / w * 6.283 + q.p), 0);
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
    const dx = ht(x + 1, z) - ht(x - 1, z), dz = ht(x, z + 1) - ht(x, z - 1), l = Math.hypot(dx, dz, 2.5), i = (z * w + x) * 4;
    img.data[i] = (-dx / l * 0.5 + 0.5) * 255; img.data[i + 1] = (-dz / l * 0.5 + 0.5) * 255; img.data[i + 2] = (2.5 / l * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}, true, false);
waterNor.repeat.set(1200, 1200);
const water = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x0d4f66, roughness: 0.06, metalness: 0.0, normalMap: waterNor, normalScale: new THREE.Vector2(0.35, 0.35), transparent: true, opacity: 0.84, envMapIntensity: 1.0 }));
water.position.y = WATER; scene.add(water);

// ---------- road surfaces ----------
const asphaltLined = canvasTex(512, 512, (g, w, h) => {
  g.drawImage(asphaltTex.image, 0, 0, w, h); g.fillStyle = 'rgba(30,30,32,0.35)'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#ececec'; g.fillRect(w * 0.035, 0, w * 0.018, h); g.fillRect(w * 0.947, 0, w * 0.018, h);
  g.fillStyle = '#e8b830'; g.fillRect(w * 0.488, 0, w * 0.01, h); g.fillRect(w * 0.503, 0, w * 0.01, h);
});
const dirtAlpha = canvasTex(64, 4, (g, w, h) => { const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#000'); gr.addColorStop(0.18, '#fff'); gr.addColorStop(0.82, '#fff'); gr.addColorStop(1, '#000'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }, false, false);
const roadMatPaved = new THREE.MeshStandardMaterial({ map: asphaltLined, normalMap: asphaltNor, roughness: 0.88, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, envMapIntensity: 0.4 });
const roadMatDirt = new THREE.MeshStandardMaterial({ map: dirtTex, normalMap: dirtNor, alphaMap: dirtAlpha, transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, envMapIntensity: 0.3 });
routes.forEach((r, ri) => {
  const m = r.m, pos = new Float32Array(m * 6), uv = new Float32Array(m * 4), idx = [];
  const lift = roadLift(ri);
  for (let i = 0; i < m; i++) {
    const p = r.pts[i], t = r.tan[i], lx = t.y, lz = -t.x, w = r.rw;
    pos.set([p.x + lx * w, p.y + lift, p.z + lz * w, p.x - lx * w, p.y + lift, p.z - lz * w], i * 6);
    const v = i * r.sp / (r.paved ? 2 * w : 8); uv.set([0, v, 1, v], i * 4);
    if (i < m - 1) { const L = i * 2, R = L + 1; idx.push(L, R, L + 2, R, R + 2, L + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, r.paved ? roadMatPaved : roadMatDirt); mesh.receiveShadow = true; mesh.renderOrder = r.paved ? 0 : 1; scene.add(mesh);
});
// ---------- bridges (deck, railings, columns, arch) ----------
{
  const geos = [], concrete = new THREE.MeshStandardMaterial({ color: 0xd8d3c6, roughness: 0.85 });
  const seg = (a, b, w, h, yOff, side) => {   // box between two points, offset sideways
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz); if (L < 0.01) return;
    const lx = dz / L, lz = -dx / L;
    const g = new THREE.BoxGeometry(w, h, L + 0.05);
    const ang = Math.atan2(b.y - a.y, L);
    g.rotateX(-ang); g.rotateY(Math.atan2(dx, dz));
    g.translate((a.x + b.x) / 2 + lx * side, (a.y + b.y) / 2 + yOff, (a.z + b.z) / 2 + lz * side); geos.push(g);
  };
  for (const b of bridges) {
    const P = b.pts, n = P.length, rw = b.rw;
    for (let i = 0; i < n - 1; i++) {
      seg(P[i], P[i + 1], rw * 2 + 1, 1.4, -0.6, 0);
      for (const s of [-1, 1]) seg(P[i], P[i + 1], 0.45, 1.1, 0.6, s * (rw + 0.3));
    }
    const span = (n - 1) * 2;
    const floor = Math.min(...P.map(p => heightAt(p.x, p.z)));
    // arch ribs for long spans (open-spandrel concrete arch, like the real Bixby Creek Bridge)
    const archY = (t) => { const top = lerp(P[0].y, P[n - 1].y, t) - 3; const sprg = Math.max(floor + 5, top - span * 0.33); return lerp(sprg, top, 1 - (2 * t - 1) ** 2); };
    if (span > 60) {
      for (const s of [-1, 1]) for (let i = 0; i < n - 1; i += 2) {
        const i2 = Math.min(n - 1, i + 2), t1 = i / (n - 1), t2 = i2 / (n - 1);
        if (t1 < 0.08 || t2 > 0.92) continue;
        seg({ x: P[i].x, y: archY(t1), z: P[i].z }, { x: P[i2].x, y: archY(t2), z: P[i2].z }, 1.6, 2.2, 0, s * (rw - 1.2));
      }
    }
    for (let i = 3; i < n - 3; i += 6) {
      const t = i / (n - 1), bot = span > 60 && t > 0.1 && t < 0.9 ? archY(t) : heightAt(P[i].x, P[i].z) - 1;
      const top = P[i].y - 1.3; if (top - bot < 1) continue;
      for (const s of [-1, 1]) { const g = new THREE.BoxGeometry(1.2, top - bot, 1.2); g.translate(P[i].x + b.tan[i].y * s * (rw - 1.2), (top + bot) / 2, P[i].z - b.tan[i].x * s * (rw - 1.2)); geos.push(g); }
    }
  }
  if (geos.length) { const mesh = new THREE.Mesh(mergeGeometries(geos), concrete); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); }
}

// ---------- obstacles (collision circles in buckets) ----------
const BUCKET = 16, buckets = new Map();
function addObstacle(x, z, r) { const k = Math.floor(x / BUCKET) + ',' + Math.floor(z / BUCKET); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push({ x, z, r }); }

// ---------- buildings (OpenStreetMap footprints) ----------
{
  const walls = ['#e8dcc4', '#c9b48f', '#a6855c', '#d9d4c7', '#8c6f4e'], R = rng(9), geos = {};
  for (const b of meta.buildings) {
    const shape = new THREE.Shape(b.pts.map(p => new THREE.Vector2(p[0], -p[1])));
    let lo = 1e9, hi = -1e9; for (const p of b.pts) { const h = heightAt(p[0], p[1]); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    if (lo < 1) continue;
    const g = new THREE.ExtrudeGeometry(shape, { depth: b.h + (hi - lo) + 1, bevelEnabled: false });
    g.rotateX(-Math.PI / 2); g.translate(0, lo - 1, 0);
    const c = walls[R() * walls.length | 0]; (geos[c] = geos[c] || []).push(g);
    let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9; for (const p of b.pts) { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); minz = Math.min(minz, p[1]); maxz = Math.max(maxz, p[1]); }
    const inside = (x, z) => { let c2 = false; for (let i = 0, j = b.pts.length - 1; i < b.pts.length; j = i++) { const [xi, zi] = b.pts[i], [xj, zj] = b.pts[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c2 = !c2; } return c2; };
    for (let x = minx + 1.5; x < maxx; x += 3) for (let z = minz + 1.5; z < maxz; z += 3) if (inside(x, z)) addObstacle(x, z, 1.8);
  }
  for (const c in geos) { const mesh = new THREE.Mesh(mergeGeometries(geos[c]), new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 })); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); }
}

// ---------- vegetation: ez-tree models placed where the aerial photo shows forest / scrub / grass ----------
// model parts -> float geometry in metres, base at y=0
function propParts(gltf, height) {
  const root = gltf.scene; root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root), sz = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const k = height / sz.y, M = new THREE.Matrix4().makeScale(k, k, k).multiply(new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z));
  const byMat = new Map();
  root.traverse(o => { if (!o.isMesh) return; const g = toFloatGeom(o.geometry, new THREE.Matrix4().multiplyMatrices(M, o.matrixWorld)); if (!byMat.has(o.material)) byMat.set(o.material, []); byMat.get(o.material).push(g); });
  return [...byMat].map(([mat, gs]) => ({ mat, geo: mergeGeometries(gs) }));
}
// wind sway for instanced foliage (adapted from ez-tree's grass.js, MIT)
const windUniforms = { uTime: { value: 0 } };
function addWind(mat, strength, scaleByHeight) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = windUniforms.uTime;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
      { vec3 ip = vec3(instanceMatrix[3][0], 0.0, instanceMatrix[3][2]); float ph = dot(ip.xz, vec2(0.07, 0.11));
        float h = ${scaleByHeight ? 'max(position.y, 0.0)' : '1.0'};
        transformed.x += h * ${strength.toFixed(4)} * sin(uTime * 1.3 + ph) * cos(uTime * 1.8 + ph);
        transformed.z += h * ${strength.toFixed(4)} * 0.6 * sin(uTime * 1.1 + ph * 1.3); }
      #endif`);
  };
}
const SPECIES = {
  pine: { h: [16, 26], parts: null, imp: null, obstacle: 0.7 },
  oak: { h: [9, 14], parts: null, imp: null, obstacle: 0.8 },
  bush: { h: [1.8, 3.2], parts: null, imp: null, obstacle: 0 },
};
for (const k in SPECIES) {
  SPECIES[k].parts = propParts(PROPS[k], 1);   // unit height, scaled per instance
  for (const p of SPECIES[k].parts) {
    p.mat = p.mat.clone();
    if (p.mat.alphaTest > 0 || p.mat.transparent) { p.mat.transparent = false; p.mat.alphaTest = 0.5; p.mat.side = THREE.DoubleSide; p.leaf = true; addWind(p.mat, 0.015, true); }
    p.mat.envMapIntensity = 0.4;
  }
}
// far-away trees: crossed-quad billboards rendered from the real model (classic impostors)
function makeImpostor(parts) {
  const W = 256, Hh = 256, rt = new THREE.WebGLRenderTarget(W, Hh, { colorSpace: THREE.LinearSRGBColorSpace });
  const sc = new THREE.Scene(), g = new THREE.Group();
  parts.forEach(p => g.add(new THREE.Mesh(p.geo, p.mat)));
  sc.add(g, new THREE.HemisphereLight(0xdfeaff, 0x6b6040, 1.0));
  const dl = new THREE.DirectionalLight(0xfff1dc, 2.4); dl.position.set(0.4, 1, 1); sc.add(dl);
  const bb = new THREE.Box3().setFromObject(g), w = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, 1, 0, -10, 10); cam.position.set(0, 0, 5); cam.lookAt(0, 0, 0);
  const prevT = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping;
  const pc = renderer.getClearColor(new THREE.Color()), pa = renderer.getClearAlpha();
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam); renderer.setRenderTarget(null); renderer.setClearColor(pc, pa);
  renderer.toneMapping = prevT;
  const q1 = new THREE.PlaneGeometry(w, 1).translate(0, 0.5, 0), q2 = q1.clone().rotateY(Math.PI / 2);
  const geo = mergeGeometries([q1, q2]);
  const mat = new THREE.MeshLambertMaterial({ map: rt.texture, alphaTest: 0.45, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {   // hide impostor when the real tree is drawn
    sh.uniforms.uNear = impostorNear;
    sh.vertexShader = 'uniform float uNear;\n' + sh.vertexShader.replace('#include <project_vertex>', `
      vec3 ipos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      if (distance(ipos, cameraPosition) < uNear) transformed *= 0.0;
      #include <project_vertex>`);
  };
  return { geo, mat };
}
const impostorNear = { value: HIGH ? 230 : 140 };
{
  const S = 1024, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(orthoTex.image, 0, 0, S, S); const px = g.getImageData(0, 0, S, S).data;
  window.__orthoPx = px;
  const R = rng(42), maxTrees = HIGH ? 12000 : 4000, maxBush = HIGH ? 11000 : 2500;
  const lists = { pine: [], oak: [], bush: [] };
  let tries = 0;
  const slopeAt = (x, z) => Math.hypot(heightAt(x + 2, z) - heightAt(x - 2, z), heightAt(x, z + 2) - heightAt(x, z - 2)) / 4;
  while ((lists.pine.length + lists.oak.length < maxTrees || lists.bush.length < maxBush) && tries++ < (maxTrees + maxBush) * 25) {
    const x = (R() * 2 - 1) * (HALF - 30), z = (R() * 2 - 1) * (HALF - 30);
    const i = (Math.floor((z + HALF) / WORLD * S) * S + Math.floor((x + HALF) / WORLD * S)) * 4;
    const r = px[i], gg = px[i + 1], b = px[i + 2], lum = r * 0.3 + gg * 0.59 + b * 0.11;
    if (!(gg >= r * 0.98 && gg >= b * 0.95)) continue;
    const h = heightAt(x, z); if (h < 3 || slopeAt(x, z) > 1.1) continue;
    if (roadEdgeDist(x, z) < 4 || Math.hypot(x - HUB.x, z - HUB.z) < HUB_R + 12) continue;
    const col = new THREE.Color().setRGB(clamp(r / gg, 0.75, 1.15), 1, clamp(b / gg, 0.7, 1.1));
    const rot = R() * 6.28;
    if (lum < 70 && lists.pine.length + lists.oak.length < maxTrees) {
      const sp = lum < 52 ? 'pine' : 'oak', H2 = SPECIES[sp].h, s = lerp(H2[0], H2[1], R());
      lists[sp].push({ x, y: h, z, s, rot, col }); addObstacle(x, z, SPECIES[sp].obstacle);
    } else if (lum < 110 && lists.bush.length < maxBush && R() < 0.6) { const H2 = SPECIES.bush.h; lists.bush.push({ x, y: h, z, s: lerp(H2[0], H2[1], R()), rot, col }); }
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
  const setInst = (im, i, t) => { q.setFromEuler(e.set(0, t.rot, 0)); m.compose(pv.set(t.x, t.y - 0.2, t.z), q, sv.set(t.s, t.s, t.s)); im.setMatrixAt(i, m); };
  window.__lod = [];
  for (const k in lists) {
    const list = lists[k], sp = SPECIES[k]; if (!list.length) continue;
    // impostors for everything (hidden near the camera by the shader)
    const imp = makeImpostor(sp.parts), im = new THREE.InstancedMesh(imp.geo, imp.mat, list.length);
    list.forEach((t, i) => { setInst(im, i, t); im.setColorAt(i, t.col); }); im.computeBoundingSphere(); scene.add(im);
    // full 3D models near the camera, refilled as the camera moves
    const maxNear = HIGH ? (k === 'bush' ? 700 : 900) : (k === 'bush' ? 250 : 350);
    const near = sp.parts.map(p => { const mesh = new THREE.InstancedMesh(p.geo, p.mat, maxNear); mesh.count = 0; mesh.frustumCulled = false; mesh.castShadow = HIGH && k !== 'bush'; mesh.receiveShadow = true; mesh.layers.set(1); scene.add(mesh); return mesh; });
    const grid = new Map(), C = 100;
    list.forEach((t, i) => { const key = Math.floor(t.x / C) + ',' + Math.floor(t.z / C); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(t); });
    window.__lod.push({ near, grid, C, maxNear, list, last: new THREE.Vector3(1e9, 0, 1e9) });
  }
  window.__lodUpdate = (cam) => {
    const Rn = impostorNear.value + 8;
    for (const L of window.__lod) {
      if (L.last.distanceToSquared(cam) < 15 * 15) continue; L.last.copy(cam);
      let n = 0; const cx = Math.floor(cam.x / L.C), cz = Math.floor(cam.z / L.C), rc = Math.ceil(Rn / L.C);
      for (let dx = -rc; dx <= rc && n < L.maxNear; dx++) for (let dz = -rc; dz <= rc && n < L.maxNear; dz++) {
        const cell = L.grid.get((cx + dx) + ',' + (cz + dz)); if (!cell) continue;
        for (const t of cell) { if (n >= L.maxNear) break; const ddx = t.x - cam.x, ddz = t.z - cam.z, ddy = t.y - cam.y; if (ddx * ddx + ddz * ddz + ddy * ddy > Rn * Rn) continue; for (const mesh of L.near) { setInst(mesh, n, t); mesh.setColorAt(n, t.col); } n++; }
      }
      for (const mesh of L.near) { mesh.count = n; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true; }
    }
  };
  // rocks on steep ground and the shoreline (ez-tree rock models)
  const rockParts = ['rock1', 'rock2', 'rock3'].map(n => propParts(PROPS[n], 1)), rocks = [[], [], []];
  for (let t = 0, n = 0; t < 40000 && n < (HIGH ? 900 : 400); t++) {
    const x = (R() * 2 - 1) * (HALF - 30), z = (R() * 2 - 1) * (HALF - 30), h = heightAt(x, z), sl = slopeAt(x, z);
    if (h < -1 || roadEdgeDist(x, z) < 5) continue;
    if (!(sl > 0.55 || (h < 6 && h > -1))) continue;
    const s = 1 + R() * R() * 5; rocks[n % 3].push({ x, y: h - s * 0.25, z, s, rot: R() * 6.28 }); if (s > 2.5) addObstacle(x, z, s * 0.6); n++;
  }
  // small stones scattered along the road shoulders
  for (const r of routes) for (let sd = 0; sd < r.len; sd += HIGH ? 3.5 : 9) {
    if (R() < 0.35) continue;
    const a = r.at(sd), side = R() < 0.5 ? -1 : 1, off = r.rw + 1.2 + R() * R() * 7;
    const x = a.x + a.tz * off * side, z = a.z - a.tx * off * side, h = heightAt(x, z);
    if (h < 1 || roadEdgeDist(x, z) < 0.8 || bridgeAt(x, z)) continue;
    const s = 0.15 + R() * R() * 0.8; rocks[(sd | 0) % 3].push({ x, y: h - s * 0.3, z, s, rot: R() * 6.28 });
  }
  rockParts.forEach((parts, k) => parts.forEach(p => {
    const im = new THREE.InstancedMesh(p.geo, p.mat, Math.max(1, rocks[k].length)); rocks[k].forEach((t, i) => { q.setFromEuler(e.set(R() * 0.5, t.rot, R() * 0.5)); m.compose(pv.set(t.x, t.y, t.z), q, sv.set(t.s, t.s * 0.8, t.s)); im.setMatrixAt(i, m); });
    im.count = rocks[k].length; im.castShadow = HIGH; im.receiveShadow = true; im.computeBoundingSphere(); scene.add(im);
  }));
}
// ---------- grass: ez-tree grass blades scattered around the camera, tinted by the aerial photo ----------
const grassField = (() => {
  const gp = propParts(PROPS.grass, 1)[0];
  // material setup as in ez-tree's grass.js: Phong, slight emissive so blades never go black
  const mat = new THREE.MeshPhongMaterial({ map: gp.mat.map, alphaTest: 0.5, side: THREE.DoubleSide, emissive: new THREE.Color(0x40803a), emissiveIntensity: 0.18, shininess: 4 });
  grassMat = mat;
  addWind(mat, 0.25, true);
  const MAX = HIGH ? 17000 : 4500, RAD = HIGH ? 72 : 45, STEP = HIGH ? 0.95 : 1.3;
  const im = new THREE.InstancedMesh(gp.geo, mat, MAX); im.count = 0; im.frustumCulled = false; im.receiveShadow = true; im.layers.set(1); scene.add(im);
  const px = window.__orthoPx, S = 1024, last = new THREE.Vector3(1e9, 0, 1e9);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sv = new THREE.Vector3(), pv = new THREE.Vector3(), col = new THREE.Color();
  const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  return (cam) => {
    if (last.distanceToSquared(cam) < 100) return; last.copy(cam);
    let n = 0; const ci = Math.floor(cam.x / STEP), cj = Math.floor(cam.z / STEP), rr = Math.ceil(RAD / STEP);
    for (let dj = -rr; dj <= rr; dj++) for (let di = -rr; di <= rr; di++) {
      if (n >= MAX) break;
      if (di * di + dj * dj > rr * rr) continue;
      const i = ci + di, j = cj + dj, h1 = hash(i, j);
      const x = (i + hash(j, i)) * STEP, z = (j + h1) * STEP;
      if (Math.abs(x) > HALF - 20 || Math.abs(z) > HALF - 20) continue;
      if (roadEdgeDist(x, z) < 1.2 || Math.hypot(x - HUB.x, z - HUB.z) < HUB_R + 6) continue;
      const y = heightAt(x, z); if (y < 3) continue;
      const k = (Math.floor((z + HALF) / WORLD * S) * S + Math.floor((x + HALF) / WORLD * S)) * 4;
      const r = px[k], g = px[k + 1], b = px[k + 2], lum = r * 0.3 + g * 0.59 + b * 0.11;
      if (lum > 150 || h1 > 0.85) continue;                     // bare rock / sand / sparse patches
      const sl = Math.abs(heightAt(x + 1, z) - y) + Math.abs(heightAt(x, z + 1) - y); if (sl > 1.2) continue;
      const s = 0.45 + hash(i + 7, j) * 0.5;
      q.setFromEuler(e.set(0, h1 * 6.28, 0)); m.compose(pv.set(x, y - 0.05, z), q, sv.set(s * 1.1, s, s * 1.1)); im.setMatrixAt(n, m);
      // tint from the aerial photo, normalised so only the hue (green vs golden) comes through
      const sum = r + g + b + 1; col.setRGB(0.5 + 1.2 * r / sum, 0.55 + 1.2 * g / sum, 0.18 + 0.6 * b / sum).multiplyScalar(0.95 + hash(j, i + 3) * 0.25); im.setColorAt(n, col); n++;
    }
    im.count = n; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
  };
})();

// ---------- festival hub ----------
{
  const disc = new THREE.Mesh(new THREE.CircleGeometry(HUB_R + 4, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  disc.position.set(HUB.x, HUB.y + ROAD_LIFT - 0.02, HUB.z); disc.receiveShadow = true; scene.add(disc);
  const ring = new THREE.Mesh(new THREE.RingGeometry(7, 7.6, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
  ring.position.set(HUB.x, HUB.y + ROAD_LIFT + 0.01, HUB.z); scene.add(ring);
  const ea = accessRoad.at(10), entryAng = Math.atan2(ea.z - HUB.z, ea.x - HUB.x);
  const tentCols = [0xff5e3a, 0xffd166, 0x3a86ff, 0xf72585, 0x2ec4b6, 0xffffff];
  for (let i = 0; i < 10; i++) {
    const a = i / 10 * Math.PI * 2 + 0.3; if (Math.abs(wrapA(a - entryAng)) < 0.5) continue;
    const x = HUB.x + Math.cos(a) * (HUB_R + 2), z = HUB.z + Math.sin(a) * (HUB_R + 2);
    const tent = new THREE.Mesh(new THREE.ConeGeometry(5, 7, 8), new THREE.MeshStandardMaterial({ color: tentCols[i % tentCols.length], roughness: 0.6 }));
    tent.position.set(x, HUB.y + 3.5, z); tent.castShadow = true; scene.add(tent); addObstacle(x, z, 5);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 12), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
    pole.position.set(x, HUB.y + 6, z); scene.add(pole);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.4), new THREE.MeshStandardMaterial({ color: tentCols[(i + 2) % tentCols.length], side: THREE.DoubleSide }));
    flag.position.set(x + 1.2, HUB.y + 11.3, z); scene.add(flag);
  }
  const yaw = Math.atan2(ea.tx, ea.tz), arch = new THREE.Group();
  const towerM = new THREE.MeshStandardMaterial({ color: 0x222831, metalness: 0.5, roughness: 0.4 });
  for (const s of [-1, 1]) { const t = new THREE.Mesh(new THREE.BoxGeometry(1.6, 12, 1.6), towerM); t.position.set(s * 8, 6, 0); t.castShadow = true; arch.add(t); }
  const bt = new THREE.MeshBasicMaterial({ map: labelTex('SUNSET FESTIVAL', '#ff5e3a', '#ffffff', 1024, 160) });
  const banner = new THREE.Mesh(new THREE.BoxGeometry(17.6, 3, 0.6), [towerM, towerM, towerM, towerM, bt, bt]);
  banner.position.y = 12; arch.add(banner);
  arch.position.set(ea.x, ea.y, ea.z); arch.rotation.y = yaw; scene.add(arch);
  addObstacle(ea.x + ea.tz * 8, ea.z - ea.tx * 8, 1.2); addObstacle(ea.x - ea.tz * 8, ea.z + ea.tx * 8, 1.2);
}

/* ============================================================
   CAR MODELS
   ============================================================ */
const MAT = {
  glass: new THREE.MeshStandardMaterial({ color: 0x0e1116, metalness: 0.9, roughness: 0.06 }),
  trim: new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.6, metalness: 0.2 }),
  tire: new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.92 }),
  rim: new THREE.MeshStandardMaterial({ color: 0xc9ced3, metalness: 0.95, roughness: 0.22 }),
  head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 1.6 }),
  flame: new THREE.MeshBasicMaterial({ color: 0x66b8ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
  white: new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.4 }),
};
const contactShadowMat = new THREE.MeshBasicMaterial({
  transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6, color: 0x000000,
  alphaMap: canvasTex(128, 128, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    gr.addColorStop(0, '#d0d0d0'); gr.addColorStop(0.55, '#909090'); gr.addColorStop(1, '#000');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  }, false, false),
});
// ---- showroom-grade car materials, chosen by material name (works for every imported model) ----
const carMatCache = new Map();
function enhanceCarMat(mat) {
  if (carMatCache.has(mat)) return carMatCache.get(mat);
  const n = (mat.name || '').toLowerCase(); let m = mat;
  const up = (props) => { m = m === mat ? mat.clone() : m; Object.assign(m, props); };
  if (/glass|window/.test(n) || (mat.transparent && mat.opacity < 0.7 && !/light|logo|license|material$/.test(n))) {
    // tinted glass: see the cabin through it, sharp sky reflections on top
    up({ transparent: true, depthWrite: false, opacity: 0.32, roughness: 0.02, metalness: 0.15, envMapIntensity: 1.8 });
    m.color.multiplyScalar(0.6);
  } else if (/chrome|silver|metal_gray|rim|wheel/.test(n)) up({ metalness: 1, roughness: Math.min(mat.roughness, 0.14), envMapIntensity: 1.4 });
  else if (/tire|tyre/.test(n)) { up({ metalness: 0, roughness: 0.88, envMapIntensity: 0.35 }); m.color.setRGB(0.045, 0.045, 0.048); }
  else if (/carbon/.test(n)) up({ metalness: 0.3, roughness: 0.22, envMapIntensity: 1.1 });
  else if (/headlight|brakelight|turn_signal/.test(n)) up({ roughness: 0.03, envMapIntensity: 1.5 });
  else if (/black|plastic|trim/.test(n) && mat.roughness > 0.4) up({ roughness: Math.min(mat.roughness, 0.55) });
  carMatCache.set(mat, m); return m;
}
// metallic paint: fine flakes in the base coat sparkle in sunlight under a mirror-smooth clear coat.
// The flake pattern is a hash of the car-local position, so it needs no UVs and stays fixed on the body.
function addFlakes(m) {
  if (!HIGH || m.userData.flakes) return m;
  m.userData.flakes = true; m.metalness = Math.max(m.metalness, 0.65); m.roughness = 0.32; m.clearcoat = 1; m.clearcoatRoughness = 0.015;
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFlakeP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlakeP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vFlakeP;
      vec3 flakeHash(vec3 p) { p = fract(p * vec3(443.897, 441.423, 437.195)); p += dot(p, p.yzx + 19.19); return fract((p.xxy + p.yzz) * p.zyx) * 2.0 - 1.0; }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      { vec3 fl = flakeHash(floor(vFlakeP * 1600.0));
        normal = normalize(normal + fl * 0.045 * (1.0 - smoothstep(2.0, 7.0, length(vViewPosition)))); }`);
  };
  m.customProgramCacheKey = () => 'flakes';
  return m;
}
function paintMat(color) {
  return HIGH ? new THREE.MeshPhysicalMaterial({ color, metalness: 0.55, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06 })
    : new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.28 });
}
function addFlames(body, y, z) {
  const flames = [];
  for (const sx of [-0.4, 0.4]) { const f = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.9, 8).rotateX(-Math.PI / 2), MAT.flame); f.position.set(sx, y, z - 0.45); f.visible = false; body.add(f); flames.push(f); }
  return flames;
}
// --- realistic glTF car: merge parts per material (few draw calls), rebuild wheels as spinning pivots ---
function toFloatGeom(src, matrix) {
  const g = new THREE.BufferGeometry();
  const copy = (name, n) => { const a = src.getAttribute(name); if (!a) return null; const out = new Float32Array(a.count * n); for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) out[i * n + c] = a.getComponent(i, c); return new THREE.BufferAttribute(out, n); };
  g.setAttribute('position', copy('position', 3));
  const nrm = copy('normal', 3); if (nrm) g.setAttribute('normal', nrm);
  g.setAttribute('uv', copy('uv', 2) || new THREE.BufferAttribute(new Float32Array(src.getAttribute('position').count * 2), 2));
  if (src.index) g.setIndex(Array.from(src.index.array)); else g.setIndex([...Array(src.getAttribute('position').count).keys()]);
  g.applyMatrix4(matrix);
  if (!nrm) g.computeVertexNormals();
  return g;
}
function prepareGltfCar(gltf, label) {
  const src = gltf.scene; src.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(src), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const off = new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z);
  const body = new Map(), wheels = new Map();
  // wheel parts: Khronos car uses WheelFrontL… groups, Collect Cars use <Car>_Wheel_FL_<part> nodes
  const wheelOf = (o) => {
    for (let p = o; p; p = p.parent) {
      if (/^Wheel(Front|Rear)[LR]$/.test(p.name)) return p.name;
      const m = /_Wheel_([FR][LR])_/.exec(p.name); if (m) return 'Wheel' + (m[1][0] === 'F' ? 'Front' : 'Rear') + m[1][1];
    }
    return null;
  };
  src.traverse(o => {
    if (!o.isMesh) return;
    const w = wheelOf(o);
    let mat = o.material;
    if (mat.transmission > 0) { mat = mat.clone(); mat.transmission = 0; mat.transparent = true; mat.opacity = 0.35; mat.depthWrite = false; }
    mat = enhanceCarMat(mat);
    if (mat.iridescence > 0) { mat.iridescence = 0; }
    const geo = toFloatGeom(o.geometry, new THREE.Matrix4().multiplyMatrices(off, o.matrixWorld));
    const fixed = !!w && (mat.name === 'Brake' || /_Brake$/.test(o.name));   // calipers don't spin
    const target = w ? (wheels.get(w) || wheels.set(w, new Map()).get(w)) : body;
    const key = mat.uuid + (fixed ? ':fixed' : '');
    if (!target.has(key)) target.set(key, { mat, fixed, list: [] }); target.get(key).list.push(geo);
  });
  const merge = (mp) => [...mp.values()].map(({ mat, fixed, list }) => ({ mat, fixed, geo: mergeGeometries(list.map(g => { g.deleteAttribute('uv1'); g.deleteAttribute('tangent'); return g; })) }));
  // axle centre = centre of the TYRE only (calipers sit off-axis and must not spin)
  const wl = [...wheels].map(([name, mp]) => {
    let parts = merge(mp); const b = new THREE.Box3();
    parts.forEach(p => { p.geo.computeBoundingBox(); if (/^(Tire|Tyre)/.test(p.mat.name)) b.union(p.geo.boundingBox); });
    if (b.isEmpty()) parts.forEach(p => b.union(p.geo.boundingBox));
    const c = b.getCenter(new THREE.Vector3()); parts.forEach(p => p.geo.translate(-c.x, -c.y, -c.z));
    // Some models file fender lips, wheel-well liners or badges under the wheel nodes; those would spin and steer
    // with the tyre and poke through the bodywork. Anything reaching beyond the tyre goes back to the body, and
    // off-centre parts (calipers) steer with the wheel but don't spin.
    {
      const tyre = new THREE.Box3(), r0 = (b.max.y - b.min.y) / 2;
      parts.forEach(p => { p.geo.computeBoundingBox(); if (/^(Tire|Tyre)/i.test(p.mat.name)) tyre.union(p.geo.boundingBox); });
      if (!tyre.isEmpty()) parts = parts.filter(p => {
        if (/^(Tire|Tyre)/i.test(p.mat.name)) return true;
        const bb = p.geo.boundingBox, reach = Math.max(-bb.min.y, bb.max.y, -bb.min.z, bb.max.z);
        if (bb.max.x > tyre.max.x + 0.05 || bb.min.x < tyre.min.x - 0.05 || reach > r0 * 1.04) {
          p.geo.translate(c.x, c.y, c.z);
          const key = p.mat.uuid + ':fromwheel'; if (!body.has(key)) body.set(key, { mat: p.mat, fixed: false, list: [] }); body.get(key).list.push(p.geo);
          console.log('[car]', label, name, 'moved to body:', p.mat.name); return false;
        }
        if (!p.fixed && (Math.abs(bb.min.y + bb.max.y) > 0.08 || Math.abs(bb.min.z + bb.max.z) > 0.08)) p.fixed = true;
        return true;
      });
    }
    // Some models ship with the front wheels already turned (toe) or tilted (camber). Measure the tyre's
    // axle direction (least-squares fit x = a·z + b·y) and straighten the wheel so it spins true about x.
    let totToe = 0, totCam = 0;
    for (let it = 0; it < 12; it++) {   // the fit underestimates on a ring, so repeat until it converges
      let sxz = 0, szz = 0, sxy = 0, syy = 0;
      parts.forEach(p => { if (!/^(Tire|Tyre)/.test(p.mat.name)) return; const q = p.geo.attributes.position;
        for (let i = 0; i < q.count; i++) { const x = q.getX(i), y = q.getY(i), z = q.getZ(i); sxz += x * z; szz += z * z; sxy += x * y; syy += y * y; } });
      const toe = szz ? -Math.atan(sxz / szz) : 0, camber = syy ? Math.atan(sxy / syy) : 0;
      if (Math.abs(toe) < 0.001 && Math.abs(camber) < 0.001) break;
      const fix = new THREE.Matrix4().makeRotationZ(camber).multiply(new THREE.Matrix4().makeRotationY(toe));
      parts.forEach(p => p.geo.applyMatrix4(fix)); totToe += toe; totCam += camber;
    }
    if (Math.abs(totToe) > 0.005 || Math.abs(totCam) > 0.005) console.log('[car]', label, name, 'straightened toe', THREE.MathUtils.radToDeg(totToe).toFixed(1), 'camber', THREE.MathUtils.radToDeg(totCam).toFixed(1));
    return { name, parts, center: c, r: (b.max.y - b.min.y) / 2, front: name.includes('Front') };
  });
  const tpl = { body: merge(body), wheels: wl, size, wr: wl[0].r };
  const fz = wl.filter(w => w.front)[0].center.z, rz = wl.filter(w => !w.front)[0].center.z;
  tpl.wb = [fz, rz]; tpl.track = Math.max(...wl.map(w => Math.abs(w.center.x)));
  console.log('[car]', label, 'size', size.toArray().map(v => v.toFixed(2)).join(' x '), 'wheel r', tpl.wr.toFixed(2), 'wb', fz.toFixed(2), rz.toFixed(2));
  return tpl;
}
const CAR_TPL = { concept: prepareGltfCar(conceptGltf, 'concept') };
for (const k in CAR_GLTF) CAR_TPL[k] = prepareGltfCar(CAR_GLTF[k], k);
function makeGltfCar(tpl, color) {
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const paints = [], heads = []; let tail = null;
  for (const { mat, geo } of tpl.body) {
    let m = mat;
    const n = mat.name || '';
    if (/^Paint|_Paint$/.test(n) && mat.clearcoat > 0) { m = addFlakes(mat.clone()); m.color.set(color); paints.push(m); }
    else if (/^Paint|_Paint$/.test(n)) {
      // glossy clear-coated metallic paint (the downloaded models ship a satin finish)
      m = addFlakes(new THREE.MeshPhysicalMaterial({ color, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.3 }));
      paints.push(m);
    }
    else if (n === 'Brakelight' || n === 'Light_Red') { m = mat.clone(); m.emissive.set(0xff1a1a); m.emissiveIntensity = 0.6; tail = m; }
    else if (n === 'Headlight' || n === 'Light_White') { m = mat.clone(); m.emissive.set(0xfff3d6); m.emissiveIntensity = 1.2; heads.push(m); }
    const mesh = new THREE.Mesh(geo, m); mesh.castShadow = true; mesh.receiveShadow = !m.transparent; body.add(mesh);
  }
  const wheels = tpl.wheels.map(w => {
    const pivot = new THREE.Group(), spin = new THREE.Group(); pivot.position.copy(w.center); pivot.add(spin); root.add(pivot);
    for (const p of w.parts) { const mesh = new THREE.Mesh(p.geo, p.mat); mesh.castShadow = true; (p.fixed ? pivot : spin).add(mesh); }
    return { pivot, spin, front: w.front };
  });
  const flames = addFlames(body, 0.35, -tpl.size.z / 2 + 0.05);
  // soft contact shadow (ambient occlusion) where the car meets the ground
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(tpl.size.x * 1.25, tpl.size.z * 1.12).rotateX(-Math.PI / 2), contactShadowMat);
  blob.position.y = 0.04; blob.renderOrder = 3; root.add(blob);
  return { root, body, wheels, tail: tail || new THREE.MeshStandardMaterial(), heads, flames, paints, setColor(c) { this.paints.forEach(p => p.color.set(c)); },
    S: { w: tpl.track * 2 + 0.3, wr: tpl.wr, wb: tpl.wb }, cockpit: new THREE.Vector3(0.36, tpl.size.y * 0.8, -0.15) };
}
// --- code-built placeholder cars ---
function extrude(pts, width, bevel) {
  const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 2 });
  g.translate(0, 0, -(width - bevel * 2) / 2); g.rotateY(-Math.PI / 2); g.computeVertexNormals(); return g;
}
const box = (w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); return m; };
function makeProcCar(shapeKey, color) {
  const S = SHAPES[shapeKey], root = new THREE.Group(), body = new THREE.Group();
  const paint = paintMat(color), tail = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a1a, emissiveIntensity: 0.6 });
  root.add(body);
  const front = Math.max(...S.body.map(p => p[0])), back = Math.min(...S.body.map(p => p[0]));
  const topAt = (x) => { let y = 0; for (const p of S.body) if (Math.abs(p[0] - x) < 0.7) y = Math.max(y, p[1]); return y || S.body[2][1]; };
  body.add(new THREE.Mesh(extrude(S.body, S.w, 0.08), paint));
  body.add(new THREE.Mesh(extrude(S.cabin, S.w * 0.8, 0.06), MAT.glass));
  const roofY = Math.max(...S.cabin.map(p => p[1]));
  const roofX = S.cabin.filter(p => p[1] === roofY).map(p => p[0]);
  body.add(box(S.w * 0.74, 0.06, Math.abs(roofX[0] - roofX[1]) * 0.92, paint, 0, roofY + 0.04, (roofX[0] + roofX[1]) / 2));
  body.add(box(S.w * 0.92, 0.22, 0.25, MAT.trim, 0, S.body[0][1] + 0.12, front + 0.02));
  body.add(box(S.w * 0.92, 0.22, 0.25, MAT.trim, 0, S.body[0][1] + 0.12, back - 0.02));
  for (const sx of [-1, 1]) {
    body.add(box(0.42, 0.12, 0.1, MAT.head, sx * (S.w / 2 - 0.32), S.hl, front + 0.05));
    body.add(box(0.46, 0.12, 0.1, tail, sx * (S.w / 2 - 0.3), S.tl, back - 0.04));
    body.add(box(0.12, 0.1, 0.22, paint, sx * (S.w * 0.43), (S.cabin[0][1] + 0.12), S.cabin[0][0] - 0.25));
  }
  const ex = S.extras;
  if (ex.includes('wing')) {
    const y = topAt(back + 0.2) + (shapeKey === 'hyper' ? 0.3 : 0.38);
    body.add(box(S.w * 0.95, 0.06, 0.42, shapeKey === 'hyper' ? MAT.trim : paint, 0, y, back + 0.3));
    for (const sx of [-0.6, 0.6]) body.add(box(0.06, y - topAt(back + 0.2), 0.16, MAT.trim, sx, (y + topAt(back + 0.2)) / 2, back + 0.32));
  }
  if (ex.includes('roofwing')) body.add(box(S.w * 0.78, 0.06, 0.45, paint, 0, roofY + 0.05, S.cabin[2][0] - 0.1));
  if (ex.includes('ducktail')) body.add(box(S.w * 0.9, 0.1, 0.3, paint, 0, topAt(back) + 0.05, back + 0.2));
  if (ex.includes('scoop')) body.add(box(0.6, 0.16, 0.8, MAT.trim, 0, topAt(1.6) + 0.06, 1.6));
  if (ex.includes('stripes')) for (const sx of [-0.18, 0.18]) { body.add(box(0.18, 0.02, 1.3, MAT.white, sx, topAt(1.6) + 0.01, 1.7)); body.add(box(0.18, 0.02, 0.9, MAT.white, sx, roofY + 0.08, (roofX[0] + roofX[1]) / 2)); }
  if (ex.includes('lightbar')) { body.add(box(S.w * 0.6, 0.12, 0.16, MAT.trim, 0, roofY + 0.14, Math.max(...roofX) - 0.15)); for (let i = -1.5; i <= 1.5; i++) body.add(box(0.16, 0.1, 0.05, MAT.head, i * 0.22, roofY + 0.14, Math.max(...roofX) - 0.06)); }
  if (ex.includes('intakes')) for (const sx of [-1, 1]) body.add(box(0.06, 0.25, 0.8, MAT.trim, sx * S.w / 2, 0.5, -0.6));
  if (ex.includes('rollbar')) { body.add(box(S.w * 0.85, 0.1, 0.1, MAT.trim, 0, 1.85, -1.3)); for (const sx of [-1, 1]) body.add(box(0.1, 0.55, 0.1, MAT.trim, sx * S.w * 0.42, 1.6, -1.3)); }
  if (ex.includes('bullbar')) body.add(box(S.w * 0.8, 0.5, 0.12, MAT.trim, 0, 0.95, front + 0.18));
  if (ex.includes('mudflaps')) for (const sx of [-1, 1]) body.add(box(0.36, 0.3, 0.04, MAT.trim, sx * (S.w / 2 - 0.22), S.wr * 0.7, S.wb[1] - S.wr - 0.08));
  const flames = addFlames(body, S.body[0][1] + 0.12, back - 0.05);
  body.traverse(o => { if (o.isMesh) o.castShadow = true; });
  const wheels = [];
  const tireG = new THREE.CylinderGeometry(S.wr, S.wr, 0.3, 20).rotateZ(Math.PI / 2), rimG = new THREE.CylinderGeometry(S.wr * 0.62, S.wr * 0.62, 0.32, 10).rotateZ(Math.PI / 2);
  for (const z of S.wb) for (const sx of [-1, 1]) {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    const t = new THREE.Mesh(tireG, MAT.tire); t.castShadow = true;
    spin.add(t, new THREE.Mesh(rimG, MAT.rim));
    pivot.add(spin); pivot.position.set(sx * (S.w / 2 - 0.12), S.wr, z); root.add(pivot);
    wheels.push({ pivot, spin, front: z > 0 });
  }
  return { root, body, wheels, tail, flames, setColor: c => paint.color.set(c), S, cockpit: new THREE.Vector3(0, S.cabin[1][1] - 0.15, 0.3) };
}
const makeCar = (key, color) => CARS[key].model ? makeGltfCar(CAR_TPL[CARS[key].model], color) : makeProcCar(CARS[key].shape, color);

/* ============================================================
   PLAYER CAR STATE
   ============================================================ */
const car = {
  key: save.car, spec: CARS[save.car], mesh: null,
  pos: new THREE.Vector3(), yaw: 0, vel: new THREE.Vector2(), vy: 0, yawVel: 0, grounded: true,
  pitch: 0, roll: 0, nos: 1, air: 0, rpm: 900, gear: 1, slip: 0, speed: 0, vf: 0, lastGround: 0, boosting: false,
  waterTime: 0, leanX: 0, leanZ: 0, prevVf: 0, surface: 'road', stuckT: 0, stuckAx: null, stuckAz: 0,
};
const carColor = key => save.colors[key] || CARS[key].color;
// Live reflections: a cube camera at the car renders its real surroundings (terrain, trees, sky, other cars),
// so the paint and glass reflect the scene like a modern racing game instead of a fixed sky picture.
const reflRT = HIGH ? new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType }) : null;
const reflCam = HIGH ? new THREE.CubeCamera(0.6, 3000, reflRT) : null;
if (reflCam) scene.add(reflCam);
function useCarReflections(mesh) {
  if (!reflRT) return;
  const swap = new Map();   // template material -> reflective clone (templates are shared with other players' cars)
  const conv = m => { if (m === contactShadowMat || m.isMeshBasicMaterial || !m.isMeshStandardMaterial) return m;
    if (!swap.has(m)) { const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; c.envMap = reflRT.texture; c.envMapIntensity = Math.max(c.envMapIntensity, 1); swap.set(m, c); } return swap.get(m); };
  mesh.root.traverse(o => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material); });
  const map = m => swap.get(m) || m;
  mesh.tail = map(mesh.tail); if (mesh.heads) mesh.heads = mesh.heads.map(map); if (mesh.paints) mesh.paints = mesh.paints.map(map);
}
let reflFace = -1;
function updateReflections() {
  // One cube face per frame (a full refresh every 6 frames) instead of 6 scene renders at once; the cube cameras
  // only see layer 0, so grass and close-up trees are skipped. Reflections are blurry anyway, so this is invisible.
  if (!reflCam || !car.mesh || window.__noRender) return;
  reflCam.position.set(car.pos.x, car.pos.y + 0.9, car.pos.z);
  const vis = car.mesh.root.visible, sm = renderer.shadowMap.autoUpdate;
  car.mesh.root.visible = false; renderer.shadowMap.autoUpdate = false; points.visible = false;
  if (reflFace < 0) { reflCam.update(renderer, scene); reflFace = 0; }   // first run sets up the cube cameras
  else {
    reflCam.updateMatrixWorld(true);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(reflRT, reflFace); renderer.render(scene, reflCam.children[reflFace]); renderer.setRenderTarget(prev);
    reflFace = (reflFace + 1) % 6;
  }
  car.mesh.root.visible = vis; renderer.shadowMap.autoUpdate = sm; points.visible = true;
  if (reflFace === 0) reflRT.texture.needsPMREMUpdate = true;
}
function buildPlayerCar(key = save.car) {
  if (car.mesh) scene.remove(car.mesh.root);
  car.key = key; car.spec = CARS[key];
  car.mesh = makeCar(key, carColor(key));
  useCarReflections(car.mesh);
  scene.add(car.mesh.root);
  buildVehiclePhysics();
  sendCar();
}
function placeCar(x, z, yaw, y) {
  car.pos.set(x, y ?? groundAt(x, z), z); car.yaw = yaw; car.vel.set(0, 0); car.vy = 0; car.yawVel = 0; car.lastGround = car.pos.y;
  if (chassis) {
    chassis.position.set(x, car.pos.y + Y0 + 0.15, z); chassis.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), yaw);
    chassis.velocity.setZero(); chassis.angularVelocity.setZero(); chassis.force.setZero(); chassis.torque.setZero();
    chassis.wakeUp();
    prevVel.set(0, 0, 0); airT = 0; upsideT = 0;
  }
  // a respawn must not inherit the crash state: clear every timer/watchdog and start in first gear
  car.grounded = true; car.air = 0; car.stuckT = 0; car.stuckAx = null; car.stuckAz = 0; car.waterTime = 0;
  car.gear = 1; car.shiftT = 0; car.rpm = car.idle || 900; car.tcsCut = car.absCut = 0; car.steerSm = 0; car.yawTarget = 0;
  car.spinning = car.locked = car.rev = false;
  camYaw = yaw; camY = car.pos.y + 3;
  camera.position.set(x - Math.sin(yaw) * 5.5, car.pos.y + 1.8, z - Math.cos(yaw) * 5.5);
}
function placeAtHub() { const a = accessRoad.at(0); placeCar(HUB.x - a.tx * 12, HUB.z - a.tz * 12, Math.atan2(a.tx, a.tz)); }
function resetToRoad() {
  let best = null, bd = 1e12;
  for (const r of routes) for (let i = 0; i < r.m; i += 3) { const p = r.pts[i], d = (p.x - car.pos.x) ** 2 + (p.z - car.pos.z) ** 2; if (d < bd) { bd = d; best = { p, t: r.tan[i] }; } }
  if (!best) { placeCar(HUB.x, HUB.z, 0, HUB.y + ROAD_LIFT); return; }   // no route or a NaN body state: fall back to the hub
  let yaw = Math.atan2(best.t.x, best.t.y);
  if (Math.cos(wrapA(yaw - car.yaw)) < 0) yaw += Math.PI;
  placeCar(best.p.x, best.p.z, yaw, best.p.y + ROAD_LIFT);
  if (race) race.lastReset = race.time;
}

/* ============================================================
   INPUT
   ============================================================ */
const keys = {};
const touch = { steer: 0, gas: false, brake: false, hb: false, nos: false, tilt: 0 };
const input = { steer: 0, throttle: 0, brake: 0, hb: false, nos: false };
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.repeat) return;
  if (e.code === 'Escape' || e.code === 'KeyP') { state === 'drive' ? openMenu() : state === 'menu' ? closeMenu() : null; }
  if (state !== 'drive') return;
  if (e.code === 'KeyC') cycleCam();
  if (e.code === 'KeyR') resetToRoad();
  if (e.code === 'KeyX') shift(1);
  if (e.code === 'KeyZ') shift(-1);
  if (e.code === 'KeyE' || e.code === 'Enter') tryStartNearby();
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => keys[e.code] = false);
let padPrev = {};
function readInput(dt) {
  let ks = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  let thr = keys.KeyW || keys.ArrowUp ? 1 : 0, brk = keys.KeyS || keys.ArrowDown ? 1 : 0;
  let hb = !!keys.Space, nos = !!(keys.ShiftLeft || keys.ShiftRight);
  let analog = null;
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const gp of pads) {
    if (!gp) continue;
    const ax = gp.axes[0] || 0; if (Math.abs(ax) > 0.12) analog = ax;
    thr = Math.max(thr, gp.buttons[7]?.value || 0); brk = Math.max(brk, gp.buttons[6]?.value || 0);
    hb = hb || gp.buttons[0]?.pressed || gp.buttons[2]?.pressed; nos = nos || gp.buttons[1]?.pressed || gp.buttons[5]?.pressed;
    const start = gp.buttons[9]?.pressed; if (start && !padPrev.start) state === 'drive' ? openMenu() : state === 'menu' && closeMenu();
    const y = gp.buttons[3]?.pressed; if (y && !padPrev.y && state === 'drive') tryStartNearby();
    const bk = gp.buttons[8]?.pressed; if (bk && !padPrev.bk && state === 'drive') resetToRoad();
    const rb = gp.buttons[4]?.pressed; if (rb && !padPrev.rb && state === 'drive') cycleCam();
    const su = gp.buttons[12]?.pressed; if (su && !padPrev.su && state === 'drive') shift(1);
    const sd = gp.buttons[13]?.pressed; if (sd && !padPrev.sd && state === 'drive') shift(-1);
    padPrev = { start, y, bk, rb, su, sd };
  }
  if (touch.gas) thr = 1; if (touch.brake) brk = 1; if (touch.hb) hb = true; if (touch.nos) nos = true;
  if (save.tilt && isTouch) analog = touch.tilt;
  else if (Math.abs(touch.steer) > 0.02) analog = touch.steer;
  if (analog !== null) input.steer = analog;
  else { const rate = ks === 0 ? 7 : (Math.sign(ks) !== Math.sign(input.steer) ? 9 : 4.5); input.steer = damp(input.steer, ks, rate, dt); }
  input.throttle = thr; input.brake = brk; input.hb = hb; input.nos = nos;
}
// hold-to-press pedal used by the phone controls and the desktop brake/drift buttons
function bindPedal(id, key) {
  const el = $(id); if (!el) return;
  const on = e => { e.preventDefault(); touch[key] = true; el.classList.add('on'); try { el.setPointerCapture(e.pointerId); } catch { } };
  const off = () => { touch[key] = false; el.classList.remove('on'); };
  el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
  el.addEventListener('contextmenu', e => e.preventDefault());
}
function setupTouch() {
  $('touch').classList.remove('hidden');
  const pad = $('steerPad'), knob = $('knob'); let pid = null, cx = 0;
  const upd = (x) => { touch.steer = clamp((x - cx) / 75, -1, 1); knob.style.transform = `translateX(${touch.steer * 70}px)`; };
  pad.addEventListener('pointerdown', e => { pid = e.pointerId; const r = pad.getBoundingClientRect(); cx = r.left + r.width / 2; pad.setPointerCapture(pid); upd(e.clientX); });
  pad.addEventListener('pointermove', e => { if (e.pointerId === pid) upd(e.clientX); });
  const end = e => { if (e.pointerId === pid) { pid = null; touch.steer = 0; knob.style.transform = ''; } };
  pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  bindPedal('tGas', 'gas'); bindPedal('tBrake', 'brake'); bindPedal('tDrift', 'hb'); bindPedal('tNos', 'nos');
}
// always available on desktop: hold with the mouse while steering with the keyboard
bindPedal('hudBrake', 'brake'); bindPedal('hudDrift', 'hb');
addEventListener('deviceorientation', e => {
  if (e.beta == null) return;
  const ang = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
  const v = ang === 90 ? e.beta : (ang === -90 || ang === 270) ? -e.beta : e.gamma;
  touch.tilt = clamp(v / 22, -1, 1);
});
addEventListener('contextmenu', e => e.preventDefault());

/* ============================================================
   AUDIO (synthesized engine, tires, gravel, wind)
   ============================================================ */
let audio = null;
function initAudio() {
  if (audio) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const master = ctx.createGain(); master.gain.value = save.sound ? 0.55 : 0; master.connect(ctx.destination);
    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const noise = () => { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(); return s; };
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; const o2 = ctx.createOscillator(); o2.type = 'square'; const o3 = ctx.createOscillator(); o3.type = 'sawtooth';
    const eg = ctx.createGain(); eg.gain.value = 0.18; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 4;
    const g2 = ctx.createGain(); g2.gain.value = 0.5; const g3 = ctx.createGain(); g3.gain.value = 0.35;
    o1.connect(lp); o2.connect(g2).connect(lp); o3.connect(g3).connect(lp); lp.connect(eg).connect(master); o1.start(); o2.start(); o3.start();
    const tire = noise(), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 6; const tg = ctx.createGain(); tg.gain.value = 0;
    tire.connect(bp).connect(tg).connect(master);
    const wind = noise(), wl = ctx.createBiquadFilter(); wl.type = 'lowpass'; wl.frequency.value = 700; const wg = ctx.createGain(); wg.gain.value = 0;
    wind.connect(wl).connect(wg).connect(master);
    const gravel = noise(), gl = ctx.createBiquadFilter(); gl.type = 'lowpass'; gl.frequency.value = 420; const gg = ctx.createGain(); gg.gain.value = 0;
    gravel.connect(gl).connect(gg).connect(master);
    audio = { ctx, master, o1, o2, o3, lp, eg, tg, wg, gg, bp };
  } catch (e) { console.warn('audio', e); }
}
function thump(strength) {
  if (!audio) return; const { ctx, master } = audio;
  const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(110, ctx.currentTime); o.frequency.exponentialRampToValueAtTime(35, ctx.currentTime + 0.25);
  g.gain.setValueAtTime(clamp(strength, 0.1, 1), ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
  o.connect(g).connect(master); o.start(); o.stop(ctx.currentTime + 0.4);
}
function updateAudio() {
  if (!audio) return; const t = audio.ctx.currentTime, k = 0.05;
  const f = car.rpm / 60 * 2;
  audio.o1.frequency.setTargetAtTime(f, t, k); audio.o2.frequency.setTargetAtTime(f * 0.5, t, k); audio.o3.frequency.setTargetAtTime(f * 1.01, t, k);
  audio.lp.frequency.setTargetAtTime(300 + car.rpm * 0.25 * (0.5 + input.throttle * 0.7), t, k);
  audio.eg.gain.setTargetAtTime(state === 'drive' ? 0.1 + input.throttle * 0.12 : 0.05, t, 0.1);
  const paved = car.surface === 'road';
  audio.tg.gain.setTargetAtTime(car.grounded && paved ? clamp(Math.max((car.slip - 0.15) * 1.2, car.spinning || car.locked ? 0.25 : 0), 0, 0.35) : 0, t, 0.05);
  audio.gg.gain.setTargetAtTime(car.grounded && !paved ? clamp(car.speed / 30, 0, 1) * 0.5 : 0, t, 0.08);
  audio.wg.gain.setTargetAtTime(clamp(car.speed / 90, 0, 1) * 0.35, t, 0.2);
}

/* ============================================================
   PARTICLES (smoke / dust / splash)
   ============================================================ */
const PMAX = HIGH ? 600 : 300;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(PMAX * 3), pCol = new Float32Array(PMAX * 3), pAlpha = new Float32Array(PMAX), pSize = new Float32Array(PMAX);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3)); pGeo.setAttribute('pcolor', new THREE.BufferAttribute(pCol, 3));
pGeo.setAttribute('alpha', new THREE.BufferAttribute(pAlpha, 1)); pGeo.setAttribute('size', new THREE.BufferAttribute(pSize, 1));
const pMat = new THREE.ShaderMaterial({
  uniforms: { scale: { value: innerHeight * renderer.getPixelRatio() / 2 } }, transparent: true, depthWrite: false,
  vertexShader: `attribute float alpha; attribute float size; attribute vec3 pcolor; varying float vA; varying vec3 vC; uniform float scale;
    void main(){ vA=alpha; vC=pcolor; vec4 mv=modelViewMatrix*vec4(position,1.); gl_PointSize=size*scale/-mv.z; gl_Position=projectionMatrix*mv; }`,
  fragmentShader: `varying float vA; varying vec3 vC; void main(){ float d=length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor=vec4(vC, vA*(1.-d*2.)); }`,
});
const points = new THREE.Points(pGeo, pMat); points.frustumCulled = false; scene.add(points);
const parts = Array.from({ length: PMAX }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, s: 1, grow: 1, r: 1, g: 1, b: 1, a: 0.5 }));
let pNext = 0;
function emit(x, y, z, vx, vy, vz, life, size, grow, r, g, b, a) {
  const p = parts[pNext]; pNext = (pNext + 1) % PMAX;
  Object.assign(p, { life, max: life, x, y, z, vx, vy, vz, s: size, grow, r, g, b, a });
}
function updateParticles(dt) {
  for (let i = 0; i < PMAX; i++) {
    const p = parts[i];
    if (p.life > 0) {
      p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vx *= 0.97; p.vz *= 0.97; p.s += p.grow * dt;
      const t = p.life / p.max;
      pPos[i * 3] = p.x; pPos[i * 3 + 1] = p.y; pPos[i * 3 + 2] = p.z; pAlpha[i] = Math.max(0, p.a * t); pSize[i] = p.s;
      pCol[i * 3] = p.r; pCol[i * 3 + 1] = p.g; pCol[i * 3 + 2] = p.b;
    } else pAlpha[i] = 0;
  }
  for (const k of ['position', 'alpha', 'size', 'pcolor']) pGeo.attributes[k].needsUpdate = true;
}

/* ---------- skid marks: dark tyre strips left on tarmac (ring buffer of quads) ---------- */
const SKID_MAX = HIGH ? 4000 : 1500;
const skidPos = new Float32Array(SKID_MAX * 4 * 3), skidA = new Float32Array(SKID_MAX * 4);
const skidGeo = new THREE.BufferGeometry();
skidGeo.setAttribute('position', new THREE.BufferAttribute(skidPos, 3).setUsage(THREE.DynamicDrawUsage));
skidGeo.setAttribute('alpha', new THREE.BufferAttribute(skidA, 1).setUsage(THREE.DynamicDrawUsage));
{ const idx = new Uint32Array(SKID_MAX * 6); for (let q = 0; q < SKID_MAX; q++) idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 1, q * 4 + 3, q * 4 + 2], q * 6); skidGeo.setIndex(new THREE.BufferAttribute(idx, 1)); }
const skidMesh = new THREE.Mesh(skidGeo, new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  vertexShader: 'attribute float alpha; varying float vA; void main() { vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying float vA; void main() { gl_FragColor = vec4(0.03, 0.03, 0.03, vA); }',
}));
skidMesh.frustumCulled = false; skidMesh.renderOrder = 2; scene.add(skidMesh);
let skidNext = 0; const skidLast = [];
function skidMark(i, x, y, z, fx, fz, strength) {
  const last = skidLast[i];
  if (strength <= 0) { skidLast[i] = null; return; }
  const lx = fz * 0.14, lz = -fx * 0.14, a = clamp(strength, 0.15, 0.6);
  const cur = { l: [x + lx, y + 0.035, z + lz], r: [x - lx, y + 0.035, z - lz], a };
  if (!last) { skidLast[i] = cur; return; }
  const d = Math.hypot(x - (last.l[0] + last.r[0]) / 2, z - (last.l[2] + last.r[2]) / 2);
  if (d < 0.35) return;
  if (d < 3) {
    const q = skidNext; skidNext = (skidNext + 1) % SKID_MAX;
    skidPos.set([...last.l, ...last.r, ...cur.l, ...cur.r], q * 12); skidA.set([last.a, last.a, a, a], q * 4);
    skidGeo.attributes.position.needsUpdate = true; skidGeo.attributes.alpha.needsUpdate = true;
  }
  skidLast[i] = cur;
}

/* ============================================================
   PHYSICS
   ============================================================ */
const GRAV = 20;
let shake = 0;
/* ---- vehicle physics: cannon-es RaycastVehicle (MIT) — suspension, tyre friction, weight transfer, rollovers.
        Wheel/suspension setup follows pmndrs/racing-game (MIT). ---- */
// Standard: slightly stronger than real gravity so cars stay planted, as in most racing games.
// Simulation: real gravity, no handling assist; grip comes only from the tyres (Forza's "simulation steering").
const SIM = () => save.driving === 'sim';
let GRAVITY = SIM() ? 9.81 : 12;
const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -GRAVITY, 0) });
world.broadphase = new CANNON.SAPBroadphase(world);
world.defaultContactMaterial.friction = 0.25; world.defaultContactMaterial.restitution = 0.05;
// Terrain contact uses the game's exact ground function (terrain + roads + bridge decks):
// cannon-es heightfield raycasts miss on large grids, so wheel rays are answered analytically.
const groundBody = new CANNON.Body({ mass: 0 }); world.addBody(groundBody);
function groundNormal(x, z, y) {
  const e = 0.6, hx = groundAt(x + e, z, y) - groundAt(x - e, z, y), hz = groundAt(x, z + e, y) - groundAt(x, z - e, y);
  return new CANNON.Vec3(-hx, 2 * e, -hz).unit();
}
world.rayTest = function (from, to, result) {
  // march the suspension ray down to the ground surface, then refine
  const n = 8; let prevT = 0, hitT = -1;
  for (let k = 0; k <= n; k++) {
    const t = k / n, x = from.x + (to.x - from.x) * t, y = from.y + (to.y - from.y) * t, z = from.z + (to.z - from.z) * t;
    if (y <= groundAt(x, z, from.y + 0.5)) { hitT = t; break; } prevT = t;
  }
  if (hitT < 0) return false;
  let lo = prevT, hi = hitT;
  for (let k = 0; k < 8; k++) { const t = (lo + hi) / 2, x = from.x + (to.x - from.x) * t, y = from.y + (to.y - from.y) * t, z = from.z + (to.z - from.z) * t; if (y <= groundAt(x, z, from.y + 0.5)) hi = t; else lo = t; }
  const t = hi, L = from.distanceTo(to);
  result.hasHit = true; result.body = groundBody; result.distance = t * L;
  result.hitPointWorld.set(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t);
  result.hitNormalWorld.copy(groundNormal(result.hitPointWorld.x, result.hitPointWorld.z, from.y + 0.5));
  return true;
};
// body-vs-ground contact for the chassis box corners (rollovers, bottoming out, landing nose-first)
world.addEventListener('postStep', () => {
  if (!chassis || !chassis.userData) return;
  const { corners } = chassis.userData, wp = new CANNON.Vec3(), rel = new CANNON.Vec3(), vp = new CANNON.Vec3();
  let lift = 0;
  for (const c of corners) {
    chassis.pointToWorldFrame(c, wp);
    const g = groundAt(wp.x, wp.z, wp.y + 1);
    if (wp.y >= g) continue;
    lift = Math.max(lift, g - wp.y);
    const nrm = groundNormal(wp.x, wp.z, wp.y + 1);
    wp.vsub(chassis.position, rel); chassis.getVelocityAtWorldPoint(wp, vp);
    const vn = vp.dot(nrm);
    if (vn < 0) {
      const tang = vp.vsub(nrm.scale(vn));
      const imp = nrm.scale(-vn * chassis.mass * 0.25 * 1.1).vadd(tang.scale(-chassis.mass * 0.25 * 0.15));
      chassis.applyImpulse(imp, rel);
    }
  }
  if (lift > 0.03) chassis.position.y += (lift - 0.03) * 0.3;
});
for (const b of bridges) { // bridge decks and railings are solid
  const body = new CANNON.Body({ mass: 0 }), P = b.pts;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], c = P[i + 1], dx = c.x - a.x, dz = c.z - a.z, L = Math.hypot(dx, dz) + 0.1, q = new CANNON.Quaternion();
    q.setFromEuler(-Math.atan2(c.y - a.y, L), Math.atan2(dx, dz), 0, 'YXZ');
    const mid = new CANNON.Vec3((a.x + c.x) / 2, (a.y + c.y) / 2 + ROAD_LIFT - 0.35, (a.z + c.z) / 2);
    body.addShape(new CANNON.Box(new CANNON.Vec3(b.rw + 0.6, 0.35, L / 2)), mid, q);
    for (const s of [-1, 1]) {
      const off = new CANNON.Vec3(s * (b.rw + 0.3), 0.95, 0); q.vmult(off, off);
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.25, 0.6, L / 2)), mid.vadd(off), q);
    }
  }
  world.addBody(body);
}
const AWD = { rally: true, truck: true };
let vehicle = null, chassis = null, Y0 = 0.5;
function buildVehiclePhysics() {
  if (vehicle) { vehicle.removeFromWorld(world); world.removeBody(chassis); }
  const m = car.mesh, S = car.spec, wb = m.wheels.map(w => w.pivot.position.clone());
  const halfW = Math.max(...wb.map(p => Math.abs(p.x))), front = Math.max(...wb.map(p => p.z)), back = Math.min(...wb.map(p => p.z)), wr = m.S.wr;
  const mass = S.shape === 'rally' ? 1900 : S.shape === 'hyper' ? 1400 : 1550;
  chassis = new CANNON.Body({ mass, angularDamping: 0.5, linearDamping: 0.0 });
  const he = new CANNON.Vec3(halfW, 0.3, (front - back) / 2 + 0.45), co = new CANNON.Vec3(0, 0.36, (front + back) / 2);
  chassis.addShape(new CANNON.Box(he), co);
  // a real car's mass sits in the engine, axles and doors, not a uniform box: more rotational inertia = calmer, heavier feel
  chassis.inertia.x *= 1.8; chassis.inertia.y *= 1.6; chassis.inertia.z *= 1.8;
  chassis.invInertia.set(1 / chassis.inertia.x, 1 / chassis.inertia.y, 1 / chassis.inertia.z); chassis.updateInertiaWorld(true);
  chassis.userData = { corners: [] };
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) chassis.userData.corners.push(new CANNON.Vec3(co.x + sx * he.x, co.y + sy * he.y, co.z + sz * he.z));
  vehicle = new CANNON.RaycastVehicle({ chassisBody: chassis, indexRightAxis: 0, indexUpAxis: 1, indexForwardAxis: 2 });
  const rest = S.shape === 'rally' ? 0.42 : 0.3, k = (S.shape === 'rally' ? 30 : 42) * (SIM() ? 1.15 : 1), sag = GRAVITY / (4 * k);
  for (const p of wb) vehicle.addWheel({
    radius: wr, directionLocal: new CANNON.Vec3(0, -1, 0), axleLocal: new CANNON.Vec3(1, 0, 0),
    chassisConnectionPointLocal: new CANNON.Vec3(p.x, p.y - Y0 + rest - sag, p.z),
    suspensionStiffness: k, suspensionRestLength: rest, maxSuspensionTravel: rest * 0.9, maxSuspensionForce: 1e6,
    dampingRelaxation: 3.4, dampingCompression: 4.6, frictionSlip: 2.2, rollInfluence: 0.03,
    // cannon-es divides the tyre impulses by these: Standard keeps the arcade 3× sideways grip, Simulation uses a true
    // friction circle (side and drive/brake forces share one μ·load limit)
    sideAcceleration: SIM() ? 1 : 3, forwardAcceleration: SIM() ? 0.5 : 1, useCustomSlidingRotationalSpeed: true, customSlidingRotationalSpeed: -30, isFrontWheel: p.z > 0,
  });
  vehicle.addToWorld(world);
  // engine power from the car's top speed (aero drag balances power at v_top)
  const vtop = S.top / 3.6; car.CdA = 0.72; car.ClA = S.shape === 'hyper' ? 1.6 : S.model ? 0.9 : 0.35;
  car.power = 0.5 * 1.2 * car.CdA * vtop ** 3 + 0.015 * mass * 9.81 * vtop;
  car.fmax = mass * S.accel * 0.75; car.mass = mass; car.awd = S.awd ?? !!AWD[S.shape];
  // drivetrain: 6-speed box, final drive chosen so top gear tops out just under the redline at top speed
  car.redline = S.shape === 'hyper' ? 8600 : S.shape === 'rally' ? 7200 : S.shape === 'coupe' ? 8000 : 7600;
  car.idle = 850;
  car.ratios = S.shape === 'rally' ? [3.6, 2.4, 1.75, 1.35, 1.08, 0.9] : [3.3, 2.25, 1.68, 1.32, 1.07, 0.87];
  car.final = car.redline * 0.97 * Math.PI / 30 * wr / (car.ratios[5] * vtop);
  car.wr = wr; car.gear = 1; car.shiftT = 0; car.rpm = car.idle;
  car.power *= 1.05;   // the power curve peaks just below the redline
}
// normalised engine power curve (x = rpm / redline): peak at 88 %, gentle fall-off to the limiter
const powerCurve = x => x < 0.88 ? Math.max(0.12, 1 - ((0.88 - x) / 0.88) ** 2 * 0.9) : 1 - (x - 0.88) * 0.6;
const engineRpm = (v, g) => Math.abs(v) / car.wr * 30 / Math.PI * car.ratios[g - 1] * car.final;
function shift(dir) {
  if (save.gearbox !== 'manual' || car.gear < 1) return;
  const g = clamp(car.gear + dir, 1, 6); if (g === car.gear) return;
  if (dir < 0 && engineRpm(car.vf, g) > car.redline * 1.02) { popup('Over-rev protected', 'red'); return; }
  car.gear = g; car.shiftT = 0.12;
}
function applyDrivingModel() {
  GRAVITY = SIM() ? 9.81 : 12; world.gravity.set(0, -GRAVITY, 0);
  const x = chassis.position.x, z = chassis.position.z, yaw = car.yaw;
  buildVehiclePhysics(); placeCar(x, z, yaw);
}
world.addEventListener('preStep', () => {   // handling assist + aerodynamics
  if (!chassis) return;
  if (car.assist && !SIM()) {
    const h = world.dt, up = chassis.quaternion.vmult(new CANNON.Vec3(0, 1, 0)), w = chassis.angularVelocity;
    // yaw rate toward the requested rate (old controller: damp(yawVel, target, 9))
    const cur = w.dot(up), dw = (car.yawTarget - cur) * (1 - Math.exp(-9 * h));
    w.x += up.x * dw; w.y += up.y * dw; w.z += up.z * dw;
    // sideways velocity bleeds off with tyre grip (old controller: vl *= exp(-grip*dt)); handbrake lets it slide
    const right = chassis.quaternion.vmult(new CANNON.Vec3(1, 0, 0)), v = chassis.velocity, vl = v.dot(right);
    const k = vl * (1 - Math.exp(-car.latGrip * h));
    v.x -= right.x * k; v.y -= right.y * k; v.z -= right.z * k;
  }
  if (car.assist) {   // anti-roll bars: keep the body level-ish in fast corners (both models)
    const h = world.dt, w = chassis.angularVelocity;
    const fwd = chassis.quaternion.vmult(new CANNON.Vec3(0, 0, 1)), roll = w.dot(fwd) * (1 - Math.exp(-(SIM() ? 2.5 : 4) * h));
    w.x -= fwd.x * roll; w.y -= fwd.y * roll; w.z -= fwd.z * roll;
  }
  const v = chassis.velocity, sp = v.length(); if (sp < 0.5) return;
  const kd = 0.5 * 1.2 * car.CdA * sp;
  chassis.applyForce(new CANNON.Vec3(-v.x * kd, -v.y * kd, -v.z * kd));   // at centre of mass
  const up = chassis.quaternion.vmult(new CANNON.Vec3(0, 1, 0));
  chassis.applyForce(up.scale(-0.5 * 1.2 * car.ClA * sp * sp));
});
const _q = new THREE.Quaternion(), _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _vel = new THREE.Vector3();
let airT = 0, prevVel = new THREE.Vector3(), upsideT = 0;
function updateCar(dt, locked) {
  const S = car.spec, m = car.mesh, nW = vehicle.wheelInfos.length;
  // A NaN can sneak in from an extreme collision; it would poison every comparison below (and resetToRoad's
  // nearest-point search), freezing the car for good. Catch it and respawn instead.
  const P = chassis.position, V = chassis.velocity;
  if (!Number.isFinite(P.x + P.y + P.z + V.x + V.y + V.z)) { popup('Car recovered', ''); resetToRoad(); return; }
  _q.set(chassis.quaternion.x, chassis.quaternion.y, chassis.quaternion.z, chassis.quaternion.w);
  _fwd.set(0, 0, 1).applyQuaternion(_q); _up.set(0, 1, 0).applyQuaternion(_q);
  _vel.set(chassis.velocity.x, chassis.velocity.y, chassis.velocity.z);
  const vf = _vel.dot(_fwd), sp = _vel.length();
  // surface under the car
  const px = chassis.position.x, pz = chassis.position.z, gh = heightAt(px, pz), red = roadEdgeDist(px, pz);
  const deck = bridgeAt(px, pz), onDeck = deck && deck.d < deck.b.rw + 0.6 && chassis.position.y > deck.y - 2;
  let surface = onDeck ? 'road' : red < 0.8 ? (pavedAt(px, pz) ? 'road' : 'dirt') : 'grass';
  car.surface = surface;
  const inWater = gh < WATER + 0.1 && !onDeck, o = S.offroad;
  // tyre friction coefficient: Standard is generous (the assist does the rest); Simulation uses road-tyre values (~1.0–1.45 g)
  let grip = SIM() ? 1 + (S.grip - 6.4) / 3.1 * 0.45 : S.grip / 8.6 * 2.6, accS = 1;
  if (surface === 'dirt') { grip *= 0.62 + 0.3 * o; accS = 0.8 + 0.2 * o; }
  if (surface === 'grass') { grip *= 0.5 + 0.35 * o; accS = 0.65 + 0.35 * o; }
  if (inWater) { grip *= 0.5; accS *= 0.4; }
  const thr = locked ? 0 : input.throttle, brk = locked ? 0 : input.brake, hb = locked ? true : input.hb;
  const contacts = vehicle.wheelInfos.filter(w => w.raycastResult.hasHit).length;
  car.grounded = contacts >= 2;
  car.boosting = !locked && input.nos && car.nos > 0.01 && thr > 0.1 && car.grounded;
  if (car.boosting) car.nos = Math.max(0, car.nos - dt * 0.2); else car.nos = Math.min(1, car.nos + dt * 0.025);
  // ---- drivetrain: engine power curve through a 6-speed gearbox (automatic or manual) with clutch, limiter and engine braking
  const manual = save.gearbox === 'manual';
  let gear = clamp(car.gear || 1, 1, 6);
  car.shiftT = Math.max(0, car.shiftT - dt);
  if (!manual && car.shiftT <= 0) {
    const up = thr > 0.6 ? 0.95 : 0.78, down = thr > 0.8 ? 0.7 : brk > 0 ? 0.6 : 0.42;
    if (gear < 6 && vf > 1 && engineRpm(vf, gear) > car.redline * up) { gear++; car.shiftT = 0.14; }
    else if (gear > 1 && engineRpm(vf, gear - 1) < car.redline * down) { gear--; car.shiftT = 0.08; }
  }
  car.gear = gear;
  const wheelRpm = engineRpm(vf, gear), launch = thr > 0 ? lerp(car.idle * 1.4, car.redline * 0.55, thr) : car.idle;
  let rpmT = Math.max(wheelRpm, launch);   // below the launch rpm the clutch slips
  const limiter = wheelRpm >= car.redline * 0.995;
  if (!car.grounded && thr > 0) rpmT = car.redline;
  const xr = clamp(rpmT / car.redline, 0, 1);
  // wheel slip from the previous physics step (cannon skidInfo: 1 = full grip, < 1 = sliding)
  let drivenSkid = 1, frontSkid = 1;
  for (const w of vehicle.wheelInfos) { if (!w.raycastResult.hasHit) continue; if (w.isFrontWheel) frontSkid = Math.min(frontSkid, w.skidInfo); if (car.awd || !w.isFrontWheel) drivenSkid = Math.min(drivenSkid, w.skidInfo); }
  let drive = 0;
  if (thr > 0 && brk < 0.1 && !(brk > 0 && vf < 1)) {
    drive = limiter ? 0 : Math.min(car.fmax, car.power * powerCurve(xr) * (car.boosting ? 1.6 : 1) / Math.max(sp, 3)) * thr * accS * (car.shiftT > 0 ? 0.25 : 1);
  } else if (brk > 0 && vf < 1) drive = -car.fmax * 0.45 * brk;   // brake pedal at rest = reverse
  else if (vf > 2 && car.grounded) drive = -car.mass * (0.25 + 1.1 * xr) * car.ratios[gear - 1] / car.ratios[0] * 0.6;   // engine braking
  // traction control: cut power while the driven wheels spin
  car.tcsOn = !SIM() && save.tcs && drive > 0 && car.grounded && drivenSkid < 0.8;
  car.tcsCut = damp(car.tcsCut || 0, car.tcsOn ? 0.6 : 0, 18, dt);
  if (drive > 0) drive *= 1 - car.tcsCut;
  // brakes with ABS: release pressure when the front wheels start to lock
  let brakeF = brk > 0 && vf > 1 ? 72 * brk * (save.abs ? 1 : 1.2) : 0;
  car.absOn = !SIM() && save.abs && brakeF > 0 && sp > 3 && frontSkid < 0.85;
  car.absCut = damp(car.absCut || 0, car.absOn ? 0.45 : 0, 25, dt);
  brakeF *= 1 - car.absCut;
  car.locked = !SIM() && !save.abs && brakeF > 0 && frontSkid < 0.7 && sp > 3;
  const idleHold = !thr && !brk && sp < 1.2 ? 12 : 0;
  const slipAng = sp > 4 ? Math.atan2(_vel.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(_q)), Math.abs(vf)) : 0;
  const asp = Math.abs(vf), wbase = Math.abs(m.S.wb[0] - m.S.wb[1]) || 2.7;
  const sliding = car.slip > 0.25;
  // Real-game braking: at speed, braking while steering shifts weight to the front and lets the rear step
  // out (trail braking). The handbrake locks the rears for an even sharper slide. Both fade in with speed
  // and scale with the car's drift stat, so every car can drift without wheelspin-only arcade grip.
  const steerIn = clamp(Math.abs(input.steer), 0, 1);
  const brakeDrift = brk > 0.1 && asp > 5 && steerIn > 0.12
    ? clamp((brk - 0.1) / 0.9, 0, 1) * clamp((asp - 5) / 12, 0, 1) * steerIn * (0.3 + S.drift * 0.55) : 0;
  const handDrift = hb && asp > 3 ? clamp((asp - 3) / 7, 0, 1) : 0;
  let steer;
  if (SIM()) {
    // Simulation: the stick turns the front wheels. Lock is limited with speed to roughly what the tyres can hold
    // (like Forza's simulation steering with a pad), but you can always counter-steer as far as the slide needs.
    const aMax = grip * GRAVITY * 1.3 + car.ClA * 0.6 * asp * asp / car.mass * grip;
    let lim = Math.min(0.6, Math.atan(wbase * aMax / Math.max(asp * asp, 1)));
    if (Math.sign(-input.steer) === Math.sign(slipAng) || Math.abs(slipAng) > 0.12) lim = Math.max(lim, Math.min(0.6, Math.abs(slipAng) + 0.08));
    car.steerSm = damp(car.steerSm || 0, locked ? 0 : -input.steer * lim, 12, dt);
    steer = car.steerSm;
    car.assist = car.grounded && !locked && !inWater;
  } else {
    // Standard: the stick asks for a yaw RATE, which the assist in preStep blends the chassis toward; the wheels are
    // steered to the matching kinematic angle so the tyre forces agree. Suspension, weight transfer, bumps and
    // rollovers still come from cannon-es.
    let yawT = locked ? 0 : -input.steer * S.steer * 2.0 / (1 + asp / 24) * clamp(asp / 3.5, 0, 1) * (vf >= 0 ? 1 : -1);
    const yawBoost = Math.max(handDrift * (0.3 + S.drift * 0.5), brakeDrift * (0.2 + S.drift * 0.3));
    if (yawBoost > 0.01) yawT *= 1 + yawBoost; else if (sliding) yawT *= 1 + S.drift * 0.35;
    if (car.locked) yawT *= 0.3;   // locked front wheels cannot steer
    car.yawTarget = yawT;
    let latMul = thr > 0.5 && sliding ? 1 - S.drift * 0.45 : 1;
    if (handDrift > 0) latMul = Math.min(latMul, lerp(1, clamp(0.22 - S.drift * 0.1, 0.1, 0.22), handDrift));
    if (brakeDrift > 0) latMul = Math.min(latMul, clamp(1 - brakeDrift * 1.9, 0.03, 1));
    car.latGrip = latMul * S.grip * (grip / (S.grip / 8.6 * 2.6));
    car.assist = car.grounded && !locked && !inWater;
    // cannon: positive steering = left. Visual/tyre angle from yaw rate = v·tan(δ)/L
    car.steerSm = damp(car.steerSm || 0, clamp(Math.atan(yawT * wbase / Math.max(asp, 4)), -0.6, 0.6) * (vf >= 0 ? 1 : -1), 10, dt);
    steer = car.steerSm;
  }
  // Per-wheel tyre limits. cannon-es lets a wheel push or brake with twice its sideways grip, so tyres never spin
  // or lock. In Simulation each wheel's drive and brake force is checked against μ·load (load = its suspension
  // force): past the limit the wheel spins up or locks, slides at lower (kinetic) grip and loses cornering grip.
  // TCS and ABS hold the force just under the limit instead.
  const H = 1 / 120;   // physics sub-step: setBrake takes an impulse per sub-step
  if (SIM()) { car.tcsOn = false; car.absOn = false; car.locked = false; }
  car.spinning = false;
  for (let i = 0; i < nW; i++) {
    const w = vehicle.wheelInfos[i], rear = !w.isFrontWheel;
    let fs = grip;
    if (rear && handDrift > 0) fs *= lerp(1, clamp(0.45 - S.drift * 0.1, 0.2, 0.45), handDrift);
    if (rear && brakeDrift > 0) fs *= 1 - brakeDrift * (SIM() ? 0.85 : 0.7);
    if (!SIM() && rear && thr > 0.5 && sp < 25) fs *= 1 - S.drift * 0.15;
    const driven = car.awd ? 0.25 : rear ? 0.5 : 0;
    let F = drive * driven, B = brakeF * (w.isFrontWheel ? 0.6 : 0.4);
    w.spin = w.lock = false;
    if (SIM() && w.raycastResult.hasHit) {
      const limit = fs * Math.max(w.suspensionForce, 0);
      if (Math.abs(F) > limit) {
        if (save.tcs && F > 0) { F = limit * 0.97; car.tcsOn = true; }
        else { F = Math.sign(F) * limit * 0.8; fs *= 0.55; w.spin = true; car.spinning = true; }
      }
      if (B / H > limit && sp > 1.5) {
        if (save.abs) { B = limit * 0.97 * H * (frame % 4 ? 1 : 0.8); car.absOn = true; }
        else { B = limit * 0.8 * H; fs *= 0.3; w.lock = true; if (w.isFrontWheel) car.locked = true; }
      }
    }
    w.frictionSlip = fs;
    vehicle.applyEngineForce(-F, i);
    vehicle.setBrake((rear && hb ? 30 : 0) + (rear ? 16 * brakeDrift : 0) + B + idleHold, i);
    if (w.isFrontWheel) vehicle.setSteeringValue(steer, i);
  }
  // write back game state used by camera / HUD / events
  car.root = car.root || new THREE.Vector3();
  const down = new THREE.Vector3(0, -Y0, 0).applyQuaternion(_q);
  car.pos.set(chassis.position.x + down.x, chassis.position.y + down.y, chassis.position.z + down.z);
  car.yaw = Math.atan2(_fwd.x, _fwd.z); car.vel.set(_vel.x, _vel.z); car.vy = _vel.y; car.yawVel = chassis.angularVelocity.y;
  car.vf = vf; car.speed = Math.hypot(_vel.x, _vel.z); car.slip = car.grounded && sp > 6 ? Math.abs(slipAng) : 0;
  // airtime, landings, crashes
  if (contacts === 0) airT += dt; else { if (airT > 0.35) onLanding(airT); airT = 0; }
  car.air = airT;
  const dv = _vel.distanceTo(prevVel); prevVel.copy(_vel);
  if (dv > 9 * 60 * dt && dv > 6) { shake = Math.min(1, dv / 20); thump(dv / 20); if (dv > 10) skillCrash(); }
  // flipped over → auto-recover like Forza's rewind/reset. 0.45 still catches a car resting on a door or a
  // roof, and a slow slide while on its side no longer waits for the speed to drop under 3 m/s first.
  if (_up.y < 0.45 && sp < 5) { upsideT += dt; if (upsideT > 1.5) { upsideT = 0; popup('Car recovered', ''); resetToRoad(); } } else upsideT = 0;
  // Pinned? Judge by distance actually travelled, not by instantaneous speed: when the car is wedged against a
  // wall, bank, kerb or tree the suspension keeps rocking it, so the speed creeps back over the old 1.2 m/s limit
  // and cleared the timer forever — the car looked frozen. Real movement (2 m) clears the watchdog, so a slow
  // climb, a long slide or a burnout with the handbrake held never trips it.
  if (!locked && !hb && (thr > 0.1 || brk > 0.1)) {
    if (car.stuckAx == null) { car.stuckAx = car.pos.x; car.stuckAz = car.pos.z; car.stuckT = 0; }
    car.stuckT += dt;
    if (Math.hypot(car.pos.x - car.stuckAx, car.pos.z - car.stuckAz) > 2) { car.stuckAx = car.pos.x; car.stuckAz = car.pos.z; car.stuckT = 0; }
    else if (car.stuckT > 3) { popup('Stuck — back to the road', ''); resetToRoad(); }
  } else { car.stuckT = 0; car.stuckAx = null; }
  if (gh < WATER - 1.3 && car.pos.y < WATER + 0.3) { car.waterTime += dt; if (car.waterTime > 1.0) { car.waterTime = 0; popup('SPLASH! Respawning', 'blue'); resetToRoad(); skillCrash(); } }
  else car.waterTime = 0;
  const lim = HALF - 40;
  if (Math.abs(chassis.position.x) > lim) { chassis.position.x = Math.sign(chassis.position.x) * lim; chassis.velocity.x *= -0.3; }
  if (Math.abs(chassis.position.z) > lim) { chassis.position.z = Math.sign(chassis.position.z) * lim; chassis.velocity.z *= -0.3; }
  // rpm for audio and HUD (limiter bounce, free revs in the air, reverse whine)
  car.rev = vf < -0.5;
  if (car.rev) rpmT = car.idle + Math.abs(vf) * 260;
  if (limiter && thr > 0) rpmT = car.redline * (frame % 6 < 3 ? 1 : 0.95);
  if (car.slip > 0.4 && thr && !SIM()) rpmT = Math.max(rpmT, car.redline * 0.8);
  car.rpm = damp(car.rpm, rpmT, car.shiftT > 0 ? 25 : 14, dt);
  m.flames.forEach(f => { f.visible = car.boosting; if (car.boosting) f.scale.set(1, 1, 0.7 + Math.random() * 0.8); });
  m.tail.emissiveIntensity = brk > 0 && vf > 0 ? 4 : 0.6 + nightF * 1.4;
  // tyre smoke / dust / splash from the rear contact points
  for (let i = 0; i < nW; i++) {
    const w = vehicle.wheelInfos[i], hp = w.raycastResult.hitPointWorld;
    const marking = w.raycastResult.hasHit && surface === 'road' && (car.speed > 3 || w.spin) && (car.slip > 0.22 || w.skidInfo < 0.75 || w.spin || w.lock);
    skidMark(i, hp.x, hp.y, hp.z, _fwd.x, _fwd.z, marking ? Math.max(car.slip, 1 - w.skidInfo, w.spin || w.lock ? 0.45 : 0) : 0);
  }
  if (car.grounded && (car.speed > 3 || car.spinning)) for (let i = 0; i < nW; i++) {
    const w = vehicle.wheelInfos[i]; if ((w.isFrontWheel && !w.lock && !w.spin) || !w.raycastResult.hasHit) continue;
    const hp = w.raycastResult.hitPointWorld, wx = hp.x, wz = hp.z, wy = hp.y;
    if (inWater && Math.random() < 0.7) emit(wx, WATER + 0.2, wz, (Math.random() - 0.5) * 4 + car.vel.x * 0.2, 3 + Math.random() * 3, (Math.random() - 0.5) * 4 + car.vel.y * 0.2, 0.7, 0.6, 1.5, 0.9, 0.95, 1, 0.6);
    else if (surface === 'road' && (car.slip > 0.2 || w.skidInfo < 0.7 || w.spin || w.lock) && Math.random() < 0.8) emit(wx, wy + 0.3, wz, (Math.random() - 0.5) * 2, 0.8 + Math.random(), (Math.random() - 0.5) * 2, 1.6, 1.2, 3.2, 0.92, 0.92, 0.94, 0.4);
    else if (surface !== 'road' && car.speed > 6 && Math.random() < (surface === 'dirt' ? 0.8 : 0.45)) emit(wx, wy + 0.3, wz, (Math.random() - 0.5) * 2, 0.6 + Math.random(), (Math.random() - 0.5) * 2, surface === 'dirt' ? 2.2 : 1.2, 1.2, surface === 'dirt' ? 4 : 2.5, 0.66, 0.56, 0.42, 0.45);
  }
}
const _n = new THREE.Vector2();
let collided = false;
function collide() {
  // read the post-step state, push out of trees/buildings/rivals, write back only on contact
  const dn = new CANNON.Vec3(0, -Y0, 0); chassis.quaternion.vmult(dn, dn);
  car.pos.set(chassis.position.x + dn.x, chassis.position.y + dn.y, chassis.position.z + dn.z);
  car.vel.set(chassis.velocity.x, chassis.velocity.z);
  car._cx = car.pos.x; car._cz = car.pos.z; collided = false;
  const bx = Math.floor(car.pos.x / BUCKET), bz = Math.floor(car.pos.z / BUCKET), R = 1.7;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const list = buckets.get((bx + dx) + ',' + (bz + dz)); if (!list) continue;
    for (const o of list) hitCircle(o.x, o.z, o.r + R, null);
  }
  if (race && race.rivals) for (const r of race.rivals) if (Math.abs(r.y - car.pos.y) < 3) hitCircle(r.x, r.z, 3.3, r);
  for (const r of remotes.values()) if (r.mesh.root.visible && Math.abs(r.y - car.pos.y) < 3) hitCircle(r.x, r.z, 3.3, r);
  if (!collided) return;
  chassis.position.x += car.pos.x - car._cx; chassis.position.z += car.pos.z - car._cz;
  chassis.velocity.x = car.vel.x; chassis.velocity.z = car.vel.y;
}
function hitCircle(ox, oz, minD, rival) {
  const dx = car.pos.x - ox, dz = car.pos.z - oz, d2 = dx * dx + dz * dz;
  if (d2 >= minD * minD || d2 < 1e-6) return;
  const d = Math.sqrt(d2); _n.set(dx / d, dz / d); collided = true;
  car.pos.x += _n.x * (minD - d); car.pos.z += _n.y * (minD - d);
  let vn = car.vel.x * _n.x + car.vel.y * _n.y;
  if (rival) vn -= (rival.vx * _n.x + rival.vz * _n.y);
  if (vn < 0) {
    const k = rival ? 1.2 : 1.5;
    car.vel.x -= _n.x * vn * k; car.vel.y -= _n.y * vn * k;
    if (rival) rival.v *= 0.97;
    const hit = -vn;
    if (hit > 5) { car.vel.multiplyScalar(rival ? 0.92 : 0.6); shake = Math.min(1, hit / 25); thump(hit / 25); if (hit > 8) skillCrash(); }
  }
}

/* ============================================================
   CAMERA
   ============================================================ */
let camMode = 0, camYaw = 0, camY = 0, garageAng = 0;
function cycleCam() { camMode = (camMode + 1) % 3; orbit.yaw = orbit.pitch = 0; }
// Look around the car with the mouse (just move it) or by dragging on a touch screen; the wheel zooms.
// Parked, the view stays where you leave it; driving, it eases back behind the car after 1.5 s.
const orbit = { yaw: 0, pitch: 0, zoom: 1, idle: 99 };
{
  const last = new Map();
  canvas.addEventListener('pointerdown', e => last.set(e.pointerId, [e.clientX, e.clientY]));
  addEventListener('pointerup', e => last.delete(e.pointerId)); addEventListener('pointercancel', e => last.delete(e.pointerId));
  canvas.addEventListener('pointermove', e => {
    if (state !== 'drive' && state !== 'garage' && state !== 'results') return;
    let dx = e.movementX, dy = e.movementY;
    if (e.pointerType !== 'mouse') {   // touch: only while dragging on the open scene
      const p = last.get(e.pointerId); if (!p) return; dx = e.clientX - p[0]; dy = e.clientY - p[1]; last.set(e.pointerId, [e.clientX, e.clientY]);
    }
    if (!dx && !dy) return;
    orbit.yaw = wrapA(orbit.yaw - dx * 0.006); orbit.pitch = clamp(orbit.pitch + dy * 0.004, -0.12, 1.2); orbit.idle = 0;
  });
  canvas.addEventListener('wheel', e => { if (state === 'drive' || state === 'garage') { orbit.zoom = clamp(orbit.zoom * (1 + e.deltaY * 0.001), 0.55, 2.6); e.preventDefault(); } }, { passive: false });
}
const _look = new THREE.Vector3();
function updateCamera(dt) {
  if (window.__freeCam) { const f = window.__freeCam; camera.position.set(...f.pos); camera.lookAt(...f.look); if (camera.fov !== 55) { camera.fov = 55; camera.updateProjectionMatrix(); } return; }
  orbit.idle += dt;
  if (state === 'garage') {
    garageAng += orbit.idle > 4 ? dt * 0.35 : 0;
    const ga = garageAng + orbit.yaw, gd = 7.5 * orbit.zoom, gp = 0.25 + orbit.pitch;
    camera.position.set(car.pos.x + Math.sin(ga) * gd * Math.cos(gp), car.pos.y + 0.7 + Math.sin(gp) * gd, car.pos.z + Math.cos(ga) * gd * Math.cos(gp));
    camera.lookAt(car.pos.x, car.pos.y + 0.7, car.pos.z);
    if (camera.fov !== 50) { camera.fov = 50; camera.updateProjectionMatrix(); }
    return;
  }
  const sp = car.speed, fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
  if (orbit.idle > 1.5 && sp > 2.5) {   // ease back behind the car once you drive on
    const k = 1 - Math.exp(-dt * 3); orbit.yaw -= orbit.yaw * k; orbit.pitch -= orbit.pitch * k;
  }
  const oy = orbit.yaw, op = orbit.pitch, looking = Math.min(1, Math.abs(oy) / 0.5 + Math.abs(op) / 0.4);
  if (camMode === 2) {
    car.mesh.root.updateMatrixWorld();
    const p = car.mesh.cockpit.clone().applyMatrix4(car.mesh.root.matrixWorld);
    camera.position.copy(p);
    _look.set(car.mesh.cockpit.x + Math.sin(-oy) * 20, car.mesh.cockpit.y - 0.2 - op * 14, Math.cos(oy) * 20).applyMatrix4(car.mesh.root.matrixWorld);
    camera.lookAt(_look);
  } else {
    let target = car.yaw;
    if (sp > 8 && car.vf > 0) { const vy = Math.atan2(car.vel.x, car.vel.y); target = car.yaw + wrapA(vy - car.yaw) * 0.55; }
    camYaw += wrapA(target - camYaw) * (1 - Math.exp(-dt * (camMode ? 3.5 : 5)));
    // near chase cam sits low and close like Forza's; far cam (C) is the old wide view
    const dist = (camMode ? 9.5 + sp * 0.035 : 5.4 + sp * 0.02) * orbit.zoom, hgt = camMode ? 3.4 : 1.65;
    const yaw = camYaw + oy, hd = dist * Math.cos(op);
    const cx = car.pos.x - Math.sin(yaw) * hd, cz = car.pos.z - Math.cos(yaw) * hd;
    camY = damp(camY, car.pos.y + hgt * (1 - looking * 0.45) + Math.sin(op) * dist, looking > 0.05 ? 20 : 7, dt);
    camY = Math.max(camY, groundAt(cx, cz, car.pos.y + 2) + (looking > 0.05 ? 0.35 : 1.2), WATER + 1);
    camera.position.set(cx, camY, cz);
    // looking around: aim at the car itself instead of the road ahead
    _look.set(car.pos.x + fx * 3 * (1 - looking), car.pos.y + lerp(camMode ? 1.2 : 0.8, 0.7, looking), car.pos.z + fz * 3 * (1 - looking));
    camera.lookAt(_look);
  }
  if (shake > 0) { camera.position.x += (Math.random() - 0.5) * shake * 0.5; camera.position.y += (Math.random() - 0.5) * shake * 0.5; shake = Math.max(0, shake - dt * 2.5); }
  if (sp > 60) { const k = (sp - 60) / 60 * 0.03; camera.position.x += (Math.random() - 0.5) * k; camera.position.y += (Math.random() - 0.5) * k; }
  const fov = (camMode === 2 ? 62 : 56) + Math.min(sp * 0.2, 18) + (car.boosting ? 7 : 0);
  const nf = damp(camera.fov, fov, 4, dt);
  if (Math.abs(nf - camera.fov) > 0.01) { camera.fov = nf; camera.updateProjectionMatrix(); }
}

/* ============================================================
   SKILLS
   ============================================================ */
const skill = { chain: 0, mult: 1, time: 0, idle: 99, label: '' };
function addSkill(label, pts) {
  if (state !== 'drive') return;
  skill.chain += pts; skill.idle = 0; skill.label = label;
  if (driftZone.active && label === 'DRIFT') driftZone.score += pts;
}
function bankSkill() {
  if (skill.chain > 50) {
    const total = Math.round(skill.chain * skill.mult);
    save.credits += Math.round(total / 6); persist();
    car.nos = Math.min(1, car.nos + total / 4000);
    popup(`+${fmt(total)} SKILL${skill.mult > 1 ? ' ×' + skill.mult : ''}`, 'gold');
  }
  skill.chain = 0; skill.mult = 1; skill.time = 0;
}
function skillCrash() {
  if (skill.chain > 50) popup('CRASH — chain lost', 'red');
  skill.chain = 0; skill.mult = 1; skill.time = 0; skill.idle = 99;
}
function onLanding(air) { const pts = Math.round(air * 350 + car.speed * air * 6); addSkill('AIR', pts); popup(`AIR ${air.toFixed(1)}s  +${fmt(pts)}`, 'blue'); }
function updateSkills(dt) {
  if (car.grounded && car.speed > 11 && car.slip > 0.2 && car.slip < 1.5) addSkill('DRIFT', car.slip * car.speed * dt * 10);
  if (car.speed * 3.6 > 220) addSkill('SPEED', dt * 40);
  if (!car.grounded) skill.idle = 0;
  skill.idle += dt;
  if (skill.chain > 0) {
    skill.time += dt;
    skill.mult = Math.min(5, 1 + Math.floor(skill.time / 2.5));
    if (skill.idle > 1.8) bankSkill();
  }
}

/* ============================================================
   EVENTS on real roads
   ============================================================ */
const unpaved = routes.filter(r => !r.paved).sort((a, b) => b.len - a.len);
const rallyRoute = unpaved.find(r => /coast/i.test(r.name)) || unpaved[0];
const EVENTS = [
  { id: 'hwy1', name: 'Highway 1 Sprint', type: 'route', route: mainRoad, reward: 7000, desc: `${(mainRoad.len / 1000).toFixed(1)} km of ${mainRoad.name} · over Bixby Creek Bridge · 5 rivals` },
  { id: 'coast', name: 'Old Coast Road Rally', type: 'route', route: rallyRoute, reward: 6000, desc: `${(rallyRoute.len / 1000).toFixed(1)} km gravel through the canyon · 5 rivals` },
  { id: 'wild', name: 'Big Sur Wild Run', type: 'cp', reward: 5000, desc: 'Cross-country checkpoints over the hills · beat the clock' },
];
// Wild Run: checkpoints hop along real dirt tracks, starting and ending at the festival
const WILD_CPS = (() => {
  const cand = []; for (const r of unpaved) for (let s = 0; s < r.len; s += 40) { const a = r.at(s); if (Math.abs(a.x) < HALF - 150 && Math.abs(a.z) < HALF - 150) cand.push(new THREE.Vector2(a.x, a.z)); }
  const R = rng(17), out = []; let cur = new THREE.Vector2(HUB.x, HUB.z), dir = null;
  for (let k = 0; k < 9; k++) {
    let best = null, bs = -1e9;
    for (let t = 0; t < 400; t++) {
      const c = cand[Math.floor(R() * cand.length)], d = c.distanceTo(cur); if (d < 250 || d > 650) continue;
      if (out.some(o => o.distanceTo(c) < 200)) continue;
      const nd = c.clone().sub(cur).normalize(), turn = dir ? nd.dot(dir) : 0, home = k > 5 ? -c.distanceTo(new THREE.Vector2(HUB.x, HUB.z)) / 400 : 0;
      const sc = turn * 0.5 + home + R() * 0.4; if (sc > bs) { bs = sc; best = c; }
    }
    if (!best) break; dir = best.clone().sub(cur).normalize(); out.push(best); cur = best;
  }
  out.push(new THREE.Vector2(HUB.x + 18, HUB.z)); return out;
})();
const WILD_DIST = WILD_CPS.reduce((s, p, i) => s + p.distanceTo(i ? WILD_CPS[i - 1] : new THREE.Vector2(HUB.x, HUB.z)), 0);
const WILD_MEDALS = [WILD_DIST / 24, WILD_DIST / 19, WILD_DIST / 14];

function eventStartPos(ev) {
  if (ev.type === 'cp') { const a = accessRoad.at(0); return new THREE.Vector3(HUB.x + a.tz * 18, HUB.y, HUB.z - a.tx * 18); }
  const a = ev.route.at(60); return new THREE.Vector3(a.x, a.y, a.z);
}
const markers = [];
function makeBeam(color, label) {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 60, 24, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
  beam.position.y = 30; g.add(beam);
  const ring = new THREE.Mesh(new THREE.RingGeometry(4.5, 6, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 }));
  ring.position.y = 0.3; g.add(ring);
  if (label) { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTex(label, 'rgba(10,16,28,.85)', '#' + new THREE.Color(color).getHexString()), fog: false })); sp.scale.set(14, 3.5, 1); sp.position.y = 11; g.add(sp); }
  scene.add(g); return g;
}
EVENTS.forEach(ev => { const p = eventStartPos(ev); ev.pos = p; const m = makeBeam(ev.type === 'cp' ? 0x2ec4b6 : 0xff9f1c, ev.name.toUpperCase()); m.position.set(p.x, groundAt(p.x, p.z), p.z); markers.push(m); ev.marker = m; });

function gantry(a, text, bg) {
  const g = new THREE.Group(), m = new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.6, roughness: 0.4 }), w = a.rw;
  for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.5, 8, 0.5), m); p.position.set(s * (w + 1.5), 4, 0); g.add(p); }
  const sm = new THREE.MeshBasicMaterial({ map: labelTex(text, bg, '#ffffff') });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(w * 2 + 3, 2.2, 0.3), [m, m, m, m, sm, sm]); sign.position.y = 8; g.add(sign);
  g.position.set(a.x, a.y, a.z); g.rotation.y = Math.atan2(a.tx, a.tz); scene.add(g);
  if (!bridgeAt(a.x, a.z)) { addObstacle(a.x + a.tz * (w + 1.5), a.z - a.tx * (w + 1.5), 0.5); addObstacle(a.x - a.tz * (w + 1.5), a.z + a.tx * (w + 1.5), 0.5); }
}
// speed traps: one on the longest highway bridge (Bixby Creek), plus the fastest straights
const traps = (() => {
  const list = [];
  const longest = bridges.filter(b => b.name === mainRoad.name).sort((a, b) => b.pts.length - a.pts.length)[0];
  if (longest) { const p = longest.pts[Math.floor(longest.pts.length / 2)]; list.push({ x: p.x, z: p.z }); }
  const cands = [];
  for (let i = 100; i < mainRoad.m - 100; i += 10) { let mn = 1e9; for (let k = -60; k <= 60; k += 5) mn = Math.min(mn, mainRoad.safe[i + k]); cands.push({ i, v: mn }); }
  cands.sort((a, b) => b.v - a.v);
  for (const c of cands) { const p = mainRoad.pts[c.i]; if (list.every(t => Math.hypot(t.x - p.x, t.z - p.z) > 700)) list.push({ x: p.x, z: p.z }); if (list.length >= 3) break; }
  return list.map((t, k) => {
    let best = 0, bd = 1e12; mainRoad.pts.forEach((p, i) => { const d = (p.x - t.x) ** 2 + (p.z - t.z) ** 2; if (d < bd) { bd = d; best = i; } });
    const a = mainRoad.at(best * mainRoad.sp); gantry(a, 'SPEED TRAP', '#3a86ff');
    return { x: a.x, z: a.z, id: 'trap' + k, inside: false, rw: a.rw };
  });
})();
// drift zone: the twistiest 600 m of the highway
const driftZone = (() => {
  let best = 60, bs = -1;
  for (let i = 60; i < mainRoad.m - 360; i += 10) {
    let s = 0; for (let k = 0; k < 300; k += 5) s += Math.abs(mainRoad.tan[i + k].x * mainRoad.tan[i + k + 5].y - mainRoad.tan[i + k].y * mainRoad.tan[i + k + 5].x);
    if (!mainRoad.br.slice(i, i + 300).some(Boolean) && s > bs) { bs = s; best = i; }
  }
  const z = { route: mainRoad, s0: best * 2, s1: best * 2 + 600, active: false, score: 0, cool: 0 };
  gantry(mainRoad.at(z.s0), 'DRIFT ZONE', '#f72585'); gantry(mainRoad.at(z.s1), 'ZONE END', '#f72585');
  return z;
})();
function updateFreeRoamEvents(dt) {
  for (const t of traps) {
    const d = Math.hypot(car.pos.x - t.x, car.pos.z - t.z);
    if (d < t.rw + 3 && !t.inside) {
      t.inside = true;
      const kmh = Math.round(car.speed * 3.6), best = save.best[t.id] || 0, stars = kmh >= 250 ? 3 : kmh >= 190 ? 2 : kmh >= 130 ? 1 : 0;
      popup(`SPEED TRAP ${kmh} KM/H ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}${kmh > best ? '  NEW BEST' : ''}`, 'blue');
      if (kmh > best) { save.best[t.id] = kmh; save.credits += stars * 300; persist(); }
    } else if (d > t.rw + 8) t.inside = false;
  }
  const r = driftZone.route, a0 = r.at(driftZone.s0), a1 = r.at(driftZone.s1);
  const d0 = Math.hypot(car.pos.x - a0.x, car.pos.z - a0.z), d1 = Math.hypot(car.pos.x - a1.x, car.pos.z - a1.z);
  driftZone.cool -= dt;
  if (!driftZone.active && d0 < r.rw + 3 && driftZone.cool <= 0) { driftZone.active = true; driftZone.score = 0; popup('DRIFT ZONE — go sideways!', 'gold'); }
  if (driftZone.active && d1 < r.rw + 3) {
    driftZone.active = false; driftZone.cool = 4;
    const sc = Math.round(driftZone.score), best = save.best.drift || 0, stars = sc > 6000 ? 3 : sc > 3500 ? 2 : sc > 1500 ? 1 : 0;
    popup(`DRIFT ZONE ${fmt(sc)} ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}${sc > best ? '  NEW BEST' : ''}`, 'gold');
    if (sc > best) { save.best.drift = sc; save.credits += stars * 400; persist(); }
  }
  if (driftZone.active && roadEdgeDist(car.pos.x, car.pos.z) > 60) { driftZone.active = false; popup('Drift zone abandoned', 'red'); }
}

// checkpoint gate
const gate = new THREE.Group();
{
  const pm = new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0xff9f1c, emissiveIntensity: 0.8 });
  for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 9), pm); p.position.set(s, 4.5, 0); p.userData.side = s; gate.add(p); }
  const top = new THREE.Mesh(new THREE.BoxGeometry(1, 1.1, 0.4), pm); top.position.y = 9; gate.add(top);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 8), new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.position.y = 4.5; gate.add(glow);
  gate.userData = { mat: pm, top, glow }; gate.visible = false; scene.add(gate);
}

let race = null;
function setGate(cp, dir) {
  const w = (cp.rw || 7) + 2;
  gate.children.forEach(c => { if (c.userData.side) c.position.x = c.userData.side * w; });
  gate.userData.top.scale.x = w * 2 + 0.7; gate.userData.glow.scale.x = w * 2;
  gate.visible = true; gate.position.set(cp.x, cp.y, cp.z); gate.rotation.y = Math.atan2(dir.x, dir.y);
  gate.userData.mat.color.set(cp.final ? 0xffffff : 0xffd166); gate.userData.mat.emissive.set(cp.final ? 0xaaaaaa : 0xff9f1c);
}
function startEvent(ev, mp = null) {
  endRace(); initAudio();
  const r = ev.type === 'route' ? ev.route : null;
  race = { ev, time: 0, countdown: 3.5, cpi: 0, cps: [], rivals: [], done: false, lastReset: -10, mp };
  // online race: everyone starts on a grid, in the order the server gave, at the same server time
  const slot = mp ? Math.max(0, mp.grid.indexOf(net.id)) : 0;
  if (mp) { mp.prog = new Map(); mp.fin = new Map(); mp.sendT = 0; race.countdown = Math.max(0.5, (mp.at - net.now()) / 1000); }
  if (r) {
    const len = r.len - 40, S0 = 24;
    race.len = len; race.route = r; race.track = { idx: S0 / 2, s: S0 };
    for (let s = S0 + 250; s < len - 80; s += 250) { const a = r.at(s); race.cps.push({ x: a.x, y: a.y, z: a.z, s, rw: r.rw, dir: new THREE.Vector2(a.tx, a.tz) }); }
    const fin = r.at(len); race.cps.push({ x: fin.x, y: fin.y, z: fin.z, s: len, rw: r.rw, dir: new THREE.Vector2(fin.tx, fin.tz), final: true });
    const R = rng(Date.now() & 0xffff), lane = r.rw * 0.45;
    if (!mp) for (const [s, ln] of [[S0 + 30, -lane], [S0 + 30, lane], [S0 + 20, -lane], [S0 + 20, lane], [S0 + 10, 0]]) {
      const keys = Object.keys(CARS), mesh = makeCar(keys[Math.floor(R() * keys.length)], PAINTS[Math.floor(R() * PAINTS.length)]); scene.add(mesh.root);
      race.rivals.push({ mesh, s, prog: s, v: 0, lane: ln, laneT: ln, skill: 0.86 + R() * 0.1, top: car.spec.top / 3.6, acc: car.spec.accel * (0.85 + R() * 0.15), x: 0, z: 0, vx: 0, vz: 0, finished: false, wheelRot: 0, pitch: 0 });
    }
    if (mp) {
      const s = S0 + 36 - Math.floor(slot / 2) * 9, ln = slot % 2 ? lane : -lane, a = r.at(s);
      placeCar(a.x + a.tz * ln, a.z - a.tx * ln, Math.atan2(a.tx, a.tz));
      race.track = { idx: Math.round(s / r.sp), s };
    } else { const a = r.at(S0); placeCar(a.x, a.z, Math.atan2(a.tx, a.tz)); }
    race.rivals.forEach(rv => poseRival(rv, 0));
  } else {
    let prev = new THREE.Vector2(HUB.x, HUB.z);
    WILD_CPS.forEach((p, i) => { const dir = p.clone().sub(prev).normalize(); race.cps.push({ x: p.x, y: groundAt(p.x, p.y), z: p.y, rw: 6, dir, final: i === WILD_CPS.length - 1 }); prev = p; });
    const yaw = Math.atan2(WILD_CPS[0].x - HUB.x, WILD_CPS[0].y - HUB.z), off = mp ? (slot - (mp.grid.length - 1) / 2) * 5 : 0;
    placeCar(HUB.x + Math.cos(yaw) * off, HUB.z - Math.sin(yaw) * off, yaw);
  }
  setGate(race.cps[0], race.cps[0].dir);
  markers.forEach(m => m.visible = false);
  $('raceinfo').classList.remove('hidden'); $('cpArrow').classList.remove('hidden');
  $('mQuit').classList.remove('hidden'); $('mRestart').classList.toggle('hidden', !!mp);
  skillCrash(); driftZone.active = false;
  closeMenu(true);
}
function endRace() {
  if (!race) return;
  if (race.mp && !race.done) net.send({ t: 'race_quit' });
  race.rivals.forEach(r => scene.remove(r.mesh.root));
  race = null; gate.visible = false; markers.forEach(m => m.visible = true);
  $('raceinfo').classList.add('hidden'); $('cpArrow').classList.add('hidden'); $('countdown').classList.add('hidden');
  $('mQuit').classList.add('hidden'); $('mRestart').classList.add('hidden');
}
function poseRival(rv, dt) {
  const r = race.route, a = r.at(rv.s), k = dt || 1;
  rv.lane = damp(rv.lane, rv.laneT, 1.5, k);
  const x = a.x + a.tz * rv.lane, z = a.z - a.tx * rv.lane, yaw = Math.atan2(a.tx, a.tz);
  rv.vx = a.tx * rv.v; rv.vz = a.tz * rv.v; rv.x = x; rv.z = z; rv.y = a.y;
  const ahead = r.at(rv.s + 2), behind = r.at(rv.s - 2);
  rv.pitch = damp(rv.pitch, Math.atan2(behind.y - ahead.y, 4), 8, k);
  const root = rv.mesh.root; root.position.set(x, a.y + ROAD_LIFT, z); root.rotation.set(rv.pitch, yaw, 0, 'YXZ');
  rv.wheelRot += rv.v / rv.mesh.S.wr * (dt || 0);
  rv.mesh.wheels.forEach(w => w.spin.rotation.x = rv.wheelRot);
}
function updateRace(dt) {
  if (!race) return;
  if (race.countdown > 0) {
    race.countdown = race.mp ? (race.mp.at - net.now()) / 1000 : race.countdown - dt;
    const n = Math.ceil(race.countdown - 0.5), el = $('countdown');
    el.classList.remove('hidden'); el.textContent = n > 0 ? n : 'GO!';
    if (race.countdown <= 0) setTimeout(() => el.classList.add('hidden'), 600);
    return;
  }
  if (!race.done) race.time += dt;
  const r = race.route;
  if (r) {
    const st = race.track; let best = st.idx, bd = 1e12;
    for (let k = -30; k <= 30; k++) { const j = clamp(st.idx + k, 0, r.m - 1), p = r.pts[j], d = (p.x - car.pos.x) ** 2 + (p.z - car.pos.z) ** 2; if (d < bd) { bd = d; best = j; } }
    st.s += (best - st.idx) * r.sp; st.idx = best;
  }
  const cp = race.cps[race.cpi];
  if (race.mp && !race.done && (race.mp.sendT -= dt) <= 0) { race.mp.sendT = 0.25; net.send({ t: 'race_progress', prog: myProgress() }); }
  if (!race.done && cp && Math.hypot(car.pos.x - cp.x, car.pos.z - cp.z) < (r ? r.rw + 8 : 18)) {
    race.cpi++;
    if (race.mp) net.send({ t: 'cp', i: race.cpi, x: +car.pos.x.toFixed(2), z: +car.pos.z.toFixed(2), final: race.cpi >= race.cps.length ? 1 : 0 });
    if (race.cpi >= race.cps.length) finishRace();
    else { const nx = race.cps[race.cpi]; setGate(nx, nx.dir); if (!r) popup(`CHECKPOINT ${race.cpi}/${race.cps.length}  ${fmtTime(race.time)}`, 'gold'); }
  }
  if (!r) return;
  const pprog = Math.min(race.track.s, (race.cpi ? race.cps[race.cpi - 1].s : 0) + 270);
  race.pprog = pprog;
  for (const rv of race.rivals) {
    let target = rv.top * rv.skill;
    for (let k = 0; k < 60; k += 6) { const idx = clamp(Math.floor((rv.s + k * r.sp * 1.5) / r.sp), 0, r.m - 1); target = Math.min(target, r.safe[idx] * (1 + (rv.skill - 0.9))); }
    const diff = rv.prog - pprog;
    target *= diff > 0 ? lerp(1, 0.82, clamp(diff / 300, 0, 1)) : lerp(1, 1.12, clamp(-diff / 300, 0, 1));
    if (rv.finished) target = 0;
    rv.v = rv.v < target ? Math.min(target, rv.v + rv.acc * dt) : Math.max(target, rv.v - 16 * dt);
    const dx = car.pos.x - rv.x, dz = car.pos.z - rv.z, fwd = dx * Math.sin(rv.mesh.root.rotation.y) + dz * Math.cos(rv.mesh.root.rotation.y), lw = r.rw - 2;
    if (fwd > 0 && fwd < 14 && Math.hypot(dx, dz) < 15) rv.laneT = clamp(rv.lane + (rv.lane > 0 ? -lw : lw), -lw, lw);
    else if (Math.random() < dt * 0.15) rv.laneT = (Math.random() * 2 - 1) * lw;
    rv.s = Math.min(rv.s + rv.v * dt, r.len - 2); rv.prog += rv.v * dt;
    if (!rv.finished && rv.prog >= race.len) { rv.finished = true; rv.ftime = race.time; }
    poseRival(rv, dt);
  }
}
function myProgress() {
  if (race.route) return race.pprog || 0;
  const cp = race.cps[race.cpi]; return race.cpi * 1e5 - (cp ? Math.hypot(car.pos.x - cp.x, car.pos.z - cp.z) : 0);
}
function racePosition() {
  if (!race.mp) return 1 + race.rivals.filter(r => r.prog > race.pprog || r.finished).length;
  const me = race.done ? race.time : null, mine = myProgress();
  let ahead = 0;
  for (const id of race.mp.grid) {
    if (id === net.id) continue;
    const ft = race.mp.fin.get(id);
    if (ft != null ? (me == null || ft < me) : (me == null && (race.mp.prog.get(id) || -1e9) > mine)) ahead++;
  }
  return 1 + ahead;
}
let lastOnline = null;   // the online race we finished, so the reward still arrives if we already drove off
function onlineReward(ranking, ev, n) {
  const place = ranking.findIndex(r => r.id === net.id) + 1, mine = ranking[place - 1];
  const reward = mine && mine.time != null ? Math.round(ev.reward * ([1, 0.6, 0.45, 0.3, 0.2, 0.15, 0.1, 0.1][place - 1] ?? 0.1) * (n > 1 ? 1 + (n - 1) * 0.1 : 1)) : 0;
  if (reward) { save.credits += reward; persist(); }
  lastOnline = null;
  return { place, mine, reward };
}
function showOnlineResults(ranking) {
  const ev = race.ev, n = race.mp.grid.length;
  let html = '';
  if (ranking) {
    const { place, mine, reward } = onlineReward(ranking, ev, n);
    html = `<div class="place">${mine && mine.time != null ? place + (['st', 'nd', 'rd'][place - 1] || 'th') : 'DNF'}</div>`;
    html += '<table class="rank">' + ranking.map((r, i) => `<tr class="${r.id === net.id ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.time != null ? fmtTime(r.time) : 'DNF'}</td></tr>`).join('') + '</table>';
    html += `Reward <b style="color:#ffd166">CR ${fmt(reward)}</b>`;
  } else {
    const list = race.mp.grid.map(id => ({ id, name: id === net.id ? save.name : race.mp.names[race.mp.grid.indexOf(id)], time: id === net.id ? race.time : race.mp.fin.get(id) }))
      .sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
    html = `<div class="place">${racePosition()}${['st', 'nd', 'rd'][racePosition() - 1] || 'th'}</div>Time ${fmtTime(race.time)}`;
    html += '<table class="rank">' + list.map((r, i) => `<tr class="${r.id === net.id ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.time != null ? fmtTime(r.time) : 'racing…'}</td></tr>`).join('') + '</table>';
    html += '<small>Waiting for the other drivers…</small>';
  }
  $('rTitle').textContent = 'ONLINE · ' + ev.name.toUpperCase(); $('rBody').innerHTML = html;
  $('rRestart').classList.add('hidden');
}
function finishRace() {
  race.done = true; gate.visible = false;
  if (race.mp) {
    net.send({ t: 'race_finish', cps: race.cps.length });   // server owns the clock; this is the fallback if the final cp was lost
    lastOnline = { lobby: race.mp.lobby, ev: race.ev, n: race.mp.grid.length };
    const bk = 'ev_' + race.ev.id; if (!save.best[bk] || race.time < save.best[bk]) { save.best[bk] = race.time; persist(); }
    showOnlineResults(null);
    setTimeout(() => { if (race && race.done) { $('results').classList.remove('hidden'); state = 'results'; } }, 1200);
    return;
  }
  $('rRestart').classList.remove('hidden');
  const ev = race.ev; let reward = 0, html = '';
  if (race.route) {
    const place = 1 + race.rivals.filter(r => r.finished).length;
    reward = Math.round(ev.reward * [1, 0.6, 0.45, 0.3, 0.2, 0.15][place - 1]);
    html = `<div class="place">${place}${['st', 'nd', 'rd'][place - 1] || 'th'}</div>Time ${fmtTime(race.time)}<br>Reward <b style="color:#ffd166">CR ${fmt(reward)}</b>`;
  } else {
    const t = race.time, medal = t < WILD_MEDALS[0] ? 'GOLD' : t < WILD_MEDALS[1] ? 'SILVER' : t < WILD_MEDALS[2] ? 'BRONZE' : 'NO MEDAL';
    reward = Math.round(ev.reward * ({ GOLD: 1, SILVER: 0.6, BRONZE: 0.4 }[medal] || 0.15));
    html = `<div class="place">${medal}</div>Time ${fmtTime(t)}<br><small>Gold ${fmtTime(WILD_MEDALS[0])} · Silver ${fmtTime(WILD_MEDALS[1])} · Bronze ${fmtTime(WILD_MEDALS[2])}</small><br>Reward <b style="color:#ffd166">CR ${fmt(reward)}</b>`;
  }
  const bk = 'ev_' + ev.id; if (!save.best[bk] || race.time < save.best[bk]) { save.best[bk] = race.time; html += '<br>⭐ NEW PERSONAL BEST'; }
  save.credits += reward; persist();
  $('rTitle').textContent = ev.name.toUpperCase(); $('rBody').innerHTML = html;
  setTimeout(() => { if (race && race.done) { $('results').classList.remove('hidden'); state = 'results'; } }, 1200);
}

/* ============================================================
   HUD
   ============================================================ */
const mini = $('minimap'), mctx = mini.getContext('2d');
const MAPRES = 1024, mapCanvas = document.createElement('canvas'); mapCanvas.width = mapCanvas.height = MAPRES;
{
  const g = mapCanvas.getContext('2d'), s = MAPRES / WORLD;
  g.drawImage(orthoTex.image, 0, 0, MAPRES, MAPRES);
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 0, MAPRES, MAPRES);
  g.lineCap = g.lineJoin = 'round';
  for (const pass of [0, 1]) for (const r of routes) {
    g.strokeStyle = pass ? (r.paved ? '#f2f2f2' : '#e0b070') : '#111'; g.lineWidth = (r.rw * 2 * s) + (pass ? 1.5 : 4.5);
    g.beginPath(); r.pts.forEach((p, i) => { const X = (p.x + HALF) * s, Y = (p.z + HALF) * s; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
  }
  g.fillStyle = '#ff9f1c'; g.beginPath(); g.arc((HUB.x + HALF) * s, (HUB.z + HALF) * s, (HUB_R + 6) * s, 0, 7); g.fill();
}
function drawMinimap() {
  const W = mini.width, c = W / 2, s = MAPRES / WORLD, zoom = race ? 0.9 : 1.2;
  const mx = (car.pos.x + HALF) * s, my = (car.pos.z + HALF) * s;
  mctx.save(); mctx.clearRect(0, 0, W, W);
  mctx.beginPath(); mctx.arc(c, c, c, 0, 7); mctx.clip();
  mctx.fillStyle = '#1e5f78'; mctx.fillRect(0, 0, W, W);
  mctx.translate(c, c); mctx.rotate(Math.PI + car.yaw); mctx.scale(zoom, zoom);
  mctx.drawImage(mapCanvas, -mx, -my);
  const dot = (x, z, col, r) => { mctx.fillStyle = col; mctx.beginPath(); mctx.arc((x + HALF) * s - mx, (z + HALF) * s - my, r / zoom, 0, 7); mctx.fill(); mctx.strokeStyle = '#000'; mctx.lineWidth = 1.5 / zoom; mctx.stroke(); };
  for (const r of remotes.values()) if (r.mesh.root.visible) dot(r.x, r.z, '#5ee08a', 5);
  if (race) { race.rivals.forEach(r => dot(r.x, r.z, '#ff4d4d', 5)); const cp = race.cps[race.cpi]; if (cp) dot(cp.x, cp.z, '#ffd166', 8); }
  else { EVENTS.forEach(e => dot(e.pos.x, e.pos.z, e.type === 'cp' ? '#2ec4b6' : '#ff9f1c', 8)); traps.forEach(t => dot(t.x, t.z, '#3a86ff', 5)); }
  mctx.restore();
  mctx.fillStyle = '#fff'; mctx.strokeStyle = '#000'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.moveTo(c, c - 10); mctx.lineTo(c + 7, c + 8); mctx.lineTo(c, c + 4); mctx.lineTo(c - 7, c + 8); mctx.closePath(); mctx.fill(); mctx.stroke();
}
const hudCache = {};
const setText = (id, t) => { if (hudCache[id] !== t) { hudCache[id] = t; $(id).innerHTML = t; } };
function popup(text, cls = '') {
  const d = document.createElement('div'); d.className = 'pop ' + cls; d.textContent = text; $('pops').appendChild(d);
  setTimeout(() => d.remove(), 2000);
  while ($('pops').children.length > 4) $('pops').firstChild.remove();
}
let nearEvent = null;
function updateHUD() {
  setText('spd', String(Math.round(car.speed * 3.6)));
  const manual = save.gearbox === 'manual';
  setText('gear', (car.rev ? 'R' : car.speed < 0.5 && !input.throttle && !manual ? 'N' : String(car.gear)) + `<small>${manual ? 'M' : 'A'}</small>`);
  const shiftNow = car.rpm > car.redline * 0.93 && !car.rev;
  $('gear').classList.toggle('shift', shiftNow && manual);
  $('rpmArc').style.strokeDasharray = `${(clamp(car.rpm / (car.redline * 1.04), 0, 1) * 245).toFixed(1)} 327`;
  $('rpmArc').style.stroke = shiftNow ? '#ff4d4d' : '#ff9f1c';
  $('tcsI').classList.toggle('on', !!car.tcsOn); $('absI').classList.toggle('on', !!car.absOn);
  $('tcsI').classList.toggle('off', !save.tcs); $('absI').classList.toggle('off', !save.abs);
  $('nosbar').firstChild.style.width = (car.nos * 100).toFixed(1) + '%';
  setText('credits', 'CR ' + fmt(save.credits));
  if (skill.chain > 1) { $('chain').classList.remove('hidden'); setText('chain', `${skill.label} ${fmt(skill.chain)}<i>×${skill.mult}</i>`); }
  else $('chain').classList.add('hidden');
  if (race) {
    let html = '';
    if (race.route || race.mp) html += `<div><small>POS</small>${racePosition()}/${race.mp ? race.mp.grid.length : race.rivals.length + 1}</div>`;
    html += `<div><small>CHECKPOINT</small>${Math.min(race.cpi + 1, race.cps.length)}/${race.cps.length}</div><div><small>TIME</small>${fmtTime(race.time)}</div>`;
    if (race.ev.type === 'cp' && !race.mp) html += `<div><small>GOLD</small>${fmtTime(WILD_MEDALS[0])}</div>`;
    setText('raceinfo', html);
    const cp = race.cps[race.cpi];
    if (cp) { const ang = Math.atan2(cp.x - car.pos.x, cp.z - car.pos.z); $('cpArrow').style.transform = `rotate(${(-wrapA(ang - car.yaw)) * 180 / Math.PI}deg)`; }
  }
  nearEvent = null;
  if (!race) for (const ev of EVENTS) if (Math.hypot(car.pos.x - ev.pos.x, car.pos.z - ev.pos.z) < 12) nearEvent = ev;
  const pr = $('prompt');
  if (nearEvent) { pr.classList.remove('hidden'); setText('prompt', `<b>${nearEvent.name}</b><small>${nearEvent.desc}</small><small>${isTouch ? 'TAP TO START' : 'Press E to start'}</small>`); }
  else pr.classList.add('hidden');
}
function tryStartNearby() { if (nearEvent) startEvent(nearEvent); }
$('prompt').addEventListener('click', tryStartNearby);

/* ============================================================
   MENUS / GARAGE
   ============================================================ */
let state = 'title';
const CAR_CREDIT = 'Concept GT model: "CarConcept" © 2024 Darmstadt Graphics Group GmbH, model & textures by Eric Chadwick, CC BY 4.0 (based on a CC0 model by Unity Fan); logos removed.';
const LIB_CREDITS = ['PRIVATE USE ONLY: Porsche 911 Carrera 4S model by Lionsharp Studios (Sketchfab, CC BY 4.0); Ferrari 458 Italia model by vicent091036 (Sketchfab, CC BY 4.0, via three.js examples); Dodge Challenger model from Sketchfab (via github.com/HoanghoDev/3dmodel). Porsche, Ferrari and Dodge names and designs are trademarks of their owners', 'Kestrel Raid, Sakura 80s Wedge, Apex LM and Vortex GT-X models: "Collect Cars" by drcollect (github.com/drcollect/collect-cars), CC BY 4.0; simplified and recoloured', 'Trees, grass & rocks: ez-tree by Daniel Greenheck (MIT)', 'Vehicle physics: cannon-es RaycastVehicle (MIT), setup after pmndrs/racing-game (MIT)', 'Ground textures sparse_grass, rock_face, rocky_gravel, coast_sand_01: Poly Haven (CC0)'];
$('creditsList').innerHTML = meta.credits.concat([CAR_CREDIT, ...LIB_CREDITS, 'Engine: three.js (MIT)']).map(c => `<li>${c}</li>`).join('');
$('placeName').textContent = meta.name;
function openMenu() {
  state = 'menu'; $('menu').classList.remove('hidden');
  $('eventList').innerHTML = EVENTS.map((e, i) => `<div class="ev"><div><b>${e.name}</b><small>${e.desc}${save.best['ev_' + e.id] ? ' · best ' + fmtTime(save.best['ev_' + e.id]) : ''}</small></div><div class="btns">${net.connected ? `<button class="host" data-host="${e.id}">HOST ONLINE</button>` : ''}<button data-ev="${i}">SOLO</button></div></div>`).join('');
  $('eventList').querySelectorAll('button[data-ev]').forEach(b => b.onclick = () => startEvent(EVENTS[+b.dataset.ev]));
  $('eventList').querySelectorAll('button[data-host]').forEach(b => b.onclick = () => { if (race) endRace(); net.send({ t: 'lobby_create', ev: b.dataset.host }); });
  renderOnline();
}
function closeMenu(force) { $('menu').classList.add('hidden'); if (state === 'menu' || force) state = 'drive'; }
$('pauseBtn').onclick = openMenu; $('mResume').onclick = () => closeMenu();
$('camBtn').onclick = cycleCam; $('resetBtn').onclick = resetToRoad;
$('mHub').onclick = () => { endRace(); placeAtHub(); closeMenu(); };
$('mQuit').onclick = () => { endRace(); closeMenu(); };
$('mRestart').onclick = () => { if (race && !race.mp) startEvent(race.ev); };
$('rContinue').onclick = () => { $('results').classList.add('hidden'); endRace(); state = 'drive'; };
$('rRestart').onclick = () => { if (race?.mp) return; $('results').classList.add('hidden'); startEvent(race.ev); };
$('sSound').checked = save.sound; $('sTilt').checked = save.tilt; $('sQuality').value = save.quality;
$('sSound').onchange = e => { save.sound = e.target.checked; persist(); if (audio) audio.master.gain.value = save.sound ? 0.55 : 0; };
$('sTilt').onchange = async e => {
  save.tilt = e.target.checked; persist();
  if (save.tilt && typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) { try { await DeviceOrientationEvent.requestPermission(); } catch { } }
  $('steerPad').style.visibility = save.tilt ? 'hidden' : 'visible';
};
$('sDriving').value = save.driving; $('sGearbox').value = save.gearbox; $('sAbs').checked = save.abs; $('sTcs').checked = save.tcs;
$('sDriving').onchange = e => { save.driving = e.target.value; persist(); applyDrivingModel(); };
$('sGearbox').onchange = e => { save.gearbox = e.target.value; persist(); };
$('sAbs').onchange = e => { save.abs = e.target.checked; persist(); };
$('sTcs').onchange = e => { save.tcs = e.target.checked; persist(); };
$('sName').value = save.name;
$('sName').onchange = e => { save.name = e.target.value.trim().slice(0, 18) || save.name; e.target.value = save.name; persist(); net.send({ t: 'car', name: save.name }); };
$('sName').addEventListener('keydown', e => e.stopPropagation());
$('sTime').value = save.timeMode;
$('sTime').onchange = e => { save.timeMode = e.target.value; persist(); };
addEventListener('keydown', e => { if (e.code === 'KeyT' && state === 'drive') { gameHour = (gameHour + 1) % 24; if (save.timeMode !== 'auto') { save.timeMode = 'auto'; $('sTime').value = 'auto'; persist(); } } });
$('sQuality').onchange = e => { save.quality = e.target.value; persist(); location.reload(); };

let garageSel = save.car;
function openGarage() {
  endRace(); state = 'garage'; garageSel = save.car;
  $('menu').classList.add('hidden'); $('hud').classList.add('hidden'); $('garage').classList.remove('hidden');
  placeAtHub(); renderGarage();
}
function renderGarage() {
  $('gCredits').textContent = 'CR ' + fmt(save.credits);
  $('carList').innerHTML = Object.entries(CARS).map(([k, c]) => `<div class="card ${k === garageSel ? 'sel' : ''}" data-k="${k}"><b>${c.name}</b><small>${c.cls}</small><div class="price">${save.owned.includes(k) ? (k === save.car ? 'DRIVING' : 'OWNED') : 'CR ' + fmt(c.price)}</div></div>`).join('');
  $('carList').querySelectorAll('.card').forEach(el => el.onclick = () => { garageSel = el.dataset.k; buildPlayerCar(garageSel); placeAtHub(); renderGarage(); });
  const c = CARS[garageSel];
  $('gName').textContent = c.name; $('gClass').textContent = c.cls;
  const bar = (n, v) => `<div class="stat">${n}<div><i style="width:${clamp(v, 0.05, 1) * 100}%"></i></div></div>`;
  $('gStats').innerHTML = bar('Top speed ' + c.top + ' km/h', c.top / 380) + bar('Acceleration', c.accel / 18) + bar('Handling', (c.grip / 10) * 0.6 + c.steer * 0.35) + bar('Off-road', c.offroad) + bar('Drift', c.drift);
  const owned = save.owned.includes(garageSel);
  $('colors').innerHTML = owned ? PAINTS.map(p => `<i style="background:${p}" class="${carColor(garageSel) === p ? 'sel' : ''}" data-c="${p}"></i>`).join('') : '';
  $('colors').querySelectorAll('i').forEach(el => el.onclick = () => { save.colors[garageSel] = el.dataset.c; persist(); car.mesh.setColor(el.dataset.c); renderGarage(); sendCar(); });
  const btn = $('gAction');
  if (owned) { btn.textContent = 'DRIVE'; btn.style.opacity = 1; }
  else { const can = save.credits >= c.price; btn.textContent = can ? `BUY · CR ${fmt(c.price)}` : `NEED CR ${fmt(c.price)}`; btn.style.opacity = can ? 1 : 0.5; }
}
$('gAction').onclick = () => {
  const c = CARS[garageSel];
  if (!save.owned.includes(garageSel)) {
    if (save.credits < c.price) return;
    save.credits -= c.price; save.owned.push(garageSel); persist(); popup(`${c.name} purchased!`, 'gold'); renderGarage(); return;
  }
  save.car = garageSel; persist(); buildPlayerCar(); placeAtHub();
  $('garage').classList.add('hidden'); $('hud').classList.remove('hidden'); state = 'drive';
};
$('mGarage').onclick = openGarage;

function checkOrientation() { $('rotate').classList.toggle('hidden', !(isTouch && innerHeight > innerWidth && state !== 'title')); }
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); composer?.setSize(innerWidth, innerHeight);
  pMat.uniforms.scale.value = innerHeight * renderer.getPixelRatio() / 2;
  checkOrientation();
});

/* ============================================================
   MULTIPLAYER (server.js): other drivers in the world, online races, who's connected
   ============================================================ */
const net = createNet();
net.hello = () => ({ name: save.name, car: car.key, color: carColor(car.key) });
const remotes = new Map();   // id -> other driver
let lobbies = [];
const EV_BY_ID = Object.fromEntries(EVENTS.map(e => [e.id, e]));
function sendCar() { net.send({ t: 'car', car: car.key, color: carColor(car.key), name: save.name }); }
function nameTag(text) {
  const t = canvasTex(256, 64, (g, w, h) => {
    g.font = 'italic 800 30px Segoe UI, Arial'; const tw = Math.min(w - 8, g.measureText(text).width + 28);
    g.fillStyle = 'rgba(10,16,28,.75)'; g.beginPath(); g.roundRect((w - tw) / 2, 8, tw, 48, 24); g.fill();
    g.fillStyle = '#5ee08a'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, 33);
  }, false);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, fog: false }));
  sp.renderOrder = 5; sp.scale.set(3.2, 0.8, 1); sp.position.y = 2.4; return sp;
}
function remoteMesh(r) {
  if (r.mesh) { scene.remove(r.mesh.root); r.tag.material.map.dispose(); }
  r.mesh = makeCar(CARS[r.car] ? r.car : 'concept', r.color); r.tag = nameTag(r.name);
  r.mesh.root.add(r.tag); r.mesh.root.visible = false; scene.add(r.mesh.root);
}
function remoteUpsert(p) {
  if (p.id === net.id) return;
  let r = remotes.get(p.id);
  if (!r) { r = { id: p.id, buf: [], x: 0, y: -1e4, z: 0, vx: 0, vz: 0, v: 0, wheelRot: 0, seen: 0 }; remotes.set(p.id, r); }
  const rebuild = !r.mesh || r.car !== p.car || r.color !== p.color || r.name !== p.name;
  Object.assign(r, { name: p.name, car: p.car, color: p.color, lobby: p.lobby });
  if (rebuild) remoteMesh(r);
}
function remoteRemove(id) { const r = remotes.get(id); if (!r) return; scene.remove(r.mesh.root); remotes.delete(id); }
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
function updateRemotes(dt) {
  const rt = net.now() - net.delay;   // interpolate between the two snapshots straddling this server time
  for (const r of remotes.values()) {
    const b = r.buf, root = r.mesh.root;
    while (b.length > 2 && b[1].t <= rt) b.shift();
    const show = b.length && performance.now() - r.seen < 5000 && (!race || (race.mp && race.mp.grid.includes(r.id)));
    root.visible = !!show; if (!show) { r.y = -1e4; continue; }
    const s0 = b[0], s1 = b[1] || b[0], span = s1.t - s0.t;
    const f = span > 0 ? clamp((rt - s0.t) / span, 0, 1.4) : 0;
    const x = lerp(s0.s[0], s1.s[0], f), y = lerp(s0.s[1], s1.s[1], f), z = lerp(s0.s[2], s1.s[2], f);
    _qa.set(s0.s[3], s0.s[4], s0.s[5], s0.s[6]); _qb.set(s1.s[3], s1.s[4], s1.s[5], s1.s[6]); _qa.slerp(_qb, Math.min(f, 1));
    root.position.set(x, y, z); root.quaternion.copy(_qa); root.translateY(-Y0);
    if (span > 0) { r.vx = (s1.s[0] - s0.s[0]) / span * 1000; r.vz = (s1.s[2] - s0.s[2]) / span * 1000; }
    r.x = root.position.x; r.z = root.position.z; r.y = root.position.y;
    const vf = lerp(s0.s[7], s1.s[7], f); r.v = Math.abs(vf);
    r.wheelRot += vf / r.mesh.S.wr * dt;
    r.mesh.wheels.forEach(w => { w.spin.rotation.x = r.wheelRot; if (w.front) w.pivot.rotation.y = s1.s[8]; });
    r.mesh.tail.emissiveIntensity = s1.s[9] ? 4 : 0.6 + nightF * 1.4;
    const d = camera.position.distanceTo(root.position); r.tag.scale.set(3.2, 0.8, 1).multiplyScalar(clamp(d / 25, 1, 5)); r.tag.visible = d < 600;
  }
}
let netT = 0;
function netSendState(dt) {
  if (!net.connected || !chassis || (netT -= dt) > 0) return;
  netT = 1 / TICK_HZ;
  const p = chassis.position, q = chassis.quaternion;
  net.sendState([p.x, p.y, p.z, q.x, q.y, q.z, q.w, car.vf, car.steerSm || 0, input.brake > 0 && car.vf > 1 ? 1 : 0]);
}
const myLobby = () => lobbies.find(l => l.players.includes(net.id));
const nameOf = id => id === net.id ? save.name : remotes.get(id)?.name || 'Driver ' + id;
function renderOnline() {
  const st = $('netStatus');
  st.className = net.connected ? 'on' : 'off';
  st.textContent = net.connected ? `● ${net.online} online` : net.everConnected ? '● reconnecting…' : '● offline (run "npm start" to play online)';
  $('onlinePill').classList.toggle('hidden', !net.connected || !!race);
  $('onlinePill').querySelector('span').textContent = net.online;
  if (!net.connected) { $('myLobby').innerHTML = $('lobbyList').innerHTML = $('playerList').innerHTML = ''; return; }
  const mine = myLobby();
  $('myLobby').innerHTML = mine ? `<div class="ev lob"><div><b>Your lobby: ${EV_BY_ID[mine.ev].name}</b><small>${mine.players.map(nameOf).map(esc).join(', ')} · ${mine.state === 'racing' ? 'race in progress' : mine.host === net.id ? 'you are the host' : 'waiting for ' + esc(mine.hostName)}</small></div><div class="btns">${mine.host === net.id && mine.state === 'waiting' ? '<button class="host" id="lStart">START</button>' : ''}<button id="lLeave">LEAVE</button></div></div>` : '';
  if (mine) { $('lLeave').onclick = () => { if (race?.mp) endRace(); net.send({ t: 'lobby_leave' }); }; if ($('lStart')) $('lStart').onclick = () => net.send({ t: 'lobby_start' }); }
  const open = lobbies.filter(l => l !== mine);
  $('lobbyList').innerHTML = open.map(l => `<div class="ev"><div><b>${EV_BY_ID[l.ev].name}</b><small>hosted by ${esc(l.hostName)} · ${l.players.length}/8 drivers · ${l.state === 'racing' ? 'racing' : 'open'}</small></div>${l.state === 'waiting' && l.players.length < 8 ? `<button class="host" data-join="${l.id}">JOIN</button>` : ''}</div>`).join('')
    || (mine ? '' : '<small style="opacity:.6">No online races open: host one from the event list below.</small>');
  $('lobbyList').querySelectorAll('button[data-join]').forEach(b => b.onclick = () => net.send({ t: 'lobby_join', id: b.dataset.join }));
  $('playerList').innerHTML = '<div class="plist">' + [`<span class="me">${esc(save.name)} (you)</span>`, ...[...remotes.values()].map(r => `<span>${esc(r.name)}</span>`)].join('') + '</div>';
}
function updateLobbyBar() {
  const mine = net.connected && myLobby(), bar = $('lobbyBar');
  if (!mine || race) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  bar.innerHTML = `ONLINE RACE · <b>${EV_BY_ID[mine.ev].name}</b> · ${mine.players.length} driver${mine.players.length > 1 ? 's' : ''} · ${mine.host === net.id ? 'open the menu to START' : 'waiting for ' + esc(mine.hostName)}`;
}
$('lobbyBar').onclick = () => state === 'drive' && openMenu();
$('onlinePill').onclick = () => state === 'drive' && openMenu();
const netChanged = () => { if (state === 'menu') openMenu(); else renderOnline(); updateLobbyBar(); };
net.on('welcome', m => { for (const p of m.players) remoteUpsert(p); lobbies = m.lobbies; netChanged(); })
  .on('join', m => { remoteUpsert(m.player); popup(`${m.player.name} joined`, 'blue'); netChanged(); })
  .on('update', m => { remoteUpsert(m.player); netChanged(); })
  .on('leave', m => { const r = remotes.get(m.id); if (r) popup(`${r.name} left`, ''); remoteRemove(m.id); netChanged(); })
  .on('online', () => netChanged())
  .on('lobbies', m => { lobbies = m.list; netChanged(); })
  .on('error', m => popup(m.msg, 'red'))
  .on('close', () => { for (const id of [...remotes.keys()]) remoteRemove(id); lobbies = []; if (race?.mp && !race.done) { popup('Connection lost: online race ended', 'red'); endRace(); } netChanged(); })
  .on('states', m => {
    const now = performance.now();
    for (const e of m.list) { const r = remotes.get(e[0]); if (!r) continue; r.buf.push({ t: m.at, s: e.slice(1) }); if (r.buf.length > 30) r.buf.shift(); r.seen = now; }
  })
  .on('race_start', m => {
    const ev = EV_BY_ID[m.ev]; if (!ev) return;
    $('results').classList.add('hidden');
    if (state !== 'drive') { $('menu').classList.add('hidden'); $('garage').classList.add('hidden'); $('hud').classList.remove('hidden'); state = 'drive'; }
    startEvent(ev, { lobby: m.lobby, at: m.at, grid: m.grid, names: m.names });
    popup(`ONLINE RACE · ${m.grid.length} drivers`, 'gold');
  })
  .on('race_progress', m => { if (race?.mp) race.mp.prog.set(m.id, m.prog); })
  .on('race_finish', m => {
    if (!race?.mp) return;
    race.mp.fin.set(m.id, m.time);
    if (m.id === net.id && m.server) race.time = m.time;   // authoritative crossing time
    if (m.id !== net.id) popup(`${m.name} finished · ${fmtTime(m.time)}`, 'gold');
    if (race.done) showOnlineResults(null);
  })
  .on('race_invalid', m => popup(m.msg, 'red'))
  .on('race_over', m => {
    if (!race?.mp && lastOnline?.lobby === m.lobby) {
      const { place, reward } = onlineReward(m.ranking, lastOnline.ev, lastOnline.n);
      popup(`Online race result: ${place}${['st', 'nd', 'rd'][place - 1] || 'th'} · CR ${fmt(reward)}`, 'gold'); return;
    }
    if (!race?.mp || race.mp.lobby !== m.lobby) return;
    if (!race.done) { race.done = true; gate.visible = false; popup('Race over', 'red'); }
    showOnlineResults(m.ranking);
    $('results').classList.remove('hidden'); state = 'results';
  });
setInterval(() => { if (state === 'drive') { renderOnline(); updateLobbyBar(); } }, 1000);

/* ============================================================
   MAIN LOOP
   ============================================================ */
buildPlayerCar(); placeAtHub();
const clock = new THREE.Clock();
let frame = 0;
const _wl = new THREE.Vector3(), _bodyLift = new THREE.Vector3(), _bodyQ = new THREE.Quaternion();
function updateCarVisual(dt) {
  const m = car.mesh, S = m.S;
  m.root.position.set(chassis.position.x, chassis.position.y, chassis.position.z);
  m.root.quaternion.set(chassis.quaternion.x, chassis.quaternion.y, chassis.quaternion.z, chassis.quaternion.w);
  m.root.translateY(-Y0); m.root.updateMatrixWorld();
  // Terrain is drawn as triangles and the underbody is much lower than the physics box, so on a crest
  // or a steep bank the bodywork could still be drawn through the hill. Lift only the visible bodywork
  // by the amount that would clip, leaving the wheels on their real suspension contact points.
  const hw = S.w / 2 - 0.06, z0 = S.wb[1], z1 = S.wb[0];
  let need = 0;
  for (const x of [-hw, 0, hw]) for (const z of [z0, (z0 + z1) / 2, z1]) {
    _wl.set(x, 0.05, z); m.root.localToWorld(_wl);
    const g = groundAt(_wl.x, _wl.z, _wl.y + 0.6);
    if (_wl.y < g) need = Math.max(need, g - _wl.y);
  }
  _bodyQ.copy(m.root.quaternion).invert();
  _bodyLift.set(0, need > 0 ? need + 0.02 : 0, 0).applyQuaternion(_bodyQ);
  m.body.position.lerp(_bodyLift, 1 - Math.exp(-18 * dt));
  if (m.body.position.lengthSq() < 1e-5) m.body.position.set(0, 0, 0);
  m.body.rotation.set(0, 0, 0);
  car.wheelRot = (car.wheelRot || 0) + car.vf / S.wr * dt;
  m.wheels.forEach((w, i) => {
    const wi = vehicle.wheelInfos[i]; if (!wi) return;
    vehicle.updateWheelTransform(i);
    const t = wi.worldTransform.position;
    m.root.worldToLocal(_wl.set(t.x, t.y, t.z)); w.pivot.position.copy(_wl);   // real suspension travel
    w.spin.rotation.x = car.wheelRot;
    if (w.front) w.pivot.rotation.y = wi.steering;
  });
  m.root.visible = camMode !== 2 || state === 'garage';
}
// Dynamic resolution: if frames take too long, render fewer pixels (the HUD stays sharp); raise it again when there's headroom.
let dpr = DPR_MAX, ftAvg = 16.7, dprCool = 3, fpsT = 0, fpsN = 0;
function setResolution(r) {
  dpr = r; renderer.setPixelRatio(r); renderer.setSize(innerWidth, innerHeight);
  if (composer) { composer.setPixelRatio(r); composer.setSize(innerWidth, innerHeight); }
  pMat.uniforms.scale.value = innerHeight * r / 2;
}
function adaptResolution(raw) {
  ftAvg = lerp(ftAvg, raw * 1000, 0.05); dprCool -= raw;
  if (dprCool > 0 || document.hidden || raw > 0.25) return;
  if (ftAvg > 21 && dpr > DPR_MIN) { setResolution(Math.max(DPR_MIN, dpr * 0.85)); dprCool = 1.2; }
  else if (ftAvg < 14 && dpr < DPR_MAX) { setResolution(Math.min(DPR_MAX, dpr * 1.08)); dprCool = 4; }
  fpsT += raw; fpsN++;
  if (fpsT > 0.5) { const el = $('fps'); if (!el.classList.contains('hidden')) el.textContent = `${Math.round(fpsN / fpsT)} FPS · ${Math.round(dpr / DPR_MAX * 100)}% res`; fpsT = fpsN = 0; }
}
addEventListener('keydown', e => { if (e.code === 'KeyF' && !e.repeat && document.activeElement?.tagName !== 'INPUT') $('fps').classList.toggle('hidden'); });
function loop() {
  requestAnimationFrame(loop);
  if (window.__manual) return;
  const raw = clock.getDelta();
  adaptResolution(raw);
  tick(Math.min(raw, 0.05));
}
function tick(dt) {
  frame++;
  if (state === 'drive' || state === 'results') {
    readInput(dt);
    const locked = (race && (race.countdown > 0 || race.done)) || state === 'results';
    updateCar(dt, locked);
    world.step(1 / 120, dt, 8);
    collide();
    if (!race) updateFreeRoamEvents(dt);
    updateRace(dt);
    updateSkills(dt);
    updateHUD();
    if (frame % 2 === 0) drawMinimap();
  }
  updateRemotes(dt);
  netSendState(dt);
  updateCarVisual(dt);
  updateCamera(dt);
  updateReflections();
  windUniforms.uTime.value += dt;
  if (frame % 3 === 0) { window.__lodUpdate(camera.position); grassField(camera.position); }
  updateParticles(dt);
  updateAudio();
  updateTimeOfDay(dt);
  skyDome.position.copy(camera.position);
  sun.position.copy(car.pos).addScaledVector(sunDir, 250); sun.target.position.copy(car.pos);
  if (car.mesh) {
    const r = car.mesh.root, fz = car.mesh.S.wb[0] + 0.9;
    headLights.forEach((l, i) => {
      l.position.set((i ? 0.6 : -0.6), 0.75, fz).applyMatrix4(r.matrixWorld);
      l.target.position.set((i ? 0.9 : -0.9), -0.6, fz + 28).applyMatrix4(r.matrixWorld);
    });
  }
  waterNor.offset.x += dt * 0.004; waterNor.offset.y += dt * 0.0025;
  markers.forEach((m, i) => m.children[0].material.opacity = 0.16 + Math.sin(performance.now() / 300 + i) * 0.06);
  if (!window.__noRender) composer ? composer.render(dt) : renderer.render(scene, camera);
}

window.__CAR_TPL = CAR_TPL; window.__groundAt = groundAt; window.__bridgeAt = bridgeAt;
window.__setHour = h => { gameHour = h; save.timeMode = 'auto'; };
window.__setCar = k => { save.owned.includes(k) || save.owned.push(k); save.car = k; buildPlayerCar(k); };
// ---------- start ----------
LOAD.classList.add('hidden'); $('startBtn').classList.remove('hidden');
$('startBtn').onclick = async () => {
  initAudio(); if (audio && audio.ctx.state === 'suspended') audio.ctx.resume();
  if (isTouch) {
    try { await document.documentElement.requestFullscreen?.(); } catch { }
    try { await screen.orientation?.lock?.('landscape'); } catch { }
    setupTouch();
    if (save.tilt) $('steerPad').style.visibility = 'hidden';
  }
  $('title').classList.add('hidden'); $('hud').classList.remove('hidden');
  state = 'drive'; checkOrientation();
  popup(`Welcome to ${meta.name}!`, 'gold');
  setTimeout(() => popup('Drive into a glowing beacon to start an event', ''), 1500);
};
document.addEventListener('visibilitychange', () => { if (!audio) return; document.hidden ? audio.ctx.suspend() : audio.ctx.resume(); });
loop();
window.__game = { touch, tick, grassField, drawMinimap, updateHUD, updateCamera, updateCarVisual, updateParticles, get chassis() { return chassis; }, get vehicle() { return vehicle; }, world, heightAt, car, routes, bridges, startEvent, EVENTS, get state() { return state; }, set state(v) { state = v; }, input, keys, camera, placeCar, renderer, scene, mainRoad, net, remotes };

// Converts a downloaded real-car glTF into the layout the game expects (PRIVATE USE ONLY: these are
// trademarked real-car designs, see CREDITS.md).
//   - every mesh is baked to world space, turned so the nose points +z, scaled to the real car length,
//     centred on x/z and set on y = 0
//   - wheel geometry goes under WheelFrontL / WheelFrontR / WheelRearL / WheelRearR nodes
//     ("nodes" mode: by source node name; "auto" mode: every triangle inside a tyre's cylinder)
//   - materials are renamed to the names main.js looks for: Paint*, Tire, Brake, Headlight, Brakelight
//   - simplified and meshopt/webp compressed
//
// usage: node tools/import_real_car.mjs <preset> <in.glb> <out.glb>
//        presets: ferrari458, porsche911, challenger   (needs @gltf-transform/*, meshoptimizer, draco3dgltf, sharp)
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { dedup, weld, simplify, prune, meshopt, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';

const PRESETS = {
  // three.js examples "ferrari.glb" (Ferrari 458 Italia by vicent091036, Sketchfab, CC BY 4.0)
  ferrari458: {
    length: 4.527, yaw: 180, maxTris: 120000, simplifyError: 0.02,
    wheels: 'nodes', wheelNodes: { WheelFrontL: 'wheel_fl', WheelFrontR: 'wheel_fr', WheelRearL: 'wheel_rl', WheelRearR: 'wheel_rr' },
    brakeNodes: /^brake$/,
    rename: { Body_Color: 'Paint', Tires: 'Tire', Taillight_Glass: 'Brakelight', Projector_Glass: 'Headlight' },
    // the file ships flat materials (three.js sets them in code): give them real PBR values
    pbr: {
      Glass_Gray: { color: [0.06, 0.07, 0.08, 0.35], metal: 0.9, rough: 0.05, blend: true },
      Projector_Glass: { color: [0.9, 0.9, 0.9, 0.6], metal: 0.5, rough: 0.05, blend: true },
      Taillight_Glass: { color: [0.75, 0.02, 0.02, 0.85], metal: 0.3, rough: 0.1 },
      metal_chrome: { metal: 1, rough: 0.12 }, metal_gray: { metal: 0.9, rough: 0.3 },
      Tire: { metal: 0, rough: 0.92 }, Tires: { metal: 0, rough: 0.92 }, plastic_gray: { metal: 0, rough: 0.6 },
      Carbon_Fiber: { color: [0.08, 0.08, 0.09, 1], metal: 0.4, rough: 0.35 }, Leather: { metal: 0, rough: 0.7 },
      Ferrari_Yellow: { metal: 0.3, rough: 0.4 },
    },
  },
  // "Free Porsche 911 Carrera 4S" by Lionsharp Studios (Sketchfab, CC BY 4.0), via github.com/HoanghoDev/3dmodel
  porsche911: {
    length: 4.499, yaw: 0, maxTris: 110000,
    drop: { nodes: /^(Plane|Hemi(\.\d+)?)$/, mats: /^coat$/ },   // ground plane, lights, a transparent second shell over the body
    wheels: 'auto', tireMat: 'rubber', wheelSrcNodes: /^Cylinder\.00[01]$/,   // the front wheels are modelled steered
    rename: { paint: 'Paint', rubber: 'Tire', 'Material.001': 'Brake', lights: 'Headlight' },
    splitMat: { 'Plane.001': 'Brakelight' },   // the rear lamp cluster shares a textured material with the front
  },
  // "Dodge Challenger" (Sketchfab), via github.com/HoanghoDev/3dmodel
  challenger: {
    length: 5.017, yaw: 0, maxTris: 110000,
    drop: { mats: /^wire_/ },   // ground plane
    wheels: 'auto', tireMat: 'Material__301',
    rename: { '01___Default': 'Paint', Material__301: 'Tire', Material__304: 'Brakelight', Material__300: 'Headlight' },
  },
};

const [, , presetName, inp, out] = process.argv;
const P = PRESETS[presetName];
if (!P || !inp || !out) { console.log('usage: node tools/import_real_car.mjs <' + Object.keys(PRESETS).join('|') + '> in.glb out.glb'); process.exit(1); }
await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder,
});
const doc = await io.read(inp);
const root = doc.getRoot(), scene = root.listScenes()[0], buffer = root.listBuffers()[0];
root.listExtensionsUsed().filter(e => e instanceof KHRDracoMeshCompression).forEach(e => e.dispose());

// ---------- small matrix helpers (column-major, like glTF) ----------
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const apply = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
const applyDir = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
const ancestors = n => { const a = []; for (let p = n; p; p = p.getParentNode()) a.push(p); return a; };

// ---------- 1. drop unwanted parts ----------
for (const n of root.listNodes()) {
  const mats = n.getMesh()?.listPrimitives().map(p => p.getMaterial()?.getName() || '') || [];
  if (P.drop?.nodes?.test(n.getName())) { n.dispose(); continue; }
  if (P.drop?.mats && n.getMesh()) for (const p of n.getMesh().listPrimitives()) if (P.drop.mats.test(p.getMaterial()?.getName() || '')) p.dispose();
}
for (const m of root.listMaterials()) if (P.drop?.mats?.test(m.getName())) m.dispose();

// ---------- 2. collect every primitive as world-space triangle soup ----------
// each part: { mat, src node name, wheel tag (nodes mode), pos Float32Array, other attrs, idx Uint32Array }
const parts = [];
for (const n of root.listNodes()) {
  const mesh = n.getMesh(); if (!mesh) continue;
  const chain = ancestors(n);
  const M = n.getWorldMatrix();
  let wheel = null;
  if (P.wheels === 'nodes') for (const [tag, name] of Object.entries(P.wheelNodes)) if (chain.some(a => a.getName() === name)) wheel = tag;
  const brake = !!(P.brakeNodes && P.brakeNodes.test(n.getName()));
  for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== 4) continue;
    const posA = prim.getAttribute('POSITION'); if (!posA) continue;
    const count = posA.getCount();
    const attrs = {};
    const pm = prim.getMaterial();
    // UVs on an untextured material are only seams that stop the simplifier collapsing edges
    const textured = pm && [pm.getBaseColorTexture(), pm.getNormalTexture(), pm.getMetallicRoughnessTexture(), pm.getEmissiveTexture(), pm.getOcclusionTexture()].some(Boolean);
    for (const sem of prim.listSemantics()) {
      if (!/^(POSITION|NORMAL|TEXCOORD_0|COLOR_0)$/.test(sem)) continue;
      if (sem === 'TEXCOORD_0' && !textured) continue;
      const a = prim.getAttribute(sem), size = a.getElementSize(), arr = new Float32Array(count * size), el = [];
      for (let i = 0; i < count; i++) { a.getElement(i, el); for (let k = 0; k < size; k++) arr[i * size + k] = el[k]; }
      attrs[sem] = { size, arr };
    }
    // bake the node transform
    const p = attrs.POSITION.arr;
    for (let i = 0; i < count; i++) { const v = apply(M, p[i * 3], p[i * 3 + 1], p[i * 3 + 2]); p.set(v, i * 3); }
    if (attrs.NORMAL) { const q = attrs.NORMAL.arr; const flip = det3(M) < 0;
      for (let i = 0; i < count; i++) { let v = applyDir(M, q[i * 3], q[i * 3 + 1], q[i * 3 + 2]); const l = Math.hypot(...v) || 1; q.set(v.map(x => x / l), i * 3); } void flip; }
    const ia = prim.getIndices();
    const idx = ia ? Uint32Array.from(ia.getArray()) : Uint32Array.from({ length: count }, (_, i) => i);
    if (det3(M) < 0) for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
    let mat = prim.getMaterial();
    if (P.splitMat?.[n.getName()] && mat) { mat = mat.clone().setName(P.splitMat[n.getName()]); }
    parts.push({ mat, name: n.getName(), wheel, brake, attrs, idx });
  }
}
function det3(m) { return m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]); }

// ---------- 3. orient (nose +z), scale to real length, sit on the ground ----------
{
  const a = P.yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  for (const pt of parts) for (const sem of ['POSITION', 'NORMAL']) { const A = pt.attrs[sem]; if (!A) continue;
    for (let i = 0; i < A.arr.length; i += 3) { const x = A.arr[i], z = A.arr[i + 2]; A.arr[i] = c * x + s * z; A.arr[i + 2] = -s * x + c * z; } }
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const pt of parts) { const p = pt.attrs.POSITION.arr; for (const t of pt.idx) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[t * 3 + k]); hi[k] = Math.max(hi[k], p[t * 3 + k]); } }
  const k = P.length / (hi[2] - lo[2]), cx = (lo[0] + hi[0]) / 2, cz = (lo[2] + hi[2]) / 2;
  for (const pt of parts) { const p = pt.attrs.POSITION.arr; for (let i = 0; i < p.length; i += 3) { p[i] = (p[i] - cx) * k; p[i + 1] = (p[i + 1] - lo[1]) * k; p[i + 2] = (p[i + 2] - cz) * k; } }
  console.log(presetName, 'scale', k.toFixed(4), 'size', ((hi[0] - lo[0]) * k).toFixed(2), ((hi[1] - lo[1]) * k).toFixed(2), P.length);
}

// ---------- 4. auto wheels: find the four tyres, then claim every triangle inside each tyre cylinder ----------
const TAG = (x, z) => 'Wheel' + (z > 0 ? 'Front' : 'Rear') + (x > 0 ? 'L' : 'R');
if (P.wheels === 'auto') {
  const box = {};
  for (const pt of parts) {
    if (pt.mat?.getName() !== P.tireMat) continue;
    const p = pt.attrs.POSITION.arr;
    for (const t of pt.idx) { const x = p[t * 3], y = p[t * 3 + 1], z = p[t * 3 + 2], tag = TAG(x, z);
      const b = box[tag] || (box[tag] = { lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] });
      [x, y, z].forEach((v, k) => { b.lo[k] = Math.min(b.lo[k], v); b.hi[k] = Math.max(b.hi[k], v); }); }
  }
  const W = Object.entries(box).map(([tag, b]) => ({ tag, c: b.lo.map((v, k) => (v + b.hi[k]) / 2), r: (b.hi[1] - b.lo[1]) / 2 }));
  if (W.length !== 4) throw new Error('expected 4 tyres, found ' + W.map(w => w.tag));
  // tyre width from the tread only (vertices near the outer radius): other parts sharing the rubber
  // material (inner liners, sidewall details) must not widen the wheel
  for (const w of W) {
    let lo = 1e9, hi = -1e9;
    for (const pt of parts) { if (pt.mat?.getName() !== P.tireMat) continue; const p = pt.attrs.POSITION.arr;
      for (const t of pt.idx) { const x = p[t * 3], y = p[t * 3 + 1], z = p[t * 3 + 2];
        if (TAG(x, z) === w.tag && Math.hypot(y - w.c[1], z - w.c[2]) > w.r * 0.85) { lo = Math.min(lo, x); hi = Math.max(hi, x); } } }
    w.c[0] = (lo + hi) / 2; w.hw = (hi - lo) / 2;
  }
  W.forEach(w => console.log(' ', w.tag, 'centre', w.c.map(v => v.toFixed(2)).join(','), 'r', w.r.toFixed(3), 'half width', w.hw.toFixed(3)));
  const inWheel = (x, y, z) => W.find(w => Math.abs(x - w.c[0]) <= w.hw * 1.25 + 0.02 && Math.hypot(y - w.c[1], z - w.c[2]) <= w.r * 1.05);
  const split = [];
  for (const pt of parts) {
    const p = pt.attrs.POSITION.arr, groups = new Map(), whole = P.wheelSrcNodes?.test(pt.name);
    for (let t = 0; t < pt.idx.length; t += 3) {
      const a = pt.idx[t] * 3, b = pt.idx[t + 1] * 3, c = pt.idx[t + 2] * 3;
      let g;
      if (whole) g = TAG((p[a] + p[b] + p[c]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3);   // a node that is only wheels (steered wheels too)
      else {
        // a triangle belongs to a wheel only if all three corners are inside it (keeps fenders/arches on the body)
        const wa = inWheel(p[a], p[a + 1], p[a + 2]), wb = inWheel(p[b], p[b + 1], p[b + 2]), wc = inWheel(p[c], p[c + 1], p[c + 2]);
        g = wa && wa === wb && wb === wc ? wa.tag : null;
      }
      if (!groups.has(g)) groups.set(g, []); groups.get(g).push(pt.idx[t], pt.idx[t + 1], pt.idx[t + 2]);
    }
    for (const [g, list] of groups) split.push({ ...pt, wheel: g, idx: Uint32Array.from(list) });
  }
  parts.length = 0; parts.push(...split);
}

// ---------- 5. rebuild the scene: Body + four wheel groups ----------
for (const n of root.listNodes()) n.dispose();
for (const m of root.listMeshes()) m.dispose();
const body = doc.createNode('Body'); scene.addChild(body);
const groups = { Body: body };
for (const tag of ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR']) { groups[tag] = doc.createNode(tag); scene.addChild(groups[tag]); }
let tris = 0, k = 0;
for (const pt of parts) {
  if (!pt.idx.length) continue;
  // compact to the vertices this piece uses
  const map = new Map(), order = [];
  const idx = new Uint32Array(pt.idx.length);
  pt.idx.forEach((v, i) => { let m = map.get(v); if (m === undefined) { m = order.length; map.set(v, m); order.push(v); } idx[i] = m; });
  const prim = doc.createPrimitive().setMaterial(pt.mat || null);
  for (const [sem, { size, arr }] of Object.entries(pt.attrs)) {
    const o = new Float32Array(order.length * size);
    order.forEach((v, i) => { for (let c = 0; c < size; c++) o[i * size + c] = arr[v * size + c]; });
    prim.setAttribute(sem, doc.createAccessor().setType(size === 2 ? 'VEC2' : size === 3 ? 'VEC3' : 'VEC4').setArray(o).setBuffer(buffer));
  }
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer));
  tris += idx.length / 3;
  const nodeName = (pt.wheel || 'Body') + '_' + (k++) + (pt.wheel && (pt.brake) ? '_Brake' : '');
  const node = doc.createNode(nodeName).setMesh(doc.createMesh(nodeName).addPrimitive(prim));
  groups[pt.wheel || 'Body'].addChild(node);
}
for (const tag of Object.keys(groups)) if (!groups[tag].listChildren().length) throw new Error('nothing assigned to ' + tag);

// ---------- 6. materials ----------
for (const m of root.listMaterials()) {
  const n = m.getName(), fix = P.pbr?.[n];
  if (fix) {
    if (fix.color) m.setBaseColorFactor(fix.color);
    if (fix.metal !== undefined) m.setMetallicFactor(fix.metal);
    if (fix.rough !== undefined) m.setRoughnessFactor(fix.rough);
    m.setAlphaMode(fix.blend ? 'BLEND' : 'OPAQUE');
  }
  if (P.rename?.[n]) m.setName(P.rename[n]);
}

// ---------- 7. simplify + compress ----------
const ratio = Math.min(1, P.maxTris / tris);
await doc.transform(
  prune({ keepLeaves: false }), dedup(), weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio, error: P.simplifyError ?? 0.004, lockBorder: false }),
  prune({ keepLeaves: true }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
let after = 0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) after += p.getIndices().getCount() / 3;
const b = getBounds(scene);
console.log(presetName, Math.round(tris), '->', Math.round(after), 'tris; bounds', b.min.map(v => v.toFixed(2)).join(','), '/', b.max.map(v => v.toFixed(2)).join(','));
await io.write(out, doc);
console.log('wrote', out);

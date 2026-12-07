// Simplifies and meshopt-compresses the CC BY 4.0 "Collect Cars" models (github.com/drcollect/collect-cars).
// usage: node pack_cars.mjs in.glb out.glb [maxTriangles]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { dedup, weld, simplify, prune, meshopt } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
const [inp, out, maxT = '45000'] = process.argv.slice(2);
await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule(), 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inp);
doc.getRoot().listExtensionsUsed().filter(e => e instanceof KHRDracoMeshCompression).forEach(e => e.dispose());
const tris = () => { let t = 0; for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) t += p.getIndices().getCount() / 3; return t; };
const t0 = tris(), ratio = Math.min(1, +maxT / t0);
await doc.transform(dedup(), weld(), simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.0008, lockBorder: true }), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(out, doc);
console.log(inp, Math.round(t0), '->', Math.round(tris()), 'tris');

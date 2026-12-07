// Compresses ez-tree (MIT) GLB exports: simplify bark only (leaf cards kept), WebP textures, meshopt.
// usage: node pack_trees.mjs <in_dir> <out_dir> name...
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, weld, simplifyPrimitive, textureCompress, meshopt, flatten, join } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp'; import path from 'node:path';
const [src, out, ...names] = process.argv.slice(2);
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
for (const name of names) {
  const doc = await io.read(path.join(src, name + '.glb'));
  await doc.transform(flatten(), join(), weld());
  const report = [];
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
    const mat = p.getMaterial(), leaf = mat && mat.getAlphaMode() !== 'OPAQUE', before = p.getIndices().getCount() / 3;
    if (!leaf) simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio: 0.12, error: 0.01 });
    report.push(`${leaf ? 'leaves' : 'bark'} ${before}->${p.getIndices().getCount() / 3}`);
  }
  await doc.transform(prune(), dedup(), textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 82 }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(path.join(out, name + '.glb'), doc);
  console.log(name, report.join(', '));
}

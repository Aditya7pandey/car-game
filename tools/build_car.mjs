// Prepares an unbranded, web-optimised car model.
// Source: Khronos glTF-Sample-Assets "CarConcept" - (c) 2024 Darmstadt Graphics Group GmbH, model & textures by
// Eric Chadwick, CC BY 4.0 (based on a CC0 model by "Unity Fan"). Khronos logos are removed here: the
// licence plate and steering-wheel emblem are deleted and the logo tyre-sidewall textures are blanked.
//
// usage: node tools/build_car.mjs <in.glb> <out.glb>      (needs @gltf-transform/*, meshoptimizer, sharp)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, textureCompress, meshopt, weld, resample } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [, , inp, out] = process.argv;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inp);
const root = doc.getRoot();

// 1. delete branded parts
for (const n of root.listNodes()) {
  if (['License Plate', 'InteriorSteeringEmblem'].includes(n.getName())) { n.dispose(); console.log('removed', n.getName()); }
}
// 2. blank logo textures on the tyre sidewalls
const flat = async (w, h, rgb) => sharp({ create: { width: w, height: h, channels: 3, background: rgb } }).png().toBuffer();
for (const m of root.listMaterials()) {
  if (m.getName() === 'Tireside') {
    const bc = m.getBaseColorTexture(); if (bc) bc.setImage(await flat(16, 16, { r: 28, g: 28, b: 28 })).setMimeType('image/png');
    const nm = m.getNormalTexture(); if (nm) { m.setNormalTexture(null); }
    console.log('blanked tyre sidewall textures');
  }
  if (m.getName() === 'License') m.setBaseColorTexture(null);
}
// 3. optimise for the web
await doc.transform(
  prune(), dedup(), weld(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
await io.write(out, doc);
console.log('wrote', out);

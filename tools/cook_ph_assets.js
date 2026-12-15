#!/usr/bin/env node
// ============================================================
// tools/cook_ph_assets.js — AAA asset-cooking pipeline for
// Poly Haven glTF models in assets/models/ph/.
//
// Uses @gltf-transform + meshoptimizer to decimate offline
// photogrammetry scans down to real-time game triangle budgets
// while preserving exact node names, UVs, normals, and paths,
// and downscales 1K+ PBR textures to crisp 512px JPEGs.
// ============================================================

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
const { weld, simplify, dedup, prune } = require('@gltf-transform/functions');
const { MeshoptSimplifier } = require('meshoptimizer');

const PH_DIR = path.resolve(__dirname, '..', 'assets', 'models', 'ph');

// Per-slug target triangle budgets (per whole model or modular kit)
// Kits with many instanced parts get tighter per-part budgets.
const TARGET_TRIS = {
  modular_chainlink_fence: 3200, // instanced dozens of times!
  fire_hydrant: 1100,
  bark_debris_01: 900,
  planter_box_01: 1200,
  metal_trash_can: 1100,
  tool_cart: 2200,
  metal_jerrycan: 900,
  old_gas_mask: 1200,
  Barrel_01: 900,
  Barrel_02: 900,
  barrel_03: 900,
  ammo_box: 1000,
  metal_toolbox: 1100,
  propane_tank: 1000,
  old_military_crate: 1000,
  plastic_crate_01: 1100,
  plastic_crate_02: 1100,
  plastic_crate_03: 1100,
  compost_bags: 900,
};
const DEFAULT_MAX_TRIS = 1400;
const TEX_MAX_DIM = 512;

function countDocTris(doc) {
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      if (idx) tris += Math.floor(idx.getCount() / 3);
      else if (pos) tris += Math.floor(pos.getCount() / 3);
    }
  }
  return tris;
}

async function cookTextures(slugDir) {
  const texDir = path.join(slugDir, 'textures');
  if (!fs.existsSync(texDir)) return { count: 0, savedBytes: 0 };
  let count = 0, savedBytes = 0;
  for (const f of fs.readdirSync(texDir)) {
    if (!/\.(jpe?g|png)$/i.test(f)) continue;
    const fp = path.join(texDir, f);
    const before = fs.statSync(fp).size;
    try {
      const meta = await sharp(fp).metadata();
      const isNormal = /nor|norm/i.test(f);
      const isAlpha = /wire/i.test(f);
      const maxDim = isAlpha ? 512 : TEX_MAX_DIM;
      if ((meta.width || 0) <= maxDim && (meta.height || 0) <= maxDim && before < 65000) continue;
      const pipe = sharp(fp).resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true });
      const buf = /\.png$/i.test(f)
        ? await pipe.png({ compressionLevel: 9 }).toBuffer()
        : await pipe.jpeg({ quality: isNormal ? 86 : 80, mozjpeg: true }).toBuffer();
      if (buf.length < before) {
        fs.writeFileSync(fp, buf);
        savedBytes += (before - buf.length);
        count++;
      }
    } catch (e) {
      console.warn('  tex skip', f, e.message);
    }
  }
  return { count, savedBytes };
}

async function main() {
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const slugs = fs.readdirSync(PH_DIR).filter(d => fs.statSync(path.join(PH_DIR, d)).isDirectory()).sort();

  let grandBeforeTris = 0, grandAfterTris = 0;
  let grandBeforeBytes = 0, grandAfterBytes = 0;

  for (const slug of slugs) {
    const slugDir = path.join(PH_DIR, slug);
    const gltfName = fs.readdirSync(slugDir).find(f => f.endsWith('.gltf'));
    if (!gltfName) continue;
    const gltfPath = path.join(slugDir, gltfName);
    const binPath = path.join(slugDir, fs.readdirSync(slugDir).find(f => f.endsWith('.bin')) || '');

    const beforeBin = fs.existsSync(binPath) ? fs.statSync(binPath).size : 0;
    const doc = await io.read(gltfPath);
    const beforeTris = countDocTris(doc);
    const budget = TARGET_TRIS[slug] || DEFAULT_MAX_TRIS;

    let afterTris = beforeTris;
    if (beforeTris > budget * 1.15) {
      const ratio = Math.max(0.015, Math.min(0.95, budget / beforeTris));
      await doc.transform(
        dedup(),
        weld({ tolerance: 0.0005 }),
        simplify({
          simplifier: MeshoptSimplifier,
          ratio,
          error: 0.025,
          lockBorder: false,
        }),
        prune()
      );
      afterTris = countDocTris(doc);
      // If lock/topology held it high, run one slightly looser pass
      if (afterTris > budget * 1.8) {
        const ratio2 = Math.max(0.01, Math.min(0.85, budget / afterTris));
        await doc.transform(
          weld({ tolerance: 0.008 }),
          simplify({
            simplifier: MeshoptSimplifier,
            ratio: ratio2,
            error: 0.35,
            lockBorder: false,
          }),
          prune()
        );
        afterTris = countDocTris(doc);
      }
      await io.write(gltfPath, doc);
    }

    const texRes = await cookTextures(slugDir);
    const afterBin = fs.existsSync(binPath) ? fs.statSync(binPath).size : 0;
    grandBeforeTris += beforeTris;
    grandAfterTris += afterTris;
    grandBeforeBytes += beforeBin + texRes.savedBytes;
    grandAfterBytes += afterBin;

    console.log(
      `${slug.padEnd(28)} tris: ${String(beforeTris).padStart(7)} -> ${String(afterTris).padStart(6)} ` +
      `(${Math.round((1 - afterTris / Math.max(1, beforeTris)) * 100)}%) | ` +
      `bin: ${(beforeBin / 1024).toFixed(0)}K -> ${(afterBin / 1024).toFixed(0)}K | tex-${texRes.count} (-${(texRes.savedBytes / 1024).toFixed(0)}K)`
    );
  }

  console.log('-------------------------------------------------------------------');
  console.log(
    `TOTAL TRIS: ${grandBeforeTris.toLocaleString()} -> ${grandAfterTris.toLocaleString()} ` +
    `(-${Math.round((1 - grandAfterTris / Math.max(1, grandBeforeTris)) * 100)}%)`
  );
  console.log(
    `TOTAL BIN+TEX SAVED: ${((grandBeforeBytes - grandAfterBytes) / (1024 * 1024)).toFixed(1)} MB`
  );
}

main().catch(e => { console.error(e); process.exit(1); });

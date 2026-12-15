// fetch_ph.js — download PolyHaven CC0 assets (models + textures) into
// assets/. Usage: node fetch_ph.js [--models] [--textures] [--dry]
// Models land in assets/models/ph/<id>/ mirroring the .gltf's relative
// include paths; textures land in assets/textures/<id>/ as
// <id>_diff|nor_gl|rough_1k.jpg (matching the phTexture() convention).
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DRY = process.argv.includes('--dry');
const WANT_MODELS = !process.argv.includes('--textures') || process.argv.includes('--models');
const WANT_TEX = process.argv.includes('--textures');
const RES = '1k';

// ---- picks ----------------------------------------------------------------
// TK prop models — realistic PolyHaven scans. Multiple variants per prop
// type give the spawn table visual variety.
const MODELS = {
  barrel: ['Barrel_01', 'Barrel_02', 'barrel_03'],
  crate:  ['plastic_crate_01', 'plastic_crate_02', 'plastic_crate_03', 'old_military_crate'],
  boulder:['boulder_01', 'moon_rock_01', 'moon_rock_02', 'moon_rock_03', 'moon_rock_04',
           'namaqualand_boulder_02', 'namaqualand_boulder_03'],
  stone:  ['moon_rock_05', 'moon_rock_06', 'moon_rock_07', 'rock_09', 'sand_rocks_small_01'],
  blade:  ['fish_knife', 'ornate_medieval_dagger'],
};
// PBR texture sets — same <id>_diff/nor_gl/rough convention as existing.
const TEXTURES = [
  'aerial_grass_rock',   // terrain grass
  'brown_mud_03',        // dirt/mud
  'bark_brown_02',       // tree bark
  'forest_leaves_02',    // foliage / leaf litter
  'wood_table_worn',     // worn wood surface
  'brown_planks_03',     // wood planks
  'metal_plate',         // bare metal
  'green_metal_rust',    // painted/rusty metal
  'clay_roof_tiles',     // roofing
  'rock_boulder_dry',    // rock/boulder surfaces
  'lichen_rock',         // rock variety
  'leafy_grass',         // grass tufts / bushes
];

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
async function download(url, dest) {
  if (DRY) { console.log('  would get', url, '->', dest); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}
const mb = n => (n / 1048576).toFixed(1) + 'MB';

// ---- models ----------------------------------------------------------------
async function fetchModel(id) {
  const files = await getJson(`https://api.polyhaven.com/files/${id}`);
  const res = files.gltf && (files.gltf[RES] || files.gltf['2k']);
  const gltf = res && (res.gltf || res);
  if (!gltf || !gltf.url) { console.log(`  SKIP ${id}: no ${RES}/2k gltf`); return 0; }
  const dir = path.join(ROOT, 'assets', 'models', 'ph', id);
  let bytes = 0;
  await download(gltf.url, path.join(dir, path.basename(gltf.url)));
  bytes += gltf.size || 0;
  for (const rel of Object.keys(gltf.include || {})) {
    const inc = gltf.include[rel];
    await download(inc.url, path.join(dir, rel));
    bytes += inc.size || 0;
  }
  console.log(`  ${id}: ${mb(bytes)}`);
  return bytes;
}

// ---- textures ---------------------------------------------------------------
async function fetchTexture(id) {
  const files = await getJson(`https://api.polyhaven.com/files/${id}`);
  const dir = path.join(ROOT, 'assets', 'textures', id);
  let bytes = 0;
  const want = { diff: 'Diffuse', nor: 'nor_gl', rough: 'Rough' };
  for (const [short, key] of Object.entries(want)) {
    const entry = files[key];
    if (!entry) { console.log(`    ${id}: no ${key}`); continue; }
    const res = entry[RES] || entry['2k'] || Object.values(entry)[0];
    const fmt = res.jpg || res.png;
    if (!fmt) { console.log(`    ${id}: no file for ${key}`); continue; }
    const sfx = short === 'nor' ? 'nor_gl' : short; // match phTexture() convention
    const fname = `${id}_${sfx}_1k.${fmt.url.split('.').pop()}`;
    const dest = path.join(dir, fname);
    if (fs.existsSync(dest)) { bytes += fmt.size || 0; continue; } // already fetched
    await download(fmt.url, dest);
    bytes += fmt.size || 0;
  }
  console.log(`  ${id}: ${mb(bytes)}`);
  return bytes;
}

(async () => {
  if (WANT_MODELS) {
    console.log('== models ==');
    for (const [group, ids] of Object.entries(MODELS)) {
      console.log(`-- ${group} --`);
      for (const id of ids) {
        try { await fetchModel(id); }
        catch (e) { console.log(`  FAIL ${id}: ${e.message}`); }
      }
    }
  }
  if (WANT_TEX) {
    console.log('== textures ==');
    // verify ids exist first — PolyHaven slugs differ from guesses
    const all = await getJson('https://api.polyhaven.com/assets?t=textures');
    const valid = new Set(Object.keys(all));
    for (const id of TEXTURES) {
      if (!valid.has(id)) { console.log(`  SKIP ${id}: not a texture id`); continue; }
      try { await fetchTexture(id); }
      catch (e) { console.log(`  FAIL ${id}: ${e.message}`); }
    }
  }
})();

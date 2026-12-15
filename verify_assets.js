// Headless check: character + vehicle GLB asset maps.
// Every CHAR_GLB / CAR_GLB path must exist on disk and be a real GLB,
// every CHAR_KIND/CAR_POOL/_CIV_KEYS/CHAR_CLIP_ALIAS reference must
// resolve — catches the "kind key isn't a CHAR_GLB key" silent-null
// bug class (Dan spawned as a capsule for weeks because 'enforcer'
// was requested but only 'scifi_soldier' existed).
// Run: node verify_assets.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
stub.installDom();
// GLTFLoader lib on purpose — _gltfLoader/_carLoader stay null so
// preload*() no-op; the maps and helpers are still defined. THREE is
// needed: characters.js builds scratch quaternions at eval time.
stub.loadScripts(['lib/three.min.js', 'js/characters.js', 'js/vehicles.js']);
console.log('scripts loaded');

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

function glbOk(url) {
  const p = path.join(ROOT, url);
  if (!fs.existsSync(p)) return 'missing file';
  const fd = fs.openSync(p, 'r');
  const head = Buffer.alloc(4);
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'glTF') return 'not a GLB (bad magic)';
  const sz = fs.statSync(p).size;
  if (sz < 1024) return 'suspiciously small (' + sz + 'B)';
  return null;
}

// ---------- 1. every CHAR_GLB entry is a real GLB on disk ----------
for (const [key, url] of Object.entries(CHAR_GLB)) {
  const err = glbOk(url);
  check(!err, `CHAR_GLB.${key} -> ${url} ${err || 'ok'}`);
}

// ---------- 2. every CHAR_KIND resolves through CHAR_GLB ----------
for (const [kind, k] of Object.entries(CHAR_KIND)) {
  check(!!CHAR_GLB[k.key], `CHAR_KIND.${kind}.key '${k.key}' exists in CHAR_GLB`);
  check(k.height > 0.5 && k.height < 3, `CHAR_KIND.${kind}.height sane (${k.height})`);
}

// ---------- 3. pools/aliases reference valid keys ----------
for (const k of _CIV_KEYS) check(!!CHAR_GLB[k], `_CIV_KEYS '${k}' in CHAR_GLB`);
const STATES = ['idle', 'walk', 'run', 'attack', 'shoot', 'hit', 'death'];
for (const [key, alias] of Object.entries(CHAR_CLIP_ALIAS)) {
  check(!!CHAR_GLB[key], `CHAR_CLIP_ALIAS '${key}' in CHAR_GLB`);
  for (const [state, clip] of Object.entries(alias)) {
    check(STATES.includes(state), `CHAR_CLIP_ALIAS.${key} state '${state}' valid`);
    check(typeof clip === 'string' && clip.length > 0, `CHAR_CLIP_ALIAS.${key}.${state} -> '${clip}'`);
  }
}
for (const s of STATES) check(!!CHAR_ANIM_PREFS[s], `CHAR_ANIM_PREFS has '${s}'`);

// ---------- 4. every CAR_GLB entry is a real GLB + shared texture ----------
for (const [key, url] of Object.entries(CAR_GLB)) {
  const err = glbOk(url);
  check(!err, `CAR_GLB.${key} -> ${url} ${err || 'ok'}`);
}
check(fs.existsSync(path.join(ROOT, 'assets/vehicles/Textures/colormap.png')),
  'assets/vehicles/Textures/colormap.png exists (GLBs reference it externally)');

// ---------- 5. CAR_POOL entries resolve; carPick is deterministic ----------
for (const k of CAR_POOL) check(!!CAR_GLB[k], `CAR_POOL '${k}' in CAR_GLB`);
check(carPick(10, 20) === carPick(10, 20), 'carPick deterministic');
{
  let bad = 0;
  for (let x = -300; x <= 300; x += 37) for (let z = -300; z <= 300; z += 41) {
    if (!CAR_GLB[carPick(x, z)]) bad++;
  }
  check(bad === 0, `carPick returns valid keys across grid (${bad} bad)`);
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

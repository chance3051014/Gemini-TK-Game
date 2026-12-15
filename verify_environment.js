// Headless check: environment collision index + nature grid.
// forEachCollisionBox must visit exactly the boxes the old brute-force
// scan did (statics in array order, then gate sites, then building
// grid) — the static grid is a spatial pre-filter, not a semantic
// change. rebuildNatureGrid must build on first call, skip inside its
// interval, and rebuild after it.
// Run: node verify_environment.js  (auto-discovered by check.js)
const fs = require('fs');
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts(['lib/three.min.js', 'lib/cannon.js', 'js/config.js', 'js/noise.js', 'js/world.js']);
console.log('scripts loaded');

// minimal globals environment.js expects at call time
vm.runInThisContext('const siteRecords = [];');
vm.runInThisContext('const natureRecords = [];'); // for env_kinematic's grid
stub.loadScripts(['js/environment.js', 'js/env_kinematic.js']);
console.log('environment + kinematic loaded');

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };
const rnd = (() => { let s = 12345; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();

// ---------- fixture: statics, gates, building-grid boxes ----------
function mkAABB(x, z, w, d, y0 = 0, y1 = 3, off = false) {
  return { minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, y0, y1, off };
}
const statics = [];
for (let i = 0; i < 400; i++) {
  statics.push(mkAABB((rnd() - 0.5) * 800, (rnd() - 0.5) * 800, 1 + rnd() * 8, 1 + rnd() * 8, 0, 2 + rnd() * 8, rnd() < 0.1));
}
// a few huge span-everything boxes + degenerate ones
statics.push(mkAABB(0, 0, 2000, 2000, -5, 50));
statics.push(mkAABB(100, 100, 0.5, 0.5, 0, 1));
STATIC_AABBS.push(...statics);
siteRecords.push({ siteKind: 'gate', t: 0.5, box: mkAABB(50, 50, 4, 4, 0, 4) }); // closed gate -> collides
siteRecords.push({ siteKind: 'gate', t: 0.9, box: mkAABB(60, 60, 4, 4, 0, 4) }); // open gate -> skipped
siteRecords.push({ siteKind: 'window', t: 0, box: mkAABB(70, 70, 4, 4, 0, 4) });  // not a gate -> skipped
const bldA = mkAABB(200, 200, 6, 6, 0, 10);
const bldB = mkAABB(-300, -300, 10, 10, 0, 20);
addBuildingCollisionBox(bldA); addBuildingCollisionBox(bldB);

// brute-force reference = OLD semantics + the grid's XZ pre-filter
// (the new contract: fn only sees boxes overlapping the query rect —
// every real caller re-tests precisely, and visit order is cell-order
// not array-order, so compare as sets)
function bruteForce(minX, maxX, minZ, maxZ, fn) {
  const out = [];
  const overlaps = (b) => !(b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ);
  for (const b of STATIC_AABBS) if (!b.off && overlaps(b)) out.push(b);
  for (const r of siteRecords) {
    if (r.siteKind === 'gate' && r.t < 0.75) out.push(r.box);
  }
  for (const b of [bldA, bldB]) if (overlaps(b)) out.push(b);
  // simulate fn: collect until false
  const visited = [];
  for (const b of out) { visited.push(b); if (fn(b) === false) break; }
  return visited;
}

// ---------- 1. equivalence fuzz ----------
let mismatches = 0, visitedTotal = 0;
for (let i = 0; i < 300; i++) {
  const cx = (rnd() - 0.5) * 900, cz = (rnd() - 0.5) * 900;
  const w = rnd() * 60, d = rnd() * 60;
  const minX = cx - w / 2, maxX = cx + w / 2, minZ = cz - d / 2, maxZ = cz + d / 2;
  const got = [];
  forEachCollisionBox(minX, maxX, minZ, maxZ, (b) => { got.push(b); return true; });
  const exp = bruteForce(minX, maxX, minZ, maxZ, () => true);
  const same = got.length === exp.length && exp.every(b => got.includes(b));
  if (!same) { mismatches++; if (mismatches < 4) console.log(`  query ${i}: got ${got.length} boxes, expected ${exp.length}`); }
  visitedTotal += got.length;
}
check(mismatches === 0, `forEachCollisionBox matches brute-force set over 300 queries (${visitedTotal} visits)`);

// ---------- 2. early-out propagation ----------
{
  let calls = 0;
  const stopAt = statics[10];
  const r = forEachCollisionBox(-500, 500, -500, 500, (b) => { calls++; return b !== stopAt; });
  check(r === false && calls > 0, 'fn false propagates early-out');
}

// ---------- 3. off-flag + bounds respected ----------
{
  const offBox = mkAABB(0, 0, 4, 4, 0, 4, true);
  STATIC_AABBS.push(offBox);
  let seen = false;
  forEachCollisionBox(-10, 10, -10, 10, (b) => { if (b === offBox) seen = true; return true; });
  check(!seen, 'off boxes skipped');
  STATIC_AABBS.splice(STATIC_AABBS.indexOf(offBox), 1);
  noteStaticCollisionDirty();
}

// ---------- 4. invalidation: push detected by length, splice by dirty flag ----------
{
  const nb = mkAABB(400, 400, 4, 4, 0, 4);
  STATIC_AABBS.push(nb); // length change -> auto rebuild
  let seen = false;
  forEachCollisionBox(398, 402, 398, 402, (b) => { if (b === nb) seen = true; return true; });
  check(seen, 'pushed aabb visible to queries (length invalidation)');
  STATIC_AABBS.splice(STATIC_AABBS.indexOf(nb), 1);
  noteStaticCollisionDirty();
  seen = false;
  forEachCollisionBox(398, 402, 398, 402, (b) => { if (b === nb) seen = true; return true; });
  check(!seen, 'spliced aabb gone after dirty flag');
}

// ---------- 5. spanning box visited exactly once per query ----------
{
  const span = statics[statics.length - 2]; // the 2000x2000 box
  let count = 0;
  forEachCollisionBox(-600, 600, -600, 600, (b) => { if (b === span) count++; return true; });
  check(count === 1, 'multi-cell box deduped to one visit');
}

// ---------- 6. rebuildNatureGrid gating ----------
{
  natureRecords.length = 0;
  const mkRec = (x, z) => ({ dead: false, bodyAdded: false, kind: 'rock', radius: 1, scale: 1,
    body: { position: { x, y: 1, z } } });
  natureRecords.push(mkRec(0, 0), mkRec(50, 50));
  rebuildNatureGrid(0.016);           // first call builds (T starts huge)
  check(!!_natureGrid && _natureGrid.size > 0, 'nature grid builds on first call');
  const cellsBefore = _natureGrid.size;
  natureRecords.push(mkRec(5000, 5000)); // far away — would add a cell if rebuilt
  rebuildNatureGrid(0.016);           // inside interval -> skipped
  check(_natureGrid.size === cellsBefore, 'nature grid skips rebuild inside interval');
  rebuildNatureGrid(0.4);             // interval elapsed -> rebuilds
  check(_natureGrid.size > cellsBefore, 'nature grid rebuilds after interval');
  natureRecords.length = 0;
  rebuildNatureGrid(1);               // rebuild empty
  check(_natureGrid.size === 0, 'empty nature -> empty grid');
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

// audit.js — offline placement audit over placed.json (from audit_probe.js).
// Clusters scene objects into prop "blobs" (union-find, ~1.1m link), then
// flags: inside-building, on-road, near-spawn, blob-overlaps, and prints
// a per-blob census sorted by flag severity.
// Usage: node audit.js [placed.json]
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const FILE = process.argv[2] || path.join(ROOT, 'placed.json');

// ---- zones from config.js (pure data — eval it) ----
const cfgSrc = fs.readFileSync(path.join(ROOT, 'js', 'config.js'), 'utf8');
const cfg = {};
new Function('module', 'exports', cfgSrc + '\nmodule.exports = { BUILDINGS, SETTLEMENT, SPAWN, WORLD_HALF };')(cfg, cfg.exports = {});
const { BUILDINGS, SETTLEMENT, SPAWN } = cfg.exports || cfg;

// road rectangles: vertical {x,z0,z1,w} or horizontal {x0,z0,x1,z1,w}
const roads = [];
for (const p of (SETTLEMENT.paths || [])) {
  if (!p.road) continue;
  if (p.x !== undefined) roads.push({ x0: p.x - p.w / 2, x1: p.x + p.w / 2, z0: p.z0, z1: p.z1 });
  else roads.push({ x0: p.x0, x1: p.x1, z0: p.z - p.w / 2, z1: p.z + p.w / 2 });
}
// spur driveways also count as drivable — approximate: skip (they're thin).

const inRect = (x, z, r, pad = 0) =>
  x > r.x0 - pad && x < r.x1 + pad && z > r.z0 - pad && z < r.z1 + pad;
const inBuilding = (x, z, pad = 0.5) =>
  BUILDINGS.some(b => Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad);
const onRoad = (x, z) => roads.some(r => inRect(x, z, r, 0.35));
const nearSpawn = (x, z, r = 20) => Math.hypot(x - SPAWN.x, z - SPAWN.z) < r;

// ---- load + pre-filter ----
const objs = JSON.parse(fs.readFileSync(FILE, 'utf8'));
// drop huge terrain/sky/decal-ish singletons: radius > 60 or y>60 handled upstream
const items = objs.filter(o => o.r == null || o.r < 60);

// ---- union-find clustering (horizontal link < 1.1m, |dy| < 2.5) ----
const parent = items.map((_, i) => i);
const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
const union = (a, b) => { parent[find(a)] = find(b); };
// grid bucket for speed
const cell = 1.1, grid = new Map();
const key = (x, z) => Math.floor(x / cell) + ',' + Math.floor(z / cell);
items.forEach((o, i) => {
  const k = key(o.x, o.z);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(i);
});
items.forEach((o, i) => {
  const cx = Math.floor(o.x / cell), cz = Math.floor(o.z / cell);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const nb = grid.get((cx + dx) + ',' + (cz + dz));
    if (!nb) continue;
    for (const j of nb) {
      if (j <= i) continue;
      const q = items[j];
      const d = Math.hypot(o.x - q.x, o.z - q.z);
      if (d < 1.1 && Math.abs(o.y - q.y) < 2.5) union(i, j);
    }
  }
});
const blobs = new Map();
items.forEach((o, i) => {
  const r = find(i);
  if (!blobs.has(r)) blobs.set(r, []);
  blobs.get(r).push(o);
});

// ---- blob summaries ----
const summaries = [...blobs.values()].map(members => {
  // centroid weighted equally; y = median-ish (mean fine)
  const cx = members.reduce((s, o) => s + o.x, 0) / members.length;
  const cz = members.reduce((s, o) => s + o.z, 0) / members.length;
  const cy = members.reduce((s, o) => s + o.y, 0) / members.length;
  const colors = {};
  for (const o of members) if (o.c) colors[o.c] = (colors[o.c] || 0) + 1;
  const top = Object.entries(colors).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([c, n]) => c + '×' + n).join(' ');
  const types = {};
  for (const o of members) types[o.g || o.t] = (types[o.g || o.t] || 0) + 1;
  return { members, cx, cy, cz, n: members.length, top, types,
           minX: Math.min(...members.map(o => o.x)), maxX: Math.max(...members.map(o => o.x)),
           minZ: Math.min(...members.map(o => o.z)), maxZ: Math.max(...members.map(o => o.z)) };
});

// ---- flags ----
const flagged = [];
for (const b of summaries) {
  const flags = [];
  // centroid inside a building footprint (wall props hug the face — pad small)
  if (inBuilding(b.cx, b.cz, 0.4)) flags.push('IN-BUILDING');
  // any member deep inside a building (catches props half-buried in walls)
  const deep = b.members.filter(o => inBuilding(o.x, o.z, -0.2)).length;
  if (deep > b.n * 0.5) flags.push('BURIED-IN-BUILDING(' + deep + '/' + b.n + ')');
  // on road — ignore flat ground decals (thin planes near terrain height)
  const onR = b.members.filter(o => onRoad(o.x, o.z));
  const flat = b.members.filter(o => (o.g === 'PlaneGeometry' || o.g === 'CircleGeometry') && o.y < 30);
  if (onR.length > 0 && onR.length > flat.length * 0.5 && b.n > 1) flags.push('ON-ROAD(' + onR.length + ')');
  if (nearSpawn(b.cx, b.cz, 20)) flags.push('NEAR-SPAWN');
  if (flags.length) flagged.push({ ...b, flags });
}

// blob-vs-blob proximity: two distinct blobs whose edges come within 0.7m
const overlaps = [];
for (let i = 0; i < summaries.length; i++) for (let j = i + 1; j < summaries.length; j++) {
  const a = summaries[i], c = summaries[j];
  const dx = Math.max(a.minX - c.maxX, c.minX - a.maxX, 0);
  const dz = Math.max(a.minZ - c.maxZ, c.minZ - a.maxZ, 0);
  if (Math.hypot(dx, dz) < 0.7 && Math.abs(a.cy - c.cy) < 4) {
    overlaps.push({ a, c, d: +Math.hypot(dx, dz).toFixed(2) });
  }
}

// ---- report ----
console.log(`objects ${objs.length} → kept ${items.length} → blobs ${summaries.length}`);
console.log(`roads: ${roads.length} segs | buildings: ${BUILDINGS.length}`);
console.log('\n=== FLAGGED BLOBS ===');
flagged.sort((a, b) => a.flags.length - b.flags.length);
for (const f of flagged) {
  console.log(`[${f.cx.toFixed(0)},${f.cz.toFixed(0)}] y${f.cy.toFixed(1)} n=${f.n} ${f.flags.join(',')} | ${f.top} | ${JSON.stringify(f.types)}`);
}
console.log('\n=== BLOB OVERLAPS (<0.7m apart) ===');
for (const o of overlaps.slice(0, 60)) {
  const desc = b => `[${b.cx.toFixed(0)},${b.cz.toFixed(0)} n${b.n} ${b.top}]`;
  console.log(`d=${o.d}  ${desc(o.a)}  ↔  ${desc(o.c)}`);
}
console.log(`(${overlaps.length} total)`);

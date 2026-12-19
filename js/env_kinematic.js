// ============================================================
// env_kinematic.js — analytic collision for kinematic enemies/drones/hover
// vs static blocks, parked nature, each other, and the player
//
// kinematic entity collision — cannon only resolves pairs that
// include a dynamic body, so kinematic enemies and hovering
// drones would ghost through static blocks, parked nature,
// each other, and the player. Resolve those overlaps analytically.
// Everything is distance-culled to ~120 m of the player.
// ============================================================

const KINEMATIC_RANGE = 120;
const KINEMATIC_RANGE2 = KINEMATIC_RANGE * KINEMATIC_RANGE;
const NATURE_CELL = 20;
let _natureGrid = null;

// parked nature (not in the physics world) in a coarse spatial grid.
// Rebuilt ~2.5 Hz, not per-frame — parked records never move, so the
// grid only drifts on spawn/death/detach events and a sub-second stale
// window is invisible for these soft push-out collisions. Queries
// between rebuilds use the previous grid (natureGridNearby null-checks).
const NATURE_GRID_DT = 0.4;
let _natureGridT = 1e9; // force build on first call
function rebuildNatureGrid(dt) {
  _natureGridT += dt;
  if (_natureGridT < NATURE_GRID_DT) return;
  _natureGridT = 0;
  _natureGrid = new Map();
  for (const rec of natureRecords) {
    if (rec.dead || rec.bodyAdded) continue; // only parked records
    const p = rec._body ? rec._body.position : (rec.pos || (rec.body && rec.body.position));
    if (!p) continue;
    let r, y0, y1;
    if (rec.kind === 'tree' && rec.state === 'standing') {
      const gy = p.y - 1.6 * rec.scale;
      r = 0.5 * rec.scale;
      y0 = gy; y1 = gy + 3.1 * rec.scale;
    } else {
      r = rec.kind === 'tree' ? 1.35 * rec.scale : rec.radius;
      y0 = p.y - r; y1 = p.y + r;
    }
    const key = (Math.floor(p.x / NATURE_CELL) + 512) * 2048 + (Math.floor(p.z / NATURE_CELL) + 512);
    let arr = _natureGrid.get(key);
    if (!arr) _natureGrid.set(key, arr = []);
    arr.push({ x: p.x, z: p.z, r, y0, y1 });
  }
}

// visit parked-nature colliders near (px,pz); cb(c) for each candidate
function natureGridNearby(px, pz, r, y0, y1, reach, cb) {
  if (!_natureGrid) return;
  const c0x = Math.floor((px - reach) / NATURE_CELL), c1x = Math.floor((px + reach) / NATURE_CELL);
  const c0z = Math.floor((pz - reach) / NATURE_CELL), c1z = Math.floor((pz + reach) / NATURE_CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const arr = _natureGrid.get((cx + 512) * 2048 + (cz + 512));
      if (!arr) continue;
      for (const c of arr) {
        if (c.y1 < y0 || c.y0 > y1) continue;
        const dx = px - c.x, dz = pz - c.z;
        const rr = c.r + r;
        if (dx * dx + dz * dz < rr * rr) cb(c);
      }
    }
  }
}

// push a circle (px,pz,r over y0..y1) out of a list of AABBs
function circlePushOutAABBs(boxes, px, pz, r, y0, y1, out) {
  if (!isFinite(px + pz + r + y0 + y1)) return; // never let NaN in — it spreads
  for (const b of boxes) {
    if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) continue;
    if (y1 < b.y0 || y0 > b.y1) continue;
    const cx = Math.max(b.minX, Math.min(px, b.maxX));
    const cz = Math.max(b.minZ, Math.min(pz, b.maxZ));
    const dx = px - cx, dz = pz - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 < 0.0001) {
      // center inside the box — eject along smallest penetration
      const pl = px - b.minX, pr = b.maxX - px, pt = pz - b.minZ, pb = b.maxZ - pz;
      const m = Math.min(pl, pr, pt, pb);
      if (m === pl) out.x -= (pl + r);
      else if (m === pr) out.x += (pr + r);
      else if (m === pt) out.z -= (pt + r);
      else out.z += (pb + r);
    } else {
      const d = Math.sqrt(d2), push = (r - d) / d;
      out.x += dx * push; out.z += dz * push;
    }
  }
}

// static grid boxes + dynamic/held rubble boxes near (px,pz)
function kinematicWorldBoxes(px, pz, r) {
  const boxes = [];
  forEachCollisionBox(px - r, px + r, pz - r, pz + r, (b) => { boxes.push(b); return true; });
  if (typeof buildingBlockColliders === 'function') {
    for (const b of buildingBlockColliders(px, pz)) boxes.push(b);
  }
  return boxes;
}

// push out of PARKED nature via the spatial grid — dynamic nature is
// moved by cannon contacts already, so it doesn't need manual push
function circlePushOutNature(px, pz, r, y0, y1, out) {
  if (!isFinite(px + pz + r + y0 + y1)) return;
  natureGridNearby(px, pz, r, y0, y1, r + 4, (c) => {
    if (!isFinite(c.x + c.z + c.r + c.y0 + c.y1)) return;
    const dx = px - c.x, dz = pz - c.z;
    const rr = c.r + r;
    const d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 0.0001) {
      const d = Math.sqrt(d2), push = (rr - d) / d;
      out.x += dx * push; out.z += dz * push;
    }
  });
}

function enemyWorldPush(e, d2Player) {
  const p = e.body.position;
  const R = e.boss ? 0.85 : 0.5; // matches the boss's wider hitbox
  const out = { x: 0, z: 0 };
  // boxes whose top sits at foot level are floors the enemy stands on
  // (pinned slabs etc.) — filtering them stops the wall-push sliding
  // them off their own footing
  const feetY = p.y - (e.lift || 0.75);
  const boxes = kinematicWorldBoxes(p.x, p.z, R).filter(b => b.y1 > feetY + 0.06);
  circlePushOutAABBs(boxes, p.x, p.z, R, p.y - 0.9, p.y + 0.95, out);
  circlePushOutNature(p.x, p.z, R, p.y - 0.9, p.y + 0.95, out);
  // props — only check prop push for nearby enemies (<55m) to avoid O(enemies*props) cost
  if (d2Player < 55 * 55) {
    for (let i = 0; i < propBodies.length; i++) {
      const rec = propBodies[i];
      if (rec.dead) continue;
      const bp = rec.body.position;
      const dx = p.x - bp.x, dz = p.z - bp.z;
      const rr = rec.radius + R;
      if (dx * dx + dz * dz < rr * rr && Math.abs(bp.y - p.y) < 1.6) {
        const d = Math.sqrt(dx * dx + dz * dz) || 0.01;
        out.x += dx / d * (rr - d) * 0.8;
        out.z += dz / d * (rr - d) * 0.8;
      }
    }
  }
  // the player — enemies shouldn't overlap the capsule
  if (d2Player < 9) {
    const pdx = p.x - player.pos.x, pdz = p.z - player.pos.z;
    const prr = 0.85, pd2 = pdx * pdx + pdz * pdz;
    if (pd2 < prr * prr && pd2 > 0.0001 && Math.abs(p.y - player.pos.y) < 1.8) {
      const d = Math.sqrt(pd2);
      out.x += pdx / d * (prr - d);
      out.z += pdz / d * (prr - d);
    }
  }
  if (out.x || out.z) {
    if (!isFinite(out.x + out.z)) return;
    p.x += out.x; p.z += out.z;
    e.kbx *= 0.6; e.kbz *= 0.6; // bleed off velocity into the surface → slide, not jitter
  }
}

function droneWorldPush(d) {
  const p = d.body.position;
  const R = DRONE.radius;
  const out = { x: 0, z: 0 };
  circlePushOutAABBs(kinematicWorldBoxes(p.x, p.z, R), p.x, p.z, R, p.y - R, p.y + R, out);
  circlePushOutNature(p.x, p.z, R, p.y - R, p.y + R, out);
  if (out.x || out.z) { if (isFinite(out.x + out.z)) { p.x += out.x; p.z += out.z; } }
}

// pairwise separation for kinematic-vs-kinematic pairs cannon can't see
// (distance-culled to KINEMATIC_RANGE so sleeping/distant enemies don't cause O(N^2) scans)
function kinematicPairPush() {
  const list = [];
  const pp = player.pos;
  for (const e of enemies) {
    if (e.dead || e.held || e.asleep) continue;
    const ep = e.body.position;
    if (!isFinite(ep.x + ep.y + ep.z)) continue;
    const dx = ep.x - pp.x, dz = ep.z - pp.z;
    if (dx * dx + dz * dz > KINEMATIC_RANGE2) continue;
    list.push({ x: ep.x, z: ep.z, y: ep.y, r: e.boss ? 0.85 : 0.5, body: e.body });
  }
  if (typeof drones !== 'undefined') {
    for (const d of drones) {
      if (d.mode !== 'hover') continue;
      const dp = d.body.position;
      if (!isFinite(dp.x + dp.y + dp.z)) continue;
      const dx = dp.x - pp.x, dz = dp.z - pp.z;
      if (dx * dx + dz * dz > KINEMATIC_RANGE2) continue;
      list.push({ x: dp.x, z: dp.z, y: dp.y, r: DRONE.radius, body: d.body, w: 1 });
    }
  }
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (const c of cars) {
      if (!c || c.dead || c.held || c.flying || !c.body) continue;
      const cp = c.body.position;
      if (!isFinite(cp.x + cp.y + cp.z)) continue;
      const dx = cp.x - pp.x, dz = cp.z - pp.z;
      if (dx * dx + dz * dz > KINEMATIC_RANGE2) continue;
      list.push({ x: cp.x, z: cp.z, y: cp.y, r: 1.75, body: c.body, w: 0.12, isCar: true });
    }
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (Math.abs(a.y - b.y) > 2.2) continue;
      const dx = a.x - b.x, dz = a.z - b.z;
      const rr = a.r + b.r + 0.15;
      const d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr || d2 < 0.0001) continue;
      const d = Math.sqrt(d2);
      const wa = a.w !== undefined ? a.w : 1;
      const wb = b.w !== undefined ? b.w : 1;
      const wSum = wa + wb || 1;
      const overlap = (rr - d) / d;
      const pa = overlap * (wa / wSum);
      const pb = overlap * (wb / wSum);
      a.x += dx * pa; a.z += dz * pa;
      b.x -= dx * pb; b.z -= dz * pb;
      a.body.position.x = a.x; a.body.position.z = a.z;
      b.body.position.x = b.x; b.body.position.z = b.z;
    }
  }
}

// dynamic bodies vs parked nature — cannon can't see parked records,
// so resolve overlaps manually, but only near the player (~100 m)
const DYN_NATURE_RANGE = 100;
const DYN_NATURE_RANGE2 = DYN_NATURE_RANGE * DYN_NATURE_RANGE;
function dynamicBodyVsNature(x, y, z, r, body) {
  if (!isFinite(x + y + z + r)) return;
  const p = player.pos;
  const dx = x - p.x, dz = z - p.z;
  if (dx * dx + dz * dz > DYN_NATURE_RANGE2) return;
  natureGridNearby(x, z, r, y - r - 1, y + r + 1, r + 4, (c) => {
    const nx = x - c.x, nz = z - c.z;
    const rr = c.r + r;
    const d2 = nx * nx + nz * nz;
    if (d2 >= rr * rr || d2 < 0.0001) return;
    const d = Math.sqrt(d2), push = (rr - d) / d;
    x += nx * push; z += nz * push;
    // reflect the inward horizontal velocity component (soft bounce)
    const v = body.velocity;
    const ux = nx / d, uz = nz / d;
    const vn = v.x * ux + v.z * uz;
    if (vn < 0) { v.x -= ux * vn * 1.4; v.z -= uz * vn * 1.4; }
  });
  body.position.x = x; body.position.z = z;
}

function dynamicVsParkedNature() {
  for (let i = 0; i < propBodies.length; i++) {
    const rec = propBodies[i];
    if (rec.dead || rec.body.type !== CANNON.Body.DYNAMIC || rec.body.sleepState === 2) continue;
    const p = rec.body.position;
    dynamicBodyVsNature(p.x, p.y, p.z, rec.radius, rec.body);
  }
  // Only scan active dynamic nature bodies (typically 0-5 instead of 3,000 parked records)
  if (typeof _activeNature !== 'undefined' && _activeNature.size) {
    for (const rec of _activeNature) {
      if (rec.dead || !rec.bodyAdded || rec.body.type !== CANNON.Body.DYNAMIC || rec.body.sleepState === 2) continue;
      const p = rec.body.position;
      dynamicBodyVsNature(p.x, p.y, p.z, rec.radius || 1.2, rec.body);
    }
  }
  // Skip scanning thousands of static building blocks when no rubble is dynamic
  if (typeof buildingRecords !== 'undefined' &&
      ((typeof activeBuildingRubble !== 'undefined' && activeBuildingRubble > 0) ||
       (typeof activeCollapseRubble !== 'undefined' && activeCollapseRubble > 0))) {
    for (const brec of buildingRecords) {
      if (brec.staticCount === brec.blocks.length) continue;
      for (const b of brec.blocks) {
        if (b.state !== 'dynamic' || b.body.sleepState === 2) continue;
        const p = b.body.position;
        dynamicBodyVsNature(p.x, p.y, p.z, Math.max(b.spec.w, b.spec.d) * 0.6, b.body);
      }
    }
  }
}

let _kinTick = 0;
function kinematicCollide() {
  _kinTick++;
  const pp = player.pos;
  for (const e of enemies) {
    if (e.dead || e.held || e.ridingHut || e.asleep) continue; // hut riders move with their hut
    const p = e.body.position;
    const dx = p.x - pp.x, dz = p.z - pp.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > KINEMATIC_RANGE2) continue;
    // Distant enemies (>65m) run wall/nature push at half-rate
    if (d2 > 65 * 65 && ((_kinTick + (e._kinPhase || 0)) & 1)) continue;
    enemyWorldPush(e, d2);
  }
  if (typeof drones !== 'undefined') {
    for (const d of drones) {
      if (d.mode !== 'hover') continue;
      const p = d.body.position;
      const dx = p.x - pp.x, dz = p.z - pp.z;
      if (dx * dx + dz * dz > KINEMATIC_RANGE2) continue;
      droneWorldPush(d);
    }
  }
  kinematicPairPush();
}

// ============================================================
// sentries.js — Combine surveillance drones + the wanted/"spotted"
// system. Patrol craft fly the road net scanning for rebel
// signatures and for a WANTED player (heat > 0 from harming
// Combine units). A sustained sighting "reports" the player:
// heat spikes, a blip drops on the radar, and response units may
// spawn — the GTA-star / Payday-alertness loop. Sentries are NOT
// TK-able or damageable; they are the regime's persistent eyes.
// ============================================================
//
// FILE MAP:
//   sentry records + radar blips · route following (climb-over
//   AABBs) · scan/LOS perception · patrol/track/cool states ·
//   sentryCrime heat + wanted levels · response-unit dispatch ·
//   init/update/reset

const sentries = [];
const radarBlips = [];   // {x,z,ttl,color} — drawn by drawMinimap

// drop a radar blip — refreshes an existing one nearby instead of
// stacking duplicates every scan tick
function addRadarBlip(x, z, ttl, color) {
  for (const b of radarBlips) {
    const dx = b.x - x, dz = b.z - z;
    if (dx * dx + dz * dz < 16 && b.color === color) {
      b.ttl = Math.max(b.ttl, ttl);
      b.x = x; b.z = z;
      return;
    }
  }
  radarBlips.push({ x, z, ttl, color });
}

let _heat = 0, _lastCrimeT = -99, _now = 0, _simT = 0;
let _responseCd = 0;
let _spottedUntil = -99;
let _wantedState = 'peaceful'; // 'peaceful' | 'pursuit' | 'searching'
let _lastSightT = -99;
let _searchTimer = 0;
let _searchDur = 12;
let _lastKnownPos = null;      // { x, y, z }
let _prevWantedLv = 0;
let _lastTkWitnessT = -99;
let _lastTkWitnessKind = '';
let _wantedToastT = -99;

// ---------- wanted / heat ----------

function sentryCrime(n) {
  _heat = Math.min(100, _heat + (n || 0));
  _lastCrimeT = _simT;
  // occupation alert rides the same funnel — every Combine crime
  // (provoke, kill, SPOTTED report) tightens the city's response
  if (typeof occupationOnCrime === 'function') occupationOnCrime(n);
}

function wantedLevel() {
  if (_heat <= 0.5) return 0;
  return Math.min(WANTED.maxLevel, 1 + Math.floor(_heat / 35));
}

function wantedState() {
  return wantedLevel() > 0 ? _wantedState : 'peaceful';
}

function wantedLastKnownPos() {
  return _lastKnownPos;
}

function wantedSearchFrac() {
  if (wantedState() !== 'searching' || _searchDur <= 0) return 0;
  return Math.max(0, Math.min(1, _searchTimer / _searchDur));
}

function sentrySpotted() {
  return wantedLevel() > 0 && _wantedState === 'pursuit' &&
    (_simT < _spottedUntil || (_simT - _lastSightT) < (WANTED.losGraceT || 2.0));
}

function _wantedSearchDuration(lv) {
  const base = (WANTED && WANTED.searchTimeBase) ? WANTED.searchTimeBase : 10.0;
  const per = (WANTED && WANTED.searchTimePerLv) ? WANTED.searchTimePerLv : 4.5;
  return base + Math.max(0, (lv || 1) - 1) * per;
}

function wantedOnSighting(pos) {
  if (pos && Number.isFinite(pos.x + pos.z)) {
    _lastKnownPos = {
      x: pos.x,
      y: Number.isFinite(pos.y) ? pos.y : (typeof heightAt === 'function' ? heightAt(pos.x, pos.z) : 0),
      z: pos.z,
    };
  }
  _lastSightT = _simT;
  _spottedUntil = _simT + 3.5;
  const lv = wantedLevel();
  if (lv > 0) {
    _wantedState = 'pursuit';
    _searchDur = _wantedSearchDuration(lv);
    _searchTimer = _searchDur;
    if (_lastKnownPos) addRadarBlip(_lastKnownPos.x, _lastKnownPos.z, 5, '#ff4433');
  }
}

function wantedReportCrime(amount, reason, pos) {
  const prevLv = wantedLevel();
  const add = Number.isFinite(amount) ? amount : ((WANTED && WANTED.crimeHeat) || 32);
  sentryCrime(add);
  const lv = wantedLevel();
  const refPos = (pos && Number.isFinite(pos.x + pos.z))
    ? pos
    : (typeof player !== 'undefined' && player && player.pos ? player.pos : null);
  if (refPos) {
    _lastKnownPos = {
      x: refPos.x,
      y: Number.isFinite(refPos.y) ? refPos.y : (typeof heightAt === 'function' ? heightAt(refPos.x, refPos.z) : 0),
      z: refPos.z,
    };
    addRadarBlip(_lastKnownPos.x, _lastKnownPos.z, 8, '#ff4433');
  }
  _lastCrimeT = _simT;
  _lastSightT = _simT;
  _spottedUntil = _simT + 4.0;
  if (lv > 0) {
    _wantedState = 'pursuit';
    _searchDur = _wantedSearchDuration(lv);
    _searchTimer = _searchDur;
    // Alert nearby troops around the crime location so squad response feels cohesive
    if (typeof enemies !== 'undefined' && Array.isArray(enemies) && _lastKnownPos) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.dead || e.boss) continue;
        const ep = e.body && e.body.position;
        if (!ep) continue;
        const dx = ep.x - _lastKnownPos.x, dz = ep.z - _lastKnownPos.z;
        if (dx * dx + dz * dz < 32 * 32) {
          e.provoked = true;
          e.provokedT = _simT;
        }
      }
    }
    if (lv > _prevWantedLv && (_simT - _wantedToastT > 1.5 || prevLv === 0)) {
      _prevWantedLv = lv;
      _wantedToastT = _simT;
      const sub = reason === 'vehicle_destroyed' ? 'enforcer unit destroyed — heavy response'
        : reason === 'vehicle_attacked' ? 'enforcer cruiser under attack'
        : reason && String(reason).indexOf('tk_') === 0 ? 'telekinetic activity witnessed — units pursuing'
        : 'hostile action reported — units pursuing';
      if (typeof uiToast === 'function') uiToast('WANTED LEVEL ' + lv, sub);
    } else if (lv > _prevWantedLv) {
      _prevWantedLv = lv;
    }
  }
  return lv;
}

// distance to the nearest authored road segment OR Master Planner street centerline
function distToRoad(x, z) {
  let best = Infinity;
  if (typeof SETTLEMENT !== 'undefined' && SETTLEMENT && SETTLEMENT.paths) {
    for (const p of SETTLEMENT.paths) {
      let x0, z0, x1, z1;
      if (p.x !== undefined) { x0 = x1 = p.x; z0 = p.z0; z1 = p.z1; }
      else { x0 = p.x0; z0 = p.z0; x1 = p.x1; z1 = p.z1; }
      const dx = x1 - x0, dz = z1 - z0;
      const L2 = dx * dx + dz * dz || 1;
      let t = ((x - x0) * dx + (z - z0) * dz) / L2;
      t = Math.max(0, Math.min(1, t));
      const px = x0 + dx * t, pz = z0 + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < best) best = d;
    }
  }
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed) {
    const grid = [-180, -90, 0, 90, 180];
    for (let i = 0; i < grid.length; i++) {
      const gx = Math.abs(x - grid[i]);
      const gz = Math.abs(z - grid[i]);
      if (gx < best) best = gx;
      if (gz < best) best = gz;
    }
  }
  return best;
}

// nearest point on the road net — response units stage on streets
function nearestRoadPoint(x, z) {
  let best = Infinity, bx = x, bz = z;
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed) {
    const grid = [-180, -90, 0, 90, 180];
    const cx = Math.max(-180, Math.min(180, x));
    const cz = Math.max(-180, Math.min(180, z));
    for (let i = 0; i < grid.length; i++) {
      const dx1 = grid[i] - x;
      const d1 = dx1 * dx1;
      if (d1 < best) { best = d1; bx = grid[i]; bz = cz; }
      const dz2 = grid[i] - z;
      const d2 = dz2 * dz2;
      if (d2 < best) { best = d2; bx = cx; bz = grid[i]; }
    }
    return [bx, bz];
  }
  for (const p of SETTLEMENT.paths) {
    let x0, z0, x1, z1;
    if (p.x !== undefined) { x0 = x1 = p.x; z0 = p.z0; z1 = p.z1; }
    else { x0 = p.x0; z0 = p.z0; x1 = p.x1; z1 = p.z1; }
    const dx = x1 - x0, dz = z1 - z0;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - x0) * dx + (z - z0) * dz) / L2;
    t = Math.max(0, Math.min(1, t));
    const px = x0 + dx * t, pz = z0 + dz * t;
    const d = (px - x) * (px - x) + (pz - z) * (pz - z);
    if (d < best) { best = d; bx = px; bz = pz; }
  }
  return [bx, bz];
}

// ---------- sentry construction ----------

const SENTRY_GEO = {};
function initSentries() {
  SENTRY_GEO.body = new THREE.OctahedronGeometry(0.7, 0);
  SENTRY_GEO.eye = new THREE.SphereGeometry(0.2, 10, 8);
  SENTRY_GEO.fin = new THREE.ConeGeometry(0.28, 0.9, 6);
  SENTRY_GEO.gun = new THREE.CylinderGeometry(0.05, 0.06, 0.85, 8);
  SENTRY_GEO.wing = new THREE.BoxGeometry(0.9, 0.06, 0.42);
  SENTRY_GEO.pod = new THREE.CylinderGeometry(0.11, 0.14, 0.5, 8);
  SENTRY_GEO.rotor = new THREE.CylinderGeometry(0.2, 0.2, 0.02, 12);
  SENTRY_GEO.mast = new THREE.CylinderGeometry(0.02, 0.02, 0.4, 6);
  SENTRY_GEO.tip = new THREE.SphereGeometry(0.06, 8, 6);
  SENTRY_GEO.glow = new THREE.SphereGeometry(0.09, 8, 6);

  // Combine gunmetal — brushed plate texture tinted dark, red accents
  const bodyMat = phSurfMat('metal_plate', { color: 0x5d6468, metalness: 0.6, roughness: 0.5 });
  const gunMat = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.4, metalness: 0.7 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff4433 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x8a2f22, roughness: 0.6, metalness: 0.3, flatShading: true });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff8844, transparent: true, opacity: 0.85 });
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });

  SENTRIES.forEach((route, ri) => {
    const group = new THREE.Group();
    const body = new THREE.Mesh(SENTRY_GEO.body, bodyMat);
    body.scale.set(1.15, 0.8, 1.15);
    const eye = new THREE.Mesh(SENTRY_GEO.eye, eyeMat);
    eye.position.set(0, -0.1, 0.62);
    const fin = new THREE.Mesh(SENTRY_GEO.fin, finMat);
    fin.rotation.x = Math.PI / 2;
    fin.position.set(0, 0.55, -0.4);
    group.add(body, eye, fin);

    // twin cannon barrels under the nose — this is a gunship, not a mote
    for (const s of [-1, 1]) {
      const gun = new THREE.Mesh(SENTRY_GEO.gun, gunMat);
      gun.rotation.x = Math.PI / 2;
      gun.position.set(s * 0.3, -0.42, 0.8);
      group.add(gun);
    }

    // swept wings + side thruster pods
    const rotors = [];
    for (const s of [-1, 1]) {
      const wing = new THREE.Mesh(SENTRY_GEO.wing, bodyMat);
      wing.position.set(s * 0.95, 0.12, -0.35);
      wing.rotation.y = s * 0.35;
      wing.rotation.z = s * -0.08;
      const pod = new THREE.Mesh(SENTRY_GEO.pod, gunMat);
      pod.rotation.z = Math.PI / 2;
      pod.position.set(s * 1.15, -0.05, -0.3);
      const glow = new THREE.Mesh(SENTRY_GEO.glow, glowMat);
      glow.position.set(s * 1.32, -0.08, -0.3);
      group.add(wing, pod, glow);

      // rotor mast + disc on the spine
      const mast = new THREE.Mesh(SENTRY_GEO.mast, gunMat);
      mast.position.set(s * 0.38, 0.72, 0.1);
      const rotor = new THREE.Mesh(SENTRY_GEO.rotor, gunMat);
      rotor.position.set(s * 0.38, 0.94, 0.1);
      group.add(mast, rotor);
      rotors.push(rotor);
    }

    // tail antenna + red beacon
    const mast = new THREE.Mesh(SENTRY_GEO.mast, gunMat);
    mast.position.set(0, 0.6, -0.75);
    const tip = new THREE.Mesh(SENTRY_GEO.tip, tipMat);
    tip.position.set(0, 0.82, -0.75);
    const belly = new THREE.Mesh(SENTRY_GEO.glow, glowMat);
    belly.position.set(0, -0.5, 0.3);
    belly.scale.setScalar(0.7);
    group.add(mast, tip, belly);

    scene.add(group);

    const p0 = route.pts[0];
    const gy = heightAt(p0[0], p0[1]);
    const cbody = new CANNON.Body({ mass: 0 });
    cbody.type = CANNON.Body.KINEMATIC;
    cbody.allowSleep = false;
    cbody.addShape(new CANNON.Sphere(1.4));
    cbody.position.set(p0[0], gy + route.h, p0[1]);
    PHYS_WORLD.addBody(cbody);

    const s = {
      group, body: cbody, route, rotors,
      wp: 1, dir: 1,                    // waypoint index + travel direction
      state: 'patrol',                  // patrol | track | cool
      target: null, trackT: 0, coolT: 0, loseT: 0,
      scanT: ri * 0.07,                 // stagger scan ticks
      reported: false, held: false,     // held = TK has the craft
      hitMeshes: [],
    };
    sentries.push(s);
    group.traverse(o => {
      o.userData.sentry = s;
      if (o.isMesh) s.hitMeshes.push(o);
    });
  });
}

// ---------- TK ----------
// Sentries are grabbable like survey motes: TK seizes the kinematic
// body, drives it while held, and hands it back on release — patrol
// and perception resume from wherever it was let go.
function sentryHitMeshes() {
  const out = [];
  for (const s of sentries) if (!s.held) out.push(...s.hitMeshes);
  return out;
}
function sentryGrab(s) { s.held = true; }
function sentryRelease(s) { s.held = false; }

// ---------- perception ----------

function _slabSegmentBox(ox, oy, oz, dx, dy, dz, minX, maxX, minY, maxY, minZ, maxZ) {
  let t0 = 0, t1 = 1;
  // X slab
  if (Math.abs(dx) < 1e-8) {
    if (ox < minX || ox > maxX) return false;
  } else {
    let ta = (minX - ox) / dx, tb = (maxX - ox) / dx;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  // Y slab
  if (Math.abs(dy) < 1e-8) {
    if (oy < minY || oy > maxY) return false;
  } else {
    let ta = (minY - oy) / dy, tb = (maxY - oy) / dy;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  // Z slab
  if (Math.abs(dz) < 1e-8) {
    if (oz < minZ || oz > maxZ) return false;
  } else {
    let ta = (minZ - oz) / dz, tb = (maxZ - oz) / dz;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  return t0 < 1 && t1 > 0;
}

// 3D segment vs legacy building AABBs AND Master Planner rotated-OBB buildings —
// returns true if the sight-line is blocked by solid architecture.
function losBlocked(x0, y0, z0, x1, y1, z1) {
  const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  let blocked = false;

  if (typeof forEachCollisionBox === 'function') {
    forEachCollisionBox(minX, maxX, minZ, maxZ, (b) => {
      if (_slabSegmentBox(x0, y0, z0, dx, dy, dz, b.minX, b.maxX, b.y0, b.y1, b.minZ, b.maxZ)) {
        blocked = true;
        return false;
      }
      return true;
    });
    if (blocked) return true;
  }

  // Master Planner rotated-OBB buildings (exact local-space slab intersection)
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed &&
      MASTER_PLANNER.spatial && MASTER_PLANNER.spatial.byLayer) {
    const bldgs = MASTER_PLANNER.spatial.byLayer.get('building');
    if (bldgs && bldgs.length) {
      for (let i = 0; i < bldgs.length; i++) {
        const rec = bldgs[i];
        const o = rec && rec.obb;
        if (!o || (rec.data && rec.data.collapsed)) continue;
        // Fast 2D AABB broadphase rejection
        if (o.maxX < minX || o.minX > maxX || o.maxZ < minZ || o.minZ > maxZ) continue;
        // Transform segment into building-local OBB frame
        const rx0 = x0 - o.x, rz0 = z0 - o.z;
        const rx1 = x1 - o.x, rz1 = z1 - o.z;
        const lx0 = rx0 * o.cos - rz0 * o.sin;
        const lz0 = rx0 * o.sin + rz0 * o.cos;
        const lx1 = rx1 * o.cos - rz1 * o.sin;
        const lz1 = rx1 * o.sin + rz1 * o.cos;
        const by0 = o.y0 > -1e4 ? o.y0 : -50;
        let by1 = o.y1;
        if (by1 > 1e4) {
          const base = (rec.data && Number.isFinite(rec.data.baseY)) ? rec.data.baseY : 0;
          const h = (rec.data && Number.isFinite(rec.data.height)) ? rec.data.height : 32;
          by1 = base + h;
        }
        if (_slabSegmentBox(lx0, y0, lz0, lx1 - lx0, dy, lz1 - lz0, -o.hx, o.hx, by0, by1, -o.hz, o.hz)) {
          return true;
        }
      }
    }
  }
  return false;
}

// Forward sight-cone + unobstructed LOS test for troops and enforcer vehicles.
// Forward direction matches Three.js +Z yaw convention: (sin(yaw), cos(yaw)).
function unitCanSeePoint(ox, oy, oz, yaw, tx, ty, tz, maxRange, halfFovRad) {
  if (!Number.isFinite(ox + oy + oz + tx + ty + tz)) return false;
  const dx = tx - ox, dy = ty - oy, dz = tz - oz;
  const horiz = Math.hypot(dx, dz);
  const dist = Math.hypot(horiz, dy);
  const rng = maxRange || 34;
  if (dist > rng) return false;
  if (Math.abs(dy) > 16 + horiz * 0.45) return false;
  const closeR = (WANTED && WANTED.closeAwarenessR) ? WANTED.closeAwarenessR : 2.8;
  if (horiz > closeR) {
    const fy = Number.isFinite(yaw) ? yaw : 0;
    const fx = Math.sin(fy), fz = Math.cos(fy);
    const dot = (dx * fx + dz * fz) / horiz;
    const minCos = Math.cos(halfFovRad !== undefined ? halfFovRad : 1.05);
    if (dot < minCos) return false;
  }
  return !losBlocked(ox, oy, oz, tx, ty, tz);
}

function unitCanSeePlayer(ox, oy, oz, yaw, maxRange, halfFovRad) {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) return false;
  const pp = player.pos;
  const pConceal = typeof natureConceal === 'function' ? natureConceal(pp.x, pp.z) : 0;
  const effRange = (maxRange || 34) * (1 - 0.5 * pConceal);
  return unitCanSeePoint(ox, oy, oz, yaw, pp.x, pp.y + 1.25, pp.z, effRange, halfFovRad);
}

// Called whenever the player uses ANY telekinesis ability
// ('grab' | 'push' | 'throw' | 'heavy_grab' | 'heavy_throw').
// Only triggers/escalates wanted level if a living troop, enforcer vehicle,
// or sentry has an unobstructed sight-cone view of the player or the TK target.
function wantedWitnessTelekinesis(kind, targetPos) {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) {
    return { witnessed: false, witnessKind: null };
  }
  const pp = player.pos;
  const hasTgt = !!(targetPos && Number.isFinite(targetPos.x + targetPos.y + targetPos.z));
  const troopRange = (WANTED && WANTED.troopSightRange) || 34;
  const troopFov = (WANTED && WANTED.troopSightHalfFov) || 1.08;
  const vehRange = (WANTED && WANTED.vehicleSightRange) || 44;
  const vehFov = (WANTED && WANTED.vehicleSightHalfFov) || 0.96;

  let witnessKind = null;
  let witnessPos = null;

  // 1. Living ground troops (Combine & patrol units)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.asleep || e.boss || !e.body) continue;
      const ep = e.body.position;
      const ey = ep.y + 0.55;
      const yaw = Number.isFinite(e.facingYaw) ? e.facingYaw : (e.mesh ? e.mesh.rotation.y : 0);
      if (unitCanSeePlayer(ep.x, ey, ep.z, yaw, troopRange, troopFov) ||
          (hasTgt && unitCanSeePoint(ep.x, ey, ep.z, yaw, targetPos.x, targetPos.y + 0.4, targetPos.z, troopRange, troopFov))) {
        witnessKind = 'troop';
        witnessPos = pp;
        e.provoked = true;
        e.provokedT = _simT;
        break;
      }
    }
  }

  // 2. Enemy-driven enforcer vehicles
  if (!witnessKind && typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || c.driver !== 'combine' || !c.body) continue;
      const cp = c.body.position;
      const cy = cp.y + 0.95;
      const yaw = Number.isFinite(c.yaw) ? c.yaw : 0;
      if (unitCanSeePlayer(cp.x, cy, cp.z, yaw, vehRange, vehFov) ||
          (hasTgt && unitCanSeePoint(cp.x, cy, cp.z, yaw, targetPos.x, targetPos.y + 0.4, targetPos.z, vehRange, vehFov))) {
        witnessKind = 'vehicle';
        witnessPos = pp;
        break;
      }
    }
  }

  // 3. Surveillance sentry drones
  if (!witnessKind && typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    const pConceal = typeof natureConceal === 'function' ? natureConceal(pp.x, pp.z) : 0;
    const pVis = 1 - 0.55 * pConceal;
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.held || !s.body) continue;
      if (sentryCanSee(s, pp.x, pp.y + 1.25, pp.z, pVis) ||
          (hasTgt && sentryCanSee(s, targetPos.x, targetPos.y + 0.4, targetPos.z, 1))) {
        witnessKind = 'sentry';
        witnessPos = pp;
        break;
      }
    }
  }

  if (!witnessKind) return { witnessed: false, witnessKind: null };

  // Avoid double-counting the exact same ability frame while letting distinct TK verbs escalate
  const kName = String(kind || 'grab');
  if (_simT - _lastTkWitnessT < 0.35 && _lastTkWitnessKind === kName && wantedLevel() > 0) {
    wantedOnSighting(witnessPos || pp);
    return { witnessed: true, witnessKind };
  }
  _lastTkWitnessT = _simT;
  _lastTkWitnessKind = kName;

  const isHeavy = kName === 'heavy_grab' || kName === 'heavy_throw';
  const heatAdd = isHeavy
    ? ((WANTED && WANTED.heavyTkWitnessHeat) || 40)
    : ((WANTED && WANTED.tkWitnessHeat) || 26);
  wantedReportCrime(heatAdd, 'tk_' + kName, witnessPos || pp);
  return { witnessed: true, witnessKind };
}

function sentryCanSee(s, tx, ty, tz, rangeMul) {
  const p = s.body.position;
  const rm = rangeMul || 1;
  const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d > SENTRY.scanRange * rm * SENTRY.loseMult) return false;
  if (Math.abs(dy) > SENTRY.scanVert + d * 0.4) return false;
  return !losBlocked(p.x, p.y, p.z, tx, ty, tz);
}

function nearestRebel(x, z, maxD) {
  let best = null, bd = maxD * maxD;
  for (const e of enemies) {
    if (e.dead || e.faction !== 'rebel') continue;
    const p = e.body.position;
    const dx = p.x - x, dz = p.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bd) { bd = d2; best = e; }
  }
  return best;
}

// Check if ANY living troop, enforcer vehicle, or sentry currently has unobstructed LOS to player
function _anyUnitSeesPlayer() {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) return false;
  const pp = player.pos;
  const troopRange = (WANTED && WANTED.troopSightRange) || 34;
  const troopFov = (WANTED && WANTED.troopSightHalfFov) || 1.08;
  const vehRange = (WANTED && WANTED.vehicleSightRange) || 44;
  const vehFov = (WANTED && WANTED.vehicleSightHalfFov) || 0.96;

  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.asleep || e.boss || !e.body) continue;
      const ep = e.body.position;
      const yaw = Number.isFinite(e.facingYaw) ? e.facingYaw : (e.mesh ? e.mesh.rotation.y : 0);
      if (unitCanSeePlayer(ep.x, ep.y + 0.55, ep.z, yaw, troopRange, troopFov)) return true;
    }
  }
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || c.driver !== 'combine' || !c.body) continue;
      const cp = c.body.position;
      const yaw = Number.isFinite(c.yaw) ? c.yaw : 0;
      if (unitCanSeePlayer(cp.x, cp.y + 0.95, cp.z, yaw, vehRange, vehFov)) return true;
    }
  }
  if (typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    const pConceal = typeof natureConceal === 'function' ? natureConceal(pp.x, pp.z) : 0;
    const pVis = 1 - 0.65 * pConceal;
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.held || !s.body) continue;
      if (sentryCanSee(s, pp.x, pp.y + 1.25, pp.z, pVis)) return true;
    }
  }
  return false;
}

// ---------- update ----------

function updateSentries(dt, time) {
  const stepDt = Math.max(0, Math.min(dt || 0, 0.1));
  _simT += stepDt;
  _now = _simT;

  // ---- unified GTA-style wanted state machine: peaceful -> pursuit -> searching -> peaceful ----
  const wl = wantedLevel();
  if (wl > 0 && typeof player !== 'undefined' && player && !player.dead && player.pos) {
    const sees = _anyUnitSeesPlayer();
    if (sees) {
      wantedOnSighting(player.pos);
    } else {
      const grace = (WANTED && WANTED.losGraceT) ? WANTED.losGraceT : 2.0;
      if (_simT - _lastSightT >= grace) {
        if (_wantedState !== 'searching') {
          _wantedState = 'searching';
          _searchDur = _wantedSearchDuration(wl);
          _searchTimer = _searchDur;
          if (_lastKnownPos) addRadarBlip(_lastKnownPos.x, _lastKnownPos.z, _searchDur, '#ffb84d');
        }
        const farFromRoad = distToRoad(player.pos.x, player.pos.z) >= ((WANTED && WANTED.farDist) || 26);
        _searchTimer = Math.max(0, _searchTimer - stepDt * (farFromRoad ? 1.45 : 1.0));
        if (_searchTimer <= 0) {
          // Wanted cooldown expired cleanly while hidden behind buildings
          _heat = 0;
          _prevWantedLv = 0;
          _wantedState = 'peaceful';
          _searchTimer = 0;
          _spottedUntil = -99;
          _lastKnownPos = null;
          if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
            for (let i = 0; i < enemies.length; i++) {
              const e = enemies[i];
              if (!e || e.dead) continue;
              e.provoked = false;
              if (e.aiState === 'search' || e.aiState === 'chase' || e.aiState === 'attack') e.aiState = 'patrol';
            }
          }
          if (typeof occupationResetAlert === 'function') occupationResetAlert();
          if (typeof uiToast === 'function') uiToast('WANTED CLEARED', 'Combine units returning to patrol');
        }
      }
    }
  } else {
    _wantedState = 'peaceful';
    _prevWantedLv = 0;
    _searchTimer = 0;
    if (wl === 0) _lastKnownPos = null;
  }

  _responseCd = Math.max(0, _responseCd - stepDt);

  // ---- stand-down: when wanted is cold, make sure no lingering provoked state stays stuck ----
  if (wantedLevel() === 0 && (typeof occupationLevel !== 'function' || occupationLevel() === 0)) {
    if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
      for (const e of enemies) {
        if (e.dead || !e.provoked) continue;
        if (_simT - (e.provokedT || 0) < 3) continue;
        e.provoked = false;
      }
    }
  }

  // ---- response units: escalation level 2+ dispatches reinforcements during active pursuit ----
  const escLv = typeof escalationLevel === 'function' ? escalationLevel() : wantedLevel();
  const occLv = typeof occupationLevel === 'function' ? occupationLevel() : 0;
  const heatOk = (_heat >= WANTED.responseHeat && _wantedState === 'pursuit') || occLv >= 2;
  if (escLv >= 2 && heatOk && _responseCd <= 0 &&
      typeof spawnEnemy === 'function') {
    let alive = 0;
    for (const e of enemies) if (!e.dead && e.storyTag === 'response') alive++;
    if (alive < WANTED.responseMax) {
      const ref = _lastKnownPos || player.pos;
      let [rx, rz] = nearestRoadPoint(ref.x, ref.z);
      // Enforce a fair >=35m standoff so reinforcements arrive down the street rather than popping next to a hiding player
      const pdx = rx - player.pos.x, pdz = rz - player.pos.z;
      const pd = Math.hypot(pdx, pdz);
      if (pd < 35) {
        const ang = pd > 0.5 ? Math.atan2(pdz, pdx) : Math.random() * Math.PI * 2;
        rx = player.pos.x + Math.cos(ang) * 42;
        rz = player.pos.z + Math.sin(ang) * 42;
      }
      const a = Math.random() * Math.PI * 2;
      const kinds = escLv >= 3 ? ['enforcer', 'rifleman'] : ['cop', 'rifleman'];
      let spawned = 0;
      for (const k of kinds) {
        const e = spawnEnemy(rx + Math.cos(a) * (6 + spawned * 4), rz + Math.sin(a) * (6 + spawned * 4), k);
        if (e) { e.provoked = true; e.provokedT = _simT; e.storyTag = 'response'; e.noRespawn = true; spawned++; }
      }
      if (spawned) {
        _responseCd = WANTED.responseCd;
        _heat = Math.max(_heat, WANTED.responseHeat);
        if (typeof uiToast === 'function') uiToast('REINFORCEMENTS', 'Combine units moving to your position');
      }
    }
  }

  // ---- blip TTL ----
  for (let i = radarBlips.length - 1; i >= 0; i--) {
    radarBlips[i].ttl -= stepDt;
    if (radarBlips[i].ttl <= 0) radarBlips.splice(i, 1);
  }

  // ---- sentry flight + perception ----
  for (const s of sentries) {
    const b = s.body;
    const route = s.route;

    if (s.held) {
      s.group.position.copy(b.position);
      s.group.quaternion.copy(b.quaternion);
      for (const r of s.rotors) r.rotation.y += stepDt * 26;
      continue;
    }

    // waypoint advance (ping-pong along the route)
    const wp = route.pts[s.wp];
    const dx = wp[0] - b.position.x, dz = wp[1] - b.position.z;
    const dh = Math.hypot(dx, dz);
    if (dh < 5) {
      s.wp += s.dir;
      if (s.wp >= route.pts.length) { s.wp = route.pts.length - 2; s.dir = -1; }
      if (s.wp < 0) { s.wp = 1; s.dir = 1; }
    } else {
      let ty = heightAt(wp[0], wp[1]) + route.h;
      let vx = dx / dh * route.speed, vz = dz / dh * route.speed;
      const ax = b.position.x + vx * 0.4, az = b.position.z + vz * 0.4;
      forEachCollisionBox(ax, ax, az, az, (bld) => {
        if (ax > bld.minX && ax < bld.maxX && az > bld.minZ && az < bld.maxZ &&
            ty > bld.y0 && ty < bld.y1) { ty = bld.y1 + 2.5; return false; }
        return true;
      });
      let vy = (ty - b.position.y) * 1.4;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const cap = route.speed * 1.4;
      if (sp > cap) { vx *= cap / sp; vy *= cap / sp; vz *= cap / sp; }
      b.velocity.set(vx, vy, vz);
      const yaw = Math.atan2(vx, vz);
      let dyaw = yaw - s.group.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      s.group.rotation.y += dyaw * Math.min(1, stepDt * 4);
    }
    s.group.position.copy(b.position);
    for (const r of s.rotors) r.rotation.y += stepDt * 26;

    // ---- perception tick ----
    s.scanT -= stepDt;
    if (s.scanT > 0) continue;
    s.scanT = SENTRY.scanDt;

    if (s.state === 'cool') {
      s.coolT -= SENTRY.scanDt;
      if (s.coolT <= 0) { s.state = 'patrol'; s.reported = false; }
      continue;
    }

    // acquire: wanted player first, then rebels
    let tgt = null, kind = null;
    const ppos = player.pos;
    const pConceal = (!player.dead && typeof natureConceal === 'function')
      ? natureConceal(ppos.x, ppos.z) : 0;
    const pVis = 1 - 0.65 * pConceal;
    if (wantedLevel() > 0 && !player.dead &&
        Math.hypot(ppos.x - b.position.x, ppos.z - b.position.z) < SENTRY.scanRange * SENTRY.loseMult * pVis &&
        sentryCanSee(s, ppos.x, ppos.y + 1.2, ppos.z, pVis)) {
      tgt = { x: ppos.x, y: ppos.y + 1.2, z: ppos.z }; kind = 'player';
    } else {
      const r = nearestRebel(b.position.x, b.position.z, SENTRY.scanRange * SENTRY.loseMult);
      if (r) {
        const rp = r.body.position;
        if (sentryCanSee(s, rp.x, rp.y, rp.z)) { tgt = { x: rp.x, y: rp.y, z: rp.z, e: r }; kind = 'rebel'; }
      }
    }

    if (!tgt) {
      s.loseT += SENTRY.scanDt;
      if (s.state === 'track') {
        s.trackT = Math.max(0, s.trackT - SENTRY.scanDt * 2);
        if (s.loseT > SENTRY.loseSightT) { s.state = 'patrol'; s.target = null; s.trackT = 0; }
      } else if (s.state === 'patrol') {
        s.target = null;
      }
      continue;
    }

    s.loseT = 0;
    s.target = tgt;
    if (s.state === 'patrol') {
      s.state = 'track'; s.trackT = 0;
      if (kind === 'player' && typeof audioDroneScan === 'function') audioDroneScan(false);
    }

    if (kind === 'player') {
      wantedOnSighting(tgt);
      addRadarBlip(tgt.x, tgt.z, SENTRY.pingTtl, '#ff4433');
      s.trackT += SENTRY.scanDt;
      if (s.trackT >= SENTRY.trackNeed * (1 + pConceal) && !s.reported) {
        s.reported = true;
        wantedReportCrime(SENTRY.reportHeat, 'sentry_spotted', tgt);
        s.state = 'cool'; s.coolT = SENTRY.coolT; s.target = null;
        if (typeof audioDroneScan === 'function') audioDroneScan(true);
        if (typeof uiToast === 'function') uiToast('SPOTTED', 'position transmitted to the Combine');
      }
    } else {
      s.trackT += SENTRY.scanDt;
      if (s.trackT >= SENTRY.trackNeedRebel) {
        addRadarBlip(tgt.x, tgt.z, SENTRY.rebelTtl, '#ff9933');
        s.trackT = SENTRY.trackNeedRebel - 1;
        const nowS = Math.floor(_simT);
        if (nowS - (s._lastRebelToast || -99) > 12) {
          s._lastRebelToast = nowS;
          if (typeof uiToast === 'function') uiToast('SIGNATURE MARKED', 'rebel position logged');
        }
      }
    }
  }
}

// death/stand-down — clear heat + spotting without moving the units
function sentryStandDown() {
  _heat = 0; _lastCrimeT = -99; _responseCd = 0; _spottedUntil = -99;
  _wantedState = 'peaceful'; _lastSightT = -99; _searchTimer = 0;
  _lastKnownPos = null; _prevWantedLv = 0; _lastTkWitnessT = -99; _lastTkWitnessKind = '';
  for (const s of sentries) { s.reported = false; s.state = 'patrol'; s.target = null; s.trackT = 0; s.loseT = 0; }
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (const e of enemies) {
      if (!e || e.dead) continue;
      e.provoked = false;
      if (e.aiState === 'search' || e.aiState === 'chase' || e.aiState === 'attack') e.aiState = 'patrol';
    }
  }
}

function resetSentries() {
  sentryStandDown();
  _simT = 0; _now = 0; _wantedToastT = -99;
  radarBlips.length = 0;
  for (const s of sentries) {
    s.state = 'patrol'; s.target = null; s.trackT = 0; s.loseT = 0;
    s.reported = false; s.coolT = 0; s.scanT = 0; s.held = false;
    s.wp = 1; s.dir = 1;
    const p0 = s.route.pts[0];
    s.body.position.set(p0[0], heightAt(p0[0], p0[1]) + s.route.h, p0[1]);
    s.body.velocity.set(0, 0, 0);
    s.group.position.copy(s.body.position);
    s.group.rotation.y = 0;
  }
}

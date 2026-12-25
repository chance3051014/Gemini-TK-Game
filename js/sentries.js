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
let _violentCrimeThisAlert = false;
let _copWarnToastT = -99;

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

function wantedIsViolent() {
  return _violentCrimeThisAlert;
}

function wantedMarkViolent() {
  _violentCrimeThisAlert = true;
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead) continue;
      e.warnT = 0;
      e._warnedThisAlert = true;
    }
  }
}

function _isViolentCrimeReason(reason) {
  const r = String(reason || '');
  return r === 'unit_damaged' || r === 'unit_attacked' || r === 'unit_killed' ||
    r === 'vehicle_attacked' || r === 'vehicle_destroyed' || r === 'unseen_hit_spotted';
}

function wantedReportCrime(amount, reason, pos) {
  const prevLv = wantedLevel();
  const isViolent = _isViolentCrimeReason(reason);
  if (isViolent) wantedMarkViolent();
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
    if (typeof tkEncounterNoteCombat === 'function') tkEncounterNoteCombat(1);
    const isNonViolentTk = !isViolent && !_violentCrimeThisAlert &&
      (String(reason || '').indexOf('tk_') === 0 || reason === 'spotted_investigating');
    const warnDur = (WANTED && WANTED.copWarnDuration) || 2.2;
    let copIssuedWarning = false;
    // Alert nearby troops around the crime location so squad response feels cohesive
    if (typeof enemies !== 'undefined' && Array.isArray(enemies) && _lastKnownPos) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.dead || e.boss) continue;
        const ep = e.body && e.body.position;
        if (!ep) continue;
        const dx = ep.x - _lastKnownPos.x, dz = ep.z - _lastKnownPos.z;
        if (dx * dx + dz * dz < 36 * 36) {
          e.provoked = true;
          e.provokedT = _simT;
          if (isNonViolentTk && e.kind === 'cop' && !e._warnedThisAlert) {
            e.warnT = warnDur;
            e._warnedThisAlert = true;
            copIssuedWarning = true;
          } else if (isViolent) {
            e.warnT = 0;
            e._warnedThisAlert = true;
          }
        }
      }
    }
    if (copIssuedWarning && (_simT - _copWarnToastT > 4.0)) {
      _copWarnToastT = _simT;
      if (typeof audioStealthCue === 'function') audioStealthCue('suspicious');
      if (typeof uiToast === 'function') {
        uiToast('POLICE WARNING', 'Stand down — cease telekinetic activity');
      }
    }
    if (lv > _prevWantedLv && (_simT - _wantedToastT > 1.5 || prevLv === 0)) {
      _prevWantedLv = lv;
      _wantedToastT = _simT;
      if (typeof audioStealthCue === 'function') audioStealthCue('spotted');
      if (!copIssuedWarning) {
        const sub = reason === 'vehicle_destroyed' ? 'enforcer unit destroyed — heavy response'
          : reason === 'vehicle_attacked' ? 'enforcer cruiser under attack'
          : reason && String(reason).indexOf('tk_') === 0 ? 'telekinetic activity witnessed — units pursuing'
          : 'hostile action reported — units pursuing';
        if (typeof uiToast === 'function') uiToast('WANTED LEVEL ' + lv, sub);
      }
    } else if (lv > _prevWantedLv) {
      _prevWantedLv = lv;
      if (typeof audioStealthCue === 'function') audioStealthCue('spotted');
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

// ============================================================
// STEALTH PASS 1 — Light/Shadow Visibility, Dual-LOS TK
// Detection, and Prop-Impact Sound Distractions
// ============================================================

const STEALTH_STATE = {
  visibility: 0.85,        // 0..1 scalar (drives HUD & enemy sight range)
  label: 'LIT',            // 'HIDDEN' | 'DIM' | 'LIT' | 'SUSPICIOUS' | 'SPOTTED'
  ambient: 0.72,
  lampBoost: 0,
  coverShadow: 0,
  crouched: false,
  suspiciousCount: 0,
  lastNoiseT: -99,
  lastNoiseR: 0,
  lastNoisePos: null,
};

const _tkTrackedObjs = [];     // recent/active TK-manipulated objects for dual-LOS polling
const _STEALTH_MAX_TRACKED = 6;
let _stealthVisT = -99;
let _stealthPollT = -99;
const _noiseBodyCooldown = new WeakMap();

function _stealthCfg() {
  return (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH : {
    tkActiveWindow: 4.0,
    witnessPollInterval: 0.22,
    investigateWalkMax: 11.0,
    investigateScanTime: 4.5,
    investigateArriveDist: 2.4,
    investigateSpeedMult: 0.68,
    investigateSpotCloseRange: 13.5,
    investigateObjNearPlayer: 6.5,
    noiseMinSpeed: 2.8,
    noiseCooldownPerBody: 0.45,
    noiseSmallMassMax: 2.5,
    noiseSmallRadiusMin: 12,
    noiseSmallRadiusMax: 18,
    noiseMedMassMax: 25,
    noiseMedRadiusMin: 18,
    noiseMedRadiusMax: 26,
    noiseHeavyRadiusMin: 26,
    noiseHeavyRadiusMax: 38,
    noiseAlertMaxGuards: 4,
    visMin: 0.16,
    visMax: 1.0,
    ambientDayBase: 0.72,
    ambientNightBase: 0.22,
    lampPoolMaxBoost: 0.58,
    floodlightBoost: 0.72,
    crouchVisMult: 0.66,
    sprintVisBoost: 0.12,
    hoverVisBoost: 0.18,
    foliageShadowMax: 0.34,
    wallCoverShadow: 0.18,
    detectRangeMinScale: 0.44,
    hiddenThreshold: 0.34,
    dimThreshold: 0.66,
  };
}

// Cheap wall/cover proximity check (returns 0..1 if player is tucked close to solid architecture)
function _stealthWallShadow(px, py, pz) {
  const pad = 2.15;
  let near = false;
  if (typeof forEachCollisionBox === 'function') {
    forEachCollisionBox(px - pad, px + pad, pz - pad, pz + pad, (b) => {
      if (!b || b.y1 < py + 0.85 || b.y0 > py + 2.0) return true;
      const cx = Math.max(b.minX, Math.min(px, b.maxX));
      const cz = Math.max(b.minZ, Math.min(pz, b.maxZ));
      const d2 = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
      if (d2 <= pad * pad) { near = true; return false; }
      return true;
    });
    if (near) return 1.0;
  }
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed &&
      MASTER_PLANNER.spatial && typeof MASTER_PLANNER.spatial.queryPoint === 'function') {
    const hits = MASTER_PLANNER.spatial.queryPoint(px, pz, ['building'], pad);
    for (let i = 0; i < hits.length; i++) {
      const rec = hits[i];
      const o = rec && rec.obb;
      if (!o || (rec.data && rec.data.collapsed)) continue;
      if (o.y1 < py + 0.85 || o.y0 > py + 2.0) continue;
      return 1.0;
    }
  }
  return 0;
}

// Compute scalar player visibility (0..1) from daylight/night, lamp/floodlight pools,
// foliage/building shadow cover, and crouch/sprint/hover stance.
function stealthComputeVisibility(px, py, pz) {
  const cfg = _stealthCfg();
  const hasPlayer = (typeof player !== 'undefined' && player && player.pos);
  const x = px !== undefined ? px : (hasPlayer ? player.pos.x : 0);
  const y = py !== undefined ? py : (hasPlayer ? player.pos.y : 0);
  const z = pz !== undefined ? pz : (hasPlayer ? player.pos.z : 0);

  let ambient = 1.0;
  let lampBoost = 0;
  if (typeof getLightingStealthInfo === 'function') {
    const li = getLightingStealthInfo(x, y, z);
    ambient = li.ambient;
    lampBoost = li.lampBoost;
  }

  const foliage = (typeof natureConceal === 'function') ? Math.max(0, Math.min(1, natureConceal(x, z))) : 0;
  const wallNear = _stealthWallShadow(x, y, z);
  const crouched = !!(hasPlayer && (player.crouched || (player.crouchFrac || 0) > 0.5));
  const hovering = !!(hasPlayer && player.hover);
  const hSpd = (hasPlayer && player.vel) ? Math.hypot(player.vel.x || 0, player.vel.z || 0) : 0;
  const sprinting = !crouched && !hovering && hSpd > ((typeof WALK_SPEED !== 'undefined' ? WALK_SPEED : 7.0) * 1.15);

  // Foliage + building shade reduce ambient sunlight/moonlight, while direct lamps override shadow
  const coverShadow = foliage * cfg.foliageShadowMax + wallNear * (crouched ? cfg.wallCoverShadow : cfg.wallCoverShadow * 0.55);
  let vis = Math.max(0.08, ambient - coverShadow) + lampBoost;

  if (crouched) vis *= cfg.crouchVisMult;
  if (sprinting) vis += cfg.sprintVisBoost;
  if (hovering) vis += cfg.hoverVisBoost;

  vis = Math.max(cfg.visMin, Math.min(cfg.visMax, vis));

  STEALTH_STATE.visibility = vis;
  STEALTH_STATE.ambient = ambient;
  STEALTH_STATE.lampBoost = lampBoost;
  STEALTH_STATE.coverShadow = coverShadow;
  STEALTH_STATE.crouched = crouched;
  STEALTH_STATE.label = stealthStateLabel();
  return vis;
}

function stealthVisibility() {
  return STEALTH_STATE.visibility;
}

function stealthDetectRangeMult() {
  const cfg = _stealthCfg();
  const minS = cfg.detectRangeMinScale;
  return minS + (1 - minS) * Math.max(0, Math.min(1, STEALTH_STATE.visibility));
}

function stealthCountSuspicious() {
  let n = 0;
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.asleep) continue;
      if (e.aiState === 'investigate') n++;
    }
  }
  STEALTH_STATE.suspiciousCount = n;
  return n;
}

function stealthStateLabel() {
  const wl = wantedLevel();
  if (wl > 0 && _wantedState === 'pursuit') return 'SPOTTED';
  if (wl > 0 && _wantedState === 'searching') return 'SUSPICIOUS';
  if (STEALTH_STATE.suspiciousCount > 0) return 'SUSPICIOUS';
  const cfg = _stealthCfg();
  const v = STEALTH_STATE.visibility;
  if (v < cfg.hiddenThreshold) return 'HIDDEN';
  if (v < cfg.dimThreshold) return 'DIM';
  return 'LIT';
}

function stealthGetState() {
  if (typeof player !== 'undefined' && player) {
    STEALTH_STATE.crouched = !!(player.crouched || (player.crouchFrac || 0) > 0.5);
  }
  STEALTH_STATE.label = stealthStateLabel();
  return STEALTH_STATE;
}

// Track grabbed or recently launched TK objects for dual-LOS checks
function stealthTrackTkObject(body, kind, pos, mass) {
  const p = pos || (body && body.position);
  if (!p || !Number.isFinite(p.x + p.y + p.z)) return;
  for (let i = 0; i < _tkTrackedObjs.length; i++) {
    const rec = _tkTrackedObjs[i];
    if (body && rec.body === body) {
      rec.x = p.x; rec.y = p.y; rec.z = p.z;
      rec.t = _simT;
      rec.kind = kind || rec.kind;
      if (mass > 0) rec.mass = mass;
      return;
    }
  }
  if (_tkTrackedObjs.length >= _STEALTH_MAX_TRACKED) _tkTrackedObjs.shift();
  _tkTrackedObjs.push({
    body: body || null,
    x: p.x, y: p.y, z: p.z,
    t: _simT,
    kind: kind || 'grab',
    mass: mass || (body && body.mass) || 5,
  });
}

// Transition an unalerted Combine unit into suspicious/investigate state (amber).
// When opts.allowDeferred is true, records the investigate target even if the unit
// is briefly staggered/tumbling so it investigates immediately on recovery.
function stealthAlertInvestigate(e, pos, reason, opts) {
  if (!e || e.dead || e.asleep || e.boss || !e.body) return false;
  if (e.faction !== 'combine') return false;
  const allowDeferred = !!(opts && opts.allowDeferred);
  if (!allowDeferred && (e.held || e.pinned)) return false;
  if (e.aiState === 'chase' || e.aiState === 'attack' || e.aiState === 'routed') return false;
  if (!allowDeferred && (e.aiState === 'tk' || e.aiState === 'recover')) return false;
  if (!pos || !Number.isFinite(pos.x + pos.z)) return false;

  const cfg = _stealthCfg();
  const py = Number.isFinite(pos.y) ? pos.y : (typeof heightAt === 'function' ? heightAt(pos.x, pos.z) : 0);
  e.investigatePos = { x: pos.x, y: py, z: pos.z };
  e.investigateT = cfg.investigateWalkMax;
  e.investigateScanT = cfg.investigateScanTime;
  e.investigateScanning = false;
  e.investigateBlockedT = 0;
  const wasInvestigating = e.aiState === 'investigate';
  e.investigateReason = reason || 'tk_object';
  if (!e.held && !e.pinned && e.aiState !== 'tk' && e.aiState !== 'recover') {
    e.aiState = 'investigate';
  }
  if (!wasInvestigating && typeof audioStealthCue === 'function') {
    audioStealthCue('suspicious');
  }

  // Snap attention yaw toward the disturbance / incoming hit direction immediately
  if (opts && Number.isFinite(opts.lookYaw)) {
    e.facingYaw = opts.lookYaw;
  } else {
    const dx = pos.x - e.body.position.x;
    const dz = pos.z - e.body.position.z;
    if (dx * dx + dz * dz > 0.04) e.facingYaw = Math.atan2(dx, dz);
  }
  return true;
}

// Trace a short cautious point back along an incoming hit direction without crossing
// solid walls or ever reading player.pos — guarantees unseen hits never leak player location.
function _traceUnseenHitOrigin(basePos, hitDir, fallbackKb) {
  const bx = basePos.x;
  const by = Number.isFinite(basePos.y) ? basePos.y : (typeof heightAt === 'function' ? heightAt(bx, basePos.z) : 0);
  const bz = basePos.z;
  let dx = 0, dz = 0;
  if (hitDir && Number.isFinite(hitDir.x + hitDir.z)) {
    const hl = Math.hypot(hitDir.x, hitDir.z);
    if (hl > 0.05) { dx = -hitDir.x / hl; dz = -hitDir.z / hl; }
  }
  if (dx === 0 && dz === 0 && fallbackKb && Number.isFinite(fallbackKb.x + fallbackKb.z)) {
    const kl = Math.hypot(fallbackKb.x, fallbackKb.z);
    if (kl > 1.0) { dx = -fallbackKb.x / kl; dz = -fallbackKb.z / kl; }
  }
  if (dx === 0 && dz === 0) {
    return { pos: { x: bx, y: by, z: bz }, lookYaw: null };
  }
  const cfg = _stealthCfg();
  const maxDist = cfg.unseenHitTraceDist || 7.5;
  const step = 1.5;
  let safeDist = 0;
  const eyeY = by + 0.55;
  for (let d = step; d <= maxDist + 0.01; d += step) {
    const tx = bx + dx * d;
    const tz = bz + dz * d;
    const ty = (typeof heightAt === 'function' ? heightAt(tx, tz) : by) + 1.0;
    if (typeof losBlocked === 'function' && losBlocked(bx, eyeY, bz, tx, ty, tz)) break;
    safeDist = d;
  }
  const finalD = safeDist > 0.1 ? safeDist : 0;
  const ox = bx + dx * finalD;
  const oz = bz + dz * finalD;
  const oy = typeof heightAt === 'function' ? heightAt(ox, oz) : by;
  return {
    pos: { x: ox, y: oy, z: oz },
    lookYaw: Math.atan2(dx, dz),
  };
}

// True LOS-based combat alert gate:
//  - If ANY living Combine troop (including victim), Combine vehicle, or sentry has
//    direct unobstructed LOS to the player (respecting getLightingStealthInfo() & crouch),
//    escalate to full 'pursuit' via wantedReportCrime.
//  - Otherwise (unseen hit / unseen kill / unseen TK push), NEVER trigger 'pursuit' or
//    leak player.pos: put victim into amber 'investigate' facing the incoming hit origin
//    and alert nearby squadmates ONLY to investigate that spot.
function stealthEvaluateCombatAlert(victim, hitPoint, hitDir, opts) {
  const o = opts || {};
  const vPos = (victim && victim.body && victim.body.position) ? victim.body.position : null;
  const basePt = (hitPoint && Number.isFinite(hitPoint.x + hitPoint.z)) ? hitPoint : vPos;
  const hasPlayer = typeof player !== 'undefined' && player && !player.dead && player.pos;
  const seen = hasPlayer ? _anyUnitSeesPlayer() : false;

  if (seen) {
    if (o.violent !== false) wantedMarkViolent();
    if (victim && !victim.dead) {
      victim.provoked = true;
      victim.provokedT = _simT;
      victim.warnT = 0;
      victim._warnedThisAlert = true;
    }
    const heat = Number.isFinite(o.heat) ? o.heat : ((WANTED && WANTED.crimeHeat) || 32);
    wantedReportCrime(heat, o.reason || 'unit_damaged', player.pos);
    return { seen: true, state: 'pursuit', alerted: 1 };
  }

  // Unseen hit/kill: compute honest impact/incoming origin without ever touching player.pos
  if (!basePt) return { seen: false, state: 'patrol', alerted: 0 };
  const fbKb = victim ? { x: victim.kbx || 0, z: victim.kbz || 0 } : null;
  const traced = _traceUnseenHitOrigin(basePt, hitDir, fbKb);
  const invSpot = traced.pos;
  const reason = o.kill ? 'ally_down' : (o.reason === 'destruction' ? 'destruction' : 'unseen_hit');
  const cfg = _stealthCfg();
  const squadR = Number.isFinite(o.squadRadius)
    ? o.squadRadius
    : (o.kill ? (cfg.unseenKillSquadRadius || 18) : (cfg.unseenHitSquadRadius || 20));
  const squadR2 = squadR * squadR;

  let alerted = 0;
  // 1. Victim enters cautious amber investigate immediately facing the incoming hit direction
  if (victim && !victim.dead && victim.faction === 'combine') {
    if (stealthAlertInvestigate(victim, invSpot, reason, { allowDeferred: true, lookYaw: traced.lookYaw })) {
      alerted++;
    }
  }

  // 2. Alert nearby squadmates ONLY to investigate the impact/origin spot (never auto-targeting player)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    const cands = [];
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e === victim || e.dead || e.asleep || e.held || e.pinned || e.boss || !e.body) continue;
      if (e.faction !== 'combine') continue;
      if (e.aiState === 'chase' || e.aiState === 'attack' || e.aiState === 'routed') continue;
      const ep = e.body.position;
      const dx = ep.x - basePt.x, dz = ep.z - basePt.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= squadR2) cands.push({ e, d2 });
    }
    cands.sort((a, b) => a.d2 - b.d2);
    const maxSquad = 4;
    for (let i = 0; i < cands.length && i < maxSquad; i++) {
      // Fan squadmate waypoints slightly around the impact spot so they don't stack single-file
      const ang = (i * 2.1) + 0.6;
      const rad = 1.6 + (i % 2) * 1.1;
      const spot = {
        x: invSpot.x + Math.cos(ang) * rad,
        y: invSpot.y,
        z: invSpot.z + Math.sin(ang) * rad,
      };
      if (stealthAlertInvestigate(cands[i].e, spot, reason, { allowDeferred: false })) {
        alerted++;
      }
    }
  }

  // If already in searching cooldown, update LKP ONLY to the impact origin (never player.pos)
  if (wantedLevel() > 0 && _wantedState === 'searching') {
    _lastKnownPos = { x: invSpot.x, y: invSpot.y, z: invSpot.z };
    _searchTimer = Math.max(_searchTimer, Math.min(_searchDur, 7.5));
  }

  if (alerted > 0) {
    addRadarBlip(invSpot.x, invSpot.z, 4.5, '#ffbe44');
    stealthCountSuspicious();
  }
  return { seen: false, state: 'investigate', alerted, spot: invSpot };
}

// Emit a sound distraction from a TK-thrown/dropped prop impact.
// Alerts unalerted Combine enforcers within mass/speed-scaled radius even through walls.
function stealthEmitNoise(x, y, z, impactSpeed, mass, opts) {
  if (!Number.isFinite(x + y + z) || !Number.isFinite(impactSpeed)) return { radius: 0, alerted: 0 };
  const cfg = _stealthCfg();
  if (impactSpeed < cfg.noiseMinSpeed) return { radius: 0, alerted: 0 };

  const body = opts && opts.body;
  if (body) {
    const prevT = _noiseBodyCooldown.get(body);
    if (prevT !== undefined && (_simT - prevT) < cfg.noiseCooldownPerBody) {
      return { radius: 0, alerted: 0 };
    }
    _noiseBodyCooldown.set(body, _simT);
  }

  const m = Math.max(0.1, Number.isFinite(mass) ? mass : (body && body.mass) || 1.0);
  const spdFrac = Math.max(0, Math.min(1, (impactSpeed - cfg.noiseMinSpeed) / 14.0));
  let radius;
  if (m <= cfg.noiseSmallMassMax) {
    radius = cfg.noiseSmallRadiusMin + (cfg.noiseSmallRadiusMax - cfg.noiseSmallRadiusMin) * spdFrac;
  } else if (m <= cfg.noiseMedMassMax) {
    radius = cfg.noiseMedRadiusMin + (cfg.noiseMedRadiusMax - cfg.noiseMedRadiusMin) * spdFrac;
  } else {
    radius = cfg.noiseHeavyRadiusMin + (cfg.noiseHeavyRadiusMax - cfg.noiseHeavyRadiusMin) * spdFrac;
  }
  if (opts && Number.isFinite(opts.radiusOverride)) radius = opts.radiusOverride;

  STEALTH_STATE.lastNoiseT = _simT;
  STEALTH_STATE.lastNoiseR = radius;
  STEALTH_STATE.lastNoisePos = { x, y, z };

  // Subtle visual feedback cues: brief ground ring + amber radar blip
  if (typeof fxSoundRing === 'function') fxSoundRing(x, y, z, radius);
  addRadarBlip(x, z, 3.6, '#ffbe44');

  // Gather unalerted Combine guards inside sound radius (ignores LOS — sound passes walls/cover)
  let alerted = 0;
  if (typeof enemies !== 'undefined' && Array.isArray(enemies) && wantedLevel() === 0) {
    const cands = [];
    const r2 = radius * radius;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.held || e.pinned || e.asleep || e.boss || !e.body) continue;
      if (e.faction !== 'combine') continue;
      if (e.aiState !== 'patrol' && e.aiState !== 'investigate') continue;
      const ep = e.body.position;
      const dx = ep.x - x, dz = ep.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r2) cands.push({ e, d2 });
    }
    cands.sort((a, b) => a.d2 - b.d2);
    const maxN = cfg.noiseAlertMaxGuards || 4;
    const spot = { x, y, z };
    for (let i = 0; i < cands.length && alerted < maxN; i++) {
      if (stealthAlertInvestigate(cands[i].e, spot, 'sound')) alerted++;
    }
    if (alerted > 0) {
      stealthCountSuspicious();
      if (typeof awardTkBonusXp === 'function') {
        awardTkBonusXp('DISTRACTION', undefined, 'sound lure');
      }
    }
  }
  return { radius, alerted };
}

function unitCanSeePlayer(ox, oy, oz, yaw, maxRange, halfFovRad) {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) return false;
  const pp = player.pos;
  // Refresh visibility lazily if stale (>0.12s) so sight checks always reflect current stance/light
  if (_simT - _stealthVisT > 0.12 || _stealthVisT < 0) {
    _stealthVisT = _simT;
    stealthComputeVisibility(pp.x, pp.y, pp.z);
  }
  const effRange = (maxRange || 34) * stealthDetectRangeMult();
  // Lower target point when crouched so low barriers/cover genuinely break LOS
  const targetY = pp.y + (player.crouched ? 0.92 : 1.25);
  return unitCanSeePoint(ox, oy, oz, yaw, pp.x, targetY, pp.z, effRange, halfFovRad);
}

// Called whenever the player uses ANY telekinesis ability
// ('grab' | 'push' | 'throw' | 'heavy_grab' | 'heavy_throw').
// Dual Line-of-Sight rule (Stealth Pass 1):
//   • Confirmed TK alert (full wanted/pursuit) ONLY if an observer has LOS to BOTH
//     the player AND the manipulated object (or to the player directly when no distinct
//     target point is supplied).
//   • If an enforcer sees ONLY the TK-moved/launched object (player is occluded/unseen),
//     they enter suspicious 'investigate' (amber) toward the object without raising
//     the red wanted level.
function wantedWitnessTelekinesis(kind, targetPos, body) {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) {
    return { witnessed: false, witnessKind: null, suspicious: 0 };
  }
  const pp = player.pos;
  const hasTgt = !!(targetPos && Number.isFinite(targetPos.x + targetPos.y + targetPos.z));
  if (hasTgt || body) {
    stealthTrackTkObject(body || null, kind, hasTgt ? targetPos : null);
  }
  const troopRange = (WANTED && WANTED.troopSightRange) || 34;
  const troopFov = (WANTED && WANTED.troopSightHalfFov) || 1.08;
  const vehRange = (WANTED && WANTED.vehicleSightRange) || 44;
  const vehFov = (WANTED && WANTED.vehicleSightHalfFov) || 0.96;

  let witnessKind = null;
  let witnessPos = null;
  let suspiciousCount = 0;

  // 1. Living ground troops (Combine & patrol units)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.asleep || e.boss || !e.body) continue;
      const ep = e.body.position;
      const ey = ep.y + 0.55;
      const yaw = Number.isFinite(e.facingYaw) ? e.facingYaw : (e.mesh ? e.mesh.rotation.y : 0);
      const seesPlayer = unitCanSeePlayer(ep.x, ey, ep.z, yaw, troopRange, troopFov);
      const seesObj = hasTgt
        ? unitCanSeePoint(ep.x, ey, ep.z, yaw, targetPos.x, targetPos.y + 0.4, targetPos.z, troopRange, troopFov)
        : false;

      if ((hasTgt && seesPlayer && seesObj) || (!hasTgt && seesPlayer)) {
        witnessKind = 'troop';
        witnessPos = pp;
        e.provoked = true;
        e.provokedT = _simT;
        break;
      } else if (hasTgt && seesObj && !seesPlayer) {
        // Saw ONLY the floating/thrown object — suspicious investigate (amber), no red wanted spike
        if (stealthAlertInvestigate(e, targetPos, 'tk_object')) suspiciousCount++;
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
      const seesPlayer = unitCanSeePlayer(cp.x, cy, cp.z, yaw, vehRange, vehFov);
      const seesObj = hasTgt
        ? unitCanSeePoint(cp.x, cy, cp.z, yaw, targetPos.x, targetPos.y + 0.4, targetPos.z, vehRange, vehFov)
        : false;
      if ((hasTgt && seesPlayer && seesObj) || (!hasTgt && seesPlayer)) {
        witnessKind = 'vehicle';
        witnessPos = pp;
        break;
      }
    }
  }

  // 3. Surveillance sentry drones
  if (!witnessKind && typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    const pVis = stealthDetectRangeMult();
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.held || !s.body) continue;
      const seesPlayer = sentryCanSee(s, pp.x, pp.y + (player.crouched ? 0.92 : 1.25), pp.z, pVis);
      const seesObj = hasTgt ? sentryCanSee(s, targetPos.x, targetPos.y + 0.4, targetPos.z, 1) : false;
      if ((hasTgt && seesPlayer && seesObj) || (!hasTgt && seesPlayer)) {
        witnessKind = 'sentry';
        witnessPos = pp;
        break;
      }
    }
  }

  if (!witnessKind) {
    if (suspiciousCount > 0 && hasTgt) {
      addRadarBlip(targetPos.x, targetPos.z, 4.0, '#ffbe44');
      stealthCountSuspicious();
      if (wantedLevel() === 0 && typeof awardTkBonusXp === 'function') {
        awardTkBonusXp('DISTRACTION', undefined, 'unseen tk lure');
      }
    }
    return { witnessed: false, witnessKind: null, suspicious: suspiciousCount };
  }

  // Avoid double-counting the exact same ability frame while letting distinct TK verbs escalate
  const kName = String(kind || 'grab');
  if (_simT - _lastTkWitnessT < 0.35 && _lastTkWitnessKind === kName && wantedLevel() > 0) {
    wantedOnSighting(witnessPos || pp);
    return { witnessed: true, witnessKind, suspicious: 0 };
  }
  _lastTkWitnessT = _simT;
  _lastTkWitnessKind = kName;

  const isHeavy = kName === 'heavy_grab' || kName === 'heavy_throw';
  const heatAdd = isHeavy
    ? ((WANTED && WANTED.heavyTkWitnessHeat) || 40)
    : ((WANTED && WANTED.tkWitnessHeat) || 26);
  wantedReportCrime(heatAdd, 'tk_' + kName, witnessPos || pp);
  return { witnessed: true, witnessKind, suspicious: 0 };
}

// Throttled (~4.5 Hz) live stealth perception pass:
//  1. Evaluates dual-LOS against actively held or recently launched TK objects so
//     guards walking into view of a floating/flying object react cleanly.
//  2. Lets investigating (amber) guards escalate if they spot an exposed player at
//     close range or actively using TK.
function _updateStealthPerception() {
  if (typeof player === 'undefined' || !player || player.dead || !player.pos) return;
  const cfg = _stealthCfg();
  const pp = player.pos;

  // Prune expired tracked TK objects and sync live body positions
  for (let i = _tkTrackedObjs.length - 1; i >= 0; i--) {
    const rec = _tkTrackedObjs[i];
    if (_simT - rec.t > cfg.tkActiveWindow) {
      _tkTrackedObjs.splice(i, 1);
      continue;
    }
    if (rec.body && rec.body.position && Number.isFinite(rec.body.position.x)) {
      rec.x = rec.body.position.x;
      rec.y = rec.body.position.y;
      rec.z = rec.body.position.z;
    }
  }

  const heldObj = (typeof tk !== 'undefined' && tk && tk.held && tk.held.body && tk.held.body.position)
    ? tk.held : null;
  if (heldObj) {
    stealthTrackTkObject(heldObj.body, heldObj.heavyPull ? 'heavy_grab' : 'grab', heldObj.body.position, heldObj.mass);
  }

  if (wantedLevel() > 0 || typeof enemies === 'undefined' || !Array.isArray(enemies)) {
    stealthCountSuspicious();
    return;
  }

  const troopRange = (WANTED && WANTED.troopSightRange) || 34;
  const troopFov = (WANTED && WANTED.troopSightHalfFov) || 1.08;
  const visScale = stealthDetectRangeMult();
  const closeSpotR = cfg.investigateSpotCloseRange * visScale;

  let suspCount = 0;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead || e.asleep || e.held || e.pinned || e.boss || !e.body) continue;
    if (e.faction !== 'combine') continue;
    if (e.aiState === 'investigate') suspCount++;

    const ep = e.body.position;
    const dxP = pp.x - ep.x, dzP = pp.z - ep.z;
    const dPlayer = Math.hypot(dxP, dzP);
    // Cheap far-cull: skip guards too far from both player and tracked objects
    if (dPlayer > troopRange + 28 && _tkTrackedObjs.length === 0) continue;

    const ey = ep.y + 0.55;
    const yaw = Number.isFinite(e.facingYaw) ? e.facingYaw : (e.mesh ? e.mesh.rotation.y : 0);

    // 1. Live dual-LOS check against actively held or recently flying TK objects
    if (_tkTrackedObjs.length > 0 && (e.aiState === 'patrol' || e.aiState === 'investigate')) {
      let seesPlayerCached = null;
      for (let j = 0; j < _tkTrackedObjs.length; j++) {
        const obj = _tkTrackedObjs[j];
        const odx = obj.x - ep.x, odz = obj.z - ep.z;
        if (odx * odx + odz * odz > troopRange * troopRange) continue;
        // Skip stationary objects that have already come to rest unless currently held
        const isHeld = !!(heldObj && heldObj.body === obj.body);
        if (!isHeld && obj.body && obj.body.velocity) {
          const v2 = obj.body.velocity.x * obj.body.velocity.x +
                     obj.body.velocity.y * obj.body.velocity.y +
                     obj.body.velocity.z * obj.body.velocity.z;
          if (v2 < 1.2 && (_simT - obj.t) > 0.65) continue;
        }
        if (!unitCanSeePoint(ep.x, ey, ep.z, yaw, obj.x, obj.y + 0.35, obj.z, troopRange, troopFov)) continue;
        if (seesPlayerCached === null) {
          seesPlayerCached = unitCanSeePlayer(ep.x, ey, ep.z, yaw, troopRange, troopFov);
        }
        if (seesPlayerCached) {
          // Confirmed dual-LOS: guard sees BOTH player and active TK object!
          e.provoked = true;
          e.provokedT = _simT;
          wantedReportCrime((WANTED && WANTED.tkWitnessHeat) || 26, 'tk_dual_los', pp);
          return;
        } else {
          // Sees ONLY the TK-moved object -> suspicious investigate toward its spot
          if (e.aiState !== 'investigate') {
            if (stealthAlertInvestigate(e, obj, 'tk_object')) suspCount++;
            addRadarBlip(obj.x, obj.z, 3.6, '#ffbe44');
          } else if (e.investigatePos) {
            e.investigatePos.x = obj.x;
            e.investigatePos.y = obj.y;
            e.investigatePos.z = obj.z;
            e.investigateT = Math.max(e.investigateT || 0, cfg.investigateWalkMax * 0.6);
          }
        }
      }
    }

    // 2. Investigating (suspicious) guard spotting an exposed player directly
    if (e.aiState === 'investigate' && dPlayer <= troopRange * visScale) {
      if (unitCanSeePlayer(ep.x, ey, ep.z, yaw, troopRange, troopFov)) {
        const nearDisturbance = e.investigatePos
          ? (Math.hypot(pp.x - e.investigatePos.x, pp.z - e.investigatePos.z) <= cfg.investigateObjNearPlayer)
          : false;
        const highAlert = e.investigateReason === 'unseen_hit' || e.investigateReason === 'ally_down';
        const exposed = dPlayer <= closeSpotR ||
          (highAlert && STEALTH_STATE.visibility >= cfg.hiddenThreshold) ||
          (nearDisturbance && STEALTH_STATE.visibility >= cfg.hiddenThreshold) ||
          !!heldObj;
        if (exposed) {
          e.provoked = true;
          e.provokedT = _simT;
          const crimeReason = highAlert ? 'unseen_hit_spotted' : 'spotted_investigating';
          wantedReportCrime((WANTED && WANTED.tkWitnessHeat) || 26, crimeReason, pp);
          return;
        }
      }
    }
  }
  STEALTH_STATE.suspiciousCount = suspCount;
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
      if (!e || e.dead || e.asleep || e.boss || e.held || !e.body) continue;
      if (e.faction && e.faction !== 'combine') continue;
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
    const pVis = stealthDetectRangeMult();
    const py = pp.y + (player.crouched ? 0.92 : 1.25);
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.held || !s.body) continue;
      if (sentryCanSee(s, pp.x, py, pp.z, pVis)) return true;
    }
  }
  return false;
}

// ---------- update ----------

function updateSentries(dt, time) {
  const stepDt = Math.max(0, Math.min(dt || 0, 0.1));
  _simT += stepDt;
  _now = _simT;

  // ---- Stealth Pass 1: throttled visibility meter & live dual-LOS perception ----
  if (typeof player !== 'undefined' && player && !player.dead && player.pos) {
    if (_simT - _stealthVisT >= 0.10 || _stealthVisT < 0) {
      _stealthVisT = _simT;
      stealthComputeVisibility(player.pos.x, player.pos.y, player.pos.z);
    }
    const pollInt = _stealthCfg().witnessPollInterval || 0.22;
    if (_simT - _stealthPollT >= pollInt || _stealthPollT < 0) {
      _stealthPollT = _simT;
      _updateStealthPerception();
    }
  }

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
          _violentCrimeThisAlert = false;
          if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
            for (let i = 0; i < enemies.length; i++) {
              const e = enemies[i];
              if (!e || e.dead) continue;
              e.provoked = false;
              e.warnT = 0;
              e._warnedThisAlert = false;
              if (e.aiState === 'search' || e.aiState === 'chase' || e.aiState === 'attack') e.aiState = 'patrol';
            }
          }
          if (typeof occupationResetAlert === 'function') occupationResetAlert();
          if (typeof tkEncounterResolve === 'function') tkEncounterResolve('evaded');
          if (typeof uiToast === 'function') uiToast('WANTED CLEARED', 'Combine units returning to patrol');
        }
      }
    }
  } else {
    _wantedState = 'peaceful';
    _prevWantedLv = 0;
    _searchTimer = 0;
    if (wl === 0) {
      _lastKnownPos = null;
      _violentCrimeThisAlert = false;
    }
  }

  _responseCd = Math.max(0, _responseCd - stepDt);

  // ---- stand-down: when wanted is cold, make sure no lingering provoked state stays stuck ----
  if (wantedLevel() === 0 && (typeof occupationLevel !== 'function' || occupationLevel() === 0)) {
    if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
      for (const e of enemies) {
        if (e.dead || !e.provoked) continue;
        if (_simT - (e.provokedT || 0) < 3) continue;
        e.provoked = false;
        e.warnT = 0;
        e._warnedThisAlert = false;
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
    const _refForSuppress = _lastKnownPos || player.pos;
    if (alive < WANTED.responseMax &&
        !(typeof outpostsSuppressSwarmAt === 'function' && outpostsSuppressSwarmAt(_refForSuppress.x, _refForSuppress.z))) {
      const ref = _refForSuppress;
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
      const perpX = -Math.sin(a), perpZ = Math.cos(a);
      const kinds = escLv >= 3 ? ['enforcer', 'rifleman'] : ['cop', 'rifleman'];
      let spawned = 0;
      for (const k of kinds) {
        const side = spawned % 2 === 0 ? -1 : 1;
        const e = spawnEnemy(rx + Math.cos(a) * 5 + perpX * side * 3.5, rz + Math.sin(a) * 5 + perpZ * side * 3.5, k);
        if (e) {
          e.provoked = (_wantedState === 'pursuit');
          e.provokedT = _simT;
          e._flankSign = side;
          e.storyTag = 'response';
          e.noRespawn = true;
          if (_wantedState !== 'pursuit' && _lastKnownPos) {
            stealthAlertInvestigate(e, _lastKnownPos, 'dispatch');
          }
          spawned++;
        }
      }
      if (spawned) {
        _responseCd = WANTED.responseCd;
        _heat = Math.max(_heat, WANTED.responseHeat);
        if (typeof uiToast === 'function') uiToast('REINFORCEMENTS', 'Combine units moving to last known position');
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
  _violentCrimeThisAlert = false; _copWarnToastT = -99;
  _tkTrackedObjs.length = 0;
  STEALTH_STATE.suspiciousCount = 0;
  for (const s of sentries) { s.reported = false; s.state = 'patrol'; s.target = null; s.trackT = 0; s.loseT = 0; }
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (const e of enemies) {
      if (!e || e.dead) continue;
      e.provoked = false;
      e.warnT = 0;
      e._warnedThisAlert = false;
      e._burstLeft = 0;
      e._burstShotT = 0;
      e._coverPos = null;
      e.investigatePos = null;
      e.investigateT = 0;
      e.investigateScanT = 0;
      e.investigateScanning = false;
      e.investigateReason = '';
      if (e.aiState === 'search' || e.aiState === 'chase' || e.aiState === 'attack' || e.aiState === 'investigate') e.aiState = 'patrol';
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

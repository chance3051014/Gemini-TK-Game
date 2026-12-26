// ============================================================
// world.js — renderer, scene, streaming terrain chunks, instanced
// decor (trees/rocks/bushes/grass), water, buildings, lighting,
// and the shared cannon.js physics world (static colliders).
// ============================================================
//
// FILE MAP:
//   renderer/scene/physics init · water · far terrain shell ·
//   palette/terrain color · procedural surface textures ·
//   PolyHaven PBR textures · character textures · streaming chunks
//   (build/decorate/dispose) · buildings/landmarks · updateWorld ·
//   minimap · instancing helpers (markInstanceRange/flush)

let renderer, scene, camera;
let PHYS_WORLD = null;
const STATIC_AABBS = [];        // player collision: {minX,maxX,minZ,maxZ,y0,y1}
const chunkData = new Map();    // "cx,cz" -> {group, trees:[{x,z,r}], meshes:[]}
const pendingChunks = [];
let sunLight, sunTarget, hemiLight;
let farShell = null;

let isSoftwareGl = false;
let _matCount = 0;

// ---------- AAA Graphics Quality Presets (persisted, live-switchable) ----------
const GFX_PRESETS = {
  low: {
    label: 'LOW', dprCap: 1.0, shadows: false, shadowSize: 512,
    shadowRange: 40, shadowSkip: 3, postfx: false, ssao: false, propCull: 65, enemyStream: 105,
  },
  medium: {
    label: 'MEDIUM', dprCap: 1.25, shadows: true, shadowSize: 1024,
    shadowRange: 48, shadowSkip: 2, postfx: true, ssao: true, propCull: 90, enemyStream: 140,
  },
  high: {
    label: 'HIGH', dprCap: 1.1, shadows: true, shadowSize: 2048,
    shadowRange: 56, shadowSkip: 1, postfx: true, ssao: true, propCull: 155, enemyStream: 185,
  },
};
let _gfxTier = 'medium';
try {
  const saved = typeof localStorage !== 'undefined' && localStorage.getItem('psion_gfx_v1');
  if (saved && GFX_PRESETS[saved]) _gfxTier = saved;
} catch (_) {}
function gfxPreset() { return GFX_PRESETS[_gfxTier] || GFX_PRESETS.medium; }
function gfxTierName() { return _gfxTier; }

function applyGraphicsQuality(tier, silent) {
  if (!GFX_PRESETS[tier]) tier = 'medium';
  _gfxTier = tier;
  try { if (typeof localStorage !== 'undefined') localStorage.setItem('psion_gfx_v1', tier); } catch (_) {}
  const p = GFX_PRESETS[tier];
  const _qs = typeof location !== 'undefined' ? location.search : '';
  const dprParam = /[?&]dpr=([0-9.]+)/.exec(_qs);
  const dprCap = dprParam ? parseFloat(dprParam[1]) : (isSoftwareGl ? 1 : p.dprCap);
  const noShadow = _qs.includes('noshadow') || !p.shadows;
  const smParam = /[?&]shadow=(\d+)/.exec(_qs);
  const shadowSize = smParam ? +smParam[1] : (isSoftwareGl ? Math.min(1024, p.shadowSize) : p.shadowSize);

  if (renderer) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = !noShadow;
    renderer.shadowMap.type = (tier === 'high') ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
  }
  if (sunLight) {
    sunLight.castShadow = !noShadow;
    const r = p.shadowRange;
    sunLight.shadow.camera.left = -r; sunLight.shadow.camera.right = r;
    sunLight.shadow.camera.top = r;   sunLight.shadow.camera.bottom = -r;
    sunLight.shadow.camera.updateProjectionMatrix();
    if (sunLight.shadow.mapSize.x !== shadowSize) {
      sunLight.shadow.mapSize.set(shadowSize, shadowSize);
      if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
    }
  }
  if (typeof setPostFXEnabled === 'function') setPostFXEnabled(p.postfx && !isSoftwareGl, tier === 'high');
  if (!silent && typeof uiToast === 'function') uiToast('GRAPHICS: ' + p.label, noShadow ? 'shadows off · max framerate' : `${shadowSize}px shadows · ${p.postfx ? (p.ssao ? 'SSAO + bloom' : 'bloom on') : 'direct render'}`);
  if (typeof uiSyncQualityBtns === 'function') uiSyncQualityBtns();
}

// shared geometry / material caches (created lazily)
const GEO = {};
const MAT = {};
function geo(key, make) { return GEO[key] || (GEO[key] = make()); }
function mat(key, make) {
  let m = MAT[key];
  if (!m) { m = MAT[key] = make(); _matCount++; }
  m.userData.matKey = key; // lets the settlement static-merge find its meshes
  return m;
}

// ---------- global physics stability & rest system ----------
// Realistic global defaults for every dynamic rigid body (props, trees,
// building blocks, lamps, huts, detached weapons) so objects bleed off
// spin/slide naturally, tip flat onto faces instead of balancing on edges,
// and settle cleanly to full sleep without micro-jitter.
const PHYS_DEFAULTS = {
  linearDamping: 0.04,
  angularDamping: 0.18,
  sleepSpeedLimit: 0.22,
  sleepTimeLimit: 0.65,
  friction: 0.82,
  restitution: 0.02,
  groundBounce: 0.02,
  groundBounceMinVy: 2.8,
};

function applyDynamicBodyDefaults(b, opts) {
  if (!b) return b;
  if (opts && typeof opts === 'object') {
    b._customPhysics = true;
    b.linearDamping = opts.linearDamping !== undefined ? opts.linearDamping : PHYS_DEFAULTS.linearDamping;
    b.angularDamping = opts.angularDamping !== undefined ? opts.angularDamping : PHYS_DEFAULTS.angularDamping;
    b.sleepSpeedLimit = opts.sleepSpeedLimit !== undefined ? opts.sleepSpeedLimit : PHYS_DEFAULTS.sleepSpeedLimit;
    b.sleepTimeLimit = opts.sleepTimeLimit !== undefined ? opts.sleepTimeLimit : PHYS_DEFAULTS.sleepTimeLimit;
    if (b.collisionFilterMask === 1) b.collisionFilterMask = -1;
    return b;
  }
  if (b._customPhysics) {
    if (b.collisionFilterMask === 1) b.collisionFilterMask = -1;
    return b;
  }
  b.linearDamping = PHYS_DEFAULTS.linearDamping;
  b.angularDamping = PHYS_DEFAULTS.angularDamping;
  b.sleepSpeedLimit = PHYS_DEFAULTS.sleepSpeedLimit;
  b.sleepTimeLimit = PHYS_DEFAULTS.sleepTimeLimit;
  if (b.collisionFilterMask === 1) b.collisionFilterMask = -1;
  return b;
}

// Ground surface height including planar roads, raised sidewalks, civic plazas & parcel pads.
function surfaceHeightAt(x, z) {
  if (typeof southRiverSurfaceY === 'function') {
    const sy = southRiverSurfaceY(x, z);
    if (sy !== null) return sy;
  }
  if (typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN &&
      typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed) {
    return MASTER_PLANNER.surfaceAt(x, z).y;
  }
  let h = heightAt(x, z);
  if (typeof sidewalkLiftAt === 'function') h += sidewalkLiftAt(x, z);
  return h;
}

// Zero-allocation quaternion helpers for exact oriented collider support.
const _sgW = { x: 0, y: 0, z: 0, w: 1 };
const _sgAx = { x: 0, y: 0, z: 0 }, _sgAy = { x: 0, y: 0, z: 0 }, _sgAz = { x: 0, y: 0, z: 0 };
const _sgOff = { x: 0, y: 0, z: 0 }, _sgV = { x: 0, y: 0, z: 0 };
const _sgSup = { extY: 0.5, rx: 0, rz: 0, isFlat: true, alignX: 0, alignZ: 0 };
const _sgRes = { grounded: false, impact: 0, floor: 0, slept: false, isFlat: true };

function _qRotVec(qx, qy, qz, qw, vx, vy, vz, out) {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out.x = vx + qw * tx + (qy * tz - qz * ty);
  out.y = vy + qw * ty + (qz * tx - qx * tz);
  out.z = vz + qw * tz + (qx * ty - qy * tx);
}
function _qMul(ax, ay, az, aw, bx, by, bz, bw, out) {
  out.x = aw * bx + ax * bw + ay * bz - az * by;
  out.y = aw * by - ax * bz + ay * bw + az * bx;
  out.z = aw * bz + ax * by - ay * bx + az * bw;
  out.w = aw * bw - ax * bx - ay * by - az * bz;
}

// Compute the exact oriented lowest support extent, ground contact lever arm
// (rx, rz), flatness check, and settle-alignment torque axis for any Cannon
// body — both single-shape (Box, Cylinder/ConvexPolyhedron, Sphere) and
// multi-shape compound colliders (e.g., trunk cylinder + canopy sphere).
function bodyGroundSupport(b, out) {
  out = out || _sgSup;
  out.extY = 0.5; out.rx = 0; out.rz = 0; out.isFlat = true; out.alignX = 0; out.alignZ = 0;
  if (!b || !b.shapes || !b.shapes.length) return out;
  const bq = b.quaternion;
  if (!bq || !isFinite(bq.x + bq.y + bq.z + bq.w)) return out;

  // Compound body path (2+ shapes — e.g. trees with trunk cylinder + canopy sphere):
  // evaluate every shape's world-relative lowest contact so neither trunk nor canopy
  // ever sinks into terrain and felled trees settle naturally on both contact points.
  if (b.shapes.length > 1) {
    let minY = Infinity;
    let cylIdx = -1, sphIdx = -1;
    for (let si = 0; si < b.shapes.length; si++) {
      const sh = b.shapes[si];
      const shOff = b.shapeOffsets && b.shapeOffsets[si];
      const shQ = b.shapeOrientations && b.shapeOrientations[si];
      if (shQ && (shQ.x || shQ.y || shQ.z)) {
        _qMul(bq.x, bq.y, bq.z, bq.w, shQ.x, shQ.y, shQ.z, shQ.w, _sgW);
      } else {
        _sgW.x = bq.x; _sgW.y = bq.y; _sgW.z = bq.z; _sgW.w = bq.w;
      }
      if (shOff && (shOff.x || shOff.y || shOff.z)) {
        _qRotVec(bq.x, bq.y, bq.z, bq.w, shOff.x, shOff.y, shOff.z, _sgOff);
      } else {
        _sgOff.x = 0; _sgOff.y = 0; _sgOff.z = 0;
      }
      if (sh.halfExtents) {
        const hx = sh.halfExtents.x, hy = sh.halfExtents.y, hz = sh.halfExtents.z;
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, hx, 0, 0, _sgAx);
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, hy, 0, _sgAy);
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, 0, hz, _sgAz);
        const wy = _sgOff.y - (Math.abs(_sgAx.y) + Math.abs(_sgAy.y) + Math.abs(_sgAz.y));
        if (wy < minY) minY = wy;
      } else if (sh.vertices && sh.vertices.length) {
        if (cylIdx < 0) cylIdx = si;
        if (sh._cylHH === undefined) {
          let maxZ = 0, rTop = 0, rBot = 0;
          for (let i = 0; i < sh.vertices.length; i++) {
            const v = sh.vertices[i];
            const az = Math.abs(v.z);
            if (az > maxZ) maxZ = az;
            const r = Math.hypot(v.x, v.y);
            if (v.z >= 0) { if (r > rTop) rTop = r; }
            else { if (r > rBot) rBot = r; }
          }
          sh._cylHH = maxZ || 0.5;
          sh._cylRTop = rTop;
          sh._cylRBot = rBot;
        }
        for (let i = 0; i < sh.vertices.length; i++) {
          const v = sh.vertices[i];
          _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, v.x, v.y, v.z, _sgV);
          const wy = _sgV.y + _sgOff.y;
          if (wy < minY) minY = wy;
        }
      } else if (typeof sh.radius === 'number') {
        if (sphIdx < 0) sphIdx = si;
        const wy = _sgOff.y - sh.radius;
        if (wy < minY) minY = wy;
      }
    }

    // Average support lever arm across all near-lowest contacts across all shapes
    let sx = 0, sz = 0, cnt = 0;
    const tol = minY + 0.055;
    for (let si = 0; si < b.shapes.length; si++) {
      const sh = b.shapes[si];
      const shOff = b.shapeOffsets && b.shapeOffsets[si];
      const shQ = b.shapeOrientations && b.shapeOrientations[si];
      if (shQ && (shQ.x || shQ.y || shQ.z)) {
        _qMul(bq.x, bq.y, bq.z, bq.w, shQ.x, shQ.y, shQ.z, shQ.w, _sgW);
      } else {
        _sgW.x = bq.x; _sgW.y = bq.y; _sgW.z = bq.z; _sgW.w = bq.w;
      }
      if (shOff && (shOff.x || shOff.y || shOff.z)) {
        _qRotVec(bq.x, bq.y, bq.z, bq.w, shOff.x, shOff.y, shOff.z, _sgOff);
      } else {
        _sgOff.x = 0; _sgOff.y = 0; _sgOff.z = 0;
      }
      if (sh.vertices && sh.vertices.length) {
        for (let i = 0; i < sh.vertices.length; i++) {
          const v = sh.vertices[i];
          _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, v.x, v.y, v.z, _sgV);
          if (_sgV.y + _sgOff.y <= tol) {
            sx += _sgV.x + _sgOff.x;
            sz += _sgV.z + _sgOff.z;
            cnt++;
          }
        }
      } else if (typeof sh.radius === 'number') {
        if (_sgOff.y - sh.radius <= tol) {
          sx += _sgOff.x;
          sz += _sgOff.z;
          cnt++;
        }
      } else if (sh.halfExtents) {
        const hx = sh.halfExtents.x, hy = sh.halfExtents.y, hz = sh.halfExtents.z;
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, hx, 0, 0, _sgAx);
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, hy, 0, _sgAy);
        _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, 0, hz, _sgAz);
        const wy = _sgOff.y - (Math.abs(_sgAx.y) + Math.abs(_sgAy.y) + Math.abs(_sgAz.y));
        if (wy <= tol) {
          sx += _sgOff.x;
          sz += _sgOff.z;
          cnt++;
        }
      }
    }
    out.extY = Math.max(0.02, -minY);
    if (cnt > 0) { out.rx = sx / cnt; out.rz = sz / cnt; }

    // Natural 2-point side-resting slope for trunk-cylinder + canopy-sphere compound trees:
    // trunk butt rests at y = -hh with radius rBot while canopy rests at y = sphOffY with radius rCanopy.
    if (cylIdx >= 0) {
      const cSh = b.shapes[cylIdx];
      const cQ = b.shapeOrientations && b.shapeOrientations[cylIdx];
      if (cQ && (cQ.x || cQ.y || cQ.z)) _qMul(bq.x, bq.y, bq.z, bq.w, cQ.x, cQ.y, cQ.z, cQ.w, _sgW);
      else { _sgW.x = bq.x; _sgW.y = bq.y; _sgW.z = bq.z; _sgW.w = bq.w; }
      _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, 0, 1, _sgAz); // world trunk +Y axis

      const hh = cSh._cylHH || 1.6;
      const rBot = cSh._cylRBot || 0.34;
      let targetSin = Math.max(-0.35, Math.min(0.35, ((cSh._cylRTop || 0.18) - rBot) / (2 * hh)));
      if (sphIdx >= 0) {
        const sSh = b.shapes[sphIdx];
        const sOff = b.shapeOffsets && b.shapeOffsets[sphIdx];
        const cylOff = b.shapeOffsets && b.shapeOffsets[cylIdx];
        const dist = Math.max(0.5, ((sOff ? sOff.y : 0) - ((cylOff ? cylOff.y : 0) - hh)));
        // Exact angle where trunk butt (-hh*sin - rBot*cos) and canopy sphere (offY*sin - rCanopy)
        // touch the ground simultaneously.
        targetSin = Math.max(-0.48, Math.min(0.48, (sSh.radius - rBot * 0.96) / dist));
      }
      const errY = _sgAz.y - targetSin;
      out.isFlat = Math.abs(errY) < 0.125;
      // Smoothly taper the contact lever arm as the compound body nears its 2-point
      // resting slope so the reaction point doesn't snap back and forth across trunk/canopy.
      const leverRamp = out.isFlat ? 0 : Math.min(1, Math.abs(errY) / 0.42);
      out.rx *= leverRamp;
      out.rz *= leverRamp;
      if (!out.isFlat) {
        let hx = _sgAz.x, hz = _sgAz.z;
        const hlen = Math.hypot(hx, hz);
        if (hlen < 0.08) {
          const a = ((b.id || 1) * 2.399963) % 6.283185;
          hx = Math.cos(a); hz = Math.sin(a);
        } else {
          hx /= hlen; hz /= hlen;
        }
        const mag = Math.max(0.24, Math.abs(errY)) * (errY >= 0 ? 1 : -1);
        out.alignX = hz * mag;
        out.alignZ = -hx * mag;
      }
    }
    return out;
  }

  const sh = b.shapes[0];
  const shOff = b.shapeOffsets && b.shapeOffsets[0];
  const shQ = b.shapeOrientations && b.shapeOrientations[0];
  if (shQ && (shQ.x || shQ.y || shQ.z)) {
    _qMul(bq.x, bq.y, bq.z, bq.w, shQ.x, shQ.y, shQ.z, shQ.w, _sgW);
  } else {
    _sgW.x = bq.x; _sgW.y = bq.y; _sgW.z = bq.z; _sgW.w = bq.w;
  }
  if (shOff && (shOff.x || shOff.y || shOff.z)) {
    _qRotVec(bq.x, bq.y, bq.z, bq.w, shOff.x, shOff.y, shOff.z, _sgOff);
  } else {
    _sgOff.x = 0; _sgOff.y = 0; _sgOff.z = 0;
  }

  // 1) Box collider (props, building blocks, rocks, bushes, lamps, huts, weapons)
  if (sh.halfExtents) {
    const hx = sh.halfExtents.x, hy = sh.halfExtents.y, hz = sh.halfExtents.z;
    _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, hx, 0, 0, _sgAx);
    _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, hy, 0, _sgAy);
    _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, 0, hz, _sgAz);

    out.extY = Math.max(0.01, Math.abs(_sgAx.y) + Math.abs(_sgAy.y) + Math.abs(_sgAz.y) - _sgOff.y);
    let rx = _sgOff.x, rz = _sgOff.z;
    const eps = 0.032;
    if (Math.abs(_sgAx.y) > eps) { const s = _sgAx.y > 0 ? -1 : 1; rx += s * _sgAx.x; rz += s * _sgAx.z; }
    if (Math.abs(_sgAy.y) > eps) { const s = _sgAy.y > 0 ? -1 : 1; rx += s * _sgAy.x; rz += s * _sgAy.z; }
    if (Math.abs(_sgAz.y) > eps) { const s = _sgAz.y > 0 ? -1 : 1; rx += s * _sgAz.x; rz += s * _sgAz.z; }
    out.rx = rx; out.rz = rz;

    const ux = hx > 1e-4 ? Math.abs(_sgAx.y) / hx : 0;
    const uy = hy > 1e-4 ? Math.abs(_sgAy.y) / hy : 0;
    const uz = hz > 1e-4 ? Math.abs(_sgAz.y) / hz : 0;
    const brX = hx > 1e-4 ? Math.min(hy, hz) / hx : 1;
    const brY = hy > 1e-4 ? Math.min(hx, hz) / hy : 1;
    const brZ = hz > 1e-4 ? Math.min(hx, hy) / hz : 1;

    // Score only stable resting faces (baseRatio >= 0.25). Every box has at least
    // one axis with baseRatio >= 1.0 (its shortest dimension), so thin wall panels,
    // planks, slabs, and lamp posts always tip flat onto a wide face instead of
    // balancing upright on a narrow edge or end.
    const scX = brX >= 0.25 ? (ux + 0.001) : -1;
    const scY = brY >= 0.25 ? (uy + 0.001) : -1;
    const scZ = brZ >= 0.25 ? (uz + 0.001) : -1;

    let ax = _sgAx, len = hx, dot = ux;
    if (scY >= scX && scY >= scZ) { ax = _sgAy; len = hy; dot = uy; }
    else if (scZ >= scX && scZ >= scY) { ax = _sgAz; len = hz; dot = uz; }

    out.isFlat = dot > 0.985;

    if (!out.isFlat && len > 1e-4) {
      const sgn = ax.y >= 0 ? 1 : -1;
      const curX = (ax.x / len) * sgn;
      const curZ = (ax.z / len) * sgn;
      // curU x +Y = (-curZ, 0, +curX) rotates the chosen wide face normal straight to +Y
      out.alignX = -curZ;
      out.alignZ = curX;
      // Break symmetric deadlocks if nearly zero
      if (out.alignX * out.alignX + out.alignZ * out.alignZ < 1e-4) {
        const a = ((b.id || 1) * 1.6180339) % 6.283185;
        out.alignX = Math.cos(a) * 0.45;
        out.alignZ = Math.sin(a) * 0.45;
      }
    }
    return out;
  }

  // 2) Cylinder / ConvexPolyhedron collider (barrels, pillars, branches, ice, single cylinders)
  if (sh.vertices && sh.vertices.length) {
    if (sh._cylHH === undefined) {
      let maxZ = 0, rTop = 0, rBot = 0;
      for (let i = 0; i < sh.vertices.length; i++) {
        const v = sh.vertices[i];
        const az = Math.abs(v.z);
        if (az > maxZ) maxZ = az;
        const r = Math.hypot(v.x, v.y);
        if (v.z >= 0) { if (r > rTop) rTop = r; }
        else { if (r > rBot) rBot = r; }
      }
      sh._cylHH = maxZ || 0.5;
      sh._cylRTop = rTop;
      sh._cylRBot = rBot;
    }
    let minY = Infinity;
    for (let i = 0; i < sh.vertices.length; i++) {
      const v = sh.vertices[i];
      _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, v.x, v.y, v.z, _sgV);
      const wy = _sgV.y + _sgOff.y;
      if (wy < minY) minY = wy;
    }
    let sx = 0, sz = 0, cnt = 0;
    const tol = minY + 0.045;
    for (let i = 0; i < sh.vertices.length; i++) {
      const v = sh.vertices[i];
      _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, v.x, v.y, v.z, _sgV);
      if (_sgV.y + _sgOff.y <= tol) {
        sx += _sgV.x + _sgOff.x;
        sz += _sgV.z + _sgOff.z;
        cnt++;
      }
    }
    out.extY = Math.max(0.02, -minY);
    if (cnt > 0) { out.rx = sx / cnt; out.rz = sz / cnt; }

    // Cannon cylinders align along local +Z (rotated by Z_TO_Y to world +Y when upright)
    _qRotVec(_sgW.x, _sgW.y, _sgW.z, _sgW.w, 0, 0, 1, _sgAz);
    const hh = sh._cylHH;
    const rBot = sh._cylRBot, rTop = sh._cylRTop;
    const baseRatioBot = rBot / hh;
    const baseRatioTop = rTop / hh;
    // Upright standing is only stable when base radius is wide enough AND cylinder is mostly upright
    const canStandBot = baseRatioBot >= 0.34 && _sgAz.y > 0.72;
    const canStandTop = baseRatioTop >= 0.34 && _sgAz.y < -0.72;

    if (canStandBot || canStandTop) {
      const dot = Math.abs(_sgAz.y);
      out.isFlat = dot > 0.990;
      if (!out.isFlat) {
        const sgn = _sgAz.y >= 0 ? 1 : -1;
        out.alignX = -_sgAz.z * sgn;
        out.alignZ = _sgAz.x * sgn;
      }
    } else {
      // Natural side-resting slope for tapered cylinders (trees, branches, ice cones)
      const targetSin = Math.max(-0.35, Math.min(0.35, (rTop - rBot) / (2 * hh)));
      const errY = _sgAz.y - targetSin;
      out.isFlat = Math.abs(errY) < 0.085;
      if (!out.isFlat) {
        let hx = _sgAz.x, hz = _sgAz.z;
        const hlen = Math.hypot(hx, hz);
        if (hlen < 0.08) {
          const a = ((b.id || 1) * 2.399963) % 6.283185;
          hx = Math.cos(a); hz = Math.sin(a);
        } else {
          hx /= hlen; hz /= hlen;
        }
        // Rotating around (hz, 0, -hx) with sign(errY) tips the cylinder cleanly onto its side
        const mag = Math.max(0.28, Math.abs(errY)) * (errY >= 0 ? 1 : -1);
        out.alignX = hz * mag;
        out.alignZ = -hx * mag;
      }
    }
    return out;
  }

  // 3) Sphere fallback
  if (typeof sh.radius === 'number') {
    out.extY = Math.max(0.02, sh.radius - _sgOff.y);
    out.rx = _sgOff.x; out.rz = _sgOff.z;
    out.isFlat = true;
    return out;
  }
  return out;
}

// Unified analytic terrain contact + friction + gravity tipping torque + low-speed settle ramp.
// Replaces per-module ground clamps so ALL dynamic bodies (props, trees, building blocks,
// lamps, huts, detached weapons) tip flat and come to a natural full rest.
function settleDynamicBodyOnGround(b, groundY, dt, opts) {
  const res = _sgRes;
  res.grounded = false; res.impact = 0; res.floor = groundY; res.slept = false; res.isFlat = true;
  if (!b || b.type !== CANNON.Body.DYNAMIC) return res;
  const sup = bodyGroundSupport(b, _sgSup);
  const floor = groundY + sup.extY;
  res.floor = floor;
  res.isFlat = sup.isFlat;

  const p = b.position;
  if (p.y > floor + 0.05) {
    b._groundRestT = 0;
    b._edgeWaitT = 0;
    return res;
  }

  res.grounded = true;
  const bounce = (opts && opts.bounce !== undefined) ? opts.bounce : PHYS_DEFAULTS.groundBounce;
  const minBounceVy = (opts && opts.minBounceVy !== undefined) ? opts.minBounceVy : PHYS_DEFAULTS.groundBounceMinVy;

  if (p.y < floor) {
    if (b.velocity.y < 0) {
      res.impact = -b.velocity.y;
      b.velocity.y = res.impact > minBounceVy ? res.impact * bounce : 0;
    }
    p.y = floor;
  } else if (b.velocity.y < 0 && b.velocity.y > -0.35) {
    b.velocity.y = 0;
  }

  // Frame-rate-independent ground friction on linear XZ AND ALL 3 angular axes (including Y-spin!)
  const dts = Math.min(dt || 1 / 60, 0.05);
  const linDrag = Math.exp(-6.5 * dts);
  const spinDragXZ = Math.exp(-5.2 * dts);
  const spinDragY = Math.exp(-8.0 * dts);
  b.velocity.x *= linDrag;
  b.velocity.z *= linDrag;
  b.angularVelocity.x *= spinDragXZ;
  b.angularVelocity.y *= spinDragY;
  b.angularVelocity.z *= spinDragXZ;

  // Newtonian tipping torque from ground normal acting at support lever arm: tau = r x N.
  // Only applied while tilted (!sup.isFlat) so flat wide slabs/lamps/trees never seesaw.
  let br = (b.shapes && b.shapes[0] && b.shapes[0].boundingSphereRadius) || sup.extY;
  if (b.shapes && b.shapes.length > 1) {
    for (let si = 1; si < b.shapes.length; si++) {
      const sh = b.shapes[si];
      const off = b.shapeOffsets && b.shapeOffsets[si];
      const d = (off ? Math.hypot(off.x, off.y, off.z) : 0) + (sh.boundingSphereRadius || sh.radius || 0);
      if (d > br) br = d;
    }
  }
  const iEff = Math.max(0.35, br * br * 0.45);
  if (!sup.isFlat && (Math.abs(sup.rx) > 0.02 || Math.abs(sup.rz) > 0.02)) {
    const ax = Math.max(-14, Math.min(14, (-sup.rz * 9.82) / iEff));
    const az = Math.max(-14, Math.min(14, (sup.rx * 9.82) / iEff));
    b.angularVelocity.x += ax * dts;
    b.angularVelocity.z += az * dts;
  }

  const spd2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
  const av2 = b.angularVelocity.x * b.angularVelocity.x
            + b.angularVelocity.y * b.angularVelocity.y
            + b.angularVelocity.z * b.angularVelocity.z;

  // Low-speed settle ramp:
  // - If tilted on an edge/corner, push smoothly onto a flat face and delay sleep
  //   (up to 1.6s safeguard so piles wedged against walls can still sleep cleanly).
  // - Once flat on a face, ramp down residual micro-drift/spin and enter full sleep.
  if (!sup.isFlat && !(opts && opts.noTip)) {
    b._groundRestT = 0;
    if (spd2 < 3.0 && av2 < 9.0) {
      b._edgeWaitT = (b._edgeWaitT || 0) + dts;
      const gain = (spd2 < 0.8 && av2 < 1.8) ? 14.0 : 7.5;
      b.angularVelocity.x += sup.alignX * gain * dts;
      b.angularVelocity.z += sup.alignZ * gain * dts;
      if (b._edgeWaitT < 1.6) b.timeLastSleepy = 0;
    }
  } else {
    b._edgeWaitT = 0;
    // Critically damped settle ramp once flat on the ground — kills residual wobble cleanly
    if (spd2 < 0.85 && av2 < 2.5) {
      const ramp = Math.exp(-10.0 * dts);
      b.velocity.x *= ramp; b.velocity.z *= ramp;
      b.angularVelocity.x *= ramp; b.angularVelocity.y *= ramp; b.angularVelocity.z *= ramp;
    }
    const lim2 = PHYS_DEFAULTS.sleepSpeedLimit * PHYS_DEFAULTS.sleepSpeedLimit;
    const far = !!(opts && opts.farSleep);
    if ((spd2 < lim2 && av2 < 0.08) || (far && spd2 < 0.45 && av2 < 0.35)) {
      b._groundRestT = (b._groundRestT || 0) + dts;
      if (b._groundRestT >= (far ? 0.15 : 0.32)) {
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        p.y = floor;
        if (b.allowSleep && !(opts && opts.noSleep)) {
          b.sleep();
          res.slept = true;
        }
      }
    } else {
      b._groundRestT = 0;
    }
  }
  return res;
}

// =========================================================================
// GRAVITY VALIDATION & SLEEP-STATE GUARD
// Prevents dynamic rigid bodies from floating mid-air when transitioning to
// or remaining in SLEEPING, and cleanly despawns bodies below map boundaries.
// =========================================================================
const GRAVITY_VAL_SUPPORT_GAP = 0.16;      // max vertical gap above terrain to count as grounded
const GRAVITY_VAL_PROBE_DEPTH = 0.28;      // downward raycast / AABB probe depth beneath body bottom
const GRAVITY_VAL_MAP_MIN_Y = -20.0;       // absolute lower world boundary for despawn
const GRAVITY_VAL_BELOW_TERRAIN = 8.0;     // depth below local terrain datum to trigger despawn
const GRAVITY_VAL_MAP_EXTENT = 1650.0;     // horizontal map boundary

let _gvRay = null;
let _gvRayRes = null;
let _gvSweepCursor = 0;
const _gvPtsX = new Float64Array(5);
const _gvPtsZ = new Float64Array(5);
const _gvDynCache = [];
const _gvToDespawn = [];
const _gvSleepingDyn = [];
let _gvDynCacheStamp = -1;
let _gvFrameStamp = 0;

function _gvEnsureRay() {
  if (!_gvRay && typeof CANNON !== 'undefined') {
    _gvRay = new CANNON.Ray(new CANNON.Vec3(0, 0, 0), new CANNON.Vec3(0, -1, 0));
    _gvRayRes = new CANNON.RaycastResult();
  }
  return _gvRay;
}

function _gvIsHeldByTK(b) {
  return (typeof tk !== 'undefined' && tk && tk.held && tk.held.body === b);
}

// Continuous downward raycast + bounding-box support check for a dynamic Cannon.js rigid body.
// Verifies transitive support down to terrain or a static surface so two airborne blocks flying
// together (e.g. at the apex of a throw arc where vy ~ 0) NEVER falsely support each other!
// Returns { supported, outOfBounds, kind, surfaceY, clearance, supportBody? }.
const _gvVisitChain = [];
let _gvLastStepNum = -1;
let _gvLastBodyCount = -1;
function validateBodyGravitySupport(b, _depth) {
  if (!b || !b.position) {
    return { supported: true, outOfBounds: false, kind: 'none', surfaceY: 0, clearance: 0 };
  }
  const depth = _depth || 0;
  if (depth === 0) {
    _gvVisitChain.length = 0;
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      const sn = PHYS_WORLD.stepnumber || 0;
      const bc = PHYS_WORLD.bodies ? PHYS_WORLD.bodies.length : 0;
      if (sn !== _gvLastStepNum || bc !== _gvLastBodyCount) {
        _gvLastStepNum = sn;
        _gvLastBodyCount = bc;
        _gvFrameStamp++;
      }
    }
  }

  const p = b.position;
  // Fast O(1) per-step cache hit (invalidated on every physics step, body add/remove, or teleport)
  if (b._gvSupStamp === _gvFrameStamp && b._gvSupRes &&
      Math.abs(p.x - b._gvSupX) < 0.01 &&
      Math.abs(p.y - b._gvSupY) < 0.01 &&
      Math.abs(p.z - b._gvSupZ) < 0.01) {
    return b._gvSupRes;
  }

  if (depth > 12 || _gvVisitChain.indexOf(b) >= 0) {
    return { supported: false, outOfBounds: false, kind: 'cycle', surfaceY: 0, clearance: 1, _cyclic: true };
  }
  _gvVisitChain.push(b);

  const _finish = (res, cacheable) => {
    _gvVisitChain.pop();
    if (cacheable && res && !res._cyclic) {
      b._gvSupStamp = _gvFrameStamp;
      b._gvSupRes = res;
      b._gvSupX = p.x;
      b._gvSupY = p.y;
      b._gvSupZ = p.z;
    }
    if (res && !res.supported && !res._cyclic) {
      b._gvLastAirStamp = _gvFrameStamp;
    }
    return res;
  };

  if (!isFinite(p.x + p.y + p.z)) {
    return _finish({ supported: false, outOfBounds: true, kind: 'nan', surfaceY: 0, clearance: -999 }, false);
  }

  // Keep world-space AABB accurate for rotated shapes & compound bodies
  if (b.aabbNeedsUpdate || !b.aabb || !isFinite(b.aabb.lowerBound.y)) {
    if (typeof b.computeAABB === 'function') b.computeAABB();
  }
  const lo = b.aabb ? b.aabb.lowerBound : null;
  const hi = b.aabb ? b.aabb.upperBound : null;
  const minX = lo ? lo.x : p.x - 0.3;
  const maxX = hi ? hi.x : p.x + 0.3;
  const minZ = lo ? lo.z : p.z - 0.3;
  const maxZ = hi ? hi.z : p.z + 0.3;
  const bodyBottomY = lo ? lo.y : p.y - 0.3;

  // 1. Sample terrain / sidewalk / road surface across center + 4 footprint corners
  const ix = Math.min(0.08, Math.max(0, (maxX - minX) * 0.15));
  const iz = Math.min(0.08, Math.max(0, (maxZ - minZ) * 0.15));
  const sx0 = minX + ix, sx1 = maxX - ix;
  const sz0 = minZ + iz, sz1 = maxZ - iz;

  let terrainY = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : 0;
  if (typeof surfaceHeightAt === 'function') {
    const t1 = surfaceHeightAt(sx0, sz0); if (t1 > terrainY) terrainY = t1;
    const t2 = surfaceHeightAt(sx1, sz0); if (t2 > terrainY) terrainY = t2;
    const t3 = surfaceHeightAt(sx0, sz1); if (t3 > terrainY) terrainY = t3;
    const t4 = surfaceHeightAt(sx1, sz1); if (t4 > terrainY) terrainY = t4;
  }

  // 2. Map boundary / void drop check -> despawn immediately
  if (p.y < GRAVITY_VAL_MAP_MIN_Y ||
      p.y < terrainY - GRAVITY_VAL_BELOW_TERRAIN ||
      Math.abs(p.x) > GRAVITY_VAL_MAP_EXTENT ||
      Math.abs(p.z) > GRAVITY_VAL_MAP_EXTENT) {
    return _finish({ supported: false, outOfBounds: true, kind: 'oob', surfaceY: terrainY, clearance: bodyBottomY - terrainY }, false);
  }

  // 3. Direct terrain / road / sidewalk contact
  const clearance = bodyBottomY - terrainY;
  if (clearance <= GRAVITY_VAL_SUPPORT_GAP) {
    return _finish({ supported: true, outOfBounds: false, kind: 'terrain', surfaceY: terrainY, clearance }, true);
  }

  // 4. Downward bounding-box check against static world AABBs
  const probeBotY = bodyBottomY - GRAVITY_VAL_PROBE_DEPTH;
  const probeTopY = bodyBottomY + 0.16;
  if (typeof STATIC_AABBS !== 'undefined' && STATIC_AABBS && STATIC_AABBS.length) {
    for (let i = 0; i < STATIC_AABBS.length; i++) {
      const a = STATIC_AABBS[i];
      if (!a) continue;
      if (a.maxX < sx0 || a.minX > sx1 || a.maxZ < sz0 || a.minZ > sz1) continue;
      const ovX = Math.min(a.maxX, sx1) - Math.max(a.minX, sx0);
      const ovZ = Math.min(a.maxZ, sz1) - Math.max(a.minZ, sz0);
      if (ovX > 0.08 && ovZ > 0.08 && a.maxY >= probeBotY && a.maxY <= bodyBottomY + 0.12 && a.minY < bodyBottomY - 0.05) {
        return _finish({ supported: true, outOfBounds: false, kind: 'static_aabb', surfaceY: a.maxY, clearance: bodyBottomY - a.maxY }, true);
      }
    }
  }

  // 5. Downward Cannon.js raycast + bounding-box support check against solid bodies underneath
  // Uses SparseBroadphase spatial-hash cells for static bodies + compact dynamic list (zero O(N^2) scan, zero allocs)
  let sawCycle = false;
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.bodies) {
    const ray = _gvEnsureRay();
    const res = _gvRayRes;
    const rayStartY = Math.max(p.y, bodyBottomY + 0.22);
    const bGroup = b.collisionFilterGroup;
    const bMask = b.collisionFilterMask;
    const DYNAMIC = CANNON.Body.DYNAMIC;
    const SLEEPING = CANNON.Body.SLEEPING;
    const STATIC = CANNON.Body.STATIC;

    // Local footprint points (safe across recursive depth calls)
    const p0x = p.x, p0z = p.z;

    let hitSupport = null;
    const testCandidate = (other) => {
      if (other === b || !other || other._despawnedOOB) return false;
      if (other.collisionResponse === false || other.collisionFilterMask === 0) return false;
      if ((bGroup & other.collisionFilterMask) === 0 || (other.collisionFilterGroup & bMask) === 0) return false;
      // Do not treat an actively rising/falling or confirmed-airborne dynamic body as stable ground support
      if (other.type === DYNAMIC) {
        if (_gvVisitChain.indexOf(other) >= 0) { sawCycle = true; return false; }
        if (other.sleepState !== SLEEPING && other.velocity && Math.abs(other.velocity.y) > 0.32) return false;
        if (other._gvSupStamp === _gvFrameStamp && other._gvSupRes && !other._gvSupRes.supported) return false;
      }

      if (other.aabbNeedsUpdate || !other.aabb || !isFinite(other.aabb.upperBound.y)) {
        if (typeof other.computeAABB === 'function') other.computeAABB();
      }
      const olo = other.aabb.lowerBound, ohi = other.aabb.upperBound;
      if (ohi.x < sx0 || olo.x > sx1 || ohi.z < sz0 || olo.z > sz1) return false;
      if (ohi.y < probeBotY || olo.y > probeTopY) return false;

      let candidateHit = null;
      // Exact downward Cannon.js raycast across center + 4 inset corners of the body footprint
      // Require upward-facing contact normal (hitNormalWorld.y > 0.35) so grazing an adjacent
      // vertical wall or column NEVER falsely satisfies vertical floor support!
      if (ray && res && typeof ray.intersectBody === 'function') {
        for (let pi = 0; pi < 5; pi++) {
          const rx = pi === 0 ? p0x : (pi === 1 || pi === 3 ? sx0 : sx1);
          const rz = pi === 0 ? p0z : (pi === 1 || pi === 2 ? sz0 : sz1);
          ray.from.set(rx, rayStartY, rz);
          ray.to.set(rx, probeBotY, rz);
          res.reset();
          ray.intersectBody(other, res);
          if (res.hasHit && (!res.hitNormalWorld || res.hitNormalWorld.y > 0.35)) {
            const hitY = res.hitPointWorld.y;
            if (hitY >= probeBotY && hitY <= probeTopY) {
              candidateHit = { supported: true, outOfBounds: false, kind: 'raycast_body', supportBody: other, surfaceY: hitY, clearance: bodyBottomY - hitY };
              break;
            }
          }
        }
      }

      // Bounding-box top-surface support fallback: require meaningful horizontal overlap AND
      // top face strictly beneath the body bottom so adjacent side walls never freeze a falling piece
      if (!candidateHit) {
        const ovX = Math.min(ohi.x, sx1) - Math.max(olo.x, sx0);
        const ovZ = Math.min(ohi.z, sz1) - Math.max(olo.z, sz0);
        if (ovX > 0.08 && ovZ > 0.08 && ohi.y >= probeBotY && ohi.y <= bodyBottomY + 0.12 && olo.y < bodyBottomY - 0.05) {
          candidateHit = { supported: true, outOfBounds: false, kind: 'bbox_body', supportBody: other, surfaceY: ohi.y, clearance: bodyBottomY - ohi.y };
        }
      }
      if (!candidateHit) return false;

      // If supported by another AWAKE dynamic body, verify that the support itself reaches
      // ground/static/sleeping support so airborne thrown blocks at an arc's apex NEVER freeze together!
      if (other.type === DYNAMIC && other.sleepState !== SLEEPING) {
        const sub = validateBodyGravitySupport(other, depth + 1);
        if (!sub || !sub.supported || sub.outOfBounds) {
          if (sub && sub._cyclic) sawCycle = true;
          return false;
        }
      }
      hitSupport = candidateHit;
      return true;
    };

    const bp = PHYS_WORLD.broadphase;
    if (bp && typeof bp.queryStaticsInAABB === 'function') {
      // 5a. O(1)-cell spatial-hash query for nearby static supports
      bp.queryStaticsInAABB(sx0, sx1, sz0, sz1, testCandidate);
      if (hitSupport) return _finish(hitSupport, true);

      // 5b. Check only dynamic / kinematic non-static bodies (compact list)
      if (_gvDynCacheStamp !== _gvFrameStamp) {
        _gvDynCache.length = 0;
        const all = PHYS_WORLD.bodies;
        for (let i = 0; i < all.length; i++) {
          if (all[i] && all[i].type !== STATIC) _gvDynCache.push(all[i]);
        }
        _gvDynCacheStamp = _gvFrameStamp;
      }
      for (let i = 0; i < _gvDynCache.length; i++) {
        if (testCandidate(_gvDynCache[i])) return _finish(hitSupport, true);
      }
    } else {
      const bodies = PHYS_WORLD.bodies;
      for (let i = 0; i < bodies.length; i++) {
        if (testCandidate(bodies[i])) return _finish(hitSupport, true);
      }
    }
  }

  return _finish({ supported: false, outOfBounds: false, kind: 'air', surfaceY: terrainY, clearance, _cyclic: sawCycle && depth > 0 }, !sawCycle);
}

// Clean domain-aware despawner for any rigid body that falls below the map boundary
function despawnOutOfBoundsBody(b) {
  if (!b || b._despawnedOOB) return false;
  b._despawnedOOB = true;

  // Release from TK if somehow held
  if (_gvIsHeldByTK(b)) {
    tk.held = null;
  }

  // 1. Modular structural assembly component / fractured concrete debris / exposed rebar
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
      typeof STRUCTURAL_ASSEMBLIES.despawnBody === 'function' &&
      STRUCTURAL_ASSEMBLIES.despawnBody(b)) {
    return true;
  }

  // 2. Activated world-dressing micro-prop
  if (b.__microDyn && typeof _mpRemoveDynamic === 'function') {
    _mpRemoveDynamic(b.__microDyn);
    return true;
  }

  // 3. Standard interactive props (barrels, crates, boulders, etc.)
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies) && typeof removeProp === 'function') {
    for (let i = 0; i < propBodies.length; i++) {
      if (propBodies[i] && propBodies[i].body === b) {
        removeProp(propBodies[i]);
        return true;
      }
    }
  }

  // 4. Generic fallback: detach mesh if referenced and remove body from PHYS_WORLD
  const ud = b.userData;
  if (ud) {
    if (ud.mesh && ud.mesh.parent) ud.mesh.parent.remove(ud.mesh);
    if (ud.rec) ud.rec.dead = true;
  }
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
    try { PHYS_WORLD.removeBody(b); } catch (_) {}
  }
  return true;
}

// Maintain active gravity on a suspended dynamic body so it never freezes or floats in mid-air
// (preserves smooth upward parabolic arcs while preventing apex stalls or midair sleeping).
function _keepSuspendedBodyFalling(b) {
  if (b.type === CANNON.Body.DYNAMIC && b.mass > 0 && (b.invMass === 0 || b.invMassSolve === 0)) {
    if (typeof b.updateMassProperties === 'function') b.updateMassProperties();
  }
  b.sleepState = CANNON.Body.AWAKE;
  b.timeLastSleepy = 0;
  b._groundRestT = 0;
  b._gvLastAirStamp = _gvFrameStamp;
  if (b.userData && b.userData.structComp) b.userData.structComp.settleTime = 0;
  if (b.userData && b.userData.structDebris) b.userData.structDebris.settleTime = 0;
  if (b.userData && b.userData.structRebar) b.userData.structRebar.settleTime = 0;
  // Only give a gentle downward nudge if stalled near zero velocity (not rising on an active arc)
  if (b.velocity && b.velocity.y <= 0.05 && b.velocity.y > -0.15) {
    b.velocity.y = -0.35;
  }
}

// Wake all sleeping/sleepy dynamic bodies touching or stacked above a removed/grabbed block
function wakeNearbyDynamicBodies(x, y, z, radius, excludeBody, halfExtents) {
  if (typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD || !PHYS_WORLD.bodies) return 0;
  if (!isFinite(x + y + z)) return 0;
  const useBox = !!(halfExtents && isFinite((halfExtents.x || 0) + (halfExtents.y || 0) + (halfExtents.z || 0)));
  const r = Math.max(1.2, radius || 3.5);
  const r2 = r * r;
  const hx = useBox ? Math.max(0.5, halfExtents.x) + 0.55 : r;
  const hy = useBox ? Math.max(0.5, halfExtents.y) + 0.45 : r;
  const hz = useBox ? Math.max(0.5, halfExtents.z) + 0.55 : r;
  const DYNAMIC = CANNON.Body.DYNAMIC;
  const AWAKE = CANNON.Body.AWAKE;
  let woke = 0;
  const bodies = PHYS_WORLD.bodies;
  for (let i = 0; i < bodies.length; i++) {
    const o = bodies[i];
    if (!o || o === excludeBody || o.type !== DYNAMIC || o.mass <= 0 || o._despawnedOOB) continue;
    const op = o.position;
    const dx = op.x - x, dz = op.z - z;
    const dy = op.y - y;
    if (useBox) {
      let oRx = 0.8, oRz = 0.8;
      if (o.aabb && isFinite(o.aabb.upperBound.x - o.aabb.lowerBound.x)) {
        oRx = Math.min(3.0, (o.aabb.upperBound.x - o.aabb.lowerBound.x) * 0.5);
        oRz = Math.min(3.0, (o.aabb.upperBound.z - o.aabb.lowerBound.z) * 0.5);
      }
      if (Math.abs(dx) > hx + oRx || Math.abs(dz) > hz + oRz) continue;
      // Only wake touching side/upper stacked bodies (not grounded pieces far below)
      if (dy < -hy || dy > hy + 5.5) continue;
    } else {
      if (dx * dx + dz * dz > r2) continue;
      if (dy < -r || dy > r + 4.0) continue;
    }
    if (o.sleepState !== AWAKE) {
      if (typeof o.wakeUp === 'function') o.wakeUp();
      else o.sleepState = AWAKE;
      woke++;
    }
    o.timeLastSleepy = 0;
    o._groundRestT = 0;
    o._gvSupStamp = -1;
    if (o.userData && o.userData.structComp) o.userData.structComp.settleTime = 0;
    if (o.userData && o.userData.structDebris) o.userData.structDebris.settleTime = 0;
    if (o.__buildingBlock) o.__buildingBlock.settleT = 0;
  }
  return woke;
}

// Patch Cannon.js Body.prototype.sleep & sleepTick so transitioning to rest ALWAYS
// executes downward terrain / raycast / bounding-box gravity validation first.
function installGravitySleepValidation() {
  if (typeof CANNON === 'undefined' || !CANNON.Body || !CANNON.Body.prototype) return;
  const proto = CANNON.Body.prototype;

  if (!proto.__gravityValidatedSleep) {
    const origSleep = proto.sleep;
    proto.__origSleep = origSleep;
    proto.__gravityValidatedSleep = true;
    proto.sleep = function () {
      if (this.type === CANNON.Body.DYNAMIC && this.mass > 0 && !this._skipGravityValidation &&
          !_gvIsHeldByTK(this) && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        if (this.velocity && Math.abs(this.velocity.y) > 0.35) {
          _keepSuspendedBodyFalling(this);
          return false;
        }
        const res = validateBodyGravitySupport(this);
        if (res.outOfBounds) {
          despawnOutOfBoundsBody(this);
          return false;
        }
        if (!res.supported) {
          _keepSuspendedBodyFalling(this);
          return false;
        }
      }
      origSleep.call(this);
      return true;
    };
  }

  if (!proto.__gravityValidatedTick) {
    const origSleepTick = proto.sleepTick;
    proto.__origSleepTick = origSleepTick;
    proto.__gravityValidatedTick = true;
    proto.sleepTick = function (time) {
      if (this.allowSleep && this.type === CANNON.Body.DYNAMIC && this.mass > 0 &&
          !this._skipGravityValidation && !_gvIsHeldByTK(this) &&
          typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        const speedSq = this.velocity.norm2() + this.angularVelocity.norm2();
        const limSq = this.sleepSpeedLimit * this.sleepSpeedLimit;
        // Whenever a dynamic body is slow enough to become SLEEPY or transition to SLEEPING,
        // execute downward support validation before permitting any rest state transition!
        if (this.sleepState === CANNON.Body.SLEEPY || speedSq < limSq) {
          const res = validateBodyGravitySupport(this);
          if (res.outOfBounds) {
            despawnOutOfBoundsBody(this);
            return;
          }
          if (!res.supported) {
            _keepSuspendedBodyFalling(this);
            this.timeLastSleepy = time;
            return;
          }
        }
      }
      origSleepTick.call(this, time);
    };
  }
}

// Install immediately on script load so both live game and headless verifiers inherit the patch
installGravitySleepValidation();

// Post-step global stabilizer + continuous downward gravity validation for ALL dynamic bodies
// (covers terrain, sidewalks, building roofs, stacked rubble, and wakes any sleeper whose support disappears).
function stepPhysicsStability(dt) {
  if (!PHYS_WORLD || !PHYS_WORLD.bodies) return;
  _gvFrameStamp++;
  const dts = Math.min(dt || 1 / 60, 0.05);
  const bodies = PHYS_WORLD.bodies;
  const ramp = Math.exp(-3.5 * dts);
  const DYNAMIC = CANNON.Body.DYNAMIC;
  const SLEEPING = CANNON.Body.SLEEPING;
  const toDespawn = _gvToDespawn;
  toDespawn.length = 0;

  // Collect dynamic bodies & run fast map-boundary check on 100% of them every frame
  const sleepingDyn = _gvSleepingDyn;
  sleepingDyn.length = 0;
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b || b.type !== DYNAMIC || b.mass <= 0 || b._despawnedOOB) continue;
    if (_gvIsHeldByTK(b)) continue;
    if (b.invMass === 0 || b.invMassSolve === 0) {
      if (typeof b.updateMassProperties === 'function') b.updateMassProperties();
    }

    // Immediate map-boundary guard every frame
    const p = b.position;
    if (!isFinite(p.x + p.y + p.z) ||
        p.y < GRAVITY_VAL_MAP_MIN_Y ||
        Math.abs(p.x) > GRAVITY_VAL_MAP_EXTENT ||
        Math.abs(p.z) > GRAVITY_VAL_MAP_EXTENT) {
      toDespawn.push(b);
      continue;
    }

    if (b._skipGravityValidation) continue;

    if (b.sleepState === SLEEPING) {
      sleepingDyn.push(b);
      continue;
    }

    if (b._customPhysics) continue;
    const v = b.velocity, av = b.angularVelocity;
    const spd2 = v.x * v.x + v.y * v.y + v.z * v.z;
    const av2 = av.x * av.x + av.y * av.y + av.z * av.z;
    if (spd2 > 0.85 || av2 > 2.2) continue;

    // Validate downward support before allowing low-speed settle damping or sleep
    const gv = validateBodyGravitySupport(b);
    if (gv.outOfBounds) {
      toDespawn.push(b);
      continue;
    }
    if (!gv.supported) {
      _keepSuspendedBodyFalling(b);
      continue;
    }

    const sup = bodyGroundSupport(b, _sgSup);
    if (!sup.isFlat) {
      b._edgeWaitT = (b._edgeWaitT || 0) + dts;
      if (b._edgeWaitT < 1.6) {
        b.timeLastSleepy = 0;
        if (Math.abs(v.y) < 0.35) {
          av.x += sup.alignX * 6.0 * dts;
          av.z += sup.alignZ * 6.0 * dts;
        }
      }
    } else if (gv.supported && Math.abs(v.y) < 0.18) {
      // Smooth low-speed settle ramp only when flat on a verified support surface (zero free-flight drag)
      v.x *= ramp; v.z *= ramp;
      av.x *= ramp; av.y *= ramp; av.z *= ramp;
    }
  }

  // Continuous downward validation on SLEEPING bodies (budgeted at up to 96/frame so
  // even a massive collapse checks every sleeping body at 30-60 Hz with <0.2ms overhead)
  const sleepN = sleepingDyn.length;
  if (sleepN > 0) {
    const budget = Math.min(sleepN, 96);
    if (_gvSweepCursor >= sleepN) _gvSweepCursor = 0;
    for (let k = 0; k < budget; k++) {
      const b = sleepingDyn[_gvSweepCursor];
      _gvSweepCursor = (_gvSweepCursor + 1) % sleepN;
      const gv = validateBodyGravitySupport(b);
      if (gv.outOfBounds) {
        toDespawn.push(b);
      } else if (!gv.supported) {
        // Support beneath this sleeping body was destroyed or moved -> wake & restore active gravity,
        // and immediately wake any dynamic blocks stacked above it!
        b.wakeUp();
        _keepSuspendedBodyFalling(b);
        wakeNearbyDynamicBodies(b.position.x, b.position.y, b.position.z, 3.8, b);
      }
    }
  }

  for (let i = 0; i < toDespawn.length; i++) {
    despawnOutOfBoundsBody(toDespawn[i]);
  }
}

function initWorld() {
  const p0 = gfxPreset();
  const _qs = location.search;
  const _wantPostFX = _qs.includes('postfx=1') || _qs.includes('ssao=1') || _qs.includes('ssao=only') || !!p0.postfx;
  renderer = new THREE.WebGLRenderer({ antialias: !_wantPostFX, powerPreference: 'high-performance' });
  try {
    const gl = renderer.getContext();
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const rstr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
    isSoftwareGl = /SwiftShader|llvmpipe|Software|Basic Render/i.test(rstr);
  } catch (_) {}
  const dprParam = /[?&]dpr=([0-9.]+)/.exec(_qs);
  const dprCap = dprParam ? parseFloat(dprParam[1]) : (isSoftwareGl ? 1 : p0.dprCap);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  const _noShadow = _qs.includes('noshadow') || !p0.shadows;
  const _sm = /[?&]shadow=(\d+)/.exec(_qs);
  const _shadowSize = _sm ? +_sm[1] : (isSoftwareGl ? Math.min(1024, p0.shadowSize) : p0.shadowSize);
  renderer.shadowMap.enabled = !_noShadow;
  renderer.shadowMap.type = (_gfxTier === 'high') ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  document.getElementById('app').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9db8d4);
  scene.fog = new THREE.FogExp2(0x9db8d4, 0.00105);

  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.35, 4200);
  camera.rotation.order = 'YXZ';

  // ---------- lights ----------
  hemiLight = new THREE.HemisphereLight(0xbdd3e8, 0x54663c, 0.55);
  scene.add(hemiLight);
  sunLight = new THREE.DirectionalLight(0xfff1d6, 1.4);
  sunLight.castShadow = !_noShadow;
  sunLight.shadow.mapSize.set(_shadowSize, _shadowSize);
  const sr = p0.shadowRange;
  sunLight.shadow.camera.left = -sr; sunLight.shadow.camera.right = sr;
  sunLight.shadow.camera.top = sr;   sunLight.shadow.camera.bottom = -sr;
  sunLight.shadow.camera.near = 25;  sunLight.shadow.camera.far = 290;
  sunLight.shadow.bias = -0.00025;
  sunLight.shadow.normalBias = 0.045;
  sunTarget = new THREE.Object3D();
  scene.add(sunTarget);
  sunLight.target = sunTarget;
  scene.add(sunLight);

  // ---------- physics world ----------
  
  PHYS_WORLD = new CANNON.World();
  // ArrayCollisionMatrix is O(N^2) memory/reset (~5.4M entries at 3.3k
  // bodies, reset every substep). ObjectCollisionMatrix stores only real
  // contacts — drop-in replacement for collisionMatrixTick.
  PHYS_WORLD.collisionMatrix = new CANNON.ObjectCollisionMatrix();
  PHYS_WORLD.collisionMatrixPrevious = new CANNON.ObjectCollisionMatrix();
  PHYS_WORLD.gravity.set(0, -GRAVITY, 0);
  // Sparse spatial-hash broadphase: caches static/compound bodies in a 16 m
  // cell hash and only tests awake dynamic bodies against nearby cells,
  // avoiding GridBroadphase's 346k-bin full-world clear/scan every substep.
  function SparseBroadphase(cellSize) {
    CANNON.Broadphase.call(this);
    this.cellSize = cellSize || 16;
    this._staticMap = new Map();
    this._staticTracked = new Set();
    this._awakeDyn = [];
    this._activeOther = [];
    this._stamp = 0;
  }
  SparseBroadphase.prototype = Object.create(CANNON.Broadphase.prototype);
  SparseBroadphase.prototype.constructor = SparseBroadphase;
  SparseBroadphase.prototype._removeStatic = function (b) {
    const keys = b.__sbpKeys;
    if (keys) {
      for (let i = 0; i < keys.length; i++) {
        const arr = this._staticMap.get(keys[i]);
        if (!arr) continue;
        const idx = arr.indexOf(b);
        if (idx >= 0) {
          arr[idx] = arr[arr.length - 1];
          arr.pop();
          if (!arr.length) this._staticMap.delete(keys[i]);
        }
      }
      b.__sbpKeys = null;
    }
    this._staticTracked.delete(b);
  };
  SparseBroadphase.prototype._insertStatic = function (b) {
    if (b.__sbpKeys) this._removeStatic(b);
    if (b.aabbNeedsUpdate) b.computeAABB();
    const cs = this.cellSize;
    const lo = b.aabb.lowerBound, hi = b.aabb.upperBound;
    if (!isFinite(lo.x + lo.z + hi.x + hi.z)) return;
    const x0 = Math.floor(lo.x / cs), x1 = Math.floor(hi.x / cs);
    const z0 = Math.floor(lo.z / cs), z1 = Math.floor(hi.z / cs);
    const keys = [];
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = (cx + 4096) * 8192 + (cz + 4096);
        let arr = this._staticMap.get(k);
        if (!arr) { arr = []; this._staticMap.set(k, arr); }
        arr.push(b);
        keys.push(k);
      }
    }
    b.__sbpKeys = keys;
    this._staticTracked.add(b);
  };
  SparseBroadphase.prototype.queryStaticsInAABB = function (minX, maxX, minZ, maxZ, visitor) {
    const cs = this.cellSize;
    const staticMap = this._staticMap;
    const x0 = Math.floor(minX / cs), x1 = Math.floor(maxX / cs);
    const z0 = Math.floor(minZ / cs), z1 = Math.floor(maxZ / cs);
    this._stamp++;
    if (this._stamp > 1e9) this._stamp = 1;
    const st = this._stamp;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const arr = staticMap.get((cx + 4096) * 8192 + (cz + 4096));
        if (!arr) continue;
        for (let j = 0; j < arr.length; j++) {
          const bj = arr[j];
          if (bj.type !== CANNON.Body.STATIC) continue;
          if (bj.__sbpStamp === st) continue;
          bj.__sbpStamp = st;
          if (visitor(bj)) return true;
        }
      }
    }
    return false;
  };
  SparseBroadphase.prototype.collisionPairs = function (world, pairs1, pairs2) {
    const bodies = world.bodies;
    const N = bodies.length;
    const STATIC = CANNON.Body.STATIC;
    const DYNAMIC = CANNON.Body.DYNAMIC;
    const SLEEPING = CANNON.Body.SLEEPING;

    // Collect active (awake dynamic) & other non-static bodies incrementally —
    // never rebuild the entire static city map when a single body spawns/despawns!
    const awakeDyn = this._awakeDyn;
    const activeOther = this._activeOther;
    awakeDyn.length = 0;
    activeOther.length = 0;
    for (let i = 0; i < N; i++) {
      const b = bodies[i];
      if (b.type === STATIC) {
        if (b.aabbNeedsUpdate || !this._staticTracked.has(b)) this._insertStatic(b);
      } else {
        if (this._staticTracked.has(b)) this._removeStatic(b);
        if (b.type === DYNAMIC && b.sleepState !== SLEEPING) {
          if (b.aabbNeedsUpdate) b.computeAABB();
          awakeDyn.push(b);
        } else {
          activeOther.push(b);
        }
      }
    }
    if (!awakeDyn.length) return;

    const cs = this.cellSize;
    const staticMap = this._staticMap;
    // 1. Awake dynamic vs nearby static bodies (via cached sparse cell hash)
    for (let i = 0; i < awakeDyn.length; i++) {
      const bi = awakeDyn[i];
      const lo = bi.aabb.lowerBound, hi = bi.aabb.upperBound;
      if (!isFinite(lo.x + lo.y + lo.z + hi.x + hi.y + hi.z)) continue;
      const x0 = Math.floor(lo.x / cs), x1 = Math.floor(hi.x / cs);
      const z0 = Math.floor(lo.z / cs), z1 = Math.floor(hi.z / cs);
      if (x1 - x0 > 64 || z1 - z0 > 64) continue;
      this._stamp++;
      if (this._stamp > 1e9) this._stamp = 1;
      const st = this._stamp;
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const arr = staticMap.get((cx + 4096) * 8192 + (cz + 4096));
          if (!arr) continue;
          for (let j = arr.length - 1; j >= 0; j--) {
            const bj = arr[j];
            if (bj.world !== world || bj.type !== STATIC) {
              this._removeStatic(bj);
              continue;
            }
            if (bj.__sbpStamp === st) continue;
            bj.__sbpStamp = st;
            if (!this.needBroadphaseCollision(bi, bj)) continue;
            if (bi.aabb.overlaps(bj.aabb)) { pairs1.push(bi); pairs2.push(bj); }
          }
        }
      }
    }
    // 2. Awake dynamic vs awake dynamic (typically 1-20 bodies)
    for (let i = 0; i < awakeDyn.length; i++) {
      const bi = awakeDyn[i];
      for (let j = i + 1; j < awakeDyn.length; j++) {
        const bj = awakeDyn[j];
        if (!this.needBroadphaseCollision(bi, bj)) continue;
        if (bi.aabb.overlaps(bj.aabb)) { pairs1.push(bi); pairs2.push(bj); }
      }
    }
    // 3. Awake dynamic vs sleeping dynamic / kinematic
    for (let j = 0; j < activeOther.length; j++) {
      const bj = activeOther[j];
      if (bj.aabbNeedsUpdate) bj.computeAABB();
      for (let i = 0; i < awakeDyn.length; i++) {
        const bi = awakeDyn[i];
        if (!this.needBroadphaseCollision(bi, bj)) continue;
        if (bi.aabb.overlaps(bj.aabb)) { pairs1.push(bi); pairs2.push(bj); }
      }
    }
  };
  PHYS_WORLD.broadphase = new SparseBroadphase(16);
  // Keep body.shape populated, enforce dynamic body defaults, keep SparseBroadphase
  // incrementally synced, and defer any removeBody/addBody calls fired from Cannon
  // 'collide' callbacks until after PHYS_WORLD.step() finishes.
  const _worldAddBody = PHYS_WORLD.addBody.bind(PHYS_WORLD);
  const _worldRemoveBody = PHYS_WORLD.removeBody.bind(PHYS_WORLD);
  const _worldStep = PHYS_WORLD.step.bind(PHYS_WORLD);
  const _deferredRemoveBodies = new Set();
  const _deferredAddBodies = new Set();
  let _inPhysStep = false;
  PHYS_WORLD._inStep = false;

  const _syncRemoveFromBroadphase = (b) => {
    if (b && PHYS_WORLD.broadphase && typeof PHYS_WORLD.broadphase._removeStatic === 'function' && b.__sbpKeys) {
      PHYS_WORLD.broadphase._removeStatic(b);
    }
  };
  const _syncAddToBroadphase = (b) => {
    if (b && b.type === CANNON.Body.STATIC && PHYS_WORLD.broadphase && typeof PHYS_WORLD.broadphase._insertStatic === 'function') {
      PHYS_WORLD.broadphase._insertStatic(b);
    }
  };

  PHYS_WORLD.addBody = function (b) {
    if (!b) return;
    if (!b.shape && b.shapes && b.shapes.length) b.shape = b.shapes[0];
    if (b.type === CANNON.Body.DYNAMIC || b.mass > 0) applyDynamicBodyDefaults(b);
    if (_inPhysStep) {
      _deferredRemoveBodies.delete(b);
      if (b.world !== PHYS_WORLD) _deferredAddBodies.add(b);
      return;
    }
    const r = _worldAddBody(b);
    _syncAddToBroadphase(b);
    return r;
  };
  PHYS_WORLD.removeBody = function (b) {
    if (!b) return;
    if (_inPhysStep) {
      if (_deferredAddBodies.has(b)) { _deferredAddBodies.delete(b); return; }
      b.collisionResponse = false;
      b.collisionFilterMask = 0;
      _deferredRemoveBodies.add(b);
      return;
    }
    _syncRemoveFromBroadphase(b);
    return _worldRemoveBody(b);
  };
  PHYS_WORLD.step = function (dt, timeSinceLastCalled, maxSubSteps) {
    _gvFrameStamp++;
    _inPhysStep = true;
    PHYS_WORLD._inStep = true;
    try {
      return _worldStep(dt, timeSinceLastCalled, maxSubSteps);
    } finally {
      _inPhysStep = false;
      PHYS_WORLD._inStep = false;
      if (_deferredRemoveBodies.size) {
        _deferredRemoveBodies.forEach((b) => {
          _syncRemoveFromBroadphase(b);
          try { _worldRemoveBody(b); } catch (_) {}
        });
        _deferredRemoveBodies.clear();
      }
      if (_deferredAddBodies.size) {
        _deferredAddBodies.forEach((b) => {
          if (b.world !== PHYS_WORLD) {
            try { _worldAddBody(b); _syncAddToBroadphase(b); } catch (_) {}
          }
        });
        _deferredAddBodies.clear();
      }
      if (typeof flushPendingGravelImpulses === 'function') {
        flushPendingGravelImpulses();
      }
    }
  };
  PHYS_WORLD.allowSleep = true;
  if (typeof CANNON.GSSolver === 'function') {
    const gs = new CANNON.GSSolver();
    gs.iterations = 10;
    gs.tolerance = 0.004;
    const _gsKeepEqs = [];
    const _gsFricEqs = [];
    const _origGsSolve = gs.solve.bind(gs);
    gs.solve = function (dt, world) {
      const eqs = this.equations;
      // Cap equations to 2400 while ALWAYS prioritizing normal ContactEquation/constraint rows
      // over FrictionEquation rows so slabs never fall through floors during heavy collapses.
      if (eqs.length > 2400) {
        _gsKeepEqs.length = 0;
        _gsFricEqs.length = 0;
        const FricCtor = CANNON.FrictionEquation;
        for (let i = 0; i < eqs.length; i++) {
          const eq = eqs[i];
          if (FricCtor && eq instanceof FricCtor) _gsFricEqs.push(eq);
          else _gsKeepEqs.push(eq);
        }
        eqs.length = 0;
        const keepLim = Math.min(2400, _gsKeepEqs.length);
        for (let i = 0; i < keepLim; i++) eqs.push(_gsKeepEqs[i]);
        const fricLim = Math.min(2400 - eqs.length, _gsFricEqs.length);
        for (let i = 0; i < fricLim; i++) eqs.push(_gsFricEqs[i]);
        _gsKeepEqs.length = 0;
        _gsFricEqs.length = 0;
      }
      return _origGsSolve(dt, world);
    };
    PHYS_WORLD.solver = gs;
  }
  PHYS_WORLD.quatNormalizeFast = true;
  PHYS_WORLD.quatNormalizeSkip = 0;
  PHYS_WORLD.defaultContactMaterial.friction = PHYS_DEFAULTS.friction;
  PHYS_WORLD.defaultContactMaterial.restitution = PHYS_DEFAULTS.restitution;
  PHYS_WORLD.defaultContactMaterial.contactEquationStiffness = 5e6;
  PHYS_WORLD.defaultContactMaterial.contactEquationRelaxation = 5;
  PHYS_WORLD.defaultContactMaterial.frictionEquationStiffness = 5e6;
  PHYS_WORLD.defaultContactMaterial.frictionEquationRelaxation = 5;

  buildFarShell();
  if (!(typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE)) initMinimap();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

// ---------- water ----------
function buildWater() {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_SIZE * 1.4, WORLD_SIZE * 1.4),
    new THREE.MeshStandardMaterial({
      color: 0x1d5480, transparent: true, opacity: 0.78,
      roughness: 0.12, metalness: 0.35,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = WATER_Y;
  scene.add(m);
}

// ---------- far terrain shell (always drawn, hides chunk pop-in) ----------
function buildFarShell() {
  const seg = SHELL_SEGS;
  const g = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, seg, seg);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const heights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), wz = pos.getZ(i);
    const h = heightAt(wx, wz);
    const srMinZ = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG.carveMinZ) ? SOUTH_RIVER_CFG.carveMinZ : 684;
    const basinDrop = (wz > srMinZ && h < -0.15) ? 2.0 : 0;
    pos.setY(i, h - 0.4 - basinDrop); // sit cleanly under detailed chunks & carved river/lake
    heights[i] = h;
  }
  g.computeVertexNormals();
  const nrm = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), wz = pos.getZ(i);
    const ny = Math.max(0.05, nrm.getY(i));
    const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / ny;
    const c = terrainColor(wx, wz, heights[i], slope);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(g, farShellMat());
  mesh.name = 'BASE_TERRAIN_SHELL';
  mesh.userData.isBaseSurface = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  farShell = mesh;
}

// ---------- palette ----------
function _srgb2lin(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function terrainColor(x, z, h, slopeOverride, asLinear = true) {
  let slope;
  if (slopeOverride !== undefined) {
    slope = slopeOverride;
  } else {
    const e = 3;
    const gx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
    const gz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    slope = Math.sqrt(gx * gx + gz * gz);
  }
  const moist = fbm(x * 0.008 + 300, z * 0.008 - 140, 2); // 0..1
  const dmg = typeof terrainDamageAt === 'function' ? terrainDamageAt(x, z) : 0;

  let r, g, b;
  if (typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN) {
    const dist = Math.hypot(x, z);
    const rInner = (typeof URBAN_PLAN_BOUNDS !== 'undefined' && URBAN_PLAN_BOUNDS.plateauRadius) || 310;
    const urbanMix = 1 - ss(rInner - 35, rInner + 95, dist);
    const toneVar = 0.96 + 0.07 * moist + 0.03 * (hash2i(Math.floor(x / 18), Math.floor(z / 18)) - 0.5);
    // Urban datum substrate: weathered architectural aggregate / muted earth-slate
    const ur = 0.34 * toneVar, ug = 0.35 * toneVar, ub = 0.34 * toneVar;
    // Outer continuous landscape: muted olive-meadow transitioning to dry upland stone on ridges
    const hillRock = ss(16, 48, h) * 0.65 + ss(0.28, 0.72, slope) * 0.55;
    const mr = lerp(0.26, 0.35, moist) * toneVar;
    const mg = lerp(0.33, 0.40, moist) * toneVar;
    const mb = lerp(0.21, 0.26, moist) * toneVar;
    const rr = lerp(0.40, 0.49, moist), rg = lerp(0.40, 0.48, moist), rb = lerp(0.39, 0.47, moist);
    const rockF = Math.min(1, hillRock);
    const nr = lerp(mr, rr, rockF), ng = lerp(mg, rg, rockF), nb = lerp(mb, rb, rockF);
    r = lerp(nr, ur, urbanMix);
    g = lerp(ng, ug, urbanMix);
    b = lerp(nb, ub, urbanMix);
    // Natural muted olive/moss river-town ground south of the brutalist city (z <= 210 untouched)
    if (z > 210.0) {
      const tz = ss(210.0, 232.0, z);
      const tr = lerp(0.24, 0.30, moist) * toneVar;
      const tg = lerp(0.30, 0.36, moist) * toneVar;
      const tb = lerp(0.19, 0.23, moist) * toneVar;
      const grassW = tz * (0.72 + 0.28 * ss(232.0, 290.0, z));
      r = lerp(r, tr, grassW);
      g = lerp(g, tg, grassW);
      b = lerp(b, tb, grassW);
    }
    // Natural sloped earthen/rocky banks and submerged silt bed for south river & lake
    const srMinZ = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG.carveMinZ) ? SOUTH_RIVER_CFG.carveMinZ : 684;
    if (z > srMinZ && h < -0.04) {
      const wY = (typeof SOUTH_RIVER_CFG !== 'undefined') ? SOUTH_RIVER_CFG.waterY : -1.70;
      const bankT = ss(-0.04, -0.95, h);
      const wetT = ss(wY + 0.55, wY - 0.25, h);
      const bedT = ss(wY - 0.30, wY - 2.0, h);
      const earthR = 0.34 * toneVar, earthG = 0.31 * toneVar, earthB = 0.23 * toneVar;
      const wetR = 0.26 * toneVar, wetG = 0.24 * toneVar, wetB = 0.19 * toneVar;
      const siltR = 0.14 * toneVar, siltG = 0.16 * toneVar, siltB = 0.14 * toneVar;
      r = lerp(r, earthR, bankT * 0.85);
      g = lerp(g, earthG, bankT * 0.85);
      b = lerp(b, earthB, bankT * 0.85);
      r = lerp(r, wetR, wetT * 0.88);
      g = lerp(g, wetG, wetT * 0.88);
      b = lerp(b, wetB, wetT * 0.88);
      r = lerp(r, siltR, bedT * 0.90);
      g = lerp(g, siltG, bedT * 0.90);
      b = lerp(b, siltB, bedT * 0.90);
    }
  } else if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) {
    // Clean, unencumbered neutral matte ground surface with subtle tonal variation
    const v = 0.96 + 0.08 * moist + 0.04 * (hash2i(Math.floor(x / 16), Math.floor(z / 16)) - 0.5);
    r = 0.42 * v; g = 0.43 * v; b = 0.41 * v;
  } else if (h < WATER_Y + 0.9) {                // lakebed / shore sand
    r = 0.64; g = 0.58; b = 0.44;
  } else if (h > 105) {                          // snow caps
    r = 0.88; g = 0.91; b = 0.95;
  } else if (slope > 0.85 || h > 62) {           // rock / high scree
    const t = Math.min(1, (slope - 0.85) * 2 + (h - 62) / 40);
    r = lerp(0.36, 0.48, t); g = lerp(0.35, 0.47, t); b = lerp(0.34, 0.46, t);
  } else {                                       // grass, moisture-tinted
    const dry = moist;
    r = lerp(0.22, 0.36, dry); g = lerp(0.35, 0.48, dry); b = lerp(0.14, 0.22, dry);
    const v = 0.9 + 0.2 * hash2i(Math.floor(x / 8), Math.floor(z / 8));
    r *= v; g *= v; b *= v;
  }
  if (dmg > 0.001 && h > WATER_Y + 0.9 && h <= 105) {
    const dirtT = Math.min(1, dmg * 1.9);
    const stoneT = Math.max(0, (dmg - 0.55) / 0.45);
    r = lerp(r, 0.40, dirtT); g = lerp(g, 0.30, dirtT); b = lerp(b, 0.20, dirtT);
    r = lerp(r, 0.46, stoneT); g = lerp(g, 0.44, stoneT); b = lerp(b, 0.40, stoneT);
  }
  if (asLinear) {
    r = _srgb2lin(Math.min(1, Math.max(0, r)));
    g = _srgb2lin(Math.min(1, Math.max(0, g)));
    b = _srgb2lin(Math.min(1, Math.max(0, b)));
  }
  return { r, g, b };
}
function _worldMaxAniso() {
  if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
    return Math.min(4, renderer.capabilities.getMaxAnisotropy() || 4);
  }
  return 4;
}

let terrainDetailTex = null;
function terrainDetailTexture() {
  if (terrainDetailTex) return terrainDetailTex;
  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  const d = img.data;
  // Evaluate smooth 4-octave fbm on a 128x128 grid and bilinearly upsample to 512x512,
  // then layer crisp full-res 512px mineral/soil/grass micro-grit (fast + sharper close-ups).
  const G = 128;
  const coarse = new Float32Array(G * G);
  for (let gy = 0; gy < G; gy++) {
    const v = gy / G;
    for (let gx = 0; gx < G; gx++) {
      coarse[gy * G + gx] = fbm((gx / G) * 9 + 31, v * 9 - 17, 4);
    }
  }
  for (let y = 0; y < S; y++) {
    const fy = (y / S) * G;
    const gy0 = Math.floor(fy) & (G - 1);
    const gy1 = (gy0 + 1) & (G - 1);
    const ty = fy - Math.floor(fy);
    const row0 = gy0 * G, row1 = gy1 * G;
    const outRow = y * S;
    for (let x = 0; x < S; x++) {
      const fx = (x / S) * G;
      const gx0 = Math.floor(fx) & (G - 1);
      const gx1 = (gx0 + 1) & (G - 1);
      const tx = fx - Math.floor(fx);
      const a = coarse[row0 + gx0] * (1 - tx) + coarse[row0 + gx1] * tx;
      const b = coarse[row1 + gx0] * (1 - tx) + coarse[row1 + gx1] * tx;
      const n = a * (1 - ty) + b * ty;
      const fine = hash2i(x * 3 + 11, y * 5 + 7);
      const pebble = hash2i((x >> 1) * 17 + 5, (y >> 1) * 19 + 13);
      let val = 0.87 + 0.17 * n + 0.055 * (fine - 0.5) + 0.045 * (pebble - 0.5);
      val = Math.max(0.70, Math.min(1.09, val));
      const q = Math.round(val * 255);
      const i = (outRow + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = q;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  terrainDetailTex = new THREE.CanvasTexture(cv);
  terrainDetailTex.wrapS = terrainDetailTex.wrapT = THREE.RepeatWrapping;
  terrainDetailTex.repeat.set(64, 64);
  terrainDetailTex.anisotropy = _worldMaxAniso();
  terrainDetailTex.needsUpdate = true;
  return terrainDetailTex;
}
function terrainMat() {
  return mat('terrain', () => {
    const t = terrainDetailTexture();
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, map: t, roughness: 0.92, metalness: 0 });
    if (typeof materialPipelineApplyTerrainTriplanar === 'function') {
      materialPipelineApplyTerrainTriplanar(m, { macroScale: 0.14, microScale: 0.56, sharpness: 4.0 });
    } else {
      m.bumpMap = t;
      m.bumpScale = 0.5;
    }
    return m;
  });
}

// far shell gets its own material: fragments within ~540 m of the camera
// are discarded. The streaming chunks guarantee terrain coverage out to
// ≥600 m in every direction, so the shell only resolves where it is the
// sole ground — this stops its coarse 25 m sampling from poking through
// detail terrain, roads, and craters near the player.
const SHELL_HIDE_DIST = 540;
function farShellMat() {
  return mat('farShell', () => {
    const t = terrainDetailTexture();
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, map: t, roughness: 0.92, metalness: 0 });
    if (typeof materialPipelineApplyTerrainTriplanar === 'function') {
      materialPipelineApplyTerrainTriplanar(m, {
        macroScale: 0.14, microScale: 0.56, sharpness: 4.0, hideDist: SHELL_HIDE_DIST,
      });
    } else {
      m.bumpMap = t;
      m.bumpScale = 0.5;
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vShellWorld;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvShellWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vShellWorld;')
          .replace('#include <clipping_planes_fragment>',
            '#include <clipping_planes_fragment>\nif (distance(vShellWorld.xz, cameraPosition.xz) < ' + SHELL_HIDE_DIST.toFixed(1) + ') discard;');
      };
    }
    return m;
  });
}

// ---------- procedural surface textures (512px canvas noise, no assets) ----------
const _surfTexCache = {};
function surfaceTexture(kind) {
  if (_surfTexCache[kind]) return _surfTexCache[kind];
  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  const d = img.data;
  // per-surface noise character: frequency, contrast, directional stretch
  const P = {
    stone: { f: 5, amp: 0.16, su: 1,   sv: 1   },
    rock:  { f: 4, amp: 0.25, su: 1,   sv: 1   },
    rust:  { f: 4, amp: 0.30, su: 3.5, sv: 0.45 }, // horizontal streaks
    metal: { f: 8, amp: 0.11, su: 5,   sv: 0.8 },
    wood:  { f: 3, amp: 0.27, su: 0.5, sv: 4   }, // vertical grain
    dirt:  { f: 6, amp: 0.21, su: 1,   sv: 1   },
  }[kind] || { f: 5, amp: 0.16, su: 1, sv: 1 };
  const seedU = kind.length * 7.3, seedV = kind.length * 3.1;
  // Coarse 128x128 fbm grid upsampled bilinearly + crisp 512px directional micro-detail
  const G = 128;
  const coarse = new Float32Array(G * G);
  for (let gy = 0; gy < G; gy++) {
    const v = gy / G;
    for (let gx = 0; gx < G; gx++) {
      coarse[gy * G + gx] = fbm((gx / G) * P.f * P.su + seedU, v * P.f * P.sv - seedV, 4);
    }
  }
  const isWood = kind === 'wood';
  const isMetal = kind === 'metal' || kind === 'rust';
  for (let y = 0; y < S; y++) {
    const fy = (y / S) * G;
    const gy0 = Math.floor(fy) & (G - 1);
    const gy1 = (gy0 + 1) & (G - 1);
    const ty = fy - Math.floor(fy);
    const row0 = gy0 * G, row1 = gy1 * G;
    const outRow = y * S;
    for (let x = 0; x < S; x++) {
      const fx = (x / S) * G;
      const gx0 = Math.floor(fx) & (G - 1);
      const gx1 = (gx0 + 1) & (G - 1);
      const tx = fx - Math.floor(fx);
      const a = coarse[row0 + gx0] * (1 - tx) + coarse[row0 + gx1] * tx;
      const b = coarse[row1 + gx0] * (1 - tx) + coarse[row1 + gx1] * tx;
      const n = a * (1 - ty) + b * ty;
      const fine = hash2i(x * 7 + 3, y * 13 + 5);
      const grain = isWood ? hash2i(x * 11 + 1, (y >> 3) * 3 + 7)
        : isMetal ? hash2i((x >> 3) * 5 + 3, y * 9 + 1)
        : hash2i((x >> 1) * 13 + 7, (y >> 1) * 17 + 11);
      let val = 1 + (n - 0.5) * 2 * P.amp + (fine - 0.5) * 0.065 + (grain - 0.5) * 0.055;
      val = Math.max(0.52, Math.min(1.16, val));
      const q = Math.round(val * 255);
      const i = (outRow + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = q;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = _worldMaxAniso();
  tex.needsUpdate = true;
  _surfTexCache[kind] = tex;
  return tex;
}
// Standard-material shortcut: tinted noise texture + subtle procedural normal map + triplanar PBR + crevice AO
function surfMat(color, kind, roughness, metalness, opts) {
  const texKind = (kind === 'bark') ? 'wood'
    : (kind === 'concrete' || kind === 'brick') ? 'stone'
    : (kind === 'foliage') ? 'dirt'
    : (kind === 'paint') ? 'metal'
    : (kind || 'stone');
  const nMap = (typeof surfaceNormalTexture === 'function') ? surfaceNormalTexture(kind || texKind) : null;
  const m = new THREE.MeshStandardMaterial({
    color,
    map: surfaceTexture(texKind),
    normalMap: nMap || null,
    normalScale: nMap ? new THREE.Vector2(0.72, 0.72) : new THREE.Vector2(1, 1),
    roughness: roughness === undefined ? 0.9 : roughness,
    metalness: metalness || 0,
  });
  if ((!opts || !opts.noTriplanar) && typeof materialPipelineUpgradePrimitive === 'function') {
    materialPipelineUpgradePrimitive(m, Object.assign({ kind: kind || 'stone' }, opts || {}));
  }
  return m;
}

// ---------- PolyHaven PBR textures (CC0 — assets/textures/<id>/) ----------
// 1k jpg sets: <id>_diff / _nor_gl / _rough. kind: 'diff' | 'nor' | 'rough'.
const _phTexCache = {};
const _phFallbackTex = {};
let _phPlaceholder = null;
// 1x1 stand-in assigned at creation so materials never render the texture
// while image is still null — that state logs "Texture marked for update
// but no image data found" once per texture at startup
function phPlaceholder() {
  if (_phPlaceholder) return _phPlaceholder;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = 'rgb(180,180,180)';
  ctx.fillRect(0, 0, 1, 1);
  _phPlaceholder = cv;
  return cv;
}
function phFallbackTexture(kind) {
  if (_phFallbackTex[kind]) return _phFallbackTex[kind];
  // neutral stand-ins so a missing JPG can never render as pure black:
  // mid-gray diffuse, flat normal, mid roughness
  const S = 64, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  if (kind === 'nor') {
    ctx.fillStyle = 'rgb(128,128,255)';
    ctx.fillRect(0, 0, S, S);
  } else {
    const img = ctx.createImageData(S, S);
    const base = kind === 'diff' ? 150 : 160;
    for (let i = 0; i < S * S; i++) {
      const v = base + ((i * 2654435761) >>> 24) % 41 - 20;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  if (kind === 'diff') tex.colorSpace = THREE.SRGBColorSpace;
  _phFallbackTex[kind] = tex;
  return tex;
}
const _phTexLoader = (typeof THREE !== 'undefined' && THREE.TextureLoader) ? new THREE.TextureLoader() : null;
function phTexture(id, kind) {
  const key = id + '/' + kind;
  if (_phTexCache[key]) return _phTexCache[key];
  const file = kind === 'diff' ? 'diff' : kind === 'nor' ? 'nor_gl' : 'rough';
  const loader = _phTexLoader || new THREE.TextureLoader();
  const tex = loader.load(`assets/textures/${id}/${id}_${file}_1k.jpg?v=2`, loaded => {
    if (typeof queueTextureUpload === 'function') queueTextureUpload(loaded);
  }, undefined, () => {
    // asset missing (wrong server root, file://, deleted file) — swap in a
    // neutral procedural texture instead of leaving the sampler unbound
    if (!tex.image) {
      tex.image = phFallbackTexture(kind).image;
      tex.needsUpdate = true;
    }
  });
  if (!tex.image) tex.image = phPlaceholder(); // never null while the JPG streams in
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = _worldMaxAniso();
  if (kind === 'diff') tex.colorSpace = THREE.SRGBColorSpace;
  _phTexCache[key] = tex;
  return tex;
}
// PBR material from a PolyHaven set. Material color stays near-white so
// the photo texture reads true; per-instance tints still multiply on top.
function phSurfMat(id, opts) {
  const matOpts = Object.assign({
    color: 0xffffff,
    map: phTexture(id, 'diff'),
    normalMap: phTexture(id, 'nor'),
    normalScale: new THREE.Vector2(0.74, 0.74),
    roughnessMap: phTexture(id, 'rough'),
    roughness: 1, metalness: 0,
  }, opts || {});
  const noTri = !!matOpts.noTriplanar;
  const triScale = matOpts.triplanarScale;
  const triSpace = matOpts.triplanarSpace;
  const triKind = matOpts.kind;
  const baseMinY = matOpts.baseMinY;
  const baseBlendH = matOpts.baseBlendH;
  const preserveNormalScale = matOpts.preserveNormalScale;
  const aoStrength = matOpts.aoStrength;
  const envScale = matOpts.envScale;
  delete matOpts.noTriplanar;
  delete matOpts.triplanarScale;
  delete matOpts.triplanarSpace;
  delete matOpts.kind;
  delete matOpts.baseMinY;
  delete matOpts.baseBlendH;
  delete matOpts.preserveNormalScale;
  delete matOpts.aoStrength;
  delete matOpts.envScale;
  const m = new THREE.MeshStandardMaterial(matOpts);
  if (!noTri && typeof materialPipelineUpgradePrimitive === 'function') {
    materialPipelineUpgradePrimitive(m, {
      id, kind: triKind, scale: triScale, space: triSpace,
      baseMinY, baseBlendH, preserveNormalScale, aoStrength, envScale,
    });
  }
  return m;
}

// ---------- character textures — the GMod/Source look ----------
// Low-res hand-painted-style uniforms on canvas: base cloth colour,
// fabric speckle, panel seams, optional faction accent band, worn
// edges. NearestFilter keeps texels crisp up close — that pixelation
// IS the style. Cached per variant; dozens of uniforms max.
const _charTexCache = {};
function charTexture(o) {
  const key = [o.base, o.seam == null ? '' : o.seam, o.accent == null ? '' : o.accent, o.seed || 0].join('|');
  if (_charTexCache[key]) return _charTexCache[key];
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const bc = new THREE.Color(o.base);
  ctx.fillStyle = '#' + bc.getHexString();
  ctx.fillRect(0, 0, S, S);
  // deterministic fabric speckle
  let seed = 0;
  for (let i = 0; i < key.length; i++) seed = (seed * 31 + key.charCodeAt(i)) >>> 0;
  const rng = makeRng(seed || 1);
  for (let i = 0; i < 1100; i++) {
    ctx.fillStyle = rng() < 0.5 ? 'rgba(0,0,0,0.055)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect((rng() * S) | 0, (rng() * S) | 0, 1, 1);
  }
  // panel seams — two horizontal + one vertical, darker than base
  const sc = new THREE.Color(o.seam != null ? o.seam : bc.clone().multiplyScalar(0.55).getHex());
  ctx.strokeStyle = 'rgba(' + ((sc.r * 255) | 0) + ',' + ((sc.g * 255) | 0) + ',' + ((sc.b * 255) | 0) + ',0.4)';
  ctx.lineWidth = 2;
  for (const fy of [0.38, 0.72]) {
    ctx.beginPath(); ctx.moveTo(0, S * fy); ctx.lineTo(S, S * fy); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(S * 0.5, 0); ctx.lineTo(S * 0.5, S); ctx.stroke();
  // accent band — faction ID stripe at chest height
  if (o.accent != null) {
    const ac = new THREE.Color(o.accent);
    ctx.fillStyle = 'rgba(' + ((ac.r * 255) | 0) + ',' + ((ac.g * 255) | 0) + ',' + ((ac.b * 255) | 0) + ',0.85)';
    ctx.fillRect(0, S * 0.6, S, S * 0.09);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(0, S * 0.6 - 2, S, 2);
    ctx.fillRect(0, S * 0.69, S, 2);
  }
  // worn edges — vertical vignette so panels read as cloth pieces
  const vg = ctx.createLinearGradient(0, 0, 0, S);
  vg.addColorStop(0, 'rgba(0,0,0,0.10)'); vg.addColorStop(0.5, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.10)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.SRGBColorSpace;
  _charTexCache[key] = t;
  return t;
}
function charMat(o, opts) {
  const m = new THREE.MeshStandardMaterial(Object.assign({
    map: charTexture(o), roughness: 0.92, metalness: 0.02,
  }, opts || {}));
  m.userData.assetClass = 'character';
  m.userData.isCharacter = true;
  return m;
}

// ---------- streaming chunks ----------
function chunkKey(cx, cz) { return cx + ',' + cz; }
function playerChunk(x, z) {
  return {
    cx: Math.max(-CHUNK_COUNT / 2, Math.min(CHUNK_COUNT / 2 - 1, Math.floor(x / CHUNK))),
    cz: Math.max(-CHUNK_COUNT / 2, Math.min(CHUNK_COUNT / 2 - 1, Math.floor(z / CHUNK))),
  };
}

const LOW_SEGS = 24; // cheap ring bridging detail chunks to the far shell
function buildChunk(cx, cz, segs) {
  const key = chunkKey(cx, cz);
  if (chunkData.has(key)) return;
  const group = new THREE.Group();
  const x0 = cx * CHUNK, z0 = cz * CHUNK;

  // --- terrain mesh ---
  const seg = segs || CHUNK_SEGS;
  const g = new THREE.PlaneGeometry(CHUNK, CHUNK, seg, seg);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const heights = new Float32Array(pos.count);
  const cx0 = x0 + CHUNK / 2, cz0 = z0 + CHUNK / 2; // chunk center in world space
  for (let i = 0; i < pos.count; i++) {
    const wx = cx0 + pos.getX(i), wz = cz0 + pos.getZ(i);
    const h = heightAt(wx, wz);
    pos.setY(i, h);
    heights[i] = h;
  }
  g.computeVertexNormals();
  // color from height + slope derived from vertex normals (cheap —
  // no extra heightAt calls per vertex)
  const nrm = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const wx = cx0 + pos.getX(i), wz = cz0 + pos.getZ(i);
    const ny = Math.max(0.05, nrm.getY(i));
    const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / ny;
    const c = terrainColor(wx, wz, heights[i], slope);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const tmesh = new THREE.Mesh(g, terrainMat());
  tmesh.name = 'BASE_TERRAIN_CHUNK_' + key;
  tmesh.userData.ownGeo = true; // unique per chunk — dispose on unload
  tmesh.userData.isBaseSurface = true;
  tmesh.position.set(x0 + CHUNK / 2, 0, z0 + CHUNK / 2);
  tmesh.receiveShadow = true;
  group.name = 'BASE_TERRAIN_GROUP_' + key;
  group.userData.isBaseSurface = true;
  group.add(tmesh);

  // Clean base surface — zero procedural grass, trees, rocks, or bushes scattered per chunk.
  lastNatureDecor = { trees: [], rocks: [], bushes: [] };

  scene.add(group);
  chunkData.set(key, {
    group,
    trees: [],
    segs: seg,
    built: true,
    cx, cz, geo: g,
    decor: null,
  });
}

function disposeChunk(key) {
  if (typeof unregisterChunkNature === 'function') unregisterChunkNature(key);
  const d = chunkData.get(key);
  if (!d) return;
  scene.remove(d.group);
  d.group.traverse(o => {
    if (o.isInstancedMesh) o.dispose();
    if (o.isMesh && o.userData.ownGeo) o.geometry.dispose();
  });
  chunkData.delete(key);
}

function refreshTerrainChunk(d) {
  const g = d.geo, pos = g.attributes.position;
  const cx0 = d.cx * CHUNK + CHUNK / 2, cz0 = d.cz * CHUNK + CHUNK / 2;
  const colors = new Float32Array(pos.count * 3);
  const heights = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const wx = cx0 + pos.getX(i), wz = cz0 + pos.getZ(i);
    const h = heightAt(wx, wz);
    pos.setY(i, h); heights[i] = h;
  }
  g.computeVertexNormals();
  const nrm = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const wx = cx0 + pos.getX(i), wz = cz0 + pos.getZ(i);
    const ny = Math.max(0.05, nrm.getY(i));
    const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / ny;
    const c = terrainColor(wx, wz, heights[i], slope);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  pos.needsUpdate = true; g.attributes.normal.needsUpdate = true; g.attributes.color.needsUpdate = true;
}
// far shell is one baked mesh — re-displace + recolor verts near a crater
// so deformation stays visible out to the horizon instead of being hidden
function deformFarShell(x, z, r) {
  if (!farShell) return;
  const g = farShell.geometry, pos = g.attributes.position;
  const r2 = r * r;
  let dirty = false;
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i) - x, dz = pos.getZ(i) - z;
    if (dx * dx + dz * dz > r2) continue;
    const wx = pos.getX(i), wz = pos.getZ(i);
    const h = heightAt(wx, wz);
    const srMinZ = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG.carveMinZ) ? SOUTH_RIVER_CFG.carveMinZ : 684;
    pos.setY(i, h - 0.4 - ((wz > srMinZ && h < -0.15) ? 2.0 : 0));
    dirty = true;
  }
  if (!dirty) return;
  pos.needsUpdate = true;
  g.computeVertexNormals();
  const nrm = g.attributes.normal, colors = g.attributes.color.array;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), wz = pos.getZ(i);
    const ny = Math.max(0.05, nrm.getY(i));
    const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / ny;
    const c = terrainColor(wx, wz, pos.getY(i) + 0.4, slope);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.attributes.color.needsUpdate = true;
}
function deformTerrainChunks(x, z, r) {
  for (const d of chunkData.values()) {
    const x0 = d.cx * CHUNK, z0 = d.cz * CHUNK;
    if (x < x0 - r || x > x0 + CHUNK + r || z < z0 - r || z > z0 + CHUNK + r) continue;
    refreshTerrainChunk(d);
  }
  deformFarShell(x, z, r + CHUNK); // catch shell verts near chunk borders too
}

// clear all TK/impact craters and rebuild every loaded chunk's
// heights + vertex colors from the pristine analytic terrain
function resetTerrain() {
  terrainCrates.length = 0;
  for (const d of chunkData.values()) refreshTerrainChunk(d);
}

// Per-chunk instanced scatter. Fills `group`, returns nothing;
// interactive nature placements land in `lastNatureDecor` for
// environment.js to turn into pooled TK-aware objects.
let lastNatureDecor = { trees: [], rocks: [], bushes: [] };
function scatterChunkDecor() {
  // Purged: zero procedural foliage, rocks, bushes, or grass clutter.
  lastNatureDecor = { trees: [], rocks: [], bushes: [] };
}

const _v = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _q = new THREE.Quaternion();
const _X = new THREE.Vector3(1, 0, 0), _Y3 = new THREE.Vector3(0, 1, 0);

// three crossed tapered grass blades, unit height, vertex-colored
// base(dark)→tip(light). Non-indexed so computeVertexNormals yields
// flat per-face normals — required: MeshStandardMaterial shades black
// without a normal attribute.
function grassBladeGeometry() {
  const pos = [], col = [];
  const base = [0.30, 0.44, 0.16], tip = [0.62, 0.82, 0.34];
  for (let b = 0; b < 3; b++) {
    const a = b * Math.PI / 3 + 0.3;
    const dx = Math.cos(a), dz = Math.sin(a);
    const lean = 0.10, w0 = 0.045, w1 = 0.006;
    // quad corners: bottom edge perpendicular to blade dir, top edge leaned out
    const bx = dx * 0, bz = dz * 0;
    const px = -dz, pz = dx; // perpendicular
    const v = [
      [bx - px * w0, 0, bz - pz * w0, ...base],
      [bx + px * w0, 0, bz + pz * w0, ...base],
      [bx + dx * lean - px * w1, 1, bz + dz * lean - pz * w1, ...tip],
      [bx + dx * lean + px * w1, 1, bz + dz * lean + pz * w1, ...tip],
    ];
    const idx = [0, 1, 2, 2, 1, 3];
    for (const i of idx) { pos.push(v[i][0], v[i][1], v[i][2]); col.push(v[i][3], v[i][4], v[i][5]); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.computeVertexNormals();
  return g;
}

function addInstanced(group, geometry, material, items, place) {
  if (!items.length) return;
  const im = new THREE.InstancedMesh(geometry, material, items.length);
  im.castShadow = geometry === GEO.trunk || geometry === GEO.leaf || geometry === GEO.rock;
  im.receiveShadow = false;
  const m = new THREE.Matrix4();
  for (let i = 0; i < items.length; i++) {
    place(items[i], m); im.setMatrixAt(i, m);
    if (items[i].tint) im.setColorAt(i, items[i].tint);
  }
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  group.add(im);
}

// ---------- buildings / landmarks ----------
const STONE = () => mat('stone', () => surfMat(0x8a8578, 'stone', 0.92, 0.02));

// Compute which exterior faces of a building front real city streets.
// Returns { primary, secondary, faces: { px, nx, pz, nz } } where each entry is
// { axis: 'x'|'z', sign: 1|-1, dist, road, span, faceCoord } or null.
// Side/back walls have false/null so storefronts, awnings, and main entrances
// only ever land on street-facing fronts (and both street faces on corner lots).
function buildingStreetFaces(b) {
  const out = { primary: null, secondary: null, faces: { px: null, nx: null, pz: null, nz: null } };
  if (!b || typeof SETTLEMENT === 'undefined' || !SETTLEMENT.paths) return out;
  const roads = SETTLEMENT.paths.filter(p => p.road && !p.spur);
  const hx = b.w / 2, hz = b.d / 2;

  // Reject a face if another building stands directly between the wall face
  // and the road centerline (blocks rear-rank buildings from false street fronts).
  const blockedToRoad = (axis, sign, targetCoord) => {
    if (typeof BUILDINGS === 'undefined') return false;
    const faceCoord = (axis === 'x' ? b.x + sign * hx : b.z + sign * hz);
    const lo = Math.min(faceCoord, targetCoord) + 0.5;
    const hi = Math.max(faceCoord, targetCoord) - 0.5;
    if (hi <= lo) return false;
    for (const o of BUILDINGS) {
      if (o === b || o.style !== 'city') continue;
      if (axis === 'x') {
        if (o.z + o.d / 2 <= b.z - hz + 1.5 || o.z - o.d / 2 >= b.z + hz - 1.5) continue;
        if (o.x + o.w / 2 > lo && o.x - o.w / 2 < hi) return true;
      } else {
        if (o.x + o.w / 2 <= b.x - hx + 1.5 || o.x - o.w / 2 >= b.x + hx - 1.5) continue;
        if (o.z + o.d / 2 > lo && o.z - o.d / 2 < hi) return true;
      }
    }
    return false;
  };

  const cands = [];
  for (const r of roads) {
    const x0 = r.x0 !== undefined ? r.x0 : r.x;
    const x1 = r.x1 !== undefined ? r.x1 : r.x;
    const z0 = r.z0, z1 = r.z1;
    if (r.diagonal) {
      const dx = x1 - x0, dz = z1 - z0;
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((b.x - x0) * dx + (b.z - z0) * dz) / len2)) : 0;
      const rx = x0 + t * dx, rz = z0 + t * dz;
      const toRoadX = rx - b.x, toRoadZ = rz - b.z;
      const centerDist = Math.hypot(toRoadX, toRoadZ);
      if (centerDist > 38) continue;

      const ry = b.ry || 0;
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const uX = toRoadX / (centerDist || 1), uZ = toRoadZ / (centerDist || 1);
      const dotPX = cos * uX - sin * uZ;
      const dotPZ = sin * uX + cos * uZ;

      let axis, sign;
      if (Math.abs(dotPX) >= Math.abs(dotPZ)) {
        axis = 'x';
        sign = dotPX >= 0 ? 1 : -1;
      } else {
        axis = 'z';
        sign = dotPZ >= 0 ? 1 : -1;
      }

      const h = (axis === 'x' ? hx : hz);
      const dist = centerDist - h;
      if (dist > 34 || dist < -3) continue;

      let faceCoord;
      if (axis === 'x') {
        faceCoord = (Math.abs(ry) < 0.01) ? b.x + sign * hx : (b.x + sign * hx * cos);
      } else {
        faceCoord = (Math.abs(ry) < 0.01) ? b.z + sign * hz : (b.z + sign * hz * cos);
      }

      cands.push({
        axis, sign, dist, road: r,
        span: (axis === 'x' ? b.d : b.w),
        faceCoord,
      });
      continue;
    }

    const isNS = Math.abs(z1 - z0) >= Math.abs(x1 - x0);
    if (isNS) {
      const minZ = Math.min(z0, z1) - 6, maxZ = Math.max(z0, z1) + 6;
      if (b.z < minZ || b.z > maxZ) continue;
      const rx = (x0 + x1) * 0.5;
      const sign = rx >= b.x ? 1 : -1;
      const faceCoord = b.x + sign * hx;
      const dist = Math.abs(rx - faceCoord);
      if (dist > 34) continue;
      if (blockedToRoad('x', sign, rx)) continue;
      cands.push({ axis: 'x', sign, dist, road: r, span: b.d, faceCoord });
    } else {
      const minX = Math.min(x0, x1) - 6, maxX = Math.max(x0, x1) + 6;
      if (b.x < minX || b.x > maxX) continue;
      const rz = (z0 + z1) * 0.5;
      const sign = rz >= b.z ? 1 : -1;
      const faceCoord = b.z + sign * hz;
      const dist = Math.abs(rz - faceCoord);
      if (dist > 34) continue;
      if (blockedToRoad('z', sign, rz)) continue;
      cands.push({ axis: 'z', sign, dist, road: r, span: b.w, faceCoord });
    }
  }
  cands.sort((a, c) => a.dist - c.dist);

  // Rear-rank infill buildings get no commercial storefront faces
  if (!b.rear && cands.length) {
    out.primary = cands[0];
    const key1 = (out.primary.axis === 'x') ? (out.primary.sign > 0 ? 'px' : 'nx') : (out.primary.sign > 0 ? 'pz' : 'nz');
    out.faces[key1] = out.primary;
    // Corner lots: a second perpendicular street within frontage range
    const sec = cands.find(c => c.axis !== out.primary.axis && c.dist <= 32);
    if (sec) {
      out.secondary = sec;
      const key2 = (sec.axis === 'x') ? (sec.sign > 0 ? 'px' : 'nx') : (sec.sign > 0 ? 'pz' : 'nz');
      out.faces[key2] = sec;
    }
  }
  return out;
}

// Shared ground-floor height formula so storefronts/signs align exactly with the transom belt.
function buildingGroundFloorH(b) {
  return Math.min(Math.max(3.6, (b && b.h ? b.h : 12) * 0.28), 4.3);
}

function buildingSpecs() {
  // Legacy block geometry purged — clean base surface ready for structured rebuilding.
  return [];
}

function buildBuildings() {
  // Purged: zero legacy buildings queued.
}

// Authoritative scene & physics purge — removes any non-base-surface spawned
// meshes, InstancedMeshes, rigid bodies, static AABBs, and legacy registries.
function purgeAllWorldMeshes() {
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.bodies) {
    for (const body of [...PHYS_WORLD.bodies]) {
      try { PHYS_WORLD.removeBody(body); } catch (_) {}
    }
  }
  if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS)) {
    STATIC_AABBS.length = 0;
  }
  if (typeof buildingBlockAABBS !== 'undefined' && Array.isArray(buildingBlockAABBS)) {
    buildingBlockAABBS.length = 0;
  }
  if (typeof pendingBuildings !== 'undefined' && Array.isArray(pendingBuildings)) {
    pendingBuildings.length = 0;
  }
  if (typeof pendingFootprints !== 'undefined' && Array.isArray(pendingFootprints)) {
    pendingFootprints.length = 0;
  }
  if (typeof buildingRecords !== 'undefined' && Array.isArray(buildingRecords)) {
    buildingRecords.length = 0;
  }
  if (typeof natureRecords !== 'undefined' && Array.isArray(natureRecords)) {
    natureRecords.length = 0;
  }
  if (typeof natureByChunk !== 'undefined' && natureByChunk && natureByChunk.clear) {
    natureByChunk.clear();
  }
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    propBodies.length = 0;
  }
  if (typeof chunkProps !== 'undefined' && chunkProps && chunkProps.clear) {
    chunkProps.clear();
  }
  if (typeof spawnedPropChunks !== 'undefined' && spawnedPropChunks && spawnedPropChunks.clear) {
    spawnedPropChunks.clear();
  }
  if (typeof microPropRecords !== 'undefined' && Array.isArray(microPropRecords)) {
    microPropRecords.length = 0;
  }
  if (typeof microPropGrid !== 'undefined' && microPropGrid && microPropGrid.clear) {
    microPropGrid.clear();
  }
  if (typeof brutalistUtilityPoles !== 'undefined' && Array.isArray(brutalistUtilityPoles)) {
    brutalistUtilityPoles.length = 0;
  }
  if (typeof npcs !== 'undefined' && Array.isArray(npcs)) npcs.length = 0;
  if (typeof tkLamps !== 'undefined' && Array.isArray(tkLamps)) tkLamps.length = 0;
  if (typeof strollers !== 'undefined' && Array.isArray(strollers)) strollers.length = 0;
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) enemies.length = 0;
  if (typeof drones !== 'undefined' && Array.isArray(drones)) drones.length = 0;
  if (typeof sentries !== 'undefined' && Array.isArray(sentries)) sentries.length = 0;
  if (typeof huts !== 'undefined' && Array.isArray(huts)) huts.length = 0;
  if (typeof iceSpikes !== 'undefined' && Array.isArray(iceSpikes)) iceSpikes.length = 0;
  if (typeof siteRecords !== 'undefined' && Array.isArray(siteRecords)) siteRecords.length = 0;
  if (typeof MASTER_PLANNER !== 'undefined' && typeof MASTER_PLANNER.wipe === 'function') {
    MASTER_PLANNER.wipe();
  }

  // Sweep scene graph for any stray non-base meshes/clutter
  if (typeof scene !== 'undefined' && scene && Array.isArray(scene.children)) {
    const keep = new Set();
    if (typeof hemiLight !== 'undefined' && hemiLight) keep.add(hemiLight);
    if (typeof sunLight !== 'undefined' && sunLight) keep.add(sunLight);
    if (typeof sunTarget !== 'undefined' && sunTarget) keep.add(sunTarget);
    if (typeof camera !== 'undefined' && camera) keep.add(camera);
    if (typeof bodyRig !== 'undefined' && bodyRig) keep.add(bodyRig);
    if (typeof farShell !== 'undefined' && farShell) keep.add(farShell);
    if (typeof skyDome !== 'undefined' && skyDome) keep.add(skyDome);
    if (typeof stars !== 'undefined' && stars) keep.add(stars);
    if (typeof sunDisc !== 'undefined' && sunDisc) keep.add(sunDisc);
    if (typeof moonDisc !== 'undefined' && moonDisc) keep.add(moonDisc);
    if (typeof rainLines !== 'undefined' && rainLines) keep.add(rainLines);
    if (typeof clouds !== 'undefined' && Array.isArray(clouds)) {
      for (const c of clouds) if (c && c.sprite) keep.add(c.sprite);
    }
    if (typeof LAMP_POOL !== 'undefined' && Array.isArray(LAMP_POOL)) {
      for (const pl of LAMP_POOL) keep.add(pl);
    }
    if (typeof selBox !== 'undefined' && selBox) keep.add(selBox);
    if (typeof beamLine !== 'undefined' && beamLine) keep.add(beamLine);
    if (typeof arcLine !== 'undefined' && arcLine) keep.add(arcLine);
    if (typeof arcMarker !== 'undefined' && arcMarker) keep.add(arcMarker);
    if (typeof tkLight !== 'undefined' && tkLight) keep.add(tkLight);
    if (typeof gravelState !== 'undefined' && gravelState && gravelState.mesh) keep.add(gravelState.mesh);
    if (typeof debrisShieldState !== 'undefined' && debrisShieldState && debrisShieldState.mesh) keep.add(debrisShieldState.mesh);
    if (typeof shockwaves !== 'undefined' && Array.isArray(shockwaves)) {
      for (const sw of shockwaves) if (sw && sw.mesh) keep.add(sw.mesh);
    }
    if (typeof tractors !== 'undefined' && Array.isArray(tractors)) {
      for (const tr of tractors) if (tr && tr.mesh) keep.add(tr.mesh);
    }
    for (const d of chunkData.values()) if (d && d.group) keep.add(d.group);

    for (const child of [...scene.children]) {
      if (keep.has(child)) continue;
      if (child.userData && (child.userData.isBaseSurface || child.userData.isCoreEngine)) continue;
      if (child.isPoints && child.geometry && child.geometry.attributes && child.geometry.attributes.position &&
          child.material && child.material.vertexColors && child.frustumCulled === false) {
        // Core FX particle pool (fx.js)
        continue;
      }
      scene.remove(child);
      if (typeof child.traverse === 'function') {
        child.traverse(o => {
          if (o.isInstancedMesh && typeof o.dispose === 'function') o.dispose();
          if (o.geometry && o.userData && o.userData.ownGeo && typeof o.geometry.dispose === 'function') {
            o.geometry.dispose();
          }
        });
      }
    }
  }
}
function addBox(parent, w, h, d, x, y, z, material) {
  const m = new THREE.Mesh(geo('unitBox', () => new THREE.BoxGeometry(1, 1, 1)), material);
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}

// ---------- per-frame ----------
let _lastChunkX = 1e9, _lastChunkZ = 1e9;
function updateWorld(playerPos, dt) {
  // sun position/intensity is owned by updateLighting (day/night cycle)

  // stream chunks: detail (decor + 64 segs) within LOAD_RADIUS,
  // low-detail ring out to LOAD_RADIUS+1, shell beyond that.
  // Only recompute the 7x7 ring when the player crosses a chunk boundary
  // (or after resetTerrain clears chunkData).
  const pc = playerChunk(playerPos.x, playerPos.z);
  if (pc.cx !== _lastChunkX || pc.cz !== _lastChunkZ || chunkData.size === 0) {
    _lastChunkX = pc.cx; _lastChunkZ = pc.cz;
    const R = LOAD_RADIUS + 1;
    const need = _worldNeed;
    need.clear();
    for (let dz = -R; dz <= R; dz++)
      for (let dx = -R; dx <= R; dx++) {
        const cx = pc.cx + dx, cz = pc.cz + dz;
        if (cx < -CHUNK_COUNT / 2 || cx >= CHUNK_COUNT / 2 || cz < -CHUNK_COUNT / 2 || cz >= CHUNK_COUNT / 2) continue;
        const key = chunkKey(cx, cz);
        need.add(key);
        const d = Math.max(Math.abs(dx), Math.abs(dz));
        const wantSegs = d <= LOAD_RADIUS ? CHUNK_SEGS : LOW_SEGS;
        const existing = chunkData.get(key);
        if (!existing) {
          const entry = key + ',' + wantSegs;
          if (!pendingChunks.includes(entry)) pendingChunks.push(entry);
        } else if (existing.segs < wantSegs) {
          // approached — upgrade low-detail chunk to full detail
          disposeChunk(key);
          const entry = key + ',' + wantSegs;
          if (!pendingChunks.includes(entry)) pendingChunks.push(entry);
        }
      }
    // sort farthest-first so popping from the tail builds nearest chunks first
    pendingChunks.sort((a, b) => {
      const pa = a.split(','), pb = b.split(',');
      const da = Math.hypot(+pa[0] - pc.cx, +pa[1] - pc.cz);
      const db = Math.hypot(+pb[0] - pc.cx, +pb[1] - pc.cz);
      return db - da;
    });
    // dispose chunks outside the low-detail ring
    for (const key of chunkData.keys()) {
      if (!need.has(key)) disposeChunk(key);
    }
  }
  // build at most 1 pending chunk per frame to avoid streaming hitches
  if (pendingChunks.length) {
    const entry = pendingChunks.pop();
    const [cx, cz, segs] = entry.split(',').map(Number);
    if (_worldNeed.has(chunkKey(cx, cz))) buildChunk(cx, cz, segs);
  }
}
const _worldNeed = new Set();

// ---------- minimap ----------
const minimapBase = document.createElement('canvas');
const MINIMAP_RES = 512; // ~6.25 m/px — hi-res enough for a local radar crop
const MINIMAP_VIEW = 400; // world metres across the radar circle
minimapBase.width = minimapBase.height = MINIMAP_RES;
let minimapCtx = null;
let _minimapTerrainImg = null;
function initMinimap(forceTerrain) {
  const ctx = minimapBase.getContext('2d');
  if (!_minimapTerrainImg || forceTerrain) {
    const img = ctx.createImageData(MINIMAP_RES, MINIMAP_RES);
    const d = img.data;
    const srWaterY = (typeof SOUTH_RIVER_CFG !== 'undefined') ? SOUTH_RIVER_CFG.waterY : WATER_Y;
    const srMinZ = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG.carveMinZ) ? SOUTH_RIVER_CFG.carveMinZ : 684;
    // Sample terrain on a 2x2 pixel stride (256x256 = 65k evals vs 262k) and fill 2x2 blocks,
    // caching the base terrain buffer so repeat initMinimap calls (e.g. buildMasterPlanCity)
    // only repaint crisp 512px roads/buildings instead of stalling startup.
    for (let py = 0; py < MINIMAP_RES; py += 2) {
      const wz = ((py + 0.5) / (MINIMAP_RES - 1) - 0.5) * WORLD_SIZE;
      const inSouth = wz > srMinZ;
      for (let px = 0; px < MINIMAP_RES; px += 2) {
        const wx = ((px + 0.5) / (MINIMAP_RES - 1) - 0.5) * WORLD_SIZE;
        const h = heightAt(wx, wz);
        let r, g, b;
        if (h < WATER_Y || (inSouth && h < srWaterY)) { r = 34; g = 78; b = 108; }
        else {
          const c = terrainColor(wx, wz, h, undefined, false);
          r = (c.r * 255) | 0; g = (c.g * 255) | 0; b = (c.b * 255) | 0;
        }
        const i00 = (py * MINIMAP_RES + px) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + MINIMAP_RES * 4;
        const i11 = i01 + 4;
        d[i00] = d[i10] = d[i01] = d[i11] = r;
        d[i00 + 1] = d[i10 + 1] = d[i01 + 1] = d[i11 + 1] = g;
        d[i00 + 2] = d[i10 + 2] = d[i01 + 2] = d[i11 + 2] = b;
        d[i00 + 3] = d[i10 + 3] = d[i01 + 3] = d[i11 + 3] = 255;
      }
    }
    _minimapTerrainImg = img;
  }
  ctx.putImageData(_minimapTerrainImg, 0, 0);
  // roads — dark asphalt strips so the street grid reads on the radar.
  // Authored network only (SETTLEMENT.paths); generated curb spurs are
  // sub-pixel at this zoom anyway.
  const w2m = v => (v / WORLD_SIZE + 0.5) * MINIMAP_RES;
  ctx.strokeStyle = '#33383f'; ctx.lineCap = 'round';
  for (const p of SETTLEMENT.paths) {
    ctx.lineWidth = Math.max(1.6, (p.w / WORLD_SIZE) * MINIMAP_RES);
    ctx.beginPath();
    if (p.x !== undefined) { ctx.moveTo(w2m(p.x), w2m(p.z0)); ctx.lineTo(w2m(p.x), w2m(p.z1)); }
    else { ctx.moveTo(w2m(p.x0), w2m(p.z0)); ctx.lineTo(w2m(p.x1), w2m(p.z1)); }
    ctx.stroke();
  }
  if (typeof SOUTH_RIVER_TOWN_ROADS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_ROADS)) {
    ctx.lineJoin = 'round';
    for (const r of SOUTH_RIVER_TOWN_ROADS) {
      if (!r.pts || r.pts.length < 2) continue;
      ctx.lineWidth = Math.max(1.4, (r.w / WORLD_SIZE) * MINIMAP_RES);
      ctx.beginPath();
      for (let i = 0; i < r.pts.length; i++) {
        const mx = w2m(r.pts[i][0]), mz = w2m(r.pts[i][1]);
        if (i === 0) ctx.moveTo(mx, mz); else ctx.lineTo(mx, mz);
      }
      ctx.stroke();
    }
  }
  // building footprints — dark blocks; ry-aware corners matching the
  // world transform in env_buildings (wx = x + lx·cos + lz·sin)
  ctx.fillStyle = '#3d4450';
  for (const b of BUILDINGS) {
    const c = Math.cos(b.ry || 0), s = Math.sin(b.ry || 0);
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const lx = (i === 1 || i === 2 ? 1 : -1) * b.w / 2;
      const lz = (i >= 2 ? 1 : -1) * b.d / 2;
      const wx = b.x + lx * c + lz * s, wz = b.z - lx * s + lz * c;
      const mx = w2m(wx), mz = w2m(wz);
      if (i === 0) ctx.moveTo(mx, mz); else ctx.lineTo(mx, mz);
    }
    ctx.closePath(); ctx.fill();
  }
  minimapCtx = ctx;
}
let _mmEl = null, _mmCtx2 = null;
function drawMinimap(playerPos, yaw) {
  if (!_mmEl || !_mmEl.isConnected) {
    _mmEl = document.getElementById('minimap');
    _mmCtx2 = _mmEl ? _mmEl.getContext('2d') : null;
  }
  const c = _mmEl;
  if (!c || !c.width || !_mmCtx2) return;
  const ctx = _mmCtx2;
  const S = c.width;
  ctx.clearRect(0, 0, S, S);
  ctx.save();
  ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); ctx.clip();
  // radar — pan the hi-res base map so the player sits at center and
  // only ~MINIMAP_VIEW metres of terrain are visible (north = up = -z)
  const pmx = (playerPos.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
  const pmz = (playerPos.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
  const k = S / (MINIMAP_VIEW / WORLD_SIZE * MINIMAP_RES);
  ctx.drawImage(minimapBase, 0, 0, MINIMAP_RES, MINIMAP_RES,
    S / 2 - pmx * k, S / 2 - pmz * k, MINIMAP_RES * k, MINIMAP_RES * k);
  // radar blips — drone sightings, marked hostiles (js/sentries.js)
  if (typeof radarBlips !== 'undefined') {
    const R = S / 2;
    for (const b of radarBlips) {
      const mx = (b.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const mz = (b.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const sx = S / 2 + (mx - pmx) * k, sy = S / 2 + (mz - pmz) * k;
      const vx = sx - S / 2, vy = sy - S / 2;
      if (vx * vx + vy * vy > R * R) continue;
      ctx.globalAlpha = Math.min(1, b.ttl / 4);
      ctx.fillStyle = b.color;
      ctx.beginPath(); ctx.arc(sx, sy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
  // searching cooldown ring around last known position
  if (typeof wantedState === 'function' && wantedState() === 'searching' &&
      typeof wantedLastKnownPos === 'function') {
    const lkp = wantedLastKnownPos();
    if (lkp) {
      const mx = (lkp.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const mz = (lkp.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const sx = S / 2 + (mx - pmx) * k, sy = S / 2 + (mz - pmz) * k;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 200, 80, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.arc(sx, sy, 14, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }
  // living enemy troops on minimap (slate patrol, amber search, crimson pursuit/attack)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    const R = S / 2;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || !e.body) continue;
      const ep = e.body.position;
      const mx = (ep.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const mz = (ep.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const sx = S / 2 + (mx - pmx) * k, sy = S / 2 + (mz - pmz) * k;
      const vx = sx - S / 2, vy = sy - S / 2;
      if (vx * vx + vy * vy > R * R) continue;
      ctx.fillStyle = (e.aiState === 'chase' || e.aiState === 'attack') ? '#ff5244'
        : e.aiState === 'search' ? '#ffbe44'
        : '#8ab4d0';
      ctx.beginPath();
      ctx.arc(sx, sy, e.boss ? 3.5 : 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // enforcer vehicles on minimap (steel-blue patrol, flashing red/blue pursuit, amber search)
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    const R = S / 2;
    const flash = ((performance.now() * 0.008) | 0) & 1;
    for (const car of cars) {
      if (!car || car.dead || !car.body) continue;
      const cp = car.body.position;
      const mx = (cp.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const mz = (cp.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const sx = S / 2 + (mx - pmx) * k, sy = S / 2 + (mz - pmz) * k;
      const vx = sx - S / 2, vy = sy - S / 2;
      if (vx * vx + vy * vy > R * R) continue;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(-(car.yaw || 0));
      ctx.fillStyle = car.aiState === 'pursue' ? (flash ? '#ff4438' : '#44aaff')
        : car.aiState === 'search' ? '#ffbe44'
        : '#6aa4c8';
      ctx.fillRect(-2.5, -4, 5, 8);
      ctx.restore();
    }
  }
  // quest objective pin & discovered landmarks (js/quest_tracker.js)
  if (typeof questDrawMinimapOverlay === 'function') {
    questDrawMinimapOverlay(ctx, S, pmx, pmz, k);
  }
  // player arrow (center), rotated by yaw; north = up = -z
  ctx.translate(S / 2, S / 2);
  ctx.rotate(-yaw);
  ctx.fillStyle = '#7df9ff';
  ctx.beginPath();
  ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.strokeStyle = 'rgba(125,249,255,0.6)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); ctx.stroke();
}

// ============================================================
// instanced-mesh partial buffer uploads — setMatrixAt callers
// mark the touched slot; flushInstanceUpdates() uploads only
// the dirty span of each pool's instanceMatrix once per frame
// instead of re-sending whole multi-MB pool buffers.
// ============================================================
const _instRange = new Map(); // InstancedMesh -> {min,max} slot span
const _attrRange = new Map(); // BufferAttribute -> {min,max,itemSize} slot span
// InstancedMesh-aware frustum culling: this three.js rev tests only
// geometry.boundingSphere × matrixWorld — a unit sphere at the origin
// for instanced pools, which is why they all set frustumCulled=false.
// Meshes that set object.boundingSphere (chunked building cell pools)
// get a real sphere test, matching newer three.js behavior.
if (THREE.Frustum && THREE.Frustum.prototype && !THREE.Frustum.prototype._boundingSpherePatched) {
  const _fs = new THREE.Sphere();
  const _origIO = THREE.Frustum.prototype.intersectsObject;
  THREE.Frustum.prototype.intersectsObject = function (object) {
    if (object.boundingSphere) {
      _fs.copy(object.boundingSphere).applyMatrix4(object.matrixWorld);
      return this.intersectsSphere(_fs);
    }
    return _origIO.call(this, object);
  };
  THREE.Frustum.prototype._boundingSpherePatched = true;
}
function markInstanceRange(mesh, slot) {
  let r = _instRange.get(mesh);
  if (!r) { r = { min: slot, max: slot }; _instRange.set(mesh, r); }
  else { if (slot < r.min) r.min = slot; if (slot > r.max) r.max = slot; }
}
function markAttrRange(attr, slot, itemSize) {
  if (!attr) return;
  let r = _attrRange.get(attr);
  if (!r) { r = { min: slot, max: slot, itemSize: itemSize || attr.itemSize || 1 }; _attrRange.set(attr, r); }
  else { if (slot < r.min) r.min = slot; if (slot > r.max) r.max = slot; }
}
function flushInstanceUpdates() {
  for (const [mesh, r] of _instRange) {
    const attr = mesh.instanceMatrix;
    attr.updateRange.offset = r.min * 16;          // 16 floats per matrix
    attr.updateRange.count = (r.max - r.min + 1) * 16;
    attr.needsUpdate = true;
  }
  _instRange.clear();
  for (const [attr, r] of _attrRange) {
    attr.updateRange.offset = r.min * r.itemSize;
    attr.updateRange.count = (r.max - r.min + 1) * r.itemSize;
    attr.needsUpdate = true;
  }
  _attrRange.clear();
}

// ============================================================
// progressive GPU texture upload queue — spreads 1K PBR texture
// uploads across frames (2/frame in-game, 6/frame on title screen)
// so turning a corner into downtown never stalls WebGL for 2 seconds
// uploading 35 textures in one draw call.
// ============================================================
const _texUploadQ = [];
const _texQueued = new WeakSet();
function queueTextureUpload(tex) {
  if (!tex || !tex.isTexture || _texQueued.has(tex)) return;
  _texQueued.add(tex);
  _texUploadQ.push(tex);
}
function queueObjectTextures(root) {
  if (!root || typeof root.traverse !== 'function') return;
  root.traverse(o => {
    if (!o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
        if (m[k] && m[k].isTexture) queueTextureUpload(m[k]);
      }
    }
  });
}
function pumpTextureUploads(budget) {
  if (!_texUploadQ.length || typeof renderer === 'undefined' || !renderer || !renderer.initTexture) return;
  const max = budget || 2;
  let n = 0;
  while (n < max && _texUploadQ.length) {
    const tex = _texUploadQ.shift();
    if (!tex || !tex.image) continue;
    try { renderer.initTexture(tex); } catch (_) {}
    n++;
  }
}

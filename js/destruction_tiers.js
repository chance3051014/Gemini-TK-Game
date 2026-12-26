// ============================================================
// destruction_tiers.js — Red Faction-inspired 3-Tier Destruction,
// Simple Load-Bearing Support Collapse, Explosive Gas Pumps,
// Breakable Trees (with Hat-Tree Protection), Story-Protected
// Surface Havoc, and Off-Screen + Time-Based Repair.
//
// Performance Discipline:
// - ZERO eager CANNON.Body instances created on load for falling
//   canopies, felled trees, or debris (100% lazy on collapse/snap).
// - Capped dynamic rubble ring buffer (max 16 active falling/felled
//   bodies at once) that sleeps & releases Cannon bodies cleanly.
// - Off-screen repair runs throttled (every 2.0 s, max 2/tick)
//   only when player >= 145 m away AND elapsed >= 120 s.
// ============================================================

(function (global) {
  'use strict';

  const _hideM = new THREE.Matrix4().makeScale(0, 0, 0);
  const _tmpV = new THREE.Vector3();
  const _tmpV2 = new THREE.Vector3();
  const _tmpQ = new THREE.Quaternion();
  const _tmpE = new THREE.Euler();

  let _simTime = 0;
  let _repairAccum = 0;
  let _fxRoot = null;

  // Registries
  const _supportStructures = [];
  const _breakableSurfaces = [];
  const _storyZones = [];
  const _treePools = [];
  const _heroTrees = [];
  const _activeBodies = []; // capped falling canopies, posts, felled tree logs
  const _pendingPumpChains = [];
  const MAX_ACTIVE_DT_BODIES = 16;

  // Shared lightweight materials/geometries (created lazily)
  let _sharedMats = null;
  let _stumpGeo = null;
  let _crackTex = null;

  function _cfgTiers() {
    return (typeof DESTRUCTION_TIERS_CFG !== 'undefined' && DESTRUCTION_TIERS_CFG) ? DESTRUCTION_TIERS_CFG : {
      treeBreakMinMass: 180,
      treeBreakMinLevel: 7,
      treeBreakMinMomentum: 900,
      supportCollapseRatio: 0.5,
      gasPumpBlastRadius: 11.5,
      gasPumpBlastDamage: 145,
    };
  }

  function _cfgRepair() {
    return (typeof OFFSCREEN_REPAIR_CFG !== 'undefined' && OFFSCREEN_REPAIR_CFG) ? OFFSCREEN_REPAIR_CFG : {
      minTimeSec: 120.0,
      minPlayerDist: 145.0,
      checkIntervalSec: 2.0,
      maxRepairsPerTick: 2,
    };
  }

  function _ensureFxRoot() {
    if (_fxRoot && _fxRoot.parent) return _fxRoot;
    if (typeof scene === 'undefined' || !scene || typeof THREE === 'undefined') return null;
    _fxRoot = new THREE.Group();
    _fxRoot.name = 'DESTRUCTION_TIERS_RUNTIME';
    scene.add(_fxRoot);
    return _fxRoot;
  }

  function _ensureSharedAssets() {
    if (_sharedMats || typeof THREE === 'undefined') return _sharedMats;
    // Procedural concrete/stucco crack decal texture
    let tex = null;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 128;
      const g = c.getContext('2d');
      if (g) {
        g.clearRect(0, 0, 128, 128);
        const rad = g.createRadialGradient(64, 64, 4, 64, 64, 54);
        rad.addColorStop(0, 'rgba(18,16,14,0.72)');
        rad.addColorStop(0.45, 'rgba(30,28,24,0.34)');
        rad.addColorStop(1, 'rgba(30,28,24,0)');
        g.fillStyle = rad;
        g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(14,12,10,0.88)';
        g.lineWidth = 2.6;
        const rays = [0.2, 1.15, 2.05, 3.3, 4.35, 5.45];
        for (let i = 0; i < rays.length; i++) {
          const a = rays[i];
          g.beginPath();
          g.moveTo(64, 64);
          const m1 = 22 + (i % 3) * 8;
          const m2 = 46 + (i % 2) * 12;
          g.lineTo(64 + Math.cos(a + 0.14) * m1, 64 + Math.sin(a + 0.14) * m1);
          g.lineTo(64 + Math.cos(a - 0.08) * m2, 64 + Math.sin(a - 0.08) * m2);
          g.stroke();
        }
      }
      tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
    }
    _crackTex = tex;
    _stumpGeo = new THREE.CylinderGeometry(0.24, 0.34, 0.72, 7);
    _stumpGeo.translate(0, 0.36, 0);
    _sharedMats = {
      bark: new THREE.MeshStandardMaterial({ color: 0x5c4632, roughness: 0.94, metalness: 0.02, flatShading: true }),
      pine: new THREE.MeshStandardMaterial({ color: 0x264422, roughness: 0.88, metalness: 0.0, flatShading: true }),
      debris: new THREE.MeshStandardMaterial({ color: 0x6e7173, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.36 }),
      crackDecal: new THREE.MeshBasicMaterial({
        map: _crackTex,
        transparent: true,
        opacity: 0.86,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    };
    return _sharedMats;
  }

  function _disableStaticCollider(body, aabb) {
    if (body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(body); } catch (_) {}
    }
    const box = aabb || (body && body._staticAabb);
    if (box) {
      if (!box._saved) {
        box._saved = { minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ, y0: box.y0, y1: box.y1 };
      }
      box.minX = 1e9; box.maxX = -1e9; box.minZ = 1e9; box.maxZ = -1e9; box.y0 = -1e9; box.y1 = -1e9;
    }
  }

  function _restoreStaticCollider(body, aabb) {
    if (body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try {
        if (!PHYS_WORLD.bodies || PHYS_WORLD.bodies.indexOf(body) === -1) {
          PHYS_WORLD.addBody(body);
        }
      } catch (_) {}
    }
    const box = aabb || (body && body._staticAabb);
    if (box && box._saved) {
      box.minX = box._saved.minX; box.maxX = box._saved.maxX;
      box.minZ = box._saved.minZ; box.maxZ = box._saved.maxZ;
      box.y0 = box._saved.y0; box.y1 = box._saved.y1;
    }
  }

  function _evictOldestActiveBodyIfNeeded() {
    while (_activeBodies.length >= MAX_ACTIVE_DT_BODIES) {
      const old = _activeBodies.shift();
      _cleanupActiveBody(old, true);
    }
  }

  function _cleanupActiveBody(rec, removeVisualIfTemp) {
    if (!rec) return;
    rec.crushActive = false;
    rec.hitGround = true;
    if (rec.body) {
      rec.body.__crushDisabled = true;
      rec.body.__structuralChunk = false;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(rec.body); } catch (_) {}
      }
      rec.body = null;
    }
    if (removeVisualIfTemp && rec.tempMesh && rec.tempMesh.parent) {
      rec.tempMesh.parent.remove(rec.tempMesh);
      rec.tempMesh = null;
    }
  }

  function _playerPos() {
    if (typeof player !== 'undefined' && player && player.pos) return player.pos;
    return null;
  }

  function _distXZ(a, b) {
    return Math.hypot((a.x || 0) - (b.x || 0), (a.z || 0) - (b.z || 0));
  }

  // Fast analytical ray vs OBB (center, yaw, halfExtents)
  function _raycastYawBox(origin, dir, maxDist, cx, cy, cz, hx, hy, hz, yaw) {
    const dx = origin.x - cx, dy = origin.y - cy, dz = origin.z - cz;
    const rad2 = hx * hx + hy * hy + hz * hz + 0.36;
    const bProj = dx * dir.x + dy * dir.y + dz * dir.z;
    const cVal = dx * dx + dy * dy + dz * dz - rad2;
    if (cVal > 0 && bProj > 0) return null;
    const disc = bProj * bProj - cVal;
    if (disc < 0) return null;

    const cyaw = Math.cos(-(yaw || 0)), syaw = Math.sin(-(yaw || 0));
    const lox = dx * cyaw - dz * syaw;
    const loz = dx * syaw + dz * cyaw;
    const loy = dy;
    const ldx = dir.x * cyaw - dir.z * syaw;
    const ldz = dir.x * syaw + dir.z * cyaw;
    const ldy = dir.y;

    let tmin = 0.0, tmax = maxDist;
    let hitAxis = 0, hitSign = 1;
    const axes = [
      [lox, ldx, hx, 0],
      [loy, ldy, hy, 1],
      [loz, ldz, hz, 2],
    ];
    for (let i = 0; i < 3; i++) {
      const o = axes[i][0], d = axes[i][1], h = axes[i][2];
      if (Math.abs(d) < 1e-7) {
        if (o < -h || o > h) return null;
      } else {
        let t1 = (-h - o) / d;
        let t2 = (h - o) / d;
        let s = -1;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1; }
        if (t1 > tmin) { tmin = t1; hitAxis = i; hitSign = s; }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    if (tmin < 0 || tmin > maxDist) return null;
    const px = origin.x + dir.x * tmin;
    const py = origin.y + dir.y * tmin;
    const pz = origin.z + dir.z * tmin;
    let lnx = 0, lny = 0, lnz = 0;
    if (hitAxis === 0) lnx = hitSign;
    else if (hitAxis === 1) lny = hitSign;
    else lnz = hitSign;
    const fwCos = Math.cos(yaw || 0), fwSin = Math.sin(yaw || 0);
    const nx = lnx * fwCos - lnz * fwSin;
    const nz = lnx * fwSin + lnz * fwCos;
    return {
      dist: tmin,
      point: new THREE.Vector3(px, py, pz),
      normal: new THREE.Vector3(nx, lny, nz),
    };
  }

  // =========================================================================
  // 1. PARCEL TIER LOOKUP & STORY-PROTECTED SURFACE HAVOC
  // =========================================================================
  function getParcelDestructionTier(parcelId) {
    if (!parcelId) return 'destructible';
    if (typeof SOUTH_RIVER_TOWN_PARCELS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_PARCELS)) {
      for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
        if (SOUTH_RIVER_TOWN_PARCELS[i].id === parcelId) {
          return SOUTH_RIVER_TOWN_PARCELS[i].destructionTier || 'destructible';
        }
      }
    }
    if (typeof SOUTH_RIVER_BAND4_BUILDINGS !== 'undefined' && Array.isArray(SOUTH_RIVER_BAND4_BUILDINGS)) {
      for (let i = 0; i < SOUTH_RIVER_BAND4_BUILDINGS.length; i++) {
        if (SOUTH_RIVER_BAND4_BUILDINGS[i].id === parcelId) {
          return SOUTH_RIVER_BAND4_BUILDINGS[i].destructionTier || 'destructible';
        }
      }
    }
    return 'destructible';
  }

  function registerStoryProtectedZone(spec) {
    if (!spec || !spec.id) return null;
    const zone = {
      id: spec.id,
      parcelId: spec.parcelId || spec.id,
      label: spec.label || spec.id,
      tier: 'story_protected',
      x: spec.x || 0,
      y: spec.y || 2.0,
      z: spec.z || 0,
      hx: (spec.w || 10) * 0.5,
      hy: (spec.h || 4.5) * 0.5,
      hz: (spec.d || 8) * 0.5,
      yaw: spec.yaw || 0,
      decals: [],
      havocCount: 0,
      destroyedAt: -1,
    };
    _storyZones.push(zone);
    return zone;
  }

  function triggerStorySurfaceHavoc(zone, hitPt, impactForce, hitNorm) {
    if (!zone) return false;
    const pt = hitPt || new THREE.Vector3(zone.x, zone.y, zone.z);
    zone.havocCount++;
    zone.destroyedAt = _simTime;

    // 1. Stamp visible crack/scuff decal onto intact story-protected wall/rock (capped at 6)
    const root = _ensureFxRoot();
    const mats = _ensureSharedAssets();
    if (root && mats && zone.decals.length < 6 && typeof THREE !== 'undefined') {
      const sz = Math.min(2.2, 0.85 + Math.min(1.2, (impactForce || 10) * 0.02));
      const decal = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), mats.crackDecal);
      const n = (hitNorm && hitNorm.lengthSq && hitNorm.lengthSq() > 0.01)
        ? hitNorm.clone().normalize()
        : new THREE.Vector3(pt.x - zone.x, 0, pt.z - zone.z).normalize();
      if (n.lengthSq() < 0.01) n.set(0, 0, 1);
      decal.position.set(pt.x + n.x * 0.06, Math.max(0.6, pt.y), pt.z + n.z * 0.06);
      decal.lookAt(decal.position.x + n.x, decal.position.y + n.y, decal.position.z + n.z);
      decal.rotation.z = (zone.decals.length * 1.17) % (Math.PI * 2);
      root.add(decal);
      zone.decals.push(decal);
    }

    // 2. Break nearby surfaces & fragile fixtures on this story parcel (glass, signs, awnings)
    for (let i = 0; i < _breakableSurfaces.length; i++) {
      const s = _breakableSurfaces[i];
      if (!s.intact) continue;
      if (s.parcelId === zone.parcelId || _distXZ(s.worldPos, pt) < 5.5) {
        damageBreakableSurface(s, 999, pt, null);
      }
    }
    if (typeof _tkFragileFixtures !== 'undefined' && Array.isArray(_tkFragileFixtures)) {
      for (let i = 0; i < _tkFragileFixtures.length; i++) {
        const fx = _tkFragileFixtures[i];
        if (!fx || fx.activated || !fx.pos) continue;
        if (_distXZ(fx.pos, pt) < 6.5 && typeof activateFragileFixture === 'function') {
          activateFragileFixture(fx, { shatterOnly: fx.fragileKind === 'glass', hitPoint: pt });
        }
      }
    }

    // 3. Dust, sparks, impact sound, camera thump, and civilian panic / stealth noise
    if (typeof fxDebris === 'function') fxDebris(pt.x, pt.y, pt.z, 0x7c766c, 12);
    if (typeof fxSparks === 'function') fxSparks(pt.x, pt.y, pt.z);
    if (typeof audioImpact === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(pt.x, pt.y, pt.z) : 8;
      audioImpact(Math.max(12, impactForce || 14), 120, pd);
    }
    if (typeof enemyBlastFear === 'function') enemyBlastFear(pt.x, pt.y, pt.z, 18);
    if (typeof stealthEmitNoise === 'function') stealthEmitNoise(pt.x, pt.y, pt.z, 14, 80, {});
    return true;
  }

  function _restoreStoryZone(zone) {
    if (!zone) return;
    for (let i = 0; i < zone.decals.length; i++) {
      const d = zone.decals[i];
      if (d && d.parent) d.parent.remove(d);
      if (d && d.geometry && d.geometry.dispose) d.geometry.dispose();
    }
    zone.decals.length = 0;
    zone.havocCount = 0;
    zone.destroyedAt = -1;
  }

  // =========================================================================
  // 2. SIMPLE LOAD-BEARING SUPPORT COLLAPSE (BAND 1-3 CANOPIES / PORCHES)
  // =========================================================================
  function registerSupportStructure(spec) {
    if (!spec || !spec.id || !spec.supports || !spec.supports.length) return null;
    const cfg = _cfgTiers();
    const st = {
      id: spec.id,
      parcelId: spec.parcelId || spec.id,
      label: spec.label || spec.id,
      tier: 'destructible',
      collapseRatio: spec.collapseRatio !== undefined ? spec.collapseRatio : (cfg.supportCollapseRatio || 0.5),
      roofGroup: spec.roofGroup || null,
      roofInitPos: spec.roofPos ? spec.roofPos.clone() : new THREE.Vector3(),
      roofInitQuat: spec.roofQuat ? spec.roofQuat.clone() : new THREE.Quaternion(),
      roofHalfExtents: spec.roofHalfExtents ? spec.roofHalfExtents.clone() : new THREE.Vector3(3, 0.3, 3),
      roofMass: spec.roofMass || 650,
      roofYaw: spec.roofYaw || 0,
      roofColliderBody: spec.roofColliderBody || null,
      roofAabb: spec.roofAabb || null,
      supports: [],
      collapsed: false,
      destroyedAt: -1,
      activeRoofRec: null,
      tempPostMeshes: [],
    };
    for (let i = 0; i < spec.supports.length; i++) {
      const s = spec.supports[i];
      const wp = s.worldPos ? s.worldPos.clone() : (s.mesh ? s.mesh.position.clone() : new THREE.Vector3());
      const he = s.halfExtents ? s.halfExtents.clone() : new THREE.Vector3(0.22, 1.8, 0.22);
      const yaw = s.yaw !== undefined ? s.yaw : st.roofYaw;
      const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      st.supports.push({
        id: s.id || (spec.id + '_sup_' + i),
        mesh: s.mesh || null,
        initPos: s.mesh ? s.mesh.position.clone() : wp.clone(),
        initQuat: s.mesh ? s.mesh.quaternion.clone() : quat.clone(),
        worldPos: wp,
        pos: wp.clone(),
        quat,
        halfExtents: he,
        dims: [he.x * 2, he.y * 2, he.z * 2],
        yaw,
        colliderBody: s.colliderBody || null,
        aabb: s.aabb || (s.colliderBody && s.colliderBody._staticAabb) || null,
        mass: s.mass || 65,
        hp: s.hp || 45,
        maxHp: s.hp || 45,
        intact: true,
        destroyedAt: -1,
      });
    }
    _supportStructures.push(st);
    return st;
  }

  function _spawnFallingPostChunk(st, sup, impulseDir) {
    const root = _ensureFxRoot();
    const mats = _ensureSharedAssets();
    if (!root || !mats || typeof CANNON === 'undefined' || typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD) return;
    _evictOldestActiveBodyIfNeeded();
    const hx = Math.max(0.10, sup.halfExtents.x);
    const hy = Math.max(0.35, sup.halfExtents.y * 0.88);
    const hz = Math.max(0.10, sup.halfExtents.z);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), mats.debris);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.copy(sup.worldPos);
    root.add(mesh);

    const body = new CANNON.Body({ mass: Math.max(25, sup.mass) });
    body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
    body.position.set(sup.worldPos.x, sup.worldPos.y, sup.worldPos.z);
    const dx = impulseDir ? impulseDir.x : (Math.random() - 0.5);
    const dz = impulseDir ? impulseDir.z : (Math.random() - 0.5);
    const len = Math.hypot(dx, dz) || 1;
    body.velocity.set((dx / len) * 6.5, 2.2, (dz / len) * 6.5);
    body.angularVelocity.set((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 4);
    body.allowSleep = true;
    body.linearDamping = 0.25;
    body.angularDamping = 0.35;
    body.__crushMass = sup.mass;
    PHYS_WORLD.addBody(body);

    const rec = {
      kind: 'post',
      st,
      body,
      mesh,
      tempMesh: mesh,
      mass: sup.mass,
      hx, hy, hz,
      age: 0,
      settleT: 0,
      isStruct: false,
      crushActive: false,
    };
    _activeBodies.push(rec);
    st.tempPostMeshes.push(mesh);
  }

  function collapseSupportStructure(st, hitPt, impulseDir) {
    if (!st || st.collapsed) return false;
    st.collapsed = true;
    st.destroyedAt = _simTime;

    // Detach any remaining supports so zero floating posts remain
    for (let i = 0; i < st.supports.length; i++) {
      const s = st.supports[i];
      if (!s.intact) continue;
      s.intact = false;
      s.hp = 0;
      s.destroyedAt = _simTime;
      if (s.mesh) s.mesh.visible = false;
      _disableStaticCollider(s.colliderBody, s.aabb);
      _spawnFallingPostChunk(st, s, impulseDir);
    }

    _disableStaticCollider(st.roofColliderBody, st.roofAabb);

    const rp = st.roofInitPos;
    if (typeof fxDebris === 'function') fxDebris(rp.x, rp.y, rp.z, 0x6b6760, 22);
    if (typeof fxSparks === 'function') fxSparks(rp.x, rp.y - 0.4, rp.z);
    if (typeof audioImpact === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(rp.x, rp.y, rp.z) : 10;
      audioImpact(22, st.roofMass, pd);
    }
    if (typeof shakeCamera === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(rp.x, rp.y, rp.z) : 12;
      shakeCamera(Math.min(0.45, 16 / Math.max(5, pd)));
    }
    if (typeof stealthEmitNoise === 'function') stealthEmitNoise(rp.x, rp.y, rp.z, 22, st.roofMass, {});
    if (typeof enemyBlastFear === 'function') enemyBlastFear(rp.x, rp.y, rp.z, 22);
    if (typeof awardTkXp === 'function') awardTkXp(45);

    const he = st.roofHalfExtents;
    const roofHx = (he && Number.isFinite(he.x)) ? Math.max(0.4, he.x) : 2.5;
    const roofHy = (he && Number.isFinite(he.y)) ? Math.max(0.18, he.y) : 0.45;
    const roofHz = (he && Number.isFinite(he.z)) ? Math.max(0.4, he.z) : 2.5;
    const hasFiniteRoofPos = !!(rp && Number.isFinite(rp.x + rp.y + rp.z));

    // Spawn dynamic falling Cannon.js body for the canopy/roof so it tilts & crushes beneath it
    if (st.roofGroup && hasFiniteRoofPos && typeof CANNON !== 'undefined' && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      _evictOldestActiveBodyIfNeeded();
      const body = new CANNON.Body({ mass: st.roofMass });
      body.addShape(new CANNON.Box(new CANNON.Vec3(roofHx, roofHy, roofHz)));
      body.position.set(rp.x, rp.y, rp.z);
      body.quaternion.set(st.roofInitQuat.x, st.roofInitQuat.y, st.roofInitQuat.z, st.roofInitQuat.w);

      // Asymmetric tip toward the knocked-out side
      const tipX = hitPt ? Math.max(-1, Math.min(1, (hitPt.x - rp.x) / Math.max(1, roofHx))) : 0.6;
      const tipZ = hitPt ? Math.max(-1, Math.min(1, (hitPt.z - rp.z) / Math.max(1, roofHz))) : 0.4;
      body.velocity.set(tipX * 1.4, -1.2, tipZ * 1.4);
      body.angularVelocity.set(tipZ * 0.95, 0.15, -tipX * 0.95);
      body.allowSleep = true;
      body.linearDamping = 0.18;
      body.angularDamping = 0.28;
      body.__structuralChunk = true;
      body.__crushMass = st.roofMass;
      PHYS_WORLD.addBody(body);

      const rec = {
        kind: 'roof',
        st,
        body,
        mesh: st.roofGroup,
        tempMesh: null,
        mass: st.roofMass,
        hx: roofHx,
        hy: roofHy,
        hz: roofHz,
        age: 0,
        settleT: 0,
        isStruct: true,
        crushActive: true,
        crushWindowEnd: _simTime + 3.0,
        hitGround: false,
      };
      st.activeRoofRec = rec;
      _activeBodies.push(rec);
    } else if (st.roofGroup && hasFiniteRoofPos) {
      // Headless / no-physics fallback: drop onto ground tilted
      st.roofGroup.position.set(rp.x, Math.max(0.35, roofHy), rp.z);
      st.roofGroup.rotation.z += 0.24;
    }

    // Immediate one-shot crush sweep strictly within the canopy's falling footprint
    if (hasFiniteRoofPos && typeof sweepHeavyCrush === 'function') {
      const dummyB = st.activeRoofRec && st.activeRoofRec.body
        ? st.activeRoofRec.body
        : {
            id: 900000 + _supportStructures.indexOf(st),
            position: { x: rp.x, y: rp.y - Math.max(0.5, roofHy), z: rp.z },
            quaternion: st.roofInitQuat ? { x: st.roofInitQuat.x, y: st.roofInitQuat.y, z: st.roofInitQuat.z, w: st.roofInitQuat.w } : { x: 0, y: 0, z: 0, w: 1 },
            velocity: { x: 0, y: -6.5, z: 0 },
            mass: st.roofMass,
            __structuralChunk: true,
          };
      sweepHeavyCrush(dummyB, roofHx, roofHy + 1.6, roofHz, {
        mass: st.roofMass,
        isStruct: true,
        isHeavy: true,
        falling: true,
        overhead: true,
        activeCollapse: true,
      });
    }
    return true;
  }

  function damageSupport(st, sup, dmg, hitPt, impulseDir) {
    if (!st || !sup || !sup.intact) return false;
    sup.hp -= Math.max(1, dmg || 50);
    if (hitPt && typeof fxSparks === 'function') fxSparks(hitPt.x, hitPt.y, hitPt.z);
    if (sup.hp > 0) return false;

    sup.intact = false;
    sup.hp = 0;
    sup.destroyedAt = _simTime;
    if (st.destroyedAt < 0) st.destroyedAt = _simTime;
    if (sup.mesh) sup.mesh.visible = false;
    _disableStaticCollider(sup.colliderBody, sup.aabb);
    _spawnFallingPostChunk(st, sup, impulseDir);

    if (typeof fxDebris === 'function') fxDebris(sup.worldPos.x, sup.worldPos.y, sup.worldPos.z, 0x6f6c66, 10);
    if (typeof audioImpact === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(sup.worldPos.x, sup.worldPos.y, sup.worldPos.z) : 8;
      audioImpact(14, sup.mass, pd);
    }
    if (typeof awardTkXp === 'function') awardTkXp(15);

    let broken = 0;
    for (let i = 0; i < st.supports.length; i++) {
      if (!st.supports[i].intact) broken++;
    }
    const needed = Math.max(1, Math.ceil(st.supports.length * st.collapseRatio));
    if (broken >= needed && !st.collapsed) {
      collapseSupportStructure(st, hitPt || sup.worldPos, impulseDir);
    }
    return true;
  }

  function restoreSupportStructure(st) {
    if (!st) return;
    if (st.activeRoofRec) {
      const idx = _activeBodies.indexOf(st.activeRoofRec);
      if (idx >= 0) _activeBodies.splice(idx, 1);
      _cleanupActiveBody(st.activeRoofRec, false);
      st.activeRoofRec = null;
    }
    // Remove and disable any lingering falling post chunk bodies belonging to this structure
    for (let i = _activeBodies.length - 1; i >= 0; i--) {
      const rec = _activeBodies[i];
      if (rec && rec.st === st) {
        _activeBodies.splice(i, 1);
        _cleanupActiveBody(rec, true);
      }
    }
    for (let i = 0; i < st.tempPostMeshes.length; i++) {
      const m = st.tempPostMeshes[i];
      if (m && m.parent) m.parent.remove(m);
    }
    st.tempPostMeshes.length = 0;

    if (st.roofGroup) {
      st.roofGroup.position.copy(st.roofInitPos);
      st.roofGroup.quaternion.copy(st.roofInitQuat);
      st.roofGroup.visible = true;
    }
    _restoreStaticCollider(st.roofColliderBody, st.roofAabb);

    for (let i = 0; i < st.supports.length; i++) {
      const s = st.supports[i];
      s.intact = true;
      s.hp = s.maxHp;
      s.destroyedAt = -1;
      if (s.mesh) {
        s.mesh.position.copy(s.initPos);
        s.mesh.quaternion.copy(s.initQuat);
        s.mesh.visible = true;
      }
      _restoreStaticCollider(s.colliderBody, s.aabb);
    }
    st.collapsed = false;
    st.destroyedAt = -1;
  }

  // =========================================================================
  // 3. BREAKABLE SURFACES & EXPLOSIVE GAS PUMPS
  // =========================================================================
  function registerBreakableSurface(spec) {
    if (!spec || !spec.id) return null;
    const wp = spec.worldPos ? spec.worldPos.clone() : (spec.mesh ? spec.mesh.position.clone() : new THREE.Vector3());
    const he = spec.halfExtents ? spec.halfExtents.clone() : new THREE.Vector3(0.5, 0.9, 0.5);
    const yaw = spec.yaw || 0;
    const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const surf = {
      id: spec.id,
      parcelId: spec.parcelId || '',
      label: spec.label || spec.kind || 'surface',
      kind: spec.kind || 'sign', // 'gas_pump' | 'glass' | 'sign' | 'awning' | 'fence'
      tier: 'destructible',
      mesh: spec.mesh || null,
      worldPos: wp,
      pos: wp.clone(),
      quat,
      halfExtents: he,
      dims: [he.x * 2, he.y * 2, he.z * 2],
      yaw,
      colliderBody: spec.colliderBody || null,
      aabb: spec.aabb || (spec.colliderBody && spec.colliderBody._staticAabb) || null,
      hp: spec.hp || (spec.kind === 'gas_pump' ? 35 : 20),
      maxHp: spec.hp || (spec.kind === 'gas_pump' ? 35 : 20),
      mass: spec.mass || (spec.kind === 'gas_pump' ? 85 : 14),
      intact: true,
      destroyedAt: -1,
    };
    _breakableSurfaces.push(surf);
    return surf;
  }

  function detonateGasPump(surf) {
    if (!surf || !surf.intact) return false;
    surf.intact = false;
    surf.hp = 0;
    surf.destroyedAt = _simTime;
    if (surf.mesh) surf.mesh.visible = false;
    _disableStaticCollider(surf.colliderBody, surf.aabb);

    const cfg = _cfgTiers();
    const p = surf.worldPos;
    const R = cfg.gasPumpBlastRadius || 11.5;
    const maxDmg = cfg.gasPumpBlastDamage || 145;

    if (typeof fxExplosion === 'function') fxExplosion(p.x, p.y + 0.6, p.z);
    if (typeof fxDebris === 'function') fxDebris(p.x, p.y + 0.5, p.z, 0x3b3834, 18);
    if (typeof audioExplode === 'function') audioExplode();
    if (typeof awardTkXp === 'function') awardTkXp(55);
    const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 99;
    if (typeof shakeCamera === 'function') shakeCamera(Math.min(0.85, 42 / Math.max(4, pd)));
    if (typeof stealthEmitNoise === 'function') stealthEmitNoise(p.x, p.y, p.z, 32, 400, {});
    if (typeof enemyBlastFear === 'function') enemyBlastFear(p.x, p.y, p.z, R * 1.4);

    // Push loose props
    if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
      for (let i = 0; i < propBodies.length; i++) {
        const other = propBodies[i];
        if (!other || other.dead || !other.body) continue;
        const dx = other.body.position.x - p.x, dy = other.body.position.y - p.y, dz = other.body.position.z - p.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < R && d > 0.01) {
          const f = (1 - d / R) * 38;
          other.body.wakeUp();
          other.body.velocity.x += (dx / d) * f;
          other.body.velocity.y += (dy / d) * f + 5.5;
          other.body.velocity.z += (dz / d) * f;
        }
      }
    }
    // Damage enemies
    if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
      for (let i = 0; i < enemies.length; i++) {
        const en = enemies[i];
        if (!en || en.dead || !en.body) continue;
        const ep = en.body.position;
        const dx = ep.x - p.x, dy = ep.y - p.y, dz = ep.z - p.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < R && typeof damageEnemy === 'function') {
          const f = Math.max(0.25, 1 - d / R);
          if (typeof enemyPush === 'function') {
            enemyPush(en, (dx / (d + 0.01)) * 14 * f, Math.max(4, 8 * f), (dz / (d + 0.01)) * 14 * f, maxDmg * f, p);
          } else {
            damageEnemy(en, maxDmg * f, p);
          }
        }
      }
    }
    // Damage / explode nearby cars
    if (typeof cars !== 'undefined' && Array.isArray(cars)) {
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (!c || c.dead || !c.body) continue;
        const cp = c.body.position;
        const d = Math.hypot(cp.x - p.x, cp.y - p.y, cp.z - p.z);
        if (d < R && typeof damageCar === 'function') {
          damageCar(c, maxDmg * 1.9 * Math.max(0.35, 1 - d / R), p);
        }
      }
    }
    // Damage player if too close
    if (pd < R && typeof damagePlayer === 'function') {
      damagePlayer(28 * Math.max(0, 1 - pd / R), 'explosion', p.x, p.z);
    }
    // Blast nearby canopy supports so gas-pump chain reactions topple the station canopy!
    for (let i = 0; i < _supportStructures.length; i++) {
      const st = _supportStructures[i];
      if (st.collapsed) continue;
      for (let j = 0; j < st.supports.length; j++) {
        const sup = st.supports[j];
        if (!sup.intact) continue;
        if (_distXZ(sup.worldPos, p) <= R * 0.85) {
          damageSupport(st, sup, 90, p, new THREE.Vector3(sup.worldPos.x - p.x, 0, sup.worldPos.z - p.z));
        }
      }
    }
    // Queue staggered chain detonation on adjacent gas pumps
    for (let i = 0; i < _breakableSurfaces.length; i++) {
      const other = _breakableSurfaces[i];
      if (other === surf || !other.intact) continue;
      const d = _distXZ(other.worldPos, p);
      if (d <= R * 0.92) {
        if (other.kind === 'gas_pump') {
          _pendingPumpChains.push({ surf: other, delay: 0.18 + Math.random() * 0.14 });
        } else {
          damageBreakableSurface(other, 999, p, null);
        }
      }
    }
    return true;
  }

  function damageBreakableSurface(surf, dmg, hitPt, impulseDir) {
    if (!surf || !surf.intact) return false;
    surf.hp -= Math.max(1, dmg || 30);
    if (hitPt && typeof fxSparks === 'function') fxSparks(hitPt.x, hitPt.y, hitPt.z);
    if (surf.hp > 0) return false;

    if (surf.kind === 'gas_pump') {
      return detonateGasPump(surf);
    }
    surf.intact = false;
    surf.hp = 0;
    surf.destroyedAt = _simTime;
    if (surf.mesh) surf.mesh.visible = false;
    _disableStaticCollider(surf.colliderBody, surf.aabb);

    const p = hitPt || surf.worldPos;
    const col = surf.kind === 'glass' ? 0xaed4e6 : (surf.kind === 'fence' ? 0x7b6a56 : 0x8a8275);
    if (typeof fxDebris === 'function') fxDebris(p.x, p.y, p.z, col, surf.kind === 'glass' ? 14 : 10);
    if (typeof audioImpact === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 8;
      audioImpact(12, surf.mass, pd);
    }
    if (typeof stealthEmitNoise === 'function') stealthEmitNoise(p.x, p.y, p.z, 12, surf.mass, {});
    if (typeof awardTkXp === 'function') awardTkXp(10);
    return true;
  }

  function restoreBreakableSurface(surf) {
    if (!surf) return;
    surf.intact = true;
    surf.hp = surf.maxHp;
    surf.destroyedAt = -1;
    if (surf.mesh) surf.mesh.visible = true;
    _restoreStaticCollider(surf.colliderBody, surf.aabb);
  }

  // =========================================================================
  // 4. BREAKABLE TREES (INSTANCED POOLS + HERO HAT TREE PROTECTION)
  // =========================================================================
  function registerBreakableTreePool(poolId, trunkIM, canopyIM, entries) {
    if (!poolId || !entries || !entries.length) return null;
    // Replace if poolId re-registers on resetWorld
    for (let i = _treePools.length - 1; i >= 0; i--) {
      if (_treePools[i].poolId === poolId) _treePools.splice(i, 1);
    }
    const normEntries = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const sc = e.sc || 1.0;
      const r = 0.42 * sc;
      const hh = 2.4 * sc;
      const ey = e.y || 0;
      normEntries.push({
        idx: e.idx !== undefined ? e.idx : i,
        x: e.x, y: ey, z: e.z,
        sc,
        pos: new THREE.Vector3(e.x, ey + hh, e.z),
        quat: new THREE.Quaternion(),
        dims: [r * 2, hh * 2, r * 2],
        matrix: e.matrix ? e.matrix.clone() : new THREE.Matrix4().makeTranslation(e.x, ey, e.z),
        colliderBody: e.colliderBody || null,
        aabb: e.aabb || (e.colliderBody && e.colliderBody._staticAabb) || null,
        mass: e.mass || 210,
        intact: true,
        destroyedAt: -1,
        stumpMesh: null,
        felledRec: null,
      });
    }
    const pool = { poolId, trunkIM, canopyIM, entries: normEntries };
    _treePools.push(pool);
    return pool;
  }

  function registerBreakableHeroTree(spec) {
    if (!spec || !spec.id) return null;
    for (let i = _heroTrees.length - 1; i >= 0; i--) {
      if (_heroTrees[i].id === spec.id) _heroTrees.splice(i, 1);
    }
    const hx = spec.x || 0;
    const hy = spec.y || 0;
    const hz = spec.z || 0;
    const hr = spec.radius || 0.6;
    const hh = spec.height || 8.0;
    const hero = {
      id: spec.id,
      group: spec.group || null,
      x: hx,
      y: hy,
      z: hz,
      pos: new THREE.Vector3(hx, hy + hh * 0.42, hz),
      quat: new THREE.Quaternion(),
      dims: [hr * 2, hh * 0.84, hr * 2],
      radius: hr,
      height: hh,
      mass: spec.mass || 240,
      isProtected: typeof spec.isProtected === 'function' ? spec.isProtected : () => false,
      onFell: typeof spec.onFell === 'function' ? spec.onFell : null,
      onRestore: typeof spec.onRestore === 'function' ? spec.onRestore : null,
      colliderBody: spec.colliderBody || null,
      aabb: spec.aabb || (spec.colliderBody && spec.colliderBody._staticAabb) || null,
      intact: true,
      destroyedAt: -1,
      stumpMesh: null,
      felledRec: null,
    };
    _heroTrees.push(hero);
    return hero;
  }

  function _canPlayerBreakTree(opts) {
    const cfg = _cfgTiers();
    if (opts && opts.fromImpact) {
      return (opts.momentum || 0) >= (cfg.treeBreakMinMomentum || 900);
    }
    if (opts && opts.force) return true;
    const lv = (typeof prog !== 'undefined' && prog && Number.isFinite(prog.level)) ? prog.level : 1;
    if (lv >= (cfg.treeBreakMinLevel || 7)) return true;
    if (typeof tkMaxMass === 'function' && tkMaxMass() >= (cfg.treeBreakMinMass || 180)) return true;
    return false;
  }

  function _spawnFallingPine(x, y, z, sc, mass, pushDir) {
    const root = _ensureFxRoot();
    const mats = _ensureSharedAssets();
    if (!root || !mats) return { stumpMesh: null, felledRec: null };

    // Grounded snapped stump
    const stump = new THREE.Mesh(_stumpGeo, mats.bark);
    stump.position.set(x, y - 0.05, z);
    stump.scale.set(sc, sc, sc);
    stump.castShadow = true;
    stump.receiveShadow = true;
    root.add(stump);

    // Falling trunk + foliage group
    const fallGroup = new THREE.Group();
    const logH = 5.4 * sc;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.14 * sc, 0.25 * sc, logH, 7), mats.bark);
    trunk.castShadow = true;
    fallGroup.add(trunk);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.75 * sc, 4.2 * sc, 7), mats.pine);
    cone.position.y = logH * 0.34;
    cone.castShadow = true;
    fallGroup.add(cone);
    fallGroup.position.set(x, y + 0.72 * sc + logH * 0.5, z);
    root.add(fallGroup);

    let felledRec = null;
    if (typeof CANNON !== 'undefined' && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      _evictOldestActiveBodyIfNeeded();
      const body = new CANNON.Body({ mass: mass || 210 });
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.32 * sc, logH * 0.48, 0.32 * sc)));
      body.position.set(fallGroup.position.x, fallGroup.position.y, fallGroup.position.z);
      const dx = pushDir ? pushDir.x : 1;
      const dz = pushDir ? pushDir.z : 0.2;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len, uz = dz / len;
      body.velocity.set(ux * 3.8, 1.4, uz * 3.8);
      // Tip cleanly away from push direction
      body.angularVelocity.set(uz * 2.2, 0.2, -ux * 2.2);
      body.allowSleep = true;
      body.linearDamping = 0.22;
      body.angularDamping = 0.32;
      body.__crushMass = mass || 210;
      PHYS_WORLD.addBody(body);

      felledRec = {
        kind: 'tree',
        body,
        mesh: fallGroup,
        tempMesh: fallGroup,
        mass: mass || 210,
        age: 0,
        settleT: 0,
        isStruct: true,
      };
      _activeBodies.push(felledRec);
    } else {
      fallGroup.position.set(x + 2.2, y + 0.45, z);
      fallGroup.rotation.z = Math.PI * 0.48;
      felledRec = { kind: 'tree', body: null, mesh: fallGroup, tempMesh: fallGroup, mass: mass || 210, age: 0, settleT: 10 };
    }
    return { stumpMesh: stump, felledRec };
  }

  function tryBreakTree(target, opts) {
    if (!target) return { broken: false, reason: 'invalid' };
    const cfg = _cfgTiers();
    const isHero = !!target.hero;
    const item = isHero ? target.hero : target.entry;
    if (!item || !item.intact) return { broken: false, reason: 'already_broken' };

    // Protect Older Neighbor's hat tree until hat is retrieved/returned!
    if (isHero && item.isProtected && item.isProtected()) {
      if (!opts || !opts.silent) {
        if (typeof audioDenied === 'function') audioDenied();
        if (typeof uiToast === 'function') uiToast('PROTECTED', 'Pull the hat down before toppling this pine');
      }
      return { broken: false, reason: 'protected' };
    }

    if (!_canPlayerBreakTree(opts)) {
      const reqLv = cfg.treeBreakMinLevel || 7;
      return { broken: false, reason: 'too_heavy', reqLevel: reqLv };
    }

    item.intact = false;
    item.destroyedAt = _simTime;
    _disableStaticCollider(item.colliderBody, item.aabb);

    const pushDir = (opts && opts.pushDir) || null;
    if (isHero) {
      if (item.group) item.group.visible = false;
      if (item.onFell) item.onFell();
      const sp = _spawnFallingPine(item.x, item.y, item.z, 1.15, item.mass, pushDir);
      item.stumpMesh = sp.stumpMesh;
      item.felledRec = sp.felledRec;
    } else if (target.pool) {
      const p = target.pool;
      if (p.trunkIM) {
        p.trunkIM.setMatrixAt(item.idx, _hideM);
        p.trunkIM.instanceMatrix.needsUpdate = true;
      }
      if (p.canopyIM) {
        p.canopyIM.setMatrixAt(item.idx, _hideM);
        p.canopyIM.instanceMatrix.needsUpdate = true;
      }
      const sp = _spawnFallingPine(item.x, item.y, item.z, item.sc, item.mass, pushDir);
      item.stumpMesh = sp.stumpMesh;
      item.felledRec = sp.felledRec;
    }

    if (typeof fxDebris === 'function') fxDebris(item.x, item.y + 1.8, item.z, 0x4b3b2a, 14);
    if (typeof audioImpact === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(item.x, item.y + 1.5, item.z) : 8;
      audioImpact(16, item.mass || 210, pd);
    }
    if (typeof stealthEmitNoise === 'function') stealthEmitNoise(item.x, item.y + 1.2, item.z, 15, item.mass || 210, {});
    if (typeof awardTkXp === 'function') awardTkXp(25);
    return { broken: true, reason: 'snapped' };
  }

  function _restoreTreeItem(item, pool) {
    if (!item) return;
    if (item.stumpMesh && item.stumpMesh.parent) {
      item.stumpMesh.parent.remove(item.stumpMesh);
    }
    item.stumpMesh = null;
    if (item.felledRec) {
      const idx = _activeBodies.indexOf(item.felledRec);
      if (idx >= 0) _activeBodies.splice(idx, 1);
      _cleanupActiveBody(item.felledRec, true);
      item.felledRec = null;
    }
    item.intact = true;
    item.destroyedAt = -1;
    _restoreStaticCollider(item.colliderBody, item.aabb);
    if (pool) {
      if (pool.trunkIM) {
        pool.trunkIM.setMatrixAt(item.idx, item.matrix);
        pool.trunkIM.instanceMatrix.needsUpdate = true;
      }
      if (pool.canopyIM) {
        pool.canopyIM.setMatrixAt(item.idx, item.matrix);
        pool.canopyIM.instanceMatrix.needsUpdate = true;
      }
    } else {
      if (item.group) item.group.visible = true;
      if (item.onRestore) item.onRestore();
    }
  }

  // =========================================================================
  // 5. FAST ANALYTICAL RAYCAST & HEAVY IMPACT ROUTER
  // =========================================================================
  function raycastDestructionTarget(origin, dir, maxDist) {
    const lim = maxDist || 40;
    let best = null;

    // 1. Load-bearing support columns
    for (let i = 0; i < _supportStructures.length; i++) {
      const st = _supportStructures[i];
      if (st.collapsed) continue;
      for (let j = 0; j < st.supports.length; j++) {
        const sup = st.supports[j];
        if (!sup.intact) continue;
        const h = _raycastYawBox(
          origin, dir, best ? best.dist : lim,
          sup.worldPos.x, sup.worldPos.y, sup.worldPos.z,
          sup.halfExtents.x + 0.12, sup.halfExtents.y, sup.halfExtents.z + 0.12,
          sup.yaw
        );
        if (h) {
          best = {
            kind: 'support_col',
            rec: { st, sup, pos: sup.pos || sup.worldPos, quat: sup.quat, dims: sup.dims },
            dims: sup.dims,
            pos: sup.pos || sup.worldPos,
            quat: sup.quat,
            point: h.point,
            normal: h.normal,
            dist: h.dist,
            mass: sup.mass,
            body: sup.colliderBody,
            label: st.label + ' support',
          };
        }
      }
    }

    // 2. Breakable surfaces & explosive gas pumps
    for (let i = 0; i < _breakableSurfaces.length; i++) {
      const surf = _breakableSurfaces[i];
      if (!surf.intact) continue;
      const h = _raycastYawBox(
        origin, dir, best ? best.dist : lim,
        surf.worldPos.x, surf.worldPos.y, surf.worldPos.z,
        surf.halfExtents.x + 0.10, surf.halfExtents.y + 0.08, surf.halfExtents.z + 0.10,
        surf.yaw
      );
      if (h) {
        best = {
          kind: 'destruct_surface',
          rec: surf,
          dims: surf.dims,
          pos: surf.pos || surf.worldPos,
          quat: surf.quat,
          point: h.point,
          normal: h.normal,
          dist: h.dist,
          mass: surf.mass,
          body: surf.colliderBody,
          label: surf.label,
        };
      }
    }

    // 3. Hero trees (hat tree) & instanced pine pools
    for (let i = 0; i < _heroTrees.length; i++) {
      const hero = _heroTrees[i];
      if (!hero.intact) continue;
      const h = _raycastYawBox(
        origin, dir, best ? best.dist : lim,
        hero.x, hero.y + hero.height * 0.42, hero.z,
        hero.radius + 0.18, hero.height * 0.42, hero.radius + 0.18, 0
      );
      if (h) {
        best = {
          kind: 'breakable_tree',
          rec: { hero, pool: null, entry: null, pos: hero.pos, quat: hero.quat, dims: hero.dims },
          dims: hero.dims,
          pos: hero.pos,
          quat: hero.quat,
          point: h.point,
          normal: h.normal,
          dist: h.dist,
          mass: hero.mass,
          body: hero.colliderBody,
          label: 'Pine Tree',
        };
      }
    }
    for (let pi = 0; pi < _treePools.length; pi++) {
      const pool = _treePools[pi];
      const list = pool.entries;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e.intact) continue;
        // Quick XZ distance cull before OBB raycast
        const dx = e.x - origin.x, dz = e.z - origin.z;
        const maxD = best ? best.dist : lim;
        if (dx * dx + dz * dz > (maxD + 4) * (maxD + 4)) continue;
        const r = 0.42 * e.sc;
        const hh = 2.4 * e.sc;
        const h = _raycastYawBox(origin, dir, maxD, e.x, e.y + hh, e.z, r, hh, r, 0);
        if (h) {
          best = {
            kind: 'breakable_tree',
            rec: { hero: null, pool, entry: e, pos: e.pos, quat: e.quat, dims: e.dims },
            dims: e.dims,
            pos: e.pos,
            quat: e.quat,
            point: h.point,
            normal: h.normal,
            dist: h.dist,
            mass: e.mass,
            body: e.colliderBody,
            label: 'Pine Tree',
          };
        }
      }
    }

    return best;
  }

  function notifyHeavyImpactAt(pos, momentum, mass, speed, opts) {
    if (!pos || !Number.isFinite(pos.x + pos.z)) return false;
    const o = opts || {};
    const rad = o.radius || Math.min(8.5, 2.2 + Math.sqrt(Math.max(10, mass || 10)) * 0.16);
    const mom = Number.isFinite(momentum) ? momentum : ((mass || 1) * (speed || 0));
    const dmg = o.damage || Math.max(20, mom * 0.12);
    let anyHit = false;

    // 1. Damage breakable surfaces / detonate gas pumps
    for (let i = 0; i < _breakableSurfaces.length; i++) {
      const surf = _breakableSurfaces[i];
      if (!surf.intact) continue;
      const d = _distXZ(surf.worldPos, pos);
      if (d <= rad + Math.max(surf.halfExtents.x, surf.halfExtents.z)) {
        if (surf.kind === 'gas_pump' && (mom >= 18 || dmg >= 28 || o.explosive)) {
          if (detonateGasPump(surf)) anyHit = true;
        } else if (dmg >= 14) {
          if (damageBreakableSurface(surf, dmg, pos, o.dir)) anyHit = true;
        }
      }
    }

    // 2. Damage load-bearing supports
    if (mom >= 45 || dmg >= 35 || o.explosive) {
      for (let i = 0; i < _supportStructures.length; i++) {
        const st = _supportStructures[i];
        if (st.collapsed) continue;
        for (let j = 0; j < st.supports.length; j++) {
          const sup = st.supports[j];
          if (!sup.intact) continue;
          if (_distXZ(sup.worldPos, pos) <= rad + 1.0) {
            if (damageSupport(st, sup, dmg, pos, o.dir)) anyHit = true;
          }
        }
      }
    }

    // 3. Snap trees on heavy vehicle/slab/debris-ball momentum
    const minMom = _cfgTiers().treeBreakMinMomentum || 900;
    if (mom >= minMom || o.explosive) {
      for (let i = 0; i < _heroTrees.length; i++) {
        const hero = _heroTrees[i];
        if (!hero.intact) continue;
        if (_distXZ(hero, pos) <= rad + 1.4) {
          const r = tryBreakTree({ hero }, { fromImpact: true, momentum: Math.max(mom, minMom), pushDir: o.dir, silent: true });
          if (r.broken) anyHit = true;
        }
      }
      for (let pi = 0; pi < _treePools.length; pi++) {
        const pool = _treePools[pi];
        for (let i = 0; i < pool.entries.length; i++) {
          const e = pool.entries[i];
          if (!e.intact) continue;
          if (_distXZ(e, pos) <= rad + 1.2) {
            const r = tryBreakTree({ pool, entry: e }, { fromImpact: true, momentum: Math.max(mom, minMom), pushDir: o.dir, silent: true });
            if (r.broken) anyHit = true;
          }
        }
      }
    }

    // 4. Story-protected landmarks: surface havoc only (intact shell)
    if (mom >= 18 || dmg >= 18 || o.explosive) {
      for (let i = 0; i < _storyZones.length; i++) {
        const z = _storyZones[i];
        const dx = Math.abs(pos.x - z.x), dz = Math.abs(pos.z - z.z);
        if (dx <= z.hx + rad + 1.2 && dz <= z.hz + rad + 1.2) {
          triggerStorySurfaceHavoc(z, pos, Math.max(12, speed || 14), o.normal);
          anyHit = true;
        }
      }
    }

    return anyHit;
  }

  // =========================================================================
  // 6. OFF-SCREEN + TIME-BASED REPAIR & RUNTIME UPDATE
  // =========================================================================
  function runOffscreenRepairPass(nowSec, playerPosOverride, opts) {
    const cfg = _cfgRepair();
    const minTime = (opts && opts.minTimeSec !== undefined) ? opts.minTimeSec : cfg.minTimeSec;
    const minDist = (opts && opts.minPlayerDist !== undefined) ? opts.minPlayerDist : cfg.minPlayerDist;
    const maxRep = (opts && opts.maxRepairsPerTick !== undefined) ? opts.maxRepairsPerTick : cfg.maxRepairsPerTick;
    const pPos = playerPosOverride || _playerPos();
    if (!pPos) return 0;

    let repaired = 0;
    const eligible = (destroyedAt, wx, wz) => {
      if (destroyedAt < 0) return false;
      if ((nowSec - destroyedAt) < minTime) return false;
      return Math.hypot(pPos.x - wx, pPos.z - wz) >= minDist;
    };

    // 1. Collapsed support structures
    for (let i = 0; i < _supportStructures.length && repaired < maxRep; i++) {
      const st = _supportStructures[i];
      if (st.destroyedAt >= 0 && eligible(st.destroyedAt, st.roofInitPos.x, st.roofInitPos.z)) {
        restoreSupportStructure(st);
        repaired++;
      }
    }

    // 2. Breakable surfaces & gas pumps
    for (let i = 0; i < _breakableSurfaces.length && repaired < maxRep; i++) {
      const surf = _breakableSurfaces[i];
      if (!surf.intact && eligible(surf.destroyedAt, surf.worldPos.x, surf.worldPos.z)) {
        restoreBreakableSurface(surf);
        repaired++;
      }
    }

    // 3. Story-protected surface havoc decals
    for (let i = 0; i < _storyZones.length && repaired < maxRep; i++) {
      const z = _storyZones[i];
      if (z.havocCount > 0 && eligible(z.destroyedAt, z.x, z.z)) {
        _restoreStoryZone(z);
        repaired++;
      }
    }

    // 4. Felled hero & instanced trees
    for (let i = 0; i < _heroTrees.length && repaired < maxRep; i++) {
      const h = _heroTrees[i];
      if (!h.intact && eligible(h.destroyedAt, h.x, h.z)) {
        _restoreTreeItem(h, null);
        repaired++;
      }
    }
    for (let pi = 0; pi < _treePools.length && repaired < maxRep; pi++) {
      const pool = _treePools[pi];
      for (let i = 0; i < pool.entries.length && repaired < maxRep; i++) {
        const e = pool.entries[i];
        if (!e.intact && eligible(e.destroyedAt, e.x, e.z)) {
          _restoreTreeItem(e, pool);
          repaired++;
        }
      }
    }

    // 5. Damaged Band 4 + brutalist city STRUCTURAL_ASSEMBLIES
    if (repaired < maxRep && typeof STRUCTURAL_ASSEMBLIES !== 'undefined' &&
        STRUCTURAL_ASSEMBLIES && typeof STRUCTURAL_ASSEMBLIES.getDamagedAssemblies === 'function' &&
        typeof STRUCTURAL_ASSEMBLIES.restoreAssembly === 'function') {
      const damaged = STRUCTURAL_ASSEMBLIES.getDamagedAssemblies();
      for (let i = 0; i < damaged.length && repaired < maxRep; i++) {
        const asm = damaged[i];
        if (!asm || !asm.building) continue;
        if (eligible(asm.destroyedAt, asm.building.x, asm.building.z)) {
          STRUCTURAL_ASSEMBLIES.restoreAssembly(asm);
          repaired++;
        }
      }
    }

    return repaired;
  }

  function updateDestructionTiers(dt, simTimeArg) {
    const step = Math.min(0.1, Math.max(0, dt || 0));
    _simTime = (typeof simTimeArg === 'number' && Number.isFinite(simTimeArg)) ? simTimeArg : (_simTime + step);

    // Process staggered gas pump chain detonations
    for (let i = _pendingPumpChains.length - 1; i >= 0; i--) {
      const pc = _pendingPumpChains[i];
      pc.delay -= step;
      if (pc.delay <= 0) {
        _pendingPumpChains.splice(i, 1);
        if (pc.surf && pc.surf.intact) detonateGasPump(pc.surf);
      }
    }

    // Sync active falling roofs / posts / felled trees & apply bounded heavy crush sweep
    for (let i = _activeBodies.length - 1; i >= 0; i--) {
      const rec = _activeBodies[i];
      rec.age += step;
      const b = rec.body;
      if (!b) continue;
      if (!b.position || !Number.isFinite(b.position.x + b.position.y + b.position.z)) {
        _activeBodies.splice(i, 1);
        _cleanupActiveBody(rec, !!rec.tempMesh);
        continue;
      }
      if (rec.mesh) {
        rec.mesh.position.set(b.position.x, b.position.y, b.position.z);
        rec.mesh.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      }
      const vx = (b.velocity && Number.isFinite(b.velocity.x)) ? b.velocity.x : 0;
      const vy = (b.velocity && Number.isFinite(b.velocity.y)) ? b.velocity.y : 0;
      const vz = (b.velocity && Number.isFinite(b.velocity.z)) ? b.velocity.z : 0;
      const spd = Math.hypot(vx, vy, vz);
      if (rec.isStruct && rec.crushActive) {
        const windowExpired = (typeof rec.crushWindowEnd === 'number') && _simTime > rec.crushWindowEnd;
        const settled = rec.age > 0.25 && spd < 0.65;
        if (windowExpired || settled) {
          rec.crushActive = false;
          rec.hitGround = true;
          b.__crushDisabled = true;
        } else if (spd > 1.0 && Number.isFinite(rec.hx + rec.hy + rec.hz) && typeof sweepHeavyCrush === 'function') {
          sweepHeavyCrush(b, rec.hx, rec.hy, rec.hz, {
            mass: rec.mass,
            isStruct: true,
            isHeavy: true,
            falling: vy < -0.5,
            overhead: vy < -0.25 && !rec.hitGround,
          });
        }
      }
      if (spd < 0.25 && rec.age > 1.2) {
        rec.settleT += step;
        if (rec.settleT >= 3.2) {
          rec.crushActive = false;
          rec.hitGround = true;
          b.__crushDisabled = true;
          b.__structuralChunk = false;
          // Freeze visual at resting pose and release Cannon body so idle physics cost stays 0
          if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
            try { PHYS_WORLD.removeBody(b); } catch (_) {}
          }
          rec.body = null;
          _activeBodies.splice(i, 1);
        }
      } else {
        rec.settleT = 0;
      }
    }

    // Throttled off-screen repair pass
    const cfg = _cfgRepair();
    _repairAccum += step;
    if (_repairAccum >= (cfg.checkIntervalSec || 2.0)) {
      _repairAccum = 0;
      runOffscreenRepairPass(_simTime, null, null);
    }
  }

  function resetDestructionTiers() {
    for (let i = 0; i < _supportStructures.length; i++) restoreSupportStructure(_supportStructures[i]);
    for (let i = 0; i < _breakableSurfaces.length; i++) restoreBreakableSurface(_breakableSurfaces[i]);
    for (let i = 0; i < _storyZones.length; i++) _restoreStoryZone(_storyZones[i]);
    for (let i = 0; i < _heroTrees.length; i++) _restoreTreeItem(_heroTrees[i], null);
    for (let pi = 0; pi < _treePools.length; pi++) {
      const pool = _treePools[pi];
      for (let i = 0; i < pool.entries.length; i++) _restoreTreeItem(pool.entries[i], pool);
    }
    while (_activeBodies.length) {
      _cleanupActiveBody(_activeBodies.pop(), true);
    }
    _pendingPumpChains.length = 0;
    _repairAccum = 0;
  }

  function disposeDestructionTiers() {
    resetDestructionTiers();
    _supportStructures.length = 0;
    _breakableSurfaces.length = 0;
    _storyZones.length = 0;
    _treePools.length = 0;
    _heroTrees.length = 0;
    if (_fxRoot && _fxRoot.parent) {
      _fxRoot.parent.remove(_fxRoot);
      _fxRoot = null;
    }
  }

  const api = {
    getParcelDestructionTier,
    registerStoryProtectedZone,
    triggerStorySurfaceHavoc,
    registerSupportStructure,
    damageSupport,
    collapseSupportStructure,
    restoreSupportStructure,
    registerBreakableSurface,
    damageBreakableSurface,
    detonateGasPump,
    restoreBreakableSurface,
    registerBreakableTreePool,
    registerBreakableHeroTree,
    tryBreakTree,
    raycastDestructionTarget,
    notifyHeavyImpactAt,
    runOffscreenRepairPass,
    update: updateDestructionTiers,
    reset: resetDestructionTiers,
    dispose: disposeDestructionTiers,
    getState: () => ({
      simTime: _simTime,
      supportStructures: _supportStructures,
      breakableSurfaces: _breakableSurfaces,
      storyZones: _storyZones,
      treePools: _treePools,
      heroTrees: _heroTrees,
      activeBodies: _activeBodies,
    }),
  };

  global.DESTRUCTION_TIERS = api;
  global.registerSupportStructure = registerSupportStructure;
  global.registerBreakableSurface = registerBreakableSurface;
  global.registerStoryProtectedZone = registerStoryProtectedZone;
  global.registerBreakableTreePool = registerBreakableTreePool;
  global.registerBreakableHeroTree = registerBreakableHeroTree;
  global.raycastDestructionTarget = raycastDestructionTarget;
  global.notifyHeavyImpactAt = notifyHeavyImpactAt;
  global.updateDestructionTiers = updateDestructionTiers;
  global.resetDestructionTiers = resetDestructionTiers;
  global.disposeDestructionTiers = disposeDestructionTiers;

  if (typeof globalThis !== 'undefined') {
    globalThis.DESTRUCTION_TIERS = api;
    globalThis.registerSupportStructure = registerSupportStructure;
    globalThis.registerBreakableSurface = registerBreakableSurface;
    globalThis.registerStoryProtectedZone = registerStoryProtectedZone;
    globalThis.registerBreakableTreePool = registerBreakableTreePool;
    globalThis.registerBreakableHeroTree = registerBreakableHeroTree;
    globalThis.raycastDestructionTarget = raycastDestructionTarget;
    globalThis.notifyHeavyImpactAt = notifyHeavyImpactAt;
    globalThis.updateDestructionTiers = updateDestructionTiers;
    globalThis.resetDestructionTiers = resetDestructionTiers;
    globalThis.disposeDestructionTiers = disposeDestructionTiers;
  }
})(typeof window !== 'undefined' ? window : globalThis);

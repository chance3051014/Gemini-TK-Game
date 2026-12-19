// ============================================================
// tk.js — telekinesis. Raycast targeting with analytic
// line-of-sight, energy meter, grab → kinematic hold → throw.
// LMB seize/release, RMB yeet (while holding) or shove (tap).
// Scroll adjusts hold distance. Works on props AND drones.
// ============================================================
//
// FILE MAP:
//   state/tuning consts · targeting (pickTarget, LOS, dims) ·
//   grab/hold/release (seizeTarget, releaseHeld) · tether
//   (two-point transfer, throw arc helpers) · guided hurl ·
//   updateTK per-frame · HOLD power (pin objects, cluster hold)

const tk = {
  energy: TK.energyStart,
  lastUseT: -99,
  held: null,          // {kind:'prop'|'drone', rec|drone, body}
  holdDist: 8,
  target: null,        // current valid target {kind, rec|drone, point, dist, body}
  lmb: false, rmb: false,
  shockCd: 0,
  pullMode: false,   // Ctrl+RMB toggles: RMB becomes tractor pull instead of throw/shove
  heavyGrab: false,  // R toggles (or Alt+LMB): target whole building root assemblies to lift, tilt & topple
  holds: [],         // MMB pins — objects frozen in place, draining tk/sec each
  pendingThrow: 0,   // RMB hold timestamp — tap vs guided-hurl decision
  guided: [],        // active guided-hurl bodies {body, t, mass}
  tetherSrc: null,   // shift+click armed tether source candidate {kind,rec,body,point}
};

let selBox, beamLine, beamTip, tkLight, raycaster;
let arcLine, arcMarker, arcGeo;
const ARC_STEPS = 56;
const ARC_DT = 0.07; // sim-seconds per step (~3.9 s max flight)
const GUIDE_HOLD_T = 0.3;  // RMB hold that converts a hurl tap into guided flight
const GUIDE_MIN_T = 1.0;   // minimum steering time — held objects launch on the
                           // crosshair, so arrival-release would kill guidance instantly
const GUIDE_MAX_T = 3.2;   // seconds of steering before the object goes ballistic
const GUIDE_RANGE = 45;    // fallback aim distance along the view ray
// guided-hurl upgrade tiers — index by guidedTier(): steer strength
// coefficient and max guidance seconds (Infinity = undying pull)
const GUIDE_STEER = [0, 3.4, 6.0, 9.0, 20.0];  // tier4 also gets a speed pull (see updateGuided)
const GUIDE_DUR   = [0, 3.2, 5.0, 7.0, Infinity];
function guidedTier() {
  if (skillUnlocked('eternalPull')) return 4;
  if (skillUnlocked('guided3')) return 3;
  if (skillUnlocked('guided2')) return 2;
  return 1;
}
const _arcP = new THREE.Vector3();
const _arcV = new THREE.Vector3();
const _throwVel = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _holdPoint = new THREE.Vector3();
const _tmpV = new THREE.Vector3();
const _gQ = new THREE.Quaternion();
const _gV = new THREE.Vector3();
const _gE = new THREE.Vector3();
const _shapeQuat = new THREE.Quaternion();
const _grabLocalPool = new THREE.Vector3();
const _grabOriginPool = new THREE.Vector3();
const _grabCornersPool = Array.from({ length: 8 }, () => new THREE.Vector3());
const _tetherFrom = new THREE.Vector3();
const _tetherTo = new THREE.Vector3();
const _tetherCtrl = new THREE.Vector3();
const _tetherDest = new THREE.Vector3();
const _tetherRec = { t: 0, from: _tetherFrom, to: _tetherTo, ctrl: _tetherCtrl, speed: 10, dur: 1 };
const _hitObjects = [];
const _arcBoxes = [];
let _targetUpdatedAt = -99;

function _pushAll(dst, src) {
  if (!src || !src.length) return;
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}

// Restores a TK-released or unpinned rigid body to full active DYNAMIC state
// with valid mass/inertia properties and cleared sleep/settle timers so released
// or tether-dropped base/lower bodies never freeze mid-air.
function _restoreDynamicBody(b, rec, fallbackMass) {
  if (!b) return;
  // Transform & State Validation Pass: NaN / Infinity Guard
  if (b.position) {
    if (!Number.isFinite(b.position.x) || !Number.isFinite(b.position.y) || !Number.isFinite(b.position.z)) {
      if (rec && rec._lastValidPos) {
        b.position.set(rec._lastValidPos.x, rec._lastValidPos.y, rec._lastValidPos.z);
      } else {
        b.position.set(0, 1, 0);
      }
    }
  }
  if (b.quaternion) {
    if (!Number.isFinite(b.quaternion.x) || !Number.isFinite(b.quaternion.y) || !Number.isFinite(b.quaternion.z) || !Number.isFinite(b.quaternion.w) ||
        (b.quaternion.x === 0 && b.quaternion.y === 0 && b.quaternion.z === 0 && b.quaternion.w === 0)) {
      if (rec && rec._lastValidQuat) {
        b.quaternion.set(rec._lastValidQuat.x, rec._lastValidQuat.y, rec._lastValidQuat.z, rec._lastValidQuat.w);
      } else {
        b.quaternion.set(0, 0, 0, 1);
      }
    }
  }
  if (b.velocity) {
    if (!Number.isFinite(b.velocity.x) || !Number.isFinite(b.velocity.y) || !Number.isFinite(b.velocity.z)) {
      b.velocity.set(0, 0, 0);
    }
  }
  if (b.angularVelocity) {
    if (!Number.isFinite(b.angularVelocity.x) || !Number.isFinite(b.angularVelocity.y) || !Number.isFinite(b.angularVelocity.z)) {
      b.angularVelocity.set(0, 0, 0);
    }
  }

  b.type = CANNON.Body.DYNAMIC;
  if (!b.mass || b.mass <= 0) b.mass = Math.max(1, fallbackMass || 10);
  if (typeof b.updateMassProperties === 'function') b.updateMassProperties();
  b.collisionFilterGroup = 1;
  b.collisionFilterMask = -1;
  b.allowSleep = true;
  b.timeLastSleepy = 0;
  b._groundRestT = 0;
  b.sleepState = CANNON.Body.AWAKE;
  if (typeof b.wakeUp === 'function') b.wakeUp();
  if (rec) {
    if (typeof rec.settleTime === 'number') rec.settleTime = 0;
    if (rec.sleep === true) rec.sleep = false;
  }
}

// Smooth [0..1] upgrade curve from Level 1 to Level 100 so heavy grab & throw
// feel noticeably faster at high levels without spring explosion or runaway launch speeds.
function tkHeavyLevelFrac() {
  const L = (typeof prog !== 'undefined' && prog && prog.level) ? Math.max(1, Math.min(100, prog.level)) : 1;
  if (L <= 1) return 0;
  const lin = (L - 1) / 99;
  const log = Math.log1p(L - 1) / Math.log1p(99);
  return Math.min(1, 0.35 * lin + 0.65 * log);
}

// CCD & Velocity Guard for massive objects & thread saturation prevention
const TK_CCD_MASS_THRESHOLD = 85; // kg: restrict continuous collision sweeps to <= 85 kg

function tkMaxSpeedForMass(mass, isTether) {
  const m = mass || 10;
  if (m >= 1000) return 7.5;  // massive whole buildings / foundation slabs
  if (m >= 250) return 12.0;  // heavy slabs / vehicles
  if (m >= 85) return 18.0;   // heavy columns / boulders
  return isTether ? 45.0 : 35.0; // agile light props & debris
}

function tkMaxThrowSpeedForMass(mass) {
  const m = mass || 10;
  if (m >= 1000) return 8.5;
  if (m >= 250) return 14.0;
  if (m >= 85) return 22.0;
  return 55.0;
}

function tkMaxAngVelForMass(mass) {
  const m = mass || 10;
  if (m >= 1000) return 1.2;
  if (m >= 250) return 2.5;
  if (m >= 85) return 4.0;
  return 6.0;
}

// point-grip hold tuning — the seized surface point rides the hold point
// and spring+gravity torque pivots the body around it (pendulum grip)
const GRIP_TQ_SPRING = 6.5;  // spring pull contribution to grip torque
const GRIP_TQ_GRAV = 9.8;    // gravity torque — produces the natural swing
const GRIP_TQ_SCALE = 0.55;  // overall torque responsiveness
const GRIP_ANG_DAMP = 4.5;   // rotational damping /s
const GRIP_ANG_MAX = 6;      // rad/s clamp on grip spin
const GRIP_LIFT = 0.03;      // terrain margin for the lowest-corner clamp
const BUILDING_ROT_LOCK = 1.25; // m — building blocks stay perfectly aligned
                              // until pulled this far from the seize point;
                              // only then does grip torque get to pivot them
const CLUSTER_DRAIN_K = 0.02; // seismic cluster drain/XP mass factor — tonnage needs scaling

// radial-gradient sprite texture for the beam tip bloom (cached)
let _beamGlowTex = null;
function beamGlowTexture() {
  if (_beamGlowTex) return _beamGlowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(160,230,255,0.55)');
  grad.addColorStop(1, 'rgba(60,180,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  _beamGlowTex = new THREE.CanvasTexture(c);
  return _beamGlowTex;
}

// pose the volumetric beam from (x0,y0,z0) → (x1,y1,z1); rad is the
// core radius in metres (glow is ~2x wider). Children are unit
// cylinders scaled per-call, so one Group serves every beam state.
const _beamDir = new THREE.Vector3(), _beamMid = new THREE.Vector3();
const _beamQ = new THREE.Quaternion(), _beamUp = new THREE.Vector3(0, 1, 0);
function setBeam(x0, y0, z0, x1, y1, z1, rad) {
  _beamDir.set(x1 - x0, y1 - y0, z1 - z0);
  const len = _beamDir.length();
  if (len < 0.01) { beamLine.visible = false; return; }
  _beamDir.divideScalar(len);
  _beamMid.set((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
  beamLine.position.copy(_beamMid);
  beamLine.quaternion.copy(_beamQ.setFromUnitVectors(_beamUp, _beamDir));
  const t = nowSec();
  // Harmonic electrical pulse on beam radius for living energy feel
  const pulse = 1.0 + Math.sin(t * 22) * 0.07 + Math.cos(t * 37) * 0.04;
  const rEff = rad * pulse;
  beamLine.children[0].scale.set(rEff * 2.1, len, rEff * 2.1); // glow
  beamLine.children[1].scale.set(rEff, len, rEff);             // core
  beamTip.position.set(0, len * 0.5, 0);
  const ts = rEff * (14 + Math.sin(t * 18) * 3);               // pulsing bloom
  beamTip.scale.set(ts, ts, 1);
}

function initTK() {
  raycaster = new THREE.Raycaster();
  raycaster.far = TK.grabRange + 4;

  // selection wireframe box
  selBox = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: 0x66e0ff, transparent: true, opacity: 0.9 })
  );
  selBox.visible = false;
  scene.add(selBox);

  // energy beam prop → held object / tether aim — volumetric: a slim
  // bright core inside a wider soft glow, both additive so the beam
  // reads as energy rather than a wire. beamLine stays a Group so the
  // existing .visible toggles keep working; setBeam() poses it.
  {
    const beamCoreGeo = new THREE.CylinderGeometry(0.55, 1.0, 1, 10, 1, true);
    const beamGlowGeo = new THREE.CylinderGeometry(0.4, 1.9, 1, 12, 1, true);
    const beamCoreMat = new THREE.MeshBasicMaterial({
      color: 0xd8f6ff, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const beamGlowMat = new THREE.MeshBasicMaterial({
      color: 0x35b6ff, transparent: true, opacity: 0.22,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    beamLine = new THREE.Group();
    beamLine.add(
      new THREE.Mesh(beamGlowGeo, beamGlowMat),
      new THREE.Mesh(beamCoreGeo, beamCoreMat),
    );
    // bright impact bloom at the far end
    beamTip = new THREE.Sprite(new THREE.SpriteMaterial({
      map: beamGlowTexture(), color: 0x9fe8ff, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    beamTip.scale.set(0.5, 0.5, 1);
    beamLine.add(beamTip);
    beamLine.visible = false;
    beamLine.frustumCulled = false;
    beamLine.renderOrder = 990;
    scene.add(beamLine);
  }

  // RMB hurl arc prediction — dotted-looking line + landing ring
  arcGeo = new THREE.BufferGeometry();
  arcGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC_STEPS * 3), 3));
  arcLine = new THREE.Line(arcGeo, new THREE.LineDashedMaterial({
    color: 0xffd23f, transparent: true, opacity: 0.95,
    dashSize: 0.55, gapSize: 0.35,
    depthTest: false, depthWrite: false,
  }));
  arcLine.visible = false;
  arcLine.frustumCulled = false;
  arcLine.renderOrder = 999;
  scene.add(arcLine);
  arcMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.5, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false, depthWrite: false })
  );
  arcMarker.visible = false;
  arcMarker.renderOrder = 999;
  scene.add(arcMarker);

  tkLight = new THREE.PointLight(0x55ccff, 0.0, 14);
  scene.add(tkLight);

  document.addEventListener('mousedown', (e) => {
    if (document.pointerLockElement !== renderer.domElement || player.dead) return;
    if (typeof playerControlActive === 'function' && !playerControlActive()) return; // intro cutscene
    if (e.button === 0) {
      if (e.shiftKey) { tryTether(); return; }
      if (tk.held && tk.held.tether) {
        // mid-air catch — the ONLY way to cancel a tether flight is to
        // grab the flying object itself; clicking elsewhere does nothing
        const c = pickTargetCandidate(true);
        if (c && c.kind === tk.held.kind && c.rec === tk.held.rec && c.drone === tk.held.drone) {
          tk.held.tether = null;
          tk.lmb = true; // release throws it, same as any held object
        }
        return;
      }
      if (!e.altKey && !tk.held && !tk.heavyGrab &&
          typeof fpWeaponCanFireOnLMB === 'function' && fpWeaponCanFireOnLMB()) {
        if (typeof fpTriggerWeaponAttack === 'function') fpTriggerWeaponAttack();
        return;
      }
      tk.lmb = true; tryGrab(e.altKey);
    }
    if (e.button === 1) { e.preventDefault(); tryToggleHold(); }
    if (e.button === 2) {
      tk.rmb = true;
      // each RMB verb is a skill-tree node — locked powers deny with a hint
      if (tk.pullMode) {
        if (!skillUnlocked('pull')) denySkill('pull');
        // pull mode: reel held objects in, else gravity well at the aim point
        else if (tk.held) releaseHeldReel();
        else tryTractor();
      } else if (tk.held) {
        const isHeavyHold = tk.held.kind === 'struct_root' || tk.held.kind === 'heavy_group';
        if (isHeavyHold) {
          releaseHeldThrow();
        } else if (skillUnlocked('hurl')) {
          // Guided Hurl defers the throw — a quick release is a normal
          // hurl; holding past GUIDE_HOLD_T fires a homing throw
          if (skillUnlocked('guided')) tk.pendingThrow = nowSec();
          else releaseHeldThrow();
        }
        else denySkill('hurl');
      } else {
        if (skillUnlocked('shove')) tryShove();
        else denySkill('shove');
      }
    }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button === 0 && tk.lmb) { tk.lmb = false; if (tk.held) releaseHeld(TK.throwBoost); }
    if (e.button === 2) {
      tk.rmb = false;
      // released before the hold threshold — a tap throws normally;
      // a held RMB already fired guided from updateTK
      if (tk.pendingThrow > 0) {
        tk.pendingThrow = 0;
        if (tk.held && skillUnlocked('hurl')) releaseHeldThrow();
      }
    }
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('wheel', (e) => {
    if (document.pointerLockElement !== renderer.domElement) return;
    const maxD = Math.min(TK.holdRangeMax, tkRangeMax());
    tk.holdDist = Math.max(TK.holdRangeMin, Math.min(maxD, tk.holdDist - Math.sign(e.deltaY) * 1.2));
  }, { passive: true });

  loadProgress(); // restore TK mastery from localStorage
  tk.energy = tkEnergyStart();

  // Ctrl alone toggles pull mode — tap once, no modifier held while playing;
  // R toggles heavy whole-building root grab mode (lift, tilt & topple entire modular structures)
  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (document.pointerLockElement !== renderer.domElement) return;
    if (e.code === 'KeyR') {
      tk.heavyGrab = !tk.heavyGrab;
      audioUi();
      if (typeof uiToast === 'function') {
        uiToast(
          tk.heavyGrab ? 'HEAVY GRAB (10m)' : 'PIECE GRAB',
          tk.heavyGrab ? '10m radius · troops, vehicles, objects & buildings' : 'single target · troops, props, columns, slabs & debris'
        );
      }
      return;
    }
    if (e.code !== 'ControlLeft' && e.code !== 'ControlRight') return;
    if (!tk.pullMode && !skillUnlocked('pull')) { denySkill('pull'); return; }
    tk.pullMode = !tk.pullMode;
    audioUi();
  });
}

// ---------- targeting ----------
let _targetTick = 0;
// Synchronous aim pick — the same raycast/candidate logic updateTarget
// runs at ~30 Hz, but callable on demand (tether clicks, mid-air catch).
// includeHeld lets the pick see the currently held body (tether catch).
function pickTargetCandidate(includeHeld) {
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  raycaster.set(_camPos, _camDir);
  const range = tkRangeMax();          // mastery extends reach: 15m + 3m/level
  raycaster.far = range + 4;

  // Fast analytic tree/rock/bush sphere raycast first — skip raycasting the
  // massive 3,000-instance treeLeaf/branch/twig meshes unless a tree is actually
  // near the aim ray (eliminates 5-207ms CPU spikes on empty/street aim).
  const nh = typeof natureRaycast === 'function' ? natureRaycast(_camPos, _camDir, range + 3) : null;
  const nearTree = !!(nh && nh.rec && nh.rec.kind === 'tree');

  _hitObjects.length = 0;
  _pushAll(_hitObjects, propHitMeshes());
  _pushAll(_hitObjects, droneHitMeshes());
  if (typeof enemyHitMeshes === 'function') _pushAll(_hitObjects, enemyHitMeshes());
  if (typeof lampHitMeshes === 'function') _pushAll(_hitObjects, lampHitMeshes());
  if (typeof axeHitMeshes === 'function') _pushAll(_hitObjects, axeHitMeshes());
  if (typeof hutHitMeshes === 'function') _pushAll(_hitObjects, hutHitMeshes());
  if (nearTree && typeof naturePartHitMeshes === 'function') _pushAll(_hitObjects, naturePartHitMeshes());
  if (typeof buildingHitMeshes === 'function') _pushAll(_hitObjects, buildingHitMeshes(_camPos, range + 4));
  if (typeof sentryHitMeshes === 'function') _pushAll(_hitObjects, sentryHitMeshes());
  if (typeof carHitMeshes === 'function') _pushAll(_hitObjects, carHitMeshes());
  if (typeof microDynHitMeshes === 'function') _pushAll(_hitObjects, microDynHitMeshes());
  if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.shardHitMeshes) _pushAll(_hitObjects, VORONOI_FRACTURE.shardHitMeshes());
  if (typeof siteHitMeshes === 'function') _pushAll(_hitObjects, siteHitMeshes());
  const hits = raycaster.intersectObjects(_hitObjects, false);
  const candidates = [];
  let sawPreciseBuilding = false;
  for (const h of hits) {
    if (h.distance > range) continue;
    let kind = null, rec = null, drone = null, prop = null;
    const env = h.object.userData && h.object.userData.env;
    if (env && env.tk) {
      kind = 'site'; rec = env;
    } else if (h.instanceId !== undefined) {
      const bb = typeof buildingBlockFromHit === 'function' ? buildingBlockFromHit(h.object, h.instanceId) : null;
      if (bb && bb.state !== 'dead') { kind = 'building'; rec = bb; sawPreciseBuilding = true; }
      else {
        prop = propFromHit(h.object, h.instanceId);
        if (prop && !prop.dead && !(typeof invIsHeldProp === 'function' && invIsHeldProp(prop))) { kind = 'prop'; rec = prop; }
        else {
          const tp = typeof treePartFromHit === 'function' ? treePartFromHit(h.object, h.instanceId) : null;
          if (tp && tp.trunk) { kind = 'nature'; rec = tp.nature; }
          else if (tp) { kind = 'treepart'; rec = tp; }
        }
      }
    } else {
      // the warlord's axe resolves before the boss himself — it's a
      // separate TK object riding in his hand
      const ht = h.object.userData.hut || (h.object.parent && h.object.parent.userData.hut);
      if (ht) { kind = 'hut'; rec = ht; }
      else {
      const ax = h.object.userData.axe || (h.object.parent && h.object.parent.userData.axe);
      if (ax) { kind = 'axe'; rec = ax; }
      else {
        const en = h.object.userData.enemy || (h.object.parent && h.object.parent.userData.enemy);
        if (en && !en.dead && !en.held) { kind = 'enemy'; rec = en; }
        else {
        const lp = h.object.userData.lamp || (h.object.parent && h.object.parent.userData.lamp);
        if (lp) { kind = 'lamp'; rec = lp; }
        else {
          const st = h.object.userData.sentry || (h.object.parent && h.object.parent.userData.sentry);
          if (st) { kind = 'sentry'; rec = st; }
          else {
          const ca = h.object.userData.car || (h.object.parent && h.object.parent.userData.car);
          if (ca && !ca.dead) { kind = 'car'; rec = ca; }
          else {
          const md = h.object.userData.microDyn || (h.object.parent && h.object.parent.userData.microDyn);
          if (md && !md.dead) { kind = 'microdyn'; rec = md; }
          else {
          const vs = h.object.userData.voronoiShard || (h.object.parent && h.object.parent.userData.voronoiShard);
          if (vs && !vs.dead) { kind = 'voronoi_shard'; rec = vs; }
          else {
          drone = h.object.userData.drone || (h.object.parent && h.object.parent.userData.drone);
          if (drone && droneAlive(drone)) kind = 'drone';
          }
          }
          }
          }
        }
        }
      }
      }
    }
    if (!kind) continue;
    const hitPt = h.point.clone();
    candidates.push({
      kind, rec, drone, prop,
      point: hitPt,
      losPoint: kind === 'microdyn' ? new THREE.Vector3(hitPt.x, hitPt.y + 0.36, hitPt.z) : null,
      dist: h.distance,
      body: kind === 'prop' || kind === 'treepart' ? rec.body : kind === 'drone' ? drone.body : rec.body,
    });
  }
  if (nh && nh.dist <= range) candidates.push(nh);
  const mph = typeof microPropRaycast === 'function' ? microPropRaycast(_camPos, _camDir, range) : null;
  if (mph && mph.dist <= range) candidates.push(mph);
  // coarse AABB fallbacks only when no precise instance hit landed —
  // their fat boxes overlap neighbours and steal picks near edges
  if (!sawPreciseBuilding && typeof buildingRaycast === 'function') {
    const bh = buildingRaycast(_camPos, _camDir, range);
    if (bh) candidates.push(bh);
  }
  if (!sawPreciseBuilding && typeof rubbleRaycast === 'function') {
    const rh = rubbleRaycast(_camPos, _camDir, range);
    if (rh) candidates.push(rh);
  }
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
      STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0) {
    if (tk.heavyGrab && STRUCTURAL_ASSEMBLIES.raycastBuildingRoots) {
      const rhRoot = STRUCTURAL_ASSEMBLIES.raycastBuildingRoots(_camPos, _camDir, range + 8);
      if (rhRoot) candidates.push(rhRoot);
    } else if (STRUCTURAL_ASSEMBLIES.raycastComponents) {
      const sh = STRUCTURAL_ASSEMBLIES.raycastComponents(_camPos, _camDir, range);
      if (sh) candidates.push(sh);
    }
  } else if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.raycastBuildings) {
    const vh = VORONOI_FRACTURE.raycastBuildings(_camPos, _camDir, range);
    if (vh) candidates.push(vh);
  }
  candidates.sort((a, b) => a.dist - b.dist);
  // a precise crown-part hit supersedes the coarse whole-tree sphere when
  // both refer to the same tree — otherwise the sphere's inflated radius
  // steals grabs aimed at individual leaves/branches
  for (let i = candidates.length - 1; i >= 0; i--) {
    const c = candidates[i];
    if (c.kind === 'nature' && candidates.some(o => o.kind === 'treepart' && o.rec.nature === c.rec)) {
      candidates.splice(i, 1);
    }
  }
  const heldRec = tk.held && tk.held.rec;
  const heldDrone = tk.held && tk.held.drone;
  for (const c of candidates) {
    if (!c.point || !isFinite(c.dist) || !isFinite(c.point.x + c.point.y + c.point.z)) continue;
    if (!includeHeld) {
      if (heldRec && c.rec === heldRec) continue;
      if (heldDrone && c.drone === heldDrone) continue;
    }
    const maxAllowed = c.kind === 'struct_root' ? (range + 8) : range;
    if (c.dist > maxAllowed) continue;
    if (c.kind !== 'site' && c.kind !== 'voronoi_wall' && c.kind !== 'struct_comp' &&
        c.kind !== 'struct_root' && c.kind !== 'struct_rebar' && c.kind !== 'struct_debris' &&
        !losClear(_camPos, c.losPoint || c.point)) continue; // can't TK through terrain/buildings
    return c;
  }
  return null;
}

function updateTarget() {
  // aim selection at ~30 Hz — the full-scene instanced raycast is the
  // most expensive per-frame query, and 33 ms of target lag is invisible
  if ((_targetTick++ & 1) === 0) return;
  tk.target = null;
  selBox.visible = false; uiSetTarget(false);
  if (player.dead) return;

  const c = pickTargetCandidate(false);
  if (c) tk.target = c;
  _targetUpdatedAt = nowSec();

  // selection box follows target
  if (tk.target) {
    const b = tk.target.body;
    selBox.visible = true;
    if (selBox.material && selBox.material.color) {
      selBox.material.color.setHex(tk.target.kind === 'struct_root' ? 0xffaa33 : 0x66e0ff);
    }
    if (tk.target.kind === 'struct_root' && tk.target.rec) {
      const rn = tk.target.rec.rootNode;
      if (tk.target.rec.rootBody) {
        selBox.position.copy(tk.target.rec.rootBody.position);
        selBox.quaternion.copy(tk.target.rec.rootBody.quaternion);
      } else if (rn) {
        selBox.position.copy(rn.position);
        selBox.quaternion.copy(rn.quaternion);
      }
    } else if ((tk.target.kind === 'struct_comp' || tk.target.kind === 'struct_rebar' || tk.target.kind === 'struct_debris' ||
                ((tk.target.kind === 'building' || tk.target.kind === 'nature') && !b)) && tk.target.rec && tk.target.rec.pos) {
      selBox.position.copy(tk.target.rec.pos);
      if (tk.target.rec.quat) selBox.quaternion.copy(tk.target.rec.quat);
      else selBox.quaternion.set(0, 0, 0, 1);
    } else if (tk.target.kind === 'voronoi_wall' || !b) {
      selBox.position.copy(tk.target.point);
      if (tk.target.normal) {
        _tmpV.copy(tk.target.point).add(tk.target.normal);
        selBox.lookAt(_tmpV);
      } else {
        selBox.quaternion.set(0, 0, 0, 1);
      }
    } else {
      selBox.position.copy(b.position);
      selBox.quaternion.copy(b.quaternion);
    }
    const dims = targetDims(tk.target);
    const pad = tk.target.kind === 'struct_root' ? 1.03 : 1.15;
    selBox.scale.set(dims[0] * pad, dims[1] * pad, dims[2] * pad);
    uiSetTarget(true);
  } else {
    selBox.visible = false;
    uiSetTarget(false);
  }
}

function targetDims(t) {
  if (t.kind === 'struct_root') return [t.building.w, t.rec.roofY, t.building.d];
  if (t.kind === 'struct_comp' || t.kind === 'struct_rebar' || t.kind === 'struct_debris') {
    return [t.rec.dims.x, t.rec.dims.y, t.rec.dims.z];
  }
  if (t.kind === 'voronoi_shard') return [t.rec.halfExtents.x * 2, t.rec.halfExtents.y * 2, t.rec.halfExtents.z * 2];
  if (t.kind === 'voronoi_wall') return [1.45, 1.45, 0.28];
  if (t.kind === 'building') return [t.rec.spec.w, t.rec.spec.h, t.rec.spec.d];
  if (t.kind === 'enemy') return t.rec && t.rec.kind === 'icegiant' ? [13, 41, 13] : [1.1, 1.7, 0.9];
  if (t.kind === 'lamp') return [0.6, 3.8, 0.6];
  if (t.kind === 'axe') return [0.9, 1.7, 0.4];
  if (t.kind === 'hut') return [3.6, 4.0, 3.6];
  if (t.kind === 'drone') { const s = DRONE.radius * 2.5; return [s, s, s]; }
  if (t.kind === 'sentry') return [2.8, 2.0, 2.8];
  if (t.kind === 'car') return [2.1, 1.7, 4.5];
  if (t.kind === 'site') return t.rec.dims || [1, 1, 1];
  if (t.kind === 'treepart') return t.rec.dims || [1, 1, 1];
  if (t.kind === 'microprop' || t.kind === 'microdyn') return t.rec.dims || [0.4, 0.4, 0.4];
  if (t.kind === 'nature') {
    const rec = t.rec;
    // upright trees are grabbed by the trunk capsule — box hugs the trunk
    if (rec.kind === 'tree' && rec.state === 'standing') {
      return [rec.hitR * 2, rec.hitHH * 2, rec.hitR * 2];
    }
    if (rec.kind === 'tree') {
      const r = rec.targetRadius || 1;
      return [r * 1.4, r * 0.9, r * 1.4];
    }
    const hr = rec.hitR || 1;
    return rec.kind === 'rock' ? [hr * 2, hr * 1.5, hr * 2] : [hr * 2, hr * 1.4, hr * 2];
  }
  const d = PROP_TYPES[t.rec.type].dims;
  const s = t.rec.type === 'boulder' ? t.rec.scale : 1;
  return [d[0] * s, d[1] * s, d[2] * s];
}

// segment vs terrain (analytic march) + building AABBs
function losClear(from, to) {
  _tmpV.copy(to).sub(from);
  const dist = _tmpV.length();
  if (dist < 0.5) return true;
  _tmpV.multiplyScalar(1 / dist);
  const steps = Math.ceil(dist / 2.5);
  for (let i = 1; i < steps; i++) {
    const t = (i / steps) * dist;
    const x = from.x + _tmpV.x * t, y = from.y + _tmpV.y * t, z = from.z + _tmpV.z * t;
    if (y < heightAt(x, z) + 0.4) return false;
  }
  // buildings + site blockers (slab test against 2D AABB expanded, y-overlap check)
  let blocked = false;
  forEachCollisionBox(
    Math.min(from.x, to.x), Math.max(from.x, to.x),
    Math.min(from.z, to.z), Math.max(from.z, to.z),
    (b) => {
      if (segmentHitsAABB(from, to, b)) { blocked = true; return false; }
      return true;
    }
  );
  if (blocked) return false;
  return true;
}
function segmentHitsAABB(a, b, box) {
  // cheap: sample the segment at 8 points against the 2D rect + y range
  for (let i = 1; i < 8; i++) {
    const t = i / 8;
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
    if (x > box.minX && x < box.maxX && z > box.minZ && z < box.maxZ && y > box.y0 && y < box.y1) return true;
  }
  return false;
}

// ---------- heavy grab (10m multi-target radius capture) ----------
const HEAVY_GROUP_MAX = 24;
function heavyGrabRadius() {
  return (typeof TK !== 'undefined' && TK.heavyGrabRadius) ? TK.heavyGrabRadius : 10;
}

// Collect all valid telekinetic targets within `radius` meters of `center`:
// enemy troops, vehicle entities (`cars`), dynamic props, drones, sentries,
// lamps, detached weapons, micro-props, Voronoi shards, and dynamic structural debris.
function collectHeavyGrabTargets(center, radius) {
  const out = [];
  if (!center || !Number.isFinite(center.x + center.y + center.z)) return out;
  const r = (radius > 0 ? radius : heavyGrabRadius());
  const r2 = r * r;
  const seenBodies = new Set();
  const tryAdd = (entry) => {
    if (!entry || !entry.body || !entry.body.position) return;
    if (seenBodies.has(entry.body)) return;
    const p = entry.body.position;
    if (!Number.isFinite(p.x + p.y + p.z)) return;
    const dx = p.x - center.x, dy = p.y - center.y, dz = p.z - center.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) return;
    seenBodies.add(entry.body);
    entry.dist2 = d2;
    out.push(entry);
  };

  // 1. Enemy troops (multiple troops captured simultaneously; bosses excluded from radius sweep)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.held || e.ridingHut || e.boss || !e.body) continue;
      tryAdd({
        kind: 'enemy', rec: e, drone: null, body: e.body,
        mass: (e.stats && e.stats.mass) || TK.enemyMass,
        clearance: e.lift || 0.88,
      });
      if (e.axe && e.axe.detached && e.axe.body) {
        tryAdd({
          kind: 'axe', rec: e.axe, drone: null, body: e.axe.body,
          mass: e.axe.mass || 10, clearance: e.axe.support || 0.25,
        });
      }
    }
  }

  // 2. Vehicle entities (`cars` registry in vehicles.js — supported natively even when empty)
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || c.held || !c.body) continue;
      tryAdd({
        kind: 'car', rec: c, drone: null, body: c.body,
        mass: c.mass || 1300, clearance: 0.95,
      });
    }
  }

  // 3. Dynamic props
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const p = propBodies[i];
      if (!p || p.dead || !p.body) continue;
      if (typeof invIsHeldProp === 'function' && invIsHeldProp(p)) continue;
      const pm = p.mass || (typeof PROP_TYPES !== 'undefined' && PROP_TYPES[p.type] && PROP_TYPES[p.type].mass) || 5;
      tryAdd({ kind: 'prop', rec: p, drone: null, body: p.body, mass: pm, clearance: p.support || 0.35 });
    }
  }

  // 4. Drones, sentries, lamps, activated micro-props
  if (typeof drones !== 'undefined' && Array.isArray(drones)) {
    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      if (!d || !d.body || (typeof droneAlive === 'function' && !droneAlive(d))) continue;
      tryAdd({ kind: 'drone', rec: d, drone: d, body: d.body, mass: 12, clearance: (typeof DRONE !== 'undefined' ? DRONE.radius : 0.5) });
    }
  }
  if (typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.dead || !s.body) continue;
      tryAdd({ kind: 'sentry', rec: s, drone: null, body: s.body, mass: (typeof SENTRY !== 'undefined' && SENTRY.tkMass) || 18, clearance: 1.0 });
    }
  }
  if (typeof tkLamps !== 'undefined' && Array.isArray(tkLamps)) {
    for (let i = 0; i < tkLamps.length; i++) {
      const l = tkLamps[i];
      if (!l || l.dead || !l.body) continue;
      tryAdd({ kind: 'lamp', rec: l, drone: null, body: l.body, mass: l.mass || 8, clearance: 0.45 });
    }
  }
  if (typeof microDyn !== 'undefined' && Array.isArray(microDyn)) {
    for (let i = 0; i < microDyn.length; i++) {
      const m = microDyn[i];
      if (!m || m.dead || !m.body) continue;
      tryAdd({ kind: 'microdyn', rec: m, drone: null, body: m.body, mass: m.mass || 4, clearance: 0.25 });
    }
  }

  // 5. Voronoi fracture shards
  if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE && typeof VORONOI_FRACTURE.getShards === 'function') {
    const shards = VORONOI_FRACTURE.getShards();
    for (let i = 0; i < shards.length; i++) {
      const s = shards[i];
      if (!s || s.dead || !s.body) continue;
      tryAdd({ kind: 'voronoi_shard', rec: s, drone: null, body: s.body, mass: s.mass || 12, clearance: 0.35 });
    }
  }

  // 6. Dynamic structural assembly components, debris & rebar
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES && typeof STRUCTURAL_ASSEMBLIES.getAssemblies === 'function') {
    const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
    for (let i = 0; i < asms.length; i++) {
      const a = asms[i];
      if (!a) continue;
      if (a.components) {
        for (let j = 0; j < a.components.length; j++) {
          const c = a.components[j];
          if (!c || c.state !== 'dynamic' || !c.body) continue;
          tryAdd({ kind: 'struct_comp', rec: c, drone: null, body: c.body, mass: c.mass || 18, clearance: 0.4 });
        }
      }
      if (a.debris) {
        for (let j = 0; j < a.debris.length; j++) {
          const d = a.debris[j];
          if (!d || d.dead || !d.body) continue;
          tryAdd({ kind: 'struct_debris', rec: d, drone: null, body: d.body, mass: d.mass || 8, clearance: 0.25 });
        }
      }
      if (a.rebar) {
        for (let j = 0; j < a.rebar.length; j++) {
          const rb = a.rebar[j];
          if (!rb || rb.dead || !rb.body) continue;
          tryAdd({ kind: 'struct_rebar', rec: rb, drone: null, body: rb.body, mass: rb.mass || 6, clearance: 0.25 });
        }
      }
    }
  }

  out.sort((a, b) => a.dist2 - b.dist2);
  if (out.length > HEAVY_GROUP_MAX) out.length = HEAVY_GROUP_MAX;
  return out;
}

// Seize a multi-target cluster captured within the 10m heavy grab radius
function seizeHeavyGroup(center, members) {
  if (tk.held || tk.energy < 6 || !members || members.length === 0) return false;
  const cx = center.x, cy = center.y, cz = center.z;
  let totalMass = 0;
  const active = [];
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (!m || !m.body || !m.body.position) continue;
    // Release any existing MMB pin on this member first
    const pi = tk.holds.findIndex(h => h.body === m.body || h.rec === m.rec);
    if (pi >= 0) { const ph = tk.holds[pi]; tk.holds.splice(pi, 1); unpinHold(ph); }

    const bp = m.body.position;
    let ox = (bp.x - cx) * 0.72;
    let oy = (bp.y - cy) * 0.65 + (m.kind === 'car' ? 1.15 : 0.85);
    let oz = (bp.z - cz) * 0.72;
    // Compact wide radial offsets into a cohesive hovering vortex (<= 5.5m)
    const horiz = Math.hypot(ox, oz);
    if (horiz > 5.5) { const s = 5.5 / horiz; ox *= s; oz *= s; }
    oy = Math.max(-1.0, Math.min(3.4, oy));

    m.prevType = m.body.type;
    if (m.kind === 'enemy') {
      m.body.type = CANNON.Body.KINEMATIC;
      m.body.allowSleep = false;
      m.body.wakeUp();
      if (!enemyGrab(m.rec, true)) continue;
    } else if (m.kind === 'car') {
      if (typeof carGrab === 'function') carGrab(m.rec);
      else { m.rec.held = true; m.body.type = CANNON.Body.KINEMATIC; m.body.wakeUp(); }
    } else {
      m.body.type = CANNON.Body.KINEMATIC;
      m.body.allowSleep = false;
      m.body.wakeUp();
      if (m.kind === 'drone' && typeof droneGrab === 'function') droneGrab(m.drone);
      else if (m.kind === 'sentry' && typeof sentryGrab === 'function') sentryGrab(m.rec);
      else if (m.kind === 'lamp' && typeof lampGrab === 'function') lampGrab(m.rec);
      else if (m.kind === 'axe' && typeof axeGrab === 'function') axeGrab(m.rec);
    }

    m.offset = new THREE.Vector3(ox, oy, oz);
    m.orbitPhase = (i * 2.39996) % (Math.PI * 2);
    totalMass += m.mass || 10;
    active.push(m);
  }
  if (active.length === 0) return false;

  // Lightweight synthetic anchor so anything reading tk.held.body stays safe
  const anchorPos = new THREE.Vector3(cx, cy + 1.2, cz);
  const anchorBody = {
    type: CANNON.Body.KINEMATIC,
    position: anchorPos,
    velocity: new CANNON.Vec3(0, 0, 0),
    angularVelocity: new CANNON.Vec3(0, 0, 0),
    quaternion: new CANNON.Quaternion(0, 0, 0, 1),
    allowSleep: false,
    wakeUp() {},
  };

  tk.held = {
    kind: 'heavy_group',
    heavyPull: true,
    rec: null,
    drone: null,
    body: anchorBody,
    members: active,
    mass: Math.max(10, totalMass),
    radius: heavyGrabRadius(),
    svx: 0, svy: 0, svz: 0,
  };
  tk.tetherSrc = null;
  camera.getWorldPosition(_camPos);
  // Keep multi-target heavy grabs within a responsive staging hold range (18m..24m)
  // so distant squads and vehicles pull briskly toward the player into formation.
  const maxHeavyHold = Math.min(TK.holdRangeMax, 18.0 + 6.0 * tkHeavyLevelFrac());
  tk.holdDist = Math.max(6.5, Math.min(maxHeavyHold, _camPos.distanceTo(anchorPos)));
  tk.lastUseT = nowSec();
  awardTkXp(Math.min(45, totalMass * 0.05 + active.length * 2));
  audioGrab();
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('heavy_grab', 1.25);
  if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('heavy_grab', anchorPos);
  fxGrabBurst(anchorPos);
  for (let i = 0; i < Math.min(4, active.length); i++) {
    fxGrabBurst(active[i].body.position);
  }
  return true;
}

// Public helper: trigger a 10m radius heavy grab centered at `center` (or live aim point)
function seizeHeavyRadius(center, radius) {
  if (tk.held || tk.energy < 6) return false;
  const pt = center || (tk.target && (tk.target.point || (tk.target.body && tk.target.body.position))) || pickDestinationPoint();
  if (!pt) return false;
  const members = collectHeavyGrabTargets(pt, radius || heavyGrabRadius());
  if (members.length === 0) return false;
  return seizeHeavyGroup(pt, members);
}

// ---------- grab / hold / release ----------
function tryGrab(forceHeavyRoot) {
  if (tk.held || tk.energy < 6) return;
  if (tk.heavyGrab || forceHeavyRoot) {
    // Heavy Grab is no longer limited to buildings: first capture all valid
    // targets (troops, vehicles, props, shards, etc.) within a 10m radius of the aim point.
    const t = tk.target;
    const capturePt = (t && t.point)
      ? t.point
      : (t && t.body && t.body.position)
        ? t.body.position
        : pickDestinationPoint();
    if (capturePt) {
      const members = collectHeavyGrabTargets(capturePt, heavyGrabRadius());
      if (members.length > 0) {
        seizeHeavyGroup(capturePt, members);
        return;
      }
    }
    // If no dynamic entities are in the 10m radius, fall back to whole-building root grab
    if (t) seizeTarget(t, true);
    return;
  }
  seizeTarget(tk.target, false);
}

// Seize a target candidate — shared by LMB grab, Alt+LMB heavy building grab, and tether launch.
// `t` is a pickTargetCandidate result {kind, rec|drone, body, point, ...}.
function seizeTarget(t, forceHeavyRoot) {
  if (!t || tk.held || tk.energy < 6) return;
  // Secondary heavy-grab shortcut (Alt+LMB while aiming at any modular building piece/rebar):
  // promotes the grab straight to the building's root assembly to lift, tilt, or topple the whole structure!
  if (forceHeavyRoot && (t.kind === 'struct_comp' || t.kind === 'struct_rebar') && t.assembly) {
    t = {
      kind: 'struct_root',
      rec: t.assembly,
      assembly: t.assembly,
      building: t.assembly.building,
      rootNode: t.assembly.rootNode,
      tkGrabbable: true,
      point: t.point,
      normal: t.normal,
      dist: t.dist,
      mass: t.assembly.totalMass,
      body: t.assembly.rootBody || t.assembly.proxyBody,
    };
  }
  // grabbing a pinned object releases the pin first — it comes to your hand
  const pi = tk.holds.findIndex(h => (t.body && h.body === t.body) || h.rec === t.rec);
  if (pi >= 0) { const ph = tk.holds[pi]; tk.holds.splice(pi, 1); unpinHold(ph); }
  // breakable site dressing (windows) shatters instead of being seized
  if (t.kind === 'site') {
    if (t.rec.breakable) {
      tk.energy = Math.max(0, tk.energy - 4);
      tk.lastUseT = nowSec();
      breakSite(t.rec);
    }
    return;
  }
  // Heavy-Pull Whole-Building Root Grab: breaks foundation joints and lifts/tilts the entire modular assembly!
  if (t.kind === 'struct_root') {
    if (typeof STRUCTURAL_ASSEMBLIES === 'undefined' || !STRUCTURAL_ASSEMBLIES.grabBuildingRoot) return;
    const res = STRUCTURAL_ASSEMBLIES.grabBuildingRoot(t.rec, t.point);
    if (!res || !res.body) { tk.lastUseT = nowSec(); return; }
    const rb = res.body;
    const hx = res.dims[0] * 0.5, hy = res.dims[1] * 0.5, hz = res.dims[2] * 0.5;
    let grabLocal = new THREE.Vector3(0, hy * 0.25, 0);
    if (t.point) {
      _gV.set(t.point.x - rb.position.x, t.point.y - rb.position.y, t.point.z - rb.position.z);
      _gQ.set(rb.quaternion.x, rb.quaternion.y, rb.quaternion.z, rb.quaternion.w).invert();
      grabLocal = _gV.clone().applyQuaternion(_gQ);
    }
    const grabCorners = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      grabCorners.push(new THREE.Vector3(sx * hx, sy * hy, sz * hz));
    }
    const gripI = Math.max(12, ((hy * hy + hz * hz) + (hx * hx + hz * hz) + (hx * hx + hy * hy)) / 3);
    tk.held = {
      kind: 'struct_root',
      rec: t.rec,
      assembly: t.rec,
      drone: null,
      body: rb,
      mass: res.mass,
      rootDims: res.dims,
      grabLocal,
      grabCorners,
      gripI,
      heavyPull: true,
    };
    tk.tetherSrc = null;
    camera.getWorldPosition(_camPos);
    const rootRefPt = t.point || rb.position;
    const rootMaxHold = Math.min(TK.holdRangeMax, 24.0 + 6.0 * tkHeavyLevelFrac());
    tk.holdDist = Math.max(8, Math.min(rootMaxHold, _camPos.distanceTo(rootRefPt)));
    tk.lastUseT = nowSec();
    awardTkXp(Math.min(40, res.mass * 0.04));
    audioGrab();
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('heavy_grab', 1.25);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('heavy_grab', t.point || rb.position);
    fxGrabBurst(t.point || rb.position);
    return;
  }
  // plucking a crown part off a tree: detach that instance and seize the
  // prop it becomes — from here on it behaves like any other prop
  if (t.kind === 'treepart') {
    const prop = typeof detachNaturePart === 'function' ? detachNaturePart(t.rec) : null;
    if (!prop) { tk.lastUseT = nowSec(); return; }
    t.kind = 'prop'; t.rec = prop; t.body = prop.body; t.drone = null;
  }
  // tearing a jagged Voronoi shard straight off a continuous building facade
  if (t.kind === 'voronoi_wall') {
    if (typeof VORONOI_FRACTURE === 'undefined' || !VORONOI_FRACTURE.fractureBuildingAt) return;
    const res = VORONOI_FRACTURE.fractureBuildingAt(t.rec, t.point, t.normal, t.normal, 18, { singleTear: true });
    if (!res || !res.primaryShard || !res.primaryShard.body) { tk.lastUseT = nowSec(); return; }
    t.kind = 'voronoi_shard';
    t.rec = res.primaryShard;
    t.body = res.primaryShard.body;
    t.drone = null;
  }
  // tearing an individual modular rigid-body structural component (column, wall panel, slab) out of its joints
  if (t.kind === 'struct_comp') {
    const seizeMassCheck = (t.rec && t.rec.seizeMass) || (t.rec && t.rec.mass) || 12;
    if (seizeMassCheck > liftCap()) {
      tk.energy = Math.max(0, tk.energy - 6);
      tk.lastUseT = nowSec();
      audioDenied();
      return;
    }
    if (typeof STRUCTURAL_ASSEMBLIES === 'undefined' || !STRUCTURAL_ASSEMBLIES.ripComponent) return;
    const comp = STRUCTURAL_ASSEMBLIES.ripComponent(t.rec, t.point, t.normal);
    if (!comp || !comp.body) { tk.lastUseT = nowSec(); return; }
    t.rec = comp;
    t.body = comp.body;
    t.drone = null;
  }
  // tearing an exposed rusted steel rebar bundle free from a broken concrete joint
  if (t.kind === 'struct_rebar') {
    if (typeof STRUCTURAL_ASSEMBLIES === 'undefined' || !STRUCTURAL_ASSEMBLIES.ripRebarBundle) return;
    const rb = STRUCTURAL_ASSEMBLIES.ripRebarBundle(t.rec, t.point, t.normal);
    if (!rb || !rb.body) { tk.lastUseT = nowSec(); return; }
    t.rec = rb;
    t.body = rb.body;
    t.drone = null;
  }
  const mass = t.kind === 'enemy' ? ((t.rec.stats && t.rec.stats.mass) || TK.enemyMass) : t.kind === 'drone' ? 12 : t.kind === 'sentry' ? (SENTRY.tkMass || 18) : t.kind === 'car' ? (t.rec.mass || 1300) : t.kind === 'lamp' ? t.rec.mass : t.kind === 'axe' ? t.rec.mass : t.kind === 'hut' ? t.rec.mass : (t.kind === 'voronoi_shard' || t.kind === 'struct_comp' || t.kind === 'struct_rebar' || t.kind === 'struct_debris') ? t.rec.mass : (t.rec.mass || PROP_TYPES[t.rec.type].mass);
  // some objects gate the *seizure* itself above their carried mass
  // (the warlord's axe: 200 kg to wrench free, 50 kg once held)
  const seizeMass = (t.rec && t.rec.seizeMass) || mass;
  // Standard troops (non-boss humanoids <= 130 kg) can be seized right away so all
  // five TK states work from Level 1; bosses and massive props still respect liftCap().
  const troopBypass = t.kind === 'enemy' && t.rec && !t.rec.boss && seizeMass <= 130;
  if (!troopBypass && seizeMass > liftCap()) {
    tk.energy = Math.max(0, tk.energy - 6);
    tk.lastUseT = nowSec();
    audioDenied();
    if (t.kind === 'enemy' && t.rec) t.rec.tkSlowT = 2.5;
    return;
  }
  // on-demand activation for instanced world-dressing micro-props: hide the
  // static instance (scale 0) and spawn a lightweight single-collider body + mesh
  if (t.kind === 'microprop') {
    const dyn = typeof activateMicroProp === 'function' ? activateMicroProp(t.rec) : null;
    if (!dyn) { tk.lastUseT = nowSec(); return; }
    t.kind = 'microdyn'; t.rec = dyn; t.body = dyn.body; t.drone = null;
  }
  if (t.kind === 'building' && !t.body && typeof ensureBuildingBlockBody === 'function') {
    t.body = ensureBuildingBlockBody(t.rec);
  } else if (t.kind === 'nature' && !t.body && typeof ensureNatureBody === 'function') {
    ensureNatureBody(t.rec);
    t.body = t.rec.body;
  }
  tk.held = { kind: t.kind, rec: t.rec, drone: t.drone, body: t.body, mass };
  tk.tetherSrc = null; // a successful seize cancels any armed tether
  // building blocks grip rigidly at first — remember where they were
  // seized so rotation only engages once they're pulled free
  if (t.kind === 'building') {
    const bp = t.body.position;
    tk.held.grabOrigin = _grabOriginPool.set(bp.x, bp.y, bp.z);
  }
  // point grip — remember WHERE on the body was seized so the hold pivots
  // around that point instead of the center. Physics-driven kinds only;
  // enemies/drones/lights keep the classic center grab.
  if ((t.kind === 'prop' || t.kind === 'building' || t.kind === 'nature' || t.kind === 'microdyn' ||
       t.kind === 'voronoi_shard' || t.kind === 'struct_comp' || t.kind === 'struct_rebar' || t.kind === 'struct_debris') && t.point) {
    const gb = t.body, sh = gb.shapes && gb.shapes[0];
    if (sh && (sh.halfExtents || sh.radius)) {
      _gV.set(t.point.x - gb.position.x, t.point.y - gb.position.y, t.point.z - gb.position.z);
      _gQ.set(gb.quaternion.x, gb.quaternion.y, gb.quaternion.z, gb.quaternion.w).invert();
      tk.held.grabLocal = _grabLocalPool.copy(_gV).applyQuaternion(_gQ);
      if (sh.halfExtents) { // CANNON.Box
        const hx = sh.halfExtents.x, hy = sh.halfExtents.y, hz = sh.halfExtents.z;
        // isotropic inertia per unit mass — orientation-proof average
        tk.held.gripI = Math.max(0.02, ((hy * hy + hz * hz) + (hx * hx + hz * hz) + (hx * hx + hy * hy)) / 9);
        // body-local corner offsets for the ground clamp (reuses 8-vec pool, zero per-grab allocs)
        const so = gb.shapeOrientations && gb.shapeOrientations[0];
        const sOff = gb.shapeOffsets && gb.shapeOffsets[0];
        if (so) _shapeQuat.set(so.x, so.y, so.z, so.w);
        else _shapeQuat.set(0, 0, 0, 1);
        const ox = sOff ? sOff.x : 0, oy = sOff ? sOff.y : 0, oz = sOff ? sOff.z : 0;
        let ci = 0;
        for (let sx = -1; sx <= 1; sx += 2) {
          for (let sy = -1; sy <= 1; sy += 2) {
            for (let sz = -1; sz <= 1; sz += 2) {
              _gV.set(sx * hx, sy * hy, sz * hz).applyQuaternion(_shapeQuat);
              _grabCornersPool[ci++].set(_gV.x + ox, _gV.y + oy, _gV.z + oz);
            }
          }
        }
        tk.held.grabCorners = _grabCornersPool;
      } else { // CANNON.Sphere — rotation-invariant, radius is the clamp
        tk.held.gripI = Math.max(0.02, 0.4 * sh.radius * sh.radius);
        tk.held.grabSphere = sh.radius;
      }
    }
  }
  // hold where it was grabbed — scroll adjusts from there, no pull to a
  // previously used distance
  camera.getWorldPosition(_camPos);
  tk.holdDist = Math.max(TK.holdRangeMin, Math.min(Math.min(TK.holdRangeMax, tkRangeMax()), _camPos.distanceTo(t.body.position)));
  const preBlockState = t.kind === 'building' ? t.rec.state : null;
  if (t.kind === 'nature') {
    natureGrab(t.rec);
  } else if (t.kind === 'building') {
    buildingGrab(t.rec);
  } else {
    tk.bodyPrevType = t.body.type;
    t.body.type = CANNON.Body.KINEMATIC;
    t.body.wakeUp();
    t.body.allowSleep = false;
    if (t.kind === 'drone') droneGrab(t.drone);
    else if (t.kind === 'sentry') sentryGrab(t.rec);
    else if (t.kind === 'car') carGrab(t.rec);
    else if (t.kind === 'enemy') enemyGrab(t.rec, false);
    else if (t.kind === 'lamp') lampGrab(t.rec);
    else if (t.kind === 'axe') axeGrab(t.rec);
  }
  // Seismic Grip — an intact building block can seed a growing tear.
  // Only static blocks seed it (rubble grabs stay single-object), and
  // only with the skill unlocked; tether flights skip it entirely since
  // they never grow (updateClusterHold gates on !h.tether).
  if (t.kind === 'building' && preBlockState === 'static' && skillUnlocked('seismic')) {
    const cl = { blocks: [t.rec], mass, growT: 0, floorY: t.rec.minY,
                 svx: 0, svy: 0, svz: 0, grabOff: new THREE.Vector3() };
    if (tk.held.grabLocal) {
      _gQ.set(t.body.quaternion.x, t.body.quaternion.y, t.body.quaternion.z, t.body.quaternion.w);
      _gV.copy(tk.held.grabLocal).applyQuaternion(_gQ);
      cl.grabOff.set(_gV.x, _gV.y, _gV.z);
    }
    tk.held.cluster = cl;
  }
  tk.lastUseT = nowSec();
  awardTkXp(mass * 0.4); // seizing mass is work
  audioGrab();
  const isHeavyGrab = !!(tk.heavyGrab || mass >= 250 || (tk.held && tk.held.cluster && tk.held.cluster.blocks.length > 1));
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyGrab ? 'heavy_grab' : 'grab', isHeavyGrab ? 1.1 : 0.9);
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyGrab ? 'heavy_grab' : 'grab', t.body.position);
  }
  fxGrabBurst(t.body.position);
}

// Heavy Grab Throw / Release for a 10m multi-target `heavy_group`
function releaseHeavyGroup(h, mode, boost) {
  if (!h || h.kind !== 'heavy_group') return;
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const anchorPos = h.body ? h.body.position : _camPos;
  const isHurl = mode === 'throw' || mode === 'guided';
  const isReel = mode === 'reel';
  const bMult = boost !== undefined ? boost : TK.throwBoost;

  // Determine base launch direction
  let dirX = _camDir.x, dirY = _camDir.y, dirZ = _camDir.z;
  if (isReel) {
    _tmpV.copy(_camPos).sub(anchorPos);
    const dl = _tmpV.length() || 1;
    dirX = _tmpV.x / dl; dirY = _tmpV.y / dl; dirZ = _tmpV.z / dl;
  } else if (!isHurl) {
    const cvx = (h.svx || 0) * bMult, cvy = (h.svy || 0) * bMult, cvz = (h.svz || 0) * bMult;
    const cSpd = Math.hypot(cvx, cvy, cvz);
    if (cSpd > 3.5) {
      dirX = cvx / cSpd; dirY = cvy / cSpd; dirZ = cvz / cSpd;
    }
  }
  const dirLen = Math.hypot(dirX, dirY, dirZ) || 1;
  dirX /= dirLen; dirY /= dirLen; dirZ /= dirLen;

  // Orthonormal right/up basis for gentle radial scatter across members
  const rx = -dirZ, rz = dirX;
  const rLen = Math.hypot(rx, rz) || 1;
  const rnx = rx / rLen, rnz = rz / rLen;

  const lvFrac = tkHeavyLevelFrac();
  let peakSpd = 0;
  const members = h.members || [];
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (!m || !m.body) continue;
    const b = m.body;
    const mMass = Math.max(1, m.mass || 10);

    // Slight radial spread + normalized ballistic lob elevation so thrown units arc naturally under gravity
    const spreadAng = m.orbitPhase !== undefined ? m.orbitPhase : (i * 2.39996);
    const spreadMag = members.length > 1 ? 0.11 : 0;
    let lx = dirX + rnx * Math.cos(spreadAng) * spreadMag;
    let ly = dirY + Math.sin(spreadAng) * spreadMag * 0.35;
    if (!isReel && dirY > -0.45) {
      const arcBias = isHurl ? (m.kind === 'car' ? 0.22 : 0.25) : 0.14;
      ly = Math.max(isHurl ? (m.kind === 'car' ? 0.18 : 0.16) : 0.08, dirY + arcBias) + Math.sin(spreadAng) * spreadMag * 0.35;
    }
    let lz = dirZ + rnz * Math.cos(spreadAng) * spreadMag;
    const ll = Math.hypot(lx, ly, lz) || 1;
    lx /= ll; ly /= ll; lz /= ll;

    // Normalized, level-scaled launch speed with strict category caps (fast & punchy without extreme tunneling)
    let launchSpd;
    if (isHurl) {
      if (m.kind === 'enemy') {
        launchSpd = 20.0 + 9.0 * lvFrac; // 20 m/s Lv1 -> 29 m/s Lv100
      } else if (m.kind === 'car') {
        launchSpd = 19.0 + 6.0 * lvFrac; // 19 m/s Lv1 -> 25 m/s Lv100
      } else {
        const massCap = tkMaxThrowSpeedForMass(mMass);
        const tunedCap = mMass >= 1000 ? 7.5 + 1.0 * lvFrac
          : mMass >= 250 ? 12.0 + 2.0 * lvFrac
          : mMass >= 85 ? 17.5 + 4.5 * lvFrac
          : (22.0 + 10.0 * lvFrac);
        launchSpd = Math.min(massCap, tunedCap);
      }
    } else if (isReel) {
      launchSpd = m.kind === 'car'
        ? (12.0 + 4.0 * lvFrac)
        : Math.min(tkMaxThrowSpeedForMass(mMass), 16.0 + 4.0 * lvFrac);
    } else {
      if (bMult <= 0.01) {
        launchSpd = 0;
      } else {
        const carrySpd = Math.hypot(h.svx || 0, h.svy || 0, h.svz || 0) * bMult;
        const floorSpd = bMult > 0.5 ? (carrySpd > 3.0 ? 0 : (m.kind === 'car' ? 6.0 : 6.5)) : 0;
        launchSpd = Math.max(carrySpd, floorSpd);
        const relCap = m.kind === 'car' ? 22.0 : m.kind === 'enemy' ? 24.0 : Math.min(28.0, tkMaxThrowSpeedForMass(mMass));
        if (launchSpd > relCap) launchSpd = relCap;
      }
    }
    if (!Number.isFinite(launchSpd) || launchSpd < 0) launchSpd = 0;
    if (launchSpd > peakSpd) peakSpd = launchSpd;

    // Velocity strictly matches normalized direction * launchSpd (no post-cap additive spikes)
    const vx = lx * launchSpd;
    const vy = launchSpd > 0.1 ? ly * launchSpd : 0.35;
    const vz = lz * launchSpd;
    b.velocity.set(vx, vy, vz);
    b.__tkThrowT = nowSec();
    if (b.collisionFilterMask === 1) b.collisionFilterMask = -1;

    if (m.kind === 'enemy') {
      enemyRelease(m.rec, { heavy: true, isThrow: launchSpd > 2 });
    } else if (m.kind === 'car') {
      if (b.angularVelocity) {
        b.angularVelocity.set(
          (Math.random() - 0.5) * 2.4,
          (Math.random() - 0.5) * 2.0,
          (Math.random() - 0.5) * 2.4
        );
      }
      if (typeof carRelease === 'function') carRelease(m.rec, launchSpd);
      else { m.rec.held = false; m.rec.flying = true; }
    } else if (m.kind === 'sentry') {
      if (typeof sentryRelease === 'function') sentryRelease(m.rec);
    } else {
      _restoreDynamicBody(b, m.rec, mMass);
      const maxAng = tkMaxAngVelForMass(mMass);
      if (b.angularVelocity) {
        b.angularVelocity.set(
          (Math.random() - 0.5) * Math.min(maxAng, 5.5),
          (Math.random() - 0.5) * Math.min(maxAng, 4.5),
          (Math.random() - 0.5) * Math.min(maxAng, 5.5)
        );
      }
      if (m.kind === 'drone' && typeof droneRelease === 'function') droneRelease(m.drone, launchSpd);
      else if (m.kind === 'lamp' && typeof lampRelease === 'function') lampRelease(m.rec);
      else if (m.kind === 'axe' && typeof axeRelease === 'function') axeRelease(m.rec);
    }
  }

  audioThrow(Math.max(6, peakSpd));
  awardTkXp(Math.min(60, h.mass * 0.04 + members.length * 3));
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isReel ? 'heavy_grab' : 'heavy_throw', Math.min(1.5, 1.15 + peakSpd * 0.015));
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isReel ? 'heavy_grab' : 'heavy_throw', anchorPos);
  }
  if (typeof shakeCamera === 'function') shakeCamera(Math.min(0.26, 0.12 + members.length * 0.018));
  fxReleasePuff(anchorPos);
  tk.held = null;
  tk.lastUseT = nowSec();
}

function releaseHeld(boost) {
  const h = tk.held;
  if (!h || !h.body) return;
  if (h.kind === 'heavy_group') {
    releaseHeavyGroup(h, 'release', boost);
    return;
  }
  // Velocity & Transform Validation Pass
  if (h.body.velocity) {
    if (!Number.isFinite(h.body.velocity.x) || !Number.isFinite(h.body.velocity.y) || !Number.isFinite(h.body.velocity.z)) {
      h.body.velocity.set(0, 0, 0);
    }
  }
  if (h.body.angularVelocity) {
    if (!Number.isFinite(h.body.angularVelocity.x) || !Number.isFinite(h.body.angularVelocity.y) || !Number.isFinite(h.body.angularVelocity.z)) {
      h.body.angularVelocity.set(0, 0, 0);
    }
  }

  const speed = h.body.velocity ? Math.sqrt(h.body.velocity.x ** 2 + h.body.velocity.y ** 2 + h.body.velocity.z ** 2) : 0;
  if (h.body.velocity) {
    h.body.velocity.x *= boost; h.body.velocity.y *= boost; h.body.velocity.z *= boost;
    if (boost > 0) h.body.velocity.y += 1.2; // slight pop so throws arc nicely

    // CCD & Velocity Guard: cap max throw speed and spin for massive objects
    const maxThrow = tkMaxThrowSpeedForMass(h.mass);
    const curSpd = Math.hypot(h.body.velocity.x, h.body.velocity.y, h.body.velocity.z);
    if (curSpd > maxThrow && curSpd > 1e-4) {
      const f = maxThrow / curSpd;
      h.body.velocity.x *= f;
      h.body.velocity.y *= f;
      h.body.velocity.z *= f;
    }
  }
  if (h.body.angularVelocity) {
    const maxAng = tkMaxAngVelForMass(h.mass);
    const curAng = Math.hypot(h.body.angularVelocity.x, h.body.angularVelocity.y, h.body.angularVelocity.z);
    if (curAng > maxAng && curAng > 1e-4) {
      const f = maxAng / curAng;
      h.body.angularVelocity.x *= f;
      h.body.angularVelocity.y *= f;
      h.body.angularVelocity.z *= f;
    }
  }

  h.body.__tkThrowT = nowSec();
  if (h.body.collisionFilterMask === 1) h.body.collisionFilterMask = -1;
  if (h.kind === 'struct_root') {
    const lv = new THREE.Vector3(h.body.velocity.x, h.body.velocity.y, h.body.velocity.z);
    const av = new THREE.Vector3(h.body.angularVelocity.x, h.body.angularVelocity.y, h.body.angularVelocity.z);
    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.releaseBuildingRoot) {
      STRUCTURAL_ASSEMBLIES.releaseBuildingRoot(h.rec, lv, av);
    }
    audioThrow(Math.max(4, speed));
  } else if (h.kind === 'nature') {
    audioThrow(speed);
    natureRelease(h.rec, speed);
  } else if (h.kind === 'enemy') {
    enemyRelease(h.rec, { heavy: false, isThrow: boost > 0.5 || speed > 3 }); audioThrow(speed);
  } else if (h.kind === 'building' && h.cluster && h.cluster.blocks.length > 1) {
    // seismic tear — flies as ONE rigid chunk and bursts on impact
    // (terrain, fast structure contact, or timeout) — not on let-go.
    // dir = camera forward: the standing-hurl floor throws toward aim.
    camera.getWorldDirection(_camDir);
    launchBuildingCluster(h, boost, _camDir);
    audioThrow(speed);
  } else if (h.kind === 'car' || h.kind === 'sentry') {
    // kinematic fliers — never become DYNAMIC; they stay TK/AI driven
    audioThrow(speed);
    if (h.kind === 'car') carRelease(h.rec, speed); else sentryRelease(h.rec);
  } else {
    _restoreDynamicBody(h.body, h.rec, h.mass);
    if (h.kind === 'building') { h.rec.state = 'dynamic'; h.rec.collapse = false; if (typeof buildingRubbleRelease === 'function') buildingRubbleRelease(h.rec); }
    if (h.kind === 'drone') droneRelease(h.drone, speed);
    else { if (h.kind === 'lamp') lampRelease(h.rec); if (h.kind === 'axe') axeRelease(h.rec); audioThrow(speed); }
  }
  awardTkXp(h.mass * speed * 0.12 + 2); // throwing heavy things fast = big XP
  const isHeavyRel = !!(h.kind === 'struct_root' || h.heavyPull || (h.cluster && h.cluster.blocks && h.cluster.blocks.length > 1) || (h.mass || 0) >= 250);
  if (typeof fpTriggerImpulse === 'function') {
    if (isHeavyRel && (boost > 1.05 || speed > 3.0)) {
      fpTriggerImpulse('heavy_throw', Math.min(1.5, 0.95 + speed * 0.04));
    } else if (boost > 1.1 || speed > 5) {
      fpTriggerImpulse('throw', Math.min(1.4, 0.75 + speed * 0.04));
    }
  }
  if ((boost > 0.5 || speed > 3.0) && typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyRel ? 'heavy_throw' : 'throw', h.body.position);
  }
  if (typeof shakeCamera === 'function' && (boost > 1.2 || speed > 8)) {
    shakeCamera(Math.min(0.24, 0.06 + speed * 0.005 + (h.mass || 10) * 0.0005));
  }
  fxReleasePuff(h.body.position);
  tk.held = null;
  tk.lastUseT = nowSec();
}

// ---------- tether (shift+click two-point transfer) ----------
// Shift+LMB on an object arms it (tk.tetherSrc); shift+LMB on a
// destination seizes it and SLAMS it along a straight line into that
// point — constant pull speed, released with impact velocity so it
// crashes in like a magnetized hit. The ONLY cancel is grabbing the
// object mid-flight — plain LMB on the flying body.
const TETHER_MIN_T = 0.45, TETHER_MAX_T = 3.5;

function _getFreshTarget() {
  if (nowSec() - _targetUpdatedAt < 0.08) return tk.target;
  const c = pickTargetCandidate(false);
  tk.target = c;
  _targetUpdatedAt = nowSec();
  return c;
}

function tetherSrcValid(c) {
  if (!c) return false;
  const r = c.rec;
  if (c.kind === 'drone') return !!(c.body && c.body.position && droneAlive(c.drone));
  if (!r || r.dead === true) return false;
  if (c.kind === 'struct_comp') return r.state !== 'broken' && !!(c.body ? c.body.position : r.pos);
  if (c.kind === 'struct_rebar') return !r.dead && !!(c.body ? c.body.position : r.pos);
  if (c.kind === 'building') return r.state !== 'dead' && !!(c.body ? c.body.position : r.pos);
  if (c.kind === 'nature') return !r.dead && !!(c.body ? c.body.position : r.pos);
  if (!c.body || !c.body.position) return false;
  if (c.kind === 'microprop' && r.activated) return false;
  return true;
}

// beam aim point while a tether is armed — the tracked target's surface
// point, else a point down the view ray kept above terrain
function tetherAimPoint() {
  const t = tk.target;
  if (t && t.point) return t.point;
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _tmpV.copy(_camPos).addScaledVector(_camDir, Math.min(tk.holdDist, 14));
  _tmpV.y = Math.max(_tmpV.y, heightAt(_tmpV.x, _tmpV.z) + 0.8);
  return _tmpV;
}

// destination for the second shift+click — reuses fresh cached tk.target when
// available (avoiding duplicate synchronous full-scene raycasts), else marches
// terrain analytically into reusable _tetherDest (zero allocations).
function pickDestinationPoint() {
  const t = _getFreshTarget();
  if (t && t.point && isFinite(t.point.x + t.point.y + t.point.z)) {
    return _tetherDest.copy(t.point);
  }
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const range = tkRangeMax();
  let prev = 0;
  for (let d = 2.0; d <= range; d += 2.0) {
    const x = _camPos.x + _camDir.x * d;
    const y = _camPos.y + _camDir.y * d;
    const z = _camPos.z + _camDir.z * d;
    if (y <= heightAt(x, z)) {
      let lo = prev, hi = d;
      for (let i = 0; i < 6; i++) {
        const m = (lo + hi) * 0.5;
        if (_camPos.y + _camDir.y * m <= heightAt(_camPos.x + _camDir.x * m, _camPos.z + _camDir.z * m)) hi = m; else lo = m;
      }
      return _tetherDest.set(_camPos.x + _camDir.x * hi, _camPos.y + _camDir.y * hi + 0.2, _camPos.z + _camDir.z * hi);
    }
    prev = d;
  }
  const d = Math.min(range, 16);
  _tetherDest.set(_camPos.x + _camDir.x * d, _camPos.y + _camDir.y * d, _camPos.z + _camDir.z * d);
  _tetherDest.y = Math.max(_tetherDest.y, heightAt(_tetherDest.x, _tetherDest.z) + 0.8);
  return _tetherDest;
}

function tryTether() {
  if (tk.held || player.dead) return;
  if (!tk.tetherSrc) {
    // arm — reuse recent 30Hz target when fresh to eliminate click raycast hitch
    const t = _getFreshTarget();
    if (!t || t.kind === 'site' || t.kind === 'voronoi_wall' || t.kind === 'struct_root') { if (t) audioDenied(); return; }
    tk.tetherSrc = t;
    audioUi();
    return;
  }
  // destination click — the aimed object stays put, only its point matters
  const src = tk.tetherSrc;
  tk.tetherSrc = null;
  if (!tetherSrcValid(src)) { audioDenied(); return; }
  const dest = pickDestinationPoint();
  seizeTarget(src);
  const h = tk.held;
  if (!h) { audioDenied(); return; } // seize refused (energy/mass)
  const b = h.body;
  // the bezier drives the GRAB POINT — reuse scratch vectors/record (zero allocations)
  _tetherRec.t = 0;
  if (h.grabLocal) {
    _gQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    _gV.copy(h.grabLocal).applyQuaternion(_gQ);
    _tetherFrom.set(b.position.x + _gV.x, b.position.y + _gV.y, b.position.z + _gV.z);
  } else {
    _tetherFrom.set(b.position.x, b.position.y, b.position.z);
  }
  _tetherTo.copy(dest);
  const dx = _tetherTo.x - _tetherFrom.x, dy = _tetherTo.y - _tetherFrom.y, dz = _tetherTo.z - _tetherFrom.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  // flight speed scales with mastery — half the TK level in m/s, floor
  // of 8. The pull itself moves the object, so mass doesn't slow it:
  // at high level a tethered block is a wrecking ball.
  _tetherRec.speed = Math.max(8, prog.level * 0.5);
  _tetherRec.dur = Math.max(TETHER_MIN_T, Math.min(TETHER_MAX_T, dist / _tetherRec.speed));
  // straight path — control point sits on the midpoint, no arc lift
  _tetherCtrl.set(
    (_tetherFrom.x + _tetherTo.x) * 0.5,
    (_tetherFrom.y + _tetherTo.y) * 0.5,
    (_tetherFrom.z + _tetherTo.z) * 0.5);
  h.tether = _tetherRec;
  audioShove();
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('push', 0.9);
}

// RMB-throw launch velocity — shared by releaseHeldThrow and the arc
// predictor so the preview can never drift from the real throw
function throwHurlVelocity(h, out) {
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const dMult = tkDistMult(_camPos.distanceTo(h.body.position)); // far targets weaken
  const lvFrac = tkHeavyLevelFrac();
  const hMass = Math.max(1, h.mass || 10);
  let speed;
  if (h.kind === 'car') {
    speed = 19.0 + 6.0 * lvFrac;
  } else if (h.kind === 'enemy' && h.rec && !h.rec.boss) {
    speed = (16.5 + 11.5 * lvFrac) * (0.85 + 0.15 * dMult);
    if (speed > 29.0) speed = 29.0;
  } else {
    const pCap = 14 + 1.8 * (prog.level - 1);
    const power = Math.min(pCap, (26 * tkPowerMult() * dMult) / Math.sqrt(hMass));
    const massMax = tkMaxThrowSpeedForMass(hMass);
    const controlledCap = hMass < 85 ? (20.0 + 14.0 * lvFrac) : massMax;
    speed = Math.min(controlledCap, Math.min(massMax, (power * 2.4 + 5) * 0.5));
  }
  const dy = _camDir.y > -0.45 ? Math.max(0.10, _camDir.y + 0.14) : _camDir.y;
  out.set(_camDir.x, dy, _camDir.z);
  if (out.lengthSq() > 1e-6) out.normalize().multiplyScalar(speed);
  else out.set(0, speed, 0);
  return out;
}

// approximate per-kind ground clearance + bounce, mirroring the
// analytic floor logic in updatePropPhysics / updateBuildings / nature
function holdClearance(h) {
  if (h.kind === 'building') return h.rec.restH || 0.3;
  if (h.kind === 'struct_root') return (h.rec ? h.rec.roofY * 0.5 : 4.0);
  if (h.kind === 'struct_comp' || h.kind === 'struct_rebar' || h.kind === 'struct_debris' || h.kind === 'voronoi_shard') {
    return (h.rec && h.rec.halfExtents ? h.rec.halfExtents.y : 0.3);
  }
  if (h.kind === 'nature') return h.rec.clearance || 0.5;
  if (h.kind === 'enemy') return 0.75;
  if (h.kind === 'drone') return DRONE.radius * 0.7;
  if (h.kind === 'lamp') return 0.5;
  return h.rec ? (h.rec.support || 0.3) : 0.3;
}
function holdBounce(h) {
  if (h.kind === 'building') return 0.25;
  if (h.kind === 'struct_root') return 0.12;
  if (h.kind === 'struct_comp' || h.kind === 'struct_rebar' || h.kind === 'struct_debris' || h.kind === 'voronoi_shard') return 0.22;
  if (h.kind === 'nature') return 0.3;
  if (h.kind === 'prop') return 0.32;
  if (h.kind === 'microdyn') return 0.28;
  if (h.kind === 'lamp') return 0.3; // clatters but settles
  if (h.kind === 'axe') return 0.3;
  if (h.kind === 'hut') return 0.22; // heavy thud, stays put
  return 0; // enemies and drones stay down once they land
}

// collision boxes (intact buildings, gates, statics) near the arc corridor —
// gathered once per frame, then cheap point tests per sim step
function arcColliders(origin, vel) {
  const T = ARC_STEPS * ARC_DT;
  const ex = vel.x * T, ez = vel.z * T;
  const minX = Math.min(origin.x, origin.x + ex) - 5;
  const maxX = Math.max(origin.x, origin.x + ex) + 5;
  const minZ = Math.min(origin.z, origin.z + ez) - 5;
  const maxZ = Math.max(origin.z, origin.z + ez) + 5;
  _arcBoxes.length = 0;
  forEachCollisionBox(minX, maxX, minZ, maxZ, (b) => { _arcBoxes.push(b); return true; });
  return _arcBoxes;
}
function arcHitsCollider(p, boxes) {
  for (const b of boxes) {
    if (p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ && p.y > b.y0 && p.y < b.y1) return true;
  }
  return false;
}

// ballistic preview of the RMB hurl — gravity, damping, terrain bounce,
// and stops at building/site AABBs. Runs once per frame while holding.
function updateThrowArc(h) {
  throwHurlVelocity(h, _arcV);
  _arcP.copy(h.body.position);
  const clearance = holdClearance(h);
  const bounce = holdBounce(h);
  const colliders = arcColliders(_arcP, _arcV);
  const attr = arcGeo.attributes.position;
  let n = ARC_STEPS;
  for (let i = 0; i < ARC_STEPS; i++) {
    attr.setXYZ(i, _arcP.x, _arcP.y, _arcP.z);
    _arcV.y -= GRAVITY * ARC_DT;
    _arcV.multiplyScalar(1 - 0.01 * ARC_DT); // ~cannon default linearDamping
    _arcP.addScaledVector(_arcV, ARC_DT);
    if (i >= 3 && arcHitsCollider(_arcP, colliders)) { // ignore start overlap
      const j = Math.min(i + 1, ARC_STEPS - 1);
      attr.setXYZ(j, _arcP.x, _arcP.y, _arcP.z);
      n = j + 1;
      break;
    }
    const floor = heightAt(_arcP.x, _arcP.z) + clearance;
    if (_arcP.y <= floor) {
      const impact = -_arcV.y;
      _arcP.y = floor;
      attr.setXYZ(i + 1 < ARC_STEPS ? i + 1 : ARC_STEPS - 1, _arcP.x, _arcP.y, _arcP.z);
      if (impact > 2.5 && bounce > 0) {
        _arcV.y = impact * bounce;          // bounce, keep flying
        _arcV.x *= 0.86; _arcV.z *= 0.86;
        continue;
      }
      _arcV.y = 0;
      _arcV.x *= 0.86; _arcV.z *= 0.86;
      if (_arcV.x * _arcV.x + _arcV.z * _arcV.z < 1) { n = i + 2; break; } // settled
      n = i + 2; break;                                  // rolling — close enough
    }
  }
  // fill any unwritten tail with the final point so the line doesn't streak
  for (let i = n; i < ARC_STEPS; i++) attr.setXYZ(i, _arcP.x, _arcP.y, _arcP.z);
  attr.needsUpdate = true;
  arcLine.computeLineDistances(); // required for dashed material
  arcLine.visible = true;
  const gy = heightAt(_arcP.x, _arcP.z);
  arcMarker.position.set(_arcP.x, Math.max(_arcP.y, gy) + 0.06, _arcP.z);
  arcMarker.visible = true;
}

// shared tail of both hurls — hand the body back to the world
function hurlRelease(h, spd) {
  // safety net — cluster tears never reach here (guards above), but a
  // stray call must not orphan kinematic members
  if (h.kind === 'building' && h.cluster && h.cluster.blocks.length > 1) {
    releaseHeld(TK.throwBoost);
    return;
  }
  if (h.kind === 'struct_root') {
    const lv = new THREE.Vector3(h.body.velocity.x, h.body.velocity.y, h.body.velocity.z);
    const av = new THREE.Vector3(h.body.angularVelocity.x, h.body.angularVelocity.y, h.body.angularVelocity.z);
    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.releaseBuildingRoot) {
      STRUCTURAL_ASSEMBLIES.releaseBuildingRoot(h.rec, lv, av);
    }
    audioThrow(Math.max(6, spd));
    awardTkXp(Math.min(55, h.mass * 0.05));
    fxReleasePuff(h.body.position);
    tk.held = null;
    tk.lastUseT = nowSec();
    return;
  }
  const b = h.body;
  b.__tkThrowT = nowSec(); // marks TK-thrown — enemy damage gets mastery scaling
  if (b.collisionFilterMask === 1) b.collisionFilterMask = -1;
  if (h.kind === 'nature') {
    audioThrow(spd);
    natureRelease(h.rec, spd);
  } else if (h.kind === 'enemy') {
    enemyRelease(h.rec, { heavy: !!h.heavyPull, isThrow: true }); audioThrow(spd);
  } else if (h.kind === 'car' || h.kind === 'sentry') {
    // kinematic fliers — stay TK/AI driven, never become DYNAMIC
    audioThrow(spd);
    if (h.kind === 'car') carRelease(h.rec, spd); else sentryRelease(h.rec);
  } else {
    _restoreDynamicBody(b, h.rec, h.mass);
    if (h.kind === 'building') { h.rec.state = 'dynamic'; h.rec.collapse = false; if (typeof buildingRubbleRelease === 'function') buildingRubbleRelease(h.rec); }
    if (h.kind === 'drone') droneRelease(h.drone, spd);
    else { if (h.kind === 'lamp') lampRelease(h.rec); if (h.kind === 'axe') axeRelease(h.rec); audioThrow(spd); }
  }
  awardTkXp(h.mass * spd * 0.18 + 3);
  fxReleasePuff(b.position);
  tk.held = null;
  tk.lastUseT = nowSec();
}

// RMB while holding: aimed throw along the camera ray instead of a soft drop.
function releaseHeldThrow() {
  const h = tk.held;
  if (!h) return;
  if (h.kind === 'heavy_group') { releaseHeavyGroup(h, 'throw', TK.hurlBoost); return; }
  // a grown tear can't be aimed — it releases with carry momentum
  if (h.cluster && h.cluster.blocks.length > 1) { releaseHeld(TK.throwBoost); return; }
  if (h.kind === 'struct_root') {
    camera.getWorldDirection(_camDir);
    const lvFrac = tkHeavyLevelFrac();
    const spd = 7.2 + 1.3 * lvFrac; // Smoothly scales 7.2..8.5 m/s up to Lv 100 (Two-Stage Guard cap)
    const dirY = _camDir.y > -0.35 ? Math.max(0.28, _camDir.y + 0.30) : _camDir.y;
    _throwVel.set(_camDir.x, dirY, _camDir.z);
    if (_throwVel.lengthSq() > 1e-6) _throwVel.normalize().multiplyScalar(spd);
    h.body.velocity.set(_throwVel.x, _throwVel.y, _throwVel.z);
    const angSpd = Math.min(1.15, 0.55 + 0.50 * lvFrac);
    h.body.angularVelocity.set(-_camDir.z * angSpd, 0, _camDir.x * angSpd);
    const rPos = h.body.position;
    hurlRelease(h, spd);
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('heavy_throw', 1.35);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('heavy_throw', rPos);
    return;
  }
  throwHurlVelocity(h, _throwVel);
  h.body.velocity.copy(_throwVel);
  const throwSpd = h.body.velocity.length();
  const hPos = h.body.position;
  const isHeavyThrow = !!(h.heavyPull || (h.mass || 0) >= 250);
  hurlRelease(h, throwSpd);
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyThrow ? 'heavy_throw' : 'throw', Math.min(1.45, (isHeavyThrow ? 1.1 : 0.9) + throwSpd * 0.025));
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyThrow ? 'heavy_throw' : 'throw', hPos);
  }
}

// Guided Hurl — same launch as releaseHeldThrow plus a steering tag;
// updateGuided bends the flight toward the live aim point while RMB held
function releaseHeldGuided() {
  const h = tk.held;
  if (!h) return;
  if (h.kind === 'heavy_group') { releaseHeavyGroup(h, 'guided', TK.hurlBoost); return; }
  if (h.cluster && h.cluster.blocks.length > 1) { releaseHeld(TK.throwBoost); return; }
  if (h.kind === 'struct_root') { releaseHeldThrow(); return; }
  throwHurlVelocity(h, _throwVel);
  _throwVel.multiplyScalar(1.08); // slight speed edge for guided steering without breaking controlled caps
  const maxThrow = h.kind === 'car' ? 25.0 : h.kind === 'enemy' ? 29.0 : Math.min(35.0, tkMaxThrowSpeedForMass(h.mass));
  if (_throwVel.length() > maxThrow) _throwVel.setLength(maxThrow);
  h.body.velocity.copy(_throwVel);
  const gPos = h.body.position;
  const isHeavyG = !!(h.heavyPull || (h.mass || 0) >= 250);
  hurlRelease(h, h.body.velocity.length());
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyG ? 'heavy_throw' : 'throw', isHeavyG ? 1.25 : 1.12);
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyG ? 'heavy_throw' : 'throw', gPos);
  }
  const b = h.body;
  // enemies stay KINEMATIC — they fly on e.kbx/kbz/vy, steered separately
  // in updateGuided; everything else needs a DYNAMIC body to be guidable
  if (h.kind === 'enemy') {
    tk.guided.push({ enemy: h.rec, body: b, rec: h.rec, t: nowSec(), mass: h.mass || 1, tier: guidedTier(), sp0: h.body.velocity.length() });
  } else if (b.type === CANNON.Body.DYNAMIC) {
    tk.guided.push({ body: b, rec: h.rec, t: nowSec(), mass: h.mass || 1, tier: guidedTier(), sp0: h.body.velocity.length() });
  }
}

// Pull-mode RMB while holding — the opposite of a yeet: reel the object back
// at you with the same power curve, just pointed inward
function releaseHeldReel() {
  const h = tk.held;
  if (!h) return;
  if (h.kind === 'heavy_group') { releaseHeavyGroup(h, 'reel', 1.0); return; }
  if (h.cluster && h.cluster.blocks.length > 1) { releaseHeld(TK.throwBoost); return; }
  if (h.kind === 'struct_root') {
    camera.getWorldPosition(_camPos);
    _tmpV.copy(_camPos).sub(h.body.position).normalize();
    const spd = Math.min(7.5, 5.0 + 0.6 * prog.level);
    h.body.velocity.set(_tmpV.x * spd, Math.max(1.0, _tmpV.y * spd + 1.0), _tmpV.z * spd);
    h.body.angularVelocity.set(-_tmpV.z * 0.40, 0, _tmpV.x * 0.40);
    hurlRelease(h, spd);
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('heavy_grab', 1.15);
    return;
  }
  const b = h.body;
  camera.getWorldPosition(_camPos);
  _tmpV.copy(_camPos).sub(b.position);
  const dist = _tmpV.length() || 1;
  _tmpV.multiplyScalar(1 / dist);
  const dMult = tkDistMult(dist);
  const pCap = 14 + 2.2 * (prog.level - 1), sCap = 18 + 3 * (prog.level - 1);
  const power = Math.min(pCap, (26 * tkPowerMult() * dMult) / Math.sqrt(h.mass));
  let speed = Math.min(sCap, power * 2.6 + 5);
  const maxThrow = tkMaxThrowSpeedForMass(h.mass);
  if (speed > maxThrow) speed = maxThrow;
  b.velocity.set(_tmpV.x * speed, _tmpV.y * speed + 0.4, _tmpV.z * speed);
  hurlRelease(h, b.velocity.length());
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('pull', 1.0);
}

// Pull-mode RMB — tractor pull: gravity well at the aim point that drags
// the player and every physical object toward it
function tryTractor() {
  if (tk.energy < TK.drainBase * 3 || tk.shockCd > 0) return;
  tk.energy -= 6;
  tk.lastUseT = nowSec();
  tk.shockCd = 0.45;
  const range = tkForceRange(); // mastery-gated reach — 6 m at Lv1
  const t = tk.target;
  let p = (t && t.point && t.dist <= range) ? t.point
    : (typeof shockwaveAimPoint === 'function' ? shockwaveAimPoint(range) : null);
  if (p) {
    camera.getWorldPosition(_camPos);
    const sx = p.x - _camPos.x, sy = p.y - _camPos.y, sz = p.z - _camPos.z;
    if (sx * sx + sy * sy + sz * sz < 1.8 && typeof shockwaveAimPoint === 'function') p = shockwaveAimPoint(range);
  }
  if (typeof environmentTractor === 'function') environmentTractor(p, range);
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('pull', 1.0);
  if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('push', p);
}

// RMB tap — targeted shove + radial shockwave from the aim point
function tryShove() {
  if (tk.energy < TK.drainBase * 3 || tk.shockCd > 0) return;
  tk.energy -= 6;
  tk.lastUseT = nowSec();
  tk.shockCd = 0.45;
  const range = tkForceRange(); // mastery-gated reach — 6 m at Lv1
  let t = tk.target;
  if (t && t.dist > range) t = null; // far targets are beyond the push
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse('push', (t && t.kind === 'struct_root') ? 1.35 : 1.0);
  }

  if (t) {
    if (t.kind === 'site') {
      if (t.rec.breakable) {
        breakSite(t.rec);
        fxSparks(t.point.x, t.point.y, t.point.z);
      }
    } else {
      if (t.kind === 'microprop') {
        const dyn = typeof activateMicroProp === 'function' ? activateMicroProp(t.rec) : null;
        if (dyn) { t.kind = 'microdyn'; t.rec = dyn; t.body = dyn.body; }
        else t = null;
      }
    }
    if (t && t.kind !== 'site') {
      const m = t.kind === 'drone' ? 12 : t.kind === 'sentry' ? (SENTRY.tkMass || 18) : t.kind === 'car' ? (t.rec.mass || 1300) : t.kind === 'enemy' ? ((t.rec.stats && t.rec.stats.mass) || TK.enemyMass) : t.kind === 'voronoi_wall' ? 28 : t.kind === 'struct_root' ? (t.mass || 600) : t.rec.mass;
      if (t.kind === 'struct_root') {
        camera.getWorldDirection(_camDir);
        if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.toppleBuildingRoot) {
          STRUCTURAL_ASSEMBLIES.toppleBuildingRoot(t.rec, _camDir, t.point);
        }
        awardTkXp(Math.min(50, m * 0.04));
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'struct_comp') {
        camera.getWorldDirection(_camDir);
        if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.damageComponent) {
          const imp = _camDir.clone().multiplyScalar(13.5);
          imp.y += 2.2;
          STRUCTURAL_ASSEMBLIES.damageComponent(t.rec, 64, imp, t.point);
        }
        awardTkXp(m * 0.9);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'struct_rebar') {
        camera.getWorldDirection(_camDir);
        if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.ripRebarBundle) {
          const rb = STRUCTURAL_ASSEMBLIES.ripRebarBundle(t.rec, t.point, _camDir);
          if (rb && rb.body) {
            rb.body.wakeUp();
            rb.body.velocity.set(_camDir.x * 12, _camDir.y * 12 + 2.4, _camDir.z * 12);
          }
        }
        awardTkXp(m * 0.8);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'voronoi_wall') {
        camera.getWorldDirection(_camDir);
        if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.fractureBuildingAt) {
          VORONOI_FRACTURE.fractureBuildingAt(t.rec, t.point, t.normal, _camDir, 26, {});
        }
        awardTkXp(m * 0.9);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'building') {
        hitBuildingBlock(t.rec, 20, t.point);
        awardTkXp(m * 0.8);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'nature') {
        natureShove(t.rec);
        awardTkXp(m * 0.8);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else {
        const b = t.body;
        camera.getWorldPosition(_camPos);
        camera.getWorldDirection(_camDir);
        const sdx = t.point.x - _camPos.x, sdy = t.point.y - _camPos.y, sdz = t.point.z - _camPos.z;
        const power = (9 + m * 0.25) * tkDistMult(Math.sqrt(sdx * sdx + sdy * sdy + sdz * sdz));
        b.wakeUp();
        b.velocity.x += _camDir.x * power;
        b.velocity.y += _camDir.y * power + 2.5;
        b.velocity.z += _camDir.z * power;
        if (t.kind === 'enemy' && t.rec) {
          // Route through enemyPush so push sets tkState='push', launches
          // physics tumble, upward pop, ragdoll stagger, and impact damage.
          if (typeof enemyPush === 'function') {
            enemyPush(t.rec, _camDir.x * power, _camDir.y * power + 3.2, _camDir.z * power, TK.shoveDamage, t.point);
          } else {
            const kbs = typeof enemyKbScale === 'function' ? enemyKbScale(t.rec) : 1;
            t.rec.kbx = (t.rec.kbx || 0) + _camDir.x * power * kbs;
            t.rec.kbz = (t.rec.kbz || 0) + _camDir.z * power * kbs;
            t.rec.vy = (_camDir.y * power + 2.5) * kbs;
            t.rec.kbT = Math.max(t.rec.kbT || 0, 0.9);
            damageEnemy(t.rec, TK.shoveDamage, t.point);
          }
        }
        if (t.kind === 'car' && t.rec) {
          // Shoving an enforcer cruiser jolts it sideways and damages its chassis
          const shoveSpd = Math.min(14, 7 + 0.6 * prog.level);
          b.velocity.set(_camDir.x * shoveSpd, Math.max(1.8, _camDir.y * shoveSpd + 2.0), _camDir.z * shoveSpd);
          t.rec.flying = true;
          t.rec.flyT = 0;
          if (typeof damageCar === 'function') damageCar(t.rec, TK.shoveDamage * 2.4, t.point);
        }
        if (t.kind !== 'sentry' && t.kind !== 'car') {
          b.angularVelocity.x += (Math.random() - 0.5) * 6;
          b.angularVelocity.z += (Math.random() - 0.5) * 6;
        }
        awardTkXp(m * 0.8);
        if (t.kind === 'drone') {
          damageDrone(t.drone, TK.shoveDamage, t.point);
          stunDrone(t.drone, 0.9); // startle — it'll recover and flee
        }
        audioShove();
        fxSparks(t.point.x, t.point.y, t.point.z);
      }
    }
  }

  // radial wave — works even with nothing under the crosshair. The aimed
  // enemy/drone already paid its damage above, so it's pre-marked affected
  // and the wave won't double-tap it.
  let wavePt = t && t.point ? t.point : (typeof shockwaveAimPoint === 'function' ? shockwaveAimPoint(range) : null);
  if (typeof environmentShockwave === 'function') {
    let p = wavePt;
    if (p) {
      const sx = p.x - _camPos.x, sy = p.y - _camPos.y, sz = p.z - _camPos.z;
      if (sx * sx + sy * sy + sz * sz < 1.8 && typeof shockwaveAimPoint === 'function') p = shockwaveAimPoint(range);
    }
    wavePt = p;
    const skip = t && (t.kind === 'enemy' || t.kind === 'car' || t.kind === 'microdyn' ? t.rec : t.kind === 'drone' ? t.drone : null);
    environmentShockwave(p, range, skip, TK.shoveDamage);
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis('push', wavePt);
  }
}

function nowSec() { return performance.now() / 1000; }

// ---------- guided hurl ----------
// Steers released hurl bodies toward the live aim point while RMB stays
// held. Aim = tracked target under the crosshair (unless it's the
// projectile itself), else a fixed-distance point down the view ray.
// Direction-only steering at constant speed — heavier objects turn slower.
function updateGuided(dt) {
  if (!tk.guided.length) return;
  const now = nowSec();
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  for (let i = tk.guided.length - 1; i >= 0; i--) {
    const g = tk.guided[i], b = g.body;
    const en = g.enemy || null;
    const dur = GUIDE_DUR[g.tier || 1] || GUIDE_MAX_T;
    if (en) {
      if (en.dead || en.held || now - g.t > dur || !tk.rmb) { tk.guided.splice(i, 1); continue; }
      // landed — ballistic flight is over, guidance is done. Bugs are
      // exempt: they fly on powered hover (vy stays 0) so the check
      // would misfire mid-air; their duration/arrival caps still apply.
      if (en.kind !== 'bug') {
        const ep = b.position;
        const gh = heightAt(ep.x, ep.z) + en.lift;
        if ((en.vy || 0) === 0 && ep.y <= gh + 0.25) { tk.guided.splice(i, 1); continue; }
      }
    } else if (b.type !== CANNON.Body.DYNAMIC || b.sleepState === CANNON.Body.SLEEPING ||
        b.position.y < -500 || now - g.t > dur || !tk.rmb) {
      tk.guided.splice(i, 1); continue;
    }
    let tx, ty, tz;
    const t = tk.target;
    const selfAim = t && t.point && (t.body === b || (g.rec && t.rec === g.rec));
    if (t && t.point && !selfAim) { tx = t.point.x; ty = t.point.y; tz = t.point.z; }
    else {
      tx = _camPos.x + _camDir.x * GUIDE_RANGE;
      ty = _camPos.y + _camDir.y * GUIDE_RANGE;
      tz = _camPos.z + _camDir.z * GUIDE_RANGE;
    }
    _tmpV.set(tx - b.position.x, ty - b.position.y, tz - b.position.z);
    let dist = _tmpV.length();
    // aim point on top of the projectile itself — retarget down the view ray
    if (dist < 1.5) {
      tx = _camPos.x + _camDir.x * GUIDE_RANGE;
      ty = _camPos.y + _camDir.y * GUIDE_RANGE;
      tz = _camPos.z + _camDir.z * GUIDE_RANGE;
      _tmpV.set(tx - b.position.x, ty - b.position.y, tz - b.position.z);
      dist = _tmpV.length();
    }
    // reached the aim point — it has crossed the crosshair; drop guidance
    // so the final stretch flies ballistic instead of over-steering.
    // Held objects launch dead-on the crosshair, so enforce a minimum
    // guide time first or the release would fire on the first frame.
    if (dist < 2.2 && now - g.t >= GUIDE_MIN_T) { tk.guided.splice(i, 1); continue; }
    _tmpV.multiplyScalar(1 / dist);
    const tier = g.tier || 1;
    // higher tiers shrug off mass — heavy blocks are where upgrades matter
    const massK = tier >= 3 ? 0.25 : 0.5;
    const k = Math.min(1, ((GUIDE_STEER[tier] || GUIDE_STEER[1]) / Math.pow(g.mass, massK)) * dt);
    // undying pull adds real speed toward the aim — ramped over ~0.8s
    // so the bend stays visible instead of becoming a straight dart
    if (en) {
      // enemies fly on kbx/kbz/vy — updateEnemies folds them into body
      // velocity (gravity still applies to vy between steer ticks)
      const sp = Math.sqrt((en.kbx || 0) * (en.kbx || 0) + (en.kbz || 0) * (en.kbz || 0) + (en.vy || 0) * (en.vy || 0));
      if (sp < 0.6) { tk.guided.splice(i, 1); continue; }
      const spT = tier >= 4 ? (g.sp0 || sp) * (1 + 0.6 * Math.min(1, (now - g.t) / 0.8)) : sp;
      en.kbx = (en.kbx || 0) + (_tmpV.x * spT - (en.kbx || 0)) * k;
      en.kbz = (en.kbz || 0) + (_tmpV.z * spT - (en.kbz || 0)) * k;
      en.vy = (en.vy || 0) + (_tmpV.y * spT - (en.vy || 0)) * k;
      const ns = Math.sqrt(en.kbx * en.kbx + en.kbz * en.kbz + en.vy * en.vy);
      if (ns > 0.01) { const f = spT / ns; en.kbx *= f; en.kbz *= f; en.vy *= f; }
      continue;
    }
    const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
    if (sp < 0.6) { tk.guided.splice(i, 1); continue; }
    const spT = tier >= 4 ? (g.sp0 || sp) * (1 + 0.6 * Math.min(1, (now - g.t) / 0.8)) : sp;
    b.velocity.x += (_tmpV.x * spT - b.velocity.x) * k;
    b.velocity.y += (_tmpV.y * spT - b.velocity.y) * k;
    b.velocity.z += (_tmpV.z * spT - b.velocity.z) * k;
    // renormalize to target speed — direction change (+pull speed at tier4)
    const ns = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
    if (ns > 0.01) { const f = spT / ns; b.velocity.x *= f; b.velocity.y *= f; b.velocity.z *= f; }
  }
}

// ---------- per-frame ----------
function updateTK(dt, time) {
  // energy regen (nowSec() = performance.now()/1000 — same base as lastUseT)
  if (!tk.held && nowSec() - tk.lastUseT > TK.regenDelay) {
    tk.energy = Math.min(tkEnergyMax(), tk.energy + tkRegen() * dt);
  } else if (tk.held) {
    // channeling feeds you back a little — half regen while holding
    tk.energy = Math.min(tkEnergyMax(), tk.energy + tkRegen() * 0.5 * dt);
  }
  tk.shockCd = Math.max(0, tk.shockCd - dt);
  uiSetEnergy(tk.energy / tkEnergyMax());

  // validate held object still exists
  if (tk.held) {
    const h = tk.held;
    if (h.kind === 'heavy_group') {
      const members = h.members || [];
      for (let i = members.length - 1; i >= 0; i--) {
        const m = members[i];
        const mGone = !m || !m.body || !m.body.position || m.body.position.y < -500 ||
          (m.kind === 'enemy' && m.rec.dead) ||
          (m.kind === 'car' && m.rec.dead) ||
          (m.kind === 'prop' && m.rec.dead) ||
          (m.kind === 'drone' && !droneAlive(m.drone)) ||
          (m.kind === 'sentry' && m.rec.dead) ||
          (m.kind === 'microdyn' && m.rec.dead) ||
          (m.kind === 'voronoi_shard' && m.rec.dead) ||
          (m.kind === 'struct_comp' && m.rec.state === 'broken') ||
          (m.kind === 'struct_rebar' && m.rec.dead) ||
          (m.kind === 'struct_debris' && m.rec.dead);
        if (mGone) members.splice(i, 1);
      }
      if (members.length === 0) { tk.held = null; beamLine.visible = false; }
    } else {
      const gone = (h.kind === 'prop' && h.rec.dead) ||
                   (h.kind === 'nature' && h.rec.dead) ||
                   (h.kind === 'building' && h.rec.state === 'dead') ||
                   (h.kind === 'drone' && !droneAlive(h.drone)) ||
                   (h.kind === 'enemy' && h.rec.dead) ||
                   (h.kind === 'car' && h.rec.dead) ||
                   (h.kind === 'microdyn' && h.rec.dead) ||
                   (h.kind === 'voronoi_shard' && h.rec.dead) ||
                   (h.kind === 'struct_comp' && h.rec.state === 'broken') ||
                   (h.kind === 'struct_rebar' && h.rec.dead) ||
                   (h.kind === 'struct_debris' && h.rec.dead) ||
                   (h.kind === 'struct_root' && (!h.rec.rootHeld || !h.rec.rootBody)) ||
                   !h.body ||
                   h.body.position.y < -500;
      if (gone) { tk.held = null; beamLine.visible = false; }
    }
  }

  // Skip 30 Hz full-scene raycasts while a tether flight is actively pulling
  // a body — neither target highlight nor hurl preview is active mid-flight.
  if (!(tk.held && tk.held.tether)) {
    updateTarget();
  } else {
    selBox.visible = false;
  }
  // armed tether — drop the source if it died, else draw the aim beam
  if (tk.tetherSrc) {
    if (!tk.held && !tetherSrcValid(tk.tetherSrc)) tk.tetherSrc = null;
    if (tk.tetherSrc && !tk.held) {
      const sp = (tk.tetherSrc.body && tk.tetherSrc.body.position) || (tk.tetherSrc.rec && tk.tetherSrc.rec.pos);
      if (sp) {
        beamLine.visible = true;
        const ap = tetherAimPoint();
        setBeam(sp.x, sp.y, sp.z, ap.x, ap.y, ap.z, 0.035);
      }
    }
  } else if (!tk.held) beamLine.visible = false;
  updateGuided(dt);   // deferred hurl threshold + homing steering
  if (tk.pendingThrow > 0) {
    if (!tk.held || nowSec() - tk.pendingThrow >= GUIDE_HOLD_T) {
      const wasHeld = !!tk.held;
      tk.pendingThrow = 0;
      if (wasHeld) {
        if (skillUnlocked('guided')) releaseHeldGuided();
        else if (skillUnlocked('hurl')) releaseHeldThrow();
      }
    }
  }
  if (tk.held) updateHold(dt, time);
  else {
    if (!tk.tetherSrc) beamLine.visible = false;
    tkLight.intensity = 0;
    arcLine.visible = false; arcMarker.visible = false;
  }
  if (typeof updateTearFlights === 'function') updateTearFlights(dt);
  updateHolds(dt);
}

// ---------- HOLD power (MMB) — pin objects in place, tk/sec per prop ----------
function holdEntryMass(t) {
  return t.kind === 'enemy' ? ((t.rec.stats && t.rec.stats.mass) || TK.enemyMass)
    : t.kind === 'drone' ? 12
    : t.kind === 'sentry' ? (SENTRY.tkMass || 18)
    : t.kind === 'car' ? (t.rec.mass || 1300)
    : t.kind === 'lamp' ? (t.rec.mass || 8)
    : t.kind === 'axe' ? (t.rec.mass || 50)
    : t.kind === 'hut' ? t.rec.mass
    : t.kind === 'building' ? (t.rec.mass || 24)
    : (t.rec.mass || (PROP_TYPES[t.rec.type] || {}).mass || 5);
}

function pinTarget(t) {
  const kind = t.kind, rec = t.rec;
  const freeze = (body) => {
    const prev = body.type;
    body.type = CANNON.Body.KINEMATIC;
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    body.wakeUp();
    body.allowSleep = false;
    return prev;
  };
  switch (kind) {
    case 'prop':
      if (rec.dead || (typeof invIsHeldProp === 'function' && invIsHeldProp(rec))) return false;
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t), prevType: freeze(rec.body) });
      return true;
    case 'microprop': {
      const dyn = typeof activateMicroProp === 'function' ? activateMicroProp(rec) : null;
      if (!dyn) return false;
      t.kind = 'microdyn'; t.rec = dyn; t.body = dyn.body;
      tk.holds.push({ kind: 'microdyn', rec: dyn, body: dyn.body, mass: dyn.mass, prevType: freeze(dyn.body) });
      return true;
    }
    case 'microdyn':
      if (rec.dead) return false;
      tk.holds.push({ kind, rec, body: rec.body, mass: rec.mass, prevType: freeze(rec.body) });
      return true;
    case 'voronoi_shard':
    case 'struct_debris':
      if (rec.dead || !rec.body) return false;
      tk.holds.push({ kind, rec, body: rec.body, mass: rec.mass, prevType: freeze(rec.body) });
      return true;
    case 'struct_comp': {
      if (!rec || rec.state === 'broken') return false;
      const comp = (rec.state === 'supported' && typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.ripComponent)
        ? STRUCTURAL_ASSEMBLIES.ripComponent(rec, t.point, t.normal) : rec;
      if (!comp || !comp.body) return false;
      t.body = comp.body;
      tk.holds.push({ kind, rec: comp, body: comp.body, mass: comp.mass, prevType: freeze(comp.body) });
      return true;
    }
    case 'struct_rebar': {
      if (!rec || rec.dead) return false;
      const rb = (!rec.body && typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.ripRebarBundle)
        ? STRUCTURAL_ASSEMBLIES.ripRebarBundle(rec, t.point, t.normal) : rec;
      if (!rb || !rb.body) return false;
      t.body = rb.body;
      tk.holds.push({ kind, rec: rb, body: rb.body, mass: rb.mass, prevType: freeze(rb.body) });
      return true;
    }
    case 'enemy':
      if (rec.dead || rec.held || rec.ridingHut || rec.pinned) return false;
      rec.pinned = true;
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t) });
      return true;
    case 'hut':
      rec.pinned = true;
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t), prevType: freeze(rec.body) });
      return true;
    case 'building': {
      if (!rec || rec.state === 'dead') return false;
      const prevState = rec.state; // 'static' wall vs 'dynamic' rubble
      if (!buildingGrab(rec)) return false;
      const bp = rec.body.position, bq = rec.body.quaternion;
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t), prevState,
        pinPX: bp.x, pinPY: bp.y, pinPZ: bp.z,
        pinQX: bq.x, pinQY: bq.y, pinQZ: bq.z, pinQW: bq.w });
      return true;
    }
    case 'lamp':
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t), prevType: freeze(rec.body) });
      return true;
    case 'axe':
      if (!rec.detached) return false; // still in the boss's hand
      tk.holds.push({ kind, rec, body: rec.body, mass: holdEntryMass(t), prevType: freeze(rec.body) });
      return true;
    case 'drone':
      if (!t.drone || !droneAlive(t.drone)) return false;
      droneGrab(t.drone);
      tk.holds.push({ kind, rec, drone: t.drone, body: t.drone.body, mass: 12 });
      return true;
    default:
      return false; // nature/sites/treeparts can't be pinned
  }
}

function unpinHold(h) {
  switch (h.kind) {
    case 'enemy': h.rec.pinned = false; break;
    case 'drone': if (h.drone) droneRelease(h.drone, 0); break;
    case 'building': {
      const blk = h.rec, b = h.body, bp = b.position, bq = b.quaternion;
      // an intact wall block that never shifted while pinned reseats as
      // static — only rubble-at-pin-time (or somehow moved) stays debris
      const unmoved = h.prevState === 'static' &&
        Math.abs(bp.x - h.pinPX) < 0.02 && Math.abs(bp.y - h.pinPY) < 0.02 &&
        Math.abs(bp.z - h.pinPZ) < 0.02 &&
        Math.abs(bq.x * h.pinQX + bq.y * h.pinQY + bq.z * h.pinQZ + bq.w * h.pinQW) > 0.9999;
      if (unmoved && typeof buildingBlockRestStatic === 'function') {
        buildingBlockRestStatic(blk);
      } else {
        blk.state = 'dynamic';
        b.type = CANNON.Body.DYNAMIC;
        b.wakeUp();
        if (typeof buildingRubbleRelease === 'function') buildingRubbleRelease(blk);
      }
      break;
    }
    default:
      if (h.kind === 'hut') h.rec.pinned = false;
      if (h.prevType && h.prevType !== CANNON.Body.DYNAMIC) {
        h.body.type = h.prevType;
        h.body.allowSleep = true;
        h.body.wakeUp();
      } else {
        _restoreDynamicBody(h.body, h.rec, h.mass);
      }
      break;
  }
}

function releaseAllHolds() {
  for (const h of tk.holds) unpinHold(h);
  tk.holds.length = 0;
}

// MMB while carrying — settle the held object exactly where it hangs
// and pin it there, converting the carry into a drain-cost pin
function pinHeldObject() {
  const h = tk.held;
  if (!h) return false;
  // a grown tear is too big to pin — release it first
  if (h.cluster && h.cluster.blocks.length > 1) { audioDenied(); return false; }
  if (h.kind === 'nature' || h.kind === 'site' || h.kind === 'treepart' || h.kind === 'struct_root' ||
      h.kind === 'heavy_group' ||
      h.kind === 'car' || h.kind === 'sentry' || // fliers & whole buildings manage their own state
      (h.kind === 'enemy' && (h.rec.dead || h.rec.ridingHut)) ||
      (h.kind === 'axe' && !h.rec.detached) ||
      tk.holds.length >= TK.holdMax) { audioDenied(); return false; }
  const kind = h.kind, rec = h.rec, drone = h.drone, mass = h.mass;
  h.body.velocity.set(0, 0, 0);
  h.body.angularVelocity.set(0, 0, 0);
  releaseHeld(0); // hand it back to the world with no throw
  h.body.velocity.set(0, 0, 0);
  h.body.angularVelocity.set(0, 0, 0);
  if (kind === 'enemy') {
    rec.pinned = true;
    tk.holds.push({ kind, rec, body: rec.body, mass });
  } else if (kind === 'drone') {
    droneGrab(drone);
    tk.holds.push({ kind, rec, drone, body: drone.body, mass: 12 });
  } else {
    const prev = h.body.type === CANNON.Body.KINEMATIC ? CANNON.Body.DYNAMIC : h.body.type;
    h.body.type = CANNON.Body.KINEMATIC;
    h.body.allowSleep = false;
    h.body.wakeUp();
    if (kind === 'hut') rec.pinned = true; // door locks while pinned
    tk.holds.push({ kind, rec, body: h.body, mass, prevType: prev });
  }
  const cost = TK.holdDrainBase + mass * TK.holdDrainMass;
  uiToast('PINNED', kind + ' — ' + cost.toFixed(1) + ' tk/s');
  fxGrabBurst(h.body.position);
  return true;
}

function tryToggleHold() {
  if (!skillUnlocked('pin')) { denySkill('pin'); return; }
  if (tk.held) { pinHeldObject(); return; }
  const t = tk.target;
  if (!t) { audioDenied(); return; }
  const i = tk.holds.findIndex(h => (t.body && h.body === t.body) || h.rec === t.rec);
  if (i >= 0) {
    const h = tk.holds[i];
    tk.holds.splice(i, 1);
    unpinHold(h);
    audioUi();
    return;
  }
  if (tk.holds.length >= TK.holdMax) { uiToast('HOLD LIMIT', TK.holdMax + ' pins max'); audioDenied(); return; }
  if (pinTarget(t)) {
    const h = tk.holds[tk.holds.length - 1];
    const cost = TK.holdDrainBase + h.mass * TK.holdDrainMass;
    uiToast('PINNED', h.kind + ' — ' + cost.toFixed(1) + ' tk/s');
    audioGrab();
    const fp = (h.body && h.body.position) || (t.body && t.body.position) || (t.rec && t.rec.pos);
    if (fp) fxGrabBurst(fp);
  } else audioDenied();
}

// per-frame drain + cleanup; empty energy fizzles every pin loose
function updateHolds(dt) {
  if (!tk.holds.length) return;
  let drain = 0;
  for (let i = tk.holds.length - 1; i >= 0; i--) {
    const h = tk.holds[i];
    const dead = (h.kind === 'enemy' && h.rec.dead) ||
      (h.kind === 'prop' && h.rec.dead) ||
      (h.kind === 'building' && h.rec.state === 'dead') ||
      (h.kind === 'microdyn' && h.rec.dead) ||
      (h.kind === 'struct_comp' && h.rec.state === 'broken') ||
      (h.kind === 'struct_rebar' && h.rec.dead) ||
      (h.kind === 'struct_debris' && h.rec.dead) ||
      (h.kind === 'drone' && !droneAlive(h.drone));
    if (dead) { unpinHold(h); tk.holds.splice(i, 1); continue; }
    drain += TK.holdDrainBase + h.mass * TK.holdDrainMass;
  }
  tk.energy -= drain * dt;
  awardTkXp(drain * dt * 0.4);
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseAllHolds();
    uiToast('FOCUS LOST', 'all pins released');
  }
}

function updateHold(dt, time) {
  const h = tk.held;
  const b = h.body;

  // hold point: dead-center on the view ray — or the scripted path
  // position while a tether flight steers the object to its destination
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const tr = h.tether;
  if (tr) {
    tr.t += dt / tr.dur;
    const te = Math.min(1, tr.t); // linear — constant pull speed; the
    // arrival release keeps the velocity, so it SLAMS in, not drifts
    const u = 1 - te, u2 = u * u, te2 = te * te;
    _holdPoint.set(
      u2 * tr.from.x + 2 * u * te * tr.ctrl.x + te2 * tr.to.x,
      u2 * tr.from.y + 2 * u * te * tr.ctrl.y + te2 * tr.to.y,
      u2 * tr.from.z + 2 * u * te * tr.ctrl.z + te2 * tr.to.z);
  } else {
    _holdPoint.copy(_camPos).addScaledVector(_camDir, tk.holdDist);
  }

  // seismic tear — the grip spreads on a timer for ANY cluster size
  // (a fresh grab is a 1-block cluster; growth must tick before the
  // rigid-carry branch below can ever engage). Tether flights never grow.
  const cl = h.cluster;
  if (cl && !h.tether) {
    cl.growT += dt;
    if (cl.growT >= (typeof seismicGrowInterval === 'function' ? seismicGrowInterval() : SEISMIC_GROW_T)) {
      cl.growT = 0;
      if (typeof buildingClusterGrow === 'function') buildingClusterGrow(h);
    }
  }

  // Heavy-pull multi-target 10m radius hold: levitates and carries all captured
  // troops, vehicles, props, shards, and debris together in a hovering vortex.
  if (h.kind === 'heavy_group') {
    updateHeavyGroupHold(h, dt, time);
    return;
  }

  // Heavy-pull whole-building root assembly hold: lifts, translates, and tilts the
  // entire modular building synchronously using heavy-pull force scaling!
  if (h.kind === 'struct_root') {
    updateStructuralRootHold(h, dt, time);
    return;
  }

  // a grown cluster is carried as ONE rigid translation: every member
  // shares the same velocity, the grabbed point tracks the crosshair,
  // and there is no pivot torque (you carry a building, not juggle it).
  // Single-block clusters keep the normal grip path.
  if (cl && cl.blocks.length > 1 && !h.tether) {
    updateClusterHold(h, cl, dt, time);
    return;
  }

  // point grip — world offset from body center to the seized surface point
  let rX = 0, rY = 0, rZ = 0;
  const hasGrip = !!h.grabLocal;
  if (hasGrip) {
    _gQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    _gV.copy(h.grabLocal).applyQuaternion(_gQ);
    rX = _gV.x; rY = _gV.y; rZ = _gV.z;
  }

  // spring error measured at the GRAB POINT — it rides the crosshair and
  // the body pivots around it (ungripped kinds measure at the center)
  _gE.set(_holdPoint.x - b.position.x - rX,
          _holdPoint.y - b.position.y - rY,
          _holdPoint.z - b.position.z - rZ);
  // tether arrival — grab point reached the DESTINATION (not the moving
  // path point, which the object can outrun at high level): release
  // WITH impact velocity boosted so it crashes in like a magnetized
  // slam. Radius scales with speed so fast grabs can't tunnel past it
  // between frames. tr.t>1.6 failsafe for objects that can't keep up.
  if (tr) {
    const gx = b.position.x + rX - tr.to.x;
    const gy = b.position.y + rY - tr.to.y;
    const gz = b.position.z + rZ - tr.to.z;
    const arriveR = 0.55 + (tr.speed || 10) * dt * 1.5;
    if (gx * gx + gy * gy + gz * gz < arriveR * arriveR || tr.t > 1.6) {
      releaseHeld(1.4);
      return;
    }
  }
  const lvFrac = tkHeavyLevelFrac();
  const pullGain = (h.heavyPull || h.kind === 'car') ? (6.8 + 3.2 * lvFrac) : 6.5;
  _tmpV.copy(_gE).multiplyScalar(pullGain);
  const liftQ = tkLiftMult() * (0.55 + 0.45 * Math.min(1, tk.energy / tkEnergyMax()));
  const baseMax = Math.min(26 + 3 * prog.level, (30 * tkPowerMult()) / Math.sqrt(h.mass));
  let maxSpeed = Math.max(1.1, baseMax * liftQ * tkDistMult(_camPos.distanceTo(b.position)));
  if (h.kind === 'car') {
    maxSpeed = Math.max(maxSpeed, 14.0 + 9.0 * lvFrac);
  } else if (h.heavyPull) {
    maxSpeed = Math.max(maxSpeed, 6.0 + 4.0 * lvFrac);
  }
  // crosshair lag — the further the object trails the hold point, the
  // harder the grip drags it back (up to ~2x), so distant corrections
  // and slams accelerate instead of crawling at the normal cap
  const lag = _tmpV.length() / pullGain;
  maxSpeed *= 1 + Math.min(1, lag / 14) * 0.9;
  // tether flight ignores carry-strength caps — the pull itself moves
  // the object; 1.35x headroom covers the arc's extra path length
  if (tr) maxSpeed = Math.max(maxSpeed, (tr.speed || 10) * 1.35);
  // SLAM: yanking a held enemy downward gets its own speed cap — faster
  // than gravity, scaling with mastery and eased by mass (the boss resists)
  if (h.kind === 'enemy' && _tmpV.y < -0.5) {
    const slamCap = (16 + 14 * lvFrac) / Math.sqrt(h.mass / 70);
    if (slamCap > maxSpeed) maxSpeed = slamCap;
  }
  // CCD & Velocity Guard: clamp max carry speed based on object mass (vehicles keep agile pull-in)
  const massCap = h.kind === 'car' ? (16.0 + 7.0 * lvFrac) : tkMaxSpeedForMass(h.mass, !!tr);
  if (maxSpeed > massCap) maxSpeed = massCap;
  const sp = _tmpV.length();
  if (sp > maxSpeed) _tmpV.multiplyScalar(maxSpeed / sp);

  // rotational surface velocity at the grab point (ω × r) — subtract it so
  // the CENTER velocity produces the desired grab-point motion
  if (hasGrip) {
    const ox = b.angularVelocity.x, oy = b.angularVelocity.y, oz = b.angularVelocity.z;
    _tmpV.x -= oy * rZ - oz * rY;
    _tmpV.y -= oz * rX - ox * rZ;
    _tmpV.z -= ox * rY - oy * rX;
  }

  // smooth velocity (kinematic bodies move by velocity)
  const k = Math.min(1, dt * 9);
  b.velocity.x += (_tmpV.x - b.velocity.x) * k;
  b.velocity.y += (_tmpV.y - b.velocity.y) * k;
  b.velocity.z += (_tmpV.z - b.velocity.z) * k;

  // Validation pass: NaN / Infinity Guard on held body velocity
  if (!Number.isFinite(b.velocity.x) || !Number.isFinite(b.velocity.y) || !Number.isFinite(b.velocity.z)) {
    b.velocity.set(0, 0, 0);
  }

  // building blocks stay perfectly aligned near the seize point — grip
  // torque (and any spin) only engages once the block is pulled
  // BUILDING_ROT_LOCK metres from where it was grabbed
  const rotLocked = h.kind === 'building' && h.grabOrigin &&
    (b.position.x - h.grabOrigin.x) ** 2 +
    (b.position.y - h.grabOrigin.y) ** 2 +
    (b.position.z - h.grabOrigin.z) ** 2 < BUILDING_ROT_LOCK * BUILDING_ROT_LOCK;

  // grip torque — spring pull + gravity about the center, integrated into
  // angularVelocity so the body swings and pivots like a real held object
  if (hasGrip && h.gripI && !rotLocked) {
    const iU = h.gripI;
    const ax = _gE.x * GRIP_TQ_SPRING, ay = _gE.y * GRIP_TQ_SPRING - GRIP_TQ_GRAV, az = _gE.z * GRIP_TQ_SPRING;
    // τ/m = r × a (specific torque — mass cancels)
    const tx = rY * az - rZ * ay;
    const ty = rZ * ax - rX * az;
    const tz = rX * ay - rY * ax;
    const sc = GRIP_TQ_SCALE * dt / iU;
    let wx = b.angularVelocity.x + tx * sc;
    let wy = b.angularVelocity.y + ty * sc;
    let wz = b.angularVelocity.z + tz * sc;
    const df = 1 - Math.min(1, dt * GRIP_ANG_DAMP);
    wx *= df; wy *= df; wz *= df;
    const wm = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (wm > GRIP_ANG_MAX) { const f = GRIP_ANG_MAX / wm; wx *= f; wy *= f; wz *= f; }
    b.angularVelocity.set(wx, wy, wz);
  } else if (rotLocked) {
    // locked grip — kill all spin so the block stays perfectly aligned
    b.angularVelocity.set(0, 0, 0);
  } else {
    // damp tumble while carried, keep a hint of spin
    b.angularVelocity.x *= (1 - Math.min(1, dt * 4));
    b.angularVelocity.z *= (1 - Math.min(1, dt * 4));
  }

  // CCD & Velocity Guard: clamp angular velocity for massive objects
  const maxAng = tkMaxAngVelForMass(h.mass);
  const curAng = Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z);
  if (curAng > maxAng && curAng > 1e-4) {
    b.angularVelocity.scale(maxAng / curAng, b.angularVelocity);
  }
  if (!Number.isFinite(b.angularVelocity.x) || !Number.isFinite(b.angularVelocity.y) || !Number.isFinite(b.angularVelocity.z)) {
    b.angularVelocity.set(0, 0, 0);
  }

  // early-game strain: weak grips sag and crawl near the ground
  if (h.kind === 'prop' && h.rec && !h.rec.dead) {
    const gh = heightAt(b.position.x, b.position.z);
    const clearance = b.position.y - (gh + h.rec.support);
    if (clearance < 0.9) {
      const strain = (1 - liftQ) * (0.6 + 0.4 * (1 - Math.min(1, tk.energy / tkEnergyMax())));
      b.velocity.x *= (1 - Math.min(1, dt * 2.2 * strain));
      b.velocity.z *= (1 - Math.min(1, dt * 2.2 * strain));
      b.velocity.y -= (5 + 9 * strain) * dt;
      if (b.velocity.y < -1.4) b.velocity.y = -1.4;
    }
  }

  // CCD & Velocity Guard: Restrict Continuous Collision Detection sweeps to objects <= 85 kg
  const heldMassVal = h.mass || (b ? b.mass : 10) || 10;
  if (heldMassVal <= TK_CCD_MASS_THRESHOLD) {
    if (h.kind === 'building' && typeof buildingHeldCollide === 'function') buildingHeldCollide(h, time);
    else if (h.kind === 'prop' && typeof heldPropCollide === 'function') heldPropCollide(h);
    if (typeof heldPlowCollide === 'function') heldPlowCollide(h);
    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.checkHeldImpact) {
      STRUCTURAL_ASSEMBLIES.checkHeldImpact(h);
    }
  }

  // lowest-corner ground clamp — the free end of a pivoted grip rests on
  // terrain instead of clipping through while the seized point stays up
  if (hasGrip) {
    let minY;
    if (h.grabSphere !== undefined) {
      minY = b.position.y - h.grabSphere;
    } else if (h.grabCorners) {
      _gQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      minY = Infinity;
      for (const c of h.grabCorners) {
        _gV.copy(c).applyQuaternion(_gQ);
        const wy = b.position.y + _gV.y;
        if (wy < minY) minY = wy;
      }
    }
    if (minY !== undefined) {
      const floor = heightAt(b.position.x, b.position.z) + GRIP_LIFT;
      if (minY < floor) {
        b.velocity.y += (floor - minY) * 10;
        b.angularVelocity.x *= 0.6; b.angularVelocity.z *= 0.6;
      }
    }
  }

  // energy drain ∝ mass, softened by mastery — plus XP for the effort.
  // Seismic clusters (even a 1-block seed) drain at the reduced cluster
  // rate: structure-tearing is a slow burn, not a per-kg fizzle.
  const drainK = h.cluster ? CLUSTER_DRAIN_K : (h.kind === 'enemy' ? 0.06 : 1);
  tk.energy -= (TK.drainBase + h.mass * TK.drainPerMass * drainK) * tkDrainMult() * dt;
  awardTkXp(h.mass * dt * 0.5);
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseHeld(TK.throwBoost * 0.8); // fizzle-release still throws a bit
    return;
  }

  // fx: beam + marker + light + occasional motes
  const bp = b.position;
  beamLine.visible = true;
  let bx0 = _camPos.x, by0 = _camPos.y - 0.25, bz0 = _camPos.z;
  let bx1 = bp.x, by1 = bp.y, bz1 = bp.z;
  if (tr) { bx0 = bp.x; by0 = bp.y; bz0 = bp.z; bx1 = tr.to.x; by1 = tr.to.y; bz1 = tr.to.z; }
  // beam width scales with held tonnage — pebbles get a thread,
  // tower-seeds get a lance
  setBeam(bx0, by0, bz0, bx1, by1, bz1, 0.028 + Math.min(0.055, h.mass / 6000));
  const midX = (bx0 + bx1) / 2, midY = (by0 + by1) / 2, midZ = (bz0 + bz1) / 2;
  tkLight.position.set(midX, midY, midZ);
  tkLight.intensity = 0.9;
  if (Math.random() < dt * 22) fxTkMotes(bp.x, bp.y, bp.z);

  // RMB hurl preview — skip during tether flight (hurl is inactive mid-tether)
  if (!tr && skillUnlocked('hurl')) updateThrowArc(h);
  else { arcLine.visible = false; arcMarker.visible = false; }
}

// Rigid carry for a grown seismic cluster — every member shares one
// smoothed velocity toward the hold point (grab point tracks the
// crosshair via the constant world grab offset). Mass sets the speed
// ceiling: pebbles dart, towers lumber. Includes its own collide,
// terrain clamp, growth tick, energy drain and beam tail.
function updateClusterHold(h, cl, dt, time) {
  const anchor = h.rec, ab = anchor.body;
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _holdPoint.copy(_camPos).addScaledVector(_camDir, tk.holdDist);

  // desired velocity: grabbed surface point → hold point
  _gE.set(_holdPoint.x - ab.position.x - cl.grabOff.x,
          _holdPoint.y - ab.position.y - cl.grabOff.y,
          _holdPoint.z - ab.position.z - cl.grabOff.z);
  _tmpV.copy(_gE).multiplyScalar(6.5);
  const massCap = tkMaxSpeedForMass(cl.mass, false);
  const maxSp = Math.max(3.5, Math.min(massCap, 16 - cl.mass / 900));
  const sp0 = _tmpV.length();
  if (sp0 > maxSp) _tmpV.multiplyScalar(maxSp / sp0);
  const k = Math.min(1, dt * 9);
  cl.svx += (_tmpV.x - cl.svx) * k;
  cl.svy += (_tmpV.y - cl.svy) * k;
  cl.svz += (_tmpV.z - cl.svz) * k;
  if (!Number.isFinite(cl.svx) || !Number.isFinite(cl.svy) || !Number.isFinite(cl.svz)) {
    cl.svx = 0; cl.svy = 0; cl.svz = 0;
  }

  // world AABB + lowest underside in one pass — the cluster is yaw-only
  // so per-block half extents rotate exactly like buildingHeldCollide
  const brec = anchor.rec;
  const c = Math.abs(brec.cos), sn = Math.abs(brec.sin);
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
  let lowY = Infinity, lowX = 0, lowZ = 0;
  for (const blk of cl.blocks) {
    const bp = blk.body.position;
    const wx = Math.abs(blk.hx * c) + Math.abs(blk.hz * sn) + 0.1;
    const wz = Math.abs(blk.hx * sn) + Math.abs(blk.hz * c) + 0.1;
    const wy = blk.hy + 0.1;
    if (bp.x - wx < x0) x0 = bp.x - wx; if (bp.x + wx > x1) x1 = bp.x + wx;
    if (bp.y - wy < y0) y0 = bp.y - wy; if (bp.y + wy > y1) y1 = bp.y + wy;
    if (bp.z - wz < z0) z0 = bp.z - wz; if (bp.z + wz > z1) z1 = bp.z + wz;
    const bot = bp.y - blk.hy;
    if (bot < lowY) { lowY = bot; lowX = bp.x; lowZ = bp.z; }
  }
  cl.midX = (x0 + x1) * 0.5; cl.midY = (y0 + y1) * 0.5; cl.midZ = (z0 + z1) * 0.5;

  // terrain clamp — the lowest member rests on the ground, not inside it
  const floor = heightAt(lowX, lowZ) + 0.05;
  if (lowY < floor) cl.svy += (floor - lowY) * 10;

  // structure collision — push-out + wrecking hits, cluster-wide
  if (typeof buildingClusterCollide === 'function') buildingClusterCollide(h, time);

  // shared velocity for every member (kinematic bodies integrate it)
  for (const blk of cl.blocks) {
    const bb = blk.body;
    bb.velocity.set(cl.svx, cl.svy, cl.svz);
    bb.angularVelocity.set(0, 0, 0);
  }
  ab.velocity.set(cl.svx, cl.svy, cl.svz); // anchor mirrors for release speed

  // energy drain — cluster mass is tonnage, so the per-kg rate is scaled
  // to 2%: carrying a tower is draining, not instantly fatal
  tk.energy -= (TK.drainBase + h.mass * TK.drainPerMass * CLUSTER_DRAIN_K) * tkDrainMult() * dt;
  awardTkXp(cl.mass * dt * 0.02);
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseHeld(TK.throwBoost * 0.8);
    return;
  }

  // fx: beam to the cluster's center + light + motes
  beamLine.visible = true;
  setBeam(_camPos.x, _camPos.y - 0.25, _camPos.z, cl.midX, cl.midY, cl.midZ, 0.045);
  tkLight.position.set((_camPos.x + cl.midX) * 0.5, (_camPos.y - 0.25 + cl.midY) * 0.5, (_camPos.z + cl.midZ) * 0.5);
  tkLight.intensity = 0.9;
  if (Math.random() < dt * 22) fxTkMotes(cl.midX, cl.midY, cl.midZ);

  // no arc preview — a grown tear can't be aimed (RMB releases with
  // carry momentum); a still-single cluster member can hurl normally
  if (skillUnlocked('hurl') && cl.blocks.length <= 1) updateThrowArc(h);
  else { arcLine.visible = false; arcMarker.visible = false; }
}

// Heavy-pull carry/lift/tilt controller for an entire modular building root assembly.
// Higher force scaling lets the player lift, lean, twist, and topple whole structures
// while every column, slab, wall panel, glazing, and rebar skeleton moves synchronously.
function updateStructuralRootHold(h, dt, time) {
  const asm = h.rec;
  const b = h.body;
  if (!asm || !b || !asm.rootHeld) return;

  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _holdPoint.copy(_camPos).addScaledVector(_camDir, tk.holdDist);

  // World lever arm from building center to seized grab point
  _gQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
  _gV.copy(h.grabLocal).applyQuaternion(_gQ);
  const rX = _gV.x, rY = _gV.y, rZ = _gV.z;

  // Error from seized surface point to live aim hold point
  _gE.set(
    _holdPoint.x - (b.position.x + rX),
    _holdPoint.y - (b.position.y + rY),
    _holdPoint.z - (b.position.z + rZ)
  );

  // Critically-damped heavy-pull scaling across Lv 1..100: brisk pull-in at all levels
  // without high-level spring oscillation or exceeding the 7.5 m/s massive building cap.
  const lvFrac = tkHeavyLevelFrac();
  const pullGain = 5.0 + 4.0 * lvFrac;
  const maxSp = Math.min(tkMaxSpeedForMass(h.mass || 1500, false), 6.6 + 0.9 * lvFrac);
  _tmpV.copy(_gE).multiplyScalar(pullGain);
  const sp = _tmpV.length();
  if (sp > maxSp && sp > 1e-4) _tmpV.multiplyScalar(maxSp / sp);

  const k = Math.min(1, dt * (8.5 + 5.5 * lvFrac));
  b.velocity.x += (_tmpV.x - b.velocity.x) * k;
  b.velocity.y += (_tmpV.y - b.velocity.y) * k;
  b.velocity.z += (_tmpV.z - b.velocity.z) * k;

  // Genuine overturning tilt torque: τ = r × pullError — pulling the upper half sideways
  // levers and tilts the entire tower over like a real physical monolith!
  const tx = rY * _gE.z - rZ * _gE.y;
  const ty = rZ * _gE.x - rX * _gE.z;
  const tz = rX * _gE.y - rY * _gE.x;
  const tqScale = ((4.5 + 2.5 * lvFrac) * dt) / Math.max(12, h.gripI || 24);
  let wx = b.angularVelocity.x + tx * tqScale;
  let wy = b.angularVelocity.y + ty * tqScale * 0.45;
  let wz = b.angularVelocity.z + tz * tqScale;
  const damp = Math.exp(-dt * 3.2);
  wx *= damp; wy *= damp; wz *= damp;
  const wMax = Math.min(1.15, tkMaxAngVelForMass(h.mass || 1500));
  const wm = Math.hypot(wx, wy, wz);
  if (wm > wMax) { const f = wMax / wm; wx *= f; wy *= f; wz *= f; }
  b.angularVelocity.set(wx, wy, wz);

  // 8-corner terrain clamp so tilting a building pivots cleanly on its grounded edge
  if (h.grabCorners) {
    let minY = Infinity;
    for (let i = 0; i < h.grabCorners.length; i++) {
      _gV.copy(h.grabCorners[i]).applyQuaternion(_gQ);
      const wyCorner = b.position.y + _gV.y;
      if (wyCorner < minY) minY = wyCorner;
    }
    const floor = heightAt(b.position.x, b.position.z) + 0.05;
    if (minY < floor) {
      b.position.y += (floor - minY) * 0.65;
      if (b.velocity.y < 0) b.velocity.y = 0;
    }
  }

  // Sync every modular component (columns, slabs, walls, glazing, rebar) to the root body
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.syncBuildingRootTransform) {
    STRUCTURAL_ASSEMBLIES.syncBuildingRootTransform(asm);
  }

  // Heavy-pull reduced energy burn (scales with CLUSTER_DRAIN_K so carrying a building is dramatic, not instant fizzle)
  tk.energy -= (TK.drainBase * 1.4 + h.mass * TK.drainPerMass * CLUSTER_DRAIN_K * 0.65) * tkDrainMult() * dt;
  awardTkXp(Math.min(40, h.mass * 0.025) * dt);
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseHeld(TK.throwBoost * 0.85);
    return;
  }

  // Thick heavy TK beam + light + dust motes
  const bp = b.position;
  beamLine.visible = true;
  setBeam(_camPos.x, _camPos.y - 0.25, _camPos.z, bp.x + rX, bp.y + rY, bp.z + rZ, 0.062);
  tkLight.position.set((_camPos.x + bp.x) * 0.5, (_camPos.y + bp.y) * 0.5, (_camPos.z + bp.z) * 0.5);
  tkLight.intensity = 1.25;
  if (Math.random() < dt * 28) fxTkMotes(bp.x + rX, bp.y + rY, bp.z + rZ);
  arcLine.visible = false;
  arcMarker.visible = false;
}

// Heavy-pull 10m multi-target hold controller: smoothly carries all captured
// enemy troops, vehicle entities (`cars`), props, and debris in a levitating cluster.
function updateHeavyGroupHold(h, dt, time) {
  const members = h.members;
  const anchor = h.body;
  if (!anchor || !members || members.length === 0) return;

  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _holdPoint.copy(_camPos).addScaledVector(_camDir, tk.holdDist);
  const floorAtHold = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(_holdPoint.x, _holdPoint.z) : heightAt(_holdPoint.x, _holdPoint.z)) + 1.8;
  if (_holdPoint.y < floorAtHold) _holdPoint.y = floorAtHold;

  // Brisk, critically damped anchor & member pull-in across Lv 1..100
  const lvFrac = tkHeavyLevelFrac();
  _gE.set(
    _holdPoint.x - anchor.position.x,
    _holdPoint.y - anchor.position.y,
    _holdPoint.z - anchor.position.z
  );
  const anchorGain = 6.8 + 5.7 * lvFrac;
  const maxSp = 12.0 + 10.0 * lvFrac;
  _tmpV.copy(_gE).multiplyScalar(anchorGain);
  const sp = _tmpV.length();
  if (sp > maxSp && sp > 1e-4) _tmpV.multiplyScalar(maxSp / sp);

  const k = Math.min(1, dt * (9.0 + 6.5 * lvFrac));
  h.svx += (_tmpV.x - h.svx) * k;
  h.svy += (_tmpV.y - h.svy) * k;
  h.svz += (_tmpV.z - h.svz) * k;
  if (!Number.isFinite(h.svx + h.svy + h.svz)) { h.svx = 0; h.svy = 0; h.svz = 0; }

  anchor.velocity.set(h.svx, h.svy, h.svz);
  anchor.position.x += h.svx * dt;
  anchor.position.y += h.svy * dt;
  anchor.position.z += h.svz * dt;

  // Drive each captured member briskly into its levitating vortex slot around anchor
  const tNow = time || 0;
  const mGain = 7.8 + 7.2 * lvFrac; // dt*15 <= 0.25 at 60Hz -> brisk pull-in with zero overshoot
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const mb = m.body;
    if (!mb || !mb.position) continue;
    const ph = m.orbitPhase || 0;
    const bob = Math.sin(tNow * 2.6 + ph) * 0.22;
    const swirl = Math.cos(tNow * 1.4 + ph) * 0.16;
    const tx = anchor.position.x + m.offset.x + swirl;
    const tz = anchor.position.z + m.offset.z - swirl;
    const gY = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(tx, tz) : heightAt(tx, tz)) + (m.clearance || 0.6) + 0.35;
    const ty = Math.max(gY, anchor.position.y + m.offset.y + bob);

    let vx = (tx - mb.position.x) * mGain + h.svx * 0.85;
    let vy = (ty - mb.position.y) * mGain + h.svy * 0.85;
    let vz = (tz - mb.position.z) * mGain + h.svz * 0.85;
    const mCap = m.kind === 'car'
      ? (16.0 + 8.0 * lvFrac)
      : m.kind === 'enemy'
        ? (18.0 + 10.0 * lvFrac)
        : Math.min(tkMaxSpeedForMass(m.mass || 20, false), 16.0 + 10.0 * lvFrac);
    const mSp = Math.hypot(vx, vy, vz);
    if (mSp > mCap && mSp > 1e-4) {
      const f = mCap / mSp;
      vx *= f; vy *= f; vz *= f;
    }
    if (!Number.isFinite(vx + vy + vz)) { vx = 0; vy = 0; vz = 0; }
    mb.velocity.set(vx, vy, vz);

    if (m.kind === 'car') {
      if (mb.angularVelocity) {
        mb.angularVelocity.set(
          Math.sin(tNow * 1.3 + ph) * 0.32,
          0.25,
          Math.cos(tNow * 1.1 + ph) * 0.28
        );
      }
      if (typeof carSyncVisual === 'function') carSyncVisual(m.rec);
    } else if (m.kind !== 'enemy' && mb.angularVelocity) {
      const angCap = Math.min(1.4, tkMaxAngVelForMass(m.mass || 10));
      mb.angularVelocity.set(
        Math.sin(tNow * 1.7 + ph) * angCap * 0.45,
        angCap * 0.35,
        Math.cos(tNow * 1.5 + ph) * angCap * 0.45
      );
    }
  }

  // Reduced heavy-cluster energy drain (~18-24/s so lifting a squad + vehicle feels weighty without instant fizzle)
  const groupDrain = TK.drainBase * 1.6 + Math.min(20, members.length * 1.5 + Math.sqrt(Math.max(1, h.mass)) * 0.22);
  tk.energy -= groupDrain * tkDrainMult() * dt;
  awardTkXp(Math.min(45, h.mass * 0.03 + members.length * 0.8) * dt);
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseHeld(TK.throwBoost * 0.85);
    return;
  }

  // Thick heavy TK beam + light + motes across captured cluster
  beamLine.visible = true;
  setBeam(_camPos.x, _camPos.y - 0.25, _camPos.z, anchor.position.x, anchor.position.y, anchor.position.z, 0.058);
  tkLight.position.set(
    (_camPos.x + anchor.position.x) * 0.5,
    (_camPos.y + anchor.position.y) * 0.5,
    (_camPos.z + anchor.position.z) * 0.5
  );
  tkLight.intensity = 1.2;
  if (Math.random() < dt * 28) {
    const sample = members[Math.floor(Math.random() * members.length)];
    const spPos = (sample && sample.body && sample.body.position) || anchor.position;
    fxTkMotes(spPos.x, spPos.y, spPos.z);
  }
  arcLine.visible = false;
  arcMarker.visible = false;
}

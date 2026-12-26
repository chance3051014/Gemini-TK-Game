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
  pendingThrow: 0,   // legacy field (guided RMB-hold chain retired)
  throwCharge: { active: false, t: 0, charge01: 0, tier: 0 }, // hold-RMB throw charge
  guided: [],        // legacy array (soft homing handled by tk.homing)
  homing: [],        // active projectile-only soft enemy homing entries (never touches camera)
  tetherSrc: null,   // shift+click armed tether source candidate {kind,rec,body,point}
};

// Shared pose/HUD state read by Pass 5 (js/hand_poses.js)
const TK_STATE = {
  activeSlot: 0,           // 0 bare | 1 gravel | 2 shield | 3 ball | 4 massPin | 5 gun
  gravelVariant: 'scatter', // 'scatter' | 'slug'
  shieldState: 'idle',     // 'idle' | 'orbiting' | 'throwing'
  debrisBallRatio: 0,      // 0..1 buildup ratio while charging
  massPinPulse: 0,         // 0..1 activation pulse
  tkHolding: false,
  heldMass: 0,
  grabState: 'idle',       // 'idle' | 'in_place' | 'dragging' | 'charging'
  tkCharge01: 0,
  tkChargeTier: 0,
  shieldMod: 'wide',
  debrisBallMod: 'burst',
  gunEquipped: false,
  gunBashPulse: 0,
};
if (typeof window !== 'undefined') window.TK_STATE = TK_STATE;
let _prevMassPinActive = false;
const _attachCamPos = new THREE.Vector3();
const _attachCamDir = new THREE.Vector3();

function tkMaxChargeCap() {
  const L = (typeof prog !== 'undefined' && prog && prog.level) ? prog.level : 1;
  if (L >= 25) return 1.0;  // Tier 2 / heavy launch unlocked at Lv 25+
  if (L >= 10) return 0.55; // Tier 1 charge unlocked at Lv 10+
  return 0;                 // Lv 1–9: crisp instant tap throw only
}

function _resetThrowCharge() {
  if (!tk.throwCharge) return;
  tk.throwCharge.active = false;
  tk.throwCharge.t = 0;
  tk.throwCharge.charge01 = 0;
  tk.throwCharge.tier = 0;
  if (typeof uiSetThrowCharge === 'function') uiSetThrowCharge(0, 0, false);
}

let selBox, beamLine, beamTip, tkLight, raycaster;
let arcLine, arcMarker, arcGeo;
const ARC_STEPS = 56;
const ARC_DT = 0.07; // sim-seconds per step (~3.9 s max flight)
const GUIDE_HOLD_T = 0.3;
const GUIDE_MIN_T = 1.0;
const GUIDE_MAX_T = 3.2;
const GUIDE_RANGE = 45;
const GUIDE_STEER = [0, 3.4, 6.0, 9.0, 20.0];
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
const _hmDir = new THREE.Vector3();
const _hmDes = new THREE.Vector3();
const _hmPos = new THREE.Vector3();
const _hmTgt = new THREE.Vector3();
const _gvMat = new THREE.Matrix4();
const _gvPos = new THREE.Vector3();
const _gvQuat = new THREE.Quaternion();
const _gvScale = new THREE.Vector3();
const _gvEuler = new THREE.Euler();
const _gvNext = new THREE.Vector3();
const _gvDelta = new THREE.Vector3();
const _gvRight = new THREE.Vector3();
const _gvUp = new THREE.Vector3();
const _gvPalm = new THREE.Vector3();
const _gvColor = new THREE.Color();
const _gvZeroScale = new THREE.Vector3(0, 0, 0);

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
  if (m >= 1000) return 32.0;
  if (m >= 250) return 46.0;
  if (m >= 85) return 50.0;
  return 70.0;
}

// Zero-alloc 16-slot post-release CCD sweep list to stop fast TK throws tunneling
// through 0.30m concrete walls/slabs and ground terrain.
const _tkThrownCcd = [];
const _TK_CCD_MAX_SLOTS = 16;
const _ccdOrigin = new THREE.Vector3();
const _ccdDir = new THREE.Vector3();

function registerTkThrownCcd(body, rec, mass) {
  if (!body || body.type !== CANNON.Body.DYNAMIC) return;
  let minHalf = 0.25;
  const sh = body.shapes && body.shapes[0];
  if (sh) {
    if (sh.halfExtents) {
      minHalf = Math.min(sh.halfExtents.x, sh.halfExtents.y, sh.halfExtents.z);
    } else if (sh.radius) {
      minHalf = sh.radius;
    }
  }
  minHalf = Math.max(0.12, minHalf);
  const t0 = nowSec();
  for (let i = 0; i < _tkThrownCcd.length; i++) {
    if (_tkThrownCcd[i].body === body) {
      _tkThrownCcd[i].rec = rec;
      _tkThrownCcd[i].mass = mass || body.mass || 10;
      _tkThrownCcd[i].minHalf = minHalf;
      _tkThrownCcd[i].t0 = t0;
      return;
    }
  }
  if (_tkThrownCcd.length >= _TK_CCD_MAX_SLOTS) _tkThrownCcd.shift();
  _tkThrownCcd.push({ body, rec, mass: mass || body.mass || 10, minHalf, t0 });
}

function stepTkThrownCcd(dt) {
  if (!_tkThrownCcd.length) return;
  const now = nowSec();
  const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.0133));
  const hasStructRay = (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
                        typeof STRUCTURAL_ASSEMBLIES.raycastComponents === 'function');
  const hasSurf = (typeof surfaceHeightAt === 'function');

  for (let i = _tkThrownCcd.length - 1; i >= 0; i--) {
    const slot = _tkThrownCcd[i];
    const b = slot.body;
    if (!b || !b.world || b.type !== CANNON.Body.DYNAMIC || b.sleepState === CANNON.Body.SLEEPING || (now - slot.t0) >= 2.0) {
      _tkThrownCcd.splice(i, 1);
      continue;
    }
    const v = b.velocity;
    const bp = b.position;
    if (!v || !bp) { _tkThrownCcd.splice(i, 1); continue; }
    const spd = Math.hypot(v.x, v.y, v.z);
    if (!Number.isFinite(spd) || spd < 1.0) continue;
    const stepDist = spd * stepDt;
    if (stepDist <= slot.minHalf * 0.8) continue;

    const invS = 1 / spd;
    _ccdOrigin.set(bp.x, bp.y, bp.z);
    _ccdDir.set(v.x * invS, v.y * invS, v.z * invS);

    if (hasStructRay) {
      const hit = STRUCTURAL_ASSEMBLIES.raycastComponents(_ccdOrigin, _ccdDir, stepDist + slot.minHalf);
      if (hit && hit.rec && hit.rec !== slot.rec) {
        bp.set(
          hit.point.x - _ccdDir.x * slot.minHalf,
          hit.point.y - _ccdDir.y * slot.minHalf,
          hit.point.z - _ccdDir.z * slot.minHalf
        );
        b.aabbNeedsUpdate = true;
        if (typeof STRUCTURAL_ASSEMBLIES.applyImpactToComponent === 'function') {
          STRUCTURAL_ASSEMBLIES.applyImpactToComponent(hit.rec, spd, slot.mass || b.mass || 10, hit.point, _ccdDir, { isTkThrown: true, hitNormal: hit.normal });
        }
        v.scale(0.35, v);
        _tkThrownCcd.splice(i, 1);
        continue;
      }
    }

    if (hasSurf && v.y < -2.0) {
      const nx = bp.x + v.x * stepDt;
      const ny = bp.y + v.y * stepDt;
      const nz = bp.z + v.z * stepDt;
      const groundY = surfaceHeightAt(nx, nz);
      if (ny - slot.minHalf < groundY) {
        bp.y = groundY + slot.minHalf;
        b.aabbNeedsUpdate = true;
        v.y = 0;
        v.x *= 0.55;
        v.z *= 0.55;
        _tkThrownCcd.splice(i, 1);
      }
    }
  }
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
const GRIP_TQ_GRAV = (typeof GRAVITY === 'number' ? GRAVITY : 14.8);    // unified gravity torque
const GRIP_TQ_SCALE = 0.55;  // overall torque responsiveness
const GRIP_ANG_DAMP = 4.5;   // rotational damping /s
const GRIP_ANG_MAX = 6;      // rad/s clamp on grip spin
const GRIP_LIFT = 0.03;      // terrain margin for the lowest-corner clamp
const BUILDING_ROT_LOCK = 0.25; // m — smooth torque ramp engages past this pull offset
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
  selBox.userData.isCoreEngine = true;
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
    beamLine.userData.isCoreEngine = true;
    scene.add(beamLine);
  }

  // Subtle off-target throw arc preview — faint dotted line + landing ring
  // Shown ONLY when no enemy is near the reticle (hidden when homing cone locks)
  const arcPropOp = (typeof TK_FEEL !== 'undefined' && TK_FEEL.arc) ? TK_FEEL.arc.propOpacity : 0.36;
  const arcMarkOp = (typeof TK_FEEL !== 'undefined' && TK_FEEL.arc) ? TK_FEEL.arc.markerOpacity : 0.40;
  arcGeo = new THREE.BufferGeometry();
  arcGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC_STEPS * 3), 3));
  arcLine = new THREE.Line(arcGeo, new THREE.LineDashedMaterial({
    color: 0xdceeff, transparent: true, opacity: arcPropOp,
    dashSize: 0.45, gapSize: 0.32,
    depthTest: false, depthWrite: false,
  }));
  arcLine.visible = false;
  arcLine.frustumCulled = false;
  arcLine.renderOrder = 999;
  arcLine.userData.isCoreEngine = true;
  scene.add(arcLine);
  arcMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.24, 0.38, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xdceeff, transparent: true, opacity: arcMarkOp, side: THREE.DoubleSide, depthTest: false, depthWrite: false })
  );
  arcMarker.visible = false;
  arcMarker.renderOrder = 999;
  arcMarker.userData.isCoreEngine = true;
  scene.add(arcMarker);

  tkLight = new THREE.PointLight(0x55ccff, 0.0, 14);
  tkLight.userData.isCoreEngine = true;
  scene.add(tkLight);
  initGravelPouch();
  initDebrisShield();
  initDebrisBall();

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
      if (!e.altKey && !tk.held && !tk.heavyGrab &&
          typeof invIsShieldEquipped === 'function' && invIsShieldEquipped()) {
        debrisShieldState.lmbHeld = true;
        if (!debrisShieldState.active && debrisShieldState.breakCd <= 0) {
          setDebrisShieldEquipped(true);
        }
        return;
      }
      if (!e.altKey && !tk.held && !tk.heavyGrab &&
          typeof invIsDebrisBallEquipped === 'function' && invIsDebrisBallEquipped()) {
        startDebrisBallCharge();
        return;
      }
      if (!e.altKey && !tk.held && !tk.heavyGrab &&
          typeof invIsGravelEquipped === 'function' && invIsGravelEquipped()) {
        fireGravelShot();
        return;
      }
      tk.lmb = true; tryGrab(e.altKey);
    }
    if (e.button === 1) { e.preventDefault(); tryToggleHold(); }
    if (e.button === 2) {
      tk.rmb = true;
      if (tk.held && tk.held.kind === 'story_hat') {
        if (typeof eastForestHatTriggerPull === 'function') eastForestHatTriggerPull();
        return;
      }
      if (!e.altKey && !tk.held && !tk.heavyGrab &&
          typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'sledge' &&
          typeof fpWeaponCanFireOnLMB === 'function' && fpWeaponCanFireOnLMB()) {
        if (typeof fpTriggerWeaponAttack === 'function') fpTriggerWeaponAttack('overhead');
        return;
      }
      // Core TK verbs unlock naturally by TK mastery level
      if (tk.pullMode) {
        if (!skillUnlocked('pull')) denySkill('pull');
        // pull mode: reel held objects in, else gravity well at the aim point
        else if (tk.held) releaseHeldReel();
        else tryTractor();
      } else if (tk.held) {
        const isHeavyHold = tk.held.kind === 'struct_root' || tk.held.kind === 'heavy_group';
        if (isHeavyHold || skillUnlocked('hurl')) {
          if (!isHeavyHold && tkMaxChargeCap() > 0 && tk.held.kind !== 'story_hat') {
            tk.throwCharge.active = true;
            tk.throwCharge.t = 0;
            tk.throwCharge.charge01 = 0;
            tk.throwCharge.tier = 0;
          } else {
            releaseHeldThrow(0);
          }
        } else {
          denySkill('hurl');
        }
      } else {
        if (skillUnlocked('shove')) tryShove();
        else denySkill('shove');
      }
    }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button === 0) {
      if (debrisShieldState.lmbHeld) {
        debrisShieldState.lmbHeld = false;
      }
      if (debrisBallState.charging) {
        releaseDebrisBall();
      }
      if (tk.lmb) { tk.lmb = false; _resetThrowCharge(); if (tk.held) releaseHeld(TK.throwBoost); }
    }
    if (e.button === 2) {
      tk.rmb = false;
      if (tk.throwCharge.active) {
        const c01 = tk.throwCharge.charge01;
        _resetThrowCharge();
        if (tk.held) releaseHeldThrow(c01);
      }
    }
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('wheel', (e) => {
    if (document.pointerLockElement !== renderer.domElement) return;
    if (tk.held && tk.held.kind === 'story_hat' && typeof eastForestHatScroll === 'function') {
      if (eastForestHatScroll(e.deltaY)) return;
    }
    if (!tk.held && typeof invCycleHotbar === 'function') {
      invCycleHotbar(Math.sign(e.deltaY));
      return;
    }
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
      if (typeof invIsGravelEquipped === 'function' && invIsGravelEquipped() &&
          !tk.held && gravelState.charges < gravelState.maxCharges && !gravelState.reloading) {
        startGravelReload();
        return;
      }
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
  const ffh = typeof fragileFixtureRaycast === 'function' ? fragileFixtureRaycast(_camPos, _camDir, range) : null;
  if (ffh && ffh.dist <= range) candidates.push(ffh);
  const tph = typeof toppleClusterRaycast === 'function' ? toppleClusterRaycast(_camPos, _camDir, range) : null;
  if (tph && tph.dist <= range) candidates.push(tph);
  const lbh = typeof lampBulbRaycast === 'function' ? lampBulbRaycast(_camPos, _camDir, range) : null;
  if (lbh && lbh.dist <= range) candidates.push(lbh);
  const efHat = typeof eastForestHatPick === 'function' ? eastForestHatPick(raycaster, range) : null;
  if (efHat && efHat.dist <= range) candidates.push(efHat);
  const dth = typeof raycastDestructionTarget === 'function' ? raycastDestructionTarget(_camPos, _camDir, range) : null;
  if (dth && dth.dist <= range) candidates.push(dth);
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
        c.kind !== 'fragile_fixture' && c.kind !== 'story_hat' &&
        c.kind !== 'support_col' && c.kind !== 'destruct_surface' && c.kind !== 'breakable_tree' &&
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
                tk.target.kind === 'fragile_fixture' || tk.target.kind === 'topple_prop' || tk.target.kind === 'lamp_bulb' ||
                tk.target.kind === 'story_hat' || tk.target.kind === 'support_col' ||
                tk.target.kind === 'destruct_surface' || tk.target.kind === 'breakable_tree' ||
                ((tk.target.kind === 'building' || tk.target.kind === 'nature') && !b)) &&
               (tk.target.pos || (tk.target.rec && tk.target.rec.pos))) {
      const tp = tk.target.pos || tk.target.rec.pos;
      const tq = tk.target.quat || (tk.target.rec && tk.target.rec.quat);
      selBox.position.copy(tp);
      if (tq) selBox.quaternion.copy(tq);
      else selBox.quaternion.set(0, 0, 0, 1);
    } else if (tk.target.kind === 'voronoi_wall' || tk.target.kind === 'support_col' ||
               tk.target.kind === 'destruct_surface' || tk.target.kind === 'breakable_tree' || !b) {
      if (tk.target.point) selBox.position.copy(tk.target.point);
      if (tk.target.normal && tk.target.point) {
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
    if (!dims || !Number.isFinite(dims[0] + dims[1] + dims[2])) {
      selBox.visible = false;
      uiSetTarget(false);
    } else {
      const pad = tk.target.kind === 'struct_root' ? 1.03 : 1.15;
      selBox.scale.set(dims[0] * pad, dims[1] * pad, dims[2] * pad);
      uiSetTarget(true);
    }
  } else {
    selBox.visible = false;
    uiSetTarget(false);
  }
}

function _safeTargetBoxDims(t) {
  const obj = t && (t.mesh || (t.rec && (t.rec.mesh || t.rec.group || t.rec.rootNode)));
  if (obj && typeof THREE !== 'undefined' && THREE.Box3) {
    try {
      const box = new THREE.Box3().setFromObject(obj);
      const sz = new THREE.Vector3();
      box.getSize(sz);
      if (Number.isFinite(sz.x + sz.y + sz.z) && (sz.x + sz.y + sz.z) > 0.01) {
        return [Math.max(0.15, sz.x), Math.max(0.15, sz.y), Math.max(0.15, sz.z)];
      }
    } catch (_) {}
  }
  return null;
}

function targetDims(t) {
  if (!t) return null;
  if (t.kind === 'struct_root') {
    return (t.building && t.rec) ? [t.building.w, t.rec.roofY, t.building.d] : _safeTargetBoxDims(t);
  }
  if (t.kind === 'struct_comp' || t.kind === 'struct_rebar' || t.kind === 'struct_debris') {
    return (t.rec && t.rec.dims) ? [t.rec.dims.x, t.rec.dims.y, t.rec.dims.z] : _safeTargetBoxDims(t);
  }
  if (t.kind === 'support_col') {
    const d = t.dims || (t.rec && t.rec.dims);
    if (d && d.length === 3) return d;
    const he = t.rec && t.rec.sup && t.rec.sup.halfExtents;
    if (he) return [he.x * 2, he.y * 2, he.z * 2];
    return _safeTargetBoxDims(t) || [0.44, 3.6, 0.44];
  }
  if (t.kind === 'destruct_surface') {
    const d = t.dims || (t.rec && t.rec.dims);
    if (d && d.length === 3) return d;
    const he = t.rec && t.rec.halfExtents;
    if (he) return [he.x * 2, he.y * 2, he.z * 2];
    return _safeTargetBoxDims(t) || [1.0, 1.8, 1.0];
  }
  if (t.kind === 'breakable_tree') {
    const d = t.dims || (t.rec && t.rec.dims);
    if (d && d.length === 3) return d;
    if (t.rec && t.rec.hero) {
      const r = t.rec.hero.radius || 0.6;
      const h = t.rec.hero.height || 8.0;
      return [r * 2, h * 0.84, r * 2];
    }
    if (t.rec && t.rec.entry) {
      const sc = t.rec.entry.sc || 1.0;
      return [0.84 * sc, 4.8 * sc, 0.84 * sc];
    }
    return _safeTargetBoxDims(t) || [0.9, 4.8, 0.9];
  }
  if (t.kind === 'voronoi_shard') {
    const he = t.rec && t.rec.halfExtents;
    return he ? [he.x * 2, he.y * 2, he.z * 2] : _safeTargetBoxDims(t);
  }
  if (t.kind === 'voronoi_wall') return [1.45, 1.45, 0.28];
  if (t.kind === 'building') {
    return (t.rec && t.rec.spec) ? [t.rec.spec.w, t.rec.spec.h, t.rec.spec.d] : _safeTargetBoxDims(t);
  }
  if (t.kind === 'enemy') return t.rec && t.rec.kind === 'icegiant' ? [13, 41, 13] : [1.1, 1.7, 0.9];
  if (t.kind === 'lamp') return [0.6, 3.8, 0.6];
  if (t.kind === 'axe') return [0.9, 1.7, 0.4];
  if (t.kind === 'hut') return [3.6, 4.0, 3.6];
  if (t.kind === 'drone') { const s = DRONE.radius * 2.5; return [s, s, s]; }
  if (t.kind === 'sentry') return [2.8, 2.0, 2.8];
  if (t.kind === 'car') return [2.1, 1.7, 4.5];
  if (t.kind === 'site') return (t.rec && t.rec.dims) || [1, 1, 1];
  if (t.kind === 'treepart') return (t.rec && t.rec.dims) || [1, 1, 1];
  if (t.kind === 'story_hat') return t.dims || [0.56, 0.30, 0.56];
  if (t.kind === 'microprop' || t.kind === 'microdyn' || t.kind === 'fragile_fixture' || t.kind === 'topple_prop' || t.kind === 'lamp_bulb') {
    return (t.rec && t.rec.dims) || [0.4, 0.4, 0.4];
  }
  if (t.kind === 'nature') {
    const rec = t.rec;
    if (!rec) return _safeTargetBoxDims(t) || [1.2, 2.0, 1.2];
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
  const ptype = t.rec && t.rec.type && typeof PROP_TYPES !== 'undefined' ? PROP_TYPES[t.rec.type] : null;
  if (ptype && ptype.dims) {
    const d = ptype.dims;
    const s = t.rec.type === 'boulder' ? (t.rec.scale || 1) : 1;
    return [d[0] * s, d[1] * s, d[2] * s];
  }
  if (t.dims && t.dims.length === 3) return t.dims;
  if (t.rec && t.rec.dims && t.rec.dims.length === 3) return t.rec.dims;
  return _safeTargetBoxDims(t);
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

// ---------- Lv 21 structural gate, smart-play hooks & multi-grab small props ----------
let _structGateToastT = -99;
function _denyStructuralGate(point, detail) {
  tk.energy = Math.max(0, tk.energy - 6);
  tk.lastUseT = nowSec();
  if (typeof audioDenied === 'function') audioDenied();
  if (point && Number.isFinite(point.x + point.y + point.z)) {
    if (typeof fxSparks === 'function') fxSparks(point.x, point.y, point.z);
  }
  const now = nowSec();
  if (now - _structGateToastT >= 1.4 && typeof uiToast === 'function') {
    _structGateToastT = now;
    const reqLv = (typeof TK_PROGRESSION !== 'undefined' && TK_PROGRESSION.structuralUnlockLevel) || 21;
    uiToast('STRUCTURAL LOCK', detail || ('concrete/masonry unlocks at TK Lv.' + reqLv + ' — glass & light fixtures break early'));
  }
}

function _awardStrainOrFlat(base, body, mass, opts) {
  if (typeof awardTkStrainXp === 'function') return awardTkStrainXp(base, body, mass, opts);
  if (typeof awardTkXp === 'function') awardTkXp(base);
  return base;
}

// Award COVER RIP when yanking/shoving solid cover near an active enemy
function _checkCoverRipBonus(pos, mass) {
  if (!pos || !Number.isFinite(pos.x + pos.z)) return false;
  if (typeof awardTkBonusXp !== 'function') return false;
  const cfg = (typeof TK_PROGRESSION !== 'undefined' && TK_PROGRESSION) || {};
  const minM = Number.isFinite(cfg.coverRipMinMass) ? cfg.coverRipMinMass : 2.0;
  const maxR = Number.isFinite(cfg.coverRipEnemyRadius) ? cfg.coverRipEnemyRadius : 7.0;
  if ((mass || 0) < minM) return false;
  if (typeof enemies === 'undefined' || !Array.isArray(enemies)) return false;
  const r2 = maxR * maxR;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead || e.asleep || e.held || !e.body || !e.body.position) continue;
    if (e.faction !== 'combine' && !e.provoked) continue;
    const ep = e.body.position;
    const dx = ep.x - pos.x, dz = ep.z - pos.z;
    if (dx * dx + dz * dz <= r2) {
      return awardTkBonusXp('COVER RIP', undefined, 'exposed guard') > 0;
    }
  }
  return false;
}

// Award STEALTH XP when cleanly manipulating props near patrolling guards while unseen
function _checkStealthTkBonus(pos) {
  if (!pos || !Number.isFinite(pos.x + pos.z)) return false;
  if (typeof awardTkBonusXp !== 'function') return false;
  if (typeof wantedLevel === 'function' && wantedLevel() > 0) return false;
  if (typeof stealthVisibility === 'function' && stealthVisibility() > 0.52) return false;
  if (typeof enemies === 'undefined' || !Array.isArray(enemies)) return false;
  const r2 = 24 * 24;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead || e.asleep || e.held || e.boss || !e.body || !e.body.position) continue;
    if (e.faction !== 'combine') continue;
    if (e.aiState !== 'patrol' && e.aiState !== 'investigate') continue;
    const ep = e.body.position;
    const dx = ep.x - pos.x, dz = ep.z - pos.z;
    if (dx * dx + dz * dz <= r2) {
      return awardTkBonusXp('STEALTH', 18, 'unseen tk') > 0;
    }
  }
  return false;
}

function _smallMultiMaxMass() {
  return (typeof TK_PROGRESSION !== 'undefined' && TK_PROGRESSION.multiGrabMaxPropMass) || 3.5;
}

function _targetSmallPropMass(t) {
  if (!t || !t.rec) return Infinity;
  if (t.kind === 'prop') {
    return t.rec.mass || (typeof PROP_TYPES !== 'undefined' && PROP_TYPES[t.rec.type] && PROP_TYPES[t.rec.type].mass) || 5;
  }
  if (t.kind === 'microprop' || t.kind === 'microdyn' || t.kind === 'topple_prop') {
    return Number.isFinite(t.rec.mass) ? t.rec.mass : 1.0;
  }
  return Infinity;
}

// Collect nearby small props (<= 3.5 kg) for multi-grabbing within reach and weight budget
function collectSmallMultiGrabTargets(primary, center, radius) {
  const maxCount = typeof tkMultiGrabMaxCount === 'function' ? tkMultiGrabMaxCount() : 1;
  if (maxCount <= 1 || !primary || !center) return [];
  const maxPropMass = _smallMultiMaxMass();
  const budgetMass = liftCap();
  const r = radius > 0 ? radius : (typeof tkMultiGrabRadius === 'function' ? tkMultiGrabRadius() : 3.2);
  const r2 = r * r;
  const reachMax = tkRangeMax();
  const reach2 = reachMax * reachMax;
  camera.getWorldPosition(_camPos);

  const cands = [];
  const seenRec = new Set();

  const pushCand = (kind, rec, pos, mass, clearance) => {
    if (!rec || !pos || !Number.isFinite(pos.x + pos.y + pos.z)) return;
    if (seenRec.has(rec)) return;
    if (mass > maxPropMass) return;
    const dx = pos.x - center.x, dy = pos.y - center.y, dz = pos.z - center.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) return;
    const cdx = pos.x - _camPos.x, cdy = pos.y - _camPos.y, cdz = pos.z - _camPos.z;
    if (cdx * cdx + cdy * cdy + cdz * cdz > reach2) return;
    seenRec.add(rec);
    cands.push({ kind, rec, pos, mass, clearance: clearance || 0.22, dist2: d2, isPrimary: rec === primary.rec });
  };

  // Primary target first (even if slightly off center)
  const pPos = (primary.body && primary.body.position) || (primary.rec && primary.rec.pos) || primary.point;
  const pMass = _targetSmallPropMass(primary);
  if (pPos && pMass <= maxPropMass) {
    seenRec.add(primary.rec);
    cands.push({
      kind: primary.kind, rec: primary.rec, pos: pPos, mass: pMass,
      clearance: (primary.rec && primary.rec.support) || 0.22, dist2: -1, isPrimary: true,
    });
  }

  // 1. Dynamic props (includes activated topple props & detached light props)
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const p = propBodies[i];
      if (!p || p.dead || !p.body || !p.body.position) continue;
      if (typeof invIsHeldProp === 'function' && invIsHeldProp(p)) continue;
      const pm = p.mass || (typeof PROP_TYPES !== 'undefined' && PROP_TYPES[p.type] && PROP_TYPES[p.type].mass) || 5;
      pushCand('prop', p, p.body.position, pm, p.support || 0.24);
    }
  }

  // 2. Activated dynamic micro-props
  if (typeof microDyn !== 'undefined' && Array.isArray(microDyn)) {
    for (let i = 0; i < microDyn.length; i++) {
      const m = microDyn[i];
      if (!m || m.dead || !m.body || !m.body.position) continue;
      pushCand('microdyn', m, m.body.position, Number.isFinite(m.mass) ? m.mass : 1.0, 0.18);
    }
  }

  // 3. Unactivated static world-dressing micro-props (lazy activation only if selected)
  if (typeof microPropPools !== 'undefined' && Array.isArray(microPropPools)) {
    for (let pi = 0; pi < microPropPools.length; pi++) {
      const pool = microPropPools[pi];
      if (!pool || !pool.items || (pool.mass || 1) > maxPropMass) continue;
      for (let i = 0; i < pool.items.length; i++) {
        const it = pool.items[i];
        if (!it || it.activated || !it.pos) continue;
        pushCand('microprop', it, it.pos, it.mass || pool.mass || 1.0, 0.18);
      }
    }
  }

  // 4. Unactivated toppleable cluster small pieces (lazy activation only if selected)
  if (typeof getToppleClusters === 'function') {
    const clusters = getToppleClusters();
    for (let ci = 0; ci < clusters.length; ci++) {
      const cl = clusters[ci];
      if (!cl || cl.activated || !cl.pieces) continue;
      for (let i = 0; i < cl.pieces.length; i++) {
        const pc = cl.pieces[i];
        if (!pc || pc.activated || !pc.pos) continue;
        pushCand('topple_prop', pc, pc.pos, pc.mass || 1.0, (pc.dims && pc.dims[1] * 0.5) || 0.2);
      }
    }
  }

  cands.sort((a, b) => a.dist2 - b.dist2);

  // Respect both maxCount and remaining weight budget
  const picked = [];
  let sumMass = 0;
  for (let i = 0; i < cands.length && picked.length < maxCount; i++) {
    const c = cands[i];
    if (sumMass + c.mass > budgetMass) continue;
    sumMass += c.mass;
    picked.push(c);
  }
  return picked;
}

// Seize 2..N small props together in a compact levitating hand-cluster
function seizeSmallMultiGroup(center, picked) {
  if (tk.held || tk.energy < 6 || !picked || picked.length < 2) return false;
  const active = [];
  const seenBodies = new Set();
  let totalMass = 0;
  const cx = center.x, cy = center.y, cz = center.z;

  for (let i = 0; i < picked.length; i++) {
    const p = picked[i];
    let kind = p.kind, rec = p.rec, body = null;
    if (kind === 'microprop') {
      const dyn = typeof activateMicroProp === 'function' ? activateMicroProp(rec) : null;
      if (!dyn || !dyn.body) continue;
      kind = 'microdyn'; rec = dyn; body = dyn.body;
    } else if (kind === 'topple_prop') {
      if (rec.cluster && !rec.cluster.activated && typeof activateToppleCluster === 'function') {
        activateToppleCluster(rec.cluster);
      }
      if (!rec.propRec || !rec.propRec.body) continue;
      kind = 'prop'; rec = rec.propRec; body = rec.body;
    } else {
      body = rec && rec.body;
    }
    if (!body || !body.position || seenBodies.has(body)) continue;
    seenBodies.add(body);

    const pi = tk.holds.findIndex(h => h.body === body || h.rec === rec);
    if (pi >= 0) { const ph = tk.holds[pi]; tk.holds.splice(pi, 1); unpinHold(ph); }

    const prevType = body.type;
    body.type = CANNON.Body.KINEMATIC;
    body.allowSleep = false;
    body.wakeUp();

    // Compact orbiting ring around the hold point (radius 0.42..0.85m)
    const ang = (active.length / Math.max(2, picked.length)) * Math.PI * 2;
    const rad = Math.min(0.85, 0.36 + picked.length * 0.07);
    const ox = Math.cos(ang) * rad;
    const oy = ((active.length % 3) - 1) * 0.18;
    const oz = Math.sin(ang) * rad;

    totalMass += p.mass || 1.0;
    active.push({
      kind, rec, drone: null, body,
      mass: p.mass || 1.0,
      clearance: p.clearance || 0.22,
      prevType,
      offset: new THREE.Vector3(ox, oy, oz),
      orbitPhase: (active.length * 2.39996) % (Math.PI * 2),
    });
  }
  if (active.length < 2) return false;

  const anchorPos = new THREE.Vector3(cx, cy + 0.45, cz);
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
    isSmallMulti: true,
    heavyPull: false,
    rec: active[0].rec,
    drone: null,
    body: anchorBody,
    members: active,
    mass: Math.max(0.5, totalMass),
    radius: typeof tkMultiGrabRadius === 'function' ? tkMultiGrabRadius() : 3.2,
    svx: 0, svy: 0, svz: 0,
  };
  tk.tetherSrc = null;
  camera.getWorldPosition(_camPos);
  tk.holdDist = Math.max(TK.holdRangeMin, Math.min(Math.min(TK.holdRangeMax, tkRangeMax()), _camPos.distanceTo(anchorPos)));
  tk.lastUseT = nowSec();
  _awardStrainOrFlat(Math.max(2, totalMass * 0.65 + active.length * 1.4), active[0].body, totalMass);
  audioGrab();
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.95);
  if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', anchorPos, active[0].body);
  _checkCoverRipBonus(anchorPos, totalMass);
  _checkStealthTkBonus(anchorPos);
  fxGrabBurst(anchorPos);
  return true;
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
  // Multi-grab small props perk (Lv 3+): when seizing a small prop (<= 3.5 kg),
  // sweep nearby small props within reach/weight budget into one compact hand cluster.
  const t = tk.target;
  if (t && (t.kind === 'prop' || t.kind === 'microprop' || t.kind === 'microdyn' || t.kind === 'topple_prop') &&
      typeof tkMultiGrabMaxCount === 'function' && tkMultiGrabMaxCount() > 1 &&
      _targetSmallPropMass(t) <= _smallMultiMaxMass()) {
    const cPt = t.point || (t.body && t.body.position) || (t.rec && t.rec.pos);
    if (cPt) {
      const picked = collectSmallMultiGrabTargets(t, cPt, typeof tkMultiGrabRadius === 'function' ? tkMultiGrabRadius() : 3.2);
      if (picked.length >= 2 && seizeSmallMultiGroup(cPt, picked)) return;
    }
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
  // Stuck brown hat on the east forest pine branch: live first-person TK grab + smooth pull glide
  if (t.kind === 'story_hat' && t.rec) {
    if (typeof eastForestHatSeize === 'function' && eastForestHatSeize()) {
      tk.held = { kind: 'story_hat', rec: t.rec, body: null, mass: 1.5 };
      tk.tetherSrc = null;
      tk.lastUseT = nowSec();
    }
    return;
  }
  // breakable site dressing (windows) shatters instead of being seized
  if (t.kind === 'site') {
    if (t.rec.breakable) {
      tk.energy = Math.max(0, tk.energy - 4);
      tk.lastUseT = nowSec();
      breakSite(t.rec);
      _awardStrainOrFlat(5, t.rec, 2.5);
    }
    return;
  }
  // Fragile attached town/building fixtures (glass panes, loose trim, bolted signs, corrugated awnings):
  // unlock early (Lv 1 / Lv 1 / Lv 3 / Lv 6) so early TK still feels destructive without ripping concrete.
  if (t.kind === 'fragile_fixture') {
    const reqLv = typeof tkFragileUnlockLevel === 'function' ? tkFragileUnlockLevel(t.rec.fragileKind) : 1;
    if (prog.level < reqLv) {
      _denyStructuralGate(t.point, (t.rec.label || 'fixture') + ' detaches at TK Lv.' + reqLv);
      return;
    }
    const res = typeof activateFragileFixture === 'function'
      ? activateFragileFixture(t.rec, { shatterOnly: t.rec.fragileKind === 'glass', hitPoint: t.point })
      : null;
    if (!res) { tk.lastUseT = nowSec(); return; }
    if (res.shattered) {
      tk.energy = Math.max(0, tk.energy - 4);
      tk.lastUseT = nowSec();
      _awardStrainOrFlat(6, t.rec, t.rec.mass || 2.0);
      if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.85);
      if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
      return;
    }
    if (res.propRec && res.propRec.body) {
      t.kind = 'prop'; t.rec = res.propRec; t.body = res.propRec.body; t.drone = null;
    } else {
      tk.lastUseT = nowSec();
      return;
    }
  }
  // Contextual Level 1 toppleable prop clusters: wake cluster lazily on first interaction
  if (t.kind === 'topple_prop') {
    if (t.rec && t.rec.cluster && !t.rec.cluster.activated && typeof activateToppleCluster === 'function') {
      activateToppleCluster(t.rec.cluster);
    }
    if (!t.rec || !t.rec.propRec || !t.rec.propRec.body) { tk.lastUseT = nowSec(); return; }
    t.kind = 'prop'; t.rec = t.rec.propRec; t.body = t.rec.body; t.drone = null;
  }
  // 3-Tier Destruction: load-bearing support posts (gas canopy, strip overhang, gantry, porch, pergola)
  if (t.kind === 'support_col' && typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS) {
    const dmg = (prog && prog.level >= 4) ? 65 : 34;
    DESTRUCTION_TIERS.damageSupport(t.rec.st, t.rec.sup, dmg, t.point, _camDir);
    tk.energy = Math.max(0, tk.energy - 8);
    tk.lastUseT = nowSec();
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 1.0);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
    return;
  }
  // 3-Tier Destruction: breakable surfaces & explosive gas pumps
  if (t.kind === 'destruct_surface' && typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS) {
    DESTRUCTION_TIERS.damageBreakableSurface(t.rec, 50, t.point, _camDir);
    tk.energy = Math.max(0, tk.energy - 6);
    tk.lastUseT = nowSec();
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.9);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
    return;
  }
  // 3-Tier Destruction: breakable trees (snap at Lv 7 / 180 kg+; hat tree protected until hat retrieved)
  if (t.kind === 'breakable_tree' && typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS) {
    const res = DESTRUCTION_TIERS.tryBreakTree(t.rec, { pushDir: _camDir });
    if (!res.broken) {
      if (res.reason === 'too_heavy') {
        _denyStructuralGate(t.point, 'trees snap at TK Lv.' + (res.reqLevel || 7) + ' (180 kg)');
      }
      tk.lastUseT = nowSec();
      return;
    }
    tk.energy = Math.max(0, tk.energy - 14);
    tk.lastUseT = nowSec();
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('heavy_grab', 1.1);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
    return;
  }
  // Heavy-Pull Whole-Building Root Grab: locked behind TK Lv 21+
  if (t.kind === 'struct_root') {
    if (typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
      _denyStructuralGate(t.point, 'whole buildings unlock at TK Lv.21');
      return;
    }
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
    _awardStrainOrFlat(Math.min(40, res.mass * 0.04), rb, res.mass);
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
  // Low-level TK quick grab on any streetlamp / floodlight bulb shatters it into shadow
  if (t.kind === 'lamp_bulb' && t.rec) {
    if (typeof shatterLampBulb === 'function' && shatterLampBulb(t.rec, { emitNoise: true })) {
      tk.energy = Math.max(0, tk.energy - 2.5);
      tk.lastUseT = nowSec();
      if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.8);
      if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
    }
    return;
  }
  // tearing a jagged Voronoi shard straight off a continuous building facade (Lv 21+)
  if (t.kind === 'voronoi_wall') {
    if (typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
      _denyStructuralGate(t.point, 'masonry facade tearing unlocks at TK Lv.21');
      return;
    }
    if (typeof VORONOI_FRACTURE === 'undefined' || !VORONOI_FRACTURE.fractureBuildingAt) return;
    const res = VORONOI_FRACTURE.fractureBuildingAt(t.rec, t.point, t.normal, t.normal, 18, { singleTear: true });
    if (!res || !res.primaryShard || !res.primaryShard.body) { tk.lastUseT = nowSec(); return; }
    t.kind = 'voronoi_shard';
    t.rec = res.primaryShard;
    t.body = res.primaryShard.body;
    t.drone = null;
  }
  // tearing an individual modular rigid-body structural component (column, wall panel, slab):
  // attached concrete/brick requires TK Lv 21+, while recessed glazing panes shatter at Lv 1+.
  if (t.kind === 'struct_comp') {
    if (t.rec && t.rec.state === 'supported' && typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
      if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.shatterComponentGlazing &&
          STRUCTURAL_ASSEMBLIES.shatterComponentGlazing(t.rec, t.point)) {
        tk.energy = Math.max(0, tk.energy - 4);
        tk.lastUseT = nowSec();
        _awardStrainOrFlat(6, t.rec, 3.0);
        if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.85);
        if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('grab', t.point);
        return;
      }
      _denyStructuralGate(t.point, 'attached concrete & masonry unlock at TK Lv.21');
      return;
    }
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
  // Static masonry building blocks lock behind TK Lv 21+; glass blocks still break/seize at Lv 1.
  if (t.kind === 'building' && t.rec && t.rec.state === 'static' && t.rec.kind !== 'glass' &&
      typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
    _denyStructuralGate(t.point, 'attached building blocks unlock at TK Lv.21');
    return;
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
  // True in-place grab: anchor object where it sits with zero initial auto-lift
  // until the player actively moves/aims/scrolls/pulls or charges a throw.
  t.body.velocity.set(0, 0, 0);
  if (t.body.angularVelocity) t.body.angularVelocity.set(0, 0, 0);
  camera.getWorldPosition(_attachCamPos);
  camera.getWorldDirection(_attachCamDir);
  tk.held.inPlaceLocked = true;
  tk.held.attachCamPos = _attachCamPos.clone();
  tk.held.attachCamDir = _attachCamDir.clone();
  tk.held.attachHoldDist = tk.holdDist;
  tk.held.attachWorldPt = t.point
    ? t.point.clone()
    : new THREE.Vector3(t.body.position.x, t.body.position.y, t.body.position.z);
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
  _awardStrainOrFlat(Math.max(1.2, mass * 0.45), t.body, mass); // seizing mass is work (with strain & anti-spam)
  audioGrab(mass);
  const isHeavyGrab = !!(tk.heavyGrab || mass >= 250 || (tk.held && tk.held.cluster && tk.held.cluster.blocks.length > 1));
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyGrab ? 'heavy_grab' : 'grab', isHeavyGrab ? 1.1 : 0.9);
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyGrab ? 'heavy_grab' : 'grab', t.body.position, t.body);
  }
  if (t.kind === 'prop' || t.kind === 'microdyn' || t.kind === 'building' || t.kind === 'struct_comp') {
    _checkCoverRipBonus(t.body.position, mass);
  }
  if (t.kind === 'prop' || t.kind === 'microdyn') {
    _checkStealthTkBonus(t.body.position);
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
    const spreadMag = members.length > 1 ? (h.isSmallMulti ? 0.045 : 0.11) : 0;
    let lx = dirX + rnx * Math.cos(spreadAng) * spreadMag;
    let ly = dirY + Math.sin(spreadAng) * spreadMag * 0.35;
    if (!isReel && dirY > -0.45) {
      const arcBias = h.isSmallMulti ? (isHurl ? 0.12 : 0.07) : (isHurl ? (m.kind === 'car' ? 0.22 : 0.25) : 0.14);
      ly = Math.max(h.isSmallMulti ? (isHurl ? 0.06 : 0.03) : (isHurl ? (m.kind === 'car' ? 0.18 : 0.16) : 0.08), dirY + arcBias) + Math.sin(spreadAng) * spreadMag * 0.35;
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
      if (h.isSmallMulti && launchSpd >= 6.0 && b.type === CANNON.Body.DYNAMIC) {
        registerTkHomingProjectile(b, m.rec, mMass, _camPos, _camDir);
      }
      if (launchSpd >= 6.0 && b.type === CANNON.Body.DYNAMIC) {
        registerTkThrownCcd(b, m.rec, mMass);
      }
    }
  }

  audioThrow(Math.max(6, peakSpd));
  const leadBody = (members[0] && members[0].body) || h.body;
  _awardStrainOrFlat(
    h.isSmallMulti ? Math.min(34, h.mass * peakSpd * 0.11 + members.length * 2.5) : Math.min(60, h.mass * 0.04 + members.length * 3),
    leadBody,
    h.mass
  );
  if (typeof fpTriggerImpulse === 'function') {
    if (h.isSmallMulti) {
      fpTriggerImpulse(isReel ? 'grab' : 'throw', Math.min(1.25, 0.78 + peakSpd * 0.025));
    } else {
      fpTriggerImpulse(isReel ? 'heavy_grab' : 'heavy_throw', Math.min(1.5, 1.15 + peakSpd * 0.015));
    }
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    const wKind = h.isSmallMulti ? (isReel ? 'grab' : 'throw') : (isReel ? 'heavy_grab' : 'heavy_throw');
    wantedWitnessTelekinesis(wKind, anchorPos, leadBody);
  }
  if (typeof stealthTrackTkObject === 'function') {
    for (let i = 0; i < members.length; i++) {
      const mb = members[i] && members[i].body;
      if (mb) stealthTrackTkObject(mb, isHurl ? 'throw' : 'drop', mb.position, members[i].mass);
    }
  }
  if (typeof shakeCamera === 'function') {
    shakeCamera(h.isSmallMulti ? Math.min(0.12, 0.04 + peakSpd * 0.003) : Math.min(0.26, 0.12 + members.length * 0.018));
  }
  fxReleasePuff(anchorPos);
  tk.held = null;
  tk.lastUseT = nowSec();
}

function releaseHeld(boost) {
  const h = tk.held;
  if (!h) return;
  if (h.kind === 'story_hat') {
    if (typeof eastForestHatRelease === 'function') eastForestHatRelease();
    tk.held = null;
    beamLine.visible = false;
    tk.lastUseT = nowSec();
    return;
  }
  if (!h.body) return;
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
    if (boost > 1.05 && speed > 3.5) h.body.velocity.y += 0.45; // subtle arc lift only when actively throwing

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
    audioThrow(Math.max(4, speed), h.mass);
  } else if (h.kind === 'nature') {
    audioThrow(speed, h.mass);
    natureRelease(h.rec, speed);
  } else if (h.kind === 'enemy') {
    enemyRelease(h.rec, { heavy: false, isThrow: boost > 0.5 || speed > 3 }); audioThrow(speed, h.mass);
  } else if (h.kind === 'building' && h.cluster && h.cluster.blocks.length > 1) {
    // seismic tear — flies as ONE rigid chunk and bursts on impact
    // (terrain, fast structure contact, or timeout) — not on let-go.
    // dir = camera forward: the standing-hurl floor throws toward aim.
    camera.getWorldDirection(_camDir);
    launchBuildingCluster(h, boost, _camDir);
    audioThrow(speed, h.cluster.mass || h.mass);
  } else if (h.kind === 'car' || h.kind === 'sentry') {
    // kinematic fliers — never become DYNAMIC; they stay TK/AI driven
    audioThrow(speed, h.mass);
    if (h.kind === 'car') carRelease(h.rec, speed); else sentryRelease(h.rec);
  } else {
    _restoreDynamicBody(h.body, h.rec, h.mass);
    if (h.kind === 'building') { h.rec.state = 'dynamic'; h.rec.collapse = false; if (typeof buildingRubbleRelease === 'function') buildingRubbleRelease(h.rec); }
    if (h.kind === 'drone') droneRelease(h.drone, speed);
    else { if (h.kind === 'lamp') lampRelease(h.rec); if (h.kind === 'axe') axeRelease(h.rec); audioThrow(speed, h.mass); }
    const relSpd = h.body.velocity ? Math.hypot(h.body.velocity.x, h.body.velocity.y, h.body.velocity.z) : 0;
    if (boost > 0.5 && relSpd >= 6.0 && h.body.type === CANNON.Body.DYNAMIC) {
      camera.getWorldPosition(_camPos);
      camera.getWorldDirection(_camDir);
      registerTkHomingProjectile(h.body, h.rec, h.mass || 1, _camPos, _camDir);
      registerTkThrownCcd(h.body, h.rec, h.mass || 1);
    }
  }
  _awardStrainOrFlat(h.mass * speed * 0.12 + 2, h.body, h.mass); // throwing heavy things fast = big XP
  const isHeavyRel = !!(h.kind === 'struct_root' || h.heavyPull || (h.cluster && h.cluster.blocks && h.cluster.blocks.length > 1) || (h.mass || 0) >= 250);
  if (typeof fpTriggerImpulse === 'function') {
    if (isHeavyRel && (boost > 1.05 || speed > 3.0)) {
      fpTriggerImpulse('heavy_throw', Math.min(1.5, 0.95 + speed * 0.04));
    } else if (boost > 1.1 || speed > 5) {
      fpTriggerImpulse('throw', Math.min(1.4, 0.75 + speed * 0.04));
    }
  }
  if ((boost > 0.5 || speed > 3.0) && typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyRel ? 'heavy_throw' : 'throw', h.body.position, h.body);
  } else if (typeof stealthTrackTkObject === 'function') {
    stealthTrackTkObject(h.body, 'drop', h.body.position, h.mass);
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
function throwHurlVelocity(h, out, charge01) {
  const c01 = Math.max(0, Math.min(1, charge01 || 0));
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const dMult = tkDistMult(_camPos.distanceTo(h.body.position)); // far targets weaken
  const lvFrac = tkHeavyLevelFrac();
  const hMass = Math.max(0.2, h.mass || 10);
  const lightMax = (typeof TK_FEEL !== 'undefined' && TK_FEEL.smallProp) ? TK_FEEL.smallProp.lightMassMax : 12.0;
  let speed;
  if (h.kind === 'car') {
    speed = Math.min(48.0, (19.0 + 6.0 * lvFrac) + (12.0 + 11.0 * lvFrac) * c01);
  } else if (h.kind === 'enemy' && h.rec && !h.rec.boss) {
    speed = (16.5 + 11.5 * lvFrac) * (0.85 + 0.15 * dMult) * (1.0 + 0.35 * c01);
    if (speed > 38.0) speed = 38.0;
  } else if (hMass >= 85 && h.kind !== 'struct_root') {
    // Heavy structural members (120/180/420 kg slabs, columns, walls) & boulders:
    // tap stays grounded (14–18 m/s); full charge at high TK scales up to 40–50 m/s.
    const tapSpd = 14.0 + 4.0 * lvFrac;
    const chargeBonus = (12.0 + 20.0 * lvFrac) * c01;
    speed = Math.min(50.0, (tapSpd + chargeBonus) * (0.90 + 0.10 * dMult));
  } else {
    const pCap = 14 + 1.8 * (prog.level - 1);
    const power = Math.min(pCap, (26 * tkPowerMult() * dMult) / Math.sqrt(Math.max(1, hMass)));
    const massMax = tkMaxThrowSpeedForMass(Math.max(1, hMass));
    const chargeMax = hMass < 85 ? (36.0 + 34.0 * lvFrac * c01) : massMax;
    const controlledCap = hMass < 85 ? (20.0 + 14.0 * lvFrac) : massMax;
    const baseSpeed = Math.min(chargeMax, Math.min(controlledCap * (1.0 + 0.95 * c01), (power * 2.4 + 5) * 0.5 * (1.0 + 0.95 * c01)));
    // Everyday small props (cans, bottles, stones, tools <= 12 kg) stay snappy on tap
    // and scale cleanly up to 60–70 m/s on full charge at high TK level.
    if (hMass <= lightMax && typeof tkSmallPropLaunchSpeed === 'function' &&
        h.kind !== 'building' && h.kind !== 'struct_root') {
      const spSpeed = Math.min(chargeMax, tkSmallPropLaunchSpeed(hMass) * (0.92 + 0.08 * dMult) * (1.0 + (0.40 + 0.25 * lvFrac) * c01));
      const blend = hMass <= 3.0 ? 1.0 : Math.max(0, (lightMax - hMass) / Math.max(1, lightMax - 3.0));
      speed = baseSpeed * (1 - blend) + spSpeed * blend;
    } else {
      speed = baseSpeed;
    }
  }
  const dy = _camDir.y > -0.45 ? Math.max(0.06, _camDir.y + (hMass <= lightMax ? 0.09 : 0.14)) : _camDir.y;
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

// Off-target ballistic preview — subtle faint arc shown ONLY when no enemy is
// near the reticle (hidden whenever the soft homing cone sees an enemy).
function updateThrowArc(h) {
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const hMaxR = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing.maxRange : 46.0;
  if (findTkHomingTarget(_camPos, _camDir, hMaxR)) {
    arcLine.visible = false;
    arcMarker.visible = false;
    return;
  }
  throwHurlVelocity(h, _arcV, tk.throwCharge.active ? tk.throwCharge.charge01 : 0);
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
  if (arcLine.material) {
    arcLine.material.opacity = (typeof TK_FEEL !== 'undefined' && TK_FEEL.arc) ? TK_FEEL.arc.propOpacity : 0.36;
  }
  arcLine.computeLineDistances(); // required for dashed material
  arcLine.visible = true;
  const gy = heightAt(_arcP.x, _arcP.z);
  arcMarker.position.set(_arcP.x, Math.max(_arcP.y, gy) + 0.06, _arcP.z);
  arcMarker.visible = true;
}

// Off-target ballistic preview while Slot [1] Gravel Pouch is equipped and ready.
// Automatically hides whenever an enemy enters the soft homing cone near the reticle.
function updateGravelArc() {
  if (!arcLine || !arcMarker || !arcGeo) return;
  if (gravelState.reloading || gravelState.charges <= 0 || player.dead) {
    arcLine.visible = false;
    arcMarker.visible = false;
    return;
  }
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const hMaxR = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing.maxRange : 46.0;
  if (findTkHomingTarget(_camPos, _camDir, hMaxR)) {
    arcLine.visible = false;
    arcMarker.visible = false;
    return;
  }
  _gvRight.set(-_camDir.z, 0, _camDir.x);
  if (_gvRight.lengthSq() > 1e-6) _gvRight.normalize();
  else _gvRight.set(1, 0, 0);
  _gvUp.crossVectors(_gvRight, _camDir).normalize();
  _arcP.copy(_camPos)
    .addScaledVector(_camDir, 0.65)
    .addScaledVector(_gvRight, 0.14)
    .addScaledVector(_gvUp, -0.10);
  const modCfg = typeof _gravelModCfg === 'function' ? _gravelModCfg() : { speedMult: 1, gravityMult: 1 };
  const spd = (typeof tkGravelSpeed === 'function' ? tkGravelSpeed() : 24.0) * (modCfg.speedMult || 1);
  const gGrav = ((typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel.gravity : 15.5) * (modCfg.gravityMult || 1);
  _arcV.set(_camDir.x, _camDir.y + (modCfg.pellets === 1 ? 0.012 : 0.025), _camDir.z).normalize().multiplyScalar(spd);
  const colliders = arcColliders(_arcP, _arcV);
  const attr = arcGeo.attributes.position;
  const stepDt = 0.045;
  let n = ARC_STEPS;
  for (let i = 0; i < ARC_STEPS; i++) {
    attr.setXYZ(i, _arcP.x, _arcP.y, _arcP.z);
    _arcV.y -= gGrav * stepDt;
    _arcP.addScaledVector(_arcV, stepDt);
    if (i >= 2 && arcHitsCollider(_arcP, colliders)) {
      const j = Math.min(i + 1, ARC_STEPS - 1);
      attr.setXYZ(j, _arcP.x, _arcP.y, _arcP.z);
      n = j + 1;
      break;
    }
    const floor = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(_arcP.x, _arcP.z) : heightAt(_arcP.x, _arcP.z)) + 0.05;
    if (_arcP.y <= floor) {
      _arcP.y = floor;
      const j = Math.min(i + 1, ARC_STEPS - 1);
      attr.setXYZ(j, _arcP.x, _arcP.y, _arcP.z);
      n = j + 1;
      break;
    }
  }
  for (let i = n; i < ARC_STEPS; i++) attr.setXYZ(i, _arcP.x, _arcP.y, _arcP.z);
  attr.needsUpdate = true;
  if (arcLine.material) {
    arcLine.material.opacity = (typeof TK_FEEL !== 'undefined' && TK_FEEL.arc) ? TK_FEEL.arc.gravelOpacity : 0.34;
  }
  arcLine.computeLineDistances();
  arcLine.visible = true;
  const gy = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(_arcP.x, _arcP.z) : heightAt(_arcP.x, _arcP.z);
  arcMarker.position.set(_arcP.x, Math.max(_arcP.y, gy) + 0.05, _arcP.z);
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
    if (spd >= 6.0 && b.type === CANNON.Body.DYNAMIC) {
      registerTkThrownCcd(b, h.rec, h.mass || 1);
    }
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
function releaseHeldThrow(charge01) {
  const c01 = Math.max(0, Math.min(1, charge01 || 0));
  const h = tk.held;
  if (!h) return;
  if (h.kind === 'heavy_group') { releaseHeavyGroup(h, 'throw', TK.hurlBoost * (1 + 0.35 * c01)); return; }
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
  throwHurlVelocity(h, _throwVel, c01);
  h.body.velocity.copy(_throwVel);
  const throwSpd = h.body.velocity.length();
  const hPos = h.body.position;
  const hBody = h.body;
  const hRec = h.rec;
  const hMassVal = h.mass || 1;
  const isHeavyThrow = !!(h.heavyPull || (h.mass || 0) >= 250 || c01 >= 0.45);
  hurlRelease(h, throwSpd);
  if (hBody && hBody.type === CANNON.Body.DYNAMIC && throwSpd >= 6.0) {
    camera.getWorldPosition(_camPos);
    camera.getWorldDirection(_camDir);
    registerTkHomingProjectile(hBody, hRec, hMassVal, _camPos, _camDir);
  }
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyThrow ? 'heavy_throw' : 'throw', Math.min(1.6, (isHeavyThrow ? 1.1 : 0.9) + throwSpd * 0.025 + c01 * 0.35));
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyThrow ? 'heavy_throw' : 'throw', hPos, hBody);
  }
  if (c01 > 0.15 && typeof shakeCamera === 'function') {
    shakeCamera(Math.min(0.28, 0.08 + c01 * 0.18));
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
  const lightMax = (typeof TK_FEEL !== 'undefined' && TK_FEEL.smallProp) ? TK_FEEL.smallProp.lightMassMax : 12.0;
  const lightCap = (h.mass <= lightMax && typeof tkSmallPropLaunchSpeed === 'function') ? tkSmallPropLaunchSpeed(h.mass) * 1.08 : 35.0;
  const maxThrow = h.kind === 'car' ? 25.0 : h.kind === 'enemy' ? 29.0 : Math.min(Math.max(35.0, lightCap), tkMaxThrowSpeedForMass(Math.max(1, h.mass)));
  if (_throwVel.length() > maxThrow) _throwVel.setLength(maxThrow);
  h.body.velocity.copy(_throwVel);
  const gPos = h.body.position;
  const isHeavyG = !!(h.heavyPull || (h.mass || 0) >= 250);
  hurlRelease(h, h.body.velocity.length());
  if (typeof fpTriggerImpulse === 'function') {
    fpTriggerImpulse(isHeavyG ? 'heavy_throw' : 'throw', isHeavyG ? 1.25 : 1.12);
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis(isHeavyG ? 'heavy_throw' : 'throw', gPos, h.body);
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
  if (t && t.kind === 'lamp_bulb' && t.rec && t.dist <= range && typeof shatterLampBulb === 'function') {
    shatterLampBulb(t.rec, { emitNoise: true });
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('pull', 0.9);
    if (typeof wantedWitnessTelekinesis === 'function') wantedWitnessTelekinesis('push', t.point);
    return;
  }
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
    if (t.kind === 'lamp_bulb' && t.rec) {
      if (typeof shatterLampBulb === 'function') shatterLampBulb(t.rec, { emitNoise: true });
      audioShove();
      t = null;
    } else if (t.kind === 'site') {
      if (t.rec.breakable) {
        breakSite(t.rec);
        _awardStrainOrFlat(5, t.rec, 2.5);
        fxSparks(t.point.x, t.point.y, t.point.z);
      }
    } else if (t.kind === 'fragile_fixture') {
      const reqLv = typeof tkFragileUnlockLevel === 'function' ? tkFragileUnlockLevel(t.rec.fragileKind) : 1;
      if (prog.level < reqLv) {
        _denyStructuralGate(t.point, (t.rec.label || 'fixture') + ' detaches at TK Lv.' + reqLv);
        t = null;
      } else {
        const res = typeof activateFragileFixture === 'function'
          ? activateFragileFixture(t.rec, { shatterOnly: t.rec.fragileKind === 'glass', hitPoint: t.point })
          : null;
        if (res && res.shattered) {
          _awardStrainOrFlat(6, t.rec, t.rec.mass || 2.0);
          fxSparks(t.point.x, t.point.y, t.point.z);
          audioShove();
          t = null;
        } else if (res && res.propRec && res.propRec.body) {
          t.kind = 'prop'; t.rec = res.propRec; t.body = res.propRec.body;
        } else {
          t = null;
        }
      }
    } else {
      if (t.kind === 'microprop') {
        const dyn = typeof activateMicroProp === 'function' ? activateMicroProp(t.rec) : null;
        if (dyn) { t.kind = 'microdyn'; t.rec = dyn; t.body = dyn.body; }
        else t = null;
      } else if (t.kind === 'topple_prop') {
        if (t.rec && t.rec.cluster && !t.rec.cluster.activated && typeof activateToppleCluster === 'function') {
          activateToppleCluster(t.rec.cluster);
        }
        if (t.rec && t.rec.propRec && t.rec.propRec.body) {
          t.kind = 'prop'; t.rec = t.rec.propRec; t.body = t.rec.body; t._isTopple = true;
        } else {
          t = null;
        }
      }
    }
    if (t && t.kind !== 'site') {
      const m = t.kind === 'drone' ? 12 : t.kind === 'sentry' ? (SENTRY.tkMass || 18) : t.kind === 'car' ? (t.rec.mass || 1300) : t.kind === 'enemy' ? ((t.rec.stats && t.rec.stats.mass) || TK.enemyMass) : t.kind === 'voronoi_wall' ? 28 : t.kind === 'struct_root' ? (t.mass || 600) : t.rec.mass;
      if (t.kind === 'struct_root') {
        if (typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
          _denyStructuralGate(t.point, 'whole buildings unlock at TK Lv.21');
        } else {
          camera.getWorldDirection(_camDir);
          if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.toppleBuildingRoot) {
            STRUCTURAL_ASSEMBLIES.toppleBuildingRoot(t.rec, _camDir, t.point);
          }
          _awardStrainOrFlat(Math.min(50, m * 0.04), t.rec, m);
          fxSparks(t.point.x, t.point.y, t.point.z);
          audioShove();
        }
      } else if (t.kind === 'struct_comp') {
        if (t.rec && t.rec.state === 'supported' && typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
          if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.shatterComponentGlazing &&
              STRUCTURAL_ASSEMBLIES.shatterComponentGlazing(t.rec, t.point)) {
            _awardStrainOrFlat(6, t.rec, 3.0);
            fxSparks(t.point.x, t.point.y, t.point.z);
            audioShove();
          } else {
            _denyStructuralGate(t.point, 'attached concrete & masonry unlock at TK Lv.21');
          }
        } else {
          camera.getWorldDirection(_camDir);
          if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.damageComponent) {
            const imp = _camDir.clone().multiplyScalar(13.5);
            imp.y += 2.2;
            STRUCTURAL_ASSEMBLIES.damageComponent(t.rec, 64, imp, t.point);
          }
          _awardStrainOrFlat(m * 0.9, t.body || t.rec, m);
          fxSparks(t.point.x, t.point.y, t.point.z);
          audioShove();
        }
      } else if (t.kind === 'struct_rebar') {
        camera.getWorldDirection(_camDir);
        if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.ripRebarBundle) {
          const rb = STRUCTURAL_ASSEMBLIES.ripRebarBundle(t.rec, t.point, _camDir);
          if (rb && rb.body) {
            rb.body.wakeUp();
            rb.body.velocity.set(_camDir.x * 12, _camDir.y * 12 + 2.4, _camDir.z * 12);
          }
        }
        _awardStrainOrFlat(m * 0.8, t.body || t.rec, m);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else if (t.kind === 'voronoi_wall') {
        if (typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
          _denyStructuralGate(t.point, 'masonry walls unlock at TK Lv.21');
        } else {
          camera.getWorldDirection(_camDir);
          if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.fractureBuildingAt) {
            VORONOI_FRACTURE.fractureBuildingAt(t.rec, t.point, t.normal, _camDir, 26, {});
          }
          _awardStrainOrFlat(m * 0.9, t.rec, m);
          fxSparks(t.point.x, t.point.y, t.point.z);
          audioShove();
        }
      } else if (t.kind === 'building') {
        if (t.rec && t.rec.state === 'static' && t.rec.kind !== 'glass' &&
            typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
          _denyStructuralGate(t.point, 'attached building blocks unlock at TK Lv.21');
        } else {
          hitBuildingBlock(t.rec, 20, t.point);
          _awardStrainOrFlat(m * 0.8, t.body || t.rec, m);
          fxSparks(t.point.x, t.point.y, t.point.z);
          audioShove();
        }
      } else if (t.kind === 'nature') {
        natureShove(t.rec);
        _awardStrainOrFlat(m * 0.8, t.body || t.rec, m);
        fxSparks(t.point.x, t.point.y, t.point.z);
        audioShove();
      } else {
        const b = t.body;
        camera.getWorldPosition(_camPos);
        camera.getWorldDirection(_camDir);
        const sdx = t.point.x - _camPos.x, sdy = t.point.y - _camPos.y, sdz = t.point.z - _camPos.z;
        const power = (9 + m * 0.25) * tkDistMult(Math.sqrt(sdx * sdx + sdy * sdy + sdz * sdz));
        b.wakeUp();
        b.__tkThrowT = nowSec();
        if (t._isTopple || (t.kind === 'prop' && t.rec && t.rec._toppleCluster)) {
          // Top-edge flick impulse: off-center torque tips stacked crates/pallets/drums into a physical cascade
          const flickSpd = Math.min(7.8, Math.max(3.6, power * 0.58));
          b.velocity.x += _camDir.x * flickSpd;
          b.velocity.y += Math.max(0.6, _camDir.y * flickSpd * 0.5 + 0.85);
          b.velocity.z += _camDir.z * flickSpd;
          if (t.point && b.position && b.angularVelocity) {
            const rx = t.point.x - b.position.x;
            const ry = Math.max(0.08, t.point.y - b.position.y);
            const rz = t.point.z - b.position.z;
            const ix = _camDir.x * flickSpd * 1.4;
            const iy = _camDir.y * flickSpd * 0.4;
            const iz = _camDir.z * flickSpd * 1.4;
            b.angularVelocity.x += (ry * iz - rz * iy) * 2.2;
            b.angularVelocity.y += (rz * ix - rx * iz) * 1.1;
            b.angularVelocity.z += (rx * iy - ry * ix) * 2.2;
          }
        } else {
          b.velocity.x += _camDir.x * power;
          b.velocity.y += _camDir.y * power + 2.5;
          b.velocity.z += _camDir.z * power;
        }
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
            damageEnemy(t.rec, TK.shoveDamage, t.point, _camDir);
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
        if (t.kind !== 'sentry' && t.kind !== 'car' && !t._isTopple) {
          b.angularVelocity.x += (Math.random() - 0.5) * 6;
          b.angularVelocity.z += (Math.random() - 0.5) * 6;
        }
        _awardStrainOrFlat(Math.max(1.5, m * 0.8), b, m);
        if (t.kind === 'prop' || t.kind === 'microdyn') {
          _checkCoverRipBonus(b.position, m);
          _checkStealthTkBonus(b.position);
        }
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
    wantedWitnessTelekinesis('push', wavePt, t && t.body ? t.body : null);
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
  const dbCharging = isDebrisBallCharging();
  if (!tk.held && !dbCharging && nowSec() - tk.lastUseT > TK.regenDelay) {
    tk.energy = Math.min(tkEnergyMax(), tk.energy + tkRegen() * dt);
  } else if (tk.held && !dbCharging) {
    // channeling feeds you back a little — half regen while holding
    tk.energy = Math.min(tkEnergyMax(), tk.energy + tkRegen() * 0.5 * dt);
  }
  tk.shockCd = Math.max(0, tk.shockCd - dt);
  uiSetEnergy(tk.energy / tkEnergyMax());
  stepTkThrownCcd(dt);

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
    } else if (h.kind === 'story_hat') {
      if (!h.rec || h.rec.state === 'collected' || h.rec.state === 'perched') {
        tk.held = null;
        beamLine.visible = false;
      }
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
  updateTkHoming(dt); // projectile-only soft enemy homing (zero camera tug)
  updateGravelPouch(dt, time);
  updateDebrisShield(dt, time);
  updateDebrisBall(dt, time);

  // Level-gated hold-RMB throw charge update
  if (tk.throwCharge.active) {
    if (!tk.held || !tk.rmb) {
      _resetThrowCharge();
    } else {
      const cap = tkMaxChargeCap();
      tk.throwCharge.t += dt;
      const c01 = tk.throwCharge.t >= 0.10
        ? Math.min(cap, (tk.throwCharge.t - 0.10) / 1.05)
        : 0;
      const tier = c01 >= 0.85 ? 2 : (c01 >= 0.42 ? 1 : 0);
      tk.throwCharge.charge01 = c01;
      tk.throwCharge.tier = tier;
      if (typeof uiSetThrowCharge === 'function') uiSetThrowCharge(c01, tier, c01 > 0.005);
    }
  }

  // Expose live state flags for Pass 5 (js/hand_poses.js)
  const mpSt = (typeof getMassPinState === 'function') ? getMassPinState() : null;
  const mpActive = !!(mpSt && mpSt.active);
  if (mpActive && !_prevMassPinActive) TK_STATE.massPinPulse = 1.0;
  else TK_STATE.massPinPulse = Math.max(mpActive ? 0.35 : 0, TK_STATE.massPinPulse - dt * 2.2);
  _prevMassPinActive = mpActive;

  const gunEq = !!(typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'gun');
  const sledgeEq = !!(typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'sledge');
  TK_STATE.gunEquipped = gunEq;
  TK_STATE.sledgeEquipped = sledgeEq;
  TK_STATE.gunBashPulse = (typeof fpWeapon !== 'undefined' && fpWeapon) ? (fpWeapon.bashPulse || 0) : 0;
  TK_STATE.gravelVariant = (typeof tkActiveMod === 'function' ? tkActiveMod('gravel') : 'scatter') === 'slug' ? 'slug' : 'scatter';
  TK_STATE.shieldState = debrisShieldState.dispersing ? 'throwing' : (debrisShieldState.active ? 'orbiting' : 'idle');
  TK_STATE.debrisBallRatio = debrisBallState.charging ? Math.max(0, Math.min(1, debrisBallState.chargeFrac || 0)) : 0;
  TK_STATE.tkHolding = !!tk.held;
  TK_STATE.heldMass = tk.held ? (tk.held.mass || (tk.held.rec && tk.held.rec.mass) || 10) : 0;
  TK_STATE.shieldMod = (typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide');
  TK_STATE.debrisBallMod = (typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst');
  TK_STATE.tkCharge01 = tk.throwCharge.active ? tk.throwCharge.charge01 : 0;
  TK_STATE.tkChargeTier = tk.throwCharge.active ? tk.throwCharge.tier : 0;
  TK_STATE.grabState = !tk.held ? 'idle' : (tk.throwCharge.active ? 'charging' : (tk.held.inPlaceLocked ? 'in_place' : 'dragging'));
  if (sledgeEq) TK_STATE.activeSlot = 6;
  else if (gunEq) TK_STATE.activeSlot = 5;
  else if (mpActive) TK_STATE.activeSlot = 4;
  else if (typeof invIsDebrisBallEquipped === 'function' && invIsDebrisBallEquipped()) TK_STATE.activeSlot = 3;
  else if (typeof invIsShieldEquipped === 'function' && invIsShieldEquipped()) TK_STATE.activeSlot = 2;
  else if (typeof invIsGravelEquipped === 'function' && invIsGravelEquipped()) TK_STATE.activeSlot = 1;
  else TK_STATE.activeSlot = 0;

  if (tk.held) updateHold(dt, time);
  else {
    if (!tk.tetherSrc) beamLine.visible = false;
    tkLight.intensity = 0;
    if (typeof invIsGravelEquipped === 'function' && invIsGravelEquipped() && !tk.heavyGrab) {
      updateGravelArc();
    } else {
      arcLine.visible = false; arcMarker.visible = false;
    }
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
    case 'topple_prop': {
      if (rec && rec.cluster && !rec.cluster.activated && typeof activateToppleCluster === 'function') {
        activateToppleCluster(rec.cluster);
      }
      if (!rec || !rec.propRec || !rec.propRec.body) return false;
      t.kind = 'prop'; t.rec = rec.propRec; t.body = rec.propRec.body;
      tk.holds.push({ kind: 'prop', rec: rec.propRec, body: rec.propRec.body, mass: rec.propRec.mass || 2, prevType: freeze(rec.propRec.body) });
      return true;
    }
    case 'struct_comp': {
      if (!rec || rec.state === 'broken') return false;
      if (rec.state === 'supported' && typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
        _denyStructuralGate(t.point, 'attached concrete & masonry unlock at TK Lv.21');
        return false;
      }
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
      if (rec.state === 'static' && rec.kind !== 'glass' && typeof tkStructuralUnlocked === 'function' && !tkStructuralUnlocked()) {
        _denyStructuralGate(t.point, 'attached building blocks unlock at TK Lv.21');
        return false;
      }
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
  const pinDurM = typeof tkPinDurationMult === 'function' ? tkPinDurationMult() : 1;
  const cost = (TK.holdDrainBase + mass * TK.holdDrainMass) / pinDurM;
  if ((kind === 'enemy' || kind === 'drone' || kind === 'sentry') && typeof awardTkBonusXp === 'function') {
    awardTkBonusXp('PIN', undefined, 'threat immobilized');
  }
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
  // Capture pre-pin velocity so pinning a moving projectile earns the PIN bonus
  const preVel = t.body && t.body.velocity;
  const preSpd = preVel ? Math.hypot(preVel.x || 0, preVel.y || 0, preVel.z || 0) : 0;
  if (pinTarget(t)) {
    const h = tk.holds[tk.holds.length - 1];
    const pinDurM = typeof tkPinDurationMult === 'function' ? tkPinDurationMult() : 1;
    const cost = (TK.holdDrainBase + h.mass * TK.holdDrainMass) / pinDurM;
    const minProjSpd = (typeof TK_PROGRESSION !== 'undefined' && TK_PROGRESSION.pinProjectileMinSpeed) || 3.5;
    if (typeof awardTkBonusXp === 'function') {
      if (h.kind === 'enemy' || h.kind === 'drone' || h.kind === 'sentry') {
        awardTkBonusXp('PIN', undefined, 'threat immobilized');
      } else if (preSpd >= minProjSpd) {
        awardTkBonusXp('PIN', undefined, 'mid-air stop');
      }
    }
    uiToast('PINNED', h.kind + ' — ' + cost.toFixed(1) + ' tk/s');
    audioGrab();
    const fp = (h.body && h.body.position) || (t.body && t.body.position) || (t.rec && t.rec.pos);
    if (fp) fxGrabBurst(fp);
  } else audioDenied();
}

// per-frame drain + cleanup; empty energy fizzles every pin loose
function updateHolds(dt) {
  if (!tk.holds.length) return;
  const pinDurM = typeof tkPinDurationMult === 'function' ? tkPinDurationMult() : 1;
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
    drain += (TK.holdDrainBase + h.mass * TK.holdDrainMass) / pinDurM;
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
  if (h.kind === 'story_hat') {
    if (h.rec && h.rec.pos) {
      camera.getWorldPosition(_camPos);
      camera.getWorldDirection(_camDir);
      const handOrigin = _camPos.clone().addScaledVector(_camDir, 0.55);
      handOrigin.y -= 0.18;
      beamLine.visible = true;
      setBeam(handOrigin.x, handOrigin.y, handOrigin.z, h.rec.pos.x, h.rec.pos.y, h.rec.pos.z, 0.025);
      tkLight.position.copy(h.rec.pos);
      tkLight.intensity = 0.65;
    }
    return;
  }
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
    // True in-place grab: hold object anchored where it sits until player aims, moves, scrolls, pulls, or charges
    if (h.inPlaceLocked && h.attachWorldPt && h.attachCamPos && h.attachCamDir) {
      const aimMoved = _camDir.dot(h.attachCamDir) < 0.9994;
      const camMoved = _camPos.distanceToSquared(h.attachCamPos) > 0.0484; // > 0.22 m
      const distScrolled = Math.abs(tk.holdDist - h.attachHoldDist) > 0.05;
      if (aimMoved || camMoved || distScrolled || tk.pullMode || tk.throwCharge.active) {
        h.inPlaceLocked = false;
        tk.holdDist = Math.max(TK.holdRangeMin, Math.min(Math.min(TK.holdRangeMax, tkRangeMax()), _camPos.distanceTo(h.attachWorldPt)));
        _holdPoint.copy(_camPos).addScaledVector(_camDir, tk.holdDist);
      } else {
        _holdPoint.copy(h.attachWorldPt);
        b.velocity.set(0, 0, 0);
        if (b.angularVelocity) b.angularVelocity.set(0, 0, 0);
      }
    }
    if (!h.inPlaceLocked) {
      // Subtle mass-scaled sag + slight pull-back while charging RMB throw
      _holdPoint.y -= Math.min(0.42, 0.038 * Math.pow(Math.max(1, h.mass) / 10, 0.45));
      if (tk.throwCharge.active && tk.throwCharge.charge01 > 0) {
        _holdPoint.addScaledVector(_camDir, -0.55 * tk.throwCharge.charge01);
      }
    }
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

  // smooth velocity (mass-scaled inertia so heavier objects feel weighty)
  if (h.inPlaceLocked && !tr) {
    b.velocity.set(0, 0, 0);
    if (b.angularVelocity) b.angularVelocity.set(0, 0, 0);
  } else {
    const massScale = 1 / Math.pow(Math.max(1, h.mass) / 10, 0.35);
    const k = Math.min(1, dt * (9.0 * Math.max(0.24, Math.min(1.30, massScale))));
    b.velocity.x += (_tmpV.x - b.velocity.x) * k;
    b.velocity.y += (_tmpV.y - b.velocity.y) * k;
    b.velocity.z += (_tmpV.z - b.velocity.z) * k;
  }

  // Validation pass: NaN / Infinity Guard on held body velocity
  if (!Number.isFinite(b.velocity.x) || !Number.isFinite(b.velocity.y) || !Number.isFinite(b.velocity.z)) {
    b.velocity.set(0, 0, 0);
  }

  // Smooth torque ramp past BUILDING_ROT_LOCK (0.25 m) instead of a stiff 1.25 m rail
  let rotRamp = 1.0;
  if (h.kind === 'building' && h.grabOrigin) {
    const pullDist = Math.hypot(
      b.position.x - h.grabOrigin.x,
      b.position.y - h.grabOrigin.y,
      b.position.z - h.grabOrigin.z
    );
    const rt = Math.max(0, Math.min(1, (pullDist - BUILDING_ROT_LOCK) / 0.35));
    rotRamp = rt * rt * (3 - 2 * rt);
  }
  const rotLocked = rotRamp <= 0.001;

  // grip torque — spring pull + gravity about the center, integrated into
  // angularVelocity so the body swings and pivots like a real held object
  if (h.inPlaceLocked && !tr) {
    if (b.angularVelocity) b.angularVelocity.set(0, 0, 0);
  } else if (hasGrip && h.gripI && !rotLocked) {
    const iU = h.gripI;
    const ax = _gE.x * GRIP_TQ_SPRING, ay = _gE.y * GRIP_TQ_SPRING - GRIP_TQ_GRAV, az = _gE.z * GRIP_TQ_SPRING;
    // τ/m = r × a (specific torque — mass cancels)
    const tx = rY * az - rZ * ay;
    const ty = rZ * ax - rX * az;
    const tz = rX * ay - rY * ax;
    const sc = (GRIP_TQ_SCALE * rotRamp) * dt / iU;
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
  if (h.kind === 'prop' && h.rec && !h.rec.dead && !h.inPlaceLocked) {
    const gh = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(b.position.x, b.position.z) : heightAt(b.position.x, b.position.z));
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
      const floor = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(b.position.x, b.position.z) : heightAt(b.position.x, b.position.z)) + GRIP_LIFT;
      if (minY < floor) {
        b.position.y += (floor - minY);
        b.velocity.y = Math.max(0, b.velocity.y);
        b.angularVelocity.x *= 0.6; b.angularVelocity.z *= 0.6;
      }
    }
  }

  // energy drain ∝ mass, softened by mastery — plus XP for the effort.
  // Seismic clusters (even a 1-block seed) drain at the reduced cluster
  // rate: structure-tearing is a slow burn, not a per-kg fizzle.
  const drainK = h.cluster ? CLUSTER_DRAIN_K : (h.kind === 'enemy' ? 0.06 : 1);
  const drainMass = (h.kind === 'struct_comp' && h.rec && h.rec.seizeMass) ? h.rec.seizeMass : h.mass;
  tk.energy -= (TK.drainBase + drainMass * TK.drainPerMass * drainK) * tkDrainMult() * dt;
  _awardStrainOrFlat(drainMass * dt * 0.5, b, drainMass, { continuous: true });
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

  // Off-target dummy throw arc preview — shown at any level when holding a
  // throwable prop and no enemy is inside the soft homing cone
  if (!tr && h.kind !== 'struct_root' && h.kind !== 'heavy_group') updateThrowArc(h);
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
  // carry momentum); a still-single cluster member shows off-target preview
  if (cl.blocks.length <= 1) updateThrowArc(h);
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

  // Reduced energy drain — small-prop multi-grabs cost standard prop drain instead of heavy-squad drain
  const groupDrain = h.isSmallMulti
    ? (TK.drainBase + h.mass * TK.drainPerMass * 0.85 + members.length * 0.35)
    : (TK.drainBase * 1.6 + Math.min(20, members.length * 1.5 + Math.sqrt(Math.max(1, h.mass)) * 0.22));
  tk.energy -= groupDrain * tkDrainMult() * dt;
  _awardStrainOrFlat(
    h.isSmallMulti ? (Math.max(1.5, h.mass * 0.45 + members.length * 0.6) * dt) : (Math.min(45, h.mass * 0.03 + members.length * 0.8) * dt),
    (members[0] && members[0].body) || anchor,
    h.mass,
    { continuous: true }
  );
  if (tk.energy <= 0) {
    tk.energy = 0;
    releaseHeld(TK.throwBoost * 0.85);
    return;
  }

  // TK beam + light + motes across captured cluster
  beamLine.visible = true;
  setBeam(_camPos.x, _camPos.y - 0.25, _camPos.z, anchor.position.x, anchor.position.y, anchor.position.z, h.isSmallMulti ? 0.034 : 0.058);
  tkLight.position.set(
    (_camPos.x + anchor.position.x) * 0.5,
    (_camPos.y + anchor.position.y) * 0.5,
    (_camPos.z + anchor.position.z) * 0.5
  );
  tkLight.intensity = h.isSmallMulti ? 0.92 : 1.2;
  if (Math.random() < dt * (h.isSmallMulti ? 18 : 28)) {
    const sample = members[Math.floor(Math.random() * members.length)];
    const spPos = (sample && sample.body && sample.body.position) || anchor.position;
    fxTkMotes(spPos.x, spPos.y, spPos.z);
  }
  arcLine.visible = false;
  arcMarker.visible = false;
}

// ============================================================
// IN-FLIGHT PROJECTILE-ONLY SOFT ENEMY HOMING (zero camera tug)
// ============================================================

function _homingTargetCenter(target, out) {
  if (!target || !target.body || !target.body.position) return null;
  const p = target.body.position;
  out.set(p.x, p.y, p.z);
  return out;
}

function _homingTargetAlive(target) {
  if (!target || !target.body || !target.body.position) return false;
  if (target.kind === 'enemy') return !!(target.ref && !target.ref.dead && !target.ref.held);
  if (target.kind === 'drone') return !!(target.ref && !target.ref.held && typeof droneAlive === 'function' && droneAlive(target.ref));
  if (target.kind === 'sentry') return !!(target.ref && !target.ref.dead && !target.ref.held);
  return false;
}

// Acquire the best enemy/drone/sentry inside the forward homing cone with clear LOS.
// Read-only — NEVER touches camera rotation, player yaw/pitch, or reticle position.
function findTkHomingTarget(origin, dir, maxRangeOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing : { coneDeg: 11.5, maxRange: 46.0 };
  const maxRange = maxRangeOverride || cfg.maxRange || 46.0;
  const cosMin = Math.cos((cfg.coneDeg || 11.5) * Math.PI / 180);
  let best = null;
  let bestScore = Infinity;

  const evalCandidate = (kind, ref, body) => {
    if (!ref || !body || !body.position) return;
    const bp = body.position;
    const dx = bp.x - origin.x, dy = bp.y - origin.y, dz = bp.z - origin.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 2.25 || d2 > maxRange * maxRange) return;
    const dist = Math.sqrt(d2);
    const invD = 1 / dist;
    const dot = (dx * dir.x + dy * dir.y + dz * dir.z) * invD;
    if (dot < cosMin) return;
    const score = (1 - dot) + dist * 0.0008;
    if (score >= bestScore) return;
    _hmTgt.set(bp.x, bp.y, bp.z);
    if (typeof losClear === 'function' && !losClear(origin, _hmTgt)) return;
    bestScore = score;
    best = { kind, ref, body };
  };

  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.held || !e.body) continue;
      evalCandidate('enemy', e, e.body);
    }
  }
  if (typeof drones !== 'undefined' && Array.isArray(drones)) {
    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      if (!d || d.held || !d.body) continue;
      if (typeof droneAlive === 'function' && !droneAlive(d)) continue;
      evalCandidate('drone', d, d.body);
    }
  }
  if (typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    for (let i = 0; i < sentries.length; i++) {
      const s = sentries[i];
      if (!s || s.dead || s.held || !s.body) continue;
      evalCandidate('sentry', s, s.body);
    }
  }
  return best;
}

function registerTkHomingProjectile(body, rec, mass, origin, dir) {
  if (!body || !body.velocity) return null;
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing : null;
  const minSpd = cfg ? cfg.minSpeedAbs : 5.5;
  const initSpd = Math.hypot(body.velocity.x, body.velocity.y, body.velocity.z);
  if (initSpd < minSpd) return null;
  const target = findTkHomingTarget(origin, dir, cfg ? cfg.maxRange : 46.0);
  if (!target) return null;
  body.__homingHitGeom = false;
  // Deduplicate if body was already tracked
  for (let i = tk.homing.length - 1; i >= 0; i--) {
    if (tk.homing[i].body === body) tk.homing.splice(i, 1);
  }
  tk.homing.push({
    body,
    rec,
    mass: Math.max(0.2, mass || 1),
    target,
    t: 0,
    initSpd,
    losT: 0,
  });
  return target;
}

// Smoothly steer a velocity vector (vx,vy,vz) toward desired unit vector _hmDes
// capped by maxTurn (radians), preserving speed. Returns false if break-angle exceeded.
function _steerVelocityToward(velObj, targetPos, targetVel, speed, dt, turnRate, breakCos, gravComp) {
  const spd = speed;
  if (spd < 0.01) return false;
  _hmDir.set(velObj.x / spd, velObj.y / spd, velObj.z / spd);
  _hmDes.set(targetPos.x - _hmPos.x, targetPos.y - _hmPos.y, targetPos.z - _hmPos.z);
  const dist = _hmDes.length();
  if (dist < 0.55) return false;
  if (targetVel) {
    const leadT = Math.min((typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing.leadTime : 0.14, dist / Math.max(8, spd));
    _hmDes.x += targetVel.x * leadT;
    _hmDes.y += targetVel.y * leadT * 0.4;
    _hmDes.z += targetVel.z * leadT;
  }
  const dLen = _hmDes.length();
  if (dLen < 0.1) return false;
  _hmDes.multiplyScalar(1 / dLen);
  const dot = Math.max(-1, Math.min(1, _hmDir.dot(_hmDes)));
  if (dot < breakCos) return false;
  const angle = Math.acos(dot);
  const maxTurn = turnRate * dt;
  if (angle > 1e-4) {
    const frac = Math.min(1, maxTurn / angle);
    _hmDir.lerp(_hmDes, frac).normalize();
  }
  velObj.x = _hmDir.x * spd;
  velObj.y = _hmDir.y * spd + (gravComp || 0) * dt;
  velObj.z = _hmDir.z * spd;
  return true;
}

function updateTkHoming(dt) {
  if (!tk.homing || tk.homing.length === 0) return;
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing : {
    maxDuration: 1.45, breakAngleDeg: 48.0, minSpeedFrac: 0.48, minSpeedAbs: 5.5,
    propTurnRate: 2.1, maxTrackRange: 58.0,
  };
  const breakCos = Math.cos((cfg.breakAngleDeg || 48.0) * Math.PI / 180);
  const maxTrackSq = (cfg.maxTrackRange || 58.0) * (cfg.maxTrackRange || 58.0);

  for (let i = tk.homing.length - 1; i >= 0; i--) {
    const h = tk.homing[i];
    const b = h.body;
    h.t += dt;
    if (!b || !b.position || !b.velocity ||
        b.type !== CANNON.Body.DYNAMIC ||
        b.sleepState === CANNON.Body.SLEEPING ||
        b.__homingHitGeom ||
        h.t > cfg.maxDuration ||
        !_homingTargetAlive(h.target)) {
      tk.homing.splice(i, 1);
      continue;
    }
    const spd = Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z);
    if (spd < Math.max(cfg.minSpeedAbs, h.initSpd * cfg.minSpeedFrac)) {
      tk.homing.splice(i, 1);
      continue;
    }
    _hmPos.set(b.position.x, b.position.y, b.position.z);
    if (!_homingTargetCenter(h.target, _hmTgt)) {
      tk.homing.splice(i, 1);
      continue;
    }
    if (_hmPos.distanceToSquared(_hmTgt) > maxTrackSq) {
      tk.homing.splice(i, 1);
      continue;
    }
    // Periodic LOS verification — cover cleanly breaks homing
    h.losT -= dt;
    if (h.losT <= 0) {
      h.losT = 0.06;
      if (typeof losClear === 'function' && !losClear(_hmPos, _hmTgt)) {
        tk.homing.splice(i, 1);
        continue;
      }
    }
    const massScale = Math.pow(Math.max(1, h.mass), 0.22);
    const turnRate = (cfg.propTurnRate || 2.1) / massScale;
    const tgtVel = (h.target.body && h.target.body.velocity) ? h.target.body.velocity : null;
    if (!_steerVelocityToward(b.velocity, _hmTgt, tgtVel, spd, dt, turnRate, breakCos, GRAVITY * 0.22)) {
      tk.homing.splice(i, 1);
    }
  }
}

// ============================================================
// HOTBAR SLOT [1] — GRAVEL / PEBBLE POUCH (4-SHOT + RELOAD)
// Single lightweight InstancedMesh pool (0 CANNON.Body allocated)
// ============================================================

const gravelState = {
  charges: 4,
  maxCharges: 4,
  reloading: false,
  reloadT: 0,
  reloadDur: 1.10,
  autoReloadT: 0,
  fireCd: 0,
  surfaceKind: 'ground',
  mesh: null,
  active: [],
  swirl: [],
  dirtyMesh: false,
  hudSyncT: 0,
  dustT: 0,
  lastShotT: -99,
  lastHitKind: null,
  orbitPhase: 0,
  orbitBlend: 0,
  orbitCount: 0,
  orbitTier: 1,
  lastOrbitPos: new THREE.Vector3(),
};

const _gvFwdAxis = new THREE.Vector3(0, 0, 1);
const _gvDirTmp = new THREE.Vector3();

function _gravelModId() {
  return typeof tkActiveMod === 'function' ? tkActiveMod('gravel') : 'scatter';
}

function _gravelModCfg() {
  const id = _gravelModId();
  const mods = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel && TK_FEEL.gravel.mods) ? TK_FEEL.gravel.mods : null;
  if (mods && mods[id]) return mods[id];
  return id === 'slug'
    ? { pellets: 1, spreadDeg: 0, dmgMult: 1.55, speedMult: 1.38, gravityMult: 0.48, homingMult: 1.28, maxLife: 3.6, noiseMult: 0.72, staggerMult: 1.1, impulseMult: 2.35, maxDeltaV: 22.0, enemyKbMax: 7.8, energyCost: 2.2 }
    : { pellets: 5, spreadDeg: 4.8, dmgMult: 0.44, speedMult: 0.94, gravityMult: 1.04, homingMult: 0.85, maxLife: 2.4, noiseMult: 1.35, staggerMult: 1.35, impulseMult: 0.72, maxDeltaV: 14.0, enemyKbMax: 4.8, energyCost: 2.0 };
}

// Orbit evolution by TK mastery level:
//   Lv 1-5:  loose wobble, slower spin
//   Lv 6-15: tighter faster spin + subtle dust motes
//   Lv 16+:  crisp high-RPM ring
function _gravelOrbitProfile(levelOverride) {
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : ((typeof prog !== 'undefined' && prog && prog.level) ? prog.level : 1));
  if (L >= 16) {
    return { tier: 3, spinRate: 8.6, orbitR: 0.102, bobAmp: 0.004, wobbleAmp: 0.0, dustInterval: 0.24 };
  }
  if (L >= 6) {
    return { tier: 2, spinRate: 4.9, orbitR: 0.120, bobAmp: 0.010, wobbleAmp: 0.003, dustInterval: 0.34 };
  }
  return { tier: 1, spinRate: 2.6, orbitR: 0.140, bobAmp: 0.018, wobbleAmp: 0.008, dustInterval: 0 };
}

function syncGravelCapacity(refillIfIncreased) {
  const nextMax = typeof tkGravelMaxCharges === 'function' ? tkGravelMaxCharges() : 4;
  if (gravelState.maxCharges !== nextMax) {
    const delta = nextMax - gravelState.maxCharges;
    gravelState.maxCharges = nextMax;
    if (refillIfIncreased && delta > 0 && !gravelState.reloading) {
      gravelState.charges = Math.min(nextMax, gravelState.charges + delta);
    } else {
      gravelState.charges = Math.min(nextMax, gravelState.charges);
    }
  }
  gravelState.reloadDur = typeof tkGravelReloadTime === 'function' ? tkGravelReloadTime() : 1.10;
}

function getGravelPouchState() {
  syncGravelCapacity(false);
  return {
    charges: gravelState.charges,
    maxCharges: gravelState.maxCharges,
    reloading: gravelState.reloading,
    reloadFrac: gravelState.reloading ? Math.min(1, gravelState.reloadT / Math.max(0.01, gravelState.reloadDur)) : 0,
    surfaceKind: gravelState.surfaceKind,
    mod: _gravelModId(),
    orbitTier: _gravelOrbitProfile().tier,
  };
}

function initGravelPouch() {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel : {
    maxCharges: 4, reloadTime: 1.10, poolActiveMax: 24, poolSwirlMax: 24,
  };
  gravelState.maxCharges = typeof tkGravelMaxCharges === 'function' ? tkGravelMaxCharges() : (cfg.maxCharges || 4);
  gravelState.charges = gravelState.maxCharges;
  gravelState.reloadDur = typeof tkGravelReloadTime === 'function' ? tkGravelReloadTime() : (cfg.reloadTime || 1.10);
  const activeMax = cfg.poolActiveMax || 24;
  const swirlMax = cfg.poolSwirlMax || 24;
  const totalInst = activeMax + swirlMax;

  gravelState.active.length = 0;
  for (let i = 0; i < activeMax; i++) {
    const pos = new THREE.Vector3();
    gravelState.active.push({
      alive: false,
      idx: i,
      pos,
      vel: new THREE.Vector3(),
      rot: new THREE.Euler(),
      spin: new THREE.Vector3(),
      scale: new THREE.Vector3(1, 0.72, 0.88),
      age: 0,
      maxLife: 2.8,
      initSpd: 24,
      dmg: 7,
      gravityMult: 1.0,
      homingMult: 1.0,
      staggerMult: 1.0,
      noiseMult: 1.0,
      emitNoise: true,
      isSlug: false,
      target: null,
      losT: 0,
      stealthBody: { position: pos, __tkThrowT: 0, __isGravel: true },
    });
  }
  gravelState.swirl.length = 0;
  for (let i = 0; i < swirlMax; i++) {
    gravelState.swirl.push({
      alive: false,
      idx: activeMax + i,
      startPos: new THREE.Vector3(),
      angle: 0,
      radius: 0.7,
      delay: 0,
      spinSpd: 8,
      scale: 0.7,
    });
  }

  if (typeof scene !== 'undefined' && scene && (!gravelState.mesh || gravelState.mesh.parent !== scene)) {
    const geo = new THREE.DodecahedronGeometry(0.048, 0);
    if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
      AbilityMaterials.roughenGeometry(geo, 0.22, 11);
    }
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
    });
    if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
      AbilityMaterials.applyAbilitySurface(mat, 'gravel', {
        envMapIntensity: 0.44,
        vertexColors: !!(geo.attributes && geo.attributes.color),
      });
    }
    gravelState.rimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
      ? AbilityMaterials.applyRimGlow(mat, { color: 0x8be6ff, intensity: 0.0, power: 3.1 })
      : null;
    const mesh = new THREE.InstancedMesh(geo, mat, totalInst);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.isCoreEngine = true;
    const tints = [0x7e7971, 0x67645e, 0x8d8578, 0x595752, 0x999081, 0x706c64];
    _gvQuat.identity();
    for (let i = 0; i < totalInst; i++) {
      _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat, _gvZeroScale);
      mesh.setMatrixAt(i, _gvMat);
      _gvColor.setHex(tints[i % tints.length]);
      mesh.setColorAt(i, _gvColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
    gravelState.mesh = mesh;
  }
}

function _ensureGravelMesh() {
  if (typeof scene === 'undefined' || !scene) return;
  if (gravelState.mesh && gravelState.mesh.parent === scene) return;
  gravelState.mesh = null;
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel : {
    poolActiveMax: 24, poolSwirlMax: 24,
  };
  const totalInst = Math.max(
    (gravelState.active.length + gravelState.swirl.length),
    (cfg.poolActiveMax || 24) + (cfg.poolSwirlMax || 24)
  );
  const geo = new THREE.DodecahedronGeometry(0.048, 0);
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
    AbilityMaterials.roughenGeometry(geo, 0.22, 11);
  }
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
  });
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
    AbilityMaterials.applyAbilitySurface(mat, 'gravel', {
      envMapIntensity: 0.44,
      vertexColors: !!(geo.attributes && geo.attributes.color),
    });
  }
  gravelState.rimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
    ? AbilityMaterials.applyRimGlow(mat, { color: 0x8be6ff, intensity: 0.0, power: 3.1 })
    : null;
  const mesh = new THREE.InstancedMesh(geo, mat, totalInst);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData.isCoreEngine = true;
  const tints = [0x7e7971, 0x67645e, 0x8d8578, 0x595752, 0x999081, 0x706c64];
  _gvQuat.identity();
  for (let i = 0; i < totalInst; i++) {
    _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat, _gvZeroScale);
    mesh.setMatrixAt(i, _gvMat);
    _gvColor.setHex(tints[i % tints.length]);
    mesh.setColorAt(i, _gvColor);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);
  gravelState.mesh = mesh;
  gravelState.dirtyMesh = true;
}

function resetGravelPouch() {
  syncGravelCapacity(false);
  gravelState.charges = gravelState.maxCharges;
  gravelState.reloading = false;
  gravelState.reloadT = 0;
  gravelState.autoReloadT = 0;
  gravelState.fireCd = 0;
  gravelState.orbitPhase = 0;
  gravelState.orbitBlend = 0;
  gravelState.orbitCount = 0;
  for (let i = 0; i < gravelState.active.length; i++) gravelState.active[i].alive = false;
  for (let i = 0; i < gravelState.swirl.length; i++) gravelState.swirl[i].alive = false;
  if (gravelState.mesh) {
    _gvQuat.identity();
    const total = gravelState.active.length + gravelState.swirl.length;
    for (let i = 0; i < total; i++) {
      _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat, _gvZeroScale);
      gravelState.mesh.setMatrixAt(i, _gvMat);
    }
    gravelState.mesh.instanceMatrix.needsUpdate = true;
  }
  gravelState.dirtyMesh = false;
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
}

function _computeGravelBasis() {
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  _gvRight.set(-_camDir.z, 0, _camDir.x);
  if (_gvRight.lengthSq() > 1e-6) _gvRight.normalize();
  else _gvRight.set(1, 0, 0);
  _gvUp.crossVectors(_gvRight, _camDir).normalize();
}

function _updateGravelPalmPos() {
  _computeGravelBasis();
  if (typeof getFpPalmWorldPos === 'function' && typeof fpHands !== 'undefined' && fpHands) {
    getFpPalmWorldPos(1, _gvPalm);
    _gvPalm.addScaledVector(_camDir, 0.20).addScaledVector(_gvUp, 0.065);
    // Keep orbiting gravel stones comfortably beyond camera.near (0.35 m) so none slice
    const fwdDist = (_gvPalm.x - _camPos.x) * _camDir.x + (_gvPalm.y - _camPos.y) * _camDir.y + (_gvPalm.z - _camPos.z) * _camDir.z;
    if (fwdDist < 0.62) {
      _gvPalm.addScaledVector(_camDir, 0.62 - fwdDist);
    }
  } else {
    _gvPalm.copy(_camPos)
      .addScaledVector(_camDir, 0.68)
      .addScaledVector(_gvRight, 0.22)
      .addScaledVector(_gvUp, -0.12);
  }
  return _gvPalm;
}

function _computeGravelOrbitPos(slotIdx, totalCount, phase, palmPos, out) {
  const n = Math.max(1, totalCount);
  const prof = _gravelOrbitProfile();
  const isSlug = _gravelModId() === 'slug';
  const ang = phase + (slotIdx / n) * Math.PI * 2;
  const rBase = n <= 1 ? (prof.orbitR * 0.62) : prof.orbitR;
  const r = (isSlug ? rBase * 0.80 : rBase) + (prof.wobbleAmp ? Math.sin(phase * 2.1 + slotIdx * 2.3) * prof.wobbleAmp : 0);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const bob = Math.sin(phase * 1.45 + slotIdx * 1.7) * prof.bobAmp;
  out.copy(palmPos)
    .addScaledVector(_gvRight, ca * r)
    .addScaledVector(_gvUp, sa * r * 0.58 + bob)
    .addScaledVector(_camDir, sa * r * 0.72);
  return out;
}

function _gravelOrbitVisible() {
  if (typeof player !== 'undefined' && player && player.dead) return false;
  if (typeof playerControlActive === 'function' && !playerControlActive()) return false;
  if (typeof invIsGravelEquipped !== 'function' || !invIsGravelEquipped()) return false;
  if (typeof tk !== 'undefined' && (tk.held || tk.heavyGrab)) return false;
  return !gravelState.reloading && gravelState.charges > 0;
}

function _hideGravelSwirlPool() {
  if (!gravelState.mesh) return;
  _gvQuat.identity();
  for (let i = 0; i < gravelState.swirl.length; i++) {
    _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat, _gvZeroScale);
    gravelState.mesh.setMatrixAt(gravelState.swirl[i].idx, _gvMat);
  }
  gravelState.dirtyMesh = true;
}

function _gravelSurfaceKind(x, z) {
  if (typeof isRoad === 'function' && isRoad(x, z)) return 'concrete';
  const maxSouthZ = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG && Number.isFinite(SOUTH_RIVER_CFG.southApproachZ1))
    ? SOUTH_RIVER_CFG.southApproachZ1 : 808;
  if (typeof southRiverSurfaceY === 'function' && z >= 210 && z <= maxSouthZ) {
    const sy = southRiverSurfaceY(x, z);
    if (sy !== null && sy !== undefined) return 'concrete';
  }
  return 'ground';
}

function startGravelReload() {
  syncGravelCapacity(false);
  if (gravelState.reloading || gravelState.charges >= gravelState.maxCharges) return false;
  gravelState.reloading = true;
  gravelState.reloadT = 0;
  gravelState.reloadDur = typeof tkGravelReloadTime === 'function' ? tkGravelReloadTime() : 1.10;
  gravelState.autoReloadT = 0;
  const px = (typeof player !== 'undefined' && player && player.pos) ? player.pos.x : 0;
  const pz = (typeof player !== 'undefined' && player && player.pos) ? player.pos.z : 0;
  gravelState.surfaceKind = _gravelSurfaceKind(px, pz);

  const isGround = gravelState.surfaceKind === 'ground';
  const count = Math.min(gravelState.swirl.length, isGround ? 22 : 12);
  const gyBase = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(px, pz) : heightAt(px, pz);
  for (let i = 0; i < gravelState.swirl.length; i++) {
    const sw = gravelState.swirl[i];
    if (i < count) {
      sw.alive = true;
      sw.angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      sw.radius = isGround ? (0.45 + Math.random() * 0.95) : (0.30 + Math.random() * 0.55);
      sw.delay = (i / count) * 0.24;
      sw.spinSpd = (isGround ? 7.5 : 6.0) + Math.random() * 5.0;
      sw.scale = isGround ? (0.62 + Math.random() * 0.52) : (0.42 + Math.random() * 0.34);
      const sx = px + Math.cos(sw.angle) * sw.radius;
      const sz = pz + Math.sin(sw.angle) * sw.radius;
      const sy = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(sx, sz) : gyBase) + 0.04;
      sw.startPos.set(sx, sy, sz);
    } else {
      sw.alive = false;
    }
  }
  gravelState.dirtyMesh = true;
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('gravel_reload', 1.0);
  if (typeof audioGrab === 'function') audioGrab();
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return true;
}

function _gravelCheckStaticHit(p0, p1) {
  const minX = Math.min(p0.x, p1.x) - 0.15;
  const maxX = Math.max(p0.x, p1.x) + 0.15;
  const minZ = Math.min(p0.z, p1.z) - 0.15;
  const maxZ = Math.max(p0.z, p1.z) + 0.15;
  let hit = false;
  if (typeof forEachCollisionBox === 'function') {
    const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
    forEachCollisionBox(minX, maxX, minZ, maxZ, (b) => {
      let t0 = 0, t1 = 1;
      if (Math.abs(dx) < 1e-7) { if (p0.x < b.minX || p0.x > b.maxX) return true; }
      else {
        let ta = (b.minX - p0.x) / dx, tb = (b.maxX - p0.x) / dx;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
        if (t0 > t1) return true;
      }
      if (Math.abs(dy) < 1e-7) { if (p0.y < b.y0 || p0.y > b.y1) return true; }
      else {
        let ta = (b.y0 - p0.y) / dy, tb = (b.y1 - p0.y) / dy;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
        if (t0 > t1) return true;
      }
      if (Math.abs(dz) < 1e-7) { if (p0.z < b.minZ || p0.z > b.maxZ) return true; }
      else {
        let ta = (b.minZ - p0.z) / dz, tb = (b.maxZ - p0.z) / dz;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
        if (t0 > t1) return true;
      }
      if (t0 >= 0 && t0 <= 1) {
        hit = t0;
        return false;
      }
      return true;
    });
  }
  return hit;
}

function _allocGravelChipSlot() {
  let slot = null;
  let oldestAge = -1;
  for (let i = 0; i < gravelState.active.length; i++) {
    const s = gravelState.active[i];
    if (!s.alive) return s;
    if (s.age > oldestAge) { oldestAge = s.age; slot = s; }
  }
  return slot;
}

// Deterministic tight scatter offsets (center + 4 fan chips)
const _SCATTER_FAN = [
  [0, 0],
  [-0.95, 0.22],
  [0.95, 0.22],
  [-0.52, -0.78],
  [0.52, -0.78],
];

function fireGravelShot() {
  if (typeof player !== 'undefined' && player && player.dead) return null;
  syncGravelCapacity(false);
  if (gravelState.fireCd > 0) return null;
  if (gravelState.reloading) return null;
  if (gravelState.charges <= 0) {
    startGravelReload();
    return null;
  }
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel : {
    fireCooldown: 0.22, autoReloadDelay: 0.16, energyCost: 1.6, noiseMass: 0.25,
  };
  const modId = _gravelModId();
  const mCfg = _gravelModCfg();
  const cost = mCfg.energyCost !== undefined ? mCfg.energyCost : (cfg.energyCost || 1.6);
  if (tk.energy < cost) {
    if (typeof audioDenied === 'function') audioDenied();
    return null;
  }

  _updateGravelPalmPos();
  const hMaxR = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing.maxRange : 46.0;
  const locked = findTkHomingTarget(_camPos, _camDir, hMaxR);

  // Peel the fired shot straight out of the active hand-orbiting chip closest to center aim
  const orbitN = Math.max(1, gravelState.charges);
  let bestSlotIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < orbitN; i++) {
    _computeGravelOrbitPos(i, orbitN, gravelState.orbitPhase, _gvPalm, _gvPos);
    const dx = _gvPos.x - _camPos.x, dy = _gvPos.y - _camPos.y, dz = _gvPos.z - _camPos.z;
    const score = dx * _gvRight.x + dy * _gvRight.y + dz * _gvRight.z;
    const distOff = Math.abs(score);
    if (distOff < bestScore) { bestScore = distOff; bestSlotIdx = i; }
  }
  _computeGravelOrbitPos(bestSlotIdx, orbitN, gravelState.orbitPhase, _gvPalm, gravelState.lastOrbitPos);
  gravelState.orbitPhase += 0.38;

  const aimDist = locked && locked.body && locked.body.position
    ? Math.max(6, Math.min(44, _camPos.distanceTo(locked.body.position)))
    : 18;
  _gvNext.copy(_camPos).addScaledVector(_camDir, aimDist);
  _gvDelta.subVectors(_gvNext, gravelState.lastOrbitPos);
  if (_gvDelta.lengthSq() > 1e-4) _gvDelta.normalize();
  else _gvDelta.copy(_camDir);

  const baseSpd = (typeof tkGravelSpeed === 'function' ? tkGravelSpeed() : 24.0) * (mCfg.speedMult || 1);
  const baseDmg = (typeof tkGravelDamage === 'function' ? tkGravelDamage() : 7.0) * (mCfg.dmgMult || 1);
  const baseImp = (typeof tkGravelImpulse === 'function' ? tkGravelImpulse() : 12.0) * (mCfg.impulseMult || 1);
  const pellets = Math.max(1, mCfg.pellets || 1);
  const spreadRad = ((mCfg.spreadDeg || 0) * Math.PI) / 180;
  const isSlug = modId === 'slug';
  const loft = locked ? 0.0 : (isSlug ? 0.010 : 0.025);

  let leadSlot = null;
  const now = nowSec();
  for (let p = 0; p < pellets; p++) {
    const slot = _allocGravelChipSlot();
    if (!slot) break;
    if (p === 0) leadSlot = slot;

    slot.pos.copy(gravelState.lastOrbitPos);
    if (p > 0) {
      const fan = _SCATTER_FAN[p % _SCATTER_FAN.length];
      slot.pos.addScaledVector(_gvRight, fan[0] * 0.032).addScaledVector(_gvUp, fan[1] * 0.024);
    }

    _gvDirTmp.set(_gvDelta.x, _gvDelta.y + loft, _gvDelta.z);
    if (p > 0 && spreadRad > 0) {
      const fan = _SCATTER_FAN[p % _SCATTER_FAN.length];
      const jitterR = (Math.random() - 0.5) * 0.18;
      const jitterU = (Math.random() - 0.5) * 0.18;
      _gvDirTmp
        .addScaledVector(_gvRight, (fan[0] + jitterR) * spreadRad)
        .addScaledVector(_gvUp, (fan[1] + jitterU) * spreadRad);
    }
    _gvDirTmp.normalize();

    const pSpd = baseSpd * (p === 0 ? 1.0 : (0.94 + Math.random() * 0.10));
    slot.vel.copy(_gvDirTmp).multiplyScalar(pSpd);
    slot.rot.set(gravelState.orbitPhase * 1.4, gravelState.orbitPhase * 2.1, gravelState.orbitPhase * 0.9);
    slot.spin.set(
      (Math.random() - 0.5) * (isSlug ? 8 : 30),
      (Math.random() - 0.5) * (isSlug ? 8 : 30),
      (Math.random() - 0.5) * (isSlug ? 24 : 30)
    );
    if (isSlug) {
      slot.scale.set(0.84, 0.84, 2.35);
    } else {
      const sc = p === 0 ? 0.96 : (0.72 + Math.random() * 0.22);
      slot.scale.set(sc * 1.05, sc * 0.66, sc * 0.84);
    }
    slot.age = 0;
    slot.maxLife = mCfg.maxLife || cfg.maxLife || 2.8;
    slot.initSpd = pSpd;
    slot.dmg = baseDmg;
    slot.impulse = baseImp;
    slot.maxDeltaV = mCfg.maxDeltaV || (isSlug ? 22.0 : 14.0);
    slot.enemyKbMax = mCfg.enemyKbMax || (isSlug ? 7.8 : 4.8);
    slot.gravityMult = mCfg.gravityMult || 1.0;
    slot.homingMult = mCfg.homingMult || 1.0;
    slot.staggerMult = mCfg.staggerMult || 1.0;
    slot.noiseMult = mCfg.noiseMult || 1.0;
    slot.emitNoise = (p === 0);
    slot.isSlug = isSlug;
    slot.target = locked;
    slot.losT = 0;
    slot.alive = true;
    slot._impulseApplied = false;
    slot.stealthBody.position = slot.pos;
    slot.stealthBody.__tkThrowT = now;
  }

  if (!leadSlot) return null;

  gravelState.charges = Math.max(0, gravelState.charges - 1);
  gravelState.fireCd = cfg.fireCooldown || 0.22;
  gravelState.lastShotT = now;
  gravelState.dirtyMesh = true;
  tk.energy = Math.max(0, tk.energy - cost);
  tk.lastUseT = now;

  if (typeof stealthTrackTkObject === 'function') {
    stealthTrackTkObject(leadSlot.stealthBody, 'throw', leadSlot.pos, (cfg.noiseMass || 0.25) * (mCfg.noiseMult || 1));
  }
  if (typeof wantedWitnessTelekinesis === 'function') {
    wantedWitnessTelekinesis('throw', leadSlot.pos, leadSlot.stealthBody);
  }
  if (isSlug && typeof fxSparks === 'function') {
    fxSparks(leadSlot.pos.x, leadSlot.pos.y, leadSlot.pos.z, 3);
  }
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('gravel_flick', isSlug ? 1.0 : 0.88);
  if (typeof audioThrow === 'function') audioThrow(Math.min(20, baseSpd * (isSlug ? 0.62 : 0.48)));

  if (gravelState.charges <= 0) {
    gravelState.autoReloadT = cfg.autoReloadDelay || 0.16;
  }
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return leadSlot;
}

// Reusable Cannon.js impulse vectors & safety caps for zero-GC Gravel Pouch physics hits
const _gvCannonImp = (typeof CANNON !== 'undefined') ? new CANNON.Vec3() : null;
const _gvCannonPt = (typeof CANNON !== 'undefined') ? new CANNON.Vec3() : null;
const _GRAVEL_MAX_IMPULSE = 120.0;
const _GRAVEL_MAX_LIN_VEL = 24.0;
const _GRAVEL_MAX_ANG_VEL = 14.0;
const _gravelHitBodiesThisTick = new Set();
const _pendingGravelActions = [];

function _clampBodyVelocities(body, maxLin, maxAng) {
  const v = body.velocity;
  if (v) {
    if (!Number.isFinite(v.x + v.y + v.z)) {
      v.set(0, 0, 0);
    } else {
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > maxLin && sp > 1e-6) {
        const s = maxLin / sp;
        v.set(v.x * s, v.y * s, v.z * s);
      }
    }
  }
  const av = body.angularVelocity;
  if (av) {
    if (!Number.isFinite(av.x + av.y + av.z)) {
      av.set(0, 0, 0);
    } else {
      const ap = Math.hypot(av.x, av.y, av.z);
      if (ap > maxAng && ap > 1e-6) {
        const s = maxAng / ap;
        av.set(av.x * s, av.y * s, av.z * s);
      }
    }
  }
}

function _executeGravelBodyImpulse(body, params) {
  if (!body || body.type !== CANNON.Body.DYNAMIC) return false;
  const mass = body.mass;
  const invMass = body.invMass;
  if (!Number.isFinite(mass) || mass <= 0 || !Number.isFinite(invMass) || invMass <= 0) return false;
  const bp = body.position;
  if (!bp || !Number.isFinite(bp.x + bp.y + bp.z)) return false;
  const { dx, dy, dz, hx, hy, hz, magRaw, maxDv, isSlug } = params;
  if (!Number.isFinite(dx + dy + dz + magRaw + maxDv)) return false;

  // Ensure world inertia tensor is initialized and finite before applyImpulse
  const ii = body.invInertiaWorld && body.invInertiaWorld.elements;
  if (!ii || !Number.isFinite(ii[0] + ii[4] + ii[8]) || (ii[0] === 0 && ii[4] === 0 && ii[8] === 0)) {
    if (typeof body.updateMassProperties === 'function') body.updateMassProperties();
    if (typeof body.updateInertiaWorld === 'function') body.updateInertiaWorld(true);
  }

  // Cap delta-v and absolute impulse magnitude so tiny cans/newspapers pop crisply without exploding
  const safeMaxDv = Math.min(20.0, Math.max(1.0, maxDv));
  const mag = Math.min(magRaw, mass * safeMaxDv, _GRAVEL_MAX_IMPULSE);
  if (!Number.isFinite(mag) || mag <= 0.01) return false;

  // Subtle upward lift bias helps flat-resting crates/cans hop, rattle, and tip cleanly
  let iy = Math.max(dy, isSlug ? 0.16 : 0.12);
  const il = Math.hypot(dx, iy, dz);
  if (!Number.isFinite(il) || il < 1e-6) return false;
  const ix = (dx / il) * mag;
  iy = (iy / il) * mag;
  const iz = (dz / il) * mag;
  if (!Number.isFinite(ix + iy + iz)) return false;

  // Clamp hit-point lever arm to body scale so oversized raycast aim spheres (e.g. 0.24m on a 0.05m can)
  // never inject extreme torque / thousands of rad/s of angular velocity
  const sh0 = body.shapes && body.shapes[0];
  const bRad = Math.max(0.04, Math.min(2.0, (sh0 && Number.isFinite(sh0.boundingSphereRadius) && sh0.boundingSphereRadius > 0) ? sh0.boundingSphereRadius : 0.35));
  const maxLever = Math.min(0.22, bRad * 0.55);
  let rx = Number.isFinite(hx) ? (hx - bp.x) : 0;
  let ry = Number.isFinite(hy) ? (hy - bp.y) : 0;
  let rz = Number.isFinite(hz) ? (hz - bp.z) : 0;
  const rLen = Math.hypot(rx, ry, rz);
  if (!Number.isFinite(rLen)) {
    rx = 0; ry = 0; rz = 0;
  } else if (rLen > maxLever && rLen > 1e-6) {
    const rs = maxLever / rLen;
    rx *= rs; ry *= rs; rz *= rs;
  }

  body.wakeUp();
  body.__tkThrowT = nowSec();
  if (typeof body.applyImpulse === 'function' && _gvCannonImp && _gvCannonPt) {
    _gvCannonImp.set(ix, iy, iz);
    _gvCannonPt.set(bp.x + rx, bp.y + ry, bp.z + rz);
    body.applyImpulse(_gvCannonImp, _gvCannonPt);
  } else if (body.velocity) {
    body.velocity.x += ix * invMass;
    body.velocity.y += iy * invMass;
    body.velocity.z += iz * invMass;
  }
  _clampBodyVelocities(body, _GRAVEL_MAX_LIN_VEL, _GRAVEL_MAX_ANG_VEL);
  body.aabbNeedsUpdate = true;
  return true;
}

function flushPendingGravelImpulses() {
  if (!_pendingGravelActions.length) return;
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD._inStep) return;
  const batch = _pendingGravelActions.splice(0, _pendingGravelActions.length);
  for (let i = 0; i < batch.length; i++) {
    const act = batch[i];
    if (!act) continue;
    try {
      if (act.kind === 'impulse') {
        _executeGravelBodyImpulse(act.body, act.params);
      } else if (act.kind === 'fn' && typeof act.fn === 'function') {
        act.fn();
      }
    } catch (_) {}
  }
}

function _runOrDeferGravelAction(fn) {
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD._inStep) {
    if (_pendingGravelActions.length < 64) _pendingGravelActions.push({ kind: 'fn', fn });
    return false;
  }
  fn();
  return true;
}

function _applyGravelBodyImpulse(body, slot, dx, dy, dz, hx, hy, hz, mult) {
  if (!body || !slot || slot._impulseApplied) return false;
  if (body.type !== CANNON.Body.DYNAMIC || !Number.isFinite(body.mass) || !(body.mass > 0)) return false;
  if (!Number.isFinite(body.invMass) || !(body.invMass > 0)) return false;
  if (_gravelHitBodiesThisTick.has(body)) return false;
  if (!slot.vel || !Number.isFinite(slot.vel.x + slot.vel.y + slot.vel.z)) return false;
  if (!Number.isFinite(dx + dy + dz)) return false;

  const spd = slot.vel.length();
  const speedRatio = Math.max(0.45, Math.min(1.25, spd / Math.max(1, slot.initSpd || 24)));
  const magRaw = (slot.impulse || (slot.isSlug ? 28.2 : 8.64)) * (mult !== undefined ? mult : 1.0) * speedRatio;
  if (!Number.isFinite(magRaw) || magRaw <= 0.01) return false;

  const params = {
    dx, dy, dz, hx, hy, hz,
    magRaw,
    maxDv: slot.maxDeltaV || (slot.isSlug ? 22.0 : 14.0),
    isSlug: !!slot.isSlug,
  };
  slot._impulseApplied = true;
  _gravelHitBodiesThisTick.add(body);

  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD._inStep) {
    if (_pendingGravelActions.length < 64) {
      _pendingGravelActions.push({ kind: 'impulse', body, params });
    }
    return true;
  }
  return _executeGravelBodyImpulse(body, params);
}

function _gravelImpactEffect(slot, hx, hy, hz, hitKind) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel : { noiseMass: 0.25 };
  const impactSpd = Math.max(8, slot.vel.length() * 0.52);
  slot.pos.set(hx, hy, hz);
  slot.alive = false;
  gravelState.lastHitKind = hitKind;
  if (typeof fxSparks === 'function') fxSparks(hx, hy, hz, hitKind === 'glass' || hitKind === 'lamp' ? 8 : (slot.isSlug ? 6 : 3));
  if (typeof fxDebris === 'function') fxDebris(hx, hy, hz, slot.isSlug ? 4 : 2);
  if (slot.emitNoise && typeof stealthEmitNoise === 'function') {
    stealthEmitNoise(hx, hy, hz, impactSpd * (slot.noiseMult || 1), (cfg.noiseMass || 0.25) * (slot.noiseMult || 1), { body: slot.stealthBody });
  }
  if (slot.emitNoise && typeof audioImpact === 'function') audioImpact(Math.min(10, impactSpd * 0.4));
  if (typeof notifyHeavyImpactAt === 'function') {
    notifyHeavyImpactAt({ x: hx, y: hy, z: hz }, slot.isSlug ? 32 : 20, slot.isSlug ? 3.0 : 0.8, impactSpd, {
      radius: slot.isSlug ? 2.2 : 1.5,
      damage: slot.isSlug ? 36 : 24,
    });
  }
}

function updateGravelPouch(dt, time) {
  if (!Number.isFinite(dt) || dt <= 0) dt = 1 / 60;
  else if (dt > 0.05) dt = 0.05;
  _ensureGravelMesh();
  flushPendingGravelImpulses();
  _gravelHitBodiesThisTick.clear();
  syncGravelCapacity(false);
  if (gravelState.fireCd > 0) gravelState.fireCd = Math.max(0, gravelState.fireCd - dt);
  if (gravelState.autoReloadT > 0 && !gravelState.reloading) {
    gravelState.autoReloadT -= dt;
    if (gravelState.autoReloadT <= 0) {
      gravelState.autoReloadT = 0;
      startGravelReload();
    }
  }

  const gCfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.gravel) ? TK_FEEL.gravel : {
    gravity: 15.5, maxLife: 2.8, hitRadius: 0.62, noiseMass: 0.25,
  };
  const hCfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL.homing) ? TK_FEEL.homing : {
    maxDuration: 1.45, breakAngleDeg: 48.0, minSpeedFrac: 0.48, minSpeedAbs: 5.5,
    gravelTurnRate: 2.6, maxTrackRange: 58.0,
  };
  const breakCos = Math.cos((hCfg.breakAngleDeg || 48.0) * Math.PI / 180);
  const maxTrackSq = (hCfg.maxTrackRange || 58.0) * (hCfg.maxTrackRange || 58.0);
  const baseGrav = gCfg.gravity !== undefined ? gCfg.gravity : 15.5;

  let anyVisible = false;

  // Level-evolved orbit angular velocity (Lv 1-5 slow wobble -> Lv 6-15 faster spin -> Lv 16+ high-RPM ring)
  const prof = _gravelOrbitProfile();
  gravelState.orbitTier = prof.tier;
  gravelState.orbitPhase = (gravelState.orbitPhase + dt * prof.spinRate) % (Math.PI * 200);
  const controlOk = (typeof playerControlActive !== 'function') || playerControlActive();
  const isDead = (typeof player !== 'undefined' && player && player.dead);

  // 1) Update tactile gather-reload swirl chips OR active hand orbit ring
  if (gravelState.reloading) {
    gravelState.reloadT += dt;
    gravelState.hudSyncT += dt;
    if (gravelState.hudSyncT >= 0.05) {
      gravelState.hudSyncT = 0;
      if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
    }
    const uAll = Math.min(1, gravelState.reloadT / Math.max(0.01, gravelState.reloadDur));
    if (!controlOk || isDead) {
      _hideGravelSwirlPool();
      gravelState.orbitCount = 0;
    } else {
      _updateGravelPalmPos();
      const equipNow = (typeof invIsGravelEquipped === 'function') && invIsGravelEquipped();
      for (let i = 0; i < gravelState.swirl.length; i++) {
        const sw = gravelState.swirl[i];
        if (!sw.alive) {
          if (gravelState.mesh) {
            _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
            gravelState.mesh.setMatrixAt(sw.idx, _gvMat);
          }
          continue;
        }
        const isOrbitAnchor = equipNow && i < gravelState.maxCharges;
        const localU = Math.max(0, Math.min(1, (uAll - sw.delay) / Math.max(0.15, 1 - sw.delay)));
        if (localU <= 0.001 || (!isOrbitAnchor && localU >= 0.98)) {
          if (gravelState.mesh) {
            _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
            gravelState.mesh.setMatrixAt(sw.idx, _gvMat);
          }
          continue;
        }
        anyVisible = true;
        const ease = localU * localU * (3 - 2 * localU);
        const orbitR = sw.radius * Math.pow(1 - ease, 1.35);
        const ang = sw.angle + ease * 5.2;
        if (isOrbitAnchor) {
          _computeGravelOrbitPos(i, gravelState.maxCharges, gravelState.orbitPhase, _gvPalm, _gvNext);
        } else {
          _gvNext.copy(_gvPalm);
        }
        const bx = sw.startPos.x + (_gvNext.x - sw.startPos.x) * ease;
        const by = sw.startPos.y + (_gvNext.y - sw.startPos.y) * Math.pow(ease, 0.85) + Math.sin(ease * Math.PI) * 0.16;
        const bz = sw.startPos.z + (_gvNext.z - sw.startPos.z) * ease;
        _gvPos.set(bx + Math.cos(ang) * orbitR * 0.45, by, bz + Math.sin(ang) * orbitR * 0.45);
        _gvEuler.set(ang * 1.4, ang * 2.1, ang * 0.9);
        _gvQuat.setFromEuler(_gvEuler);
        const sFade = isOrbitAnchor
          ? (sw.scale * (0.45 + 0.55 * Math.sin(Math.min(1, localU * 1.25) * Math.PI * 0.5)) * (1 - ease) + 0.62 * ease)
          : (sw.scale * Math.sin(localU * Math.PI));
        _gvScale.set(sFade * 1.15, sFade * 0.72, sFade * 0.9);
        if (gravelState.mesh) {
          _gvMat.compose(_gvPos, _gvQuat, _gvScale);
          gravelState.mesh.setMatrixAt(sw.idx, _gvMat);
        }
      }
      gravelState.dirtyMesh = true;
    }

    if (gravelState.reloadT >= gravelState.reloadDur) {
      gravelState.reloading = false;
      gravelState.reloadT = 0;
      gravelState.charges = gravelState.maxCharges;
      for (let i = 0; i < gravelState.swirl.length; i++) gravelState.swirl[i].alive = false;
      if (_gravelOrbitVisible()) {
        gravelState.orbitBlend = 1.0;
      } else {
        gravelState.orbitBlend = 0;
        gravelState.orbitCount = 0;
        _hideGravelSwirlPool();
      }
      if (typeof audioUi === 'function') audioUi();
      if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
    }
  } else if (_gravelOrbitVisible()) {
    gravelState.orbitBlend = Math.min(1, gravelState.orbitBlend + dt * 7.5);
    _updateGravelPalmPos();
    const nOrbit = Math.min(gravelState.charges, gravelState.swirl.length);
    gravelState.orbitCount = nOrbit;
    const isSlug = _gravelModId() === 'slug';
    const baseS = (isSlug ? 0.56 : 0.62) * gravelState.orbitBlend;
    for (let i = 0; i < gravelState.swirl.length; i++) {
      const sw = gravelState.swirl[i];
      if (i < nOrbit) {
        anyVisible = true;
        _computeGravelOrbitPos(i, nOrbit, gravelState.orbitPhase, _gvPalm, _gvPos);
        // Subtle visual-only TK vibration while pebbles are readied around palm
        const vibT = (time || 0) * 14.5 + i * 2.17;
        _gvPos.x += Math.sin(vibT) * 0.010;
        _gvPos.y += Math.cos(vibT * 1.19 + 0.7) * 0.012;
        _gvPos.z += Math.sin(vibT * 0.87 + 1.4) * 0.010;
        const spinA = gravelState.orbitPhase * 1.45 + i * 1.57;
        _gvEuler.set(
          spinA * 0.9 + Math.sin(vibT * 0.95) * 0.055,
          spinA * 1.35,
          spinA * 0.65 + Math.cos(vibT * 1.12) * 0.055
        );
        _gvQuat.setFromEuler(_gvEuler);
        const jitter = 0.94 + (i % 3) * 0.08;
        _gvScale.set(baseS * 1.15 * jitter, baseS * 0.72 * jitter, baseS * 0.90 * jitter);
        if (gravelState.mesh) {
          _gvMat.compose(_gvPos, _gvQuat, _gvScale);
          gravelState.mesh.setMatrixAt(sw.idx, _gvMat);
        }
      } else if (gravelState.mesh) {
        _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
        gravelState.mesh.setMatrixAt(sw.idx, _gvMat);
      }
    }
    // Subtle palm dust motes once TK mastery reaches Lv 6+
    if (prof.dustInterval > 0 && typeof fxTkMotes === 'function') {
      gravelState.dustT -= dt;
      if (gravelState.dustT <= 0) {
        gravelState.dustT = prof.dustInterval;
        fxTkMotes(_gvPalm.x, _gvPalm.y, _gvPalm.z, 1);
      }
    }
    gravelState.dirtyMesh = true;
  } else if (gravelState.orbitBlend > 0 || gravelState.orbitCount > 0) {
    gravelState.orbitBlend = 0;
    gravelState.orbitCount = 0;
    _hideGravelSwirlPool();
  }

  // 2) Update flying gravel chips with soft projectile-only homing & swept collision
  for (let i = 0; i < gravelState.active.length; i++) {
    const s = gravelState.active[i];
    if (!s.alive) continue;
    s.age += dt;
    if (s.age > (s.maxLife || 2.8)) {
      s.alive = false;
      if (gravelState.mesh) {
        _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
        gravelState.mesh.setMatrixAt(s.idx, _gvMat);
      }
      gravelState.dirtyMesh = true;
      continue;
    }

    const grav = baseGrav * (s.gravityMult || 1.0);

    // Soft projectile-only homing toward locked enemy center mass
    if (s.target) {
      const spd = s.vel.length();
      if (s.age > hCfg.maxDuration ||
          spd < Math.max(hCfg.minSpeedAbs, s.initSpd * hCfg.minSpeedFrac) ||
          !_homingTargetAlive(s.target)) {
        s.target = null;
      } else {
        _hmPos.copy(s.pos);
        _homingTargetCenter(s.target, _hmTgt);
        if (_hmPos.distanceToSquared(_hmTgt) > maxTrackSq) {
          s.target = null;
        } else {
          s.losT -= dt;
          if (s.losT <= 0) {
            s.losT = 0.05;
            if (typeof losClear === 'function' && !losClear(_hmPos, _hmTgt)) {
              s.target = null;
            }
          }
          if (s.target) {
            const tgtVel = (s.target.body && s.target.body.velocity) ? s.target.body.velocity : null;
            const turnRate = (hCfg.gravelTurnRate || 2.6) * (s.homingMult || 1.0);
            if (!_steerVelocityToward(s.vel, _hmTgt, tgtVel, spd, dt, turnRate, breakCos, grav * 0.65)) {
              s.target = null;
            }
          }
        }
      }
    }

    if (!Number.isFinite(s.pos.x + s.pos.y + s.pos.z + s.vel.x + s.vel.y + s.vel.z)) {
      s.alive = false;
      if (gravelState.mesh) {
        _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
        gravelState.mesh.setMatrixAt(s.idx, _gvMat);
      }
      gravelState.dirtyMesh = true;
      continue;
    }

    s.vel.y -= grav * dt;
    _gvNext.copy(s.pos).addScaledVector(s.vel, dt);
    _gvDelta.subVectors(_gvNext, s.pos);
    let segLen = _gvDelta.length();
    if (!Number.isFinite(segLen) || !Number.isFinite(_gvNext.x + _gvNext.y + _gvNext.z)) {
      s.alive = false;
      if (gravelState.mesh) {
        _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
        gravelState.mesh.setMatrixAt(s.idx, _gvMat);
      }
      gravelState.dirtyMesh = true;
      continue;
    }
    if (segLen > 12.0) {
      const cs = 12.0 / segLen;
      _gvDelta.multiplyScalar(cs);
      _gvNext.copy(s.pos).add(_gvDelta);
      segLen = 12.0;
    }
    const invLen = segLen > 1e-5 ? 1 / segLen : 0;
    const dx = _gvDelta.x * invLen, dy = _gvDelta.y * invLen, dz = _gvDelta.z * invLen;

    let hitDone = false;

    // A) Living enemies
    if (typeof enemies !== 'undefined' && Array.isArray(enemies) && segLen > 1e-4) {
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        if (!e || e.dead || !e.body || !e.body.position) continue;
        const bp = e.body.position;
        const ex = bp.x - s.pos.x, ey = bp.y - s.pos.y, ez = bp.z - s.pos.z;
        const proj = Math.max(0, Math.min(segLen, ex * dx + ey * dy + ez * dz));
        const cx = s.pos.x + dx * proj, cy = s.pos.y + dy * proj, cz = s.pos.z + dz * proj;
        const rdx = bp.x - cx, rdy = (bp.y - cy) * 0.56, rdz = bp.z - cz;
        const hitR = (e.radius || 0.55) + 0.24;
        if (rdx * rdx + rdy * rdy + rdz * rdz <= hitR * hitR) {
          if (typeof damageEnemy === 'function') {
            damageEnemy(e, s.dmg, { x: cx, y: cy, z: cz }, { x: dx, y: dy, z: dz });
          }
          // Modest, readable knockback + hit-flinch (light bump on Scattershot, sharper shove/stagger on Slug)
          const eMass = (e.stats && e.stats.mass) || 70;
          const massRes = Math.min(1.0, 70 / Math.max(70, eMass));
          const kbRaw = s.isSlug
            ? (4.6 + Math.min(2.2, s.dmg * 0.055)) * massRes
            : (1.55 + Math.min(1.25, s.dmg * 0.09)) * massRes;
          const kbMax = (s.enemyKbMax || (s.isSlug ? 7.8 : 4.8)) * Math.max(0.35, massRes);
          const nkx = (e.kbx || 0) + dx * kbRaw;
          const nkz = (e.kbz || 0) + dz * kbRaw;
          const nkMag = Math.hypot(nkx, nkz);
          if (nkMag > kbMax && nkMag > 1e-4) {
            e.kbx = (nkx / nkMag) * kbMax;
            e.kbz = (nkz / nkMag) * kbMax;
          } else {
            e.kbx = nkx;
            e.kbz = nkz;
          }
          if (s.isSlug && !e.boss) {
            e.kbT = Math.max(e.kbT || 0, 0.28);
            e.vy = Math.max(e.vy || 0, 1.55 * massRes);
          } else if (!e.boss) {
            e.kbT = Math.max(e.kbT || 0, 0.12);
          }
          if (!e.dead && e.gltf && typeof charGLBFlinch === 'function') {
            charGLBFlinch(e.gltf, s.isSlug ? 0.78 : 0.32);
            if (typeof charGLBTriggerOverlay === 'function' && !e.tumbleActive && e.hp > 0) {
              charGLBTriggerOverlay(e.gltf, 'hit', s.isSlug ? 0.45 : 0.24);
            }
          }
          if (typeof uiHitMarker === 'function') uiHitMarker();
          if (typeof _checkStealthTkBonus === 'function') _checkStealthTkBonus({ x: cx, y: cy, z: cz });
          if (typeof awardTkXp === 'function') awardTkXp(Math.max(1.2, s.dmg * 0.14));
          _gravelImpactEffect(s, cx, cy, cz, 'enemy');
          hitDone = true;
          break;
        }
      }
    }

    // B) Drones (apply directional Cannon.js impulse so struck drones visibly recoil)
    if (!hitDone && typeof drones !== 'undefined' && Array.isArray(drones) && segLen > 1e-4) {
      for (let di = 0; di < drones.length; di++) {
        const d = drones[di];
        if (!d || !d.body || (typeof droneAlive === 'function' && !droneAlive(d))) continue;
        const bp = d.body.position;
        const ex = bp.x - s.pos.x, ey = bp.y - s.pos.y, ez = bp.z - s.pos.z;
        const proj = Math.max(0, Math.min(segLen, ex * dx + ey * dy + ez * dz));
        const cx = s.pos.x + dx * proj, cy = s.pos.y + dy * proj, cz = s.pos.z + dz * proj;
        const r2 = (bp.x - cx) ** 2 + (bp.y - cy) ** 2 + (bp.z - cz) ** 2;
        if (r2 <= 0.95 * 0.95) {
          if (typeof damageDrone === 'function') damageDrone(d, s.dmg, { x: cx, y: cy, z: cz });
          _applyGravelBodyImpulse(d.body, s, dx, dy, dz, cx, cy, cz, 0.85);
          if (typeof uiHitMarker === 'function') uiHitMarker();
          _gravelImpactEffect(s, cx, cy, cz, 'drone');
          hitDone = true;
          break;
        }
      }
    }

    // C) Sentries
    if (!hitDone && typeof sentries !== 'undefined' && Array.isArray(sentries) && segLen > 1e-4) {
      for (let si = 0; si < sentries.length; si++) {
        const sn = sentries[si];
        if (!sn || sn.dead || !sn.body) continue;
        const bp = sn.body.position;
        const ex = bp.x - s.pos.x, ey = bp.y - s.pos.y, ez = bp.z - s.pos.z;
        const proj = Math.max(0, Math.min(segLen, ex * dx + ey * dy + ez * dz));
        const cx = s.pos.x + dx * proj, cy = s.pos.y + dy * proj, cz = s.pos.z + dz * proj;
        const r2 = (bp.x - cx) ** 2 + (bp.y - cy) ** 2 + (bp.z - cz) ** 2;
        if (r2 <= 1.5 * 1.5) {
          sn.coolT = 0;
          _applyGravelBodyImpulse(sn.body, s, dx, dy, dz, cx, cy, cz, 0.75);
          if (typeof uiHitMarker === 'function') uiHitMarker();
          _gravelImpactEffect(s, cx, cy, cz, 'sentry');
          hitDone = true;
          break;
        }
      }
    }

    // D) Dynamic physics props (crates, barrels, buckets, boulders, activated topple pieces)
    if (!hitDone && typeof propBodies !== 'undefined' && Array.isArray(propBodies) && segLen > 1e-4) {
      for (let pi = 0; pi < propBodies.length; pi++) {
        const rec = propBodies[pi];
        if (!rec || rec.dead || !rec.body || !rec.body.position) continue;
        const bp = rec.body.position;
        if (!Number.isFinite(bp.x + bp.y + bp.z)) continue;
        const hitR = Math.max(0.28, (rec.radius || 0.45) + 0.14);
        const ex = bp.x - s.pos.x, ey = bp.y - s.pos.y, ez = bp.z - s.pos.z;
        const proj = Math.max(0, Math.min(segLen, ex * dx + ey * dy + ez * dz));
        const cx = s.pos.x + dx * proj, cy = s.pos.y + dy * proj, cz = s.pos.z + dz * proj;
        const rdx = bp.x - cx, rdy = bp.y - cy, rdz = bp.z - cz;
        if (rdx * rdx + rdy * rdy + rdz * rdz <= hitR * hitR) {
          _applyGravelBodyImpulse(rec.body, s, dx, dy, dz, cx, cy, cz, 1.0);
          if (rec._toppleCluster && !rec._toppleCluster.activated && typeof activateToppleCluster === 'function') {
            _runOrDeferGravelAction(() => activateToppleCluster(rec._toppleCluster));
          }
          if (typeof uiHitMarker === 'function') uiHitMarker();
          _gravelImpactEffect(s, cx, cy, cz, 'prop');
          hitDone = true;
          break;
        }
      }
    }

    // E) Lazy toppleable prop clusters (wake cluster lazily & apply impulse to struck piece)
    if (!hitDone && segLen > 1e-4 && typeof toppleClusterRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const tph = toppleClusterRaycast(s.pos, _hmDir, segLen + 0.15);
      if (tph && tph.rec) {
        const cl = tph.rec.cluster;
        const hp = tph.point || s.pos;
        const hx = Number.isFinite(hp.x) ? hp.x : s.pos.x;
        const hy = Number.isFinite(hp.y) ? hp.y : s.pos.y;
        const hz = Number.isFinite(hp.z) ? hp.z : s.pos.z;
        const activateAndHit = () => {
          if (cl && !cl.activated && typeof activateToppleCluster === 'function') {
            activateToppleCluster(cl);
          }
          const tBody = (tph.rec.propRec && tph.rec.propRec.body) || tph.rec.body;
          if (tBody) _applyGravelBodyImpulse(tBody, s, dx, dy, dz, hx, hy, hz, 1.0);
        };
        _runOrDeferGravelAction(activateAndHit);
        if (typeof uiHitMarker === 'function') uiHitMarker();
        _gravelImpactEffect(s, hx, hy, hz, 'prop');
        hitDone = true;
      }
    }

    // F) Lazy world-dressing micro-props (cans, newspapers, utility boxes, vents, drains)
    if (!hitDone && segLen > 1e-4 && typeof microPropRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const mph = microPropRaycast(s.pos, _hmDir, segLen + 0.15);
      if (mph && mph.rec && typeof activateMicroProp === 'function') {
        const hp = mph.point || s.pos;
        const hx = Number.isFinite(hp.x) ? hp.x : s.pos.x;
        const hy = Number.isFinite(hp.y) ? hp.y : s.pos.y;
        const hz = Number.isFinite(hp.z) ? hp.z : s.pos.z;
        const activateAndHit = () => {
          const dyn = activateMicroProp(mph.rec);
          if (dyn && dyn.body) _applyGravelBodyImpulse(dyn.body, s, dx, dy, dz, hx, hy, hz, 1.0);
        };
        _runOrDeferGravelAction(activateAndHit);
        if (typeof uiHitMarker === 'function') uiHitMarker();
        _gravelImpactEffect(s, hx, hy, hz, 'prop');
        hitDone = true;
      }
    }

    // G) Fragile glass / signs / trim (detached signs/trim receive directional Cannon.js impulse)
    if (!hitDone && segLen > 1e-4 && typeof fragileFixtureRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const ffh = fragileFixtureRaycast(s.pos, _hmDir, segLen + 0.15);
      if (ffh && ffh.rec && typeof activateFragileFixture === 'function') {
        const hp = ffh.point || s.pos;
        const hx = Number.isFinite(hp.x) ? hp.x : s.pos.x;
        const hy = Number.isFinite(hp.y) ? hp.y : s.pos.y;
        const hz = Number.isFinite(hp.z) ? hp.z : s.pos.z;
        const activateAndHit = () => {
          const res = activateFragileFixture(ffh.rec, {
            shatterOnly: ffh.rec.fragileKind === 'glass',
            hitPoint: { x: hx, y: hy, z: hz },
          });
          if (res && res.propRec && res.propRec.body) {
            _applyGravelBodyImpulse(res.propRec.body, s, dx, dy, dz, hx, hy, hz, 1.0);
          }
        };
        _runOrDeferGravelAction(activateAndHit);
        if (typeof uiHitMarker === 'function') uiHitMarker();
        _gravelImpactEffect(s, hx, hy, hz, 'glass');
        hitDone = true;
      }
    }

    // H) Structural assembly glazing shatter
    if (!hitDone && segLen > 1e-4 &&
        typeof STRUCTURAL_ASSEMBLIES !== 'undefined' &&
        STRUCTURAL_ASSEMBLIES.raycastComponents &&
        STRUCTURAL_ASSEMBLIES.shatterComponentGlazing) {
      _hmDir.set(dx, dy, dz);
      const sh = STRUCTURAL_ASSEMBLIES.raycastComponents(s.pos, _hmDir, segLen + 0.15);
      if (sh && sh.comp && sh.comp.glazing) {
        STRUCTURAL_ASSEMBLIES.shatterComponentGlazing(sh.comp, sh.point);
        if (typeof uiHitMarker === 'function') uiHitMarker();
        _gravelImpactEffect(s, sh.point.x, sh.point.y, sh.point.z, 'glass');
        hitDone = true;
      }
    }

    // I) Street lamps & floodlight bulbs (bulb shatter + directional impulse + stealth shadow)
    if (!hitDone && typeof tkLamps !== 'undefined' && Array.isArray(tkLamps) && segLen > 1e-4) {
      for (let li = 0; li < tkLamps.length; li++) {
        const l = tkLamps[li];
        if (!l || l.broken || !l.body || !l.light || !l.light.visible) continue;
        const lp = l.body.position;
        if (!lp || !Number.isFinite(lp.x + lp.y + lp.z)) continue;
        const headY = lp.y + 1.5;
        const ex = lp.x - s.pos.x, ey = headY - s.pos.y, ez = lp.z - s.pos.z;
        const proj = Math.max(0, Math.min(segLen, ex * dx + ey * dy + ez * dz));
        const cx = s.pos.x + dx * proj, cy = s.pos.y + dy * proj, cz = s.pos.z + dz * proj;
        const r2 = (lp.x - cx) ** 2 + (headY - cy) ** 2 + (lp.z - cz) ** 2;
        if (r2 <= 0.85 * 0.85) {
          if (typeof shatterLampBulb === 'function') {
            shatterLampBulb(l, { emitNoise: !s.emitNoise });
          } else {
            l.broken = true;
            l.light.visible = false;
            l.light.intensity = 0;
            if (l.emberMat) l.emberMat.emissiveIntensity = 0.0;
          }
          l.body.wakeUp();
          _applyGravelBodyImpulse(l.body, s, dx, dy, dz, cx, cy, cz, 0.9);
          _gravelImpactEffect(s, cx, cy, cz, 'lamp');
          hitDone = true;
          break;
        }
      }
    }
    if (!hitDone && segLen > 1e-4 && typeof lampBulbRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const lbh = lampBulbRaycast(s.pos, _hmDir, segLen + 0.25);
      if (lbh && lbh.rec && typeof shatterLampBulb === 'function') {
        const hp = lbh.point || lbh.rec.pos || s.pos;
        shatterLampBulb(lbh.rec, { emitNoise: !s.emitNoise });
        _gravelImpactEffect(s, hp.x, hp.y, hp.z, 'lamp');
        hitDone = true;
      }
    }

    // J) Lazy nature props (rocks / bushes / fallen trunks via ensureNatureBody)
    if (!hitDone && segLen > 1e-4 && typeof natureRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const nh = natureRaycast(s.pos, _hmDir, segLen + 0.15);
      if (nh && nh.rec && !nh.rec.dead) {
        const isLightNature = nh.rec.kind === 'rock' || nh.rec.kind === 'bush' || nh.rec.state !== 'standing';
        if (isLightNature && typeof ensureNatureBody === 'function') {
          const hp = nh.point || s.pos;
          const hx = Number.isFinite(hp.x) ? hp.x : s.pos.x;
          const hy = Number.isFinite(hp.y) ? hp.y : s.pos.y;
          const hz = Number.isFinite(hp.z) ? hp.z : s.pos.z;
          _runOrDeferGravelAction(() => {
            const nBody = ensureNatureBody(nh.rec);
            if (nBody) _applyGravelBodyImpulse(nBody, s, dx, dy, dz, hx, hy, hz, 1.0);
          });
          _gravelImpactEffect(s, hx, hy, hz, 'nature');
          hitDone = true;
        }
      }
    }

    // K) Dynamic rubble & lazy building blocks (respects Lv 21 structural gate)
    if (!hitDone && segLen > 1e-4 && typeof rubbleRaycast === 'function') {
      _hmDir.set(dx, dy, dz);
      const rh = rubbleRaycast(s.pos, _hmDir, segLen + 0.15);
      if (rh && rh.rec) {
        const hp = rh.point || s.pos;
        const hx = Number.isFinite(hp.x) ? hp.x : s.pos.x;
        const hy = Number.isFinite(hp.y) ? hp.y : s.pos.y;
        const hz = Number.isFinite(hp.z) ? hp.z : s.pos.z;
        const originSnap = { x: s.pos.x, y: s.pos.y, z: s.pos.z };
        _runOrDeferGravelAction(() => {
          const rBody = rh.body || (typeof ensureBuildingBlockBody === 'function' ? ensureBuildingBlockBody(rh.rec) : null);
          if (rBody) _applyGravelBodyImpulse(rBody, s, dx, dy, dz, hx, hy, hz, 1.0);
          if (typeof hitBuildingBlock === 'function') {
            hitBuildingBlock(rh.rec, s.isSlug ? 14 : 6, originSnap);
          }
        });
        _gravelImpactEffect(s, hx, hy, hz, 'wall');
        hitDone = true;
      }
    }

    // L) Static world AABB collision (lazily wakes/chips structural blocks on Slug or Lv 21+)
    if (!hitDone && segLen > 1e-4) {
      const tHit = _gravelCheckStaticHit(s.pos, _gvNext);
      if (tHit !== false) {
        const hx = s.pos.x + _gvDelta.x * tHit;
        const hy = s.pos.y + _gvDelta.y * tHit;
        const hz = s.pos.z + _gvDelta.z * tHit;
        if (typeof buildingRaycast === 'function' && (s.isSlug || (typeof tkStructuralUnlocked === 'function' && tkStructuralUnlocked()))) {
          _hmDir.set(dx, dy, dz);
          const bh = buildingRaycast(s.pos, _hmDir, segLen + 0.25);
          if (bh && bh.rec && bh.rec.state === 'static' &&
              typeof tkStructuralUnlocked === 'function' && tkStructuralUnlocked()) {
            const originSnap = { x: s.pos.x, y: s.pos.y, z: s.pos.z };
            _runOrDeferGravelAction(() => {
              const bBody = typeof ensureBuildingBlockBody === 'function' ? ensureBuildingBlockBody(bh.rec) : bh.body;
              if (bBody && typeof hitBuildingBlock === 'function') {
                hitBuildingBlock(bh.rec, s.isSlug ? 16 : 7, originSnap);
              }
            });
          }
        }
        _gravelImpactEffect(s, hx, hy, hz, 'wall');
        hitDone = true;
      }
    }

    // M) Terrain / road surface collision
    if (!hitDone) {
      const floor = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(_gvNext.x, _gvNext.z) : heightAt(_gvNext.x, _gvNext.z)) + 0.04;
      if (_gvNext.y <= floor) {
        _gravelImpactEffect(s, _gvNext.x, floor, _gvNext.z, 'ground');
        hitDone = true;
      }
    }

    if (hitDone) {
      if (gravelState.mesh) {
        _gvMat.compose(_gvPos.set(0, -500, 0), _gvQuat.identity(), _gvZeroScale);
        gravelState.mesh.setMatrixAt(s.idx, _gvMat);
      }
      gravelState.dirtyMesh = true;
      continue;
    }

    s.pos.copy(_gvNext);
    s.rot.x += s.spin.x * dt;
    s.rot.y += s.spin.y * dt;
    s.rot.z += s.spin.z * dt;
    anyVisible = true;
    if (gravelState.mesh) {
      if (s.isSlug && segLen > 1e-4) {
        _gvDirTmp.set(dx, dy, dz);
        _gvQuat.setFromUnitVectors(_gvFwdAxis, _gvDirTmp);
      } else {
        _gvQuat.setFromEuler(s.rot);
      }
      _gvMat.compose(s.pos, _gvQuat, s.scale);
      gravelState.mesh.setMatrixAt(s.idx, _gvMat);
      gravelState.dirtyMesh = true;
    }
  }

  if (gravelState.dirtyMesh && gravelState.mesh) {
    gravelState.mesh.instanceMatrix.needsUpdate = true;
    if (!anyVisible && !gravelState.reloading) gravelState.dirtyMesh = false;
  }
  // Smooth Fresnel rim glint while orbiting/reloading/flying, fading to 0 when idle
  if (gravelState.rimHandle && typeof AbilityMaterials !== 'undefined' && AbilityMaterials.fadeRimTo) {
    const rimTgt = (gravelState.reloading || _gravelOrbitVisible()) ? 0.44 : (anyVisible ? 0.28 : 0.0);
    AbilityMaterials.fadeRimTo(gravelState.rimHandle, rimTgt, dt, anyVisible ? 10.0 : 6.0);
  }
}

// ============================================================
// Slot [2] Debris Shield (unlocks naturally at TK Level 7)
// Single InstancedMesh curved shard cluster (0 CANNON bodies).
//   Mod A — Wide Guard: broad curved wall (±78° front coverage)
//   Mod B — Deflect:    dense high-RPM ring (±48°) reflecting bullets
// ============================================================

const debrisShieldState = {
  equipped: false,
  lmbHeld: false,
  active: false,
  openW: 0,
  phase: 0,
  breakCd: 0,
  blockFlash: 0,
  blockedCount: 0,
  reflectedCount: 0,
  dispersing: false,
  disperseT: 0,
  disperseDur: 0.44,
  mesh: null,
  shards: [],
  dirtyMesh: false,
  hudSyncT: 0,
};

const _shOrigin = new THREE.Vector3();
const _shPos = new THREE.Vector3();
const _shScale = new THREE.Vector3();
const _shQuat = new THREE.Quaternion();
const _shEuler = new THREE.Euler();
const _shMat = new THREE.Matrix4();
const _shColor = new THREE.Color();

function _shieldCfg() {
  return (typeof TK_FEEL !== 'undefined' && TK_FEEL.shield) ? TK_FEEL.shield : {
    unlockLevel: 7, poolShards: 28, energyDrainPerSec: 6.5, blockCost: 3.2,
    minActivateEnergy: 5.0, breakLockoutSec: 1.2,
    wide: { halfAngleDeg: 78, arcWidth: 1.38, arcHeight: 0.96, radius: 1.72, spinRate: 1.9, blockCostMult: 1.0 },
    deflect: { halfAngleDeg: 48, arcWidth: 0.94, arcHeight: 0.84, radius: 1.58, spinRate: 5.6, blockCostMult: 1.15, returnSpeedMult: 1.28, returnDmgMult: 2.2 },
  };
}

function _shieldModeCfg() {
  const cfg = _shieldCfg();
  const mod = typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide';
  return { mod, ...(mod === 'deflect' ? cfg.deflect : cfg.wide) };
}

function isDebrisShieldActive() {
  return !!debrisShieldState.active && debrisShieldState.openW > 0.25;
}

function getDebrisShieldState() {
  const maxE = typeof tkEnergyMax === 'function' ? Math.max(1, tkEnergyMax()) : 24;
  return {
    equipped: !!debrisShieldState.equipped,
    active: !!debrisShieldState.active,
    openW: debrisShieldState.openW,
    broken: debrisShieldState.breakCd > 0,
    breakCd: debrisShieldState.breakCd,
    energyFrac: Math.max(0, Math.min(1, (typeof tk !== 'undefined' ? tk.energy : maxE) / maxE)),
    mod: typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide',
    blockedCount: debrisShieldState.blockedCount,
    reflectedCount: debrisShieldState.reflectedCount,
  };
}

function initDebrisShield() {
  const cfg = _shieldCfg();
  const count = cfg.poolShards || 28;
  debrisShieldState.shards.length = 0;

  // Golden-angle / multi-ring curved distribution for organic overlapping masonry shards
  for (let i = 0; i < count; i++) {
    const ring = i < 10 ? 0 : (i < 20 ? 1 : 2);
    const ringCount = ring === 0 ? 10 : (ring === 1 ? 10 : Math.max(1, count - 20));
    const ringIdx = ring === 0 ? i : (ring === 1 ? i - 10 : i - 20);
    const t = (ringIdx + (ring * 0.37)) / ringCount;
    const theta = t * Math.PI * 2;
    const radFrac = ring === 0 ? 0.56 : (ring === 1 ? 0.80 : 1.0);
    debrisShieldState.shards.push({
      idx: i,
      ring,
      theta,
      radFrac,
      depthOff: (ring === 0 ? 0.04 : (ring === 2 ? -0.14 : -0.05)) + ((i % 3) - 1) * 0.025,
      sx: 1.15 + (i % 4) * 0.18,
      sy: 0.92 + ((i + 1) % 3) * 0.16,
      sz: 0.34 + (i % 2) * 0.12,
      spinMul: 0.7 + (i % 5) * 0.22,
      pos: new THREE.Vector3(0, -500, 0),
      vel: new THREE.Vector3(),
      rot: new THREE.Euler(),
    });
  }

  if (typeof scene !== 'undefined' && scene && (!debrisShieldState.mesh || debrisShieldState.mesh.parent !== scene)) {
    const geo = new THREE.IcosahedronGeometry(0.088, 0);
    if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
      AbilityMaterials.roughenGeometry(geo, 0.24, 29);
    }
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
    });
    if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
      AbilityMaterials.applyAbilitySurface(mat, 'concrete', {
        envMapIntensity: 0.42,
        vertexColors: !!(geo.attributes && geo.attributes.color),
      });
    }
    debrisShieldState.rimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
      ? AbilityMaterials.applyRimGlow(mat, { color: 0x8be6ff, intensity: 0.0, power: 3.0 })
      : null;
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.isCoreEngine = true;
    const tints = [0x7c7972, 0x66645f, 0x8d877d, 0x5c5e62, 0x979084, 0x6f7378];
    _shQuat.identity();
    for (let i = 0; i < count; i++) {
      _shMat.compose(_shPos.set(0, -500, 0), _shQuat, _gvZeroScale);
      mesh.setMatrixAt(i, _shMat);
      _shColor.setHex(tints[i % tints.length]);
      mesh.setColorAt(i, _shColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
    debrisShieldState.mesh = mesh;
  }
}

function _ensureDebrisShieldMesh() {
  if (typeof scene === 'undefined' || !scene) return;
  if (debrisShieldState.mesh && debrisShieldState.mesh.parent === scene) return;
  debrisShieldState.mesh = null;
  const count = debrisShieldState.shards.length || (_shieldCfg().poolShards || 28);
  const geo = new THREE.IcosahedronGeometry(0.088, 0);
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
    AbilityMaterials.roughenGeometry(geo, 0.24, 29);
  }
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
  });
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
    AbilityMaterials.applyAbilitySurface(mat, 'concrete', {
      envMapIntensity: 0.42,
      vertexColors: !!(geo.attributes && geo.attributes.color),
    });
  }
  debrisShieldState.rimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
    ? AbilityMaterials.applyRimGlow(mat, { color: 0x8be6ff, intensity: 0.0, power: 3.0 })
    : null;
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData.isCoreEngine = true;
  const tints = [0x7c7972, 0x66645f, 0x8d877d, 0x5c5e62, 0x979084, 0x6f7378];
  _shQuat.identity();
  for (let i = 0; i < count; i++) {
    _shMat.compose(_shPos.set(0, -500, 0), _shQuat, _gvZeroScale);
    mesh.setMatrixAt(i, _shMat);
    _shColor.setHex(tints[i % tints.length]);
    mesh.setColorAt(i, _shColor);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);
  debrisShieldState.mesh = mesh;
  debrisShieldState.dirtyMesh = true;
}

function _hideDebrisShieldPool() {
  if (!debrisShieldState.mesh) return;
  _shQuat.identity();
  for (let i = 0; i < debrisShieldState.shards.length; i++) {
    _shMat.compose(_shPos.set(0, -500, 0), _shQuat, _gvZeroScale);
    debrisShieldState.mesh.setMatrixAt(i, _shMat);
  }
  debrisShieldState.mesh.instanceMatrix.needsUpdate = true;
  debrisShieldState.dirtyMesh = false;
}

function _triggerDebrisShieldDisperse() {
  if (debrisShieldState.openW <= 0.05) {
    debrisShieldState.active = false;
    debrisShieldState.openW = 0;
    debrisShieldState.dispersing = false;
    _hideDebrisShieldPool();
    return;
  }
  debrisShieldState.active = false;
  debrisShieldState.dispersing = true;
  debrisShieldState.disperseT = 0;
  _computeGravelBasis();
  for (let i = 0; i < debrisShieldState.shards.length; i++) {
    const sh = debrisShieldState.shards[i];
    const ang = sh.theta + debrisShieldState.phase;
    const outSpd = 2.6 + (i % 5) * 0.55;
    sh.vel.set(0, 0, 0)
      .addScaledVector(_gvRight, Math.cos(ang) * outSpd)
      .addScaledVector(_gvUp, Math.sin(ang) * outSpd * 0.7 + 0.8)
      .addScaledVector(_camDir, 1.4 + (i % 3) * 0.45);
  }
}

function setDebrisShieldEquipped(on) {
  const want = !!on;
  if (want) {
    const unlocked = typeof skillUnlocked === 'function' ? skillUnlocked('shield') : (typeof prog !== 'undefined' && prog.level >= 7);
    if (!unlocked) {
      if (typeof denySkill === 'function') denySkill('shield');
      return false;
    }
    debrisShieldState.equipped = true;
    debrisShieldState.dispersing = false;
    if (debrisShieldState.breakCd <= 0 && tk.energy >= (_shieldCfg().minActivateEnergy || 5.0)) {
      debrisShieldState.active = true;
      if (typeof audioGrab === 'function') audioGrab();
    }
  } else {
    const wasUp = debrisShieldState.active || debrisShieldState.openW > 0.08;
    debrisShieldState.equipped = false;
    debrisShieldState.lmbHeld = false;
    if (wasUp) _triggerDebrisShieldDisperse();
    else {
      debrisShieldState.active = false;
      debrisShieldState.openW = 0;
    }
  }
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return debrisShieldState.equipped;
}

function resetDebrisShield() {
  debrisShieldState.equipped = false;
  debrisShieldState.lmbHeld = false;
  debrisShieldState.active = false;
  debrisShieldState.openW = 0;
  debrisShieldState.breakCd = 0;
  debrisShieldState.blockFlash = 0;
  debrisShieldState.dispersing = false;
  debrisShieldState.disperseT = 0;
  _hideDebrisShieldPool();
}

function updateDebrisShield(dt, time) {
  _ensureDebrisShieldMesh();
  const cfg = _shieldCfg();
  const mode = _shieldModeCfg();
  const controlOk = (typeof playerControlActive !== 'function') || playerControlActive();
  const isDead = (typeof player !== 'undefined' && player && player.dead);

  if (debrisShieldState.breakCd > 0) {
    debrisShieldState.breakCd = Math.max(0, debrisShieldState.breakCd - dt);
  }
  if (debrisShieldState.blockFlash > 0) {
    debrisShieldState.blockFlash = Math.max(0, debrisShieldState.blockFlash - dt * 5.0);
  }

  // Hide cleanly during intro cutscene or death
  if (!controlOk || isDead) {
    if (debrisShieldState.active || debrisShieldState.openW > 0 || debrisShieldState.dispersing) {
      debrisShieldState.active = false;
      debrisShieldState.openW = 0;
      debrisShieldState.dispersing = false;
      _hideDebrisShieldPool();
    }
    return;
  }

  const equipFlag = (typeof invIsShieldEquipped === 'function' ? invIsShieldEquipped() : debrisShieldState.equipped);
  if (equipFlag && !debrisShieldState.equipped) {
    setDebrisShieldEquipped(true);
  } else if (!equipFlag && debrisShieldState.equipped) {
    setDebrisShieldEquipped(false);
  }

  // Can raise when equipped, not holding a TK object, not in cooldown, and has energy
  const canStayUp = debrisShieldState.equipped && !tk.held && debrisShieldState.breakCd <= 0 &&
    tk.energy > (debrisShieldState.active ? 0.15 : (cfg.minActivateEnergy || 5.0));

  if (canStayUp) {
    if (!debrisShieldState.active) {
      debrisShieldState.active = true;
      debrisShieldState.dispersing = false;
    }
    debrisShieldState.openW = Math.min(1, debrisShieldState.openW + dt * 9.5);
    const drain = (cfg.energyDrainPerSec || 6.5) * (typeof tkDrainMult === 'function' ? tkDrainMult() : 1.0) * dt;
    tk.energy = Math.max(0, tk.energy - drain);
    tk.lastUseT = nowSec();
    if (tk.energy <= 0.1) {
      debrisShieldState.breakCd = cfg.breakLockoutSec || 1.2;
      _triggerDebrisShieldDisperse();
      if (typeof audioDenied === 'function') audioDenied();
      if (typeof uiToast === 'function') uiToast('SHIELD DEPLETED', 'recovering TK energy');
      if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
      return;
    }

    debrisShieldState.phase = (debrisShieldState.phase + dt * (mode.spinRate || 2.2)) % (Math.PI * 200);
    _computeGravelBasis();
    const radius = mode.radius || 1.02;
    const halfW = (mode.arcWidth || 1.32) * 0.5;
    const halfH = (mode.arcHeight || 0.92) * 0.5;
    const snap = debrisShieldState.openW;
    const ease = snap * snap * (3 - 2 * snap);
    const punch = 1 + debrisShieldState.blockFlash * 0.14;
    const isDeflect = mode.mod === 'deflect';

    // Center curved cluster slightly below eye-line with a clearer hollow reticle gap
    _shOrigin.copy(_camPos)
      .addScaledVector(_camDir, radius * (0.65 + 0.35 * ease))
      .addScaledVector(_gvUp, -0.14);

    for (let i = 0; i < debrisShieldState.shards.length; i++) {
      const sh = debrisShieldState.shards[i];
      const dirSign = (isDeflect && sh.ring === 1) ? -1 : 1;
      const ang = sh.theta + debrisShieldState.phase * dirSign * (sh.ring === 0 ? 1.25 : 1.0);
      const xOff = Math.cos(ang) * halfW * sh.radFrac * ease;
      const yOff = Math.sin(ang) * halfH * sh.radFrac * ease;
      // Curved convex bow wrapping slightly back around player's front arc
      const bowBack = -((xOff * xOff) * 0.28 + (yOff * yOff) * 0.16);
      const zOff = (sh.depthOff + bowBack) * ease + debrisShieldState.blockFlash * 0.04;

      sh.pos.copy(_shOrigin)
        .addScaledVector(_gvRight, xOff)
        .addScaledVector(_gvUp, yOff)
        .addScaledVector(_camDir, zOff);

      // Subtle visual-only radial bob + slight pitch/roll strain drift per orbiting chunk
      const jt = (time || 0) * (7.2 + (i % 4) * 1.15) + i * 1.91;
      const radBob = Math.sin(jt) * 0.018 * ease;
      sh.pos.addScaledVector(_gvRight, Math.cos(ang) * radBob)
        .addScaledVector(_gvUp, Math.sin(ang) * radBob + Math.sin(jt * 1.37 + 0.6) * 0.011 * ease)
        .addScaledVector(_camDir, Math.cos(jt * 0.83 + 1.2) * 0.010 * ease);

      const spin = debrisShieldState.phase * sh.spinMul + i * 1.1;
      _shEuler.set(
        spin * 0.7 + Math.sin(jt * 0.92) * 0.075 * ease,
        spin * 1.1,
        ang + Math.cos(jt * 1.14 + 0.5) * 0.075 * ease
      );
      _shQuat.setFromEuler(_shEuler);
      const sBase = ease * punch * (isDeflect ? 0.69 : 0.78);
      _shScale.set(sh.sx * sBase, sh.sy * sBase, sh.sz * sBase);
      if (debrisShieldState.mesh) {
        _shMat.compose(sh.pos, _shQuat, _shScale);
        debrisShieldState.mesh.setMatrixAt(sh.idx, _shMat);
      }
    }
    if (debrisShieldState.mesh) debrisShieldState.mesh.instanceMatrix.needsUpdate = true;
    debrisShieldState.dirtyMesh = true;
  } else if (debrisShieldState.active) {
    _triggerDebrisShieldDisperse();
  }

  // Disperse tumble animation when lowered, unequipped, or broken
  if (debrisShieldState.dispersing) {
    debrisShieldState.disperseT += dt;
    const u = Math.min(1, debrisShieldState.disperseT / Math.max(0.05, debrisShieldState.disperseDur));
    const fade = Math.max(0, 1 - u * u);
    for (let i = 0; i < debrisShieldState.shards.length; i++) {
      const sh = debrisShieldState.shards[i];
      sh.vel.y -= 9.8 * dt;
      sh.pos.addScaledVector(sh.vel, dt);
      sh.rot.x += dt * 7.0;
      sh.rot.y += dt * 5.5;
      _shQuat.setFromEuler(sh.rot);
      _shScale.set(sh.sx * fade, sh.sy * fade, sh.sz * fade);
      if (debrisShieldState.mesh) {
        _shMat.compose(sh.pos, _shQuat, _shScale);
        debrisShieldState.mesh.setMatrixAt(sh.idx, _shMat);
      }
    }
    if (debrisShieldState.mesh) debrisShieldState.mesh.instanceMatrix.needsUpdate = true;
    if (u >= 1) {
      debrisShieldState.dispersing = false;
      debrisShieldState.openW = 0;
      _hideDebrisShieldPool();
    }
  }

  // Keep hotbar shield bar responsive while equipped or recovering
  if (debrisShieldState.equipped || debrisShieldState.breakCd > 0) {
    debrisShieldState.hudSyncT += dt;
    if (debrisShieldState.hudSyncT >= 0.08) {
      debrisShieldState.hudSyncT = 0;
      if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
    }
  }
  // Keep shield Fresnel rim tight while active (gentle flare on blockFlash), fading to 0 on disperse/idle
  if (debrisShieldState.rimHandle && typeof AbilityMaterials !== 'undefined' && AbilityMaterials.fadeRimTo) {
    let shRimTgt = 0.0;
    if (debrisShieldState.active) {
      shRimTgt = 0.44 * debrisShieldState.openW + debrisShieldState.blockFlash * 0.24;
    } else if (debrisShieldState.dispersing) {
      const du = Math.min(1, debrisShieldState.disperseT / Math.max(0.05, debrisShieldState.disperseDur));
      shRimTgt = 0.36 * Math.max(0, 1 - du);
    }
    AbilityMaterials.fadeRimTo(debrisShieldState.rimHandle, shRimTgt, dt, 10.0);
  }
}

function _debrisShieldCheckCone(x, y, z, vx, vy, vz, playerPos) {
  if (!debrisShieldState.active || debrisShieldState.openW < 0.30) return null;
  if (!playerPos || typeof camera === 'undefined' || !camera) return null;
  camera.getWorldPosition(_camPos);
  camera.getWorldDirection(_camDir);
  const cx = playerPos.x, cy = playerPos.y + 1.05, cz = playerPos.z;
  const rx = x - cx, ry = y - cy, rz = z - cz;
  const distSq = rx * rx + ry * ry + rz * rz;
  // Intercept right on the curved shield shell (0.28m .. 1.95m from player torso)
  if (distSq < 0.28 * 0.28 || distSq > 1.95 * 1.95) return null;
  const dist = Math.sqrt(distSq);
  const cosAng = (rx * _camDir.x + ry * _camDir.y + rz * _camDir.z) / dist;
  const mode = _shieldModeCfg();
  const minCos = Math.cos(((mode.halfAngleDeg || 72) * Math.PI) / 180);
  if (cosAng < minCos) return null;
  // Only intercept projectiles travelling toward the player (not outbound)
  const vLen = Math.hypot(vx || 0, vy || 0, vz || 0);
  if (vLen > 0.1) {
    const dotIn = (vx * rx + vy * ry + vz * rz) / (vLen * dist);
    if (dotIn > 0.35) return null;
  }
  return mode;
}

function _debrisShieldConsumeBlock(x, y, z, mode, isDeflect) {
  const cfg = _shieldCfg();
  const cost = (cfg.blockCost || 3.2) * (mode.blockCostMult || 1.0) * (typeof tkDrainMult === 'function' ? tkDrainMult() : 1.0);
  tk.energy = Math.max(0, tk.energy - cost);
  tk.lastUseT = nowSec();
  debrisShieldState.blockFlash = 1.0;
  debrisShieldState.blockedCount++;
  if (typeof fxSparks === 'function') fxSparks(x, y, z, isDeflect ? 9 : 6);
  if (typeof fxDebris === 'function') fxDebris(x, y, z, 4);
  if (typeof audioImpact === 'function') audioImpact(isDeflect ? 9 : 6);
  if (typeof shakeCamera === 'function') shakeCamera(0.035);
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('gravel_flick', 0.42);
  if (tk.energy <= 0.1) {
    debrisShieldState.breakCd = cfg.breakLockoutSec || 1.2;
    _triggerDebrisShieldDisperse();
    if (typeof audioDenied === 'function') audioDenied();
    if (typeof uiToast === 'function') uiToast('SHIELD BROKEN', 'recovering TK energy');
  }
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
}

// Called by js/enemies.js updateShots() for enemy gunfire
function debrisShieldInterceptShot(s, playerPos) {
  if (!s || s.reflected) return false;
  const mode = _debrisShieldCheckCone(s.x, s.y, s.z, s.vx, s.vy, s.vz, playerPos);
  if (!mode) return false;

  const isDeflect = mode.mod === 'deflect';
  _debrisShieldConsumeBlock(s.x, s.y, s.z, mode, isDeflect);

  if (isDeflect) {
    const spd = Math.max(24, Math.hypot(s.vx, s.vy, s.vz)) * (mode.returnSpeedMult || 1.28);
    let tx, ty, tz;
    if (s.shooter && !s.shooter.dead && s.shooter.body && s.shooter.body.position) {
      tx = s.shooter.body.position.x - s.x;
      ty = (s.shooter.body.position.y + 0.18) - s.y;
      tz = s.shooter.body.position.z - s.z;
    } else {
      tx = -s.vx; ty = -s.vy; tz = -s.vz;
    }
    const tl = Math.hypot(tx, ty, tz) || 1;
    s.vx = (tx / tl) * spd;
    s.vy = (ty / tl) * spd;
    s.vz = (tz / tl) * spd;
    s.x += (tx / tl) * 0.25;
    s.y += (ty / tl) * 0.25;
    s.z += (tz / tl) * 0.25;
    s.dmg = Math.max(18, (s.dmg || 8) * (mode.returnDmgMult || 2.2));
    s.life = 1.65;
    s.reflected = true;
    debrisShieldState.reflectedCount++;
    if (typeof uiHitMarker === 'function') uiHitMarker();
    if (typeof awardTkXp === 'function') awardTkXp(4);
    return 'deflected';
  }
  return 'absorbed';
}

// Called by js/enemies.js updateSpits() & updateEnemyProjectiles()
function debrisShieldInterceptProjectile(x, y, z, vx, vy, vz, playerPos) {
  const mode = _debrisShieldCheckCone(x, y, z, vx, vy, vz, playerPos);
  if (!mode) return false;
  _debrisShieldConsumeBlock(x, y, z, mode, false);
  return true;
}

window.getGravelPouchState = getGravelPouchState;
window.syncGravelCapacity = syncGravelCapacity;
window.resetGravelPouch = resetGravelPouch;
window.startGravelReload = startGravelReload;
window.fireGravelShot = fireGravelShot;
window.findTkHomingTarget = findTkHomingTarget;
window.registerTkHomingProjectile = registerTkHomingProjectile;
window.gravelState = gravelState;
window.debrisShieldState = debrisShieldState;
window.isDebrisShieldActive = isDebrisShieldActive;
window.getDebrisShieldState = getDebrisShieldState;
window.setDebrisShieldEquipped = setDebrisShieldEquipped;
window.resetDebrisShield = resetDebrisShield;
window.debrisShieldInterceptShot = debrisShieldInterceptShot;
window.debrisShieldInterceptProjectile = debrisShieldInterceptProjectile;

// ============================================================
// SLOT [3] ACCUMULATING DEBRIS BALL (Unlocks naturally at Lv 18)
// Hold LMB to grow a rotating debris sphere aloft above a raised
// index finger, pulling nearby loose props (and Lv 21+ structural
// building chunks) inward. Release anytime to fire cleanly along
// the reticle (zero camera/reticle aim-assist tug).
//   Mod A (burst) : wider, looser spiky shell -> crowd-control nova
//   Mod B (heavy) : tighter, denser core -> penetrates walls/supports
//                   to topple 2-3 buildings at high charge/level
// Leftover debris lifecycle:
//   - Existing world props stay displaced permanently (never deleted)
//   - Newly spawned rubble uses a capped 32-body Cannon ring buffer,
//     lingers ~15 s, then fades/sinks and disposes body & geometry
//   - Small visual chips/dust have 0 physics bodies & fade in 1-3 s
// ============================================================
const debrisBallState = {
  equipped: false,
  charging: false,
  mod: 'burst',
  chargeT: 0,
  chargeFrac: 0,
  energyFracCap: 1.0,
  energyDepletedT: 0,
  mass: 0,
  maxMass: 4000,
  diameter: 0.9,
  maxDiameter: 4.0,
  bonusMass: 0,
  pullScanCd: 0,
  structScanCd: 0,
  spinAngle: 0,
  attachedProps: [],    // real world props riding on the charging sphere
  structPulledCount: 0, // count of Lv 21+ structural chunks pulled during current charge
  flights: [],          // active launched balls (up to 2 pooled visuals)
  rubbleRing: [],       // capped ring buffer (max 32) of newly spawned Cannon.js rubble fragments
  lastToppledBuildings: 0,
};

let _dbChargeVis = null;
const _dbFlightVisPool = [];
let _dbChipMesh = null;
let _dbChipRimHandle = null;
const _dbChips = [];
const _dbDummy = new THREE.Object3D();
const _dbV0 = new THREE.Vector3();
const _dbV1 = new THREE.Vector3();
const _dbV2 = new THREE.Vector3();
const _dbV3 = new THREE.Vector3();
const _dbCamP = new THREE.Vector3();
const _dbCamD = new THREE.Vector3();
const _dbCamR = new THREE.Vector3();
const _dbCamU = new THREE.Vector3();
const _dbQuat = new THREE.Quaternion();
const _dbColor = new THREE.Color();

function _dbCfg() {
  return (typeof TK_FEEL !== 'undefined' && TK_FEEL.debrisBall) ? TK_FEEL.debrisBall : {
    unlockLevel: 18, minStartEnergyFrac: 0.04, seedMass: 45, massDensityK: 62.5,
    diamLv18: 3.45, diamLv20: 4.0, diamLv50: 12.0, diamCeiling: 14.0,
    chargeSecLv18: 11.5, chargeSecLv50: 18.0, chargeSecCap: 20.0,
    energyOverloadGrace: 0.85, pullScanInterval: 0.18, structScanInterval: 0.85,
    maxAttachedProps: 12, maxRubbleBodies: 32, rubbleLingerSec: 15.0, rubbleFadeSec: 2.2,
    visualChipPool: 72, shellChunks: 44, launchSpeedBase: 24.0, launchSpeedMax: 42.0,
    gravity: 7.4, maxFlightSec: 6.5,
    burst: { radiusMult: 1.12, massMult: 1.0, shellSpread: 1.14, speedMult: 1.04, gravityMult: 1.02, penetrationsBase: 0, novaRadiusMult: 3.4, novaDmgMult: 1.22, novaShrapnelMin: 10, novaShrapnelMax: 18, toppleMomentumMin: 48000 },
    heavy: { radiusMult: 0.88, massMult: 1.25, shellSpread: 0.90, speedMult: 0.96, gravityMult: 0.78, penetrationsBase: 2, novaRadiusMult: 2.1, novaDmgMult: 1.45, novaShrapnelMin: 6, novaShrapnelMax: 12, toppleMomentumMin: 34000 },
  };
}

function _dbModSpec(mod) {
  const cfg = _dbCfg();
  return mod === 'heavy' ? (cfg.heavy || {}) : (cfg.burst || {});
}

function _dbHash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function _buildDisplacedRockGeo(radius, detail, jitter, seed) {
  const geo = detail > 0
    ? new THREE.IcosahedronGeometry(radius, detail)
    : new THREE.DodecahedronGeometry(radius, 0);
  const pos = geo.attributes && geo.attributes.position;
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const len = Math.hypot(vx, vy, vz) || 1;
      const nx = vx / len, ny = vy / len, nz = vz / len;
      const h = _dbHash(Math.round(nx * 19) * 31 + Math.round(ny * 23) * 17 + Math.round(nz * 29) * 13 + seed);
      const sc = 1 + (h - 0.5) * 2 * jitter;
      pos.setXYZ(i, vx * sc, vy * sc, vz * sc);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }
  return geo;
}

function _createDebrisBallVisual() {
  const cfg = _dbCfg();
  const count = cfg.shellChunks || 44;
  const group = new THREE.Group();
  group.visible = false;
  group.frustumCulled = false;
  group.userData.isCoreEngine = true;

  const coreGeo = _buildDisplacedRockGeo(0.76, 2, 0.16, 7);
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
    AbilityMaterials.roughenGeometry(coreGeo, 0.12, 7);
  }
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x5c5852,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
    side: THREE.FrontSide,
  });
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
    AbilityMaterials.applyAbilitySurface(coreMat, 'concrete', {
      envMapIntensity: 0.40,
      vertexColors: !!(coreGeo.attributes && coreGeo.attributes.color),
    });
  }
  const coreRimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
    ? AbilityMaterials.applyRimGlow(coreMat, { color: 0x86e4ff, intensity: 0.34, power: 3.3 })
    : null;
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  coreMesh.frustumCulled = false;
  group.add(coreMesh);

  const chunkGeo = _buildDisplacedRockGeo(0.24, 0, 0.28, 19);
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
    AbilityMaterials.roughenGeometry(chunkGeo, 0.14, 19);
  }
  const chunkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
    side: THREE.FrontSide,
  });
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
    AbilityMaterials.applyAbilitySurface(chunkMat, 'concrete', {
      envMapIntensity: 0.42,
      vertexColors: !!(chunkGeo.attributes && chunkGeo.attributes.color),
    });
  }
  const chunkRimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
    ? AbilityMaterials.applyRimGlow(chunkMat, { color: 0x9cecff, intensity: 0.42, power: 3.1 })
    : null;
  const shellMesh = new THREE.InstancedMesh(chunkGeo, chunkMat, count);
  shellMesh.frustumCulled = false;
  shellMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const palette = [0x6e6a64, 0x55524e, 0x7b756c, 0x4b4a48, 0x867d70, 0x61574e, 0x52575c];
  const slots = [];
  for (let i = 0; i < count; i++) {
    // Fibonacci sphere distribution for balanced rubble shell silhouette
    const y = 1 - ((i + 0.5) / count) * 2;
    const radAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * 2.39996323;
    const dx = Math.cos(phi) * radAtY;
    const dz = Math.sin(phi) * radAtY;
    const rOff = 0.72 + _dbHash(i * 11 + 3) * 0.34;
    slots.push({
      dx, dy: y, dz,
      rOff,
      sx: 0.75 + _dbHash(i * 7 + 1) * 0.95,
      sy: 0.65 + _dbHash(i * 13 + 2) * 0.90,
      sz: 0.75 + _dbHash(i * 17 + 5) * 0.95,
      rx: _dbHash(i * 3 + 9) * Math.PI * 2,
      ry: _dbHash(i * 5 + 11) * Math.PI * 2,
      rz: _dbHash(i * 9 + 13) * Math.PI * 2,
      spin: (i % 2 ? 1 : -1) * (0.4 + _dbHash(i * 19) * 1.1),
      spike: 0.85 + _dbHash(i * 23 + 4) * 0.45,
    });
    _dbColor.setHex(palette[i % palette.length]);
    shellMesh.setColorAt(i, _dbColor);
  }
  if (shellMesh.instanceColor) shellMesh.instanceColor.needsUpdate = true;
  group.add(shellMesh);

  // Subtle compression halo ring (reads cleanly against overcast sky / city walls)
  const haloGeo = new THREE.RingGeometry(1.06, 1.14, 32);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xe8b468,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.frustumCulled = false;
  group.add(haloMesh);

  if (typeof scene !== 'undefined' && scene && scene.add) scene.add(group);
  return { group, coreMesh, coreMat, coreRimHandle, shellMesh, chunkRimHandle, haloMesh, haloMat, slots, inUse: false };
}

function _syncDebrisBallVisual(vis, pos, diameter, mod, spinAngle, chargeFrac, time, isCharging) {
  if (!vis) return;
  const spec = _dbModSpec(mod);
  const R = Math.max(0.28, diameter * 0.5);
  const isHeavy = mod === 'heavy';
  const cf = Math.max(0, Math.min(1, chargeFrac || 0));
  const tSec = time || 0;
  // Gentle visual-only TK strain shiver while charging; strictly zero jitter once released/launched
  const jAmp = isCharging ? (0.010 + cf * 0.018) : 0;
  const jx = jAmp ? Math.sin(tSec * 23.0) * jAmp : 0;
  const jy = jAmp ? Math.cos(tSec * 29.0 + 0.8) * jAmp * 0.9 : 0;
  const jz = jAmp ? Math.sin(tSec * 19.7 + 1.6) * jAmp : 0;
  const rJit = isCharging ? (0.006 + cf * 0.014) : 0;

  vis.group.visible = true;
  vis.group.position.set(pos.x + jx, pos.y + jy, pos.z + jz);
  vis.group.scale.setScalar(R);
  vis.group.rotation.set(
    spinAngle * (isHeavy ? 0.58 : 0.82) + (rJit ? Math.sin(tSec * 17.3) * rJit : 0),
    spinAngle * (isHeavy ? 0.92 : 1.24),
    spinAngle * 0.34 + (rJit ? Math.cos(tSec * 21.1 + 0.5) * rJit : 0)
  );

  // Subtle view-dependent Fresnel rim scaling with charge strain (slightly softer in flight)
  const rimBase = isCharging ? (0.30 + cf * 0.24) : (0.18 + cf * 0.14);
  if (vis.coreRimHandle) {
    vis.coreRimHandle.setColor(isHeavy ? 0x76d6ff : 0x8be6ff);
    vis.coreRimHandle.setIntensity(rimBase * 0.78);
  }
  if (vis.chunkRimHandle) {
    vis.chunkRimHandle.setColor(isHeavy ? 0x8ce2ff : 0xa0ecff);
    vis.chunkRimHandle.setIntensity(rimBase);
  }

  // Core tone differentiates Dense Heavy Core vs Looser Spiky Burst Shell
  vis.coreMat.color.setHex(isHeavy ? 0x454a52 : 0x625a50);
  const spread = spec.shellSpread || 1.0;
  const breathe = 1.0 + Math.sin(tSec * (5.5 + cf * 5.0)) * (isHeavy ? 0.014 : 0.030);

  for (let i = 0; i < vis.slots.length; i++) {
    const sl = vis.slots[i];
    const strainWob = isCharging ? Math.sin(tSec * 16.0 + i * 1.73) * (0.010 + cf * 0.016) : 0;
    const radial = sl.rOff * spread * breathe + strainWob;
    const spikeStretch = isHeavy ? 0.88 : (sl.spike * (0.95 + cf * 0.32));
    _dbDummy.position.set(sl.dx * radial, sl.dy * radial, sl.dz * radial);
    _dbDummy.rotation.set(
      sl.rx + spinAngle * 0.15 * sl.spin + (isCharging ? strainWob * 1.8 : 0),
      sl.ry + spinAngle * 0.20 * sl.spin,
      sl.rz
    );
    _dbDummy.scale.set(
      sl.sx * (isHeavy ? 0.96 : 0.84),
      sl.sy * (isHeavy ? 0.92 : 0.84),
      sl.sz * spikeStretch
    );
    _dbDummy.updateMatrix();
    vis.shellMesh.setMatrixAt(i, _dbDummy.matrix);
  }
  vis.shellMesh.instanceMatrix.needsUpdate = true;

  // Billboard halo ring subtly toward camera
  vis.haloMat.color.setHex(isHeavy ? 0x76dcff : 0xf2b968);
  vis.haloMat.opacity = 0.14 + cf * 0.22;
  if (typeof camera !== 'undefined' && camera) {
    vis.haloMesh.lookAt(camera.position);
  }
}

function _initDebrisChipPool() {
  if (typeof scene === 'undefined' || !scene) return;
  if (_dbChipMesh && _dbChipMesh.parent === scene) return;
  _dbChipMesh = null;
  const cfg = _dbCfg();
  const count = cfg.visualChipPool || 72;
  const geo = new THREE.TetrahedronGeometry(0.12, 0);
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
    AbilityMaterials.roughenGeometry(geo, 0.20, 41);
  }
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
    side: THREE.FrontSide,
  });
  if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyAbilitySurface) {
    AbilityMaterials.applyAbilitySurface(mat, 'gravel', {
      envMapIntensity: 0.42,
      vertexColors: !!(geo.attributes && geo.attributes.color),
    });
  }
  _dbChipRimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
    ? AbilityMaterials.applyRimGlow(mat, { color: 0x9cecff, intensity: 0.34, power: 3.2 })
    : null;
  _dbChipMesh = new THREE.InstancedMesh(geo, mat, count);
  _dbChipMesh.frustumCulled = false;
  _dbChipMesh.userData.isCoreEngine = true;
  _dbChipMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const colors = [0x827c72, 0x68635d, 0x978e80, 0x524f4b, 0x706c66];
  _dbChips.length = 0;
  for (let i = 0; i < count; i++) {
    _dbDummy.position.set(0, -999, 0);
    _dbDummy.scale.setScalar(0);
    _dbDummy.updateMatrix();
    _dbChipMesh.setMatrixAt(i, _dbDummy.matrix);
    _dbColor.setHex(colors[i % colors.length]);
    _dbChipMesh.setColorAt(i, _dbColor);
    _dbChips.push({
      active: false,
      mode: 'burst', // 'intake' | 'burst'
      px: 0, py: -999, pz: 0,
      vx: 0, vy: 0, vz: 0,
      rx: 0, ry: 0, rz: 0,
      vrx: 0, vry: 0, vrz: 0,
      scale: 1,
      age: 0,
      life: 1.8,
      orbitAng: i * 0.9,
    });
  }
  _dbChipMesh.instanceMatrix.needsUpdate = true;
  if (_dbChipMesh.instanceColor) _dbChipMesh.instanceColor.needsUpdate = true;
  scene.add(_dbChipMesh);
}

function _spawnVisualChip(mode, x, y, z, vx, vy, vz, scale, lifeSec) {
  if (!_dbChips.length) return;
  let slot = null;
  let oldest = null, oldestAge = -1;
  for (let i = 0; i < _dbChips.length; i++) {
    const c = _dbChips[i];
    if (!c.active) { slot = c; break; }
    if (c.age > oldestAge) { oldestAge = c.age; oldest = c; }
  }
  const c = slot || oldest;
  if (!c) return;
  c.active = true;
  c.mode = mode;
  c.px = x; c.py = y; c.pz = z;
  c.vx = vx; c.vy = vy; c.vz = vz;
  c.rx = Math.random() * 6.28;
  c.ry = Math.random() * 6.28;
  c.rz = Math.random() * 6.28;
  c.vrx = (Math.random() - 0.5) * 12;
  c.vry = (Math.random() - 0.5) * 12;
  c.vrz = (Math.random() - 0.5) * 12;
  c.scale = scale || 1.0;
  c.age = 0;
  // Visual chips have 0 physics bodies and fade out in 1.0-3.0 s
  c.life = Math.max(1.0, Math.min(3.0, lifeSec || (1.1 + Math.random() * 1.8)));
  c.orbitAng = Math.random() * 6.28;
}

function _spawnVisualChipBurst(ox, oy, oz, count, speedMin, speedMax, scaleMult) {
  const n = Math.max(1, Math.min(36, count || 14));
  for (let i = 0; i < n; i++) {
    const theta = Math.random() * Math.PI * 2;
    const up = -0.15 + Math.random() * 1.05;
    const sp = speedMin + Math.random() * Math.max(1, speedMax - speedMin);
    const len = Math.hypot(Math.cos(theta), up, Math.sin(theta)) || 1;
    _spawnVisualChip(
      'burst',
      ox + (Math.random() - 0.5) * 0.9,
      oy + (Math.random() - 0.5) * 0.7,
      oz + (Math.random() - 0.5) * 0.9,
      (Math.cos(theta) / len) * sp,
      (up / len) * sp + 2.2,
      (Math.sin(theta) / len) * sp,
      (0.75 + Math.random() * 1.15) * (scaleMult || 1.0),
      1.1 + Math.random() * 1.8
    );
  }
}

function _updateDebrisChips(dt, centerPos, charging) {
  if (!_dbChipMesh || !_dbChips.length) return;
  let dirty = false;
  for (let i = 0; i < _dbChips.length; i++) {
    const c = _dbChips[i];
    if (!c.active) continue;
    dirty = true;
    c.age += dt;
    if (c.age >= c.life) {
      c.active = false;
      _dbDummy.position.set(0, -999, 0);
      _dbDummy.scale.setScalar(0);
      _dbDummy.updateMatrix();
      _dbChipMesh.setMatrixAt(i, _dbDummy.matrix);
      continue;
    }
    const u = c.age / c.life;
    if (c.mode === 'intake' && charging && centerPos) {
      // Spiral smoothly inward toward the accumulating ball
      const dx = centerPos.x - c.px;
      const dy = centerPos.y - c.py;
      const dz = centerPos.z - c.pz;
      const dist = Math.hypot(dx, dy, dz) || 0.01;
      const pullSpd = 12.0 + u * 22.0;
      const tx = -dz / dist, tz = dx / dist;
      const swirl = Math.min(6.0, dist * 1.4);
      c.px += ((dx / dist) * pullSpd + tx * swirl) * dt;
      c.py += ((dy / dist) * pullSpd) * dt;
      c.pz += ((dz / dist) * pullSpd + tz * swirl) * dt;
      if (dist < Math.max(0.45, debrisBallState.diameter * 0.42)) {
        c.active = false;
        _dbDummy.position.set(0, -999, 0);
        _dbDummy.scale.setScalar(0);
        _dbDummy.updateMatrix();
        _dbChipMesh.setMatrixAt(i, _dbDummy.matrix);
        continue;
      }
    } else {
      c.vy -= 14.5 * dt;
      c.px += c.vx * dt;
      c.py += c.vy * dt;
      c.pz += c.vz * dt;
      const gy = typeof heightAt === 'function' ? heightAt(c.px, c.pz) : 0;
      if (c.py < gy + 0.06) {
        c.py = gy + 0.06;
        c.vy = Math.abs(c.vy) * 0.25;
        c.vx *= 0.65;
        c.vz *= 0.65;
      }
    }
    c.rx += c.vrx * dt;
    c.ry += c.vry * dt;
    c.rz += c.vrz * dt;
    const fade = u < 0.65 ? 1.0 : Math.max(0, 1 - (u - 0.65) / 0.35);
    _dbDummy.position.set(c.px, c.py, c.pz);
    _dbDummy.rotation.set(c.rx, c.ry, c.rz);
    _dbDummy.scale.setScalar(c.scale * fade);
    _dbDummy.updateMatrix();
    _dbChipMesh.setMatrixAt(i, _dbDummy.matrix);
  }
  if (dirty) _dbChipMesh.instanceMatrix.needsUpdate = true;
}

// ---------- Capped 32-body Ring Buffer for Newly Spawned Rubble/Shrapnel ----------
function _disposeRubbleEntry(entry) {
  if (!entry || entry.disposed) return;
  entry.disposed = true;
  if (entry.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.removeBody) {
    try { PHYS_WORLD.removeBody(entry.body); } catch (_) {}
  }
  if (entry.mesh) {
    if (typeof scene !== 'undefined' && scene && scene.remove) scene.remove(entry.mesh);
    if (entry.mesh.geometry && entry.mesh.geometry.dispose) entry.mesh.geometry.dispose();
    if (entry.mesh.material && entry.mesh.material.dispose) entry.mesh.material.dispose();
  }
  entry.body = null;
  entry.mesh = null;
}

// Decorative debris-ball rubble pebble spawning removed — detonations shatter real structural
// members via STRUCTURAL_ASSEMBLIES.applyImpactToComponent or emit dust/smoke bursts only.
function _updateDebrisRubbleRing(dt) {
  const ring = debrisBallState.rubbleRing;
  if (!ring.length) return;
  for (let i = ring.length - 1; i >= 0; i--) {
    const r = ring[i];
    if (!r || r.disposed) { ring.splice(i, 1); continue; }
    r.age += dt;
    if (r.age >= r.lingerSec + r.fadeSec) {
      _disposeRubbleEntry(r);
      ring.splice(i, 1);
    }
  }
}

// ---------- Init / State Queries / Reset ----------
function initDebrisBall() {
  if (typeof scene !== 'undefined' && scene) {
    if (!_dbChargeVis || !_dbChargeVis.group || _dbChargeVis.group.parent !== scene) {
      _dbChargeVis = _createDebrisBallVisual();
    }
    if (_dbFlightVisPool.length === 0) {
      _dbFlightVisPool.push(_createDebrisBallVisual());
      _dbFlightVisPool.push(_createDebrisBallVisual());
    } else {
      for (let i = 0; i < _dbFlightVisPool.length; i++) {
        if (!_dbFlightVisPool[i] || !_dbFlightVisPool[i].group || _dbFlightVisPool[i].group.parent !== scene) {
          _dbFlightVisPool[i] = _createDebrisBallVisual();
        }
      }
    }
  }
  _initDebrisChipPool();
}

function isDebrisBallCharging() {
  return !!debrisBallState.charging;
}

function getDebrisBallState() {
  return {
    equipped: !!debrisBallState.equipped,
    charging: !!debrisBallState.charging,
    mod: debrisBallState.mod || (typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst'),
    chargeT: debrisBallState.chargeT,
    chargeFrac: debrisBallState.chargeFrac,
    diameter: debrisBallState.diameter,
    maxDiameter: debrisBallState.maxDiameter,
    mass: debrisBallState.mass,
    maxMass: debrisBallState.maxMass,
    attachedCount: debrisBallState.attachedProps.length,
    structPulledCount: debrisBallState.structPulledCount,
    activeFlights: debrisBallState.flights.length,
    activeRubbleBodies: debrisBallState.rubbleRing.length,
  };
}

function _releaseAttachedProps(attachedList, centerPos, baseVel, scatterSpeed) {
  if (!attachedList || !attachedList.length) return;
  for (let i = 0; i < attachedList.length; i++) {
    const a = attachedList[i];
    if (!a || !a.body) continue;
    if (a.rec && a.rec.dead) continue;
    const b = a.body;
    b.type = CANNON.Body.DYNAMIC;
    b.collisionFilterMask = (a.savedMask !== undefined && a.savedMask !== 0) ? a.savedMask : -1;
    b.allowSleep = true;
    if (b.wakeUp) b.wakeUp();
    // Scatter outward from impact/cancel center — existing world props stay displaced forever!
    const dx = b.position.x - centerPos.x;
    const dy = b.position.y - centerPos.y;
    const dz = b.position.z - centerPos.z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    const sp = scatterSpeed || 9.0;
    const bvx = (baseVel ? baseVel.x * 0.45 : 0) + (dx / dl) * sp + (Math.random() - 0.5) * 3.5;
    const bvy = Math.max(2.2, (baseVel ? baseVel.y * 0.35 : 0) + (dy / dl) * sp * 0.6 + 3.0);
    const bvz = (baseVel ? baseVel.z * 0.45 : 0) + (dz / dl) * sp + (Math.random() - 0.5) * 3.5;
    const cl = (v) => (Number.isFinite(v) ? Math.max(-44, Math.min(44, v)) : 0);
    b.velocity.set(cl(bvx), cl(bvy), cl(bvz));
    b.angularVelocity.set(
      (Math.random() - 0.5) * 8,
      (Math.random() - 0.5) * 8,
      (Math.random() - 0.5) * 8
    );
    if (a.rec && typeof writeInstanceMatrix === 'function' && a.kind === 'prop') {
      writeInstanceMatrix(a.rec);
    }
  }
  attachedList.length = 0;
}

function _computeBallHoverPos(diameter, out) {
  const dst = out || new THREE.Vector3();
  if (typeof camera !== 'undefined' && camera) {
    camera.getWorldPosition(_dbCamP);
    camera.getWorldDirection(_dbCamD);
    _dbCamR.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _dbCamU.set(0, 1, 0).applyQuaternion(camera.quaternion);
  } else {
    _dbCamP.set(0, 1.7, 0);
    _dbCamD.set(0, 0, -1);
    _dbCamR.set(1, 0, 0);
    _dbCamU.set(0, 1, 0);
  }
  const R = Math.max(0.35, diameter * 0.5);
  // Floats clearly above & ahead of the raised right index finger without blocking center reticle
  const fwd = 2.05 + R * 1.85;
  const up = 0.58 + R * 1.15;
  const right = Math.max(0.06, 0.34 - Math.min(0.28, R * 0.04));
  dst.copy(_dbCamP)
    .addScaledVector(_dbCamD, fwd)
    .addScaledVector(_dbCamU, up)
    .addScaledVector(_dbCamR, right);
  const gy = typeof heightAt === 'function' ? heightAt(dst.x, dst.z) : 0;
  if (dst.y < gy + R + 0.35) dst.y = gy + R + 0.35;
  return dst;
}

function setDebrisBallEquipped(on) {
  const want = !!on;
  if (!want && debrisBallState.charging) {
    // Switching off slot while charging gracefully releases the ball at current size
    releaseDebrisBall();
  }
  debrisBallState.equipped = want;
}

function resetDebrisBall() {
  if (debrisBallState.charging) {
    _computeBallHoverPos(debrisBallState.diameter || 1, _dbV0);
    _releaseAttachedProps(debrisBallState.attachedProps, _dbV0, null, 4.0);
  }
  debrisBallState.equipped = false;
  debrisBallState.charging = false;
  debrisBallState.chargeT = 0;
  debrisBallState.chargeFrac = 0;
  debrisBallState.energyDepletedT = 0;
  debrisBallState.mass = 0;
  debrisBallState.bonusMass = 0;
  debrisBallState.diameter = 0.9;
  debrisBallState.structPulledCount = 0;
  if (_dbChargeVis) _dbChargeVis.group.visible = false;
  for (let i = 0; i < debrisBallState.flights.length; i++) {
    const fl = debrisBallState.flights[i];
    _releaseAttachedProps(fl.attachedProps, fl.pos, null, 4.0);
    if (fl.vis) { fl.vis.group.visible = false; fl.vis.inUse = false; }
  }
  debrisBallState.flights.length = 0;
  while (debrisBallState.rubbleRing.length > 0) {
    _disposeRubbleEntry(debrisBallState.rubbleRing.pop());
  }
  for (let i = 0; i < _dbChips.length; i++) {
    _dbChips[i].active = false;
    if (_dbChipMesh) {
      _dbDummy.position.set(0, -999, 0);
      _dbDummy.scale.setScalar(0);
      _dbDummy.updateMatrix();
      _dbChipMesh.setMatrixAt(i, _dbDummy.matrix);
    }
  }
  if (_dbChipMesh) _dbChipMesh.instanceMatrix.needsUpdate = true;
}

// ---------- Start / Pull Props / Pull Lv 21+ Structural Chunks ----------
function startDebrisBallCharge() {
  const unlocked = typeof skillUnlocked === 'function'
    ? skillUnlocked('debrisBall')
    : (typeof prog !== 'undefined' && prog.level >= 18);
  if (!unlocked) {
    if (typeof denySkill === 'function') denySkill('debrisBall');
    else if (typeof audioDenied === 'function') audioDenied();
    return false;
  }
  if (debrisBallState.charging) return true;
  const cfg = _dbCfg();
  const maxE = typeof tkEnergyMax === 'function' ? tkEnergyMax() : 100;
  if (tk.energy < maxE * (cfg.minStartEnergyFrac || 0.04)) {
    if (typeof audioDenied === 'function') audioDenied();
    if (typeof uiToast === 'function') uiToast('LOW TK ENERGY', 'recover energy to form debris ball');
    return false;
  }

  initDebrisBall();
  const mod = typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst';
  const lv = typeof prog !== 'undefined' ? prog.level : 18;
  debrisBallState.equipped = true;
  debrisBallState.charging = true;
  debrisBallState.mod = mod;
  debrisBallState.chargeT = 0;
  debrisBallState.chargeFrac = 0;
  debrisBallState.energyDepletedT = 0;
  debrisBallState.bonusMass = 0;
  debrisBallState.pullScanCd = 0.06;
  debrisBallState.structScanCd = 0.45;
  debrisBallState.structPulledCount = 0;
  debrisBallState.maxDiameter = typeof tkDebrisBallMaxDiameter === 'function'
    ? tkDebrisBallMaxDiameter(lv, mod) : 4.0;
  debrisBallState.maxMass = typeof tkDebrisBallMaxMass === 'function'
    ? tkDebrisBallMaxMass(lv, mod) : 4000;
  debrisBallState.mass = cfg.seedMass || 45;
  debrisBallState.diameter = 0.85 * (_dbModSpec(mod).radiusMult || 1.0);
  debrisBallState.attachedProps.length = 0;
  tk.lastUseT = nowSec();
  if (typeof audioGrab === 'function') audioGrab(220);
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return true;
}

function _isBodyAlreadyAttached(body) {
  for (let i = 0; i < debrisBallState.attachedProps.length; i++) {
    if (debrisBallState.attachedProps[i].body === body) return true;
  }
  for (let i = 0; i < debrisBallState.flights.length; i++) {
    const fl = debrisBallState.flights[i];
    for (let j = 0; j < fl.attachedProps.length; j++) {
      if (fl.attachedProps[j].body === body) return true;
    }
  }
  return false;
}

function _attachWorldPropToBall(kind, rec, body, massVal, centerPos) {
  const cfg = _dbCfg();
  if (!body || debrisBallState.attachedProps.length >= (cfg.maxAttachedProps || 12)) return false;
  if (_isBodyAlreadyAttached(body)) return false;
  const savedMask = body.collisionFilterMask;
  body.type = CANNON.Body.KINEMATIC;
  body.collisionFilterMask = 0;
  body.allowSleep = false;
  body.velocity.set(0, 0, 0);
  body.angularVelocity.set(0, 0, 0);
  // Random unit direction on sphere shell so props visibly stud the rotating surface
  const theta = Math.random() * Math.PI * 2;
  const z = Math.random() * 2 - 1;
  const rXY = Math.sqrt(Math.max(0, 1 - z * z));
  debrisBallState.attachedProps.push({
    kind,
    rec,
    body,
    savedMask,
    mass: Math.max(2, massVal || 12),
    ox: Math.cos(theta) * rXY,
    oy: z,
    oz: Math.sin(theta) * rXY,
    pullFrac: 0,
    startX: body.position.x,
    startY: body.position.y,
    startZ: body.position.z,
  });
  // Absorbing real props adds tangible mass bonus (always clamped by maxMass)
  debrisBallState.bonusMass += Math.min(1800, Math.max(18, (massVal || 12) * 1.4));
  return true;
}

function _scanAndPullNearbyDebris(centerPos) {
  const cfg = _dbCfg();
  const R = Math.max(0.5, debrisBallState.diameter * 0.5);
  const scanRad = Math.min(34, 10 + R * 3.8);
  const maxAttach = cfg.maxAttachedProps || 12;

  // 1) Wake nearby lazy topple clusters so crates/barrels peel inward
  if (typeof toppleClusters !== 'undefined' && Array.isArray(toppleClusters)) {
    for (let i = 0; i < toppleClusters.length; i++) {
      const cl = toppleClusters[i];
      if (!cl || cl.active) continue;
      const d = Math.hypot(cl.x - centerPos.x, cl.z - centerPos.z);
      if (d <= scanRad * 0.85 && typeof activateToppleCluster === 'function') {
        activateToppleCluster(cl);
        break; // max 1 cluster per tick for smooth framerate
      }
    }
  }

  // 2) Pull nearby loose props (propBodies) inward; attach closest ones to rotating shell
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    let pulled = 0;
    for (let i = 0; i < propBodies.length && pulled < 6; i++) {
      const rec = propBodies[i];
      if (!rec || rec.dead || !rec.body) continue;
      if (tk.held && tk.held.rec === rec) continue;
      if (typeof invIsHeldProp === 'function' && invIsHeldProp(rec)) continue;
      if (_isBodyAlreadyAttached(rec.body)) continue;
      const bp = rec.body.position;
      const dx = centerPos.x - bp.x;
      const dy = centerPos.y - bp.y;
      const dz = centerPos.z - bp.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > scanRad || dist < 0.1) continue;
      const pm = rec.mass || rec.body.mass || 8;
      if (pm > Math.max(450, debrisBallState.maxMass * 0.25)) continue;

      if (debrisBallState.attachedProps.length < maxAttach && dist < R * 3.2 + 5.5) {
        _attachWorldPropToBall('prop', rec, rec.body, pm, centerPos);
        pulled++;
      } else {
        // Gently yank loose props toward the growing vortex
        rec.body.wakeUp && rec.body.wakeUp();
        const f = Math.min(18, 6.5 + debrisBallState.chargeFrac * 12) / dist;
        rec.body.velocity.x += dx * f * 0.35;
        rec.body.velocity.y += (dy * f + 2.6) * 0.35;
        rec.body.velocity.z += dz * f * 0.35;
        pulled++;
      }
    }
  }

  // 3) At massive high-level charge (>= 6,000 kg), pull nearby cars into the debris mass!
  if (debrisBallState.mass >= 6000 && debrisBallState.attachedProps.length < maxAttach &&
      typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || !c.body || _isBodyAlreadyAttached(c.body)) continue;
      const bp = c.body.position;
      const dist = Math.hypot(centerPos.x - bp.x, centerPos.y - bp.y, centerPos.z - bp.z);
      if (dist < Math.min(24, R * 2.8 + 6)) {
        _attachWorldPropToBall('car', c, c.body, c.mass || 1350, centerPos);
        break;
      }
    }
  }
}

function _scanAndPullStructuralChunks(centerPos) {
  // Strictly enforce Lv 21 structural building-chunk gate!
  const structOk = typeof tkStructuralUnlocked === 'function'
    ? tkStructuralUnlocked()
    : (typeof prog !== 'undefined' && prog.level >= 21);
  if (!structOk) return false;

  const R = Math.max(0.6, debrisBallState.diameter * 0.5);
  const reach = Math.min(36, 12 + R * 3.2);

  // 1) Modular city buildings (STRUCTURAL_ASSEMBLIES)
  const hasStructAsms = typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
    STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0;
  if (hasStructAsms) {
    const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
    for (let a = 0; a < asms.length; a++) {
      const asm = asms[a];
      if (!asm || !asm.building || !asm.components || asm.collapsed) continue;
      const b = asm.building;
      const bDist = Math.hypot(b.x - centerPos.x, b.z - centerPos.z);
      if (bDist > reach + Math.max(b.w || 10, b.d || 10) * 0.65) continue;

      let bestComp = null, bestD = reach;
      for (let ci = 0; ci < asm.components.length; ci++) {
        const comp = asm.components[ci];
        if (!comp || comp.state !== 'supported' || !comp.pos) continue;
        const d = Math.hypot(comp.pos.x - centerPos.x, comp.pos.y - centerPos.y, comp.pos.z - centerPos.z);
        if (d < bestD) { bestD = d; bestComp = comp; }
      }
      if (bestComp && STRUCTURAL_ASSEMBLIES.ripComponent) {
        _dbV1.copy(bestComp.pos);
        _dbV2.subVectors(centerPos, _dbV1).normalize();
        const ripped = STRUCTURAL_ASSEMBLIES.ripComponent(bestComp, _dbV1, _dbV2);
        if (ripped && ripped.body) {
          // Pull ripped structural block straight toward the ball
          ripped.body.velocity.set(_dbV2.x * 16, _dbV2.y * 16 + 3.5, _dbV2.z * 16);
          debrisBallState.structPulledCount++;
          debrisBallState.bonusMass += Math.min(2600, Math.max(180, (bestComp.mass || 320) * 1.6));
          _spawnVisualChipBurst(_dbV1.x, _dbV1.y, _dbV1.z, 8, 5, 13, 1.3);
          if (typeof audioRubbleCollapse === 'function') audioRubbleCollapse(bestD);
          return true;
        }
      }
    }
  }

  // 2) Legacy block buildings (env_buildings.js)
  if (typeof buildings !== 'undefined' && Array.isArray(buildings)) {
    for (let i = 0; i < buildings.length; i++) {
      const rec = buildings[i];
      if (!rec || !rec.blocks) continue;
      const dB = Math.hypot(rec.x - centerPos.x, rec.z - centerPos.z);
      if (dB > reach + 12) continue;
      for (let j = 0; j < rec.blocks.length; j++) {
        const bl = rec.blocks[j];
        if (!bl || bl.state !== 'static') continue;
        const d = Math.hypot(bl.x - centerPos.x, bl.y - centerPos.y, bl.z - centerPos.z);
        if (d < reach && typeof activateBuildingBlock === 'function') {
          const dx = (centerPos.x - bl.x) / (d || 1);
          const dy = (centerPos.y - bl.y) / (d || 1);
          const dz = (centerPos.z - bl.z) / (d || 1);
          activateBuildingBlock(bl, dx, dy + 0.25, dz, 15);
          debrisBallState.structPulledCount++;
          debrisBallState.bonusMass += Math.min(1800, Math.max(140, (bl.mass || 200) * 1.5));
          _spawnVisualChipBurst(bl.x, bl.y, bl.z, 8, 5, 13, 1.25);
          return true;
        }
      }
    }
  }

  // 3) Voronoi-fracturable Master Planner buildings (fallback only when STRUCTURAL_ASSEMBLIES is inactive)
  if (!hasStructAsms &&
      typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.fractureBuildingAt &&
      typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && Array.isArray(MASTER_PLANNER.parcels)) {
    for (let i = 0; i < MASTER_PLANNER.parcels.length; i++) {
      const p = MASTER_PLANNER.parcels[i];
      const b = (p && p.building) ? p.building : p;
      if (!b || !b.w || !b.d || !b.h) continue;
      const dx = centerPos.x - b.x, dz = centerPos.z - b.z;
      const halfSpan = Math.hypot(b.w * 0.5, b.d * 0.5);
      const dist = Math.hypot(dx, dz) - halfSpan;
      if (dist > reach) continue;
      const lenXZ = Math.hypot(dx, dz) || 1;
      const nx = dx / lenXZ, nz = dz / lenXZ;
      const gy = typeof heightAt === 'function' ? heightAt(b.x, b.z) : 0;
      const hitPt = _dbV1.set(
        b.x + nx * Math.min(b.w, b.d) * 0.48,
        Math.max(gy + 1.8, Math.min(gy + b.h - 1.5, centerPos.y)),
        b.z + nz * Math.min(b.w, b.d) * 0.48
      );
      const hitNorm = _dbV2.set(nx, 0, nz);
      const res = VORONOI_FRACTURE.fractureBuildingAt(b, hitPt, hitNorm, hitNorm, 14, { singleTear: true });
      if (res) {
        debrisBallState.structPulledCount++;
        debrisBallState.bonusMass += 420;
        _spawnVisualChipBurst(hitPt.x, hitPt.y, hitPt.z, 10, 6, 15, 1.35);
        return true;
      }
    }
  }
  return false;
}

// ---------- Launch (Release Anytime — Zero Camera/Reticle Tug) ----------
function releaseDebrisBall() {
  if (!debrisBallState.charging) return false;
  const cfg = _dbCfg();
  const mod = debrisBallState.mod || 'burst';
  const spec = _dbModSpec(mod);
  const lv = typeof prog !== 'undefined' ? prog.level : 18;

  const startPos = _computeBallHoverPos(debrisBallState.diameter, new THREE.Vector3());
  // Launch strictly along player's current reticle aim direction (ZERO camera/reticle aim-assist tug)
  const dir = new THREE.Vector3(0, 0, -1);
  if (typeof camera !== 'undefined' && camera) {
    camera.getWorldDirection(dir);
  }
  if (!Number.isFinite(dir.x) || !Number.isFinite(dir.y) || !Number.isFinite(dir.z) || dir.lengthSq() < 1e-6) {
    dir.set(0, 0, -1);
  } else {
    dir.normalize();
  }

  const cf = Math.max(0, Math.min(1, debrisBallState.chargeFrac));
  const lvBoost = Math.min(1, Math.max(0, (lv - 18) / 32));
  const speed = (cfg.launchSpeedBase + (cfg.launchSpeedMax - cfg.launchSpeedBase) * (cf * 0.68 + lvBoost * 0.32)) * (spec.speedMult || 1.0);
  const vel = dir.clone().multiplyScalar(speed);
  vel.y += 1.2 + cf * 1.4; // subtle natural upward arc so heavy balls carry across city blocks

  // Acquire a reusable composite visual from the 2-slot flight pool
  let vis = null;
  for (let i = 0; i < _dbFlightVisPool.length; i++) {
    if (!_dbFlightVisPool[i].inUse) { vis = _dbFlightVisPool[i]; break; }
  }
  if (!vis && debrisBallState.flights.length > 0) {
    // Recycle oldest flight gracefully if >2 simultaneous
    const old = debrisBallState.flights.shift();
    _detonateDebrisBall(old, old.pos, new THREE.Vector3(0, 1, 0));
    vis = old.vis;
  }
  if (vis) vis.inUse = true;

  const penBase = spec.penetrationsBase || 0;
  // Heavy Mass: punches through cover, walls & 2-3 buildings at high charge/level; Burst: 0 (pops on first hit)
  const penetrationsLeft = mod === 'heavy'
    ? Math.min(5, penBase + Math.floor(cf * 2.2) + (lv >= 35 ? 1 : 0))
    : 0;

  const flight = {
    pos: startPos.clone(),
    prevPos: startPos.clone(),
    vel,
    dir: dir.clone(),
    diameter: debrisBallState.diameter,
    mass: debrisBallState.mass,
    chargeFrac: cf,
    mod,
    level: lv,
    age: 0,
    maxAge: cfg.maxFlightSec || 6.5,
    spinAngle: debrisBallState.spinAngle,
    penetrationsLeft,
    hitBuildings: new Set(),
    hitEnemies: new Set(),
    hitCars: new Set(),
    toppledCount: 0,
    attachedProps: debrisBallState.attachedProps.slice(),
    vis,
    done: false,
  };

  // Clear charging state cleanly
  debrisBallState.attachedProps.length = 0;
  debrisBallState.charging = false;
  debrisBallState.chargeT = 0;
  debrisBallState.chargeFrac = 0;
  debrisBallState.energyDepletedT = 0;
  if (_dbChargeVis) _dbChargeVis.group.visible = false;

  debrisBallState.flights.push(flight);
  tk.lastUseT = nowSec();

  // Calm forward pointing flick on the right hand + audio whoosh
  if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('debris_ball_release', 0.72 + cf * 0.45);
  if (typeof audioDebrisBallRelease === 'function') audioDebrisBallRelease(cf, mod);
  if (typeof shakeCamera === 'function') shakeCamera(0.04 + cf * 0.08);
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return flight;
}

// ---------- Impact, Building Toppling & Detonation ----------
function _applyDebrisBallBuildingHit(fl, buildingObj, kind, hitPt, hitNorm) {
  const spec = _dbModSpec(fl.mod);
  const spd = fl.vel.length();
  const momentum = fl.mass * spd;
  const isHeavy = fl.mod === 'heavy';
  const pushDir = fl.vel.clone();
  pushDir.y = 0;
  if (pushDir.lengthSq() < 1e-4) pushDir.copy(fl.dir);
  pushDir.y = 0;
  if (pushDir.lengthSq() < 1e-4) pushDir.set(1, 0, 0);
  pushDir.normalize();

  const canTopple = momentum >= (spec.toppleMomentumMin || 36000) || (isHeavy && fl.mass >= 2800 && spd >= 14);
  let toppled = false;

  if (kind === 'struct_asm' && buildingObj) {
    const asm = buildingObj;
    const b = asm.building;
    const gy = asm.gy || (typeof heightAt === 'function' ? heightAt(b.x, b.z) : 0);
    const clipLower = hitPt.y <= gy + (b.h || 14) * 0.62;
    if ((canTopple && (clipLower || fl.mass >= 8000)) && typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.toppleBuildingRoot && !asm.collapsed) {
      STRUCTURAL_ASSEMBLIES.toppleBuildingRoot(asm, pushDir, hitPt);
      toppled = true;
    } else if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' &&
               (STRUCTURAL_ASSEMBLIES.applyImpactToComponent || STRUCTURAL_ASSEMBLIES.damageComponent)) {
      const rad = Math.max(2.5, fl.diameter * 0.85);
      const impSpd = Math.max(12, spd * 1.05);
      const dmgAmt = 65 + Math.sqrt(fl.mass) * 3.2;
      const impVec = pushDir.clone().multiplyScalar(Math.min(45, spd * 1.1));
      for (let ci = 0; ci < asm.components.length; ci++) {
        const comp = asm.components[ci];
        if (!comp || comp.state === 'broken' || !comp.pos) continue;
        if (comp.pos.distanceTo(hitPt) <= rad) {
          if (STRUCTURAL_ASSEMBLIES.applyImpactToComponent) {
            STRUCTURAL_ASSEMBLIES.applyImpactToComponent(comp, impSpd, fl.mass, hitPt, pushDir, { isTkThrown: true });
          } else {
            STRUCTURAL_ASSEMBLIES.damageComponent(comp, dmgAmt, impVec, hitPt);
          }
        }
      }
      if (asm.collapsed) toppled = true;
    }
  } else if (kind === 'voronoi' && buildingObj) {
    const b = buildingObj;
    if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.fractureBuildingAt) {
      const impStr = Math.min(48, 16 + Math.sqrt(fl.mass) * 0.25);
      VORONOI_FRACTURE.fractureBuildingAt(b, hitPt, hitNorm || pushDir.clone().negate(), pushDir, impStr, { bypassCooldown: true });
      if (canTopple) {
        // Carve secondary lower-support breach on exit face to drive structural collapse/tilt
        const gy = typeof heightAt === 'function' ? heightAt(b.x, b.z) : 0;
        const exitPt = _dbV3.set(
          b.x + pushDir.x * Math.min(b.w || 10, b.d || 10) * 0.42,
          Math.max(gy + 1.8, hitPt.y - 1.0),
          b.z + pushDir.z * Math.min(b.w || 10, b.d || 10) * 0.42
        );
        VORONOI_FRACTURE.fractureBuildingAt(b, exitPt, pushDir, pushDir, impStr * 1.15, { bypassCooldown: true });
        toppled = true;
      }
    }
  } else if (kind === 'env_building' && buildingObj) {
    const rec = buildingObj;
    const rad = Math.max(2.6, fl.diameter * 0.9);
    const dmgImp = Math.max(30, Math.sqrt(fl.mass) * 1.8);
    if (rec.blocks) {
      let broke = 0;
      for (let j = 0; j < rec.blocks.length; j++) {
        const bl = rec.blocks[j];
        if (!bl || bl.state === 'dead') continue;
        const d = Math.hypot(bl.x - hitPt.x, bl.y - hitPt.y, bl.z - hitPt.z);
        if (d <= rad || (canTopple && bl.y <= (rec.gy || 0) + 5.5 && d <= rad * 1.55)) {
          if (typeof hitBuildingBlock === 'function') hitBuildingBlock(bl, dmgImp, hitPt);
          else if (typeof activateBuildingBlock === 'function') activateBuildingBlock(bl, pushDir.x, 0.25, pushDir.z, Math.min(28, spd * 0.8));
          broke++;
        }
      }
      if (broke >= 2 && typeof updateBuildingSupport === 'function') {
        updateBuildingSupport(rec);
        toppled = true;
      }
    }
  }

  if (toppled) {
    fl.toppledCount++;
    debrisBallState.lastToppledBuildings = fl.toppledCount;
    if (typeof awardTkXp === 'function') awardTkXp(25);
  }
  return toppled;
}

function _detonateDebrisBall(fl, hitPt, hitNorm) {
  if (!fl || fl.done) return;
  fl.done = true;
  if (fl.vis) { fl.vis.group.visible = false; fl.vis.inUse = false; }

  const spec = _dbModSpec(fl.mod);
  const isHeavy = fl.mod === 'heavy';
  const R = Math.max(0.45, fl.diameter * 0.5);
  const novaR = Math.min(34, Math.max(3.6, R * (spec.novaRadiusMult || 3.0)));
  const massFactor = Math.sqrt(Math.max(40, fl.mass));
  const baseDmg = (34 + massFactor * 3.1) * (spec.novaDmgMult || 1.2);
  const spd = fl.vel.length();

  // 1) Release attached EXISTING world props cleanly — they stay displaced where they land!
  _releaseAttachedProps(fl.attachedProps, hitPt, fl.vel, isHeavy ? 11.5 : 17.5);

  // 2) Route nearby detonation impact into real modular structural members (zero fake pebbles)
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES.getAssemblies &&
      STRUCTURAL_ASSEMBLIES.applyImpactToComponent) {
    const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
    const blastRad = Math.min(5.5, Math.max(2.2, R * 1.6));
    const blastRad2 = blastRad * blastRad;
    let hitsApplied = 0;
    for (let ai = 0; ai < asms.length && hitsApplied < 4; ai++) {
      const asm = asms[ai];
      const b = asm && asm.building;
      if (!b || !asm.components) continue;
      const maxB = Math.hypot(b.w * 0.5, b.d * 0.5) + blastRad + 1.0;
      if (Math.abs(hitPt.x - b.x) > maxB || Math.abs(hitPt.z - b.z) > maxB) continue;
      for (let ci = 0; ci < asm.components.length && hitsApplied < 4; ci++) {
        const comp = asm.components[ci];
        if (!comp || comp.state === 'broken' || !comp.pos) continue;
        const ddx = comp.pos.x - hitPt.x, ddy = comp.pos.y - hitPt.y, ddz = comp.pos.z - hitPt.z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > blastRad2) continue;
        const d = Math.max(0.1, Math.sqrt(d2));
        _dbV3.set(ddx / d, Math.max(0.15, ddy / d), ddz / d).normalize();
        STRUCTURAL_ASSEMBLIES.applyImpactToComponent(
          comp,
          Math.max(10, spd * 0.85),
          fl.mass,
          hitPt,
          _dbV3,
          { isTkThrown: true }
        );
        hitsApplied++;
      }
    }
  }

  // 3) Visual physics-free dust/chip burst (0 physics bodies, fades in 1-3 s)
  _spawnVisualChipBurst(hitPt.x, hitPt.y + 0.35, hitPt.z, isHeavy ? 18 : 28, 7, isHeavy ? 18 : 26, Math.min(2.4, 0.9 + R * 0.25));
  if (typeof fxDebris === 'function') fxDebris(hitPt.x, hitPt.y, hitPt.z, 0x6f6960, Math.min(32, 12 + Math.round(R * 3)));
  if (typeof fxSparks === 'function') fxSparks(hitPt.x, hitPt.y + 0.3, hitPt.z);

  // 4) Crowd-control / blast damage to enemies, drones, sentries, vehicles, and loose props
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const en = enemies[i];
      if (!en || en.dead || !en.body || !en.body.position) continue;
      const ep = en.body.position;
      const dx = ep.x - hitPt.x, dy = ep.y - hitPt.y, dz = ep.z - hitPt.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > novaR) continue;
      const falloff = Math.max(0.22, 1 - d / novaR);
      const dmg = baseDmg * falloff;
      if (typeof damageEnemy === 'function') damageEnemy(en, dmg, hitPt, { x: dx / d, y: 0, z: dz / d });
      const len = Math.max(0.4, Math.hypot(dx, dz));
      const kb = Math.min(22, (isHeavy ? 10 : 16) * falloff + fl.chargeFrac * 6);
      en.kbx = (en.kbx || 0) + (dx / len) * kb;
      en.kbz = (en.kbz || 0) + (dz / len) * kb;
      en.vy = Math.max(en.vy || 0, 4.5 + falloff * 5.5);
      if (typeof uiHitMarker === 'function') uiHitMarker();
    }
  }
  if (typeof drones !== 'undefined' && Array.isArray(drones)) {
    for (let i = 0; i < drones.length; i++) {
      const dr = drones[i];
      if (!dr || !dr.body || (typeof droneAlive === 'function' && !droneAlive(dr))) continue;
      const dp = dr.body.position;
      const d = Math.hypot(dp.x - hitPt.x, dp.y - hitPt.y, dp.z - hitPt.z);
      if (d <= novaR && typeof damageDrone === 'function') {
        damageDrone(dr, baseDmg * Math.max(0.3, 1 - d / novaR));
      }
    }
  }
  if (typeof sentries !== 'undefined' && Array.isArray(sentries)) {
    for (let i = 0; i < sentries.length; i++) {
      const st = sentries[i];
      if (!st || st.dead || !st.pos) continue;
      const d = Math.hypot(st.pos.x - hitPt.x, st.pos.y - hitPt.y, st.pos.z - hitPt.z);
      if (d <= novaR && typeof damageSentry === 'function') {
        damageSentry(st, baseDmg * Math.max(0.3, 1 - d / novaR));
      }
    }
  }
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || !c.body || !c.body.position) continue;
      const cp = c.body.position;
      const dx = cp.x - hitPt.x, dz = cp.z - hitPt.z;
      const d = Math.hypot(dx, cp.y - hitPt.y, dz);
      if (d > novaR * 1.15) continue;
      const falloff = Math.max(0.25, 1 - d / (novaR * 1.15));
      const len = Math.max(0.5, Math.hypot(dx, dz));
      const push = Math.min(26, (7 + massFactor * 0.14) * falloff);
      c.body.wakeUp && c.body.wakeUp();
      c.body.velocity.x += (dx / len) * push + fl.vel.x * 0.25 * falloff;
      c.body.velocity.y += Math.min(12, 3.5 + push * 0.32);
      c.body.velocity.z += (dz / len) * push + fl.vel.z * 0.25 * falloff;
      c.body.angularVelocity.set((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4);
      if (typeof damageCar === 'function') damageCar(c, baseDmg * 0.9 * falloff, hitPt);
      if (fl.mass * spd >= 65000 && d < R + 4.5 && typeof explodeCar === 'function') explodeCar(c);
    }
  }
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const p = propBodies[i];
      if (!p || p.dead || !p.body || !p.body.position) continue;
      const bp = p.body.position;
      const dx = bp.x - hitPt.x, dy = bp.y - hitPt.y, dz = bp.z - hitPt.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > novaR || d < 0.05) continue;
      const falloff = 1 - d / novaR;
      const kick = Math.min(24, (8 + fl.chargeFrac * 14) * falloff);
      p.body.wakeUp && p.body.wakeUp();
      p.body.velocity.x += (dx / d) * kick;
      p.body.velocity.y += Math.max(2.0, (dy / d) * kick + 3.5 * falloff);
      p.body.velocity.z += (dz / d) * kick;
    }
  }
  if (typeof notifyHeavyImpactAt === 'function') {
    notifyHeavyImpactAt(hitPt, fl.mass * Math.max(12, spd), fl.mass, Math.max(12, spd), {
      radius: novaR,
      explosive: fl.mass * spd >= 25000,
      dir: fl.vel,
    });
  }

  // 5) Radial structural shockwave onto nearby buildings (mutually exclusive: never spawn
  //    static Voronoi void chambers on top of modular STRUCTURAL_ASSEMBLIES buildings)
  const hasStructAsms = typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
    STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0;
  if (hasStructAsms && STRUCTURAL_ASSEMBLIES.applyRadialForce) {
    STRUCTURAL_ASSEMBLIES.applyRadialForce(hitPt.x, hitPt.y, hitPt.z, novaR, novaR, 'push', 0.05, null);
  } else if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE.applyRadialForce) {
    VORONOI_FRACTURE.applyRadialForce(hitPt.x, hitPt.y, hitPt.z, novaR, Math.min(44, 14 + massFactor * 0.16));
  }

  // 6) Audio boom + camera shake + Stealth Pass 1 distraction noise ring
  const distToPlayer = (typeof player !== 'undefined' && player && player.pos)
    ? Math.hypot(hitPt.x - player.pos.x, hitPt.y - player.pos.y, hitPt.z - player.pos.z)
    : 12;
  if (typeof audioDebrisBallImpact === 'function') {
    audioDebrisBallImpact(0.65 + fl.chargeFrac * 0.35, fl.mass, fl.mod, distToPlayer);
  } else if (typeof audioExplode === 'function') {
    audioExplode();
  }
  if (typeof shakeCamera === 'function') {
    const shk = Math.min(0.65, (0.14 + fl.chargeFrac * 0.38) * Math.max(0.2, 1 - distToPlayer / 75));
    shakeCamera(shk);
  }
  if (typeof emitStealthNoise === 'function') {
    emitStealthNoise(hitPt.x, hitPt.y, hitPt.z, Math.min(48, 18 + R * 4.5), 'debris_ball');
  }
}

function _stepDebrisBallFlight(fl, dt, time) {
  if (!fl || fl.done) return;
  const cfg = _dbCfg();
  const spec = _dbModSpec(fl.mod);
  const isHeavy = fl.mod === 'heavy';
  const R = Math.max(0.42, fl.diameter * 0.5);

  fl.age += dt;
  if (fl.age >= fl.maxAge) {
    _detonateDebrisBall(fl, fl.pos, new THREE.Vector3(0, 1, 0));
    return;
  }

  fl.prevPos.copy(fl.pos);
  fl.vel.y -= (cfg.gravity || 7.4) * (spec.gravityMult || 1.0) * dt;
  fl.pos.addScaledVector(fl.vel, dt);
  fl.spinAngle += dt * (2.6 + fl.vel.length() * 0.12);

  // Sync flying composite visual + attached world props
  if (fl.vis) {
    _syncDebrisBallVisual(fl.vis, fl.pos, fl.diameter, fl.mod, fl.spinAngle, fl.chargeFrac, time, false);
  }
  for (let i = 0; i < fl.attachedProps.length; i++) {
    const a = fl.attachedProps[i];
    if (!a || !a.body) continue;
    const ang = fl.spinAngle * 0.9;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const rx = a.ox * ca - a.oz * sa;
    const rz = a.ox * sa + a.oz * ca;
    a.body.position.set(fl.pos.x + rx * R * 0.88, fl.pos.y + a.oy * R * 0.88, fl.pos.z + rz * R * 0.88);
    if (a.rec && typeof writeInstanceMatrix === 'function' && a.kind === 'prop') writeInstanceMatrix(a.rec);
  }

  // Wake & scatter enemies, cars, and loose props swept by the moving sphere
  const spd = fl.vel.length();
  const directDmg = (28 + Math.sqrt(Math.max(40, fl.mass)) * 3.6) * (spec.novaDmgMult || 1.2);
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const en = enemies[i];
      if (!en || en.dead || !en.body || !en.body.position || fl.hitEnemies.has(en)) continue;
      const ep = en.body.position;
      if (Math.hypot(ep.x - fl.pos.x, ep.y - fl.pos.y, ep.z - fl.pos.z) <= R + 0.9) {
        fl.hitEnemies.add(en);
        if (typeof damageEnemy === 'function') damageEnemy(en, directDmg, fl.pos, fl.dir);
        const invS = 1 / Math.max(1, spd);
        const kb = Math.min(24, 9 + spd * 0.35);
        en.kbx = (en.kbx || 0) + fl.vel.x * invS * kb;
        en.kbz = (en.kbz || 0) + fl.vel.z * invS * kb;
        en.vy = Math.max(en.vy || 0, 5.5);
        if (typeof uiHitMarker === 'function') uiHitMarker();
        if (!isHeavy && fl.penetrationsLeft <= 0) {
          _detonateDebrisBall(fl, fl.pos, fl.dir.clone().negate());
          return;
        }
      }
    }
  }
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c || c.dead || !c.body || !c.body.position || fl.hitCars.has(c)) continue;
      const cp = c.body.position;
      if (Math.hypot(cp.x - fl.pos.x, cp.y - fl.pos.y, cp.z - fl.pos.z) <= R + 2.3) {
        fl.hitCars.add(c);
        c.body.wakeUp && c.body.wakeUp();
        c.body.velocity.set(
          Math.max(-35, Math.min(35, fl.vel.x * 0.82)),
          Math.min(14, 4.5 + fl.chargeFrac * 6),
          Math.max(-35, Math.min(35, fl.vel.z * 0.82))
        );
        c.body.angularVelocity.set((Math.random() - 0.5) * 5, (Math.random() - 0.5) * 5, (Math.random() - 0.5) * 5);
        if (typeof damageCar === 'function') damageCar(c, directDmg, fl.pos);
        if (fl.mass * spd >= 42000 && typeof explodeCar === 'function') explodeCar(c);
        if (!isHeavy && fl.penetrationsLeft <= 0) {
          _detonateDebrisBall(fl, fl.pos, fl.dir.clone().negate());
          return;
        }
      }
    }
  }

  // Check collisions against all 3 building systems:
  // 1) STRUCTURAL_ASSEMBLIES (modular city towers)
  let hitBuilding = null, hitKind = null, hitId = null;
  const hasStructAsms = typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
    STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0;
  if (hasStructAsms) {
    const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
    for (let a = 0; a < asms.length; a++) {
      const asm = asms[a];
      if (!asm || !asm.building || asm.collapsed) continue;
      const b = asm.building;
      const id = 'sa_' + (b.id !== undefined ? b.id : a);
      if (fl.hitBuildings.has(id)) continue;
      const gy = asm.gy || (typeof heightAt === 'function' ? heightAt(b.x, b.z) : 0);
      const hw = (b.w || 10) * 0.5 + R * 0.82;
      const hd = (b.d || 10) * 0.5 + R * 0.82;
      if (Math.abs(fl.pos.x - b.x) <= hw && Math.abs(fl.pos.z - b.z) <= hd &&
          fl.pos.y + R * 0.7 >= gy && fl.pos.y - R * 0.7 <= gy + (b.h || 14)) {
        hitBuilding = asm; hitKind = 'struct_asm'; hitId = id;
        break;
      }
    }
  }
  // 2) Master Planner / Voronoi buildings (fallback only when STRUCTURAL_ASSEMBLIES is inactive)
  if (!hitBuilding && !hasStructAsms &&
      typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && Array.isArray(MASTER_PLANNER.parcels)) {
    for (let i = 0; i < MASTER_PLANNER.parcels.length; i++) {
      const p = MASTER_PLANNER.parcels[i];
      const b = (p && p.building) ? p.building : p;
      if (!b || !b.w || !b.d || !b.h) continue;
      const id = 'mp_' + (b.id !== undefined ? b.id : i);
      if (fl.hitBuildings.has(id)) continue;
      const gy = typeof heightAt === 'function' ? heightAt(b.x, b.z) : 0;
      const hw = b.w * 0.5 + R * 0.82;
      const hd = b.d * 0.5 + R * 0.82;
      if (Math.abs(fl.pos.x - b.x) <= hw && Math.abs(fl.pos.z - b.z) <= hd &&
          fl.pos.y + R * 0.7 >= gy && fl.pos.y - R * 0.7 <= gy + (b.builtRoofY || b.h)) {
        hitBuilding = b; hitKind = 'voronoi'; hitId = id;
        break;
      }
    }
  }
  // 3) Legacy block buildings (env_buildings.js)
  if (!hitBuilding && typeof buildings !== 'undefined' && Array.isArray(buildings)) {
    for (let i = 0; i < buildings.length; i++) {
      const rec = buildings[i];
      if (!rec) continue;
      const id = 'eb_' + i;
      if (fl.hitBuildings.has(id)) continue;
      const gy = rec.gy || (typeof heightAt === 'function' ? heightAt(rec.x, rec.z) : 0);
      const hw = (rec.w || 8) * 0.5 + R * 0.82;
      const hd = (rec.d || 8) * 0.5 + R * 0.82;
      if (Math.abs(fl.pos.x - rec.x) <= hw && Math.abs(fl.pos.z - rec.z) <= hd &&
          fl.pos.y + R * 0.7 >= gy && fl.pos.y - R * 0.7 <= gy + (rec.h || 10)) {
        hitBuilding = rec; hitKind = 'env_building'; hitId = id;
        break;
      }
    }
  }

  if (hitBuilding) {
    fl.hitBuildings.add(hitId);
    const hitNorm = fl.vel.clone().normalize().negate();
    _applyDebrisBallBuildingHit(fl, hitBuilding, hitKind, fl.pos, hitNorm);

    if (isHeavy && fl.penetrationsLeft > 0 && spd > 9.5) {
      // Heavy Mass punches straight through walls & lower supports to topple 2-3 buildings!
      fl.penetrationsLeft--;
      fl.vel.multiplyScalar(0.80);
      fl.vel.y = Math.max(fl.vel.y, -1.2); // keep wrecking momentum forward across the block
      _spawnVisualChipBurst(fl.pos.x, fl.pos.y, fl.pos.z, 12, 6, 16, Math.min(2.0, 0.9 + R * 0.2));
      const distP = (typeof player !== 'undefined' && player && player.pos) ? fl.pos.distanceTo(player.pos) : 14;
      if (typeof audioDebrisBallImpact === 'function') audioDebrisBallImpact(0.75, fl.mass, fl.mod, distP);
      if (typeof shakeCamera === 'function') shakeCamera(0.24);
      if (typeof emitStealthNoise === 'function') emitStealthNoise(fl.pos.x, fl.pos.y, fl.pos.z, 36, 'debris_ball_breach');
      return;
    }
    _detonateDebrisBall(fl, fl.pos, hitNorm);
    return;
  }

  // Terrain impact
  const gy = typeof heightAt === 'function' ? heightAt(fl.pos.x, fl.pos.z) : 0;
  if (fl.pos.y - R * 0.72 <= gy) {
    fl.pos.y = gy + R * 0.72;
    const hSpd = Math.hypot(fl.vel.x, fl.vel.z);
    if (isHeavy && fl.penetrationsLeft > 0 && hSpd > 11.5 && fl.vel.y > -spd * 0.52) {
      // Heavy Mass skims/plows forward along the street so it can still clip lower building supports
      fl.penetrationsLeft--;
      fl.vel.y = Math.max(1.8, Math.abs(fl.vel.y) * 0.32);
      fl.vel.x *= 0.84;
      fl.vel.z *= 0.84;
      _spawnVisualChipBurst(fl.pos.x, gy + 0.25, fl.pos.z, 10, 5, 14, 1.15);
      const distP = (typeof player !== 'undefined' && player && player.pos) ? fl.pos.distanceTo(player.pos) : 14;
      if (typeof audioDebrisBallImpact === 'function') audioDebrisBallImpact(0.55, fl.mass * 0.6, fl.mod, distP);
      return;
    }
    _detonateDebrisBall(fl, fl.pos, new THREE.Vector3(0, 1, 0));
  }
}

// ---------- Per-frame Update ----------
function updateDebrisBall(dt, time) {
  initDebrisBall();
  const h = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
  const cfg = _dbCfg();
  const centerPos = _dbV0;

  if (debrisBallState.charging) {
    const lv = typeof prog !== 'undefined' ? prog.level : 18;
    const mod = typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : (debrisBallState.mod || 'burst');
    debrisBallState.mod = mod;
    const spec = _dbModSpec(mod);
    const fullDur = typeof tkDebrisBallChargeDuration === 'function'
      ? tkDebrisBallChargeDuration(lv) : 12.0;
    const maxDiam = typeof tkDebrisBallMaxDiameter === 'function'
      ? tkDebrisBallMaxDiameter(lv, mod) : 4.0;
    const maxMass = typeof tkDebrisBallMaxMass === 'function'
      ? tkDebrisBallMaxMass(lv, mod) : 4000;
    debrisBallState.maxDiameter = maxDiam;
    debrisBallState.maxMass = maxMass;

    // Drain TK energy continuously proportional to current charge fraction — natural energy cap!
    const drainRate = typeof tkDebrisBallDrainRate === 'function'
      ? tkDebrisBallDrainRate(debrisBallState.chargeFrac, lv) : 40;
    const cost = drainRate * h;
    const hasEnergy = tk.energy > 0.05;
    if (hasEnergy) {
      const availFrac = Math.min(1, tk.energy / Math.max(0.001, cost));
      tk.energy = Math.max(0, tk.energy - cost);
      tk.lastUseT = nowSec();
      // Advance slow unmistakable growth over 10-20s (strictly clamped at 1.0 — never infinite!)
      debrisBallState.chargeT = Math.min(fullDur, debrisBallState.chargeT + h * availFrac);
      debrisBallState.energyDepletedT = 0;
    } else {
      // Energy cap reached: ball stops growing and trembles briefly before releasing automatically
      debrisBallState.energyDepletedT += h;
      if (debrisBallState.energyDepletedT >= (cfg.energyOverloadGrace || 0.85)) {
        releaseDebrisBall();
        return;
      }
    }

    const cf = Math.max(0, Math.min(1, debrisBallState.chargeT / Math.max(1, fullDur)));
    debrisBallState.chargeFrac = cf;

    // Smooth nonlinear mass curve + absorbed prop/chunk bonus, strictly capped at maxMass
    const seedMass = cfg.seedMass || 45;
    const growthCurve = Math.pow(cf, 1.55);
    const rawMass = seedMass + (maxMass - seedMass) * growthCurve + debrisBallState.bonusMass;
    debrisBallState.mass = Math.min(maxMass, rawMass);

    // Compute visible diameter from accumulated mass & mod density (never exceeds maxDiam)
    const densityK = (cfg.massDensityK || 62.5) * (spec.massMult || 1.0);
    const massBaseDiam = Math.cbrt(Math.max(1, debrisBallState.mass) / Math.max(1, densityK));
    const minDiam = 0.85 * (spec.radiusMult || 1.0);
    debrisBallState.diameter = Math.max(minDiam, Math.min(maxDiam, massBaseDiam * (spec.radiusMult || 1.0)));

    debrisBallState.spinAngle += h * (1.25 + cf * 2.1);
    _computeBallHoverPos(debrisBallState.diameter, centerPos);
    _syncDebrisBallVisual(_dbChargeVis, centerPos, debrisBallState.diameter, mod, debrisBallState.spinAngle, cf, time, true);

    // Pull & orbit attached real world props onto the sphere surface
    const R = Math.max(0.4, debrisBallState.diameter * 0.5);
    for (let i = debrisBallState.attachedProps.length - 1; i >= 0; i--) {
      const a = debrisBallState.attachedProps[i];
      if (!a || !a.body || (a.rec && a.rec.dead)) { debrisBallState.attachedProps.splice(i, 1); continue; }
      a.pullFrac = Math.min(1, a.pullFrac + h * 2.4);
      const ang = debrisBallState.spinAngle * 0.85 + i * 0.7;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rx = a.ox * ca - a.oz * sa;
      const rz = a.ox * sa + a.oz * ca;
      const tx = centerPos.x + rx * R * 0.88;
      const ty = centerPos.y + a.oy * R * 0.88;
      const tz = centerPos.z + rz * R * 0.88;
      const pf = a.pullFrac * a.pullFrac * (3 - 2 * a.pullFrac);
      a.body.position.set(
        a.startX + (tx - a.startX) * pf,
        a.startY + (ty - a.startY) * pf,
        a.startZ + (tz - a.startZ) * pf
      );
      if (a.rec && typeof writeInstanceMatrix === 'function' && a.kind === 'prop') writeInstanceMatrix(a.rec);
    }

    // Spawn physics-free visual dust/pebble chips streaming from nearby ground into the sphere
    if (Math.random() < (0.35 + cf * 0.55)) {
      const ang = Math.random() * Math.PI * 2;
      const rad = R + 2.5 + Math.random() * (4.5 + R * 1.4);
      const sx = centerPos.x + Math.cos(ang) * rad;
      const sz = centerPos.z + Math.sin(ang) * rad;
      const sy = (typeof heightAt === 'function' ? heightAt(sx, sz) : 0) + 0.25 + Math.random() * 1.2;
      _spawnVisualChip('intake', sx, sy, sz, 0, 0, 0, 0.7 + Math.random() * (0.9 + cf * 0.9), 1.4);
    }

    // Throttled scans for loose props & Lv 21+ structural chunks
    debrisBallState.pullScanCd -= h;
    if (debrisBallState.pullScanCd <= 0) {
      debrisBallState.pullScanCd = cfg.pullScanInterval || 0.18;
      _scanAndPullNearbyDebris(centerPos);
    }
    debrisBallState.structScanCd -= h;
    if (debrisBallState.structScanCd <= 0) {
      debrisBallState.structScanCd = cfg.structScanInterval || 0.85;
      _scanAndPullStructuralChunks(centerPos);
    }

    if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  }

  // Step active launched balls
  for (let i = debrisBallState.flights.length - 1; i >= 0; i--) {
    const fl = debrisBallState.flights[i];
    _stepDebrisBallFlight(fl, h, time);
    if (fl.done) debrisBallState.flights.splice(i, 1);
  }

  // Step capped 32-body rubble ring buffer (15s linger + 2.2s fade/sink + dispose)
  _updateDebrisRubbleRing(h);

  // Step physics-free visual chips (1-3s fade)
  _updateDebrisChips(h, debrisBallState.charging ? centerPos : null, debrisBallState.charging);
}

window.debrisBallState = debrisBallState;
window.initDebrisBall = initDebrisBall;
window.isDebrisBallCharging = isDebrisBallCharging;
window.getDebrisBallState = getDebrisBallState;
window.setDebrisBallEquipped = setDebrisBallEquipped;
window.startDebrisBallCharge = startDebrisBallCharge;
window.releaseDebrisBall = releaseDebrisBall;
window.resetDebrisBall = resetDebrisBall;
window.updateDebrisBall = updateDebrisBall;




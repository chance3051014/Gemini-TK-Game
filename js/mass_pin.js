// ============================================================
// mass_pin.js — Slot [4] Endgame Ultimate: Wide-Range Freeze /
// Mass Pin. Standalone module: keeps js/tk.js completely clean.
// Loads after js/traversal.js in index.html.
// ============================================================

const MASS_PIN_CFG = {
  unlockLevel: 28,           // Endgame unlock level (testable immediately at Lv 100)
  radius: 30.0,              // Expanding radial pulse radius (m)
  duration: 6.0,             // Active freeze hold duration (s)
  cooldown: 24.0,            // Cooldown after release (s)
  energyCost: 45.0,          // Heavy TK energy cost per cast
  pulseExpandDur: 0.42,      // Outward shockwave expansion time (s)
  soundRadius: 48.0,         // Large fxSoundRing radius alerting enemies outside dome (m)
  minReleaseTime: 0.30,      // Prevent accidental instant double-tap cancel (s)
  liftEnemy: 0.36,           // Subtle hover lift for frozen enemies (m)
  liftPropMin: 0.18,         // Min lift for loose props/debris (m)
  liftPropMax: 0.55,         // Max lift for loose props/debris (m)
  liftCar: 0.32,             // Subtle lift for vehicles (m)
  maxProps: 90,              // FPS-safe cap for loose physics props/debris
  bulletDropLife: 0.42,      // Short expiry when frozen bullets drop on release (s)
  bulletDropVy: -6.5,        // Gentle downward deflection speed on release (m/s)
  releaseAttackDelay: 0.45,  // Brief recovery pause on unpinned enemies (s)
  fovKick: 5.5,              // Subtle pulse FOV kick (deg)
  shake: 0.16,               // Grounded activation shake
};

const _mpState = {
  initialized: false,
  active: false,
  origin: { x: 0, y: 0, z: 0 },
  elapsed: 0,
  remaining: 0,
  cooldownT: 0,
  pulseR: 0,
  enemies: [],
  drones: [],
  shots: [],
  spits: [],
  props: [],
  cars: [],
  // Track captured refs to avoid duplicate entries during expansion / active hold
  seenEnemies: new Set(),
  seenDrones: new Set(),
  seenShots: new Set(),
  seenSpits: new Set(),
  seenProps: new Set(),
  seenCars: new Set(),
  // Lifetime counters for debugging/verification
  castCount: 0,
  lastCaptured: { enemies: 0, drones: 0, shots: 0, spits: 0, props: 0, cars: 0 },
};

// Persistent visual rig (tagged isCoreEngine so purgeAllWorldMeshes leaves it intact)
const _mpVis = {
  group: null,
  waveMesh: null,
  waveMat: null,
  trailMesh: null,
  trailMat: null,
  rimMesh: null,
  rimMat: null,
  propRimMesh: null,
  propRimMat: null,
  propRimHandle: null,
  rimFade: 0,
  rimTargets: [], // cached last-pinned prop descriptors for smooth fade-out after release
  rubblePinned: [],
};

// Active hold hum audio nodes
let _mpHumOsc = null;
let _mpHumSub = null;
let _mpHumGain = null;
let _mpHumAC = null;

function _mpTimePaused() {
  return typeof window !== 'undefined' && !!window.TIME_PAUSE;
}

function _mpNowSec() {
  return (typeof nowSec === 'function') ? nowSec()
    : ((typeof performance !== 'undefined' && performance.now) ? performance.now() * 0.001 : Date.now() * 0.001);
}

function _mpGroundAt(x, z) {
  if (typeof surfaceHeightAt === 'function') return surfaceHeightAt(x, z);
  if (typeof heightAt === 'function') return heightAt(x, z);
  return 0;
}

function _mpRestoreBodyType(body, prevType, prevMass, wake) {
  if (!body) return;
  if (prevType !== undefined) body.type = prevType;
  if (prevMass !== undefined && Number.isFinite(prevMass) && prevMass > 0 && body.mass !== prevMass) {
    body.mass = prevMass;
  }
  if (typeof body.updateMassProperties === 'function' &&
      typeof CANNON !== 'undefined' && CANNON.Body && body.type === CANNON.Body.DYNAMIC) {
    body.updateMassProperties();
  }
  if (wake && typeof body.wakeUp === 'function') body.wakeUp();
}

function isMassPinUnlocked() {
  if (typeof skillUnlocked === 'function') return !!skillUnlocked('massPin');
  const lvl = (typeof prog !== 'undefined' && prog && Number.isFinite(prog.level)) ? prog.level : 1;
  return lvl >= MASS_PIN_CFG.unlockLevel;
}

function isMassPinActive() {
  return !!_mpState.active;
}

// ---------- Visual rig (subtle expanding ground rings + cool edge vignette) ----------
function _mpEnsureVisuals() {
  if (typeof THREE === 'undefined' || typeof scene === 'undefined' || !scene) return;
  if (!_mpVis.group) {
    const grp = new THREE.Group();
    grp.name = 'massPinVisuals';
    grp.userData.isCoreEngine = true;
    grp.visible = false;

    const waveGeo = new THREE.RingGeometry(0.84, 1.0, 64);
    waveGeo.rotateX(-Math.PI / 2);
    const waveMat = new THREE.MeshBasicMaterial({
      color: 0x8be2ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const waveMesh = new THREE.Mesh(waveGeo, waveMat);
    waveMesh.renderOrder = 12;
    grp.add(waveMesh);

    const trailGeo = new THREE.RingGeometry(0.62, 0.80, 56);
    trailGeo.rotateX(-Math.PI / 2);
    const trailMat = new THREE.MeshBasicMaterial({
      color: 0x5ab2df,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const trailMesh = new THREE.Mesh(trailGeo, trailMat);
    trailMesh.renderOrder = 11;
    grp.add(trailMesh);

    const rimGeo = new THREE.RingGeometry(0.965, 1.0, 72);
    rimGeo.rotateX(-Math.PI / 2);
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0x76d4ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const rimMesh = new THREE.Mesh(rimGeo, rimMat);
    rimMesh.renderOrder = 10;
    grp.add(rimMesh);

    // Single pooled additive pure-Fresnel rim shell for captured loose props/slabs/debris
    // (zero mutation of shared city InstancedMesh materials, 1 draw call for up to maxProps)
    const propRimGeo = new THREE.BoxGeometry(1.06, 1.06, 1.06, 2, 2, 2);
    if (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.roughenGeometry) {
      AbilityMaterials.roughenGeometry(propRimGeo, 0.06, 53);
    }
    const propRimMat = new THREE.MeshStandardMaterial({
      color: 0x000000,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const propRimHandle = (typeof AbilityMaterials !== 'undefined' && AbilityMaterials.applyRimGlow)
      ? AbilityMaterials.applyRimGlow(propRimMat, { color: 0x8be6ff, intensity: 0.0, power: 3.2, cacheKey: 'tk_rim_mp_v1' })
      : null;
    const propRimMesh = new THREE.InstancedMesh(propRimGeo, propRimMat, MASS_PIN_CFG.maxProps);
    propRimMesh.name = 'massPinRimShells';
    propRimMesh.frustumCulled = false;
    propRimMesh.renderOrder = 9;
    propRimMesh.userData.isCoreEngine = true;
    propRimMesh.count = 0;
    if (propRimMesh.instanceMatrix && typeof THREE.DynamicDrawUsage !== 'undefined') {
      propRimMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    grp.add(propRimMesh);

    _mpVis.group = grp;
    _mpVis.waveMesh = waveMesh;
    _mpVis.waveMat = waveMat;
    _mpVis.trailMesh = trailMesh;
    _mpVis.trailMat = trailMat;
    _mpVis.rimMesh = rimMesh;
    _mpVis.rimMat = rimMat;
    _mpVis.propRimMesh = propRimMesh;
    _mpVis.propRimMat = propRimMat;
    _mpVis.propRimHandle = propRimHandle;
  }
  // Self-heal if detached from scene during world resets
  if (_mpVis.group.parent !== scene) scene.add(_mpVis.group);
}

function _mpSetTint(on, fading) {
  if (typeof document === 'undefined' || !document.getElementById) return;
  const el = document.getElementById('massPinTint');
  if (!el || !el.classList) return;
  el.classList.toggle('active', !!on);
  el.classList.toggle('fading', !!on && !!fading);
}

function _mpHideVisuals(keepRimFade) {
  if (_mpVis.waveMat) _mpVis.waveMat.opacity = 0;
  if (_mpVis.trailMat) _mpVis.trailMat.opacity = 0;
  if (_mpVis.rimMat) _mpVis.rimMat.opacity = 0;
  if (!keepRimFade) {
    if (_mpVis.group) _mpVis.group.visible = false;
    _mpVis.rimFade = 0;
    _mpVis.rimTargets.length = 0;
    if (_mpVis.propRimMesh) _mpVis.propRimMesh.count = 0;
    if (_mpVis.propRimHandle) _mpVis.propRimHandle.setIntensity(0);
    for (let i = 0; i < _mpVis.rubblePinned.length; i++) {
      const r = _mpVis.rubblePinned[i];
      if (!r) continue;
      r.massPinned = false;
      if (r.rimHandle) r.rimHandle.setIntensity(0);
    }
    _mpVis.rubblePinned.length = 0;
  }
  _mpSetTint(false, false);
}

let _mpRimDummy = null;
function _mpSyncPropRimShells(count, tSec, active) {
  const im = _mpVis.propRimMesh;
  if (!im || typeof THREE === 'undefined') return;
  if (!_mpRimDummy) _mpRimDummy = new THREE.Object3D();
  if (active) {
    const src = _mpState.props;
    const take = Math.min(MASS_PIN_CFG.maxProps, src.length);
    _mpVis.rimTargets.length = 0;
    for (let i = 0; i < take; i++) {
      const rec = src[i];
      const pr = rec.rec;
      if (!pr || pr.dead || !pr.body || !pr.body.position) continue;
      const bp = pr.body.position;
      const bq = pr.body.quaternion;
      const sc = Number.isFinite(pr.scale) && pr.scale > 0 ? pr.scale : 1.0;
      const hx = (pr.hx || pr.halfX || (pr.w ? pr.w * 0.5 : 0.45)) * sc * 2.0;
      const hy = (pr.hy || pr.halfY || (pr.h ? pr.h * 0.5 : 0.45)) * sc * 2.0;
      const hz = (pr.hz || pr.halfZ || (pr.d ? pr.d * 0.5 : 0.45)) * sc * 2.0;
      // Subtle visual-only hover drift on rim shell (never touches Cannon.js body)
      const jt = tSec * 6.8 + i * 1.93;
      const px = bp.x + Math.sin(jt) * 0.012;
      const py = bp.y + Math.cos(jt * 1.27 + 0.5) * 0.016;
      const pz = bp.z + Math.sin(jt * 0.89 + 1.1) * 0.012;
      const qx = bq ? bq.x : 0, qy = bq ? bq.y : 0, qz = bq ? bq.z : 0, qw = bq ? bq.w : 1;
      _mpRimDummy.position.set(px, py, pz);
      _mpRimDummy.quaternion.set(qx, qy, qz, qw);
      _mpRimDummy.scale.set(Math.max(0.25, hx), Math.max(0.25, hy), Math.max(0.25, hz));
      _mpRimDummy.updateMatrix();
      im.setMatrixAt(i, _mpRimDummy.matrix);
      _mpVis.rimTargets.push({ x: px, y: py, z: pz, qx, qy, qz, qw, sx: Math.max(0.25, hx), sy: Math.max(0.25, hy), sz: Math.max(0.25, hz) });
    }
    im.count = _mpVis.rimTargets.length;
    im.instanceMatrix.needsUpdate = true;
  } else if (count >= 0 && _mpVis.rimTargets.length > 0) {
    im.count = _mpVis.rimTargets.length;
  } else {
    im.count = 0;
  }
}

// ---------- WebAudio SFX (resonant bass drop + subtle hold hum + snap release) ----------
function _mpAudioOk() {
  if (typeof AC === 'undefined' || !AC || typeof masterGain === 'undefined' || !masterGain) return false;
  if (typeof muted !== 'undefined' && muted) return false;
  if (AC.state !== 'running') return false;
  return true;
}

function _mpStopHoldHum() {
  if (_mpHumGain && _mpHumAC) {
    try {
      const t = _mpHumAC.currentTime;
      _mpHumGain.gain.cancelScheduledValues(t);
      _mpHumGain.gain.setValueAtTime(Math.max(0.0001, _mpHumGain.gain.value || 0.0001), t);
      _mpHumGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    } catch (e) {}
  }
  const o1 = _mpHumOsc, o2 = _mpHumSub, g = _mpHumGain, ac = _mpHumAC;
  _mpHumOsc = null;
  _mpHumSub = null;
  _mpHumGain = null;
  _mpHumAC = null;
  if (o1 && ac) {
    try {
      const stopT = ac.currentTime + 0.16;
      o1.stop(stopT);
      if (o2) o2.stop(stopT);
      o1.onended = () => {
        try { o1.disconnect(); if (o2) o2.disconnect(); if (g) g.disconnect(); } catch (e) {}
      };
    } catch (e) {
      try { o1.disconnect(); if (o2) o2.disconnect(); if (g) g.disconnect(); } catch (_) {}
    }
  }
}

function _mpPlayActivateSfx() {
  if (!_mpAudioOk()) return;
  if (typeof _activeVoices !== 'undefined' && typeof MAX_AUDIO_VOICES !== 'undefined' && _activeVoices >= MAX_AUDIO_VOICES) {
    return;
  }
  const t = AC.currentTime;
  try {
    // Deep bass drop punch
    const drop = AC.createOscillator();
    drop.type = 'sine';
    drop.frequency.setValueAtTime(118, t);
    drop.frequency.exponentialRampToValueAtTime(34, t + 0.68);

    const dropG = AC.createGain();
    dropG.gain.setValueAtTime(0.0001, t);
    dropG.gain.linearRampToValueAtTime(0.24, t + 0.03);
    dropG.gain.exponentialRampToValueAtTime(0.0001, t + 0.78);

    drop.connect(dropG);
    dropG.connect(masterGain);

    // Subtle filtered resonant pulse wave
    const sweep = AC.createOscillator();
    sweep.type = 'triangle';
    sweep.frequency.setValueAtTime(240, t);
    sweep.frequency.exponentialRampToValueAtTime(72, t + 0.52);

    const lp = AC.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(680, t);
    lp.frequency.exponentialRampToValueAtTime(180, t + 0.55);

    const sweepG = AC.createGain();
    sweepG.gain.setValueAtTime(0.0001, t);
    sweepG.gain.linearRampToValueAtTime(0.11, t + 0.04);
    sweepG.gain.exponentialRampToValueAtTime(0.0001, t + 0.62);

    sweep.connect(lp);
    lp.connect(sweepG);
    sweepG.connect(masterGain);

    if (typeof _activeVoices !== 'undefined') _activeVoices++;
    drop.onended = () => {
      if (typeof _activeVoices !== 'undefined' && _activeVoices > 0) _activeVoices--;
      try { drop.disconnect(); dropG.disconnect(); sweep.disconnect(); lp.disconnect(); sweepG.disconnect(); } catch (e) {}
    };
    drop.start(t); drop.stop(t + 0.80);
    sweep.start(t); sweep.stop(t + 0.64);

    // Start low subtle hold hum while active
    _mpStopHoldHum();
    const hum = AC.createOscillator();
    hum.type = 'sine';
    hum.frequency.setValueAtTime(52, t);
    const sub = AC.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(104.2, t);
    const humG = AC.createGain();
    humG.gain.setValueAtTime(0.0001, t);
    humG.gain.linearRampToValueAtTime(0.042, t + 0.35);

    hum.connect(humG);
    sub.connect(humG);
    humG.connect(masterGain);
    hum.start(t);
    sub.start(t);

    _mpHumOsc = hum;
    _mpHumSub = sub;
    _mpHumGain = humG;
    _mpHumAC = AC;
  } catch (e) {
    // Ignore WebAudio transient errors
  }
}

function _mpPlayReleaseSfx() {
  _mpStopHoldHum();
  if (!_mpAudioOk()) return;
  const t = AC.currentTime;
  try {
    const osc = AC.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(62, t);
    osc.frequency.exponentialRampToValueAtTime(132, t + 0.06);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.25);

    const g = AC.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.14, t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.27);

    osc.connect(g);
    g.connect(masterGain);
    osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch (e) {} };
    osc.start(t);
    osc.stop(t + 0.29);
  } catch (e) {}
}

// ---------- Capture helpers ----------
function _mpDistXZ(x, z) {
  return Math.hypot(x - _mpState.origin.x, z - _mpState.origin.z);
}

function _mpPropLiftOffset(rec, idx) {
  const seed = Math.abs(Math.sin(((rec && rec.id) || idx + 1) * 12.9898 + (_mpState.origin.x * 0.17))) % 1;
  return MASS_PIN_CFG.liftPropMin + seed * (MASS_PIN_CFG.liftPropMax - MASS_PIN_CFG.liftPropMin);
}

function _mpSweepCapture(captureRadius) {
  const r = Math.min(MASS_PIN_CFG.radius, Math.max(0, captureRadius));
  const r2 = r * r;
  const ox = _mpState.origin.x;
  const oz = _mpState.origin.z;
  const kinType = (typeof CANNON !== 'undefined' && CANNON.Body) ? CANNON.Body.KINEMATIC : 2;
  const dynType = (typeof CANNON !== 'undefined' && CANNON.Body) ? CANNON.Body.DYNAMIC : 1;

  // 1) Enemies (cop, rifleman, enforcer, spider, etc.)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.held || e.pinned || e.asleep || !e.body || !e.body.position) continue;
      if (_mpState.seenEnemies.has(e)) continue;
      const p = e.body.position;
      const dx = p.x - ox, dz = p.z - oz;
      if (dx * dx + dz * dz > r2) continue;

      _mpState.seenEnemies.add(e);
      const lift = e.kind === 'bug' ? 0.0 : MASS_PIN_CFG.liftEnemy;
      const entry = {
        e,
        prevType: e.body.type,
        prevMass: e.body.mass,
        prevAllowSleep: e.body.allowSleep,
        startY: p.y,
        holdX: p.x,
        holdY: p.y + lift,
        holdZ: p.z,
      };
      e.pinned = true;
      e.massPinned = true;
      e.kbT = 0;
      e.kbx = 0;
      e.kbz = 0;
      e.vy = 0;
      e.swingT = 0;
      e.burstLeft = 0;
      e.attackCd = Math.max(e.attackCd || 0, MASS_PIN_CFG.releaseAttackDelay);
      e.body.allowSleep = false;
      e.body.velocity.set(0, 0, 0);
      e.body.angularVelocity.set(0, 0, 0);
      e.body.type = kinType;
      _mpState.enemies.push(entry);
    }
  }

  // 2) Drones
  if (typeof drones !== 'undefined' && Array.isArray(drones)) {
    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      if (!d || d.mode === 'dead' || d.mode === 'held' || !d.body || !d.body.position) continue;
      if (_mpState.seenDrones.has(d)) continue;
      const p = d.body.position;
      const dx = p.x - ox, dz = p.z - oz;
      if (dx * dx + dz * dz > r2) continue;

      _mpState.seenDrones.add(d);
      const q = d.body.quaternion || { x: 0, y: 0, z: 0, w: 1 };
      const entry = {
        d,
        prevMode: d.mode,
        prevType: d.body.type,
        prevMass: d.body.mass,
        holdX: p.x,
        holdY: p.y,
        holdZ: p.z,
        qx: q.x, qy: q.y, qz: q.z, qw: q.w,
      };
      d.mode = 'held';
      d.massPinned = true;
      d.body.type = kinType;
      d.body.velocity.set(0, 0, 0);
      d.body.angularVelocity.set(0, 0, 0);
      _mpState.drones.push(entry);
    }
  }

  // 3) Incoming enemy bullets (shots)
  if (typeof shots !== 'undefined' && Array.isArray(shots)) {
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      if (!s || s.massPinned || !Number.isFinite(s.x + s.z)) continue;
      if (_mpState.seenShots.has(s)) continue;
      const dx = s.x - ox, dz = s.z - oz;
      if (dx * dx + dz * dz > r2) continue;

      _mpState.seenShots.add(s);
      s.massPinned = true;
      _mpState.shots.push({
        s,
        vx: s.vx, vy: s.vy, vz: s.vz,
        life: s.life,
      });
    }
  }

  // 4) Spider spits / arcing projectiles
  if (typeof spits !== 'undefined' && Array.isArray(spits)) {
    for (let i = 0; i < spits.length; i++) {
      const s = spits[i];
      if (!s || s.massPinned || !Number.isFinite(s.x + s.z)) continue;
      if (_mpState.seenSpits.has(s)) continue;
      const dx = s.x - ox, dz = s.z - oz;
      if (dx * dx + dz * dz > r2) continue;

      _mpState.seenSpits.add(s);
      s.massPinned = true;
      _mpState.spits.push({
        s,
        vx: s.vx, vy: s.vy, vz: s.vz,
      });
    }
  }

  // 5) Loose dynamic physics props & debris (capped for 75 FPS)
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies) && _mpState.props.length < MASS_PIN_CFG.maxProps) {
    const heldRec = (typeof tk !== 'undefined' && tk && tk.held) ? tk.held.rec : null;
    const invRec = (typeof inv !== 'undefined' && inv) ? inv.heldProp : null;
    const candidates = [];
    for (let i = 0; i < propBodies.length; i++) {
      const rec = propBodies[i];
      if (!rec || rec.dead || rec === heldRec || rec === invRec || !rec.body || !rec.body.position) continue;
      if (_mpState.seenProps.has(rec)) continue;
      if (rec.body.type !== dynType) continue;
      const p = rec.body.position;
      const dx = p.x - ox, dz = p.z - oz;
      const d2 = dx * dx + dz * dz;
      if (d2 > r2) continue;
      candidates.push({ rec, d2, idx: i });
    }
    if (candidates.length) {
      candidates.sort((a, b) => a.d2 - b.d2);
      const room = MASS_PIN_CFG.maxProps - _mpState.props.length;
      const take = Math.min(room, candidates.length);
      for (let k = 0; k < take; k++) {
        const rec = candidates[k].rec;
        const b = rec.body;
        const p = b.position;
        const q = b.quaternion || { x: 0, y: 0, z: 0, w: 1 };
        const lift = _mpPropLiftOffset(rec, candidates[k].idx);
        _mpState.seenProps.add(rec);
        _mpState.props.push({
          rec,
          prevType: b.type,
          prevMass: b.mass,
          prevAllowSleep: b.allowSleep,
          startY: p.y,
          holdX: p.x,
          holdY: p.y + lift,
          holdZ: p.z,
          qx: q.x, qy: q.y, qz: q.z, qw: q.w,
        });
        b.allowSleep = false;
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        b.type = kinType;
      }
    }
  }

  // 6) Vehicles (parked & patrol/pursuit enforcer cars)
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    const heldRec = (typeof tk !== 'undefined' && tk && tk.held) ? tk.held.rec : null;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || car.dead || car.held || car === heldRec || !car.body || !car.body.position) continue;
      if (_mpState.seenCars.has(car)) continue;
      const p = car.body.position;
      const dx = p.x - ox, dz = p.z - oz;
      if (dx * dx + dz * dz > r2) continue;

      const q = car.body.quaternion || { x: 0, y: 0, z: 0, w: 1 };
      _mpState.seenCars.add(car);
      _mpState.cars.push({
        car,
        prevType: car.body.type,
        prevMass: car.body.mass,
        prevHeld: car.held,
        prevFlying: car.flying,
        startY: p.y,
        holdX: p.x,
        holdY: p.y + MASS_PIN_CFG.liftCar,
        holdZ: p.z,
        qx: q.x, qy: q.y, qz: q.z, qw: q.w,
      });
      car.held = true;
      car.massPinned = true;
      car.speed = 0;
      car.body.velocity.set(0, 0, 0);
      car.body.angularVelocity.set(0, 0, 0);
      car.body.type = kinType;
    }
  }

  _mpState.lastCaptured = {
    enemies: _mpState.enemies.length,
    drones: _mpState.drones.length,
    shots: _mpState.shots.length,
    spits: _mpState.spits.length,
    props: _mpState.props.length,
    cars: _mpState.cars.length,
  };
}

// ---------- Activation / Release ----------
function _mpRefreshHotbar() {
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
}

function activateMassPin() {
  if (_mpTimePaused()) return false;
  if (_mpState.active) return false;
  if (typeof player === 'undefined' || !player || player.dead) return false;
  if (typeof playerControlActive === 'function' && !playerControlActive()) return false;

  if (!isMassPinUnlocked()) {
    if (typeof denySkill === 'function') denySkill('massPin');
    else if (typeof audioDenied === 'function') audioDenied();
    return false;
  }

  if (_mpState.cooldownT > 0) {
    if (typeof audioDenied === 'function') audioDenied();
    if (typeof uiToast === 'function') {
      uiToast('MASS PIN COOLING', Math.ceil(_mpState.cooldownT) + 's remaining');
    }
    return false;
  }

  if (typeof tk !== 'undefined' && tk && Number.isFinite(tk.energy)) {
    if (tk.energy < MASS_PIN_CFG.energyCost) {
      if (typeof audioDenied === 'function') audioDenied();
      if (typeof uiToast === 'function') {
        uiToast('LOW TK ENERGY', 'need ' + Math.round(MASS_PIN_CFG.energyCost) + ' TK for Mass Pin');
      }
      return false;
    }
    tk.energy = Math.max(0, tk.energy - MASS_PIN_CFG.energyCost);
    tk.lastUseT = _mpNowSec();
  }

  const gY = _mpGroundAt(player.pos.x, player.pos.z);
  _mpState.active = true;
  _mpState.elapsed = 0;
  _mpState.remaining = MASS_PIN_CFG.duration;
  _mpState.pulseR = 0.6;
  _mpState.origin = {
    x: player.pos.x,
    y: Number.isFinite(gY) ? gY : player.pos.y,
    z: player.pos.z,
  };
  _mpState.castCount++;

  _mpState.enemies.length = 0;
  _mpState.drones.length = 0;
  _mpState.shots.length = 0;
  _mpState.spits.length = 0;
  _mpState.props.length = 0;
  _mpState.cars.length = 0;
  _mpState.seenEnemies.clear();
  _mpState.seenDrones.clear();
  _mpState.seenShots.clear();
  _mpState.seenSpits.clear();
  _mpState.seenProps.clear();
  _mpState.seenCars.clear();

  // Immediate close-range capture so point-blank bullets/enemies freeze on frame 0
  _mpSweepCapture(3.5);

  _mpEnsureVisuals();
  if (_mpVis.group) _mpVis.group.visible = true;
  _mpSetTint(true, false);

  player.fovKick = Math.max(player.fovKick || 0, MASS_PIN_CFG.fovKick);
  if (typeof shakeCamera === 'function') shakeCamera(MASS_PIN_CFG.shake);
  _mpPlayActivateSfx();

  // Emit large stealth sound ring so surviving enemies outside the radius investigate
  if (typeof stealthEmitNoise === 'function') {
    stealthEmitNoise(_mpState.origin.x, _mpState.origin.y, _mpState.origin.z, 18, 80, {
      radiusOverride: MASS_PIN_CFG.soundRadius,
    });
  } else if (typeof fxSoundRing === 'function') {
    fxSoundRing(_mpState.origin.x, _mpState.origin.y, _mpState.origin.z, MASS_PIN_CFG.soundRadius);
  }

  _mpRefreshHotbar();
  return true;
}

function releaseMassPin(opts) {
  const silent = opts && opts.silent;
  const reset = opts && opts.reset;
  if (!_mpState.active && !reset) return false;

  const heldRec = (typeof tk !== 'undefined' && tk && tk.held) ? tk.held.rec : null;

  // Release enemies
  for (let i = 0; i < _mpState.enemies.length; i++) {
    const rec = _mpState.enemies[i];
    const e = rec.e;
    if (!e) continue;
    e.massPinned = false;
    if (!e.dead && !e.held) {
      e.pinned = false;
      e.attackCd = Math.max(e.attackCd || 0, MASS_PIN_CFG.releaseAttackDelay);
      if (e.body) {
        e.body.allowSleep = rec.prevAllowSleep !== undefined ? rec.prevAllowSleep : true;
        _mpRestoreBodyType(e.body, rec.prevType, rec.prevMass, true);
        e.body.velocity.set(0, 0, 0);
        e.body.angularVelocity.set(0, 0, 0);
      }
    }
  }

  // Release drones
  for (let i = 0; i < _mpState.drones.length; i++) {
    const rec = _mpState.drones[i];
    const d = rec.d;
    if (!d) continue;
    d.massPinned = false;
    if (d.mode !== 'dead' && d !== heldRec && d.body) {
      d.mode = rec.prevMode || 'hover';
      _mpRestoreBodyType(d.body, rec.prevType, rec.prevMass, true);
      d.body.velocity.set(0, 0, 0);
      d.body.angularVelocity.set(0, 0, 0);
    }
  }

  // Release frozen bullets (drop gently downward and expire harmlessly)
  for (let i = 0; i < _mpState.shots.length; i++) {
    const rec = _mpState.shots[i];
    const s = rec.s;
    if (!s) continue;
    s.massPinned = false;
    if (MASS_PIN_CFG.bulletDropVy < 0) {
      s.vx = rec.vx * 0.08;
      s.vy = MASS_PIN_CFG.bulletDropVy;
      s.vz = rec.vz * 0.08;
      s.life = Math.min(s.life || MASS_PIN_CFG.bulletDropLife, MASS_PIN_CFG.bulletDropLife);
    } else {
      s.vx = rec.vx;
      s.vy = rec.vy;
      s.vz = rec.vz;
      s.life = rec.life;
    }
  }

  // Release frozen spider spits
  for (let i = 0; i < _mpState.spits.length; i++) {
    const rec = _mpState.spits[i];
    const s = rec.s;
    if (!s) continue;
    s.massPinned = false;
    s.vx = rec.vx * 0.1;
    s.vy = -3.0;
    s.vz = rec.vz * 0.1;
  }

  // Release loose physics props/debris
  for (let i = 0; i < _mpState.props.length; i++) {
    const rec = _mpState.props[i];
    const pr = rec.rec;
    if (!pr || pr.dead || pr === heldRec || !pr.body) continue;
    pr.body.allowSleep = rec.prevAllowSleep !== undefined ? rec.prevAllowSleep : true;
    _mpRestoreBodyType(pr.body, rec.prevType, rec.prevMass, true);
    pr.body.velocity.set(0, -0.35, 0);
    pr.body.angularVelocity.set(0, 0, 0);
  }

  // Release vehicles softly so gravity sets them back down without explosion
  for (let i = 0; i < _mpState.cars.length; i++) {
    const rec = _mpState.cars[i];
    const car = rec.car;
    if (!car || car.dead || car === heldRec || !car.body) continue;
    car.massPinned = false;
    car.held = !!rec.prevHeld;
    car.speed = 0;
    _mpRestoreBodyType(car.body, rec.prevType, rec.prevMass, true);
    car.body.velocity.set(0, -0.25, 0);
    car.body.angularVelocity.set(0, 0, 0);
    car.flying = !car.held;
  }

  _mpState.enemies.length = 0;
  _mpState.drones.length = 0;
  _mpState.shots.length = 0;
  _mpState.spits.length = 0;
  _mpState.props.length = 0;
  _mpState.cars.length = 0;
  _mpState.seenEnemies.clear();
  _mpState.seenDrones.clear();
  _mpState.seenShots.clear();
  _mpState.seenSpits.clear();
  _mpState.seenProps.clear();
  _mpState.seenCars.clear();

  const wasActive = _mpState.active;
  _mpState.active = false;
  _mpState.elapsed = 0;
  _mpState.remaining = 0;
  _mpState.pulseR = 0;
  if (!reset && wasActive) {
    _mpState.cooldownT = MASS_PIN_CFG.cooldown;
  }
  _mpHideVisuals(!reset && wasActive);
  if (!reset && wasActive) {
    _mpVis.rimFade = 1.0;
  }
  if (!silent && wasActive) {
    _mpPlayReleaseSfx();
    if (typeof shakeCamera === 'function') shakeCamera(0.06);
  } else {
    _mpStopHoldHum();
  }
  _mpRefreshHotbar();
  return wasActive;
}

function tryToggleMassPin() {
  if (_mpState.active) {
    if (_mpState.elapsed < MASS_PIN_CFG.minReleaseTime) return false;
    return releaseMassPin();
  }
  return activateMassPin();
}

// ---------- Lifecycle ----------
function initMassPin() {
  _mpEnsureVisuals();
  _mpState.initialized = true;
}

function resetMassPin() {
  releaseMassPin({ silent: true, reset: true });
  _mpState.cooldownT = 0;
  _mpHideVisuals();
  _mpRefreshHotbar();
}

let _mpHotbarTickT = 0;

function updateMassPin(dt, time) {
  if (!Number.isFinite(dt) || dt <= 0) return;
  if (_mpTimePaused()) return; // Respect T dev time-pause completely

  let uiDirty = false;
  if (_mpState.cooldownT > 0) {
    const prevCd = _mpState.cooldownT;
    _mpState.cooldownT = Math.max(0, _mpState.cooldownT - dt);
    _mpHotbarTickT += dt;
    if (_mpState.cooldownT === 0 && prevCd > 0) uiDirty = true;
    else if (_mpHotbarTickT >= 0.12) { _mpHotbarTickT = 0; uiDirty = true; }
  }

  if (!_mpState.active) {
    // Fade pooled rim shells & captured rubble rims smoothly to 0 once released/settled
    if (_mpVis.rimFade > 0) {
      _mpVis.rimFade = Math.max(0, _mpVis.rimFade - dt / 0.65);
      const inten = 0.54 * _mpVis.rimFade * _mpVis.rimFade;
      if (_mpVis.propRimHandle) _mpVis.propRimHandle.setIntensity(inten);
      for (let i = 0; i < _mpVis.rubblePinned.length; i++) {
        const r = _mpVis.rubblePinned[i];
        if (r && r.rimHandle && !r.disposed) r.rimHandle.setIntensity(0.46 * _mpVis.rimFade);
      }
      if (_mpVis.rimFade <= 0.001) {
        _mpHideVisuals(false);
      }
    }
    if (uiDirty) _mpRefreshHotbar();
    return;
  }

  if (typeof player !== 'undefined' && player && player.dead) {
    releaseMassPin({ silent: false });
    return;
  }

  _mpState.elapsed += dt;
  _mpState.remaining = Math.max(0, MASS_PIN_CFG.duration - _mpState.elapsed);
  _mpHotbarTickT += dt;
  if (_mpHotbarTickT >= 0.08) { _mpHotbarTickT = 0; uiDirty = true; }

  // Smooth outward pulse expansion (ease-out cubic)
  const expU = Math.min(1, _mpState.elapsed / Math.max(0.05, MASS_PIN_CFG.pulseExpandDur));
  const ease = 1 - Math.pow(1 - expU, 3);
  _mpState.pulseR = Math.max(3.5, MASS_PIN_CFG.radius * ease);

  // Capture anything inside the expanding wave (and newly fired projectiles entering perimeter)
  _mpSweepCapture(_mpState.pulseR);

  // Smooth initial lift ease over first 0.28s
  const liftU = Math.min(1, _mpState.elapsed / 0.28);
  const liftEase = 1 - Math.pow(1 - liftU, 2);

  // Hold captured enemies still
  for (let i = 0; i < _mpState.enemies.length; i++) {
    const rec = _mpState.enemies[i];
    const e = rec.e;
    if (!e || e.dead || e.held || !e.body || !e.body.position) continue;
    const y = rec.startY + (rec.holdY - rec.startY) * liftEase;
    e.body.position.set(rec.holdX, y, rec.holdZ);
    e.body.velocity.set(0, 0, 0);
    e.body.angularVelocity.set(0, 0, 0);
    if (e.vis && e.mesh && e.mesh.position) {
      e.mesh.position.set(rec.holdX, y - (e.lift || 0), rec.holdZ);
    }
  }

  // Hold captured drones still
  const heldRec = (typeof tk !== 'undefined' && tk && tk.held) ? tk.held.rec : null;
  for (let i = 0; i < _mpState.drones.length; i++) {
    const rec = _mpState.drones[i];
    const d = rec.d;
    if (!d || d.mode === 'dead' || d === heldRec || !d.body || !d.body.position) continue;
    d.body.position.set(rec.holdX, rec.holdY, rec.holdZ);
    if (d.body.quaternion) d.body.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
    d.body.velocity.set(0, 0, 0);
    d.body.angularVelocity.set(0, 0, 0);
  }

  // Hold captured loose props/debris still
  for (let i = 0; i < _mpState.props.length; i++) {
    const rec = _mpState.props[i];
    const pr = rec.rec;
    if (!pr || pr.dead || pr === heldRec || !pr.body || !pr.body.position) continue;
    const y = rec.startY + (rec.holdY - rec.startY) * liftEase;
    pr.body.position.set(rec.holdX, y, rec.holdZ);
    if (pr.body.quaternion) pr.body.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
    pr.body.velocity.set(0, 0, 0);
    pr.body.angularVelocity.set(0, 0, 0);
    if (typeof writeInstanceMatrix === 'function') writeInstanceMatrix(pr);
  }

  // Hold captured vehicles still
  for (let i = 0; i < _mpState.cars.length; i++) {
    const rec = _mpState.cars[i];
    const car = rec.car;
    if (!car || car.dead || car === heldRec || !car.body || !car.body.position) continue;
    const y = rec.startY + (rec.holdY - rec.startY) * liftEase;
    car.body.position.set(rec.holdX, y, rec.holdZ);
    if (car.body.quaternion) car.body.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
    car.body.velocity.set(0, 0, 0);
    car.body.angularVelocity.set(0, 0, 0);
    car.speed = 0;
    if (typeof carSyncVisual === 'function') carSyncVisual(car);
  }

  // Update clean expanding shockwave + perimeter rim visual
  _mpEnsureVisuals();
  if (_mpVis.group) {
    const ox = _mpState.origin.x;
    const oy = _mpState.origin.y + 0.14;
    const oz = _mpState.origin.z;
    _mpVis.group.visible = true;
    _mpVis.waveMesh.position.set(ox, oy, oz);
    _mpVis.waveMesh.scale.set(_mpState.pulseR, 1, _mpState.pulseR);
    _mpVis.waveMat.opacity = expU < 1 ? (0.42 * (1 - expU * 0.65)) : 0;

    const trailR = Math.max(0.5, _mpState.pulseR * 0.78);
    _mpVis.trailMesh.position.set(ox, oy - 0.03, oz);
    _mpVis.trailMesh.scale.set(trailR, 1, trailR);
    _mpVis.trailMat.opacity = expU < 1 ? (0.24 * (1 - expU)) : 0;

    const fadeOut = _mpState.remaining < 0.85 ? (_mpState.remaining / 0.85) : 1.0;
    const rimPulse = 0.90 + 0.10 * Math.sin(_mpState.elapsed * 3.0);
    _mpVis.rimMesh.position.set(ox, oy - 0.04, oz);
    _mpVis.rimMesh.scale.set(MASS_PIN_CFG.radius, 1, MASS_PIN_CFG.radius);
    _mpVis.rimMat.opacity = 0.22 * fadeOut * rimPulse;

    // Pooled Fresnel rim highlights on pinned props/debris & standalone rubble chunks
    _mpVis.rimFade = fadeOut;
    _mpSyncPropRimShells(_mpState.props.length, time || _mpState.elapsed, true);
    if (_mpVis.propRimHandle) {
      _mpVis.propRimHandle.setIntensity(0.54 * fadeOut * rimPulse);
    }
    if (typeof debrisBallState !== 'undefined' && debrisBallState && Array.isArray(debrisBallState.rubbleRing)) {
      const r2Max = _mpState.pulseR * _mpState.pulseR;
      const ring = debrisBallState.rubbleRing;
      for (let i = 0; i < ring.length; i++) {
        const r = ring[i];
        if (!r || r.disposed || !r.body || !r.body.position) continue;
        const dx = r.body.position.x - ox, dz = r.body.position.z - oz;
        if (dx * dx + dz * dz <= r2Max && r.rimHandle) {
          if (!r.massPinned) {
            r.massPinned = true;
            _mpVis.rubblePinned.push(r);
          }
          r.rimHandle.setIntensity(0.46 * fadeOut * rimPulse);
        }
      }
    }
  }
  _mpSetTint(true, _mpState.remaining < 0.85);

  if (_mpState.remaining <= 0) {
    releaseMassPin({ silent: false });
  } else if (uiDirty) {
    _mpRefreshHotbar();
  }
}

function getMassPinState() {
  const unlocked = isMassPinUnlocked();
  const active = _mpState.active;
  const cd = _mpState.cooldownT;
  return {
    unlocked,
    unlockLevel: MASS_PIN_CFG.unlockLevel,
    active,
    ready: unlocked && !active && cd <= 0,
    remaining: _mpState.remaining,
    duration: MASS_PIN_CFG.duration,
    cooldown: cd,
    maxCooldown: MASS_PIN_CFG.cooldown,
    pulseR: _mpState.pulseR,
    energyCost: MASS_PIN_CFG.energyCost,
    castCount: _mpState.castCount,
    captured: {
      enemies: _mpState.enemies.length,
      drones: _mpState.drones.length,
      shots: _mpState.shots.length,
      spits: _mpState.spits.length,
      props: _mpState.props.length,
      cars: _mpState.cars.length,
    },
    lastCaptured: { ..._mpState.lastCaptured },
  };
}

if (typeof window !== 'undefined') {
  window.MASS_PIN_CFG = MASS_PIN_CFG;
  window.isMassPinUnlocked = isMassPinUnlocked;
  window.isMassPinActive = isMassPinActive;
  window.activateMassPin = activateMassPin;
  window.releaseMassPin = releaseMassPin;
  window.tryToggleMassPin = tryToggleMassPin;
  window.initMassPin = initMassPin;
  window.updateMassPin = updateMassPin;
  window.resetMassPin = resetMassPin;
  window.getMassPinState = getMassPinState;
}

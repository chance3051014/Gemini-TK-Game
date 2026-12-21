// ============================================================
// enemies.js — ground hostiles. Simple kinematic bodies that
// patrol/aggro on terrain. They have a small health pool and are
// hurt by TK-thrown props: damage scales with impact speed * mass,
// so a faster/flung rock hits harder than a slow drop.
// ============================================================
//
// FILE MAP:
//   state/corpses/materials · primitive rigs (fallback) ·
//   spawn/lifecycle (spawnEnemy, attachEnemyGLB, damageEnemy,
//   killEnemy, provokeCombine, TK grab/release) · warlord's axe ·
//   projectiles (spider spit, thrown props, gunfire tracers) ·
//   updateEnemies AI per-frame

const enemies = [];
// persistent human corpses — fresh rigs frozen in the keel-over pose,
// capped FIFO. Visual only: no physics body, not in hit lists, not
// TK-targetable. (clone() is unusable here — userData.enemy is circular.)
const CORPSES = [];
const CORPSE_MAX = 12;
const CORPSE_LIFETIME = 5.0; // seconds resting on ground before despawn
const CORPSE_FADE_DUR = 1.2; // final fade-out window before disposal
const CORPSE_RIGS = { enforcer: buildEnforcerRig, cop: buildCopRig, rifleman: buildRiflemanRig,
  rebel: buildRebelMeleeRig, rebel_rifle: buildRebelGunRig };

function _disposeCorpseEntry(entry) {
  if (!entry) return;
  const root = entry.root || entry;
  if (root && typeof root.traverse === 'function') {
    root.traverse((o) => {
      if (o.isSkinnedMesh && o.skeleton && typeof o.skeleton.dispose === 'function') {
        try { o.skeleton.dispose(); } catch (_) {}
      }
    });
  }
  if (root && root.parent) root.parent.remove(root);
  if (entry.fadeMats) {
    for (let i = 0; i < entry.fadeMats.length; i++) {
      try { entry.fadeMats[i].mat.dispose(); } catch (_) {}
    }
    entry.fadeMats.length = 0;
  }
}

function _prepareCorpseFadeMats(root) {
  const fadeMats = [];
  if (!root || typeof root.traverse !== 'function') return fadeMats;
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    if (Array.isArray(o.material)) {
      o.material = o.material.map((m) => {
        const cm = m && typeof m.clone === 'function' ? m.clone() : m;
        if (cm) fadeMats.push({ mat: cm, baseOpacity: cm.opacity != null ? cm.opacity : 1 });
        return cm;
      });
    } else if (typeof o.material.clone === 'function') {
      const cm = o.material.clone();
      o.material = cm;
      fadeMats.push({ mat: cm, baseOpacity: cm.opacity != null ? cm.opacity : 1 });
    }
  });
  return fadeMats;
}

function makeCorpse(e) {
  let root = null;
  if (e.gltf && e.gltf.root && THREE.SkeletonUtils) {
    // Object3D.copy() clones userData via JSON.stringify, which throws on
    // circular references (e.g. weaponGroup attached under gltf.root carrying
    // userData.enemy / userData.axe). Temporarily swap to JSON-safe userData.
    const savedUserData = [];
    e.gltf.root.traverse((o) => {
      if (o.userData && Object.keys(o.userData).length > 0) {
        savedUserData.push([o, o.userData]);
        o.userData = o.userData.assetClass ? { assetClass: o.userData.assetClass } : {};
      }
    });
    let c = null;
    try {
      c = THREE.SkeletonUtils.clone(e.gltf.root);
    } finally {
      for (let i = 0; i < savedUserData.length; i++) {
        savedUserData[i][0].userData = savedUserData[i][1];
      }
    }
    if (c) {
      e.gltf.root.updateWorldMatrix(true, false);
      c.matrix.copy(e.gltf.root.matrixWorld).decompose(c.position, c.quaternion, c.scale);
      root = c;
    }
  }
  if (!root) {
    const build = CORPSE_RIGS[e.kind] || buildEnemyRig;
    const rig = build();
    rig.group.position.copy(e.mesh.position);
    rig.group.rotation.y = e.mesh.rotation.y;
    if (rig.tilt) {
      rig.tilt.rotation.set(e.tilt ? e.tilt.rotation.x : -1.45, e.tilt ? e.tilt.rotation.y : 0, e.tilt ? e.tilt.rotation.z : 0);
      rig.tilt.position.set(e.tilt ? e.tilt.position.x : 0, e.tilt ? e.tilt.position.y : 0, e.tilt ? e.tilt.position.z : 0);
    }
    if (rig.legL && e.legL) rig.legL.rotation.copy(e.legL.rotation);
    if (rig.legR && e.legR) rig.legR.rotation.copy(e.legR.rotation);
    if (rig.armL && e.armL) rig.armL.rotation.copy(e.armL.rotation);
    if (rig.armR && e.armR) rig.armR.rotation.copy(e.armR.rotation);
    root = rig.group;
  }
  const fadeMats = _prepareCorpseFadeMats(root);
  scene.add(root);
  const entry = { root, age: 0, lifetime: CORPSE_LIFETIME, fadeDur: CORPSE_FADE_DUR, fadeMats, opacity: 1 };
  CORPSES.push(entry);
  while (CORPSES.length > CORPSE_MAX) _disposeCorpseEntry(CORPSES.shift());
  return entry;
}

function updateCorpses(dt) {
  if (!CORPSES.length) return;
  const h = Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
  for (let i = CORPSES.length - 1; i >= 0; i--) {
    const entry = CORPSES[i];
    if (!entry) { CORPSES.splice(i, 1); continue; }
    entry.age += h;
    const fadeStart = entry.lifetime - entry.fadeDur;
    if (entry.age >= entry.lifetime) {
      _disposeCorpseEntry(entry);
      CORPSES.splice(i, 1);
      continue;
    }
    if (entry.age > fadeStart) {
      const alpha = Math.max(0, Math.min(1, 1 - (entry.age - fadeStart) / Math.max(0.05, entry.fadeDur)));
      entry.opacity = alpha;
      for (let m = 0; m < entry.fadeMats.length; m++) {
        const fm = entry.fadeMats[m];
        fm.mat.transparent = true;
        fm.mat.opacity = fm.baseOpacity * alpha;
        fm.mat.depthWrite = alpha > 0.45;
      }
    }
  }
}

// ---------- procedural death flop (ragdoll-lite) ----------
// Skeleton bones can't cheaply join cannon, so "ragdoll" = damped
// world-axis bone rotations driven per-frame. Each tick snapshots the
// bone's incoming local quat as the base (fresh mixer pose while a clip
// runs, frozen pose when it doesn't), then premultiplies the flop deltas
// — nothing accumulates, and the pose self-heals as the envelope decays
// (stagger) or holds crumpled (death).
const _rbUp = new THREE.Vector3(0, 1, 0), _rbF = new THREE.Vector3(),
      _rbP = new THREE.Vector3(), _rbPQ = new THREE.Quaternion(),
      _rbPQI = new THREE.Quaternion(), _rbQ = new THREE.Quaternion();

// Bone map across the two rig conventions in use: Grab3D/Mixamo
// (LeftUpLeg/Spine02/LeftArm/neck/Head) and MakeHuman mh_* (thigh_l/
// spine_01/upperarm_l/neck_01/head). Returns null for legless rigs.
function ragdollMap(e) {
  if (e._rbMap) return e._rbMap;
  if (!e.gltf || !e.gltf.root) return null;
  const m = { spine: [], neck: null, head: null, hips: null,
    uaL: null, faL: null, uaR: null, faR: null,
    thL: null, caL: null, thR: null, caR: null };
  e.gltf.root.traverse(o => {
    if (!(o.isBone || o.type === 'Bone')) return;
    const n = (o.name || '').toLowerCase();
    if (/spine/.test(n) && !/end|ik|twist/.test(n)) { m.spine.push(o); return; }
    if (/neck/.test(n)) { m.neck = m.neck || o; return; }
    if (n === 'head') { m.head = m.head || o; return; }
    if (/leftarm$|upperarm_l/.test(n)) { m.uaL = m.uaL || o; return; }
    if (/leftforearm|lowerarm_l/.test(n)) { m.faL = m.faL || o; return; }
    if (/rightarm$|upperarm_r/.test(n)) { m.uaR = m.uaR || o; return; }
    if (/rightforearm|lowerarm_r/.test(n)) { m.faR = m.faR || o; return; }
    if (/leftupleg|thigh_l/.test(n)) { m.thL = m.thL || o; return; }
    if (/leftleg$|calf_l/.test(n)) { m.caL = m.caL || o; return; }
    if (/rightupleg|thigh_r/.test(n)) { m.thR = m.thR || o; return; }
    if (/rightleg$|calf_r/.test(n)) { m.caR = m.caR || o; return; }
    if (/^(hips|pelvis)$/.test(n)) m.hips = m.hips || o;
  });
  if (!m.spine.length) return null;
  // spine root->tip by world height so the curl gradient runs upward
  const pv = new THREE.Vector3();
  e.gltf.root.updateWorldMatrix(true, false);
  m.spine.sort((a, b) => {
    a.getWorldPosition(pv); const ay = pv.y;
    b.getWorldPosition(pv); return ay - pv.y;
  });
  e._rbMap = m;
  return m;
}

// dirX/dirZ = world-space fall direction (throw/knockback momentum);
// falls back to facing when there's no horizontal velocity. `stagger`
// = survived-impact crumple that recovers; default = death crumple that
// holds for the corpse clone.
// Anatomical angular constraints (rad) for damped ragdoll limb integration
const RAGDOLL_LIMITS = {
  hips:  { minP: -0.25, maxP: 0.42 },
  spine: { minP: -0.20, maxP: 0.36 },
  neck:  { minP: -0.30, maxP: 0.50 },
  head:  { minP: -0.35, maxP: 0.60 },
  uaL:   { minP: -0.65, maxP: 0.78, minS: -0.92, maxS: 0.25 },
  uaR:   { minP: -0.65, maxP: 0.78, minS: -0.25, maxS: 0.92 },
  faL:   { minP:  0.00, maxP: 1.05 }, // elbows flex forward only
  faR:   { minP:  0.00, maxP: 1.05 },
  thL:   { minP: -0.35, maxP: 0.92, minS: -0.32, maxS: 0.15 },
  thR:   { minP: -0.35, maxP: 0.92, minS: -0.15, maxS: 0.32 },
  caL:   { minP: -1.02, maxP: 0.05 }, // knees bend backward only
  caR:   { minP: -1.02, maxP: 0.05 },
};

function _clampRag(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function ragdollStart(e, dx, dz, stagger) {
  const m = ragdollMap(e);
  if (!m) return;
  let fx = dx || 0, fz = dz || 0;
  const fl = Math.hypot(fx, fz);
  const impulseMag = Math.min(1.0, fl / 14);
  if (fl > 0.5) { fx /= fl; fz /= fl; }
  else { // crumple the way it faces — forward is mesh-local +Z
    const ry = e.mesh ? e.mesh.rotation.y : 0;
    fx = Math.sin(ry); fz = Math.cos(ry);
  }
  const bones = [];
  const push = b => { if (b) bones.push({ b, q: new THREE.Quaternion(), out: null }); };
  push(m.hips);
  for (const s of m.spine) push(s);
  push(m.neck); push(m.head);
  push(m.uaL); push(m.faL); push(m.uaR); push(m.faR);
  push(m.thL); push(m.caL); push(m.thR); push(m.caR);

  // Per-joint damped angular spring states (angle + angular velocity, zero wild sine flail)
  const mkJ = (vp, vs) => ({ p: 0, vp: Math.max(-3.6, Math.min(3.6, vp || 0)), s: 0, vs: Math.max(-3.0, Math.min(3.0, vs || 0)) });
  const k = 1.2 + impulseMag * 1.4;
  const joints = {
    hips:  mkJ(0.55 * k),
    spine: mkJ(0.45 * k),
    neck:  mkJ(0.75 * k),
    head:  mkJ(0.95 * k),
    uaL:   mkJ(0.60 * k, -1.10 * k),
    uaR:   mkJ(-0.50 * k,  1.10 * k),
    faL:   mkJ(0.85 * k),
    faR:   mkJ(0.85 * k),
    thL:   mkJ(1.05 * k, -0.35 * k),
    thR:   mkJ(0.95 * k,  0.35 * k),
    caL:   mkJ(-0.90 * k),
    caR:   mkJ(-0.90 * k),
  };
  e._flop = { t: 0, stagger: !!stagger, fx, fz, m, bones, joints };
}

function ragdollTick(e, dt) {
  const f = e._flop;
  if (!f) return;
  const h = Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
  const m = f.m;
  const j = f.joints;
  f.t += h;
  const t = f.t;
  let env;
  if (f.stagger) {
    env = Math.min(1, t * 8) * Math.max(0, 1 - Math.max(0, t - 0.45) / 0.75);
    if (t > 1.55) { e._flop = null; return; }
  } else {
    env = Math.min(1, t / 0.55);
  }
  if (env <= 0.001) return;

  // Critically damped spring-damper integration per joint with strict anatomical angle limits
  const settled = !!e._deadGrounded;
  const omega = settled ? 9.0 : 6.8;
  const dampRate = settled ? 14.5 : 10.5;
  const stepJoint = (st, lim, targetP, targetS) => {
    const tp = _clampRag(targetP * env, lim.minP, lim.maxP);
    const accP = omega * omega * (tp - st.p) - dampRate * st.vp;
    st.vp = Math.max(-4.2, Math.min(4.2, st.vp + accP * h));
    st.p += st.vp * h;
    if (st.p < lim.minP) { st.p = lim.minP; if (st.vp < 0) st.vp *= -0.12; }
    else if (st.p > lim.maxP) { st.p = lim.maxP; if (st.vp > 0) st.vp *= -0.12; }
    if (lim.minS !== undefined) {
      const ts = _clampRag((targetS || 0) * env, lim.minS, lim.maxS);
      const accS = omega * omega * (ts - st.s) - dampRate * st.vs;
      st.vs = Math.max(-3.6, Math.min(3.6, st.vs + accS * h));
      st.s += st.vs * h;
      if (st.s < lim.minS) { st.s = lim.minS; if (st.vs < 0) st.vs *= -0.12; }
      else if (st.s > lim.maxS) { st.s = lim.maxS; if (st.vs > 0) st.vs *= -0.12; }
    }
  };

  stepJoint(j.hips,  RAGDOLL_LIMITS.hips,  0.28);
  stepJoint(j.spine, RAGDOLL_LIMITS.spine, 0.22);
  stepJoint(j.neck,  RAGDOLL_LIMITS.neck,  0.38);
  stepJoint(j.head,  RAGDOLL_LIMITS.head,  0.48);
  stepJoint(j.uaL,   RAGDOLL_LIMITS.uaL,   0.30, -0.68);
  stepJoint(j.uaR,   RAGDOLL_LIMITS.uaR,  -0.25,  0.68);
  stepJoint(j.faL,   RAGDOLL_LIMITS.faL,   0.52);
  stepJoint(j.faR,   RAGDOLL_LIMITS.faR,   0.48);
  stepJoint(j.thL,   RAGDOLL_LIMITS.thL,   0.72, -0.16);
  stepJoint(j.thR,   RAGDOLL_LIMITS.thR,   0.68,  0.16);
  stepJoint(j.caL,   RAGDOLL_LIMITS.caL,  -0.52);
  stepJoint(j.caR,   RAGDOLL_LIMITS.caR,  -0.48);

  _rbF.set(f.fx, 0, f.fz).normalize();
  _rbP.crossVectors(_rbUp, _rbF).normalize();
  for (const en of f.bones) {
    const bq = en.b.quaternion;
    if (!en.out || Math.abs(bq.dot(en.out)) < 0.9999) en.q.copy(bq);
    en.b.quaternion.copy(en.q);
  }
  const dRot = (bone, axis, ang) => {
    if (!bone || !ang || !Number.isFinite(ang)) return;
    const par = bone.parent;
    par.updateWorldMatrix(true, false);
    par.getWorldQuaternion(_rbPQ);
    _rbPQI.copy(_rbPQ).invert();
    _rbQ.setFromAxisAngle(axis, ang).premultiply(_rbPQI).multiply(_rbPQ);
    bone.quaternion.premultiply(_rbQ);
  };
  if (m.hips) dRot(m.hips, _rbP, j.hips.p);
  for (let i = 0; i < m.spine.length; i++) {
    const w = 0.75 + 0.25 * i;
    dRot(m.spine[i], _rbP, _clampRag(j.spine.p * w, RAGDOLL_LIMITS.spine.minP, RAGDOLL_LIMITS.spine.maxP));
  }
  if (m.neck) dRot(m.neck, _rbP, j.neck.p);
  if (m.head) dRot(m.head, _rbP, j.head.p);
  if (m.uaL) { dRot(m.uaL, _rbF, j.uaL.s); dRot(m.uaL, _rbP, j.uaL.p); }
  if (m.uaR) { dRot(m.uaR, _rbF, j.uaR.s); dRot(m.uaR, _rbP, j.uaR.p); }
  if (m.faL) dRot(m.faL, _rbP, j.faL.p);
  if (m.faR) dRot(m.faR, _rbP, j.faR.p);
  if (m.thL) { dRot(m.thL, _rbP, j.thL.p); dRot(m.thL, _rbF, j.thL.s); }
  if (m.thR) { dRot(m.thR, _rbP, j.thR.p); dRot(m.thR, _rbF, j.thR.s); }
  if (m.caL) dRot(m.caL, _rbP, j.caL.p);
  if (m.caR) dRot(m.caR, _rbP, j.caR.p);
  for (const en of f.bones) {
    if (!en.out) en.out = new THREE.Quaternion();
    en.out.copy(en.b.quaternion);
  }
}
const _enemyUnitGeo = new THREE.BoxGeometry(1, 1, 1);

// organic body parts — capsules/spheres/cylinders so rigs read as people,
// not stacked blocks. Geometries are cached: rigs rebuild on every spawn.
const _pgCache = new Map();
function pg(key, make) {
  if (!_pgCache.has(key)) _pgCache.set(key, make());
  return _pgCache.get(key);
}
const pCap = (r, l) => pg('cap' + r + 'x' + l, () => new THREE.CapsuleGeometry(r, l, 4, 10));
const pSph = r => pg('sph' + r, () => new THREE.SphereGeometry(r, 14, 12));
const pCyl = (rt, rb, h) => pg('cyl' + rt + 'x' + rb + 'x' + h, () => new THREE.CylinderGeometry(rt, rb, h, 10));
function pMesh(parent, geo, mat, x, y, z, sx, sy, sz) {
  const m = new THREE.Mesh(geo, mat);
  if (sx !== undefined) m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}
const _skinMat = charMat({ base: 0x6f7d5a }, { roughness: 0.9 });
const _clothMat = charMat({ base: 0x3f4750 });
const _pantMat = charMat({ base: 0x2e3440 });
const _eyeMat = new THREE.MeshBasicMaterial({ color: 0xffd23f });
const _weaponGeo = new THREE.BoxGeometry(0.12, 0.12, 0.8); // melee blade
const _weaponMat = new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.4, metalness: 0.7 });
const WEAPON_REST_X = -0.55;
const SWING_TIME = 0.34;
const BUG_SPAWN_ALT = 3.5; // bugs materialize this far above the terrain
// distance streaming — records + bodies + AI always simulate, but the
// visual rig hides beyond STREAM_OUT (hysteresis at STREAM_IN) and is
// excluded from TK hit lists while hidden.
const ENEMY_STREAM_IN = 150, ENEMY_STREAM_OUT = 195;
// distance sleep — past this range the rig is already invisible (stream
// out at 195) and far outside every aggro band, so the AI/physics work
// buys nothing. Sleeping enemies wake the instant the player closes in.
const ENEMY_SLEEP = 220;
// hard cap on live enemies — garrison + static spawns + surge/response
// pairs can otherwise stack past what the per-frame AI budget allows
const ENEMY_MAX = 48;
const _wp = new THREE.Vector3(); // weapon world position scratch
const _spiderMat = new THREE.MeshStandardMaterial({ color: 0x2b2320, roughness: 0.55, metalness: 0.35 });
const _spiderEyeMat = new THREE.MeshBasicMaterial({ color: 0xff3322 });
const _fangMat = new THREE.MeshStandardMaterial({ color: 0x1a1512, roughness: 0.4 });
const _spiderEyeGeo = new THREE.BoxGeometry(0.055, 0.045, 0.03);
const _bugMat = new THREE.MeshStandardMaterial({ color: 0x3a2f28, roughness: 0.5, metalness: 0.3 });
const _bugEyeMat = new THREE.MeshBasicMaterial({ color: 0x9fe8ff });
const _bugWingMat = new THREE.MeshStandardMaterial({ color: 0xbfe3ff, roughness: 0.4, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
// boss materials — weathered barbarian: fur, leather, pale "light" armor
const _bossSkin = new THREE.MeshStandardMaterial({ color: 0xc99b72, roughness: 0.8 });
const _bossFur = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 });
const _bossLeather = new THREE.MeshStandardMaterial({ color: 0x4a3423, roughness: 0.9 });
const _bossArmor = new THREE.MeshStandardMaterial({ color: 0x9aa4ae, roughness: 0.4, metalness: 0.75 });
const _bossBeard = new THREE.MeshStandardMaterial({ color: 0x8a8078, roughness: 1 });
const _bossEyeMat = new THREE.MeshBasicMaterial({ color: 0xff8830 });
// Combine enforcer — dark plate armor, cyan visor slit
const _enfArmor = charMat({ base: 0x39424e, accent: 0xd8722c }, { roughness: 0.55, metalness: 0.6 });
const _enfDark  = charMat({ base: 0x1d232b });
const _enfVisor = new THREE.MeshBasicMaterial({ color: 0x6fe8ff });
// Combine response units — cop navy uniform, rifleman olive plate carrier
const _copCloth = charMat({ base: 0x2e3d5c, accent: 0xb8c4d8 });
const _copPants = charMat({ base: 0x1f2735 });
const _copCap   = charMat({ base: 0x161d29 }, { roughness: 0.7 });
const _rifCloth = charMat({ base: 0x4a5240, accent: 0x8a6f4d });
const _rifArmor = charMat({ base: 0x3d4436 }, { roughness: 0.5, metalness: 0.55 });
const _rifPants = charMat({ base: 0x333a2c });
const _rifVisor = new THREE.MeshBasicMaterial({ color: 0xffc266 });
// Rebel cells — scavenged civilian kit: hoodies, balaclavas, canvas
// webbing, a red armband as the List's identifier. Earthy browns so
// they read as "the listed" against Combine navy/olive.
const _rebCloth = charMat({ base: 0x54432f });
const _rebDark  = charMat({ base: 0x2c2822 });
const _rebMask  = charMat({ base: 0x191512 }, { roughness: 0.9 });
const _rebPants = charMat({ base: 0x3b352b });
const _rebGear  = charMat({ base: 0x6e5b3a, accent: 0xa03028 });
const _rebRed   = new THREE.MeshBasicMaterial({ color: 0xa03028 });
const _rebEye   = new THREE.MeshBasicMaterial({ color: 0xff8844 });

// shambling humanoid rig — origin at the feet, faces +z.
// limbs hang off pivot groups so the walk cycle and attack swing rotate them.
function buildEnemyRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group(); // death-fall pivot
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips — capsule limbs, rounded like a body
  const legL = limb(tilt, -0.17, 0.78);
  const legR = limb(tilt, 0.17, 0.78);
  pMesh(legL, pCap(0.105, 0.57), _pantMat, 0, -0.39, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.105, 0.57), _pantMat, 0, -0.39, 0, 1, 1, 1.15);

  // torso — tapered capsule under-suit + head sphere
  pMesh(tilt, pCap(0.2, 0.32), _clothMat, 0, 1.14, 0, 1.25, 1, 0.8);
  pMesh(tilt, pSph(0.17), _skinMat, 0, 1.64, 0, 0.95, 1.05, 0.95);
  const eyeGeo = new THREE.BoxGeometry(0.08, 0.06, 0.03);
  const eyeL = new THREE.Mesh(eyeGeo, _eyeMat); eyeL.position.set(-0.1, 1.65, 0.16); tilt.add(eyeL);
  const eyeR = new THREE.Mesh(eyeGeo, _eyeMat); eyeR.position.set(0.1, 1.65, 0.16); tilt.add(eyeR);

  // arms pivot at the shoulders — bare capsule arms
  const armL = limb(tilt, -0.42, 1.4);
  const armR = limb(tilt, 0.42, 1.4);
  armR.rotation.x = 0.1; // rest pose — blade held slightly forward
  pMesh(armL, pCap(0.06, 0.5), _skinMat, 0, -0.3, 0, 1, 1, 1.1);
  pMesh(armR, pCap(0.06, 0.5), _skinMat, 0, -0.3, 0, 1, 1, 1.1);

  // blade in the right hand — the ONLY source of melee contact damage.
  // Wrapped in a group so TK can peel it off as a standalone weapon.
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.62, 0.18);
  weaponG.rotation.x = WEAPON_REST_X;
  armR.add(weaponG);
  const weapon = new THREE.Mesh(_weaponGeo, _weaponMat);
  weapon.castShadow = true;
  weaponG.add(weapon);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

// low, wide skitterer — legspan ≈ zombie height (~1.8 m). Origin at the
// ground; body rides ~0.35 up. 8 legs on pivot groups for the scuttle cycle.
function buildSpiderRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group(); // death-fall pivot
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  // abdomen + cephalothorax
  part(tilt, 0.95, 0.5, 0.95, _spiderMat, 0, 0.4, -0.42);
  part(tilt, 0.6, 0.42, 0.6, _spiderMat, 0, 0.44, 0.05);
  // eyes — red cluster on the front face
  for (const [ex, ey] of [[-0.16, 0.52], [-0.05, 0.56], [0.06, 0.56], [0.17, 0.52], [0, 0.47]]) {
    const eye = new THREE.Mesh(_spiderEyeGeo, _spiderEyeMat);
    eye.position.set(ex, ey, 0.36);
    tilt.add(eye);
  }
  // fangs — the melee "weapon" for reach checks
  const weapon = part(tilt, 0.12, 0.16, 0.3, _fangMat, 0, 0.26, 0.42);

  // 8 legs — pivot at the body side, mesh angles down-and-out
  const legs = [];
  const zOffs = [-0.3, -0.1, 0.1, 0.3];
  for (const s of [-1, 1]) {
    for (const zo of zOffs) {
      const pivot = new THREE.Group();
      pivot.position.set(s * 0.3, 0.42, zo);
      const leg = new THREE.Mesh(_enemyUnitGeo, _spiderMat);
      leg.scale.set(0.72, 0.05, 0.05);
      leg.position.set(s * 0.34, -0.17, 0);
      leg.rotation.z = -s * 0.62; // tip reaches down-outward
      leg.castShadow = true;
      pivot.add(leg);
      tilt.add(pivot);
      legs.push(pivot);
    }
  }

  // aliases so shared reset/death code has pivots to pose
  return {
    group, tilt, weapon, legs,
    legL: legs[0], legR: legs[4], armL: legs[2], armR: legs[6],
  };
}

// flying bug — drone-like hover, origin at the underside. `bite` pivot
// carries head + mandibles so the shared attack-swing reads as a lunge;
// wings flap on z-axis pivots.
function buildBugRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group(); // death-fall pivot
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  part(tilt, 0.4, 0.3, 0.5, _bugMat, 0, 0.32, -0.05);      // abdomen
  const bite = new THREE.Group();                          // head + weapon pivot
  bite.position.set(0, 0.36, 0.26);
  tilt.add(bite);
  part(bite, 0.26, 0.22, 0.24, _bugMat, 0, 0, 0);          // head
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(_spiderEyeGeo, _bugEyeMat);
    eye.scale.setScalar(1.4);
    eye.position.set(s * 0.08, 0.03, 0.13);
    bite.add(eye);
  }
  const weapon = part(bite, 0.07, 0.07, 0.2, _fangMat, 0, -0.04, 0.16); // mandibles
  // dangling legs
  for (const s of [-1, 1]) for (const zo of [-0.12, 0.12])
    part(tilt, 0.04, 0.22, 0.04, _bugMat, s * 0.18, 0.2, zo);

  // wings — flap pivots at the shoulder line
  const wingGeo = new THREE.BoxGeometry(0.55, 0.015, 0.3);
  const wingL = new THREE.Group(); wingL.position.set(-0.16, 0.42, 0.05); tilt.add(wingL);
  const wingR = new THREE.Group(); wingR.position.set(0.16, 0.42, 0.05); tilt.add(wingR);
  const wl = new THREE.Mesh(wingGeo, _bugWingMat); wl.position.set(-0.3, 0.02, 0); wl.rotation.y = 0.3; wl.castShadow = true; wingL.add(wl);
  const wr = new THREE.Mesh(wingGeo, _bugWingMat); wr.position.set(0.3, 0.02, 0); wr.rotation.y = -0.3; wr.castShadow = true; wingR.add(wr);

  // aliases: shared reset/death code expects leg/arm pivots — armR=bite
  // gives the head a lunge on attack; legL/legR/armL point at the wings
  return { group, tilt, weapon, wingL, wingR, bite,
           legL: wingL, legR: wingR, armL: wingL, armR: bite };
}

// GORM — a ~2.9 m barbarian warlord. Origin at the feet, faces +z.
// Layered primitive build: fur tunic over leather, pale armor slabs
// (visual only — no damage bonus), horned helm, braided beard, and a
// two-handed axe whose head is the melee "weapon" for reach checks.
function buildBossRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs — fur-lined trousers + heavy boots, pivot at hips
  const legL = limb(tilt, -0.34, 1.15);
  const legR = limb(tilt, 0.34, 1.15);
  part(legL, 0.4, 0.85, 0.44, _bossFur, 0, -0.42, 0);
  part(legL, 0.42, 0.18, 0.5, _bossLeather, 0, -0.88, 0.04);
  part(legR, 0.4, 0.85, 0.44, _bossFur, 0, -0.42, 0);
  part(legR, 0.42, 0.18, 0.5, _bossLeather, 0, -0.88, 0.04);

  // torso — bare chest over a fur tunic, belt with pouches
  part(tilt, 1.0, 0.85, 0.6, _bossSkin, 0, 1.85, 0);
  part(tilt, 1.06, 0.62, 0.66, _bossFur, 0, 1.5, -0.04);
  part(tilt, 1.02, 0.14, 0.62, _bossLeather, 0, 1.28, 0);       // belt
  part(tilt, 0.22, 0.26, 0.18, _bossLeather, -0.36, 1.14, 0.3); // pouches
  part(tilt, 0.22, 0.26, 0.18, _bossLeather, 0.36, 1.14, 0.3);
  // chest strap + metal gorget (armor trim — visual only)
  part(tilt, 0.14, 0.8, 0.64, _bossLeather, -0.28, 1.86, 0.02);
  part(tilt, 0.5, 0.12, 0.4, _bossArmor, 0, 2.24, 0.1);         // gorget

  // pauldrons — the "light armor" read
  part(tilt, 0.55, 0.28, 0.62, _bossArmor, -0.68, 2.32, 0);
  part(tilt, 0.55, 0.28, 0.62, _bossArmor, 0.68, 2.32, 0);
  part(tilt, 0.6, 0.1, 0.66, _bossFur, -0.68, 2.18, 0);         // fur under-rim
  part(tilt, 0.6, 0.1, 0.66, _bossFur, 0.68, 2.18, 0);

  // arms pivot at shoulders
  const armL = limb(tilt, -0.72, 2.3);
  const armR = limb(tilt, 0.72, 2.3);
  part(armL, 0.3, 0.8, 0.34, _bossSkin, 0, -0.4, 0);
  part(armR, 0.3, 0.8, 0.34, _bossSkin, 0, -0.4, 0);
  part(armL, 0.36, 0.5, 0.4, _bossArmor, 0, -0.95, 0);          // bracers
  part(armR, 0.36, 0.5, 0.4, _bossArmor, 0, -0.95, 0);

  // head — helm with horns, glowing eyes, braided beard
  part(tilt, 0.46, 0.42, 0.46, _bossSkin, 0, 2.72, 0);
  part(tilt, 0.52, 0.24, 0.52, _bossArmor, 0, 2.88, 0);         // helm dome
  part(tilt, 0.56, 0.08, 0.56, _bossArmor, 0, 2.8, 0);           // helm rim
  for (const s of [-1, 1]) {
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.55, 6), _bossFur);
    horn.position.set(s * 0.32, 2.98, 0);
    horn.rotation.z = -s * 0.9;
    horn.castShadow = true;
    tilt.add(horn);
    const eye = new THREE.Mesh(_spiderEyeGeo, _bossEyeMat);
    eye.scale.setScalar(1.5);
    eye.position.set(s * 0.12, 2.72, 0.24);
    tilt.add(eye);
  }
  part(tilt, 0.4, 0.34, 0.14, _bossBeard, 0, 2.52, 0.22);       // beard
  part(tilt, 0.36, 0.12, 0.14, _bossBeard, 0, 2.66, 0.24);      // mustache

  // two-handed axe — haft + heavy head; the head is the weapon tip
  const weapon = new THREE.Group();
  weapon.position.set(0, -1.35, 0.2);
  armR.add(weapon);
  const haft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.5, 6), _bossLeather);
  haft.position.set(0, -0.5, 0.1);
  haft.rotation.x = WEAPON_REST_X * 0.6;
  haft.castShadow = true;
  weapon.add(haft);
  const head = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  head.scale.set(0.62, 0.4, 0.12);
  head.position.set(0, -1.12, 0.42);
  head.rotation.x = WEAPON_REST_X * 0.6;
  head.castShadow = true;
  weapon.add(head);
  part(weapon, 0.7, 0.1, 0.16, _bossArmor, 0, -0.98, 0.42);     // axe collar

  return { group, tilt, legL, legR, armL, armR, weapon: head, weaponGroup: weapon };
}

// camp barbarian — ~2.1 m, between a thrall and GORM. Fur + leather,
// light armor trim (visual only), one-handed axe. `female` swaps the
// helm/beard for a braid and narrows the frame slightly.
function buildBarbarianRig(female) {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const s = female ? 0.92 : 1; // frame scale
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w * s, h, d * s);
    m.position.set(x * s, y, z * s);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x * s, y, 0);
    parent.add(g);
    return g;
  };

  // legs — fur trousers + boots, pivot at hips
  const legL = limb(tilt, -0.24, 0.92);
  const legR = limb(tilt, 0.24, 0.92);
  pMesh(legL, pCap(0.14, 0.57), _bossFur, 0, -0.42, 0, s, 1, s * 1.1);
  part(legL, 0.32, 0.14, 0.4, _bossLeather, 0, -0.86, 0.03);
  pMesh(legR, pCap(0.14, 0.57), _bossFur, 0, -0.42, 0, s, 1, s * 1.1);
  part(legR, 0.32, 0.14, 0.4, _bossLeather, 0, -0.86, 0.03);

  // torso — fur tunic capsule over leather, belt + single pouch
  pMesh(tilt, pCap(0.24, 0.32), _bossFur, 0, 1.5, -0.02, 1.5 * s, 1, 0.85 * s);
  part(tilt, 0.72, 0.55, 0.46, _bossSkin, 0, 1.62, 0.04);   // bare chest V
  part(tilt, 0.8, 0.12, 0.52, _bossLeather, 0, 1.24, 0);     // belt
  part(tilt, 0.18, 0.22, 0.15, _bossLeather, 0.3, 1.12, 0.26);
  // shoulder fur mantle + small armor gorget
  part(tilt, 0.85, 0.18, 0.55, _bossFur, 0, 1.94, -0.03);
  part(tilt, 0.4, 0.1, 0.34, _bossArmor, 0, 2.0, 0.12);

  // arms pivot at shoulders
  const armL = limb(tilt, -0.5, 1.86);
  const armR = limb(tilt, 0.5, 1.86);
  pMesh(armL, pCap(0.085, 0.45), _bossSkin, 0, -0.3, 0, s, 1, s * 1.1);
  pMesh(armR, pCap(0.085, 0.45), _bossSkin, 0, -0.3, 0, s, 1, s * 1.1);
  part(armL, 0.28, 0.4, 0.34, _bossFur, 0, -0.72, 0);       // fur bracers
  part(armR, 0.28, 0.4, 0.34, _bossFur, 0, -0.72, 0);

  // head — sphere skull + helm/horn/beard for males, braid for females
  pMesh(tilt, pSph(0.18), _bossSkin, 0, 2.28, 0, 0.95 * s, 1.05, 0.95 * s);
  if (female) {
    part(tilt, 0.42, 0.16, 0.42, _bossLeather, 0, 2.46, 0);  // leather cap
    part(tilt, 0.14, 0.5, 0.14, _bossBeard, -0.14, 2.0, -0.24); // braid down back
    const eyeGeo = new THREE.BoxGeometry(0.07, 0.05, 0.03);
    for (const sd of [-1, 1]) {
      const eye = new THREE.Mesh(eyeGeo, _bossEyeMat);
      eye.position.set(sd * 0.1, 2.28, 0.17);
      tilt.add(eye);
    }
  } else {
    part(tilt, 0.46, 0.2, 0.46, _bossArmor, 0, 2.44, 0);     // helm
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.4, 6), _bossFur);
    horn.position.set(0.26, 2.52, 0);
    horn.rotation.z = -0.8;
    horn.castShadow = true;
    tilt.add(horn);
    part(tilt, 0.34, 0.26, 0.12, _bossBeard, 0, 2.1, 0.18); // short beard
    const eyeGeo = new THREE.BoxGeometry(0.07, 0.05, 0.03);
    for (const sd of [-1, 1]) {
      const eye = new THREE.Mesh(eyeGeo, _bossEyeMat);
      eye.position.set(sd * 0.1, 2.28, 0.17);
      tilt.add(eye);
    }
  }

  // one-handed axe — haft + wedge head; head is the weapon tip
  const weapon = new THREE.Group();
  weapon.position.set(0, -0.85, 0.16);
  armR.add(weapon);
  const haft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.95, 6), _bossLeather);
  haft.position.set(0, -0.3, 0.06);
  haft.rotation.x = WEAPON_REST_X * 0.6;
  haft.castShadow = true;
  weapon.add(haft);
  const head = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  head.scale.set(0.42, 0.3, 0.1);
  head.position.set(0, -0.72, 0.3);
  head.rotation.x = WEAPON_REST_X * 0.6;
  head.castShadow = true;
  weapon.add(head);

  // ~2.0 m tall — a head taller than a thrall, nowhere near GORM's bulk
  group.scale.setScalar(0.8);
  return { group, tilt, legL, legR, armL, armR, weapon: head };
}

// Combine enforcer — ~1.9 m armored contractor. Plate armor over a dark
// under-suit, helmet with a cyan visor slit, baton in the right hand.
// faction:'combine' (via ENEMY_KINDS) keeps it passive until provoked.
function buildEnforcerRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);

  // waist pivot — torso/arms/head live under `chest` so they can yaw
  // independently of the legs (upper-body turns); `neck` adds a head
  // counter-rotation on top. Both default to 0 — enemy AI never touches
  // them, so patrol poses are unchanged.
  const chest = new THREE.Group();
  chest.position.set(0, 1.08, 0);
  tilt.add(chest);
  const neck = new THREE.Group();
  neck.position.set(0, 0.8, 0);   // chest-local → tilt-space y ≈ 1.88
  chest.add(neck);

  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips — stay on `tilt`, below the waist pivot
  const legL = limb(tilt, -0.2, 0.95);
  const legR = limb(tilt, 0.2, 0.95);
  pMesh(legL, pCap(0.12, 0.66), _enfDark, 0, -0.45, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.12, 0.66), _enfDark, 0, -0.45, 0, 1, 1, 1.15);
  part(legL, 0.3, 0.14, 0.38, _enfArmor, 0, -0.88, 0.04);  // boots
  part(legR, 0.3, 0.14, 0.38, _enfArmor, 0, -0.88, 0.04);

  // torso — chest-local y = tilt-y − 1.08
  pMesh(chest, pCap(0.21, 0.3), _enfDark, 0, 0.27, 0, 1.35, 1, 0.8);
  part(chest, 0.74, 0.56, 0.48, _enfArmor, 0, 0.36, 0.02);  // chest plate
  part(chest, 0.52, 0.12, 0.5, _enfArmor, 0, 0.02, 0);        // belt plate
  part(chest, 0.3, 0.16, 0.44, _enfArmor, -0.46, 0.64, 0);  // pauldrons
  part(chest, 0.3, 0.16, 0.44, _enfArmor, 0.46, 0.64, 0);

  // arms pivot at the shoulders — chest-local y = 1.68 − 1.08 = 0.60
  const armL = limb(chest, -0.48, 0.60);
  const armR = limb(chest, 0.48, 0.60);
  pMesh(armL, pCap(0.07, 0.46), _enfDark, 0, -0.3, 0, 1, 1, 1.15);
  pMesh(armR, pCap(0.07, 0.46), _enfDark, 0, -0.3, 0, 1, 1, 1.15);
  part(armL, 0.26, 0.4, 0.32, _enfArmor, 0, -0.72, 0);     // bracers
  part(armR, 0.26, 0.4, 0.32, _enfArmor, 0, -0.72, 0);

  // head + helmet + visor slit — neck-local y = tilt-y − 1.88
  pMesh(neck, pSph(0.16), _enfDark, 0, 0.10, 0, 0.95, 1.05, 0.95);
  part(neck, 0.44, 0.2, 0.44, _enfArmor, 0, 0.26, 0);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.06), _enfVisor);
  visor.position.set(0, 0.14, 0.19);
  neck.add(visor);

  // Upgraded multi-part tactical shock baton / club (procedural PBR scratched steel + polymer grip)
  const wpMats = _getEnemyWeaponPbrMats();
  const batonG = new THREE.Group();
  batonG.position.set(0, -0.88, 0.16);
  batonG.rotation.x = WEAPON_REST_X * 0.5;
  armR.add(batonG);
  const bPommel = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.030, 0.05, 8), wpMats.scratchedSteel);
  bPommel.position.set(0, 0.30, 0);
  batonG.add(bPommel);
  const bGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.24, 8), wpMats.polymer);
  bGrip.position.set(0, 0.16, 0);
  batonG.add(bGrip);
  const bCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.038, 0.05, 8), wpMats.scratchedSteel);
  bCollar.position.set(0, 0.02, 0);
  batonG.add(bCollar);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.048, 0.42, 8), wpMats.gunmetal);
  shaft.position.set(0, -0.20, 0);
  shaft.castShadow = true;
  batonG.add(shaft);
  const bBand = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.050, 0.06, 8), wpMats.scratchedSteel);
  bBand.position.set(0, -0.34, 0);
  batonG.add(bBand);
  const weapon = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.046, 0.18, 8), wpMats.scratchedSteel);
  weapon.position.set(0, -0.46, 0);
  weapon.castShadow = true;
  batonG.add(weapon);

  return { group, tilt, chest, neck, legL, legR, armL, armR, weapon, weaponGroup: batonG };
}

let _enemyWpPbrMats = null;
function _getEnemyWeaponPbrMats() {
  if (_enemyWpPbrMats) return _enemyWpPbrMats;
  if (typeof _buildFpWeaponMaterials === 'function') {
    _enemyWpPbrMats = _buildFpWeaponMaterials();
    return _enemyWpPbrMats;
  }
  const mkTex = (drawFn, isColor) => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    if (ctx) drawFn(ctx, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    if (isColor && typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
    tex.needsUpdate = true;
    return tex;
  };
  const gmMap = mkTex((ctx, s) => {
    ctx.fillStyle = '#313740'; ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 2) {
      ctx.fillStyle = (y % 4 === 0) ? 'rgba(205,218,232,0.09)' : 'rgba(12,14,18,0.12)';
      ctx.fillRect(0, y, s, 1);
    }
  }, true);
  const gmRough = mkTex((ctx, s) => {
    ctx.fillStyle = '#5c5c5c'; ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 3) {
      ctx.fillStyle = (y % 6 === 0) ? '#444444' : '#787878';
      ctx.fillRect(0, y, s, 1);
    }
  }, false);
  const polyMap = mkTex((ctx, s) => {
    ctx.fillStyle = '#1f2328'; ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 6) {
      for (let x = 0; x < s; x += 6) {
        ctx.fillStyle = 'rgba(255,255,255,0.07)'; ctx.fillRect(x, y, 2, 2);
      }
    }
  }, true);
  const polyBump = mkTex((ctx, s) => {
    ctx.fillStyle = '#707070'; ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 6) {
      for (let x = 0; x < s; x += 6) {
        ctx.fillStyle = '#b4b4b4'; ctx.fillRect(x, y, 2, 2);
      }
    }
  }, false);
  const stMap = mkTex((ctx, s) => {
    ctx.fillStyle = '#68707a'; ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = 'rgba(220,230,240,0.4)';
    for (let i = 0; i < 36; i++) {
      const x = (i * 37) % s, y = (i * 53) % s;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 24, y + ((i % 3) - 1) * 6); ctx.stroke();
    }
  }, true);
  const wdMap = mkTex((ctx, s) => {
    ctx.fillStyle = '#523620'; ctx.fillRect(0, 0, s, s);
    for (let x = 0; x < s; x += 3) {
      ctx.fillStyle = (x % 6 === 0) ? 'rgba(26,14,6,0.28)' : 'rgba(145,105,68,0.16)';
      ctx.fillRect(x, 0, 1, s);
    }
  }, true);
  _enemyWpPbrMats = {
    gunmetal: new THREE.MeshStandardMaterial({ color: 0xffffff, map: gmMap, roughnessMap: gmRough, bumpMap: gmRough, bumpScale: 0.002, metalness: 0.86, roughness: 1.0, side: THREE.FrontSide }),
    polymer: new THREE.MeshStandardMaterial({ color: 0xffffff, map: polyMap, bumpMap: polyBump, bumpScale: 0.003, metalness: 0.08, roughness: 0.84, side: THREE.FrontSide }),
    scratchedSteel: new THREE.MeshStandardMaterial({ color: 0xffffff, map: stMap, bumpMap: stMap, bumpScale: 0.003, metalness: 0.84, roughness: 0.42, side: THREE.FrontSide }),
    wood: new THREE.MeshStandardMaterial({ color: 0xffffff, map: wdMap, bumpMap: wdMap, bumpScale: 0.003, metalness: 0.04, roughness: 0.78, side: THREE.FrontSide }),
  };
  return _enemyWpPbrMats;
}

// Combine cop — ~1.8 m patrol officer. Navy uniform, cap, duty belt,
// pistol in the right hand. The pistol is a weaponGroup so TK can peel
// it off like the warlord's axe; disarmed, the officer still throws punches.
function buildCopRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips
  const legL = limb(tilt, -0.18, 0.88);
  const legR = limb(tilt, 0.18, 0.88);
  pMesh(legL, pCap(0.105, 0.63), _copPants, 0, -0.42, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.105, 0.63), _copPants, 0, -0.42, 0, 1, 1, 1.15);

  // torso — navy under-suit capsule, duty belt, chest rig stay boxed
  pMesh(tilt, pCap(0.19, 0.28), _copCloth, 0, 1.28, 0, 1.3, 1, 0.78);
  part(tilt, 0.6, 0.14, 0.38, _copPants, 0, 0.98, 0);        // belt
  part(tilt, 0.44, 0.4, 0.4, _copCloth, 0, 1.42, 0.02);       // vest panel
  part(tilt, 0.16, 0.2, 0.14, _copPants, -0.3, 1.32, 0.22);  // pouches
  part(tilt, 0.16, 0.2, 0.14, _copPants, 0.3, 1.32, 0.22);

  // arms pivot at the shoulders
  const armL = limb(tilt, -0.4, 1.56);
  const armR = limb(tilt, 0.4, 1.56);
  pMesh(armL, pCap(0.06, 0.44), _copCloth, 0, -0.28, 0, 1, 1, 1.1);
  pMesh(armR, pCap(0.06, 0.44), _copCloth, 0, -0.28, 0, 1, 1, 1.1);

  // head + cap + eyes — sphere skull under the cap
  pMesh(tilt, pSph(0.16), _skinMat, 0, 1.86, 0, 0.95, 1.08, 0.95);
  part(tilt, 0.42, 0.12, 0.42, _copCap, 0, 2.04, 0);          // cap crown
  part(tilt, 0.44, 0.04, 0.3, _copCap, 0, 1.99, 0.14);        // cap brim
  const eyeGeo = new THREE.BoxGeometry(0.07, 0.05, 0.03);
  for (const sd of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, _eyeMat);
    eye.position.set(sd * 0.05, 1.87, 0.15);
    tilt.add(eye);
  }

  // Upgraded multi-part tactical pistol — brushed gunmetal slide, polymer grip & frame,
  // trigger guard, steel barrel, sights; the muzzle is the melee/fire "weapon" tip
  const wpMats = _getEnemyWeaponPbrMats();
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.56, 0.14);
  armR.add(weaponG);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.036, 0.25), wpMats.polymer);
  frame.position.set(0, -0.004, 0.10);
  frame.castShadow = true;
  weaponG.add(frame);
  const slide = new THREE.Mesh(new THREE.BoxGeometry(0.060, 0.052, 0.27), wpMats.gunmetal);
  slide.position.set(0, 0.036, 0.11);
  slide.castShadow = true;
  weaponG.add(slide);
  const slideTop = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.014, 0.265), wpMats.gunmetal);
  slideTop.position.set(0, 0.066, 0.11);
  weaponG.add(slideTop);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.15, 0.076), wpMats.polymer);
  grip.position.set(0, -0.074, -0.018);
  grip.rotation.x = 0.26;
  weaponG.add(grip);
  const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.018, 0.082), wpMats.gunmetal);
  magBase.position.set(0, -0.148, -0.036);
  magBase.rotation.x = 0.26;
  weaponG.add(magBase);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.014, 0.085), wpMats.polymer);
  guard.position.set(0, -0.048, 0.065);
  weaponG.add(guard);
  const sightF = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.016, 0.018), wpMats.scratchedSteel);
  sightF.position.set(0, 0.078, 0.22);
  weaponG.add(sightF);
  const weapon = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.09, 8), wpMats.scratchedSteel);
  weapon.rotation.x = Math.PI * 0.5;
  weapon.position.set(0, 0.036, 0.28);   // muzzle
  weaponG.add(weapon);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

// Combine rifleman — ~1.95 m contractor. Olive fatigues, plate carrier,
// helmet with amber visor, assault rifle in the right hand. Heavier and
// better armored than the cop; his rifle is TK-seizable like the pistol.
function buildRiflemanRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips
  const legL = limb(tilt, -0.2, 0.98);
  const legR = limb(tilt, 0.2, 0.98);
  pMesh(legL, pCap(0.115, 0.71), _rifPants, 0, -0.47, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.115, 0.71), _rifPants, 0, -0.47, 0, 1, 1, 1.15);
  part(legL, 0.3, 0.12, 0.36, _rifArmor, 0, -0.92, 0.03);  // knee pads/boots
  part(legR, 0.3, 0.12, 0.36, _rifArmor, 0, -0.92, 0.03);

  // torso — fatigues capsule under the plate carrier
  pMesh(tilt, pCap(0.21, 0.3), _rifCloth, 0, 1.42, 0, 1.35, 1, 0.8);
  part(tilt, 0.74, 0.6, 0.46, _rifArmor, 0, 1.5, 0.03);     // carrier
  part(tilt, 0.5, 0.14, 0.48, _rifArmor, 0, 1.16, 0);        // belt plate
  part(tilt, 0.34, 0.16, 0.46, _rifArmor, -0.5, 1.8, 0);    // pauldrons
  part(tilt, 0.34, 0.16, 0.46, _rifArmor, 0.5, 1.8, 0);
  part(tilt, 0.2, 0.26, 0.16, _rifCloth, -0.36, 1.32, 0.24);// mag pouches
  part(tilt, 0.2, 0.26, 0.16, _rifCloth, 0.36, 1.32, 0.24);

  // arms pivot at the shoulders
  const armL = limb(tilt, -0.5, 1.74);
  const armR = limb(tilt, 0.5, 1.74);
  pMesh(armL, pCap(0.07, 0.48), _rifCloth, 0, -0.31, 0, 1, 1, 1.15);
  pMesh(armR, pCap(0.07, 0.48), _rifCloth, 0, -0.31, 0, 1, 1, 1.15);
  part(armL, 0.27, 0.42, 0.32, _rifArmor, 0, -0.74, 0);     // bracers
  part(armR, 0.27, 0.42, 0.32, _rifArmor, 0, -0.74, 0);

  // head + helmet + amber visor slit — sphere skull under the helm
  pMesh(tilt, pSph(0.17), _skinMat, 0, 2.06, 0, 0.95, 1.05, 0.95);
  part(tilt, 0.46, 0.22, 0.46, _rifArmor, 0, 2.24, 0);      // helmet
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.05, 0.06), _rifVisor);
  visor.position.set(0, 2.08, 0.19);
  tilt.add(visor);

  // Upgraded multi-part PBR Combine tactical assault rifle (replaces primitive box gun)
  const { weaponGroup: weaponG, weapon } = _buildEnemyMultiPartRifle('tactical');
  weaponG.position.set(0, -0.62, 0.16);
  armR.add(weaponG);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

// Shared multi-part PBR rifle builder for armed enemy troops ('tactical' for rifleman, 'scavenged' for rebel_rifle)
function _buildEnemyMultiPartRifle(variant) {
  const wpMats = _getEnemyWeaponPbrMats();
  const isScav = variant === 'scavenged';
  const stockMat = isScav ? wpMats.wood : wpMats.polymer;
  const guardMat = isScav ? wpMats.wood : wpMats.polymer;
  const upperMat = wpMats.gunmetal;
  const accentMat = wpMats.scratchedSteel;

  const weaponG = new THREE.Group();
  const addBox = (w, h, d, mat, x, y, z, rx) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    m.castShadow = true;
    weaponG.add(m);
    return m;
  };
  const addCyl = (rt, rb, len, mat, x, y, z, segs) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, segs || 10), mat);
    m.rotation.x = Math.PI * 0.5;
    m.position.set(x, y, z);
    m.castShadow = true;
    weaponG.add(m);
    return m;
  };

  // Upper & lower receiver
  addBox(0.068, 0.064, 0.34, upperMat, 0, 0.032, 0.04);
  addBox(0.062, 0.052, 0.28, wpMats.polymer, 0, -0.018, 0.03);
  // Top tactical picatinny rail / dust cover
  addBox(0.044, 0.016, 0.31, accentMat, 0, 0.070, 0.05);
  // Handguard / barrel shroud + gas tube
  addBox(0.066, 0.066, 0.26, guardMat, 0, 0.022, 0.32);
  addCyl(0.014, 0.014, 0.24, accentMat, 0, 0.060, 0.33, 8);
  // Free-float steel barrel
  addCyl(0.019, 0.021, 0.34, upperMat, 0, 0.034, 0.52, 10);
  // Angled pistol grip & trigger guard
  addBox(0.046, 0.145, 0.068, wpMats.polymer, 0, -0.092, -0.055, 0.28);
  addBox(0.024, 0.014, 0.088, wpMats.polymer, 0, -0.058, 0.018);
  // Curved magazine & baseplate
  addBox(0.048, 0.20, 0.092, isScav ? accentMat : wpMats.polymer, 0, -0.145, 0.115, 0.22);
  addBox(0.054, 0.018, 0.098, upperMat, 0, -0.242, 0.136, 0.22);
  // Shoulder stock + buttpad
  addBox(0.056, 0.095, 0.24, stockMat, 0, -0.008, -0.24, isScav ? -0.08 : 0);
  addBox(0.060, 0.125, 0.032, upperMat, 0, -0.018, -0.365);
  // Compact optic / iron sights
  if (!isScav) {
    addBox(0.042, 0.044, 0.082, upperMat, 0, 0.098, 0.03);
    addBox(0.014, 0.028, 0.018, accentMat, 0, 0.082, 0.44);
  } else {
    addBox(0.022, 0.026, 0.024, accentMat, 0, 0.084, -0.04);
    addBox(0.014, 0.036, 0.018, accentMat, 0, 0.072, 0.56);
  }
  // Muzzle brake / flash hider (returned as `weapon` tip for gunShot origin)
  const weapon = addCyl(0.024, 0.022, 0.095, accentMat, 0, 0.034, 0.71, 10);

  return { weaponGroup: weaponG, weapon };
}

// Rebel foot soldier — ~1.75 m. Scavenged hoodie, balaclava, lead
// pipe. The List's melee answer: no plate, just nerve and scrap.
function buildRebelMeleeRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips
  const legL = limb(tilt, -0.18, 0.85);
  const legR = limb(tilt, 0.18, 0.85);
  pMesh(legL, pCap(0.105, 0.61), _rebPants, 0, -0.41, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.105, 0.61), _rebPants, 0, -0.41, 0, 1, 1, 1.15);

  // torso — hoodie capsule under jacket layer + sling strap
  pMesh(tilt, pCap(0.19, 0.26), _rebCloth, 0, 1.24, 0, 1.3, 1, 0.8);
  part(tilt, 0.5, 0.5, 0.42, _rebDark, 0, 1.3, 0.02);
  part(tilt, 0.44, 0.34, 0.44, _rebGear, 0, 1.38, 0.04);

  // arms pivot at the shoulders — red armband on the left
  const armL = limb(tilt, -0.41, 1.52);
  const armR = limb(tilt, 0.41, 1.52);
  pMesh(armL, pCap(0.06, 0.44), _rebCloth, 0, -0.28, 0, 1, 1, 1.1);
  pMesh(armR, pCap(0.06, 0.44), _rebCloth, 0, -0.28, 0, 1, 1, 1.1);
  part(armL, 0.19, 0.1, 0.21, _rebRed, 0, -0.5, 0);

  // head + balaclava + eyes — sphere skull under the mask
  pMesh(tilt, pSph(0.155), _skinMat, 0, 1.8, 0, 0.95, 1.05, 0.95);
  part(tilt, 0.38, 0.16, 0.38, _rebMask, 0, 1.9, 0.02);
  part(tilt, 0.36, 0.2, 0.36, _rebDark, 0, 1.98, 0);
  const eyeGeo = new THREE.BoxGeometry(0.07, 0.05, 0.03);
  for (const sd of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, _rebEye);
    eye.position.set(sd * 0.05, 1.81, 0.14);
    tilt.add(eye);
  }

  // Upgraded multi-part reinforced rebel war club — weathered wood shaft, wrapped grip,
  // forged steel pommel, collar, twin reinforcement bands & bolted flanges
  const wpMats = _getEnemyWeaponPbrMats();
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.56, 0.14);
  armR.add(weaponG);
  const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.028, 0.05, 8), wpMats.scratchedSteel);
  pommel.rotation.x = Math.PI * 0.5;
  pommel.position.set(0, 0, -0.04);
  weaponG.add(pommel);
  const wrap = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.22, 8), wpMats.polymer);
  wrap.rotation.x = Math.PI * 0.5;
  wrap.position.set(0, 0, 0.08);
  weaponG.add(wrap);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.040, 0.036, 0.04, 8), wpMats.scratchedSteel);
  collar.rotation.x = Math.PI * 0.5;
  collar.position.set(0, 0, 0.20);
  weaponG.add(collar);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.032, 0.46, 10), wpMats.wood);
  shaft.rotation.x = Math.PI * 0.5;
  shaft.position.set(0, 0, 0.44);
  shaft.castShadow = true;
  weaponG.add(shaft);
  const bandA = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.052, 0.045, 10), wpMats.scratchedSteel);
  bandA.rotation.x = Math.PI * 0.5;
  bandA.position.set(0, 0, 0.54);
  weaponG.add(bandA);
  const bandB = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.060, 0.05, 10), wpMats.scratchedSteel);
  bandB.rotation.x = Math.PI * 0.5;
  bandB.position.set(0, 0, 0.65);
  bandB.castShadow = true;
  weaponG.add(bandB);
  const weapon = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.056, 0.06, 8), wpMats.scratchedSteel);
  weapon.rotation.x = Math.PI * 0.5;
  weapon.position.set(0, 0, 0.71);   // reinforced crown = melee tip
  weaponG.add(weapon);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

// Rebel gunner — ~1.85 m. Canvas jacket, balaclava, red armband,
// scavenged rifle. The List's ranged answer — slower than Combine
// issue but it still bites, and the rifle peels off like any weapon.
function buildRebelGunRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(_enemyUnitGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent, x, y) => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    parent.add(g);
    return g;
  };

  // legs pivot at the hips
  const legL = limb(tilt, -0.19, 0.9);
  const legR = limb(tilt, 0.19, 0.9);
  pMesh(legL, pCap(0.11, 0.64), _rebPants, 0, -0.43, 0, 1, 1, 1.15);
  pMesh(legR, pCap(0.11, 0.64), _rebPants, 0, -0.43, 0, 1, 1, 1.15);

  // torso — jacket capsule over hoodie, chest strap, red armband on left arm
  pMesh(tilt, pCap(0.2, 0.28), _rebCloth, 0, 1.32, 0, 1.3, 1, 0.8);
  part(tilt, 0.52, 0.3, 0.44, _rebDark, 0, 1.18, 0.02);
  part(tilt, 0.46, 0.1, 0.46, _rebGear, 0, 1.5, 0.03);   // strap
  part(tilt, 0.2, 0.3, 0.18, _rebGear, -0.34, 1.3, 0.22); // pouch

  // arms pivot at the shoulders
  const armL = limb(tilt, -0.43, 1.6);
  const armR = limb(tilt, 0.43, 1.6);
  pMesh(armL, pCap(0.065, 0.45), _rebCloth, 0, -0.29, 0, 1, 1, 1.1);
  pMesh(armR, pCap(0.065, 0.45), _rebCloth, 0, -0.29, 0, 1, 1, 1.1);
  part(armL, 0.2, 0.1, 0.22, _rebRed, 0, -0.52, 0);

  // head + balaclava + eyes — sphere skull under the mask
  pMesh(tilt, pSph(0.165), _skinMat, 0, 1.88, 0, 0.95, 1.05, 0.95);
  part(tilt, 0.39, 0.16, 0.39, _rebMask, 0, 1.98, 0.02);
  part(tilt, 0.37, 0.2, 0.37, _rebDark, 0, 2.06, 0);
  const eyeGeo = new THREE.BoxGeometry(0.07, 0.05, 0.03);
  for (const sd of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, _rebEye);
    eye.position.set(sd * 0.05, 1.89, 0.15);
    tilt.add(eye);
  }

  // Upgraded multi-part PBR scavenged rebel carbine (weathered wood + brushed gunmetal + scratched steel)
  const { weaponGroup: weaponG, weapon } = _buildEnemyMultiPartRifle('scavenged');
  weaponG.position.set(0, -0.6, 0.16);
  armR.add(weaponG);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

// Ground height for troops — prefers Master Planner surfaceHeightAt when available
function enemyGroundHeight(x, z) {
  const y = (typeof surfaceHeightAt === 'function') ? surfaceHeightAt(x, z) : heightAt(x, z);
  return Number.isFinite(y) ? y : 0;
}

// Check if (x, z[, y]) lies inside any legacy building OR Master Planner rotated-OBB building
function enemyInsideBuilding(x, z, pad, y) {
  const r = pad !== undefined ? pad : 1.0;
  if (typeof insideAnyBuilding === 'function' && insideAnyBuilding(x, z, r)) return true;
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed &&
      MASTER_PLANNER.spatial && typeof MASTER_PLANNER.spatial.queryPoint === 'function') {
    const hits = MASTER_PLANNER.spatial.queryPoint(x, z, ['building'], r + 0.25);
    for (let i = 0; i < hits.length; i++) {
      const rec = hits[i];
      const o = rec && rec.obb;
      if (!o || (rec.data && rec.data.collapsed)) continue;
      if (y !== undefined && (y < o.y0 - 0.1 || y > o.y1 + 0.1)) continue;
      const dx = x - o.x, dz = z - o.z;
      const lx = dx * o.cos - dz * o.sin;
      const lz = dx * o.sin + dz * o.cos;
      if (Math.abs(lx) <= o.hx + r && Math.abs(lz) <= o.hz + r) return true;
    }
  }
  return false;
}

// Build a clean 3–4 waypoint patrol loop around (hx, hz) in open space
function buildEnemyPatrol(hx, hz) {
  const pts = [{ x: hx, z: hz }];
  const baseAng = ((Math.abs(Math.round(hx * 7 + hz * 13)) % 360) * Math.PI) / 180;
  const dists = [7.5, 10.5, 8.5];
  for (let i = 0; i < 3; i++) {
    const ang = baseAng + (i * Math.PI * 2) / 3;
    const rad = dists[i];
    let wx = hx + Math.cos(ang) * rad;
    let wz = hz + Math.sin(ang) * rad;
    if (enemyInsideBuilding(wx, wz, 1.3)) {
      // Pull halfway back toward home or rotate slightly to stay in open street/plaza
      let found = false;
      for (let t = 1; t <= 6; t++) {
        const a2 = ang + (t % 2 === 0 ? 1 : -1) * Math.ceil(t / 2) * 0.45;
        const r2 = rad * (t > 3 ? 0.55 : 0.82);
        const tx = hx + Math.cos(a2) * r2;
        const tz = hz + Math.sin(a2) * r2;
        if (!enemyInsideBuilding(tx, tz, 1.3)) { wx = tx; wz = tz; found = true; break; }
      }
      if (!found) continue;
    }
    pts.push({ x: wx, z: wz });
  }
  return pts;
}

function initEnemies() {
  for (const s of ENEMY_SPAWNS) spawnEnemy(s.x, s.z, s.type, s.g, s.v);
}

// keep spawns/respawns out of the player's face and outside all buildings
function enemySpawnClear(x, z) {
  const pp = (typeof player !== 'undefined' && player.pos) ? player.pos : { x: SPAWN.x, z: SPAWN.z };
  const dx = x - pp.x, dz = z - pp.z;
  const d = Math.hypot(dx, dz);
  if (d < 10) {
    const a = d > 0.001 ? Math.atan2(dz, dx) : Math.random() * Math.PI * 2;
    for (let i = 0; i < 10; i++) {
      const rr = 12 + i * 2.5;
      const nx = pp.x + Math.cos(a + (i ? (Math.random() - 0.5) * 0.9 : 0)) * rr;
      const nz = pp.z + Math.sin(a + (i ? (Math.random() - 0.5) * 0.9 : 0)) * rr;
      if (!enemyInsideBuilding(nx, nz, 1.3)) return [nx, nz];
      if (i === 9) return [nx, nz];
    }
  }
  if (enemyInsideBuilding(x, z, 1.3)) {
    for (let i = 0; i < 24; i++) {
      const a = i * 2.39996, r = 4 + Math.floor(i / 4) * 4.5; // golden-angle spiral out
      const nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
      if (!enemyInsideBuilding(nx, nz, 1.3)) return [nx, nz];
    }
  }
  return [x, z];
}

function spawnEnemy(x, z, kind, g, variant) {
  let live = 0;
  for (const e of enemies) if (!e.dead) live++;
  if (live >= ENEMY_MAX) return null;
  [x, z] = enemySpawnClear(x, z);
  kind = ENEMY_KINDS[kind] ? kind : 'zombie';
  const stats = ENEMY_KINDS[kind];
  const isSpider = kind === 'spider', isBug = kind === 'bug', isBoss = kind === 'boss', isBarb = kind === 'barbarian';
  const isGiant = kind === 'icegiant', isEnf = kind === 'enforcer';
  const isCop = kind === 'cop', isRif = kind === 'rifleman';
  const isRebM = kind === 'rebel', isRebG = kind === 'rebel_rifle';
  const lift = isGiant ? 20 : isBoss ? 1.7 : isBug ? 0.9 : isSpider ? 0.35 : isBarb ? 0.85 : isEnf ? 0.95 : isCop ? 0.88 : isRif ? 0.98 : isRebM ? 0.8 : isRebG ? 0.9 : 0.75; // physics-center height above ground
  const y = enemyGroundHeight(x, z) + lift + (isBug ? BUG_SPAWN_ALT : 0);
  const rig = isGiant ? buildIceGiantRig() : isBoss ? buildBossRig() : isEnf ? buildEnforcerRig() : isCop ? buildCopRig() : isRif ? buildRiflemanRig() : isRebM ? buildRebelMeleeRig() : isRebG ? buildRebelGunRig() : isBarb ? buildBarbarianRig(g === 'f') : isBug ? buildBugRig() : isSpider ? buildSpiderRig() : buildEnemyRig();
  // rig origin is at the ground — body center sits `lift` up
  rig.group.position.set(x, y - lift, z);
  scene.add(rig.group);
  const hitMeshes = [];
  rig.group.traverse(o => { if (o.isMesh) hitMeshes.push(o); });

  const body = new CANNON.Body({ mass: 0 });
  body.type = CANNON.Body.KINEMATIC;
  body.allowSleep = false; // kinematic AI bodies are driven by velocity; Cannon sleep would freeze patrol/chase permanently
  body.collisionFilterMask = ~8; // never cannon-collide with huts (group 8) — riders overlap them by design; AABB grid handles enemy-vs-hut
  body.addShape(new CANNON.Box(new CANNON.Vec3(
    isGiant ? 5.4 : isBoss ? 0.78 : isEnf ? 0.5 : isBarb ? 0.5 : isSpider ? 0.55 : 0.45,
    isGiant ? 19.5 : isBoss ? 1.5 : isBug ? 0.4 : isBarb ? 0.9 : lift * 0.9,
    isSpider || isBug || isBoss || isGiant ? (isGiant ? 5.0 : isBoss ? 0.68 : 0.55) : isBarb ? 0.45 : isEnf ? 0.42 : 0.35)));
  body.position.set(x, y, z);
  PHYS_WORLD.addBody(body);

  const patrolPts = buildEnemyPatrol(x, z);
  const e = {
    mesh: rig.group, body, held: false,
    hitMeshes,
    legL: rig.legL, legR: rig.legR, armL: rig.armL, armR: rig.armR,
    tilt: rig.tilt, weapon: rig.weapon,
    kind, stats, lift, legs: rig.legs || null, boss: isBoss || isGiant,
    faction: stats.faction || null, provoked: false,
    storyTag: null, noRespawn: false,
    thrower: kind === 'barbarian' && variant === 'thrower',
    bossName: isGiant ? 'JOTUN' : 'GORM', iceAegis: false,
    ridingHut: null, rideOX: 0, rideOZ: 0, rideY: 0, tkSlowT: 0, pinned: false,
    wings: rig.wingL ? { l: rig.wingL, r: rig.wingR } : null,
    hoverBob: isBug ? BUG_SPAWN_ALT : 0, spitN: 0,
    walkT: Math.random() * 6, dieT: -1,
    loco: (typeof locoCreateState === 'function') ? locoCreateState(x, z, Math.random() * Math.PI * 2) : null,
    hp: stats.hp, maxHp: stats.hp,
    dead: false, respawnT: 0,
    hx: x, hz: z, phase: Math.random() * Math.PI * 2,
    patrolPts, patrolIdx: patrolPts.length > 1 ? 1 : 0, patrolPause: 0,
    aiState: 'patrol',
    investigatePos: null,
    investigateT: 0,
    investigateScanT: 0,
    investigateScanning: false,
    investigateReason: '',
    investigateBlockedT: 0,
    _investigateBaseYaw: 0,
    _alertSprite: null,
    _alertMode: '',
    facingYaw: Math.random() * Math.PI * 2,
    searchAng: Math.random() * Math.PI * 2,
    // Telekinesis reaction & 3D physics tumble state
    tkState: 'none', // 'none' | 'grab' | 'push' | 'throw' | 'heavy_grab' | 'heavy_throw'
    tkStateT: 0,
    tumbleActive: false,
    tumblePitch: 0, tumbleRoll: 0, tumbleYaw: 0,
    tumbleVx: 0, tumbleVy: 0, tumbleVz: 0,
    recoverT: 0,
    wallHits: 0, groundHits: 0,
    lastWallHitT: -10, lastGroundHitT: -10,
    _prevX: x, _prevZ: z,
    attackCd: 0, kbx: 0, kbz: 0, kbT: 0, vy: 0,
    swingT: 0, vis: true,
  };
  rig.group.rotation.y = e.facingYaw;
  body.__enemy = e;
  rig.group.traverse(o => { o.userData.enemy = e; });
  body.addEventListener('collide', (ev) => onEnemyCollide(e, ev));
  enemies.push(e);

  // GLB character model — a skinned mesh replaces the primitive body
  // visuals for humanoid kinds. The primitive rig stays in the scene
  // (invisible) carrying the logic pivots; its weapon group is re-seated on
  // the model's hand slot so TK seize/throw keeps working. Models stream in
  // async — enemies spawned before their GLB parses keep _glbRig and retry
  // in updateEnemies until the cache fills.
  const ckind = typeof CHAR_KIND !== 'undefined' ? CHAR_KIND[kind] : null;
  if (ckind) {
    e._glbRig = { tilt: rig.tilt, weaponGroup: rig.weaponGroup };
    attachEnemyGLB(e);
  }
  if (isBoss) initBossAxe(e, rig);
  else if (kind === 'zombie') initEnemyWeapon(e, rig, { mass: 3, seizeMass: 15, support: 0.12, he: new CANNON.Vec3(0.07, 0.42, 0.07) });
  else if (isCop) initEnemyWeapon(e, rig, { mass: 6, seizeMass: 45, support: 0.15, he: new CANNON.Vec3(0.08, 0.09, 0.28) });
  else if (isRif) initEnemyWeapon(e, rig, { mass: 9, seizeMass: 70, support: 0.2, he: new CANNON.Vec3(0.09, 0.12, 0.55) });
  else if (isRebM) initEnemyWeapon(e, rig, { mass: 5, seizeMass: 25, support: 0.13, he: new CANNON.Vec3(0.06, 0.06, 0.6) });
  else if (isRebG) initEnemyWeapon(e, rig, { mass: 8, seizeMass: 55, support: 0.18, he: new CANNON.Vec3(0.09, 0.12, 0.6) });
  return e;
}

// Attach the cached GLB model to a spawned enemy — hides the primitive
// body meshes (weapon groups stay visible and move to the hand slot),
// rebuilds hitMeshes against the skinned surface, and seeds e.gltf for the
// animation driver in updateEnemies. Safe to call repeatedly; no-ops once
// attached or while the GLB is still parsing.
function attachEnemyGLB(e) {
  const ckind = typeof CHAR_KIND !== 'undefined' ? CHAR_KIND[e.kind] : null;
  const rr = e._glbRig;
  if (!ckind || e.gltf || !rr || typeof charGLBSpawn !== 'function') return;
  const glb = charGLBSpawn(ckind.key, ckind.height, { tint: ckind.tint });
  if (!glb) return;
  const keep = new Set();
  if (rr.weaponGroup) {
    rr.weaponGroup.visible = true;
    rr.weaponGroup.traverse(o => {
      keep.add(o);
      if (o.isMesh) { o.visible = true; o.castShadow = true; }
    });
  }
  rr.tilt.traverse(o => { if (o.isMesh && !keep.has(o)) o.visible = false; });
  rr.tilt.add(glb.root);
  charGLBAttachWeapon(glb, rr.weaponGroup, null, e.mesh);
  e.gltf = glb;
  // hitMeshes intentionally keeps the primitive rig meshes — the GLB's
  // skinned surfaces can't be raycast in this three rev (verts are
  // bone-driven, geometry bounds degenerate), while the hidden
  // primitives still animate with the rig and raycast fine.
}

// ---------- the warlord's axe — detachable TK weapon ----------
// Lives in the right hand until seized. Seizing needs 200 kg of lift
// mastery but the axe itself only weighs 50 kg once free.
const _axeV = new THREE.Vector3();
function initBossAxe(e, rig) {
  return initEnemyWeapon(e, rig, { mass: 50, seizeMass: 200, support: 0.3, he: new CANNON.Vec3(0.28, 0.85, 0.28) });
}
// generic detachable weapon — boss axe, zombie blade, future enemy arms.
// Seized via the same 'axe' TK path; updateAxes/axeReattach are generic.
function initEnemyWeapon(e, rig, o) {
  const group = rig.weaponGroup;
  if (!group) return null;
  const body = new CANNON.Body({ mass: o.mass, type: CANNON.Body.STATIC });
  body.addShape(new CANNON.Box(o.he));
  body.allowSleep = true;
  const ax = {
    boss: e, arm: rig.armR, group, body, head: e.weapon,
    mass: o.mass, seizeMass: o.seizeMass, support: o.support,
    hitMeshes: [], detached: false,
  };
  group.traverse(o => { if (o.isMesh) { o.userData.axe = ax; ax.hitMeshes.push(o); } });
  e.axe = ax;
  return ax;
}
function axeHitMeshes() {
  const out = [];
  for (const e of enemies) if (e.axe && (e.vis || e.axe.detached)) out.push(...e.axe.hitMeshes);
  return out;
}
function axeGrab(ax) {
  if (!ax || ax.detached) return;
  ax.detached = true;
  scene.attach(ax.group);              // keep world transform off the arm
  PHYS_WORLD.addBody(ax.body);
  ax.body.type = CANNON.Body.KINEMATIC;
  ax.body.wakeUp();
}
function axeRelease(ax) {
  if (!ax) return;
  ax.body.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(ax.body);
}
// pull the axe back into the boss's hand (world reset)
function axeReattach(ax) {
  if (!ax || !ax.detached) return;
  ax.detached = false;
  ax.arm.add(ax.group);
  ax.group.position.set(0, -1.35, 0.2);
  ax.group.quaternion.identity();
  try { PHYS_WORLD.removeBody(ax.body); } catch (_) {}
}
// per-frame: attached → body tracks the swinging group (for the TK
// selbox); detached → mesh follows the body + analytic ground settle
function updateAxes(dt) {
  for (const e of enemies) {
    const ax = e.axe;
    if (!ax) continue;
    if (ax.detached) {
      const b = ax.body, p = b.position;
      if (b.type === CANNON.Body.DYNAMIC && b.sleepState !== CANNON.Body.SLEEPING) {
        const groundY = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : heightAt(p.x, p.z);
        if (typeof settleDynamicBodyOnGround === 'function') {
          settleDynamicBodyOnGround(b, groundY, dt || 1 / 60);
        } else {
          const floor = groundY + ax.support;
          if (p.y < floor) {
            p.y = floor;
            if (b.velocity.y < 0) b.velocity.y = b.velocity.y < -2.8 ? -b.velocity.y * 0.1 : 0;
            b.velocity.x *= 0.86; b.velocity.z *= 0.86;
            b.angularVelocity.x *= 0.75; b.angularVelocity.y *= 0.75; b.angularVelocity.z *= 0.75;
          }
        }
      }
      ax.group.position.copy(ax.body.position);
      ax.group.quaternion.set(ax.body.quaternion.x, ax.body.quaternion.y,
        ax.body.quaternion.z, ax.body.quaternion.w);
    } else {
      ax.group.getWorldPosition(_axeV);
      ax.body.position.set(_axeV.x, _axeV.y, _axeV.z);
    }
  }
}

function resetEnemyTumble(e) {
  e.tkState = 'none';
  e.tkStateT = 0;
  e.tumbleActive = false;
  e.tumblePitch = 0; e.tumbleRoll = 0; e.tumbleYaw = 0;
  e.tumbleVx = 0; e.tumbleVy = 0; e.tumbleVz = 0;
  e.recoverT = 0;
  if (e.tilt) {
    e.tilt.rotation.set(0, 0, 0);
    e.tilt.position.set(0, 0, 0);
  }
}

function respawnEnemy(e) {
  e.dead = false;
  e.hp = e.maxHp;
  e.provoked = false; // a fresh patrol doesn't remember the last fight
  e.attackCd = 0; e.kbx = 0; e.kbz = 0; e.kbT = 0; e.vy = 0; e.swingT = 0; e.spitN = 0;
  e.slamReady = true; e.ridingHut = null; e.pinned = false;
  e.fear = 0; e.routed = false; e.suppressT = 0; // fresh respawn, steady nerve
  e._flop = null; // drop any death/stagger crumple — the mixer rewrites bones anyway
  if (e.iceHurl && typeof releaseIceHurl === 'function') releaseIceHurl(e, true);
  e.dieT = -1; e.walkT = Math.random() * 6;
  e._deadGrounded = false; e._deadGroundT = 0; e._corpseSpawned = false;
  e._deadLimbV = null;
  resetEnemyTumble(e);
  e.aiState = 'patrol';
  e.investigatePos = null; e.investigateT = 0; e.investigateScanT = 0;
  e.investigateScanning = false; e.investigateBlockedT = 0; e.investigateReason = '';
  if (e._alertSprite) e._alertSprite.visible = false;
  e._alertMode = '';
  e.patrolPause = 0;
  e.legL.rotation.set(0, 0, 0); e.legR.rotation.set(0, 0, 0);
  e.armL.rotation.set(0, 0, 0); e.armR.rotation.set(0.1, 0, 0);
  e.phase = Math.random() * Math.PI * 2;
  const [rx, rz] = enemySpawnClear(e.hx, e.hz);
  e.patrolPts = buildEnemyPatrol(rx, rz);
  e.patrolIdx = e.patrolPts.length > 1 ? 1 : 0;
  e.body.position.set(rx, enemyGroundHeight(rx, rz) + e.lift, rz);
  e._prevX = rx; e._prevZ = rz;
  if (e.loco && typeof locoResetState === 'function') locoResetState(e.loco, rx, rz, 0.1);
  e.body.velocity.set(0, 0, 0);
  e.body.type = CANNON.Body.KINEMATIC;
  // a kill-queued body may still be in the world (or the queue was
  // cleared by resetBuildings) — only re-add if it's actually gone
  if (typeof pendingBodyRemovals !== 'undefined') {
    const qi = pendingBodyRemovals.indexOf(e.body);
    if (qi >= 0) pendingBodyRemovals.splice(qi, 1);
  }
  if (PHYS_WORLD.bodies.indexOf(e.body) < 0) PHYS_WORLD.addBody(e.body);
  e.mesh.visible = !!e.vis;
}

function damageEnemy(e, dmg, point) {
  if (!e || e.dead || dmg <= 0) return;
  if (e.iceAegis) {
    // JOTUN's TK barrier — every damage source turns aside on the shield
    const q = point || e.body.position;
    fxImpact(q.x, q.y, q.z, 6);
    return;
  }
  e.hp -= dmg * (1 - (e.stats.armor || 0)); // plate/vest shaving — flat % off
  // morale — taking real damage rattles the unit; a near-lethal hit can
  // break it on the spot (rout hysteresis lives in updateEnemies)
  e.fear = Math.min(4, (e.fear || 0) + (dmg * (1 - (e.stats.armor || 0))) / Math.max(1, e.maxHp) * 2.2);
  // Damaging any living unit escalates the wanted system and provokes nearby troops
  const q = point || e.body.position;
  if (typeof tkEncounterNoteCombat === 'function') tkEncounterNoteCombat(1);
  if (!e.provoked) provokeCombine(e);
  else if (typeof wantedReportCrime === 'function') {
    wantedReportCrime(Math.min(18, Math.max(8, dmg * 0.45)), 'unit_damaged', q);
  }
  fxImpact(q.x, q.y, q.z, Math.min(24, dmg));
  if (typeof spawnDamageNumber === 'function') {
    spawnDamageNumber(q.x, q.y + 0.7, q.z, dmg);
  }
  if (e.gltf && typeof charGLBFlinch === 'function') {
    charGLBFlinch(e.gltf, Math.min(1, dmg / Math.max(18, e.maxHp * 0.35)));
    if (typeof charGLBTriggerOverlay === 'function' && !e.tumbleActive && e.hp > 0) {
      charGLBTriggerOverlay(e.gltf, 'hit', 0.45);
    }
  }
  if (e.hp <= 0) killEnemy(e);
}

// Query closest colliding wall (both legacy collision boxes AND Master Planner rotated-OBB buildings)
function findEnemyWallContact(px, py, pz, r, ey0, ey1) {
  let best = null;
  if (typeof forEachCollisionBox === 'function') {
    forEachCollisionBox(px - r - 0.5, px + r + 0.5, pz - r - 0.5, pz + r + 0.5, (b) => {
      if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
      if (b.y1 < ey0 || b.y0 > ey1) return true;
      const cx = Math.max(b.minX, Math.min(px, b.maxX));
      const cz = Math.max(b.minZ, Math.min(pz, b.maxZ));
      const dx = px - cx, dz = pz - cz;
      const d2 = dx * dx + dz * dz;
      let nx, nz, depth;
      if (d2 > 0.0001) {
        if (d2 > r * r) return true;
        const d = Math.sqrt(d2);
        nx = dx / d; nz = dz / d; depth = r - d;
      } else {
        const pl = px - b.minX, pr = b.maxX - px, pt = pz - b.minZ, pb = b.maxZ - pz;
        const m = Math.min(pl, pr, pt, pb);
        if (m === pl) { nx = -1; nz = 0; depth = pl + r; }
        else if (m === pr) { nx = 1; nz = 0; depth = pr + r; }
        else if (m === pt) { nx = 0; nz = -1; depth = pt + r; }
        else { nx = 0; nz = 1; depth = pb + r; }
      }
      if (!best || depth > best.depth) best = { nx, nz, depth, cx, cz, bldg: null };
      return true;
    });
  }
  // Master Planner rotated-OBB buildings (exact match to player.js OBB conventions)
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed &&
      MASTER_PLANNER.spatial && typeof MASTER_PLANNER.spatial.queryPoint === 'function') {
    const hits = MASTER_PLANNER.spatial.queryPoint(px, pz, ['building'], r + 0.35);
    for (let i = 0; i < hits.length; i++) {
      const rec = hits[i];
      const o = rec && rec.obb;
      if (!o || (rec.data && rec.data.collapsed)) continue;
      if (ey1 < o.y0 || ey0 > o.y1) continue;
      const dx = px - o.x, dz = pz - o.z;
      const lx = dx * o.cos - dz * o.sin;
      const lz = dx * o.sin + dz * o.cos;
      const clx = Math.max(-o.hx, Math.min(lx, o.hx));
      const clz = Math.max(-o.hz, Math.min(lz, o.hz));
      const dlx = lx - clx, dlz = lz - clz;
      const d2 = dlx * dlx + dlz * dlz;
      let lnx, lnz, depth;
      if (d2 > 0.0001) {
        if (d2 > r * r) continue;
        const d = Math.sqrt(d2);
        lnx = dlx / d; lnz = dlz / d; depth = r - d;
      } else {
        const pl = lx + o.hx, pr = o.hx - lx, pt = lz + o.hz, pb = o.hz - lz;
        const m = Math.min(pl, pr, pt, pb);
        if (m === pl) { lnx = -1; lnz = 0; depth = pl + r; }
        else if (m === pr) { lnx = 1; lnz = 0; depth = pr + r; }
        else if (m === pt) { lnx = 0; lnz = -1; depth = pt + r; }
        else { lnx = 0; lnz = 1; depth = pb + r; }
      }
      // Rotate local normal & contact back to world space (transpose of world->local)
      const nx = lnx * o.cos + lnz * o.sin;
      const nz = -lnx * o.sin + lnz * o.cos;
      const cx = o.x + clx * o.cos + clz * o.sin;
      const cz = o.z - clx * o.sin + clz * o.cos;
      if (!best || depth > best.depth) best = { nx, nz, depth, cx, cz, bldg: rec.data || rec };
    }
  }
  return best;
}

// Enemies collide solidly against legacy buildings AND Master Planner rotated-OBB
// buildings (with swept substep checks so fast-thrown troops never tunnel).
// Converts into-wall speed into collision damage, rebound, sparks, and tumble spin.
function enemyWallHit(e) {
  const p = e.body.position;
  const he = e.body.shapes && e.body.shapes[0] && e.body.shapes[0].halfExtents;
  const r = he ? Math.max(he.x, he.z) : 0.5;
  const halfY = he ? he.y : 0.8;
  const ey0 = p.y - halfY, ey1 = p.y + halfY;

  // Swept substep check for fast-moving pushed/thrown troops so they never tunnel through a wall
  let best = null;
  const prevX = e._prevX !== undefined ? e._prevX : p.x;
  const prevZ = e._prevZ !== undefined ? e._prevZ : p.z;
  const stepDist = Math.hypot(p.x - prevX, p.z - prevZ);
  if (stepDist > r * 0.85 && stepDist < 12) {
    const steps = Math.min(6, Math.ceil(stepDist / Math.max(0.25, r * 0.7)));
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const sx = prevX + (p.x - prevX) * f;
      const sz = prevZ + (p.z - prevZ) * f;
      const hit = findEnemyWallContact(sx, p.y, sz, r, ey0, ey1);
      if (hit) {
        p.x = sx; p.z = sz;
        best = hit;
        break;
      }
    }
  } else {
    best = findEnemyWallContact(p.x, p.y, p.z, r, ey0, ey1);
  }
  if (!best) return null;

  p.x += best.nx * (best.depth + 0.02);
  p.z += best.nz * (best.depth + 0.02);

  // Use live body velocity while held, else knockback/flight velocity
  const vx = e.held ? (e.body.velocity.x || 0) : (e.kbx || 0);
  const vz = e.held ? (e.body.velocity.z || 0) : (e.kbz || 0);
  const vn = vx * best.nx + vz * best.nz;
  if (vn < 0) {
    const impact = -vn;
    if (!e.held) {
      e.kbx -= best.nx * vn;
      e.kbz -= best.nz * vn;
    } else {
      e.body.velocity.x -= best.nx * vn;
      e.body.velocity.z -= best.nz * vn;
    }
    const now = _enemySimT;
    const isTkFlight = e.tkState !== 'none' || e.tumbleActive;
    const minImpact = isTkFlight ? 4.2 : 6.0;
    if (impact > minImpact && now - (e.lastWallHitT !== undefined ? e.lastWallHitT : -10) > 0.14) {
      e.lastWallHitT = now;
      e.wallHits = (e.wallHits || 0) + 1;
      const mult = e.tkState === 'heavy_throw' ? 2.4 : e.tkState === 'throw' ? 2.0 : e.tkState === 'push' ? 1.85 : 1.7;
      const dmg = (impact - (minImpact - 0.5)) * mult;
      const pt = { x: best.cx, y: p.y, z: best.cz };
      damageEnemy(e, dmg, pt);
      if (typeof fxSparks === 'function') fxSparks(pt.x, pt.y, pt.z);
      if (typeof fxDebris === 'function' && impact > 9) fxDebris(pt.x, pt.y, pt.z, 0xc8c0b4);
      if (!e.held) {
        const bounce = e.tkState === 'heavy_throw' ? 0.36 : 0.26;
        e.kbx += best.nx * impact * bounce;
        e.kbz += best.nz * impact * bounce;
        e.vy = Math.max(e.vy || 0, Math.min(5.5, impact * 0.2));
        e.kbT = Math.max(e.kbT || 0, 0.75);
        // Wall-splat tumble spin impulse
        e.tumbleActive = true;
        e.tumbleVx = (e.tumbleVx || 0) * -0.45 + best.nz * Math.min(10, impact * 0.55);
        e.tumbleVz = (e.tumbleVz || 0) * -0.45 - best.nx * Math.min(10, impact * 0.55);
        e.tumbleVy = (Math.random() - 0.5) * Math.min(9, impact * 0.6);
        e.recoverT = Math.max(e.recoverT || 0, 0.55);
      }
      if (!e.dead && impact > 7.5) ragdollStart(e, e.kbx || best.nx * 4, e.kbz || best.nz * 4, true);
      if (dmg > 12 && typeof shakeCamera === 'function') shakeCamera(Math.min(0.22, 0.08 + dmg * 0.004));
      if (dmg > 10 && typeof audioBreak === 'function') audioBreak();
    }
  }
  return best;
}

function onEnemyCollide(e, ev) {
  if (!e || e.dead || e.held) return;
  const contact = ev.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const impact = Math.abs(contact.getImpactVelocityAlongNormal());
  if (impact < 5) return;
  const other = contact.bi === e.body ? contact.bj : contact.bi;
  const mass = Math.max(1, other && other.mass ? other.mass : 1);
  // damage = projectile class base × closing speed × TK mastery — but
  // mastery only counts for TK-thrown objects (recent __tkThrowT mark);
  // incidental hits (explosions, falls, bumps) stay at power 1
  let base;
  if (other && other.__prop) base = (PROP_TYPES[other.__prop.type] || {}).dmg || 6;
  else if (other && (other.__buildingBlock || other.__compoundRec)) base = 14;
  else if (other && other.__drone) base = 5;
  else base = 3 + Math.min(15, mass * 0.12); // untagged debris — mass-lite fallback
  const isRecentTkThrow = !!(other && other.__tkThrowT && (performance.now() / 1000 - other.__tkThrowT) < 3.5);
  const pwr = isRecentTkThrow ? tkPowerMult() : 1;
  const lightMax = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.smallProp) ? TK_FEEL.smallProp.lightMassMax : 12;
  const minSmallBase = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.smallProp) ? TK_FEEL.smallProp.minBaseDmg : 6;
  if (isRecentTkThrow && mass <= lightMax && base < minSmallBase) base = minSmallBase;
  // Kinetic velocity scaling: light/slow throws stay non-lethal interruptions,
  // while high-mastery 35-55 m/s launches hit with genuine lethal force
  const kinBonus = isRecentTkThrow ? (1 + Math.max(0, (impact - 20) / 30) * 0.65) : 1;
  damageEnemy(e, base * (impact / 20) * kinBonus * pwr, e.body.position);
  // momentum-scaled knockback: pebbles bounce off harmlessly, but a fast
  // boulder transfers real momentum — the warlord only stirs for those
  const ov = other && other.velocity;
  if (ov) {
    const sp = Math.sqrt(ov.x * ov.x + ov.y * ov.y + ov.z * ov.z);
    if (sp > 1.5) {
      const eMass = (e.stats && e.stats.mass) || 70;
      const kb = Math.min(16, impact * 1.6 * (mass / (mass + eMass)));
      if (kb > 0.15) {
        e.kbx = (e.kbx || 0) + ov.x / sp * kb;
        e.kbz = (e.kbz || 0) + ov.z / sp * kb;
        e.vy = Math.max(e.vy || 0, ov.y / sp * kb * 0.5);
        e.kbT = Math.max(e.kbT || 0, 0.7);
      }
    }
  }
}

function killEnemy(e) {
  if (e.dead) return;
  e.dead = true;
  e.investigatePos = null; e.investigateT = 0; e.investigateScanT = 0; e.investigateScanning = false;
  if (e._alertSprite) e._alertSprite.visible = false;
  e._alertMode = '';
  if (e.held) { e.held = false; e.pinned = false; }
  if (e.ridingHut) { // bail out of the rider manifest — the hut gets lighter
    const i = e.ridingHut.riders.indexOf(e);
    if (i >= 0) e.ridingHut.riders.splice(i, 1);
    e.ridingHut = null;
  }
  e.dieT = 0; // fall under gravity until grounded, settle, then spawn fading corpse
  e._deadGrounded = false;
  e._deadGroundT = 0;
  e._corpseSpawned = false;
  e._deadLimbV = { legL: 0, legR: 0, armL: 0, armR: 0 };
  // Damp any excessive midair spin so dead bodies tumble naturally with torso weight
  e.tumbleVx = Math.max(-5.5, Math.min(5.5, e.tumbleVx || 0));
  e.tumbleVy = Math.max(-4.5, Math.min(4.5, e.tumbleVy || 0));
  e.tumbleVz = Math.max(-5.5, Math.min(5.5, e.tumbleVz || 0));
  if (e.gltf && typeof charGLBStopOverlay === 'function') charGLBStopOverlay(e.gltf);
  // procedural damped crumple with joint constraints
  ragdollStart(e, e.kbx, e.kbz);
  const kp = e.body.position;
  const kGround = enemyGroundHeight(kp.x, kp.z) + e.lift;
  const killedAirborne = kp.y > kGround + 0.35 || Math.abs(e.vy || 0) > 1.8 || Math.hypot(e.kbx || 0, e.kbz || 0) > 5.5;
  e._dieHideT = 0;
  e._dieClipAct = null;
  if (!killedAirborne && e.gltf && typeof charGLBSetAnim === 'function') {
    const dAct = charGLBSetAnim(e.gltf, 'death', 'full');
    if (dAct) {
      // Brief initial death-clip stagger before smooth handoff into full-body ragdollTick
      e._dieHideT = 0.50;
      e._dieClipAct = dAct;
      if (e.gltf.mixer) e.gltf.mixer.update(0.001);
    }
  }
  e.respawnT = (e.stats && e.stats.respawn) || (e.boss ? 120 : ENEMY.respawnTime); // bosses return slowly
  // a still-attached axe drops with the body instead of vanishing with the rig
  if (e.axe && !e.axe.detached) {
    e.axe.detached = true;
    scene.attach(e.axe.group);
    PHYS_WORLD.addBody(e.axe.body);
    e.axe.body.type = CANNON.Body.DYNAMIC;
    e.axe.body.velocity.set(0, 2, 0);
  }
  // Defer removeBody like building blocks — kills fire inside cannon's
  // narrowphase via collide events, where splicing world.bodies crashes
  // the wake-up sweep. Drained by updateBuildings post-step.
  if (typeof pendingBodyRemovals !== 'undefined') pendingBodyRemovals.push(e.body);
  else PHYS_WORLD.removeBody(e.body);
  const p = e.body.position;
  // morale contagion — allies nearby catch fear from the kill
  for (const o of enemies) {
    if (o === e || o.dead) continue;
    const dx = o.body.position.x - p.x, dz = o.body.position.z - p.z;
    if (dx * dx + dz * dz < 900) o.fear = Math.min(4, (o.fear || 0) + 0.9);
  }
  fxDebris(p.x, p.y, p.z, 0xff4455);
  audioBreak();
  // Stealth takedown bonus BEFORE wanted heat updates — neutralizing an
  // unalerted threat while unspotted/hidden pays a clean STEALTH bonus
  const _wasUnseen = (typeof wantedLevel !== 'function' || wantedLevel() === 0) &&
    (e.aiState === 'patrol' || e.aiState === 'investigate' ||
      (typeof stealthVisibility === 'function' && stealthVisibility() < 0.45));
  if (_wasUnseen && !e.boss && typeof awardTkBonusXp === 'function') {
    awardTkBonusXp('STEALTH', undefined, 'unseen takedown');
  }
  // killing a unit escalates wanted heat
  if (typeof wantedReportCrime === 'function') wantedReportCrime(WANTED.killHeat, 'unit_killed', p);
  else if (e.faction === 'combine' && typeof sentryCrime === 'function') sentryCrime(WANTED.killHeat);
  awardTkXp(14);
  if (typeof tkEncounterNoteEnemyDown === 'function') tkEncounterNoteEnemyDown();
  if (e.boss && typeof addSkillPoint === 'function') addSkillPoint('boss down'); // GORM / JOTUN pay in points
  if (typeof triggerHitStop === 'function') triggerHitStop(e.boss ? 0.065 : 0.036);
  if (typeof uiHitMarker === 'function') uiHitMarker(true);
  shakeCamera(0.18);
  if (typeof storyOnKill === 'function') storyOnKill(e);
}

// explosions suppress and rattle everyone caught in the blast — barrel
// and car bombs both route through here so "pin them down" works
function enemyBlastFear(x, y, z, R) {
  for (const o of enemies) {
    if (o.dead || o.held) continue;
    const op = o.body.position;
    const dx = op.x - x, dy = op.y - y, dz = op.z - z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < R) {
      o.suppressT = Math.max(o.suppressT || 0, 0.4 + 1.1 * (1 - d / R));
      o.fear = Math.min(4, (o.fear || 0) + 0.5 * (1 - d / R));
    }
  }
}

// Squad alert — harming or attacking a unit provokes it, spreads to nearby
// squadmates, and triggers wanted escalation via sentries.js.
let _provokeToastT = -99;
function provokeCombine(e) {
  const now = _enemySimT;
  e.provoked = true;
  e.provokedT = now;
  if (typeof wantedReportCrime === 'function') {
    wantedReportCrime(WANTED.crimeHeat, 'unit_attacked', e.body ? e.body.position : null);
  } else if (typeof sentryCrime === 'function') {
    sentryCrime(WANTED.crimeHeat);
  }
  for (const o of enemies) {
    if (o === e || o.dead || o.provoked) continue;
    const dx = o.body.position.x - e.body.position.x, dz = o.body.position.z - e.body.position.z;
    if (dx * dx + dz * dz < 576) { o.provoked = true; o.provokedT = now; }
  }
  if (now - _provokeToastT > 8) {
    _provokeToastT = now;
    if (typeof uiToast === 'function' && (typeof wantedLevel !== 'function' || wantedLevel() === 0)) {
      uiToast('COMBINE ALERT', 'they know you\'re hostile');
    }
  }
}

// knockback resistance ∝ body mass — a 70 kg thrall barely notices a
// hurled stone, but the 400 kg warlord barely stirs. Regular enemies
// (mass ≤ ~70) keep full knockback; the boss gets ~0.18×.
function enemyKbScale(e) {
  const m = (e && e.stats && e.stats.mass) || 70;
  return Math.max(0.15, Math.min(1, 70 / m));
}

function enemyHitMeshes() {
  const out = [];
  for (const e of enemies) if (!e.dead && !e.held && e.vis) out.push(...e.hitMeshes);
  return out;
}

// TK State 1 & 4: grab / heavy_grab — suspend troop with dangling struggle & flail
function enemyGrab(e, isHeavy) {
  if (!e || e.dead || e.held) return false;
  e.held = true; e.pinned = false; e.body.allowSleep = false; e.kbT = 0; e.swingT = 0;
  e.tkState = isHeavy ? 'heavy_grab' : 'grab';
  e.tkStateT = 0;
  e.aiState = 'tk';
  e.tumbleActive = true;
  e.recoverT = 0;
  // Seed immediate airborne dangle/roll sway (stronger on heavy grab)
  const amp = isHeavy ? 1.4 : 0.85;
  e.tumbleVx = (Math.random() - 0.5) * 3.2 * amp;
  e.tumbleVz = (Math.random() - 0.5) * 3.6 * amp;
  e.tumbleVy = (isHeavy ? 1.8 : 0.7) * (Math.random() < 0.5 ? -1 : 1);
  if (!e.provoked) provokeCombine(e);
  else if (typeof wantedReportCrime === 'function') {
    wantedReportCrime(isHeavy ? WANTED.heavyTkWitnessHeat : WANTED.tkWitnessHeat, isHeavy ? 'tk_heavy_grab' : 'tk_grab', e.body.position);
  }
  e.legL.rotation.x = e.legR.rotation.x = 0;
  e.armL.rotation.x = 0; e.armR.rotation.x = 0.1;
  if (e.loco && typeof locoResetState === 'function' && e.body) {
    locoResetState(e.loco, e.body.position.x, e.body.position.z, 0.1);
  }
  return true;
}

// TK State 2: push (targeted shove or radial shockwave) — knockback + upward pop + 3D tumble
function enemyPush(e, vx, vy, vz, dmg, point) {
  if (!e || e.dead || e.held) return false;
  const kbs = enemyKbScale(e);
  const pvx = (Number.isFinite(vx) ? vx : 0) * kbs;
  const pvz = (Number.isFinite(vz) ? vz : 0) * kbs;
  const pvy = Math.max(2.6 * kbs, (Number.isFinite(vy) ? vy : 2.6) * kbs);
  e.kbx = (e.kbx || 0) + pvx;
  e.kbz = (e.kbz || 0) + pvz;
  e.vy = Math.max(e.vy || 0, pvy);
  e.kbT = Math.max(e.kbT || 0, 1.15);
  e.tkState = 'push';
  e.tkStateT = 0;
  e.aiState = 'tk';
  e.tumbleActive = true;
  e.recoverT = 0.65;
  const spd = Math.hypot(pvx, pvz);
  const nx = spd > 0.01 ? pvx / spd : 0;
  const nz = spd > 0.01 ? pvz / spd : 1;
  // Pitch backward head-over-heels along the push direction + roll/yaw tumble
  const spin = Math.min(11, 3.8 + spd * 0.42);
  e.tumbleVx = nz * spin;
  e.tumbleVz = -nx * spin + (Math.random() - 0.5) * 3.0;
  e.tumbleVy = (Math.random() - 0.5) * 5.2;
  if (!e.provoked) provokeCombine(e);
  else if (typeof wantedReportCrime === 'function') {
    wantedReportCrime(WANTED.tkWitnessHeat, 'tk_push', point || e.body.position);
  }
  if (dmg && dmg > 0) damageEnemy(e, dmg, point || e.body.position);
  if (!e.dead) ragdollStart(e, e.kbx, e.kbz, true);
  return true;
}

// TK State 3 & 5: throw / heavy_throw — ballistic launch with full 3D physics tumble
function enemyRelease(e, opts) {
  if (!e) return;
  const b = e.body;
  const heavy = !!(opts && opts.heavy);
  const vx = Number.isFinite(b.velocity.x) ? b.velocity.x : 0;
  const vy = Number.isFinite(b.velocity.y) ? b.velocity.y : 0;
  const vz = Number.isFinite(b.velocity.z) ? b.velocity.z : 0;
  e.kbx = vx; e.kbz = vz;
  e.vy = vy;
  e.held = false; e.body.type = CANNON.Body.KINEMATIC;
  if (typeof player !== 'undefined' && player.pos) {
    const p = b.position, dx = p.x - player.pos.x, dz = p.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    const kbs = enemyKbScale(e);
    if (d < 2.4 && d > 0.001 && Math.hypot(e.kbx, e.kbz) < 6) {
      e.kbx = dx / d * 7 * kbs; e.kbz = dz / d * 7 * kbs;
    }
  }
  const spd0 = Math.hypot(e.kbx, e.vy, e.kbz);
  if (spd0 > 32.0 && spd0 > 1e-4) {
    const f = 32.0 / spd0;
    e.kbx *= f; e.vy *= f; e.kbz *= f;
  }
  const hSpd = Math.hypot(e.kbx, e.kbz);
  const spd = Math.hypot(e.kbx, e.vy, e.kbz);
  e.tkState = heavy ? 'heavy_throw' : 'throw';
  e.tkStateT = 0;
  e.aiState = 'tk';
  e.kbT = Math.max(0.95, Math.min(2.6, 0.8 + spd * 0.065));
  if (hSpd > 3.5 && e.vy < 1.8 && e.vy > -1.0) e.vy = Math.max(e.vy, heavy ? 3.2 : 2.2);
  // Launch physics tumble proportional to throw speed (amplified for heavy_throw)
  e.tumbleActive = true;
  e.recoverT = heavy ? 0.85 : 0.6;
  const nx = hSpd > 0.01 ? e.kbx / hSpd : 0;
  const nz = hSpd > 0.01 ? e.kbz / hSpd : 1;
  const spinMag = Math.min(14, (heavy ? 5.5 : 3.2) + spd * (heavy ? 0.42 : 0.32));
  e.tumbleVx = nz * spinMag + (Math.random() - 0.5) * 2.2;
  e.tumbleVz = -nx * spinMag + (Math.random() - 0.5) * 2.6;
  e.tumbleVy = (Math.random() - 0.5) * (heavy ? 7.5 : 5.0);
  if (!e.dead && spd > 6.5) ragdollStart(e, e.kbx, e.kbz, true);
}

// Integrate 3D physics tumble and upright recovery safely onto e.tilt
function updateEnemyTumble(e, dt, time, airborne) {
  if (!e.tilt) return;
  e.tkStateT = (e.tkStateT || 0) + dt;

  if (e.held) {
    // Suspended TK dangle & struggle — heavy grab swings wider and faster
    const heavy = e.tkState === 'heavy_grab';
    const spd = Math.hypot(e.body.velocity.x || 0, e.body.velocity.z || 0);
    const freq = heavy ? 6.8 : 4.8;
    const t = (time || 0) * freq + (e.phase || 0);
    const wantPitch = Math.sin(t) * (heavy ? 0.42 : 0.26) + Math.min(0.45, spd * 0.025);
    const wantRoll = Math.cos(t * 1.23) * (heavy ? 0.48 : 0.30);
    const k = Math.min(1, dt * 8);
    e.tumblePitch += (wantPitch - (e.tumblePitch || 0)) * k;
    e.tumbleRoll += (wantRoll - (e.tumbleRoll || 0)) * k;
    e.tumbleYaw = (e.tumbleYaw || 0) + (heavy ? 1.5 : 0.65) * dt;
  } else if (e.tumbleActive) {
    const damp = airborne ? Math.exp(-dt * 0.55) : Math.exp(-dt * 5.2);
    e.tumbleVx = (e.tumbleVx || 0) * damp;
    e.tumbleVy = (e.tumbleVy || 0) * damp;
    e.tumbleVz = (e.tumbleVz || 0) * damp;
    e.tumblePitch = (e.tumblePitch || 0) + e.tumbleVx * dt;
    e.tumbleRoll = (e.tumbleRoll || 0) + e.tumbleVz * dt;
    e.tumbleYaw = (e.tumbleYaw || 0) + e.tumbleVy * dt;

    const spinSpd = Math.hypot(e.tumbleVx, e.tumbleVy, e.tumbleVz);
    const horizSpd = Math.hypot(e.kbx || 0, e.kbz || 0);
    if (!airborne && spinSpd < 1.6 && horizSpd < 2.2) {
      e.recoverT = Math.max(0, (e.recoverT || 0) - dt);
      // Wrap angles to [-PI, PI] before smoothly righting upright
      const wrap = (a) => {
        let r = a % (Math.PI * 2);
        if (r > Math.PI) r -= Math.PI * 2;
        if (r < -Math.PI) r += Math.PI * 2;
        return r;
      };
      e.tumblePitch = wrap(e.tumblePitch);
      e.tumbleRoll = wrap(e.tumbleRoll);
      e.tumbleYaw = wrap(e.tumbleYaw);
      const rk = Math.min(1, dt * 6.5);
      e.tumblePitch *= (1 - rk);
      e.tumbleRoll *= (1 - rk);
      e.tumbleYaw *= (1 - rk);
      if (e.recoverT <= 0 && Math.abs(e.tumblePitch) < 0.04 && Math.abs(e.tumbleRoll) < 0.04) {
        resetEnemyTumble(e);
        return;
      }
    }
  } else {
    if (e.tilt.rotation.x !== 0 || e.tilt.rotation.z !== 0 || e.tilt.rotation.y !== 0) {
      e.tilt.rotation.set(0, 0, 0);
      e.tilt.position.set(0, 0, 0);
    }
    return;
  }

  // Finite guard before writing Three.js transforms
  const px = Number.isFinite(e.tumblePitch) ? e.tumblePitch : 0;
  const ry = Number.isFinite(e.tumbleYaw) ? e.tumbleYaw : 0;
  const rz = Number.isFinite(e.tumbleRoll) ? e.tumbleRoll : 0;
  e.tilt.rotation.set(px, ry, rz);
  // Keep torso centered during tumble so head-over-heels spins don't clip underground
  const uprightCos = Math.cos(px) * Math.cos(rz);
  e.tilt.position.set(0, e.lift * Math.max(0, 1 - uprightCos) * 0.55, 0);
}

function enemySendHome(e) {
  if (!e || e.dead) return;
  e.held = false; e.pinned = false; e.kbx = 0; e.kbz = 0; e.kbT = 0; e.vy = 0; e.attackCd = 0;
  e.provoked = false; e.fear = 0; e.routed = false; e.suppressT = 0;
  e.slamReady = true; e.ridingHut = null;
  resetEnemyTumble(e);
  e.aiState = 'patrol';
  e.investigatePos = null; e.investigateT = 0; e.investigateScanT = 0;
  e.investigateScanning = false; e.investigateBlockedT = 0; e.investigateReason = '';
  if (e._alertSprite) e._alertSprite.visible = false;
  e._alertMode = '';
  const b = e.body;
  b.type = CANNON.Body.KINEMATIC;
  b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0);
  const [sx, sz] = enemySpawnClear(e.hx, e.hz);
  e.patrolPts = buildEnemyPatrol(sx, sz);
  e.patrolIdx = e.patrolPts.length > 1 ? 1 : 0;
  b.position.set(sx, enemyGroundHeight(sx, sz) + e.lift, sz);
  e._prevX = sx; e._prevZ = sz;
  if (e.loco && typeof locoResetState === 'function') locoResetState(e.loco, sx, sz, 0.1);
  e.mesh.position.set(b.position.x, b.position.y - e.lift, b.position.z);
}

// restore every enemy to full hp at its spawn home (dead ones respawn)
function resetEnemies() {
  for (const s of spits) scene.remove(s.mesh);
  spits.length = 0;
  for (const s of shots) scene.remove(s.mesh);
  shots.length = 0;
  for (const c of CORPSES) _disposeCorpseEntry(c);
  CORPSES.length = 0;
  for (const e of enemies) {
    e.held = false; e.pinned = false; e.kbx = 0; e.kbz = 0; e.kbT = 0; e.vy = 0;
    e.provoked = false; e.fear = 0; e.routed = false; e.suppressT = 0;
    e.slamReady = true; e.ridingHut = null;
    e.attackCd = 0; e.swingT = 0; e.dieT = -1;
    resetEnemyTumble(e);
    e.legL.rotation.x = e.legR.rotation.x = 0;
    e.armL.rotation.x = 0; e.armR.rotation.x = 0.1;
    if (e.dead) respawnEnemy(e); else enemySendHome(e);
    if (e.axe) axeReattach(e.axe);
    e.hp = e.maxHp;
    e.mesh.visible = !e.dead && !!e.vis;
  }
}

// ---------- spider spit — lobbed glob, arcs under gravity ----------
// Not a prop: no cannon body, no TK target — pure visual + proximity hit.
const spits = [];
const _spitGeo = new THREE.SphereGeometry(0.13, 8, 6);
const _spitMat = new THREE.MeshStandardMaterial({ color: 0x7ac74f, roughness: 0.35, emissive: 0x1d3a00 });

function spiderSpit(e, playerPos) {
  const p = e.body.position;
  const dx = playerPos.x - p.x, dz = playerPos.z - p.z;
  const dist = Math.hypot(dx, dz) || 0.001;
  const speed = Math.max(SPIDER_SPIT.minSpeed, Math.min(SPIDER_SPIT.maxSpeed, dist * 0.85));
  const sx = p.x, sy = p.y - e.lift + 0.45, sz = p.z;
  const m = new THREE.Mesh(_spitGeo, _spitMat);
  m.position.set(sx, sy, sz);
  scene.add(m);
  spits.push({
    mesh: m, x: sx, y: sy, z: sz,
    vx: dx / dist * speed * 0.72, vy: speed * SPIDER_SPIT.arc, vz: dz / dist * speed * 0.72,
    dmg: e.stats.spitDmg || 5, t: 0, ox: sx, oz: sz,
  });
  fxImpact(sx, sy, sz, 3);
  if (typeof audioThrow === 'function') audioThrow(speed * 0.4);
}

function updateSpits(dt, playerPos) {
  for (let i = spits.length - 1; i >= 0; i--) {
    const s = spits[i];
    s.t += dt;
    s.vy -= GRAVITY * dt * 0.4; // floaty arc — slightly less than full gravity
    s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
    s.mesh.position.set(s.x, s.y, s.z);
    let dead = s.t > SPIDER_SPIT.life || s.y < heightAt(s.x, s.z) + 0.05;
    if (!dead && typeof debrisShieldInterceptProjectile === 'function' &&
        debrisShieldInterceptProjectile(s.x, s.y, s.z, s.vx, s.vy, s.vz, playerPos)) {
      dead = true;
    }
    if (!dead) {
      const dx = s.x - playerPos.x, dy = s.y - (playerPos.y + 0.9), dz = s.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz < SPIDER_SPIT.hitR * SPIDER_SPIT.hitR) {
        damagePlayer(s.dmg, 'spit', s.ox, s.oz);
        fxImpact(s.x, s.y, s.z, 6);
        dead = true;
      }
    }
    if (dead) { scene.remove(s.mesh); spits.splice(i, 1); }
  }
}

// ---------- enemy-thrown projectiles — real TK-able props ----------
// A thrower lobs an actual `stone` prop: the player can seize it midair
// and return it. `rec.enemyProj` marks it for player-hit detection only —
// it stays a normal prop for TK, E-collect, and impact damage.
function barbarianThrow(e, playerPos) {
  const p = e.body.position;
  const handX = p.x, handY = p.y - e.lift + 1.5, handZ = p.z;
  const dx = playerPos.x - handX, dz = playerPos.z - handZ;
  const dist = Math.hypot(dx, dz) || 1;
  const speed = Math.max(6, Math.min(12, dist * 0.9)); // slow enough to catch
  const rec = createProp('stone', handX, handZ, heightAt(handX, handZ), Math.random, { mass: 1, scale: 0.55, debris: true });
  if (!rec) return;
  const b = rec.body;
  b.type = CANNON.Body.DYNAMIC;
  b.position.set(handX, handY, handZ);
  b.velocity.set(dx / dist * speed * 0.85, speed * 0.42, dz / dist * speed * 0.85);
  b.angularVelocity.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
  b.wakeUp();
  rec.enemyProj = { dmg: 6, fromX: p.x, fromZ: p.z };
  if (typeof audioThrow === 'function') audioThrow(speed * 0.3);
}

function updateEnemyProjectiles(dt, playerPos) {
  for (const rec of propBodies) {
    if (!rec.enemyProj || rec.dead) continue;
    if (rec.body.type === CANNON.Body.DYNAMIC) rec.body.velocity.y += GRAVITY * 0.55 * dt; // lobbed rocks hang ~2.5x longer
    const p = rec.body.position;
    if (typeof debrisShieldInterceptProjectile === 'function' &&
        debrisShieldInterceptProjectile(p.x, p.y, p.z, rec.body.velocity.x, rec.body.velocity.y, rec.body.velocity.z, playerPos)) {
      removeProp(rec);
      continue;
    }
    const dx = p.x - playerPos.x, dy = p.y - (playerPos.y + 0.9), dz = p.z - playerPos.z;
    if (dx * dx + dy * dy + dz * dz < 0.85) {
      if (typeof player !== 'undefined' && player && player.vel) {
        const vx = rec.body.velocity.x || 0, vz = rec.body.velocity.z || 0;
        const vl = Math.hypot(vx, vz) || 1;
        player.vel.x += (vx / vl) * 2.4;
        player.vel.z += (vz / vl) * 2.4;
      }
      if (typeof shakeCamera === 'function') shakeCamera(0.12);
      damagePlayer(rec.enemyProj.dmg, 'enemy', rec.enemyProj.fromX, rec.enemyProj.fromZ);
      fxImpact(p.x, p.y, p.z, 8);
      removeProp(rec); // the rock bursts on impact
    }
  }
}

// ---------- gunfire — fast tracer bolts from armed Combine units ----------
// Not props: no body, no TK target — a visual tracer + proximity/geometry
// hit like spider spit, but flat-flying and much faster. Cop bolts are
// cyan, rifleman tracers amber.
const shots = [];
const _shotGeo = new THREE.BoxGeometry(0.05, 0.05, 0.9);
const _shotMatCop = new THREE.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
const _shotMatRif = new THREE.MeshBasicMaterial({ color: 0xffc477, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
const _shotMatDeflect = new THREE.MeshBasicMaterial({ color: 0xdffaff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
const _gw = new THREE.Vector3(); // muzzle world position scratch

function gunShot(e, playerPos) {
  const p = e.body.position;
  let sx, sy, sz;
  if (e.axe && e.axe.detached) { sx = p.x; sy = p.y + 1.2; sz = p.z; }
  else { e.weapon.getWorldPosition(_gw); sx = _gw.x; sy = _gw.y; sz = _gw.z; }
  const g = e.stats.gun;
  const dx = playerPos.x - sx, dy = (playerPos.y + 1.0) - sy, dz = playerPos.z - sz;
  const dist = Math.hypot(dx, dy, dz) || 1;
  // moving enemies shoot worse — a strafing rifleman can't hose like a
  // planted one; _realSpd is measured displacement from updateEnemies
  const spread = g.spread * (1 + Math.min(1.2, (e._realSpd || 0) * 0.22));
  const jx = (Math.random() - 0.5) * 2 * spread;
  const jy = (Math.random() - 0.5) * 2 * spread;
  const jz = (Math.random() - 0.5) * 2 * spread;
  let vx = dx / dist + jx, vy = dy / dist + jy, vz = dz / dist + jz;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx = vx / vl * g.speed; vy = vy / vl * g.speed; vz = vz / vl * g.speed;
  const mesh = new THREE.Mesh(_shotGeo, e.kind === 'rifleman' ? _shotMatRif : _shotMatCop);
  mesh.position.set(sx, sy, sz);
  scene.add(mesh);
  shots.push({
    mesh, x: sx, y: sy, z: sz, vx, vy, vz,
    dmg: g.dmg, life: g.range / g.speed + 0.25, ox: sx, oz: sz,
    shooter: e, reflected: false,
  });
  e._gunRecoil = 1.0;
  if (e.gltf && typeof charGLBTriggerOverlay === 'function') {
    const useMixFire = e.kind !== 'cop' && typeof charGLBHasMixamo === 'function' && charGLBHasMixamo(e.gltf, 'rifle_fire');
    charGLBTriggerOverlay(e.gltf, useMixFire ? 'rifle_fire' : 'shoot', useMixFire ? 0.62 : 0.42);
  }
  if (typeof fxMuzzle === 'function') fxMuzzle(sx, sy, sz, e.kind === 'rifleman' ? 0xffb050 : 0x9fdcff);
  if (typeof audioEnemyShot === 'function') audioEnemyShot(dist);
  else if (typeof audioShoot === 'function') audioShoot();
}

function updateShots(dt, playerPos) {
  // stealth — rounds striking foliage lose punch before they reach you
  const pConceal = typeof natureConceal === 'function' ? natureConceal(playerPos.x, playerPos.z) : 0;
  const soak = 1 - 0.5 * pConceal;
  for (let i = shots.length - 1; i >= 0; i--) {
    const s = shots[i];
    s.life -= dt;
    // substep so fast bolts can't tunnel through thin geometry
    const stepLen = Math.hypot(s.vx, s.vy, s.vz) * dt;
    const nSub = Math.max(1, Math.ceil(stepLen / 0.6));
    let dead = s.life <= 0;
    for (let k = 0; k < nSub && !dead; k++) {
      const h = dt / nSub;
      s.x += s.vx * h; s.y += s.vy * h; s.z += s.vz * h;
      if (s.y < heightAt(s.x, s.z) + 0.05) dead = true;
      else if (enemyInsideBuilding(s.x, s.z, 0.05, s.y)) dead = true;
      else if (typeof forEachCollisionBox === 'function') {
        let hitBox = false;
        forEachCollisionBox(s.x - 0.1, s.x + 0.1, s.z - 0.1, s.z + 0.1, (b) => {
          if (s.x >= b.minX && s.x <= b.maxX && s.z >= b.minZ && s.z <= b.maxZ &&
              s.y >= b.y0 && s.y <= b.y1) { hitBox = true; return false; }
          return true;
        });
        if (hitBox) dead = true;
      }
      if (!dead && !s.reflected && typeof debrisShieldInterceptShot === 'function') {
        const res = debrisShieldInterceptShot(s, playerPos);
        if (res === 'absorbed') {
          dead = true;
        } else if (res === 'deflected') {
          if (s.mesh) s.mesh.material = _shotMatDeflect;
          break;
        }
      }
      if (!dead && s.reflected) {
        for (let ei = 0; ei < enemies.length; ei++) {
          const e = enemies[ei];
          if (!e || e.dead || !e.body || !e.body.position) continue;
          const bp = e.body.position;
          const rdx = s.x - bp.x, rdy = (s.y - bp.y) * 0.62, rdz = s.z - bp.z;
          const hitR = (e.radius || 0.55) + 0.30;
          if (rdx * rdx + rdy * rdy + rdz * rdz <= hitR * hitR) {
            const vl = Math.hypot(s.vx, s.vy, s.vz) || 1;
            damageEnemy(e, s.dmg, { x: s.x, y: s.y, z: s.z }, { x: s.vx / vl, y: s.vy / vl, z: s.vz / vl });
            if (typeof fxSparks === 'function') fxSparks(s.x, s.y, s.z, 8);
            if (typeof uiHitMarker === 'function') uiHitMarker();
            dead = true;
            break;
          }
        }
      } else if (!dead) {
        const dx = s.x - playerPos.x, dy = s.y - (playerPos.y + 1.0), dz = s.z - playerPos.z;
        if (dx * dx + dy * dy + dz * dz < 0.55) {
          if (typeof player !== 'undefined' && player && player.vel) {
            const vl = Math.hypot(s.vx, s.vz) || 1;
            player.vel.x += (s.vx / vl) * 0.75;
            player.vel.z += (s.vz / vl) * 0.75;
          }
          if (typeof shakeCamera === 'function') shakeCamera(0.08, s.ox - playerPos.x, s.oz - playerPos.z);
          damagePlayer(s.dmg * soak, 'enemy', s.ox, s.oz);
          fxImpact(s.x, s.y, s.z, 6);
          dead = true;
        }
      }
    }
    if (dead) {
      if (s.life > 0) fxImpact(s.x, s.y, s.z, 3); // terrain/wall hit, not expiry
      scene.remove(s.mesh);
      shots.splice(i, 1);
      continue;
    }
    s.mesh.position.set(s.x, s.y, s.z);
    s.mesh.lookAt(s.x + s.vx * 0.02, s.y + s.vy * 0.02, s.z + s.vz * 0.02);
  }
}

let _enemySimT = 0;
function updateEnemies(dt, time, playerPos) {
  _enemySimT += dt;
  let _glbAttachedThisFrame = 0;
  for (const e of enemies) {
    if (e.dead) {
      e.respawnT -= dt;
      if (e.dieT >= 0 && !e._corpseSpawned) {
        const adt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
        e.dieT += adt;
        const p = e.body.position;
        if (!isFinite(p.x + p.y + p.z)) {
          e._deadGrounded = true;
          e._corpseSpawned = true;
          e.mesh.visible = false;
        } else {
          // Keep dead bodies falling under gravity + wall/ground collisions until grounded!
          // Never freeze or sleep a dead enemy in midair after 1 second.
          const groundY = enemyGroundHeight(p.x, p.z) + e.lift;
          if (!e._deadGrounded) {
            e.vy = (e.vy || 0) - GRAVITY * adt;
            const airDrag = Math.exp(-0.55 * adt);
            e.kbx = (e.kbx || 0) * airDrag;
            e.kbz = (e.kbz || 0) * airDrag;
            p.x += e.kbx * adt;
            p.z += e.kbz * adt;
            p.y += e.vy * adt;

            // Bounce off building walls while falling
            const he = e.body.shapes && e.body.shapes[0] && e.body.shapes[0].halfExtents;
            const wr = he ? Math.max(he.x, he.z) : 0.45;
            const wh = he ? he.y : 0.75;
            const wHit = findEnemyWallContact(p.x, p.y, p.z, wr, p.y - wh, p.y + wh);
            if (wHit) {
              p.x += wHit.nx * (wHit.depth + 0.02);
              p.z += wHit.nz * (wHit.depth + 0.02);
              const vn = e.kbx * wHit.nx + e.kbz * wHit.nz;
              if (vn < 0) {
                e.kbx -= wHit.nx * vn * 1.25;
                e.kbz -= wHit.nz * vn * 1.25;
              }
            }

            if (p.y <= groundY) {
              p.y = groundY;
              if (e.vy < -4.2) {
                // Single heavily damped ground impact bounce
                e.vy = -e.vy * 0.16;
                e.kbx *= 0.42;
                e.kbz *= 0.42;
                if (typeof fxDebris === 'function') fxDebris(p.x, groundY - e.lift + 0.15, p.z, 0x8f887d, 4);
              } else {
                e.vy = 0;
                const slideDrag = Math.exp(-9.5 * adt);
                e.kbx *= slideDrag;
                e.kbz *= slideDrag;
                if (Math.hypot(e.kbx, e.kbz) < 0.35) {
                  e.kbx = 0; e.kbz = 0;
                  e._deadGrounded = true;
                }
              }
            } else if (p.y < -25) {
              e._deadGrounded = true;
              e._corpseSpawned = true;
              e.mesh.visible = false;
            }
          } else {
            e._deadGroundT = (e._deadGroundT || 0) + adt;
          }

          e.mesh.position.set(p.x, p.y - e.lift, p.z);
          // Smooth death-clip -> ragdollTick handoff: let the 11-bone partial 'death' clip
          // play for the initial collapse impulse (~0.48s), fade its weight out smoothly,
          // then hand full control to damped ragdollTick + ground keel-over so corpses never
          // freeze rigidly upright on the partial clip.
          const dieClipDur = e._dieHideT || 0;
          if (e.gltf && dieClipDur > 0 && e.dieT < dieClipDur) {
            if (e._dieClipAct && e.dieT > 0.16) {
              const wFade = Math.max(0, 1 - (e.dieT - 0.16) / Math.max(0.08, dieClipDur - 0.16));
              e._dieClipAct.setEffectiveWeight(wFade);
            }
            e.gltf.mixer.update(adt);
          } else if (e._dieClipAct) {
            e._dieClipAct.setEffectiveWeight(0);
            e._dieClipAct.stop();
            e._dieClipAct = null;
          }

          // Damped torso keel-over & anatomically constrained limb settle (zero wild flail)
          const dampSpin = Math.exp(-(e._deadGrounded ? 12.0 : 2.8) * adt);
          e.tumbleVx = (e.tumbleVx || 0) * dampSpin;
          e.tumbleVy = (e.tumbleVy || 0) * dampSpin;
          e.tumbleVz = (e.tumbleVz || 0) * dampSpin;
          if (e.tilt) {
            const keelBlend = dieClipDur > 0 ? Math.max(0, Math.min(1, (e.dieT - 0.14) / 0.45)) : 1;
            const targetPitch = e._deadGrounded
              ? (-1.42 * keelBlend)
              : Math.max(-1.45, Math.min(1.1, (e.tilt.rotation.x || 0) + (e.tumbleVx || -2.2) * adt));
            const tkA = 1 - Math.exp(-(e._deadGrounded ? 8.0 : 5.5) * adt);
            e.tilt.rotation.x += (targetPitch - e.tilt.rotation.x) * tkA;
            e.tilt.rotation.z += (0 - e.tilt.rotation.z) * tkA;
            e.tilt.rotation.y += (0 - e.tilt.rotation.y) * tkA;
            e.tilt.position.set(0, 0.16 * Math.min(1, Math.abs(e.tilt.rotation.x) / 1.45), 0);
          }
          // Damped spring settle for primitive limbs (constrained within natural angles)
          const lv = e._deadLimbV || (e._deadLimbV = { legL: 0, legR: 0, armL: 0, armR: 0 });
          const dampLimb = (joint, key, target, minA, maxA) => {
            if (!joint) return;
            const cur = joint.rotation.x;
            const acc = 36 * (target - cur) - 11.5 * lv[key];
            lv[key] = Math.max(-3.5, Math.min(3.5, lv[key] + acc * adt));
            const next = Math.max(minA, Math.min(maxA, cur + lv[key] * adt));
            joint.rotation.x = next;
            joint.rotation.z *= Math.exp(-8.5 * adt);
          };
          dampLimb(e.legL, 'legL', e._deadGrounded ? 0.12 : 0.28, -0.45, 0.85);
          dampLimb(e.legR, 'legR', e._deadGrounded ? -0.08 : -0.22, -0.45, 0.85);
          dampLimb(e.armL, 'armL', e._deadGrounded ? -0.35 : -0.58, -0.85, 0.65);
          dampLimb(e.armR, 'armR', e._deadGrounded ? -0.22 : -0.45, -0.85, 0.65);

          if (e.mesh.visible) ragdollTick(e, adt);

          // Only transition to timed fading corpse AFTER the body has landed and settled on the ground
          const settleDur = dieClipDur > 0 ? 0.85 : 0.65;
          if (e._deadGrounded && (e._deadGroundT || 0) >= settleDur && e.mesh.visible) {
            if (e.stats.corpse) makeCorpse(e);
            e.mesh.visible = false;
            e._corpseSpawned = true;
          }
        }
      }
      if (e.respawnT <= 0 && !e.noRespawn) respawnEnemy(e);
      continue;
    }
    // NaN recovery — a poisoned body (bad collision push, bad throw)
    // stays broken forever: vis math NaNs out, the rig hides, and the
    // enemy drops out of TK hit lists. Send it back to its post.
    const bp = e.body.position;
    if (!isFinite(bp.x + bp.y + bp.z + e.body.velocity.x + e.body.velocity.y + e.body.velocity.z)) {
      bp.set(e.hx, heightAt(e.hx, e.hz) + (e.lift || 0.75), e.hz);
      e.body.velocity.set(0, 0, 0);
      e.body.angularVelocity.set(0, 0, 0);
      e.kbx = 0; e.kbz = 0; e.vy = 0; e.kbT = 0;
    }
    // GLB models stream in async — cap at 1 attach per frame to prevent 150ms+ clone hitches
    if (!e.gltf && e._glbRig && _glbAttachedThisFrame < 1) {
      attachEnemyGLB(e);
      if (e.gltf) _glbAttachedThisFrame++;
    }
    // distance streaming — body + AI always run; the rig hides past
    // STREAM_OUT and is excluded from TK hit lists while hidden.
    const svx = playerPos.x - e.body.position.x, svz = playerPos.z - e.body.position.z;
    const svd = svx * svx + svz * svz;
    const streamIn = (typeof gfxPreset === 'function') ? gfxPreset().enemyStream : ENEMY_STREAM_IN;
    const streamOut = streamIn + 35;
    const wantVis = svd < (e.vis ? streamOut * streamOut : streamIn * streamIn);
    if (wantVis !== e.vis) { e.vis = wantVis; e.mesh.visible = wantVis; }
    if (wantVis) {
      const wantSh = svd < 46 * 46;
      if (e._sh !== wantSh) {
        e._sh = wantSh;
        e.mesh.traverse(o => { if (o.isMesh) o.castShadow = wantSh && o.visible; });
      }
    }
    // distance sleep — deep-offscreen enemies freeze AI + physics; they
    // were invisible and out of every aggro band anyway. Ballistic
    // enemies (e.vy) still fall so a long throw always lands.
    if (svd > ENEMY_SLEEP * ENEMY_SLEEP && !(e.vy || 0)) {
      if (!e.asleep) {
        e.asleep = true;
        e.body.velocity.set(0, 0, 0);
        e.body.angularVelocity.set(0, 0, 0);
      }
      continue;
    }
    if (e.asleep) {
      e.asleep = false;
      if (e.body && typeof e.body.wakeUp === 'function') e.body.wakeUp();
    }
    if (e.ridingHut) {
      // inside a TK'd hut — glued to its transform, AI suspended
      const hut = e.ridingHut, hp = hut.body.position;
      const c = Math.cos(hut.yaw), s = Math.sin(hut.yaw);
      const wx = hp.x + e.rideOX * c + e.rideOZ * s;
      const wz = hp.z - e.rideOX * s + e.rideOZ * c;
      const wy = hp.y + e.rideY;
      const bp = e.body.position;
      bp.set(wx, wy, wz);
      e.body.velocity.set(0, 0, 0); e.body.angularVelocity.set(0, 0, 0);
      if (e.loco && typeof locoResetState === 'function') locoResetState(e.loco, wx, wz, 0.1);
      if (e.vis) {
        const adt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, dt || 1 / 60);
        e.mesh.position.set(wx, wy - e.lift, wz);
        e.mesh.rotation.y = hut.yaw;
        e.walkT += adt * 2.0; // restless idle shuffle inside the hut
        const sw = Math.sin(e.walkT) * 0.22;
        if (e.legL) { e.legL.rotation.x = sw; e.legR.rotation.x = -sw; }
        if (e.gltf) { charGLBSetAnim(e.gltf, 'idle'); e.gltf.mixer.update(adt); }
      }
      continue;
    }
    if (e.pinned) {
      // MMB hold-pin — frozen mid-pose, still takes damage
      const bp = e.body.position;
      e.body.velocity.set(0, 0, 0);
      e.body.angularVelocity.set(0, 0, 0);
      if (e.loco) { e.loco.prevX = bp.x; e.loco.prevZ = bp.z; e.loco.smoothSpd = 0; e.loco.state = 'idle'; }
      if (e.vis) {
        const adt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, dt || 1 / 60);
        e.mesh.position.set(bp.x, bp.y - e.lift, bp.z);
        e.walkT += adt * 2.0;
        const psw = Math.sin(e.walkT) * 0.1;
        if (e.legL) { e.legL.rotation.x = psw; e.legR.rotation.x = -psw; }
        e.armR.rotation.x = 0.1;
        if (e.gltf) {
          charGLBSetAnim(e.gltf, 'hit');
          e.gltf.mixer.update(adt);
          if (typeof charGLBTkFlail === 'function') charGLBTkFlail(e.gltf, adt, time);
        }
        ragdollTick(e, adt);
      }
      continue;
    }
    if (e.held) {
      const hp = e.body.position;
      const gh = enemyGroundHeight(hp.x, hp.z) + e.lift;
      // SLAM: a held enemy driven into the ground takes fall damage on
      // impact — once per slam, re-armed by lifting ~0.6 m back off
      if (hp.y - gh > 0.6) e.slamReady = true;
      if (hp.y <= gh + 0.05) {
        const impact = -(e.body.velocity.y || 0);
        if (impact > 7.5 && e.slamReady !== false) {
          e.slamReady = false;
          const dmg = (impact - 6.5) * 1.9; // uncapped — damage is pure impact speed
          damageEnemy(e, dmg, hp);
          e.groundHits = (e.groundHits || 0) + 1;
          e.lastGroundHitT = _enemySimT;
          if (!e.dead) ragdollStart(e, e.body.velocity.x || 0, e.body.velocity.z || 0, true);
          if (dmg > 12 && typeof shakeCamera === 'function') shakeCamera(0.14);
        }
        hp.y = gh;
        if (e.body.velocity.y < 0) e.body.velocity.y = 0;
      }
      // Wall slam while carried fast into a building facade
      enemyWallHit(e);
      e._prevX = hp.x; e._prevZ = hp.z;
      if (e.loco) { e.loco.prevX = hp.x; e.loco.prevZ = hp.z; e.loco.smoothSpd = 0; e.loco.state = 'idle'; }
      if (e.vis) {
        const adt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, dt || 1 / 60);
        e.mesh.position.set(hp.x, hp.y - e.lift, hp.z);
        updateEnemyTumble(e, adt, time, true);
        // Damped midair struggle while suspended in grab / heavy_grab (anatomically clamped, zero wild flail)
        const flailFreq = e.tkState === 'heavy_grab' ? 5.2 : 3.8;
        e.walkT += adt * flailFreq;
        const fl = e.tkState === 'heavy_grab' ? 0.44 : 0.30;
        const jA = 1 - Math.exp(-8.0 * adt);
        e.legL.rotation.x += (Math.sin(e.walkT) * fl - e.legL.rotation.x) * jA;
        e.legR.rotation.x += (-Math.sin(e.walkT * 1.08) * fl - e.legR.rotation.x) * jA;
        e.armL.rotation.x += ((-0.45 + Math.cos(e.walkT * 1.12) * fl) - e.armL.rotation.x) * jA;
        e.armR.rotation.x += ((-0.42 - Math.sin(e.walkT * 1.06) * fl) - e.armR.rotation.x) * jA;
        if (e.loco) {
          e.loco.legL = e.legL.rotation.x; e.loco.legR = e.legR.rotation.x;
          e.loco.armL = e.armL.rotation.x; e.loco.armR = e.armR.rotation.x;
        }
        if (e.gltf) {
          charGLBSetAnim(e.gltf, 'hit');
          e.gltf.mixer.update(adt);
          if (typeof charGLBTkFlail === 'function') charGLBTkFlail(e.gltf, adt, time);
        }
      }
      ragdollTick(e, (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, dt || 1 / 60));
      continue;
    }
    e.tkSlowT = Math.max(0, (e.tkSlowT || 0) - dt);
    // morale tick — fear decays, suppression wears off, rout hysteresis.
    // Monsters and bosses don't break.
    e.fear = Math.max(0, (e.fear || 0) - dt * 0.22);
    e.suppressT = Math.max(0, (e.suppressT || 0) - dt);
    const canRoute = e.kind !== 'bug' && e.kind !== 'spider' && e.kind !== 'icegiant' && !e.boss;
    if (canRoute) {
      if (!e.routed && e.fear >= 1.4) e.routed = true;
      else if (e.routed && e.fear <= 0.5) e.routed = false;
    } else e.routed = false;
    const p = e.body.position;
    const dx = playerPos.x - p.x, dz = playerPos.z - p.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const hx = e.hx - p.x, hz = e.hz - p.z;
    const homeDist = Math.hypot(hx, hz);

    // ballistic fall — released/thrown enemies (or ones that walked off a
    // ledge) keep their vertical velocity and drop under gravity until they
    // reach the terrain again, instead of snapping down instantly
    if (e.kind === 'bug') {
      const fh = e.stats.flyHigh || 6.5, fm = e.stats.flyMid || 3.2, fl = e.stats.flyLow || 1.6;
      const want = dist < e.stats.attackRange * 2.5 ? fl
        : dist < e.stats.aggroRange ? fm : fh;
      e.hoverBob += (want - e.hoverBob) * Math.min(1, dt * 1.6);
      e.hoverBob += Math.sin((time || 0) * 2.2 + e.phase) * dt * 0.45;
      e.hoverBob = Math.max(0.3, Math.min(fh + 2.5, e.hoverBob));
    }
    const terrY = enemyGroundHeight(p.x, p.z);
    let groundY = terrY + e.lift;
    // camp hut floor — a raised platform; a rising floor carries whoever
    // stands on it (the "lift the hut, lift the occupant" rule)
    if (typeof hutFloorAt === 'function') {
      const hf = hutFloorAt(p.x, p.z, p.y - e.lift);
      if (hf > -Infinity) groundY = Math.max(groundY, hf + e.lift);
    }
    // pinned/dynamic building blocks as platforms — a frozen slab is a floor
    if (typeof buildingBlockColliders === 'function') {
      const feetY = p.y - e.lift;
      for (const b of buildingBlockColliders(p.x, p.z)) {
        if (p.x < b.minX - 0.15 || p.x > b.maxX + 0.15 ||
            p.z < b.minZ - 0.15 || p.z > b.maxZ + 0.15) continue;
        if (b.y1 <= feetY + 0.55 && b.y1 > terrY && b.y1 + e.lift > groundY) {
          groundY = b.y1 + e.lift;
        }
      }
    }
    const isBug = e.kind === 'bug';
    // Peaceful-until-wanted: troops treat the player as an ordinary civilian
    // until wanted level escalates (from unit damage or witnessed TK).
    const wl = typeof wantedLevel === 'function' ? wantedLevel() : 0;
    const wState = typeof wantedState === 'function' ? wantedState() : 'peaceful';
    const isWantedPursuit = wl > 0 && wState === 'pursuit';
    const isWantedSearch = wl > 0 && wState === 'searching';
    const pursuitRange = Math.max(e.stats.aggroRange, 42 + wl * 10);
    const flyY = isBug ? groundY + e.hoverBob : groundY; // bug's powered-flight altitude
    const airborne = (e.vy || 0) !== 0 || (!isBug && p.y > groundY + 0.05);

    // knockback decay: on the ground it bleeds off fast (skid), while
    // airborne throws keep momentum through the arc
    const kbDrag = airborne ? 0.35 : (e.tumbleActive ? 2.4 : 3.4);
    e.kbx = (e.kbx || 0) * (1 - Math.min(1, dt * kbDrag));
    e.kbz = (e.kbz || 0) * (1 - Math.min(1, dt * kbDrag));
    e.kbT = Math.max(0, (e.kbT || 0) - dt);

    let wallHit = null;
    if (airborne) {
      e.vy = Math.max(-32, (e.vy || 0) - GRAVITY * dt);
      const floorY = isBug ? groundY : flyY; // a thrown bug can crash all the way down
      if (p.y <= floorY) {
        p.y = floorY;
        const vImpact = Math.max(0, -(e.vy || 0));
        const hImpact = Math.hypot(e.kbx || 0, e.kbz || 0);
        const tkThrown = e.tkState === 'throw' || e.tkState === 'heavy_throw' || e.tkState === 'push';
        const slam = vImpact + (tkThrown ? hImpact * 0.28 : 0);
        const now = _enemySimT;
        if ((vImpact > 6.5 || (tkThrown && slam > 7.5)) && now - (e.lastGroundHitT !== undefined ? e.lastGroundHitT : -10) > 0.16) {
          e.lastGroundHitT = now;
          e.groundHits = (e.groundHits || 0) + 1;
          const mult = e.tkState === 'heavy_throw' ? 2.1 : e.tkState === 'throw' ? 1.85 : 1.7;
          const dmg = Math.max(0, (slam - 5.8) * mult);
          if (dmg > 0.5) damageEnemy(e, dmg, p);
          if (typeof fxDebris === 'function' && slam > 9) fxDebris(p.x, floorY - e.lift + 0.2, p.z, 0x999288);
          if (!e.dead && slam > 8.5) ragdollStart(e, e.kbx, e.kbz, true);
          if (dmg > 12 && typeof shakeCamera === 'function') shakeCamera(Math.min(0.2, 0.07 + dmg * 0.004));
        }
        // Ground bounce + tumble skid impulse
        const bounce = tkThrown ? 0.34 : 0.28;
        e.vy = vImpact > 5.5 ? Math.min(8.5, vImpact * bounce) : 0;
        e.kbx *= 0.68;
        e.kbz *= 0.68;
        if (e.tumbleActive || tkThrown) {
          e.tumbleActive = true;
          e.tumbleVx = (e.tumbleVx || 0) * 0.55 + (e.kbz || 0) * 0.35;
          e.tumbleVz = (e.tumbleVz || 0) * 0.55 - (e.kbx || 0) * 0.35;
          e.recoverT = Math.max(e.recoverT || 0, 0.5);
        }
      }
      wallHit = enemyWallHit(e);
      // Bowling: a fast TK-thrown/pushed enemy knocks down other troops it closes into
      const fSpd = Math.hypot(e.kbx || 0, e.kbz || 0);
      if (fSpd > 7.5 && (e.tkState === 'throw' || e.tkState === 'heavy_throw' || e.tkState === 'push')) {
        for (let j = 0; j < enemies.length; j++) {
          const o = enemies[j];
          if (o === e || o.dead || o.held) continue;
          if (_enemySimT - (o._lastBowlT !== undefined ? o._lastBowlT : -10) < 0.35) continue;
          const odx = o.body.position.x - p.x, ody = o.body.position.y - p.y, odz = o.body.position.z - p.z;
          const d2 = odx * odx + odz * odz;
          if (d2 < 1.15 * 1.15 && Math.abs(ody) < 1.6) {
            const rvx = (e.kbx || 0) - (o.kbx || 0);
            const rvz = (e.kbz || 0) - (o.kbz || 0);
            const relSpd = Math.hypot(rvx, rvz);
            const d = Math.sqrt(d2) || 0.01;
            const closing = (rvx * odx + rvz * odz) / d;
            if (relSpd > 6.5 && closing > 4.5) {
              o._lastBowlT = _enemySimT;
              enemyPush(o, rvx * 0.65, Math.max(3.2, relSpd * 0.25), rvz * 0.65, Math.min(28, relSpd * 0.85), o.body.position);
              e.kbx *= 0.65; e.kbz *= 0.65;
              break;
            }
          }
        }
      }
      e.body.velocity.y = e.vy;
    } else if (isBug) {
      e.vy = 0;
      e.body.velocity.y = 0;
      p.y += (flyY - p.y) * Math.min(1, dt * 2.2);
      if (Math.abs(flyY - p.y) < 0.02) p.y = flyY;
    } else {
      e.vy = 0;
      e.body.velocity.y = 0;
      p.y = groundY;
      wallHit = enemyWallHit(e);
    }
    e._prevX = p.x; e._prevZ = p.z;

    let mx = 0, mz = 0, face = null;
    if (e.kbT > 0 || airborne || e.tumbleActive) {
      e.aiState = e.tumbleActive ? 'recover' : 'tk';
    } else if (e.routed && dist < 90 && (isWantedPursuit || e.provoked)) {
      e.aiState = 'routed';
      mx = -dx / dist + (homeDist > 4 ? hx / homeDist * 0.3 : 0);
      mz = -dz / dist + (homeDist > 4 ? hz / homeDist * 0.3 : 0);
      face = Math.atan2(mx, mz);
    } else if (e.suppressT > 0) {
      e.aiState = 'suppressed';
      e.phase += dt * 0.8;
      mx = Math.cos(e.phase) * 0.08; mz = Math.sin(e.phase) * 0.08;
      face = Math.atan2(dx, dz);
    } else if (!e.routed && (isWantedPursuit || (wl > 0 && e.provoked && wState !== 'searching')) && dist < pursuitRange) {
      e.aiState = 'chase';
      let aimingAtPlayer = false;
      const hutIn = typeof campHutAt === 'function' ? campHutAt(p.x, p.y - e.lift, p.z) : null;
      if (hutIn) {
        const ddx = hutIn.doorX - p.x, ddz = hutIn.doorZ - p.z;
        const dl = Math.hypot(ddx, ddz) || 1;
        mx = ddx / dl; mz = ddz / dl; face = Math.atan2(mx, mz);
      } else if (dist > e.stats.attackRange) {
        const canGun = e.stats.gun && !(e.axe && e.axe.detached) && dist <= e.stats.gun.range;
        const gunLos = canGun && (typeof losBlocked !== 'function' || !losBlocked(p.x, p.y + 0.55, p.z, playerPos.x, playerPos.y + 1.15, playerPos.z));
        if (gunLos) {
          aimingAtPlayer = true;
          e.attackCd -= dt;
          if (e.attackCd <= 0) {
            if (!e._fireWindup) {
              // Brief pre-fire telegraph glint so the player can dodge or TK-interrupt
              e._fireWindup = 0.24;
              if (e.weapon && typeof fxMuzzle === 'function') {
                e.weapon.getWorldPosition(_gw);
                fxMuzzle(_gw.x, _gw.y, _gw.z, e.kind === 'rifleman' ? 0xffd080 : 0x77ddff);
              }
            } else {
              e._fireWindup -= dt;
              if (e._fireWindup <= 0) {
                e._fireWindup = 0;
                e.attackCd = e.stats.gun.rate;
                e.swingT = SWING_TIME;
                gunShot(e, playerPos);
              }
            }
          }
          const rangeMid = e.stats.gun.range * 0.55;
          const radial = dist < rangeMid * 0.7 ? -0.55 : dist > rangeMid * 1.3 ? 0.85 : 0.20;
          mx = -dz / dist * 0.45 + dx / dist * radial;
          mz = dx / dist * 0.45 + dz / dist * radial;
        } else {
        e._fireWindup = 0;
        if (e.kind === 'spider') {
          e.attackCd -= dt;
          if (e.attackCd <= 0 && dist <= SPIDER_SPIT.range) {
            e.attackCd = e.stats.attackCd;
            e.spitN = (e.spitN || 0) + 1;
            e.swingT = SWING_TIME;
            if (e.spitN >= SPIDER_SPIT.every) {
              e.spitN = 0;
              spiderSpit(e, playerPos);
            }
          }
        }
        if (e.thrower && dist <= 14) {
          aimingAtPlayer = true;
          e.attackCd -= dt;
          if (e.attackCd <= 0) {
            e.attackCd = e.stats.attackCd * 1.5;
            e.swingT = SWING_TIME;
            barbarianThrow(e, playerPos);
          }
          mx = -dz / dist * 0.4; mz = dx / dist * 0.4;
        } else {
          mx = dx / dist; mz = dz / dist;
        }
        }
      } else {
        e.aiState = 'attack';
        aimingAtPlayer = true;
        e.attackCd -= dt;
        if (e.axe && e.axe.detached) _wp.set(p.x, p.y + 1.1, p.z); else e.weapon.getWorldPosition(_wp);
        const wdx = _wp.x - playerPos.x;
        const wdy = _wp.y - (playerPos.y + 1.0);
        const wdz = _wp.z - playerPos.z;
        const reach2 = e.stats.weaponReach * e.stats.weaponReach;
        if (e.attackCd <= 0 && wdx * wdx + wdy * wdy + wdz * wdz < reach2) {
          e.attackCd = e.stats.attackCd;
          e.spitN = (e.spitN || 0) + 1;
          e.swingT = SWING_TIME;
          if (e.kind === 'spider' && e.spitN >= SPIDER_SPIT.every) {
            e.spitN = 0;
            spiderSpit(e, playerPos);
          } else {
            if (typeof player !== 'undefined' && player && player.vel) {
              const kd = Math.hypot(playerPos.x - p.x, playerPos.z - p.z) || 1;
              player.vel.x += ((playerPos.x - p.x) / kd) * 3.8;
              player.vel.y = Math.max(player.vel.y || 0, 1.6);
              player.vel.z += ((playerPos.z - p.z) / kd) * 3.8;
            }
            damagePlayer(e.stats.attackDmg, 'enemy', p.x, p.z);
            shakeCamera(0.18);
          }
        }
        mx = -dz / dist * 0.35; mz = dx / dist * 0.35;
      }
      // Slide cleanly along a building wall when chasing
      if (wallHit && (mx * wallHit.nx + mz * wallHit.nz) < 0) {
        const dot = mx * wallHit.nx + mz * wallHit.nz;
        mx -= wallHit.nx * dot;
        mz -= wallHit.nz * dot;
        const ml = Math.hypot(mx, mz);
        if (ml > 0.05) { mx /= ml; mz /= ml; }
      }
      // Align facing smoothly with actual horizontal movement vector when pursuing/moving;
      // only lock facing onto the player while actively shooting or swinging melee
      if (face === null) {
        if (!aimingAtPlayer && Math.hypot(mx, mz) > 0.05) face = Math.atan2(mx, mz);
        else face = Math.atan2(dx, dz);
      }
    } else if (isWantedSearch && (typeof wantedLastKnownPos === 'function') && wantedLastKnownPos()) {
      // Searching cooldown state: sweep toward and around the player's last known position
      const lkp = wantedLastKnownPos();
      const ldx = lkp.x - p.x, ldz = lkp.z - p.z;
      const ld = Math.hypot(ldx, ldz);
      if (ld < 58) {
        e.aiState = 'search';
        if (ld > 5.5) {
          mx = ldx / ld; mz = ldz / ld;
          face = Math.atan2(mx, mz);
        } else {
          e.searchAng = (e.searchAng || 0) + dt * 1.15;
          mx = Math.cos(e.searchAng) * 0.65;
          mz = Math.sin(e.searchAng) * 0.65;
          face = Math.atan2(mx, mz);
        }
        if (wallHit && (mx * wallHit.nx + mz * wallHit.nz) < 0) {
          const dot = mx * wallHit.nx + mz * wallHit.nz;
          mx -= wallHit.nx * dot;
          mz -= wallHit.nz * dot;
          const ml = Math.hypot(mx, mz);
          if (ml > 0.05) { mx /= ml; mz /= ml; }
          e.searchAng = (e.searchAng || 0) + 1.2;
        }
      } else {
        e.aiState = 'patrol';
        mx = hx / (homeDist || 1); mz = hz / (homeDist || 1);
        if (homeDist <= 18) { mx = 0; mz = 0; }
        else face = Math.atan2(mx, mz);
      }
    } else if (e.investigatePos && (e.investigateT > 0 || e.investigateScanning)) {
      // Suspicious investigate state (amber): walk to disturbance/impact spot, scan briefly, then return to patrol
      const cfg = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH : null;
      const arriveD = cfg ? cfg.investigateArriveDist : 2.4;
      const scanDur = cfg ? cfg.investigateScanTime : 4.5;
      const ip = e.investigatePos;
      const idx = ip.x - p.x, idz = ip.z - p.z;
      const idist = Math.hypot(idx, idz);
      e.aiState = 'investigate';
      if (!e.investigateScanning) {
        e.investigateT -= dt;
        if (idist <= arriveD || (e.investigateBlockedT || 0) >= 1.8) {
          e.investigateScanning = true;
          e.investigateScanT = scanDur;
          e._investigateBaseYaw = idist > 0.2 ? Math.atan2(idx, idz) : e.facingYaw;
        } else if (e.investigateT <= 0) {
          e.investigatePos = null;
          e.investigateScanning = false;
          e.aiState = 'patrol';
        } else {
          mx = idx / (idist || 1);
          mz = idz / (idist || 1);
          if (wallHit && (mx * wallHit.nx + mz * wallHit.nz) < 0) {
            e.investigateBlockedT = (e.investigateBlockedT || 0) + dt;
            const dot = mx * wallHit.nx + mz * wallHit.nz;
            mx -= wallHit.nx * dot;
            mz -= wallHit.nz * dot;
            const ml = Math.hypot(mx, mz);
            if (ml > 0.05) { mx /= ml; mz /= ml; }
          } else {
            e.investigateBlockedT = Math.max(0, (e.investigateBlockedT || 0) - dt * 0.5);
          }
          face = Math.atan2(mx, mz);
        }
      } else {
        // Scanning left/right briefly at the disturbance spot
        e.investigateScanT -= dt;
        if (e.investigateScanT <= 0) {
          e.investigatePos = null;
          e.investigateT = 0;
          e.investigateScanning = false;
          e.investigateReason = '';
          e.aiState = 'patrol';
        } else {
          const u = 1 - (e.investigateScanT / Math.max(0.1, scanDur));
          face = (e._investigateBaseYaw || 0) + Math.sin(u * Math.PI * 2.0) * 0.95;
        }
      }
    } else if (homeDist > 18) {
      // Return toward patrol post
      e.aiState = 'patrol';
      mx = hx / homeDist; mz = hz / homeDist;
      face = Math.atan2(mx, mz);
    } else {
      // Peaceful perimeter patrol around post (player treated as an ordinary civilian)
      e.aiState = 'patrol';
      const pts = e.patrolPts;
      if (pts && pts.length > 1) {
        if ((e.patrolPause || 0) > 0) {
          e.patrolPause -= dt;
        } else {
          const wp = pts[e.patrolIdx % pts.length];
          const wdx = wp.x - p.x, wdz = wp.z - p.z;
          const wd = Math.hypot(wdx, wdz);
          if (wd < 1.2 || wallHit) {
            e.patrolIdx = ((e.patrolIdx || 0) + 1) % pts.length;
            e.patrolPause = wallHit ? 0.2 : (0.55 + Math.random() * 0.75);
          } else {
            mx = wdx / wd; mz = wdz / wd;
            face = Math.atan2(mx, mz);
          }
        }
      } else {
        e.phase += dt * 0.55;
        mx = Math.cos(e.phase) * 0.55; mz = Math.sin(e.phase) * 0.55;
        face = Math.atan2(mx, mz);
      }
    }

    // Patrol uses a relaxed walking pace (~1.56–2.18 m/s across all troop kinds),
    // investigate uses a cautious alert walk, search uses a brisk tactical walk,
    // and chase/attack sprints at full pursuit speed.
    // Slow down backpedaling/strafing while aiming so troops never skate backwards at run speed.
    const invMult = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH.investigateSpeedMult : 0.68;
    const aiSpeedMult = (e.aiState === 'chase' || e.aiState === 'attack') ? 1.0
      : e.aiState === 'search' ? 0.72
      : e.aiState === 'investigate' ? invMult : 0.52;
    const dirSlow = (e.loco && e.loco.fwdDot < -0.15) ? 0.58
      : (e.loco && e.loco.moveDir === 'strafe') ? 0.76 : 1.0;
    const sp = (airborne || e.tumbleActive) ? 0
      : e.stats.speed * (e.tkSlowT > 0 ? 0.35 : 1) * (e.routed ? 1.35 : 1) * (e.suppressT > 0 ? 0.12 : 1) * aiSpeedMult * dirSlow;
    e.body.velocity.x = mx * sp + e.kbx;
    e.body.velocity.z = mz * sp + e.kbz;
    if (face !== null && !e.tumbleActive && Number.isFinite(face)) e.facingYaw = face;

    // Velocity-driven locomotion state (clamped dt + low-pass speed + idle/walk/run hysteresis)
    const animDt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
    if (!e.loco && typeof locoCreateState === 'function') {
      e.loco = locoCreateState(p.x, p.z, e.phase);
    }
    const strideScale = e.kind === 'icegiant' ? 2.8 : e.boss ? 1.35 : 1.0;
    if (e.loco && typeof locoStep === 'function') {
      const curYaw = e.mesh ? e.mesh.rotation.y : e.facingYaw;
      locoStep(e.loco, p.x, p.z, animDt, {
        grounded: !airborne && !e.tumbleActive,
        forceIdle: e.suppressT > 0,
        strideScale,
        facingYaw: curYaw,
      });
      e._realSpd = e.loco.smoothSpd;
      e.walkT = e.loco.phase;
    } else {
      const npx = p.x, npz = p.z;
      e._realSpd = e._px !== undefined ? Math.hypot(npx - e._px, npz - e._pz) / animDt : 0;
      e._px = npx; e._pz = npz;
    }

    if (e.vis) {
    e.mesh.position.set(p.x, p.y - e.lift, p.z);
    if (face !== null && !e.tumbleActive && Number.isFinite(face)) {
      e.mesh.rotation.y = (typeof locoLerpYaw === 'function')
        ? locoLerpYaw(e.mesh.rotation.y, face, animDt, 9.5)
        : face;
    }
    updateEnemyTumble(e, animDt, time, airborne);
    // suppression crouch — squash the rig while pinned by a blast
    if (e._baseSY === undefined) e._baseSY = e.mesh.scale.y;
    const cr = e.suppressT > 0 ? 0.78 : 1;
    e.mesh.scale.y += (e._baseSY * cr - e.mesh.scale.y) * (1 - Math.exp(-7 * animDt));

    const gSpd = e.loco ? e.loco.smoothSpd : (e._realSpd || 0);
    const moving = !airborne && !e.tumbleActive && gSpd > 0.16;
    if (e.kind === 'bug' && e.wings) {
      e.walkT += animDt * (12 + Math.min(22, gSpd * 4.5));
      const flap = Math.sin(e.walkT) * (moving ? 0.6 : 0.22);
      e.wings.l.rotation.z = flap;
      e.wings.r.rotation.z = -flap;
    } else if (e.kind === 'spider' && e.legs) {
      if (moving) e.walkT += (gSpd * animDt / 0.65) * Math.PI * 2;
      const amp = Math.min(0.55, gSpd * 0.16);
      const jA = 1 - Math.exp(-12 * animDt);
      for (let i = 0; i < e.legs.length; i++) {
        const phase = (i >= 4 ? Math.PI : 0) + (i % 4) * 0.7;
        const targetY = moving ? Math.sin(e.walkT + phase) * amp : 0;
        e.legs[i].rotation.y += (targetY - e.legs[i].rotation.y) * jA;
      }
      e.armR.rotation.x = 0;
    } else if (e.tumbleActive || airborne) {
      // Damped airborne/tumbling limb posture on primitive rig (anatomically clamped)
      e.walkT += animDt * 4.6;
      const jA = 1 - Math.exp(-8.0 * animDt);
      e.legL.rotation.x += (Math.sin(e.walkT) * 0.42 - e.legL.rotation.x) * jA;
      e.legR.rotation.x += (-Math.sin(e.walkT * 1.06) * 0.42 - e.legR.rotation.x) * jA;
      e.armL.rotation.x += ((-0.52 + Math.cos(e.walkT * 1.1) * 0.36) - e.armL.rotation.x) * jA;
      e.armR.rotation.x += ((-0.48 - Math.sin(e.walkT * 1.08) * 0.36) - e.armR.rotation.x) * jA;
      if (e.loco) {
        e.loco.legL = e.legL.rotation.x; e.loco.legR = e.legR.rotation.x;
        e.loco.armL = e.armL.rotation.x; e.loco.armR = e.armR.rotation.x;
      }
    } else if (e.loco && typeof locoApplyRig === 'function') {
      // Grounded humanoid stride — driven by actual horizontal ground speed with
      // smoothed joint lerping and hysteresis between idle / relaxed walk / pursuit run
      const isSwinging = e.swingT > 0;
      locoApplyRig(e.loco, e, animDt, {
        legSign: 1,
        legAmpScale: e.kind === 'icegiant' ? 1.35 : 1.0,
        armAmpScale: 1.0,
        rightArmRest: 0.1,
        skipRightArm: isSwinging,
      });
      if (isSwinging) {
        e.swingT = Math.max(0, e.swingT - animDt);
        const k = 1 - e.swingT / SWING_TIME;
        e.armR.rotation.x = 0.1 - Math.sin(k * Math.PI) * 1.7;
        e.loco.armR = e.armR.rotation.x;
      }
    } else {
      // Safe fallback if characters.js helper isn't present in a minimal unit test
      const sw = moving ? 0.55 : 0;
      if (moving) e.walkT += (gSpd * animDt / 1.95) * Math.PI * 2;
      const jA = 1 - Math.exp(-11 * animDt);
      e.legL.rotation.x += (Math.sin(e.walkT) * sw - e.legL.rotation.x) * jA;
      e.legR.rotation.x += (-Math.sin(e.walkT) * sw - e.legR.rotation.x) * jA;
      e.armL.rotation.x += (-Math.sin(e.walkT) * sw * 0.72 - e.armL.rotation.x) * jA;
      if (e.swingT > 0) {
        e.swingT = Math.max(0, e.swingT - animDt);
        const k = 1 - e.swingT / SWING_TIME;
        e.armR.rotation.x = 0.1 - Math.sin(k * Math.PI) * 1.7;
      } else {
        e.armR.rotation.x += ((Math.sin(e.walkT) * sw * 0.72 + 0.1) - e.armR.rotation.x) * jA;
      }
    }

    // GLB animation — driven by hysteresis locomotion state ('idle' | 'walk' | 'run')
    // and low-pass filtered horizontal ground speed so patrol stays in relaxed walk
    // and pursuit transitions smoothly into sprint with phase-matched crossfades.
    if (e.gltf) {
      if (typeof charGLBBindMixamo === 'function') charGLBBindMixamo(e.gltf);
      const spd = e.loco ? e.loco.smoothSpd : (e._realSpd || 0);
      const fwdDot = e.loco ? e.loco.fwdDot : 1;
      const rightDot = e.loco ? e.loco.rightDot : 0;
      const locoState = e.loco ? e.loco.state : (spd > 2.65 && fwdDot >= 0.25 ? 'run' : spd > 0.30 ? 'walk' : 'idle');
      const inGunBand = e.stats.gun && dist > e.stats.attackRange * 0.8 && dist < (e.stats.gun.range || 24);
      const gunKind = (e.kind === 'cop') ? 'pistol' : 'rifle';
      const hasWeapon = !(e.axe && e.axe.detached);
      // Keep base clip strictly on full-body locomotion ('walk'/'run') or 'idle'
      // so partial 6-9 bone clips ('rifle_fire', 'hit_reaction') never freeze legs mid-stride;
      // prefer full-body Mixamo FBX weapon clips when loaded, falling back seamlessly to embedded GLBs.
      const baseWant = (airborne || e.tumbleActive) ? 'hit'
        : locoState !== 'idle' ? (fwdDot < -0.15 ? 'walk' : locoState)
        : 'idle';
      let want = baseWant;
      if (e.stats.gun && hasWeapon && !(airborne || e.tumbleActive) && typeof charGLBHasMixamo === 'function') {
        if (gunKind === 'rifle') {
          if (baseWant === 'run' && charGLBHasMixamo(e.gltf, 'rifle_run')) want = 'rifle_run';
          else if (baseWant === 'walk' && charGLBHasMixamo(e.gltf, 'rifle_walk')) want = 'rifle_walk';
          else if (baseWant === 'idle' && charGLBHasMixamo(e.gltf, 'rifle_idle')) want = 'rifle_idle';
        } else if (gunKind === 'pistol') {
          if (baseWant === 'idle' && charGLBHasMixamo(e.gltf, 'pistol_idle')) want = 'pistol_idle';
        }
      }
      charGLBSetAnim(e.gltf, want, (airborne || e.tumbleActive) ? 'full' : undefined);
      if (typeof charGLBSetSpeed === 'function') charGLBSetSpeed(e.gltf, want, spd, animDt, fwdDot, rightDot);
      if (typeof charGLBUpdateOverlay === 'function') charGLBUpdateOverlay(e.gltf, animDt);
      // LOD animation cadence: nearby units (<40m) update every frame with full
      // IK/aim; mid units (40-75m) update at half-rate; far units (>75m) at quarter-rate.
      let didAnim = true;
      if (svd > 40 * 40) {
        const mask = svd > 75 * 75 ? 3 : 1;
        e._animAcc = Math.min(0.12, (e._animAcc || 0) + animDt);
        e._animSkip = ((e._animSkip || 0) + 1) & mask;
        if (e._animSkip === 0) {
          e.gltf.mixer.update(e._animAcc);
          e._animAcc = 0;
        } else {
          didAnim = false;
        }
      } else {
        e.gltf.mixer.update(Math.min(0.08, animDt + (e._animAcc || 0)));
        e._animAcc = 0;
        if (svd < 24 * 24 && typeof charGLBLookAt === 'function') {
          charGLBLookAt(e.gltf, animDt, playerPos, e.mesh, want === 'death' ? 0 : 0.85);
        }
      }
      if (e._gunRecoil) {
        e._gunRecoil *= Math.exp(-13 * animDt);
        if (e._gunRecoil < 0.005) e._gunRecoil = 0;
      }
      // Post-mixer procedural life, flinch, weapon stances/IK, and melee swings up to 75m
      if (didAnim && svd < 75 * 75) {
        if (!(airborne || e.tumbleActive) && typeof charGLBBreathe === 'function') {
          charGLBBreathe(e.gltf, time, e.phase, animDt, baseWant === 'idle', e.mesh);
        }
        if (typeof charGLBApplyFlinch === 'function') {
          charGLBApplyFlinch(e.gltf, animDt, e.mesh);
        }
        if (e.stats.gun) {
          const mixamoActive = (typeof charGLBIsMixamoActive === 'function') && charGLBIsMixamoActive(e.gltf);
          const aimEngaged = hasWeapon && (inGunBand || e.swingT > 0 || (e._fireWindup || 0) > 0 ||
            e.aiState === 'attack' || (e.aiState === 'chase' && dist < (e.stats.gun.range || 24) * 1.25));
          const aimTarget = (!hasWeapon || baseWant === 'hit' || baseWant === 'death') ? 0
            : aimEngaged ? 1
            : (e.aiState === 'search' ? 0.65 : e.aiState === 'investigate' ? 0.42 : 0);
          let aimPitch = 0;
          if (aimEngaged) {
            const eyeY = p.y + 0.65;
            const tgtY = playerPos.y + 1.1;
            const hDist = Math.max(1.0, Math.hypot(playerPos.x - p.x, playerPos.z - p.z));
            const maxPitch = mixamoActive ? 0.5236 : 0.6109; // ±30° on Mixamo, ±35° fallback
            aimPitch = Math.max(-maxPitch, Math.min(maxPitch, Math.atan2(tgtY - eyeY, hDist)));
          }
          const aimOpts = e._aimOpts || (e._aimOpts = { kind: gunKind, pitch: 0, recoil: 0, mixamoActive: false });
          aimOpts.kind = gunKind;
          aimOpts.pitch = aimPitch;
          aimOpts.recoil = e._gunRecoil || 0;
          aimOpts.mixamoActive = mixamoActive;
          if (typeof charGLBAimPose === 'function')
            charGLBAimPose(e.gltf, animDt, aimTarget, e.mesh, aimOpts);
          if (hasWeapon && e._glbRig && e._glbRig.weaponGroup && typeof charGLBAimWeapon === 'function')
            charGLBAimWeapon(e.gltf, e._glbRig.weaponGroup, e.mesh, aimOpts);
          if (hasWeapon && e._glbRig && e._glbRig.weaponGroup && typeof charGLBSupportArm === 'function')
            charGLBSupportArm(e.gltf, e._glbRig.weaponGroup, e.mesh,
              (!mixamoActive && (baseWant === 'idle' || baseWant === 'walk' || baseWant === 'run' || baseWant === 'shoot')) ? 1 : 0, animDt, gunKind);
        } else if (!(airborne || e.tumbleActive) && typeof charGLBMeleeSwing === 'function') {
          const meleeReady = (e.aiState === 'chase' || e.aiState === 'attack');
          charGLBMeleeSwing(e.gltf, animDt, e.swingT, SWING_TIME, e.mesh, meleeReady);
        }
      }
    }
    ragdollTick(e, animDt);
    _updateEnemyAlertIcon(e, time);
    }
  }
  updateCorpses(dt);
  updateSpits(dt, playerPos);
  updateEnemyProjectiles(dt, playerPos);
  updateShots(dt, playerPos);
}

// Lightweight shared overhead alert badge for Combine guards:
// amber '?' when suspicious/investigating or searching, red '!' during hostile pursuit.
// Zero draw calls while patrolling (sprite stays hidden until alerted).
let _alertMatAmber = null;
let _alertMatRed = null;
function _makeAlertSpriteMat(symbol, bgHex, fgHex) {
  if (typeof document === 'undefined' || !document.createElement) return null;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 64, 64);
  // Crisp diamond badge
  g.beginPath();
  g.moveTo(32, 6); g.lineTo(58, 32); g.lineTo(32, 58); g.lineTo(6, 32);
  g.closePath();
  g.fillStyle = bgHex;
  g.fill();
  g.lineWidth = 3.5;
  g.strokeStyle = fgHex;
  g.stroke();
  g.fillStyle = fgHex;
  g.font = '900 34px ui-monospace, Consolas, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(symbol, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  return new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true, depthWrite: false });
}

function _updateEnemyAlertIcon(e, time) {
  if (!e || e.faction !== 'combine' || e.boss || !e.mesh) return;
  let want = '';
  if (!e.dead && e.vis && !e.asleep) {
    if (e.aiState === 'investigate' || e.aiState === 'search') want = 'amber';
    else if (e.aiState === 'chase' || e.aiState === 'attack') want = 'red';
  }
  if (!want) {
    if (e._alertSprite && e._alertSprite.visible) e._alertSprite.visible = false;
    e._alertMode = '';
    return;
  }
  if (!_alertMatAmber) {
    _alertMatAmber = _makeAlertSpriteMat('?', 'rgba(26,18,6,0.86)', '#ffbe44');
    _alertMatRed = _makeAlertSpriteMat('!', 'rgba(34,8,8,0.88)', '#ff5544');
  }
  if (!_alertMatAmber || !_alertMatRed) return;
  if (!e._alertSprite) {
    const sp = new THREE.Sprite(want === 'red' ? _alertMatRed : _alertMatAmber);
    sp.scale.set(0.46, 0.46, 1);
    sp.position.set(0, 2.38, 0);
    sp.renderOrder = 8;
    e.mesh.add(sp);
    e._alertSprite = sp;
    e._alertMode = want;
  } else if (e._alertMode !== want) {
    e._alertSprite.material = want === 'red' ? _alertMatRed : _alertMatAmber;
    e._alertMode = want;
  }
  e._alertSprite.visible = true;
  e._alertSprite.position.y = 2.36 + Math.sin((time || 0) * 5.2 + (e.phase || 0)) * 0.04;
}

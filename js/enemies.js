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
const CORPSE_MAX = 10;
const CORPSE_RIGS = { enforcer: buildEnforcerRig, cop: buildCopRig, rifleman: buildRiflemanRig,
  rebel: buildRebelMeleeRig, rebel_rifle: buildRebelGunRig };
function makeCorpse(e) {
  // GLB bodies leave a clone of their own model frozen in the death pose —
  // the primitive rigs are only the fallback for unskinned kinds. The
  // clone captures the bone pose at hide time (death clip's last frame,
  // or mid-keel-over for clip-less models since tilt is still applied).
  if (e.gltf && e.gltf.root && THREE.SkeletonUtils) {
    const c = THREE.SkeletonUtils.clone(e.gltf.root);
    e.gltf.root.updateWorldMatrix(true, false);
    c.matrix.copy(e.gltf.root.matrixWorld).decompose(c.position, c.quaternion, c.scale);
    scene.add(c);
    CORPSES.push(c);
    while (CORPSES.length > CORPSE_MAX) scene.remove(CORPSES.shift());
    return;
  }
  const build = CORPSE_RIGS[e.kind] || buildEnemyRig;
  const rig = build();
  rig.group.position.copy(e.mesh.position);
  rig.group.rotation.y = e.mesh.rotation.y;
  if (rig.tilt) rig.tilt.rotation.x = -1.45; // frozen mid-fall
  scene.add(rig.group);
  CORPSES.push(rig.group);
  while (CORPSES.length > CORPSE_MAX) scene.remove(CORPSES.shift());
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
function ragdollStart(e, dx, dz, stagger) {
  const m = ragdollMap(e);
  if (!m) return;
  let fx = dx || 0, fz = dz || 0;
  const fl = Math.hypot(fx, fz);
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
  e._flop = { t: 0, stagger: !!stagger, fx, fz, m, bones };
}

function ragdollTick(e, dt) {
  const f = e._flop;
  if (!f) return;
  const m = f.m;
  f.t += dt;
  const t = f.t;
  let env, jenv;
  if (f.stagger) {
    // fast attack, hold ~0.4 s, release — the unit visibly crumples then
    // recovers instead of dying
    env = Math.min(1, t * 10) * Math.max(0, 1 - Math.max(0, t - 0.5) / 0.8);
    jenv = env;
    if (t > 1.7) { e._flop = null; return; }
  } else {
    // ramp to full crumple over ~0.75 s and hold — the corpse clone
    // captures the settled pose
    env = t < 0.15 ? (t / 0.15) * 0.6 : Math.min(1, 0.6 + (t - 0.15) / 0.6 * 0.4);
    jenv = env * Math.exp(-t * 2.2); // dead-weight jiggle decays fast
  }
  if (env <= 0.001) return;
  // _rbP = up × fallDir — positive rotation tips a bone's +Y toward the
  // fall direction; _rbF is the fall direction itself (arm/leg splay axis)
  _rbF.set(f.fx, 0, f.fz).normalize();
  _rbP.crossVectors(_rbUp, _rbF).normalize();
  // pass 1 — per bone: if the quaternion still equals our last output the
  // mixer didn't rewrite it this frame (frozen/dead rig) so keep the
  // stored un-flopped base; otherwise adopt the fresh pose as base.
  // Then reset local rot to base so deltas never accumulate.
  for (const en of f.bones) {
    const bq = en.b.quaternion;
    if (!en.out || Math.abs(bq.dot(en.out)) < 0.9999) en.q.copy(bq);
    en.b.quaternion.copy(en.q);
  }
  // world-axis delta conjugated into the parent bone's frame — same math
  // as charGLBBoneRot, but applied onto the reset base
  const dRot = (bone, axis, ang) => {
    if (!bone || !ang) return;
    const par = bone.parent;
    par.updateWorldMatrix(true, false);
    par.getWorldQuaternion(_rbPQ);
    _rbPQI.copy(_rbPQ).invert();
    _rbQ.setFromAxisAngle(axis, ang).premultiply(_rbPQI).multiply(_rbPQ);
    bone.quaternion.premultiply(_rbQ);
  };
  const jit = (bone, amp) => amp * Math.sin(t * 15 + bone.id * 1.71) * jenv;
  if (m.hips) dRot(m.hips, _rbP, 0.30 * env);
  for (let i = 0; i < m.spine.length; i++) dRot(m.spine[i], _rbP, (0.16 + 0.13 * i) * env);
  if (m.neck) dRot(m.neck, _rbP, 0.45 * env);
  if (m.head) dRot(m.head, _rbP, 0.60 * env);
  // arms — splay about the fall axis, fling forward, flail jitter
  if (m.uaL) { dRot(m.uaL, _rbF, -0.75 * env); dRot(m.uaL, _rbP, (0.35 + jit(m.uaL, 0.15)) * env); }
  if (m.uaR) { dRot(m.uaR, _rbF,  0.75 * env); dRot(m.uaR, _rbP, (-0.35 + jit(m.uaR, 0.15)) * env); }
  if (m.faL) dRot(m.faL, _rbP, (0.55 + jit(m.faL, 0.2)) * env);
  if (m.faR) dRot(m.faR, _rbP, (0.55 + jit(m.faR, 0.2)) * env);
  // legs buckle toward the fall, calves fold back
  if (m.thL) { dRot(m.thL, _rbP, 0.85 * env); dRot(m.thL, _rbF, -0.18 * env); }
  if (m.thR) { dRot(m.thR, _rbP, 0.85 * env); dRot(m.thR, _rbF,  0.18 * env); }
  if (m.caL) dRot(m.caL, _rbP, -0.55 * env);
  if (m.caR) dRot(m.caR, _rbP, -0.55 * env);
  // remember this frame's output so next tick can tell "mixer rewrote"
  // from "still holding our flop"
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

  // baton — shaft + weighted tip; the tip is the melee "weapon"
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.72, 6), _enfArmor);
  shaft.position.set(0, -0.88, 0.16);
  shaft.rotation.x = WEAPON_REST_X * 0.5;
  shaft.castShadow = true;
  armR.add(shaft);
  const weapon = new THREE.Mesh(_enemyUnitGeo, _enfDark);
  weapon.scale.set(0.13, 0.13, 0.34);
  weapon.position.set(0, -1.24, 0.34);
  weapon.rotation.x = WEAPON_REST_X * 0.5;
  weapon.castShadow = true;
  armR.add(weapon);

  return { group, tilt, chest, neck, legL, legR, armL, armR, weapon };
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

  // pistol — slide + grip + muzzle; the muzzle is the melee "weapon" tip
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.56, 0.14);
  armR.add(weaponG);
  const slide = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  slide.scale.set(0.07, 0.09, 0.3);
  slide.position.set(0, 0.02, 0.12);
  slide.castShadow = true;
  weaponG.add(slide);
  const grip = new THREE.Mesh(_enemyUnitGeo, _enfDark);
  grip.scale.set(0.06, 0.14, 0.08);
  grip.position.set(0, -0.06, -0.02);
  grip.rotation.x = 0.3;
  weaponG.add(grip);
  const weapon = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  weapon.scale.set(0.04, 0.04, 0.1);
  weapon.position.set(0, 0.03, 0.3);   // muzzle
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

  // assault rifle — receiver + barrel + mag + stock; muzzle = weapon tip
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.62, 0.16);
  armR.add(weaponG);
  const receiver = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  receiver.scale.set(0.09, 0.14, 0.55);
  receiver.position.set(0, 0, 0.05);
  receiver.castShadow = true;
  weaponG.add(receiver);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.4, 6), _weaponMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.02, 0.5);
  barrel.castShadow = true;
  weaponG.add(barrel);
  const mag = new THREE.Mesh(_enemyUnitGeo, _enfDark);
  mag.scale.set(0.07, 0.2, 0.12);
  mag.position.set(0, -0.16, 0.02);
  mag.rotation.x = 0.2;
  weaponG.add(mag);
  const stock = new THREE.Mesh(_enemyUnitGeo, _enfDark);
  stock.scale.set(0.07, 0.12, 0.22);
  stock.position.set(0, -0.02, -0.32);
  weaponG.add(stock);
  const weapon = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  weapon.scale.set(0.04, 0.04, 0.12);
  weapon.position.set(0, 0.02, 0.72);   // muzzle
  weaponG.add(weapon);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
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

  // lead pipe — shaft + weighted head; the head is the melee "weapon"
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.56, 0.14);
  armR.add(weaponG);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.6, 6), _rebGear);
  shaft.rotation.x = Math.PI / 2;
  shaft.position.set(0, 0, 0.3);
  shaft.castShadow = true;
  weaponG.add(shaft);
  const head = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.16, 6), _rebDark);
  head.rotation.x = Math.PI / 2;
  head.position.set(0, 0, 0.62);
  head.castShadow = true;
  weaponG.add(head);
  const wrap = new THREE.Mesh(_enemyUnitGeo, _rebDark);
  wrap.scale.set(0.09, 0.09, 0.1);
  wrap.position.set(0, 0, 0.06);
  weaponG.add(wrap);
  const weapon = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  weapon.scale.set(0.05, 0.05, 0.08);
  weapon.position.set(0, 0, 0.72);   // pipe head = melee tip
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

  // scavenged rifle — taped receiver, wood stock, muzzle = weapon tip
  const weaponG = new THREE.Group();
  weaponG.position.set(0, -0.6, 0.16);
  armR.add(weaponG);
  const receiver = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  receiver.scale.set(0.09, 0.14, 0.5);
  receiver.position.set(0, 0, 0.02);
  receiver.castShadow = true;
  weaponG.add(receiver);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.38, 6), _weaponMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.02, 0.46);
  barrel.castShadow = true;
  weaponG.add(barrel);
  const mag = new THREE.Mesh(_enemyUnitGeo, _rebDark);
  mag.scale.set(0.07, 0.18, 0.11);
  mag.position.set(0, -0.15, 0.0);
  mag.rotation.x = 0.15;
  weaponG.add(mag);
  const stock = new THREE.Mesh(_enemyUnitGeo, _rebGear);
  stock.scale.set(0.07, 0.12, 0.24);
  stock.position.set(0, -0.02, -0.32);
  weaponG.add(stock);
  const weapon = new THREE.Mesh(_enemyUnitGeo, _weaponMat);
  weapon.scale.set(0.04, 0.04, 0.12);
  weapon.position.set(0, 0.02, 0.68);   // muzzle
  weaponG.add(weapon);

  return { group, tilt, legL, legR, armL, armR, weapon, weaponGroup: weaponG };
}

function initEnemies() {
  for (const s of ENEMY_SPAWNS) spawnEnemy(s.x, s.z, s.type, s.g, s.v);
}

// keep spawns/respawns out of the player's face — returns [x, z] nudged to
// ≥ ~12 m from the player when the requested point is within 10 m
function enemySpawnClear(x, z) {
  const pp = (typeof player !== 'undefined' && player.pos) ? player.pos : { x: SPAWN.x, z: SPAWN.z };
  const dx = x - pp.x, dz = z - pp.z;
  const d = Math.hypot(dx, dz);
  if (d < 10) {
    const a = d > 0.001 ? Math.atan2(dz, dx) : Math.random() * Math.PI * 2;
    for (let i = 0; i < 8; i++) {
      const rr = 12 + i * 2;
      const nx = pp.x + Math.cos(a + (i ? (Math.random() - 0.5) * 0.8 : 0)) * rr;
      const nz = pp.z + Math.sin(a + (i ? (Math.random() - 0.5) * 0.8 : 0)) * rr;
      if (!(typeof insideAnyBuilding === 'function' && insideAnyBuilding(nx, nz, 1.2))) return [nx, nz];
      if (i === 7) return [nx, nz];
    }
  }
  // never materialize inside a structure — surge/response spawns land
  // anywhere near a road and road-adjacent buildings swallow them.
  // insideAnyBuilding covers pending footprints + live block AABBs, so
  // this also works while the city is still generating.
  if (typeof insideAnyBuilding === 'function' && insideAnyBuilding(x, z, 1.0)) {
    for (let i = 0; i < 12; i++) {
      const a = i * 2.39996, r = 4 + (i >> 3) * 5; // golden-angle spiral out
      const nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
      if (!insideAnyBuilding(nx, nz, 1.0)) return [nx, nz];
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
  const y = heightAt(x, z) + lift + (isBug ? BUG_SPAWN_ALT : 0);
  const rig = isGiant ? buildIceGiantRig() : isBoss ? buildBossRig() : isEnf ? buildEnforcerRig() : isCop ? buildCopRig() : isRif ? buildRiflemanRig() : isRebM ? buildRebelMeleeRig() : isRebG ? buildRebelGunRig() : isBarb ? buildBarbarianRig(g === 'f') : isBug ? buildBugRig() : isSpider ? buildSpiderRig() : buildEnemyRig();
  // rig origin is at the ground — body center sits `lift` up
  rig.group.position.set(x, y - lift, z);
  scene.add(rig.group);
  const hitMeshes = [];
  rig.group.traverse(o => { if (o.isMesh) hitMeshes.push(o); });

  const body = new CANNON.Body({ mass: 0 });
  body.type = CANNON.Body.KINEMATIC;
  body.collisionFilterMask = ~8; // never cannon-collide with huts (group 8) — riders overlap them by design; AABB grid handles enemy-vs-hut
  body.addShape(new CANNON.Box(new CANNON.Vec3(
    isGiant ? 5.4 : isBoss ? 0.78 : isEnf ? 0.5 : isBarb ? 0.5 : isSpider ? 0.55 : 0.45,
    isGiant ? 19.5 : isBoss ? 1.5 : isBug ? 0.4 : isBarb ? 0.9 : lift * 0.9,
    isSpider || isBug || isBoss || isGiant ? (isGiant ? 5.0 : isBoss ? 0.68 : 0.55) : isBarb ? 0.45 : isEnf ? 0.42 : 0.35)));
  body.position.set(x, y, z);
  PHYS_WORLD.addBody(body);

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
    hp: stats.hp, maxHp: stats.hp,
    dead: false, respawnT: 0,
    hx: x, hz: z, phase: Math.random() * Math.PI * 2,
    attackCd: 0, kbx: 0, kbz: 0, kbT: 0, vy: 0,
    swingT: 0, vis: true,
  };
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
  if (rr.weaponGroup) rr.weaponGroup.traverse(o => keep.add(o));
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
  e.tilt.rotation.x = 0;
  e.legL.rotation.x = e.legR.rotation.x = 0;
  e.armL.rotation.x = 0; e.armR.rotation.x = 0.1;
  e.phase = Math.random() * Math.PI * 2;
  const [rx, rz] = enemySpawnClear(e.hx, e.hz);
  e.body.position.set(rx, heightAt(rx, rz) + e.lift, rz);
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
  // Combine contractors don't initiate — any harm turns them hostile,
  // and the alert spreads to squadmates standing nearby
  if (e.faction === 'combine' && !e.provoked) provokeCombine(e);
  const q = point || e.body.position;
  fxImpact(q.x, q.y, q.z, Math.min(24, dmg));
  if (typeof spawnDamageNumber === 'function') {
    spawnDamageNumber(q.x, q.y + 0.7, q.z, dmg);
  }
  if (e.gltf && typeof charGLBFlinch === 'function') {
    charGLBFlinch(e.gltf, Math.min(1, dmg / Math.max(18, e.maxHp * 0.35)));
  }
  if (e.hp <= 0) killEnemy(e);
}

// airborne enemies crack against solid geometry — house walls have cannon
// bodies + AABBs but can't be TK'd, so they stay solid. Resolves penetration
// and converts into-wall speed into damage, like a wall-splat landing.
function enemyWallHit(e) {
  if (typeof forEachCollisionBox !== 'function') return;
  const p = e.body.position;
  const he = e.body.shapes && e.body.shapes[0] && e.body.shapes[0].halfExtents;
  const r = he ? Math.max(he.x, he.z) : 0.5;
  const ey0 = p.y - (he ? he.y : 0.8), ey1 = p.y + (he ? he.y : 0.8);
  let best = null;
  forEachCollisionBox(p.x - r - 0.5, p.x + r + 0.5, p.z - r - 0.5, p.z + r + 0.5, (b) => {
    if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
    if (b.y1 < ey0 || b.y0 > ey1) return true;
    const cx = Math.max(b.minX, Math.min(p.x, b.maxX));
    const cz = Math.max(b.minZ, Math.min(p.z, b.maxZ));
    const dx = p.x - cx, dz = p.z - cz;
    const d2 = dx * dx + dz * dz;
    let nx, nz, depth;
    if (d2 > 0.0001) {
      if (d2 > r * r) return true;
      const d = Math.sqrt(d2);
      nx = dx / d; nz = dz / d; depth = r - d;
    } else {
      // center inside the box — eject along the smallest penetration axis
      const pl = p.x - b.minX, pr = b.maxX - p.x, pt = p.z - b.minZ, pb = b.maxZ - p.z;
      const m = Math.min(pl, pr, pt, pb);
      if (m === pl) { nx = -1; nz = 0; depth = pl + r; }
      else if (m === pr) { nx = 1; nz = 0; depth = pr + r; }
      else if (m === pt) { nx = 0; nz = -1; depth = pt + r; }
      else { nx = 0; nz = 1; depth = pb + r; }
    }
    if (!best || depth > best.depth) best = { nx, nz, depth, cx, cz };
    return true;
  });
  if (!best) return;
  p.x += best.nx * best.depth;
  p.z += best.nz * best.depth;
  const vn = e.kbx * best.nx + e.kbz * best.nz;
  if (vn < 0) {
    const impact = -vn;
    e.kbx -= best.nx * vn; e.kbz -= best.nz * vn; // strip the into-wall component
    if (impact > 6) {
      const dmg = (impact - 6) * 1.7;
      damageEnemy(e, dmg, { x: best.cx, y: p.y, z: best.cz });
      e.kbx += best.nx * impact * 0.22; // small rebound off the face
      e.kbz += best.nz * impact * 0.22;
      if (dmg > 14) shakeCamera(0.13);
    }
  }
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
  const pwr = (other && other.__tkThrowT && (performance.now() / 1000 - other.__tkThrowT) < 2.5)
    ? tkPowerMult() : 1;
  damageEnemy(e, base * (impact / 20) * pwr, e.body.position);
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
  if (e.ridingHut) { // bail out of the rider manifest — the hut gets lighter
    const i = e.ridingHut.riders.indexOf(e);
    if (i >= 0) e.ridingHut.riders.splice(i, 1);
    e.ridingHut = null;
  }
  e.dieT = 0; // keel over in updateEnemies, then hide
  // procedural crumple — clip-less rigs need it to fold at all, clip
  // rigs get it layered on top of the death animation. kbx/kbz carry the
  // throw/knockback momentum (kinematic bodies keep stale .velocity)
  ragdollStart(e, e.kbx, e.kbz);
  // GLB bodies with a real death clip play it — the corpse clone then
  // captures the finished pose instead of a mid-tip snapshot
  if (e.gltf && typeof charGLBSetAnim === 'function' && charGLBSetAnim(e.gltf, 'death')) {
    e._dieHideT = 1.7;
    if (e.gltf.mixer) e.gltf.mixer.update(0.001); // start the clip this frame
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
  // killing a Combine unit is a second, smaller charge on top of the
  // provocation heat — murders count double in the eyes of the law
  if (e.faction === 'combine' && typeof sentryCrime === 'function') sentryCrime(WANTED.killHeat);
  awardTkXp(14);
  if (e.boss && typeof addSkillPoint === 'function') addSkillPoint('boss down'); // GORM / JOTUN pay in points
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

// Combine squad alert — harming one contractor provokes it and any
// Combine allies within ~24 m. Toast is throttled so picking off a
// patrol doesn't spam the feed.
let _provokeToastT = 0;
function provokeCombine(e) {
  const now = performance.now() / 1000;
  e.provoked = true;
  e.provokedT = now; // stand-down sweep keys off this once heat runs cold
  // harming a contractor is a crime — feeds the wanted/heat meter that
  // surveillance drones and response units key off (js/sentries.js)
  if (typeof sentryCrime === 'function') sentryCrime(WANTED.crimeHeat);
  for (const o of enemies) {
    if (o === e || o.dead || o.faction !== 'combine' || o.provoked) continue;
    const dx = o.body.position.x - e.body.position.x, dz = o.body.position.z - e.body.position.z;
    if (dx * dx + dz * dz < 576) { o.provoked = true; o.provokedT = now; }
  }
  if (now - _provokeToastT > 8) {
    _provokeToastT = now;
    if (typeof uiToast === 'function') uiToast('COMBINE ALERT', 'they know you\'re hostile');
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
function enemyGrab(e) {
  if (!e || e.dead || e.held) return false;
  e.held = true; e.pinned = false; e.body.allowSleep = false; e.kbT = 0; e.swingT = 0;
  e.legL.rotation.x = e.legR.rotation.x = 0;
  e.armL.rotation.x = 0; e.armR.rotation.x = 0.1;
  return true;
}
function enemyRelease(e) {
  if (!e) return;
  const b = e.body;
  e.kbx = b.velocity.x; e.kbz = b.velocity.z; e.kbT = 0.9;
  e.vy = b.velocity.y;
  e.held = false; e.body.type = CANNON.Body.KINEMATIC;
  if (typeof player !== 'undefined' && player.pos) {
    const p = b.position, dx = p.x - player.pos.x, dz = p.z - player.pos.z;
    const d = Math.hypot(dx, dz);
    const kbs = enemyKbScale(e);
    if (d < 2.4 && d > 0.001) { e.kbx = dx / d * 7 * kbs; e.kbz = dz / d * 7 * kbs; e.kbT = 0.7; }
  }
}
function enemySendHome(e) {
  if (!e || e.dead) return;
  e.held = false; e.pinned = false; e.kbx = 0; e.kbz = 0; e.kbT = 0; e.vy = 0; e.attackCd = 0;
  e.slamReady = true; e.ridingHut = null;
  const b = e.body;
  b.type = CANNON.Body.KINEMATIC;
  b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0);
  const [sx, sz] = enemySpawnClear(e.hx, e.hz);
  b.position.set(sx, heightAt(sx, sz) + e.lift, sz);
  e.mesh.position.set(b.position.x, b.position.y - e.lift, b.position.z);
}

// restore every enemy to full hp at its spawn home (dead ones respawn)
function resetEnemies() {
  for (const s of spits) scene.remove(s.mesh);
  spits.length = 0;
  for (const s of shots) scene.remove(s.mesh);
  shots.length = 0;
  for (const c of CORPSES) scene.remove(c);
  CORPSES.length = 0;
  for (const e of enemies) {
    e.held = false; e.pinned = false; e.kbx = 0; e.kbz = 0; e.kbT = 0; e.vy = 0;
    e.slamReady = true; e.ridingHut = null;
    e.attackCd = 0; e.swingT = 0; e.dieT = -1;
    e.tilt.rotation.x = 0;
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
    const dx = p.x - playerPos.x, dy = p.y - (playerPos.y + 0.9), dz = p.z - playerPos.z;
    if (dx * dx + dy * dy + dz * dz < 0.85) {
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
  shots.push({ mesh, x: sx, y: sy, z: sz, vx, vy, vz, dmg: g.dmg, life: g.range / g.speed + 0.25, ox: sx, oz: sz });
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
      else if (typeof forEachCollisionBox === 'function') {
        let hitBox = false;
        forEachCollisionBox(s.x - 0.1, s.x + 0.1, s.z - 0.1, s.z + 0.1, (b) => {
          if (s.x >= b.minX && s.x <= b.maxX && s.z >= b.minZ && s.z <= b.maxZ &&
              s.y >= b.y0 && s.y <= b.y1) { hitBox = true; return false; }
          return true;
        });
        if (hitBox) dead = true;
      }
      if (!dead) {
        const dx = s.x - playerPos.x, dy = s.y - (playerPos.y + 1.0), dz = s.z - playerPos.z;
        if (dx * dx + dy * dy + dz * dz < 0.55) {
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

function updateEnemies(dt, time, playerPos) {
  let _glbAttachedThisFrame = 0;
  for (const e of enemies) {
    if (e.dead) {
      e.respawnT -= dt;
      if (e.dieT >= 0) {
        // death fall — keel over backward; humanoids leave a persistent
        // corpse (clone of the fallen rig) instead of vanishing. GLB
        // bodies with a death clip play it instead of the tip-over.
        e.dieT += dt;
        if (e.gltf && e._dieHideT) e.gltf.mixer.update(dt);
        e.tilt.rotation.x = e._dieHideT ? 0 : -Math.min(1, e.dieT / 0.5) * 1.45;
        if (e.mesh.visible) ragdollTick(e, dt); // freeze once hidden — corpse owns the pose now
        // flopping rigs need ~1 s for the crumple to settle before the
        // corpse clone snapshots it (clip-less rigs hide at 0.55 s)
        if (e.dieT > (e._dieHideT || (e._flop ? 1.0 : 0.55)) && e.mesh.visible) {
          if (e.stats.corpse) makeCorpse(e);
          e.mesh.visible = false;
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
    e.asleep = false;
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
      if (e.vis) {
        e.mesh.position.set(wx, wy - e.lift, wz);
        e.mesh.rotation.y = hut.yaw;
        e.walkT += dt * 2.5; // restless idle shuffle inside the hut
        const sw = Math.sin(e.walkT) * 0.3;
        if (e.legL) { e.legL.rotation.x = sw; e.legR.rotation.x = -sw; }
        if (e.gltf) { charGLBSetAnim(e.gltf, 'idle'); e.gltf.mixer.update(dt); }
      }
      continue;
    }
    if (e.pinned) {
      // MMB hold-pin — frozen mid-pose, still takes damage
      const bp = e.body.position;
      e.body.velocity.set(0, 0, 0);
      e.body.angularVelocity.set(0, 0, 0);
      if (e.vis) {
        e.mesh.position.set(bp.x, bp.y - e.lift, bp.z);
        e.walkT += dt * 2;
        const psw = Math.sin(e.walkT) * 0.1;
        if (e.legL) { e.legL.rotation.x = psw; e.legR.rotation.x = -psw; }
        e.armR.rotation.x = 0.1;
        if (e.gltf) {
          charGLBSetAnim(e.gltf, 'hit');
          e.gltf.mixer.update(dt);
          if (typeof charGLBTkFlail === 'function') charGLBTkFlail(e.gltf, dt, time);
        }
        ragdollTick(e, dt);
      }
      continue;
    }
    if (e.held) {
      const hp = e.body.position;
      const gh = heightAt(hp.x, hp.z) + e.lift;
      // SLAM: a held enemy driven into the ground takes fall damage on
      // impact — once per slam, re-armed by lifting ~0.6 m back off
      if (hp.y - gh > 0.6) e.slamReady = true;
      if (hp.y <= gh + 0.05) {
        const impact = -(e.body.velocity.y || 0);
        if (impact > 9 && e.slamReady !== false) {
          e.slamReady = false;
          const dmg = (impact - 8) * 1.8; // uncapped — damage is pure impact speed
          damageEnemy(e, dmg, hp);
          if (!e.dead) ragdollStart(e, e.kbx, e.kbz, true); // survive a slam -> crumple stun
          if (dmg > 14) shakeCamera(0.14);
        }
        hp.y = gh;
        if (e.body.velocity.y < 0) e.body.velocity.y = 0;
      }
      if (e.vis) e.mesh.position.set(hp.x, hp.y - e.lift, hp.z);
      if (e.vis) e.armR.rotation.x = 0.1;
      if (e.vis && e.gltf) {
        charGLBSetAnim(e.gltf, 'hit');
        e.gltf.mixer.update(dt);
        if (typeof charGLBTkFlail === 'function') charGLBTkFlail(e.gltf, dt, time);
      }
      ragdollTick(e, dt);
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
      // drone-like flight: high cruise, sink through the mid band to strike
      // altitude as it closes — hoverBob is metres above the terrain
      const fh = e.stats.flyHigh || 6.5, fm = e.stats.flyMid || 3.2, fl = e.stats.flyLow || 1.6;
      const want = dist < e.stats.attackRange * 2.5 ? fl
        : dist < e.stats.aggroRange ? fm : fh;
      e.hoverBob += (want - e.hoverBob) * Math.min(1, dt * 1.6);
      e.hoverBob += Math.sin((time || 0) * 2.2 + e.phase) * dt * 0.45;
      e.hoverBob = Math.max(0.3, Math.min(fh + 2.5, e.hoverBob));
    }
    const terrY = heightAt(p.x, p.z);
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
    // Combine contractors hold their post until harmed — no aggro,
    // no attack, just the wander/idle branches below
    const combinePassive = e.faction === 'combine' && !e.provoked;
    const flyY = isBug ? groundY + e.hoverBob : groundY; // bug's powered-flight altitude
    // bugs only go "airborne" (ballistic) with real vertical velocity —
    // altitude changes are flown, not fallen
    const airborne = (e.vy || 0) !== 0 || (!isBug && p.y > groundY + 0.05);

    // knockback decay: on the ground it bleeds off fast (a shove), but a
    // thrown enemy keeps its momentum through the arc like a prop does —
    // air drag only, so throws fly instead of dropping like stones
    const kbDrag = airborne ? 0.4 : 3.2;
    e.kbx = (e.kbx || 0) * (1 - Math.min(1, dt * kbDrag));
    e.kbz = (e.kbz || 0) * (1 - Math.min(1, dt * kbDrag));
    e.kbT = Math.max(0, (e.kbT || 0) - dt);

    if (airborne) {
      e.vy = Math.max(-28, (e.vy || 0) - GRAVITY * dt);
      const floorY = isBug ? groundY : flyY; // a thrown bug can crash all the way down
      if (p.y <= floorY) {
        p.y = floorY;
        const impact = -e.vy;
        // hard landings hurt — drop a thrall off a ledge and it breaks;
        // the warlord's 5000 hp shrugs it off. Then a soft bounce, like a prop.
        if (impact > 9) damageEnemy(e, (impact - 8) * 1.8, p);
        // hard landing that doesn't kill still crumples the rig for a
        // beat — the "ragdoll on impact" read
        if (!e.dead && impact > 11) ragdollStart(e, e.kbx, e.kbz, true);
        e.vy = impact > 7 ? impact * 0.32 : 0;
      }
      enemyWallHit(e);
      e.body.velocity.y = e.vy;
    } else if (isBug) {
      // powered flight — settle onto the altitude band, climb back after a crash
      e.vy = 0;
      e.body.velocity.y = 0;
      p.y += (flyY - p.y) * Math.min(1, dt * 2.2);
      if (Math.abs(flyY - p.y) < 0.02) p.y = flyY;
    } else {
      e.vy = 0;
      e.body.velocity.y = 0;
      p.y = groundY;
      // grounded wall collision — airborne hits were already resolved
      // above; without this enemies phase straight through buildings
      // (their cannon mask excludes the building group entirely)
      enemyWallHit(e);
    }

    let mx = 0, mz = 0, face = null;
    if (e.kbT > 0 || airborne) { } else if (e.routed && dist < 90) {
      // morale broken — run from the player, drift back toward home
      mx = -dx / dist + (homeDist > 4 ? hx / homeDist * 0.3 : 0);
      mz = -dz / dist + (homeDist > 4 ? hz / homeDist * 0.3 : 0);
      face = Math.atan2(mx, mz);
    } else if (e.suppressT > 0) {
      // pinned by a blast — hold position, eyes on the threat, no shots
      e.phase += dt * 0.8;
      mx = Math.cos(e.phase) * 0.08; mz = Math.sin(e.phase) * 0.08;
      face = Math.atan2(dx, dz);
    } else if (!e.routed && !combinePassive && dist < e.stats.aggroRange) {
      // inside a settled hut — head for the doorway before fighting
      const hutIn = typeof campHutAt === 'function' ? campHutAt(p.x, p.y - e.lift, p.z) : null;
      if (hutIn) {
        const ddx = hutIn.doorX - p.x, ddz = hutIn.doorZ - p.z;
        const dl = Math.hypot(ddx, ddz) || 1;
        mx = ddx / dl; mz = ddz / dl; face = Math.atan2(mx, mz);
      } else if (dist > e.stats.attackRange) {
        // ranged units — cops and riflemen shoot bolts while circling at
        // mid range instead of closing to melee. A seized gun (axe path)
        // leaves them with nothing but their fists.
        const canGun = e.stats.gun && !(e.axe && e.axe.detached) && dist <= e.stats.gun.range;
        if (canGun) {
          e.attackCd -= dt;
          if (e.attackCd <= 0) {
            e.attackCd = e.stats.gun.rate;
            e.swingT = SWING_TIME;
            gunShot(e, playerPos);
          }
          // hold mid-range: back off if too close, press in if too far,
          // weave sideways either way
          const rangeMid = e.stats.gun.range * 0.55;
          const radial = dist < rangeMid * 0.7 ? -0.8 : dist > rangeMid * 1.3 ? 0.8 : 0;
          mx = -dz / dist * 0.45 + dx / dist * radial;
          mz = dx / dist * 0.45 + dz / dist * radial;
        } else {
        if (e.kind === 'spider') {
          // spitter: attackCd ticks while closing — every SPIDER_SPIT.every-th
          // attack inside range lobs a glob; the rest are feints, keep coming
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
          // rock thrower: hold at range, lob a catchable stone on cooldown
          e.attackCd -= dt;
          if (e.attackCd <= 0) {
            e.attackCd = e.stats.attackCd * 1.5;
            e.swingT = SWING_TIME;
            barbarianThrow(e, playerPos);
          }
          mx = -dz / dist * 0.4; mz = dx / dist * 0.4; // slow strafe, hold range
        } else {
          mx = dx / dist; mz = dz / dist;
        }
        }
      } else {
        e.attackCd -= dt;
        // melee only lands if the weapon itself reaches the player —
        // no chip damage through floors, walls, or while embedded in geometry
        // disarmed enemies measure reach from the chest, not the dropped blade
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
            spiderSpit(e, playerPos); // every 3rd attack is a spit, even point-blank
          } else {
            damagePlayer(e.stats.attackDmg, 'enemy', p.x, p.z);
            shakeCamera(0.18);
          }
        }
        mx = -dz / dist * 0.35; mz = dx / dist * 0.35;
      }
      if (face === null) face = Math.atan2(dx, dz);
    } else if (homeDist > 10) {
      mx = hx / homeDist; mz = hz / homeDist;
      face = Math.atan2(mx, mz);
    } else {
      e.phase += dt * 0.5;
      mx = Math.cos(e.phase) * 0.25; mz = Math.sin(e.phase) * 0.25;
      face = Math.atan2(mx, mz);
    }

    const sp = airborne ? 0 : e.stats.speed * (e.tkSlowT > 0 ? 0.35 : 1) * (e.routed ? 1.35 : 1) * (e.suppressT > 0 ? 0.12 : 1) * (dist < e.stats.aggroRange ? 1 : 0.4);
    e.body.velocity.x = mx * sp + e.kbx;
    e.body.velocity.z = mz * sp + e.kbz;
    if (e.vis) {
    e.mesh.position.set(p.x, p.y - e.lift, p.z);
    if (face !== null) e.mesh.rotation.y = face;
    // suppression crouch — squash the rig while pinned by a blast
    if (e._baseSY === undefined) e._baseSY = e.mesh.scale.y;
    const cr = e.suppressT > 0 ? 0.78 : 1;
    e.mesh.scale.y += (e._baseSY * cr - e.mesh.scale.y) * Math.min(1, dt * 7);

    const moving = !airborne && (mx !== 0 || mz !== 0);
    const sw = moving ? 0.55 : 0.07;
    if (e.kind === 'bug' && e.wings) {
      // wingbeat — fast flap while moving, lazy hover otherwise
      e.walkT += dt * (moving ? 30 : 12);
      const flap = Math.sin(e.walkT) * (moving ? 0.6 : 0.22);
      e.wings.l.rotation.z = flap;
      e.wings.r.rotation.z = -flap;
    } else if (e.kind === 'spider' && e.legs) {
      // skitter cycle — legs scuttle fore/aft in an alternating gait
      e.walkT += dt * (moving ? 16 : 5);
      for (let i = 0; i < e.legs.length; i++) {
        const phase = (i >= 4 ? Math.PI : 0) + (i % 4) * 0.7;
        e.legs[i].rotation.y = Math.sin(e.walkT + phase) * (moving ? 0.5 : 0.08);
      }
      e.armR.rotation.x = 0; // front-leg "slam" handled by swingT below
    } else {
      // shamble cycle — counter-swinging limbs while moving, idle sway otherwise
      // the ice giant lumbers at a fraction of the gait
      const gait = e.kind === 'icegiant' ? 0.42 : 1;
      e.walkT += dt * (moving ? 6.5 : 2) * gait;
      const swg = e.kind === 'icegiant' ? sw * 1.5 : sw;
      e.legL.rotation.x = Math.sin(e.walkT) * swg;
      e.legR.rotation.x = -Math.sin(e.walkT) * swg;
      e.armL.rotation.x = -Math.sin(e.walkT) * swg * 0.75;
    }

    // attack swing — the whole right arm (and blade) chops down over SWING_TIME
    if (e.swingT > 0) {
      e.swingT = Math.max(0, e.swingT - dt);
      const k = 1 - e.swingT / SWING_TIME;
      e.armR.rotation.x = 0.1 - Math.sin(k * Math.PI) * 1.7;
    } else {
      e.armR.rotation.x = Math.sin(e.walkT) * sw * 0.75 + 0.1;
    }

    // GLB animation — the skinned mesh drives its own clips; the primitive
    // limb writes above still run (harmless, they carry the weapon offset)
    if (e.gltf) {
      // real displacement, not move-intent: mx/mz stay nonzero when an
      // enemy grinds against a wall, and stats.speed is the base stat —
      // both made units "run" while standing still
      const npx = e.body.position.x, npz = e.body.position.z;
      e._realSpd = e._px !== undefined ? Math.hypot(npx - e._px, npz - e._pz) / Math.max(dt, 1e-4) : 0;
      e._px = npx; e._pz = npz;
      const spd = e._realSpd;
      // gunfighters in the engagement band hold an aim pose — hunched
      // spine, weapon arm raised (charGLBAimPose, post-mixer additive)
      const inGunBand = e.stats.gun && dist > e.stats.attackRange * 0.8 && dist < (e.stats.gun.range || 24);
      const want = airborne ? 'hit'
        : spd > 0.4 ? (spd > 2.3 ? 'run' : 'walk')
        : e.swingT > 0 ? (e.stats.gun ? 'shoot' : 'attack')
        : 'idle';
      charGLBSetAnim(e.gltf, want);
      if (typeof charGLBSetSpeed === 'function') charGLBSetSpeed(e.gltf, want, spd, dt);
      // LOD animation cadence: nearby units (<40m) update every frame with full
      // IK/aim; mid units (40-75m) update at half-rate; far units (>75m) at quarter-rate.
      let didAnim = true;
      if (svd > 40 * 40) {
        const mask = svd > 75 * 75 ? 3 : 1;
        e._animAcc = (e._animAcc || 0) + dt;
        e._animSkip = ((e._animSkip || 0) + 1) & mask;
        if (e._animSkip === 0) {
          e.gltf.mixer.update(e._animAcc);
          e._animAcc = 0;
        } else {
          didAnim = false;
        }
      } else {
        e.gltf.mixer.update(dt + (e._animAcc || 0));
        e._animAcc = 0;
        if (want === 'idle' && typeof charGLBBreathe === 'function') charGLBBreathe(e.gltf, time, e.phase);
        if (typeof charGLBApplyFlinch === 'function') charGLBApplyFlinch(e.gltf, dt, e.mesh);
        if (svd < 24 * 24 && typeof charGLBLookAt === 'function') {
          charGLBLookAt(e.gltf, dt, playerPos, e.mesh, want === 'death' ? 0 : 0.85);
        }
      }
      // Skeleton world-matrix weapon alignment + 2-bone support-arm IK are only
      // noticeable within ~48m — skip them on far LOD frames to slash CPU skinning cost.
      if (didAnim && svd < 48 * 48) {
        if (e.stats.gun && typeof charGLBAimPose === 'function' && (want === 'walk' || want === 'run'))
          charGLBAimPose(e.gltf, dt, inGunBand || e.swingT > 0 ? 1 : 0, e.mesh);
        if (e.stats.gun && !(e.axe && e.axe.detached) && e._glbRig && e._glbRig.weaponGroup &&
            typeof charGLBAimWeapon === 'function')
          charGLBAimWeapon(e.gltf, e._glbRig.weaponGroup, e.mesh);
        if (e.stats.gun && !(e.axe && e.axe.detached) && e.gltf && e._glbRig && e._glbRig.weaponGroup &&
            typeof charGLBSupportArm === 'function')
          charGLBSupportArm(e.gltf, e._glbRig.weaponGroup, e.mesh,
            (want === 'idle' || want === 'walk' || want === 'run' || want === 'shoot') ? 1 : 0, dt);
      }
    }
    ragdollTick(e, dt);
    }
  }
  updateSpits(dt, playerPos);
  updateEnemyProjectiles(dt, playerPos);
  updateShots(dt, playerPos);
}

// ============================================================
// icegiant.js — JOTUN, the ice giant of the northern peaks.
// A ~15 m glacier-born boss who wields telekinesis himself:
//   • ice-bolt volley      — arcing shards at range
//   • TK hurl              — seizes a nearby prop and yeets it at you
//   • ground slam          — shockwave + terrain crater up close
// His TK aegis (a repelling bubble that bounces thrown props and
// blocks ALL damage) only breaks when his three ice spikes — a
// ~500 m scalene triangle on the mountainside — are destroyed.
// ============================================================
//
// FILE MAP:
//   materials · the rig (~40 m glacier boss, procedural mesh) ·
//   ice spikes (aegis keys) · aegis shield · init/reset ·
//   boss powers (bolts, TK hurl, ground slam) · per-frame AI

// ---------- materials ----------
const _iceMat    = new THREE.MeshStandardMaterial({ color: 0x8fc4e8, roughness: 0.32, metalness: 0.08 });
const _iceDeep   = new THREE.MeshStandardMaterial({ color: 0x4e7fb5, roughness: 0.45, metalness: 0.05 });
const _iceSnow   = new THREE.MeshStandardMaterial({ color: 0xeaf6ff, roughness: 0.85 });
const _iceShard  = new THREE.MeshStandardMaterial({ color: 0xbfe8ff, roughness: 0.2, emissive: 0x2a7d99, emissiveIntensity: 0.7 });
const _iceCoreMat = new THREE.MeshBasicMaterial({ color: 0x6fe3ff });
const _iceEyeMat = new THREE.MeshBasicMaterial({ color: 0x9ff0ff });

// fresnel-rimmed crystal — every boss shard/ice spike shares this
// material; uFresPulse is driven per-frame from the aegis heartbeat so
// the whole body brightens at the edges while the shield holds
const _icePulseU = { value: 0.15 };
const _iceFresnelMat = _iceShard.clone();
_iceFresnelMat.onBeforeCompile = (sh) => {
  sh.uniforms.uFresPulse = _icePulseU;
  sh.fragmentShader = 'uniform float uFresPulse;\n' + sh.fragmentShader.replace(
    '#include <emissivemap_fragment>',
    `#include <emissivemap_fragment>
    {
      float fres = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.5);
      totalEmissiveRadiance += vec3(0.45, 0.85, 1.0) * fres * uFresPulse;
    }`);
};
const _coneGeo = new THREE.ConeGeometry(1, 1, 7);
const _boxGeo = new THREE.BoxGeometry(1, 1, 1);

// ---------- the rig — ~40 m of living glacier, origin at feet, faces +z ----------
function buildIceGiantRig() {
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  group.add(tilt);
  const part = (parent, geo, mat, sx, sy, sz, x, y, z, rx, ry, rz) => {
    const m = new THREE.Mesh(geo, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    if (ry) m.rotation.y = ry;
    if (rz) m.rotation.z = rz;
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
  const crystal = (parent, r, h, x, y, z, rx, ry, rz, mat) =>
    part(parent, _coneGeo, mat || _iceFresnelMat, r * 2, h, r * 2, x, y, z, rx, ry, rz);

  // ---- legs: pillar thighs + shins, pivot at the hips (y≈4.4) ----
  const legL = limb(tilt, -1.05, 4.4);
  const legR = limb(tilt, 1.05, 4.4);
  for (const [leg, s] of [[legL, -1], [legR, 1]]) {
    part(leg, _boxGeo, _iceMat, 1.15, 2.3, 1.35, 0, -1.15, 0);          // thigh
    part(leg, _boxGeo, _iceDeep, 0.95, 2.1, 1.1, 0, -3.35, 0);          // shin
    part(leg, _boxGeo, _iceSnow, 1.5, 0.55, 2.2, 0, -4.35, 0.35);       // foot
    part(leg, _boxGeo, _iceSnow, 1.2, 0.18, 1.0, 0, -2.2, 0.72);        // knee cap
    crystal(leg, 0.5, 1.6, s * 0.55, -1.6, -0.6, 0.5, 0, s * 0.4);     // thigh shard
  }

  // ---- torso: hip block → belly → massive chest, y 4.4→9.4 ----
  part(tilt, _boxGeo, _iceDeep, 2.9, 1.3, 1.9, 0, 4.9, 0);
  part(tilt, _boxGeo, _iceMat, 2.7, 1.9, 1.75, 0, 6.1, 0);
  part(tilt, _boxGeo, _iceMat, 3.1, 2.3, 2.0, 0, 7.6, 0);               // chest
  part(tilt, _boxGeo, _iceSnow, 3.2, 0.35, 2.1, 0, 8.85, 0);            // collar snow
  // back crystal fan
  crystal(tilt, 0.55, 3.2, -0.7, 9.3, -0.9, -0.5, 0, -0.35);
  crystal(tilt, 0.7, 3.8, 0, 9.6, -1.0, -0.62, 0, 0);
  crystal(tilt, 0.55, 3.2, 0.7, 9.3, -0.9, -0.5, 0, 0.35);

  // TK focus — the glowing core in his chest; pulses while he channels
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), _iceCoreMat);
  core.position.set(0, 7.5, 1.05);
  core.castShadow = false;
  tilt.add(core);
  group.userData.core = core;

  // icicle skirt — frozen drips around the waist
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    crystal(tilt, 0.28, 1.3 + (i % 3) * 0.4, Math.cos(a) * 1.55, 4.35, Math.sin(a) * 1.3,
      Math.PI, a, 0, _iceShard);
  }

  // ---- shoulders + arms, pivot y≈9.0 ----
  const armL = limb(tilt, -1.95, 9.0);
  const armR = limb(tilt, 1.95, 9.0);
  let weaponMesh = null;
  for (const [arm, s] of [[armL, -1], [armR, 1]]) {
    part(arm, _boxGeo, _iceSnow, 1.5, 1.0, 1.8, 0, 0.15, 0);           // pauldron slab
    crystal(arm, 0.5, 1.7, s * 0.5, 0.7, -0.3, -0.3, 0, s * 0.5);     // pauldron spike
    part(arm, _boxGeo, _iceMat, 0.9, 1.9, 1.0, 0, -0.95, 0);           // upper arm
    crystal(arm, 0.42, 1.3, s * 0.5, -0.8, 0, 0, 0, s * 0.5);
    part(arm, _boxGeo, _iceDeep, 0.75, 2.1, 0.85, 0, -2.95, 0);        // forearm
    // fist — a cluster of fist-sized crystals; the biggest is the weapon
    const fistCore = crystal(arm, 0.55, 1.5, 0, -4.15, 0.15, 0.25, 0, 0);
    if (s === 1) weaponMesh = fistCore;
    crystal(arm, 0.38, 1.0, 0.45, -3.95, 0.3, 0.5, 0, 0.5);
    crystal(arm, 0.38, 1.0, -0.45, -3.95, 0.3, 0.5, 0, -0.5);
  }

  // ---- head: small ice skull under a crystal crown, y≈10.3 ----
  const headG = new THREE.Group();
  headG.position.set(0, 10.35, 0.15);
  tilt.add(headG);
  part(headG, _boxGeo, _iceMat, 1.0, 0.85, 0.95, 0, 0, 0);             // skull
  part(headG, _boxGeo, _iceDeep, 0.85, 0.3, 0.8, 0, -0.55, 0.08);      // jaw
  part(headG, _boxGeo, _iceSnow, 1.05, 0.2, 1.0, 0, 0.45, 0);          // brow snow
  crystal(headG, 0.45, 1.9, 0, 0.95, -0.1, -0.15, 0, 0);               // crown center
  crystal(headG, 0.32, 1.4, -0.42, 0.8, -0.05, -0.1, 0, -0.3);
  crystal(headG, 0.32, 1.4, 0.42, 0.8, -0.05, -0.1, 0, 0.3);
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(_boxGeo, _iceEyeMat);
    eye.scale.set(0.16, 0.1, 0.06);
    eye.position.set(s * 0.27, 0.05, 0.5);
    headG.add(eye);
  }

  // ~40 m presence — a mountain that walks; crown clears the pit rim
  group.scale.setScalar(3.3);
  return { group, tilt, legL, legR, armL, armR, weapon: weaponMesh, core };
}

// ---------- ice spikes — destructible aegis keys ----------
const iceSpikes = [];
const iceBolts = [];
let iceShieldMesh = null, iceShieldWire = null, iceShieldBody = null;
const _iv = new THREE.Vector3(), _iv2 = new THREE.Vector3();

function buildIceSpike(x, z) {
  const gy = heightAt(x, z);
  const group = new THREE.Group();
  group.position.set(x, gy, z);
  const main = new THREE.Mesh(_coneGeo, _iceMat);
  main.scale.set(3.8, 10, 3.8);
  main.position.y = 5;
  main.rotation.z = 0.05; main.rotation.x = -0.04;
  main.castShadow = true;
  group.add(main);
  const s1 = new THREE.Mesh(_coneGeo, _iceShard);
  s1.scale.set(2.0, 6.5, 2.0); s1.position.set(2.7, 3.0, 1.1);
  s1.rotation.z = -0.4; s1.castShadow = true;
  group.add(s1);
  const s2 = new THREE.Mesh(_coneGeo, _iceDeep);
  s2.scale.set(1.5, 4.5, 1.5); s2.position.set(-2.5, 2.2, -0.9);
  s2.rotation.z = 0.45; s2.rotation.x = 0.2; s2.castShadow = true;
  group.add(s2);
  // base rubble + a glowing heart-crystal at the foot
  for (let i = 0; i < 4; i++) {
    const r = new THREE.Mesh(new THREE.DodecahedronGeometry(0.5 + Math.random() * 0.5, 0), _iceDeep);
    r.position.set((Math.random() - 0.5) * 5, 0.3, (Math.random() - 0.5) * 5);
    r.castShadow = true;
    group.add(r);
  }
  const heart = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 0), _iceCoreMat);
  heart.position.set(0, 1.6, 2.0);
  group.add(heart);
  scene.add(group);

  // static cannon body — props smash into it and the collide event
  // feeds damageIceSpike; the AABB keeps player/enemies/arc out too
  const body = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(x, gy + 5, z) });
  body.addShape(new CANNON.Box(new CANNON.Vec3(ICE_GIANT.spikeHalf, 5, ICE_GIANT.spikeHalf)));
  PHYS_WORLD.addBody(body);

  const aabb = {
    minX: x - ICE_GIANT.spikeHalf, maxX: x + ICE_GIANT.spikeHalf,
    minZ: z - ICE_GIANT.spikeHalf, maxZ: z + ICE_GIANT.spikeHalf,
    y0: gy - 0.5, y1: gy + 10.5,
  };
  STATIC_AABBS.push(aabb);

  const rec = {
    x, z, gy, group, body, aabb,
    hp: ICE_GIANT.spikeHp, maxHp: ICE_GIANT.spikeHp, alive: true,
  };
  body.__iceSpike = rec;
  body.addEventListener('collide', (ev) => {
    if (!rec.alive) return;
    const contact = ev.contact;
    if (!contact || !contact.getImpactVelocityAlongNormal) return;
    const impact = Math.abs(contact.getImpactVelocityAlongNormal());
    if (impact < 5) return;
    damageIceSpike(rec, impact, body.position);
  });
  iceSpikes.push(rec);
  return rec;
}

function damageIceSpike(rec, impact, point) {
  if (!rec || !rec.alive) return;
  const dmg = Math.min(500, impact * 16);
  rec.hp -= dmg;
  const p = point || rec.body.position;
  fxImpact(p.x, p.y, p.z, Math.min(20, dmg * 0.15));
  if (rec.hp <= 0) destroyIceSpike(rec);
}

function destroyIceSpike(rec) {
  if (!rec.alive) return;
  rec.alive = false;
  rec.group.visible = false;
  try { PHYS_WORLD.removeBody(rec.body); } catch (_) {}
  const ai = STATIC_AABBS.indexOf(rec.aabb);
  if (ai >= 0) { STATIC_AABBS.splice(ai, 1); noteStaticCollisionDirty(); }

  // shatter into TK-able ice shards — the mountain gives you ammo
  const n = 6 + Math.floor(Math.random() * 3);
  for (let i = 0; i < n; i++) {
    const nx = rec.x + (Math.random() - 0.5) * 7;
    const nz = rec.z + (Math.random() - 0.5) * 7;
    createProp('ice', nx, nz, heightAt(nx, nz), Math.random,
      { debris: true, scale: 0.5 + Math.random() * 0.9, mass: 1 + Math.random() * 3 });
  }
  fxDebris(rec.x, rec.gy + 4, rec.z, 0x9fd4ff);
  audioBreak();
  awardTkXp(40);
  shakeCamera(0.2);

  const left = iceSpikes.filter(s => s.alive).length;
  if (left > 0) {
    uiToast('ICE SPIKE DESTROYED', left + ' remain — the aegis holds');
  } else {
    uiToast('THE AEGIS SHATTERS', 'JOTUN is vulnerable');
    audioLevelUp();
    awardTkXp(150);
    const boss = enemies.find(e => e.kind === 'icegiant');
    const p = boss ? boss.body.position : new THREE.Vector3(rec.x, rec.gy + 4, rec.z);
    if (typeof environmentShockwave === 'function') {
      environmentShockwave(new THREE.Vector3(p.x, p.y - 4, p.z));
    }
  }
}

// ---------- aegis shield ----------
function initIceShield() {
  const R = ICE_GIANT.shieldRadius;
  iceShieldMesh = new THREE.Mesh(
    new THREE.IcosahedronGeometry(R, 1),
    new THREE.MeshBasicMaterial({ color: 0x5fd4ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
  );
  iceShieldWire = new THREE.Mesh(
    new THREE.IcosahedronGeometry(R, 1),
    new THREE.MeshBasicMaterial({ color: 0x8fe8ff, wireframe: true, transparent: true, opacity: 0.16, depthWrite: false })
  );
  iceShieldMesh.visible = iceShieldWire.visible = false;
  scene.add(iceShieldMesh, iceShieldWire);
  // the bubble is a real static sphere — thrown props genuinely bounce off
  iceShieldBody = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(0, -500, 0) });
  iceShieldBody.addShape(new CANNON.Sphere(R));
  PHYS_WORLD.addBody(iceShieldBody);
}

function iceAegisOn() { return iceSpikes.some(s => s.alive); }

// ---------- init / reset ----------
function initIceGiants() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  for (const s of ICE_GIANT.spikes) buildIceSpike(s.x, s.z);
  initIceShield();
}

function resetIce() {
  for (const s of iceSpikes) {
    s.alive = true; s.hp = s.maxHp; s.group.visible = true;
    s.body.position.set(s.x, s.gy + 5, s.z);
    try { PHYS_WORLD.addBody(s.body); } catch (_) {}
    if (!STATIC_AABBS.includes(s.aabb)) STATIC_AABBS.push(s.aabb);
  }
  for (const b of iceBolts) scene.remove(b.mesh);
  iceBolts.length = 0;
  for (const e of enemies) if (e.iceHurl) releaseIceHurl(e, true);
}

// ---------- boss powers ----------
function iceGiantHand(e, out) {
  e.weapon.getWorldPosition(out);
  return out;
}

// volley — arcing ice shards launched from the fist
function iceBoltVolley(e, playerPos) {
  iceGiantHand(e, _iv);
  for (let i = 0; i < ICE_GIANT.boltCount; i++) {
    const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), _iceFresnelMat);
    mesh.position.copy(_iv);
    scene.add(mesh);
    // aim at the player's chest with a little spread
    _iv2.set(playerPos.x + (Math.random() - 0.5) * 3,
             playerPos.y + 1.1 + (Math.random() - 0.5) * 2,
             playerPos.z + (Math.random() - 0.5) * 3).sub(_iv).normalize();
    iceBolts.push({
      mesh,
      vel: new THREE.Vector3(_iv2.x * ICE_GIANT.boltSpeed,
                             _iv2.y * ICE_GIANT.boltSpeed + 2.5,
                             _iv2.z * ICE_GIANT.boltSpeed),
      life: 4,
    });
  }
  audioThrow(24);
}

function iceBoltShatter(b) {
  fxImpact(b.mesh.position.x, b.mesh.position.y, b.mesh.position.z, 5);
  scene.remove(b.mesh);
}

// TK hurl — the giant seizes a prop and yeets it at you
function findIceHurlProp(e) {
  const bp = e.body.position;
  let best = null, bd = 26 * 26;
  for (const rec of propBodies) {
    if (rec.dead || rec.body.type === CANNON.Body.KINEMATIC) continue; // held/pinned/ghost props are untouchable
    if ((rec.mass || 5) > 90) continue;                                 // he lifts boulders, not monoliths
    const p = rec.body.position;
    const dx = p.x - bp.x, dz = p.z - bp.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bd) { bd = d2; best = rec; }
  }
  return best;
}

function startIceHurl(e, rec) {
  const b = rec.body;
  b.type = CANNON.Body.KINEMATIC;
  b.allowSleep = false;
  b.wakeUp();
  b.velocity.set(0, 0, 0);
  e.iceHurl = {
    rec, t: 0, dur: 0.75,
    sx: b.position.x, sy: b.position.y, sz: b.position.z,
  };
  audioGrab();
}

function releaseIceHurl(e, dropOnly) {
  const h = e.iceHurl;
  if (!h) return;
  e.iceHurl = null;
  const b = h.rec.body;
  if (b.type !== CANNON.Body.KINEMATIC) return;
  b.type = CANNON.Body.DYNAMIC;
  b.allowSleep = true;
  b.wakeUp();
  if (!dropOnly && typeof player !== 'undefined' && player.pos) {
    // launch at the player's chest — speed scales with distance
    iceGiantHand(e, _iv);
    const dx = player.pos.x - b.position.x;
    const dy = (player.pos.y + 1.2) - b.position.y;
    const dz = player.pos.z - b.position.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sp = Math.min(48, 26 + d * 0.3);
    b.velocity.set(dx / d * sp, dy / d * sp + 3.5, dz / d * sp);
    b.angularVelocity.set((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6);
    audioThrow(30);
    fxReleasePuff(b.position.x, b.position.y, b.position.z);
  }
}

// ---------- per-frame ----------
function updateIceGiants(dt, time, playerPos) {
  if ((typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) ||
      !iceShieldMesh || !iceShieldWire || !iceShieldBody) return;
  const boss = enemies.find(e => e.kind === 'icegiant' && !e.dead);
  const aegis = iceAegisOn();

  // shield follows the giant; hidden while he lies dead
  const showShield = aegis && !!boss;
  iceShieldMesh.visible = showShield;
  iceShieldWire.visible = showShield;
  if (boss) {
    boss.iceAegis = aegis;
    iceShieldBody.position.copy(boss.body.position);
    iceShieldMesh.position.copy(boss.body.position);
    iceShieldWire.position.copy(boss.body.position);
    const pulse = 0.06 + 0.035 * Math.sin((time || 0) * 2.6);
    iceShieldMesh.material.opacity = pulse;
    iceShieldWire.material.opacity = 0.13 + 0.08 * Math.sin((time || 0) * 2.6);
    // crystal fresnel rides the same heartbeat — aegis on = bright rims,
    // aegis broken = the body goes dim; a TK channel burns extra hot
    const channel = boss.iceHurl ? 0.45 : 0;
    _icePulseU.value = aegis
      ? 0.55 + 0.4 * Math.sin((time || 0) * 2.6) + channel
      : 0.1 + channel;
    iceShieldMesh.rotation.y = time * 0.15;
    iceShieldWire.rotation.y = -time * 0.11;
  } else {
    iceShieldBody.position.set(0, -500, 0);
  }

  // TK-held objects can't ghost through the bubble — repel them
  if (boss && aegis && tk.held && tk.held.body) {
    const hb = tk.held.body, bp = boss.body.position;
    const dx = hb.position.x - bp.x, dy = hb.position.y - bp.y, dz = hb.position.z - bp.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const R = ICE_GIANT.shieldRadius * 0.92;
    if (d < R && d > 0.001) {
      const k = R / d;
      hb.position.set(bp.x + dx * k, bp.y + dy * k, bp.z + dz * k);
      const v = hb.velocity, vn = (v.x * dx + v.y * dy + v.z * dz) / d;
      if (vn < 0) { v.x -= dx / d * vn; v.y -= dy / d * vn; v.z -= dz / d * vn; }
    }
  }

  if (!boss) {
    for (const e of enemies) if (e.iceHurl) releaseIceHurl(e, true); // died mid-channel — free the prop
    updateIceBolts(dt, playerPos);
    return;
  }
  const bp = boss.body.position;
  const pdx = playerPos.x - bp.x, pdz = playerPos.z - bp.z;
  const pdist = Math.hypot(pdx, pdz);
  // a pinned or TK-carried giant is helpless — no powers while restrained
  const active = !boss.pinned && !boss.held;

  // heavy footfalls — you feel the mountain walk
  const bSpeed = Math.hypot(boss.body.velocity.x, boss.body.velocity.z);
  if (pdist < 55 && bSpeed > 0.4) {
    boss.iceStepT = (boss.iceStepT || 0) - dt;
    if (boss.iceStepT <= 0) {
      boss.iceStepT = 0.85;
      audioLand(false);
      if (pdist < 35) shakeCamera(0.08);
    }
  }

  // ice-bolt volley at range
  boss.iceBoltCd = (boss.iceBoltCd === undefined ? 3 : boss.iceBoltCd) - dt;
  if (active && boss.iceBoltCd <= 0 && pdist > 10 && pdist < 80 && !boss.iceHurl) {
    iceBoltVolley(boss, playerPos);
    boss.iceBoltCd = 5.5;
  }

  // TK hurl — channel a prop, then launch it at you
  boss.iceHurlCd = (boss.iceHurlCd === undefined ? 5 : boss.iceHurlCd) - dt;
  if (boss.iceHurl) {
    const h = boss.iceHurl;
    if (!active || h.rec.dead) { releaseIceHurl(boss, true); }
    else {
      h.t += dt;
      const k = Math.min(1, h.t / h.dur);
      iceGiantHand(boss, _iv); // tracks the fist — the prop visibly rides his grip
      const arc = Math.sin(k * Math.PI) * 2.2;
      const b = h.rec.body;
      b.position.set(
        h.sx + (_iv.x - h.sx) * k,
        h.sy + (_iv.y - h.sy) * k + arc,
        h.sz + (_iv.z - h.sz) * k
      );
      b.velocity.set(0, 0, 0);
      if (typeof fxTkMotes === 'function' && Math.random() < 0.5) {
        fxTkMotes(b.position.x, b.position.y, b.position.z);
      }
      const core = boss.mesh && boss.mesh.userData.core;
      if (core) core.scale.setScalar(1 + k * 0.9);
      if (k >= 1) { releaseIceHurl(boss, false); boss.iceHurlCd = 9 + Math.random() * 5; }
    }
  } else {
    const core = boss.mesh && boss.mesh.userData.core;
    if (core && core.scale.x > 1.01) core.scale.setScalar(Math.max(1, core.scale.x - dt * 3));
    if (active && boss.iceHurlCd <= 0 && pdist < 55) {
      const prop = findIceHurlProp(boss);
      if (prop) { startIceHurl(boss, prop); boss.iceHurlCd = 12; }
      else boss.iceHurlCd = 3; // nothing to grab — look again soon
    }
  }

  // ground slam — shockwave + crater when you crowd him
  boss.iceSlamCd = (boss.iceSlamCd === undefined ? 8 : boss.iceSlamCd) - dt;
  if (active && boss.iceSlamCd <= 0 && pdist < 9 && !boss.iceHurl) {
    boss.iceSlamCd = 11;
    if (typeof environmentShockwave === 'function') {
      environmentShockwave(new THREE.Vector3(bp.x, bp.y - boss.lift + 0.5, bp.z));
    }
    fxDebris(bp.x, bp.y - boss.lift + 1, bp.z, 0x9fd4ff);
    audioLand(true);
    if (pdist < 20) shakeCamera(0.4);
  }

  updateIceBolts(dt, playerPos);
}

function updateIceBolts(dt, playerPos) {
  for (let i = iceBolts.length - 1; i >= 0; i--) {
    const b = iceBolts[i];
    b.life -= dt;
    b.vel.y -= 5 * dt;
    b.mesh.position.addScaledVector(b.vel, dt);
    b.mesh.lookAt(_iv.copy(b.mesh.position).add(b.vel));
    const p = b.mesh.position;
    let dead = b.life <= 0;
    if (!dead && typeof player !== 'undefined' && !player.dead) {
      const dx = p.x - player.pos.x, dy = p.y - (player.pos.y + 1.1), dz = p.z - player.pos.z;
      if (dx * dx + dy * dy + dz * dz < 2.1) {
        if (player.vel) {
          const vl = Math.hypot(b.vel.x, b.vel.z) || 1;
          player.vel.x += (b.vel.x / vl) * 5.5;
          player.vel.y = Math.max(player.vel.y || 0, 2.4);
          player.vel.z += (b.vel.z / vl) * 5.5;
        }
        if (typeof shakeCamera === 'function') shakeCamera(0.22);
        damagePlayer(ICE_GIANT.boltDamage, 'ice');
        dead = true;
      }
    }
    if (!dead && p.y < heightAt(p.x, p.z) + 0.2) dead = true;
    if (dead) { iceBoltShatter(b); iceBolts.splice(i, 1); }
  }
}

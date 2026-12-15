// ============================================================
// camp.js — the barbarian camp, now GORM's stronghold: the warchief
// holds the fire-pit center ringed by three spread-out TK-able huts
// (one physics body each) and their five guards.
//
// Huts are CONTAINERS, not grab-bags: plank floor + walled interior
// with a doorway. Enemies inside stand on the floor — when the hut
// rises they ride it like a moving platform, when it slides they
// get carried by floor friction, and walls keep them in (the door
// is the only way out). While the hut is carried/airborne, contained
// enemies glue to its transform; once it settles they step out.
// The hut's TK mass always includes everyone inside.
// ============================================================
//
// FILE MAP:
//   hut construction (plank floor, walls, doorway, campfire) ·
//   hut-space coordinate helpers · floor/containment queries ·
//   riders (enemies riding a moving hut) · updateCamps per-frame ·
//   init/reset

const huts = [];
let campFire = null;

const _hutWood = new THREE.MeshStandardMaterial({ color: 0x6b4a2c, roughness: 0.9 });
const _hutWoodD = new THREE.MeshStandardMaterial({ color: 0x4e3620, roughness: 0.95 });
const _hutFloor = new THREE.MeshStandardMaterial({ color: 0x7d5a35, roughness: 0.85 });
const _hutThatch = new THREE.MeshStandardMaterial({ color: 0xa8874e, roughness: 1 });
const _hutHide = new THREE.MeshStandardMaterial({ color: 0x7a5c3a, roughness: 0.9, side: THREE.DoubleSide });
const _fireMat = new THREE.MeshBasicMaterial({ color: 0xff7722 });
const _coalMat = new THREE.MeshStandardMaterial({ color: 0x2a2018, roughness: 1, emissive: 0xff4400, emissiveIntensity: 0.6 });

// hut-local wall boxes (XZ) — interior half-size ~1.5, walls 0.16 thick.
// Front (+z) leaves a 1.24 m doorway gap for |lx| < 0.62.
const HUT_WALLS = [
  { minX: -1.72, maxX: 1.72, minZ: -1.74, maxZ: -1.38 },  // back
  { minX: -1.74, maxX: -1.38, minZ: -1.72, maxZ: 1.72 },  // left
  { minX: 1.38, maxX: 1.74, minZ: -1.72, maxZ: 1.72 },    // right
  { minX: -1.72, maxX: -0.62, minZ: 1.38, maxZ: 1.74 },   // front L
  { minX: 0.62, maxX: 1.72, minZ: 1.38, maxZ: 1.74 },     // front R
];
// hide-flap door — solid in the doorway only while closed
const HUT_DOOR_WALL = { minX: -0.66, maxX: 0.66, minZ: 1.36, maxZ: 1.78 };
const HUT_WALLS_DOOR = [...HUT_WALLS, HUT_DOOR_WALL];
const HUT_Y0 = -1.62, HUT_Y1 = 1.28;   // wall span, local y rel. body center
const HUT_FLOOR_LIFT = -1.42;          // floor top, local y rel. body center
const HUT_HALF = 1.45;                 // interior half-extent

function hutHitMeshes() {
  const out = [];
  for (const h of huts) out.push(...h.hitMeshes);
  return out;
}

// ---------- hut construction ----------
function buildHut(hx, hz, ry) {
  const gy = heightAt(hx, hz);
  const group = new THREE.Group();
  group.position.set(hx, gy + 1.65, hz); // tracks the physics body CENTER
  group.rotation.y = ry;
  scene.add(group);
  // meshes are authored ground-relative (y=0 at the floor) — the inner
  // group drops them by the body-center offset so visuals match the hitbox
  const inner = new THREE.Group();
  inner.position.y = -1.65;
  group.add(inner);

  const box = (w, h, d, mat, x, y, z, parent) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    (parent || inner).add(m);
    return m;
  };
  const post = (x, z) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 3.0, 7), _hutWoodD);
    m.position.set(x, 1.5, z);
    m.castShadow = true;
    inner.add(m);
  };

  // floor — plank platform the occupants stand on
  box(2.9, 0.14, 2.9, _hutFloor, 0, 0.16, 0);
  // corner posts + plank walls (front has a 1.1 m doorway)
  for (const [px, pz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) post(px, pz);
  box(3.1, 2.5, 0.12, _hutWood, 0, 1.33, -1.52);                   // back
  box(0.12, 2.5, 3.1, _hutWood, -1.52, 1.33, 0);                  // left
  box(0.12, 2.5, 3.1, _hutWood, 1.52, 1.33, 0);                   // right
  box(0.95, 2.5, 0.12, _hutWood, -1.07, 1.33, 1.52);              // front L
  box(0.95, 2.5, 0.12, _hutWood, 1.07, 1.33, 1.52);               // front R
  box(1.1, 0.5, 0.12, _hutWood, 0, 2.2, 1.52);                    // lintel
  // hide door flap — top-hinged pivot so it kicks open outward
  const doorPivot = new THREE.Group();
  doorPivot.position.set(0, 2.42, 1.53);
  inner.add(doorPivot);
  const flap = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.3, 0.06), _hutHide);
  flap.position.y = -1.15;
  flap.castShadow = flap.receiveShadow = true;
  doorPivot.add(flap);
  // side + back hide flaps — open-sided shelter read
  box(2.9, 1.6, 0.05, _hutHide, 0, 1.7, -1.53);
  // thatch roof — 4-sided cone, slight overhang
  const roof = new THREE.Mesh(new THREE.ConeGeometry(2.5, 1.7, 4), _hutThatch);
  roof.position.y = 3.35;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = roof.receiveShadow = true;
  inner.add(roof);
  // ridge pole
  const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.4, 6), _hutWoodD);
  ridge.rotation.z = Math.PI / 2;
  ridge.position.y = 4.15;
  ridge.castShadow = true;
  inner.add(ridge);

  // physics — one dynamic body for the whole hut. Group 8 keeps enemies
  // from cannon-colliding with it (they're handled analytically below).
  const body = new CANNON.Body({
    mass: CAMP.hutMass,
    position: new CANNON.Vec3(hx, gy + 1.65, hz),
    collisionFilterGroup: 8,
  });
  body.addShape(new CANNON.Box(new CANNON.Vec3(1.7, 1.65, 1.7)));
  body.quaternion.setFromEuler(0, ry, 0);
  body.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
  PHYS_WORLD.addBody(body);

  const hut = {
    group, body, riders: [], mass: CAMP.hutMass,
    support: 1.65, yaw: ry, home: { x: hx, y: gy, z: hz, ry },
    hitMeshes: [], airborne: false, vy: 0, dead: false,
    doorX: hx, doorZ: hz, speed: 0, door: null,
  };
  group.traverse(o => { if (o.isMesh) { o.userData.hut = hut; hut.hitMeshes.push(o); } });
  hut.door = { pivot: doorPivot, open: 0 };
  huts.push(hut);
  return hut;
}

function buildCampFire() {
  const fx = CAMP.x, fz = CAMP.z + 1.5;
  const fy = heightAt(fx, fz);
  const g = new THREE.Group();
  g.position.set(fx, fy, fz);
  scene.add(g);
  // stone ring
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const st = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), _hutWoodD);
    st.position.set(Math.cos(a) * 0.75, 0.12, Math.sin(a) * 0.75);
    st.castShadow = true;
    g.add(st);
  }
  // coals + flame
  const coals = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.55, 0.14, 8), _coalMat);
  coals.position.y = 0.1;
  g.add(coals);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.9, 7), _fireMat);
  flame.position.y = 0.6;
  g.add(flame);
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.8, 6), _hutWoodD);
    log.rotation.z = Math.PI / 2.3;
    log.rotation.y = (i / 3) * Math.PI;
    log.position.y = 0.28;
    g.add(log);
  }
  const light = (typeof addLamp === 'function')
    ? addLamp(g, 0, 1.0, 0, { color: 0xff8844, intensity: 14, distance: 13, decay: 1.6, manual: true, persistent: true })
    : { intensity: 14, visible: true };
  campFire = { group: g, flame, light, t: 0 };
}

// ---------- hut-space helpers ----------
// world XZ → hut-local XZ (yaw only; tilt ignored — huts stay near-upright)
function hutLocalXZ(hut, x, z) {
  const p = hut.body.position;
  const dx = x - p.x, dz = z - p.z;
  const c = Math.cos(hut.yaw), s = Math.sin(hut.yaw);
  return { x: dx * c + dz * s, z: -dx * s + dz * c };
}
function hutWorldXZ(hut, lx, lz) {
  const p = hut.body.position;
  const c = Math.cos(hut.yaw), s = Math.sin(hut.yaw);
  return { x: p.x + lx * c - lz * s, z: p.z + lx * s + lz * c };
}
// world-space top of the hut floor
function hutFloorTop(hut) { return hut.body.position.y + HUT_FLOOR_LIFT; }

// floor as a platform: returns floor-top Y if (x,z) is inside the hut
// footprint AND feetY is close enough to step onto it. Guards against
// snapping an enemy/player up to a hut flying overhead.
function hutFloorAt(x, z, feetY) {
  let best = -Infinity;
  for (const hut of huts) {
    if (hut.dead) continue;
    const l = hutLocalXZ(hut, x, z);
    if (Math.abs(l.x) > HUT_HALF || Math.abs(l.z) > HUT_HALF) continue;
    const ft = hutFloorTop(hut);
    if (feetY < ft - 0.7 || feetY > ft + 1.4) continue;
    if (ft > best) best = ft;
  }
  return best;
}

// is a FEET-position inside the hut interior? (enemy body pos = feet + lift)
function hutContainsFeet(hut, x, feetY, z) {
  const l = hutLocalXZ(hut, x, z);
  if (Math.abs(l.x) > HUT_HALF || Math.abs(l.z) > HUT_HALF) return false;
  const ft = hutFloorTop(hut);
  return feetY > ft - 0.5 && feetY < ft + 2.6;
}

// door-bias query for enemies.js — the hut an enemy is standing inside
function campHutAt(x, feetY, z) {
  for (const hut of huts) {
    if (hut.dead || hut.airborne) continue;
    if (hutContainsFeet(hut, x, feetY, z)) return hut;
  }
  return null;
}

// push an actor (circle in XZ) out of the hut's wall boxes, in hut-local
// space where the walls are axis-aligned. pos.x/z mutated in place.
// yLo/yHi = actor's world-space vertical span; radius = XZ radius.
function hutResolveActor(hut, pos, radius, yLo, yHi) {
  const bp = hut.body.position;
  const wy0 = bp.y + HUT_Y0, wy1 = bp.y + HUT_Y1;
  if (yHi < wy0 || yLo > wy1) return;
  const l = hutLocalXZ(hut, pos.x, pos.z);
  let lx = l.x, lz = l.z, pushed = false;
  const walls = (hut.door && hut.door.open < 0.4) ? HUT_WALLS_DOOR : HUT_WALLS;
  for (const w of walls) {
    const cx = Math.max(w.minX, Math.min(lx, w.maxX));
    const cz = Math.max(w.minZ, Math.min(lz, w.maxZ));
    let dx = lx - cx, dz = lz - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= radius * radius) continue;
    pushed = true;
    if (d2 < 0.0001) {
      // center inside the wall slab — exit along smallest penetration
      const pl = lx - w.minX, pr = w.maxX - lx, pt = lz - w.minZ, pb = w.maxZ - lz;
      const m = Math.min(pl, pr, pt, pb);
      if (m === pl) lx = w.minX - radius;
      else if (m === pr) lx = w.maxX + radius;
      else if (m === pt) lz = w.minZ - radius;
      else lz = w.maxZ + radius;
    } else {
      const d = Math.sqrt(d2);
      lx = cx + dx / d * radius;
      lz = cz + dz / d * radius;
    }
  }
  if (pushed) {
    const w = hutWorldXZ(hut, lx, lz);
    pos.x = w.x; pos.z = w.z;
  }
}

// ---------- riders ----------
function hutTotalMass(hut) {
  let m = CAMP.hutMass;
  for (const e of hut.riders) if (!e.dead) m += (e.stats && e.stats.mass) || 70;
  return m;
}

// glue an enemy to the hut transform — feet planted on the floor
function mountRider(hut, e) {
  if (e.ridingHut || e.dead || e.held) return;
  const l = hutLocalXZ(hut, e.body.position.x, e.body.position.z);
  e.rideOX = Math.max(-HUT_HALF, Math.min(HUT_HALF, l.x));
  e.rideOZ = Math.max(-HUT_HALF, Math.min(HUT_HALF, l.z));
  e.rideY = e.lift + HUT_FLOOR_LIFT; // body center → feet rest on floor top
  e.ridingHut = hut;
}

// hut touched down — occupants took the landing with it. Hard impacts
// hurt (same curve as fall damage); everyone inside loses the glue and
// resumes AI, walking out the doorway.
function hutLanded(hut, impact) {
  for (const e of hut.riders) {
    if (e.dead) continue;
    if (e.ridingHut === hut) { e.ridingHut = null; e.slamReady = true; }
    if (impact > 9) damageEnemy(e, (impact - 8) * 1.8, e.body.position);
  }
}

// ---------- per-frame ----------
function updateCamps(dt) {
  for (const hut of huts) {
    const b = hut.body, p = b.position;
    const q = b.quaternion;
    hut.yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    hut.speed = b.type === CANNON.Body.KINEMATIC ? 0 :
      Math.hypot(b.velocity.x, b.velocity.z);

    // doorway world pos — enemies inside steer here to exit
    const d = hutWorldXZ(hut, 0, 2.0);
    hut.doorX = d.x; hut.doorZ = d.z;

    // hide door — opens for any enemy or the player near the doorway,
    // swings shut behind them
    {
      const dd = hutWorldXZ(hut, 0, 1.7);
      let near = false;
      for (const e of enemies) {
        if (e.dead || e.held) continue;
        const ep = e.body.position;
        if ((ep.x - dd.x) * (ep.x - dd.x) + (ep.z - dd.z) * (ep.z - dd.z) < 3.4) { near = true; break; }
      }
      if (!near && typeof player !== 'undefined' && !player.dead) {
        const pp = player.pos;
        if ((pp.x - dd.x) * (pp.x - dd.x) + (pp.z - dd.z) * (pp.z - dd.z) < 3.4) near = true;
      }
      // pinned huts have their doors locked shut — occupants stay in
      const target = (!hut.pinned && near) ? 1 : 0;
      hut.door.open += (target - hut.door.open) * Math.min(1, dt * 4);
      hut.door.pivot.rotation.x = -hut.door.open * 1.5; // bottom kicks up/outward
    }

    const groundY = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : heightAt(p.x, p.z);
    const gh = groundY + hut.support;
    const wasAir = hut.airborne;
    if (b.type === CANNON.Body.DYNAMIC) {
      hut.airborne = p.y > gh + 0.4 || Math.abs(b.velocity.y) > 2.5;
      // analytic ground clamp + soft landing (cannon has no terrain)
      if (typeof settleDynamicBodyOnGround === 'function') {
        const gRes = settleDynamicBodyOnGround(b, groundY, dt, { bounce: 0.1 });
        if (gRes.grounded) {
          const impact = Math.max(gRes.impact, -hut.vy);
          hut.vy = b.velocity.y;
          if (wasAir && hut.riders.length) hutLanded(hut, impact);
        } else {
          hut.vy = b.velocity.y;
        }
      } else if (p.y < gh) {
        const impact = -hut.vy;
        p.y = gh;
        hut.vy = impact > 2.8 ? impact * 0.1 : 0;
        b.velocity.y = hut.vy;
        if (wasAir && hut.riders.length) hutLanded(hut, impact);
        b.velocity.x *= 0.8; b.velocity.z *= 0.8;
        b.angularVelocity.x *= 0.8; b.angularVelocity.y *= 0.75; b.angularVelocity.z *= 0.8;
      } else {
        hut.vy = b.velocity.y;
      }
      // settle rotation toward upright when nearly at rest
      if (b.sleepState !== 2) {
        const sp = hut.speed;
        if (sp < 1.5 && Math.abs(b.velocity.y) < 1) {
          _upV.set(0, 1, 0).applyQuaternion(_hq.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w));
          b.angularVelocity.x += -_upV.z * 2.4 * dt;
          b.angularVelocity.z +=  _upV.x * 2.4 * dt;
          b.angularVelocity.x *= (1 - Math.min(1, dt * 1.5));
          b.angularVelocity.y *= (1 - Math.min(1, dt * 2.5));
          b.angularVelocity.z *= (1 - Math.min(1, dt * 1.5));
        }
      }
    } else {
      hut.airborne = false;
      hut.vy = 0;
    }

    // containment scan — anyone inside the volume is cargo for the mass
    // calc, and glues to the hut while it's being carried or flying
    hut.riders.length = 0;
    const carried = (tk.held && tk.held.rec === hut) || hut.airborne || hut.speed > 1.2;
    for (const e of enemies) {
      if (e.dead || e.held) continue;
      const ep = e.body.position;
      if (!hutContainsFeet(hut, ep.x, ep.y - e.lift, ep.z)) continue;
      hut.riders.push(e);
      if (carried) mountRider(hut, e);
      else if (e.ridingHut === hut) { e.ridingHut = null; e.slamReady = true; }
    }
    hut.mass = hutTotalMass(hut);
    if (tk.held && tk.held.rec === hut) tk.held.mass = hut.mass;

    // enemies vs hut walls + floor carry — analytic, any yaw
    for (const e of enemies) {
      if (e.dead || e.held || e.ridingHut === hut) continue;
      const ep = e.body.position;
      const feetY = ep.y - e.lift;
      // quick reject
      const l = hutLocalXZ(hut, ep.x, ep.z);
      if (Math.abs(l.x) > 2.4 || Math.abs(l.z) > 2.4) continue;
      hutResolveActor(hut, ep, 0.5, feetY, feetY + 1.9);
      // floor friction — a moving floor carries who stands on it
      if (hut.speed > 0.05 && hutContainsFeet(hut, ep.x, feetY, ep.z)) {
        ep.x += b.velocity.x * dt;
        ep.z += b.velocity.z * dt;
      }
    }

    // sync visual to the body
    hut.group.position.copy(p);
    hut.group.quaternion.set(q.x, q.y, q.z, q.w);
  }

  // campfire flicker
  if (campFire) {
    campFire.t += dt;
    const f = 0.85 + Math.sin(campFire.t * 11) * 0.1 + Math.sin(campFire.t * 23.7) * 0.06;
    campFire.flame.scale.set(f, 0.9 + Math.sin(campFire.t * 17) * 0.15, f);
    campFire.light.intensity = 12 + Math.sin(campFire.t * 13) * 3 + Math.sin(campFire.t * 29) * 1.5;
  }
}
const _hq = new THREE.Quaternion(), _upV = new THREE.Vector3(0, 1, 0);

// ---------- lifecycle ----------
function initCamp() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  for (const hs of CAMP.huts) buildHut(CAMP.x + hs.dx, CAMP.z + hs.dz, hs.ry);
  if (!campFire) buildCampFire(); // decorative — survives hut resets
  // no manual mounting — the containment scan picks up anyone inside
}

function resetCamps() {
  for (const hut of huts) {
    for (const e of hut.riders) if (!e.dead && e.ridingHut === hut) e.ridingHut = null;
    try { PHYS_WORLD.removeBody(hut.body); } catch (_) {}
    scene.remove(hut.group);
  }
  huts.length = 0;
  initCamp();
}

// ---------- vehicles: parked-car GLBs ----------
// Parked-car props for the settlement. Cars are static dressing — no
// physics of their own (lots/curb colliders already cover them). Each
// model is normalized once per spawn: stretched on X/Z to real-car
// proportions while wheel nodes are counter-scaled so they stay
// circular. Front of every model is local +Z, matching buildParkedCar's ry.

// ---------- model table ----------
const CAR_GLB = {
  // Kenney delivery truck — the one old-kit survivor, used as a prop
  delivery:         'assets/vehicles/delivery.glb',
  // Quaternius CC0 cars (poly.pizza) — realistic proportions, muted
  // factory colors; front is local +Z
  car_a:            'assets/vehicles/quaternius/car_a.glb',
  car_b:            'assets/vehicles/quaternius/car_b.glb',
  car_c:            'assets/vehicles/quaternius/car_c.glb',
  suv_q:            'assets/vehicles/quaternius/suv.glb',
  sports_a:         'assets/vehicles/quaternius/sports_a.glb',
  sports_b:         'assets/vehicles/quaternius/sports_b.glb',
};

// civilian curb/lot rotation — sedans/SUVs dominate, sports stay rare;
// delivery stays out (it's the truck prop, not a curb car).
const CAR_POOL = ['car_a', 'car_c', 'suv_q', 'car_b',
  'car_a', 'suv_q', 'car_c', 'sports_a', 'car_a', 'sports_b', 'car_c'];

// ---------- GLB cache / preload ----------
const _carLoader = (typeof THREE !== 'undefined' && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;
const _carCache = new Map();    // name -> gltf
const _carPending = new Map();  // name -> Promise

function carGLBLoad(name) {
  const url = CAR_GLB[name];
  if (!url) return Promise.reject(new Error('unknown car ' + name));
  if (_carCache.has(name)) return Promise.resolve(_carCache.get(name));
  if (_carPending.has(name)) return _carPending.get(name);
  if (!_carLoader) return Promise.reject(new Error('GLTFLoader unavailable'));
  const p = new Promise((res, rej) => {
    _carLoader.load(url, g => {
      _carCache.set(name, g);
      if (typeof queueObjectTextures === 'function') queueObjectTextures(g.scene);
      res(g);
    }, undefined,
      ev => rej(ev instanceof Error ? ev : new Error('car GLB failed: ' + url)));
  });
  _carPending.set(name, p);
  p.catch(err => {
    _carPending.delete(name);
    console.warn('[vehicles] GLB failed:', name, '-', err && err.message);
  });
  return p;
}

// warm downloads at script eval — ~1.7 MB total, lands during the title screen
function preloadVehicles() {
  if (!_carLoader) return;
  for (const k in CAR_GLB) carGLBLoad(k);
}
preloadVehicles();

function carGLBReady(name) {
  return !!CAR_GLB[name] && _carCache.has(name);
}

// ---------- spot -> model pick ----------
// Deterministic-ish pick so a given spot always gets the same car.
function carPick(x, z) {
  const h = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
  return CAR_POOL[Math.floor(h * CAR_POOL.length) % CAR_POOL.length];
}

const _CAR_TARGET_LEN = 4.4;  // metres, nose to tail
const _CAR_TARGET_W   = 1.85;

const _carMatCache = new Map(); // modelName|matUuid -> upgraded material
function _carGetMat(carName, m, meshName) {
  if (!m || !m.isMeshStandardMaterial) return m;
  const key = carName + '|' + m.uuid;
  if (_carMatCache.has(key)) return _carMatCache.get(key);
  const cm = m.clone();
  const nm = ((m.name || '') + ' ' + (meshName || '')).toLowerCase();
  if (/glass|window|windshield/.test(nm)) {
    cm.color.setHex(0x14202c);
    cm.roughness = 0.12;
    cm.metalness = 0.72;
    cm.userData.pbrEnvScale = 1.48;
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined') {
      MAT_PIPELINE_SYNC_MATS.add(cm);
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }
  } else if (/tire|wheel|rubber|black/.test(nm)) {
    cm.roughness = 0.88;
    cm.metalness = 0.04;
    if (typeof materialPipelineCalibratePBR === 'function') {
      materialPipelineCalibratePBR(cm, 'rock', { preserveNormalScale: true, envScale: 0.90 });
    }
  } else if (/light|lamp|head|tail|brake/.test(nm)) {
    cm.roughness = 0.22;
    cm.metalness = 0.22;
    cm.userData.pbrEnvScale = 1.12;
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined') {
      MAT_PIPELINE_SYNC_MATS.add(cm);
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }
  } else {
    cm.roughness = Math.min(cm.roughness != null ? cm.roughness : 0.42, 0.38);
    cm.metalness = Math.max(cm.metalness != null ? cm.metalness : 0.16, 0.26);
    if (cm.userData) cm.userData.triplanarApplied = false; // clone() does not copy onBeforeCompile
    if (typeof materialPipelineProcessMaterial === 'function') {
      materialPipelineProcessMaterial(cm, {
        meshName, url: CAR_GLB[carName], mode: 'detail', space: 'object',
        scale: 2.6, detailStrength: 0.16, edgeSmooth: 0.16, kind: 'paint',
      });
    }
  }
  _carMatCache.set(key, cm);
  return cm;
}

// ---------- spawn / normalize ----------
// Clone + normalize a car GLB to real proportions, wheels on y=0,
// centered on x/z, nose toward +Z. Returns a Group or null if the
// model isn't cached yet.
function carGLBSpawn(name) {
  const g = _carCache.get(name);
  if (!g) { carGLBLoad(name); return null; }
  const root = g.scene.clone(true);

  // measure the raw bounds first (clone-local space)
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  if (!isFinite(size.x) || size.x < 0.01) return null;

  // non-uniform stretch: X to target width, Z to target length, Y kept
  // (authored heights are already realistic). Wheel nodes are counter-
  // scaled so they stay circular — their positions still stretch with
  // the body, giving a proper wider wheelbase.
  const sx = _CAR_TARGET_W / size.x;
  const sz = _CAR_TARGET_LEN / size.z;
  const sy = 1;
  root.scale.set(sx, sy, sz);
  // counter-stretch wheel nodes so they stay circular. Match any node
  // named *wheel*, but skip
  // nodes nested inside another wheel node — merged axle groups would
  // otherwise get the counter-scale applied twice.
  const wheelNodes = [];
  root.traverse(o => { if (/wheel/i.test(o.name || '')) wheelNodes.push(o); });
  for (const w of wheelNodes) {
    let p = w.parent, nested = false;
    while (p && p !== root) {
      if (/wheel/i.test(p.name || '')) { nested = true; break; }
      p = p.parent;
    }
    if (nested) continue;
    w.scale.set(w.scale.x / sx, w.scale.y / sy, w.scale.z / sz);
  }
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const upgraded = mats.map(m => _carGetMat(name, m, o.name));
    o.material = Array.isArray(o.material) ? upgraded : upgraded[0];
  });

  const wrap = new THREE.Group();
  wrap.add(root);
  wrap.updateMatrixWorld(true);
  const wb = new THREE.Box3().setFromObject(wrap);
  const c = wb.getCenter(new THREE.Vector3());
  // ground/center on the INNER root — callers overwrite wrap.position
  // with the spot transform, so the offset can't live there
  root.position.set(-c.x, -wb.min.y, -c.z);

  // Compact the car's 12+ submeshes down to 1 mesh per shared material
  // so parked cars cost ~3-4 draw calls instead of 14+.
  if (typeof mergeStaticGeos === 'function') {
    wrap.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(wrap.matrixWorld).invert();
    const buckets = new Map();
    let canMerge = true;
    root.traverse(o => {
      if (!o.isMesh || Array.isArray(o.material) || !o.geometry) return;
      const g = o.geometry;
      if (!g.attributes || !g.attributes.position) { canMerge = false; return; }
      const sig = Object.keys(g.attributes).sort().join(',');
      const k = o.material.uuid + '|' + sig;
      let b = buckets.get(k);
      if (!b) { b = { mat: o.material, geos: [] }; buckets.set(k, b); }
      const rel = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      b.geos.push((g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(rel));
    });
    if (canMerge && buckets.size) {
      const merged = new THREE.Group();
      let ok = true;
      for (const b of buckets.values()) {
        const mg = mergeStaticGeos(b.geos);
        for (const g of b.geos) g.dispose();
        if (!mg) { ok = false; break; }
        const m = new THREE.Mesh(mg, b.mat);
        m.castShadow = true;
        m.receiveShadow = true;
        merged.add(m);
      }
      if (ok) {
        wrap.remove(root);
        wrap.add(merged);
      }
    }
  }
  return wrap;
}

// ---------- pending upgrades (primitive -> GLB swap) ----------
// Cars that spawned before their GLB finished loading register here;
// vehiclesUpdate retries them (called from updateSettlement).
const _carUpgrades = [];
function carRequestUpgrade(parent, x, z, ry, y, name, placeholder, rec) {
  _carUpgrades.push({ parent, x, z, ry, y, name, placeholder, rec });
}
function vehiclesUpdate(dt) {
  dt = dt || 1 / 60;
  if (_carUpgrades.length) {
    const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
    let upgraded = 0;
    for (let i = _carUpgrades.length - 1; i >= 0 && upgraded < 2; i--) {
      const u = _carUpgrades[i];
      const car = carGLBSpawn(u.name);
      if (!car) continue;
      upgraded++;
      _carUpgrades.splice(i, 1);
      if (u.placeholder && u.placeholder.parent) u.placeholder.parent.remove(u.placeholder);
      car.position.set(u.x, u.y, u.z);
      car.rotation.y = u.ry;
      u.parent.add(car);
      // GLB swap — the TK record keeps its body; re-point the visual
      // and re-attach the hit proxy to the new group (the old proxy
      // died with the placeholder)
      if (u.rec) {
        u.rec.proxy = null;
        u.rec.group = car;
        carAttachProxy(u.rec);
        carSyncVisual(u.rec);
      }
    }
    if (upgraded && _t0 && typeof profAsyncRecord === 'function') {
      profAsyncRecord('carUpgrade', performance.now() - _t0, upgraded + ' cars');
    }
  }
  carsUpdate(dt);
}

// ---------- TK-able cars ----------
// Parked cars are kinematic bodies (like drones/sentries): they never
// move on their own, TK seizes them like any object, and a released
// car flies ballistically until it lands — hard landings explode.
// Kinematic (not dynamic) on purpose: the lots' big static colliders
// would launch a 1300 kg dynamic body parked inside them.
const cars = [];
const CAR_TK = {
  mass: 1300,          // kg — real-car weight for seize/throw math
  half: [0.95, 0.8, 2.25], // cannon box half extents (x,y,z)
  clear: 0.85,         // body-center height above ground when parked
  explodeVy: 13,       // landing impact speed that sets it off
  radius: 9,           // blast radius — bigger than a barrel's 6
};
const _carProxyGeo = new THREE.BoxGeometry(CAR_TK.half[0] * 2, CAR_TK.half[1] * 2 + 0.4, CAR_TK.half[2] * 2);
const _carProxyMat = new THREE.MeshBasicMaterial();
const _carV = new THREE.Vector3(), _carQ = new THREE.Quaternion(), _carQ2 = new THREE.Quaternion();

// invisible box child matching the physics body — the TK raycast
// target. One per car keeps pickTargetCandidate cheap.
function carAttachProxy(rec) {
  if (!rec.group || rec.proxy) return;
  const p = new THREE.Mesh(_carProxyGeo, _carProxyMat);
  p.position.set(0, CAR_TK.clear, 0);
  p.visible = false;
  p.userData.car = rec;
  rec.group.add(p);
  rec.proxy = p;
}

// register a freshly spawned car visual — call after parent.add(group)
// with the PARENT it was added to (may be a district group, not scene)
function registerCarTK(parent, group, name) {
  group.updateMatrixWorld(true);
  const wp = new THREE.Vector3(), wq = new THREE.Quaternion();
  group.getWorldPosition(wp);
  group.getWorldQuaternion(wq);
  const b = new CANNON.Body({ mass: 0 });
  b.type = CANNON.Body.KINEMATIC;
  b.allowSleep = false;
  b.addShape(new CANNON.Box(new CANNON.Vec3(CAR_TK.half[0], CAR_TK.half[1], CAR_TK.half[2])));
  b.position.set(wp.x, wp.y + CAR_TK.clear, wp.z);
  b.quaternion.set(wq.x, wq.y, wq.z, wq.w);
  PHYS_WORLD.addBody(b);
  const rec = {
    name, group, parent, body: b, proxy: null,
    mass: CAR_TK.mass, held: false, flying: false, dead: false,
    home: new CANNON.Vec3(wp.x, wp.y + CAR_TK.clear, wp.z),
    homeQ: { x: wq.x, y: wq.y, z: wq.z, w: wq.w },
    syncPX: NaN, syncPY: NaN, syncPZ: NaN,
  };
  b.__car = rec;
  carAttachProxy(rec);
  cars.push(rec);
  return rec;
}

function carHitMeshes() {
  const out = [];
  for (const c of cars) if (!c.dead && !c.held && c.proxy) out.push(c.proxy);
  return out;
}

function carGrab(car) { car.held = true; car.flying = false; }
function carRelease(car) { car.held = false; car.flying = true; }

// body (world) -> group (parent-local) — only when the body moved
function carSyncVisual(car) {
  const b = car.body, g = car.group;
  const p = b.position;
  if (p.x === car.syncPX && p.y === car.syncPY && p.z === car.syncPZ) return;
  car.syncPX = p.x; car.syncPY = p.y; car.syncPZ = p.z;
  _carV.set(p.x, p.y - CAR_TK.clear, p.z);
  car.parent.worldToLocal(_carV);
  g.position.copy(_carV);
  _carQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
  car.parent.getWorldQuaternion(_carQ2).invert().multiply(_carQ);
  g.quaternion.copy(_carQ2);
}

function explodeCar(car) {
  if (car.dead) return;
  car.dead = true; car.held = false; car.flying = false;
  const p = car.body.position, R = CAR_TK.radius;
  PHYS_WORLD.removeBody(car.body);
  if (car.group) car.group.visible = false;
  // radial impulse on loose props — same trick as barrel blasts
  for (const other of propBodies) {
    if (other.dead) continue;
    const dx = other.body.position.x - p.x, dy = other.body.position.y - p.y, dz = other.body.position.z - p.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < R && d > 0.01) {
      const f = (1 - d / R) * 42;
      other.body.wakeUp();
      other.body.velocity.x += (dx / d) * f;
      other.body.velocity.y += (dy / d) * f + 6;
      other.body.velocity.z += (dz / d) * f;
    }
  }
  // shove sibling cars too — car bombs chain
  for (const o of cars) {
    if (o === car || o.dead) continue;
    const dx = o.body.position.x - p.x, dy = o.body.position.y - p.y, dz = o.body.position.z - p.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < R && d > 0.01) {
      const f = (1 - d / R) * 30;
      o.body.velocity.x += (dx / d) * f;
      o.body.velocity.y += (dy / d) * f + 5;
      o.body.velocity.z += (dz / d) * f;
      o.flying = true;
    }
  }
  // enemies take real blast damage — a car bomb is not a barrel
  for (const e of enemies) {
    if (e.dead || e.held) continue;
    const ep = e.body.position;
    const dx = ep.x - p.x, dy = ep.y - p.y, dz = ep.z - p.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < R && typeof damageEnemy === 'function') {
      damageEnemy(e, 150 * (1 - d / R), p);
      e.kbx += (dx / (d + 0.01)) * 14 * (1 - d / R);
      e.kbz += (dz / (d + 0.01)) * 14 * (1 - d / R);
      e.vy = Math.max(e.vy || 0, 8 * (1 - d / R));
    }
  }
  if (typeof onExplosion === 'function') onExplosion(p.x, p.y, p.z, R); // drones
  if (typeof enemyBlastFear === 'function') enemyBlastFear(p.x, p.y, p.z, R);
  fxExplosion(p.x, p.y, p.z);
  audioExplode();
  awardTkXp(80);
  const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 99;
  shakeCamera(Math.min(0.8, 45 / Math.max(4, pd)));
  if (typeof damagePlayer === 'function') damagePlayer(30 * Math.max(0, 1 - pd / R), 'explosion', p.x, p.z);
}

let _carCullT = 0;
function carsUpdate(dt) {
  _carCullT += dt;
  const doCull = _carCullT >= 0.25 && typeof player !== 'undefined' && player && player.pos;
  if (doCull) _carCullT = 0;
  const cullR = (typeof gfxPreset === 'function') ? gfxPreset().propCull * 1.45 : 145;
  const cullR2 = cullR * cullR;
  for (const car of cars) {
    if (car.dead) continue;
    const b = car.body, p = b.position;
    if (doCull && car.group && !car.held && !car.flying) {
      const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
      const d2 = dx * dx + dz * dz;
      const vis = d2 <= cullR2;
      if (car.group.visible !== vis) car.group.visible = vis;
      if (vis) {
        const wantSh = d2 <= 52 * 52;
        if (car._sh !== wantSh) {
          car._sh = wantSh;
          car.group.traverse(o => { if (o.isMesh && o !== car.proxy) o.castShadow = wantSh; });
        }
      }
    }
    // NaN recovery — same guard as drones/enemies
    if (!isFinite(p.x + p.y + p.z + b.velocity.x + b.velocity.y + b.velocity.z)) {
      p.copy(car.home);
      b.quaternion.set(car.homeQ.x, car.homeQ.y, car.homeQ.z, car.homeQ.w);
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      car.flying = false; car.held = false;
    }
    carSyncVisual(car);
    const held = car.held || (typeof tk !== 'undefined' && tk.held && tk.held.rec === car);
    if (held) continue;
    const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
    if (sp > 0.5) car.flying = true;
    const g = heightAt(p.x, p.z) + CAR_TK.clear;
    if (car.flying) {
      b.velocity.y -= 9.8 * dt;
      if (p.y <= g && b.velocity.y < 0) {
        const impact = -b.velocity.y;
        p.y = g;
        if (impact > CAR_TK.explodeVy) { explodeCar(car); continue; }
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        car.flying = false;
      }
    } else {
      // parked — settle onto whatever terrain is under it (craters move
      // cars), kill any residual drift
      if (Math.abs(p.y - g) > 0.03) p.y += (g - p.y) * 0.08;
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
    }
  }
}

// world reset — drop every car record/body before the town rebuilds
function resetCars() {
  for (const car of cars) {
    if (!car.dead) { try { PHYS_WORLD.removeBody(car.body); } catch (_) {} }
    if (car.group && car.group.parent) car.group.parent.remove(car.group);
  }
  cars.length = 0;
  _carUpgrades.length = 0;
}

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

// warm downloads at script eval — skip under WORLD_CLEAN_SLATE where only procedural enforcer cruisers spawn
function preloadVehicles() {
  if (!_carLoader) return;
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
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
  b.addEventListener('collide', (ev) => onCarCollide(rec, ev));
  carAttachProxy(rec);
  cars.push(rec);
  return rec;
}

function carHitMeshes() {
  const out = [];
  for (const c of cars) if (!c.dead && !c.held && c.proxy) out.push(c.proxy);
  return out;
}

function carGrab(car) {
  car.held = true;
  car.flying = false;
  if (car.driver === 'combine' && typeof wantedReportCrime === 'function') {
    wantedReportCrime(WANTED.crimeHeat * 0.75, 'vehicle_seized', car.body.position);
  }
}
function carRelease(car) { car.held = false; car.flying = true; }

function vehicleGroundHeight(x, z) {
  if (typeof surfaceHeightAt === 'function') return surfaceHeightAt(x, z);
  return typeof heightAt === 'function' ? heightAt(x, z) : 0;
}

// ---------- Composite Combine Enforcer Cruiser visual (procedural Three.js, zero 404s) ----------
let _enfGeo = null;
let _enfSharedMats = null;
function _ensureEnforcerAssets() {
  if (_enfGeo) return;
  _enfGeo = {
    hull:     new THREE.BoxGeometry(1.86, 0.56, 4.38),
    hood:     new THREE.BoxGeometry(1.76, 0.24, 1.38),
    cabin:    new THREE.BoxGeometry(1.66, 0.56, 2.08),
    glassF:   new THREE.BoxGeometry(1.56, 0.44, 0.10),
    glassS:   new THREE.BoxGeometry(1.69, 0.36, 1.78),
    bumperF:  new THREE.BoxGeometry(1.94, 0.34, 0.28),
    bullbar:  new THREE.BoxGeometry(1.22, 0.44, 0.16),
    stripe:   new THREE.BoxGeometry(1.89, 0.11, 3.62),
    lightbar: new THREE.BoxGeometry(1.16, 0.11, 0.24),
    sirenPod: new THREE.BoxGeometry(0.42, 0.12, 0.22),
    radar:    new THREE.CylinderGeometry(0.14, 0.20, 0.14, 10),
    head:     new THREE.BoxGeometry(0.32, 0.13, 0.08),
    tail:     new THREE.BoxGeometry(0.36, 0.11, 0.08),
    tire:     new THREE.CylinderGeometry(0.37, 0.37, 0.28, 14),
    rim:      new THREE.CylinderGeometry(0.21, 0.21, 0.30, 10),
  };
  _enfGeo.tire.rotateZ(Math.PI / 2);
  _enfGeo.rim.rotateZ(Math.PI / 2);

  _enfSharedMats = {
    armor:    new THREE.MeshStandardMaterial({ color: 0x262d36, roughness: 0.60, metalness: 0.48, side: THREE.FrontSide }),
    trim:     new THREE.MeshStandardMaterial({ color: 0x161b22, roughness: 0.52, metalness: 0.72, side: THREE.FrontSide }),
    stripe:   new THREE.MeshStandardMaterial({ color: 0x3b7ea8, roughness: 0.42, metalness: 0.32, side: THREE.FrontSide }),
    glass:    new THREE.MeshStandardMaterial({ color: 0x122230, roughness: 0.14, metalness: 0.78, side: THREE.FrontSide }),
    tire:     new THREE.MeshStandardMaterial({ color: 0x181a1e, roughness: 0.88, metalness: 0.06, side: THREE.FrontSide }),
    rim:      new THREE.MeshStandardMaterial({ color: 0x8d9aa8, roughness: 0.30, metalness: 0.84, side: THREE.FrontSide }),
    head:     new THREE.MeshStandardMaterial({ color: 0xfff6dc, emissive: 0xdceeff, emissiveIntensity: 0.9, roughness: 0.2, metalness: 0.1 }),
    tail:     new THREE.MeshStandardMaterial({ color: 0x991820, emissive: 0xcc222a, emissiveIntensity: 0.65, roughness: 0.25, metalness: 0.1 }),
  };
}

function buildEnforcerVehicleVisual() {
  _ensureEnforcerAssets();
  const root = new THREE.Group();
  const bodyWrap = new THREE.Group();
  root.add(bodyWrap);

  const addPart = (geo, mat, x, y, z, rx) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (rx) m.rotation.x = rx;
    m.castShadow = true;
    m.receiveShadow = true;
    bodyWrap.add(m);
    return m;
  };

  // Primary armored chassis hull + sloped hood + cabin superstructure
  addPart(_enfGeo.hull, _enfSharedMats.armor, 0, 0.58, 0);
  addPart(_enfGeo.hood, _enfSharedMats.armor, 0, 0.92, 1.32, 0.08);
  addPart(_enfGeo.cabin, _enfSharedMats.armor, 0, 1.16, -0.22);
  addPart(_enfGeo.glassF, _enfSharedMats.glass, 0, 1.15, 0.83, -0.32);
  addPart(_enfGeo.glassS, _enfSharedMats.glass, 0, 1.16, -0.24);
  addPart(_enfGeo.stripe, _enfSharedMats.stripe, 0, 0.66, 0.02);

  // Tactical bullbar, bumpers, roof lightbar housing & sensor dome
  addPart(_enfGeo.bumperF, _enfSharedMats.trim, 0, 0.42, 2.20);
  addPart(_enfGeo.bumperF, _enfSharedMats.trim, 0, 0.42, -2.18);
  addPart(_enfGeo.bullbar, _enfSharedMats.trim, 0, 0.66, 2.30);
  addPart(_enfGeo.lightbar, _enfSharedMats.trim, 0, 1.49, 0.08);
  addPart(_enfGeo.radar, _enfSharedMats.trim, 0, 1.50, -0.82);

  // Per-cruiser emissive siren pods so each vehicle reflects patrol / search / pursue
  const sirenMatL = new THREE.MeshStandardMaterial({ color: 0x331418, emissive: 0xff2233, emissiveIntensity: 0.05, roughness: 0.2, metalness: 0.2 });
  const sirenMatR = new THREE.MeshStandardMaterial({ color: 0x142238, emissive: 0x2299ff, emissiveIntensity: 0.05, roughness: 0.2, metalness: 0.2 });
  const sirenL = new THREE.Mesh(_enfGeo.sirenPod, sirenMatL);
  sirenL.position.set(-0.34, 1.52, 0.08);
  const sirenR = new THREE.Mesh(_enfGeo.sirenPod, sirenMatR);
  sirenR.position.set(0.34, 1.52, 0.08);
  bodyWrap.add(sirenL, sirenR);

  // Headlights + rear tail lights
  for (const s of [-1, 1]) {
    addPart(_enfGeo.head, _enfSharedMats.head, s * 0.64, 0.68, 2.20);
    addPart(_enfGeo.tail, _enfSharedMats.tail, s * 0.64, 0.68, -2.20);
  }

  // 4 independently rolling wheels (front pair mounted on steer pivots)
  const wheels = [];
  const frontSteerPivots = [];
  const wheelCoords = [
    [-0.92, 0.37,  1.38, true],
    [ 0.92, 0.37,  1.38, true],
    [-0.92, 0.37, -1.36, false],
    [ 0.92, 0.37, -1.36, false],
  ];
  for (const [wx, wy, wz, isFront] of wheelCoords) {
    const pivot = new THREE.Group();
    pivot.position.set(wx, wy, wz);
    const spinGroup = new THREE.Group();
    const tire = new THREE.Mesh(_enfGeo.tire, _enfSharedMats.tire);
    const rim = new THREE.Mesh(_enfGeo.rim, _enfSharedMats.rim);
    tire.castShadow = true;
    spinGroup.add(tire, rim);
    pivot.add(spinGroup);
    root.add(pivot);
    wheels.push(spinGroup);
    if (isFront) frontSteerPivots.push(pivot);
  }

  return { group: root, bodyWrap, wheels, frontSteerPivots, sirenMatL, sirenMatR };
}

// ---------- Obstacle / Master Planner OBB collision queries for vehicles ----------
const _vehEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _vehQuat = new THREE.Quaternion();
const _vehWallBest = { nx: 0, nz: 0, depth: 0, cx: 0, cz: 0 };

function vehicleFindWallContact(px, py, pz, r) {
  let hit = false;
  let bestDepth = 0, bnx = 0, bnz = 0, bcx = px, bcz = pz;
  const vy0 = py - 0.7, vy1 = py + 0.95;

  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed &&
      MASTER_PLANNER.spatial && typeof MASTER_PLANNER.spatial.queryPoint === 'function') {
    const hits = MASTER_PLANNER.spatial.queryPoint(px, pz, ['building'], r + 0.45);
    for (let i = 0; i < hits.length; i++) {
      const rec = hits[i];
      const o = rec && rec.obb;
      if (!o || (rec.data && rec.data.collapsed)) continue;
      if (vy1 < o.y0 || vy0 > o.y1) continue;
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
      if (!hit || depth > bestDepth) {
        hit = true;
        bestDepth = depth;
        bnx = lnx * o.cos + lnz * o.sin;
        bnz = -lnx * o.sin + lnz * o.cos;
        bcx = o.x + clx * o.cos + clz * o.sin;
        bcz = o.z - clx * o.sin + clz * o.cos;
      }
    }
  }
  if (typeof forEachCollisionBox === 'function') {
    forEachCollisionBox(px - r - 0.5, px + r + 0.5, pz - r - 0.5, pz + r + 0.5, (b) => {
      if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
      if (b.y1 < vy0 || b.y0 > vy1) return true;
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
      if (!hit || depth > bestDepth) {
        hit = true; bestDepth = depth; bnx = nx; bnz = nz; bcx = cx; bcz = cz;
      }
      return true;
    });
  }
  if (!hit) return null;
  _vehWallBest.nx = bnx; _vehWallBest.nz = bnz; _vehWallBest.depth = bestDepth;
  _vehWallBest.cx = bcx; _vehWallBest.cz = bcz;
  return _vehWallBest;
}

function vehicleProbeBlocked(x, z, pad, selfCar) {
  if (vehicleFindWallContact(x, vehicleGroundHeight(x, z) + CAR_TK.clear, z, pad)) return true;
  for (let i = 0; i < cars.length; i++) {
    const o = cars[i];
    if (o === selfCar || o.dead || o.held || o.flying) continue;
    const dx = o.body.position.x - x, dz = o.body.position.z - z;
    if (dx * dx + dz * dz < (pad + 1.8) * (pad + 1.8)) return true;
  }
  return false;
}

// ---------- Spawn & Damage for Enemy-Driven Enforcer Cruisers ----------
function spawnEnforcerVehicle(route) {
  if (!route || !route.pts || route.pts.length < 2) return null;
  const pts = route.pts;
  const idx = (route.startIdx || 0) % pts.length;
  const nextIdx = (idx + 1) % pts.length;
  const sx = pts[idx][0], sz = pts[idx][1];
  const nx = pts[nextIdx][0], nz = pts[nextIdx][1];
  const yaw = Math.atan2(nx - sx, nz - sz);
  const gy = vehicleGroundHeight(sx, sz);

  const vis = buildEnforcerVehicleVisual();
  vis.group.position.set(sx, gy, sz);
  vis.group.rotation.y = yaw;
  scene.add(vis.group);

  const b = new CANNON.Body({ mass: 0 });
  b.type = CANNON.Body.KINEMATIC;
  b.allowSleep = false;
  b.addShape(new CANNON.Box(new CANNON.Vec3(CAR_TK.half[0], CAR_TK.half[1], CAR_TK.half[2])));
  b.position.set(sx, gy + CAR_TK.clear, sz);
  _vehEuler.set(0, yaw, 0, 'YXZ');
  _vehQuat.setFromEuler(_vehEuler);
  b.quaternion.set(_vehQuat.x, _vehQuat.y, _vehQuat.z, _vehQuat.w);
  PHYS_WORLD.addBody(b);

  const rec = {
    id: route.id || ('cruiser_' + cars.length),
    name: 'enforcer_cruiser',
    driver: 'combine',
    faction: 'combine',
    lightPatrol: !!route.lightPatrol,
    zone: route.zone || 'city',
    group: vis.group,
    bodyWrap: vis.bodyWrap,
    wheels: vis.wheels,
    frontSteerPivots: vis.frontSteerPivots,
    sirenMatL: vis.sirenMatL,
    sirenMatR: vis.sirenMatR,
    parent: scene,
    body: b,
    proxy: null,
    mass: CAR_TK.mass,
    hp: (typeof ENFORCER_VEHICLES !== 'undefined' ? ENFORCER_VEHICLES.hp : 260),
    maxHp: (typeof ENFORCER_VEHICLES !== 'undefined' ? ENFORCER_VEHICLES.hp : 260),
    held: false,
    flying: false,
    dead: false,
    respawnT: 0,
    route: pts,
    wpIdx: nextIdx,
    yaw,
    speed: 0,
    steerAngle: 0,
    aiState: 'patrol', // 'patrol' | 'pursue' | 'search'
    searchAngle: Math.random() * Math.PI * 2,
    ramCd: 0,
    stuckT: 0,
    home: new CANNON.Vec3(sx, gy + CAR_TK.clear, sz),
    homeQ: { x: _vehQuat.x, y: _vehQuat.y, z: _vehQuat.z, w: _vehQuat.w },
    homeYaw: yaw,
    syncPX: NaN, syncPY: NaN, syncPZ: NaN, syncYaw: NaN,
  };
  b.__car = rec;
  b.addEventListener('collide', (ev) => onCarCollide(rec, ev));
  carAttachProxy(rec);
  cars.push(rec);
  return rec;
}

function initEnforcerVehicles() {
  if (typeof ENFORCER_VEHICLES === 'undefined' || !ENFORCER_VEHICLES.routes) return;
  for (const r of ENFORCER_VEHICLES.routes) {
    spawnEnforcerVehicle(r);
  }
}

function respawnEnforcerVehicle(car) {
  if (!car || !car.route) return;
  car.dead = false;
  car.held = false;
  car.flying = false;
  car.hp = car.maxHp;
  car.speed = 0;
  car.steerAngle = 0;
  car.aiState = (typeof wantedState === 'function' && wantedState() !== 'peaceful')
    ? (wantedState() === 'pursuit' ? 'pursue' : 'search') : 'patrol';
  car.yaw = car.homeYaw || 0;
  car.wpIdx = 1 % car.route.length;
  car.body.position.copy(car.home);
  car.body.quaternion.set(car.homeQ.x, car.homeQ.y, car.homeQ.z, car.homeQ.w);
  car.body.velocity.set(0, 0, 0);
  car.body.angularVelocity.set(0, 0, 0);
  car.stuckT = 0;
  car.reverseT = 0;
  car._crushHits = {};
  car._spawnGraceUntil = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) + 1500;
  if (typeof pendingBodyRemovals !== 'undefined' && Array.isArray(pendingBodyRemovals)) {
    const idx = pendingBodyRemovals.indexOf(car.body);
    if (idx >= 0) pendingBodyRemovals.splice(idx, 1);
  }
  try { PHYS_WORLD.addBody(car.body); } catch (_) {}
  if (car.group) car.group.visible = true;
  car.syncPX = NaN;
  carSyncVisual(car);
}

function applyCrushToCar(car, body, mass, impactSpeed, hitPt, opts) {
  if (!car || car.dead) return 0;
  if (body && body.__crushDisabled) return 0;
  const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (car._spawnGraceUntil && nowMs < car._spawnGraceUntil) return 0;
  const bid = (body && body.id !== undefined) ? body.id : -1;
  const cd = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.sweepCooldownMs) ? CRUSH_TUNING.sweepCooldownMs : 260;
  if (bid >= 0 && (!opts || !opts.skipCooldown)) {
    if (!car._crushHits) car._crushHits = {};
    const last = car._crushHits[bid];
    if (last !== undefined && nowMs - last < cd) return 0;
    car._crushHits[bid] = nowMs;
  }
  const effMass = (Number.isFinite(mass) && mass > 0)
    ? mass
    : (typeof getImpactBodyMass === 'function' ? getImpactBodyMass(body, opts) : ((body && body.mass) || 1));
  const spd = (Number.isFinite(impactSpeed) && impactSpeed > 0) ? impactSpeed : 0;
  const isStruct = !!(opts && opts.isStruct) ||
    (typeof isStructuralCrushBody === 'function' ? isStructuralCrushBody(body, opts) : effMass >= 180);
  const falling = !!(opts && opts.falling);
  const overhead = !!(opts && opts.overhead);

  // Ignore gentle light-prop nudges against parked/moving cars
  if (!isStruct && effMass < 80 && spd < 6.0) return 0;
  const minSpd = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.carMinSpeed) ? CRUSH_TUNING.carMinSpeed : 1.0;
  if (spd < minSpd && !falling && !overhead) return 0;

  const momScale = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.carMomentumScale) ? CRUSH_TUNING.carMomentumScale : 0.22;
  const floorBase = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.carCrushFloorBase) ? CRUSH_TUNING.carCrushFloorBase : 140;
  const floorPerKg = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.carCrushFloorPerKg) ? CRUSH_TUNING.carCrushFloorPerKg : 0.30;
  const floorCap = (typeof CRUSH_TUNING !== 'undefined' && CRUSH_TUNING.carCrushFloorCap) ? CRUSH_TUNING.carCrushFloorCap : 3000;

  const momDmg = effMass * spd * momScale;
  let crushFloor = 0;
  if ((isStruct || effMass >= 180) && (spd >= minSpd || falling || overhead)) {
    crushFloor = Math.min(floorCap, Math.max(floorBase, effMass * floorPerKg));
  }
  const dmg = Math.max(momDmg, crushFloor);
  if (dmg <= 0) return 0;

  // Damp upward bounce on the crushing slab so it stays planted on the wreck
  if (typeof _suppressHeavyBodyBounce === 'function' && (isStruct || effMass >= 80)) {
    _suppressHeavyBodyBounce(body);
  }
  damageCar(car, dmg, hitPt || (car.body && car.body.position));
  return dmg;
}

function onCarCollide(car, ev) {
  if (!car || car.dead || !ev || !ev.contact) return;
  const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (car._spawnGraceUntil && nowMs < car._spawnGraceUntil) return;
  const contact = ev.contact;
  const other = contact.bi === car.body ? contact.bj : contact.bi;
  if (!other || other === car.body || other.__crushDisabled) return;
  const mass = typeof getImpactBodyMass === 'function' ? getImpactBodyMass(other) : ((other && other.mass) || 1);
  const isStruct = typeof isStructuralCrushBody === 'function' ? isStructuralCrushBody(other) : mass >= 180;
  if (!isStruct && mass < 80) return;

  let impact = 0;
  if (contact.getImpactVelocityAlongNormal) {
    const v = contact.getImpactVelocityAlongNormal();
    impact = Number.isFinite(v) ? Math.abs(v) : 0;
  }
  const ov = other.velocity;
  let ovSpd = 0;
  if (ov && Number.isFinite(ov.x + ov.y + ov.z)) {
    ovSpd = Math.sqrt(ov.x * ov.x + ov.y * ov.y + ov.z * ov.z);
  }
  const effSpd = Math.max(impact, ovSpd);
  const falling = !!(ov && ov.y < -0.5);
  const overhead = !!(other.position && car.body && car.body.position && other.position.y >= car.body.position.y);
  applyCrushToCar(car, other, mass, effSpd, car.body.position, { isStruct, falling, overhead });
}

function damageCar(car, dmg, point) {
  if (!car || car.dead || !dmg || dmg <= 0) return;
  car.hp = (car.hp !== undefined ? car.hp : 260) - dmg;
  const pt = point || car.body.position;
  if (typeof fxSparks === 'function') fxSparks(pt.x, pt.y + 0.5, pt.z);
  if (typeof spawnDamageNumber === 'function') spawnDamageNumber(pt.x, pt.y + 1.2, pt.z, dmg);
  if (car.driver === 'combine' && typeof wantedReportCrime === 'function') {
    wantedReportCrime(WANTED.crimeHeat, 'vehicle_damaged', pt);
  }
  if (car.hp <= 0) explodeCar(car);
}

// body (world) -> group (parent-local) — only when the body moved/rotated
function carSyncVisual(car) {
  const b = car.body, g = car.group;
  const p = b.position;
  if (!isFinite(p.x + p.y + p.z + b.quaternion.x + b.quaternion.y + b.quaternion.z + b.quaternion.w)) return;
  const qSum = b.quaternion.x + b.quaternion.y * 3 + b.quaternion.z * 7 + b.quaternion.w * 11;
  if (p.x === car.syncPX && p.y === car.syncPY && p.z === car.syncPZ && qSum === car.syncYaw) return;
  car.syncPX = p.x; car.syncPY = p.y; car.syncPZ = p.z; car.syncYaw = qSum;
  _carV.set(p.x, p.y - CAR_TK.clear, p.z);
  if (car.parent && car.parent !== scene && car.parent.worldToLocal) car.parent.worldToLocal(_carV);
  g.position.copy(_carV);
  _carQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
  if (car.parent && car.parent !== scene && car.parent.getWorldQuaternion) {
    car.parent.getWorldQuaternion(_carQ2).invert().multiply(_carQ);
    g.quaternion.copy(_carQ2);
  } else {
    g.quaternion.copy(_carQ);
  }
}

function explodeCar(car) {
  if (car.dead) return;
  car.dead = true; car.held = false; car.flying = false;
  car.respawnT = (typeof ENFORCER_VEHICLES !== 'undefined' ? ENFORCER_VEHICLES.respawnTime : 35);
  const p = car.body.position, R = CAR_TK.radius;
  if (typeof pendingBodyRemovals !== 'undefined') pendingBodyRemovals.push(car.body);
  else try { PHYS_WORLD.removeBody(car.body); } catch (_) {}
  if (car.group) car.group.visible = false;
  if (car.driver === 'combine' && typeof wantedReportCrime === 'function') {
    wantedReportCrime(WANTED.killHeat + 14, 'vehicle_destroyed', p);
  }
  // radial impulse on loose props — same trick as barrel blasts
  if (typeof propBodies !== 'undefined') {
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
  if (typeof enemies !== 'undefined') {
    for (const e of enemies) {
      if (e.dead || e.held) continue;
      const ep = e.body.position;
      const dx = ep.x - p.x, dy = ep.y - p.y, dz = ep.z - p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < R && typeof damageEnemy === 'function') {
        const f = 1 - d / R;
        if (typeof enemyPush === 'function') {
          enemyPush(e, (dx / (d + 0.01)) * 14 * f, Math.max(4, 8 * f), (dz / (d + 0.01)) * 14 * f, 150 * f, p);
        } else {
          damageEnemy(e, 150 * f, p);
          e.kbx += (dx / (d + 0.01)) * 14 * f;
          e.kbz += (dz / (d + 0.01)) * 14 * f;
          e.vy = Math.max(e.vy || 0, 8 * f);
        }
      }
    }
  }
  if (typeof onExplosion === 'function') onExplosion(p.x, p.y, p.z, R); // drones
  // Shatter/damage nearby modular building panels & supports on car explosion (zero fake pebbles)
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
      typeof STRUCTURAL_ASSEMBLIES.getAssemblies === 'function' &&
      typeof STRUCTURAL_ASSEMBLIES.applyImpactToComponent === 'function') {
    const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
    const blastRad = Math.min(8.5, Math.max(4.0, R * 0.95));
    const blastRad2 = blastRad * blastRad;
    let hitsApplied = 0;
    for (let ai = 0; ai < asms.length && hitsApplied < 6; ai++) {
      const asm = asms[ai];
      const bld = asm && asm.building;
      if (!bld || !asm.components || asm.storyProtected || bld.storyProtected) continue;
      const maxB = Math.hypot(bld.w * 0.5, bld.d * 0.5) + blastRad + 1.0;
      if (Math.abs(p.x - bld.x) > maxB || Math.abs(p.z - bld.z) > maxB) continue;
      for (let ci = 0; ci < asm.components.length && hitsApplied < 6; ci++) {
        const comp = asm.components[ci];
        if (!comp || comp.state === 'broken' || !comp.pos) continue;
        const ddx = comp.pos.x - p.x, ddy = comp.pos.y - p.y, ddz = comp.pos.z - p.z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > blastRad2) continue;
        const d = Math.max(0.15, Math.sqrt(d2));
        const fall = Math.max(0.35, 1 - d / blastRad);
        const dir = new THREE.Vector3(ddx / d, Math.max(0.12, ddy / d), ddz / d).normalize();
        const hitPt = new THREE.Vector3(comp.pos.x, comp.pos.y, comp.pos.z);
        STRUCTURAL_ASSEMBLIES.applyImpactToComponent(
          comp,
          16.5 * fall,
          CAR_TK.mass * 0.65,
          hitPt,
          dir,
          { isTkThrown: true }
        );
        hitsApplied++;
      }
    }
  }
  if (typeof notifyHeavyImpactAt === 'function') {
    notifyHeavyImpactAt(p, 20000, CAR_TK.mass, 16, { explosive: true, radius: R });
  }
  if (typeof enemyBlastFear === 'function') enemyBlastFear(p.x, p.y, p.z, R);
  if (typeof fxExplosion === 'function') fxExplosion(p.x, p.y, p.z);
  if (typeof audioExplode === 'function') audioExplode();
  if (typeof awardTkXp === 'function') awardTkXp(80);
  const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 99;
  if (typeof shakeCamera === 'function') shakeCamera(Math.min(0.8, 45 / Math.max(4, pd)));
  if (pd < R && typeof player !== 'undefined' && player && !player.dead && player.vel) {
    const f = 1 - pd / R;
    const dx = player.pos.x - p.x, dz = player.pos.z - p.z;
    const dXZ = Math.hypot(dx, dz) || 1;
    player.vel.x += (dx / dXZ) * 14 * f;
    player.vel.y = Math.max(player.vel.y || 0, 5.5 * f);
    player.vel.z += (dz / dXZ) * 14 * f;
  }
  if (typeof damagePlayer === 'function') damagePlayer(30 * Math.max(0, 1 - pd / R), 'explosion', p.x, p.z);
}

// ---------- Enforcer Cruiser AI: Street Patrol, Pursuit, Ramming & Blocking ----------
function updateEnforcerVehicleAI(car, dt, time) {
  const b = car.body, p = b.position;
  const cfg = (typeof ENFORCER_VEHICLES !== 'undefined') ? ENFORCER_VEHICLES : {
    patrolSpeed: 10.5, searchSpeed: 13.5, pursueSpeedBase: 15.5, pursueSpeedMax: 21.0, steerRate: 2.6,
  };
  const wl = typeof wantedLevel === 'function' ? wantedLevel() : 0;
  const wState = typeof wantedState === 'function' ? wantedState() : (wl > 0 ? 'pursuit' : 'peaceful');
  const pPos = (typeof player !== 'undefined' && player && player.pos && !player.dead) ? player.pos : null;

  // Determine tactical AI mode directly from the unified wanted state
  if (wl <= 0 || wState === 'peaceful' || !pPos) {
    car.aiState = 'patrol';
  } else if (wState === 'pursuit') {
    car.aiState = 'pursue';
  } else {
    car.aiState = 'search';
  }

  // Pick steering destination & desired speed
  let tx = p.x, tz = p.z, wantSpd = cfg.patrolSpeed;
  let distToPlayer = Infinity;
  if (pPos) distToPlayer = Math.hypot(pPos.x - p.x, pPos.z - p.z);
  car.ramCd = Math.max(0, (car.ramCd || 0) - dt);

  if (car.aiState === 'pursue' && pPos) {
    // Dedicated vehicle pursuit: intercept, ram, and cut off/block — never fires infantry bullets
    const pvx = (player.vel && Number.isFinite(player.vel.x)) ? player.vel.x : 0;
    const pvz = (player.vel && Number.isFinite(player.vel.z)) ? player.vel.z : 0;
    const pSpd = Math.hypot(pvx, pvz);
    const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
    const toPx = (pPos.x - p.x) / (distToPlayer || 1);
    const toPz = (pPos.z - p.z) / (distToPlayer || 1);
    const alignDot = toPx * fx + toPz * fz;

    if (distToPlayer > 7.5 && pSpd > 1.2) {
      // Lead target slightly to cut off and intercept across avenues
      const leadT = Math.min(0.65, distToPlayer / 24);
      tx = pPos.x + pvx * leadT;
      tz = pPos.z + pvz * leadT;
    } else if (distToPlayer < 4.8 && Math.abs(car.speed) < 4.5 && alignDot < 0.35) {
      // Close side-by-side at low speed: swing wide ahead of player to roadblock/pin or set up next ram
      tx = pPos.x + (pSpd > 0.6 ? (pvx / pSpd) * 5.0 : -toPz * 5.0);
      tz = pPos.z + (pSpd > 0.6 ? (pvz / pSpd) * 5.0 : toPx * 5.0);
    } else {
      tx = pPos.x;
      tz = pPos.z;
    }

    const basePursue = Math.min(cfg.pursueSpeedMax, cfg.pursueSpeedBase + (wl - 1) * 2.2);
    // Keep strong ramming momentum when lined up; moderate slightly during tight turns
    wantSpd = alignDot > 0.45 ? basePursue : Math.max(cfg.patrolSpeed * 0.85, basePursue * 0.72);
  } else if (car.aiState === 'search') {
    const lkp = typeof wantedLastKnownPos === 'function' ? wantedLastKnownPos() : null;
    if (lkp) {
      const dl = Math.hypot(lkp.x - p.x, lkp.z - p.z);
      if (dl < 12) {
        // Sweep a patrol orbit around last-known area looking for the player
        car.searchAngle = (car.searchAngle || 0) + dt * 0.45;
        tx = lkp.x + Math.cos(car.searchAngle) * 22;
        tz = lkp.z + Math.sin(car.searchAngle) * 22;
      } else {
        tx = lkp.x; tz = lkp.z;
      }
    } else if (car.route && car.route.length) {
      const wp = car.route[car.wpIdx % car.route.length];
      tx = wp[0]; tz = wp[1];
    }
    wantSpd = cfg.searchSpeed;
  } else {
    // Peaceful street patrol along Master Planner avenue loop (Band 2-3 light patrols cruise calmer)
    if (car.route && car.route.length) {
      const wp = car.route[car.wpIdx % car.route.length];
      const dx = wp[0] - p.x, dz = wp[1] - p.z;
      if (dx * dx + dz * dz < 6.5 * 6.5) {
        car.wpIdx = (car.wpIdx + 1) % car.route.length;
      }
      const nextWp = car.route[car.wpIdx % car.route.length];
      tx = nextWp[0]; tz = nextWp[1];
    }
    wantSpd = car.lightPatrol ? Math.min(8.5, cfg.patrolSpeed) : cfg.patrolSpeed;
    // Treat player as ordinary civilian: politely yield/brake if player stands directly ahead
    if (pPos && distToPlayer < 8.5) {
      const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
      const dot = ((pPos.x - p.x) * fx + (pPos.z - p.z) * fz) / (distToPlayer || 1);
      if (dot > 0.72) wantSpd = 0;
    }
  }
  // Keep peaceful Band 2-3 light patrols out of quiet Band 1 (River Town Core z >= 540)
  if (car.lightPatrol && car.aiState === 'patrol' && tz > 528) {
    tz = 528;
  }

  // High-speed bumper impact & physical knockback regardless of AI state or god mode
  if (pPos && distToPlayer < 2.8 && Math.abs(car.speed) > 6.5 && car.ramCd <= 0) {
    car.ramCd = 0.65;
    const nx = (pPos.x - p.x) / (distToPlayer || 1), nz = (pPos.z - p.z) / (distToPlayer || 1);
    if (player.vel) {
      player.vel.x += nx * Math.abs(car.speed) * 0.78;
      player.vel.z += nz * Math.abs(car.speed) * 0.78;
      player.vel.y = Math.max(player.vel.y || 0, 4.5);
    }
    if (typeof shakeCamera === 'function') shakeCamera(0.28);
    if (typeof damagePlayer === 'function') damagePlayer(Math.min(22, Math.abs(car.speed) * 1.1), 'vehicle', p.x, p.z);
    car.speed *= 0.45;
  }

  // Compute desired heading + 5-ray obstacle-avoidance feelers around Master Planner buildings
  const rawHeading = Math.atan2(tx - p.x, tz - p.z);
  let targetHeading = rawHeading;
  const probeNear = 6.2;
  const probeFar = 11.5;
  const pad = 2.15;
  const fwdBlocked =
    vehicleProbeBlocked(p.x + Math.sin(rawHeading) * probeNear, p.z + Math.cos(rawHeading) * probeNear, pad, car) ||
    vehicleProbeBlocked(p.x + Math.sin(rawHeading) * probeFar, p.z + Math.cos(rawHeading) * probeFar, pad, car);

  if (fwdBlocked) {
    // Test symmetric steer offsets (±28°, ±58°, ±92°) and pick the cleanest open lane
    const offsets = [0.49, -0.49, 1.02, -1.02, 1.60, -1.60];
    let found = false;
    for (let k = 0; k < offsets.length; k++) {
      const cand = rawHeading + offsets[k];
      const bx1 = p.x + Math.sin(cand) * probeNear, bz1 = p.z + Math.cos(cand) * probeNear;
      const bx2 = p.x + Math.sin(cand) * (probeFar * 0.85), bz2 = p.z + Math.cos(cand) * (probeFar * 0.85);
      if (!vehicleProbeBlocked(bx1, bz1, pad, car) && !vehicleProbeBlocked(bx2, bz2, pad * 0.9, car)) {
        targetHeading = cand;
        found = true;
        break;
      }
    }
    if (!found) {
      // Tight corner — slow down and swing around
      targetHeading = car.yaw + 1.25;
      wantSpd *= 0.45;
    } else {
      wantSpd *= 0.78;
    }
  }

  // Corner-unstick recovery: if wedged against a building while trying to drive, briefly reverse and turn out
  const movedDist = car._lastPX !== undefined ? Math.hypot(p.x - car._lastPX, p.z - car._lastPZ) : 99;
  car._lastPX = p.x; car._lastPZ = p.z;
  if ((car.reverseT || 0) > 0) {
    car.reverseT = Math.max(0, car.reverseT - dt);
    car.yaw += (car.reverseDir || 1) * cfg.steerRate * 0.72 * dt;
    car.steerAngle = (car.reverseDir || 1) * -0.45;
    car.speed += (-5.5 - car.speed) * Math.min(1, dt * 6);
  } else {
    if (wantSpd > 1.5 && movedDist < 0.35 * dt) {
      car.stuckT = (car.stuckT || 0) + dt;
      if (car.stuckT > 1.1) {
        car.stuckT = 0;
        car.reverseT = 0.85;
        car.reverseDir = (Math.random() < 0.5 ? 1 : -1);
      }
    } else {
      car.stuckT = Math.max(0, (car.stuckT || 0) - dt * 1.5);
    }

    // Smooth Ackermann-like yaw turning & speed damping
    let dyaw = targetHeading - car.yaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    const maxTurn = cfg.steerRate * dt * (0.45 + 0.55 * Math.min(1, Math.abs(car.speed) / 6));
    const turnStep = Math.max(-maxTurn, Math.min(maxTurn, dyaw));
    car.yaw += turnStep;
    car.steerAngle = Math.max(-0.52, Math.min(0.52, dyaw * 0.85));

    // Cornering slow-down so cruisers take intersections smoothly
    const cornerSlow = Math.max(0.45, 1 - Math.min(0.55, Math.abs(dyaw) * 0.45));
    const accel = wantSpd > car.speed ? 11.5 : 18.0;
    car.speed += (wantSpd * cornerSlow - car.speed) * Math.min(1, dt * (accel * 0.25));
    if (Math.abs(car.speed) < 0.04 && wantSpd === 0) car.speed = 0;
  }

  const vx = Math.sin(car.yaw) * car.speed;
  const vz = Math.cos(car.yaw) * car.speed;
  b.velocity.set(vx, 0, vz);
  b.angularVelocity.set(0, 0, 0);

  // Settle cleanly onto road/terrain elevation
  const g = vehicleGroundHeight(p.x, p.z) + CAR_TK.clear;
  p.y += (g - p.y) * Math.min(1, dt * 14);
  if (Math.abs(p.y - g) < 0.015) p.y = g;

  // Solid Master Planner OBB building resolution — never clip inside buildings
  const wall = vehicleFindWallContact(p.x, p.y, p.z, 1.75);
  if (wall) {
    p.x += wall.nx * (wall.depth + 0.04);
    p.z += wall.nz * (wall.depth + 0.04);
    const vn = vx * wall.nx + vz * wall.nz;
    if (vn < 0) {
      const svx = vx - wall.nx * vn;
      const svz = vz - wall.nz * vn;
      b.velocity.set(svx, 0, svz);
      if (Math.hypot(svx, svz) > 0.5 && !(car.reverseT > 0)) car.yaw = Math.atan2(svx, svz);
      car.speed *= 0.65;
    }
  }

  // Update body quaternion from yaw + subtle suspension pitch/roll
  _vehEuler.set(0, car.yaw, 0, 'YXZ');
  _vehQuat.setFromEuler(_vehEuler);
  b.quaternion.set(_vehQuat.x, _vehQuat.y, _vehQuat.z, _vehQuat.w);

  // Animate rolling wheels, front steering pivots, and tactical roof siren lights
  if (car.wheels) {
    const rollDelta = (car.speed * dt) / 0.37;
    for (let i = 0; i < car.wheels.length; i++) car.wheels[i].rotation.x += rollDelta;
  }
  if (car.frontSteerPivots) {
    for (let i = 0; i < car.frontSteerPivots.length; i++) {
      car.frontSteerPivots[i].rotation.y = car.steerAngle;
    }
  }
  if (car.sirenMatL && car.sirenMatR) {
    const t = time || 0;
    if (car.aiState === 'pursue') {
      const flash = Math.sin(t * 15) > 0;
      car.sirenMatL.emissive.setHex(0xff2233);
      car.sirenMatR.emissive.setHex(0x2299ff);
      car.sirenMatL.emissiveIntensity = flash ? 2.6 : 0.12;
      car.sirenMatR.emissiveIntensity = flash ? 0.12 : 2.6;
    } else if (car.aiState === 'search') {
      const pulse = 0.25 + 1.55 * (0.5 + 0.5 * Math.sin(t * 7.5));
      car.sirenMatL.emissive.setHex(0xffaa22);
      car.sirenMatR.emissive.setHex(0x33aaff);
      car.sirenMatL.emissiveIntensity = pulse;
      car.sirenMatR.emissiveIntensity = 1.8 - pulse * 0.7;
    } else {
      car.sirenMatL.emissiveIntensity = 0.04;
      car.sirenMatR.emissiveIntensity = 0.04;
    }
  }
}

let _carCullT = 0;
let _carSimT = 0;
function carsUpdate(dt, time) {
  _carSimT += dt;
  const tNow = time !== undefined ? time : _carSimT;
  _carCullT += dt;
  const doCull = _carCullT >= 0.25 && typeof player !== 'undefined' && player && player.pos;
  if (doCull) _carCullT = 0;
  const cullR = (typeof gfxPreset === 'function') ? Math.max(185, gfxPreset().propCull * 1.65) : 185;
  const cullR2 = cullR * cullR;

  for (const car of cars) {
    if (car.dead) {
      if (car.driver === 'combine' && car.route) {
        car.respawnT = (car.respawnT || 0) - dt;
        if (car.respawnT <= 0) respawnEnforcerVehicle(car);
      }
      continue;
    }
    const b = car.body, p = b.position;
    if (doCull && car.group && !car.held && !car.flying) {
      const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
      const d2 = dx * dx + dz * dz;
      const vis = d2 <= cullR2;
      if (car.group.visible !== vis) car.group.visible = vis;
      if (vis) {
        const wantSh = d2 <= 58 * 58;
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
      car.flying = false; car.held = false; car.speed = 0;
    }
    const held = car.held || (typeof tk !== 'undefined' && tk.held && tk.held.rec === car);
    if (held) {
      car.speed = 0;
      carSyncVisual(car);
      continue;
    }
    if (!car.driver) {
      const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
      if (sp > 0.5) car.flying = true;
    }
    const g = vehicleGroundHeight(p.x, p.z) + CAR_TK.clear;
    if (car.flying) {
      const worldGrav = (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.gravity && Number.isFinite(PHYS_WORLD.gravity.y))
        ? Math.max(9.8, Math.abs(PHYS_WORLD.gravity.y))
        : (typeof GRAVITY === 'number' ? GRAVITY : 9.8);
      b.velocity.y = Math.max(-45, (b.velocity.y || 0) - worldGrav * dt);
      // Master Planner building wall impact while TK-thrown
      const wall = vehicleFindWallContact(p.x, p.y, p.z, 1.55);
      if (wall) {
        const vn = -(b.velocity.x * wall.nx + b.velocity.z * wall.nz);
        // Route real car momentum (mass * impactSpeed) into modular structural assemblies
        let punchedThrough = false;
        if (vn > 6.0 && tNow - (car._lastStructHitT || -10) > 0.12 &&
            typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
            typeof STRUCTURAL_ASSEMBLIES.raycastComponents === 'function' &&
            typeof STRUCTURAL_ASSEMBLIES.applyImpactToComponent === 'function') {
          car._lastStructHitT = tNow;
          const orig = new THREE.Vector3(p.x, p.y, p.z);
          const dir = new THREE.Vector3(-wall.nx, Math.max(-0.2, Math.min(0.35, (b.velocity.y || 0) / Math.max(1, vn))), -wall.nz).normalize();
          const hit = STRUCTURAL_ASSEMBLIES.raycastComponents(orig, dir, 3.6);
          if (hit && hit.rec && !(hit.assembly && hit.assembly.storyProtected) && !(hit.building && hit.building.storyProtected)) {
            const cMass = car.mass || CAR_TK.mass || 1300;
            const res = STRUCTURAL_ASSEMBLIES.applyImpactToComponent(
              hit.rec, vn, cMass, hit.point, dir, { isTkThrown: true }
            );
            if ((res && res.shattered) || hit.rec.state === 'broken') {
              punchedThrough = true;
            }
          }
        }
        if (punchedThrough && vn > 14.0) {
          // Burst through shattered Voronoi panel instead of bouncing off an invincible wall
          b.velocity.x *= 0.72;
          b.velocity.z *= 0.72;
          if (vn > 28.0) { explodeCar(car); continue; }
        } else {
          p.x += wall.nx * (wall.depth + 0.05);
          p.z += wall.nz * (wall.depth + 0.05);
          if (vn > 9.5) { explodeCar(car); continue; }
          b.velocity.x += wall.nx * vn * 1.35;
          b.velocity.z += wall.nz * vn * 1.35;
        }
      }
      if (p.y <= g && b.velocity.y < 0) {
        const hSpd = Math.hypot(b.velocity.x || 0, b.velocity.z || 0);
        const impact = Math.hypot(b.velocity.y, hSpd * 0.55);
        p.y = g;
        if (impact > CAR_TK.explodeVy) { explodeCar(car); continue; }
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        car.flying = false;
        car.speed = 0;
        if (car.driver) {
          // Re-align upright yaw cleanly after a gentle drop
          _carQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
          _vehEuler.setFromQuaternion(_carQ, 'YXZ');
          car.yaw = _vehEuler.y;
        }
      }
    } else if (car.driver === 'combine') {
      updateEnforcerVehicleAI(car, dt, tNow);
    } else {
      // parked — settle onto whatever terrain is under it (craters move
      // cars), kill any residual drift
      if (Math.abs(p.y - g) > 0.03) p.y += (g - p.y) * 0.08;
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
    }
    carSyncVisual(car);
  }
}

// world reset — drop every car record/body before the town rebuilds
function resetCars() {
  for (const car of cars) {
    if (!car.dead) { try { PHYS_WORLD.removeBody(car.body); } catch (_) {} }
    if (car.group && car.group.parent) car.group.parent.remove(car.group);
    if (car.sirenMatL && car.sirenMatL.dispose) car.sirenMatL.dispose();
    if (car.sirenMatR && car.sirenMatR.dispose) car.sirenMatR.dispose();
  }
  cars.length = 0;
  _carUpgrades.length = 0;
}

function resetEnforcerVehicles() {
  resetCars();
  initEnforcerVehicles();
}

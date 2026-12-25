// ============================================================
// props.js — dynamic telekinesis props. Each type is ONE
// InstancedMesh (cheap draw calls) backed by individual cannon
// bodies. Props spawn/despawn with terrain chunks, break on hard
// impacts, barrels explode, and everything collides for real.
// ============================================================
//
// FILE MAP:
//   prop types/geometries/materials · chunk spawn/despawn ·
//   createProp + instanced matrices · collisions/explosions ·
//   reset · raycast hit lookup · per-frame ground/water physics

// pool[type] = { mesh, slots:[propRecord|null], free:[indices] }
const propPools = {};
const propBodies = [];          // every live prop record
const chunkProps = new Map();   // chunkKey -> [records]
const spawnedPropChunks = new Set();

// cannon shape orientation: cannon cylinders are Z-axis aligned → tip to Y
const Z_TO_Y = new CANNON.Quaternion();
Z_TO_Y.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);

function propGeometry(type) {
  switch (type) {
    case 'crate':   return new THREE.BoxGeometry(1, 1, 1);
    case 'plank':   return new THREE.BoxGeometry(2.2, 0.12, 0.5);
    case 'stone':   return new THREE.DodecahedronGeometry(0.19, 0);
    case 'barrel':  return new THREE.CylinderGeometry(0.36, 0.36, 0.95, 10);
    case 'boulder': return new THREE.DodecahedronGeometry(1, 0);
    case 'block':   return new THREE.BoxGeometry(1.5, 1.5, 1.5);
    case 'pillar':  return new THREE.CylinderGeometry(0.5, 0.62, 2.7, 8);
    case 'slab':    return new THREE.BoxGeometry(3.2, 0.5, 2.2);
    case 'monolith':return new THREE.BoxGeometry(2.2, 3.4, 1.6);
    case 'leaf': {
      // shallow dome — centered vertically around origin so visual and flat box collider match
      const g = new THREE.SphereGeometry(0.5, 7, 4, 0, Math.PI * 2, 0, 0.55);
      g.scale(1, 0.45, 1);
      g.computeBoundingBox();
      const cy = (g.boundingBox.min.y + g.boundingBox.max.y) * 0.5;
      g.translate(0, -cy, 0);
      return g;
    }
    case 'branch': return new THREE.CylinderGeometry(0.05, 0.11, 1.8, 5);
    case 'ice': {
      // jagged shard — cone reads as a broken-off glacier splinter
      return new THREE.ConeGeometry(0.3, 0.8, 6);
    }
    case 'knife_wood': case 'knife_stone': case 'knife_iron': {
      // thrown blade — slim 4-sided sliver, tip toward +z, fat end is the grip
      const g = new THREE.CylinderGeometry(0.01, 0.038, 0.38, 4);
      g.rotateX(Math.PI / 2);
      return g;
    }
  }
}
function propMaterial(type) {
  const c = PROP_TYPES[type].color;
  const tex = { crate: 'wood', plank: 'wood', stone: 'rock', barrel: 'rust',
    boulder: 'rock', block: 'stone', pillar: 'stone', slab: 'stone',
    monolith: 'rock', leaf: 'foliage', branch: 'wood', ice: 'stone',
    knife_wood: 'wood', knife_stone: 'rock', knife_iron: 'metal' }[type] || 'stone';
  const metal = type === 'barrel' ? 0.36 : type === 'knife_iron' ? 0.62 : 0.02;
  const rough = type === 'knife_iron' ? 0.44 : type === 'barrel' ? 0.68 : type === 'stone' ? 0.90 : 0.89;
  const dims = PROP_TYPES[type] && PROP_TYPES[type].dims;
  const halfH = dims ? dims[1] * 0.5 : 0;
  const grounded = (type === 'crate' || type === 'barrel' || type === 'boulder' ||
    type === 'block' || type === 'pillar' || type === 'slab' || type === 'monolith');
  const opts = grounded && halfH > 0.1
    ? { baseMinY: -halfH, baseBlendH: Math.min(0.28, halfH * 0.55) }
    : undefined;
  return typeof surfMat === 'function'
    ? surfMat(c, tex, rough, metal, opts)
    : new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: metal });
}
function propShape(type, dims, sc, pool) {
  sc = sc || 1;
  // Use exact normalized visual bounds for PolyHaven GLB variants when loaded.
  const he = pool && pool.halfExtents;
  if (he) {
    const hx = Math.max(0.04, he[0] * sc);
    const hy = Math.max(0.04, he[1] * sc);
    const hz = Math.max(0.04, he[2] * sc);
    if (type === 'barrel') {
      const r = Math.max(hx, hz);
      return new CANNON.Cylinder(r, r, hy * 2, 10);
    }
    return new CANNON.Box(new CANNON.Vec3(hx, hy, hz));
  }
  switch (type) {
    case 'crate':   return new CANNON.Box(new CANNON.Vec3(0.5 * sc, 0.5 * sc, 0.5 * sc));
    case 'plank':   return new CANNON.Box(new CANNON.Vec3(1.1 * sc, 0.06 * sc, 0.25 * sc));
    case 'stone':   return new CANNON.Box(new CANNON.Vec3(0.17 * sc, 0.15 * sc, 0.17 * sc));
    case 'barrel':  return new CANNON.Cylinder(0.36 * sc, 0.36 * sc, 0.95 * sc, 10);
    case 'boulder': return new CANNON.Box(new CANNON.Vec3(0.78 * sc, 0.70 * sc, 0.75 * sc));
    case 'block':   return new CANNON.Box(new CANNON.Vec3(0.75 * sc, 0.75 * sc, 0.75 * sc));
    case 'pillar':  return new CANNON.Cylinder(0.50 * sc, 0.62 * sc, 2.7 * sc, 8);
    case 'slab':    return new CANNON.Box(new CANNON.Vec3(1.6 * sc, 0.25 * sc, 1.1 * sc));
    case 'monolith':return new CANNON.Box(new CANNON.Vec3(1.1 * sc, 1.7 * sc, 0.8 * sc));
    case 'leaf':    return new CANNON.Box(new CANNON.Vec3(0.24 * sc, 0.04 * sc, 0.24 * sc));
    case 'branch':  return new CANNON.Cylinder(0.05 * sc, 0.11 * sc, 1.8 * sc, 5);
    case 'ice':     return new CANNON.Cylinder(0.07 * sc, 0.30 * sc, 0.8 * sc, 6);
    case 'knife_wood': case 'knife_stone': case 'knife_iron':
      return new CANNON.Box(new CANNON.Vec3(0.02, 0.008, 0.19));
  }
}

// settlement clearing restricts ground cover to stones/boulders/leaves
const SETTLE_CLEARING = CLEARINGS.find(c => c.name === 'settlement');
function inSettlement(x, z) {
  if (!SETTLE_CLEARING) return false;
  if (SETTLE_CLEARING.x0 !== undefined) // rect pad — inside the flat square
    return x >= SETTLE_CLEARING.x0 && x <= SETTLE_CLEARING.x1 &&
           z >= SETTLE_CLEARING.z0 && z <= SETTLE_CLEARING.z1;
  const ex = SETTLE_CLEARING.rx || SETTLE_CLEARING.r, ez = SETTLE_CLEARING.rz || SETTLE_CLEARING.r;
  const dx = (x - SETTLE_CLEARING.x) / ex, dz = (z - SETTLE_CLEARING.z) / ez;
  return dx * dx + dz * dz < 1;
}

function pickPropType(rng, x, z) {
  // settlement = city district — no random ground props, streets stay clear
  if (x !== undefined && inSettlement(x, z)) return null;
  const pick = PROP_SPAWN_TABLE;
  let total = 0; for (const p of pick) total += p[1];
  let r = rng() * total;
  for (const p of pick) { r -= p[1]; if (r <= 0) return p[0]; }
  return pick[0][0];
}

// live counts per type — stone+leaf share one spawn budget so the
// ground doesn't get crowded with small items
const propTypeCounts = {};
function smallGroundCount() {
  return (propTypeCounts.stone || 0) + (propTypeCounts.leaf || 0);
}

function initProps() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  for (const type of Object.keys(PROP_TYPES)) {
    const cap = PROP_POOL[type];
    const mesh = new THREE.InstancedMesh(propGeometry(type), propMaterial(type), cap);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false; // instances span the world
    mesh.count = 0; // draw only used slots — unused tail skipped
    // park all instances underground
    const m = new THREE.Matrix4().makeTranslation(0, -9999, 0);
    for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, m);
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
    const pool = { mesh, meshes: [mesh], slots: new Array(cap).fill(null), free: [] };
    propPools[type] = pool;
    propMeshPool.set(mesh, pool);
    for (let i = cap - 1; i >= 0; i--) pool.free.push(i);
  }
  preloadPropGLBs();
  initClusterProps();
}

// ============================================================
// GLB prop variants — realistic PolyHaven scans (assets/models/ph/).
// Each variant normalizes to one entry per GLB submesh; a variant pool
// is a set of InstancedMeshes sharing slot indices, so a prop record's
// matrix writes to every submesh at once. Pools materialize lazily as
// each model finishes parsing — until then the primitive pool serves
// that type, so early spawns simply look primitive and later ones GLB.
// ============================================================
const propMeshPool = new Map();      // InstancedMesh -> pool {slots,free,meshes}
const _propGLB = {};                 // url -> parsed gltf
const _propGLBPending = {};          // url -> Promise
const _propGLBParts = {};            // 'type/vi' -> [{geometry,material}]
const propGLBPools = {};             // 'type/vi' -> pool

const _propGltfLoader = (typeof THREE !== 'undefined' && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;
function propGLBUrl(id) { return `assets/models/ph/${id}/${id}_1k.gltf?v=3`; }

function propGLBLoad(id) {
  const url = propGLBUrl(id);
  if (_propGLB[url]) return Promise.resolve(_propGLB[url]);
  if (_propGLBPending[url]) return _propGLBPending[url];
  if (!_propGltfLoader) return Promise.reject(new Error('GLTFLoader unavailable'));
  const p = new Promise((res, rej) => {
    _propGltfLoader.load(url, g => {
      _propGLB[url] = g;
      delete _propGLBPending[url];
      if (typeof queueObjectTextures === 'function') queueObjectTextures(g.scene);
      res(g);
    }, undefined,
      ev => rej(ev instanceof Error ? ev : new Error('prop GLB failed: ' + url)));
  });
  _propGLBPending[url] = p;
  p.catch(err => { _propGLBPending[url] = null; console.warn('[props]', err.message); });
  return p;
}

function preloadPropGLBs() {
  if (typeof PROP_GLB === 'undefined' || !THREE.GLTFLoader) return;
  for (const type in PROP_GLB) for (const id of PROP_GLB[type]) propGLBLoad(id);
}

// Bake each submesh into prop-root space, then uniformly scale + center
// the whole model so its largest dimension matches the prop's nominal
// dims and its bbox center sits at the origin (same convention as the
// primitive geometries — the cannon body position is the visual center).
const _gbMin = new THREE.Vector3(Infinity, Infinity, Infinity);
const _gbMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
function propGLBNormalize(type, vi) {
  const key = type + '/' + vi;
  if (_propGLBParts[key]) return _propGLBParts[key];
  const id = PROP_GLB[type][vi];
  const g = _propGLB[propGLBUrl(id)];
  if (!g) return null;
  const def = PROP_TYPES[type];
  const items = [];
  g.scene.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(g.scene.matrixWorld).invert();
  g.scene.traverse(o => {
    if (!o.isMesh) return;
    const rel = new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld);
    const geo = o.geometry.clone().applyMatrix4(rel);
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    items.push({ geometry: geo, material: mat });
  });
  if (!items.length) return null;
  _gbMin.set(Infinity, Infinity, Infinity);
  _gbMax.set(-Infinity, -Infinity, -Infinity);
  for (const it of items) {
    it.geometry.computeBoundingBox();
    const b = it.geometry.boundingBox;
    _gbMin.min(b.min); _gbMax.max(b.max);
  }
  const size = new THREE.Vector3().subVectors(_gbMax, _gbMin);
  const c = new THREE.Vector3().addVectors(_gbMin, _gbMax).multiplyScalar(0.5);
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const target = Math.max(def.dims[0], def.dims[1], def.dims[2]);
  const s = target / maxDim;
  for (const it of items) {
    it.geometry.translate(-c.x, -c.y, -c.z);
    it.geometry.scale(s, s, s);
  }
  items.halfExtents = [size.x * s * 0.5, size.y * s * 0.5, size.z * s * 0.5];
  if (typeof materialPipelineSetBaseGrounding === 'function') {
    const halfH = items.halfExtents[1];
    const blendH = Math.min(0.28, halfH * 0.55);
    for (const it of items) {
      materialPipelineSetBaseGrounding(it.material, -halfH, blendH);
    }
  }
  _propGLBParts[key] = items;
  return items;
}

// Lazily build the InstancedMesh set for a variant. Per-variant cap is
// the type's pool budget divided across variants so total live props of
// a type can't exceed PROP_POOL[type].
function ensureGLBPool(type, vi) {
  const key = type + '/' + vi;
  if (propGLBPools[key]) return propGLBPools[key];
  const parts = propGLBNormalize(type, vi);
  if (!parts) return null;
  const cap = Math.max(8, Math.ceil(PROP_POOL[type] / PROP_GLB[type].length));
  const slots = new Array(cap).fill(null);
  const free = [];
  const meshes = [];
  const pool = { meshes, mesh: null, slots, free, isGLB: true, halfExtents: parts.halfExtents || null };
  for (const part of parts) {
    const g = part.geometry;
    const triPer = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
    const mesh = new THREE.InstancedMesh(g, part.material, cap);
    // Tiny/high-poly scan props (e.g. perforated crates) skip directional shadow pass
    mesh.castShadow = type !== 'stone' && type !== 'leaf' && triPer <= 2000;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    const hidden = new THREE.Matrix4().makeTranslation(0, -9999, 0);
    for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, hidden);
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
    meshes.push(mesh);
    propMeshPool.set(mesh, pool);
  }
  pool.mesh = meshes[0];
  for (let i = cap - 1; i >= 0; i--) free.push(i);
  propGLBPools[key] = pool;
  return pool;
}

// Pick a spawn pool: random GLB variant with a free slot, else the
// primitive pool (covers unloaded models, full variants, and all
// non-GLB types).
function pickPropPool(type, rng) {
  const variants = PROP_GLB[type];
  if (variants && variants.length) {
    const n = variants.length;
    const start = Math.floor(rng() * n);
    for (let k = 0; k < n; k++) {
      const pool = ensureGLBPool(type, (start + k) % n);
      if (pool && pool.free.length) return pool;
    }
  }
  return propPools[type];
}

// Permanent prop clusters at POIs — not tied to chunks, never despawn
function initClusterProps() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  const rng = makeRng(987654321);
  for (const c of PROP_CLUSTERS) {
    for (let i = 0; i < c.n; i++) {
      const a = rng() * Math.PI * 2;
      const r = 2 + rng() * c.spread;
      const x = c.x + Math.cos(a) * r;
      const z = c.z + Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WATER_Y + 0.4 || insideAnyBuilding(x, z, 2)) continue;
      const type = c.only ? c.only[Math.floor(rng() * c.only.length)] : pickPropType(rng);
      const rec = createProp(type, x, z, h, rng);
      if (rec) {
        rec.body.position.y = h + rec.support;
        rec.body.sleep();
        writeInstanceMatrix(rec);
      }
    }
  }
}

function spawnChunkProps(cx, cz) {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  const key = chunkKey(cx, cz);
  if (spawnedPropChunks.has(key)) return;
  spawnedPropChunks.add(key);
  const rng = makeRng(chunkSeed(cx, cz, 77));
  const x0 = cx * CHUNK, z0 = cz * CHUNK;
  const count = PROPS_PER_CHUNK_MIN + Math.floor(rng() * PROPS_PER_CHUNK_VAR);
  const list = [];
  for (let i = 0; i < count; i++) {
    const x = x0 + 8 + rng() * (CHUNK - 16);
    const z = z0 + 8 + rng() * (CHUNK - 16);
    const type = pickPropType(rng, x, z);
    if (!type) continue;
    const h = heightAt(x, z);
    if (h < WATER_Y + 0.4) continue;
    if (insideAnyBuilding(x, z, 2)) continue;
    const rec = createProp(type, x, z, h, rng);
    if (rec) {
      rec.body.position.y = h + rec.support;
      rec.body.sleep();
      writeInstanceMatrix(rec);
      list.push(rec);
    }
  }
  chunkProps.set(key, list);
}

function despawnChunkProps(cx, cz) {
  const key = chunkKey(cx, cz);
  const list = chunkProps.get(key);
  if (!list) return;
  for (const rec of list) removeProp(rec);
  chunkProps.delete(key);
  spawnedPropChunks.delete(key);
}

const _propNeed = new Set();
let _lastPropCX = 1e9, _lastPropCZ = 1e9;
function updateProps(playerPos) {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  const pc = playerChunk(playerPos.x, playerPos.z);
  if (pc.cx === _lastPropCX && pc.cz === _lastPropCZ && spawnedPropChunks.size > 0) return;
  _lastPropCX = pc.cx; _lastPropCZ = pc.cz;
  const need = _propNeed;
  need.clear();
  for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++)
    for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
      const cx = pc.cx + dx, cz = pc.cz + dz;
      if (cx < -CHUNK_COUNT / 2 || cx >= CHUNK_COUNT / 2 || cz < -CHUNK_COUNT / 2 || cz >= CHUNK_COUNT / 2) continue;
      const key = chunkKey(cx, cz);
      need.add(key);
      spawnChunkProps(cx, cz);
    }
  for (const key of spawnedPropChunks) {
    if (!need.has(key)) {
      const [cx, cz] = key.split(',').map(Number);
      despawnChunkProps(cx, cz);
    }
  }
}

function insideAnyBuilding(x, z, pad) {
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.isInsideBuildingOBB(x, z, pad || 0)) {
    return true;
  }
  // pending (not-yet-generated) buildings still gate spawns by footprint
  if (typeof pendingFootprints !== 'undefined') {
    for (const f of pendingFootprints) {
      if (x > f.minX - pad && x < f.maxX + pad && z > f.minZ - pad && z < f.maxZ + pad) return true;
    }
  }
  if (typeof forEachCollisionBox === 'function') {
    let hit = false;
    forEachCollisionBox(x - pad, x + pad, z - pad, z + pad, (b) => {
      if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) {
        hit = true;
        return false;
      }
      return true;
    });
    return hit;
  }
  const boxes = typeof collisionAABBS === 'function' ? collisionAABBS() : STATIC_AABBS;
  return boxes.some(b => x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad);
}

function createProp(type, x, z, groundH, rng, opts) {
  const debris = !!(opts && opts.debris);
  const pool = debris ? propPools[type] : pickPropPool(type, rng);
  if (!pool || !pool.free.length) return null;
  // leaves draw from the same budget as small stones — combined cap.
  // debris (tree parts) bypasses it so felling can't starve ground cover.
  if (!debris && (type === 'stone' || type === 'leaf') && smallGroundCount() >= PROP_POOL.stone) return null;
  const def = PROP_TYPES[type];
  const slot = pool.free.pop();
  for (const m of pool.meshes) if (slot + 1 > m.count) m.count = slot + 1;
  const bscale = type === 'boulder' ? 0.7 + rng() * 0.7 : (opts && opts.scale) || 1;
  // mass scales with volume (size³) — small boulders are light,
  // big ones need real TK mastery to move. debris parts can override.
  const mass = (opts && opts.mass) || def.mass * bscale * bscale * bscale;

  const shape = propShape(type, def.dims, bscale, pool);
  // cannon cylinders are Z-axis aligned → add with a -90°X orientation so
  // barrels/pillars/branches/ice stand upright (visual meshes are already Y-up)
  const needsOrient = (type === 'barrel' || type === 'pillar' || type === 'branch' || type === 'ice');
  const support = (pool.halfExtents ? pool.halfExtents[1] * bscale : def.support * bscale);
  const body = new CANNON.Body({
    mass,
    position: new CANNON.Vec3(x, groundH + support + 0.02, z),
  });
  if (needsOrient) body.addShape(shape, new CANNON.Vec3(0, 0, 0), Z_TO_Y);
  else body.addShape(shape);
  body.updateMassProperties(); // ensure inertia is computed for the added shape
  // random yaw (natural flat rest pose at spawn)
  const yaw = rng() * Math.PI * 2;
  const tipX = type === 'leaf' ? (rng() - 0.5) * 0.12 : 0;
  const tipZ = type === 'leaf' ? (rng() - 0.5) * 0.12 : 0;
  body.quaternion.setFromEuler(tipX, yaw, tipZ);
  body.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
  PHYS_WORLD.addBody(body);

  const rec = {
    type, body, pool, slot,
    support,
    explosive: !!def.explosive,
    debris,
    spawnT: debris ? performance.now() : 0,
    scale: bscale,
    mass,
    radius: 0, // set below
    dead: false,
  };
  rec.radius = type === 'boulder' ? 0.85 * bscale
    : Math.max(def.dims[0], def.dims[2]) * 0.62 * bscale;
  body.__prop = rec;
  pool.slots[slot] = rec;
  propBodies.push(rec);

  body.addEventListener('collide', (e) => onPropCollide(rec, e));
  if (!debris) propTypeCounts[type] = (propTypeCounts[type] || 0) + 1;

  // place instance immediately
  writeInstanceMatrix(rec);
  return rec;
}

const _pm4 = new THREE.Matrix4(), _pHideM = new THREE.Matrix4().makeTranslation(0, -9999, 0);
function writeInstanceMatrix(rec) {
  if (!rec || !rec.body || !rec.pool || !rec.pool.meshes) return;
  const p = rec.body.position, q = rec.body.quaternion;
  const s = rec.scale || 1;

  // Transform Validation Pass: NaN / Infinity / Non-Positive Scale Check
  const validP = typeof p.x === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
  const validQ = typeof q.x === 'number' && Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w) &&
                 !(q.x === 0 && q.y === 0 && q.z === 0 && q.w === 0);
  const validS = typeof s === 'number' && Number.isFinite(s) && s > 0;

  if (!validP || !validQ || !validS) {
    if (rec._lastValidPos && rec._lastValidQuat && rec._lastValidScale) {
      _pv.copy(rec._lastValidPos);
      _pq.copy(rec._lastValidQuat);
      _ps.set(rec._lastValidScale, rec._lastValidScale, rec._lastValidScale);
    } else {
      return; // Discard invalid un-initialized transform to prevent mesh blowout
    }
  } else {
    _pv.set(p.x, p.y, p.z);
    _pq.set(q.x, q.y, q.z, q.w);
    _ps.set(s, s, s);
    if (!rec._lastValidPos) rec._lastValidPos = _pv.clone(); else rec._lastValidPos.copy(_pv);
    if (!rec._lastValidQuat) rec._lastValidQuat = _pq.clone(); else rec._lastValidQuat.copy(_pq);
    rec._lastValidScale = s;
  }

  _pm4.compose(_pv, _pq, _ps);
  for (const mesh of rec.pool.meshes) {
    mesh.setMatrixAt(rec.slot, _pm4);
    markInstanceRange(mesh, rec.slot);
  }
}
const _pv = new THREE.Vector3(), _pq = new THREE.Quaternion(), _ps = new THREE.Vector3(1, 1, 1);

function onPropCollide(rec, e) {
  if (rec.dead) return;
  const contact = e.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const rawImpact = contact.getImpactVelocityAlongNormal();
  if (typeof rawImpact !== 'number' || !Number.isFinite(rawImpact)) return;
  const impact = Math.abs(rawImpact);
  const p = rec.body.position;
  if (typeof p.x !== 'number' || !Number.isFinite(p.x + p.y + p.z)) return;
  const minNoiseSpd = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH.noiseMinSpeed : 2.8;
  const other = contact.bi === rec.body ? contact.bj : contact.bi;
  if (impact >= 2.0 && rec.body && (!other || !other.__enemy)) {
    rec.body.__homingHitGeom = true;
  }
  if (impact >= minNoiseSpd && rec.body.__tkThrowT &&
      (performance.now() / 1000 - rec.body.__tkThrowT) < 8.0 &&
      typeof stealthEmitNoise === 'function') {
    stealthEmitNoise(p.x, p.y, p.z, impact, rec.mass, { body: rec.body });
  }
  if (impact >= 3.8 && typeof audioImpact === 'function') {
    const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 8;
    audioImpact(impact, rec.mass, pd);
  }
  if (impact < 6) return;
  rec.lastImpact = impact;
  fxImpact(p.x, p.y, p.z, impact);
  const hitBlock = typeof buildingBlockFromContact === 'function'
    ? buildingBlockFromContact(other, e) : (other && other.__buildingBlock);
  if (hitBlock && typeof hitBuildingBlock === 'function') {
    hitBuildingBlock(hitBlock, impact, p);
  }
  if (typeof notifyHeavyImpactAt === 'function') {
    notifyHeavyImpactAt(p, (rec.mass || 1) * impact, rec.mass || 1, impact, { body: rec.body });
  }
  if (impact > 13 && rec.explosive) explodeProp(rec);
}

function explodeProp(rec) {
  if (rec.dead) return;
  const p = rec.body.position;
  if (!p || typeof p.x !== 'number' || !Number.isFinite(p.x + p.y + p.z)) return;
  const R = 6;
  // radial impulse on everything dynamic nearby (props + drones via callback)
  for (const other of propBodies) {
    if (other === rec || other.dead) continue;
    const dx = other.body.position.x - p.x, dy = other.body.position.y - p.y, dz = other.body.position.z - p.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < R && d > 0.01) {
      const f = (1 - d / R) * 26;
      other.body.wakeUp();
      other.body.velocity.x += (dx / d) * f;
      other.body.velocity.y += (dy / d) * f + 4;
      other.body.velocity.z += (dz / d) * f;
    }
  }
  if (typeof onExplosion === 'function') onExplosion(p.x, p.y, p.z, R);
  if (typeof notifyHeavyImpactAt === 'function') {
    notifyHeavyImpactAt(p, 16000, rec.mass || 40, 18, { explosive: true, radius: R });
  }
  if (typeof enemyBlastFear === 'function') enemyBlastFear(p.x, p.y, p.z, R);
  fxExplosion(p.x, p.y, p.z);
  audioExplode();
  awardTkXp(30);
  const pd = distToPlayer(p.x, p.y, p.z);
  shakeCamera(Math.min(0.5, 30 / Math.max(4, pd)));
  if (pd < R && typeof player !== 'undefined' && player && !player.dead && player.vel) {
    const f = 1 - pd / R;
    const dx = player.pos.x - p.x, dz = player.pos.z - p.z;
    const dXZ = Math.hypot(dx, dz) || 1;
    player.vel.x += (dx / dXZ) * 11 * f;
    player.vel.y = Math.max(player.vel.y || 0, 4.2 * f);
    player.vel.z += (dz / dXZ) * 11 * f;
  }
  damagePlayer(18 * Math.max(0, 1 - pd / R), 'explosion', p.x, p.z);
  removeProp(rec);
}

function removeProp(rec) {
  if (rec.dead) return;
  rec.dead = true;
  PHYS_WORLD.removeBody(rec.body);
  for (const mesh of rec.pool.meshes) {
    mesh.setMatrixAt(rec.slot, _pHideM);
    markInstanceRange(mesh, rec.slot);
  }
  rec.pool.slots[rec.slot] = null;
  rec.pool.free.push(rec.slot);
  if (!rec.debris) propTypeCounts[rec.type] = (propTypeCounts[rec.type] || 1) - 1;
  const i = propBodies.indexOf(rec);
  if (i >= 0) propBodies.splice(i, 1);
  // chunkProps cleanup is lazy (records filtered by dead flag on despawn)
}

// remove every live prop, then respawn the permanent POI clusters.
// Chunk props respawn automatically via updateProps() streaming.
function resetProps() {
  for (const rec of [...propBodies]) removeProp(rec);
  chunkProps.clear();
  spawnedPropChunks.clear();
  initClusterProps();
}

// called by tk.js raycast → resolve instanceId to prop record
function propFromHit(mesh, instanceId) {
  const pool = propMeshPool.get(mesh);
  return pool ? (pool.slots[instanceId] || null) : null;
}
function propHitMeshes() {
  return [...propMeshPool.keys()];
}

// ---------- per-frame ground + water ----------
function updatePropPhysics(dt) {
  const now = performance.now();
  const expired = [];
  for (const rec of propBodies) {
    const b = rec.body;
    // small debris self-cleans — held pieces slide their timer instead so
    // nothing vanishes out of the player's hand
    if (rec.debris) {
      if (b.type === CANNON.Body.KINEMATIC) rec.spawnT = now;
      else if (now - rec.spawnT > DEBRIS_TTL * 1000) { expired.push(rec); continue; }
    }
    if (b.type === CANNON.Body.STATIC) continue;
    if (b.sleepState === 2) continue; // asleep bodies are already at rest
    const p = b.position;
    const groundH = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : heightAt(p.x, p.z);

    const dyn = b.type === CANNON.Body.DYNAMIC;
    if (dyn && p.y > 2.0 && typeof checkPropHitLampBulbs === 'function') {
      const v2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
      if (v2 > 9) checkPropHitLampBulbs(p.x, p.y, p.z, rec.radius || 0.35, Math.sqrt(v2));
    }
    // water buoyancy — floating barrels are great TK targets
    if (dyn && groundH < WATER_Y - 0.3 && p.y - rec.support < WATER_Y + 0.4) {
      const sub = Math.min(1, (WATER_Y - (p.y - rec.support)) / 1.2 + 0.4);
      b.velocity.y += 14 * sub * dt;
      b.velocity.x *= (1 - 1.6 * dt); b.velocity.z *= (1 - 1.6 * dt);
      b.angularVelocity.x *= (1 - 2 * dt); b.angularVelocity.y *= (1 - 2 * dt); b.angularVelocity.z *= (1 - 2 * dt);
    }

    // analytic terrain grounding (cannon has no heightfield).
    // Kinematic (TK-held) bodies get position clamped only — no bounce or tipping.
    if (dyn && typeof settleDynamicBodyOnGround === 'function') {
      let farSleep = false;
      if (typeof player !== 'undefined' && player && player.pos) {
        const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
        farSleep = (dx * dx + dz * dz > 110 * 110);
      }
      const gRes = settleDynamicBodyOnGround(b, groundH, dt, { farSleep });
      const minNoiseSpd = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH.noiseMinSpeed : 2.8;
      if (gRes && gRes.impact >= minNoiseSpd && b.__tkThrowT &&
          (now / 1000 - b.__tkThrowT) < 8.0 &&
          typeof stealthEmitNoise === 'function') {
        stealthEmitNoise(p.x, groundH + 0.08, p.z, gRes.impact, rec.mass, { body: b });
      }
      if (gRes.impact > 14 && (now - (rec.spawnT || 0) > 2000) && typeof damageTerrain === 'function') {
        damageTerrain(p.x, p.z, 1.4 + rec.mass * 0.015, 0.12 + rec.mass * 0.004);
      }
    } else {
      const floor = groundH + rec.support;
      if (p.y < floor + 0.02) p.y = floor;
    }
    writeInstanceMatrix(rec); // keep visuals glued to bodies
  }
  for (const rec of expired) removeProp(rec);
}

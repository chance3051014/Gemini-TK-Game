// ============================================================
// environment.js — world-interaction core: shared state, init orchestration,
// collision spatial index, resources, per-frame update, world reset
// ============================================================

const envResources = { wood: 0, stone: 0, fiber: 0, tech: 0 };

const _ev = new THREE.Vector3();
const _ev2 = new THREE.Vector3();
const _swPos = new THREE.Vector3();
const _swDir = new THREE.Vector3();
const _eq = new THREE.Quaternion();
const _ee = new THREE.Euler();
const _es = new THREE.Vector3(1, 1, 1);
const _em = new THREE.Matrix4();
const _ec = new THREE.Color();
const _evL = new THREE.Vector3();   // tree-part local offsets
const _eqL = new THREE.Quaternion();
const _eqW = new THREE.Quaternion();
const _dv = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
const envRay = new THREE.Raycaster();
envRay.far = 6;

// ============================================================
// init
// ============================================================
function initEnvironment() {
  if (!(typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE)) {
    initNaturePools();
    initNatureClusters();
    initEnvironmentSites();
  }
  initShockwaves();
  initTractors();
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyE' || e.repeat) return;
    if (typeof playerControlActive === 'function' && !playerControlActive()) return; // intro cutscene
    tryUseSite();
  });
}

// Collision spatial index — building blocks are the only large set, so only
// they go into the grid. Static boxes + closed gates are few enough to scan.
const COLLISION_CELL = 16;
const buildingCollisionGrid = new Map();   // cellKey -> [aabb]
let collisionQueryStamp = 0;
function collisionCellKey(cx, cz) { return (cx + 1024) * 4096 + (cz + 1024); }
function collisionCellRange(b) {
  return [
    Math.floor(b.minX / COLLISION_CELL), Math.floor(b.maxX / COLLISION_CELL),
    Math.floor(b.minZ / COLLISION_CELL), Math.floor(b.maxZ / COLLISION_CELL),
  ];
}
function addBuildingCollisionBox(b) {
  // a NaN AABB poisons every consumer that writes positions (player
  // push-out, enemy wall hits, kinematic pair push) — refuse it here
  if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return;
  const [x0, x1, z0, z1] = collisionCellRange(b);
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
    const k = collisionCellKey(cx, cz);
    let cell = buildingCollisionGrid.get(k);
    if (!cell) { cell = []; buildingCollisionGrid.set(k, cell); }
    if (!cell.includes(b)) cell.push(b);
  }
}
function removeBuildingCollisionBox(b) {
  const [x0, x1, z0, z1] = collisionCellRange(b);
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
    const k = collisionCellKey(cx, cz);
    const cell = buildingCollisionGrid.get(k);
    if (!cell) continue;
    const i = cell.indexOf(b);
    if (i >= 0) cell.splice(i, 1);
    if (!cell.length) buildingCollisionGrid.delete(k);
  }
}
function forEachBuildingCollisionBox(minX, maxX, minZ, maxZ, fn) {
  collisionQueryStamp++;
  if (collisionQueryStamp > 1e9) collisionQueryStamp = 1;
  const x0 = Math.floor(minX / COLLISION_CELL), x1 = Math.floor(maxX / COLLISION_CELL);
  const z0 = Math.floor(minZ / COLLISION_CELL), z1 = Math.floor(maxZ / COLLISION_CELL);
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
    const cell = buildingCollisionGrid.get(collisionCellKey(cx, cz));
    if (!cell) continue;
    for (const b of cell) {
      if (b.__cgStamp === collisionQueryStamp) continue;
      b.__cgStamp = collisionQueryStamp;
      if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
      if (fn(b) === false) return false;
    }
  }
  return true;
}
// Static AABBs get the same grid treatment — the array grows to
// hundreds of entries (houses, lamps, doors, site dressing) and every
// query used to scan all of them with zero spatial rejection. The grid
// rebuilds lazily: pushes change length, the two splice sites
// (icegiant spikes, settlement reset) set the dirty flag.
const staticCollisionGrid = new Map();   // cellKey -> [aabb]
let _staticGridLen = -1, _staticGridDirty = true;
function noteStaticCollisionDirty() { _staticGridDirty = true; }
function rebuildStaticCollisionGrid() {
  staticCollisionGrid.clear();
  for (const b of STATIC_AABBS) {
    if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) continue;
    const [x0, x1, z0, z1] = collisionCellRange(b);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const k = collisionCellKey(cx, cz);
      let cell = staticCollisionGrid.get(k);
      if (!cell) { cell = []; staticCollisionGrid.set(k, cell); }
      cell.push(b);
    }
  }
  _staticGridLen = STATIC_AABBS.length;
  _staticGridDirty = false;
}
function forEachCollisionBox(minX, maxX, minZ, maxZ, fn) {
  if (_staticGridDirty || _staticGridLen !== STATIC_AABBS.length) rebuildStaticCollisionGrid();
  collisionQueryStamp++;
  if (collisionQueryStamp > 1e9) collisionQueryStamp = 1;
  const sx0 = Math.floor(minX / COLLISION_CELL), sx1 = Math.floor(maxX / COLLISION_CELL);
  const sz0 = Math.floor(minZ / COLLISION_CELL), sz1 = Math.floor(maxZ / COLLISION_CELL);
  for (let cx = sx0; cx <= sx1; cx++) for (let cz = sz0; cz <= sz1; cz++) {
    const cell = staticCollisionGrid.get(collisionCellKey(cx, cz));
    if (!cell) continue;
    for (const b of cell) {
      if (b.__cgStamp === collisionQueryStamp) continue;
      b.__cgStamp = collisionQueryStamp;
      if (b.off) continue;
      if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
      if (fn(b) === false) return false;
    }
  }
  for (const r of siteRecords) {
    if (r.siteKind === 'gate' && r.t < 0.75 && fn(r.box) === false) return false;
  }
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.spatial &&
      typeof MASTER_PLANNER.spatial.queryAABB === 'function') {
    let mpCont = true;
    MASTER_PLANNER.spatial.queryAABB(minX, maxX, minZ, maxZ, 'building', (v) => {
      const o = v.obb;
      if (!o) return true;
      let box = v.__cbox;
      if (!box) {
        box = { minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ, y0: o.y0, y1: o.y1, mpId: v.id };
        v.__cbox = box;
      }
      if (fn(box) === false) { mpCont = false; return false; }
      return true;
    });
    if (!mpCont) return false;
  }
  return forEachBuildingCollisionBox(minX, maxX, minZ, maxZ, fn);
}
// Rare spawn-time helper — keeps the old "give me everything" array.
function collisionAABBS() {
  return STATIC_AABBS.concat(environmentAABBS(), buildingBlockAABBS);
}

// ============================================================
// resources + HUD hook
// ============================================================
function addResource(type, n) {
  if (!ENV_RESOURCES.includes(type) || n <= 0) return;
  envResources[type] = (envResources[type] || 0) + n;
  if (typeof uiSetResources === 'function') uiSetResources(envResources);
}

function updateEnvironment(dt, time) {
  updateBuildings(dt);
  updateShockwaves(dt);
  updateTractors(dt);
  rebuildNatureGrid(dt);
  kinematicCollide();
  dynamicVsParkedNature();
  updateEnvironmentSites(dt);
  if (typeof updateNatureWind === 'function') updateNatureWind(time);
}

// ============================================================
// world reset — tear down destructible state and rebuild it
// pristine. Called by resetWorld() in main.js; character state
// (position, vitals, TK mastery, resources) is untouched.
// ============================================================
function resetBuildings() {
  for (const rec of buildingRecords) {
    for (const block of rec.blocks) {
      try { PHYS_WORLD.removeBody(block.body); } catch (_) {}
      if (block.state !== 'dead') freeBuildingSlot(block);
    }
    for (const cb of rec.compoundBodies || []) {
      try { PHYS_WORLD.removeBody(cb); } catch (_) {}
    }
    rec.compoundBodies = [];
  }
  buildingRecords.length = 0;
  buildingBlockAABBS.length = 0;
  buildingCollisionGrid.clear();
  pendingBuildingHits.length = 0;
  if (typeof pendingBodyRemovals !== 'undefined') pendingBodyRemovals.length = 0;
  if (typeof pendingMaterialize !== 'undefined') pendingMaterialize.length = 0;
  if (typeof pendingCompoundDrops !== 'undefined') pendingCompoundDrops.length = 0;
  // half-generated buildings aren't in buildingRecords yet — drop their
  // compound bodies and free the slots of blocks already made
  if (typeof pendingBuildings !== 'undefined') {
    for (const j of pendingBuildings) {
      const r = j.rec;
      if (!r) continue;
      for (const cb of r.compoundBodies || []) {
        try { PHYS_WORLD.removeBody(cb); } catch (_) {}
      }
      r.compoundBodies = [];
      for (const block of r.blocks) {
        try { PHYS_WORLD.removeBody(block.body); } catch (_) {}
        if (block.state !== 'dead') freeBuildingSlot(block);
      }
    }
  }
  if (typeof activeTearFlights !== 'undefined') activeTearFlights.length = 0;
  activeBuildingRubble = 0;
  activeCollapseRubble = 0;
  if (typeof queueBuildingGeneration === 'function') queueBuildingGeneration();
}

function resetSites() {
  for (const r of siteRecords) {
    if (r.siteKind === 'window') {
      r.broken = false;
      if (r.mesh) r.mesh.visible = true;
    } else if (r.siteKind === 'cache') {
      r.opened = false;
      if (r.lid) r.lid.rotation.x = 0;
    } else if (r.siteKind === 'gate') {
      r.state = 'closed'; r.t = 0;
      if (r.panels && r.panels.length === 2) {
        r.panels[0].position.x = -1.18;
        r.panels[1].position.x = 1.18;
      }
      if (r.lever) r.lever.rotation.x = 0;
      // phys blocker re-adds itself next frame via updateEnvironmentSites
    }
  }
  siteTarget = null;
}

function resetNature(opts) {
  const force = opts === true || !!(opts && opts.force);
  for (const rec of [...natureRecords]) removeNatureRecord(rec, false);
  natureByChunk.clear();
  if (!force && typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  initNatureClusters(); // deterministic rng — same POI placements
  if (typeof initForest === 'function') initForest(); // settlement woods
  if (typeof initStreetTrees === 'function') initStreetTrees(); // unified bulbous street trees
  for (const [key, d] of chunkData) {
    if (d.decor) registerChunkNature(key, d.decor);
  }
}

function resetShockwaves() {
  for (const w of shockwaves) {
    w.active = false; w.t = 0;
    w.affected.clear();
    w.mesh.visible = false;
  }
}

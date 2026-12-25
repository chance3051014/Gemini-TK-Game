// ============================================================
// env_buildings.js — destructible structural buildings: instanced wall blocks,
// support collapse, TK grab/rubble, raycast
// ============================================================
//
// FILE MAP:
//   progressive generation queue · destructible building blocks
//   (damage/collapse/rubble) · TK-held blocks · seismic cluster
//   (whole-structure tear) · seismic tear flight · player collision
//   vs blocks · held-object plowing · held-prop world collision

const buildingRecords = [];        // destructible structural pieces

// ---------- progressive generation ----------
// Buildings register a few per frame instead of all at once — the city
// district alone is ~3k cannon bodies, which used to block the main
// thread for seconds on refresh. Queue drains nearest-first so the city
// (closest to spawn) appears before distant ruins. Each pending entry
// also holds an XZ footprint that gates prop/enemy spawns until the
// real block colliders replace it.
const pendingBuildings = [];
const pendingFootprints = [];

function queueBuildingGeneration() {
  pendingBuildings.length = 0;
  pendingFootprints.length = 0;
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  const pp = (typeof player !== 'undefined' && player.pos) ? player.pos : { x: SPAWN.x, z: SPAWN.z };
  const jobs = BUILDINGS.map(b => {
    const fp = {
      minX: b.x - b.w / 2 - 0.5, maxX: b.x + b.w / 2 + 0.5,
      minZ: b.z - b.d / 2 - 0.5, maxZ: b.z + b.d / 2 + 0.5,
      y0: -50, y1: 200,
    };
    pendingFootprints.push(fp);
    const dx = b.x - pp.x, dz = b.z - pp.z;
    return { b, fp, d: dx * dx + dz * dz, specs: null, i: 0, rec: null };
  });
  jobs.sort((a, c) => a.d - c.d);
  for (const j of jobs) pendingBuildings.push(j);
}

// ~3 ms of generation per frame, sliced at BLOCK granularity — a single
// city tower is ~200 cannon bodies, so per-building budgeting still
// produced 50-150 ms hitch frames. Always makes progress (>=1 block or
// one specs/rec step) so the queue can't stall behind a slow frame.
// Called from the main loop so it drains while paused/cutscene too.
function pumpBuildingQueue() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  if (!pendingBuildings.length) return;
  const deadline = performance.now() + 3;
  for (;;) {
    const j = pendingBuildings[0];
    if (!j) return;
    if (j.specs === null) {
      j.specs = buildingSpecs(j.b);
      if (!j.specs.length) { dropBuildingJob(j); continue; }
    }
    if (!j.rec) j.rec = beginBuildingRecord(j.b);
    // generate blocks until the deadline — but always at least one
    const rec = j.rec;
    do {
      if (j.i >= j.specs.length) break;
      const block = makeBuildingBlock(rec, j.specs[j.i++]);
      if (block) {
        rec.blocks.push(block);
        rec.liveCount++;
        if (block.state === 'static') rec.staticCount++;
      }
    } while (j.i < j.specs.length && performance.now() < deadline);
    if (j.i >= j.specs.length) {
      finishBuildingRecord(rec);
      dropBuildingJob(j);
    }
    if (performance.now() >= deadline) return;
  }
}
function dropBuildingJob(j) {
  const i = pendingBuildings.indexOf(j);
  if (i >= 0) pendingBuildings.splice(i, 1);
  const k = pendingFootprints.indexOf(j.fp);
  if (k >= 0) pendingFootprints.splice(k, 1);
}


// ============================================================
// destructible buildings — individual weighted blocks
// Intact blocks are static cannon bodies + AABBs. Hard impacts or
// lost support convert them to dynamic bodies that can be pushed,
// topple onto other blocks, and break apart as rubble.
// ============================================================
const buildingBlockAABBS = [];   // active colliders for intact blocks
const pendingBuildingHits = [];  // queued static->dynamic activations
const pendingBodyRemovals = [];  // bodies killed mid-step — removed post-step
// Damage accumulation: hits below the dislodge threshold still crack the
// block — enough accumulated damage shatters it outright. dmgMax scales
// with mass so floor plates shrug off more hits than wall blocks.
const BUILDING_DMG_PER_HIT = 1.1;
const BUILDING_DMG_MAX_BASE = 24;
const BUILDING_DMG_MAX_MASS = 0.10;
const BUILDING_DAMAGE_TINT = [1.0, 0.68, 0.42]; // instance-color multiplier per crack stage
let activeBuildingRubble = 0;    // awake dynamic blocks, recounts each frame
let activeCollapseRubble = 0;    // awake blocks from support collapse
const buildingPools = {};        // mat -> always-drawn active pool (dynamic/held/spill)
const buildingCellPools = {};    // poolName -> Map chunkKey -> frustum-culled static pool
const buildingMeshPool = new Map(); // InstancedMesh -> pool (raycast lookup)
const _bq = new THREE.Quaternion();
const _btint = new THREE.Color();
const _bs = new THREE.Vector3();
const _CY = new CANNON.Vec3(0, 1, 0);
// GridBroadphase reads body.shape.type — this cannon build never sets
// it (world.js patches addBody for single-shape bodies only). Compound
// bodies need a stand-in shape; BOX falls through to the body's full
// compound AABB, which is the correct broadphase bound.
const _COMPOUND_SHAPE = new CANNON.Box(new CANNON.Vec3(1, 1, 1));
const _blockLocal = { x: 0, y: 0, z: 0 };
const _blockWorld = { x: 0, y: 0, z: 0 };
const BUILDING_BLOCK_GEOMETRY_KEY = 'buildingBlockBeveledBox';
// Bevel is in UNIT-box space and instances scale non-uniformly, so any
// nonzero value becomes a groove proportional to each block's size —
// ~5-35 cm chamfers at every wall/floor junction that read as a stack
// of blocks up close (invisible from the menu backdrop distance).
// Sharp edges + world-space UVs = poured-slab walls.
const BUILDING_BLOCK_BEVEL = 0;

function buildingBlockGeometry() {
  return geo(BUILDING_BLOCK_GEOMETRY_KEY, () => {
    const segs = BUILDING_BLOCK_BEVEL > 0 ? 3 : 1;
    const geometry = new THREE.BoxGeometry(1, 1, 1, segs, segs, segs);
    const position = geometry.attributes.position;
    const sourceNormal = geometry.attributes.normal;
    const normal = geometry.attributes.normal;
    const face = new Float32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      const nx = Math.abs(sourceNormal.getX(i));
      const ny = Math.abs(sourceNormal.getY(i));
      const nz = Math.abs(sourceNormal.getZ(i));
      face[i] = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
    }
    geometry.setAttribute('aBuildingFace', new THREE.BufferAttribute(face, 1));

    if (BUILDING_BLOCK_BEVEL > 0) {
      const half = 0.5;
      const inner = half - BUILDING_BLOCK_BEVEL;
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i);
        const y = position.getY(i);
        const z = position.getZ(i);
        const qx = Math.max(-inner, Math.min(inner, x));
        const qy = Math.max(-inner, Math.min(inner, y));
        const qz = Math.max(-inner, Math.min(inner, z));
        const dx = x - qx, dy = y - qy, dz = z - qz;
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len > 1e-6) {
          const k = BUILDING_BLOCK_BEVEL / len;
          position.setXYZ(i, qx + dx * k, qy + dy * k, qz + dz * k);
          normal.setXYZ(i, dx / len, dy / len, dz / len);
        }
      }
    }
    geometry.computeBoundingSphere();
    return geometry;
  });
}

function buildingBlockMaterial(material, tileSize, kind, preserveNormalScale) {
  if (typeof materialPipelineApplyTriplanar === 'function') {
    return materialPipelineApplyTriplanar(material, {
      mode: 'full',
      space: 'restWorld',
      scale: 1 / (tileSize || 2.2),
      sharpness: 4.5,
      edgeSmooth: 0.22,
      kind: kind || 'stone',
      preserveNormalScale: !!preserveNormalScale,
    });
  }
  // Fallback for isolated headless harnesses without material_pipeline.js
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBuildingUVScale = { value: tileSize };
    shader.vertexShader = 'attribute mat4 aRestMat;\nuniform float uBuildingUVScale;\n' + shader.vertexShader.replace(
      '#include <uv_vertex>',
      `#include <uv_vertex>
#ifdef USE_UV
#ifdef USE_INSTANCING
{
  vec3 bN = normalize(mat3(aRestMat) * normal);
  vec3 bW = (aRestMat * vec4(position, 1.0)).xyz;
  vec2 bUv = abs(bN.x) > abs(bN.y) && abs(bN.x) > abs(bN.z) ? vec2(bW.z, bW.y)
    : abs(bN.y) >= abs(bN.z) ? vec2(bW.x, bW.z)
    : vec2(bW.x, bW.y);
  vUv = bUv / uBuildingUVScale;
}
#endif
#endif`
    );
  };
  material.customProgramCacheKey = () => 'buildingBlockWorldUV';
  return material;
}

const BUILDING_PH = { // PolyHaven 1k PBR sets (CC0) — diffuse+normal+roughness
  buildingStone: 'stone_wall_04',
  buildingRust: 'rusty_metal_02',
  buildingConcrete: 'concrete_wall_008',
  buildingBrick: 'dark_brick_wall',
};
const BUILDING_TILE = { buildingRust: 1.6, buildingBrick: 1.3, buildingConcrete: 2.2, buildingStone: 2.2 };
const BUILDING_FALLBACK_COLOR = {
  buildingStone: 0x8a8578, buildingRust: 0x7d4a33,
  buildingConcrete: 0x9a9a94, buildingBrick: 0x8f8f8a,
};
function buildingPoolMaterial(name) {
  if (name === 'buildingGlass') {
    return mat(name, () => new THREE.MeshStandardMaterial({
      color: 0x162430, roughness: 0.10, metalness: 0.72,
    }));
  }
  return mat(name, () => {
    const kind = name === 'buildingRust' ? 'rust'
      : name === 'buildingConcrete' ? 'concrete'
      : name === 'buildingBrick' ? 'brick'
      : 'stone';
    let m;
    if (BUILDING_PH[name]) {
      const opts = { metalness: name === 'buildingRust' ? 0.36 : 0.02, noTriplanar: true };
      if (name === 'buildingBrick') {
        opts.color = 0xc4cacf;
        opts.normalScale = new THREE.Vector2(1.25, 1.25);
      }
      m = phSurfMat(BUILDING_PH[name], opts);
    } else {
      const rust = name === 'buildingRust';
      m = surfMat(BUILDING_FALLBACK_COLOR[name] || 0x8a8578,
        kind, rust ? 0.70 : 0.90, rust ? 0.36 : 0.02, { noTriplanar: true });
    }
    return buildingBlockMaterial(m, BUILDING_TILE[name] || 2.2, kind, name === 'buildingBrick');
  });
}
// Shared mesh builder for both pool kinds. cellBounds set -> the mesh
// gets a real boundingSphere + frustumCulled so whole chunks skip
// drawing when off-screen; active pools stay uncullable (rubble moves).
function makeBuildingMesh(name, cap, cellBounds) {
  const isGlass = name === 'buildingGlass';
  // per-pool geometry clone — each carries its own aRestMat instanced
  // attribute (rest-pose matrix per slot, written at block creation)
  const poolGeo = isGlass ? buildingBlockGeometry() : buildingBlockGeometry().clone();
  let restAttr = null;
  if (!isGlass) {
    restAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16);
    poolGeo.setAttribute('aRestMat', restAttr);
  }
  const mesh = new THREE.InstancedMesh(poolGeo, buildingPoolMaterial(name), cap);
  mesh.name = 'EXT_' + name;
  if (typeof registerExtMesh === 'function') registerExtMesh(mesh);
  else if (typeof window !== 'undefined' && window.EXT_MESHES) window.EXT_MESHES.push(mesh);
  // Recessed glass sits inside masonry wall frames that already cast shadows;
  // skipping glass shadow-map draws saves ~50k shadow tris with zero visual loss.
  mesh.castShadow = !isGlass;
  mesh.receiveShadow = true;
  mesh.count = 0; // draw only used slots — unused tail skipped
  if (cellBounds) {
    mesh.frustumCulled = true;
    mesh.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(cellBounds.cx, cellBounds.cy, cellBounds.cz), cellBounds.r);
  } else {
    mesh.frustumCulled = false; // instances span the world / rubble moves
  }
  const hidden = new THREE.Matrix4().makeTranslation(0, -9999, 0);
  for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, hidden);
  mesh.instanceMatrix.needsUpdate = true;
  if (!isGlass) {
    // Pre-allocate instanceColor so USE_INSTANCING_COLOR stays stable from
    // frame 0 and never triggers a mid-game shader recompile.
    _btint.set(0xffffff);
    for (let i = 0; i < cap; i++) mesh.setColorAt(i, _btint);
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
  scene.add(mesh);
  const slots = new Array(cap).fill(null);
  const free = [];
  for (let i = cap - 1; i >= 0; i--) free.push(i);
  const pool = { mesh, slots, free, restAttr };
  buildingMeshPool.set(mesh, pool);
  return pool;
}
function ensureBuildingPools() {
  if (buildingPools.buildingStone) return;
  buildingPools.buildingStone = makeBuildingMesh('buildingStone', 6144, null);
  buildingPools.buildingRust = makeBuildingMesh('buildingRust', 2048, null);
  buildingPools.buildingConcrete = makeBuildingMesh('buildingConcrete', 16384, null);
  buildingPools.buildingBrick = makeBuildingMesh('buildingBrick', 16384, null);
  // glazing — dark glossy recessed storefront & window panes
  buildingPools.buildingGlass = makeBuildingMesh('buildingGlass', 8192, null);
}
// Static blocks render from per-chunk cell pools so frustum culling can
// skip whole districts; created lazily, capped, overflow spills into
// the active pool (still correct, just always drawn).
const BUILDING_CELL_CAP = 4096; // dense downtown chunks exceed 2k modular blocks
function buildingCellPool(name, wx, wz) {
  let cells = buildingCellPools[name];
  if (!cells) cells = buildingCellPools[name] = new Map();
  const cx = Math.floor(wx / CHUNK), cz = Math.floor(wz / CHUNK);
  const key = cx + ',' + cz;
  let p = cells.get(key);
  if (p) return p;
  const ccx = (cx + 0.5) * CHUNK, ccz = (cz + 0.5) * CHUNK;
  // sphere must contain every instance in the cell column: half the
  // chunk diagonal plus headroom for the tallest structures (~45 m)
  const r = Math.sqrt(2 * (CHUNK / 2) * (CHUNK / 2) + 55 * 55);
  p = makeBuildingMesh(name, BUILDING_CELL_CAP, { cx: ccx, cy: 25, cz: ccz, r });
  cells.set(key, p);
  return p;
}
function buildingPoolName(mat) {
  return mat === 'rust' ? 'buildingRust'
    : mat === 'concrete' ? 'buildingConcrete'
    : mat === 'brick' ? 'buildingBrick'
    : mat === 'glass' ? 'buildingGlass'
    : 'buildingStone';
}
function buildingPool(mat) {
  return buildingPools[buildingPoolName(mat)];
}
function allocBuildingSlot(mat, wx, wz) {
  // wx/wz present -> static block: prefer its chunk's culled cell pool
  if (wx !== undefined) {
    const cp = buildingCellPool(buildingPoolName(mat), wx, wz);
    if (cp.free.length) {
      const slot = cp.free.pop();
      if (slot + 1 > cp.mesh.count) cp.mesh.count = slot + 1;
      return { pool: cp, slot };
    }
  }
  const p = buildingPool(mat);
  if (!p || !p.free.length) {
    // silent spec drops leave distant towers as bare window grids —
    // make pool exhaustion loud so it can't regress unnoticed
    if (!allocBuildingSlot._warned) {
      allocBuildingSlot._warned = true;
      console.warn('[buildings] instanced pool exhausted for', mat, '— raise cap in ensureBuildingPools');
    }
    return null;
  }
  const slot = p.free.pop();
  if (slot + 1 > p.mesh.count) p.mesh.count = slot + 1;
  return { pool: p, slot };
}
function freeBuildingSlot(block) {
  const p = block && block.pool;
  if (!p || block.slot < 0) return;
  p.slots[block.slot] = null;
  p.free.push(block.slot);
  p.mesh.setMatrixAt(block.slot, _em.makeTranslation(0, -9999, 0));
  markInstanceRange(p.mesh, block.slot);
}
// A block leaving 'static' can tumble anywhere — its instance must move
// from the frustum-culled chunk pool into the always-drawn active pool
// or it would vanish when its cell leaves the view. Carries slot color
// and the rest-pose attribute across; no-op if already active/full.
function buildingMigrateToActive(block) {
  const p = block.pool, np = buildingPool(block.mat);
  if (!p || p === np || !np.free.length) return;
  const slot = np.free.pop();
  if (slot + 1 > np.mesh.count) np.mesh.count = slot + 1;
  np.slots[slot] = block;
  p.slots[block.slot] = null;
  p.free.push(block.slot);
  p.mesh.setMatrixAt(block.slot, _em.makeTranslation(0, -9999, 0));
  markInstanceRange(p.mesh, block.slot);
  if (p.mesh.instanceColor) {
    if (!np.mesh.instanceColor) np.mesh.setColorAt(slot, _btint.set(0xffffff));
    const s3 = block.slot * 3, d3 = slot * 3, src = p.mesh.instanceColor.array, dst = np.mesh.instanceColor.array;
    for (let k = 0; k < 3; k++) dst[d3 + k] = src[s3 + k];
    if (typeof markAttrRange === 'function') markAttrRange(np.mesh.instanceColor, slot, 3);
    else np.mesh.instanceColor.needsUpdate = true;
  }
  if (p.restAttr && np.restAttr) {
    np.restAttr.array.set(p.restAttr.array.subarray(block.slot * 16, block.slot * 16 + 16), slot * 16);
    if (typeof markAttrRange === 'function') markAttrRange(np.restAttr, slot, 16);
    else np.restAttr.needsUpdate = true;
  }
  block.pool = np;
  block.slot = slot;
  markInstanceRange(np.mesh, slot);
  writeBuildingBlockMatrix(block);
}

function beginBuildingRecord(b) {
  ensureBuildingPools();
  const gy = rectMinHeight(b.x, b.z, b.w, b.d, b.ry) - BUILDING_BASE_BURY;
  const rec = {
    def: b,
    ox: b.x, oy: gy, oz: b.z,
    cos: Math.cos(b.ry), sin: Math.sin(b.ry),
    blocks: [], staticCount: 0, liveCount: 0, awakeRubble: 0, collapseAwake: 0,
    dirty: false, dead: false,
    compoundBodies: [], compoundGrid: null, materializing: false,
  };
  // Compound static bodies stand in for every intact block — a spatial
  // grid of ~10 m cells instead of one body per building, so cannon's
  // shape-pair narrowphase only tests the few blocks near a collider
  // rather than all ~150 in the footprint. Shapes are added as blocks
  // generate, so a half-built tower is solid exactly like the old
  // per-block bodies were. The first damage/grab queues
  // materialization (ensureBuildingMaterialized) and updateBuildings
  // swaps in real per-block bodies a few per frame.
  const bw = isFinite(b.w) ? b.w : 8, bd = isFinite(b.d) ? b.d : 8, bh = Math.max(1, isFinite(b.h) ? b.h : 8);
  const nx = Math.min(3, Math.max(1, Math.ceil(bw / 10)));
  const ny = Math.min(3, Math.max(1, Math.ceil(bh / 10)));
  const nz = Math.min(3, Math.max(1, Math.ceil(bd / 10)));
  rec.compoundGrid = { nx, ny, nz, x0: -bw / 2, y0: 0, z0: -bd / 2, cw: bw / nx, ch: bh / ny, cd: bd / nz };
  for (let i = 0; i < nx * ny * nz; i++) {
    const cb = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(b.x, gy, b.z) });
    cb.quaternion.setFromAxisAngle(_CY, b.ry);
    cb.collisionFilterGroup = CANNON_GROUP_BUILDING;
    cb.collisionFilterMask = ~CANNON_GROUP_BUILDING;
    cb.__compoundRec = rec;
    cb.shape = _COMPOUND_SHAPE; // broadphase sentinel — see _COMPOUND_SHAPE
    cb.addEventListener('collide', (e) => onCompoundCollide(rec, e));
    PHYS_WORLD.addBody(cb);
    rec.compoundBodies.push(cb);
  }
  return rec;
}
// which sub-compound holds a spec-local point — index only affects
// grouping; coverage is the union of all sub-bodies either way
function compoundSubBody(rec, x, y, z) {
  const g = rec.compoundGrid;
  const ix = Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.cw)));
  const iy = Math.min(g.ny - 1, Math.max(0, Math.floor((y - g.y0) / g.ch)));
  const iz = Math.min(g.nz - 1, Math.max(0, Math.floor((z - g.z0) / g.cd)));
  return rec.compoundBodies[(iy * g.nz + iz) * g.nx + ix];
}
function finishBuildingRecord(rec) {
  rec.blocks.sort((a, c) => a.minY - c.minY);
  buildingRecords.push(rec);
}
function makeBuildingBlock(rec, s) {
  const mat = s.mat === 'rust' ? 'rust' : s.mat === 'concrete' ? 'concrete'
    : s.mat === 'brick' ? 'brick'
    : s.mat === 'glass' ? 'glass' : 'stone';
  const wx = rec.ox + s.x * rec.cos + s.z * rec.sin;
  const wz = rec.oz - s.x * rec.sin + s.z * rec.cos;
  const wy = rec.oy + s.y;
  const alloc = allocBuildingSlot(mat, wx, wz);
  if (!alloc) return null;
  const mass = s.mass || Math.round(10 + s.w * s.h * s.d * 14);
  const tag = (s.tag && typeof s.tag === 'string')
    ? s.tag
    : (s.isInterior ? 'INT_space' : 'EXT_facade');
  const halfRy = (rec.def.ry || 0) * 0.5;
  const block = {
    rec, spec: s, mat, mass, pool: alloc.pool, slot: alloc.slot,
    state: 'static', tag,
    cx: s.x, cy: s.y, cz: s.z,
    pos: { x: wx, y: wy, z: wz },
    quat: { x: 0, y: Math.sin(halfRy), z: 0, w: Math.cos(halfRy) },
    hx: s.w / 2, hy: s.h / 2, hz: s.d / 2,
    minX: s.x - s.w / 2, maxX: s.x + s.w / 2,
    minY: s.y - s.h / 2, maxY: s.y + s.h / 2,
    minZ: s.z - s.d / 2, maxZ: s.z + s.d / 2,
    restH: s.h / 2,
    breakImpact: 12 + mass * 0.05,
    damage: 0, damageStage: 0,
    dmgMax: BUILDING_DMG_MAX_BASE + mass * BUILDING_DMG_MAX_MASS,
    tintBase: s.tint != null ? s.tint : 0xffffff,
    collapse: false, body: null, aabb: null,
    bodyInWorld: false, compoundShape: null, compoundOwner: null,
  };

  if (tag.startsWith('INT_')) {
    const spaceRec = {
      tag,
      bldg: rec.def,
      worldPos: { x: wx, y: wy, z: wz },
      bounds: {
        minX: wx - s.w * 0.5, maxX: wx + s.w * 0.5,
        minY: wy - s.h * 0.5, maxY: wy + s.h * 0.5,
        minZ: wz - s.d * 0.5, maxZ: wz + s.d * 0.5,
      },
    };
    if (typeof registerIntSpace === 'function') registerIntSpace(spaceRec);
    else if (typeof window !== 'undefined' && window.INT_SPACES) window.INT_SPACES.push(spaceRec);
  }

  if (rec.compoundBodies.length) {
    // Compound coverage — defer per-block CANNON.Body creation completely until
    // the building is disturbed (ensureBuildingBlockBody creates it on demand).
    const cshape = new CANNON.Box(new CANNON.Vec3(s.w / 2, s.h / 2, s.d / 2));
    const owner = compoundSubBody(rec, s.x, s.y, s.z);
    owner.addShape(cshape, new CANNON.Vec3(s.x, s.y, s.z));
    block.compoundShape = cshape;
    block.compoundOwner = owner;
  } else {
    const body = ensureBuildingBlockBody(block);
    PHYS_WORLD.addBody(body);
    block.bodyInWorld = true;
  }
  block.pool.slots[block.slot] = block;
  // per-instance tint — warm/cool facade variation per building
  if (mat !== 'glass') {
    _btint.set(block.tintBase);
    block.pool.mesh.setColorAt(block.slot, _btint);
    if (block.pool.mesh.instanceColor) {
      if (typeof markAttrRange === 'function') markAttrRange(block.pool.mesh.instanceColor, block.slot, 3);
      else block.pool.mesh.instanceColor.needsUpdate = true;
    }
  }

  const c = Math.abs(rec.cos), sn = Math.abs(rec.sin);
  const ex = block.hx * c + block.hz * sn;
  const ez = block.hx * sn + block.hz * c;
  block.aabb = { minX: wx - ex, maxX: wx + ex, minZ: wz - ez, maxZ: wz + ez, y0: wy - block.hy, y1: wy + block.hy };
  block.aabb.__block = block;
  buildingBlockAABBS.push(block.aabb);
  addBuildingCollisionBox(block.aabb);
  writeBuildingBlockMatrix(block);
  // freeze this slot's rest-pose matrix for the UV shader — _em still
  // holds the compose() result from writeBuildingBlockMatrix
  if (block.pool.restAttr) {
    block.pool.restAttr.array.set(_em.elements, block.slot * 16);
    if (typeof markAttrRange === 'function') markAttrRange(block.pool.restAttr, block.slot, 16);
    else block.pool.restAttr.needsUpdate = true;
  }
  return block;
}

// Lazily construct a building block's individual CANNON.Body on first disturbance/grab/materialization.
function ensureBuildingBlockBody(block) {
  if (!block) return null;
  if (block.body) return block.body;
  const p = block.pos;
  const body = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(p.x, p.y, p.z) });
  body.quaternion.setFromAxisAngle(_CY, block.rec.def.ry || 0);
  body.addShape(new CANNON.Box(new CANNON.Vec3(block.hx, block.hy, block.hz)));
  // own collision group: static blocks never pair with each other
  body.collisionFilterGroup = CANNON_GROUP_BUILDING;
  body.collisionFilterMask = ~CANNON_GROUP_BUILDING;
  body.__buildingBlock = block;
  body.addEventListener('collide', (e) => onBuildingBlockCollide(block, e));
  block.body = body;
  return body;
}

function writeBuildingBlockMatrix(block) {
  const p = block.body ? block.body.position : block.pos;
  const q = block.body ? block.body.quaternion : block.quat;
  _ev.set(p.x, p.y, p.z);
  _bq.set(q.x, q.y, q.z, q.w);
  const fs = (block.fadeScale !== undefined && block.fadeScale > 0 && block.fadeScale < 1) ? block.fadeScale : 1.0;
  _bs.set(block.spec.w * fs, block.spec.h * fs, block.spec.d * fs);
  _em.compose(_ev, _bq, _bs);
  block.pool.mesh.setMatrixAt(block.slot, _em);
  markInstanceRange(block.pool.mesh, block.slot);
}

function removeBuildingAABB(block) {
  if (!block.aabb) return;
  const aabb = block.aabb;
  const i = buildingBlockAABBS.indexOf(aabb);
  if (i >= 0) buildingBlockAABBS.splice(i, 1);
  removeBuildingCollisionBox(aabb);
  block.aabb = null;
}

// reseat an intact wall block after an unmoved pin — rebuilds the static
// AABB from the body transform (same yaw-only math as makeBuildingBlock,
// valid because an unmoved pin guarantees the original orientation)
function buildingBlockRestStatic(block) {
  const b = ensureBuildingBlockBody(block), p = b.position;
  const c = Math.abs(block.rec.cos), sn = Math.abs(block.rec.sin);
  const ex = block.hx * c + block.hz * sn;
  const ez = block.hx * sn + block.hz * c;
  block.aabb = {
    minX: p.x - ex, maxX: p.x + ex,
    minZ: p.z - ez, maxZ: p.z + ez,
    y0: p.y - block.hy, y1: p.y + block.hy,
  };
  block.aabb.__block = block;
  buildingBlockAABBS.push(block.aabb);
  addBuildingCollisionBox(block.aabb);
  block.state = 'static';
  block.rec.staticCount++;
  block.rec.dirty = true;
  b.type = CANNON.Body.STATIC;
  b.collisionFilterGroup = CANNON_GROUP_BUILDING;
  b.collisionFilterMask = ~CANNON_GROUP_BUILDING;
  b.mass = 0;
  b.updateMassProperties();
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  writeBuildingBlockMatrix(block);
}

// Crack stages darken the per-instance tint — the only per-block visual
// channel instancing gives us. Stage 2 (critical) reads as heavy damage.
function updateBuildingDamageVisual(block) {
  const t = block.dmgMax > 0 ? block.damage / block.dmgMax : 1;
  const stage = t >= 0.67 ? 2 : t >= 0.34 ? 1 : 0;
  if (stage === block.damageStage) return;
  block.damageStage = stage;
  if (block.mat === 'glass') return; // glass has no instance tint
  _btint.set(block.tintBase).multiplyScalar(BUILDING_DAMAGE_TINT[stage]);
  block.pool.mesh.setColorAt(block.slot, _btint);
  if (block.pool.mesh.instanceColor) {
    if (typeof markAttrRange === 'function') markAttrRange(block.pool.mesh.instanceColor, block.slot, 3);
    else block.pool.mesh.instanceColor.needsUpdate = true;
  }
}

function hitBuildingBlock(block, impact, fromPos) {
  if (!block || block.rec.dead || !fromPos) return;
  const p = block.body ? block.body.position : block.pos;
  // Damage accumulates on any solid hit, even below the dislodge
  // threshold — repeated strikes crack a block until it shatters.
  if (impact > 2 && (block.state === 'static' || block.state === 'dynamic')) {
    block.damage += impact * BUILDING_DMG_PER_HIT;
    updateBuildingDamageVisual(block);
    if (block.damage >= block.dmgMax) {
      if (block.state === 'static') {
        block.rec.staticCount = Math.max(0, block.rec.staticCount - 1);
        removeBuildingAABB(block);
        block.rec.dirty = true;
      }
      breakBuildingBlock(block);
      return;
    }
  }
  if (block.state === 'dynamic') {
    // already rubble — hard hits can still shove it around
    if (impact > 5) {
      const dx = p.x - fromPos.x, dy = p.y - fromPos.y, dz = p.z - fromPos.z;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len > 0.01) {
        block.body.wakeUp();
        const f = impact * 0.22;
        block.body.velocity.x += dx / len * f;
        block.body.velocity.y += dy / len * f + impact * 0.04;
        block.body.velocity.z += dz / len * f;
      }
    }
    return;
  }
  if (block.state !== 'static') return;
  const need = 6 + block.mass * 0.045;
  if (impact < need) return;
  let dx = p.x - fromPos.x, dy = p.y - fromPos.y, dz = p.z - fromPos.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < 0.01) { dx = 0; dy = 1; dz = 0; } else { dx /= len; dy /= len; dz /= len; }
  const speed = impact * Math.min(1.25, 0.45 + 22 / (block.mass + 20));
  pendingBuildingHits.push({ block, dx, dy, dz, speed });
  fxSparks(p.x, p.y, p.z);
}

function onBuildingBlockCollide(block, e) {
  if (block.state !== 'dynamic') return;
  const contact = e.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const impact = Math.abs(contact.getImpactVelocityAlongNormal());
  const other = contact.bi === block.body ? contact.bj : contact.bi;
  const bv = block.body && block.body.velocity;
  const bSpd = (bv && Number.isFinite(bv.x + bv.y + bv.z)) ? Math.sqrt(bv.x * bv.x + bv.y * bv.y + bv.z * bv.z) : 0;
  const effSpd = Math.max(impact, bSpd);
  const falling = !!(bv && bv.y < -0.5);
  // Direct crush handoff for enemies and vehicles before building-vs-building minImpact gate
  if (other && other.__enemy && typeof applyCrushToEnemy === 'function') {
    const hitDir = bSpd > 0.35 ? { x: bv.x / bSpd, y: bv.y / bSpd, z: bv.z / bSpd } : { x: 0, y: -1, z: 0 };
    const overhead = !!(block.body.position && other.position && block.body.position.y > other.position.y + 0.15);
    applyCrushToEnemy(other.__enemy, block.body, block.mass || 400, effSpd, other.position, hitDir, {
      isStruct: true, isHeavy: true, falling, overhead,
    });
    return;
  }
  if (other && other.__car && typeof applyCrushToCar === 'function') {
    const overhead = !!(block.body.position && other.position && block.body.position.y >= other.position.y);
    applyCrushToCar(other.__car, block.body, block.mass || 400, effSpd, other.position, {
      isStruct: true, isHeavy: true, falling, overhead,
    });
    return;
  }
  // collapse debris loses energy fast — it should pancake, not act like
  // a wrecking ball. Only genuinely fast hits (long falls, thrown
  // blocks) knock loose intact neighbors.
  const minImpact = block.collapse ? 14 : 6;
  if (impact < minImpact) return;
  const target = other && other.__buildingBlock;
  if (target && target.state === 'static') hitBuildingBlock(target, impact, block.body.position);
}

// ---------- compound-body hits -> per-block damage ----------
// Props, nature debris, and building rubble striking an untouched
// building collide with the compound body, not a block body — resolve
// the contact point back to its block so TK-thrown crates keep
// cracking walls exactly like the per-block era.
const _cp = { x: 0, y: 0, z: 0 };
function compoundContactPoint(cb, contact) {
  // ri/rj are WORLD-frame offsets from each body's center (cannon:
  // bi.position + ri = world contact point) — no quaternion needed
  const onBi = contact.bi === cb;
  const r = onBi ? contact.ri : contact.rj;
  _cp.x = cb.position.x + r.x;
  _cp.y = cb.position.y + r.y;
  _cp.z = cb.position.z + r.z;
  return _cp;
}
function buildingBlockAtPoint(rec, x, y, z) {
  let best = null, bestD = Infinity;
  for (const block of rec.blocks) {
    if (block.state !== 'static' || !block.aabb) continue;
    const a = block.aabb;
    if (x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ &&
        y >= a.y0 && y <= a.y1) return block;
    const cx = (a.minX + a.maxX) / 2, cy = (a.y0 + a.y1) / 2, cz = (a.minZ + a.maxZ) / 2;
    const d = (x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz);
    if (d < bestD) { bestD = d; best = block; }
  }
  return bestD < 25 ? best : null; // ~5 m slack for face/edge grazes
}
// shared resolver for prop/nature/enemy collide handlers — returns the
// wall block a projectile struck through either collision path
function buildingBlockFromContact(other, e) {
  if (!other) return null;
  if (other.__buildingBlock) return other.__buildingBlock;
  const rec = other.__compoundRec;
  if (!rec || !rec.compoundBodies.length || !e || !e.contact) return null;
  const p = compoundContactPoint(other, e.contact);
  return buildingBlockAtPoint(rec, p.x, p.y, p.z);
}
function onCompoundCollide(rec, e) {
  const cb = (e.target && rec.compoundBodies.includes(e.target)) ? e.target : rec.compoundBodies[0];
  const contact = e.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const impact = Math.abs(contact.getImpactVelocityAlongNormal());
  if (impact < 6) return;
  const other = contact.bi === cb ? contact.bj : contact.bi;
  // only building rubble damages walls through this path — props and
  // nature debris handle their own impacts in their collide handlers
  if (!other || !other.__buildingBlock) return;
  const p = compoundContactPoint(cb, contact);
  const blk = buildingBlockAtPoint(rec, p.x, p.y, p.z);
  if (blk) hitBuildingBlock(blk, impact, other.position);
}

// ---------- compound -> per-block materialization ----------
// Untouched buildings cost one compound static body; the first damage,
// grab, pin, or collapse queues the record and updateBuildings adds the
// real per-block bodies a few at a time — first damage never hitches.
// compoundDropShape removes a block's ghost coverage the moment its own
// body takes over.
const BUILDING_MAT_PER_FRAME = 24;
const pendingMaterialize = [];
function ensureBuildingMaterialized(rec) {
  if (!rec || !rec.compoundBodies.length || rec.materializing) return;
  rec.materializing = true;
  pendingMaterialize.push(rec);
}
function blockPhysicsReady(block) {
  if (block.bodyInWorld) return;
  const b = ensureBuildingBlockBody(block);
  PHYS_WORLD.addBody(b);
  block.bodyInWorld = true;
}
// Shape drops are QUEUED, never applied inline: compoundDropShape runs
// from collide handlers (onCompoundCollide -> hitBuildingBlock ->
// killBuildingBlock) INSIDE cannon's narrowphase, where splicing
// cb.shapes corrupts the contact sweep — the same hazard
// pendingBodyRemovals exists for. updateBuildings drains post-step.
const pendingCompoundDrops = [];
function compoundDropShape(rec, block) {
  const cb = block && block.compoundOwner;
  const shape = block && block.compoundShape;
  if (!cb || !shape) return;
  block.compoundShape = null; // mark dropped now so re-entrant callers skip
  pendingCompoundDrops.push({ cb, shape });
}
function drainCompoundDrops() {
  for (const d of pendingCompoundDrops) {
    const i = d.cb.shapes.indexOf(d.shape);
    if (i >= 0) {
      d.cb.shapes.splice(i, 1);
      d.cb.shapeOffsets.splice(i, 1);
      d.cb.shapeOrientations.splice(i, 1);
      d.cb.updateBoundingRadius();
      d.cb.aabbNeedsUpdate = true; // world recomputes next broadphase pass
    }
  }
  pendingCompoundDrops.length = 0;
}
// a static block is leaving the wall — drop its compound coverage now
// and make sure the rest of the building materializes
function blockLeavingStatic(block) {
  compoundDropShape(block.rec, block);
  ensureBuildingMaterialized(block.rec);
}

function activateBuildingBlock(block, dx, dy, dz, speed) {
  if (!block || block.state !== 'static' || block.rec.dead) return false;
  const collapse = speed <= 0;
  if (collapse) {
    const p0 = block.body ? block.body.position : block.pos;
    const pd = typeof distToPlayer === 'function' ? distToPlayer(p0.x, p0.y, p0.z) : 0;
    const overCap = activeCollapseRubble >= BUILDING_COLLAPSE.maxActive
      || (block.rec.collapseAwake || 0) >= BUILDING_COLLAPSE.perBuilding
      || activeBuildingRubble >= BUILDING_RUBBLE.maxActive
      || pd > BUILDING_COLLAPSE.radius;
    if (overCap) { block.rec.staticCount = Math.max(0, (block.rec.staticCount || 0) - 1); removeBuildingAABB(block); killBuildingBlock(block); return false; }
  } else if (activeBuildingRubble >= BUILDING_RUBBLE.maxActive || (block.rec.awakeRubble || 0) >= BUILDING_RUBBLE.perBuilding) {
    return false;
  }
  block.state = 'dynamic';
  block.collapse = collapse;
  block.rubbleT = performance.now(); block.settleT = 0;
  removeBuildingAABB(block);
  const b = ensureBuildingBlockBody(block);
  b.type = CANNON.Body.DYNAMIC;
  b.collisionFilterGroup = 1; b.collisionFilterMask = -1;
  b.mass = block.mass;
  b.updateMassProperties();
  b.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(b);
  else { b.sleepSpeedLimit = 0.22; b.sleepTimeLimit = 0.65; }
  b.wakeUp();
  if (speed > 0) {
    b.velocity.x += dx * speed;
    b.velocity.y += dy * speed;
    b.velocity.z += dz * speed;
    b.angularVelocity.x += (Math.random() - 0.5) * 3;
    b.angularVelocity.z += (Math.random() - 0.5) * 3;
  }
  blockLeavingStatic(block);
  blockPhysicsReady(block);
  block.rec.staticCount--;
  block.rec.awakeRubble = (block.rec.awakeRubble || 0) + 1;
  activeBuildingRubble++;
  if (collapse) { block.rec.collapseAwake = (block.rec.collapseAwake || 0) + 1; activeCollapseRubble++; }
  block.rec.dirty = true;
  buildingMigrateToActive(block);
  if (_bldgFxBudget > 0) { _bldgFxBudget--; fxSparks(b.position.x, b.position.y, b.position.z); }
  return true;
}

// ---------- TK-held building blocks ----------
function buildingHitMeshes(origin, maxDist) {
  const out = [];
  const cull = !!(origin && isFinite(origin.x + origin.z) && maxDist > 0);
  const reach = cull ? maxDist + 4 : 0;
  for (const n of ['buildingStone', 'buildingRust', 'buildingConcrete', 'buildingBrick']) {
    const p = buildingPools[n];
    if (p && p.mesh.count > 0) out.push(p.mesh);
    const cells = buildingCellPools[n];
    if (cells) {
      for (const cp of cells.values()) {
        if (cp.mesh.count <= 0) continue;
        if (cull && cp.mesh.boundingSphere) {
          const c = cp.mesh.boundingSphere.center;
          const lim = reach + cp.mesh.boundingSphere.radius;
          const dx = origin.x - c.x, dy = origin.y - c.y, dz = origin.z - c.z;
          if (dx * dx + dy * dy + dz * dz > lim * lim) continue;
        }
        out.push(cp.mesh);
      }
    }
  }
  return out;
}
function buildingBlockFromHit(object, instanceId) {
  const p = buildingMeshPool.get(object);
  if (!p) return null;
  const b = p.slots[instanceId];
  return b && b.state !== 'dead' ? b : null;
}
function buildingGrab(block) {
  if (!block || block.state === 'dead') return false;
  const b = ensureBuildingBlockBody(block);
  if (block.state === 'static') {
    removeBuildingAABB(block);
    block.rec.staticCount--;
    block.rec.dirty = true;
  } else if (block.state !== 'dynamic') return false;
  block.state = 'held';
  block._grabOriginX = b.position.x;
  block._grabOriginY = b.position.y;
  block._grabOriginZ = b.position.z;
  block._pulledAway = false;
  if (typeof wakeNearbyDynamicBodies === 'function') {
    wakeNearbyDynamicBodies(b.position.x, b.position.y, b.position.z, Math.max(block.hx, block.hy, block.hz) * 2.5 + 3.2, b);
  }
  b.mass = block.mass;
  b.updateMassProperties();
  b.type = CANNON.Body.KINEMATIC;
  // held: still no static-block pairs (the AABB sweep handles those),
  // but dynamic props/rubble/enemies keep colliding with it
  b.collisionFilterGroup = CANNON_GROUP_BUILDING;
  b.collisionFilterMask = ~CANNON_GROUP_BUILDING;
  b.allowSleep = false;
  b.wakeUp();
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  // static grabs come out of compound coverage; dynamic grabs are
  // already materialized (both calls no-op in that case)
  blockLeavingStatic(block);
  blockPhysicsReady(block);
  buildingMigrateToActive(block);
  fxSparks(b.position.x, b.position.y, b.position.z);
  return true;
}
function buildingRubbleRelease(block) {
  if (!block) return;
  block.rubbleT = performance.now(); block.settleT = 0;
  const b = block.body;
  if (b) {
    b.type = CANNON.Body.DYNAMIC;
    b.allowSleep = true;
    if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(b);
    else { b.sleepSpeedLimit = 0.22; b.sleepTimeLimit = 0.65; }
    b.collisionFilterGroup = 1;
    b.collisionFilterMask = -1;
    b.wakeUp();
  }
  // a released block stops propping up whatever it held — flag the
  // building so the support scan re-runs and the upper structure falls
  if (block.rec) block.rec.dirty = true;
}

// ---------- seismic cluster (whole-structure tear) ----------
// A held building block can grow into a rigid cluster: every
// SEISMIC_GROW_T seconds the grip spreads to AABB-adjacent intact blocks
// in the same record, biased toward blocks at/above the grabbed floor
// (grab high → peel the top off; grab low → eat upward). The cluster is
// carried as ONE kinematic translation — never per-block dynamics —
// until release, when every member becomes rubble with the throw
// velocity. Held members still count as support, so nothing above the
// tear collapses until the chunk is let go.
const SEISMIC_GROW_T = 3.0;    // seconds per growth ring
const SEISMIC_TICK_MAX = 24;   // blocks added per ring
const SEISMIC_ADJ_EPS = 0.9;   // world gap that still counts as attached —
                             // slack for aim drift, but once the tear is
                             // carried ~1 m clear of the structure the
                             // grip stops reaching back for fragments

// One growth ring: score WORLD-space-adjacent static blocks (tier =
// at/above the grabbed floor first, then nearest to the anchor), add
// what fits the per-tick and mass budgets. Adjacency is tested in world
// space — candidates sit at their original building positions while
// members ride the carry — so pulling the chunk away stops growth
// instead of streaming fragments in from the structure it left.
// Returns blocks added.
function buildingClusterGrow(h) {
  const cl = h.cluster, anchor = h.rec, brec = anchor && anchor.rec;
  if (!cl || !brec || brec.dead) return 0;
  const cap = (typeof seismicCap === 'function') ? seismicCap() : 0;
  let massLeft = cap - cl.mass;
  if (massLeft <= 1) return 0;
  const c = Math.abs(brec.cos), sn = Math.abs(brec.sin);
  const cands = [];
  for (const blk of brec.blocks) {
    if (blk.state !== 'static') continue;
    // candidate world box — same yaw-only transform as makeBuildingBlock
    const cwx = brec.ox + blk.cx * brec.cos + blk.cz * brec.sin;
    const cwz = brec.oz - blk.cx * brec.sin + blk.cz * brec.cos;
    const cwy = brec.oy + blk.cy;
    const cex = blk.hx * c + blk.hz * sn + SEISMIC_ADJ_EPS;
    const cey = blk.hy + SEISMIC_ADJ_EPS;
    const cez = blk.hx * sn + blk.hz * c + SEISMIC_ADJ_EPS;
    let adj = false;
    for (const hb of cl.blocks) {
      const bp = hb.body.position;
      const hex = hb.hx * c + hb.hz * sn + SEISMIC_ADJ_EPS;
      const hey = hb.hy + SEISMIC_ADJ_EPS;
      const hez = hb.hx * sn + hb.hz * c + SEISMIC_ADJ_EPS;
      if (Math.abs(cwx - bp.x) <= cex + hex &&
          Math.abs(cwy - bp.y) <= cey + hey &&
          Math.abs(cwz - bp.z) <= cez + hez) { adj = true; break; }
    }
    if (!adj) continue;
    const tier = blk.minY >= cl.floorY - 0.6 ? 0 : 1;
    const dx = blk.cx - anchor.cx, dy = blk.cy - anchor.cy, dz = blk.cz - anchor.cz;
    cands.push({ blk, tier, d: dx * dx + dy * dy + dz * dz });
  }
  cands.sort((a, b) => a.tier - b.tier || a.d - b.d);
  let added = 0;
  const firstGrow = cl.blocks.length === 1;
  for (const c of cands) {
    if (added >= SEISMIC_TICK_MAX || c.blk.mass > massLeft) continue;
    if (!buildingGrab(c.blk)) continue;
    // new members join at the cluster's current velocity so the tear
    // doesn't stutter when the grip reaches them
    c.blk.body.velocity.set(cl.svx || 0, cl.svy || 0, cl.svz || 0);
    cl.blocks.push(c.blk);
    cl.mass += c.blk.mass;
    h.mass = cl.mass;
    massLeft = cap - cl.mass;
    added++;
    if (massLeft <= 1 || added >= SEISMIC_TICK_MAX) break;
  }
  if (added && firstGrow && typeof uiToast === 'function') {
    uiToast('SEISMIC GRIP', 'the structure is coming apart — release to keep the tear');
  }
  return added;
}

// Cluster-vs-structure sweep: the tear is one big kinematic box, so a
// single pass resolves penetration and cracks whatever it is swung
// through. Push corrections move EVERY member together.
function buildingClusterCollide(h, time) {
  const cl = h.cluster, anchor = h.rec, brec = anchor && anchor.rec;
  if (!cl || !brec) return;
  const c = Math.abs(brec.cos), sn = Math.abs(brec.sin);
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const blk of cl.blocks) {
    const bp = blk.body.position;
    const wx = Math.abs(blk.hx * c) + Math.abs(blk.hz * sn) + 0.1;
    const wz = Math.abs(blk.hx * sn) + Math.abs(blk.hz * c) + 0.1;
    const wy = blk.hy + 0.1;
    if (bp.x - wx < x0) x0 = bp.x - wx; if (bp.x + wx > x1) x1 = bp.x + wx;
    if (bp.y - wy < y0) y0 = bp.y - wy; if (bp.y + wy > y1) y1 = bp.y + wy;
    if (bp.z - wz < z0) z0 = bp.z - wz; if (bp.z + wz > z1) z1 = bp.z + wz;
  }
  const sp = Math.sqrt(cl.svx * cl.svx + cl.svy * cl.svy + cl.svz * cl.svz);
  const pad = sp * 0.05 + 0.4;
  const ex = (x1 - x0) / 2 + pad, ez = (z1 - z0) / 2 + pad;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  let push = null;
  const hits = [];
  forEachCollisionBox(cx - ex, cx + ex, cz - ez, cz + ez, (a) => {
    // the tear's own cut face isn't an obstacle — held and static blocks
    // of the same record touch by design, and the union box would
    // perpetually shove the cluster off its own building. Impact damage
    // on the way back down comes from the dynamic release instead.
    const own = a.__block;
    if (own && own.rec === brec) return true;
    const ox = Math.min(x1 + pad, a.maxX) - Math.max(x0 - pad, a.minX); if (ox <= 0) return true;
    const oy = Math.min(y1 + pad, a.y1) - Math.max(y0 - pad, a.y0); if (oy <= 0) return true;
    const oz = Math.min(z1 + pad, a.maxZ) - Math.max(z0 - pad, a.minZ); if (oz <= 0) return true;
    let axis = 'x', dist = ox, dir = cx < (a.minX + a.maxX) * 0.5 ? -1 : 1;
    if (oy < dist) { axis = 'y'; dist = oy; dir = (y0 + y1) * 0.5 < (a.y0 + a.y1) * 0.5 ? -1 : 1; }
    if (oz < dist) { axis = 'z'; dist = oz; dir = cz < (a.minZ + a.maxZ) * 0.5 ? -1 : 1; }
    const cand = { axis, dist: dist + 0.03, dir };
    if (!push || cand.dist < push.dist) push = cand;
    const blk = a.__block;
    if (blk && blk.state === 'static' && sp > 4 && hits.length < 8) {
      hits.push({ blk, dist });
    }
    return true;
  });
  if (push) {
    const d = push.dir * push.dist;
    for (const blk of cl.blocks) {
      const bp = blk.body.position;
      if (push.axis === 'x') bp.x += d; else if (push.axis === 'y') bp.y += d; else bp.z += d;
    }
    // kill the velocity component driving into the surface
    if (push.axis === 'x' && cl.svx * push.dir > 0) cl.svx = 0;
    else if (push.axis === 'y' && cl.svy * push.dir > 0) cl.svy = 0;
    else if (push.axis === 'z' && cl.svz * push.dir > 0) cl.svz = 0;
  }
  // wrecking-structure hits — a fast tear cracks/shatters what it passes
  // through, throttled per block like the single-block version
  if (hits.length && time !== undefined) {
    const impact = sp * Math.min(2.5, 0.7 + cl.mass / 60);
    for (const h2 of hits) {
      if (time - (h2.blk._heldHitT || -9) > 0.18) {
        h2.blk._heldHitT = time;
        hitBuildingBlock(h2.blk, impact, h2.blk.body ? h2.blk.body.position : h2.blk.pos);
      }
    }
  }
}

// ---------- seismic tear flight ----------
// A released cluster does NOT detonate on let-go — it flies as ONE rigid
// kinematic chunk (shared velocity + manual gravity, members stay
// 'held') until it smacks terrain or structure at speed, then bursts
// into rubble. This is what makes a hurled building read as a wrecking
// ball instead of an instant pile of debris.
const activeTearFlights = [];
const TEAR_FLIGHT_MAX_T = 6;    // failsafe — burst wherever it got to
const TEAR_IMPACT_SPEED = 5;    // m/s closing speed that counts as a smash
const TEAR_MAX_FLIGHTS = 2;     // concurrent hurled tears before force-burst

function launchBuildingCluster(h, boost, dir) {
  const cl = h.cluster;
  if (!cl) return;
  // late-mastery throw scaling — ramps to 2x launch speed by Lv100
  const tm = (typeof tearThrowMult === 'function') ? tearThrowMult() : 1;
  let vx = (cl.svx || 0) * boost * tm;
  let vy = (cl.svy || 0) * boost * tm;
  let vz = (cl.svz || 0) * boost * tm;
  // standing hurl — below the mastery floor, the grip throws the chunk
  // itself: keep your swing direction if you have one, else aim dir
  const minSp = (typeof tearThrowMinSpeed === 'function') ? tearThrowMinSpeed() : 0;
  const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (minSp > 0 && sp < minSp) {
    let dx = vx, dy = vy, dz = vz;
    if (sp < 0.5 && dir) { dx = dir.x; dy = dir.y; dz = dir.z; }
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dl > 0.001) { const k = minSp / dl; vx = dx * k; vy = dy * k; vz = dz * k; }
  }
  const f = {
    blocks: cl.blocks.slice(), mass: cl.mass,
    svx: vx, svy: vy + 1.2, svz: vz,
    t: 0, rec: (h.rec && h.rec.rec) || null,
  };
  activeTearFlights.push(f);
  if (activeTearFlights.length > TEAR_MAX_FLIGHTS) detonateTearFlight(activeTearFlights.shift());
}

// Burst a flying tear into dynamic rubble carrying its impact velocity.
// Cap simultaneous dynamic bodies so hurling an entire 150+ block tower
// explodes into dramatic tumbling slabs + dust instead of spiking Cannon
// with 180+ colliding box bodies on one frame.
const TEAR_DETONATE_DYN_MAX = 36;
function detonateTearFlight(f) {
  const i = activeTearFlights.indexOf(f);
  if (i >= 0) activeTearFlights.splice(i, 1);
  const blocks = f.blocks;
  const n = blocks.length;
  const avail = Math.max(8, Math.min(TEAR_DETONATE_DYN_MAX, BUILDING_RUBBLE.maxActive - activeBuildingRubble));
  const stride = n > avail ? (n / avail) : 1;
  let nextKeep = 0;
  let kept = 0;
  let fxCount = 0;
  const nowMs = performance.now();
  const touchedRecs = new Set();

  for (let idx = 0; idx < n; idx++) {
    const blk = blocks[idx];
    if (!blk || blk.state === 'dead') continue;
    const bb = blk.body;
    const keepDynamic = kept < avail && idx + 1e-6 >= nextKeep;
    if (keepDynamic) {
      nextKeep += stride;
      kept++;
      blk.state = 'dynamic';
      blk.collapse = false;
      blk.rubbleT = nowMs; blk.settleT = 0;
      bb.type = CANNON.Body.DYNAMIC;
      bb.allowSleep = true;
      if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(bb);
      else { bb.sleepSpeedLimit = 0.22; bb.sleepTimeLimit = 0.65; }
      bb.collisionFilterGroup = 1;
      bb.collisionFilterMask = -1;
      bb.mass = blk.mass;
      bb.updateMassProperties();
      bb.wakeUp();
      bb.velocity.set(
        f.svx + (Math.random() - 0.5) * 2.2,
        f.svy + (Math.random() - 0.5) * 2.2,
        f.svz + (Math.random() - 0.5) * 2.2);
      bb.angularVelocity.set((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3);
      if (blk.rec) {
        blk.rec.awakeRubble = (blk.rec.awakeRubble || 0) + 1;
        touchedRecs.add(blk.rec);
      }
      activeBuildingRubble++;
      if (typeof sweepHeavyCrush === 'function') {
        sweepHeavyCrush(bb, blk.hx, blk.hy, blk.hz, {
          mass: blk.mass || 400, isStruct: true, isHeavy: true, falling: f.svy < -0.5, overhead: true,
        });
      }
    } else {
      // Excess interior blocks shatter on impact into throttled debris bursts
      if (fxCount < 10 && bb && bb.position) {
        fxCount++;
        fxDebris(bb.position.x, bb.position.y, bb.position.z, blk.mat === 'rust' ? 0x7d4a33 : 0x8a8578);
      }
      if (blk.rec) touchedRecs.add(blk.rec);
      killBuildingBlock(blk);
    }
  }
  for (const rec of touchedRecs) rec.dirty = true;
  if (typeof audioRubbleCollapse === 'function' && typeof player !== 'undefined' && player && blocks[0] && blocks[0].body) {
    const bp = blocks[0].body.position;
    audioRubbleCollapse(Math.hypot(bp.x - player.pos.x, bp.z - player.pos.z));
  }
}

// Advance every flying tear: rigid kinematic translation, gravity on the
// shared velocity, then impact checks — terrain underside, fast contact
// with any collision box (its own building's leftovers count: smashing
// back into the facade IS an impact), or the timeout failsafe.
function updateTearFlights(dt) {
  if (!activeTearFlights.length) return;
  const g = 20; // a touch under GRAVITY — huge chunks plow through air
  for (let i = activeTearFlights.length - 1; i >= 0; i--) {
    const f = activeTearFlights[i];
    f.t += dt;
    f.svy -= g * dt;
    const sp = Math.sqrt(f.svx * f.svx + f.svy * f.svy + f.svz * f.svz);
    for (const blk of f.blocks) {
      const bb = blk.body;
      bb.velocity.set(f.svx, f.svy, f.svz);
      bb.angularVelocity.set(0, 0, 0);
    }
    // group world AABB + lowest underside in one pass
    const brec = f.rec, c = brec ? Math.abs(brec.cos) : 1, sn = brec ? Math.abs(brec.sin) : 0;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
    let lowY = Infinity, lowX = 0, lowZ = 0;
    for (const blk of f.blocks) {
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
    let impact = f.t > TEAR_FLIGHT_MAX_T ||
                 lowY < heightAt(lowX, lowZ) + 0.05;
    if (!impact && sp > TEAR_IMPACT_SPEED) {
      const pad = 0.15;
      const ex = (x1 - x0) / 2 + pad, ez = (z1 - z0) / 2 + pad;
      const cx = (x0 + x1) * 0.5, cz = (z0 + z1) * 0.5;
      forEachCollisionBox(cx - ex, cx + ex, cz - ez, cz + ez, (a) => {
        if (Math.min(y1 + pad, a.y1) - Math.max(y0 - pad, a.y0) <= 0) return true;
        if (Math.min(x1 + pad, a.maxX) - Math.max(x0 - pad, a.minX) <= 0) return true;
        if (Math.min(z1 + pad, a.maxZ) - Math.max(z0 - pad, a.minZ) <= 0) return true;
        impact = true;
        return false;
      });
    }
    if (impact) detonateTearFlight(f);
  }
}

// A carried block is kinematic, so cannon won't resolve contacts — sweep its
// box against nearby collision boxes and push it out. Fast swings also deal
// impact to intact blocks (wrecking-ball play); gentle carrying doesn't,
// because the hit is gated by held speed and hitBuildingBlock's mass threshold.
function buildingHeldCollide(h, time) {
  if (!h || (h.mass || 10) > 85) return; // Restrict CCD sweeps to <= 85 kg
  const rec = h.rec, b = h.body;
  if (!rec || rec.state !== 'held' || !b) return;
  const p = b.position;
  const brec = rec.rec; // block -> parent building record (holds cos/sin)
  const c = Math.abs(brec.cos), sn = Math.abs(brec.sin);
  const wx = Math.abs(rec.hx * c) + Math.abs(rec.hz * sn) + 0.15;
  const wz = Math.abs(rec.hx * sn) + Math.abs(rec.hz * c) + 0.15;
  const wy = rec.hy + 0.15;
  const hx0 = p.x - wx, hx1 = p.x + wx;
  const hy0 = p.y - wy, hy1 = p.y + wy;
  const hz0 = p.z - wz, hz1 = p.z + wz;
  const ex = wx + 3, ez = wz + 3;
  let push = null, hitBlock = null;
  forEachCollisionBox(p.x - ex, p.x + ex, p.z - ez, p.z + ez, (a) => {
    const ox = Math.min(hx1, a.maxX) - Math.max(hx0, a.minX); if (ox <= 0) return true;
    const oy = Math.min(hy1, a.y1) - Math.max(hy0, a.y0); if (oy <= 0) return true;
    const oz = Math.min(hz1, a.maxZ) - Math.max(hz0, a.minZ); if (oz <= 0) return true;
    let axis = 'x', dist = ox, dir = p.x < (a.minX + a.maxX) * 0.5 ? -1 : 1;
    if (oy < dist) { axis = 'y'; dist = oy; dir = p.y < (a.y0 + a.y1) * 0.5 ? -1 : 1; }
    if (oz < dist) { axis = 'z'; dist = oz; dir = p.z < (a.minZ + a.maxZ) * 0.5 ? -1 : 1; }
    const cand = { axis, dist: dist + 0.03, dir };
    if (!push || cand.dist < push.dist) push = cand;
    if (a.__block && a.__block.state === 'static' && (!hitBlock || dist < hitBlock.dist)) {
      hitBlock = { block: a.__block, dist };
    }
    return true;
  });
  if (push) {
    if (push.axis === 'x') { p.x += push.dir * push.dist; if (b.velocity.x * push.dir > 0) b.velocity.x = 0; }
    else if (push.axis === 'y') { p.y += push.dir * push.dist; if (b.velocity.y * push.dir > 0) b.velocity.y = 0; }
    else { p.z += push.dir * push.dist; if (b.velocity.z * push.dir > 0) b.velocity.z = 0; }
  }
  // wrecking-ball hits: only when swinging fast, and at most ~5 hits/sec
  // per block. Seismic-eligible holds (h.cluster seeded) NEVER wreck
  // here — the held box always overlaps its flush neighbors, so any
  // carry speed would pulp the facade before the grip can grow. The
  // tear itself (buildingClusterCollide) and throw impacts do the
  // breaking once the cluster exists.
  if (hitBlock && time !== undefined && !h.cluster) {
    const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
    if (sp > 4.5 && time - (hitBlock.block._heldHitT || -9) > 0.18) {
      hitBlock.block._heldHitT = time;
      const impact = sp * Math.min(2.5, 0.7 + rec.mass / 60);
      hitBuildingBlock(hitBlock.block, impact, p);
    }
  }
}

// ---------- player collision vs dynamic/held blocks ----------
// Intact blocks already collide via their static AABBs; rubble and carried
// blocks have none, so expose conservative world-AABBs (rotation-aware) for
// the player's analytic collider.
function buildingBlockColliders(px, pz) {
  const out = [];
  for (const rec of buildingRecords) {
    // Fast skip: pristine buildings have zero dynamic/held blocks (their intact
    // blocks already collide via the O(1) spatial collision grid)
    if (rec.dead || rec.liveCount === rec.staticCount) continue;
    if (Math.abs(px - rec.ox) > 48 || Math.abs(pz - rec.oz) > 48) continue;
    for (const block of rec.blocks) {
      if (block.state !== 'dynamic' && block.state !== 'held') continue;
      const p = block.body.position;
      const dx = px - p.x, dz = pz - p.z;
      if (dx * dx + dz * dz > 25) continue; // ~5 m
      _eq.set(block.body.quaternion.x, block.body.quaternion.y, block.body.quaternion.z, block.body.quaternion.w);
      _em.makeRotationFromQuaternion(_eq);
      const e = _em.elements;
      const hx = Math.abs(e[0]) * block.hx + Math.abs(e[4]) * block.hy + Math.abs(e[8]) * block.hz;
      const hy = Math.abs(e[1]) * block.hx + Math.abs(e[5]) * block.hy + Math.abs(e[9]) * block.hz;
      const hz = Math.abs(e[2]) * block.hx + Math.abs(e[6]) * block.hy + Math.abs(e[10]) * block.hz;
      out.push({
        minX: p.x - hx, maxX: p.x + hx,
        minZ: p.z - hz, maxZ: p.z + hz,
        y0: p.y - hy, y1: p.y + hy,
      });
    }
  }
  return out;
}

// ---------- held-object plowing ----------
// TK-held bodies are kinematic, and cannon skips kinematic-vs-sleeping and
// kinematic-vs-kinematic pairs — so without help a carried object ghosts
// through asleep props, hovering drones, enemies, and parked nature.
// Wake nearby sleepers (cannon then knocks them physically) and manually
// plow the kinematic/parked ones.
function heldPlowCollide(h) {
  if (!h) return;
  const b = h.body, p = b ? b.position : null;
  if (!p) return;
  const mass = h.mass || (typeof getImpactBodyMass === 'function' ? getImpactBodyMass(b) : 10);
  const isHeavyHeld = mass > 85 || (typeof isStructuralCrushBody === 'function' && isStructuralCrushBody(b, { mass }));
  const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);

  // Heavy/structural held slabs skip light-prop push-off & 50-dmg cap, and instead crush NPCs & cars directly
  if (isHeavyHeld) {
    if (sp >= 0.6 || b.velocity.y < -0.5) {
      if (typeof sweepHeavyCrush === 'function') {
        const rec = h.rec;
        const hx = (rec && rec.hx) || (rec && rec.halfExtents && rec.halfExtents.x) || (h.dims && h.dims[0] * 0.5) || 1.2;
        const hy = (rec && rec.hy) || (rec && rec.halfExtents && rec.halfExtents.y) || (h.dims && h.dims[1] * 0.5) || 1.2;
        const hz = (rec && rec.hz) || (rec && rec.halfExtents && rec.halfExtents.z) || (h.dims && h.dims[2] * 0.5) || 1.2;
        sweepHeavyCrush(b, hx, hy, hz, {
          mass, isHeavy: true, isStruct: true, falling: b.velocity.y < -0.5, overhead: true,
        });
      }
    }
    return;
  }

  if (sp < 1) return;
  const dirx = b.velocity.x / sp, diry = b.velocity.y / sp, dirz = b.velocity.z / sp;

  // wake sleeping dynamics near the held object — cannon collisions engage
  for (const body of PHYS_WORLD.bodies) {
    if (body.type !== CANNON.Body.DYNAMIC || body.sleepState !== CANNON.Body.SLEEPING || body.mass <= 0) continue;
    if (body === b) continue;
    const bp = body.position;
    const dx = bp.x - p.x, dy = bp.y - p.y, dz = bp.z - p.z;
    if (dx * dx + dy * dy + dz * dz < 16) body.wakeUp();
  }

  // enemies (always kinematic) — speed-driven hit + knockback for light held objects
  if (typeof enemies !== 'undefined' && typeof damageEnemy === 'function') {
    const nowMs = performance.now();
    for (const e of enemies) {
      if (e.dead || e.held) continue;
      const ep = e.body.position;
      if (!isFinite(ep.x + ep.y + ep.z)) continue;
      const dx = ep.x - p.x, dy = ep.y - p.y, dz = ep.z - p.z;
      if (dx * dx + dy * dy + dz * dz > 2.6) continue;
      const impact = sp * mass * 0.35;
      if (impact > 4 && nowMs - (e._plowT || 0) > 350) {
        e._plowT = nowMs;
        damageEnemy(e, Math.min(impact, 50), p);
      }
      const kbs = typeof enemyKbScale === 'function' ? enemyKbScale(e) : 1;
      e.kbx = dirx * (6 + sp * 0.9) * kbs; e.kbz = dirz * (6 + sp * 0.9) * kbs;
      e.vy = Math.max(e.vy || 0, (diry * sp * 0.6 + 2) * kbs);
      e.kbT = 0.9;
      // solid bodies — a light held item can't ghost through an enemy. Push the
      // HELD object out horizontally; its hold-spring slides it around.
      const he = e.body.shapes && e.body.shapes[0] && e.body.shapes[0].halfExtents;
      const er = he ? Math.max(he.x, he.z) * 1.15 : 0.6;
      const hr = (h.rec && h.rec.radius) || 0.45;
      const ox = p.x - ep.x, oz = p.z - ep.z;
      const orr = er + hr, od2 = ox * ox + oz * oz;
      if (od2 < orr * orr && Math.abs(p.y - ep.y) < 2.4) {
        const od = Math.sqrt(od2) || 0.01, push = (orr - od) * 0.9 / od;
        b.position.x += ox * push; b.position.z += oz * push;
      }
    }
  }

  // hovering drones (kinematic until stunned) — startle + fling
  if (typeof drones !== 'undefined' && typeof stunDrone === 'function') {
    for (const d of drones) {
      if (d.mode !== 'hover') continue; // dead/held/stunned handled elsewhere
      const dp = d.body.position;
      const dx = dp.x - p.x, dy = dp.y - p.y, dz = dp.z - p.z;
      const rr = (typeof DRONE !== 'undefined' ? DRONE.radius : 0.6) + 1.2;
      if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
      if (typeof damageDrone === 'function') damageDrone(d, Math.min(30, sp * 2), dp);
      if (d.mode !== 'dead' && d.mode !== 'held' && typeof stunDrone === 'function') {
        stunDrone(d, 1.2); // becomes DYNAMIC — physics carries it from here
        d.body.velocity.x += dirx * (8 + sp);
        d.body.velocity.y += diry * sp + 3;
        d.body.velocity.z += dirz * (8 + sp);
      }
    }
  }

  // parked nature isn't in the physics world — plow it loose toward the hold
  for (const rec of natureRecords) {
    if (rec.dead || rec.bodyAdded || rec.state === 'held') continue;
    const np = rec._body ? rec._body.position : rec.pos;
    const rr = (rec.radius || 1) + 1.3;
    const dx = np.x - p.x, dy = np.y - p.y, dz = np.z - p.z;
    if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
    ensureNatureBody(rec);
    rec.body.type = CANNON.Body.DYNAMIC;
    rec.body.allowSleep = true;
    rec.state = 'dynamic';
    rec.restT = 0;
    rec.body.wakeUp();
    const power = 6 + sp * (0.8 + 60 / (rec.mass + 30));
    rec.body.velocity.x = dirx * power;
    rec.body.velocity.y = diry * power + 3;
    rec.body.velocity.z = dirz * power;
    if (rec.kind === 'tree') {
      rec.body.angularVelocity.x += (Math.random() - 0.5) * 4;
      rec.body.angularVelocity.z += dirx * 2 + (Math.random() - 0.5) * 4;
    }
  }
}

function rayAabbT(ox, oy, oz, dx, dy, dz, b) {
  let t0 = 0, t1 = Infinity;
  // Unrolled 3-axis slab test (zero per-call array allocations)
  if (Math.abs(dx) < 1e-8) { if (ox < b.minX || ox > b.maxX) return -1; }
  else {
    let ta = (b.minX - ox) / dx, tb = (b.maxX - ox) / dx;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  const by0 = b.y0 !== undefined ? b.y0 : b.minY;
  const by1 = b.y1 !== undefined ? b.y1 : b.maxY;
  if (Math.abs(dy) < 1e-8) { if (oy < by0 || oy > by1) return -1; }
  else {
    let ta = (by0 - oy) / dy, tb = (by1 - oy) / dy;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  if (Math.abs(dz) < 1e-8) { if (oz < b.minZ || oz > b.maxZ) return -1; }
  else {
    let ta = (b.minZ - oz) / dz, tb = (b.maxZ - oz) / dz;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  return t0;
}
function buildingRaycast(origin, dir, maxDist) {
  const pad = 6;
  const endX = origin.x + dir.x * maxDist, endZ = origin.z + dir.z * maxDist;
  let best = null;
  forEachCollisionBox(
    Math.min(origin.x, endX) - pad, Math.max(origin.x, endX) + pad,
    Math.min(origin.z, endZ) - pad, Math.max(origin.z, endZ) + pad,
    (a) => {
      const blk = a && a.__block;
      if (!blk || blk.state !== 'static') return true;
      const t = rayAabbT(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, a);
      if (t < 0 || t > maxDist) return true;
      if (!best || t < best.dist) {
        best = { kind: 'building', rec: blk, body: blk.body, dist: t,
                 point: { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t } };
      }
      return true;
    }
  );
  return best;
}

// Dynamic rubble has no static AABB collider, so target it with a cheap
// ray-vs-OBB test over awake/dynamic blocks only (capped, so this stays light).
const _rlo = { x: 0, y: 0, z: 0 }, _rld = { x: 0, y: 0, z: 0 };
function quatRotateVec(qx, qy, qz, qw, vx, vy, vz, out) {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out.x = vx + qw * tx + qy * tz - qz * ty;
  out.y = vy + qw * ty + qz * tx - qx * tz;
  out.z = vz + qw * tz + qx * ty - qy * tx;
}
function rubbleRaycast(origin, dir, maxDist) {
  let bestT = Infinity, bestBlock = null;
  for (const rec of buildingRecords) {
    if (rec.dead || rec.liveCount === rec.staticCount) continue; // no dynamic/held blocks
    for (const block of rec.blocks) {
      if (block.state !== 'dynamic') continue;
      const b = block.body; if (!b || !b.position || !b.quaternion) continue;
      const p = b.position, q = b.quaternion;
      if (!isFinite(p.x + p.y + p.z) || !isFinite(q.x + q.y + q.z + q.w)) continue;
      quatRotateVec(-q.x, -q.y, -q.z, q.w, origin.x - p.x, origin.y - p.y, origin.z - p.z, _rlo);
      quatRotateVec(-q.x, -q.y, -q.z, q.w, dir.x, dir.y, dir.z, _rld);
      if (!isFinite(_rld.x + _rld.y + _rld.z)) continue;
      const box = { minX: -block.hx, maxX: block.hx, minY: -block.hy, maxY: block.hy, minZ: -block.hz, maxZ: block.hz };
      const t = rayAabbT(_rlo.x, _rlo.y, _rlo.z, _rld.x, _rld.y, _rld.z, box);
      if (t > 0.05 && t <= maxDist && t < bestT) { bestT = t; bestBlock = block; }
    }
  }
  if (!bestBlock) return null;
  const t = bestT;
  return { kind: 'building', rec: bestBlock, body: bestBlock.body, dist: t,
           point: { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t } };
}

// ---------- held-prop world collision ----------
function heldLocalHalfExtents(h) {
  if (h.kind === 'building') return { hx: h.rec.hx, hy: h.rec.hy, hz: h.rec.hz };
  const rec = h.rec, def = PROP_TYPES[rec.type];
  const s = rec.type === 'boulder' ? rec.scale : 1;
  return { hx: def.dims[0] * 0.5 * s, hy: def.dims[1] * 0.5 * s, hz: def.dims[2] * 0.5 * s };
}
function heldWorldHalfExtents(h, out) {
  const l = heldLocalHalfExtents(h);
  _eq.set(h.body.quaternion.x, h.body.quaternion.y, h.body.quaternion.z, h.body.quaternion.w);
  _em.makeRotationFromQuaternion(_eq);
  const e = _em.elements;
  out.x = Math.abs(e[0]) * l.hx + Math.abs(e[4]) * l.hy + Math.abs(e[8]) * l.hz;
  out.y = Math.abs(e[1]) * l.hx + Math.abs(e[5]) * l.hy + Math.abs(e[9]) * l.hz;
  out.z = Math.abs(e[2]) * l.hx + Math.abs(e[6]) * l.hy + Math.abs(e[10]) * l.hz;
  return out;
}
const _heldWhScratch = { x: 0, y: 0, z: 0 };
function heldPropCollide(h) {
  const rec = h.rec, b = h.body;
  if (!rec || rec.dead || !b) return;
  const p = b.position;
  const sp = Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
  const wh = _heldWhScratch;
  heldWorldHalfExtents(h, wh);
  wh.x += 0.15; wh.y += 0.15; wh.z += 0.15;
  const hx0 = p.x - wh.x, hx1 = p.x + wh.x;
  const hy0 = p.y - wh.y, hy1 = p.y + wh.y;
  const hz0 = p.z - wh.z, hz1 = p.z + wh.z;
  const ex = wh.x + 3, ez = wh.z + 3;
  let push = null;
  forEachCollisionBox(p.x - ex, p.x + ex, p.z - ez, p.z + ez, (a) => {
    const ox = Math.min(hx1, a.maxX) - Math.max(hx0, a.minX); if (ox <= 0) return true;
    const oy = Math.min(hy1, a.y1) - Math.max(hy0, a.y0); if (oy <= 0) return true;
    const oz = Math.min(hz1, a.maxZ) - Math.max(hz0, a.minZ); if (oz <= 0) return true;
    const blk = a.__block;
    if (blk && blk !== rec && blk.state === 'static' && sp > 3) {
      hitBuildingBlock(blk, (6 + sp * 1.15) * Math.min(2, Math.sqrt(h.mass || 8) / 5), p);
    }
    let axis = 'x', dist = ox, dir = p.x < (a.minX + a.maxX) * 0.5 ? -1 : 1;
    if (oy < dist) { axis = 'y'; dist = oy; dir = p.y < (a.y0 + a.y1) * 0.5 ? -1 : 1; }
    if (oz < dist) { axis = 'z'; dist = oz; dir = p.z < (a.minZ + a.maxZ) * 0.5 ? -1 : 1; }
    const cand = { axis, dist: dist + 0.03, dir };
    if (!push || cand.dist < push.dist) push = cand;
    return true;
  });
  if (push) {
    if (push.axis === 'x') p.x += push.dir * push.dist;
    else if (push.axis === 'y') p.y += push.dir * push.dist;
    else p.z += push.dir * push.dist;
    const v = b.velocity;
    if (push.axis === 'x' && v.x * push.dir > 0) v.x = 0;
    else if (push.axis === 'y' && v.y * push.dir > 0) v.y = 0;
    else if (push.axis === 'z' && v.z * push.dir > 0) v.z = 0;
  }
}

function updateBuildingSupport(rec) {
  rec.dirty = false;
  const blocks = rec.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.state !== 'static' || block.minY <= 0.9) continue;
    // Supports must start below the block; blocks are sorted by minY, so
    // only scan the prefix that can possibly be underneath.
    let lo = 0, hi = blocks.length;
    const limit = block.minY - 0.2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].minY < limit) lo = mid + 1; else hi = mid;
    }
    // Binary support: any block directly beneath within reach props this
    // one up. Underside-area fractions don't work for this block style —
    // wide plates and wall spans are legitimately supported only at their
    // edges by columns, so coverage is always low and a fraction threshold
    // collapses whole floors on any re-scan.
    // 'held' blocks still prop up the structure while carried — removing a
    // piece with TK shouldn't topple everything above it.
    let ok = false;
    for (let j = 0; j < lo; j++) {
      const o = blocks[j];
      if (o === block) continue;
      if (o.state === 'held') {
        // Once a grabbed block has been pulled > 0.75m away from its slot, it no longer props up blocks above!
        const ob = o.body && o.body.position;
        if (o._pulledAway || (ob && o._grabOriginX !== undefined &&
            Math.hypot(ob.x - o._grabOriginX, ob.y - o._grabOriginY, ob.z - o._grabOriginZ) > 0.75)) {
          continue;
        }
      } else if (o.state !== 'static') {
        continue;
      }
      if (o.maxY > block.minY + 0.9 || o.maxY < block.minY - 1.0) continue;
      const ox = Math.min(block.maxX, o.maxX) - Math.max(block.minX, o.minX);
      const oz = Math.min(block.maxZ, o.maxZ) - Math.max(block.minZ, o.minZ);
      if (ox > 0.4 && oz > 0.4) { ok = true; break; }
    }
    if (!ok) {
      activateBuildingBlock(block, 0, -0.2, 0, 0);
      if (typeof audioRubbleCollapse === 'function' && typeof player !== 'undefined' && player) {
        const bp = block.body ? block.body.position : block.pos;
        audioRubbleCollapse(Math.hypot((bp.x || 0) - player.pos.x, (bp.z || 0) - player.pos.z));
      }
    }
  }
}

let _bldgFxBudget = 8;
function breakBuildingBlock(block) {
  if (block.state === 'dead') return;
  const p = block.body ? block.body.position : block.pos;
  if (_bldgFxBudget > 0) {
    _bldgFxBudget--;
    fxDebris(p.x, p.y, p.z, block.mat === 'rust' ? 0x7d4a33 : 0x8a8578);
    audioBreak();
    if (typeof audioRubbleCollapse === 'function' && typeof player !== 'undefined' && player) {
      audioRubbleCollapse(Math.hypot(p.x - player.pos.x, p.z - player.pos.z));
    }
  }
  addResource(block.mat === 'rust' ? 'tech' : 'stone', 1);
  awardTkXp(4 + block.mass * 0.02);
  killBuildingBlock(block);
}

function killBuildingBlock(block) {
  if (block.state === 'dead') return;
  const wasStatic = block.state === 'static';
  block.state = 'dead';
  const bp = block.body ? block.body.position : block.pos;
  if (bp && typeof wakeNearbyDynamicBodies === 'function') {
    wakeNearbyDynamicBodies(bp.x, bp.y, bp.z, Math.max(block.hx, block.hy, block.hz) * 2.5 + 3.2, block.body);
  }
  if (typeof occupationBlockDestroyed === 'function') occupationBlockDestroyed(block);
  if (wasStatic) blockLeavingStatic(block);
  if (block.bodyInWorld) {
    pendingBodyRemovals.push(block.body);
    block.bodyInWorld = false;
  }
  freeBuildingSlot(block);
  block.rec.liveCount--;
  block.rec.dirty = true;
}

// Lowest world-space corner of the oriented physics box. Rubble can settle
// on its side or edge, so restH (the upright half-height) is not enough to
// keep the analytic terrain clamp from burying tipped blocks.
function buildingBlockSupportOffset(block) {
  const b = block.body, q = b && b.quaternion;
  if (!q || !isFinite(q.x + q.y + q.z + q.w)) return block.restH;
  let minY = Infinity;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    _blockLocal.x = sx * block.hx;
    _blockLocal.y = sy * block.hy;
    _blockLocal.z = sz * block.hz;
    quatRotateVec(q.x, q.y, q.z, q.w, _blockLocal.x, _blockLocal.y, _blockLocal.z, _blockWorld);
    if (_blockWorld.y < minY) minY = _blockWorld.y;
  }
  return isFinite(minY) ? Math.max(0, -minY) : block.restH;
}

function updateBuildings(dt) {
  _bldgFxBudget = 8;
  // Post-step corpse removal — see killBuildingBlock
  if (pendingBodyRemovals.length) {
    for (const b of pendingBodyRemovals) { try { PHYS_WORLD.removeBody(b); } catch (_) {} }
    pendingBodyRemovals.length = 0;
  }
  drainCompoundDrops();
  // Compound -> per-block bodies, a few per frame so first damage
  // never hitches. The compound stays until the last live block has
  // its own body, then it's removed — dead blocks never needed one.
  if (pendingMaterialize.length) {
    for (let i = pendingMaterialize.length - 1; i >= 0; i--) {
      const rec = pendingMaterialize[i];
      let n = 0;
      for (const block of rec.blocks) {
        if (block.state === 'dead' || block.bodyInWorld) continue;
        blockPhysicsReady(block);
        // coverage transfers block-by-block — never double-covered
        compoundDropShape(rec, block);
        if (++n >= BUILDING_MAT_PER_FRAME) break;
      }
      let pending = false;
      for (const block of rec.blocks) {
        if (block.state !== 'dead' && !block.bodyInWorld) { pending = true; break; }
      }
      if (!pending) {
        pendingMaterialize.splice(i, 1);
        rec.materializing = false;
        if (rec.compoundBodies.length) {
          for (const cb of rec.compoundBodies) { try { PHYS_WORLD.removeBody(cb); } catch (_) {} }
          rec.compoundBodies = [];
        }
      }
    }
  }
  // Recount awake rubble before applying queued activations so settled
  // blocks free cap space automatically as cannon puts them to sleep.
  // liveCount - staticCount is exactly the number of live dynamic/held
  // blocks — a rec where they're equal has no rubble, so the per-block
  // scan is skipped (the common case: ~all buildings are untouched).
  activeBuildingRubble = 0;
  activeCollapseRubble = 0;
  for (const rec of buildingRecords) {
    rec.awakeRubble = 0;
    rec.collapseAwake = 0;
    if (rec.liveCount === rec.staticCount) continue;
    for (const block of rec.blocks) {
      if (block.state === 'dynamic' && block.body.sleepState !== CANNON.Body.SLEEPING) {
        rec.awakeRubble++;
        activeBuildingRubble++;
        if (block.collapse) { rec.collapseAwake++; activeCollapseRubble++; }
      }
    }
  }
  if (pendingBuildingHits.length) {
    const hits = pendingBuildingHits.splice(0, pendingBuildingHits.length);
    for (const h of hits) activateBuildingBlock(h.block, h.dx, h.dy, h.dz, h.speed);
  }
  let rubbleDespawns = 0;
  const nowMs = performance.now();
  const MAX_LOOSE_BUILDING_BLOCKS = 84;
  const LOOSE_FADE_DUR = 0.85;
  const allLooseBlocks = [];

  for (const rec of buildingRecords) {
    if (rec.dead) continue;
    if (rec.liveCount <= 0) { rec.dead = true; continue; }
    if (rec.dirty) updateBuildingSupport(rec);
    // no dynamic/held/fading blocks -> nothing per-block to do this frame
    if (rec.liveCount === rec.staticCount) continue;
    for (const block of rec.blocks) {
      if (block.state === 'held') {
        const bp = block.body && block.body.position;
        if (!block._pulledAway && bp && block._grabOriginX !== undefined &&
            Math.hypot(bp.x - block._grabOriginX, bp.y - block._grabOriginY, bp.z - block._grabOriginZ) > 0.75) {
          block._pulledAway = true;
          rec.dirty = true;
        }
        writeBuildingBlockMatrix(block);
        continue;
      }
      if (block.state === 'fading') {
        block.fadeT = (block.fadeT || 0) + dt;
        const frac = Math.min(1, block.fadeT / LOOSE_FADE_DUR);
        if (frac >= 1) {
          killBuildingBlock(block);
        } else {
          block.fadeScale = Math.max(0.03, 1 - frac * 0.97);
          writeBuildingBlockMatrix(block);
        }
        continue;
      }
      if (block.state !== 'dynamic') continue;
      const b = block.body;
      const p = b.position;
      const sleeping = b.sleepState === CANNON.Body.SLEEPING;
      if (!sleeping) {
        // NaN body — a poisoned block can't be trusted; break it cleanly
        // rather than letting NaN matrices/AABBs leak into queries
        if (!isFinite(p.x + p.y + p.z + b.velocity.x + b.velocity.y + b.velocity.z)) {
          breakBuildingBlock(block);
          continue;
        }
        writeBuildingBlockMatrix(block);
        if (typeof sweepHeavyCrush === 'function') {
          sweepHeavyCrush(b, block.hx, block.hy, block.hz, {
            mass: block.mass || 400, isStruct: true, isHeavy: true, falling: b.velocity.y < -0.5,
          });
        }
        const groundY = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : heightAt(p.x, p.z);
        if (typeof settleDynamicBodyOnGround === 'function') {
          const gRes = settleDynamicBodyOnGround(b, groundY, dt);
          if (gRes.impact > block.breakImpact) { breakBuildingBlock(block); continue; }
          if (gRes.slept) writeBuildingBlockMatrix(block);
        } else {
          const floor = groundY + buildingBlockSupportOffset(block);
          if (p.y < floor) {
            const impact = -b.velocity.y;
            p.y = floor;
            if (b.velocity.y < 0) {
              if (impact > block.breakImpact) { breakBuildingBlock(block); continue; }
              b.velocity.y = impact > 2.8 ? impact * 0.1 : 0;
            }
            if (p.y <= floor + 0.08) {
              b.velocity.x *= 0.84; b.velocity.z *= 0.84;
              b.angularVelocity.x *= 0.72; b.angularVelocity.y *= 0.72; b.angularVelocity.z *= 0.72;
              const gsp2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
              const gav2 = b.angularVelocity.x * b.angularVelocity.x + b.angularVelocity.y * b.angularVelocity.y + b.angularVelocity.z * b.angularVelocity.z;
              if (b.allowSleep && gsp2 < 0.05 && gav2 < 0.08) {
                b.velocity.set(0, 0, 0);
                b.angularVelocity.set(0, 0, 0);
                b.sleep();
              }
            }
          }
        }
      }
      const sp2 = sleeping ? 0 : (b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z);
      const av2 = sleeping ? 0 : (b.angularVelocity.x * b.angularVelocity.x + b.angularVelocity.y * b.angularVelocity.y + b.angularVelocity.z * b.angularVelocity.z);
      const settled = sleeping || (sp2 < 0.12 && av2 < 0.25);
      block.settleT = settled ? (block.settleT || 0) + dt : 0;
      const age = (nowMs - (block.rubbleT || nowMs)) / 1000;
      const pd = typeof distToPlayer === 'function' ? distToPlayer(p.x, p.y, p.z) : 0;
      const staleFar = age > BUILDING_RUBBLE_TTL.farAge && pd > BUILDING_RUBBLE_TTL.farDist;
      const staleAway = age > BUILDING_RUBBLE_TTL.minAge && pd > BUILDING_RUBBLE_TTL.dist;
      if (block.settleT > BUILDING_RUBBLE_TTL.settle && (staleFar || staleAway) && rubbleDespawns < BUILDING_RUBBLE_TTL.perFrame) {
        rubbleDespawns++; killBuildingBlock(block); continue;
      }
      if (p.y < -70 || pd > 650) { killBuildingBlock(block); continue; }
      allLooseBlocks.push(block);
    }
    if (rec.liveCount <= 0) rec.dead = true;
  }

  // Cap total active loose building rubble even when demolishing multiple buildings nearby:
  // smoothly shrink/fade out the oldest settled loose blocks while waking neighbors above them.
  if (allLooseBlocks.length > MAX_LOOSE_BUILDING_BLOCKS) {
    allLooseBlocks.sort((a, b) => (a.rubbleT || 0) - (b.rubbleT || 0));
    let over = allLooseBlocks.length - MAX_LOOSE_BUILDING_BLOCKS;
    for (let i = 0; i < allLooseBlocks.length && over > 0; i++) {
      const blk = allLooseBlocks[i];
      if (!blk || blk.state !== 'dynamic') continue;
      if ((blk.settleT || 0) < 0.35 && over <= 16) continue;
      blk.state = 'fading';
      blk.fadeT = 0;
      blk.fadeScale = 1.0;
      if (blk.body && blk.body.position && typeof wakeNearbyDynamicBodies === 'function') {
        const bp = blk.body.position;
        wakeNearbyDynamicBodies(bp.x, bp.y, bp.z, Math.max(blk.hx, blk.hy, blk.hz) * 2.5 + 3.2, blk.body);
      }
      if (blk.bodyInWorld) {
        pendingBodyRemovals.push(blk.body);
        blk.bodyInWorld = false;
      }
      over--;
    }
  }
}

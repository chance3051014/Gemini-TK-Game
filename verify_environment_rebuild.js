// Headless verification for the environment rebuild:
//   1. Hollow modular buildings (zero solid interior cores, zero spontaneous collapse,
//      pool headroom, flush seated plinths)
//   2. Logical street-face orientation & zero storefront clipping (fronts & corners only,
//      snapped outside exterior surface normal, clamped inside wall bounds)
//   3. 3D streets, non-overlapping intersections, raised beveled curbs & beveled sidewalk slabs
//   4. Triplanar + normal-map material pipeline routing for buildings, roads, curbs & sidewalks
// Run: node verify_environment_rebuild.js  (auto-discovered by check.js)
const fs = require('fs');
const vm = require('vm');
const stub = require('./verify_stub.js');

stub.installDom();
stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/world.js',
  'js/material_pipeline.js',
]);

vm.runInThisContext(`
  const siteRecords = [];
  const natureRecords = [];
  function fxSparks(){} function fxDebris(){} function fxImpact(){}
  function audioBreak(){} function audioDenied(){}
  function addResource(){} function awardTkXp(){}
  function uiToast(){}
  function distToPlayer(){ return 0; }
  function seismicCap(){ return 9999; }
  function addLamp(){ return { visible: true }; }
  function makeNatureRecord(){}
  function charMat(o){ return new THREE.MeshStandardMaterial({ color: (o && o.base) || 0x888888 }); }
  function buildParkedCar(){ return new THREE.Group(); }
  function tryAttachHumanoidGLB(){}
  function charGLBSetAnim(){}
  function phDecorSwap(){}
  function skyTexture(){ return new THREE.CanvasTexture(document.createElement('canvas')); }
`);

stub.loadScripts([
  'js/environment.js',
  'js/env_buildings.js',
  'js/brutalist_buildings.js',
  'js/settlement.js',
]);

let fail = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) fail++;
};

scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
PHYS_WORLD.broadphase = new CANNON.GridBroadphase(
  new CANNON.Vec3(-1760, -50, -1760), new CANNON.Vec3(1760, 200, 1760), 340, 3, 340);
const _addBody = PHYS_WORLD.addBody.bind(PHYS_WORLD);
PHYS_WORLD.addBody = function (b) {
  if (!b.shape && b.shapes && b.shapes.length) b.shape = b.shapes[0];
  return _addBody(b);
};
STATIC_AABBS.length = 0;

// =========================================================================
// 1. HOLLOW MODULAR BUILDINGS + STRUCTURAL STABILITY + POOL BUDGET
// =========================================================================
const cityBldgs = BUILDINGS.filter(b => b.style === 'city');
check(cityBldgs.length >= 80, `city buildings present: ${cityBldgs.length}`);

let hollowFailures = 0;
let plinthFailures = 0;
let frontCount = 0;
let cornerCount = 0;
let rearStorefrontLeaks = 0;

for (const b of cityBldgs) {
  const sf = buildingStreetFaces(b);
  if (sf.primary) frontCount++;
  if (sf.secondary) cornerCount++;
  if (b.rear && (sf.primary || sf.secondary)) rearStorefrontLeaks++;

  const specs = buildingSpecs(b);
  const hx = b.w * 0.5, hz = b.d * 0.5;
  // Base plinth must reach local y <= 0.05 (seated flush into BUILDING_BASE_BURY)
  let minLocalY = Infinity;
  for (const s of specs) {
    const bot = s.y - s.h * 0.5;
    if (bot < minLocalY) minLocalY = bot;
  }
  if (minLocalY > 0.05) plinthFailures++;

  // Hollow check: any interior slab block (width > b.w*0.5 && depth > b.d*0.5)
  // must ONLY exist as ground floor slab (y < 0.7), setback terrace, or roof deck (y >= b.h - 0.6).
  // Intermediate regular stories must be hollow exterior shells!
  for (const s of specs) {
    const isInteriorFill = s.w > b.w * 0.45 && s.d > b.d * 0.45 && Math.abs(s.x) < 0.5 && Math.abs(s.z) < 0.5;
    if (!isInteriorFill) continue;
    const isGroundSlab = s.y < 0.7;
    const isRoofSlab = s.y > b.h - 0.8;
    const isSetbackDeck = s.h <= 0.35; // thin terrace deck at setback step
    if (!isGroundSlab && !isRoofSlab && !isSetbackDeck) {
      hollowFailures++;
    }
  }
}

check(hollowFailures === 0, `all city buildings have hollow upper shells (violations: ${hollowFailures})`);
check(plinthFailures === 0, `all city buildings seat flush onto ground via plinth (violations: ${plinthFailures})`);
check(frontCount >= 40, `street-facing front buildings detected across road grid: ${frontCount}`);
check(cornerCount >= 4, `corner lots with dual street frontage detected: ${cornerCount}`);
check(rearStorefrontLeaks === 0, `rear-rank infill buildings have zero storefronts (leaks: ${rearStorefrontLeaks})`);

// Generate all buildings & check pool headroom + zero spontaneous structural collapse
queueBuildingGeneration();
let guard = 0;
while (pendingBuildings.length && guard++ < 200000) pumpBuildingQueue();
check(guard < 200000, 'all building records generated');
check(!allocBuildingSlot._warned, 'zero building instanced pool overflows');

// Log pool utilization & check headroom (both chunk cell pools and active fallback pools)
for (const [k, p] of Object.entries(buildingPools)) {
  const cap = p.mesh.count + p.free.length;
  check(p.free.length > 0, `active pool ${k} has headroom (used ${p.mesh.count} / ${cap})`);
}

// Run updateBuildingSupport on ALL pristine city buildings to verify ZERO blocks
// accidentally topple due to insufficient vertical support overlap
let collapsedOnPristine = 0;
const cityKey = new Set(cityBldgs.map(b => `${b.x},${b.z}`));
const sampleRecs = buildingRecords.filter(r => cityKey.has(`${r.ox},${r.oz}`));
for (const rec of sampleRecs) {
  updateBuildingSupport(rec);
  const dropped = rec.blocks.filter(bl => bl.state === 'dynamic');
  if (dropped.length > 0) {
    collapsedOnPristine += dropped.length;
    console.log('  dropped:', rec.ox, rec.oz, dropped.map(d => ({ mat: d.mat, w: +(d.spec ? d.spec.w : d.hx * 2).toFixed(2), h: +(d.spec ? d.spec.h : d.hy * 2).toFixed(2), d: +(d.spec ? d.spec.d : d.hz * 2).toFixed(2), minY: +d.minY.toFixed(2) })));
  }
}
check(sampleRecs.length === cityBldgs.length && collapsedOnPristine === 0,
  `zero spontaneous collapses across all ${sampleRecs.length} pristine hollow city buildings (dropped: ${collapsedOnPristine})`);

// =========================================================================
// 2. 3D STREETS, NON-OVERLAPPING INTERSECTIONS, BEVELED CURBS & SIDEWALKS
// =========================================================================
buildPath();
check(roadIntersections.length >= 6, `road intersections discovered & clipped: ${roadIntersections.length}`);
check(sidewalkRects.length >= 20, `sidewalk slab regions registered: ${sidewalkRects.length}`);

// Verify physical elevation hierarchy
check(WALK_TOP_Y > ROAD_CROWN_Y + 0.10, `sidewalks physically raised above road (${WALK_TOP_Y}m > ${ROAD_CROWN_Y}m)`);
check(CURB_TOP_Y >= WALK_TOP_Y, `curb lip stands proud/flush with sidewalk (${CURB_TOP_Y}m >= ${WALK_TOP_Y}m)`);

// Verify sidewalkLiftAt returns raised elevation on downtown sidewalk and 0 on road centerline
const swWest = sidewalkRects.find(r => r.z0 <= 480 && r.z1 >= 480 && r.x1 < 200);
const testX = swWest ? (swWest.x0 + swWest.x1) * 0.5 : 191.5;
const liftSidewalk = sidewalkLiftAt(testX, 480); // arterial west sidewalk
const liftRoad = sidewalkLiftAt(200, 480);       // arterial road centerline
check(liftSidewalk === WALK_TOP_Y, `sidewalkLiftAt returns WALK_TOP_Y on sidewalk (${liftSidewalk})`);
check(liftRoad === 0, `sidewalkLiftAt returns 0 on road asphalt (${liftRoad})`);

// Verify merged static road chunks + frustum-culled chunked 3D beveled curb & sidewalk meshes
const mergedRoads = pathMeshes.filter(m => m.isMesh && !m.isInstancedMesh && m.userData && m.userData.isMergedRoad);
check(mergedRoads.length >= 4 && mergedRoads.length <= 32,
  `static road ribbons & intersections merged into frustum-culled chunks (${mergedRoads.length} draw calls)`);

const instMeshes = pathMeshes.filter(m => m.isInstancedMesh);
const curbInsts = instMeshes.filter(m => m.material && m.material.userData && m.material.userData.matKey === 'settleCurb');
const slabInsts = instMeshes.filter(m => m.material && m.material.userData && m.material.userData.matKey === 'settleWalkSlab');
const jointInsts = instMeshes.filter(m => m.material && m.material.userData && m.material.userData.matKey === 'settleWalkJoint');
const curbTotal = curbInsts.reduce((n, m) => n + m.count, 0);
const slabTotal = slabInsts.reduce((n, m) => n + m.count, 0);
const jointTotal = jointInsts.reduce((n, m) => n + m.count, 0);
check(curbInsts.length >= 4 && curbTotal > 200,
  `chunked frustum-culled 3D beveled curbs built (${curbTotal} stones across ${curbInsts.length} chunks)`);
check(slabInsts.length >= 4 && slabTotal > 500,
  `chunked frustum-culled 3D beveled sidewalk slabs built (${slabTotal} slabs across ${slabInsts.length} chunks)`);
check(jointInsts.length >= 4 && jointTotal > 50,
  `chunked recessed dark sidewalk joint bedding built (${jointTotal} strips across ${jointInsts.length} chunks)`);
check(curbInsts.every(m => m.frustumCulled && m.boundingSphere) && slabInsts.every(m => m.frustumCulled && m.boundingSphere),
  'all curb & sidewalk chunks have frustum culling + tight bounding spheres');
check(curbInsts[0] && curbInsts[0].geometry.attributes.position.count > 36,
  `curb geometry is true 3D beveled mesh (verts: ${curbInsts[0] ? curbInsts[0].geometry.attributes.position.count : 0})`);
check(slabInsts[0] && slabInsts[0].geometry.attributes.position.count > 36,
  `sidewalk slab geometry is true 3D beveled mesh (verts: ${slabInsts[0] ? slabInsts[0].geometry.attributes.position.count : 0})`);

// Verify distance-culled buildingHitMeshes returns far fewer meshes than full-world scan
const allHitMeshes = buildingHitMeshes();
const nearHitMeshes = buildingHitMeshes({ x: 200, y: 12, z: 500 }, 22);
check(nearHitMeshes.length > 0 && nearHitMeshes.length < allHitMeshes.length * 0.4,
  `buildingHitMeshes distance-culls TK raycast (${nearHitMeshes.length} nearby vs ${allHitMeshes.length} total)`);

// Verify flat painted walkJointTexture is retired from settlement.js
const settleSrc = fs.readFileSync('js/settlement.js', 'utf8');
check(!/function walkJointTexture\s*\(/.test(settleSrc), 'retired flat painted walkJointTexture()');

// =========================================================================
// 3. STOREFRONTS: STREET-FACING ONLY, ZERO WALL CLIPPING, ZERO OVERHANG
// =========================================================================
buildBuildingStorefronts();
check(storefrontRecords.length >= 6, `building-anchored storefronts placed: ${storefrontRecords.length}`);

let clipErr = 0, overhangErr = 0, wrongFaceErr = 0, bladeErr = 0, cornerStorefronts = 0;
for (const sf of storefrontRecords) {
  if (sf.isCornerSecondary) cornerStorefronts++;
  // Must be on a valid street face of its building
  const bsf = buildingStreetFaces(sf.building);
  if (!bsf.faces[sf.faceKey]) wrongFaceErr++;
  // Zero clipping into wall plane along outward normal
  if (sf.signMinZ < 0.005 || sf.awnMinZ < 0.02) clipErr++;
  // Strictly inside wall bounds (inside corner pilasters)
  if (sf.signW > sf.clearSpan + 0.01 || sf.awnW > sf.clearSpan + 0.01) overhangErr++;
  // Blade sign strictly inside wall bounds
  if (sf.hasBlade && (sf.bladeU == null || sf.bladeU + 0.10 > sf.clearSpan * 0.5)) bladeErr++;
}
check(wrongFaceErr === 0, `100% of storefronts sit on valid street-facing/corner facades (errors: ${wrongFaceErr})`);
check(clipErr === 0, `100% of storefront signs & awnings snap outside exterior wall normal (clips: ${clipErr})`);
check(overhangErr === 0, `100% of storefront signs & awnings clamp cleanly inside wall bounds (overhangs: ${overhangErr})`);
check(bladeErr === 0, `100% of blade signs stay strictly inside wall bounds (errors: ${bladeErr})`);
check(cornerStorefronts >= 1, `corner lots receive secondary street storefronts (${cornerStorefronts})`);

// =========================================================================
// 4. MATERIAL PIPELINE INTEGRATION (TRIPLANAR + NORMAL MAPS)
// =========================================================================
const envMats = [
  ['MAT_ROAD', MAT_ROAD()],
  ['MAT_CURB', MAT_CURB()],
  ['MAT_WALK_SLAB', MAT_WALK_SLAB()],
  ['MAT_ASPHALT', MAT_ASPHALT()],
  ['MAT_PAVER', MAT_PAVER()],
  ['buildingStone', buildingPools.buildingStone.mesh.material],
  ['buildingConcrete', buildingPools.buildingConcrete.mesh.material],
  ['buildingBrick', buildingPools.buildingBrick.mesh.material],
  ['buildingRust', buildingPools.buildingRust.mesh.material],
];
for (const [name, m] of envMats) {
  const ok = !!(m && m.userData && m.userData.triplanarApplied && m.normalMap);
  check(ok, `${name} routed through triplanar + normal-map material pipeline`);
}

console.log(fail === 0 ? 'ALL CHECKS PASSED' : `${fail} CHECK(S) FAILED`);
process.exit(fail ? 1 : 0);

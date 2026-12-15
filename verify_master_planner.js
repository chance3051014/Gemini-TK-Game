// Headless verification for the Master Planner Urban Architecture:
//   1. Strict global pre-execution order: terrain -> zoning -> roads -> parcels BEFORE geometry
//   2. Continuous global terrain (planar y=0 urban plateau + smooth transition into foothills)
//   3. Global zoning, density & circulation evaluation (arterials, collectors, 30-deg diagonals, civic plaza)
//   4. Planar non-intersecting road network & sidewalk graph (zero mesh overlaps)
//   5. Strict frontage-aligned parcel subdivision with mandatory front/side/rear setback buffers
//   6. Clean low-draw-call geometry instantiation + full active game-loop runtime verification
// Run: node verify_master_planner.js

const vm = require('vm');
const stub = require('./verify_stub.js');

stub.installDom();
global.document.querySelectorAll = () => [];

global.AudioContext = global.webkitAudioContext = function () {
  return {
    state: 'suspended',
    currentTime: 0,
    destination: {},
    resume() { return Promise.resolve(); },
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; },
    createOscillator() { return { type: 'sine', frequency: { value: 440, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }; },
    createBiquadFilter() { return { type: 'lowpass', frequency: { value: 800, setValueAtTime() {} }, Q: { value: 1 }, connect() {} }; },
    createBuffer(ch, len) { return { getChannelData() { return new Float32Array(len); } }; },
    createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; },
  };
};

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'lib/GLTFLoader.js',
  'lib/SkeletonUtils.js',
  'js/config.js',
  'js/noise.js',
  'js/master_planner.js',
  'js/world.js',
  'js/structural_assemblies.js',
  'js/master_planner_builder.js',
  'js/material_pipeline.js',
  'js/characters.js',
  'js/vehicles.js',
  'js/lighting.js',
  'js/props.js',
  'js/environment.js',
  'js/env_nature.js',
  'js/env_sites.js',
  'js/env_buildings.js',
  'js/brutalist_buildings.js',
  'js/env_forces.js',
  'js/env_kinematic.js',
  'js/drones.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/player.js',
  'js/tk.js',
  'js/inventory.js',
  'js/progression.js',
  'js/fx.js',
  'js/dmgnums.js',
  'js/audio.js',
  'js/ui.js',
  'js/phprops.js',
  'js/settlement.js',
  'js/world_dressing.js',
  'js/shop.js',
  'js/skills.js',
  'js/camp.js',
  'js/intro.js',
  'js/icegiant.js',
  'js/story.js',
  'js/occupation.js',
]);

let fail = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) fail++;
};

// Setup headless Three.js scene & Cannon.js physics world
vm.runInThisContext(`
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9ab0c4);
  scene.fog = new THREE.Fog(0x9ab0c4, 55, 1180);
  camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.1, 1400);
  hemiLight = new THREE.HemisphereLight(0xcfe4ff, 0x3b4439, 0.65);
  sunLight = new THREE.DirectionalLight(0xfff1d6, 1.5);
  sunTarget = new THREE.Object3D();
  sunLight.target = sunTarget;
  scene.add(hemiLight, sunLight, sunTarget);
  renderer = {
    domElement: document.createElement('canvas'),
    shadowMap: { enabled: true, needsUpdate: false },
    capabilities: { getMaxAnisotropy: () => 4, isWebGL2: true },
    toneMappingExposure: 1,
    toneMapping: THREE.ACESFilmicToneMapping,
    outputEncoding: THREE.sRGBEncoding,
    autoClear: true,
    xr: { enabled: false },
    setSize() {},
    setPixelRatio() {},
    render() {},
    compile() {},
    getRenderTarget() { return null; },
    setRenderTarget() {},
    getClearColor(c) { return c || new THREE.Color(); },
    getClearAlpha() { return 1; },
    getActiveCubeFace() { return 0; },
    getActiveMipmapLevel() { return 0; },
    clear() {},
    setClearColor() {},
  };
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
`);

// 1. Continuous Global Terrain Verification
const urbanFlat = [[0, 0], [180, 180], [-180, -180], [200, -180], [-210, 0]].every(([x, z]) => heightAt(x, z) === 0);
check(urbanFlat, 'continuous terrain forms an exact y=0 planar urban datum across the city plateau');
const hMid = heightAt(520, 420);
const hFar = heightAt(1050, -820);
const maxSlope = Math.max(
  Math.hypot(heightGrad(350, 0).x, heightGrad(350, 0).z),
  Math.hypot(heightGrad(500, 300).x, heightGrad(500, 300).z)
);
check(hMid >= 0 && hFar > 4 && maxSlope < 0.35,
  `continuous peripheral topography transitions smoothly into foothills (hMid=${hMid.toFixed(1)}m, hFar=${hFar.toFixed(1)}m, maxSlope=${maxSlope.toFixed(3)})`);

// 2. Global Evaluation BEFORE Geometry Instantiation
const childrenBeforePlan = scene.children.length;
const plan = MASTER_PLANNER.evaluateGlobalPlan({ force: true });
check(scene.children.length === childrenBeforePlan,
  'MASTER_PLANNER evaluated the entire urban plan globally BEFORE instantiating any scene geometry');
check(plan.stagesCompleted.join('>') === 'terrain>zoning>roads>parcels',
  `strict global pre-execution stage order: ${plan.stagesCompleted.join(' -> ')}`);

// 3. Zoning, Density & Circulation Evaluation
check(plan.circulation.arterialCount === 6 && plan.circulation.collectorCount === 4 && plan.circulation.diagonalCount === 2,
  `circulation hierarchy evaluated (${plan.circulation.arterialCount} arterials, ${plan.circulation.collectorCount} collectors, ${plan.circulation.diagonalCount} 30-deg diagonals)`);
check(plan.blocks.length === 16 && plan.plazas.length === 1,
  `global block zoning (${plan.blocks.length} superblocks) & Central Civic Plaza (${plan.plazas.length}) established`);

// 4. Planar Non-Intersecting Road Network & Sidewalk Graph
const preAudit = MASTER_PLANNER.audit();
check(preAudit.intersectionsCount >= 20, `planar orthogonal intersections resolved: ${preAudit.intersectionsCount}`);
check(preAudit.roadSegmentsCount >= 30, `clipped non-overlapping road segments: ${preAudit.roadSegmentsCount}`);
check(preAudit.sidewalkSpansCount >= 60, `clipped non-overlapping sidewalk spans: ${preAudit.sidewalkSpansCount}`);
check(preAudit.roadMeshOverlaps === 0, `zero overlapping road meshes (${preAudit.roadMeshOverlaps})`);
check(preAudit.sidewalkRoadOverlaps === 0, `zero sidewalk-road overlaps (${preAudit.sidewalkRoadOverlaps})`);

// 5. Strict Frontage-Aligned Parcel Subdivision & Setback Buffers
check(preAudit.parcelsCount >= 60, `frontage-aligned parcels subdivided: ${preAudit.parcelsCount}`);
const diagParcels = plan.parcels.filter(p => p.building && p.building.diagonalParcel);
check(diagParcels.length >= 4, `30-degree diagonal frontage parcels subdivided: ${diagParcels.length}`);
check(preAudit.parcelOverlaps === 0, `zero parcel-to-parcel overlaps (${preAudit.parcelOverlaps})`);
check(preAudit.parcelRoadOverlaps === 0, `zero parcel-to-road/sidewalk overlaps (${preAudit.parcelRoadOverlaps})`);
check(preAudit.buildingOverlaps === 0, `zero building-to-building overlaps (${preAudit.buildingOverlaps})`);
check(preAudit.buildingRoadOverlaps === 0, `zero building-to-road/sidewalk overlaps (${preAudit.buildingRoadOverlaps})`);
check(preAudit.frontageAlignmentViolations === 0, `zero frontage tangent-normal alignment violations (${preAudit.frontageAlignmentViolations})`);
check(preAudit.setbackViolations === 0, `zero front/side/rear setback buffer violations (${preAudit.setbackViolations})`);

// Verify density gradient: civic_core mean height > low_density_edge mean height
const coreParcels = plan.parcels.filter(p => p.zone === 'civic_core');
const edgeParcels = plan.parcels.filter(p => p.zone === 'low_density_edge');
const avgH = arr => arr.reduce((s, p) => s + p.building.h, 0) / Math.max(1, arr.length);
check(coreParcels.length > 0 && edgeParcels.length > 0 && avgH(coreParcels) > avgH(edgeParcels) + 5,
  `zoning density gradient verified (civic_core avg=${avgH(coreParcels).toFixed(1)}m vs low_density_edge avg=${avgH(edgeParcels).toFixed(1)}m, zones=${JSON.stringify(preAudit.zoneCounts)})`);

// Verify spawn point lies unobstructed on the Central Civic Plaza
const spawnSurf = MASTER_PLANNER.surfaceAt(SPAWN.x, SPAWN.z);
check(spawnSurf.type === 'plaza' && !MASTER_PLANNER.isInsideBuildingOBB(SPAWN.x, SPAWN.z, 1.0),
  `spawn (${SPAWN.x}, ${SPAWN.z}) sits unobstructed on Central Civic Plaza (y=${spawnSurf.y.toFixed(3)}m)`);

// 6. Clean Geometry & Physics Instantiation
buildFarShell();
const buildRes = buildMasterPlanCity();
check(!!buildRes && !!buildRes.root, 'buildMasterPlanCity() instantiated Master Plan city root cleanly');

let meshDrawCalls = 0;
buildRes.root.traverse(o => { if (o.isMesh || o.isInstancedMesh) meshDrawCalls++; });
check(meshDrawCalls >= 8 && meshDrawCalls <= 20, `ultra-efficient batched geometry draw calls: ${meshDrawCalls}`);
check(buildRes.fixturesCount >= 40, `semantically anchored sidewalk streetlights: ${buildRes.fixturesCount}`);
check(buildRes.bodiesCount >= preAudit.parcelsCount, `static Cannon.js building colliders created: ${buildRes.bodiesCount}`);

const postAudit = MASTER_PLANNER.audit();
check(postAudit.clean === true,
  `post-instantiation global spatial audit CLEAN (propBldg=${postAudit.propBuildingOverlaps}, propProp=${postAudit.propPropOverlaps}, swPropRoad=${postAudit.sidewalkPropRoadOverlaps})`);

// 7. Full Active Game Loop Runtime Verification (mirrors main.js)
let simErr = null;
try {
  initLighting();
  initEnvironment();
  initPlayer();
  initTK();
  initInventory();
  initFX();
  initDamageNumbers();
  initUI();
  initIntro();
  for (let frame = 0; frame < 4; frame++) {
    const dt = 0.016, time = frame * 0.016;
    updatePlayer(dt, time);
    updateTK(dt, time);
    PHYS_WORLD.step(1 / 60, dt, 2);
    if (typeof stepPhysicsStability === 'function') stepPhysicsStability(dt);
    updatePropPhysics(dt);
    if (typeof updateStructuralAssemblies === 'function') updateStructuralAssemblies(dt);
    if (typeof updateWorldDressing === 'function') updateWorldDressing(dt);
    updateInventory(dt);
    updateNaturePhysics(dt);
    updateDrones(dt, player.pos, time);
    updateSentries(dt, time);
    if (typeof updateOccupation === 'function') updateOccupation(dt);
    updateEnemies(dt, time, player.pos);
    if (typeof updateAxes === 'function') updateAxes(dt);
    updateCamps(dt);
    if (typeof updateIceGiants === 'function') updateIceGiants(dt, time, player.pos);
    updateEnvironment(dt, time);
    updateSettlement(dt, time);
    updateStory();
    updateWorld(player.pos, dt);
    updateLighting(dt, time, player.pos.x, player.pos.y, player.pos.z);
    updateProps(player.pos);
    if (typeof updateBrutalistUtilityPoles === 'function') updateBrutalistUtilityPoles(dt, time);
    if (typeof updatePhCulling === 'function') updatePhCulling(player.pos.x, player.pos.z, dt);
    updateFX(dt);
    updateDamageNumbers(dt);
    if (typeof audioUpdateAmbience === 'function') audioUpdateAmbience(dt, 0, 0, false, 0);
    if (typeof pumpBuildingQueue === 'function') pumpBuildingQueue();
    if (typeof updateIntro === 'function') updateIntro(dt, time);
    flushInstanceUpdates();
    uiUpdate(dt);
    drawMinimap(player.pos, player.yaw);
  }
} catch (e) {
  simErr = e;
}
check(!simErr, `full active main.js frame loop + minimap ran with zero errors${simErr ? ': ' + simErr.stack.split('\n').slice(0, 3).join(' | ') : ''}`);

console.log(fail === 0 ? '\nALL MASTER PLANNER CHECKS PASSED' : `\n${fail} FAILURE(S)`);
process.exit(fail ? 1 : 0);

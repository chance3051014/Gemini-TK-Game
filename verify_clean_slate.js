// Headless verification for the clean-slate world wipe:
// Verifies that all procedural generation, legacy block geometry, and primitive
// clutter have been completely purged, leaving only a clean, level, unencumbered
// base surface ready for structured rebuilding with zero runtime errors.
// Run: node verify_clean_slate.js

const vm = require('vm');
const stub = require('./verify_stub.js');

stub.installDom();
global.document.querySelectorAll = () => [];

// Minimal WebGL / Audio / GLTFLoader shims for full-stack headless load
global.AudioContext = global.webkitAudioContext = function () {
  return {
    state: 'suspended',
    currentTime: 0,
    destination: {},
    resume() { return Promise.resolve(); },
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; },
    createOscillator() { return { type: 'sine', frequency: { value: 440, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }; },
    createBiquadFilter() { return { type: 'lowpass', frequency: { value: 800, setValueAtTime() {} }, Q: { value: 1 }, connect() {} }; },
    createBuffer(ch, len, sr) { return { getChannelData() { return new Float32Array(len); } }; },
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

// Initialize headless scene, camera, renderer stub, and physics world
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

// 1. Verify global clean-slate configuration arrays are completely empty
check(WORLD_CLEAN_SLATE === true, 'WORLD_CLEAN_SLATE flag is enabled');
check(BUILDINGS.length === 0, `BUILDINGS array wiped (${BUILDINGS.length})`);
check(HOUSES.length === 0, `HOUSES array wiped (${HOUSES.length})`);
check(CLEARINGS.length === 0, `CLEARINGS array wiped (${CLEARINGS.length})`);
check(CITY_FILL_DISTRICTS.length === 0, `CITY_FILL_DISTRICTS wiped (${CITY_FILL_DISTRICTS.length})`);
check(SETTLEMENT.paths.length === 0, `SETTLEMENT.paths wiped (${SETTLEMENT.paths.length})`);
check(PROP_CLUSTERS.length === 0, `PROP_CLUSTERS wiped (${PROP_CLUSTERS.length})`);
check(NATURE_CLUSTERS.length === 0, `NATURE_CLUSTERS wiped (${NATURE_CLUSTERS.length})`);
check(ENV_GATES.length === 0, `ENV_GATES wiped (${ENV_GATES.length})`);
check(DRONES.length === 0, `DRONES wiped (${DRONES.length})`);
check(SENTRIES.length === 0, `SENTRIES wiped (${SENTRIES.length})`);
check(ENEMY_SPAWNS.length === 0, `ENEMY_SPAWNS wiped (${ENEMY_SPAWNS.length})`);
check(OCCUPATION.strongpoints.length === 0, `OCCUPATION.strongpoints wiped (${OCCUPATION.strongpoints.length})`);
check(ICE_GIANT.spikes.length === 0, `ICE_GIANT.spikes wiped (${ICE_GIANT.spikes.length})`);
check(CAMP.huts.length === 0, `CAMP.huts wiped (${CAMP.huts.length})`);

// 2. Verify clean level base surface elevation across the map
const sampleCoords = [[0, 0], [100, -100], [-400, 320], [850, 750], [-900, -900]];
const allFlat = sampleCoords.every(([x, z]) => heightAt(x, z) === 0 && baseHeight(x, z) === 0);
check(allFlat, 'base surface is completely level at y = 0 across all coordinates');

// 3. Run core engine initialization sequence (mirrors main.js init)
let initErr = null;
try {
  buildFarShell();
  initMinimap();
  MASTER_PLANNER.evaluateGlobalPlan({ force: true });
  initEnvironment();
  initPlayer();
  initTK();
  initInventory();
  initFX();
  initDamageNumbers();
  initUI();
  initIntro();
  purgeAllWorldMeshes();
  // Stream initial base terrain chunks around spawn
  for (let i = 0; i < 12; i++) updateWorld(player.pos, 0.016);
} catch (e) {
  initErr = e;
}
check(!initErr, `core clean-slate init + chunk streaming threw zero errors${initErr ? ': ' + initErr.message : ''}`);

// 4. Explicitly invoke legacy procedural spawners to verify guards prevent any leakage
let guardErr = null;
try {
  buildBuildings();
  initProps();
  initClusterProps();
  updateProps(player.pos);
  initNaturePools();
  initNatureClusters();
  initEnvironmentSites();
  queueBuildingGeneration();
  pumpBuildingQueue();
  generateBrutalistBuildingSpecs();
  initBrutalistUtilityPoles();
  initForest();
  buildPath();
  initSettlement();
  initWorldDressing();
  initCamp();
  initStory();
  updateStory();
  initIceGiants();
  startIntroCutscene();
} catch (e) {
  guardErr = e;
}
check(!guardErr, `calling legacy spawners under WORLD_CLEAN_SLATE threw zero errors${guardErr ? ': ' + guardErr.message : ''}`);

// 5. Verify zero legacy geometry, props, physics bodies, or clutter exist
check(PHYS_WORLD.bodies.length === 0, `PHYS_WORLD has zero physics bodies (${PHYS_WORLD.bodies.length})`);
check(STATIC_AABBS.length === 0, `STATIC_AABBS is empty (${STATIC_AABBS.length})`);
check(buildingBlockAABBS.length === 0, `buildingBlockAABBS is empty (${buildingBlockAABBS.length})`);
check(buildingRecords.length === 0, `buildingRecords is empty (${buildingRecords.length})`);
check(natureRecords.length === 0, `natureRecords is empty (${natureRecords.length})`);
check(siteRecords.length === 0, `siteRecords is empty (${siteRecords.length})`);
check(propBodies.length === 0, `propBodies is empty (${propBodies.length})`);
check(Object.keys(propPools).length === 0, `propPools is empty (${Object.keys(propPools).length})`);
check(Object.keys(naturePools).length === 0, `naturePools is empty (${Object.keys(naturePools).length})`);
check(Object.keys(microPropPools).length === 0, `microPropPools is empty (${Object.keys(microPropPools).length})`);
check(microPropRecords.length === 0, `microPropRecords is empty (${microPropRecords.length})`);
check(brutalistUtilityPoles.length === 0, `brutalistUtilityPoles is empty (${brutalistUtilityPoles.length})`);
check(npcs.length === 0, `npcs is empty (${npcs.length})`);
check(enemies.length === 0, `enemies is empty (${enemies.length})`);
check(drones.length === 0, `drones is empty (${drones.length})`);
check(sentries.length === 0, `sentries is empty (${sentries.length})`);
check(huts.length === 0, `huts is empty (${huts.length})`);
check(iceSpikes.length === 0, `iceSpikes is empty (${iceSpikes.length})`);
check(chunkData.size > 0, `base surface terrain chunks streamed cleanly (${chunkData.size} chunks)`);

// 6. Audit every object in the Three.js scene graph
let baseSurfaceMeshes = 0;
let instancedMeshes = 0;
const strayObjects = [];
scene.traverse((obj) => {
  if (obj === scene) return;
  if (obj.isInstancedMesh) {
    instancedMeshes++;
    strayObjects.push(`InstancedMesh:${obj.name || '(unnamed)'}`);
    return;
  }
  if (obj.userData && obj.userData.isBaseSurface) {
    if (obj.isMesh) baseSurfaceMeshes++;
    return;
  }
  // Allow core non-world engine objects: lights, camera, player bodyRig, FX particles/lines, TK gizmos
  if (obj.isLight || obj.isCamera || obj.isPoints || obj.isLine || obj.isLineSegments || obj.isSprite) return;
  if (typeof bodyRig !== 'undefined' && obj === bodyRig) return;
  // Walk up parent chain to see if inside a base-surface group, camera, player bodyRig, or hidden parent (e.g. TK beamLine)
  let p = obj.parent;
  let insideBase = false;
  let insideCore = false;
  let ancestorHidden = false;
  while (p) {
    if (p.visible === false) { ancestorHidden = true; break; }
    if (p.userData && p.userData.isBaseSurface) { insideBase = true; break; }
    if (p.isCamera || (typeof bodyRig !== 'undefined' && p === bodyRig)) { insideCore = true; break; }
    p = p.parent;
  }
  if (ancestorHidden) return;
  if (insideBase) {
    if (obj.isMesh) baseSurfaceMeshes++;
    return;
  }
  if (insideCore) return;
  // Check known core FX/TK helper meshes (e.g. invisible or small pooled ring/beam)
  if (obj.isMesh && !obj.visible) return;
  if (obj.isGroup && obj.children.length === 0) return;
  if (obj.isMesh) strayObjects.push(`Mesh:${obj.name || '(unnamed)'}[${obj.geometry && obj.geometry.type},parent=${obj.parent && (obj.parent.name || obj.parent.type)}]`);
});

check(baseSurfaceMeshes >= 2, `base terrain shell + streamed chunks present (${baseSurfaceMeshes} base surface meshes)`);
check(instancedMeshes === 0, `zero InstancedMesh clutter in scene (${instancedMeshes})`);
check(strayObjects.length === 0, `zero stray/legacy visible meshes in scene (${strayObjects.join(', ') || 'none'})`);

// 7. Verify MASTER_PLANNER state is clean
const audit = MASTER_PLANNER.audit();
check(
  audit.roadsCount === 0 && audit.parcelsCount === 0 && audit.propAnchorsCount === 0 && audit.clean === true,
  `MASTER_PLANNER clean (roads=${audit.roadsCount}, parcels=${audit.parcelsCount}, props=${audit.propAnchorsCount})`
);

// 8. Verify EVERY simulation tick function from main.js loop() operates cleanly without exceptions
let simErr = null;
try {
  initLighting();
  for (let frame = 0; frame < 3; frame++) {
    const dt = 0.016, time = frame * 0.016;
    updatePlayer(dt, time);
    updateTK(dt, time);
    PHYS_WORLD.step(1 / 60, dt, 2);
    if (typeof stepPhysicsStability === 'function') stepPhysicsStability(dt);
    updatePropPhysics(dt);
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
  purgeAllWorldMeshes();
} catch (e) {
  simErr = e;
}
check(!simErr, `full main.js active frame loop + minimap + purgeAllWorldMeshes ran with zero errors${simErr ? ': ' + simErr.stack.split('\n').slice(0, 3).join(' | ') : ''}`);

console.log(fail === 0 ? '\nALL CLEAN-SLATE CHECKS PASSED' : `\n${fail} FAILURE(S)`);
process.exit(fail ? 1 : 0);

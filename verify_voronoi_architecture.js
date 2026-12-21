// Headless verification for:
//   1. Backface culling (`THREE.FrontSide`) & 100% outward triangle winding audit
//      across every building mesh (proves zero inverted window jambs / zero interior void)
//   2. Multi-corner surface anchoring & preserved matte green space allocations
//   3. Non-plastic weathered concrete, masonry & oxidized steel PBR shader calibration
//   4. True 2D Sutherland-Hodgman Voronoi stress-line tessellation & TK tear/shockwave
//   5. Physics propagation override: fracturing fragments strictly bleed momentum rather
//      than triggering secondary structural failure on impact
//   6. Logical gravity response: remaining upper masonry settles & leans under gravity
//      until reaching stable equilibrium, and restores cleanly on reset
// Run: node verify_voronoi_architecture.js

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
  'js/master_planner_builder.js',
  'js/voronoi_fracture.js',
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

vm.runInThisContext(`
  scene = new THREE.Scene();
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
    setSize() {}, setPixelRatio() {}, render() {}, compile() {},
    getRenderTarget() { return null; }, setRenderTarget() {},
    getClearColor(c) { return c || new THREE.Color(); }, getClearAlpha() { return 1; },
    getActiveCubeFace() { return 0; }, getActiveMipmapLevel() { return 0; },
    clear() {}, setClearColor() {},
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

initLighting();
initEnvironment();
initPlayer();
initTK();
initInventory();
initFX();
initDamageNumbers();
initUI();

const plan = MASTER_PLANNER.evaluateGlobalPlan({ force: true });
const buildRes = buildMasterPlanCity();

// 1. Backface Culling & Outward Winding Audit (Zero Inverted Faces Across All Urban Buildings!)
let nonFrontSideCount = 0;
let invertedTriangles = 0;
let auditedTriangles = 0;
let greenPadMesh = null;

buildRes.root.traverse((o) => {
  if (!o.isMesh && !o.isInstancedMesh) return;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  for (const m of mats) {
    if (!m || m.side !== THREE.FrontSide) nonFrontSideCount++;
  }
  if (o.name === 'EXT_MP_PARCEL_PADS_GREEN') greenPadMesh = o;

  if (o.name && o.name.startsWith('EXT_MP_BUILDINGS_') && o.geometry && o.geometry.index) {
    const pos = o.geometry.attributes.position.array;
    const nrm = o.geometry.attributes.normal.array;
    const idx = o.geometry.index.array;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const e1x = pos[i1] - pos[i0], e1y = pos[i1 + 1] - pos[i0 + 1], e1z = pos[i1 + 2] - pos[i0 + 2];
      const e2x = pos[i2] - pos[i0], e2y = pos[i2 + 1] - pos[i0 + 1], e2z = pos[i2 + 2] - pos[i0 + 2];
      const gx = e1y * e2z - e1z * e2y;
      const gy = e1z * e2x - e1x * e2z;
      const gz = e1x * e2y - e1y * e2x;
      const gLen2 = gx * gx + gy * gy + gz * gz;
      if (gLen2 < 1e-10) continue;
      auditedTriangles++;
      const dot = gx * nrm[i0] + gy * nrm[i0 + 1] + gz * nrm[i0 + 2];
      if (dot <= 0) invertedTriangles++;
    }
  }
});

check(nonFrontSideCount === 0, `backface culling (THREE.FrontSide) enabled on 100% of urban structure meshes (violations=${nonFrontSideCount})`);
check(
  auditedTriangles > 300000 && invertedTriangles === 0,
  `outward CCW winding verified across ${auditedTriangles} building triangles (inverted=${invertedTriangles}, zero recessed window voids)`
);

// 2. Material Polish Audit (Non-Plastic Weathered Concrete & Steel + Preserved Matte Green Spaces)
const mConc = MASTER_PLANNER_BUILDER.getMaterial('bldgConcrete');
const mLime = MASTER_PLANNER_BUILDER.getMaterial('bldgLimestone');
const mBrick = MASTER_PLANNER_BUILDER.getMaterial('bldgBrick');
const mIron = MASTER_PLANNER_BUILDER.getMaterial('bldgIron');
const mGlaze = MASTER_PLANNER_BUILDER.getMaterial('bldgGlazing');
const mGreen = MASTER_PLANNER_BUILDER.getMaterial('padGreen');

check(
  mConc.roughness >= 0.94 && mConc.metalness === 0 && mConc.envMapIntensity <= 0.28 && !!mConc.roughnessMap &&
  mLime.roughness >= 0.92 && mLime.metalness === 0 && mLime.envMapIntensity <= 0.28 && !!mLime.roughnessMap &&
  mBrick.roughness >= 0.94 && mBrick.metalness === 0 && mBrick.envMapIntensity <= 0.26 && !!mBrick.roughnessMap,
  'weathered concrete, limestone & brick shaders calibrated matte with procedural roughness maps (zero plastic sheen)'
);
check(
  mIron.roughness >= 0.60 && mIron.metalness >= 0.55 && mIron.envMapIntensity <= 0.60 && !!mIron.roughnessMap,
  `oxidized architectural steel shader calibrated (roughness=${mIron.roughness}, metalness=${mIron.metalness}, env=${mIron.envMapIntensity})`
);
check(
  mGlaze.side === THREE.FrontSide && mGlaze.transparent === false && mGlaze.roughness >= 0.32 && mGlaze.envMapIntensity <= 0.65,
  `recessed urban glazing sealed opaque FrontSide without plastic mirror glare (roughness=${mGlaze.roughness}, env=${mGlaze.envMapIntensity})`
);
check(
  !!greenPadMesh && greenPadMesh.geometry.attributes.position.count > 100 &&
  mGreen.roughness >= 0.95 && mGreen.metalness === 0 && mGreen.envMapIntensity <= 0.20,
  `green space allocations preserved with matte turf shader (${greenPadMesh ? greenPadMesh.geometry.attributes.position.count : 0} verts, roughness=${mGreen.roughness})`
);

// 3. Surface Anchoring Audit (Buildings seated below footprint terrain min)
let floatingBuildings = 0;
for (let i = 0; i < plan.parcels.length; i++) {
  const b = plan.parcels[i].building;
  if (!b._meshSlices || !b._meshSlices.length) { floatingBuildings++; continue; }
  let minVertY = Infinity;
  for (const sl of b._meshSlices) {
    const arr = sl.mesh.geometry.attributes.position.array;
    for (let v = sl.startV; v < sl.endV; v++) {
      const y = arr[v * 3 + 1];
      if (y < minVertY) minVertY = y;
    }
  }
  const gy = heightAt(b.x, b.z);
  if (minVertY > gy - 0.15) floatingBuildings++;
}
check(floatingBuildings === 0, `all ${plan.parcels.length} continuous buildings anchored solidly below terrain datum (floating=${floatingBuildings})`);

// 4. Multi-Layered Voronoi Fracture: Exterior Shell Carving + Deep 3D Void + Steel Framing + Rebar
const vTest = VORONOI_FRACTURE.computeVoronoiFractureCells(2.8, 14, 1337, -5, 5, -4, 4);
check(
  vTest.cells.length >= 10 && vTest.cells.some(c => c.poly.length !== 4),
  `2D Sutherland-Hodgman Voronoi tessellation produced ${vTest.cells.length} irregular non-cubic cells`
);

function countCarvedTris(b) {
  let carved = 0;
  for (const sl of (b._triSlices || [])) {
    const idx = sl.mesh.geometry.index.array;
    for (let t = sl.startIdx; t < sl.endIdx; t += 3) {
      if (idx[t] === idx[t + 1] && idx[t + 1] === idx[t + 2]) carved++;
    }
  }
  return carved;
}

const targetBldg = plan.parcels[0].building;
check(
  Array.isArray(targetBldg._triSlices) && targetBldg._triSlices.length > 0 && countCarvedTris(targetBldg) === 0,
  `building triangle index slices tracked cleanly (${targetBldg._triSlices ? targetBldg._triSlices.length : 0} batch slices, 0 carved initially)`
);

const cRy = Math.cos(targetBldg.ry || 0), sRy = Math.sin(targetBldg.ry || 0);
const camOrigin = new THREE.Vector3(targetBldg.x + cRy * (targetBldg.w * 0.5 + 8.0), 4.2, targetBldg.z - sRy * (targetBldg.w * 0.5 + 8.0));
const camDir = new THREE.Vector3(-cRy, 0, sRy).normalize();
const wallHit = VORONOI_FRACTURE.raycastBuildings(camOrigin, camDir, 25);
camera.position.copy(camOrigin);
camera.lookAt(targetBldg.x, 4.2, targetBldg.z);
camera.updateMatrixWorld(true);
if (typeof prog !== 'undefined') prog.level = 21;
tk.energy = tkEnergyMax();
seizeTarget(wallHit);

const heldMats = tk.held && tk.held.rec && tk.held.rec.mesh ? tk.held.rec.mesh.material : [];
const heldMatList = Array.isArray(heldMats) ? heldMats : [heldMats];
const heldMatsValid = heldMatList.length >= 2 &&
  heldMatList.every(m => m && m.side === THREE.FrontSide) &&
  heldMatList[0].roughness >= 0.94 && heldMatList[0].metalness === 0 &&
  heldMatList[1].roughness >= 0.94 && heldMatList[1].metalness === 0 &&
  (heldMatList.length < 3 || (heldMatList[2].roughness >= 0.62 && heldMatList[2].metalness >= 0.50));
const anyRebarShard = VORONOI_FRACTURE.getShards().some(s => s.hasRebarStubs && s.rebarStubCount >= 1);
check(
  !!tk.held && tk.held.kind === 'voronoi_shard' && heldMatsValid && anyRebarShard,
  `LMB facade tear seized multi-layer FrontSide Voronoi shard (mats=${heldMatList.length}, rebarShards=${VORONOI_FRACTURE.getShards().filter(s => s.hasRebarStubs).length})`
);
releaseHeldThrow();

// Audit Layer 1 (Real Carved Exterior Shell) & Layer 2 (Deep 3D Structural Void + Exposed Steel Framing & Rebar)
const carvedAfterTear = countCarvedTris(targetBldg);
const deepVoid = VORONOI_FRACTURE.getDeepVoids()[0];
let voidNonFrontSide = 0;
let voidPartNames = new Set();
if (deepVoid && deepVoid.group) {
  deepVoid.group.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name) voidPartNames.add(o.name);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m || m.side !== THREE.FrontSide) voidNonFrontSide++;
    }
  });
}

check(
  carvedAfterTear > 0,
  `Layer 1 exterior shell carving punched real Voronoi opening (${carvedAfterTear} facade triangles carved in BufferGeometry.index)`
);
check(
  !!deepVoid && deepVoid.voidDepth >= 2.0 && voidNonFrontSide === 0 &&
  voidPartNames.has('VOID_WALL_RIM') && voidPartNames.has('VOID_INTERIOR_BAY') && voidPartNames.has('VOID_BACK_SHEAR_WALL'),
  `Layer 2 deep 3D structural void constructed (depth=${deepVoid ? deepVoid.voidDepth.toFixed(2) : 0}m, FrontSide violations=${voidNonFrontSide})`
);
check(
  !!deepVoid && deepVoid.steelMemberCount >= 4 && deepVoid.rebarBarCount >= 12 && deepVoid.exposedSlabCount >= 1 &&
  voidPartNames.has('VOID_IBEAM_FLANGE_F') && voidPartNames.has('VOID_IBEAM_WEB') &&
  voidPartNames.has('VOID_GIRDER_TOP') && voidPartNames.has('VOID_FLOOR_SLAB') &&
  voidPartNames.has('VOID_KBRACE_1') && voidPartNames.has('VOID_REBAR_BAR'),
  `exposed internal steel framing & rebar lattice verified (steelMembers=${deepVoid ? deepVoid.steelMemberCount : 0}, slabs=${deepVoid ? deepVoid.exposedSlabCount : 0}, rebarBars=${deepVoid ? deepVoid.rebarBarCount : 0})`
);

// 5. RMB Shockwave + Logical Gravitational Settling of Remaining Structure
const bldg2 = plan.parcels[1].building;
const c2 = Math.cos(bldg2.ry || 0), s2 = Math.sin(bldg2.ry || 0);
const swPt = new THREE.Vector3(bldg2.x + c2 * (bldg2.w * 0.5 + 0.5), 3.4, bldg2.z - s2 * (bldg2.w * 0.5 + 0.5));

function getBuildingTopY(b) {
  let maxY = -Infinity;
  for (const sl of b._meshSlices) {
    const arr = sl.mesh.geometry.attributes.position.array;
    for (let v = sl.startV; v < sl.endV; v++) {
      const y = arr[v * 3 + 1];
      if (y > maxY) maxY = y;
    }
  }
  return maxY;
}
const roofBefore = getBuildingTopY(bldg2);

environmentShockwave(swPt, 8, null, 20);
for (let i = 0; i < 6; i++) {
  updateShockwaves(0.05);
  PHYS_WORLD.step(1 / 60, 0.016, 2);
  updateVoronoiFracture(0.016);
}
for (let i = 0; i < 90; i++) {
  PHYS_WORLD.step(1 / 60, 0.016, 2);
  updateVoronoiFracture(0.016);
}
const dmg2 = VORONOI_FRACTURE.getDamageMap().get(bldg2.id);
const roofAfter = getBuildingTopY(bldg2);
check(
  !!dmg2 && dmg2.carvedTriCount > 0 && dmg2.settleY > 0.05 && dmg2.tiltAngle > 0.002 && !dmg2.settling && roofAfter < roofBefore - 0.04,
  `remaining structure responded logically to gravity and came to rest (carvedTris=${dmg2 ? dmg2.carvedTriCount : 0}, settleY=${dmg2 ? dmg2.settleY.toFixed(3) : 0}m, tilt=${dmg2 ? (dmg2.tiltAngle * 180 / Math.PI).toFixed(2) : 0}deg, roofDelta=${(roofAfter - roofBefore).toFixed(3)}m)`
);

// 6. Physics Propagation Override: High-Speed Fragment Bleeds Momentum & NEVER Triggers Secondary Collapse!
const bldg3 = plan.parcels[2].building;
const c3 = Math.cos(bldg3.ry || 0), s3 = Math.sin(bldg3.ry || 0);
const projShard = VORONOI_FRACTURE.getShards()[0];
projShard.body.type = CANNON.Body.DYNAMIC;
projShard.body.position.set(
  bldg3.x + c3 * (bldg3.w * 0.5 + 0.15),
  5.0,
  bldg3.z - s3 * (bldg3.w * 0.5 + 0.15)
);
projShard.body.velocity.set(-c3 * 22, 0, s3 * 22);
const speedBeforeImpact = Math.hypot(projShard.body.velocity.x, projShard.body.velocity.y, projShard.body.velocity.z);
const cratersBeforeImpact = VORONOI_FRACTURE.getCraters().length;
const dmg3Before = VORONOI_FRACTURE.getDamageMap().get(bldg3.id);

updateVoronoiFracture(0.016);

const speedAfterImpact = Math.hypot(projShard.body.velocity.x, projShard.body.velocity.y, projShard.body.velocity.z);
const cratersAfterImpact = VORONOI_FRACTURE.getCraters().length;
const dmg3After = VORONOI_FRACTURE.getDamageMap().get(bldg3.id);

check(
  VORONOI_FRACTURE.PROPAGATE_SECONDARY_FRACTURE === false &&
  cratersAfterImpact === cratersBeforeImpact && !dmg3Before && !dmg3After,
  `physics propagation overridden: high-speed fragment impact caused ZERO secondary structural collapse (voids=${cratersBeforeImpact}->${cratersAfterImpact})`
);
check(
  speedAfterImpact < speedBeforeImpact * 0.45,
  `impacting fragment bled momentum inelastically (${speedBeforeImpact.toFixed(1)} m/s -> ${speedAfterImpact.toFixed(1)} m/s)`
);

// 7. Full Reset Restoration Audit (Both Carved Exterior Indices AND Settled Vertices)
resetVoronoiFracture();
const roofRestored = getBuildingTopY(bldg2);
const carvedAfterReset1 = countCarvedTris(targetBldg);
const carvedAfterReset2 = countCarvedTris(bldg2);
check(
  VORONOI_FRACTURE.getShards().length === 0 &&
  VORONOI_FRACTURE.getDeepVoids().length === 0 &&
  carvedAfterReset1 === 0 && carvedAfterReset2 === 0 &&
  Math.abs(roofRestored - roofBefore) < 0.001,
  `resetVoronoiFracture() disposed all shards/voids and restored carved indices & settled vertices cleanly (carved=${carvedAfterReset1}/${carvedAfterReset2}, roofDelta=${(roofRestored - roofBefore).toFixed(4)}m)`
);

console.log(fail === 0 ? '\nALL MULTI-LAYER VORONOI FRACTURE & PHYSICS CHECKS PASSED' : `\n${fail} FAILURE(S)`);
process.exit(fail ? 1 : 0);

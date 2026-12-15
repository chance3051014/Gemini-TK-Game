// Headless verification for Brutalist Utilitarian Mid-Rise Generator & Party-Wall System:
//   1. Brutalist Utilitarian Architectural Grammar:
//      - Standardized structural bays and repetitive window alignments
//      - Raw concrete finishes (main, dark pilotis, plinth coping) and procedural grime bands
//      - Deeply recessed ribbon window slots and reinforced steel blast/service doors
//      - Exposed 3D physical utility lines (conduit risers, industrial junction boxes)
//      - Flat slabs, monolithic parapets, and boxy mechanical penthouses (elevator override, HVAC chiller, flues)
//      - 100% hollow modular shell (plinth y <= 0.05, zero solid interior fills on regular stories)
//   2. Party-Wall Footprints & Narrow Service Corridors:
//      - Arterial frontage blocks organized in contiguous party-wall footprints
//      - Elimination of wide alleyways, leaving only ~1.8m narrow utilitarian service corridors
//   3. Public Utility Poles with Security Floodlights & Surveillance Cameras:
//      - Placed along street front sidewalk curb at corridor mouths
//      - Distribution transformers & crossarms
//      - Dual security floodlights with glare cowls & SpotLight illumination aimed down corridors
//      - CCTV surveillance security cameras with optical glass & static LEDs aimed down corridors
//      - Cannon.js physics bodies & telekinesis integration
// Run: node verify_brutalist.js (auto-discovered by check.js)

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

console.log('\n--- 1. Brutalist Grammar & Architectural Uniformity ---');
const brutalistBldgs = BUILDINGS.filter(b => b.style === 'city' || b.grammar === 'brutalist');
check(brutalistBldgs.length >= 80, `brutalist mid-rises configured across city grid: ${brutalistBldgs.length}`);

let totalSpecs = 0;
let hollowViolations = 0;
let plinthViolations = 0;
let grimeBandsFound = 0;
let utilityLinesFound = 0;
let penthousesFound = 0;
let ribbonWindowsFound = 0;

for (const b of brutalistBldgs) {
  const specs = generateBrutalistBuildingSpecs(b);
  totalSpecs += specs.length;
  if (specs.length < 25) {
    check(false, `building at (${b.x}, ${b.z}) generated insufficient brutalist specs (${specs.length} pieces)`);
  }

  // Plinth depth check (reaches y <= 0.05)
  let minLocalY = Infinity;
  for (const s of specs) {
    const bot = s.y - s.h * 0.5;
    if (bot < minLocalY) minLocalY = bot;
  }
  if (minLocalY > 0.05) plinthViolations++;

  // Hollow modular exterior shell check: no interior solid blocks on intermediate stories
  for (const s of specs) {
    const isInteriorFill = s.w > b.w * 0.45 && s.d > b.d * 0.45 && Math.abs(s.x) < 0.5 && Math.abs(s.z) < 0.5;
    if (!isInteriorFill) continue;
    const isGroundSlab = s.y < 0.7;
    const isRoofSlab = s.y > b.h - 0.8;
    if (!isGroundSlab && !isRoofSlab) {
      hollowViolations++;
    }
  }

  // Check for brutalist architectural details
  for (const s of specs) {
    if (s.tint === BRUTALIST_PALETTE.grimeDrip) grimeBandsFound++;
    if (s.tint === BRUTALIST_PALETTE.steelUtility) utilityLinesFound++;
    if (s.mat === 'glass') ribbonWindowsFound++;
    if (s.y > b.h && s.mat === 'concrete' && s.w > 2 && s.d > 2) penthousesFound++;
  }
}

check(plinthViolations === 0, `all brutalist buildings seat flush on ground (plinthViolations: ${plinthViolations})`);
check(hollowViolations === 0, `all brutalist mid-rises are hollow modular shells (hollowViolations: ${hollowViolations})`);
check(grimeBandsFound >= brutalistBldgs.length, `procedural grime / soot drip bands present under brows: ${grimeBandsFound}`);
check(utilityLinesFound >= brutalistBldgs.length * 2, `exposed 3D physical utility lines present: ${utilityLinesFound}`);
check(ribbonWindowsFound >= brutalistBldgs.length * 4, `recessed ribbon windows present: ${ribbonWindowsFound}`);
check(penthousesFound >= brutalistBldgs.length, `boxy mechanical penthouses present: ${penthousesFound}`);

console.log('\n--- 2. Party-Wall Footprints & Narrow Service Corridors ---');
// Arterial West party-wall block
const westBldgs = brutalistBldgs.filter(b => b.x === 183).sort((a, b) => a.z - b.z);
check(westBldgs.length === 5, `west arterial frontage has 5 party-wall buildings: ${westBldgs.length}`);

let maxWestCorridorWidth = 0;
let minWestCorridorWidth = Infinity;
for (let i = 0; i < westBldgs.length - 1; i++) {
  const b1 = westBldgs[i];
  const b2 = westBldgs[i + 1];
  const b1MaxZ = b1.z + b1.d * 0.5;
  const b2MinZ = b2.z - b2.d * 0.5;
  const gap = +(b2MinZ - b1MaxZ).toFixed(2);
  if (gap > maxWestCorridorWidth) maxWestCorridorWidth = gap;
  if (gap < minWestCorridorWidth) minWestCorridorWidth = gap;
  check(gap > 1.5 && gap < 2.2, `west corridor ${i + 1} between z=${b1MaxZ.toFixed(1)} and z=${b2MinZ.toFixed(1)} is narrow service corridor (gap: ${gap}m)`);
}

// Arterial East party-wall block
const eastBldgs = brutalistBldgs.filter(b => b.x === 217).sort((a, b) => a.z - b.z);
check(eastBldgs.length === 4, `east arterial frontage has 4 party-wall buildings: ${eastBldgs.length}`);

for (let i = 0; i < eastBldgs.length - 1; i++) {
  const b1 = eastBldgs[i];
  const b2 = eastBldgs[i + 1];
  const b1MaxZ = b1.z + b1.d * 0.5;
  const b2MinZ = b2.z - b2.d * 0.5;
  const gap = +(b2MinZ - b1MaxZ).toFixed(2);
  check(gap > 1.5 && gap < 2.2, `east corridor ${i + 1} between z=${b1MaxZ.toFixed(1)} and z=${b2MinZ.toFixed(1)} is narrow service corridor (gap: ${gap}m)`);
}

check(BRUTALIST_CORRIDORS.length >= 25, `total registered brutalist service corridors across grid: ${BRUTALIST_CORRIDORS.length}`);
check(BRUTALIST_CORRIDORS.every(c => c.width >= 1.7 && c.width <= 1.9), 'all registered corridors are exactly ~1.8m narrow utilitarian service passages');

console.log('\n--- 3. Public Utility Poles with Floodlights & Cameras ---');
initBrutalistUtilityPoles();
check(brutalistUtilityPoles.length === BRUTALIST_CORRIDORS.length, `brutalist utility poles created: ${brutalistUtilityPoles.length}`);

let floodlightCount = 0;
let cameraCount = 0;
let spotLightCount = 0;
let physicsBodyCount = 0;

for (const p of brutalistUtilityPoles) {
  if (p.spot && p.spot.isSpotLight) spotLightCount++;
  if (p.body && p.body instanceof CANNON.Body) physicsBodyCount++;

  let hasGlareCowl = false;
  let hasCamera = false;
  let hasTransformer = false;

  p.group.traverse(o => {
    if (o.isMesh) {
      if (o.material === p.floodMat) hasGlareCowl = true;
      if (o.material.color && o.material.color.getHex() === 0xff1a10) hasCamera = true;
      if (o.geometry && o.geometry instanceof THREE.CylinderGeometry && o.geometry.parameters.height > 0.8) hasTransformer = true;
    }
  });

  if (hasGlareCowl) floodlightCount++;
  if (hasCamera) cameraCount++;
}

check(spotLightCount === brutalistUtilityPoles.length, `active spotlights aimed into corridors: ${spotLightCount}`);
check(floodlightCount === brutalistUtilityPoles.length, `dual-head security floodlights mounted on all poles: ${floodlightCount}`);
check(cameraCount === brutalistUtilityPoles.length, `surveillance cameras with optic indicator LEDs mounted on all poles: ${cameraCount}`);
check(physicsBodyCount === brutalistUtilityPoles.length, `all utility poles have Cannon.js physics bodies: ${physicsBodyCount}`);

// Test telekinesis raycast integration
const poleHitMeshes = brutalistPoleHitMeshes();
check(poleHitMeshes.length > 0, `pole hit meshes registered for telekinesis: ${poleHitMeshes.length}`);
const allLampMeshes = lampHitMeshes();
check(poleHitMeshes.every(m => allLampMeshes.includes(m)), 'brutalist utility poles are included in telekinesis targeting via lampHitMeshes()');

// Test update and reset loops
updateBrutalistUtilityPoles(0.016, 1.0);
resetBrutalistUtilityPoles();
check(brutalistUtilityPoles.every(p => !p.held && p.spot && p.body), 'update and reset routines run cleanly with consistent state');

console.log('\n--- 4. Complete Removal of Commercial Signage Across All Sectors ---');
buildBuildingStorefronts();
check(storefrontRecords.length >= 6, `architectural structural frames placed: ${storefrontRecords.length}`);
check(storefrontRecords.every(sf => !sf.hasBlade), 'all commercial blade signs completely removed');

console.log('\n--- 5. Layered Non-Grid Layout: 4-Lane Arterials, 2.5m Sidewalks & 30-Deg Diagonals ---');
const fourLaneAvenues = SETTLEMENT.paths.filter(p => p.road && (p.lanes === 4 || p.arterial));
check(fourLaneAvenues.length >= 2, `primary four-lane arterial avenues established: ${fourLaneAvenues.length}`);

const twoLaneCorridors = SETTLEMENT.paths.filter(p => p.road && p.lanes === 2 && !p.diagonal);
check(twoLaneCorridors.length >= 4, `secondary two-lane corridors established: ${twoLaneCorridors.length}`);

check(WALK_W === 2.5, `sidewalks standardized to exactly 2.5 meters: ${WALK_W}m`);

const diagRoads = SETTLEMENT.paths.filter(p => p.diagonal);
check(diagRoads.length >= 2, `thirty-degree diagonal roads integrated: ${diagRoads.length}`);
check(diagRoads.every(d => Math.abs(d.angleDeg) === 30), 'diagonal roads follow exact thirty-degree angles');

const angledParcels = BUILDINGS.filter(b => b.diagonalParcel);
check(angledParcels.length >= 4, `angled building parcels sited along diagonal roads: ${angledParcels.length}`);
check(angledParcels.every(b => Math.abs(Math.abs(b.ry) - Math.PI / 6) < 0.01), 'all angled parcels aligned to 30-degree road tangent (pi/6)');

console.log('\n--- 6. Utilitarian Palette (No Pure White), Base-Middle-Top Zoning, & INT_/EXT_ Tagging ---');
const palValues = Object.values(BRUTALIST_PALETTE);
check(palValues.every(val => val !== 0xffffff), 'brutalist palette strictly avoids pure white (0xffffff)');

// Base-middle-top zoning and INT_ enterable spaces
let hasBasePlinth = false, hasMiddleBays = false, hasTopPenthouse = false;
let intVestibuleCount = 0;
let extTaggedSpecs = 0;

for (const b of brutalistBldgs) {
  const specs = generateBrutalistBuildingSpecs(b);
  for (const s of specs) {
    if (s.tag && s.tag.startsWith('INT_')) intVestibuleCount++;
    if (s.tag && s.tag.startsWith('EXT_')) extTaggedSpecs++;
    if (s.tag && s.tag.startsWith('EXT_base_')) hasBasePlinth = true;
    if (s.tag && s.tag.startsWith('EXT_middle_')) hasMiddleBays = true;
    if (s.tag && s.tag.startsWith('EXT_penthouse')) hasTopPenthouse = true;
  }
}
check(hasBasePlinth && hasMiddleBays && hasTopPenthouse, 'mandated base-middle-top architectural zoning present across buildings');
check(intVestibuleCount >= brutalistBldgs.length, `enterable interior spaces tagged with INT_ prefix: ${intVestibuleCount}`);
check(extTaggedSpecs >= brutalistBldgs.length * 20, `static visual exterior meshes tagged with EXT_ prefix: ${extTaggedSpecs}`);

// Verify global registries
buildPath();
check(typeof window !== 'undefined' && Array.isArray(window.EXT_MESHES) && window.EXT_MESHES.length > 0,
  `static visual meshes registered in EXT_MESHES: ${typeof window !== 'undefined' && window.EXT_MESHES ? window.EXT_MESHES.length : 0}`);

console.log('\n--- 7. Building Rotation Alignment to Adjacent Street Tangent Normal ---');
check(typeof getAdjacentStreetSegment === 'function', 'getAdjacentStreetSegment helper is available');
check(typeof streetTangentNormal === 'function', 'streetTangentNormal helper is available');
check(typeof alignBuildingRotationToStreet === 'function', 'alignBuildingRotationToStreet helper is available');

let alignedCount = 0;
const streetBldgs = brutalistBldgs.filter(b => {
  const seg = getAdjacentStreetSegment(b);
  return seg && seg.dist <= 36;
});
check(streetBldgs.length >= 80, `street-adjacent buildings identified: ${streetBldgs.length}`);

for (const b of streetBldgs) {
  const seg = getAdjacentStreetSegment(b);
  const norm = streetTangentNormal(seg, b);
  const diff = Math.abs((b.ry || 0) - norm.angle);
  if (diff < 0.02) alignedCount++;
}
check(alignedCount === streetBldgs.length, `all street-adjacent buildings aligned to adjacent street tangent normal (${alignedCount}/${streetBldgs.length})`);

// Specific segment alignments
const arterialBldgs = streetBldgs.filter(b => {
  const seg = getAdjacentStreetSegment(b);
  return seg && seg.road.arterial;
});
check(arterialBldgs.length >= 15, `buildings along 4-lane arterials checked: ${arterialBldgs.length}`);
check(arterialBldgs.every(b => (b.ry || 0) === 0), 'arterial buildings have ry=0 aligned with avenue normal');

const diagonalBldgs = streetBldgs.filter(b => {
  const seg = getAdjacentStreetSegment(b);
  return seg && seg.road.diagonal;
});
check(diagonalBldgs.length >= 4, `buildings along 30-degree diagonal roads checked: ${diagonalBldgs.length}`);
check(diagonalBldgs.every(b => Math.abs(Math.abs(b.ry || 0) - Math.PI / 6) < 0.01), 'diagonal road buildings aligned to 30-degree tangent normal (pi/6)');

console.log(`\n${fail === 0 ? 'ALL BRUTALIST CHECKS PASSED' : fail + ' FAILURES'}`);
process.exit(fail ? 1 : 0);

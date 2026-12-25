// verify_transition_destruction.js — Headless verification for:
//   1. Exact +350 m southern world shift (keeping brutalist city anchored at z <= 210)
//   2. 4-band town-to-city transition (z = 210..696, height & spacing bands, Band 4 chunk demolition)
//   3. Patrol isolation (zero patrols in Band 1; light patrolling cars ONLY in Band 2-3; zero foot spawns south of z = 210)
//   4. 3-tier destruction (story_protected surface havoc, load-bearing support collapse, explosive gas pump chain, breakable trees + hat tree protection)
//   5. Off-screen + time-based repair (120s + 145m gate for canopies, pumps, story decals, trees, and Band 4 assemblies)

const fs = require('fs');
const vm = require('vm');
const THREE = require('./lib/three.min.js');
const CANNON = require('./lib/cannon.js');

function makeCanvasStub() {
  const stub = {
    width: 128, height: 128,
    style: {},
    getContext: () => ({
      canvas: stub,
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
      fillRect: () => {}, strokeRect: () => {}, clearRect: () => {},
      beginPath: () => {}, arc: () => {}, ellipse: () => {}, fill: () => {}, stroke: () => {},
      moveTo: () => {}, lineTo: () => {}, quadraticCurveTo: () => {}, bezierCurveTo: () => {},
      closePath: () => {}, fillText: () => {}, rect: () => {}, clip: () => {},
      save: () => {}, restore: () => {}, translate: () => {}, rotate: () => {}, scale: () => {},
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    }),
  };
  return stub;
}

const sandbox = {
  THREE, CANNON, console, Math, Date, Set, Map, Array, Object, Number, String, Boolean, RegExp, JSON,
  Float32Array, Uint32Array, Uint16Array, Uint8Array, Uint8ClampedArray, Int32Array,
  performance: { now: () => Date.now() },
  setTimeout: () => 1,
  clearTimeout: () => {},
  fetch: () => Promise.resolve({ ok: false }),
  document: {
    body: { appendChild: () => {} },
    createElement: (tag) => tag === 'canvas' ? makeCanvasStub() : {
      style: {}, dataset: {}, classList: { add() {}, remove() {}, contains() { return false; } },
      setAttribute() {}, getAttribute() { return null; }, appendChild() {}, addEventListener() {},
      querySelectorAll() { return []; },
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  window: null,
  localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } },
  STATIC_AABBS: [],
  WORLD_MASTER_PLAN: true,
  URBAN_PLAN_BOUNDS: { plateauRadius: 310, transitionRadius: 680 },
  CLEARINGS: [],
  PHYS_WORLD: new CANNON.World(),
  scene: new THREE.Scene(),
  camera: new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000),
  renderer: { domElement: { requestPointerLock: () => Promise.resolve() } },
  player: { pos: new THREE.Vector3(0, 0.2, 680), vel: new THREE.Vector3(), yaw: 0, pitch: 0, eyeH: 1.68, dead: false },
  INTRO: { active: false },
  prog: { level: 1, xp: 0, gold: 0, points: 0, story: { flags: {} } },
  tk: { held: null, rmb: false, lmb: false },
  fxSparks: () => {},
  fxDebris: () => {},
  fxExplosion: () => {},
  audioImpact: () => {},
  audioExplode: () => {},
  audioDenied: () => {},
  shakeCamera: () => {},
  stealthEmitNoise: () => {},
  enemyBlastFear: () => {},
  awardTkXp: () => {},
  awardXP: () => {},
  uiToast: () => {},
  uiSetInteract: () => {},
  distToPlayer: (x, y, z) => Math.hypot(x - sandbox.player.pos.x, z - sandbox.player.pos.z),
  damagePlayer: () => {},
};
sandbox.window = sandbox;
sandbox.window.addEventListener = () => {};
sandbox.window.removeEventListener = () => {};

vm.createContext(sandbox);
for (const file of [
  'js/config.js',
  'js/noise.js',
  'js/destruction_tiers.js',
  'js/south_river.js',
  'js/south_town.js',
  'js/east_forest.js',
  'js/structural_assemblies.js',
  'js/intro.js',
]) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
}

let passCount = 0, failCount = 0;
function check(cond, msg) {
  if (cond) { console.log('PASS:', msg); passCount++; }
  else { console.error('FAIL:', msg); failCount++; }
}

// Read top-level const bindings from VM lexical scope
const vmExports = vm.runInContext(`({
  SOUTH_SHIFT_Z, SPAWN, ENFORCER_VEHICLES, ENEMY_SPAWNS,
  DESTRUCTION_TIERS_CFG, OFFSCREEN_REPAIR_CFG, INTRO_PATH,
  SOUTH_RIVER_CFG, SOUTH_RIVER_TOWN_PARCELS, SOUTH_RIVER_BAND4_BUILDINGS,
  DESTRUCTION_TIERS, STRUCTURAL_ASSEMBLIES,
})`, sandbox);

// 1. Exact +350 m southern shift & brutalist city anchor
const cfg = vmExports.SOUTH_RIVER_CFG;
const crownZ = (cfg.bridgeZ0 + cfg.bridgeZ1) * 0.5;
check(vmExports.SOUTH_SHIFT_Z === 350, `SOUTH_SHIFT_Z is exact +350 m (${vmExports.SOUTH_SHIFT_Z})`);
check(vmExports.SPAWN.x === 0 && vmExports.SPAWN.z === 680, `Post-intro SPAWN shifted to (0, 680)`);
check(cfg.bridgeZ0 === 696 && cfg.bridgeZ1 === 750 && crownZ === 723,
  `River bridge shifted cleanly to z=${cfg.bridgeZ0}..${cfg.bridgeZ1} (crown ${crownZ})`);
check(cfg.spineEndZ === 210, `Brutalist city edge remains anchored at z=${cfg.spineEndZ}`);
check((cfg.bridgeZ0 - cfg.spineEndZ) === 486, `Town-to-city transition span is exact 486 m (z=210..696)`);
check(sandbox.southRiverCarve(0, 680) === 0 && sandbox.southRiverCarve(0, 723) < -2.5,
  `River channel zero carve at spawn z=680 and carved (${sandbox.southRiverCarve(0, 723).toFixed(2)}m) at z=723`);
const bh480 = sandbox.baseHeight(0, 480), bh680 = sandbox.baseHeight(0, 680), bh790 = sandbox.baseHeight(0, 790);
check(Math.abs(bh480) < 0.01 && Math.abs(bh680) < 0.01 && bh790 <= 0.01 && bh790 > -1.0,
  `Flat valley baseHeight continuous across Bands 1-4 and south approach (${bh480.toFixed(3)}, ${bh680.toFixed(3)}, ${bh790.toFixed(3)})`);

// Verify INTRO_PATH shifted by +350 m ([t, x, z] tuples)
const introStart = vmExports.INTRO_PATH[0];
const introEnd = vmExports.INTRO_PATH[vmExports.INTRO_PATH.length - 1];
check(introStart[2] === 782 && Math.abs(introEnd[2] - 673.8) < 0.1,
  `INTRO_PATH shifted cleanly (z=${introStart[2]} -> ${introEnd[2]})`);

// 2. Build South River + Town + East Forest + Band 4 Structural Assemblies
const root = sandbox.initSouthRiver();
check(!!root, 'initSouthRiver + south_town + east_forest built cleanly');

const parcels = vmExports.SOUTH_RIVER_TOWN_PARCELS;
const b1 = parcels.filter(p => p.band === 1);
const b2 = parcels.filter(p => p.band === 2);
const b3 = parcels.filter(p => p.band === 3);
const b4 = vmExports.SOUTH_RIVER_BAND4_BUILDINGS;
check(b1.length >= 14, `Band 1 River Town Core parcels (${b1.length}) in z~540..696`);
check(b2.length >= 4 && b2.some(p => p.id === 'B2-GAS1') && b2.some(p => p.id === 'B2-STRIP') && b2.some(p => p.id === 'B2-PARK-W'),
  `Band 2 Commercial Strip & Greenbelt parcels (${b2.length}: gas station, strip plaza, parks)`);
check(b3.length >= 4 && b3.some(p => p.id === 'B3-AUTO') && b3.some(p => p.id === 'CF-03'),
  `Band 3 Utility & Auto Edge parcels (${b3.length}: auto garage, substation, freight, works)`);
check(b4.length === 8 && b4.every(b => b.z > 210 && b.z < 315 && b.floors >= 3 && b.floors <= 5),
  `Band 4 Outer Mid-Rise Ring has 8 walk-ups (3-5F) in z=210..315`);

// Build Band 4 into STRUCTURAL_ASSEMBLIES (with empty city parcels to isolate Band 4 check)
const b4Root = new THREE.Group();
sandbox.scene.add(b4Root);
vmExports.STRUCTURAL_ASSEMBLIES.buildCityAssemblies({ parcels: [] }, b4Root, {
  sampleFootprintElevation: () => 0,
  getMaterial: () => new THREE.MeshStandardMaterial(),
  bodiesOut: [],
});
const asms = vmExports.STRUCTURAL_ASSEMBLIES.getAssemblies();
check(asms.length === 8, `Band 4 walk-ups mounted into STRUCTURAL_ASSEMBLIES for chunk demolition (${asms.length}/8)`);

// 3. Patrol isolation: zero patrols in Band 1, light patrol cars ONLY in Bands 2-3, zero foot enemies south of z=210
const routes = vmExports.ENFORCER_VEHICLES.routes;
const band2Route = routes.find(r => r.id === 'cruiser_band2_strip');
const band3Route = routes.find(r => r.id === 'cruiser_band3_utility');
check(!!band2Route && band2Route.lightPatrol && band2Route.pts.every(pt => pt[1] >= 415 && pt[1] <= 535),
  'Band 2 light patrol cruiser stays strictly inside z=415..535 (never enters Band 1)');
check(!!band3Route && band3Route.lightPatrol && band3Route.pts.every(pt => pt[1] >= 315 && pt[1] <= 425),
  'Band 3 light patrol cruiser stays strictly inside z=315..425');
const anyBand1Patrol = routes.some(r => r.pts.some(pt => pt[1] >= 540));
check(!anyBand1Patrol, 'Band 1 River Town Core (z >= 540) has ZERO vehicle patrols');
const southFootEnemies = vmExports.ENEMY_SPAWNS.filter(s => s.z > 210);
check(southFootEnemies.length === 0, `Zero on-foot ENEMY_SPAWNS south of city edge z=210 (count=${southFootEnemies.length})`);

// 4. 3-Tier Destruction Checks
const dtState = vmExports.DESTRUCTION_TIERS.getState();
check(dtState.storyZones.length >= 3, `Story-protected zones registered (${dtState.storyZones.length}: RF-01, TM-01, Mentor camp)`);
check(dtState.supportStructures.length >= 7, `Collapsible support structures registered (${dtState.supportStructures.length})`);
check(dtState.breakableSurfaces.filter(s => s.kind === 'gas_pump').length >= 6,
  `Explosive gas pumps registered (${dtState.breakableSurfaces.filter(s => s.kind === 'gas_pump').length})`);
check(dtState.treePools.length >= 3 && dtState.heroTrees.length >= 1,
  `Breakable tree pools (${dtState.treePools.length}) & hero hat tree (${dtState.heroTrees.length}) registered`);

// 4a. Story-protected landmark (TM-01 Valley Diner): surface havoc triggers decals while core stays intact
const dinerZone = dtState.storyZones.find(z => z.parcelId === 'TM-01');
const havocOk = vmExports.DESTRUCTION_TIERS.triggerStorySurfaceHavoc(dinerZone, new THREE.Vector3(dinerZone.x, 1.8, dinerZone.z + 4), 16, new THREE.Vector3(0, 0, 1));
check(havocOk && dinerZone.havocCount === 1 && dinerZone.decals.length === 1,
  'Story-protected TM-01 takes visible crack/scuff surface havoc while core stays intact');

// 4b. Simple load-bearing support collapse on Band 2 gas station canopy
const gasCanopy = dtState.supportStructures.find(s => s.id === 'sup_B2-GAS1_canopy');
check(!!gasCanopy && gasCanopy.supports.length === 4 && !gasCanopy.collapsed,
  'Band 2 gas station canopy has 4 intact load-bearing support posts');
// Break 1 support -> still standing (25% < 50%)
vmExports.DESTRUCTION_TIERS.damageSupport(gasCanopy, gasCanopy.supports[0], 120, gasCanopy.supports[0].worldPos);
check(!gasCanopy.collapsed, 'Breaking 1/4 canopy legs leaves canopy standing');
// Break 2nd support -> collapses (50% >= 50%)
vmExports.DESTRUCTION_TIERS.damageSupport(gasCanopy, gasCanopy.supports[1], 120, gasCanopy.supports[1].worldPos);
check(gasCanopy.collapsed && gasCanopy.destroyedAt >= 0, 'Breaking 2/4 canopy legs triggers physical canopy collapse');

// 4c. Explosive gas pump detonation chains to adjacent pumps
const gasPumps = dtState.breakableSurfaces.filter(s => s.id.startsWith('pump_B2_'));
const det0 = vmExports.DESTRUCTION_TIERS.detonateGasPump(gasPumps[0]);
// Advance 0.5s to process staggered chain timers
for (let i = 0; i < 10; i++) sandbox.updateDestructionTiers(0.05, 1.0 + i * 0.05);
const blownCount = gasPumps.filter(p => !p.intact).length;
check(det0 && blownCount >= 2, `Gas pump detonation chained cleanly (${blownCount}/${gasPumps.length} pumps blown)`);

// 4d. Breakable trees: Lv 1 blocked, hat tree protected before hat retrieval, breaks at Lv 7+ once hat retrieved
const pinePool = dtState.treePools[0];
const samplePine = pinePool.entries[0];
sandbox.prog.level = 1;
const rLow = vmExports.DESTRUCTION_TIERS.tryBreakTree({ pool: pinePool, entry: samplePine });
check(!rLow.broken && rLow.reason === 'too_heavy', 'Lv 1 TK cannot snap full-size pines (requires Lv 7 / 180 kg)');

const hatTree = dtState.heroTrees.find(h => h.id === 'east_forest_hat_tree');
sandbox.prog.level = 12;
const rProt = vmExports.DESTRUCTION_TIERS.tryBreakTree({ hero: hatTree }, { silent: true });
check(!rProt.broken && rProt.reason === 'protected', 'Older Neighbor hat tree stays protected while hat is still perched');

// Retrieve hat -> hat tree becomes breakable at Lv 7+
sandbox.prog.story.flags.hasNeighborHat = true;
const rHatFell = vmExports.DESTRUCTION_TIERS.tryBreakTree({ hero: hatTree });
check(rHatFell.broken && !hatTree.intact, 'After retrieving brown hat, hat tree snaps cleanly at Lv 12');

// Heavy momentum impact (1200 kg*m/s) snaps a pine even at Lv 1
sandbox.prog.level = 1;
const rMom = vmExports.DESTRUCTION_TIERS.tryBreakTree({ pool: pinePool, entry: samplePine }, { fromImpact: true, momentum: 1200 });
check(rMom.broken && !samplePine.intact, 'Heavy impact momentum (>= 900) snaps pine tree cleanly');

// 5. Off-screen + time-based repair checks (minTimeSec = 120, minPlayerDist = 145)
const rCfg = vmExports.OFFSCREEN_REPAIR_CFG;
check(rCfg.minTimeSec === 120 && rCfg.minPlayerDist === 145,
  `OFFSCREEN_REPAIR_CFG set to ${rCfg.minTimeSec}s & ${rCfg.minPlayerDist}m`);

// Damage a Band 4 assembly at t = 1.5s
const b4Asm = asms[0];
b4Asm.physicsPromoted = true;
b4Asm.collapsed = true;
b4Asm.brokenJointCount = 4;
b4Asm.destroyedAt = 1.5;

// Near player (at gas station z=480) after 200s -> must NOT repair gas canopy or gas pumps
vmExports.DESTRUCTION_TIERS.runOffscreenRepairPass(200, { x: -44, z: 480 }, { maxRepairsPerTick: 20 });
check(gasCanopy.collapsed && !gasPumps[0].intact, 'Off-screen repair blocked while player is near (< 145 m)');

// Re-damage b4Asm & dinerZone to test time gate & full far repair cleanly
b4Asm.physicsPromoted = true; b4Asm.collapsed = true; b4Asm.brokenJointCount = 4; b4Asm.destroyedAt = 1.5;
vmExports.DESTRUCTION_TIERS.triggerStorySurfaceHavoc(dinerZone, new THREE.Vector3(dinerZone.x, 1.8, dinerZone.z + 4), 16, new THREE.Vector3(0, 0, 1));

// Far player (at z=800) but too early (t=60s < 120s) -> must NOT repair
const repEarly = vmExports.DESTRUCTION_TIERS.runOffscreenRepairPass(60, { x: 0, z: 800 }, { maxRepairsPerTick: 20 });
check(repEarly === 0 && gasCanopy.collapsed && !gasPumps[0].intact && b4Asm.collapsed, 'Off-screen repair blocked before 120s elapsed');

// Far player (at z=-100, > 350 m away from everything in Bands 1-4) and t=250s (> 120s) -> repairs cleanly!
const repFar = vmExports.DESTRUCTION_TIERS.runOffscreenRepairPass(250, { x: 0, z: -100 }, { maxRepairsPerTick: 40 });
check(repFar >= 5 && !gasCanopy.collapsed && gasPumps.every(p => p.intact) && hatTree.intact && samplePine.intact && dinerZone.havocCount === 0 && !b4Asm.collapsed && b4Asm.brokenJointCount === 0,
  `Off-screen + time-based repair restored canopy, gas pumps, trees, story decals & Band 4 assembly (${repFar} items)`);

console.log(`\nSUMMARY: ${passCount} passed, ${failCount} failed`);
process.exit(failCount > 0 ? 1 : 0);

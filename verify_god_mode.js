// Headless verification: God Mode toggle (HUD button, pause button, KeyU / Backquote),
// no KeyG collision with graphics cycling, full damage immunity across weapons,
// vehicle impacts/explosions, and environmental hazards (fall, fast debris, barrels),
// while preserving physical knockback impulses, camera shake, wanted escalation,
// enemy AI, and Cannon physics stepping.
// Run: node verify_god_mode.js  (auto-discovered by check.js)
'use strict';

const stub = require('./verify_stub.js');
stub.installDom();

const winHandlers = {};
global.window.addEventListener = (ev, fn) => {
  (winHandlers[ev] = winHandlers[ev] || []).push(fn);
};
global.document.querySelectorAll = () => [];
global.document.createElementNS = (ns, tag) => stub.makeEl(tag);

function fireKey(code) {
  let prevented = false;
  const ev = {
    code,
    repeat: false,
    preventDefault() { prevented = true; },
    stopPropagation() {},
  };
  for (const fn of (winHandlers.keydown || [])) fn(ev);
  return prevented;
}

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/master_planner.js',
  'js/world.js',
  'js/progression.js',
  'js/occupation.js',
  'js/vehicles.js',
  'js/props.js',
]);
globalThis.charMat = (spec, opt) => new THREE.MeshStandardMaterial({
  color: (spec && spec.base) || 0x888888,
  roughness: (opt && opt.roughness) || 0.8,
  metalness: (opt && opt.metalness) || 0.1,
  side: THREE.FrontSide,
});
stub.loadScripts([
  'js/characters.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/icegiant.js',
  'js/player.js',
  'js/tk.js',
  'js/ui.js',
]);

const vm = require('vm');
// Runtime scene, camera, renderer & Cannon GSSolver world (assign into world.js lexical scope)
globalThis._godStubCanvas = Object.assign(stub.makeCanvas(), { requestPointerLock() {} });
vm.runInThisContext(`
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.1, 1400);
  camera.rotation.order = 'YXZ';
  renderer = {
    domElement: globalThis._godStubCanvas,
    shadowMap: { enabled: true, needsUpdate: false },
    capabilities: { getMaxAnisotropy: () => 4, isWebGL2: true },
    info: { render: { calls: 10, triangles: 5000 } },
    getPixelRatio: () => 1,
    setSize() {}, setPixelRatio() {}, render() {}, compile() {},
  };
  PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.gravity.set(0, -GRAVITY, 0);
  PHYS_WORLD.broadphase = new CANNON.SAPBroadphase(PHYS_WORLD);
  PHYS_WORLD.allowSleep = true;
  const _gSolver = new CANNON.GSSolver();
  _gSolver.iterations = 7;
  _gSolver.tolerance = 0.002;
  PHYS_WORLD.solver = _gSolver;
`);

// Peripheral runtime stubs
globalThis.forEachCollisionBox = () => {};
globalThis.skillUnlocked = () => true;
globalThis.denySkill = () => {};
globalThis.spawnDamageNumber = () => {};
globalThis.addRadarBlip = () => {};
globalThis.drawMinimap = () => {};
globalThis.propHitMeshes = () => [];
globalThis.droneHitMeshes = () => [];
globalThis.droneAlive = () => false;
globalThis.invIsHeldProp = () => false;
globalThis.environmentShockwave = () => {};
globalThis.environmentTractor = () => {};
globalThis.shockwaveAimPoint = () => new THREE.Vector3(0, 1, -8);
globalThis.fpTriggerImpulse = () => {};

let gfxTier = 'medium';
let gfxCycleCount = 0;
globalThis.gfxTierName = () => gfxTier;
globalThis.applyGraphicsQuality = (tier) => {
  gfxTier = tier;
  gfxCycleCount++;
  if (typeof uiSyncQualityBtns === 'function') uiSyncQualityBtns();
};

let uiBeepCount = 0;
let landAudioCount = 0;
let shakeSum = 0;
let shakeCount = 0;
globalThis.audioInit = () => {};
globalThis.audioStep = () => {};
globalThis.audioLand = () => { landAudioCount++; };
globalThis.audioGrab = () => {};
globalThis.audioThrow = () => {};
globalThis.audioShove = () => {};
globalThis.audioDenied = () => {};
globalThis.audioUi = () => { uiBeepCount++; };
globalThis.audioLevelUp = () => {};
globalThis.audioBreak = () => {};
globalThis.audioShoot = () => {};
globalThis.audioEnemyShot = () => {};
globalThis.audioExplosion = () => {};
globalThis.audioExplode = () => {};
globalThis.audioMute = () => false;
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxTkMotes = () => {};
globalThis.fxImpact = () => {};
globalThis.fxSparks = () => {};
globalThis.fxDebris = () => {};
globalThis.fxExplosion = () => {};
globalThis.fxShockwave = () => {};
globalThis.fxMuzzle = () => {};
globalThis.fxDashBurst = () => {};
globalThis.fxDashTrail = () => {};
globalThis.envResources = { wood: 0, stone: 0, metal: 0 };

// Wrap shakeCamera after player.js loads so every impact shake increments telemetry
const origShakeCamera = shakeCamera;
globalThis.shakeCamera = (amt) => {
  shakeCount++;
  shakeSum += (amt || 0);
  return origShakeCamera(amt);
};

globalThis.markInstanceRange = () => {};
globalThis.enemyInsideBuilding = () => false;

MASTER_PLANNER.evaluateGlobalPlan({ force: true });
// initProps() skips when WORLD_CLEAN_SLATE is true; populate pools directly for prop/barrel/projectile tests
vm.runInThisContext(`
  for (const type of ['stone', 'crate', 'barrel']) {
    const cap = 16;
    const mesh = new THREE.InstancedMesh(propGeometry(type), propMaterial(type), cap);
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    const pool = { mesh, meshes: [mesh], slots: new Array(cap).fill(null), free: [] };
    propPools[type] = pool;
    propMeshPool.set(mesh, pool);
    for (let i = cap - 1; i >= 0; i--) pool.free.push(i);
  }
`);
resetProgress();
initPlayer();
initTK();
initUI();
initEnemies();
tk.energy = tkEnergyMax();

globalThis._test = {
  stub,
  fireKey,
  getGfx: () => ({ tier: gfxTier, cycles: gfxCycleCount }),
  getCounts: () => ({ uiBeepCount, landAudioCount, shakeCount, shakeSum }),
};

vm.runInThisContext(`(function() {
const { stub, fireKey, getGfx, getCounts } = globalThis._test;
let fail = 0;
const check = (ok, msg) => {
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + msg);
  if (!ok) fail++;
};

// 1. Initial defaults & toggle controls (Keyboard U, ~, HUD button, Pause button, no KeyG conflict)
check(player.god === false, 'player.god defaults to false');
check(stub.els.godToggleBtn.textContent === 'GOD: OFF [U]' && !stub.els.godToggleBtn.classList.contains('active'),
  'HUD #godToggleBtn starts in OFF state');
check(stub.els.godPauseBtn.textContent === 'GOD MODE: OFF [U / ~]' && stub.els.hpGodBadge.classList.contains('hidden'),
  'Pause #godPauseBtn and HP GOD badge start hidden/OFF');

fireKey('KeyU');
check(player.god === true && stub.els.godToggleBtn.classList.contains('active') &&
  stub.els.godPauseBtn.classList.contains('active') && !stub.els.hpGodBadge.classList.contains('hidden') &&
  stub.els.hpWrap.classList.contains('god'),
  'KeyU toggles player.god ON and syncs HUD button, pause button, HP glow & GOD badge');

fireKey('KeyG');
const gAfter = getGfx();
check(player.god === true && gAfter.cycles === 1 && gAfter.tier === 'high',
  'KeyG cycles graphics quality (' + gAfter.tier + ') without clobbering player.god');

fireKey('Backquote');
check(player.god === false && !stub.els.godToggleBtn.classList.contains('active') &&
  stub.els.hpGodBadge.classList.contains('hidden'),
  'Backquote (~) toggles player.god OFF cleanly');

stub.els.godToggleBtn.click();
check(player.god === true && stub.els.godToggleBtn.textContent === 'GOD: ON [U]',
  'Clicking HUD #godToggleBtn enables player.god');

stub.els.godPauseBtn.click();
check(player.god === false && stub.els.godPauseBtn.textContent === 'GOD MODE: OFF [U / ~]',
  'Clicking Pause #godPauseBtn disables player.god');

// Leave God Mode ON for all immunity + physics knockback verification suites
setGodMode(true);
const hpFull = PLAYER.hpMax;
player.hp = hpFull;
player.dead = false;
player.pos.set(0, heightAt(0, 0) + 0.02, 0);
player.vel.set(0, 0, 0);
player.lastDamageT = -99;
dmgFlash = 0;

// 2. WEAPONS IMMUNITY + KNOCKBACK (Gunfire, Enemy Melee, Thrown Projectile, Ice Bolt)
// 2a. Enemy gunfire tracer hit
shots.length = 0;
const gunMesh = new THREE.Mesh(_shotGeo, _shotMatCop);
scene.add(gunMesh);
shots.push({
  mesh: gunMesh,
  x: player.pos.x, y: player.pos.y + 1.0, z: player.pos.z - 0.1,
  vx: 0, vy: 0, vz: 60, dmg: 24, life: 1.0, ox: player.pos.x, oz: player.pos.z - 8,
});
player.vel.set(0, 0, 0);
const shBeforeShot = getCounts().shakeCount;
updateShots(0.016, player.pos);
check(player.hp === hpFull && !player.dead && dmgFlash === 0,
  'God Mode blocks HP loss and damage flash from enemy gunfire');
check(player.vel.z > 0.5 && getCounts().shakeCount > shBeforeShot,
  'God Mode preserves gunfire knockback impulse (vz=' + player.vel.z.toFixed(2) + ') and camera shake');

// 2b. Enemy melee hit via updateEnemies using real spawnEnemy
const copZ = player.pos.z - 0.75;
const meleeCop = spawnEnemy(player.pos.x, copZ, 'cop', heightAt(player.pos.x, copZ));
meleeCop.attackCd = 0;
meleeCop.swingT = 0;
meleeCop.body.position.set(player.pos.x, heightAt(player.pos.x, copZ) + meleeCop.lift, copZ);
meleeCop.mesh.position.set(player.pos.x, heightAt(player.pos.x, copZ), copZ);
meleeCop.mesh.rotation.y = 0;
meleeCop.mesh.updateMatrixWorld(true);
wantedReportCrime(45, 'attack', player.pos);
player.vel.set(0, 0, 0);
const shBeforeMelee = getCounts().shakeCount;
updateEnemies(0.016, 1.0, player.pos);
check(player.hp === hpFull && !player.dead && dmgFlash === 0,
  'God Mode blocks HP loss from enemy melee strikes');
check(player.vel.z > 2.5 && player.vel.y >= 1.5 && getCounts().shakeCount > shBeforeMelee,
  'God Mode preserves melee knockback (vz=' + player.vel.z.toFixed(2) + ', vy=' + player.vel.y.toFixed(2) + ') and enemy AI attack loop');

// 2c. Enemy-thrown stone projectile hit
const stoneRec = createProp('stone', player.pos.x, player.pos.z - 4, 1, Math.random, { mass: 1, scale: 0.55, debris: true });
stoneRec.body.type = CANNON.Body.DYNAMIC;
stoneRec.body.position.set(player.pos.x, player.pos.y + 0.9, player.pos.z);
stoneRec.body.velocity.set(0, 0, 12);
stoneRec.enemyProj = { dmg: 16, fromX: player.pos.x, fromZ: player.pos.z - 6 };
player.vel.set(0, 0, 0);
updateEnemyProjectiles(0.016, player.pos);
check(player.hp === hpFull && player.vel.z > 1.5 && stoneRec.dead,
  'God Mode blocks thrown projectile damage while keeping kinetic knockback (vz=' + player.vel.z.toFixed(2) + ')');

// 2d. Ice Giant frost bolt hit
const boltMesh = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.5, 5), new THREE.MeshBasicMaterial({ color: 0xffffff }));
scene.add(boltMesh);
iceBolts.push({ mesh: boltMesh, vel: new THREE.Vector3(0, 0, 28), life: 3.0 });
boltMesh.position.set(player.pos.x, player.pos.y + 1.0, player.pos.z);
player.vel.set(0, 0, 0);
const shBeforeIce = getCounts().shakeCount;
updateIceBolts(0.016, player.pos);
check(player.hp === hpFull && player.vel.z > 2.0 && getCounts().shakeCount > shBeforeIce,
  'God Mode blocks Ice Giant bolt damage while preserving impact push (vz=' + player.vel.z.toFixed(2) + ')');

// 3. VEHICLE IMPACTS + CAR EXPLOSIONS IMMUNITY & KNOCKBACK
initEnforcerVehicles();
check(cars.length >= 1 && wantedLevel() > 0 && wantedState() === 'pursuit',
  'Enforcer vehicles (' + cars.length + ') & wanted pursuit state remain active during God Mode');

const cruiser = cars[0];
const gY = vehicleGroundHeight(player.pos.x, player.pos.z) + CAR_TK.clear;
cruiser.dead = false;
cruiser.held = false;
cruiser.flying = false;
cruiser.body.position.set(player.pos.x, gY, player.pos.z - 1.4);
cruiser.yaw = 0;
cruiser.speed = 18.0;
player.vel.set(0, 0, 0);
const shBeforeCar = getCounts().shakeCount;
updateEnforcerVehicleAI(cruiser, 0.016, 2.0);
check(player.hp === hpFull && !player.dead && dmgFlash === 0,
  'God Mode blocks HP loss from high-speed enforcer vehicle ram');
check(player.vel.z > 6.0 && player.vel.y >= 4.0 && cruiser.speed < 10 && getCounts().shakeCount > shBeforeCar,
  'God Mode preserves cruiser ram knockback (vz=' + player.vel.z.toFixed(2) + ', vy=' + player.vel.y.toFixed(2) + ')');

// Car explosion near player
cruiser.body.position.set(player.pos.x - 2.5, gY, player.pos.z);
player.vel.set(0, 0, 0);
explodeCar(cruiser);
check(player.hp === hpFull && !player.dead && cruiser.dead && player.vel.x > 4.0,
  'God Mode blocks lethal cruiser explosion damage while delivering radial blast impulse (vx=' + player.vel.x.toFixed(2) + ')');

// 4. ENVIRONMENTAL HAZARDS IMMUNITY & KNOCKBACK (Fall damage, Fast debris, Explosive barrel)
// 4a. High-speed fall impact
const gAtP = heightAt(player.pos.x, player.pos.z);
player.pos.set(player.pos.x, gAtP + 0.05, player.pos.z);
player.grounded = false;
player.vel.set(0, -34, 0);
const landBefore = getCounts().landAudioCount;
updatePlayer(0.016, 3.0);
check(player.hp === hpFull && !player.dead && player.grounded && getCounts().landAudioCount > landBefore,
  'God Mode blocks extreme fall damage while preserving ground landing detection & audio');

// 4b. Fast flying prop debris
const crateRec = createProp('crate', player.pos.x, player.pos.z - 2, gAtP + 1, Math.random, { mass: 28, scale: 1 });
crateRec.body.type = CANNON.Body.DYNAMIC;
crateRec.body.position.set(player.pos.x, player.pos.y + 0.8, player.pos.z);
crateRec.body.velocity.set(0, 0, 16);
player.vel.set(0, 0, 0);
updateVitals(0.016, 4.0);
check(player.hp === hpFull && !player.dead && player.vel.z > 2.0,
  'God Mode blocks high-velocity debris damage while preserving physical shove (vz=' + player.vel.z.toFixed(2) + ')');

// 4c. Explosive barrel hazard
const barrelRec = createProp('barrel', player.pos.x + 2.0, player.pos.z, gAtP + 0.6, Math.random, { mass: 20, scale: 1 });
barrelRec.body.position.set(player.pos.x + 2.0, player.pos.y + 0.5, player.pos.z);
player.vel.set(0, 0, 0);
explodeProp(barrelRec);
check(player.hp === hpFull && !player.dead && barrelRec.dead && player.vel.x < -3.0,
  'God Mode blocks explosive barrel damage while preserving radial blast knockback (vx=' + player.vel.x.toFixed(2) + ')');

// 5. Cannon physics & Control Verification (God Mode OFF restores real damage!)
PHYS_WORLD.step(1 / 60);
check(PHYS_WORLD.solver instanceof CANNON.GSSolver, 'Cannon world still uses GSSolver');

fireKey('KeyU'); // Toggle God Mode OFF
check(player.god === false, 'KeyU toggles player.god back to false');
const hpBeforeRealHit = player.hp;
damagePlayer(25, 'enemy', player.pos.x + 5, player.pos.z);
check(player.hp === hpBeforeRealHit - 25 && dmgFlash > 0,
  'Disabling God Mode restores normal HP loss (' + hpBeforeRealHit + ' -> ' + player.hp + ') and damage flash');

// Check UI HUD update preserves green/low-hp vs god visual indicator cleanly
uiUpdate(0.016);
check(!stub.els.godToggleBtn.classList.contains('active') && stub.els.hpGodBadge.classList.contains('hidden'),
  'uiUpdate keeps HUD god indicator synced after toggling OFF');

setGodMode(true);
player.hp = 18; // test low HP while toggling God Mode ON
uiUpdate(0.016);
check(stub.els.godToggleBtn.classList.contains('active') &&
  stub.els.hpWrap.classList.contains('god') &&
  String(stub.els.hpFill.style.background).includes('#e0a82e'),
  'uiUpdate displays gold god-mode HP fill & badge even if HP was low when toggled ON');

console.log(fail ? 'FAILED ' + fail : 'ALL CHECKS PASSED');
globalThis._testFail = fail;
})()`, { filename: 'verify_god_mode_suite' });

process.exit(globalThis._testFail ? 1 : 0);


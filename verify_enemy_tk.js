// Headless check: enemy troops (peaceful patrol, wanted-triggered chase, all 5 TK states,
// 3D physics tumble, Master Planner OBB building & ground impacts) AND 10m-radius multi-target
// heavy grab & heavy grab throw (capturing multiple troops, live enforcer vehicles, and props).
// Run: node verify_enemy_tk.js  (auto-discovered by check.js)
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();
global.document.querySelectorAll = () => [];

const impulses = [];
const calls = { audioGrab: 0, audioThrow: 0, audioShove: 0, audioBreak: 0, shake: 0 };

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/master_planner.js',
  'js/world.js',
  'js/vehicles.js',
  'js/progression.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/env_forces.js',
  'js/tk.js',
]);

// Headless scene, camera, renderer stub, and Cannon.js GSSolver world
vm.runInThisContext(`
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.1, 1400);
  renderer = {
    domElement: document.createElement('canvas'),
    shadowMap: { enabled: true, needsUpdate: false },
    capabilities: { getMaxAnisotropy: () => 4, isWebGL2: true },
    setSize() {}, setPixelRatio() {}, render() {}, compile() {},
  };
  PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.gravity.set(0, -GRAVITY, 0);
  PHYS_WORLD.broadphase = new CANNON.SAPBroadphase(PHYS_WORLD);
  PHYS_WORLD.allowSleep = true;
  const solver = new CANNON.GSSolver();
  solver.iterations = 7;
  solver.tolerance = 0.002;
  PHYS_WORLD.solver = solver;
`);

// Peripheral stubs for headless simulation
globalThis.player = { dead: false, pos: new THREE.Vector3(SPAWN.x, 1.7, SPAWN.z), vel: new THREE.Vector3(), yaw: 0, pitch: 0 };
globalThis.skillUnlocked = (id) => id === 'shove' || id === 'hurl';
globalThis.denySkill = () => {};
globalThis.audioDenied = () => {};
globalThis.audioGrab = () => { calls.audioGrab++; };
globalThis.audioThrow = () => { calls.audioThrow++; };
globalThis.audioUi = () => {};
globalThis.audioShove = () => { calls.audioShove++; };
globalThis.audioBreak = () => { calls.audioBreak++; };
globalThis.audioLevelUp = () => {};
globalThis.audioExplosion = () => {};
globalThis.audioExplode = () => {};
globalThis.uiToast = () => {};
globalThis.uiSetEnergy = () => {};
globalThis.uiSetTarget = () => {};
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxTkMotes = () => {};
globalThis.fxImpact = () => {};
globalThis.fxSparks = () => {};
globalThis.fxDebris = () => {};
globalThis.fxExplosion = () => {};
globalThis.fxShockwave = () => {};
globalThis.shakeCamera = () => { calls.shake++; };
globalThis.damagePlayer = () => {};
globalThis.spawnDamageNumber = () => {};
globalThis.fpTriggerImpulse = (kind, strength) => { impulses.push({ kind, strength }); };
globalThis.propHitMeshes = () => [];
globalThis.propBodies = [];
globalThis.drones = [];
globalThis.buildingRecords = [];
globalThis.natureRecords = [];
globalThis.terrainCrates = [];
globalThis.pendingBuildingHits = [];
globalThis.droneHitMeshes = () => [];
globalThis.droneAlive = () => false;
globalThis.invIsHeldProp = () => false;
globalThis.forEachCollisionBox = () => {};

const mpPlan = MASTER_PLANNER.evaluateGlobalPlan({ force: true });
initTK();
if (typeof initShockwaves === 'function') initShockwaves();
resetProgress();
tk.energy = tkEnergyMax();

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

let simClock = 0;
function stepSim(frames, dt = 1 / 60) {
  for (let i = 0; i < frames; i++) {
    simClock += dt;
    updateTK(dt, simClock);
    PHYS_WORLD.step(1 / 60, dt, 2);
    updateEnemies(dt, simClock, player.pos);
    if (typeof updateSentries === 'function') updateSentries(dt, simClock);
    if (typeof updateShockwaves === 'function') updateShockwaves(dt);
    if (typeof carsUpdate === 'function' && cars.length) carsUpdate(dt, simClock);
    if (typeof pendingBodyRemovals !== 'undefined' && pendingBodyRemovals.length) {
      for (const b of pendingBodyRemovals) {
        try { PHYS_WORLD.removeBody(b); } catch (_) {}
      }
      pendingBodyRemovals.length = 0;
    }
  }
}

// ---------- 1. Spawn Troops & Enforcer Vehicles ----------
initEnemies();
initEnforcerVehicles();
check(enemies.length === ENEMY_SPAWNS.length && enemies.length >= 10,
  `initEnemies spawned ${enemies.length} urban troops`);
check(cars.length === ENFORCER_VEHICLES.routes.length && cars.length >= 4,
  `initEnforcerVehicles spawned ${cars.length} patrolling enforcer vehicles`);
let insideBldgCount = 0;
for (const e of enemies) {
  if (enemyInsideBuilding(e.body.position.x, e.body.position.z, 0.4)) insideBldgCount++;
}
check(insideBldgCount === 0, `zero spawned troops stuck inside Master Planner buildings (${insideBldgCount})`);

// ---------- 2. Peaceful Patrol & Wanted-Triggered Chase ----------
const testCombine = enemies.find(e => e.faction === 'combine');
const testRebel = enemies.find(e => e.faction === 'rebel');
check(!!testCombine && !!testRebel, 'both Combine and rebel troops active');

// Move player near testCombine without committing any crime -> stays peaceful patrol
const cPos = testCombine.body.position;
player.pos.set(cPos.x + 10, cPos.y, cPos.z);
const startPosC = testCombine.body.position.clone();
const startPosR = testRebel.body.position.clone();
stepSim(75);
const patrolDistC = Math.hypot(testCombine.body.position.x - startPosC.x, testCombine.body.position.z - startPosC.z);
const patrolDistR = Math.hypot(testRebel.body.position.x - startPosR.x, testRebel.body.position.z - startPosR.z);
check(patrolDistC > 0.5 && patrolDistR > 0.5,
  `troops actively patrol their posts (combine=${patrolDistC.toFixed(2)}m, rebel=${patrolDistR.toFixed(2)}m)`);
check(wantedLevel() === 0 && testCombine.aiState === 'patrol' && testRebel.aiState === 'patrol',
  `troops remain in peaceful patrol near civilian player (wl=${wantedLevel()}, states=${testCombine.aiState}/${testRebel.aiState})`);

// Trigger wanted escalation (as on unit damage / witnessed TK) -> troops chase player within range
wantedReportCrime(WANTED.crimeHeat, 'test_aggro', player.pos);
const d0C = Math.hypot(player.pos.x - testCombine.body.position.x, player.pos.z - testCombine.body.position.z);
stepSim(35);
const d1C = Math.hypot(player.pos.x - testCombine.body.position.x, player.pos.z - testCombine.body.position.z);
check(testCombine.aiState === 'chase' || testCombine.aiState === 'attack',
  `Combine troop chases player while wanted (aiState=${testCombine.aiState}, wl=${wantedLevel()})`);
check(d1C < d0C - 0.5 || testCombine.stats.gun,
  `Combine troop closed distance or engaged player (d0=${d0C.toFixed(1)}m -> d1=${d1C.toFixed(1)}m)`);

const rPos = testRebel.body.position;
player.pos.set(rPos.x + 12, rPos.y, rPos.z);
wantedOnSighting(player.pos);
const d0R = Math.hypot(player.pos.x - rPos.x, player.pos.z - rPos.z);
stepSim(35);
const d1R = Math.hypot(player.pos.x - testRebel.body.position.x, player.pos.z - testRebel.body.position.z);
check(testRebel.aiState === 'chase' && d1R < d0R - 0.8,
  `rebel troop chases player while wanted (d0=${d0R.toFixed(1)}m -> d1=${d1R.toFixed(1)}m)`);
sentryStandDown();

// ---------- 3. TK States 1, 2, 3 on Single Troop: Grab, Throw (+ Building & Ground Impacts), Push ----------
// Find a Master Planner building to slam a thrown troop directly into!
const mpBldgRecs = (MASTER_PLANNER.spatial.byLayer.get('building') || []).filter(r => r && r.obb && r.obb.hx >= 3 && r.obb.hz >= 3);
check(mpBldgRecs.length > 0, `Master Planner has ${mpBldgRecs.length} buildings for OBB impact test`);
const targetObb = mpBldgRecs[0].obb;
// Outward normal of +Z local face in world space: (sin, cos) matching local->world transform
const bOutX = targetObb.sin, bOutZ = targetObb.cos;
const wallFaceDist = targetObb.hz + 3.5;
const testSpotX = targetObb.x + bOutX * wallFaceDist;
const testSpotZ = targetObb.z + bOutZ * wallFaceDist;
const testSpotY = enemyGroundHeight(testSpotX, testSpotZ);

const troop1 = spawnEnemy(testSpotX, testSpotZ, 'enforcer');
// Position precisely in front of the building face (bypassing spawn nudge)
troop1.body.position.set(testSpotX, testSpotY + troop1.lift, testSpotZ);
troop1._prevX = testSpotX; troop1._prevZ = testSpotZ;
troop1.hp = 300; troop1.maxHp = 300; // high HP so troop survives wall + ground impact to verify recovery!

// Aim camera from slightly further out looking straight through troop1 into the building wall
camera.position.set(testSpotX + bOutX * 6, testSpotY + 2.2, testSpotZ + bOutZ * 6);
camera.lookAt(targetObb.x, testSpotY + 2.2, targetObb.z);
camera.updateMatrixWorld(true);
player.pos.copy(camera.position);

// State 1: Standard Grab (at Level 1!)
impulses.length = 0;
tk.energy = tkEnergyMax();
tk.heavyGrab = false;
seizeTarget({ kind: 'enemy', rec: troop1, body: troop1.body, point: troop1.body.position.clone(), dist: 6 });
check(!!tk.held && tk.held.kind === 'enemy' && troop1.held === true && troop1.tkState === 'grab',
  `State 1 [grab]: Level-1 standard grab seized troop (tkState=${troop1.tkState})`);
stepSim(12);
const grabTiltMag = Math.abs(troop1.tilt.rotation.x) + Math.abs(troop1.tilt.rotation.z);
check(grabTiltMag > 0.05 && Number.isFinite(grabTiltMag),
  `State 1 [grab]: held troop dangles/flails (tiltMag=${grabTiltMag.toFixed(3)})`);
check(impulses.some(i => i.kind === 'grab'), 'State 1 [grab]: fired rebel-hand grab impulse');

// State 2: Single Throw -> slam into Master Planner OBB building wall + bounce + ground landing + recovery
impulses.length = 0;
// Reposition troop cleanly facing the wall right before hurl
troop1.body.position.set(testSpotX + bOutX * 1.5, testSpotY + 2.4, testSpotZ + bOutZ * 1.5);
troop1._prevX = troop1.body.position.x; troop1._prevZ = troop1.body.position.z;
camera.position.set(testSpotX + bOutX * 7, testSpotY + 2.6, testSpotZ + bOutZ * 7);
camera.lookAt(targetObb.x, testSpotY + 2.6, targetObb.z);
camera.updateMatrixWorld(true);
const hpBeforeThrow = troop1.hp;
releaseHeldThrow();
check(!tk.held && !troop1.held && troop1.tkState === 'throw' && troop1.tumbleActive === true,
  `State 2 [throw]: troop launched into ballistic tumble (tkState=${troop1.tkState})`);
check(impulses.some(i => i.kind === 'throw'), 'State 2 [throw]: fired rebel-hand throw impulse');

let maxTumbleSpin = 0;
for (let i = 0; i < 160; i++) {
  stepSim(1);
  const spin = Math.abs(troop1.tumblePitch) + Math.abs(troop1.tumbleRoll);
  if (spin > maxTumbleSpin) maxTumbleSpin = spin;
}
check(maxTumbleSpin > 0.8, `State 2 [throw]: physics tumble rotated troop mid-flight (maxAngle=${maxTumbleSpin.toFixed(2)} rad)`);
check(troop1.wallHits >= 1, `State 2 [throw]: collided with Master Planner OBB building wall (wallHits=${troop1.wallHits})`);
check(troop1.groundHits >= 1, `State 2 [throw]: registered ground collision impact (groundHits=${troop1.groundHits})`);
check(troop1.hp < hpBeforeThrow, `State 2 [throw]: wall & ground impacts dealt damage (hp ${hpBeforeThrow} -> ${troop1.hp.toFixed(1)})`);
check(!enemyInsideBuilding(troop1.body.position.x, troop1.body.position.z, 0.2),
  'State 2 [throw]: thrown troop did not tunnel inside building');
// Step a bit more for full upright recovery
stepSim(90);
check(!troop1.tumbleActive && troop1.tkState === 'none' && Math.abs(troop1.tilt.rotation.x) < 0.05,
  `State 2 [throw]: troop smoothly recovered upright after landing (tkState=${troop1.tkState}, tumble=${troop1.tumbleActive})`);

// State 3: Push (targeted TK shove)
const troopPush = spawnEnemy(24, 38, 'cop');
troopPush.body.position.set(24, enemyGroundHeight(24, 38) + troopPush.lift, 38);
troopPush._prevX = 24; troopPush._prevZ = 38;
troopPush.hp = 200; troopPush.maxHp = 200;
camera.position.set(24, enemyGroundHeight(24, 38) + 1.8, 43);
camera.lookAt(24, enemyGroundHeight(24, 38) + 1.4, 38);
camera.updateMatrixWorld(true);
player.pos.copy(camera.position);
tk.energy = tkEnergyMax();
tk.shockCd = 0;
tk.target = { kind: 'enemy', rec: troopPush, body: troopPush.body, point: troopPush.body.position.clone(), dist: 5 };
impulses.length = 0;
const hpBeforePush = troopPush.hp;
tryShove();
check(troopPush.tkState === 'push' && troopPush.tumbleActive === true && troopPush.vy > 1.0,
  `State 3 [push]: shove set tkState='push' with upward pop & tumble (vy=${troopPush.vy.toFixed(2)})`);
check(troopPush.hp < hpBeforePush, `State 3 [push]: shove dealt damage (${hpBeforePush} -> ${troopPush.hp.toFixed(1)})`);
check(impulses.some(i => i.kind === 'push'), 'State 3 [push]: fired rebel-hand push impulse');
let pushTumbleAngle = 0;
for (let i = 0; i < 60; i++) {
  stepSim(1);
  pushTumbleAngle = Math.max(pushTumbleAngle, Math.abs(troopPush.tumblePitch) + Math.abs(troopPush.tumbleRoll));
}
check(pushTumbleAngle > 0.5, `State 3 [push]: pushed troop physically tumbled (maxAngle=${pushTumbleAngle.toFixed(2)} rad)`);

// ---------- 4. States 4 & 5: 10m-Radius Multi-Target Heavy Grab & Heavy Grab Throw ----------
// Set up open plaza center with 3 troops + 1 test-fixture vehicle + 1 prop INSIDE 10m,
// and 1 troop + 1 test-fixture vehicle OUTSIDE 10m (>13m away).
const hCenter = new THREE.Vector3(0, enemyGroundHeight(0, 0) + 1.0, 0);
const hTroopsIn = [
  spawnEnemy(-3, 2, 'rebel'),
  spawnEnemy(3, -2, 'cop'),
  spawnEnemy(5, 4, 'enforcer'),
];
hTroopsIn[0].body.position.set(-3, enemyGroundHeight(-3, 2) + hTroopsIn[0].lift, 2);
hTroopsIn[1].body.position.set(3, enemyGroundHeight(3, -2) + hTroopsIn[1].lift, -2);
hTroopsIn[2].body.position.set(5, enemyGroundHeight(5, 4) + hTroopsIn[2].lift, 4);
for (const e of hTroopsIn) { e.hp = 260; e.maxHp = 260; e._prevX = e.body.position.x; e._prevZ = e.body.position.z; }

const hTroopOut = spawnEnemy(15, 0, 'rebel_rifle');
hTroopOut.body.position.set(15, enemyGroundHeight(15, 0) + hTroopOut.lift, 0);
hTroopOut._prevX = 15; hTroopOut._prevZ = 0;

// Test-only vehicle fixtures (does NOT spawn vehicles in game code!)
function makeTestCar(name, x, z) {
  const g = new THREE.Group();
  g.position.set(x, enemyGroundHeight(x, z) + 0.85, z);
  scene.add(g);
  const b = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC });
  b.addShape(new CANNON.Box(new CANNON.Vec3(1.0, 0.8, 2.2)));
  b.position.set(x, enemyGroundHeight(x, z) + 0.85, z);
  PHYS_WORLD.addBody(b);
  const rec = {
    name, group: g, parent: scene, body: b, proxy: null, mass: 1300,
    held: false, flying: false, dead: false,
    home: new THREE.Vector3(x, b.position.y, z), homeQ: new THREE.Quaternion(),
  };
  b.__car = rec;
  cars.push(rec);
  return rec;
}
const carIn = makeTestCar('test_sedan_in', -4, -3);
const carOut = makeTestCar('test_sedan_out', -15, 0);

// Test dynamic prop inside 10m
const propBody = new CANNON.Body({ mass: 8, type: CANNON.Body.DYNAMIC });
propBody.addShape(new CANNON.Box(new CANNON.Vec3(0.4, 0.4, 0.4)));
propBody.position.set(1, enemyGroundHeight(1, -4) + 0.5, -4);
PHYS_WORLD.addBody(propBody);
globalThis.propBodies = [{ type: 'crate', mass: 8, support: 0.4, body: propBody, dead: false }];

// Aim at open center (NO building target!) in heavy grab mode
camera.position.set(0, hCenter.y + 2.0, 11);
camera.lookAt(hCenter.x, hCenter.y, hCenter.z);
camera.updateMatrixWorld(true);
player.pos.copy(camera.position);

tk.energy = tkEnergyMax();
tk.heavyGrab = true;
tk.target = null; // explicitly NOT aiming at a building!
impulses.length = 0;
const seized = seizeHeavyRadius(hCenter, 10);
check(seized && !!tk.held && tk.held.kind === 'heavy_group' && tk.held.heavyPull === true,
  `State 4 [heavy_grab]: captured heavy_group without aiming at a building (members=${tk.held ? tk.held.members.length : 0})`);
check(hTroopsIn.every(e => e.held && e.tkState === 'heavy_grab'),
  'State 4 [heavy_grab]: all 3 troops within 10m captured with tkState=heavy_grab');
check(carIn.held === true, 'State 4 [heavy_grab]: vehicle entity within 10m captured');
check(tk.held.members.some(m => m.kind === 'prop' && m.body === propBody),
  'State 4 [heavy_grab]: dynamic prop within 10m captured');
check(!hTroopOut.held && !carOut.held,
  'State 4 [heavy_grab]: troop & vehicle outside 10m radius were NOT captured');
check(impulses.some(i => i.kind === 'heavy_grab'), 'State 4 [heavy_grab]: fired rebel-hand heavy_grab impulse');

// Hold & lift cluster upward
camera.lookAt(0, hCenter.y + 4.5, -6);
camera.updateMatrixWorld(true);
const carY0 = carIn.body.position.y;
const troopY0 = hTroopsIn[0].body.position.y;
stepSim(30);
check(carIn.body.position.y > carY0 + 0.6 && hTroopsIn[0].body.position.y > troopY0 + 0.6,
  `State 4 [heavy_grab]: lifted multi-target cluster into air (car +${(carIn.body.position.y - carY0).toFixed(2)}m, troop +${(hTroopsIn[0].body.position.y - troopY0).toFixed(2)}m)`);

// State 5: Heavy Grab Throw (RMB) — launches ALL troops, vehicle & prop simultaneously!
impulses.length = 0;
camera.lookAt(0, hCenter.y + 3.0, -25);
camera.updateMatrixWorld(true);
releaseHeldThrow();
check(!tk.held, 'State 5 [heavy_throw]: cleared tk.held on heavy grab throw');
check(impulses.some(i => i.kind === 'heavy_throw'), 'State 5 [heavy_throw]: fired rebel-hand heavy_throw impulse');
check(hTroopsIn.every(e => !e.held && e.tkState === 'heavy_throw' && e.tumbleActive && Math.hypot(e.kbx, e.kbz) > 12),
  'State 5 [heavy_throw]: all 3 captured troops launched into heavy_throw ballistic tumble');
check(carIn.held === false && carIn.flying === true && Math.hypot(carIn.body.velocity.x, carIn.body.velocity.z) > 10,
  `State 5 [heavy_throw]: captured vehicle launched ballistically (flying=${carIn.flying}, spd=${Math.hypot(carIn.body.velocity.x, carIn.body.velocity.z).toFixed(1)} m/s)`);
check(propBody.type === CANNON.Body.DYNAMIC && propBody.velocity.length() > 10,
  `State 5 [heavy_throw]: captured prop launched dynamically (spd=${propBody.velocity.length().toFixed(1)} m/s)`);

// Simulate flight -> troops hit ground/buildings and take impact damage; car lands hard and explodes!
stepSim(140);
const heavyTroopSummary = hTroopsIn.map(e => `hp=${e.hp.toFixed(0)}/gh=${e.groundHits || 0}/wh=${e.wallHits || 0}/y=${e.body.position.y.toFixed(1)}`).join(', ');
const heavyTroopImpacts = hTroopsIn.reduce((s, e) => s + (e.groundHits || 0) + (e.wallHits || 0), 0);
check(heavyTroopImpacts >= 3,
  `State 5 [heavy_throw]: heavy-thrown troops registered collision impacts (total=${heavyTroopImpacts}; ${heavyTroopSummary})`);
check(hTroopsIn.every(e => e.hp < 260),
  'State 5 [heavy_throw]: all 3 heavy-thrown troops took collision impact damage');
check(carIn.dead === true && carIn.flying === false,
  `State 5 [heavy_throw]: thrown vehicle exploded on hard ground impact (dead=${carIn.dead}, flying=${carIn.flying}, y=${carIn.body.position.y.toFixed(2)}, vy=${carIn.body.velocity.y.toFixed(2)})`);

// Cleanup test cars from Lv 1 test
cars.length = 0;

// ---------- 4b. Level 100 High-Upgrade Heavy Grab Pull-In & Capped Normalized Throw Arc ----------
{
  const savedLevel = prog.level;
  prog.level = 100;
  tk.energy = tkEnergyMax();
  tk.heavyGrab = true;
  tk.target = null;

  const lvCenter = new THREE.Vector3(0, enemyGroundHeight(0, 0) + 1.0, -6);
  const lvTroopA = spawnEnemy(-2.5, -5.0, 'enforcer');
  const lvTroopB = spawnEnemy(2.8, -7.5, 'cop');
  lvTroopA.body.position.set(-2.5, enemyGroundHeight(-2.5, -5.0) + lvTroopA.lift, -5.0);
  lvTroopB.body.position.set(2.8, enemyGroundHeight(2.8, -7.5) + lvTroopB.lift, -7.5);
  lvTroopA.hp = 300; lvTroopA.maxHp = 300;
  lvTroopB.hp = 300; lvTroopB.maxHp = 300;
  lvTroopA._prevX = lvTroopA.body.position.x; lvTroopA._prevZ = lvTroopA.body.position.z;
  lvTroopB._prevX = lvTroopB.body.position.x; lvTroopB._prevZ = lvTroopB.body.position.z;

  const lvCar = makeTestCar('test_sedan_lv100', 0.5, -6.5);
  const lvPropBody = new CANNON.Body({ mass: 10, type: CANNON.Body.DYNAMIC });
  lvPropBody.addShape(new CANNON.Box(new CANNON.Vec3(0.4, 0.4, 0.4)));
  lvPropBody.position.set(-1.0, enemyGroundHeight(-1.0, -4.0) + 0.5, -4.0);
  PHYS_WORLD.addBody(lvPropBody);
  globalThis.propBodies = [{ type: 'crate', mass: 10, support: 0.4, body: lvPropBody, dead: false }];

  // Camera 26m away: verify Lv 100 heavy grab reels targets briskly into staging range without oscillation
  camera.position.set(0, lvCenter.y + 2.2, 20);
  camera.lookAt(lvCenter.x, lvCenter.y, lvCenter.z);
  camera.updateMatrixWorld(true);
  player.pos.copy(camera.position);

  const distBeforePull = Math.hypot(lvCar.body.position.x - camera.position.x, lvCar.body.position.z - camera.position.z);
  const lvSeized = seizeHeavyRadius(lvCenter, 10);
  check(lvSeized && tk.held && tk.held.kind === 'heavy_group' && tk.holdDist <= 24.5,
    `Lv100 [heavy_grab]: seized 10m cluster & clamped holdDist (${tk.holdDist.toFixed(1)}m <= 24.5m)`);

  // Reel toward camera hold distance and step 35 frames
  tk.holdDist = 11.0;
  camera.lookAt(0, lvCenter.y + 4.0, -6);
  camera.updateMatrixWorld(true);
  const carYStart100 = lvCar.body.position.y;
  stepSim(35);
  const distAfterPull = Math.hypot(lvCar.body.position.x - camera.position.x, lvCar.body.position.z - camera.position.z);
  const pullDelta = distBeforePull - distAfterPull;
  check(pullDelta > 6.0 && lvCar.body.position.y > carYStart100 + 1.0 &&
        Number.isFinite(lvCar.body.position.x + lvTroopA.body.position.y + lvPropBody.position.z),
    `Lv100 [heavy_grab]: reeled heavy cluster briskly into position (pull=${pullDelta.toFixed(2)}m, lift=+${(lvCar.body.position.y - carYStart100).toFixed(2)}m)`);

  // Heavy throw at Lv 100: powerful, normalized, capped speeds + natural gravity arc
  camera.lookAt(0, lvCenter.y + 2.5, -30);
  camera.updateMatrixWorld(true);
  releaseHeldThrow();

  const carLaunchSpd100 = Math.hypot(lvCar.body.velocity.x, lvCar.body.velocity.y, lvCar.body.velocity.z);
  const troopLaunchSpd100 = Math.hypot(lvTroopA.kbx, lvTroopA.vy, lvTroopA.kbz);
  const propLaunchSpd100 = lvPropBody.velocity.length();
  check(carLaunchSpd100 >= 20.0 && carLaunchSpd100 <= 25.5 &&
        troopLaunchSpd100 >= 22.0 && troopLaunchSpd100 <= 29.5 &&
        propLaunchSpd100 >= 24.0 && propLaunchSpd100 <= 32.5,
    `Lv100 [heavy_throw]: capped normalized launch speeds (car=${carLaunchSpd100.toFixed(1)}, troop=${troopLaunchSpd100.toFixed(1)}, prop=${propLaunchSpd100.toFixed(1)} m/s)`);

  // Sample vertical velocity over 15 frames while airborne -> natural downward gravity arc
  const vy0Car = lvCar.body.velocity.y;
  const vy0Troop = lvTroopA.vy;
  stepSim(15);
  const vy15Car = lvCar.body.velocity.y;
  const vy15Troop = lvTroopA.vy;
  check(vy15Car < vy0Car - 2.0 && vy15Troop < vy0Troop - 2.0,
    `Lv100 [heavy_throw]: projectiles arc naturally under world gravity (car vy ${vy0Car.toFixed(1)}->${vy15Car.toFixed(1)}, troop vy ${vy0Troop.toFixed(1)}->${vy15Troop.toFixed(1)})`);

  // Finish flight -> collision impacts + vehicle explosion still trigger reliably
  stepSim(125);
  check(lvTroopA.hp < 300 && lvTroopB.hp < 300 && lvCar.dead === true && lvCar.flying === false,
    `Lv100 [heavy_throw]: preserved troop impact damage (${lvTroopA.hp.toFixed(0)}/${lvTroopB.hp.toFixed(0)}) and vehicle explosion (dead=${lvCar.dead})`);

  cars.length = 0;
  globalThis.propBodies = [];
  prog.level = savedLevel;
  tk.heavyGrab = false;
}

// ---------- 5. Reset & Finite Transform Safety ----------
resetEnemies();
let allFinite = true;
for (const e of enemies) {
  const p = e.body.position;
  const r = e.tilt.rotation;
  if (!Number.isFinite(p.x + p.y + p.z + r.x + r.y + r.z)) allFinite = false;
}
check(allFinite, 'all enemy positions and tumble rotations remain finite after resetEnemies()');

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

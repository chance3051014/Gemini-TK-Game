// Headless check: enemy-driven enforcer vehicles, unified wanted/alert escalation,
// unobstructed sight-cone witnessing for all 5 TK abilities, unit damage escalation,
// LOS break behind Master Planner buildings -> flashing/searching cooldown -> peaceful patrol,
// HUD #alertTag state classes, and 10m multi-target heavy grab/throw on troops + live vehicles.
// Run: node verify_wanted_vehicles.js  (auto-discovered by check.js)
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();

// Track #alertTag and minimal HUD elements so uiUpdate() runs end-to-end
const domById = new Map();
function makeMockEl(id) {
  const classes = new Set(id === 'alertTag' || id === 'bossBar' || id === 'toast' ? ['hidden'] : []);
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    style: {},
    classList: {
      add(...cs) { for (const c of cs) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      toggle(c, force) {
        const on = force !== undefined ? !!force : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains(c) { return classes.has(c); },
      _set: classes,
    },
    addEventListener() {},
    querySelector() { return makeMockEl(id + '_child'); },
    querySelectorAll() { return []; },
    getContext() {
      const grad = { addColorStop() {} };
      return new Proxy({}, {
        get(_, prop) {
          if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => grad;
          return () => {};
        },
        set() { return true; },
      });
    },
  };
  domById.set(id, el);
  return el;
}
const origGetEl = global.document.getElementById;
global.document.getElementById = (id) => domById.get(id) || makeMockEl(id);
global.document.querySelectorAll = () => [];

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/master_planner.js',
  'js/world.js',
  'js/vehicles.js',
  'js/progression.js',
  'js/occupation.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/env_forces.js',
  'js/tk.js',
  'js/ui.js',
]);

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

// Headless runtime stubs
const damageLog = [];
globalThis.player = {
  dead: false, hp: 100, maxHp: 100,
  pos: new THREE.Vector3(SPAWN.x, 1.7, SPAWN.z),
  vel: new THREE.Vector3(), yaw: 0, pitch: 0,
};
globalThis.skillUnlocked = (id) => id === 'shove' || id === 'hurl';
globalThis.denySkill = () => {};
globalThis.audioDenied = () => {};
globalThis.audioGrab = () => {};
globalThis.audioThrow = () => {};
globalThis.audioUi = () => {};
globalThis.audioShove = () => {};
globalThis.audioBreak = () => {};
globalThis.audioLevelUp = () => {};
globalThis.audioExplosion = () => {};
globalThis.audioExplode = () => {};
globalThis.audioLand = () => {};
globalThis.audioEnemyShot = () => {};
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxTkMotes = () => {};
globalThis.fxImpact = () => {};
globalThis.fxSparks = () => {};
globalThis.fxDebris = () => {};
globalThis.fxExplosion = () => {};
globalThis.fxShockwave = () => {};
globalThis.fxMuzzle = () => {};
globalThis.shakeCamera = () => {};
globalThis.damagePlayer = (amt, src) => { damageLog.push({ amt, src }); };
globalThis.spawnDamageNumber = () => {};
globalThis.fpTriggerImpulse = () => {};
globalThis.addRadarBlip = () => {};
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
globalThis.natureConceal = () => 0;
globalThis.envResources = { metal: 0, stone: 0, wood: 0, glass: 0 };

MASTER_PLANNER.evaluateGlobalPlan({ force: true });
initUI();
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
    updateSentries(dt, simClock);
    if (typeof updateShockwaves === 'function') updateShockwaves(dt);
    carsUpdate(dt, simClock);
    uiUpdate(dt);
    if (typeof pendingBodyRemovals !== 'undefined' && pendingBodyRemovals.length) {
      for (const b of pendingBodyRemovals) {
        try { PHYS_WORLD.removeBody(b); } catch (_) {}
      }
      pendingBodyRemovals.length = 0;
    }
  }
}

const alertTag = document.getElementById('alertTag');

// ---------- 1. Enforcer Vehicle Spawn & Visual Integrity ----------
initEnemies();
initEnforcerVehicles();
check(cars.length === ENFORCER_VEHICLES.routes.length && cars.length >= 4,
  `spawned ${cars.length} enemy-driven enforcer vehicles`);
let allCombinePatrol = true, anyInBuilding = false, anyBadMat = false, allFinite = true;
for (const c of cars) {
  if (c.driver !== 'combine' || c.aiState !== 'patrol') allCombinePatrol = false;
  const p = c.body.position;
  if (!Number.isFinite(p.x + p.y + p.z)) allFinite = false;
  if (vehicleFindWallContact(p.x, p.y, p.z, 1.2)) anyInBuilding = true;
  if (!c.sirenMatL || !c.sirenMatR || !c.wheels || c.wheels.length !== 4) allFinite = false;
  c.group.traverse((o) => {
    if (o.isMesh && o.material && o.material.side !== THREE.FrontSide) anyBadMat = true;
  });
}
check(allCombinePatrol, 'all enforcer vehicles start in peaceful patrol under Combine control');
check(!anyInBuilding, 'zero enforcer vehicles spawned inside Master Planner buildings');
check(allFinite && !anyBadMat, 'all enforcer vehicle rigs have finite transforms, 4 wheels, siren lightbar, and THREE.FrontSide');

// ---------- 2. Street Patrol, Avoidance & Civilian Yielding ----------
const startPositions = cars.map(c => ({ x: c.body.position.x, z: c.body.position.z }));
player.pos.set(0, 1.7, 0);
stepSim(360); // 6 seconds
let minTravel = Infinity, clippedDuringPatrol = false;
for (let i = 0; i < cars.length; i++) {
  const c = cars[i];
  const d = Math.hypot(c.body.position.x - startPositions[i].x, c.body.position.z - startPositions[i].z);
  if (d < minTravel) minTravel = d;
  if (vehicleFindWallContact(c.body.position.x, c.body.position.y, c.body.position.z, 1.0)) clippedDuringPatrol = true;
}
check(minTravel > 20, `all enforcer cruisers actively patrol streets (minTravel=${minTravel.toFixed(1)}m in 6s)`);
check(!clippedDuringPatrol, 'zero enforcer vehicles clipped into buildings during street patrol');

// Yield to peaceful civilian player standing directly ahead of cruiser 0
const cruiser0 = cars[0];
const fx0 = Math.sin(cruiser0.yaw), fz0 = Math.cos(cruiser0.yaw);
player.pos.set(cruiser0.body.position.x + fx0 * 7.5, vehicleGroundHeight(cruiser0.body.position.x, cruiser0.body.position.z) + 1.0, cruiser0.body.position.z + fz0 * 7.5);
damageLog.length = 0;
stepSim(90); // 1.5s
check(wantedLevel() === 0 && wantedState() === 'peaceful',
  `civilian standing in front of patrolling cruiser stays peaceful (wl=${wantedLevel()}, state=${wantedState()})`);
check(cruiser0.speed < 2.0 && damageLog.length === 0,
  `peaceful patrolling cruiser brakes/yields to civilian player (spd=${cruiser0.speed.toFixed(2)} m/s, dmgEvents=${damageLog.length})`);

// ---------- 3. Peaceful State Around Patrolling Troops & HUD Hidden ----------
const troopA = enemies.find(e => e.faction === 'combine' && !e.dead);
player.pos.set(troopA.body.position.x + 6, troopA.body.position.y, troopA.body.position.z);
stepSim(120); // 2s
check(wantedLevel() === 0 && wantedState() === 'peaceful',
  'troops treat non-aggressive player at 6m as an ordinary civilian');
check(troopA.aiState === 'patrol' && cruiser0.aiState === 'patrol',
  `both troop (${troopA.aiState}) and enforcer vehicle (${cruiser0.aiState}) stay in patrol`);
check(alertTag.classList.contains('hidden'),
  'HUD #alertTag stays hidden during peaceful patrol');

// ---------- 4. Unobserved TK Behind a Master Planner Building Stays Peaceful ----------
const mpBldgs = (MASTER_PLANNER.spatial.byLayer.get('building') || []).filter(r => r && r.obb && r.obb.hx >= 4 && r.obb.hz >= 4);
check(mpBldgs.length > 0, `found ${mpBldgs.length} Master Planner buildings for LOS occlusion tests`);

// Pick a street-facing building with clear open street in front and clean space behind
let bObb = null, nx = 0, nz = 1, frontX = 0, frontZ = 0, backX = 0, backZ = 0, openX = 0, openZ = 0;
for (const rec of mpBldgs) {
  const o = rec.obb;
  // Test +Z and -Z local faces
  for (const sgn of [1, -1]) {
    const fnx = o.sin * sgn, fnz = o.cos * sgn;
    const fx = o.x + fnx * (o.hz + 4.0), fz = o.z + fnz * (o.hz + 4.0);
    const bx = o.x - fnx * (o.hz + 4.0), bz = o.z - fnz * (o.hz + 4.0);
    const ox = o.x + fnx * (o.hz + 13.0), oz = o.z + fnz * (o.hz + 13.0);
    const carX = fx + o.cos * 3.5, carZ = fz - o.sin * 3.5;
    if (enemyInsideBuilding(fx, fz, 1.5) || enemyInsideBuilding(bx, bz, 1.5) ||
        enemyInsideBuilding(ox, oz, 1.5) || vehicleFindWallContact(carX, vehicleGroundHeight(carX, carZ) + 0.9, carZ, 1.5)) {
      continue;
    }
    const fy = enemyGroundHeight(fx, fz) + 1.5;
    const by = enemyGroundHeight(bx, bz) + 1.5;
    const oy = enemyGroundHeight(ox, oz) + 1.5;
    if (losBlocked(fx, fy, fz, bx, by, bz) &&
        !losBlocked(fx, fy, fz, ox, oy, oz) &&
        !losBlocked(carX, fy, carZ, ox, oy, oz)) {
      bObb = o; nx = fnx; nz = fnz;
      frontX = fx; frontZ = fz; backX = bx; backZ = bz; openX = ox; openZ = oz;
      break;
    }
  }
  if (bObb) break;
}
check(!!bObb, 'selected street-facing Master Planner building with unobstructed front and occluded rear');

// Move all other units far away so only our controlled observers near bObb matter
function parkAllUnitsFar() {
  for (const e of enemies) {
    if (e.dead) continue;
    e.body.position.set(175, enemyGroundHeight(175, 175) + e.lift, 175);
    e.hx = 175; e.hz = 175;
    e.provoked = false;
    e.aiState = 'patrol';
  }
  for (const c of cars) {
    if (c.dead) continue;
    c.body.position.set(-175, vehicleGroundHeight(-175, -175) + 0.9, -175);
    c.speed = 0; c.aiState = 'patrol';
  }
}

parkAllUnitsFar();
sentryStandDown();
occupationResetAlert();

const obsTroop = enemies[0];
const obsCar = cars[0];
const frontY = enemyGroundHeight(frontX, frontZ);
const backY = enemyGroundHeight(backX, backZ);
const openY = enemyGroundHeight(openX, openZ);
const obsCarX = frontX + bObb.cos * 3.5;
const obsCarZ = frontZ - bObb.sin * 3.5;

obsTroop.body.position.set(frontX, frontY + obsTroop.lift, frontZ);
obsTroop.hx = frontX; obsTroop.hz = frontZ;
obsTroop.facingYaw = Math.atan2(backX - frontX, backZ - frontZ); // facing straight toward building / player

obsCar.body.position.set(obsCarX, frontY + 0.9, obsCarZ);
obsCar.yaw = Math.atan2(backX - obsCarX, backZ - obsCarZ);
obsCar.speed = 0;

player.pos.set(backX, backY + 1.0, backZ);
check(losBlocked(obsTroop.body.position.x, obsTroop.body.position.y + 0.6, obsTroop.body.position.z, player.pos.x, player.pos.y + 1.1, player.pos.z),
  'Master Planner building OBB blocks LOS between observer troop and player on opposite side');
check(!unitCanSeePlayer(obsTroop.body.position.x, obsTroop.body.position.y + 0.6, obsTroop.body.position.z, obsTroop.facingYaw, WANTED.troopSightRange, WANTED.troopSightHalfFov),
  'observer troop sight cone returns false behind building');
check(!unitCanSeePlayer(obsCar.body.position.x, obsCar.body.position.y + 1.1, obsCar.body.position.z, obsCar.yaw, WANTED.vehicleSightRange, WANTED.vehicleSightHalfFov),
  'enforcer vehicle sight cone returns false behind building');

for (const verb of ['grab', 'push', 'throw', 'heavy_grab', 'heavy_throw']) {
  wantedWitnessTelekinesis(verb, player.pos);
}
check(wantedLevel() === 0 && wantedState() === 'peaceful',
  'all 5 TK abilities performed out of sight behind building keep wanted level at 0');

// ---------- 5. Witnessed TK in Unobstructed Sight Cone (All 5 Verbs) & Unit Damage ----------
// Move player onto the SAME open side of the building, directly in front of obsCar & obsTroop
player.pos.set(openX, openY + 1.0, openZ);
obsTroop.facingYaw = Math.atan2(openX - obsTroop.body.position.x, openZ - obsTroop.body.position.z);
obsCar.yaw = Math.atan2(openX - obsCar.body.position.x, openZ - obsCar.body.position.z);

check(unitCanSeePlayer(obsTroop.body.position.x, obsTroop.body.position.y + 0.6, obsTroop.body.position.z, obsTroop.facingYaw, WANTED.troopSightRange, WANTED.troopSightHalfFov),
  'observer troop has unobstructed sight cone to player in the open');
check(unitCanSeePlayer(obsCar.body.position.x, obsCar.body.position.y + 1.1, obsCar.body.position.z, obsCar.yaw, WANTED.vehicleSightRange, WANTED.vehicleSightHalfFov),
  'enforcer vehicle has unobstructed sight cone to player in the open');

// Test each of the 5 TK verbs witnessed in unobstructed sight cone using real TK actions on a neutral prop
const dummyPropBody = new CANNON.Body({ mass: 6, type: CANNON.Body.DYNAMIC });
dummyPropBody.addShape(new CANNON.Box(new CANNON.Vec3(0.4, 0.4, 0.4)));
PHYS_WORLD.addBody(dummyPropBody);
const dummyPropRec = { type: 'crate', mass: 6, support: 0.4, body: dummyPropBody, dead: false };
globalThis.propBodies = [dummyPropRec];

function resetOpenSightTest() {
  if (tk.held) releaseHeld(false);
  sentryStandDown();
  occupationResetAlert();
  tk.energy = tkEnergyMax();
  tk.shockCd = 0;
  obsTroop.body.position.set(frontX, frontY + obsTroop.lift, frontZ);
  obsTroop.facingYaw = Math.atan2(openX - frontX, openZ - frontZ);
  obsCar.body.position.set(frontX + bObb.cos * 4, frontY + 0.9, frontZ - bObb.sin * 4);
  obsCar.yaw = Math.atan2(openX - obsCar.body.position.x, openZ - obsCar.body.position.z);
  dummyPropBody.position.set(openX + nx * 3.5, openY + 0.6, openZ + nz * 3.5);
  dummyPropBody.velocity.set(0, 0, 0);
  camera.position.set(openX, openY + 1.8, openZ);
  camera.lookAt(dummyPropBody.position.x, dummyPropBody.position.y, dummyPropBody.position.z);
  camera.updateMatrixWorld(true);
  player.pos.set(openX, openY + 1.0, openZ);
}

// 5a: grab
resetOpenSightTest();
seizeTarget({ kind: 'prop', rec: dummyPropRec, body: dummyPropBody, point: new THREE.Vector3(dummyPropBody.position.x, dummyPropBody.position.y, dummyPropBody.position.z), dist: 3.5 });
check(wantedLevel() >= 1 && wantedState() === 'pursuit',
  `witnessed TK [grab] triggers wanted pursuit (wl=${wantedLevel()}, state=${wantedState()})`);

// 5b: throw (releaseHeldThrow after clearing wanted first)
sentryStandDown();
occupationResetAlert();
releaseHeldThrow();
check(wantedLevel() >= 1 && wantedState() === 'pursuit',
  `witnessed TK [throw] triggers wanted pursuit (wl=${wantedLevel()}, state=${wantedState()})`);

// 5c: push (tryShove)
resetOpenSightTest();
tk.target = { kind: 'prop', rec: dummyPropRec, body: dummyPropBody, point: new THREE.Vector3(dummyPropBody.position.x, dummyPropBody.position.y, dummyPropBody.position.z), dist: 3.5 };
tryShove();
check(wantedLevel() >= 1 && wantedState() === 'pursuit',
  `witnessed TK [push] triggers wanted pursuit (wl=${wantedLevel()}, state=${wantedState()})`);

// 5d: heavy_grab (seizeHeavyRadius)
resetOpenSightTest();
tk.heavyGrab = true;
seizeHeavyRadius(new THREE.Vector3(dummyPropBody.position.x, dummyPropBody.position.y, dummyPropBody.position.z), 6);
check(wantedLevel() >= 1 && wantedState() === 'pursuit',
  `witnessed TK [heavy_grab] triggers wanted pursuit (wl=${wantedLevel()}, state=${wantedState()})`);

// 5e: heavy_throw (releaseHeldThrow on heavy_group)
sentryStandDown();
occupationResetAlert();
releaseHeldThrow();
check(wantedLevel() >= 1 && wantedState() === 'pursuit',
  `witnessed TK [heavy_throw] triggers wanted pursuit (wl=${wantedLevel()}, state=${wantedState()})`);

// 5f: Direct unit damage on troop & enforcer vehicle escalates wanted & drives active pursuit + HUD
resetOpenSightTest();
damageEnemy(obsTroop, 15, obsTroop.body.position);
const wlAfterTroopDmg = wantedLevel();
damageCar(obsCar, 60, obsCar.body.position);
const wlAfterCarDmg = wantedLevel();
stepSim(20);
check(wlAfterTroopDmg >= 1 && wlAfterCarDmg >= wlAfterTroopDmg,
  `unit damage escalates wanted level (troopDmg->wl=${wlAfterTroopDmg}, carDmg->wl=${wlAfterCarDmg})`);
check(wantedState() === 'pursuit' && (obsTroop.aiState === 'chase' || obsTroop.aiState === 'attack') && obsCar.aiState === 'pursue',
  `active pursuit across troop (${obsTroop.aiState}) and enforcer vehicle (${obsCar.aiState})`);
check(!alertTag.classList.contains('hidden') && alertTag.classList.contains('pursuit') && !alertTag.classList.contains('searching'),
  `HUD #alertTag reflects active pursuit (classes=[${[...alertTag.classList._set].join(',')}])`);

// ---------- 6. Break LOS Behind Building -> Searching Cooldown -> Re-Spot -> Full Clear ----------
// Put player behind bObb where NO unit has LOS, and keep obsCar/obsTroop on front side
obsTroop.body.position.set(frontX, frontY + obsTroop.lift, frontZ);
obsCar.body.position.set(frontX + bObb.cos * 4, frontY + 0.9, frontZ - bObb.sin * 4);
obsCar.speed = 0;
player.pos.set(backX, backY + 1.0, backZ);

// Step past WANTED.losGraceT (2.0s) while keeping units on front side so they don't wrap around in 2.5s
for (let i = 0; i < 150; i++) {
  obsTroop.body.position.set(frontX, frontY + obsTroop.lift, frontZ);
  obsCar.body.position.set(frontX + bObb.cos * 4, frontY + 0.9, frontZ - bObb.sin * 4);
  stepSim(1);
}
check(wantedState() === 'searching' && wantedSearchFrac() > 0 && wantedSearchFrac() <= 1,
  `breaking LOS enters searching cooldown (state=${wantedState()}, frac=${wantedSearchFrac().toFixed(2)})`);
check(!alertTag.classList.contains('hidden') && alertTag.classList.contains('searching') && !alertTag.classList.contains('pursuit'),
  `HUD #alertTag flashes searching state (classes=[${[...alertTag.classList._set].join(',')}], html has SEARCHING=${alertTag.innerHTML.includes('SEARCHING')})`);
check(obsTroop.aiState === 'search' && obsCar.aiState === 'search',
  `units switch into search state while player is hidden (troop=${obsTroop.aiState}, car=${obsCar.aiState})`);

// Re-spot mid-search: step out into obsCar's unobstructed sight cone -> immediately snaps back to pursuit
player.pos.set(openX, openY + 1.0, openZ);
obsCar.yaw = Math.atan2(openX - obsCar.body.position.x, openZ - obsCar.body.position.z);
stepSim(15);
check(wantedState() === 'pursuit' && alertTag.classList.contains('pursuit') && !alertTag.classList.contains('searching'),
  `re-spotting mid-search snaps immediately back to active pursuit (state=${wantedState()})`);

// Hide behind building again and wait out full search cooldown -> clears completely back to peaceful patrol
player.pos.set(backX, backY + 1.0, backZ);
const totalHideSec = WANTED.losGraceT + WANTED.searchTimeBase + wantedLevel() * WANTED.searchTimePerLv + 3.0;
const totalHideFrames = Math.ceil(totalHideSec * 60);
for (let i = 0; i < totalHideFrames; i++) {
  // Keep observer units on the occluded side and all other units parked far away so player stays unseen for the full evade window
  for (const e of enemies) {
    if (e === obsTroop || e.dead) continue;
    e.body.position.set(175, enemyGroundHeight(175, 175) + e.lift, 175);
  }
  for (const c of cars) {
    if (c === obsCar || c.dead) continue;
    c.body.position.set(-175, vehicleGroundHeight(-175, -175) + 0.9, -175);
    c.speed = 0;
  }
  obsTroop.body.position.set(frontX, frontY + obsTroop.lift, frontZ);
  obsCar.body.position.set(obsCarX, frontY + 0.9, obsCarZ);
  obsCar.speed = 0;
  stepSim(1);
  if (wantedLevel() === 0 && wantedState() === 'peaceful') break;
}
stepSim(5);
check(wantedLevel() === 0 && wantedState() === 'peaceful',
  `wanted level cleared back to peaceful patrol after evasion cooldown (wl=${wantedLevel()}, state=${wantedState()})`);
check(alertTag.classList.contains('hidden'),
  'HUD #alertTag hides cleanly once wanted level clears');
check(obsTroop.aiState === 'patrol' && obsCar.aiState === 'patrol',
  `troop (${obsTroop.aiState}) and enforcer vehicle (${obsCar.aiState}) both returned to peaceful patrol`);

// ---------- 7. 10m Multi-Target Heavy Grab & Heavy Grab Throw on BOTH Troops & Live Enforcer Vehicles ----------
parkAllUnitsFar();
sentryStandDown();
occupationResetAlert();
globalThis.propBodies = [];

// Clear open intersection at (0, 0)
const centerY = enemyGroundHeight(0, 0);
const hTroop1 = enemies[0];
const hTroop2 = enemies[1];
const hTroopFar = enemies[2];
const hCarIn = cars[0];
const hCarFar = cars[1];

hTroop1.hp = 260; hTroop1.maxHp = 260;
hTroop2.hp = 260; hTroop2.maxHp = 260;
hTroop1.body.position.set(-3.5, centerY + hTroop1.lift, 2.5);
hTroop2.body.position.set(3.5, centerY + hTroop2.lift, -2.0);
hTroopFar.body.position.set(16.0, enemyGroundHeight(16, 0) + hTroopFar.lift, 0);

hCarIn.hp = hCarIn.maxHp; hCarIn.dead = false; hCarIn.held = false; hCarIn.flying = false;
hCarIn.body.type = CANNON.Body.KINEMATIC;
hCarIn.body.position.set(0.5, centerY + 0.9, -4.0);
hCarIn.body.velocity.set(0, 0, 0);
hCarIn.speed = 0;

hCarFar.body.position.set(-18.0, enemyGroundHeight(-18, 0) + 0.9, 0);
hCarFar.speed = 0;

camera.position.set(0, centerY + 2.2, 11.5);
camera.lookAt(0, centerY + 1.0, 0);
camera.updateMatrixWorld(true);
player.pos.set(0, centerY + 1.0, 11.5);

tk.energy = tkEnergyMax();
tk.heavyGrab = true;
tk.target = null;
const seized = seizeHeavyRadius(new THREE.Vector3(0, centerY + 1.0, 0), 10);
check(seized && tk.held && tk.held.kind === 'heavy_group',
  `10m heavy grab seized multi-target cluster (members=${tk.held ? tk.held.members.length : 0})`);
check(hTroop1.held && hTroop1.tkState === 'heavy_grab' && hTroop2.held && hTroop2.tkState === 'heavy_grab',
  '10m heavy grab captured both troops inside radius');
check(hCarIn.held === true,
  '10m heavy grab captured live enemy enforcer vehicle inside radius');
check(!hTroopFar.held && !hCarFar.held,
  '10m heavy grab excluded troop and enforcer vehicle outside 10m radius');

// Lift & throw the combined troop + enforcer vehicle cluster
camera.lookAt(0, centerY + 4.5, -8);
camera.updateMatrixWorld(true);
stepSim(25);
camera.lookAt(0, centerY + 2.5, -30);
camera.updateMatrixWorld(true);
releaseHeldThrow();
check(!tk.held, 'heavy grab throw released all captured targets');
check(hTroop1.tkState === 'heavy_throw' && hTroop1.tumbleActive && hTroop2.tkState === 'heavy_throw' && hTroop2.tumbleActive,
  'heavy grab throw launched both troops into ballistic tumble');
const carLaunchSpd = Math.hypot(hCarIn.body.velocity.x, hCarIn.body.velocity.z);
check(hCarIn.held === false && hCarIn.flying === true && carLaunchSpd > 8,
  `heavy grab throw launched live enforcer vehicle (flying=${hCarIn.flying}, spd=${carLaunchSpd.toFixed(1)} m/s)`);

stepSim(140);
check(hTroop1.hp < 260 && hTroop2.hp < 260,
  `heavy-thrown troops took impact damage (hp=${hTroop1.hp.toFixed(0)}, ${hTroop2.hp.toFixed(0)})`);
check(hCarIn.dead === true && hCarIn.flying === false,
  `heavy-thrown enforcer vehicle crashed and exploded (dead=${hCarIn.dead}, flying=${hCarIn.flying})`);

// ---------- 8. World Reset Restores Peaceful Enforcer Fleet ----------
resetEnforcerVehicles();
resetEnemies();
sentryStandDown();
occupationResetAlert();
stepSim(5);
check(cars.every(c => !c.dead && c.aiState === 'patrol' && c.hp === c.maxHp),
  'resetEnforcerVehicles restores all cruisers to full HP peaceful street patrol');
check(wantedLevel() === 0 && wantedState() === 'peaceful' && alertTag.classList.contains('hidden'),
  'world reset restores clean peaceful wanted state and hides HUD alert');

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

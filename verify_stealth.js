// ============================================================
// verify_stealth.js — Headless end-to-end verification for
// Stealth Pass 1 (Splinter Cell x TK Foundation):
//   1. Dual line-of-sight TK detection (object-only -> amber investigate,
//      both player + object -> red confirmed TK pursuit, scan & return)
//   2. Prop-impact sound distractions (through walls, mass/speed radius scaling,
//      live props.js ground landing hook)
//   3. Lightweight light/shadow/crouch visibility meter & sight-range scaling
//      + #stealthHud state labels
// ============================================================

const fs = require('fs');
const vm = require('vm');
const path = require('path');
process.on('uncaughtException', (err) => {
  console.error('ERR:', err && err.message);
  if (err && err.stack) console.error(err.stack.split('\n').filter(l => l.length < 240).join('\n'));
  process.exit(1);
});

function makeMockCanvas() {
  const baseCtx = {
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4) }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray((w || 128) * (h || 128) * 4) }),
  };
  const ctx2d = new Proxy(baseCtx, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
  return {
    width: 128, height: 128,
    style: {},
    getContext: () => ctx2d,
    addEventListener() {},
    requestPointerLock() {},
  };
}

function makeMockEl(id) {
  const classes = new Set();
  const el = {
    id: id || '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    classList: {
      add(...cs) { for (const c of cs) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      toggle(c, f) { if (f === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); },
      toArray() { return [...classes]; },
    },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    addEventListener() {},
    querySelector() { return makeMockEl('q'); },
    appendChild() {},
    getContext: makeMockCanvas().getContext,
    width: 180, height: 180,
  };
  return el;
}

const domEls = new Map();
function getEl(id) {
  if (!domEls.has(id)) domEls.set(id, makeMockEl(id));
  return domEls.get(id);
}

const ctx = vm.createContext({
  console, Math, Date, performance: { now: () => Date.now() },
  Float32Array, Uint8Array, Uint8ClampedArray, Uint16Array, Int32Array,
  Map, Set, WeakMap, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  setTimeout, clearTimeout, requestAnimationFrame: () => 0,
  window: {
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
    addEventListener() {},
  },
  document: {
    getElementById: (id) => getEl(id),
    createElement: (tag) => (tag === 'canvas' ? makeMockCanvas() : makeMockEl(tag)),
    querySelectorAll: () => [],
    addEventListener() {},
    pointerLockElement: null,
  },
});
ctx.window = ctx;
ctx.self = ctx;
ctx.addEventListener = () => {};
ctx.innerWidth = 1280;
ctx.innerHeight = 720;
ctx.devicePixelRatio = 1;

function load(rel) {
  const full = path.join(__dirname, rel);
  vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: rel });
}

load('lib/three.min.js');
load('lib/cannon.js');
load('js/config.js');
load('js/noise.js');

// Minimal stubs for world/audio/fx/rendering needed by lighting, props, enemies, sentries, player, ui
vm.runInContext(`
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  const renderer = {
    domElement: document.createElement('canvas'),
    toneMappingExposure: 1,
    capabilities: { getMaxAnisotropy: () => 4 },
  };
  const PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.gravity.set(0, -GRAVITY, 0);
  const COLLISION_BOXES = [];
  function forEachCollisionBox(minX, maxX, minZ, maxZ, fn) {
    for (let i = 0; i < COLLISION_BOXES.length; i++) {
      const b = COLLISION_BOXES[i];
      if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
      if (fn(b) === false) break;
    }
  }
  function heightAt() { return 0; }
  function surfaceHeightAt() { return 0; }
  function heightGrad() { return { x: 0, z: 0 }; }
  function distToRoad() { return 5; }
  function nearestRoadPoint(x, z) { return [x, z]; }
  function nearestRoad() { return null; }
  let _mockConceal = 0;
  function natureConceal() { return _mockConceal; }
  function makeRng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function surfMat(c, k, r, m) { return new THREE.MeshStandardMaterial({ color: c, roughness: r || 0.8, metalness: m || 0.1 }); }
  function MAT_GLASS() { return new THREE.MeshStandardMaterial({ color: 0x334455, emissive: 0x000000 }); }
  function MAT_EMBER() { return new THREE.MeshStandardMaterial({ color: 0xff5500, emissive: 0xff3300 }); }
  function markInstanceRange() {}
  function applyDynamicBodyDefaults(b) { b.linearDamping = 0.08; b.angularDamping = 0.25; }
  function settleDynamicBodyOnGround(b, groundH, dt) {
    const sup = 0.12;
    if (b.position.y <= groundH + sup && b.velocity.y < 0) {
      const imp = -b.velocity.y;
      b.position.y = groundH + sup;
      b.velocity.y = 0;
      return { grounded: true, impact: imp };
    }
    return { grounded: false, impact: 0 };
  }
  function audioUi() {}
  function audioStep() {}
  function audioLand() {}
  function audioExplode() {}
  function audioImpact() {}
  function audioShot() {}
  function audioDroneScan() {}
  function uiToast() {}
  function uiSetLock() {}
  function uiSyncGodMode() {}
  function drawMinimap() {}
  function awardTkXp() {}
  function skillUnlocked() { return false; }
  function denySkill() {}
  function initViewmodel() {}
  function updateViewmodel() {}
  function updateVitals() {}
  function fpTriggerImpulse() {}
  function damagePlayer() {}
  const prog = { level: 1, points: 0 };
  function xpFrac() { return 0; }
  function liftCap() { return 80; }
  const tk = { energy: 100, held: null, pullMode: false, heavyGrab: false, target: null, lastUseT: -99 };
  const cars = [];
  function MAT_WOOD() { return new THREE.MeshStandardMaterial({ color: 0x8b6b42 }); }
  function MAT_METAL() { return new THREE.MeshStandardMaterial({ color: 0x666e76 }); }
  function MAT_STONE() { return new THREE.MeshStandardMaterial({ color: 0x777777 }); }
  function charMat(spec, opts) { return new THREE.MeshStandardMaterial({ color: (spec && spec.base) || 0x888888, roughness: (opts && opts.roughness) || 0.85 }); }
  const MAT = {};
  const envResources = {};
`, ctx);

load('js/characters.js');
load('js/lighting.js');
load('js/fx.js');
load('js/props.js');
load('js/enemies.js');
load('js/sentries.js');
load('js/player.js');
load('js/ui.js');

let fails = 0;
function check(cond, msg) {
  if (cond) console.log('PASS ' + msg);
  else { console.error('FAIL ' + msg); fails++; }
}

vm.runInContext(`
  initFX();
  initUI();
  initViewmodel();
  // Place a solid test wall at x = 0, z in [-12, 12], thickness 2m (x in [-1, 1]), height 8m
  COLLISION_BOXES.push({ minX: -1, maxX: 1, minZ: -12, maxZ: 12, y0: 0, y1: 8 });

  // Place a harsh checkpoint floodlight pole at (40, 0, 40)
  const floodPole = new THREE.Group();
  floodPole.name = 'THRESHOLD_FLOODLIGHT_POLE';
  floodPole.position.set(40, 0, 40);
  scene.add(floodPole);
  floodPole.updateMatrixWorld(true);

  function makeTestGuard(x, z, yaw) {
    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, position: new CANNON.Vec3(x, 0.9, z) });
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.4, 0.9, 0.4)));
    PHYS_WORLD.addBody(body);
    const mesh = new THREE.Group();
    mesh.position.set(x, 0, z);
    mesh.rotation.y = yaw;
    scene.add(mesh);
    const dummy = new THREE.Group();
    const e = {
      mesh, body, held: false, pinned: false, dead: false, asleep: false, boss: false,
      kind: 'cop', faction: 'combine', provoked: false,
      stats: ENEMY_KINDS.cop, lift: 0.9,
      hp: 100, maxHp: 100, hx: x, hz: z, phase: 0,
      patrolPts: [{ x, z }, { x: x + 4, z }], patrolIdx: 1, patrolPause: 0,
      aiState: 'patrol', facingYaw: yaw, searchAng: 0,
      investigatePos: null, investigateT: 0, investigateScanT: 0, investigateScanning: false,
      investigateReason: '', investigateBlockedT: 0, _investigateBaseYaw: 0,
      _alertSprite: null, _alertMode: '',
      legL: dummy, legR: dummy, armL: dummy, armR: dummy, tilt: dummy,
      tkState: 'none', tkStateT: 0, tumbleActive: false, recoverT: 0,
      attackCd: 0, kbx: 0, kbz: 0, kbT: 0, vy: 0, swingT: 0, vis: true,
      _prevX: x, _prevZ: z,
    };
    enemies.push(e);
    return e;
  }

  let _testSimT = 1.0;
  function stepSim(secs, dt = 0.05) {
    const steps = Math.round(secs / dt);
    for (let i = 0; i < steps; i++) {
      _testSimT += dt;
      updateSentries(dt, _testSimT);
      updateEnemies(dt, _testSimT, player.pos);
      PHYS_WORLD.step(dt);
      updateFX(dt);
    }
  }
`, ctx);

// ============================================================
// TEST 1: DUAL LINE-OF-SIGHT TK DETECTION
// ============================================================
const t1 = vm.runInContext(`(() => {
  sentryStandDown();
  enemies.length = 0;

  // Player hidden behind wall at (-6, 0, 0); guard on east side at (+8, 0, 0) facing west (-X, yaw = -PI/2)
  player.pos.set(-6, 0, 0);
  player.dead = false;
  player.crouched = false;
  const g1 = makeTestGuard(8, 0, -Math.PI / 2);

  // Manipulated TK prop is on the guard's side of the wall at (+3, 1.0, 0) — guard sees ONLY the object!
  const propBody = new CANNON.Body({ mass: 2, position: new CANNON.Vec3(3, 1.0, 0) });
  propBody.velocity.set(0, 0, 0);
  const resObjOnly = wantedWitnessTelekinesis('grab', propBody.position, propBody);
  const wlAfterObjOnly = wantedLevel();
  const stateAfterObjOnly = g1.aiState;
  const hudLabelSusp = stealthGetState().label;

  // Step forward so guard walks toward (+3, 0), scans, then returns to patrol while player stays hidden
  let minDistToSpot = Infinity;
  let sawScanning = false;
  for (let i = 0; i < 240; i++) {
    stepSim(0.05, 0.05);
    const dSpot = Math.hypot(g1.body.position.x - 3, g1.body.position.z - 0);
    if (dSpot < minDistToSpot) minDistToSpot = dSpot;
    if (g1.investigateScanning) sawScanning = true;
  }
  const stateAfterScan = g1.aiState;
  const wlAfterScan = wantedLevel();

  // Now move player into the OPEN on east side (+14, 0, 0), facing guard; guard turns east (+PI/2)
  g1.body.position.set(8, 0.9, 0);
  g1.facingYaw = Math.PI / 2;
  player.pos.set(16, 0, 0);
  const openProp = new CANNON.Body({ mass: 2, position: new CANNON.Vec3(13, 1.0, 0) });
  const resBoth = wantedWitnessTelekinesis('grab', openProp.position, openProp);
  const wlAfterBoth = wantedLevel();
  const wStateAfterBoth = wantedState();
  const hudLabelSpotted = stealthGetState().label;

  return {
    resObjOnly, wlAfterObjOnly, stateAfterObjOnly, hudLabelSusp,
    stateAfterScan, wlAfterScan, minDistToSpot, sawScanning,
    resBoth, wlAfterBoth, wStateAfterBoth, hudLabelSpotted,
  };
})()`, ctx);

check(t1.resObjOnly.witnessed === false && t1.resObjOnly.suspicious === 1,
  `dual-LOS object-only does NOT flag confirmed TK (witnessed=${t1.resObjOnly.witnessed}, suspicious=${t1.resObjOnly.suspicious})`);
check(t1.wlAfterObjOnly === 0 && t1.stateAfterObjOnly === 'investigate',
  `guard seeing ONLY TK object enters amber investigate with wantedLevel=0 (state=${t1.stateAfterObjOnly}, wl=${t1.wlAfterObjOnly})`);
check(t1.hudLabelSusp === 'SUSPICIOUS',
  `stealth HUD reports SUSPICIOUS when guard is investigating (label=${t1.hudLabelSusp})`);
check(t1.minDistToSpot <= 2.5 && t1.sawScanning && t1.stateAfterScan === 'patrol' && t1.wlAfterScan === 0,
  `investigating guard walks to object spot, scans, and returns cleanly to patrol (minDist=${t1.minDistToSpot.toFixed(1)}m, scanned=${t1.sawScanning}, endState=${t1.stateAfterScan})`);
check(t1.resBoth.witnessed === true && t1.wlAfterBoth >= 1 && t1.wStateAfterBoth === 'pursuit' && t1.hudLabelSpotted === 'SPOTTED',
  `dual-LOS BOTH player & object visible triggers full TK pursuit (wl=${t1.wlAfterBoth}, state=${t1.wStateAfterBoth}, hud=${t1.hudLabelSpotted})`);

// ============================================================
// TEST 2: SOUND DISTRACTIONS FROM THROWN PROPS
// ============================================================
const t2 = vm.runInContext(`(() => {
  sentryStandDown();
  enemies.length = 0;

  // Player stays far hidden behind wall (-18, 0, 0)
  player.pos.set(-18, 0, 0);
  // Guard A is at (+7, 0, 0) behind the wall from impact at (-3, 0.1, 0) -> dist = 10m (inside 12..18m small-prop radius!)
  const gNear = makeTestGuard(7, 0, Math.PI / 2); // facing AWAY from wall
  // Guard B is at (+28, 0, 0) -> dist = 31m (outside small-prop radius, inside heavy-prop radius!)
  const gFar = makeTestGuard(28, 0, Math.PI / 2);

  const smallRes = stealthEmitNoise(-3, 0.1, 0, 8.0, 0.4);
  const gNearState = gNear.aiState;
  const gFarState = gFar.aiState;
  const ringVisible = _soundRings.some(r => r.mesh.visible && r.t > 0);

  // Heavy prop impact (mass=40kg, speed=10m/s) -> wider radius should reach gFar (31m away)
  const heavyRes = stealthEmitNoise(-3, 0.1, 0, 10.0, 40.0);
  const gFarAfterHeavy = gFar.aiState;

  // Live props.js ground-landing hook: thrown small prop hitting ground emits distraction noise automatically
  sentryStandDown();
  gNear.aiState = 'patrol';
  gNear.investigatePos = null;
  const dynBody = new CANNON.Body({ mass: 0.5, position: new CANNON.Vec3(2, 0.05, 0) });
  dynBody.velocity.set(0, -6.5, 0);
  dynBody.__tkThrowT = performance.now() / 1000;
  propBodies.push({ body: dynBody, mass: 0.5, support: 0.12, dead: false, debris: false, spawnT: 0 });
  updatePropPhysics(1 / 60);
  const gNearFromPropLanding = gNear.aiState;
  propBodies.length = 0;

  return {
    smallRes, gNearState, gFarState, ringVisible,
    heavyRes, gFarAfterHeavy, gNearFromPropLanding,
  };
})()`, ctx);

check(t2.smallRes.radius >= 12 && t2.smallRes.radius <= 18 && t2.smallRes.alerted === 1,
  `small prop impact emits 12-18m sound distraction (r=${t2.smallRes.radius.toFixed(1)}m, alerted=${t2.smallRes.alerted})`);
check(t2.gNearState === 'investigate' && t2.gFarState === 'patrol',
  `nearby guard hears sound through wall & investigates while distant guard stays in patrol (near=${t2.gNearState}, far=${t2.gFarState})`);
check(t2.ringVisible === true,
  `subtle expanding sound-ring visual feedback activates on noise event`);
check(t2.heavyRes.radius >= 26 && t2.heavyRes.radius <= 38 && t2.gFarAfterHeavy === 'investigate',
  `heavy prop impact emits wider radius reaching distant guard (r=${t2.heavyRes.radius.toFixed(1)}m, far=${t2.gFarAfterHeavy})`);
check(t2.gNearFromPropLanding === 'investigate',
  `props.js ground landing of TK-thrown prop automatically emits sound distraction (state=${t2.gNearFromPropLanding})`);

// ============================================================
// TEST 3: LIGHT/SHADOW + CROUCH VISIBILITY SCALING & HUD
// ============================================================
const t3 = vm.runInContext(`(() => {
  sentryStandDown();
  enemies.length = 0;

  // Scenario A: Bright daylight + standing under harsh floodlight at (40, 0, 40)
  LIGHTING_STATE.dayF = 1.0; LIGHTING_STATE.nightF = 0.0; LIGHTING_STATE.over = 0; LIGHTING_STATE.rainF = 0;
  _mockConceal = 0;
  player.pos.set(40, 0, 40);
  player.crouched = false;
  player.crouchFrac = 0;
  player.vel.set(0, 0, 0);
  const visLit = stealthComputeVisibility();
  const lblLit = stealthGetState().label;
  const rangeMultLit = stealthDetectRangeMult();

  // Guard 24m south of player looking north (+Z = yaw 0): should spot lit standing player!
  const seesLitAt24m = unitCanSeePlayer(40, 1.45, 16, 0, WANTED.troopSightRange, WANTED.troopSightHalfFov);

  // Scenario B: Nighttime + crouched + away from floodlights + near foliage/cover
  LIGHTING_STATE.dayF = 0.0; LIGHTING_STATE.nightF = 1.0;
  _mockConceal = 0.65;
  player.pos.set(-40, 0, -40);
  player.crouched = true;
  player.crouchFrac = 1.0;
  const visHidden = stealthComputeVisibility();
  const lblHidden = stealthGetState().label;
  const rangeMultHidden = stealthDetectRangeMult();

  // Guard 24m south of player looking north: should NOT spot hidden crouched player in dark shadow!
  const seesHiddenAt24m = unitCanSeePlayer(-40, 1.45, -64, 0, WANTED.troopSightRange, WANTED.troopSightHalfFov);
  // Guard at very close range (10m) still spots even in shadow
  const seesHiddenAt10m = unitCanSeePlayer(-40, 1.45, -50, 0, WANTED.troopSightRange, WANTED.troopSightHalfFov);

  // Scenario C: Mid-level DIM state (overcast dusk standing in open away from lamps)
  LIGHTING_STATE.dayF = 0.45; LIGHTING_STATE.nightF = 0.55; LIGHTING_STATE.over = 0.5;
  _mockConceal = 0.0;
  player.crouched = false;
  player.crouchFrac = 0;
  const visDim = stealthComputeVisibility();
  const lblDim = stealthGetState().label;

  // Verify crouch camera eye-height lowering & UI #stealthHud DOM sync
  player.crouched = true;
  player.grounded = true;
  for (let i = 0; i < 30; i++) {
    updatePlayer(1 / 60, i / 60);
  }
  const crouchedEyeY = camera.position.y - player.pos.y;
  uiUpdate(0.2);
  const hudClass = document.getElementById('stealthHud').className;
  const hudText = document.getElementById('stealthLabel').textContent;
  const crouchHidden = document.getElementById('stealthCrouch').classList.contains('hidden');

  return {
    visLit, lblLit, rangeMultLit, seesLitAt24m,
    visHidden, lblHidden, rangeMultHidden, seesHiddenAt24m, seesHiddenAt10m,
    visDim, lblDim, crouchedEyeY, hudClass, hudText, crouchHidden,
  };
})()`, ctx);

check(t3.visLit >= 0.85 && t3.lblLit === 'LIT' && t3.seesLitAt24m === true,
  `standing under floodlight is LIT with full sight range (vis=${t3.visLit.toFixed(2)}, label=${t3.lblLit}, seen@24m=${t3.seesLitAt24m})`);
check(t3.visHidden <= 0.30 && t3.lblHidden === 'HIDDEN' && t3.rangeMultHidden < t3.rangeMultLit * 0.65,
  `night + shadow + crouch drops visibility to HIDDEN and shrinks detection range (vis=${t3.visHidden.toFixed(2)}, mult=${t3.rangeMultHidden.toFixed(2)} vs ${t3.rangeMultLit.toFixed(2)})`);
check(t3.seesHiddenAt24m === false && t3.seesHiddenAt10m === true,
  `visibility scaling meaningfully shortens spotting distance (hidden seen@24m=${t3.seesHiddenAt24m}, seen@10m=${t3.seesHiddenAt10m})`);
check(t3.lblDim === 'DIM',
  `dusk/overcast open stance maps cleanly to DIM (vis=${t3.visDim.toFixed(2)}, label=${t3.lblDim})`);
check(t3.crouchedEyeY < 1.15 && t3.crouchedEyeY > 0.95 && t3.crouchHidden === false,
  `crouch lowers camera eye height cleanly & displays CROUCH badge on #stealthHud (eyeY=${t3.crouchedEyeY.toFixed(2)}m, hud=${t3.hudText}/${t3.hudClass})`);

if (fails > 0) {
  console.error(`STEALTH VERIFICATION FAILED (${fails} failure(s))`);
  process.exit(1);
}
console.log('ALL STEALTH CHECKS PASSED');

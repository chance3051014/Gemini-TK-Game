// ============================================================
// verify_tk_progression.js — Headless end-to-end verification
// for the TK Progression & Low-Level Toppling Pass:
//   1. Lv 21 structural building gate vs. fragile early destruction
//      (Lv 1 glass/trim, Lv 3 signs, Lv 6 awnings, Lv 1 glazing shatter,
//       Lv 21+ structural unlock for concrete/masonry/building roots)
//   2. Grounded Level 1 toppleable prop clusters:
//      - 0 CANNON.Body on load (lazy allocation preserved)
//      - Activates cleanly on Lv 1 flick/shove near top edge
//      - Cascading physical tumble across multiple pieces
//   3. Hybrid XP:
//      - Near-cap strain boost (1.0 -> 1.45x)
//      - Same-object in-place diminishing returns + reset on move >= 3.5m / switch
//      - All 5 plain grounded smart-play bonus pops:
//        DISTRACTION, STEALTH, PIN, COVER RIP, CLEAN
//   4. Multi-grab small props perk (Lv 1=1, Lv 3=2, Lv 7=3, Lv 12=4, Lv 18=5, Lv 21=6)
//      + Pin duration scaling (+5%/lv)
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
    width: 128, height: 128, style: {},
    getContext: () => ctx2d,
    addEventListener() {},
    requestPointerLock() {},
  };
}

function makeMockEl(id) {
  const classes = new Set();
  const children = [];
  const el = {
    id: id || '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children,
    classList: {
      add(...cs) { for (const c of cs) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      toggle(c, f) { if (f === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    addEventListener() {},
    querySelector() { return makeMockEl('q'); },
    appendChild(child) { children.push(child); child.parentNode = el; },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
    get firstChild() { return children[0] || null; },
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

let simNowMs = 10000;
const ctx = vm.createContext({
  console, Math, Date,
  performance: { now: () => simNowMs },
  Float32Array, Uint8Array, Uint8ClampedArray, Uint16Array, Int32Array,
  Map, Set, WeakMap, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  setTimeout: () => 0,
  clearTimeout: () => {},
  requestAnimationFrame: () => 0,
  localStorage: {
    _d: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  },
  window: { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {} },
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
  vm.runInContext(fs.readFileSync(path.join(__dirname, rel), 'utf8'), ctx, { filename: rel });
}

load('lib/three.min.js');
load('lib/cannon.js');
load('js/config.js');
load('js/noise.js');

// Stubs for world/audio/fx/rendering
vm.runInContext(`
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  const renderer = { domElement: document.createElement('canvas'), toneMappingExposure: 1, capabilities: { getMaxAnisotropy: () => 4 } };
  const PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.gravity.set(0, -18, 0);
  PHYS_WORLD.broadphase = new CANNON.NaiveBroadphase();
  PHYS_WORLD.allowSleep = true;
  const PHYS_MAT = new CANNON.Material('world');
  const _toasts = [];
  const _xpPops = [];
  function heightAt() { return 0; }
  function surfaceHeightAt() { return 0; }
  function southRiverSurfaceY() { return 0; }
  function isWater() { return false; }
  function distToRoad() { return 5; }
  function isRoad() { return false; }
  function forEachCollisionBox() {}
  function markInstanceRange() {}
  function uiToast(t, s) { _toasts.push({ t, s }); }
  function uiXpPop(tag, amt, det) { _xpPops.push({ tag, amt, det }); }
  function uiSetTarget() {}
  function uiSetEnergy() {}
  function uiSetResources() {}
  function uiHitMarker() {}
  function drawMinimap() {}
  function audioGrab() {}
  function audioThrow() {}
  function audioShove() {}
  function audioDenied() {}
  function audioBreak() {}
  function audioUi() {}
  function audioLevelUp() {}
  function fxGrabBurst() {}
  function fxReleasePuff() {}
  function fxSparks() {}
  function fxDebris() {}
  function fxTkMotes() {}
  function fxImpact() {}
  function fxSoundRing() {}
  function shakeCamera() {}
  function fpTriggerImpulse() {}
  function triggerHitStop() {}
  function damagePlayer() {}
  function spawnDamageNumber() {}
  function onExplosion() {}
  function distToPlayer() { return 20; }
  function settleDynamicBodyOnGround(b, groundH, dt) {
    const sh = b.shapes && b.shapes[0];
    const hy = sh && sh.halfExtents ? sh.halfExtents.y : 0.25;
    const minY = groundH + hy;
    let impact = 0;
    if (b.position.y < minY) {
      impact = Math.max(0, -b.velocity.y);
      b.position.y = minY;
      if (b.velocity.y < 0) b.velocity.y = -b.velocity.y * 0.15;
      b.velocity.x *= 0.88;
      b.velocity.z *= 0.88;
    }
    return { impact };
  }
  const envResources = {};
  const player = { pos: new THREE.Vector3(0, 0, 330), vel: new THREE.Vector3(), yaw: 0, pitch: 0, hp: 100, dead: false, crouched: false, god: false };
  const enemies = [];
  const drones = [];
  const cars = [];
  const tkLamps = [];
  const microDyn = [];
  const microPropPools = [];
  function droneHitMeshes() { return []; }
  function droneAlive() { return false; }
  function enemyHitMeshes() { return []; }
  function carHitMeshes() { return []; }
  function lampHitMeshes() { return []; }
  function axeHitMeshes() { return []; }
  function hutHitMeshes() { return []; }
  function microDynHitMeshes() { return []; }
  function siteHitMeshes() { return []; }
  function buildingHitMeshes() { return []; }
  function natureRaycast() { return null; }
  function microPropRaycast() { return null; }
  function buildingRaycast() { return null; }
  function rubbleRaycast() { return null; }
  function hitBuildingBlock() {}
  function buildingGrab() { return true; }
  function skillUnlocked(id) { return id === 'grab' || id === 'shove' || id === 'hurl' || id === 'pin' || id === 'pull'; }
`, ctx);

load('js/progression.js');
load('js/props.js');
load('js/tk_progression_world.js');
load('js/structural_assemblies.js');
load('js/sentries.js');
load('js/tk.js');

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail || '' });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' — ' + detail : ''));
}

// Initialize progression world + TK
vm.runInContext(`
  initTkProgressionWorld();
  initTK();
  prog.level = 1; prog.xp = 0; prog.points = 0;
  tk.energy = tkEnergyMax();
`, ctx);

// ---- Test 1: Lazy CANNON.Body allocation on load ----
const loadMetrics = vm.runInContext(`({
  bodiesOnLoad: PHYS_WORLD.bodies.length,
  clusterCount: getToppleClusters().length,
  fixtureCount: getFragileFixtures().length,
  totalPieces: getToppleClusters().reduce((a, c) => a + c.pieces.length, 0),
})`, ctx);
check('1. Lazy physics on load (0 CANNON.Bodies)', loadMetrics.bodiesOnLoad === 0,
  `bodies=${loadMetrics.bodiesOnLoad}, clusters=${loadMetrics.clusterCount}, pieces=${loadMetrics.totalPieces}, fixtures=${loadMetrics.fixtureCount}`);
check('2. Contextual topple clusters & fragile fixtures populated',
  loadMetrics.clusterCount >= 4 && loadMetrics.fixtureCount >= 12 && loadMetrics.totalPieces >= 30,
  `clusters=${loadMetrics.clusterCount}, pieces=${loadMetrics.totalPieces}, fixtures=${loadMetrics.fixtureCount}`);

// ---- Test 2: Lv 21 structural building gate vs. fragile early destruction ----
const gateTest = vm.runInContext(`(() => {
  prog.level = 1; prog.xp = 0; tk.energy = tkEnergyMax();
  const lockedAt1 = !tkStructuralUnlocked();
  prog.level = 20;
  const lockedAt20 = !tkStructuralUnlocked();
  prog.level = 21;
  const unlockedAt21 = tkStructuralUnlocked();

  // At Lv 1: mock supported structural component WITH intact glazing -> glazing shatters, concrete stays supported!
  prog.level = 1; tk.energy = tkEnergyMax();
  const mockComp = {
    state: 'supported',
    mass: 15,
    seizeMass: 15,
    dims: new THREE.Vector3(2, 3, 0.5),
    pos: new THREE.Vector3(0, 2, 0),
    quat: new THREE.Quaternion(),
    hasGlazing: true,
    glazingShattered: false,
    glazingSlot: -1,
    body: null,
  };
  let ripCalled = false;
  const origRip = STRUCTURAL_ASSEMBLIES.ripComponent;
  STRUCTURAL_ASSEMBLIES.ripComponent = () => { ripCalled = true; return null; };

  // First grab at Lv 1 shatters the recessed glazing pane cleanly
  seizeTarget({ kind: 'struct_comp', rec: mockComp, point: new THREE.Vector3(0, 2, 0), normal: new THREE.Vector3(0, 0, 1), dist: 4 }, false);
  const glazingBrokeAtLv1 = mockComp.glazingShattered === true && !ripCalled;

  // Second grab at Lv 1 (glazing already gone) is blocked by structural lock
  seizeTarget({ kind: 'struct_comp', rec: mockComp, point: new THREE.Vector3(0, 2, 0), normal: new THREE.Vector3(0, 0, 1), dist: 4 }, false);
  const concreteBlockedAtLv1 = !ripCalled && !tk.held;

  // Static non-glass building block blocked at Lv 20, glass block allowed at Lv 1
  prog.level = 20; tk.energy = tkEnergyMax();
  let buildingGrabCalls = 0;
  const origBGrab = buildingGrab;
  buildingGrab = () => { buildingGrabCalls++; return true; };
  const fakeBody = { type: CANNON.Body.STATIC, position: new CANNON.Vec3(0, 1, 0), quaternion: new CANNON.Quaternion(), velocity: new CANNON.Vec3(), angularVelocity: new CANNON.Vec3(), wakeUp() {}, allowSleep: true, shapes: [] };
  seizeTarget({ kind: 'building', rec: { state: 'static', kind: 'concrete', mass: 12, spec: { w: 1, h: 1, d: 1 } }, body: fakeBody, point: new THREE.Vector3(0, 1, 0), dist: 4 }, false);
  const masonryBlockedAt20 = buildingGrabCalls === 0 && !tk.held;

  prog.level = 1; tk.energy = tkEnergyMax();
  seizeTarget({ kind: 'building', rec: { state: 'static', kind: 'glass', mass: 6, spec: { w: 1, h: 1, d: 1 } }, body: fakeBody, point: new THREE.Vector3(0, 1, 0), dist: 4 }, false);
  const glassBlockAllowedAt1 = buildingGrabCalls === 1 && !!tk.held;
  if (tk.held) tk.held = null;
  buildingGrab = origBGrab;

  // At Lv 21: structural component rip is permitted
  prog.level = 21; tk.energy = tkEnergyMax();
  seizeTarget({ kind: 'struct_comp', rec: mockComp, point: new THREE.Vector3(0, 2, 0), normal: new THREE.Vector3(0, 0, 1), dist: 4 }, false);
  const concreteAllowedAt21 = ripCalled === true;
  STRUCTURAL_ASSEMBLIES.ripComponent = origRip;

  return { lockedAt1, lockedAt20, unlockedAt21, glazingBrokeAtLv1, concreteBlockedAtLv1, masonryBlockedAt20, glassBlockAllowedAt1, concreteAllowedAt21 };
})()`, ctx);
check('3. Structural gate active Lv 1..20 & unlocks at Lv 21',
  gateTest.lockedAt1 && gateTest.lockedAt20 && gateTest.unlockedAt21 && gateTest.concreteBlockedAtLv1 && gateTest.masonryBlockedAt20 && gateTest.concreteAllowedAt21,
  JSON.stringify(gateTest));
check('4. Fragile glazing & glass blocks shatter at Lv 1 while concrete holds',
  gateTest.glazingBrokeAtLv1 && gateTest.glassBlockAllowedAt1,
  `glazingBrokeAtLv1=${gateTest.glazingBrokeAtLv1}, glassBlockAllowedAt1=${gateTest.glassBlockAllowedAt1}`);

// ---- Test 3: Fragile attached fixtures tier gating (Lv 1 glass/trim, Lv 3 sign, Lv 6 awning) ----
const fixtureTest = vm.runInContext(`(() => {
  const fixes = getFragileFixtures();
  const fGlass = fixes.find(f => f.fragileKind === 'glass');
  const fTrim = fixes.find(f => f.fragileKind === 'trim');
  const fSign = fixes.find(f => f.fragileKind === 'sign');
  const fAwning = fixes.find(f => f.fragileKind === 'awning');

  prog.level = 1; tk.energy = tkEnergyMax();
  seizeTarget({ kind: 'fragile_fixture', rec: fGlass, point: fGlass.pos.clone(), dist: 3 }, false);
  const glassAt1 = fGlass.shattered === true;

  seizeTarget({ kind: 'fragile_fixture', rec: fTrim, point: fTrim.pos.clone(), dist: 3 }, false);
  const trimAt1 = fTrim.activated === true && !!tk.held;
  if (tk.held) releaseHeld(0);

  // Sign should be locked at Lv 1, unlocked at Lv 3
  seizeTarget({ kind: 'fragile_fixture', rec: fSign, point: fSign.pos.clone(), dist: 3 }, false);
  const signBlockedAt1 = !fSign.activated && !tk.held;
  prog.level = 3; tk.energy = tkEnergyMax();
  seizeTarget({ kind: 'fragile_fixture', rec: fSign, point: fSign.pos.clone(), dist: 3 }, false);
  const signUnlockedAt3 = fSign.activated === true && !!tk.held;
  if (tk.held) releaseHeld(0);

  // Awning should be locked at Lv 3, unlocked at Lv 6
  seizeTarget({ kind: 'fragile_fixture', rec: fAwning, point: fAwning.pos.clone(), dist: 3 }, false);
  const awningBlockedAt3 = !fAwning.activated && !tk.held;
  prog.level = 6; tk.energy = tkEnergyMax();
  seizeTarget({ kind: 'fragile_fixture', rec: fAwning, point: fAwning.pos.clone(), dist: 3 }, false);
  const awningUnlockedAt6 = fAwning.activated === true && !!tk.held;
  if (tk.held) releaseHeld(0);

  return { glassAt1, trimAt1, signBlockedAt1, signUnlockedAt3, awningBlockedAt3, awningUnlockedAt6 };
})()`, ctx);
check('5. Early fragile fixtures tier gating (Lv 1 glass/trim, Lv 3 sign, Lv 6 awning)',
  fixtureTest.glassAt1 && fixtureTest.trimAt1 && fixtureTest.signBlockedAt1 &&
  fixtureTest.signUnlockedAt3 && fixtureTest.awningBlockedAt3 && fixtureTest.awningUnlockedAt6,
  JSON.stringify(fixtureTest));

// ---- Test 4: Level 1 Toppleable Cluster flick & cascading tumble physics ----
const toppleTest = vm.runInContext(`(() => {
  prog.level = 1; tk.energy = tkEnergyMax(); tk.shockCd = 0;
  const cl = getToppleClusters()[0]; // Valley Diner rear delivery stack
  const topPiece = cl.pieces[cl.pieces.length - 1]; // upper can / bucket
  const upperCrate = cl.pieces[3]; // upper offset crate on shelf plank
  const bodiesBefore = PHYS_WORLD.bodies.length;

  // Aim at upper edge of the upper crate from 3.5m away and flick with RMB shove at Lv 1
  const hitPt = upperCrate.pos.clone().add(new THREE.Vector3(0, upperCrate.dims[1] * 0.42, 0));
  camera.position.set(hitPt.x, hitPt.y, hitPt.z - 3.5);
  camera.lookAt(hitPt);
  camera.updateMatrixWorld(true);

  const hit = toppleClusterRaycast(camera.position, new THREE.Vector3().subVectors(hitPt, camera.position).normalize(), 12);
  const rayKindBefore = hit && hit.kind;
  tk.target = hit;
  tryShove();

  const bodiesAfterWake = PHYS_WORLD.bodies.length;
  const initPositions = cl.pieces.map(p => p.body ? { x: p.body.position.x, y: p.body.position.y, z: p.body.position.z } : null);

  // Step physics for 1.5s (90 frames at 60Hz) and observe cascade displacement
  for (let i = 0; i < 90; i++) {
    PHYS_WORLD.step(1 / 60);
    updatePropPhysics(1 / 60);
  }
  let movedPieces = 0;
  let maxDisp = 0;
  for (let i = 0; i < cl.pieces.length; i++) {
    const p = cl.pieces[i];
    if (!p.body || !initPositions[i]) continue;
    const d = Math.hypot(
      p.body.position.x - initPositions[i].x,
      p.body.position.y - initPositions[i].y,
      p.body.position.z - initPositions[i].z
    );
    if (d > 0.18) movedPieces++;
    if (d > maxDisp) maxDisp = d;
  }
  return {
    rayHit: rayKindBefore === 'topple_prop',
    clusterWoke: cl.activated === true,
    spawnedBodies: bodiesAfterWake - bodiesBefore,
    pieceCount: cl.pieces.length,
    movedPieces,
    maxDisp: +maxDisp.toFixed(2),
  };
})()`, ctx);
check('6. Lv 1 top-edge flick wakes cluster lazily & cascades multiple pieces',
  toppleTest.rayHit && toppleTest.clusterWoke && toppleTest.spawnedBodies === toppleTest.pieceCount && toppleTest.movedPieces >= 3,
  JSON.stringify(toppleTest));

// ---- Test 5: Hybrid XP — near-cap strain boost & same-object anti-spam ----
const xpTest = vm.runInContext(`(() => {
  prog.level = 1; prog.xp = 0;
  tkResetXpTrackers();
  const cap = liftCap(); // 35 kg at Lv 1
  const lightBody = { position: { x: 0, y: 1, z: 0 } };
  const heavyBody = { position: { x: 10, y: 1, z: 0 } };

  const lightGain = awardTkStrainXp(10, lightBody, cap * 0.15);
  tkResetXpTrackers();
  const heavyGain = awardTkStrainXp(10, heavyBody, cap * 0.95);

  // Same-object in-place diminishing returns
  tkResetXpTrackers();
  const spamBody = { position: { x: 5, y: 1, z: 5 } };
  const g1 = awardTkStrainXp(10, spamBody, 10);
  const g2 = awardTkStrainXp(10, spamBody, 10);
  const g3 = awardTkStrainXp(10, spamBody, 10);
  const g4 = awardTkStrainXp(10, spamBody, 10);

  // Moving >= 3.5m resets diminishing returns back to full
  spamBody.position.x += 4.5;
  const gMoved = awardTkStrainXp(10, spamBody, 10);

  return {
    lightGain: +lightGain.toFixed(2),
    heavyGain: +heavyGain.toFixed(2),
    g1: +g1.toFixed(2),
    g2: +g2.toFixed(2),
    g3: +g3.toFixed(2),
    g4: +g4.toFixed(2),
    gMoved: +gMoved.toFixed(2),
  };
})()`, ctx);
check('7. Near-cap strain boost increases XP (1.0 -> 1.45x)',
  xpTest.heavyGain > xpTest.lightGain * 1.25,
  `light=${xpTest.lightGain}, nearCap=${xpTest.heavyGain}`);
check('8. Same-object in-place diminishing returns & movement reset (>=3.5m)',
  xpTest.g1 > xpTest.g2 && xpTest.g2 > xpTest.g3 && xpTest.g3 > xpTest.g4 && xpTest.gMoved >= xpTest.g1 * 0.95,
  `g1=${xpTest.g1} -> g2=${xpTest.g2} -> g3=${xpTest.g3} -> g4=${xpTest.g4}, moved=${xpTest.gMoved}`);

// ---- Test 6: All 5 grounded smart-play bonus pops ----
const bonusTest = vm.runInContext(`(() => {
  prog.level = 1; prog.xp = 0;
  _xpPops.length = 0;
  tkResetXpTrackers();

  // 1. DISTRACTION via stealthEmitNoise luring a patrolling Combine guard
  const guard = {
    dead: false, held: false, pinned: false, asleep: false, boss: false,
    faction: 'combine', aiState: 'patrol', facingYaw: 0,
    stats: { mass: 80 },
    body: { position: new CANNON.Vec3(6, 1, 330), velocity: new CANNON.Vec3(0, 0, 0), type: CANNON.Body.KINEMATIC, wakeUp() {}, allowSleep: true },
  };
  enemies.push(guard);
  player.pos.set(0, 0, 330);
  player.crouched = true;
  stealthEmitNoise(4, 0.2, 330, 8.5, 1.2, { body: {} });

  // 2. COVER RIP via grabbing/shoving cover (>= 2 kg) within 7m of guard
  _checkCoverRipBonus({ x: 5, y: 0.5, z: 330 }, 3.2);

  // 3. STEALTH via unseen TK near patrolling guard
  STEALTH_STATE.visibility = 0.2;
  _checkStealthTkBonus({ x: 3, y: 0.5, z: 330 });

  // 4. PIN via pinning a moving projectile (speed >= 3.5 m/s)
  const flyingBody = {
    type: CANNON.Body.DYNAMIC,
    position: new CANNON.Vec3(1, 2, 326),
    velocity: new CANNON.Vec3(0, 0, 9.0),
    angularVelocity: new CANNON.Vec3(0, 0, 0),
    wakeUp() {}, allowSleep: true,
  };
  tk.target = { kind: 'prop', rec: { dead: false, type: 'crate', mass: 3, body: flyingBody }, body: flyingBody, point: new THREE.Vector3(1, 2, 326), dist: 4 };
  tryToggleHold();
  releaseAllHolds();

  // 5. CLEAN encounter resolution with minimal collateral
  tkEncounterNoteCombat(1);
  tkEncounterNoteEnemyDown();
  tkEncounterResolve('evaded');

  enemies.length = 0;
  const tags = _xpPops.map(p => p.tag);
  return { tags, count: tags.length };
})()`, ctx);
const requiredTags = ['DISTRACTION', 'COVER RIP', 'STEALTH', 'PIN', 'CLEAN'];
const hasAll5 = requiredTags.every(t => bonusTest.tags.includes(t));
check('9. All 5 grounded smart-play XP bonus pops fire cleanly', hasAll5,
  `tags=[${bonusTest.tags.join(', ')}]`);

// ---- Test 7: Multi-grab small props perk scaling & execution ----
const multiTest = vm.runInContext(`(() => {
  const tierMap = {};
  for (const lv of [1, 2, 3, 6, 7, 11, 12, 17, 18, 20, 21, 50]) {
    prog.level = lv;
    tierMap['lv' + lv] = tkMultiGrabMaxCount();
  }
  const pinMultLv1 = (prog.level = 1, tkPinDurationMult());
  const pinMultLv11 = (prog.level = 11, tkPinDurationMult());

  // Reset clusters and test multi-grab on River Edge Cairn (small stones + cans <= 3.5 kg) at Lv 7 (max 3)
  resetTkProgressionWorld();
  prog.level = 7; tk.energy = tkEnergyMax(); tk.held = null;
  const cairn = getToppleClusters().find(c => c.id === 'river_edge_cairn');
  const firstStone = cairn.pieces[0];
  camera.position.set(firstStone.pos.x, firstStone.pos.y + 1.4, firstStone.pos.z + 3.2);
  camera.lookAt(firstStone.pos);
  camera.updateMatrixWorld(true);
  tk.target = { kind: 'topple_prop', rec: firstStone, point: firstStone.pos.clone(), dist: 3.4, body: null };
  tryGrab(false);

  const grabbedMulti = !!(tk.held && tk.held.kind === 'heavy_group' && tk.held.isSmallMulti);
  const grabbedCount = grabbedMulti ? tk.held.members.length : 0;
  const membersBodies = grabbedMulti ? tk.held.members.map(m => m.body) : [];
  if (tk.held) releaseHeavyGroup(tk.held, 'throw', 1.2);
  const allTaggedThrown = membersBodies.length >= 2 && membersBodies.every(b => b.__tkThrowT > 0);

  return { tierMap, pinMultLv1, pinMultLv11, grabbedMulti, grabbedCount, allTaggedThrown };
})()`, ctx);
check('10. Multi-grab small-prop scaling tiers (Lv1=1, Lv3=2, Lv7=3, Lv12=4, Lv18=5, Lv21=6)',
  multiTest.tierMap.lv1 === 1 && multiTest.tierMap.lv3 === 2 && multiTest.tierMap.lv7 === 3 &&
  multiTest.tierMap.lv12 === 4 && multiTest.tierMap.lv18 === 5 && multiTest.tierMap.lv21 === 6,
  JSON.stringify(multiTest.tierMap));
check('11. Multi-grab seizes & throws compact cluster of small props with __tkThrowT tags',
  multiTest.grabbedMulti && multiTest.grabbedCount === 3 && multiTest.allTaggedThrown,
  `grabbedMulti=${multiTest.grabbedMulti}, count=${multiTest.grabbedCount}, allTaggedThrown=${multiTest.allTaggedThrown}`);
check('12. Pin duration perk scales cleanly (+5% per level)',
  Math.abs(multiTest.pinMultLv1 - 1.0) < 0.001 && Math.abs(multiTest.pinMultLv11 - 1.5) < 0.001,
  `lv1=x${multiTest.pinMultLv1.toFixed(2)}, lv11=x${multiTest.pinMultLv11.toFixed(2)}`);

const passed = results.filter(r => r.pass).length;
console.log(`\nSUMMARY: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);

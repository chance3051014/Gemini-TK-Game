// Headless check: telekinesis core — TK config sanity, pure helpers
// (segment/AABB, arc colliders, hold clearance/bounce, mass tables),
// the seize -> hold -> release -> pin state machine, tether validation,
// and hold-power drain. Scene-dependent paths (updateTK, updateHold,
// updateThrowArc, pickTargetCandidate raycast) stay in live probes.
// Run: node verify_tk.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
stub.installDom();

// controllable stubs the tk functions resolve at call time
global._colBoxes = [];
global._terrainH = -100;
global._unlocked = new Set();
const calls = { audioDenied: 0, audioGrab: 0, audioThrow: 0, audioUi: 0,
  audioShove: 0, uiToast: 0, fxGrabBurst: 0, denySkill: 0 };

stub.loadScripts(['lib/three.min.js', 'lib/cannon.js', 'js/config.js', 'js/progression.js', 'js/tk.js']);
console.log('scripts loaded');

// ---- peripheral stubs (installed after load so bare refs resolve here) ----
globalThis.player = { dead: false, pos: { x: 0, y: 0, z: 0 } };
globalThis.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
globalThis.heightAt = () => _terrainH;
globalThis.forEachCollisionBox = (x0, x1, z0, z1, cb) => { for (const b of _colBoxes) cb(b); };
globalThis.skillUnlocked = (id) => _unlocked.has(id);
globalThis.denySkill = () => calls.denySkill++;
globalThis.audioDenied = () => calls.audioDenied++;
globalThis.audioGrab = () => calls.audioGrab++;
globalThis.audioThrow = () => calls.audioThrow++;
globalThis.audioUi = () => calls.audioUi++;
globalThis.audioShove = () => calls.audioShove++;
globalThis.audioLevelUp = () => {};
globalThis.uiToast = () => calls.uiToast++;
globalThis.fxGrabBurst = () => calls.fxGrabBurst++;
globalThis.fxReleasePuff = () => {};
globalThis.fxTkMotes = () => {};
globalThis.droneAlive = (d) => !!d && d.mode !== 'dead';
globalThis.droneGrab = () => {};
globalThis.droneRelease = () => {};
globalThis.enemyGrab = () => {};
globalThis.enemyRelease = () => {};
globalThis.lampGrab = () => {};
globalThis.lampRelease = () => {};
globalThis.axeGrab = () => {};
globalThis.axeRelease = () => {};
globalThis.natureGrab = () => {};
globalThis.natureRelease = () => {};
globalThis.buildingGrab = () => true;
globalThis.buildingRubbleRelease = () => {};
globalThis.buildingBlockRestStatic = () => {};
globalThis.launchBuildingCluster = () => {};
globalThis.breakSite = () => {};
globalThis.detachNaturePart = () => null;
globalThis.invIsHeldProp = () => false;
resetProgress(); // normalize prog to level 1, empty skills

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
function makeBody(x = 0, y = 1, z = 0) {
  return {
    type: CANNON.Body.DYNAMIC,
    position: V3(x, y, z),
    velocity: V3(0, 0, 0),
    angularVelocity: V3(0, 0, 0),
    allowSleep: true, woke: 0,
    wakeUp() { this.woke++; },
  };
}
function makePropRec(mass = 5, x = 0, z = -10) {
  const body = makeBody(x, 1, z);
  return { type: 'crate', mass, body, dead: false };
}
function resetTk() {
  tk.held = null; tk.holds.length = 0; tk.tetherSrc = null;
  tk.energy = TK.energyStart; tk.target = null;
  prog.level = 1; prog.xp = 0;
}

// ---------- 1. TK config sanity ----------
check(TK.energyMax > 0 && TK.energyStart > 0 && TK.energyStart <= TK.energyMax, 'energy bounds sane');
check(TK.regen > 0 && TK.regenDelay >= 0, 'regen sane');
check(TK.holdRangeMin > 0 && TK.holdRangeMin < TK.holdRangeMax && TK.holdRangeMax <= TK.grabRange,
  'hold range inside grab range');
check(TK.throwBoost > 1 && TK.hurlBoost > TK.throwBoost, 'throw boosts ordered');
check(TK.drainBase > 0 && TK.drainPerMass > 0 && TK.holdDrainBase > 0, 'drain costs positive');
check(Number.isInteger(TK.holdMax) && TK.holdMax >= 1, 'holdMax positive int');
check(TK.hoverDrainBase > 0 && TK.hoverMassScale > 0 && TK.hoverLevelK > 0, 'hover drain sane');
check(TK.shoveRangeBase > 0 && TK.shoveRangePerLevel >= 0 && TK.shoveDamage >= 0, 'shove config sane');
check(GUIDE_STEER.length === 5 && GUIDE_DUR.length === 5, 'guided tier tables aligned');
check(GUIDE_STEER.every((v, i) => i === 0 || v >= GUIDE_STEER[i - 1]), 'GUIDE_STEER non-decreasing');
check(GUIDE_DUR.every((v, i) => i === 0 || v >= GUIDE_DUR[i - 1]), 'GUIDE_DUR non-decreasing');
check(ARC_STEPS > 0 && Number.isInteger(ARC_STEPS) && ARC_DT > 0, 'arc sim constants sane');
check(TETHER_MIN_T > 0 && TETHER_MIN_T < TETHER_MAX_T, 'tether duration clamps ordered');
check(DRONE.radius > 0, 'DRONE.radius positive');

// ---------- 2. pure helpers ----------
const box = { minX: -1, maxX: 1, minZ: -1, maxZ: 1, y0: 0, y1: 2 };
check(segmentHitsAABB(V3(0, 1, -5), V3(0, 1, 5), box), 'segment through box hits');
check(!segmentHitsAABB(V3(5, 1, -5), V3(5, 1, 5), box), 'segment beside box misses');
check(!segmentHitsAABB(V3(0, 5, -5), V3(0, 5, 5), box), 'segment above box misses');
check(arcHitsCollider(V3(0, 1, 0), [box]), 'arc point inside box hits');
check(!arcHitsCollider(V3(5, 1, 0), [box]), 'arc point outside box misses');
check(holdClearance({ kind: 'prop', rec: { support: 0.4 } }) === 0.4, 'prop clearance from support');
check(holdClearance({ kind: 'prop' }) === 0.3, 'prop clearance fallback');
check(holdClearance({ kind: 'building', rec: { restH: 0.8 } }) === 0.8, 'building clearance restH');
check(holdClearance({ kind: 'enemy' }) === 0.75, 'enemy clearance fixed');
check(holdClearance({ kind: 'drone' }) === DRONE.radius * 0.7, 'drone clearance scaled');
check(holdBounce({ kind: 'building' }) === 0.25 && holdBounce({ kind: 'prop' }) === 0.32, 'bounce per kind');
check(holdBounce({ kind: 'enemy' }) === 0 && holdBounce({ kind: 'drone' }) === 0, 'enemies/drones stay down');
check(holdEntryMass({ kind: 'enemy', rec: {} }) === TK.enemyMass, 'enemy mass fallback');
check(holdEntryMass({ kind: 'enemy', rec: { stats: { mass: 33 } } }) === 33, 'enemy stats.mass wins');
check(holdEntryMass({ kind: 'drone' }) === 12, 'drone pin mass');
check(holdEntryMass({ kind: 'lamp', rec: {} }) === 8, 'lamp mass fallback');
check(holdEntryMass({ kind: 'prop', rec: { mass: 7 } }) === 7, 'prop rec.mass wins');
check(holdEntryMass({ kind: 'prop', rec: { type: 'no_such_type' } }) === 5, 'unknown prop type -> 5');
_unlocked.clear(); check(guidedTier() === 1, 'guidedTier base');
_unlocked.add('guided2'); check(guidedTier() === 2, 'guidedTier guided2');
_unlocked.add('guided3'); check(guidedTier() === 3, 'guidedTier guided3');
_unlocked.add('eternalPull'); check(guidedTier() === 4, 'guidedTier eternalPull');
_unlocked.clear();

// ---------- 3. seize / release ----------
resetTk();
seizeTarget(null);
check(!tk.held, 'seizeTarget(null) refused');
tk.held = { kind: 'prop', rec: makePropRec(), body: makeBody() };
const beforeEnergy = tk.energy;
seizeTarget({ kind: 'prop', rec: makePropRec(), body: makeBody() });
check(!!tk.held && tk.energy === beforeEnergy, 'second seize refused while carrying');
tk.held = null;
tk.energy = 5;
seizeTarget({ kind: 'prop', rec: makePropRec(), body: makeBody() });
check(!tk.held, 'seize refused under 6 energy');
tk.energy = TK.energyStart;
const deniedBefore = calls.audioDenied;
seizeTarget({ kind: 'prop', rec: { type: 'x', mass: 99999, body: makeBody() }, body: makeBody() });
check(!tk.held && calls.audioDenied === deniedBefore + 1, 'over-mass seize denied + buzzed');
check(tk.energy < TK.energyStart, 'over-mass seize drains 6 energy');

resetTk();
const rec1 = makePropRec(5, 0, -10);
const xpBefore = prog.xp;
seizeTarget({ kind: 'prop', rec: rec1, body: rec1.body });
check(!!tk.held && tk.held.kind === 'prop' && tk.held.rec === rec1, 'valid prop seized');
check(rec1.body.type === CANNON.Body.KINEMATIC && rec1.body.allowSleep === false, 'held body kinematic');
check(prog.xp > xpBefore, 'seize awards XP');
check(tk.holdDist >= TK.holdRangeMin && tk.holdDist <= TK.holdRangeMax, 'holdDist clamped to range');

const relBody = tk.held.body;
releaseHeld(TK.throwBoost);
check(!tk.held, 'release clears held');
check(relBody.type === CANNON.Body.DYNAMIC && relBody.allowSleep === true, 'released body dynamic again');
check(relBody.velocity.y > 1.0, 'release pops upward');

// ---------- 4. pin / hold power ----------
resetTk();
const pinBody = makeBody(2, 1, -10);
const pinRec = { type: 'crate', mass: 5, body: pinBody, dead: false };
check(pinTarget({ kind: 'prop', rec: pinRec, body: pinBody }) === true, 'pinTarget accepts live prop');
check(tk.holds.length === 1 && pinBody.type === CANNON.Body.KINEMATIC, 'pin freezes body kinematic');
check(pinBody.velocity.length() === 0 && pinBody.angularVelocity.length() === 0, 'pin zeroes velocities');
pinRec.dead = true;
check(pinTarget({ kind: 'prop', rec: pinRec, body: pinBody }) === false, 'pinTarget refuses dead prop');
releaseAllHolds();
check(tk.holds.length === 0 && pinBody.type === CANNON.Body.DYNAMIC && pinBody.allowSleep === true,
  'releaseAllHolds restores dynamic body');

// enemy pin flags
const eBody = makeBody(4, 1, -10);
const eRec = { dead: false, pinned: false, stats: { mass: 70 }, body: eBody };
check(pinTarget({ kind: 'enemy', rec: eRec, body: eBody }) === true && eRec.pinned === true,
  'enemy pin sets pinned flag');
releaseAllHolds();
check(eRec.pinned === false, 'enemy unpin clears flag');

// updateHolds drain -> energy-empty fizzle releases everything
resetTk();
const drainRec = makePropRec(5, 6, -10);
pinTarget({ kind: 'prop', rec: drainRec, body: drainRec.body });
tk.energy = 1.0;
updateHolds(1.0); // drain = 1.5 + 5*0.03 = 1.65 -> energy <= 0 -> fizzle
check(tk.holds.length === 0 && tk.energy === 0, 'empty energy fizzles all pins');
check(drainRec.body.type === CANNON.Body.DYNAMIC, 'fizzled pin restores body');

// dead pinned rec gets culled without draining to zero
resetTk();
const cullRec = makePropRec(5, 8, -10);
pinTarget({ kind: 'prop', rec: cullRec, body: cullRec.body });
const eBefore = tk.energy;
cullRec.dead = true;
updateHolds(0.016);
check(tk.holds.length === 0, 'dead pinned rec culled');
check(tk.energy === eBefore, 'culled pin does not drain');

// tryToggleHold — gated by 'pin' skill, toggles pin/unpin on target
resetTk();
_unlocked.add('pin');
const togBody = makeBody(0, 1, -12);
const togRec = { type: 'crate', mass: 5, body: togBody, dead: false };
tk.target = { kind: 'prop', rec: togRec, body: togBody };
const denied0 = calls.audioDenied;
tryToggleHold();
check(tk.holds.length === 1, 'tryToggleHold pins aimed target');
check(calls.uiToast > 0, 'pin shows PINNED toast');
tryToggleHold();
check(tk.holds.length === 0 && togBody.type === CANNON.Body.DYNAMIC, 'second toggle unpins');
_unlocked.clear();
const deny0 = calls.denySkill;
tryToggleHold();
check(calls.denySkill === deny0 + 1, 'tryToggleHold without skill calls denySkill');

// holdMax gate — fill to cap then refuse
resetTk();
_unlocked.add('pin');
const bodies = [];
for (let i = 0; i < TK.holdMax; i++) {
  const b = makeBody(i * 2, 1, -14 - i);
  bodies.push({ kind: 'prop', rec: { type: 'crate', mass: 5, body: b, dead: false }, body: b });
  pinTarget(bodies[i]);
}
check(tk.holds.length === TK.holdMax, 'pins reach holdMax');
const toast0 = calls.uiToast;
tk.target = { kind: 'prop', rec: { type: 'crate', mass: 5, body: makeBody(9, 1, -20), dead: false }, body: makeBody(9, 1, -20) };
tryToggleHold();
check(tk.holds.length === TK.holdMax, 'pin beyond holdMax refused');
_unlocked.clear();
releaseAllHolds();

// pinHeldObject — carry -> pin conversion
resetTk();
const carryRec = makePropRec(5, 0, -10);
seizeTarget({ kind: 'prop', rec: carryRec, body: carryRec.body });
check(!!tk.held, 'carry established for pinHeldObject');
check(pinHeldObject() === true, 'pinHeldObject converts carry to pin');
check(!tk.held && tk.holds.length === 1 && carryRec.body.type === CANNON.Body.KINEMATIC,
  'pinned carry frozen, hand empty');
releaseAllHolds();

// ---------- 5. tether ----------
check(tetherSrcValid(null) === false, 'tetherSrcValid(null) false');
check(tetherSrcValid({ kind: 'prop', rec: { dead: true }, body: { position: {} } }) === false,
  'dead rec invalid tether source');
check(tetherSrcValid({ kind: 'building', rec: { dead: false, state: 'dead' }, body: { position: {} } }) === false,
  'dead building invalid tether source');
check(tetherSrcValid({ kind: 'prop', rec: { dead: false }, body: { position: {} } }) === true,
  'live prop valid tether source');
check(tetherSrcValid({ kind: 'drone', drone: { mode: 'dead' }, body: { position: {} } }) === false,
  'dead drone invalid tether source');

// full tryTether: arm -> destination click -> seize + bezier record.
// pickTargetCandidate is a function decl on the global — override it.
resetTk();
const tetherBody = makeBody(0, 1, -10);
const tetherRec = { type: 'crate', mass: 5, body: tetherBody, dead: false };
const tetherTarget = { kind: 'prop', rec: tetherRec, body: tetherBody, point: null };
let pickCalls = 0;
const origPick = globalThis.pickTargetCandidate;
globalThis.pickTargetCandidate = () => (++pickCalls === 1 ? tetherTarget : null);
tryTether(); // arms
check(tk.tetherSrc === tetherTarget, 'first tryTether arms source');
tryTether(); // destination click -> flight
globalThis.pickTargetCandidate = origPick;
check(!tk.tetherSrc, 'tether source consumed');
check(!!tk.held && tk.held.tether, 'tethered object held with flight record');
const tr = tk.held && tk.held.tether;
if (tr) {
  check(tr.dur >= TETHER_MIN_T && tr.dur <= TETHER_MAX_T, 'tether dur within clamps');
  check(tr.speed >= 8, 'tether speed floor');
  check(!!tr.ctrl && isFinite(tr.ctrl.x + tr.ctrl.y + tr.ctrl.z), 'tether ctrl point finite');
}
releaseHeld(1); // cleanup
tk.held = null;

// ---------- 6. losClear ----------
_colBoxes.length = 0;
check(losClear(V3(0, 10, 0), V3(0, 10, 20)) === true, 'losClear open air true');
_colBoxes.push({ minX: -2, maxX: 2, minZ: 8, maxZ: 12, y0: 0, y1: 30 });
check(losClear(V3(0, 10, 0), V3(0, 10, 20)) === false, 'losClear blocked by AABB false');
_colBoxes.length = 0;
_terrainH = 15; // terrain rises above the sightline midpoint
check(losClear(V3(0, 10, 0), V3(0, 10, 20)) === false, 'losClear blocked by terrain false');
_terrainH = -100;

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

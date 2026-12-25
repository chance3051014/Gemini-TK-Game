// verify_east_forest.js — Headless end-to-end verification for:
//   1. Smooth east road-to-forest transition & standalone dense pine forest
//   2. Optional Older Neighbor NPC near post-intro spawn + callout + in-world hat return
//   3. Stuck brown hat (no feather, non-colliding) + live first-person TK grab & scroll-pull glide
//   4. 1.45s quiet pause -> abrupt spoken "Hey." with NO subtitle popup
//   5. Hidden Mentor camp (no smoke, single dim hooded lantern, cairns, lean-to, boulder)
//   6. One-shot Mentor reveal cutscene: silent floating river stone + low TK hum + 2-option Dan choice + free-roam restore

const fs = require('fs');
const vm = require('vm');

const THREE = require('./lib/three.min.js');
const CANNON = require('./lib/cannon.js');

// Minimal DOM stub for subtitles, choice card, and canvas
const _elements = new Map();
function makeEl(tag, id) {
  const attrs = {};
  const classes = new Set();
  const listeners = {};
  const el = {
    tagName: (tag || 'DIV').toUpperCase(),
    id: id || '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: [],
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => { const on = f !== undefined ? !!f : !classes.has(c); if (on) classes.add(c); else classes.delete(c); return on; },
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] || null,
    appendChild: (ch) => { el.children.push(ch); if (ch.id) _elements.set(ch.id, ch); return ch; },
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    querySelectorAll: () => [],
    getContext: () => ({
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
  if (id) _elements.set(id, el);
  return el;
}

const bodyEl = makeEl('body', 'body');
const hudEl = makeEl('div', 'hud');
const pauseEl = makeEl('div', 'pauseOverlay');
bodyEl.appendChild(hudEl);
bodyEl.appendChild(pauseEl);

const winListeners = {};
const sandbox = {
  THREE, CANNON, console, Math, Date, Set, Map, Array, Object, Number, String, Boolean, RegExp, JSON,
  Float32Array, Uint32Array, Uint16Array, Uint8Array, Uint8ClampedArray, Int32Array,
  performance: { now: () => Date.now() },
  setTimeout: (fn) => 1, // manual deterministic stepping in test
  clearTimeout: () => {},
  fetch: () => Promise.resolve({ ok: false }),
  document: {
    body: bodyEl,
    pointerLockElement: null,
    exitPointerLock: () => { sandbox.document.pointerLockElement = null; },
    createElement: (tag) => makeEl(tag, ''),
    getElementById: (id) => _elements.get(id) || null,
    addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); },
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
  uiModalOpen: false,
  _xpAwarded: [],
  awardXP: (amt, label) => { sandbox._xpAwarded.push({ amt, label }); sandbox.prog.xp += amt; },
  _toasts: [],
  uiToast: (t, s) => { sandbox._toasts.push({ t, s }); },
  uiSetInteract: () => {},
  audioGrab: () => {},
  audioUi: () => {},
  fpTriggerImpulse: () => {},
  saveProgress: () => {},
};
sandbox.window = sandbox;
sandbox.window.addEventListener = (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); };
sandbox.window.removeEventListener = () => {};

vm.createContext(sandbox);
for (const file of ['js/config.js', 'js/noise.js', 'js/south_river.js', 'js/east_forest.js']) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
}

let passCount = 0, failCount = 0;
function check(cond, msg) {
  if (cond) { console.log('PASS:', msg); passCount++; }
  else { console.error('FAIL:', msg); failCount++; }
}

// 1. Build South River + East Forest
const root = sandbox.initSouthRiver();
check(!!root, 'initSouthRiver built root group cleanly');

const byName = new Map();
const logs = [];
root.traverse(o => {
  if (o.name) byName.set(o.name, o);
  if (o.name === 'EAST_FOREST_FALLEN_LOG') logs.push(o);
});

// Road-to-forest transition meshes
check(byName.has('TOWN_MAIN_EAST_SW_APRON_S') && byName.has('TOWN_MAIN_EAST_SW_APRON_N'),
  'East core sidewalk curb-drop aprons present at x=94..100.5');
check(byName.has('TOWN_MAIN_EAST_ROUND_ASPHALT') && byName.has('TOWN_MAIN_EAST_END_APRON_S') && byName.has('TOWN_MAIN_EAST_GRAVEL_FAN'),
  'East street end rounded asphalt nose + curb aprons + gravel fan present');
check(byName.has('EAST_FOREST_DIRT_TRAIL'), 'Winding east forest dirt/gravel trail present');

const yRoadEnd = sandbox.southRiverSurfaceY(150, 665.2);
const yTrailMid = sandbox.southRiverSurfaceY(178.8, 688.8);
const yTrailOverlook = sandbox.southRiverSurfaceY(189.2, 713.6);
check(Number.isFinite(yRoadEnd) && Number.isFinite(yTrailMid) && Number.isFinite(yTrailOverlook),
  `Walkable surface continuous from east road end along winding woods trail to lake overlook (${yRoadEnd?.toFixed(3)}, ${yTrailMid?.toFixed(3)}, ${yTrailOverlook?.toFixed(3)})`);

// Verify bridge deck stays minimal (bucket + NO LOITERING sign removed from bridge, moved to overlook)
check(!byName.has('BRIDGE_OVERTURNED_BUCKET') && !byName.has('BRIDGE_SIGN_NO_LOITERING'),
  'Bridge deck is clean and minimal (bucket & NO LOITERING sign removed)');
check(byName.has('OVERLOOK_BENCH') && byName.has('OVERLOOK_OVERTURNED_BUCKET') && byName.has('OVERLOOK_SIGN_NO_LOITERING'),
  'Scenic SE Lake Overlook has bench, overturned fishing bucket, and NO LOITERING sign together');

// Verify ENTIRE curved dirt trail stays strictly dry above water & clear of Mentor camp
const trailPts = sandbox.EAST_FOREST_CFG.trailPts;
let wetTrailSamples = 0;
let minCampTrailDist = Infinity;
const campPosCfg = sandbox.EAST_FOREST_CFG.campPos;
for (let i = 0; i < trailPts.length - 1; i++) {
  const a = trailPts[i], b = trailPts[i + 1];
  for (let s = 0; s <= 6; s++) {
    const u = s / 6;
    const tx = a.x + (b.x - a.x) * u;
    const tz = a.z + (b.z - a.z) * u;
    const c = sandbox.southRiverCarve(tx, tz);
    const h = sandbox.heightAt(tx, tz);
    if (c < -0.05 || h <= sandbox.SOUTH_RIVER_CFG.waterY + 1.0) wetTrailSamples++;
    minCampTrailDist = Math.min(minCampTrailDist, Math.hypot(tx - campPosCfg.x, tz - campPosCfg.z));
  }
}
check(wetTrailSamples === 0, `Curved dirt trail is 100% dry from River Town to Hat Tree & Overlook (wetSamples=${wetTrailSamples})`);
check(minCampTrailDist >= 25.0, `Mentor camp tucked far off main trail (minDist=${minCampTrailDist.toFixed(1)}m)`);

// Verify East Lake sits east of bridge corridor and river narrows under bridge (z = 696..750)
const lakeCenterCarve = sandbox.southRiverCarve(166, 776);
const bridgeNorthDry = sandbox.southRiverCarve(0, 696);
const bridgeMidWet = sandbox.southRiverCarve(0, 723);
const bridgeEastSideWet = sandbox.southRiverCarve(24, 723);
const overlookDry = sandbox.southRiverCarve(189.2, 713.6);
const overlookBenchDry = sandbox.southRiverCarve(188.6, 716.6);
check(lakeCenterCarve < -4.0 && bridgeMidWet < -3.0 && bridgeNorthDry > -1.7 && bridgeEastSideWet < -2.0 && overlookDry >= -0.05 && overlookBenchDry >= -0.05,
  `East Lake east of bridge, river narrows under deck, overlook dry (lake=${lakeCenterCarve.toFixed(2)}, bridgeMid=${bridgeMidWet.toFixed(2)}, overlook=${overlookDry.toFixed(2)})`);

// Dense standalone pine forest checks
const trunks = byName.get('EAST_FOREST_TRUNKS');
const canopies = byName.get('EAST_FOREST_CANOPIES');
const shrubs = byName.get('EAST_FOREST_UNDERGROWTH');
const rocks = byName.get('EAST_FOREST_MOSSY_ROCKS');
check(trunks && trunks.count >= 110 && canopies && canopies.count === trunks.count,
  `Standalone dense pine forest built (${trunks ? trunks.count : 0} instanced pines)`);
check(shrubs && shrubs.count >= 120, `Forest undergrowth density (${shrubs ? shrubs.count : 0} shrub clusters)`);
check(rocks && rocks.count >= 60, `Mossy forest rocks density (${rocks ? rocks.count : 0} rocks)`);
check(logs.length >= 8, `Fallen mossy logs present (${logs.length})`);

// Localized valley/woods mist check: ZERO mist encroaching into town/city (x < 158, z < 690)
const mistIM = byName.get('SOUTH_RIVER_VALLEY_MIST');
let mistTownLeak = 0;
let eastWoodsMist = 0;
if (mistIM) {
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  for (let i = 0; i < mistIM.count; i++) {
    mistIM.getMatrixAt(i, m);
    p.setFromMatrixPosition(m);
    if (p.z < 690 && p.x < 158) mistTownLeak++;
    if (p.z < 690 && p.x >= 162) eastWoodsMist++;
  }
}
check(mistTownLeak === 0 && eastWoodsMist >= 5,
  `Localized mist strictly out of town/city (leaks=${mistTownLeak}, eastWoodsWisps=${eastWoodsMist})`);

// 2. Older Neighbor NPC & optional post-intro callout
const st0 = sandbox.getEastForestState();
const neighborObj = byName.get('EAST_FOREST_OLDER_NEIGHBOR');
check(!!neighborObj, `Older Neighbor NPC placed at (${st0.neighborPos.x}, ${st0.neighborPos.z})`);
const distFromSpawn = Math.hypot(st0.neighborPos.x - 0, st0.neighborPos.z - 680);
check(distFromSpawn > 5.0 && distFromSpawn < 11.0, `Older Neighbor near post-intro spawn (${distFromSpawn.toFixed(2)}m ahead-right)`);

// Step 2.2s in free-roam near spawn -> callout triggers with subtitle
for (let i = 0; i < 48; i++) sandbox.updateEastForest(0.05, i * 0.05);
const subEl = _elements.get('cutsceneSubtitle');
check(!!subEl && subEl.classList.contains('show') && subEl.getAttribute('data-speaker') === 'OLDER NEIGHBOR',
  'Older Neighbor optional post-intro callout fires with speaker label & subtitle');

// 3. Stuck Brown Hat (no feather, non-colliding, live first-person TK grab + scroll pull)
const hatObj = byName.get('EAST_FOREST_STUCK_HAT');
check(!!hatObj && hatObj.visible, `Stuck brown hat perched at (${st0.hatPerchPos.x}, y+${st0.hatPerchPos.yOff}, ${st0.hatPerchPos.z})`);
let featherFound = false;
hatObj.traverse(o => { if (/feather/i.test(o.name || '')) featherFound = true; });
check(!featherFound, 'Hat has NO feather');

const bodiesBeforeHat = sandbox.PHYS_WORLD.bodies.length;
const ray = new THREE.Raycaster();
const aimOrigin = new THREE.Vector3(188.2, 1.7, 714.6);
const aimTarget = hatObj.position.clone();
ray.set(aimOrigin, aimTarget.clone().sub(aimOrigin).normalize());
const pick = sandbox.eastForestHatPick(ray, 18);
check(pick && pick.kind === 'story_hat' && pick.body === null,
  'Stuck hat targets cleanly with TK raycast and has zero Cannon.js body (non-colliding)');

sandbox.player.pos.set(188.2, 0.02, 714.6);
sandbox.camera.position.set(188.2, 1.7, 714.6);
sandbox.camera.lookAt(aimTarget);
sandbox.eastForestHatSeize();
check(!sandbox.isEastForestCutsceneActive() && sandbox.getEastForestState().hatState === 'held',
  'TK grabbing hat stays LIVE in first-person (no camera lock/cutscene)');
check(sandbox.PHYS_WORLD.bodies.length === bodiesBeforeHat,
  'Zero Cannon.js bodies added on hat grab (zero branch-snagging)');

// Hide neighbor subtitle first so we can verify "Hey." does NOT show any subtitle!
subEl.classList.remove('show');
sandbox.eastForestHatScroll(120); // scroll wheel back
check(sandbox.getEastForestState().hatState === 'gliding', 'Scroll-back triggers smooth scripted hat glide');

// Step 0.9s for glide completion
for (let i = 0; i < 20; i++) sandbox.updateEastForest(0.05, 3 + i * 0.05);
const stAfterHat = sandbox.getEastForestState();
check(stAfterHat.hasNeighborHat && stAfterHat.hatState === 'collected' && !hatObj.visible,
  'Hat glided to player, hid cleanly, and set hasNeighborHat=true');
check(!stAfterHat.mentorHeyPlayed, 'Mentor "Hey." waits for quiet pause before firing');

// Step 1.6s -> verify NO "Hey." fires while Mentor is locked!
for (let i = 0; i < 34; i++) sandbox.updateEastForest(0.05, 4 + i * 0.05);
const stLockedAfterHat = sandbox.getEastForestState();
check(sandbox.STORY_FLAGS && sandbox.STORY_FLAGS.visitedNorthLiaison === false && sandbox.STORY_FLAGS.heardForestRumor === false && !sandbox.isMentorUnlocked(),
  'Shared STORY_FLAGS initialized locked (visitedNorthLiaison=false, heardForestRumor=false)');
check(!stLockedAfterHat.mentorHeyPlayed && !stLockedAfterHat.mentorUnlocked,
  'Locked state: hat pickup stays quiet (NO "Hey." callout)');

// 4. Hidden Mentor Camp checks (props present, Mentor hidden, lantern OFF while locked)
const campObj = byName.get('EAST_FOREST_MENTOR_CAMP');
const mentorObj = byName.get('EAST_FOREST_MENTOR');
let smokeOrFireFound = false;
campObj.traverse(o => { if (/fire|smoke|flame|beacon/i.test(o.name || '')) smokeOrFireFound = true; });
check(!smokeOrFireFound, 'Hidden camp has ZERO campfire/smoke/beacon meshes');
const lanternObj = byName.get('MENTOR_CONCEALED_LANTERN');
let pLight = null;
if (lanternObj) lanternObj.traverse(o => { if (o.isPointLight) pLight = o; });
check(byName.has('MENTOR_CAIRN_GAP') && !byName.has('MENTOR_CAIRN_BEND') && !byName.has('MENTOR_CAIRN_CAMP') && byName.has('MENTOR_TARP_LEANTO') && byName.has('MENTOR_FLAT_BOULDER') && byName.has('MENTOR_TK_PROOF_STONE'),
  'Camp storytelling props present: single subtle gap river-stone cairn, weathered tarp lean-to, flat boulder, proof stone');
check(!!mentorObj && mentorObj.visible === false, 'Locked state: Mentor NPC is completely hidden/absent');
check(!!lanternObj && !!pLight && pLight.visible === false && pLight.intensity === 0, 'Locked state: concealed lantern is OFF/unlit');

// Walking directly into tucked NE camp while locked must trigger NO "Hey." and NO cutscene
sandbox.player.pos.set(campPosCfg.x - 1.5, 0.02, campPosCfg.z - 2.0);
for (let i = 0; i < 40; i++) sandbox.updateEastForest(0.05, 6.0 + i * 0.05);
check(!sandbox.getEastForestState().mentorHeyPlayed && !sandbox.isEastForestCutsceneActive(),
  'Locked state: entering clearing bend triggers NO "Hey." and NO cutscene');

// 5. Unlock Mentor via shared STORY_FLAGS.visitedNorthLiaison = true
sandbox.STORY_FLAGS.visitedNorthLiaison = true;
check(sandbox.isMentorUnlocked() === true, 'Flipping STORY_FLAGS.visitedNorthLiaison unlocks Mentor');

// Standing outside trigger radius (~5.7m away from Mentor) reveals NPC & lantern but does NOT fire "Hey."
const mpCfg = sandbox.EAST_FOREST_CFG.mentorPos;
sandbox.player.pos.set(mpCfg.x - 4.0, 0.02, mpCfg.z - 4.0);
for (let i = 0; i < 40; i++) sandbox.updateEastForest(0.05, 8.0 + i * 0.05);
const stUnlockedFar = sandbox.getEastForestState();
check(mentorObj.visible === true && stUnlockedFar.mentorVisible, 'Unlocked state: Mentor NPC becomes visible in clearing');
check(pLight.visible === true && pLight.intensity > 0 && pLight.intensity <= 2.0 && pLight.distance <= 10.0,
  `Unlocked state: concealed lantern turns ON (intensity=${pLight?.intensity?.toFixed(2)}, dist=${pLight?.distance})`);
check(!stUnlockedFar.mentorHeyPlayed && !sandbox.isEastForestCutsceneActive(),
  `Unlocked state: outside ${stUnlockedFar.mentorTriggerRadius}m trigger radius fires NO "Hey." and NO cutscene`);

// Walk inside tightened clearing-bend radius (~2.7m from Mentor)
sandbox.player.pos.set(mpCfg.x - 1.9, 0.02, mpCfg.z - 1.9);
sandbox.updateEastForest(0.05, 10.0);
check(!sandbox.getEastForestState().mentorHeyPlayed && !sandbox.isEastForestCutsceneActive(),
  'Unlocked state: entering clearing bend starts 1.45s quiet pause before "Hey."');

// Step through 1.45s quiet pause -> abrupt "Hey." fires with ZERO subtitle popup
for (let i = 0; i < 32; i++) sandbox.updateEastForest(0.05, 10.05 + i * 0.05);
const stAfterHey = sandbox.getEastForestState();
check(stAfterHey.mentorHeyPlayed, 'Abrupt Mentor "Hey." fired after quiet 1.45s pause inside clearing bend');
check(!subEl.classList.contains('show'), 'Abrupt "Hey." showed ZERO subtitle text before walking up');

// Step brief post-"Hey." beat (0.9s) -> focused reveal cutscene starts cleanly
for (let i = 0; i < 20 && !sandbox.isEastForestCutsceneActive(); i++) sandbox.updateEastForest(0.05, 11.7 + i * 0.05);
check(sandbox.isEastForestCutsceneActive(), 'Mentor reveal cutscene triggered after "Hey." inside clearing bend');

// Step through cam_in (1.0s) into proof phase
for (let i = 0; i < 24; i++) sandbox.updateEastForest(0.05, 13.0 + i * 0.05);
const proofStoneMesh = byName.get('MENTOR_TK_PROOF_STONE');
const baseStoneY = proofStoneMesh.position.y;
// Step 1.5s into silent floating stone lift
for (let i = 0; i < 30; i++) sandbox.updateEastForest(0.05, 7.2 + i * 0.05);
const peakStoneY = proofStoneMesh.position.y;
const peakHum = sandbox.eastForestTkHumLevel();
check(peakStoneY > baseStoneY + 0.45 && peakHum > 0.5,
  `Silent TK-proof river stone levitated cleanly (+${(peakStoneY - baseStoneY).toFixed(2)}m) with subtle TK hum (${peakHum.toFixed(2)})`);

// Step through rest of proof + 3 dialogue lines until 2-option Dan choice card opens
for (let i = 0; i < 420 && !sandbox.isEastForestChoiceOpen(); i++) {
  sandbox.updateEastForest(0.1, 9.0 + i * 0.1);
}
check(sandbox.isEastForestChoiceOpen(), '2-option Dan choice card opened after Mentor dialogue');
const choiceCard = _elements.get('mentorChoiceCard');
check(!!choiceCard && !choiceCard.classList.contains('hidden'), 'Choice card DOM visible with Tell him / Lie-dodge options');

// Pick "Tell him" -> Mentor warns about Dan, then returns to free-roam cleanly
sandbox.getEastForestState().selectDanChoice('told');
check(!sandbox.isEastForestChoiceOpen(), 'Choice card closed cleanly upon selecting Tell him');
for (let i = 0; i < 260 && sandbox.isEastForestCutsceneActive(); i++) {
  sandbox.updateEastForest(0.05, 55 + i * 0.05);
}
const stAfterReveal = sandbox.getEastForestState();
check(!stAfterReveal.cutsceneActive && stAfterReveal.mentorRevealed && stAfterReveal.mentorDanChoice === 'told',
  'Mentor cutscene finished cleanly, persisted mentorRevealed=true & mentorDanChoice="told", restored free-roam');

// Verify strictly one-shot: walking around camp again does NOT re-trigger
sandbox.updateEastForest(0.05, 70.0);
check(!sandbox.isEastForestCutsceneActive(), 'Mentor reveal cutscene is strictly one-shot (does not re-trigger)');

// 6. In-world Hat Return to Older Neighbor (NO cutscene, hat appears on head, XP granted)
const xpBeforeReturn = sandbox.prog.xp;
sandbox.player.pos.set(6.5, 0.2, 677.2);
sandbox.updateEastForest(0.05, 72.0);
const stReturned = sandbox.getEastForestState();
const returnedHatMesh = byName.get('NEIGHBOR_RETURNED_HAT');
check(stReturned.neighborHatReturned && !sandbox.isEastForestCutsceneActive(),
  'Walking back to Older Neighbor hands hat back in-world with NO cutscene');
check(!!returnedHatMesh && returnedHatMesh.visible, 'Returned brown hat now sits on Older Neighbor head');
check(sandbox.prog.xp > xpBeforeReturn, `Small XP bump awarded on hat return (+${sandbox.prog.xp - xpBeforeReturn} XP)`);

console.log(`\nSUMMARY: ${passCount} passed, ${failCount} failed`);
process.exit(failCount > 0 ? 1 : 0);

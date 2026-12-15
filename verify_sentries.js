// Headless check: Combine surveillance drones + wanted/heat system.
// Config sanity, sentry construction, wanted-level math, heat decay,
// SPOTTED reporting, rebel marking, response-unit dispatch.
// Run: node verify_sentries.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/sentries.js',
]);
console.log('scripts loaded');

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

// ---------- minimal world state (same pattern as verify_village) ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;
// sentries' perception calls these — stubbed so nothing blocks/aggros
forEachCollisionBox = () => {};
uiToast = () => {};
uiSetInteract = () => {};
enemies = [];                       // sentries.js iterates this global
player = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, dead: false };
heightAt = heightAt;                // real terrain height from noise.js
let spawnCalls = [];
spawnEnemy = (x, z, kind) => {      // capture dispatches; fake a live enemy
  const e = { dead: false, faction: 'combine', kind,
              provoked: false, storyTag: null, noRespawn: false,
              body: { position: { x, y: 0, z } } };
  enemies.push(e);
  spawnCalls.push({ x, z, kind });
  return e;
};

// ---------- 1. config sanity ----------
check(Array.isArray(SENTRIES) && SENTRIES.length >= 1 && SENTRIES.length <= 5,
  `SENTRIES has ${SENTRIES && SENTRIES.length} routes`);
for (const [i, r] of (SENTRIES || []).entries()) {
  check(Array.isArray(r.pts) && r.pts.length >= 2, `route ${i}: >=2 waypoints`);
  check(r.speed > 0 && r.h > 0, `route ${i}: speed=${r.speed} h=${r.h} sane`);
  for (const p of r.pts) check(Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1]),
    `route ${i}: waypoint [${p}] numeric`);
}
check(SENTRY.scanRange > 0 && SENTRY.trackNeed > 0 && SENTRY.scanDt > 0, 'SENTRY scan/track fields sane');
check(WANTED.maxLevel >= 1 && WANTED.crimeHeat > 0 && WANTED.killHeat > 0, 'WANTED heat fields sane');
check(WANTED.decayNear < WANTED.decayFar, `decay faster far from roads (${WANTED.decayNear} < ${WANTED.decayFar})`);
check(WANTED.farDist > 0 && WANTED.responseMax >= 1, 'WANTED distance/response fields sane');

// ---------- 2. construction ----------
initSentries();
check(sentries.length === SENTRIES.length, `initSentries spawned ${sentries.length} sentries`);
for (const s of sentries) {
  check(!!s.body && !!s.group && !!s.route, 'sentry has body+group+route');
  check(s.body.type === CANNON.Body.KINEMATIC, 'sentry body is KINEMATIC');
  check(s.state === 'patrol', 'sentry starts in patrol');
}

// ---------- 3. wanted-level math ----------
resetSentries();
check(wantedLevel() === 0, 'clean player: wantedLevel 0');
sentryCrime(20);
check(wantedLevel() === 1, `heat 20 -> level 1 (got ${wantedLevel()})`);
sentryCrime(30); // heat 50
check(wantedLevel() === 2, `heat 50 -> level 2 (got ${wantedLevel()})`);
sentryCrime(200); // capped at 100
check(_heat === 100, `heat caps at 100 (got ${_heat})`);
check(wantedLevel() === WANTED.maxLevel, `heat 100 -> maxLevel ${WANTED.maxLevel}`);
resetSentries();
check(wantedLevel() === 0 && _heat === 0, 'resetSentries clears heat');

// ---------- 4. heat decay — faster far from roads ----------
// player at (0,0) is >farDist from every road segment -> decayFar applies
sentryCrime(30);
const h0 = _heat;
for (let i = 0; i < 20; i++) updateSentries(0.5, 200 + i * 0.5); // 10 s, past graceT
check(_heat < h0, `heat decays over time (${h0} -> ${_heat.toFixed(1)})`);
check(wantedLevel() === 0, 'heat fully decayed -> level 0');

// ---------- 5. response dispatch — level 2+ heat spawns units ----------
resetSentries();
enemies.length = 0; spawnCalls.length = 0;
sentryCrime(WANTED.responseHeat + 10); // lvl 2, heat above threshold
player.pos.x = 200; player.pos.z = 500; // on the cross street
for (let i = 0; i < 4; i++) updateSentries(0.5, 300 + i * 0.5);
check(spawnCalls.length >= 1, `response dispatch spawned ${spawnCalls.length} units`);
check(spawnCalls.every(c => ['cop', 'rifleman', 'enforcer'].includes(c.kind)),
  `response kinds valid: ${spawnCalls.map(c => c.kind).join(',')}`);
check(enemies.filter(e => e.storyTag === 'response' && e.provoked && e.noRespawn).length === spawnCalls.length,
  'response units tagged provoked+noRespawn');
// cooldown: immediate second dispatch should NOT spawn more
const before = spawnCalls.length;
for (let i = 0; i < 4; i++) updateSentries(0.5, 302 + i * 0.5);
check(spawnCalls.length === before, 'response cooldown blocks immediate re-dispatch');

// ---------- 6. SPOTTED reporting — sustained sighting raises heat ----------
resetSentries();
enemies.length = 0;
// the player must be WANTED to be a sentry target at all
sentryCrime(20);
// park a sentry 10 m from the player, warm, and feed it scan ticks
const s = sentries[0];
s.body.position.set(player.pos.x + 10, player.pos.y + 10, player.pos.z);
s.state = 'track'; s.trackT = SENTRY.trackNeed - 0.1; s.reported = false;
const heatBefore = _heat;
for (let i = 0; i < 6; i++) updateSentries(0.3, 400 + i * 0.3);
check(_heat > heatBefore, `sighting reported -> heat rose (${heatBefore} -> ${_heat})`);
check(sentrySpotted() || _spottedUntil > 400, 'SPOTTED window active after report');
check(s.state === 'cool', 'sentry enters cool-down after reporting');
check(radarBlips.some(b => b.color === '#ff4433'), 'red radar blip dropped for player');

// ---------- 7. rebel marking — orange blip, no player heat ----------
resetSentries();
enemies.length = 0;
const rebel = { dead: false, faction: 'rebel', kind: 'rebel',
                body: { position: { x: s.body.position.x + 8, y: s.body.position.y - 8, z: s.body.position.z } } };
enemies.push(rebel);
_heat = 0;
s.state = 'track'; s.trackT = SENTRY.trackNeedRebel - 0.2; s.reported = false; s.loseT = 0;
for (let i = 0; i < 8; i++) updateSentries(0.3, 500 + i * 0.3);
check(radarBlips.some(b => b.color === '#ff9933'), 'orange radar blip for rebel signature');
check(_heat === 0, 'rebel marking does not heat the player');

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

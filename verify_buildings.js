// Headless check: compound-body architecture + deferred materialization.
// Untouched buildings must cost ~1 cannon body (the compound), per-block
// bodies stay out of PHYS_WORLD until the building is touched, and
// updateBuildings materializes them progressively without double
// coverage. Also covers the procedural CITY_FILL district entries.
// Run: node verify_buildings.js  (auto-discovered by check.js)
const fs = require('fs');
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts(['lib/three.min.js', 'lib/cannon.js', 'js/config.js', 'js/noise.js', 'js/world.js']);
console.log('scripts loaded');

// globals environment.js + env_buildings.js expect at call time
vm.runInThisContext('const siteRecords = []; const natureRecords = [];');
stub.loadScripts(['js/environment.js', 'js/env_buildings.js', 'js/brutalist_buildings.js']);
console.log('environment + buildings loaded');

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

// peripheral stubs — gameplay side-effects the building code calls
vm.runInThisContext(`
  function fxSparks(){} function fxDebris(){} function fxImpact(){}
  function audioBreak(){} function audioDenied(){}
  function addResource(){} function awardTkXp(){}
  function uiToast(){}
  function distToPlayer(){ return 0; }
  function seismicCap(){ return 9999; }
`);

scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
// mirror world.js init: GridBroadphase + the body.shape patch — without
// these the step smoke test exercises NaiveBroadphase and misses the
// exact crash the compound sentinel fixes
PHYS_WORLD.broadphase = new CANNON.GridBroadphase(
  new CANNON.Vec3(-1760, -50, -1760), new CANNON.Vec3(1760, 200, 1760), 340, 3, 340);
const _worldAddBody = PHYS_WORLD.addBody.bind(PHYS_WORLD);
PHYS_WORLD.addBody = function (b) {
  if (!b.shape && b.shapes && b.shapes.length) b.shape = b.shapes[0];
  return _worldAddBody(b);
};
STATIC_AABBS.length = 0;

// ---------- config sanity: procedural district ----------
const cityCount = BUILDINGS.filter(b => b.style === 'city').length;
check(cityCount > 80, `city buildings incl. procedural fill: ${cityCount}`);
const fill = BUILDINGS.filter(b => b.fill);
check(fill.length >= 40, `procedural fill buildings generated: ${fill.length}`);
check(fill.every(b => b.style === 'city' && b.w > 8 && b.d > 8 && b.h >= 8),
  'filler entries all valid city specs');
check(new Set(fill.map(b => b.x + ',' + b.z)).size === fill.length,
  'filler positions unique (no stacked duplicates)');

// ---------- generate the whole city ----------
queueBuildingGeneration();
let guard = 0;
while (pendingBuildings.length && guard++ < 200000) pumpBuildingQueue();
check(guard < 200000, 'generation queue drained');
const totalBlocks = buildingRecords.reduce((n, r) => n + r.blocks.length, 0);
console.log(`  ${buildingRecords.length} buildings, ${totalBlocks} blocks`);
check(buildingRecords.length >= 90, `building records created: ${buildingRecords.length}`);

// ---------- THE key check: ~1 body per building, not per block ----------
const expectedCompounds = buildingRecords.reduce((n, r) => n + r.compoundBodies.length, 0);
check(PHYS_WORLD.bodies.length === expectedCompounds,
  `cannon bodies at rest = ${PHYS_WORLD.bodies.length} (compound grid per building, got ${expectedCompounds} expected)`);

// every block deferred, compound covers all live blocks
let badDeferred = 0, badCompound = 0, noShape = 0;
for (const rec of buildingRecords) {
  const live = rec.blocks.filter(b => b.state !== 'dead').length;
  const compoundShapes = rec.compoundBodies.reduce((n, cb) => n + cb.shapes.length, 0);
  if (compoundShapes !== live) badCompound++;
  for (const b of rec.blocks) {
    if (b.state !== 'dead' && (b.bodyInWorld || !b.compoundShape)) badDeferred++;
    if (b.state === 'dead' && b.compoundShape) noShape++;
  }
}
check(badDeferred === 0, `all live blocks deferred (bodyInWorld=false, compoundShape set): ${badDeferred} bad`);
check(badCompound === 0, `compound shape count == live blocks for every building: ${badCompound} bad`);
check(noShape === 0, `no dead block retains compound coverage`);

// ---------- compound transform matches per-block body transform ----------
{
  const rec = buildingRecords.find(r => r.blocks.length > 20) || buildingRecords[0];
  const b = rec.blocks.find(x => x.state === 'static');
  const cb = b.compoundOwner;
  const i = cb.shapes.indexOf(b.compoundShape);
  const off = cb.shapeOffsets[i];
  const q = cb.quaternion, p = cb.position;
  const w = new CANNON.Vec3();
  q.vmult(off, w);
  const dx = p.x + w.x - b.body.position.x;
  const dy = p.y + w.y - b.body.position.y;
  const dz = p.z + w.z - b.body.position.z;
  check(Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6 && Math.abs(dz) < 1e-6,
    `compound shape world pos == block body pos (err ${Math.hypot(dx, dy, dz).toExponential(2)})`);
}

// ---------- contact -> block resolution through the compound ----------
{
  const rec = buildingRecords.find(r => r.blocks.length > 20) || buildingRecords[0];
  const b = rec.blocks.find(x => x.state === 'static' && x.aabb);
  const cb = b.compoundOwner;
  // ri is body-local — the shape offset IS the spec-local center
  const fake = { contact: {
    bi: cb, bj: null,
    ri: new CANNON.Vec3(b.spec.x, b.spec.y, b.spec.z),
    rj: new CANNON.Vec3(),
    getImpactVelocityAlongNormal: () => 10,
  } };
  const hit = buildingBlockFromContact(cb, fake);
  check(hit === b, 'buildingBlockFromContact resolves compound hit to correct block');
  // and a non-building body resolves to null
  check(buildingBlockFromContact({ mass: 5 }, fake) === null,
    'buildingBlockFromContact ignores non-building bodies');
}

// ---------- physics smoke: broadphase + narrowphase must not throw ----------
// GridBroadphase reads body.shape.type — compound bodies need the
// sentinel shape or every step dies with "undefined.type". Drop a
// dynamic body onto a compound building and step the world for real.
{
  const rec = buildingRecords[0];
  const cb = rec.compoundBodies[0];
  const probe = new CANNON.Body({ mass: 30 });
  probe.addShape(new CANNON.Box(new CANNON.Vec3(1, 1, 1)));
  probe.position.set(cb.position.x, cb.position.y + 15, cb.position.z);
  PHYS_WORLD.addBody(probe);
  let threw = null;
  try { for (let i = 0; i < 30; i++) PHYS_WORLD.step(1 / 60); }
  catch (e) { threw = e; }
  check(!threw, `physics steps over compound city without throwing${threw ? ' — ' + threw.message : ''}`);
  PHYS_WORLD.removeBody(probe);
}

// ---------- grab a static block: materialization begins ----------
const grabRec = buildingRecords.find(r => r.blocks.length > 10);
const grabBlock = grabRec.blocks.find(b => b.state === 'static');
const bodiesBefore = PHYS_WORLD.bodies.length;
check(buildingGrab(grabBlock) === true, 'buildingGrab on compound-covered static block');
check(grabBlock.state === 'held' && grabBlock.bodyInWorld === true,
  'grabbed block held + body in world');
check(!grabBlock.compoundShape, 'grabbed block dropped compound coverage');
check(pendingMaterialize.includes(grabRec), 'materialization queued for grabbed building');
check(PHYS_WORLD.bodies.length === bodiesBefore + 1,
  'grab added exactly one body (the held block)');

// ---------- updateBuildings materializes progressively ----------
let steps = 0;
while (pendingMaterialize.length && steps++ < 200) updateBuildings(0.016);
check(pendingMaterialize.length === 0, `materialization drained in ${steps} frames`);
check(grabRec.compoundBodies.length === 0, 'compound grid removed after materialization');
const unmaterialized = grabRec.blocks.filter(b => b.state !== 'dead' && !b.bodyInWorld).length;
check(unmaterialized === 0, `every live block has a world body: ${unmaterialized} missing`);
const compoundLeft = buildingRecords.filter(r => r.compoundBodies.length).length;
check(compoundLeft === buildingRecords.length - 1,
  `only untouched buildings keep compounds: ${compoundLeft} left of ${buildingRecords.length}`);

// coverage continuity: compound shape count dropped to zero shapes-worth
// — every static block now collides via its own body, none double-covered
const stillCovered = grabRec.blocks.filter(b => b.compoundShape).length;
check(stillCovered === 0, `no stale compound shapes after materialization: ${stillCovered}`);

// ---------- damage path on a still-compound building ----------
const dmgRec = buildingRecords.find(r => r.compoundBodies.length && r.blocks.length > 10);
const dmgBlock = dmgRec.blocks.find(b => b.state === 'static');
const fromPos = { x: dmgBlock.body.position.x + 5, y: dmgBlock.body.position.y, z: dmgBlock.body.position.z };
hitBuildingBlock(dmgBlock, 500, fromPos); // huge hit -> shatter
updateBuildings(0.016);
check(dmgBlock.state === 'dead', 'compound-covered block can be damaged to death');
check(!dmgBlock.compoundShape, 'dead block dropped compound coverage');
// drops are queued (narrowphase-safe) — shapes may lead the markers by
// exactly the number of drops still in pendingCompoundDrops for this cb
const covered = dmgRec.blocks.filter(b => b.compoundShape).length;
const shapeCount = dmgRec.compoundBodies.reduce((n, cb) => n + cb.shapes.length, 0);
const inFlight = pendingCompoundDrops.filter(d => dmgRec.compoundBodies.includes(d.cb)).length;
check(shapeCount === covered + inFlight,
  `compound shapes == covered + in-flight drops (${shapeCount} vs ${covered}+${inFlight})`);

// ---------- full reset ----------
resetBuildings();
check(buildingRecords.length === 0, 'resetBuildings clears records');
check(PHYS_WORLD.bodies.length === 0, `resetBuildings removes all bodies (got ${PHYS_WORLD.bodies.length})`);

console.log(fail ? `\n${fail} FAILURES` : '\nALL PASS');
process.exit(fail ? 1 : 0);

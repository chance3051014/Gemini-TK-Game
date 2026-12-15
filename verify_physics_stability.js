// Headless verification for global physics stability, damping, contact friction,
// centered box/cylinder colliders, natural tip-over, and full rest/sleep.
// Run: node verify_physics_stability.js  (auto-discovered by check.js)
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/world.js',
]);
vm.runInThisContext(`
  const siteRecords = [];
  function fxSparks(){} function fxDebris(){} function fxImpact(){}
  function fxExplosion(){} function audioBreak(){} function audioDenied(){}
  function audioExplode(){} function addResource(){} function awardTkXp(){}
  function uiToast(){} function shakeCamera(){} function damagePlayer(){}
  function distToPlayer(){ return 10; } function seismicCap(){ return 9999; }
  function uiSyncQualityBtns(){} function initMinimap(){} function buildBuildings(){}
  function setPostFXEnabled(){}
`);
stub.loadScripts(['js/props.js', 'js/environment.js', 'js/env_nature.js', 'js/env_buildings.js']);

let fail = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) fail++;
};

global.location = { search: '' };
THREE.WebGLRenderer = function () {
  this.domElement = stub.makeEl('canvas');
  this.shadowMap = {};
  this.getContext = () => null;
  this.setPixelRatio = () => {};
  this.setSize = () => {};
};
initWorld();
initProps();
initNaturePools();

// 1. Global ContactMaterial & solver defaults
const dcm = PHYS_WORLD.defaultContactMaterial;
check(dcm.friction >= 0.65, `defaultContactMaterial.friction=${dcm.friction} >= 0.65`);
check(dcm.restitution <= 0.12, `defaultContactMaterial.restitution=${dcm.restitution} <= 0.12`);
check(PHYS_DEFAULTS.linearDamping >= 0.12 && PHYS_DEFAULTS.linearDamping <= 0.4,
  `PHYS_DEFAULTS.linearDamping=${PHYS_DEFAULTS.linearDamping} sane`);
check(PHYS_DEFAULTS.angularDamping >= 0.3 && PHYS_DEFAULTS.angularDamping <= 0.7,
  `PHYS_DEFAULTS.angularDamping=${PHYS_DEFAULTS.angularDamping} sane`);
check(PHYS_DEFAULTS.sleepSpeedLimit <= 0.3, `sleepSpeedLimit=${PHYS_DEFAULTS.sleepSpeedLimit} tight`);
check(PHYS_DEFAULTS.sleepTimeLimit >= 0.4 && PHYS_DEFAULTS.sleepTimeLimit <= 1.0,
  `sleepTimeLimit=${PHYS_DEFAULTS.sleepTimeLimit} sane`);

// 2. All dynamic prop types use centered Box or Cylinder colliders + global damping
const rng = makeRng(42);
for (const type of Object.keys(PROP_TYPES)) {
  const rec = createProp(type, 120, 120, 0, rng, { debris: true });
  check(!!rec, `created prop ${type}`);
  if (!rec) continue;
  const b = rec.body;
  const sh = b.shapes[0];
  const isBoxOrCyl = !!(sh && (sh.halfExtents || (sh.vertices && sh.vertices.length)));
  check(isBoxOrCyl, `prop ${type} uses Box/Cylinder collider (not Sphere)`);
  check(b.linearDamping === PHYS_DEFAULTS.linearDamping && b.angularDamping === PHYS_DEFAULTS.angularDamping,
    `prop ${type} inherits global damping`);
  removeProp(rec);
}

// 3. Nature colliders (tree = cylinder, rock/bush = centered box)
const tRec = makeNatureRecord('tree', 'test', 50, 50, 1.0, 0, 0.5);
const rRec = makeNatureRecord('rock', 'test', 60, 50, 1.0, 0, 0);
const bRec = makeNatureRecord('bush', 'test', 70, 50, 1.0, 0, 0);
check(tRec && tRec.body.shapes[0].vertices && tRec.body.shapes[0].vertices.length > 0, 'tree uses Cylinder collider');
check(rRec && !!rRec.body.shapes[0].halfExtents, 'rock uses centered Box collider');
check(bRec && !!bRec.body.shapes[0].halfExtents, 'bush uses centered Box collider');

// 4. Physics tip-over, Y-spin bleeding, flush grounding, and full sleep simulation
let _testIdx = 0;
function makeTestBody(label, shape, quatShape, mass, euler, spin) {
  const x = (_testIdx++) * 14;
  const b = new CANNON.Body({ mass, position: new CANNON.Vec3(x, 3.0, 0) });
  if (quatShape) b.addShape(shape, new CANNON.Vec3(0, 0, 0), quatShape);
  else b.addShape(shape);
  b.updateMassProperties();
  b.quaternion.setFromEuler(euler[0], euler[1], euler[2]);
  b.angularVelocity.set(spin[0], spin[1], spin[2]);
  b.velocity.set(1.2, -1.5, -0.8);
  b.allowSleep = true;
  PHYS_WORLD.addBody(b);
  return { label, b };
}

const cases = [
  makeTestBody('wall_panel_tilted', new CANNON.Box(new CANNON.Vec3(2.0, 1.5, 0.18)), null, 45, [0.42, 0.3, 0.35], [1.5, 8.0, -1.2]),
  makeTestBody('plank_on_edge',     new CANNON.Box(new CANNON.Vec3(1.1, 0.06, 0.25)), null, 2,  [0.85, 0.2, 0.65], [2.0, 9.0, 2.0]),
  makeTestBody('crate_45deg_edge',  new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)),  null, 5,  [0.785, 0.1, 0.785], [0.5, 7.5, -0.5]),
  makeTestBody('barrel_tipped',     new CANNON.Cylinder(0.36, 0.36, 0.95, 10), Z_TO_Y, 7, [0.95, 0.0, 0.2], [1.0, 6.0, 1.0]),
  makeTestBody('tree_felled',       new CANNON.Cylinder(0.18, 0.36, 3.2, 8),   Z_TO_Y, 14, [0.35, 0.5, 0.15], [1.5, 5.0, 1.5]),
  makeTestBody('lamp_tipped',       new CANNON.Box(new CANNON.Vec3(0.18, 1.8, 0.18)), null, 18, [0.38, 0.0, 0.12], [0.8, 4.0, 0.5]),
  makeTestBody('boulder_spinning',  new CANNON.Box(new CANNON.Vec3(0.78, 0.70, 0.75)), null, 45, [0.5, 0.4, 0.6], [2.0, 10.0, -2.0]),
];

const dt = 1 / 60;
const groundY = 0;
for (let step = 0; step < 300; step++) { // 5 seconds max
  PHYS_WORLD.step(dt);
  stepPhysicsStability(dt);
  for (const c of cases) {
    if (c.b.sleepState !== CANNON.Body.SLEEPING) {
      settleDynamicBodyOnGround(c.b, groundY, dt);
    }
  }
}

for (const c of cases) {
  const b = c.b;
  const sup = bodyGroundSupport(b, {});
  const lin = Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z);
  const ang = Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z);
  const gap = Math.abs(b.position.y - (groundY + sup.extY));
  check(sup.isFlat, `${c.label} settled flat onto a face (isFlat=${sup.isFlat})`);
  check(gap < 0.05, `${c.label} rests flush on ground (gap=${gap.toFixed(4)}m)`);
  check(lin < 0.05 && ang < 0.05, `${c.label} stopped moving & spinning (lin=${lin.toFixed(3)}, ang=${ang.toFixed(3)})`);
  check(b.sleepState === CANNON.Body.SLEEPING, `${c.label} entered full sleep (state=${b.sleepState})`);
}

if (fail) {
  console.error(`FAILED: ${fail} check(s)`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');

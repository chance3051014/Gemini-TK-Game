// Headless verification: velocity-driven enemy troop & NPC locomotion system
// Checks clamped dt, velocity-driven stride phase (no fixed timers / no idle leg jitter),
// Schmitt-trigger hysteresis between idle / relaxed patrol walk / pursuit run,
// physics-step ripple filtering, smooth joint & yaw lerping, live troop patrol vs
// pursuit transitions, sidewalk stroller & townsfolk NPC animation, GLB phase-matched
// crossfade + speed scaling, and preserved TK compatibility.
// Run: node verify_locomotion.js  (auto-discovered by check.js)
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/noise.js',
  'js/world.js',
  'js/characters.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/settlement.js',
]);
console.log('scripts loaded');

// Minimal runtime environment (bind into top-level VM lexical scope for let PHYS_WORLD/scene/etc.)
vm.runInThisContext(`
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.gravity.set(0, -GRAVITY, 0);
  heightAt = () => 0;
  surfaceHeightAt = () => 0;
  sidewalkLiftAt = () => 0;
  insideAnyBuilding = () => false;
  forEachCollisionBox = () => {};
  propBodies = [];
  pendingBodyRemovals = [];
  player = { pos: new THREE.Vector3(0, 0, 0), dead: false };
  uiToast = () => {};
  fxImpact = () => {};
  fxDebris = () => {};
  fxMuzzle = () => {};
  audioEnemyShot = () => {};
  audioShoot = () => {};
  damagePlayer = () => {};
  shakeCamera = () => {};
  awardXP = () => {};
  spawnDmgNum = () => {};
  cars = [];
`);

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

// ---------- 1. Clamped delta time ----------
check(locoClampDt(0.5) === LOCO_CFG.dtMax && locoClampDt(10) === LOCO_CFG.dtMax &&
      Math.abs(locoClampDt(1 / 60) - 1 / 60) < 1e-6 && locoClampDt(NaN) > 0 && locoClampDt(-1) > 0,
  `locoClampDt clamps large/invalid deltas safely (max=${LOCO_CFG.dtMax}s)`);

// ---------- 2. Velocity-driven phase & zero idle leg jitter ----------
{
  const loco = locoCreateState(0, 0, 0);
  const rig = {
    legL: { rotation: { x: 0.4 } }, legR: { rotation: { x: -0.4 } },
    kneeL: { rotation: { x: 0.2 } }, kneeR: { rotation: { x: 0.2 } },
    armL: { rotation: { x: -0.3 } }, armR: { rotation: { x: 0.3 } },
    elbowL: { rotation: { x: -0.2 } }, elbowR: { rotation: { x: -0.2 } },
    torso: { rotation: { x: 0.1, z: 0 }, scale: { y: 1 } },
    headG: { rotation: { x: 0, z: 0 } },
  };
  loco.legL = 0.4; loco.legR = -0.4;
  const startPhase = loco.phase;
  // Stationary for 1.5s -> phase must NOT advance and legs must settle smoothly to 0
  let maxStepDelta = 0;
  let prevLeg = rig.legL.rotation.x;
  for (let i = 0; i < 90; i++) {
    locoStep(loco, 0, 0, 1 / 60, { grounded: true });
    locoApplyRig(loco, rig, 1 / 60, {});
    const d = Math.abs(rig.legL.rotation.x - prevLeg);
    if (d > maxStepDelta) maxStepDelta = d;
    prevLeg = rig.legL.rotation.x;
  }
  check(loco.state === 'idle' && loco.phase === startPhase &&
        Math.abs(rig.legL.rotation.x) < 1e-3 && Math.abs(rig.legR.rotation.x) < 1e-3,
    `stationary character stays idle with 0 stride phase drift and legs settled cleanly to 0 (legL=${rig.legL.rotation.x.toFixed(5)})`);
  check(maxStepDelta < 0.08,
    `joint lerping smoothly decays leg posture without snapping (maxDelta/frame=${maxStepDelta.toFixed(4)} rad)`);

  // Relaxed patrol walk at 1.75 m/s for 2.0s -> phase advances proportional to distance / walkCycleDist
  let x = 0;
  let totalPhase = 0;
  let prevPh = loco.phase;
  const walkSpd = 1.75;
  for (let i = 0; i < 120; i++) {
    x += walkSpd / 60;
    locoStep(loco, x, 0, 1 / 60, { grounded: true });
    locoApplyRig(loco, rig, 1 / 60, {});
    let dp = loco.phase - prevPh;
    if (dp < 0) dp += Math.PI * 2;
    totalPhase += dp;
    prevPh = loco.phase;
  }
  const expectedWalkPhase = (walkSpd * 2.0 / LOCO_CFG.walkCycleDist) * Math.PI * 2;
  check(loco.state === 'walk' && Math.abs(totalPhase - expectedWalkPhase) / expectedWalkPhase < 0.12,
    `relaxed patrol walk (${walkSpd} m/s) stays in 'walk' and matches stride length (phase=${totalPhase.toFixed(2)} vs ~${expectedWalkPhase.toFixed(2)} rad)`);

  // Frame hitch (dt = 0.5s with big step): clamped dt keeps single-frame joint delta bounded
  const legBefore = rig.legL.rotation.x;
  x += 0.08;
  locoStep(loco, x, 0, 0.5, { grounded: true });
  locoApplyRig(loco, rig, 0.5, {});
  check(Math.abs(rig.legL.rotation.x - legBefore) < 0.35 && Number.isFinite(rig.legL.rotation.x),
    `large frame-time hitch (dt=0.5s) is clamped and keeps joint delta bounded (${Math.abs(rig.legL.rotation.x - legBefore).toFixed(3)} rad)`);
}

// ---------- 3. Schmitt-trigger hysteresis between idle / walk / run ----------
{
  const loco = locoCreateState(0, 0, 0);
  let x = 0;
  const runAtSpeed = (spd, frames) => {
    for (let i = 0; i < frames; i++) {
      x += spd / 60;
      locoStep(loco, x, 0, 1 / 60, { grounded: true });
    }
  };
  runAtSpeed(0.24, 60); // below walkEnter (0.30) -> stays idle
  const stayIdleBelowEnter = loco.state === 'idle';
  runAtSpeed(0.45, 45); // above walkEnter -> enters walk
  const enteredWalk = loco.state === 'walk';
  runAtSpeed(0.22, 60); // inside walk hysteresis band (0.16..0.30) -> stays walk!
  const heldWalkInBand = loco.state === 'walk';
  runAtSpeed(0.08, 60); // below walkExit (0.16) -> exits to idle
  const exitedToIdle = loco.state === 'idle';

  runAtSpeed(2.45, 80); // below runEnter (2.65) -> stays walk
  const stayWalkBelowRun = loco.state === 'walk';
  runAtSpeed(3.30, 60); // above runEnter -> enters run
  const enteredRun = loco.state === 'run';
  runAtSpeed(2.40, 60); // inside run hysteresis band (2.25..2.65) -> stays run!
  const heldRunInBand = loco.state === 'run';

  // Oscillate speed inside the hysteresis band (2.45 +/- 0.14 m/s) -> ZERO chatter transitions!
  let flips = 0;
  let lastSt = loco.state;
  for (let i = 0; i < 120; i++) {
    const oscSpd = 2.45 + Math.sin(i * 0.35) * 0.14;
    x += oscSpd / 60;
    locoStep(loco, x, 0, 1 / 60, { grounded: true });
    if (loco.state !== lastSt) { flips++; lastSt = loco.state; }
  }
  runAtSpeed(1.90, 60); // below runExit (2.25) -> smoothly drops back to walk
  const droppedToWalk = loco.state === 'walk';

  check(stayIdleBelowEnter && enteredWalk && heldWalkInBand && exitedToIdle,
    `idle <-> walk hysteresis verified (stayIdle=${stayIdleBelowEnter}, enterWalk=${enteredWalk}, holdBand=${heldWalkInBand}, exitIdle=${exitedToIdle})`);
  check(stayWalkBelowRun && enteredRun && heldRunInBand && flips === 0 && droppedToWalk,
    `walk <-> run hysteresis verified with 0 boundary flips (stayWalk=${stayWalkBelowRun}, enterRun=${enteredRun}, holdBand=${heldRunInBand}, flips=${flips}, dropWalk=${droppedToWalk})`);
}

// ---------- 4. 120Hz/60Hz Cannon substep 0x/2x ripple resistance ----------
{
  const loco = locoCreateState(0, 0, 0);
  let x = 0;
  let chatter = 0;
  const dt120 = 1 / 120;
  const patrolSpd = 1.85;
  // Warm up for 0.5s
  for (let i = 0; i < 60; i++) {
    if (i % 2 === 0) x += patrolSpd * (2 * dt120); // simulates alternating 0-step / 1-step Cannon frames
    locoStep(loco, x, 0, dt120, { grounded: true });
  }
  const steadyState = loco.state;
  let minSpd = Infinity, maxSpd = -Infinity;
  for (let i = 0; i < 120; i++) {
    if (i % 2 === 0) x += patrolSpd * (2 * dt120);
    locoStep(loco, x, 0, dt120, { grounded: true });
    if (loco.state !== 'walk') chatter++;
    if (loco.smoothSpd < minSpd) minSpd = loco.smoothSpd;
    if (loco.smoothSpd > maxSpd) maxSpd = loco.smoothSpd;
  }
  check(steadyState === 'walk' && chatter === 0 && minSpd > 1.5 && maxSpd < 2.2,
    `alternating 0x/2x physics substep ripple filtered stably in 'walk' (chatter=${chatter}, smoothSpd=[${minSpd.toFixed(2)}, ${maxSpd.toFixed(2)}] m/s)`);
}

// ---------- 5. Live enemy troops: relaxed patrol walk vs pursuit sprint + TK preservation ----------
const troopKinds = ['enforcer', 'cop', 'rifleman', 'rebel', 'rebel_rifle'];
const testTroops = troopKinds.map((k, idx) => spawnEnemy(20 + idx * 14, -18, k));
let simT = 0;
const stepWorld = (frames, dt = 1 / 60) => {
  for (let i = 0; i < frames; i++) {
    simT += dt;
    updateEnemies(dt, simT, player.pos);
    PHYS_WORLD.step(1 / 60, dt, 3);
  }
};

// Advance patrol for 2.2s while peaceful (wantedLevel === 0)
stepWorld(132);
let allPatrolWalkOrIdle = true;
let anyPatrolWalk = false;
let anyPatrolRun = false;
for (const e of testTroops) {
  if (e.loco.state === 'run') anyPatrolRun = true;
  if (e.loco.state === 'walk') anyPatrolWalk = true;
  if (e.loco.state !== 'walk' && e.loco.state !== 'idle') allPatrolWalkOrIdle = false;
}
check(allPatrolWalkOrIdle && anyPatrolWalk && !anyPatrolRun,
  `all 5 patrolling troop types stay in relaxed walk/idle (never frantic run): states=[${testTroops.map(e => `${e.kind}:${e.loco.state}@${e.loco.smoothSpd.toFixed(2)}`).join(', ')}]`);

// Trigger pursuit on enforcer & cop -> must transition smoothly into sprint ('run') with larger leg stride
const enf = testTroops[0];
const cop = testTroops[1];
const patrolLegMax = (() => {
  let m = 0;
  for (let i = 0; i < 60; i++) {
    stepWorld(1);
    m = Math.max(m, Math.abs(enf.legL.rotation.x));
  }
  return m;
})();

// Place player 22m ahead of enforcer & escalate wanted pursuit
player.pos.set(enf.body.position.x + 22, 0, enf.body.position.z);
wantedReportCrime(WANTED.crimeHeat * 2, 'unit_attacked', enf.body.position);
let runLegMax = 0;
let maxYawStep = 0;
let prevYaw = enf.mesh.rotation.y;
for (let i = 0; i < 90; i++) {
  stepWorld(1);
  runLegMax = Math.max(runLegMax, Math.abs(enf.legL.rotation.x));
  let dy = enf.mesh.rotation.y - prevYaw;
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  maxYawStep = Math.max(maxYawStep, Math.abs(dy));
  prevYaw = enf.mesh.rotation.y;
}
check(enf.aiState === 'chase' && enf.loco.state === 'run' && enf.loco.smoothSpd > 2.7,
  `pursuing troop transitions cleanly into 'run' (ai=${enf.aiState}, loco=${enf.loco.state}, spd=${enf.loco.smoothSpd.toFixed(2)} m/s)`);
check(runLegMax > patrolLegMax * 1.15,
  `pursuit sprint uses fuller stride amplitude than relaxed patrol walk (patrol=${patrolLegMax.toFixed(3)}, run=${runLegMax.toFixed(3)} rad)`);
check(maxYawStep < 0.65,
  `troop heading turns smoothly with angular damping (maxYawStep=${maxYawStep.toFixed(3)} rad/frame)`);

// All 5 TK states still work cleanly without NaN and recover cleanly
const grabOk = enemyGrab(cop, false) && cop.tkState === 'grab' && cop.held;
stepWorld(10);
cop.body.velocity.set(12, 4, 0);
enemyRelease(cop, { heavy: false });
const throwOk = cop.tkState === 'throw' && !cop.held && cop.tumbleActive;
stepWorld(10);
const reb = testTroops[3];
const pushOk = enemyPush(reb, 11, 4, 0, 10, reb.body.position) && reb.tkState === 'push';
const hGrabOk = enemyGrab(testTroops[2], true) && testTroops[2].tkState === 'heavy_grab';
testTroops[2].body.velocity.set(14, 5, 0);
enemyRelease(testTroops[2], { heavy: true });
const hThrowOk = testTroops[2].tkState === 'heavy_throw';
stepWorld(30);
const allFinite = testTroops.every(e =>
  Number.isFinite(e.legL.rotation.x + e.legR.rotation.x + e.armL.rotation.x + e.armR.rotation.x + e.mesh.rotation.y));
check(grabOk && pushOk && throwOk && hGrabOk && hThrowOk && allFinite,
  'all 5 TK states (grab, push, throw, heavy_grab, heavy_throw) preserved with finite transforms');

// ---------- 6. Sidewalk stroller NPCs & standing townsfolk ----------
const walkStroller = buildStroller({
  x: 0, z: 0, speed: 1.25,
  path: [[0, 0], [0, 30]],
});
const standStroller = buildStroller({
  x: 4, z: 0, stand: true, face: 0.5,
});
strollers.push(walkStroller, standStroller);
player.pos.set(0, 0, 5);
let strollPhaseStart = walkStroller.loco.phase;
let maxStrollLeg = 0, maxStandLeg = 0;
for (let i = 0; i < 90; i++) {
  updateStrollers(1 / 60);
  maxStrollLeg = Math.max(maxStrollLeg, Math.abs(walkStroller.rig.legL.rotation.x));
  maxStandLeg = Math.max(maxStandLeg, Math.abs(standStroller.rig.legL.rotation.x));
}
check(walkStroller.loco.state === 'walk' && walkStroller.loco.phase !== strollPhaseStart &&
      maxStrollLeg > 0.35 && maxStrollLeg < 0.72,
  `sidewalk stroller walks smoothly from ground velocity (state=${walkStroller.loco.state}, spd=${walkStroller.loco.smoothSpd.toFixed(2)} m/s, maxLeg=${maxStrollLeg.toFixed(3)})`);
check(standStroller.loco.state === 'idle' && maxStandLeg < 0.01,
  `standing townsfolk NPC stays in idle with zero leg jitter (maxLeg=${maxStandLeg.toFixed(5)})`);

// ---------- 7. GLB phase-matched walk <-> run crossfade & relaxed speed scaling ----------
{
  const dummy = new THREE.Object3D();
  const mixer = new THREE.AnimationMixer(dummy);
  const mkClip = (name, dur) => new THREE.AnimationClip(name, dur, [
    new THREE.NumberKeyframeTrack('.position[y]', [0, dur * 0.5, dur], [0, 0.1, 0]),
  ]);
  const c = {
    root: dummy, mixer, alias: null, current: null,
    actions: {
      idle: mixer.clipAction(mkClip('idle', 2.0)),
      walk: mixer.clipAction(mkClip('walk', 1.2)),
      run:  mixer.clipAction(mkClip('run', 0.8)),
    },
  };
  charGLBSetAnim(c, 'walk');
  for (let i = 0; i < 30; i++) charGLBSetSpeed(c, 'walk', 1.75, 1 / 60);
  const walkTs = c.current.timeScale;
  c.current.time = 0.6; // exactly 50% through 1.2s walk clip
  charGLBSetAnim(c, 'run');
  const runStartTime = c.current.time; // phase-matched -> should start near 50% of 0.8s = 0.4s!
  for (let i = 0; i < 30; i++) charGLBSetSpeed(c, 'run', 3.55, 1 / 60);
  const runTs = c.current.timeScale;
  check(walkTs < 0.90 && walkTs > 0.70,
    `GLB patrol walk plays at relaxed cadence timeScale=${walkTs.toFixed(3)} at 1.75 m/s`);
  check(Math.abs(runStartTime - 0.4) < 0.02 && Math.abs(runTs - 1.0) < 0.05,
    `GLB walk -> run crossfade matches stride phase (runTime=${runStartTime.toFixed(3)}/0.800s, runTs=${runTs.toFixed(3)})`);
}

console.log(fail === 0 ? '\nALL LOCOMOTION CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

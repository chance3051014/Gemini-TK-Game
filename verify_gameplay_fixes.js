// Headless verification for all 5 gameplay & physics bug fixes:
//   1. Enemy AI facing alignment & directional backpedal/strafe animation blending
//   2. Enforcer vehicles separated from infantry gun-shooting (patrol/pursuit/ram only)
//   3. Enemy ragdoll angular damping/constraints, airborne gravity fall & ~5s corpse fade/despawn
//   4. Building block throw-apex non-sleeping, neighbor wakeup & excess debris fade/cap
//   5. Updated multi-part PBR gun meshes visibly held by all gun-wielding enemy troops
// Run: node verify_gameplay_fixes.js  (auto-discovered by check.js)
const vm = require('vm');
const stub = require('./verify_stub.js');
stub.installDom();
global.document.querySelectorAll = () => [];

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'lib/GLTFLoader.js',
  'lib/SkeletonUtils.js',
  'js/config.js',
  'js/noise.js',
  'js/master_planner.js',
  'js/world.js',
  'js/structural_assemblies.js',
  'js/master_planner_builder.js',
  'js/voronoi_fracture.js',
  'js/material_pipeline.js',
  'js/characters.js',
  'js/vehicles.js',
  'js/lighting.js',
  'js/props.js',
  'js/environment.js',
  'js/env_nature.js',
  'js/env_sites.js',
  'js/env_buildings.js',
  'js/brutalist_buildings.js',
  'js/env_forces.js',
  'js/env_kinematic.js',
  'js/drones.js',
  'js/enemies.js',
  'js/sentries.js',
  'js/player.js',
  'js/tk.js',
  'js/inventory.js',
  'js/progression.js',
  'js/fx.js',
  'js/dmgnums.js',
  'js/audio.js',
  'js/ui.js',
  'js/phprops.js',
  'js/settlement.js',
  'js/world_dressing.js',
  'js/shop.js',
  'js/skills.js',
  'js/camp.js',
  'js/intro.js',
  'js/icegiant.js',
  'js/story.js',
  'js/occupation.js',
]);

vm.runInThisContext(`
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.1, 1400);
  hemiLight = new THREE.HemisphereLight(0xcfe4ff, 0x3b4439, 0.65);
  sunLight = new THREE.DirectionalLight(0xfff1d6, 1.5);
  sunTarget = new THREE.Object3D();
  sunLight.target = sunTarget;
  scene.add(hemiLight, sunLight, sunTarget);
  renderer = {
    domElement: document.createElement('canvas'),
    shadowMap: { enabled: true, needsUpdate: false },
    capabilities: { getMaxAnisotropy: () => 4, isWebGL2: true },
    toneMappingExposure: 1,
    toneMapping: THREE.ACESFilmicToneMapping,
    outputEncoding: THREE.sRGBEncoding,
    autoClear: true,
    xr: { enabled: false },
    setSize() {}, setPixelRatio() {}, render() {}, compile() {},
    getRenderTarget() { return null; }, setRenderTarget() {},
    getClearColor(c) { return c || new THREE.Color(); }, getClearAlpha() { return 1; },
    getActiveCubeFace() { return 0; }, getActiveMipmapLevel() { return 0; },
    clear() {}, setClearColor() {},
  };
  PHYS_WORLD = new CANNON.World();
  PHYS_WORLD.allowSleep = true;
  PHYS_WORLD.gravity.set(0, -9.82, 0);
  PHYS_WORLD.broadphase = new CANNON.GridBroadphase(
    new CANNON.Vec3(-1760, -50, -1760), new CANNON.Vec3(1760, 200, 1760), 340, 3, 340);
  const _addBody = PHYS_WORLD.addBody.bind(PHYS_WORLD);
  PHYS_WORLD.addBody = function (b) {
    if (!b.shape && b.shapes && b.shapes.length) b.shape = b.shapes[0];
    if ((b.type === CANNON.Body.DYNAMIC || b.mass > 0) && b.collisionFilterMask === 1) {
      b.collisionFilterMask = -1;
    }
    return _addBody(b);
  };
  STATIC_AABBS.length = 0;
`);

initLighting();
initEnvironment();
initPlayer();
initTK();
initInventory();
initFX();
initDamageNumbers();
initUI();

MASTER_PLANNER.evaluateGlobalPlan({ force: true });
buildMasterPlanCity();

let failures = 0;
function check(cond, msg) {
  if (cond) {
    console.log('PASS', msg);
  } else {
    console.log('FAIL', msg);
    failures++;
  }
}

// =========================================================================
// 1. Enemy AI Facing & Directional Strafe / Backpedal Animation
// =========================================================================
{
  // 1a. Backpedaling while facing forward (facingYaw = 0 -> forward = (0,0,1), moving along -Z at 4.5 m/s)
  const stBack = locoCreateState(0);
  let everRanBack = false;
  let negPhaseSteps = 0;
  let zPos = 0;
  for (let i = 0; i < 35; i++) {
    const prevPh = stBack.phase;
    zPos -= 4.5 * 0.016;
    locoStep(stBack, 0, zPos, 0.016, {
      grounded: true,
      facingYaw: 0,
      walkEnter: 0.4,
      walkExit: 0.2,
      runEnter: 4.0,
      runExit: 3.1,
    });
    if (stBack.state === 'run') everRanBack = true;
    const dPh = Math.atan2(Math.sin(stBack.phase - prevPh), Math.cos(stBack.phase - prevPh));
    if (i >= 8 && dPh < -0.01) negPhaseSteps++;
  }

  // Test GLB playback direction when backpedaling (walk action must get negative timeScale)
  const mockWalkAct = {
    time: 0.4,
    timeScale: 1.0,
    getClip: () => ({ duration: 1.0 }),
  };
  const mockChar = { current: mockWalkAct, alias: null };
  for (let i = 0; i < 16; i++) {
    charGLBSetSpeed(mockChar, 'walk', 3.5, 0.016, -0.95, 0.0);
  }
  check(
    !everRanBack && negPhaseSteps >= 15 && stBack.fwdDot < -0.7 && mockWalkAct.timeScale < -0.3,
    `backpedal animation never enters forward run, reverses stride phase (fwdDot=${stBack.fwdDot.toFixed(2)}, negSteps=${negPhaseSteps}), and reverses GLB walk timeScale (${mockWalkAct.timeScale.toFixed(2)})`
  );

  // 1b. Lateral strafing while facing forward (facingYaw = 0 -> right = (1,0,0), moving along +X at 4.5 m/s)
  const stStrafe = locoCreateState(0);
  const rigStrafe = buildCopRig();
  let everRanStrafe = false;
  let maxLegZ = 0;
  let xPos = 0;
  for (let i = 0; i < 40; i++) {
    xPos += 4.5 * 0.016;
    locoStep(stStrafe, xPos, 0, 0.016, {
      grounded: true,
      facingYaw: 0,
      walkEnter: 0.4,
      walkExit: 0.2,
      runEnter: 4.0,
      runExit: 3.1,
    });
    if (stStrafe.state === 'run') everRanStrafe = true;
    locoApplyRig(stStrafe, rigStrafe, 0.016);
    const lz = Math.max(Math.abs(rigStrafe.legL.rotation.z), Math.abs(rigStrafe.legR.rotation.z));
    if (lz > maxLegZ) maxLegZ = lz;
  }
  check(
    !everRanStrafe && Math.abs(stStrafe.rightDot) > 0.7 && maxLegZ > 0.03,
    `strafe movement avoids forward run cycle (rightDot=${stStrafe.rightDot.toFixed(2)}) and engages lateral leg swing (maxLegZ=${maxLegZ.toFixed(3)}rad)`
  );

  // 1c. Live pursuing melee/non-shooting troop aligns mesh yaw with horizontal movement vector
  resetEnemies();
  const trooper = spawnEnemy(0, 0, 'enforcer');
  const tx0 = trooper.body.position.x, tz0 = trooper.body.position.z;
  player.pos.set(tx0 - 20, surfaceHeightAt(tx0 - 20, tz0) + 1.0, tz0);
  player.hp = player.maxHp;
  wantedReportCrime(2, 'test', player.pos);
  trooper.mesh.rotation.y = 0; // initially facing +Z (90 deg off movement vector)
  trooper.facingYaw = 0;
  for (let i = 0; i < 60; i++) {
    const t = (i + 1) * 0.016;
    PHYS_WORLD.step(1 / 60, 0.016, 2);
    updateEnemies(0.016, t, player.pos);
    updateSentries(0.016, t);
  }
  const dxMove = trooper.body.position.x - tx0;
  const dzMove = trooper.body.position.z - tz0;
  const wantYaw = Math.atan2(dxMove, dzMove);
  const yawDiff = Math.abs(Math.atan2(Math.sin(trooper.mesh.rotation.y - wantYaw), Math.cos(trooper.mesh.rotation.y - wantYaw)));
  check(
    Math.hypot(dxMove, dzMove) > 1.0 && yawDiff < 0.45,
    `pursuing enemy mesh yaw aligned with horizontal movement vector (moved=${Math.hypot(dxMove, dzMove).toFixed(1)}m, yaw=${trooper.mesh.rotation.y.toFixed(2)}, want=${wantYaw.toFixed(2)}, err=${yawDiff.toFixed(2)}rad)`
  );
}

// =========================================================================
// 2. Enforcer Vehicles Separated from Infantry Gun-Shooting Logic
// =========================================================================
{
  const noFireFn = (typeof _enforcerVehicleFire === 'undefined');
  const noGunCfg = !(ENFORCER_VEHICLES && ENFORCER_VEHICLES.gun);

  if (typeof initEnforcerVehicles === 'function') initEnforcerVehicles();
  resetEnemies();
  if (typeof shots !== 'undefined') shots.length = 0;

  const car = (typeof cars !== 'undefined' && cars.length) ? cars[0] : null;
  let droveCloser = false;
  if (car) {
    const cx = car.body.position.x, cz = car.body.position.z;
    const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
    player.pos.set(cx + fx * 22, surfaceHeightAt(cx + fx * 22, cz + fz * 22) + 1.0, cz + fz * 22);
    player.hp = player.maxHp;
    wantedReportCrime(2, 'test', player.pos);
    const d0 = Math.hypot(car.body.position.x - player.pos.x, car.body.position.z - player.pos.z);
    for (let i = 0; i < 120; i++) {
      const t = (i + 1) * 0.016;
      PHYS_WORLD.step(1 / 60, 0.016, 2);
      carsUpdate(0.016, t);
      updateSentries(0.016, t);
    }
    const d1 = Math.hypot(car.body.position.x - player.pos.x, car.body.position.z - player.pos.z);
    droveCloser = (d1 < d0 - 2.0) || (car.speed > 2.5);
  }
  const vehicleShots = (typeof shots !== 'undefined') ? shots.length : 0;
  check(
    noFireFn && noGunCfg && !!car && vehicleShots === 0 && droveCloser,
    `enforcer vehicles have zero gun-firing logic (noFireFn=${noFireFn}, noGunCfg=${noGunCfg}, shotsFired=${vehicleShots}) and actively pursue/ram (droveCloser=${droveCloser}, spd=${car ? car.speed.toFixed(1) : 0}m/s)`
  );
}

// =========================================================================
// 3. Enemy Death, Ragdoll Constraints/Damping & Airborne Fall + 5s Despawn
// =========================================================================
{
  resetEnemies();
  // 3a. Ragdoll angular damping & anatomical joint constraints (no wild flailing)
  const victim = spawnEnemy(0, 10, 'cop');
  const gY = surfaceHeightAt(0, 10);
  victim.body.position.set(0, gY + victim.lift, 10);
  victim.body.velocity.set(18, 22, -14);
  // Attach lightweight bone hierarchy on victim.gltf to exercise the full damped ragdoll solver
  const mockRoot = new THREE.Group();
  const boneNames = ['Hips', 'Spine', 'Neck', 'Head', 'LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg'];
  for (const bn of boneNames) {
    const b = new THREE.Bone();
    b.name = bn;
    mockRoot.add(b);
  }
  victim.mesh.add(mockRoot);
  victim.gltf = { root: mockRoot, actions: {} };
  ragdollStart(victim, 18, -14, false);
  let maxLimbExceed = 0;
  let startVelMag = 0, endVelMag = 0;
  const jointNames = Object.keys(RAGDOLL_LIMITS);
  for (let i = 0; i < 95; i++) {
    ragdollTick(victim, 0.016);
    const jMap = victim._flop && victim._flop.joints;
    let sumSq = 0;
    for (const k of jointNames) {
      const jt = jMap[k], lm = RAGDOLL_LIMITS[k];
      if (!jt || !lm) continue;
      sumSq += jt.vp * jt.vp + jt.vs * jt.vs;
      if (jt.p < lm.minP - 0.02 || jt.p > lm.maxP + 0.02) maxLimbExceed++;
      if (lm.minS != null && (jt.s < lm.minS - 0.02 || jt.s > lm.maxS + 0.02)) maxLimbExceed++;
    }
    const vMag = Math.sqrt(sumSq);
    if (i === 0) startVelMag = vMag;
    if (i === 94) endVelMag = vMag;
  }
  const hadFlop = !!victim._flop;
  victim.gltf = null;
  victim._flop = null;
  check(
    hadFlop && maxLimbExceed === 0 && startVelMag > 1.0 && endVelMag < startVelMag * 0.25,
    `ragdoll limbs respect anatomical joint limits (violations=${maxLimbExceed}) and damp angular velocity cleanly (${startVelMag.toFixed(2)} -> ${endVelMag.toFixed(2)} rad/s)`
  );

  // 3b. Airborne enemy death MUST NOT freeze after 1s in midair — must fall to ground, then fade & despawn after ~5s
  resetEnemies();
  const flyer = spawnEnemy(0, -10, 'rifleman');
  const fgY = surfaceHeightAt(0, -10);
  flyer.body.position.set(0, fgY + flyer.lift + 12.0, -10);
  flyer.body.velocity.set(1.5, 4.0, 0.5);
  killEnemy(flyer);

  let frozeMidair = false;
  let yAt1_2s = 0;
  let vyAt1_2s = 0;
  let groundedAtT = -1;
  let corpseSpawned = false;
  let tSim = 0;
  for (let i = 0; i < 280; i++) {
    tSim += 0.016;
    updateEnemies(0.016, tSim, player.pos);
    const fy = flyer.body.position.y - flyer.lift;
    const fvy = flyer.body.velocity.y;
    if (Math.abs(tSim - 1.2) < 0.017) {
      yAt1_2s = fy;
      vyAt1_2s = fvy;
      if (fy > fgY + 1.5 && Math.abs(fvy) < 0.05 && !flyer._deadGrounded) {
        frozeMidair = true;
      }
    }
    if (flyer._deadGrounded && groundedAtT < 0) groundedAtT = tSim;
    if (CORPSES.length > 0) { corpseSpawned = true; break; }
  }
  const landedNearGround = Math.abs((flyer.body.position.y - flyer.lift) - fgY) < 0.9;

  let opacityAt4_4s = 1.0;
  const corpseCountStart = CORPSES.length;
  for (let s = 0; s < 350; s++) {
    const ct = s * 0.016;
    updateCorpses(0.016);
    if (Math.abs(ct - 4.4) < 0.017 && CORPSES.length > 0 && CORPSES[0].fadeMats && CORPSES[0].fadeMats.length) {
      opacityAt4_4s = CORPSES[0].fadeMats[0].mat.opacity;
    }
  }
  const corpseCountEnd = CORPSES.length;
  check(
    !frozeMidair && groundedAtT > 1.2 && landedNearGround && corpseSpawned &&
    corpseCountStart === 1 && opacityAt4_4s < 0.85 && corpseCountEnd === 0,
    `airborne corpse fell under gravity past 1s (at 1.2s y=${yAt1_2s.toFixed(1)}m vy=${vyAt1_2s.toFixed(1)}), landed at t=${groundedAtT.toFixed(2)}s, faded (op@4.4s=${opacityAt4_4s.toFixed(2)}), and despawned cleanly (${corpseCountStart}->${corpseCountEnd})`
  );
}

// =========================================================================
// 4. Building Block Throw-Apex Non-Sleeping, Neighbor Wakeup & Debris Cap
// =========================================================================
{
  // 4a. Thrown single block & stacked pair of airborne blocks NEVER sleep at apex of parabolic arc
  const gx = 0, gz = 28;
  const groundY = surfaceHeightAt(gx, gz);
  const blkA = new CANNON.Body({
    mass: 12,
    shape: new CANNON.Box(new CANNON.Vec3(0.6, 0.6, 0.6)),
    position: new CANNON.Vec3(gx, groundY + 3.0, gz),
  });
  const blkB = new CANNON.Body({
    mass: 12,
    shape: new CANNON.Box(new CANNON.Vec3(0.6, 0.6, 0.6)),
    position: new CANNON.Vec3(gx, groundY + 4.22, gz),
  });
  blkA.allowSleep = true; blkA.sleepSpeedLimit = 0.45; blkA.sleepTimeLimit = 0.05;
  blkB.allowSleep = true; blkB.sleepSpeedLimit = 0.45; blkB.sleepTimeLimit = 0.05;
  blkA.velocity.set(0, 6.2, 0);
  blkB.velocity.set(0, 6.2, 0);
  PHYS_WORLD.addBody(blkA);
  PHYS_WORLD.addBody(blkB);

  let sleptAtApex = false;
  let reachedApex = false;
  let maxY = 0;
  for (let s = 0; s < 140; s++) {
    PHYS_WORLD.step(1 / 60, 0.016, 2);
    stepPhysicsStability(0.016);
    if (blkB.position.y > maxY) maxY = blkB.position.y;
    if (Math.abs(blkB.velocity.y) < 0.35 && blkB.position.y > groundY + 4.5) reachedApex = true;
    if (blkA.position.y > groundY + 1.5 && blkA.sleepState === CANNON.Body.SLEEPING) sleptAtApex = true;
    if (blkB.position.y > groundY + 2.7 && blkB.sleepState === CANNON.Body.SLEEPING) sleptAtApex = true;
  }
  const landedBoth = blkA.position.y < groundY + 1.6 && blkB.position.y < groundY + 2.8;
  PHYS_WORLD.removeBody(blkA);
  PHYS_WORLD.removeBody(blkB);
  check(
    reachedApex && !sleptAtApex && landedBoth,
    `thrown stacked blocks arced to apex (${maxY.toFixed(1)}m), never slept midair (sleptAtApex=${sleptAtApex}), and fell cleanly to ground`
  );

  // 4b. Removing/grabbing a supporting lower block wakes sleeping stacked block above it
  const lowBlk = new CANNON.Body({
    mass: 14,
    shape: new CANNON.Box(new CANNON.Vec3(0.8, 0.8, 0.8)),
    position: new CANNON.Vec3(4, groundY + 0.8, 28),
  });
  const topBlk = new CANNON.Body({
    mass: 14,
    shape: new CANNON.Box(new CANNON.Vec3(0.8, 0.8, 0.8)),
    position: new CANNON.Vec3(4, groundY + 2.4, 28),
  });
  lowBlk.allowSleep = true; topBlk.allowSleep = true;
  PHYS_WORLD.addBody(lowBlk);
  PHYS_WORLD.addBody(topBlk);
  lowBlk.computeAABB(); topBlk.computeAABB();
  lowBlk.sleep(); topBlk.sleep();
  const wasSleeping = (topBlk.sleepState === CANNON.Body.SLEEPING);

  wakeNearbyDynamicBodies(lowBlk.position.x, lowBlk.position.y, lowBlk.position.z, 3.0, lowBlk, { x: 0.8, y: 0.8, z: 0.8 });
  PHYS_WORLD.removeBody(lowBlk);
  const wokeImmediately = (topBlk.sleepState === CANNON.Body.AWAKE);
  for (let s = 0; s < 45; s++) {
    PHYS_WORLD.step(1 / 60, 0.016, 2);
    stepPhysicsStability(0.016);
  }
  const topFell = topBlk.position.y < groundY + 1.1;
  PHYS_WORLD.removeBody(topBlk);
  check(
    wasSleeping && wokeImmediately && topFell,
    `removing supporting block immediately woke sleeping block above (woke=${wokeImmediately}) and dropped it to ground (y=${topBlk.position.y.toFixed(2)}m)`
  );

  // 4c. Collapsing multiple buildings & shattering panels enforces smooth loose-rubble/debris caps
  resetStructuralAssemblies();
  const asms = STRUCTURAL_ASSEMBLIES.getAssemblies().filter(a => a.floors >= 3);
  for (let k = 0; k < Math.min(3, asms.length); k++) {
    const a = asms[k];
    const baseCols = a.floorBuckets[0].columns;
    for (let ci = 0; ci < Math.min(3, baseCols.length); ci++) {
      STRUCTURAL_ASSEMBLIES.shatterComponent(baseCols[ci], baseCols[ci].pos, new THREE.Vector3(1, 0.2, 0), 35);
    }
    const baseWalls = a.floorBuckets[0].walls;
    for (let wi = 0; wi < Math.min(3, baseWalls.length); wi++) {
      STRUCTURAL_ASSEMBLIES.shatterComponent(baseWalls[wi], baseWalls[wi].pos, new THREE.Vector3(0, 0.2, 1), 35);
    }
  }
  let simMs = performance.now();
  const origNow = performance.now;
  performance.now = () => simMs;
  for (let s = 0; s < 260; s++) {
    simMs += 16;
    PHYS_WORLD.step(1 / 60, 0.016, 2);
    stepPhysicsStability(0.016);
    updateStructuralAssemblies(0.016);
  }
  performance.now = origNow;
  const dynCount = STRUCTURAL_ASSEMBLIES.getDynamicComponents().length;
  const debCount = STRUCTURAL_ASSEMBLIES.getDebrisPickables().length;
  check(
    dynCount <= 204 && debCount <= 72,
    `multi-building demolition cleanly capped & faded excess loose rubble (dynamicComps=${dynCount}<=204, fracturedDebris=${debCount}<=72)`
  );
}

// =========================================================================
// 5. Enemy Troops Hold Updated Multi-Part PBR Gun Mesh
// =========================================================================
{
  const countGunMeshes = (group) => {
    let meshes = 0, stdMats = 0, frontSide = 0, nonFront = 0;
    if (!group) return { meshes, stdMats, frontSide, nonFront };
    group.traverse((o) => {
      if (o && o.isMesh) {
        meshes++;
        const m = o.material;
        if (m && m.isMeshStandardMaterial) stdMats++;
        if (m && m.side === THREE.FrontSide) frontSide++;
        else nonFront++;
      }
    });
    return { meshes, stdMats, frontSide, nonFront };
  };

  const copRig = buildCopRig();
  const rifleRig = buildRiflemanRig();
  const rebelRig = buildRebelGunRig();

  const cStats = countGunMeshes(copRig.weaponGroup);
  const rStats = countGunMeshes(rifleRig.weaponGroup);
  const gStats = countGunMeshes(rebelRig.weaponGroup);

  check(
    cStats.meshes >= 8 && cStats.stdMats === cStats.meshes && cStats.nonFront === 0 && copRig.weaponGroup.visible,
    `cop holds updated multi-part PBR pistol (${cStats.meshes} MeshStandardMaterial FrontSide meshes, visible=${copRig.weaponGroup.visible})`
  );
  check(
    rStats.meshes >= 12 && rStats.stdMats === rStats.meshes && rStats.nonFront === 0 && rifleRig.weaponGroup.visible,
    `rifleman holds updated multi-part PBR tactical rifle (${rStats.meshes} MeshStandardMaterial FrontSide meshes, visible=${rifleRig.weaponGroup.visible})`
  );
  check(
    gStats.meshes >= 12 && gStats.stdMats === gStats.meshes && gStats.nonFront === 0 && rebelRig.weaponGroup.visible,
    `rebel_rifle holds updated multi-part PBR scavenged rifle (${gStats.meshes} MeshStandardMaterial FrontSide meshes, visible=${rebelRig.weaponGroup.visible})`
  );
}

if (failures > 0) {
  console.log(`${failures} FAILURE(S)`);
  process.exit(1);
}
console.log('ALL 5 GAMEPLAY & PHYSICS BUG-FIX CHECKS PASSED');

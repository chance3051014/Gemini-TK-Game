// Headless verification: modular World Dressing & Micro-Prop pass —
// contextual placement (walls, curbs/cracks, street furniture, road edges),
// THREE.InstancedMesh batching, zero Cannon.js bodies on load, zero floating,
// and on-demand telekinesis activation (scale-0 hide + single-collider spawn).
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js',
  'js/material_pipeline.js', 'js/lighting.js', 'js/props.js',
  'js/environment.js', 'js/env_nature.js', 'js/env_sites.js',
  'js/env_buildings.js', 'js/env_forces.js', 'js/env_kinematic.js',
  'js/progression.js', 'js/skills.js', 'js/tk.js',
  'js/phprops.js', 'js/settlement.js', 'js/world_dressing.js',
]);
console.log('scripts loaded');

// Minimal world setup matching real init order
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
PHYS_WORLD.allowSleep = true;
PHYS_WORLD.defaultContactMaterial.friction = 0.72;
PHYS_WORLD.defaultContactMaterial.restitution = 0.06;

renderer = { domElement: {} };
camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 400);
player = { pos: new THREE.Vector3(200, 10, 500), vel: new THREE.Vector3(), dead: false, grounded: true, trac: new THREE.Vector3() };
fxImpact = () => {};
fxGrabBurst = () => {};
fxReleasePuff = () => {};
fxSparks = () => {};
fxTkMotes = () => {};
audioImpact = () => {};
audioGrab = () => {};
audioThrow = () => {};
audioShove = () => {};
audioDenied = () => {};
audioUi = () => {};
uiSetTarget = () => {};
uiSetEnergy = () => {};
uiToast = () => {};
shakeCamera = () => {};
skillUnlocked = () => true;
propHitMeshes = () => [];
droneHitMeshes = () => [];
enemyHitMeshes = () => [];
axeHitMeshes = () => [];
hutHitMeshes = () => [];
sentryHitMeshes = () => [];
carHitMeshes = () => [];
siteHitMeshes = () => [];
buildingHitMeshes = () => [];

initNaturePools();
initShockwaves();
initTractors();
initTK();
initSettlement();

// Deterministic city district fixture (BUILDINGS / SETTLEMENT.paths are empty under WORLD_CLEAN_SLATE)
{
  const roadNS = { road: true, x0: 200, z0: 360, x1: 200, z1: 720, w: 8 };
  const roadEW = { road: true, x0: 100, z0: 500, x1: 380, z1: 500, w: 8 };
  SETTLEMENT.paths.push(roadNS, roadEW);
  roadIntersections.push({ cx: 200, cz: 500, hx: 5.2, hz: 5.2 });
  const hw = 5.2, walkIn = hw + CURB_W, walkOut = walkIn + WALK_W;
  sidewalkRects.push(
    { x0: 200 - walkOut - 0.15, x1: 200 - walkIn + 0.15, z0: 360, z1: 720 },
    { x0: 200 + walkIn - 0.15,  x1: 200 + walkOut + 0.15, z0: 360, z1: 720 },
    { x0: 100, x1: 380, z0: 500 - walkOut - 0.15, z1: 500 - walkIn + 0.15 },
    { x0: 100, x1: 380, z0: 500 + walkIn - 0.15,  z1: 500 + walkOut + 0.15 }
  );
  for (const z of [400, 440, 470, 535, 575, 615, 655]) {
    BUILDINGS.push({ style: 'city', x: 176, z, w: 16, d: 22, h: 16 });
    BUILDINGS.push({ style: 'city', x: 224, z, w: 16, d: 22, h: 16 });
  }
  for (const x of [130, 155, 245, 275, 310, 345]) {
    BUILDINGS.push({ style: 'city', x, z: 476, w: 20, d: 16, h: 14 });
    BUILDINGS.push({ style: 'city', x, z: 524, w: 20, d: 16, h: 14 });
  }
  for (const z of [415, 455, 555, 595, 635]) {
    streetFurnitureAnchors.push({ kind: 'bench', x: 193.2, z, gy: heightAt(193.2, z) + WALK_TOP_Y, ry: Math.PI / 2 });
    streetFurnitureAnchors.push({ kind: 'trashcan', x: 193.2, z: z + 2.2, gy: heightAt(193.2, z + 2.2) + WALK_TOP_Y, ry: 0 });
    streetFurnitureAnchors.push({ kind: 'bench', x: 206.8, z, gy: heightAt(206.8, z) + WALK_TOP_Y, ry: -Math.PI / 2 });
    streetFurnitureAnchors.push({ kind: 'trashcan', x: 206.8, z: z - 2.2, gy: heightAt(206.8, z - 2.2) + WALK_TOP_Y, ry: 0 });
    tkLamps.push(
      { home: { x: 194.2, z: z - 6 }, hitMeshes: [] },
      { home: { x: 205.8, z: z + 6 }, hitMeshes: [] }
    );
  }
  for (const x of [140, 260, 320]) {
    streetFurnitureAnchors.push({ kind: 'newsbox', x, z: 493.2, gy: heightAt(x, 493.2) + WALK_TOP_Y, ry: 0 });
    streetFurnitureAnchors.push({ kind: 'hydrant', x: x + 4, z: 506.8, gy: heightAt(x + 4, 506.8) + WALK_TOP_Y, ry: 0 });
    streetFurnitureAnchors.push({ kind: 'dumpster', x, z: 462, gy: heightAt(x, 462), ry: 0 });
  }
}

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

// 1. Run world dressing pass and verify ZERO Cannon.js bodies added on world load
const bodiesBefore = PHYS_WORLD.bodies.length;
initWorldDressing({ force: true });
const bodiesAfter = PHYS_WORLD.bodies.length;
check(bodiesAfter === bodiesBefore,
  `zero Cannon.js physics bodies created on load (before=${bodiesBefore}, after=${bodiesAfter})`);
check(activeMicroProps.length === 0,
  `zero active dynamic micro-props on load (${activeMicroProps.length})`);

// 2. Verify InstancedMesh batching & all 9 contextual micro-prop types populated
const expectedTypes = [
  'utility_box', 'wall_vent',
  'weed_tuft', 'grime_patch',
  'newspaper', 'soda_can', 'small_debris',
  'storm_drain', 'manhole_cover',
];
const poolKeys = Object.keys(microPropPools);
check(poolKeys.length === expectedTypes.length,
  `exactly ${expectedTypes.length} InstancedMesh draw-call pools (got ${poolKeys.length})`);

let totalInstances = 0;
for (const type of expectedTypes) {
  const p = microPropPools[type];
  const isInst = !!(p && p.mesh && p.mesh.isInstancedMesh);
  const count = p ? p.items.length : 0;
  totalInstances += count;
  check(isInst && count > 0,
    `pool "${type}" is THREE.InstancedMesh with ${count} batched instances (tk=${!!p.spec.tk})`);
}
check(totalInstances >= 400, `rich city micro-detail density (${totalInstances} total instances in ${poolKeys.length} draw calls)`);

// 3. Verify ZERO floating across ground/road/sidewalk & wall-mounted micro-props
{
  let groundChecked = 0, groundFloaters = 0, maxGroundErr = 0;
  const groundTypes = ['weed_tuft', 'grime_patch', 'newspaper', 'soda_can', 'small_debris', 'storm_drain', 'manhole_cover'];
  for (const type of groundTypes) {
    const p = microPropPools[type];
    const spec = p.spec;
    for (const rec of p.items) {
      groundChecked++;
      const hGround = _mpGroundY(rec.x, rec.z);
      const hRoadMax = heightAt(rec.x, rec.z) + (typeof ROAD_CROWN_Y !== 'undefined' ? ROAD_CROWN_Y : 0.042);
      const hRoadMin = heightAt(rec.x, rec.z) + (typeof ROAD_EDGE_Y !== 'undefined' ? ROAD_EDGE_Y : 0.024);
      const bottomY = rec.y - rec.halfExtents[1];
      // Expected bottom rests on either sidewalk/terrain (_mpGroundY) or road crown/edge surface
      const errGround = Math.abs(bottomY - hGround);
      const errRoad = bottomY >= hRoadMin - 0.04 && bottomY <= hRoadMax + 0.04 ? 0 : Math.min(Math.abs(bottomY - hRoadMin), Math.abs(bottomY - hRoadMax));
      // For weed_tuft origin is already at bottom (y === gy), so check rec.y vs hGround directly
      const err = type === 'weed_tuft'
        ? Math.abs(rec.y - hGround)
        : Math.min(errGround, errRoad);
      if (err > maxGroundErr) maxGroundErr = err;
      if (err > 0.08) groundFloaters++;
    }
  }
  check(groundFloaters === 0,
    `zero floating ground/curb/road micro-props (${groundChecked} checked, max surface error=${maxGroundErr.toFixed(4)}m)`);

  // Wall-mounted props must sit flush against an exterior city building face
  let wallChecked = 0, wallFloaters = 0, maxWallErr = 0;
  for (const type of ['utility_box', 'wall_vent']) {
    const p = microPropPools[type];
    const expectedOut = p.spec.dims[2] * 0.5 - 0.008;
    for (const rec of p.items) {
      wallChecked++;
      let bestDist = Infinity;
      for (const b of BUILDINGS) {
        if (b.style !== 'city') continue;
        const hx = b.w * 0.5, hz = b.d * 0.5;
        // Distance to nearest of the 4 exterior wall planes when within face span
        if (Math.abs(rec.z - b.z) <= hz + 0.2) {
          bestDist = Math.min(bestDist, Math.abs(Math.abs(rec.x - b.x) - hx - expectedOut));
        }
        if (Math.abs(rec.x - b.x) <= hx + 0.2) {
          bestDist = Math.min(bestDist, Math.abs(Math.abs(rec.z - b.z) - hz - expectedOut));
        }
      }
      if (bestDist > maxWallErr) maxWallErr = bestDist;
      if (bestDist > 0.06) wallFloaters++;
    }
  }
  check(wallChecked > 0 && wallFloaters === 0,
    `zero floating wall-mounted micro-props (${wallChecked} checked, max wall-flush error=${maxWallErr.toFixed(4)}m)`);
}

// 4. Verify TK raycast + LOS + on-demand activation (scale-0 hide + single-collider Cannon.js body)
{
  const testTypes = ['soda_can', 'newspaper', 'manhole_cover', 'utility_box', 'wall_vent'];
  const matTmp = new THREE.Matrix4();
  const posTmp = new THREE.Vector3(), quatTmp = new THREE.Quaternion(), scaleTmp = new THREE.Vector3();

  for (const type of testTypes) {
    const rec = microPropPools[type].items[0];
    check(!!rec, `sample "${type}" exists for TK test`);

    // Position camera 3.5 m away along the surface normal/up so line-of-sight is clear
    const camOffX = rec.nx ? rec.nx * 3.5 : 0;
    const camOffY = rec.ny > 0.5 ? 1.8 : 0.4;
    const camOffZ = rec.nz ? rec.nz * 3.5 : 3.5;
    camera.position.set(rec.x + camOffX, rec.y + camOffY, rec.z + camOffZ);
    camera.lookAt(rec.x, rec.y, rec.z);
    camera.updateMatrixWorld(true);

    const cand = pickTargetCandidate(false);
    check(!!cand && cand.kind === 'microprop' && cand.rec === rec,
      `pickTargetCandidate raycasts instanced "${type}" cleanly (kind=${cand && cand.kind})`);

    const bodiesPre = PHYS_WORLD.bodies.length;
    tk.energy = 100;
    seizeTarget(cand);
    check(!!tk.held && tk.held.kind === 'microdyn' && tk.held.rec.source === rec,
      `seizeTarget activates "${type}" on demand into dynamic micro-prop`);
    check(PHYS_WORLD.bodies.length === bodiesPre + 1,
      `exactly 1 Cannon.js body spawned on seize (delta=${PHYS_WORLD.bodies.length - bodiesPre})`);

    const dyn = tk.held.rec;
    check(dyn.body.shapes.length === 1,
      `"${type}" uses lightweight single collider (shapes=${dyn.body.shapes.length})`);
    check(Math.hypot(dyn.body.position.x - rec.x, dyn.body.position.y - rec.y, dyn.body.position.z - rec.z) < 1e-4,
      `"${type}" dynamic body spawned at exact world position`);
    const qDot = Math.abs(dyn.body.quaternion.x * rec.qx + dyn.body.quaternion.y * rec.qy + dyn.body.quaternion.z * rec.qz + dyn.body.quaternion.w * rec.qw);
    check(qDot > 0.9999, `"${type}" dynamic body spawned at exact world orientation`);

    // Verify original instanced slot is hidden (scaled to 0)
    rec.pool.mesh.getMatrixAt(rec.slot, matTmp);
    matTmp.decompose(posTmp, quatTmp, scaleTmp);
    check(scaleTmp.lengthSq() === 0,
      `"${type}" instance slot ${rec.slot} scaled to (0,0,0) on activation`);

    // Throw the micro-prop and simulate ballistic flight + ground settle
    releaseHeldThrow();
    check(tk.held === null && dyn.body.type === CANNON.Body.DYNAMIC,
      `"${type}" released & hurled as DYNAMIC rigid body`);
    const startP = dyn.body.position.clone();
    for (let s = 0; s < 180; s++) {
      PHYS_WORLD.step(1 / 60);
      updateWorldDressing(1 / 60);
    }
    const movedDist = Math.hypot(dyn.body.position.x - startP.x, dyn.body.position.z - startP.z);
    check(movedDist > 1.0, `"${type}" flew across the street (horizontal travel=${movedDist.toFixed(2)}m)`);
    check(Math.hypot(dyn.mesh.position.x - dyn.body.position.x, dyn.mesh.position.y - dyn.body.position.y, dyn.mesh.position.z - dyn.body.position.z) < 1e-4,
      `"${type}" dynamic mesh tracks physics body accurately`);
  }

  // Verify re-targeting an already-activated dynamic micro-prop mesh works
  const thrown = activeMicroProps[0];
  camera.position.set(thrown.mesh.position.x, thrown.mesh.position.y + 0.5, thrown.mesh.position.z + 1.2);
  camera.lookAt(thrown.mesh.position);
  camera.updateMatrixWorld(true);
  thrown.mesh.updateMatrixWorld(true);
  const rePick = pickTargetCandidate(false);
  check(!!rePick && rePick.kind === 'microdyn' && rePick.rec === thrown,
    `re-targeting already-thrown micro-prop resolves as "microdyn"`);
}

// 5. Verify shockwave on-demand wake + pin on-demand activation + resetWorldDressing()
{
  const unact = microPropPools.small_debris.items.find(r => !r.activated);
  const preActive = activeMicroProps.length;
  environmentShockwave(new THREE.Vector3(unact.x + 0.5, unact.y, unact.z + 0.5), 6, null, 0);
  updateShockwaves(0.15);
  check(activeMicroProps.length > preActive && unact.activated,
    `radial shockwave wakes nearby instanced micro-props on demand (active ${preActive} -> ${activeMicroProps.length})`);

  const pinRec = microPropPools.storm_drain.items.find(r => !r.activated);
  const pinCand = { kind: 'microprop', rec: pinRec, body: _mpProxyBody, point: new THREE.Vector3(pinRec.x, pinRec.y, pinRec.z) };
  const pinned = pinTarget(pinCand);
  check(pinned && pinRec.activated && pinCand.kind === 'microdyn',
    `MMB pinTarget activates instanced storm_drain on demand`);
  releaseAllHolds();

  // Reset restores every hidden instance back to non-zero scale and removes all dynamic bodies
  resetWorldDressing();
  check(activeMicroProps.length === 0, 'resetWorldDressing clears all active dynamic micro-props');
  check(PHYS_WORLD.bodies.length === bodiesBefore,
    `resetWorldDressing removes every spawned Cannon.js body (back to ${PHYS_WORLD.bodies.length})`);
  const matTmp = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  const sampleRec = microPropPools.utility_box.items[0];
  sampleRec.pool.mesh.getMatrixAt(sampleRec.slot, matTmp);
  matTmp.decompose(p, q, sc);
  check(!sampleRec.activated && sc.lengthSq() > 0.5,
    'resetWorldDressing restores hidden instance matrices back to non-zero scale');
}

console.log(fail === 0 ? '\nALL WORLD DRESSING CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

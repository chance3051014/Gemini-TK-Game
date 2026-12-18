// Headless verification: decoupled tree spawner — single compound collider
// (trunk cylinder + canopy sphere) + alpha-tested layered foliage billboards
// unified across both 'cluster' and 'bulbous' tree types.
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js',
  'js/material_pipeline.js', 'js/lighting.js', 'js/props.js',
  'js/environment.js', 'js/env_nature.js', 'js/env_sites.js',
  'js/env_buildings.js', 'js/env_forces.js', 'js/env_kinematic.js',
  'js/tk.js', 'js/phprops.js', 'js/settlement.js',
]);
console.log('scripts loaded');

// Minimal flat ground world for deterministic physics checks
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
PHYS_WORLD.allowSleep = true;
PHYS_WORLD.defaultContactMaterial.friction = 0.72;
PHYS_WORLD.defaultContactMaterial.restitution = 0.06;
heightAt = () => 0;
surfaceHeightAt = () => 0;
STATIC_AABBS.length = 0;
camera = {
  getWorldPosition(v) { v.set(0, 2, 0); },
  getWorldDirection(v) { v.set(0, 0, -1); },
};
fxImpact = () => {};
audioImpact = () => {};
initNaturePools({ force: true });

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// 1. Spawn both tree types at identical scale and compare compound physics
const S = 1.15;
const tCluster = spawnTree('test', 10, 0, S, 0.3, 0.45, { treeType: 'cluster' });
const tBulbous = spawnTree('test', 25, 0, S, 0.3, 0.45, { treeType: 'bulbous' });
const tConifer = spawnTree('test', 40, 0, S, 0.3, 0.10, { treeType: 'cluster' });
const tWeep    = spawnTree('test', 55, 0, S, 0.3, 0.50, { treeType: 'cluster', detail: true });

check(!!tCluster && tCluster.treeType === 'cluster' && tCluster.archetype === 'broad',
  `cluster broad tree spawned (type=${tCluster && tCluster.treeType}, arch=${tCluster && tCluster.archetype})`);
check(!!tBulbous && tBulbous.treeType === 'bulbous' && tBulbous.archetype === 'bulbous',
  `bulbous tree spawned (type=${tBulbous && tBulbous.treeType}, arch=${tBulbous && tBulbous.archetype})`);
check(!!tConifer && tConifer.treeType === 'cluster' && tConifer.archetype === 'conifer',
  `cluster conifer tree spawned (arch=${tConifer && tConifer.archetype})`);
check(!!tWeep && tWeep.treeType === 'cluster' && tWeep.archetype === 'weep',
  `cluster weeping tree spawned (arch=${tWeep && tWeep.archetype})`);

// 2. Single compound collider verification (trunk cylinder + canopy sphere)
for (const [label, rec] of [['cluster', tCluster], ['bulbous', tBulbous], ['conifer', tConifer], ['weep', tWeep]]) {
  const b = rec.body;
  check(b.shapes.length === 2, `${label}: single compound body has 2 shapes (got ${b.shapes.length})`);
  check(b.shapes[0] instanceof CANNON.ConvexPolyhedron && b.shapes[0].vertices.length > 0,
    `${label}: Shape 0 is trunk Cylinder (ConvexPolyhedron)`);
  check(b.shapes[1] instanceof CANNON.Sphere, `${label}: Shape 1 is canopy Sphere`);
  check(Math.abs(b.shapeOffsets[0].y) < 1e-5, `${label}: Shape 0 centered at local y=0`);
  check(Math.abs(b.shapeOffsets[1].y - TREE_PHYSICS_SPEC.canopyOffY * S) < 1e-4,
    `${label}: Shape 1 canopy offset y=${b.shapeOffsets[1].y.toFixed(3)}`);
  check(Math.abs(b.shapes[1].radius - TREE_PHYSICS_SPEC.canopyR * S) < 1e-4,
    `${label}: Shape 1 canopy radius=${b.shapes[1].radius.toFixed(3)}`);
}

// 3. Identical telekinesis physics enforced across cluster and bulbous
{
  const bc = tCluster.body, bb = tBulbous.body;
  check(Math.abs(bc.mass - bb.mass) < 1e-6, `identical mass (${bc.mass.toFixed(2)} === ${bb.mass.toFixed(2)})`);
  check(Math.abs(bc.linearDamping - bb.linearDamping) < 1e-6 && Math.abs(bc.angularDamping - bb.angularDamping) < 1e-6,
    `identical damping (lin=${bc.linearDamping}, ang=${bc.angularDamping})`);
  check(bc.sleepSpeedLimit === bb.sleepSpeedLimit && bc.sleepTimeLimit === bb.sleepTimeLimit,
    `identical sleep rules (${bc.sleepSpeedLimit}, ${bc.sleepTimeLimit})`);
  check(tCluster.hitR === tBulbous.hitR && tCluster.hitHH === tBulbous.hitHH
    && tCluster.canopyR === tBulbous.canopyR && tCluster.canopyOffY === tBulbous.canopyOffY
    && tCluster.breakImpact === tBulbous.breakImpact,
    'identical TK hit/canopy/breakImpact parameters across cluster & bulbous');
}

// 4. Visual decoupling & alpha-tested layered foliage billboards
{
  check(naturePartHitMeshes().length === 0, 'naturePartHitMeshes() is empty (no multi-body leaf detachment)');
  check(detachNaturePart() === null, 'detachNaturePart() returns null');
  const mC = naturePools.treeLeafCluster.mesh;
  const mB = naturePools.treeLeafBulbous.mesh;
  check(mC !== mB, 'cluster and bulbous use distinct instanced billboard pools');
  check(mC.userData.visualOnly === true && mB.userData.visualOnly === true, 'both billboard pools flagged visualOnly');
  check(mC.userData.isFoliageBillboard === true && mB.userData.isFoliageBillboard === true, 'both pools flagged isFoliageBillboard');
  check(mC.material.alphaTest === 0.45 && mB.material.alphaTest === 0.45, 'both billboard materials use alphaTest=0.45');
  check(mC.material.side === THREE.DoubleSide && mB.material.side === THREE.DoubleSide, 'both billboard materials DoubleSide');
  check(mC.material.map !== mB.material.map && mC.material.normalMap !== mB.material.normalMap,
    'cluster and bulbous have distinct procedural leaf textures & normal maps');
  check(!!mC.customDepthMaterial && mC.customDepthMaterial.alphaTest === 0.45
    && !!mB.customDepthMaterial && mB.customDepthMaterial.alphaTest === 0.45,
    'both billboard pools have alpha-tested customDepthMaterial shadow casters');
  check(!!mC.geometry.attributes.aCardMeta && !!mB.geometry.attributes.aCardMeta,
    'both billboard geometries carry per-instance aCardMeta (roll + crown AO)');
  check(tCluster.slots.leafPool === 'treeLeafCluster' && tCluster.slots.leaf.length === 10,
    `cluster broad uses treeLeafCluster (${tCluster.slots.leaf.length} layered billboards)`);
  check(tBulbous.slots.leafPool === 'treeLeafBulbous' && tBulbous.slots.leaf.length === 12,
    `bulbous uses treeLeafBulbous (${tBulbous.slots.leaf.length} layered billboards)`);
  check(tWeep.slots.leafPool === 'treeLeafCluster' && tWeep.slots.leaf.length === 14 && tWeep.slots.twig.length === 12,
    `weep uses ${tWeep.slots.leaf.length} billboards + ${tWeep.slots.twig.length} twigs`);
}

// 5. Identical TK raycast + grab + shove + tip-over + ground settle across cluster & bulbous
{
  // Raycast canopy sphere on both cluster and bulbous
  const hc = natureRaycast(V(0, tCluster.body.position.y + tCluster.canopyOffY, 0), V(1, 0, 0), 40);
  const hb = natureRaycast(V(25, tBulbous.body.position.y + tBulbous.canopyOffY, -10), V(0, 0, 1), 40);
  check(hc && hc.rec === tCluster, 'cluster canopy sphere raycasts to single compound body');
  check(hb && hb.rec === tBulbous, 'bulbous canopy sphere raycasts to single compound body');

  // Grab & shove both identically
  natureGrab(tCluster);
  natureGrab(tBulbous);
  check(tCluster.state === 'held' && tBulbous.state === 'held', 'both enter held state on TK grab');
  natureRelease(tCluster, V(0, 0, 0));
  natureRelease(tBulbous, V(0, 0, 0));
  natureShove(tCluster, V(0, 0, 0), 0); // wake/dynamic
  natureShove(tBulbous, V(0, 0, 0), 0);
  // Tip both identically from an angled lean so they fall flat onto their compound trunk+canopy rest
  for (const rec of [tCluster, tBulbous]) {
    rec.body.type = CANNON.Body.DYNAMIC;
    rec.state = 'dynamic';
    rec.body.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), 0.75);
    rec.body.position.y = 2.6;
    rec.body.velocity.set(0, -1.5, 1.8);
    rec.body.angularVelocity.set(1.2, 0.2, 0.1);
    rec.body.wakeUp();
  }

  let maxDeltaY = 0;
  for (let i = 0; i < 420; i++) {
    PHYS_WORLD.step(1 / 60);
    updateNaturePhysics(1 / 60);
    maxDeltaY = Math.max(maxDeltaY, Math.abs(tCluster.body.position.y - tBulbous.body.position.y));
  }
  check(maxDeltaY < 0.02, `cluster & bulbous simulate identically (max Δy=${maxDeltaY.toFixed(4)}m)`);
  check(tCluster.state === 'fallen' && tBulbous.state === 'fallen',
    `both tipped trees parked cleanly in fallen state (${tCluster.state}, ${tBulbous.state})`);
  // Verify canopy sphere bottom did not sink below ground (y = 0)
  for (const [label, rec] of [['cluster', tCluster], ['bulbous', tBulbous]]) {
    const q = rec.body.quaternion;
    const off = new THREE.Vector3(0, rec.canopyOffY, 0).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
    const canopyMinY = rec.body.position.y + off.y - rec.canopyR;
    check(canopyMinY >= -0.08, `${label} fallen canopy rests on ground without sinking (minY=${canopyMinY.toFixed(3)}m)`);
  }
}

// 6. Street bulbous trees unified with spawner + restored on resetNature()
{
  const before = natureRecords.length;
  const st = buildStreetTree(90, 90, 1.05);
  check(!!st && st.treeType === 'bulbous' && st.body.shapes.length === 2,
    'buildStreetTree spawns unified bulbous compound tree via spawnTree');
  check(natureRecords.length === before + 1, 'street tree registered in natureRecords (TK-able)');
  // Simulate resetNature()
  chunkData.clear();
  const prevInitForest = typeof initForest === 'function' ? initForest : null;
  initForest = () => {};
  resetNature({ force: true });
  if (prevInitForest) initForest = prevInitForest;
  const restored = natureRecords.find(r => r.chunkKey === 'street' && Math.abs(r.body.position.x - 90) < 0.1);
  check(!!restored && restored.treeType === 'bulbous' && restored.body.shapes.length === 2,
    'resetNature() restores unified street bulbous trees cleanly via initStreetTrees()');
}

console.log(fail === 0 ? '\nALL TREE CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

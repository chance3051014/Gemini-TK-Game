// Headless check: refined nature hitboxes + leaf-cluster foliage.
// Tree trunks raycast as thin capsules (crown no longer blocks props),
// rocks/bushes use tightened spheres, detached leaf parts spawn leaf-sized
// props, and crown foliage is leaf-cluster geometry, not blobs.
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/props.js',
  'js/environment.js', 'js/env_nature.js', 'js/env_sites.js',
  'js/env_buildings.js', 'js/env_forces.js', 'js/env_kinematic.js',
  'js/tk.js',
]);
console.log('scripts loaded');

// ---------- init minimal world state ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;
initNaturePools();

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------- 1. alpha-tested leaf-cluster billboard geometry ----------
{
  const g = leafClusterGeometry();
  const pos = g.attributes.position;
  check(pos && pos.count === 4, `leafBillboardGeometry is a 4-vert billboard quad (${pos ? pos.count : 0} verts)`);
  check(!!g.attributes.normal && !!g.attributes.uv, 'leafBillboardGeometry has normal+uv');
  g.computeBoundingBox();
  const sz = g.boundingBox.getSize(new THREE.Vector3());
  check(Math.abs(sz.x - 2) < 0.05 && Math.abs(sz.y - 2) < 0.05 && sz.z < 0.01, `billboard quad is 2×2 card (${sz.x.toFixed(2)}×${sz.y.toFixed(2)}×${sz.z.toFixed(2)})`);
  const mC = naturePools.treeLeafCluster.mesh.material;
  const mB = naturePools.treeLeafBulbous.mesh.material;
  check(mC.alphaTest > 0.3 && mB.alphaTest > 0.3, `both leaf pools use alphaTest (${mC.alphaTest}, ${mB.alphaTest})`);
  check(!!mC.map && !!mC.normalMap && !!mB.map && !!mB.normalMap, 'both leaf pools have procedural albedo + normal maps');
}

// ---------- 2. standing tree: trunk capsule hitbox ----------
const TREE = makeNatureRecord('tree', 'test', 10, 10, 1.2, 0, 0.5);
check(!!TREE && TREE.hitR === 0.6 && TREE.hitHH === 1.92, `tree hit volume hitR=${TREE.hitR} hitHH=${TREE.hitHH}`);
const tp = TREE.body.position;
const RC = 60; // raycast range

// 2a. dead-on trunk shot → hit near the trunk surface
{
  const h = natureRaycast(V(0, tp.y, 10), V(1, 0, 0), RC);
  check(h && h.kind === 'nature' && h.rec === TREE, 'ray at trunk center hits tree');
  if (h) check(h.dist > 8.8 && h.dist < 9.6, `trunk hit dist ${h.dist.toFixed(2)} ≈ surface (9.4)`);
}
// 2b. shot at trunk height but 1.0 m off-axis → NO hit (old sphere r=2.8 caught this)
{
  const h = natureRaycast(V(0, tp.y, 11), V(1, 0, 0), RC);
  check(!h || h.rec !== TREE, `ray 1.0m off trunk axis does not hit (got ${h ? h.dist.toFixed(1) : 'none'})`);
}
// 2c. shot over the treetop → NO hit
{
  const h = natureRaycast(V(0, tp.y + 5, 10), V(1, 0, 0), RC);
  check(!h || h.rec !== TREE, 'ray over treetop does not hit');
}
// 2d. steep downward shot onto trunk top → still hits (cap sphere)
{
  const h = natureRaycast(V(10.3, tp.y + 6, 10), V(0, -1, 0), RC);
  check(h && h.rec === TREE, `steep ray onto trunk top hits (dist ${h ? h.dist.toFixed(2) : 'none'})`);
}
// 2e. shot at crown height beside trunk → NO nature hit (was blocked by blob sphere)
{
  const h = natureRaycast(V(0, tp.y + 3.4, 12.5), V(1, 0, 0), RC);
  check(!h || h.rec !== TREE, 'ray at crown height 2.5m off-axis does not hit tree');
}

// ---------- 3. moved tree falls back to generous sphere ----------
{
  TREE.state = 'fallen';
  const h = natureRaycast(V(0, tp.y + 1, 13.5), V(1, 0, 0), RC); // ~3.5 off axis — inside old 2.8? borderline; use closer
  const h2 = natureRaycast(V(0, tp.y + 1, 12.0), V(1, 0, 0), RC);
  check(h2 && h2.rec === TREE, 'fallen tree still targetable via fallback sphere');
  TREE.state = 'standing';
}

// ---------- 4. rock + bush tightened spheres ----------
{
  const rock = makeNatureRecord('rock', 'test', 30, 10, 1.0, 0, 0);
  const rp = rock.body.position;
  check(rock.hitR === 0.95, `rock hitR=${rock.hitR} (was 1.05)`);
  const hIn = natureRaycast(V(20, rp.y, 10), V(1, 0, 0), RC);
  check(hIn && hIn.rec === rock, 'rock dead-center ray hits');
  const hEdge = natureRaycast(V(20, rp.y, 10 + rock.hitR + 0.4), V(1, 0, 0), RC);
  check(!hEdge || hEdge.rec !== rock, 'rock ray just outside hitR misses');
  const bush = makeNatureRecord('bush', 'test', 40, 10, 1.0, 0, 0);
  const bp = bush.body.position;
  check(bush.hitR === 0.85, `bush hitR=${bush.hitR} (was 0.95)`);
  const hb = natureRaycast(V(34, bp.y, 10), V(1, 0, 0), RC); // start past the rock at x=30
  check(hb && hb.rec === bush, 'bush dead-center ray hits');
}

// ---------- 5. decoupled foliage billboards + compound canopy raycast ----------
{
  const leafSlot = TREE.slots.leaf[0];
  check(naturePartHitMeshes().length === 0, 'foliage billboards excluded from TK part raycasts (decoupled)');
  const ref = treePartFromHit(naturePools[TREE.slots.leafPool].mesh, leafSlot);
  check(ref === null, 'leaf billboard mesh does not detach as separate multi-body part');
  const hCanopy = natureRaycast(V(0, tp.y + TREE.canopyOffY, 10), V(1, 0, 0), RC);
  check(hCanopy && hCanopy.rec === TREE, 'ray at canopy center hits unified compound tree body');
  check(TREE.body.shapes.length === 2, `tree has single 2-shape compound body (got ${TREE.body.shapes.length})`);
}

// ---------- 6. target box hugs the trunk ----------
{
  const dims = targetDims({ kind: 'nature', rec: TREE });
  check(Math.abs(dims[0] - 1.2) < 0.01 && Math.abs(dims[1] - 3.84) < 0.05, `standing tree selbox ${dims.map(d => d.toFixed(2))} ≈ trunk`);
  TREE.state = 'fallen';
  const dims2 = targetDims({ kind: 'nature', rec: TREE });
  check(dims2[0] > 3, `fallen tree keeps generous box ${dims2.map(d => d.toFixed(1))}`);
  TREE.state = 'standing';
}


// ---------- 7. guided hurl steering ----------
{
  // camera stub: eye at origin-ish, looking down -z; fallback aim = (0,2,-45)
  camera = {
    getWorldPosition(v) { v.set(0, 2, 0); },
    getWorldDirection(v) { v.set(0, 0, -1); },
  };
  const b = new CANNON.Body({ mass: 1 });
  b.type = CANNON.Body.DYNAMIC;
  b.position.set(0, 2, -10);
  b.velocity.set(10, 0, -15); // sideways drift — steering should kill the x
  const sp0 = Math.sqrt(10 * 10 + 15 * 15);
  tk.target = null;
  tk.rmb = true;
  tk.guided.push({ body: b, t: nowSec(), mass: 1 });
  updateGuided(0.5); // large dt → steer factor saturates at 1
  const sp1 = Math.sqrt(b.velocity.x ** 2 + b.velocity.y ** 2 + b.velocity.z ** 2);
  check(Math.abs(b.velocity.x) < 1.5, `guided hurl steered x-velocity ${b.velocity.x.toFixed(2)} → ~0`);
  check(b.velocity.z < 0, `guided hurl still flying -z (${b.velocity.z.toFixed(1)})`);
  check(Math.abs(sp1 - sp0) / sp0 < 0.08, `guided hurl preserves speed (${sp0.toFixed(1)}→${sp1.toFixed(1)})`);
  // releasing RMB ends guidance — body keeps flying ballistically
  tk.rmb = false;
  updateGuided(0.016);
  check(tk.guided.length === 0, 'guidance ends on RMB release');
}
console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

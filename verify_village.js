// Headless check: load real THREE/CANNON + game scripts, build the town,
// verify door placement per cfg.front, footprint overlaps, NPC containment.
const stub = require('./verify_stub.js');
const { makeEl } = stub;
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/lighting.js', 'js/settlement.js',
]);
console.log('scripts loaded');

// ---------- init just enough world state ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;

buildTown();
buildNpcs();
console.log(`built ${houses.length} houses, ${doors.length} doors, ${npcs.length} npcs`);

// ---------- verify ----------
let fail = 0;
const FACE_EXP = { front: '+z', back: '-z', left: '-x', right: '+x' };

// 1. door pivot sits on the cfg.front face, AABB straddles it
for (const h of houses) {
  const cfg = HOUSES.find(c => Math.abs(c.x - h.group.position.x) < 0.01 && Math.abs(c.z - h.group.position.z) < 0.01);
  const face = cfg.front || 'front';
  const d = h.door;
  const px = d.pivot.position.x, pz = d.pivot.position.z; // house-local hinge
  // world-space hinge via group position
  const wx = h.group.position.x + px, wz = h.group.position.z + pz;
  const hx = h.group.position.x, hz = h.group.position.z;
  const a = d.aabb;
  let ok = true, why = '';
  if (face === 'right') {
    ok = Math.abs(wx - (hx + cfg.w / 2)) < 0.2 && a.minX > hx + cfg.w / 2 - 0.2 && a.maxX > a.minX;
    why = `expect door near x=${(hx + cfg.w / 2).toFixed(1)} got pivot x=${wx.toFixed(2)} aabb x[${a.minX.toFixed(2)},${a.maxX.toFixed(2)}]`;
  } else if (face === 'left') {
    ok = Math.abs(wx - (hx - cfg.w / 2)) < 0.2 && a.maxX < hx - cfg.w / 2 + 0.2;
    why = `expect door near x=${(hx - cfg.w / 2).toFixed(1)} got pivot x=${wx.toFixed(2)} aabb x[${a.minX.toFixed(2)},${a.maxX.toFixed(2)}]`;
  } else if (face === 'front') {
    ok = Math.abs(wz - (hz + cfg.d / 2)) < 0.2 && a.minZ > hz + cfg.d / 2 - 0.2;
    why = `expect door near z=${(hz + cfg.d / 2).toFixed(1)} got pivot z=${wz.toFixed(2)} aabb z[${a.minZ.toFixed(2)},${a.maxZ.toFixed(2)}]`;
  } else {
    ok = Math.abs(wz - (hz - cfg.d / 2)) < 0.2 && a.maxZ < hz - cfg.d / 2 + 0.2;
    why = `expect door near z=${(hz - cfg.d / 2).toFixed(1)} got pivot z=${wz.toFixed(2)} aabb z[${a.minZ.toFixed(2)},${a.maxZ.toFixed(2)}]`;
  }
  // AABB must also span the doorway width along the wall
  if (face === 'right' || face === 'left') {
    const span = a.maxZ - a.minZ;
    if (span < 1.3 || span > 1.6) { ok = false; why += ` zspan=${span.toFixed(2)}`; }
  } else {
    const span = a.maxX - a.minX;
    if (span < 1.3 || span > 1.6) { ok = false; why += ` xspan=${span.toFixed(2)}`; }
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${cfg.deco || 'house'} @(${cfg.x},${cfg.z}) front=${face}: ${why}`);
  if (!ok) fail++;
}

// 2. no house footprint overlaps (X/Z only, generous margin)
for (let i = 0; i < HOUSES.length; i++) for (let j = i + 1; j < HOUSES.length; j++) {
  const A = HOUSES[i], B = HOUSES[j];
  const ox = Math.abs(A.x - B.x) < (A.w + B.w) / 2 - 0.5;
  const oz = Math.abs(A.z - B.z) < (A.d + B.d) / 2 - 0.5;
  if (ox && oz) { console.log(`FAIL overlap: ${A.deco || 'house'} vs ${B.deco || 'house'}`); fail++; }
}

// 3. NPCs inside their buildings
for (const n of npcs) {
  if (n.greeter) { console.log(`PASS greeter outdoor @(${n.gx},${n.gz})`); continue; }
  const host = HOUSES.find(c =>
    n.gx > c.x - c.w / 2 + 0.3 && n.gx < c.x + c.w / 2 - 0.3 &&
    n.gz > c.z - c.d / 2 + 0.3 && n.gz < c.z + c.d / 2 - 0.3);
  console.log(`${host ? 'PASS' : 'FAIL'} npc @(${n.gx.toFixed(1)},${n.gz.toFixed(1)}) ${host ? 'inside ' + (host.deco || 'house') : 'NOT inside any house'}`);
  if (!host) fail++;
}

// 4. door swing animation runs for every face without NaN
player = { pos: { x: 0, y: 0, z: 0 }, dead: false, grounded: true };
renderer = { domElement: makeEl() };
uiSetInteract = () => {};
for (const d of doors) d.target = 1;
for (let i = 0; i < 120; i++) updateSettlement(1 / 60, i / 60);
let nan = 0;
for (const d of doors) {
  const r = d.pivot.rotation.y;
  if (!isFinite(r)) nan++;
  // door should have rotated ~109° (|swing|) from rest
  const expect = Math.abs(d.swing || 1.9);
  const got = Math.abs(r);
  if (Math.abs(got - expect) > 0.2) { console.log(`FAIL swing ${got.toFixed(2)} != ${expect.toFixed(2)}`); fail++; }
}
console.log(`swing check: ${doors.length - nan} doors rotated, ${nan} NaN`);
if (nan) fail++;

// 5b. open doors must swing INWARD — panel dir vs house-center normal
for (const d of doors) {
  const h = d.house;
  const cfg = HOUSES.find(c => Math.abs(c.x - h.group.position.x) < 0.01 && Math.abs(c.z - h.group.position.z) < 0.01);
  const face = cfg.front || 'front';
  const inward = { front: [0, -1], back: [0, 1], right: [-1, 0], left: [1, 0] }[face];
  const doorG = d.pivot.children[0];
  const total = d.pivot.rotation.y + doorG.rotation.y;
  // world dir of panel's long axis (local +x rotated by total about Y)
  const dx = Math.cos(total), dz = -Math.sin(total);
  const dot = dx * inward[0] + dz * inward[1];
  const ok = dot > 0.3; // mostly inward, not grazing the wall
  console.log(`${ok ? 'PASS' : 'FAIL'} ${cfg.deco || 'house'} ${face} door opens inward (dot=${dot.toFixed(2)})`);
  if (!ok) fail++;
}

// 5. closed-door AABBs actually block: sample a point inside each door aabb
for (const d of doors) {
  const a = d.aabb;
  const cx = (a.minX + a.maxX) / 2, cz = (a.minZ + a.maxZ) / 2;
  const inside = cx > a.minX && cx < a.maxX && cz > a.minZ && cz < a.maxZ;
  if (!inside) { console.log('FAIL door aabb degenerate'); fail++; }
}

// 6. parked-car primitive must RETURN its group — vehicles.js registers
//    it as the upgrade placeholder; a missing return meant GLB swaps
//    added the model but never removed the primitive (visible overlap)
{
  const pg = new THREE.Group();
  const carG = buildParkedCarPrim(pg, 0, 0, 0, 0x888888, 0);
  const ok = carG instanceof THREE.Group && carG.parent === pg && pg.children.includes(carG);
  console.log(`${ok ? 'PASS' : 'FAIL'} buildParkedCarPrim returns its group (upgrade placeholder)`);
  if (!ok) fail++;
  pg.remove(carG);
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

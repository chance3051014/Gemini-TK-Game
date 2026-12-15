// tricount.js — headless: boot game on real GPU, wait for worldgen,
// then aggregate visible-triangle counts by object/material key so we
// know what the ~15M tris actually are.
// Usage: node tools/tricount.js [waitSec] [extraQuery]
const { chromium } = require('playwright');
const WAIT = parseFloat(process.argv[2] || '45');
const EXTRA = process.argv[3] || '';

const AGG = `(() => {
  const cam = camera;
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  const rows = new Map();
  const v = new THREE.Vector3();
  scene.traverse(o => {
    if (!o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh) return;
    if (!o.visible || !o.geometry) return;
    o.geometry.computeBoundingSphere && !o.geometry.boundingSphere && o.geometry.computeBoundingSphere();
    const bs = o.geometry.boundingSphere;
    if (bs) {
      v.copy(bs.center).applyMatrix4(o.matrixWorld);
      const r = bs.radius * Math.max(o.matrixWorld.getMaxScaleOnAxis(), 0.0001);
      if (!frustum.intersectsSphere(new THREE.Sphere(v, r))) return;
    }
    let tris = 0;
    const g = o.geometry;
    const idx = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
    tris = Math.floor(idx / 3) * (o.isInstancedMesh ? o.count : 1);
    if (!tris) return;
    // material key tag if the project stamped one
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const mk = (m && m.userData && m.userData.matKey) || (o.userData && o.userData.matKey) || '';
    const key = (o.isInstancedMesh ? 'INST:' : '') + (o.name || o.type) + (mk ? ' [' + mk + ']' : '');
    const cur = rows.get(key) || { tris: 0, n: 0 };
    cur.tris += tris; cur.n++;
    rows.set(key, cur);
  });
  return [...rows.entries()].sort((a, b) => b[1].tris - a[1].tris).slice(0, 30)
    .map(([k, v]) => k + '  tris=' + (v.tris / 1e6).toFixed(2) + 'M x' + v.n);
})()`;

const COUNT = `(() => {
  const rows = new Map();
  scene.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh || o.isInstancedMesh) || !o.visible || !o.geometry) return;
    // draw calls ~= material groups; single-material meshes = 1
    const mats = Array.isArray(o.material) ? o.material.length : 1;
    const key = (o.isInstancedMesh ? 'INST:' : '') + (o.name || o.type) + ' parent=' + (o.parent ? o.parent.name || o.parent.type : '?');
    const cur = rows.get(key) || { n: 0, draws: 0 };
    cur.n++; cur.draws += mats * (o.isInstancedMesh ? 1 : 1);
    rows.set(key, cur);
  });
  return [...rows.entries()].sort((a, b) => b[1].draws - a[1].draws).slice(0, 25)
    .map(([k, v]) => k + '  objects=' + v.n + ' ~draws=' + v.draws);
})()`;

const MATKEY = `(() => {
  const cam = camera;
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  const rows = new Map();
  const v = new THREE.Vector3();
  scene.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh || o.isInstancedMesh) || !o.visible || !o.geometry) return;
    o.geometry.computeBoundingSphere && !o.geometry.boundingSphere && o.geometry.computeBoundingSphere();
    const bs = o.geometry.boundingSphere;
    if (bs) {
      v.copy(bs.center).applyMatrix4(o.matrixWorld);
      const r = bs.radius * Math.max(o.matrixWorld.getMaxScaleOnAxis(), 0.0001);
      if (!frustum.intersectsSphere(new THREE.Sphere(v, r))) return;
    }
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const mk = (m && m.userData && m.userData.matKey) || (o.userData && o.userData.matKey) || '(none)';
    const cur = rows.get(mk) || { n: 0 };
    cur.n++;
    rows.set(mk, cur);
  });
  return [...rows.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 20).map(([k, v]) => k + ' x' + v.n);
})()`;

const COMPACT = `(() => {
  let compactedGroups = 0, compactedMeshes = 0, mergedMeshes = 0, unkeyedNoCompact = 0;
  scene.traverse(o => {
    if (o.userData && o.userData.phCompacted) compactedGroups++;
    if (o.userData && o.userData.unkeyedMerged) mergedMeshes++;
    if (o.isMesh && o.visible) {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const keyed = m && m.userData && m.userData.matKey;
      if (!keyed) {
        let p = o, ok = false;
        while (p) { if (p.userData && p.userData.phCompacted) { ok = true; break; } p = p.parent; }
        if (ok) compactedMeshes++; else unkeyedNoCompact++;
      }
    }
  });
  return { compactedGroups, compactedMeshes, mergedMeshes, unkeyedNoCompact };
})()`;

const UNKEYED = `(() => {
  const rows = new Map();
  scene.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (m && m.userData && m.userData.matKey) return;
    let p = o, ok = false;
    while (p) { if (p.userData && p.userData.phCompacted) { ok = true; break; } p = p.parent; }
    if (ok) return;
    let chain = [];
    for (let q = o; q && chain.length < 6; q = q.parent) chain.push(q.name || q.type);
    const ud = Object.keys(o.userData || {}).join('+') || '-';
    const key = chain.join(' < ') + ' | ud:' + ud;
    rows.set(key, (rows.get(key) || 0) + 1);
  });
  return [...rows.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => k + ' x' + v);
})()`;

const NAN = `(() => {
  const rows = new Map(); let total = 0, nanMeshes = 0;
  const p = new THREE.Vector3();
  scene.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh) || !o.visible || !o.geometry) return;
    total++;
    o.getWorldPosition(p);
    if (!isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) {
      nanMeshes++;
      let chain = [];
      for (let q = o; q && chain.length < 4; q = q.parent) chain.push(q.name || q.type);
      const key = chain.join(' < ');
      rows.set(key, (rows.get(key) || 0) + 1);
    }
  });
  return { total, nanMeshes, top: [...rows.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => k + ' x' + v) };
})()`;

const DETAIL = `(() => {
  const out = [];
  let i = 0;
  scene.traverse(o => {
    if (i >= 20) return;
    if ((o.isMesh || o.isSkinnedMesh) && o.visible && o.parent && o.parent.type === 'Group' && !o.isInstancedMesh) {
      let chain = [];
      for (let p = o; p && chain.length < 5; p = p.parent) chain.push(p.name || p.type);
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const p = new THREE.Vector3(); o.getWorldPosition(p);
      out.push(chain.join(' < ') + '  pos=' + p.x.toFixed(0) + ',' + p.z.toFixed(0) + ' udKeys=' + Object.keys(o.userData || {}).join('|'));
      i++;
    }
  });
  return out;
})()`;

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.goto(`http://localhost:8137/index.html${EXTRA}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);
  await page.evaluate(() => { const b = document.getElementById('startBtn'); if (b) b.click(); });
  await page.waitForTimeout(1000);
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(960, 540);
    await page.waitForTimeout(400);
    if (await page.evaluate(() => !!document.pointerLockElement)) break;
  }
  await page.waitForTimeout(WAIT * 1000);
  // walk forward a bit so the streamed town is in view
  await page.keyboard.down('w');
  await page.waitForTimeout(4000);
  await page.keyboard.up('w');
  const rows = await page.evaluate(AGG);
  console.log('visible-tri top 30:');
  rows.forEach(r => console.log(' ', r));
  const info = await page.evaluate(() => ({ dc: renderer.info.render.calls, tri: renderer.info.render.triangles }));
  console.log('renderer.info:', JSON.stringify(info));
  const counts = await page.evaluate(COUNT);
  console.log('draw-call contributors (top 25):');
  counts.forEach(r => console.log(' ', r));
  const mks = await page.evaluate(MATKEY);
  console.log('frustum-passed meshes by material key:');
  mks.forEach(r => console.log(' ', r));
  const comp = await page.evaluate(COMPACT);
  console.log('compact census:', JSON.stringify(comp));
  const unk = await page.evaluate(UNKEYED);
  console.log('unkeyed non-compacted chains:');
  unk.forEach(r => console.log(' ', r));
  const nan = await page.evaluate(NAN);
  console.log('mesh census:', JSON.stringify(nan));
  const det = await page.evaluate(DETAIL);
  console.log('sample Mesh-in-Group chains:');
  det.forEach(r => console.log(' ', r));
  await browser.close();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

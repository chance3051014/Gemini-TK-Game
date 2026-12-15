// audit_probe.js — dump every scene object's world position + type +
// material color to placed.json for offline placement auditing.
// Buildings are InstancedMesh pools (excluded); what remains is props,
// NPCs, enemies, decals, lights — i.e. everything placed by hand.
// Usage: node audit_probe.js [waitSeconds]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const WAIT = parseFloat(process.argv[2] || '18');
const PORT = 8123;
const OUT = path.join(ROOT, 'placed.json');

(async () => {
  let server = null, up = false;
  try { up = (await fetch(`http://localhost:${PORT}/index.html`)).ok; } catch (_) {}
  if (!up) {
    server = spawn('npx', ['http-server', '-p', String(PORT), '-s'], { cwd: ROOT, shell: true, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      try { if ((await fetch(`http://localhost:${PORT}/index.html`)).ok) { up = true; break; } } catch (_) {}
    }
    if (!up) throw new Error('server did not come up');
  }
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(1500);
  const btn = await page.$('#startBtn');
  if (btn) await btn.click();
  await page.waitForTimeout(WAIT * 1000);

  const dump = await page.evaluate(() => {
    const out = [];
    const v = new THREE.Vector3();
    scene.traverse(o => {
      if (!(o.isMesh || o.isGroup || o.isSprite)) return;
      if (o.isInstancedMesh || o.isPoints || o.isLine || o.isLineSegments) return;
      if (o === camera) return;
      v.set(0, 0, 0); o.getWorldPosition(v);
      if (!isFinite(v.x) || !isFinite(v.y) || !isFinite(v.z)) return;
      if (v.y < -60 || v.y > 600) return;          // sky bodies, stars
      if (Math.abs(v.x) > 4000 || Math.abs(v.z) > 4000) return;
      let col = null;
      const m = o.material;
      if (m && m.color && m.color.getHex) col = '#' + m.color.getHexString();
      let rad = null;
      if (o.isMesh && o.geometry) {
        if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
        rad = o.geometry.boundingSphere ? +o.geometry.boundingSphere.radius.toFixed(1) : null;
      }
      out.push({
        t: o.isSprite ? 'sprite' : o.isGroup ? 'group' : 'mesh',
        g: o.isMesh && o.geometry ? o.geometry.type : null,
        r: rad,
        x: +v.x.toFixed(1), y: +v.y.toFixed(1), z: +v.z.toFixed(1),
        c: col,
        par: o.parent ? (o.parent.isGroup ? 'G' : o.parent.type || '?') : '-',
      });
    });
    return out;
  });
  fs.writeFileSync(OUT, JSON.stringify(dump));
  console.log('dumped', dump.length, 'objects →', OUT);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));
  await browser.close();
  if (server) server.kill();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

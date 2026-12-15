// bootcheck.js — load the game headless, click JACK IN, dump console
// errors + GLB cache/spawn state. No screenshot (swiftshader too slow).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const ROOT = __dirname;
const PORT = 8124;

(async () => {
  let server = null, up = false;
  try { up = (await fetch(`http://localhost:${PORT}/index.html`)).ok; } catch (_) {}
  if (!up) {
    server = spawn('npx', ['http-server', '-p', String(PORT), '-s'], { cwd: ROOT, shell: true, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      try { if ((await fetch(`http://localhost:${PORT}/index.html`)).ok) { up = true; break; } } catch (_) {}
    }
  }
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  const errors = [], warns = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text());
    if (m.type() === 'warning' && /fail|error|missing|404/i.test(m.text())) warns.push(m.text());
  });
  page.on('requestfailed', r => errors.push('REQFAIL: ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) errors.push('HTTP' + r.status() + ': ' + r.url()); });
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.evaluate(() => document.getElementById('startBtn')?.click());
  await page.waitForTimeout(1000);
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(320, 180);
    await page.waitForTimeout(400);
    if (await page.evaluate(() => !!document.pointerLockElement)) break;
  }
  await page.waitForTimeout(18000);
  const state = await page.evaluate(() => {
    const out = {};
    try {
      out.charCache = typeof _gltfCache !== 'undefined' ? [..._gltfCache.keys()].map(u => u.split('/').pop()) : 'n/a';
      out.ellisGltf = typeof npcs !== 'undefined' && npcs[0] ? (npcs[0].gltf ? 'attached' : 'pending') : 'n/a';
      out.npcs = typeof npcs !== 'undefined' ? npcs.length : 'n/a';
      out.strollersGltf = typeof strollers !== 'undefined' ? strollers.filter(s => s.gltf).length + '/' + strollers.length : 'n/a';
      out.enemiesGltf = typeof enemies !== 'undefined' ? enemies.filter(e => e.gltf).length + '/' + enemies.length : 'n/a';
      out.drawCalls = renderer ? renderer.info.render.calls : 'n/a';
      out.tris = renderer ? renderer.info.render.triangles : 'n/a';
    } catch (e) { out.err = e.message; }
    return out;
  }).catch(e => ({ evalErr: e.message }));
  console.log('STATE', JSON.stringify(state));
  console.log('ERRORS', errors.length ? errors.slice(0, 15) : 'none');
  console.log('WARNINGS', warns.length ? warns.slice(0, 10) : 'none');
  await browser.close();
  if (server) server.kill();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

// probe.js — dump live game-state metrics from a running page.
// Usage: node probe.js [page] [waitSeconds]   (page defaults to index.html)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const ROOT = __dirname;
const PORT = 8123;
const URLPATH = '/' + (process.argv[2] || 'index.html');
const WAIT = parseFloat(process.argv[3] || '30');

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
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  await page.goto(`http://localhost:${PORT}${URLPATH}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(1500);
  const btn = await page.$('#startBtn');
  if (btn) await btn.click();
  await page.waitForTimeout(800);
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(480, 270);
    await page.waitForTimeout(400);
    if (await page.evaluate(() => !!document.pointerLockElement)) break;
  }
  for (let t = 0; t < WAIT; t += 5) {
    await page.waitForTimeout(5000);
    const m = await page.evaluate(() => {
      const out = {};
      try {
        out.buildingRecs = buildingRecords.length;
        out.buildingBlocks = buildingRecords.reduce((a, r) => a + r.blocks.length, 0);
        out.pendingBuildings = pendingBuildings.length;
        out.staticBlocks = buildingRecords.reduce((a, r) => a + r.staticCount, 0);
        out.liveBlocks = buildingRecords.reduce((a, r) => a + r.liveCount, 0);
        out.chunks = chunkData.size;
        out.pendingChunks = pendingChunks.length;
        out.pathMeshes = pathMeshes.length;
        out.lamps = tkLamps.length;
        out.sceneChildren = scene.children.length;
        out.fps = document.getElementById('fpsTag')?.textContent;
      } catch (e) { out.err = e.message; }
      return out;
    }).catch(e => ({ evalErr: e.message }));
    console.log(`t=${t + 5}s`, JSON.stringify(m));
  }
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));
  await browser.close();
  if (server) server.kill();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

// prof_run.js — headless GPU profiling run against the live serve.js.
// Usage: node tools/prof_run.js <dpr> <tag> [seconds] [viewportW] [viewportH]
// Launches Chromium with real GPU (ANGLE/D3D11), loads ?prof&dpr=&tag=,
// clicks JACK IN, pointer-locks, simulates movement, then exits.
// Samples land in prof_log.jsonl tagged for later analysis.
const { chromium } = require('playwright');

const DPR = process.argv[2] || '1';
const TAG = process.argv[3] || ('auto' + DPR);
const SECS = parseFloat(process.argv[4] || '75');
const VW = parseInt(process.argv[5] || '1920', 10);
const VH = parseInt(process.argv[6] || '1080', 10);
const EXTRA = process.argv[7] || ''; // e.g. '&noshadow' or '&shadow=1024'

(async () => {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'],
  });
  const page = await browser.newPage({ viewport: { width: VW, height: VH } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(`http://localhost:8137/index.html?prof&dpr=${DPR}&tag=${TAG}${EXTRA}`,
    { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);

  await page.evaluate(() => { const b = document.getElementById('startBtn'); if (b) b.click(); });
  await page.waitForTimeout(1000);
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(VW / 2, VH / 2);
    await page.waitForTimeout(400);
    if (await page.evaluate(() => !!document.pointerLockElement)) break;
  }
  const locked = await page.evaluate(() => !!document.pointerLockElement);
  console.log('pointer locked:', locked);

  // simulated play: walk forward in a pattern, sweep the camera
  const t0 = Date.now();
  let dir = 1;
  while (Date.now() - t0 < SECS * 1000) {
    await page.keyboard.down('w');
    await page.mouse.move(VW / 2 + dir * 120, VH / 2, { steps: 8 });
    dir *= -1;
    await page.waitForTimeout(1800);
    if (Math.random() < 0.3) { await page.keyboard.down('a'); await page.waitForTimeout(500); await page.keyboard.up('a'); }
    await page.keyboard.up('w');
    await page.waitForTimeout(600);
  }
  await page.keyboard.up('w');

  const stats = await page.evaluate(() => ({
    fpsTag: (document.getElementById('fpsTag') || {}).textContent || '',
    dpr: (typeof renderer !== 'undefined' && renderer.getPixelRatio) ? renderer.getPixelRatio() : -1,
  })).catch(() => ({}));
  console.log('end stats:', JSON.stringify(stats));
  if (errors.length) console.log('pageerrors:', errors.slice(0, 5));
  await browser.close();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

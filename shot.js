// shot.js — headless screenshot of the game for visual verification.
// Usage: node shot.js [out.png] [waitSeconds] [urlPath]
// Serves the repo on :8123 (or reuses a running one), loads it, clicks
// JACK IN, waits for worldgen, captures console errors + a screenshot.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

const ROOT = __dirname;
const OUT = process.argv[2] || path.join(ROOT, 'shot.png');
const WAIT = parseFloat(process.argv[3] || '25');
const URLPATH = process.argv[4] || '/index.html';
const PORT = 8123;

(async () => {
  let server = null;
  let up = false;
  try {
    const r = await fetch(`http://localhost:${PORT}/index.html`);
    up = r.ok;
  } catch (_) {}
  if (up) {
    console.log('reusing server on :' + PORT);
  } else {
    server = spawn('npx', ['http-server', '-p', String(PORT), '-s'], {
      cwd: ROOT, shell: true, stdio: 'ignore',
    });
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      try {
        const r = await fetch(`http://localhost:${PORT}/index.html`);
        if (r.ok) { up = true; break; }
      } catch (_) {}
    }
    if (!up) throw new Error('http-server did not come up on :' + PORT);
  }

  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

  await page.goto(`http://localhost:${PORT}${URLPATH}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);

  const clicked = await page.evaluate(() => {
    const b = document.getElementById('startBtn');
    if (!b) return false;
    b.click();
    return true;
  });
  if (clicked) console.log('clicked JACK IN'); else console.log('WARN: no #startBtn');
  await page.waitForTimeout(1000);

  for (let i = 0; i < 3; i++) {
    await page.mouse.click(640, 360);
    await page.waitForTimeout(500);
    const locked = await page.evaluate(() => !!document.pointerLockElement);
    if (locked) { console.log('pointer locked'); break; }
  }
  const locked = await page.evaluate(() => !!document.pointerLockElement);
  if (!locked) console.log('WARN: pointer lock not granted — loop may be paused');

  await page.waitForTimeout(WAIT * 1000);

  const stats = await page.evaluate(() => {
    const t = document.getElementById('fpsTag');
    return { fpsTag: t ? t.textContent : '(no fpsTag)', paused: document.pointerLockElement === null };
  }).catch(() => ({}));
  console.log('stats:', JSON.stringify(stats));

  await page.screenshot({ path: OUT });
  console.log('saved', OUT);
  if (errors.length) { console.log('CONSOLE ERRORS:'); errors.slice(0, 10).forEach(e => console.log(' ', e)); }
  else console.log('no console errors');

  await browser.close();
  if (server) server.kill();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

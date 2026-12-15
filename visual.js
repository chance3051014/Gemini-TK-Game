// visual.js — screenshot + programmatic frame analysis ("poor-man's vision").
// Usage: node visual.js [out.png] [waitSeconds] [urlPath]
// Same harness as shot.js, plus an in-page canvas pass that reports:
//   - luminance / darkness / colorfulness for the whole frame
//   - sky-band (top ~38%) uniformity — catches "flat empty sky"
//   - edge density per band — proxy for visual clutter/detail
//   - quantized palette size — proxy for color variety
//   - per-cell luminance map (8x5 ascii) — rough composition readout
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

const ROOT = __dirname;
const OUT = process.argv[2] || path.join(ROOT, 'visual.png');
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

  const btn = await page.$('#startBtn');
  if (btn) { await btn.click(); console.log('clicked JACK IN'); }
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
    return {
      fpsTag: t ? t.textContent : '(no fpsTag)',
      paused: document.pointerLockElement === null,
      player: (typeof player !== 'undefined' && player.pos)
        ? { x: +player.pos.x.toFixed(1), y: +player.pos.y.toFixed(1), z: +player.pos.z.toFixed(1) }
        : null,
      buildings: (typeof buildingRecords !== 'undefined') ? buildingRecords.length : null,
      meshes: (() => { let n = 0; scene.traverse(o => { if (o.isMesh) n++; }); return n; })(),
    };
  }).catch(e => ({ evalError: e.message }));
  console.log('stats:', JSON.stringify(stats));

  const buf = await page.screenshot({ path: OUT, type: 'png' });
  console.log('saved', OUT);

  // ---- pixel analysis, in-page (browser decodes the PNG for us) ----
  const b64 = buf.toString('base64');
  const report = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const W = img.width, H = img.height;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;

    const lum = (i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const N = W * H;

    // whole-frame aggregates (sample every 3rd pixel for speed)
    let sum = 0, sumSq = 0, dark = 0, bright = 0, colorSum = 0, n = 0;
    const palette = new Set();
    for (let p = 0; p < N; p += 3) {
      const i = p * 4;
      const l = lum(i);
      sum += l; sumSq += l * l; n++;
      if (l < 30) dark++;
      if (l > 210) bright++;
      colorSum += Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2]) + Math.abs(d[i + 2] - d[i]);
      palette.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    }
    const mean = sum / n;
    const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));

    // band analysis: sky = top 38%, mid = 38-68%, ground = bottom 32%
    const bandStats = (y0, y1) => {
      let s = 0, s2 = 0, edges = 0, cnt = 0;
      const lums = [];
      for (let y = y0; y < y1; y += 2) {
        for (let x = 0; x < W; x += 2) {
          const i = (y * W + x) * 4;
          const l = lum(i);
          lums.push(l); s += l; s2 += l * l; cnt++;
          if (x + 2 < W) {
            const j = (y * W + x + 2) * 4;
            if (Math.abs(l - lum(j)) > 22) edges++;
          }
        }
      }
      const m = s / cnt;
      const sd = Math.sqrt(Math.max(0, s2 / cnt - m * m));
      // uniformity: fraction of pixels within ±12 of band mean
      let uni = 0;
      for (const l of lums) if (Math.abs(l - m) < 12) uni++;
      return {
        lum: +m.toFixed(1), std: +sd.toFixed(1),
        uniform: +(uni / lums.length).toFixed(2),
        edge: +(edges / cnt).toFixed(3),
      };
    };

    // 8x5 luminance ascii map — rough composition
    const CW = 8, CH = 5, cells = [];
    for (let cy = 0; cy < CH; cy++) {
      let row = '';
      for (let cx = 0; cx < CW; cx++) {
        const x0 = Math.floor(cx * W / CW), x1 = Math.floor((cx + 1) * W / CW);
        const y0 = Math.floor(cy * H / CH), y1 = Math.floor((cy + 1) * H / CH);
        let s = 0, c = 0;
        for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) { s += lum((y * W + x) * 4); c++; }
        const l = s / c;
        row += l < 40 ? '#' : l < 80 ? '+' : l < 130 ? '=' : l < 170 ? '-' : l < 210 ? '.' : ' ';
      }
      cells.push(row);
    }

    return {
      W, H,
      meanLum: +mean.toFixed(1), lumStd: +std.toFixed(1),
      darkPct: +(100 * dark / n).toFixed(1), brightPct: +(100 * bright / n).toFixed(1),
      colorfulness: +(colorSum / n / 3).toFixed(1),
      paletteColors: palette.size,
      sky: bandStats(0, Math.floor(H * 0.38)),
      mid: bandStats(Math.floor(H * 0.38), Math.floor(H * 0.68)),
      ground: bandStats(Math.floor(H * 0.68), H),
      ascii: cells,
    };
  }, b64);

  console.log('\n=== FRAME ANALYSIS ===');
  console.log(`frame ${report.W}x${report.H}  meanLum ${report.meanLum} (std ${report.lumStd})`);
  console.log(`dark ${report.darkPct}%  bright ${report.brightPct}%  colorfulness ${report.colorfulness}  palette ~${report.paletteColors} colors`);
  for (const [name, b] of [['sky', report.sky], ['mid', report.mid], ['ground', report.ground]])
    console.log(`${name.padEnd(6)} lum ${String(b.lum).padStart(6)}  std ${String(b.std).padStart(5)}  uniform ${b.uniform}  edge ${b.edge}`);
  console.log('composition (dark # → bright space):');
  report.ascii.forEach(r => console.log('  ' + r));
  const flags = [];
  if (report.meanLum < 25) flags.push('FRAME NEARLY BLACK');
  if (report.sky.uniform > 0.9 && report.sky.std < 15) flags.push('SKY FEATURELESS — flat color, no clouds/gradient');
  if (report.ground.edge < 0.02) flags.push('GROUND NEARLY EMPTY — almost no edges/detail');
  if (report.paletteColors < 60) flags.push('LOW COLOR VARIETY');
  if (flags.length) { console.log('FLAGS:'); flags.forEach(f => console.log('  ! ' + f)); }
  else console.log('no flags');

  if (errors.length) { console.log('CONSOLE ERRORS:'); errors.slice(0, 10).forEach(e => console.log(' ', e)); }
  else console.log('no console errors');

  await browser.close();
  if (server) server.kill();
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

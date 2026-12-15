// Headless check: every js/*.js module is actually wired into index.html.
// A new module that's written but never added to a <script> tag fails
// silently at runtime (same class as the 'enforcer' CHAR_GLB bug).
// Run: node verify_scripts.js  (auto-discovered by check.js)
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const srcs = new Set([...html.matchAll(/<script[^>]+src="js\/([^"]+)"/g)].map(m => m[1]));
const files = fs.readdirSync(path.join(__dirname, 'js')).filter(f => f.endsWith('.js'));

let fail = 0;
for (const f of files) {
  const ok = [...srcs].some(s => s === f || s.startsWith(f + '?'));
  console.log(`${ok ? 'PASS' : 'FAIL'} js/${f} loaded in index.html`);
  if (!ok) fail++;
}
// and the reverse: no script tag points at a missing file
for (const s of srcs) {
  const base = s.split('?')[0];
  if (!files.includes(base)) {
    console.log(`FAIL index.html references missing js/${base}`);
    fail++;
  }
}
console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

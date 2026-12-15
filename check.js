// check.js — one-command verification for the whole project.
//   1. syntax-checks every js/*.js game file (node --check)
//   2. runs every verify_*.js headless harness
// Exits nonzero if anything fails. Run:  node check.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = __dirname;
let failures = 0;

// ---------- 1. syntax check ----------
const jsDir = path.join(root, 'js');
const gameFiles = fs.readdirSync(jsDir).filter(f => f.endsWith('.js')).sort();
console.log(`syntax-checking ${gameFiles.length} game files...`);
for (const f of gameFiles) {
  try {
    execFileSync(process.execPath, ['--check', path.join(jsDir, f)], { stdio: 'pipe' });
    console.log(`  ok    js/${f}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  js/${f}`);
    if (e.stderr) process.stdout.write(e.stderr);
  }
}

// ---------- 2. harnesses ----------
const harnesses = fs.readdirSync(root)
  .filter(f => /^verify_.*\.js$/.test(f) && f !== 'verify_stub.js')
  .sort();
console.log(`\nrunning ${harnesses.length} harnesses...`);
for (const f of harnesses) {
  console.log(`\n=== ${f} ===`);
  try {
    execFileSync(process.execPath, [path.join(root, f)], { stdio: 'inherit' });
    console.log(`--- ${f}: PASS`);
  } catch (e) {
    failures++;
    console.log(`--- ${f}: FAIL (exit ${e.status})`);
  }
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} PROBLEM(S) FOUND`);
process.exit(failures ? 1 : 0);

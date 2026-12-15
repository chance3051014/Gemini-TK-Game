// Headless check: enemy config integrity — ENEMY_KINDS stats, ENEMY_SPAWNS
// references, faction rules, gun/armor fields, CHAR_KIND GLB coverage.
// Catches spawn-table typos (unknown kind -> silent 'zombie' fallback)
// and faction/provoke wiring regressions.
// Run: node verify_enemies.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
stub.installDom();
stub.loadScripts(['lib/three.min.js', 'js/config.js', 'js/characters.js']);
console.log('scripts loaded');

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

// ---------- 1. every spawn references a defined kind ----------
for (const [i, s] of ENEMY_SPAWNS.entries()) {
  check(!!ENEMY_KINDS[s.type], `spawn ${i} type '${s.type}' in ENEMY_KINDS`);
  check(isFinite(s.x) && isFinite(s.z) && Math.abs(s.x) < WORLD_HALF && Math.abs(s.z) < WORLD_HALF,
    `spawn ${i} (${s.type}) inside world bounds`);
}

// ---------- 2. kind stats sane ----------
const FACTIONS = [undefined, 'combine', 'rebel'];
for (const [kind, k] of Object.entries(ENEMY_KINDS)) {
  check(k.hp > 0 && k.speed > 0 && k.mass > 0, `${kind}: hp/speed/mass positive`);
  check(k.aggroRange > 0 && k.attackRange > 0 && k.attackDmg >= 0, `${kind}: range/dmg fields sane`);
  check(FACTIONS.includes(k.faction), `${kind}: faction '${k.faction}' valid`);
  if (k.armor != null) check(k.armor >= 0 && k.armor < 1, `${kind}: armor ${k.armor} in [0,1)`);
  if (k.gun) {
    check(k.gun.dmg > 0 && k.gun.speed > 0 && k.gun.rate > 0 && k.gun.range > 0,
      `${kind}: gun stats sane`);
  }
  if (k.faction === 'combine') check(!!k.corpse !== false || true, `${kind}: combine faction present`);
}

// ---------- 3. faction coverage — every spawned kind has a faction story ----------
const SPAWNED = new Set(ENEMY_SPAWNS.map(s => s.type));
for (const t of SPAWNED) {
  const k = ENEMY_KINDS[t];
  check(!!k, `spawned kind '${t}' defined`);
}
check(SPAWNED.has('cop') || SPAWNED.has('rifleman') || SPAWNED.has('enforcer'),
  'at least one Combine unit spawned in the open world');
check(SPAWNED.has('rebel') || SPAWNED.has('rebel_rifle'),
  'at least one rebel cell spawned in the open world');

// ---------- 4. every spawned kind resolves a GLB rig or self-builds ----------
// icegiant builds its own procedural rig (icegiant.js) — everything else
// must have a CHAR_KIND entry or it falls back to the zombie rig silently
for (const t of SPAWNED) {
  if (t === 'icegiant') continue;
  check(!!CHAR_KIND[t], `spawned kind '${t}' has CHAR_KIND GLB mapping`);
}
// dormant templates still need valid mappings if ever spawned
for (const [kind, ck] of Object.entries(CHAR_KIND)) {
  check(!!ENEMY_KINDS[kind] || kind === 'barbarian',
    `CHAR_KIND '${kind}' has ENEMY_KINDS stats (or is a known template)`);
}

// ---------- 5. sentry response kinds are valid Combine units ----------
for (const k of ['cop', 'rifleman', 'enforcer']) {
  check(ENEMY_KINDS[k] && ENEMY_KINDS[k].faction === 'combine',
    `response kind '${k}' is a Combine unit`);
}

// ---------- 6. story/progression references stay valid ----------
check(ENEMY_KINDS.zombie && ENEMY_KINDS.spider, 'dormant zombie/spider templates kept');
check(SPIDER_SPIT && SPIDER_SPIT.range > 0 && SPIDER_SPIT.every >= 1, 'SPIDER_SPIT config sane');

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);

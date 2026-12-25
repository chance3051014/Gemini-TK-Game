// Focused verification suite for momentum + mass crush damage & car crushing
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

function extractFunc(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert(start >= 0, `Could not find function ${name}`);
  let depth = 0, i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`Unclosed function ${name}`);
}

const enemiesSrc = fs.readFileSync('js/enemies.js', 'utf8');
const vehiclesSrc = fs.readFileSync('js/vehicles.js', 'utf8');

const crushConstMatch = enemiesSrc.match(/const CRUSH_TUNING = \{[\s\S]*?\};/);
assert(crushConstMatch, 'CRUSH_TUNING missing in js/enemies.js');

let explosions = 0;
let dmgLog = [];
let ragdolls = 0;

const ctx = {
  console, Math, Number, Array, Object, Date,
  performance: { now: () => 10000 },
  CANNON: { Body: { DYNAMIC: 1, KINEMATIC: 2, STATIC: 4 } },
  PROP_TYPES: { can: { dmg: 4 }, crate: { dmg: 8 } },
  TK_FEEL: { smallProp: { lightMassMax: 12, minBaseDmg: 6 } },
  CAR_TK: { mass: 1300, half: [0.95, 0.8, 2.25], clear: 0.85, explodeVy: 13, radius: 9 },
  tkPowerMult: () => 1.0,
  enemyKbScale: () => 1.0,
  ragdollStart: () => { ragdolls++; },
  damageEnemy: (e, dmg, pt, dir) => {
    dmgLog.push({ e, dmg });
    e.hp -= dmg * (1 - (e.stats.armor || 0));
    if (e.hp <= 0) e.dead = true;
  },
  damageCar: (car, dmg, pt) => {
    car.hp -= dmg;
    if (car.hp <= 0) { car.dead = true; explosions++; }
  },
  enemies: [],
  cars: [],
};
vm.createContext(ctx);

const snippets = [
  crushConstMatch[0],
  extractFunc(enemiesSrc, '_crushNowMs'),
  extractFunc(enemiesSrc, 'getImpactBodyMass'),
  extractFunc(enemiesSrc, 'isStructuralCrushBody'),
  extractFunc(enemiesSrc, 'isHeavyImpactBody'),
  extractFunc(enemiesSrc, 'computeImpactDamage'),
  extractFunc(enemiesSrc, '_canCrushHit'),
  extractFunc(enemiesSrc, '_suppressHeavyBodyBounce'),
  extractFunc(enemiesSrc, 'applyCrushToEnemy'),
  extractFunc(enemiesSrc, '_worldBoxHalfExtents'),
  extractFunc(enemiesSrc, 'sweepHeavyCrush'),
  extractFunc(enemiesSrc, 'onEnemyCollide'),
  extractFunc(vehiclesSrc, 'applyCrushToCar'),
  extractFunc(vehiclesSrc, 'onCarCollide'),
];
for (const s of snippets) vm.runInContext(s, ctx);

function mkEnemy(id, x, y, z, hp = 100, armor = 0.25) {
  return {
    id, hp, maxHp: hp, dead: false, held: false, lift: 0.9, vy: 2.5, kbx: 0, kbz: 0, kbT: 0,
    stats: { armor, mass: 75 },
    body: {
      id: 100 + id,
      position: { x, y, z },
      velocity: { x: 0, y: 0, z: 0 },
      shapes: [{ halfExtents: { x: 0.45, y: 0.9, z: 0.45 } }],
    },
  };
}

let pass = 0;
function check(label, fn) { fn(); pass++; console.log(`  PASS  ${label}`); }

check('1. Light prop gentle nudge (< 5 m/s) deals 0 damage', () => {
  const can = { id: 1, mass: 1.5, __prop: { type: 'can' }, velocity: { x: 3, y: 0, z: 0 } };
  const res = ctx.computeImpactDamage(can, 3.0);
  assert.strictEqual(res.isHeavy, false);
  assert.strictEqual(res.dmg, 0);
});

check('2. Light prop fast throw stays speed-driven (non-lethal)', () => {
  const can = { id: 2, mass: 1.5, __prop: { type: 'can' }, velocity: { x: 18, y: 0, z: 0 } };
  const res = ctx.computeImpactDamage(can, 18.0);
  assert.strictEqual(res.isHeavy, false);
  assert(res.dmg > 2 && res.dmg < 10, `Expected light speed-driven dmg, got ${res.dmg}`);
});

check('3. Small Voronoi spall chip (8 kg) does NOT get heavy crush floor', () => {
  const chip = { id: 3, mass: 8, userData: { voronoiShard: { mass: 8 }, isCollapseDebris: true } };
  const res = ctx.computeImpactDamage(chip, 4.0);
  assert.strictEqual(res.isHeavy, false);
  assert.strictEqual(res.crushFloor, 0);
});

check('4. Slow 1500 kg building block at 5 m/s kills armored NPC (not 2-3 dmg)', () => {
  const e = mkEnemy(1, 0, 0.9, 0, 120, 0.4);
  const block = {
    id: 10, mass: 1500, type: 1, __buildingBlock: { mass: 1500 },
    position: { x: 0, y: 2.0, z: 0 },
    velocity: { x: 0, y: -5.0, z: 0 },
  };
  ctx.onEnemyCollide(e, {
    contact: { bi: e.body, bj: block, getImpactVelocityAlongNormal: () => 5.0 },
  });
  assert(e.dead, `Expected armored NPC killed by 1500 kg @ 5 m/s, hp=${e.hp}`);
  assert(dmgLog[dmgLog.length - 1].dmg >= 1000, `Expected >= 1000 dmg, got ${dmgLog[dmgLog.length - 1].dmg}`);
});

check('5. Slow toppling 400 kg slab at 1.5 m/s crushes & kills crowd without bounce', () => {
  const crowd = [mkEnemy(2, 0, 0.9, 0, 100, 0.35), mkEnemy(3, 1.2, 0.9, 0.3, 100, 0.35), mkEnemy(4, -1.1, 0.9, -0.4, 100, 0.35)];
  ctx.enemies = crowd;
  const slab = {
    id: 11, mass: 400, type: 1,
    userData: { structComp: { mass: 400 } },
    position: { x: 0, y: 1.5, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    velocity: { x: 0.2, y: -1.5, z: 0.1 },
  };
  const hits = ctx.sweepHeavyCrush(slab, 2.5, 0.8, 2.0, { mass: 400, isStruct: true, falling: true });
  assert.strictEqual(hits, 3, `Expected all 3 NPCs crushed, got ${hits}`);
  for (const e of crowd) {
    assert(e.dead, `NPC ${e.id} survived slow 400 kg slab crush (hp=${e.hp})`);
    assert(e.vy <= 0, `NPC ${e.id} bounced upward (vy=${e.vy})`);
  }
});

check('6. Heavy body upward rebound is suppressed on crush', () => {
  const e = mkEnemy(5, 0, 0.9, 0, 100, 0);
  const slab = {
    id: 12, mass: 600, type: 1,
    userData: { structComp: { mass: 600 } },
    position: { x: 0, y: 2.0, z: 0 },
    velocity: { x: 0, y: 8.0, z: 0 },
  };
  ctx.applyCrushToEnemy(e, slab, 600, 4.0, e.body.position, { x: 0, y: -1, z: 0 }, { isStruct: true, falling: true });
  assert(slab.velocity.y < 1.5, `Expected heavy slab upward rebound suppressed, got vy=${slab.velocity.y}`);
  assert(e.vy <= 0, `Expected NPC vy suppressed <= 0, got ${e.vy}`);
});

check('7. Light prop nudge does NOT damage parked car', () => {
  const car = { id: 'c0', hp: 260, dead: false, body: { id: 500, position: { x: 0, y: 0.85, z: 0 } } };
  const can = { id: 20, mass: 2, __prop: { type: 'can' }, velocity: { x: 2, y: 0, z: 0 } };
  const dmg = ctx.applyCrushToCar(car, can, 2, 2.0, car.body.position);
  assert.strictEqual(dmg, 0);
  assert.strictEqual(car.dead, false);
});

check('8. Falling/toppled building slab crushes and explodes parked car', () => {
  explosions = 0;
  const car = {
    id: 'c1', hp: 260, dead: false,
    body: { id: 501, position: { x: 0, y: 0.85, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } },
  };
  ctx.cars = [car];
  const wall = {
    id: 30, mass: 1200, type: 1, __buildingBlock: { mass: 1200 },
    position: { x: 0, y: 2.1, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    velocity: { x: 0, y: -3.5, z: 0 },
  };
  ctx.sweepHeavyCrush(wall, 2.0, 1.5, 1.2, { mass: 1200, isStruct: true, falling: true });
  assert(car.dead, `Expected car crushed & exploded, hp=${car.hp}`);
  assert.strictEqual(explosions, 1);
});

console.log(`\nALL ${pass}/${pass} CRUSH DAMAGE CHECKS PASSED`);

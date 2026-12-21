// Headless check: reworked natural TK level unlocks, TAB Upgrade &
// Specialization menu (Core Stats + free A/B mods), Slot [1] Gravel
// Pouch evolution/mods, and Slot [2] Debris Shield interception/deflect.
const stub = require('./verify_stub.js');
const { els, makeEl, fireLockChange } = stub;
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/lighting.js',
  'js/progression.js', 'js/props.js', 'js/inventory.js',
  'js/shop.js', 'js/ui.js', 'js/skills.js',
  'js/enemies.js', 'js/tk.js',
]);

// ---------- init ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;
player = {
  pos: new THREE.Vector3(0, 1.8, 0),
  dead: false, grounded: true, hp: 100, vel: new THREE.Vector3(),
};
const domEl = makeEl('canvas');
domEl.requestPointerLock = () => { pointerLocked = true; fireLockChange(); };
renderer = { domElement: domEl };
camera = new THREE.PerspectiveCamera();
camera.position.set(0, 2.8, 0);
camera.lookAt(0, 2.8, -10);
camera.updateMatrixWorld();
refs = new Proxy({}, { get: (t, k) => t[k] || (t[k] = makeEl('div')) });
uiStarted = true;
audioUi = audioDenied = audioThrow = audioLevelUp = audioGrab = audioImpact = () => {};
fxSparks = fxDebris = fxImpact = fxMuzzle = fxTkMotes = () => {};
uiToast = uiHitMarker = uiSetEnergy = () => {};
playerControlActive = () => true;
initProps();
initInventory();
const bodiesBeforeTk = PHYS_WORLD.bodies.length;
initTK();
const bodiesAfterTk = PHYS_WORLD.bodies.length;
els.npcDialog.style.display = 'none';

let pass = 0, fail = 0;
function check(name, cond) {
  console.log((cond ? '  ok  ' : ' FAIL ') + name);
  cond ? pass++ : fail++;
}

// ---------- 1. Natural level unlocks (no point-gating on core verbs) ----------
console.log('--- natural level unlocks ---');
resetProgress();
check('Lv 1: grab, gravel, hurl, hover unlocked',
  skillUnlocked('grab') && skillUnlocked('gravel') && skillUnlocked('hurl') && skillUnlocked('hover'));
check('Lv 1: shove/pin/pull/shield/structural locked',
  !skillUnlocked('shove') && !skillUnlocked('pin') && !skillUnlocked('pull') &&
  !skillUnlocked('shield') && !skillUnlocked('structural'));
check('retired guided chain stays false at all levels',
  !skillUnlocked('guided') && !skillUnlocked('guided2') && !skillUnlocked('guided3') && !skillUnlocked('eternalPull'));
check('Slot [4] Mass Pin reserved (locked)', !skillUnlocked('massPin'));

awardTkXp(tkXpNeed(prog.level) + 5);
check('Lv 2: shove auto-unlocked + 1 upgrade point granted',
  prog.level === 2 && skillUnlocked('shove') && skillPoints() === 1);

prog.level = 4;
check('Lv 4: pin auto-unlocked, pull still locked', skillUnlocked('pin') && !skillUnlocked('pull'));
prog.level = 5;
check('Lv 5: pull auto-unlocked, shield still locked', skillUnlocked('pull') && !skillUnlocked('shield'));
prog.level = 7;
check('Lv 7: Slot [2] Debris Shield auto-unlocked', skillUnlocked('shield') && !skillUnlocked('structural'));
prog.level = 21;
check('Lv 21: structural tear & seismic auto-unlocked',
  skillUnlocked('structural') && skillUnlocked('seismic') && seismicCap() >= 1500);
check('retired guided chain still false at Lv 21', !skillUnlocked('guided') && !skillUnlocked('eternalPull'));

// ---------- 2. Core Stat Upgrades + Free A/B Mods + Persistence ----------
console.log('--- core stat upgrades & A/B mods ---');
resetProgress();
prog.level = 7;
prog.points = 4;
const hp0 = playerMaxHp();
const eMax0 = tkEnergyMax();
const eReg0 = tkRegen();
check('upgrade maxHp costs 1pt and raises Max HP by +20',
  upgradeStat('maxHp') && playerMaxHp() === hp0 + 20 && prog.points === 3);
check('upgrade tkMax costs 1pt and boosts tkEnergyMax +15%',
  upgradeStat('tkMax') && tkEnergyMax() > eMax0 * 1.14 && prog.points === 2);
check('upgrade tkRegen costs 1pt and boosts tkRegen +16%',
  upgradeStat('tkRegen') && tkRegen() > eReg0 * 1.15 && prog.points === 1);
check('second maxHp tier costs 1pt (rank 2 -> +40 HP)',
  upgradeStat('maxHp') && playerMaxHp() === hp0 + 40 && prog.points === 0);
check('third maxHp tier denied when 0 points remain', !upgradeStat('maxHp') && prog.points === 0);

// Free A/B mod swaps at 0 points
check('free swap Gravel Mod A -> Mod B (slug) at 0 pts',
  setAbilityMod('gravel', 'slug') && tkActiveMod('gravel') === 'slug' && prog.points === 0);
check('free swap Shield Mod A -> Mod B (deflect) at 0 pts',
  setAbilityMod('shield', 'deflect') && tkActiveMod('shield') === 'deflect' && prog.points === 0);

const saved = JSON.parse(localStorage.getItem('psion_tk_v1'));
check('stats & mods persisted in save',
  saved && saved.stats && saved.stats.maxHp === 2 && saved.stats.tkMax === 1 &&
  saved.stats.tkRegen === 1 && saved.mods && saved.mods.gravel === 'slug' && saved.mods.shield === 'deflect');

addSkillPoint('boss down');
check('boss kill grants upgrade point', prog.points === 1);

// ---------- 3. TAB Menu — INVENTORY & UPGRADES views ----------
console.log('--- TAB menu ---');
pointerLocked = true;
document.pointerLockElement = renderer.domElement;
const tabEvt = { code: 'Tab', repeat: false, preventDefault() { this._pd = true; } };
(document._h.keydown || []).forEach(f => f(tabEvt));
check('tab prevented default & menu opened', !!tabEvt._pd && els.tabMenu.style.display === 'flex' && uiModalOpen === true);
check('INVENTORY is default landing view', !els.tabInvPanel._cls.has('hidden') && els.tabSkillsPanel._cls.has('hidden'));
check('upgrades tab badge shows available point', els.tabPtsBadge.textContent === '1');

els.tabSkillsTab.click();
check('upgrades view shown with 3 sections (Stats, Mods, Unlocks)',
  !els.tabSkillsPanel._cls.has('hidden') && els.upgradeMenuRoot.children.length === 3);

els.tabInvTab.click();
check('inv panel shows TK MASTERY, GOLD & 5 hotbar slots',
  els.invPanelBody.innerHTML.includes('TK MASTERY') &&
  els.invPanelBody.innerHTML.includes('GOLD') &&
  (els.invPanelBody.innerHTML.match(/invp-slot/g) || []).length === 5);

els.tabCloseBtn.click();
check('CLOSE closes menu and relocks pointer', els.tabMenu.style.display === 'none' && pointerLocked);

// ---------- 4. Slot [1] Gravel Pouch Evolution & A/B Mods ----------
console.log('--- Slot [1] Gravel Pouch evolution & mods ---');
prog.level = 1;
syncGravelCapacity(false);
resetGravelPouch();
tk.energy = tkEnergyMax();
invSelect(0, false);
check('Lv 1 Gravel: 4/4 charges, reload ~1.10s, orbit tier 1',
  getGravelPouchState().maxCharges === 4 &&
  Math.abs(tkGravelReloadTime(1) - 1.10) < 0.01 &&
  getGravelPouchState().orbitTier === 1);

setAbilityMod('gravel', 'scatter');
fireGravelShot();
const scatterAlive = gravelState.active.filter(s => s.alive).length;
check('Mod A Scattershot spawns 5-chip fan burst & uses 1 pip',
  scatterAlive === 5 && gravelState.charges === 3);

// Clear active chips and swap freely to Mod B Condensed Slug
resetGravelPouch();
setAbilityMod('gravel', 'slug');
const slugSlot = fireGravelShot();
const slugAlive = gravelState.active.filter(s => s.alive).length;
check('Mod B Condensed Slug spawns 1 high-velocity compressed slug',
  slugAlive === 1 && slugSlot && slugSlot.isSlug && slugSlot.initSpd > tkGravelSpeed(1) * 1.30);

prog.level = 12;
syncGravelCapacity(true);
check('Lv 12 Gravel: 6/6 max pips, faster reload, orbit tier 2',
  getGravelPouchState().maxCharges === 6 &&
  tkGravelReloadTime(12) < tkGravelReloadTime(1) &&
  getGravelPouchState().orbitTier === 2);

prog.level = 18;
check('Lv 18 Gravel: crisp high-RPM orbit tier 3 & faster reload',
  getGravelPouchState().orbitTier === 3 &&
  tkGravelReloadTime(21) < tkGravelReloadTime(12));

// ---------- 5. Slot [2] Debris Shield (Lv 7, 0 CANNON bodies, Wide Guard + Deflect) ----------
console.log('--- Slot [2] Debris Shield ---');
check('Debris Shield + Gravel add 0 CANNON bodies', bodiesAfterTk === bodiesBeforeTk);
check('Debris Shield uses single InstancedMesh (28 shards)',
  !!debrisShieldState.mesh && debrisShieldState.mesh.count === 28);

prog.level = 6;
invSelect(1, true);
check('Lv 6: Slot [2] Debris Shield cannot equip yet', !invIsShieldEquipped() && !debrisShieldState.equipped);

prog.level = 7;
tk.energy = tkEnergyMax();
invSelect(1, true);
for (let i = 0; i < 20; i++) updateDebrisShield(1 / 60, i / 60);
check('Lv 7: Slot [2] equips & snaps shield open',
  invIsShieldEquipped() && debrisShieldState.active && debrisShieldState.openW > 0.9);

// Wide Guard absorbs incoming enemy gunfire at wide angle (e.g. 60 deg off-center)
setAbilityMod('shield', 'wide');
const eBeforeWide = tk.energy;
const wideShot = {
  mesh: new THREE.Mesh(),
  x: 1.0, y: 2.85, z: -0.65, // ~57 deg off -Z forward
  vx: -20, vy: 0, vz: 13,
  dmg: 10, life: 1.0, ox: 8, oz: -6, shooter: null, reflected: false,
};
const wideRes = debrisShieldInterceptShot(wideShot, player.pos);
check('Mod A Wide Guard absorbs 57° front-angle bullet & drains shield energy',
  wideRes === 'absorbed' && tk.energy < eBeforeWide);

// Mod B Deflect rejects wide 60° angle (narrower ±48° arc) but reflects front bullet back into shooter!
setAbilityMod('shield', 'deflect');
const offAngleShot = {
  mesh: new THREE.Mesh(),
  x: 1.05, y: 2.85, z: -0.50, // ~64° off -Z
  vx: -20, vy: 0, vz: 10,
  dmg: 10, life: 1.0, ox: 8, oz: -4, shooter: null, reflected: false,
};
check('Mod B Deflect narrower cone ignores 64° side angle',
  debrisShieldInterceptShot(offAngleShot, player.pos) === false);

// Spawn synthetic enemy shooter directly ahead at z = -8
const fakeEnemy = {
  dead: false, hp: 80, maxHp: 80, radius: 0.55,
  body: { position: new CANNON.Vec3(0, 2.7, -8), velocity: new CANNON.Vec3() },
  mesh: new THREE.Group(), stats: { hp: 80, gun: { dmg: 10, speed: 30, range: 40, spread: 0 } },
};
enemies.push(fakeEnemy);
let enemyHitDmg = 0;
const origDamageEnemy = typeof damageEnemy === 'function' ? damageEnemy : null;
damageEnemy = (e, dmg) => { if (e === fakeEnemy) { enemyHitDmg += dmg; e.hp -= dmg; } };

const frontShotMesh = new THREE.Mesh();
scene.add(frontShotMesh);
const frontShot = {
  mesh: frontShotMesh,
  x: 0, y: 2.85, z: -1.1,
  vx: 0, vy: 0, vz: 30, // heading straight toward player at z=0
  dmg: 10, life: 1.5, ox: 0, oz: -8, shooter: fakeEnemy, reflected: false,
};
shots.push(frontShot);
const hpPlayerBefore = player.hp;
for (let step = 0; step < 40; step++) {
  updateShots(1 / 60, player.pos);
}
check('Mod B Deflect reflects bullet back to damage enemy shooter with 0 player dmg',
  debrisShieldState.reflectedCount >= 1 && enemyHitDmg >= 18 && player.hp === hpPlayerBefore);
if (origDamageEnemy) damageEnemy = origDamageEnemy;

// Unequipping disperses shards cleanly
invUnequipShield();
check('Unequipping triggers disperse animation', debrisShieldState.dispersing === true && !debrisShieldState.active);
for (let i = 0; i < 40; i++) updateDebrisShield(1 / 60, i / 60);
check('After disperse completes, shield hides cleanly', !debrisShieldState.dispersing && debrisShieldState.openW === 0);

console.log(`\nSKILLS & HOTBAR: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

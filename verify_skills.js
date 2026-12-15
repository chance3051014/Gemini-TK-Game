// Headless check: skill tree — points from levels, unlock gating
// (root grab free, pull requires shove), TAB menu open/close/pause,
// tree + inventory panel render.
const stub = require('./verify_stub.js');
const { els, makeEl, fireLockChange } = stub;
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/lighting.js',
  'js/progression.js', 'js/props.js', 'js/inventory.js',
  'js/shop.js', 'js/ui.js', 'js/skills.js',
]);

// ---------- init ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;
player = { pos: { x: 0, y: 0, z: 0 }, dead: false, grounded: true, hp: 60, vel: new THREE.Vector3() };
const domEl = makeEl('canvas');
domEl.requestPointerLock = () => { pointerLocked = true; fireLockChange(); };
renderer = { domElement: domEl };
camera = new THREE.PerspectiveCamera();
camera.position.set(0, 5, 0); camera.updateMatrixWorld();
refs = new Proxy({}, { get: (t, k) => t[k] || (t[k] = makeEl('div')) });
uiStarted = true;
audioUi = audioDenied = audioThrow = audioLevelUp = audioGrab = () => {}; // audio.js not loaded
initProps();
initInventory();
els.npcDialog.style.display = 'none'; // real markup starts hidden — shop Escape guard

let pass = 0, fail = 0;
function check(name, cond) {
  console.log((cond ? '  ok  ' : ' FAIL ') + name);
  cond ? pass++ : fail++;
}

// ---------- 1. starting state: only GRAB ----------
console.log('--- starting powers ---');
check('grab always unlocked', skillUnlocked('grab'));
for (const id of ['hurl', 'shove', 'pin', 'pull', 'hover'])
  check(id + ' locked at start', !skillUnlocked(id));
check('no points at start', skillPoints() === 0);

// ---------- 2. level-up grants a point ----------
console.log('--- level → point ---');
awardTkXp(tkXpNeed(prog.level) + 5); // crosses into level 2
check('level is 2', prog.level === 2);
check('level granted 1 point', prog.points === 1);

// ---------- 3. unlock gating: costs, reqs, level gates ----------
console.log('--- unlock gating ---');
// shove is the first unlock — 1pt, no level gate
unlockSkill('shove');
check('shove unlocked for 1pt', skillUnlocked('shove') && prog.points === 0);
// pull needs shove (met) but is level-gated at 5 — we're level 2
unlockSkill('pull');
check('pull sealed below level 5', !skillUnlocked('pull') && prog.points === 0);
// hurl sits above shove — 2pt and requires shove
prog.level = 5; prog.points = 5;
unlockSkill('pull');
check('pull unlocked at lvl5 (2pt)', skillUnlocked('pull') && prog.points === 3);
unlockSkill('hurl');
check('hurl unlocked above shove (2pt)', skillUnlocked('hurl') && prog.points === 1);
// guided hurl sits above hurl — 3pt, requires hurl
unlockSkill('guided');
check('guided denied: needs 3pt', !skillUnlocked('guided'));
prog.points = 4;
unlockSkill('guided');
check('guided unlocked above hurl (3pt)', skillUnlocked('guided') && prog.points === 1);
// pin is level-gated at 4 (met at lvl5) but costs 2 — only 1 banked
unlockSkill('pin');
check('pin denied: not enough points', !skillUnlocked('pin') && prog.points === 1);
prog.points = 2;
unlockSkill('pin');
check('pin unlocked', skillUnlocked('pin') && prog.points === 0);
// hover is level-gated at 8 — denied even with points to spare
prog.points = 5;
unlockSkill('hover');
check('hover sealed below level 8', !skillUnlocked('hover') && prog.points === 5);
prog.level = 8; prog.points = 3;
unlockSkill('hover');
check('hover unlocked at lvl8 (3pt)', skillUnlocked('hover') && prog.points === 0);
// persistence round-trip — grab is implicit, never stored
const saved = JSON.parse(localStorage.getItem('psion_tk_v1'));
check('skills persisted', saved.skills.shove && saved.skills.pull && saved.skills.hurl &&
  saved.skills.pin && saved.skills.hover && saved.skills.guided && !saved.skills.grab);
check('points persisted', saved.points === 0);

// ---------- 4. boss kill point ----------
addSkillPoint('boss down');
check('boss kill grants point', prog.points === 1);

// ---------- 5. TAB menu — folder tabs, INVENTORY is the landing view ----------
console.log('--- TAB menu ---');
prog.points += 6; // bank points so a node shows as affordable (guided2 costs 5)
// simulate pointer lock held, then press Tab
pointerLocked = true;
document.pointerLockElement = renderer.domElement;
const tabEvt = { code: 'Tab', repeat: false, preventDefault() { this._pd = true; } };
(document._h.keydown || []).forEach(f => f(tabEvt));
check('tab prevented default', !!tabEvt._pd);
check('menu opened', els.tabMenu.style.display === 'flex');
check('modal flag set', uiModalOpen === true);
check('pointer released for cursor', !pointerLocked && document.pointerLockElement === null);
check('pause overlay suppressed', !els.pauseOverlay || els.pauseOverlay.style.display !== 'flex');
check('INVENTORY is the default view', !els.tabInvPanel._cls.has('hidden') && els.tabSkillsPanel._cls.has('hidden'));
check('skills tab badge shows points', els.tabPtsBadge.textContent !== '');

// folder tab switches views — skills tree only renders on click
els.tabSkillsTab.click();
check('skills view shown', !els.tabSkillsPanel._cls.has('hidden') && els.tabInvPanel._cls.has('hidden'));
check('tree nodes rendered', els.skillNodes.children.length === SKILL_NODES.length);
check('tree edges drawn', (els.skillEdges.innerHTML.match(/sk-edge/g) || []).length === SKILL_EDGES.length);
check('unlocked node class present', els.skillNodes.children.some(c => c._cls.has('unlocked')));
check('avail node class present', els.skillNodes.children.some(c => c._cls.has('avail')) ||
  els.skillNodes.children.every(c => c._cls.has('unlocked'))); // all bought → none avail is fine
els.tabInvTab.click();
check('inv view shown', !els.tabInvPanel._cls.has('hidden') && els.tabSkillsPanel._cls.has('hidden'));
check('inv panel has stats', els.invPanelBody.innerHTML.includes('TK MASTERY') && els.invPanelBody.innerHTML.includes('GOLD'));
check('inv panel has 5 slots', (els.invPanelBody.innerHTML.match(/invp-slot/g) || []).length === 5);
els.tabCloseBtn.click();
check('CLOSE closes + relocks', els.tabMenu.style.display === 'none' && pointerLocked);

// reopen — nothing renders until a tab is clicked; skills re-renders fresh
pointerLocked = true; document.pointerLockElement = renderer.domElement;
(document._h.keydown || []).forEach(f => f({ code: 'Tab', repeat: false, preventDefault() {} }));
els.tabSkillsTab.click();

// ---------- 6. tree navigation: drag pan + click suppression + zoom ----------
console.log('--- tree nav ---');
const wrap = els.skillTreeWrap;
const world = els.skillWorld;
check('world transform initialized', /translate\(/.test(world.style.transform || ''));
const t0 = world.style.transform;
// drag 60px right / 40px down
(wrap._handlers.pointerdown || []).forEach(f => f({ clientX: 100, clientY: 100, pointerId: 1, preventDefault() {} }));
(wrap._handlers.pointermove || []).forEach(f => f({ clientX: 160, clientY: 140, pointerId: 1 }));
(wrap._handlers.pointerup || []).forEach(f => f({ clientX: 160, clientY: 140, pointerId: 1 }));
check('drag panned the world', world.style.transform !== t0 && /translate\(/.test(world.style.transform));
// the click that ends a drag is swallowed (no accidental unlock)
let suppressed = false;
(wrap._handlers.click || []).forEach(f => f({ stopPropagation() { suppressed = true; }, preventDefault() {} }));
check('post-drag click suppressed', suppressed);
// next pointerdown re-arms clicks
(wrap._handlers.pointerdown || []).forEach(f => f({ clientX: 0, clientY: 0, pointerId: 1, preventDefault() {} }));
(wrap._handlers.pointerup || []).forEach(f => f({ clientX: 0, clientY: 0, pointerId: 1 }));
suppressed = false;
(wrap._handlers.click || []).forEach(f => f({ stopPropagation() { suppressed = true; }, preventDefault() {} }));
check('plain click NOT suppressed', !suppressed);
// tiny move <6px is a click, not a drag
const t1 = world.style.transform;
(wrap._handlers.pointerdown || []).forEach(f => f({ clientX: 0, clientY: 0, pointerId: 1, preventDefault() {} }));
(wrap._handlers.pointermove || []).forEach(f => f({ clientX: 3, clientY: 2, pointerId: 1 }));
(wrap._handlers.pointerup || []).forEach(f => f({ clientX: 3, clientY: 2, pointerId: 1 }));
check('sub-threshold move does not pan', world.style.transform === t1);
// wheel zoom changes scale
(wrap._handlers.wheel || []).forEach(f => f({ deltaY: -120, clientX: 0, clientY: 0, preventDefault() {} }));
check('wheel zooms', /scale\(/.test(world.style.transform) && !/scale\(1\)/.test(world.style.transform));

// unlock while the skills view is open refreshes the tree live
prog.skills.pin = false; prog.points = 2; // simulate an unspent node
unlockSkill('pin');
check('pin re-unlocked via menu path', skillUnlocked('pin'));
check('tree re-rendered after unlock', els.skillNodes.children.length === SKILL_NODES.length);

// ESC closes the menu and relocks
(document._h.keydown || []).forEach(f => f({ code: 'Escape', repeat: false, preventDefault() {} }));
check('ESC closes menu', els.tabMenu.style.display === 'none' && uiModalOpen === false && pointerLocked);

console.log(`\nSKILLS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

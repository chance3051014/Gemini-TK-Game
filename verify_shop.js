// Headless check: smith E-interact → bubble → pendingDialog → npcDialog
// opens (pointer unlock suppressed pause) → TRADE → buy deducts gold + XP.
const stub = require('./verify_stub.js');
const { els, makeEl, fireLockChange } = stub;
stub.installDom();
stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/noise.js', 'js/world.js', 'js/lighting.js',
  'js/progression.js', 'js/props.js', 'js/inventory.js',
  'js/settlement.js', 'js/shop.js', 'js/ui.js',
]);

// ---------- init ----------
scene = new THREE.Scene();
PHYS_WORLD = new CANNON.World();
PHYS_WORLD.gravity.set(0, -9.82, 0);
STATIC_AABBS.length = 0;
player = { pos: { x: 0, y: 0, z: 0 }, dead: false, grounded: true, hp: 60 };
const domEl = makeEl('canvas');
domEl.requestPointerLock = () => { pointerLocked = true; fireLockChange(); };
renderer = { domElement: domEl };
camera = new THREE.PerspectiveCamera();
uiSetInteract = () => {};
// minimal ui.js deps it touches at load: refs filled by initUI — skip initUI,
// uiSetLock uses refs.* — stub the fields it needs
refs = new Proxy({}, { get: (t, k) => t[k] || (t[k] = makeEl('div')) });
uiStarted = true;

buildTown();
buildNpcs();
initProps();
initInventory();
audioUi = audioDenied = audioThrow = () => {}; // audio.js not loaded
// village removed — inject a synthetic smith to exercise the shop path
buildNpc({ x: 200, z: 500, shirt: 0x555555, hat: 0x333333, smith: true });
const smith = npcs.find(n => n.smith);
console.log('smith npc:', !!smith, 'at', smith && smith.gx, smith && smith.gz);

// ---------- simulate: E on smith ----------
// emulate the E-handler branch directly (interactNpc path)
smith.bubbleT = 0; smith.pendingDialog = null;
bubbleText(smith, 'Forge is lit — mind the coals. Need anything tempered?', 3.2);
smith.pendingDialog = 'shop';
console.log('bubble text set, bubbleT =', smith.bubbleT.toFixed(2));

// player stands next to smith so the distance gate passes
player.pos.x = smith.gx + 1.5; player.pos.z = smith.gz;

// run updateSettlement until the bubble expires
let opened = false;
for (let i = 0; i < 400 && !opened; i++) {
  updateSettlement(1 / 60, i / 60);
  opened = els.npcDialog && els.npcDialog.style.display === 'flex';
}
console.log('dialog opened after bubble:', opened, '| modal flag:', uiModalOpen);
if (!opened) { console.log('FAIL: dialog never opened'); process.exit(1); }
console.log('dialog name:', els.npcDialogName.textContent, '| line:', els.npcDialogLine.textContent);
console.log('pointer unlocked for cursor:', !pointerLocked);

// pause overlay must NOT be showing while modal is open
console.log('pause overlay display:', els.pauseOverlay ? els.pauseOverlay.style.display : '(no ref)');

// ---------- TRADE → shop view ----------
els.npcShopBtn.click();
console.log('shop body visible:', !els.shopBody._cls.has('hidden'), '| btns hidden:', els.npcDialogBtns._cls.has('hidden'));
console.log('wallet:', els.shopWallet.textContent);
console.log('shop rows rendered:', els.shopList.children.length);

// ---------- buy: give gold, click first buy (wood knife, 2g) ----------
addGold(10);
renderShopStock();
const buyBtn = els.shopList.children[0]._qs['.shop-buy'];
const goldBefore = gold();
buyBtn.click();
console.log(`bought wood knife: gold ${goldBefore}→${gold()}`);
const s0 = inv.slots[inv.active];
console.log('active slot:', s0 && s0.type, 'count', s0 && s0.count, '| held prop:', inv.heldProp && inv.heldProp.type);

// ---------- stacking cap: 12 more wood knives → 10 max in one slot ----------
camera.position.set(0, 5, 0); camera.updateMatrixWorld();
for (let i = 0; i < 12; i++) addToInventory('knife_wood');
const stacks = inv.slots.filter(s => s && s.type === 'knife_wood');
console.log('wood knife stacks:', stacks.map(s => s.count).join('+'), '(expect 10+3)');
console.log('held prop visible in hand:', !!inv.heldProp, inv.heldProp && inv.heldProp.type);

// ---------- throw speed per type ----------
function throwSpeedOf(type) {
  inv.slots.fill(null); inv.active = 0;
  addToInventory(type);
  const rec = inv.heldProp;
  if (!rec) return null;
  invThrow();
  const v = rec.body.velocity;
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}
// camera looks along -z horizontally for a clean read
camera.position.set(0, 5, 0); camera.rotation.set(0, 0, 0); camera.updateMatrixWorld();
for (const t of ['stone', 'knife_wood', 'knife_stone', 'knife_iron']) {
  const sp = throwSpeedOf(t === 'stone' ? 'stone' : t);
  const expect = (PROP_TYPES[t] && PROP_TYPES[t].throwSpeed) || INV_THROW_SPEED;
  console.log(`throw ${t}: ${sp ? sp.toFixed(1) : 'n/a'} m/s (type speed ${expect})`);
}

// ---------- close → relock ----------
els.shopCloseBtn.click();
console.log('dialog closed:', els.npcDialog.style.display === 'none', '| relocked:', pointerLocked);

console.log('\nSHOP FLOW: ALL CHECKS DONE');

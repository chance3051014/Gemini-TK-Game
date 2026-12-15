// ============================================================
// inventory.js — 5-slot hotbar, parallel to TK (off-hand).
// E collects small world props into a slot; 1–5 selects the
// active slot whose item is held in the off-hand; F throws it
// back into the world as a real physics prop.
// ============================================================

const INV_SIZE = 5;
const INV_REACH = 3.6;
const INV_THROW_SPEED = 17;
// hand-held sized things only — big masonry stays TK-only.
// knives aren't world loot but ARE re-collectable after being thrown.
const INV_TYPES = { stone: 1, leaf: 1, plank: 1, branch: 1, crate: 1,
  knife_wood: 1, knife_stone: 1, knife_iron: 1 };

const inv = {
  slots: [],        // { type, scale, count } | null
  active: 0,
  heldProp: null,   // live prop rec currently in the off-hand
  bobT: 0,
};
const invSlotEls = [];

const _invRay = new THREE.Raycaster();
const _invO = new THREE.Vector3(), _invD = new THREE.Vector3();
const _invP = new THREE.Vector3();
const _invQ = new THREE.Quaternion();
const _invE = new THREE.Euler();

function initInventory() {
  inv.slots = new Array(INV_SIZE).fill(null);
  inv.active = 0;
  inv.heldProp = null;

  const bar = document.getElementById('hotbar');
  for (let i = 0; i < INV_SIZE; i++) {
    const el = document.createElement('div');
    el.className = 'inv-slot';
    el.innerHTML = '<span class="inv-key">' + (i + 1) + '</span>' +
      '<span class="inv-name"></span>' +
      '<span class="inv-count"></span>';
    bar.appendChild(el);
    invSlotEls.push(el);
  }

  document.addEventListener('keydown', (e) => {
    if (document.pointerLockElement !== renderer.domElement || player.dead) return;
    if (e.repeat) return;
    const m = /^Digit([1-5])$/.exec(e.code);
    if (m) { invSelect(parseInt(m[1], 10) - 1); audioUi(); return; }
    if (e.code === 'KeyF') { invThrow(); }
  });
  uiRefreshHotbar();
}

// ---------- collect (E) ----------
// Returns true when something was picked up — settlement.js calls
// this BEFORE its door/NPC check so loot wins the keypress.
function tryInventoryCollect() {
  if (player.dead || !propHitMeshes) return false;
  camera.getWorldPosition(_invO);
  camera.getWorldDirection(_invD);
  _invRay.set(_invO, _invD);
  _invRay.far = INV_REACH;
  const hits = _invRay.intersectObjects(propHitMeshes(), false);
  for (const h of hits) {
    if (h.distance > INV_REACH) continue;
    const rec = propFromHit(h.object, h.instanceId);
    if (!rec || rec.dead || !INV_TYPES[rec.type]) continue;
    if (rec === inv.heldProp) continue;                          // already in hand
    if (tk.held && tk.held.kind === 'prop' && tk.held.rec === rec) continue; // TK-held
    addToInventory(rec.type, rec.scale || 1, rec.mass);
    removeProp(rec);
    uiToast('COLLECTED', PROP_TYPES[rec.type].name);
    audioUi();
    return true;
  }
  return false;
}

function stackMaxFor(type) {
  return (PROP_TYPES[type] && PROP_TYPES[type].stackMax) || Infinity;
}
// can this type go into the hotbar right now? (shop checks before charging)
function inventoryHasRoom(type) {
  const max = stackMaxFor(type);
  if (inv.slots.some(s => !s)) return true;
  return inv.slots.some(s => s && s.type === type && s.count < max);
}

function addToInventory(type, scale, mass) {
  const max = stackMaxFor(type);
  let i = inv.active;
  const cur = inv.slots[i];
  if (cur && cur.type === type && cur.count < max) cur.count++;
  else {
    i = inv.slots.findIndex(s => !s);
    if (i < 0) { // full — merge into any stack of this type with room
      i = inv.slots.findIndex(s => s && s.type === type && s.count < max);
      if (i < 0) { uiToast('INVENTORY FULL', ''); audioDenied(); return false; }
      inv.slots[i].count++;
    } else {
      inv.slots[i] = { type, scale: scale || 1, mass: mass || PROP_TYPES[type].mass, count: 1 };
    }
  }
  invSelect(i); // immediately hold what you picked up
  return true;
}

// ---------- slots / held prop ----------
function invSelect(i) {
  if (i < 0 || i >= INV_SIZE) return;
  inv.active = i;
  clearHeldProp();
  const s = inv.slots[i];
  if (s && s.count > 0) spawnHeldProp(s);
  uiRefreshHotbar();
}

function clearHeldProp() {
  if (!inv.heldProp) return;
  const b = inv.heldProp.body;
  b.collisionFilterMask = inv.heldProp.__mask;
  removeProp(inv.heldProp);
  inv.heldProp = null;
}

function spawnHeldProp(s) {
  camera.getWorldPosition(_invO);
  camera.getWorldDirection(_invD);
  const px = _invO.x + _invD.x, pz = _invO.z + _invD.z;
  const rec = createProp(s.type, px, pz, heightAt(px, pz),
    makeRng((Math.random() * 1e9) | 0),
    { scale: s.scale, mass: s.mass });
  if (!rec) { uiToast('HANDS FULL', 'prop pool exhausted'); audioDenied(); return; }
  const b = rec.body;
  b.type = CANNON.Body.KINEMATIC;
  rec.__mask = b.collisionFilterMask;
  b.collisionFilterMask = 0;   // ghost in hand — doesn't shove the world
  b.allowSleep = false;
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  rec.__yaw = (Math.random() * Math.PI * 2);
  inv.heldProp = rec;
}

// TK must never grab the item sitting in your off-hand
function invIsHeldProp(rec) { return !!(inv.heldProp && inv.heldProp === rec); }

// ---------- throw (F) ----------
function invThrow() {
  const rec = inv.heldProp;
  const s = inv.slots[inv.active];
  if (!rec || !s || s.count <= 0) return;
  s.count--;
  const b = rec.body;
  b.type = CANNON.Body.DYNAMIC;
  b.collisionFilterMask = rec.__mask;
  b.allowSleep = true;
  b.wakeUp();
  camera.getWorldPosition(_invO);
  camera.getWorldDirection(_invD);
  // per-type speed — blades outrun the 17 m/s rock toss; release point is
  // nudged along the throw line so the prop clears the player capsule even
  // when aiming steeply down into your own feet
  const sp = (PROP_TYPES[s.type] && PROP_TYPES[s.type].throwSpeed) || INV_THROW_SPEED;
  b.position.set(
    b.position.x + _invD.x * 0.45,
    b.position.y + _invD.y * 0.45 + 0.18,
    b.position.z + _invD.z * 0.45);
  b.velocity.set(_invD.x * sp, _invD.y * sp + 2.4, _invD.z * sp);
  b.__tkThrowT = typeof nowSec === 'function' ? nowSec() : performance.now() / 1000;
  b.angularVelocity.set(
    (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
  audioThrow(sp);
  inv.heldProp = null;
  if (s.count <= 0) inv.slots[inv.active] = null;
  else spawnHeldProp(s); // next one from the stack jumps into your hand
  uiRefreshHotbar();
}

// ---------- per-frame ----------
function updateInventory(dt) {
  const rec = inv.heldProp;
  if (!rec) return;
  if (rec.dead) { inv.heldProp = null; uiRefreshHotbar(); return; }
  inv.bobT += dt;
  // hold point: lower-right of view, gentle bob
  camera.getWorldPosition(_invO);
  _invP.set(0.38, -0.34, -0.85).applyMatrix4(camera.matrixWorld);
  _invP.y += Math.sin(inv.bobT * 2.1) * 0.015;
  const b = rec.body;
  b.position.set(_invP.x, _invP.y, _invP.z);
  _invQ.setFromEuler(_invE.set(
    0.18 + Math.sin(inv.bobT * 1.6) * 0.06,
    rec.__yaw || 0,
    Math.sin(inv.bobT * 1.3) * 0.05));
  b.quaternion.copy(_invQ);
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  writeInstanceMatrix(rec);
}

// ---------- ui ----------
function uiRefreshHotbar() {
  for (let i = 0; i < INV_SIZE; i++) {
    const el = invSlotEls[i], s = inv.slots[i];
    el.classList.toggle('active', i === inv.active && !!s);
    el.classList.toggle('empty', !s);
    el.querySelector('.inv-name').textContent = s ? PROP_TYPES[s.type].name : '';
    el.querySelector('.inv-count').textContent = s && s.count > 1 ? '×' + s.count : '';
  }
}

function inventoryReset() {
  clearHeldProp();
  inv.slots.fill(null);
  inv.active = 0;
  uiRefreshHotbar();
}

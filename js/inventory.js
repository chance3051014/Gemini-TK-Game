// ============================================================
// inventory.js — 6-slot hotbar:
//   [1] Gravel Pouch (scatter/slug variants)
//   [2] Debris Shield (unlocks at TK Lv 7)
//   [3] Debris Ball (unlocks at TK Lv 18)
//   [4] Mass Pin Ultimate (unlocks at TK Lv 28)
//   [5] Sidearm (LMB fire, V close-range bash)
//   [6] Sledgehammer (LMB swing, RMB overhead slam)
// ============================================================

const INV_SIZE = 6;
const INV_REACH = 3.6;
const INV_THROW_SPEED = 17;
const INV_PICKUP_SLOTS = []; // Pickup slot retired — slot [5] is the sidearm

// hand-held sized things only — big masonry stays TK-only.
// knives aren't world loot but ARE re-collectable after being thrown.
const INV_TYPES = { stone: 1, leaf: 1, plank: 1, branch: 1, crate: 1,
  knife_wood: 1, knife_stone: 1, knife_iron: 1 };

const inv = {
  slots: [],                 // index 0 Gravel, index 1 Debris Shield, index 2 Debris Ball, index 3 reserved Mass Pin; 4 = { type, scale, count } | null
  active: 0,
  gravelEquipped: false,     // true when Slot [1] Gravel Pouch is actively equipped
  shieldEquipped: false,     // true when Slot [2] Debris Shield is actively equipped
  debrisBallEquipped: false, // true when Slot [3] Accumulating Debris Ball is actively equipped
  heldProp: null,            // live prop rec currently in the off-hand
  bobT: 0,
};
const invSlotEls = [];

const _invRay = new THREE.Raycaster();
const _invO = new THREE.Vector3(), _invD = new THREE.Vector3();
const _invP = new THREE.Vector3();
const _invQ = new THREE.Quaternion();
const _invE = new THREE.Euler();

function invIsGravelEquipped() {
  return !!inv.gravelEquipped;
}

function invUnequipGravel() {
  if (!inv.gravelEquipped) return;
  inv.gravelEquipped = false;
  uiRefreshHotbar();
}

function invIsShieldEquipped() {
  return !!inv.shieldEquipped;
}

function invUnequipShield() {
  if (!inv.shieldEquipped) return;
  inv.shieldEquipped = false;
  if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
  uiRefreshHotbar();
}

function invIsDebrisBallEquipped() {
  return !!inv.debrisBallEquipped;
}

function invUnequipDebrisBall() {
  if (!inv.debrisBallEquipped) return;
  inv.debrisBallEquipped = false;
  if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
  uiRefreshHotbar();
}

function _buildGravelPipsHtml(maxCount) {
  let out = '';
  for (let i = 0; i < maxCount; i++) out += '<i class="gp filled"></i>';
  return out;
}

function initInventory() {
  inv.slots = new Array(INV_SIZE).fill(null);
  inv.active = 0;
  inv.gravelEquipped = false;
  inv.shieldEquipped = false;
  inv.debrisBallEquipped = false;
  inv.heldProp = null;

  const bar = document.getElementById('hotbar');
  if (bar) bar.innerHTML = '';
  invSlotEls.length = 0;
  const maxC = typeof tkGravelMaxCharges === 'function' ? tkGravelMaxCharges() : 4;
  for (let i = 0; i < INV_SIZE; i++) {
    const el = document.createElement('div');
    if (i === 0) {
      el.className = 'inv-slot gravel-slot';
      el.innerHTML = '<span class="inv-key">1</span>' +
        '<span class="inv-count">' + maxC + '/' + maxC + '</span>' +
        '<span class="gravel-pips">' + _buildGravelPipsHtml(maxC) + '</span>' +
        '<span class="gravel-reload-bar"><i class="gravel-reload-fill"></i></span>' +
        '<span class="inv-name">GRAVEL</span>';
    } else if (i === 1) {
      el.className = 'inv-slot shield-slot';
      el.innerHTML = '<span class="inv-key">2</span>' +
        '<span class="inv-count">LV 7</span>' +
        '<span class="shield-bar"><i class="shield-fill"></i></span>' +
        '<span class="inv-name">SHIELD</span>';
    } else if (i === 2) {
      el.className = 'inv-slot ball-slot';
      el.innerHTML = '<span class="inv-key">3</span>' +
        '<span class="inv-count">LV 18</span>' +
        '<span class="ball-bar"><i class="ball-fill"></i></span>' +
        '<span class="inv-name">BALL</span>';
    } else if (i === 3) {
      el.className = 'inv-slot masspin-slot locked empty';
      el.innerHTML = '<span class="inv-key">4</span>' +
        '<span class="inv-count">LV 28</span>' +
        '<span class="masspin-bar"><i class="masspin-fill"></i></span>' +
        '<span class="inv-name">MASS PIN</span>';
    } else if (i === 4) {
      el.className = 'inv-slot gun-slot';
      el.innerHTML = '<span class="inv-key">5</span>' +
        '<span class="inv-count">V BASH</span>' +
        '<span class="inv-name">SIDEARM</span>';
    } else {
      el.className = 'inv-slot sledge-slot';
      el.innerHTML = '<span class="inv-key">6</span>' +
        '<span class="inv-count">LMB/RMB</span>' +
        '<span class="inv-name">SLEDGE</span>';
    }
    if (bar) bar.appendChild(el);
    invSlotEls.push(el);
  }

  document.addEventListener('keydown', (e) => {
    if (document.pointerLockElement !== renderer.domElement || player.dead) return;
    if (typeof playerControlActive === 'function' && !playerControlActive()) return;
    if (e.repeat) return;
    const m = /^Digit([1-6])$/.exec(e.code);
    if (m) {
      const idx = parseInt(m[1], 10) - 1;
      if (idx === 0) {
        invSelect(0, true);
        audioUi();
      } else if (idx === 1) {
        invSelect(1, true);
      } else if (idx === 2) {
        invSelect(2, true);
      } else if (idx === 3) {
        if (typeof tryToggleMassPin === 'function') tryToggleMassPin();
        else if (typeof denySkill === 'function') denySkill('massPin');
        else audioDenied();
      } else if (idx === 4) {
        invSelect(4, true);
        audioUi();
      } else if (idx === 5) {
        invSelect(5, true);
        audioUi();
      } else {
        invSelect(idx, false);
        audioUi();
      }
      return;
    }
    if (e.code === 'KeyF') {
      if (inv.gravelEquipped || (inv.active === 0 && !inv.heldProp && !inv.shieldEquipped && !inv.debrisBallEquipped)) {
        if (typeof fireGravelShot === 'function') fireGravelShot();
      } else if (inv.shieldEquipped) {
        invUnequipShield();
        audioUi();
      } else if (inv.debrisBallEquipped) {
        if (typeof isDebrisBallCharging === 'function' && isDebrisBallCharging()) {
          if (typeof releaseDebrisBall === 'function') releaseDebrisBall();
        } else {
          invUnequipDebrisBall();
          audioUi();
        }
      } else {
        invThrow();
      }
    }
  });
  uiRefreshHotbar();
}

// ---------- collect (retired — slot [5] is now the sidearm) ----------
function tryInventoryCollect() {
  return false;
}

function stackMaxFor(type) {
  return (PROP_TYPES[type] && PROP_TYPES[type].stackMax) || Infinity;
}

// Can this type go into the pickup hotbar slots ([3] and [5])?
function inventoryHasRoom(type) {
  const max = stackMaxFor(type);
  for (let k = 0; k < INV_PICKUP_SLOTS.length; k++) {
    const s = inv.slots[INV_PICKUP_SLOTS[k]];
    if (!s || (s.type === type && s.count < max)) return true;
  }
  return false;
}

function addToInventory() {
  return false;
}

// ---------- slots / held prop ----------
function invSelect(i, toggleAbility) {
  if (i < 0 || i >= INV_SIZE) return;
  if (i === 3) {
    if (typeof tryToggleMassPin === 'function') tryToggleMassPin();
    else if (typeof denySkill === 'function') denySkill('massPin');
    return;
  }
  if (i === 0) {
    inv.active = 0;
    clearHeldProp();
    if (inv.shieldEquipped) {
      inv.shieldEquipped = false;
      if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
    }
    if (inv.debrisBallEquipped) {
      inv.debrisBallEquipped = false;
      if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
    }
    const nextEquip = toggleAbility ? !inv.gravelEquipped : true;
    inv.gravelEquipped = nextEquip;
    if (inv.gravelEquipped && typeof fpEquipWeapon === 'function') {
      fpEquipWeapon('none');
    }
    uiRefreshHotbar();
    return;
  }
  if (i === 1) {
    const unlocked = typeof skillUnlocked === 'function' ? skillUnlocked('shield') : (typeof prog !== 'undefined' && prog.level >= 7);
    if (!unlocked) {
      if (typeof denySkill === 'function') denySkill('shield');
      else if (typeof audioDenied === 'function') audioDenied();
      return;
    }
    inv.active = 1;
    clearHeldProp();
    inv.gravelEquipped = false;
    if (inv.debrisBallEquipped) {
      inv.debrisBallEquipped = false;
      if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
    }
    const nextShield = toggleAbility ? !inv.shieldEquipped : true;
    inv.shieldEquipped = nextShield;
    if (inv.shieldEquipped && typeof fpEquipWeapon === 'function') {
      fpEquipWeapon('none');
    }
    if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(inv.shieldEquipped);
    if (typeof audioUi === 'function') audioUi();
    uiRefreshHotbar();
    return;
  }
  if (i === 2) {
    const unlocked = typeof skillUnlocked === 'function' ? skillUnlocked('debrisBall') : (typeof prog !== 'undefined' && prog.level >= 18);
    if (!unlocked) {
      if (typeof denySkill === 'function') denySkill('debrisBall');
      else if (typeof audioDenied === 'function') audioDenied();
      return;
    }
    inv.active = 2;
    clearHeldProp();
    inv.gravelEquipped = false;
    if (inv.shieldEquipped) {
      inv.shieldEquipped = false;
      if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
    }
    const nextBall = toggleAbility ? !inv.debrisBallEquipped : true;
    inv.debrisBallEquipped = nextBall;
    if (inv.debrisBallEquipped && typeof fpEquipWeapon === 'function') {
      fpEquipWeapon('none');
    }
    if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(inv.debrisBallEquipped);
    if (typeof audioUi === 'function') audioUi();
    uiRefreshHotbar();
    return;
  }
  if (i === 4) {
    inv.active = 4;
    clearHeldProp();
    inv.gravelEquipped = false;
    if (inv.shieldEquipped) {
      inv.shieldEquipped = false;
      if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
    }
    if (inv.debrisBallEquipped) {
      inv.debrisBallEquipped = false;
      if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
    }
    if (typeof fpEquipWeapon === 'function') {
      const isGun = (typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'gun');
      const next = (toggleAbility && isGun) ? 'none' : 'gun';
      fpEquipWeapon(next);
    }
    uiRefreshHotbar();
    return;
  }
  if (i === 5) {
    inv.active = 5;
    clearHeldProp();
    inv.gravelEquipped = false;
    if (inv.shieldEquipped) {
      inv.shieldEquipped = false;
      if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
    }
    if (inv.debrisBallEquipped) {
      inv.debrisBallEquipped = false;
      if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
    }
    if (typeof fpEquipWeapon === 'function') {
      const isSledge = (typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'sledge');
      const next = (toggleAbility && isSledge) ? 'none' : 'sledge';
      fpEquipWeapon(next);
    }
    if (typeof HandPoses !== 'undefined' && typeof HandPoses.triggerSlotTransition === 'function') {
      HandPoses.triggerSlotTransition(6);
    }
    uiRefreshHotbar();
    return;
  }
  inv.gravelEquipped = false;
  if (inv.shieldEquipped) {
    inv.shieldEquipped = false;
    if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false);
  }
  if (inv.debrisBallEquipped) {
    inv.debrisBallEquipped = false;
    if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false);
  }
  inv.active = i;
  clearHeldProp();
  uiRefreshHotbar();
}

let _invCycleLastT = 0;
function invCycleHotbar(dir) {
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (now - _invCycleLastT < 80) return;
  _invCycleLastT = now;

  const shieldUnlocked = typeof skillUnlocked === 'function' ? skillUnlocked('shield') : (typeof prog !== 'undefined' && prog.level >= 7);
  const ballUnlocked = typeof skillUnlocked === 'function' ? skillUnlocked('debrisBall') : (typeof prog !== 'undefined' && prog.level >= 18);
  const order = [-1, 0]; // -1 = bare TK hands, 0 = [1] Gravel
  if (shieldUnlocked) order.push(1);
  if (ballUnlocked) order.push(2);
  order.push(4); // [5] Sidearm (slot [4] Mass Pin is instant-trigger ultimate)
  order.push(5); // [6] Sledgehammer

  let cur = -1;
  if (inv.gravelEquipped) cur = 0;
  else if (inv.shieldEquipped) cur = 1;
  else if (inv.debrisBallEquipped) cur = 2;
  else if (typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'gun') cur = 4;
  else if (typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'sledge') cur = 5;

  let idx = order.indexOf(cur);
  if (idx < 0) idx = 0;
  const step = dir < 0 ? -1 : 1;
  const next = order[(idx + step + order.length) % order.length];
  if (next === -1) {
    inv.gravelEquipped = false;
    if (inv.shieldEquipped) { inv.shieldEquipped = false; if (typeof setDebrisShieldEquipped === 'function') setDebrisShieldEquipped(false); }
    if (inv.debrisBallEquipped) { inv.debrisBallEquipped = false; if (typeof setDebrisBallEquipped === 'function') setDebrisBallEquipped(false); }
    if (typeof fpEquipWeapon === 'function') fpEquipWeapon('none');
    clearHeldProp();
    uiRefreshHotbar();
  } else {
    invSelect(next, false);
  }
  if (typeof audioUi === 'function') audioUi();
}
if (typeof window !== 'undefined') window.invCycleHotbar = invCycleHotbar;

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
  b.collisionFilterMask = 0;
  b.allowSleep = false;
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  rec.__yaw = (Math.random() * Math.PI * 2);
  inv.heldProp = rec;
}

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
  const baseSp = (PROP_TYPES[s.type] && PROP_TYPES[s.type].throwSpeed) || INV_THROW_SPEED;
  const scaledSp = typeof tkSmallPropLaunchSpeed === 'function'
    ? Math.max(baseSp, tkSmallPropLaunchSpeed(rec.mass || 1))
    : baseSp;
  b.position.set(
    b.position.x + _invD.x * 0.45,
    b.position.y + _invD.y * 0.45 + 0.18,
    b.position.z + _invD.z * 0.45);
  b.velocity.set(_invD.x * scaledSp, _invD.y * scaledSp + 2.0, _invD.z * scaledSp);
  b.__tkThrowT = typeof nowSec === 'function' ? nowSec() : performance.now() / 1000;
  b.angularVelocity.set(
    (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
  if (typeof registerTkHomingProjectile === 'function') {
    registerTkHomingProjectile(b, rec, rec.mass || 1, _invO, _invD);
  }
  audioThrow(scaledSp);
  inv.heldProp = null;
  if (s.count <= 0) inv.slots[inv.active] = null;
  else spawnHeldProp(s);
  uiRefreshHotbar();
}

// ---------- per-frame ----------
function updateInventory(dt) {
  const rec = inv.heldProp;
  if (!rec) return;
  if (rec.dead) { inv.heldProp = null; uiRefreshHotbar(); return; }
  inv.bobT += dt;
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
  const gs = typeof getGravelPouchState === 'function'
    ? getGravelPouchState()
    : { charges: 4, maxCharges: (typeof tkGravelMaxCharges === 'function' ? tkGravelMaxCharges() : 4), reloading: false, reloadFrac: 0 };
  const gravelMod = typeof tkActiveMod === 'function' ? tkActiveMod('gravel') : 'scatter';
  const shieldMod = typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide';
  const shieldUnlocked = typeof skillUnlocked === 'function' ? skillUnlocked('shield') : (typeof prog !== 'undefined' && prog.level >= 7);
  const sh = typeof getDebrisShieldState === 'function'
    ? getDebrisShieldState()
    : { active: false, energyFrac: 1, broken: false };
  const ballMod = typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst';
  const ballUnlocked = typeof skillUnlocked === 'function' ? skillUnlocked('debrisBall') : (typeof prog !== 'undefined' && prog.level >= 18);
  const db = typeof getDebrisBallState === 'function'
    ? getDebrisBallState()
    : { charging: false, chargeFrac: 0, diameter: 0, mass: 0, mod: ballMod };

  for (let i = 0; i < INV_SIZE; i++) {
    const el = invSlotEls[i];
    if (!el) continue;
    if (i === 0) {
      el.classList.toggle('active', !!inv.gravelEquipped);
      el.classList.toggle('reloading', !!gs.reloading);
      el.classList.remove('empty');
      const cntEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (cntEl) cntEl.textContent = gs.reloading ? 'GATHER' : (gs.charges + '/' + gs.maxCharges);
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      if (nameEl) nameEl.textContent = gravelMod === 'slug' ? 'GRVL·SLUG' : 'GRVL·SCAT';
      const pipsWrap = el.querySelector ? el.querySelector('.gravel-pips') : null;
      if (pipsWrap && pipsWrap.children && pipsWrap.children.length !== gs.maxCharges && typeof document !== 'undefined') {
        pipsWrap.innerHTML = _buildGravelPipsHtml(gs.maxCharges);
      }
      if (pipsWrap) pipsWrap.classList.toggle('six-pips', gs.maxCharges > 4);
      const pips = el.querySelectorAll ? el.querySelectorAll('.gravel-pips .gp') : [];
      for (let p = 0; p < pips.length; p++) {
        pips[p].classList.toggle('filled', !gs.reloading && p < gs.charges);
        pips[p].classList.toggle('reloading', !!gs.reloading);
      }
      const fillEl = el.querySelector ? el.querySelector('.gravel-reload-fill') : null;
      if (fillEl) fillEl.style.width = gs.reloading ? (Math.round(gs.reloadFrac * 100) + '%') : '0%';
      continue;
    }
    if (i === 1) {
      el.classList.toggle('active', !!inv.shieldEquipped && shieldUnlocked);
      el.classList.toggle('locked', !shieldUnlocked);
      el.classList.toggle('empty', !shieldUnlocked);
      el.classList.toggle('broken', !!sh.broken);
      const cntEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (cntEl) cntEl.textContent = !shieldUnlocked ? 'LV 7' : (sh.broken ? 'COOL' : (shieldMod === 'deflect' ? 'DFLT' : 'WIDE'));
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      if (nameEl) nameEl.textContent = 'SHIELD';
      const fillEl = el.querySelector ? el.querySelector('.shield-fill') : null;
      if (fillEl) fillEl.style.width = shieldUnlocked ? (Math.round(Math.max(0, Math.min(1, sh.energyFrac)) * 100) + '%') : '0%';
      continue;
    }
    if (i === 2) {
      el.classList.toggle('active', !!inv.debrisBallEquipped && ballUnlocked);
      el.classList.toggle('locked', !ballUnlocked);
      el.classList.toggle('empty', !ballUnlocked);
      el.classList.toggle('charging', !!db.charging);
      const cntEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (cntEl) {
        if (!ballUnlocked) cntEl.textContent = 'LV 18';
        else if (db.charging) cntEl.textContent = db.diameter.toFixed(1) + 'm';
        else cntEl.textContent = ballMod === 'heavy' ? 'HEVY' : 'BRST';
      }
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      if (nameEl) nameEl.textContent = 'BALL';
      const fillEl = el.querySelector ? el.querySelector('.ball-fill') : null;
      if (fillEl) fillEl.style.width = ballUnlocked && db.charging ? (Math.round(Math.max(0, Math.min(1, db.chargeFrac)) * 100) + '%') : '0%';
      continue;
    }
    if (i === 3) {
      const mp = typeof getMassPinState === 'function'
        ? getMassPinState()
        : { unlocked: false, unlockLevel: 28, active: false, ready: false, remaining: 0, duration: 6, cooldown: 0, maxCooldown: 24 };
      el.classList.toggle('active', !!mp.active);
      el.classList.toggle('locked', !mp.unlocked);
      el.classList.toggle('empty', !mp.unlocked);
      el.classList.toggle('cooling', !!mp.unlocked && !mp.active && mp.cooldown > 0);
      const cntEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (cntEl) {
        if (!mp.unlocked) cntEl.textContent = 'LV ' + mp.unlockLevel;
        else if (mp.active) cntEl.textContent = mp.remaining.toFixed(1) + 's';
        else if (mp.cooldown > 0) cntEl.textContent = Math.ceil(mp.cooldown) + 's';
        else cntEl.textContent = 'RDY';
      }
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      if (nameEl) nameEl.textContent = mp.active ? 'HOLD [4]' : 'MASS PIN';
      const fillEl = el.querySelector ? el.querySelector('.masspin-fill') : null;
      if (fillEl) {
        if (!mp.unlocked) fillEl.style.width = '0%';
        else if (mp.active) fillEl.style.width = Math.round(Math.max(0, Math.min(1, mp.remaining / (mp.duration || 1))) * 100) + '%';
        else if (mp.cooldown > 0) fillEl.style.width = Math.round(Math.max(0, Math.min(1, 1 - mp.cooldown / (mp.maxCooldown || 1))) * 100) + '%';
        else fillEl.style.width = '100%';
      }
      continue;
    }
    if (i === 4) {
      const gunOn = !!(typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'gun');
      el.classList.toggle('active', gunOn);
      el.classList.remove('empty');
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      const countEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (nameEl) nameEl.textContent = 'SIDEARM';
      if (countEl) countEl.textContent = gunOn ? 'V BASH' : 'GUN';
      continue;
    }
    if (i === 5) {
      const sledgeOn = !!(typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.desired === 'sledge');
      el.classList.toggle('active', sledgeOn);
      el.classList.remove('empty');
      const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
      const countEl = el.querySelector ? el.querySelector('.inv-count') : null;
      if (nameEl) nameEl.textContent = 'SLEDGE';
      if (countEl) countEl.textContent = sledgeOn ? 'LMB/RMB' : 'MELEE';
      continue;
    }
    const s = inv.slots[i];
    el.classList.toggle('active', !inv.gravelEquipped && !inv.shieldEquipped && !inv.debrisBallEquipped && i === inv.active && !!s);
    el.classList.toggle('empty', !s);
    const nameEl = el.querySelector ? el.querySelector('.inv-name') : null;
    const countEl = el.querySelector ? el.querySelector('.inv-count') : null;
    if (nameEl) nameEl.textContent = s ? PROP_TYPES[s.type].name : '';
    if (countEl) countEl.textContent = s && s.count > 1 ? '×' + s.count : '';
  }
}

function inventoryReset() {
  clearHeldProp();
  inv.slots.fill(null);
  inv.active = 0;
  inv.gravelEquipped = false;
  inv.shieldEquipped = false;
  inv.debrisBallEquipped = false;
  if (typeof resetGravelPouch === 'function') resetGravelPouch();
  if (typeof resetDebrisShield === 'function') resetDebrisShield();
  if (typeof resetDebrisBall === 'function') resetDebrisBall();
  uiRefreshHotbar();
}

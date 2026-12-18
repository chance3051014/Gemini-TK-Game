// ============================================================
// dmgnums.js — floating damage numbers, DOM overlay. Spawned only
// for enemies (via damageEnemy in enemies.js) — props, player,
// and terrain never produce numbers. Projected from world space
// each frame; pooled by a hard cap, oldest recycled.
// ============================================================

const DMGNUM_MAX = 40;
const dmgNums = [];
const _dmgNumPool = [];
let dmgNumLayer = null;

function initDamageNumbers() {
  dmgNumLayer = document.createElement('div');
  dmgNumLayer.id = 'dmgnums';
  document.body.appendChild(dmgNumLayer);
  for (let i = 0; i < DMGNUM_MAX; i++) {
    const el = document.createElement('div');
    el.className = 'dmgnum';
    el.style.display = 'none';
    dmgNumLayer.appendChild(el);
    _dmgNumPool.push({
      el,
      active: false,
      x: 0, y: 0, z: 0,
      life: 0,
      vy: 1.6,
      drift: 0,
      big: false,
    });
  }
}

function resetDamageNumbers() {
  for (let i = 0; i < _dmgNumPool.length; i++) {
    const slot = _dmgNumPool[i];
    slot.active = false;
    slot.life = 0;
    slot.el.style.display = 'none';
  }
  dmgNums.length = 0;
}

function spawnDamageNumber(x, y, z, amount) {
  if (!dmgNumLayer || !_dmgNumPool.length) return;
  let slot = null;
  for (let i = 0; i < _dmgNumPool.length; i++) {
    if (!_dmgNumPool[i].active) { slot = _dmgNumPool[i]; break; }
  }
  if (!slot) {
    slot = dmgNums.shift();
  }
  const isBig = amount >= 20;
  slot.active = true;
  slot.x = x;
  slot.y = y;
  slot.z = z;
  slot.life = 0.85;
  slot.vy = 1.6;
  slot.drift = (Math.random() - 0.5) * 0.5;
  if (slot.big !== isBig) {
    slot.big = isBig;
    slot.el.className = isBig ? 'dmgnum big' : 'dmgnum';
  }
  slot.el.textContent = String(Math.round(amount));
  slot.el.style.opacity = '1';
  dmgNums.push(slot);
}

const _dnv = new THREE.Vector3();
function updateDamageNumbers(dt) {
  if (!dmgNumLayer || !dmgNums.length) return;
  const w = window.innerWidth, h = window.innerHeight;
  for (let i = dmgNums.length - 1; i >= 0; i--) {
    const n = dmgNums[i];
    n.life -= dt;
    n.y += n.vy * dt;
    n.x += n.drift * dt;
    if (n.life <= 0) {
      n.active = false;
      n.el.style.display = 'none';
      dmgNums.splice(i, 1);
      continue;
    }
    _dnv.set(n.x, n.y, n.z).project(camera);
    if (_dnv.z < -1 || _dnv.z > 1) { n.el.style.display = 'none'; continue; }
    const sx = ((_dnv.x * 0.5 + 0.5) * w) | 0;
    const sy = ((-_dnv.y * 0.5 + 0.5) * h) | 0;
    n.el.style.display = 'block';
    n.el.style.transform = 'translate3d(' + sx + 'px,' + sy + 'px,0) translate(-50%,-100%)';
    n.el.style.opacity = n.life < 0.3 ? (n.life / 0.3).toFixed(2) : '1';
  }
}

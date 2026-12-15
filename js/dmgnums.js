// ============================================================
// dmgnums.js — floating damage numbers, DOM overlay. Spawned only
// for enemies (via damageEnemy in enemies.js) — props, player,
// and terrain never produce numbers. Projected from world space
// each frame; pooled by a hard cap, oldest recycled.
// ============================================================

const DMGNUM_MAX = 40;
const dmgNums = [];
let dmgNumLayer = null;

function initDamageNumbers() {
  dmgNumLayer = document.createElement('div');
  dmgNumLayer.id = 'dmgnums';
  document.body.appendChild(dmgNumLayer);
}

function spawnDamageNumber(x, y, z, amount) {
  if (!dmgNumLayer) return;
  const n = {
    el: document.createElement('div'),
    x, y, z,
    life: 0.85,
    vy: 1.6,
    drift: (Math.random() - 0.5) * 0.5,
  };
  n.el.className = 'dmgnum' + (amount >= 20 ? ' big' : '');
  n.el.textContent = Math.round(amount);
  dmgNumLayer.appendChild(n.el);
  if (dmgNums.length >= DMGNUM_MAX) {
    const old = dmgNums.shift();
    old.el.remove();
  }
  dmgNums.push(n);
}

const _dnv = new THREE.Vector3();
function updateDamageNumbers(dt) {
  if (!dmgNumLayer) return;
  const w = window.innerWidth, h = window.innerHeight;
  for (let i = dmgNums.length - 1; i >= 0; i--) {
    const n = dmgNums[i];
    n.life -= dt;
    n.y += n.vy * dt;
    n.x += n.drift * dt;
    if (n.life <= 0) {
      n.el.remove();
      dmgNums.splice(i, 1);
      continue;
    }
    _dnv.set(n.x, n.y, n.z).project(camera);
    if (_dnv.z > 1) { n.el.style.display = 'none'; continue; }
    n.el.style.display = 'block';
    n.el.style.left = ((_dnv.x * 0.5 + 0.5) * w) + 'px';
    n.el.style.top = ((-_dnv.y * 0.5 + 0.5) * h) + 'px';
    n.el.style.opacity = Math.min(1, n.life / 0.3);
  }
}

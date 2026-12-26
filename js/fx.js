// ============================================================
// fx.js — lightweight particle systems (two THREE.Points pools:
// additive sparks & soft dust) plus burst helpers used by props,
// tk, drones and player.
// ============================================================

const PMAX = 1600;
let _particleTex = null;
function _getParticleTex() {
  if (_particleTex) return _particleTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.32, 'rgba(255, 255, 255, 0.72)');
  g.addColorStop(0.68, 'rgba(255, 255, 255, 0.20)');
  g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  _particleTex = new THREE.CanvasTexture(c);
  _particleTex.needsUpdate = true;
  return _particleTex;
}
function makePool(additive, size, opacity) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(PMAX * 3);
  const col = new Float32Array(PMAX * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size, map: _getParticleTex(), vertexColors: true, transparent: true, opacity,
    depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  return {
    pts, pos, col,
    vel: new Float32Array(PMAX * 3),
    life: new Float32Array(PMAX),
    maxLife: new Float32Array(PMAX),
    grav: new Float32Array(PMAX),
    head: 0,
    dirty: false,
  };
}
let poolAdd, poolSoft;
const _fxCol = new THREE.Color();
const _soundRings = [];
const MAX_SOUND_RINGS = 6;
let _soundRingGeo = null;

function _initSoundRings() {
  if (_soundRings.length || typeof scene === 'undefined' || !scene) return;
  _soundRingGeo = new THREE.RingGeometry(0.84, 1.0, 28);
  _soundRingGeo.rotateX(-Math.PI / 2);
  for (let i = 0; i < MAX_SOUND_RINGS; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffc45c,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(_soundRingGeo, mat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    scene.add(mesh);
    _soundRings.push({ mesh, mat, t: 0, dur: 0.65, maxR: 6 });
  }
}

function initFX() {
  poolAdd = makePool(true, 0.32, 0.80);
  poolSoft = makePool(false, 0.55, 0.48);
  for (let i = 0; i < PMAX; i++) { poolAdd.pos[i * 3 + 1] = -9999; poolSoft.pos[i * 3 + 1] = -9999; }
  poolAdd.pts.geometry.attributes.position.needsUpdate = true;
  poolSoft.pts.geometry.attributes.position.needsUpdate = true;
  _initSoundRings();
}

function resetFX() {
  for (const pool of [poolAdd, poolSoft]) {
    if (!pool) continue;
    pool.life.fill(0);
    for (let i = 0; i < PMAX; i++) pool.pos[i * 3 + 1] = -9999;
    pool.pts.geometry.attributes.position.needsUpdate = true;
    pool.dirty = false;
  }
  for (let i = 0; i < _soundRings.length; i++) {
    _soundRings[i].t = 0;
    _soundRings[i].mesh.visible = false;
  }
}

function spawn(pool, x, y, z, vx, vy, vz, life, r, g, b, grav) {
  if (!pool) return;
  const i = pool.head; pool.head = (pool.head + 1) % PMAX;
  pool.pos[i * 3] = x; pool.pos[i * 3 + 1] = y; pool.pos[i * 3 + 2] = z;
  pool.vel[i * 3] = vx; pool.vel[i * 3 + 1] = vy; pool.vel[i * 3 + 2] = vz;
  pool.col[i * 3] = r; pool.col[i * 3 + 1] = g; pool.col[i * 3 + 2] = b;
  pool.life[i] = pool.maxLife[i] = life;
  pool.grav[i] = grav;
  pool.dirty = true;
}
function burst(pool, x, y, z, count, opt) {
  if (!pool) return;
  const { speed = 4, up = 2, life = 0.7, color = 0xffffff, grav = 6, spread = 1, jitter = 0.3 } = opt;
  _fxCol.set(color);
  const cr = _fxCol.r, cg = _fxCol.g, cb = _fxCol.b;
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const e = (Math.random() - 0.35) * Math.PI * spread;
    const s = speed * (0.4 + Math.random() * 0.8);
    spawn(pool, x + (Math.random() - 0.5) * jitter, y + (Math.random() - 0.5) * jitter, z + (Math.random() - 0.5) * jitter,
      Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + up, Math.sin(a) * Math.cos(e) * s,
      life * (0.6 + Math.random() * 0.7),
      cr * (0.7 + Math.random() * 0.5), cg * (0.7 + Math.random() * 0.5), cb * (0.7 + Math.random() * 0.5),
      grav);
  }
}

// ---------- named effects ----------
function fxImpact(x, y, z, impact) {
  const n = Math.min(14, 3 + impact * 0.5);
  burst(poolSoft, x, y, z, n, { speed: 2.8, up: 1.6, life: 0.6, color: 0x8a7a65, grav: 7, spread: 0.85 });
  if (impact > 11) {
    burst(poolAdd, x, y, z, 7, { speed: 5.5, up: 2.2, life: 0.35, color: 0xffcc88, grav: 9 });
    // horizontal dust ring on hard ground slams
    burst(poolSoft, x, y + 0.1, z, 8, { speed: 3.8, up: 0.4, life: 0.75, color: 0x7a7062, grav: 2, spread: 1.4 });
  }
}
function fxDebris(x, y, z, colorHex, count) {
  const n = count > 0 ? Math.min(32, count) : 16;
  burst(poolSoft, x, y, z, n, { speed: 4.5, up: 3.5, life: 0.9, color: colorHex, grav: 12, spread: 1 });
  burst(poolAdd, x, y, z, Math.max(3, Math.round(n * 0.35)), { speed: 3, up: 2, life: 0.25, color: 0xffddaa, grav: 4 });
}
function fxExplosion(x, y, z, small) {
  const k = small ? 0.4 : 1;
  burst(poolAdd, x, y, z, Math.round(34 * k), { speed: 9 * k + 2, up: 4, life: 0.55, color: 0xff8830, grav: 3, spread: 1.4 });
  burst(poolAdd, x, y, z, Math.round(18 * k), { speed: 5, up: 6, life: 0.35, color: 0xffeebb, grav: 2 });
  burst(poolSoft, x, y + 0.5, z, Math.round(14 * k), { speed: 3, up: 3.5, life: 1.3, color: 0x555049, grav: -1.5, spread: 1 });
}
function fxSparks(x, y, z) {
  burst(poolAdd, x, y, z, 9, { speed: 6, up: 2.5, life: 0.35, color: 0x77eeff, grav: 8 });
}
// muzzle flash — a few-frame additive pop at the barrel plus a wisp of
// smoke. Called per shot; the particle pool makes it free.
function fxMuzzle(x, y, z, tint) {
  burst(poolAdd, x, y, z, 6, { speed: 1.8, up: 0.3, life: 0.08, color: tint || 0xffcc66, grav: 0, spread: 0.6, jitter: 0.04 });
  burst(poolSoft, x, y, z, 2, { speed: 0.7, up: 0.6, life: 0.45, color: 0x5a5248, grav: -0.6, spread: 0.7, jitter: 0.04 });
}
function fxGrabBurst(x, y, z) {
  burst(poolAdd, x, y, z, 12, { speed: 2.2, up: 0.8, life: 0.4, color: 0x66e0ff, grav: 2, spread: 1 });
}
function fxReleasePuff(x, y, z) {
  burst(poolSoft, x, y, z, 7, { speed: 1.6, up: 0.7, life: 0.5, color: 0xbfe9ff, grav: 1 });
}
function fxTkMotes(x, y, z) {
  spawn(poolAdd, x + (Math.random() - 0.5) * 0.8, y + (Math.random() - 0.5) * 0.8, z + (Math.random() - 0.5) * 0.8,
    (Math.random() - 0.5) * 0.6, 0.9 + Math.random() * 0.8, (Math.random() - 0.5) * 0.6,
    0.5, 0.3, 0.85, 1.0, -0.5);
}
// TK dash jump — energy burst at launch + streaming motes trailing behind
function fxDashBurst(x, y, z) {
  burst(poolAdd, x, y + 0.4, z, 22, { speed: 5.5, up: 2.5, life: 0.45, color: 0x66e0ff, grav: 3, spread: 1.1 });
  burst(poolAdd, x, y + 0.5, z, 10, { speed: 3.5, up: 1.5, life: 0.6, color: 0xb98aff, grav: 1.5, spread: 1 });
}
function fxDashTrail(x, y, z, dx, dz) {
  for (let i = 0; i < 3; i++) {
    spawn(poolAdd,
      x + (Math.random() - 0.5) * 0.7, y + 0.15 + Math.random() * 0.9, z + (Math.random() - 0.5) * 0.7,
      -dx * (2 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.5,
      0.5 + Math.random() * 1.2,
      -dz * (2 + Math.random() * 2.5) + (Math.random() - 0.5) * 1.5,
      0.35 + Math.random() * 0.2, 0.25, 0.75, 1.0, -1);
  }
}

// Subtle expanding ground ring cue for prop-impact sound distractions
let _soundRingHead = 0;
function fxSoundRing(x, y, z, radius) {
  if (!_soundRings.length) _initSoundRings();
  if (!_soundRings.length) return;
  const r = _soundRings[_soundRingHead % _soundRings.length];
  _soundRingHead++;
  r.mesh.position.set(x, y + 0.12, z);
  r.mesh.scale.set(0.35, 1, 0.35);
  r.mesh.visible = true;
  r.mat.opacity = 0.42;
  r.dur = 0.62;
  r.t = r.dur;
  r.maxR = Math.max(2.6, Math.min(11.0, (radius || 14) * 0.42));
}

function updateFX(dt) {
  const fadeExp = Math.max(0.01, dt * 60);
  for (const pool of [poolAdd, poolSoft]) {
    if (!pool || !pool.dirty) continue;
    const pos = pool.pos, vel = pool.vel, life = pool.life, grav = pool.grav;
    const attr = pool.pts.geometry.attributes.position;
    const colAttr = pool.pts.geometry.attributes.color;
    let alive = 0;
    for (let i = 0; i < PMAX; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      if (life[i] <= 0) { pos[i * 3 + 1] = -9999; continue; }
      alive++;
      vel[i * 3 + 1] -= grav[i] * dt;
      pos[i * 3] += vel[i * 3] * dt;
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      // additive pool fades smoothly toward black independent of frame rate
      if (pool === poolAdd) {
        const f = Math.pow(0.55 + 0.45 * (life[i] / pool.maxLife[i]), fadeExp);
        colAttr.array[i * 3] *= f; colAttr.array[i * 3 + 1] *= f; colAttr.array[i * 3 + 2] *= f;
      }
    }
    attr.needsUpdate = true;
    colAttr.needsUpdate = true;
    pool.dirty = alive > 0;
  }
  for (let i = 0; i < _soundRings.length; i++) {
    const r = _soundRings[i];
    if (r.t <= 0) continue;
    r.t -= dt;
    if (r.t <= 0) {
      r.mesh.visible = false;
      continue;
    }
    const u = 1 - r.t / r.dur;
    const sc = 0.35 + (r.maxR - 0.35) * (1 - (1 - u) * (1 - u));
    r.mesh.scale.set(sc, 1, sc);
    r.mat.opacity = 0.42 * (1 - u) * (1 - u);
  }
}

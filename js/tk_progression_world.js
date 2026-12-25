// ============================================================
// tk_progression_world.js — Contextual Level 1 toppleable prop
// stacks, converted river-town street props, contextual pocket
// props (z = 210..458), and early-game fragile attached fixtures.
//
// Performance & Physics Discipline:
// - ZERO CANNON.Body instances created on load (100% lazy).
// - Uses compact InstancedMesh pools with merged compound
//   BufferGeometries + cached weathered procedural CanvasTextures
//   & bump maps matching south_town.js.
// - Multi-piece clusters wake together on first interaction for
//   cascading domino tumbles; single pocket props wake individually.
// - Activated pieces register into `propBodies` + `propMeshPool`
//   with `onPropCollide` attached so both ground landings and
//   wall/prop impacts emit Stealth Pass 1 distraction noise rings.
// ============================================================

let _tkProgRoot = null;
const _tkToppleClusters = [];
const _tkFragileFixtures = [];
const _tkProgPools = [];
let _tkProgTexCache = null;
let _tkProgStats = null;

const _tpHideM = new THREE.Matrix4().makeTranslation(0, -9999, 0);
const _tpMat4 = new THREE.Matrix4();
const _tpPos = new THREE.Vector3();
const _tpQuat = new THREE.Quaternion();
const _tpScale = new THREE.Vector3(1, 1, 1);
const _tpEuler = new THREE.Euler();
const _tpRayO = new THREE.Vector3();
const _tpRayD = new THREE.Vector3();
const _tpInvQ = new THREE.Quaternion();
const _tpHitN = new THREE.Vector3();

function _tkProgSurfaceY(x, z) {
  if (typeof southRiverSurfaceY === 'function') {
    const sy = southRiverSurfaceY(x, z);
    if (sy !== null && sy !== undefined && Number.isFinite(sy)) return sy;
  }
  if (typeof surfaceHeightAt === 'function') {
    const sh = surfaceHeightAt(x, z);
    if (sh !== null && sh !== undefined && Number.isFinite(sh)) return sh;
  }
  if (typeof heightAt === 'function') {
    const h = heightAt(x, z);
    if (h !== null && h !== undefined && Number.isFinite(h)) return h;
  }
  return 0;
}

// ---------- Deterministic Seeded PRNG ----------
function _tpRng(seed) {
  let s = (seed >>> 0) || 1;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function _tpMaxAniso() {
  try {
    if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function') {
      return Math.min(4, Math.max(1, renderer.capabilities.getMaxAnisotropy() || 1));
    }
  } catch (_) {}
  return 1;
}

function _tpMakeCanvasTex(size, drawFn, repeatX, repeatY, isColor) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeatX || repeatY) tex.repeat.set(repeatX || 1, repeatY || 1);
  tex.anisotropy = _tpMaxAniso();
  if (isColor) {
    if (typeof THREE.SRGBColorSpace !== 'undefined' && 'colorSpace' in tex) {
      tex.colorSpace = THREE.SRGBColorSpace;
    } else if (typeof THREE.sRGBEncoding !== 'undefined' && 'encoding' in tex) {
      tex.encoding = THREE.sRGBEncoding;
    }
  }
  tex.needsUpdate = true;
  return tex;
}

// Build weathered muted procedural textures matching south_town.js palette
function _getTkProgTextures() {
  if (_tkProgTexCache) return _tkProgTexCache;

  // 1. Weathered slatted crate / pallet wood (muted dusty pine-cedar)
  const woodCrateMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(1041);
    ctx.fillStyle = '#6c5a46';
    ctx.fillRect(0, 0, S, S);
    const slats = 4;
    const sh = S / slats;
    for (let i = 0; i < slats; i++) {
      const y0 = i * sh;
      const shade = Math.round((r() - 0.5) * 18);
      ctx.fillStyle = `rgb(${108 + shade},${90 + shade},${70 + shade})`;
      ctx.fillRect(0, y0, S, sh);
      for (let g = 0; g < 36; g++) {
        const gy = y0 + r() * sh;
        const a = 0.06 + r() * 0.14;
        ctx.fillStyle = r() > 0.45 ? `rgba(52,42,32,${a})` : `rgba(148,128,104,${a * 0.7})`;
        ctx.fillRect(0, gy, S, 1 + r() * 2);
      }
      const grad = ctx.createLinearGradient(0, y0, 0, y0 + sh);
      grad.addColorStop(0, 'rgba(38,30,22,0.28)');
      grad.addColorStop(0.25, 'rgba(38,30,22,0.0)');
      grad.addColorStop(0.82, 'rgba(38,30,22,0.04)');
      grad.addColorStop(1, 'rgba(32,25,18,0.42)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, y0, S, sh);
      ctx.fillStyle = 'rgba(28,22,16,0.75)';
      ctx.fillRect(0, y0 + sh - 3, S, 3);
      ctx.fillStyle = '#36322d';
      for (const nx of [14, S - 14]) {
        ctx.beginPath(); ctx.arc(nx, y0 + sh * 0.3, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(nx, y0 + sh * 0.7, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }
    for (let k = 0; k < 220; k++) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(42,35,28,0.12)' : 'rgba(138,124,108,0.10)';
      ctx.fillRect(r() * S, r() * S, 2 + r() * 4, 1 + r() * 2);
    }
  }, 1, 1, true);

  const woodBump = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(1042);
    ctx.fillStyle = '#888888';
    ctx.fillRect(0, 0, S, S);
    const slats = 4;
    const sh = S / slats;
    for (let i = 0; i < slats; i++) {
      const y0 = i * sh;
      for (let g = 0; g < 38; g++) {
        ctx.fillStyle = r() > 0.5 ? 'rgba(165,165,165,0.28)' : 'rgba(70,70,70,0.32)';
        ctx.fillRect(0, y0 + r() * sh, S, 1 + r() * 2);
      }
      ctx.fillStyle = '#181818';
      ctx.fillRect(0, y0 + sh - 3, S, 3);
    }
  }, 1, 1, false);

  // 2. Darker weathered lumber / bark / driftwood timber
  const woodDarkMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(2091);
    ctx.fillStyle = '#5e5041';
    ctx.fillRect(0, 0, S, S);
    for (let g = 0; g < 160; g++) {
      const gy = r() * S;
      const a = 0.06 + r() * 0.16;
      ctx.fillStyle = r() > 0.42 ? `rgba(38,31,24,${a})` : `rgba(128,112,92,${a * 0.65})`;
      ctx.fillRect(0, gy, S, 1 + r() * 2.5);
    }
    for (let k = 0; k < 3; k++) {
      const kx = 24 + r() * (S - 48), ky = 20 + r() * (S - 40);
      ctx.fillStyle = 'rgba(42,32,22,0.38)';
      ctx.beginPath(); ctx.arc(kx, ky, 5 + r() * 5, 0, Math.PI * 2); ctx.fill();
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(34,29,24,0.22)');
    grad.addColorStop(0.5, 'rgba(34,29,24,0.0)');
    grad.addColorStop(1, 'rgba(28,24,19,0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
  }, 1, 1, true);

  // 3. Galvanized brushed zinc metal (buckets, utility trim)
  const galvMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(3117);
    ctx.fillStyle = '#7c8285';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 190; i++) {
      const v = 108 + Math.round((r() - 0.5) * 44);
      ctx.fillStyle = `rgba(${v},${v + 3},${v + 5},0.18)`;
      ctx.fillRect(r() * S, r() * S, 8 + r() * 22, 6 + r() * 18);
    }
    for (let y = 0; y < S; y += 3) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(185,192,196,0.08)' : 'rgba(52,58,62,0.10)';
      ctx.fillRect(0, y, S, 1);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(50,53,55,0.26)');
    grad.addColorStop(0.18, 'rgba(50,53,55,0.02)');
    grad.addColorStop(0.78, 'rgba(62,56,48,0.08)');
    grad.addColorStop(1, 'rgba(58,48,38,0.40)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
    for (let s = 0; s < 55; s++) {
      ctx.fillStyle = `rgba(104,70,48,${0.08 + r() * 0.16})`;
      ctx.fillRect(r() * S, r() * S, 2 + r() * 5, 1 + r() * 4);
    }
  }, 1, 1, true);

  const metalBump = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(3118);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y += 2) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(155,155,155,0.22)' : 'rgba(95,95,95,0.22)';
      ctx.fillRect(0, y, S, 1);
    }
    for (let k = 0; k < 90; k++) {
      ctx.fillStyle = 'rgba(70,70,70,0.24)';
      ctx.fillRect(r() * S, r() * S, 3 + r() * 8, 2 + r() * 5);
    }
  }, 1, 1, false);

  // 4. Muted weathered utility paint can / label band
  const canMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(4123);
    ctx.fillStyle = '#737778';
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = '#6c5a4f';
    ctx.fillRect(0, S * 0.22, S, S * 0.56);
    ctx.fillStyle = '#8d8579';
    ctx.fillRect(0, S * 0.30, S, S * 0.12);
    ctx.fillStyle = '#4e4740';
    ctx.fillRect(0, S * 0.52, S, S * 0.08);
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(42,38,34,0.16)' : 'rgba(146,142,136,0.12)';
      ctx.fillRect(r() * S, r() * S, 2 + r() * 8, 1 + r() * 3);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(38,40,42,0.30)');
    grad.addColorStop(0.5, 'rgba(38,40,42,0.0)');
    grad.addColorStop(1, 'rgba(38,34,30,0.42)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
  }, 1, 1, true);

  // 5. Weathered steel utility drum (muted slate-blue industrial enamel)
  const drumMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(5209);
    ctx.fillStyle = '#44525c';
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = '#536068';
    ctx.fillRect(0, S * 0.34, S, S * 0.32);
    for (let i = 0; i < 240; i++) {
      const y = r() * S;
      const isEdge = y < S * 0.14 || y > S * 0.84;
      const a = isEdge ? 0.24 : 0.12;
      ctx.fillStyle = r() > 0.38 ? `rgba(88,62,46,${a})` : `rgba(116,124,130,${a * 0.8})`;
      ctx.fillRect(r() * S, y, 2 + r() * 9, 1 + r() * 4);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(28,32,36,0.36)');
    grad.addColorStop(0.18, 'rgba(28,32,36,0.02)');
    grad.addColorStop(0.80, 'rgba(32,28,24,0.10)');
    grad.addColorStop(1, 'rgba(26,24,20,0.48)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
  }, 1, 1, true);

  // 6. Weathered river stone / concrete cinderblock aggregate
  const stoneMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(6311);
    ctx.fillStyle = '#6f726f';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 700; i++) {
      const v = 86 + Math.round((r() - 0.5) * 48);
      ctx.fillStyle = `rgba(${v},${v + 1},${v - 2},0.32)`;
      const sz = 1 + r() * 5;
      ctx.fillRect(r() * S, r() * S, sz, sz);
    }
    for (let i = 0; i < 70; i++) {
      ctx.fillStyle = `rgba(74,80,66,${0.08 + r() * 0.14})`;
      ctx.fillRect(r() * S, r() * S, 4 + r() * 14, 3 + r() * 10);
    }
  }, 1, 1, true);

  const stoneBump = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(6312);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 650; i++) {
      const v = Math.round(50 + r() * 155);
      ctx.fillStyle = `rgba(${v},${v},${v},0.40)`;
      const sz = 1 + r() * 4;
      ctx.fillRect(r() * S, r() * S, sz, sz);
    }
  }, 1, 1, false);

  // 7. Corrugated weathered metal (awning / louvered vent trim)
  const corrugatedMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(7417);
    ctx.fillStyle = '#5c4b44';
    ctx.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x += 16) {
      const g = ctx.createLinearGradient(x, 0, x + 16, 0);
      g.addColorStop(0, 'rgba(26,22,20,0.34)');
      g.addColorStop(0.5, 'rgba(182,172,164,0.16)');
      g.addColorStop(1, 'rgba(26,22,20,0.34)');
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, 16, S);
    }
    for (let k = 0; k < 140; k++) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(92,62,48,0.14)' : 'rgba(42,38,36,0.14)';
      ctx.fillRect(r() * S, r() * S, 2 + r() * 6, 4 + r() * 16);
    }
  }, 2, 1, true);

  // 8. Weathered bolted utility/delivery sign plate & roadside marker stripes
  const signMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(8521);
    ctx.fillStyle = '#a99766';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#3c3932';
    ctx.lineWidth = 14;
    ctx.strokeRect(10, 10, S - 20, S - 20);
    ctx.fillStyle = '#393630';
    ctx.fillRect(36, S * 0.34, S - 72, 18);
    ctx.fillRect(54, S * 0.56, S - 108, 12);
    for (const bx of [26, S - 26]) {
      for (const by of [26, S - 26]) {
        ctx.beginPath(); ctx.arc(bx, by, 5, 0, Math.PI * 2); ctx.fill();
      }
    }
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = r() > 0.45 ? 'rgba(78,66,48,0.15)' : 'rgba(205,198,180,0.12)';
      ctx.fillRect(r() * S, r() * S, 3 + r() * 9, 2 + r() * 6);
    }
  }, 1, 1, true);

  // 9. Single-draw-call Traffic Cone texture (vertical bands: weathered orange + white reflective collar + dark rubber base)
  const coneMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(9107);
    // Canvas y=0 is top (V=1), y=S is bottom (V=0)
    ctx.fillStyle = '#ba5329';
    ctx.fillRect(0, 0, S, S);
    // Reflective off-white collar band (upper-mid)
    ctx.fillStyle = '#d3d5cf';
    ctx.fillRect(0, S * 0.24, S, S * 0.19);
    // Secondary narrower lower collar stripe
    ctx.fillStyle = '#cccec8';
    ctx.fillRect(0, S * 0.49, S, S * 0.08);
    // Weighted dark rubber base strip at bottom (V < 0.14)
    ctx.fillStyle = '#292c2e';
    ctx.fillRect(0, S * 0.85, S, S * 0.15);
    // Road-dust weathering & scuffs
    for (let i = 0; i < 200; i++) {
      const y = r() * S;
      ctx.fillStyle = r() > 0.45 ? 'rgba(42,36,30,0.16)' : 'rgba(182,168,150,0.12)';
      ctx.fillRect(r() * S, y, 2 + r() * 10, 1 + r() * 4);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(30,24,20,0.18)');
    grad.addColorStop(0.6, 'rgba(30,24,20,0.0)');
    grad.addColorStop(1, 'rgba(24,22,20,0.44)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
  }, 1, 1, true);

  // 10. Weathered municipal sidewalk trash bin (muted forest-slate enamel + vertical ribs + grime)
  const binMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(9219);
    ctx.fillStyle = '#3b4a43';
    ctx.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x += 24) {
      ctx.fillStyle = 'rgba(22,28,25,0.34)';
      ctx.fillRect(x, 0, 5, S);
      ctx.fillStyle = 'rgba(128,142,134,0.16)';
      ctx.fillRect(x + 5, 0, 4, S);
    }
    for (let i = 0; i < 220; i++) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(26,30,28,0.16)' : 'rgba(116,120,112,0.12)';
      ctx.fillRect(r() * S, r() * S, 2 + r() * 8, 1 + r() * 5);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(20,24,22,0.32)');
    grad.addColorStop(0.18, 'rgba(20,24,22,0.0)');
    grad.addColorStop(0.75, 'rgba(38,34,26,0.10)');
    grad.addColorStop(1, 'rgba(32,28,22,0.52)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
  }, 1, 1, true);

  // 11. Muted terracotta clay porch planter with mineral salt patina & dark soil top band
  const planterMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(9337);
    ctx.fillStyle = '#8b5743';
    ctx.fillRect(0, 0, S, S);
    // Rim highlight band & mineral efflorescence
    ctx.fillStyle = '#97624d';
    ctx.fillRect(0, S * 0.14, S, S * 0.14);
    // Dark potting soil / low moss zone mapped to top V (y < 0.14)
    ctx.fillStyle = '#3b352c';
    ctx.fillRect(0, 0, S, S * 0.14);
    for (let i = 0; i < 360; i++) {
      const y = S * 0.14 + r() * S * 0.86;
      ctx.fillStyle = r() > 0.45 ? 'rgba(198,188,172,0.12)' : 'rgba(66,40,30,0.16)';
      ctx.fillRect(r() * S, y, 2 + r() * 8, 1 + r() * 4);
    }
    const grad = ctx.createLinearGradient(0, S * 0.14, 0, S);
    grad.addColorStop(0, 'rgba(42,26,18,0.22)');
    grad.addColorStop(0.4, 'rgba(42,26,18,0.0)');
    grad.addColorStop(1, 'rgba(36,24,18,0.42)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, S * 0.14, S, S * 0.86);
  }, 1, 1, true);

  // 12. Weathered molded slate-blue/charcoal milk crate grid texture
  const milkCrateMap = _tpMakeCanvasTex(256, (ctx, S) => {
    const r = _tpRng(9449);
    ctx.fillStyle = '#3a4b5a';
    ctx.fillRect(0, 0, S, S);
    // Recessed ventilation grid cells
    ctx.fillStyle = '#24303a';
    const pad = 22, step = 44;
    for (let y = pad; y < S - pad; y += step) {
      for (let x = pad; x < S - pad; x += step) {
        ctx.fillRect(x, y, step - 12, step - 12);
      }
    }
    for (let i = 0; i < 180; i++) {
      ctx.fillStyle = r() > 0.5 ? 'rgba(130,144,156,0.10)' : 'rgba(20,26,32,0.14)';
      ctx.fillRect(r() * S, r() * S, 2 + r() * 6, 1 + r() * 3);
    }
  }, 1, 1, true);

  _tkProgTexCache = {
    woodCrateMap,
    woodDarkMap,
    woodBump,
    galvMap,
    metalBump,
    canMap,
    drumMap,
    stoneMap,
    stoneBump,
    corrugatedMap,
    signMap,
    coneMap,
    binMap,
    planterMap,
    milkCrateMap,
  };
  return _tkProgTexCache;
}

// ---------- Compound Single-Draw-Call BufferGeometry Merger ----------
function _tpMergeGeos(geos) {
  let totalVerts = 0;
  const nonIndexed = [];
  for (let i = 0; i < geos.length; i++) {
    const src = geos[i];
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    if (!pos) continue;
    totalVerts += pos.count;
    nonIndexed.push(g);
    if (src.index && src.dispose) src.dispose();
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const count = p.count;
    for (let v = 0; v < count; v++) {
      const pi = (offset + v) * 3;
      const ui = (offset + v) * 2;
      positions[pi] = p.getX(v);
      positions[pi + 1] = p.getY(v);
      positions[pi + 2] = p.getZ(v);
      if (n) {
        normals[pi] = n.getX(v);
        normals[pi + 1] = n.getY(v);
        normals[pi + 2] = n.getZ(v);
      } else {
        normals[pi + 1] = 1;
      }
      if (uv) {
        uvs[ui] = uv.getX(v);
        uvs[ui + 1] = uv.getY(v);
      }
    }
    offset += count;
    if (g.dispose) g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function _tpRemapV(geo, vMin, vMax) {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    uv.setY(i, vMin + uv.getY(i) * (vMax - vMin));
  }
  uv.needsUpdate = true;
  return geo;
}

function _tpBox(w, h, d, x, y, z, rx, ry, rz) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) {
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx || 0, ry || 0, rz || 0, 'YXZ'));
    g.applyMatrix4(m);
  }
  if (x || y || z) g.translate(x || 0, y || 0, z || 0);
  return g;
}

function _tpCyl(rt, rb, h, segs, x, y, z, rx, ry, rz) {
  const g = new THREE.CylinderGeometry(rt, rb, h, segs);
  if (rx || ry || rz) {
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx || 0, ry || 0, rz || 0, 'YXZ'));
    g.applyMatrix4(m);
  }
  if (x || y || z) g.translate(x || 0, y || 0, z || 0);
  return g;
}

function _tpTorus(r, tube, radSeg, tubSeg, x, y, z) {
  const g = new THREE.TorusGeometry(r, tube, radSeg, tubSeg);
  g.rotateX(Math.PI * 0.5);
  if (x || y || z) g.translate(x || 0, y || 0, z || 0);
  return g;
}

// Compound realistic silhouettes matching Cannon.Box `dims` 1:1
function _buildCrateGeo(w, h, d) {
  const parts = [];
  const t = 0.032;
  const post = 0.052;
  parts.push(_tpBox(w - t * 2.1, h - t * 1.4, d - t * 2.1, 0, 0, 0));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(_tpBox(post, h, post, sx * (w * 0.5 - post * 0.5), 0, sz * (d * 0.5 - post * 0.5)));
    }
  }
  for (const sy of [-0.36, 0, 0.36]) {
    const sh = h * 0.24;
    const py = sy * h;
    parts.push(_tpBox(w, sh, t, 0, py, d * 0.5 - t * 0.5));
    parts.push(_tpBox(w, sh, t, 0, py, -d * 0.5 + t * 0.5));
    parts.push(_tpBox(t, sh, d, w * 0.5 - t * 0.5, py, 0));
    parts.push(_tpBox(t, sh, d, -w * 0.5 + t * 0.5, py, 0));
  }
  for (const sz of [-0.32, 0, 0.32]) {
    parts.push(_tpBox(w, t * 0.9, d * 0.24, 0, h * 0.5 - t * 0.45, sz * d));
  }
  return _tpMergeGeos(parts);
}

function _buildMilkCrateGeo(w, h, d) {
  const parts = [];
  const rim = 0.038;
  // Inner ventilated box + top & bottom reinforced lip frames + corner columns
  parts.push(_tpBox(w - 0.03, h - 0.05, d - 0.03, 0, -0.01, 0));
  for (const sy of [-1, 1]) {
    const py = sy * (h * 0.5 - rim * 0.5);
    parts.push(_tpBox(w, rim, rim, 0, py, d * 0.5 - rim * 0.5));
    parts.push(_tpBox(w, rim, rim, 0, py, -d * 0.5 + rim * 0.5));
    parts.push(_tpBox(rim, rim, d, w * 0.5 - rim * 0.5, py, 0));
    parts.push(_tpBox(rim, rim, d, -w * 0.5 + rim * 0.5, py, 0));
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(_tpBox(rim, h, rim, sx * (w * 0.5 - rim * 0.5), 0, sz * (d * 0.5 - rim * 0.5)));
    }
  }
  return _tpMergeGeos(parts);
}

function _buildPalletGeo(w, h, d) {
  const parts = [];
  const boardH = 0.028;
  const runnerH = h - boardH * 2;
  for (const sz of [-0.42, 0, 0.42]) {
    parts.push(_tpBox(w, boardH, d * 0.14, 0, -h * 0.5 + boardH * 0.5, sz * d));
  }
  for (const sx of [-0.44, 0, 0.44]) {
    parts.push(_tpBox(0.085, runnerH, d, sx * w, 0, 0));
  }
  for (const sz of [-0.42, -0.21, 0, 0.21, 0.42]) {
    parts.push(_tpBox(w, boardH, d * 0.14, 0, h * 0.5 - boardH * 0.5, sz * d));
  }
  return _tpMergeGeos(parts);
}

function _buildSawhorseGeo(w, h, d) {
  const parts = [];
  const beamH = 0.085;
  const legW = 0.048, legD = 0.055;
  const legLen = h - 0.04;
  parts.push(_tpBox(0.085, beamH, d, 0, h * 0.5 - beamH * 0.5, 0));
  for (const sz of [-1, 1]) {
    const lz = sz * (d * 0.36);
    parts.push(_tpBox(legW, legLen, legD, -0.055, -0.02, lz, 0, 0, -0.14));
    parts.push(_tpBox(legW, legLen, legD,  0.055, -0.02, lz, 0, 0,  0.14));
    parts.push(_tpBox(0.18, 0.05, 0.036, 0, -0.14, lz));
  }
  parts.push(_tpBox(0.045, 0.05, d * 0.72, 0, -0.14, 0));
  return _tpMergeGeos(parts);
}

function _buildStoolGeo(w, h, d) {
  // Compact wooden folding porch/camp stool: slatted top + crossed X-legs + stretchers
  const parts = [];
  const topY = h * 0.5 - 0.022;
  for (const sz of [-0.30, 0, 0.30]) {
    parts.push(_tpBox(w, 0.036, d * 0.27, 0, topY, sz * d));
  }
  const legLen = h * 1.02;
  for (const sx of [-1, 1]) {
    const lx = sx * (w * 0.38);
    parts.push(_tpBox(0.036, legLen, 0.038, lx, -0.01, 0,  0.32, 0, 0));
    parts.push(_tpBox(0.036, legLen, 0.038, lx, -0.01, 0, -0.32, 0, 0));
  }
  parts.push(_tpBox(w * 0.80, 0.032, 0.032, 0, -h * 0.24,  d * 0.24));
  parts.push(_tpBox(w * 0.80, 0.032, 0.032, 0, -h * 0.24, -d * 0.24));
  return _tpMergeGeos(parts);
}

function _buildBucketGeo(rt, rb, h) {
  return _tpMergeGeos([
    _tpCyl(rt * 0.94, rb, h - 0.015, 12, 0, -0.007, 0),
    _tpTorus(rt * 0.93, 0.014, 6, 12, 0, h * 0.5 - 0.014, 0),
    _tpTorus(rt * 0.88, 0.009, 5, 12, 0, h * 0.14, 0),
    _tpTorus(rb * 0.98, 0.010, 5, 12, 0, -h * 0.5 + 0.010, 0),
  ]);
}

function _buildTrashCanGeo(rt, rb, h) {
  // Weathered municipal sidewalk bin: tapered ribbed body + rolled lip + domed rim + side grip lugs
  return _tpMergeGeos([
    _tpCyl(rt * 0.95, rb, h - 0.04, 12, 0, -0.01, 0),
    _tpTorus(rt * 0.97, 0.018, 6, 12, 0, h * 0.5 - 0.03, 0),
    _tpTorus(rt * 0.92, 0.013, 5, 12, 0, h * 0.16, 0),
    _tpTorus(rb * 1.02, 0.015, 5, 12, 0, -h * 0.5 + 0.016, 0),
    _tpBox(0.05, 0.045, 0.10,  rt * 0.98, h * 0.34, 0),
    _tpBox(0.05, 0.045, 0.10, -rt * 0.98, h * 0.34, 0),
  ]);
}

function _buildConeGeo(w, h) {
  // Single-draw-call traffic cone using UV V-band mapping onto coneMap:
  // base plate mapped to V [0.0..0.13] (dark rubber), tapered body mapped to V [0.16..1.0] (orange + white reflective bands)
  const baseH = 0.048;
  const bodyH = h - baseH;
  const base = _tpRemapV(_tpBox(w, baseH, w, 0, -h * 0.5 + baseH * 0.5, 0), 0.01, 0.12);
  const body = _tpRemapV(_tpCyl(0.036, 0.136, bodyH, 10, 0, -h * 0.5 + baseH + bodyH * 0.5, 0), 0.16, 0.99);
  return _tpMergeGeos([base, body]);
}

function _buildPlanterGeo(rt, rb, h) {
  // Modest terracotta porch planter: tapered pot + rolled rim + dark soil mound on top
  const pot = _tpRemapV(_tpCyl(rt * 0.92, rb, h - 0.05, 12, 0, -0.025, 0), 0.02, 0.82);
  const rim = _tpRemapV(_tpCyl(rt, rt * 0.95, 0.068, 12, 0, h * 0.5 - 0.055, 0), 0.72, 0.84);
  const soil = _tpRemapV(_tpCyl(rt * 0.80, rt * 0.88, 0.045, 10, 0, h * 0.5 - 0.022, 0), 0.88, 0.99);
  return _tpMergeGeos([pot, rim, soil]);
}

function _buildCinderblockGeo(w, h, d) {
  // Authentic 2-core hollow concrete masonry unit (CMU)
  const wall = 0.036;
  return _tpMergeGeos([
    _tpBox(w, h, wall, 0, 0,  d * 0.5 - wall * 0.5),
    _tpBox(w, h, wall, 0, 0, -d * 0.5 + wall * 0.5),
    _tpBox(wall, h, d - wall * 2, -w * 0.5 + wall * 0.5, 0, 0),
    _tpBox(wall, h, d - wall * 2,  0, 0, 0),
    _tpBox(wall, h, d - wall * 2,  w * 0.5 - wall * 0.5, 0, 0),
  ]);
}

function _buildDriftwoodGeo(len) {
  // Tapered weathered pine branch / driftwood limb lying flat along local Z
  const main = _tpCyl(0.034, 0.056, len, 7, 0, 0, 0, Math.PI * 0.5, 0, 0);
  const fork = _tpCyl(0.018, 0.032, len * 0.34, 6, 0.055, 0.012, len * 0.14, Math.PI * 0.5, 0.42, 0);
  return _tpMergeGeos([main, fork]);
}

function _buildMarkerGeo(w, h, d) {
  // Portable weighted roadside reflector marker / wooden street delineator
  const parts = [
    _tpBox(w, 0.055, d, 0, -h * 0.5 + 0.028, 0),
    _tpBox(0.085, h - 0.06, 0.055, 0, 0.02, 0),
    _tpBox(w * 0.78, 0.22, 0.072, 0, h * 0.24, 0),
  ];
  return _tpMergeGeos(parts);
}

function _buildCanGeo(r, h) {
  return _tpMergeGeos([
    _tpCyl(r * 0.94, r * 0.94, h - 0.012, 10, 0, 0, 0),
    _tpCyl(r, r, 0.016, 10, 0, h * 0.5 - 0.008, 0),
    _tpCyl(r, r, 0.016, 10, 0, -h * 0.5 + 0.008, 0),
  ]);
}

function _buildDrumGeo(r, h) {
  return _tpMergeGeos([
    _tpCyl(r * 0.95, r * 0.95, h - 0.02, 14, 0, 0, 0),
    _tpTorus(r * 0.94, 0.017, 6, 14, 0, h * 0.5 - 0.017, 0),
    _tpTorus(r * 0.94, 0.017, 6, 14, 0, -h * 0.5 + 0.017, 0),
    _tpTorus(r * 0.96, 0.015, 6, 14, 0, h * 0.18, 0),
    _tpTorus(r * 0.96, 0.015, 6, 14, 0, -h * 0.18, 0),
  ]);
}

function _buildStoneGeo(w, h, d) {
  return _tpMergeGeos([
    _tpBox(w, h * 0.68, d, 0, -h * 0.14, 0),
    _tpBox(w * 0.88, h * 0.34, d * 0.86, 0, h * 0.32, 0),
  ]);
}

function _buildTrimGeo(w, h, d) {
  const parts = [
    _tpBox(w, h, d * 0.72, 0, 0, -d * 0.14),
    _tpBox(w, 0.045, d, 0, h * 0.5 - 0.022, 0),
    _tpBox(w, 0.045, d, 0, -h * 0.5 + 0.022, 0),
    _tpBox(0.045, h, d, -w * 0.5 + 0.022, 0, 0),
    _tpBox(0.045, h, d, w * 0.5 - 0.022, 0, 0),
  ];
  for (const ly of [-0.10, 0, 0.10]) {
    parts.push(_tpBox(w - 0.09, 0.032, d * 0.42, 0, ly, d * 0.22, 0.35, 0, 0));
  }
  return _tpMergeGeos(parts);
}

function _buildAwningGeo(w, h, d) {
  const parts = [
    _tpBox(w, h * 0.52, d, 0, h * 0.22, 0),
    _tpBox(w, h * 0.88, 0.045, 0, -h * 0.06, d * 0.5 - 0.022),
  ];
  for (const sx of [-1, 1]) {
    parts.push(_tpBox(0.04, h * 0.8, d * 0.9, sx * (w * 0.46), -h * 0.05, 0));
  }
  return _tpMergeGeos(parts);
}

// Fast analytic ray-vs-OBB intersection for unactivated static pieces
function _raycastOBB(origin, dir, maxDist, center, quat, dims) {
  const hx = dims[0] * 0.5, hy = dims[1] * 0.5, hz = dims[2] * 0.5;
  const dx = origin.x - center.x, dy = origin.y - center.y, dz = origin.z - center.z;
  const r2 = hx * hx + hy * hy + hz * hz + 0.25;
  const bProj = dx * dir.x + dy * dir.y + dz * dir.z;
  const cDist = dx * dx + dy * dy + dz * dz - r2;
  if (cDist > 0 && bProj > 0) return null;
  if (bProj * bProj - cDist < 0) return null;

  _tpInvQ.copy(quat).invert();
  _tpRayO.set(dx, dy, dz).applyQuaternion(_tpInvQ);
  _tpRayD.copy(dir).applyQuaternion(_tpInvQ);

  let tMin = 0.001, tMax = maxDist;
  let hitAxis = -1, hitSign = 0;
  const mins = [-hx, -hy, -hz];
  const maxs = [hx, hy, hz];
  const os = [_tpRayO.x, _tpRayO.y, _tpRayO.z];
  const ds = [_tpRayD.x, _tpRayD.y, _tpRayD.z];

  for (let a = 0; a < 3; a++) {
    if (Math.abs(ds[a]) < 1e-6) {
      if (os[a] < mins[a] || os[a] > maxs[a]) return null;
    } else {
      const invD = 1 / ds[a];
      let t1 = (mins[a] - os[a]) * invD;
      let t2 = (maxs[a] - os[a]) * invD;
      let s = -1;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1; }
      if (t1 > tMin) { tMin = t1; hitAxis = a; hitSign = s; }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
  }
  if (tMin < 0 || tMin > maxDist) return null;
  const pt = new THREE.Vector3(
    origin.x + dir.x * tMin,
    origin.y + dir.y * tMin,
    origin.z + dir.z * tMin
  );
  _tpHitN.set(
    hitAxis === 0 ? hitSign : 0,
    hitAxis === 1 ? hitSign : 0,
    hitAxis === 2 ? hitSign : 0
  ).applyQuaternion(quat).normalize();
  return { dist: tMin, point: pt, normal: _tpHitN.clone() };
}

function _makeProgPool(name, geo, mat, cap) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, cap));
  mesh.name = 'tkProg_' + name;
  mesh.castShadow = name !== 'can' && name !== 'stone' && name !== 'glass' && name !== 'driftwood';
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.count = 0;
  for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, _tpHideM);
  mesh.instanceMatrix.needsUpdate = true;
  if (_tkProgRoot) _tkProgRoot.add(mesh);

  const pool = {
    name,
    mesh,
    meshes: [mesh],
    slots: new Array(cap).fill(null),
    free: [],
    nextSlot: 0,
    cap,
  };
  if (typeof propMeshPool !== 'undefined' && propMeshPool) {
    propMeshPool.set(mesh, pool);
  }
  _tkProgPools.push(pool);
  return pool;
}

// Create a single dynamic Cannon.js box body + standard propBodies record
function _spawnDynamicPieceBody(piece, clusterOrNull, fixtureOrNull) {
  if (!piece || piece.activated || piece.slot < 0 || !piece.pool) return null;
  piece.activated = true;
  const dims = piece.dims;
  const mass = Math.max(0.25, piece.mass || 1.2);
  const body = new CANNON.Body({
    mass,
    shape: new CANNON.Box(new CANNON.Vec3(dims[0] * 0.5, dims[1] * 0.5, dims[2] * 0.5)),
    position: new CANNON.Vec3(piece.pos.x, piece.pos.y, piece.pos.z),
    quaternion: new CANNON.Quaternion(piece.quat.x, piece.quat.y, piece.quat.z, piece.quat.w),
    linearDamping: 0.08,
    angularDamping: 0.16,
    allowSleep: true,
    sleepSpeedLimit: 0.14,
    sleepTimeLimit: 0.45,
  });
  body.updateMassProperties();
  if (typeof body.updateInertiaWorld === 'function') body.updateInertiaWorld(true);
  body.wakeUp();
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.addBody(body);

  const propRec = {
    type: piece.propType || 'crate',
    mass,
    scale: piece.instScale || 1,
    support: dims[1] * 0.5,
    dims: [dims[0], dims[1], dims[2]],
    body,
    pool: piece.pool,
    slot: piece.slot,
    dead: false,
    debris: false,
    explosive: false,
    spawnT: performance.now(),
    _toppleCluster: clusterOrNull || null,
    _fragileFixture: fixtureOrNull || null,
  };
  body.__prop = propRec;
  // Hook Stealth Pass 1 collision noise + impact FX on wall/prop/object impacts
  if (typeof onPropCollide === 'function') {
    body.addEventListener('collide', (e) => onPropCollide(propRec, e));
  }
  piece.propRec = propRec;
  piece.body = body;
  piece.pool.slots[piece.slot] = propRec;
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    propBodies.push(propRec);
  }
  return propRec;
}

// ---------- Public API: Toppleable Clusters & Pocket Props ----------
function getToppleClusters() {
  return _tkToppleClusters;
}

function getTkProgressionStats() {
  return _tkProgStats;
}

function activateToppleCluster(cluster) {
  if (!cluster || cluster.activated) return false;
  cluster.activated = true;
  let spawned = 0;
  for (let i = 0; i < cluster.pieces.length; i++) {
    const pc = cluster.pieces[i];
    if (pc && !pc.activated) {
      if (_spawnDynamicPieceBody(pc, cluster, null)) spawned++;
    }
  }
  if (spawned > 0 && typeof audioTopple === 'function') {
    const pd = (cluster.center && typeof distToPlayer === 'function')
      ? distToPlayer(cluster.center.x, cluster.center.y, cluster.center.z) : 8;
    audioTopple(spawned, pd);
  }
  return spawned > 0;
}

function toppleClusterRaycast(origin, dir, range) {
  let best = null;
  for (let ci = 0; ci < _tkToppleClusters.length; ci++) {
    const cl = _tkToppleClusters[ci];
    if (!cl || cl.activated) continue;
    const cdx = cl.center.x - origin.x, cdy = cl.center.y - origin.y, cdz = cl.center.z - origin.z;
    const maxR = range + cl.boundR;
    if (cdx * cdx + cdy * cdy + cdz * cdz > maxR * maxR) continue;
    for (let i = 0; i < cl.pieces.length; i++) {
      const pc = cl.pieces[i];
      if (!pc || pc.activated) continue;
      const hit = _raycastOBB(origin, dir, best ? best.dist : range, pc.pos, pc.quat, pc.dims);
      if (hit) {
        best = {
          kind: 'topple_prop',
          rec: pc,
          drone: null,
          prop: null,
          body: null,
          point: hit.point,
          normal: hit.normal,
          dist: hit.dist,
        };
      }
    }
  }
  return best;
}

function toppleClusterApplyRadialForce(origin, radius, strength, isPull) {
  if (!origin || !Number.isFinite(origin.x + origin.y + origin.z)) return 0;
  let woke = 0;
  const r = Math.max(0.5, radius || 5);
  for (let ci = 0; ci < _tkToppleClusters.length; ci++) {
    const cl = _tkToppleClusters[ci];
    if (!cl) continue;
    const d = Math.hypot(cl.center.x - origin.x, cl.center.z - origin.z);
    if (d > r + cl.boundR) continue;
    if (!cl.activated) {
      activateToppleCluster(cl);
      woke++;
    }
    const sign = isPull ? -1 : 1;
    for (let i = 0; i < cl.pieces.length; i++) {
      const pc = cl.pieces[i];
      const b = pc && pc.propRec && pc.propRec.body;
      if (!b || pc.propRec.dead) continue;
      const dx = b.position.x - origin.x;
      const dy = b.position.y - origin.y;
      const dz = b.position.z - origin.z;
      const dist = Math.hypot(dx, dy, dz) || 0.1;
      if (dist > r + 1.2) continue;
      const falloff = Math.max(0.18, 1 - dist / (r + 1.2));
      const spd = Math.min(9.5, (strength || 10) * 0.42 * falloff);
      b.wakeUp();
      b.__tkThrowT = performance.now() / 1000;
      b.velocity.x += (dx / dist) * spd * sign;
      b.velocity.y += (isPull ? 0.6 : 1.1) * falloff;
      b.velocity.z += (dz / dist) * spd * sign;
      b.angularVelocity.x += (dz / dist) * spd * 0.9 * sign;
      b.angularVelocity.z -= (dx / dist) * spd * 0.9 * sign;
    }
  }
  return woke;
}

// ---------- Public API: Fragile Attached Fixtures ----------
function getFragileFixtures() {
  return _tkFragileFixtures;
}

function fragileFixtureRaycast(origin, dir, range) {
  let best = null;
  for (let i = 0; i < _tkFragileFixtures.length; i++) {
    const f = _tkFragileFixtures[i];
    if (!f || f.activated || f.shattered) continue;
    const hit = _raycastOBB(origin, dir, best ? best.dist : range, f.pos, f.quat, f.dims);
    if (hit) {
      best = {
        kind: 'fragile_fixture',
        rec: f,
        drone: null,
        prop: null,
        body: null,
        point: hit.point,
        normal: hit.normal,
        dist: hit.dist,
      };
    }
  }
  return best;
}

function activateFragileFixture(fix, opts) {
  if (!fix || fix.activated || fix.shattered) return null;
  const hitPt = (opts && opts.hitPoint) || fix.pos;
  if (fix.fragileKind === 'glass' || (opts && opts.shatterOnly)) {
    fix.shattered = true;
    fix.activated = true;
    if (fix.pool && fix.pool.mesh && fix.slot >= 0) {
      fix.pool.mesh.setMatrixAt(fix.slot, _tpHideM);
      fix.pool.mesh.instanceMatrix.needsUpdate = true;
    }
    if (typeof fxDebris === 'function') fxDebris(hitPt.x, hitPt.y, hitPt.z, 0xbfe6ff);
    if (typeof fxSparks === 'function') fxSparks(hitPt.x, hitPt.y, hitPt.z);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof tkEncounterNoteCollateral === 'function') tkEncounterNoteCollateral(1);
    return { shattered: true, propRec: null };
  }
  const propRec = _spawnDynamicPieceBody(fix, null, fix);
  if (!propRec) return null;
  if (fix.outNormal && propRec.body) {
    propRec.body.position.x += fix.outNormal.x * 0.14;
    propRec.body.position.y += fix.outNormal.y * 0.08;
    propRec.body.position.z += fix.outNormal.z * 0.14;
  }
  if (typeof fxSparks === 'function') fxSparks(hitPt.x, hitPt.y, hitPt.z);
  if (typeof audioBreak === 'function') audioBreak();
  return { shattered: false, propRec };
}

function fragileFixtureApplyRadialForce(origin, radius, strength, isPull) {
  if (!origin || !Number.isFinite(origin.x + origin.y + origin.z)) return 0;
  let affected = 0;
  const r = Math.max(0.5, radius || 5);
  const lv = (typeof prog !== 'undefined' && prog && prog.level) || 1;
  for (let i = 0; i < _tkFragileFixtures.length; i++) {
    const f = _tkFragileFixtures[i];
    if (!f || f.activated || f.shattered) continue;
    const reqLv = typeof tkFragileUnlockLevel === 'function' ? tkFragileUnlockLevel(f.fragileKind) : 1;
    if (lv < reqLv) continue;
    const dx = f.pos.x - origin.x, dy = f.pos.y - origin.y, dz = f.pos.z - origin.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > r) continue;
    const res = activateFragileFixture(f, { shatterOnly: f.fragileKind === 'glass', hitPoint: f.pos });
    if (!res) continue;
    affected++;
    if (res.propRec && res.propRec.body) {
      const b = res.propRec.body;
      const sign = isPull ? -1 : 1;
      const d = Math.max(0.25, dist);
      const spd = Math.min(9.0, (strength || 10) * 0.45 * (1 - dist / (r + 0.5)));
      b.wakeUp();
      b.__tkThrowT = performance.now() / 1000;
      b.velocity.x += (dx / d) * spd * sign;
      b.velocity.y += 1.4;
      b.velocity.z += (dz / d) * spd * sign;
    }
  }
  return affected;
}

// ---------- World Initialization & Reset ----------
function _disposeTkProgWorld() {
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = propBodies.length - 1; i >= 0; i--) {
      const rec = propBodies[i];
      if (!rec || (!rec._toppleCluster && !rec._fragileFixture)) continue;
      if (rec.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(rec.body); } catch (_) {}
      }
      rec.dead = true;
      propBodies.splice(i, 1);
    }
  }
  for (let i = 0; i < _tkProgPools.length; i++) {
    const p = _tkProgPools[i];
    if (p && p.mesh) {
      if (typeof propMeshPool !== 'undefined' && propMeshPool) propMeshPool.delete(p.mesh);
      if (p.mesh.geometry) p.mesh.geometry.dispose();
      if (p.mesh.material) p.mesh.material.dispose();
    }
  }
  _tkProgPools.length = 0;
  _tkToppleClusters.length = 0;
  _tkFragileFixtures.length = 0;
  if (_tkProgRoot && _tkProgRoot.parent) {
    _tkProgRoot.parent.remove(_tkProgRoot);
  }
  _tkProgRoot = null;
}

function initTkProgressionWorld() {
  _disposeTkProgWorld();
  if (typeof scene === 'undefined' || !scene) return;

  _tkProgRoot = new THREE.Group();
  _tkProgRoot.name = 'tk_progression_world';
  scene.add(_tkProgRoot);

  const tx = _getTkProgTextures();

  // Muted, weathered procedural materials matching south_town.js
  const matCrate = new THREE.MeshStandardMaterial({
    map: tx.woodCrateMap, bumpMap: tx.woodBump, bumpScale: 0.018,
    color: 0xd8d0c4, roughness: 0.88, metalness: 0.03,
  });
  const matPlank = new THREE.MeshStandardMaterial({
    map: tx.woodDarkMap, bumpMap: tx.woodBump, bumpScale: 0.016,
    color: 0xd4cbc0, roughness: 0.90, metalness: 0.03,
  });
  const matBucket = new THREE.MeshStandardMaterial({
    map: tx.galvMap, bumpMap: tx.metalBump, bumpScale: 0.012,
    color: 0xcfd5d8, roughness: 0.56, metalness: 0.54,
  });
  const matCan = new THREE.MeshStandardMaterial({
    map: tx.canMap, bumpMap: tx.metalBump, bumpScale: 0.010,
    color: 0xd2cbc2, roughness: 0.52, metalness: 0.42,
  });
  const matDrum = new THREE.MeshStandardMaterial({
    map: tx.drumMap, bumpMap: tx.metalBump, bumpScale: 0.014,
    color: 0xd2d6d8, roughness: 0.62, metalness: 0.44,
  });
  const matPallet = new THREE.MeshStandardMaterial({
    map: tx.woodDarkMap, bumpMap: tx.woodBump, bumpScale: 0.020,
    color: 0xbcb3a6, roughness: 0.92, metalness: 0.02,
  });
  const matStone = new THREE.MeshStandardMaterial({
    map: tx.stoneMap, bumpMap: tx.stoneBump, bumpScale: 0.024,
    color: 0xcfd0cb, roughness: 0.94, metalness: 0.02,
  });
  const matSawhorse = new THREE.MeshStandardMaterial({
    map: tx.woodCrateMap, bumpMap: tx.woodBump, bumpScale: 0.016,
    color: 0xb9ac98, roughness: 0.89, metalness: 0.03,
  });
  const matGlass = new THREE.MeshStandardMaterial({
    color: 0x8fb0bf, roughness: 0.16, metalness: 0.18, transparent: true, opacity: 0.50,
  });
  const matTrim = new THREE.MeshStandardMaterial({
    map: tx.galvMap, bumpMap: tx.metalBump, bumpScale: 0.014,
    color: 0x8f969b, roughness: 0.72, metalness: 0.36,
  });
  const matSign = new THREE.MeshStandardMaterial({
    map: tx.signMap, bumpMap: tx.metalBump, bumpScale: 0.008,
    color: 0xd6d2c8, roughness: 0.64, metalness: 0.24,
  });
  const matAwning = new THREE.MeshStandardMaterial({
    map: tx.corrugatedMap, bumpMap: tx.metalBump, bumpScale: 0.018,
    color: 0xc4b8b0, roughness: 0.76, metalness: 0.28,
  });
  const matTrashCan = new THREE.MeshStandardMaterial({
    map: tx.binMap, bumpMap: tx.metalBump, bumpScale: 0.014,
    color: 0xd4dad6, roughness: 0.76, metalness: 0.32,
  });
  const matCone = new THREE.MeshStandardMaterial({
    map: tx.coneMap, bumpMap: tx.metalBump, bumpScale: 0.008,
    color: 0xdedbd6, roughness: 0.72, metalness: 0.06,
  });
  const matPlanter = new THREE.MeshStandardMaterial({
    map: tx.planterMap, bumpMap: tx.stoneBump, bumpScale: 0.018,
    color: 0xdad2ca, roughness: 0.90, metalness: 0.02,
  });
  const matCinderblock = new THREE.MeshStandardMaterial({
    map: tx.stoneMap, bumpMap: tx.stoneBump, bumpScale: 0.026,
    color: 0xb5b8b4, roughness: 0.95, metalness: 0.02,
  });
  const matMilkCrate = new THREE.MeshStandardMaterial({
    map: tx.milkCrateMap, bumpMap: tx.woodBump, bumpScale: 0.012,
    color: 0xd0d6dc, roughness: 0.74, metalness: 0.08,
  });
  const matStool = new THREE.MeshStandardMaterial({
    map: tx.woodCrateMap, bumpMap: tx.woodBump, bumpScale: 0.016,
    color: 0xc2b49f, roughness: 0.86, metalness: 0.04,
  });
  const matDriftwood = new THREE.MeshStandardMaterial({
    map: tx.woodDarkMap, bumpMap: tx.woodBump, bumpScale: 0.024,
    color: 0xbfb4a4, roughness: 0.94, metalness: 0.01,
  });
  const matMarker = new THREE.MeshStandardMaterial({
    map: tx.signMap, bumpMap: tx.woodBump, bumpScale: 0.012,
    color: 0xd2cbc0, roughness: 0.72, metalness: 0.14,
  });

  // Fixed-dimension compound geometries keep `writeInstanceMatrix` (scalar `scale = 1`)
  // visually locked 1:1 with each piece's Cannon.Box halfExtents.
  const SHAPES = {
    crate:       { dims: [0.58, 0.46, 0.58], geo: _buildCrateGeo(0.58, 0.46, 0.58),          mat: matCrate,       propType: 'crate' },
    plank:       { dims: [1.95, 0.07, 0.28], geo: _tpBox(1.95, 0.07, 0.28),                  mat: matPlank,       propType: 'plank' },
    bucket:      { dims: [0.34, 0.38, 0.34], geo: _buildBucketGeo(0.17, 0.13, 0.38),         mat: matBucket,      propType: 'crate' },
    can:         { dims: [0.18, 0.24, 0.18], geo: _buildCanGeo(0.09, 0.24),                  mat: matCan,         propType: 'stone' },
    drum:        { dims: [0.56, 0.86, 0.56], geo: _buildDrumGeo(0.28, 0.86),                 mat: matDrum,        propType: 'crate' },
    pallet:      { dims: [1.15, 0.14, 0.96], geo: _buildPalletGeo(1.15, 0.14, 0.96),         mat: matPallet,      propType: 'plank' },
    stone:       { dims: [0.44, 0.15, 0.36], geo: _buildStoneGeo(0.44, 0.15, 0.36),          mat: matStone,       propType: 'stone' },
    sawhorse:    { dims: [0.22, 0.72, 0.62], geo: _buildSawhorseGeo(0.22, 0.72, 0.62),       mat: matSawhorse,    propType: 'plank' },
    glass:       { dims: [1.55, 1.35, 0.06], geo: _tpBox(1.55, 1.35, 0.06),                  mat: matGlass,       propType: 'block' },
    trim:        { dims: [0.56, 0.44, 0.22], geo: _buildTrimGeo(0.56, 0.44, 0.22),           mat: matTrim,        propType: 'crate' },
    sign:        { dims: [1.18, 0.52, 0.07], geo: _tpBox(1.18, 0.52, 0.07),                  mat: matSign,        propType: 'plank' },
    awning:      { dims: [2.25, 0.12, 0.92], geo: _buildAwningGeo(2.25, 0.12, 0.92),         mat: matAwning,      propType: 'plank' },
    trashcan:    { dims: [0.48, 0.86, 0.48], geo: _buildTrashCanGeo(0.24, 0.20, 0.86),       mat: matTrashCan,    propType: 'crate' },
    cone:        { dims: [0.36, 0.66, 0.36], geo: _buildConeGeo(0.36, 0.66),                 mat: matCone,        propType: 'crate' },
    planter:     { dims: [0.38, 0.40, 0.38], geo: _buildPlanterGeo(0.19, 0.14, 0.40),        mat: matPlanter,     propType: 'stone' },
    cinderblock: { dims: [0.40, 0.20, 0.20], geo: _buildCinderblockGeo(0.40, 0.20, 0.20),    mat: matCinderblock, propType: 'stone' },
    milk_crate:  { dims: [0.36, 0.32, 0.36], geo: _buildMilkCrateGeo(0.36, 0.32, 0.36),      mat: matMilkCrate,   propType: 'crate' },
    stool:       { dims: [0.38, 0.46, 0.34], geo: _buildStoolGeo(0.38, 0.46, 0.34),          mat: matStool,       propType: 'plank' },
    driftwood:   { dims: [0.14, 0.12, 1.04], geo: _buildDriftwoodGeo(1.04),                  mat: matDriftwood,   propType: 'branch' },
    marker:      { dims: [0.32, 0.76, 0.24], geo: _buildMarkerGeo(0.32, 0.76, 0.24),         mat: matMarker,      propType: 'plank' },
  };

  // Stage all definitions first so every InstancedMesh pool allocates exact tight capacity
  const stagedClusters = [];
  const stagedFixtures = [];
  const shapeCounts = {};
  function _countShape(k) { shapeCounts[k] = (shapeCounts[k] || 0) + 1; }

  let convertedCount = 0;
  let pocketCount = 0;
  let multiClusterCount = 0;

  function stageCluster(id, label, cx, cz, yaw, specs, meta) {
    const valid = [];
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      if (!SHAPES[sp.shape]) continue;
      _countShape(sp.shape);
      valid.push(sp);
    }
    if (!valid.length) return;
    stagedClusters.push({ id, label, cx, cz, yaw: yaw || 0, specs: valid, meta: meta || {} });
    if (meta && meta.converted) convertedCount += valid.length;
    else if (meta && meta.pocket) pocketCount += valid.length;
    else multiClusterCount++;
  }

  function stagePocket(id, shapeKey, wx, wz, ry, mass, opts) {
    if (!SHAPES[shapeKey]) return;
    const o = opts || {};
    const sh = SHAPES[shapeKey];
    const spec = {
      shape: shapeKey,
      dx: 0,
      dz: 0,
      y: o.y !== undefined ? o.y : sh.dims[1] * 0.5,
      rx: o.rx || 0,
      ry: 0,
      rz: o.rz || 0,
      mass: mass !== undefined ? mass : 1.5,
      grounded: o.grounded !== false,
      padY: o.padY,
    };
    stageCluster(id, o.label || shapeKey, wx, wz, ry || 0, [spec], {
      pocket: !o.converted,
      converted: !!o.converted,
      boundR: Math.max(1.2, Math.max(sh.dims[0], sh.dims[1], sh.dims[2]) + 0.4),
    });
  }

  function stageFixture(id, label, fragileKind, shapeKey, wx, yOff, wz, rx, ry, rz, mass, nx, ny, nz) {
    if (!SHAPES[shapeKey]) return;
    _countShape(shapeKey);
    stagedFixtures.push({ id, label, fragileKind, shapeKey, wx, yOff, wz, rx, ry, rz, mass, nx, ny, nz });
  }

  // =========================================================================
  // 1. CONTEXTUAL LEVEL 1 TOPPLEABLE PROP CLUSTERS (tight against parent walls)
  //    NOTE: Keep `valley_diner_alley` at index 0 & `river_edge_cairn` ID intact.
  // =========================================================================

  // Cluster A: Behind Valley Diner (TM-01 rear service wall, local (2.0, -6.92), rotY -0.05)
  stageCluster('valley_diner_alley', 'Valley Diner Delivery Stack', 4.34, 636.23, -0.05, [
    { shape: 'crate',  dx: -0.68, dz:  0.00, y: 0.23, ry:  0.04, mass: 3.2, grounded: false },
    { shape: 'crate',  dx:  0.68, dz:  0.02, y: 0.23, ry: -0.05, mass: 3.2, grounded: false },
    { shape: 'plank',  dx:  0.00, dz:  0.01, y: 0.50, ry:  0.01, mass: 2.4, grounded: false },
    { shape: 'crate',  dx: -0.34, dz:  0.00, y: 0.77, ry:  0.08, mass: 2.6, grounded: false },
    { shape: 'bucket', dx:  0.34, dz:  0.02, y: 0.73, ry:  0.20, mass: 0.9, grounded: false },
    { shape: 'bucket', dx:  0.36, dz:  0.03, y: 1.11, ry: -0.35, mass: 0.85, grounded: false },
    { shape: 'can',    dx: -0.38, dz:  0.05, y: 1.12, ry:  0.10, mass: 0.40, grounded: false },
    { shape: 'can',    dx: -0.22, dz: -0.04, y: 1.12, ry: -0.40, mass: 0.40, grounded: false },
  ], { padY: 0.032 });

  // Cluster B: Behind Pine St. Market (TM-02 rear brick wall, local (-0.9, -6.72), rotY -0.07)
  stageCluster('market_produce_stack', 'Pine St. Market Produce Pyramid', 21.07, 639.86, -0.07, [
    { shape: 'crate',  dx: -0.62, dz:  0.00, y: 0.23, ry:  0.03, mass: 3.0, grounded: false },
    { shape: 'crate',  dx:  0.00, dz:  0.02, y: 0.23, ry: -0.02, mass: 3.0, grounded: false },
    { shape: 'crate',  dx:  0.62, dz: -0.01, y: 0.23, ry:  0.04, mass: 3.0, grounded: false },
    { shape: 'crate',  dx: -0.31, dz:  0.01, y: 0.69, ry: -0.04, mass: 2.4, grounded: false },
    { shape: 'crate',  dx:  0.31, dz:  0.00, y: 0.69, ry:  0.05, mass: 2.4, grounded: false },
    { shape: 'crate',  dx:  0.00, dz:  0.01, y: 1.15, ry:  0.02, mass: 2.1, grounded: false },
    { shape: 'bucket', dx:  1.16, dz:  0.06, y: 0.19, ry:  0.15, mass: 0.95, grounded: false },
    { shape: 'bucket', dx:  1.17, dz:  0.06, y: 0.57, ry: -0.22, mass: 0.85, grounded: false },
  ], { padY: 0.032 });

  // Cluster C: Municipal Works Garage west concrete wall (Band 3 CF-02, x: -42, z: 348 -> west wall x: -56.14, z: 347.50)
  stageCluster('works_yard_apron', 'Municipal Works Utility Stack', -56.14, 347.50, -Math.PI * 0.5, [
    { shape: 'sawhorse', dx: -0.72, dz:  0.00, y: 0.36, ry:  0.02, mass: 2.8, grounded: false },
    { shape: 'sawhorse', dx:  0.72, dz:  0.00, y: 0.36, ry: -0.02, mass: 2.8, grounded: false },
    { shape: 'plank',    dx:  0.00, dz:  0.00, y: 0.76, ry:  0.00, mass: 2.6, grounded: false },
    { shape: 'can',      dx: -0.25, dz:  0.02, y: 0.92, ry:  0.12, mass: 0.55, grounded: false },
    { shape: 'can',      dx:  0.18, dz: -0.02, y: 0.92, ry: -0.30, mass: 0.55, grounded: false },
    { shape: 'drum',     dx:  1.42, dz:  0.06, y: 0.43, ry:  0.00, mass: 6.2, grounded: false },
    { shape: 'drum',     dx:  1.43, dz:  0.06, y: 1.29, ry:  0.25, mass: 5.4, grounded: false },
    { shape: 'pallet',   dx: -1.36, dz: -0.18, y: 0.52, rx:  0.00, ry:  0.08, rz: 1.28, mass: 4.4, grounded: false },
  ], { padY: 0.040 });

  // Cluster D: Bridgehead Cedar Cottage west wall (RF-03, local (3.55, -1.35))
  stageCluster('river_edge_cairn', 'Cottage Side Stone & Crate Stack', 24.36, 683.10, -Math.PI * 0.5 - 0.07, [
    { shape: 'stone',  dx: -0.20, dz:  0.00, y: 0.08, ry:  0.12, mass: 1.4, grounded: false },
    { shape: 'stone',  dx: -0.18, dz: -0.01, y: 0.23, ry: -0.28, mass: 1.1, grounded: false },
    { shape: 'stone',  dx: -0.21, dz:  0.01, y: 0.38, ry:  0.42, mass: 0.85, grounded: false },
    { shape: 'crate',  dx:  0.76, dz:  0.04, y: 0.23, ry: -0.06, mass: 2.2, grounded: false },
    { shape: 'plank',  dx:  0.26, dz:  0.02, y: 0.50, ry: -0.03, mass: 2.0, grounded: false },
    { shape: 'can',    dx:  0.14, dz:  0.02, y: 0.66, ry:  0.05, mass: 0.35, grounded: false },
    { shape: 'can',    dx:  0.36, dz:  0.03, y: 0.66, ry: -0.18, mass: 0.35, grounded: false },
    { shape: 'can',    dx:  0.25, dz:  0.02, y: 0.90, ry:  0.30, mass: 0.32, grounded: false },
  ], { padY: 0.016 });

  // Cluster E: Freight Depot 01 south wall east of dispatcher door (Band 3 CF-01, x: 42, z: 350 -> x: 51.55, z: 355.68)
  stageCluster('freight_dock_stack', 'Freight Depot Loading Stack', 51.55, 355.68, 0, [
    { shape: 'crate',  dx: -0.32, dz:  0.00, y: 0.23, ry:  0.04, mass: 3.1, grounded: false },
    { shape: 'crate',  dx: -0.30, dz:  0.02, y: 0.69, ry: -0.05, mass: 2.5, grounded: false },
    { shape: 'drum',   dx:  0.42, dz:  0.02, y: 0.43, ry:  0.00, mass: 5.8, grounded: false },
    { shape: 'bucket', dx:  0.43, dz:  0.02, y: 1.05, ry:  0.22, mass: 0.9, grounded: false },
    { shape: 'pallet', dx: -0.98, dz: -0.20, y: 0.52, rx: -1.30, ry:  0.02, rz: 0.00, mass: 4.2, grounded: false },
  ], { padY: 0.040 });

  // =========================================================================
  // 2. CONVERTED EXISTING STATIC TOWN PROPS (trash cans & threshold cones)
  // =========================================================================
  const anchors = (typeof SOUTH_TOWN_TK_ANCHORS !== 'undefined' && SOUTH_TOWN_TK_ANCHORS) ? SOUTH_TOWN_TK_ANCHORS : null;
  const _mainZ = (x) => (typeof townMainStreetZ === 'function')
    ? townMainStreetZ(x)
    : (664.0 + 4.2 * Math.sin(x * 0.016) + 1.6 * Math.sin(x * 0.034));
  const _mainFrame = (x) => {
    const z = _mainZ(x);
    const dz = _mainZ(x + 0.5) - _mainZ(x - 0.5);
    const len = Math.hypot(1.0, dz) || 1;
    return { x, z, tx: 1.0 / len, tz: dz / len, nx: -dz / len, nz: 1.0 / len, yaw: -Math.atan2(dz, 1.0) };
  };
  const _connX = (z) => {
    if (typeof townConnectorX === 'function') return townConnectorX(z);
    if (z <= 556.0) return 0.0;
    if (z >= 655.0) return -22.0;
    const t = Math.max(0, Math.min(1, (z - 556.0) / 99.0));
    return -22.0 * (t * t * (3 - 2 * t));
  };
  const _connHW = (z) => {
    const t = Math.max(0, Math.min(1, (z - 210.0) / 38.0));
    return 5.5 + 1.5 * (1.0 - t * t * (3 - 2 * t));
  };

  // 2a. 9 Main Street sidewalk trash cans (converted from south_town.js static mesh)
  const fallbackBinSpecs = [
    { x: -39.5, side: -1 }, { x: 4.8, side: -1 }, { x: 24.5, side: -1 },
    { x: 63.8, side: -1 }, { x: 84.5, side: -1 }, { x: -76.5, side: -1 },
    { x: -31.5, side: 1 }, { x: 28.5, side: 1 }, { x: 58.5, side: 1 },
  ];
  const trashList = (anchors && anchors.trashCans && anchors.trashCans.length)
    ? anchors.trashCans
    : fallbackBinSpecs.map((sp) => {
        const f = _mainFrame(sp.x);
        const off = sp.side * 6.95;
        return { x: f.x + f.nx * off, z: f.z + f.nz * off, ry: f.yaw };
      });
  for (let i = 0; i < trashList.length; i++) {
    const tb = trashList[i];
    stagePocket('conv_trashcan_' + i, 'trashcan', tb.x, tb.z, tb.ry || 0, 5.5, {
      converted: true,
      label: 'Sidewalk Trash Can',
    });
  }

  // 2b. 3 City-Entry Threshold traffic cones (converted from south_river.js static meshes)
  const coneList = (anchors && anchors.cones && anchors.cones.length)
    ? anchors.cones
    : [
        { x: -7.52, z: 215.1, ry: 0.0 },
        { x:  7.68, z: 216.3, ry: 0.7 },
        { x:  7.05, z: 220.6, ry: 1.4 },
      ];
  for (let i = 0; i < coneList.length; i++) {
    const tc = coneList[i];
    stagePocket('conv_thresh_cone_' + i, 'cone', tc.x, tc.z, tc.ry || 0, 2.2, {
      converted: true,
      label: 'Traffic Cone',
    });
  }

  // =========================================================================
  // 3. CONTEXTUAL STOREFRONT, PORCH & CITY-FRINGE YARD POCKET PROPS
  //    Strictly anchored in parcel-local coordinates to real walls/steps/fences.
  // =========================================================================
  const PARCEL_FALLBACK = [
    { id: 'RF-01', x: -34.0, z: 679.5, rotY:  0.08, frontDir: 'north', surface: 'yard_gravel' },
    { id: 'RF-02', x: -66.0, z: 676.5, rotY:  0.05, frontDir: 'north', surface: 'yard_turf' },
    { id: 'RF-03', x:  28.0, z: 682.0, rotY: -0.07, frontDir: 'north', surface: 'yard_gravel' },
    { id: 'RF-04', x:  60.0, z: 683.2, rotY: -0.04, frontDir: 'north', surface: 'yard_turf' },
    { id: 'TM-01', x:   2.0, z: 643.0, rotY: -0.05, frontDir: 'south', surface: 'concrete' },
    { id: 'TM-02', x:  21.5, z: 646.5, rotY: -0.07, frontDir: 'south', surface: 'concrete' },
    { id: 'TM-03', x:  61.0, z: 648.5, rotY: -0.03, frontDir: 'south', surface: 'concrete' },
    { id: 'TM-04', x:  85.5, z: 646.0, rotY:  0.02, frontDir: 'south', surface: 'concrete' },
    { id: 'TM-05', x: -42.5, z: 641.5, rotY:  0.08, frontDir: 'south', surface: 'concrete' },
    { id: 'TM-06', x: -80.0, z: 641.0, rotY:  0.03, frontDir: 'south', surface: 'concrete' },
    { id: 'CF-01', x:  42.0, z: 350.0, rotY:  0.00, frontDir: 'south', surface: 'industrial_concrete' },
    { id: 'CF-02', x: -42.0, z: 348.0, rotY:  0.00, frontDir: 'south', surface: 'industrial_concrete' },
    { id: 'CF-03', x:  42.0, z: 388.0, rotY:  0.00, frontDir: 'south', surface: 'industrial_gravel' },
  ];
  const parcelSrc = (typeof SOUTH_RIVER_TOWN_PARCELS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_PARCELS))
    ? SOUTH_RIVER_TOWN_PARCELS : PARCEL_FALLBACK;
  const parcelMap = {};
  for (let i = 0; i < parcelSrc.length; i++) parcelMap[parcelSrc[i].id] = parcelSrc[i];

  function _parcelPadY(surface) {
    if (surface === 'concrete') return 0.032;
    if (surface === 'industrial_concrete') return 0.040;
    return 0.016;
  }

  function _parcelWorld(pid, lx, lz, localRy) {
    const p = parcelMap[pid];
    if (!p) return null;
    const yaw = (p.rotY || 0) + (p.frontDir === 'north' ? Math.PI : 0);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return {
      x: p.x + lx * c + lz * s,
      z: p.z - lx * s + lz * c,
      ry: yaw + (localRy || 0),
      padY: _parcelPadY(p.surface),
    };
  }

  function addParcelProp(pid, tag, shapeKey, lx, lz, localRy, mass, opts) {
    const w = _parcelWorld(pid, lx, lz, localRy);
    if (!w) return;
    stagePocket('pkt_' + pid + '_' + tag, shapeKey, w.x, w.z, w.ry, mass, Object.assign({ padY: w.padY }, opts || {}));
  }

  function addParcelPair(pid, tag, lx, lz, localRy, specs) {
    const w = _parcelWorld(pid, lx, lz, localRy);
    if (!w) return;
    stageCluster('pkt_' + pid + '_' + tag, pid + ' ' + tag, w.x, w.z, w.ry, specs, {
      pocket: true,
      padY: w.padY,
      boundR: 1.6,
    });
  }

  // ---- Riverfront Storefronts & Cottages (RF-01..RF-04) ----
  // RF-01 Riverbend Provisions: porch crates/bucket, entry planter, backyard shed stool/milk crate, fence pocket
  addParcelProp('RF-01', 'porch_planter', 'planter', -7.45, 4.45, 0.25, 4.2);
  addParcelPair('RF-01', 'porch_crates', 3.55, 4.25, 0.06, [
    { shape: 'crate',  dx: 0.00, dz: 0.00, y: 0.23, ry:  0.04, mass: 2.9, grounded: false },
    { shape: 'bucket', dx: 0.56, dz: 0.04, y: 0.19, ry: -0.25, mass: 0.95, grounded: false },
    { shape: 'can',    dx: 0.04, dz: 0.02, y: 0.58, ry:  0.35, mass: 0.40, grounded: false },
  ]);
  addParcelProp('RF-01', 'shed_stool', 'stool', 4.55, -0.95, 0.22, 2.3);
  addParcelProp('RF-01', 'shed_milk', 'milk_crate', 4.55, -1.68, -0.08, 1.4);
  addParcelProp('RF-01', 'fence_stone', 'stone', 10.25, 2.15, 0.60, 1.4);

  // RF-02 West Creek Cottage: porch planters, shed crate & bucket, west fence stool & stone
  addParcelProp('RF-02', 'porch_planter_w', 'planter', -3.75, 5.82, 0.12, 4.1);
  addParcelProp('RF-02', 'porch_planter_e', 'planter', -0.15, 5.82, -0.35, 4.1);
  addParcelPair('RF-02', 'shed_stack', 4.15, -1.05, 0.05, [
    { shape: 'crate',  dx: 0.00, dz:  0.00, y: 0.23, ry: 0.08, mass: 2.8, grounded: false },
    { shape: 'bucket', dx: 0.02, dz: -0.62, y: 0.19, ry: 0.20, mass: 0.9, grounded: false },
  ]);
  addParcelProp('RF-02', 'fence_stool', 'stool', -10.50, 3.55, 0.18, 2.3);
  addParcelProp('RF-02', 'fence_stone', 'stone', -10.45, 2.75, 1.10, 1.3);

  // RF-03 Bridgehead Cedar Cottage (already has 8-pc side wall stack): front porch planter/stool & fence bucket
  addParcelProp('RF-03', 'porch_planter', 'planter', -0.05, 4.32, 0.40, 4.0);
  addParcelProp('RF-03', 'porch_stool', 'stool', -4.85, 3.82, -0.15, 2.2);
  addParcelPair('RF-03', 'fence_corner', 9.32, 3.05, 0.10, [
    { shape: 'bucket', dx: 0.00, dz:  0.00, y: 0.19, ry: 0.15, mass: 0.9, grounded: false },
    { shape: 'stone',  dx: 0.08, dz: -0.52, y: 0.08, ry: 0.50, mass: 1.2, grounded: false },
  ]);

  // RF-04 East Lakefront Cabin & Storage Bay: porch planter, barn-door crate/bucket/cinderblock, west fence stool
  addParcelProp('RF-04', 'porch_planter', 'planter', -0.60, 4.18, -0.20, 4.1);
  addParcelProp('RF-04', 'barn_crate', 'crate', 2.30, 2.74, 0.05, 3.0);
  addParcelPair('RF-04', 'barn_right', 6.90, 2.74, 0.04, [
    { shape: 'bucket',      dx: 0.00, dz: 0.00, y: 0.19, ry:  0.30, mass: 0.95, grounded: false },
    { shape: 'cinderblock', dx: 0.04, dz: 0.52, y: 0.10, ry: -0.12, mass: 6.4, grounded: false },
  ]);
  addParcelProp('RF-04', 'fence_stool', 'stool', -10.50, 2.95, 0.25, 2.3);
  addParcelProp('RF-04', 'fence_drift', 'driftwood', -10.42, 1.95, 0.08, 0.95);

  // ---- Main Street Storefronts (TM-01..TM-06) ----
  // TM-01 Valley Diner (already has 8-pc rear stack): front planters, corner stool, west wall milk crate + can
  addParcelProp('TM-01', 'front_planter_w', 'planter', -5.65, 3.30, 0.10, 4.3);
  addParcelProp('TM-01', 'front_planter_e', 'planter', -1.55, 3.30, -0.22, 4.3);
  addParcelProp('TM-01', 'front_stool', 'stool', 6.15, 3.32, 0.14, 2.4);
  addParcelPair('TM-01', 'west_wall_milk', -7.12, 0.85, Math.PI * 0.5, [
    { shape: 'milk_crate', dx: 0.00, dz: 0.00, y: 0.16, ry: 0.04, mass: 1.4, grounded: false },
    { shape: 'can',        dx: 0.03, dz: 0.02, y: 0.44, ry: 0.45, mass: 0.4, grounded: false },
  ]);

  // TM-02 Pine St. Market (already has 8-pc rear stack): front stacked milk crates, planter, east wall crate/bucket
  addParcelPair('TM-02', 'front_milk_stack', 1.25, 3.45, 0.05, [
    { shape: 'milk_crate', dx: 0.00, dz: 0.00, y: 0.16, ry:  0.04, mass: 1.4, grounded: false },
    { shape: 'milk_crate', dx: 0.02, dz: 0.01, y: 0.48, ry: -0.09, mass: 1.35, grounded: false },
  ]);
  addParcelProp('TM-02', 'front_planter', 'planter', -2.05, 3.45, 0.30, 4.2);
  addParcelPair('TM-02', 'east_wall_pocket', 6.72, 0.45, Math.PI * 0.5, [
    { shape: 'crate',  dx: 0.00, dz: 0.00, y: 0.23, ry: 0.06, mass: 2.9, grounded: false },
    { shape: 'bucket', dx: 0.62, dz: 0.03, y: 0.19, ry: 0.18, mass: 0.9, grounded: false },
  ]);

  // TM-03 East Mill Laundry: front stacked milk crates, bucket, planter, rear crate/stool/can
  addParcelPair('TM-03', 'front_milk', -6.35, 3.40, 0.03, [
    { shape: 'milk_crate', dx: 0.00, dz: 0.00, y: 0.16, ry:  0.02, mass: 1.4, grounded: false },
    { shape: 'milk_crate', dx: 0.01, dz: 0.02, y: 0.48, ry: -0.07, mass: 1.35, grounded: false },
  ]);
  addParcelProp('TM-03', 'front_bucket', 'bucket', -2.45, 3.40, 0.15, 0.95);
  addParcelProp('TM-03', 'front_planter', 'planter', 6.45, 3.40, -0.25, 4.2);
  addParcelPair('TM-03', 'rear_service', -1.80, -6.78, 0.0, [
    { shape: 'crate', dx:  0.00, dz: 0.00, y: 0.23, ry:  0.04, mass: 2.8, grounded: false },
    { shape: 'stool', dx:  0.76, dz: 0.02, y: 0.23, ry: -0.14, mass: 2.3, grounded: false },
    { shape: 'can',   dx: -0.05, dz: 0.03, y: 0.58, ry:  0.22, mass: 0.40, grounded: false },
  ]);

  // TM-04 Millward Hardware: front cinderblocks & cone, east receiving crate/bucket/cone, rear cinderblocks/pallet
  addParcelPair('TM-04', 'front_blocks', -5.55, 5.55, 0.04, [
    { shape: 'cinderblock', dx: 0.00, dz: 0.00, y: 0.10, ry:  0.02, mass: 6.5, grounded: false },
    { shape: 'cinderblock', dx: 0.02, dz: 0.01, y: 0.30, ry: -0.06, mass: 6.5, grounded: false },
  ]);
  addParcelProp('TM-04', 'front_cone', 'cone', -6.48, 5.62, 0.35, 2.2);
  addParcelProp('TM-04', 'east_crate', 'crate', 7.22, 1.35, 0.06, 3.1);
  addParcelPair('TM-04', 'east_receiving', 7.22, -3.70, Math.PI * 0.5, [
    { shape: 'bucket', dx: 0.00, dz: 0.00, y: 0.19, ry: 0.10, mass: 0.95, grounded: false },
    { shape: 'cone',   dx: 0.62, dz: 0.04, y: 0.33, ry: 0.40, mass: 2.2, grounded: false },
  ]);
  addParcelPair('TM-04', 'rear_yard', 1.45, -7.32, 0.0, [
    { shape: 'pallet',      dx: 0.00, dz: 0.00, y: 0.07, ry: 0.02, mass: 4.3, grounded: false },
    { shape: 'cinderblock', dx: 0.22, dz: 0.05, y: 0.24, ry: 0.15, mass: 6.4, grounded: false },
  ]);

  // TM-05 Post & Civic Office: portico planters, west wall milk crate & bucket, rear crate + can
  addParcelProp('TM-05', 'step_planter_w', 'planter', -2.55, 4.35, 0.08, 4.3);
  addParcelProp('TM-05', 'step_planter_e', 'planter',  2.15, 3.48, -0.18, 4.3);
  addParcelPair('TM-05', 'west_wall', -6.70, -1.25, Math.PI * 0.5, [
    { shape: 'milk_crate', dx: 0.00, dz: 0.00, y: 0.16, ry: 0.05, mass: 1.4, grounded: false },
    { shape: 'bucket',     dx: 0.58, dz: 0.02, y: 0.19, ry: 0.25, mass: 0.9, grounded: false },
  ]);
  addParcelPair('TM-05', 'rear_service', 0.65, -6.58, 0.0, [
    { shape: 'crate', dx: 0.00, dz: 0.00, y: 0.23, ry: 0.03, mass: 2.9, grounded: false },
    { shape: 'can',   dx: 0.04, dz: 0.02, y: 0.58, ry: 0.40, mass: 0.4, grounded: false },
  ]);

  // TM-06 West Creek Cafe: front cafe planters & folding stools, east stairwell milk crates, rear service
  addParcelProp('TM-06', 'cafe_planter_w', 'planter', -3.25, 3.40, 0.15, 4.2);
  addParcelProp('TM-06', 'cafe_planter_e', 'planter', -0.05, 3.40, -0.30, 4.2);
  addParcelProp('TM-06', 'cafe_stool_1', 'stool', -5.75, 3.42, 0.12, 2.3);
  addParcelProp('TM-06', 'cafe_stool_2', 'stool', -6.48, 3.42, -0.18, 2.3);
  addParcelPair('TM-06', 'east_milk', 6.55, 3.42, 0.02, [
    { shape: 'milk_crate', dx: 0.00, dz: 0.00, y: 0.16, ry:  0.04, mass: 1.4, grounded: false },
    { shape: 'milk_crate', dx: 0.01, dz: 0.01, y: 0.48, ry: -0.08, mass: 1.35, grounded: false },
  ]);
  addParcelPair('TM-06', 'rear_service', 1.85, -6.78, 0.0, [
    { shape: 'crate',  dx: 0.00, dz: 0.00, y: 0.23, ry: 0.04, mass: 2.8, grounded: false },
    { shape: 'bucket', dx: 0.56, dz: 0.04, y: 0.19, ry: 0.20, mass: 0.9, grounded: false },
  ]);

  // ---- City-Fringe Yards (CF-01..CF-03) ----
  // CF-01 Freight Depot 01 (already has 5-pc east wall stack): bay cones, west pier blocks/pallet/bucket, mid pier drum, rear blocks
  addParcelProp('CF-01', 'bay1_cone', 'cone', -9.98, 5.75, 0.25, 2.2);
  addParcelProp('CF-01', 'bay3_cone', 'cone',  5.18, 5.75, 0.90, 2.2);
  addParcelPair('CF-01', 'west_wall_blocks', -11.15, 3.25, Math.PI * 0.5, [
    { shape: 'cinderblock', dx: -0.25, dz: 0.00, y: 0.10, ry:  0.04, mass: 6.5, grounded: false },
    { shape: 'cinderblock', dx: -0.23, dz: 0.01, y: 0.30, ry: -0.05, mass: 6.5, grounded: false },
    { shape: 'bucket',      dx:  0.42, dz: 0.04, y: 0.19, ry:  0.18, mass: 0.95, grounded: false },
  ]);
  addParcelPair('CF-01', 'bay_pier_drum', 0.20, 5.62, 0.0, [
    { shape: 'drum', dx: 0.00, dz: 0.00, y: 0.43, ry: 0.12, mass: 5.8, grounded: false },
    { shape: 'can',  dx: 0.05, dz: 0.02, y: 0.98, ry: 0.40, mass: 0.45, grounded: false },
  ]);
  addParcelPair('CF-01', 'north_wall', -4.40, -10.05, 0.0, [
    { shape: 'crate',       dx: 0.00, dz: 0.00, y: 0.23, ry: 0.05, mass: 3.1, grounded: false },
    { shape: 'cinderblock', dx: 0.65, dz: 0.04, y: 0.10, ry: 0.12, mass: 6.4, grounded: false },
    { shape: 'cone',        dx: -0.68, dz: 0.05, y: 0.33, ry: 0.60, mass: 2.2, grounded: false },
  ]);

  // CF-02 Municipal Works Garage & Utility Yard (already has 8-pc west wall stack): bay cones, pier blocks, open-gate yard props
  addParcelProp('CF-02', 'bay1_cone', 'cone', -11.70, 3.05, 0.40, 2.2);
  addParcelProp('CF-02', 'bay2_cone', 'cone',  -1.02, 3.05, 1.15, 2.2);
  addParcelPair('CF-02', 'bay_pier_blocks', -6.30, 2.95, 0.0, [
    { shape: 'cinderblock', dx: 0.00, dz: 0.00, y: 0.10, ry:  0.03, mass: 6.5, grounded: false },
    { shape: 'cinderblock', dx: 0.02, dz: 0.01, y: 0.30, ry: -0.05, mass: 6.5, grounded: false },
    { shape: 'bucket',      dx: 0.46, dz: 0.04, y: 0.19, ry:  0.22, mass: 0.95, grounded: false },
  ]);
  addParcelPair('CF-02', 'yard_fence_gate', 9.20, 9.65, 0.0, [
    { shape: 'drum',       dx: 0.00, dz: 0.00, y: 0.43, ry: 0.00, mass: 5.9, grounded: false },
    { shape: 'cone',       dx: 0.62, dz: 0.10, y: 0.33, ry: 0.45, mass: 2.2, grounded: false },
    { shape: 'milk_crate', dx: -0.58, dz: 0.04, y: 0.16, ry: 0.08, mass: 1.4, grounded: false },
  ]);
  addParcelProp('CF-02', 'yard_fence_west', 'cinderblock', 4.72, 8.60, 0.12, 6.4);
  addParcelProp('CF-02', 'office_bin', 'trashcan', 3.45, 2.92, 0.0, 5.4);

  // CF-03 Grid Substation 04: depot wall crates/cones/blocks/drums, substation fence pallet & cone
  addParcelPair('CF-03', 'west_bay_stack', -8.45, 2.18, 0.0, [
    { shape: 'crate',  dx: 0.00, dz: 0.00, y: 0.23, ry:  0.04, mass: 3.1, grounded: false },
    { shape: 'crate',  dx: 0.02, dz: 0.01, y: 0.69, ry: -0.06, mass: 2.6, grounded: false },
    { shape: 'bucket', dx: 0.56, dz: 0.04, y: 0.19, ry:  0.25, mass: 0.95, grounded: false },
  ]);
  addParcelProp('CF-03', 'bay_cone', 'cone', -7.22, 2.28, 0.30, 2.2);
  addParcelPair('CF-03', 'mid_pier', -0.75, 2.18, 0.0, [
    { shape: 'cinderblock', dx: 0.00, dz: 0.00, y: 0.10, ry: 0.02, mass: 6.5, grounded: false },
    { shape: 'cinderblock', dx: 0.01, dz: 0.01, y: 0.30, ry: -0.04, mass: 6.5, grounded: false },
    { shape: 'drum',        dx: 0.60, dz: 0.04, y: 0.43, ry: 0.15, mass: 5.9, grounded: false },
  ]);
  addParcelPair('CF-03', 'fence_corner', -1.32, 7.65, Math.PI * 0.5, [
    { shape: 'pallet',      dx: 0.00, dz: 0.00, y: 0.07, ry: 0.04, mass: 4.3, grounded: false },
    { shape: 'cinderblock', dx: 0.24, dz: 0.05, y: 0.24, ry: 0.12, mass: 6.4, grounded: false },
    { shape: 'cone',        dx: -0.78, dz: 0.08, y: 0.33, ry: 0.50, mass: 2.2, grounded: false },
  ]);
  addParcelProp('CF-03', 'east_wall_drum', 'drum', 5.38, -1.55, 0.20, 5.8);
  addParcelProp('CF-03', 'east_wall_bucket', 'bucket', 5.38, -2.30, -0.30, 0.95);

  // ---- Band 2 & Band 3 Commercial Strip / Gas Station / Auto Edge Loose TK Props ----
  addParcelProp('B2-GAS1', 'lot_cone_w', 'cone', -10.5, 9.2, 0.25, 2.2);
  addParcelProp('B2-GAS1', 'lot_cone_e', 'cone',  10.5, 9.2, 0.70, 2.2);
  addParcelProp('B2-GAS1', 'shop_bin', 'trashcan', -7.2, -2.5, 0.0, 5.4);
  addParcelPair('B2-GAS1', 'oil_drums', 8.8, -6.2, 0.10, [
    { shape: 'drum',   dx: 0.0, dz: 0.0, y: 0.43, ry: 0.15, mass: 5.8, grounded: false },
    { shape: 'bucket', dx: 0.65, dz: 0.1, y: 0.19, ry: -0.2, mass: 0.95, grounded: false },
  ]);
  addParcelProp('B2-STRIP', 'plaza_planter_w', 'planter', -11.5, 5.4, 0.0, 4.3);
  addParcelProp('B2-STRIP', 'plaza_planter_e', 'planter',  11.5, 5.4, 0.0, 4.3);
  addParcelProp('B2-STRIP', 'plaza_bin', 'trashcan', 0.0, 5.6, 0.0, 5.5);
  addParcelPair('B2-STRIP', 'rear_crates', -8.0, -7.8, 0.0, [
    { shape: 'crate',      dx: 0.0, dz: 0.0, y: 0.23, ry: 0.05, mass: 3.0, grounded: false },
    { shape: 'milk_crate', dx: 0.6, dz: 0.04, y: 0.16, ry: -0.1, mass: 1.4, grounded: false },
  ]);
  addParcelProp('B2-PARK-W', 'park_bin', 'trashcan', 9.2, 6.4, 0.0, 5.4);
  addParcelProp('B2-PARK-W', 'park_stone', 'stone', -4.2, -3.6, 0.5, 1.4);
  addParcelProp('B3-AUTO', 'bay_cone_w', 'cone', -9.4, 8.8, 0.3, 2.2);
  addParcelProp('B3-AUTO', 'bay_cone_e', 'cone',  9.4, 8.8, 1.1, 2.2);
  addParcelPair('B3-AUTO', 'tire_stack_side', -10.8, -2.5, Math.PI * 0.5, [
    { shape: 'drum',        dx: 0.0, dz: 0.0, y: 0.43, ry: 0.0, mass: 6.0, grounded: false },
    { shape: 'cinderblock', dx: 0.72, dz: 0.04, y: 0.10, ry: 0.1, mass: 6.5, grounded: false },
  ]);

  // =========================================================================
  // 4. ROAD SHOULDER, EMBANKMENT & BIN-CORNER POCKET PROPS (z = 210..808)
  //    Keep the bridge deck/sidewalks (z = 696..750) completely quiet (ONLY
  //    the original overturned bucket & "NO LOITERING" sign stay on the bridge).
  //    Avoid lining clean concrete sidewalks with loose rocks or lone props.
  // =========================================================================

  // 4a. South outskirts gravel shoulders (z = 754..806) & north embankment toes
  //     (outside concrete bridge/stem sidewalks; no extra props on z = 696..750)
  const shoulderCorridorSpecs = [
    // Natural embankment stones tucked off the north bridge-stem sidewalk onto grass/dirt bank
    { id: 'nbank_w1', shape: 'stone',     x: -9.55, z: 693.4, ry: 0.85, mass: 1.3 },
    { id: 'nbank_e1', shape: 'stone',     x:  9.48, z: 692.6, ry: 1.60, mass: 1.3 },

    // South outskirts gravel/dirt approach shoulders (z = 754..806; complements 8 south_river props)
    { id: 'sapp_1',   shape: 'marker',    x: -7.25, z: 754.2, ry: -0.05, mass: 3.4 },
    { id: 'sapp_2',   shape: 'driftwood', x:  7.05, z: 757.9, ry:  0.22, mass: 0.95 },
    { id: 'sapp_3',   shape: 'stone',     x: -6.82, z: 764.8, ry:  1.10, mass: 1.4 },
    { id: 'sapp_4',   shape: 'driftwood', x: -7.02, z: 773.4, ry: -0.18, mass: 0.92 },
    { id: 'sapp_5',   shape: 'stone',     x:  6.72, z: 779.1, ry:  0.65, mass: 1.3 },
    { id: 'sapp_7',   shape: 'driftwood', x:  6.48, z: 791.5, ry:  0.34, mass: 0.90 },
    { id: 'sapp_8',   shape: 'stone',     x: -6.28, z: 795.2, ry:  1.95, mass: 1.3 },
    { id: 'sapp_10',  shape: 'stone',     x:  6.12, z: 803.1, ry:  0.72, mass: 1.4 },
    { id: 'sapp_11',  shape: 'driftwood', x: -6.08, z: 804.9, ry: -0.25, mass: 0.95 },
    { id: 'sapp_12',  shape: 'marker',    x:  5.88, z: 806.2, ry:  0.08, mass: 3.4 },
  ];
  for (let i = 0; i < shoulderCorridorSpecs.length; i++) {
    const s = shoulderCorridorSpecs[i];
    stagePocket('pkt_' + s.id, s.shape, s.x, s.z, s.ry, s.mass);
  }

  // 4b. North Connector & Band 2-3 Avenue — lamp-post trash-bin corners
  const connStops = [
    { z: 374.0, side: -1, shape: 'trashcan', mass: 5.5, extraOff: 0.00 }, // Band 3 Utility Edge
    { z: 464.0, side:  1, shape: 'trashcan', mass: 5.5, extraOff: 0.00 }, // Band 2 Commercial Strip
    { z: 563.6, side: -1, shape: 'trashcan', mass: 5.5, extraOff: 0.00 }, // Band 1 North Connector
    { z: 564.2, side: -1, shape: 'can',      mass: 0.38, extraOff: 0.14 },
    { z: 595.6, side:  1, shape: 'trashcan', mass: 5.5, extraOff: 0.00 },
    { z: 596.2, side:  1, shape: 'can',      mass: 0.38, extraOff: 0.12 },
  ];
  for (let i = 0; i < connStops.length; i++) {
    const cs = connStops[i];
    const cx = _connX(cs.z);
    const dx = _connX(cs.z + 0.5) - _connX(cs.z - 0.5);
    const len = Math.hypot(dx, 1.0) || 1;
    const nx = 1.0 / len, nz = -dx / len; // points east (+X)
    const off = cs.side * (_connHW(cs.z) + 1.15 + (cs.extraOff || 0));
    const wx = cx + nx * off;
    const wz = cs.z + nz * off;
    stagePocket('pkt_conn_' + i, cs.shape, wx, wz, Math.atan2(dx, 1.0) + (i % 3) * 0.25, cs.mass);
  }

  // 4c. Outer rural Main Street dirt/gravel shoulders ONLY (strictly outside concrete sidewalk core x = -88..94)
  const ruralPoleXs = [-122, -96, 108, 134];
  for (let i = 0; i < ruralPoleXs.length; i++) {
    const f = _mainFrame(ruralPoleXs[i]);
    const off = 8.15;
    const wx = f.x + f.nx * off + f.tx * 0.55;
    const wz = f.z + f.nz * off + f.tz * 0.55;
    const shape = (i % 2 === 0) ? 'stone' : 'driftwood';
    const mass = shape === 'stone' ? 1.3 : 0.92;
    stagePocket('pkt_mainpole_' + i, shape, wx, wz, f.yaw + 0.3 * i, mass);

    const wxN = f.x - f.nx * 7.25 - f.tx * 0.8;
    const wzN = f.z - f.nz * 7.25 - f.tz * 0.8;
    stagePocket('pkt_mainouter_n_' + i, i % 2 === 0 ? 'driftwood' : 'stone', wxN, wzN, f.yaw + 0.6, i % 2 === 0 ? 0.95 : 1.35);
  }
  const outerMainSpots = [
    { x: -140, side: -1, shape: 'stone',     mass: 1.4 },
    { x: -138, side:  1, shape: 'marker',    mass: 3.4 },
    { x: -110, side: -1, shape: 'stone',     mass: 1.3 },
    { x: -108, side:  1, shape: 'driftwood', mass: 0.95 },
    { x:   98, side: -1, shape: 'marker',    mass: 3.4 },
    { x:  100, side:  1, shape: 'stone',     mass: 1.4 },
    { x:  120, side: -1, shape: 'driftwood', mass: 0.92 },
    { x:  122, side:  1, shape: 'stone',     mass: 1.3 },
    { x:  142, side: -1, shape: 'stone',     mass: 1.4 },
    { x:  140, side:  1, shape: 'driftwood', mass: 0.95 },
  ];
  for (let i = 0; i < outerMainSpots.length; i++) {
    const om = outerMainSpots[i];
    const f = _mainFrame(om.x);
    const off = om.side * 7.18;
    stagePocket('pkt_mainhook_' + i, om.shape, f.x + f.nx * off, f.z + f.nz * off, f.yaw + i * 0.4, om.mass);
  }

  // 4d. Angled Side Lanes (gravel/dirt verges): natural stones & fallen branches with irregular spacing
  function _stageLaneVergeProps(laneId, pts, roadHW) {
    if (!pts || pts.length < 2) return;
    const rng = _tpRng(laneId === 'eastmill' ? 8841 : 9917);
    let accum = 7.5 + rng() * 4.5;
    let idx = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i][0], z0 = pts[i][1];
      const x1 = pts[i + 1][0], z1 = pts[i + 1][1];
      const segLen = Math.hypot(x1 - x0, z1 - z0);
      if (segLen < 0.05) continue;
      const tx = (x1 - x0) / segLen, tz = (z1 - z0) / segLen;
      const nx = -tz, nz = tx;
      let d = accum;
      while (d <= segLen) {
        const px = x0 + tx * d;
        const pz = z0 + tz * d;
        const side = rng() > 0.48 ? 1 : -1;
        const off = roadHW + 0.85 + rng() * 0.55;
        const wx = px + nx * side * off;
        const wz = pz + nz * side * off;
        // Keep clear of the North Connector concrete sidewalk at the lane junction
        if (wz >= 210 && wz <= 656 && Math.abs(wx - _connX(wz)) <= _connHW(wz) + 3.2) {
          d += 14.0 + rng() * 7.5;
          continue;
        }
        const sh = rng() > 0.45 ? 'stone' : 'driftwood';
        const mass = sh === 'stone' ? 1.3 : 0.92;
        stagePocket('pkt_' + laneId + '_' + idx, sh, wx, wz, Math.atan2(tx, tz) + (rng() - 0.5) * 1.4, mass);
        idx++;
        d += 14.0 + rng() * 7.5;
      }
      accum = d - segLen;
    }
  }
  const roadList = (typeof SOUTH_RIVER_TOWN_ROADS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_ROADS))
    ? SOUTH_RIVER_TOWN_ROADS : [];
  const eastLane = roadList.find((r) => r.id === 'lane_east_mill');
  const westLane = roadList.find((r) => r.id === 'lane_west_creek');
  if (eastLane && eastLane.pts) _stageLaneVergeProps('eastmill', eastLane.pts, 3.8);
  if (westLane && westLane.pts) _stageLaneVergeProps('westcreek', westLane.pts, 3.6);

  // =========================================================================
  // 5. TREE-BASE & SHORELINE-BOULDER ANCHORED NATURAL AMMO (fallen branches & stones)
  //    Strictly anchored 0.65..0.95m beside real placed tree trunks & rocks.
  // =========================================================================
  if (anchors) {
    const placedNature = [];
    function _farEnough(x, z, minD) {
      const m2 = minD * minD;
      for (let i = 0; i < placedNature.length; i++) {
        const dx = placedNature[i].x - x, dz = placedNature[i].z - z;
        if (dx * dx + dz * dz < m2) return false;
      }
      return true;
    }

    // 5a. Town pocket pines (spaced >= 11m so woods stay natural and clean)
    const tTrees = anchors.townTrees || [];
    let tIdx = 0;
    for (let i = 0; i < tTrees.length && tIdx < 24; i++) {
      const tr = tTrees[i];
      if (!tr || tr.z < 318 || tr.z > 696) continue;
      if (!_farEnough(tr.x, tr.z, 11.5)) continue;
      const ang = (i * 2.39996) % (Math.PI * 2);
      const wx = tr.x + Math.cos(ang) * 0.78;
      const wz = tr.z + Math.sin(ang) * 0.78;
      // Ensure we never poke onto a road surface
      if (typeof southRiverSurfaceY === 'function' && southRiverSurfaceY(wx, wz) !== null) continue;
      const shape = (tIdx % 2 === 0) ? 'driftwood' : 'stone';
      stagePocket('pkt_ttree_' + tIdx, shape, wx, wz, ang + 0.6, shape === 'driftwood' ? 0.92 : 1.35);
      placedNature.push({ x: wx, z: wz });
      tIdx++;
    }

    // 5b. Riverbank & south outskirts pines (z = 688..820)
    const rTrees = anchors.riverTrees || [];
    let rIdx = 0;
    for (let i = 0; i < rTrees.length && rIdx < 20; i++) {
      const tr = rTrees[i];
      if (!tr || tr.z < 688 || tr.z > 820 || Math.abs(tr.x) > 155) continue;
      if (!_farEnough(tr.x, tr.z, 12.0)) continue;
      const ang = (i * 1.91 + 0.5) % (Math.PI * 2);
      const wx = tr.x + Math.cos(ang) * 0.82;
      const wz = tr.z + Math.sin(ang) * 0.82;
      if (typeof southRiverSurfaceY === 'function' && southRiverSurfaceY(wx, wz) !== null) continue;
      const gy = _tkProgSurfaceY(wx, wz);
      if (gy < -1.35) continue; // keep strictly above river water level (-1.70)
      const shape = (rIdx % 2 === 0) ? 'driftwood' : 'stone';
      stagePocket('pkt_rtree_' + rIdx, shape, wx, wz, ang, shape === 'driftwood' ? 0.90 : 1.30);
      placedNature.push({ x: wx, z: wz });
      rIdx++;
    }

    // 5c. Dry upper shoreline boulders (z = 690..808, above water line)
    const rRocks = anchors.riverRocks || [];
    let kIdx = 0;
    for (let i = 0; i < rRocks.length && kIdx < 16; i++) {
      const rk = rRocks[i];
      if (!rk || rk.z < 690 || rk.z > 808 || Math.abs(rk.x) > 135) continue;
      if (rk.y < -1.25) continue; // dry upper bank boulders only
      if (!_farEnough(rk.x, rk.z, 12.5)) continue;
      const ang = (i * 2.13) % (Math.PI * 2);
      const wx = rk.x + Math.cos(ang) * 0.88;
      const wz = rk.z + Math.sin(ang) * 0.88;
      if (typeof southRiverSurfaceY === 'function' && southRiverSurfaceY(wx, wz) !== null) continue;
      const gy = _tkProgSurfaceY(wx, wz);
      if (gy < -1.30) continue;
      stagePocket('pkt_rrock_' + kIdx, kIdx % 3 === 0 ? 'driftwood' : 'stone', wx, wz, ang + 0.4, kIdx % 3 === 0 ? 0.88 : 1.25);
      placedNature.push({ x: wx, z: wz });
      kIdx++;
    }
  }

  // =========================================================================
  // 6. EARLY-GAME FRAGILE ATTACHED FIXTURES (aligned flush to parcel facades)
  // =========================================================================

  // Lv 1 Glass Panes (shatter cleanly on Lv 1 grab/shove/shockwave)
  stageFixture('fix_diner_glass',  'Diner Storefront Glass', 'glass', 'glass',   1.35, 1.55, 645.91, 0, -0.05, 0, 2.0,  0.05, 0,  1.00);
  stageFixture('fix_market_glass', 'Market Display Glass',   'glass', 'glass',  17.39, 1.55, 649.36, 0, -0.07, 0, 2.0,  0.07, 0,  1.00);
  stageFixture('fix_boat_glass',   'Shop Storefront Glass',  'glass', 'glass', -35.21, 1.55, 675.65, 0,  3.22, 0, 2.0, -0.08, 0, -1.00);
  stageFixture('fix_gas_glass',    'Gas Mart Window Glass',  'glass', 'glass', -44.00, 1.55, 488.05, 0,  0.00, 0, 2.0,  0.00, 0,  1.00);
  stageFixture('fix_strip_glass',  'Strip Plaza Window',     'glass', 'glass',  42.00, 1.55, 495.05, 0,  0.00, 0, 2.0,  0.00, 0,  1.00);

  // Lv 1 Loose Wood Trim / Service Vents (detach dynamically at Lv 1)
  stageFixture('fix_diner_vent',   'Service Vent Box',       'trim',  'trim',    0.83, 1.90, 636.29, 0, -0.05, 0, 1.8,  0.05, 0, -1.00);
  stageFixture('fix_market_trim',  'Loose Service Louver',   'trim',  'trim',   28.06, 2.05, 644.96, 0,  1.50, 0, 2.1,  1.00, 0, -0.07);
  stageFixture('fix_works_box',    'Utility Conduit Box',    'trim',  'trim',  -42.20, 1.85, 350.64, 0,  0.00, 0, 2.2,  0.00, 0,  1.00);

  // Lv 3 Small Bolted Wall Signs (detach dynamically at Lv 3+)
  stageFixture('fix_diner_sign',   'Bolted Delivery Sign',   'sign',  'sign',    4.33, 2.45, 636.55, 0, -0.05, 0, 3.2,  0.05, 0, -1.00);
  stageFixture('fix_market_sign',  'Bolted Market Sign',     'sign',  'sign',   21.15, 2.55, 640.10, 0, -0.07, 0, 3.4,  0.07, 0, -1.00);
  stageFixture('fix_depot_sign',   'Bay 2 Loading Sign',     'sign',  'sign',   39.60, 2.60, 355.26, 0,  0.00, 0, 3.5,  0.00, 0,  1.00);

  // Lv 6 Loose Corrugated Awnings (detach dynamically at Lv 6+)
  stageFixture('fix_diner_awning', 'Rear Service Awning',    'awning','awning',  6.74, 2.85, 636.27, -0.22, -0.05, 0, 7.5,  0.05, 0.2, -1.00);
  stageFixture('fix_market_awning','Side Overhang Awning',   'awning','awning', 14.88, 2.90, 644.33,  0.00,  1.50, -0.22, 7.8, -1.00, 0.2, 0.07);
  stageFixture('fix_works_awning', 'Garage Bay Canopy',      'awning','awning',-45.60, 3.20, 351.00,  0.22,  0.00, 0, 8.2,  0.00, 0.2,  1.00);

  // =========================================================================
  // 7. ALLOCATE EXACT-CAPACITY POOLS & COMMIT ALL INSTANCED MATRICES
  // =========================================================================
  const pools = {};
  for (const k in SHAPES) {
    const needed = shapeCounts[k] || 0;
    if (needed <= 0) {
      if (SHAPES[k].geo && SHAPES[k].geo.dispose) SHAPES[k].geo.dispose();
      if (SHAPES[k].mat && SHAPES[k].mat.dispose) SHAPES[k].mat.dispose();
      continue;
    }
    pools[k] = _makeProgPool(k, SHAPES[k].geo, SHAPES[k].mat, needed);
  }

  let totalPieces = 0;
  for (let ci = 0; ci < stagedClusters.length; ci++) {
    const sc = stagedClusters[ci];
    const cy = sc.yaw || 0;
    const cosY = Math.cos(cy);
    const sinY = Math.sin(cy);
    const baseSurf = _tkProgSurfaceY(sc.cx, sc.cz);
    const gy = (sc.meta && sc.meta.padY !== undefined) ? Math.max(baseSurf, sc.meta.padY) : baseSurf;
    const cluster = {
      id: sc.id,
      label: sc.label,
      center: new THREE.Vector3(sc.cx, gy + 0.55, sc.cz),
      groundY: gy,
      yaw: cy,
      boundR: (sc.meta && sc.meta.boundR) || 2.8,
      isPocketProp: !!(sc.meta && (sc.meta.pocket || sc.meta.converted)),
      isConverted: !!(sc.meta && sc.meta.converted),
      activated: false,
      pieces: [],
    };
    for (let i = 0; i < sc.specs.length; i++) {
      const sp = sc.specs[i];
      const sh = SHAPES[sp.shape];
      const pool = pools[sp.shape];
      if (!sh || !pool) continue;
      const dx = sp.dx || 0;
      const dz = sp.dz || 0;
      const wx = sc.cx + dx * cosY + dz * sinY;
      const wz = sc.cz - dx * sinY + dz * cosY;
      let localGy = gy;
      if (sp.grounded !== false) {
        const sY = _tkProgSurfaceY(wx, wz);
        localGy = sp.padY !== undefined ? Math.max(sY, sp.padY) : (sc.meta && sc.meta.padY !== undefined ? Math.max(sY, sc.meta.padY) : sY);
      }
      const wy = localGy + (sp.y !== undefined ? sp.y : sh.dims[1] * 0.5);
      const pos = new THREE.Vector3(wx, wy, wz);
      _tpEuler.set(sp.rx || 0, cy + (sp.ry || 0), sp.rz || 0, 'YXZ');
      const quat = new THREE.Quaternion().setFromEuler(_tpEuler);

      const slot = pool.nextSlot++;
      if (slot >= pool.cap) continue;
      pool.mesh.count = Math.max(pool.mesh.count, slot + 1);
      _tpScale.set(1, 1, 1);
      _tpMat4.compose(pos, quat, _tpScale);
      pool.mesh.setMatrixAt(slot, _tpMat4);
      pool.mesh.instanceMatrix.needsUpdate = true;

      cluster.pieces.push({
        id: sc.id + '_' + i,
        shape: sp.shape,
        propType: sh.propType,
        dims: [sh.dims[0], sh.dims[1], sh.dims[2]],
        mass: sp.mass,
        instScale: 1,
        pos,
        quat,
        pool,
        slot,
        cluster,
        activated: false,
        propRec: null,
        body: null,
      });
      totalPieces++;
    }
    if (cluster.pieces.length) {
      if (cluster.pieces.length === 1) {
        cluster.center.copy(cluster.pieces[0].pos);
      }
      _tkToppleClusters.push(cluster);
    }
  }

  for (let fi = 0; fi < stagedFixtures.length; fi++) {
    const sf = stagedFixtures[fi];
    const sh = SHAPES[sf.shapeKey];
    const pool = pools[sf.shapeKey];
    if (!sh || !pool) continue;
    const gy = _tkProgSurfaceY(sf.wx, sf.wz);
    const pos = new THREE.Vector3(sf.wx, gy + sf.yOff, sf.wz);
    _tpEuler.set(sf.rx || 0, sf.ry || 0, sf.rz || 0, 'YXZ');
    const quat = new THREE.Quaternion().setFromEuler(_tpEuler);
    const slot = pool.nextSlot++;
    if (slot >= pool.cap) continue;
    pool.mesh.count = Math.max(pool.mesh.count, slot + 1);
    _tpScale.set(1, 1, 1);
    _tpMat4.compose(pos, quat, _tpScale);
    pool.mesh.setMatrixAt(slot, _tpMat4);
    pool.mesh.instanceMatrix.needsUpdate = true;

    _tkFragileFixtures.push({
      id: sf.id,
      label: sf.label,
      fragileKind: sf.fragileKind,
      shape: sf.shapeKey,
      propType: sh.propType,
      dims: [sh.dims[0], sh.dims[1], sh.dims[2]],
      mass: sf.mass,
      instScale: 1,
      pos,
      quat,
      outNormal: new THREE.Vector3(sf.nx || 0, sf.ny || 0, sf.nz || 1).normalize(),
      pool,
      slot,
      activated: false,
      shattered: false,
      propRec: null,
      body: null,
    });
  }

  _tkProgStats = {
    multiPieceClusters: multiClusterCount,
    convertedTownProps: convertedCount,
    newPocketProps: pocketCount,
    fragileFixtures: _tkFragileFixtures.length,
    totalGrabbablePieces: totalPieces,
    drawCalls: _tkProgPools.length,
  };
}

function resetTkProgressionWorld() {
  initTkProgressionWorld();
}

if (typeof window !== 'undefined') {
  window.initTkProgressionWorld = initTkProgressionWorld;
  window.resetTkProgressionWorld = resetTkProgressionWorld;
  window.getToppleClusters = getToppleClusters;
  window.getTkProgressionStats = getTkProgressionStats;
  window.activateToppleCluster = activateToppleCluster;
  window.toppleClusterRaycast = toppleClusterRaycast;
  window.toppleClusterApplyRadialForce = toppleClusterApplyRadialForce;
  window.getFragileFixtures = getFragileFixtures;
  window.fragileFixtureRaycast = fragileFixtureRaycast;
  window.activateFragileFixture = activateFragileFixture;
  window.fragileFixtureApplyRadialForce = fragileFixtureApplyRadialForce;
}

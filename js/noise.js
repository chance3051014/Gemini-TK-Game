// ============================================================
// noise.js — deterministic seeded RNG + value noise + terrain height.
// heightAt(x,z) is THE ground truth: rendering, physics, player
// movement, minimap and prop placement all sample this one function.
// ============================================================

// ---------- seeded RNG (mulberry32) ----------
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2i(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function chunkSeed(cx, cz, salt) {
  return ((cx * 73856093) ^ (cz * 19349663) ^ (salt * 83492791)) >>> 0;
}

// ---------- 2D value noise ----------
function smooth(t) { return t * t * (3 - 2 * t); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = smooth(xf), v = smooth(yf);
  const a = hash2i(xi, yi),     b = hash2i(xi + 1, yi);
  const c = hash2i(xi, yi + 1), d = hash2i(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; // 0..1
}
function fbm(x, y, oct) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += vnoise(x * f, y * f) * amp;
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm; // 0..1
}
function ridged(x, y, oct) {
  let sum = 0, amp = 0.55, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = vnoise(x * f, y * f);
    sum += (1 - Math.abs(2 * n - 1)) * amp; // sharp crests where n≈0.5
    norm += amp; amp *= 0.5; f *= 2.11;
  }
  return sum / norm; // 0..1
}
function ss(e0, e1, x) { // smoothstep, e0 < e1
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
function lerp(a, b, t) { return a + (b - a) * t; }
function falloff(d, r) { return 1 - ss(0, r, d); } // 1 at d=0 → 0 at d=r

// ---------- continuous global terrain height ----------
// Authoritative C1-continuous elevation field:
//   - Urban Plateau (r <= 310m): exact y = 0 planar datum for zero-distortion
//     road networks, intersections, sidewalks, and frontage-aligned parcels.
//   - Transition Apron (310m < r < 680m): smooth cubic Hermite transition
//     into gentle rolling hills around the urban perimeter.
//   - Regional Topography (r >= 680m): continuous multi-octave rolling terrain
//     and distant horizon ridges (bounded slope, zero walls/cliffs).
function baseHeight(x, z) {
  if (typeof WORLD_MASTER_PLAN === 'undefined' || !WORLD_MASTER_PLAN) return 0;
  const carve = (typeof southRiverCarve === 'function') ? southRiverCarve(x, z) : 0;
  const r = Math.hypot(x, z);
  const rInner = (typeof URBAN_PLAN_BOUNDS !== 'undefined' && URBAN_PLAN_BOUNDS.plateauRadius) || 310;
  if (r <= rInner) return carve;
  const rOuter = (typeof URBAN_PLAN_BOUNDS !== 'undefined' && URBAN_PLAN_BOUNDS.transitionRadius) || 680;
  const blend = ss(rInner, rOuter, r);
  const farBlend = ss(rOuter * 0.85, 1450, r);
  const rolling = (fbm(x * 0.0018 + 19.3, z * 0.0018 - 11.7, 4) - 0.36) * 28.0;
  const ridges = ridged(x * 0.0011 - 7.4, z * 0.0011 + 23.1, 3) * 46.0;
  const micro = (fbm(x * 0.0065 + 4.1, z * 0.0065 + 8.9, 2) - 0.5) * 3.5;
  const raw = Math.max(0, rolling + micro) + ridges * farBlend;
  // Cap maximum upslope outward from the urban plateau to keep horizon open and natural
  const maxRise = (r - rInner) * 0.14;
  let hill = Math.min(maxRise, raw * blend);
  // Keep the 486m south town-to-city transition (z=210..696), shifted river/lake basin
  // (z=684..850), and east forest clearing on a level valley datum before smoothly meeting foothills.
  if (z > 210.0 && hill > 0) {
    const vz = 1.0 - ss(805.0, 895.0, z);
    const vx = 1.0 - ss(245.0, 345.0, Math.abs(x));
    const valleyFlat = vz * vx;
    hill *= (1.0 - valleyFlat);
  }
  return hill + carve;
}

// Precompute flatten targets — POIs sit on guaranteed dry, buildable ground
const CLEAR_H = CLEARINGS.map(c => c.h);
const terrainCrates = []; // TK/impact dents: {x,z,r,depth}

// ---------- rect clearings (city pad) ----------
// Square flat zones: fully level inside, smoothstep blend over `rim`,
// and a hard ~15° upslope cap beyond so rim hills can't wall off the
// district. h:'auto' resolves to the average of surrounding terrain.
const SLOPE_TAN15 = Math.tan(15 * Math.PI / 180); // ≈ 0.268
const _rectPadH = new Map(); // clearing index -> resolved pad height

function rectDist(x, z, c) {
  const ox = Math.max(c.x0 - x, 0, x - c.x1);
  const oz = Math.max(c.z0 - z, 0, z - c.z1);
  return Math.sqrt(ox * ox + oz * oz);
}
function rectTargetH(i, c) {
  if (c.h !== 'auto') return c.h;
  let h = _rectPadH.get(i);
  if (h == null) {
    // average natural terrain on a ring just outside the blend rim —
    // the grade the flat pad should meet
    const m = c.rim + 40;
    const x0 = c.x0 - m, x1 = c.x1 + m, z0 = c.z0 - m, z1 = c.z1 + m;
    const w = x1 - x0, d = z1 - z0, per = 2 * (w + d);
    let sum = 0, n = 0;
    for (let t = 0; t < per; t += per / 48) {
      let px, pz;
      if (t < w) { px = x0 + t; pz = z0; }
      else if (t < w + d) { px = x1; pz = z0 + (t - w); }
      else if (t < 2 * w + d) { px = x1 - (t - w - d); pz = z1; }
      else { px = x0; pz = z1 - (t - 2 * w - d); }
      sum += baseHeight(px, pz); n++;
    }
    h = sum / n;
    _rectPadH.set(i, h);
  }
  return h;
}

// Precompute clearing metadata + resolved rect heights once at boot so
// clearingHeight() and heightAt() never do Map lookups or test distant clearings.
const _clearMeta = CLEARINGS.map((c, i) => {
  if (c.x0 !== undefined) {
    const th = rectTargetH(i, c);
    return {
      isRect: true, c, h: th, rim: c.rim,
      minX: c.x0 - c.rim, maxX: c.x1 + c.rim,
      minZ: c.z0 - c.rim, maxZ: c.z1 + c.rim,
    };
  }
  const ex = c.rx || c.r, ez = c.rz || c.r;
  return {
    isRect: false, c, h: CLEAR_H[i],
    cx: c.x, cz: c.z, invEx: 1 / ex, invEz: 1 / ez,
    minX: c.x - ex, maxX: c.x + ex,
    minZ: c.z - ez, maxZ: c.z + ez,
  };
});
const _rectClears = _clearMeta.filter(m => m.isRect);

function clearingHeight(x, z) {
  let h = baseHeight(x, z);
  for (let i = 0; i < _clearMeta.length; i++) {
    const m = _clearMeta[i];
    if (x < m.minX || x > m.maxX || z < m.minZ || z > m.maxZ) continue;
    if (m.isRect) {
      const c = m.c;
      const ox = x < c.x0 ? c.x0 - x : (x > c.x1 ? x - c.x1 : 0);
      const oz = z < c.z0 ? c.z0 - z : (z > c.z1 ? z - c.z1 : 0);
      const d = (ox === 0 && oz === 0) ? 0 : Math.sqrt(ox * ox + oz * oz);
      if (d < m.rim) h = lerp(h, m.h, d === 0 ? 1 : 1 - ss(0, m.rim, d));
      continue;
    }
    const nx = (x - m.cx) * m.invEx, nz = (z - m.cz) * m.invEz;
    const d2 = nx * nx + nz * nz;
    if (d2 >= 1) continue;
    const d = Math.sqrt(d2);
    const w = d <= 0.62 ? 1 : falloff(d, 0.97);
    h = lerp(h, m.h, w);
  }
  return h;
}

// house pads — level each building footprint (+1.4 m apron) so floors sit
// flush; flat inside the rect, smooth blend out to `rim` metres. City
// towers get pads too — without them their bases clip into sloped terrain.
const HOUSE_PADS = (typeof HOUSES !== 'undefined' ? HOUSES : [])
  .concat((typeof BUILDINGS !== 'undefined' ? BUILDINGS.filter(b => b.style === 'city') : []))
  .map(c => ({
  minX: c.x - c.w / 2 - 1.4, maxX: c.x + c.w / 2 + 1.4,
  minZ: c.z - c.d / 2 - 1.4, maxZ: c.z + c.d / 2 + 1.4,
  h: clearingHeight(c.x, c.z), rim: 2.8,
}));

// Spatial hash grid (32m cells) for HOUSE_PADS — inserts in original index order
// so heightAt() produces identical results while checking 0-2 pads instead of 100+.
const _HP_CELL = 32;
const _hpGrid = new Map();
let _hpMinX = Infinity, _hpMaxX = -Infinity, _hpMinZ = Infinity, _hpMaxZ = -Infinity;
for (let i = 0; i < HOUSE_PADS.length; i++) {
  const p = HOUSE_PADS[i];
  const x0 = p.minX - p.rim, x1 = p.maxX + p.rim;
  const z0 = p.minZ - p.rim, z1 = p.maxZ + p.rim;
  if (x0 < _hpMinX) _hpMinX = x0;
  if (x1 > _hpMaxX) _hpMaxX = x1;
  if (z0 < _hpMinZ) _hpMinZ = z0;
  if (z1 > _hpMaxZ) _hpMaxZ = z1;
  const cx0 = Math.floor(x0 / _HP_CELL), cx1 = Math.floor(x1 / _HP_CELL);
  const cz0 = Math.floor(z0 / _HP_CELL), cz1 = Math.floor(z1 / _HP_CELL);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const k = (cx + 1024) * 4096 + (cz + 1024);
      let arr = _hpGrid.get(k);
      if (!arr) { arr = []; _hpGrid.set(k, arr); }
      arr.push(p);
    }
  }
}

function heightAt(x, z) {
  let h = clearingHeight(x, z);
  if (x >= _hpMinX && x <= _hpMaxX && z >= _hpMinZ && z <= _hpMaxZ) {
    const arr = _hpGrid.get((Math.floor(x / _HP_CELL) + 1024) * 4096 + (Math.floor(z / _HP_CELL) + 1024));
    if (arr) {
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i];
        const ox = x < p.minX ? p.minX - x : (x > p.maxX ? x - p.maxX : 0);
        const oz = z < p.minZ ? p.minZ - z : (z > p.maxZ ? z - p.maxZ : 0);
        if (ox >= p.rim || oz >= p.rim) continue;
        const d2 = ox * ox + oz * oz;
        if (d2 < p.rim * p.rim) {
          const d = d2 === 0 ? 0 : Math.sqrt(d2);
          h = lerp(h, p.h, 1 - ss(0, p.rim, d));
        }
      }
    }
  }
  if (terrainCrates.length) {
    for (let i = 0; i < terrainCrates.length; i++) {
      const c = terrainCrates[i];
      const dx = x - c.x, dz = z - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < c.r * c.r) h -= c.depth * falloff(Math.sqrt(d2), c.r);
    }
  }
  // hard ~15° upslope cap — terrain may never rise faster than tan(15°)
  // per metre measured outward from a rect pad's edge, so rim hills
  // grade down to the city instead of walling it off
  for (let i = 0; i < _rectClears.length; i++) {
    const m = _rectClears[i], c = m.c;
    const ox = x < c.x0 ? c.x0 - x : (x > c.x1 ? x - c.x1 : 0);
    const oz = z < c.z0 ? c.z0 - z : (z > c.z1 ? z - c.z1 : 0);
    const cap = m.h + SLOPE_TAN15 * ((ox === 0 && oz === 0) ? 0 : Math.sqrt(ox * ox + oz * oz));
    if (h > cap) h = cap;
  }
  return h;
}

// Lowest terrain point across a rotated rectangular footprint. Buildings
// use this for their base so sloped ground can't leave a wall floating.
function rectMinHeight(x, z, w, d, ry) {
  const c = Math.cos(ry || 0), s = Math.sin(ry || 0);
  let min = Infinity;
  for (let ix = -3; ix <= 3; ix++) {
    for (let iz = -3; iz <= 3; iz++) {
      const lx = (ix / 3) * (w / 2);
      const lz = (iz / 3) * (d / 2);
      const wx = x + lx * c + lz * s;
      const wz = z - lx * s + lz * c;
      const h = heightAt(wx, wz);
      if (h < min) min = h;
    }
  }
  return min;
}
function addTerrainCrater(x, z, r, depth) {
  terrainCrates.push({ x, z, r, depth });
  if (terrainCrates.length > 96) terrainCrates.shift();
}
function terrainDamageAt(x, z) {
  let d = 0;
  for (let i = 0; i < terrainCrates.length; i++) {
    const c = terrainCrates[i];
    const dx = x - c.x, dz = z - c.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < c.r * c.r) d += falloff(Math.sqrt(d2), c.r) * Math.min(1, c.depth * 2.2);
  }
  return Math.min(1, d);
}

// terrain gradient (for slope checks / slide) — finite difference
function heightGrad(x, z) {
  const e = 1.5;
  return {
    x: (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e),
    z: (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e),
  };
}

// ============================================================
// master_planner_builder.js — Continuous High-Detail Urban Architecture
// ============================================================
// Instantiates ALL urban geometry strictly from MASTER_PLANNER's
// globally evaluated plan (terrain -> zoning -> roads -> parcels -> props):
//   - Planar non-intersecting asphalt road decks, intersections & markings
//   - Raised concrete curbs, sidewalks & intersection corner aprons
//   - Central Civic Plaza with weathered architectural centerpiece
//   - Subdivided parcel setback buffer pads (paved / mixed / landscaped green spaces)
//   - Continuous high-detail 3D urban architecture (Prototype / inFAMOUS look):
//     * Strict FrontSide backface culling & outward CCW winding on every face
//     * Sealed recessed 3D window embrasures (no interior emptiness)
//     * Non-plastic weathered concrete, brick, limestone & dull oxidized steel PBR
//     * Multi-corner terrain surface anchoring (zero floating foundations/props)
//     * Per-building vertex slice registry for gravitational structural settling
//   - Semantically anchored instanced streetlights
//
// Zero overlapping road meshes, zero legacy clutter, <= 20 batched draw calls.

(function initMasterPlannerBuilder(global) {
  'use strict';

  let _mpRoot = null;
  const _mpBodies = [];
  const _mpTexCache = {};
  const _mpDataTexCache = {};
  const _mpMatCache = {};
  let _lastBuildStats = null;

  function _maxAniso() {
    if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
      return Math.min(4, renderer.capabilities.getMaxAnisotropy() || 4);
    }
    return 4;
  }

  function _configureColorTex(tex, repX, repY) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repX || 1, repY || 1);
    if (THREE.SRGBColorSpace !== undefined) tex.colorSpace = THREE.SRGBColorSpace;
    else if (THREE.sRGBEncoding !== undefined) tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = _maxAniso();
    tex.needsUpdate = true;
    return tex;
  }

  function _configureLinearTex(tex, repX, repY) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repX || 1, repY || 1);
    if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
    else if (THREE.LinearEncoding !== undefined) tex.encoding = THREE.LinearEncoding;
    tex.anisotropy = _maxAniso();
    tex.needsUpdate = true;
    return tex;
  }

  function _hash(n) {
    let x = (n | 0) ^ 0x9e3779b9;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  }

  // Fast deterministic integer pixel hash [0..255] for crisp ImageData micro-grit
  function _pixNoise(x, y, seed) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 24) & 255;
  }

  // Apply fast tileable ImageData pixel micro-grit directly onto a canvas (zero string allocs)
  function _applyPixelGrit(ctx, sz, amp, seed, mode) {
    if (!ctx || !ctx.getImageData || !ctx.putImageData) return;
    let img;
    try { img = ctx.getImageData(0, 0, sz, sz); } catch (_) { return; }
    const d = img.data;
    if (!d || d.length < sz * sz * 4) return;
    const half = amp * 0.5;
    for (let y = 0; y < sz; y++) {
      const row = y * sz;
      const y2 = y >> 1;
      for (let x = 0; x < sz; x++) {
        const n1 = _pixNoise(x, y, seed);
        const n2 = _pixNoise(x >> 1, y2, seed + 17);
        let delta;
        if (mode === 'broom') {
          // Subtle horizontal broom-finish concrete grain + fine sand speckle
          const streak = _pixNoise(x >> 3, y, seed + 41);
          delta = ((n1 * 0.45 + n2 * 0.25 + streak * 0.30) / 255 - 0.5) * amp;
        } else if (mode === 'aggregate') {
          // Crisp mineral aggregate with occasional bright quartz / dark bitumen flecks
          const speck = (n1 > 242) ? 14 : (n1 < 12 ? -10 : 0);
          delta = ((n1 * 0.62 + n2 * 0.38) / 255) * amp - half + speck;
        } else if (mode === 'brushed') {
          // Brushed steel horizontal grain + subtle oxidation micro-pitting
          const brush = _pixNoise(x >> 4, y, seed + 29);
          delta = ((brush * 0.65 + n1 * 0.35) / 255 - 0.5) * amp;
        } else {
          delta = ((n1 * 0.65 + n2 * 0.35) / 255) * amp - half;
        }
        const i = (row + x) * 4;
        const r = d[i] + delta;
        const g = d[i + 1] + delta;
        const b = d[i + 2] + delta;
        d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
        d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
        d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Multi-point footprint terrain sampling so no building, pad, or fixture ever floats
  function _sampleFootprintElevation(cx, cz, hx, hz, yaw) {
    if (typeof heightAt !== 'function') return { center: 0, min: 0, max: 0 };
    const c = Math.cos(yaw || 0), s = Math.sin(yaw || 0);
    const center = heightAt(cx, cz);
    let minY = center;
    let maxY = center;
    const pts = [
      [-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz],
    ];
    for (let i = 0; i < 4; i++) {
      const wx = cx + pts[i][0] * c + pts[i][1] * s;
      const wz = cz - pts[i][0] * s + pts[i][1] * c;
      const h = heightAt(wx, wz);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
    return { center, min: minY, max: maxY };
  }

  // ---------- 512px Linear Procedural Roughness / Micro-Surface Maps ----------
  // Eliminates uniform plastic sheen on roads, concrete, masonry, and oxidized steel
  function getMPRoughnessMap(kind) {
    if (_mpDataTexCache[kind]) return _mpDataTexCache[kind];
    const sz = 512;
    const canvas = document.createElement('canvas');
    canvas.width = sz;
    canvas.height = sz;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(sz, sz);
    const d = img.data;

    if (kind === 'asphaltRough') {
      // Matte aggregate (0.86..0.99 = 220..253) with subtly smoother tire wear tracks (0.76..0.85)
      for (let y = 0; y < sz; y++) {
        const row = y * sz;
        for (let x = 0; x < sz; x++) {
          const u = x / sz;
          const t1 = Math.abs(u - 0.235);
          const t2 = Math.abs(u - 0.765);
          const tire = Math.max(0, 1 - Math.min(t1, t2) / 0.085);
          const n1 = _pixNoise(x, y, 71);
          const n2 = _pixNoise(x >> 1, y >> 1, 79);
          const base = 236 - tire * 26 + ((n1 * 0.65 + n2 * 0.35) / 255 - 0.5) * 34;
          const v = base < 186 ? 186 : (base > 254 ? 254 : base);
          const i = (row + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      // Slightly shinier sealed tar crack lines
      ctx.strokeStyle = 'rgba(176,176,176,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(32, 80); ctx.lineTo(136, 184); ctx.lineTo(108, 310); ctx.lineTo(208, 420);
      ctx.stroke();
    } else if (kind === 'masonryRough') {
      // High matte roughness (0.84..1.00 = 214..255) with crisp grit & rougher mortar/soot streaks
      for (let y = 0; y < sz; y++) {
        const row = y * sz;
        for (let x = 0; x < sz; x++) {
          const n1 = _pixNoise(x, y, 13);
          const n2 = _pixNoise(x >> 1, y >> 1, 29);
          const v = 216 + ((n1 * 0.6 + n2 * 0.4) / 255) * 39;
          const i = (row + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      for (let s = 0; s < 20; s++) {
        const sx = Math.floor(_hash(s * 67 + 3) * sz);
        const sw = 10 + Math.floor(_hash(s * 29 + 7) * 28);
        ctx.fillStyle = 'rgba(252,252,252,0.42)';
        ctx.fillRect(sx, 0, sw, sz);
      }
    } else if (kind === 'steelRough') {
      // Oxidized architectural steel: brushed dull metal (0.54..0.86) + rough rust pits
      for (let y = 0; y < sz; y++) {
        const row = y * sz;
        const lineNoise = _pixNoise(7, y, 37);
        for (let x = 0; x < sz; x++) {
          const n1 = _pixNoise(x, y, 43);
          const rust = _pixNoise(x >> 2, y >> 2, 53) > 208 ? 46 : 0;
          const val = 148 + (lineNoise / 255) * 28 + (n1 / 255) * 20 + rust;
          const v = val > 250 ? 250 : val;
          const i = (row + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    } else {
      // Concrete formwork & sidewalk roughness: matte pitted aggregate (0.85..1.00)
      for (let y = 0; y < sz; y++) {
        const row = y * sz;
        for (let x = 0; x < sz; x++) {
          const n1 = _pixNoise(x, y, 61);
          const n2 = _pixNoise(x >> 1, y >> 1, 67);
          const v = 220 + ((n1 * 0.62 + n2 * 0.38) / 255) * 35;
          const i = (row + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      ctx.strokeStyle = 'rgb(252,252,252)';
      ctx.lineWidth = 3;
      for (let y = 0; y < sz; y += 128) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(sz, y); ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    _configureLinearTex(tex, 1, 1);
    _mpDataTexCache[kind] = tex;
    return tex;
  }

  // ---------- High-Res 512px / 1024px Gritty Weathered Procedural PBR Textures ----------
  function getMPTexture(kind) {
    if (_mpTexCache[kind]) return _mpTexCache[kind];
    const isHero1024 = (
      kind === 'asphalt' ||
      kind === 'sidewalk' ||
      kind === 'weatheredBrick' ||
      kind === 'weatheredLimestone' ||
      kind === 'weatheredConcrete'
    );
    const sz = isHero1024 ? 1024 : 512;
    const sc = sz / 256; // scale factor relative to original 256px reference coords
    const canvas = document.createElement('canvas');
    canvas.width = sz;
    canvas.height = sz;
    const ctx = canvas.getContext('2d');

    if (kind === 'asphalt') {
      // Exact base color #292d31 preserved for seamless z = 210 city-to-bridge match
      ctx.fillStyle = '#292d31';
      ctx.fillRect(0, 0, sz, sz);
      // Subtle weathered patch tonal variation (neutral average)
      for (let p = 0; p < 18; p++) {
        const px = _hash(p * 41 + 3) * sz;
        const py = _hash(p * 83 + 11) * sz;
        const pr = (18 + _hash(p * 19 + 5) * 34) * sc;
        ctx.fillStyle = (p & 1) ? 'rgba(54,59,64,0.10)' : 'rgba(22,25,28,0.10)';
        ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
      }
      // Subtle twin tire wear tracks matching original bands
      ctx.fillStyle = 'rgba(18,20,22,0.20)';
      ctx.fillRect(42 * sc, 0, 36 * sc, sz);
      ctx.fillRect(178 * sc, 0, 36 * sc, sz);
      // High-frequency crisp mineral aggregate grit via fast ImageData
      _applyPixelGrit(ctx, sz, 24, 101, 'aggregate');
      // Fine branching tar cracks (sharp at 1024px)
      ctx.strokeStyle = 'rgba(13,14,16,0.52)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(16 * sc, 40 * sc); ctx.lineTo(44 * sc, 68 * sc); ctx.lineTo(68 * sc, 92 * sc);
      ctx.lineTo(60 * sc, 126 * sc); ctx.lineTo(54 * sc, 155 * sc); ctx.lineTo(82 * sc, 184 * sc); ctx.lineTo(104 * sc, 210 * sc);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(15,16,18,0.34)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(68 * sc, 92 * sc); ctx.lineTo(96 * sc, 106 * sc); ctx.lineTo(118 * sc, 118 * sc);
      ctx.moveTo(192 * sc, 18 * sc); ctx.lineTo(176 * sc, 64 * sc); ctx.lineTo(186 * sc, 112 * sc);
      ctx.stroke();
    } else if (kind === 'sidewalk') {
      // Exact base color #898c8d preserved for seamless z = 210 city-to-bridge match
      ctx.fillStyle = '#898c8d';
      ctx.fillRect(0, 0, sz, sz);
      // Subtle per-slab tonal variation (centered around #898c8d)
      const step = 64 * sc;
      for (let gx = 0; gx < 4; gx++) {
        for (let gy = 0; gy < 4; gy++) {
          const delta = Math.round((_hash(gx * 29 + gy * 53 + 7) - 0.5) * 10);
          const r = 137 + delta, g = 140 + delta, b = 141 + delta;
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(gx * step, gy * step, step, step);
        }
      }
      // Subtle curb-edge / gutter shadow bands matching original proportions
      ctx.fillStyle = 'rgba(40,42,40,0.13)';
      ctx.fillRect(0, 0, sz, 22 * sc);
      ctx.fillRect(0, sz - 24 * sc, sz, 24 * sc);
      // Crisp broom-finish concrete grain via fast ImageData
      _applyPixelGrit(ctx, sz, 20, 203, 'broom');
      // Crisp slab expansion joints + micro-bevel highlight
      for (let k = 0; k < sz; k += step) {
        ctx.fillStyle = 'rgba(182,186,186,0.22)';
        ctx.fillRect(0, k + 2.5, sz, 2.0);
        ctx.fillRect(k + 2.5, 0, 2.0, sz);
        ctx.strokeStyle = 'rgba(42,46,48,0.56)';
        ctx.lineWidth = 3.2;
        ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(sz, k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k, sz); ctx.stroke();
      }
      // Subtle weathered hairline fracture inside one slab
      ctx.strokeStyle = 'rgba(46,49,51,0.34)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(step * 1.15, step * 2.0);
      ctx.lineTo(step * 1.38, step * 2.34);
      ctx.lineTo(step * 1.52, step * 2.68);
      ctx.lineTo(step * 1.72, step * 2.98);
      ctx.stroke();
    } else if (kind === 'plaza') {
      ctx.fillStyle = '#828483';
      ctx.fillRect(0, 0, sz, sz);
      const cell = sz / 4;
      for (let gx = 0; gx < 4; gx++) {
        for (let gy = 0; gy < 4; gy++) {
          const shade = 118 + ((gx * 7 + gy * 11) % 18);
          ctx.fillStyle = `rgb(${shade},${shade - 1},${shade - 4})`;
          ctx.fillRect(gx * cell + 3, gy * cell + 3, cell - 6, cell - 6);
          // Crisp chamfered paver highlight on top/left inner edge
          ctx.fillStyle = 'rgba(218,220,218,0.16)';
          ctx.fillRect(gx * cell + 3, gy * cell + 3, cell - 6, 3);
          ctx.fillRect(gx * cell + 3, gy * cell + 3, 3, cell - 6);
        }
      }
      _applyPixelGrit(ctx, sz, 20, 307, 'aggregate');
      ctx.strokeStyle = 'rgba(44,46,48,0.60)';
      ctx.lineWidth = 3.5;
      for (let k = 0; k <= sz; k += cell) {
        ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(sz, k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k, sz); ctx.stroke();
      }
    } else if (kind === 'weatheredBrick') {
      ctx.fillStyle = '#4a443f';
      ctx.fillRect(0, 0, sz, sz);
      const rows = 32;
      const cols = 16;
      const bh = sz / rows;
      const bw = sz / cols;
      for (let r = 0; r < rows; r++) {
        const offset = (r & 1) ? bw * 0.5 : 0;
        for (let c = -1; c <= cols; c++) {
          const h = _hash(r * 97 + c * 31 + 17);
          const h2 = _hash(r * 53 + c * 71 + 91);
          const rCol = Math.round(144 + h * 42 - (h2 > 0.84 ? 32 : 0));
          const gCol = Math.round(116 + h * 32 - (h2 > 0.84 ? 26 : 0));
          const bCol = Math.round(102 + h * 24 - (h2 > 0.84 ? 22 : 0));
          const bx = c * bw + offset + 3.0;
          const by = r * bh + 2.8;
          const w = bw - 6.0;
          const ht = bh - 5.2;
          ctx.fillStyle = `rgb(${rCol},${gCol},${bCol})`;
          ctx.fillRect(bx, by, w, ht);
          // Crisp top sun catch & recessed bottom mortar shadow
          ctx.fillStyle = 'rgba(224,210,196,0.12)';
          ctx.fillRect(bx, by, w, 2.2);
          ctx.fillStyle = 'rgba(26,20,16,0.22)';
          ctx.fillRect(bx, by + ht - 3.6, w, 3.6);
        }
      }
      for (let s = 0; s < 30; s++) {
        const sx = Math.floor(_hash(s * 113 + 5) * sz);
        const sw = 10 + Math.floor(_hash(s * 41 + 9) * 38);
        const sh = 160 + Math.floor(_hash(s * 67 + 3) * 620);
        const sy = Math.floor(_hash(s * 29 + 11) * (sz - sh * 0.5));
        const g = ctx.createLinearGradient(0, sy, 0, sy + sh);
        g.addColorStop(0, 'rgba(22,20,18,0.28)');
        g.addColorStop(0.55, 'rgba(30,28,26,0.12)');
        g.addColorStop(1, 'rgba(30,28,26,0)');
        ctx.fillStyle = g;
        ctx.fillRect(sx, sy, sw, sh);
      }
      _applyPixelGrit(ctx, sz, 24, 409, 'aggregate');
    } else if (kind === 'weatheredLimestone') {
      ctx.fillStyle = '#c0bcb4';
      ctx.fillRect(0, 0, sz, sz);
      const rows = 16;
      const rh = sz / rows;
      for (let r = 0; r < rows; r++) {
        const cols = (r % 3 === 0) ? 4 : 6;
        const cw = sz / cols;
        const off = (r & 1) ? cw * 0.5 : 0;
        for (let c = -1; c <= cols; c++) {
          const h = _hash(r * 61 + c * 37 + 13);
          const v = Math.round(170 + h * 28);
          const bx = c * cw + off + 3;
          const by = r * rh + 3;
          ctx.fillStyle = `rgb(${v + 4},${v + 1},${v - 5})`;
          ctx.fillRect(bx, by, cw - 6, rh - 6);
          ctx.fillStyle = 'rgba(244,242,236,0.14)';
          ctx.fillRect(bx, by, cw - 6, 3);
        }
        ctx.fillStyle = 'rgba(52,50,46,0.44)';
        ctx.fillRect(0, r * rh, sz, 4.0);
        const dg = ctx.createLinearGradient(0, r * rh + 4, 0, r * rh + 22);
        dg.addColorStop(0, 'rgba(40,38,36,0.18)');
        dg.addColorStop(1, 'rgba(40,38,36,0)');
        ctx.fillStyle = dg;
        ctx.fillRect(0, r * rh + 4, sz, 18);
      }
      for (let s = 0; s < 26; s++) {
        const sx = Math.floor(_hash(s * 89 + 7) * sz);
        const sw = 14 + Math.floor(_hash(s * 43 + 19) * 48);
        const g = ctx.createLinearGradient(0, 0, 0, sz);
        g.addColorStop(0, 'rgba(36,34,32,0.20)');
        g.addColorStop(0.5, 'rgba(36,34,32,0.06)');
        g.addColorStop(1, 'rgba(36,34,32,0.16)');
        ctx.fillStyle = g;
        ctx.fillRect(sx, 0, sw, sz);
      }
      _applyPixelGrit(ctx, sz, 20, 521, 'broom');
    } else if (kind === 'weatheredConcrete') {
      ctx.fillStyle = '#a8aaac';
      ctx.fillRect(0, 0, sz, sz);
      const pH = sz / 8;
      const pW = sz / 4;
      for (let py = 0; py < sz; py += pH) {
        for (let px = 0; px < sz; px += pW) {
          const v = 152 + Math.floor(_hash(px * 7 + py * 13) * 24);
          ctx.fillStyle = `rgb(${v},${v},${v - 1})`;
          ctx.fillRect(px + 2, py + 2, pW - 4, pH - 4);
          // Subtle formwork edge highlight
          ctx.fillStyle = 'rgba(220,224,226,0.12)';
          ctx.fillRect(px + 2, py + 2, pW - 4, 2.5);
        }
      }
      ctx.strokeStyle = 'rgba(46,48,52,0.48)';
      ctx.lineWidth = 3.5;
      for (let y = 0; y < sz; y += pH) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(sz, y); ctx.stroke();
      }
      for (let x = 0; x < sz; x += pW) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, sz); ctx.stroke();
      }
      // Crisp tie-rod pits + oxidized drip stains
      for (let y = pH * 0.5; y < sz; y += pH) {
        for (let x = pW * 0.25; x < sz; x += pW * 0.5) {
          ctx.fillStyle = 'rgba(36,34,32,0.64)';
          ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(186,188,190,0.28)';
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(x, y, 5.5, 0.2, Math.PI - 0.2); ctx.stroke();
          const rg = ctx.createLinearGradient(0, y + 4, 0, y + 58);
          rg.addColorStop(0, 'rgba(84,54,36,0.28)');
          rg.addColorStop(1, 'rgba(84,54,36,0)');
          ctx.fillStyle = rg;
          ctx.fillRect(x - 4, y + 4, 8, 54);
        }
      }
      for (let s = 0; s < 30; s++) {
        const sx = Math.floor(_hash(s * 79 + 3) * sz);
        const sw = 10 + Math.floor(_hash(s * 31 + 11) * 34);
        ctx.fillStyle = 'rgba(28,30,32,0.13)';
        ctx.fillRect(sx, 0, sw, sz);
      }
      _applyPixelGrit(ctx, sz, 24, 631, 'aggregate');
    } else if (kind === 'stoneTrim') {
      ctx.fillStyle = '#aeaba4';
      ctx.fillRect(0, 0, sz, sz);
      _applyPixelGrit(ctx, sz, 26, 701, 'aggregate');
      ctx.fillStyle = 'rgba(30,28,26,0.28)';
      ctx.fillRect(0, 0, sz, 14 * sc);
      ctx.fillRect(0, sz - 18 * sc, sz, 18 * sc);
      ctx.fillStyle = 'rgba(226,224,218,0.16)';
      ctx.fillRect(0, 14 * sc, sz, 3);
    } else if (kind === 'weatheredIron') {
      ctx.fillStyle = '#2d3135';
      ctx.fillRect(0, 0, sz, sz);
      // Subtle rust blotches
      for (let p = 0; p < 48; p++) {
        const px = _hash(p * 67 + 3) * sz;
        const py = _hash(p * 157 + 11) * sz;
        const rw = 8 + _hash(p * 23 + 5) * 28;
        const rh = 3 + _hash(p * 37 + 7) * 10;
        ctx.fillStyle = (p % 3 === 0) ? 'rgba(118,66,40,0.26)' : 'rgba(64,69,74,0.20)';
        ctx.fillRect(px, py, rw, rh);
      }
      _applyPixelGrit(ctx, sz, 22, 809, 'brushed');
      ctx.strokeStyle = 'rgba(16,18,20,0.62)';
      ctx.lineWidth = 3;
      for (let k = 0; k < sz; k += 128) {
        ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(sz, k); ctx.stroke();
        // Rivet rows along plate seams
        ctx.fillStyle = 'rgba(72,78,84,0.52)';
        for (let rx = 16; rx < sz; rx += 32) {
          ctx.beginPath(); ctx.arc(rx, k + 10, 2.5, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else if (kind === 'urbanGlazing') {
      ctx.fillStyle = '#161e24';
      ctx.fillRect(0, 0, sz, sz);
      const grid = 4;
      const cell = sz / grid;
      for (let gx = 0; gx < grid; gx++) {
        for (let gy = 0; gy < grid; gy++) {
          const x0 = gx * cell;
          const y0 = gy * cell;
          const h = _hash(gx * 43 + gy * 89 + 19);
          const g = ctx.createLinearGradient(x0, y0, x0, y0 + cell);
          if (h > 0.78) {
            g.addColorStop(0, '#26221c');
            g.addColorStop(0.55, '#463b2c');
            g.addColorStop(1, '#2c2720');
          } else if (h > 0.45) {
            g.addColorStop(0, '#141d24');
            g.addColorStop(0.5, '#24333d');
            g.addColorStop(1, '#18222a');
          } else {
            g.addColorStop(0, '#0e1419');
            g.addColorStop(0.6, '#172027');
            g.addColorStop(1, '#11181e');
          }
          ctx.fillStyle = g;
          ctx.fillRect(x0 + 4, y0 + 4, cell - 8, cell - 8);

          if (h > 0.30 && h < 0.72) {
            const blindH = Math.floor(cell * (0.22 + (h - 0.3) * 0.7));
            ctx.fillStyle = 'rgba(88,94,98,0.22)';
            for (let by = y0 + 6; by < y0 + blindH; by += 6) {
              ctx.fillRect(x0 + 6, by, cell - 12, 3);
            }
          }

          ctx.fillStyle = 'rgba(168,184,196,0.05)';
          ctx.beginPath();
          ctx.moveTo(x0 + 10, y0 + 6);
          ctx.lineTo(x0 + cell * 0.44, y0 + 6);
          ctx.lineTo(x0 + 10, y0 + cell * 0.52);
          ctx.closePath();
          ctx.fill();

          ctx.strokeStyle = '#101417';
          ctx.lineWidth = 6;
          ctx.strokeRect(x0 + 3, y0 + 3, cell - 6, cell - 6);
        }
      }
    } else if (kind === 'roofCedar') {
      ctx.fillStyle = '#999288';
      ctx.fillRect(0, 0, sz, sz);
      const rib = 16 * sc;
      for (let x = 0; x < sz; x += rib) {
        const v = 134 + Math.floor(_hash(x * 17 + 3) * 30);
        ctx.fillStyle = `rgb(${v + 4},${v},${v - 5})`;
        ctx.fillRect(x + 2, 0, rib - 4, sz);
        ctx.fillStyle = 'rgba(32,28,24,0.40)';
        ctx.fillRect(x, 0, 2.5, sz);
      }
      _applyPixelGrit(ctx, sz, 18, 907, 'aggregate');
      ctx.fillStyle = 'rgba(24,22,20,0.48)';
      ctx.fillRect(0, 54 * sc, sz, 5 * sc);
      ctx.fillRect(0, 142 * sc, sz, 5 * sc);
      ctx.fillRect(0, 214 * sc, sz, 5 * sc);
    } else if (kind === 'turf') {
      // Rich grounded urban green-space lawn with crisp micro-blades & organic mottling
      ctx.fillStyle = '#44533c';
      ctx.fillRect(0, 0, sz, sz);
      for (let p = 0; p < 28; p++) {
        const px = Math.floor(_hash(p * 47 + 9) * sz);
        const py = Math.floor(_hash(p * 83 + 5) * sz);
        const pr = (10 + Math.floor(_hash(p * 19 + 13) * 18)) * sc;
        ctx.fillStyle = (p & 1) ? 'rgba(54,68,44,0.18)' : 'rgba(72,66,52,0.14)';
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
      _applyPixelGrit(ctx, sz, 28, 991, 'aggregate');
      // Crisp micro-blade directional texture strokes
      ctx.lineWidth = 1.1;
      for (let b = 0; b < 900; b++) {
        const bx = _hash(b * 37 + 1) * sz;
        const by = _hash(b * 73 + 5) * sz;
        const lean = (_hash(b * 19 + 9) - 0.5) * 4;
        ctx.strokeStyle = (b & 1) ? 'rgba(92,114,74,0.28)' : 'rgba(46,58,38,0.26)';
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + lean, by - 4 - _hash(b * 11) * 4);
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    _configureColorTex(tex, 1, 1);
    _mpTexCache[kind] = tex;
    return tex;
  }

  function getFacadeTexture(archStyle) {
    if (archStyle === 'brick_loft') return getMPTexture('weatheredBrick');
    if (archStyle === 'brutalist_tower') return getMPTexture('weatheredConcrete');
    if (archStyle === 'urban_brownstone') return getMPTexture('weatheredBrick');
    return getMPTexture('weatheredLimestone');
  }

  // ---------- Non-Plastic Weathered Concrete, Steel & Matte Green PBR Materials ----------
  // ALL urban structures explicitly enforce `side: THREE.FrontSide` backface culling!
  function getMPMaterial(key) {
    if (_mpMatCache[key]) return _mpMatCache[key];
    let m;
    switch (key) {
      case 'asphalt':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('asphalt'),
          roughnessMap: getMPRoughnessMap('asphaltRough'),
          bumpMap: getMPRoughnessMap('asphaltRough'),
          bumpScale: 0.016,
          color: 0xffffff,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
        break;
      case 'markingWhite':
        m = new THREE.MeshStandardMaterial({
          color: 0xc2c4c0,
          roughness: 0.92,
          metalness: 0.0,
          envMapIntensity: 0.22,
          side: THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        break;
      case 'markingAmber':
        m = new THREE.MeshStandardMaterial({
          color: 0xb28b3d,
          roughness: 0.92,
          metalness: 0.0,
          envMapIntensity: 0.22,
          side: THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        break;
      case 'sidewalk':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('sidewalk'),
          roughnessMap: getMPRoughnessMap('concreteRough'),
          bumpMap: getMPTexture('sidewalk'),
          bumpScale: 0.014,
          color: 0xd8dad5,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.25,
          side: THREE.FrontSide,
        });
        break;
      case 'curb':
        m = new THREE.MeshStandardMaterial({
          roughnessMap: getMPRoughnessMap('concreteRough'),
          color: 0x6f7275,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
        break;
      case 'plaza':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('plaza'),
          roughnessMap: getMPRoughnessMap('concreteRough'),
          bumpMap: getMPTexture('plaza'),
          bumpScale: 0.016,
          color: 0xd4d6d3,
          roughness: 0.93,
          metalness: 0.0,
          envMapIntensity: 0.26,
          side: THREE.FrontSide,
        });
        break;
      case 'padPaved':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('plaza'),
          roughnessMap: getMPRoughnessMap('concreteRough'),
          bumpMap: getMPTexture('plaza'),
          bumpScale: 0.014,
          color: 0xd0d2d4,
          vertexColors: true,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
        break;
      case 'padGreen':
        // Preserved green space allocations — completely matte organic turf
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('turf'),
          color: 0xd4ddd0,
          roughness: 0.98,
          metalness: 0.0,
          envMapIntensity: 0.16,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgLimestone':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('weatheredLimestone'),
          roughnessMap: getMPRoughnessMap('masonryRough'),
          bumpMap: getMPTexture('weatheredLimestone'),
          bumpScale: 0.03,
          vertexColors: true,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.25,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgBrick':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('weatheredBrick'),
          roughnessMap: getMPRoughnessMap('masonryRough'),
          bumpMap: getMPTexture('weatheredBrick'),
          bumpScale: 0.04,
          vertexColors: true,
          roughness: 0.95,
          metalness: 0.0,
          envMapIntensity: 0.22,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgConcrete':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('weatheredConcrete'),
          roughnessMap: getMPRoughnessMap('concreteRough'),
          bumpMap: getMPTexture('weatheredConcrete'),
          bumpScale: 0.035,
          vertexColors: true,
          roughness: 0.96,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgStoneTrim':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('stoneTrim'),
          roughnessMap: getMPRoughnessMap('masonryRough'),
          vertexColors: true,
          roughness: 0.93,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgIron':
        // Weathered oxidized industrial steel (dull brushed metal, zero plastic gloss)
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('weatheredIron'),
          roughnessMap: getMPRoughnessMap('steelRough'),
          bumpMap: getMPTexture('weatheredIron'),
          bumpScale: 0.02,
          vertexColors: true,
          roughness: 0.64,
          metalness: 0.62,
          envMapIntensity: 0.54,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgGlazing':
        // Opaque FrontSide grounded dusty urban glazing (seals recessed windows completely)
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('urbanGlazing'),
          color: 0xd2dce2,
          roughness: 0.36,
          metalness: 0.18,
          envMapIntensity: 0.58,
          transparent: false,
          side: THREE.FrontSide,
        });
        break;
      case 'bldgRoofCedar':
        m = new THREE.MeshStandardMaterial({
          map: getMPTexture('roofCedar'),
          roughnessMap: getMPRoughnessMap('masonryRough'),
          vertexColors: true,
          roughness: 0.95,
          metalness: 0.0,
          envMapIntensity: 0.22,
          side: THREE.FrontSide,
        });
        break;
      case 'lampMetal':
        m = new THREE.MeshStandardMaterial({
          roughnessMap: getMPRoughnessMap('steelRough'),
          color: 0x2b3035,
          roughness: 0.62,
          metalness: 0.64,
          envMapIntensity: 0.56,
          side: THREE.FrontSide,
        });
        break;
      case 'lampGlow':
        m = new THREE.MeshStandardMaterial({
          color: 0xf2e6cc,
          emissive: 0xffdea6,
          emissiveIntensity: 0.62,
          roughness: 0.42,
          metalness: 0.05,
          envMapIntensity: 0.3,
          side: THREE.FrontSide,
        });
        break;
      default:
        m = new THREE.MeshStandardMaterial({
          color: 0x7e8286,
          roughness: 0.94,
          metalness: 0.0,
          envMapIntensity: 0.24,
          side: THREE.FrontSide,
        });
    }
    _mpMatCache[key] = m;
    return m;
  }

  // ---------- Lightweight World-Space Continuous Geometry Batcher ----------
  function createBatch(withColors) {
    return {
      pos: [],
      nrm: [],
      uv: [],
      col: withColors ? [] : null,
      idx: [],
      vCount: 0,
    };
  }

  const _tmpCol = new THREE.Color();

  function _mulHex(hex, shade) {
    _tmpCol.setHex(hex !== undefined ? hex : 0xffffff);
    const s = shade !== undefined ? shade : 1;
    return [
      Math.min(1, _tmpCol.r * s),
      Math.min(1, _tmpCol.g * s),
      Math.min(1, _tmpCol.b * s),
    ];
  }

  function pushOrientedQuad(batch, cx, y, cz, w, len, yaw, uvScale, hexColor) {
    const c = Math.cos(yaw || 0), s = Math.sin(yaw || 0);
    const hw = w * 0.5, hl = len * 0.5;
    const base = batch.vCount;
    const sc = uvScale || 0.25;

    const corners = [
      [-hw, -hl, 0, 0],
      [ hw, -hl, w * sc, 0],
      [ hw,  hl, w * sc, len * sc],
      [-hw,  hl, 0, len * sc],
    ];

    let cr = 1, cg = 1, cb = 1;
    if (batch.col) {
      const rgb = _mulHex(hexColor, 1);
      cr = rgb[0]; cg = rgb[1]; cb = rgb[2];
    }

    for (let i = 0; i < 4; i++) {
      const lx = corners[i][0], lz = corners[i][1];
      const wx = cx + lx * c + lz * s;
      const wz = cz - lx * s + lz * c;
      batch.pos.push(wx, y, wz);
      batch.nrm.push(0, 1, 0);
      batch.uv.push(corners[i][2], corners[i][3]);
      if (batch.col) batch.col.push(cr, cg, cb);
    }
    batch.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    batch.vCount += 4;
  }

  function pushCrownedRoadQuad(batch, cx, yEdge, yCrown, cz, w, len, yaw, uvScale) {
    const c = Math.cos(yaw || 0), s = Math.sin(yaw || 0);
    const hw = w * 0.5, hl = len * 0.5;
    const base = batch.vCount;
    const sc = uvScale || 0.16;

    const pts = [
      [-hw, yEdge,  -hl, 0, 0],
      [  0, yCrown, -hl, hw * sc, 0],
      [ hw, yEdge,  -hl, w * sc, 0],
      [-hw, yEdge,   hl, 0, len * sc],
      [  0, yCrown,  hl, hw * sc, len * sc],
      [ hw, yEdge,   hl, w * sc, len * sc],
    ];
    for (let i = 0; i < 6; i++) {
      const lx = pts[i][0], ly = pts[i][1], lz = pts[i][2];
      const wx = cx + lx * c + lz * s;
      const wz = cz - lx * s + lz * c;
      batch.pos.push(wx, ly, wz);
      batch.nrm.push(0, 1, 0);
      batch.uv.push(pts[i][3], pts[i][4]);
    }
    batch.idx.push(
      base + 0, base + 4, base + 1,
      base + 0, base + 3, base + 4,
      base + 1, base + 5, base + 2,
      base + 1, base + 4, base + 5
    );
    batch.vCount += 6;
  }

  function pushOrientedBox(batch, cx, y0, cz, w, h, d, yaw, hexColor, uvScale, skipBottom, topShade, botShade) {
    const c = Math.cos(yaw || 0), s = Math.sin(yaw || 0);
    const hx = w * 0.5, hz = d * 0.5;
    const y1 = y0 + h;
    const sc = uvScale || 0.16;

    const topCol = batch.col ? _mulHex(hexColor, topShade !== undefined ? topShade : 1.0) : null;
    const botCol = batch.col ? _mulHex(hexColor, botShade !== undefined ? botShade : 1.0) : null;

    const addFace = (verts, nx, ny, nz, uLen, vLen, vColors) => {
      const base = batch.vCount;
      const wnx = nx * c + nz * s;
      const wnz = -nx * s + nz * c;
      const uvs = [[0, 0], [uLen * sc, 0], [uLen * sc, vLen * sc], [0, vLen * sc]];
      for (let i = 0; i < 4; i++) {
        const lx = verts[i][0], ly = verts[i][1], lz = verts[i][2];
        const wx = cx + lx * c + lz * s;
        const wz = cz - lx * s + lz * c;
        batch.pos.push(wx, ly, wz);
        batch.nrm.push(wnx, ny, wnz);
        batch.uv.push(uvs[i][0], uvs[i][1]);
        if (batch.col) {
          const vc = vColors[i];
          batch.col.push(vc[0], vc[1], vc[2]);
        }
      }
      batch.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      batch.vCount += 4;
    };

    const sideCols = [botCol, botCol, topCol, topCol];
    const flatTopCols = [topCol, topCol, topCol, topCol];
    const flatBotCols = [botCol, botCol, botCol, botCol];

    addFace([[hx, y0, hz], [hx, y0, -hz], [hx, y1, -hz], [hx, y1, hz]], 1, 0, 0, d, h, sideCols);
    addFace([[-hx, y0, -hz], [-hx, y0, hz], [-hx, y1, hz], [-hx, y1, -hz]], -1, 0, 0, d, h, sideCols);
    addFace([[-hx, y0, hz], [hx, y0, hz], [hx, y1, hz], [-hx, y1, hz]], 0, 0, 1, w, h, sideCols);
    addFace([[hx, y0, -hz], [-hx, y0, -hz], [-hx, y1, -hz], [hx, y1, -hz]], 0, 0, -1, w, h, sideCols);
    addFace([[-hx, y1, hz], [hx, y1, hz], [hx, y1, -hz], [-hx, y1, -hz]], 0, 1, 0, w, d, flatTopCols);
    if (!skipBottom) {
      addFace([[-hx, y0, -hz], [hx, y0, -hz], [hx, y0, hz], [-hx, y0, hz]], 0, -1, 0, w, d, flatBotCols);
    }
  }

  function finalizeBatch(batch, material, name, castShadow, receiveShadow) {
    if (!batch || batch.vCount === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(batch.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(batch.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(batch.uv, 2));
    if (batch.col) g.setAttribute('color', new THREE.Float32BufferAttribute(batch.col, 3));
    g.setIndex(batch.idx);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.name = name || 'MP_BATCH';
    mesh.castShadow = !!castShadow;
    mesh.receiveShadow = receiveShadow !== false;
    mesh.userData.isMasterPlan = true;
    return mesh;
  }

  // Transform building-local primitives into world space (anchored to b._gy)
  function pushBuildingLocalBox(batch, b, lx, ly0, lz, bw, bh, bd, hexColor, uvScale, topShade, botShade) {
    const c = Math.cos(b.ry || 0), s = Math.sin(b.ry || 0);
    const wx = b.x + lx * c + lz * s;
    const wz = b.z - lx * s + lz * c;
    const gy = b._gy || 0;
    pushOrientedBox(batch, wx, gy + ly0, wz, bw, bh, bd, b.ry || 0, hexColor, uvScale || 0.16, true, topShade, botShade);
  }

  // Push a building-local quad (p0->p1->p2->p3 strict CCW looking from outside along nl)
  function pushBldgQuad(batch, b, p0, p1, p2, p3, nl, uv0, uv1, uv2, uv3, hexColor, sh0, sh1, sh2, sh3) {
    const c = Math.cos(b.ry || 0), s = Math.sin(b.ry || 0);
    const gy = b._gy || 0;
    const base = batch.vCount;
    const wnx = nl[0] * c + nl[2] * s;
    const wny = nl[1];
    const wnz = -nl[0] * s + nl[2] * c;

    const pts = [p0, p1, p2, p3];
    const uvs = [uv0, uv1, uv2, uv3];
    const shs = [sh0, sh1, sh2, sh3];

    let r0 = 1, g0 = 1, b0 = 1;
    if (batch.col) {
      _tmpCol.setHex(hexColor !== undefined ? hexColor : 0xffffff);
      r0 = _tmpCol.r; g0 = _tmpCol.g; b0 = _tmpCol.b;
    }

    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const wx = b.x + p[0] * c + p[2] * s;
      const wz = b.z - p[0] * s + p[2] * c;
      batch.pos.push(wx, gy + p[1], wz);
      batch.nrm.push(wnx, wny, wnz);
      batch.uv.push(uvs[i][0], uvs[i][1]);
      if (batch.col) {
        const sh = shs[i] !== undefined ? shs[i] : 1.0;
        batch.col.push(Math.min(1, r0 * sh), Math.min(1, g0 * sh), Math.min(1, b0 * sh));
      }
    }
    batch.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    batch.vCount += 4;
  }

  // Push a building-local cylinder/cone with verified outward CCW winding
  function pushBldgCylinder(batch, b, lx, ly0, lz, radTop, radBot, h, segs, hexColor, uvScale) {
    const c = Math.cos(b.ry || 0), s = Math.sin(b.ry || 0);
    const gy = b._gy || 0;
    const sc = uvScale || 0.3;
    const n = segs || 10;
    const rgb = batch.col ? _mulHex(hexColor, 1) : null;
    const topRgb = batch.col ? _mulHex(hexColor, 1.06) : null;

    const toWorld = (px, py, pz) => [
      b.x + px * c + pz * s,
      gy + py,
      b.z - px * s + pz * c,
    ];

    // Slope normal component for tapered cones
    const dr = radBot - radTop;
    const hyp = Math.hypot(h, dr) || 1;
    const nr = h / hyp;
    const ny = dr / hyp;

    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const ca0 = Math.cos(a0), sa0 = Math.sin(a0);
      const ca1 = Math.cos(a1), sa1 = Math.sin(a1);

      const b0 = toWorld(lx + ca0 * radBot, ly0, lz + sa0 * radBot);
      const b1 = toWorld(lx + ca1 * radBot, ly0, lz + sa1 * radBot);
      const t1 = toWorld(lx + ca1 * radTop, ly0 + h, lz + sa1 * radTop);
      const t0 = toWorld(lx + ca0 * radTop, ly0 + h, lz + sa0 * radTop);

      const base = batch.vCount;
      const n0x = (ca0 * c + sa0 * s) * nr, n0z = (-ca0 * s + sa0 * c) * nr;
      const n1x = (ca1 * c + sa1 * s) * nr, n1z = (-ca1 * s + sa1 * c) * nr;
      const u0 = (i / n) * 2 * Math.PI * Math.max(radBot, radTop) * sc;
      const u1 = ((i + 1) / n) * 2 * Math.PI * Math.max(radBot, radTop) * sc;
      const vh = h * sc;

      batch.pos.push(...b0, ...b1, ...t1, ...t0);
      batch.nrm.push(n0x, ny, n0z, n1x, ny, n1z, n1x, ny, n1z, n0x, ny, n0z);
      batch.uv.push(u0, 0, u1, 0, u1, vh, u0, vh);
      if (batch.col) batch.col.push(...rgb, ...rgb, ...topRgb, ...topRgb);
      batch.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
      batch.vCount += 4;
    }

    if (radTop > 0.02) {
      const center = toWorld(lx, ly0 + h, lz);
      const base = batch.vCount;
      batch.pos.push(...center);
      batch.nrm.push(0, 1, 0);
      batch.uv.push(0.5, 0.5);
      if (batch.col) batch.col.push(...topRgb);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const pt = toWorld(lx + Math.cos(a) * radTop, ly0 + h, lz + Math.sin(a) * radTop);
        batch.pos.push(...pt);
        batch.nrm.push(0, 1, 0);
        batch.uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
        if (batch.col) batch.col.push(...topRgb);
      }
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        batch.idx.push(base, base + 1 + next, base + 1 + i);
      }
      batch.vCount += n + 1;
    }
  }

  // =========================================================================
  // 1. PLANAR NON-INTERSECTING ROAD NETWORK, CURBS & SIDEWALKS
  // =========================================================================
  function buildMasterPlanRoads(plan, root) {
    const asphaltBatch = createBatch(false);
    const whiteMarkBatch = createBatch(false);
    const amberMarkBatch = createBatch(false);
    const curbBatch = createBatch(false);
    const walkBatch = createBatch(false);

    const yEdge = MASTER_PLANNER.MP_ROAD_EDGE_Y;
    const yCrown = MASTER_PLANNER.MP_ROAD_CROWN_Y;
    const yMark = yCrown + 0.010;
    const curbW = MASTER_PLANNER.MP_CURB_W;
    const curbH = MASTER_PLANNER.MP_CURB_TOP_Y;
    const walkH = MASTER_PLANNER.MP_WALK_TOP_Y;

    for (let i = 0; i < plan.intersections.length; i++) {
      const ix = plan.intersections[i];
      const gy = (typeof heightAt === 'function') ? heightAt(ix.cx, ix.cz) : 0;
      pushOrientedQuad(asphaltBatch, ix.cx, gy + yCrown - 0.002, ix.cz, ix.hx * 2, ix.hz * 2, 0, 0.16);

      for (let ai = 0; ai < ix.aprons.length; ai++) {
        const ap = ix.aprons[ai];
        const apElev = _sampleFootprintElevation(ap.x, ap.z, ap.hx, ap.hz, 0);
        const skirtBot = apElev.min - 0.14;
        pushOrientedBox(walkBatch, ap.x, skirtBot, ap.z, ap.hx * 2, (apElev.center + walkH) - skirtBot, ap.hz * 2, 0, 0xffffff, 0.28, true);
      }

      const stripeW = 0.48, stripeGap = 0.56, barDepth = 2.1;
      const drawXWalkNS = (zPos) => {
        const span = ix.hx * 2 - 1.6;
        const count = Math.max(3, Math.floor(span / (stripeW + stripeGap)));
        const totalW = count * stripeW + (count - 1) * stripeGap;
        const xStart = ix.cx - totalW * 0.5 + stripeW * 0.5;
        for (let k = 0; k < count; k++) {
          pushOrientedQuad(whiteMarkBatch, xStart + k * (stripeW + stripeGap), gy + yMark, zPos, stripeW, barDepth, 0, 1);
        }
      };
      const drawXWalkEW = (xPos) => {
        const span = ix.hz * 2 - 1.6;
        const count = Math.max(3, Math.floor(span / (stripeW + stripeGap)));
        const totalW = count * stripeW + (count - 1) * stripeGap;
        const zStart = ix.cz - totalW * 0.5 + stripeW * 0.5;
        for (let k = 0; k < count; k++) {
          pushOrientedQuad(whiteMarkBatch, xPos, gy + yMark, zStart + k * (stripeW + stripeGap), barDepth, stripeW, 0, 1);
        }
      };
      drawXWalkNS(ix.cz - ix.hz + barDepth * 0.65);
      drawXWalkNS(ix.cz + ix.hz - barDepth * 0.65);
      drawXWalkEW(ix.cx - ix.hx + barDepth * 0.65);
      drawXWalkEW(ix.cx + ix.hx - barDepth * 0.65);
    }

    for (let i = 0; i < plan.roadSegments.length; i++) {
      const seg = plan.roadSegments[i];
      const gy = (typeof heightAt === 'function') ? heightAt(seg.mx, seg.mz) : 0;
      pushCrownedRoadQuad(asphaltBatch, seg.mx, gy + yEdge, gy + yCrown, seg.mz, seg.hw * 2, seg.len, seg.yaw, 0.16);

      const edgeOff = seg.hw - 0.34;
      for (const sgn of [-1, 1]) {
        const ex = seg.mx + sgn * edgeOff * seg.nx;
        const ez = seg.mz + sgn * edgeOff * seg.nz;
        pushOrientedQuad(whiteMarkBatch, ex, gy + yEdge + 0.012, ez, 0.12, Math.max(0.5, seg.len - 1.2), seg.yaw, 1);
      }

      if (seg.lanes >= 4) {
        for (const sgn of [-1, 1]) {
          const cx = seg.mx + sgn * 0.16 * seg.nx;
          const cz = seg.mz + sgn * 0.16 * seg.nz;
          pushOrientedQuad(amberMarkBatch, cx, gy + yMark, cz, 0.13, Math.max(0.5, seg.len - 2.4), seg.yaw, 1);
        }
        const laneOff = seg.hw * 0.5;
        const dashLen = 3.2, dashPitch = 8.0;
        const usable = seg.len - 5.0;
        if (usable > 4) {
          const nDash = Math.floor(usable / dashPitch);
          const tStart = (seg.len - nDash * dashPitch) * 0.5 + dashLen * 0.5;
          for (let d = 0; d < nDash; d++) {
            const t = tStart + d * dashPitch;
            const bx = seg.x0 + seg.ux * t;
            const bz = seg.z0 + seg.uz * t;
            for (const sgn of [-1, 1]) {
              pushOrientedQuad(
                whiteMarkBatch,
                bx + sgn * laneOff * seg.nx,
                gy + yCrown + 0.006,
                bz + sgn * laneOff * seg.nz,
                0.13, dashLen, seg.yaw, 1
              );
            }
          }
        }
      } else {
        const dashLen = 3.0, dashPitch = 7.5;
        const usable = seg.len - 4.0;
        if (usable > 3.5) {
          const nDash = Math.floor(usable / dashPitch);
          const tStart = (seg.len - nDash * dashPitch) * 0.5 + dashLen * 0.5;
          for (let d = 0; d < nDash; d++) {
            const t = tStart + d * dashPitch;
            pushOrientedQuad(
              amberMarkBatch,
              seg.x0 + seg.ux * t,
              gy + yMark,
              seg.z0 + seg.uz * t,
              0.14, dashLen, seg.yaw, 1
            );
          }
        }
      }
    }

    for (let i = 0; i < plan.sidewalkSpans.length; i++) {
      const sw = plan.sidewalkSpans[i];
      const gy = (typeof heightAt === 'function') ? heightAt(sw.mx, sw.mz) : 0;
      const midBaseX = (sw.x0 + sw.x1) * 0.5;
      const midBaseZ = (sw.z0 + sw.z1) * 0.5;

      const curbOff = sw.hw + curbW * 0.5;
      const curbX = midBaseX + sw.sideSign * curbOff * sw.nx;
      const curbZ = midBaseZ + sw.sideSign * curbOff * sw.nz;
      pushOrientedBox(curbBatch, curbX, gy - 0.14, curbZ, curbW, curbH + 0.14, sw.len, sw.yaw, 0xffffff, 0.35, true);
      pushOrientedBox(walkBatch, sw.mx, gy - 0.14, sw.mz, sw.walkW, walkH + 0.14, sw.len, sw.yaw, 0xffffff, 0.28, true);
    }

    const mAsphalt = finalizeBatch(asphaltBatch, getMPMaterial('asphalt'), 'EXT_MP_ROADS_ASPHALT', false, true);
    const mWhite = finalizeBatch(whiteMarkBatch, getMPMaterial('markingWhite'), 'EXT_MP_ROADS_MARKINGS_W', false, true);
    const mAmber = finalizeBatch(amberMarkBatch, getMPMaterial('markingAmber'), 'EXT_MP_ROADS_MARKINGS_A', false, true);
    const mCurb = finalizeBatch(curbBatch, getMPMaterial('curb'), 'EXT_MP_CURBS', true, true);
    const mWalk = finalizeBatch(walkBatch, getMPMaterial('sidewalk'), 'EXT_MP_SIDEWALKS', false, true);

    if (mAsphalt) root.add(mAsphalt);
    if (mWhite) root.add(mWhite);
    if (mAmber) root.add(mAmber);
    if (mCurb) root.add(mCurb);
    if (mWalk) root.add(mWalk);
  }

  // =========================================================================
  // 2. CENTRAL CIVIC PLAZA, CONTINUOUS CITY-BLOCK PAVING & CURBED PLANTERS
  // =========================================================================
  function _clipPolyHalfPlane(poly, nx, nz, rhs) {
    // Keep points satisfying x*nx + z*nz >= rhs (convex half-plane clip)
    const out = [];
    const n = poly.length;
    if (!n) return out;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const da = a.x * nx + a.z * nz - rhs;
      const db = b.x * nx + b.z * nz - rhs;
      const inA = da >= -1e-6;
      const inB = db >= -1e-6;
      if (inA && inB) {
        out.push(b);
      } else if (inA && !inB) {
        const denom = da - db;
        const t = Math.abs(denom) > 1e-8 ? da / denom : 0;
        out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      } else if (!inA && inB) {
        const denom = da - db;
        const t = Math.abs(denom) > 1e-8 ? da / denom : 0;
        out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
        out.push(b);
      }
    }
    return out;
  }

  function _polyAreaXZ(poly) {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      sum += a.x * b.z - b.x * a.z;
    }
    return sum * 0.5;
  }

  function _pushConvexPolySlab(batch, poly, y0, y1, hexColor, uvScale) {
    if (!poly || poly.length < 3) return;
    // Enforce CCW winding viewed from +Y (negative signed area in XZ gives +Y normal)
    const pts = _polyAreaXZ(poly) > 0 ? poly.slice().reverse() : poly;
    const sc = uvScale || 0.22;
    const rgb = batch.col ? _mulHex(hexColor !== undefined ? hexColor : 0xffffff, 1.0) : null;
    const sideRgb = batch.col ? _mulHex(hexColor !== undefined ? hexColor : 0xffffff, 0.78) : null;

    // Top face fan (strictly +Y FrontSide CCW)
    const base = batch.vCount;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      batch.pos.push(pt.x, y1, pt.z);
      batch.nrm.push(0, 1, 0);
      batch.uv.push(pt.x * sc, pt.z * sc);
      if (rgb) batch.col.push(rgb[0], rgb[1], rgb[2]);
    }
    for (let i = 1; i < pts.length - 1; i++) {
      batch.idx.push(base, base + i, base + i + 1);
    }
    batch.vCount += pts.length;

    // Skirted side walls so slopes/edges never expose gaps
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      // Outward normal for CCW XZ boundary with +Y up is (-dz/len, 0, dx/len)
      const nx = -dz / len;
      const nz = dx / len;
      const sb = batch.vCount;
      const h = y1 - y0;
      batch.pos.push(
        a.x, y0, a.z,
        b.x, y0, b.z,
        b.x, y1, b.z,
        a.x, y1, a.z
      );
      batch.nrm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      batch.uv.push(0, 0, len * sc, 0, len * sc, h * sc, 0, h * sc);
      if (sideRgb) {
        for (let k = 0; k < 4; k++) batch.col.push(sideRgb[0], sideRgb[1], sideRgb[2]);
      }
      batch.idx.push(sb, sb + 1, sb + 2, sb, sb + 2, sb + 3);
      batch.vCount += 4;
    }
  }

  function buildMasterPlanPlazasAndPads(plan, root) {
    const plazaBatch = createBatch(false);
    const padPavedBatch = createBatch(true);
    const padGreenBatch = createBatch(false);
    const trimBatch = createBatch(true);

    const curbW = MASTER_PLANNER.MP_CURB_W;
    const walkTopY = MASTER_PLANNER.MP_WALK_TOP_Y;
    const blockTopY = walkTopY - 0.016; // flush courtyard surface tucked under 0.190m sidewalks
    const apronTopY = walkTopY - 0.008; // parcel apron bridges sidewalk cleanly onto courtyard

    for (let i = 0; i < plan.plazas.length; i++) {
      const pl = plan.plazas[i];
      const elev = _sampleFootprintElevation(pl.x, pl.z, pl.w * 0.5, pl.d * 0.5, pl.ry);
      const gy = elev.center;
      const skirtY = elev.min - 0.20;
      const topY = MASTER_PLANNER.MP_PLAZA_TOP_Y;

      pushOrientedBox(plazaBatch, pl.x, skirtY, pl.z, pl.w, (gy + topY) - skirtY, pl.d, pl.ry, 0xffffff, 0.22, true);
      const borderT = 0.45, borderH = 0.16;
      pushOrientedBox(trimBatch, pl.x, gy + topY - 0.02, pl.z - pl.d * 0.5 + borderT * 0.5, pl.w, borderH + 0.02, borderT, 0, 0x605e5a, 0.25, true);
      pushOrientedBox(trimBatch, pl.x, gy + topY - 0.02, pl.z + pl.d * 0.5 - borderT * 0.5, pl.w, borderH + 0.02, borderT, 0, 0x605e5a, 0.25, true);

      // Grounded weathered stone civic monument centerpiece anchored into plaza deck
      const cx = pl.x, cz = pl.z;
      pushOrientedBox(trimBatch, cx, gy + topY - 0.04, cz, 8.8, 0.40, 8.8, 0, 0x5c5b58, 0.22, true);
      pushOrientedBox(trimBatch, cx, gy + topY + 0.36, cz, 6.4, 0.38, 6.4, 0, 0x6a6864, 0.22, true);
      pushOrientedBox(trimBatch, cx, gy + topY + 0.74, cz, 2.6, 5.4, 2.6, 0, 0x4e4e4c, 0.22, true);
      pushOrientedBox(trimBatch, cx, gy + topY + 6.14, cz, 3.1, 0.45, 3.1, 0, 0x3b3d40, 0.22, true);
      pushOrientedBox(trimBatch, cx, gy + topY + 6.59, cz, 1.4, 1.8, 1.4, 0, 0x46484b, 0.22, true);

      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        const b = new CANNON.Body({ mass: 0 });
        b.collisionFilterGroup = CANNON_GROUP_BUILDING;
        b.addShape(new CANNON.Box(new CANNON.Vec3(1.55, 4.2, 1.55)));
        b.position.set(cx, gy + topY + 4.2, cz);
        PHYS_WORLD.addBody(b);
        _mpBodies.push(b);
      }
      if (typeof STATIC_AABBS !== 'undefined') {
        STATIC_AABBS.push({
          minX: cx - 1.55, maxX: cx + 1.55,
          minZ: cz - 1.55, maxZ: cz + 1.55,
          y0: gy, y1: gy + topY + 8.5,
        });
      }
    }

    // 2a. Continuous block-interior courtyard paving across all 16 city superblocks (z <= 210),
    // cleanly tucking under surrounding sidewalks and clipping around diagonal road corridors.
    const gridRoads = (plan.roads || []).filter(r => !r.isDiag);
    const diagRoads = (plan.roads || []).filter(r => !!r.isDiag);
    const roadInsetAt = (axis, coord) => {
      for (let i = 0; i < gridRoads.length; i++) {
        const r = gridRoads[i];
        const isVert = Math.abs(r.x0 - r.x1) < 0.5;
        if (axis === 'x' && isVert && Math.abs(r.x0 - coord) < 0.5) {
          return (r.corridorHW || (r.w * 0.5 + curbW + r.walkW)) - 0.14;
        }
        if (axis === 'z' && !isVert && Math.abs(r.z0 - coord) < 0.5) {
          return (r.corridorHW || (r.w * 0.5 + curbW + r.walkW)) - 0.14;
        }
      }
      return 7.1;
    };

    const blocks = plan.blocks || [];
    for (let bi = 0; bi < blocks.length; bi++) {
      const blk = blocks[bi];
      if (blk.z1 > 210) continue; // never touch river town / bridge (z > 210)

      const ix0 = blk.x0 + roadInsetAt('x', blk.x0);
      const ix1 = blk.x1 - roadInsetAt('x', blk.x1);
      const iz0 = blk.z0 + roadInsetAt('z', blk.z0);
      const iz1 = blk.z1 - roadInsetAt('z', blk.z1);
      if (ix1 - ix0 < 4 || iz1 - iz0 < 4) continue;

      let polys = [[
        { x: ix0, z: iz1 },
        { x: ix1, z: iz1 },
        { x: ix1, z: iz0 },
        { x: ix0, z: iz0 },
      ]];

      for (let di = 0; di < diagRoads.length; di++) {
        const r = diagRoads[di];
        const rLen = r.len || Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
        if (rLen < 1) continue;
        const ux = r.ux !== undefined ? r.ux : (r.x1 - r.x0) / rLen;
        const uz = r.uz !== undefined ? r.uz : (r.z1 - r.z0) / rLen;
        const nx = r.nx !== undefined ? r.nx : -uz;
        const nz = r.nz !== undefined ? r.nz : ux;
        const chw = (r.corridorHW || (r.w * 0.5 + curbW + r.walkW)) - 0.14;
        const rx = r.cx !== undefined ? r.cx : (r.x0 + r.x1) * 0.5;
        const rz = r.cz !== undefined ? r.cz : (r.z0 + r.z1) * 0.5;
        const c0 = rx * nx + rz * nz;
        const halfLen = rLen * 0.5;

        const nextPolys = [];
        for (let pi = 0; pi < polys.length; pi++) {
          const poly = polys[pi];
          let minD = Infinity, maxD = -Infinity;
          let minT = Infinity, maxT = -Infinity;
          for (let vi = 0; vi < poly.length; vi++) {
            const pt = poly[vi];
            const d = pt.x * nx + pt.z * nz - c0;
            const t = (pt.x - rx) * ux + (pt.z - rz) * uz;
            if (d < minD) minD = d;
            if (d > maxD) maxD = d;
            if (t < minT) minT = t;
            if (t > maxT) maxT = t;
          }
          // Only split when this diagonal road segment actually cuts through the block
          if (maxT > -halfLen - 2 && minT < halfLen + 2 && minD < chw && maxD > -chw) {
            const left = _clipPolyHalfPlane(poly, -nx, -nz, -(c0 - chw));
            const right = _clipPolyHalfPlane(poly, nx, nz, c0 + chw);
            if (Math.abs(_polyAreaXZ(left)) > 4.0) nextPolys.push(left);
            if (Math.abs(_polyAreaXZ(right)) > 4.0) nextPolys.push(right);
          } else {
            nextPolys.push(poly);
          }
        }
        polys = nextPolys;
      }

      const elev = _sampleFootprintElevation((ix0 + ix1) * 0.5, (iz0 + iz1) * 0.5, (ix1 - ix0) * 0.5, (iz1 - iz0) * 0.5, 0);
      const gy = elev.center;
      const skirtY = elev.min - 0.22;
      const blkTint = blk.zone === 'civic_core' ? 0xb4b8bc
        : (blk.zone === 'civic_plaza' ? 0xc2c4c0
        : (blk.zone === 'mixed_midrise' ? 0xaab0b5 : 0xa5abb0));

      for (let pi = 0; pi < polys.length; pi++) {
        _pushConvexPolySlab(padPavedBatch, polys[pi], skirtY, gy + blockTopY, blkTint, 0.20);
      }
    }

    // 2b. Cohesive per-parcel concrete paving, darker service alleys, stone entry forecourts,
    // and clean curbed planter/courtyard turf strips (zero bare green coaster pads under towers).
    const pushParcelLocalBox = (batch, p, lx, y0, lz, wX, h, dZ, hexColor, uvScale, topShade, botShade) => {
      const c = Math.cos(p.ry), s = Math.sin(p.ry);
      const wx = p.x + lx * c + lz * s;
      const wz = p.z - lx * s + lz * c;
      pushOrientedBox(batch, wx, y0, wz, wX, h, dZ, p.ry, hexColor, uvScale, true, topShade, botShade);
    };

    const pushCurbedPlanter = (p, lx, lz, wX, dZ, gy, skirtY) => {
      if (wX < 1.3 || dZ < 1.6) return;
      const curbT = 0.16;
      const curbTop = gy + apronTopY + 0.11;
      const curbBot = Math.max(skirtY, gy - 0.04);
      const curbCol = 0x62666b;
      const turfTop = gy + apronTopY + 0.045;
      const turfBot = Math.max(skirtY, gy - 0.04);

      pushParcelLocalBox(trimBatch, p, lx, curbBot, lz - dZ * 0.5 + curbT * 0.5, wX, curbTop - curbBot, curbT, curbCol, 0.30, 0.96, 0.72);
      pushParcelLocalBox(trimBatch, p, lx, curbBot, lz + dZ * 0.5 - curbT * 0.5, wX, curbTop - curbBot, curbT, curbCol, 0.30, 0.96, 0.72);
      pushParcelLocalBox(trimBatch, p, lx - wX * 0.5 + curbT * 0.5, curbBot, lz, curbT, curbTop - curbBot, dZ - curbT * 2, curbCol, 0.30, 0.96, 0.72);
      pushParcelLocalBox(trimBatch, p, lx + wX * 0.5 - curbT * 0.5, curbBot, lz, curbT, curbTop - curbBot, dZ - curbT * 2, curbCol, 0.30, 0.96, 0.72);
      pushParcelLocalBox(padGreenBatch, p, lx, turfBot, lz, Math.max(0.4, wX - curbT * 2 + 0.02), turfTop - turfBot, Math.max(0.4, dZ - curbT * 2 + 0.02), 0xffffff, 0.25);
    };

    for (let i = 0; i < plan.parcels.length; i++) {
      const p = plan.parcels[i];
      if (p.z > 210) continue; // strictly city grid only
      const elev = _sampleFootprintElevation(p.x, p.z, p.lotDepth * 0.5, p.lotFrontage * 0.5, p.ry);
      const gy = elev.center;
      const skirtY = elev.min - 0.18;
      const fSgn = p.building.frontSignX || 1;
      const c = Math.cos(p.ry), s = Math.sin(p.ry);
      // Local X offset of the building center relative to parcel center
      const bLocalX = (p.building.x - p.x) * c - (p.building.z - p.z) * s;

      // Full-lot cohesive weathered concrete apron extending 0.14m under the sidewalk edge
      const extD = p.lotDepth + 0.14;
      const extOffX = fSgn * 0.07;
      const baseLotTint = p.padKind === 'paved' ? 0xbec2c6 : (p.padKind === 'mixed' ? 0xb8bcc0 : 0xb5b9bc);
      pushParcelLocalBox(padPavedBatch, p, extOffX, skirtY, 0, extD, (gy + apronTopY) - skirtY, p.lotFrontage + 0.04, baseLotTint, 0.24, 1.0, 0.80);

      // Subtle darker service-alley concrete band across the rear setback
      if (p.setbacks.rear >= 2.0) {
        const rearD = p.setbacks.rear - 0.20;
        const rearX = -fSgn * (p.lotDepth * 0.5 - rearD * 0.5);
        pushParcelLocalBox(padPavedBatch, p, rearX, skirtY + 0.01, 0, rearD, (gy + apronTopY - 0.003) - (skirtY + 0.01), p.lotFrontage - 0.08, 0x8e9399, 0.26, 1.0, 0.82);
      }

      if (p.padKind === 'paved') {
        // Warm stone entry forecourt linking sidewalk seamlessly to storefront base
        const fcD = p.setbacks.front + 0.20;
        const fcX = fSgn * (p.lotDepth * 0.5 - p.setbacks.front * 0.5 + 0.06);
        pushParcelLocalBox(padPavedBatch, p, fcX, skirtY + 0.01, 0, fcD, (gy + apronTopY + 0.004) - (skirtY + 0.01), p.lotFrontage - 0.12, 0xd8dad6, 0.28, 1.0, 0.82);
      } else {
        // Paved entry walkway straight from sidewalk to front door
        const walkW = Math.min(4.4, Math.max(2.6, p.building.d * 0.36));
        const walkD = p.setbacks.front + 0.32;
        const walkX = fSgn * (p.lotDepth * 0.5 - p.setbacks.front * 0.5 + 0.12);
        pushParcelLocalBox(padPavedBatch, p, walkX, skirtY + 0.01, 0, walkD, (gy + apronTopY + 0.005) - (skirtY + 0.01), walkW, 0xdcddda, 0.28, 1.0, 0.82);

        // Curbed front setback planter beds flanking the entry walkway (clear of building wall & sidewalk)
        const frontAvailX = p.setbacks.front - 0.90;
        const frontBedX = fSgn * (p.lotDepth * 0.5 - 0.34 - frontAvailX * 0.5);
        const halfRemZ = (p.lotFrontage - walkW) * 0.5 - 0.62;
        if (frontAvailX >= 1.35 && halfRemZ >= 1.75) {
          for (const sideSgn of [-1, 1]) {
            const bedZ = sideSgn * (walkW * 0.5 + 0.34 + halfRemZ * 0.5);
            pushCurbedPlanter(p, frontBedX, bedZ, frontAvailX, halfRemZ, gy, skirtY);
          }
        }

        // Clean curbed side-yard courtyard strips along outer lot edges (never under buildings)
        const sideAvailZ = p.setbacks.side - 0.72;
        const sideSpanX = p.building.w - 0.8;
        if (sideAvailZ >= 1.30 && sideSpanX >= 3.2) {
          for (const sideSgn of [-1, 1]) {
            const bedZ = sideSgn * (p.lotFrontage * 0.5 - 0.18 - sideAvailZ * 0.5);
            pushCurbedPlanter(p, bLocalX, bedZ, sideSpanX, sideAvailZ, gy, skirtY);
          }
        }
      }
    }

    const mPlaza = finalizeBatch(plazaBatch, getMPMaterial('plaza'), 'EXT_MP_CIVIC_PLAZAS', false, true);
    const mPadPaved = finalizeBatch(padPavedBatch, getMPMaterial('padPaved'), 'EXT_MP_PARCEL_PADS_PAVED', false, true);
    const mPadGreen = finalizeBatch(padGreenBatch, getMPMaterial('padGreen'), 'EXT_MP_PARCEL_PADS_GREEN', false, true);
    const mTrim = finalizeBatch(trimBatch, getMPMaterial('bldgStoneTrim'), 'EXT_MP_PLAZA_TRIM', true, true);

    if (mPlaza) root.add(mPlaza);
    if (mPadPaved) root.add(mPadPaved);
    if (mPadGreen) root.add(mPadGreen);
    if (mTrim) root.add(mTrim);
  }

  // =========================================================================
  // 3. CONTINUOUS HIGH-DETAIL ARCHITECTURAL SHELL ENGINE (PROTOTYPE / INFAMOUS)
  // =========================================================================
  function assignArchitecturalStyle(b, idx) {
    const h = _hash(idx * 97 + Math.round(b.x * 3) + Math.round(b.z * 7));
    let style = 'prewar_limestone';
    if (b.zone === 'civic_core') {
      style = h < 0.54 ? 'prewar_limestone' : (h < 0.82 ? 'brutalist_tower' : 'brick_loft');
    } else if (b.zone === 'transit_corridor') {
      style = h < 0.50 ? 'brick_loft' : (h < 0.80 ? 'prewar_limestone' : 'brutalist_tower');
    } else if (b.zone === 'mixed_midrise') {
      style = h < 0.52 ? 'brick_loft' : (h < 0.85 ? 'urban_brownstone' : 'prewar_limestone');
    } else {
      style = h < 0.65 ? 'urban_brownstone' : 'brick_loft';
    }

    const palettes = {
      prewar_limestone: [
        { wall: 0xa69e90, trim: 0x8a8274, base: 0x726c63, iron: 0x30353a, roof: 0x424345 },
        { wall: 0x99958d, trim: 0x7b776f, base: 0x64625e, iron: 0x2b2f33, roof: 0x3e4042 },
        { wall: 0xb0a594, trim: 0x908574, base: 0x746c62, iron: 0x33373c, roof: 0x454443 },
      ],
      brick_loft: [
        { wall: 0x965746, trim: 0x878076, base: 0x4d4a47, iron: 0x292c2f, roof: 0x403e3d },
        { wall: 0x824c3f, trim: 0x7b756c, base: 0x454340, iron: 0x25282b, roof: 0x3a3938 },
        { wall: 0x9e7052, trim: 0x847d72, base: 0x504c48, iron: 0x2c2f33, roof: 0x42403e },
      ],
      brutalist_tower: [
        { wall: 0x8b8e90, trim: 0x64686c, base: 0x54585c, iron: 0x262b30, roof: 0x3b3e42 },
        { wall: 0x7f8386, trim: 0x5b5f64, base: 0x4b4f54, iron: 0x23272c, roof: 0x373a3e },
      ],
      urban_brownstone: [
        { wall: 0x85604f, trim: 0x6b5143, base: 0x59473d, iron: 0x272a2d, roof: 0x3d3c3b },
        { wall: 0x957058, trim: 0x786150, base: 0x615145, iron: 0x2b2e31, roof: 0x403e3c },
        { wall: 0x7a6053, trim: 0x645349, base: 0x53453d, iron: 0x24272b, roof: 0x393837 },
      ],
    };
    const palList = palettes[style];
    const pal = palList[Math.floor(_hash(idx * 43 + 11) * palList.length)];
    b.archStyle = style;
    b.baseColor = pal.wall;
    b.trimColor = pal.trim;
    b.accentColor = pal.iron;
    return { style, pal };
  }

  // Continuous perforated masonry wall with true outward-wound 3D recessed window embrasures
  // (FrontSide backface-cull safe: zero inverted jambs, zero interior emptiness!)
  function pushContinuousPerforatedWall(batches, b, wallSpec) {
    const {
      wallBatch, trimBatch, ironBatch, glazingBatch,
      face,
      halfSpan, outDist,
      yStart, floors, floorH,
      wallColor, trimColor, ironColor,
      style, seed,
      isFront,
    } = wallSpec;

    const uvSc = style === 'brick_loft' ? 0.24 : 0.18;
    const wallW = halfSpan * 2;
    const totalH = floors * floorH;
    const revealD = style === 'brutalist_tower' ? 0.44 : 0.36;

    // Local wall basis (uAxis, nAxis) satisfying uAxis x (+Y) = nAxis (outward normal)
    let uX = 0, uZ = 0, nX = 0, nZ = 0;
    if (face === 'px')      { nX =  1; nZ =  0; uX =  0; uZ = -1; }
    else if (face === 'nx') { nX = -1; nZ =  0; uX =  0; uZ =  1; }
    else if (face === 'pz') { nX =  0; nZ =  1; uX =  1; uZ =  0; }
    else                    { nX =  0; nZ = -1; uX = -1; uZ =  0; }

    const pt = (u, y, d) => [u * uX + d * nX, y, u * uZ + d * nZ];
    const nOut = [nX, 0, nZ];
    const nRight = [uX, 0, uZ];
    const nLeft = [-uX, 0, -uZ];
    const nUp = [0, 1, 0];
    const nDown = [0, -1, 0];

    const shadeAtY = (y) => {
      const hFrac = (y - yStart) / Math.max(1, totalH);
      const lowGrime = y < 4.5 ? (0.82 + 0.18 * (y / 4.5)) : 1.0;
      const topShadow = hFrac > 0.88 ? (1.0 - (hFrac - 0.88) * 1.45) : 1.0;
      return Math.max(0.68, Math.min(1.04, lowGrime * topShadow));
    };

    const bayPitch = style === 'brutalist_tower' ? 3.2 : (style === 'brick_loft' ? 2.85 : 2.7);
    const margin = Math.max(0.75, Math.min(1.35, wallW * 0.085));
    const usableW = Math.max(1.8, wallW - margin * 2);
    const nCols = Math.max(1, Math.min(9, Math.round(usableW / bayPitch)));
    const colW = usableW / nCols;
    const winRatio = style === 'brutalist_tower' ? 0.68 : (style === 'brick_loft' ? 0.56 : 0.50);
    const winW = Math.min(colW - 0.56, Math.max(0.95, colW * winRatio));
    const sillOff = style === 'brutalist_tower' ? 0.92 : 0.78;
    const headOff = style === 'brutalist_tower' ? 0.58 : 0.62;
    const winH = Math.max(1.2, floorH - sillOff - headOff);

    const addWallRect = (u0, u1, y0, y1) => {
      if (u1 - u0 < 0.01 || y1 - y0 < 0.01) return;
      const shBot = shadeAtY(y0);
      const shTop = shadeAtY(y1);
      pushBldgQuad(
        wallBatch, b,
        pt(u0, y0, outDist), pt(u1, y0, outDist), pt(u1, y1, outDist), pt(u0, y1, outDist),
        nOut,
        [(u0 + halfSpan) * uvSc, y0 * uvSc],
        [(u1 + halfSpan) * uvSc, y0 * uvSc],
        [(u1 + halfSpan) * uvSc, y1 * uvSc],
        [(u0 + halfSpan) * uvSc, y1 * uvSc],
        wallColor, shBot, shBot, shTop, shTop
      );
    };

    for (let fl = 0; fl < floors; fl++) {
      const fy0 = yStart + fl * floorH;
      const fy1 = fy0 + floorH;
      const wy0 = fy0 + sillOff;
      const wy1 = wy0 + winH;

      // Subdivide lower & upper floor spandrels per window bay so Voronoi facade
      // carving hugs the fracture perimeter tightly without leaving wide intact strips
      let spU = -halfSpan;
      for (let col = 0; col < nCols; col++) {
        const nextU = (col === nCols - 1)
          ? halfSpan
          : (-usableW * 0.5 + (col + 1) * colW);
        addWallRect(spU, nextU, fy0, wy0);
        addWallRect(spU, nextU, wy1, fy1);
        spU = nextU;
      }

      let curU = -halfSpan;
      for (let col = 0; col < nCols; col++) {
        const cx = -usableW * 0.5 + (col + 0.5) * colW;
        const wu0 = cx - winW * 0.5;
        const wu1 = cx + winW * 0.5;

        addWallRect(curU, wu0, wy0, wy1);
        curU = wu1;

        const dIn = outDist - revealD;
        // 3a. Deep 3D Window Embrasure Reveals — ALL strictly FrontSide outward-wound into the recess!
        // Top soffit (normal = -Y: e1 = +u, e2 = +n -> u x n = -Y)
        pushBldgQuad(
          wallBatch, b,
          pt(wu0, wy1, dIn), pt(wu1, wy1, dIn), pt(wu1, wy1, outDist), pt(wu0, wy1, outDist),
          nDown,
          [0, 0], [winW * uvSc, 0], [winW * uvSc, revealD * uvSc], [0, revealD * uvSc],
          wallColor, 0.54, 0.54, 0.68, 0.68
        );
        // Bottom sill reveal (normal = +Y: e1 = +u, e2 = -n -> u x (-n) = +Y)
        pushBldgQuad(
          trimBatch, b,
          pt(wu0, wy0, outDist), pt(wu1, wy0, outDist), pt(wu1, wy0, dIn), pt(wu0, wy0, dIn),
          nUp,
          [0, 0], [winW * uvSc, 0], [winW * uvSc, revealD * uvSc], [0, revealD * uvSc],
          trimColor, 0.96, 0.96, 0.72, 0.72
        );
        // Left jamb reveal (at wu0, normal = +U into recess: e1 = -n, e2 = +Y -> (-n) x (+Y) = +U!)
        pushBldgQuad(
          wallBatch, b,
          pt(wu0, wy0, outDist), pt(wu0, wy0, dIn), pt(wu0, wy1, dIn), pt(wu0, wy1, outDist),
          nRight,
          [0, 0], [revealD * uvSc, 0], [revealD * uvSc, winH * uvSc], [0, winH * uvSc],
          wallColor, 0.84, 0.68, 0.64, 0.78
        );
        // Right jamb reveal (at wu1, normal = -U into recess: e1 = +n, e2 = +Y -> (+n) x (+Y) = -U!)
        pushBldgQuad(
          wallBatch, b,
          pt(wu1, wy0, dIn), pt(wu1, wy0, outDist), pt(wu1, wy1, outDist), pt(wu1, wy1, dIn),
          nLeft,
          [0, 0], [revealD * uvSc, 0], [revealD * uvSc, winH * uvSc], [0, winH * uvSc],
          wallColor, 0.68, 0.84, 0.78, 0.64
        );

        // 3b. Opaque FrontSide recessed glazing sealed tight (+0.015m overlap into reveal) so zero interior void ever shows
        const tileIdx = Math.floor(_hash(seed + fl * 37 + col * 19) * 16);
        const tu0 = (tileIdx % 4) * 0.25;
        const tv0 = Math.floor(tileIdx / 4) * 0.25;
        const gPad = 0.015;
        pushBldgQuad(
          glazingBatch, b,
          pt(wu0 - gPad, wy0 - gPad, dIn + 0.012),
          pt(wu1 + gPad, wy0 - gPad, dIn + 0.012),
          pt(wu1 + gPad, wy1 + gPad, dIn + 0.012),
          pt(wu0 - gPad, wy1 + gPad, dIn + 0.012),
          nOut,
          [tu0, tv0], [tu0 + 0.25, tv0], [tu0 + 0.25, tv0 + 0.25], [tu0, tv0 + 0.25],
          0xffffff, 1, 1, 1, 1
        );

        // 3c. Crisp 3D recessed oxidized-steel window mullions
        const mD = dIn + 0.05;
        const mW = 0.055;
        const mMidY = wy0 + winH * 0.56;
        pushBldgQuad(
          ironBatch, b,
          pt(cx - mW * 0.5, wy0, mD), pt(cx + mW * 0.5, wy0, mD), pt(cx + mW * 0.5, wy1, mD), pt(cx - mW * 0.5, wy1, mD),
          nOut, [0, 0], [0.1, 0], [0.1, 1], [0, 1], ironColor, 1, 1, 1, 1
        );
        pushBldgQuad(
          ironBatch, b,
          pt(wu0, mMidY - mW * 0.5, mD), pt(wu1, mMidY - mW * 0.5, mD), pt(wu1, mMidY + mW * 0.5, mD), pt(wu0, mMidY + mW * 0.5, mD),
          nOut, [0, 0], [1, 0], [1, 0.1], [0, 0.1], ironColor, 1, 1, 1, 1
        );

        // 3d. Projecting weathered stone sill & molded lintel
        const sillProj = style === 'brutalist_tower' ? 0.16 : 0.13;
        const sillH = 0.11;
        const sillPad = 0.08;
        const sillCX = cx * uX + (outDist + sillProj * 0.5) * nX;
        const sillCZ = cx * uZ + (outDist + sillProj * 0.5) * nZ;
        const isXFace = (face === 'px' || face === 'nx');
        pushBuildingLocalBox(
          trimBatch, b, sillCX, wy0 - sillH, sillCZ,
          isXFace ? sillProj : (winW + sillPad * 2), sillH, isXFace ? (winW + sillPad * 2) : sillProj,
          trimColor, 0.35, 1.04, 0.78
        );

        if (style !== 'brutalist_tower') {
          const lintH = style === 'urban_brownstone' ? 0.18 : 0.14;
          const lintProj = style === 'urban_brownstone' ? 0.15 : 0.11;
          const lintCX = cx * uX + (outDist + lintProj * 0.5) * nX;
          const lintCZ = cx * uZ + (outDist + lintProj * 0.5) * nZ;
          pushBuildingLocalBox(
            trimBatch, b, lintCX, wy1, lintCZ,
            isXFace ? lintProj : (winW + sillPad * 2.2), lintH, isXFace ? (winW + sillPad * 2.2) : lintProj,
            trimColor, 0.35, 1.02, 0.72
          );
        }
      }
      addWallRect(curU, halfSpan, wy0, wy1);

      if (style === 'brutalist_tower' && fl === 0) {
        const finProj = 0.30;
        for (let col = 0; col <= nCols; col++) {
          const fu = -usableW * 0.5 + col * colW;
          const fcx = fu * uX + (outDist + finProj * 0.5) * nX;
          const fcz = fu * uZ + (outDist + finProj * 0.5) * nZ;
          const isXFace = (face === 'px' || face === 'nx');
          pushBuildingLocalBox(
            wallBatch, b, fcx, yStart, fcz,
            isXFace ? finProj : 0.28, totalH, isXFace ? 0.28 : finProj,
            wallColor, 0.18, 0.96, 0.80
          );
        }
      }
    }

    // 5. Exterior Iron Fire Escape
    if (style === 'brick_loft' && isFront && floors >= 2 && wallW >= 7.5) {
      const feU = (wallW > 11 ? wallW * 0.24 : 0);
      const feW = Math.min(3.4, wallW * 0.36);
      const feDepth = 0.92;
      const isXFace = (face === 'px' || face === 'nx');
      for (let fl = 0; fl < floors; fl++) {
        const balY = yStart + fl * floorH + 0.12;
        const bcx = feU * uX + (outDist + feDepth * 0.5) * nX;
        const bcz = feU * uZ + (outDist + feDepth * 0.5) * nZ;
        pushBuildingLocalBox(
          ironBatch, b, bcx, balY, bcz,
          isXFace ? feDepth : feW, 0.08, isXFace ? feW : feDepth,
          ironColor, 0.4, 0.9, 0.7
        );
        const rcx = feU * uX + (outDist + feDepth - 0.04) * nX;
        const rcz = feU * uZ + (outDist + feDepth - 0.04) * nZ;
        pushBuildingLocalBox(
          ironBatch, b, rcx, balY + 0.92, rcz,
          isXFace ? 0.06 : feW, 0.06, isXFace ? feW : 0.06,
          ironColor, 0.4, 1, 0.85
        );
        pushBuildingLocalBox(
          ironBatch, b, rcx, balY + 0.48, rcz,
          isXFace ? 0.04 : feW, 0.04, isXFace ? feW : 0.04,
          ironColor, 0.4, 1, 0.85
        );
        for (const su of [-0.48, 0, 0.48]) {
          const pcx = (feU + su * feW) * uX + (outDist + feDepth - 0.04) * nX;
          const pcz = (feU + su * feW) * uZ + (outDist + feDepth - 0.04) * nZ;
          pushBuildingLocalBox(ironBatch, b, pcx, balY + 0.08, pcz, 0.055, 0.88, 0.055, ironColor, 0.4, 1, 0.8);
        }
        if (fl < floors - 1) {
          const dir = (fl & 1) ? 1 : -1;
          const steps = 4;
          for (let st = 0; st < steps; st++) {
            const frac = (st + 0.5) / steps;
            const lu = feU + dir * (-0.32 + frac * 0.64) * feW;
            const ly = balY + 0.1 + frac * floorH;
            const lcx = lu * uX + (outDist + feDepth * 0.55) * nX;
            const lcz = lu * uZ + (outDist + feDepth * 0.55) * nZ;
            pushBuildingLocalBox(
              ironBatch, b, lcx, ly, lcz,
              isXFace ? 0.45 : 0.24, 0.06, isXFace ? 0.24 : 0.45,
              ironColor, 0.4, 0.95, 0.75
            );
          }
        }
      }
    }
  }

  // Grounded street-level base anchored via multi-corner terrain skirt (zero floating foundations!)
  function buildGroundFloorBase(batches, b, style, pal, bw, bd, gh, skirtOffset) {
    const { trimBatch, ironBatch, glazingBatch } = batches;
    const baseCol = pal.base;
    const trimCol = pal.trim;
    const ironCol = pal.iron;

    // 1. Deep anchored foundation plinth extending below the lowest footprint corner
    const plinthBot = Math.min(-0.45, skirtOffset - 0.35);
    const plinthTop = 0.58;
    pushBuildingLocalBox(trimBatch, b, 0, plinthBot, 0, bw + 0.20, plinthTop - plinthBot, bd + 0.20, baseCol, 0.22, 0.92, 0.72);

    // 1b. Tight darker concrete baseboard collar & flush ground-contact curb skirt
    // so facades feel firmly seated into block paving instead of dropped on top
    const collarBot = Math.min(-0.40, skirtOffset - 0.30);
    pushBuildingLocalBox(trimBatch, b, 0, collarBot, 0, bw + 0.44, 0.28 - collarBot, bd + 0.44, 0x34373b, 0.28, 0.90, 0.62);
    const apronBot = Math.min(-0.32, skirtOffset - 0.22);
    pushBuildingLocalBox(trimBatch, b, 0, apronBot, 0, bw + 0.88, 0.21 - apronBot, bd + 0.88, 0x4b4e52, 0.30, 0.88, 0.66);

    // 2. Opaque recessed ground-floor storefront glazing core (FrontSide outward-facing closed box)
    const inset = 0.56;
    pushBuildingLocalBox(glazingBatch, b, 0, plinthTop - 0.03, 0, Math.max(2.0, bw - inset * 2), gh - plinthTop + 0.03, Math.max(2.0, bd - inset * 2), 0xffffff, 0.24);

    // 3. Rusticated stone / cast-iron storefront piers anchored cleanly onto plinth
    const pierW = style === 'brick_loft' ? 0.44 : 0.72;
    const pierD = 0.66;
    const pierBatch = style === 'brick_loft' ? ironBatch : trimBatch;
    const pierCol = style === 'brick_loft' ? ironCol : baseCol;
    const nZ = Math.max(2, Math.round(bd / 3.4));
    const nX = Math.max(2, Math.round(bw / 3.4));

    for (let kz = 0; kz <= nZ; kz++) {
      const lz = -bd * 0.5 + pierW * 0.5 + (kz / nZ) * (bd - pierW);
      for (const sx of [-1, 1]) {
        pushBuildingLocalBox(pierBatch, b, sx * (bw * 0.5 - pierD * 0.44), plinthTop - 0.02, lz, pierD, gh - plinthTop + 0.02, pierW, pierCol, 0.22, 0.96, 0.76);
      }
    }
    for (let kx = 1; kx < nX; kx++) {
      const lx = -bw * 0.5 + (kx / nX) * bw;
      for (const sz of [-1, 1]) {
        pushBuildingLocalBox(pierBatch, b, lx, plinthTop - 0.02, sz * (bd * 0.5 - pierD * 0.44), pierW, gh - plinthTop + 0.02, pierD, pierCol, 0.22, 0.96, 0.76);
      }
    }

    // 4. Heavy ground-floor frieze / transfer cornice
    pushBuildingLocalBox(trimBatch, b, 0, gh - 0.36, 0, bw + 0.34, 0.46, bd + 0.34, trimCol, 0.24, 1.04, 0.74);

    // 5. Frontage entrance portal: closed sloped steel awning (top + underside + fascia lip so backface culling never reveals holes!)
    const fSgn = b.frontSignX || 1;
    const awningW = Math.min(bd * 0.54, 6.2);
    const awningProj = 1.25;
    const fx0 = fSgn * (bw * 0.5);
    const fx1 = fSgn * (bw * 0.5 + awningProj);
    const yTop = gh - 0.42;
    const yLip = gh - 0.78;
    const thick = 0.07;
    const hz = awningW * 0.5;

    const nOut = fSgn > 0 ? [0.28, 0.96, 0] : [-0.28, 0.96, 0];
    const nUnder = [-nOut[0], -nOut[1], 0];
    if (fSgn > 0) {
      pushBldgQuad(
        ironBatch, b,
        [fx0, yTop, hz], [fx1, yLip, hz], [fx1, yLip, -hz], [fx0, yTop, -hz],
        nOut, [0, 0], [1, 0], [1, 2], [0, 2], ironCol, 0.95, 0.75, 0.75, 0.95
      );
      // Solid FrontSide underside soffit so looking up under the awning shows solid steel, never empty air
      pushBldgQuad(
        ironBatch, b,
        [fx0, yTop - thick, -hz], [fx1, yLip - thick, -hz], [fx1, yLip - thick, hz], [fx0, yTop - thick, hz],
        nUnder, [0, 0], [1, 0], [1, 2], [0, 2], ironCol, 0.65, 0.58, 0.58, 0.65
      );
    } else {
      pushBldgQuad(
        ironBatch, b,
        [fx0, yTop, -hz], [fx1, yLip, -hz], [fx1, yLip, hz], [fx0, yTop, hz],
        nOut, [0, 0], [1, 0], [1, 2], [0, 2], ironCol, 0.95, 0.75, 0.75, 0.95
      );
      pushBldgQuad(
        ironBatch, b,
        [fx0, yTop - thick, hz], [fx1, yLip - thick, hz], [fx1, yLip - thick, -hz], [fx0, yTop - thick, -hz],
        nUnder, [0, 0], [1, 0], [1, 2], [0, 2], ironCol, 0.65, 0.58, 0.58, 0.65
      );
    }
    pushBuildingLocalBox(ironBatch, b, fx1 - fSgn * 0.05, yLip - 0.16, 0, 0.10, 0.22, awningW, ironCol, 0.35, 0.9, 0.7);

    // Raised stone entry steps for urban brownstones anchored into foundation skirt
    if (style === 'urban_brownstone') {
      const stoopW = Math.min(3.6, bd * 0.36);
      const stepBot = Math.min(-0.20, skirtOffset - 0.15);
      pushBuildingLocalBox(trimBatch, b, fSgn * (bw * 0.5 + 0.55), stepBot, 0, 1.1, 0.54 - stepBot, stoopW, trimCol, 0.28, 0.95, 0.78);
      pushBuildingLocalBox(trimBatch, b, fSgn * (bw * 0.5 + 1.05), stepBot, 0, 0.55, 0.28 - stepBot, stoopW, trimCol, 0.28, 0.95, 0.78);
    }
  }

  function buildRoofAndCrownSilhouette(batches, b, style, pal, parW, parD, roofY, idx) {
    const { trimBatch, ironBatch, roofCedarBatch } = batches;
    const h = _hash(idx * 131 + 23);

    const corProj = style === 'brutalist_tower' ? 0.24 : 0.48;
    const corBatch = style === 'brick_loft' ? ironBatch : trimBatch;
    const corCol = style === 'brick_loft' ? pal.iron : pal.trim;
    pushBuildingLocalBox(corBatch, b, 0, roofY - 0.24, 0, parW + corProj * 0.9, 0.22, parD + corProj * 0.9, corCol, 0.26, 0.92, 0.68);
    pushBuildingLocalBox(corBatch, b, 0, roofY - 0.02, 0, parW + corProj * 2.0, 0.28, parD + corProj * 2.0, corCol, 0.26, 1.06, 0.72);

    pushBuildingLocalBox(roofCedarBatch, b, 0, roofY + 0.14, 0, parW - 0.18, 0.14, parD - 0.18, pal.roof, 0.22, 0.9, 0.8);
    const parT = 0.38, parH = 0.86;
    pushBuildingLocalBox(trimBatch, b, 0, roofY + 0.26, -parD * 0.5 + parT * 0.5, parW, parH, parT, pal.trim, 0.24, 1.02, 0.82);
    pushBuildingLocalBox(trimBatch, b, 0, roofY + 0.26,  parD * 0.5 - parT * 0.5, parW, parH, parT, pal.trim, 0.24, 1.02, 0.82);
    pushBuildingLocalBox(trimBatch, b, -parW * 0.5 + parT * 0.5, roofY + 0.26, 0, parT, parH, parD - parT * 2, pal.trim, 0.24, 1.02, 0.82);
    pushBuildingLocalBox(trimBatch, b,  parW * 0.5 - parT * 0.5, roofY + 0.26, 0, parT, parH, parD - parT * 2, pal.trim, 0.24, 1.02, 0.82);

    const mechW = Math.min(parW * 0.38, 4.8);
    const mechD = Math.min(parD * 0.36, 4.4);
    const mechH = style === 'prewar_limestone' ? 2.8 : (style === 'brutalist_tower' ? 2.5 : 2.0);
    const mx = -(b.frontSignX || 1) * parW * 0.16;
    const mz = parD * 0.14;
    pushBuildingLocalBox(trimBatch, b, mx, roofY + 0.26, mz, mechW, mechH, mechD, pal.trim, 0.22, 0.96, 0.78);
    pushBuildingLocalBox(ironBatch, b, mx, roofY + 0.26 + mechH, mz, mechW + 0.22, 0.18, mechD + 0.22, pal.iron, 0.3, 1, 0.8);

    if ((style === 'brick_loft' || (style === 'prewar_limestone' && h > 0.45)) && parW >= 7 && parD >= 7) {
      const wx = (b.frontSignX || 1) * parW * 0.22;
      const wz = -parD * 0.22;
      const legH = 2.1;
      const legOff = 0.85;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          pushBuildingLocalBox(ironBatch, b, wx + sx * legOff, roofY + 0.26, wz + sz * legOff, 0.14, legH, 0.14, pal.iron, 0.4, 0.95, 0.75);
        }
      }
      pushBuildingLocalBox(ironBatch, b, wx, roofY + 0.26 + legH * 0.55, wz, legOff * 2.1, 0.12, legOff * 2.1, pal.iron, 0.4, 0.9, 0.7);
      pushBldgCylinder(roofCedarBatch, b, wx, roofY + 0.26 + legH, wz, 1.32, 1.38, 2.75, 10, 0x8a6d54, 0.36);
      pushBldgCylinder(ironBatch, b, wx, roofY + 0.26 + legH + 2.75, wz, 0.06, 1.48, 1.05, 10, pal.iron, 0.35);
    }

    if (style === 'prewar_limestone' || style === 'brutalist_tower') {
      const ax = mx + mechW * 0.22;
      const az = mz - mechD * 0.18;
      const mastH = b.zone === 'civic_core' ? 6.8 : 4.4;
      pushBldgCylinder(ironBatch, b, ax, roofY + 0.26 + mechH + 0.16, az, 0.04, 0.11, mastH, 6, pal.iron, 0.4);
      pushBuildingLocalBox(ironBatch, b, ax, roofY + 0.26 + mechH + mastH * 0.65, az, 1.6, 0.07, 0.07, pal.iron, 0.4, 1, 0.8);
      pushBuildingLocalBox(ironBatch, b, ax, roofY + 0.26 + mechH + mastH * 0.82, az, 0.07, 0.07, 1.2, pal.iron, 0.4, 1, 0.8);
    }

    const hx = (b.frontSignX || 1) * parW * 0.18;
    const hz = parD * 0.18;
    pushBuildingLocalBox(ironBatch, b, hx, roofY + 0.26, hz, Math.min(2.4, parW * 0.24), 1.15, Math.min(2.0, parD * 0.22), 0x4a5055, 0.32, 1.0, 0.78);

    if (style === 'urban_brownstone') {
      pushBuildingLocalBox(trimBatch, b, -parW * 0.32, roofY + 0.26, -parD * 0.30, 0.85, 1.85, 0.85, pal.wall, 0.3, 0.96, 0.78);
      pushBuildingLocalBox(trimBatch, b,  parW * 0.30, roofY + 0.26, -parD * 0.28, 0.75, 1.55, 0.75, pal.wall, 0.3, 0.96, 0.78);
    }
  }

  function buildMasterPlanBuildings(plan, root) {
    // Modular physics-driven structural assemblies (perimeter & interior concrete columns,
    // subdivided floor slabs, sculpted 3D exterior wall panels, internal rusted steel rebar
    // skeletons, and explicit load-bearing support joints for physical block-tower collapse)
    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES && STRUCTURAL_ASSEMBLIES.buildCityAssemblies) {
      return STRUCTURAL_ASSEMBLIES.buildCityAssemblies(plan, root, {
        sampleFootprintElevation: _sampleFootprintElevation,
        getMaterial: getMPMaterial,
        bodiesOut: _mpBodies,
      });
    }

    const limestoneBatch = createBatch(true);
    const brickBatch = createBatch(true);
    const concreteBatch = createBatch(true);
    const trimBatch = createBatch(true);
    const ironBatch = createBatch(true);
    const glazingBatch = createBatch(false);
    const roofCedarBatch = createBatch(true);

    const allBatches = [
      limestoneBatch, brickBatch, concreteBatch, trimBatch, ironBatch, glazingBatch, roofCedarBatch,
    ];
    const pendingSlices = []; // fallback static batch slices if structural assemblies not loaded

    const styleCounts = { prewar_limestone: 0, brick_loft: 0, brutalist_tower: 0, urban_brownstone: 0 };

    for (let i = 0; i < plan.parcels.length; i++) {
      const p = plan.parcels[i];
      const b = p.building;
      const elev = _sampleFootprintElevation(b.x, b.z, b.w * 0.5, b.d * 0.5, b.ry);
      b._gy = elev.center;
      const skirtOffset = elev.min - elev.center;

      // Record start vertex and triangle index offsets in every batch for this building
      const starts = allBatches.map(bt => bt.vCount);
      const idxStarts = allBatches.map(bt => bt.idx.length);

      const bw = b.w;
      const bd = b.d;
      const gh = b.groundHeight || 4.0;
      const fh = b.floorHeight || 3.3;
      const floors = b.floors || 4;
      const { style, pal } = assignArchitecturalStyle(b, i);
      styleCounts[style] = (styleCounts[style] || 0) + 1;

      const wallBatch = style === 'brick_loft' || style === 'urban_brownstone'
        ? brickBatch
        : (style === 'brutalist_tower' ? concreteBatch : limestoneBatch);

      const batches = { wallBatch, trimBatch, ironBatch, glazingBatch, roofCedarBatch };

      buildGroundFloorBase(batches, b, style, pal, bw, bd, gh, skirtOffset);

      const hasCrownSetback = (style === 'prewar_limestone' || style === 'brutalist_tower') && floors >= 5;
      const mainUpperFloors = Math.max(1, (hasCrownSetback ? floors - 2 : floors - 1));
      const mainTopY = gh + mainUpperFloors * fh;

      const fSign = b.frontSignX || 1;
      const wallFaces = [
        { face: 'px', halfSpan: bd * 0.5, outDist: bw * 0.5, isFront: fSign > 0 },
        { face: 'nx', halfSpan: bd * 0.5, outDist: bw * 0.5, isFront: fSign < 0 },
        { face: 'pz', halfSpan: bw * 0.5, outDist: bd * 0.5, isFront: false },
        { face: 'nz', halfSpan: bw * 0.5, outDist: bd * 0.5, isFront: false },
      ];
      for (let wi = 0; wi < wallFaces.length; wi++) {
        const wf = wallFaces[wi];
        pushContinuousPerforatedWall(batches, b, {
          wallBatch, trimBatch, ironBatch, glazingBatch,
          face: wf.face,
          halfSpan: wf.halfSpan,
          outDist: wf.outDist,
          yStart: gh,
          floors: mainUpperFloors,
          floorH: fh,
          wallColor: pal.wall,
          trimColor: pal.trim,
          ironColor: pal.iron,
          style,
          seed: i * 197 + wi * 41,
          isFront: wf.isFront,
        });
      }

      if ((style === 'prewar_limestone' || style === 'brick_loft') && mainUpperFloors >= 3) {
        const beltY = gh + Math.floor(mainUpperFloors * 0.55) * fh - 0.14;
        pushBuildingLocalBox(trimBatch, b, 0, beltY, 0, bw + 0.28, 0.26, bd + 0.28, pal.trim, 0.26, 1.05, 0.72);
      }

      let roofY = mainTopY;
      let parW = bw;
      let parD = bd;
      if (hasCrownSetback) {
        const crownW = bw * 0.76;
        const crownD = bd * 0.78;
        const crownFloors = Math.max(1, floors - 1 - mainUpperFloors);
        pushBuildingLocalBox(trimBatch, b, 0, mainTopY - 0.16, 0, bw + 0.36, 0.34, bd + 0.36, pal.trim, 0.24, 1.04, 0.72);
        pushBuildingLocalBox(roofCedarBatch, b, 0, mainTopY + 0.16, 0, bw - 0.2, 0.12, bd - 0.2, pal.roof, 0.22, 0.9, 0.8);

        const crownFaces = [
          { face: 'px', halfSpan: crownD * 0.5, outDist: crownW * 0.5 },
          { face: 'nx', halfSpan: crownD * 0.5, outDist: crownW * 0.5 },
          { face: 'pz', halfSpan: crownW * 0.5, outDist: crownD * 0.5 },
          { face: 'nz', halfSpan: crownW * 0.5, outDist: crownD * 0.5 },
        ];
        for (let ci = 0; ci < crownFaces.length; ci++) {
          const cf = crownFaces[ci];
          pushContinuousPerforatedWall(batches, b, {
            wallBatch, trimBatch, ironBatch, glazingBatch,
            face: cf.face,
            halfSpan: cf.halfSpan,
            outDist: cf.outDist,
            yStart: mainTopY + 0.18,
            floors: crownFloors,
            floorH: fh,
            wallColor: pal.wall,
            trimColor: pal.trim,
            ironColor: pal.iron,
            style,
            seed: i * 313 + ci * 73 + 9,
            isFront: false,
          });
        }
        roofY = mainTopY + 0.18 + crownFloors * fh;
        parW = crownW;
        parD = crownD;
      }

      buildRoofAndCrownSilhouette(batches, b, style, pal, parW, parD, roofY, i);

      b.builtRoofY = roofY;

      // Capture vertex and triangle-index ranges contributed by this building across the 7 batches
      const ends = allBatches.map(bt => bt.vCount);
      const idxEnds = allBatches.map(bt => bt.idx.length);
      pendingSlices.push({ b, starts, ends, idxStarts, idxEnds });

      // Static Cannon.js rotated box collider
      b._colliderBody = null;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        const gy = b._gy || 0;
        const body = new CANNON.Body({ mass: 0 });
        body.collisionFilterGroup = CANNON_GROUP_BUILDING;
        body.addShape(new CANNON.Box(new CANNON.Vec3(bw * 0.5, (roofY + 0.8) * 0.5, bd * 0.5)));
        body.position.set(b.x, gy + (roofY + 0.8) * 0.5, b.z);
        if (Math.abs(b.ry) > 1e-4) {
          body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), b.ry);
        }
        PHYS_WORLD.addBody(body);
        _mpBodies.push(body);
        b._colliderBody = body;
        b._colliderBaseY = body.position.y;
      }
    }

    const mLime = finalizeBatch(limestoneBatch, getMPMaterial('bldgLimestone'), 'EXT_MP_BUILDINGS_LIMESTONE', true, true);
    const mBrick = finalizeBatch(brickBatch, getMPMaterial('bldgBrick'), 'EXT_MP_BUILDINGS_BRICK', true, true);
    const mConc = finalizeBatch(concreteBatch, getMPMaterial('bldgConcrete'), 'EXT_MP_BUILDINGS_CONCRETE', true, true);
    const mTrim = finalizeBatch(trimBatch, getMPMaterial('bldgStoneTrim'), 'EXT_MP_BUILDINGS_TRIM', true, true);
    const mIron = finalizeBatch(ironBatch, getMPMaterial('bldgIron'), 'EXT_MP_BUILDINGS_IRON', true, true);
    const mGlaze = finalizeBatch(glazingBatch, getMPMaterial('bldgGlazing'), 'EXT_MP_BUILDINGS_GLAZING', false, true);
    const mRoof = finalizeBatch(roofCedarBatch, getMPMaterial('bldgRoofCedar'), 'EXT_MP_BUILDINGS_ROOF_WATERTOWERS', true, true);

    const finalizedMeshes = [mLime, mBrick, mConc, mTrim, mIron, mGlaze, mRoof];
    for (let mi = 0; mi < finalizedMeshes.length; mi++) {
      if (finalizedMeshes[mi]) root.add(finalizedMeshes[mi]);
    }

    // Bind per-building vertex & triangle-index slices to their finalized meshes so
    // Voronoi breaches carve real deep structural openings and remaining upper masonry
    // settles and leans logically under gravity
    for (let i = 0; i < pendingSlices.length; i++) {
      const entry = pendingSlices[i];
      const slices = [];
      const triSlices = [];
      for (let bi = 0; bi < finalizedMeshes.length; bi++) {
        const mesh = finalizedMeshes[bi];
        if (mesh && entry.ends[bi] > entry.starts[bi]) {
          slices.push({ mesh, startV: entry.starts[bi], endV: entry.ends[bi] });
        }
        if (mesh && entry.idxEnds[bi] > entry.idxStarts[bi]) {
          triSlices.push({ mesh, startIdx: entry.idxStarts[bi], endIdx: entry.idxEnds[bi] });
        }
      }
      entry.b._meshSlices = slices;
      entry.b._triSlices = triSlices;
    }

    return {
      styleCounts,
      totalVertices:
        limestoneBatch.vCount + brickBatch.vCount + concreteBatch.vCount +
        trimBatch.vCount + ironBatch.vCount + glazingBatch.vCount + roofCedarBatch.vCount,
    };
  }

  // =========================================================================
  // 4. SEMANTICALLY ANCHORED STREETLIGHTS (INSTANCED COMPOSITE MASTS)
  // =========================================================================
  function buildMasterPlanStreetFixtures(plan, root) {
    const lamps = [];

    for (let i = 0; i < plan.sidewalkSpans.length; i++) {
      const sw = plan.sidewalkSpans[i];
      if (sw.len < 14) continue;
      const step = sw.roadClass === 'arterial' ? 24 : 30;
      const count = Math.floor((sw.len - 8) / step);
      if (count < 1) continue;
      const startT = (sw.len - (count - 1) * step) * 0.5;
      for (let k = 0; k < count; k++) {
        const t = startT + k * step;
        const curbOff = sw.hw + MASTER_PLANNER.MP_CURB_W + 0.55;
        const lx = sw.x0 + sw.ux * t + sw.sideSign * curbOff * sw.nx;
        const lz = sw.z0 + sw.uz * t + sw.sideSign * curbOff * sw.nz;
        const armYaw = Math.atan2(-sw.sideSign * sw.nx, -sw.sideSign * sw.nz);

        const anchor = MASTER_PLANNER.anchorProp({
          kind: 'streetlight',
          surface: 'sidewalk',
          x: lx,
          z: lz,
          ry: armYaw,
          hx: 0.24,
          hz: 0.24,
          hy: 3.1,
          pad: 0.15,
          allowSnap: false,
          allowNudge: true,
        });
        if (anchor.ok) {
          lamps.push({ x: anchor.x, y: anchor.y, z: anchor.z, ry: armYaw });
        }
      }
    }

    if (!lamps.length) return;

    const n = lamps.length;
    const baseGeo = new THREE.CylinderGeometry(0.18, 0.23, 0.62, 8);
    const poleGeo = new THREE.CylinderGeometry(0.065, 0.105, 5.8, 8);
    const armGeo = new THREE.BoxGeometry(0.09, 0.09, 1.55);
    const headGeo = new THREE.BoxGeometry(0.26, 0.08, 0.52);

    const metalMat = getMPMaterial('lampMetal');
    const glowMat = getMPMaterial('lampGlow');

    const baseIM = new THREE.InstancedMesh(baseGeo, metalMat, n);
    const poleIM = new THREE.InstancedMesh(poleGeo, metalMat, n);
    const armIM = new THREE.InstancedMesh(armGeo, metalMat, n);
    const headIM = new THREE.InstancedMesh(headGeo, glowMat, n);

    baseIM.name = 'EXT_MP_LAMP_BASES';
    poleIM.name = 'EXT_MP_LAMP_POLES';
    armIM.name = 'EXT_MP_LAMP_ARMS';
    headIM.name = 'EXT_MP_LAMP_LUMINAIRES';

    baseIM.castShadow = false; baseIM.receiveShadow = true;
    poleIM.castShadow = true;  poleIM.receiveShadow = true;
    armIM.castShadow = false;  armIM.receiveShadow = false;
    headIM.castShadow = false; headIM.receiveShadow = false;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < n; i++) {
      const l = lamps[i];
      const sinY = Math.sin(l.ry), cosY = Math.cos(l.ry);

      // Anchor plinth 0.06m into sidewalk deck so poles never float at seam edges
      dummy.position.set(l.x, l.y + 0.25, l.z);
      dummy.rotation.set(0, l.ry, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      baseIM.setMatrixAt(i, dummy.matrix);

      dummy.position.set(l.x, l.y + 0.55 + 2.9, l.z);
      dummy.updateMatrix();
      poleIM.setMatrixAt(i, dummy.matrix);

      dummy.position.set(l.x + sinY * 0.72, l.y + 6.32, l.z + cosY * 0.72);
      dummy.updateMatrix();
      armIM.setMatrixAt(i, dummy.matrix);

      dummy.position.set(l.x + sinY * 1.42, l.y + 6.26, l.z + cosY * 1.42);
      dummy.updateMatrix();
      headIM.setMatrixAt(i, dummy.matrix);
    }

    for (const im of [baseIM, poleIM, armIM, headIM]) {
      im.instanceMatrix.needsUpdate = true;
      im.frustumCulled = false;
      im.userData.isMasterPlan = true;
      root.add(im);
    }
  }

  // =========================================================================
  // PUBLIC LIFECYCLE API
  // =========================================================================
  function disposeMasterPlanScene() {
    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES && STRUCTURAL_ASSEMBLIES.dispose) {
      STRUCTURAL_ASSEMBLIES.dispose();
    }
    if (_mpRoot && typeof scene !== 'undefined' && scene) {
      scene.remove(_mpRoot);
      _mpRoot.traverse((o) => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
    }
    _mpRoot = null;

    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && _mpBodies.length) {
      for (const b of _mpBodies) {
        try { PHYS_WORLD.removeBody(b); } catch (_) {}
      }
    }
    _mpBodies.length = 0;
  }

  function buildMasterPlanCity() {
    if (typeof WORLD_MASTER_PLAN === 'undefined' || !WORLD_MASTER_PLAN) return null;
    if (typeof MASTER_PLANNER === 'undefined' || !MASTER_PLANNER) return null;
    if (typeof scene === 'undefined' || !scene) return null;

    disposeMasterPlanScene();

    const plan = MASTER_PLANNER.executed ? MASTER_PLANNER : MASTER_PLANNER.evaluateGlobalPlan({ force: true });
    MASTER_PLANNER.resetPropLayer();

    const root = new THREE.Group();
    root.name = 'MASTER_PLAN_CITY_ROOT';
    root.userData.isMasterPlan = true;
    root.userData.isBaseSurface = true;

    buildMasterPlanRoads(plan, root);
    buildMasterPlanPlazasAndPads(plan, root);
    const bldgStats = buildMasterPlanBuildings(plan, root);
    buildMasterPlanStreetFixtures(plan, root);

    scene.add(root);
    _mpRoot = root;

    if (typeof initMinimap === 'function') initMinimap();

    _lastBuildStats = {
      root,
      roadsCount: plan.roads.length,
      intersectionsCount: plan.intersections.length,
      roadSegmentsCount: plan.roadSegments.length,
      sidewalkSpansCount: plan.sidewalkSpans.length,
      parcelsCount: plan.parcels.length,
      fixturesCount: plan.propAnchors.length,
      bodiesCount: _mpBodies.length,
      styleCounts: bldgStats.styleCounts,
      buildingVertices: bldgStats.totalVertices,
    };
    return _lastBuildStats;
  }

  const api = {
    build: buildMasterPlanCity,
    dispose: disposeMasterPlanScene,
    getRoot: () => _mpRoot,
    getBodies: () => _mpBodies,
    getFacadeTexture,
    getTexture: getMPTexture,
    getRoughnessMap: getMPRoughnessMap,
    getMaterial: getMPMaterial,
    getLastStats: () => _lastBuildStats,
  };
  global.MASTER_PLANNER_BUILDER = api;
  global.buildMasterPlanCity = buildMasterPlanCity;
  global.disposeMasterPlanScene = disposeMasterPlanScene;
  if (typeof globalThis !== 'undefined') {
    globalThis.MASTER_PLANNER_BUILDER = api;
    globalThis.buildMasterPlanCity = buildMasterPlanCity;
    globalThis.disposeMasterPlanScene = disposeMasterPlanScene;
  }
})(typeof window !== 'undefined' ? window : globalThis);

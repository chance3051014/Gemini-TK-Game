// ============================================================
// ability_materials.js — Shared TK ability material helpers.
// Injects a tight, view-dependent Fresnel rim glow into built-in
// MeshStandardMaterial / MeshPhysicalMaterial via onBeforeCompile
// so existing normalMap, roughnessMap, PBR lighting, fog, and
// shadows remain completely intact in Three.js r149.
//
// Also provides cached seamless 256×256 procedural PBR texture
// sets (mottled albedo map, high-matte roughnessMap, derived
// normalMap), a matte rock surface applicator, and a watertight
// silhouette roughener with underside/crevice vertex AO.
//
// Loaded before js/tk.js and js/mass_pin.js in index.html.
// ============================================================

(function (global) {
  'use strict';

  const DEFAULT_COLOR = 0x8be6ff;   // cool cyan / pale-blue TK edge tint
  const DEFAULT_INTENSITY = 0.42;   // restrained silhouette glint
  const DEFAULT_POWER = 3.2;        // tight rim (2.8..3.6 keeps faces matte)
  const RIM_CACHE_KEY = 'tk_fresnel_rim_v1';

  const _RIM_PARS_GLSL = [
    'uniform vec3 uTkRimColor;',
    'uniform float uTkRimIntensity;',
    'uniform float uTkRimPower;',
  ].join('\n');

  // Uses `normal` (guaranteed defined in Three.js r149 for smooth shading,
  // flatShading dFdx/dFdy, AND normalMap) rather than vNormal (undefined on
  // flat-shaded MeshStandardMaterial). Clamps dot() to [0,1] to avoid NaN pow().
  const _RIM_EMISSIVE_GLSL = [
    '#include <emissivemap_fragment>',
    'if (uTkRimIntensity > 0.0005) {',
    '  vec3 _tkN = normalize(normal);',
    '  vec3 _tkV = normalize(vViewPosition);',
    '  float _tkNdotV = clamp(dot(_tkN, _tkV), 0.0, 1.0);',
    '  float _tkRim = pow(1.0 - _tkNdotV, max(uTkRimPower, 0.5));',
    '  totalEmissiveRadiance += uTkRimColor * (_tkRim * uTkRimIntensity);',
    '}',
  ].join('\n');

  function _toColor(c, fallbackHex) {
    if (c && c.isColor && typeof c.clone === 'function') return c.clone();
    if (typeof THREE !== 'undefined' && THREE.Color) {
      return new THREE.Color(c !== undefined && c !== null ? c : fallbackHex);
    }
    return { r: 0.545, g: 0.902, b: 1.0, set() {} };
  }

  function _clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  /**
   * Injects a tight grazing-angle Fresnel rim glow onto a MeshStandardMaterial
   * or MeshPhysicalMaterial via onBeforeCompile. Idempotent per material instance.
   *
   * @param {THREE.Material} material
   * @param {{ color?: number|string|THREE.Color, intensity?: number, power?: number, cacheKey?: string }} [opts]
   * @returns {object|null} uniform handle with setIntensity / getIntensity / setColor / setPower
   */
  function applyRimGlow(material, opts) {
    if (!material || typeof material !== 'object') return null;
    const o = opts || {};
    const colorVal = o.color !== undefined ? o.color : DEFAULT_COLOR;
    const intensityVal = Number.isFinite(o.intensity) ? Math.max(0, o.intensity) : DEFAULT_INTENSITY;
    const powerVal = Number.isFinite(o.power) ? _clamp(o.power, 0.5, 8.0) : DEFAULT_POWER;

    // Idempotent: reuse existing handle if already patched on this material
    if (material.userData && material.userData._tkRimHandle) {
      const existing = material.userData._tkRimHandle;
      if (o.color !== undefined) existing.setColor(o.color);
      if (o.intensity !== undefined) existing.setIntensity(intensityVal);
      if (o.power !== undefined) existing.setPower(powerVal);
      return existing;
    }

    const uniforms = {
      uTkRimColor: { value: _toColor(colorVal, DEFAULT_COLOR) },
      uTkRimIntensity: { value: intensityVal },
      uTkRimPower: { value: powerVal },
    };

    const handle = {
      uniforms,
      setIntensity(v) {
        uniforms.uTkRimIntensity.value = Number.isFinite(v) ? Math.max(0, v) : 0;
      },
      getIntensity() {
        return uniforms.uTkRimIntensity.value;
      },
      setColor(c) {
        const target = uniforms.uTkRimColor.value;
        if (target && typeof target.set === 'function') {
          target.set(c);
        } else {
          uniforms.uTkRimColor.value = _toColor(c, DEFAULT_COLOR);
        }
      },
      setPower(p) {
        if (Number.isFinite(p)) uniforms.uTkRimPower.value = _clamp(p, 0.5, 8.0);
      },
    };

    const prevOnBeforeCompile = typeof material.onBeforeCompile === 'function'
      ? material.onBeforeCompile
      : null;
    const prevCacheKey = typeof material.customProgramCacheKey === 'function'
      ? material.customProgramCacheKey
      : null;
    const suffix = (typeof o.cacheKey === 'string' && o.cacheKey) ? o.cacheKey : RIM_CACHE_KEY;

    material.customProgramCacheKey = function () {
      const base = prevCacheKey ? String(prevCacheKey.call(this) || '') : '';
      return base ? (base + '|' + suffix) : suffix;
    };

    material.onBeforeCompile = function (shader, renderer) {
      if (prevOnBeforeCompile) prevOnBeforeCompile.call(this, shader, renderer);
      if (!shader || !shader.fragmentShader || !shader.uniforms) return;

      shader.uniforms.uTkRimColor = uniforms.uTkRimColor;
      shader.uniforms.uTkRimIntensity = uniforms.uTkRimIntensity;
      shader.uniforms.uTkRimPower = uniforms.uTkRimPower;

      // Guard against duplicate GLSL injection if called twice on same shader string
      if (shader.fragmentShader.indexOf('uTkRimIntensity') === -1) {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <common>',
          '#include <common>\n' + _RIM_PARS_GLSL
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          _RIM_EMISSIVE_GLSL
        );
      }
    };

    if (!material.userData) material.userData = {};
    material.userData._tkRimHandle = handle;
    material.needsUpdate = true;
    return handle;
  }

  /**
   * Frame-rate-independent exponential fade helper for rim glow handles.
   */
  function fadeRimTo(handle, target, dt, speed) {
    if (!handle || typeof handle.getIntensity !== 'function' || typeof handle.setIntensity !== 'function') return 0;
    const cur = handle.getIntensity();
    const tgt = Number.isFinite(target) ? Math.max(0, target) : 0;
    const h = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0.016;
    const k = Number.isFinite(speed) && speed > 0 ? speed : 8.0;
    const next = Math.abs(tgt - cur) < 0.002 ? tgt : cur + (tgt - cur) * (1 - Math.exp(-k * h));
    handle.setIntensity(next);
    return next;
  }

  function isRimPatched(material) {
    return Boolean(material && material.userData && material.userData._tkRimHandle);
  }

  // ------------------------------------------------------------
  // Procedural seamless 256×256 PBR texture sets (cached once)
  // ------------------------------------------------------------
  const TEX_SIZE = 256;
  const _textureCache = { gravel: null, concrete: null };

  function _periodicHash(ix, iy, period, seed) {
    const p = period > 0 ? period : TEX_SIZE;
    const x = ((ix % p) + p) % p;
    const y = ((iy % p) + p) % p;
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed | 0, 1442695041);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function _smoothstep01(t) {
    return t * t * (3 - 2 * t);
  }

  function _periodicNoise2D(u, v, period, seed) {
    const fx = u * period;
    const fy = v * period;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = _smoothstep01(fx - x0);
    const ty = _smoothstep01(fy - y0);
    const a = _periodicHash(x0, y0, period, seed);
    const b = _periodicHash(x0 + 1, y0, period, seed);
    const c = _periodicHash(x0, y0 + 1, period, seed);
    const d = _periodicHash(x0 + 1, y0 + 1, period, seed);
    const ab = a + (b - a) * tx;
    const cd = c + (d - c) * tx;
    return ab + (cd - ab) * ty;
  }

  function _periodicFbm2D(u, v, basePeriod, octaves, seed) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let period = basePeriod;
    for (let i = 0; i < octaves; i++) {
      if (period > 128) break;
      sum += amp * _periodicNoise2D(u, v, period, seed + i * 97);
      norm += amp;
      amp *= 0.5;
      period *= 2;
    }
    return norm > 0 ? sum / norm : 0.5;
  }

  function _makeCanvasTexture(canvas, isColor) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (isColor && typeof THREE.sRGBEncoding !== 'undefined') {
      tex.encoding = THREE.sRGBEncoding;
    }
    tex.needsUpdate = true;
    return tex;
  }

  function _buildTextureSet(preset) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    if (typeof THREE === 'undefined' || typeof THREE.CanvasTexture !== 'function') return null;

    const S = TEX_SIZE;
    const makeCanvas = () => {
      const c = document.createElement('canvas');
      if (!c) return null;
      c.width = S;
      c.height = S;
      return c;
    };

    const mapCanvas = makeCanvas();
    const roughCanvas = makeCanvas();
    const normCanvas = makeCanvas();
    if (!mapCanvas || !roughCanvas || !normCanvas) return null;

    const mapCtx = mapCanvas.getContext && mapCanvas.getContext('2d');
    const roughCtx = roughCanvas.getContext && roughCanvas.getContext('2d');
    const normCtx = normCanvas.getContext && normCanvas.getContext('2d');
    if (!mapCtx || !roughCtx || !normCtx || typeof mapCtx.createImageData !== 'function') return null;

    const mapImg = mapCtx.createImageData(S, S);
    const roughImg = roughCtx.createImageData(S, S);
    const normImg = normCtx.createImageData(S, S);
    const md = mapImg.data;
    const rd = roughImg.data;
    const nd = normImg.data;
    const height = new Float32Array(S * S);

    const isGravel = preset === 'gravel';

    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const idx = y * S + x;
        const p = idx * 4;

        let r, g, b, rough, h;

        if (isGravel) {
          const coarse = _periodicFbm2D(u, v, 4, 4, 17);
          const med = _periodicFbm2D(u, v, 16, 3, 103);
          const grain = _periodicHash(x, y, S, 301);
          const speck = _periodicHash(x, y, S, 577);
          const tint = _periodicNoise2D(u, v, 8, 229) - 0.5;

          // Warm-cool mottled gray base kept mid-high (~190..214) so instanceColor tints stay crisp
          const base = 190 + coarse * 18 + (med - 0.5) * 20 + (grain - 0.5) * 14;
          r = base + tint * 10;
          g = base + tint * 3;
          b = base - tint * 8;
          // Dusty stone faces strictly matte (0.86..0.98)
          rough = 0.88 + coarse * 0.07 + (grain - 0.5) * 0.04;
          h = 0.5 + (coarse - 0.5) * 0.35 + (med - 0.5) * 0.40 + (grain - 0.5) * 0.22;

          if (speck > 0.905) {
            // Sparse dark mineral flecks (lower roughness only on tiny crystalline flecks)
            const t = (speck - 0.905) / 0.095;
            const dVal = 108 + (1 - t) * 30;
            r = dVal * 0.98;
            g = dVal;
            b = dVal * 1.03;
            rough = 0.56 + (1 - t) * 0.14; // 0.56..0.70
            h -= 0.10 + t * 0.12;
          } else if (speck < 0.085) {
            // Sparse dusty light chips
            const t = (0.085 - speck) / 0.085;
            const lVal = 224 + t * 21;
            r = lVal;
            g = lVal * 0.99;
            b = lVal * 0.96;
            rough = 0.93 + t * 0.05; // 0.93..0.98
            h += 0.14 + t * 0.16;
          }
        } else {
          // Fractured concrete / debris
          const coarse = _periodicFbm2D(u, v, 4, 4, 41);
          const pore = _periodicFbm2D(u, v, 16, 3, 193);
          const grain = _periodicHash(x, y, S, 419);
          const ridgeFbm = _periodicFbm2D(u, v, 4, 3, 733);
          const crackBranch = _periodicFbm2D(u, v, 8, 3, 887);
          const grimeN = _periodicFbm2D(u, v, 4, 2, 613);
          const rustN = _periodicFbm2D(u, v, 8, 3, 971);
          const fleck = _periodicHash(x, y, S, 1213);

          // Weathered neutral-cool/warm concrete base (~186..212)
          const base = 186 + coarse * 20 + (pore - 0.5) * 18 + (grain - 0.5) * 12;
          r = base;
          g = base + 1;
          b = base + 2;
          // Dusty concrete faces strictly matte (0.86..0.98)
          rough = 0.915 + (coarse - 0.5) * 0.06 + (grain - 0.5) * 0.05;
          h = 0.52 + (coarse - 0.5) * 0.28 + (pore - 0.5) * 0.28 + (grain - 0.5) * 0.14;

          // Dark moisture / grime blotches (matte)
          if (grimeN > 0.58) {
            const gt = _clamp((grimeN - 0.58) / 0.28, 0, 1);
            const dark = 1.0 - gt * 0.26;
            r *= dark;
            g *= dark;
            b *= dark * 0.99;
            rough = 0.88 + gt * 0.08;
            h -= gt * 0.08;
          }

          // Subtle ochre / rust grit pockets
          if (rustN > 0.67) {
            const rt = _clamp((rustN - 0.67) / 0.22, 0, 1);
            r += rt * 14;
            g += rt * 4;
            b -= rt * 10;
            rough = Math.max(rough, 0.90 + rt * 0.06);
          }

          // Lighter chipped ridges on high spots
          const ridge = (coarse * 0.55 + pore * 0.45);
          if (ridge > 0.66) {
            const ct = _clamp((ridge - 0.66) / 0.22, 0, 1);
            const lTarget = 222 + ct * 22;
            r = r + (lTarget - r) * (ct * 0.72);
            g = g + (lTarget - g) * (ct * 0.72);
            b = b + ((lTarget - 3) - b) * (ct * 0.72);
            h += ct * 0.20;
            if (fleck > 0.90) {
              // Tiny fractured crystalline edge on chipped ridge
              rough = 0.62 + (1 - ct) * 0.10; // 0.62..0.72
            } else {
              rough = 0.88 + (1 - ct) * 0.08; // 0.88..0.96
            }
          }

          // Faint branching hairline crack stains via periodic ridged noise
          const cA = Math.pow(1 - Math.abs(2 * ridgeFbm - 1), 14);
          const cB = Math.pow(1 - Math.abs(2 * crackBranch - 1), 16) * 0.78;
          const crack = Math.max(cA, cB);
          if (crack > 0.30) {
            const kt = _clamp((crack - 0.30) / 0.60, 0, 1);
            const cDark = 105 + (1 - kt) * 33;
            r = r + (cDark - r) * kt * 0.78;
            g = g + (cDark - g) * kt * 0.78;
            b = b + (cDark * 0.96 - b) * kt * 0.78;
            h -= kt * 0.42;
            if (kt > 0.76) {
              // Reserve lower roughness strictly for tiny fractured crack cores
              const ft = _clamp((kt - 0.76) / 0.24, 0, 1);
              rough = 0.72 - ft * 0.14; // 0.58..0.72
            }
          }
        }

        height[idx] = h;
        md[p] = Math.round(_clamp(r, 0, 255));
        md[p + 1] = Math.round(_clamp(g, 0, 255));
        md[p + 2] = Math.round(_clamp(b, 0, 255));
        md[p + 3] = 255;

        const rv = Math.round(_clamp(rough, 0.55, 0.98) * 255);
        rd[p] = rv;
        rd[p + 1] = rv;
        rd[p + 2] = rv;
        rd[p + 3] = 255;
      }
    }

    // Derive tangent-space normalMap directly from shared heightfield (wrapped central differences)
    const nStrength = isGravel ? 2.6 : 2.4;
    for (let y = 0; y < S; y++) {
      const ym = ((y - 1 + S) & (S - 1)) * S;
      const y0 = y * S;
      const yp = ((y + 1) & (S - 1)) * S;
      for (let x = 0; x < S; x++) {
        const xm = (x - 1 + S) & (S - 1);
        const xp = (x + 1) & (S - 1);
        const dx = (height[y0 + xp] - height[y0 + xm]) * nStrength;
        const dy = (height[yp + x] - height[ym + x]) * nStrength;
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const p = (y0 + x) * 4;
        nd[p] = Math.round(_clamp((-dx * inv * 0.5 + 0.5) * 255, 0, 255));
        nd[p + 1] = Math.round(_clamp((-dy * inv * 0.5 + 0.5) * 255, 0, 255));
        nd[p + 2] = Math.round(_clamp((inv * 0.5 + 0.5) * 255, 0, 255));
        nd[p + 3] = 255;
      }
    }

    mapCtx.putImageData(mapImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
    normCtx.putImageData(normImg, 0, 0);

    return {
      map: _makeCanvasTexture(mapCanvas, true),
      roughnessMap: _makeCanvasTexture(roughCanvas, false),
      normalMap: _makeCanvasTexture(normCanvas, false),
    };
  }

  /**
   * Returns a cached seamless 256×256 procedural PBR texture set for
   * 'gravel' (crushed stone) or 'concrete' (fractured concrete/debris).
   * Safe in headless/stub environments (returns null if Canvas is unavailable).
   */
  function getTextureSet(preset) {
    const key = preset === 'gravel' ? 'gravel' : 'concrete';
    if (_textureCache[key]) return _textureCache[key];
    const set = _buildTextureSet(key);
    if (set) _textureCache[key] = set;
    return set;
  }

  /**
   * Applies strictly matte stone/concrete/gravel PBR properties and paired
   * procedural maps to a MeshStandardMaterial.
   */
  function applyAbilitySurface(material, preset, opts) {
    if (!material || typeof material !== 'object') return material;
    const o = opts || {};
    const key = preset === 'gravel' ? 'gravel' : 'concrete';
    const texSet = getTextureSet(key);

    material.metalness = 0.0;
    material.roughness = texSet ? 1.0 : 0.92;
    material.envMapIntensity = _clamp(
      o.envMapIntensity !== undefined ? o.envMapIntensity : 0.42,
      0.35,
      0.55
    );

    if (texSet) {
      material.map = texSet.map;
      material.normalMap = texSet.normalMap;
      material.roughnessMap = texSet.roughnessMap;
      const ns = Number.isFinite(o.normalScale) ? o.normalScale : (key === 'gravel' ? 0.95 : 0.85);
      if (typeof THREE !== 'undefined' && typeof THREE.Vector2 === 'function') {
        material.normalScale = new THREE.Vector2(ns, ns);
      } else if (material.normalScale && typeof material.normalScale.set === 'function') {
        material.normalScale.set(ns, ns);
      }
    }

    if (o.vertexColors === true) {
      material.vertexColors = true;
    }

    material.needsUpdate = true;
    return material;
  }

  function _dirHash(x, y, z, seed) {
    const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed * 19.19) * 43758.5453123;
    return s - Math.floor(s);
  }

  /**
   * Applies deterministic watertight low-frequency vertex displacement and
   * underside/crevice vertex AO darkening (0.68 underside to 1.0 exposed top),
   * then recomputes normals. Safe on non-indexed polyhedra (displaces purely
   * by vertex direction/position so coincident vertices stay welded).
   */
  function roughenGeometry(geometry, amount, seed) {
    if (!geometry || !geometry.attributes || !geometry.attributes.position) return geometry;
    const pos = geometry.attributes.position;
    const count = pos.count;
    if (!count) return geometry;

    const amt = Number.isFinite(amount) ? _clamp(amount, 0, 0.45) : 0.18;
    const sd = Number.isFinite(seed) ? seed : 1;
    const dispFrac = new Float32Array(count);
    const normYPos = new Float32Array(count);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const len = Math.hypot(vx, vy, vz) || 1;
      const nx = vx / len;
      const ny = vy / len;
      const nz = vz / len;

      // Continuous low-frequency 3D lobes + quantized-direction facet term
      const wave =
        Math.sin(nx * 3.1 + ny * 2.4 + sd * 0.71) * 0.42 +
        Math.cos(ny * 3.7 - nz * 2.9 + sd * 1.13) * 0.34 +
        Math.sin(nz * 4.3 + nx * 2.1 - sd * 0.47) * 0.24;
      const qx = Math.round(nx * 100);
      const qy = Math.round(ny * 100);
      const qz = Math.round(nz * 100);
      const facet = (_dirHash(qx, qy, qz, sd) - 0.5) * 0.75;
      const d = _clamp(wave * 0.65 + facet, -1, 1) * amt;
      const sc = 1 + d;

      const ox = vx * sc;
      const oy = vy * sc;
      const oz = vz * sc;
      pos.setXYZ(i, ox, oy, oz);
      dispFrac[i] = amt > 1e-5 ? _clamp((d + amt) / (2 * amt), 0, 1) : 0.5;
      normYPos[i] = oy;
      if (oy < minY) minY = oy;
      if (oy > maxY) maxY = oy;
    }

    pos.needsUpdate = true;
    if (typeof geometry.computeVertexNormals === 'function') {
      geometry.computeVertexNormals();
    }

    if (typeof THREE !== 'undefined' && typeof THREE.BufferAttribute === 'function') {
      const nrm = geometry.attributes.normal;
      const colors = new Float32Array(count * 3);
      const spanY = Math.max(1e-4, maxY - minY);
      for (let i = 0; i < count; i++) {
        const height01 = _clamp((normYPos[i] - minY) / spanY, 0, 1);
        const normalUp01 = nrm ? _clamp(nrm.getY(i) * 0.5 + 0.5, 0, 1) : height01;
        const upFactor = normalUp01 * 0.6 + height01 * 0.4;
        const creviceFactor = dispFrac[i];
        const ao01 = _clamp(upFactor * 0.62 + creviceFactor * 0.38, 0, 1);
        const shade = 0.68 + ao01 * 0.32;
        const ci = i * 3;
        colors[ci] = shade;
        colors[ci + 1] = shade;
        colors[ci + 2] = shade;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    return geometry;
  }

  const AbilityMaterials = {
    DEFAULT_COLOR,
    DEFAULT_INTENSITY,
    DEFAULT_POWER,
    RIM_CACHE_KEY,
    applyRimGlow,
    fadeRimTo,
    isRimPatched,
    getTextureSet,
    applyAbilitySurface,
    roughenGeometry,
  };

  global.AbilityMaterials = AbilityMaterials;
  if (typeof globalThis !== 'undefined') globalThis.AbilityMaterials = AbilityMaterials;
})(typeof window !== 'undefined' ? window : globalThis);

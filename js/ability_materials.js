// ============================================================
// ability_materials.js — Shared TK ability material helpers.
// Injects a tight, view-dependent Fresnel rim glow into built-in
// MeshStandardMaterial / MeshPhysicalMaterial via onBeforeCompile
// so existing normalMap, roughnessMap, PBR lighting, fog, and
// shadows remain completely intact in Three.js r149.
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

  const AbilityMaterials = {
    DEFAULT_COLOR,
    DEFAULT_INTENSITY,
    DEFAULT_POWER,
    RIM_CACHE_KEY,
    applyRimGlow,
    fadeRimTo,
    isRimPatched,
  };

  global.AbilityMaterials = AbilityMaterials;
  if (typeof globalThis !== 'undefined') globalThis.AbilityMaterials = AbilityMaterials;
})(typeof window !== 'undefined' ? window : globalThis);

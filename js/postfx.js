// ============================================================
// postfx.js — AAA post-processing chain for three r149:
//   scene -> HDR-ish RT (with DepthTexture)
//         -> half-res dual-scale Horizon/Hemisphere SSAO (contact + structural)
//         -> separable depth-aware bilateral blur (H + V)
//         -> quarter-res brightpass + separable Gaussian bloom
//         -> direct-light-preserving composite (SSAO + bloom + CA + filmic + vignette + sRGB)
//
// Zero extra scene geometry passes: SSAO reuses sceneRT.depthTexture and
// reconstructs razor-sharp view-space normals via 4-tap min-delta depth
// derivatives so wall/floor and prop/terrain intersections stay crisp.
// ============================================================

let _fx = null;
let _fxEnabled = true;
let _shadowFrame = 0;
const _fsVerts = new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]);
const _fsUv = 'varying vec2 vUv;\n';
const _fsVert = _fsUv + 'void main(){ vUv = vec2((position.x + 1.0) * 0.5, (position.y + 1.0) * 0.5); gl_Position = vec4(position.xy, 0.0, 1.0); }';

// Live-tunable SSAO configuration calibrated for crisp structural & prop-ground
// contact shadows without muddying direct sunlight.
const SSAO_CONFIG = {
  enabled: true,
  contactRadius: 0.44,      // tight world-space radius (m) for prop-to-terrain & curb seams
  structRadius: 1.45,       // structural radius (m) for wall-floor & architectural corners
  contactIntensity: 2.25,   // crisp grounding weight for tight contact ring
  structIntensity: 1.15,    // architectural crevice weight for wall/floor junctions
  power: 1.55,              // contrast curve tightening core contact shadows without muddying open faces
  biasAngle: 0.12,          // cosine angle bias preventing flat-slope/road self-occlusion
  fadeStart: 38.0,          // start fading SSAO gracefully into atmospheric distance (m)
  fadeEnd: 68.0,            // fully faded past 68 m
  directLightProtect: 0.42, // preserves bright direct sunlight while keeping contact seams grounded
  bilateralSharpness: 4.8,  // crisp depth edge preservation during half-res blur
  debugMode: 0,             // 0 = normal composite, 1 = raw/blurred AO grayscale preview
};

const _ssaoInvProj = new THREE.Matrix4();

function _fsMaterial(frag, uniforms) {
  return new THREE.ShaderMaterial({
    uniforms, vertexShader: _fsVert, fragmentShader: frag,
    depthTest: false, depthWrite: false,
  });
}

function setSSAOEnabled(on) {
  SSAO_CONFIG.enabled = !!on;
  if (_fx && _fx.compMat && _fx.compMat.uniforms.uSsaoEnabled) {
    _fx.compMat.uniforms.uSsaoEnabled.value = (_fx.ssaoSupported && SSAO_CONFIG.enabled) ? 1.0 : 0.0;
  }
}

function setPostFXEnabled(on, isHigh) {
  _fxEnabled = !!on;
  const qs = (typeof location !== 'undefined') ? location.search : '';
  const forceFx = qs.includes('postfx=1') || qs.includes('ssao=1') || qs.includes('ssao=only');
  if (forceFx) _fxEnabled = true;
  if (typeof gfxPreset === 'function' && !qs.includes('ssao=')) {
    const p = gfxPreset();
    if (p.ssao !== undefined) SSAO_CONFIG.enabled = !!p.ssao;
  }
  if (_fxEnabled && !_fx && typeof renderer !== 'undefined' && renderer) initPostFX();
  if (_fx) {
    if (_fx.ssaoMat && _fx.ssaoMat.uniforms.uHighQuality) {
      const hi = (isHigh !== undefined) ? !!isHigh : (typeof gfxTierName === 'function' && gfxTierName() === 'high');
      _fx.ssaoMat.uniforms.uHighQuality.value = hi ? 1.0 : 0.0;
    }
    if (_fx.compMat && _fx.compMat.uniforms.uSsaoEnabled) {
      _fx.compMat.uniforms.uSsaoEnabled.value = (_fx.ssaoSupported && SSAO_CONFIG.enabled) ? 1.0 : 0.0;
    }
    if (typeof window !== 'undefined') _fx.setSize(window.innerWidth, window.innerHeight);
  }
}

function initPostFX() {
  if (_fx || typeof renderer === 'undefined' || !renderer) return;
  const qs = (typeof location !== 'undefined') ? location.search : '';
  const forceFx = qs.includes('postfx=1') || qs.includes('ssao=1') || qs.includes('ssao=only');
  if (!forceFx && typeof isSoftwareGl !== 'undefined' && isSoftwareGl) return; // direct render on software GL
  if (typeof gfxPreset === 'function') {
    const p = gfxPreset();
    _fxEnabled = forceFx || !!p.postfx;
    if (p.ssao !== undefined) SSAO_CONFIG.enabled = !!p.ssao;
  }
  if (qs.includes('ssao=0')) SSAO_CONFIG.enabled = false;
  else if (qs.includes('ssao=1')) SSAO_CONFIG.enabled = true;
  else if (qs.includes('ssao=only')) { SSAO_CONFIG.enabled = true; SSAO_CONFIG.debugMode = 1; }

  const pr = renderer.getPixelRatio();
  const isWebGL2 = !!(renderer.capabilities && renderer.capabilities.isWebGL2);
  const hasDepthTex = isWebGL2 || !!(renderer.extensions && renderer.extensions.get('WEBGL_depth_texture'));

  const mkRT = (w, h, samples, withDepthTex, useHalfFloat) => {
    const opts = {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: (useHalfFloat && isWebGL2) ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples: samples || 0,
      depthBuffer: !!withDepthTex,
      stencilBuffer: false,
    };
    if (withDepthTex && hasDepthTex) {
      const dt = new THREE.DepthTexture(w, h);
      dt.format = THREE.DepthFormat;
      dt.type = THREE.UnsignedIntType;
      dt.minFilter = THREE.NearestFilter;
      dt.magFilter = THREE.NearestFilter;
      opts.depthTexture = dt;
    }
    return new THREE.WebGLRenderTarget(w, h, opts);
  };

  const w = Math.max(2, Math.floor(window.innerWidth * pr));
  const h = Math.max(2, Math.floor(window.innerHeight * pr));
  const isHigh = typeof gfxTierName === 'function' && gfxTierName() === 'high';
  // HalfFloatType HDR target with samples=0 (avoids MSAA HalfFloat depth-resolve stalls;
  // composite pass applies lightweight FXAA instead).
  const sceneRT = mkRT(w, h, 0, true, true);
  sceneRT.texture.encoding = THREE.LinearEncoding; // composite does sRGB

  const sw = Math.max(2, w >> 1), sh = Math.max(2, h >> 1);
  const ssaoA = mkRT(sw, sh, 0, false, false);
  const ssaoB = mkRT(sw, sh, 0, false, false);

  const bw = Math.max(2, w >> 2), bh = Math.max(2, h >> 2);
  const bloomA = mkRT(bw, bh, 0, false, true);
  const bloomB = mkRT(bw, bh, 0, false, true);

  const quadGeo = new THREE.BufferGeometry();
  quadGeo.setAttribute('position', new THREE.BufferAttribute(_fsVerts, 3));
  const fsScene = new THREE.Scene();
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // ---------- Pass 1: Dual-Scale Contact & Structural SSAO (half-res) ----------
  // Reconstructs crisp view-space normals via 4-tap min-delta depth derivatives
  // (no dFdx/dFdy bevel smearing at wall/floor corners) and tests a dual-ring
  // golden-angle hemisphere rotated by Interleaved Gradient Noise.
  const ssaoMat = _fsMaterial(_fsUv + `
    uniform sampler2D tDepth;
    uniform mat4 uProj;
    uniform mat4 uInvProj;
    uniform vec2 uDepthTexel;
    uniform float uContactRadius;
    uniform float uStructRadius;
    uniform float uContactIntensity;
    uniform float uStructIntensity;
    uniform float uPower;
    uniform float uBiasAngle;
    uniform float uFadeStart;
    uniform float uFadeEnd;
    uniform float uHighQuality;

    vec3 viewPosFromDepth(vec2 uv, float d) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
      vec4 vp = uInvProj * ndc;
      return vp.xyz / vp.w;
    }

    vec3 viewPosAt(vec2 uv) {
      return viewPosFromDepth(uv, texture2D(tDepth, uv).x);
    }

    // Interleaved Gradient Noise (Jimenez) — zero-texture high-frequency rotation
    float ign(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      float dC = texture2D(tDepth, vUv).x;
      if (dC >= 0.9994) {
        gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
        return;
      }

      vec3 posC = viewPosFromDepth(vUv, dC);
      float viewDist = -posC.z;
      if (viewDist <= 0.15 || viewDist >= uFadeEnd) {
        gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
        return;
      }

      // 4-tap minimum-depth-delta normal reconstruction: preserves razor-sharp
      // 90-degree corners where props meet terrain and walls meet floors
      vec3 posR = viewPosAt(vUv + vec2(uDepthTexel.x, 0.0));
      vec3 posL = viewPosAt(vUv - vec2(uDepthTexel.x, 0.0));
      vec3 posU = viewPosAt(vUv + vec2(0.0, uDepthTexel.y));
      vec3 posD = viewPosAt(vUv - vec2(0.0, uDepthTexel.y));

      vec3 dX = (abs(posR.z - posC.z) < abs(posC.z - posL.z)) ? (posR - posC) : (posC - posL);
      vec3 dY = (abs(posU.z - posC.z) < abs(posC.z - posD.z)) ? (posU - posC) : (posC - posD);
      vec3 N = normalize(cross(dX, dY));

      // Orthonormal tangent frame rotated per-pixel
      vec3 refAxis = abs(N.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
      vec3 T0 = normalize(cross(refAxis, N));
      vec3 B0 = cross(N, T0);
      float rot = ign(gl_FragCoord.xy) * 6.2831853;
      float cs = cos(rot), sn = sin(rot);
      vec3 T = T0 * cs + B0 * sn;
      vec3 B = -T0 * sn + B0 * cs;

      // Gently expand radius at mid-distance so grounding holds past 12 m without aliasing
      float distScale = 1.0 + clamp((viewDist - 8.0) * 0.025, 0.0, 0.85);
      float rContact = uContactRadius * distScale;
      float rStruct = uStructRadius * distScale;

      float occContact = 0.0;
      float occStruct = 0.0;
      float wContact = 0.0;
      float wStruct = 0.0;

      // Constant-bound loop (GLSL ES 1.00 safe): 16 max samples (8 contact + 8 structural),
      // skips last 2 of each ring on medium preset for extra speed.
      const float GOLDEN = 2.39996323;
      for (int i = 0; i < 8; i++) {
        if (uHighQuality < 0.5 && i >= 6) break;
        float fi = float(i);
        float frac = (fi + 0.5) / (uHighQuality < 0.5 ? 6.0 : 8.0);
        float a = fi * GOLDEN;
        float ca = cos(a), sa = sin(a);

        // --- Ring 1: Tight contact-shadow hemisphere (props on terrain, curbs, bases) ---
        float radC = mix(0.24, 1.0, frac * frac) * rContact;
        float zHemC = mix(0.22, 0.72, fract(fi * 0.618034));
        float xyHemC = sqrt(max(0.0, 1.0 - zHemC * zHemC));
        vec3 sPosC = posC + (T * (ca * xyHemC) + B * (sa * xyHemC) + N * zHemC) * radC;
        vec4 projC = uProj * vec4(sPosC, 1.0);
        vec2 uvC = (projC.xy / projC.w) * 0.5 + 0.5;
        if (uvC.x > 0.002 && uvC.x < 0.998 && uvC.y > 0.002 && uvC.y < 0.998) {
          float sdC = texture2D(tDepth, uvC).x;
          if (sdC < 0.9994) {
            vec3 scenePC = viewPosFromDepth(uvC, sdC);
            vec3 vC = scenePC - posC;
            float lenC = length(vC);
            if (lenC > 0.004 && lenC < rContact * 1.45) {
              float ndvC = dot(N, vC / lenC);
              float fallC = 1.0 - smoothstep(0.0, rContact * 1.40, lenC);
              occContact += max(0.0, ndvC - uBiasAngle) * fallC;
            }
          }
          wContact += 1.0;
        }

        // --- Ring 2: Structural intersection hemisphere (wall-floor, recessed alcoves) ---
        float a2 = a + 1.19998;
        float ca2 = cos(a2), sa2 = sin(a2);
        float radS = mix(0.32, 1.0, frac) * rStruct;
        float zHemS = mix(0.20, 0.68, fract((fi + 3.0) * 0.618034));
        float xyHemS = sqrt(max(0.0, 1.0 - zHemS * zHemS));
        vec3 sPosS = posC + (T * (ca2 * xyHemS) + B * (sa2 * xyHemS) + N * zHemS) * radS;
        vec4 projS = uProj * vec4(sPosS, 1.0);
        vec2 uvS = (projS.xy / projS.w) * 0.5 + 0.5;
        if (uvS.x > 0.002 && uvS.x < 0.998 && uvS.y > 0.002 && uvS.y < 0.998) {
          float sdS = texture2D(tDepth, uvS).x;
          if (sdS < 0.9994) {
            vec3 scenePS = viewPosFromDepth(uvS, sdS);
            vec3 vS = scenePS - posC;
            float lenS = length(vS);
            if (lenS > 0.01 && lenS < rStruct * 1.45) {
              float ndvS = dot(N, vS / lenS);
              float fallS = 1.0 - smoothstep(0.0, rStruct * 1.40, lenS);
              occStruct += max(0.0, ndvS - uBiasAngle) * fallS;
            }
          }
          wStruct += 1.0;
        }
      }

      float oc1 = wContact > 0.0 ? (occContact / wContact) : 0.0;
      float oc2 = wStruct > 0.0 ? (occStruct / wStruct) : 0.0;
      float rawOcc = clamp(oc1 * uContactIntensity + oc2 * uStructIntensity, 0.0, 0.88);
      float ao = pow(clamp(1.0 - rawOcc, 0.0, 1.0), uPower);

      // Smooth distance fade so far horizon & hills never pick up dark noise
      float distFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, viewDist);
      ao = mix(1.0, ao, distFade);

      gl_FragColor = vec4(ao, ao, ao, 1.0);
    }`, {
    tDepth: { value: sceneRT.depthTexture || null },
    uProj: { value: new THREE.Matrix4() },
    uInvProj: { value: new THREE.Matrix4() },
    uDepthTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
    uContactRadius: { value: SSAO_CONFIG.contactRadius },
    uStructRadius: { value: SSAO_CONFIG.structRadius },
    uContactIntensity: { value: SSAO_CONFIG.contactIntensity },
    uStructIntensity: { value: SSAO_CONFIG.structIntensity },
    uPower: { value: SSAO_CONFIG.power },
    uBiasAngle: { value: SSAO_CONFIG.biasAngle },
    uFadeStart: { value: SSAO_CONFIG.fadeStart },
    uFadeEnd: { value: SSAO_CONFIG.fadeEnd },
    uHighQuality: { value: isHigh ? 1.0 : 0.0 },
  });

  // ---------- Pass 2: Depth-Aware Bilateral Separable Blur (H + V) ----------
  // Denoises per-pixel IGN rotation while strictly respecting 24-bit depth edges
  // so contact shadows stay crisp right along prop & wall boundaries.
  const ssaoBlurMat = _fsMaterial(_fsUv + `
    uniform sampler2D tAO;
    uniform sampler2D tDepth;
    uniform vec2 uDir;
    uniform float uNear;
    uniform float uFar;
    uniform float uSharpness;

    float linearDepth(float d) {
      float z = d * 2.0 - 1.0;
      return (2.0 * uNear * uFar) / max(0.0001, (uFar + uNear - z * (uFar - uNear)));
    }

    void main() {
      float centerAO = texture2D(tAO, vUv).r;
      float dC = texture2D(tDepth, vUv).x;
      if (dC >= 0.9994) {
        gl_FragColor = vec4(1.0);
        return;
      }
      float zC = linearDepth(dC);
      float invTol = uSharpness / max(0.25, zC * 0.065);

      float sum = centerAO * 0.25;
      float wSum = 0.25;

      // 4 symmetric taps (-2, -1, +1, +2) at half-res texel pitch
      for (int i = 1; i <= 2; i++) {
        float fi = float(i);
        float spW = (i == 1) ? 0.22 : 0.155;
        vec2 off = uDir * fi;

        vec2 uvP = clamp(vUv + off, vec2(0.001), vec2(0.999));
        float zP = linearDepth(texture2D(tDepth, uvP).x);
        float wP = spW * exp(-abs(zP - zC) * invTol);
        sum += texture2D(tAO, uvP).r * wP;
        wSum += wP;

        vec2 uvN = clamp(vUv - off, vec2(0.001), vec2(0.999));
        float zN = linearDepth(texture2D(tDepth, uvN).x);
        float wN = spW * exp(-abs(zN - zC) * invTol);
        sum += texture2D(tAO, uvN).r * wN;
        wSum += wN;
      }

      float ao = clamp(sum / max(wSum, 0.0001), 0.0, 1.0);
      gl_FragColor = vec4(ao, ao, ao, 1.0);
    }`, {
    tAO: { value: ssaoA.texture },
    tDepth: { value: sceneRT.depthTexture || null },
    uDir: { value: new THREE.Vector2(1 / sw, 0) },
    uNear: { value: 0.35 },
    uFar: { value: 4200.0 },
    uSharpness: { value: SSAO_CONFIG.bilateralSharpness },
  });

  // ---------- Pass 3: Bloom Brightpass + Separable Gaussian Blur ----------
  const brightMat = _fsMaterial(_fsUv + `
    uniform sampler2D tSrc;
    void main(){
      vec3 c = texture2D(tSrc, vUv).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // HDR knee: only true above-1.0 emissives/sun glints bloom, not bright midtones
      float k = smoothstep(1.05, 1.85, l);
      gl_FragColor = vec4(c * k, 1.0);
    }`, { tSrc: { value: sceneRT.texture } });

  const blurMat = _fsMaterial(_fsUv + `
    uniform sampler2D tSrc; uniform vec2 dir;
    void main(){
      vec3 c = texture2D(tSrc, vUv).rgb * 0.227027;
      c += texture2D(tSrc, vUv + dir * 1.3846153).rgb * 0.3162162;
      c += texture2D(tSrc, vUv - dir * 1.3846153).rgb * 0.3162162;
      c += texture2D(tSrc, vUv + dir * 3.2307692).rgb * 0.0702703;
      c += texture2D(tSrc, vUv - dir * 3.2307692).rgb * 0.0702703;
      gl_FragColor = vec4(c, 1.0);
    }`, { tSrc: { value: null }, dir: { value: new THREE.Vector2() } });

  // ---------- Pass 4: Composite (Direct-Light-Preserving SSAO + Bloom + Filmic + sRGB) ----------
  const compMat = _fsMaterial(_fsUv + `
    uniform sampler2D tScene;
    uniform sampler2D tBloom;
    uniform sampler2D tAO;
    uniform sampler2D tDepth;
    uniform float uHasDepth;
    uniform vec2 uTexelSize;
    uniform mat4 uInvProj;
    uniform mat3 uCamToWorld;
    uniform vec3 uSunDir;
    uniform vec3 uSunCol;
    uniform float uFogDensity;
    uniform float uMieAmt;
    uniform float uExposure;
    uniform float uSsaoEnabled;
    uniform float uDirectProtect;
    uniform float uDebugMode;
    uniform float bloomAmt, vignetteAmt, satAmt;
    vec3 srgb(vec3 c){
      return mix(12.92 * c, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
                 step(vec3(0.0031308), c));
    }
    float fxaaLuma(vec3 c){
      return dot(c, vec3(0.299, 0.587, 0.114));
    }
    vec3 sampleSceneFXAA(vec2 uv){
      vec3 rgbM  = texture2D(tScene, uv).rgb;
      vec3 rgbNW = texture2D(tScene, uv + vec2(-1.0, -1.0) * uTexelSize).rgb;
      vec3 rgbNE = texture2D(tScene, uv + vec2( 1.0, -1.0) * uTexelSize).rgb;
      vec3 rgbSW = texture2D(tScene, uv + vec2(-1.0,  1.0) * uTexelSize).rgb;
      vec3 rgbSE = texture2D(tScene, uv + vec2( 1.0,  1.0) * uTexelSize).rgb;
      float lumaM  = fxaaLuma(rgbM);
      float lumaNW = fxaaLuma(rgbNW);
      float lumaNE = fxaaLuma(rgbNE);
      float lumaSW = fxaaLuma(rgbSW);
      float lumaSE = fxaaLuma(rgbSE);
      float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
      float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
      float contrast = lumaMax - lumaMin;
      if (contrast < max(0.0312, lumaMax * 0.08)) return rgbM;
      vec2 dir;
      dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
      dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
      float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
      float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
      dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * uTexelSize;
      vec3 rgbA = 0.5 * (
        texture2D(tScene, uv + dir * (1.0 / 3.0 - 0.5)).rgb +
        texture2D(tScene, uv + dir * (2.0 / 3.0 - 0.5)).rgb
      );
      vec3 rgbB = rgbA * 0.5 + 0.25 * (
        texture2D(tScene, uv + dir * -0.5).rgb +
        texture2D(tScene, uv + dir *  0.5).rgb
      );
      float lumaB = fxaaLuma(rgbB);
      return (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
    }
    void main(){
      vec2 dUv = vUv - vec2(0.5);
      float d2 = dot(dUv, dUv);
      // Lightweight FXAA base replacing HalfFloat MSAA, plus subtle edge chromatic aberration
      vec3 baseC = sampleSceneFXAA(vUv);
      vec2 caOff = dUv * (d2 * 0.0032);
      float r = texture2D(tScene, vUv - caOff).r;
      float b = texture2D(tScene, vUv + caOff).b;
      float caBlend = smoothstep(0.02, 0.22, d2);
      vec3 c = vec3(mix(baseC.r, r, caBlend), baseC.g, mix(baseC.b, b, caBlend));

      // Direct-light-aware SSAO modulation: applies crisp grounding contact shadows
      // in ambient/crevice areas while protecting bright directional sunlight & bloom
      if (uSsaoEnabled > 0.5) {
        float ao = texture2D(tAO, vUv).r;
        if (uDebugMode > 0.5) {
          gl_FragColor = vec4(srgb(vec3(ao)), 1.0);
          return;
        }
        float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float protect = smoothstep(0.26, 1.10, luma) * uDirectProtect;
        float effAO = mix(ao, 1.0, protect);
        // Subtle cool-neutral shadow tint keeps contact shadows grounded instead of muddy
        vec3 aoTint = mix(vec3(0.93, 0.96, 1.0), vec3(1.0), effAO);
        c *= effAO * aoTint;
      }

      // soft luminous bloom glow (added after SSAO so emissives/lights never darken)
      vec3 bloom = texture2D(tBloom, vUv).rgb;
      c += bloom * bloomAmt;

      // Subtle Mie forward-scatter aerial haze reusing the scene depth buffer
      if (uHasDepth > 0.5) {
        float dRaw = texture2D(tDepth, vUv).x;
        if (dRaw < 0.9994) {
          vec4 vp = uInvProj * vec4(vUv * 2.0 - 1.0, dRaw * 2.0 - 1.0, 1.0);
          vp /= vp.w;
          float dist = length(vp.xyz);
          vec3 wDir = normalize(uCamToWorld * normalize(vp.xyz));
          float fd = uFogDensity * dist;
          float fogF = 1.0 - exp(-fd * fd);
          float mie = pow(max(dot(wDir, normalize(uSunDir)), 0.0), 8.0) * fogF * uMieAmt;
          c += uSunCol * mie;
        }
      }

      // Live exposure + ACESFilmic tone mapping (Narkowicz approximation)
      c = max(c * uExposure, vec3(0.0));
      c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);

      // gentle saturation grade
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, satAmt);

      // soft cinematic vignette
      c *= 1.0 - vignetteAmt * smoothstep(0.36, 0.86, sqrt(d2) * 1.414);
      gl_FragColor = vec4(srgb(max(c, vec3(0.0))), 1.0);
    }`, {
    tScene: { value: sceneRT.texture },
    tBloom: { value: bloomA.texture },
    tAO: { value: ssaoA.texture },
    tDepth: { value: sceneRT.depthTexture || null },
    uHasDepth: { value: (hasDepthTex && !!sceneRT.depthTexture) ? 1.0 : 0.0 },
    uTexelSize: { value: new THREE.Vector2(1 / w, 1 / h) },
    uInvProj: { value: new THREE.Matrix4() },
    uCamToWorld: { value: new THREE.Matrix3() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.6, 0.5) },
    uSunCol: { value: new THREE.Color(0xffe6bd) },
    uFogDensity: { value: 0.00105 },
    uMieAmt: { value: 0.22 },
    uExposure: { value: 0.72 },
    uSsaoEnabled: { value: (hasDepthTex && SSAO_CONFIG.enabled) ? 1.0 : 0.0 },
    uDirectProtect: { value: SSAO_CONFIG.directLightProtect },
    uDebugMode: { value: SSAO_CONFIG.debugMode },
    bloomAmt: { value: 0.28 },
    vignetteAmt: { value: 0.18 },
    satAmt: { value: 1.05 },
  });

  const ssaoMesh = new THREE.Mesh(quadGeo, ssaoMat);
  const ssaoBlurMesh = new THREE.Mesh(quadGeo, ssaoBlurMat);
  const brightMesh = new THREE.Mesh(quadGeo, brightMat);
  const blurMesh = new THREE.Mesh(quadGeo, blurMat);
  const compMesh = new THREE.Mesh(quadGeo, compMat);
  ssaoMesh.frustumCulled = ssaoBlurMesh.frustumCulled = brightMesh.frustumCulled = blurMesh.frustumCulled = compMesh.frustumCulled = false;

  _fx = {
    sceneRT, ssaoA, ssaoB, bloomA, bloomB, fsScene, fsCam,
    ssaoMesh, ssaoBlurMesh, brightMesh, blurMesh, compMesh,
    ssaoMat, ssaoBlurMat, blurMat, compMat,
    ssaoSupported: hasDepthTex && !!sceneRT.depthTexture,
    setSize(w2, h2) {
      const curPr = renderer.getPixelRatio();
      const W = Math.max(2, Math.floor(w2 * curPr)), H = Math.max(2, Math.floor(h2 * curPr));
      sceneRT.setSize(W, H);
      const sW = Math.max(2, W >> 1), sH = Math.max(2, H >> 1);
      ssaoA.setSize(sW, sH);
      ssaoB.setSize(sW, sH);
      ssaoMat.uniforms.uDepthTexel.value.set(1 / W, 1 / H);
      compMat.uniforms.uTexelSize.value.set(1 / W, 1 / H);
      const bW = Math.max(2, W >> 2), bH = Math.max(2, H >> 2);
      bloomA.setSize(bW, bH);
      bloomB.setSize(bW, bH);
    },
  };
  ssaoMesh.visible = ssaoBlurMesh.visible = brightMesh.visible = blurMesh.visible = compMesh.visible = false;
  fsScene.add(ssaoMesh, ssaoBlurMesh, brightMesh, blurMesh, compMesh);

  window.addEventListener('resize', () => _fx && _fx.setSize(window.innerWidth, window.innerHeight));

  // multi-pass rendering breaks renderer.info auto-reset — accumulate
  // across all passes per frame instead (dc gains ~7 fullscreen draws)
  renderer.info.autoReset = false;
}

// Dedicated second-pass FPS viewmodel renderer (layer 1, near=0.01, far=10).
// Draws hands + held sidearm after clearing depth so they are NEVER sliced by
// camera.near=0.35 or clipped inside world walls, while keeping exact scene lights & IBL.
function _renderViewmodelPass(r) {
  if (typeof vmGroup === 'undefined' || !vmGroup || !vmGroup.visible) return;
  if (typeof camera === 'undefined' || !camera || typeof scene === 'undefined' || !scene) return;

  if (typeof sunLight !== 'undefined' && sunLight && sunLight.layers) sunLight.layers.enable(1);
  if (typeof hemiLight !== 'undefined' && hemiLight && hemiLight.layers) hemiLight.layers.enable(1);
  if (typeof LAMP_POOL !== 'undefined' && Array.isArray(LAMP_POOL)) {
    for (let i = 0; i < LAMP_POOL.length; i++) {
      if (LAMP_POOL[i] && LAMP_POOL[i].layers) LAMP_POOL[i].layers.enable(1);
    }
  }

  const prevNear = camera.near;
  const prevFar = camera.far;
  const prevAutoClear = r.autoClear;
  const prevFog = scene.fog;
  const prevBg = scene.background;

  r.setRenderTarget(null);
  r.autoClear = false;
  r.clearDepth();
  scene.fog = null;
  scene.background = null;
  camera.layers.set(1);
  camera.near = 0.01;
  camera.far = 10.0;
  camera.updateProjectionMatrix();

  r.render(scene, camera);

  scene.fog = prevFog;
  scene.background = prevBg;
  camera.layers.set(0);
  camera.near = prevNear;
  camera.far = prevFar;
  camera.updateProjectionMatrix();
  r.autoClear = prevAutoClear;
}

// one frame through the pipeline — replaces bare renderer.render()
// Per-pass ms lands in TK_PROF as pxScene/pxSSAO/pxBright/pxBlur/pxComp when
// ?prof is on, so a render-side spike can be attributed to a pass.
function renderFrame() {
  const mark = (k, t0) => {
    const dt = performance.now() - t0;
    if (typeof profSubMark === 'function') profSubMark(k, dt);
    else if (typeof TK_PROF !== 'undefined' && TK_PROF) TK_PROF[k] = (TK_PROF[k] || 0) + dt;
  };

  // Pre-render camera transform validation guard: prevents viewport blowout on NaN/Infinity
  if (camera) {
    const cp = camera.position, cq = camera.quaternion;
    const validCam = Number.isFinite(cp.x) && Number.isFinite(cp.y) && Number.isFinite(cp.z) &&
                     Number.isFinite(cq.x) && Number.isFinite(cq.y) && Number.isFinite(cq.z) && Number.isFinite(cq.w) &&
                     !(cq.x === 0 && cq.y === 0 && cq.z === 0 && cq.w === 0);
    if (!validCam) {
      if (camera._lastValidPos && camera._lastValidQuat) {
        camera.position.copy(camera._lastValidPos);
        camera.quaternion.copy(camera._lastValidQuat);
      }
    } else {
      if (!camera._lastValidPos) camera._lastValidPos = camera.position.clone();
      else camera._lastValidPos.copy(camera.position);
      if (!camera._lastValidQuat) camera._lastValidQuat = camera.quaternion.clone();
      else camera._lastValidQuat.copy(camera.quaternion);
    }
  }

  // Throttled shadow-map cadence — updates directional shadows every N frames
  // (1 = High, 2 = Medium, 3 = Low), cutting shadow pass GPU load in half.
  if (renderer && renderer.shadowMap && renderer.shadowMap.enabled && !renderer.shadowMap.autoUpdate) {
    const skip = (typeof gfxPreset === 'function') ? (gfxPreset().shadowSkip || 1) : 1;
    if ((_shadowFrame++ % skip) === 0) renderer.shadowMap.needsUpdate = true;
  }
  if (!_fx || !_fxEnabled) {
    renderer.info.reset();
    const t0 = performance.now();
    camera.layers.set(0);
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    _renderViewmodelPass(renderer);
    mark('pxScene', t0);
    return;
  }
  renderer.info.reset();
  const r = renderer;
  let t0 = performance.now();
  camera.layers.set(0);
  r.setRenderTarget(_fx.sceneRT);
  r.render(scene, camera);
  mark('pxScene', t0);

  const fs = _fx.fsScene, cam = _fx.fsCam;
  const runSSAO = _fx.ssaoSupported && SSAO_CONFIG.enabled;

  // --- SSAO + Depth-Aware Bilateral Blur (half-res) ---
  if (runSSAO) {
    const su = _fx.ssaoMat.uniforms;
    su.uProj.value.copy(camera.projectionMatrix);
    su.uInvProj.value.copy(camera.projectionMatrixInverse || _ssaoInvProj.copy(camera.projectionMatrix).invert());
    su.uContactRadius.value = SSAO_CONFIG.contactRadius;
    su.uStructRadius.value = SSAO_CONFIG.structRadius;
    su.uContactIntensity.value = SSAO_CONFIG.contactIntensity;
    su.uStructIntensity.value = SSAO_CONFIG.structIntensity;
    su.uPower.value = SSAO_CONFIG.power;
    su.uBiasAngle.value = SSAO_CONFIG.biasAngle;
    su.uFadeStart.value = SSAO_CONFIG.fadeStart;
    su.uFadeEnd.value = SSAO_CONFIG.fadeEnd;

    t0 = performance.now();
    _fx.ssaoMesh.visible = true;
    _fx.ssaoBlurMesh.visible = _fx.brightMesh.visible = _fx.blurMesh.visible = _fx.compMesh.visible = false;
    r.setRenderTarget(_fx.ssaoA);
    r.render(fs, cam);

    // Bilateral blur H: ssaoA -> ssaoB, V: ssaoB -> ssaoA
    const bu = _fx.ssaoBlurMat.uniforms;
    bu.uNear.value = camera.near;
    bu.uFar.value = camera.far;
    bu.uSharpness.value = SSAO_CONFIG.bilateralSharpness;
    _fx.ssaoMesh.visible = false;
    _fx.ssaoBlurMesh.visible = true;

    bu.tAO.value = _fx.ssaoA.texture;
    bu.uDir.value.set(1 / _fx.ssaoA.width, 0);
    r.setRenderTarget(_fx.ssaoB);
    r.render(fs, cam);

    bu.tAO.value = _fx.ssaoB.texture;
    bu.uDir.value.set(0, 1 / _fx.ssaoA.height);
    r.setRenderTarget(_fx.ssaoA);
    r.render(fs, cam);
    mark('pxSSAO', t0);
  }

  // --- Bloom Brightpass -> bloomA (quarter-res) ---
  _fx.ssaoMesh.visible = _fx.ssaoBlurMesh.visible = _fx.blurMesh.visible = _fx.compMesh.visible = false;
  _fx.brightMesh.visible = true;
  t0 = performance.now();
  r.setRenderTarget(_fx.bloomA);
  r.render(fs, cam);
  mark('pxBright', t0);

  // --- Bloom Blur H: A -> B, V: B -> A ---
  _fx.brightMesh.visible = false;
  _fx.blurMesh.visible = true;
  _fx.blurMat.uniforms.tSrc.value = _fx.bloomA.texture;
  _fx.blurMat.uniforms.dir.value.set(1 / _fx.bloomA.width, 0);
  t0 = performance.now();
  r.setRenderTarget(_fx.bloomB);
  r.render(fs, cam);
  _fx.blurMat.uniforms.tSrc.value = _fx.bloomB.texture;
  _fx.blurMat.uniforms.dir.value.set(0, 1 / _fx.bloomA.height);
  r.setRenderTarget(_fx.bloomA);
  r.render(fs, cam);
  mark('pxBlur', t0);

  // --- Composite -> screen ---
  const cu = _fx.compMat.uniforms;
  cu.uSsaoEnabled.value = runSSAO ? 1.0 : 0.0;
  cu.uDirectProtect.value = SSAO_CONFIG.directLightProtect;
  cu.uDebugMode.value = SSAO_CONFIG.debugMode;
  cu.uExposure.value = (renderer && renderer.toneMappingExposure != null) ? renderer.toneMappingExposure : 0.72;
  cu.uInvProj.value.copy(camera.projectionMatrixInverse || _ssaoInvProj.copy(camera.projectionMatrix).invert());
  cu.uCamToWorld.value.setFromMatrix4(camera.matrixWorld);
  cu.uFogDensity.value = (scene && scene.fog && scene.fog.density != null) ? scene.fog.density : 0.00105;
  if (typeof skyMat !== 'undefined' && skyMat && skyMat.uniforms) {
    if (skyMat.uniforms.uSunDir) cu.uSunDir.value.copy(skyMat.uniforms.uSunDir.value);
    if (skyMat.uniforms.uSunCol) cu.uSunCol.value.copy(skyMat.uniforms.uSunCol.value);
    const sg = skyMat.uniforms.uSunGlow ? skyMat.uniforms.uSunGlow.value : 0.5;
    const ov = skyMat.uniforms.uOver ? skyMat.uniforms.uOver.value : 0.0;
    cu.uMieAmt.value = 0.24 * sg * (1.0 - ov * 0.75);
  }
  _fx.blurMesh.visible = false;
  _fx.compMesh.visible = true;
  t0 = performance.now();
  r.setRenderTarget(null);
  r.render(fs, cam);
  _renderViewmodelPass(r);
  mark('pxComp', t0);
}

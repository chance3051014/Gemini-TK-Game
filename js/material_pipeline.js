// ============================================================
// material_pipeline.js — Automated asset & material pipeline.
//
// Distinguishes between character meshes (skinned rigs, character
// GLBs, charMat uniforms) and world props / world primitives:
//   • Characters: strictly UNTOUCHED (no shader injection, no
//     normal/texture/PBR mutation).
//   • World props & primitives:
//       1. Unified PBR calibration (consistent roughness, metalness,
//          subtle normal scale, and live day/night envMapIntensity
//          sync matching buildings and characters).
//       2. Seamless 3-axis triplanar PBR shader with Whiteout normal
//          mapping and procedural subtle normal-map synthesis.
//       3. Physical crevice depth via procedural tileable cavity AO
//          (surfaceAOTexture), underside hemisphere occlusion, and
//          seamless ground-contact base harmony (no stains/tracks).
//   • Terrain & far shell:
//       World-space triplanar PBR shader with slope-blended subtle
//       normal maps and crevice AO matching prop bases seamlessly.
//
// Hooks THREE.GLTFLoader.prototype.load once so every loaded
// model automatically passes through the classifier.
// ============================================================

const MAT_PIPELINE_STATS = {
  charactersSkipped: 0,
  worldPropsFull: 0,
  worldPropsDetail: 0,
  primitivesUpgraded: 0,
  excludedSkipped: 0,
  assetsProcessed: 0,
  pbrCalibrated: 0,
  terrainUpgraded: 0,
};

// Live-synced material registry & shared uniforms driven by lighting.js so
// GLTF props, primitives, buildings, and terrain respond identically to sky/IBL.
const MAT_PIPELINE_SYNC_MATS = new Set();
let MAT_PIPELINE_SYNC_VER = 0;
const MAT_PIPELINE_SHARED_UNIFORMS = {
  uGroundBounceColor: { value: (typeof THREE !== 'undefined' && THREE.Color) ? new THREE.Color(0x3f4c34) : { r: 0.25, g: 0.30, b: 0.20 } },
  uGroundRoughness: { value: 0.92 },
};

// Unified PBR surface profiles calibrated to match buildings & characters under
// the PMREM + sun/hemisphere rig. Prevents plastic/wet sheen on matte scans and
// dark chrome blowouts on metallic props.
const PBR_SURFACE_PROFILES = {
  stone:    { roughMin: 0.80, roughMax: 0.96, roughDefault: 0.89, metalMin: 0.0,  metalMax: 0.04, metalDefault: 0.02, normalScale: 0.72, detailStrength: 0.28, aoStrength: 0.42, envScale: 0.96 },
  concrete: { roughMin: 0.82, roughMax: 0.96, roughDefault: 0.90, metalMin: 0.0,  metalMax: 0.04, metalDefault: 0.02, normalScale: 0.68, detailStrength: 0.26, aoStrength: 0.40, envScale: 0.96 },
  brick:    { roughMin: 0.80, roughMax: 0.95, roughDefault: 0.88, metalMin: 0.0,  metalMax: 0.04, metalDefault: 0.02, normalScale: 0.80, detailStrength: 0.30, aoStrength: 0.46, envScale: 0.96 },
  rock:     { roughMin: 0.84, roughMax: 0.96, roughDefault: 0.91, metalMin: 0.0,  metalMax: 0.04, metalDefault: 0.02, normalScale: 0.74, detailStrength: 0.32, aoStrength: 0.48, envScale: 0.92 },
  wood:     { roughMin: 0.76, roughMax: 0.94, roughDefault: 0.86, metalMin: 0.0,  metalMax: 0.04, metalDefault: 0.02, normalScale: 0.64, detailStrength: 0.28, aoStrength: 0.44, envScale: 0.95 },
  bark:     { roughMin: 0.82, roughMax: 0.96, roughDefault: 0.90, metalMin: 0.0,  metalMax: 0.03, metalDefault: 0.01, normalScale: 0.70, detailStrength: 0.30, aoStrength: 0.48, envScale: 0.92 },
  dirt:     { roughMin: 0.88, roughMax: 0.97, roughDefault: 0.92, metalMin: 0.0,  metalMax: 0.02, metalDefault: 0.0,  normalScale: 0.56, detailStrength: 0.24, aoStrength: 0.38, envScale: 0.90 },
  foliage:  { roughMin: 0.86, roughMax: 0.96, roughDefault: 0.92, metalMin: 0.0,  metalMax: 0.02, metalDefault: 0.0,  normalScale: 0.42, detailStrength: 0.18, aoStrength: 0.36, envScale: 0.88 },
  cloth:    { roughMin: 0.85, roughMax: 0.97, roughDefault: 0.91, metalMin: 0.0,  metalMax: 0.02, metalDefault: 0.01, normalScale: 0.46, detailStrength: 0.20, aoStrength: 0.36, envScale: 0.90 },
  rust:     { roughMin: 0.56, roughMax: 0.84, roughDefault: 0.70, metalMin: 0.22, metalMax: 0.48, metalDefault: 0.36, normalScale: 0.68, detailStrength: 0.28, aoStrength: 0.44, envScale: 1.00 },
  metal:    { roughMin: 0.38, roughMax: 0.68, roughDefault: 0.50, metalMin: 0.35, metalMax: 0.72, metalDefault: 0.55, normalScale: 0.44, detailStrength: 0.20, aoStrength: 0.38, envScale: 1.05 },
  paint:    { roughMin: 0.32, roughMax: 0.58, roughDefault: 0.42, metalMin: 0.16, metalMax: 0.40, metalDefault: 0.26, normalScale: 0.32, detailStrength: 0.16, aoStrength: 0.34, envScale: 1.08 },
};

const _CHAR_URL_RE = /(?:^|\/)characters?(?:\/|$)/i;
const _VEHICLE_URL_RE = /(?:^|\/)vehicles?(?:\/|$)/i;
const _EXCLUDED_MAT_RE = /glass|window|windshield|water|ember|fire|flame|coal|flower|leaf|leaves|foliage|grass|stripe|marking|terrain|farshell|wire|chainlink|fence_alpha|headlight|taillight|brake|lamp|lens|glow|screen|hud/i;
const _TILING_PROP_RE = /boulder|rock|stone|bark|concrete|brick|rubble|debris|cliff|slab|pillar|monolith|stump|log|paver|wall|curb|ground|dirt|asphalt|cinder|block/i;

function _resolveSurfaceKind(hint) {
  const k = String(hint || 'stone').toLowerCase();
  if (PBR_SURFACE_PROFILES[k]) return k;
  if (/bark|trunk|stump|log/.test(k)) return 'bark';
  if (/wood|crate|plank|bench|table|pallet|door|floor/.test(k)) return 'wood';
  if (/brick/.test(k)) return 'brick';
  if (/concrete|cement|curb|paver|sidewalk/.test(k)) return 'concrete';
  if (/rust|barrel/.test(k)) return 'rust';
  if (/metal|iron|steel|hydrant|bin|tool|tank|can|manhole|pole|kiosk/.test(k)) return 'metal';
  if (/car|suv|truck|sedan|van|dumpster|paint/.test(k)) return 'paint';
  if (/rock|boulder|cliff|asphalt/.test(k)) return 'rock';
  if (/dirt|soil|ground|sand|mud/.test(k)) return 'dirt';
  if (/bush|shrub|leaf|leaves|foliage|hedge|grass/.test(k)) return 'foliage';
  if (/cloth|bag|tent|canvas|awning/.test(k)) return 'cloth';
  return 'stone';
}

function _texKindForSurface(kind) {
  if (kind === 'bark') return 'wood';
  if (kind === 'concrete' || kind === 'brick') return 'stone';
  if (kind === 'foliage') return 'dirt';
  if (kind === 'paint') return 'metal';
  return kind || 'stone';
}

// ---------- Shared Seamless Heightfield, Subtle Normal Map & Crevice AO ----------
const _surfHeightCache = {};
const _surfNormCache = {};
const _surfAOCache = {};

function _surfaceHeightField(kind, S) {
  const k = kind || 'stone';
  const cacheKey = k + '_' + S;
  if (_surfHeightCache[cacheKey]) return _surfHeightCache[cacheKey];
  const texKind = _texKindForSurface(k);
  const srcTex = (typeof surfaceTexture === 'function') ? surfaceTexture(texKind) : null;
  const srcCanvas = srcTex && srcTex.image;

  const hBuf = new Float32Array(S * S);
  if (srcCanvas && typeof srcCanvas.getContext === 'function') {
    const sCtx = srcCanvas.getContext('2d');
    const sw = srcCanvas.width || S, sh = srcCanvas.height || S;
    const sData = sCtx.getImageData(0, 0, sw, sh).data;
    for (let y = 0; y < S; y++) {
      const sy = (y * sh / S) | 0;
      for (let x = 0; x < S; x++) {
        const sx = (x * sw / S) | 0;
        hBuf[y * S + x] = sData[(sy * sw + sx) * 4] / 255;
      }
    }
  } else {
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const n = (typeof fbm === 'function') ? fbm((x / S) * 6, (y / S) * 6, 3) : 0.5;
        hBuf[y * S + x] = n;
      }
    }
  }
  _surfHeightCache[cacheKey] = hBuf;
  return hBuf;
}

function _mpPipeMaxAniso() {
  if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
    return Math.min(4, renderer.capabilities.getMaxAnisotropy() || 4);
  }
  return 4;
}

// Generates a seamless subtle Sobel tangent-space normal map from surfaceTexture(kind)
// so every world prop and terrain surface gets clean micro-relief without noisy artifacts.
function surfaceNormalTexture(kind) {
  const k = _resolveSurfaceKind(kind);
  if (_surfNormCache[k]) return _surfNormCache[k];
  if (typeof document === 'undefined') return null;

  const S = 512;
  const hBuf = _surfaceHeightField(k, S);

  // Subtle per-surface relief strength (enhances geometric depth cleanly)
  const strength = {
    rock: 2.55, stone: 2.05, concrete: 1.90, brick: 2.25,
    wood: 1.95, bark: 2.30, rust: 2.25, dirt: 1.75,
    foliage: 1.35, cloth: 1.15, metal: 1.00, paint: 0.78,
  }[k] || 1.95;

  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const out = ctx.createImageData(S, S);
  const d = out.data;

  for (let y = 0; y < S; y++) {
    const ym = (y - 1 + S) & (S - 1);
    const yp = (y + 1) & (S - 1);
    for (let x = 0; x < S; x++) {
      const xm = (x - 1 + S) & (S - 1);
      const xp = (x + 1) & (S - 1);
      // 3x3 Sobel filter with seamless wrap
      const tl = hBuf[ym * S + xm], t = hBuf[ym * S + x], tr = hBuf[ym * S + xp];
      const l  = hBuf[y  * S + xm],                       r  = hBuf[y  * S + xp];
      const bl = hBuf[yp * S + xm], b = hBuf[yp * S + x], br = hBuf[yp * S + xp];
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      // OpenGL tangent-space normal (+X right, +Y up, +Z out)
      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1.0;
      const inv = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      const idx = (y * S + x) * 4;
      d[idx]     = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = _mpPipeMaxAniso();
  tex.needsUpdate = true;
  _surfNormCache[k] = tex;
  return tex;
}

// Generates a seamless tileable cavity Ambient Occlusion map from the same
// heightfield: recessed grooves/pits darken softly while ridges stay 1.0.
// Adds tactile crevice depth without painting artificial stains or tracks.
function surfaceAOTexture(kind) {
  const k = _resolveSurfaceKind(kind);
  if (_surfAOCache[k]) return _surfAOCache[k];
  if (typeof document === 'undefined') return null;

  const S = 512;
  const hBuf = _surfaceHeightField(k, S);
  const gain = {
    rock: 2.35, stone: 2.05, concrete: 1.85, brick: 2.20,
    wood: 2.15, bark: 2.40, rust: 2.10, dirt: 1.75,
    foliage: 1.65, cloth: 1.45, metal: 1.35, paint: 1.10,
  }[k] || 1.95;

  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const out = ctx.createImageData(S, S);
  const d = out.data;

  for (let y = 0; y < S; y++) {
    const ym1 = (y - 1 + S) & (S - 1), yp1 = (y + 1) & (S - 1);
    const ym3 = (y - 3 + S) & (S - 1), yp3 = (y + 3) & (S - 1);
    for (let x = 0; x < S; x++) {
      const xm1 = (x - 1 + S) & (S - 1), xp1 = (x + 1) & (S - 1);
      const xm3 = (x - 3 + S) & (S - 1), xp3 = (x + 3) & (S - 1);
      const h0 = hBuf[y * S + x];
      // Multi-radius seamless ring average — pure geometric concavity
      const ring1 = (hBuf[ym1 * S + x] + hBuf[yp1 * S + x] + hBuf[y * S + xm1] + hBuf[y * S + xp1]) * 0.25;
      const ring3 = (hBuf[ym3 * S + x] + hBuf[yp3 * S + x] + hBuf[y * S + xm3] + hBuf[y * S + xp3]) * 0.25;
      const cavity = Math.max(0, (ring1 * 0.45 + ring3 * 0.55) - h0);
      const ao = Math.max(0.54, Math.min(1.0, 1.0 - cavity * gain));
      const q = Math.round(ao * 255);
      const idx = (y * S + x) * 4;
      d[idx] = d[idx + 1] = d[idx + 2] = q;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = _mpPipeMaxAniso();
  tex.needsUpdate = true;
  _surfAOCache[k] = tex;
  return tex;
}

// ---------- Asset & Material Classifier ----------

function classifyAssetRoot(root, urlHint, animations) {
  const url = String(urlHint || '');
  if (_CHAR_URL_RE.test(url)) return 'character';
  if (root && root.userData && (root.userData.assetClass === 'character' || root.userData.isCharacter)) {
    return 'character';
  }
  let hasSkinned = false;
  if (root && typeof root.traverse === 'function') {
    root.traverse(o => {
      if (hasSkinned) return;
      if (o.isSkinnedMesh || o.skeleton ||
          (o.userData && (o.userData.assetClass === 'character' || o.userData.isCharacter || o.userData.enemy || o.userData.npc))) {
        hasSkinned = true;
      }
    });
  }
  if (hasSkinned) return 'character';
  if (_VEHICLE_URL_RE.test(url)) return 'vehicle';
  return 'world_prop';
}

function isCharacterMeshOrMat(mesh, mat, urlHint) {
  if (urlHint && _CHAR_URL_RE.test(String(urlHint))) return true;
  if (mat && (mat.skinning || (mat.userData && (mat.userData.assetClass === 'character' || mat.userData.isCharacter)))) {
    return true;
  }
  if (mesh) {
    if (mesh.isSkinnedMesh || mesh.skeleton) return true;
    if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) return true;
    let p = mesh;
    while (p) {
      if (p.userData && (p.userData.assetClass === 'character' || p.userData.isCharacter || p.userData.enemy || p.userData.npc)) {
        return true;
      }
      p = p.parent;
    }
  }
  return false;
}

function isExcludedMaterial(mat, meshName) {
  if (!mat) return true;
  if (!mat.isMeshStandardMaterial && !mat.isMeshPhysicalMaterial) return true;
  if (mat.transparent || mat.alphaTest > 0 || mat.alphaMap) return true;
  if (mat.userData && (mat.userData.noTriplanar || mat.userData.triplanarApplied)) return true;
  if (mat.emissiveIntensity > 0.25 && mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.15) {
    return true;
  }
  const tag = ((mat.name || '') + ' ' + ((mat.userData && mat.userData.matKey) || '') + ' ' + (meshName || '')).toLowerCase();
  if (_EXCLUDED_MAT_RE.test(tag)) return true;
  // Mirror-like glass/chrome exclusions
  if (mat.roughness < 0.22 && mat.metalness > 0.55) return true;
  return false;
}

// ---------- Global Prop PBR Calibration ----------
// Unifies roughness, metalness, normalScale, and live envMapIntensity tracking
// across all world props & primitives so they react to sunlight and PMREM IBL
// identically to buildings and characters. Strictly skips characters.
function materialPipelineCalibratePBR(material, kindHint, opts) {
  if (!material || (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial)) return material;
  opts = opts || {};
  if (isCharacterMeshOrMat(opts.mesh || null, material, opts.url)) return material;

  const kind = _resolveSurfaceKind(kindHint || (material.userData && material.userData.pbrKind));
  const profile = PBR_SURFACE_PROFILES[kind] || PBR_SURFACE_PROFILES.stone;

  // Roughness calibration: clamp unmapped values into the surface's physical band;
  // mapped materials stay in-range via the shader's uPbrRoughRange clamp.
  const curR = (typeof material.roughness === 'number' && isFinite(material.roughness)) ? material.roughness : profile.roughDefault;
  if (material.roughnessMap) {
    material.roughness = Math.max(Math.max(0.78, profile.roughMin), Math.min(1.0, curR));
  } else {
    material.roughness = Math.max(profile.roughMin, Math.min(profile.roughMax, curR));
  }

  // Metalness calibration: prevents dielectric scans from picking up metallic tint
  // and keeps metallic props balanced under the low-contrast outdoor PMREM.
  const curM = (typeof material.metalness === 'number' && isFinite(material.metalness)) ? material.metalness : profile.metalDefault;
  if (material.metalnessMap) {
    material.metalness = Math.min(profile.metalMax, Math.max(0.0, curM));
  } else {
    material.metalness = Math.max(profile.metalMin, Math.min(profile.metalMax, curM));
  }

  // Subtle normalScale calibration (unless caller explicitly preserves a hero value)
  if (!opts.preserveNormalScale && material.normalMap) {
    const ns = profile.normalScale;
    if (!material.normalScale || !material.normalScale.isVector2) {
      material.normalScale = new THREE.Vector2(ns, ns);
    } else {
      const cap = Math.min(1.05, ns * 1.25);
      const floor = Math.max(0.28, ns * 0.72);
      const sx = Math.max(floor, Math.min(cap, Math.abs(material.normalScale.x) || ns));
      const sy = Math.max(floor, Math.min(cap, Math.abs(material.normalScale.y) || ns));
      material.normalScale.set(material.normalScale.x < 0 ? -sx : sx, material.normalScale.y < 0 ? -sy : sy);
    }
  }

  material.userData = material.userData || {};
  material.userData.pbrCalibrated = true;
  material.userData.pbrKind = kind;
  material.userData.pbrRoughRange = [profile.roughMin, profile.roughMax];
  material.userData.pbrEnvScale = opts.envScale != null ? opts.envScale : profile.envScale;
  material.userData.pbrAOStrength = opts.aoStrength != null ? opts.aoStrength : profile.aoStrength;

  if (typeof _lastEnvI === 'number' && _lastEnvI > 0) {
    material.envMapIntensity = Math.min(1.5, _lastEnvI * material.userData.pbrEnvScale);
  }

  if (!MAT_PIPELINE_SYNC_MATS.has(material)) {
    MAT_PIPELINE_SYNC_MATS.add(material);
    MAT_PIPELINE_SYNC_VER++;
    MAT_PIPELINE_STATS.pbrCalibrated++;
  }
  return material;
}

// Update base-grounding parameters on an already-upgraded material (e.g. after
// propGLBNormalize scales and centers a PolyHaven scan).
function materialPipelineSetBaseGrounding(material, baseMinY, baseBlendH) {
  if (!material || !material.userData) return;
  material.userData.triBaseMinY = isFinite(baseMinY) ? baseMinY : 0;
  material.userData.triBaseBlendH = isFinite(baseBlendH) ? Math.max(0, baseBlendH) : 0;
  const u = material.userData._triUniforms;
  if (u) {
    if (u.uBaseMinY) u.uBaseMinY.value = material.userData.triBaseMinY;
    if (u.uBaseBlendH) u.uBaseBlendH.value = material.userData.triBaseBlendH;
  }
}

// ---------- Triplanar PBR + Whiteout Normal + Crevice AO Shader Injector ----------
// Modes:
//   'full'   : 3-axis triplanar sampling for map, normalMap, roughnessMap,
//              metalnessMap, crevice AO + Whiteout normal blending + edge smoothing.
//   'detail' : Preserves authored UV albedo/roughness on UV-atlas props while
//              injecting object-space triplanar detail normal blending, crevice AO,
//              and unified PBR roughness/grounding harmony.
//
// Spaces:
//   'object'    : Scale-normalized local space (locked to dynamic/moving TK props).
//   'world'     : World space (for static merged architecture & ground elements).
//   'restWorld' : Building rest-pose world space via `attribute mat4 aRestMat`.

function materialPipelineApplyTriplanar(material, opts) {
  if (!material || (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial)) return material;
  if (material.userData && (material.userData.assetClass === 'character' || material.userData.isCharacter || material.userData.noTriplanar)) {
    return material;
  }
  if (material.userData && material.userData.triplanarApplied) return material;

  opts = opts || {};
  const kind = _resolveSurfaceKind(opts.kind || (material.userData && material.userData.pbrKind) || 'stone');
  const profile = PBR_SURFACE_PROFILES[kind] || PBR_SURFACE_PROFILES.stone;
  const mode = opts.mode === 'detail' ? 'detail' : 'full';
  const space = (opts.space === 'world' || opts.space === 'restWorld') ? opts.space : 'object';
  const scale = (opts.scale != null && isFinite(opts.scale)) ? opts.scale : (mode === 'detail' ? 1.8 : 0.65);
  const sharpness = (opts.sharpness != null && isFinite(opts.sharpness)) ? opts.sharpness : 3.5;
  const edgeSmooth = (opts.edgeSmooth != null && isFinite(opts.edgeSmooth)) ? opts.edgeSmooth : 0.22;
  const detailStrength = (opts.detailStrength != null && isFinite(opts.detailStrength)) ? opts.detailStrength : profile.detailStrength;
  const aoStrength = (opts.aoStrength != null && isFinite(opts.aoStrength)) ? opts.aoStrength : profile.aoStrength;

  // Ensure every sampled texture wraps seamlessly across triplanar tiles
  const ensureRepeat = (tex) => {
    if (!tex || !tex.isTexture) return;
    if (tex.wrapS !== THREE.RepeatWrapping || tex.wrapT !== THREE.RepeatWrapping) {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.needsUpdate = true;
    }
  };
  if (mode === 'full') {
    ensureRepeat(material.map);
    ensureRepeat(material.roughnessMap);
    ensureRepeat(material.metalnessMap);
  }
  // Inject a procedural tileable subtle normal map when missing
  if (!material.normalMap) {
    const nTex = surfaceNormalTexture(kind);
    if (nTex) {
      material.normalMap = nTex;
      if (!material.normalScale) material.normalScale = new THREE.Vector2(profile.normalScale, profile.normalScale);
    }
  }
  ensureRepeat(material.normalMap);

  // Calibrate unified PBR roughness, metalness, normalScale & envMapIntensity sync
  materialPipelineCalibratePBR(material, kind, opts);

  const detailNormalTex = (mode === 'detail') ? surfaceNormalTexture(kind) : null;
  ensureRepeat(detailNormalTex);
  const aoTex = surfaceAOTexture(kind);
  ensureRepeat(aoTex);

  const roughRange = material.userData.pbrRoughRange || [profile.roughMin, profile.roughMax];
  const baseMinY = (opts.baseMinY != null && isFinite(opts.baseMinY)) ? opts.baseMinY : (material.userData.triBaseMinY || 0.0);
  const baseBlendH = (opts.baseBlendH != null && isFinite(opts.baseBlendH)) ? Math.max(0, opts.baseBlendH) : (material.userData.triBaseBlendH || 0.0);

  const cacheKey = `triplanar_${mode}_${space}`;
  material.userData = material.userData || {};
  material.userData.assetClass = material.userData.assetClass || 'world_prop';
  material.userData.triplanarApplied = true;
  material.userData.triplanarMode = mode;
  material.userData.triplanarSpace = space;
  material.userData.triBaseMinY = baseMinY;
  material.userData.triBaseBlendH = baseBlendH;

  material.onBeforeCompile = (shader) => {
    const liveMinY = material.userData.triBaseMinY != null ? material.userData.triBaseMinY : baseMinY;
    const liveBlendH = material.userData.triBaseBlendH != null ? material.userData.triBaseBlendH : baseBlendH;
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uTriSharpness = { value: sharpness };
    shader.uniforms.uTriEdgeSmooth = { value: edgeSmooth };
    shader.uniforms.uTriAOStrength = { value: aoStrength };
    shader.uniforms.uTriAOMap = { value: aoTex || material.normalMap };
    shader.uniforms.uPbrRoughRange = { value: new THREE.Vector2(roughRange[0], roughRange[1]) };
    shader.uniforms.uBaseMinY = { value: liveMinY };
    shader.uniforms.uBaseBlendH = { value: liveBlendH };
    shader.uniforms.uGroundBounceColor = MAT_PIPELINE_SHARED_UNIFORMS.uGroundBounceColor;
    shader.uniforms.uGroundRoughness = MAT_PIPELINE_SHARED_UNIFORMS.uGroundRoughness;
    if (mode === 'detail') {
      shader.uniforms.uTriDetailStrength = { value: detailStrength };
      shader.uniforms.uTriDetailNormalMap = { value: detailNormalTex || material.normalMap };
    }
    material.userData._triUniforms = shader.uniforms;

    // ---- Vertex Shader Injection ----
    const needsAxes = (space !== 'world');
    const vertHeader = [
      space === 'restWorld' ? 'attribute mat4 aRestMat;' : '',
      'uniform float uBaseMinY;',
      'varying vec3 vTriPos;',
      'varying vec3 vTriNormal;',
      'varying vec3 vTriWorldNormal;',
      'varying float vTriBaseH;',
      needsAxes ? 'varying vec3 vTriAxisX;\nvarying vec3 vTriAxisY;\nvarying vec3 vTriAxisZ;' : '',
    ].filter(Boolean).join('\n') + '\n';

    let vertBody = '';
    if (space === 'restWorld') {
      vertBody = `
#ifdef USE_INSTANCING
  vTriPos = ( aRestMat * vec4( transformed, 1.0 ) ).xyz;
  vTriNormal = normalize( mat3( aRestMat ) * objectNormal );
  vTriWorldNormal = normalize( mat3( modelMatrix ) * ( mat3( instanceMatrix ) * objectNormal ) );
  vTriBaseH = 10.0;
  {
    mat3 mCur = mat3( modelViewMatrix ) * mat3( instanceMatrix );
    vec3 curX = normalize( mCur[0] );
    vec3 curY = normalize( mCur[1] );
    vec3 curZ = normalize( mCur[2] );
    vec3 rX = normalize( aRestMat[0].xyz );
    vec3 rY = normalize( aRestMat[1].xyz );
    vec3 rZ = normalize( aRestMat[2].xyz );
    vTriAxisX = curX * rX.x + curY * rY.x + curZ * rZ.x;
    vTriAxisY = curX * rX.y + curY * rY.y + curZ * rZ.y;
    vTriAxisZ = curX * rX.z + curY * rY.z + curZ * rZ.z;
  }
#else
  vTriPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
  vTriNormal = normalize( mat3( modelMatrix ) * objectNormal );
  vTriWorldNormal = vTriNormal;
  vTriBaseH = 10.0;
  {
    mat3 mV = mat3( viewMatrix );
    vTriAxisX = normalize( mV[0] );
    vTriAxisY = normalize( mV[1] );
    vTriAxisZ = normalize( mV[2] );
  }
#endif`;
    } else if (space === 'world') {
      vertBody = `
{
  vec4 triWPos = vec4( transformed, 1.0 );
  vec3 triWNorm = objectNormal;
  #ifdef USE_INSTANCING
    triWPos = instanceMatrix * triWPos;
    triWNorm = mat3( instanceMatrix ) * triWNorm;
  #endif
  vTriPos = ( modelMatrix * triWPos ).xyz;
  vTriNormal = normalize( mat3( modelMatrix ) * triWNorm );
  vTriWorldNormal = vTriNormal;
  vTriBaseH = 10.0;
}`;
    } else {
      // 'object': locked to rigid body (zero swimming on thrown/moving TK props)
      // while multiplying by object/instance scale for consistent meter density.
      vertBody = `
{
  #ifdef USE_INSTANCING
    vec3 triSc = vec3(
      length( instanceMatrix[0].xyz ),
      length( instanceMatrix[1].xyz ),
      length( instanceMatrix[2].xyz )
    );
    vTriPos = transformed * triSc;
    mat3 mO2V = mat3( modelViewMatrix ) * mat3( instanceMatrix );
    vTriWorldNormal = normalize( mat3( modelMatrix ) * ( mat3( instanceMatrix ) * objectNormal ) );
    vec3 _triUpW = normalize( mat3( modelMatrix ) * instanceMatrix[1].xyz );
    float _triScY = triSc.y * length( modelMatrix[1].xyz );
  #else
    vec3 triSc = vec3(
      length( modelMatrix[0].xyz ),
      length( modelMatrix[1].xyz ),
      length( modelMatrix[2].xyz )
    );
    vTriPos = transformed * triSc;
    mat3 mO2V = mat3( modelViewMatrix );
    vTriWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
    vec3 _triUpW = normalize( modelMatrix[1].xyz );
    float _triScY = triSc.y;
  #endif
  vTriNormal = normalize( objectNormal );
  vTriAxisX = normalize( mO2V[0] );
  vTriAxisY = normalize( mO2V[1] );
  vTriAxisZ = normalize( mO2V[2] );
  vTriBaseH = ( transformed.y - uBaseMinY ) * _triScY + ( 1.0 - smoothstep( 0.45, 0.85, _triUpW.y ) ) * 10.0;
}`;
    }

    shader.vertexShader = vertHeader + shader.vertexShader.replace(
      '#include <project_vertex>',
      vertBody + '\n#include <project_vertex>'
    );

    // ---- Fragment Shader Injection ----
    const fragHeader = [
      'uniform float uTriScale;',
      'uniform float uTriSharpness;',
      'uniform float uTriEdgeSmooth;',
      'uniform float uTriAOStrength;',
      'uniform sampler2D uTriAOMap;',
      'uniform vec2 uPbrRoughRange;',
      'uniform float uBaseBlendH;',
      'uniform vec3 uGroundBounceColor;',
      'uniform float uGroundRoughness;',
      mode === 'detail' ? 'uniform float uTriDetailStrength;\nuniform sampler2D uTriDetailNormalMap;' : '',
      'varying vec3 vTriPos;',
      'varying vec3 vTriNormal;',
      'varying vec3 vTriWorldNormal;',
      'varying float vTriBaseH;',
      needsAxes ? 'varying vec3 vTriAxisX;\nvarying vec3 vTriAxisY;\nvarying vec3 vTriAxisZ;' : '',
      `vec4 triSample2D( sampler2D tex, vec3 p, vec3 w ) {
  return texture2D( tex, p.zy ) * w.x + texture2D( tex, p.xz ) * w.y + texture2D( tex, p.xy ) * w.z;
}
vec3 triWhiteoutNormal( sampler2D nTex, vec3 p, vec3 nSpace, vec3 w, vec2 nScale ) {
  vec3 tnx = texture2D( nTex, p.zy ).xyz * 2.0 - 1.0;
  vec3 tny = texture2D( nTex, p.xz ).xyz * 2.0 - 1.0;
  vec3 tnz = texture2D( nTex, p.xy ).xyz * 2.0 - 1.0;
  tnx.xy *= nScale;
  tny.xy *= nScale;
  tnz.xy *= nScale;
  // Whiteout swizzle aligned to geometric normal nSpace in projection space
  vec3 nx = vec3( abs( tnx.z ) * nSpace.x, tnx.y + nSpace.y, tnx.x * sign( nSpace.x ) + nSpace.z );
  vec3 ny = vec3( tny.x + nSpace.x, abs( tny.z ) * nSpace.y, tny.y * sign( nSpace.y ) + nSpace.z );
  vec3 nz = vec3( tnz.x * sign( nSpace.z ) + nSpace.x, tnz.y + nSpace.y, abs( tnz.z ) * nSpace.z );
  return normalize( nx * w.x + ny * w.y + nz * w.z );
}`,
    ].filter(Boolean).join('\n') + '\n';

    let fs = fragHeader + shader.fragmentShader;

    // Precompute triplanar coordinates, weights, edge softness, and base-contact factor once
    const triSetup = `
vec3 _triN = normalize( vTriNormal );
vec3 _triWN = normalize( vTriWorldNormal );
vec3 _triP = vTriPos * uTriScale;
vec3 _triW = pow( max( abs( _triN ), vec3( 0.0001 ) ), vec3( uTriSharpness ) );
_triW /= ( _triW.x + _triW.y + _triW.z );
float _triEdgeBlend = clamp( ( 1.0 - max( _triW.x, max( _triW.y, _triW.z ) ) ) * 1.5, 0.0, 1.0 );
float _triBaseContact = uBaseBlendH > 0.001 ? ( 1.0 - smoothstep( 0.0, uBaseBlendH, max( vTriBaseH, 0.0 ) ) ) : 0.0;
`;

    if (mode === 'full') {
      // 1. Triplanar diffuse albedo
      fs = fs.replace(
        '#include <map_fragment>',
        triSetup + `
#ifdef USE_MAP
  vec4 sampledDiffuseColor = triSample2D( map, _triP, _triW );
  diffuseColor *= sampledDiffuseColor;
#endif`
      );

      // 2. Unified PBR triplanar roughness (bounded to profile + terrain base harmony)
      fs = fs.replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 texelRoughness = triSample2D( roughnessMap, _triP, _triW );
  roughnessFactor *= texelRoughness.g;
#endif
roughnessFactor = clamp( roughnessFactor + _triEdgeBlend * uTriEdgeSmooth * 0.12, uPbrRoughRange.x, uPbrRoughRange.y );
roughnessFactor = mix( roughnessFactor, max( roughnessFactor, uGroundRoughness ), _triBaseContact * 0.65 );`
      );

      // 3. Triplanar metalness map
      fs = fs.replace(
        '#include <metalnessmap_fragment>',
        `float metalnessFactor = metalness;
#ifdef USE_METALNESSMAP
  vec4 texelMetalness = triSample2D( metalnessMap, _triP, _triW );
  metalnessFactor *= texelMetalness.b;
#endif`
      );

      // 4. Whiteout triplanar normal mapping -> view space
      const toViewExpr = (space === 'world')
        ? 'normalize( ( viewMatrix * vec4( _triPerturbed, 0.0 ) ).xyz )'
        : 'normalize( vTriAxisX * _triPerturbed.x + vTriAxisY * _triPerturbed.y + vTriAxisZ * _triPerturbed.z )';

      fs = fs.replace(
        '#include <normal_fragment_maps>',
        `#ifdef TANGENTSPACE_NORMALMAP
{
  vec2 _triNScale = normalScale * ( 1.0 - _triEdgeBlend * uTriEdgeSmooth * 0.42 );
  vec3 _triPerturbed = triWhiteoutNormal( normalMap, _triP, _triN, _triW, _triNScale );
  vec3 _triViewN = ${toViewExpr};
  #ifdef DOUBLE_SIDED
    _triViewN *= faceDirection;
  #endif
  normal = normalize( mix( _triViewN, normal, _triEdgeBlend * uTriEdgeSmooth ) );
}
#elif defined( USE_BUMPMAP )
  normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
#endif`
      );
    } else {
      // 'detail' mode: preserve authored UV albedo/roughness/normal maps,
      // layer subtle triplanar detail normal blending & unified PBR roughness bounds.
      fs = fs.replace('#include <map_fragment>', triSetup + '\n#include <map_fragment>');
      fs = fs.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp( roughnessFactor + _triEdgeBlend * uTriEdgeSmooth * 0.10, uPbrRoughRange.x, uPbrRoughRange.y );
roughnessFactor = mix( roughnessFactor, max( roughnessFactor, uGroundRoughness ), _triBaseContact * 0.65 );`
      );
      const toViewDetail = (space === 'world')
        ? 'normalize( ( viewMatrix * vec4( _triDetN, 0.0 ) ).xyz )'
        : 'normalize( vTriAxisX * _triDetN.x + vTriAxisY * _triDetN.y + vTriAxisZ * _triDetN.z )';
      fs = fs.replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 _triDetN = triWhiteoutNormal( uTriDetailNormalMap, _triP, _triN, _triW, vec2( uTriDetailStrength ) );
  vec3 _triDetView = ${toViewDetail};
  #ifdef DOUBLE_SIDED
    _triDetView *= faceDirection;
  #endif
  float _detMix = clamp( uTriDetailStrength * 0.34 + _triEdgeBlend * uTriEdgeSmooth * 0.48, 0.0, 0.56 );
  normal = normalize( mix( normal, _triDetView, _detMix ) );
}`
      );
    }

    // 5. Physical Crevice Depth & Ground-Contact Ambient Occlusion (zero stains/tracks)
    fs = fs.replace(
      '#include <aomap_fragment>',
      `#include <aomap_fragment>
{
  float _triTexAO = triSample2D( uTriAOMap, _triP, _triW ).r;
  float _triCreviceAO = mix( 1.0, _triTexAO, uTriAOStrength );
  // Physical underside hemisphere occlusion for overhangs, ledges, and grounded bottoms
  float _triUnderAO = 1.0 - smoothstep( 0.12, -0.78, _triWN.y ) * 0.22;
  // Soft ground-contact occlusion at seated prop bases eliminates artificial bright seams
  float _triContactAO = 1.0 - _triBaseContact * 0.24 * smoothstep( -0.25, 0.65, _triWN.y );
  float _triTotalAO = clamp( _triCreviceAO * _triUnderAO * _triContactAO, 0.44, 1.0 );
  reflectedLight.indirectDiffuse *= _triTotalAO;
  // Subtle indirect ground-bounce light right at the contact seam for terrain harmony
  reflectedLight.indirectDiffuse += diffuseColor.rgb * uGroundBounceColor * ( _triBaseContact * 0.09 );
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float _triDotNV = saturate( dot( geometry.normal, geometry.viewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( _triDotNV, _triTotalAO, material.roughness );
  #endif
}`
    );

    shader.fragmentShader = fs;
  };

  material.customProgramCacheKey = () => cacheKey;
  material.needsUpdate = true;
  return material;
}

// ---------- Terrain World-Space Triplanar PBR Shader ----------
// Replaces stretched planar terrain bump-mapping with seamless world-space
// triplanar detail, slope-blended subtle dirt/rock Whiteout normals, crevice AO,
// and unified PBR roughness so terrain harmonizes cleanly with all prop bases.
function materialPipelineApplyTerrainTriplanar(material, opts) {
  if (!material || (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial)) return material;
  opts = opts || {};
  const hideDist = (opts.hideDist != null && isFinite(opts.hideDist)) ? opts.hideDist : 0.0;
  const macroScale = (opts.macroScale != null && isFinite(opts.macroScale)) ? opts.macroScale : 0.14;
  const microScale = (opts.microScale != null && isFinite(opts.microScale)) ? opts.microScale : 0.56;
  const sharpness = (opts.sharpness != null && isFinite(opts.sharpness)) ? opts.sharpness : 4.0;

  const dirtNorm = surfaceNormalTexture('dirt');
  const rockNorm = surfaceNormalTexture('rock');
  const dirtAO = surfaceAOTexture('dirt');
  const rockAO = surfaceAOTexture('rock');

  // Use clean triplanar normalMap instead of planar bumpMap derivatives
  material.bumpMap = null;
  material.bumpScale = 0;
  if (dirtNorm) {
    material.normalMap = dirtNorm;
    material.normalScale = new THREE.Vector2(0.56, 0.56);
  }
  material.roughness = 0.92;
  material.metalness = 0.0;
  if (material.map && material.map.isTexture) {
    material.map.wrapS = material.map.wrapT = THREE.RepeatWrapping;
    material.map.needsUpdate = true;
  }

  materialPipelineCalibratePBR(material, 'dirt', { preserveNormalScale: true, envScale: 0.90 });

  const cacheKey = hideDist > 0.5 ? 'terrain_triplanar_shell' : 'terrain_triplanar_chunk';
  material.userData = material.userData || {};
  material.userData.assetClass = 'terrain';
  material.userData.terrainTriplanarApplied = true;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTerrMacroScale = { value: macroScale };
    shader.uniforms.uTerrMicroScale = { value: microScale };
    shader.uniforms.uTerrSharpness = { value: sharpness };
    shader.uniforms.uTerrHideDist = { value: hideDist };
    shader.uniforms.uTerrRockNormal = { value: rockNorm || dirtNorm };
    shader.uniforms.uTerrDirtAO = { value: dirtAO || dirtNorm };
    shader.uniforms.uTerrRockAO = { value: rockAO || dirtAO || dirtNorm };
    material.userData._terrUniforms = shader.uniforms;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrPos;\nvarying vec3 vTerrNormal;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vTerrPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vTerrNormal = normalize( mat3( modelMatrix ) * objectNormal );`);

    const fragHeader = `
uniform float uTerrMacroScale;
uniform float uTerrMicroScale;
uniform float uTerrSharpness;
uniform float uTerrHideDist;
uniform sampler2D uTerrRockNormal;
uniform sampler2D uTerrDirtAO;
uniform sampler2D uTerrRockAO;
varying vec3 vTerrPos;
varying vec3 vTerrNormal;
vec4 terrTriSample2D( sampler2D tex, vec3 p, vec3 w ) {
  return texture2D( tex, p.zy ) * w.x + texture2D( tex, p.xz ) * w.y + texture2D( tex, p.xy ) * w.z;
}
vec3 terrTriWhiteout( sampler2D nTex, vec3 p, vec3 nSpace, vec3 w, vec2 nScale ) {
  vec3 tnx = texture2D( nTex, p.zy ).xyz * 2.0 - 1.0;
  vec3 tny = texture2D( nTex, p.xz ).xyz * 2.0 - 1.0;
  vec3 tnz = texture2D( nTex, p.xy ).xyz * 2.0 - 1.0;
  tnx.xy *= nScale;
  tny.xy *= nScale;
  tnz.xy *= nScale;
  vec3 nx = vec3( abs( tnx.z ) * nSpace.x, tnx.y + nSpace.y, tnx.x * sign( nSpace.x ) + nSpace.z );
  vec3 ny = vec3( tny.x + nSpace.x, abs( tny.z ) * nSpace.y, tny.y * sign( nSpace.y ) + nSpace.z );
  vec3 nz = vec3( tnz.x * sign( nSpace.z ) + nSpace.x, tnz.y + nSpace.y, abs( tnz.z ) * nSpace.z );
  return normalize( nx * w.x + ny * w.y + nz * w.z );
}
`;

    let fs = fragHeader + shader.fragmentShader;

    if (hideDist > 0.5) {
      fs = fs.replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
if ( distance( vTerrPos.xz, cameraPosition.xz ) < uTerrHideDist ) discard;`
      );
    }

    // 1. Dual-octave world-space triplanar detail albedo (eliminates planar tiling & cliff stretch)
    fs = fs.replace(
      '#include <map_fragment>',
      `vec3 _terrN = normalize( vTerrNormal );
vec3 _terrW = pow( max( abs( _terrN ), vec3( 0.0001 ) ), vec3( uTerrSharpness ) );
_terrW /= ( _terrW.x + _terrW.y + _terrW.z );
vec3 _terrPMacro = vTerrPos * uTerrMacroScale;
vec3 _terrPMicro = vTerrPos * uTerrMicroScale;
float _terrSlope = smoothstep( 0.88, 0.56, _terrN.y );
#ifdef USE_MAP
  vec4 _tMacro = terrTriSample2D( map, _terrPMacro, _terrW );
  vec4 _tMicro = terrTriSample2D( map, _terrPMicro, _terrW );
  vec4 sampledDiffuseColor = mix( _tMacro, _tMicro, 0.44 );
  diffuseColor *= sampledDiffuseColor;
#endif`
    );

    // 2. Unified matte-to-rock PBR roughness matching prop bases
    fs = fs.replace(
      '#include <roughnessmap_fragment>',
      `float roughnessFactor = mix( 0.93, 0.89, _terrSlope );`
    );

    // 3. Slope-blended world-space triplanar Whiteout normal mapping
    fs = fs.replace(
      '#include <normal_fragment_maps>',
      `#ifdef TANGENTSPACE_NORMALMAP
{
  vec3 _tDirtN = terrTriWhiteout( normalMap, _terrPMicro, _terrN, _terrW, normalScale );
  vec3 _tWorldN = _tDirtN;
  if ( _terrSlope > 0.02 ) {
    vec3 _tRockN = terrTriWhiteout( uTerrRockNormal, _terrPMicro * 0.92, _terrN, _terrW, vec2( 0.72, 0.72 ) );
    _tWorldN = normalize( mix( _tDirtN, _tRockN, _terrSlope ) );
  }
  normal = normalize( ( viewMatrix * vec4( _tWorldN, 0.0 ) ).xyz );
}
#endif`
    );

    // 4. Matching triplanar micro-crevice AO on terrain
    fs = fs.replace(
      '#include <aomap_fragment>',
      `#include <aomap_fragment>
{
  float _tDirtAO = terrTriSample2D( uTerrDirtAO, _terrPMicro, _terrW ).r;
  float _tAO = _tDirtAO;
  if ( _terrSlope > 0.02 ) {
    float _tRockAO = terrTriSample2D( uTerrRockAO, _terrPMicro * 0.92, _terrW ).r;
    _tAO = mix( _tDirtAO, _tRockAO, _terrSlope );
  }
  float _terrAO = clamp( mix( 1.0, _tAO, mix( 0.30, 0.44, _terrSlope ) ), 0.56, 1.0 );
  reflectedLight.indirectDiffuse *= _terrAO;
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float _tDotNV = saturate( dot( geometry.normal, geometry.viewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( _tDotNV, _terrAO, material.roughness );
  #endif
}`
    );

    shader.fragmentShader = fs;
  };

  material.customProgramCacheKey = () => cacheKey;
  material.needsUpdate = true;
  MAT_PIPELINE_STATS.terrainUpgraded++;
  return material;
}

// ---------- High-Level Pipeline Entry Points ----------

// Called by world.js surfMat() and phSurfMat() for procedural world primitives.
function materialPipelineUpgradePrimitive(material, opts) {
  if (!material) return material;
  opts = opts || {};
  if (opts.assetClass === 'character' || isCharacterMeshOrMat(null, material, opts.url)) {
    material.userData = material.userData || {};
    material.userData.assetClass = 'character';
    MAT_PIPELINE_STATS.charactersSkipped++;
    return material;
  }
  if (isExcludedMaterial(material, opts.name || opts.id || opts.kind)) {
    MAT_PIPELINE_STATS.excludedSkipped++;
    return material;
  }
  const kind = _resolveSurfaceKind(opts.kind || opts.id || 'stone');
  const defaultScale = {
    wood: 0.72, bark: 0.68, rock: 0.55, stone: 0.58, concrete: 0.56, brick: 0.62,
    rust: 0.65, metal: 0.85, paint: 0.85, dirt: 0.52, foliage: 0.75, cloth: 1.1,
  }[kind] || 0.62;

  materialPipelineApplyTriplanar(material, {
    mode: 'full',
    space: opts.space || 'object',
    scale: opts.scale != null ? opts.scale : defaultScale,
    sharpness: opts.sharpness != null ? opts.sharpness : 3.5,
    edgeSmooth: opts.edgeSmooth != null ? opts.edgeSmooth : 0.22,
    baseMinY: opts.baseMinY,
    baseBlendH: opts.baseBlendH,
    preserveNormalScale: opts.preserveNormalScale,
    aoStrength: opts.aoStrength,
    envScale: opts.envScale,
    kind,
  });
  MAT_PIPELINE_STATS.primitivesUpgraded++;
  return material;
}

// Process a single mesh's material(s) (useful for cloned vehicle/prop materials).
function materialPipelineProcessMaterial(mat, opts) {
  opts = opts || {};
  if (!mat) return mat;
  if (isCharacterMeshOrMat(opts.mesh || null, mat, opts.url)) {
    mat.userData = mat.userData || {};
    mat.userData.assetClass = 'character';
    MAT_PIPELINE_STATS.charactersSkipped++;
    return mat;
  }
  if (isExcludedMaterial(mat, opts.meshName || (opts.mesh && opts.mesh.name) || '')) {
    MAT_PIPELINE_STATS.excludedSkipped++;
    return mat;
  }
  const kind = _resolveSurfaceKind(opts.kind || opts.meshName || opts.url || 'stone');
  const profile = PBR_SURFACE_PROFILES[kind] || PBR_SURFACE_PROFILES.stone;
  const mode = opts.mode || 'detail';
  materialPipelineApplyTriplanar(mat, {
    mode,
    space: opts.space || 'object',
    scale: opts.scale != null ? opts.scale : (mode === 'full' ? 0.68 : 2.1),
    sharpness: opts.sharpness != null ? opts.sharpness : 3.6,
    edgeSmooth: opts.edgeSmooth != null ? opts.edgeSmooth : 0.24,
    detailStrength: opts.detailStrength != null ? opts.detailStrength : profile.detailStrength,
    baseMinY: opts.baseMinY,
    baseBlendH: opts.baseBlendH,
    preserveNormalScale: opts.preserveNormalScale,
    aoStrength: opts.aoStrength,
    envScale: opts.envScale,
    kind,
  });
  if (mode === 'full') MAT_PIPELINE_STATS.worldPropsFull++;
  else MAT_PIPELINE_STATS.worldPropsDetail++;
  return mat;
}

// Traverse any loaded GLTF/GLB scene (or Object3D hierarchy), automatically
// distinguishing character meshes (untouched) from world props (unified PBR +
// triplanar subtle normals + crevice AO + ground-contact base harmony).
function materialPipelineProcessAsset(root, opts) {
  if (!root || typeof root.traverse !== 'function') return root;
  opts = opts || {};
  const url = String(opts.url || '');
  const rootClass = opts.assetClass || classifyAssetRoot(root, url, opts.animations);
  root.userData = root.userData || {};
  root.userData.assetClass = rootClass;
  MAT_PIPELINE_STATS.assetsProcessed++;

  // Characters: tag and leave 100% untouched
  if (rootClass === 'character') {
    const seenChar = new Set();
    root.traverse(o => {
      if (!o.isMesh) return;
      o.userData = o.userData || {};
      o.userData.assetClass = 'character';
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || seenChar.has(m.uuid)) continue;
        seenChar.add(m.uuid);
        m.userData = m.userData || {};
        m.userData.assetClass = 'character';
        MAT_PIPELINE_STATS.charactersSkipped++;
      }
    });
    return root;
  }

  // Measure prop root vertical bounds once so base-contact grounding applies
  // accurately ONLY to meshes resting near the bottom of the prop.
  let rootMinY = 0, rootHasBox = false;
  if (rootClass === 'world_prop' && typeof THREE !== 'undefined' && THREE.Box3) {
    try {
      if (typeof root.updateMatrixWorld === 'function') root.updateMatrixWorld(true);
      const rBox = new THREE.Box3().setFromObject(root);
      if (isFinite(rBox.min.y) && isFinite(rBox.max.y) && (rBox.max.y - rBox.min.y) > 0.02) {
        rootMinY = rBox.min.y;
        rootHasBox = true;
      }
    } catch (_) {}
  }

  // World props & vehicles: inspect every mesh/material cleanly
  const isTilingUrl = _TILING_PROP_RE.test(url);
  const seen = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    if (isCharacterMeshOrMat(o, null, url)) {
      o.userData = o.userData || {};
      o.userData.assetClass = 'character';
      return;
    }
    const geo = o.geometry;
    const hasUV = !!(geo && geo.attributes && geo.attributes.uv);

    // Determine if this submesh touches the prop's ground base
    let baseMinY = 0, baseBlendH = 0;
    if (rootHasBox && geo && typeof geo.computeBoundingBox === 'function') {
      if (!geo.boundingBox) geo.computeBoundingBox();
      const gb = geo.boundingBox;
      if (gb && isFinite(gb.min.y) && isFinite(gb.max.y)) {
        const mh = gb.max.y - gb.min.y;
        const mBox = new THREE.Box3().setFromObject(o);
        if (mh > 0.04 && isFinite(mBox.min.y) && mBox.min.y <= rootMinY + 0.16) {
          baseMinY = gb.min.y;
          baseBlendH = Math.min(0.28, mh * 0.28);
        }
      }
    }

    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m || seen.has(m.uuid)) continue;
      seen.add(m.uuid);
      if (isCharacterMeshOrMat(o, m, url)) {
        m.userData = m.userData || {};
        m.userData.assetClass = 'character';
        MAT_PIPELINE_STATS.charactersSkipped++;
        continue;
      }
      if (isExcludedMaterial(m, o.name || url)) {
        MAT_PIPELINE_STATS.excludedSkipped++;
        continue;
      }
      const tag = (url + ' ' + (o.name || '') + ' ' + (m.name || '')).toLowerCase();
      const kind = rootClass === 'vehicle'
        ? (/tire|wheel|rubber/.test(tag) ? 'rock' : 'paint')
        : /wood|crate|plank|bark|log|bench|table|pallet/.test(tag) ? 'wood'
        : /rust|barrel/.test(tag) ? 'rust'
        : /metal|iron|hydrant|bin|tool|box|tank|can/.test(tag) ? 'metal'
        : /rock|boulder|cliff|stone/.test(tag) ? 'rock'
        : /concrete|cement|curb|paver/.test(tag) ? 'concrete'
        : /brick/.test(tag) ? 'brick'
        : /cloth|bag|tent|canvas/.test(tag) ? 'cloth'
        : 'stone';

      const useFull = (!hasUV) || (rootClass !== 'vehicle' && (isTilingUrl || _TILING_PROP_RE.test(tag)));
      materialPipelineProcessMaterial(m, {
        mesh: o,
        meshName: o.name,
        url,
        mode: useFull ? 'full' : 'detail',
        space: 'object',
        scale: useFull ? 0.72 : (rootClass === 'vehicle' ? 2.6 : 2.0),
        detailStrength: rootClass === 'vehicle' ? 0.16 : undefined,
        edgeSmooth: rootClass === 'vehicle' ? 0.16 : 0.24,
        baseMinY,
        baseBlendH,
        kind,
      });
    }
  });
  return root;
}

// ---------- Automated GLTFLoader Pipeline Hook ----------
function installGLTFLoaderPipeline() {
  if (typeof THREE === 'undefined' || !THREE.GLTFLoader || !THREE.GLTFLoader.prototype) return;
  if (THREE.GLTFLoader.prototype._matPipelineInstalled) return;
  const origLoad = THREE.GLTFLoader.prototype.load;
  THREE.GLTFLoader.prototype.load = function (url, onLoad, onProgress, onError) {
    const wrappedOnLoad = (gltf) => {
      try {
        if (gltf && gltf.scene) {
          materialPipelineProcessAsset(gltf.scene, { url, animations: gltf.animations });
        }
      } catch (e) {
        console.warn('[matPipeline] asset processing failed for', url, e);
      }
      if (typeof onLoad === 'function') onLoad(gltf);
    };
    return origLoad.call(this, url, wrappedOnLoad, onProgress, onError);
  };
  THREE.GLTFLoader.prototype._matPipelineInstalled = true;
}

installGLTFLoaderPipeline();

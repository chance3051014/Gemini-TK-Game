// ============================================================
// env_nature.js — unified decoupled tree spawner & streamed nature decor
//
// Architecture:
//   • Physical Layer (100% decoupled from visuals):
//       Every tree — both 'cluster' (wild/forest) and 'bulbous' (street/park/grove)
//       — uses ONE single compound CANNON.Body collider:
//         [0] Tapered Trunk Cylinder (local y = -1.6s .. +1.6s)
//         [1] Canopy Sphere          (local offset y = +1.95s, radius 1.28s)
//       Both tree types share identical mass, inertia, damping, friction,
//       compound raycast targeting, TK grab/release/replant, shockwave/tractor
//       response, and tip-over/sleep stability. Zero multi-body crown clusters.
//   • Visual Layer (pure rendering, never physics):
//       Each tree drives instanced woody parts (trunk + structural branches/twigs)
//       plus layered camera-facing alpha-tested leaf-cluster billboards with
//       procedural botanical leaf textures, normal maps, volumetric spherical
//       canopy normals, inner-crown AO shading, gentle wind sway, and matching
//       alpha-tested shadow depth materials.
//
// FILE MAP:
//   config & shared uniforms · procedural botanical leaf-cluster textures ·
//   billboard geometry & PBR shader · nature pools · permanent POI clusters ·
//   chunk registration · compound physics builder · unified tree spawner ·
//   decoupled visual matrix writer · TK hooks & impacts · per-frame physics,
//   player colliders & analytic compound raycast
// ============================================================

const natureRecords = [];
const natureByChunk = new Map();   // chunkKey -> [records]
const _activeNature = new Set();   // only dynamic/kinematic bodies currently in PHYS_WORLD
const naturePools = {};            // poolName -> { mesh, slots, free, cardMeta? }
let natureSeq = 0;

// Shared foliage wind time uniform updated every active frame from environment.js
const TREE_FOLIAGE_UNIFORMS = {
  uTreeWindTime: { value: 0 },
};

// Standardized single compound collider specification enforced identically
// across BOTH tree types ('cluster' and 'bulbous') for 1:1 telekinesis physics.
const TREE_PHYSICS_SPEC = {
  massPerScaleCube: 14,
  trunkTopR: 0.18,
  trunkBotR: 0.36,
  trunkH: 3.2,
  trunkHalfH: 1.6,
  canopyOffY: 1.95,
  canopyR: 1.28,
  hitR: 0.50,
  hitHH: 1.60,
  radius: 0.55,
  clearance: 1.15,
  targetRadius: 2.35,
  breakImpact: 22,
};

const _tOutDir = new THREE.Vector3();
const _tZAxis = new THREE.Vector3(0, 0, 1);

function updateNatureWind(time) {
  TREE_FOLIAGE_UNIFORMS.uTreeWindTime.value = time || 0;
}

// ============================================================
// procedural botanical leaf-cluster textures (albedo+alpha & normal)
// ============================================================
const _foliageTexCache = {};

// Bleed opaque leaf RGB outward into alpha=0 pixels so hardware mipmaps
// never blend leaf silhouettes with black/grey transparent background pixels.
function bleedTransparentRGB(data, S, passes) {
  const tmp = new Uint8ClampedArray(data.length);
  for (let p = 0; p < passes; p++) {
    tmp.set(data);
    for (let y = 0; y < S; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < S - 1 ? y + 1 : S - 1;
      for (let x = 0; x < S; x++) {
        const i = (y * S + x) * 4;
        if (data[i + 3] > 16) continue;
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < S - 1 ? x + 1 : S - 1;
        let r = 0, g = 0, b = 0, n = 0;
        const nb = [
          (ym * S + x) * 4, (yp * S + x) * 4,
          (y * S + xm) * 4, (y * S + xp) * 4,
          (ym * S + xm) * 4, (ym * S + xp) * 4,
          (yp * S + xm) * 4, (yp * S + xp) * 4,
        ];
        for (let k = 0; k < 8; k++) {
          const ni = nb[k];
          if (data[ni + 3] > 32) {
            r += data[ni]; g += data[ni + 1]; b += data[ni + 2]; n++;
          }
        }
        if (n > 0) {
          tmp[i] = (r / n) | 0;
          tmp[i + 1] = (g / n) | 0;
          tmp[i + 2] = (b / n) | 0;
        }
      }
    }
    data.set(tmp);
  }
}

// Procedural tangent-space normal map from leaf cluster luminance & dome shape
function buildLeafClusterNormalTex(albedoData, S, variant) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const out = ctx.createImageData(S, S);
  const d = out.data;
  const hBuf = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const ny = (y / S) * 2 - 1;
    for (let x = 0; x < S; x++) {
      const nx = (x / S) * 2 - 1;
      const idx = (y * S + x) * 4;
      const a = albedoData[idx + 3] / 255;
      const lum = (albedoData[idx] * 0.299 + albedoData[idx + 1] * 0.587 + albedoData[idx + 2] * 0.114) / 255;
      const r2 = Math.min(1, nx * nx + ny * ny);
      const dome = Math.sqrt(Math.max(0, 1 - r2)) * (variant === 'bulbous' ? 0.55 : 0.42);
      hBuf[y * S + x] = a * (lum * 0.65 + dome);
    }
  }

  const strength = variant === 'bulbous' ? 2.1 : 2.6;
  for (let y = 0; y < S; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < S - 1 ? y + 1 : S - 1;
    for (let x = 0; x < S; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < S - 1 ? x + 1 : S - 1;
      const tl = hBuf[ym * S + xm], t = hBuf[ym * S + x], tr = hBuf[ym * S + xp];
      const l  = hBuf[y  * S + xm],                       r  = hBuf[y  * S + xp];
      const bl = hBuf[yp * S + xm], b = hBuf[yp * S + x], br = hBuf[yp * S + xp];
      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const radX = (x / S) * 2 - 1;
      const radY = -((y / S) * 2 - 1);
      let nx = -gx * strength + radX * 0.28;
      let ny = gy * strength + radY * 0.28;
      let nz = 1.0;
      const inv = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      const o = (y * S + x) * 4;
      d[o]     = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function drawBotanicalLeaf(ctx, x, y, len, wid, ang, fillCol, veinCol, serrated) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(-len * 0.45, 0);
  if (serrated) {
    // Organic pointed woodland leaf with slight lobed silhouette
    ctx.bezierCurveTo(-len * 0.15, -wid * 0.95, len * 0.18, -wid * 0.85, len * 0.55, 0);
    ctx.bezierCurveTo(len * 0.18, wid * 0.85, -len * 0.15, wid * 0.95, -len * 0.45, 0);
  } else {
    // Lush rounded maple/linden leaf for ornamental bulbous crowns
    ctx.bezierCurveTo(-len * 0.28, -wid * 1.15, len * 0.25, -wid * 1.05, len * 0.50, 0);
    ctx.bezierCurveTo(len * 0.25, wid * 1.05, -len * 0.28, wid * 1.15, -len * 0.45, 0);
  }
  ctx.closePath();
  ctx.fillStyle = fillCol;
  ctx.fill();

  // Crisp subtle midrib vein for close-up botanical readability
  ctx.strokeStyle = veinCol;
  ctx.lineWidth = Math.max(1.0, wid * 0.09);
  ctx.beginPath();
  ctx.moveTo(-len * 0.42, 0);
  ctx.lineTo(len * 0.42, 0);
  ctx.stroke();
  ctx.restore();
}

function foliageLeafTextures(variant) {
  const key = variant === 'bulbous' ? 'bulbous' : 'cluster';
  if (_foliageTexCache[key]) return _foliageTexCache[key];

  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, S, S);

  const rng = makeRng(key === 'bulbous' ? 51923417 : 29384711);
  const cx = S * 0.5, cy = S * 0.5;
  const isBulbous = key === 'bulbous';

  // 1. Subtle interior woody twig stems radiating from cluster center
  const nStems = isBulbous ? 5 : 6;
  ctx.lineCap = 'round';
  for (let i = 0; i < nStems; i++) {
    const a = (i / nStems) * Math.PI * 2 + (rng() - 0.5) * 0.4;
    const len = S * (isBulbous ? 0.26 : 0.30) * (0.75 + rng() * 0.35);
    ctx.strokeStyle = 'rgba(72, 54, 36, 0.92)';
    ctx.lineWidth = isBulbous ? 4.5 : 5.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.18) * len * 0.5,
      cy + Math.sin(a + 0.18) * len * 0.5,
      cx + Math.cos(a) * len,
      cy + Math.sin(a) * len
    );
    ctx.stroke();
  }

  // 2. Layered leaf cards — neutral bright grayscale-tinted-green so per-instance
  //    instanceColor tints cleanly across forest/conifer/park palettes while
  //    preserving deep inner-bouquet self-occlusion and sunlit outer leaf blades.
  const layers = isBulbous
    ? [
        // Bulbous: dense plush bouquet — rich deep core + lush mid + bright scalloped rim
        { count: 28, rMin: 0.02, rMax: 0.24, len: [44, 62], wid: [22, 32], shade: [0.54, 0.70] },
        { count: 38, rMin: 0.14, rMax: 0.36, len: [42, 58], wid: [20, 30], shade: [0.72, 0.88] },
        { count: 32, rMin: 0.22, rMax: 0.42, len: [34, 48], wid: [17, 25], shade: [0.88, 1.00] },
      ]
    : [
        // Cluster: organic airy woodland sprig — visible sunlit gaps & crisp pointed tips
        { count: 18, rMin: 0.04, rMax: 0.22, len: [52, 74], wid: [16, 24], shade: [0.52, 0.68] },
        { count: 28, rMin: 0.14, rMax: 0.35, len: [46, 68], wid: [14, 22], shade: [0.70, 0.88] },
        { count: 24, rMin: 0.24, rMax: 0.43, len: [36, 54], wid: [12, 18], shade: [0.86, 1.00] },
      ];

  for (const lay of layers) {
    for (let i = 0; i < lay.count; i++) {
      const a = (i / lay.count) * Math.PI * 2 + (rng() - 0.5) * 0.55;
      const rad = (lay.rMin + Math.sqrt(rng()) * (lay.rMax - lay.rMin)) * S;
      const lx = cx + Math.cos(a) * rad;
      const ly = cy + Math.sin(a) * rad;
      // Keep leaves cleanly inside [16..S-16] so billboard edges never clip flat
      const margin = S * 0.09;
      if (lx < margin || lx > S - margin || ly < margin || ly > S - margin) continue;
      const len = lay.len[0] + rng() * (lay.len[1] - lay.len[0]);
      const wid = lay.wid[0] + rng() * (lay.wid[1] - lay.wid[0]);
      const leafAng = a + (rng() - 0.5) * (isBulbous ? 1.15 : 0.72);
      const sh = lay.shade[0] + rng() * (lay.shade[1] - lay.shade[0]);
      // Slight warm-sun vs cool-shadow variation baked inside the leaf cluster
      const r = Math.min(255, Math.round(224 * sh + rng() * 14));
      const g = Math.min(255, Math.round(248 * sh + rng() * 8));
      const b = Math.min(255, Math.round(212 * sh));
      const fill = `rgb(${r},${g},${b})`;
      const vein = `rgba(${Math.round(r * 0.72)},${Math.round(g * 0.78)},${Math.round(b * 0.68)},0.55)`;
      drawBotanicalLeaf(ctx, lx, ly, len, wid, leafAng, fill, vein, !isBulbous);
    }
  }

  // 3. Mipmap-safe RGB edge bleed + crisp alpha cutoff prep
  const img = ctx.getImageData(0, 0, S, S);
  const data = img.data;
  // Sharpen alpha softly around 0.45 so silhouettes stay crisp at distance
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 28) data[i + 3] = 0;
    else if (a > 190) data[i + 3] = 255;
  }
  bleedTransparentRGB(data, S, 4);
  ctx.putImageData(img, 0, 0);

  const map = new THREE.CanvasTexture(cv);
  map.encoding = THREE.sRGBEncoding;
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const normalMap = buildLeafClusterNormalTex(data, S, key);
  const pair = { map, normalMap };
  _foliageTexCache[key] = pair;
  return pair;
}

// ============================================================
// alpha-tested billboard geometry + volumetric foliage shader
// ============================================================

// Unit quad spanning [-1, +1] in XY with clean UVs [0, 1].
// Kept as a dedicated builder (and aliased by leafClusterGeometry for compatibility).
function leafBillboardGeometry(cap) {
  const g = new THREE.PlaneGeometry(2, 2, 1, 1);
  if (cap && cap > 0) {
    const meta = new Float32Array(cap * 2);
    for (let i = 0; i < cap; i++) {
      meta[i * 2] = 0;
      meta[i * 2 + 1] = 0.85;
    }
    g.setAttribute('aCardMeta', new THREE.InstancedBufferAttribute(meta, 2));
  }
  return g;
}

function leafClusterGeometry() {
  return leafBillboardGeometry(0);
}

// Shared GLSL vertex billboard expansion used identically by both the PBR
// MeshStandardMaterial main pass and the alpha-tested MeshDepthMaterial shadow pass.
const _BILLBOARD_VERT_PARS = `
  attribute vec2 aCardMeta;
  uniform float uTreeWindTime;
`;

const _BILLBOARD_VERT_CALC = `
  vec3 bInstCenterW = vec3(0.0);
  vec3 bCanopyOutW = vec3(0.0, 1.0, 0.0);
  float bRx = 1.0;
  float bRy = 1.0;
  #ifdef USE_INSTANCING
    bInstCenterW = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    bRx = length(instanceMatrix[0].xyz);
    bRy = length(instanceMatrix[1].xyz);
    bCanopyOutW = normalize((modelMatrix * vec4(instanceMatrix[2].xyz, 0.0)).xyz + vec3(0.0, 0.001, 0.0));
  #endif
  float bRoll = aCardMeta.x;
  float bCrownAO = aCardMeta.y;
  float bWind = sin(uTreeWindTime * 1.45 + bInstCenterW.x * 0.37 + bInstCenterW.z * 0.29 + bRoll * 1.7) * 0.065;
  float bAng = bRoll + bWind;
  float bCos = cos(bAng), bSin = sin(bAng);
  vec2 bLocalXY = vec2(position.x * bCos - position.y * bSin, position.x * bSin + position.y * bCos);
  vec3 bCamRightW = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 bCamUpW    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 bCamFwdW   = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  vec3 bSwayW = vec3(
    sin(uTreeWindTime * 1.15 + bInstCenterW.x * 0.22 + bInstCenterW.z * 0.19) * 0.055,
    0.0,
    cos(uTreeWindTime * 0.95 + bInstCenterW.z * 0.24 - bInstCenterW.x * 0.17) * 0.045
  ) * clamp(bCrownAO, 0.25, 1.0);
  vec3 bBillWorldPos = bInstCenterW + bSwayW
    + bCamRightW * (bLocalXY.x * bRx)
    + bCamUpW    * (bLocalXY.y * bRy)
    + bCamFwdW   * (0.14 * bRx);
`;

function makeFoliageBillboardMaterial(variant) {
  const key = variant === 'bulbous' ? 'bulbous' : 'cluster';
  const tex = foliageLeafTextures(key);
  const lm = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.map,
    normalMap: tex.normalMap,
    normalScale: new THREE.Vector2(key === 'bulbous' ? 0.52 : 0.64, key === 'bulbous' ? 0.52 : 0.64),
    roughness: key === 'bulbous' ? 0.86 : 0.90,
    metalness: 0.0,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  lm.userData.pbrEnvScale = 0.88;
  lm.userData.foliageBillboard = key;
  lm.customProgramCacheKey = () => 'psion_foliage_billboard_' + key;

  lm.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeWindTime = TREE_FOLIAGE_UNIFORMS.uTreeWindTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${_BILLBOARD_VERT_PARS}\nvarying float vCrownShade;`)
      .replace(
        '#include <defaultnormal_vertex>',
        `${_BILLBOARD_VERT_CALC}
        vCrownShade = bCrownAO;
        vec3 bDomeW = normalize(bCamRightW * (bLocalXY.x * 0.52) + bCamUpW * (bLocalXY.y * 0.52) + bCamFwdW * 0.68);
        vec3 bWorldNorm = normalize(bCanopyOutW * 0.66 + bDomeW * 0.34 + vec3(0.0, 0.24, 0.0));
        vec3 transformedNormal = normalize((viewMatrix * vec4(bWorldNorm, 0.0)).xyz);
        #ifdef USE_TANGENT
          vec3 transformedTangent = normalize((viewMatrix * vec4(bCamRightW, 0.0)).xyz);
        #endif`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = viewMatrix * vec4(bBillWorldPos, 1.0);
        gl_Position = projectionMatrix * mvPosition;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
          vec4 worldPosition = vec4(bBillWorldPos, 1.0);
        #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCrownShade;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Volumetric crown depth shading: deeper shaded core, warm sunlit outer canopy
        float crownMod = mix(0.60, 1.08, clamp(vCrownShade, 0.0, 1.0));
        diffuseColor.rgb *= crownMod;`
      );
  };

  return lm;
}

function makeFoliageBillboardDepthMaterial(variant) {
  const key = variant === 'bulbous' ? 'bulbous' : 'cluster';
  const tex = foliageLeafTextures(key);
  const dm = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: tex.map,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  dm.customProgramCacheKey = () => 'psion_foliage_billboard_depth_' + key;
  dm.onBeforeCompile = (shader) => {
    shader.uniforms.uTreeWindTime = TREE_FOLIAGE_UNIFORMS.uTreeWindTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${_BILLBOARD_VERT_PARS}`)
      .replace(
        '#include <project_vertex>',
        `${_BILLBOARD_VERT_CALC}
        vec4 mvPosition = viewMatrix * vec4(bBillWorldPos, 1.0);
        gl_Position = projectionMatrix * mvPosition;`
      );
  };
  return dm;
}

// ============================================================
// nature pools
// ============================================================
function naturePool(name, geometry, material, cap, opts) {
  const mesh = new THREE.InstancedMesh(geometry, material, cap);
  mesh.castShadow = opts && opts.castShadow !== undefined ? opts.castShadow : true;
  mesh.receiveShadow = opts && opts.receiveShadow !== undefined ? opts.receiveShadow : true;
  if (opts && opts.customDepthMaterial) mesh.customDepthMaterial = opts.customDepthMaterial;
  mesh.frustumCulled = false;
  mesh.count = 0; // draw only used slots — unused tail skipped
  const hidden = new THREE.Matrix4().makeTranslation(0, -9999, 0);
  for (let i = 0; i < cap; i++) mesh.setMatrixAt(i, hidden);
  mesh.instanceMatrix.needsUpdate = true;
  if (opts && opts.isBillboard) {
    mesh.userData.isFoliageBillboard = true;
    mesh.userData.visualOnly = true;
  }
  scene.add(mesh);
  const slots = new Array(cap).fill(null);
  const free = [];
  for (let i = cap - 1; i >= 0; i--) free.push(i);
  const cardMeta = geometry.attributes && geometry.attributes.aCardMeta ? geometry.attributes.aCardMeta : null;
  naturePools[name] = { mesh, slots, free, cardMeta };
  return naturePools[name];
}

// Scale a geometry's UV attribute in-place so shared phTexture maps tile
// without cloning full GPU textures.
function scaleGeoUV(g, ru, rv) {
  const uv = g && g.attributes && g.attributes.uv;
  if (!uv) return g;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * ru, uv.getY(i) * rv);
  }
  uv.needsUpdate = true;
  return g;
}

// lumpy displaced-rock geometry — icosahedron detail 1 with coherent
// fbm lumps so every instance is a different boulder silhouette
function rockGeometry() {
  const g = new THREE.IcosahedronGeometry(0.9, 1);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = v.clone().normalize();
    const lump = 0.78 + fbm(n.x * 1.9 + 4.2, n.z * 1.9 + n.y * 1.4, 3) * 0.55
                      + fbm(n.y * 3.1 - 2.0, n.x * 3.1 + 8.0, 2) * 0.18;
    pos.setXYZ(i, n.x * lump, n.y * lump * 0.82, n.z * lump);
  }
  g.computeVertexNormals();
  return scaleGeoUV(g, 1.6, 1.6);
}

// undergrowth mound — same displacement recipe, gentler amplitude
function bushGeometry() {
  const g = new THREE.IcosahedronGeometry(0.8, 1);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = v.clone().normalize();
    const lump = 0.82 + fbm(n.x * 2.6 + 11.0, n.z * 2.6 - n.y * 1.8, 3) * 0.4;
    pos.setXYZ(i, n.x * lump, n.y * lump * 0.8, n.z * lump);
  }
  g.computeVertexNormals();
  return scaleGeoUV(g, 2.2, 2.2);
}

function initNaturePools(opts) {
  const force = opts === true || !!(opts && opts.force);
  if (!force && typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  // Shared bark material — trunk/branches/twigs share phTexture maps;
  // baseMinY=-1.6 sits at trunk base so roots blend seamlessly into terrain.
  const bark = mat('envBark', () => phSurfMat('bark_brown_02', {
    color: 0xb9a68c, roughness: 0.92, kind: 'bark', baseMinY: -1.6, baseBlendH: 0.45,
  }));

  const treeCap = NATURE_POOL.tree || 3400;
  const clusterLeafCap = NATURE_POOL.leafCluster || 7200;
  const bulbousLeafCap = NATURE_POOL.leafBulbous || 2400;

  naturePool('treeTrunk',
    geo('trunk', () => scaleGeoUV(new THREE.CylinderGeometry(0.08, 0.34, 3.2, 7), 2, 2.5)),
    bark, treeCap);

  naturePool('treeBranch',
    geo('branch', () => scaleGeoUV(new THREE.CylinderGeometry(0.05, 0.16, 1.8, 5), 2, 2.5)),
    bark, treeCap);

  naturePool('treeTwig',
    geo('twig', () => scaleGeoUV(new THREE.CylinderGeometry(0.015, 0.05, 1.0, 4), 2, 2.5)),
    bark, NATURE_POOL.twig || 1800, { castShadow: false });

  // Separate visual-only alpha-tested billboard pools for both tree types
  const clusterLeafMat = mat('envLeafCluster', () => makeFoliageBillboardMaterial('cluster'));
  const clusterDepthMat = mat('envLeafClusterDepth', () => makeFoliageBillboardDepthMaterial('cluster'));
  const clusterPool = naturePool('treeLeafCluster',
    leafBillboardGeometry(clusterLeafCap),
    clusterLeafMat, clusterLeafCap,
    { castShadow: true, receiveShadow: true, customDepthMaterial: clusterDepthMat, isBillboard: true });
  // Keep treeLeaf alias pointing to the cluster billboard pool for diagnostic/compat consumers
  naturePools.treeLeaf = clusterPool;

  const bulbousLeafMat = mat('envLeafBulbous', () => makeFoliageBillboardMaterial('bulbous'));
  const bulbousDepthMat = mat('envLeafBulbousDepth', () => makeFoliageBillboardDepthMaterial('bulbous'));
  naturePool('treeLeafBulbous',
    leafBillboardGeometry(bulbousLeafCap),
    bulbousLeafMat, bulbousLeafCap,
    { castShadow: true, receiveShadow: true, customDepthMaterial: bulbousDepthMat, isBillboard: true });

  naturePool('rock', geo('envRock', rockGeometry),
    mat('envRock', () => phSurfMat('rock_boulder_dry', { kind: 'rock', baseMinY: -0.78, baseBlendH: 0.34 })),
    NATURE_POOL.rock);
  naturePool('bush', geo('envBush', bushGeometry),
    mat('envBush', () => phSurfMat('leafy_grass', { color: 0x9cb877, kind: 'foliage', baseMinY: -0.68, baseBlendH: 0.28 })),
    NATURE_POOL.bush, { castShadow: false });
}

// Permanent POI nature — chunkKey 'poi' is never registered in
// natureByChunk, so these records survive chunk streaming.
function initNatureClusters() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  const rng = makeRng(135791113);
  const place = (kind, c, n, sMin, sMax) => {
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2;
      const r = c.spread * (0.45 + rng() * 0.55);
      const x = c.x + Math.cos(a) * r;
      const z = c.z + Math.sin(a) * r;
      if (heightAt(x, z) < WATER_Y + 0.5 || insideAnyBuilding(x, z, 2)) continue;
      if (ENV_GATES.some(g => {
        const dx = x - g.x, dz = z - g.z;
        return dx * dx + dz * dz < 16;
      })) continue;
      const g = heightGrad(x, z);
      if (g.x * g.x + g.z * g.z > 0.6) continue;
      const s = sMin + rng() * (sMax - sMin);
      makeNatureRecord(kind, 'poi', x, z, s, rng() * Math.PI * 2, rng());
    }
  };
  for (const c of NATURE_CLUSTERS) {
    place('tree',  c, c.trees  || 0, 0.85, 1.55);
    place('rock',  c, c.rocks  || 0, 0.50, 1.80);
    place('bush',  c, c.bushes || 0, 0.70, 1.50);
  }
}

function allocSlot(poolName) {
  const p = naturePools[poolName];
  if (!p || !p.free.length) return -1;
  const slot = p.free.pop();
  if (slot + 1 > p.mesh.count) p.mesh.count = slot + 1;
  return slot;
}
function freeSlot(poolName, slot) {
  const p = naturePools[poolName];
  if (!p || slot < 0) return;
  p.slots[slot] = null;
  p.free.push(slot);
  p.mesh.setMatrixAt(slot, _em.makeTranslation(0, -9999, 0));
  markInstanceRange(p.mesh, slot);
}

// ============================================================
// chunk registration (called by world.js)
// ============================================================
function registerChunkNature(key, decor) {
  if (!decor) return;
  const list = [];
  for (const t of decor.trees) {
    const rec = spawnTree(key, t.x, t.z, t.s, t.rot, t.hue, t.treeType ? { treeType: t.treeType } : null);
    if (rec) list.push(rec);
  }
  for (const r of decor.rocks) {
    const rec = makeNatureRecord('rock', key, r.x, r.z, r.s, r.rot, 0);
    if (rec) list.push(rec);
  }
  for (const b of decor.bushes) {
    const rot = hash2i(Math.floor(b.x), Math.floor(b.z)) * Math.PI * 2;
    const rec = makeNatureRecord('bush', key, b.x, b.z, b.s, rot, 0);
    if (rec) list.push(rec);
  }
  if (list.length) natureByChunk.set(key, list);
}

function unregisterChunkNature(key) {
  const list = natureByChunk.get(key);
  if (!list) return;
  for (const rec of [...list]) removeNatureRecord(rec, false);
  natureByChunk.delete(key);
}

// ============================================================
// decoupled tree physics & visual layout recipes
// ============================================================

// Resolves canonical treeType ('cluster' | 'bulbous') + visual canopy style
function resolveTreeStyle(hue, detailOrOpts) {
  let detail = false;
  let explicitType = null;
  if (typeof detailOrOpts === 'string') {
    explicitType = detailOrOpts;
  } else if (detailOrOpts && typeof detailOrOpts === 'object') {
    detail = !!detailOrOpts.detail;
    if (detailOrOpts.treeType) explicitType = detailOrOpts.treeType;
  } else {
    detail = !!detailOrOpts;
  }

  let treeType;
  if (explicitType === 'bulbous' || explicitType === 'cluster') {
    treeType = explicitType;
  } else if (detail) {
    treeType = 'cluster';
  } else if (hue >= 0.66 && hue <= 0.86) {
    // Natural wild bulbous broadleaf groves mixed into wilderness forests
    treeType = 'bulbous';
  } else {
    treeType = 'cluster';
  }

  let archetype;
  if (treeType === 'bulbous') {
    archetype = 'bulbous';
  } else {
    archetype = detail ? 'weep' : hue < 0.22 ? 'conifer' : hue > 0.86 ? 'snag' : 'broad';
  }

  const leafPool = treeType === 'bulbous' ? 'treeLeafBulbous' : 'treeLeafCluster';
  const nBranch = treeType === 'bulbous' ? 4
    : archetype === 'conifer' ? 0
    : archetype === 'weep' ? 4 : 3;
  const nTwig = (treeType === 'cluster' && archetype === 'weep') ? 12 : 0;
  const nLeaf = treeType === 'bulbous' ? 12
    : archetype === 'snag' ? 0
    : archetype === 'conifer' ? 10
    : archetype === 'weep' ? 14
    : 10; // broadleaf cluster

  return { treeType, archetype, detail, leafPool, nBranch, nTwig, nLeaf };
}

// Single standardized compound collider for BOTH 'cluster' and 'bulbous' trees:
//   Shape 0: Tapered trunk cylinder (local y = -1.6s .. +1.6s, rotated Z->Y)
//   Shape 1: Canopy sphere          (local offset y = +1.95s, radius 1.28s)
function buildTreeCompoundBody(x, posY, z, s, rot) {
  const P = TREE_PHYSICS_SPEC;
  const mass = P.massPerScaleCube * s * s * s;
  const body = new CANNON.Body({ mass, position: new CANNON.Vec3(x, posY, z) });
  body.addShape(
    new CANNON.Cylinder(P.trunkTopR * s, P.trunkBotR * s, P.trunkH * s, 8),
    new CANNON.Vec3(0, 0, 0),
    Z_TO_Y
  );
  body.addShape(
    new CANNON.Sphere(P.canopyR * s),
    new CANNON.Vec3(0, P.canopyOffY * s, 0)
  );
  body.updateMassProperties();
  body.type = CANNON.Body.STATIC; // parked until disturbed by TK/forces/impacts
  body.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
  body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), rot);
  return body;
}

// Public tree spawner — enforces identical compound physics and decoupled
// layered billboard visuals for both 'cluster' and 'bulbous' tree types.
function spawnTree(chunkKey, x, z, s, rot, hue, opts) {
  return makeNatureRecord('tree', chunkKey, x, z, s, rot, hue, opts);
}

function makeNatureRecord(kind, chunkKey, x, z, s, rot, hue, detailOrOpts) {
  const gy = heightAt(x, z);
  const P = TREE_PHYSICS_SPEC;
  let mass, radius, clearance, targetRadius, breakImpact, posY, scaleVec, slots = {};
  let hitR = 0, hitHH = 0, canopyOffY = 0, canopyR = 0;
  let treeStyle = null;

  if (kind === 'tree') {
    treeStyle = resolveTreeStyle(hue, detailOrOpts);
    mass = P.massPerScaleCube * s * s * s;
    radius = P.radius * s;
    clearance = P.clearance * s;
    targetRadius = P.targetRadius * s;
    hitR = P.hitR * s;
    hitHH = P.hitHH * s;
    canopyOffY = P.canopyOffY * s;
    canopyR = P.canopyR * s;
    breakImpact = P.breakImpact;
    posY = gy + P.trunkHalfH * s;
    scaleVec = { x: s, y: s, z: s };

    // Reserve decoupled visual slots first (fail gracefully if a pool is full)
    slots.trunk = allocSlot('treeTrunk');
    slots.branch = [];
    for (let i = 0; i < treeStyle.nBranch; i++) slots.branch.push(allocSlot('treeBranch'));
    slots.twig = [];
    for (let i = 0; i < treeStyle.nTwig; i++) slots.twig.push(allocSlot('treeTwig'));
    slots.leafPool = treeStyle.leafPool;
    slots.leaf = [];
    for (let i = 0; i < treeStyle.nLeaf; i++) slots.leaf.push(allocSlot(treeStyle.leafPool));

    const ok = slots.trunk >= 0
      && slots.branch.every(i => i >= 0)
      && slots.twig.every(i => i >= 0)
      && slots.leaf.every(i => i >= 0);
    if (!ok) {
      freeSlot('treeTrunk', slots.trunk);
      for (const i of slots.branch) freeSlot('treeBranch', i);
      for (const i of slots.twig) freeSlot('treeTwig', i);
      for (const i of slots.leaf) freeSlot(slots.leafPool, i);
      return null;
    }
  } else if (kind === 'rock') {
    mass = 16 * s * s * s;
    radius = 0.85 * s;
    clearance = 0.55 * s;
    targetRadius = 1.05 * s;
    hitR = 0.95 * s;
    breakImpact = 13;
    posY = gy + 0.55 * s;
    scaleVec = { x: s, y: 0.75 * s, z: s };
    slots.main = allocSlot('rock');
    if (slots.main < 0) return null;
  } else { // bush
    mass = 1.8 * s * s * s;
    radius = 0.6 * s;
    clearance = 0.35 * s;
    targetRadius = 0.95 * s;
    hitR = 0.85 * s;
    breakImpact = 9;
    posY = gy + 0.35 * s;
    scaleVec = { x: s, y: 0.7 * s, z: s };
    slots.main = allocSlot('bush');
    if (slots.main < 0) return null;
  }

  // Store lightweight rest transform; defer CANNON.Body + shape creation until
  // disturbed/grabbed (ensureNatureBody creates the body lazily on demand).
  let qx = 0, qy = 0, qz = 0, qw = 1;
  if (kind === 'rock') {
    _eq.setFromEuler(_ee.set(rot, rot * 1.7, rot * 0.6));
    qx = _eq.x; qy = _eq.y; qz = _eq.z; qw = _eq.w;
  } else {
    const half = rot * 0.5;
    qy = Math.sin(half); qw = Math.cos(half);
  }

  const rec = {
    id: ++natureSeq,
    kind, chunkKey,
    _body: null,
    get body() { return this._body || _createNatureBody(this); },
    set body(v) { this._body = v; },
    pos: { x, y: posY, z },
    quat: { x: qx, y: qy, z: qz, w: qw },
    slots,
    scale: s, hue, rot,
    mass, radius, clearance, targetRadius, breakImpact, hitR, hitHH,
    canopyOffY, canopyR,
    scaleVec,
    treeType: treeStyle ? treeStyle.treeType : null,
    detail: treeStyle ? treeStyle.detail : false,
    archetype: treeStyle ? treeStyle.archetype : null,
    state: 'standing',       // standing | held | dynamic | resting | fallen | dead
    restT: 0,
    bodyAdded: false,         // bodies created & join PHYS_WORLD only when disturbed
    dead: false,
  };

  if (kind === 'tree') {
    naturePools.treeTrunk.slots[slots.trunk] = rec;
    for (const i of slots.branch) naturePools.treeBranch.slots[i] = rec;
    for (const i of slots.twig) naturePools.treeTwig.slots[i] = rec;
    const lp = naturePools[slots.leafPool];
    if (lp) for (const i of slots.leaf) lp.slots[i] = rec;
  } else {
    naturePools[kind === 'rock' ? 'rock' : 'bush'].slots[slots.main] = rec;
  }

  natureRecords.push(rec);
  writeNatureMatrix(rec);
  return rec;
}

// ---------- stealth concealment ----------
const _concealCache = { x: 1e9, z: 1e9, v: 0, t: 0 };
function natureConceal(x, z) {
  const now = performance.now();
  if (now - _concealCache.t < 250 && Math.abs(x - _concealCache.x) < 1.5 && Math.abs(z - _concealCache.z) < 1.5) return _concealCache.v;
  let score = 0;
  for (const rec of natureRecords) {
    if (rec.dead || rec.kind === 'rock' || rec.state !== 'standing') continue;
    const bp = rec._body ? rec._body.position : rec.pos;
    const dx = bp.x - x, dz = bp.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 196) continue; // 14 m
    const d = Math.sqrt(d2);
    const w = (rec.kind === 'tree' ? 1 : 0.7) * Math.min(1.4, rec.scale || 1);
    score += w * (1 - d / 14);
  }
  const v = Math.min(1, score / 5);
  _concealCache.x = x; _concealCache.z = z; _concealCache.v = v; _concealCache.t = now;
  return v;
}

function hideNatureSlots(rec) {
  if (rec.kind === 'tree') {
    freeSlot('treeTrunk', rec.slots.trunk);
    for (const i of rec.slots.branch || []) freeSlot('treeBranch', i);
    for (const i of rec.slots.twig || []) freeSlot('treeTwig', i);
    const lPool = rec.slots.leafPool || 'treeLeafCluster';
    for (const i of rec.slots.leaf || []) freeSlot(lPool, i);
  } else {
    freeSlot(rec.kind === 'rock' ? 'rock' : 'bush', rec.slots.main);
  }
  rec.slots = {};
}

function removeNatureBody(rec) {
  _activeNature.delete(rec);
  if (rec.bodyAdded && rec._body) {
    PHYS_WORLD.removeBody(rec._body);
    rec.bodyAdded = false;
  }
}

function _createNatureBody(rec) {
  if (rec._body) return rec._body;
  let body;
  const p = rec.pos, q = rec.quat, s = rec.scale;
  if (rec.kind === 'tree') {
    body = buildTreeCompoundBody(p.x, p.y, p.z, s, rec.rot);
    body.quaternion.set(q.x, q.y, q.z, q.w);
  } else {
    body = new CANNON.Body({ mass: rec.mass, position: new CANNON.Vec3(p.x, p.y, p.z) });
    if (rec.kind === 'rock') {
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.75 * s, 0.55 * s, 0.75 * s)));
    } else {
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.62 * s, 0.44 * s, 0.62 * s)));
    }
    body.updateMassProperties();
    body.type = CANNON.Body.STATIC;
    body.allowSleep = true;
    if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
    body.quaternion.set(q.x, q.y, q.z, q.w);
    if (typeof body.updateInertiaWorld === 'function') body.updateInertiaWorld(true);
  }
  body.addEventListener('collide', (e) => onNatureCollide(rec, e));
  rec._body = body;
  return body;
}

function ensureNatureBody(rec) {
  const b = rec._body || _createNatureBody(rec);
  if (!rec.bodyAdded) {
    PHYS_WORLD.addBody(b);
    rec.bodyAdded = true;
  }
  _activeNature.add(rec);
  b.wakeUp();
  return b;
}

function removeNatureRecord(rec, fx) {
  if (rec.dead) return;
  rec.dead = true;
  rec.state = 'dead';
  removeNatureBody(rec);
  hideNatureSlots(rec);
  const i = natureRecords.indexOf(rec);
  if (i >= 0) natureRecords.splice(i, 1);
  const list = natureByChunk.get(rec.chunkKey);
  if (list) {
    const j = list.indexOf(rec);
    if (j >= 0) list.splice(j, 1);
    if (!list.length) natureByChunk.delete(rec.chunkKey);
  }
  if (fx) {
    const p = rec._body ? rec._body.position : rec.pos;
    fxDebris(p.x, p.y, p.z, rec.kind === 'tree' ? 0x6b4a2c : rec.kind === 'rock' ? 0x7a7f88 : 0x3a6b2c);
    audioBreak();
  }
}

// ============================================================
// decoupled visual matrix writer (reads body transform -> writes meshes)
// ============================================================
function writeNatureMatrix(rec) {
  const p = rec._body ? rec._body.position : rec.pos;
  const q = rec._body ? rec._body.quaternion : rec.quat;
  if (rec.kind !== 'tree') {
    const poolName = rec.kind === 'rock' ? 'rock' : 'bush';
    _em.compose(_ev.set(p.x, p.y, p.z), _eq.set(q.x, q.y, q.z, q.w),
      _es.set(rec.scaleVec.x, rec.scaleVec.y, rec.scaleVec.z));
    naturePools[poolName].mesh.setMatrixAt(rec.slots.main, _em);
    markInstanceRange(naturePools[poolName].mesh, rec.slots.main);
    return;
  }

  const s = rec.scale;
  const hue = rec.hue;
  const treeType = rec.treeType || 'cluster';
  const arch = rec.archetype || 'broad';
  const bodyQ = _eq.set(q.x, q.y, q.z, q.w);

  // 1. Woody Trunk (shared across both tree types)
  const trunkRadScale = treeType === 'bulbous' ? 0.86 * s : s;
  _em.compose(_ev.set(p.x, p.y, p.z), bodyQ, _es.set(trunkRadScale, s, trunkRadScale));
  naturePools.treeTrunk.mesh.setMatrixAt(rec.slots.trunk, _em);
  markInstanceRange(naturePools.treeTrunk.mesh, rec.slots.trunk);

  // 2. Structural Branches
  const ends = [];
  const branchSlots = rec.slots.branch || [];
  const nBranch = branchSlots.length;
  for (let k = 0; k < nBranch; k++) {
    let a, hy, tilt, L, radS;
    if (treeType === 'bulbous') {
      // 4 balanced outward crown ribs tucked under the rounded dome
      a = hue * 6.283 + k * (Math.PI * 0.5) + 0.32;
      hy = (0.72 + (k % 2) * 0.18) * s;
      tilt = 0.62 + 0.16 * ((hue * 5.13 + k * 0.71) % 1);
      L = (1.15 + 0.18 * ((hue * 3.31 + k * 0.53) % 1)) * s;
      radS = s * 0.62;
    } else {
      const weep = arch === 'weep';
      a = hue * 6.283 + k * (weep ? 1.5708 : 2.0944);
      hy = (weep ? 0.58 + k * 0.30 : 0.55 + k * 0.48) * s;
      tilt = weep
        ? 1.15 + 0.42 * ((hue * 5.77 + k * 0.83) % 1)
        : 0.54 + 0.36 * ((hue * 7.13 + k * 0.61) % 1);
      L = ((weep ? 1.28 : 1.12) + 0.42 * ((hue * 3.71 + k * 0.37) % 1)) * s;
      radS = s * (weep ? 0.56 : 0.72);
    }
    const st = Math.sin(tilt);
    _dv.set(st * Math.cos(a), Math.cos(tilt), st * Math.sin(a));
    ends.push({ x: _dv.x * L, y: hy + _dv.y * L, z: _dv.z * L, dx: _dv.x, dy: _dv.y, dz: _dv.z, hy, L });
    _evL.set(_dv.x * L * 0.5, hy + _dv.y * L * 0.5, _dv.z * L * 0.5).applyQuaternion(bodyQ);
    _eqL.setFromUnitVectors(_UP, _dv);
    _eqW.copy(bodyQ).multiply(_eqL);
    _em.compose(
      _ev.set(p.x + _evL.x, p.y + _evL.y, p.z + _evL.z),
      _eqW,
      _es.set(radS, L / 1.8, radS)
    );
    const bslot = branchSlots[k];
    if (bslot >= 0) {
      naturePools.treeBranch.mesh.setMatrixAt(bslot, _em);
      markInstanceRange(naturePools.treeBranch.mesh, bslot);
    }
  }

  // 3. Layered Alpha-Tested Foliage Billboards (visual-only, completely decoupled)
  const leafPoolName = rec.slots.leafPool || (treeType === 'bulbous' ? 'treeLeafBulbous' : 'treeLeafCluster');
  const leafPool = naturePools[leafPoolName];
  const leafSlots = rec.slots.leaf || [];
  if (!leafPool || !leafSlots.length) return;

  const crownCenterY = TREE_PHYSICS_SPEC.canopyOffY * s;
  const leafScale = s * (treeType === 'bulbous' ? (0.96 + (hue % 0.25) * 0.35) : (0.92 + hue * 0.38));

  const putBillboard = (idx, lx, ly, lz, rx, ry, crownAO, tintShift) => {
    const slot = leafSlots[idx];
    if (slot === undefined || slot === null || slot < 0) return;

    // World center transformed cleanly from compound body pose
    _ev2.set(lx, ly, lz).applyQuaternion(bodyQ);

    // Outward canopy normal stored in local +Z of instanceMatrix so volumetric
    // shading rotates accurately with the tree during TK carry/throw/tumble
    _tOutDir.set(lx, (ly - crownCenterY) * 0.85 + 0.35 * s, lz);
    if (_tOutDir.lengthSq() < 1e-4) _tOutDir.set(0, 1, 0);
    else _tOutDir.normalize();
    _eqL.setFromUnitVectors(_tZAxis, _tOutDir);
    _eqW.copy(bodyQ).multiply(_eqL);

    _em.compose(
      _ev.set(p.x + _ev2.x, p.y + _ev2.y, p.z + _ev2.z),
      _eqW,
      _es.set(rx, ry, 1.0)
    );
    leafPool.mesh.setMatrixAt(slot, _em);
    markInstanceRange(leafPool.mesh, slot);

    if (!rec._leafPainted) {
      // Per-billboard roll angle & crown AO written once into InstancedBufferAttribute
      if (leafPool.cardMeta) {
        const roll = ((hue * 19.7 + idx * 2.399963 + rec.rot) % 6.283185);
        leafPool.cardMeta.setXY(slot, roll, crownAO);
        leafPool.cardMeta.needsUpdate = true;
      }
      // Rich per-layer botanical color variation (warm sunlit outer tips, cooler inner core)
      const shift = tintShift || 0;
      if (treeType === 'bulbous') {
        const h = 0.275 + (hue * 0.055) + shift * 0.014;
        const sat = 0.46 + (crownAO * 0.12);
        const lit = 0.23 + (hue * 0.05) + (crownAO - 0.72) * 0.11;
        _ec.setHSL(h, sat, Math.max(0.14, Math.min(0.44, lit)));
      } else if (arch === 'conifer') {
        const h = 0.365 + hue * 0.045 + shift * 0.01;
        const sat = 0.42 + crownAO * 0.10;
        const lit = 0.16 + hue * 0.05 + (crownAO - 0.70) * 0.08;
        _ec.setHSL(h, sat, Math.max(0.11, Math.min(0.32, lit)));
      } else {
        const h = 0.285 + hue * 0.065 + shift * 0.016;
        const sat = 0.48 + crownAO * 0.10;
        const lit = 0.22 + hue * 0.06 + (crownAO - 0.72) * 0.10;
        _ec.setHSL(h, sat, Math.max(0.14, Math.min(0.42, lit)));
      }
      leafPool.mesh.setColorAt(slot, _ec);
      if (leafPool.mesh.instanceColor) leafPool.mesh.instanceColor.needsUpdate = true;
    }
  };

  if (treeType === 'bulbous') {
    // ---- BULBOUS TREE: Lush multi-layered rounded ornamental dome (12 cards) ----
    // Core volume layer (2 deep inner cards eliminating empty interior gaps)
    putBillboard(0,  0.00 * s, 1.85 * s,  0.00 * s, 1.38 * leafScale, 1.18 * leafScale, 0.56, -0.4);
    putBillboard(1,  0.04 * s, 2.30 * s, -0.04 * s, 1.28 * leafScale, 1.12 * leafScale, 0.68, -0.2);

    // Lower rounded skirt ring (4 cards overhanging the primary limbs)
    for (let i = 0; i < 4; i++) {
      const a = hue * 6.283 + i * (Math.PI * 0.5) + 0.15;
      const r = (0.86 + 0.12 * ((hue * 7.3 + i * 0.41) % 1)) * s;
      const y = (1.58 + 0.18 * ((hue * 5.9 + i * 0.63) % 1)) * s;
      putBillboard(2 + i, Math.cos(a) * r, y, Math.sin(a) * r,
        1.08 * leafScale, 0.94 * leafScale, 0.78, (i % 2 ? 0.25 : -0.15));
    }

    // Mid fullness ring (4 cards offset 45° for dense undulating bulbous profile)
    for (let i = 0; i < 4; i++) {
      const a = hue * 6.283 + i * (Math.PI * 0.5) + Math.PI * 0.25;
      const r = (0.74 + 0.12 * ((hue * 4.7 + i * 0.57) % 1)) * s;
      const y = (2.18 + 0.18 * ((hue * 6.1 + i * 0.37) % 1)) * s;
      putBillboard(6 + i, Math.cos(a) * r, y, Math.sin(a) * r,
        1.04 * leafScale, 0.92 * leafScale, 0.91, (i % 2 ? 0.4 : 0.1));
    }

    // Sunlit crown cap (2 top cards catching warm sky & directional sunlight)
    putBillboard(10, -0.26 * s, 2.68 * s,  0.22 * s, 0.96 * leafScale, 0.84 * leafScale, 0.98, 0.55);
    putBillboard(11,  0.28 * s, 2.78 * s, -0.20 * s, 0.92 * leafScale, 0.82 * leafScale, 1.00, 0.70);
  } else if (arch === 'conifer') {
    // ---- CLUSTER CONIFER: 5 tiered evergreen bough whorls spiraling to spire (10 cards) ----
    for (let tier = 0; tier < 5; tier++) {
      const t = tier / 4; // 0 = bottom wide skirt, 1 = top pointed spire
      const ly = (0.95 + t * 2.30) * s;
      const spread = (0.62 - t * 0.48) * s;
      const cardR = (1.16 - t * 0.58) * leafScale;
      const a0 = hue * 6.283 + tier * 2.15;
      const ao = 0.62 + t * 0.38;
      putBillboard(tier * 2,
        Math.cos(a0) * spread, ly, Math.sin(a0) * spread,
        cardR, cardR * 0.72, ao, -0.2 + t * 0.6);
      putBillboard(tier * 2 + 1,
        Math.cos(a0 + Math.PI) * spread * 0.85, ly + 0.14 * s, Math.sin(a0 + Math.PI) * spread * 0.85,
        cardR * 0.92, cardR * 0.68, Math.min(1.0, ao + 0.08), 0.1 + t * 0.6);
    }
  } else if (arch === 'weep') {
    // ---- CLUSTER WEEPING: Arching upper dome + 12 cascading hanging twigs & curtains (14 cards) ----
    putBillboard(0, 0, 1.98 * s, 0, 1.24 * leafScale, 1.05 * leafScale, 0.65, -0.2);
    putBillboard(1, 0.15 * s, 2.48 * s, -0.12 * s, 1.12 * leafScale, 0.94 * leafScale, 0.96, 0.45);
    let li = 2;
    let ti = 0;
    const twigSlots = rec.slots.twig || [];
    for (let k = 0; k < nBranch; k++) {
      const b = ends[k];
      const baseA = Math.atan2(b.dz, b.dx);
      for (let j = 0; j < 3; j++) {
        const f1 = (hue * 9.31 + k * 1.73 + j * 0.47) % 1;
        const f2 = (hue * 4.17 + k * 2.29 + j * 0.91) % 1;
        const u = [0.52, 0.78, 1.0][j];
        const ox = b.dx * b.L * u, oy = b.hy + b.dy * b.L * u, oz = b.dz * b.L * u;
        const ta = baseA + (f1 - 0.5) * 1.35;
        const pt = 1.75 + f2 * 0.52;
        const st2 = Math.sin(pt);
        _dv.set(st2 * Math.cos(ta), Math.cos(pt), st2 * Math.sin(ta));
        const lt = (0.48 + f1 * 0.36) * s;
        const tx = ox + _dv.x * lt, ty = oy + _dv.y * lt, tz = oz + _dv.z * lt;
        // Drooping twig cylinder
        _evL.set(ox + _dv.x * lt * 0.5, oy + _dv.y * lt * 0.5, oz + _dv.z * lt * 0.5).applyQuaternion(bodyQ);
        _eqL.setFromUnitVectors(_UP, _dv);
        _eqW.copy(bodyQ).multiply(_eqL);
        _em.compose(_ev.set(p.x + _evL.x, p.y + _evL.y, p.z + _evL.z), _eqW, _es.set(s * 0.48, lt, s * 0.48));
        const ts = twigSlots[ti++];
        if (ts >= 0) {
          naturePools.treeTwig.mesh.setMatrixAt(ts, _em);
          markInstanceRange(naturePools.treeTwig.mesh, ts);
        }
        // Cascading vertical leaf-curtain billboard at twig tip
        putBillboard(li++, tx, ty - 0.12 * s, tz,
          0.76 * leafScale, 1.02 * leafScale, 0.72 + j * 0.11, (j - 1) * 0.3);
      }
    }
  } else if (arch !== 'snag') {
    // ---- CLUSTER BROADLEAF: Irregular airy woodland crown around forked limbs (10 cards) ----
    // Deep inner crown core (2 cards)
    putBillboard(0,  0.00 * s, 1.88 * s,  0.00 * s, 1.26 * leafScale, 1.08 * leafScale, 0.58, -0.35);
    putBillboard(1,  0.14 * s, 2.38 * s, -0.10 * s, 1.18 * leafScale, 1.02 * leafScale, 0.84, 0.15);

    // 2 asymmetric foliage cards per forked limb tip (6 cards)
    let li = 2;
    for (let k = 0; k < Math.min(3, ends.length); k++) {
      const t = ends[k];
      const perpX = -t.dz, perpZ = t.dx;
      putBillboard(li++, t.x + perpX * 0.28 * s, t.y + 0.18 * s, t.z + perpZ * 0.28 * s,
        1.06 * leafScale, 0.90 * leafScale, 0.80, -0.1 + k * 0.15);
      putBillboard(li++, t.x * 1.12 - perpX * 0.26 * s, t.y + 0.46 * s, t.z * 1.12 - perpZ * 0.26 * s,
        0.96 * leafScale, 0.84 * leafScale, 0.94, 0.35);
    }

    // Irregular sunlit upper crown puffs (2 cards)
    const apexA = hue * 6.283 + 1.1;
    putBillboard(8, Math.cos(apexA) * 0.48 * s, 2.74 * s, Math.sin(apexA) * 0.48 * s,
      0.98 * leafScale, 0.86 * leafScale, 0.98, 0.55);
    putBillboard(9, -Math.cos(apexA) * 0.36 * s, 2.90 * s, -Math.sin(apexA) * 0.36 * s,
      0.88 * leafScale, 0.78 * leafScale, 1.00, 0.72);
  }

  rec._leafPainted = true;
}

// ============================================================
// TK hooks (called from tk.js — identical physics across all trees)
// ============================================================
function natureGrab(rec) {
  rec.state = 'held';
  rec.restT = 0;
  ensureNatureBody(rec);
  rec.body.type = CANNON.Body.KINEMATIC;
  rec.body.allowSleep = false;
}

function natureRelease(rec, speed) {
  const b = rec.body;
  const gentle = speed < 1.35;
  if (rec.kind === 'tree' && (gentle || speed < 2.4)) {
    // Replanted cleanly upright on the terrain at the release spot
    const gy = heightAt(b.position.x, b.position.z);
    b.position.set(b.position.x, gy + TREE_PHYSICS_SPEC.trunkHalfH * rec.scale, b.position.z);
    b.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), rec.rot);
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b.type = CANNON.Body.STATIC;
    rec.pos.x = b.position.x; rec.pos.y = b.position.y; rec.pos.z = b.position.z;
    rec.quat.x = b.quaternion.x; rec.quat.y = b.quaternion.y; rec.quat.z = b.quaternion.z; rec.quat.w = b.quaternion.w;
    removeNatureBody(rec);
    rec.state = 'standing';
    rec.restT = 0;
    writeNatureMatrix(rec);
    return;
  }
  if (gentle) {
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b.type = CANNON.Body.STATIC;
    rec.pos.x = b.position.x; rec.pos.y = b.position.y; rec.pos.z = b.position.z;
    rec.quat.x = b.quaternion.x; rec.quat.y = b.quaternion.y; rec.quat.z = b.quaternion.z; rec.quat.w = b.quaternion.w;
    removeNatureBody(rec);
    rec.state = rec.kind === 'tree' ? 'fallen' : 'resting';
    rec.restT = 0;
    writeNatureMatrix(rec);
    return;
  }
  // Hard release — dynamic compound physics takes over
  rec.state = 'dynamic';
  rec.restT = 0;
  ensureNatureBody(rec);
  b.type = CANNON.Body.DYNAMIC;
  b.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(b);
  if (rec.kind === 'tree') {
    b.angularVelocity.x += (Math.random() - 0.5) * 2.5;
    b.angularVelocity.z += (Math.random() - 0.5) * 3.5;
  }
}

function natureShove(rec) {
  ensureNatureBody(rec);
  const b = rec.body;
  b.type = CANNON.Body.DYNAMIC;
  b.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(b);
  rec.state = 'dynamic';
  rec.restT = 0;
  camera.getWorldDirection(_ev);
  const power = 10 + rec.mass * 0.22;
  b.velocity.x += _ev.x * power;
  b.velocity.y += _ev.y * power + 3;
  b.velocity.z += _ev.z * power;
  b.angularVelocity.x += (Math.random() - 0.5) * 7;
  b.angularVelocity.z += (Math.random() - 0.5) * 7;
}

function onNatureCollide(rec, e) {
  if (rec.dead || rec.state === 'held') return;
  const contact = e.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const impact = Math.abs(contact.getImpactVelocityAlongNormal());
  if (impact < 5) return;
  const p = rec.body.position;
  fxImpact(p.x, p.y, p.z, impact);
  const other = contact.bi === rec.body ? contact.bj : contact.bi;
  const hitBlock = typeof buildingBlockFromContact === 'function'
    ? buildingBlockFromContact(other, e) : (other && other.__buildingBlock);
  if (hitBlock && typeof hitBuildingBlock === 'function') {
    hitBuildingBlock(hitBlock, impact, p);
  }
  if (impact > rec.breakImpact) breakNature(rec, impact);
}

function onNatureImpact(rec, impact) {
  if (rec.dead || impact < 4) return;
  const p = rec.body.position;
  fxImpact(p.x, p.y, p.z, impact);
  if (impact > rec.breakImpact) breakNature(rec, impact);
}

// When a tree shatters from a massive impact, scatter dynamic wood & leaf debris props
function spawnTreeDebris(rec) {
  if (typeof createProp !== 'function') return;
  const p = rec.body.position, q = rec.body.quaternion;
  const s = rec.scale;
  const leafScale = s * (0.85 + rec.hue * 0.45);
  const bodyQ = _eq.set(q.x, q.y, q.z, q.w);
  const bv = rec.body.velocity;
  const rng = Math.random;

  const snag = rec.archetype === 'snag';
  const nLeaf = snag ? 2 : (rec.treeType === 'bulbous' || rec.detail) ? 12 : 9;
  for (let i = 0; i < nLeaf; i++) {
    const a = rng() * Math.PI * 2, rr = Math.sqrt(rng());
    _dv.set(Math.cos(a) * rr * leafScale * 1.6,
      TREE_PHYSICS_SPEC.canopyOffY * s + (rng() - 0.5) * leafScale * 1.4,
      Math.sin(a) * rr * leafScale * 1.6).applyQuaternion(bodyQ);
    const prop = createProp('leaf', p.x + _dv.x, p.z + _dv.z,
      p.y + _dv.y - 0.07, rng, { debris: true });
    if (!prop) break;
    prop.body.velocity.set(
      _dv.x * 0.8 + bv.x * 0.5 + (rng() - 0.5) * 3,
      1.5 + rng() * 3 + bv.y * 0.5,
      _dv.z * 0.8 + bv.z * 0.5 + (rng() - 0.5) * 3);
    prop.body.angularVelocity.set((rng() - 0.5) * 9, (rng() - 0.5) * 9, (rng() - 0.5) * 9);
    prop.body.wakeUp();
  }

  const nBranch = snag ? 5 : 4;
  for (let i = 0; i < nBranch; i++) {
    const a = rng() * Math.PI * 2;
    const hy = (0.6 + rng() * 0.9) * s;
    const out = (0.5 + rng() * 0.9) * s;
    _dv.set(Math.cos(a) * out, hy + (rng() - 0.5) * 0.6 * s, Math.sin(a) * out).applyQuaternion(bodyQ);
    const prop = createProp('branch', p.x + _dv.x, p.z + _dv.z,
      p.y + _dv.y - 0.14, rng, { debris: true });
    if (!prop) break;
    prop.body.quaternion.setFromEuler(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
    prop.body.velocity.set(
      _dv.x * 0.7 + bv.x * 0.5 + (rng() - 0.5) * 4,
      2 + rng() * 3.5 + bv.y * 0.5,
      _dv.z * 0.7 + bv.z * 0.5 + (rng() - 0.5) * 4);
    prop.body.angularVelocity.set((rng() - 0.5) * 12, (rng() - 0.5) * 12, (rng() - 0.5) * 12);
    prop.body.wakeUp();
  }
}

function breakNature(rec) {
  if (rec.dead) return;
  const s = rec.scale;
  if (rec.kind === 'tree') {
    spawnTreeDebris(rec);
    addResource('wood', 3 + Math.floor(s * 3));
    addResource('fiber', 1 + Math.floor(s));
    awardTkXp(8 + rec.mass * 0.2);
  } else if (rec.kind === 'rock') {
    addResource('stone', 2 + Math.floor(s * 2));
    awardTkXp(6 + rec.mass * 0.15);
  } else {
    addResource('fiber', 2 + Math.floor(s * 2));
    awardTkXp(4 + rec.mass * 0.1);
  }
  removeNatureRecord(rec, true);
}

// ============================================================
// per-frame nature physics + player colliders + compound TK raycast
// ============================================================
function updateNaturePhysics(dt) {
  if (!_activeNature.size) return;
  for (const rec of Array.from(_activeNature)) {
    const b = rec.body;
    const active = rec.bodyAdded && (b.type === CANNON.Body.DYNAMIC || b.type === CANNON.Body.KINEMATIC);
    if (!active) { if (!rec.bodyAdded) _activeNature.delete(rec); continue; }
    writeNatureMatrix(rec);
    if (b.type !== CANNON.Body.DYNAMIC) continue;

    const p = b.position;
    const groundH = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : heightAt(p.x, p.z);
    let isFlat = true;
    if (typeof settleDynamicBodyOnGround === 'function') {
      const gRes = settleDynamicBodyOnGround(b, groundH, dt, { noSleep: true });
      if (gRes.impact > 3) onNatureImpact(rec, gRes.impact);
      isFlat = gRes.isFlat;
    } else {
      const floor = groundH + rec.clearance;
      if (p.y < floor) {
        const impact = -b.velocity.y;
        p.y = floor;
        if (b.velocity.y < 0) b.velocity.y = impact > 2.8 ? impact * 0.1 : 0;
        if (impact > 3) onNatureImpact(rec, impact);
        b.velocity.x *= 0.86; b.velocity.z *= 0.86;
        b.angularVelocity.x *= 0.78; b.angularVelocity.y *= 0.75; b.angularVelocity.z *= 0.78;
      }
    }

    const speed2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
    const spin2 = b.angularVelocity.x * b.angularVelocity.x
                + b.angularVelocity.y * b.angularVelocity.y
                + b.angularVelocity.z * b.angularVelocity.z;
    const canPark = isFlat || (b._edgeWaitT || 0) >= 1.6;
    if (canPark && speed2 < 0.08 && spin2 < 0.12) rec.restT += dt;
    else rec.restT = 0;
    if (rec.restT > 0.65) parkNature(rec);
  }
}

function parkNature(rec) {
  const b = rec.body;
  b.velocity.set(0, 0, 0);
  b.angularVelocity.set(0, 0, 0);
  b.type = CANNON.Body.STATIC;
  removeNatureBody(rec);
  rec.restT = 0;
  if (rec.kind === 'tree') {
    const q = b.quaternion;
    const dot = 1 - 2 * (q.x * q.x + q.z * q.z);
    if (dot > 0.72) {
      const gy = heightAt(b.position.x, b.position.z);
      b.position.set(b.position.x, gy + TREE_PHYSICS_SPEC.trunkHalfH * rec.scale, b.position.z);
      b.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), rec.rot);
      rec.state = 'standing';
    } else {
      rec.state = 'fallen';
    }
  } else {
    rec.state = 'resting';
  }
  rec.pos.x = b.position.x; rec.pos.y = b.position.y; rec.pos.z = b.position.z;
  rec.quat.x = b.quaternion.x; rec.quat.y = b.quaternion.y; rec.quat.z = b.quaternion.z; rec.quat.w = b.quaternion.w;
  writeNatureMatrix(rec);
}

function natureColliders(px, pz, y0, y1) {
  const out = [];
  const pr = PLAYER_RADIUS * 0.6;
  for (const rec of natureRecords) {
    if (rec.dead) continue;
    const p = rec._body ? rec._body.position : rec.pos;
    let r, cy0, cy1;
    if (rec.kind === 'tree' && rec.state === 'standing') {
      const gy = p.y - TREE_PHYSICS_SPEC.trunkHalfH * rec.scale;
      r = 0.5 * rec.scale;
      cy0 = gy; cy1 = gy + 3.1 * rec.scale;
    } else {
      r = rec.kind === 'tree' ? 1.35 * rec.scale : rec.radius;
      cy0 = p.y - r; cy1 = p.y + r;
    }
    if (cy1 < y0 || cy0 > y1) continue;
    const dx = px - p.x, dz = pz - p.z;
    const rr = r + pr;
    if (dx * dx + dz * dz < rr * rr) out.push({ x: p.x, z: p.z, r: rr, y0: cy0, y1: cy1, rec });
  }
  return out;
}

// Helper: ray vs sphere distance (returns entry distance >= 0, or -1 on miss)
function _rayHitSphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r, maxDist) {
  const tx = cx - ox, ty = cy - oy, tz = cz - oz;
  const proj = tx * dx + ty * dy + tz * dz;
  if (proj + r < 0 || proj - r > maxDist) return -1;
  const rx = ox + dx * proj - cx;
  const ry = oy + dy * proj - cy;
  const rz = oz + dz * proj - cz;
  const perp2 = rx * rx + ry * ry + rz * rz;
  if (perp2 > r * r) return -1;
  const dist = Math.max(0.1, proj - Math.sqrt(r * r - perp2));
  return dist <= maxDist ? dist : -1;
}

// Analytic raycast directly against the physics colliders (decoupled from
// visual foliage billboards):
//   • Standing trees: exact compound collider (trunk capsule + canopy sphere)
//   • Fallen/dynamic trees: rotated canopy sphere + generous trunk reach
//   • Rocks/bushes: tightened body sphere
function natureRaycast(origin, dir, maxDist) {
  let best = null;
  const offer = (rec, dist) => {
    if (best && dist >= best.dist) return;
    best = {
      kind: 'nature', rec, dist, body: rec._body,
      point: new THREE.Vector3(origin.x + dir.x * dist, origin.y + dir.y * dist, origin.z + dir.z * dist),
    };
  };
  for (const rec of natureRecords) {
    if (rec.dead) continue;
    const p = rec._body ? rec._body.position : rec.pos;
    if (rec.kind === 'tree' && rec.state === 'standing') {
      // 1) Trunk vertical capsule (matches Shape 0)
      const r = rec.hitR, y0 = p.y - rec.hitHH, y1 = p.y + rec.hitHH;
      let hit = -1;
      const feat = (t, dd) => {
        if (dd >= r * r) return;
        const half = Math.sqrt(r * r - dd);
        const e = Math.max(0, t - half);
        if (t + half <= 0 || e > maxDist) return;
        if (hit < 0 || e < hit) hit = e;
      };
      const hd = dir.x * dir.x + dir.z * dir.z;
      if (hd > 1e-8) {
        const t = ((p.x - origin.x) * dir.x + (p.z - origin.z) * dir.z) / hd;
        const hx = origin.x + dir.x * t - p.x;
        const hz = origin.z + dir.z * t - p.z;
        const hy = origin.y + dir.y * t;
        const yc = Math.max(y0, Math.min(y1, hy));
        feat(t, hx * hx + hz * hz + (hy - yc) * (hy - yc));
      }
      for (const ey of [y0, y1]) {
        const wx = p.x - origin.x, wy = ey - origin.y, wz = p.z - origin.z;
        const t = wx * dir.x + wy * dir.y + wz * dir.z;
        const px = wx - dir.x * t, py = wy - dir.y * t, pz = wz - dir.z * t;
        feat(t, px * px + py * py + pz * pz);
      }

      // 2) Compound Canopy sphere (matches Shape 1 — lets player seize the whole tree
      //    by aiming at either the trunk or the canopy with zero billboard raycast cost)
      const ch = _rayHitSphere(
        origin.x, origin.y, origin.z, dir.x, dir.y, dir.z,
        p.x, p.y + rec.canopyOffY, p.z, rec.canopyR, maxDist
      );
      if (ch >= 0 && (hit < 0 || ch < hit)) hit = ch;

      if (hit >= 0) offer(rec, Math.max(0.1, hit));
      continue;
    }

    if (rec.kind === 'tree') {
      // Moved / fallen tree: test both body-center sphere and rotated canopy sphere
      let hit = _rayHitSphere(
        origin.x, origin.y, origin.z, dir.x, dir.y, dir.z,
        p.x, p.y, p.z, rec.targetRadius, maxDist
      );
      const q = rec._body ? rec._body.quaternion : rec.quat;
      _ev2.set(0, rec.canopyOffY, 0).applyQuaternion(_eq.set(q.x, q.y, q.z, q.w));
      const ch = _rayHitSphere(
        origin.x, origin.y, origin.z, dir.x, dir.y, dir.z,
        p.x + _ev2.x, p.y + _ev2.y, p.z + _ev2.z, rec.canopyR * 1.15, maxDist
      );
      if (ch >= 0 && (hit < 0 || ch < hit)) hit = ch;
      if (hit >= 0) offer(rec, hit);
      continue;
    }

    // Rocks and bushes: tightened sphere around body center
    const d = _rayHitSphere(
      origin.x, origin.y, origin.z, dir.x, dir.y, dir.z,
      p.x, p.y, p.z, rec.hitR, maxDist
    );
    if (d >= 0) offer(rec, d);
  }
  return best;
}

// Visual meshes (leaf billboards, branches, twigs) are strictly decoupled from
// physical collision & TK targeting — return empty list so tk.js never performs
// multi-body crown detachment or expensive per-triangle billboard raycasts.
function naturePartHitMeshes() {
  return [];
}

function treePartFromHit(mesh, instanceId) {
  const trunkPool = naturePools.treeTrunk;
  if (trunkPool && trunkPool.mesh === mesh) {
    const rec = trunkPool.slots[instanceId];
    if (!rec || rec.dead || rec.kind !== 'tree') return null;
    return { trunk: true, nature: rec };
  }
  return null;
}

function detachNaturePart() {
  return null;
}

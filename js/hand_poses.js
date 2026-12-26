// ============================================================
// hand_poses.js — Articulated First-Person Hand Rig & Per-Ability
// Finger Animation Engine (zero-build vanilla JS, Three.js r149)
//
// Exposes global `HandPoses`:
//   - buildMaterials()              -> paired procedural PBR matte materials
//   - buildArmRig(side, mats)       -> articulated anatomical arm + watertight sleeve cap
//   - update(dt, state)             -> zero-alloc damped per-finger/wrist/forearm pose blender
//   - triggerSlotTransition(slot)   -> tactile wrist dip/turn on hotbar switches
//   - getDebugState()               -> lightweight pose snapshot for inspection/tests
// ============================================================

(function initHandPoses(global) {
  'use strict';

  const NEAR_SAFE_Z = -0.145;
  const PALM_L = 0.072;
  const PALM_W = 0.064;
  const PALM_H = 0.020;

  const REST_POS_L = [-0.208, -0.220, -0.174];
  const REST_POS_R = [ 0.208, -0.214, -0.170];
  const REST_ROT_L = [-0.06,  0.20,  0.14];
  const REST_ROT_R = [-0.05, -0.20, -0.14];

  // Index -> middle -> ring -> pinky (u in right-hand canonical space: -X inner thumb, +X outer pinky)
  const FINGER_SPECS = [
    { name: 'index',  u: -0.365, l1: 0.0285, l2: 0.0195, l3: 0.0155, r: 0.0074, zOff: -0.001, yOff:  0.0004, baseSplay: -0.08, idleCurl: 0.16 },
    { name: 'middle', u: -0.118, l1: 0.0320, l2: 0.0218, l3: 0.0168, r: 0.0078, zOff: -0.004, yOff:  0.0018, baseSplay: -0.01, idleCurl: 0.27 },
    { name: 'ring',   u:  0.132, l1: 0.0285, l2: 0.0196, l3: 0.0154, r: 0.0073, zOff: -0.001, yOff:  0.0005, baseSplay:  0.05, idleCurl: 0.39 },
    { name: 'pinky',  u:  0.375, l1: 0.0228, l2: 0.0158, l3: 0.0134, r: 0.0064, zOff:  0.006, yOff: -0.0018, baseSplay:  0.12, idleCurl: 0.52 },
  ];

  // Deterministic hash noise for procedural textures (zero external files)
  function _hash2(x, y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }
  function _smoothNoise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = _hash2(ix, iy), b = _hash2(ix + 1, iy);
    const c = _hash2(ix, iy + 1), d = _hash2(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }
  function _fbm(x, y) {
    return _smoothNoise(x, y) * 0.55 + _smoothNoise(x * 2.03, y * 2.03) * 0.30 + _smoothNoise(x * 4.11, y * 4.11) * 0.15;
  }

  function _getMaxAniso() {
    if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
      return Math.min(4, renderer.capabilities.getMaxAnisotropy());
    }
    return 1;
  }

  function _heightToNormalTex(size, height, strength) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const d = img.data;
    const st = strength || 2.0;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size;
        const xp = (x + 1) % size;
        const dx = (height[y * size + xp] - height[y * size + xm]) * st;
        const dy = (height[yp * size + x] - height[ym * size + x]) * st;
        let nx = -dx, ny = -dy, nz = 1.0;
        const inv = 1.0 / Math.hypot(nx, ny, nz);
        const idx = (y * size + x) * 4;
        d[idx]     = Math.round((nx * inv * 0.5 + 0.5) * 255);
        d[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
        d[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = _getMaxAniso();
    tex.needsUpdate = true;
    return tex;
  }

  function _bytesToTex(size, data, isColor) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    img.data.set(data);
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    if (isColor && typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = _getMaxAniso();
    tex.needsUpdate = true;
    return tex;
  }

  function _registerSyncMat(m, envScale) {
    if (!m || !m.isMeshStandardMaterial) return;
    if (!m.userData) m.userData = {};
    m.userData.pbrEnvScale = envScale;
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
      MAT_PIPELINE_SYNC_MATS.add(m);
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }
  }

  // =========================================================================
  // 1. PAIRED PROCEDURAL PBR MATERIALS (HalfFloat HDR + ACES matte-grounded)
  // =========================================================================
  function buildMaterials() {
    const S = 256; // fast init on GTX 1050 Ti with crisp close-up texel density

    // --- A) Skin PBR (pores, warm-to-cool knuckle shift, subtle veins/creases) ---
    const skinH = new Float32Array(S * S);
    const skinCol = new Uint8ClampedArray(S * S * 4);
    const skinRgh = new Uint8ClampedArray(S * S * 4);
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const n = _fbm(u * 10, v * 10);
        const pore = _smoothNoise(u * 48, v * 48);
        const fine = _hash2(x * 1.3, y * 1.7);
        // Subtle horizontal knuckle creases & soft vertical tension lines
        const crease = Math.pow(Math.abs(Math.sin(v * Math.PI * 10 + n * 1.2)), 14) * 0.22;
        // Faint cool subcutaneous vein streak
        const veinBand = Math.exp(-Math.pow((Math.sin(u * Math.PI * 4 + v * 1.8 + n * 1.1)), 2) * 58) * (1 - v) * 0.45;
        // Subtle rosy warm shift near distal tip (v -> 0.85+)
        const tipWarm = Math.max(0, (v - 0.65) / 0.35) * 0.14;

        const h = 0.5 + pore * 0.24 + fine * 0.08 - crease * 0.9;
        skinH[y * S + x] = h;

        const r = Math.min(255, Math.max(0, Math.round(196 + (n - 0.5) * 18 + tipWarm * 36 - crease * 28 - veinBand * 24)));
        const g = Math.min(255, Math.max(0, Math.round(149 + (n - 0.5) * 15 - tipWarm * 6 - crease * 24 - veinBand * 12)));
        const b = Math.min(255, Math.max(0, Math.round(122 + (n - 0.5) * 14 - tipWarm * 10 - crease * 18 + veinBand * 10)));
        const idx = (y * S + x) * 4;
        skinCol[idx] = r; skinCol[idx + 1] = g; skinCol[idx + 2] = b; skinCol[idx + 3] = 255;

        const rv = Math.round((0.68 + (1 - pore) * 0.12 + crease * 0.18) * 255);
        skinRgh[idx] = skinRgh[idx + 1] = skinRgh[idx + 2] = rv; skinRgh[idx + 3] = 255;
      }
    }
    const skin = new THREE.MeshStandardMaterial({
      map: _bytesToTex(S, skinCol, true),
      normalMap: _heightToNormalTex(S, skinH, 1.35),
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: _bytesToTex(S, skinRgh, false),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.30,
      side: THREE.FrontSide,
    });

    // --- B) Tactical Fingerless Glove Wrap (pebbled leather/canvas + stitch line) ---
    const gloveH = new Float32Array(S * S);
    const gloveCol = new Uint8ClampedArray(S * S * 4);
    const gloveRgh = new Uint8ClampedArray(S * S * 4);
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const peb = _smoothNoise(u * 38, v * 38);
        const weave = (Math.sin(u * Math.PI * 64) * Math.sin(v * Math.PI * 64)) * 0.5 + 0.5;
        const wear = _fbm(u * 7 + 3.1, v * 7 + 1.4);
        // Double stitch ridge near top & bottom borders
        const stitchBorder = (Math.abs(v - 0.08) < 0.012 || Math.abs(v - 0.92) < 0.012);
        const stitchDash = stitchBorder && (Math.sin(u * Math.PI * 44) > 0.25);

        const h = peb * 0.45 + weave * 0.18 + (stitchDash ? 0.55 : 0);
        gloveH[y * S + x] = h;

        const base = 36 + wear * 12 + peb * 8 + weave * 4;
        const sr = stitchDash ? 26 : 0;
        const idx = (y * S + x) * 4;
        gloveCol[idx]     = Math.min(255, Math.round(base + sr));
        gloveCol[idx + 1] = Math.min(255, Math.round(base + 2 + sr));
        gloveCol[idx + 2] = Math.min(255, Math.round(base + 6 + sr * 0.8));
        gloveCol[idx + 3] = 255;

        const rv = Math.round((0.80 + (1 - peb) * 0.12 - (stitchDash ? 0.06 : 0)) * 255);
        gloveRgh[idx] = gloveRgh[idx + 1] = gloveRgh[idx + 2] = rv; gloveRgh[idx + 3] = 255;
      }
    }
    const glove = new THREE.MeshStandardMaterial({
      map: _bytesToTex(S, gloveCol, true),
      normalMap: _heightToNormalTex(S, gloveH, 2.2),
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: _bytesToTex(S, gloveRgh, false),
      roughness: 1.0,
      metalness: 0.02,
      emissive: new THREE.Color(0x1fb6d4),
      emissiveIntensity: 0.0,
      envMapIntensity: 0.26,
      side: THREE.FrontSide,
    });

    // --- C) Dark Matte Ripstop Tactical Jacket Sleeve ---
    const slvH = new Float32Array(S * S);
    const slvCol = new Uint8ClampedArray(S * S * 4);
    const slvRgh = new Uint8ClampedArray(S * S * 4);
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const ripX = ((x % 16) === 0 || (x % 16) === 1) ? 0.35 : 0;
        const ripY = ((y % 16) === 0 || (y % 16) === 1) ? 0.35 : 0;
        const twill = Math.sin((u + v) * Math.PI * 56) * 0.12 + 0.5;
        const fold = Math.sin(v * Math.PI * 6 + _fbm(u * 4, v * 4) * 2.2) * 0.18;
        const wear = _fbm(u * 5 + 9.2, v * 5 + 4.7);

        slvH[y * S + x] = twill * 0.32 + Math.max(ripX, ripY) * 0.45 + fold * 0.6;

        const base = 36 + wear * 12 + fold * 14 + Math.max(ripX, ripY) * 5;
        const idx = (y * S + x) * 4;
        slvCol[idx]     = Math.min(255, Math.max(0, Math.round(base * 0.94)));
        slvCol[idx + 1] = Math.min(255, Math.max(0, Math.round(base * 1.04)));
        slvCol[idx + 2] = Math.min(255, Math.max(0, Math.round(base * 0.96)));
        slvCol[idx + 3] = 255;

        const rv = Math.round((0.90 + (1 - twill) * 0.06) * 255);
        slvRgh[idx] = slvRgh[idx + 1] = slvRgh[idx + 2] = rv; slvRgh[idx + 3] = 255;
      }
    }
    const sleeve = new THREE.MeshStandardMaterial({
      map: _bytesToTex(S, slvCol, true),
      normalMap: _heightToNormalTex(S, slvH, 2.0),
      normalScale: new THREE.Vector2(0.72, 0.72),
      roughnessMap: _bytesToTex(S, slvRgh, false),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.22,
      side: THREE.FrontSide,
    });

    const nail = new THREE.MeshStandardMaterial({
      color: 0xd9c2b2,
      roughness: 0.42,
      metalness: 0.0,
      envMapIntensity: 0.36,
      side: THREE.FrontSide,
    });

    const knucklePad = new THREE.MeshStandardMaterial({
      color: 0x1a1c20,
      roughness: 0.84,
      metalness: 0.04,
      envMapIntensity: 0.24,
      side: THREE.FrontSide,
    });

    const strap = new THREE.MeshStandardMaterial({
      color: 0x1c1f24,
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.22,
      side: THREE.FrontSide,
    });

    _registerSyncMat(skin, 0.30 / 0.73);
    _registerSyncMat(glove, 0.26 / 0.73);
    _registerSyncMat(sleeve, 0.22 / 0.73);
    _registerSyncMat(nail, 0.36 / 0.73);
    _registerSyncMat(knucklePad, 0.24 / 0.73);
    _registerSyncMat(strap, 0.22 / 0.73);

    return {
      skin,
      nail,
      glove,
      knucklePad,
      sleeve,
      strap,
      // Legacy aliases for player.js callers (head/weapon/emissive)
      hand: glove,
      leather: glove,
      glow: glove,
    };
  }

  // =========================================================================
  // 2. OUTWARD-WOUND PROCEDURAL ANATOMICAL GEOMETRY BUILDERS
  // =========================================================================
  function _finalizeGeo(pos, nrm, uv, idx) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (idx) g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  // Closed multi-station elliptical loft along Z with watertight caps at BOTH ends (outward CCW)
  function _buildClosedLoftZ(stations, segs, capProximal, capDistal) {
    const pos = [], nrm = [], uv = [], idx = [];
    const nS = stations.length;
    for (let si = 0; si < nS; si++) {
      const st = stations[si];
      for (let k = 0; k <= segs; k++) {
        const u = k / segs;
        const a = u * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const mod = st.modFn ? st.modFn(ca, sa, a) : null;
        const x = (st.cx || 0) + ca * st.rx + (mod ? mod[0] : 0);
        const y = (st.cy || 0) + sa * st.ry + (mod ? mod[1] : 0);
        const z = st.z + (mod && mod[2] ? mod[2] : 0);
        pos.push(x, y, z);
        nrm.push(ca, sa, 0);
        uv.push(u, st.v);
      }
    }
    const stride = segs + 1;
    // Outward winding check: rings increase in Z from distal (-Z) to proximal (+Z),
    // or handle sign cleanly via dz detection:
    const dz = stations[nS - 1].z - stations[0].z;
    for (let si = 0; si < nS - 1; si++) {
      const r0 = si * stride;
      const r1 = (si + 1) * stride;
      for (let k = 0; k < segs; k++) {
        if (dz > 0) {
          idx.push(r0 + k, r0 + k + 1, r1 + k + 1);
          idx.push(r0 + k, r1 + k + 1, r1 + k);
        } else {
          idx.push(r0 + k, r1 + k + 1, r0 + k + 1);
          idx.push(r0 + k, r1 + k, r1 + k + 1);
        }
      }
    }

    // Add watertight cap helper (+Z or -Z outward normal)
    const addCap = (ringIdx, facePlusZ) => {
      const st = stations[ringIdx];
      const base = pos.length / 3;
      const rStart = ringIdx * stride;
      pos.push(st.cx || 0, st.cy || 0, st.z);
      nrm.push(0, 0, facePlusZ ? 1 : -1);
      uv.push(0.5, 0.5);
      for (let k = 0; k < segs; k++) {
        const i0 = rStart + k;
        const i1 = rStart + k + 1;
        if (facePlusZ) idx.push(base, i0, i1);
        else idx.push(base, i1, i0);
      }
    };

    if (capDistal) addCap(0, dz < 0);
    if (capProximal) addCap(nS - 1, dz > 0);
    return _finalizeGeo(pos, nrm, uv, idx);
  }

  // Tapered phalanx segment along -Z (slightly overlaps parent joint so deep curl never pinches)
  function _buildPhalanxGeo(len, rBase, rTip, flatY, segs) {
    const stations = [
      { z: 0.0025,      rx: rBase * 0.96, ry: rBase * flatY * 0.96, v: 0.0 },
      { z: -len * 0.25, rx: rBase * 0.96, ry: rBase * flatY * 0.96, v: 0.25 },
      { z: -len * 0.58, rx: (rBase + rTip) * 0.49, ry: (rBase + rTip) * 0.49 * flatY, v: 0.58 },
      { z: -len * 0.88, rx: rTip * 1.02,  ry: rTip * flatY * 1.02,  v: 0.88 },
      { z: -len,        rx: rTip * 0.86,  ry: rTip * flatY * 0.86,  v: 1.0 },
    ];
    return _buildClosedLoftZ(stations, segs || 10, true, true);
  }

  // Sculpted anatomical palm loft (origin at wrist, extends -Z to -PALM_L)
  function _buildPalmGeo(side, isGlove) {
    const s = side;
    const expand = isGlove ? 0.0022 : 0;
    const zStart = isGlove ? 0.006 : 0.008;
    const zEnd = isGlove ? -PALM_L * 0.90 : -PALM_L;
    const stations = [];
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const z = zStart + (zEnd - zStart) * t;
      // Taper wider from wrist (0.025) to metacarpal knuckle ridge (0.035)
      const wMul = 0.78 + Math.sin(t * Math.PI * 0.65) * 0.28 + t * 0.08;
      const hMul = 1.0 - t * 0.14;
      const rx = (PALM_W * 0.5) * wMul + expand;
      const ry = (PALM_H * 0.5) * hMul + expand;
      stations.push({
        z,
        rx,
        ry,
        v: t,
        modFn: (ca, sa) => {
          let ox = 0, oy = 0, oz = 0;
          // Thenar (thumb) pad on inner (-s*X) palmar (-Y) heel
          const inner = Math.max(0, -s * ca);
          const palmar = Math.max(0, -sa);
          const dorsal = Math.max(0, sa);
          const thenar = Math.exp(-Math.pow((t - 0.34) * 3.8, 2)) * inner * palmar;
          oy -= thenar * 0.0072;
          ox -= s * thenar * 0.0045;
          // Hypothenar ridge on outer (+s*X) palmar (-Y) heel
          const outer = Math.max(0, s * ca);
          const hypo = Math.exp(-Math.pow((t - 0.40) * 3.2, 2)) * outer * palmar;
          oy -= hypo * 0.0038;
          // Subtle central palmar hollow
          if (sa < -0.25 && Math.abs(ca) < 0.45 && t > 0.35 && t < 0.85) {
            oy += 0.0022 * Math.sin(((t - 0.35) / 0.50) * Math.PI);
          }
          // Subtle 4 metacarpal knuckle domes across the distal dorsal ridge
          if (t > 0.72 && dorsal > 0.25) {
            const kWave = Math.pow(Math.abs(Math.cos(ca * Math.PI * 2.0)), 1.5);
            oy += kWave * dorsal * ((t - 0.72) / 0.28) * 0.0026;
          }
          // Subtle scalloped distal cut on fingerless glove shell
          if (isGlove && t > 0.88) {
            oz += Math.sin(ca * Math.PI * 2.0) * 0.0022 * ((t - 0.88) / 0.12);
          }
          return [ox, oy, oz];
        },
      });
    }
    return _buildClosedLoftZ(stations, 18, true, true);
  }

  // Sculpted matte woven jacket sleeve with WATERTIGHT proximal cap (+Z = +0.29) & wrist cuff seal
  function _buildSleeveGeo() {
    const stations = [
      { z: -0.022, rx: 0.031, ry: 0.025, v: 0.0 },  // cuffed wrist hem (sealed distal)
      { z: -0.008, rx: 0.033, ry: 0.027, v: 0.06 }, // rolled hem lip
      { z:  0.035, rx: 0.036, ry: 0.031, v: 0.22 },
      { z:  0.100, rx: 0.041, ry: 0.037, v: 0.32 },
      { z:  0.190, rx: 0.046, ry: 0.043, v: 0.50 },
      { z:  0.340, rx: 0.054, ry: 0.050, v: 0.72 },
      { z:  0.560, rx: 0.062, ry: 0.058, v: 0.84 },
      { z:  0.720, rx: 0.068, ry: 0.064, v: 1.00 }, // extra-long sleeve end (stays off-screen even on full lunge)
    ];
    // Add subtle longitudinal cloth fold ripples
    for (let i = 1; i < stations.length; i++) {
      const t = i / (stations.length - 1);
      stations[i].modFn = (ca, sa, a) => {
        const fold = (Math.sin(a * 3 + t * 4.5) * 0.0018 + Math.cos(a * 5 - t * 3.0) * 0.0010) * Math.sin(t * Math.PI);
        return [ca * fold, sa * fold, 0];
      };
    }
    return _buildClosedLoftZ(stations, 16, true, true);
  }

  // =========================================================================
  // 3. ARTICULATED ARM RIG BUILDER (compatible with player.js weaponGripPivot_R)
  // =========================================================================
  function _tagVM(obj) {
    obj.frustumCulled = false;
    obj.castShadow = false;
    obj.receiveShadow = true;
    return obj;
  }

  function _createNailMesh(rTip, mat) {
    const g = new THREE.CylinderGeometry(rTip * 0.62, rTip * 0.68, rTip * 1.18, 8, 1, false, -0.7, 1.4);
    g.rotateX(Math.PI * 0.5);
    const m = _tagVM(new THREE.Mesh(g, mat));
    return m;
  }

  function buildArmRig(side, mats) {
    const s = side < 0 ? -1 : 1;
    const sfx = s < 0 ? 'L' : 'R';

    const shoulder = new THREE.Group();
    shoulder.name = s < 0 ? 'rebelArmL' : 'rebelArmR';

    const forearmBone = new THREE.Group();
    forearmBone.name = 'forearm_' + sfx;
    shoulder.add(forearmBone);

    // 1) Sealed ripstop tactical jacket sleeve + stitched cuff rim + velcro strap
    const sleeveMesh = _tagVM(new THREE.Mesh(_buildSleeveGeo(), mats.sleeve));
    sleeveMesh.name = 'sleeve_' + sfx;
    forearmBone.add(sleeveMesh);

    const cuffRimGeo = new THREE.TorusGeometry(0.029, 0.0042, 8, 18);
    cuffRimGeo.scale(1.06, 0.88, 1.0);
    const cuffRim = _tagVM(new THREE.Mesh(cuffRimGeo, mats.strap));
    cuffRim.position.set(0, 0, -0.020);
    forearmBone.add(cuffRim);

    const strapGeo = new THREE.TorusGeometry(0.032, 0.0045, 6, 18);
    strapGeo.scale(1.08, 0.90, 1.8);
    const wristStrap = _tagVM(new THREE.Mesh(strapGeo, mats.strap));
    wristStrap.position.set(0, 0, -0.002);
    forearmBone.add(wristStrap);

    // Skin wrist bridge tucked inside sleeve cuff (zero gap on sharp wrist pitch)
    const wristBridgeGeo = _buildClosedLoftZ([
      { z: -0.036, rx: 0.024, ry: 0.016, v: 0.0 },
      { z: -0.010, rx: 0.025, ry: 0.017, v: 0.5 },
      { z:  0.020, rx: 0.027, ry: 0.019, v: 1.0 },
    ], 12, true, true);
    const wristBridge = _tagVM(new THREE.Mesh(wristBridgeGeo, mats.skin));
    forearmBone.add(wristBridge);

    // 2) Wrist pivot (weaponGripPivot_R parents directly here!)
    const wristBone = new THREE.Group();
    wristBone.name = 'wrist_' + sfx;
    wristBone.position.set(0, 0, -0.026);
    forearmBone.add(wristBone);

    const palmMarker = new THREE.Object3D();
    palmMarker.name = 'palmMarker_' + sfx;
    palmMarker.position.set(0, -0.012, -PALM_L * 0.62);
    wristBone.add(palmMarker);

    // Anatomical skin palm + fitted fingerless tactical glove shell
    const palmSkin = _tagVM(new THREE.Mesh(_buildPalmGeo(s, false), mats.skin));
    palmSkin.name = 'palmSkin_' + sfx;
    wristBone.add(palmSkin);

    const gloveShell = _tagVM(new THREE.Mesh(_buildPalmGeo(s, true), mats.glove));
    gloveShell.name = 'gloveShell_' + sfx;
    wristBone.add(gloveShell);

    // Subtle dorsal extensor tendon ridges + low-profile beveled knuckle pads flush on ridge
    const tendonGeo = new THREE.CapsuleGeometry(0.0020, 0.044, 4, 6);
    tendonGeo.rotateX(Math.PI * 0.5);
    const padGeo = new THREE.SphereGeometry(1, 10, 6);
    for (let i = 0; i < 4; i++) {
      const sp = FINGER_SPECS[i];
      const fx = s * sp.u * PALM_W;
      const tendon = _tagVM(new THREE.Mesh(tendonGeo, mats.glove));
      tendon.position.set(fx * 0.86, PALM_H * 0.44 + sp.yOff * 0.5, -PALM_L * 0.50);
      tendon.rotation.y = -s * sp.u * 0.16;
      wristBone.add(tendon);

      // Flush low-profile beveled dome pad seated directly into the dorsal metacarpal ridge
      const pad = _tagVM(new THREE.Mesh(padGeo, mats.knucklePad));
      pad.scale.set(0.0072, 0.0028, 0.0078);
      pad.position.set(fx * 0.96, PALM_H * 0.42 + sp.yOff, -PALM_L * 0.85 + sp.zOff);
      pad.rotation.set(0.10, -s * sp.u * 0.16, 0);
      wristBone.add(pad);
    }

    // 3) 4 Articulated Fingers (index -> middle -> ring -> pinky)
    const fingers = [];
    const jointGeo = new THREE.SphereGeometry(1, 8, 6);
    for (let i = 0; i < FINGER_SPECS.length; i++) {
      const sp = FINGER_SPECS[i];
      const mcp = new THREE.Group();
      mcp.name = sp.name + '_mcp_' + sfx;
      mcp.position.set(s * sp.u * PALM_W, sp.yOff, -PALM_L + sp.zOff);
      wristBone.add(mcp);

      // MCP knuckle sphere (seamless curl bridge)
      const j0 = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
      j0.scale.set(sp.r * 1.06, sp.r * 0.94, sp.r * 1.06);
      mcp.add(j0);

      // Proximal phalanx + snug fingerless glove base collar
      const proxMesh = _tagVM(new THREE.Mesh(_buildPhalanxGeo(sp.l1, sp.r * 1.02, sp.r * 0.90, 0.88, 10), mats.skin));
      mcp.add(proxMesh);

      const collarGeo = _buildPhalanxGeo(sp.l1 * 0.30, sp.r * 1.15, sp.r * 1.10, 0.92, 10);
      const collarMesh = _tagVM(new THREE.Mesh(collarGeo, mats.glove));
      collarMesh.position.z = 0.001;
      mcp.add(collarMesh);

      const pip = new THREE.Group();
      pip.name = sp.name + '_pip_' + sfx;
      pip.position.set(0, 0, -sp.l1);
      mcp.add(pip);

      const j1 = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
      j1.scale.set(sp.r * 0.94, sp.r * 0.86, sp.r * 0.94);
      pip.add(j1);

      const midMesh = _tagVM(new THREE.Mesh(_buildPhalanxGeo(sp.l2, sp.r * 0.90, sp.r * 0.78, 0.86, 10), mats.skin));
      pip.add(midMesh);

      const dip = new THREE.Group();
      dip.name = sp.name + '_dip_' + sfx;
      dip.position.set(0, 0, -sp.l2);
      pip.add(dip);

      const j2 = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
      j2.scale.set(sp.r * 0.82, sp.r * 0.76, sp.r * 0.82);
      dip.add(j2);

      const distMesh = _tagVM(new THREE.Mesh(_buildPhalanxGeo(sp.l3, sp.r * 0.78, sp.r * 0.62, 0.82, 10), mats.skin));
      dip.add(distMesh);

      const tipCap = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
      tipCap.position.set(0, -sp.r * 0.06, -sp.l3);
      tipCap.scale.set(sp.r * 0.56, sp.r * 0.44, sp.r * 0.52);
      dip.add(tipCap);

      // Curved dorsal fingernail plate
      const nail = _createNailMesh(sp.r * 0.72, mats.nail);
      nail.position.set(0, sp.r * 0.34, -sp.l3 * 0.72);
      nail.rotation.x = 0.08;
      dip.add(nail);

      fingers.push({ name: sp.name, mcp, pip, dip, spec: sp });
    }

    // 4) Opposable Thumb (CMC -> MCP -> IP + thumbnail)
    // ry=+s*0.42 abducts thumb ~25-30 deg away from index so it stays visible beside palm;
    // rz=+s*0.56 curves positive curl gently inward without over-folding under the palm.
    const bindRot = [-0.08, s * 0.42, s * 0.56];
    const tCmc = new THREE.Group();
    tCmc.name = 'thumb_cmc_' + sfx;
    tCmc.position.set(-s * (PALM_W * 0.44), -0.008, -0.020);
    tCmc.rotation.set(bindRot[0], bindRot[1], bindRot[2]);
    tCmc.userData.bindRot = bindRot;
    wristBone.add(tCmc);

    const tj0 = _tagVM(new THREE.Mesh(jointGeo, mats.glove));
    tj0.scale.set(0.0125, 0.0110, 0.0135);
    tCmc.add(tj0);

    const tMeta = _tagVM(new THREE.Mesh(_buildPhalanxGeo(0.024, 0.0118, 0.0098, 0.90, 10), mats.glove));
    tCmc.add(tMeta);

    const tMcp = new THREE.Group();
    tMcp.name = 'thumb_mcp_' + sfx;
    tMcp.position.set(0, 0, -0.024);
    tCmc.add(tMcp);

    const tj1 = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
    tj1.scale.set(0.0094, 0.0086, 0.0094);
    tMcp.add(tj1);

    const tProx = _tagVM(new THREE.Mesh(_buildPhalanxGeo(0.022, 0.0095, 0.0085, 0.88, 10), mats.skin));
    tMcp.add(tProx);

    const tIp = new THREE.Group();
    tIp.name = 'thumb_ip_' + sfx;
    tIp.position.set(0, 0, -0.022);
    tMcp.add(tIp);

    const tj2 = _tagVM(new THREE.Mesh(jointGeo, mats.skin));
    tj2.scale.set(0.0083, 0.0076, 0.0083);
    tIp.add(tj2);

    const tDist = _tagVM(new THREE.Mesh(_buildPhalanxGeo(0.0185, 0.0084, 0.0068, 0.84, 10), mats.skin));
    tIp.add(tDist);

    const tNail = _createNailMesh(0.0066, mats.nail);
    tNail.position.set(0, 0.0034, -0.0128);
    tNail.rotation.x = 0.06;
    tIp.add(tNail);

    const thumb = { cmc: tCmc, mcp: tMcp, ip: tIp, root: tCmc, prox: tMcp, dist: tIp };
    const restP = s < 0 ? REST_POS_L : REST_POS_R;
    const restR = s < 0 ? REST_ROT_L : REST_ROT_R;

    const pose = {
      px: restP[0], py: restP[1], pz: restP[2],
      rx: restR[0], ry: restR[1], rz: restR[2],
      forearmRoll: 0,
      wristX: 0.06, wristY: 0, wristZ: 0,
      mcp: [0.16, 0.27, 0.39, 0.52],
      pip: [0.22, 0.34, 0.46, 0.58],
      dip: [0.15, 0.24, 0.34, 0.44],
      splay: [-0.08, -0.01, 0.05, 0.12],
      tCmcX: 0, tCmcY: 0, tCmcZ: 0,
      tMcp: 0.18, tIp: 0.24,
      // Legacy scalar mirrors
      curl: 0.28, splayScalar: 0.14, thumbCurl: 0.26, thumbSpread: 0.34,
    };

    const arm = {
      side: s,
      shoulder,
      forearmBone,
      wristBone,
      wrist: wristBone,
      palmMarker,
      fingers,
      thumb,
      pose,
      _lastValidPos: new THREE.Vector3(restP[0], restP[1], restP[2]),
    };
    _writeArmBones(arm, 0, 0);
    return arm;
  }

  // =========================================================================
  // 4. PER-ABILITY & STATE POSE BLENDER (ZERO PER-FRAME ALLOCATIONS)
  // =========================================================================
  function _makeTarget() {
    return {
      px: 0, py: 0, pz: 0,
      rx: 0, ry: 0, rz: 0,
      forearmRoll: 0,
      wristX: 0.06, wristY: 0, wristZ: 0,
      mcp: [0, 0, 0, 0],
      pip: [0, 0, 0, 0],
      dip: [0, 0, 0, 0],
      splay: [0, 0, 0, 0],
      tCmcX: 0, tCmcY: 0, tCmcZ: 0,
      tMcp: 0.18, tIp: 0.24,
    };
  }
  const _tgtL = _makeTarget();
  const _tgtR = _makeTarget();

  let _lastSlot = -1;
  let _lastGravelVar = '';
  let _lastShieldState = 'idle';
  let _slotSwitchT = 0;
  let _shieldActT = 0;
  let _debugSnap = { slot: 0, gravelVariant: 'scatter', grabState: 'idle', charge01: 0, bashPulse: 0 };

  // Zero-alloc scratch math for two-handed sledgehammer IK/anchor lock
  const _ikAx = new THREE.Vector3();
  const _ikAy = new THREE.Vector3();
  const _ikAz = new THREE.Vector3();
  const _ikWantBack = new THREE.Vector3();
  const _ikPalmOff = new THREE.Vector3(0, -0.012, -0.026 - PALM_L * 0.62);
  const _ikPalmWorldOff = new THREE.Vector3();
  const _ikMat = new THREE.Matrix4();
  const _ikQuat = new THREE.Quaternion();
  const _ikPos = new THREE.Vector3();

  function _lockArmToShaftMarker(arm, targetPos, shaftDir, blendW) {
    const s = arm.side;
    // Right hand (s=+1): thumb side is -X, so +X = -shaftDir
    // Left hand  (s=-1): thumb side is +X, so +X = +shaftDir
    _ikAx.copy(shaftDir);
    if (s > 0) _ikAx.negate();
    if (_ikAx.lengthSq() < 1e-6) _ikAx.set(s < 0 ? 1 : -1, 0, 0);
    _ikAx.normalize();

    // Bias forearm/sleeve (+Z) back toward the player's own lower corner
    // so both proximal sleeve caps stay sealed outside/behind the frame edge.
    _ikWantBack.set(0.52 * s, -0.36, 0.78).normalize();
    const d = _ikWantBack.dot(_ikAx);
    _ikAz.copy(_ikWantBack).addScaledVector(_ikAx, -d);
    if (_ikAz.lengthSq() < 1e-4) {
      _ikAz.set(0.2 * s, -0.35, 0.91).normalize();
      const d2 = _ikAz.dot(_ikAx);
      _ikAz.addScaledVector(_ikAx, -d2);
    }
    _ikAz.normalize();

    // Right-handed basis: Y = Z x X
    _ikAy.crossVectors(_ikAz, _ikAx).normalize();
    _ikMat.makeBasis(_ikAx, _ikAy, _ikAz);
    _ikQuat.setFromRotationMatrix(_ikMat);

    // Solve exact shoulder position so palm pocket sits ON the shaft marker
    _ikPalmWorldOff.copy(_ikPalmOff).applyQuaternion(_ikQuat);
    _ikPos.subVectors(targetPos, _ikPalmWorldOff);

    if (blendW >= 0.98) {
      arm.shoulder.position.copy(_ikPos);
      arm.shoulder.quaternion.copy(_ikQuat);
      arm.forearmBone.rotation.set(0, 0, 0);
      arm.wristBone.rotation.set(0, 0, 0);
    } else {
      arm.shoulder.position.lerp(_ikPos, blendW);
      arm.shoulder.quaternion.slerp(_ikQuat, blendW);
      arm.forearmBone.rotation.x *= (1 - blendW);
      arm.forearmBone.rotation.y *= (1 - blendW);
      arm.forearmBone.rotation.z *= (1 - blendW);
      arm.wristBone.rotation.x *= (1 - blendW);
      arm.wristBone.rotation.y *= (1 - blendW);
      arm.wristBone.rotation.z *= (1 - blendW);
    }
  }

  function _damp(cur, tgt, lambda, dt) {
    return cur + (tgt - cur) * (1 - Math.exp(-lambda * dt));
  }
  function _bell(u, uPeak) {
    if (u <= 0 || u >= 1) return 0;
    if (u < uPeak) { const k = u / uPeak; return k * k * (3 - 2 * k); }
    const k = (1 - u) / (1 - uPeak);
    return k * k * (3 - 2 * k);
  }
  function _clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function _safe(v, fb) { return Number.isFinite(v) ? v : fb; }

  function _setIdleTarget(t, side, time, swing, idleSway, sprintW, hoverW) {
    const isR = side > 0;
    const rp = isR ? REST_POS_R : REST_POS_L;
    const rr = isR ? REST_ROT_R : REST_ROT_L;
    const br = Math.sin(time * 1.65 + side * 0.65);

    t.px = rp[0] + side * (0.028 * hoverW);
    t.py = rp[1] + (isR ? -swing : swing) * 0.010 + (isR ? idleSway : -idleSway) * 0.65 + br * 0.0028 - 0.014 * hoverW;
    t.pz = rp[2] - 0.018 * sprintW;
    t.rx = rr[0] + (isR ? swing : -swing) * 0.045 - 0.14 * sprintW + 0.16 * hoverW;
    t.ry = rr[1] - side * 0.08 * sprintW;
    t.rz = rr[2] - side * swing * 0.035;
    t.forearmRoll = Math.sin(time * 1.25 + side * 0.9) * 0.020;
    t.wristX = 0.06 + br * 0.022 + 0.18 * hoverW;
    t.wristY = 0;
    t.wristZ = Math.cos(time * 1.15 + side) * 0.014;

    // Relaxed asymmetrical cascade (index slightly extended, pinky curled deeper)
    for (let i = 0; i < 4; i++) {
      const sp = FINGER_SPECS[i];
      const ripple = Math.sin(time * 1.9 + i * 0.68 + side * 0.7) * 0.026;
      const sprintC = sprintW * 0.28;
      const hovOpen = -hoverW * 0.22;
      t.mcp[i] = sp.idleCurl + sprintC + hovOpen + ripple;
      t.pip[i] = sp.idleCurl * 1.28 + sprintC * 1.15 + hovOpen + ripple * 0.8;
      t.dip[i] = sp.idleCurl * 0.92 + sprintC * 0.8 + hovOpen + ripple * 0.6;
      t.splay[i] = sp.baseSplay + hoverW * (i - 1.5) * 0.065;
    }
    t.tCmcX = 0.02; t.tCmcY = 0; t.tCmcZ = 0;
    t.tMcp = 0.11 + sprintW * 0.16 + br * 0.015;
    t.tIp  = 0.13 + sprintW * 0.16;
  }

  function _setFingers(t, m0, m1, m2, m3, p0, p1, p2, p3, d0, d1, d2, d3, s0, s1, s2, s3) {
    t.mcp[0] = m0; t.mcp[1] = m1; t.mcp[2] = m2; t.mcp[3] = m3;
    t.pip[0] = p0; t.pip[1] = p1; t.pip[2] = p2; t.pip[3] = p3;
    t.dip[0] = d0; t.dip[1] = d1; t.dip[2] = d2; t.dip[3] = d3;
    if (s0 !== undefined) { t.splay[0] = s0; t.splay[1] = s1; t.splay[2] = s2; t.splay[3] = s3; }
  }

  function _writeArmBones(arm, tremor, time) {
    const p = arm.pose;
    const s = arm.side;
    const px = _safe(p.px, arm._lastValidPos.x);
    const py = _safe(p.py, arm._lastValidPos.y);
    const pz = Math.min(NEAR_SAFE_Z, _safe(p.pz, arm._lastValidPos.z));
    arm._lastValidPos.set(px, py, pz);

    arm.shoulder.position.set(px, py, pz);
    arm.shoulder.rotation.set(_safe(p.rx, 0), _safe(p.ry, 0), _safe(p.rz, 0));
    arm.shoulder.scale.set(1, 1, 1);

    arm.forearmBone.rotation.set(0, 0, _safe(p.forearmRoll, 0));
    arm.wristBone.rotation.set(_safe(p.wristX, 0), _safe(p.wristY, 0), _safe(p.wristZ, 0));

    for (let i = 0; i < 4; i++) {
      const f = arm.fingers[i];
      const tr = tremor * ((i & 1) ? 1.0 : -1.0) * 5.0;
      const mc = _clamp(_safe(p.mcp[i], 0.25) + tr, -0.32, 1.32);
      const pc = _clamp(_safe(p.pip[i], 0.32) + tr * 0.8, -0.18, 1.42);
      const dc = _clamp(_safe(p.dip[i], 0.22) + tr * 0.5, -0.14, 1.25);
      const sp = _clamp(_safe(p.splay[i], 0), -0.38, 0.38);
      // Negative X rotation curls finger bones cleanly toward palm (-Y)
      f.mcp.rotation.set(-mc, -s * sp, 0);
      f.pip.rotation.set(-pc, 0, 0);
      f.dip.rotation.set(-dc, 0, 0);
    }

    const br = arm.thumb.cmc.userData.bindRot;
    arm.thumb.cmc.rotation.set(
      br[0] + _clamp(_safe(p.tCmcX, 0), -0.35, 0.35),
      br[1] + _clamp(_safe(p.tCmcY, 0), -0.35, 0.35),
      br[2] + _clamp(_safe(p.tCmcZ, 0), -0.35, 0.35)
    );
    // Clamp >= 0 so thumb can never hyperextend backward/outward past anatomical limits
    arm.thumb.mcp.rotation.set(-_clamp(_safe(p.tMcp, 0.2), 0.0, 1.15), 0, 0);
    arm.thumb.ip.rotation.set(-_clamp(_safe(p.tIp, 0.24), 0.0, 1.20), 0, 0);
  }

  function _dampArm(arm, t, rate, dt) {
    const p = arm.pose;
    p.px = _damp(p.px, t.px, rate, dt);
    p.py = _damp(p.py, t.py, rate, dt);
    p.pz = _damp(p.pz, t.pz, rate, dt);
    p.rx = _damp(p.rx, t.rx, rate, dt);
    p.ry = _damp(p.ry, t.ry, rate, dt);
    p.rz = _damp(p.rz, t.rz, rate, dt);
    p.forearmRoll = _damp(p.forearmRoll, t.forearmRoll, rate, dt);
    p.wristX = _damp(p.wristX, t.wristX, rate * 1.1, dt);
    p.wristY = _damp(p.wristY, t.wristY, rate * 1.1, dt);
    p.wristZ = _damp(p.wristZ, t.wristZ, rate * 1.1, dt);
    const fRate = rate * 1.2;
    for (let i = 0; i < 4; i++) {
      p.mcp[i] = _damp(p.mcp[i], t.mcp[i], fRate, dt);
      p.pip[i] = _damp(p.pip[i], t.pip[i], fRate, dt);
      p.dip[i] = _damp(p.dip[i], t.dip[i], fRate, dt);
      p.splay[i] = _damp(p.splay[i], t.splay[i], fRate, dt);
    }
    p.tCmcX = _damp(p.tCmcX, t.tCmcX, fRate, dt);
    p.tCmcY = _damp(p.tCmcY, t.tCmcY, fRate, dt);
    p.tCmcZ = _damp(p.tCmcZ, t.tCmcZ, fRate, dt);
    p.tMcp  = _damp(p.tMcp,  t.tMcp,  fRate, dt);
    p.tIp   = _damp(p.tIp,   t.tIp,   fRate, dt);
  }

  function triggerSlotTransition() {
    _slotSwitchT = 0.24;
  }

  function update(dt, state) {
    if (!state || !state.left || !state.right) return;
    const h = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
    const tSec = _safe(state.time, 0);
    const slot = state.activeSlot || 0;
    const gravelVar = state.gravelVariant === 'slug' ? 'slug' : 'scatter';
    const shieldState = state.shieldState || 'idle';
    const dbRatio = _clamp(_safe(state.debrisBallRatio, 0), 0, 1);
    const mpPulse = _clamp(_safe(state.massPinPulse, 0), 0, 1);
    const holding = !!state.tkHolding;
    const grabState = state.grabState || 'idle';
    const massR = _clamp(_safe(state.heldMassRatio, 0), 0, 1);
    const c01 = _clamp(_safe(state.tkCharge01, 0), 0, 1);
    const bashP = _clamp(_safe(state.gunBashPulse, 0), 0, 1);
    const wpPoseW = _clamp(_safe(state.weaponPoseW, 0), 0, 1);
    const trigPull = _clamp(_safe(state.gunTriggerPull, 0), 0, 1);
    const fireRec = _safe(state.gunFireRec, 0);
    const firePitch = _safe(state.gunFirePitch, 0);
    const actName = state.actionActive ? (state.actionName || 'idle') : 'idle';
    const actU = state.actionActive ? _clamp(_safe(state.actionU, 0), 0, 1) : 0;
    const actStr = _safe(state.actionStrength, 1);

    // Detect slot / variant switch for tactile wrist dip + turn
    if (_lastSlot !== -1 && (slot !== _lastSlot || (slot === 1 && gravelVar !== _lastGravelVar))) {
      _slotSwitchT = 0.24;
    }
    _lastSlot = slot;
    _lastGravelVar = gravelVar;
    if (_slotSwitchT > 0) _slotSwitchT = Math.max(0, _slotSwitchT - h);

    if (shieldState === 'orbiting' && _lastShieldState !== 'orbiting') _shieldActT = 0.30;
    _lastShieldState = shieldState;
    if (_shieldActT > 0) _shieldActT = Math.max(0, _shieldActT - h);

    // Base neutral targets (with breathing, locomotion & hover)
    _setIdleTarget(_tgtL, -1, tSec, state.swing || 0, state.idleSway || 0, state.sprint || 0, state.hover || 0);
    _setIdleTarget(_tgtR,  1, tSec, state.swing || 0, state.idleSway || 0, state.sprint || 0, state.hover || 0);

    // ---------------- SLOT [1] GRAVEL (variant-aware) ----------------
    if (slot === 1 && !holding && wpPoseW < 0.15) {
      if (gravelVar === 'slug') {
        // Tight two-finger flick/snap pose: index + middle straight together, ring + pinky curled deep
        _tgtR.px -= 0.032; _tgtR.py += 0.044; _tgtR.pz -= 0.022;
        _tgtR.rx += 0.16; _tgtR.ry += 0.10; _tgtR.rz -= 0.18;
        _tgtR.wristX = 0.24; _tgtR.forearmRoll = -0.18;
        _setFingers(_tgtR,
          0.03, 0.05, 1.06, 1.12,
          0.04, 0.06, 1.18, 1.22,
          0.02, 0.04, 0.88, 0.92,
          -0.02, 0.02, 0.04, 0.10
        );
        _tgtR.tCmcX = -0.06; _tgtR.tMcp = 0.42; _tgtR.tIp = 0.46;
      } else {
        // Scatter / Shotgun: wide dramatic finger splay, palm angled open forward
        _tgtR.px -= 0.026; _tgtR.py += 0.048; _tgtR.pz -= 0.024;
        _tgtR.rx += 0.22; _tgtR.ry += 0.06; _tgtR.rz -= 0.24;
        _tgtR.wristX = 0.42; _tgtR.forearmRoll = -0.12;
        _setFingers(_tgtR,
          -0.12, -0.14, -0.10, -0.06,
          0.04, 0.04, 0.06, 0.08,
          0.02, 0.02, 0.04, 0.06,
          -0.26, -0.08, 0.10, 0.26
        );
        _tgtR.tCmcX = 0.06; _tgtR.tCmcY = 0; _tgtR.tMcp = 0.04; _tgtR.tIp = 0.06;
      }
      _tgtL.py += 0.012; _tgtL.pz += 0.010;
    }

    // ---------------- SLOT [2] DEBRIS SHIELD ----------------
    if (slot === 2 || shieldState === 'orbiting' || shieldState === 'throwing') {
      const sway = Math.sin(tSec * 1.45) * 0.010;
      const actPulse = _bell(1 - _shieldActT / 0.30, 0.35);
      const thrPulse = shieldState === 'throwing' ? 1.0 : 0.0;
      // Left/active hand cupped forward like bracing a dome (fingers curved tightly together)
      _tgtL.px += 0.055;
      _tgtL.py += 0.062 + sway;
      _tgtL.pz -= 0.064 + actPulse * 0.055 + thrPulse * 0.065;
      _tgtL.rx += 0.26; _tgtL.ry -= 0.24; _tgtL.rz += 0.34;
      _tgtL.forearmRoll = 0.22;
      _tgtL.wristX = 0.46 + actPulse * 0.18;
      _tgtL.wristY = 0.12;
      _setFingers(_tgtL,
        0.30, 0.32, 0.34, 0.38,
        0.42, 0.44, 0.46, 0.48,
        0.28, 0.32, 0.34, 0.36,
        -0.05, -0.02, 0.01, 0.04
      );
      _tgtL.tCmcX = -0.02; _tgtL.tMcp = 0.18; _tgtL.tIp = 0.22;
    }

    // ---------------- SLOT [3] DEBRIS BALL ----------------
    if (slot === 3 && !holding && wpPoseW < 0.15) {
      const rise = 0.045 + dbRatio * 0.055;
      _tgtR.px -= 0.042; _tgtR.py += rise; _tgtR.pz -= 0.036;
      _tgtR.rx += 0.20 + dbRatio * 0.16; _tgtR.ry += 0.12; _tgtR.rz -= 0.18;
      _tgtR.wristX = 0.22 + dbRatio * 0.18; _tgtR.forearmRoll = -0.14;
      // Single raised index finger; middle/ring/pinky locked tight into palm
      _setFingers(_tgtR,
        -0.12, 1.06, 1.12, 1.18,
         0.04, 1.20, 1.24, 1.26,
         0.02, 0.90, 0.94, 0.98,
        -0.04, 0.0, 0.04, 0.08
      );
      _tgtR.tCmcX = -0.08; _tgtR.tMcp = 0.46; _tgtR.tIp = 0.50;
      _tgtL.py -= 0.018 * (0.4 + dbRatio * 0.6);
    }

    // ---------------- SLOT [4] MASS PIN ----------------
    if (mpPulse > 0.01) {
      // Phase 1 (high pulse 1.0 -> 0.65): claw hook above shoulder height
      // Phase 2 (slam 0.65 -> 0): thrust forward/down with splayed tension
      const hook = mpPulse > 0.65 ? (mpPulse - 0.65) / 0.35 : 0;
      const slam = mpPulse <= 0.65 ? Math.sin((mpPulse / 0.65) * Math.PI) : 0;
      for (let side = -1; side <= 1; side += 2) {
        const tg = side < 0 ? _tgtL : _tgtR;
        tg.px += side * (0.042 * hook - 0.024 * slam);
        tg.py += 0.125 * hook - 0.048 * slam;
        tg.pz += 0.032 * hook - 0.125 * slam;
        tg.rx += 0.42 * hook - 0.34 * slam;
        tg.wristX = 0.32 * hook + 0.54 * slam;
        const cMcp = -0.06 * hook - 0.18 * slam;
        const cPip = 1.08 * hook + 0.12 * slam;
        const cDip = 0.98 * hook + 0.08 * slam;
        const sp = 0.24 * slam + 0.14 * hook;
        _setFingers(tg,
          cMcp, cMcp + 0.03, cMcp + 0.06, cMcp + 0.09,
          cPip, cPip, cPip, cPip,
          cDip, cDip, cDip, cDip,
          -sp, -sp * 0.35, sp * 0.35, sp
        );
      }
    }

    // ---------------- TK IN-PLACE GRAB & CHARGE THROW ----------------
    if (holding) {
      const pullC = 0.24 + massR * 0.68 + c01 * 0.42;
      const pullBack = c01 * 0.062;
      _tgtR.px -= 0.046 + c01 * 0.018;
      _tgtR.py += 0.056 + massR * 0.022 + c01 * 0.028;
      _tgtR.pz += -0.048 + pullBack;
      _tgtR.rx += 0.22 + c01 * 0.26;
      _tgtR.ry += 0.12 + c01 * 0.10;
      _tgtR.rz -= 0.20 + c01 * 0.14;
      _tgtR.wristX = 0.26 + c01 * 0.34;
      _setFingers(_tgtR,
        pullC * 0.78, pullC * 0.88, pullC * 0.96, pullC * 1.04,
        pullC * 0.92, pullC * 1.02, pullC * 1.10, pullC * 1.16,
        pullC * 0.70, pullC * 0.78, pullC * 0.86, pullC * 0.92,
        -0.12 + c01 * 0.08, -0.03, 0.05, 0.12 - c01 * 0.06
      );
      _tgtR.tCmcX = -0.14 - c01 * 0.12;
      _tgtR.tMcp = 0.42 + massR * 0.30 + c01 * 0.28;
      _tgtR.tIp  = 0.46 + massR * 0.30 + c01 * 0.28;

      if (massR > 0.35 || grabState === 'charging') {
        const lw = Math.max(massR, c01 * 0.85);
        _tgtL.px += 0.038 * lw;
        _tgtL.py += 0.044 * lw;
        _tgtL.pz += -0.028 * lw + c01 * 0.038;
        _tgtL.rx += 0.20 * lw;
        _tgtL.wristX += 0.22 * lw;
        _setFingers(_tgtL,
          pullC * 0.62, pullC * 0.72, pullC * 0.80, pullC * 0.86,
          pullC * 0.76, pullC * 0.86, pullC * 0.92, pullC * 0.98,
          pullC * 0.56, pullC * 0.64, pullC * 0.70, pullC * 0.76
        );
      }
    }

    // ---------------- SLOT [5] SIDEARM (Pistol Grip + V Bash) ----------------
    if (wpPoseW > 0.01 && state.weaponActive === 'gun') {
      const stowDip = 1 - wpPoseW;
      const gPx = REST_POS_R[0] - 0.056 - bashP * 0.088;
      const gPy = REST_POS_R[1] + 0.058 - stowDip * 0.16 + firePitch * 0.018 + bashP * 0.026;
      const gPz = REST_POS_R[2] - 0.032 + fireRec * 0.036 + stowDip * 0.04 - bashP * 0.115;
      _tgtR.px = _tgtR.px * (1 - wpPoseW) + gPx * wpPoseW;
      _tgtR.py = _tgtR.py * (1 - wpPoseW) + gPy * wpPoseW;
      _tgtR.pz = _tgtR.pz * (1 - wpPoseW) + gPz * wpPoseW;
      _tgtR.rx = _tgtR.rx * (1 - wpPoseW) + (REST_ROT_R[0] + 0.14 - stowDip * 0.55 + firePitch * 0.20 - bashP * 0.18) * wpPoseW;
      _tgtR.ry = _tgtR.ry * (1 - wpPoseW) + (REST_ROT_R[1] + 0.16 + bashP * 0.44) * wpPoseW;
      _tgtR.rz = _tgtR.rz * (1 - wpPoseW) + (REST_ROT_R[2] - 1.16 - bashP * 0.34) * wpPoseW;
      _tgtR.forearmRoll = -0.22 - bashP * 0.30;
      _tgtR.wristX = 0.04 + firePitch * 0.18 - stowDip * 0.35 - bashP * 0.34;
      _tgtR.wristY = -0.06 + bashP * 0.26;
      _tgtR.wristZ = -0.05 - bashP * 0.18;
      // Index finger positioned on trigger guard pulling smoothly on LMB; middle/ring/pinky locked tight
      const idxC = 0.24 + trigPull * 0.42 + bashP * 0.48;
      _setFingers(_tgtR,
        idxC, 1.02, 1.08, 1.14,
        0.38 + trigPull * 0.32, 1.18, 1.22, 1.24,
        0.26 + trigPull * 0.22, 0.88, 0.92, 0.96,
        -0.06, -0.02, 0.02, 0.06
      );
      _tgtR.tCmcX = -0.18; _tgtR.tCmcY = 0.14; _tgtR.tMcp = 0.56 + bashP * 0.16; _tgtR.tIp = 0.44;
      _tgtL.py -= 0.020 * wpPoseW;
      _tgtL.pz += 0.014 * wpPoseW;
    }

    // ---------------- SLOT [6] SLEDGEHAMMER (True Two-Handed Anchor Lock) ----------------
    let sledgeFast = false;
    const sledgeActive = (wpPoseW > 0.01 && state.weaponActive === 'sledge' && state.sledge && state.sledge.gripRight && state.sledge.gripLeft);
    if (sledgeActive) {
      sledgeFast = !!state.sledge.swingActive;
      // Tight closed-fist wrap around the shaft; thumbs oppose naturally across the side
      _setFingers(_tgtR,
        1.24, 1.28, 1.30, 1.32,
        1.32, 1.36, 1.38, 1.40,
        1.12, 1.16, 1.18, 1.20,
        -0.02, 0.00, 0.00, 0.02
      );
      _tgtR.tCmcX = -0.18; _tgtR.tCmcY = 0.14; _tgtR.tMcp = 0.80; _tgtR.tIp = 0.74;

      _setFingers(_tgtL,
        1.22, 1.26, 1.28, 1.30,
        1.30, 1.34, 1.36, 1.38,
        1.10, 1.14, 1.16, 1.18,
        -0.02, 0.00, 0.00, 0.02
      );
      _tgtL.tCmcX = -0.18; _tgtL.tCmcY = -0.14; _tgtL.tMcp = 0.78; _tgtL.tIp = 0.72;
    }

    // ---------------- ONE-SHOT IMPULSE OVERLAYS ----------------
    if (actName === 'gravel_flick') {
      const thrust = _bell(actU, 0.24);
      const rec = _bell(actU, 0.58);
      _tgtR.pz -= 0.095 * thrust - 0.032 * rec;
      _tgtR.wristX += (gravelVar === 'slug' ? -0.58 : 0.38) * thrust + 0.16 * rec;
      if (gravelVar !== 'slug') {
        for (let i = 0; i < 4; i++) {
          _tgtR.mcp[i] -= 0.18 * (thrust + rec * 0.6);
          _tgtR.splay[i] += (i - 1.5) * 0.09 * (thrust + rec * 0.6);
        }
      }
    } else if (actName === 'gravel_reload') {
      const gath = _bell(actU, 0.45);
      _tgtR.py -= 0.036 * gath;
      _tgtR.pz += 0.028 * gath;
      _tgtR.forearmRoll += 0.36 * gath;
      for (let i = 0; i < 4; i++) { _tgtR.mcp[i] += 0.45 * gath; _tgtR.pip[i] += 0.55 * gath; }
    } else if (actName === 'debris_ball_release') {
      const whip = _bell(actU, 0.32);
      _tgtR.py += 0.032 * whip;
      _tgtR.pz -= 0.135 * whip;
      _tgtR.rx -= 0.38 * whip;
      _tgtR.wristX -= 0.52 * whip;
    } else if (actName === 'throw' || actName === 'heavy_throw') {
      const whip = _bell(actU, 0.28) * Math.min(1.4, actStr);
      _tgtR.pz -= 0.145 * whip;
      _tgtR.wristX -= 0.56 * whip;
      // Explosive snap-open finger splay on release
      for (let i = 0; i < 4; i++) {
        _tgtR.mcp[i] = _tgtR.mcp[i] * (1 - whip * 0.85) - 0.22 * whip;
        _tgtR.pip[i] = _tgtR.pip[i] * (1 - whip * 0.85) + 0.04 * whip;
        _tgtR.dip[i] = _tgtR.dip[i] * (1 - whip * 0.85) + 0.02 * whip;
        _tgtR.splay[i] += (i - 1.5) * 0.14 * whip;
      }
      if (actName === 'heavy_throw') {
        _tgtL.pz -= 0.120 * whip;
        _tgtL.wristX -= 0.44 * whip;
      }
    } else if (actName === 'push') {
      const thrust = _bell(actU, 0.26);
      _tgtR.pz -= 0.140 * thrust;
      _tgtR.wristX += 0.62 * thrust;
      for (let i = 0; i < 4; i++) { _tgtR.mcp[i] -= 0.35 * thrust; _tgtR.splay[i] += (i - 1.5) * 0.11 * thrust; }
    } else if (actName === 'pull') {
      const yank = _bell(actU, 0.42);
      _tgtR.pz += 0.072 * yank;
      _tgtR.forearmRoll += 0.24 * yank;
      for (let i = 0; i < 4; i++) { _tgtR.mcp[i] += 0.52 * yank; _tgtR.pip[i] += 0.58 * yank; }
    }

    // Tactile wrist dip + pronation turn during hotbar slot switches
    if (_slotSwitchT > 0) {
      const sw = _bell(1 - _slotSwitchT / 0.24, 0.45);
      _tgtR.py -= 0.048 * sw;
      _tgtR.wristX -= 0.32 * sw;
      _tgtR.forearmRoll += 0.26 * sw;
      _tgtL.py -= 0.026 * sw;
    }

    // Strain micro-tremor for heavy TK grabs, RMB charging, and Debris Ball buildup
    const tremorMag = (holding ? massR * 0.0032 : 0) + (c01 * 0.0042) + (slot === 3 ? dbRatio * 0.0035 : 0);
    const tremorWave = tremorMag > 0.0001
      ? (Math.sin(tSec * 42) * 0.55 + Math.sin(tSec * 67 + 1.3) * 0.45) * tremorMag
      : 0;

    // Frame-rate independent damping
    const fast = (actName !== 'idle' || bashP > 0.01 || sledgeFast);
    const rate = fast ? (sledgeFast ? 30 : 28) : 18;
    _dampArm(state.left,  _tgtL, rate, h);
    _dampArm(state.right, _tgtR, rate, h);

    _writeArmBones(state.left,  tremorWave * 0.65, tSec);
    _writeArmBones(state.right, tremorWave, tSec);

    // Zero-lag two-handed shaft anchor lock: mathematically pins both hands'
    // palm pockets to the sledgehammer's moving gripRight & gripLeft markers.
    if (sledgeActive) {
      const sl = state.sledge;
      _lockArmToShaftMarker(state.right, sl.gripRight, sl.shaftDir, wpPoseW);
      _lockArmToShaftMarker(state.left,  sl.gripLeft,  sl.shaftDir, wpPoseW);
    }

    _debugSnap.slot = slot;
    _debugSnap.gravelVariant = gravelVar;
    _debugSnap.grabState = grabState;
    _debugSnap.charge01 = c01;
    _debugSnap.bashPulse = bashP;
  }

  function getDebugState() {
    return _debugSnap;
  }

  global.HandPoses = {
    buildMaterials,
    buildArmRig,
    update,
    triggerSlotTransition,
    getDebugState,
  };
})(typeof window !== 'undefined' ? window : globalThis);

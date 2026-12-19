// ============================================================
// south_river.js — Additive Pass 1: Scenic south river widening
// into an eastern/southeastern lake basin, walkable concrete-and-
// steel/timber bridge on x = 0, seamless spine & south outskirts
// road extensions, Cannon.js static colliders, lightweight
// animated water, and instanced shoreline rocks, reeds & trees.
// ============================================================

(function (global) {
  'use strict';

  const SOUTH_RIVER_CFG = {
    waterY: -1.70,
    bedDepthRiver: -4.55,
    bedDepthLake: -5.05,
    // City spine ends at z = 210.0 (maxLotZ = 210.61)
    spineEndZ: 210.0,
    northApproachZ0: 210.0,
    northApproachZ1: 226.0,
    bridgeZ0: 226.0,
    bridgeZ1: 280.0,
    bridgeLen: 54.0,
    bridgeRoadHW: 5.8,       // 11.6m roadway
    bridgeWalkW: 2.6,        // 2.6m raised sidewalk each side
    bridgeTotalHW: 8.4,      // 16.8m walkable width (railings at ±8.55)
    bridgeRailingX: 8.55,
    bridgeBaseY: 0.08,
    bridgeArchRise: 0.88,    // peak roadway y = 0.96m at mid-span z = 253
    bridgeWalkLift: 0.18,    // sidewalk height above roadway
    southApproachZ0: 280.0,
    southApproachZ1: 338.0,
    southApproachRoadHWStart: 5.8,
    southApproachRoadHWEnd: 4.8,
    // River & lake world extents (for Pass 2 / Pass 3 wiring)
    riverX0: -265.0,
    riverX1: 240.0,
    riverWaterZAtBridge0: 231.0,
    riverWaterZAtBridge1: 275.0,
    lakeCenterX: 138.0,
    lakeCenterZ: 304.0,
    lakeRx: 108.0,
    lakeRz: 74.0,
    coveCenterX: 58.0,
    coveCenterZ: 296.0,
    coveRx: 46.0,
    coveRz: 36.0,
  };

  function _clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function _ss(e0, e1, x) {
    const t = _clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function _hash(x, z) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  // Smooth meandering east-west river centerline; exactly z = 253.0 at x = 0.
  function southRiverCenterZ(x) {
    return 253.0 + 6.5 * Math.sin(x * 0.015) + 3.0 * Math.sin(x * 0.036);
  }

  // Smooth polynomial min (k > 0) so the river channel widens organically into the lake
  // with zero pinched corners or overlapping circle silhouettes.
  function _smin(a, b, k) {
    const h = _clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
    return b * (1 - h) + a * h - k * h * (1 - h);
  }

  // Pure O(1) terrain carve depth (<= 0). Guaranteed === 0 for z <= 214 so the
  // developed Master Planner city (maxLotZ = 210.61) is completely untouched.
  function southRiverCarve(x, z) {
    if (z <= 214.0 || z >= 402.0 || x <= -320.0 || x >= 275.0) return 0;

    // 1. East-west river channel passing beneath the x = 0 bridge
    const cz = southRiverCenterZ(x);
    const westFade = 1.0 - _ss(215.0, 310.0, -x);
    const eastFade = 1.0 - _ss(165.0, 245.0, x);
    // Gently widens as it enters the eastern lake basin
    const widthBoost = _ss(12.0, 92.0, x) * 16.0;
    const bankHW = 28.0 + widthBoost;
    const dz = Math.abs(z - cz);
    let riverCarve = 0;
    if (dz < bankHW && westFade > 0 && eastFade > 0) {
      // Flat channel bed in middle + smooth S-curve earthen banks (max slope ~0.38)
      const bankT = 1.0 - _ss(9.5 + widthBoost * 0.45, bankHW, dz);
      riverCarve = SOUTH_RIVER_CFG.bedDepthRiver * bankT * westFade * eastFade;
    }

    // 2. Single smooth, organic east lake basin (gently rotated curved ellipse,
    //    modulated only by low-frequency smooth coordinate warp — zero circular lobes)
    let lakeCarve = 0;
    const wx = (typeof fbm === 'function')
      ? (fbm(x * 0.011 + 3.1, z * 0.011 - 5.7, 2) - 0.5) * 18.0
      : 6.0 * Math.sin(z * 0.022 + 0.4);
    const wz = (typeof fbm === 'function')
      ? (fbm(x * 0.012 - 7.3, z * 0.012 + 2.9, 2) - 0.5) * 14.0
      : 5.0 * Math.sin(x * 0.019 - 0.6);
    const rx0 = (x + wx) - 126.0;
    const rz0 = (z + wz) - 294.0;
    // Slight ESE rotation (-0.18 rad) so lake flows naturally from the river mouth
    const cA = 0.9838, sA = -0.1790;
    const ex = (rx0 * cA - rz0 * sA) / 112.0;
    const ez = (rx0 * sA + rz0 * cA) / 68.0;
    const d = Math.sqrt(ex * ex + ez * ez);
    if (d < 1.0) {
      const t = 1.0 - _ss(0.40, 1.0, d);
      lakeCarve = SOUTH_RIVER_CFG.bedDepthLake * t;
    }

    // Smoothly blend river channel into the single organic lake ellipse
    const combined = Math.min(0, _smin(riverCarve, lakeCarve, 1.15));
    if (combined >= 0) return 0;

    // Hard north safety apron so city edge (z <= 214) stays strictly y = 0
    const northGuard = _ss(214.0, 224.0, z);
    // Gentle micro-undulation on banks/bed only (keeps shoreline organic)
    const ripple = (typeof fbm === 'function')
      ? (fbm(x * 0.035 + 11.2, z * 0.035 - 7.4, 2) - 0.5) * 0.24 * _ss(0, 1.4, -combined)
      : 0;
    return Math.min(0, (combined + ripple) * northGuard);
  }

  // Exact bridge roadway elevation at z in [bridgeZ0, bridgeZ1]
  function southRiverBridgeRoadY(z) {
    const u = _clamp((z - SOUTH_RIVER_CFG.bridgeZ0) / SOUTH_RIVER_CFG.bridgeLen, 0, 1);
    const arch = Math.pow(Math.sin(Math.PI * u), 1.25);
    return SOUTH_RIVER_CFG.bridgeBaseY + SOUTH_RIVER_CFG.bridgeArchRise * arch;
  }

  // Unified walkable surface elevation for the bridge + north/south approach roads.
  // Returns a finite number when (x, z) lies on the bridge or approach roads, else null.
  function southRiverSurfaceY(x, z) {
    const cfg = SOUTH_RIVER_CFG;
    // 1. Bridge deck (roadway + raised sidewalks)
    if (z >= cfg.bridgeZ0 && z <= cfg.bridgeZ1) {
      const ax = Math.abs(x);
      if (ax <= cfg.bridgeTotalHW) {
        const roadY = southRiverBridgeRoadY(z);
        if (ax <= cfg.bridgeRoadHW) {
          const u = ax / cfg.bridgeRoadHW;
          return roadY + 0.035 * (1 - u * u);
        }
        return roadY + cfg.bridgeWalkLift;
      }
      return null;
    }

    // 2. North approach connecting Master Planner spine (z=210) to bridge abutment (z=226)
    //    Matches exact Master Planner constants at z=210: edge=0.046, crown=0.066, walk=0.190.
    if (z > cfg.northApproachZ0 && z < cfg.northApproachZ1) {
      const t = (z - cfg.northApproachZ0) / (cfg.northApproachZ1 - cfg.northApproachZ0);
      const sm = t * t * (3 - 2 * t);
      const roadHW = 7.0 + (cfg.bridgeRoadHW - 7.0) * sm;
      const walkOuter = 10.04 + (cfg.bridgeTotalHW - 10.04) * sm;
      const ax = Math.abs(x);
      if (ax > walkOuter) return null;
      const gy = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
      const base = Math.max(0, gy);
      const crown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined) ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;
      const edge0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y  !== undefined) ? MASTER_PLANNER.MP_ROAD_EDGE_Y  : 0.046;
      const walk0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_WALK_TOP_Y   !== undefined) ? MASTER_PLANNER.MP_WALK_TOP_Y   : 0.190;
      const crownLift = crown0 + (cfg.bridgeBaseY + 0.035 - crown0) * sm;
      const edgeLift = edge0 + (cfg.bridgeBaseY - edge0) * sm;
      if (ax <= roadHW) {
        const u = ax / roadHW;
        return base + edgeLift + (crownLift - edgeLift) * (1 - u * u);
      }
      const walkLift = walk0 + (cfg.bridgeBaseY + cfg.bridgeWalkLift - walk0) * sm;
      return base + walkLift;
    }

    // 3. South outskirts approach (z=280..338)
    if (z > cfg.southApproachZ0 && z <= cfg.southApproachZ1) {
      const t = (z - cfg.southApproachZ0) / (cfg.southApproachZ1 - cfg.southApproachZ0);
      const sm = t * t * (3 - 2 * t);
      const roadHW = cfg.southApproachRoadHWStart + (cfg.southApproachRoadHWEnd - cfg.southApproachRoadHWStart) * sm;
      const shoulderOuter = roadHW + 2.6 * (1 - sm * 0.35);
      const ax = Math.abs(x);
      if (ax > shoulderOuter) return null;
      const gy = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
      const endFade = 1.0 - _ss(cfg.southApproachZ1 - 6.0, cfg.southApproachZ1, z);
      const base = Math.max(gy, 0) * (1 - sm * 0.8) + gy * (sm * 0.8);
      if (ax <= roadHW) {
        const u = ax / roadHW;
        const lift = (cfg.bridgeBaseY * (1 - sm) + 0.055 * sm) * endFade;
        return base + lift + 0.03 * (1 - u * u) * endFade;
      }
      const shT = (ax - roadHW) / Math.max(0.1, shoulderOuter - roadHW);
      const walkBlend = (1 - sm) * cfg.bridgeWalkLift;
      return base + (walkBlend * (1 - shT) + 0.025 * (1 - shT)) * endFade;
    }

    return null;
  }

  // Expose pure math helpers immediately so noise.js / world.js can call them before init()
  global.SOUTH_RIVER_CFG = SOUTH_RIVER_CFG;
  global.southRiverCenterZ = southRiverCenterZ;
  global.southRiverCarve = southRiverCarve;
  global.southRiverBridgeRoadY = southRiverBridgeRoadY;
  global.southRiverSurfaceY = southRiverSurfaceY;

  // =========================================================================
  // RUNTIME 3D BUILDER + WATER ANIMATION + CANNON.JS COLLIDERS
  // =========================================================================
  let _srRoot = null;
  let _srWaterMat = null;
  let _srWaterNormalTex = null;
  let _srWaterRoughTex = null;
  let _srWaterMesh = null;
  const _srBodies = [];
  const _srAabbs = [];
  const _srTextures = [];
  const _srMaterials = [];
  const _srTkProps = [];
  const _srTkPools = [];

  function _getMaxAniso() {
    if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
      return Math.min(4, renderer.capabilities.getMaxAnisotropy() || 4);
    }
    return 4;
  }

  function _srPixNoise(x, y, seed) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 24) & 255;
  }

  function _srApplyGrit(ctx, s, amp, seed) {
    if (!ctx || !ctx.getImageData || !ctx.putImageData) return;
    let img;
    try { img = ctx.getImageData(0, 0, s, s); } catch (_) { return; }
    const d = img.data;
    if (!d || d.length < s * s * 4) return;
    const half = amp * 0.5;
    for (let y = 0; y < s; y++) {
      const row = y * s;
      const y2 = y >> 1;
      for (let x = 0; x < s; x++) {
        const n = (_srPixNoise(x, y, seed) * 0.65 + _srPixNoise(x >> 1, y2, seed + 19) * 0.35) / 255;
        const delta = n * amp - half;
        const i = (row + x) * 4;
        const r = d[i] + delta, g = d[i + 1] + delta, b = d[i + 2] + delta;
        d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
        d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
        d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function _makeCanvasTex(size, drawFn, isColor, repX, repY) {
    if (typeof document === 'undefined' || !document.createElement) return null;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const ctx = cv.getContext('2d');
    if (ctx) drawFn(ctx, size);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    if (repX || repY) tex.repeat.set(repX || 1, repY || 1);
    if (isColor) {
      if (typeof THREE.SRGBColorSpace !== 'undefined') tex.colorSpace = THREE.SRGBColorSpace;
      else if (typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
    } else if (typeof THREE.NoColorSpace !== 'undefined') {
      tex.colorSpace = THREE.NoColorSpace;
    }
    tex.anisotropy = _getMaxAniso();
    tex.needsUpdate = true;
    _srTextures.push(tex);
    return tex;
  }

  // Lookup a live Master Planner road/sidewalk material so z = 210 has zero seam jump.
  // Never push borrowed shared materials into _srMaterials (so disposeSouthRiver won't free them).
  function _getMPSharedMat(meshName) {
    if (typeof scene === 'undefined' || !scene || !scene.getObjectByName) return null;
    const obj = scene.getObjectByName(meshName);
    return (obj && obj.material && !Array.isArray(obj.material)) ? obj.material : null;
  }

  function _buildBridgeMaterials() {
    const mpAsphalt  = _getMPSharedMat('EXT_MP_ROADS_ASPHALT');
    const mpSidewalk = _getMPSharedMat('EXT_MP_SIDEWALKS');
    const mpCurb     = _getMPSharedMat('EXT_MP_CURBS');
    const mpWhite    = _getMPSharedMat('EXT_MP_ROADS_MARKINGS_W');
    const mpAmber    = _getMPSharedMat('EXT_MP_ROADS_MARKINGS_A');

    // 1. Weathered bridge concrete (abutments, piers, curbs) — fallback matches MP curb/sidewalk
    let concreteMat = mpCurb;
    if (!concreteMat) {
      concreteMat = new THREE.MeshStandardMaterial({
        color: 0x6f7275, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.24,
      });
      _srMaterials.push(concreteMat);
    }

    let sidewalkMat = mpSidewalk;
    if (!sidewalkMat) {
      const concMap = _makeCanvasTex(512, (ctx, s) => {
        ctx.fillStyle = '#898c8d';
        ctx.fillRect(0, 0, s, s);
        _srApplyGrit(ctx, s, 20, 107);
        ctx.strokeStyle = 'rgba(42,46,48,0.50)';
        ctx.lineWidth = 3;
        for (let k = 0; k < s; k += 128) {
          ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(s, k); ctx.stroke();
        }
      }, true, 2, 2);
      sidewalkMat = new THREE.MeshStandardMaterial({
        map: concMap, bumpMap: concMap, bumpScale: 0.014,
        color: 0xd8dad5, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.25,
      });
      _srMaterials.push(sidewalkMat);
    }

    // 2. Asphalt roadway — directly reuses Master Planner EXT_MP_ROADS_ASPHALT when present
    let asphaltMat = mpAsphalt;
    if (!asphaltMat) {
      const asphaltMap = _makeCanvasTex(512, (ctx, s) => {
        ctx.fillStyle = '#292d31';
        ctx.fillRect(0, 0, s, s);
        ctx.fillStyle = 'rgba(18,20,22,0.20)';
        ctx.fillRect(84, 0, 72, s);
        ctx.fillRect(356, 0, 72, s);
        _srApplyGrit(ctx, s, 24, 211);
      }, true, 1, 1);
      asphaltMat = new THREE.MeshStandardMaterial({
        map: asphaltMap, bumpMap: asphaltMap, bumpScale: 0.015,
        color: 0xffffff, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.24,
      });
      _srMaterials.push(asphaltMat);
    }

    // 3. Riveted dark industrial bridge steel (girders, posts, guardrails) — crisp 512px + roughness/bump
    const steelMap = _makeCanvasTex(512, (ctx, s) => {
      ctx.fillStyle = '#3c4349';
      ctx.fillRect(0, 0, s, s);
      // Brushed horizontal mill streaks
      for (let y = 0; y < s; y += 2) {
        const v = 56 + Math.floor(_hash(y, 17) * 14);
        ctx.fillStyle = `rgb(${v},${v + 5},${v + 10})`;
        ctx.fillRect(0, y, s, 2);
      }
      // Subtle oxidized rust patches & weathering streaks
      for (let i = 0; i < 240; i++) {
        const x = Math.floor(_hash(i, 19) * s);
        const y = Math.floor(_hash(i, 43) * s);
        const rust = _hash(i, 71) > 0.64;
        ctx.fillStyle = rust ? 'rgba(112,68,42,0.28)' : 'rgba(26,31,36,0.28)';
        ctx.fillRect(x, y, 4 + Math.floor(_hash(i, 89) * 14), 2 + Math.floor(_hash(i, 97) * 6));
      }
      _srApplyGrit(ctx, s, 20, 313);
      // Plate seams + rivet lines
      ctx.strokeStyle = 'rgba(18,22,26,0.58)';
      ctx.lineWidth = 3;
      for (let k = 0; k < s; k += 128) {
        ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(s, k); ctx.stroke();
        for (let rx = 18; rx < s; rx += 32) {
          ctx.fillStyle = 'rgba(22,26,30,0.65)';
          ctx.beginPath(); ctx.arc(rx, k + 12, 3.2, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(128,138,146,0.34)';
          ctx.beginPath(); ctx.arc(rx - 0.8, k + 11.2, 1.5, 0, Math.PI * 2); ctx.fill();
        }
      }
    }, true, 2, 1);

    const steelRough = _makeCanvasTex(512, (ctx, s) => {
      const img = ctx.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        const row = y * s;
        const streak = _srPixNoise(11, y, 331);
        for (let x = 0; x < s; x++) {
          const fine = _srPixNoise(x, y, 347);
          const rust = _srPixNoise(x >> 2, y >> 2, 353) > 205 ? 48 : 0;
          const val = 118 + (streak / 255) * 32 + (fine / 255) * 24 + rust;
          const v = val > 246 ? 246 : val;
          const i = (row + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }, false, 2, 1);

    const steelMat = new THREE.MeshStandardMaterial({
      map: steelMap, roughnessMap: steelRough, bumpMap: steelMap, bumpScale: 0.018,
      color: 0x9aa2a8, roughness: 0.56, metalness: 0.72,
    });

    // 4. Weathered timber top handrail & expansion trim — crisp 512px fibrous wood grain + bump
    const timberMap = _makeCanvasTex(512, (ctx, s) => {
      ctx.fillStyle = '#6c553e';
      ctx.fillRect(0, 0, s, s);
      // Plank bands with subtle hue shift
      for (let p = 0; p < 4; p++) {
        const py = p * 128;
        const base = 96 + Math.floor(_hash(p, 23) * 18);
        ctx.fillStyle = `rgb(${base},${Math.floor(base * 0.78)},${Math.floor(base * 0.56)})`;
        ctx.fillRect(0, py, s, 128);
      }
      // Fine horizontal wood grain fibers
      for (let y = 0; y < s; y += 2) {
        const wave = Math.sin(y * 0.14) * 8;
        const v = Math.floor(86 + _hash(y, 13) * 26 + wave);
        ctx.fillStyle = `rgba(${v},${Math.floor(v * 0.77)},${Math.floor(v * 0.55)},0.62)`;
        ctx.fillRect(0, y, s, 2);
      }
      // Occasional subtle knots & weathered cracks
      for (let k = 0; k < 6; k++) {
        const kx = _hash(k, 59) * s;
        const ky = _hash(k, 83) * s;
        ctx.fillStyle = 'rgba(46,34,24,0.42)';
        ctx.beginPath(); ctx.ellipse(kx, ky, 14, 5, 0, 0, Math.PI * 2); ctx.fill();
      }
      _srApplyGrit(ctx, s, 16, 419);
      // Plank seams
      ctx.strokeStyle = 'rgba(38,28,18,0.52)';
      ctx.lineWidth = 2.5;
      for (let y = 0; y < s; y += 128) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(s, y); ctx.stroke();
      }
    }, true, 4, 1);

    const timberMat = new THREE.MeshStandardMaterial({
      map: timberMap, bumpMap: timberMap, bumpScale: 0.022,
      color: 0xb89c80, roughness: 0.84, metalness: 0.04,
    });

    // 5. Road paint markings (directly reuse MP marking materials) & textured gravel shoulders
    let whitePaintMat = mpWhite;
    if (!whitePaintMat) {
      whitePaintMat = new THREE.MeshStandardMaterial({
        color: 0xc2c4c0, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.22,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      _srMaterials.push(whitePaintMat);
    }
    let amberPaintMat = mpAmber;
    if (!amberPaintMat) {
      amberPaintMat = new THREE.MeshStandardMaterial({
        color: 0xb28b3d, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.22,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      _srMaterials.push(amberPaintMat);
    }
    const gravelMap = _makeCanvasTex(512, (ctx, s) => {
      ctx.fillStyle = '#c8c4b8';
      ctx.fillRect(0, 0, s, s);
      _srApplyGrit(ctx, s, 44, 523);
      for (let i = 0; i < 650; i++) {
        const gx = _hash(i, 11) * s;
        const gy = _hash(i, 37) * s;
        const gr = 1.2 + _hash(i, 61) * 2.8;
        const shade = 148 + Math.floor(_hash(i, 79) * 72);
        ctx.fillStyle = `rgb(${shade},${shade - 3},${shade - 9})`;
        ctx.beginPath(); ctx.arc(gx, gy, gr, 0, Math.PI * 2); ctx.fill();
      }
    }, true, 3, 6);
    const shoulderMat = new THREE.MeshStandardMaterial({
      map: gravelMap, bumpMap: gravelMap, bumpScale: 0.025,
      color: 0x867e6d, roughness: 0.96, metalness: 0.01,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });

    _srMaterials.push(steelMat, timberMat, shoulderMat);
    return { concreteMat, sidewalkMat, asphaltMat, steelMat, timberMat, whitePaintMat, amberPaintMat, shoulderMat };
  }

  // Procedural tileable water ripple normal + roughness textures (zero external files)
  function _buildWaterMaterial() {
    const N = 256;
    const heightField = new Float32Array(N * N);
    const tau = Math.PI * 2;
    for (let y = 0; y < N; y++) {
      const v = y / N;
      for (let x = 0; x < N; x++) {
        const u = x / N;
        // Multi-frequency periodic ripples (strictly tileable on [0,1)^2)
        const w1 = Math.sin(tau * (u * 3 + v * 2)) * 0.34;
        const w2 = Math.sin(tau * (u * 5 - v * 4 + 0.31)) * 0.24;
        const w3 = Math.cos(tau * (u * 9 + v * 7 - 0.17)) * 0.16;
        const w4 = Math.sin(tau * (u * 13 - v * 11 + 0.62)) * 0.10;
        const w5 = Math.cos(tau * (u * 2 - v * 6 + 0.45)) * 0.16;
        heightField[y * N + x] = w1 + w2 + w3 + w4 + w5;
      }
    }

    _srWaterNormalTex = _makeCanvasTex(N, (ctx, s) => {
      const img = ctx.createImageData(s, s);
      const d = img.data;
      const str = 2.6;
      for (let y = 0; y < s; y++) {
        const ym = (y - 1 + s) % s, yp = (y + 1) % s;
        for (let x = 0; x < s; x++) {
          const xm = (x - 1 + s) % s, xp = (x + 1) % s;
          const dx = (heightField[y * s + xp] - heightField[y * s + xm]) * str;
          const dy = (heightField[yp * s + x] - heightField[ym * s + x]) * str;
          const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
          const idx = (y * s + x) * 4;
          d[idx]     = Math.round((-dx * inv * 0.5 + 0.5) * 255);
          d[idx + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
          d[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
          d[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }, false, 18, 12);

    _srWaterRoughTex = _makeCanvasTex(N, (ctx, s) => {
      const img = ctx.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const h = heightField[y * s + x];
          const v = Math.round(_clamp(0.16 + (0.5 - h * 0.22) * 0.22, 0.08, 0.38) * 255);
          const idx = (y * s + x) * 4;
          d[idx] = d[idx + 1] = d[idx + 2] = v;
          d[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }, false, 14, 9);

    _srWaterMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: _srWaterNormalTex,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: _srWaterRoughTex,
      roughness: 0.22,
      metalness: 0.28,
      transparent: true,
      opacity: 0.87,
      depthWrite: false,
    });
    _srMaterials.push(_srWaterMat);
    return _srWaterMat;
  }

  // Single-draw-call water mesh pruned strictly to the wet river & lake basin
  function _buildWaterMesh(root) {
    const cfg = SOUTH_RIVER_CFG;
    const x0 = -275, x1 = 255, z0 = 218, z1 = 392;
    const step = 4.0;
    const nx = Math.ceil((x1 - x0) / step);
    const nz = Math.ceil((z1 - z0) / step);
    const cols = nx + 1, rows = nz + 1;

    const hGrid = new Float32Array(cols * rows);
    for (let iz = 0; iz < rows; iz++) {
      const wz = z0 + iz * step;
      for (let ix = 0; ix < cols; ix++) {
        const wx = x0 + ix * step;
        hGrid[iz * cols + ix] = (typeof heightAt === 'function') ? heightAt(wx, wz) : 0;
      }
    }

    const vertRemap = new Int32Array(cols * rows).fill(-1);
    const pos = [], uvs = [], col = [], idx = [];
    const wy = cfg.waterY;

    const getVert = (ix, iz) => {
      const gi = iz * cols + ix;
      let vi = vertRemap[gi];
      if (vi >= 0) return vi;
      vi = pos.length / 3;
      vertRemap[gi] = vi;
      const wx = x0 + ix * step;
      const wz = z0 + iz * step;
      const bedH = hGrid[gi];
      const depth = Math.max(0, wy - bedH);
      // Shallow olive-teal near banks -> deeper slate-teal in mid-river & lake
      const deepT = _ss(0.05, 2.75, depth);
      const lakeBoost = _ss(35.0, 125.0, wx) * 0.16;
      const r = 0.27 * (1 - deepT) + (0.09 - lakeBoost * 0.02) * deepT;
      const g = 0.42 * (1 - deepT) + (0.24 + lakeBoost * 0.03) * deepT;
      const b = 0.40 * (1 - deepT) + (0.31 + lakeBoost * 0.06) * deepT;
      // Tuck dry-margin rim vertices slightly down so edges never float above banks
      const yOff = bedH > wy ? -0.05 : 0;
      pos.push(wx, wy + yOff, wz);
      uvs.push((wx - x0) / (x1 - x0), (wz - z0) / (z1 - z0));
      col.push(r, g, b);
      return vi;
    };

    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const h00 = hGrid[iz * cols + ix];
        const h10 = hGrid[iz * cols + ix + 1];
        const h01 = hGrid[(iz + 1) * cols + ix];
        const h11 = hGrid[(iz + 1) * cols + ix + 1];
        // Include quad only if at least one corner is submerged or right on shore
        if (Math.min(h00, h10, h01, h11) > wy + 0.42) continue;
        const v00 = getVert(ix, iz);
        const v10 = getVert(ix + 1, iz);
        const v01 = getVert(ix, iz + 1);
        const v11 = getVert(ix + 1, iz + 1);
        idx.push(v00, v01, v10, v10, v01, v11);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, _buildWaterMaterial());
    mesh.name = 'SOUTH_RIVER_LAKE_WATER';
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    root.add(mesh);
    _srWaterMesh = mesh;
  }

  // Helper to build a continuous terrain-conforming or arched ribbon strip mesh
  function _buildRibbonMesh(zStops, xLeftFn, xRightFn, yLeftFn, yRightFn, mat, name, uvScaleZ) {
    const pos = [], uvs = [], idx = [];
    const n = zStops.length;
    for (let i = 0; i < n; i++) {
      const z = zStops[i];
      const xl = xLeftFn(z), xr = xRightFn(z);
      const yl = yLeftFn(z, xl), yr = yRightFn(z, xr);
      const v = (z - zStops[0]) * (uvScaleZ || 0.08);
      pos.push(xl, yl, z, xr, yr, z);
      uvs.push(0, v, 1, v);
      if (i > 0) {
        const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.name = name;
    m.receiveShadow = true;
    return m;
  }

  // Grounding helper: always prefers walkable bridge/approach surface, then terrain height
  function _groundY(x, z) {
    const sy = southRiverSurfaceY(x, z);
    if (sy !== null) return sy;
    return (typeof heightAt === 'function') ? heightAt(x, z) : 0;
  }

  // Helper to add a static Cannon.js box collider + optional STATIC_AABBS wall
  function _addColliderBox(cx, cy, cz, hx, hy, hz, rx, addPlayerWall) {
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      const b = new CANNON.Body({ mass: 0 });
      if (typeof CANNON_GROUP_BUILDING !== 'undefined') b.collisionFilterGroup = CANNON_GROUP_BUILDING;
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
      b.position.set(cx, cy, cz);
      if (rx) b.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), rx);
      PHYS_WORLD.addBody(b);
      _srBodies.push(b);
    }
    if (addPlayerWall && typeof STATIC_AABBS !== 'undefined') {
      const aabb = {
        minX: cx - hx, maxX: cx + hx,
        minZ: cz - hz, maxZ: cz + hz,
        y0: cy - hy, y1: cy + hy,
      };
      STATIC_AABBS.push(aabb);
      _srAabbs.push(aabb);
    }
  }

  // Yaw-rotated static collider box (used by angled north-threshold jersey barriers)
  function _addYawColliderBox(cx, cy, cz, hx, hy, hz, ry) {
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      const b = new CANNON.Body({ mass: 0 });
      if (typeof CANNON_GROUP_BUILDING !== 'undefined') b.collisionFilterGroup = CANNON_GROUP_BUILDING;
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
      b.position.set(cx, cy, cz);
      if (ry) b.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), ry);
      PHYS_WORLD.addBody(b);
      _srBodies.push(b);
    }
    if (typeof STATIC_AABBS !== 'undefined') {
      const c = Math.abs(Math.cos(ry || 0)), s = Math.abs(Math.sin(ry || 0));
      const ex = hx * c + hz * s;
      const ez = hx * s + hz * c;
      const aabb = {
        minX: cx - ex, maxX: cx + ex,
        minZ: cz - ez, maxZ: cz + ez,
        y0: cy - hy, y1: cy + hy,
      };
      STATIC_AABBS.push(aabb);
      _srAabbs.push(aabb);
    }
  }

  // Build the gritty concrete-and-steel/timber bridge + seamless north & south approach roads
  function _buildBridgeAndRoads(root, mats) {
    const cfg = SOUTH_RIVER_CFG;
    const bridgeGroup = new THREE.Group();
    bridgeGroup.name = 'SOUTH_RIVER_BRIDGE';

    // ---- A. Arched bridge deck roadway & sidewalks (18 segments for smooth arch) ----
    const segs = 18;
    const bridgeZ = [];
    for (let i = 0; i <= segs; i++) {
      bridgeZ.push(cfg.bridgeZ0 + (cfg.bridgeLen * i) / segs);
    }

    // Roadway surface (with slight center crown using 3 vertices per cross-section)
    {
      const pos = [], uvs = [], idx = [];
      const hw = cfg.bridgeRoadHW;
      for (let i = 0; i <= segs; i++) {
        const z = bridgeZ[i];
        const yEdge = southRiverBridgeRoadY(z);
        const yCrown = yEdge + 0.035;
        const uvSc = 0.16;
        const v = (z - cfg.northApproachZ0) * uvSc;
        pos.push(-hw, yEdge, z, 0, yCrown, z, hw, yEdge, z);
        uvs.push(0, v, hw * uvSc, v, hw * 2 * uvSc, v);
        if (i > 0) {
          const p = (i - 1) * 3, c = i * 3;
          idx.push(p, c, p + 1, p + 1, c, c + 1);
          idx.push(p + 1, c + 1, p + 2, p + 2, c + 1, c + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const deckRoad = new THREE.Mesh(g, mats.asphaltMat);
      deckRoad.name = 'BRIDGE_DECK_ROAD';
      deckRoad.receiveShadow = true;
      bridgeGroup.add(deckRoad);
    }

    // Center double-amber lines & white edge lines on bridge deck (exact MP widths & offsets)
    for (const sgn of [-1, 1]) {
      const amber = _buildRibbonMesh(
        bridgeZ,
        () => sgn * 0.16 - 0.065,
        () => sgn * 0.16 + 0.065,
        z => southRiverBridgeRoadY(z) + 0.035 + 0.010,
        z => southRiverBridgeRoadY(z) + 0.035 + 0.010,
        mats.amberPaintMat, 'BRIDGE_AMBER_LINE', 0.2
      );
      bridgeGroup.add(amber);

      const edgeX = sgn * (cfg.bridgeRoadHW - 0.34);
      const white = _buildRibbonMesh(
        bridgeZ,
        () => edgeX - 0.06,
        () => edgeX + 0.06,
        z => southRiverBridgeRoadY(z) + 0.012,
        z => southRiverBridgeRoadY(z) + 0.012,
        mats.whitePaintMat, 'BRIDGE_EDGE_LINE', 0.2
      );
      bridgeGroup.add(white);
    }

    // Structural concrete deck underside, raised sidewalks, side girders & low railings
    // Batched into 4 per-material InstancedMeshes to keep draw calls minimal (4 instead of 194).
    const deckSlabThick = 0.68;
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const boxBuckets = { concrete: [], sidewalk: [], steel: [], timber: [] };
    const _bDummy = new THREE.Object3D();
    function _pushBridgeBox(bucket, px, py, pz, sx, sy, sz, rx, ry) {
      _bDummy.position.set(px, py, pz);
      _bDummy.rotation.set(rx || 0, ry || 0, 0);
      _bDummy.scale.set(sx, sy, sz);
      _bDummy.updateMatrix();
      boxBuckets[bucket].push(_bDummy.matrix.clone());
    }

    // 9 sloped segments matching arch curvature for solid deck slab, sidewalks, fascia girders & Cannon colliders
    const physSegs = 9;
    for (let i = 0; i < physSegs; i++) {
      const z0 = cfg.bridgeZ0 + (cfg.bridgeLen * i) / physSegs;
      const z1 = cfg.bridgeZ0 + (cfg.bridgeLen * (i + 1)) / physSegs;
      const zm = (z0 + z1) * 0.5;
      const y0 = southRiverBridgeRoadY(z0);
      const y1 = southRiverBridgeRoadY(z1);
      const ym = (y0 + y1) * 0.5;
      const dz = z1 - z0;
      const dy = y1 - y0;
      const segLen = Math.hypot(dz, dy) + (i === 0 || i === physSegs - 1 ? 0.0 : 0.06);
      const pitchX = -Math.atan2(dy, dz); // tilts +Z up when y1 > y0

      // Main reinforced concrete deck box (kept strictly below the concave arch roadway edge everywhere)
      _pushBridgeBox('concrete', 0, ym - deckSlabThick * 0.5 - 0.045, zm, cfg.bridgeTotalHW * 2 + 0.2, deckSlabThick, segLen, pitchX, 0);

      // Left & right raised concrete sidewalks + wheel-guard curbs + outer steel I-beam fascia
      for (const sgn of [-1, 1]) {
        const swCenter = sgn * (cfg.bridgeRoadHW + cfg.bridgeWalkW * 0.5);
        _pushBridgeBox('sidewalk', swCenter, ym + (cfg.bridgeWalkLift - 0.06) * 0.5, zm, cfg.bridgeWalkW, cfg.bridgeWalkLift + 0.06, segLen, pitchX, 0);

        // Low outer concrete parapet curb under steel railing posts
        _pushBridgeBox('concrete', sgn * cfg.bridgeRailingX, ym + cfg.bridgeWalkLift + 0.11, zm, 0.34, 0.24, segLen, pitchX, 0);

        // Riveted dark steel outer fascia girder
        _pushBridgeBox('steel', sgn * (cfg.bridgeTotalHW + 0.18), ym - 0.42, zm, 0.28, 0.92, segLen, pitchX, 0);

        // Two horizontal steel guardrails + weathered timber top handrail (low, open sightline)
        const railH1 = ym + cfg.bridgeWalkLift + 0.50;
        const railH2 = ym + cfg.bridgeWalkLift + 0.78;
        const topRailH = ym + cfg.bridgeWalkLift + 1.02;

        _pushBridgeBox('steel', sgn * cfg.bridgeRailingX, railH1, zm, 0.08, 0.07, segLen, pitchX, 0);
        _pushBridgeBox('steel', sgn * cfg.bridgeRailingX, railH2, zm, 0.08, 0.07, segLen, pitchX, 0);
        _pushBridgeBox('timber', sgn * cfg.bridgeRailingX, topRailH, zm, 0.18, 0.09, segLen, pitchX, 0);
      }

      // 3 under-deck longitudinal steel stringers
      for (const sx of [-4.2, 0, 4.2]) {
        _pushBridgeBox('steel', sx, ym - deckSlabThick - 0.24, zm, 0.24, 0.58, segLen, pitchX, 0);
      }

      // Cannon.js static deck collider for this arched segment (top flush with roadway)
      _addColliderBox(0, ym - 0.42, zm, cfg.bridgeTotalHW + 0.2, 0.42, segLen * 0.5, pitchX, false);
    }

    // Vertical steel stanchion posts every 3.6m along both sides of bridge
    const postCount = 16;
    for (let i = 0; i < postCount; i++) {
      const z = cfg.bridgeZ0 + (cfg.bridgeLen * i) / (postCount - 1);
      const y = southRiverBridgeRoadY(z) + cfg.bridgeWalkLift;
      for (const sgn of [-1, 1]) {
        _pushBridgeBox('steel', sgn * cfg.bridgeRailingX, y + 0.54, z, 0.12, 0.90, 0.12, 0, 0);
      }
    }

    // 4 concrete bridge-end corner bollards/pilasters (flat steel joint removed so crowned lanes stay seamless)
    for (const endZ of [cfg.bridgeZ0, cfg.bridgeZ1]) {
      const yEnd = southRiverBridgeRoadY(endZ);
      for (const sgn of [-1, 1]) {
        _pushBridgeBox('concrete', sgn * cfg.bridgeRailingX, yEnd + cfg.bridgeWalkLift + 0.56, endZ, 0.62, 1.32, 0.72, 0, 0);
        _pushBridgeBox('steel', sgn * cfg.bridgeRailingX, yEnd + cfg.bridgeWalkLift + 1.24, endZ, 0.70, 0.10, 0.80, 0, 0);
      }
    }

    // Cannon.js + player STATIC_AABBS railing barriers along both sides of the bridge
    const railMidZ = (cfg.bridgeZ0 + cfg.bridgeZ1) * 0.5;
    for (const sgn of [-1, 1]) {
      _addColliderBox(
        sgn * (cfg.bridgeRailingX + 0.08),
        1.15,
        railMidZ,
        0.24,
        1.35,
        cfg.bridgeLen * 0.5 + 0.4,
        0,
        true
      );
    }

    // ---- B. Concrete abutments + flush straight retaining walls tucked cleanly below sidewalks ----
    // Kept strictly below y = -0.25m and within bridgeTotalHW (±8.4m) so nothing ever clips
    // onto the roadway/white edge lines or juts sideways past the sidewalk outer edges.
    const abutSpecs = [
      { z: cfg.bridgeZ0 - 1.7, dir: -1 },
      { z: cfg.bridgeZ1 + 1.7, dir:  1 },
    ];
    for (const ab of abutSpecs) {
      _pushBridgeBox('concrete', 0, -2.65, ab.z, cfg.bridgeTotalHW * 2 - 0.08, 4.5, 3.4, 0, 0);

      for (const sgn of [-1, 1]) {
        _pushBridgeBox('concrete', sgn * (cfg.bridgeTotalHW - 0.34), -2.45, ab.z, 0.64, 4.3, 3.4, 0, 0);
      }
    }

    // ---- C. Twin reinforced-concrete river piers with cutwater noses & cap beams ----
    const pierZs = [244.0, 262.0];
    const cylGeo = new THREE.CylinderGeometry(0.95, 1.15, 6.2, 10);
    for (const pz of pierZs) {
      const deckY = southRiverBridgeRoadY(pz);
      // Cap beam supporting steel stringers
      _pushBridgeBox('concrete', 0, deckY - deckSlabThick - 0.88, pz, cfg.bridgeTotalHW * 2 - 1.2, 0.85, 1.65, 0, 0);

      for (const px of [-5.2, 5.2]) {
        const col = new THREE.Mesh(cylGeo, mats.concreteMat);
        col.scale.set(1.45, 1.0, 1.0); // elongated along X (river flow direction)
        col.position.set(px, deckY - deckSlabThick - 4.15, pz);
        col.castShadow = true;
        col.receiveShadow = true;
        bridgeGroup.add(col);

        _addColliderBox(px, deckY - deckSlabThick - 4.15, pz, 1.45, 3.1, 1.05, 0, true);
      }
    }

    // Flush batched bridge boxes into 4 InstancedMeshes
    const bucketDefs = [
      { key: 'concrete', mat: mats.concreteMat, name: 'BRIDGE_CONCRETE_INST', cast: true, recv: true },
      { key: 'sidewalk', mat: mats.sidewalkMat, name: 'BRIDGE_SIDEWALK_INST', cast: true, recv: true },
      { key: 'steel',    mat: mats.steelMat,    name: 'BRIDGE_STEEL_INST',    cast: true, recv: true },
      { key: 'timber',   mat: mats.timberMat,   name: 'BRIDGE_TIMBER_INST',   cast: true, recv: true },
    ];
    for (const bd of bucketDefs) {
      const list = boxBuckets[bd.key];
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(boxGeo, bd.mat, list.length);
      im.name = bd.name;
      im.castShadow = bd.cast;
      im.receiveShadow = bd.recv;
      im.frustumCulled = false;
      for (let i = 0; i < list.length; i++) im.setMatrixAt(i, list[i]);
      im.instanceMatrix.needsUpdate = true;
      bridgeGroup.add(im);
    }

    // ---- D. Seamless North Approach Road (z = 210.0 .. 226.0) ----
    // Uses exact Master Planner z=210 elevations (edge=0.046, crown=0.066, walk=0.190) and
    // bridges the MP segment-end stripe setback (amber stops at z=208.8, white at z=209.4).
    const mpEdge0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y  !== undefined) ? MASTER_PLANNER.MP_ROAD_EDGE_Y  : 0.046;
    const mpCrown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined) ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;
    const mpWalk0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_WALK_TOP_Y   !== undefined) ? MASTER_PLANNER.MP_WALK_TOP_Y   : 0.190;

    const northZ = [209.92];
    for (let i = 0; i <= 8; i++) northZ.push(cfg.northApproachZ0 + (16.0 * i) / 8);
    const northAmberZ = [208.60, 209.40, ...northZ.slice(1)];
    const northEdgeZ  = [209.20, 209.60, ...northZ.slice(1)];

    const northRoadHW = z => {
      const t = _clamp((z - cfg.northApproachZ0) / 16.0, 0, 1);
      const sm = t * t * (3 - 2 * t);
      return 7.0 + (cfg.bridgeRoadHW - 7.0) * sm;
    };
    const northWalkOuter = z => {
      const t = _clamp((z - cfg.northApproachZ0) / 16.0, 0, 1);
      const sm = t * t * (3 - 2 * t);
      return 10.04 + (cfg.bridgeTotalHW - 10.04) * sm;
    };
    const northRoadY = (z, x) => {
      const t = _clamp((z - cfg.northApproachZ0) / 16.0, 0, 1);
      const sm = t * t * (3 - 2 * t);
      const hw = northRoadHW(z);
      const u = Math.min(1, Math.abs(x) / hw);
      const edgeL = mpEdge0 + (cfg.bridgeBaseY - mpEdge0) * sm;
      const crownL = mpCrown0 + (cfg.bridgeBaseY + 0.035 - mpCrown0) * sm;
      return edgeL + (crownL - edgeL) * (1 - u * u);
    };
    const northWalkY = z => {
      const t = _clamp((z - cfg.northApproachZ0) / 16.0, 0, 1);
      const sm = t * t * (3 - 2 * t);
      return mpWalk0 + (cfg.bridgeBaseY + cfg.bridgeWalkLift - mpWalk0) * sm;
    };

    // North approach roadway (3-vertex crowned strip matching Master Planner 0.16 world UV scale)
    {
      const pos = [], uvs = [], idx = [];
      const uvSc = 0.16;
      for (let i = 0; i < northZ.length; i++) {
        const z = northZ[i];
        const hw = northRoadHW(z);
        const ye = northRoadY(z, hw), yc = northRoadY(z, 0);
        const v = (z - cfg.northApproachZ0) * uvSc;
        pos.push(-hw, ye, z, 0, yc, z, hw, ye, z);
        uvs.push(0, v, hw * uvSc, v, hw * 2 * uvSc, v);
        if (i > 0) {
          const p = (i - 1) * 3, c = i * 3;
          idx.push(p, c, p + 1, p + 1, c, c + 1);
          idx.push(p + 1, c + 1, p + 2, p + 2, c + 1, c + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mats.asphaltMat);
      m.name = 'NORTH_APPROACH_ROAD';
      m.receiveShadow = true;
      bridgeGroup.add(m);
    }

    // North approach raised sidewalks + curbs + continuous paint lines into art_ns_spine
    for (const sgn of [-1, 1]) {
      const swTop = _buildRibbonMesh(
        northZ,
        z => sgn < 0 ? -northWalkOuter(z) : northRoadHW(z),
        z => sgn < 0 ? -northRoadHW(z) : northWalkOuter(z),
        z => northWalkY(z),
        z => northWalkY(z),
        mats.sidewalkMat, 'NORTH_APPROACH_SIDEWALK', 0.28
      );
      bridgeGroup.add(swTop);

      // Inner curb vertical face & outer skirt so sidewalk is grounded
      const curbFace = _buildRibbonMesh(
        northZ,
        z => sgn * northRoadHW(z),
        z => sgn * northRoadHW(z),
        z => sgn < 0 ? northWalkY(z) : -0.18,
        z => sgn < 0 ? -0.18 : northWalkY(z),
        mats.concreteMat, 'NORTH_APPROACH_CURB', 0.35
      );
      bridgeGroup.add(curbFace);

      const outerSkirt = _buildRibbonMesh(
        northZ,
        z => sgn * northWalkOuter(z),
        z => sgn * northWalkOuter(z),
        z => sgn < 0 ? -0.24 : northWalkY(z),
        z => sgn < 0 ? northWalkY(z) : -0.24,
        mats.concreteMat, 'NORTH_APPROACH_SKIRT', 0.35
      );
      bridgeGroup.add(outerSkirt);

      bridgeGroup.add(_buildRibbonMesh(
        northAmberZ,
        () => sgn * 0.16 - 0.065,
        () => sgn * 0.16 + 0.065,
        z => northRoadY(z, 0) + 0.010,
        z => northRoadY(z, 0) + 0.010,
        mats.amberPaintMat, 'NORTH_APPROACH_AMBER', 0.2
      ));
      bridgeGroup.add(_buildRibbonMesh(
        northEdgeZ,
        z => sgn * (northRoadHW(z) - 0.34) - 0.06,
        z => sgn * (northRoadHW(z) - 0.34) + 0.06,
        z => northRoadY(z, northRoadHW(z) - 0.34) + 0.012,
        z => northRoadY(z, northRoadHW(z) - 0.34) + 0.012,
        mats.whitePaintMat, 'NORTH_APPROACH_EDGE', 0.2
      ));
    }

    // ---- E. South Outskirts Approach Road (z = 280.0 .. 338.0) ----
    const southSegs = 16;
    const southZ = [];
    for (let i = 0; i <= southSegs; i++) {
      southZ.push(cfg.southApproachZ0 + ((cfg.southApproachZ1 - cfg.southApproachZ0) * i) / southSegs);
    }
    const southRoadHW = z => {
      const t = (z - cfg.southApproachZ0) / (cfg.southApproachZ1 - cfg.southApproachZ0);
      const sm = t * t * (3 - 2 * t);
      return cfg.southApproachRoadHWStart + (cfg.southApproachRoadHWEnd - cfg.southApproachRoadHWStart) * sm;
    };
    const southRoadY = (z, x) => {
      const y = southRiverSurfaceY(x, z);
      return y !== null ? y : ((typeof heightAt === 'function') ? heightAt(x, z) + 0.04 : 0.04);
    };

    // Crowned south outskirts asphalt road
    {
      const pos = [], uvs = [], idx = [];
      for (let i = 0; i < southZ.length; i++) {
        const z = southZ[i];
        const hw = southRoadHW(z);
        const yl = southRoadY(z, -hw), yc = southRoadY(z, 0), yr = southRoadY(z, hw);
        const uvSc = 0.16;
        const v = (z - cfg.southApproachZ0) * uvSc;
        pos.push(-hw, yl, z, 0, yc, z, hw, yr, z);
        uvs.push(0, v, hw * uvSc, v, hw * 2 * uvSc, v);
        if (i > 0) {
          const p = (i - 1) * 3, c = i * 3;
          idx.push(p, c, p + 1, p + 1, c, c + 1);
          idx.push(p + 1, c + 1, p + 2, p + 2, c + 1, c + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mats.asphaltMat);
      m.name = 'SOUTH_APPROACH_ROAD';
      m.receiveShadow = true;
      bridgeGroup.add(m);
    }

    // Soft natural gravel/dirt shoulders flanking the south outskirts approach
    for (const sgn of [-1, 1]) {
      const sh = _buildRibbonMesh(
        southZ,
        z => sgn < 0 ? -(southRoadHW(z) + 2.5) : southRoadHW(z) - 0.08,
        z => sgn < 0 ? -(southRoadHW(z) - 0.08) : (southRoadHW(z) + 2.5),
        (z, x) => {
          const gy = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
          return sgn < 0 ? Math.max(gy + 0.015, southRoadY(z, x) - 0.04) : southRoadY(z, sgn * southRoadHW(z));
        },
        (z, x) => {
          const gy = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
          return sgn < 0 ? southRoadY(z, sgn * southRoadHW(z)) : Math.max(gy + 0.015, southRoadY(z, x) - 0.04);
        },
        mats.shoulderMat, 'SOUTH_APPROACH_SHOULDER', 0.16
      );
      bridgeGroup.add(sh);

      // Dashed amber centerline + faded white edge lines on south approach
      bridgeGroup.add(_buildRibbonMesh(
        southZ.slice(0, southZ.length - 1),
        z => sgn * (southRoadHW(z) - 0.30) - 0.05,
        z => sgn * (southRoadHW(z) - 0.30) + 0.05,
        z => southRoadY(z, sgn * (southRoadHW(z) - 0.30)) + 0.012,
        z => southRoadY(z, sgn * (southRoadHW(z) - 0.30)) + 0.012,
        mats.whitePaintMat, 'SOUTH_APPROACH_EDGE', 0.2
      ));
    }

    // Dashed center amber stripes on south approach
    for (let z = cfg.southApproachZ0 + 3.0; z < cfg.southApproachZ1 - 6.0; z += 7.5) {
      const zEnd = Math.min(z + 3.0, cfg.southApproachZ1 - 5.0);
      const yA = southRoadY(z, 0) + 0.012;
      const yB = southRoadY(zEnd, 0) + 0.012;
      bridgeGroup.add(_buildRibbonMesh(
        [z, zEnd],
        () => -0.07,
        () => 0.07,
        zz => zz === z ? yA : yB,
        zz => zz === z ? yA : yB,
        mats.amberPaintMat, 'SOUTH_APPROACH_DASH', 0.3
      ));
    }

    root.add(bridgeGroup);
  }

  // =========================================================================
  // PEACEFUL SHORELINE ROCKS, REEDS & OUTSKIRTS TREES (INSTANCED)
  // =========================================================================
  function _buildShorelineNature(root) {
    const cfg = SOUTH_RIVER_CFG;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    // Deterministic PRNG
    let seed = 0x534f5554;
    const rnd = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const isClearOfRoad = (x, z, pad) => {
      if (z >= 205 && z <= 345 && Math.abs(x) < (11.5 + (pad || 0))) return false;
      return true;
    };

    // ---- 1. Shoreline rocks & mossy river boulders (1 InstancedMesh) ----
    const rockGeo = new THREE.IcosahedronGeometry(0.65, 1);
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const vx = rp.getX(i), vy = rp.getY(i), vz = rp.getZ(i);
      const j = 0.78 + 0.42 * _hash(Math.round(vx * 50) + i * 7, Math.round(vz * 50) + Math.round(vy * 30));
      rp.setXYZ(i, vx * j, vy * j * 0.68, vz * j);
    }
    rockGeo.computeVertexNormals();
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0.04, flatShading: true,
    });
    _srMaterials.push(rockMat);

    const rockSpots = [];
    for (let tries = 0; tries < 1400 && rockSpots.length < 115; tries++) {
      const x = -230 + rnd() * 475;
      const z = 222 + rnd() * 160;
      if (!isClearOfRoad(x, z, 2.2)) continue;
      const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
      // Sit along wet/damp bank edge
      if (h > -2.15 && h < -0.45) {
        rockSpots.push({ x, y: h, z });
      }
    }
    if (rockSpots.length) {
      const rockIM = new THREE.InstancedMesh(rockGeo, rockMat, rockSpots.length);
      rockIM.name = 'SOUTH_RIVER_ROCKS';
      rockIM.castShadow = true;
      rockIM.receiveShadow = true;
      for (let i = 0; i < rockSpots.length; i++) {
        const s = rockSpots[i];
        const sc = 0.55 + rnd() * 1.45;
        dummy.position.set(s.x, s.y + sc * 0.14, s.z);
        dummy.rotation.set((rnd() - 0.5) * 0.4, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.4);
        dummy.scale.set(sc * (0.85 + rnd() * 0.55), sc * (0.55 + rnd() * 0.55), sc * (0.85 + rnd() * 0.55));
        dummy.updateMatrix();
        rockIM.setMatrixAt(i, dummy.matrix);
        const v = 0.34 + rnd() * 0.16;
        const moss = rnd() * 0.05;
        color.setRGB(v, v + moss, v - 0.02);
        rockIM.setColorAt(i, color);
      }
      rockIM.instanceMatrix.needsUpdate = true;
      if (rockIM.instanceColor) rockIM.instanceColor.needsUpdate = true;
      rockIM.frustumCulled = false;
      root.add(rockIM);
    }

    // ---- 2. Shoreline reeds / cattail tufts (1 InstancedMesh) ----
    // 5 fanned thin blades per reed clump, pivoted at bottom-center
    const reedPos = [], reedIdx = [];
    for (let b = 0; b < 5; b++) {
      const ang = (b / 5) * Math.PI * 2 + 0.3;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const lean = 0.14 + (b % 2) * 0.09;
      const h = 1.15 + (b % 3) * 0.26;
      const w = 0.045;
      const bx = -sa * w, bz = ca * w;
      const base = reedPos.length / 3;
      reedPos.push(
        ca * 0.06 - bx, 0, sa * 0.06 - bz,
        ca * 0.06 + bx, 0, sa * 0.06 + bz,
        ca * (0.06 + lean), h, sa * (0.06 + lean)
      );
      reedIdx.push(base, base + 1, base + 2);
    }
    const reedGeo = new THREE.BufferGeometry();
    reedGeo.setAttribute('position', new THREE.Float32BufferAttribute(reedPos, 3));
    reedGeo.setIndex(reedIdx);
    reedGeo.computeVertexNormals();
    const reedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.88, metalness: 0.0, side: THREE.DoubleSide,
    });
    _srMaterials.push(reedMat);

    const reedSpots = [];
    for (let tries = 0; tries < 2200 && reedSpots.length < 180; tries++) {
      const x = -225 + rnd() * 470;
      const z = 224 + rnd() * 158;
      if (!isClearOfRoad(x, z, 3.0)) continue;
      const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
      if (h > cfg.waterY - 0.45 && h < cfg.waterY + 0.42) {
        reedSpots.push({ x, y: h, z });
      }
    }
    if (reedSpots.length) {
      const reedIM = new THREE.InstancedMesh(reedGeo, reedMat, reedSpots.length);
      reedIM.name = 'SOUTH_RIVER_REEDS';
      reedIM.receiveShadow = true;
      for (let i = 0; i < reedSpots.length; i++) {
        const s = reedSpots[i];
        const sc = 0.78 + rnd() * 0.65;
        dummy.position.set(s.x, s.y - 0.05, s.z);
        dummy.rotation.set((rnd() - 0.5) * 0.12, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.12);
        dummy.scale.set(sc, sc * (0.85 + rnd() * 0.4), sc);
        dummy.updateMatrix();
        reedIM.setMatrixAt(i, dummy.matrix);
        const dry = rnd();
        color.setRGB(0.28 + dry * 0.16, 0.36 + dry * 0.10, 0.17 + dry * 0.06);
        reedIM.setColorAt(i, color);
      }
      reedIM.instanceMatrix.needsUpdate = true;
      if (reedIM.instanceColor) reedIM.instanceColor.needsUpdate = true;
      reedIM.frustumCulled = false;
      root.add(reedIM);
    }

    // ---- 3. Peaceful outskirts lakeside & bank pines (2 InstancedMeshes: trunks + 3-tier canopies) ----
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.30, 3.8, 7);
    trunkGeo.translate(0, 1.9, 0);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.94, metalness: 0.02, flatShading: true,
    });
    _srMaterials.push(trunkMat);

    // 3-tier layered conifer canopy merged into 1 lightweight BufferGeometry
    const tierSpecs = [
      { r: 2.35, h: 3.0, y: 3.4 },
      { r: 1.85, h: 2.7, y: 5.2 },
      { r: 1.25, h: 2.3, y: 6.8 },
    ];
    const cPos = [], cNorm = [], cIdx = [];
    for (const ts of tierSpecs) {
      const cg = new THREE.ConeGeometry(ts.r, ts.h, 7, 1);
      cg.translate(0, ts.y, 0);
      const base = cPos.length / 3;
      const p = cg.attributes.position, n = cg.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        cPos.push(p.getX(i), p.getY(i), p.getZ(i));
        cNorm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      if (cg.index) {
        const ix = cg.index.array;
        for (let i = 0; i < ix.length; i++) cIdx.push(base + ix[i]);
      }
      cg.dispose();
    }
    const canopyGeo = new THREE.BufferGeometry();
    canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
    canopyGeo.setAttribute('normal', new THREE.Float32BufferAttribute(cNorm, 3));
    canopyGeo.setIndex(cIdx);
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.88, metalness: 0.0, flatShading: true,
    });
    _srMaterials.push(canopyMat);

    const treeSpots = [];
    // Curated clusters flanking the south outskirts approach, west banks, and lake shore
    // — strictly outside |x| < 17 on the approach/bridge so the north spine sightline stays wide open.
    const treeZones = [
      { x0: -140, x1: -20, z0: 218, z1: 230, n: 8 },  // north-west riverbank edge
      { x0:  -95, x1: -18, z0: 278, z1: 345, n: 12 }, // south-west bank & approach flank
      { x0:   18, x1:  60, z0: 326, z1: 372, n: 8 },  // south-east approach & lakeside grove
      { x0:   32, x1: 110, z0: 218, z1: 234, n: 6 },  // north shore overlooking lake
      { x0:  185, x1: 255, z0: 245, z1: 365, n: 10 }, // far east lake shore backdrop
      { x0:   75, x1: 195, z0: 364, z1: 396, n: 8 },  // far south lake shore backdrop
    ];
    for (const tz of treeZones) {
      let placed = 0;
      for (let tries = 0; tries < tz.n * 18 && placed < tz.n; tries++) {
        const x = tz.x0 + rnd() * (tz.x1 - tz.x0);
        const z = tz.z0 + rnd() * (tz.z1 - tz.z0);
        if (!isClearOfRoad(x, z, 6.5)) continue;
        const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
        if (h < -0.55) continue; // keep trees on dry upper banks
        let tooClose = false;
        for (let k = 0; k < treeSpots.length; k++) {
          const dx = treeSpots[k].x - x, dz = treeSpots[k].z - z;
          if (dx * dx + dz * dz < 6.5 * 6.5) { tooClose = true; break; }
        }
        if (tooClose) continue;
        treeSpots.push({ x, y: h, z });
        placed++;
      }
    }

    if (treeSpots.length) {
      const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, canopyMat, treeSpots.length);
      trunkIM.name = 'SOUTH_RIVER_TREE_TRUNKS';
      canopyIM.name = 'SOUTH_RIVER_TREE_CANOPIES';
      trunkIM.castShadow = true;
      trunkIM.receiveShadow = true;
      canopyIM.castShadow = true;
      canopyIM.receiveShadow = true;

      for (let i = 0; i < treeSpots.length; i++) {
        const s = treeSpots[i];
        const sc = 0.85 + rnd() * 0.48;
        dummy.position.set(s.x, s.y - 0.12, s.z);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.9 + rnd() * 0.2), sc, sc * (0.9 + rnd() * 0.2));
        dummy.updateMatrix();
        trunkIM.setMatrixAt(i, dummy.matrix);
        canopyIM.setMatrixAt(i, dummy.matrix);

        const tv = 0.28 + rnd() * 0.10;
        color.setRGB(tv * 1.15, tv * 0.85, tv * 0.62);
        trunkIM.setColorAt(i, color);

        const gv = 0.82 + rnd() * 0.30;
        color.setRGB(0.16 * gv, 0.28 * gv, 0.15 * gv);
        canopyIM.setColorAt(i, color);

        // Simple trunk collision box so player cannot walk through trees
        _addColliderBox(s.x, s.y + 1.8 * sc, s.z, 0.34 * sc, 1.8 * sc, 0.34 * sc, 0, true);
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      trunkIM.frustumCulled = false;
      canopyIM.frustumCulled = false;
      root.add(trunkIM);
      root.add(canopyIM);
    }
  }

  // =========================================================================
  // PASS 2A: SUBTLE BRIDGE STORYTELLING (OVERTURNED BUCKET + NO LOITERING SIGN)
  // =========================================================================
  function _buildBridgeStorytelling(root, mats) {
    const storyGroup = new THREE.Group();
    storyGroup.name = 'SOUTH_RIVER_STORYTELLING';

    // 1. ONE weathered, overturned metal bucket on the east bridge sidewalk
    //    tucked near the railing around z = 252.4 (near arch crown z = 253.0).
    {
      const bx = 7.72, bz = 252.40;
      const by = _groundY(bx, bz);
      const rTop = 0.165, rBot = 0.130, h = 0.30;
      const coneTilt = Math.atan2(rTop - rBot, h); // rests both rim & base flush on sidewalk

      const galvMat = new THREE.MeshStandardMaterial({
        color: 0x7b8082, roughness: 0.64, metalness: 0.58, side: THREE.DoubleSide,
      });
      const rustRimMat = new THREE.MeshStandardMaterial({
        color: 0x5c4234, roughness: 0.86, metalness: 0.34,
      });
      const darkInMat = new THREE.MeshStandardMaterial({
        color: 0x26292a, roughness: 0.94, metalness: 0.15,
      });
      _srMaterials.push(galvMat, rustRimMat, darkInMat);

      const bucketRoot = new THREE.Group();
      bucketRoot.name = 'BRIDGE_OVERTURNED_BUCKET';
      // Follow slight sidewalk arch slope along Z
      const dyZ = _groundY(bx, bz + 0.25) - _groundY(bx, bz - 0.25);
      const slopePitch = -Math.atan2(dyZ, 0.5);
      bucketRoot.position.set(bx, by, bz);
      bucketRoot.rotation.set(slopePitch, -0.58, 0);

      const bodyPivot = new THREE.Group();
      // Tilt cylinder onto its side so both rim and bottom chime touch y = 0
      bodyPivot.position.y = ((rTop + rBot) * 0.5) * Math.cos(coneTilt) + 0.004;
      bodyPivot.rotation.z = Math.PI * 0.5 - coneTilt;

      const shell = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 14, 1, true), galvMat);
      shell.castShadow = true;
      shell.receiveShadow = true;
      bodyPivot.add(shell);

      // Recessed bottom cap + dark interior floor
      const bottomCap = new THREE.Mesh(new THREE.CircleGeometry(rBot - 0.002, 14), rustRimMat);
      bottomCap.rotation.x = Math.PI * 0.5;
      bottomCap.position.y = -h * 0.5 + 0.012;
      bodyPivot.add(bottomCap);

      const innerFloor = new THREE.Mesh(new THREE.CircleGeometry(rBot - 0.004, 14), darkInMat);
      innerFloor.rotation.x = -Math.PI * 0.5;
      innerFloor.position.y = -h * 0.5 + 0.016;
      bodyPivot.add(innerFloor);

      // Rolled upper lip rim & rusted lower chime ring
      const lip = new THREE.Mesh(new THREE.TorusGeometry(rTop, 0.011, 7, 16), rustRimMat);
      lip.rotation.x = Math.PI * 0.5;
      lip.position.y = h * 0.5;
      lip.castShadow = true;
      bodyPivot.add(lip);

      const chime = new THREE.Mesh(new THREE.TorusGeometry(rBot, 0.008, 6, 14), rustRimMat);
      chime.rotation.x = Math.PI * 0.5;
      chime.position.y = -h * 0.5 + 0.006;
      bodyPivot.add(chime);

      // Wire bail handle draped toward the sidewalk
      const handle = new THREE.Mesh(new THREE.TorusGeometry(rTop + 0.012, 0.006, 5, 14, Math.PI), mats.steelMat);
      handle.position.y = h * 0.5 - 0.025;
      handle.rotation.x = 0.88;
      handle.castShadow = true;
      bodyPivot.add(handle);

      bucketRoot.add(bodyPivot);
      storyGroup.add(bucketRoot);
    }

    // 2. ONE cold, weathered metal signpost on the west bridge sidewalk edge
    //    facing south (+Z) toward an approaching player: "NO LOITERING"
    {
      const sx = -7.95, sz = 265.80;
      const sy = _groundY(sx, sz);

      const signTex = _makeCanvasTex(256, (ctx, s) => {
        const w = s, h = s;
        // Faded cold matte slate-white painted steel base
        ctx.fillStyle = '#c8c8c3';
        ctx.fillRect(0, 0, w, h);

        // Subtle weathering grain & vertical grime streaks
        for (let i = 0; i < 650; i++) {
          const px = Math.floor(_hash(i, 13) * w);
          const py = Math.floor(_hash(i, 29) * h);
          const dark = _hash(i, 47) > 0.45;
          ctx.fillStyle = dark ? 'rgba(62,64,66,0.08)' : 'rgba(104,72,52,0.07)';
          ctx.fillRect(px, py, 2 + Math.floor(_hash(i, 53) * 4), 2 + Math.floor(_hash(i, 61) * 14));
        }

        // Chipped edge patina
        ctx.strokeStyle = '#53473e';
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, w - 10, h - 10);

        // Crisp dark inner regulatory border
        ctx.strokeStyle = '#1f2326';
        ctx.lineWidth = 8;
        ctx.strokeRect(18, 18, w - 36, h - 36);

        // Rust drips from top & bottom mounting bolts
        const bolts = [[w * 0.5, 42], [w * 0.5, h - 42]];
        for (const [bx, by] of bolts) {
          ctx.fillStyle = 'rgba(98,62,40,0.45)';
          ctx.fillRect(bx - 5, by, 10, 26);
          ctx.fillStyle = '#474c50';
          ctx.beginPath();
          ctx.arc(bx, by, 6, 0, Math.PI * 2);
          ctx.fill();
        }

        // Blunt regulatory lettering — NO LOITERING only
        ctx.fillStyle = '#181b1e';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 58px sans-serif';
        ctx.fillText('NO', w * 0.5, h * 0.39);
        ctx.font = 'bold 34px sans-serif';
        ctx.fillText('LOITERING', w * 0.5, h * 0.59);
      }, true, 1, 1);
      if (signTex) signTex.wrapS = signTex.wrapT = THREE.ClampToEdgeWrapping;

      const signFaceMat = new THREE.MeshStandardMaterial({
        map: signTex, color: 0xffffff, roughness: 0.72, metalness: 0.24,
      });
      const signBackMat = new THREE.MeshStandardMaterial({
        color: 0x5c6266, roughness: 0.62, metalness: 0.64,
      });
      _srMaterials.push(signFaceMat, signBackMat);

      const signGroup = new THREE.Group();
      signGroup.name = 'BRIDGE_SIGN_NO_LOITERING';
      signGroup.position.set(sx, sy, sz);

      // Base mounting plate + 4 anchor bolts
      const basePlate = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.025, 0.24), mats.steelMat);
      basePlate.position.y = 0.0125;
      basePlate.castShadow = true;
      basePlate.receiveShadow = true;
      signGroup.add(basePlate);

      // Galvanized tubular steel post
      const postH = 2.38;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.044, postH, 8), signBackMat);
      post.position.y = postH * 0.5;
      post.castShadow = true;
      post.receiveShadow = true;
      signGroup.add(post);

      // Weather cap
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.03, 8), mats.steelMat);
      cap.position.y = postH + 0.01;
      signGroup.add(cap);

      // Stamped metal sign panel facing south (+Z)
      const panelW = 0.68, panelH = 0.80, panelY = 1.90;
      const backing = new THREE.Mesh(new THREE.BoxGeometry(panelW, panelH, 0.018), signBackMat);
      backing.position.set(0, panelY, 0.052);
      backing.castShadow = true;
      backing.receiveShadow = true;
      signGroup.add(backing);

      const face = new THREE.Mesh(new THREE.PlaneGeometry(panelW - 0.01, panelH - 0.01), signFaceMat);
      face.position.set(0, panelY, 0.0625);
      face.receiveShadow = true;
      signGroup.add(face);

      // Rear mounting clamp straps around post
      for (const cy of [panelY - 0.24, panelY + 0.24]) {
        const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.045, 0.11), mats.steelMat);
        clamp.position.set(0, cy, 0.008);
        signGroup.add(clamp);
      }

      storyGroup.add(signGroup);
      _addColliderBox(sx, sy + 1.15, sz, 0.08, 1.15, 0.08, 0, true);
    }

    root.add(storyGroup);
  }

  // =========================================================================
  // PASS 2B: SPARSE LEVEL 1 TK PROPS ALONG SOUTH BANK / SHOULDERS (8 TOTAL)
  // Registered directly into the existing propMeshPool + propBodies system so
  // Level 1 players can aim, seize, hold, pin, push, and throw them natively.
  // =========================================================================
  function _buildRiverTkProps(root, mats) {
    if (typeof propMeshPool === 'undefined' || typeof propBodies === 'undefined' ||
        typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD || typeof CANNON === 'undefined') {
      return;
    }

    const _zToY = (typeof Z_TO_Y !== 'undefined')
      ? Z_TO_Y
      : new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI * 0.5);

    // Helper: create a small dedicated InstancedMesh pool registered with propMeshPool
    function _makeTkPool(name, geo, mat, cap) {
      const im = new THREE.InstancedMesh(geo, mat, cap);
      im.name = name;
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      im.count = 0;
      const pool = { mesh: im, meshes: [im], slots: new Array(cap).fill(null), free: [] };
      for (let i = cap - 1; i >= 0; i--) pool.free.push(i);
      propMeshPool.set(im, pool);
      _srTkPools.push(pool);
      root.add(im);
      return pool;
    }

    // Helper: spawn one Level 1 TK prop record inside propBodies & sleep cleanly on ground
    function _spawnTkProp(pool, propType, x, z, shape, shapeOrient, support, mass, yaw, pitchX, dims) {
      if (!pool.free.length) return null;
      const slot = pool.free.pop();
      if (slot + 1 > pool.mesh.count) pool.mesh.count = slot + 1;

      const gy = _groundY(x, z);
      const body = new CANNON.Body({
        mass,
        position: new CANNON.Vec3(x, gy + support + 0.012, z),
      });
      if (shapeOrient) body.addShape(shape, new CANNON.Vec3(0, 0, 0), shapeOrient);
      else body.addShape(shape);
      body.updateMassProperties();
      body.quaternion.setFromEuler(pitchX || 0, yaw || 0, 0);
      body.allowSleep = true;
      if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
      PHYS_WORLD.addBody(body);

      const rec = {
        type: propType,
        body,
        pool,
        slot,
        support,
        explosive: false,
        debris: false,
        spawnT: 0,
        scale: 1,
        mass,
        radius: Math.max(dims[0], dims[2]) * 0.62,
        dead: false,
        _isSouthRiverTk: true,
      };
      body.__prop = rec;
      pool.slots[slot] = rec;
      propBodies.push(rec);
      _srTkProps.push(rec);

      if (typeof onPropCollide === 'function') {
        body.addEventListener('collide', (e) => onPropCollide(rec, e));
      }
      if (typeof writeInstanceMatrix === 'function') writeInstanceMatrix(rec);
      else {
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(body.position.x, body.position.y, body.position.z),
          new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w),
          new THREE.Vector3(1, 1, 1)
        );
        pool.mesh.setMatrixAt(slot, m);
        pool.mesh.instanceMatrix.needsUpdate = true;
      }
      body.sleep();
      return rec;
    }

    // 1. Loose shoreline stones (4 items, 0.85..1.25 kg)
    const stoneSpecs = [
      { x:  6.85, z: 290.5, yaw: 0.42, mass: 0.95, tint: 0x868a86 },
      { x: -6.55, z: 296.8, yaw: 1.85, mass: 1.15, tint: 0x7b7e78 },
      { x: 11.80, z: 279.6, yaw: 2.61, mass: 1.25, tint: 0x727874 },
      { x: -6.30, z: 316.0, yaw: 0.97, mass: 0.85, tint: 0x8f8e86 },
    ];
    const stoneGeo = new THREE.DodecahedronGeometry(0.19, 0);
    stoneGeo.scale(1.12, 0.68, 0.96);
    stoneGeo.computeVertexNormals();
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.93, metalness: 0.03, flatShading: true,
    });
    _srMaterials.push(stoneMat);
    const stonePool = _makeTkPool('SOUTH_RIVER_TK_STONES', stoneGeo, stoneMat, stoneSpecs.length);
    const tmpCol = new THREE.Color();
    for (let i = 0; i < stoneSpecs.length; i++) {
      const sp = stoneSpecs[i];
      const rec = _spawnTkProp(
        stonePool, 'stone', sp.x, sp.z,
        new CANNON.Box(new CANNON.Vec3(0.20, 0.125, 0.175)), null,
        0.125, sp.mass, sp.yaw, 0, [0.40, 0.25, 0.35]
      );
      if (rec) {
        tmpCol.setHex(sp.tint);
        stonePool.mesh.setColorAt(rec.slot, tmpCol);
      }
    }
    if (stonePool.mesh.instanceColor) stonePool.mesh.instanceColor.needsUpdate = true;

    // 2. Weathered driftwood sticks / twigs (2 items, 0.68..0.82 kg, lying flat)
    const stickSpecs = [
      { x: -10.80, z: 278.4, yaw: 0.72, mass: 0.82, tint: 0x7c6854 },
      { x:   6.95, z: 305.5, yaw: 2.18, mass: 0.68, tint: 0x87735d },
    ];
    const stickGeo = new THREE.CylinderGeometry(0.034, 0.052, 1.08, 6);
    stickGeo.computeVertexNormals();
    const stickMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0.02, flatShading: true,
    });
    _srMaterials.push(stickMat);
    const stickPool = _makeTkPool('SOUTH_RIVER_TK_STICKS', stickGeo, stickMat, stickSpecs.length);
    for (let i = 0; i < stickSpecs.length; i++) {
      const sp = stickSpecs[i];
      const rec = _spawnTkProp(
        stickPool, 'branch', sp.x, sp.z,
        new CANNON.Cylinder(0.034, 0.052, 1.08, 6), _zToY,
        0.048, sp.mass, sp.yaw, Math.PI * 0.5, [0.10, 1.08, 0.10]
      );
      if (rec) {
        tmpCol.setHex(sp.tint);
        stickPool.mesh.setColorAt(rec.slot, tmpCol);
      }
    }
    if (stickPool.mesh.instanceColor) stickPool.mesh.instanceColor.needsUpdate = true;

    // 3. Small weathered tin cans near south bridge abutment (2 items, 0.28..0.32 kg)
    //    Registered as non-explosive 'stone' type in propMeshPool so Level 1 TK handles
    //    grab, hold, pin, push, and throw cleanly with zero config changes.
    const canSpecs = [
      { x:  7.15, z: 281.2, yaw: 1.15, pitch: 0.0,            mass: 0.28, tint: 0x8d9598 },
      { x: -6.95, z: 282.6, yaw: 2.40, pitch: Math.PI * 0.5,  mass: 0.32, tint: 0x9b5444 },
    ];
    const canGeo = new THREE.CylinderGeometry(0.072, 0.072, 0.20, 10);
    canGeo.computeVertexNormals();
    const canMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.48, metalness: 0.66,
    });
    _srMaterials.push(canMat);
    const canPool = _makeTkPool('SOUTH_RIVER_TK_CANS', canGeo, canMat, canSpecs.length);
    for (let i = 0; i < canSpecs.length; i++) {
      const sp = canSpecs[i];
      const lying = sp.pitch > 0.5;
      const support = lying ? 0.072 : 0.10;
      const rec = _spawnTkProp(
        canPool, 'stone', sp.x, sp.z,
        new CANNON.Cylinder(0.072, 0.072, 0.20, 8), _zToY,
        support, sp.mass, sp.yaw, sp.pitch, [0.15, 0.20, 0.15]
      );
      if (rec) {
        tmpCol.setHex(sp.tint);
        canPool.mesh.setColorAt(rec.slot, tmpCol);
      }
    }
    if (canPool.mesh.instanceColor) canPool.mesh.instanceColor.needsUpdate = true;
  }

  // =========================================================================
  // PASS 2C: NORTH APPROACH OCCUPATION THRESHOLD (z = 210..226, SIDEWALKS ONLY)
  // First hints of brutalist district occupation framing the city entry while
  // keeping the roadway & x = 0 north sightline completely unobstructed.
  // =========================================================================
  function _buildNorthThresholdOccupation(root, mats) {
    const occGroup = new THREE.Group();
    occGroup.name = 'NORTH_THRESHOLD_OCCUPATION';

    // 1. Three concrete Jersey barrier segments along outer sidewalks
    const jShape = new THREE.Shape();
    jShape.moveTo(-0.31, 0);
    jShape.lineTo( 0.31, 0);
    jShape.lineTo( 0.29, 0.18);
    jShape.lineTo( 0.13, 0.40);
    jShape.lineTo( 0.09, 0.88);
    jShape.lineTo(-0.09, 0.88);
    jShape.lineTo(-0.13, 0.40);
    jShape.lineTo(-0.29, 0.18);
    jShape.closePath();

    const jLen = 2.35;
    const jGeo = new THREE.ExtrudeGeometry(jShape, {
      depth: jLen, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 1,
    });
    // Orient length along X, centered at bottom-center (y = 0)
    jGeo.translate(0, 0, -jLen * 0.5);
    jGeo.rotateY(Math.PI * 0.5);
    jGeo.computeVertexNormals();

    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xc2902e, roughness: 0.78, metalness: 0.06,
    });
    const darkRubberMat = new THREE.MeshStandardMaterial({
      color: 0x26282a, roughness: 0.92, metalness: 0.05,
    });
    const coneOrangeMat = new THREE.MeshStandardMaterial({
      color: 0xc65324, roughness: 0.72, metalness: 0.04,
    });
    const coneBandMat = new THREE.MeshStandardMaterial({
      color: 0xd8dad6, roughness: 0.42, metalness: 0.12,
    });
    const lampLensMat = new THREE.MeshStandardMaterial({
      color: 0xdbeeff, emissive: 0xc8e4ff, emissiveIntensity: 1.75,
      roughness: 0.22, metalness: 0.10,
    });
    _srMaterials.push(stripeMat, darkRubberMat, coneOrangeMat, coneBandMat, lampLensMat);

    const barrierSpecs = [
      { x:  8.55, z: 214.8, ry: -0.14 + Math.PI * 0.5 },
      { x: -8.35, z: 216.6, ry:  0.16 + Math.PI * 0.5 },
      { x: -7.68, z: 221.2, ry:  0.10 + Math.PI * 0.5 },
    ];
    for (const bs of barrierSpecs) {
      const by = _groundY(bs.x, bs.z);
      const grp = new THREE.Group();
      grp.position.set(bs.x, by, bs.z);
      grp.rotation.y = bs.ry;

      const body = new THREE.Mesh(jGeo, mats.concreteMat);
      body.castShadow = true;
      body.receiveShadow = true;
      grp.add(body);

      // Subtle weathered yellow caution top tabs near both ends
      for (const ex of [-0.88, 0.88]) {
        const tab = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.07, 0.20), stripeMat);
        tab.position.set(ex, 0.82, 0);
        grp.add(tab);
      }

      occGroup.add(grp);
      _addYawColliderBox(bs.x, by + 0.44, bs.z, jLen * 0.5, 0.44, 0.30, bs.ry);
    }

    // 2. Four heavy concrete curb bollards (instanced by layer = 3 draw calls total)
    const bollardSpots = [
      { x: -7.42, z: 211.6 },
      { x:  7.42, z: 211.6 },
      { x: -6.38, z: 223.8 },
      { x:  6.38, z: 223.8 },
    ];
    const bolCoreGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.90, 10);
    bolCoreGeo.translate(0, 0.45, 0);
    const bolBandGeo = new THREE.CylinderGeometry(0.146, 0.149, 0.09, 10);
    bolBandGeo.translate(0, 0.72, 0);
    const bolCapGeo = new THREE.CylinderGeometry(0.11, 0.148, 0.07, 10);
    bolCapGeo.translate(0, 0.935, 0);

    const bolCoreIM = new THREE.InstancedMesh(bolCoreGeo, mats.concreteMat, bollardSpots.length);
    const bolBandIM = new THREE.InstancedMesh(bolBandGeo, stripeMat, bollardSpots.length);
    const bolCapIM = new THREE.InstancedMesh(bolCapGeo, mats.steelMat, bollardSpots.length);
    bolCoreIM.name = 'THRESHOLD_BOLLARDS_CORE';
    bolBandIM.name = 'THRESHOLD_BOLLARDS_BAND';
    bolCapIM.name = 'THRESHOLD_BOLLARDS_CAP';
    bolCoreIM.castShadow = bolCoreIM.receiveShadow = true;
    bolCapIM.castShadow = true;
    bolCoreIM.frustumCulled = bolBandIM.frustumCulled = bolCapIM.frustumCulled = false;

    const dm = new THREE.Object3D();
    for (let i = 0; i < bollardSpots.length; i++) {
      const bp = bollardSpots[i];
      const by = _groundY(bp.x, bp.z);
      dm.position.set(bp.x, by, bp.z);
      dm.rotation.set(0, 0, 0);
      dm.scale.set(1, 1, 1);
      dm.updateMatrix();
      bolCoreIM.setMatrixAt(i, dm.matrix);
      bolBandIM.setMatrixAt(i, dm.matrix);
      bolCapIM.setMatrixAt(i, dm.matrix);
      _addColliderBox(bp.x, by + 0.48, bp.z, 0.17, 0.48, 0.17, 0, true);
    }
    bolCoreIM.instanceMatrix.needsUpdate = true;
    bolBandIM.instanceMatrix.needsUpdate = true;
    bolCapIM.instanceMatrix.needsUpdate = true;
    occGroup.add(bolCoreIM, bolBandIM, bolCapIM);

    // 3. Three caution traffic cones flanking the threshold barriers (instanced by layer)
    const coneSpots = [
      { x: -7.52, z: 215.1 },
      { x:  7.68, z: 216.3 },
      { x:  7.05, z: 220.6 },
    ];
    const coneBaseGeo = new THREE.BoxGeometry(0.36, 0.045, 0.36);
    coneBaseGeo.translate(0, 0.0225, 0);
    const coneBodyGeo = new THREE.CylinderGeometry(0.036, 0.135, 0.62, 10);
    coneBodyGeo.translate(0, 0.355, 0);
    const coneCollarGeo = new THREE.CylinderGeometry(0.072, 0.095, 0.13, 10);
    coneCollarGeo.translate(0, 0.44, 0);

    const coneBaseIM = new THREE.InstancedMesh(coneBaseGeo, darkRubberMat, coneSpots.length);
    const coneBodyIM = new THREE.InstancedMesh(coneBodyGeo, coneOrangeMat, coneSpots.length);
    const coneBandIM = new THREE.InstancedMesh(coneCollarGeo, coneBandMat, coneSpots.length);
    coneBaseIM.name = 'THRESHOLD_CONES_BASE';
    coneBodyIM.name = 'THRESHOLD_CONES_BODY';
    coneBandIM.name = 'THRESHOLD_CONES_BAND';
    coneBodyIM.castShadow = coneBodyIM.receiveShadow = true;
    coneBaseIM.frustumCulled = coneBodyIM.frustumCulled = coneBandIM.frustumCulled = false;

    for (let i = 0; i < coneSpots.length; i++) {
      const cp = coneSpots[i];
      const cy = _groundY(cp.x, cp.z);
      dm.position.set(cp.x, cy, cp.z);
      dm.rotation.set(0, i * 0.7, 0);
      dm.scale.set(1, 1, 1);
      dm.updateMatrix();
      coneBaseIM.setMatrixAt(i, dm.matrix);
      coneBodyIM.setMatrixAt(i, dm.matrix);
      coneBandIM.setMatrixAt(i, dm.matrix);
    }
    coneBaseIM.instanceMatrix.needsUpdate = true;
    coneBodyIM.instanceMatrix.needsUpdate = true;
    coneBandIM.instanceMatrix.needsUpdate = true;
    occGroup.add(coneBaseIM, coneBodyIM, coneBandIM);

    // 4. Two harsh utilitarian floodlight poles framing the brutalist city entry
    //    (emissive fixtures only — zero extra real-time shadow lights for high FPS)
    const poleSpecs = [
      { x: -9.35, z: 212.8, inward:  1 },
      { x:  9.35, z: 212.8, inward: -1 },
    ];
    for (const ps of poleSpecs) {
      const py = _groundY(ps.x, ps.z);
      const pole = new THREE.Group();
      pole.name = 'THRESHOLD_FLOODLIGHT_POLE';
      pole.position.set(ps.x, py, ps.z);

      // Stepped brutalist concrete plinth
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.56, 0.64), mats.concreteMat);
      plinth.position.y = 0.28;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      pole.add(plinth);

      // Tapered dark-steel mast (6.6m tall)
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.115, 6.2, 8), mats.steelMat);
      mast.position.y = 0.56 + 3.1;
      mast.castShadow = true;
      pole.add(mast);

      // Angled dual-floodlight bracket arm projecting slightly over the sidewalk
      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.11, 0.11), mats.steelMat);
      arm.position.set(ps.inward * 0.52, 6.62, 0);
      arm.rotation.z = ps.inward * 0.14;
      arm.castShadow = true;
      pole.add(arm);

      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.10, 0.96), mats.steelMat);
      crossbar.position.set(ps.inward * 1.05, 6.72, 0);
      pole.add(crossbar);

      for (const lz of [-0.30, 0.30]) {
        const head = new THREE.Group();
        head.position.set(ps.inward * 1.08, 6.62, lz);
        head.rotation.z = ps.inward * 0.62; // tilted sharply down toward threshold

        const housing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.28), mats.steelMat);
        housing.castShadow = true;
        head.add(housing);

        const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.22), lampLensMat);
        lens.rotation.x = Math.PI * 0.5;
        lens.position.y = -0.074;
        head.add(lens);

        pole.add(head);
      }

      occGroup.add(pole);
      _addColliderBox(ps.x, py + 2.2, ps.z, 0.32, 2.2, 0.32, 0, true);
    }

    root.add(occGroup);
  }

  function disposeSouthRiver() {
    // Clean up our 8 Level 1 TK props from global propBodies / propMeshPool / PHYS_WORLD
    if (_srTkProps.length) {
      for (const rec of _srTkProps) {
        if (rec.dead) continue;
        rec.dead = true;
        if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && rec.body) {
          try { PHYS_WORLD.removeBody(rec.body); } catch (_) {}
        }
        if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
          const i = propBodies.indexOf(rec);
          if (i >= 0) propBodies.splice(i, 1);
        }
      }
      _srTkProps.length = 0;
    }
    if (_srTkPools.length) {
      for (const pool of _srTkPools) {
        if (typeof propMeshPool !== 'undefined' && pool.mesh) {
          try { propMeshPool.delete(pool.mesh); } catch (_) {}
        }
      }
      _srTkPools.length = 0;
    }

    if (_srRoot && typeof scene !== 'undefined' && scene) {
      scene.remove(_srRoot);
      _srRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
    }
    _srRoot = null;
    _srWaterMesh = null;
    _srWaterMat = null;
    _srWaterNormalTex = null;
    _srWaterRoughTex = null;

    for (const t of _srTextures) { try { t.dispose(); } catch (_) {} }
    _srTextures.length = 0;
    for (const m of _srMaterials) { try { m.dispose(); } catch (_) {} }
    _srMaterials.length = 0;

    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && _srBodies.length) {
      for (const b of _srBodies) { try { PHYS_WORLD.removeBody(b); } catch (_) {} }
    }
    _srBodies.length = 0;

    if (typeof STATIC_AABBS !== 'undefined' && _srAabbs.length) {
      for (const a of _srAabbs) {
        const idx = STATIC_AABBS.indexOf(a);
        if (idx >= 0) STATIC_AABBS.splice(idx, 1);
      }
    }
    _srAabbs.length = 0;
  }

  function initSouthRiver() {
    if (typeof scene === 'undefined' || !scene || typeof THREE === 'undefined') return null;
    disposeSouthRiver();

    const root = new THREE.Group();
    root.name = 'SOUTH_RIVER_OUTSKIRTS_ROOT';
    root.userData.isBaseSurface = true;

    const mats = _buildBridgeMaterials();
    _buildWaterMesh(root);
    _buildBridgeAndRoads(root, mats);
    _buildShorelineNature(root);
    _buildBridgeStorytelling(root, mats);
    _buildRiverTkProps(root, mats);
    _buildNorthThresholdOccupation(root, mats);

    scene.add(root);
    _srRoot = root;
    return root;
  }

  // Lightweight single-pass water animation (UV drift + subtle normal scale breathing)
  function updateSouthRiver(dt, time) {
    if (!_srWaterNormalTex || !_srWaterMat) return;
    const h = Math.min(0.05, Math.max(0, dt || 0));
    // Gentle west -> east current feeding into the lake
    _srWaterNormalTex.offset.x = (_srWaterNormalTex.offset.x - h * 0.042) % 1;
    _srWaterNormalTex.offset.y = (_srWaterNormalTex.offset.y + h * 0.014) % 1;
    if (_srWaterRoughTex) {
      _srWaterRoughTex.offset.x = (_srWaterRoughTex.offset.x - h * 0.026) % 1;
      _srWaterRoughTex.offset.y = (_srWaterRoughTex.offset.y - h * 0.011) % 1;
    }
    const t = time || 0;
    const ns = 0.52 + Math.sin(t * 0.85) * 0.08;
    _srWaterMat.normalScale.set(ns, ns * 0.92);
  }

  global.initSouthRiver = initSouthRiver;
  global.disposeSouthRiver = disposeSouthRiver;
  global.updateSouthRiver = updateSouthRiver;
  if (typeof globalThis !== 'undefined') {
    globalThis.SOUTH_RIVER_CFG = SOUTH_RIVER_CFG;
    globalThis.southRiverCenterZ = southRiverCenterZ;
    globalThis.southRiverCarve = southRiverCarve;
    globalThis.southRiverBridgeRoadY = southRiverBridgeRoadY;
    globalThis.southRiverSurfaceY = southRiverSurfaceY;
    globalThis.initSouthRiver = initSouthRiver;
    globalThis.disposeSouthRiver = disposeSouthRiver;
    globalThis.updateSouthRiver = updateSouthRiver;
  }
})(typeof window !== 'undefined' ? window : globalThis);

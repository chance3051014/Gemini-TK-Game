// ============================================================
// voronoi_fracture.js — Multi-Layered Destructible Voronoi Fracture System
// ============================================================
// Multi-layered structural destruction embedded directly into Master Planner's
// continuous urban architecture:
//   - Layer 1 (Exterior Architectural Shell): Carves a real polygonal Voronoi
//     breach directly through the struck building's batched facade triangles
//     (`b._triSlices`), opening a genuine see-through 3D void into the building
//   - Layer 2 (Deep Recessed 3D Structural Void + Exposed Steel Framing & Rebar):
//     Constructs a deep 3D architectural cavity (2.0–3.4m deep, strict FrontSide
//     inward-wound concrete bay so zero skybox emptiness ever appears) revealing:
//       * Multi-layer jagged exterior lip & 0.44m crushed concrete shear-wall rim
//       * Exposed wide-flange vertical structural steel I-beam columns (web + flanges)
//       * Exposed horizontal steel floor girders & shattered concrete floor slabs
//         aligned to the building's true story elevations
//       * Diagonal structural steel K-bracing & overhead interior utility conduit
//       * Dense criss-crossing bent deformed steel rebar lattice protruding from
//         fractured wall rims and shattered slab edges
//   - Layer 3 (Multi-Layer Extruded Voronoi Shards):
//     Sutherland-Hodgman 2D Voronoi cells extruded into jagged 3D masonry chunks
//     with 3 PBR material groups (weathered exterior cladding, crushed concrete
//     core/bevels, and embedded bent steel rebar stubs on structural chunks)
//   - Layer 4 (Physics Propagation Override & Logical Gravity Settling):
//     Fragments strictly bleed momentum via inelastic impact dissipation & drag
//     (PROPAGATE_SECONDARY_FRACTURE = false — zero secondary collapse cascades),
//     while the remaining upper structure settles and leans logically under
//     gravity (9.82 m/s^2) until reaching stable equilibrium.

(function initVoronoiFracture(global) {
  'use strict';

  const MAX_ACTIVE_SHARDS = 88;
  const MAX_ACTIVE_CRATERS = 64;
  const BUILDING_HIT_COOLDOWN = 0.22;
  const GRAVITY_ACCEL = 9.82;
  const PROPAGATE_SECONDARY_FRACTURE = false; // fragments bleed momentum; never cascade secondary failure

  const _shards = [];
  const _craters = []; // deep structural void chambers (kept alias `getCraters` for API compat)
  const _buildingDamage = new Map();
  let _shardSeq = 1;
  let _fxGroup = null;

  let _fracTex = null;
  let _fracMat = null;
  let _voidWallMat = null;
  let _voidBackMat = null;
  let _steelFrameMat = null;
  let _rebarMat = null;
  let _crackLineMat = null;
  const _exteriorMatCache = {};

  function _now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
  }

  function _seedRand(seed) {
    let s = (seed >>> 0) || 1;
    return function next() {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function _hashId(id) {
    const str = String(id || '0');
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function _ensureGroup() {
    if (_fxGroup && _fxGroup.parent) return _fxGroup;
    if (typeof scene === 'undefined' || !scene || typeof THREE === 'undefined') return null;
    _fxGroup = new THREE.Group();
    _fxGroup.name = 'VORONOI_FRACTURE_ROOT';
    _fxGroup.userData.isVoronoiSystem = true;
    scene.add(_fxGroup);
    return _fxGroup;
  }

  function _getMPBuilderRoughMap(key) {
    if (typeof MASTER_PLANNER_BUILDER !== 'undefined' && MASTER_PLANNER_BUILDER && MASTER_PLANNER_BUILDER.getRoughnessMap) {
      return MASTER_PLANNER_BUILDER.getRoughnessMap(key);
    }
    return null;
  }

  // ---------- Non-Plastic Matte Concrete, Interior Void & Structural Steel PBR Materials ----------
  function _getFractureCoreMaterial() {
    if (_fracMat) return _fracMat;
    if (typeof document !== 'undefined' && document.createElement) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#504d49';
      ctx.fillRect(0, 0, 256, 256);

      for (let i = 0; i < 4800; i++) {
        const x = (i * 73) % 256;
        const y = ((i * 151) + Math.floor(i / 256) * 41) % 256;
        const v = 52 + ((i * 37) % 56);
        const w = 1 + (i % 3);
        ctx.fillStyle = `rgb(${v + 4},${v + 1},${v - 2})`;
        ctx.fillRect(x, y, w, w);
      }
      ctx.strokeStyle = 'rgba(20,18,16,0.58)';
      ctx.lineWidth = 1.4;
      for (let k = 0; k < 24; k++) {
        let px = (k * 53) % 256;
        let py = (k * 97) % 256;
        ctx.beginPath();
        ctx.moveTo(px, py);
        for (let s = 0; s < 5; s++) {
          px += ((k * 17 + s * 31) % 40) - 20;
          py += ((k * 23 + s * 19) % 36) - 14;
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(146,142,134,0.34)';
      for (let k = 0; k < 150; k++) {
        ctx.fillRect((k * 89) % 256, (k * 131) % 256, 3, 2);
      }

      _fracTex = new THREE.CanvasTexture(c);
      _fracTex.wrapS = THREE.RepeatWrapping;
      _fracTex.wrapT = THREE.RepeatWrapping;
      if (THREE.SRGBColorSpace !== undefined) _fracTex.colorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding !== undefined) _fracTex.encoding = THREE.sRGBEncoding;
      _fracTex.needsUpdate = true;
    }

    _fracMat = new THREE.MeshStandardMaterial({
      map: _fracTex || null,
      roughnessMap: _getMPBuilderRoughMap('concreteRough'),
      color: 0x6f6a64,
      roughness: 0.97,
      metalness: 0.0,
      envMapIntensity: 0.20,
      flatShading: true,
      side: THREE.FrontSide,
    });
    return _fracMat;
  }

  function _getVoidWallMaterial() {
    if (_voidWallMat) return _voidWallMat;
    _voidWallMat = new THREE.MeshStandardMaterial({
      map: _getFractureCoreMaterial().map || null,
      roughnessMap: _getMPBuilderRoughMap('concreteRough'),
      color: 0x353330,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.14,
      flatShading: true,
      side: THREE.FrontSide,
    });
    return _voidWallMat;
  }

  function _getVoidBackMaterial() {
    if (_voidBackMat) return _voidBackMat;
    _voidBackMat = new THREE.MeshStandardMaterial({
      map: _getFractureCoreMaterial().map || null,
      roughnessMap: _getMPBuilderRoughMap('concreteRough'),
      color: 0x201f1d,
      roughness: 0.99,
      metalness: 0.0,
      envMapIntensity: 0.10,
      flatShading: true,
      side: THREE.FrontSide,
    });
    return _voidBackMat;
  }

  // Oxidized structural wide-flange I-beam steel (dark primed mill-scale + red-oxide rust tint)
  function _getSteelFrameMaterial() {
    if (_steelFrameMat) return _steelFrameMat;
    _steelFrameMat = new THREE.MeshStandardMaterial({
      roughnessMap: _getMPBuilderRoughMap('steelRough'),
      color: 0x4b3d38,
      roughness: 0.66,
      metalness: 0.64,
      envMapIntensity: 0.46,
      side: THREE.FrontSide,
    });
    return _steelFrameMat;
  }

  // Corroded deformed reinforcing steel rebar
  function _getRebarMaterial() {
    if (_rebarMat) return _rebarMat;
    _rebarMat = new THREE.MeshStandardMaterial({
      roughnessMap: _getMPBuilderRoughMap('steelRough'),
      color: 0x56392a,
      roughness: 0.70,
      metalness: 0.56,
      envMapIntensity: 0.42,
      side: THREE.FrontSide,
    });
    return _rebarMat;
  }

  function _getCrackLineMaterial() {
    if (_crackLineMat) return _crackLineMat;
    _crackLineMat = new THREE.LineBasicMaterial({
      color: 0x151311,
      transparent: true,
      opacity: 0.88,
    });
    return _crackLineMat;
  }

  function _getExteriorShardMaterial(building) {
    const style = (building && building.archStyle) || 'prewar_limestone';
    const tint = (building && building.baseColor) || 0x7c7a74;
    const key = style + '_' + (tint & 0xffffff);
    if (_exteriorMatCache[key]) return _exteriorMatCache[key];

    let map = null;
    if (typeof MASTER_PLANNER_BUILDER !== 'undefined' && MASTER_PLANNER_BUILDER && MASTER_PLANNER_BUILDER.getFacadeTexture) {
      map = MASTER_PLANNER_BUILDER.getFacadeTexture(style);
    }
    const roughMap = _getMPBuilderRoughMap(style === 'brutalist_tower' ? 'concreteRough' : 'masonryRough');
    const mat = new THREE.MeshStandardMaterial({
      map: map || _getFractureCoreMaterial().map || null,
      roughnessMap: roughMap,
      color: tint,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.23,
      flatShading: false,
      side: THREE.FrontSide,
    });
    _exteriorMatCache[key] = mat;
    return mat;
  }

  // =========================================================================
  // 1. PURE 2D BOUNDED VORONOI TESSELLATION (SUTHERLAND-HODGMAN HALF-PLANES)
  // =========================================================================
  function clipPolyHalfPlane(poly, mx, my, nx, ny) {
    if (!poly || poly.length < 3) return [];
    const out = [];
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const da = (a[0] - mx) * nx + (a[1] - my) * ny;
      const db = (b[0] - mx) * nx + (b[1] - my) * ny;
      const aIn = da >= -1e-6;
      const bIn = db >= -1e-6;

      if (aIn && bIn) {
        out.push(b);
      } else if (aIn && !bIn) {
        const denom = da - db;
        const t = Math.abs(denom) > 1e-8 ? da / denom : 0.5;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      } else if (!aIn && bIn) {
        const denom = da - db;
        const t = Math.abs(denom) > 1e-8 ? da / denom : 0.5;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        out.push(b);
      }
    }
    const clean = [];
    for (let i = 0; i < out.length; i++) {
      const p = out[i];
      const prev = clean.length ? clean[clean.length - 1] : out[out.length - 1];
      const dx = p[0] - prev[0], dy = p[1] - prev[1];
      if (dx * dx + dy * dy > 1e-5) clean.push(p);
    }
    return clean.length >= 3 ? clean : [];
  }

  function _ensureCCW(poly) {
    if (!poly || poly.length < 3) return poly || [];
    let area2 = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    return area2 < 0 ? poly.slice().reverse() : poly;
  }

  function _pointInConvexCCW(px, py, poly, scale) {
    const sc = scale || 1.0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const ax = a[0] * sc, ay = a[1] * sc;
      const bx = b[0] * sc, by = b[1] * sc;
      if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) < -1e-4) return false;
    }
    return true;
  }

  function polygonAreaAndCentroid(poly) {
    let area2 = 0;
    let cx = 0, cy = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % n];
      const cross = p0[0] * p1[1] - p1[0] * p0[1];
      area2 += cross;
      cx += (p0[0] + p1[0]) * cross;
      cy += (p0[1] + p1[1]) * cross;
    }
    const area = area2 * 0.5;
    if (Math.abs(area) < 1e-6) return { area: 0, cx: 0, cy: 0 };
    return { area: Math.abs(area), cx: cx / (3 * area2), cy: cy / (3 * area2) };
  }

  function computeVoronoiFractureCells(radius, cellCount, seed, uMin, uMax, vMin, vMax) {
    const rand = _seedRand(seed);
    const R = Math.max(0.85, radius || 2.4);

    const nOuter = 11;
    let boundary = [];
    for (let i = 0; i < nOuter; i++) {
      const ang = (i / nOuter) * Math.PI * 2 + (rand() - 0.5) * 0.20;
      const rad = R * (0.84 + rand() * 0.24);
      boundary.push([Math.cos(ang) * rad, Math.sin(ang) * rad]);
    }
    boundary = clipPolyHalfPlane(boundary, uMin, 0,  1,  0);
    boundary = clipPolyHalfPlane(boundary, uMax, 0, -1,  0);
    boundary = clipPolyHalfPlane(boundary, 0, vMin,  0,  1);
    boundary = clipPolyHalfPlane(boundary, 0, vMax,  0, -1);
    if (boundary.length < 3) return { boundary: [], cells: [], seeds: [] };
    boundary = _ensureCCW(boundary);

    const count = Math.max(5, Math.min(20, cellCount || 12));
    const seeds = [];
    seeds.push([(rand() - 0.5) * R * 0.16, (rand() - 0.5) * R * 0.16]);

    const innerCount = Math.min(5, Math.max(3, Math.floor(count * 0.4)));
    const innerPhase = rand() * Math.PI * 2;
    for (let i = 0; i < innerCount; i++) {
      const a = innerPhase + (i / innerCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
      const r = R * (0.28 + rand() * 0.24);
      seeds.push([
        Math.max(uMin + 0.08, Math.min(uMax - 0.08, Math.cos(a) * r)),
        Math.max(vMin + 0.08, Math.min(vMax - 0.08, Math.sin(a) * r)),
      ]);
    }

    const outerCount = Math.max(1, count - 1 - innerCount);
    const outerPhase = innerPhase + Math.PI / Math.max(3, outerCount);
    for (let i = 0; i < outerCount; i++) {
      const a = outerPhase + (i / outerCount) * Math.PI * 2 + (rand() - 0.5) * 0.5;
      const r = R * (0.58 + rand() * 0.34);
      seeds.push([
        Math.max(uMin + 0.08, Math.min(uMax - 0.08, Math.cos(a) * r)),
        Math.max(vMin + 0.08, Math.min(vMax - 0.08, Math.sin(a) * r)),
      ]);
    }

    const cells = [];
    for (let i = 0; i < seeds.length; i++) {
      let poly = boundary;
      const si = seeds[i];
      for (let j = 0; j < seeds.length; j++) {
        if (i === j) continue;
        const sj = seeds[j];
        const nx = si[0] - sj[0];
        const ny = si[1] - sj[1];
        if (nx * nx + ny * ny < 1e-6) continue;
        const mx = (si[0] + sj[0]) * 0.5;
        const my = (si[1] + sj[1]) * 0.5;
        poly = clipPolyHalfPlane(poly, mx, my, nx, ny);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;
      poly = _ensureCCW(poly);
      const info = polygonAreaAndCentroid(poly);
      if (info.area < 0.045) continue;
      cells.push({
        index: i,
        seed: si,
        poly,
        area: info.area,
        cx: info.cx,
        cy: info.cy,
        distFromCenter: Math.hypot(info.cx, info.cy),
      });
    }

    return { boundary, cells, seeds };
  }

  // =========================================================================
  // 2. LAYER 1 — CARVE TRUE VORONOI BREACH THROUGH EXTERIOR ARCHITECTURAL SHELL
  // =========================================================================
  function _snapshotBuildingIndices(dmg) {
    if (dmg.origIdxSlices) return;
    const b = dmg.building;
    if (!b || !b._triSlices || !b._triSlices.length) return;
    const snaps = [];
    for (let i = 0; i < b._triSlices.length; i++) {
      const sl = b._triSlices[i];
      const idxAttr = sl.mesh && sl.mesh.geometry && sl.mesh.geometry.index;
      if (!idxAttr) continue;
      const count = sl.endIdx - sl.startIdx;
      const arr = idxAttr.array;
      const Ctor = arr.constructor || Uint32Array;
      const copy = new Ctor(count);
      for (let k = 0; k < count; k++) copy[k] = arr[sl.startIdx + k];
      snaps.push({ mesh: sl.mesh, startIdx: sl.startIdx, endIdx: sl.endIdx, orig: copy });
    }
    dmg.origIdxSlices = snaps;
  }

  // Collapses exterior facade triangles falling inside the Voronoi breach contour
  // so the struck building's outer cladding, recessed windows, sills, lintels &
  // mullions literally open into the deep recessed 3D structural void behind them.
  function _carveExteriorFacadeVoid(dmg, basis, voronoi, radius) {
    _snapshotBuildingIndices(dmg);
    if (!dmg.origIdxSlices || !voronoi.boundary || voronoi.boundary.length < 3) return 0;

    const poly = _ensureCCW(voronoi.boundary);
    const ox = basis.origin.x, oy = basis.origin.y, oz = basis.origin.z;
    const Ux = basis.U.x, Uy = basis.U.y, Uz = basis.U.z;
    const Vx = basis.V.x, Vy = basis.V.y, Vz = basis.V.z;
    const Nx = basis.N.x, Ny = basis.N.y, Nz = basis.N.z;

    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      if (poly[i][0] < minU) minU = poly[i][0];
      if (poly[i][0] > maxU) maxU = poly[i][0];
      if (poly[i][1] < minV) minV = poly[i][1];
      if (poly[i][1] > maxV) maxV = poly[i][1];
    }
    const coreRad2 = (radius * 0.68) * (radius * 0.68);
    let carved = 0;

    for (let s = 0; s < dmg.origIdxSlices.length; s++) {
      const sl = dmg.origIdxSlices[s];
      const geo = sl.mesh.geometry;
      const pos = geo.attributes.position.array;
      const idxAttr = geo.index;
      const idx = idxAttr.array;
      let dirty = false;

      for (let t = sl.startIdx; t < sl.endIdx; t += 3) {
        const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
        if (i0 === i1 && i1 === i2) continue; // already carved

        const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
        const d0x = pos[p0] - ox, d0y = pos[p0 + 1] - oy, d0z = pos[p0 + 2] - oz;
        const d1x = pos[p1] - ox, d1y = pos[p1 + 1] - oy, d1z = pos[p1 + 2] - oz;
        const d2x = pos[p2] - ox, d2y = pos[p2 + 1] - oy, d2z = pos[p2 + 2] - oz;

        // Signed distance along outward facade normal N
        const z0 = d0x * Nx + d0y * Ny + d0z * Nz;
        const z1 = d1x * Nx + d1y * Ny + d1z * Nz;
        const z2 = d2x * Nx + d2y * Ny + d2z * Nz;

        // Only carve triangles belonging to this struck exterior shell (including
        // projecting cornices/sills up to +0.50m and recessed window embrasures down to -0.95m)
        const zMax = Math.max(z0, z1, z2);
        const zMin = Math.min(z0, z1, z2);
        if (zMax < -0.95 || zMin > 0.50) continue;

        // Project triangle vertices into 2D facade (u, v) coordinates
        const u0 = d0x * Ux + d0y * Uy + d0z * Uz;
        const v0 = d0x * Vx + d0y * Vy + d0z * Vz;
        const u1 = d1x * Ux + d1y * Uy + d1z * Uz;
        const v1 = d1x * Vx + d1y * Vy + d1z * Vz;
        const u2 = d2x * Ux + d2y * Uy + d2z * Uz;
        const v2 = d2x * Vx + d2y * Vy + d2z * Vz;

        const tMinU = Math.min(u0, u1, u2), tMaxU = Math.max(u0, u1, u2);
        const tMinV = Math.min(v0, v1, v2), tMaxV = Math.max(v0, v1, v2);
        if (tMaxU < minU || tMinU > maxU || tMaxV < minV || tMinV > maxV) continue;

        const cu = (u0 + u1 + u2) / 3;
        const cv = (v0 + v1 + v2) / 3;

        let hit = _pointInConvexCCW(cu, cv, poly, 0.98);
        if (!hit) {
          // Also catch elongated bay strips or sills spanning directly across the breach core
          const nearU = Math.max(tMinU, Math.min(0, tMaxU));
          const nearV = Math.max(tMinV, Math.min(0, tMaxV));
          if (nearU * nearU + nearV * nearV <= coreRad2 &&
              (tMaxU - tMinU) <= radius * 3.8 &&
              (tMaxV - tMinV) <= radius * 3.8) {
            hit = true;
          }
        }

        if (hit) {
          idx[t] = i0;
          idx[t + 1] = i0;
          idx[t + 2] = i0;
          carved++;
          dirty = true;
        }
      }

      if (dirty) idxAttr.needsUpdate = true;
    }

    dmg.carvedTriCount = (dmg.carvedTriCount || 0) + carved;
    return carved;
  }

  // =========================================================================
  // 3. LAYER 3 — EXTRUDED 3D MULTI-LAYER VORONOI SHARDS (CLADDING + CORE + REBAR)
  // =========================================================================
  function _pushHexRod(pos, nrm, uv, pA, pB, rad) {
    const dx = pB[0] - pA[0], dy = pB[1] - pA[1], dz = pB[2] - pA[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    const ax = dx / len, ay = dy / len, az = dz / len;
    // Build orthonormal basis (t1, t2) perpendicular to rod axis
    let refX = 0, refY = 1, refZ = 0;
    if (Math.abs(ay) > 0.85) { refX = 1; refY = 0; refZ = 0; }
    let t1x = ay * refZ - az * refY;
    let t1y = az * refX - ax * refZ;
    let t1z = ax * refY - ay * refX;
    const t1L = Math.hypot(t1x, t1y, t1z) || 1;
    t1x /= t1L; t1y /= t1L; t1z /= t1L;
    const t2x = ay * t1z - az * t1y;
    const t2y = az * t1x - ax * t1z;
    const t2z = ax * t1y - ay * t1x;

    const pushOutTri = (a, b, c) => {
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      uv.push(0, 0, 1, 0, 1, 1);
    };

    const segs = 6;
    const ringA = [];
    const ringB = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const ca = Math.cos(ang) * rad, sa = Math.sin(ang) * rad;
      const ox = t1x * ca + t2x * sa;
      const oy = t1y * ca + t2y * sa;
      const oz = t1z * ca + t2z * sa;
      ringA.push([pA[0] + ox, pA[1] + oy, pA[2] + oz]);
      ringB.push([pB[0] + ox, pB[1] + oy, pB[2] + oz]);
    }
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      // Strict outward CCW winding (check: axis = t1 x t2, ring moves t1 -> t2, edgeA->B = +axis)
      pushOutTri(ringA[i], ringA[ni], ringB[ni]);
      pushOutTri(ringA[i], ringB[ni], ringB[i]);
      pushOutTri(pB, ringB[i], ringB[ni]); // end cap facing +axis
    }
  }

  function buildVoronoiShardGeometry(cell, depth, rand, uvScale) {
    const poly = _ensureCCW(cell.poly);
    const n = poly.length;
    const sc = uvScale || 0.22;
    const halfD = depth * 0.5;

    const front = [];
    const back = [];
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;

    for (let i = 0; i < n; i++) {
      const ux = poly[i][0] - cell.cx;
      const vy = poly[i][1] - cell.cy;
      const fz = halfD + (rand() - 0.5) * 0.025;
      const taper = 0.78 + rand() * 0.20;
      const bz = -halfD - (rand() * 0.14 * depth) + (rand() - 0.5) * 0.06;
      const bx = ux * taper + (rand() - 0.5) * 0.04;
      const by = vy * taper + (rand() - 0.5) * 0.04;

      front.push([ux, vy, fz, poly[i][0] * sc, poly[i][1] * sc]);
      back.push([bx, by, bz]);

      if (ux < minX) minX = ux; if (ux > maxX) maxX = ux;
      if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
      if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
      if (by < minY) minY = by; if (by > maxY) maxY = by;
      if (bz < minZ) minZ = bz; if (fz > maxZ) maxZ = fz;
    }

    const backCenterZ = -halfD * (1.06 + rand() * 0.28);
    if (backCenterZ < minZ) minZ = backCenterZ;

    const pos = [];
    const nrm = [];
    const uv = [];

    function pushTri(a, b, c, uva, uvb, uvc) {
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;

      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      uv.push(uva[0], uva[1], uvb[0], uvb[1], uvc[0], uvc[1]);
    }

    // Group 0: Weathered exterior facade cladding
    const frontCenter = [0, 0, halfD, cell.cx * sc, cell.cy * sc];
    const g0Start = 0;
    for (let i = 0; i < n; i++) {
      const f0 = front[i];
      const f1 = front[(i + 1) % n];
      pushTri(
        frontCenter, f0, f1,
        [frontCenter[3], frontCenter[4]],
        [f0[3], f0[4]],
        [f1[3], f1[4]]
      );
    }
    const g0Count = (pos.length / 3) - g0Start;

    // Group 1: Crushed concrete structural cleavage faces & beveled fracture sides
    const g1Start = pos.length / 3;
    const backCenter = [0, 0, backCenterZ];
    for (let i = 0; i < n; i++) {
      const f0 = front[i];
      const f1 = front[(i + 1) % n];
      const b0 = back[i];
      const b1 = back[(i + 1) % n];
      const edgeLen = Math.hypot(f1[0] - f0[0], f1[1] - f0[1]);

      pushTri(f0, b0, b1, [0, 0], [0, depth * 0.7], [edgeLen * 0.7, depth * 0.7]);
      pushTri(f0, b1, f1, [0, 0], [edgeLen * 0.7, depth * 0.7], [edgeLen * 0.7, 0]);
      pushTri(
        backCenter, b1, b0,
        [0.5, 0.5],
        [0.5 + b1[0] * 0.4, 0.5 + b1[1] * 0.4],
        [0.5 + b0[0] * 0.4, 0.5 + b0[1] * 0.4]
      );
    }
    const g1Count = (pos.length / 3) - g1Start;

    // Group 2: Torn bent steel rebar stubs embedded in structural masonry chunks
    const g2Start = pos.length / 3;
    let rebarStubCount = 0;
    if (cell.area >= 0.30 && n >= 3) {
      const stubCount = Math.min(3, 1 + Math.floor(cell.area * 1.4));
      for (let r = 0; r < stubCount; r++) {
        const ei = Math.floor(rand() * n);
        const f0 = front[ei], f1 = front[(ei + 1) % n];
        const b0 = back[ei], b1 = back[(ei + 1) % n];
        const mx = (f0[0] + f1[0] + b0[0] + b1[0]) * 0.25;
        const my = (f0[1] + f1[1] + b0[1] + b1[1]) * 0.25;
        const mz = (f0[2] + f1[2] + b0[2] + b1[2]) * 0.25;
        const outL = Math.hypot(mx, my) || 1;
        const rodLen = 0.20 + rand() * 0.22;
        const bendZ = -0.06 + (rand() - 0.5) * 0.14;
        const bendY = (rand() - 0.5) * 0.12;
        const pA = [mx * 0.72, my * 0.72, mz];
        const pB = [mx + (mx / outL) * rodLen, my + (my / outL) * rodLen + bendY, mz + bendZ];
        _pushHexRod(pos, nrm, uv, pA, pB, 0.016);
        rebarStubCount++;
      }
    }
    const g2Count = (pos.length / 3) - g2Start;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.addGroup(g0Start, g0Count, 0);
    geo.addGroup(g1Start, g1Count, 1);
    if (g2Count > 0) geo.addGroup(g2Start, g2Count, 2);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    return {
      geo,
      hasRebarStubs: rebarStubCount > 0,
      rebarStubCount,
      halfExtents: {
        x: Math.max(0.14, (maxX - minX) * 0.48),
        y: Math.max(0.14, (maxY - minY) * 0.48),
        z: Math.max(0.11, (maxZ - minZ) * 0.48),
      },
      vertexCount: n,
      triangleCount: pos.length / 9,
    };
  }

  // =========================================================================
  // 4. LAYER 2 — DEEP 3D STRUCTURAL VOID + INTERNAL STEEL FRAMING & REBAR LATTICE
  // =========================================================================
  function _addOrientedBoxMesh(parent, cx, cy, cz, w, h, d, mat, name) {
    if (w < 0.02 || h < 0.02 || d < 0.02) return null;
    const geo = new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    if (name) mesh.name = name;
    parent.add(mesh);
    return mesh;
  }

  function _addWideFlangeColumn(parent, cx, cy, cz, height, flangeW, depthD, mat) {
    // True 3-part structural steel H/I-beam (front flange + rear flange + center web)
    const t = 0.042;
    const webD = Math.max(0.08, depthD - t * 2);
    _addOrientedBoxMesh(parent, cx, cy, cz + depthD * 0.5 - t * 0.5, flangeW, height, t, mat, 'VOID_IBEAM_FLANGE_F');
    _addOrientedBoxMesh(parent, cx, cy, cz - depthD * 0.5 + t * 0.5, flangeW, height, t, mat, 'VOID_IBEAM_FLANGE_B');
    _addOrientedBoxMesh(parent, cx, cy, cz, t, height, webD, mat, 'VOID_IBEAM_WEB');
  }

  function _addWideFlangeGirder(parent, cx, cy, cz, spanW, beamH, flangeD, mat) {
    // True 3-part horizontal wide-flange steel floor girder (top flange + bottom flange + web)
    const t = 0.038;
    const webH = Math.max(0.08, beamH - t * 2);
    _addOrientedBoxMesh(parent, cx, cy + beamH * 0.5 - t * 0.5, cz, spanW, t, flangeD, mat, 'VOID_GIRDER_TOP');
    _addOrientedBoxMesh(parent, cx, cy - beamH * 0.5 + t * 0.5, cz, spanW, t, flangeD, mat, 'VOID_GIRDER_BOT');
    _addOrientedBoxMesh(parent, cx, cy, cz, spanW, webH, t, mat, 'VOID_GIRDER_WEB');
  }

  function _addStrutBetween(parent, pA, pB, thickness, mat, name) {
    const vA = new THREE.Vector3(pA[0], pA[1], pA[2]);
    const vB = new THREE.Vector3(pB[0], pB[1], pB[2]);
    const dir = new THREE.Vector3().subVectors(vB, vA);
    const len = dir.length();
    if (len < 0.12) return null;
    const geo = new THREE.BoxGeometry(thickness, len, thickness);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(vA).addScaledVector(dir, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.receiveShadow = true;
    if (name) mesh.name = name;
    parent.add(mesh);
    return mesh;
  }

  function _addRebarCylinderBetween(parent, pA, pB, rad, mat) {
    const vA = new THREE.Vector3(pA[0], pA[1], pA[2]);
    const vB = new THREE.Vector3(pB[0], pB[1], pB[2]);
    const dir = new THREE.Vector3().subVectors(vB, vA);
    const len = dir.length();
    if (len < 0.06) return null;
    const geo = new THREE.CylinderGeometry(rad * 0.9, rad, len, 6);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(vA).addScaledVector(dir, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.name = 'VOID_REBAR_BAR';
    parent.add(mesh);
    return mesh;
  }

  // Finds horizontal span [uLeft, uRight] inside CCW polygon at height v
  function _polyHorizontalSpanAtV(poly, v) {
    const xs = [];
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if ((a[1] <= v && b[1] > v) || (b[1] <= v && a[1] > v)) {
        const t = (v - a[1]) / (b[1] - a[1]);
        xs.push(a[0] + (b[0] - a[0]) * t);
      }
    }
    if (xs.length < 2) return null;
    xs.sort((a, b) => a - b);
    return [xs[0], xs[xs.length - 1]];
  }

  // Finds vertical span [vBot, vTop] inside CCW polygon at horizontal coord u
  function _polyVerticalSpanAtU(poly, u) {
    const ys = [];
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if ((a[0] <= u && b[0] > u) || (b[0] <= u && a[0] > u)) {
        const t = (u - a[0]) / (b[0] - a[0]);
        ys.push(a[1] + (b[1] - a[1]) * t);
      }
    }
    if (ys.length < 2) return null;
    ys.sort((a, b) => a - b);
    return [ys[0], ys[ys.length - 1]];
  }

  function spawnDeepStructuralVoid(building, basis, voronoi, radius, rand) {
    const root = _ensureGroup();
    if (!root || !voronoi.boundary || voronoi.boundary.length < 3) return null;

    const bPoly = _ensureCCW(voronoi.boundary);
    const n = bPoly.length;

    const grp = new THREE.Group();
    grp.name = 'VORONOI_DEEP_VOID_' + building.id;
    grp.position.copy(basis.origin);
    grp.quaternion.copy(basis.quat);

    // Real 3D cavity depth bounded safely inside building thickness along struck normal
    const bDepthAlongN = (basis.face === 'px' || basis.face === 'nx')
      ? building.w
      : (basis.face === 'pz' || basis.face === 'nz' ? building.d : (building.builtRoofY || building.h));
    const wallT = 0.44;
    const voidDepth = Math.max(2.0, Math.min(3.4, bDepthAlongN * 0.42));

    const lipPos = [], lipNrm = [], lipUv = [];
    const bayPos = [], bayNrm = [], bayUv = [];
    const backPos = [], backNrm = [], backUv = [];

    function pushTriInto(P, N, U, a, b, c, ua, ub, uc) {
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      P.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      N.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      U.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    }

    // Precompute jagged broken rim vertices so every edge shares watertight seams
    const rimIn = [];
    const rimOut = [];
    const wallBack = [];
    const bayRear = [];
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;

    for (let i = 0; i < n; i++) {
      const p = bPoly[i];
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1];
      if (p[1] > maxV) maxV = p[1];

      const jagOut = 1.08 + rand() * 0.08;
      const jagIn = 0.90 + rand() * 0.06;
      const zLip = 0.025 + rand() * 0.032;
      rimOut.push([p[0] * jagOut, p[1] * jagOut, zLip]);
      rimIn.push([p[0] * jagIn, p[1] * jagIn, zLip * 0.6]);
      // Structural concrete wall cross-section (0.44m deep into wall)
      wallBack.push([p[0] * 0.95, p[1] * 0.95, -wallT]);
      // Deep recessed interior bay (slightly tapered inward 0.90 so every side wall
      // catches ambient bounce toward the street and seals cleanly against back wall)
      bayRear.push([p[0] * 0.90, p[1] * 0.90, -voidDepth]);
    }

    const backCenter = [0, 0, -voidDepth];
    for (let i = 0; i < n; i++) {
      const ni = (i + 1) % n;
      const eLen = Math.hypot(rimIn[ni][0] - rimIn[i][0], rimIn[ni][1] - rimIn[i][1]);

      // 2a-1. Exterior jagged broken concrete rim flange (strict +N outward CCW)
      pushTriInto(lipPos, lipNrm, lipUv, rimIn[i], rimOut[i], rimOut[ni], [0, 0], [0.35, 0], [0.35, eLen * 0.45]);
      pushTriInto(lipPos, lipNrm, lipUv, rimIn[i], rimOut[ni], rimIn[ni], [0, 0], [0.35, eLen * 0.45], [0, eLen * 0.45]);

      // 2a-2. Thick 0.44m broken structural shear-wall cross-section reveal (strict inward CCW!)
      pushTriInto(lipPos, lipNrm, lipUv, rimIn[i], rimIn[ni], wallBack[ni], [0, 0], [eLen * 0.5, 0], [eLen * 0.5, wallT * 0.8]);
      pushTriInto(lipPos, lipNrm, lipUv, rimIn[i], wallBack[ni], wallBack[i], [0, 0], [eLen * 0.5, wallT * 0.8], [0, wallT * 0.8]);

      // 2b-1. Deep recessed interior concrete bay side/floor/ceiling walls (strict inward CCW!)
      pushTriInto(bayPos, bayNrm, bayUv, wallBack[i], wallBack[ni], bayRear[ni], [0, 0], [eLen * 0.4, 0], [eLen * 0.4, voidDepth * 0.45]);
      pushTriInto(bayPos, bayNrm, bayUv, wallBack[i], bayRear[ni], bayRear[i], [0, 0], [eLen * 0.4, voidDepth * 0.45], [0, voidDepth * 0.45]);

      // 2b-2. Deep darkened interior concrete back shear wall (strict +N toward viewer!)
      pushTriInto(
        backPos, backNrm, backUv,
        backCenter, bayRear[i], bayRear[ni],
        [0.5, 0.5],
        [0.5 + bayRear[i][0] * 0.25, 0.5 + bayRear[i][1] * 0.25],
        [0.5 + bayRear[ni][0] * 0.25, 0.5 + bayRear[ni][1] * 0.25]
      );
    }

    const lipGeo = new THREE.BufferGeometry();
    lipGeo.setAttribute('position', new THREE.Float32BufferAttribute(lipPos, 3));
    lipGeo.setAttribute('normal', new THREE.Float32BufferAttribute(lipNrm, 3));
    lipGeo.setAttribute('uv', new THREE.Float32BufferAttribute(lipUv, 2));
    const lipMesh = new THREE.Mesh(lipGeo, _getFractureCoreMaterial());
    lipMesh.name = 'VOID_WALL_RIM';
    lipMesh.receiveShadow = true;
    grp.add(lipMesh);

    const bayGeo = new THREE.BufferGeometry();
    bayGeo.setAttribute('position', new THREE.Float32BufferAttribute(bayPos, 3));
    bayGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bayNrm, 3));
    bayGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bayUv, 2));
    const bayMesh = new THREE.Mesh(bayGeo, _getVoidWallMaterial());
    bayMesh.name = 'VOID_INTERIOR_BAY';
    bayMesh.receiveShadow = true;
    grp.add(bayMesh);

    const backGeo = new THREE.BufferGeometry();
    backGeo.setAttribute('position', new THREE.Float32BufferAttribute(backPos, 3));
    backGeo.setAttribute('normal', new THREE.Float32BufferAttribute(backNrm, 3));
    backGeo.setAttribute('uv', new THREE.Float32BufferAttribute(backUv, 2));
    const backMesh = new THREE.Mesh(backGeo, _getVoidBackMaterial());
    backMesh.name = 'VOID_BACK_SHEAR_WALL';
    backMesh.receiveShadow = true;
    grp.add(backMesh);

    // 2c. EXPOSED INTERNAL STRUCTURAL STEEL FRAMING (I-beam columns, floor girders, floor slabs, K-bracing)
    const steelMat = _getSteelFrameMaterial();
    const slabMat = _getFractureCoreMaterial();
    const rebarMat = _getRebarMaterial();

    const uWidth = maxU - minU;
    const vHeight = maxV - minV;
    const frameZ = -Math.min(voidDepth - 0.45, Math.max(0.75, voidDepth * 0.46));
    const rearFrameZ = -Math.min(voidDepth - 0.25, voidDepth * 0.78);

    let steelMemberCount = 0;
    let rebarBarCount = 0;
    let exposedSlabCount = 0;

    // 2c-1. Vertical Wide-Flange Structural Steel I-Beam Columns inside the deep cavity
    const colPositions = [];
    const nCols = uWidth >= 2.2 ? 3 : 2;
    for (let c = 0; c < nCols; c++) {
      const frac = nCols === 2 ? (c === 0 ? 0.30 : 0.70) : (0.22 + c * 0.28);
      const cu = minU + uWidth * frac;
      const vSpan = _polyVerticalSpanAtU(bPoly, cu);
      if (!vSpan || vSpan[1] - vSpan[0] < 0.65) continue;
      const colH = (vSpan[1] - vSpan[0]) * 0.94;
      const colMidV = (vSpan[0] + vSpan[1]) * 0.5;
      const colZ = (c % 2 === 0) ? frameZ : (frameZ - 0.32);
      _addWideFlangeColumn(grp, cu, colMidV, colZ, colH, 0.24, 0.26, steelMat);
      colPositions.push({ u: cu, vBot: vSpan[0] + 0.08, vTop: vSpan[1] - 0.08, z: colZ });
      steelMemberCount++;
    }

    // 2c-2. Exposed Horizontal Structural Steel Floor Girders & Shattered Concrete Floor Slabs
    // Aligned to the building's true story elevations (gy + gh + k * fh) when vertical wall is hit
    const slabElevsLocalV = [];
    if (basis.face !== 'py') {
      const gy = _buildingGroundY(building);
      const gh = building.groundHeight || 4.0;
      const fh = building.floorHeight || 3.3;
      const maxFl = (building.floors || 5) + 1;
      for (let fl = 0; fl <= maxFl; fl++) {
        const worldFloorY = gy + (fl === 0 ? gh : (gh + fl * fh));
        const localV = worldFloorY - basis.origin.y;
        if (localV > minV + 0.28 && localV < maxV - 0.28) {
          slabElevsLocalV.push(localV);
        }
      }
    }
    // Guarantee at least one exposed structural horizontal steel girder + fractured slab/spandrel shelf
    if (!slabElevsLocalV.length && vHeight > 0.9) {
      slabElevsLocalV.push((minV + maxV) * 0.5 + (rand() - 0.5) * 0.25);
    }

    for (let si = 0; si < slabElevsLocalV.length; si++) {
      const sv = slabElevsLocalV[si];
      const uSpan = _polyHorizontalSpanAtV(bPoly, sv);
      if (!uSpan || uSpan[1] - uSpan[0] < 0.65) continue;
      const spanW = (uSpan[1] - uSpan[0]) * 0.94;
      const midU = (uSpan[0] + uSpan[1]) * 0.5;

      // Exposed wide-flange horizontal steel I-beam girder spanning across the void
      _addWideFlangeGirder(grp, midU, sv - 0.16, frameZ, spanW, 0.26, 0.24, steelMat);
      steelMemberCount++;

      // Exposed shattered interior concrete floor slab resting on top of the steel girder
      const slabDepth = Math.max(0.75, voidDepth - wallT - 0.18);
      const slabZ = -(wallT + 0.14 + slabDepth * 0.5);
      _addOrientedBoxMesh(grp, midU, sv + 0.08, slabZ, spanW * 0.96, 0.22, slabDepth, slabMat, 'VOID_FLOOR_SLAB');
      exposedSlabCount++;

      // Bent deformed rebar bars jutting raggedly forward out of the shattered concrete slab lip
      const slabRebars = Math.max(3, Math.min(7, Math.floor(spanW * 2.2)));
      for (let rb = 0; rb < slabRebars; rb++) {
        const ru = (midU - spanW * 0.42) + (rb / Math.max(1, slabRebars - 1)) * (spanW * 0.84);
        const stubLen = 0.28 + rand() * 0.42;
        const startZ = -(wallT + 0.18);
        const endZ = startZ + stubLen;
        const dropV = -(0.06 + rand() * 0.18);
        _addRebarCylinderBetween(
          grp,
          [ru, sv + 0.08 + (rand() - 0.5) * 0.05, startZ],
          [ru + (rand() - 0.5) * 0.14, sv + 0.08 + dropV, endZ],
          0.017,
          rebarMat
        );
        rebarBarCount++;
      }
    }

    // 2c-3. Diagonal Structural Steel Cross-Bracing / K-Braces between exposed steel columns
    if (colPositions.length >= 2) {
      const cA = colPositions[0];
      const cB = colPositions[colPositions.length - 1];
      const midZ = (cA.z + cB.z) * 0.5 - 0.12;
      _addStrutBetween(grp, [cA.u, cA.vBot, midZ], [cB.u, cB.vTop, midZ], 0.085, steelMat, 'VOID_KBRACE_1');
      _addStrutBetween(grp, [cA.u, cA.vTop, midZ - 0.08], [cB.u, cB.vBot, midZ - 0.08], 0.085, steelMat, 'VOID_KBRACE_2');
      steelMemberCount += 2;
    } else if (uWidth > 0.8 && vHeight > 0.8) {
      _addStrutBetween(grp, [minU * 0.65, minV * 0.65, frameZ], [maxU * 0.65, maxV * 0.65, frameZ], 0.085, steelMat, 'VOID_KBRACE_1');
      steelMemberCount++;
    }

    // 2c-4. Exposed Overhead Interior Utility Steel Conduit / Pipe near upper rear bay
    const pipeV = maxV * 0.58;
    const pipeSpan = _polyHorizontalSpanAtV(bPoly, pipeV);
    if (pipeSpan && pipeSpan[1] - pipeSpan[0] > 0.7) {
      _addRebarCylinderBetween(
        grp,
        [pipeSpan[0] * 0.88, pipeV, rearFrameZ],
        [pipeSpan[1] * 0.88, pipeV, rearFrameZ],
        0.055,
        steelMat
      );
      steelMemberCount++;
    }

    // 2d. DENSE EXPOSED BENT STEEL REBAR LATTICE PROTRUDING FROM BROKEN WALL RIM
    // Criss-crossing horizontal & vertical torn rebar bars anchoring the concrete wall collar
    const rimRebarCount = Math.max(10, Math.min(18, n + 4));
    for (let r = 0; r < rimRebarCount; r++) {
      const idxA = r % n;
      const idxB = (idxA + 1) % n;
      const tEdge = 0.2 + rand() * 0.6;
      const edgeU = bPoly[idxA][0] * (1 - tEdge) + bPoly[idxB][0] * tEdge;
      const edgeV = bPoly[idxA][1] * (1 - tEdge) + bPoly[idxB][1] * tEdge;
      const dist = Math.hypot(edgeU, edgeV) || 1;
      const inDirU = -edgeU / dist;
      const inDirV = -edgeV / dist;

      // Alternate between crisp horizontal/vertical structural mesh alignment and bent inward blast rods
      let dirU = inDirU;
      let dirV = inDirV;
      if (r % 3 === 0) {
        dirU = Math.sign(inDirU || 1) * 0.94;
        dirV = (rand() - 0.65) * 0.32;
      } else if (r % 3 === 1) {
        dirU = (rand() - 0.5) * 0.30;
        dirV = Math.sign(inDirV || -1) * 0.92;
      }
      const rodLen = 0.34 + rand() * 0.44;
      const zStart = -(0.12 + rand() * 0.24);
      const zOut = zStart + (0.14 + rand() * 0.28); // bent slightly outward along blast exit
      const pStart = [edgeU * 0.98, edgeV * 0.98, zStart];
      const pEnd = [
        edgeU * 0.94 + dirU * rodLen,
        edgeV * 0.94 + dirV * rodLen - 0.06,
        zOut,
      ];
      _addRebarCylinderBetween(grp, pStart, pEnd, 0.015 + rand() * 0.005, rebarMat);
      rebarBarCount++;
    }

    // 2e. RADIATING EXTERIOR VORONOI STRESS-CRACK WEB AROUND BREACH RIM
    const lineVerts = [];
    for (let i = 0; i < n; i++) {
      const p0 = rimOut[i];
      const ang = Math.atan2(p0[1], p0[0]) + (rand() - 0.5) * 0.32;
      const len1 = radius * (0.30 + rand() * 0.38);
      const midX = p0[0] + Math.cos(ang) * len1;
      const midY = p0[1] + Math.sin(ang) * len1;
      lineVerts.push(p0[0], p0[1], 0.046, midX, midY, 0.046);

      const ang2 = ang + (rand() - 0.5) * 0.85;
      const len2 = radius * (0.18 + rand() * 0.26);
      lineVerts.push(midX, midY, 0.046, midX + Math.cos(ang2) * len2, midY + Math.sin(ang2) * len2, 0.046);
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
    const cracks = new THREE.LineSegments(lineGeo, _getCrackLineMaterial());
    cracks.name = 'VOID_STRESS_CRACKS';
    grp.add(cracks);

    root.add(grp);

    const rec = {
      buildingId: building.id,
      group: grp,
      basePos: grp.position.clone(),
      baseQuat: grp.quaternion.clone(),
      origin: basis.origin.clone(),
      radius,
      voidDepth,
      wallThickness: wallT,
      steelMemberCount,
      rebarBarCount,
      exposedSlabCount,
      createdT: _now(),
    };
    _craters.push(rec);

    while (_craters.length > MAX_ACTIVE_CRATERS) {
      const old = _craters.shift();
      _disposeGroup(old.group);
    }
    return rec;
  }

  function _disposeGroup(grp) {
    if (!grp) return;
    if (grp.parent) grp.parent.remove(grp);
    grp.traverse((o) => {
      if (o.geometry && typeof o.geometry.dispose === 'function') {
        try { o.geometry.dispose(); } catch (_) {}
      }
    });
  }

  // =========================================================================
  // 5. BUILDING FACADE BASIS & ANALYTIC ROTATED-OBB RAYCAST
  // =========================================================================
  function getBuildingList() {
    if (typeof MASTER_PLANNER === 'undefined' || !MASTER_PLANNER || !MASTER_PLANNER.parcels) return [];
    return MASTER_PLANNER.parcels;
  }

  function _buildingGroundY(b) {
    if (b && b._gy !== undefined) return b._gy;
    return (typeof heightAt === 'function') ? heightAt(b.x, b.z) : 0;
  }

  function computeFacadeBasis(b, hitPoint, hitNormal) {
    const c = Math.cos(b.ry || 0);
    const s = Math.sin(b.ry || 0);
    const gy = _buildingGroundY(b);

    const dx = hitPoint.x - b.x;
    const dz = hitPoint.z - b.z;
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    const ly = hitPoint.y - gy;

    const hx = b.w * 0.5;
    const hz = b.d * 0.5;
    const hTop = b.builtRoofY || b.h;

    let face = 'px';
    if (hitNormal && hitNormal.lengthSq() > 0.1) {
      const nlx = hitNormal.x * c - hitNormal.z * s;
      const nlz = hitNormal.x * s + hitNormal.z * c;
      const nly = hitNormal.y;
      if (Math.abs(nly) > Math.abs(nlx) && Math.abs(nly) > Math.abs(nlz) && nly > 0.5) {
        face = 'py';
      } else if (Math.abs(nlx) >= Math.abs(nlz)) {
        face = nlx >= 0 ? 'px' : 'nx';
      } else {
        face = nlz >= 0 ? 'pz' : 'nz';
      }
    } else {
      const distX = Math.abs(Math.abs(lx) - hx);
      const distZ = Math.abs(Math.abs(lz) - hz);
      const distY = Math.abs(ly - hTop);
      if (distY < distX && distY < distZ && ly > hTop - 1.5) face = 'py';
      else if (distX <= distZ) face = lx >= 0 ? 'px' : 'nx';
      else face = lz >= 0 ? 'pz' : 'nz';
    }

    let lN, lU, lV;
    let clampedLx = Math.max(-hx, Math.min(hx, lx));
    let clampedLz = Math.max(-hz, Math.min(hz, lz));
    let clampedLy = Math.max(0.55, Math.min(hTop - 0.45, ly));
    let uMin, uMax, vMin, vMax;

    if (face === 'px') {
      clampedLx = hx;
      lN = [1, 0, 0]; lU = [0, 0, -1]; lV = [0, 1, 0];
      uMin = -hz - (-clampedLz); uMax = hz - (-clampedLz);
      vMin = 0.25 - clampedLy; vMax = hTop - 0.25 - clampedLy;
    } else if (face === 'nx') {
      clampedLx = -hx;
      lN = [-1, 0, 0]; lU = [0, 0, 1]; lV = [0, 1, 0];
      uMin = -hz - clampedLz; uMax = hz - clampedLz;
      vMin = 0.25 - clampedLy; vMax = hTop - 0.25 - clampedLy;
    } else if (face === 'pz') {
      clampedLz = hz;
      lN = [0, 0, 1]; lU = [1, 0, 0]; lV = [0, 1, 0];
      uMin = -hx - clampedLx; uMax = hx - clampedLx;
      vMin = 0.25 - clampedLy; vMax = hTop - 0.25 - clampedLy;
    } else if (face === 'nz') {
      clampedLz = -hz;
      lN = [0, 0, -1]; lU = [-1, 0, 0]; lV = [0, 1, 0];
      uMin = -hx - (-clampedLx); uMax = hx - (-clampedLx);
      vMin = 0.25 - clampedLy; vMax = hTop - 0.25 - clampedLy;
    } else {
      clampedLy = hTop;
      lN = [0, 1, 0]; lU = [1, 0, 0]; lV = [0, 0, -1];
      uMin = -hx - clampedLx; uMax = hx - clampedLx;
      vMin = -hz - (-clampedLz); vMax = hz - (-clampedLz);
    }

    const toWorldVec = (v) => new THREE.Vector3(v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c).normalize();
    const U = toWorldVec(lU);
    const V = toWorldVec(lV);
    const N = toWorldVec(lN);

    const origin = new THREE.Vector3(
      b.x + clampedLx * c + clampedLz * s,
      gy + clampedLy,
      b.z - clampedLx * s + clampedLz * c
    );

    const mat4 = new THREE.Matrix4().makeBasis(U, V, N);
    const quat = new THREE.Quaternion().setFromRotationMatrix(mat4);

    return {
      face,
      origin,
      U, V, N,
      normal: N,
      quat,
      uMin: Math.min(-0.35, uMin + 0.15),
      uMax: Math.max(0.35, uMax - 0.15),
      vMin: Math.min(-0.35, vMin + 0.15),
      vMax: Math.max(0.35, vMax - 0.15),
    };
  }

  function raycastBuildings(origin, dir, maxDist) {
    const parcels = getBuildingList();
    if (!parcels.length) return null;
    const range = maxDist || 32;
    let bestT = range;
    let bestHit = null;

    for (let i = 0; i < parcels.length; i++) {
      const b = parcels[i].building;
      if (!b) continue;

      const gy = _buildingGroundY(b);
      const dmg = _buildingDamage.get(b.id);
      const settleDrop = dmg ? dmg.settleY : 0;
      const effH = Math.max(2.0, (b.builtRoofY || b.h) - settleDrop);
      const cy = gy + effH * 0.5;
      const toCx = b.x - origin.x, toCy = cy - origin.y, toCz = b.z - origin.z;
      const bRad = Math.hypot(b.w * 0.5, effH * 0.5, b.d * 0.5) + 1.0;
      const proj = toCx * dir.x + toCy * dir.y + toCz * dir.z;
      if (proj < -bRad || proj > bestT + bRad) continue;
      const perp2 = (toCx * toCx + toCy * toCy + toCz * toCz) - proj * proj;
      if (perp2 > bRad * bRad) continue;

      const c = Math.cos(b.ry || 0);
      const s = Math.sin(b.ry || 0);
      const ox = origin.x - b.x, oy = origin.y - cy, oz = origin.z - b.z;
      const lox = ox * c - oz * s;
      const loz = ox * s + oz * c;
      const ldx = dir.x * c - dir.z * s;
      const ldz = dir.x * s + dir.z * c;
      const ldy = dir.y;

      const hx = b.w * 0.5;
      const hy = effH * 0.5;
      const hz = b.d * 0.5;

      let tMin = 0.05;
      let tMax = bestT;
      let hitAxis = -1;
      let hitSign = 1;

      const axes = [
        [lox, ldx, hx, 0],
        [oy,  ldy, hy, 1],
        [loz, ldz, hz, 2],
      ];
      let miss = false;
      for (let a = 0; a < 3; a++) {
        const oA = axes[a][0], dA = axes[a][1], ext = axes[a][2], idx = axes[a][3];
        if (Math.abs(dA) < 1e-7) {
          if (oA < -ext || oA > ext) { miss = true; break; }
        } else {
          let t1 = (-ext - oA) / dA;
          let t2 = (ext - oA) / dA;
          let sgn = -1;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sgn = 1; }
          if (t1 > tMin) { tMin = t1; hitAxis = idx; hitSign = sgn; }
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) { miss = true; break; }
        }
      }
      if (miss || hitAxis < 0 || tMin >= bestT) continue;

      let lnx = 0, lny = 0, lnz = 0;
      if (hitAxis === 0) lnx = hitSign;
      else if (hitAxis === 1) lny = hitSign;
      else lnz = hitSign;

      const wnx = lnx * c + lnz * s;
      const wnz = -lnx * s + lnz * c;

      bestT = tMin;
      bestHit = {
        kind: 'voronoi_wall',
        rec: b,
        building: b,
        dist: tMin,
        point: new THREE.Vector3(
          origin.x + dir.x * tMin,
          origin.y + dir.y * tMin,
          origin.z + dir.z * tMin
        ),
        normal: new THREE.Vector3(wnx, lny, wnz).normalize(),
        mass: 10,
        body: null,
      };
    }

    return bestHit;
  }

  // =========================================================================
  // 6. LAYER 4 — LOGICAL GRAVITATIONAL STRUCTURAL SETTLING (REMAINING STRUCTURE)
  // =========================================================================
  function _snapshotBuildingVertices(dmg) {
    if (dmg.origSlices) return;
    const b = dmg.building;
    if (!b || !b._meshSlices || !b._meshSlices.length) return;
    const snaps = [];
    for (let i = 0; i < b._meshSlices.length; i++) {
      const sl = b._meshSlices[i];
      const posAttr = sl.mesh && sl.mesh.geometry && sl.mesh.geometry.attributes && sl.mesh.geometry.attributes.position;
      if (!posAttr) continue;
      const count = sl.endV - sl.startV;
      const copy = new Float32Array(count * 3);
      const arr = posAttr.array;
      const base = sl.startV * 3;
      for (let k = 0; k < count * 3; k++) copy[k] = arr[base + k];
      snaps.push({ mesh: sl.mesh, startV: sl.startV, count, orig: copy });
    }
    dmg.origSlices = snaps;
  }

  function _applyGravityDeformationToBuilding(dmg) {
    if (!dmg || !dmg.origSlices) return;
    const b = dmg.building;
    const gy = _buildingGroundY(b);
    const seamY = dmg.fracturePlaneY;
    const drop = dmg.settleY;
    const tilt = dmg.tiltAngle;

    const lLen = Math.hypot(dmg.leanDirX, dmg.leanDirZ) || 1;
    const lx = dmg.leanDirX / lLen;
    const lz = dmg.leanDirZ / lLen;
    const halfSpan = Math.min(b.w, b.d) * 0.45;
    const pivotX = b.x - lx * halfSpan;
    const pivotZ = b.z - lz * halfSpan;
    const pivotY = seamY;

    const sinT = Math.sin(tilt);
    const cosT = Math.cos(tilt);

    for (let s = 0; s < dmg.origSlices.length; s++) {
      const sl = dmg.origSlices[s];
      const posAttr = sl.mesh.geometry.attributes.position;
      const arr = posAttr.array;
      const orig = sl.orig;
      const base = sl.startV * 3;
      const n = sl.count;

      for (let i = 0; i < n; i++) {
        const oi = i * 3;
        const ox = orig[oi];
        const oy = orig[oi + 1];
        const oz = orig[oi + 2];

        const dySeam = oy - (seamY - 0.6);
        if (dySeam <= 0) {
          arr[base + oi] = ox;
          arr[base + oi + 1] = oy;
          arr[base + oi + 2] = oz;
          continue;
        }
        const weight = Math.min(1, dySeam / 1.2);

        const relX = ox - pivotX;
        const relZ = oz - pivotZ;
        const relY = oy - pivotY;
        const proj = relX * lx + relZ * lz;
        const perpX = relX - proj * lx;
        const perpZ = relZ - proj * lz;

        const rProj = proj * cosT + relY * sinT;
        const rY = -proj * sinT + relY * cosT;

        const targetX = pivotX + perpX + rProj * lx;
        const targetZ = pivotZ + perpZ + rProj * lz;
        const targetY = Math.max(gy - 0.35, pivotY + rY - drop);

        arr[base + oi] = ox + (targetX - ox) * weight;
        arr[base + oi + 1] = oy + (targetY - oy) * weight;
        arr[base + oi + 2] = oz + (targetZ - oz) * weight;
      }
      posAttr.needsUpdate = true;
    }

    // Keep deep structural voids & their internal steel framing anchored to settling masonry
    for (let ci = 0; ci < dmg.craters.length; ci++) {
      const cr = dmg.craters[ci];
      if (!cr || !cr.group || !cr.basePos) continue;
      const dySeam = cr.basePos.y - (seamY - 0.6);
      if (dySeam > 0) {
        const w = Math.min(1, dySeam / 1.2);
        const relY = cr.basePos.y - pivotY;
        cr.group.position.set(
          cr.basePos.x + lx * relY * sinT * w,
          Math.max(gy + 0.1, cr.basePos.y - drop * w),
          cr.basePos.z + lz * relY * sinT * w
        );
      }
    }

    if (b._colliderBody && b._colliderBaseY !== undefined) {
      b._colliderBody.position.y = b._colliderBaseY - drop * 0.5;
    }
  }

  function _registerStructuralGravityLoss(dmg, basis, fractureArea) {
    const b = dmg.building;
    const gy = _buildingGroundY(b);
    const totalH = Math.max(4.0, b.builtRoofY || b.h);
    const hitLocalY = Math.max(0.4, basis.origin.y - gy);
    const relH = Math.min(1, hitLocalY / totalH);

    const weightAbove = Math.max(0.15, 1.0 - relH);
    const wallScale = Math.max(10, Math.min(b.w, b.d) * 3.6);
    const addedLoss = (fractureArea / wallScale) * (0.28 + 0.72 * weightAbove);

    dmg.supportLoss = Math.min(1.0, dmg.supportLoss + addedLoss);
    dmg.fracturePlaneY = Math.min(dmg.fracturePlaneY, gy + hitLocalY);

    if (Math.abs(basis.normal.y) < 0.5) {
      dmg.leanDirX += basis.normal.x * addedLoss;
      dmg.leanDirZ += basis.normal.z * addedLoss;
    }

    const maxDrop = Math.min(2.6, totalH * 0.16);
    dmg.targetDrop = Math.min(maxDrop, dmg.supportLoss * 1.85);
    dmg.targetTilt = Math.min(0.068, dmg.supportLoss * 0.058);

    if (dmg.targetDrop > dmg.settleY + 0.004 || dmg.targetTilt > dmg.tiltAngle + 0.0005) {
      _snapshotBuildingVertices(dmg);
      dmg.settling = true;
    }
  }

  function _stepStructuralGravity(dt) {
    const stepDt = Math.min(0.04, Math.max(0.001, dt || 0.016));
    _buildingDamage.forEach((dmg) => {
      if (!dmg.settling) return;

      const remDrop = dmg.targetDrop - dmg.settleY;
      if (remDrop > 0.0005) {
        dmg.settleVelY += GRAVITY_ACCEL * 0.55 * stepDt;
        const maxSafeVel = Math.max(0.45, Math.sqrt(2 * GRAVITY_ACCEL * 0.45 * remDrop));
        if (dmg.settleVelY > maxSafeVel) dmg.settleVelY = maxSafeVel;
        dmg.settleY = Math.min(dmg.targetDrop, dmg.settleY + dmg.settleVelY * stepDt);
      } else {
        dmg.settleY = dmg.targetDrop;
        dmg.settleVelY = 0;
      }

      const remTilt = dmg.targetTilt - dmg.tiltAngle;
      if (remTilt > 0.0001) {
        dmg.tiltVel += 0.35 * stepDt;
        const maxTiltVel = Math.max(0.025, remTilt * 3.8);
        if (dmg.tiltVel > maxTiltVel) dmg.tiltVel = maxTiltVel;
        dmg.tiltAngle = Math.min(dmg.targetTilt, dmg.tiltAngle + dmg.tiltVel * stepDt);
      } else {
        dmg.tiltAngle = dmg.targetTilt;
        dmg.tiltVel = 0;
      }

      _applyGravityDeformationToBuilding(dmg);

      if (Math.abs(dmg.targetDrop - dmg.settleY) <= 0.0015 && Math.abs(dmg.targetTilt - dmg.tiltAngle) <= 0.0002) {
        dmg.settling = false;
        dmg.settleVelY = 0;
        dmg.tiltVel = 0;
        dmg.settledCount = (dmg.settledCount || 0) + 1;
        if (typeof fxDebris === 'function') {
          const b = dmg.building;
          fxDebris(b.x, dmg.fracturePlaneY, b.z, 0x6c6862, 6);
        }
      }
    });
  }

  // =========================================================================
  // 7. CORE FRACTURE EXECUTION — CARVE EXTERIOR SHELL + EXPOSE VOID + SPAWN SHARDS
  // =========================================================================
  function _isManagedByStructuralAssemblies(building) {
    if (!building) return false;
    if (typeof STRUCTURAL_ASSEMBLIES === 'undefined' || !STRUCTURAL_ASSEMBLIES) return false;
    if (typeof STRUCTURAL_ASSEMBLIES.getAssemblyById === 'function' && building.id !== undefined) {
      if (STRUCTURAL_ASSEMBLIES.getAssemblyById(building.id)) return true;
    }
    if (typeof STRUCTURAL_ASSEMBLIES.getAssemblies === 'function') {
      const asms = STRUCTURAL_ASSEMBLIES.getAssemblies();
      if (asms && asms.length > 0) {
        for (let i = 0; i < asms.length; i++) {
          const a = asms[i];
          if (a && a.building === building) return true;
        }
      }
    }
    return false;
  }

  function fractureBuildingAt(building, hitPoint, hitNormal, forceDir, impulseStrength, opts) {
    if (!building || !hitPoint) return null;
    // Never spawn detached static Voronoi deep-void chambers (hollow box, I-beam columns,
    // rebar rods) over modular buildings managed by STRUCTURAL_ASSEMBLIES — those buildings
    // shatter and collapse as independent rigid bodies and would leave the void floating in midair.
    if (_isManagedByStructuralAssemblies(building)) return null;
    const root = _ensureGroup();
    if (!root) return null;

    const options = opts || {};
    const now = _now();

    let dmg = _buildingDamage.get(building.id);
    if (!dmg) {
      const gy = _buildingGroundY(building);
      dmg = {
        building,
        hits: 0,
        lastHitT: -999,
        craters: [],
        carvedTriCount: 0,
        supportLoss: 0,
        fracturePlaneY: gy + (building.builtRoofY || building.h),
        leanDirX: 0,
        leanDirZ: 0,
        targetDrop: 0,
        settleY: 0,
        settleVelY: 0,
        targetTilt: 0,
        tiltAngle: 0,
        tiltVel: 0,
        settling: false,
        settledCount: 0,
        origSlices: null,
        origIdxSlices: null,
      };
      _buildingDamage.set(building.id, dmg);
    }
    if (!options.bypassCooldown && now - dmg.lastHitT < BUILDING_HIT_COOLDOWN) return null;
    dmg.lastHitT = now;
    dmg.hits++;

    const power = Math.max(0.5, Math.min(3.5, (impulseStrength || 16) / 14));
    const singleTear = !!options.singleTear;
    const radius = singleTear
      ? (1.28 + Math.min(0.65, power * 0.25))
      : (1.95 + Math.min(1.65, power * 0.65));
    const cellCount = singleTear
      ? (5 + Math.floor(power * 2))
      : Math.round(9 + power * 4.5);

    const basis = computeFacadeBasis(building, hitPoint, hitNormal);
    const seed = (_hashId(building.id) ^ (dmg.hits * 4999) ^ Math.floor(hitPoint.x * 37) ^ Math.floor(hitPoint.y * 53)) >>> 0;
    const rand = _seedRand(seed);

    const voronoi = computeVoronoiFractureCells(
      radius, cellCount, seed,
      basis.uMin, basis.uMax, basis.vMin, basis.vMax
    );
    if (!voronoi.cells.length) return null;

    // Layer 1: Carve a real polygonal breach directly through the building's exterior facade triangles
    const carvedTris = _carveExteriorFacadeVoid(dmg, basis, voronoi, radius);

    // Layer 2: Build the deep 3D recessed structural void with internal steel I-beams, floor slabs, K-bracing & bent rebar
    const crater = spawnDeepStructuralVoid(building, basis, voronoi, radius, rand);
    if (crater) dmg.craters.push(crater);

    // Layer 4: Trigger logical gravitational response on the remaining structure above this breach
    let totalArea = 0;
    for (let i = 0; i < voronoi.cells.length; i++) totalArea += voronoi.cells[i].area;
    _registerStructuralGravityLoss(dmg, basis, totalArea);

    // Layer 3: Extruded multi-layer Voronoi shards (exterior cladding + concrete core + embedded rebar stubs)
    const extMat = _getExteriorShardMaterial(building);
    const coreMat = _getFractureCoreMaterial();
    const rebarMat = _getRebarMaterial();
    const materialsWithRebar = [extMat, coreMat, rebarMat];
    const materialsPlain = [extMat, coreMat];

    const fDir = (forceDir && forceDir.lengthSq() > 0.01)
      ? forceDir.clone().normalize()
      : basis.normal.clone();

    const spawned = [];
    let primaryShard = null;
    let bestCenterDist = Infinity;

    for (let i = 0; i < voronoi.cells.length; i++) {
      const cell = voronoi.cells[i];
      const depth = Math.max(0.24, Math.min(0.62, 0.30 + (1 - Math.min(1, cell.distFromCenter / radius)) * 0.24 + rand() * 0.08));
      const built = buildVoronoiShardGeometry(cell, depth, rand, 0.24);

      const mesh = new THREE.Mesh(built.geo, built.hasRebarStubs ? materialsWithRebar : materialsPlain);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'VORONOI_SHARD_' + (_shardSeq++);

      const popOut = built.halfExtents.z + 0.08 + rand() * 0.06;
      const wx = basis.origin.x + basis.U.x * cell.cx + basis.V.x * cell.cy + basis.N.x * popOut;
      const wy = Math.max(
        (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(basis.origin.x, basis.origin.z) : 0) + built.halfExtents.y + 0.08,
        basis.origin.y + basis.U.y * cell.cx + basis.V.y * cell.cy + basis.N.y * popOut
      );
      const wz = basis.origin.z + basis.U.z * cell.cx + basis.V.z * cell.cy + basis.N.z * popOut;

      mesh.position.set(wx, wy, wz);
      mesh.quaternion.copy(basis.quat);
      root.add(mesh);

      const mass = singleTear
        ? Math.max(3.5, Math.min(10.8, cell.area * depth * 18))
        : Math.max(4.0, Math.min(18.0, cell.area * depth * 28));
      let body = null;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        body = new CANNON.Body({
          mass,
          material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
        });
        body.addShape(new CANNON.Box(new CANNON.Vec3(built.halfExtents.x, built.halfExtents.y, built.halfExtents.z)));
        body.position.set(wx, wy, wz);
        body.quaternion.set(basis.quat.x, basis.quat.y, basis.quat.z, basis.quat.w);
        if (typeof applyDynamicBodyDefaults === 'function') {
          applyDynamicBodyDefaults(body, { linearDamping: 0.28, angularDamping: 0.36, sleepSpeedLimit: 0.26, sleepTimeLimit: 0.7 });
        } else {
          body.linearDamping = 0.28;
          body.angularDamping = 0.36;
        }

        const radialDir = new THREE.Vector3(
          basis.U.x * cell.cx + basis.V.x * cell.cy,
          basis.U.y * cell.cx + basis.V.y * cell.cy,
          basis.U.z * cell.cx + basis.V.z * cell.cy
        );
        if (radialDir.lengthSq() > 1e-4) radialDir.normalize();

        const pullMode = !!options.pullToward;
        const speedBase = singleTear
          ? (1.8 + rand() * 2.4)
          : (4.2 + power * 3.6 + (1 - Math.min(1, cell.distFromCenter / radius)) * 3.0);

        let vx, vy, vz;
        if (pullMode) {
          vx = (basis.N.x * 0.55 + fDir.x * 0.65 + radialDir.x * 0.22) * speedBase;
          vy = (basis.N.y * 0.55 + fDir.y * 0.65 + radialDir.y * 0.22) * speedBase + 1.2;
          vz = (basis.N.z * 0.55 + fDir.z * 0.65 + radialDir.z * 0.22) * speedBase;
        } else {
          const nDot = Math.max(0.25, basis.N.dot(fDir));
          vx = (basis.N.x * (0.70 + nDot * 0.30) + radialDir.x * 0.48 + (rand() - 0.5) * 0.20) * speedBase;
          vy = (basis.N.y * 0.70 + radialDir.y * 0.44 + 0.22 + rand() * 0.22) * speedBase;
          vz = (basis.N.z * (0.70 + nDot * 0.30) + radialDir.z * 0.48 + (rand() - 0.5) * 0.20) * speedBase;
        }

        body.velocity.set(vx, vy, vz);
        body.angularVelocity.set(
          (rand() - 0.5) * (3.8 + power * 1.8),
          (rand() - 0.5) * (3.8 + power * 1.8),
          (rand() - 0.5) * (3.8 + power * 1.8)
        );
        PHYS_WORLD.addBody(body);
      }

      const shardRec = {
        id: mesh.name,
        mesh,
        body,
        mass,
        buildingId: building.id,
        halfExtents: built.halfExtents,
        radius: Math.max(built.halfExtents.x, built.halfExtents.y, built.halfExtents.z),
        vertexCount: built.vertexCount,
        triangleCount: built.triangleCount,
        hasRebarStubs: built.hasRebarStubs,
        rebarStubCount: built.rebarStubCount,
        area: cell.area,
        depth,
        poly: cell.poly,
        createdT: now,
        lastBleedFxT: -10,
        tkGrabbable: true,
        tkTag: 'fractured_debris',
        dead: false,
      };
      mesh.userData.voronoiShard = shardRec;
      mesh.userData.tkGrabbable = true;
      mesh.userData.tkKind = 'voronoi_shard';
      mesh.userData.tkTag = 'fractured_debris';
      if (body) {
        body.userData = {
          voronoiShard: shardRec,
          originBuildingId: building.id,
          isCollapseDebris: true,
          tkGrabbable: true,
        };
      }
      _shards.push(shardRec);
      spawned.push(shardRec);

      if (cell.distFromCenter < bestCenterDist) {
        bestCenterDist = cell.distFromCenter;
        primaryShard = shardRec;
      }
    }

    _enforceShardPoolCap();

    if (typeof fxDebris === 'function') fxDebris(basis.origin.x, basis.origin.y, basis.origin.z, 0x6c6862, Math.min(18, 8 + spawned.length));
    if (typeof fxSparks === 'function') fxSparks(basis.origin.x, basis.origin.y, basis.origin.z);
    if (typeof audioBreak === 'function') audioBreak();
    else if (typeof audioImpact === 'function') audioImpact(Math.min(1, 0.45 + power * 0.25));
    if (typeof shakeCamera === 'function') shakeCamera(Math.min(0.42, 0.14 + power * 0.12));

    return {
      crater,
      voidChamber: crater,
      carvedTris,
      shards: spawned,
      primaryShard,
      cellCount: voronoi.cells.length,
      basis,
      damageState: dmg,
    };
  }

  function _removeShardAt(idx) {
    const s = _shards[idx];
    if (!s) return;
    s.dead = true;
    if (s.mesh) {
      if (s.mesh.parent) s.mesh.parent.remove(s.mesh);
      if (s.mesh.geometry && typeof s.mesh.geometry.dispose === 'function') {
        try { s.mesh.geometry.dispose(); } catch (_) {}
      }
    }
    if (s.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(s.body); } catch (_) {}
    }
    _shards.splice(idx, 1);
  }

  function _enforceShardPoolCap() {
    let guard = 0;
    while (_shards.length > MAX_ACTIVE_SHARDS && guard++ < 64) {
      let evictIdx = -1;
      for (let i = 0; i < _shards.length; i++) {
        const s = _shards[i];
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === s);
        const pinned = (typeof tk !== 'undefined' && tk && tk.holds && tk.holds.some(h => h.rec === s));
        if (!held && !pinned) { evictIdx = i; break; }
      }
      if (evictIdx < 0) break;
      _removeShardAt(evictIdx);
    }
  }

  // =========================================================================
  // 8. RADIAL TELEKINETIC FORCE HOOK (SHOCKWAVE + TRACTOR PULL)
  // =========================================================================
  function _closestPointOnBuilding(b, ox, oy, oz) {
    const c = Math.cos(b.ry || 0);
    const s = Math.sin(b.ry || 0);
    const gy = _buildingGroundY(b);

    const dx = ox - b.x;
    const dz = oz - b.z;
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    const ly = oy - gy;

    const hx = b.w * 0.5;
    const hz = b.d * 0.5;
    const hTop = b.builtRoofY || b.h;
    const cx = Math.max(-hx, Math.min(hx, lx));
    const cz = Math.max(-hz, Math.min(hz, lz));
    const cy = Math.max(0.5, Math.min(hTop - 0.3, ly));

    const rx = lx - cx, ry = ly - cy, rz = lz - cz;
    const dist = Math.hypot(rx, ry, rz);

    let lnx = 0, lny = 0, lnz = 0;
    if (dist > 1e-4) {
      if (Math.abs(rx) >= Math.abs(rz) && Math.abs(rx) >= Math.abs(ry)) lnx = rx >= 0 ? 1 : -1;
      else if (Math.abs(rz) >= Math.abs(ry)) lnz = rz >= 0 ? 1 : -1;
      else lny = ry >= 0 ? 1 : -1;
    } else {
      const dxEdge = hx - Math.abs(lx);
      const dzEdge = hz - Math.abs(lz);
      if (dxEdge <= dzEdge) lnx = lx >= 0 ? 1 : -1;
      else lnz = lz >= 0 ? 1 : -1;
    }

    const wx = b.x + cx * c + cz * s;
    const wz = b.z - cx * s + cz * c;
    const wnx = lnx * c + lnz * s;
    const wnz = -lnx * s + lnz * c;

    return {
      dist,
      point: new THREE.Vector3(wx, gy + cy, wz),
      normal: new THREE.Vector3(wnx, lny, wnz).normalize(),
    };
  }

  function applyRadialForce(ox, oy, oz, radius, maxR, mode, dt, wave) {
    const isPull = mode === 'pull';
    const parcels = getBuildingList();

    if (parcels.length) {
      const hitSet = wave ? (wave._voronoiHit || (wave._voronoiHit = new Set())) : null;
      const reach = radius + 1.35;
      for (let i = 0; i < parcels.length; i++) {
        const b = parcels[i].building;
        if (!b) continue;
        if (_isManagedByStructuralAssemblies(b)) continue;
        if (hitSet && hitSet.has(b.id)) continue;

        const bRad = Math.hypot(b.w * 0.5, b.d * 0.5);
        const hDist = Math.hypot(ox - b.x, oz - b.z);
        if (hDist > reach + bRad) continue;

        const hit = _closestPointOnBuilding(b, ox, oy, oz);
        if (hit.dist <= reach) {
          if (hitSet) hitSet.add(b.id);
          const falloff = Math.max(0.35, 1 - hit.dist / Math.max(4, (maxR || 10) + 2));
          const impulse = (isPull ? 15 : 22) * falloff;
          const forceDir = isPull
            ? new THREE.Vector3(ox - hit.point.x, oy - hit.point.y, oz - hit.point.z).normalize()
            : hit.normal.clone();
          fractureBuildingAt(b, hit.point, hit.normal, forceDir, impulse, {
            pullToward: isPull,
          });
        }
      }
    }

    const r2 = radius * radius;
    const dStep = Math.max(0.016, dt || 0.016);
    for (let i = 0; i < _shards.length; i++) {
      const s = _shards[i];
      if (s.dead || !s.body || s.body.type !== CANNON.Body.DYNAMIC) continue;
      const bp = s.body.position;
      const dx = bp.x - ox, dy = bp.y - oy, dz = bp.z - oz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2 || d2 < 1e-4) continue;
      const d = Math.sqrt(d2);
      const fall = Math.max(0.2, 1 - d / Math.max(2, maxR || radius));
      const invD = 1 / d;
      s.body.wakeUp();
      if (isPull) {
        const pullV = (18 * fall) * dStep * 6;
        s.body.velocity.x -= dx * invD * pullV;
        s.body.velocity.y -= (dy * invD - 0.18) * pullV;
        s.body.velocity.z -= dz * invD * pullV;
      } else {
        const pushV = (14 * fall) / Math.sqrt(Math.max(4, s.mass) * 0.12);
        s.body.velocity.x += dx * invD * pushV * dStep * 8;
        s.body.velocity.y += (dy * invD * 0.5 + 0.45) * pushV * dStep * 8;
        s.body.velocity.z += dz * invD * pushV * dStep * 8;
        s.body.angularVelocity.x += (Math.random() - 0.5) * 3.5 * fall;
        s.body.angularVelocity.z += (Math.random() - 0.5) * 3.5 * fall;
      }
    }
  }

  // =========================================================================
  // 9. FRAGMENT MOMENTUM BLEED (ZERO SECONDARY COLLAPSE) + GRAVITY UPDATE
  // =========================================================================
  function _bleedShardOnBuildingContact(shard, now) {
    const body = shard.body;
    if (!body) return false;
    const parcels = getBuildingList();
    if (!parcels.length) return false;
    const bp = body.position;
    const pad = Math.max(0.35, shard.radius * 0.85);

    for (let i = 0; i < parcels.length; i++) {
      const b = parcels[i].building;
      if (!b) continue;
      const bRad = Math.hypot(b.w * 0.5, b.d * 0.5) + pad + 0.6;
      if (Math.abs(bp.x - b.x) > bRad || Math.abs(bp.z - b.z) > bRad) continue;

      const hit = _closestPointOnBuilding(b, bp.x, bp.y, bp.z);
      if (hit.dist <= pad) {
        const v = body.velocity;
        const n = hit.normal;
        const vn = v.x * n.x + v.y * n.y + v.z * n.z;

        if (hit.dist < pad) {
          bp.x = hit.point.x + n.x * (pad + 0.02);
          bp.y = hit.point.y + n.y * (pad + 0.02);
          bp.z = hit.point.z + n.z * (pad + 0.02);
        }

        // Inelastic momentum bleed — strictly absorbs energy, NEVER triggers secondary collapse
        if (vn < -0.25) {
          const tx = v.x - vn * n.x;
          const ty = v.y - vn * n.y;
          const tz = v.z - vn * n.z;
          const restitution = 0.14;
          const tangentBleed = 0.42;
          v.x = tx * tangentBleed - vn * restitution * n.x;
          v.y = ty * tangentBleed - vn * restitution * n.y;
          v.z = tz * tangentBleed - vn * restitution * n.z;

          body.angularVelocity.scale(0.50, body.angularVelocity);

          if (now - shard.lastBleedFxT > 0.25 && Math.abs(vn) > 3.5) {
            shard.lastBleedFxT = now;
            if (typeof fxDebris === 'function') fxDebris(hit.point.x, hit.point.y, hit.point.z, 0x6a6660, 4);
          }
        }
        return true;
      }
    }
    return false;
  }

  function updateVoronoiFracture(dt) {
    const now = _now();
    const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

    // Step logical gravitational settling of remaining fractured structures
    _stepStructuralGravity(stepDt);

    // Step dynamic Voronoi shards with continuous momentum bleed & inelastic contact
    const airDrag = Math.exp(-stepDt * 1.15);
    const spinDrag = Math.exp(-stepDt * 1.65);

    for (let i = _shards.length - 1; i >= 0; i--) {
      const s = _shards[i];
      if (s.dead || !s.body) { _shards.splice(i, 1); continue; }
      const body = s.body;
      const bp = body.position;
      const bq = body.quaternion;

      if (body.type === CANNON.Body.DYNAMIC) {
        body.velocity.x *= airDrag;
        body.velocity.z *= airDrag;
        if (body.velocity.y > 0) body.velocity.y *= Math.exp(-stepDt * 0.45);
        body.angularVelocity.scale(spinDrag, body.angularVelocity);

        _bleedShardOnBuildingContact(s, now);

        const floorY = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(bp.x, bp.z) : 0) + s.halfExtents.y * 0.72;
        if (bp.y <= floorY) {
          bp.y = floorY;
          if (body.velocity.y < 0) body.velocity.y = -body.velocity.y * 0.16;
          body.velocity.x *= 0.72;
          body.velocity.z *= 0.72;
          body.angularVelocity.scale(0.76, body.angularVelocity);
        }
      }

      if (bp.y < -120) {
        _removeShardAt(i);
        continue;
      }

      // Transform Validation Pass: NaN / Infinity Guard
      if (!Number.isFinite(bp.x) || !Number.isFinite(bp.y) || !Number.isFinite(bp.z) ||
          !Number.isFinite(bq.x) || !Number.isFinite(bq.y) || !Number.isFinite(bq.z) || !Number.isFinite(bq.w) ||
          (bq.x === 0 && bq.y === 0 && bq.z === 0 && bq.w === 0)) {
        if (s._lastValidPos && s._lastValidQuat) {
          bp.set(s._lastValidPos.x, s._lastValidPos.y, s._lastValidPos.z);
          bq.set(s._lastValidQuat.x, s._lastValidQuat.y, s._lastValidQuat.z, s._lastValidQuat.w);
          s.mesh.position.copy(s._lastValidPos);
          s.mesh.quaternion.copy(s._lastValidQuat);
        }
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        continue;
      }
      if (!s._lastValidPos) s._lastValidPos = new THREE.Vector3();
      if (!s._lastValidQuat) s._lastValidQuat = new THREE.Quaternion();
      s._lastValidPos.set(bp.x, bp.y, bp.z);
      s._lastValidQuat.set(bq.x, bq.y, bq.z, bq.w);

      s.mesh.position.set(bp.x, bp.y, bp.z);
      s.mesh.quaternion.set(bq.x, bq.y, bq.z, bq.w);
    }
  }

  function shardHitMeshes() {
    const out = [];
    for (let i = 0; i < _shards.length; i++) {
      if (!_shards[i].dead && _shards[i].mesh) out.push(_shards[i].mesh);
    }
    return out;
  }

  function resetVoronoiFracture() {
    // Restore BOTH carved exterior facade triangle indices AND gravitationally settled vertices
    _buildingDamage.forEach((dmg) => {
      if (dmg.origIdxSlices) {
        for (let s = 0; s < dmg.origIdxSlices.length; s++) {
          const sl = dmg.origIdxSlices[s];
          const idxAttr = sl.mesh && sl.mesh.geometry && sl.mesh.geometry.index;
          if (!idxAttr) continue;
          const arr = idxAttr.array;
          const orig = sl.orig;
          for (let k = 0; k < orig.length; k++) arr[sl.startIdx + k] = orig[k];
          idxAttr.needsUpdate = true;
        }
      }
      if (dmg.origSlices) {
        for (let s = 0; s < dmg.origSlices.length; s++) {
          const sl = dmg.origSlices[s];
          const posAttr = sl.mesh && sl.mesh.geometry && sl.mesh.geometry.attributes && sl.mesh.geometry.attributes.position;
          if (!posAttr) continue;
          const arr = posAttr.array;
          const orig = sl.orig;
          const base = sl.startV * 3;
          for (let k = 0; k < orig.length; k++) arr[base + k] = orig[k];
          posAttr.needsUpdate = true;
        }
      }
      if (dmg.building && dmg.building._colliderBody && dmg.building._colliderBaseY !== undefined) {
        dmg.building._colliderBody.position.y = dmg.building._colliderBaseY;
      }
    });

    for (let i = _shards.length - 1; i >= 0; i--) _removeShardAt(i);
    _shards.length = 0;
    for (let i = 0; i < _craters.length; i++) _disposeGroup(_craters[i].group);
    _craters.length = 0;
    _buildingDamage.clear();
    if (_fxGroup && _fxGroup.parent) _fxGroup.parent.remove(_fxGroup);
    _fxGroup = null;
  }

  function clearBuildingDamage(buildingId, opts) {
    if (buildingId === undefined || buildingId === null) return 0;
    let removed = 0;
    for (let i = _craters.length - 1; i >= 0; i--) {
      const cr = _craters[i];
      if (cr && cr.buildingId === buildingId) {
        _disposeGroup(cr.group);
        _craters.splice(i, 1);
        removed++;
      }
    }
    const dmg = _buildingDamage.get(buildingId);
    if (dmg) {
      if (Array.isArray(dmg.craters)) {
        for (let i = 0; i < dmg.craters.length; i++) {
          const cr = dmg.craters[i];
          if (cr && cr.group) _disposeGroup(cr.group);
        }
        dmg.craters.length = 0;
      }
      if (opts && opts.removeCollider && dmg.building && dmg.building._colliderBody &&
          typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(dmg.building._colliderBody); } catch (_) {}
        dmg.building._colliderBody = null;
      }
      _buildingDamage.delete(buildingId);
    }
    return removed;
  }

  const api = {
    computeVoronoiFractureCells,
    buildVoronoiShardGeometry,
    computeFacadeBasis,
    raycastBuildings,
    fractureBuildingAt,
    applyRadialForce,
    clearBuildingDamage,
    update: updateVoronoiFracture,
    reset: resetVoronoiFracture,
    shardHitMeshes,
    getShards: () => _shards,
    getCraters: () => _craters,
    getDeepVoids: () => _craters,
    getDamageMap: () => _buildingDamage,
    PROPAGATE_SECONDARY_FRACTURE,
    MAX_ACTIVE_SHARDS,
    MAX_ACTIVE_CRATERS,
  };

  global.VORONOI_FRACTURE = api;
  global.updateVoronoiFracture = updateVoronoiFracture;
  global.resetVoronoiFracture = resetVoronoiFracture;
  if (typeof globalThis !== 'undefined') {
    globalThis.VORONOI_FRACTURE = api;
    globalThis.updateVoronoiFracture = updateVoronoiFracture;
    globalThis.resetVoronoiFracture = resetVoronoiFracture;
  }
})(typeof window !== 'undefined' ? window : globalThis);

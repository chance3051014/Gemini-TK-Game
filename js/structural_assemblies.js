// ============================================================
// structural_assemblies.js — Modular Physics-Driven Building Engine
// ============================================================
// Replaces static single-shell buildings with genuine modular structural
// assemblies composed of distinct, separate rigid-body components:
//   - Load-bearing perimeter & interior reinforced concrete columns
//   - Subdivided reinforced concrete floor slabs & roof slabs
//   - Sculpted 3D perforated exterior wall panels (with recessed glazing)
//   - Embedded internal skeletons of rusted steel rebar rods inside every
//     concrete column, slab, and wall panel
//   - Explicit structural support joint graph (foundation, column-to-slab,
//     wall-to-slab, slab-to-column, column-continuity) keeping buildings
//     upright until lower load-bearing supports are damaged or removed
//   - Physical block-tower failure solver: removing or damaging lower columns
//     and walls breaks overstressed joints, triggering asymmetric overturning
//     tilt, progressive floor-by-floor pancaking, and full Cannon.js rigid-body
//     collapse under gravity.

(function initStructuralAssemblies(global) {
  'use strict';

  const MAX_DYNAMIC_BODIES = 110;   // caps active loose collapsed building panels/columns/slabs
  const MAX_FRACTURED_DEBRIS = 48;  // caps active fractured concrete rubble chunks
  const RUBBLE_FADE_DUR = 1.0;      // smooth shrink/fade duration (s) before despawn
  const RUBBLE_MAX_AGE = 36.0;      // settled loose rubble auto-cleanup age when excess builds up

  // Physics settling & damping constants for jitter-free collapsed piles
  const COMP_SLEEP_SPEED = 0.16;
  const DEBRIS_SLEEP_SPEED = 0.18;
  const SETTLE_SLEEP_TIME = 0.55;
  const TK_THROW_WINDOW_SEC = 3.2;

  const _assemblies = [];           // per-building modular structural assembly
  const _assemblyById = new Map();  // buildingId -> assembly
  const _dynamicComps = [];         // currently active dynamic Cannon.js structural components
  const _fadingComps = [];          // settled excess components smoothly shrinking out before despawn
  const _pendingCollapses = [];     // staggered pancake release entries { comp, releaseAt, vel, angVel }
  const _pendingImpacts = [];       // Cannon.js collide events queued for safe post-step shattering
  const _jointRebarStubs = [];      // kept empty (legacy decorative rebar stubs removed)
  const _rebarPickables = [];       // kept empty (legacy decorative rebar pickables removed)
  const _debrisPickables = [];      // TK-grabbable fractured concrete debris records (kind: 'struct_debris')
  const _fadingDebris = [];         // excess old fractured debris chunks smoothly shrinking/sinking out
  const _compoundChunks = [];       // active compound upper-story collapse Cannon.js bodies
  const _pendingCompoundCollapses = []; // groaned/telegraphed upper-story compound collapse schedules
  const _pendingCompoundSplits = []; // queued compound-body impact splits executed safely post-step
  const _shardExtMatCache = new Map(); // cached per-style/color exterior cladding materials (zero churn)

  let _pools = null;                // 5 GPU-InstancedMesh pools for all modular city buildings
  let _dynRoot = null;              // root group for dynamic fractured concrete debris
  let _debrisMat = null;
  let _fractureKits = null;         // pre-baked normalized kits: { wall_panel, slab, column }
  let _compSeq = 1;
  let _jointSeq = 1;
  let _debrisSeq = 1;
  let _compoundSeq = 1;
  let _simTime = 0;                 // pause-safe accumulated simulation clock (s)

  // Reusable scratch math objects (zero per-frame GC)
  const _m4 = new THREE.Matrix4();
  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3();
  const _col = new THREE.Color();
  const _vA = new THREE.Vector3();
  const _vB = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0);

  function _now() {
    return _simTime;
  }

  function _evictBuildingSpatial(asm) {
    if (!asm || asm._spatialEvicted) return;
    asm._spatialEvicted = true;
    if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.spatial &&
        typeof MASTER_PLANNER.spatial.remove === 'function') {
      const id = asm.buildingId || (asm.building && asm.building.id);
      if (id) MASTER_PLANNER.spatial.remove(id);
    }
  }

  function _clearVoronoiForAssembly(asm) {
    if (!asm) return;
    const id = asm.buildingId || (asm.building && asm.building.id);
    if (id !== undefined && id !== null &&
        typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE &&
        typeof VORONOI_FRACTURE.clearBuildingDamage === 'function') {
      VORONOI_FRACTURE.clearBuildingDamage(id, { removeCollider: true });
    }
  }

  function _hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  function _isFiniteCoord(n) {
    return typeof n === 'number' && Number.isFinite(n);
  }

  function _ensureDynRoot() {
    if (_dynRoot && _dynRoot.parent) return _dynRoot;
    if (typeof scene === 'undefined' || !scene) return null;
    _dynRoot = new THREE.Group();
    _dynRoot.name = 'STRUCTURAL_JOINTS_FX_ROOT';
    scene.add(_dynRoot);
    return _dynRoot;
  }

  // =========================================================================
  // 1. PROCEDURAL OUTWARD-WOUND GEOMETRIES (100% FrontSide, ZERO INVERTED FACES)
  // =========================================================================
  function _createGeoBuilder() {
    return { pos: [], nrm: [], uv: [], idx: [], vCount: 0 };
  }

  function _pushUnitBox(b, cx, cy, cz, w, h, d, uvScale) {
    const hx = w * 0.5, hy = h * 0.5, hz = d * 0.5;
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    const sc = uvScale || 1.0;

    const addFace = (pts, nx, ny, nz, uLen, vLen) => {
      const base = b.vCount;
      const uvs = [[0, 0], [uLen * sc, 0], [uLen * sc, vLen * sc], [0, vLen * sc]];
      for (let i = 0; i < 4; i++) {
        b.pos.push(pts[i][0], pts[i][1], pts[i][2]);
        b.nrm.push(nx, ny, nz);
        b.uv.push(uvs[i][0], uvs[i][1]);
      }
      b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      b.vCount += 4;
    };

    // Strict outward CCW winding for all 6 faces
    addFace([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],  1,  0,  0, d, h); // +X
    addFace([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], -1,  0,  0, d, h); // -X
    addFace([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],  0,  0,  1, w, h); // +Z
    addFace([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],  0,  0, -1, w, h); // -Z
    addFace([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]],  0,  1,  0, w, d); // +Y
    addFace([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],  0, -1,  0, w, d); // -Y
  }

  function _finalizeGeo(b) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.setIndex(b.idx);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  // Unit reinforced concrete column geometry (1x1x1 scaled per instance) with subtle chamfered concrete cap bands
  function _buildColumnGeometry() {
    const b = _createGeoBuilder();
    _pushUnitBox(b, 0, 0, 0, 1.0, 1.0, 1.0, 1.0);
    // Top & bottom haunch capital collars (structural drop-panel seat)
    _pushUnitBox(b, 0,  0.46, 0, 1.08, 0.08, 1.08, 1.0);
    _pushUnitBox(b, 0, -0.46, 0, 1.08, 0.08, 1.08, 1.0);
    return _finalizeGeo(b);
  }

  // Unit reinforced concrete floor slab bay geometry (1x1x1 scaled per instance) with recessed structural soffit edge
  function _buildSlabGeometry() {
    const b = _createGeoBuilder();
    _pushUnitBox(b, 0, 0, 0, 1.0, 1.0, 1.0, 1.0);
    return _finalizeGeo(b);
  }

  // Unit sculpted 3D perforated exterior facade wall panel (width=1, height=1, depth=1; +Z is exterior face)
  // Built from 4 perimeter masonry frame members around a true 3D recessed window embrasure + projecting stone sill & lintel!
  // 100% solid outward-wound boxes (FrontSide backface-cull safe — zero open backfaces, visible from both street and interior!)
  function _buildSculptedWallPanelGeometry() {
    const b = _createGeoBuilder();
    // Window opening in normalized [-0.5..+0.5] X and Y:
    // x in [-0.30, +0.30] (width 0.60), y in [-0.20, +0.32] (height 0.52)
    // Lower spandrel (full thickness 1.0)
    _pushUnitBox(b, 0, -0.35, 0, 1.0, 0.30, 1.0, 1.0);
    // Upper lintel header (full thickness 1.0)
    _pushUnitBox(b, 0,  0.41, 0, 1.0, 0.18, 1.0, 1.0);
    // Left jamb pier
    _pushUnitBox(b, -0.40, 0.06, 0, 0.20, 0.52, 1.0, 1.0);
    // Right jamb pier
    _pushUnitBox(b,  0.40, 0.06, 0, 0.20, 0.52, 1.0, 1.0);
    // Projecting weathered stone sill & lintel trim on exterior (+Z) face
    _pushUnitBox(b, 0, -0.21, 0.54, 0.68, 0.06, 0.24, 1.0);
    _pushUnitBox(b, 0,  0.34, 0.53, 0.68, 0.06, 0.20, 1.0);
    return _finalizeGeo(b);
  }

  // Unit recessed glazing + oxidized mullion crossbars inset inside the sculpted wall panel's embrasure
  function _buildWallGlazingGeometry() {
    const b = _createGeoBuilder();
    // Sealed solid recessed window pane (visible from exterior & interior without backface holes)
    _pushUnitBox(b, 0, 0.06, -0.08, 0.61, 0.53, 0.12, 1.0);
    return _finalizeGeo(b);
  }

  // Matte weathered fractured concrete material for spawned structural debris chunks (strict FrontSide)
  function _getFracturedDebrisMaterial() {
    if (_debrisMat) return _debrisMat;
    let roughMap = null;
    if (typeof MASTER_PLANNER_BUILDER !== 'undefined' && MASTER_PLANNER_BUILDER && MASTER_PLANNER_BUILDER.getRoughnessMap) {
      roughMap = MASTER_PLANNER_BUILDER.getRoughnessMap('concreteRough');
    }
    _debrisMat = new THREE.MeshStandardMaterial({
      roughnessMap: roughMap,
      color: 0x76726a,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.18,
      flatShading: true,
      side: THREE.FrontSide,
    });
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
      _debrisMat.userData.pbrEnvScale = 0.18 / 0.73;
      MAT_PIPELINE_SYNC_MATS.add(_debrisMat);
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }
    return _debrisMat;
  }

  // =========================================================================
  // 1B. PRE-BAKED ROLE-MATCHED VORONOI FRACTURE KITS (ZERO RUNTIME TRIANGULATION)
  // =========================================================================
  function _clipHalfPlane2D(poly, mx, my, nx, ny) {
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
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-5) clean.push(p);
    }
    return clean;
  }

  function _polyInfo2D(poly) {
    let area2 = 0, cx = 0, cy = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const cross = a[0] * b[1] - b[0] * a[1];
      area2 += cross;
      cx += (a[0] + b[0]) * cross;
      cy += (a[1] + b[1]) * cross;
    }
    const area = Math.abs(area2) * 0.5;
    if (area < 1e-5) return { area: 0, cx: 0, cy: 0 };
    const inv = 1 / (3 * area2);
    return { area, cx: cx * inv, cy: cy * inv };
  }

  function _clipUnitSquareVoronoi(seeds) {
    const unitSq = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    const cells = [];
    for (let i = 0; i < seeds.length; i++) {
      let poly = unitSq;
      const si = seeds[i];
      for (let j = 0; j < seeds.length; j++) {
        if (i === j) continue;
        const sj = seeds[j];
        const nx = si[0] - sj[0];
        const ny = si[1] - sj[1];
        if (nx * nx + ny * ny < 1e-6) continue;
        poly = _clipHalfPlane2D(poly, (si[0] + sj[0]) * 0.5, (si[1] + sj[1]) * 0.5, nx, ny);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;
      const info = _polyInfo2D(poly);
      if (info.area < 0.04) continue;
      cells.push({ poly, cx: info.cx, cy: info.cy, area: info.area });
    }
    return cells;
  }

  function _kitRand(seed) {
    let s = (seed >>> 0) || 1;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function _pushOutwardTri(pos, nrm, uv, a, b, c, uva, uvb, uvc) {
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

  function _buildSingleVoronoiCellGeo(cell, seed, rotateToXZ) {
    const vf = (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE &&
                typeof VORONOI_FRACTURE.buildVoronoiShardGeometry === 'function')
      ? VORONOI_FRACTURE : null;
    const poly = cell.poly;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let p = 0; p < poly.length; p++) {
      const lx = poly[p][0] - cell.cx;
      const ly = poly[p][1] - cell.cy;
      if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
    }

    let geo;
    if (vf) {
      // Scale 2x so cell area >= 0.30 and buildVoronoiShardGeometry always bakes bent hex rebar stubs
      const cell2x = {
        poly: poly.map((pt) => [pt[0] * 2.0, pt[1] * 2.0]),
        cx: cell.cx * 2.0,
        cy: cell.cy * 2.0,
        area: cell.area * 4.0,
      };
      const rand = _kitRand(seed);
      const built = vf.buildVoronoiShardGeometry(cell2x, 0.55, rand, 0.5);
      geo = built.geo;
      // Normalize back into unit [-0.5, 0.5]^3 (rebar stubs extend slightly past cleavage edges)
      const pAttr = geo.attributes.position;
      const zScale = 1.0 / 0.55;
      for (let vi = 0; vi < pAttr.count; vi++) {
        pAttr.setXYZ(vi, pAttr.getX(vi) * 0.5, pAttr.getY(vi) * 0.5, pAttr.getZ(vi) * zScale);
      }
      pAttr.needsUpdate = true;
      if (rotateToXZ) geo.rotateX(-Math.PI * 0.5);
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    } else {
      // Pure-JS fallback prism matching exact Voronoi cell polygon if voronoi_fracture.js is absent
      const pos = [], nrm = [], uv = [];
      const g0Start = 0;
      const fc = [0, 0, 0.5];
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        _pushOutwardTri(pos, nrm, uv, fc, [a[0] - cell.cx, a[1] - cell.cy, 0.5], [b[0] - cell.cx, b[1] - cell.cy, 0.5], [0.5, 0.5], [0, 0], [1, 0]);
      }
      const g0Count = pos.length / 3 - g0Start;
      const g1Start = pos.length / 3;
      const bc = [0, 0, -0.5];
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        const ax = a[0] - cell.cx, ay = a[1] - cell.cy;
        const bx = b[0] - cell.cx, by = b[1] - cell.cy;
        _pushOutwardTri(pos, nrm, uv, [ax, ay, 0.5], [ax, ay, -0.5], [bx, by, -0.5], [0, 0], [0, 1], [1, 1]);
        _pushOutwardTri(pos, nrm, uv, [ax, ay, 0.5], [bx, by, -0.5], [bx, by, 0.5], [0, 0], [1, 1], [1, 0]);
        _pushOutwardTri(pos, nrm, uv, bc, [bx, by, -0.5], [ax, ay, -0.5], [0.5, 0.5], [1, 1], [0, 0]);
      }
      const g1Count = pos.length / 3 - g1Start;
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.addGroup(g0Start, g0Count, 0);
      geo.addGroup(g1Start, g1Count, 1);
      if (rotateToXZ) geo.rotateX(-Math.PI * 0.5);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }

    const hX = Math.max(0.10, (maxX - minX) * 0.5);
    const hY = Math.max(0.10, (maxY - minY) * 0.5);
    return {
      geo,
      offset: rotateToXZ ? { x: cell.cx, y: 0, z: -cell.cy } : { x: cell.cx, y: cell.cy, z: 0 },
      normHalf: rotateToXZ ? { x: hX, y: 0.5, z: hY } : { x: hX, y: hY, z: 0.5 },
      massFrac: Math.max(0.12, cell.area),
    };
  }

  function _buildVoronoiKitFromSeeds(seeds, seedBase, rotateToXZ) {
    const cells = _clipUnitSquareVoronoi(seeds);
    const pieces = [];
    for (let i = 0; i < cells.length; i++) {
      pieces.push(_buildSingleVoronoiCellGeo(cells[i], seedBase + i * 977, rotateToXZ));
    }
    return pieces;
  }

  function _buildColumnFractureKit() {
    const pushHex = (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE &&
                     typeof VORONOI_FRACTURE.pushHexRod === 'function')
      ? VORONOI_FRACTURE.pushHexRod : null;
    // 3 diagonally sheared stacked prism sections partitioning y in [-0.5, 0.5]
    const sections = [
      { y0: -0.50, y1: -0.14, sx0: 0,    sz0: 0,     sx1:  0.22, sz1: -0.12, rebarUp: true,  rebarDn: false },
      { y0: -0.14, y1:  0.18, sx0: 0.22, sz0: -0.12, sx1: -0.18, sz1:  0.20, rebarUp: true,  rebarDn: true  },
      { y0:  0.18, y1:  0.50, sx0: -0.18, sz0: 0.20, sx1:  0,    sz1:  0,    rebarUp: false, rebarDn: true  },
    ];
    const corners = [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]];
    const rebarXZ = [[-0.22, -0.22], [0.22, -0.22], [0.22, 0.22], [-0.22, 0.22]];
    const pieces = [];

    for (let si = 0; si < sections.length; si++) {
      const s = sections[si];
      const cy = (s.y0 + s.y1) * 0.5;
      const h = s.y1 - s.y0;
      const bPts = [];
      const tPts = [];
      for (let c = 0; c < 4; c++) {
        const cx = corners[c][0], cz = corners[c][1];
        bPts.push([cx, s.y0 + s.sx0 * cx + s.sz0 * cz - cy, cz]);
        tPts.push([cx, s.y1 + s.sx1 * cx + s.sz1 * cz - cy, cz]);
      }
      const pos = [], nrm = [], uv = [];
      // Group 0: 4 exterior concrete vertical faces (strict outward CCW)
      const g0Start = 0;
      for (let c = 0; c < 4; c++) {
        const nc = (c + 1) % 4;
        _pushOutwardTri(pos, nrm, uv, bPts[c], bPts[nc], tPts[nc], [0, 0], [1, 0], [1, h]);
        _pushOutwardTri(pos, nrm, uv, bPts[c], tPts[nc], tPts[c], [0, 0], [1, h], [0, h]);
      }
      const g0Count = pos.length / 3 - g0Start;

      // Group 1: slanted cleavage top & bottom caps
      const g1Start = pos.length / 3;
      _pushOutwardTri(pos, nrm, uv, tPts[0], tPts[1], tPts[2], [0, 1], [1, 1], [1, 0]);
      _pushOutwardTri(pos, nrm, uv, tPts[0], tPts[2], tPts[3], [0, 1], [1, 0], [0, 0]);
      _pushOutwardTri(pos, nrm, uv, bPts[0], bPts[2], bPts[1], [0, 1], [1, 0], [1, 1]);
      _pushOutwardTri(pos, nrm, uv, bPts[0], bPts[3], bPts[2], [0, 1], [0, 0], [1, 0]);
      const g1Count = pos.length / 3 - g1Start;

      // Group 2: protruding axial steel rebar rods extending from sheared cleavage planes
      const g2Start = pos.length / 3;
      if (pushHex) {
        for (let r = 0; r < rebarXZ.length; r++) {
          const rx = rebarXZ[r][0], rz = rebarXZ[r][1];
          const yBot = s.y0 + s.sx0 * rx + s.sz0 * rz - cy;
          const yTop = s.y1 + s.sx1 * rx + s.sz1 * rz - cy;
          if (s.rebarUp) {
            pushHex(pos, nrm, uv, [rx, yTop - 0.04, rz], [rx + (r & 1 ? 0.06 : -0.05), yTop + 0.14 + (r % 2) * 0.05, rz + 0.04], 0.036);
          }
          if (s.rebarDn) {
            pushHex(pos, nrm, uv, [rx, yBot + 0.04, rz], [rx - (r & 1 ? 0.05 : -0.06), yBot - 0.14 - ((r + 1) % 2) * 0.05, rz - 0.04], 0.036);
          }
        }
      }
      const g2Count = pos.length / 3 - g2Start;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.addGroup(g0Start, g0Count, 0);
      geo.addGroup(g1Start, g1Count, 1);
      if (g2Count > 0) geo.addGroup(g2Start, g2Count, 2);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();

      pieces.push({
        geo,
        offset: { x: 0, y: cy, z: 0 },
        normHalf: { x: 0.5, y: h * 0.5, z: 0.5 },
        massFrac: h,
      });
    }
    return pieces;
  }

  function _ensureFractureKits() {
    if (_fractureKits) return _fractureKits;
    _fractureKits = {
      wall_panel: _buildVoronoiKitFromSeeds([[-0.24, 0.22], [0.25, 0.24], [-0.22, -0.25], [0.24, -0.22]], 4101, false),
      slab:       _buildVoronoiKitFromSeeds([[-0.26, 0.20], [0.22, 0.26], [-0.20, -0.26], [0.26, -0.20]], 7331, true),
      column:     _buildColumnFractureKit(),
    };
    return _fractureKits;
  }

  function _getShardMaterialsForComp(comp) {
    const key = (comp.poolKey || 'concrete') + '_' + ((comp.colorHex || 0x76726a) & 0xffffff);
    let arr = _shardExtMatCache.get(key);
    if (arr) return arr;

    let extMat;
    if (_pools && _pools[comp.poolKey] && _pools[comp.poolKey].material &&
        typeof _pools[comp.poolKey].material.clone === 'function') {
      extMat = _pools[comp.poolKey].material.clone();
      if (extMat.color && typeof comp.colorHex === 'number') extMat.color.setHex(comp.colorHex);
      extMat.vertexColors = false;
      extMat.side = THREE.FrontSide;
      if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS && extMat.isMeshStandardMaterial) {
        if (!extMat.userData) extMat.userData = {};
        if (extMat.userData.pbrEnvScale == null) {
          extMat.userData.pbrEnvScale = (extMat.envMapIntensity != null ? extMat.envMapIntensity : 0.35) / 0.73;
        }
        MAT_PIPELINE_SYNC_MATS.add(extMat);
        if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
      }
    } else {
      extMat = _getFracturedDebrisMaterial();
    }

    const vf = (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE) ? VORONOI_FRACTURE : null;
    const coreMat = (vf && vf.getFractureCoreMaterial) ? vf.getFractureCoreMaterial() : _getFracturedDebrisMaterial();
    const rebarMat = (vf && vf.getRebarMaterial) ? vf.getRebarMaterial() : _getFracturedDebrisMaterial();
    arr = [extMat, coreMat, rebarMat];
    _shardExtMatCache.set(key, arr);
    return arr;
  }

  // =========================================================================
  // 2. MODULAR BUILDING ASSEMBLY BLUEPRINT & INSTANCED POOL INSTANTIATION
  // =========================================================================
  function _assignStyle(b, idx) {
    const h = _hash(idx * 97 + Math.round(b.x * 3) + Math.round(b.z * 7));
    let style = 'prewar_limestone';
    if (b.zone === 'civic_core') {
      style = h < 0.50 ? 'prewar_limestone' : (h < 0.82 ? 'brutalist_tower' : 'brick_loft');
    } else if (b.zone === 'transit_corridor') {
      style = h < 0.50 ? 'brick_loft' : (h < 0.80 ? 'prewar_limestone' : 'brutalist_tower');
    } else if (b.zone === 'mixed_midrise') {
      style = h < 0.52 ? 'brick_loft' : (h < 0.85 ? 'urban_brownstone' : 'prewar_limestone');
    } else {
      style = h < 0.65 ? 'urban_brownstone' : 'brick_loft';
    }

    const palettes = {
      prewar_limestone: [
        { wall: 0xa69e90, col: 0x867e72, slab: 0x79736b },
        { wall: 0x99958d, col: 0x78746d, slab: 0x6c6862 },
        { wall: 0xb0a594, col: 0x8e8475, slab: 0x7e766b },
      ],
      brick_loft: [
        { wall: 0x965746, col: 0x6a6660, slab: 0x68645e },
        { wall: 0x824c3f, col: 0x5f5c57, slab: 0x5e5b56 },
        { wall: 0x9e7052, col: 0x6f6a63, slab: 0x6b6660 },
      ],
      brutalist_tower: [
        { wall: 0x868a8d, col: 0x666a6e, slab: 0x5d6166 },
        { wall: 0x7a7f83, col: 0x5d6166, slab: 0x55595e },
      ],
      urban_brownstone: [
        { wall: 0x85604f, col: 0x6a5549, slab: 0x64554b },
        { wall: 0x957058, col: 0x745f51, slab: 0x6d5c50 },
        { wall: 0x7a6053, col: 0x625248, slab: 0x5d5047 },
      ],
    };
    const list = palettes[style];
    const pal = list[Math.floor(_hash(idx * 43 + 11) * list.length)];
    b.archStyle = style;
    b.baseColor = pal.wall;
    b.trimColor = pal.slab;
    b.accentColor = pal.col;
    return { style, pal };
  }

  function _localToWorld(b, gy, lx, ly, lz, out) {
    const c = Math.cos(b.ry || 0);
    const s = Math.sin(b.ry || 0);
    out.set(
      b.x + lx * c + lz * s,
      gy + ly,
      b.z - lx * s + lz * c
    );
    return out;
  }

  function _planBuildingAssembly(b, idx, elev) {
    const gy = elev.center;
    const skirtOffset = Math.min(-0.20, elev.min - elev.center - 0.12);
    b._gy = gy;

    const bw = b.w;
    const bd = b.d;
    const gh = b.groundHeight || 4.0;
    const fh = b.floorHeight || 3.3;
    const floors = Math.max(2, b.floors || 4);
    const { style, pal } = _assignStyle(b, idx);
    const useBrickPool = (style === 'brick_loft' || style === 'urban_brownstone');

    // Structural column grid: perimeter + guaranteed interior concrete columns
    const colNX = bw >= 14.5 ? 4 : (bw >= 9.0 ? 3 : 2);
    const colNZ = bd >= 14.5 ? 4 : (bd >= 9.0 ? 3 : 2);
    const colWBase = 0.60;
    const colInset = colWBase * 0.5 + 0.04;

    const xs = [];
    for (let ix = 0; ix < colNX; ix++) {
      xs.push((-bw * 0.5 + colInset) + (ix / (colNX - 1)) * (bw - colInset * 2));
    }
    const zs = [];
    for (let iz = 0; iz < colNZ; iz++) {
      zs.push((-bd * 0.5 + colInset) + (iz / (colNZ - 1)) * (bd - colInset * 2));
    }

    // Determine exact column grid coords (perimeter + interior)
    const colSlots = [];
    for (let ix = 0; ix < colNX; ix++) {
      for (let iz = 0; iz < colNZ; iz++) {
        const isPerim = (ix === 0 || ix === colNX - 1 || iz === 0 || iz === colNZ - 1);
        colSlots.push({
          gx: ix, gz: iz,
          lx: xs[ix], lz: zs[iz],
          role: isPerim ? 'column_perimeter' : 'column_interior',
        });
      }
    }
    // Guarantee every smaller building (colNX===2 or colNZ===2) STILL has interior concrete columns!
    const hasInterior = colSlots.some(cs => cs.role === 'column_interior');
    if (!hasInterior) {
      if (bd > bw + 2.5 && bd >= 9.5) {
        colSlots.push({ gx: 10, gz: 10, lx: 0, lz: -bd * 0.19, role: 'column_interior' });
        colSlots.push({ gx: 10, gz: 11, lx: 0, lz:  bd * 0.19, role: 'column_interior' });
      } else if (bw > bd + 2.5 && bw >= 9.5) {
        colSlots.push({ gx: 10, gz: 10, lx: -bw * 0.19, lz: 0, role: 'column_interior' });
        colSlots.push({ gx: 11, gz: 10, lx:  bw * 0.19, lz: 0, role: 'column_interior' });
      } else {
        colSlots.push({ gx: 10, gz: 10, lx: 0, lz: 0, role: 'column_interior' });
      }
    }

    // Floor slab bay grid (1x1, 2x1, 1x2, or 2x2 independent structural slab bays per story)
    const slabNX = bw >= 10.5 ? 2 : 1;
    const slabNZ = bd >= 10.5 ? 2 : 1;
    const slabGap = 0.04;
    const slabBayW = (bw - slabGap * (slabNX - 1)) / slabNX;
    const slabBayD = (bd - slabGap * (slabNZ - 1)) / slabNZ;

    const components = [];
    const floorBuckets = [];
    const slabT = 0.34;
    const wallT = 0.30;
    const bQuat = new THREE.Quaternion().setFromAxisAngle(_up, b.ry || 0);

    // Helper to create one modular rigid-body component descriptor
    const _planPos = new THREE.Vector3();
    const _planQuat = new THREE.Quaternion();
    const _planYawQ = new THREE.Quaternion();
    const addComp = (opts) => {
      _localToWorld(b, gy, opts.lx, opts.ly, opts.lz, _planPos);
      _planQuat.copy(bQuat);
      if (opts.localYaw) {
        _planYawQ.setFromAxisAngle(_up, opts.localYaw);
        _planQuat.multiply(_planYawQ);
      }
      const comp = {
        id: 'SC_' + (_compSeq++),
        buildingId: b.id,
        assembly: null, // bound right after creation
        floor: opts.floor,
        role: opts.role, // 'column_perimeter' | 'column_interior' | 'slab' | 'roof_slab' | 'wall_panel'
        gx: opts.gx !== undefined ? opts.gx : -1,
        gz: opts.gz !== undefined ? opts.gz : -1,
        lx: opts.lx, ly: opts.ly, lz: opts.lz,
        localYaw: opts.localYaw || 0,
        dims: { x: opts.dx, y: opts.dy, z: opts.dz },
        halfExtents: { x: opts.dx * 0.5, y: opts.dy * 0.5, z: opts.dz * 0.5 },
        initPos: _planPos.clone(),
        initQuat: _planQuat.clone(),
        pos: _planPos.clone(),
        quat: _planQuat.clone(),
        _lastValidPos: _planPos.clone(),
        _lastValidQuat: _planQuat.clone(),
        _lastValidDims: { x: opts.dx, y: opts.dy, z: opts.dz },
        colorHex: opts.colorHex,
        shade: opts.shade !== undefined ? opts.shade : 1.0,
        poolKey: opts.poolKey,
        instIdx: -1,
        glazeIdx: -1,
        hp: opts.maxHp,
        maxHp: opts.maxHp,
        mass: opts.mass,
        seizeMass: opts.seizeMass || opts.mass,
        stressThreshold: opts.stressThreshold || (
          opts.role === 'wall_panel' ? 9.5 :
          opts.role === 'column_perimeter' ? 14.5 :
          opts.role === 'column_interior' ? 15.5 : 22.0
        ),
        loadWeight: opts.loadWeight || 0,
        tkGrabbable: true,
        tkTag: opts.role,
        state: 'supported', // 'supported' | 'dynamic' | 'held' | 'broken'
        shattered: false,
        settleTime: 0,
        body: null,
        jointsBelow: [],
        jointsAbove: [],
        lastHitT: -10,
      };
      components.push(comp);
      floorBuckets[opts.floor].all.push(comp);
      if (opts.role === 'column_perimeter' || opts.role === 'column_interior') {
        floorBuckets[opts.floor].columns.push(comp);
      } else if (opts.role === 'wall_panel') {
        floorBuckets[opts.floor].walls.push(comp);
      } else {
        floorBuckets[opts.floor].slabs.push(comp);
      }
      return comp;
    };

    let roofY = 0;
    for (let fl = 0; fl < floors; fl++) {
      floorBuckets.push({ floor: fl, all: [], columns: [], walls: [], slabs: [], origLoadCap: 0, collapsed: false });

      const yBot = (fl === 0) ? skirtOffset : (gh + (fl - 1) * fh);
      const yTop = (fl === 0) ? gh : (gh + fl * fh);
      roofY = yTop;

      const storyH = yTop - yBot;
      const colH = Math.max(1.2, storyH - slabT - 0.02);
      const colCenterY = yBot + 0.01 + colH * 0.5;
      const slabCenterY = yTop - slabT * 0.5;
      const colW = (fl === 0) ? 0.62 : 0.54;
      const floorShade = 0.84 + 0.16 * (fl / Math.max(1, floors - 1));

      // A. Load-Bearing Perimeter & Interior Concrete Columns
      for (let ci = 0; ci < colSlots.length; ci++) {
        const cs = colSlots[ci];
        const isPerim = cs.role === 'column_perimeter';
        const cw = isPerim ? colW : (colW * 0.92);
        addComp({
          floor: fl,
          role: cs.role,
          gx: cs.gx, gz: cs.gz,
          lx: cs.lx, ly: colCenterY, lz: cs.lz,
          dx: cw, dy: colH, dz: cw,
          colorHex: pal.col,
          shade: isPerim ? floorShade : floorShade * 0.82,
          poolKey: 'columns',
          maxHp: fl === 0 ? 48 : 38,
          mass: 180,
          seizeMass: 11.2, // Lv 1 TK (12 kg cap) can pull individual columns free to trigger collapse!
          loadWeight: isPerim ? 1.0 : 1.15,
        });
      }

      // B. Sculpted 3D Exterior Facade Wall Panels spanning between perimeter columns (zero overlap!)
      const wallPoolKey = useBrickPool ? 'wallsBrick' : 'wallsMasonry';
      const wallClear = colW + 0.04;
      const wallCenterY = colCenterY;
      const wallH = colH;
      const wallOffsetX = bw * 0.5 - wallT * 0.5 - 0.02;
      const wallOffsetZ = bd * 0.5 - wallT * 0.5 - 0.02;

      // +Z and -Z facades (panels run along X between xs[ix] and xs[ix+1])
      for (let ix = 0; ix < colNX - 1; ix++) {
        const span = Math.abs(xs[ix + 1] - xs[ix]) - wallClear;
        if (span < 0.75) continue;
        const midX = (xs[ix] + xs[ix + 1]) * 0.5;
        // +Z exterior face (localYaw = 0 -> panel +Z faces +Z)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: midX, ly: wallCenterY, lz: wallOffsetZ, localYaw: 0,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade,
          poolKey: wallPoolKey,
          maxHp: 26, mass: 120, seizeMass: 9.0, loadWeight: 0.28,
        });
        // -Z exterior face (localYaw = PI -> panel +Z faces -Z)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: midX, ly: wallCenterY, lz: -wallOffsetZ, localYaw: Math.PI,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade * 0.94,
          poolKey: wallPoolKey,
          maxHp: 26, mass: 120, seizeMass: 9.0, loadWeight: 0.28,
        });
      }

      // +X and -X facades (panels run along Z between zs[iz] and zs[iz+1])
      for (let iz = 0; iz < colNZ - 1; iz++) {
        const span = Math.abs(zs[iz + 1] - zs[iz]) - wallClear;
        if (span < 0.75) continue;
        const midZ = (zs[iz] + zs[iz + 1]) * 0.5;
        // +X exterior face (localYaw = +PI/2 -> panel +Z faces +X)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: wallOffsetX, ly: wallCenterY, lz: midZ, localYaw: Math.PI * 0.5,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade * 0.97,
          poolKey: wallPoolKey,
          maxHp: 26, mass: 120, seizeMass: 9.0, loadWeight: 0.28,
        });
        // -X exterior face (localYaw = -PI/2 -> panel +Z faces -X)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: -wallOffsetX, ly: wallCenterY, lz: midZ, localYaw: -Math.PI * 0.5,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade * 0.91,
          poolKey: wallPoolKey,
          maxHp: 26, mass: 120, seizeMass: 9.0, loadWeight: 0.28,
        });
      }

      // C. Reinforced Concrete Floor Slab / Roof Slab Bays
      const isRoof = (fl === floors - 1);
      for (let sx = 0; sx < slabNX; sx++) {
        for (let sz = 0; sz < slabNZ; sz++) {
          const slx = -bw * 0.5 + slabBayW * 0.5 + sx * (slabBayW + slabGap);
          const slz = -bd * 0.5 + slabBayD * 0.5 + sz * (slabBayD + slabGap);
          addComp({
            floor: fl,
            role: isRoof ? 'roof_slab' : 'slab',
            gx: sx, gz: sz,
            lx: slx, ly: slabCenterY, lz: slz,
            dx: slabBayW, dy: slabT, dz: slabBayD,
            colorHex: isRoof ? 0x454648 : pal.slab,
            shade: isRoof ? 0.92 : floorShade * 0.96,
            poolKey: 'slabs',
            maxHp: 90,
            mass: 420,
            seizeMass: 11.6, // standard TK grab can also rip free individual concrete floor/roof slabs
            loadWeight: 0,
          });
        }
      }
    }

    b.builtRoofY = roofY;

    // D. Build Explicit Structural Support Joint Graph between Lower & Upper Sections
    const joints = [];
    const addJoint = (lower, upper, type, weight) => {
      const j = {
        id: 'SJ_' + (_jointSeq++),
        lower,
        upper,
        type, // 'foundation' | 'column_to_slab' | 'wall_to_slab' | 'slab_to_column' | 'slab_to_wall' | 'column_continuity'
        weight: weight || 1.0,
        intact: true,
        isFoundation: type === 'foundation',
      };
      joints.push(j);
      if (lower) lower.jointsAbove.push(j);
      if (upper) upper.jointsBelow.push(j);
      return j;
    };

    const slabCovers = (slab, lx, lz) => {
      const pad = 0.45;
      return Math.abs(lx - slab.lx) <= slab.dims.x * 0.5 + pad &&
             Math.abs(lz - slab.lz) <= slab.dims.z * 0.5 + pad;
    };

    for (let fl = 0; fl < floors; fl++) {
      const fb = floorBuckets[fl];
      let origCap = 0;
      for (let i = 0; i < fb.columns.length; i++) origCap += fb.columns[i].loadWeight;
      for (let i = 0; i < fb.walls.length; i++) origCap += fb.walls[i].loadWeight;
      fb.origLoadCap = origCap;

      // Ground floor anchored to terrain foundation
      if (fl === 0) {
        for (let i = 0; i < fb.columns.length; i++) addJoint(null, fb.columns[i], 'foundation', fb.columns[i].loadWeight);
        for (let i = 0; i < fb.walls.length; i++) addJoint(null, fb.walls[i], 'foundation', fb.walls[i].loadWeight);
      }

      // Floor fl columns & walls support Floor fl slabs directly above them
      for (let si = 0; si < fb.slabs.length; si++) {
        const slab = fb.slabs[si];
        for (let ci = 0; ci < fb.columns.length; ci++) {
          const col = fb.columns[ci];
          if (slabCovers(slab, col.lx, col.lz)) {
            addJoint(col, slab, 'column_to_slab', col.loadWeight);
          }
        }
        for (let wi = 0; wi < fb.walls.length; wi++) {
          const wall = fb.walls[wi];
          if (slabCovers(slab, wall.lx, wall.lz)) {
            addJoint(wall, slab, 'wall_to_slab', wall.loadWeight);
          }
        }
      }

      // Floor fl slabs & columns transfer load to Floor fl+1 columns & walls above
      if (fl < floors - 1) {
        const nextFb = floorBuckets[fl + 1];
        for (let ci = 0; ci < nextFb.columns.length; ci++) {
          const upCol = nextFb.columns[ci];
          // Connect to lower slab directly underneath
          for (let si = 0; si < fb.slabs.length; si++) {
            if (slabCovers(fb.slabs[si], upCol.lx, upCol.lz)) {
              addJoint(fb.slabs[si], upCol, 'slab_to_column', 1.0);
            }
          }
          // Column-to-column vertical continuity joint across slab
          for (let lci = 0; lci < fb.columns.length; lci++) {
            const loCol = fb.columns[lci];
            if (loCol.gx === upCol.gx && loCol.gz === upCol.gz) {
              addJoint(loCol, upCol, 'column_continuity', 1.0);
              break;
            }
          }
        }
        for (let wi = 0; wi < nextFb.walls.length; wi++) {
          const upWall = nextFb.walls[wi];
          for (let si = 0; si < fb.slabs.length; si++) {
            if (slabCovers(fb.slabs[si], upWall.lx, upWall.lz)) {
              addJoint(fb.slabs[si], upWall, 'slab_to_wall', 0.5);
            }
          }
        }
      }
    }

    let totalMass = 0;
    for (let i = 0; i < components.length; i++) totalMass += components[i].mass;

    // Non-mesh building root container (zero extra draw calls; explicitly tagged TK-grabbable!)
    const rootNode = new THREE.Object3D();
    rootNode.name = 'BUILDING_ROOT_' + b.id;
    rootNode.position.set(b.x, gy + roofY * 0.5, b.z);
    rootNode.quaternion.copy(bQuat);

    const asm = {
      id: b.id,
      building: b,
      rootNode,
      tkGrabbable: true,
      tkTag: 'building_root',
      gy,
      skirtOffset,
      roofY,
      floors,
      style,
      totalMass,
      initRootPos: new THREE.Vector3(b.x, gy + roofY * 0.5, b.z),
      initRootQuat: bQuat.clone(),
      components,
      floorBuckets,
      joints,
      brokenJointCount: 0,
      physicsPromoted: false,
      collapsed: false,
      collapseFloor: -1,
      rootHeld: false,
      rootBody: null,
      heldMembers: null,
      tiltAxis: new THREE.Vector3(0, 0, 1),
      leanWorld: new THREE.Vector3(1, 0, 0),
      proxyBody: null,
    };

    rootNode.userData = {
      tkGrabbable: true,
      tkKind: 'struct_root',
      tkTag: 'building_root',
      assembly: asm,
      building: b,
      buildingId: b.id,
    };

    for (let i = 0; i < components.length; i++) components[i].assembly = asm;
    b._structuralAssembly = asm;
    b.tkGrabbable = true;
    return asm;
  }

  function _writeComponentInstance(comp) {
    if (!_pools) return;
    const pool = _pools[comp.poolKey];
    if (!pool || comp.instIdx < 0) return;

    // Transform Validation Pass: NaN / Infinity / Non-Positive Scale Check
    if (!_isFiniteCoord(comp.pos.x) || !_isFiniteCoord(comp.pos.y) || !_isFiniteCoord(comp.pos.z) ||
        !_isFiniteCoord(comp.quat.x) || !_isFiniteCoord(comp.quat.y) || !_isFiniteCoord(comp.quat.z) || !_isFiniteCoord(comp.quat.w) ||
        (comp.quat.x === 0 && comp.quat.y === 0 && comp.quat.z === 0 && comp.quat.w === 0)) {
      if (comp._lastValidPos && comp._lastValidQuat) {
        comp.pos.copy(comp._lastValidPos);
        comp.quat.copy(comp._lastValidQuat);
      } else {
        return; // Discard invalid un-initialized transform to prevent mesh blowout
      }
    } else {
      if (!comp._lastValidPos) comp._lastValidPos = comp.pos.clone();
      else comp._lastValidPos.copy(comp.pos);
      if (!comp._lastValidQuat) comp._lastValidQuat = comp.quat.clone();
      else comp._lastValidQuat.copy(comp.quat);
    }

    if (comp.state === 'broken') {
      _scale.set(0, 0, 0);
      _m4.compose(comp.pos, comp.quat, _scale);
      pool.setMatrixAt(comp.instIdx, _m4);
      pool.instanceMatrix.needsUpdate = true;
      if (comp.glazeIdx >= 0 && _pools.glazing) {
        _pools.glazing.setMatrixAt(comp.glazeIdx, _m4);
        _pools.glazing.instanceMatrix.needsUpdate = true;
      }
      return;
    }

    if (!_isFiniteCoord(comp.dims.x) || !_isFiniteCoord(comp.dims.y) || !_isFiniteCoord(comp.dims.z) ||
        comp.dims.x <= 0 || comp.dims.y <= 0 || comp.dims.z <= 0) {
      if (comp._lastValidDims) {
        comp.dims.x = comp._lastValidDims.x;
        comp.dims.y = comp._lastValidDims.y;
        comp.dims.z = comp._lastValidDims.z;
      } else {
        return; // Discard corrupt scale
      }
    } else {
      if (!comp._lastValidDims) comp._lastValidDims = { x: comp.dims.x, y: comp.dims.y, z: comp.dims.z };
      else { comp._lastValidDims.x = comp.dims.x; comp._lastValidDims.y = comp.dims.y; comp._lastValidDims.z = comp.dims.z; }
    }

    const fs = (comp.fadeScale !== undefined && comp.fadeScale > 0 && comp.fadeScale < 1) ? comp.fadeScale : 1.0;
    _scale.set(comp.dims.x * fs, comp.dims.y * fs, comp.dims.z * fs);
    _m4.compose(comp.pos, comp.quat, _scale);
    pool.setMatrixAt(comp.instIdx, _m4);
    pool.instanceMatrix.needsUpdate = true;

    if (comp.glazeIdx >= 0 && _pools.glazing) {
      if (comp.glazingShattered) {
        _scale.set(0, 0, 0);
        _m4.compose(comp.pos, comp.quat, _scale);
      }
      _pools.glazing.setMatrixAt(comp.glazeIdx, _m4);
      _pools.glazing.instanceMatrix.needsUpdate = true;
    }
  }

  function _tintComponentInstance(comp, mult) {
    if (!_pools) return;
    const pool = _pools[comp.poolKey];
    if (!pool || comp.instIdx < 0) return;
    _col.setHex(comp.colorHex);
    const s = comp.shade * (mult !== undefined ? mult : 1.0);
    _col.setRGB(Math.min(1, _col.r * s), Math.min(1, _col.g * s), Math.min(1, _col.b * s));
    pool.setColorAt(comp.instIdx, _col);
    if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
  }

  // Build all modular structural building assemblies in 5 InstancedMesh draw calls
  function buildCityAssemblies(plan, root, helpers) {
    disposeStructuralAssemblies();
    _ensureFractureKits();

    const sampleElev = helpers.sampleFootprintElevation;
    const getMat = helpers.getMaterial;
    const staticBodiesOut = helpers.bodiesOut;

    const counts = {
      columns: 0,
      slabs: 0,
      wallsMasonry: 0,
      wallsBrick: 0,
      glazing: 0,
    };

    const styleCounts = { prewar_limestone: 0, brick_loft: 0, brutalist_tower: 0, urban_brownstone: 0 };

    // Pass 1: Plan every city building + Band 4 Outer Mid-Rise Ring (z = 210..315, 3-5F)
    const allBuildings = [];
    for (let i = 0; i < plan.parcels.length; i++) allBuildings.push(plan.parcels[i].building);
    if (typeof SOUTH_RIVER_BAND4_BUILDINGS !== 'undefined' && Array.isArray(SOUTH_RIVER_BAND4_BUILDINGS)) {
      for (let i = 0; i < SOUTH_RIVER_BAND4_BUILDINGS.length; i++) {
        allBuildings.push(SOUTH_RIVER_BAND4_BUILDINGS[i]);
      }
    }

    for (let i = 0; i < allBuildings.length; i++) {
      const b = allBuildings[i];
      const elev = sampleElev(b.x, b.z, b.w * 0.5, b.d * 0.5, b.ry);
      const asm = _planBuildingAssembly(b, i, elev);
      asm.destroyedAt = -1;
      _assemblies.push(asm);
      _assemblyById.set(asm.id, asm);
      styleCounts[asm.style] = (styleCounts[asm.style] || 0) + 1;

      for (let ci = 0; ci < asm.components.length; ci++) {
        const c = asm.components[ci];
        counts[c.poolKey]++;
        if (c.role === 'wall_panel') counts.glazing++;
      }

      // Single lightweight static Cannon.js proxy collider while building is completely intact
      // (seamlessly replaced by per-component rigid bodies the moment any part is damaged/pulled)
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        const body = new CANNON.Body({ mass: 0 });
        body.collisionFilterGroup = typeof CANNON_GROUP_BUILDING !== 'undefined' ? CANNON_GROUP_BUILDING : 1;
        body.collisionFilterMask = typeof CANNON_GROUP_BUILDING !== 'undefined' ? ~CANNON_GROUP_BUILDING : -1;
        body.addShape(new CANNON.Box(new CANNON.Vec3(b.w * 0.5, (asm.roofY + 0.4) * 0.5, b.d * 0.5)));
        body.position.set(b.x, asm.gy + (asm.roofY + 0.4) * 0.5, b.z);
        if (Math.abs(b.ry) > 1e-4) {
          body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), b.ry);
        }
        body.userData = { structProxy: asm, originBuildingId: asm.id };
        body.addEventListener('collide', (ev) => _onProxyBodyCollide(asm, ev));
        PHYS_WORLD.addBody(body);
        asm.proxyBody = body;
        b._colliderBody = body;
        if (staticBodiesOut) staticBodiesOut.push(body);
      }
      // Register Band 4 mid-rises into STATIC_AABBS so player & roof-standing work identically to city
      if (b.band === 4 && typeof STATIC_AABBS !== 'undefined') {
        const aabb = {
          minX: b.x - b.w * 0.5,
          maxX: b.x + b.w * 0.5,
          minZ: b.z - b.d * 0.5,
          maxZ: b.z + b.d * 0.5,
          y0: asm.gy,
          y1: asm.gy + asm.roofY,
          building: b,
        };
        STATIC_AABBS.push(aabb);
        asm._band4Aabb = aabb;
      }
    }

    // Pass 2: Allocate the 5 GPU-InstancedMesh pools (strict FrontSide, matte concrete/brick/glazing PBR)
    const makePool = (geo, mat, count, name, castShad, poolRole) => {
      const n = Math.max(1, count);
      // Clone material without vertexColors since InstancedMesh uses instanceColor
      const imMat = mat.clone();
      imMat.vertexColors = false;
      imMat.side = THREE.FrontSide;
      if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS && imMat.isMeshStandardMaterial) {
        if (!imMat.userData) imMat.userData = {};
        imMat.userData.pbrEnvScale = (poolRole === 'glazing')
          ? 1.55
          : ((imMat.envMapIntensity != null ? imMat.envMapIntensity : 0.35) / 0.73);
        MAT_PIPELINE_SYNC_MATS.add(imMat);
        if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
      }
      const im = new THREE.InstancedMesh(geo, imMat, n);
      im.name = name;
      im.castShadow = !!castShad;
      im.receiveShadow = true;
      im.frustumCulled = false;
      im.userData.isMasterPlan = true;
      im.userData.isStructuralAssembly = true;
      im.userData.tkGrabbable = true;
      im.userData.tkPoolRole = poolRole || name;
      return im;
    };

    const colGeo = _buildColumnGeometry();
    const slabGeo = _buildSlabGeometry();
    const wallGeo = _buildSculptedWallPanelGeometry();
    const glazeGeo = _buildWallGlazingGeometry();

    _pools = {
      columns: makePool(colGeo, getMat('bldgConcrete'), counts.columns, 'EXT_MP_STRUCT_COLUMNS', true, 'column'),
      slabs: makePool(slabGeo, getMat('bldgStoneTrim'), counts.slabs, 'EXT_MP_STRUCT_SLABS', true, 'slab'),
      wallsMasonry: makePool(wallGeo, getMat('bldgLimestone'), counts.wallsMasonry, 'EXT_MP_STRUCT_WALLS_MASONRY', true, 'wall_panel'),
      wallsBrick: makePool(wallGeo, getMat('bldgBrick'), counts.wallsBrick, 'EXT_MP_STRUCT_WALLS_BRICK', true, 'wall_panel'),
      glazing: makePool(glazeGeo, getMat('bldgGlazing'), counts.glazing, 'EXT_MP_STRUCT_GLAZING', false, 'wall_glazing'),
    };

    // Pass 3: Populate instance matrices & per-component colors
    const cursors = { columns: 0, slabs: 0, wallsMasonry: 0, wallsBrick: 0, glazing: 0 };
    const white = new THREE.Color(0xffffff);

    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      for (let ci = 0; ci < asm.components.length; ci++) {
        const comp = asm.components[ci];
        comp.instIdx = cursors[comp.poolKey]++;
        if (comp.role === 'wall_panel') {
          comp.glazeIdx = cursors.glazing++;
          _pools.glazing.setColorAt(comp.glazeIdx, white);
        }

        _writeComponentInstance(comp);
        _tintComponentInstance(comp, 1.0);
      }
    }

    const poolList = [
      _pools.columns, _pools.slabs, _pools.wallsMasonry, _pools.wallsBrick, _pools.glazing,
    ];
    for (let i = 0; i < poolList.length; i++) {
      poolList[i].instanceMatrix.needsUpdate = true;
      if (poolList[i].instanceColor) poolList[i].instanceColor.needsUpdate = true;
      root.add(poolList[i]);
    }
    // Mount lightweight Object3D building root containers on root (0 draw calls, tagged tkGrabbable!)
    for (let a = 0; a < _assemblies.length; a++) {
      root.add(_assemblies[a].rootNode);
    }

    let totalComponents = 0;
    let totalJoints = 0;
    for (let i = 0; i < _assemblies.length; i++) {
      totalComponents += _assemblies[i].components.length;
      totalJoints += _assemblies[i].joints.length;
    }

    return {
      styleCounts,
      totalVertices: totalComponents * 24,
      totalComponents,
      totalJoints,
      assemblyCount: _assemblies.length,
    };
  }

  // =========================================================================
  // 3. ON-DEMAND PER-COMPONENT RIGID-BODY PROMOTION & EXPOSED JOINT REBAR STUBS
  // =========================================================================
  function _createComponentBody(comp, isDynamic) {
    if (comp.body) return comp.body;
    if (typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD || typeof CANNON === 'undefined') return null;

    const body = new CANNON.Body({
      mass: isDynamic ? comp.mass : 0,
      material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
    });
    // Slightly inset half-extents (0.98) so adjacent stacked slabs/columns never solver-pop
    body.addShape(new CANNON.Box(new CANNON.Vec3(
      Math.max(0.10, comp.halfExtents.x * 0.98),
      Math.max(0.10, comp.halfExtents.y * 0.98),
      Math.max(0.10, comp.halfExtents.z * 0.98)
    )));
    if (!_isFiniteCoord(comp.pos.x) || !_isFiniteCoord(comp.pos.y) || !_isFiniteCoord(comp.pos.z)) {
      if (comp._lastValidPos) comp.pos.copy(comp._lastValidPos);
      else comp.pos.set(0, 0, 0);
    }
    if (!_isFiniteCoord(comp.quat.x) || !_isFiniteCoord(comp.quat.y) || !_isFiniteCoord(comp.quat.z) || !_isFiniteCoord(comp.quat.w) ||
        (comp.quat.x === 0 && comp.quat.y === 0 && comp.quat.z === 0 && comp.quat.w === 0)) {
      if (comp._lastValidQuat) comp.quat.copy(comp._lastValidQuat);
      else comp.quat.set(0, 0, 0, 1);
    }
    body.position.set(comp.pos.x, comp.pos.y, comp.pos.z);
    body.quaternion.set(comp.quat.x, comp.quat.y, comp.quat.z, comp.quat.w);

    if (isDynamic) {
      body.type = CANNON.Body.DYNAMIC;
      body.collisionFilterGroup = 1;
      body.collisionFilterMask = -1;
      body._customPhysics = true;
      body.linearDamping = 0.04;
      body.angularDamping = 0.18;
      body.allowSleep = true;
      body.sleepSpeedLimit = COMP_SLEEP_SPEED;
      body.sleepTimeLimit = SETTLE_SLEEP_TIME;
    } else {
      body.type = CANNON.Body.STATIC;
      body.collisionFilterGroup = typeof CANNON_GROUP_BUILDING !== 'undefined' ? CANNON_GROUP_BUILDING : 1;
      body.collisionFilterMask = typeof CANNON_GROUP_BUILDING !== 'undefined' ? ~CANNON_GROUP_BUILDING : -1;
    }

    body.userData = {
      structComp: comp,
      originBuildingId: comp.buildingId,
      isCollapseDebris: isDynamic,
      tkGrabbable: true,
    };
    body.addEventListener('collide', (ev) => _onComponentBodyCollide(comp, ev));
    PHYS_WORLD.addBody(body);
    comp.body = body;
    return body;
  }

  function promoteAssemblyToPhysics(asm) {
    if (!asm || asm.physicsPromoted) return;
    asm.physicsPromoted = true;

    // Remove the coarse static proxy box — now EVERY individual component has its own real rigid body!
    if (asm.proxyBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(asm.proxyBody); } catch (_) {}
      asm.proxyBody = null;
      if (asm.building) asm.building._colliderBody = null;
    }

    for (let i = 0; i < asm.components.length; i++) {
      const c = asm.components[i];
      if (c.state === 'supported' && !c.body) {
        _createComponentBody(c, false);
      }
    }
  }

  function _activateComponentDynamic(comp, vel, angVel) {
    if (!comp || comp.state === 'dynamic' || comp.state === 'broken') return comp ? comp.body : null;
    const asm = comp.assembly;
    if (asm && !asm.physicsPromoted) promoteAssemblyToPhysics(asm);

    comp.state = 'dynamic';
    comp.settleTime = 0;
    const body = _createComponentBody(comp, true);
    if (body) {
      body.mass = comp.mass;
      body.type = CANNON.Body.DYNAMIC;
      body.collisionFilterGroup = 1;
      body.collisionFilterMask = -1;
      body.updateMassProperties();
      body._customPhysics = true;
      body.linearDamping = 0.04;
      body.angularDamping = 0.18;
      // Keep Cannon's native auto-sleep disabled so airborne/arc-apex blocks NEVER freeze mid-air;
      // _dampAndSleepBody explicitly calls body.sleep() ONLY after grounded/supported settling.
      body.allowSleep = false;
      body.sleepSpeedLimit = COMP_SLEEP_SPEED;
      body.sleepTimeLimit = SETTLE_SLEEP_TIME;
      if (body.userData) body.userData.isCollapseDebris = true;
      body.wakeUp();
      if (vel) {
        const vx = _isFiniteCoord(vel.x) ? vel.x : 0;
        const vy = _isFiniteCoord(vel.y) ? vel.y : 0;
        const vz = _isFiniteCoord(vel.z) ? vel.z : 0;
        body.velocity.set(vx, vy, vz);
      }
      if (angVel) {
        const wx = _isFiniteCoord(angVel.x) ? angVel.x : 0;
        const wy = _isFiniteCoord(angVel.y) ? angVel.y : 0;
        const wz = _isFiniteCoord(angVel.z) ? angVel.z : 0;
        body.angularVelocity.set(wx, wy, wz);
      }
    }

    comp.settleTime = 0;
    comp._dynAge = 0;
    comp._syncedSleeping = false;
    if (_dynamicComps.indexOf(comp) < 0) _dynamicComps.push(comp);
    if (!arguments[3]) _enforceDynamicBodyCap();
    return body;
  }

  function _wakeNeighborsAround(pos, halfExtents, excludeBody) {
    if (!pos || typeof wakeNearbyDynamicBodies !== 'function') return;
    const hr = halfExtents ? Math.max(halfExtents.x || 1, halfExtents.y || 1, halfExtents.z || 1) : 1.2;
    wakeNearbyDynamicBodies(pos.x, pos.y, pos.z, hr + 1.5, excludeBody, halfExtents);
  }

  function _startFadeComp(comp, skipWake) {
    if (!comp || comp.state === 'broken' || comp.fadingOut) return;
    comp.fadingOut = true;
    comp.fadeT = 0;
    comp.fadeScale = 1.0;
    const prevBody = comp.body;
    if (prevBody) {
      if (!skipWake) _wakeNeighborsAround(comp.pos, comp.halfExtents, prevBody);
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(prevBody); } catch (_) {}
      }
      comp.body = null;
    }
    const di = _dynamicComps.indexOf(comp);
    if (di >= 0) _dynamicComps.splice(di, 1);
    if (_fadingComps.indexOf(comp) < 0) _fadingComps.push(comp);
  }

  function _startFadeDebris(db) {
    if (!db || db.dead || db.fadingOut) return;
    db.fadingOut = true;
    db.fadeT = 0;
    db.dead = true;
    const prevBody = db.body;
    if (prevBody) {
      _wakeNeighborsAround(db.pos, db.halfExtents, prevBody);
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(prevBody); } catch (_) {}
      }
      db.body = null;
    }
    const di = _debrisPickables.indexOf(db);
    if (di >= 0) _debrisPickables.splice(di, 1);
    db._baseScale = db.mesh ? db.mesh.scale.clone() : new THREE.Vector3(1, 1, 1);
    db._baseY = db.mesh ? db.mesh.position.y : 0;
    _fadingDebris.push(db);
  }

  function _hasDynamicAbove(comp) {
    if (!comp || !comp.pos) return false;
    const cx = comp.pos.x, cy = comp.pos.y, cz = comp.pos.z;
    const rx = (comp.halfExtents ? comp.halfExtents.x : 1.0) + 0.65;
    const rz = (comp.halfExtents ? comp.halfExtents.z : 1.0) + 0.65;
    for (let j = 0; j < _dynamicComps.length; j++) {
      const o = _dynamicComps[j];
      if (!o || o === comp || !o.body) continue;
      if (o.pos.y <= cy + 0.12 || o.pos.y > cy + 4.2) continue;
      if (Math.abs(o.pos.x - cx) < rx && Math.abs(o.pos.z - cz) < rz) return true;
    }
    return false;
  }

  function _enforceDynamicBodyCap() {
    const hardCap = MAX_DYNAMIC_BODIES + 64;
    while (_dynamicComps.length > MAX_DYNAMIC_BODIES) {
      // Peel excess settled rubble from top/outer pieces that have nothing resting on top
      // so culling old debris NEVER yanks support out from under an actively settling pile!
      let cullIdx = -1;
      for (let i = 0; i < _dynamicComps.length; i++) {
        const c = _dynamicComps[i];
        if (!c.body) { cullIdx = i; break; }
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === c);
        if (held) continue;
        const isSleeping = (c.body.sleepState === CANNON.Body.SLEEPING);
        if (!isSleeping && (c.settleTime || 0) < SETTLE_SLEEP_TIME) continue;
        if (_hasDynamicAbove(c)) continue;
        const gv = (typeof validateBodyGravitySupport === 'function')
          ? validateBodyGravitySupport(c.body)
          : { supported: true, outOfBounds: false };
        if (gv.supported && !gv.outOfBounds) {
          cullIdx = i;
          break;
        }
      }
      if (cullIdx >= 0) {
        _startFadeComp(_dynamicComps[cullIdx], true);
        continue;
      }
      // If active falling bodies exceed hardCap across simultaneous demolitions, fade oldest unblocked/non-held
      if (_dynamicComps.length > hardCap) {
        let dropIdx = -1;
        let fallbackDrop = -1;
        for (let i = 0; i < _dynamicComps.length; i++) {
          const c = _dynamicComps[i];
          const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === c);
          if (held) continue;
          if (fallbackDrop < 0) fallbackDrop = i;
          if (!_hasDynamicAbove(c)) { dropIdx = i; break; }
        }
        if (dropIdx >= 0) {
          _startFadeComp(_dynamicComps[dropIdx], true);
          continue;
        }
        if (fallbackDrop >= 0) {
          _startFadeComp(_dynamicComps[fallbackDrop], false);
          continue;
        }
      }
      break;
    }
  }

  // Decorative static rebar stubs removed so broken joints/thrown buildings leave zero frozen floating lines
  function ripRebarBundle() {
    return null;
  }

  // Spawn exact pre-baked Voronoi structural shards matching the shattered member (zero fake pebbles,
  // zero runtime triangulation, shared 3-material array [exterior cladding, concrete core, baked rebar]).
  function _spawnFracturedDebrisChunks(comp, originPt, outNormal, count, opts) {
    if (!opts || !opts.shatter) return [];
    const root = _ensureDynRoot();
    if (!root) return [];
    const kits = _ensureFractureKits();
    const isCol = (comp.role === 'column_perimeter' || comp.role === 'column_interior');
    const isSlab = (comp.role === 'slab' || comp.role === 'roof_slab');
    const kit = isCol ? kits.column : (isSlab ? kits.slab : kits.wall_panel);
    if (!kit || !kit.length) return [];

    const mats = _getShardMaterialsForComp(comp);
    const spawned = [];
    const baseVel = (opts && opts.baseVel) || ((comp.body && comp.body.velocity) ? comp.body.velocity : null);
    const bvx = baseVel && _isFiniteCoord(baseVel.x) ? baseVel.x : 0;
    const bvy = baseVel && _isFiniteCoord(baseVel.y) ? baseVel.y : 0;
    const bvz = baseVel && _isFiniteCoord(baseVel.z) ? baseVel.z : 0;
    const nx = outNormal ? outNormal.x : 0;
    const ny = outNormal ? outNormal.y : 0;
    const nz = outNormal ? outNormal.z : 0;

    for (let i = 0; i < kit.length; i++) {
      const piece = kit[i];
      const mesh = new THREE.Mesh(piece.geo, mats);
      const id = 'SDB_' + (_debrisSeq++);
      mesh.name = 'VORONOI_STRUCT_' + id;
      mesh.scale.set(comp.dims.x, comp.dims.y, comp.dims.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      // Exact partitioned sub-centroid inside comp's OBB
      _vA.set(
        piece.offset.x * comp.dims.x,
        piece.offset.y * comp.dims.y,
        piece.offset.z * comp.dims.z
      ).applyQuaternion(comp.quat);
      const pos = new THREE.Vector3(comp.pos.x + _vA.x, comp.pos.y + _vA.y, comp.pos.z + _vA.z);
      const quat = comp.quat.clone();
      mesh.position.copy(pos);
      mesh.quaternion.copy(quat);

      const hx = Math.max(0.12, piece.normHalf.x * comp.dims.x * 0.94);
      const hy = Math.max(0.12, piece.normHalf.y * comp.dims.y * 0.94);
      const hz = Math.max(0.12, piece.normHalf.z * comp.dims.z * 0.94);
      const mass = Math.max(8, Math.round(comp.mass * piece.massFrac));
      const seizeMass = Math.min(11.4, Math.max(3.5, (comp.seizeMass || 10) * piece.massFrac));

      let body = null;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        body = new CANNON.Body({
          mass,
          material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
        });
        body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
        body.position.set(pos.x, pos.y, pos.z);
        body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
        body.type = CANNON.Body.DYNAMIC;
        body.collisionFilterGroup = 1;
        body.collisionFilterMask = -1;
        body._customPhysics = true;
        body.linearDamping = 0.06;
        body.angularDamping = 0.22;
        body.allowSleep = false;
        body.sleepSpeedLimit = DEBRIS_SLEEP_SPEED;
        body.sleepTimeLimit = SETTLE_SLEEP_TIME;

        // Inherit member velocity + modest cleavage separation (1.0–2.4 m/s)
        const offLen = _vA.length();
        const rx = offLen > 1e-4 ? (_vA.x / offLen) : 0;
        const ry = offLen > 1e-4 ? (_vA.y / offLen) : 0.2;
        const rz = offLen > 1e-4 ? (_vA.z / offLen) : 0;
        const sep = 1.0 + _hash(_debrisSeq * 13 + i * 29) * 1.4;
        body.velocity.set(
          bvx + (nx * 0.55 + rx * 0.45) * sep,
          bvy + (ny * 0.45 + ry * 0.35 + 0.18) * sep,
          bvz + (nz * 0.55 + rz * 0.45) * sep
        );
        body.angularVelocity.set(
          (_hash(_debrisSeq * 7 + i * 19) - 0.5) * 2.4,
          (_hash(_debrisSeq * 11 + i * 23) - 0.5) * 1.8,
          (_hash(_debrisSeq * 17 + i * 31) - 0.5) * 2.4
        );
        PHYS_WORLD.addBody(body);
      }

      const rec = {
        id,
        kind: 'struct_debris',
        tkGrabbable: true,
        tkTag: 'fractured_debris',
        buildingId: comp.buildingId,
        originBuildingId: comp.buildingId,
        sourceCompId: comp.id,
        mesh,
        body,
        pos,
        quat,
        _lastValidPos: pos.clone(),
        _lastValidQuat: quat.clone(),
        dims: { x: hx * 2, y: hy * 2, z: hz * 2 },
        halfExtents: { x: hx, y: hy, z: hz },
        mass,
        seizeMass,
        settleTime: 0,
        dead: false,
        lastHitT: -10,
      };
      mesh.userData = {
        tkGrabbable: true,
        tkKind: 'struct_debris',
        tkTag: 'fractured_debris',
        structDebris: rec,
        originBuildingId: comp.buildingId,
      };
      if (body) {
        body.userData = {
          structDebris: rec,
          originBuildingId: comp.buildingId,
          isCollapseDebris: true,
          tkGrabbable: true,
        };
      }

      root.add(mesh);
      _debrisPickables.push(rec);
      spawned.push(rec);
    }

    while (_debrisPickables.length > MAX_FRACTURED_DEBRIS) {
      let dropIdx = -1;
      for (let i = 0; i < _debrisPickables.length; i++) {
        const d = _debrisPickables[i];
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === d);
        if (!held) { dropIdx = i; break; }
      }
      if (dropIdx < 0) break;
      _startFadeDebris(_debrisPickables[dropIdx]);
    }
    return spawned;
  }

  // =========================================================================
  // 4. STRUCTURAL SUPPORT JOINT SOLVER & PHYSICAL BLOCK-TOWER COLLAPSE
  // =========================================================================
  function _breakComponentJoints(comp) {
    let broken = 0;
    const asm = comp.assembly;
    for (let i = 0; i < comp.jointsBelow.length; i++) {
      if (comp.jointsBelow[i].intact) {
        comp.jointsBelow[i].intact = false;
        broken++;
      }
    }
    for (let i = 0; i < comp.jointsAbove.length; i++) {
      if (comp.jointsAbove[i].intact) {
        comp.jointsAbove[i].intact = false;
        broken++;
      }
    }
    if (asm) asm.brokenJointCount += broken;
    return broken;
  }

  function _scheduleCollapseRelease(comp, delaySec, vel, angVel) {
    if (comp.state !== 'supported') return;
    // Prevent duplicate scheduling
    for (let i = 0; i < _pendingCollapses.length; i++) {
      if (_pendingCollapses[i].comp === comp) return;
    }
    _pendingCollapses.push({
      comp,
      releaseAt: _now() + Math.max(0, delaySec),
      vel: vel.clone(),
      angVel: angVel.clone(),
    });
  }

  // Evaluate load-bearing support joints bottom-up. When lower columns or walls
  // lose sufficient capacity or create eccentric overturning leverage, snap upper
  // support links so upper floors tilt, pancake, and collapse like a block tower!
  function evaluateAssemblyStability(asm) {
    if (!asm) return { collapsed: false, triggeredFloor: -1 };
    const b = asm.building;
    const cRy = Math.cos(b.ry || 0);
    const sRy = Math.sin(b.ry || 0);
    const now = _now();

    let triggeredFloor = -1;

    for (let fl = 0; fl < asm.floors; fl++) {
      const fb = asm.floorBuckets[fl];
      if (fb.collapsed) continue;

      // 4a. Compute remaining load-bearing capacity & Center of Support (CoS) on floor `fl`.
      // Any supported column or wall panel whose jointsBelow are ALL broken is immediately
      // detached & activated under gravity so unsupported base/lower pieces NEVER freeze mid-air!
      let remCap = 0;
      let intactCols = 0;
      let origCols = fb.columns.length;
      let cosX = 0, cosZ = 0;
      const unsupportedOrphans = [];

      for (let i = 0; i < fb.columns.length; i++) {
        const col = fb.columns[i];
        if (col.state !== 'supported') continue;
        // Require at least one intact support joint below (foundation or lower slab/column)
        let hasBelow = false;
        for (let j = 0; j < col.jointsBelow.length; j++) {
          if (col.jointsBelow[j].intact) { hasBelow = true; break; }
        }
        if (!hasBelow) { unsupportedOrphans.push(col); continue; }
        const health = Math.max(0.25, col.hp / col.maxHp);
        const w = col.loadWeight * health;
        remCap += w;
        cosX += col.lx * w;
        cosZ += col.lz * w;
        intactCols++;
      }

      for (let i = 0; i < fb.walls.length; i++) {
        const wall = fb.walls[i];
        if (wall.state !== 'supported') continue;
        let hasBelow = false;
        for (let j = 0; j < wall.jointsBelow.length; j++) {
          if (wall.jointsBelow[j].intact) { hasBelow = true; break; }
        }
        if (!hasBelow) { unsupportedOrphans.push(wall); continue; }
        const health = Math.max(0.25, wall.hp / wall.maxHp);
        const w = wall.loadWeight * health;
        remCap += w;
        cosX += wall.lx * w;
        cosZ += wall.lz * w;
      }

      // Immediately release any column/wall whose underlying support joints were severed
      for (let oi = 0; oi < unsupportedOrphans.length; oi++) {
        const orph = unsupportedOrphans[oi];
        if (orph.state !== 'supported') continue;
        _breakComponentJoints(orph);
        _activateComponentDynamic(orph, new THREE.Vector3(0, -1.0, 0), new THREE.Vector3(0.3, 0, 0.3));
      }

      if (remCap > 1e-4) {
        cosX /= remCap;
        cosZ /= remCap;
      }

      const remRatio = fb.origLoadCap > 1e-4 ? (remCap / fb.origLoadCap) : 0;
      const eccX = cosX / Math.max(1.5, b.w * 0.5);
      const eccZ = cosZ / Math.max(1.5, b.d * 0.5);
      const ecc = Math.hypot(eccX, eccZ);

      // 4b. Check individual floor slab bays for localized loss of columns beneath them
      for (let si = 0; si < fb.slabs.length; si++) {
        const slab = fb.slabs[si];
        if (slab.state !== 'supported') continue;
        let intactColJoints = 0;
        let totalColJoints = 0;
        for (let j = 0; j < slab.jointsBelow.length; j++) {
          const jnt = slab.jointsBelow[j];
          if (jnt.type === 'column_to_slab') {
            totalColJoints++;
            if (jnt.intact) intactColJoints++;
          }
        }
        if (totalColJoints > 0 && (intactColJoints === 0 || intactColJoints / totalColJoints < 0.40)) {
          _breakComponentJoints(slab);
          _activateComponentDynamic(slab, new THREE.Vector3(0, -1.2, 0), new THREE.Vector3(0.4, 0, 0.4));
        }
      }

      // 4c. Check whole-floor load-bearing collapse / overturning tilt threshold!
      // Upper floors stay upright when only 1 wall panel is removed,
      // but when ~28%+ of a floor's load-bearing support fails OR eccentric corner
      // columns are knocked out (ecc >= 0.18 with support loss), the remaining
      // support joints yield and the floors above tilt, pancake, and collapse!
      const colRatio = origCols > 0 ? (intactCols / origCols) : 0;
      const criticalSupportLoss = (remRatio < 0.72) || (colRatio < 0.62);
      const eccentricOverturn = (ecc >= 0.17 && remRatio < 0.86);

      if (criticalSupportLoss || eccentricOverturn) {
        triggeredFloor = fl;
        asm.collapsed = true;
        _evictBuildingSpatial(asm);
        _clearVoronoiForAssembly(asm);
        if (asm.collapseFloor < 0 || fl < asm.collapseFloor) asm.collapseFloor = fl;

        // Overturning lean vector points AWAY from remaining Center of Support toward undermined side
        let leanLocalX = -cosX;
        let leanLocalZ = -cosZ;
        const lMag = Math.hypot(leanLocalX, leanLocalZ);
        if (lMag > 0.08) {
          leanLocalX /= lMag;
          leanLocalZ /= lMag;
        } else {
          // Symmetric pancake crush: slight deterministic lean angle so slabs don't freeze vertically
          const ang = _hash(b.x * 13 + b.z * 29) * Math.PI * 2;
          leanLocalX = Math.cos(ang);
          leanLocalZ = Math.sin(ang);
        }

        const leanWX = leanLocalX * cRy + leanLocalZ * sRy;
        const leanWZ = -leanLocalX * sRy + leanLocalZ * cRy;
        asm.leanWorld.set(leanWX, 0, leanWZ).normalize();
        // Right-hand overturning axis = Up x LeanDir (tilts top toward LeanDir!)
        asm.tiltAxis.crossVectors(_up, asm.leanWorld).normalize();

        promoteAssemblyToPhysics(asm);

        const failY = asm.gy + (fl === 0 ? 0.5 : (b.groundHeight || 4.0) + (fl - 1) * (b.floorHeight || 3.3));
        const tiltRate = 0.28 + Math.min(0.65, ecc * 1.4 + (1 - remRatio) * 0.55);

        // Groan/sag telegraph on upper stories (0.22–0.32 s) before releasing them as heavy
        // compound quadrant Cannon.js bodies (dramatically fewer dynamic bodies + coherent topple).
        const groanDelay = 0.22 + _hash(b.x * 19 + b.z * 31) * 0.10;
        for (let upFl = fl; upFl < asm.floors; upFl++) {
          const upFb = asm.floorBuckets[upFl];
          upFb.collapsed = true;
          const floorDelta = upFl - fl;

          if (floorDelta === 0) {
            for (let ci = 0; ci < upFb.all.length; ci++) {
              const comp = upFb.all[ci];
              _breakComponentJoints(comp);
              if (comp.state !== 'supported') continue;
              const hAbove = Math.max(0.4, comp.pos.y - failY);
              const toppleHoriz = Math.min(6.5, hAbove * tiltRate * 0.45);
              const dropBias = (comp.role === 'slab' || comp.role === 'roof_slab') ? -1.4 : -0.65;
              const jitter = (_hash(comp.instIdx * 17) - 0.5) * 0.65;
              const vel = new THREE.Vector3(
                asm.leanWorld.x * toppleHoriz + jitter,
                dropBias,
                asm.leanWorld.z * toppleHoriz - jitter
              );
              const angVel = new THREE.Vector3(
                asm.tiltAxis.x * tiltRate + (jitter * 0.4),
                jitter * 0.25,
                asm.tiltAxis.z * tiltRate - (jitter * 0.4)
              );
              _activateComponentDynamic(comp, vel, angVel);
            }
          } else {
            // Telegraph overstress darkening on upper floor during the groan window
            const groups = [];
            for (let si = 0; si < upFb.slabs.length; si++) {
              const sl = upFb.slabs[si];
              if (sl.state === 'supported') groups.push({ anchorX: sl.pos.x, anchorZ: sl.pos.z, comps: [sl] });
            }
            if (!groups.length) {
              groups.push({ anchorX: b.x - b.w * 0.25, anchorZ: b.z, comps: [] });
              groups.push({ anchorX: b.x + b.w * 0.25, anchorZ: b.z, comps: [] });
            }
            for (let ci = 0; ci < upFb.all.length; ci++) {
              const comp = upFb.all[ci];
              _breakComponentJoints(comp);
              if (comp.state !== 'supported') continue;
              _tintComponentInstance(comp, 0.78);
              if (comp.role === 'slab' || comp.role === 'roof_slab') continue;
              let bestG = groups[0], bestD2 = Infinity;
              for (let gi = 0; gi < groups.length; gi++) {
                const g = groups[gi];
                if (g.comps.length >= 5) continue;
                const d2 = (comp.pos.x - g.anchorX) ** 2 + (comp.pos.z - g.anchorZ) ** 2;
                if (d2 < bestD2) { bestD2 = d2; bestG = g; }
              }
              bestG.comps.push(comp);
            }
            const releaseAt = now + groanDelay + (floorDelta - 1) * 0.11;
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              if (!g.comps.length) continue;
              const hAbove = Math.max(0.4, g.comps[0].pos.y - failY);
              const toppleHoriz = Math.min(6.5, hAbove * tiltRate * 0.45);
              const jitter = (_hash(g.comps[0].instIdx * 17 + floorDelta) - 0.5) * 0.5;
              _pendingCompoundCollapses.push({
                asm,
                comps: g.comps,
                releaseAt,
                vel: new THREE.Vector3(
                  asm.leanWorld.x * toppleHoriz + jitter,
                  -1.15 - floorDelta * 0.30,
                  asm.leanWorld.z * toppleHoriz - jitter
                ),
                angVel: new THREE.Vector3(
                  asm.tiltAxis.x * tiltRate + jitter * 0.25,
                  jitter * 0.15,
                  asm.tiltAxis.z * tiltRate - jitter * 0.25
                ),
              });
            }
          }
        }

        // Dramatic collapse dust, sparks, camera rumble & structural fracture audio
        if (typeof fxDebris === 'function') {
          fxDebris(b.x, failY + 2.5, b.z, 0x6f6a64, 24);
        }
        if (typeof fxSparks === 'function') {
          fxSparks(b.x + asm.leanWorld.x * b.w * 0.35, failY + 1.8, b.z + asm.leanWorld.z * b.d * 0.35);
        }
        if (typeof audioBreak === 'function') audioBreak();
        if (typeof shakeCamera === 'function') shakeCamera(0.42);
        break; // all upper floors above `fl` are now in progressive collapse
      }
    }

    return { collapsed: asm.collapsed, triggeredFloor, brokenJointCount: asm.brokenJointCount };
  }

  // =========================================================================
  // 4B. COMPOUND UPPER-STORY COLLAPSE CHUNKS (QUADRANTS -> SPLIT ON IMPACT)
  // =========================================================================
  function _onCompoundChunkCollide(chunk, ev) {
    if (!chunk || chunk.splitQueued || chunk.disposed || !ev || !ev.contact) return;
    const contact = ev.contact;
    const other = contact.bi === chunk.body ? contact.bj : contact.bi;
    if (!other) return;

    let impactSpeed = 0;
    if (contact.getImpactVelocityAlongNormal) {
      const v = contact.getImpactVelocityAlongNormal();
      impactSpeed = _isFiniteCoord(v) ? Math.abs(v) : 0;
    } else if (chunk.body && chunk.body.velocity) {
      const cv = chunk.body.velocity;
      impactSpeed = (_isFiniteCoord(cv.x) && _isFiniteCoord(cv.y) && _isFiniteCoord(cv.z)) ? cv.length() : 0;
    }
    if (!Number.isFinite(impactSpeed) || impactSpeed < 5.2) return;

    const stress = _computeImpactStress(impactSpeed, Math.min(420, chunk.mass || 240), false);
    if (stress < chunk.stressThreshold && impactSpeed < 6.8) return;

    chunk.splitQueued = true;
    const bp = chunk.body.position;
    let hx = bp.x, hy = bp.y, hz = bp.z;
    if (contact.ri && contact.bi === chunk.body) {
      hx += contact.ri.x; hy += contact.ri.y; hz += contact.ri.z;
    } else if (contact.rj && contact.bj === chunk.body) {
      hx += contact.rj.x; hy += contact.rj.y; hz += contact.rj.z;
    }
    const cv = chunk.body.velocity;
    let dx = cv.x, dy = cv.y, dz = cv.z;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 1e-4) { dx /= dl; dy /= dl; dz /= dl; } else { dx = 0; dy = -1; dz = 0; }

    _pendingCompoundSplits.push({ chunk, hx, hy, hz, dx, dy, dz, stress });
  }

  function _activateCompoundChunk(spec) {
    const alive = [];
    for (let i = 0; i < spec.comps.length; i++) {
      const c = spec.comps[i];
      if (c && c.state === 'supported') alive.push(c);
    }
    if (!alive.length) return null;
    if (alive.length === 1) {
      return _activateComponentDynamic(alive[0], spec.vel, spec.angVel);
    }

    let totalMass = 0, cx = 0, cy = 0, cz = 0;
    let maxHeX = 0.5, maxHeY = 0.5, maxHeZ = 0.5;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      const m = c.mass || 120;
      totalMass += m;
      cx += c.pos.x * m;
      cy += c.pos.y * m;
      cz += c.pos.z * m;
    }
    cx /= totalMass; cy /= totalMass; cz /= totalMass;

    if (typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD || typeof CANNON === 'undefined') return null;
    const body = new CANNON.Body({
      mass: totalMass,
      material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
    });
    const members = [];
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      if (c.body) {
        try { PHYS_WORLD.removeBody(c.body); } catch (_) {}
        c.body = null;
      }
      const rx = c.pos.x - cx, ry = c.pos.y - cy, rz = c.pos.z - cz;
      const hx = Math.max(0.10, c.halfExtents.x * 0.96);
      const hy = Math.max(0.10, c.halfExtents.y * 0.96);
      const hz = Math.max(0.10, c.halfExtents.z * 0.96);
      maxHeX = Math.max(maxHeX, Math.abs(rx) + hx);
      maxHeY = Math.max(maxHeY, Math.abs(ry) + hy);
      maxHeZ = Math.max(maxHeZ, Math.abs(rz) + hz);
      body.addShape(
        new CANNON.Box(new CANNON.Vec3(hx, hy, hz)),
        new CANNON.Vec3(rx, ry, rz),
        new CANNON.Quaternion(c.quat.x, c.quat.y, c.quat.z, c.quat.w)
      );
      members.push({
        comp: c,
        relPos: new THREE.Vector3(rx, ry, rz),
        relQuat: c.quat.clone(),
      });
    }
    body.position.set(cx, cy, cz);
    body.quaternion.set(0, 0, 0, 1);
    body.type = CANNON.Body.DYNAMIC;
    body.collisionFilterGroup = 1;
    body.collisionFilterMask = -1;
    body._customPhysics = true;
    body.linearDamping = 0.04;
    body.angularDamping = 0.18;
    body.allowSleep = false;
    body.sleepSpeedLimit = COMP_SLEEP_SPEED;
    body.sleepTimeLimit = SETTLE_SLEEP_TIME;
    if (spec.vel) body.velocity.set(spec.vel.x, spec.vel.y, spec.vel.z);
    if (spec.angVel) body.angularVelocity.set(spec.angVel.x, spec.angVel.y, spec.angVel.z);

    const chunk = {
      id: 'CC_' + (_compoundSeq++),
      assembly: spec.asm,
      buildingId: spec.asm ? spec.asm.buildingId : null,
      body,
      members,
      mass: totalMass,
      halfExtents: { x: maxHeX, y: maxHeY, z: maxHeZ },
      stressThreshold: 11.5,
      settleTime: 0,
      splitQueued: false,
      disposed: false,
      lastHitT: -10,
      _syncedSleeping: false,
    };
    body.userData = {
      structCompound: chunk,
      originBuildingId: chunk.buildingId,
      isCollapseDebris: true,
    };
    body.addEventListener('collide', (ev) => _onCompoundChunkCollide(chunk, ev));
    PHYS_WORLD.addBody(body);

    for (let i = 0; i < members.length; i++) {
      const c = members[i].comp;
      c.state = 'compound';
      c.compoundChunk = chunk;
      c.body = body;
      c.settleTime = 0;
    }
    _compoundChunks.push(chunk);
    return chunk;
  }

  function _splitCompoundChunk(chunk, hx, hy, hz, dx, dy, dz, stress) {
    if (!chunk || chunk.disposed) return;
    chunk.disposed = true;
    const ci = _compoundChunks.indexOf(chunk);
    if (ci >= 0) _compoundChunks.splice(ci, 1);

    const body = chunk.body;
    const bp = body ? body.position : null;
    const bq = body ? body.quaternion : null;
    const lv = body ? body.velocity : null;
    const av = body ? body.angularVelocity : null;
    const lvx = lv && _isFiniteCoord(lv.x) ? lv.x : 0;
    const lvy = lv && _isFiniteCoord(lv.y) ? lv.y : 0;
    const lvz = lv && _isFiniteCoord(lv.z) ? lv.z : 0;
    const avx = av && _isFiniteCoord(av.x) ? av.x : 0;
    const avy = av && _isFiniteCoord(av.y) ? av.y : 0;
    const avz = av && _isFiniteCoord(av.z) ? av.z : 0;

    if (bp && bq) {
      _pos.set(bp.x, bp.y, bp.z);
      _quat.set(bq.x, bq.y, bq.z, bq.w);
    }

    if (body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(body); } catch (_) {}
    }
    chunk.body = null;

    const hitPt = new THREE.Vector3(hx, hy, hz);
    const impactDir = new THREE.Vector3(dx, dy, dz);
    const members = chunk.members;
    const dists = [];

    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      const c = m.comp;
      c.compoundChunk = null;
      c.body = null;
      if (c.state === 'broken') continue;
      if (bp && bq) {
        c.pos.copy(m.relPos).applyQuaternion(_quat).add(_pos);
        c.quat.copy(_quat).multiply(m.relQuat);
        _writeComponentInstance(c);
      }
      c.state = 'supported';
      const d2 = (c.pos.x - hx) * (c.pos.x - hx) + (c.pos.y - hy) * (c.pos.y - hy) + (c.pos.z - hz) * (c.pos.z - hz);
      dists.push({ comp: c, d2, rel: m.relPos });
    }
    dists.sort((a, b) => a.d2 - b.d2);

    let shattered = 0;
    for (let i = 0; i < dists.length; i++) {
      const c = dists[i].comp;
      if (c.state !== 'supported') continue;
      const rx = c.pos.x - (bp ? bp.x : c.pos.x);
      const ry = c.pos.y - (bp ? bp.y : c.pos.y);
      const rz = c.pos.z - (bp ? bp.z : c.pos.z);
      _vA.set(
        lvx + (avy * rz - avz * ry),
        lvy + (avz * rx - avx * rz),
        lvz + (avx * ry - avy * rx)
      );
      _vB.set(avx, avy, avz);
      if (shattered < 2 && stress >= c.stressThreshold * 0.85) {
        const b = _activateComponentDynamic(c, _vA, _vB, true);
        if (b && b.velocity) b.velocity.set(_vA.x, _vA.y, _vA.z);
        shatterComponent(c, hitPt, impactDir, stress);
        shattered++;
      } else {
        _activateComponentDynamic(c, _vA, _vB, true);
      }
    }
    _enforceDynamicBodyCap();
  }

  function _processPendingCompoundSplits() {
    if (!_pendingCompoundSplits.length) return;
    const q = _pendingCompoundSplits.splice(0, _pendingCompoundSplits.length);
    for (let i = 0; i < q.length; i++) {
      const s = q[i];
      _splitCompoundChunk(s.chunk, s.hx, s.hy, s.hz, s.dx, s.dy, s.dz, s.stress);
    }
  }
  function _isRecentTkThrow(body) {
    if (!body || !body.__tkThrowT) return false;
    return (_now() - body.__tkThrowT) < TK_THROW_WINDOW_SEC;
  }

  function _computeImpactStress(impactSpeed, impactorMass, isTkThrown) {
    const m = Math.max(1.5, impactorMass || 6.0);
    return impactSpeed * Math.sqrt(m / 6.0) * (isTkThrown ? 1.35 : 1.0);
  }

  // Shatter a specific concrete panel, column, or slab above its stress threshold:
  // breaks it into 6-8 smaller damped concrete debris chunks while leaving its internal
  // rusted steel rebar exposed, bent, and sheared right at the break point!
  function shatterComponent(comp, hitPoint, impactDir, stress) {
    if (!comp || comp.state === 'broken') return null;
    const asm = comp.assembly;
    const now = _now();
    comp.lastHitT = now;
    comp.hp = 0;
    comp.shattered = true;

    const wasSupported = (comp.state === 'supported');
    if (wasSupported && asm && !asm.physicsPromoted) {
      promoteAssemblyToPhysics(asm);
    }

    // Break structural support joints connected to this concrete element
    _breakComponentJoints(comp);

    // Capture hit point & parent velocity BEFORE clearing body / running shard loop (scratch-safe)
    const ptRef = hitPoint || comp.pos;
    const ptx = ptRef.x, pty = ptRef.y, ptz = ptRef.z;
    const prevBody = comp.body;
    const parentVel = (prevBody && prevBody.velocity)
      ? { x: prevBody.velocity.x, y: prevBody.velocity.y, z: prevBody.velocity.z }
      : null;

    // Hide the shattered component's concrete/glazing/embedded-rebar instances and remove its collider
    comp.state = 'broken';
    _wakeNeighborsAround(comp.pos, comp.halfExtents, prevBody);
    if (prevBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(prevBody); } catch (_) {}
      comp.body = null;
    }
    const dynIdx = _dynamicComps.indexOf(comp);
    if (dynIdx >= 0) _dynamicComps.splice(dynIdx, 1);
    _writeComponentInstance(comp);

    // Spawn the 3-4 pre-baked role-matched Voronoi structural pieces inheriting parent velocity
    const dir = (impactDir && impactDir.lengthSq && impactDir.lengthSq() > 1e-4)
      ? impactDir.clone().normalize()
      : new THREE.Vector3(0, 0.35, 1).applyQuaternion(comp.quat).normalize();
    const debris = _spawnFracturedDebrisChunks(comp, ptRef, dir, 0, { shatter: true, baseVel: parentVel });

    if (typeof fxDebris === 'function') fxDebris(ptx, pty, ptz, 0x706a64, 16);
    if (typeof fxSparks === 'function') fxSparks(ptx, pty, ptz);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof shakeCamera === 'function') shakeCamera(0.24);

    // Re-evaluate parent building stability (removing a load-bearing column may topple floors above!)
    const stability = asm ? evaluateAssemblyStability(asm) : null;
    return {
      shattered: true,
      stress: stress || comp.stressThreshold,
      component: comp,
      debris,
      rebar: null,
      stability,
    };
  }

  // Locate the nearest non-broken concrete component on an assembly to a world impact point
  function _findNearestComponentAt(asm, worldPt) {
    if (!asm || !worldPt) return null;
    let best = null;
    let bestD2 = Infinity;
    for (let i = 0; i < asm.components.length; i++) {
      const c = asm.components[i];
      if (c.state === 'broken') continue;
      // Compute squared distance from worldPt to the component's rotated OBB surface
      const dx = worldPt.x - c.pos.x;
      const dy = worldPt.y - c.pos.y;
      const dz = worldPt.z - c.pos.z;
      const invQ = _quat.copy(c.quat).invert();
      _vA.set(dx, dy, dz).applyQuaternion(invQ);
      const cx = Math.max(0, Math.abs(_vA.x) - c.halfExtents.x);
      const cy = Math.max(0, Math.abs(_vA.y) - c.halfExtents.y);
      const cz = Math.max(0, Math.abs(_vA.z) - c.halfExtents.z);
      const d2 = cx * cx + cy * cy + cz * cz;
      // Slight preference for exterior wall panels & columns on outer facade hits
      const bias = (c.role === 'wall_panel' || c.role === 'column_perimeter') ? 0.92 : 1.0;
      if (d2 * bias < bestD2) {
        bestD2 = d2 * bias;
        best = c;
      }
    }
    return bestD2 <= 6.25 ? best : null;
  }

  // Queue a validated collision impact from an intact building's static proxy collider
  function _onProxyBodyCollide(asm, ev) {
    if (!asm || asm.rootHeld || !ev || !ev.contact) return;
    const contact = ev.contact;
    const other = contact.bi === asm.proxyBody ? contact.bj : contact.bi;
    if (!other || other.mass <= 0) return;

    let impactSpeed = 0;
    if (contact.getImpactVelocityAlongNormal) {
      const v = contact.getImpactVelocityAlongNormal();
      impactSpeed = _isFiniteCoord(v) ? Math.abs(v) : 0;
    } else if (other.velocity) {
      impactSpeed = (_isFiniteCoord(other.velocity.x) && _isFiniteCoord(other.velocity.y) && _isFiniteCoord(other.velocity.z))
        ? other.velocity.length() : 0;
    }
    if (!Number.isFinite(impactSpeed) || impactSpeed < 4.5) return;
    if (!_isFiniteCoord(other.position.x) || !_isFiniteCoord(other.position.y) || !_isFiniteCoord(other.position.z)) return;

    const ud = other.userData;
    const isTkThrown = _isRecentTkThrow(other);

    // STRICT NEIGHBOR-BUILDING ISOLATION:
    // Collapsing rubble/debris from Building A striking neighboring Building B MUST bleed momentum
    // and NEVER damage or trigger an unintended chain-reaction collapse in Building B!
    if (ud && ud.originBuildingId && ud.originBuildingId !== asm.id && !isTkThrown) {
      other.velocity.scale(0.22, other.velocity);
      other.angularVelocity.scale(0.22, other.angularVelocity);
      return;
    }

    const stress = _computeImpactStress(impactSpeed, other.mass, isTkThrown);
    if (stress < 7.5) return;

    let hx = other.position.x, hy = other.position.y, hz = other.position.z;
    if (contact.ri && contact.bi === other) {
      hx += contact.ri.x; hy += contact.ri.y; hz += contact.ri.z;
    } else if (contact.rj && contact.bj === other) {
      hx += contact.rj.x; hy += contact.rj.y; hz += contact.rj.z;
    }
    let dx = other.velocity.x, dy = other.velocity.y, dz = other.velocity.z;
    let dl = Math.hypot(dx, dy, dz);
    if (dl < 1e-4) {
      dx = asm.building.x - other.position.x; dy = 0; dz = asm.building.z - other.position.z;
      dl = Math.hypot(dx, dy, dz) || 1;
    }
    dx /= dl; dy /= dl; dz /= dl;

    _pendingImpacts.push({
      asm,
      comp: null,
      other,
      hx, hy, hz,
      dx, dy, dz,
      impactSpeed,
      stress,
      isTkThrown,
    });
  }

  // Queue a validated collision impact on a promoted individual structural component body
  function _onComponentBodyCollide(comp, ev) {
    if (!comp || comp.state === 'broken' || !ev || !ev.contact) return;
    const contact = ev.contact;
    const other = contact.bi === comp.body ? contact.bj : contact.bi;
    if (!other) return;

    let impactSpeed = 0;
    if (contact.getImpactVelocityAlongNormal) {
      const v = contact.getImpactVelocityAlongNormal();
      impactSpeed = _isFiniteCoord(v) ? Math.abs(v) : 0;
    } else if (other.velocity) {
      impactSpeed = (_isFiniteCoord(other.velocity.x) && _isFiniteCoord(other.velocity.y) && _isFiniteCoord(other.velocity.z))
        ? other.velocity.length() : 0;
    }
    const cv = comp.body && comp.body.velocity;
    const cSpd = (cv && _isFiniteCoord(cv.x) && _isFiniteCoord(cv.y) && _isFiniteCoord(cv.z))
      ? Math.sqrt(cv.x * cv.x + cv.y * cv.y + cv.z * cv.z) : 0;
    const effSpd = Math.max(impactSpeed, cSpd);
    const falling = !!(cv && cv.y < -0.5);

    // Direct crush handoff for NPCs and vehicles (even on slow toppling slabs < 4.5 m/s)
    if (other.__enemy && typeof applyCrushToEnemy === 'function') {
      const hitDir = cSpd > 0.35 ? { x: cv.x / cSpd, y: cv.y / cSpd, z: cv.z / cSpd } : { x: 0, y: -1, z: 0 };
      const overhead = !!(comp.body && comp.body.position && other.position && comp.body.position.y > other.position.y + 0.15);
      applyCrushToEnemy(other.__enemy, comp.body, comp.mass || 600, effSpd, other.position, hitDir, {
        isStruct: true, isHeavy: true, falling, overhead,
      });
      return;
    }
    if (other.__car && typeof applyCrushToCar === 'function') {
      const overhead = !!(comp.body && comp.body.position && other.position && comp.body.position.y >= other.position.y);
      applyCrushToCar(other.__car, comp.body, comp.mass || 600, effSpd, other.position, {
        isStruct: true, isHeavy: true, falling, overhead,
      });
      return;
    }

    if (!Number.isFinite(impactSpeed) || impactSpeed < 4.5) return;

    const ud = other.userData;
    const isTkThrown = _isRecentTkThrow(other);
    const selfTkThrown = _isRecentTkThrow(comp.body);

    // STRICT NEIGHBOR-BUILDING ISOLATION:
    // Debris/components from a DIFFERENT collapsing building bleed momentum cleanly on contact
    // and never trigger unintended chain-reaction collapses in neighboring buildings!
    if (ud && ud.originBuildingId && ud.originBuildingId !== comp.buildingId && !isTkThrown) {
      if (other.type === CANNON.Body.DYNAMIC) {
        other.velocity.scale(0.24, other.velocity);
        other.angularVelocity.scale(0.24, other.angularVelocity);
      }
      return;
    }

    // Falling debris from the same collapsing pile: preserve full downward crush momentum
    // (artificial mid-air/contact velocity braking removed so upper slabs hammer lower bays naturally).
    if (comp.state === 'dynamic' && !isTkThrown && !selfTkThrown) {
      // Only shatter a free-falling concrete panel/column if it slams down VERY hard (> 1.45x threshold)
      const slamStress = _computeImpactStress(impactSpeed, comp.mass, false);
      if (slamStress < comp.stressThreshold * 1.45) return;
      _pendingImpacts.push({
        asm: comp.assembly,
        comp,
        other,
        hx: comp.pos.x, hy: comp.pos.y, hz: comp.pos.z,
        dx: 0, dy: -1, dz: 0,
        impactSpeed,
        stress: slamStress,
        isTkThrown: false,
      });
      return;
    }

    const impactorMass = other.mass > 0 ? other.mass : comp.mass;
    const stress = _computeImpactStress(impactSpeed, impactorMass, isTkThrown || selfTkThrown);
    if (stress < 7.5) return;

    let hx = comp.pos.x, hy = comp.pos.y, hz = comp.pos.z;
    if (other.position) {
      hx += (other.position.x - hx) * 0.35;
      hy += (other.position.y - hy) * 0.35;
      hz += (other.position.z - hz) * 0.35;
    }
    const velSrc = (other.mass > 0 && other.velocity && other.velocity.lengthSquared() > 0.25) ? other.velocity : comp.body.velocity;
    let dx = velSrc.x, dy = velSrc.y, dz = velSrc.z;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 1e-4) { dx /= dl; dy /= dl; dz /= dl; } else { dx = 0; dy = 0; dz = 1; }

    _pendingImpacts.push({
      asm: comp.assembly,
      comp,
      other,
      hx, hy, hz,
      dx, dy, dz,
      impactSpeed,
      stress,
      isTkThrown: isTkThrown || selfTkThrown,
    });
  }

  // Safely process queued Cannon.js impact events right after PHYS_WORLD.step() finishes
  function _processPendingImpacts() {
    if (!_pendingImpacts.length) return;
    const queue = _pendingImpacts.splice(0, _pendingImpacts.length);
    const now = _now();

    for (let i = 0; i < queue.length; i++) {
      const ev = queue[i];
      const asm = ev.asm;
      if (!asm || asm.rootHeld) continue;

      _vA.set(ev.hx, ev.hy, ev.hz);
      _vB.set(ev.dx, ev.dy, ev.dz);
      const comp = ev.comp || _findNearestComponentAt(asm, _vA);
      if (!comp || comp.state === 'broken') continue;
      if (now - comp.lastHitT < 0.08) continue;

      // Bleed impactor momentum cleanly on concrete hit
      if (ev.other && ev.other.type === CANNON.Body.DYNAMIC) {
        ev.other.velocity.scale(0.38, ev.other.velocity);
        ev.other.angularVelocity.scale(0.42, ev.other.angularVelocity);
      }

      if (ev.stress >= comp.stressThreshold) {
        // Above concrete stress threshold -> SHATTER this specific panel/column into real Voronoi kit pieces
        shatterComponent(comp, _vA, _vB, ev.stress);
      } else {
        // Below shatter threshold -> apply localized concrete stress damage (darkening/cracking)
        const dmg = ev.stress * 3.2;
        const imp = _vB.clone().multiplyScalar(Math.min(7.5, ev.impactSpeed * 0.55));
        damageComponent(comp, dmg, imp, _vA);
      }
    }
  }

  function _removeCompBody(comp) {
    if (!comp) return;
    comp.state = 'broken';
    const prevBody = comp.body;
    if (prevBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(prevBody); } catch (_) {}
      comp.body = null;
    }
    const dynIdx = _dynamicComps.indexOf(comp);
    if (dynIdx >= 0) _dynamicComps.splice(dynIdx, 1);
    _writeComponentInstance(comp);
  }

  // Direct external impact hook (called by thrown props / explosions / tests / TK swings)
  function applyImpactToComponent(comp, impactSpeed, impactorMass, hitPoint, impactDir, opts) {
    if (!comp) return null;
    if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.handleImpact === 'function') {
      return STRUCTURAL_GRAPH.handleImpact(comp, impactSpeed, impactorMass, hitPoint, impactDir, opts);
    }
    if (comp.state === 'broken') return null;
    const isTkThrown = !!(opts && opts.isTkThrown);
    const originId = opts && opts.originBuildingId;
    if (originId && originId !== comp.buildingId && !isTkThrown) {
      return { isolated: true, shattered: false, damaged: false };
    }
    const stress = _computeImpactStress(impactSpeed, impactorMass, isTkThrown);
    if (stress >= comp.stressThreshold) {
      return shatterComponent(comp, hitPoint || comp.pos, impactDir, stress);
    }
    const dmg = stress * 3.2;
    const imp = impactDir ? impactDir.clone().multiplyScalar(Math.min(7.5, impactSpeed * 0.5)) : new THREE.Vector3(0, 1, 0);
    return damageComponent(comp, dmg, imp, hitPoint || comp.pos);
  }

  // Detect high-speed TK-held object slams into modular building panels & columns
  // (Cannon.js skips kinematic-vs-static collisions, so swinging a held boulder/column needs this sweep!)
  function checkHeldImpact(h) {
    if (!h || !h.body || h.kind === 'struct_root' || !_assemblies.length) return null;
    const mass = h.mass || (h.body ? h.body.mass : 10) || 10;
    // CCD & Velocity Guard: Restrict Continuous Collision Detection sweeps to objects <= 85 kg
    if (mass > 85) return null;
    const b = h.body;
    if (!_isFiniteCoord(b.velocity.x) || !_isFiniteCoord(b.velocity.y) || !_isFiniteCoord(b.velocity.z)) return null;
    const sp = Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z);
    if (sp < 6.5) return null;

    const px = b.position.x, py = b.position.y, pz = b.position.z;
    const hitR = 1.15;
    _vB.set(px, py, pz);
    const stress = _computeImpactStress(sp, h.mass || 10, true);

    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      if (asm.rootHeld) continue;
      const bldg = asm.building;
      const reach = Math.hypot(bldg.w * 0.5, bldg.d * 0.5) + hitR + 1.0;
      if (Math.abs(px - bldg.x) > reach || Math.abs(pz - bldg.z) > reach) continue;
      if (py < asm.gy - 0.5 || py > asm.gy + asm.roofY + hitR) continue;

      const comp = _findNearestComponentAt(asm, _vB);
      if (!comp || comp.state === 'broken' || comp === h.rec) continue;
      if (_now() - comp.lastHitT < 0.22) continue;

      // Exact OBB proximity check against the component
      const invQ = _quat.copy(comp.quat).invert();
      _vA.set(px - comp.pos.x, py - comp.pos.y, pz - comp.pos.z).applyQuaternion(invQ);
      const cx = Math.max(0, Math.abs(_vA.x) - comp.halfExtents.x);
      const cy = Math.max(0, Math.abs(_vA.y) - comp.halfExtents.y);
      const cz = Math.max(0, Math.abs(_vA.z) - comp.halfExtents.z);
      if (cx * cx + cy * cy + cz * cz > hitR * hitR) continue;

      const dir = new THREE.Vector3(b.velocity.x / sp, b.velocity.y / sp, b.velocity.z / sp);
      const hitPt = new THREE.Vector3(px, py, pz);
      if (stress >= comp.stressThreshold) {
        return shatterComponent(comp, hitPt, dir, stress);
      }
      return damageComponent(comp, stress * 2.8, dir.multiplyScalar(sp * 0.5), hitPt);
    }
    return null;
  }

  function damageComponent(comp, dmgAmount, impulseVec, hitPoint) {
    if (!comp || comp.state === 'broken') return null;
    const now = _now();
    comp.lastHitT = now;

    if (comp.state === 'supported') {
      comp.hp -= dmgAmount;
      // Darken damaged concrete visually as stress fractures accumulate
      const dmgFrac = Math.max(0.58, 0.60 + 0.40 * Math.max(0, comp.hp / comp.maxHp));
      _tintComponentInstance(comp, dmgFrac);

      if (comp.hp <= 0) {
        const impSpeed = impulseVec ? impulseVec.length() : 0;
        const isPanelOrCol = (comp.role === 'wall_panel' || comp.role === 'column_perimeter' || comp.role === 'column_interior');
        // High-stress blows above the component's concrete stress threshold shatter it into debris + bent/sheared rebar!
        if (isPanelOrCol && impSpeed >= comp.stressThreshold) {
          return shatterComponent(comp, hitPoint || comp.pos, impulseVec, impSpeed);
        }

        _breakComponentJoints(comp);
        const vel = impulseVec ? impulseVec.clone() : new THREE.Vector3(0, 1.5, 0);
        const angVel = new THREE.Vector3(
          (_hash(comp.instIdx * 3) - 0.5) * 4.2,
          (_hash(comp.instIdx * 7) - 0.5) * 3.0,
          (_hash(comp.instIdx * 11) - 0.5) * 4.2
        );
        _activateComponentDynamic(comp, vel, angVel);

        if (hitPoint && typeof fxDebris === 'function') fxDebris(hitPoint.x, hitPoint.y, hitPoint.z, 0x706a64, 10);
        if (hitPoint && typeof fxSparks === 'function') fxSparks(hitPoint.x, hitPoint.y, hitPoint.z);

        const stab = evaluateAssemblyStability(comp.assembly);
        return { detached: true, component: comp, stability: stab };
      }

      // Even partial damage weakens the column's load-bearing health & re-checks stability
      const stab = evaluateAssemblyStability(comp.assembly);
      return { detached: false, component: comp, stability: stab };
    } else if (comp.state === 'dynamic' && comp.body && impulseVec) {
      comp.settleTime = 0;
      comp.body.wakeUp();
      comp.body.velocity.x += impulseVec.x * 0.65;
      comp.body.velocity.y += impulseVec.y * 0.65;
      comp.body.velocity.z += impulseVec.z * 0.65;
      return { detached: true, component: comp, stability: null };
    }
    return null;
  }

  // Shatter only the fragile recessed glass pane of a wall panel (available from Lv 1!)
  function shatterComponentGlazing(comp, hitPoint) {
    if (!comp || comp.state === 'broken' || comp.glazeIdx < 0 || comp.glazingShattered) return false;
    comp.glazingShattered = true;
    if (_pools && _pools.glazing) {
      _scale.set(0, 0, 0);
      _m4.compose(comp.pos, comp.quat, _scale);
      _pools.glazing.setMatrixAt(comp.glazeIdx, _m4);
      _pools.glazing.instanceMatrix.needsUpdate = true;
    }
    const pt = hitPoint || comp.pos;
    if (pt) {
      if (typeof fxDebris === 'function') fxDebris(pt.x, pt.y, pt.z, 0x9ec8dc, 12);
      if (typeof fxSparks === 'function') fxSparks(pt.x, pt.y, pt.z);
    }
    if (typeof audioBreak === 'function') audioBreak();
    return true;
  }

  // Called by LMB TK Grab when player seizes an individual column, wall panel, or slab!
  function ripComponent(comp, hitPoint, hitNormal) {
    if (!comp) return null;
    if (comp.kind === 'graph_subpiece' && typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.ripSubPiece === 'function') {
      return STRUCTURAL_GRAPH.ripSubPiece(comp, hitPoint, hitNormal);
    }
    if (comp.state === 'broken') return null;
    if (comp.state === 'compound' && comp.compoundChunk) {
      const pt = hitPoint || comp.pos;
      const n = hitNormal || _up;
      _splitCompoundChunk(comp.compoundChunk, pt.x, pt.y, pt.z, n.x, n.y, n.z, 0);
      return comp;
    }
    _wakeNeighborsAround(comp.pos, comp.halfExtents, comp.body);
    if (comp.state === 'supported') {
      comp.hp = 0;
      _breakComponentJoints(comp);
      const pop = hitNormal ? hitNormal.clone().multiplyScalar(1.6) : new THREE.Vector3(0, 1.2, 0);
      _activateComponentDynamic(comp, pop, new THREE.Vector3(0.4, 0.3, 0.4));
      if (hitPoint && typeof fxDebris === 'function') fxDebris(hitPoint.x, hitPoint.y, hitPoint.z, 0x6f6a64, 12);
      if (hitPoint && typeof fxSparks === 'function') fxSparks(hitPoint.x, hitPoint.y, hitPoint.z);
      if (typeof audioBreak === 'function') audioBreak();
      if (typeof tkEncounterNoteCollateral === 'function') tkEncounterNoteCollateral(2);
      if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.onComponentDetached === 'function') {
        STRUCTURAL_GRAPH.onComponentDetached(comp, hitPoint);
      } else {
        evaluateAssemblyStability(comp.assembly);
      }
    }
    return comp;
  }

  // =========================================================================
  // 5B. WHOLE-BUILDING ROOT ASSEMBLY GRAB / LIFT / TILT / RELEASE / TOPPLE
  // =========================================================================
  function grabBuildingRoot(asm, hitPoint) {
    if (!asm) return null;
    const b = asm.building;

    // Collect all intact/supported members that move together with the root assembly
    const members = [];
    for (let i = 0; i < asm.components.length; i++) {
      const c = asm.components[i];
      if (c.state === 'supported') members.push(c);
    }
    if (!members.length) return null;

    // Break floor-0 foundation joints so the entire structure tears free from the ground!
    for (let i = 0; i < asm.joints.length; i++) {
      const j = asm.joints[i];
      if (j.isFoundation && j.intact) {
        j.intact = false;
        asm.brokenJointCount++;
      }
    }

    // Evict lifted building from Master Planner spatial registry so no invisible wall remains
    _evictBuildingSpatial(asm);
    _clearVoronoiForAssembly(asm);

    // Remove coarse static proxy & individual static colliders while carried as a root rigid body
    if (asm.proxyBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(asm.proxyBody); } catch (_) {}
      asm.proxyBody = null;
      if (b) b._colliderBody = null;
    }
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      for (let i = 0; i < members.length; i++) {
        const c = members[i];
        if (c.body && c.state === 'supported') {
          try { PHYS_WORLD.removeBody(c.body); } catch (_) {}
          c.body = null;
        }
      }
    }

    // Create/reuse kinematic root pivot body enclosing the building's structural OBB
    const rx = b.x;
    const ry = asm.gy + asm.roofY * 0.5;
    const rz = b.z;
    const rq = asm.initRootQuat.clone();

    if (asm.rootBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(asm.rootBody); } catch (_) {}
      asm.rootBody = null;
    }

    let rootBody = null;
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      rootBody = new CANNON.Body({
        mass: 0,
        material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
      });
      rootBody.type = CANNON.Body.KINEMATIC;
      rootBody.addShape(new CANNON.Box(new CANNON.Vec3(b.w * 0.5, asm.roofY * 0.5, b.d * 0.5)));
      rootBody.position.set(rx, ry, rz);
      rootBody.quaternion.set(rq.x, rq.y, rq.z, rq.w);
      rootBody.allowSleep = false;
      rootBody.collisionFilterGroup = 0; // kinematic carrier moves freely without fighting static ground
      rootBody.collisionFilterMask = 0;
      rootBody.userData = { structRoot: asm, tkGrabbable: true };
      PHYS_WORLD.addBody(rootBody);
      asm.rootBody = rootBody;
    }

    // Capture every component's exact offset in the root's local frame
    const invRootQ = rq.clone().invert();
    const rootPosV = new THREE.Vector3(rx, ry, rz);
    const heldMembers = [];
    let heldMass = 0;
    for (let i = 0; i < members.length; i++) {
      const c = members[i];
      c.state = 'held';
      const relPos = c.pos.clone().sub(rootPosV).applyQuaternion(invRootQ);
      const relQuat = invRootQ.clone().multiply(c.quat);
      heldMembers.push({ comp: c, relPos, relQuat });
      heldMass += c.mass;
    }

    asm.heldMembers = heldMembers;
    asm.rootHeld = true;
    asm.rootNode.position.set(rx, ry, rz);
    asm.rootNode.quaternion.copy(rq);

    // Foundation tear dust + sparks at the base (zero fake pebbles)
    if (typeof fxDebris === 'function') fxDebris(b.x, asm.gy + 1.0, b.z, 0x6f6a64, 24);
    if (typeof fxSparks === 'function') fxSparks(b.x, asm.gy + 0.9, b.z);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof shakeCamera === 'function') shakeCamera(0.42);

    return {
      assembly: asm,
      body: rootBody,
      dims: [b.w, asm.roofY, b.d],
      mass: heldMass,
      memberCount: heldMembers.length,
    };
  }

  // Synchronize all modular components (columns, slabs, walls, glazing, rebar) to the live root transform
  function syncBuildingRootTransform(asm) {
    if (!asm || !asm.rootHeld || !asm.rootBody || !asm.heldMembers) return;
    const rb = asm.rootBody;
    if (!_isFiniteCoord(rb.position.x) || !_isFiniteCoord(rb.position.y) || !_isFiniteCoord(rb.position.z) ||
        !_isFiniteCoord(rb.quaternion.x) || !_isFiniteCoord(rb.quaternion.y) || !_isFiniteCoord(rb.quaternion.z) || !_isFiniteCoord(rb.quaternion.w) ||
        (rb.quaternion.x === 0 && rb.quaternion.y === 0 && rb.quaternion.z === 0 && rb.quaternion.w === 0)) {
      if (asm._lastValidRootPos && asm._lastValidRootQuat) {
        rb.position.set(asm._lastValidRootPos.x, asm._lastValidRootPos.y, asm._lastValidRootPos.z);
        rb.quaternion.set(asm._lastValidRootQuat.x, asm._lastValidRootQuat.y, asm._lastValidRootQuat.z, asm._lastValidRootQuat.w);
      }
      rb.velocity.set(0, 0, 0);
      rb.angularVelocity.set(0, 0, 0);
      return;
    }
    if (!asm._lastValidRootPos) asm._lastValidRootPos = new THREE.Vector3();
    if (!asm._lastValidRootQuat) asm._lastValidRootQuat = new THREE.Quaternion();
    asm._lastValidRootPos.set(rb.position.x, rb.position.y, rb.position.z);
    asm._lastValidRootQuat.set(rb.quaternion.x, rb.quaternion.y, rb.quaternion.z, rb.quaternion.w);

    const rPos = _pos.set(rb.position.x, rb.position.y, rb.position.z);
    const rQuat = _quat.set(rb.quaternion.x, rb.quaternion.y, rb.quaternion.z, rb.quaternion.w);

    asm.rootNode.position.copy(rPos);
    asm.rootNode.quaternion.copy(rQuat);

    for (let i = 0; i < asm.heldMembers.length; i++) {
      const m = asm.heldMembers[i];
      const c = m.comp;
      if (c.state === 'broken') continue;
      c.pos.copy(m.relPos).applyQuaternion(rQuat).add(rPos);
      c.quat.copy(rQuat).multiply(m.relQuat);
      _writeComponentInstance(c);
    }
  }

  // Release or hurl a held building root: converts ALL carried components into independent dynamic
  // Cannon.js rigid bodies with exact rigid-body linear + angular velocities (v_i = v + w x r_i)
  // so the lifted/tilted structure slams down, topples, pancakes, and shatters naturally!
  function releaseBuildingRoot(asm, linVel, angVel) {
    if (!asm || !asm.rootHeld) return { releasedCount: 0 };
    syncBuildingRootTransform(asm);

    const rb = asm.rootBody;
    const rootPos = rb ? new THREE.Vector3(
      _isFiniteCoord(rb.position.x) ? rb.position.x : asm.rootNode.position.x,
      _isFiniteCoord(rb.position.y) ? rb.position.y : asm.rootNode.position.y,
      _isFiniteCoord(rb.position.z) ? rb.position.z : asm.rootNode.position.z
    ) : asm.rootNode.position.clone();

    const lv = linVel ? new THREE.Vector3(
      _isFiniteCoord(linVel.x) ? linVel.x : 0,
      _isFiniteCoord(linVel.y) ? linVel.y : 0,
      _isFiniteCoord(linVel.z) ? linVel.z : 0
    ) : (rb ? new THREE.Vector3(
      _isFiniteCoord(rb.velocity.x) ? rb.velocity.x : 0,
      _isFiniteCoord(rb.velocity.y) ? rb.velocity.y : 0,
      _isFiniteCoord(rb.velocity.z) ? rb.velocity.z : 0
    ) : new THREE.Vector3());

    const av = angVel ? new THREE.Vector3(
      _isFiniteCoord(angVel.x) ? angVel.x : 0,
      _isFiniteCoord(angVel.y) ? angVel.y : 0,
      _isFiniteCoord(angVel.z) ? angVel.z : 0
    ) : (rb ? new THREE.Vector3(
      _isFiniteCoord(rb.angularVelocity.x) ? rb.angularVelocity.x : 0,
      _isFiniteCoord(rb.angularVelocity.y) ? rb.angularVelocity.y : 0,
      _isFiniteCoord(rb.angularVelocity.z) ? rb.angularVelocity.z : 0
    ) : new THREE.Vector3());

    // CCD & Velocity Guard: massive building roots capped at 8.5 m/s throw speed, 1.2 rad/s angular speed
    const maxRootThrowSpd = 8.5;
    if (lv.length() > maxRootThrowSpd) lv.setLength(maxRootThrowSpd);
    const maxRootAngSpd = 1.2;
    if (av.length() > maxRootAngSpd) av.setLength(maxRootAngSpd);

    if (rb && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(rb); } catch (_) {}
    }
    asm.rootBody = null;
    asm.rootHeld = false;
    asm.physicsPromoted = true;
    asm.collapsed = true;
    asm.collapseFloor = 0;
    _evictBuildingSpatial(asm);
    _clearVoronoiForAssembly(asm);

    for (let fi = 0; fi < asm.floorBuckets.length; fi++) {
      asm.floorBuckets[fi].collapsed = true;
    }

    const members = asm.heldMembers || [];
    asm.heldMembers = null;

    let releasedCount = 0;
    const rel = new THREE.Vector3();
    const rotV = new THREE.Vector3();
    for (let i = 0; i < members.length; i++) {
      const c = members[i].comp;
      if (c.state === 'broken') continue;
      _breakComponentJoints(c);
      // Reset state to 'supported' momentarily so _activateComponentDynamic promotes it cleanly
      c.state = 'supported';
      rel.copy(c.pos).sub(rootPos);
      rotV.crossVectors(av, rel);
      const jitter = (_hash(c.instIdx * 19 + i) - 0.5) * 0.55;
      const compVel = new THREE.Vector3(
        lv.x + rotV.x + jitter,
        lv.y + rotV.y - (lv.y > 0.5 ? 0 : 0.4),
        lv.z + rotV.z - jitter
      );
      if (compVel.length() > 18.0) compVel.setLength(18.0);
      const compAng = new THREE.Vector3(
        av.x + jitter * 0.45,
        av.y + jitter * 0.30,
        av.z - jitter * 0.45
      );
      _activateComponentDynamic(c, compVel, compAng, true);
      releasedCount++;
    }
    _enforceDynamicBodyCap();

    if (typeof fxDebris === 'function') fxDebris(rootPos.x, Math.max(asm.gy + 1.5, rootPos.y * 0.6), rootPos.z, 0x6f6a64, 24);
    if (typeof shakeCamera === 'function') shakeCamera(0.48);
    return { releasedCount };
  }

  // Heavy-mode RMB shove on a building root: snaps foundation & lower-floor joints and applies
  // a massive overturning topple force across the entire modular tower in pushDir!
  function toppleBuildingRoot(asm, pushDir, hitPoint) {
    if (!asm) return null;
    const b = asm.building;
    const dir = pushDir ? pushDir.clone() : new THREE.Vector3(1, 0, 0);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(1, 0, 0);
    dir.normalize();

    promoteAssemblyToPhysics(asm);
    asm.collapsed = true;
    asm.collapseFloor = 0;
    _evictBuildingSpatial(asm);
    _clearVoronoiForAssembly(asm);
    asm.leanWorld.copy(dir);
    asm.tiltAxis.crossVectors(_up, dir).normalize();

    const baseY = asm.gy + 0.5;
    const tiltRate = 0.62;
    let launched = 0;

    for (let fl = 0; fl < asm.floors; fl++) {
      const fb = asm.floorBuckets[fl];
      fb.collapsed = true;
      const delaySec = fl * 0.05;
      for (let ci = 0; ci < fb.all.length; ci++) {
        const comp = fb.all[ci];
        _breakComponentJoints(comp);
        if (comp.state !== 'supported') continue;
        const hAbove = Math.max(0.5, comp.pos.y - baseY);
        const toppleHoriz = Math.min(11.0, 2.2 + hAbove * tiltRate * 0.52);
        const jitter = (_hash(comp.instIdx * 23 + fl) - 0.5) * 0.7;
        const vel = new THREE.Vector3(
          dir.x * toppleHoriz + jitter,
          -0.6 - fl * 0.25,
          dir.z * toppleHoriz - jitter
        );
        const angVel = new THREE.Vector3(
          asm.tiltAxis.x * tiltRate + jitter * 0.35,
          jitter * 0.2,
          asm.tiltAxis.z * tiltRate - jitter * 0.35
        );
        if (delaySec <= 0.001) _activateComponentDynamic(comp, vel, angVel);
        else _scheduleCollapseRelease(comp, delaySec, vel, angVel);
        launched++;
      }
    }

    if (typeof fxDebris === 'function') fxDebris(b.x, asm.gy + 2.5, b.z, 0x6f6a64, 26);
    if (typeof fxSparks === 'function') fxSparks(b.x, asm.gy + 2.0, b.z);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof shakeCamera === 'function') shakeCamera(0.50);
    return { collapsed: true, launched };
  }

  function applyRadialForce(ox, oy, oz, radius, maxR, mode, dt, wave) {
    if (!_assemblies.length) return;
    const isPull = (mode === 'pull');
    const hitSet = wave ? (wave._structHit || (wave._structHit = new Set())) : null;
    const reach = radius + 1.2;
    const dStep = Math.max(0.016, dt || 0.016);
    const affectedAssemblies = new Set();

    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      const b = asm.building;
      const bRad = Math.hypot(b.w * 0.5, b.d * 0.5) + reach + 1.0;
      if (Math.abs(ox - b.x) > bRad || Math.abs(oz - b.z) > bRad) continue;

      for (let ci = 0; ci < asm.components.length; ci++) {
        const comp = asm.components[ci];
        if (comp.state === 'broken') continue;

        const cp = comp.pos;
        const dx = cp.x - ox, dy = cp.y - oy, dz = cp.z - oz;
        const dist = Math.hypot(dx, dy, dz);
        const compRad = Math.max(comp.halfExtents.x, comp.halfExtents.y, comp.halfExtents.z);
        if (dist > reach + compRad) continue;

        const fall = Math.max(0.22, 1 - dist / Math.max(3, (maxR || 10) + compRad));
        const invD = dist > 1e-4 ? (1 / dist) : 1;

        if (comp.state === 'supported') {
          if (hitSet && hitSet.has(comp.id)) continue;
          if (hitSet) hitSet.add(comp.id);

          // Attached structural concrete/brick blocks are locked behind TK Lv 21+.
          // Below Lv 21, radial waves shatter recessed glazing panes cleanly while masonry holds!
          const structOpen = (typeof tkStructuralUnlocked !== 'function') || tkStructuralUnlocked();
          if (!structOpen) {
            if (comp.glazeIdx >= 0 && !comp.glazingShattered) {
              shatterComponentGlazing(comp, comp.pos);
              if (typeof awardTkStrainXp === 'function') awardTkStrainXp(4, comp, 2.5);
            }
            continue;
          }

          // Shockwave & tractor pull apply structural blast damage directly to columns, walls & slabs!
          const dmg = (isPull ? 36 : 58) * fall;
          const speed = (isPull ? -7.5 : 8.5) * fall;
          const imp = new THREE.Vector3(
            dx * invD * speed,
            Math.max(0.8, dy * invD * speed + (isPull ? 0.5 : 2.2)),
            dz * invD * speed
          );

          comp.hp -= dmg;
          _tintComponentInstance(comp, Math.max(0.58, 0.60 + 0.40 * Math.max(0, comp.hp / comp.maxHp)));
          if (comp.hp <= 0) {
            _breakComponentJoints(comp);
            _activateComponentDynamic(comp, imp, new THREE.Vector3(
              (_hash(comp.instIdx * 5) - 0.5) * 4.0,
              (_hash(comp.instIdx * 9) - 0.5) * 3.0,
              (_hash(comp.instIdx * 13) - 0.5) * 4.0
            ));
            if (typeof tkEncounterNoteCollateral === 'function') tkEncounterNoteCollateral(2);
          }
          affectedAssemblies.add(asm);
        } else if (comp.state === 'dynamic' && comp.body && comp.body.type === CANNON.Body.DYNAMIC) {
          comp.body.wakeUp();
          if (isPull) {
            const pullV = 18 * fall * dStep * 6;
            comp.body.velocity.x -= dx * invD * pullV;
            comp.body.velocity.y -= (dy * invD - 0.16) * pullV;
            comp.body.velocity.z -= dz * invD * pullV;
          } else {
            const pushV = (15 * fall) / Math.sqrt(Math.max(5, comp.mass) * 0.10);
            comp.body.velocity.x += dx * invD * pushV * dStep * 7;
            comp.body.velocity.y += (dy * invD * 0.45 + 0.40) * pushV * dStep * 7;
            comp.body.velocity.z += dz * invD * pushV * dStep * 7;
          }
        }
      }
    }

    affectedAssemblies.forEach((asm) => {
      evaluateAssemblyStability(asm);
    });
  }

  // =========================================================================
  // 6. FAST TWO-PHASE ANALYTIC ROTATED-OBB COMPONENT RAYCAST (TK TARGETING)
  // =========================================================================
  function _raycastOBB(origin, dir, cx, cy, cz, quat, hx, hy, hz, maxDist) {
    // Transform ray into component local frame using inverse quaternion
    const qx = -quat.x, qy = -quat.y, qz = -quat.z, qw = quat.w;
    const rotVec = (vx, vy, vz, out) => {
      const ix = qw * vx + qy * vz - qz * vy;
      const iy = qw * vy + qz * vx - qx * vz;
      const iz = qw * vz + qx * vy - qy * vx;
      const iw = -qx * vx - qy * vy - qz * vz;
      out.set(
        ix * qw + iw * -qx + iy * -qz - iz * -qy,
        iy * qw + iw * -qy + iz * -qx - ix * -qz,
        iz * qw + iw * -qz + ix * -qy - iy * -qx
      );
    };

    rotVec(origin.x - cx, origin.y - cy, origin.z - cz, _vA);
    rotVec(dir.x, dir.y, dir.z, _vB);

    let tMin = 0.05;
    let tMax = maxDist;
    let hitAxis = -1;
    let hitSign = 1;

    const oArr = [_vA.x, _vA.y, _vA.z];
    const dArr = [_vB.x, _vB.y, _vB.z];
    const eArr = [hx, hy, hz];

    for (let a = 0; a < 3; a++) {
      const oA = oArr[a], dA = dArr[a], ext = eArr[a];
      if (Math.abs(dA) < 1e-7) {
        if (oA < -ext || oA > ext) return null;
      } else {
        let t1 = (-ext - oA) / dA;
        let t2 = (ext - oA) / dA;
        let sgn = -1;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sgn = 1; }
        if (t1 > tMin) { tMin = t1; hitAxis = a; hitSign = sgn; }
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return null;
      }
    }
    if (hitAxis < 0 || tMin >= maxDist) return null;

    const lnx = hitAxis === 0 ? hitSign : 0;
    const lny = hitAxis === 1 ? hitSign : 0;
    const lnz = hitAxis === 2 ? hitSign : 0;
    const normal = new THREE.Vector3(lnx, lny, lnz).applyQuaternion(quat).normalize();
    return {
      dist: tMin,
      point: new THREE.Vector3(
        origin.x + dir.x * tMin,
        origin.y + dir.y * tMin,
        origin.z + dir.z * tMin
      ),
      normal,
    };
  }

  // Standard Grab Mode raycast: hits individual structural components (columns, slabs, wall panels),
  // exposed rusted steel rebar bundles (struct_rebar), AND fractured concrete debris (struct_debris)!
  function raycastComponents(origin, dir, maxDist) {
    if (!_assemblies.length && !_rebarPickables.length && !_debrisPickables.length) return null;
    const range = maxDist || 32;
    let bestT = range;
    let bestHit = null;

    // Phase 1: Coarse bounding sphere filter per building assembly -> individual components
    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      if (asm.rootHeld) continue; // whole building currently carried by root grab
      const b = asm.building;
      const cy = asm.gy + asm.roofY * 0.5;
      const toCx = b.x - origin.x, toCy = cy - origin.y, toCz = b.z - origin.z;
      const bRad = Math.hypot(b.w * 0.5, asm.roofY * 0.5, b.d * 0.5) + (asm.collapsed ? 14.0 : 2.5);
      const proj = toCx * dir.x + toCy * dir.y + toCz * dir.z;
      if (proj < -bRad || proj > bestT + bRad) continue;
      const perp2 = (toCx * toCx + toCy * toCy + toCz * toCz) - proj * proj;
      if (perp2 > bRad * bRad) continue;

      // Phase 2: Exact rotated-OBB raycast against every individual structural component
      for (let ci = 0; ci < asm.components.length; ci++) {
        const comp = asm.components[ci];
        if (comp.state === 'broken' || !comp.tkGrabbable) continue;
        const cp = comp.pos;
        const hit = _raycastOBB(
          origin, dir,
          cp.x, cp.y, cp.z, comp.quat,
          comp.halfExtents.x, comp.halfExtents.y, comp.halfExtents.z,
          bestT
        );
        if (hit && hit.dist < bestT) {
          bestT = hit.dist;
          bestHit = {
            kind: 'struct_comp',
            rec: comp,
            building: b,
            assembly: asm,
            tkGrabbable: true,
            tkTag: comp.tkTag,
            point: hit.point,
            normal: hit.normal,
            dist: hit.dist,
            mass: comp.mass,
            body: comp.body,
          };
        }
      }
    }

    // Phase 2b: Raycast pinned & dynamic localized Voronoi sub-pieces from STRUCTURAL_GRAPH
    if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.raycastSubPieces === 'function') {
      const subHit = STRUCTURAL_GRAPH.raycastSubPieces(origin, dir, bestT);
      if (subHit && subHit.dist < bestT) {
        bestT = subHit.dist;
        bestHit = subHit;
      }
    }

    // Phase 3: Raycast exposed rusted steel rebar stub bundles (individually TK-grabbable!)
    for (let i = 0; i < _rebarPickables.length; i++) {
      const rb = _rebarPickables[i];
      if (rb.dead || !rb.tkGrabbable) continue;
      const hit = _raycastOBB(
        origin, dir,
        rb.pos.x, rb.pos.y, rb.pos.z, rb.quat,
        rb.halfExtents.x, rb.halfExtents.y, rb.halfExtents.z,
        bestT
      );
      if (hit && hit.dist < bestT) {
        bestT = hit.dist;
        bestHit = {
          kind: 'struct_rebar',
          rec: rb,
          assembly: rb.assembly,
          tkGrabbable: true,
          tkTag: rb.tkTag,
          point: hit.point,
          normal: hit.normal,
          dist: hit.dist,
          mass: rb.mass,
          body: rb.body,
        };
      }
    }

    // Phase 4: Raycast fractured concrete debris chunks (individually TK-grabbable!)
    for (let i = 0; i < _debrisPickables.length; i++) {
      const db = _debrisPickables[i];
      if (db.dead || !db.tkGrabbable) continue;
      const hit = _raycastOBB(
        origin, dir,
        db.pos.x, db.pos.y, db.pos.z, db.quat,
        db.halfExtents.x, db.halfExtents.y, db.halfExtents.z,
        bestT
      );
      if (hit && hit.dist < bestT) {
        bestT = hit.dist;
        bestHit = {
          kind: 'struct_debris',
          rec: db,
          tkGrabbable: true,
          tkTag: db.tkTag,
          point: hit.point,
          normal: hit.normal,
          dist: hit.dist,
          mass: db.mass,
          body: db.body,
        };
      }
    }

    return bestHit;
  }

  // Heavy-Pull / Whole-Building Mode raycast: targets the building root assembly OBB
  // so the player can grab, lift, tilt, carry, or topple entire modular structures!
  function raycastBuildingRoots(origin, dir, maxDist) {
    if (!_assemblies.length) return null;
    const range = maxDist || 36;
    let bestT = range;
    let bestHit = null;

    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      if (!asm.tkGrabbable) continue;
      // Only target buildings that still have upright/supported structure (or are currently held)
      let hasIntact = asm.rootHeld;
      if (!hasIntact) {
        for (let ci = 0; ci < asm.components.length; ci++) {
          if (asm.components[ci].state === 'supported') { hasIntact = true; break; }
        }
      }
      if (!hasIntact) continue;

      const b = asm.building;
      const cx = asm.rootBody ? asm.rootBody.position.x : b.x;
      const cy = asm.rootBody ? asm.rootBody.position.y : (asm.gy + asm.roofY * 0.5);
      const cz = asm.rootBody ? asm.rootBody.position.z : b.z;
      const q = asm.rootBody
        ? _quat.set(asm.rootBody.quaternion.x, asm.rootBody.quaternion.y, asm.rootBody.quaternion.z, asm.rootBody.quaternion.w)
        : asm.initRootQuat;

      const bRad = Math.hypot(b.w * 0.5, asm.roofY * 0.5, b.d * 0.5) + 1.5;
      const toCx = cx - origin.x, toCy = cy - origin.y, toCz = cz - origin.z;
      const proj = toCx * dir.x + toCy * dir.y + toCz * dir.z;
      if (proj < -bRad || proj > bestT + bRad) continue;
      const perp2 = (toCx * toCx + toCy * toCy + toCz * toCz) - proj * proj;
      if (perp2 > bRad * bRad) continue;

      const hit = _raycastOBB(
        origin, dir,
        cx, cy, cz, q,
        b.w * 0.5, asm.roofY * 0.5, b.d * 0.5,
        bestT
      );
      if (hit && hit.dist < bestT) {
        bestT = hit.dist;
        bestHit = {
          kind: 'struct_root',
          rec: asm,
          assembly: asm,
          building: b,
          rootNode: asm.rootNode,
          tkGrabbable: true,
          tkTag: asm.tkTag,
          point: hit.point,
          normal: hit.normal,
          dist: hit.dist,
          mass: asm.totalMass,
          body: asm.rootBody || asm.proxyBody,
        };
      }
    }

    return bestHit;
  }

  // =========================================================================
  // 7. PER-FRAME PHYSICS SYNC, STAGGERED PANCAKE RELEASE & GROUND ANCHORING
  // =========================================================================
  // Helper: apply progressive momentum damping + gravity-validated sleeping threshold to a dynamic rubble body.
  // Returns true if the body fell below the map boundary and should be despawned immediately.
  function _dampAndSleepBody(rec, body, halfExtents, stepDt, airDrag, spinDrag, sleepSpeed, bounceK, now) {
    const bp = body.position;
    const hasValidator = (typeof validateBodyGravitySupport === 'function');

    // Skip sleeping/clamping while actively carried or pinned (KINEMATIC) by telekinesis
    const isHeld = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === rec);
    if (isHeld || body.type !== CANNON.Body.DYNAMIC || body.mass <= 0) {
      rec.settleTime = 0;
      return false;
    }
    if (body.invMass === 0 || body.invMassSolve === 0) {
      if (typeof body.updateMassProperties === 'function') body.updateMassProperties();
    }

    // Fast map-boundary void check
    if (!isFinite(bp.x + bp.y + bp.z) || bp.y < -20.0 || Math.abs(bp.x) > 1650 || Math.abs(bp.z) > 1650) {
      return true;
    }

    // Keep Cannon's native sleep timer disabled so thrown blocks cannot freeze at an arc apex;
    // explicit body.sleep() below is the sole sleep transition once grounded/supported.
    if (body.allowSleep) body.allowSleep = false;

    // Periodic downward validation for bodies already in SLEEPING (staggered every 12 frames;
    // _wakeNeighborsAround also wakes sleepers immediately whenever a neighbor is removed/grabbed).
    if (body.sleepState === CANNON.Body.SLEEPING) {
      rec._dynAge = (rec._dynAge || 0) + stepDt;
      if (hasValidator) {
        rec._sleepChk = ((rec._sleepChk || 0) + 1) % 12;
        if (rec._sleepChk !== 0) return false;
        const gv = validateBodyGravitySupport(body);
        if (gv.outOfBounds) return true;
        if (!gv.supported) {
          body.wakeUp();
          body.timeLastSleepy = 0;
          rec.settleTime = 0;
          rec._syncedSleeping = false;
          if (body.velocity.y > -0.15) body.velocity.y = Math.min(body.velocity.y, -0.35);
        } else {
          return false;
        }
      } else {
        return false;
      }
    }

    rec._syncedSleeping = false;

    // Ground / sidewalk contact anchoring + inelastic concrete impact bounce + heavy contact friction
    // Use actual rotated world-space AABB vertical half-extent so upright base columns/walls
    // clamp cleanly at terrain without sinking OR falsely flagging onGround while suspended!
    const groundY = (typeof surfaceHeightAt === 'function' ? surfaceHeightAt(bp.x, bp.z) : 0);
    if (bp.y < groundY - 8.0) return true;

    if (body.aabbNeedsUpdate || !body.aabb || !isFinite(body.aabb.lowerBound.y)) {
      if (typeof body.computeAABB === 'function') body.computeAABB();
    }
    const minHe = Math.min(halfExtents.x, halfExtents.y, halfExtents.z);
    const aabbHalfY = (body.aabb && isFinite(body.aabb.upperBound.y - body.aabb.lowerBound.y))
      ? Math.max(minHe * 0.85, (body.aabb.upperBound.y - body.aabb.lowerBound.y) * 0.5)
      : minHe;
    const isTallUpright = (aabbHalfY > minHe * 1.55);
    const minCenterY = groundY + aabbHalfY * 0.94;
    let onGround = false;
    if (bp.y <= minCenterY + 0.05) {
      onGround = true;
      if (bp.y < minCenterY) {
        bp.y = minCenterY;
        body.aabbNeedsUpdate = true;
      }
      if (body.velocity.y < -3.8 && now - (rec.lastHitT || -10) > 0.35) {
        rec.lastHitT = now;
        if (typeof fxDebris === 'function') fxDebris(bp.x, groundY + 0.25, bp.z, 0x6c6862, 4);
      }
      if (body.velocity.y < 0) {
        const rebound = (Math.abs(body.velocity.y) >= 4.0) ? (-body.velocity.y * bounceK) : 0;
        body.velocity.y = rebound > 0.35 ? rebound : 0;
      }
      // Tall upright columns/walls must keep overturning angular momentum so they
      // can buckle and topple flat during collapse instead of freezing upright!
      if (isTallUpright) {
        body.velocity.x *= 0.88;
        body.velocity.z *= 0.88;
        body.angularVelocity.scale(0.95, body.angularVelocity);
      } else {
        body.velocity.x *= 0.68;
        body.velocity.z *= 0.68;
        body.angularVelocity.scale(0.68, body.angularVelocity);
      }
    }

    // Progressive low-speed pile damping + gravity-validated sleeping threshold (eliminates jitter & floating!)
    const linSp = Math.hypot(body.velocity.x, body.velocity.y, body.velocity.z);
    const angSp = Math.hypot(body.angularVelocity.x, body.angularVelocity.y, body.angularVelocity.z);

    if (linSp < sleepSpeed * 2.1 && angSp < sleepSpeed * 2.6 && Math.abs(body.velocity.y) < 0.35) {
      const gv = (!onGround && hasValidator) ? validateBodyGravitySupport(body) : { supported: onGround, outOfBounds: false };
      if (gv.outOfBounds) return true;

      if (gv.supported) {
        const slowDamp = Math.exp(-stepDt * 3.8);
        body.velocity.x *= slowDamp;
        body.velocity.z *= slowDamp;
        if (onGround && Math.abs(body.velocity.y) < 0.30) body.velocity.y = 0;
        body.angularVelocity.scale(slowDamp, body.angularVelocity);

        if (linSp < sleepSpeed && angSp < sleepSpeed * 1.45) {
          rec.settleTime = (rec.settleTime || 0) + stepDt;
          if (rec.settleTime >= SETTLE_SLEEP_TIME) {
            body.velocity.set(0, 0, 0);
            body.angularVelocity.set(0, 0, 0);
            body.force.set(0, 0, 0);
            body.torque.set(0, 0, 0);
            rec._sleepChk = (rec.id ? (rec.id.length * 7) : 1) % 12;
            if (typeof body.sleep === 'function') body.sleep();
          }
        } else {
          rec.settleTime = Math.max(0, (rec.settleTime || 0) - stepDt * 2.0);
        }
      } else {
        // Suspended above terrain with no downward support -> prevent sleeping & keep active gravity!
        // Do NOT kill upward arc velocity when rising toward apex; only nudge if stalled near 0.
        rec.settleTime = 0;
        body.timeLastSleepy = 0;
        body.sleepState = CANNON.Body.AWAKE;
        if (body.velocity.y <= 0.05 && body.velocity.y > -0.15) body.velocity.y = -0.35;
      }
    } else {
      rec.settleTime = Math.max(0, (rec.settleTime || 0) - stepDt * 2.0);
    }
    return false;
  }

  // Cleanly despawn any structural component, debris chunk, or rebar body dropped below map bounds
  function despawnBody(body) {
    if (!body || !body.userData) return false;
    const ud = body.userData;
    if (ud.structCompound) {
      const ch = ud.structCompound;
      if (!ch.disposed) {
        ch.disposed = true;
        const ci = _compoundChunks.indexOf(ch);
        if (ci >= 0) _compoundChunks.splice(ci, 1);
        if (ch.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
          try { PHYS_WORLD.removeBody(ch.body); } catch (_) {}
        }
        ch.body = null;
        for (let i = 0; i < ch.members.length; i++) {
          const c = ch.members[i].comp;
          c.compoundChunk = null;
          c.body = null;
          c.state = 'broken';
          _writeComponentInstance(c);
        }
      }
      return true;
    }
    if (ud.structComp) {
      const comp = ud.structComp;
      comp.state = 'broken';
      _wakeNeighborsAround(comp.pos, comp.halfExtents, comp.body);
      if (comp.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(comp.body); } catch (_) {}
      }
      comp.body = null;
      _writeComponentInstance(comp);
      const di = _dynamicComps.indexOf(comp);
      if (di >= 0) _dynamicComps.splice(di, 1);
      return true;
    }
    if (ud.structDebris) {
      const db = ud.structDebris;
      db.dead = true;
      _wakeNeighborsAround(db.pos, db.halfExtents, db.body);
      if (db.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(db.body); } catch (_) {}
      }
      db.body = null;
      if (db.mesh && db.mesh.parent) db.mesh.parent.remove(db.mesh);
      const di = _debrisPickables.indexOf(db);
      if (di >= 0) _debrisPickables.splice(di, 1);
      return true;
    }
    if (ud.structRebar) {
      const rb = ud.structRebar;
      rb.dead = true;
      if (rb.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(rb.body); } catch (_) {}
      }
      rb.body = null;
      const gi = _jointRebarStubs.indexOf(rb.mesh);
      if (gi >= 0) _jointRebarStubs.splice(gi, 1);
      if (rb.mesh && rb.mesh.parent) rb.mesh.parent.remove(rb.mesh);
      const ri = _rebarPickables.indexOf(rb);
      if (ri >= 0) _rebarPickables.splice(ri, 1);
      return true;
    }
    return false;
  }

  function updateStructuralAssemblies(dt) {
    const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
    _simTime += stepDt;
    const now = _simTime;

    // 7.0. Process queued high-stress Cannon.js collision impacts & compound splits safely post-step
    _processPendingImpacts();
    _processPendingCompoundSplits();
    if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.update === 'function') {
      STRUCTURAL_GRAPH.update(stepDt);
    }

    // 7.1. Sync any currently held whole-building root assemblies right after Cannon.js physics steps
    for (let a = 0; a < _assemblies.length; a++) {
      const asm = _assemblies[a];
      if (!asm.rootHeld) continue;
      syncBuildingRootTransform(asm);
      if (asm.rootBody && typeof sweepHeavyCrush === 'function') {
        const b = asm.building;
        sweepHeavyCrush(asm.rootBody, b.w * 0.5, asm.roofY * 0.5, b.d * 0.5, {
          isStruct: true, isHeavy: true, falling: asm.rootBody.velocity.y < -0.5, overhead: true,
        });
      }
    }

    // 7a. Release staggered upper-floor pancake collapse components on schedule
    let releasedScheduled = false;
    for (let i = _pendingCollapses.length - 1; i >= 0; i--) {
      const p = _pendingCollapses[i];
      if (now >= p.releaseAt) {
        _pendingCollapses.splice(i, 1);
        if (p.comp.state === 'supported') {
          _activateComponentDynamic(p.comp, p.vel, p.angVel, true);
          releasedScheduled = true;
        }
      }
    }
    if (releasedScheduled) _enforceDynamicBodyCap();

    // 7a2. Release groaned upper-story compound collapse chunks on schedule
    for (let i = _pendingCompoundCollapses.length - 1; i >= 0; i--) {
      const pc = _pendingCompoundCollapses[i];
      if (now >= pc.releaseAt) {
        _pendingCompoundCollapses.splice(i, 1);
        _activateCompoundChunk(pc);
      }
    }

    // 7a3. Sync active compound upper-story collapse chunks to InstancedMesh pools (zero allocs)
    for (let i = _compoundChunks.length - 1; i >= 0; i--) {
      const ch = _compoundChunks[i];
      if (ch.disposed || !ch.body) { _compoundChunks.splice(i, 1); continue; }
      const body = ch.body;
      const bp = body.position, bq = body.quaternion;
      if (!_isFiniteCoord(bp.x) || !_isFiniteCoord(bp.y) || !_isFiniteCoord(bp.z) ||
          !_isFiniteCoord(bq.x) || !_isFiniteCoord(bq.y) || !_isFiniteCoord(bq.z) || !_isFiniteCoord(bq.w) ||
          (bq.x === 0 && bq.y === 0 && bq.z === 0 && bq.w === 0)) {
        _compoundChunks.splice(i, 1);
        continue;
      }
      const oob = (body.type === CANNON.Body.DYNAMIC)
        ? _dampAndSleepBody(ch, body, ch.halfExtents, stepDt, 1, 1, COMP_SLEEP_SPEED, 0.02, now)
        : false;
      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }
      const isSleeping = (body.sleepState === CANNON.Body.SLEEPING);
      if (isSleeping && ch._syncedSleeping) continue;
      _pos.set(bp.x, bp.y, bp.z);
      _quat.set(bq.x, bq.y, bq.z, bq.w);
      for (let mi = 0; mi < ch.members.length; mi++) {
        const m = ch.members[mi];
        const c = m.comp;
        if (c.state === 'broken') continue;
        c.pos.copy(m.relPos).applyQuaternion(_quat).add(_pos);
        c.quat.copy(_quat).multiply(m.relQuat);
        _writeComponentInstance(c);
      }
      ch._syncedSleeping = isSleeping;
    }

    // 7b. Sync dynamic Cannon.js structural bodies back into the InstancedMesh pools
    const compAirDrag = Math.exp(-stepDt * 0.12);
    const compSpinDrag = Math.exp(-stepDt * 0.18);
    const debAirDrag = Math.exp(-stepDt * 0.55);
    const debSpinDrag = Math.exp(-stepDt * 0.85);

    for (let i = _dynamicComps.length - 1; i >= 0; i--) {
      const comp = _dynamicComps[i];
      if (comp.state === 'broken' || !comp.body) {
        _dynamicComps.splice(i, 1);
        continue;
      }
      const body = comp.body;
      const bp = body.position;
      const bq = body.quaternion;

      // Transform Validation Pass: NaN / Infinity / Null Quaternion Check
      if (!_isFiniteCoord(bp.x) || !_isFiniteCoord(bp.y) || !_isFiniteCoord(bp.z) ||
          !_isFiniteCoord(bq.x) || !_isFiniteCoord(bq.y) || !_isFiniteCoord(bq.z) || !_isFiniteCoord(bq.w) ||
          (bq.x === 0 && bq.y === 0 && bq.z === 0 && bq.w === 0)) {
        if (comp._lastValidPos && comp._lastValidQuat) {
          bp.set(comp._lastValidPos.x, comp._lastValidPos.y, comp._lastValidPos.z);
          bq.set(comp._lastValidQuat.x, comp._lastValidQuat.y, comp._lastValidQuat.z, comp._lastValidQuat.w);
        }
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        continue;
      }

      let oob = false;
      if (body.type === CANNON.Body.DYNAMIC) {
        oob = _dampAndSleepBody(comp, body, comp.halfExtents, stepDt, compAirDrag, compSpinDrag, COMP_SLEEP_SPEED, 0.02, now);
      }

      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }

      // Skip redundant GPU instance-matrix upload when body is already sleeping & synced
      const isSleeping = (body.sleepState === CANNON.Body.SLEEPING);
      if (isSleeping && comp._syncedSleeping) {
        if (_dynamicComps.length > 48 && (comp._dynAge || 0) > RUBBLE_MAX_AGE && !_hasDynamicAbove(comp)) {
          const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === comp);
          if (!held) { _startFadeComp(comp, true); continue; }
        }
        continue;
      }
      comp.pos.set(bp.x, bp.y, bp.z);
      comp.quat.set(bq.x, bq.y, bq.z, bq.w);
      _writeComponentInstance(comp);
      comp._syncedSleeping = isSleeping;
      if (!isSleeping && body.type === CANNON.Body.DYNAMIC && typeof sweepHeavyCrush === 'function') {
        sweepHeavyCrush(body, comp.halfExtents.x, comp.halfExtents.y, comp.halfExtents.z, {
          mass: comp.mass || 600, isStruct: true, isHeavy: true, falling: body.velocity.y < -0.5,
        });
      }
    }

    // 7c. Sync dynamic exposed rebar bundles (when torn free by TK)
    for (let i = _rebarPickables.length - 1; i >= 0; i--) {
      const rb = _rebarPickables[i];
      if (rb.dead) { _rebarPickables.splice(i, 1); continue; }
      if (!rb.body) continue;
      const body = rb.body;
      const bp = body.position;
      const bq = body.quaternion;

      if (!_isFiniteCoord(bp.x) || !_isFiniteCoord(bp.y) || !_isFiniteCoord(bp.z) ||
          !_isFiniteCoord(bq.x) || !_isFiniteCoord(bq.y) || !_isFiniteCoord(bq.z) || !_isFiniteCoord(bq.w) ||
          (bq.x === 0 && bq.y === 0 && bq.z === 0 && bq.w === 0)) {
        if (rb._lastValidPos && rb._lastValidQuat) {
          bp.set(rb._lastValidPos.x, rb._lastValidPos.y, rb._lastValidPos.z);
          bq.set(rb._lastValidQuat.x, rb._lastValidQuat.y, rb._lastValidQuat.z, rb._lastValidQuat.w);
        }
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        continue;
      }
      if (!rb._lastValidPos) rb._lastValidPos = new THREE.Vector3();
      if (!rb._lastValidQuat) rb._lastValidQuat = new THREE.Quaternion();
      rb._lastValidPos.set(bp.x, bp.y, bp.z);
      rb._lastValidQuat.set(bq.x, bq.y, bq.z, bq.w);

      let oob = false;
      if (body.type === CANNON.Body.DYNAMIC) {
        oob = _dampAndSleepBody(rb, body, rb.halfExtents, stepDt, debAirDrag, debSpinDrag, DEBRIS_SLEEP_SPEED, 0.14, now);
      }
      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }
      rb.pos.set(bp.x, bp.y, bp.z);
      rb.quat.set(bq.x, bq.y, bq.z, bq.w);
      if (rb.mesh) {
        rb.mesh.position.copy(rb.pos);
        rb.mesh.quaternion.copy(rb.quat);
      }
    }

    // 7d. Sync dynamic fractured concrete debris chunks
    for (let i = _debrisPickables.length - 1; i >= 0; i--) {
      const db = _debrisPickables[i];
      if (db.dead) { _debrisPickables.splice(i, 1); continue; }
      if (!db.body) continue;
      const body = db.body;
      const bp = body.position;
      const bq = body.quaternion;

      if (!_isFiniteCoord(bp.x) || !_isFiniteCoord(bp.y) || !_isFiniteCoord(bp.z) ||
          !_isFiniteCoord(bq.x) || !_isFiniteCoord(bq.y) || !_isFiniteCoord(bq.z) || !_isFiniteCoord(bq.w) ||
          (bq.x === 0 && bq.y === 0 && bq.z === 0 && bq.w === 0)) {
        if (db._lastValidPos && db._lastValidQuat) {
          bp.set(db._lastValidPos.x, db._lastValidPos.y, db._lastValidPos.z);
          bq.set(db._lastValidQuat.x, db._lastValidQuat.y, db._lastValidQuat.z, db._lastValidQuat.w);
        }
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        continue;
      }
      if (!db._lastValidPos) db._lastValidPos = new THREE.Vector3();
      if (!db._lastValidQuat) db._lastValidQuat = new THREE.Quaternion();
      db._lastValidPos.set(bp.x, bp.y, bp.z);
      db._lastValidQuat.set(bq.x, bq.y, bq.z, bq.w);

      let oob = false;
      if (body.type === CANNON.Body.DYNAMIC) {
        oob = _dampAndSleepBody(db, body, db.halfExtents, stepDt, debAirDrag, debSpinDrag, DEBRIS_SLEEP_SPEED, 0.02, now);
      }
      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }
      if (body.sleepState === CANNON.Body.SLEEPING && _debrisPickables.length > 20 && (db._dynAge || 0) > RUBBLE_MAX_AGE * 0.7) {
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === db);
        if (!held) { _startFadeDebris(db); continue; }
      }
      db.pos.set(bp.x, bp.y, bp.z);
      db.quat.set(bq.x, bq.y, bq.z, bq.w);
      if (db.mesh) {
        db.mesh.position.copy(db.pos);
        db.mesh.quaternion.copy(db.quat);
      }
    }

    // 7e. Gracefully fade/shrink excess old loose rubble & debris out of the world
    if (_dynamicComps.length > MAX_DYNAMIC_BODIES) _enforceDynamicBodyCap();
    for (let i = _fadingComps.length - 1; i >= 0; i--) {
      const comp = _fadingComps[i];
      comp.fadeT = (comp.fadeT || 0) + stepDt;
      const frac = Math.min(1, comp.fadeT / RUBBLE_FADE_DUR);
      if (frac >= 1) {
        comp.state = 'broken';
        comp.fadingOut = false;
        comp.fadeScale = 1.0;
        _writeComponentInstance(comp);
        _fadingComps.splice(i, 1);
      } else {
        comp.fadeScale = Math.max(0.03, 1 - frac * 0.97);
        _writeComponentInstance(comp);
      }
    }
    for (let i = _fadingDebris.length - 1; i >= 0; i--) {
      const db = _fadingDebris[i];
      db.fadeT = (db.fadeT || 0) + stepDt;
      const frac = Math.min(1, db.fadeT / RUBBLE_FADE_DUR);
      if (frac >= 1) {
        if (db.mesh && db.mesh.parent) db.mesh.parent.remove(db.mesh);
        _fadingDebris.splice(i, 1);
      } else if (db.mesh && db._baseScale) {
        const s = Math.max(0.03, 1 - frac * 0.97);
        db.mesh.scale.set(db._baseScale.x * s, db._baseScale.y * s, db._baseScale.z * s);
        db.mesh.position.y = (db._baseY || db.mesh.position.y) - frac * 0.35;
      }
    }
  }

  // =========================================================================
  // 8. CLEAN DISPOSAL & FULL RESET
  // =========================================================================
  function _clearPickableRebarAndDebris() {
    for (let i = 0; i < _rebarPickables.length; i++) {
      const rb = _rebarPickables[i];
      rb.dead = true;
      if (rb.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(rb.body); } catch (_) {}
        rb.body = null;
      }
      if (rb.mesh && rb.mesh.parent) rb.mesh.parent.remove(rb.mesh);
      if (rb.mesh) rb.mesh.traverse((o) => { if (o.geometry) try { o.geometry.dispose(); } catch (_) {} });
    }
    _rebarPickables.length = 0;
    _jointRebarStubs.length = 0;

    for (let i = 0; i < _debrisPickables.length; i++) {
      const db = _debrisPickables[i];
      db.dead = true;
      if (db.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(db.body); } catch (_) {}
        db.body = null;
      }
      if (db.mesh && db.mesh.parent) db.mesh.parent.remove(db.mesh);
    }
    _debrisPickables.length = 0;

    for (let i = 0; i < _fadingDebris.length; i++) {
      const db = _fadingDebris[i];
      if (db.mesh && db.mesh.parent) db.mesh.parent.remove(db.mesh);
    }
    _fadingDebris.length = 0;
    _fadingComps.length = 0;
  }

  function disposeStructuralAssemblies() {
    _simTime = 0;
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      for (let a = 0; a < _assemblies.length; a++) {
        const asm = _assemblies[a];
        if (asm.proxyBody) {
          try { PHYS_WORLD.removeBody(asm.proxyBody); } catch (_) {}
          asm.proxyBody = null;
        }
        if (asm.rootBody) {
          try { PHYS_WORLD.removeBody(asm.rootBody); } catch (_) {}
          asm.rootBody = null;
        }
        asm.rootHeld = false;
        asm.heldMembers = null;
        for (let ci = 0; ci < asm.components.length; ci++) {
          const c = asm.components[ci];
          if (c.body) {
            try { PHYS_WORLD.removeBody(c.body); } catch (_) {}
            c.body = null;
          }
        }
      }
    }

    _clearPickableRebarAndDebris();
    if (_dynRoot && _dynRoot.parent) _dynRoot.parent.remove(_dynRoot);
    _dynRoot = null;

    // Cleanly dispose every InstancedMesh pool geometry and cloned material
    if (_pools) {
      const disposedGeos = new Set();
      const disposedMats = new Set();
      const poolKeys = Object.keys(_pools);
      for (let i = 0; i < poolKeys.length; i++) {
        const p = _pools[poolKeys[i]];
        if (!p) continue;
        if (p.parent) p.parent.remove(p);
        if (p.geometry && !disposedGeos.has(p.geometry)) {
          disposedGeos.add(p.geometry);
          if (typeof p.geometry.dispose === 'function') {
            try { p.geometry.dispose(); } catch (_) {}
          }
        }
        const mats = Array.isArray(p.material) ? p.material : [p.material];
        for (let mi = 0; mi < mats.length; mi++) {
          const m = mats[mi];
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
              MAT_PIPELINE_SYNC_MATS.delete(m);
            }
            if (typeof m.dispose === 'function') {
              try { m.dispose(); } catch (_) {}
            }
          }
        }
        if (typeof p.dispose === 'function') {
          try { p.dispose(); } catch (_) {}
        }
      }
      _pools = null;
    }

    for (let i = _compoundChunks.length - 1; i >= 0; i--) {
      const ch = _compoundChunks[i];
      ch.disposed = true;
      if (ch.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(ch.body); } catch (_) {}
      }
      ch.body = null;
    }
    _compoundChunks.length = 0;
    _pendingCompoundCollapses.length = 0;
    _pendingCompoundSplits.length = 0;

    if (_fractureKits) {
      for (const k of ['wall_panel', 'slab', 'column']) {
        const list = _fractureKits[k];
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          if (list[i] && list[i].geo && list[i].geo.dispose) {
            try { list[i].geo.dispose(); } catch (_) {}
          }
        }
      }
      _fractureKits = null;
    }
    _shardExtMatCache.forEach((arr) => {
      const m = arr && arr[0];
      if (m && m !== _debrisMat) {
        if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
          MAT_PIPELINE_SYNC_MATS.delete(m);
        }
        try { m.dispose(); } catch (_) {}
      }
    });
    _shardExtMatCache.clear();
    if (_debrisMat) {
      if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
        MAT_PIPELINE_SYNC_MATS.delete(_debrisMat);
      }
      try { _debrisMat.dispose(); } catch (_) {}
      _debrisMat = null;
    }

    _assemblies.length = 0;
    _assemblyById.clear();
    _dynamicComps.length = 0;
    _pendingCollapses.length = 0;
    _pendingImpacts.length = 0;
  }

  function restoreAssembly(asm) {
    if (!asm) return false;
    if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.clearAssembly === 'function') {
      STRUCTURAL_GRAPH.clearAssembly(asm);
    }
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      if (asm.rootBody) {
        try { PHYS_WORLD.removeBody(asm.rootBody); } catch (_) {}
        asm.rootBody = null;
      }
    }
    asm.rootHeld = false;
    asm.heldMembers = null;
    if (asm.rootNode) {
      asm.rootNode.position.copy(asm.initRootPos);
      asm.rootNode.quaternion.copy(asm.initRootQuat);
    }
    for (let i = _compoundChunks.length - 1; i >= 0; i--) {
      const ch = _compoundChunks[i];
      if (ch.assembly === asm) {
        ch.disposed = true;
        if (ch.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
          try { PHYS_WORLD.removeBody(ch.body); } catch (_) {}
        }
        ch.body = null;
        _compoundChunks.splice(i, 1);
      }
    }
    for (let i = _pendingCompoundCollapses.length - 1; i >= 0; i--) {
      if (_pendingCompoundCollapses[i].asm === asm) _pendingCompoundCollapses.splice(i, 1);
    }
    for (let ci = 0; ci < asm.components.length; ci++) {
      const c = asm.components[ci];
      if (c.body && !c.compoundChunk && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(c.body); } catch (_) {}
      }
      c.compoundChunk = null;
      c.body = null;
      const di = _dynamicComps.indexOf(c);
      if (di >= 0) _dynamicComps.splice(di, 1);
      c.state = 'supported';
      c.shattered = false;
      c.glazingShattered = false;
      c.fadingOut = false;
      c.fadeT = 0;
      c.fadeScale = 1.0;
      c.settleTime = 0;
      c.hp = c.maxHp;
      c.pos.copy(c.initPos);
      c.quat.copy(c.initQuat);
      _writeComponentInstance(c);
      _tintComponentInstance(c, 1.0);
    }
    for (let ji = 0; ji < asm.joints.length; ji++) {
      asm.joints[ji].intact = true;
    }
    for (let fi = 0; fi < asm.floorBuckets.length; fi++) {
      asm.floorBuckets[fi].collapsed = false;
    }
    asm.brokenJointCount = 0;
    asm.physicsPromoted = false;
    asm.collapsed = false;
    asm.collapseFloor = -1;
    asm.destroyedAt = -1;
    if (asm.building) asm.building.collapsed = false;

    if (asm._band4Aabb) {
      const b = asm.building;
      asm._band4Aabb.minX = b.x - b.w * 0.5;
      asm._band4Aabb.maxX = b.x + b.w * 0.5;
      asm._band4Aabb.minZ = b.z - b.d * 0.5;
      asm._band4Aabb.maxZ = b.z + b.d * 0.5;
      asm._band4Aabb.y0 = asm.gy;
      asm._band4Aabb.y1 = asm.gy + asm.roofY;
    }

    if (!asm.proxyBody && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      const b = asm.building;
      const body = new CANNON.Body({ mass: 0 });
      body.collisionFilterGroup = typeof CANNON_GROUP_BUILDING !== 'undefined' ? CANNON_GROUP_BUILDING : 1;
      body.collisionFilterMask = typeof CANNON_GROUP_BUILDING !== 'undefined' ? ~CANNON_GROUP_BUILDING : -1;
      body.addShape(new CANNON.Box(new CANNON.Vec3(b.w * 0.5, (asm.roofY + 0.4) * 0.5, b.d * 0.5)));
      body.position.set(b.x, asm.gy + (asm.roofY + 0.4) * 0.5, b.z);
      if (Math.abs(b.ry) > 1e-4) body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), b.ry);
      body.userData = { structProxy: asm, originBuildingId: asm.id };
      body.addEventListener('collide', (ev) => _onProxyBodyCollide(asm, ev));
      PHYS_WORLD.addBody(body);
      asm.proxyBody = body;
      b._colliderBody = body;
    }
    if (_pools) {
      for (const k in _pools) {
        if (_pools[k] && _pools[k].instanceMatrix) _pools[k].instanceMatrix.needsUpdate = true;
      }
    }
    return true;
  }

  function getDamagedAssemblies() {
    const out = [];
    const nowT = (typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS && DESTRUCTION_TIERS.getState)
      ? DESTRUCTION_TIERS.getState().simTime : 0;
    for (let i = 0; i < _assemblies.length; i++) {
      const asm = _assemblies[i];
      if (!asm.physicsPromoted && !asm.collapsed && asm.brokenJointCount <= 0) continue;
      if (asm.destroyedAt === undefined || asm.destroyedAt < 0) asm.destroyedAt = nowT;
      if (asm.collapsed && asm._band4Aabb) {
        asm._band4Aabb.minX = 1e9; asm._band4Aabb.maxX = -1e9;
      }
      out.push(asm);
    }
    return out;
  }

  function resetStructuralAssemblies() {
    if (typeof STRUCTURAL_GRAPH !== 'undefined' && STRUCTURAL_GRAPH && typeof STRUCTURAL_GRAPH.reset === 'function') {
      STRUCTURAL_GRAPH.reset();
    }
    for (let a = 0; a < _assemblies.length; a++) {
      restoreAssembly(_assemblies[a]);
    }
    _clearPickableRebarAndDebris();
    _dynamicComps.length = 0;
    _pendingCollapses.length = 0;
    _pendingImpacts.length = 0;
  }

  const api = {
    buildCityAssemblies,
    promoteAssemblyToPhysics,
    evaluateAssemblyStability,
    damageComponent,
    shatterComponent,
    shatterComponentGlazing,
    applyImpactToComponent,
    checkHeldImpact,
    ripComponent,
    ripRebarBundle,
    grabBuildingRoot,
    syncBuildingRootTransform,
    releaseBuildingRoot,
    toppleBuildingRoot,
    applyRadialForce,
    raycastComponents,
    raycastBuildingRoots,
    update: updateStructuralAssemblies,
    reset: resetStructuralAssemblies,
    restoreAssembly,
    getDamagedAssemblies,
    dispose: disposeStructuralAssemblies,
    despawnBody,
    getAssemblies: () => _assemblies,
    getAssemblyById: (id) => _assemblyById.get(id) || null,
    getDynamicComponents: () => _dynamicComps,
    getPools: () => _pools,
    getJointRebarStubs: () => _jointRebarStubs,
    getRebarPickables: () => _rebarPickables,
    getDebrisPickables: () => _debrisPickables,
    _internal: {
      activateComponentDynamic: _activateComponentDynamic,
      breakComponentJoints: _breakComponentJoints,
      writeComponentInstance: _writeComponentInstance,
      tintComponentInstance: _tintComponentInstance,
      getShardMaterialsForComp: _getShardMaterialsForComp,
      getDynRoot: _ensureDynRoot,
      clipUnitSquareVoronoi: _clipUnitSquareVoronoi,
      buildSingleVoronoiCellGeo: _buildSingleVoronoiCellGeo,
      promoteAssemblyToPhysics,
      evictBuildingSpatial: _evictBuildingSpatial,
      enforceDynamicBodyCap: _enforceDynamicBodyCap,
      dampAndSleepBody: _dampAndSleepBody,
      raycastOBB: _raycastOBB,
      computeImpactStress: _computeImpactStress,
      spawnFracturedDebrisChunks: _spawnFracturedDebrisChunks,
      wakeNeighborsAround: _wakeNeighborsAround,
      removeCompBody: _removeCompBody,
    },
  };

  global.STRUCTURAL_ASSEMBLIES = api;
  global.updateStructuralAssemblies = updateStructuralAssemblies;
  global.resetStructuralAssemblies = resetStructuralAssemblies;
  if (typeof globalThis !== 'undefined') {
    globalThis.STRUCTURAL_ASSEMBLIES = api;
    globalThis.updateStructuralAssemblies = updateStructuralAssemblies;
    globalThis.resetStructuralAssemblies = resetStructuralAssemblies;
  }
})(typeof window !== 'undefined' ? window : globalThis);

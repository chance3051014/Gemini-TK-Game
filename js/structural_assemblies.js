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

  const GRAVITY = 9.82;
  const MAX_DYNAMIC_BODIES = 190;
  const MAX_JOINT_REBAR_STUBS = 140;
  const MAX_FRACTURED_DEBRIS = 140;

  // Physics settling & damping constants for jitter-free collapsed piles
  const COMP_SLEEP_SPEED = 0.44;
  const DEBRIS_SLEEP_SPEED = 0.40;
  const SETTLE_SLEEP_TIME = 0.45;
  const TK_THROW_WINDOW_SEC = 3.2;

  const _assemblies = [];           // per-building modular structural assembly
  const _assemblyById = new Map();  // buildingId -> assembly
  const _dynamicComps = [];         // currently active dynamic Cannon.js structural components
  const _pendingCollapses = [];     // staggered pancake release entries { comp, releaseAt, vel, angVel }
  const _pendingImpacts = [];       // Cannon.js collide events queued for safe post-step shattering
  const _jointRebarStubs = [];      // exposed mangled rebar stubs left behind at torn joints (THREE.Group[])
  const _rebarPickables = [];       // TK-grabbable exposed rebar bundle records (kind: 'struct_rebar')
  const _debrisPickables = [];      // TK-grabbable fractured concrete debris records (kind: 'struct_debris')

  let _pools = null;                // 7 GPU-InstancedMesh pools for all 196 buildings
  let _dynRoot = null;              // root group for torn joint rebar stubs / fractured concrete debris
  let _rebarMat = null;
  let _debrisMat = null;
  let _debrisGeo = null;
  let _compSeq = 1;
  let _jointSeq = 1;
  let _rebarSeq = 1;
  let _debrisSeq = 1;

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
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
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

  // Unit internal rusted steel rebar skeleton for a concrete column:
  // 4 longitudinal vertical corner rebar bars extending ±0.08 beyond concrete ends (splice dowels!)
  // plus 4 horizontal rectangular stirrup tie hoops wrapping the cage
  function _buildColumnRebarSkeletonGeometry() {
    const b = _createGeoBuilder();
    const r = 0.065; // normalized rod thickness inside unit column (at 0.58m col -> ~3.8cm bar bundle)
    const off = 0.30;
    // 4 vertical longitudinal rebar bars protruding slightly at top/bottom splice joints
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        _pushUnitBox(b, sx * off, 0, sz * off, r, 1.16, r, 1.0);
      }
    }
    // 4 horizontal tie stirrup frames
    const ys = [-0.38, -0.13, 0.13, 0.38];
    const span = off * 2 + r;
    const st = 0.04;
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      _pushUnitBox(b, 0, y,  off, span, st, st, 1.0);
      _pushUnitBox(b, 0, y, -off, span, st, st, 1.0);
      _pushUnitBox(b,  off, y, 0, st, st, span, 1.0);
      _pushUnitBox(b, -off, y, 0, st, st, span, 1.0);
    }
    return _finalizeGeo(b);
  }

  // Unit internal rusted steel rebar grid skeleton for floor slabs & exterior wall panels:
  // Criss-crossing longitudinal & transverse steel rods extending slightly past concrete edges
  // so whenever a slab or wall panel separates, tilts, or shears, rusted rebar visibly protrudes!
  function _buildSlabWallRebarGridGeometry() {
    const b = _createGeoBuilder();
    const t = 0.028;
    // Longitudinal bars along X (protruding 6% past left/right edges into adjacent joints)
    const zs = [-0.36, -0.12, 0.12, 0.36];
    for (let i = 0; i < zs.length; i++) {
      _pushUnitBox(b, 0, 0, zs[i], 1.10, 0.16, t, 1.0);
    }
    // Transverse bars along Z (protruding 6% past front/back edges)
    const xs = [-0.36, -0.12, 0.12, 0.36];
    for (let i = 0; i < xs.length; i++) {
      _pushUnitBox(b, xs[i], 0, 0, t, 0.16, 1.10, 1.0);
    }
    return _finalizeGeo(b);
  }

  // Rusted oxidized reinforcing steel PBR material (matte rust + dark mill scale, FrontSide)
  function _getRustedRebarMaterial() {
    if (_rebarMat) return _rebarMat;
    let roughMap = null;
    if (typeof MASTER_PLANNER_BUILDER !== 'undefined' && MASTER_PLANNER_BUILDER && MASTER_PLANNER_BUILDER.getRoughnessMap) {
      roughMap = MASTER_PLANNER_BUILDER.getRoughnessMap('steelRough');
    }
    _rebarMat = new THREE.MeshStandardMaterial({
      roughnessMap: roughMap,
      color: 0x6b3a24,
      roughness: 0.76,
      metalness: 0.52,
      envMapIntensity: 0.38,
      side: THREE.FrontSide,
    });
    return _rebarMat;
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
    return _debrisMat;
  }

  // Jagged outward-wound concrete debris chunk geometry (strict FrontSide, faceted rubble silhouette)
  function _getFracturedDebrisGeometry() {
    if (_debrisGeo) return _debrisGeo;
    const g = new THREE.DodecahedronGeometry(0.52, 0);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const jitter = 0.78 + _hash(i * 31 + Math.round(vx * 17) + Math.round(vz * 23)) * 0.44;
      pos.setXYZ(i, vx * jitter, vy * (0.72 + jitter * 0.22), vz * jitter);
    }
    pos.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    _debrisGeo = g;
    return _debrisGeo;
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
    const addComp = (opts) => {
      const worldPos = _localToWorld(b, gy, opts.lx, opts.ly, opts.lz, new THREE.Vector3());
      const compQuat = bQuat.clone();
      if (opts.localYaw) {
        compQuat.multiply(new THREE.Quaternion().setFromAxisAngle(_up, opts.localYaw));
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
        initPos: worldPos.clone(),
        initQuat: compQuat.clone(),
        pos: worldPos.clone(),
        quat: compQuat.clone(),
        _lastValidPos: worldPos.clone(),
        _lastValidQuat: compQuat.clone(),
        _lastValidDims: { x: opts.dx, y: opts.dy, z: opts.dz },
        colorHex: opts.colorHex,
        shade: opts.shade !== undefined ? opts.shade : 1.0,
        poolKey: opts.poolKey,
        instIdx: -1,
        glazeIdx: -1,
        rebarPoolKey: opts.rebarPoolKey,
        rebarIdx: -1,
        hasRebar: true,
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

      // A. Load-Bearing Perimeter & Interior Concrete Columns (with embedded rusted rebar cages)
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
          rebarPoolKey: 'rebarCol',
          maxHp: fl === 0 ? 48 : 38,
          mass: 11.2,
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
          poolKey: wallPoolKey, rebarPoolKey: 'rebarSlab',
          maxHp: 26, mass: 9.0, seizeMass: 9.0, loadWeight: 0.28,
        });
        // -Z exterior face (localYaw = PI -> panel +Z faces -Z)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: midX, ly: wallCenterY, lz: -wallOffsetZ, localYaw: Math.PI,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade * 0.94,
          poolKey: wallPoolKey, rebarPoolKey: 'rebarSlab',
          maxHp: 26, mass: 9.0, seizeMass: 9.0, loadWeight: 0.28,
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
          poolKey: wallPoolKey, rebarPoolKey: 'rebarSlab',
          maxHp: 26, mass: 9.0, seizeMass: 9.0, loadWeight: 0.28,
        });
        // -X exterior face (localYaw = -PI/2 -> panel +Z faces -X)
        addComp({
          floor: fl, role: 'wall_panel',
          lx: -wallOffsetX, ly: wallCenterY, lz: midZ, localYaw: -Math.PI * 0.5,
          dx: span, dy: wallH, dz: wallT,
          colorHex: pal.wall, shade: floorShade * 0.91,
          poolKey: wallPoolKey, rebarPoolKey: 'rebarSlab',
          maxHp: 26, mass: 9.0, seizeMass: 9.0, loadWeight: 0.28,
        });
      }

      // C. Reinforced Concrete Floor Slab / Roof Slab Bays (with embedded rusted steel rebar grid)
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
            rebarPoolKey: 'rebarSlab',
            maxHp: 90,
            mass: 24.0,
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
      if (comp.rebarIdx >= 0 && _pools[comp.rebarPoolKey]) {
        _pools[comp.rebarPoolKey].setMatrixAt(comp.rebarIdx, _m4);
        _pools[comp.rebarPoolKey].instanceMatrix.needsUpdate = true;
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

    _scale.set(comp.dims.x, comp.dims.y, comp.dims.z);
    _m4.compose(comp.pos, comp.quat, _scale);
    pool.setMatrixAt(comp.instIdx, _m4);
    pool.instanceMatrix.needsUpdate = true;

    if (comp.glazeIdx >= 0 && _pools.glazing) {
      _pools.glazing.setMatrixAt(comp.glazeIdx, _m4);
      _pools.glazing.instanceMatrix.needsUpdate = true;
    }

    // Internal rusted steel rebar skeleton moves synchronously inside its concrete body!
    if (comp.rebarIdx >= 0 && _pools[comp.rebarPoolKey]) {
      if (comp.role === 'wall_panel') {
        // Wall panel rebar lies embedded in the concrete spandrel/frame plane (XZ grid rotated upright)
        _m4.compose(comp.pos, comp.quat, _scale.set(comp.dims.x * 0.94, comp.dims.y * 0.24, comp.dims.z * 0.65));
      } else if (comp.role === 'slab' || comp.role === 'roof_slab') {
        _m4.compose(comp.pos, comp.quat, _scale.set(comp.dims.x * 0.98, comp.dims.y * 0.55, comp.dims.z * 0.98));
      } else {
        // Concrete column rusted rebar skeleton: spans full height + splice dowel ends
        _m4.compose(comp.pos, comp.quat, _scale.set(comp.dims.x * 0.88, comp.dims.y * 0.98, comp.dims.z * 0.88));
      }
      _pools[comp.rebarPoolKey].setMatrixAt(comp.rebarIdx, _m4);
      _pools[comp.rebarPoolKey].instanceMatrix.needsUpdate = true;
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

  // Build all 196 modular structural building assemblies in exactly 7 InstancedMesh draw calls
  function buildCityAssemblies(plan, root, helpers) {
    disposeStructuralAssemblies();

    const sampleElev = helpers.sampleFootprintElevation;
    const getMat = helpers.getMaterial;
    const staticBodiesOut = helpers.bodiesOut;

    const counts = {
      columns: 0,
      slabs: 0,
      wallsMasonry: 0,
      wallsBrick: 0,
      glazing: 0,
      rebarCol: 0,
      rebarSlab: 0,
    };

    const styleCounts = { prewar_limestone: 0, brick_loft: 0, brutalist_tower: 0, urban_brownstone: 0 };

    // Pass 1: Plan every building's modular components and support joint graph
    for (let i = 0; i < plan.parcels.length; i++) {
      const b = plan.parcels[i].building;
      const elev = sampleElev(b.x, b.z, b.w * 0.5, b.d * 0.5, b.ry);
      const asm = _planBuildingAssembly(b, i, elev);
      _assemblies.push(asm);
      _assemblyById.set(asm.id, asm);
      styleCounts[asm.style] = (styleCounts[asm.style] || 0) + 1;

      for (let ci = 0; ci < asm.components.length; ci++) {
        const c = asm.components[ci];
        counts[c.poolKey]++;
        if (c.role === 'wall_panel') counts.glazing++;
        counts[c.rebarPoolKey]++;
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
    }

    // Pass 2: Allocate the 7 GPU-InstancedMesh pools (strict FrontSide, matte concrete/brick/rusted steel PBR)
    const rebarMat = _getRustedRebarMaterial();
    const makePool = (geo, mat, count, name, castShad, poolRole) => {
      const n = Math.max(1, count);
      // Clone material without vertexColors since InstancedMesh uses instanceColor
      const imMat = mat.clone();
      imMat.vertexColors = false;
      imMat.side = THREE.FrontSide;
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
    const rebarColGeo = _buildColumnRebarSkeletonGeometry();
    const rebarSlabGeo = _buildSlabWallRebarGridGeometry();

    _pools = {
      columns: makePool(colGeo, getMat('bldgConcrete'), counts.columns, 'EXT_MP_STRUCT_COLUMNS', true, 'column'),
      slabs: makePool(slabGeo, getMat('bldgStoneTrim'), counts.slabs, 'EXT_MP_STRUCT_SLABS', true, 'slab'),
      wallsMasonry: makePool(wallGeo, getMat('bldgLimestone'), counts.wallsMasonry, 'EXT_MP_STRUCT_WALLS_MASONRY', true, 'wall_panel'),
      wallsBrick: makePool(wallGeo, getMat('bldgBrick'), counts.wallsBrick, 'EXT_MP_STRUCT_WALLS_BRICK', true, 'wall_panel'),
      glazing: makePool(glazeGeo, getMat('bldgGlazing'), counts.glazing, 'EXT_MP_STRUCT_GLAZING', false, 'wall_glazing'),
      rebarCol: makePool(rebarColGeo, rebarMat, counts.rebarCol, 'EXT_MP_STRUCT_REBAR_COLUMNS', false, 'rebar_column'),
      rebarSlab: makePool(rebarSlabGeo, rebarMat, counts.rebarSlab, 'EXT_MP_STRUCT_REBAR_SLABS', false, 'rebar_slab'),
    };

    // Pass 3: Populate instance matrices & per-component colors
    const cursors = { columns: 0, slabs: 0, wallsMasonry: 0, wallsBrick: 0, glazing: 0, rebarCol: 0, rebarSlab: 0 };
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
        comp.rebarIdx = cursors[comp.rebarPoolKey]++;
        _pools[comp.rebarPoolKey].setColorAt(comp.rebarIdx, white);

        _writeComponentInstance(comp);
        _tintComponentInstance(comp, 1.0);
      }
    }

    const poolList = [
      _pools.columns, _pools.slabs, _pools.wallsMasonry, _pools.wallsBrick,
      _pools.glazing, _pools.rebarCol, _pools.rebarSlab,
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
      body.linearDamping = 0.12;
      body.angularDamping = 0.16;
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
      body.linearDamping = 0.12;
      body.angularDamping = 0.16;
      body.allowSleep = true;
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

    if (_dynamicComps.indexOf(comp) < 0) _dynamicComps.push(comp);
    _enforceDynamicBodyCap();
    return body;
  }

  function _enforceDynamicBodyCap() {
    const hardCap = MAX_DYNAMIC_BODIES + 60;
    while (_dynamicComps.length > MAX_DYNAMIC_BODIES) {
      // ONLY freeze a dynamic body to STATIC if it is genuinely sleeping AND supported on ground/rubble!
      // NEVER freeze an unsupported or mid-air falling base/lower structural body!
      let freezeIdx = -1;
      for (let i = 0; i < _dynamicComps.length; i++) {
        const c = _dynamicComps[i];
        if (!c.body) { freezeIdx = i; break; }
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === c);
        if (held) continue;
        const isSleeping = (c.body.sleepState === CANNON.Body.SLEEPING);
        if (!isSleeping) continue;
        const gv = (typeof validateBodyGravitySupport === 'function')
          ? validateBodyGravitySupport(c.body)
          : { supported: true, outOfBounds: false };
        if (gv.supported && !gv.outOfBounds) {
          freezeIdx = i;
          break;
        }
      }
      if (freezeIdx >= 0) {
        const old = _dynamicComps.splice(freezeIdx, 1)[0];
        if (old.body) {
          old.body.velocity.set(0, 0, 0);
          old.body.angularVelocity.set(0, 0, 0);
          old.body.type = CANNON.Body.STATIC;
          old.body.mass = 0;
          old.body.updateMassProperties();
        }
        continue;
      }
      // If no grounded sleeper exists, keep active falling bodies dynamic up to hardCap;
      // past hardCap, cleanly despawn the oldest non-held body rather than freezing it mid-air!
      if (_dynamicComps.length > hardCap) {
        let dropIdx = -1;
        for (let i = 0; i < _dynamicComps.length; i++) {
          const c = _dynamicComps[i];
          const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === c);
          if (!held) { dropIdx = i; break; }
        }
        if (dropIdx >= 0) {
          const victim = _dynamicComps[dropIdx];
          if (victim.body) despawnBody(victim.body);
          else _dynamicComps.splice(dropIdx, 1);
          continue;
        }
      }
      break;
    }
  }

  // Spawn visible mangled rusted steel rebar stubs protruding from the broken concrete joint
  // left behind when a column, slab, or wall panel is torn away — registered as TK-grabbable!
  function _spawnExposedJointRebarStubs(comp) {
    const root = _ensureDynRoot();
    if (!root) return null;
    const grp = new THREE.Group();
    const id = 'SRB_' + (_rebarSeq++);
    grp.name = 'EXPOSED_JOINT_REBAR_' + comp.id + '_' + id;

    const mat = _getRustedRebarMaterial();
    const isCol = (comp.role === 'column_perimeter' || comp.role === 'column_interior');
    const rodCount = isCol ? 4 : 5;
    const halfH = comp.dims.y * 0.5;
    const halfW = comp.dims.x * 0.42;

    // Position the rebar bundle centered around the exposed joint edge so raycast & grab pivot naturally
    const localAnchorY = isCol ? (halfH * 0.65) : (halfH * 0.72);
    const anchorWorld = new THREE.Vector3(0, localAnchorY, 0).applyQuaternion(comp.initQuat).add(comp.initPos);
    grp.position.copy(anchorWorld);
    grp.quaternion.copy(comp.initQuat);

    for (let i = 0; i < rodCount; i++) {
      const len = 0.34 + _hash(i * 19 + comp.instIdx) * 0.34;
      const geo = new THREE.CylinderGeometry(0.018, 0.022, len, 5);
      const rod = new THREE.Mesh(geo, mat);
      rod.userData.tkGrabbable = true;
      if (isCol) {
        const sx = (i & 1) ? 1 : -1;
        const sz = (i & 2) ? 1 : -1;
        rod.position.set(sx * comp.dims.x * 0.26, (_hash(i * 23) - 0.5) * 0.14, sz * comp.dims.z * 0.26);
        rod.rotation.set((_hash(i * 7 + 1) - 0.5) * 0.48, 0, (_hash(i * 11 + 3) - 0.5) * 0.48);
      } else {
        const ux = -halfW * 0.65 + (i / Math.max(1, rodCount - 1)) * (halfW * 1.30);
        rod.position.set(ux, (_hash(i * 29) - 0.5) * 0.12, (_hash(i * 13) - 0.5) * 0.09);
        rod.rotation.set((_hash(i * 5 + 2) - 0.5) * 0.55, 0, (_hash(i * 17 + 4) - 0.5) * 0.45);
      }
      grp.add(rod);
    }

    const bx = isCol ? Math.max(0.45, comp.dims.x * 0.85) : Math.max(0.75, Math.min(2.2, comp.dims.x * 0.70));
    const by = 0.62;
    const bz = isCol ? Math.max(0.45, comp.dims.z * 0.85) : Math.max(0.36, comp.dims.z * 1.15);

    const rec = {
      id,
      kind: 'struct_rebar',
      tkGrabbable: true,
      tkTag: 'rebar',
      buildingId: comp.buildingId,
      assembly: comp.assembly,
      mesh: grp,
      pos: anchorWorld.clone(),
      quat: comp.initQuat.clone(),
      dims: { x: bx, y: by, z: bz },
      halfExtents: { x: bx * 0.5, y: by * 0.5, z: bz * 0.5 },
      mass: 4.5,
      seizeMass: 4.5,
      state: 'attached', // 'attached' | 'dynamic'
      isBentSheared: false,
      rodCount,
      bentAngleRad: 0.35,
      originBuildingId: comp.buildingId,
      settleTime: 0,
      body: null,
      dead: false,
      lastHitT: -10,
    };
    grp.userData = {
      tkGrabbable: true,
      tkKind: 'struct_rebar',
      tkTag: 'rebar',
      structRebar: rec,
      originBuildingId: comp.buildingId,
    };

    root.add(grp);
    _jointRebarStubs.push(grp);
    _rebarPickables.push(rec);

    while (_rebarPickables.length > MAX_JOINT_REBAR_STUBS) {
      const old = _rebarPickables.shift();
      old.dead = true;
      if (old.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(old.body); } catch (_) {}
        old.body = null;
      }
      const gi = _jointRebarStubs.indexOf(old.mesh);
      if (gi >= 0) _jointRebarStubs.splice(gi, 1);
      if (old.mesh && old.mesh.parent) old.mesh.parent.remove(old.mesh);
      if (old.mesh) old.mesh.traverse((o) => { if (o.geometry) try { o.geometry.dispose(); } catch (_) {} });
    }
    return rec;
  }

  // Spawn exposed internal rusted steel rebar that is VISIBLY BENT & SHEARED right at the break
  // point when a concrete panel or column shatters above its stress threshold!
  function _spawnExposedBentRebarBreak(comp, hitPoint, impactDir, stress) {
    const root = _ensureDynRoot();
    if (!root) return null;

    const grp = new THREE.Group();
    const id = 'SRB_' + (_rebarSeq++);
    grp.name = 'SHEARED_REBAR_' + comp.id + '_' + id;
    grp.position.copy(comp.pos);
    grp.quaternion.copy(comp.quat);

    const mat = _getRustedRebarMaterial();
    const isCol = (comp.role === 'column_perimeter' || comp.role === 'column_interior');
    const invQ = comp.quat.clone().invert();
    const localImpact = impactDir ? impactDir.clone().normalize().applyQuaternion(invQ) : new THREE.Vector3(0, 0, 1);
    const localHit = hitPoint ? hitPoint.clone().sub(comp.pos).applyQuaternion(invQ) : new THREE.Vector3(0, 0, 0);

    const hx = comp.halfExtents.x;
    const hy = comp.halfExtents.y;
    const hz = comp.halfExtents.z;
    const bendStrength = Math.min(0.88, 0.36 + Math.max(0, (stress || 12) - 8) * 0.032);
    let rodCount = 0;
    let maxBentAngle = 0;

    // Helper: add a two-segment kinked/sheared rebar rod (straight anchored root + bent sheared tip)
    const addBentRod = (ax, ay, az, dirX, dirY, dirZ, rootLen, tipLen, bendDirX, bendDirY, bendDirZ, bendAng, radius) => {
      const r = radius || 0.020;
      const baseDir = new THREE.Vector3(dirX, dirY, dirZ).normalize();
      const kinkDir = baseDir.clone().addScaledVector(
        new THREE.Vector3(bendDirX, bendDirY, bendDirZ).normalize(),
        Math.tan(bendAng)
      ).normalize();

      // Straight anchored section
      const g1 = new THREE.CylinderGeometry(r, r * 1.08, rootLen, 5);
      const m1 = new THREE.Mesh(g1, mat);
      m1.userData.tkGrabbable = true;
      m1.position.set(
        ax + baseDir.x * rootLen * 0.5,
        ay + baseDir.y * rootLen * 0.5,
        az + baseDir.z * rootLen * 0.5
      );
      m1.quaternion.setFromUnitVectors(_up, baseDir);
      grp.add(m1);

      // Bent / sheared tip segment continuing from the kink elbow
      const ex = ax + baseDir.x * rootLen;
      const ey = ay + baseDir.y * rootLen;
      const ez = az + baseDir.z * rootLen;
      const g2 = new THREE.CylinderGeometry(r * 0.72, r, tipLen, 5); // tapered sheared tip
      const m2 = new THREE.Mesh(g2, mat);
      m2.userData.tkGrabbable = true;
      m2.position.set(
        ex + kinkDir.x * tipLen * 0.5,
        ey + kinkDir.y * tipLen * 0.5,
        ez + kinkDir.z * tipLen * 0.5
      );
      m2.quaternion.setFromUnitVectors(_up, kinkDir);
      grp.add(m2);

      rodCount++;
      if (bendAng > maxBentAngle) maxBentAngle = bendAng;
    };

    if (isCol) {
      // Shattered concrete column: 4 bottom anchored rebar bars + 4 top hanging rebar bars,
      // bent & sheared outward along impactDir around the break height, plus 2 warped stirrup ties!
      const breakY = Math.max(-hy * 0.45, Math.min(hy * 0.45, localHit.y));
      const offX = hx * 0.56, offZ = hz * 0.56;
      const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
      for (let i = 0; i < corners.length; i++) {
        const sx = corners[i][0], sz = corners[i][1];
        const seed = comp.instIdx * 13 + i * 7;
        const angBot = bendStrength * (0.85 + _hash(seed + 1) * 0.35);
        const angTop = bendStrength * (0.80 + _hash(seed + 2) * 0.35);
        const bdx = localImpact.x + sx * 0.42 + (_hash(seed + 3) - 0.5) * 0.25;
        const bdz = localImpact.z + sz * 0.42 + (_hash(seed + 4) - 0.5) * 0.25;
        const botRoot = Math.max(0.28, (breakY + hy) * 0.58);
        const topRoot = Math.max(0.28, (hy - breakY) * 0.58);
        addBentRod(sx * offX, -hy, sz * offZ, 0, 1, 0, botRoot, 0.36 + _hash(seed + 5) * 0.24, bdx, 0.15, bdz, angBot, 0.022);
        addBentRod(sx * offX,  hy, sz * offZ, 0, -1, 0, topRoot, 0.34 + _hash(seed + 6) * 0.24, bdx, -0.15, bdz, angTop, 0.022);
      }
      // 2 twisted rectangular stirrup tie remnants clinging near the ends
      const tieYs = [-hy * 0.58, hy * 0.58];
      for (let t = 0; t < tieYs.length; t++) {
        const tieGeo = new THREE.BoxGeometry(offX * 2.15, 0.024, offZ * 2.15);
        const tie = new THREE.Mesh(tieGeo, mat);
        tie.position.set(localImpact.x * 0.06, tieYs[t], localImpact.z * 0.06);
        tie.rotation.set(localImpact.z * 0.28, 0.12 * (t ? 1 : -1), -localImpact.x * 0.28);
        tie.userData.tkGrabbable = true;
        grp.add(tie);
      }
    } else {
      // Shattered exterior wall panel or slab: horizontal & vertical steel rebar mesh protruding from
      // the remaining perimeter concrete frame, bent & sheared outward along impactDir!
      const hRows = [-hy * 0.52, -hy * 0.10, hy * 0.34];
      for (let r = 0; r < hRows.length; r++) {
        const seed = comp.instIdx * 17 + r * 11;
        const y = hRows[r];
        const ang = bendStrength * (0.85 + _hash(seed + 1) * 0.35);
        const stubLen = Math.min(0.65, hx * 0.42);
        // Left jamb protruding rebar bent along impactDir
        addBentRod(-hx, y, 0, 1, 0, 0, stubLen * 0.55, stubLen * 0.65, localImpact.x * 0.2, (_hash(seed + 2) - 0.5) * 0.4, localImpact.z + 0.35, ang, 0.019);
        // Right jamb protruding rebar bent along impactDir
        addBentRod( hx, y, 0, -1, 0, 0, stubLen * 0.55, stubLen * 0.65, localImpact.x * 0.2, (_hash(seed + 3) - 0.5) * 0.4, localImpact.z + 0.35, ang, 0.019);
      }
      const vCols = [-hx * 0.55, 0, hx * 0.55];
      for (let c = 0; c < vCols.length; c++) {
        const seed = comp.instIdx * 23 + c * 13;
        const x = vCols[c];
        const ang = bendStrength * (0.80 + _hash(seed + 4) * 0.35);
        const stubLen = Math.min(0.62, hy * 0.36);
        addBentRod(x, -hy, 0, 0, 1, 0, stubLen * 0.52, stubLen * 0.62, (_hash(seed + 5) - 0.5) * 0.35, 0.1, localImpact.z + 0.38, ang, 0.019);
        addBentRod(x,  hy, 0, 0, -1, 0, stubLen * 0.52, stubLen * 0.62, (_hash(seed + 6) - 0.5) * 0.35, -0.1, localImpact.z + 0.38, ang, 0.019);
      }
    }

    const bx = Math.max(0.50, Math.min(2.4, comp.dims.x * 0.85));
    const by = Math.max(0.65, Math.min(2.8, comp.dims.y * 0.85));
    const bz = Math.max(0.45, Math.min(1.4, comp.dims.z * 1.4));

    const rec = {
      id,
      kind: 'struct_rebar',
      tkGrabbable: true,
      tkTag: 'rebar',
      isBentSheared: true,
      rodCount,
      bentAngleRad: maxBentAngle,
      buildingId: comp.buildingId,
      originBuildingId: comp.buildingId,
      sourceCompId: comp.id,
      assembly: comp.assembly,
      mesh: grp,
      pos: comp.pos.clone(),
      quat: comp.quat.clone(),
      _lastValidPos: comp.pos.clone(),
      _lastValidQuat: comp.quat.clone(),
      dims: { x: bx, y: by, z: bz },
      halfExtents: { x: bx * 0.5, y: by * 0.5, z: bz * 0.5 },
      mass: 5.5,
      seizeMass: 5.5,
      state: 'attached',
      settleTime: 0,
      body: null,
      dead: false,
      lastHitT: -10,
    };
    grp.userData = {
      tkGrabbable: true,
      tkKind: 'struct_rebar',
      tkTag: 'rebar',
      isBentSheared: true,
      structRebar: rec,
      originBuildingId: comp.buildingId,
    };

    root.add(grp);
    _jointRebarStubs.push(grp);
    _rebarPickables.push(rec);

    while (_rebarPickables.length > MAX_JOINT_REBAR_STUBS) {
      const old = _rebarPickables.shift();
      old.dead = true;
      if (old.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(old.body); } catch (_) {}
        old.body = null;
      }
      const gi = _jointRebarStubs.indexOf(old.mesh);
      if (gi >= 0) _jointRebarStubs.splice(gi, 1);
      if (old.mesh && old.mesh.parent) old.mesh.parent.remove(old.mesh);
      if (old.mesh) old.mesh.traverse((o) => { if (o.geometry) try { o.geometry.dispose(); } catch (_) {} });
    }
    return rec;
  }

  // Tear an exposed rebar stub bundle free from a broken concrete joint into a dynamic rigid body
  function ripRebarBundle(rec, hitPoint, hitNormal) {
    if (!rec || rec.dead) return null;
    if (!rec.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      const body = new CANNON.Body({
        mass: rec.mass,
        material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
      });
      body.addShape(new CANNON.Box(new CANNON.Vec3(
        Math.max(0.14, rec.halfExtents.x * 0.85),
        Math.max(0.14, rec.halfExtents.y * 0.85),
        Math.max(0.14, rec.halfExtents.z * 0.85)
      )));
      body.position.set(rec.pos.x, rec.pos.y, rec.pos.z);
      body.quaternion.set(rec.quat.x, rec.quat.y, rec.quat.z, rec.quat.w);
      body.type = CANNON.Body.DYNAMIC;
      body.collisionFilterGroup = 1;
      body.collisionFilterMask = -1;
      body.linearDamping = 0.30;
      body.angularDamping = 0.38;
      body.allowSleep = true;
      body.sleepSpeedLimit = DEBRIS_SLEEP_SPEED;
      body.sleepTimeLimit = SETTLE_SLEEP_TIME;
      body.userData = {
        structRebar: rec,
        originBuildingId: rec.buildingId,
        isCollapseDebris: true,
        tkGrabbable: true,
      };
      if (hitNormal) {
        body.velocity.set(hitNormal.x * 2.4, Math.max(0.8, hitNormal.y * 2.4 + 0.8), hitNormal.z * 2.4);
      }
      PHYS_WORLD.addBody(body);
      rec.body = body;
      rec.state = 'dynamic';
      rec.settleTime = 0;
      if (hitPoint && typeof fxSparks === 'function') fxSparks(hitPoint.x, hitPoint.y, hitPoint.z);
      if (typeof audioBreak === 'function') audioBreak();
    } else if (rec.body) {
      rec.body.wakeUp();
      rec.settleTime = 0;
    }
    return rec;
  }

  // Spawn jagged matte concrete fractured debris chunks (individually TK-grabbable dynamic rigid bodies
  // with momentum damping, sleeping thresholds, and originBuildingId for neighbor-collapse isolation)
  function _spawnFracturedDebrisChunks(comp, originPt, outNormal, count, opts) {
    const root = _ensureDynRoot();
    if (!root) return [];
    const maxN = (opts && opts.shatter) ? 9 : 4;
    const n = Math.max(1, Math.min(maxN, count || 2));
    const geo = _getFracturedDebrisGeometry();
    const mat = _getFracturedDebrisMaterial();
    const spawned = [];
    const basePt = originPt ? originPt : comp.pos;
    const isShatter = !!(opts && opts.shatter);

    for (let i = 0; i < n; i++) {
      const seed = _debrisSeq * 17 + i * 31;
      const sx = isShatter ? (0.34 + _hash(seed + 1) * 0.44) : (0.42 + _hash(seed + 1) * 0.42);
      const sy = isShatter ? (0.24 + _hash(seed + 2) * 0.34) : (0.28 + _hash(seed + 2) * 0.28);
      const sz = isShatter ? (0.32 + _hash(seed + 3) * 0.42) : (0.40 + _hash(seed + 3) * 0.40);
      const mesh = new THREE.Mesh(geo, mat);
      const id = 'SDB_' + (_debrisSeq++);
      mesh.name = 'FRACTURED_DEBRIS_' + id;
      mesh.scale.set(sx, sy, sz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      let pos;
      if (isShatter) {
        // Distribute shattered concrete chunks across the shattered column or panel's volume
        const lx = (_hash(seed + 4) - 0.5) * comp.dims.x * 0.78;
        const ly = (_hash(seed + 5) - 0.5) * comp.dims.y * 0.78;
        const lz = (_hash(seed + 6) - 0.5) * Math.max(0.35, comp.dims.z * 0.78);
        pos = new THREE.Vector3(lx, ly, lz).applyQuaternion(comp.quat).add(comp.pos);
        if (outNormal) pos.addScaledVector(outNormal, 0.25);
      } else {
        const spreadX = (_hash(seed + 4) - 0.5) * 1.1;
        const spreadY = (_hash(seed + 5) - 0.3) * 0.8;
        const spreadZ = (_hash(seed + 6) - 0.5) * 1.1;
        const ox = outNormal ? outNormal.x * 0.45 : 0;
        const oy = outNormal ? outNormal.y * 0.45 : 0.25;
        const oz = outNormal ? outNormal.z * 0.45 : 0;
        pos = new THREE.Vector3(basePt.x + ox + spreadX, basePt.y + oy + spreadY, basePt.z + oz + spreadZ);
      }

      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        _hash(seed + 7) * Math.PI * 2,
        _hash(seed + 8) * Math.PI * 2,
        _hash(seed + 9) * Math.PI * 2
      ));
      mesh.position.copy(pos);
      mesh.quaternion.copy(quat);

      const mass = Math.round((3.4 + (sx + sy + sz) * 2.0) * 10) / 10;
      let body = null;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        body = new CANNON.Body({
          mass,
          material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
        });
        body.addShape(new CANNON.Box(new CANNON.Vec3(sx * 0.45, sy * 0.45, sz * 0.45)));
        body.position.set(pos.x, pos.y, pos.z);
        body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
        body.type = CANNON.Body.DYNAMIC;
        body.collisionFilterGroup = 1;
        body.collisionFilterMask = -1;
        // Higher momentum damping + clean sleep thresholds so shattered debris settles without jitter
        body.linearDamping = 0.36;
        body.angularDamping = 0.44;
        body.allowSleep = true;
        body.sleepSpeedLimit = DEBRIS_SLEEP_SPEED;
        body.sleepTimeLimit = SETTLE_SLEEP_TIME;
        // Bleed spall energy on fracture so debris scatters realistically without triggering neighboring collapses
        const speed = isShatter ? (1.8 + _hash(seed + 10) * 2.4) : (2.2 + _hash(seed + 10) * 2.4);
        const rx = (_hash(seed + 11) - 0.5) * 1.4;
        const rz = (_hash(seed + 13) - 0.5) * 1.4;
        body.velocity.set(
          (outNormal ? outNormal.x : (_hash(seed + 11) - 0.5)) * speed + rx,
          1.0 + _hash(seed + 12) * 1.8,
          (outNormal ? outNormal.z : (_hash(seed + 13) - 0.5)) * speed + rz
        );
        body.angularVelocity.set(
          (_hash(seed + 14) - 0.5) * 4.5,
          (_hash(seed + 15) - 0.5) * 4.5,
          (_hash(seed + 16) - 0.5) * 4.5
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
        dims: { x: sx * 0.95, y: sy * 0.95, z: sz * 0.95 },
        halfExtents: { x: sx * 0.48, y: sy * 0.48, z: sz * 0.48 },
        mass,
        seizeMass: mass,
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
      const old = _debrisPickables.splice(dropIdx, 1)[0];
      old.dead = true;
      if (old.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
        try { PHYS_WORLD.removeBody(old.body); } catch (_) {}
        old.body = null;
      }
      if (old.mesh && old.mesh.parent) old.mesh.parent.remove(old.mesh);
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

        // Snap support joints from floor `fl` all the way to roof and launch staggered tilt + pancake collapse!
        for (let upFl = fl; upFl < asm.floors; upFl++) {
          const upFb = asm.floorBuckets[upFl];
          upFb.collapsed = true;
          const floorDelta = upFl - fl;
          // Stagger each upper story slightly (75ms/floor) so lower story drops & tilts first,
          // then upper floors slam downward onto it (authentic pancake progression!)
          const delaySec = floorDelta * 0.075;

          for (let ci = 0; ci < upFb.all.length; ci++) {
            const comp = upFb.all[ci];
            _breakComponentJoints(comp);
            if (comp.state !== 'supported') continue;

            const hAbove = Math.max(0.4, comp.pos.y - failY);
            // Tangential topple velocity v = omega x r (upper stories swing faster toward undermined side)
            const toppleHoriz = Math.min(6.5, hAbove * tiltRate * 0.45);
            const dropBias = (comp.role === 'slab' || comp.role === 'roof_slab') ? -1.4 : -0.65;
            const jitter = (_hash(comp.instIdx * 17 + floorDelta) - 0.5) * 0.65;

            const vel = new THREE.Vector3(
              asm.leanWorld.x * toppleHoriz + jitter,
              dropBias - floorDelta * 0.35,
              asm.leanWorld.z * toppleHoriz - jitter
            );
            const angVel = new THREE.Vector3(
              asm.tiltAxis.x * tiltRate + (jitter * 0.4),
              jitter * 0.25,
              asm.tiltAxis.z * tiltRate - (jitter * 0.4)
            );

            if (delaySec <= 0.001) {
              _activateComponentDynamic(comp, vel, angVel);
            } else {
              _scheduleCollapseRelease(comp, delaySec, vel, angVel);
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
  // 5. COMPONENT INTERACTION: STRESS SHATTER, IMPACT ISOLATION, DAMAGE & TK RIP
  // =========================================================================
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

    // Hide the shattered component's concrete/glazing/embedded-rebar instances and remove its collider
    comp.state = 'broken';
    if (comp.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(comp.body); } catch (_) {}
      comp.body = null;
    }
    const dynIdx = _dynamicComps.indexOf(comp);
    if (dynIdx >= 0) _dynamicComps.splice(dynIdx, 1);
    _writeComponentInstance(comp);

    // Spawn 6-8 smaller jagged concrete debris chunks with damped spall momentum
    const dir = (impactDir && impactDir.lengthSq && impactDir.lengthSq() > 1e-4)
      ? impactDir.clone().normalize()
      : new THREE.Vector3(0, 0.35, 1).applyQuaternion(comp.quat).normalize();
    const isCol = (comp.role === 'column_perimeter' || comp.role === 'column_interior');
    const chunkCount = isCol ? 6 : (comp.role === 'wall_panel' ? 7 : 8);
    const debris = _spawnFracturedDebrisChunks(comp, hitPoint || comp.pos, dir, chunkCount, { shatter: true });

    // Leave internal rusted steel rebar exposed, bent, and sheared right at the break point!
    const shearedRebar = _spawnExposedBentRebarBreak(comp, hitPoint || comp.pos, dir, stress || comp.stressThreshold);

    const pt = hitPoint || comp.pos;
    if (typeof fxDebris === 'function') fxDebris(pt.x, pt.y, pt.z, 0x706a64, 16);
    if (typeof fxSparks === 'function') fxSparks(pt.x, pt.y, pt.z);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof shakeCamera === 'function') shakeCamera(0.24);

    // Re-evaluate parent building stability (removing a load-bearing column may topple floors above!)
    const stability = asm ? evaluateAssemblyStability(asm) : null;
    return {
      shattered: true,
      stress: stress || comp.stressThreshold,
      component: comp,
      debris,
      rebar: shearedRebar,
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

    const contactPt = new THREE.Vector3(other.position.x, other.position.y, other.position.z);
    if (contact.ri && contact.bi === other) {
      contactPt.set(other.position.x + contact.ri.x, other.position.y + contact.ri.y, other.position.z + contact.ri.z);
    } else if (contact.rj && contact.bj === other) {
      contactPt.set(other.position.x + contact.rj.x, other.position.y + contact.rj.y, other.position.z + contact.rj.z);
    }
    const dir = new THREE.Vector3(other.velocity.x, other.velocity.y, other.velocity.z);
    if (dir.lengthSq() < 1e-4) dir.set(asm.building.x - other.position.x, 0, asm.building.z - other.position.z);
    dir.normalize();

    _pendingImpacts.push({
      asm,
      comp: null,
      other,
      hitPoint: contactPt,
      impactDir: dir,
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

    // Falling debris from the same collapsing pile: preserve natural gravity fall & tilt mid-air,
    // and bleed bounce/spin aggressively once near ground/rubble so collapsed piles settle without jitter
    if (comp.state === 'dynamic' && !isTkThrown && !selfTkThrown) {
      if (comp.body && comp.body.type === CANNON.Body.DYNAMIC) {
        const gy = comp.assembly ? comp.assembly.gy : 0;
        const nearGround = comp.pos.y <= gy + comp.halfExtents.y + 0.85;
        if (nearGround) {
          comp.body.velocity.scale(0.58, comp.body.velocity);
          comp.body.angularVelocity.scale(0.56, comp.body.angularVelocity);
        } else {
          comp.body.velocity.x *= 0.90;
          comp.body.velocity.z *= 0.90;
          if (comp.body.velocity.y > 0) comp.body.velocity.y *= 0.45;
        }
      }
      // Only shatter a free-falling concrete panel/column if it slams down VERY hard (> 1.45x threshold)
      const slamStress = _computeImpactStress(impactSpeed, comp.mass, false);
      if (slamStress < comp.stressThreshold * 1.45) return;
      _pendingImpacts.push({
        asm: comp.assembly,
        comp,
        other,
        hitPoint: comp.pos.clone(),
        impactDir: new THREE.Vector3(0, -1, 0),
        impactSpeed,
        stress: slamStress,
        isTkThrown: false,
      });
      return;
    }

    const impactorMass = other.mass > 0 ? other.mass : comp.mass;
    const stress = _computeImpactStress(impactSpeed, impactorMass, isTkThrown || selfTkThrown);
    if (stress < 7.5) return;

    const contactPt = comp.pos.clone();
    if (other.position) {
      contactPt.lerp(new THREE.Vector3(other.position.x, other.position.y, other.position.z), 0.35);
    }
    const velSrc = (other.mass > 0 && other.velocity && other.velocity.lengthSquared() > 0.25) ? other.velocity : comp.body.velocity;
    const dir = new THREE.Vector3(velSrc.x, velSrc.y, velSrc.z);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
    dir.normalize();

    _pendingImpacts.push({
      asm: comp.assembly,
      comp,
      other,
      hitPoint: contactPt,
      impactDir: dir,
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

      const comp = ev.comp || _findNearestComponentAt(asm, ev.hitPoint);
      if (!comp || comp.state === 'broken') continue;
      if (now - comp.lastHitT < 0.08) continue;

      // Bleed impactor momentum cleanly on concrete hit
      if (ev.other && ev.other.type === CANNON.Body.DYNAMIC) {
        ev.other.velocity.scale(0.38, ev.other.velocity);
        ev.other.angularVelocity.scale(0.42, ev.other.angularVelocity);
      }

      if (ev.stress >= comp.stressThreshold) {
        // Above concrete stress threshold -> SHATTER this specific panel/column into smaller debris chunks
        // and leave its internal rusted steel rebar exposed & bent/sheared at the break point!
        shatterComponent(comp, ev.hitPoint, ev.impactDir, ev.stress);
      } else {
        // Below shatter threshold -> apply localized concrete stress damage (darkening/cracking)
        const dmg = ev.stress * 3.2;
        const imp = ev.impactDir.clone().multiplyScalar(Math.min(7.5, ev.impactSpeed * 0.55));
        damageComponent(comp, dmg, imp, ev.hitPoint);
      }
    }
  }

  // Direct external impact hook (called by thrown props / explosions / tests / TK swings)
  function applyImpactToComponent(comp, impactSpeed, impactorMass, hitPoint, impactDir, opts) {
    if (!comp || comp.state === 'broken') return null;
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
        _spawnExposedJointRebarStubs(comp);
        const outDir = impulseVec ? impulseVec.clone().normalize() : new THREE.Vector3(0, 1, 0);
        _spawnFracturedDebrisChunks(comp, hitPoint || comp.pos, outDir, 2);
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

  // Called by LMB TK Grab when player seizes an individual column, wall panel, or slab!
  function ripComponent(comp, hitPoint, hitNormal) {
    if (!comp || comp.state === 'broken') return null;
    if (comp.state === 'supported') {
      comp.hp = 0;
      _breakComponentJoints(comp);
      _spawnExposedJointRebarStubs(comp);
      _spawnFracturedDebrisChunks(comp, hitPoint || comp.pos, hitNormal, 3);
      const pop = hitNormal ? hitNormal.clone().multiplyScalar(1.6) : new THREE.Vector3(0, 1.2, 0);
      _activateComponentDynamic(comp, pop, new THREE.Vector3(0.4, 0.3, 0.4));
      if (hitPoint && typeof fxDebris === 'function') fxDebris(hitPoint.x, hitPoint.y, hitPoint.z, 0x6f6a64, 12);
      if (hitPoint && typeof fxSparks === 'function') fxSparks(hitPoint.x, hitPoint.y, hitPoint.z);
      if (typeof audioBreak === 'function') audioBreak();
      evaluateAssemblyStability(comp.assembly);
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

    // Foundation tear dust + sparks + debris chunks at the base
    if (hitPoint && members.length > 0) {
      _spawnFracturedDebrisChunks(members[0], new THREE.Vector3(b.x, asm.gy + 0.8, b.z), new THREE.Vector3(0, 1, 0), 3);
    }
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
        lv.y + rotV.y - 0.4,
        lv.z + rotV.z - jitter
      );
      const compAng = new THREE.Vector3(
        av.x + jitter * 0.45,
        av.y + jitter * 0.30,
        av.z - jitter * 0.45
      );
      _activateComponentDynamic(c, compVel, compAng);
      releasedCount++;
    }

    // Spawn a few fractured debris chunks & exposed rebar at the base tear line
    if (members.length > 0) {
      _spawnExposedJointRebarStubs(members[0].comp);
      _spawnFracturedDebrisChunks(members[0].comp, new THREE.Vector3(rootPos.x, asm.gy + 1.2, rootPos.z), new THREE.Vector3(0, 1, 0), 3);
    }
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

    if (asm.components.length > 0) {
      _spawnExposedJointRebarStubs(asm.components[0]);
      _spawnFracturedDebrisChunks(asm.components[0], hitPoint || new THREE.Vector3(b.x, asm.gy + 2.0, b.z), dir, 3);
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
            _spawnExposedJointRebarStubs(comp);
            if ((comp.instIdx & 1) === 0) {
              _spawnFracturedDebrisChunks(comp, comp.pos, new THREE.Vector3(dx * invD, 0.4, dz * invD), 2);
            }
            _activateComponentDynamic(comp, imp, new THREE.Vector3(
              (_hash(comp.instIdx * 5) - 0.5) * 4.0,
              (_hash(comp.instIdx * 9) - 0.5) * 3.0,
              (_hash(comp.instIdx * 13) - 0.5) * 4.0
            ));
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

    // Continuous downward validation for bodies already in SLEEPING: if support underneath
    // disappeared (e.g. lower slab/column shattered or ripped away), restore active gravity!
    if (body.sleepState === CANNON.Body.SLEEPING) {
      if (hasValidator) {
        const gv = validateBodyGravitySupport(body);
        if (gv.outOfBounds) return true;
        if (!gv.supported) {
          body.wakeUp();
          body.timeLastSleepy = 0;
          rec.settleTime = 0;
          if (body.velocity.y > -0.15) body.velocity.y = Math.min(body.velocity.y, -0.35);
        } else {
          return false;
        }
      } else {
        return false;
      }
    }

    body.velocity.x *= airDrag;
    body.velocity.z *= airDrag;
    body.angularVelocity.scale(spinDrag, body.angularVelocity);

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
        const rebound = -body.velocity.y * bounceK;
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

    if (linSp < sleepSpeed * 2.1 && angSp < sleepSpeed * 2.6) {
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
            if (typeof body.sleep === 'function') body.sleep();
          }
        } else {
          rec.settleTime = Math.max(0, (rec.settleTime || 0) - stepDt * 2.0);
        }
      } else {
        // Suspended above terrain with no downward support -> prevent sleeping & keep active gravity!
        rec.settleTime = 0;
        body.timeLastSleepy = 0;
        body.sleepState = CANNON.Body.AWAKE;
        if (body.velocity.y > -0.15) body.velocity.y = Math.min(body.velocity.y, -0.35);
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
    if (ud.structComp) {
      const comp = ud.structComp;
      comp.state = 'broken';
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
    const now = _now();
    const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

    // 7.0. Process queued high-stress Cannon.js collision impacts safely post-step
    _processPendingImpacts();

    // 7.1. Sync any currently held whole-building root assemblies right after Cannon.js physics steps
    for (let a = 0; a < _assemblies.length; a++) {
      if (_assemblies[a].rootHeld) syncBuildingRootTransform(_assemblies[a]);
    }

    // 7a. Release staggered upper-floor pancake collapse components on schedule
    for (let i = _pendingCollapses.length - 1; i >= 0; i--) {
      const p = _pendingCollapses[i];
      if (now >= p.releaseAt) {
        _pendingCollapses.splice(i, 1);
        if (p.comp.state === 'supported') {
          _activateComponentDynamic(p.comp, p.vel, p.angVel);
        }
      }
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
        oob = _dampAndSleepBody(comp, body, comp.halfExtents, stepDt, compAirDrag, compSpinDrag, COMP_SLEEP_SPEED, 0.10, now);
      }

      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }

      comp.pos.set(bp.x, bp.y, bp.z);
      comp.quat.set(bq.x, bq.y, bq.z, bq.w);
      _writeComponentInstance(comp);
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
        oob = _dampAndSleepBody(db, body, db.halfExtents, stepDt, debAirDrag, debSpinDrag, DEBRIS_SLEEP_SPEED, 0.10, now);
      }
      if (oob || bp.y < -20.0) {
        despawnBody(body);
        continue;
      }
      db.pos.set(bp.x, bp.y, bp.z);
      db.quat.set(bq.x, bq.y, bq.z, bq.w);
      if (db.mesh) {
        db.mesh.position.copy(db.pos);
        db.mesh.quaternion.copy(db.quat);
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
  }

  function disposeStructuralAssemblies() {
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

    _assemblies.length = 0;
    _assemblyById.clear();
    _dynamicComps.length = 0;
    _pendingCollapses.length = 0;
    _pendingImpacts.length = 0;
    _pools = null;
  }

  function resetStructuralAssemblies() {
    // Restore every component, joint, rigid body, root container, and instanced matrix cleanly in place
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      for (let a = 0; a < _assemblies.length; a++) {
        const asm = _assemblies[a];
        if (asm.rootBody) {
          try { PHYS_WORLD.removeBody(asm.rootBody); } catch (_) {}
          asm.rootBody = null;
        }
        asm.rootHeld = false;
        asm.heldMembers = null;
        if (asm.rootNode) {
          asm.rootNode.position.copy(asm.initRootPos);
          asm.rootNode.quaternion.copy(asm.initRootQuat);
        }

        for (let ci = 0; ci < asm.components.length; ci++) {
          const c = asm.components[ci];
          if (c.body) {
            try { PHYS_WORLD.removeBody(c.body); } catch (_) {}
            c.body = null;
          }
          c.state = 'supported';
          c.shattered = false;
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

        if (!asm.proxyBody && typeof CANNON !== 'undefined') {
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
      }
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
    dispose: disposeStructuralAssemblies,
    despawnBody,
    getAssemblies: () => _assemblies,
    getAssemblyById: (id) => _assemblyById.get(id) || null,
    getDynamicComponents: () => _dynamicComps,
    getPools: () => _pools,
    getJointRebarStubs: () => _jointRebarStubs,
    getRebarPickables: () => _rebarPickables,
    getDebrisPickables: () => _debrisPickables,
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

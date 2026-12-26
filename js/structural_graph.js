// ============================================================
// structural_graph.js — Red Faction: Guerrilla (Geo-Mod 2.0)-style
// live, event-driven structural bond & stress graph.
//
// Features:
//   - Lazy per-building bond graph built on first strike/break.
//   - Asymmetric impact-centered Voronoi wall fracture: hitting a
//     corner/edge detaches jagged chunks RIGHT AT `hitPos` while
//     surviving sections stay pinned if connected to a column,
//     ground base, or neighboring panel.
//   - Fast event-driven BFS ground-path connectivity check (zero
//     floating ghost bricks).
//   - Cantilever/overload stress check with 0.25–0.65 s groan
//     telegraph (procedural creak/groan audio, micro-sag, jitter,
//     faint dust trickle) before snapping overloaded overhangs.
//   - Zero fake decorative pebbles; zero per-frame full-city scans.
// ============================================================
(function initStructuralGraph(global) {
  'use strict';

  const CONFIG = {
    GROUND_TOL: 0.35,               // m above asm.gy to mark node isGrounded
    BOND_TOL: 0.28,                 // m AABB inflation tolerance for neighbor bonds

    // Bond strength & load capacities
    BOND_STRENGTH_COLUMN: 100,
    COLUMN_LOAD_CAP: 1150,          // kg
    BOND_STRENGTH_WALL: 60,
    WALL_LOAD_CAP: 480,             // kg
    BOND_STRENGTH_SLAB: 36,
    SLAB_LOAD_CAP: 680,             // kg

    // Cantilever / overload thresholds
    MAX_CANTILEVER_SPAN: 4.5,       // m horizontal dist from nearest column-supported chain
    CANTILEVER_LOAD_CAP: 680,       // kg unsupported overhang bay mass
    OVERLOAD_STRESS_THRESHOLD: 1.0, // combined span + mass ratio to trigger shear telegraph

    // Groan / telegraph timing
    GROAN_DELAY_MIN: 0.25,          // s
    GROAN_DELAY_MAX: 0.65,          // s
    SAG_AMOUNT: 0.038,              // m downward micro-sag during telegraph
    JITTER_AMP: 0.011,              // m high-frequency micro-jitter

    // Localized impact fracture radii (normalized panel UV [-0.5, 0.5]^2)
    BREACH_RADIUS_SLEDGE_LMB: 0.28,
    BREACH_RADIUS_SLEDGE_RMB: 0.34,
    BREACH_RADIUS_IMPACT_MAX: 0.52,

    // Body caps (GTX 1050 Ti 75 FPS safeguard)
    MAX_PINNED_SUBPIECES: 96,
    MAX_DYNAMIC_SUBPIECES: 48,
  };

  const _graphs = new Map();          // asm.id -> graph
  const _pinnedSubPieces = [];        // live pinned fractured wall sections
  const _dynamicSubPieces = [];       // falling Cannon.js fractured wall sections
  const _activeGroans = [];           // overloaded nodes awaiting shear snap
  let _nodeSeq = 1;
  let _subSeq = 1;
  let _bondSeq = 1;
  let _simTime = 0;
  let _lastGroanAudioT = -10;

  // Scratch math (zero per-frame allocations)
  const _invQ = new THREE.Quaternion();
  const _tmpV = new THREE.Vector3();
  const _tmpV2 = new THREE.Vector3();
  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();

  function _getSA() {
    return (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES && STRUCTURAL_ASSEMBLIES._internal)
      ? STRUCTURAL_ASSEMBLIES._internal
      : null;
  }

  function _hash(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function _computeNodeAABB(pos, quat, hx, hy, hz, out) {
    // Rotate local basis vectors via quaternion matrix elements
    const x = quat.x, y = quat.y, z = quat.z, w = quat.w;
    const m00 = 1 - 2 * (y * y + z * z), m01 = 2 * (x * y - z * w), m02 = 2 * (x * z + y * w);
    const m10 = 2 * (x * y + z * w),     m11 = 1 - 2 * (x * x + z * z), m12 = 2 * (y * z - x * w);
    const m20 = 2 * (x * z - y * w),     m21 = 2 * (y * z + x * w),     m22 = 1 - 2 * (x * x + y * y);
    const ex = Math.abs(m00) * hx + Math.abs(m01) * hy + Math.abs(m02) * hz;
    const ey = Math.abs(m10) * hx + Math.abs(m11) * hy + Math.abs(m12) * hz;
    const ez = Math.abs(m20) * hx + Math.abs(m21) * hy + Math.abs(m22) * hz;
    out.minX = pos.x - ex; out.maxX = pos.x + ex;
    out.minY = pos.y - ey; out.maxY = pos.y + ey;
    out.minZ = pos.z - ez; out.maxZ = pos.z + ez;
    return out;
  }

  function _aabbsTouch(a, b, tol) {
    return (a.minX - tol <= b.maxX && a.maxX + tol >= b.minX &&
            a.minY - tol <= b.maxY && a.maxY + tol >= b.minY &&
            a.minZ - tol <= b.maxZ && a.maxZ + tol >= b.minZ);
  }

  function _isColumnRole(role) {
    return role === 'column_perimeter' || role === 'column_interior';
  }

  function _isSlabRole(role) {
    return role === 'slab' || role === 'roof_slab';
  }

  function _classifyBond(a, b) {
    const aCol = _isColumnRole(a.role), bCol = _isColumnRole(b.role);
    const aSlab = _isSlabRole(a.role), bSlab = _isSlabRole(b.role);
    if (aCol && (bCol || bSlab)) {
      return { type: 'column_support', strength: CONFIG.BOND_STRENGTH_COLUMN, maxStrength: CONFIG.BOND_STRENGTH_COLUMN, loadCap: CONFIG.COLUMN_LOAD_CAP };
    }
    if (bCol && aSlab) {
      return { type: 'column_support', strength: CONFIG.BOND_STRENGTH_COLUMN, maxStrength: CONFIG.BOND_STRENGTH_COLUMN, loadCap: CONFIG.COLUMN_LOAD_CAP };
    }
    if (aSlab && bSlab) {
      return { type: 'slab_cantilever', strength: CONFIG.BOND_STRENGTH_SLAB, maxStrength: CONFIG.BOND_STRENGTH_SLAB, loadCap: CONFIG.SLAB_LOAD_CAP };
    }
    return { type: 'wall_shear', strength: CONFIG.BOND_STRENGTH_WALL, maxStrength: CONFIG.BOND_STRENGTH_WALL, loadCap: CONFIG.WALL_LOAD_CAP };
  }

  function _addBond(graph, a, b) {
    if (a === b) return null;
    for (let i = 0; i < a.bonds.length; i++) {
      const existing = a.bonds[i];
      if (existing.a === b || existing.b === b) return existing;
    }
    const spec = _classifyBond(a, b);
    const bond = {
      id: _bondSeq++,
      a,
      b,
      type: spec.type,
      strength: spec.strength,
      maxStrength: spec.maxStrength,
      loadCap: spec.loadCap,
      intact: true,
    };
    a.bonds.push(bond);
    b.bonds.push(bond);
    graph.bonds.push(bond);
    return bond;
  }

  function _severNodeBonds(node) {
    let broken = 0;
    for (let i = 0; i < node.bonds.length; i++) {
      const bd = node.bonds[i];
      if (bd.intact) {
        bd.intact = false;
        broken++;
      }
    }
    return broken;
  }

  function _buildBondsForNode(graph, node) {
    const tol = CONFIG.BOND_TOL;
    for (let i = 0; i < graph.nodes.length; i++) {
      const other = graph.nodes[i];
      if (other === node || other.state === 'broken' || other.state === 'replaced') continue;
      if (_aabbsTouch(node.aabb, other.aabb, tol)) {
        _addBond(graph, node, other);
      }
    }
  }

  // ============================================================
  // Lazy Per-Building Bond Graph
  // ============================================================
  function ensureGraph(asm) {
    if (!asm) return null;
    const key = asm.id || asm;
    let graph = _graphs.get(key);
    if (graph) return graph;

    graph = {
      id: key,
      asm,
      gy: asm.gy || 0,
      nodes: [],
      bonds: [],
      compToNode: new Map(),
      needsBfs: false,
      overloadedCount: 0,
    };

    const comps = asm.components || [];
    for (let i = 0; i < comps.length; i++) {
      const comp = comps[i];
      if (!comp || comp.state === 'broken') continue;
      const aabb = _computeNodeAABB(comp.pos, comp.quat, comp.halfExtents.x, comp.halfExtents.y, comp.halfExtents.z, {
        minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
      });
      const node = {
        id: _nodeSeq++,
        graph,
        kind: 'comp',
        comp,
        subPiece: null,
        role: comp.role,
        floor: comp.floor || 0,
        pos: comp.pos,
        halfExtents: comp.halfExtents,
        quat: comp.quat,
        aabb,
        mass: comp.mass || 120,
        hp: comp.hp,
        maxHp: comp.maxHp || 30,
        isGrounded: aabb.minY <= graph.gy + CONFIG.GROUND_TOL,
        hasColSupport: false,
        state: 'intact', // 'intact' | 'stressed' | 'broken' | 'replaced'
        bonds: [],
        groanTimer: -1,
        groanDur: 0,
        dustAccum: 0,
        basePos: null,
        leanX: 0,
        leanZ: 0,
      };
      graph.nodes.push(node);
      graph.compToNode.set(comp, node);
    }

    // Build all undirected AABB neighbor bonds once on lazy init
    const tol = CONFIG.BOND_TOL;
    for (let i = 0; i < graph.nodes.length; i++) {
      const a = graph.nodes[i];
      for (let j = i + 1; j < graph.nodes.length; j++) {
        const b = graph.nodes[j];
        if (_aabbsTouch(a.aabb, b.aabb, tol)) {
          _addBond(graph, a, b);
        }
      }
    }

    _graphs.set(key, graph);
    return graph;
  }

  // ============================================================
  // Procedural Structural Groan / Creak Audio
  // ============================================================
  function playStructuralGroan() {
    if (_simTime - _lastGroanAudioT < 0.35) return;
    _lastGroanAudioT = _simTime;
    if (typeof muted !== 'undefined' && muted) return;
    if (typeof AC === 'undefined' || !AC) {
      if (typeof audioInit === 'function') audioInit();
    }
    if (typeof AC === 'undefined' || !AC || AC.state === 'suspended') return;
    const dst = (typeof masterGain !== 'undefined' && masterGain) ? masterGain : AC.destination;
    const t0 = AC.currentTime;
    const dur = 0.48;

    // Low stressed concrete/steel groan
    const osc = AC.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(64 + Math.random() * 14, t0);
    osc.frequency.linearRampToValueAtTime(42 + Math.random() * 8, t0 + dur);

    const filt = AC.createBiquadFilter();
    filt.type = 'bandpass';
    filt.Q.value = 3.6;
    filt.frequency.setValueAtTime(160, t0);
    filt.frequency.exponentialRampToValueAtTime(86, t0 + dur);

    const gain = AC.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.22, t0 + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(filt); filt.connect(gain); gain.connect(dst);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
    osc.onended = () => { osc.disconnect(); filt.disconnect(); gain.disconnect(); };
  }

  // ============================================================
  // Sub-Piece Detachment & Disposal (Real Voronoi Cladding + Rebar)
  // ============================================================
  function _disposeSubPiece(sub) {
    if (!sub || sub.dead) return;
    sub.dead = true;
    const pIdx = _pinnedSubPieces.indexOf(sub);
    if (pIdx >= 0) _pinnedSubPieces.splice(pIdx, 1);
    const dIdx = _dynamicSubPieces.indexOf(sub);
    if (dIdx >= 0) _dynamicSubPieces.splice(dIdx, 1);
    if (sub.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
      try { PHYS_WORLD.removeBody(sub.body); } catch (_) {}
      sub.body = null;
    }
    if (sub.mesh && sub.mesh.parent) {
      sub.mesh.parent.remove(sub.mesh);
    }
    if (sub.mesh && sub.mesh.geometry && typeof sub.mesh.geometry.dispose === 'function') {
      sub.mesh.geometry.dispose();
    }
  }

  function _detachSubPieceDynamic(sub, vel, angVel) {
    if (!sub || sub.dead) return;
    const pIdx = _pinnedSubPieces.indexOf(sub);
    if (pIdx >= 0) _pinnedSubPieces.splice(pIdx, 1);

    if (sub.body) {
      sub.body.type = CANNON.Body.DYNAMIC;
      sub.body.mass = sub.mass;
      sub.body.updateMassProperties();
      sub.body.collisionFilterGroup = 1;
      sub.body.collisionFilterMask = -1;
      sub.body._customPhysics = true;
      sub.body.linearDamping = 0.05;
      sub.body.angularDamping = 0.20;
      sub.body.allowSleep = false;
      sub.body.sleepSpeedLimit = 0.18;
      sub.body.sleepTimeLimit = 0.55;
      sub.body.wakeUp();
      if (vel) sub.body.velocity.set(vel.x, vel.y, vel.z);
      if (angVel) sub.body.angularVelocity.set(angVel.x, angVel.y, angVel.z);
    }

    sub.state = 'dynamic';
    if (_dynamicSubPieces.indexOf(sub) < 0) _dynamicSubPieces.push(sub);

    while (_dynamicSubPieces.length > CONFIG.MAX_DYNAMIC_SUBPIECES) {
      let dropIdx = -1;
      for (let i = 0; i < _dynamicSubPieces.length; i++) {
        const s = _dynamicSubPieces[i];
        const held = (typeof tk !== 'undefined' && tk && tk.held && tk.held.rec === s);
        if (!held) { dropIdx = i; break; }
      }
      if (dropIdx < 0) break;
      _disposeSubPiece(_dynamicSubPieces[dropIdx]);
    }
  }

  function _detachNodeDynamic(node, vel, angVel) {
    if (!node || node.state === 'broken' || node.state === 'replaced') return;
    node.state = 'broken';
    _severNodeBonds(node);

    const gIdx = _activeGroans.indexOf(node);
    if (gIdx >= 0) _activeGroans.splice(gIdx, 1);

    const sa = _getSA();
    if (node.kind === 'subpiece' && node.subPiece) {
      _detachSubPieceDynamic(node.subPiece, vel, angVel);
    } else if (node.kind === 'comp' && node.comp && node.comp.state === 'supported' && sa) {
      sa.breakComponentJoints(node.comp);
      const v = vel ? new THREE.Vector3(vel.x, vel.y, vel.z) : new THREE.Vector3(0, -0.8, 0);
      const av = angVel ? new THREE.Vector3(angVel.x, angVel.y, angVel.z) : new THREE.Vector3(
        (_hash(node.id * 7) - 0.5) * 1.4,
        (_hash(node.id * 11) - 0.5) * 0.9,
        (_hash(node.id * 13) - 0.5) * 1.4
      );
      sa.activateComponentDynamic(node.comp, v, av, true);
    }
  }

  // ============================================================
  // Localized Asymmetric Impact-Centered Wall Fracture
  // ============================================================
  function _clampUV(val) {
    return Math.max(-0.42, Math.min(0.42, val));
  }

  function _buildImpactSeeds(hitU, hitV) {
    // 2 tight jagged seeds clustered around (hitU, hitV) -> localized breach chunks
    const inX = hitU > 0 ? -1 : 1;
    const inY = hitV > 0 ? -1 : 1;
    const s0 = [_clampUV(hitU), _clampUV(hitV)];
    const s1 = [_clampUV(hitU + inX * 0.14), _clampUV(hitV + inY * 0.12)];

    // 3 larger surviving slab/wedge seeds positioned across the far quadrants opposite hit
    const s2 = [_clampUV(-hitU * 0.85 + inX * 0.14), _clampUV(hitV * 0.65)];
    const s3 = [_clampUV(hitU * 0.55), _clampUV(-hitV * 0.85 + inY * 0.14)];
    const s4 = [_clampUV(-hitU * 0.88 + inX * 0.16), _clampUV(-hitV * 0.88 + inY * 0.16)];

    return [s0, s1, s2, s3, s4];
  }

  function _fractureWallPanelLocalized(graph, node, hitPoint, impactDir, stress, opts) {
    const sa = _getSA();
    const comp = node.comp;
    if (!sa || !comp) return null;
    const root = sa.getDynRoot();
    if (!root) return null;

    // Project exact world hitPoint into panel's local [-0.5, 0.5]^2 space
    _invQ.copy(comp.quat).invert();
    _tmpV.set(
      (hitPoint ? hitPoint.x : comp.pos.x) - comp.pos.x,
      (hitPoint ? hitPoint.y : comp.pos.y) - comp.pos.y,
      (hitPoint ? hitPoint.z : comp.pos.z) - comp.pos.z
    ).applyQuaternion(_invQ);

    const hitU = _clampUV(_tmpV.x / Math.max(0.5, comp.dims.x));
    const hitV = _clampUV(_tmpV.y / Math.max(0.5, comp.dims.y));

    const seeds = _buildImpactSeeds(hitU, hitV);
    const cells = sa.clipUnitSquareVoronoi(seeds);
    if (!cells || !cells.length) return null;

    const mats = sa.getShardMaterialsForComp(comp);

    // Determine breach radius from impact source & stress
    const isSledge = opts && opts.source === 'sledge';
    const isOverhead = opts && opts.isOverhead;
    const breachR = isSledge
      ? (isOverhead ? CONFIG.BREACH_RADIUS_SLEDGE_RMB : CONFIG.BREACH_RADIUS_SLEDGE_LMB)
      : Math.min(CONFIG.BREACH_RADIUS_IMPACT_MAX, 0.28 + Math.max(0, (stress - 18) * 0.008));

    // Find closest cell to exact (hitU, hitV) so at least the impact cell always breaks free
    let closestIdx = 0;
    let closestDist = Infinity;
    for (let i = 0; i < cells.length; i++) {
      const d = Math.hypot(cells[i].cx - hitU, cells[i].cy - hitV);
      if (d < closestDist) { closestDist = d; closestIdx = i; }
    }

    // Remove parent wall panel collider/instance & replace parent graph node
    sa.breakComponentJoints(comp);
    sa.wakeNeighborsAround(comp.pos, comp.halfExtents, comp.body);
    sa.removeCompBody(comp);
    _severNodeBonds(node);
    node.state = 'replaced';

    // Outward impulse direction
    const dx = impactDir ? impactDir.x : 0;
    const dy = impactDir ? impactDir.y : 0.1;
    const dz = impactDir ? impactDir.z : 0;
    const dLen = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / dLen, ndy = dy / dLen, ndz = dz / dLen;

    const newNodes = [];
    let detachedCount = 0;
    let survivingCount = 0;

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const built = sa.buildSingleVoronoiCellGeo(cell, 7101 + _subSeq * 37 + i * 97, false);
      if (!built || !built.geo) continue;

      const mesh = new THREE.Mesh(built.geo, mats);
      const id = 'GSUB_' + (_subSeq++);
      mesh.name = 'GRAPH_SUB_' + id;
      mesh.scale.set(comp.dims.x, comp.dims.y, comp.dims.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      _tmpV2.set(
        built.offset.x * comp.dims.x,
        built.offset.y * comp.dims.y,
        built.offset.z * comp.dims.z
      ).applyQuaternion(comp.quat);
      const pos = new THREE.Vector3(comp.pos.x + _tmpV2.x, comp.pos.y + _tmpV2.y, comp.pos.z + _tmpV2.z);
      const quat = comp.quat.clone();
      mesh.position.copy(pos);
      mesh.quaternion.copy(quat);

      const hx = Math.max(0.10, built.normHalf.x * comp.dims.x * 0.96);
      const hy = Math.max(0.10, built.normHalf.y * comp.dims.y * 0.96);
      const hz = Math.max(0.08, built.normHalf.z * comp.dims.z * 0.96);
      const mass = Math.max(10, Math.round(comp.mass * built.massFrac));
      const seizeMass = Math.min(11.2, Math.max(3.5, (comp.seizeMass || 9.0) * built.massFrac));

      const distUV = Math.hypot(cell.cx - hitU, cell.cy - hitV);
      const shouldDetach = (i === closestIdx) || (distUV <= breachR);

      let body = null;
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
        body = new CANNON.Body({
          mass: shouldDetach ? mass : 0,
          material: typeof PHYS_MAT_PROP !== 'undefined' ? PHYS_MAT_PROP : undefined,
        });
        body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
        body.position.set(pos.x, pos.y, pos.z);
        body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
        body.type = shouldDetach ? CANNON.Body.DYNAMIC : CANNON.Body.STATIC;
        body.collisionFilterGroup = 1;
        body.collisionFilterMask = -1;
        body._customPhysics = true;
        body.linearDamping = 0.05;
        body.angularDamping = 0.20;
        body.allowSleep = false;
        body.sleepSpeedLimit = 0.18;
        body.sleepTimeLimit = 0.55;
        PHYS_WORLD.addBody(body);
      }

      const sub = {
        id,
        kind: 'graph_subpiece',
        role: 'wall_panel',
        tkGrabbable: true,
        tkTag: 'fractured_wall_piece',
        buildingId: comp.buildingId,
        originBuildingId: comp.buildingId,
        assembly: comp.assembly,
        storyProtected: false,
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
        hp: Math.max(8, Math.round(comp.maxHp * 0.65 * built.massFrac + 6)),
        maxHp: Math.max(8, Math.round(comp.maxHp * 0.65 * built.massFrac + 6)),
        stressThreshold: Math.max(10, comp.stressThreshold * 0.72),
        state: shouldDetach ? 'dynamic' : 'supported',
        settleTime: 0,
        dead: false,
        lastHitT: _simTime,
        graphNode: null,
      };

      mesh.userData = {
        tkGrabbable: true,
        tkKind: 'struct_comp',
        tkTag: 'fractured_wall_piece',
        graphSubPiece: sub,
        originBuildingId: comp.buildingId,
      };
      if (body) {
        body.userData = {
          graphSubPiece: sub,
          originBuildingId: comp.buildingId,
          isCollapseDebris: shouldDetach,
          tkGrabbable: true,
        };
      }

      root.add(mesh);

      if (shouldDetach) {
        const kick = 2.0 + _hash(_subSeq * 17 + i * 29) * 1.8;
        const vel = { x: ndx * kick, y: ndy * kick + 0.35, z: ndz * kick };
        const angVel = {
          x: (_hash(_subSeq * 7 + i * 19) - 0.5) * 3.0,
          y: (_hash(_subSeq * 11 + i * 23) - 0.5) * 2.2,
          z: (_hash(_subSeq * 13 + i * 31) - 0.5) * 3.0,
        };
        _detachSubPieceDynamic(sub, vel, angVel);
        detachedCount++;
      } else {
        const aabb = _computeNodeAABB(pos, quat, hx, hy, hz, {
          minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
        });
        const subNode = {
          id: _nodeSeq++,
          graph,
          kind: 'subpiece',
          comp: null,
          subPiece: sub,
          role: 'wall_panel',
          floor: comp.floor || 0,
          pos,
          halfExtents: sub.halfExtents,
          quat,
          aabb,
          mass,
          hp: sub.hp,
          maxHp: sub.maxHp,
          isGrounded: aabb.minY <= graph.gy + CONFIG.GROUND_TOL,
          hasColSupport: false,
          state: 'intact',
          bonds: [],
          groanTimer: -1,
          groanDur: 0,
          dustAccum: 0,
          basePos: null,
          leanX: 0,
          leanZ: 0,
        };
        sub.graphNode = subNode;
        graph.nodes.push(subNode);
        _pinnedSubPieces.push(sub);
        newNodes.push(subNode);
        survivingCount++;
      }
    }

    // Keep pinned subpiece pool bounded on GTX 1050 Ti
    while (_pinnedSubPieces.length > CONFIG.MAX_PINNED_SUBPIECES) {
      const oldest = _pinnedSubPieces[0];
      if (oldest.graphNode) _detachNodeDynamic(oldest.graphNode, null, null);
      else _disposeSubPiece(oldest);
    }

    // Build AABB bonds between surviving sub-pieces and intact neighbors (columns, ground, slabs, siblings)
    for (let i = 0; i < newNodes.length; i++) {
      _buildBondsForNode(graph, newNodes[i]);
    }

    if (hitPoint && typeof fxDebris === 'function') fxDebris(hitPoint.x, hitPoint.y, hitPoint.z, 0x706a64, 12);
    if (hitPoint && typeof audioBreak === 'function') audioBreak();

    // Immediately verify connectivity & cantilever stress!
    const evalRes = evaluateGraph(graph, hitPoint);
    return {
      shattered: true,
      localizedBreak: true,
      component: comp,
      detachedCount,
      survivingCount,
      evalRes,
    };
  }

  // ============================================================
  // Event-Driven BFS Ground-Path & Cantilever Stress Check
  // ============================================================
  function evaluateGraph(graph, hitPoint) {
    if (!graph) return { detachedIslands: 0, newlyStressed: 0 };
    const nodes = graph.nodes;
    const nLen = nodes.length;

    // 1) Fast BFS Ground-Path Connectivity Check
    const visited = new Set();
    const queue = [];
    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if ((n.state === 'intact' || n.state === 'stressed') && n.isGrounded) {
        visited.add(n);
        queue.push(n);
      }
    }
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      for (let i = 0; i < cur.bonds.length; i++) {
        const bd = cur.bonds[i];
        if (!bd.intact) continue;
        const other = bd.a === cur ? bd.b : bd.a;
        if ((other.state === 'intact' || other.state === 'stressed') && !visited.has(other)) {
          visited.add(other);
          queue.push(other);
        }
      }
    }

    let detachedIslands = 0;
    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if ((n.state === 'intact' || n.state === 'stressed') && !visited.has(n)) {
        _detachNodeDynamic(n, { x: 0, y: -0.9, z: 0 }, null);
        detachedIslands++;
      }
    }

    // 2) Vertical Column Support Chain BFS (true vertical bearing alignment!)
    for (let i = 0; i < nLen; i++) nodes[i].hasColSupport = false;
    const colQueue = [];
    for (let i = 0; i < nLen; i++) {
      const n = nodes[i];
      if (n.state !== 'intact' && n.state !== 'stressed') continue;
      if (n.isGrounded && (_isColumnRole(n.role) || n.role === 'wall_panel')) {
        n.hasColSupport = true;
        colQueue.push(n);
      }
    }
    head = 0;
    while (head < colQueue.length) {
      const cur = colQueue[head++];
      for (let i = 0; i < cur.bonds.length; i++) {
        const bd = cur.bonds[i];
        if (!bd.intact) continue;
        const other = bd.a === cur ? bd.b : bd.a;
        if (other.hasColSupport || (other.state !== 'intact' && other.state !== 'stressed')) continue;
        if (other.pos.y <= cur.pos.y + 0.35) continue;

        const dx = Math.abs(other.pos.x - cur.pos.x);
        const dz = Math.abs(other.pos.z - cur.pos.z);

        // Columns only inherit vertical support from a column/wall chain directly beneath them
        // (prevents an adjacent bay's middle column from falsely holding up a cantilevered corner column!)
        if (_isColumnRole(other.role)) {
          if (dx <= 1.25 && dz <= 1.25 && _isColumnRole(cur.role)) {
            other.hasColSupport = true;
            colQueue.push(other);
          } else if (_isSlabRole(cur.role)) {
            // Only inherit through a slab if an intact column exists directly below `other` on floor - 1
            for (let k = 0; k < nLen; k++) {
              const below = nodes[k];
              if (!below.hasColSupport || !_isColumnRole(below.role)) continue;
              if (below.floor !== other.floor - 1) continue;
              if (Math.abs(below.pos.x - other.pos.x) <= 0.95 && Math.abs(below.pos.z - other.pos.z) <= 0.95) {
                other.hasColSupport = true;
                colQueue.push(other);
                break;
              }
            }
          }
          continue;
        }

        // Slabs require >= 2 intact column-supported piers beneath them (otherwise cantilevered overhang!)
        if (_isSlabRole(other.role)) {
          let supportPiers = 0;
          for (let bi = 0; bi < other.bonds.length; bi++) {
            const b2 = other.bonds[bi];
            if (!b2.intact) continue;
            const pier = b2.a === other ? b2.b : b2.a;
            if (pier.hasColSupport && pier.pos.y < other.pos.y - 0.25 && _isColumnRole(pier.role)) {
              supportPiers++;
            }
          }
          if (supportPiers >= 3) {
            other.hasColSupport = true;
            colQueue.push(other);
          }
          continue;
        }

        // Upper wall panels stay supported only when directly backed by a supported column or grounded wall
        if (other.role === 'wall_panel') {
          if (dx <= cur.halfExtents.x + other.halfExtents.x + 0.35 &&
              dz <= cur.halfExtents.z + other.halfExtents.z + 0.35) {
            other.hasColSupport = true;
            colQueue.push(other);
          }
        }
      }
    }

    // 3) Cantilever / Overload Stress Check on Unsupported Upper Clusters
    const clusterVisited = new Set();
    let newlyStressed = 0;
    const sa = _getSA();

    for (let i = 0; i < nLen; i++) {
      const seed = nodes[i];
      if (seed.state !== 'intact' || seed.isGrounded || seed.hasColSupport || clusterVisited.has(seed)) continue;

      const cluster = [];
      const cQueue = [seed];
      clusterVisited.add(seed);
      let ch = 0;
      let overhangMass = 0;
      let hasUpperCol = false;
      let minFloor = seed.floor;

      while (ch < cQueue.length) {
        const cur = cQueue[ch++];
        cluster.push(cur);
        overhangMass += cur.mass;
        if (_isColumnRole(cur.role)) hasUpperCol = true;
        if (cur.floor < minFloor) minFloor = cur.floor;

        for (let bi = 0; bi < cur.bonds.length; bi++) {
          const bd = cur.bonds[bi];
          if (!bd.intact) continue;
          const nb = bd.a === cur ? bd.b : bd.a;
          if (nb.state !== 'intact' || nb.isGrounded || nb.hasColSupport || clusterVisited.has(nb)) continue;
          clusterVisited.add(nb);
          cQueue.push(nb);
        }
      }

      // Measure horizontal span from nearest intact column-supported or grounded anchor
      let maxSpanH = 0;
      let nearestAnchorX = seed.pos.x, nearestAnchorZ = seed.pos.z;
      for (let ci = 0; ci < cluster.length; ci++) {
        const cn = cluster[ci];
        let bestDist = Infinity;
        for (let ai = 0; ai < nLen; ai++) {
          const an = nodes[ai];
          if ((an.state !== 'intact' && an.state !== 'stressed') || (!an.hasColSupport && !an.isGrounded)) continue;
          const d = Math.hypot(cn.pos.x - an.pos.x, cn.pos.z - an.pos.z);
          if (d < bestDist) {
            bestDist = d;
            if (ci === 0) { nearestAnchorX = an.pos.x; nearestAnchorZ = an.pos.z; }
          }
        }
        if (bestDist < Infinity && bestDist > maxSpanH) maxSpanH = bestDist;
      }

      const stressRatio = (maxSpanH / CONFIG.MAX_CANTILEVER_SPAN) * 0.65 +
                          (overhangMass / CONFIG.CANTILEVER_LOAD_CAP) * 0.55;
      const cornerColumnLost = hasUpperCol && overhangMass >= CONFIG.CANTILEVER_LOAD_CAP * 0.72;

      if (stressRatio >= CONFIG.OVERLOAD_STRESS_THRESHOLD || cornerColumnLost) {
        // Telegraph groan/micro-sag/jitter (0.25–0.65 s staggered by floor)
        let lx = seed.pos.x - nearestAnchorX;
        let lz = seed.pos.z - nearestAnchorZ;
        const lLen = Math.hypot(lx, lz);
        if (lLen > 0.05) { lx /= lLen; lz /= lLen; }
        else { lx = 0; lz = 0; }

        for (let ci = 0; ci < cluster.length; ci++) {
          const cn = cluster[ci];
          cn.state = 'stressed';
          const floorDelta = Math.max(0, cn.floor - minFloor);
          const delay = Math.min(
            CONFIG.GROAN_DELAY_MAX,
            Math.max(CONFIG.GROAN_DELAY_MIN, CONFIG.GROAN_DELAY_MIN + 0.03 + floorDelta * 0.10 + _hash(cn.id * 19) * 0.08)
          );
          cn.groanDur = delay;
          cn.groanTimer = delay;
          cn.dustAccum = 0;
          cn.leanX = lx;
          cn.leanZ = lz;
          cn.basePos = cn.pos.clone();
          if (cn.kind === 'comp' && cn.comp && sa) {
            sa.tintComponentInstance(cn.comp, 0.80);
          } else if (cn.kind === 'subpiece' && cn.subPiece && cn.subPiece.mesh) {
            // Subtle shadow darkening already handled via world lighting
          }
          _activeGroans.push(cn);
          newlyStressed++;
        }
        playStructuralGroan();
      }
    }

    graph.overloadedCount = newlyStressed;
    if (detachedIslands > 0 && sa && graph.asm) {
      sa.enforceDynamicBodyCap();
    }
    return { detachedIslands, newlyStressed };
  }

  // ============================================================
  // Primary Impact Entry Point (called by applyImpactToComponent)
  // ============================================================
  function handleImpact(target, impactSpeed, impactorMass, hitPoint, impactDir, opts) {
    if (!target) return null;
    if (target.storyProtected || (target.assembly && target.assembly.storyProtected)) {
      return { protected: true, shattered: false, damaged: false };
    }
    const sa = _getSA();
    if (!sa) return null;

    const isTkThrown = !!(opts && opts.isTkThrown);
    const originId = opts && opts.originBuildingId;
    if (originId && originId !== target.buildingId && !isTkThrown) {
      return { isolated: true, shattered: false, damaged: false };
    }

    const stress = sa.computeImpactStress(impactSpeed, impactorMass, isTkThrown);
    const hpRef = hitPoint || target.pos;

    // Case A: Hit landed on a pinned fractured Voronoi sub-piece
    if (target.kind === 'graph_subpiece') {
      if (target.state !== 'supported' || target.dead) return null;
      const node = target.graphNode;
      target.lastHitT = _simTime;
      const dmg = stress * 3.2;
      target.hp -= dmg;
      if (stress >= target.stressThreshold || target.hp <= 0) {
        const dx = impactDir ? impactDir.x : 0;
        const dy = impactDir ? impactDir.y : 0.2;
        const dz = impactDir ? impactDir.z : 0;
        const len = Math.hypot(dx, dy, dz) || 1;
        const kick = Math.min(7.5, Math.max(2.0, impactSpeed * 0.22));
        if (node) {
          _detachNodeDynamic(node, { x: (dx / len) * kick, y: (dy / len) * kick + 0.3, z: (dz / len) * kick }, null);
          const evalRes = evaluateGraph(node.graph, hpRef);
          if (typeof fxDebris === 'function') fxDebris(hpRef.x, hpRef.y, hpRef.z, 0x706a64, 10);
          if (typeof audioBreak === 'function') audioBreak();
          return { shattered: true, detached: true, localizedBreak: true, subPiece: target, evalRes };
        }
      }
      if (typeof fxDebris === 'function') fxDebris(hpRef.x, hpRef.y, hpRef.z, 0x706a64, 4);
      return { shattered: false, damaged: true, subPiece: target };
    }

    // Case B & C: Standard structural component inside an assembly
    const comp = target;
    if (comp.state === 'broken') return null;
    const asm = comp.assembly;
    if (comp.state === 'supported' && asm && !asm.physicsPromoted) {
      sa.promoteAssemblyToPhysics(asm);
    }
    const graph = ensureGraph(asm);
    if (!graph) return null;
    const node = graph.compToNode.get(comp);
    if (!node || node.state === 'broken' || node.state === 'replaced') return null;

    comp.lastHitT = _simTime;
    const dmg = stress * 3.2;
    comp.hp -= dmg;
    node.hp = comp.hp;

    // Weaken local bonds closest to hitPoint
    for (let i = 0; i < node.bonds.length; i++) {
      const bd = node.bonds[i];
      if (!bd.intact) continue;
      const other = bd.a === node ? bd.b : bd.a;
      const dist = Math.hypot(hpRef.x - other.pos.x, hpRef.y - other.pos.y, hpRef.z - other.pos.z);
      if (dist < 2.2) {
        bd.strength -= dmg * 0.55;
        if (bd.strength <= 0) bd.intact = false;
      }
    }

    const shouldBreak = (stress >= comp.stressThreshold) || (comp.hp <= 0);
    if (!shouldBreak) {
      const dmgFrac = Math.max(0.58, 0.60 + 0.40 * Math.max(0, comp.hp / comp.maxHp));
      sa.tintComponentInstance(comp, dmgFrac);
      if (typeof fxDebris === 'function') fxDebris(hpRef.x, hpRef.y, hpRef.z, 0x706a64, 5);
      return { shattered: false, damaged: true, component: comp };
    }

    // Wall panel -> localized asymmetric impact-centered Voronoi fracture!
    if (comp.role === 'wall_panel' && comp.state === 'supported') {
      return _fractureWallPanelLocalized(graph, node, hpRef, impactDir, stress, opts);
    }

    // Column / Slab / Roof slab -> real Voronoi sheared sections + live stress graph re-eval
    sa.breakComponentJoints(comp);
    sa.wakeNeighborsAround(comp.pos, comp.halfExtents, comp.body);
    const prevBody = comp.body;
    const parentVel = (prevBody && prevBody.velocity)
      ? { x: prevBody.velocity.x, y: prevBody.velocity.y, z: prevBody.velocity.z }
      : null;
    sa.removeCompBody(comp);
    _severNodeBonds(node);
    node.state = 'broken';

    const dir = (impactDir && impactDir.lengthSq && impactDir.lengthSq() > 1e-4)
      ? impactDir.clone().normalize()
      : new THREE.Vector3(0, 0.35, 1).applyQuaternion(comp.quat).normalize();
    const debris = sa.spawnFracturedDebrisChunks(comp, hpRef, dir, 0, { shatter: true, baseVel: parentVel });

    if (typeof fxDebris === 'function') fxDebris(hpRef.x, hpRef.y, hpRef.z, 0x706a64, 14);
    if (typeof fxSparks === 'function') fxSparks(hpRef.x, hpRef.y, hpRef.z);
    if (typeof audioBreak === 'function') audioBreak();
    if (typeof shakeCamera === 'function') shakeCamera(0.24);

    const evalRes = evaluateGraph(graph, hpRef);
    return {
      shattered: true,
      stress,
      component: comp,
      debris,
      evalRes,
    };
  }

  function onComponentDetached(comp, hitPoint) {
    if (!comp || !comp.assembly) return;
    const graph = ensureGraph(comp.assembly);
    if (!graph) return;
    const node = graph.compToNode.get(comp);
    if (node) {
      _severNodeBonds(node);
      node.state = 'broken';
    }
    evaluateGraph(graph, hitPoint || comp.pos);
  }

  function ripSubPiece(sub, hitPoint, hitNormal) {
    if (!sub || sub.dead) return null;
    const node = sub.graphNode;
    if (sub.state === 'supported') {
      const n = hitNormal || { x: 0, y: 1, z: 0 };
      const vel = { x: n.x * 1.6, y: n.y * 1.6 + 0.5, z: n.z * 1.6 };
      if (node) {
        _detachNodeDynamic(node, vel, null);
        evaluateGraph(node.graph, hitPoint || sub.pos);
      } else {
        _detachSubPieceDynamic(sub, vel, null);
      }
      if (hitPoint && typeof fxDebris === 'function') fxDebris(hitPoint.x, hitPoint.y, hitPoint.z, 0x6f6a64, 10);
      if (typeof audioBreak === 'function') audioBreak();
    }
    return sub;
  }

  // ============================================================
  // Sub-Piece Raycast (called by structural_assemblies.js Phase 2b)
  // ============================================================
  function raycastSubPieces(origin, dir, maxDist) {
    const sa = _getSA();
    if (!sa) return null;
    let bestT = maxDist || 32;
    let bestHit = null;

    const lists = [_pinnedSubPieces, _dynamicSubPieces];
    for (let li = 0; li < lists.length; li++) {
      const arr = lists[li];
      for (let i = 0; i < arr.length; i++) {
        const sub = arr[i];
        if (sub.dead || !sub.tkGrabbable) continue;
        const hit = sa.raycastOBB(
          origin, dir,
          sub.pos.x, sub.pos.y, sub.pos.z, sub.quat,
          sub.halfExtents.x, sub.halfExtents.y, sub.halfExtents.z,
          bestT
        );
        if (hit && hit.dist < bestT) {
          bestT = hit.dist;
          bestHit = {
            kind: 'struct_comp',
            rec: sub,
            building: sub.assembly ? sub.assembly.building : null,
            assembly: sub.assembly,
            tkGrabbable: true,
            tkTag: sub.tkTag,
            point: hit.point,
            normal: hit.normal,
            dist: hit.dist,
            mass: sub.mass,
            body: sub.body,
          };
        }
      }
    }
    return bestHit;
  }

  // ============================================================
  // Per-Frame Update (O(1) when no groans or dynamic sub-pieces!)
  // ============================================================
  function update(dt) {
    const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
    _simTime += stepDt;

    if (_activeGroans.length === 0 && _dynamicSubPieces.length === 0) return;

    const sa = _getSA();
    const graphsToReeval = [];

    // 1) Animate stressed/groaning overhang nodes (micro-sag + jitter + dust trickle)
    for (let i = _activeGroans.length - 1; i >= 0; i--) {
      const n = _activeGroans[i];
      if (n.state !== 'stressed') {
        _activeGroans.splice(i, 1);
        continue;
      }
      n.groanTimer -= stepDt;
      const frac = 1 - Math.max(0, n.groanTimer / Math.max(0.05, n.groanDur));
      const sagY = -CONFIG.SAG_AMOUNT * frac * frac;
      const jit = Math.sin(_simTime * 72 + n.id * 3.1) * CONFIG.JITTER_AMP * frac;

      if (n.basePos) {
        n.pos.set(n.basePos.x + jit, n.basePos.y + sagY + jit * 0.4, n.basePos.z - jit * 0.6);
        if (n.kind === 'comp' && n.comp && sa) {
          sa.writeComponentInstance(n.comp);
        } else if (n.kind === 'subpiece' && n.subPiece && n.subPiece.mesh) {
          n.subPiece.mesh.position.copy(n.pos);
        }
      }

      // Faint dust trickle during telegraph
      n.dustAccum += stepDt;
      if (n.dustAccum >= 0.14) {
        n.dustAccum = 0;
        if (typeof fxDebris === 'function') fxDebris(n.pos.x, n.pos.y - n.halfExtents.y, n.pos.z, 0x8a837b, 2);
      }

      if (n.groanTimer <= 0) {
        // Restore exact basePos before dynamic release
        if (n.basePos) n.pos.copy(n.basePos);
        const vel = { x: n.leanX * 1.4, y: -1.1, z: n.leanZ * 1.4 };
        _detachNodeDynamic(n, vel, null);
        if (typeof audioBreak === 'function') audioBreak();
        if (n.graph && graphsToReeval.indexOf(n.graph) < 0) {
          graphsToReeval.push(n.graph);
        }
      }
    }

    // Trigger BFS cascades strictly on graphs where a groaned bond just snapped
    for (let i = 0; i < graphsToReeval.length; i++) {
      evaluateGraph(graphsToReeval[i], null);
    }

    // 2) Sync dynamic fractured sub-pieces back to Three.js meshes
    for (let i = _dynamicSubPieces.length - 1; i >= 0; i--) {
      const sub = _dynamicSubPieces[i];
      if (sub.dead || !sub.body || !sub.mesh) {
        _dynamicSubPieces.splice(i, 1);
        continue;
      }
      const b = sub.body;
      const bp = b.position, bq = b.quaternion;
      if (!Number.isFinite(bp.x) || !Number.isFinite(bp.y) || !Number.isFinite(bp.z) || bp.y < -20) {
        _disposeSubPiece(sub);
        continue;
      }
      if (sa) {
        const oob = sa.dampAndSleepBody(sub, b, sub.halfExtents, stepDt, 1, 1, 0.18, 0.02, _simTime);
        if (oob) { _disposeSubPiece(sub); continue; }
      }
      _pos.set(bp.x, bp.y, bp.z);
      _quat.set(bq.x, bq.y, bq.z, bq.w);
      sub.pos.copy(_pos);
      sub.quat.copy(_quat);
      sub.mesh.position.copy(_pos);
      sub.mesh.quaternion.copy(_quat);
    }
  }

  function clearAssembly(asm) {
    if (!asm) return;
    const key = asm.id || asm;
    _graphs.delete(key);
    for (let i = _activeGroans.length - 1; i >= 0; i--) {
      if (_activeGroans[i].graph && _activeGroans[i].graph.id === key) {
        _activeGroans.splice(i, 1);
      }
    }
    for (let i = _pinnedSubPieces.length - 1; i >= 0; i--) {
      if (_pinnedSubPieces[i].assembly === asm) _disposeSubPiece(_pinnedSubPieces[i]);
    }
    for (let i = _dynamicSubPieces.length - 1; i >= 0; i--) {
      if (_dynamicSubPieces[i].assembly === asm) _disposeSubPiece(_dynamicSubPieces[i]);
    }
  }

  function reset() {
    _graphs.clear();
    _activeGroans.length = 0;
    for (let i = _pinnedSubPieces.length - 1; i >= 0; i--) _disposeSubPiece(_pinnedSubPieces[i]);
    for (let i = _dynamicSubPieces.length - 1; i >= 0; i--) _disposeSubPiece(_dynamicSubPieces[i]);
    _pinnedSubPieces.length = 0;
    _dynamicSubPieces.length = 0;
  }

  const api = {
    CONFIG,
    ensureGraph,
    handleImpact,
    evaluateGraph,
    onComponentDetached,
    ripSubPiece,
    raycastSubPieces,
    playStructuralGroan,
    update,
    clearAssembly,
    reset,
    getGraph: (asm) => asm ? (_graphs.get(asm.id || asm) || null) : null,
    getPinnedSubPieces: () => _pinnedSubPieces,
    getDynamicSubPieces: () => _dynamicSubPieces,
  };

  global.STRUCTURAL_GRAPH = api;
  if (typeof globalThis !== 'undefined') globalThis.STRUCTURAL_GRAPH = api;
})(typeof window !== 'undefined' ? window : globalThis);

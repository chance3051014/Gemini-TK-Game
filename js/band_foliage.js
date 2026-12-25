// ============================================================================
// band_foliage.js — Standalone Contextual, Color-Varied Foliage for Bands 1-3
//                   (z = 315..696) & Outer Valley Grass Shoulders
//
// Design goals:
//   - 4 natural Pacific Northwest color tints (deep pine green, muted olive,
//     dusty sage, occasional warm amber/gold accents — never uniform mint or
//     neon) applied via per-instance colors on InstancedMesh.
//   - Strict contextual placement (zero random scatter, zero grid rows):
//       1. Lot & building interiors: tidy low shrubs + occasional small accent
//          trees anchored along fence lines, side/rear building corners,
//          parking-lot perimeter corners, and park/lawn edges — never on
//          asphalt, concrete, sidewalks, driveways, or blocking shopfronts,
//          doors, or signs (including Valley Diner).
//       2. Cul-de-sacs & outer grass shoulders: focal planter-island accents
//          and irregular organic pine/shrub clusters thickening outward from
//          perimeter road loops into the valley grass.
//       3. Scale matched to context: compact shrubs & modest accent trees
//          inside yards/lots; tall pines & dense groves strictly on outer
//          shoulders and valley edges.
//   - Performance & safety: 5 visual-only InstancedMesh draw calls, ZERO
//     eager Cannon.js physics bodies, complete protection of bridge, spawn,
//     Older Neighbor NPC, hat tree, and hidden East Forest Mentor camp.
// ============================================================================

(function (global) {
  'use strict';

  // ---- 4-Tint Natural Pacific Northwest Foliage Palette ----
  // Subtle weathered tones inspired by coastal conifer + alder/maple transitions
  const PALETTE = {
    deepPine:  [0.145, 0.255, 0.165], // #25412a — dominant coastal pine/fir
    mutedOlive:[0.305, 0.355, 0.195], // #4e5b32 — weathered olive foliage
    dustySage: [0.345, 0.435, 0.355], // #586f5b — soft coastal sage green
    warmAmber: [0.565, 0.415, 0.185], // #906a2f — occasional warm ochre/gold accent
  };

  // Weighted color pickers by botanical context (returns [r, g, b] + tint key)
  function _pickColor(context, u, jitter) {
    let key;
    if (context === 'outer_pine') {
      if (u < 0.54) key = 'deepPine';
      else if (u < 0.78) key = 'mutedOlive';
      else if (u < 0.94) key = 'dustySage';
      else key = 'warmAmber'; // subtle ~6% warm conifer/cedar bronze
    } else if (context === 'accent_tree') {
      if (u < 0.24) key = 'deepPine';
      else if (u < 0.56) key = 'mutedOlive';
      else if (u < 0.80) key = 'dustySage';
      else key = 'warmAmber'; // ~20% warm autumn-gold ornamental maple/alder
    } else {
      // contextual shrubs (lot corners, fences, parks, cul-de-sacs, undergrowth)
      if (u < 0.34) key = 'deepPine';
      else if (u < 0.64) key = 'mutedOlive';
      else if (u < 0.89) key = 'dustySage';
      else key = 'warmAmber'; // ~11% warm amber accent shrub
    }
    const base = PALETTE[key];
    const v = 0.88 + jitter * 0.24; // ±12% natural value variation
    return {
      key,
      r: Math.min(1, base[0] * v),
      g: Math.min(1, base[1] * v),
      b: Math.min(1, base[2] * v),
    };
  }

  // ---- Deterministic PRNG & Math Helpers ----
  function _makeRng(seedInit) {
    let s = seedInit >>> 0;
    return function rnd() {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function _hash2(x, z) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function _distToPolyline(x, z, pts) {
    let best2 = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ax = Array.isArray(a) ? a[0] : a.x;
      const az = Array.isArray(a) ? a[1] : a.z;
      const bx = Array.isArray(b) ? b[0] : b.x;
      const bz = Array.isArray(b) ? b[1] : b.z;
      const dx = bx - ax, dz = bz - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-6 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const px = ax + t * dx - x;
      const pz = az + t * dz - z;
      const d2 = px * px + pz * pz;
      if (d2 < best2) best2 = d2;
    }
    return Math.sqrt(best2);
  }

  function _localInParcel(x, z, p) {
    const dx = x - p.x;
    const dz = z - p.z;
    const yaw = (p.rotY || 0) + (p.frontDir === 'north' ? Math.PI : 0);
    // Transform world (dx, dz) into parcel-local coordinates where +Z ALWAYS faces the street/front
    const cy = Math.cos(-yaw);
    const sy = Math.sin(-yaw);
    return {
      lx: dx * cy - dz * sy,
      lz: dx * sy + dz * cy,
    };
  }

  function _parcelLocalToWorld(p, lx, lz) {
    const yaw = (p.rotY || 0) + (p.frontDir === 'north' ? Math.PI : 0);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    return {
      x: p.x + lx * cy + lz * sy,
      z: p.z - lx * sy + lz * cy,
    };
  }

  // ---- Module State ----
  let _bfolRoot = null;
  const _bfolMaterials = [];
  let _bfolSummary = {
    outerPines: 0,
    accentTrees: 0,
    shrubs: 0,
    totalTrees: 0,
    totalInstances: 0,
    drawCalls: 0,
    cannonBodies: 0,
    byZone: {},
    byTint: { deepPine: 0, mutedOlive: 0, dustySage: 0, warmAmber: 0 },
  };

  // ---- Geometry Builders (Composite Silhouettes, Bottom-Center Pivoted at y = 0) ----
  function _mergeGeos(geos) {
    const pos = [], norm = [], idx = [];
    for (let gIdx = 0; gIdx < geos.length; gIdx++) {
      const g = geos[gIdx];
      if (!g.attributes.normal) g.computeVertexNormals();
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const base = pos.length / 3;
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i));
        norm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      if (g.index) {
        const arr = g.index.array;
        for (let i = 0; i < arr.length; i++) idx.push(base + arr[i]);
      } else {
        for (let i = 0; i < p.count; i++) idx.push(base + i);
      }
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    merged.setIndex(idx);
    return merged;
  }

  // 1. Tall Coastal Pine (4-tier irregular conifer silhouette + tapered bark trunk)
  function _buildPineGeos() {
    const trunk = new THREE.CylinderGeometry(0.13, 0.30, 4.5, 7);
    trunk.translate(0, 2.25, 0);

    const tiers = [
      { r: 2.35, h: 3.10, y: 3.35, ox:  0.04, oz: -0.03, rot: 0.00 },
      { r: 1.92, h: 2.85, y: 5.05, ox: -0.05, oz:  0.04, rot: 0.42 },
      { r: 1.42, h: 2.55, y: 6.65, ox:  0.03, oz:  0.03, rot: 0.90 },
      { r: 0.88, h: 2.15, y: 8.10, ox: -0.02, oz: -0.02, rot: 1.35 },
    ];
    const parts = [];
    for (let t = 0; t < tiers.length; t++) {
      const s = tiers[t];
      const cg = new THREE.ConeGeometry(s.r, s.h, 7, 1);
      cg.rotateY(s.rot);
      const pa = cg.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const vx = pa.getX(i), vy = pa.getY(i), vz = pa.getZ(i);
        // Subtle organic bough droop & rim irregularity on lower rim vertices
        if (vy < 0) {
          const j = 0.88 + 0.24 * _hash2(Math.round(vx * 37) + t * 13, Math.round(vz * 37) + i * 7);
          const droop = -0.14 * (0.5 + 0.5 * _hash2(i * 11, t * 19));
          pa.setXYZ(i, vx * j, vy + droop, vz * j);
        }
      }
      cg.translate(s.ox, s.y, s.oz);
      cg.computeVertexNormals();
      parts.push(cg);
    }
    return { trunkGeo: trunk, canopyGeo: _mergeGeos(parts) };
  }

  // 2. Tidy Accent Deciduous Tree (slender forked trunk + 3-lobe leafy crown)
  function _buildAccentTreeGeos() {
    const mainTrunk = new THREE.CylinderGeometry(0.08, 0.16, 2.45, 6);
    mainTrunk.translate(0, 1.225, 0);
    const branchL = new THREE.CylinderGeometry(0.045, 0.08, 1.15, 5);
    branchL.rotateZ(0.46);
    branchL.translate(-0.26, 2.25, 0.06);
    const branchR = new THREE.CylinderGeometry(0.045, 0.08, 1.05, 5);
    branchR.rotateZ(-0.42);
    branchR.rotateY(0.7);
    branchR.translate(0.22, 2.32, -0.10);
    const trunkGeo = _mergeGeos([mainTrunk, branchL, branchR]);

    const lobes = [
      { r: 1.32, sx: 1.08, sy: 0.92, sz: 1.05, x:  0.00, y: 3.35, z:  0.00 },
      { r: 0.96, sx: 1.10, sy: 0.88, sz: 0.98, x: -0.68, y: 2.88, z:  0.34 },
      { r: 0.92, sx: 1.04, sy: 0.86, sz: 1.12, x:  0.64, y: 2.98, z: -0.36 },
      { r: 0.78, sx: 1.02, sy: 0.90, sz: 1.02, x:  0.12, y: 4.02, z:  0.14 },
    ];
    const parts = [];
    for (let l = 0; l < lobes.length; l++) {
      const lb = lobes[l];
      const g = new THREE.IcosahedronGeometry(lb.r, 1);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const vx = pa.getX(i), vy = pa.getY(i), vz = pa.getZ(i);
        const j = 0.84 + 0.30 * _hash2(Math.round(vx * 31) + l * 17, Math.round(vz * 31) + i * 5);
        pa.setXYZ(i, vx * lb.sx * j, vy * lb.sy * j, vz * lb.sz * j);
      }
      g.translate(lb.x, lb.y, lb.z);
      g.computeVertexNormals();
      parts.push(g);
    }
    return { trunkGeo, canopyGeo: _mergeGeos(parts) };
  }

  // 3. Mounded Multi-Lobe Contextual Shrub (sits flush on ground at y = 0)
  function _buildShrubGeo() {
    const lobes = [
      { r: 0.64, sx: 1.24, sy: 0.74, sz: 1.18, x:  0.00, y: 0.34, z:  0.00 },
      { r: 0.48, sx: 1.16, sy: 0.72, sz: 1.12, x:  0.42, y: 0.27, z:  0.22 },
      { r: 0.44, sx: 1.12, sy: 0.70, sz: 1.16, x: -0.36, y: 0.25, z: -0.20 },
    ];
    const parts = [];
    for (let l = 0; l < lobes.length; l++) {
      const lb = lobes[l];
      const g = new THREE.DodecahedronGeometry(lb.r, 1);
      const pa = g.attributes.position;
      for (let i = 0; i < pa.count; i++) {
        const vx = pa.getX(i), vy = pa.getY(i), vz = pa.getZ(i);
        const j = 0.82 + 0.32 * _hash2(Math.round(vx * 43) + l * 23, Math.round(vz * 43) + i * 7);
        const py = Math.max(-lb.y + 0.02, vy * lb.sy * j);
        pa.setXYZ(i, vx * lb.sx * j, py, vz * lb.sz * j);
      }
      g.translate(lb.x, lb.y, lb.z);
      g.computeVertexNormals();
      parts.push(g);
    }
    return _mergeGeos(parts);
  }

  // ---- Centralized Placement & Keep-Out Guard System ----
  function _createPlacementGuard(ctx, placedFillBuildings) {
    const heightAt = (ctx && typeof ctx.groundY === 'function')
      ? ctx.groundY
      : (typeof groundHeightAt === 'function' ? groundHeightAt : () => 0);

    const parcels = (typeof SOUTH_RIVER_TOWN_PARCELS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_PARCELS))
      ? SOUTH_RIVER_TOWN_PARCELS : [];
    const roads = (typeof SOUTH_RIVER_TOWN_ROADS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_ROADS))
      ? SOUTH_RIVER_TOWN_ROADS : [];
    const connectors = (typeof BAND_FILL_CONNECTORS !== 'undefined' && Array.isArray(BAND_FILL_CONNECTORS))
      ? BAND_FILL_CONNECTORS : [];
    const turnarounds = (typeof BAND_FILL_TURNAROUNDS !== 'undefined' && Array.isArray(BAND_FILL_TURNAROUNDS))
      ? BAND_FILL_TURNAROUNDS : [];
    const groundPads = (typeof BAND_FILL_GROUND_PADS !== 'undefined' && Array.isArray(BAND_FILL_GROUND_PADS))
      ? BAND_FILL_GROUND_PADS : [];
    const efCfg = (typeof EAST_FOREST_CFG !== 'undefined' && EAST_FOREST_CFG) ? EAST_FOREST_CFG : null;

    // Seed spacing list with existing town pocket trees so trunks never clip each other
    const existingTrees = [];
    if (typeof SOUTH_TOWN_TK_ANCHORS !== 'undefined' && SOUTH_TOWN_TK_ANCHORS && Array.isArray(SOUTH_TOWN_TK_ANCHORS.townTrees)) {
      for (let i = 0; i < SOUTH_TOWN_TK_ANCHORS.townTrees.length; i++) {
        existingTrees.push(SOUTH_TOWN_TK_ANCHORS.townTrees[i]);
      }
    }

    const placedTrees = [];
    const placedShrubs = [];

    function _insideCulDeSacIsland(x, z, rad) {
      for (let i = 0; i < turnarounds.length; i++) {
        const c = turnarounds[i];
        if (c.islandR > 0 && Math.hypot(x - c.x, z - c.z) <= c.islandR - rad - 0.35) {
          return c;
        }
      }
      return null;
    }

    function canPlace(x, z, rad, opts) {
      const o = opts || {};
      const r = rad || 0.9;

      // 1. Strict Band 1-3 + outer valley Z bounds (never enters Band 4 / city z<=315 or bridge/river z>=695)
      if (z < 316.5 || z > 693.5 || x < -228.0 || x > 218.0) return false;

      // 2. Water / carved riverbank exclusion
      const y = heightAt(x, z);
      if (!Number.isFinite(y) || y < -0.28) return false;
      if (typeof southRiverCarve === 'function' && southRiverCarve(x, z) < -0.22) return false;

      // 3. Protected gameplay/story areas:
      //    - Post-intro spawn (0, 680), bridge gateway & Valley Diner sightline
      if (Math.abs(x) < 15.5 + r && z > 646.0) return false;
      //    - Older Neighbor NPC (6.9, 676.8) generous 8m halo
      if (Math.hypot(x - 6.9, z - 676.8) < 8.0 + r) return false;
      //    - Valley Diner (TM-01, x=2, z=643, front south) front plaza & sign sightline
      if (x > -11.0 - r && x < 15.0 + r && z > 643.0 && z < 668.0) return false;

      // 4. Protected East Forest, winding trail, Hat Tree, and hidden Mentor Camp clearing
      if (x > 132.0 - r && z > 606.0 - r) return false;
      if (efCfg) {
        if (efCfg.hatTreePos && Math.hypot(x - efCfg.hatTreePos.x, z - efCfg.hatTreePos.z) < 16.0 + r) return false;
        if (efCfg.campPos && Math.hypot(x - efCfg.campPos.x, z - efCfg.campPos.z) < 26.0 + r) return false;
        if (Array.isArray(efCfg.trailPts) && _distToPolyline(x, z, efCfg.trailPts) < 8.5 + r) return false;
      }

      // 5. Hardscape road / sidewalk / verge / connector / turnaround guard
      const inIsland = o.allowIsland ? _insideCulDeSacIsland(x, z, r) : null;
      if (!inIsland) {
        const sampleR = r + 0.55;
        const probes = [[0, 0], [sampleR, 0], [-sampleR, 0], [0, sampleR], [0, -sampleR]];
        if (typeof southRiverSurfaceY === 'function') {
          for (let i = 0; i < probes.length; i++) {
            if (southRiverSurfaceY(x + probes[i][0], z + probes[i][1]) !== null) return false;
          }
        }
        if (typeof bandFillSurfaceY === 'function') {
          for (let i = 0; i < probes.length; i++) {
            if (bandFillSurfaceY(x + probes[i][0], z + probes[i][1]) !== null) return false;
          }
        }
        // Extra explicit polyline clearance against sidewalks & verges
        for (let i = 0; i < roads.length; i++) {
          const rd = roads[i];
          const extraVerge = (rd.id === 'town_main_street' || rd.id === 'town_north_connector' || rd.id === 'town_bridge_stem') ? 3.2 : 2.3;
          if (_distToPolyline(x, z, rd.pts) < rd.w * 0.5 + extraVerge + r) return false;
        }
        for (let i = 0; i < connectors.length; i++) {
          const ln = connectors[i];
          if (_distToPolyline(x, z, ln.pts) < ln.roadHW + ln.vergeW + 0.75 + r) return false;
        }
        for (let i = 0; i < turnarounds.length; i++) {
          const c = turnarounds[i];
          if (Math.hypot(x - c.x, z - c.z) < c.r + c.curbW + 0.75 + r) return false;
        }
      }

      // 6. Ground Pads guard: NEVER on asphalt lots, concrete yards, gravel driveways, or park walkways
      for (let i = 0; i < groundPads.length; i++) {
        const pad = groundPads[i];
        const hw = pad.w * 0.5;
        const hd = pad.d * 0.5;
        const dx = Math.abs(x - pad.x);
        const dz = Math.abs(z - pad.z);
        if (pad.kind === 'park_lawn') {
          if (dx < hw + r && dz < hd + r) {
            if (!o.allowParkLawn) return false;
            // Inside park_lawn: keep central paved walking path completely clear (path is 2.2m wide)
            if (pad.pathAxis === 'x' && dz < 1.85 + r) return false;
            if (pad.pathAxis === 'z' && dx < 1.85 + r) return false;
            // Also stay inside the park curb cleanly
            if (dx > hw - 0.55 - r * 0.5 || dz > hd - 0.55 - r * 0.5) return false;
          }
        } else if (pad.kind === 'gravel_yard' && o.allowGravelCorner) {
          // Gravel residential yard foundation corner: allowed right against cottage/shed rear & side corners
        } else {
          // asphalt_lot, concrete_yard (and open gravel_yard): strictly off hardscape
          if (dx < hw + r + 0.22 && dz < hd + r + 0.22) return false;
        }
      }

      // 7. Existing Town Parcels guard (buildings, storefronts, porches, driveways, parking cutouts)
      for (let i = 0; i < parcels.length; i++) {
        const p = parcels[i];
        const loc = _localInParcel(x, z, p);
        const hw = p.width * 0.5;
        const hd = p.depth * 0.5;
        const cutD = p.parkingCutout ? p.parkingCutout.d : 0;

        // Hard front storefront / driveway / sign keep-out (+Z is ALWAYS street front in parcel-local space)
        const frontClear = (p.zone === 'town_middle' || p.zone === 'commercial_strip' || p.zone === 'utility_auto' || p.zone === 'city_fringe' || p.id === 'RF-01')
          ? (cutD + 4.4)
          : (cutD + 2.6);
        if (Math.abs(loc.lx) < hw + r + 0.6 && loc.lz > hd * 0.35 - r && loc.lz < hd + frontClear + r) {
          return false;
        }

        if (p.zone === 'greenbelt_park') {
          // Greenbelt open parks: allow border planting on outer 3.5m rim when requested, keep central lawn & pavilion clear
          if (Math.abs(loc.lx) < hw - 0.4 && Math.abs(loc.lz) < hd - 0.4) {
            if (!o.allowGreenbeltBorder) return false;
            // Keep center lawn/pavilion completely open
            if (Math.abs(loc.lx) < hw - 4.2 && Math.abs(loc.lz) < hd - 3.6) return false;
          }
        } else if (o.allowYardParcelId === p.id && p.surface === 'yard_turf') {
          // Inside a residential turf yard fence corner: reject central house/shed core & front driveway
          if (Math.abs(loc.lx) < hw * 0.64 + r && loc.lz > -hd * 0.58 - r && loc.lz < hd * 0.68 + r) return false;
          if (Math.abs(loc.lx) > hw + 0.4 || Math.abs(loc.lz) > hd + 0.4) return false;
        } else {
          // All other parcels: stay strictly outside parcel pad & hardscape
          if (Math.abs(loc.lx) < hw + r + 0.35 && loc.lz > -(hd + r + 0.35) && loc.lz < hd + cutD + r + 0.45) {
            return false;
          }
        }
      }

      // 8. Placed Filler Buildings guard (body + front door apron)
      for (let i = 0; i < placedFillBuildings.length; i++) {
        const b = placedFillBuildings[i];
        const dx = x - b.x;
        const dz = z - b.z;
        const rot = b.rotY || 0;
        const cy = Math.cos(-rot);
        const sy = Math.sin(-rot);
        const lx = dx * cy - dz * sy;
        const lz = dx * sy + dz * cy;
        const hw = b.w * 0.5;
        const hd = b.d * 0.5;
        // Building mass
        if (Math.abs(lx) < hw + r + 0.25 && Math.abs(lz) < hd + r + 0.25) return false;
        // Front doorway apron (+Z side, centered half-width) kept clear
        if (Math.abs(lx) < Math.min(hw * 0.68, 4.5) + r && lz >= hd && lz < hd + 3.0 + r) return false;
      }

      // 9. Band 1 service alleys keep-out
      if (Math.abs(x - 12.0) < 2.4 + r && Math.abs(z - 645.0) < 10.5 + r) return false;
      if (Math.abs(x - 73.4) < 2.6 + r && Math.abs(z - 647.2) < 10.5 + r) return false;

      // 10. Overlap spacing against existing town pocket pines and already-placed band foliage
      const minTreeDist = o.isTree ? (o.minTreeDist || 3.8) : 1.45;
      for (let i = 0; i < existingTrees.length; i++) {
        const t = existingTrees[i];
        const ddx = t.x - x, ddz = t.z - z;
        if (ddx * ddx + ddz * ddz < minTreeDist * minTreeDist) return false;
      }
      for (let i = 0; i < placedTrees.length; i++) {
        const t = placedTrees[i];
        const md = o.isTree ? Math.max(minTreeDist, t.minSep || 3.6) : 1.15;
        const ddx = t.x - x, ddz = t.z - z;
        if (ddx * ddx + ddz * ddz < md * md) return false;
      }
      if (!o.isTree) {
        const minShrubDist = o.minShrubDist || 1.10;
        for (let i = 0; i < placedShrubs.length; i++) {
          const s = placedShrubs[i];
          const ddx = s.x - x, ddz = s.z - z;
          if (ddx * ddx + ddz * ddz < minShrubDist * minShrubDist) return false;
        }
      }

      return true;
    }

    function registerTree(entry) { placedTrees.push(entry); }
    function registerShrub(entry) { placedShrubs.push(entry); }

    return { canPlace, registerTree, registerShrub, heightAt, parcels, turnarounds, groundPads };
  }

  // ---- Contextual Placement Generators ----
  function _collectFoliagePlacements(guard, placedFillBuildings) {
    const rnd = _makeRng(20261223);
    const outerPines = [];
    const accentTrees = [];
    const shrubs = [];
    const byZone = {
      parcel_fences_and_parks: 0,
      lot_and_pad_corners: 0,
      building_corners: 0,
      culdesac_islands_and_shoulders: 0,
      outer_shoulder_clusters: 0,
      valley_edge_groves: 0,
    };

    function _addShrub(x, z, scale, zoneKey, opts) {
      const rad = 0.58 * scale;
      if (!guard.canPlace(x, z, rad, Object.assign({ isTree: false }, opts))) return false;
      const y = guard.heightAt(x, z);
      const col = _pickColor('shrub', rnd(), rnd());
      const entry = {
        x, y: y - 0.03, z,
        sx: scale * (0.92 + rnd() * 0.28),
        sy: scale * (0.78 + rnd() * 0.30),
        sz: scale * (0.92 + rnd() * 0.28),
        rotY: rnd() * Math.PI * 2,
        col,
        zone: zoneKey,
      };
      shrubs.push(entry);
      guard.registerShrub(entry);
      byZone[zoneKey] = (byZone[zoneKey] || 0) + 1;
      return true;
    }

    function _addAccentTree(x, z, scale, zoneKey, opts) {
      const rad = 1.15 * scale;
      if (!guard.canPlace(x, z, rad, Object.assign({ isTree: true, minTreeDist: 4.0 }, opts))) return false;
      const y = guard.heightAt(x, z);
      const col = _pickColor('accent_tree', rnd(), rnd());
      const tv = 0.25 + rnd() * 0.10;
      const entry = {
        x, y: y - 0.08, z,
        sx: scale * (0.90 + rnd() * 0.20),
        sy: scale * (0.92 + rnd() * 0.18),
        sz: scale * (0.90 + rnd() * 0.20),
        rotY: rnd() * Math.PI * 2,
        col,
        trunkCol: [tv * 1.12, tv * 0.88, tv * 0.68],
        minSep: 4.2,
        zone: zoneKey,
      };
      accentTrees.push(entry);
      guard.registerTree(entry);
      byZone[zoneKey] = (byZone[zoneKey] || 0) + 1;
      return true;
    }

    function _addOuterPine(x, z, scale, zoneKey, opts) {
      const rad = 1.65 * scale;
      if (!guard.canPlace(x, z, rad, Object.assign({ isTree: true, minTreeDist: 4.4 }, opts))) return false;
      const y = guard.heightAt(x, z);
      const col = _pickColor('outer_pine', rnd(), rnd());
      const tv = 0.22 + rnd() * 0.10;
      const entry = {
        x, y: y - 0.12, z,
        sx: scale * (0.88 + rnd() * 0.24),
        sy: scale * (0.92 + rnd() * 0.20),
        sz: scale * (0.88 + rnd() * 0.24),
        rotY: rnd() * Math.PI * 2,
        col,
        trunkCol: [tv * 1.16, tv * 0.84, tv * 0.60],
        minSep: 4.5,
        zone: zoneKey,
      };
      outerPines.push(entry);
      guard.registerTree(entry);
      byZone[zoneKey] = (byZone[zoneKey] || 0) + 1;
      return true;
    }

    // -----------------------------------------------------------------------
    // 1. PARCEL FENCE LINES, SIDE/REAR YARDS & GREENBELT PARK BORDERS
    // -----------------------------------------------------------------------
    for (let i = 0; i < guard.parcels.length; i++) {
      const p = guard.parcels[i];
      const hw = p.width * 0.5;
      const hd = p.depth * 0.5;

      if (p.zone === 'greenbelt_park') {
        // Neat irregular shrub pockets + modest accent trees along outer park perimeter only
        // (keeps central lawn and north city sightline completely open)
        const edgeAnchors = [
          [-hw + 2.2, -hd + 2.2], [hw - 2.2, -hd + 2.2],
          [-hw + 2.2,  hd - 2.4], [hw - 2.2,  hd - 2.4],
          [-hw + 2.0,  0.2],      [hw - 2.0, -0.4],
          [-hw * 0.38, -hd + 1.9],[hw * 0.36, -hd + 1.9],
          [-hw * 0.42,  hd - 2.0],[hw * 0.40,  hd - 2.0],
        ];
        for (let k = 0; k < edgeAnchors.length; k++) {
          const [alx, alz] = edgeAnchors[k];
          const wp = _parcelLocalToWorld(p, alx + (rnd() - 0.5) * 1.1, alz + (rnd() - 0.5) * 0.9);
          // Corners & outer sides get occasional small ornamental tree + tucked shrubs
          if (k < 6 && rnd() < 0.72) {
            _addAccentTree(wp.x, wp.z, 0.76 + rnd() * 0.24, 'parcel_fences_and_parks', { allowGreenbeltBorder: true });
          }
          const nSh = 2 + (rnd() < 0.45 ? 1 : 0);
          for (let s = 0; s < nSh; s++) {
            const ang = rnd() * Math.PI * 2;
            const d = 1.0 + rnd() * 1.4;
            _addShrub(wp.x + Math.cos(ang) * d, wp.z + Math.sin(ang) * d, 0.62 + rnd() * 0.30, 'parcel_fences_and_parks', { allowGreenbeltBorder: true, minShrubDist: 0.95 });
          }
        }
      } else if (p.surface === 'yard_turf') {
        // Residential yards (RF-02, RF-04, B1-01, B1-03, B1-04):
        // Anchor tidy shrubs along rear & side fence lines + 1 small side/rear corner tree
        const fenceSpots = [
          [-hw + 1.1, -hd + 1.1], [hw - 1.1, -hd + 1.1],
          [-hw * 0.42, -hd + 1.0], [hw * 0.38, -hd + 1.0],
          [-hw + 1.0, -hd * 0.25], [hw - 1.0, -hd * 0.20],
          [-hw + 1.0,  hd * 0.24], [hw - 1.0,  hd * 0.26],
        ];
        for (let k = 0; k < fenceSpots.length; k++) {
          const [lx, lz] = fenceSpots[k];
          const wp = _parcelLocalToWorld(p, lx + (rnd() - 0.5) * 0.5, lz + (rnd() - 0.5) * 0.5);
          _addShrub(wp.x, wp.z, 0.60 + rnd() * 0.28, 'parcel_fences_and_parks', { allowYardParcelId: p.id, minShrubDist: 0.95 });
          if (k < 2 && rnd() < 0.65) {
            const twp = _parcelLocalToWorld(p, lx * 0.92, lz * 0.90);
            _addAccentTree(twp.x, twp.z, 0.70 + rnd() * 0.22, 'parcel_fences_and_parks', { allowYardParcelId: p.id, minTreeDist: 3.6 });
          }
        }
      } else {
        // Commercial / Industrial / Storefront parcels (including Valley Diner TM-01):
        // STRICTLY rear and outer-side grass corners outside the pad — NEVER in front of shopfronts/signs
        const rearCorners = [
          [-hw - 1.4, -hd - 1.2], [hw + 1.4, -hd - 1.2],
          [-hw * 0.38, -hd - 1.3], [hw * 0.38, -hd - 1.3],
          [-hw - 1.5, -hd * 0.35], [hw + 1.5, -hd * 0.35],
        ];
        for (let k = 0; k < rearCorners.length; k++) {
          const [lx, lz] = rearCorners[k];
          const wp = _parcelLocalToWorld(p, lx + (rnd() - 0.5) * 0.6, lz + (rnd() - 0.5) * 0.6);
          _addShrub(wp.x, wp.z, 0.64 + rnd() * 0.28, 'parcel_fences_and_parks', { minShrubDist: 0.95 });
          if (k < 2 && rnd() < 0.45) {
            const twp = _parcelLocalToWorld(p, lx + (lx < 0 ? -0.9 : 0.9), lz - 0.9);
            _addAccentTree(twp.x, twp.z, 0.72 + rnd() * 0.20, 'parcel_fences_and_parks', { minTreeDist: 4.0 });
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // 2. GROUND PADS: PARKING-LOT PERIMETER CORNERS & PARK/LAWN STRIP EDGES
    // -----------------------------------------------------------------------
    for (let i = 0; i < guard.groundPads.length; i++) {
      const pad = guard.groundPads[i];
      const hw = pad.w * 0.5;
      const hd = pad.d * 0.5;

      if (pad.kind === 'park_lawn') {
        // Place tidy shrubs & 2-3 small ornamental trees along the grass edges off the paved walking path
        const edgeSign = pad.pathAxis === 'x' ? [0, 1] : [1, 0];
        const longSpan = pad.pathAxis === 'x' ? hw : hd;
        const shortSpan = pad.pathAxis === 'x' ? hd : hw;
        const steps = Math.max(2, Math.floor(longSpan / 4.8));
        for (const side of [-1, 1]) {
          for (let s = -steps; s <= steps; s++) {
            const along = (s / (steps + 0.35)) * (longSpan - 1.6) + (rnd() - 0.5) * 1.1;
            const across = side * (shortSpan - 1.8 - rnd() * 1.1);
            const px = pad.x + (edgeSign[0] ? across : along);
            const pz = pad.z + (edgeSign[1] ? across : along);
            if (Math.abs(s) === steps && rnd() < 0.70) {
              _addAccentTree(px, pz, 0.72 + rnd() * 0.24, 'lot_and_pad_corners', { allowParkLawn: true, minTreeDist: 4.2 });
            }
            _addShrub(px + (rnd() - 0.5) * 0.9, pz + (rnd() - 0.5) * 0.9, 0.58 + rnd() * 0.28, 'lot_and_pad_corners', { allowParkLawn: true, minShrubDist: 1.0 });
          }
        }
      } else {
        // asphalt_lot / concrete_yard / gravel_yard:
        // Anchor shrubs strictly OUTSIDE the 4 perimeter corners on surrounding grass (never on asphalt/concrete)
        const corners = [
          [-1, -1], [1, -1], [-1, 1], [1, 1],
        ];
        for (let c = 0; c < corners.length; c++) {
          const [sx, sz] = corners[c];
          const cx = pad.x + sx * (hw + 1.15 + rnd() * 0.55);
          const cz = pad.z + sz * (hd + 1.15 + rnd() * 0.55);
          // 1-2 paired corner shrubs
          _addShrub(cx, cz, 0.62 + rnd() * 0.28, 'lot_and_pad_corners', { minShrubDist: 0.95 });
          if (rnd() < 0.65) {
            _addShrub(cx + sx * (0.7 + rnd() * 0.6), cz - sz * (0.8 + rnd() * 0.7), 0.54 + rnd() * 0.24, 'lot_and_pad_corners', { minShrubDist: 0.90 });
          }
          // Occasional small accent tree at outer commercial/yard perimeter corners
          if (rnd() < 0.34) {
            _addAccentTree(cx + sx * 1.0, cz + sz * 1.0, 0.70 + rnd() * 0.22, 'lot_and_pad_corners', { minTreeDist: 4.5 });
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // 3. FILLER BUILDING CORNERS & SIDE FOUNDATION ANCHORS
    // -----------------------------------------------------------------------
    for (let i = 0; i < placedFillBuildings.length; i++) {
      const b = placedFillBuildings[i];
      const hw = b.w * 0.5;
      const hd = b.d * 0.5;
      const rot = b.rotY || 0;
      const cy = Math.cos(rot), sy = Math.sin(rot);
      const toW = (lx, lz) => ({ x: b.x + lx * cy + lz * sy, z: b.z - lx * sy + lz * cy });

      // Rear corners + side edges (front doorway center stays clear)
      const cornerOffsets = [
        [-hw - 0.95, -hd - 0.80],
        [ hw + 0.95, -hd - 0.80],
        [-hw - 0.95,  hd - 0.60],
        [ hw + 0.95,  hd - 0.60],
        [-hw * 0.35, -hd - 0.90],
        [ hw * 0.35, -hd - 0.90],
      ];
      for (let k = 0; k < cornerOffsets.length; k++) {
        if (rnd() > 0.76) continue;
        const [lx, lz] = cornerOffsets[k];
        const wp = toW(lx + (rnd() - 0.5) * 0.35, lz + (rnd() - 0.5) * 0.35);
        _addShrub(wp.x, wp.z, 0.54 + rnd() * 0.24, 'building_corners', {
          allowGravelCorner: b.band === 1,
          minShrubDist: 0.90,
        });
      }
      // Occasional tidy yard/side accent tree next to Band 1 cottages
      if (b.band === 1 && rnd() < 0.55) {
        const side = rnd() < 0.5 ? -1 : 1;
        const wp = toW(side * (hw + 2.4), -hd * 0.45);
        _addAccentTree(wp.x, wp.z, 0.72 + rnd() * 0.22, 'building_corners', {
          allowGravelCorner: true,
          minTreeDist: 4.2,
        });
      }
    }

    // -----------------------------------------------------------------------
    // 4. CUL-DE-SAC PLANTER ISLANDS & OUTER GRASS SHOULDER CLUSTERS
    // -----------------------------------------------------------------------
    for (let i = 0; i < guard.turnarounds.length; i++) {
      const c = guard.turnarounds[i];

      // A. Center raised grass planter island (tidy accent tree + 2-3 low shrubs)
      if (c.islandR >= 2.1) {
        _addAccentTree(c.x + (rnd() - 0.5) * 0.35, c.z + (rnd() - 0.5) * 0.35, 0.74 + rnd() * 0.18, 'culdesac_islands_and_shoulders', { allowIsland: true, minTreeDist: 2.0 });
        const nIsl = 3;
        for (let s = 0; s < nIsl; s++) {
          const ang = (s / nIsl) * Math.PI * 2 + rnd() * 0.9;
          const rOff = c.islandR * (0.46 + rnd() * 0.16);
          _addShrub(c.x + Math.cos(ang) * rOff, c.z + Math.sin(ang) * rOff, 0.52 + rnd() * 0.20, 'culdesac_islands_and_shoulders', { allowIsland: true, minShrubDist: 0.85 });
        }
      }

      // B. Irregular organic clusters hugging the outer grass shoulder around each turnaround
      // Bias slightly outward away from x=0 so clusters wrap the outer dead-end arc naturally
      const outDir = c.x < 0 ? Math.PI : 0;
      const nCores = 3;
      for (let k = 0; k < nCores; k++) {
        const arcAng = outDir + (k - 1) * 0.88 + (rnd() - 0.5) * 0.45;
        const baseR = c.r + c.curbW + 3.2 + rnd() * 4.5;
        const gx = c.x + Math.cos(arcAng) * baseR;
        const gz = c.z + Math.sin(arcAng) * baseR;

        // Core medium-tall pine or accent tree
        if (rnd() < 0.75) {
          _addOuterPine(gx, gz, 0.86 + rnd() * 0.34, 'culdesac_islands_and_shoulders', { minTreeDist: 4.2 });
        } else {
          _addAccentTree(gx, gz, 0.84 + rnd() * 0.22, 'culdesac_islands_and_shoulders', { minTreeDist: 4.0 });
        }
        // 1-2 companion trees offset organically + 3-4 grounding shrubs
        for (let m = 0; m < 2; m++) {
          const a2 = arcAng + (rnd() - 0.5) * 1.4;
          const d2 = 4.4 + rnd() * 4.6;
          _addOuterPine(gx + Math.cos(a2) * d2, gz + Math.sin(a2) * d2, 0.82 + rnd() * 0.42, 'culdesac_islands_and_shoulders', { minTreeDist: 4.2 });
        }
        const nSh = 3 + Math.floor(rnd() * 2);
        for (let s = 0; s < nSh; s++) {
          const sa = rnd() * Math.PI * 2;
          const sd = 1.6 + rnd() * 3.0;
          _addShrub(gx + Math.cos(sa) * sd, gz + Math.sin(sa) * sd, 0.68 + rnd() * 0.38, 'culdesac_islands_and_shoulders', { minShrubDist: 1.05 });
        }
      }
    }

    // -----------------------------------------------------------------------
    // 5. OUTER GRASS SHOULDERS (IRREGULAR NATURAL CLUSTERS ALONG ROAD LOOPS)
    //    Organic parent-core pockets just outside outer flank lots (|x| ~ 92..138)
    // -----------------------------------------------------------------------
    const shoulderAnchors = [
      // West outer shoulder pockets (Bands 3 -> 2 -> 1, wrapping west town drop & far-west cottages)
      { x: -128, z: 338, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x: -129, z: 374, r: 8, pines: 3, accents: 0, shrubs: 4 },
      { x: -127, z: 412, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x: -126, z: 446, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x: -128, z: 484, r: 9, pines: 3, accents: 1, shrubs: 4 },
      { x: -116, z: 536, r: 10, pines: 4, accents: 1, shrubs: 6 },
      { x: -114, z: 572, r: 10, pines: 4, accents: 1, shrubs: 5 },
      { x: -122, z: 608, r: 10, pines: 4, accents: 1, shrubs: 5 },
      { x: -152, z: 632, r: 10, pines: 4, accents: 1, shrubs: 6 },
      { x: -154, z: 682, r: 9,  pines: 3, accents: 1, shrubs: 5 },
      // East outer shoulder pockets (Bands 3 -> 2 -> north Band 1; stops cleanly north of East Forest z=606!)
      { x:  128, z: 338, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x:  129, z: 374, r: 8, pines: 3, accents: 0, shrubs: 4 },
      { x:  127, z: 412, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x:  126, z: 446, r: 9, pines: 3, accents: 1, shrubs: 5 },
      { x:  128, z: 484, r: 9, pines: 3, accents: 1, shrubs: 4 },
      { x:  116, z: 536, r: 10, pines: 4, accents: 1, shrubs: 6 },
      { x:  114, z: 572, r: 10, pines: 4, accents: 1, shrubs: 6 },
      { x:  116, z: 598, r: 8,  pines: 3, accents: 1, shrubs: 4 },
      // Subtle north Band 3 transition pockets framing |x|=90..124 near z=318..330
      { x:  -92, z: 320, r: 6, pines: 2, accents: 1, shrubs: 3 },
      { x:   92, z: 320, r: 6, pines: 2, accents: 1, shrubs: 3 },
    ];

    for (let i = 0; i < shoulderAnchors.length; i++) {
      const cl = shoulderAnchors[i];
      for (let p = 0; p < cl.pines; p++) {
        const ang = rnd() * Math.PI * 2;
        const d = Math.sqrt(rnd()) * cl.r;
        _addOuterPine(cl.x + Math.cos(ang) * d, cl.z + Math.sin(ang) * d, 0.88 + rnd() * 0.36, 'outer_shoulder_clusters', { minTreeDist: 4.3 });
      }
      for (let a = 0; a < cl.accents; a++) {
        const ang = rnd() * Math.PI * 2;
        const d = (0.35 + rnd() * 0.65) * cl.r;
        _addAccentTree(cl.x + Math.cos(ang) * d, cl.z + Math.sin(ang) * d, 0.80 + rnd() * 0.24, 'outer_shoulder_clusters', { minTreeDist: 4.2 });
      }
      for (let s = 0; s < cl.shrubs; s++) {
        const ang = rnd() * Math.PI * 2;
        const d = Math.sqrt(rnd()) * (cl.r + 2.2);
        _addShrub(cl.x + Math.cos(ang) * d, cl.z + Math.sin(ang) * d, 0.68 + rnd() * 0.42, 'outer_shoulder_clusters', { minShrubDist: 1.05 });
      }
    }

    // -----------------------------------------------------------------------
    // 6. VALLEY EDGE THICKENING GROVES (ORGANIC CLUSTERS BLENDING INTO TERRAIN)
    //    Thickens progressively outward from |x| ~ 138 -> 215 with taller pines,
    //    irregular clearings/gaps (never rows/grids), and subtle undergrowth.
    // -----------------------------------------------------------------------
    const valleyGroves = [
      // West valley flank (z = 324..686) — organic staggered irregular parent groves
      { x: -156, z: 334, r: 16, n: 6 },
      { x: -188, z: 356, r: 20, n: 8 },
      { x: -154, z: 382, r: 15, n: 6 },
      { x: -194, z: 408, r: 21, n: 9 },
      { x: -152, z: 438, r: 16, n: 6 },
      { x: -186, z: 468, r: 20, n: 8 },
      { x: -155, z: 502, r: 16, n: 6 },
      { x: -192, z: 534, r: 21, n: 9 },
      { x: -146, z: 558, r: 15, n: 6 },
      { x: -182, z: 586, r: 19, n: 8 },
      { x: -152, z: 610, r: 15, n: 6 },
      { x: -192, z: 642, r: 20, n: 8 },
      { x: -176, z: 678, r: 15, n: 6 },
      // East valley flank (z = 324..596) — stays strictly north of East Forest (z >= 606)
      { x:  156, z: 334, r: 16, n: 6 },
      { x:  186, z: 358, r: 20, n: 8 },
      { x:  154, z: 386, r: 15, n: 6 },
      { x:  192, z: 414, r: 20, n: 8 },
      { x:  152, z: 444, r: 16, n: 6 },
      { x:  188, z: 474, r: 20, n: 8 },
      { x:  155, z: 508, r: 16, n: 6 },
      { x:  190, z: 540, r: 20, n: 8 },
      { x:  148, z: 566, r: 15, n: 6 },
      { x:  178, z: 586, r: 16, n: 7 },
    ];

    for (let i = 0; i < valleyGroves.length; i++) {
      const g = valleyGroves[i];
      // Outward depth factor: thicker & taller further from town center
      const outwardT = Math.max(0, Math.min(1, (Math.abs(g.x) - 135) / 70));
      for (let t = 0; t < g.n; t++) {
        // Biased toward organic sub-clumps rather than uniform disk
        const ang = rnd() * Math.PI * 2;
        const rad = Math.pow(rnd(), 0.72) * g.r;
        const tx = g.x + Math.cos(ang) * rad;
        const tz = g.z + Math.sin(ang) * rad;

        // ~12% inner-edge ornamental/autumn accent trees among predominantly taller pines
        let placed = false;
        if (outwardT < 0.45 && rnd() < 0.14) {
          placed = _addAccentTree(tx, tz, 0.90 + rnd() * 0.28, 'valley_edge_groves', { minTreeDist: 4.5 });
        } else {
          const sc = 1.02 + outwardT * 0.36 + rnd() * 0.34; // tall valley pines: 1.02..1.72
          placed = _addOuterPine(tx, tz, sc, 'valley_edge_groves', { minTreeDist: 4.6 });
        }
        // Tuck 1-2 grounding shrubs near ~55% of outer grove trunks
        if (placed && rnd() < 0.58) {
          const sa = rnd() * Math.PI * 2;
          const sd = 1.5 + rnd() * 2.2;
          _addShrub(tx + Math.cos(sa) * sd, tz + Math.sin(sa) * sd, 0.76 + rnd() * 0.46, 'valley_edge_groves', { minShrubDist: 1.15 });
        }
      }
    }

    return { outerPines, accentTrees, shrubs, byZone };
  }

  // ---- InstancedMesh Emission (5 Draw Calls Total, Zero Cannon.js Bodies) ----
  function _emitInstancedFoliage(folRoot, data) {
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    let draws = 0;

    const barkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.94, metalness: 0.01, flatShading: true,
    });
    const pineMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.89, metalness: 0.0, flatShading: true,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.87, metalness: 0.0, flatShading: true,
    });
    const shrubMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0.0, flatShading: true,
    });
    _bfolMaterials.push(barkMat, pineMat, accentMat, shrubMat);

    // 1. Tall Outer Pines (2 draw calls: trunks + 4-tier canopies)
    if (data.outerPines.length) {
      const { trunkGeo, canopyGeo } = _buildPineGeos();
      const trunkIM = new THREE.InstancedMesh(trunkGeo, barkMat, data.outerPines.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, pineMat, data.outerPines.length);
      trunkIM.name = 'BFOL_OUTER_PINE_TRUNKS';
      canopyIM.name = 'BFOL_OUTER_PINE_CANOPIES';
      trunkIM.castShadow = trunkIM.receiveShadow = true;
      canopyIM.castShadow = canopyIM.receiveShadow = true;
      trunkIM.frustumCulled = canopyIM.frustumCulled = false;

      for (let i = 0; i < data.outerPines.length; i++) {
        const p = data.outerPines[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.set(p.sx, p.sy, p.sz);
        dummy.updateMatrix();
        trunkIM.setMatrixAt(i, dummy.matrix);
        canopyIM.setMatrixAt(i, dummy.matrix);

        col.setRGB(p.trunkCol[0], p.trunkCol[1], p.trunkCol[2]);
        trunkIM.setColorAt(i, col);
        col.setRGB(p.col.r, p.col.g, p.col.b);
        canopyIM.setColorAt(i, col);
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      folRoot.add(trunkIM, canopyIM);
      draws += 2;
    }

    // 2. Tidy Accent Deciduous Trees (2 draw calls: forked trunks + multi-lobe crowns)
    if (data.accentTrees.length) {
      const { trunkGeo, canopyGeo } = _buildAccentTreeGeos();
      const trunkIM = new THREE.InstancedMesh(trunkGeo, barkMat, data.accentTrees.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, accentMat, data.accentTrees.length);
      trunkIM.name = 'BFOL_ACCENT_TREE_TRUNKS';
      canopyIM.name = 'BFOL_ACCENT_TREE_CANOPIES';
      trunkIM.castShadow = trunkIM.receiveShadow = true;
      canopyIM.castShadow = canopyIM.receiveShadow = true;
      trunkIM.frustumCulled = canopyIM.frustumCulled = false;

      for (let i = 0; i < data.accentTrees.length; i++) {
        const a = data.accentTrees[i];
        dummy.position.set(a.x, a.y, a.z);
        dummy.rotation.set(0, a.rotY, 0);
        dummy.scale.set(a.sx, a.sy, a.sz);
        dummy.updateMatrix();
        trunkIM.setMatrixAt(i, dummy.matrix);
        canopyIM.setMatrixAt(i, dummy.matrix);

        col.setRGB(a.trunkCol[0], a.trunkCol[1], a.trunkCol[2]);
        trunkIM.setColorAt(i, col);
        col.setRGB(a.col.r, a.col.g, a.col.b);
        canopyIM.setColorAt(i, col);
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      folRoot.add(trunkIM, canopyIM);
      draws += 2;
    }

    // 3. Contextual Grounded Shrubs (1 draw call)
    if (data.shrubs.length) {
      const shrubGeo = _buildShrubGeo();
      const shrubIM = new THREE.InstancedMesh(shrubGeo, shrubMat, data.shrubs.length);
      shrubIM.name = 'BFOL_CONTEXTUAL_SHRUBS';
      shrubIM.castShadow = true;
      shrubIM.receiveShadow = true;
      shrubIM.frustumCulled = false;

      for (let i = 0; i < data.shrubs.length; i++) {
        const s = data.shrubs[i];
        dummy.position.set(s.x, s.y, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.updateMatrix();
        shrubIM.setMatrixAt(i, dummy.matrix);

        col.setRGB(s.col.r, s.col.g, s.col.b);
        shrubIM.setColorAt(i, col);
      }
      shrubIM.instanceMatrix.needsUpdate = true;
      if (shrubIM.instanceColor) shrubIM.instanceColor.needsUpdate = true;
      folRoot.add(shrubIM);
      draws += 1;
    }

    return draws;
  }

  // ---- Public Lifecycle ----
  function disposeBandFoliage() {
    if (_bfolRoot) {
      if (_bfolRoot.parent) _bfolRoot.parent.remove(_bfolRoot);
      _bfolRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
      _bfolRoot = null;
    }
    for (let i = 0; i < _bfolMaterials.length; i++) {
      try { _bfolMaterials[i].dispose(); } catch (_) {}
    }
    _bfolMaterials.length = 0;
  }

  function buildBandFoliage(parentRoot, sharedMats, ctx) {
    if (typeof THREE === 'undefined') return null;
    const host = parentRoot || (typeof scene !== 'undefined' ? scene : null);
    if (!host) return null;
    disposeBandFoliage();

    const placedFillBuildings = (typeof getBandFillSummary === 'function' && getBandFillSummary() && Array.isArray(getBandFillSummary().placedBuildings) && getBandFillSummary().placedBuildings.length)
      ? getBandFillSummary().placedBuildings
      : (typeof BAND_FILL_BUILDINGS !== 'undefined' && Array.isArray(BAND_FILL_BUILDINGS) ? BAND_FILL_BUILDINGS : []);

    const guard = _createPlacementGuard(ctx, placedFillBuildings);
    const data = _collectFoliagePlacements(guard, placedFillBuildings);

    const folRoot = new THREE.Group();
    folRoot.name = 'BAND_FOLIAGE_ROOT';
    folRoot.userData.isBaseSurface = false;
    folRoot.userData.visualOnly = true;

    const draws = _emitInstancedFoliage(folRoot, data);
    host.add(folRoot);
    _bfolRoot = folRoot;

    const byTint = { deepPine: 0, mutedOlive: 0, dustySage: 0, warmAmber: 0 };
    for (let i = 0; i < data.outerPines.length; i++) byTint[data.outerPines[i].col.key]++;
    for (let i = 0; i < data.accentTrees.length; i++) byTint[data.accentTrees[i].col.key]++;
    for (let i = 0; i < data.shrubs.length; i++) byTint[data.shrubs[i].col.key]++;

    _bfolSummary = {
      outerPines: data.outerPines.length,
      accentTrees: data.accentTrees.length,
      shrubs: data.shrubs.length,
      totalTrees: data.outerPines.length + data.accentTrees.length,
      totalInstances: data.outerPines.length + data.accentTrees.length + data.shrubs.length,
      drawCalls: draws,
      cannonBodies: 0,
      byZone: data.byZone,
      byTint,
      // Expose lightweight coordinate arrays for verification audits
      _placements: {
        outerPines: data.outerPines.map(p => ({ x: p.x, z: p.z, s: p.sy, zone: p.zone, tint: p.col.key })),
        accentTrees: data.accentTrees.map(a => ({ x: a.x, z: a.z, s: a.sy, zone: a.zone, tint: a.col.key })),
        shrubs: data.shrubs.map(s => ({ x: s.x, z: s.z, s: s.sy, zone: s.zone, tint: s.col.key })),
      },
    };
    return _bfolSummary;
  }

  function initBandFoliage() {
    return buildBandFoliage(null, null, null);
  }

  function getBandFoliageSummary() {
    return _bfolSummary;
  }

  global.buildBandFoliage = buildBandFoliage;
  global.initBandFoliage = initBandFoliage;
  global.disposeBandFoliage = disposeBandFoliage;
  global.getBandFoliageSummary = getBandFoliageSummary;
  if (typeof globalThis !== 'undefined') {
    globalThis.buildBandFoliage = buildBandFoliage;
    globalThis.initBandFoliage = initBandFoliage;
    globalThis.disposeBandFoliage = disposeBandFoliage;
    globalThis.getBandFoliageSummary = getBandFoliageSummary;
  }
})(typeof window !== 'undefined' ? window : globalThis);

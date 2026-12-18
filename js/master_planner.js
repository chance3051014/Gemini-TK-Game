// ============================================================
// master_planner.js — Global Urban Master Planner Architecture
// ============================================================
// Evaluates the entire urban layout globally BEFORE any geometry
// is instantiated, enforcing a strict 5-stage spatial hierarchy:
//   Stage 1 (terrain) : Establish continuous global terrain & planar urban datum
//   Stage 2 (zoning)  : Global evaluation of zoning, density, plazas & circulation
//   Stage 3 (roads)   : Planar non-intersecting road, intersection & sidewalk graph
//   Stage 4 (parcels) : Strict frontage-aligned parcel subdivision with setback buffers
//   Stage 5 (props)   : Semantic surface anchoring & bounding-volume collision registry
//
// Invariants enforced & audited before and after execution:
//   - Continuous global terrain with C1-smooth transition from urban plateau
//   - Zero overlapping road meshes or sidewalk meshes
//   - Zero parcel-to-parcel or parcel-to-road overlaps
//   - Every parcel & building strictly aligned to adjacent road frontage normal
//   - Every building strictly contained within its parcel's front/side/rear setbacks

(function initMasterPlannerModule(global) {
  'use strict';

  const MP_CURB_W = 0.24;
  const MP_WALK_ARTERIAL_W = 2.80;
  const MP_WALK_COLLECTOR_W = 2.50;
  const MP_ROAD_EDGE_Y = 0.046;
  const MP_ROAD_CROWN_Y = 0.066;
  const MP_CURB_TOP_Y = 0.195;
  const MP_WALK_TOP_Y = 0.190;
  const MP_PLAZA_TOP_Y = 0.195;
  const MP_CELL_SIZE = 24;

  // Deterministic PRNG for repeatable urban planning
  function mpHash(a, b, c) {
    let h = ((a * 374761393) ^ (b * 668265263) ^ ((c || 0) * 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  // ---------- Global Zoning & Density Specifications ----------
  const ZONE_SPECS = {
    civic_core: {
      id: 'civic_core',
      label: 'Civic Core',
      density: 0.92,
      targetFAR: 4.8,
      minFloors: 5,
      maxFloors: 8,
      floorHeight: 3.45,
      groundHeight: 4.4,
      minLotFrontage: 16.0,
      maxLotFrontage: 22.0,
      minLotDepth: 19.0,
      maxLotDepth: 25.0,
      frontSetback: 2.4,
      sideSetback: 1.8,
      rearSetback: 3.4,
      padKind: 'paved',
      facadePalette: [0x6e757d, 0x626a73, 0x777d84],
      trimColor: 0x454c54,
      accentColor: 0x3b444e,
    },
    transit_corridor: {
      id: 'transit_corridor',
      label: 'Transit Arterial Corridor',
      density: 0.78,
      targetFAR: 3.6,
      minFloors: 4,
      maxFloors: 6,
      floorHeight: 3.35,
      groundHeight: 4.2,
      minLotFrontage: 15.0,
      maxLotFrontage: 20.0,
      minLotDepth: 18.0,
      maxLotDepth: 23.0,
      frontSetback: 2.6,
      sideSetback: 1.9,
      rearSetback: 3.6,
      padKind: 'paved',
      facadePalette: [0x767b80, 0x6b7178, 0x807e79],
      trimColor: 0x4c5259,
      accentColor: 0x47505a,
    },
    mixed_midrise: {
      id: 'mixed_midrise',
      label: 'Mixed-Use Midrise',
      density: 0.62,
      targetFAR: 2.6,
      minFloors: 3,
      maxFloors: 5,
      floorHeight: 3.25,
      groundHeight: 3.9,
      minLotFrontage: 14.0,
      maxLotFrontage: 19.0,
      minLotDepth: 17.0,
      maxLotDepth: 22.0,
      frontSetback: 3.0,
      sideSetback: 2.1,
      rearSetback: 4.0,
      padKind: 'mixed',
      facadePalette: [0x827e78, 0x787c80, 0x888177],
      trimColor: 0x52565c,
      accentColor: 0x5c534c,
    },
    low_density_edge: {
      id: 'low_density_edge',
      label: 'Low-Density Urban Edge',
      density: 0.36,
      targetFAR: 1.4,
      minFloors: 2,
      maxFloors: 3,
      floorHeight: 3.2,
      groundHeight: 3.6,
      minLotFrontage: 14.0,
      maxLotFrontage: 18.5,
      minLotDepth: 16.5,
      maxLotDepth: 21.0,
      frontSetback: 3.8,
      sideSetback: 2.6,
      rearSetback: 4.8,
      padKind: 'green',
      facadePalette: [0x8a857d, 0x7e817d, 0x8d8378],
      trimColor: 0x565a5e,
      accentColor: 0x625a50,
    },
  };

  // ---------- 2D Oriented Bounding Box (OBB) Math ----------
  // Matches Three.js Y-up right-handed rotation:
  //   local +X -> ( cos(ry), -sin(ry))
  //   local +Z -> ( sin(ry),  cos(ry))
  //   wx = x + lx * cos(ry) + lz * sin(ry)
  //   wz = z - lx * sin(ry) + lz * cos(ry)
  function makeOBB(x, z, hx, hz, ry, y0, y1) {
    const r = ry || 0;
    const c = Math.cos(r), s = Math.sin(r);
    const ac = Math.abs(c), as = Math.abs(s);
    const aabbHX = hx * ac + hz * as;
    const aabbHZ = hx * as + hz * ac;
    return {
      x, z, hx, hz, ry: r,
      cos: c, sin: s,
      minX: x - aabbHX, maxX: x + aabbHX,
      minZ: z - aabbHZ, maxZ: z + aabbHZ,
      y0: y0 !== undefined ? y0 : -1e6,
      y1: y1 !== undefined ? y1 : 1e6,
    };
  }

  function obbCorners(o, pad) {
    const p = pad || 0;
    const hx = Math.max(0.001, o.hx + p);
    const hz = Math.max(0.001, o.hz + p);
    const c = o.cos, s = o.sin;
    return [
      [o.x - hx * c - hz * s, o.z + hx * s - hz * c],
      [o.x + hx * c - hz * s, o.z - hx * s - hz * c],
      [o.x + hx * c + hz * s, o.z - hx * s + hz * c],
      [o.x - hx * c + hz * s, o.z + hx * s + hz * c],
    ];
  }

  function obbOverlaps2D(a, b, pad) {
    const p = pad || 0;
    if (a.maxX + p <= b.minX || b.maxX + p <= a.minX ||
        a.maxZ + p <= b.minZ || b.maxZ + p <= a.minZ) {
      return false;
    }
    if (Math.abs(a.sin) < 1e-5 && Math.abs(b.sin) < 1e-5) {
      return true;
    }
    const cA = obbCorners(a, p * 0.5);
    const cB = obbCorners(b, p * 0.5);
    const axes = [
      [a.cos, -a.sin], [a.sin, a.cos],
      [b.cos, -b.sin], [b.sin, b.cos],
    ];
    for (let k = 0; k < 4; k++) {
      const ax = axes[k][0], az = axes[k][1];
      let minA = Infinity, maxA = -Infinity;
      let minB = Infinity, maxB = -Infinity;
      for (let i = 0; i < 4; i++) {
        const pA = cA[i][0] * ax + cA[i][1] * az;
        if (pA < minA) minA = pA;
        if (pA > maxA) maxA = pA;
        const pB = cB[i][0] * ax + cB[i][1] * az;
        if (pB < minB) minB = pB;
        if (pB > maxB) maxB = pB;
      }
      if (maxA <= minB || maxB <= minA) return false;
    }
    return true;
  }

  function obbOverlaps3D(a, b, pad) {
    if (a.y1 <= b.y0 || b.y1 <= a.y0) return false;
    return obbOverlaps2D(a, b, pad);
  }

  function pointInOBB(px, pz, o, pad) {
    const p = pad || 0;
    if (px < o.minX - p || px > o.maxX + p || pz < o.minZ - p || pz > o.maxZ + p) return false;
    const dx = px - o.x, dz = pz - o.z;
    const lx = dx * o.cos - dz * o.sin;
    const lz = dx * o.sin + dz * o.cos;
    return Math.abs(lx) <= o.hx + p && Math.abs(lz) <= o.hz + p;
  }

  // ---------- 1D Interval Subtraction & Ribbon-AABB Clipping ----------
  function subtractIntervals(s0, s1, cuts, minLen) {
    const eps = minLen !== undefined ? minLen : 0.25;
    let spans = [[s0, s1]];
    for (let i = 0; i < cuts.length; i++) {
      const c0 = cuts[i][0], c1 = cuts[i][1];
      const next = [];
      for (let j = 0; j < spans.length; j++) {
        const a = spans[j][0], b = spans[j][1];
        if (c1 <= a || c0 >= b) { next.push([a, b]); continue; }
        if (c0 > a + eps) next.push([a, c0]);
        if (c1 < b - eps) next.push([c1, b]);
      }
      spans = next;
    }
    return spans;
  }

  function ribbonOverlapIntervalWithAABB(x0, z0, ux, uz, len, ribbonHW, rx0, rx1, rz0, rz1) {
    const ex = ribbonHW * Math.abs(uz) + 0.08;
    const ez = ribbonHW * Math.abs(ux) + 0.08;
    const bx0 = rx0 - ex, bx1 = rx1 + ex;
    const bz0 = rz0 - ez, bz1 = rz1 + ez;

    let tMin = 0, tMax = len;
    if (Math.abs(ux) < 1e-8) {
      if (x0 < bx0 || x0 > bx1) return null;
    } else {
      let tx0 = (bx0 - x0) / ux, tx1 = (bx1 - x0) / ux;
      if (tx0 > tx1) { const tmp = tx0; tx0 = tx1; tx1 = tmp; }
      tMin = Math.max(tMin, tx0);
      tMax = Math.min(tMax, tx1);
    }
    if (Math.abs(uz) < 1e-8) {
      if (z0 < bz0 || z0 > bz1) return null;
    } else {
      let tz0 = (bz0 - z0) / uz, tz1 = (bz1 - z0) / uz;
      if (tz0 > tz1) { const tmp = tz0; tz0 = tz1; tz1 = tmp; }
      tMin = Math.max(tMin, tz0);
      tMax = Math.min(tMax, tz1);
    }
    if (tMax <= tMin + 0.02) return null;
    return [tMin, tMax];
  }

  // ---------- Spatial Hash Grid Collision Registry ----------
  class SpatialRegistry {
    constructor(cellSize) {
      this.cellSize = cellSize || MP_CELL_SIZE;
      this.cells = new Map();
      this.volumes = [];
      this.byLayer = new Map();
      this._qStamp = 0;
    }

    clear(layerFilter) {
      if (!layerFilter) {
        this.cells.clear();
        this.volumes.length = 0;
        this.byLayer.clear();
        return;
      }
      const keep = this.volumes.filter(v => v.layer !== layerFilter);
      this.cells.clear();
      this.volumes.length = 0;
      this.byLayer.clear();
      for (let i = 0; i < keep.length; i++) this.add(keep[i]);
    }

    add(vol) {
      this.volumes.push(vol);
      let lArr = this.byLayer.get(vol.layer);
      if (!lArr) { lArr = []; this.byLayer.set(vol.layer, lArr); }
      lArr.push(vol);

      const o = vol.obb;
      const cs = this.cellSize;
      const ix0 = Math.floor(o.minX / cs), ix1 = Math.floor(o.maxX / cs);
      const iz0 = Math.floor(o.minZ / cs), iz1 = Math.floor(o.maxZ / cs);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const k = ix + ',' + iz;
          let bucket = this.cells.get(k);
          if (!bucket) { bucket = []; this.cells.set(k, bucket); }
          bucket.push(vol);
        }
      }
      return vol;
    }

    remove(id) {
      if (!id) return false;
      let removed = false;
      for (let i = this.volumes.length - 1; i >= 0; i--) {
        const vol = this.volumes[i];
        if (!vol || vol.id !== id) continue;
        this.volumes.splice(i, 1);
        const lArr = this.byLayer.get(vol.layer);
        if (lArr) {
          const li = lArr.indexOf(vol);
          if (li >= 0) lArr.splice(li, 1);
        }
        const o = vol.obb;
        const cs = this.cellSize;
        const ix0 = Math.floor(o.minX / cs), ix1 = Math.floor(o.maxX / cs);
        const iz0 = Math.floor(o.minZ / cs), iz1 = Math.floor(o.maxZ / cs);
        for (let ix = ix0; ix <= ix1; ix++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const k = ix + ',' + iz;
            const bucket = this.cells.get(k);
            if (!bucket) continue;
            const bi = bucket.indexOf(vol);
            if (bi >= 0) bucket.splice(bi, 1);
            if (!bucket.length) this.cells.delete(k);
          }
        }
        removed = true;
      }
      return removed;
    }

    queryAABB(minX, maxX, minZ, maxZ, layer, fn) {
      const cs = this.cellSize;
      const ix0 = Math.floor(minX / cs), ix1 = Math.floor(maxX / cs);
      const iz0 = Math.floor(minZ / cs), iz1 = Math.floor(maxZ / cs);
      this._qStamp = (this._qStamp + 1) | 0;
      if (this._qStamp <= 0) this._qStamp = 1;
      const stamp = this._qStamp;
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.cells.get(ix + ',' + iz);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const v = bucket[i];
            if (v.__mpQStamp === stamp) continue;
            v.__mpQStamp = stamp;
            if (layer && v.layer !== layer) continue;
            const o = v.obb;
            if (o.maxX < minX || o.minX > maxX || o.maxZ < minZ || o.minZ > maxZ) continue;
            if (fn(v) === false) return false;
          }
        }
      }
      return true;
    }

    queryOBB(obb, layers, pad, ignoreId) {
      const p = pad || 0;
      const cs = this.cellSize;
      const ix0 = Math.floor((obb.minX - p) / cs), ix1 = Math.floor((obb.maxX + p) / cs);
      const iz0 = Math.floor((obb.minZ - p) / cs), iz1 = Math.floor((obb.maxZ + p) / cs);
      this._qStamp = (this._qStamp + 1) | 0;
      if (this._qStamp <= 0) this._qStamp = 1;
      const stamp = this._qStamp;
      const hits = [];
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.cells.get(ix + ',' + iz);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const v = bucket[i];
            if (v.__mpQStamp === stamp) continue;
            v.__mpQStamp = stamp;
            if (ignoreId && v.id === ignoreId) continue;
            if (layers && layers.indexOf(v.layer) === -1) continue;
            if (obbOverlaps3D(obb, v.obb, p)) hits.push(v);
          }
        }
      }
      return hits;
    }

    queryPoint(x, z, layers, pad) {
      const p = pad || 0;
      const cs = this.cellSize;
      const ix0 = Math.floor((x - p) / cs), ix1 = Math.floor((x + p) / cs);
      const iz0 = Math.floor((z - p) / cs), iz1 = Math.floor((z + p) / cs);
      this._qStamp = (this._qStamp + 1) | 0;
      if (this._qStamp <= 0) this._qStamp = 1;
      const stamp = this._qStamp;
      const hits = [];
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const bucket = this.cells.get(ix + ',' + iz);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const v = bucket[i];
            if (v.__mpQStamp === stamp) continue;
            v.__mpQStamp = stamp;
            if (layers && layers.indexOf(v.layer) === -1) continue;
            if (pointInOBB(x, z, v.obb, p)) hits.push(v);
          }
        }
      }
      return hits;
    }
  }

  // Canonical yaw alignment for any road direction (dx, dz):
  // Aligns local +Z strictly with tangent (ux, uz) and local +X with tangent normal (uz, -ux).
  function computeRoadTangentYaw(dx, dz) {
    const len = Math.hypot(dx, dz) || 1;
    let ry = Math.atan2(dx / len, dz / len);
    if (Math.abs(ry) < 1e-4) ry = 0;
    return ry;
  }

  function computeRoadAlignedYaw(dx, dz) {
    const len = Math.hypot(dx, dz) || 1;
    let ry = Math.atan2(dx / len, dz / len);
    while (ry > Math.PI / 4) ry -= Math.PI / 2;
    while (ry <= -Math.PI / 4) ry += Math.PI / 2;
    if (Math.abs(ry) < 1e-4) ry = 0;
    return ry;
  }

  // ---------- Master Planner Singleton ----------
  const MASTER_PLANNER = {
    version: 2,
    stagesCompleted: [],
    executed: false,
    terrain: null,
    zoning: null,
    circulation: null,
    plazas: [],
    blocks: [],
    roads: [],
    intersections: [],
    roadSegments: [],
    sidewalkSpans: [],
    parcels: [],
    rejectedParcels: [],
    propAnchors: [],
    rejectedProps: [],
    spatial: new SpatialRegistry(MP_CELL_SIZE),

    // Expose constants & geometry helpers
    ZONE_SPECS,
    MP_CURB_W,
    MP_ROAD_EDGE_Y,
    MP_ROAD_CROWN_Y,
    MP_CURB_TOP_Y,
    MP_WALK_TOP_Y,
    MP_PLAZA_TOP_Y,
    makeOBB,
    obbOverlaps2D,
    obbOverlaps3D,
    pointInOBB,
    computeRoadTangentYaw,
    computeRoadAlignedYaw,

    // =========================================================================
    // GLOBAL EVALUATION ENTRYPOINT (Stages 1 -> 2 -> 3 -> 4 BEFORE geometry)
    // =========================================================================
    evaluateGlobalPlan(opts) {
      const force = !!(opts && opts.force);
      if (this.executed && !force) return this;

      this.stagesCompleted = [];
      this.spatial.clear();
      this.zoning = null;
      this.circulation = null;
      this.plazas = [];
      this.blocks = [];
      this.roads = [];
      this.intersections = [];
      this.roadSegments = [];
      this.sidewalkSpans = [];
      this.parcels = [];
      this.rejectedParcels = [];
      this.propAnchors = [];
      this.rejectedProps = [];

      const activeMasterPlan = (typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN);

      this._stage1Terrain();
      if (activeMasterPlan) {
        this._stage2ZoningAndCirculation();
        this._stage3RoadNetwork();
        this._stage4ParcelSubdivision();
      } else {
        this.stagesCompleted.push('zoning', 'roads', 'parcels');
      }

      this.executed = true;
      return this;
    },

    resetPropLayer() {
      this.spatial.clear('prop');
      this.propAnchors = [];
      this.rejectedProps = [];
    },

    // =========================================================================
    // STAGE 1: CONTINUOUS GLOBAL TERRAIN ESTABLISHMENT
    // =========================================================================
    _stage1Terrain() {
      const bounds = (typeof URBAN_PLAN_BOUNDS !== 'undefined' && URBAN_PLAN_BOUNDS)
        ? URBAN_PLAN_BOUNDS
        : { x0: -250, z0: -250, x1: 250, z1: 250, plateauRadius: 310, transitionRadius: 680 };
      const spawn = (typeof SPAWN !== 'undefined' && SPAWN) ? SPAWN : { x: 24, z: 24 };
      const worldHalf = (typeof WORLD_HALF !== 'undefined') ? WORLD_HALF : 1600;

      this.terrain = {
        worldHalf,
        urbanBounds: {
          x0: bounds.x0, z0: bounds.z0,
          x1: bounds.x1, z1: bounds.z1,
          plateauRadius: bounds.plateauRadius,
          transitionRadius: bounds.transitionRadius,
        },
        datumY: 0,
        spawn: { x: spawn.x, z: spawn.z },
        heightAt: (x, z) => (typeof heightAt === 'function' ? heightAt(x, z) : 0),
        slopeAt: (x, z) => {
          if (typeof heightGrad === 'function') {
            const g = heightGrad(x, z);
            return Math.hypot(g.x, g.z);
          }
          return 0;
        },
      };
      this.stagesCompleted.push('terrain');
    },

    // =========================================================================
    // STAGE 2: GLOBAL EVALUATION OF ZONING, DENSITY, PLAZAS & CIRCULATION
    // =========================================================================
    evaluateZoneAt(x, z, frontageClass) {
      const r = Math.hypot(x, z);
      // Radial density gradient coupled with arterial circulation hierarchy
      let zoneId = 'low_density_edge';
      if (r < 96) {
        zoneId = 'civic_core';
      } else if (r < 192 && (frontageClass === 'arterial' || frontageClass === 'diagonal')) {
        zoneId = 'transit_corridor';
      } else if (r < 186) {
        zoneId = 'mixed_midrise';
      } else {
        zoneId = 'low_density_edge';
      }
      const spec = ZONE_SPECS[zoneId];
      // Continuous density modulation (highest at civic core & major intersections)
      const radialDecay = Math.max(0.2, 1.0 - r / 300);
      const arterialBoost = (frontageClass === 'arterial' || frontageClass === 'diagonal') ? 0.14 : 0;
      const density = Math.min(1.0, Math.max(0.25, spec.density * 0.72 + radialDecay * 0.28 + arterialBoost));
      return {
        zone: zoneId,
        spec,
        density: +density.toFixed(3),
        radialDist: +r.toFixed(1),
      };
    },

    _stage2ZoningAndCirculation() {
      // Define global circulation hierarchy BEFORE geometry instantiation:
      //   - 4-lane Primary Arterials (w = 14.0m, 2.8m sidewalks) forming the Civic Spine & Ring
      //   - 2-lane Secondary Collectors (w = 9.0m, 2.5m sidewalks) subdividing 90m superblocks
      //   - 2-lane 30-degree Diagonal Connectors breaking sightlines cleanly inside outer quadrants
      const sin30 = 0.5;
      const cos30 = Math.sqrt(3) * 0.5; // ~0.8660254
      const diagLen = 192;

      const authoredCirculation = [
        // Primary 4-lane Arterials (orthogonal spine + outer ring)
        { id: 'art_ns_spine', name: 'Central Civic Spine',    road: true, roadClass: 'arterial', lanes: 4, w: 14.0, walkW: MP_WALK_ARTERIAL_W, x0: 0,    z0: -210, x1: 0,    z1: 210 },
        { id: 'art_ew_spine', name: 'Grand Crosstown Ave',    road: true, roadClass: 'arterial', lanes: 4, w: 14.0, walkW: MP_WALK_ARTERIAL_W, x0: -210, z0: 0,    x1: 210,  z1: 0 },
        { id: 'art_ns_west',  name: 'West Ring Boulevard',    road: true, roadClass: 'arterial', lanes: 4, w: 13.0, walkW: MP_WALK_ARTERIAL_W, x0: -180, z0: -210, x1: -180, z1: 210 },
        { id: 'art_ns_east',  name: 'East Ring Boulevard',    road: true, roadClass: 'arterial', lanes: 4, w: 13.0, walkW: MP_WALK_ARTERIAL_W, x0: 180,  z0: -210, x1: 180,  z1: 210 },
        { id: 'art_ew_north', name: 'North Ring Boulevard',   road: true, roadClass: 'arterial', lanes: 4, w: 13.0, walkW: MP_WALK_ARTERIAL_W, x0: -210, z0: -180, x1: 210,  z1: -180 },
        { id: 'art_ew_south', name: 'South Ring Boulevard',   road: true, roadClass: 'arterial', lanes: 4, w: 13.0, walkW: MP_WALK_ARTERIAL_W, x0: -210, z0: 180,  x1: 210,  z1: 180 },

        // Secondary 2-lane Collectors (90m rhythmic urban block grid)
        { id: 'col_ns_west',  name: 'West Midrise Corridor',  road: true, roadClass: 'collector', lanes: 2, w: 9.0, walkW: MP_WALK_COLLECTOR_W, x0: -90,  z0: -180, x1: -90,  z1: 180 },
        { id: 'col_ns_east',  name: 'East Midrise Corridor',  road: true, roadClass: 'collector', lanes: 2, w: 9.0, walkW: MP_WALK_COLLECTOR_W, x0: 90,   z0: -180, x1: 90,   z1: 180 },
        { id: 'col_ew_north', name: 'North Collector Street', road: true, roadClass: 'collector', lanes: 2, w: 9.0, walkW: MP_WALK_COLLECTOR_W, x0: -180, z0: -90,  x1: 180,  z1: -90 },
        { id: 'col_ew_south', name: 'South Collector Street', road: true, roadClass: 'collector', lanes: 2, w: 9.0, walkW: MP_WALK_COLLECTOR_W, x0: -180, z0: 90,   x1: 180,  z1: 90 },

        // Intentional 30-degree Diagonal Urban Connectors (NW and SE outer sectors)
        {
          id: 'diag_nw_ave', name: 'Northwest 30-Deg Connector',
          road: true, roadClass: 'diagonal', diagonal: true, lanes: 2, w: 10.0, walkW: MP_WALK_COLLECTOR_W,
          x0: -180, z0: -180,
          x1: -180 + sin30 * diagLen, z1: -180 + cos30 * diagLen,
        },
        {
          id: 'diag_ne_ave', name: 'Northeast 30-Deg Connector',
          road: true, roadClass: 'diagonal', diagonal: true, lanes: 2, w: 10.0, walkW: MP_WALK_COLLECTOR_W,
          x0: 180, z0: -180,
          x1: 180 - sin30 * diagLen, z1: -180 + cos30 * diagLen,
        },
      ];

      // Dedicated Open Civic Plazas (excluded from parcel building development)
      // Central Civic Plaza occupies the SE core superblock [10.04..82.76, 10.04..82.76]
      // where the player spawns with clear sightlines to the main crossroads & skyline.
      const plazas = [
        {
          id: 'plaza_civic_central',
          name: 'Central Civic Plaza',
          zone: 'civic_plaza',
          x: 46.4, z: 46.4,
          w: 71.0, d: 71.0,
          ry: 0,
        },
      ];
      this.plazas = plazas;
      for (const pl of plazas) {
        const obb = makeOBB(pl.x, pl.z, pl.w * 0.5, pl.d * 0.5, pl.ry, -1e5, 1e5);
        pl.obb = obb;
        this.spatial.add({ id: pl.id, layer: 'plaza', kind: 'civic_plaza', obb, data: pl });
      }

      // Evaluate global block-level zoning & density table (4x4 core superblocks = 16 blocks)
      const xs = [-180, -90, 0, 90, 180];
      const zs = [-180, -90, 0, 90, 180];
      const blocks = [];
      for (let ix = 0; ix < xs.length - 1; ix++) {
        for (let iz = 0; iz < zs.length - 1; iz++) {
          const cx = (xs[ix] + xs[ix + 1]) * 0.5;
          const cz = (zs[iz] + zs[iz + 1]) * 0.5;
          const isPlaza = plazas.some(p => pointInOBB(cx, cz, p.obb, 0));
          const evalZ = this.evaluateZoneAt(cx, cz, 'collector');
          blocks.push({
            id: `block_${ix}_${iz}`,
            x0: xs[ix], x1: xs[ix + 1],
            z0: zs[iz], z1: zs[iz + 1],
            cx, cz,
            zone: isPlaza ? 'civic_plaza' : evalZ.zone,
            density: isPlaza ? 0 : evalZ.density,
            targetFAR: isPlaza ? 0 : evalZ.spec.targetFAR,
          });
        }
      }
      this.blocks = blocks;

      this.circulation = {
        specs: authoredCirculation,
        arterialCount: authoredCirculation.filter(r => r.roadClass === 'arterial').length,
        collectorCount: authoredCirculation.filter(r => r.roadClass === 'collector').length,
        diagonalCount: authoredCirculation.filter(r => r.roadClass === 'diagonal').length,
      };

      this.zoning = {
        zones: ZONE_SPECS,
        blocksCount: blocks.length,
        plazasCount: plazas.length,
        evaluateAt: (x, z, cls) => this.evaluateZoneAt(x, z, cls),
      };

      // Synchronize SETTLEMENT.paths cleanly for minimap & road alignment helpers
      if (typeof SETTLEMENT !== 'undefined' && SETTLEMENT && Array.isArray(SETTLEMENT.paths)) {
        SETTLEMENT.paths.length = 0;
        for (const r of authoredCirculation) SETTLEMENT.paths.push(r);
      }

      this.stagesCompleted.push('zoning');
    },

    // =========================================================================
    // STAGE 3: PLANAR NON-INTERSECTING ROAD NETWORK & SIDEWALK GRAPH
    // =========================================================================
    _stage3RoadNetwork() {
      const rawRoads = (this.circulation && this.circulation.specs) ? this.circulation.specs : [];
      if (!rawRoads.length) {
        this.stagesCompleted.push('roads');
        return;
      }

      const roadInfo = rawRoads.map((p, idx) => {
        const x0 = p.x0 !== undefined ? p.x0 : p.x;
        const x1 = p.x1 !== undefined ? p.x1 : p.x;
        const z0 = p.z0, z1 = p.z1;
        const dx = x1 - x0, dz = z1 - z0;
        const len = Math.hypot(dx, dz) || 1;
        const isDiag = !!p.diagonal;
        const isNS = !isDiag && Math.abs(dz) >= Math.abs(dx);
        const hw = p.w * 0.5;
        const walkW = p.walkW || (p.roadClass === 'arterial' ? MP_WALK_ARTERIAL_W : MP_WALK_COLLECTOR_W);
        return {
          id: p.id || ('road_' + idx),
          name: p.name || ('Road ' + idx),
          idx,
          src: p,
          roadClass: p.roadClass || 'collector',
          lanes: p.lanes || 2,
          isNS,
          isDiag,
          w: p.w,
          hw,
          curbW: MP_CURB_W,
          walkW,
          corridorHW: hw + MP_CURB_W + walkW,
          x0: Math.min(x0, x1),
          x1: Math.max(x0, x1),
          z0: Math.min(z0, z1),
          z1: Math.max(z0, z1),
          rawX0: x0, rawZ0: z0, rawX1: x1, rawZ1: z1,
          dx, dz, len,
          ux: dx / len, uz: dz / len,
          nx: -dz / len, nz: dx / len,
          cx: (x0 + x1) * 0.5,
          cz: (z0 + z1) * 0.5,
          yaw: Math.atan2(dx, dz),
          tangentYaw: computeRoadTangentYaw(dx, dz),
          alignedRy: computeRoadAlignedYaw(dx, dz),
        };
      });
      this.roads = roadInfo;

      // 3a. Discover exact orthogonal N-S x E-W planar intersection nodes
      const nsRoads = roadInfo.filter(r => r.isNS && !r.isDiag);
      const ewRoads = roadInfo.filter(r => !r.isNS && !r.isDiag);
      const intersections = [];
      for (const ns of nsRoads) {
        for (const ew of ewRoads) {
          if (ns.cx >= ew.x0 - 1 && ns.cx <= ew.x1 + 1 &&
              ew.cz >= ns.z0 - 1 && ew.cz <= ns.z1 + 1) {
            const existing = intersections.find(ix =>
              Math.abs(ix.cx - ns.cx) < 2 && Math.abs(ix.cz - ew.cz) < 2);
            if (existing) {
              existing.hx = Math.max(existing.hx, ns.hw);
              existing.hz = Math.max(existing.hz, ew.hw);
              existing.walkX = Math.max(existing.walkX, ns.walkW);
              existing.walkZ = Math.max(existing.walkZ, ew.walkW);
            } else {
              intersections.push({
                id: 'ix_' + intersections.length,
                cx: ns.cx, cz: ew.cz,
                hx: ns.hw, hz: ew.hw,
                walkX: ns.walkW, walkZ: ew.walkW,
                nsClass: ns.roadClass, ewClass: ew.roadClass,
                aprons: [],
              });
            }
          }
        }
      }
      this.intersections = intersections;

      // Register intersection asphalt decks & exact corner sidewalk aprons
      for (const ix of intersections) {
        const obb = makeOBB(ix.cx, ix.cz, ix.hx, ix.hz, 0, -1e5, 1e5);
        ix.obb = obb;
        this.spatial.add({ id: ix.id, layer: 'intersection', kind: 'intersection', obb, data: ix });
        this.spatial.add({ id: ix.id + '_road', layer: 'road', kind: 'intersection', obb, data: ix });

        // 4 corner sidewalk aprons filling the exact corner rectangle outside the curb
        const apHX = (MP_CURB_W + ix.walkX) * 0.5;
        const apHZ = (MP_CURB_W + ix.walkZ) * 0.5;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const ax = ix.cx + sx * (ix.hx + apHX);
            const az = ix.cz + sz * (ix.hz + apHZ);
            const apron = {
              id: `${ix.id}_apron_${sx}_${sz}`,
              x: ax, z: az,
              hx: apHX, hz: apHZ,
              sx, sz, ix,
            };
            ix.aprons.push(apron);
            const apronOBB = makeOBB(ax, az, apHX, apHZ, 0, -1e5, 1e5);
            this.spatial.add({
              id: apron.id,
              layer: 'sidewalk',
              kind: 'apron',
              obb: apronOBB,
              data: apron,
            });
          }
        }
      }

      // 3b. Clip orthogonal road segments cleanly at intersection boundaries (zero overlap!)
      const diagRoads = roadInfo.filter(r => r.isDiag);
      const orthAsphaltBoxes = [];
      const orthCorridorBoxes = [];

      for (const r of roadInfo) {
        if (r.isDiag) continue;
        if (r.isNS) {
          orthAsphaltBoxes.push({ x0: r.cx - r.hw, x1: r.cx + r.hw, z0: r.z0, z1: r.z1, r });
          orthCorridorBoxes.push({ x0: r.cx - r.corridorHW, x1: r.cx + r.corridorHW, z0: r.z0, z1: r.z1, r });
        } else {
          orthAsphaltBoxes.push({ x0: r.x0, x1: r.x1, z0: r.cz - r.hw, z1: r.cz + r.hw, r });
          orthCorridorBoxes.push({ x0: r.x0, x1: r.x1, z0: r.cz - r.corridorHW, z1: r.cz + r.corridorHW, r });
        }

        const cuts = [];
        for (const ix of intersections) {
          if (r.isNS && Math.abs(ix.cx - r.cx) < 2) {
            cuts.push([ix.cz - ix.hz, ix.cz + ix.hz]);
          } else if (!r.isNS && Math.abs(ix.cz - r.cz) < 2) {
            cuts.push([ix.cx - ix.hx, ix.cx + ix.hx]);
          }
        }
        const spans = r.isNS
          ? subtractIntervals(r.z0, r.z1, cuts, 0.5)
          : subtractIntervals(r.x0, r.x1, cuts, 0.5);

        for (let si = 0; si < spans.length; si++) {
          const a = spans[si][0], b = spans[si][1];
          const sx0 = r.isNS ? r.cx : a;
          const sz0 = r.isNS ? a : r.cz;
          const sx1 = r.isNS ? r.cx : b;
          const sz1 = r.isNS ? b : r.cz;
          const segLen = Math.hypot(sx1 - sx0, sz1 - sz0);
          const mx = (sx0 + sx1) * 0.5, mz = (sz0 + sz1) * 0.5;
          const yaw = Math.atan2(sx1 - sx0, sz1 - sz0);
          const ux = (sx1 - sx0) / segLen, uz = (sz1 - sz0) / segLen;
          const nx = -uz, nz = ux;

          const seg = {
            id: r.id + '_seg_' + si,
            road: r,
            roadClass: r.roadClass,
            lanes: r.lanes,
            isDiag: false,
            x0: sx0, z0: sz0, x1: sx1, z1: sz1,
            hw: r.hw,
            walkW: r.walkW,
            len: segLen,
            mx, mz, yaw,
            ux, uz, nx, nz,
          };
          this.roadSegments.push(seg);

          const roadOBB = makeOBB(mx, mz, r.hw, segLen * 0.5, yaw, -1e5, 1e5);
          this.spatial.add({ id: seg.id, layer: 'road', kind: 'road_segment', obb: roadOBB, data: seg });

          // Sidewalk spans on both sides, clipped cleanly at intersection aprons AND diagonal crossings
          const walkOff = r.hw + MP_CURB_W + r.walkW * 0.5;
          const stripHalf = (MP_CURB_W + r.walkW) * 0.5;
          const stripOff = r.hw + stripHalf;

          for (const sideSign of [1, -1]) {
            const swCuts = [];
            // Trim sidewalk ends back by adjacent intersection apron depth so zero sidewalk/apron overlap!
            for (const ix of intersections) {
              const apPad = MP_CURB_W + (r.isNS ? ix.walkZ : ix.walkX);
              if (r.isNS && Math.abs(ix.cx - r.cx) < 2) {
                const c0 = (ix.cz - ix.hz - apPad) - sz0;
                const c1 = (ix.cz + ix.hz + apPad) - sz0;
                if (c1 > 0 && c0 < segLen) swCuts.push([Math.max(0, c0), Math.min(segLen, c1)]);
              } else if (!r.isNS && Math.abs(ix.cz - r.cz) < 2) {
                const c0 = (ix.cx - ix.hx - apPad) - sx0;
                const c1 = (ix.cx + ix.hx + apPad) - sx0;
                if (c1 > 0 && c0 < segLen) swCuts.push([Math.max(0, c0), Math.min(segLen, c1)]);
              }
            }
            // Clip against any diagonal road crossing this sidewalk
            for (const dr of diagRoads) {
              const wx0 = sx0 + sideSign * stripOff * nx;
              const wz0 = sz0 + sideSign * stripOff * nz;
              const diagOBB = makeOBB(dr.cx, dr.cz, dr.hw + MP_CURB_W + 0.35, dr.len * 0.5, dr.yaw, -1e5, 1e5);
              let inCut = false, cStart = 0;
              const steps = Math.max(8, Math.ceil(segLen / 0.5));
              for (let k = 0; k <= steps; k++) {
                const t = (k / steps) * segLen;
                const px = wx0 + ux * t, pz = wz0 + uz * t;
                const hit = pointInOBB(px, pz, diagOBB, stripHalf + 0.15);
                if (hit && !inCut) { inCut = true; cStart = Math.max(0, t - 0.5); }
                else if (!hit && inCut) { inCut = false; swCuts.push([cStart, Math.min(segLen, t + 0.5)]); }
              }
              if (inCut) swCuts.push([cStart, segLen]);
            }

            const wSpans = subtractIntervals(0, segLen, swCuts, 1.0);
            for (let wi = 0; wi < wSpans.length; wi++) {
              const t0 = wSpans[wi][0], t1 = wSpans[wi][1];
              const ax = sx0 + ux * t0, az = sz0 + uz * t0;
              const bx = sx0 + ux * t1, bz = sz0 + uz * t1;
              const wLen = t1 - t0;
              const wmx = (ax + bx) * 0.5 + sideSign * walkOff * nx;
              const wmz = (az + bz) * 0.5 + sideSign * walkOff * nz;
              const wSpan = {
                id: `${seg.id}_sw_${sideSign}_${wi}`,
                road: r,
                roadClass: r.roadClass,
                isDiag: false,
                x0: ax, z0: az, x1: bx, z1: bz,
                sideSign,
                hw: r.hw,
                walkW: r.walkW,
                walkOff,
                corridorHW: r.corridorHW,
                len: wLen,
                mx: wmx, mz: wmz,
                yaw,
                ux, uz, nx, nz,
              };
              this.sidewalkSpans.push(wSpan);

              const smx = (ax + bx) * 0.5 + sideSign * stripOff * nx;
              const smz = (az + bz) * 0.5 + sideSign * stripOff * nz;
              const swOBB = makeOBB(smx, smz, stripHalf, wLen * 0.5, yaw, -1e5, 1e5);
              this.spatial.add({ id: wSpan.id, layer: 'sidewalk', kind: 'sidewalk_span', obb: swOBB, data: wSpan });
            }
          }
        }
      }

      // 3c. Clip 30-degree diagonal connectors cleanly outside ALL orthogonal roads & intersections
      for (const dr of diagRoads) {
        const asphaltCuts = [];
        for (const ob of orthAsphaltBoxes) {
          const iv = ribbonOverlapIntervalWithAABB(
            dr.rawX0, dr.rawZ0, dr.ux, dr.uz, dr.len, dr.hw + 0.12,
            ob.x0, ob.x1, ob.z0, ob.z1
          );
          if (iv) asphaltCuts.push(iv);
        }
        for (const ix of intersections) {
          const iv = ribbonOverlapIntervalWithAABB(
            dr.rawX0, dr.rawZ0, dr.ux, dr.uz, dr.len, dr.hw + 0.12,
            ix.cx - ix.hx, ix.cx + ix.hx, ix.cz - ix.hz, ix.cz + ix.hz
          );
          if (iv) asphaltCuts.push(iv);
        }

        const asphaltSpans = subtractIntervals(0, dr.len, asphaltCuts, 4.0);
        for (let si = 0; si < asphaltSpans.length; si++) {
          const t0 = asphaltSpans[si][0], t1 = asphaltSpans[si][1];
          const ax = dr.rawX0 + dr.ux * t0, az = dr.rawZ0 + dr.uz * t0;
          const bx = dr.rawX0 + dr.ux * t1, bz = dr.rawZ0 + dr.uz * t1;
          const segLen = t1 - t0;
          const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
          const seg = {
            id: dr.id + '_seg_' + si,
            road: dr,
            roadClass: dr.roadClass,
            lanes: dr.lanes,
            isDiag: true,
            x0: ax, z0: az, x1: bx, z1: bz,
            hw: dr.hw,
            walkW: dr.walkW,
            len: segLen,
            mx, mz,
            yaw: dr.yaw,
            ux: dr.ux, uz: dr.uz,
            nx: dr.nx, nz: dr.nz,
          };
          this.roadSegments.push(seg);

          const roadOBB = makeOBB(mx, mz, dr.hw, segLen * 0.5, dr.yaw, -1e5, 1e5);
          this.spatial.add({ id: seg.id, layer: 'road', kind: 'diag_road_segment', obb: roadOBB, data: seg });
        }

        const walkOff = dr.hw + MP_CURB_W + dr.walkW * 0.5;
        const stripHalf = (MP_CURB_W + dr.walkW) * 0.5;
        const stripOff = dr.hw + stripHalf;

        for (const sideSign of [1, -1]) {
          const wx0 = dr.rawX0 + sideSign * stripOff * dr.nx;
          const wz0 = dr.rawZ0 + sideSign * stripOff * dr.nz;
          const swCuts = [];
          for (const ob of orthCorridorBoxes) {
            const iv = ribbonOverlapIntervalWithAABB(
              wx0, wz0, dr.ux, dr.uz, dr.len, stripHalf + 0.15,
              ob.x0, ob.x1, ob.z0, ob.z1
            );
            if (iv) swCuts.push(iv);
          }
          for (const ix of intersections) {
            const padX = MP_CURB_W + ix.walkX + 0.15;
            const padZ = MP_CURB_W + ix.walkZ + 0.15;
            const iv = ribbonOverlapIntervalWithAABB(
              wx0, wz0, dr.ux, dr.uz, dr.len, stripHalf + 0.15,
              ix.cx - ix.hx - padX, ix.cx + ix.hx + padX,
              ix.cz - ix.hz - padZ, ix.cz + ix.hz + padZ
            );
            if (iv) swCuts.push(iv);
          }

          const swSpans = subtractIntervals(0, dr.len, swCuts, 4.0);
          for (let wi = 0; wi < swSpans.length; wi++) {
            const t0 = swSpans[wi][0], t1 = swSpans[wi][1];
            const ax = dr.rawX0 + dr.ux * t0, az = dr.rawZ0 + dr.uz * t0;
            const bx = dr.rawX0 + dr.ux * t1, bz = dr.rawZ0 + dr.uz * t1;
            const wLen = t1 - t0;
            const wmx = (ax + bx) * 0.5 + sideSign * walkOff * dr.nx;
            const wmz = (az + bz) * 0.5 + sideSign * walkOff * dr.nz;
            const wSpan = {
              id: `${dr.id}_sw_${sideSign}_${wi}`,
              road: dr,
              roadClass: dr.roadClass,
              isDiag: true,
              x0: ax, z0: az, x1: bx, z1: bz,
              sideSign,
              hw: dr.hw,
              walkW: dr.walkW,
              walkOff,
              corridorHW: dr.corridorHW,
              len: wLen,
              mx: wmx, mz: wmz,
              yaw: dr.yaw,
              ux: dr.ux, uz: dr.uz,
              nx: dr.nx, nz: dr.nz,
            };
            this.sidewalkSpans.push(wSpan);

            const smx = (ax + bx) * 0.5 + sideSign * stripOff * dr.nx;
            const smz = (az + bz) * 0.5 + sideSign * stripOff * dr.nz;
            const swOBB = makeOBB(smx, smz, stripHalf, wLen * 0.5, dr.yaw, -1e5, 1e5);
            this.spatial.add({ id: wSpan.id, layer: 'sidewalk', kind: 'diag_sidewalk_span', obb: swOBB, data: wSpan });
          }
        }
      }

      this.stagesCompleted.push('roads');
    },

    // =========================================================================
    // STAGE 4: STRICT FRONTAGE-ALIGNED PARCEL SUBDIVISION WITH SETBACK BUFFERS
    // =========================================================================
    _stage4ParcelSubdivision() {
      const bounds = this.terrain ? this.terrain.urbanBounds : { x0: -250, z0: -250, x1: 250, z1: 250 };
      const blockLayers = ['road', 'intersection', 'sidewalk', 'plaza', 'parcel'];

      // Order sidewalk spans by urban hierarchy so diagonal frontage parcels &
      // primary arterials establish clean rhythm before secondary collectors fill in.
      const orderedSpans = this.sidewalkSpans.slice().sort((a, b) => {
        const rank = (s) => (s.isDiag ? 0 : (s.roadClass === 'arterial' ? 1 : 2));
        const d = rank(a) - rank(b);
        if (d !== 0) return d;
        return Math.hypot(a.mx, a.mz) - Math.hypot(b.mx, b.mz);
      });

      const committedBuildings = [];
      let parcelCounter = 0;

      for (let si = 0; si < orderedSpans.length; si++) {
        const sw = orderedSpans[si];
        if (sw.len < 16) continue;

        // Corner setback clearance from intersections for pedestrian sightlines
        const cornerClear = sw.isDiag ? 2.5 : 3.2;
        const usableStart = cornerClear;
        const usableEnd = sw.len - cornerClear;
        if (usableEnd - usableStart < 12) continue;

        // Exact outward perpendicular vector away from street into block interior
        const outX = sw.sideSign * sw.nx;
        const outZ = sw.sideSign * sw.nz;
        // Exact yaw aligning local +Z with road tangent (ux, uz) & local +X with road normal (uz, -ux)
        const parcelYaw = sw.road.tangentYaw;

        let cursor = usableStart;
        let slotIdx = 0;
        while (cursor + 12.5 <= usableEnd) {
          const probeT = cursor + 8.0;
          const probeX = sw.x0 + sw.ux * probeT + outX * (sw.corridorHW + 10.0);
          const probeZ = sw.z0 + sw.uz * probeT + outZ * (sw.corridorHW + 10.0);

          // Stay cleanly inside global urban plan bounds
          if (probeX < bounds.x0 || probeX > bounds.x1 || probeZ < bounds.z0 || probeZ > bounds.z1) {
            cursor += 8.0;
            slotIdx++;
            continue;
          }

          // Evaluate global zoning & density at this frontage station
          const zEval = this.evaluateZoneAt(probeX, probeZ, sw.roadClass);
          const zs = zEval.spec;
          const hRnd = mpHash(si * 37 + slotIdx, Math.round(probeX), Math.round(probeZ));
          const hRnd2 = mpHash(si * 71 + slotIdx + 13, Math.round(probeZ), Math.round(probeX));

          // Target parcel frontage (along street) & depth (perpendicular to street)
          const remain = usableEnd - cursor;
          let lotFrontage = zs.minLotFrontage + (zs.maxLotFrontage - zs.minLotFrontage) * hRnd;
          if (remain < lotFrontage + zs.minLotFrontage * 0.7 && remain <= zs.maxLotFrontage + 3.0) {
            lotFrontage = remain; // absorb clean remainder without sliver lots
          } else if (lotFrontage > remain) {
            lotFrontage = remain;
          }
          if (lotFrontage < zs.minLotFrontage * 0.85) break;

          const baseLotDepth = zs.minLotDepth + (zs.maxLotDepth - zs.minLotDepth) * hRnd2;
          const depthCandidates = [baseLotDepth, baseLotDepth * 0.84, zs.minLotDepth];

          const midT = cursor + lotFrontage * 0.5;
          const edgeX = sw.x0 + sw.ux * midT + outX * sw.corridorHW;
          const edgeZ = sw.z0 + sw.uz * midT + outZ * sw.corridorHW;

          let placed = false;
          for (let di = 0; di < depthCandidates.length; di++) {
            const lotDepth = depthCandidates[di];
            // Parcel center sits flush behind the outer sidewalk boundary (0.08m tolerance clears FP rounding)
            const pcx = edgeX + outX * (lotDepth * 0.5 + 0.08);
            const pcz = edgeZ + outZ * (lotDepth * 0.5 + 0.08);

            // Check strict buildable envelope dimensions after mandatory setback buffers
            const buildDepth = lotDepth - zs.frontSetback - zs.rearSetback;
            const buildFrontage = lotFrontage - 2 * zs.sideSetback;
            if (buildDepth < 8.5 || buildFrontage < 8.0) continue;

            // Local +X = perpendicular to road (depth = lotDepth), Local +Z = along road (width = lotFrontage)
            const gy = this.terrain ? this.terrain.heightAt(pcx, pcz) : 0;
            const lotOBB = makeOBB(pcx, pcz, lotDepth * 0.5, lotFrontage * 0.5, parcelYaw, gy - 1, gy + 60);

            // Strict collision check against all roads, intersections, sidewalks, plazas, and committed parcels
            const lotHits = this.spatial.queryOBB(lotOBB, blockLayers, 0.02);
            if (lotHits.length > 0) continue;

            // Compute buildable footprint strictly inset by front/side/rear setback buffers
            // Shift center outward away from the street by (frontSetback - rearSetback) / 2
            const depthShift = (zs.frontSetback - zs.rearSetback) * 0.5;
            const bcx = pcx + outX * depthShift;
            const bcz = pcz + outZ * depthShift;

            // Compute floors & height strictly from evaluated zone density
            const fSpan = zs.maxFloors - zs.minFloors;
            const fRnd = mpHash(parcelCounter * 17 + 5, Math.round(bcx), Math.round(bcz));
            const floors = Math.max(
              zs.minFloors,
              Math.min(zs.maxFloors, Math.round(zs.minFloors + fSpan * (0.35 * zEval.density + 0.65 * fRnd)))
            );
            const bldgH = +(zs.groundHeight + (floors - 1) * zs.floorHeight).toFixed(2);

            const buildableOBB = makeOBB(bcx, bcz, buildDepth * 0.5, buildFrontage * 0.5, parcelYaw, gy - 1, gy + bldgH + 4);

            // Secondary safety check: building must never touch roads/sidewalks/plazas/other buildings
            const bHits = this.spatial.queryOBB(buildableOBB, ['road', 'intersection', 'sidewalk', 'plaza', 'building'], 0.10);
            if (bHits.length > 0) continue;

            // Verify parcel & building remain strictly within planar urban plateau
            if (Math.hypot(pcx, pcz) > (bounds.plateauRadius - 18)) continue;

            const pid = 'parcel_' + parcelCounter;
            const palIdx = Math.floor(mpHash(parcelCounter, 11, 29) * zs.facadePalette.length);
            const baseColor = zs.facadePalette[palIdx % zs.facadePalette.length];

            const building = {
              id: 'bldg_' + parcelCounter,
              parcelId: pid,
              style: 'master_plan',
              grammar: 'master_urban',
              zone: zEval.zone,
              density: zEval.density,
              x: +bcx.toFixed(3),
              z: +bcz.toFixed(3),
              w: +buildDepth.toFixed(3),      // local X extent (perpendicular to road)
              d: +buildFrontage.toFixed(3),   // local Z extent (parallel to road frontage)
              h: bldgH,
              floors,
              groundHeight: zs.groundHeight,
              floorHeight: zs.floorHeight,
              ry: parcelYaw,
              frontSignX: sw.sideSign,        // local X sign pointing toward frontage street
              frontageRoadId: sw.road.id,
              frontageClass: sw.roadClass,
              diagonalParcel: sw.isDiag,
              baseColor,
              trimColor: zs.trimColor,
              accentColor: zs.accentColor,
              setbacks: {
                front: zs.frontSetback,
                side: zs.sideSetback,
                rear: zs.rearSetback,
              },
            };

            const parcel = {
              id: pid,
              zone: zEval.zone,
              density: zEval.density,
              padKind: zs.padKind,
              x: +pcx.toFixed(3),
              z: +pcz.toFixed(3),
              lotDepth: +lotDepth.toFixed(3),
              lotFrontage: +lotFrontage.toFixed(3),
              ry: parcelYaw,
              outX, outZ,
              frontageEdge: { x: edgeX, z: edgeZ },
              frontageRoad: sw.road,
              sidewalkSpanId: sw.id,
              setbacks: {
                front: zs.frontSetback,
                side: zs.sideSetback,
                rear: zs.rearSetback,
              },
              lotOBB,
              buildableOBB,
              building,
            };

            this.parcels.push(parcel);
            this.spatial.add({ id: pid, layer: 'parcel', kind: zEval.zone, obb: lotOBB, data: parcel });
            this.spatial.add({ id: building.id, layer: 'building', kind: zEval.zone, obb: buildableOBB, data: building });
            committedBuildings.push(building);

            parcelCounter++;
            placed = true;
            break;
          }

          if (!placed) {
            this.rejectedParcels.push({ spanId: sw.id, cursor, x: edgeX, z: edgeZ, reason: 'spatial_clearance' });
            cursor += 4.5;
          } else {
            // 0.30m micro-gap between adjacent parcel boundaries for crisp parcel articulation
            cursor += lotFrontage + 0.30;
          }
          slotIdx++;
        }
      }

      // Synchronize global BUILDINGS array in-place for minimap & downstream queries
      if (typeof BUILDINGS !== 'undefined' && Array.isArray(BUILDINGS)) {
        BUILDINGS.length = 0;
        for (let i = 0; i < committedBuildings.length; i++) BUILDINGS.push(committedBuildings[i]);
      }

      this.stagesCompleted.push('parcels');
    },

    // =========================================================================
    // SEMANTIC SURFACE RESOLVER (unified terrain + road + sidewalk + plaza + parcel)
    // =========================================================================
    surfaceAt(x, z) {
      const groundY = this.terrain ? this.terrain.heightAt(x, z)
        : (typeof heightAt === 'function' ? heightAt(x, z) : 0);

      // 1. Intersections
      const ixHits = this.spatial.queryPoint(x, z, ['intersection'], 0);
      if (ixHits.length > 0) {
        return {
          type: 'intersection',
          y: groundY + MP_ROAD_CROWN_Y,
          groundY,
          lift: MP_ROAD_CROWN_Y,
          normal: { x: 0, y: 1, z: 0 },
          volume: ixHits[0],
        };
      }

      // 2. Road asphalt
      const roadHits = this.spatial.queryPoint(x, z, ['road'], 0);
      if (roadHits.length > 0) {
        const seg = roadHits[0].data;
        let lift = MP_ROAD_EDGE_Y;
        if (seg && seg.hw > 0) {
          const dx = x - seg.mx, dz = z - seg.mz;
          const o = roadHits[0].obb;
          const lx = Math.abs(dx * o.cos - dz * o.sin);
          const u = Math.min(1, lx / seg.hw);
          lift = MP_ROAD_EDGE_Y + (MP_ROAD_CROWN_Y - MP_ROAD_EDGE_Y) * (1 - u * u);
        }
        return {
          type: 'road',
          y: groundY + lift,
          groundY,
          lift,
          normal: { x: 0, y: 1, z: 0 },
          volume: roadHits[0],
        };
      }

      // 3. Sidewalks & corner aprons
      const swHits = this.spatial.queryPoint(x, z, ['sidewalk'], 0.04);
      if (swHits.length > 0) {
        return {
          type: 'sidewalk',
          y: groundY + MP_WALK_TOP_Y,
          groundY,
          lift: MP_WALK_TOP_Y,
          normal: { x: 0, y: 1, z: 0 },
          volume: swHits[0],
        };
      }

      // 4. Civic plazas
      const plHits = this.spatial.queryPoint(x, z, ['plaza'], 0);
      if (plHits.length > 0) {
        return {
          type: 'plaza',
          y: groundY + MP_PLAZA_TOP_Y,
          groundY,
          lift: MP_PLAZA_TOP_Y,
          normal: { x: 0, y: 1, z: 0 },
          volume: plHits[0],
        };
      }

      // 5. Subdivided parcel ground pads
      const parcelHits = this.spatial.queryPoint(x, z, ['parcel'], 0);
      if (parcelHits.length > 0) {
        return {
          type: 'parcel',
          y: groundY + 0.05,
          groundY,
          lift: 0.05,
          normal: { x: 0, y: 1, z: 0 },
          volume: parcelHits[0],
        };
      }

      // 6. Continuous open terrain
      return {
        type: 'terrain',
        y: groundY,
        groundY,
        lift: 0,
        normal: { x: 0, y: 1, z: 0 },
        volume: null,
      };
    },

    isInsideBuildingOBB(x, z, pad) {
      if (!this.executed) this.evaluateGlobalPlan();
      return this.spatial.queryPoint(x, z, ['building'], pad || 0).length > 0;
    },

    isOnRoad(x, z, pad) {
      if (!this.executed) this.evaluateGlobalPlan();
      return this.spatial.queryPoint(x, z, ['road', 'intersection'], pad || 0).length > 0;
    },

    isOnSidewalk(x, z, pad) {
      if (!this.executed) this.evaluateGlobalPlan();
      return this.spatial.queryPoint(x, z, ['sidewalk'], pad || 0).length > 0;
    },

    snapToNearestSidewalk(x, z, maxSearchDist) {
      let best = null, bestD2 = (maxSearchDist || 12) * (maxSearchDist || 12);
      for (let i = 0; i < this.sidewalkSpans.length; i++) {
        const sw = this.sidewalkSpans[i];
        if (sw.len < 1.2) continue;
        const sx0 = sw.x0 + sw.sideSign * sw.walkOff * sw.nx;
        const sz0 = sw.z0 + sw.sideSign * sw.walkOff * sw.nz;
        const t = Math.max(0.5, Math.min(sw.len - 0.5, (x - sx0) * sw.ux + (z - sz0) * sw.uz));
        const px = sx0 + sw.ux * t;
        const pz = sz0 + sw.uz * t;
        const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { x: px, z: pz, span: sw, t, dist: Math.sqrt(d2) };
        }
      }
      return best;
    },

    // =========================================================================
    // STAGE 5: SEMANTIC SURFACE ANCHORING & BOUNDING-VOLUME RESERVATION
    // =========================================================================
    anchorProp(spec) {
      if (!this.executed) this.evaluateGlobalPlan();
      if (!spec || !isFinite(spec.x + spec.z)) {
        return { ok: false, reason: 'invalid_coords' };
      }

      const kind = spec.kind || 'prop';
      const reqSurface = spec.surface || 'any';
      const hx = Math.max(0.08, spec.hx || 0.35);
      const hz = Math.max(0.08, spec.hz || 0.35);
      const hy = Math.max(0.10, spec.hy || 0.8);
      const pad = spec.pad !== undefined ? spec.pad : 0.12;
      const allowSnap = spec.allowSnap !== false;
      const allowNudge = spec.allowNudge !== false;

      let x = spec.x, z = spec.z, ry = spec.ry || 0;
      let snapSpan = null;

      if (reqSurface === 'sidewalk' || reqSurface === 'curb') {
        const curSurf = this.surfaceAt(x, z);
        if (curSurf.type !== 'sidewalk') {
          if (!allowSnap) {
            this.rejectedProps.push({ kind, x, z, reason: 'wrong_surface_' + curSurf.type });
            return { ok: false, reason: 'wrong_surface_' + curSurf.type };
          }
          const snap = this.snapToNearestSidewalk(x, z, spec.maxSnapDist || 12);
          if (!snap) {
            this.rejectedProps.push({ kind, x, z, reason: 'no_sidewalk_in_range' });
            return { ok: false, reason: 'no_sidewalk_in_range' };
          }
          snapSpan = snap.span;
          const lateralOff = spec.curbOffset || 0;
          x = snap.x - snapSpan.sideSign * lateralOff * snapSpan.nx;
          z = snap.z - snapSpan.sideSign * lateralOff * snapSpan.nz;
        }
      }

      const blockLayers = ['building', 'prop'];
      if (reqSurface !== 'road') blockLayers.push('road', 'intersection');
      else blockLayers.push('sidewalk', 'intersection');

      const tryAt = (cx, cz, cry) => {
        const surf = this.surfaceAt(cx, cz);
        if ((reqSurface === 'sidewalk' || reqSurface === 'curb') && surf.type !== 'sidewalk') {
          return { ok: false, reason: 'off_sidewalk' };
        }
        if (reqSurface === 'plaza' && surf.type !== 'plaza') {
          return { ok: false, reason: 'off_plaza' };
        }
        if (reqSurface === 'road' && surf.type !== 'road') {
          return { ok: false, reason: 'off_road' };
        }
        const y = surf.y;
        const obb = makeOBB(cx, cz, hx, hz, cry, y, y + hy * 2);
        const hits = this.spatial.queryOBB(obb, blockLayers, pad);
        if (hits.length > 0) {
          return { ok: false, reason: 'collision_' + hits[0].layer, blocker: hits[0] };
        }
        return { ok: true, x: cx, y, z: cz, ry: cry, surface: surf.type, obb };
      };

      let res = tryAt(x, z, ry);

      if (!res.ok && allowNudge) {
        const nudgeDirs = [];
        if (snapSpan) {
          for (const d of [1.5, -1.5, 3.0, -3.0]) nudgeDirs.push([snapSpan.ux * d, snapSpan.uz * d]);
        } else {
          const step = Math.max(hx, hz) * 2 + 0.5;
          nudgeDirs.push([step, 0], [-step, 0], [0, step], [0, -step]);
        }
        for (let i = 0; i < nudgeDirs.length; i++) {
          const cand = tryAt(x + nudgeDirs[i][0], z + nudgeDirs[i][1], ry);
          if (cand.ok) { res = cand; break; }
        }
      }

      if (!res.ok) {
        this.rejectedProps.push({ kind, x, z, reason: res.reason });
        return res;
      }

      const vol = this.spatial.add({
        id: 'prop_' + kind + '_' + this.propAnchors.length,
        layer: 'prop',
        kind,
        surface: res.surface,
        obb: res.obb,
        data: { kind, x: res.x, y: res.y, z: res.z, ry: res.ry, surface: res.surface },
      });
      this.propAnchors.push(vol.data);
      if (this.stagesCompleted.indexOf('props') === -1) this.stagesCompleted.push('props');
      return { ok: true, x: res.x, y: res.y, z: res.z, ry: res.ry, surface: res.surface, volume: vol };
    },

    // =========================================================================
    // GLOBAL SPATIAL INTEGRITY AUDIT (verifies zero intersections & setback rules)
    // =========================================================================
    audit() {
      if (!this.executed) this.evaluateGlobalPlan();

      // 1. Planar road segments vs road segments / intersections
      let roadMeshOverlaps = 0;
      const roadVols = this.spatial.byLayer.get('road') || [];
      for (let i = 0; i < roadVols.length; i++) {
        for (let j = i + 1; j < roadVols.length; j++) {
          if (obbOverlaps2D(roadVols[i].obb, roadVols[j].obb, -0.20)) {
            roadMeshOverlaps++;
          }
        }
      }

      // 2. Sidewalk spans vs road asphalt
      let sidewalkRoadOverlaps = 0;
      const swVols = this.spatial.byLayer.get('sidewalk') || [];
      for (let i = 0; i < swVols.length; i++) {
        for (let j = 0; j < roadVols.length; j++) {
          if (obbOverlaps2D(swVols[i].obb, roadVols[j].obb, -0.10)) {
            sidewalkRoadOverlaps++;
            break;
          }
        }
      }

      // 3. Parcel vs Parcel & Parcel vs Road/Sidewalk
      let parcelOverlaps = 0;
      let parcelRoadOverlaps = 0;
      const pVols = this.spatial.byLayer.get('parcel') || [];
      const rsVols = roadVols.concat(swVols);
      for (let i = 0; i < pVols.length; i++) {
        for (let j = i + 1; j < pVols.length; j++) {
          if (obbOverlaps2D(pVols[i].obb, pVols[j].obb, 0)) parcelOverlaps++;
        }
        for (let j = 0; j < rsVols.length; j++) {
          if (obbOverlaps2D(pVols[i].obb, rsVols[j].obb, 0)) {
            parcelRoadOverlaps++;
            break;
          }
        }
      }

      // 4. Building vs Building & Building vs Road/Sidewalk
      let buildingOverlaps = 0;
      let buildingRoadOverlaps = 0;
      const bVols = this.spatial.byLayer.get('building') || [];
      for (let i = 0; i < bVols.length; i++) {
        for (let j = i + 1; j < bVols.length; j++) {
          if (obbOverlaps2D(bVols[i].obb, bVols[j].obb, 0)) buildingOverlaps++;
        }
        for (let j = 0; j < rsVols.length; j++) {
          if (obbOverlaps2D(bVols[i].obb, rsVols[j].obb, 0)) {
            buildingRoadOverlaps++;
            break;
          }
        }
      }

      // 5. Strict frontage alignment & setback buffer audit on every parcel
      let frontageAlignmentViolations = 0;
      let setbackViolations = 0;
      for (let i = 0; i < this.parcels.length; i++) {
        const p = this.parcels[i];
        const r = p.frontageRoad;
        if (r) {
          const dotZ = Math.abs(Math.sin(p.ry) * r.ux + Math.cos(p.ry) * r.uz);
          if (dotZ < 0.999) frontageAlignmentViolations++;
        }
        const b = p.building;
        const sb = p.setbacks;
        const zs = ZONE_SPECS[p.zone];
        if (!b || !sb || !zs) {
          setbackViolations++;
        } else {
          // Verify all 4 building corners lie strictly inside parcel lotOBB with required setback buffer
          const corners = obbCorners(p.buildableOBB, 0);
          let insideAll = true;
          for (let c = 0; c < 4; c++) {
            if (!pointInOBB(corners[c][0], corners[c][1], p.lotOBB, 0.01)) {
              insideAll = false;
              break;
            }
          }
          const depthMargin = p.lotDepth - b.w;
          const widthMargin = p.lotFrontage - b.d;
          if (!insideAll ||
              sb.front < zs.frontSetback - 0.01 ||
              sb.side < zs.sideSetback - 0.01 ||
              sb.rear < zs.rearSetback - 0.01 ||
              depthMargin < (sb.front + sb.rear - 0.05) ||
              widthMargin < (2 * sb.side - 0.05)) {
            setbackViolations++;
          }
        }
      }

      // 6. Prop collision audit
      let propBuildingOverlaps = 0;
      let propPropOverlaps = 0;
      let sidewalkPropRoadOverlaps = 0;
      const prVols = this.spatial.byLayer.get('prop') || [];
      for (let i = 0; i < prVols.length; i++) {
        const pr = prVols[i];
        for (let j = 0; j < bVols.length; j++) {
          if (obbOverlaps3D(pr.obb, bVols[j].obb, 0)) { propBuildingOverlaps++; break; }
        }
        if (pr.surface === 'sidewalk') {
          for (let j = 0; j < roadVols.length; j++) {
            if (obbOverlaps2D(pr.obb, roadVols[j].obb, 0)) { sidewalkPropRoadOverlaps++; break; }
          }
        }
        for (let j = i + 1; j < prVols.length; j++) {
          if (obbOverlaps3D(pr.obb, prVols[j].obb, 0)) propPropOverlaps++;
        }
      }

      // Zone distribution summary
      const zoneCounts = {};
      for (const p of this.parcels) {
        zoneCounts[p.zone] = (zoneCounts[p.zone] || 0) + 1;
      }

      return {
        stagesCompleted: this.stagesCompleted.slice(),
        roadsCount: this.roads.length,
        intersectionsCount: this.intersections.length,
        roadSegmentsCount: this.roadSegments.length,
        sidewalkSpansCount: this.sidewalkSpans.length,
        plazasCount: this.plazas.length,
        blocksCount: this.blocks.length,
        parcelsCount: this.parcels.length,
        rejectedParcelsCount: this.rejectedParcels.length,
        propAnchorsCount: this.propAnchors.length,
        rejectedPropsCount: this.rejectedProps.length,
        zoneCounts,
        roadMeshOverlaps,
        sidewalkRoadOverlaps,
        parcelOverlaps,
        parcelRoadOverlaps,
        buildingOverlaps,
        buildingRoadOverlaps,
        frontageAlignmentViolations,
        setbackViolations,
        propBuildingOverlaps,
        propPropOverlaps,
        sidewalkPropRoadOverlaps,
        clean: roadMeshOverlaps === 0 &&
               sidewalkRoadOverlaps === 0 &&
               parcelOverlaps === 0 &&
               parcelRoadOverlaps === 0 &&
               buildingOverlaps === 0 &&
               buildingRoadOverlaps === 0 &&
               frontageAlignmentViolations === 0 &&
               setbackViolations === 0 &&
               propBuildingOverlaps === 0 &&
               propPropOverlaps === 0 &&
               sidewalkPropRoadOverlaps === 0,
      };
    },

    wipe() {
      this.stagesCompleted = [];
      this.executed = false;
      this.terrain = null;
      this.zoning = null;
      this.circulation = null;
      this.plazas = [];
      this.blocks = [];
      this.roads = [];
      this.intersections = [];
      this.roadSegments = [];
      this.sidewalkSpans = [];
      this.parcels = [];
      this.rejectedParcels = [];
      this.propAnchors = [];
      this.rejectedProps = [];
      this.spatial.clear();
    },
  };

  global.MASTER_PLANNER = MASTER_PLANNER;
  if (typeof globalThis !== 'undefined') globalThis.MASTER_PLANNER = MASTER_PLANNER;
})(typeof window !== 'undefined' ? window : globalThis);

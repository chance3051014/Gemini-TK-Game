// ============================================================
// south_river.js — Additive Pass 1: Scenic south river widening
// into an eastern/southeastern lake basin, walkable concrete-and-
// steel/timber bridge on x = 0, seamless spine & south outskirts
// road extensions, Cannon.js static colliders, lightweight
// animated water, and instanced shoreline rocks, reeds & trees.
// ============================================================

(function (global) {
  'use strict';

  const SOUTH_SHIFT_Z = (typeof global.SOUTH_SHIFT_Z === 'number') ? global.SOUTH_SHIFT_Z : 350.0;

  const SOUTH_RIVER_CFG = {
    shiftZ: SOUTH_SHIFT_Z,
    waterY: -1.70,
    bedDepthRiver: -4.55,
    bedDepthLake: -5.05,
    // Carve starts strictly south of z = 684 (+350m shift) so the 486m 4-band transition
    // (z = 210..696) and brutalist city (z <= 210) sit on solid planar ground.
    carveMinZ: 684.0,
    carveMaxZ: 872.0,
    // City spine ends at z = 210.0 (maxLotZ = 210.61) — brutalist city stays anchored at z <= 210
    spineEndZ: 210.0,
    townZ0: 210.0,
    townZ1: 696.0,
    northApproachZ0: 210.0,
    northApproachZ1: 696.0,
    bridgeApproachZ0: 680.0, // smooth 16m ramp from town datum up to north bridge abutment
    bridgeApproachZ1: 696.0,
    bridgeZ0: 696.0,
    bridgeZ1: 750.0,
    bridgeLen: 54.0,
    bridgeRoadHW: 5.8,       // 11.6m roadway
    bridgeWalkW: 2.6,        // 2.6m raised sidewalk each side
    bridgeTotalHW: 8.4,      // 16.8m walkable width (railings at ±8.55)
    bridgeRailingX: 8.55,
    bridgeBaseY: 0.08,
    bridgeArchRise: 0.88,    // peak roadway y = 0.96m at mid-span z = 723.0
    bridgeWalkLift: 0.18,    // sidewalk height above roadway
    southApproachZ0: 750.0,
    southApproachZ1: 808.0,
    southApproachRoadHWStart: 5.8,
    southApproachRoadHWEnd: 4.8,
    // River-town Main Street extents (Band 1 core, shifted +350m to z = 664.0)
    mainStreetX0: -148.0,
    mainStreetX1: 148.0,
    mainStreetBaseZ: 664.0,
    mainStreetRoadHW: 5.4,
    mainStreetWalkW: 2.4,
    mainStreetCoreX0: -88.0,
    mainStreetCoreX1: 94.0,
    // Shifted river & lake world extents (+350m south)
    riverX0: -265.0,
    riverX1: 240.0,
    riverWaterZAtBridge0: 701.0,
    riverWaterZAtBridge1: 745.0,
    lakeCenterX: 166.0,
    lakeCenterZ: 776.0,
    lakeRx: 108.0,
    lakeRz: 60.0,
    coveCenterX: 96.0,
    coveCenterZ: 752.0,
    coveRx: 42.0,
    coveRz: 28.0,
    // 4-Band transition Z intervals (total 486m from city z=210 to bridge z=696)
    bands: {
      band4: { z0: 210.0, z1: 315.0, label: 'Outer Mid-Rise Ring (3-5F)' },
      band3: { z0: 315.0, z1: 415.0, label: 'Utility & Auto Edge (1-3F)' },
      band2: { z0: 415.0, z1: 540.0, label: 'Commercial Strip & Greenbelt Gap (1-2F)' },
      band1: { z0: 540.0, z1: 696.0, label: 'River Town Core (1-2F, Quiet)' },
    },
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

  // Smooth meandering east-west river centerline; exactly z = 723.0 at x = 0 (+350m shift).
  function southRiverCenterZ(x) {
    return 723.0 + 6.5 * Math.sin(x * 0.015) + 3.0 * Math.sin(x * 0.036);
  }

  // Smooth river-town Main Street centerline echoing the river bend; z = 664.0 at x = 0.
  function townMainStreetZ(x) {
    return 664.0 + 4.2 * Math.sin(x * 0.016) + 1.6 * Math.sin(x * 0.034);
  }
  function townMainStreetSlope(x) {
    return 4.2 * 0.016 * Math.cos(x * 0.016) + 1.6 * 0.034 * Math.cos(x * 0.034);
  }

  // 4-Band North-South Avenue connecting city spine (x = 0, z = 210) straight through
  // Bands 4, 3, and 2 (z = 210..556, unobstructed skyline sightline), then sweeping gently
  // west across Band 1 into Main Street (x = -22, z ≈ 661.5).
  function townConnectorX(z) {
    if (z <= 556.0) return 0.0;
    if (z >= 655.0) return -22.0;
    return -22.0 * _ss(556.0, 655.0, z);
  }
  function townConnectorRoadHW(z) {
    // Band 4 (z=210..315): wide marked multi-lane avenue easing from 7.0m -> 6.0m -> 5.6m
    if (z <= 315.0) return 6.2 + 0.8 * (1.0 - _ss(210.0, 315.0, z));
    return 5.6 + 0.6 * (1.0 - _ss(315.0, 420.0, z));
  }
  function townConnectorWalkOuter(z) {
    if (z <= 315.0) return 9.0 + 1.04 * (1.0 - _ss(210.0, 315.0, z));
    return 8.1 + 0.9 * (1.0 - _ss(315.0, 420.0, z));
  }

  // Sample a smooth Catmull-Rom polyline for secondary angled town side lanes
  function _sampleCatmull2D(ctrl, stepsPerSeg) {
    const out = [];
    const n = ctrl.length;
    for (let i = 0; i < n - 1; i++) {
      const p0 = ctrl[Math.max(0, i - 1)];
      const p1 = ctrl[i];
      const p2 = ctrl[i + 1];
      const p3 = ctrl[Math.min(n - 1, i + 2)];
      const steps = stepsPerSeg || 6;
      const start = i === 0 ? 0 : 1;
      for (let s = start; s <= steps; s++) {
        const t = s / steps;
        const t2 = t * t, t3 = t2 * t;
        const x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
        const z = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
        out.push([x, z]);
      }
    }
    return out;
  }

  // Secondary angled Band 1 town lanes (exact +350 m shifted) + Band 1-4 cross-roads & patrol loops
  const _EAST_LANE_MAIN_X = 38.0;
  const _EAST_LANE_CONN_Z = 602.0;
  const _EAST_LANE_CTRL = [
    [_EAST_LANE_MAIN_X, townMainStreetZ(_EAST_LANE_MAIN_X) - SOUTH_RIVER_CFG.mainStreetRoadHW + 0.55],
    [42.2, 648.0],
    [46.5, 622.0],
    [43.0, 605.0],
    [22.0, 602.5],
    [townConnectorX(_EAST_LANE_CONN_Z) + townConnectorRoadHW(_EAST_LANE_CONN_Z) - 0.55, _EAST_LANE_CONN_Z],
  ];
  const _EAST_LANE_PTS = _sampleCatmull2D(_EAST_LANE_CTRL, 6);

  const _WEST_LANE_MAIN_X = -62.0;
  const _WEST_LANE_CONN_Z = 610.0;
  const _WEST_LANE_CTRL = [
    [_WEST_LANE_MAIN_X, townMainStreetZ(_WEST_LANE_MAIN_X) - SOUTH_RIVER_CFG.mainStreetRoadHW + 0.55],
    [-60.2, 638.0],
    [-56.5, 616.0],
    [-46.0, 609.5],
    [-28.0, 609.8],
    [townConnectorX(_WEST_LANE_CONN_Z) - townConnectorRoadHW(_WEST_LANE_CONN_Z) + 0.55, _WEST_LANE_CONN_Z],
  ];
  const _WEST_LANE_PTS = _sampleCatmull2D(_WEST_LANE_CTRL, 6);

  const _TOWN_SECONDARY_LANES = [
    { id: 'lane_east_mill',    name: 'East Mill Lane',            roadHW: 3.8, vergeW: 1.6, pts: _EAST_LANE_PTS },
    { id: 'lane_west_creek',   name: 'West Creek Lane',           roadHW: 3.6, vergeW: 1.5, pts: _WEST_LANE_PTS },
    // Band 1 quiet north residential lane (z = 568)
    { id: 'lane_town_north',   name: 'North Pine Residential Ln', roadHW: 3.6, vergeW: 1.5, pts: [[-86, 568], [0, 568], [86, 568]] },
    // Band 2 Commercial Strip & Greenbelt cross-roads (z = 516, z = 424)
    { id: 'band2_south_cross', name: 'Greenbelt South Ave',       roadHW: 4.6, vergeW: 1.8, pts: [[-98, 516], [0, 516], [98, 516]] },
    { id: 'band23_cross',      name: 'Mid-Strip Cross Rd',        roadHW: 4.6, vergeW: 1.8, pts: [[-104, 424], [0, 424], [104, 424]] },
    // Band 3 Utility & Auto cross-road (z = 326) + East/West patrol loop connectors (x = ±84, z = 326..516)
    { id: 'band3_cross',       name: 'Utility Edge Cross Rd',     roadHW: 4.6, vergeW: 1.8, pts: [[-104, 326], [0, 326], [104, 326]] },
    { id: 'band23_east_loop',  name: 'East Commercial Loop Rd',   roadHW: 4.4, vergeW: 1.6, pts: [[84, 326], [84, 424], [84, 516]] },
    { id: 'band23_west_loop',  name: 'West Utility Loop Rd',      roadHW: 4.4, vergeW: 1.6, pts: [[-84, 326], [-84, 424], [-84, 516]] },
    // Band 4 Outer Mid-Rise Ring wide cross-street (z = 264)
    { id: 'band4_cross',       name: 'Outer Ring Cross Ave',      roadHW: 5.2, vergeW: 2.4, sidewalk: true, pts: [[-110, 264], [0, 264], [110, 264]] },
  ];

  // Authoritative river-town + 4-band transition road polylines exposed for minimap & Town Pass 2
  const SOUTH_RIVER_TOWN_ROADS = (() => {
    const mainPts = [];
    for (let x = SOUTH_RIVER_CFG.mainStreetX0; x <= SOUTH_RIVER_CFG.mainStreetX1; x += 8) {
      mainPts.push([x, townMainStreetZ(x)]);
    }
    const connPts = [];
    for (let z = 210; z <= 660; z += 10) connPts.push([townConnectorX(z), z]);
    connPts.push([-22.0, townMainStreetZ(-22.0)]);
    return [
      { id: 'town_main_street',    name: 'River-Town Main Street', w: 10.8, pts: mainPts },
      { id: 'town_north_connector',name: '4-Band Valley Avenue',   w: 12.0, pts: connPts },
      { id: 'town_bridge_stem',    name: 'Bridge Gateway & Span',  w: 11.6, pts: [[0, 664.0], [0, 696.0], [0, 750.0], [0, 808.0]] },
      ..._TOWN_SECONDARY_LANES.map(ln => ({ id: ln.id, name: ln.name, w: ln.roadHW * 2, pts: ln.pts })),
    ];
  })();

  // Band 4 (z = 210..315, 3-5F) brick walk-ups & corner apartments fed straight into
  // STRUCTURAL_ASSEMBLIES so Band 4 shares full modular chunk demolition & Lv 21 gate with the city!
  const SOUTH_RIVER_BAND4_BUILDINGS = [
    { id: 'B4-NW1', x: -28, z: 238, w: 22, d: 18, ry: 0, floors: 5, groundHeight: 4.2, floorHeight: 3.3, h: 17.4, style: 'brick_loft',       band: 4, destructionTier: 'destructible', frontSignX:  1, streetDir: 'east' },
    { id: 'B4-NE1', x:  28, z: 238, w: 22, d: 18, ry: 0, floors: 5, groundHeight: 4.2, floorHeight: 3.3, h: 17.4, style: 'brick_loft',       band: 4, destructionTier: 'destructible', frontSignX: -1, streetDir: 'west' },
    { id: 'B4-NW2', x: -64, z: 238, w: 22, d: 16, ry: 0, floors: 4, groundHeight: 3.9, floorHeight: 3.2, h: 13.5, style: 'urban_brownstone', band: 4, destructionTier: 'destructible', frontSignX:  1, streetDir: 'south' },
    { id: 'B4-NE2', x:  64, z: 238, w: 22, d: 16, ry: 0, floors: 4, groundHeight: 3.9, floorHeight: 3.2, h: 13.5, style: 'urban_brownstone', band: 4, destructionTier: 'destructible', frontSignX: -1, streetDir: 'south' },
    { id: 'B4-SW1', x: -28, z: 292, w: 22, d: 18, ry: 0, floors: 4, groundHeight: 4.0, floorHeight: 3.2, h: 13.6, style: 'urban_brownstone', band: 4, destructionTier: 'destructible', frontSignX:  1, streetDir: 'east' },
    { id: 'B4-SE1', x:  28, z: 292, w: 22, d: 18, ry: 0, floors: 4, groundHeight: 4.0, floorHeight: 3.2, h: 13.6, style: 'brick_loft',       band: 4, destructionTier: 'destructible', frontSignX: -1, streetDir: 'west' },
    { id: 'B4-SW2', x: -64, z: 292, w: 20, d: 16, ry: 0, floors: 3, groundHeight: 3.8, floorHeight: 3.2, h: 10.2, style: 'urban_brownstone', band: 4, destructionTier: 'destructible', frontSignX:  1, streetDir: 'north' },
    { id: 'B4-SE2', x:  64, z: 292, w: 20, d: 16, ry: 0, floors: 3, groundHeight: 3.8, floorHeight: 3.2, h: 10.2, style: 'urban_brownstone', band: 4, destructionTier: 'destructible', frontSignX: -1, streetDir: 'north' },
  ];

  // Authoritative 4-Band Transition Parcels (Bands 1–3 built in south_town.js; Band 4 above in StructuralAssemblies).
  // Every parcel is tagged with `band` (1..4) and `destructionTier` ('destructible' | 'story_protected').
  // Only story-essential landmarks (RF-01 near Neighbor/spawn, TM-01 Valley Diner anchor) hold 'story_protected'.
  const SOUTH_RIVER_TOWN_PARCELS = [
    // =========================================================================
    // BAND 1: RIVER TOWN CORE (z ~ 540..696, 1-2F, quiet — zero patrols)
    // =========================================================================
    {
      id: 'RF-01', name: 'West Bridgehead River Shop Lot', zone: 'riverfront', band: 1, destructionTier: 'story_protected',
      x: -34.0, z: 679.5, width: 24.0, depth: 14.0, rotY: 0.08, frontDir: 'north',
      surface: 'yard_gravel', parkingCutout: { side: 'north', w: 12.0, d: 3.6, surface: 'gravel' },
      alleyGap: 'west_8m_green', notes: 'Story-anchor riverfront corner shop (intact shell + full surface havoc)',
    },
    {
      id: 'RF-02', name: 'West Creekside Yard & Homestead Lot', zone: 'riverfront', band: 1, destructionTier: 'destructible',
      x: -66.0, z: 676.5, width: 24.0, depth: 15.0, rotY: 0.05, frontDir: 'north',
      surface: 'yard_turf', parkingCutout: { side: 'north', w: 10.0, d: 3.4, surface: 'gravel' },
      alleyGap: 'east_8m_green', notes: 'Deep riverfront residential/craft yard with collapsible porch supports',
    },
    {
      id: 'RF-03', name: 'East Bridgehead Overlook Shop Lot', zone: 'riverfront', band: 1, destructionTier: 'destructible',
      x: 28.0, z: 682.0, width: 22.0, depth: 10.0, rotY: -0.07, frontDir: 'north',
      surface: 'yard_gravel', parkingCutout: { side: 'north', w: 11.0, d: 2.2, surface: 'gravel' },
      alleyGap: 'east_9m_grove', notes: 'Cedar cottage overlooking river widening into eastern lake',
    },
    {
      id: 'RF-04', name: 'East Lakeside Boathouse Yard Lot', zone: 'riverfront', band: 1, destructionTier: 'destructible',
      x: 60.0, z: 683.2, width: 24.0, depth: 9.5, rotY: -0.04, frontDir: 'north',
      surface: 'yard_turf', parkingCutout: { side: 'north', w: 10.0, d: 1.8, surface: 'gravel' },
      alleyGap: 'west_9m_grove', notes: 'Lakeside cabin & timber workshop facing eastern lake shore',
    },
    {
      id: 'TM-01', name: 'Central T-Junction Anchor Storefront', zone: 'town_middle', band: 1, destructionTier: 'story_protected',
      x: 2.0, z: 643.0, width: 16.0, depth: 15.0, rotY: -0.05, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 14.0, d: 5.8, surface: 'asphalt', stalls: 4 },
      alleyGap: 'east_4.0m_alley', notes: 'Story-anchor Valley Diner terminating bridge sightline (intact shell + full surface havoc)',
    },
    {
      id: 'TM-02', name: 'East-Central Staggered Shop Pad', zone: 'town_middle', band: 1, destructionTier: 'destructible',
      x: 21.5, z: 646.5, width: 15.0, depth: 14.0, rotY: -0.07, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 12.5, d: 5.0, surface: 'gravel', stalls: 3 },
      alleyGap: 'west_4.0m_alley', notes: '2-story Pine St. Market across 4m service alley',
    },
    {
      id: 'TM-03', name: 'East Mill Corner Storefront Pad', zone: 'town_middle', band: 1, destructionTier: 'destructible',
      x: 61.0, z: 648.5, width: 17.5, depth: 15.0, rotY: -0.03, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 14.0, d: 4.8, surface: 'asphalt', stalls: 4 },
      alleyGap: 'east_7.0m_alley', notes: 'Corner laundromat lot east of East Mill Lane',
    },
    {
      id: 'TM-04', name: 'East Main General Store / Hardware Pad', zone: 'town_middle', band: 1, destructionTier: 'destructible',
      x: 85.5, z: 646.0, width: 17.0, depth: 16.0, rotY: 0.02, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 14.5, d: 6.0, surface: 'gravel', stalls: 4 },
      alleyGap: 'west_7.0m_alley', notes: 'Millward Hardware with collapsible front timber canopy',
    },
    {
      id: 'TM-05', name: 'West Connector Corner Storefront Pad', zone: 'town_middle', band: 1, destructionTier: 'destructible',
      x: -42.5, z: 641.5, width: 16.0, depth: 15.0, rotY: 0.08, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 13.0, d: 4.0, surface: 'asphalt', stalls: 3 },
      alleyGap: 'west_4.2m_lane_buffer', notes: 'West Main Post & Civic Office',
    },
    {
      id: 'TM-06', name: 'West Creek Walk-Up / Cafe Pad', zone: 'town_middle', band: 1, destructionTier: 'destructible',
      x: -80.0, z: 641.0, width: 18.0, depth: 15.0, rotY: 0.03, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 15.0, d: 4.0, surface: 'gravel', stalls: 4 },
      alleyGap: 'east_6.1m_lane_buffer', notes: 'Western town-edge cafe & walk-up apartments',
    },
    // Extra Band 1 side homes, yards & small shops filling out z ~ 540..605
    {
      id: 'B1-01', name: 'North Pine West Cottage', zone: 'town_residential', band: 1, destructionTier: 'destructible',
      x: -44.0, z: 584.0, width: 20.0, depth: 15.0, rotY: 0.0, frontDir: 'north',
      surface: 'yard_turf', parkingCutout: { side: 'north', w: 6.5, d: 4.0, surface: 'gravel' },
      notes: '1F clapboard cottage with timber porch & fenced garden facing North Pine Ln',
    },
    {
      id: 'B1-02', name: 'Valley Feed & Seed Side Shop', zone: 'town_residential', band: 1, destructionTier: 'destructible',
      x: 42.0, z: 584.0, width: 20.0, depth: 15.0, rotY: 0.0, frontDir: 'north',
      surface: 'yard_gravel', parkingCutout: { side: 'north', w: 11.0, d: 4.0, surface: 'gravel', stalls: 3 },
      notes: '1.5F neighborhood feed shop with support-collapsible loading awning',
    },
    {
      id: 'B1-03', name: 'North Pine Two-Story Clapboard House', zone: 'town_residential', band: 1, destructionTier: 'destructible',
      x: -38.0, z: 551.0, width: 19.0, depth: 15.0, rotY: 0.0, frontDir: 'south',
      surface: 'yard_turf', parkingCutout: { side: 'south', w: 6.5, d: 4.0, surface: 'gravel' },
      notes: '2F quiet river-town home with porch supports and yard shed',
    },
    {
      id: 'B1-04', name: 'East Lane Timber Cottage & Carport', zone: 'town_residential', band: 1, destructionTier: 'destructible',
      x: 38.0, z: 551.0, width: 20.0, depth: 15.0, rotY: 0.0, frontDir: 'south',
      surface: 'yard_turf', parkingCutout: { side: 'south', w: 7.5, d: 4.0, surface: 'gravel' },
      notes: '1F cottage + support-collapsible side carport facing North Pine Ln',
    },

    // =========================================================================
    // BAND 2: COMMERCIAL STRIP & GREENBELT GAP (z ~ 415..540, 1-2F, wide open)
    // =========================================================================
    {
      id: 'B2-GAS1', name: 'Valley Fuel Gas Station & Canopy', zone: 'commercial_strip', band: 2, destructionTier: 'destructible',
      x: 38.0, z: 468.0, width: 34.0, depth: 28.0, rotY: -Math.PI * 0.5, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 22.0, d: 6.0, surface: 'asphalt', stalls: 5 },
      notes: 'Gas station + 4-leg collapsible canopy + explosive pumps + convenience shop',
    },
    {
      id: 'B2-STRIP', name: 'Pine Valley Small Strip Plaza', zone: 'commercial_strip', band: 2, destructionTier: 'destructible',
      x: -40.0, z: 476.0, width: 32.0, depth: 20.0, rotY: Math.PI * 0.5, frontDir: 'south',
      surface: 'concrete', parkingCutout: { side: 'south', w: 24.0, d: 6.5, surface: 'asphalt', stalls: 6 },
      notes: '3-unit 1F strip plaza with breakable glass, bolted signs, and collapsible walkway canopy',
    },
    {
      id: 'B2-PARK-W', name: 'West Greenbelt Open Park & Pavilion', zone: 'greenbelt_park', band: 2, destructionTier: 'destructible',
      x: -42.0, z: 444.0, width: 36.0, depth: 22.0, rotY: 0.0, frontDir: 'south',
      surface: 'yard_turf', notes: 'Open park lawn preserving clear north sightline to brutalist city skyline + timber pergola',
    },
    {
      id: 'B2-PARK-E', name: 'East Greenbelt Lawn & Picnic Pocket', zone: 'greenbelt_park', band: 2, destructionTier: 'destructible',
      x: 42.0, z: 498.0, width: 34.0, depth: 18.0, rotY: 0.0, frontDir: 'south',
      surface: 'yard_turf', notes: 'Open greenbelt breathing space with benches, low brick wall, and breakable pines',
    },

    // =========================================================================
    // BAND 3: UTILITY & AUTO EDGE (z ~ 315..415, 1-3F, light patrolling cars only)
    // =========================================================================
    {
      id: 'B3-AUTO', name: 'Northside Auto Repair & Fuel Apron', zone: 'utility_auto', band: 3, destructionTier: 'destructible',
      x: -40.0, z: 386.0, width: 34.0, depth: 26.0, rotY: Math.PI * 0.5, frontDir: 'south',
      surface: 'industrial_concrete', parkingCutout: { side: 'south', w: 22.0, d: 6.0, surface: 'asphalt', stalls: 4 },
      notes: 'Second gas/auto repair shop with 2 service bays, collapsible canopy, explosive pumps, low walls',
    },
    {
      id: 'CF-03', name: 'Grid Substation 04 & Utility Yard', zone: 'city_fringe', band: 3, destructionTier: 'destructible',
      x: 42.0, z: 388.0, width: 26.0, depth: 22.0, rotY: -Math.PI * 0.5, frontDir: 'south',
      surface: 'industrial_gravel', parkingCutout: { side: 'south', w: 16.0, d: 5.2, surface: 'gravel', stalls: 3 },
      notes: 'Electrical substation yard + collapsible busbar gantry + storage depot + stealth fences',
    },
    {
      id: 'CF-01', name: 'East Brick Freight Warehouse 01', zone: 'city_fringe', band: 3, destructionTier: 'destructible',
      x: 42.0, z: 350.0, width: 26.0, depth: 22.0, rotY: 0.0, frontDir: 'south',
      surface: 'industrial_concrete', parkingCutout: { side: 'south', w: 18.5, d: 5.2, surface: 'asphalt', stalls: 5 },
      notes: '2-3F light brick/precast warehouse with collapsible loading canopy & low cover walls',
    },
    {
      id: 'CF-02', name: 'West Municipal Works Garage & Utility Yard', zone: 'city_fringe', band: 3, destructionTier: 'destructible',
      x: -42.0, z: 348.0, width: 30.0, depth: 24.0, rotY: 0.0, frontDir: 'south',
      surface: 'industrial_concrete', parkingCutout: { side: 'south', w: 22.0, d: 5.8, surface: 'gravel', stalls: 5 },
      notes: 'Municipal garage, brick office wing, chain-link utility yard & low stealth-cover walls',
    },
  ];

  // Smooth polynomial min (k > 0) so the river channel widens organically into the lake
  // with zero pinched corners or overlapping circle silhouettes.
  function _smin(a, b, k) {
    const h = _clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
    return b * (1 - h) + a * h - k * h * (1 - h);
  }

  // Pure O(1) terrain carve depth (<= 0). Guaranteed === 0 for z <= 684 so the
  // 4-band transition (z = 210..696) and brutalist city (z <= 210) sit on solid ground.
  function southRiverCarve(x, z) {
    if (z <= 684.0 || z >= 872.0 || x <= -320.0 || x >= 292.0) return 0;

    // 1. Narrow east-west river channel passing cleanly under the x = 0 bridge (crown z = 723),
    //    widening smoothly east of x = 32 to merge into East Lake while leaving East Forest dry.
    const cz = southRiverCenterZ(x);
    const westFade = 1.0 - _ss(215.0, 310.0, -x);
    const eastFade = 1.0 - _ss(95.0, 158.0, x);
    const widthBoost = _ss(32.0, 108.0, x) * 10.0;
    const bankHW = 23.0 + widthBoost;
    const dz = Math.abs(z - cz);
    let riverCarve = 0;
    if (dz < bankHW && westFade > 0 && eastFade > 0) {
      const bankT = 1.0 - _ss(10.5 + widthBoost * 0.42, bankHW, dz);
      riverCarve = SOUTH_RIVER_CFG.bedDepthRiver * bankT * westFade * eastFade;
    }

    // 2. Main East Lake basin strictly east of the bridge corridor (z = 696..750),
    //    centered at (166, 776) with broad dry East Forest overlook along its north shore.
    let lakeCarve = 0;
    const zNoise = z - 470.0;
    const wx = (typeof fbm === 'function')
      ? (fbm(x * 0.011 + 3.1, zNoise * 0.011 - 5.7, 2) - 0.5) * 16.0
      : 5.5 * Math.sin(zNoise * 0.022 + 0.4);
    const wz = (typeof fbm === 'function')
      ? (fbm(x * 0.012 - 7.3, zNoise * 0.012 + 2.9, 2) - 0.5) * 12.0
      : 4.5 * Math.sin(x * 0.019 - 0.6);
    const rx0 = (x + wx) - SOUTH_RIVER_CFG.lakeCenterX;
    const rz0 = (z + wz) - SOUTH_RIVER_CFG.lakeCenterZ;
    const cA = 0.9960, sA = -0.0890;
    const ex = (rx0 * cA - rz0 * sA) / SOUTH_RIVER_CFG.lakeRx;
    const ez = (rx0 * sA + rz0 * cA) / SOUTH_RIVER_CFG.lakeRz;
    const d = Math.sqrt(ex * ex + ez * ez);
    if (d < 1.0) {
      const t = 1.0 - _ss(0.38, 1.0, d);
      lakeCarve = SOUTH_RIVER_CFG.bedDepthLake * t;
    }

    // Avoid _smin(0, 0, k) creating a spurious shallow depression across dry land
    if (riverCarve >= 0 && lakeCarve >= 0) return 0;
    const combined = (riverCarve < 0 && lakeCarve < 0)
      ? Math.min(0, _smin(riverCarve, lakeCarve, 1.25))
      : Math.min(riverCarve, lakeCarve);
    if (combined >= 0) return 0;

    // Hard north safety apron so river-town edge (z <= 684) stays strictly y = 0
    const northGuard = _ss(684.0, 694.0, z);
    const ripple = (typeof fbm === 'function')
      ? (fbm(x * 0.035 + 11.2, zNoise * 0.035 - 7.4, 2) - 0.5) * 0.24 * _ss(0, 1.4, -combined)
      : 0;
    return Math.min(0, (combined + ripple) * northGuard);
  }

  // Exact bridge roadway elevation at z in [bridgeZ0, bridgeZ1]
  function southRiverBridgeRoadY(z) {
    const u = _clamp((z - SOUTH_RIVER_CFG.bridgeZ0) / SOUTH_RIVER_CFG.bridgeLen, 0, 1);
    const arch = Math.pow(Math.sin(Math.PI * u), 1.25);
    return SOUTH_RIVER_CFG.bridgeBaseY + SOUTH_RIVER_CFG.bridgeArchRise * arch;
  }

  // Fast squared-distance from (x, z) to a 2D polyline
  function _distToPolyline(x, z, pts) {
    let best2 = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], az = pts[i][1];
      const bx = pts[i + 1][0], bz = pts[i + 1][1];
      const dx = bx - ax, dz = bz - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-6 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const px = ax + t * dx - x, pz = az + t * dz - z;
      const d2 = px * px + pz * pz;
      if (d2 < best2) best2 = d2;
    }
    return Math.sqrt(best2);
  }

  // Unified walkable surface elevation for bridge, south approach, and river-town roads.
  // Returns a finite number when (x, z) lies on any bridge/town roadway or sidewalk, else null.
  function southRiverSurfaceY(x, z) {
    const cfg = SOUTH_RIVER_CFG;
    if (z <= cfg.spineEndZ || z > cfg.southApproachZ1 || x < cfg.mainStreetX0 - 12.0 || x > 248.0) return null;

    // 1. Bridge deck (z = 346..400, roadway + raised sidewalks)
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
      if (x >= 146.0 && typeof eastForestTrailSurfaceY === 'function') {
        return eastForestTrailSurfaceY(x, z);
      }
      return null;
    }

    // 2. South outskirts approach (z = 400..458)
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

    // 3. River-Town Road Network (z = 210..346) — asphalt always takes priority over
    //    sidewalk at intersections so junctions stay flush and walkable.
    const edge0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y  !== undefined) ? MASTER_PLANNER.MP_ROAD_EDGE_Y  : 0.046;
    const crown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined) ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;
    const walk0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_WALK_TOP_Y   !== undefined) ? MASTER_PLANNER.MP_WALK_TOP_Y   : 0.190;
    let bestRoadY = null;
    let bestWalkY = null;

    // 3a. Bridge Gateway Stem (x = 0, z = 664..696): flat town datum 664..680, smooth ramp 680..696
    if (z >= 664.0 && z < cfg.bridgeZ0) {
      const ax = Math.abs(x);
      const rampT = _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);
      const roadHW = 5.6 + (cfg.bridgeRoadHW - 5.6) * rampT;
      const walkOuter = 8.2 + (cfg.bridgeTotalHW - 8.2) * rampT;
      if (ax <= walkOuter) {
        const eY = edge0 + (cfg.bridgeBaseY - edge0) * rampT;
        const cY = crown0 + (cfg.bridgeBaseY + 0.035 - crown0) * rampT;
        const wY = walk0 + (cfg.bridgeBaseY + cfg.bridgeWalkLift - walk0) * rampT;
        if (ax <= roadHW) {
          const u = ax / roadHW;
          const juncFlat = _ss(669.4, 672.5, z);
          bestRoadY = eY + (cY - eY) * (1 - u * u) * juncFlat;
        } else if (z >= 671.6) {
          bestWalkY = wY;
        }
      }
    }

    // 3b. River-Town Main Street (x = -148..+148) + east curved aprons & forest trail
    if (x >= cfg.mainStreetX0 && x <= cfg.mainStreetX1) {
      const mz = townMainStreetZ(x);
      const dz = Math.abs(z - mz);
      const inCore = x >= cfg.mainStreetCoreX0 && x <= cfg.mainStreetCoreX1;
      const inEastSwApron = x > cfg.mainStreetCoreX1 && x <= cfg.mainStreetCoreX1 + 6.5;
      const roadHW = cfg.mainStreetRoadHW;
      const outerHW = roadHW + (inCore ? cfg.mainStreetWalkW : 2.2);
      if (dz <= outerHW) {
        if (dz <= roadHW) {
          const u = dz / roadHW;
          const ry = edge0 + (crown0 - edge0) * (1 - u * u);
          if (bestRoadY === null || ry > bestRoadY) bestRoadY = ry;
        } else if (inCore) {
          if (bestWalkY === null || walk0 > bestWalkY) bestWalkY = walk0;
        } else if (inEastSwApron) {
          const apT = _ss(cfg.mainStreetCoreX1, cfg.mainStreetCoreX1 + 6.5, x);
          const shT = (dz - roadHW) / 2.2;
          const sy = walk0 * (1 - apT) + (edge0 * (1 - shT) + 0.015 * shT) * apT;
          if (bestWalkY === null || sy > bestWalkY) bestWalkY = sy;
        } else {
          const shT = (dz - roadHW) / 2.2;
          const sy = edge0 * (1 - shT) + 0.015 * shT;
          if (bestWalkY === null || sy > bestWalkY) bestWalkY = sy;
        }
      }
    } else if (x > cfg.mainStreetX1 && x <= 160.0) {
      // Rounded east street-end curb/gravel apron tapering smoothly into the forest trail
      const ez = townMainStreetZ(cfg.mainStreetX1);
      const dx = x - cfg.mainStreetX1;
      const dz = Math.abs(z - (ez - dx * 0.075));
      const t = _ss(0, 12.0, dx);
      const hw = cfg.mainStreetRoadHW * (1 - t * 0.52) + 2.2 * (1 - t);
      if (dz <= hw) {
        const gy = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
        const u = dz / Math.max(0.5, hw);
        const lift = (edge0 * (1 - t) + 0.024 * t) * (1 - u * u * 0.65);
        const ry = gy + lift;
        if (bestRoadY === null || ry > bestRoadY) bestRoadY = ry;
      }
    }
    if (x >= 146.0 && typeof eastForestTrailSurfaceY === 'function') {
      const ty = eastForestTrailSurfaceY(x, z);
      if (ty !== null && (bestRoadY === null || ty > bestRoadY)) bestRoadY = ty;
    }

    // 3c. 4-Band North-South Connector Avenue (z = 210..662)
    if (z > cfg.spineEndZ && z <= 662.0) {
      const cx = townConnectorX(z);
      const dx = Math.abs(x - cx);
      const roadHW = townConnectorRoadHW(z);
      const walkOuter = townConnectorWalkOuter(z);
      if (dx <= walkOuter) {
        if (dx <= roadHW) {
          const u = dx / roadHW;
          const juncFlat = 1.0 - _ss(653.0, 656.1, z);
          const ry = edge0 + (crown0 - edge0) * (1 - u * u) * juncFlat;
          if (bestRoadY === null || ry > bestRoadY) bestRoadY = ry;
        } else if (z <= 654.0) {
          if (bestWalkY === null || walk0 > bestWalkY) bestWalkY = walk0;
        }
      }
    }

    // 3d. Secondary Town Lanes & Band 1-4 Cross-Roads / Patrol Loops
    if (bestRoadY === null && z >= 254.0 && z <= 672.0) {
      for (let i = 0; i < _TOWN_SECONDARY_LANES.length; i++) {
        const ln = _TOWN_SECONDARY_LANES[i];
        const dist = _distToPolyline(x, z, ln.pts);
        if (dist <= ln.roadHW) {
          const u = dist / ln.roadHW;
          const ry = edge0 + (crown0 - edge0) * 0.75 * (1 - u * u);
          if (bestRoadY === null || ry > bestRoadY) bestRoadY = ry;
        } else if (dist <= ln.roadHW + ln.vergeW) {
          if (ln.sidewalk) {
            if (bestWalkY === null || walk0 > bestWalkY) bestWalkY = walk0;
          } else {
            const vt = (dist - ln.roadHW) / ln.vergeW;
            const vy = edge0 * (1 - vt) + 0.015 * vt;
            if (bestWalkY === null || vy > bestWalkY) bestWalkY = vy;
          }
        }
      }
    }

    if (typeof bandFillSurfaceY === 'function') {
      const bfy = bandFillSurfaceY(x, z);
      if (bfy !== null && (bestRoadY === null || bfy > bestRoadY)) bestRoadY = bfy;
    }

    return bestRoadY !== null ? bestRoadY : bestWalkY;
  }

  // Expose pure math helpers & 4-Band Transition contracts immediately so noise.js / world.js / StructuralAssemblies can read them
  global.SOUTH_RIVER_CFG = SOUTH_RIVER_CFG;
  global.SOUTH_RIVER_TOWN_ROADS = SOUTH_RIVER_TOWN_ROADS;
  global.SOUTH_RIVER_TOWN_PARCELS = SOUTH_RIVER_TOWN_PARCELS;
  global.SOUTH_RIVER_BAND4_BUILDINGS = SOUTH_RIVER_BAND4_BUILDINGS;
  global.southRiverCenterZ = southRiverCenterZ;
  global.southRiverCarve = southRiverCarve;
  global.southRiverBridgeRoadY = southRiverBridgeRoadY;
  global.southRiverSurfaceY = southRiverSurfaceY;
  global.townMainStreetZ = townMainStreetZ;
  global.townConnectorX = townConnectorX;

  // =========================================================================
  // RUNTIME 3D BUILDER + WATER ANIMATION + CANNON.JS COLLIDERS
  // =========================================================================
  let _srRoot = null;
  let _srWaterMat = null;
  let _srWaterNormalTex = null;
  let _srWaterRoughTex = null;
  let _srWaterMesh = null;
  const _srWaterUniforms = { uWaterTime: { value: 0 } };
  let _srMistIM = null;
  let _srMistMat = null;
  const _SR_MIST_BASE_OPACITY = 0.15;
  const _srMistData = [];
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
      roughness: 0.08,
      metalness: 0.0,
      envMapIntensity: 1.35,
      transparent: true,
      opacity: 0.87,
      depthWrite: false,
    });
    _srWaterMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWaterTime = _srWaterUniforms.uWaterTime;
      shader.fragmentShader = 'uniform float uWaterTime;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `#ifdef TANGENTSPACE_NORMALMAP
          vec2 wUvA = vUv + vec2(-uWaterTime * 0.042, uWaterTime * 0.014);
          vec2 wUvB = vec2(vUv.x * 0.78 - vUv.y * 0.62, vUv.x * 0.62 + vUv.y * 0.78) * 1.35
                    + vec2(uWaterTime * 0.028, -uWaterTime * 0.022);
          vec3 wNA = texture2D( normalMap, wUvA ).xyz * 2.0 - 1.0;
          vec3 wNB = texture2D( normalMap, wUvB ).xyz * 2.0 - 1.0;
          vec3 mapN = normalize( ( wNA + wNB ) * 0.5 );
          mapN.xy *= normalScale;
          #ifdef USE_TANGENT
            normal = normalize( vTBN * mapN );
          #else
            normal = perturbNormal2Arb( - vViewPosition, normal, mapN, faceDirection );
          #endif
        #endif`
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <output_fragment>',
        `float wNdotV = max(dot(normalize(normal), normalize(vViewPosition)), 0.0);
        float wFres = 0.02 + 0.98 * pow(1.0 - wNdotV, 5.0);
        diffuseColor.a = mix(0.46, 0.96, wFres);
        #include <output_fragment>`
      );
    };
    _srWaterMat.customProgramCacheKey = () => 'southRiverDualFresnelWater_v1';
    _srMaterials.push(_srWaterMat);
    return _srWaterMat;
  }

  // Single-draw-call water mesh pruned strictly to the wet river & lake basin
  function _buildWaterMesh(root) {
    const cfg = SOUTH_RIVER_CFG;
    const x0 = -275, x1 = 278, z0 = 688, z1 = 862;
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
    let b = null;
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && typeof CANNON !== 'undefined') {
      b = new CANNON.Body({ mass: 0 });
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
      if (b) b._staticAabb = aabb;
    }
    return b;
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
    const pierZs = [714.0, 732.0];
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

    // ---- D. River-Town Road Hierarchy (z = 210.0 .. 346.0) ----
    // Reuses exact Master Planner 1024px asphalt & sidewalk materials (#292d31 / #898c8d)
    // and exact z = 210 elevations (edge=0.046, crown=0.066, walk=0.190), with clean
    // flush T-junction crown-flattening so zero overlapping triangles or dark seams occur.
    const mpEdge0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y  !== undefined) ? MASTER_PLANNER.MP_ROAD_EDGE_Y  : 0.046;
    const mpCrown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined) ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;
    const mpWalk0  = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_WALK_TOP_Y   !== undefined) ? MASTER_PLANNER.MP_WALK_TOP_Y   : 0.190;

    // Helper: build a curved 3-vertex crowned roadway + optional sidewalks/curbs/verges along 2D polyline
    function _buildCurvedStrip(pts, hwFn, edgeYFn, crownYFn, mat, name, uvSc) {
      const pos = [], uvs = [], idx = [];
      const n = pts.length;
      const sc = uvSc || 0.16;
      let dist = 0;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(n - 1, i + 1)];
        if (i > 0) dist += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
        let tx = next[0] - prev[0], tz = next[1] - prev[1];
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        // Right normal (+90° CW in XZ plane: (tz, -tx)) -> ensure consistent upward winding
        const nx = -tz, nz = tx;
        const hw = typeof hwFn === 'function' ? hwFn(i, p, dist) : hwFn;
        const ye = typeof edgeYFn === 'function' ? edgeYFn(i, p, dist) : edgeYFn;
        const yc = typeof crownYFn === 'function' ? crownYFn(i, p, dist) : crownYFn;
        const v = dist * sc;
        pos.push(
          p[0] - nx * hw, ye, p[1] - nz * hw,
          p[0],           yc, p[1],
          p[0] + nx * hw, ye, p[1] + nz * hw
        );
        uvs.push(0, v, hw * sc, v, hw * 2 * sc, v);
        if (i > 0) {
          const a = (i - 1) * 3, c = i * 3;
          idx.push(a, a + 1, c, a + 1, c + 1, c);
          idx.push(a + 1, a + 2, c + 1, a + 2, c + 2, c + 1);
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

    function _buildOffsetBand(pts, off0Fn, off1Fn, y0Fn, y1Fn, mat, name, uvSc) {
      const pos = [], uvs = [], idx = [];
      const n = pts.length;
      const sc = uvSc || 0.24;
      let dist = 0;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(n - 1, i + 1)];
        if (i > 0) dist += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
        let tx = next[0] - prev[0], tz = next[1] - prev[1];
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const nx = -tz, nz = tx;
        const o0 = typeof off0Fn === 'function' ? off0Fn(i, p, dist) : off0Fn;
        const o1 = typeof off1Fn === 'function' ? off1Fn(i, p, dist) : off1Fn;
        const y0 = typeof y0Fn === 'function' ? y0Fn(i, p, dist) : y0Fn;
        const y1 = typeof y1Fn === 'function' ? y1Fn(i, p, dist) : y1Fn;
        const v = dist * sc;
        pos.push(p[0] + nx * o0, y0, p[1] + nz * o0, p[0] + nx * o1, y1, p[1] + nz * o1);
        uvs.push(0, v, Math.abs(o1 - o0) * sc, v);
        if (i > 0) {
          const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1;
          idx.push(a, b, c, b, d, c);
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

    // ---- D1. Bridge Approach Stem (x = 0, z = 668.2 .. 696.0) ----
    {
      const stemZ = [668.2, 670.2, 672.5, 676.0, 680.0];
      for (let i = 1; i <= 8; i++) stemZ.push(cfg.bridgeApproachZ0 + (16.0 * i) / 8);
      const stemRoadHW = z => 5.6 + (cfg.bridgeRoadHW - 5.6) * _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);
      const stemWalkOuter = z => 8.2 + (cfg.bridgeTotalHW - 8.2) * _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);
      const stemEdgeY = z => mpEdge0 + (cfg.bridgeBaseY - mpEdge0) * _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);
      const stemCrownY = z => {
        const rampT = _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);
        const eY = mpEdge0 + (cfg.bridgeBaseY - mpEdge0) * rampT;
        const cY = mpCrown0 + (cfg.bridgeBaseY + 0.035 - mpCrown0) * rampT;
        return eY + (cY - eY) * _ss(670.2, 673.2, z);
      };
      const stemWalkY = z => mpWalk0 + (cfg.bridgeBaseY + cfg.bridgeWalkLift - mpWalk0) * _ss(cfg.bridgeApproachZ0, cfg.bridgeApproachZ1, z);

      const pos = [], uvs = [], idx = [];
      const uvSc = 0.16;
      for (let i = 0; i < stemZ.length; i++) {
        const z = stemZ[i];
        const hw = stemRoadHW(z);
        const ye = stemEdgeY(z), yc = stemCrownY(z);
        const v = (z - 668.2) * uvSc;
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
      m.name = 'BRIDGE_STEM_ROAD';
      m.receiveShadow = true;
      bridgeGroup.add(m);

      // Sidewalks & curbs start cleanly south of Main Street's curved south sidewalk line per side
      for (const sgn of [-1, 1]) {
        const swStartZ = townMainStreetZ(sgn * 7.0) + cfg.mainStreetRoadHW + cfg.mainStreetWalkW + 0.15;
        const stemSwZ = [swStartZ, 676.0, 680.0];
        for (let i = 1; i <= 8; i++) stemSwZ.push(cfg.bridgeApproachZ0 + (16.0 * i) / 8);

        bridgeGroup.add(_buildRibbonMesh(
          stemSwZ,
          z => sgn < 0 ? -stemWalkOuter(z) : stemRoadHW(z),
          z => sgn < 0 ? -stemRoadHW(z) : stemWalkOuter(z),
          z => stemWalkY(z), z => stemWalkY(z),
          mats.sidewalkMat, 'BRIDGE_STEM_SIDEWALK', 0.28
        ));
        bridgeGroup.add(_buildRibbonMesh(
          stemSwZ,
          z => sgn * stemRoadHW(z), z => sgn * stemRoadHW(z),
          z => sgn < 0 ? stemWalkY(z) : -0.18, z => sgn < 0 ? -0.18 : stemWalkY(z),
          mats.concreteMat, 'BRIDGE_STEM_CURB', 0.35
        ));
        bridgeGroup.add(_buildRibbonMesh(
          stemSwZ,
          z => sgn * stemWalkOuter(z), z => sgn * stemWalkOuter(z),
          z => sgn < 0 ? -0.24 : stemWalkY(z), z => sgn < 0 ? stemWalkY(z) : -0.24,
          mats.concreteMat, 'BRIDGE_STEM_SKIRT', 0.35
        ));
        const paintZ = stemZ.slice(2);
        bridgeGroup.add(_buildRibbonMesh(
          paintZ,
          () => sgn * 0.16 - 0.065, () => sgn * 0.16 + 0.065,
          z => stemCrownY(z) + 0.010, z => stemCrownY(z) + 0.010,
          mats.amberPaintMat, 'BRIDGE_STEM_AMBER', 0.2
        ));
        bridgeGroup.add(_buildRibbonMesh(
          paintZ,
          z => sgn * (stemRoadHW(z) - 0.34) - 0.06, z => sgn * (stemRoadHW(z) - 0.34) + 0.06,
          z => stemEdgeY(z) + 0.012, z => stemEdgeY(z) + 0.012,
          mats.whitePaintMat, 'BRIDGE_STEM_EDGE', 0.2
        ));
      }
      bridgeGroup.add(_buildRibbonMesh(
        [671.4, 671.85],
        () => 0.35, () => 5.15,
        () => mpEdge0 + 0.014, () => mpEdge0 + 0.014,
        mats.whitePaintMat, 'BRIDGE_STEM_STOPBAR', 0.2
      ));
    }

    // ---- D2. River-Town Main Street (x = -148..+148, curving parallel to river) ----
    {
      const mainPts = [];
      const nMain = 52;
      for (let i = 0; i <= nMain; i++) {
        const x = cfg.mainStreetX0 + ((cfg.mainStreetX1 - cfg.mainStreetX0) * i) / nMain;
        mainPts.push([x, townMainStreetZ(x)]);
      }
      const rHW = cfg.mainStreetRoadHW;
      const wOuter = rHW + cfg.mainStreetWalkW;
      bridgeGroup.add(_buildCurvedStrip(
        mainPts, rHW, mpEdge0, mpCrown0, mats.asphaltMat, 'TOWN_MAIN_STREET_ROAD', 0.16
      ));

      // Helper to sample Main Street sub-span [xA..xB] cleanly (used for gapped sidewalks & shoulders)
      const _mainSpanPts = (xA, xB) => {
        const segs = Math.max(4, Math.ceil(Math.abs(xB - xA) / 6.0));
        const arr = [];
        for (let i = 0; i <= segs; i++) {
          const x = xA + ((xB - xA) * i) / segs;
          arr.push([x, townMainStreetZ(x)]);
        }
        return arr;
      };

      // Note: Main Street runs West->East (+X), so right-normal nx=-tz, nz=+tx points SOUTH (+Z)!
      // Wide mouth clearances account for curved normal offsets so sidewalks never cut across junctions.
      const southWalkSpans = [
        [cfg.mainStreetCoreX0, -8.8],
        [8.8, cfg.mainStreetCoreX1],
      ];
      const northWalkSpans = [
        [cfg.mainStreetCoreX0, -67.4], // west of West Creek Lane
        [-56.6, -28.8],                // between West Creek Lane & North Connector
        [-15.2, 32.2],                 // central storefronts (TM-01, TM-02)
        [43.8, cfg.mainStreetCoreX1],  // east storefronts (TM-03, TM-04)
      ];

      for (const [xA, xB] of southWalkSpans) {
        const sp = _mainSpanPts(xA, xB);
        bridgeGroup.add(_buildOffsetBand(sp, rHW, wOuter, mpWalk0, mpWalk0, mats.sidewalkMat, 'TOWN_MAIN_SW_SOUTH', 0.28));
        bridgeGroup.add(_buildOffsetBand(sp, rHW, rHW, -0.14, mpWalk0, mats.concreteMat, 'TOWN_MAIN_CURB_S', 0.35));
        bridgeGroup.add(_buildOffsetBand(sp, wOuter, wOuter, mpWalk0, -0.20, mats.concreteMat, 'TOWN_MAIN_SKIRT_S', 0.35));
      }
      for (const [xA, xB] of northWalkSpans) {
        const sp = _mainSpanPts(xA, xB);
        bridgeGroup.add(_buildOffsetBand(sp, -wOuter, -rHW, mpWalk0, mpWalk0, mats.sidewalkMat, 'TOWN_MAIN_SW_NORTH', 0.28));
        bridgeGroup.add(_buildOffsetBand(sp, -rHW, -rHW, mpWalk0, -0.14, mats.concreteMat, 'TOWN_MAIN_CURB_N', 0.35));
        bridgeGroup.add(_buildOffsetBand(sp, -wOuter, -wOuter, -0.20, mpWalk0, mats.concreteMat, 'TOWN_MAIN_SKIRT_N', 0.35));
      }

      // Smooth curved concrete sidewalk-to-shoulder curb-drop aprons at east core end (x = 94..100.5)
      {
        const apPts = _mainSpanPts(cfg.mainStreetCoreX1, cfg.mainStreetCoreX1 + 6.5);
        const apN = apPts.length - 1;
        const apFrac = i => _ss(0, 1, i / Math.max(1, apN));
        const apWalkY = i => mpWalk0 * (1 - apFrac(i)) + (mpEdge0 + 0.004) * apFrac(i);
        const apOutY  = i => mpWalk0 * (1 - apFrac(i)) + 0.018 * apFrac(i);
        const apW     = i => rHW + cfg.mainStreetWalkW * (1 - apFrac(i) * 0.42);
        // South curved apron
        bridgeGroup.add(_buildOffsetBand(apPts, rHW, apW, apWalkY, apOutY, mats.sidewalkMat, 'TOWN_MAIN_EAST_SW_APRON_S', 0.28));
        bridgeGroup.add(_buildOffsetBand(apPts, rHW, rHW, -0.10, apWalkY, mats.concreteMat, 'TOWN_MAIN_EAST_CURB_APRON_S', 0.35));
        // North curved apron
        bridgeGroup.add(_buildOffsetBand(apPts, i => -apW(i), -rHW, apOutY, apWalkY, mats.sidewalkMat, 'TOWN_MAIN_EAST_SW_APRON_N', 0.28));
        bridgeGroup.add(_buildOffsetBand(apPts, -rHW, -rHW, apWalkY, -0.10, mats.concreteMat, 'TOWN_MAIN_EAST_CURB_APRON_N', 0.35));
      }

      // Outer East & West future-route-hook gravel shoulders (x = -148..-88 and 94..148)
      const hookSpans = [
        [cfg.mainStreetX0, cfg.mainStreetCoreX0],
        [cfg.mainStreetCoreX1 + 5.8, cfg.mainStreetX1],
      ];
      for (const [xA, xB] of hookSpans) {
        const sp = _mainSpanPts(xA, xB);
        bridgeGroup.add(_buildOffsetBand(sp, rHW - 0.06, rHW + 2.2, mpEdge0, 0.015, mats.shoulderMat, 'TOWN_MAIN_HOOK_SH_S', 0.16));
        bridgeGroup.add(_buildOffsetBand(sp, -(rHW + 2.2), -(rHW - 0.06), 0.015, mpEdge0, mats.shoulderMat, 'TOWN_MAIN_HOOK_SH_N', 0.16));
      }

      // Rounded East Street-End Curb Apron & Asphalt-to-Gravel Taper (x = 144..157)
      // Eliminates the abrupt rectangular cutoff and flows seamlessly into the east forest trail.
      {
        const endX0 = cfg.mainStreetX1 - 3.5;
        const endZ0 = townMainStreetZ(endX0);
        const endX1 = cfg.mainStreetX1 + 9.5;
        const endPts = [];
        const endSegs = 12;
        for (let i = 0; i <= endSegs; i++) {
          const f = i / endSegs;
          const x = endX0 + (endX1 - endX0) * f;
          // Gentle curve matching Main Street tangent at x=148 and aiming into the east forest trail
          const z = (x <= cfg.mainStreetX1)
            ? townMainStreetZ(x)
            : (townMainStreetZ(cfg.mainStreetX1) - (x - cfg.mainStreetX1) * 0.075 - Math.pow(Math.max(0, x - cfg.mainStreetX1) / 9.5, 2) * 0.55);
          endPts.push([x, z]);
        }
        // Tapered rounded asphalt tongue (first ~6.5m past x=144.5 -> x=151.8, narrowing smoothly)
        const aspEndPts = endPts.slice(0, 8);
        const aspHW = (i) => {
          const f = i / Math.max(1, aspEndPts.length - 1);
          const curve = Math.cos(f * Math.PI * 0.48); // rounded convex nose
          return Math.max(2.1, rHW * (0.36 + 0.64 * curve));
        };
        const aspEdgeY = (i) => {
          const f = i / Math.max(1, aspEndPts.length - 1);
          return mpEdge0 * (1 - f * 0.35) + 0.030 * (f * 0.35);
        };
        const aspCrownY = (i) => {
          const f = i / Math.max(1, aspEndPts.length - 1);
          return mpCrown0 * (1 - f * 0.36) + 0.042 * (f * 0.36);
        };
        bridgeGroup.add(_buildCurvedStrip(
          aspEndPts, aspHW, aspEdgeY, aspCrownY, mats.asphaltMat, 'TOWN_MAIN_EAST_ROUND_ASPHALT', 0.16
        ));

        // Curved concrete curb wings wrapping the rounded end & dropping cleanly above gravel fan
        const curbHW0 = (i) => aspHW(i) - 0.04;
        const curbHW1 = (i) => aspHW(i) + 1.15 * (1 - (i / Math.max(1, aspEndPts.length - 1)) * 0.55);
        const curbTopY = (i) => {
          const f = i / Math.max(1, aspEndPts.length - 1);
          return (mpEdge0 + 0.095) * (1 - _ss(0.18, 0.95, f)) + 0.028 * _ss(0.18, 0.95, f);
        };
        bridgeGroup.add(_buildOffsetBand(aspEndPts, curbHW0, curbHW1, curbTopY, () => 0.028, mats.sidewalkMat, 'TOWN_MAIN_EAST_END_APRON_S', 0.28));
        bridgeGroup.add(_buildOffsetBand(aspEndPts, i => -curbHW1(i), i => -curbHW0(i), () => 0.028, curbTopY, mats.sidewalkMat, 'TOWN_MAIN_EAST_END_APRON_N', 0.28));

        // Broad gravel transition fan (x = 144.5..157.5) cleanly beneath asphalt, curb wings, and dirt trail
        const gravHW = (i) => {
          const f = i / Math.max(1, endPts.length - 1);
          return (rHW + 2.3) * (1 - _ss(0.05, 1.0, f)) + 2.75 * _ss(0.05, 1.0, f);
        };
        bridgeGroup.add(_buildCurvedStrip(
          endPts, gravHW, 0.008, 0.016, mats.shoulderMat, 'TOWN_MAIN_EAST_GRAVEL_FAN', 0.15
        ));
      }

      // White edge lines (broken cleanly across junctions, stopping smoothly before the east rounded apron)
      for (const [xA, xB] of [[-146, -8.8], [8.8, 142.5]]) {
        const sp = _mainSpanPts(xA, xB);
        bridgeGroup.add(_buildOffsetBand(sp, rHW - 0.40, rHW - 0.28, mpEdge0 + 0.012, mpEdge0 + 0.012, mats.whitePaintMat, 'TOWN_MAIN_EDGE_S', 0.2));
      }
      for (const [xA, xB] of [[-146, -67.4], [-56.6, -28.8], [-15.2, 32.2], [43.8, 142.5]]) {
        const sp = _mainSpanPts(xA, xB);
        bridgeGroup.add(_buildOffsetBand(sp, -(rHW - 0.28), -(rHW - 0.40), mpEdge0 + 0.012, mpEdge0 + 0.012, mats.whitePaintMat, 'TOWN_MAIN_EDGE_N', 0.2));
      }
      for (let x = cfg.mainStreetX0 + 4; x < cfg.mainStreetX1 - 8; x += 7.5) {
        // Leave small clearings inside major junction centers
        if ((x > -28 && x < -16) || (x > -7 && x < 7) || (x > 33 && x < 43) || (x > -67 && x < -57)) continue;
        const sp = _mainSpanPts(x, Math.min(x + 3.2, cfg.mainStreetX1 - 7));
        bridgeGroup.add(_buildOffsetBand(sp, -0.07, 0.07, mpCrown0 + 0.010, mpCrown0 + 0.010, mats.amberPaintMat, 'TOWN_MAIN_DASH', 0.3));
      }
    }

    // ---- D3. 4-Band North-South Connector Avenue (z = 209.92..656.1) ----
    // Flush at z = 210 with Master Planner art_ns_spine (x=0, roadHW=7.0, walkOuter=10.04),
    // runs straight through Bands 4, 3, and 2 (unobstructed skyline view), then sweeps gently west into Main Street.
    {
      const connEndZ = townMainStreetZ(-22.0) - cfg.mainStreetRoadHW; // ≈ 656.06
      const connZ = [209.92, 210.0];
      for (let z = 218.0; z < 556.0; z += 14.0) connZ.push(z);
      connZ.push(556.0);
      for (let i = 1; i <= 20; i++) {
        connZ.push(556.0 + ((connEndZ - 556.0) * i) / 20);
      }
      const connPts = connZ.map(z => [townConnectorX(z), z]);

      bridgeGroup.add(_buildCurvedStrip(
        connPts,
        (i, p) => townConnectorRoadHW(p[1]),
        () => mpEdge0,
        (i, p) => mpEdge0 + (mpCrown0 - mpEdge0) * (1.0 - _ss(connEndZ - 3.2, connEndZ, p[1])),
        mats.asphaltMat, 'NORTH_APPROACH_ROAD', 0.16
      ));

      const _connSpanPts = (zA, zB) => {
        const segs = Math.max(4, Math.ceil(Math.abs(zB - zA) / 8.0));
        const arr = [];
        for (let i = 0; i <= segs; i++) {
          const z = zA + ((zB - zA) * i) / segs;
          arr.push([townConnectorX(z), z]);
        }
        return arr;
      };

      const connWalkEndZ = connEndZ - cfg.mainStreetWalkW - 0.35;
      // Break sidewalks cleanly at Band 4/3/2/1 cross-road & lane mouths (z = 264, 326, 424, 516, 568, 602/610)
      const eastConnSw = [
        [209.92, 255.8], [272.2, 319.4], [332.6, 417.4], [430.6, 509.4],
        [522.6, 562.2], [573.8, 594.8], [609.2, connWalkEndZ],
      ];
      const westConnSw = [
        [209.92, 255.8], [272.2, 319.4], [332.6, 417.4], [430.6, 509.4],
        [522.6, 562.2], [573.8, 603.2], [617.8, connWalkEndZ],
      ];

      for (const [zA, zB] of eastConnSw) {
        const sp = _connSpanPts(zA, zB);
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => -townConnectorWalkOuter(p[1]), (i, p) => -townConnectorRoadHW(p[1]), mpWalk0, mpWalk0, mats.sidewalkMat, 'NORTH_APPROACH_SIDEWALK', 0.28));
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => -townConnectorRoadHW(p[1]), (i, p) => -townConnectorRoadHW(p[1]), mpWalk0, -0.14, mats.concreteMat, 'NORTH_APPROACH_CURB', 0.35));
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => -townConnectorWalkOuter(p[1]), (i, p) => -townConnectorWalkOuter(p[1]), -0.20, mpWalk0, mats.concreteMat, 'NORTH_APPROACH_SKIRT', 0.35));
      }
      for (const [zA, zB] of westConnSw) {
        const sp = _connSpanPts(zA, zB);
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => townConnectorRoadHW(p[1]), (i, p) => townConnectorWalkOuter(p[1]), mpWalk0, mpWalk0, mats.sidewalkMat, 'NORTH_APPROACH_SIDEWALK', 0.28));
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => townConnectorRoadHW(p[1]), (i, p) => townConnectorRoadHW(p[1]), -0.14, mpWalk0, mats.concreteMat, 'NORTH_APPROACH_CURB', 0.35));
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => townConnectorWalkOuter(p[1]), (i, p) => townConnectorWalkOuter(p[1]), mpWalk0, -0.20, mats.concreteMat, 'NORTH_APPROACH_SKIRT', 0.35));
      }

      // Continuous double-amber centerlines bridging Master Planner setback (z = 208.60) down to Main St
      const amberPts = [[0, 208.60], [0, 209.40], ...connPts.slice(1, connPts.length - 1)];
      for (const sgn of [-1, 1]) {
        bridgeGroup.add(_buildOffsetBand(
          amberPts,
          sgn * 0.16 - 0.065, sgn * 0.16 + 0.065,
          mpCrown0 + 0.010, mpCrown0 + 0.010,
          mats.amberPaintMat, 'NORTH_APPROACH_AMBER', 0.2
        ));
      }
      // Band 4 multi-lane white dashed dividers (z = 212..312, ±3.35m lane markings)
      for (const sgn of [-1, 1]) {
        for (let z = 213.0; z < 310.0; z += 9.0) {
          if (z > 256 && z < 272) continue;
          bridgeGroup.add(_buildRibbonMesh(
            [z, Math.min(z + 3.6, 311.0)],
            () => sgn * 3.35 - 0.06, () => sgn * 3.35 + 0.06,
            () => mpEdge0 + 0.013, () => mpEdge0 + 0.013,
            mats.whitePaintMat, 'BAND4_LANE_DASH', 0.25
          ));
        }
      }
      // White edge lines broken cleanly across cross-road mouths
      for (const [zA, zB] of eastConnSw) {
        const sp = _connSpanPts(Math.max(209.20, zA), zB);
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => -(townConnectorRoadHW(p[1]) - 0.28), (i, p) => -(townConnectorRoadHW(p[1]) - 0.40), mpEdge0 + 0.012, mpEdge0 + 0.012, mats.whitePaintMat, 'NORTH_APPROACH_EDGE', 0.2));
      }
      for (const [zA, zB] of westConnSw) {
        const sp = _connSpanPts(Math.max(209.20, zA), zB);
        bridgeGroup.add(_buildOffsetBand(sp, (i, p) => townConnectorRoadHW(p[1]) - 0.40, (i, p) => townConnectorRoadHW(p[1]) - 0.28, mpEdge0 + 0.012, mpEdge0 + 0.012, mats.whitePaintMat, 'NORTH_APPROACH_EDGE', 0.2));
      }
      // White stop bar approaching Main Street
      bridgeGroup.add(_buildRibbonMesh(
        [connEndZ - 1.35, connEndZ - 0.90],
        () => -22.0 - 5.1, () => -22.0 - 0.35,
        () => mpEdge0 + 0.014, () => mpEdge0 + 0.014,
        mats.whitePaintMat, 'CONNECTOR_STOPBAR', 0.2
      ));
    }

    // ---- D4. Secondary Town Lanes & Band 1-4 Cross-Roads / Patrol Loops ----
    for (const ln of _TOWN_SECONDARY_LANES) {
      const pts = ln.pts;
      let totalLen = 0;
      for (let i = 1; i < pts.length; i++) totalLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      bridgeGroup.add(_buildCurvedStrip(
        pts,
        ln.roadHW,
        mpEdge0,
        (i, p, d) => {
          const endFade = Math.min(_ss(0, 3.0, d), 1.0 - _ss(totalLen - 3.0, totalLen, d));
          return mpEdge0 + (mpCrown0 - mpEdge0) * 0.72 * endFade;
        },
        mats.asphaltMat, 'TOWN_' + ln.id.toUpperCase() + '_ROAD', 0.16
      ));
      const trimPts = pts.length > 3 ? pts.slice(1, pts.length - 1) : pts;
      if (ln.sidewalk) {
        // Band 4 cross-street raised sidewalks (split cleanly across x=0 spine)
        const zc = pts[0][1];
        for (const [xA, xB] of [[-108, -10.5], [10.5, 108]]) {
          const sp = [[xA, zc], [xB, zc]];
          bridgeGroup.add(_buildOffsetBand(sp, ln.roadHW, ln.roadHW + ln.vergeW, mpWalk0, mpWalk0, mats.sidewalkMat, 'BAND4_CROSS_SW_S', 0.28));
          bridgeGroup.add(_buildOffsetBand(sp, -(ln.roadHW + ln.vergeW), -ln.roadHW, mpWalk0, mpWalk0, mats.sidewalkMat, 'BAND4_CROSS_SW_N', 0.28));
        }
      } else {
        bridgeGroup.add(_buildOffsetBand(trimPts, ln.roadHW - 0.05, ln.roadHW + ln.vergeW, mpEdge0, 0.015, mats.shoulderMat, 'TOWN_' + ln.id.toUpperCase() + '_SH_R', 0.16));
        bridgeGroup.add(_buildOffsetBand(trimPts, -(ln.roadHW + ln.vergeW), -(ln.roadHW - 0.05), 0.015, mpEdge0, mats.shoulderMat, 'TOWN_' + ln.id.toUpperCase() + '_SH_L', 0.16));
      }
      bridgeGroup.add(_buildOffsetBand(trimPts, ln.roadHW - 0.34, ln.roadHW - 0.24, mpEdge0 + 0.011, mpEdge0 + 0.011, mats.whitePaintMat, 'TOWN_' + ln.id.toUpperCase() + '_EDGE_R', 0.2));
      bridgeGroup.add(_buildOffsetBand(trimPts, -(ln.roadHW - 0.24), -(ln.roadHW - 0.34), mpEdge0 + 0.011, mpEdge0 + 0.011, mats.whitePaintMat, 'TOWN_' + ln.id.toUpperCase() + '_EDGE_L', 0.2));
    }

    // ---- E. South Outskirts Approach Road (z = 400.0 .. 458.0) ----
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
      const p = pad || 0;
      if (z >= 682 && z <= 815 && Math.abs(x) < (11.5 + p)) return false;
      // Keep shoreline nature strictly clear of Main Street & town parcel pads
      if (z < 686) return false;
      // Keep the scenic SE Lake Overlook & Fishing Spot panorama clear of stray shoreline boulders/trees
      if (x >= 176 && x <= 208 && z >= 698 && z <= 732) return false;
      for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
        const lot = SOUTH_RIVER_TOWN_PARCELS[i];
        if (Math.abs(x - lot.x) < lot.width * 0.5 + 2.0 + p &&
            Math.abs(z - lot.z) < lot.depth * 0.5 + 2.0 + p) {
          return false;
        }
      }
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
      const x = -230 + rnd() * 505;
      const z = 692 + rnd() * 160;
      if (!isClearOfRoad(x, z, 2.2)) continue;
      const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
      // Sit along wet/damp bank edge
      if (h > -2.15 && h < -0.45) {
        rockSpots.push({ x, y: h, z });
      }
    }
    if (rockSpots.length) {
      if (typeof _srTkAnchors !== 'undefined' && _srTkAnchors) {
        for (let i = 0; i < rockSpots.length; i++) _srTkAnchors.riverRocks.push(rockSpots[i]);
      }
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
      const z = 694 + rnd() * 158;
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
    // Curated clusters flanking the shifted south outskirts approach, west banks, and lake shore (+120m)
    // — strictly outside |x| < 17 on the approach/bridge and south of riverfront pads.
    const treeZones = [
      { x0: -140, x1: -20, z0: 690, z1: 704, n: 8 },  // north-west riverbank edge
      { x0:  -95, x1: -18, z0: 748, z1: 815, n: 12 }, // south-west bank & approach flank
      { x0:   18, x1:  60, z0: 796, z1: 842, n: 8 },  // south-east approach & lakeside grove
      { x0:   76, x1: 128, z0: 692, z1: 708, n: 6 },  // north shore overlooking river widening (clear of RF-04)
      { x0:  218, x1: 274, z0: 718, z1: 832, n: 10 }, // far east lake shore backdrop (clear of overlook)
      { x0:   92, x1: 215, z0: 826, z1: 862, n: 8 },  // far south lake shore backdrop
    ];
    for (const tz of treeZones) {
      let placed = 0;
      for (let tries = 0; tries < tz.n * 18 && placed < tz.n; tries++) {
        const x = tz.x0 + rnd() * (tz.x1 - tz.x0);
        const z = tz.z0 + rnd() * (tz.z1 - tz.z0);
        if (!isClearOfRoad(x, z, 6.5)) continue;
        const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
        if (h < -0.55) continue;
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
      if (typeof _srTkAnchors !== 'undefined' && _srTkAnchors) {
        for (let i = 0; i < treeSpots.length; i++) _srTkAnchors.riverTrees.push(treeSpots[i]);
      }
      const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, canopyMat, treeSpots.length);
      trunkIM.name = 'SOUTH_RIVER_TREE_TRUNKS';
      canopyIM.name = 'SOUTH_RIVER_TREE_CANOPIES';
      trunkIM.castShadow = true;
      trunkIM.receiveShadow = true;
      canopyIM.castShadow = true;
      canopyIM.receiveShadow = true;

      const treeEntries = [];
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

        const colBody = _addColliderBox(s.x, s.y + 1.8 * sc, s.z, 0.34 * sc, 1.8 * sc, 0.34 * sc, 0, true);
        treeEntries.push({
          idx: i, x: s.x, y: s.y, z: s.z, sc,
          matrix: dummy.matrix.clone(),
          colliderBody: colBody,
          mass: Math.round(185 + sc * 55),
        });
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      trunkIM.frustumCulled = false;
      canopyIM.frustumCulled = false;
      root.add(trunkIM);
      root.add(canopyIM);
      if (typeof registerBreakableTreePool === 'function') {
        registerBreakableTreePool('south_river_trees', trunkIM, canopyIM, treeEntries);
      }
    }
  }

  // Bridge deck stays clean and minimal — the overturned fishing bucket and
  // "NO LOITERING" sign were moved to the SE Lake Overlook beside the Hat Tree
  // in js/east_forest.js.
  function _buildBridgeStorytelling() {}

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
        destructionTier: 'prop',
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

    // 1. Loose shoreline stones (4 items, 0.85..1.25 kg, shifted +350m)
    const stoneSpecs = [
      { x:  6.85, z: 760.5, yaw: 0.42, mass: 0.95, tint: 0x868a86 },
      { x: -6.55, z: 766.8, yaw: 1.85, mass: 1.15, tint: 0x7b7e78 },
      { x: 11.80, z: 749.6, yaw: 2.61, mass: 1.25, tint: 0x727874 },
      { x: -6.30, z: 786.0, yaw: 0.97, mass: 0.85, tint: 0x8f8e86 },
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

    // 2. Weathered driftwood sticks / twigs (2 items, 0.68..0.82 kg, lying flat, shifted +350m)
    const stickSpecs = [
      { x: -10.80, z: 748.4, yaw: 0.72, mass: 0.82, tint: 0x7c6854 },
      { x:   6.95, z: 775.5, yaw: 2.18, mass: 0.68, tint: 0x87735d },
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

    // 3. Small weathered tin cans near south bridge abutment (2 items, 0.28..0.32 kg, shifted +350m)
    //    Registered as non-explosive 'stone' type in propMeshPool so Level 1 TK handles
    //    grab, hold, pin, push, and throw cleanly with zero config changes.
    const canSpecs = [
      { x:  7.15, z: 751.2, yaw: 1.15, pitch: 0.0,            mass: 0.28, tint: 0x8d9598 },
      { x: -6.95, z: 752.6, yaw: 2.40, pitch: Math.PI * 0.5,  mass: 0.32, tint: 0x9b5444 },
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

    // 2. Four heavy concrete curb bollards pushed strictly to the city-fringe threshold (z = 211.6..224.8)
    //    keeping the south bridgehead, riverfront, and Main Street peaceful and civilian.
    const bollardSpots = [
      { x: -7.42, z: 211.6 },
      { x:  7.42, z: 211.6 },
      { x: -7.35, z: 224.8 },
      { x:  7.10, z: 224.8 },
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

    // 3. Three caution traffic cones flanking the threshold barriers
    //    When tk_progression_world.js is active, hand these off to the shared lazy-TK cone pool
    //    (saves 3 static draw calls and makes every threshold cone TK-grabbable with zero load bodies).
    const coneSpots = [
      { x: -7.52, z: 215.1 },
      { x:  7.68, z: 216.3 },
      { x:  7.05, z: 220.6 },
    ];
    for (let i = 0; i < coneSpots.length; i++) {
      const cp = coneSpots[i];
      _srTkAnchors.cones.push({ x: cp.x, y: _groundY(cp.x, cp.z), z: cp.z, ry: i * 0.7 });
    }
    if (typeof initTkProgressionWorld !== 'function') {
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
    }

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

  // =========================================================================
  // TOWN PASS 1: GRADED PARCEL PADS, PARKING CUTOUTS & SERVICE ALLEYS
  // Ready-to-populate footprints for Town Pass 2 (zero buildings yet).
  // =========================================================================
  function _buildTownParcels(root, mats) {
    const parcelRoot = new THREE.Group();
    parcelRoot.name = 'SOUTH_RIVER_TOWN_PARCELS';

    const indConcMap = _makeCanvasTex(512, (ctx, s) => {
      ctx.fillStyle = '#5f6466';
      ctx.fillRect(0, 0, s, s);
      _srApplyGrit(ctx, s, 26, 619);
      ctx.strokeStyle = 'rgba(30,33,36,0.42)';
      ctx.lineWidth = 3;
      for (let k = 0; k < s; k += 128) {
        ctx.beginPath(); ctx.moveTo(0, k); ctx.lineTo(s, k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k, s); ctx.stroke();
      }
    }, true, 2, 2);

    const indConcMat = new THREE.MeshStandardMaterial({
      map: indConcMap, bumpMap: indConcMap, bumpScale: 0.018,
      color: 0xaab0b2, roughness: 0.95, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });

    // Soft feathered organic yard-ground blend (no hard rectangular coaster edges!)
    const softYardTex = _makeCanvasTex(256, (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      const lobes = [
        [0.50, 0.50, 0.44, 0.52],
        [0.28, 0.46, 0.28, 0.36],
        [0.72, 0.52, 0.28, 0.36],
        [0.48, 0.30, 0.26, 0.28],
        [0.52, 0.70, 0.26, 0.28],
      ];
      for (const [cx, cy, r, a] of lobes) {
        const g = ctx.createRadialGradient(cx * s, cy * s, r * s * 0.12, cx * s, cy * s, r * s);
        g.addColorStop(0.0, `rgba(74,82,58,${a})`);
        g.addColorStop(0.58, `rgba(68,76,54,${a * 0.48})`);
        g.addColorStop(1.0, 'rgba(62,70,50,0.0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(cx * s, cy * s, r * s, 0, Math.PI * 2); ctx.fill();
      }
      _srApplyGrit(ctx, s, 14, 733);
    }, true, 1, 1);
    if (softYardTex) softYardTex.wrapS = softYardTex.wrapT = THREE.ClampToEdgeWrapping;

    const yardBlendMat = new THREE.MeshStandardMaterial({
      map: softYardTex, color: 0x9aa28a, roughness: 0.98, metalness: 0.0,
      transparent: true, opacity: 0.54, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });

    // Toned-down compacted gravel material so driveways blend naturally into earth & asphalt
    const tonedGravelMat = mats.shoulderMat.clone();
    tonedGravelMat.color.setHex(0x6e695c);
    tonedGravelMat.roughness = 0.97;

    _srMaterials.push(indConcMat, yardBlendMat, tonedGravelMat);

    // Helper: add a world-aligned driveway/access slab tucked cleanly under parent curbs (zero Z-fighting)
    function _addDriveStub(name, x0, z0, x1, z1, width, mat, h) {
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) return;
      const cy = h || 0.024;
      const m = new THREE.Mesh(new THREE.BoxGeometry(width, cy, len), mat);
      m.name = name;
      m.position.set((x0 + x1) * 0.5, cy * 0.5, (z0 + z1) * 0.5);
      m.rotation.y = Math.atan2(dx, dz);
      m.receiveShadow = true;
      parcelRoot.add(m);
    }

    const wheelStopGeo = new THREE.BoxGeometry(1.75, 0.12, 0.18);
    const wheelStopSpots = [];

    for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
      const p = SOUTH_RIVER_TOWN_PARCELS[i];
      const grp = new THREE.Group();
      grp.name = 'TOWN_PARCEL_' + p.id;
      grp.userData.parcel = p;
      grp.position.set(p.x, 0, p.z);
      grp.rotation.y = p.rotY || 0;

      // Soft organic yard ground patch blending lot naturally into town grass (replaces stark rectangular coaster)
      const yardW = p.width + (p.zone === 'riverfront' ? 4.5 : 3.2);
      const yardD = p.depth + (p.zone === 'riverfront' ? 4.5 : 3.0);
      const yardGeo = new THREE.PlaneGeometry(yardW, yardD);
      yardGeo.rotateX(-Math.PI * 0.5);
      const yardPatch = new THREE.Mesh(yardGeo, yardBlendMat);
      yardPatch.name = 'PARCEL_PAD_' + p.id;
      yardPatch.position.y = 0.012;
      yardPatch.receiveShadow = true;
      grp.add(yardPatch);

      // Keep hard concrete/gravel pads strictly tight to the actual building & utility footprints
      let tightW = p.width, tightD = p.depth, tightOffZ = 0, tightMat = null, tightH = 0.024;
      if (p.zone === 'riverfront') {
        // Riverfront lots: NO full-lot coaster — just a small front stoop/walkway landing strip
        tightW = (p.id === 'RF-01') ? 10.6 : 6.8;
        tightD = 2.6;
        tightOffZ = -(p.depth * 0.5 - 1.5);
        tightMat = mats.sidewalkMat;
        tightH = 0.026;
      } else if (p.zone === 'town_middle') {
        // Storefronts: tight concrete apron hugging the building base & opening straight to front parking
        tightW = p.width - 2.0;
        tightD = 10.8;
        tightOffZ = 1.6;
        tightMat = mats.sidewalkMat;
        tightH = 0.032;
      } else if (p.id === 'CF-01') {
        tightW = 22.8; tightD = 16.4; tightOffZ = 1.8; tightMat = indConcMat; tightH = 0.040;
      } else if (p.id === 'CF-02') {
        tightW = 26.8; tightD = 19.6; tightOffZ = 0.4; tightMat = indConcMat; tightH = 0.040;
      } else if (p.id === 'CF-03') {
        tightW = 21.6; tightD = 18.8; tightOffZ = 0.2; tightMat = tonedGravelMat; tightH = 0.024;
      } else if (p.id === 'B2-GAS1' || p.id === 'B2-STRIP' || p.id === 'B3-AUTO') {
        tightW = p.width - 1.5; tightD = p.depth - 1.5; tightOffZ = 0.0; tightMat = mats.asphaltMat; tightH = 0.032;
      } else if (p.zone === 'town_residential') {
        tightW = 9.0; tightD = 3.2; tightOffZ = (p.frontDir === 'north' ? -(p.depth * 0.5 - 2.2) : (p.depth * 0.5 - 2.2));
        tightMat = mats.sidewalkMat; tightH = 0.026;
      } else if (p.zone === 'greenbelt_park') {
        tightMat = null; // keep open park lawn grassy & organic
      }

      if (tightMat) {
        const apron = new THREE.Mesh(new THREE.BoxGeometry(tightW, tightH, tightD), tightMat);
        apron.name = 'PARCEL_APRON_' + p.id;
        apron.position.set(0, tightH * 0.5, tightOffZ);
        apron.receiveShadow = true;
        grp.add(apron);
      }

      // Front driveway / parking apron extended FLUSH to Main Street curb (zero grass gap!)
      if (p.parkingCutout) {
        const cut = p.parkingCutout;
        const dirZ = (cut.side === 'north') ? -1 : 1;
        const cutH = (cut.surface === 'asphalt') ? 0.028 : 0.022;
        const cutMat = (cut.surface === 'asphalt') ? mats.asphaltMat : tonedGravelMat;

        if (p.zone === 'riverfront' || p.zone === 'town_middle') {
          // Calculate exact world-Z distance straight from the tight front apron edge to UNDER Main St sidewalk curb
          const msZ = townMainStreetZ(p.x);
          const curbFace = (dirZ < 0)
            ? (msZ + SOUTH_RIVER_CFG.mainStreetRoadHW + 0.15)
            : (msZ - SOUTH_RIVER_CFG.mainStreetRoadHW - 0.15);
          // Start slightly tucked beneath the tight building apron so there is never a seam
          const innerLocalZ = (p.zone === 'riverfront')
            ? (tightOffZ - tightD * 0.5 + 0.35)
            : (tightOffZ + tightD * 0.5 - 0.35);
          const innerWorldZ = p.z + innerLocalZ;
          const fullLen = Math.max(2.6, Math.abs(curbFace - innerWorldZ));
          const midLocalZ = innerLocalZ + dirZ * (fullLen * 0.5);
          const cutW = (p.zone === 'riverfront') ? Math.min(cut.w, 6.2) : cut.w;

          const cutMesh = new THREE.Mesh(new THREE.BoxGeometry(cutW, cutH, fullLen), cutMat);
          cutMesh.name = 'PARCEL_PARKING_' + p.id;
          cutMesh.position.set(0, cutH * 0.5, midLocalZ);
          cutMesh.receiveShadow = true;
          grp.add(cutMesh);

          // Also add a modest crisp front pedestrian path linking porch stoop to Main St sidewalk on RF lots
          if (p.zone === 'riverfront') {
            const pathMesh = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.025, fullLen), mats.sidewalkMat);
            pathMesh.name = 'PARCEL_WALKPATH_' + p.id;
            pathMesh.position.set(p.id === 'RF-01' ? 2.2 : 0.0, 0.0125, midLocalZ);
            pathMesh.receiveShadow = true;
            grp.add(pathMesh);
          }

          // Stall lines on asphalt cutouts + concrete wheel stops set near the building side
          const stalls = cut.stalls || 0;
          if (stalls >= 2) {
            const pitch = cutW / stalls;
            const lineLen = Math.min(fullLen - 3.0, 3.8);
            const stopLocalZ = innerLocalZ + dirZ * 0.85;
            if (cut.surface === 'asphalt' && lineLen > 1.0) {
              const stripeGeo = new THREE.BoxGeometry(0.11, 0.008, lineLen);
              const lineCenterZ = innerLocalZ + dirZ * (0.45 + lineLen * 0.5);
              for (let s = 1; s < stalls; s++) {
                const lx = -cutW * 0.5 + s * pitch;
                const st = new THREE.Mesh(stripeGeo, mats.whitePaintMat);
                st.position.set(lx, cutH + 0.005, lineCenterZ);
                grp.add(st);
              }
            }
            const cy = Math.cos(p.rotY || 0), sy = Math.sin(p.rotY || 0);
            for (let s = 0; s < stalls; s++) {
              const lx = -cutW * 0.5 + (s + 0.5) * pitch;
              const wx = p.x + lx * cy + stopLocalZ * sy;
              const wz = p.z - lx * sy + stopLocalZ * cy;
              wheelStopSpots.push({ x: wx, y: cutH + 0.06, z: wz, ry: p.rotY || 0 });
            }
          }
        } else {
          // City-fringe lots: compact front loading apron tucked flush under building pad
          const cutD = cut.d;
          const cutLocalZ = dirZ * (tightOffZ + tightD * 0.5 + cutD * 0.5 - 0.35);
          const cutMesh = new THREE.Mesh(new THREE.BoxGeometry(cut.w, cutH, cutD), cutMat);
          cutMesh.name = 'PARCEL_PARKING_' + p.id;
          cutMesh.position.set(0, cutH * 0.5, cutLocalZ);
          cutMesh.receiveShadow = true;
          grp.add(cutMesh);
        }
      }

      parcelRoot.add(grp);
    }

    // Driveway Access Stubs connecting Band 2 & Band 3 commercial/utility lots cleanly to the spine & cross-roads
    _addDriveStub('DRIVE_STUB_B2_GAS1',       8.0, 468.0, 22.0, 468.0, 9.5, mats.asphaltMat, 0.028);
    _addDriveStub('DRIVE_STUB_B2_STRIP',    -24.0, 476.0, -8.0, 476.0, 9.5, mats.asphaltMat, 0.028);
    _addDriveStub('DRIVE_STUB_B3_AUTO',     -24.0, 386.0, -8.0, 386.0, 9.0, mats.asphaltMat, 0.028);
    _addDriveStub('DRIVE_STUB_CF03_WEST',     8.0, 388.0, 29.0, 388.0, 7.2, tonedGravelMat, 0.022);
    _addDriveStub('DRIVE_STUB_CF01_CROSS',   42.0, 326.0, 42.0, 340.0, 7.4, mats.asphaltMat, 0.028);
    _addDriveStub('DRIVE_STUB_CF02_CROSS',  -42.0, 326.0, -42.0, 338.0, 7.4, mats.asphaltMat, 0.028);
    // Band 4 concrete sidewalk plazas under the 8 outer mid-rise walk-ups
    for (let i = 0; i < SOUTH_RIVER_BAND4_BUILDINGS.length; i++) {
      const b4 = SOUTH_RIVER_BAND4_BUILDINGS[i];
      _addDriveStub('BAND4_PLAZA_' + b4.id, b4.x, b4.z - b4.d * 0.5 - 3.0, b4.x, b4.z + b4.d * 0.5 + 3.0, b4.w + 6.0, mats.sidewalkMat, 0.036);
    }

    // Subtle Band 1 service alleys between staggered storefronts extending cleanly flush to Main Street curb (+350 m)
    _addDriveStub('TOWN_ALLEY_CENTRAL_EAST', 12.0, 639.0, 12.0, townMainStreetZ(12.0) - SOUTH_RIVER_CFG.mainStreetRoadHW - 0.15, 3.4, tonedGravelMat, 0.020);
    _addDriveStub('TOWN_ALLEY_FAR_EAST',     73.4, 640.5, 73.4, townMainStreetZ(73.4) - SOUTH_RIVER_CFG.mainStreetRoadHW - 0.15, 3.8, tonedGravelMat, 0.020);

    // Shared InstancedMesh for all parking wheel stops (1 draw call)
    if (wheelStopSpots.length) {
      const wsIM = new THREE.InstancedMesh(wheelStopGeo, mats.concreteMat, wheelStopSpots.length);
      wsIM.name = 'TOWN_PARKING_WHEEL_STOPS';
      wsIM.castShadow = false;
      wsIM.receiveShadow = true;
      wsIM.frustumCulled = false;
      const dm = new THREE.Object3D();
      for (let i = 0; i < wheelStopSpots.length; i++) {
        const w = wheelStopSpots[i];
        dm.position.set(w.x, w.y, w.z);
        dm.rotation.set(0, w.ry, 0);
        dm.scale.set(1, 1, 1);
        dm.updateMatrix();
        wsIM.setMatrixAt(i, dm.matrix);
      }
      wsIM.instanceMatrix.needsUpdate = true;
      parcelRoot.add(wsIM);
    }

    root.add(parcelRoot);
  }

  // =========================================================================
  // LOCALIZED VALLEY MIST (RIVER, LAKE & PINE WOODS ONLY — ZERO CITY/TOWN FOG)
  // Single lightweight InstancedMesh of feathered low-lying mist ribbons.
  // =========================================================================
  let _srMistDummy = null;

  function _buildValleyMist(root) {
    const cfg = SOUTH_RIVER_CFG;
    if (!_srMistDummy) _srMistDummy = new THREE.Object3D();
    _srMistData.length = 0;

    // Procedural 256x256 grayscale radial alphaMap — strictly 0 outside r >= 0.42
    // so mipmaps never bleed non-zero alpha to quad borders at high altitude.
    const mistAlphaTex = _makeCanvasTex(256, (ctx, s) => {
      if (!ctx || !ctx.createImageData || !ctx.putImageData) return;
      const img = ctx.createImageData(s, s);
      const d = img.data;
      const ss = (a, b, x) => {
        const t = x <= a ? 0 : (x >= b ? 1 : (x - a) / (b - a));
        return t * t * (3 - 2 * t);
      };
      const vnoise = (fx, fy, seed) => {
        const ix = Math.floor(fx), iy = Math.floor(fy);
        const tx = fx - ix, ty = fy - iy;
        const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
        const a = _srPixNoise(ix, iy, seed) / 255;
        const b = _srPixNoise(ix + 1, iy, seed) / 255;
        const c = _srPixNoise(ix, iy + 1, seed) / 255;
        const e = _srPixNoise(ix + 1, iy + 1, seed) / 255;
        return (a + (b - a) * ux) + ((c + (e - c) * ux) - (a + (b - a) * ux)) * uy;
      };
      for (let y = 0; y < s; y++) {
        const v = (y + 0.5) / s - 0.5;
        const row = y * s;
        for (let x = 0; x < s; x++) {
          const u = (x + 0.5) / s - 0.5;
          const dist = Math.sqrt(u * u + v * v);
          let val = 0;
          if (dist < 0.42) {
            const env = 1.0 - ss(0.05, 0.42, dist);
            const softEnv = env * env;
            const n1 = vnoise(u * 5.2 + 3.1, v * 5.2 + 7.4, 911);
            const n2 = vnoise(u * 10.6 + 11.7, v * 10.6 + 2.3, 977);
            const fbm = n1 * 0.68 + n2 * 0.32;
            const wisp = 0.58 + fbm * 0.42;
            val = Math.round(Math.max(0, Math.min(255, softEnv * wisp * 235)));
          }
          const idx = (row + x) * 4;
          d[idx] = val;
          d[idx + 1] = val;
          d[idx + 2] = val;
          d[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }, false, 1, 1);
    if (mistAlphaTex) mistAlphaTex.wrapS = mistAlphaTex.wrapT = THREE.ClampToEdgeWrapping;

    const mistGeo = new THREE.PlaneGeometry(1, 1);
    mistGeo.rotateX(-Math.PI * 0.5); // horizontal low-lying vapor sheet

    const mistMat = new THREE.MeshBasicMaterial({
      color: 0xcad3d8,
      alphaMap: mistAlphaTex,
      transparent: true,
      opacity: _SR_MIST_BASE_OPACITY,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
    });
    _srMistMat = mistMat;
    _srMaterials.push(mistMat);

    // Deterministic PRNG for localized river/lake/pine-woods mist placement
    let mseed = 0x4d495354;
    const mrnd = () => {
      mseed = (mseed + 0x6D2B79F5) | 0;
      let t = Math.imul(mseed ^ (mseed >>> 15), 1 | mseed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const addMist = (x, y, z, sx, sz, speed, phase, bobAmp, shade, allowEastWoods) => {
      // Strict hard guard: never let mist encroach into town/city (x < 158, z < 690).
      // Localized east pine-woods pockets (x >= 162) stay strictly inside the shifted woods.
      let clampedZ = z;
      if (allowEastWoods) {
        const minX = 162.0 + sx * 0.5;
        if (x < minX) x = minX;
        const minWoodsZ = 616.0 + sz * 0.5;
        if (clampedZ < minWoodsZ) clampedZ = minWoodsZ;
      } else {
        const minZ = 690.0 + sz * 0.5;
        if (clampedZ < minZ) clampedZ = minZ;
      }
      _srMistData.push({
        baseX: x, baseY: y, baseZ: clampedZ,
        sx, sz, rotY: (mrnd() - 0.5) * 0.45,
        speed, phase, bobAmp, shade,
      });
    };

    // 1. River channel wisps (west -> bridge -> east widening, low over water)
    for (let i = 0; i < 16; i++) {
      const x = -195 + (i / 15) * 320 + (mrnd() - 0.5) * 14;
      const cz = southRiverCenterZ(x);
      const sx = 24 + mrnd() * 18;
      const sz = 12 + mrnd() * 9;
      const z = cz + (mrnd() - 0.5) * 14;
      const y = cfg.waterY + 0.55 + mrnd() * 0.85;
      addMist(x, y, z, sx, sz, 0.55 + mrnd() * 0.45, mrnd() * Math.PI * 2, 0.14, 0.94 + mrnd() * 0.06, false);
    }

    // 2. Eastern lake basin mist (broader calm vapor sheets floating above lake)
    for (let i = 0; i < 16; i++) {
      const ang = mrnd() * Math.PI * 2;
      const rad = Math.sqrt(mrnd()) * 0.82;
      const x = cfg.lakeCenterX + Math.cos(ang) * cfg.lakeRx * rad;
      const z = cfg.lakeCenterZ + Math.sin(ang) * cfg.lakeRz * rad;
      const sx = 30 + mrnd() * 24;
      const sz = 20 + mrnd() * 16;
      const y = cfg.waterY + 0.70 + mrnd() * 1.15;
      addMist(x, y, z, sx, sz, 0.38 + mrnd() * 0.34, mrnd() * Math.PI * 2, 0.18, 0.90 + mrnd() * 0.10, false);
    }

    // 3. Pine-woods floor mist (localized to valley river/lake banks & east pine forest only)
    const woodsSpecs = [
      { x0: -125, x1: -28, z0: 704, z1: 812, n: 6, east: false },
      { x0:   28, x1:  85, z0: 802, z1: 842, n: 4, east: false },
      { x0:  218, x1: 270, z0: 734, z1: 832, n: 4, east: false },
      { x0:  102, x1: 210, z0: 826, z1: 858, n: 2, east: false },
      { x0:  184, x1: 256, z0: 626, z1: 682, n: 9, east: true  }, // East pine forest floor wisps
    ];
    for (const wz of woodsSpecs) {
      for (let k = 0; k < wz.n; k++) {
        const x = wz.x0 + mrnd() * (wz.x1 - wz.x0);
        const z = wz.z0 + mrnd() * (wz.z1 - wz.z0);
        const h = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
        const sx = wz.east ? (15 + mrnd() * 11) : (22 + mrnd() * 16);
        const sz = wz.east ? (11 + mrnd() * 8) : (16 + mrnd() * 12);
        const y = wz.east ? (h + 0.68 + mrnd() * 0.85) : Math.max(cfg.waterY + 0.9, h + 0.95 + mrnd() * 1.15);
        addMist(x, y, z, sx, sz, 0.22 + mrnd() * 0.22, mrnd() * Math.PI * 2, 0.10, 0.82 + mrnd() * 0.12, wz.east);
      }
    }

    if (!_srMistData.length) return;
    const mistIM = new THREE.InstancedMesh(mistGeo, mistMat, _srMistData.length);
    mistIM.name = 'SOUTH_RIVER_VALLEY_MIST';
    mistIM.renderOrder = 3;
    mistIM.frustumCulled = false;

    const col = new THREE.Color();
    for (let i = 0; i < _srMistData.length; i++) {
      const m = _srMistData[i];
      _srMistDummy.position.set(m.baseX, m.baseY, m.baseZ);
      _srMistDummy.rotation.set(0, m.rotY, 0);
      _srMistDummy.scale.set(m.sx, 1, m.sz);
      _srMistDummy.updateMatrix();
      mistIM.setMatrixAt(i, _srMistDummy.matrix);
      col.setRGB(m.shade * 0.97, m.shade * 0.98, m.shade * 1.00);
      mistIM.setColorAt(i, col);
    }
    mistIM.instanceMatrix.needsUpdate = true;
    if (mistIM.instanceColor) mistIM.instanceColor.needsUpdate = true;
    root.add(mistIM);
    _srMistIM = mistIM;
  }

  function disposeSouthRiver() {
    if (typeof disposeEastForest === 'function') disposeEastForest();
    if (typeof disposeBandFill === 'function') disposeBandFill();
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
    _srMistIM = null;
    _srMistMat = null;
    _srMistData.length = 0;

    for (const t of _srTextures) { try { t.dispose(); } catch (_) {} }
    _srTextures.length = 0;
    for (const m of _srMaterials) {
      if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
        MAT_PIPELINE_SYNC_MATS.delete(m);
      }
      try { m.dispose(); } catch (_) {}
    }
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

  const _srTkAnchors = {
    trashCans: [],
    cones: [],
    townTrees: [],
    riverTrees: [],
    riverRocks: [],
  };

  function initSouthRiver() {
    if (typeof scene === 'undefined' || !scene || typeof THREE === 'undefined') return null;
    disposeSouthRiver();
    _srTkAnchors.trashCans.length = 0;
    _srTkAnchors.cones.length = 0;
    _srTkAnchors.townTrees.length = 0;
    _srTkAnchors.riverTrees.length = 0;
    _srTkAnchors.riverRocks.length = 0;

    const root = new THREE.Group();
    root.name = 'SOUTH_RIVER_OUTSKIRTS_ROOT';
    root.userData.isBaseSurface = true;

    const mats = _buildBridgeMaterials();
    _buildWaterMesh(root);
    _buildBridgeAndRoads(root, mats);
    _buildTownParcels(root, mats);
    if (typeof buildSouthTown === 'function') {
      buildSouthTown(root, mats, {
        materials: _srMaterials,
        textures: _srTextures,
        addColliderBox: _addColliderBox,
        addYawColliderBox: _addYawColliderBox,
        makeCanvasTex: _makeCanvasTex,
        applyGrit: _srApplyGrit,
        hash: _hash,
        groundY: _groundY,
        tkAnchors: _srTkAnchors,
      });
    }
    if (typeof buildBandFill === 'function') {
      buildBandFill(root, mats, {
        makeCanvasTex: _makeCanvasTex,
        applyGrit: _srApplyGrit,
        hash: _hash,
        groundY: _groundY,
      });
    }
    _buildShorelineNature(root);
    if (typeof buildEastForest === 'function') {
      buildEastForest(root, mats, {
        materials: _srMaterials,
        textures: _srTextures,
        addColliderBox: _addColliderBox,
        addYawColliderBox: _addYawColliderBox,
        makeCanvasTex: _makeCanvasTex,
        hash: _hash,
        groundY: _groundY,
      });
    }
    _buildBridgeStorytelling(root, mats);
    _buildRiverTkProps(root, mats);
    _buildNorthThresholdOccupation(root, mats);
    _buildValleyMist(root);

    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
      for (let i = 0; i < _srMaterials.length; i++) {
        const m = _srMaterials[i];
        if (!m || !m.isMeshStandardMaterial) continue;
        if (!m.userData) m.userData = {};
        if (m.userData.pbrEnvScale == null) {
          m.userData.pbrEnvScale = (m.envMapIntensity != null ? m.envMapIntensity : 0.30) / 0.73;
        }
        MAT_PIPELINE_SYNC_MATS.add(m);
      }
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }

    scene.add(root);
    _srRoot = root;
    return root;
  }

  // Lightweight single-pass water + localized valley mist animation (zero per-frame allocations)
  function updateSouthRiver(dt, time) {
    const h = Math.min(0.05, Math.max(0, dt || 0));
    const t = time || 0;
    if (_srWaterNormalTex && _srWaterMat) {
      _srWaterUniforms.uWaterTime.value = t;
      if (_srWaterRoughTex) {
        _srWaterRoughTex.offset.x = (_srWaterRoughTex.offset.x - h * 0.026) % 1;
        _srWaterRoughTex.offset.y = (_srWaterRoughTex.offset.y - h * 0.011) % 1;
      }
      const ns = 0.52 + Math.sin(t * 0.85) * 0.08;
      _srWaterMat.normalScale.set(ns, ns * 0.92);
    }

    if (_srMistIM && _srMistData.length) {
      let camY = 2.0;
      if (typeof camera !== 'undefined' && camera && camera.position && Number.isFinite(camera.position.y)) {
        camY = camera.position.y;
      } else if (typeof player !== 'undefined' && player && player.pos && Number.isFinite(player.pos.y)) {
        camY = player.pos.y;
      }
      const mt = Math.max(0, Math.min(1, (camY - 14.0) / (52.0 - 14.0)));
      const altFade = 1.0 - (mt * mt * (3.0 - 2.0 * mt));
      const targetOp = _SR_MIST_BASE_OPACITY * altFade;
      if (_srMistMat) _srMistMat.opacity = targetOp;
      const showMist = targetOp > 0.004;
      _srMistIM.visible = showMist;
      if (showMist) {
        for (let i = 0; i < _srMistData.length; i++) {
          const m = _srMistData[i];
          const driftX = Math.sin(t * 0.08 * m.speed + m.phase) * 5.2;
          const bobY = Math.sin(t * 0.24 + m.phase) * m.bobAmp;
          const breathe = 1.0 + Math.sin(t * 0.16 + m.phase * 1.3) * 0.055;
          _srMistDummy.position.set(m.baseX + driftX, m.baseY + bobY, m.baseZ);
          _srMistDummy.rotation.set(0, m.rotY + Math.sin(t * 0.06 + m.phase) * 0.05, 0);
          _srMistDummy.scale.set(m.sx * breathe, 1, m.sz * (2.0 - breathe));
          _srMistDummy.updateMatrix();
          _srMistIM.setMatrixAt(i, _srMistDummy.matrix);
        }
        _srMistIM.instanceMatrix.needsUpdate = true;
      }
    }
  }

  global.SOUTH_TOWN_TK_ANCHORS = _srTkAnchors;
  global.initSouthRiver = initSouthRiver;
  global.disposeSouthRiver = disposeSouthRiver;
  global.updateSouthRiver = updateSouthRiver;
  if (typeof globalThis !== 'undefined') {
    globalThis.SOUTH_RIVER_CFG = SOUTH_RIVER_CFG;
    globalThis.SOUTH_RIVER_TOWN_ROADS = SOUTH_RIVER_TOWN_ROADS;
    globalThis.SOUTH_RIVER_TOWN_PARCELS = SOUTH_RIVER_TOWN_PARCELS;
    globalThis.SOUTH_TOWN_TK_ANCHORS = _srTkAnchors;
    globalThis.southRiverCenterZ = southRiverCenterZ;
    globalThis.southRiverCarve = southRiverCarve;
    globalThis.southRiverBridgeRoadY = southRiverBridgeRoadY;
    globalThis.southRiverSurfaceY = southRiverSurfaceY;
    globalThis.townMainStreetZ = townMainStreetZ;
    globalThis.townConnectorX = townConnectorX;
    globalThis.initSouthRiver = initSouthRiver;
    globalThis.disposeSouthRiver = disposeSouthRiver;
    globalThis.updateSouthRiver = updateSouthRiver;
  }
})(typeof window !== 'undefined' ? window : globalThis);

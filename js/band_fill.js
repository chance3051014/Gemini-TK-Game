// ============================================================================
// band_fill.js — Standalone Band 1-3 (z = 315..696) Grounding, Road Closures,
//                Block-Interior Pads & Varied Low-Rise Filler Architecture
//
// Design goals:
//   - Close/cap bare ladder dead-end cross-roads in Bands 1-3 using perimeter
//     connector lanes and rounded cul-de-sac / industrial turnaround courts.
//   - Eliminate blank grass voids across Band 1-3 block interiors with grounded
//     asphalt parking lots (with stall markings), concrete courtyards, gravel
//     utility aprons, and curbed park/lawn strips with paved walking paths.
//   - Populate empty parcel slots with non-overlapping low-rise filler
//     buildings matching each band's height range (Band 1: 1-2F cottages/sheds/
//     shops; Band 2: 1-2F strip bays/garages; Band 3: 1-3F brick workshops/
//     warehouses) with varied wall/roof palettes and rooftop silhouettes.
//   - Performance-safe: pure InstancedMesh batching + lightweight STATIC_AABBS
//     for player walk blocking, ZERO eager Cannon.js bodies.
// ============================================================================

(function (global) {
  'use strict';

  // ---- Road Closures: Perimeter Connectors & Cul-de-Sac Turnaround Caps ----
  const BAND_FILL_CONNECTORS = [
    // Close Band 1-2 east/west ladder ends by extending loop roads from z=516 to z=568
    { id: 'bf_west_loop_b1',   roadHW: 4.2, vergeW: 1.5, pts: [[-84, 516], [-84, 568]] },
    { id: 'bf_east_loop_b1',   roadHW: 4.2, vergeW: 1.5, pts: [[84, 516],  [84, 568]] },
    // West Band 1 perimeter drop lane connecting (-84, 568) cleanly to Main St west of TM-06
    { id: 'bf_west_town_drop', roadHW: 3.6, vergeW: 1.4, pts: [[-84, 568], [-96, 578], [-102, 608], [-102, 658]] },
  ];

  const BAND_FILL_TURNAROUNDS = [
    // Band 1 corner fillets where loop meets North Pine Ln (z=568)
    { id: 'bf_corner_b1_w', x: -85.0, z: 568.0, r: 6.2, curbW: 1.3, islandR: 0,   style: 'corner' },
    { id: 'bf_corner_b1_e', x:  85.5, z: 568.0, r: 7.4, curbW: 1.4, islandR: 2.2, style: 'culdesac' },
    // Band 2 south cross-road stubs (z=516, x=±98)
    { id: 'bf_cap_b2s_w',   x: -98.0, z: 516.0, r: 8.6, curbW: 1.5, islandR: 2.8, style: 'culdesac' },
    { id: 'bf_cap_b2s_e',   x:  98.0, z: 516.0, r: 8.6, curbW: 1.5, islandR: 2.8, style: 'culdesac' },
    // Band 2/3 mid-strip cross-road stubs (z=424, x=±104)
    { id: 'bf_cap_b23_w',   x: -104.0, z: 424.0, r: 9.4, curbW: 1.6, islandR: 0,  style: 'court' },
    { id: 'bf_cap_b23_e',   x:  104.0, z: 424.0, r: 9.4, curbW: 1.6, islandR: 0,  style: 'court' },
    // Band 3 utility cross-road stubs (z=326, x=±104)
    { id: 'bf_cap_b3_w',    x: -104.0, z: 326.0, r: 9.6, curbW: 1.6, islandR: 0,  style: 'court' },
    { id: 'bf_cap_b3_e',    x:  104.0, z: 326.0, r: 9.6, curbW: 1.6, islandR: 0,  style: 'court' },
    // Far-west River-Town Main Street cul-de-sac cap (leaves East Forest end at +148 untouched)
    { id: 'bf_cap_main_w',  x: -148.0, z: 662.6, r: 8.8, curbW: 1.6, islandR: 2.6, style: 'culdesac' },
  ];

  // ---- Block-Interior Ground Coverage Pads (Bands 1-3, z = 333..684) ----
  // Kinds: 'asphalt_lot' (with painted parking stalls), 'concrete_yard',
  //        'gravel_yard', 'park_lawn' (curbed green strip + paved walking path)
  const BAND_FILL_GROUND_PADS = [
    // === BAND 3 (z = 332..418): Industrial concrete, freight asphalt lots & gravel yards ===
    { id: 'pad_b3_nw_out', band: 3, kind: 'concrete_yard', x: -67.5, z: 353.0, w: 19.0, d: 38.0 },
    { id: 'pad_b3_sw_out', band: 3, kind: 'asphalt_lot',   x: -66.0, z: 394.0, w: 22.0, d: 42.0, stalls: 'z' },
    { id: 'pad_b3_nw_in',  band: 3, kind: 'asphalt_lot',   x: -18.0, z: 351.0, w: 17.0, d: 34.0, stalls: 'z' },
    { id: 'pad_b3_sw_in',  band: 3, kind: 'gravel_yard',   x: -15.5, z: 392.0, w: 11.5, d: 44.0 },
    { id: 'pad_b3_sw_s',   band: 3, kind: 'asphalt_lot',   x: -42.0, z: 410.5, w: 46.0, d: 13.0, stalls: 'x' },
    { id: 'pad_b3_ne_in',  band: 3, kind: 'concrete_yard', x:  18.5, z: 353.0, w: 18.0, d: 38.0 },
    { id: 'pad_b3_se_in',  band: 3, kind: 'asphalt_lot',   x:  17.0, z: 394.0, w: 15.0, d: 40.0, stalls: 'z' },
    { id: 'pad_b3_ne_out', band: 3, kind: 'gravel_yard',   x:  66.5, z: 353.0, w: 21.0, d: 38.0 },
    { id: 'pad_b3_se_out', band: 3, kind: 'concrete_yard', x:  66.0, z: 394.0, w: 22.0, d: 42.0 },
    { id: 'pad_b3_se_s',   band: 3, kind: 'gravel_yard',   x:  42.0, z: 409.5, w: 44.0, d: 14.0 },
    // Band 3 outer flanks beyond loops (grounding the capped turnaround courts)
    { id: 'pad_b3_flank_w1', band: 3, kind: 'gravel_yard',   x: -108.0, z: 355.0, w: 32.0, d: 34.0 },
    { id: 'pad_b3_flank_w2', band: 3, kind: 'concrete_yard', x: -108.0, z: 393.0, w: 32.0, d: 36.0 },
    { id: 'pad_b3_flank_e1', band: 3, kind: 'concrete_yard', x:  108.0, z: 355.0, w: 32.0, d: 34.0 },
    { id: 'pad_b3_flank_e2', band: 3, kind: 'gravel_yard',   x:  108.0, z: 393.0, w: 32.0, d: 36.0 },

    // === BAND 2 (z = 430..510): Commercial strip parking, courtyards & greenbelt walks ===
    { id: 'pad_b2_nw_walk', band: 2, kind: 'park_lawn',     x: -69.0, z: 445.0, w: 16.0, d: 26.0, pathAxis: 'z' },
    { id: 'pad_b2_nw_in',   band: 2, kind: 'park_lawn',     x: -16.5, z: 445.0, w: 14.0, d: 26.0, pathAxis: 'z' },
    { id: 'pad_b2_sw_out',  band: 2, kind: 'asphalt_lot',   x: -64.5, z: 484.0, w: 25.0, d: 48.0, stalls: 'z' },
    { id: 'pad_b2_sw_in',   band: 2, kind: 'concrete_yard', x: -16.0, z: 484.0, w: 13.0, d: 46.0 },
    { id: 'pad_b2_sw_s',    band: 2, kind: 'asphalt_lot',   x: -41.0, z: 501.0, w: 38.0, d: 15.0, stalls: 'x' },
    { id: 'pad_b2_ne_n',    band: 2, kind: 'asphalt_lot',   x:  44.0, z: 440.5, w: 66.0, d: 18.0, stalls: 'x' },
    { id: 'pad_b2_e_out',   band: 2, kind: 'concrete_yard', x:  65.5, z: 472.0, w: 23.0, d: 42.0 },
    { id: 'pad_b2_se_walk', band: 2, kind: 'park_lawn',     x:  68.5, z: 499.0, w: 17.0, d: 18.0, pathAxis: 'x' },
    { id: 'pad_b2_se_in',   band: 2, kind: 'park_lawn',     x:  17.0, z: 497.5, w: 14.0, d: 21.0, pathAxis: 'z' },
    // Band 2 outer flanks beyond loops
    { id: 'pad_b2_flank_w1', band: 2, kind: 'concrete_yard', x: -106.0, z: 452.0, w: 28.0, d: 34.0 },
    { id: 'pad_b2_flank_w2', band: 2, kind: 'asphalt_lot',   x: -106.0, z: 490.0, w: 28.0, d: 34.0, stalls: 'z' },
    { id: 'pad_b2_flank_e1', band: 2, kind: 'asphalt_lot',   x:  106.0, z: 452.0, w: 28.0, d: 34.0, stalls: 'z' },
    { id: 'pad_b2_flank_e2', band: 2, kind: 'concrete_yard', x:  106.0, z: 490.0, w: 28.0, d: 34.0 },

    // === BAND 1 (z = 522..684): Quiet river-town yards, courtyards & pocket park strips ===
    // North Band 1 blocks (z = 523..562, between Greenbelt South Ave & North Pine Ln)
    { id: 'pad_b1_nw_out',  band: 1, kind: 'gravel_yard',   x: -64.0, z: 543.0, w: 26.0, d: 36.0 },
    { id: 'pad_b1_nw_n',    band: 1, kind: 'park_lawn',     x: -38.0, z: 532.5, w: 22.0, d: 16.0, pathAxis: 'x' },
    { id: 'pad_b1_nw_in',   band: 1, kind: 'concrete_yard', x: -18.0, z: 543.0, w: 17.0, d: 36.0 },
    { id: 'pad_b1_ne_in',   band: 1, kind: 'concrete_yard', x:  18.0, z: 543.0, w: 17.0, d: 36.0 },
    { id: 'pad_b1_ne_n',    band: 1, kind: 'park_lawn',     x:  38.0, z: 532.5, w: 22.0, d: 16.0, pathAxis: 'x' },
    { id: 'pad_b1_ne_out',  band: 1, kind: 'gravel_yard',   x:  64.0, z: 543.0, w: 26.0, d: 36.0 },
    // Mid Band 1 blocks (z = 574..602, between North Pine Ln & creek/mill lanes)
    { id: 'pad_b1_mw_out',  band: 1, kind: 'gravel_yard',   x: -70.0, z: 589.0, w: 28.0, d: 26.0 },
    { id: 'pad_b1_mw_in',   band: 1, kind: 'concrete_yard', x: -21.5, z: 587.0, w: 19.0, d: 24.0 },
    { id: 'pad_b1_me_in',   band: 1, kind: 'park_lawn',     x:  19.5, z: 585.5, w: 20.0, d: 21.0, pathAxis: 'x' },
    { id: 'pad_b1_me_out',  band: 1, kind: 'gravel_yard',   x:  71.0, z: 591.0, w: 32.0, d: 30.0 },
    // Core Band 1 interior courtyards (z = 610..635, behind Main St storefronts)
    { id: 'pad_b1_core_c',  band: 1, kind: 'concrete_yard', x:  18.5, z: 622.0, w: 28.0, d: 20.0 },
    { id: 'pad_b1_core_w',  band: 1, kind: 'gravel_yard',   x: -39.0, z: 623.0, w: 24.0, d: 16.0 },
    { id: 'pad_b1_core_e',  band: 1, kind: 'gravel_yard',   x:  72.0, z: 623.0, w: 34.0, d: 24.0 },
    // Far-west Band 1 lots framing the west Main St cul-de-sac
    { id: 'pad_b1_far_w1',  band: 1, kind: 'gravel_yard',   x: -124.0, z: 636.0, w: 32.0, d: 32.0 },
    { id: 'pad_b1_far_w2',  band: 1, kind: 'gravel_yard',   x: -112.0, z: 677.5, w: 36.0, d: 14.0 },
    // East-main buffer lot safely west of East Forest (x = 100..124, z = 634..654)
    { id: 'pad_b1_east_buf', band: 1, kind: 'gravel_yard',  x: 112.0, z: 642.0, w: 22.0, d: 22.0 },
  ];

  // ---- Varied Low-Rise Filler Buildings (Bands 1-3) ----
  // Wall styles: 'brick' | 'clapboard' | 'stucco' | 'cinderblock'
  // Roof styles: 'gable' | 'flat'
  // Palette hex tints vary per structure so aerial views read architectural & non-repetitive.
  const BAND_FILL_BUILDINGS = [
    // =========================================================================
    // BAND 3: UTILITY & AUTO EDGE (z = 332..418, 1-3F brick & cinderblock warehouses)
    // =========================================================================
    { id: 'BF3-01', band: 3, x: -67.5, z: 344.0, w: 14.0, d: 12.0, h: 9.2,  rotY: 0, wall: 'brick',       wallCol: 0xb66852, roof: 'flat',  roofCol: 0x3b3f44, ac: 3, skylight: 1 },
    { id: 'BF3-02', band: 3, x: -68.5, z: 360.5, w: 11.5, d: 11.0, h: 6.4,  rotY: 0, wall: 'cinderblock', wallCol: 0xaab0b4, roof: 'flat',  roofCol: 0x4b4e52, ac: 2, skylight: 1 },
    { id: 'BF3-03', band: 3, x: -69.0, z: 386.0, w: 11.5, d: 15.0, h: 8.6,  rotY: 0, wall: 'brick',       wallCol: 0x9c5947, roof: 'flat',  roofCol: 0x363a3f, ac: 3, skylight: 2 },
    { id: 'BF3-04', band: 3, x: -69.0, z: 409.5, w: 11.5, d:  8.5, h: 5.8,  rotY: 0, wall: 'cinderblock', wallCol: 0x949aa0, roof: 'flat',  roofCol: 0x45494e, ac: 2, skylight: 0 },
    { id: 'BF3-05', band: 3, x: -18.5, z: 345.0, w: 11.5, d: 13.0, h: 8.8,  rotY: 0, wall: 'brick',       wallCol: 0xa8604a, roof: 'flat',  roofCol: 0x3a3e42, ac: 2, skylight: 1 },
    { id: 'BF3-06', band: 3, x: -18.0, z: 362.0, w: 10.5, d: 10.0, h: 5.6,  rotY: 0, wall: 'cinderblock', wallCol: 0xb4b1aa, roof: 'flat',  roofCol: 0x4f4c48, ac: 2, skylight: 0 },
    { id: 'BF3-07', band: 3, x: -38.0, z: 410.5, w: 16.0, d:  8.5, h: 5.4,  rotY: 0, wall: 'brick',       wallCol: 0x8f5646, roof: 'flat',  roofCol: 0x3e4146, ac: 2, skylight: 1 },
    { id: 'BF3-08', band: 3, x:  18.5, z: 345.0, w: 12.0, d: 14.0, h: 9.6,  rotY: 0, wall: 'brick',       wallCol: 0xb26d54, roof: 'flat',  roofCol: 0x35393e, ac: 3, skylight: 1 },
    { id: 'BF3-09', band: 3, x:  18.5, z: 364.5, w: 11.0, d: 11.0, h: 6.2,  rotY: 0, wall: 'cinderblock', wallCol: 0x9ca3a8, roof: 'flat',  roofCol: 0x4a4d52, ac: 2, skylight: 1 },
    { id: 'BF3-10', band: 3, x:  17.0, z: 392.0, w: 10.5, d: 15.0, h: 7.4,  rotY: 0, wall: 'brick',       wallCol: 0x9b5d4b, roof: 'flat',  roofCol: 0x3d4045, ac: 2, skylight: 1 },
    { id: 'BF3-11', band: 3, x:  66.5, z: 345.0, w: 14.0, d: 13.0, h: 8.4,  rotY: 0, wall: 'cinderblock', wallCol: 0xa8a59e, roof: 'flat',  roofCol: 0x43474c, ac: 3, skylight: 1 },
    { id: 'BF3-12', band: 3, x:  67.0, z: 365.0, w: 14.0, d: 12.0, h: 6.0,  rotY: 0, wall: 'brick',       wallCol: 0xa45d46, roof: 'gable', roofCol: 0x474f56, ac: 1, skylight: 0 },
    { id: 'BF3-13', band: 3, x:  68.5, z: 387.0, w: 12.0, d: 15.0, h: 9.8,  rotY: 0, wall: 'brick',       wallCol: 0x8e5242, roof: 'flat',  roofCol: 0x34383d, ac: 3, skylight: 2 },
    { id: 'BF3-14', band: 3, x:  67.0, z: 409.5, w: 13.5, d:  8.5, h: 5.5,  rotY: 0, wall: 'cinderblock', wallCol: 0xb2afa8, roof: 'flat',  roofCol: 0x494c50, ac: 2, skylight: 0 },
    // Band 3 outer flank workshops framing the capped turnarounds (beyond x=±90)
    { id: 'BF3-15', band: 3, x: -107.0, z: 353.0, w: 18.0, d: 14.0, h: 8.2, rotY: 0, wall: 'brick',       wallCol: 0xa15e49, roof: 'flat',  roofCol: 0x3b3f44, ac: 3, skylight: 1 },
    { id: 'BF3-16', band: 3, x: -107.0, z: 392.0, w: 18.0, d: 16.0, h: 7.0, rotY: 0, wall: 'cinderblock', wallCol: 0x9aa0a4, roof: 'gable', roofCol: 0x4c5156, ac: 1, skylight: 0 },
    { id: 'BF3-17', band: 3, x:  107.0, z: 353.0, w: 18.0, d: 14.0, h: 8.8, rotY: 0, wall: 'brick',       wallCol: 0xb2664d, roof: 'flat',  roofCol: 0x373b40, ac: 3, skylight: 2 },
    { id: 'BF3-18', band: 3, x:  107.0, z: 392.0, w: 18.0, d: 16.0, h: 6.6, rotY: 0, wall: 'cinderblock', wallCol: 0xadaaa2, roof: 'flat',  roofCol: 0x45494e, ac: 2, skylight: 1 },

    // =========================================================================
    // BAND 2: COMMERCIAL STRIP & GREENBELT GAP (z = 430..510, 1-2F strip bays/garages)
    // =========================================================================
    { id: 'BF2-01', band: 2, x: -68.5, z: 468.0, w: 12.0, d: 14.0, h: 5.8,  rotY: 0, wall: 'stucco', wallCol: 0xd4ccbe, roof: 'flat',  roofCol: 0x464a4f, ac: 2, skylight: 1 },
    { id: 'BF2-02', band: 2, x: -68.0, z: 494.0, w: 12.5, d: 13.0, h: 4.8,  rotY: 0, wall: 'brick',  wallCol: 0xb46c54, roof: 'flat',  roofCol: 0x3d4146, ac: 2, skylight: 0 },
    { id: 'BF2-03', band: 2, x: -40.0, z: 502.0, w: 18.0, d:  9.5, h: 4.6,  rotY: 0, wall: 'stucco', wallCol: 0xc9c2b4, roof: 'flat',  roofCol: 0x4d4a46, ac: 2, skylight: 1 },
    { id: 'BF2-04', band: 2, x: -16.5, z: 482.0, w:  9.0, d: 14.0, h: 4.5,  rotY: 0, wall: 'clapboard', wallCol: 0x8a9aa4, roof: 'flat', roofCol: 0x3f444a, ac: 1, skylight: 0 },
    { id: 'BF2-05', band: 2, x:  22.0, z: 440.0, w: 14.0, d: 11.0, h: 5.6,  rotY: 0, wall: 'brick',  wallCol: 0xa8644f, roof: 'flat',  roofCol: 0x3a3e44, ac: 2, skylight: 1 },
    { id: 'BF2-06', band: 2, x:  44.0, z: 440.0, w: 18.0, d: 11.0, h: 4.9,  rotY: 0, wall: 'stucco', wallCol: 0xd8d0c2, roof: 'flat',  roofCol: 0x4b4e53, ac: 3, skylight: 1 },
    { id: 'BF2-07', band: 2, x:  66.5, z: 441.0, w: 13.5, d: 12.0, h: 6.4,  rotY: 0, wall: 'brick',  wallCol: 0x9b5a49, roof: 'flat',  roofCol: 0x3b3e42, ac: 2, skylight: 0 },
    { id: 'BF2-08', band: 2, x:  68.5, z: 462.0, w: 11.5, d: 13.0, h: 5.4,  rotY: 0, wall: 'stucco', wallCol: 0x9aa3a8, roof: 'flat',  roofCol: 0x45494e, ac: 2, skylight: 1 },
    { id: 'BF2-09', band: 2, x:  68.5, z: 479.0, w: 11.5, d: 10.0, h: 4.6,  rotY: 0, wall: 'clapboard', wallCol: 0xc2b69e, roof: 'gable', roofCol: 0x485258, ac: 1, skylight: 0 },
    // Band 2 outer flank bays framing capped turnarounds
    { id: 'BF2-10', band: 2, x: -105.0, z: 452.0, w: 16.0, d: 14.0, h: 5.6, rotY: 0, wall: 'stucco', wallCol: 0xcbc4b8, roof: 'flat',  roofCol: 0x44484d, ac: 2, skylight: 1 },
    { id: 'BF2-11', band: 2, x: -105.0, z: 488.0, w: 16.0, d: 16.0, h: 6.2, rotY: 0, wall: 'brick',  wallCol: 0xad654e, roof: 'flat',  roofCol: 0x3b3f44, ac: 2, skylight: 1 },
    { id: 'BF2-12', band: 2, x:  105.0, z: 452.0, w: 16.0, d: 14.0, h: 5.2, rotY: 0, wall: 'brick',  wallCol: 0x9c5e4b, roof: 'flat',  roofCol: 0x3d4146, ac: 2, skylight: 0 },
    { id: 'BF2-13', band: 2, x:  105.0, z: 488.0, w: 16.0, d: 15.0, h: 6.0, rotY: 0, wall: 'stucco', wallCol: 0xd2cabd, roof: 'gable', roofCol: 0x4d5459, ac: 1, skylight: 0 },

    // =========================================================================
    // BAND 1: RIVER TOWN CORE (z = 522..684, 1-2F cottages, sheds & small shops)
    // =========================================================================
    // North of North Pine Residential Ln (z = 523..562)
    { id: 'BF1-01', band: 1, x: -65.0, z: 534.0, w: 13.0, d: 10.0, h: 4.4,  rotY: 0, wall: 'clapboard', wallCol: 0xd8d1c2, roof: 'gable', roofCol: 0x4a5056, ac: 0, skylight: 0 },
    { id: 'BF1-02', band: 1, x: -64.0, z: 552.0, w: 12.0, d:  9.5, h: 5.8,  rotY: 0, wall: 'clapboard', wallCol: 0x93a198, roof: 'gable', roofCol: 0x444c47, ac: 0, skylight: 0 },
    { id: 'BF1-03', band: 1, x: -18.5, z: 534.0, w: 11.0, d:  9.5, h: 4.8,  rotY: 0, wall: 'brick',     wallCol: 0xb06c55, roof: 'flat',  roofCol: 0x42454a, ac: 1, skylight: 0 },
    { id: 'BF1-04', band: 1, x: -18.5, z: 552.0, w: 11.5, d: 10.0, h: 6.0,  rotY: 0, wall: 'clapboard', wallCol: 0xc9bea8, roof: 'gable', roofCol: 0x4d4640, ac: 0, skylight: 0 },
    { id: 'BF1-05', band: 1, x:  18.5, z: 534.0, w: 11.5, d:  9.5, h: 4.6,  rotY: 0, wall: 'clapboard', wallCol: 0x8c9ca6, roof: 'gable', roofCol: 0x434a52, ac: 0, skylight: 0 },
    { id: 'BF1-06', band: 1, x:  18.5, z: 552.0, w: 11.0, d: 10.0, h: 5.6,  rotY: 0, wall: 'brick',     wallCol: 0xa4624c, roof: 'flat',  roofCol: 0x3e4146, ac: 1, skylight: 0 },
    { id: 'BF1-07', band: 1, x:  64.5, z: 534.0, w: 13.0, d: 10.0, h: 5.4,  rotY: 0, wall: 'clapboard', wallCol: 0xd2c9b8, roof: 'gable', roofCol: 0x524942, ac: 0, skylight: 0 },
    { id: 'BF1-08', band: 1, x:  64.5, z: 552.0, w: 12.0, d:  9.5, h: 4.0,  rotY: 0, wall: 'clapboard', wallCol: 0x9aa494, roof: 'gable', roofCol: 0x444c4a, ac: 0, skylight: 0 },
    // Between North Pine Ln (z=568) and Creek/Mill lanes (z=602..610)
    { id: 'BF1-09', band: 1, x: -69.0, z: 584.0, w: 12.5, d: 10.0, h: 4.6,  rotY: 0, wall: 'clapboard', wallCol: 0xcbc1ae, roof: 'gable', roofCol: 0x4c4743, ac: 0, skylight: 0 },
    { id: 'BF1-10', band: 1, x: -72.0, z: 598.0, w:  9.5, d:  7.5, h: 3.5,  rotY: 0, wall: 'clapboard', wallCol: 0x8b958b, roof: 'gable', roofCol: 0x505558, ac: 0, skylight: 0 },
    { id: 'BF1-11', band: 1, x: -24.0, z: 585.0, w:  9.5, d:  9.0, h: 5.6,  rotY: 0, wall: 'brick',     wallCol: 0xb26d56, roof: 'flat',  roofCol: 0x3f4348, ac: 1, skylight: 0 },
    { id: 'BF1-12', band: 1, x:  19.5, z: 585.0, w: 11.0, d:  9.0, h: 4.5,  rotY: 0, wall: 'clapboard', wallCol: 0xd9d2c4, roof: 'gable', roofCol: 0x495156, ac: 0, skylight: 0 },
    { id: 'BF1-13', band: 1, x:  66.0, z: 585.0, w: 13.0, d: 10.0, h: 5.4,  rotY: 0, wall: 'clapboard', wallCol: 0x92a0a6, roof: 'gable', roofCol: 0x424a50, ac: 0, skylight: 0 },
    { id: 'BF1-14', band: 1, x:  83.0, z: 590.0, w: 10.0, d:  8.5, h: 3.8,  rotY: 0, wall: 'clapboard', wallCol: 0xc4b59d, roof: 'gable', roofCol: 0x554940, ac: 0, skylight: 0 },
    // Behind Main St storefronts (z = 612..635)
    { id: 'BF1-15', band: 1, x:  12.0, z: 620.0, w: 10.5, d:  9.0, h: 4.6,  rotY: 0, wall: 'brick',     wallCol: 0xa6634e, roof: 'flat',  roofCol: 0x404448, ac: 1, skylight: 0 },
    { id: 'BF1-16', band: 1, x:  28.0, z: 622.0, w: 10.0, d:  8.5, h: 4.2,  rotY: 0, wall: 'clapboard', wallCol: 0xd5cebf, roof: 'gable', roofCol: 0x494f54, ac: 0, skylight: 0 },
    { id: 'BF1-17', band: 1, x: -40.0, z: 623.0, w: 11.0, d:  8.5, h: 4.2,  rotY: 0, wall: 'clapboard', wallCol: 0x98a296, roof: 'gable', roofCol: 0x4a4844, ac: 0, skylight: 0 },
    { id: 'BF1-18', band: 1, x:  62.0, z: 622.0, w: 12.0, d:  9.5, h: 5.2,  rotY: 0, wall: 'clapboard', wallCol: 0xcabfa8, roof: 'gable', roofCol: 0x444b52, ac: 0, skylight: 0 },
    { id: 'BF1-19', band: 1, x:  80.0, z: 620.0, w: 11.0, d:  9.5, h: 4.0,  rotY: 0, wall: 'brick',     wallCol: 0x9c5b48, roof: 'flat',  roofCol: 0x3e4246, ac: 1, skylight: 0 },
    // Far-west Main St cottages & lakeside/riverfront sheds (safely west of TM-06 & RF-02)
    { id: 'BF1-20', band: 1, x: -118.0, z: 636.0, w: 13.0, d: 10.0, h: 5.0, rotY: 0, wall: 'clapboard', wallCol: 0xd6cfc0, roof: 'gable', roofCol: 0x4c5256, ac: 0, skylight: 0 },
    { id: 'BF1-21', band: 1, x: -134.0, z: 642.0, w: 10.5, d:  8.5, h: 3.9, rotY: 0, wall: 'clapboard', wallCol: 0x8e9d96, roof: 'gable', roofCol: 0x474945, ac: 0, skylight: 0 },
    { id: 'BF1-22', band: 1, x: -106.0, z: 677.5, w: 12.0, d:  8.5, h: 4.2, rotY: 0.04, wall: 'clapboard', wallCol: 0xc4b69e, roof: 'gable', roofCol: 0x4f4741, ac: 0, skylight: 0 },
    { id: 'BF1-23', band: 1, x: -124.0, z: 676.0, w:  9.5, d:  7.5, h: 3.6, rotY: 0.04, wall: 'clapboard', wallCol: 0x8c9ca4, roof: 'gable', roofCol: 0x434a50, ac: 0, skylight: 0 },
    // East-main cottage safely west of East Forest (x = 112, z = 644)
    { id: 'BF1-24', band: 1, x:  112.0, z: 644.0, w: 12.5, d:  9.5, h: 4.8, rotY: -0.02, wall: 'clapboard', wallCol: 0xd4cbb9, roof: 'gable', roofCol: 0x4a5054, ac: 0, skylight: 0 },
  ];

  let _bfRoot = null;
  const _bfTextures = [];
  const _bfMaterials = [];
  const _bfAabbs = [];
  let _bfSummary = {
    connectors: 0,
    turnarounds: 0,
    groundPads: 0,
    buildings: 0,
    buildingsByBand: { 1: 0, 2: 0, 3: 0 },
    rooftopAccents: 0,
    drawCalls: 0,
    placedBuildings: [],
  };

  function _hash(x, z) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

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

  // Walkable elevation query for new connector lanes & cul-de-sac caps (hooked into southRiverSurfaceY)
  function bandFillSurfaceY(x, z) {
    if (z < 312.0 || z > 680.0 || x < -165.0 || x > 125.0) return null;
    const edge0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y !== undefined)
      ? MASTER_PLANNER.MP_ROAD_EDGE_Y : 0.046;
    const crown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined)
      ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;
    let bestY = null;

    for (let i = 0; i < BAND_FILL_CONNECTORS.length; i++) {
      const ln = BAND_FILL_CONNECTORS[i];
      const d = _distToPolyline(x, z, ln.pts);
      if (d <= ln.roadHW) {
        const u = d / ln.roadHW;
        const ry = edge0 + (crown0 - edge0) * 0.65 * (1 - u * u);
        if (bestY === null || ry > bestY) bestY = ry;
      } else if (d <= ln.roadHW + ln.vergeW) {
        const vt = (d - ln.roadHW) / ln.vergeW;
        const vy = edge0 * (1 - vt) + 0.015 * vt;
        if (bestY === null || vy > bestY) bestY = vy;
      }
    }
    for (let i = 0; i < BAND_FILL_TURNAROUNDS.length; i++) {
      const c = BAND_FILL_TURNAROUNDS[i];
      const d = Math.hypot(x - c.x, z - c.z);
      if (d <= c.r + c.curbW) {
        let cy;
        if (c.islandR > 0 && d <= c.islandR) cy = 0.14;
        else if (d <= c.r) cy = edge0 + 0.004;
        else cy = 0.12;
        if (bestY === null || cy > bestY) bestY = cy;
      }
    }
    return bestY;
  }

  // Clearance helper so south_town.js woodland trees never spawn inside our filler buildings/roads
  function bandFillOccupies(x, z, pad) {
    if (z < 312.0 || z > 690.0) return false;
    const m = pad || 1.6;
    for (let i = 0; i < BAND_FILL_CONNECTORS.length; i++) {
      const ln = BAND_FILL_CONNECTORS[i];
      if (_distToPolyline(x, z, ln.pts) <= ln.roadHW + ln.vergeW + m) return true;
    }
    for (let i = 0; i < BAND_FILL_TURNAROUNDS.length; i++) {
      const c = BAND_FILL_TURNAROUNDS[i];
      if (Math.hypot(x - c.x, z - c.z) <= c.r + c.curbW + m) return true;
    }
    for (let i = 0; i < BAND_FILL_BUILDINGS.length; i++) {
      const b = BAND_FILL_BUILDINGS[i];
      if (Math.abs(x - b.x) < b.w * 0.5 + m && Math.abs(z - b.z) < b.d * 0.5 + m) return true;
    }
    // Keep paved parking lots & concrete courtyards clear of random interior trees
    for (let i = 0; i < BAND_FILL_GROUND_PADS.length; i++) {
      const p = BAND_FILL_GROUND_PADS[i];
      if (p.kind === 'park_lawn') continue;
      if (Math.abs(x - p.x) < p.w * 0.5 + 0.6 && Math.abs(z - p.z) < p.d * 0.5 + 0.6) return true;
    }
    return false;
  }

  function _maxAniso() {
    try {
      if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
        return Math.min(4, renderer.capabilities.getMaxAnisotropy() || 4);
      }
    } catch (_) {}
    return 4;
  }

  // ---- Local CanvasTexture helper (fallback if ctx.makeCanvasTex is not supplied) ----
  function _makeTex(size, drawFn, isColor, repX, repY, ctx) {
    const aniso = _maxAniso();
    if (ctx && typeof ctx.makeCanvasTex === 'function') {
      const t = ctx.makeCanvasTex(size, drawFn, isColor, repX, repY);
      if (t) t.anisotropy = Math.min(aniso, t.anisotropy || aniso);
      return t;
    }
    if (typeof document === 'undefined' || !document.createElement) return null;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    if (g) drawFn(g, size);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repX || 1, repY || 1);
    tex.anisotropy = aniso;
    if (isColor) {
      if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
    }
    tex.needsUpdate = true;
    _bfTextures.push(tex);
    return tex;
  }

  function _applyGrit(g, s, amp, seed, ctx) {
    if (ctx && typeof ctx.applyGrit === 'function') {
      ctx.applyGrit(g, s, amp, seed);
      return;
    }
    if (!g || !g.getImageData || !g.putImageData) return;
    let img;
    try { img = g.getImageData(0, 0, s, s); } catch (_) { return; }
    const d = img.data;
    if (!d || d.length < s * s * 4) return;
    const half = amp * 0.5;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const delta = _hash(x + seed, y * 3 + seed) * amp - half;
        const i = (y * s + x) * 4;
        d[i]     = Math.max(0, Math.min(255, d[i] + delta));
        d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + delta));
        d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + delta));
      }
    }
    g.putImageData(img, 0, 0);
  }

  // ---- Procedural PBR Material Palette (reuses shared 512px facade textures from south_town.js) ----
  function _buildMaterials(sharedMats, ctx) {
    const track = m => { _bfMaterials.push(m); return m; };
    // Never push shared cached textures into _bfTextures so disposeBandFill() won't free south_town maps
    const shared = (typeof getBandFacadeTextures === 'function') ? getBandFacadeTextures(ctx) : null;

    const brickTex = (shared && shared.wallBrick) || _makeTex(512, (c, s) => {
      c.fillStyle = '#97938a'; c.fillRect(0, 0, s, s);
      const rowH = 24, colW = 64, gap = 3;
      for (let r = 0; r < s / rowH; r++) {
        const off = (r % 2) * (colW * 0.5);
        for (let col = -1; col <= s / colW; col++) {
          const v = Math.round(208 + (_hash(col + r * 19, 101) - 0.5) * 34);
          c.fillStyle = `rgb(${v},${v - 3},${v - 7})`;
          c.fillRect(col * colW + off + gap * 0.5, r * rowH + gap * 0.5, colW - gap, rowH - gap);
        }
      }
      _applyGrit(c, s, 20, 131, ctx);
    }, true, 1, 1, ctx);

    const clapTex = (shared && shared.wallClapboard) || _makeTex(512, (c, s) => {
      c.fillStyle = '#dddad2'; c.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 32) {
        const v = Math.round(220 + (_hash(y, 211) - 0.5) * 20);
        c.fillStyle = `rgb(${v},${v - 1},${v - 3})`;
        c.fillRect(0, y, s, 32);
        c.fillStyle = 'rgba(26,28,32,0.30)';
        c.fillRect(0, y + 27, s, 5);
      }
      _applyGrit(c, s, 15, 227, ctx);
    }, true, 1, 1, ctx);

    const stuccoTex = (shared && shared.wallStucco) || _makeTex(512, (c, s) => {
      c.fillStyle = '#dad6cd'; c.fillRect(0, 0, s, s);
      _applyGrit(c, s, 22, 307, ctx);
    }, true, 1, 1, ctx);

    const cinderTex = (shared && shared.wallCinderblock) || _makeTex(512, (c, s) => {
      c.fillStyle = '#828588'; c.fillRect(0, 0, s, s);
      const rowH = 32, colW = 64, gap = 3;
      for (let r = 0; r < s / rowH; r++) {
        const off = (r % 2) * (colW * 0.5);
        for (let col = -1; col <= s / colW; col++) {
          const v = Math.round(202 + (_hash(col + r * 23, 419) - 0.5) * 24);
          c.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
          c.fillRect(col * colW + off + gap * 0.5, r * rowH + gap * 0.5, colW - gap, rowH - gap);
        }
      }
      _applyGrit(c, s, 24, 449, ctx);
    }, true, 1, 1, ctx);

    const flatRoofTex = (shared && shared.roofTarGravel) || _makeTex(512, (c, s) => {
      c.fillStyle = '#b4b7ba'; c.fillRect(0, 0, s, s);
      _applyGrit(c, s, 28, 409, ctx);
    }, true, 1, 1, ctx);

    const gableRoofTex = (shared && shared.roofShingle) || _makeTex(512, (c, s) => {
      c.fillStyle = '#aeb3b8'; c.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 32) {
        c.fillStyle = 'rgba(18,20,24,0.42)';
        c.fillRect(0, y + 29, s, 3);
      }
      _applyGrit(c, s, 22, 521, ctx);
    }, true, 1, 1, ctx);

    const winTex = (shared && shared.windowFacade) || _makeTex(512, (c, s) => {
      c.fillStyle = '#24292e'; c.fillRect(0, 0, s, s);
      c.fillStyle = '#2d404e'; c.fillRect(16, 16, s - 32, s - 32);
    }, true, 1, 1, ctx);

    const metalTex = (shared && shared.metalGalvanized) || _makeTex(512, (c, s) => {
      c.fillStyle = '#c2c8cc'; c.fillRect(0, 0, s, s);
      _applyGrit(c, s, 14, 877, ctx);
    }, true, 1, 1, ctx);

    // Muted Pacific NW park turf texture
    const turfTex = _makeTex(256, (c, s) => {
      c.fillStyle = '#4f5d42';
      c.fillRect(0, 0, s, s);
      _applyGrit(c, s, 26, 613, ctx);
      for (let i = 0; i < 160; i++) {
        const gx = _hash(i, 617) * s, gy = _hash(i, 631) * s;
        c.fillStyle = i % 2 === 0 ? 'rgba(66,78,52,0.25)' : 'rgba(92,102,68,0.18)';
        c.fillRect(gx, gy, 8 + _hash(i, 641) * 14, 4 + _hash(i, 643) * 10);
      }
    }, true, 3, 3, ctx);

    // Matte architectural walls & roofs (roughness 0.89..0.94, low metalness 0.01..0.03)
    const wallBrick = track(new THREE.MeshStandardMaterial({
      map: brickTex, bumpMap: brickTex, bumpScale: 0.026,
      color: 0xffffff, roughness: 0.92, metalness: 0.02,
    }));
    const wallClap = track(new THREE.MeshStandardMaterial({
      map: clapTex, bumpMap: clapTex, bumpScale: 0.022,
      color: 0xffffff, roughness: 0.89, metalness: 0.02,
    }));
    const wallStucco = track(new THREE.MeshStandardMaterial({
      map: stuccoTex, bumpMap: stuccoTex, bumpScale: 0.018,
      color: 0xffffff, roughness: 0.93, metalness: 0.01,
    }));
    const wallCinder = track(new THREE.MeshStandardMaterial({
      map: cinderTex, bumpMap: cinderTex, bumpScale: 0.024,
      color: 0xffffff, roughness: 0.93, metalness: 0.02,
    }));
    const foundationMat = track(new THREE.MeshStandardMaterial({
      map: cinderTex, bumpMap: cinderTex, bumpScale: 0.024,
      color: 0x55595d, roughness: 0.94, metalness: 0.02,
    }));
    const roofFlat = track(new THREE.MeshStandardMaterial({
      map: flatRoofTex, bumpMap: flatRoofTex, bumpScale: 0.018,
      color: 0xffffff, roughness: 0.94, metalness: 0.03,
    }));
    const roofGable = track(new THREE.MeshStandardMaterial({
      map: gableRoofTex, bumpMap: gableRoofTex, bumpScale: 0.022,
      color: 0xffffff, roughness: 0.90, metalness: 0.03,
    }));
    // Reflective dark architectural window glass (roughness 0.16, higher envMapIntensity)
    const windowMat = track(new THREE.MeshStandardMaterial({
      map: winTex, color: 0xb6c8d4,
      emissive: 0x16222a, emissiveIntensity: 0.08,
      roughness: 0.16, metalness: 0.28, envMapIntensity: 1.35,
    }));
    const trimMat = track(new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.86, metalness: 0.04,
    }));
    // Muted galvanized / brushed metal for rooftop AC units, vents & parapet cap flashing
    const rooftopMat = track(new THREE.MeshStandardMaterial({
      map: metalTex, bumpMap: metalTex, bumpScale: 0.014,
      color: 0xffffff, roughness: 0.46, metalness: 0.60, envMapIntensity: 1.10,
    }));
    const turfMat = track(new THREE.MeshStandardMaterial({
      map: turfTex, color: 0x9aa688, roughness: 0.98, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));

    // Reuse south_river shared road/surface materials when provided, else clean fallbacks
    const asphaltMat = (sharedMats && sharedMats.asphaltMat) || track(new THREE.MeshStandardMaterial({
      color: 0x3b3e42, roughness: 0.94, metalness: 0.02,
    }));
    const concreteMat = (sharedMats && sharedMats.sidewalkMat) || (sharedMats && sharedMats.concreteMat) || track(new THREE.MeshStandardMaterial({
      color: 0x9a9c99, roughness: 0.94, metalness: 0.01,
    }));
    const gravelMat = (sharedMats && sharedMats.shoulderMat) ? track(sharedMats.shoulderMat.clone()) : track(new THREE.MeshStandardMaterial({
      color: 0x767064, roughness: 0.97, metalness: 0.01,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    if (sharedMats && sharedMats.shoulderMat) {
      gravelMat.color.setHex(0x767064);
      gravelMat.roughness = 0.97;
    }
    const paintMat = (sharedMats && sharedMats.whitePaintMat) || track(new THREE.MeshStandardMaterial({
      color: 0xc2c4c0, roughness: 0.92, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));

    return {
      wallBrick, wallClap, wallStucco, wallCinder, foundationMat,
      roofFlat, roofGable, windowMat, trimMat, rooftopMat, turfMat,
      asphaltMat, concreteMat, gravelMat, paintMat,
    };
  }

  // ---- Geometry Helpers (UV-scaled unit geos so shared 1x1 textures tile cleanly without cloning) ----
  function _buildScaledBoxUnitGeo(sideU, sideV, topU, topV) {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const uv = g.attributes.uv;
    const norm = g.attributes.normal;
    if (uv && norm) {
      for (let i = 0; i < uv.count; i++) {
        const isTop = Math.abs(norm.getY(i)) > 0.5;
        uv.setXY(i, uv.getX(i) * (isTop ? topU : sideU), uv.getY(i) * (isTop ? topV : sideV));
      }
    }
    return g;
  }

  function _buildGablePrismUnitGeo() {
    // Unit prism: width 1 along X, height 1 along Y (base y=0, ridge y=1), depth 1 along Z
    const shape = new THREE.Shape();
    shape.moveTo(-0.5, 0);
    shape.lineTo(0.5, 0);
    shape.lineTo(0, 1);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
    g.translate(0, 0, -0.5);
    g.rotateY(Math.PI * 0.5); // ridge runs along X
    g.computeVertexNormals();
    const uv = g.attributes.uv;
    if (uv) {
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * 2.2, uv.getY(i) * 2.0);
      }
    }
    return g;
  }

  function _buildPolylineRibbon(pts, halfW, yEdge, yCenter, mat, name) {
    const pos = [], uvs = [], idx = [];
    let cumD = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (i > 0) cumD += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[Math.min(n - 1, i + 1)];
      let tx = p1[0] - p0[0], tz = p1[1] - p0[1];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const nx = -tz, nz = tx;
      const v = cumD * 0.16;
      pos.push(
        p[0] - nx * halfW, yEdge,   p[1] - nz * halfW,
        p[0],              yCenter, p[1],
        p[0] + nx * halfW, yEdge,   p[1] + nz * halfW
      );
      uvs.push(0, v, halfW * 0.16, v, halfW * 0.32, v);
      if (i > 0) {
        const a = (i - 1) * 3, b = i * 3;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
        idx.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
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

  // ---- Overlap & Exclusion Validation for Filler Buildings ----
  function _buildingIsClear(spec, placedList) {
    const hx = spec.w * 0.5, hz = spec.d * 0.5;
    // 1. Protect anchored city (z <= 210), Band 4 (z <= 315), spawn/bridge, and East Forest
    if (spec.z - hz < 328.0 || spec.z + hz > 685.0) return false;
    if (Math.abs(spec.x) < 18.0 + hx && spec.z > 650.0) return false;
    if (spec.x + hx > 134.0 && spec.z + hz > 606.0) return false;

    // 2. Check existing road surfaces (center + 4 corners + 4 mid-edges)
    const margin = 1.4;
    const pts = [
      [0, 0],
      [hx + margin, hz + margin], [-(hx + margin), hz + margin],
      [hx + margin, -(hz + margin)], [-(hx + margin), -(hz + margin)],
      [hx + margin, 0], [-(hx + margin), 0], [0, hz + margin], [0, -(hz + margin)],
    ];
    for (let i = 0; i < pts.length; i++) {
      const wx = spec.x + pts[i][0], wz = spec.z + pts[i][1];
      if (typeof southRiverSurfaceY === 'function' && southRiverSurfaceY(wx, wz) !== null) return false;
      if (bandFillSurfaceY(wx, wz) !== null) return false;
    }

    // 3. Check all existing SOUTH_RIVER_TOWN_PARCELS (+ parking cutouts)
    if (typeof SOUTH_RIVER_TOWN_PARCELS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_PARCELS)) {
      for (let i = 0; i < SOUTH_RIVER_TOWN_PARCELS.length; i++) {
        const p = SOUTH_RIVER_TOWN_PARCELS[i];
        const extraS = (p.frontDir === 'south' && p.parkingCutout) ? p.parkingCutout.d : 0;
        const extraN = (p.frontDir === 'north' && p.parkingCutout) ? p.parkingCutout.d : 0;
        const cy = Math.cos(-(p.rotY || 0)), sy = Math.sin(-(p.rotY || 0));
        // Test building corners + center in parcel local space
        for (let k = 0; k < 5; k++) {
          const wx = spec.x + pts[k][0], wz = spec.z + pts[k][1];
          const dx = wx - p.x, dz = wz - p.z;
          const lx = dx * cy - dz * sy;
          const lz = dx * sy + dz * cy;
          if (Math.abs(lx) < p.width * 0.5 + 1.2 &&
              lz > -(p.depth * 0.5 + extraN + 1.2) &&
              lz <  (p.depth * 0.5 + extraS + 1.2)) {
            return false;
          }
        }
      }
    }

    // 4. Check against already-placed filler buildings
    for (let i = 0; i < placedList.length; i++) {
      const o = placedList[i];
      if (Math.abs(spec.x - o.x) < (hx + o.w * 0.5 + 1.5) &&
          Math.abs(spec.z - o.z) < (hz + o.d * 0.5 + 1.5)) {
        return false;
      }
    }
    return true;
  }

  // ---- Build 1: Road Closures (Perimeter Connectors + Cul-de-Sac Caps) ----
  function _buildRoadClosures(bfRoot, mats) {
    const roadGroup = new THREE.Group();
    roadGroup.name = 'BAND_FILL_ROAD_CLOSURES';
    const edge0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_EDGE_Y !== undefined)
      ? MASTER_PLANNER.MP_ROAD_EDGE_Y : 0.046;
    const crown0 = (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.MP_ROAD_CROWN_Y !== undefined)
      ? MASTER_PLANNER.MP_ROAD_CROWN_Y : 0.066;

    // Perimeter connector lanes (Band 1-2 loop closures + west Band 1 drop)
    for (let i = 0; i < BAND_FILL_CONNECTORS.length; i++) {
      const ln = BAND_FILL_CONNECTORS[i];
      roadGroup.add(_buildPolylineRibbon(ln.pts, ln.roadHW, edge0, edge0 + (crown0 - edge0) * 0.65, mats.asphaltMat, 'BF_CONN_' + ln.id));
      roadGroup.add(_buildPolylineRibbon(ln.pts, ln.roadHW + ln.vergeW, 0.015, 0.022, mats.gravelMat, 'BF_CONN_SH_' + ln.id));
    }

    // Rounded cul-de-sac / industrial turnaround discs + concrete curb rings + center planter islands
    const unitDisc = new THREE.CylinderGeometry(1, 1, 0.04, 24);
    const unitRing = new THREE.RingGeometry(1, 1.18, 24);
    unitRing.rotateX(-Math.PI * 0.5);
    const unitIsland = new THREE.CylinderGeometry(1, 1.08, 0.16, 18);

    const discIM = new THREE.InstancedMesh(unitDisc, mats.asphaltMat, BAND_FILL_TURNAROUNDS.length);
    discIM.name = 'BF_TURNAROUND_ASPHALT';
    discIM.receiveShadow = true;
    discIM.frustumCulled = false;

    const curbIM = new THREE.InstancedMesh(unitRing, mats.concreteMat, BAND_FILL_TURNAROUNDS.length);
    curbIM.name = 'BF_TURNAROUND_CURBS';
    curbIM.receiveShadow = true;
    curbIM.frustumCulled = false;

    const islands = BAND_FILL_TURNAROUNDS.filter(c => c.islandR > 0);
    const islandIM = islands.length ? new THREE.InstancedMesh(unitIsland, mats.turfMat, islands.length) : null;
    const islandCurbIM = islands.length ? new THREE.InstancedMesh(unitRing, mats.concreteMat, islands.length) : null;
    if (islandIM) {
      islandIM.name = 'BF_TURNAROUND_ISLANDS';
      islandIM.receiveShadow = true;
      islandIM.frustumCulled = false;
    }
    if (islandCurbIM) {
      islandCurbIM.name = 'BF_TURNAROUND_ISLAND_CURBS';
      islandCurbIM.receiveShadow = true;
      islandCurbIM.frustumCulled = false;
    }

    const dummy = new THREE.Object3D();
    let islIdx = 0;
    for (let i = 0; i < BAND_FILL_TURNAROUNDS.length; i++) {
      const c = BAND_FILL_TURNAROUNDS[i];
      dummy.position.set(c.x, edge0 - 0.014, c.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(c.r, 1, c.r);
      dummy.updateMatrix();
      discIM.setMatrixAt(i, dummy.matrix);

      dummy.position.set(c.x, edge0 + 0.012, c.z);
      dummy.scale.set(c.r * 0.96, 1, c.r * 0.96);
      dummy.updateMatrix();
      curbIM.setMatrixAt(i, dummy.matrix);

      if (c.islandR > 0 && islandIM && islandCurbIM) {
        dummy.position.set(c.x, 0.08, c.z);
        dummy.scale.set(c.islandR, 1, c.islandR);
        dummy.updateMatrix();
        islandIM.setMatrixAt(islIdx, dummy.matrix);

        dummy.position.set(c.x, 0.145, c.z);
        dummy.scale.set(c.islandR * 0.92, 1, c.islandR * 0.92);
        dummy.updateMatrix();
        islandCurbIM.setMatrixAt(islIdx, dummy.matrix);
        islIdx++;
      }
    }
    discIM.instanceMatrix.needsUpdate = true;
    curbIM.instanceMatrix.needsUpdate = true;
    roadGroup.add(discIM, curbIM);
    if (islandIM) { islandIM.instanceMatrix.needsUpdate = true; roadGroup.add(islandIM); }
    if (islandCurbIM) { islandCurbIM.instanceMatrix.needsUpdate = true; roadGroup.add(islandCurbIM); }

    bfRoot.add(roadGroup);
    return BAND_FILL_CONNECTORS.length * 2 + 2 + (islandIM ? 2 : 0);
  }

  // ---- Build 2: Grounded Block-Interior Pads, Parking Lines & Park Walking Paths ----
  function _buildGroundPads(bfRoot, mats) {
    const padGroup = new THREE.Group();
    padGroup.name = 'BAND_FILL_GROUND_PADS';

    const asphaltPads = [];
    const concretePads = [];
    const gravelPads = [];
    const parkPads = [];
    const stallStripes = [];
    const curbPieces = [];
    const walkPaths = [];

    for (let i = 0; i < BAND_FILL_GROUND_PADS.length; i++) {
      const p = BAND_FILL_GROUND_PADS[i];
      if (p.kind === 'asphalt_lot') {
        asphaltPads.push(p);
        // Perimeter concrete curbing on 2 sides
        curbPieces.push({ x: p.x, y: 0.055, z: p.z - p.d * 0.5 + 0.18, w: p.w, h: 0.09, d: 0.34, col: 0x9ea09d });
        curbPieces.push({ x: p.x, y: 0.055, z: p.z + p.d * 0.5 - 0.18, w: p.w, h: 0.09, d: 0.34, col: 0x9ea09d });
        // Painted parking stall stripes
        const spacing = 3.2;
        if (p.stalls === 'x') {
          const n = Math.max(2, Math.floor((p.w - 4.0) / spacing));
          const x0 = p.x - ((n - 1) * spacing) * 0.5;
          for (let k = 0; k < n; k++) {
            stallStripes.push({ x: x0 + k * spacing, y: 0.032, z: p.z - p.d * 0.25, w: 0.14, d: Math.min(4.6, p.d * 0.36) });
            if (p.d >= 16) {
              stallStripes.push({ x: x0 + k * spacing, y: 0.032, z: p.z + p.d * 0.25, w: 0.14, d: Math.min(4.6, p.d * 0.36) });
            }
          }
        } else {
          const n = Math.max(2, Math.floor((p.d - 5.0) / spacing));
          const z0 = p.z - ((n - 1) * spacing) * 0.5;
          for (let k = 0; k < n; k++) {
            stallStripes.push({ x: p.x - p.w * 0.26, y: 0.032, z: z0 + k * spacing, w: Math.min(4.6, p.w * 0.34), d: 0.14 });
            if (p.w >= 18) {
              stallStripes.push({ x: p.x + p.w * 0.26, y: 0.032, z: z0 + k * spacing, w: Math.min(4.6, p.w * 0.34), d: 0.14 });
            }
          }
        }
      } else if (p.kind === 'concrete_yard') {
        concretePads.push(p);
      } else if (p.kind === 'gravel_yard') {
        gravelPads.push(p);
      } else if (p.kind === 'park_lawn') {
        parkPads.push(p);
        // Clean concrete curb border framing the park strip
        curbPieces.push({ x: p.x, y: 0.055, z: p.z - p.d * 0.5 + 0.18, w: p.w, h: 0.09, d: 0.32, col: 0xa4a5a0 });
        curbPieces.push({ x: p.x, y: 0.055, z: p.z + p.d * 0.5 - 0.18, w: p.w, h: 0.09, d: 0.32, col: 0xa4a5a0 });
        curbPieces.push({ x: p.x - p.w * 0.5 + 0.18, y: 0.055, z: p.z, w: 0.32, h: 0.09, d: p.d, col: 0xa4a5a0 });
        curbPieces.push({ x: p.x + p.w * 0.5 - 0.18, y: 0.055, z: p.z, w: 0.32, h: 0.09, d: p.d, col: 0xa4a5a0 });
        // Simple paved walking path cutting through the lawn strip
        if (p.pathAxis === 'x') {
          walkPaths.push({ x: p.x, z: p.z, w: p.w - 0.8, d: 2.2 });
        } else {
          walkPaths.push({ x: p.x, z: p.z, w: 2.2, d: p.d - 0.8 });
        }
      }
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let draws = 0;

    function _emitPadPool(list, mat, yTop, name, shadeFn) {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(boxGeo, mat, list.length);
      im.name = name;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        dummy.position.set(p.x, yTop * 0.5, p.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(p.w, yTop, p.d);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        if (shadeFn) {
          shadeFn(color, i, p);
          im.setColorAt(i, color);
        }
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      padGroup.add(im);
      draws++;
    }

    _emitPadPool(asphaltPads,  mats.asphaltMat,  0.026, 'BF_PADS_ASPHALT',  (c, i) => { const v = 0.88 + _hash(i, 701) * 0.16; c.setRGB(v, v, v * 1.02); });
    _emitPadPool(concretePads, mats.concreteMat, 0.024, 'BF_PADS_CONCRETE', (c, i) => { const v = 0.86 + _hash(i, 709) * 0.14; c.setRGB(v * 1.01, v, v * 0.98); });
    _emitPadPool(gravelPads,   mats.gravelMat,   0.020, 'BF_PADS_GRAVEL',   (c, i) => { const v = 0.88 + _hash(i, 719) * 0.16; c.setRGB(v * 1.02, v, v * 0.94); });
    _emitPadPool(parkPads,     mats.turfMat,     0.022, 'BF_PADS_PARK',     (c, i) => { const v = 0.90 + _hash(i, 727) * 0.16; c.setRGB(v * 0.96, v * 1.02, v * 0.92); });

    if (walkPaths.length) {
      _emitPadPool(walkPaths, mats.concreteMat, 0.034, 'BF_PARK_WALK_PATHS', (c) => c.setHex(0xb4b5b0));
    }
    if (stallStripes.length) {
      const im = new THREE.InstancedMesh(boxGeo, mats.paintMat, stallStripes.length);
      im.name = 'BF_PARKING_STALL_LINES';
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < stallStripes.length; i++) {
        const s = stallStripes[i];
        dummy.position.set(s.x, s.y, s.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(s.w, 0.008, s.d);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      padGroup.add(im);
      draws++;
    }
    if (curbPieces.length) {
      const im = new THREE.InstancedMesh(boxGeo, mats.trimMat, curbPieces.length);
      im.name = 'BF_PAD_CURBS';
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < curbPieces.length; i++) {
        const cb = curbPieces[i];
        dummy.position.set(cb.x, cb.y, cb.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(cb.w, cb.h, cb.d);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        color.setHex(cb.col);
        im.setColorAt(i, color);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      padGroup.add(im);
      draws++;
    }

    bfRoot.add(padGroup);
    return draws;
  }

  // ---- Build 3: Varied Low-Rise Filler Structures & Rooftop Silhouettes ----
  function _buildFillerStructures(bfRoot, mats) {
    const structGroup = new THREE.Group();
    structGroup.name = 'BAND_FILL_STRUCTURES';

    const placed = [];
    const foundationBoxes = [];
    const brickBoxes = [];
    const clapBoxes = [];
    const stuccoBoxes = [];
    const cinderBoxes = [];
    const flatRoofs = [];
    const gableRoofs = [];
    const windowBoxes = [];
    const trimBoxes = [];
    const rooftopBoxes = [];

    for (let i = 0; i < BAND_FILL_BUILDINGS.length; i++) {
      const b = BAND_FILL_BUILDINGS[i];
      if (!_buildingIsClear(b, placed)) continue;
      placed.push(b);

      const y0 = 0.025;
      const plinthH = 0.34;
      const wallH = Math.max(2.6, b.h - plinthH);
      const wallMidY = y0 + plinthH + wallH * 0.5;
      const roofY = y0 + b.h;
      const rotY = b.rotY || 0;
      const cosR = Math.cos(rotY), sinR = Math.sin(rotY);
      const _toWorld = (lx, lz) => ({
        x: b.x + lx * cosR + lz * sinR,
        z: b.z - lx * sinR + lz * cosR,
      });

      // 1. Darker concrete foundation plinth seated flush into sidewalks/aprons
      foundationBoxes.push({
        x: b.x, y: y0 + plinthH * 0.5 - 0.04, z: b.z,
        w: b.w + 0.28, h: plinthH + 0.08, d: b.d + 0.28, rotY,
      });

      // 2. Main architectural wall massing (sorted into shared textured PBR InstancedMesh bucket)
      const wallRec = { x: b.x, y: wallMidY, z: b.z, w: b.w, h: wallH, d: b.d, rotY, col: b.wallCol };
      if (b.wall === 'brick') brickBoxes.push(wallRec);
      else if (b.wall === 'clapboard') clapBoxes.push(wallRec);
      else if (b.wall === 'cinderblock') cinderBoxes.push(wallRec);
      else stuccoBoxes.push(wallRec);

      // 3. Discrete framed window panes + thin sill/header trim on foreground Band 1-2 street facades
      const floors = b.h >= 8.2 ? 3 : (b.h >= 5.2 ? 2 : 1);
      const isForeground = b.band <= 2 && Math.abs(b.x) < 92;
      const sillCol = b.band === 1 ? 0xb8b2a4 : 0x7c8288;
      const nFront = Math.max(2, Math.min(4, Math.floor((b.w - 1.4) / 3.3)));
      const spanX = b.w - 2.4;
      const paneW = Math.min(2.2, (spanX / nFront) * 0.66);
      const nSide = b.d >= 11.0 ? 3 : 2;
      const spanZ = b.d - 2.4;
      const sidePaneW = Math.min(2.0, (spanZ / nSide) * 0.62);

      for (let fl = 0; fl < floors; fl++) {
        const wy = y0 + plinthH + (fl === 0 ? 1.58 : (fl * 2.85 + 1.45));
        if (wy + 0.72 > roofY - 0.35) continue;
        const wh = fl === 0 ? (b.band === 2 ? 1.48 : 1.24) : 1.12;

        // Front (+Z) & back (-Z) discrete window panes
        for (let cIdx = 0; cIdx < nFront; cIdx++) {
          const t = nFront === 1 ? 0 : (cIdx / (nFront - 1) - 0.5);
          const lx = t * (spanX - paneW);
          for (const sgn of [-1, 1]) {
            const lz = sgn * (b.d * 0.5 + 0.025);
            const wp = _toWorld(lx, lz);
            windowBoxes.push({ x: wp.x, y: wy, z: wp.z, w: paneW, h: wh, d: 0.06, rotY });
            if (isForeground) {
              const sp = _toWorld(lx, sgn * (b.d * 0.5 + 0.08));
              // Thin sill & header frame strip on foreground Band 1-2 facades
              trimBoxes.push({ x: sp.x, y: wy - wh * 0.5 - 0.04, z: sp.z, w: paneW + 0.16, h: 0.08, d: 0.18, rotY, col: sillCol });
              trimBoxes.push({ x: sp.x, y: wy + wh * 0.5 + 0.035, z: sp.z, w: paneW + 0.12, h: 0.07, d: 0.14, rotY, col: sillCol });
            }
          }
        }
        // Left (-X) & right (+X) discrete side windows
        for (let cIdx = 0; cIdx < nSide; cIdx++) {
          const t = nSide === 1 ? 0 : (cIdx / (nSide - 1) - 0.5);
          const lz = t * (spanZ - sidePaneW);
          for (const sgn of [-1, 1]) {
            const lx = sgn * (b.w * 0.5 + 0.025);
            const wp = _toWorld(lx, lz);
            windowBoxes.push({ x: wp.x, y: wy, z: wp.z, w: 0.06, h: wh, d: sidePaneW, rotY });
            if (isForeground) {
              const sp = _toWorld(sgn * (b.w * 0.5 + 0.08), lz);
              trimBoxes.push({ x: sp.x, y: wy - wh * 0.5 - 0.04, z: sp.z, w: 0.18, h: 0.08, d: sidePaneW + 0.16, rotY, col: sillCol });
            }
          }
        }
      }

      // 4. Entry awning / horizontal storefront fascia trim
      const awnZ = (b.x < 0 ? 1 : -1) * (b.d * 0.5 + 0.55);
      const ap = _toWorld(0, awnZ);
      const awnCol = b.band === 1 ? 0x5c5347 : (b.band === 2 ? 0x3b4a56 : 0x464a4f);
      trimBoxes.push({
        x: ap.x, y: y0 + plinthH + 2.55, z: ap.z,
        w: Math.min(b.w * 0.68, 9.5), h: 0.24, d: 1.25, rotY, col: awnCol,
      });

      // 5. Roof silhouette (gabled shingles + eave fascia vs flat tar-and-gravel + galvanized parapet cap)
      if (b.roof === 'gable') {
        const rise = Math.min(2.7, Math.max(1.3, Math.min(b.w, b.d) * 0.24));
        const alongZ = b.d > b.w;
        const gW = (alongZ ? b.d : b.w) + 0.8;
        const gD = (alongZ ? b.w : b.d) + 0.8;
        const gRot = rotY + (alongZ ? Math.PI * 0.5 : 0);
        gableRoofs.push({
          x: b.x, y: roofY - 0.04, z: b.z,
          w: gW, h: rise, d: gD, rotY: gRot, col: b.roofCol,
        });
        // Crisp roofline eave fascia boards along both sloped eaves
        const fasciaCol = b.band === 1 ? 0xb8b2a4 : 0x7c8288;
        for (const sgn of [-1, 1]) {
          const ep = alongZ
            ? _toWorld(sgn * (b.w * 0.5 + 0.40), 0)
            : _toWorld(0, sgn * (b.d * 0.5 + 0.40));
          trimBoxes.push({
            x: ep.x, y: roofY - 0.04, z: ep.z,
            w: gW + 0.06, h: 0.16, d: 0.09, rotY: gRot, col: fasciaCol,
          });
        }
        // Brick chimney flue on residential gable roofs
        const cp = _toWorld(b.w * 0.22, 0);
        brickBoxes.push({
          x: cp.x, y: roofY + rise * 0.55, z: cp.z,
          w: 0.72, h: rise * 0.7 + 0.55, d: 0.72, rotY, col: 0x8e5646,
        });
      } else {
        // Dark tar-and-gravel flat roof membrane recessed inside perimeter parapet
        flatRoofs.push({
          x: b.x, y: roofY + 0.08, z: b.z,
          w: b.w - 0.22, h: 0.18, d: b.d - 0.22, rotY, col: b.roofCol,
        });
        // Perimeter parapet wall ring (4 thin bars) + crisp galvanized metal cap flashing
        const pH = 0.42, pT = 0.28, py = roofY + pH * 0.5;
        const fy = roofY + pH + 0.03;
        const copeCol = b.band === 3 ? 0x6c6e72 : 0x86847e;
        const flashCol = 0xa8b0b6;
        const pN = _toWorld(0, -b.d * 0.5 + pT * 0.5);
        const pS = _toWorld(0,  b.d * 0.5 - pT * 0.5);
        const pW = _toWorld(-b.w * 0.5 + pT * 0.5, 0);
        const pE = _toWorld( b.w * 0.5 - pT * 0.5, 0);
        trimBoxes.push({ x: pN.x, y: py, z: pN.z, w: b.w + 0.16, h: pH, d: pT, rotY, col: copeCol });
        trimBoxes.push({ x: pS.x, y: py, z: pS.z, w: b.w + 0.16, h: pH, d: pT, rotY, col: copeCol });
        trimBoxes.push({ x: pW.x, y: py, z: pW.z, w: pT, h: pH, d: b.d - pT, rotY, col: copeCol });
        trimBoxes.push({ x: pE.x, y: py, z: pE.z, w: pT, h: pH, d: b.d - pT, rotY, col: copeCol });
        // Galvanized parapet cap flashing strips (batched into BF_ROOFTOP_AC)
        rooftopBoxes.push({ x: pN.x, y: fy, z: pN.z, w: b.w + 0.24, h: 0.06, d: pT + 0.08, rotY, col: flashCol });
        rooftopBoxes.push({ x: pS.x, y: fy, z: pS.z, w: b.w + 0.24, h: 0.06, d: pT + 0.08, rotY, col: flashCol });
        rooftopBoxes.push({ x: pW.x, y: fy, z: pW.z, w: pT + 0.08, h: 0.06, d: b.d - pT + 0.06, rotY, col: flashCol });
        rooftopBoxes.push({ x: pE.x, y: fy, z: pE.z, w: pT + 0.08, h: 0.06, d: b.d - pT + 0.06, rotY, col: flashCol });

        // Rooftop AC units & vents (galvanized/brushed metal) for varied aerial silhouettes
        const acCount = b.ac || 1;
        for (let k = 0; k < acCount; k++) {
          const rx = (_hash(i * 11 + k, 809) - 0.5) * (b.w * 0.56);
          const rz = (_hash(i * 13 + k, 821) - 0.5) * (b.d * 0.54);
          const aw = 1.2 + _hash(i + k, 827) * 1.4;
          const ad = 1.1 + _hash(i + k, 839) * 1.2;
          const ah = 0.72 + _hash(i + k, 853) * 0.65;
          const acP = _toWorld(rx, rz);
          rooftopBoxes.push({
            x: acP.x, y: roofY + 0.16 + ah * 0.5, z: acP.z,
            w: aw, h: ah, d: ad, rotY,
            col: k === 0 && b.band === 3 ? 0x8a9298 : 0xb2b9be,
          });
        }
        // Reflective glass skylights seated on galvanized curbs
        const skyCount = b.skylight || 0;
        for (let k = 0; k < skyCount; k++) {
          const sx = (k === 0 ? -0.18 : 0.20) * b.w;
          const sz = (k === 0 ? 0.16 : -0.18) * b.d;
          const sw = Math.min(3.4, b.w * 0.26), sd = Math.min(2.2, b.d * 0.22);
          const skP = _toWorld(sx, sz);
          rooftopBoxes.push({ x: skP.x, y: roofY + 0.24, z: skP.z, w: sw + 0.18, h: 0.18, d: sd + 0.18, rotY, col: 0x8e969c });
          windowBoxes.push({ x: skP.x, y: roofY + 0.35, z: skP.z, w: sw, h: 0.08, d: sd, rotY });
        }
        // Small stair bulkhead on taller Band 3 warehouses (h >= 8.2m)
        if (b.h >= 8.2) {
          const bhP = _toWorld(-b.w * 0.24, -b.d * 0.22);
          cinderBoxes.push({
            x: bhP.x, y: roofY + 1.05, z: bhP.z,
            w: 2.8, h: 1.9, d: 2.6, rotY, col: 0x8c8e90,
          });
          rooftopBoxes.push({
            x: bhP.x, y: roofY + 2.04, z: bhP.z,
            w: 2.94, h: 0.08, d: 2.74, rotY, col: 0xa2aab0,
          });
        }
      }

      // 6. Lightweight player/NPC walk blocker (STATIC_AABBS only — ZERO Cannon.js Body!)
      if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS)) {
        const c = Math.abs(Math.cos(rotY)), s = Math.abs(Math.sin(rotY));
        const ex = b.w * 0.5 * c + b.d * 0.5 * s;
        const ez = b.w * 0.5 * s + b.d * 0.5 * c;
        const aabb = {
          minX: b.x - ex, maxX: b.x + ex,
          minZ: b.z - ez, maxZ: b.z + ez,
          y0: y0, y1: roofY + 0.2,
          _bandFill: true,
        };
        STATIC_AABBS.push(aabb);
        _bfAabbs.push(aabb);
      }
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const wallBoxGeo = _buildScaledBoxUnitGeo(3.0, 2.0, 2.0, 2.0);
    const plinthBoxGeo = _buildScaledBoxUnitGeo(4.0, 0.5, 2.0, 2.0);
    const flatRoofGeo = _buildScaledBoxUnitGeo(2.0, 1.0, 2.2, 2.2);
    const gableGeo = _buildGablePrismUnitGeo();
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let draws = 0;

    function _emitBoxPool(list, geo, mat, name, castSh, useColor) {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      im.name = name;
      im.castShadow = !!castSh;
      im.receiveShadow = true;
      im.frustumCulled = false;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.rotY || 0, 0);
        dummy.scale.set(it.w, it.h, it.d);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        if (useColor && it.col !== undefined) {
          color.setHex(it.col);
          im.setColorAt(i, color);
        }
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      structGroup.add(im);
      draws++;
    }

    _emitBoxPool(foundationBoxes, plinthBoxGeo, mats.foundationMat, 'BF_FOUNDATION_PLINTHS', false, false);
    _emitBoxPool(brickBoxes,      wallBoxGeo,   mats.wallBrick,     'BF_WALLS_BRICK',        true,  true);
    _emitBoxPool(clapBoxes,       wallBoxGeo,   mats.wallClap,      'BF_WALLS_CLAPBOARD',    true,  true);
    _emitBoxPool(stuccoBoxes,     wallBoxGeo,   mats.wallStucco,    'BF_WALLS_STUCCO',       true,  true);
    _emitBoxPool(cinderBoxes,     wallBoxGeo,   mats.wallCinder,    'BF_WALLS_CINDERBLOCK',  true,  true);
    _emitBoxPool(flatRoofs,       flatRoofGeo,  mats.roofFlat,      'BF_ROOFS_FLAT',         true,  true);
    _emitBoxPool(gableRoofs,      gableGeo,     mats.roofGable,     'BF_ROOFS_GABLE',        true,  true);
    _emitBoxPool(windowBoxes,     boxGeo,       mats.windowMat,     'BF_WINDOWS_BAND',       false, false);
    _emitBoxPool(trimBoxes,       boxGeo,       mats.trimMat,       'BF_TRIM_CORNICE',       true,  true);
    _emitBoxPool(rooftopBoxes,    boxGeo,       mats.rooftopMat,    'BF_ROOFTOP_AC',         true,  true);

    bfRoot.add(structGroup);

    const byBand = { 1: 0, 2: 0, 3: 0 };
    for (let i = 0; i < placed.length; i++) {
      byBand[placed[i].band] = (byBand[placed[i].band] || 0) + 1;
    }
    return { draws, placed, byBand, rooftopAccents: rooftopBoxes.length };
  }

  // ---- Public Lifecycle ----
  function disposeBandFill() {
    if (typeof disposeBandFoliage === 'function') disposeBandFoliage();
    if (_bfRoot) {
      if (_bfRoot.parent) _bfRoot.parent.remove(_bfRoot);
      _bfRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
      _bfRoot = null;
    }
    for (let i = 0; i < _bfTextures.length; i++) { try { _bfTextures[i].dispose(); } catch (_) {} }
    _bfTextures.length = 0;
    for (let i = 0; i < _bfMaterials.length; i++) { try { _bfMaterials[i].dispose(); } catch (_) {} }
    _bfMaterials.length = 0;
    if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS) && _bfAabbs.length) {
      for (let i = 0; i < _bfAabbs.length; i++) {
        const idx = STATIC_AABBS.indexOf(_bfAabbs[i]);
        if (idx >= 0) STATIC_AABBS.splice(idx, 1);
      }
    }
    _bfAabbs.length = 0;
  }

  function buildBandFill(parentRoot, sharedMats, ctx) {
    if (typeof THREE === 'undefined') return null;
    const host = parentRoot || (typeof scene !== 'undefined' ? scene : null);
    if (!host) return null;
    disposeBandFill();

    const bfRoot = new THREE.Group();
    bfRoot.name = 'BAND_FILL_ROOT';
    bfRoot.userData.isBaseSurface = true;

    const mats = _buildMaterials(sharedMats, ctx);
    const roadDraws = _buildRoadClosures(bfRoot, mats);
    const padDraws = _buildGroundPads(bfRoot, mats);
    const structRes = _buildFillerStructures(bfRoot, mats);

    host.add(bfRoot);
    _bfRoot = bfRoot;

    _bfSummary = {
      connectors: BAND_FILL_CONNECTORS.length,
      turnarounds: BAND_FILL_TURNAROUNDS.length,
      groundPads: BAND_FILL_GROUND_PADS.length,
      buildings: structRes.placed.length,
      buildingsByBand: structRes.byBand,
      rooftopAccents: structRes.rooftopAccents,
      drawCalls: roadDraws + padDraws + structRes.draws,
      placedBuildings: structRes.placed.slice(),
    };
    if (typeof buildBandFoliage === 'function') {
      buildBandFoliage(host, sharedMats, ctx);
    }
    return _bfSummary;
  }

  function initBandFill() {
    return buildBandFill(null, null, null);
  }

  function getBandFillSummary() {
    return _bfSummary;
  }

  global.buildBandFill = buildBandFill;
  global.initBandFill = initBandFill;
  global.disposeBandFill = disposeBandFill;
  global.bandFillSurfaceY = bandFillSurfaceY;
  global.bandFillOccupies = bandFillOccupies;
  global.getBandFillSummary = getBandFillSummary;
  global.BAND_FILL_CONNECTORS = BAND_FILL_CONNECTORS;
  global.BAND_FILL_TURNAROUNDS = BAND_FILL_TURNAROUNDS;
  global.BAND_FILL_GROUND_PADS = BAND_FILL_GROUND_PADS;
  global.BAND_FILL_BUILDINGS = BAND_FILL_BUILDINGS;
  if (typeof globalThis !== 'undefined') {
    globalThis.buildBandFill = buildBandFill;
    globalThis.initBandFill = initBandFill;
    globalThis.disposeBandFill = disposeBandFill;
    globalThis.bandFillSurfaceY = bandFillSurfaceY;
    globalThis.bandFillOccupies = bandFillOccupies;
    globalThis.getBandFillSummary = getBandFillSummary;
    globalThis.BAND_FILL_CONNECTORS = BAND_FILL_CONNECTORS;
    globalThis.BAND_FILL_TURNAROUNDS = BAND_FILL_TURNAROUNDS;
    globalThis.BAND_FILL_GROUND_PADS = BAND_FILL_GROUND_PADS;
    globalThis.BAND_FILL_BUILDINGS = BAND_FILL_BUILDINGS;
  }
})(typeof window !== 'undefined' ? window : globalThis);

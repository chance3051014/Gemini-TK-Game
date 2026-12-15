// ============================================================
// brutalist_buildings.js — Brutalist Utilitarian Mid-Rise Generator
//
// Features:
//   1. Brutalist Utilitarian Architectural Grammar:
//      • Standardized structural bays and repetitive window alignments
//        creating oppressive, machine-like uniformity
//      • Heavy raw concrete structural grid: projecting load-bearing pilotis,
//        deep horizontal cantilevered concrete sunshade brows, and spandrel slabs
//      • Deeply recessed, identical narrow utilitarian ribbon window slots
//      • Raw concrete material finishes with procedural grime (soot runoff &
//        drip stains under brows/parapets) without heavy decay/collapse
//      • Exposed 3D physical utility lines: conduit risers, industrial junction
//        trunks, busway channels, and service panels
//      • Monolithic flat roof slabs and boxy mechanical penthouses (elevator
//        overrides, HVAC chiller louvers, exhaust flues)
//      • 100% hollow modular exterior shell: breakable, physics-ready, zero
//        solid interior fill on regular stories
//
//   2. Party-Wall Footprints & Narrow Service Corridors:
//      • Mid-rise building footprints sitting in contiguous street blocks
//      • Eliminates wide alleyways, leaving only narrow utilitarian service
//        corridors (~1.8 m wide) slicing through to the block interior
//      • Sheer raw concrete corridor walls lined with exposed utility lines
//        and ground-level reinforced steel service doors
//
//   3. Public Utility Poles with Security Floodlights & Surveillance Cameras:
//      • Placed along the street front sidewalk curb directly at the mouth
//        of each narrow service corridor
//      • Concrete/steel utility mast with distribution transformer drum & crossarms
//      • Dual industrial security floodlights with glare cowls, angled down
//        to illuminate the dark service corridor
//      • Industrial surveillance camera housings with optical glass and static
//        security indicator LEDs aimed straight down each corridor
//      • Interactive with Cannon.js physics & telekinesis (can be grabbed, pinned, or yeeted)
// ============================================================

// Global registry for brutalist corridors & utility poles
const BRUTALIST_CORRIDORS = [];
const brutalistUtilityPoles = [];

// Reusable scratch vectors & quaternions (zero GC in loops)
const _buV1 = new THREE.Vector3();
const _buV2 = new THREE.Vector3();
const _buQ = new THREE.Quaternion();
const _buEuler = new THREE.Euler();
const _buUp = new THREE.Vector3(0, 1, 0);

// Palettes for raw architectural concrete, structural trim, grime, and utility steel
const BRUTALIST_PALETTE = {
  concreteMain: 0x767c82,  // mid weathered raw slate concrete body
  concreteDark: 0x585e64,  // high-density structural pilotis & cantilever brows
  concretePlinth: 0x3e444a,// heavy plinth foundation base & parapet coping
  grimeDrip:    0x32383e,  // weathered soot / runoff band under ledges
  steelUtility: 0x282e34,  // exposed conduits, junction boxes, busway channels
  steelDoor:    0x242a30,  // reinforced utilitarian blast/service doors
  louverIntake: 0x1c2226,  // dark ventilation intake slots
  interiorFloor: 0x4a5056, // weathered slate vestibule interior floor slab
  interiorWall: 0x62686e,  // smooth raw concrete interior vestibule wall
  interiorCeiling: 0x3a4046, // exposed ribbed interior ceiling slab
};

// ============================================================
// 1. Brutalist Mid-Rise Building Generator
// ============================================================

function generateBrutalistBuildingSpecs(b, addHelper) {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return [];
  const specs = [];
  const add = (x, y, z, w, h, d, mat, mass, tint, tag) => {
    const finalTag = tag || 'EXT_facade';
    specs.push({ x, y, z, w, h, d, mat, mass, tint, tag: finalTag });
    if (typeof addHelper === 'function' && addHelper !== add) {
      addHelper(x, y, z, w, h, d, mat, mass, tint, finalTag);
    }
  };

  const seed = Math.abs(typeof hash2i === 'function' ? hash2i(b.x | 0, b.z | 0) : ((b.x * 73 + b.z * 137) | 0));
  const pal = BRUTALIST_PALETTE;

  // Determine street-facing orientation
  const streetInfo = typeof buildingStreetFaces === 'function'
    ? buildingStreetFaces(b)
    : { primary: { axis: 'x', sign: 1 }, secondary: null, faces: { px: true } };

  const isStreetFace = (axis, sign) => {
    const k = axis === 'x' ? (sign > 0 ? 'px' : 'nx') : (sign > 0 ? 'pz' : 'nz');
    return streetInfo && streetInfo.faces && streetInfo.faces[k];
  };
  const isPrimaryFace = (axis, sign) =>
    !!(streetInfo && streetInfo.primary && streetInfo.primary.axis === axis && streetInfo.primary.sign === sign);

  // Height & Story partitioning (mid-rise: typically 4 to 7 stories, 12 to 24 m)
  // Mandates clear base-middle-top architectural zoning:
  //   Base: Heavy plinth, ground-level pilotis, walk-in enterable vestibule, blast entrance
  //   Middle: Repetitive modular bays on fixed 3.0m bay pitch, ribbon windows, grime drip bands
  //   Top: Flat roof deck, stepped parapet, boxy elevator override penthouse, HVAC chillers
  const totalH = Math.max(10, b.h || 15);
  const floors = Math.max(3, Math.round(totalH / 3.2));
  const groundH = Math.min(4.3, Math.max(3.6, totalH * 0.26));
  const midH = (totalH - groundH) / (floors - 1);
  const fhs = [groundH];
  for (let i = 1; i < floors; i++) fhs.push(midH);

  // Structural dimensions
  const wallT = 0.60;       // heavy raw concrete exterior wall thickness
  const glassT = 0.48;      // glazing thickness for solid structural support (>0.40)
  const winRecess = 0.16;   // deeply recessed utilitarian window reveal (0.16m + 0.48m glass = 0.44m overlap)
  const pierW = 0.64;       // structural concrete piloti width (projects +0.14 proud)
  const pierProud = 0.14;   // piloti projection proud of exterior wall face
  const browProud = 0.28;   // heavy cantilevered sunshade brow projection
  const plinthH = 0.65;     // base plinth (0.35 buried below grade + 0.30 visible)
  const bayTargetW = 3.0;   // standardized structural bay pitch (oppressive uniformity)

  const hx = b.w * 0.5;
  const hz = b.d * 0.5;

  // Helper: place an aligned box on one of the 4 building facade planes
  const addFaceBox = (axis, sign, u, y, spanU, boxH, boxD, inset, mName, mass, mTint, tag) => {
    const ext = (axis === 'x' ? hx : hz);
    const cNormal = sign * (ext - inset - boxD * 0.5);
    if (axis === 'x') add(cNormal, y, u, boxD, boxH, spanU, mName, mass, mTint, tag);
    else add(u, y, cNormal, spanU, boxH, boxD, mName, mass, mTint, tag);
  };

  // Helper: add perimeter horizontal structural rings (plinths, brows, parapets)
  const addPerimeterRing = (yCenter, ringH, bw, bd, depth, proud, mName, mTint, tag) => {
    const rx = bw * 0.5, rz = bd * 0.5;
    const outerX = rx + proud, outerZ = rz + proud;
    const cx = outerX - depth * 0.5, cz = outerZ - depth * 0.5;
    const spanX = bw + 2 * proud;
    const spanZ = Math.max(0.5, bd + 2 * proud - 2 * depth);
    add(0, yCenter,  cz, spanX, ringH, depth, mName, 0, mTint, tag);
    add(0, yCenter, -cz, spanX, ringH, depth, mName, 0, mTint, tag);
    add( cx, yCenter, 0, depth, ringH, spanZ, mName, 0, mTint, tag);
    add(-cx, yCenter, 0, depth, ringH, spanZ, mName, 0, mTint, tag);
  };

  // ---- 1. BASE ZONE: Base Plinth & Ground Floor Slab (Flush Seated on Grade) ----
  // Reaches local y <= 0.05 so it seats flush into BUILDING_BASE_BURY without floating.
  addPerimeterRing(plinthH * 0.5, plinthH, b.w, b.d, 0.76, 0.08, 'concrete', pal.concretePlinth, 'EXT_base_plinth');
  add(0, 0.24, 0, Math.max(1, b.w - 1.0), 0.32, Math.max(1, b.d - 1.0), 'concrete', 220, pal.concreteDark, 'EXT_base_slab');

  // ---- 2. Floor-by-Floor Brutalist Structural Bays ----
  let y0 = plinthH;
  for (let f = 0; f < floors; f++) {
    const fh = (f === 0) ? Math.max(2.6, fhs[0] - plinthH) : fhs[f];
    const floorTop = y0 + fh;
    const browH = f === 0 ? 0.44 : 0.38;
    const wallAvailH = Math.max(1.8, fh - browH);
    const browY = floorTop - browH * 0.5;

    // Corner pilotis / structural columns (continuous from plinth to roof)
    const pilW = 0.88;
    const pilH = fh;
    const pilY = y0 + pilH * 0.5;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      add(sx * (hx + pierProud - pilW * 0.5), pilY, sz * (hz + pierProud - pilW * 0.5),
        pilW, pilH, pilW, 'concrete', 0, pal.concreteDark);
    }

    // 4 exterior walls
    const wallDefs = [
      { axis: 'z', sign:  1, span: Math.max(2.0, b.w - 2 * (pilW - pierProud)) },
      { axis: 'z', sign: -1, span: Math.max(2.0, b.w - 2 * (pilW - pierProud)) },
      { axis: 'x', sign:  1, span: Math.max(2.0, b.d - 2 * (pilW - pierProud)) },
      { axis: 'x', sign: -1, span: Math.max(2.0, b.d - 2 * (pilW - pierProud)) },
    ];

    for (const wd of wallDefs) {
      const isFront = isStreetFace(wd.axis, wd.sign);
      const isMain = isPrimaryFace(wd.axis, wd.sign);
      const isPartyOrCorridor = !isFront; // side/corridor or party wall
      const span = wd.span;
      const nBays = Math.max(1, Math.round(span / bayTargetW));
      const bayW = span / nBays;

      if (f === 0 && isFront) {
        // ---- GROUND-FLOOR UTILITARIAN FRONTAGE ----
        const bulkH = 0.85;
        const transomH = 0.48;
        const midWallH = Math.max(1.2, wallAvailH - bulkH - transomH);
        const yBulk = y0 + bulkH * 0.5;
        const yMid = y0 + bulkH + midWallH * 0.5;
        const yTransom = y0 + bulkH + midWallH + transomH * 0.5;
        const entryBay = isMain ? Math.floor(nBays * 0.5) : -1;

        // Heavy concrete transom lintel beam
        addFaceBox(wd.axis, wd.sign, 0, yTransom, span, transomH, wallT + 0.08, -0.04, 'concrete', 0, pal.concreteDark, 'EXT_base_transom');
        // Bulkhead plinth along base
        addFaceBox(wd.axis, wd.sign, 0, yBulk, span, bulkH, wallT + 0.06, -0.03, 'concrete', 0, pal.concretePlinth, 'EXT_base_bulkhead');

        for (let i = 0; i < nBays; i++) {
          const u = -span * 0.5 + (i + 0.5) * bayW;

          // Prominent vertical structural concrete piloti dividing bays
          if (i < nBays - 1) {
            addFaceBox(wd.axis, wd.sign, u + bayW * 0.5, y0 + wallAvailH * 0.5, pierW, wallAvailH, wallT + pierProud * 2, -pierProud, 'concrete', 0, pal.concreteDark, 'EXT_base_piloti');
          }

          if (i === entryBay) {
            // Reinforced utilitarian personnel / airlock portal (deeply recessed steel door)
            const doorW = Math.min(2.4, Math.max(1.2, bayW - 0.8));
            const doorH = wallAvailH - transomH;
            const sideW = (bayW - doorW) * 0.5;
            if (sideW > 0.3) {
              addFaceBox(wd.axis, wd.sign, u - (doorW + sideW) * 0.5, y0 + doorH * 0.5, sideW, doorH, wallT + 0.12, -0.06, 'concrete', 0, pal.concreteDark, 'EXT_base_portal');
              addFaceBox(wd.axis, wd.sign, u + (doorW + sideW) * 0.5, y0 + doorH * 0.5, sideW, doorH, wallT + 0.12, -0.06, 'concrete', 0, pal.concreteDark, 'EXT_base_portal');
            }
            // Threshold step supporting the door
            addFaceBox(wd.axis, wd.sign, u, y0 + 0.15, doorW + 0.2, 0.30, wallT + 0.10, -0.05, 'concrete', 0, pal.concretePlinth, 'EXT_base_threshold');
            // Reinforced steel blast door with narrow inspection slit
            addFaceBox(wd.axis, wd.sign, u, y0 + 0.30 + (doorH - 0.30) * 0.5, doorW, doorH - 0.30, 0.48, 0.10, 'rust', 35, pal.steelDoor, 'EXT_steel_door');

            // Enterable interior walk-in vestibule behind portal (tagged with INT_ prefix)
            const vestDepth = Math.min(3.2, Math.max(2.0, (wd.axis === 'x' ? b.w : b.d) * 0.25));
            const vestWidth = Math.min(3.2, bayW + 0.4);
            const sideT = 0.50; // robust 0.50m load-bearing structural support wall
            // Side walls extending from y0 to ceiling
            addFaceBox(wd.axis, wd.sign, u - (vestWidth - sideT) * 0.5, y0 + doorH * 0.5, sideT, doorH, vestDepth + wallT, 0, 'concrete', 0, pal.interiorWall, 'INT_vestibule_wall');
            addFaceBox(wd.axis, wd.sign, u + (vestWidth - sideT) * 0.5, y0 + doorH * 0.5, sideT, doorH, vestDepth + wallT, 0, 'concrete', 0, pal.interiorWall, 'INT_vestibule_wall');
            // Vestibule floor slab at ground level
            const vestFloorH = 0.24;
            addFaceBox(wd.axis, wd.sign, u, y0 + vestFloorH * 0.5, vestWidth, vestFloorH, vestDepth + wallT, 0, 'concrete', 0, pal.interiorFloor, 'INT_vestibule_floor');
            // Ceiling slab resting squarely on the 0.50m side walls and transom beam
            const ceilH = 0.30;
            addFaceBox(wd.axis, wd.sign, u, y0 + doorH + ceilH * 0.5, vestWidth, ceilH, vestDepth + wallT, 0, 'concrete', 0, pal.interiorCeiling, 'INT_vestibule_ceiling');
          } else {
            // Utilitarian ground bays: high security ribbon window or louvered intake
            const useLouver = (i % 2 === 1);
            if (useLouver) {
              // Industrial ventilation intake grille (seated flush on bulkhead)
              addFaceBox(wd.axis, wd.sign, u, yMid, bayW - pierW * 0.6, midWallH * 0.75, 0.48, 0.10, 'rust', 20, pal.louverIntake, 'EXT_louver');
            } else {
              // Heavy security ribbon window
              addFaceBox(wd.axis, wd.sign, u, yMid, bayW - pierW * 0.6, midWallH * 0.70, glassT, winRecess, 'glass', 18, undefined, 'EXT_middle_window');
            }
          }
        }
      } else if (f === 0 && isPartyOrCorridor) {
        // ---- GROUND-FLOOR SERVICE CORRIDOR / PARTY-WALL FACE ----
        addFaceBox(wd.axis, wd.sign, 0, y0 + wallAvailH * 0.5, span, wallAvailH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_base_corridor_wall');

        // Ground-level heavy steel utility/service egress door opening into the corridor
        const doorU = (seed & 1 ? 1 : -1) * Math.min(span * 0.3, 3.2);
        // Threshold support step
        addFaceBox(wd.axis, wd.sign, doorU, y0 + 0.15, 1.6, 0.30, wallT + 0.08, -0.04, 'concrete', 0, pal.concretePlinth, 'EXT_base_threshold');
        addFaceBox(wd.axis, wd.sign, doorU, y0 + 0.30 + (2.5 - 0.30) * 0.5, 1.4, 2.2, 0.48, 0.08, 'rust', 25, pal.steelDoor, 'EXT_steel_door');
      } else {
        // ---- 2. MIDDLE ZONE: STANDARDIZED STRUCTURAL BAYS & OPPRESSIVE UNIFORMITY ----
        const spandrelH = 1.15;
        const lintelH = 0.35;
        const winH = Math.max(0.85, wallAvailH - spandrelH - lintelH);
        const ySp = y0 + spandrelH * 0.5;
        const yWin = y0 + spandrelH + winH * 0.5;
        const yLintel = y0 + spandrelH + winH + lintelH * 0.5;

        // Continuous raw concrete spandrel & lintel bands
        addFaceBox(wd.axis, wd.sign, 0, ySp, span, spandrelH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_middle_spandrel');
        addFaceBox(wd.axis, wd.sign, 0, yLintel, span, lintelH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_middle_lintel');

        if (isFront) {
          // Street-facing upper facade: standardized modular ribbon bays
          for (let i = 0; i < nBays; i++) {
            const u = -span * 0.5 + (i + 0.5) * bayW;
            const openW = Math.max(0.85, bayW - pierW);

            // Deeply recessed utilitarian ribbon window pane
            addFaceBox(wd.axis, wd.sign, u, yWin, openW, winH, glassT, winRecess, 'glass', 18, undefined, 'EXT_middle_window');

            // Prominent projecting concrete pilotis dividing each bay
            if (i < nBays - 1) {
              addFaceBox(wd.axis, wd.sign, u + bayW * 0.5, yWin, pierW, winH, wallT + pierProud * 2, -pierProud, 'concrete', 0, pal.concreteDark, 'EXT_middle_piloti');
            }
          }

          // Procedural grime / soot drip band right under the cantilever brow (seated on lintel)
          addFaceBox(wd.axis, wd.sign, 0, yLintel + lintelH * 0.5 - 0.08, span, 0.16, wallT + 0.04, -0.02, 'concrete', 0, pal.grimeDrip, 'EXT_middle_grime');
        } else {
          // Party-wall and narrow service corridor side faces
          const useSlit = (span > 8 && f >= 1);
          if (useSlit) {
            const slitBays = Math.max(1, Math.floor(span / 4.5));
            const sBayW = span / slitBays;
            for (let si = 0; si < slitBays; si++) {
              const su = -span * 0.5 + (si + 0.5) * sBayW;
              const slitW = 0.95;
              const solidW = (sBayW - slitW) * 0.5;
              addFaceBox(wd.axis, wd.sign, su, yWin, slitW, winH, glassT, winRecess, 'glass', 18, undefined, 'EXT_middle_window');
              addFaceBox(wd.axis, wd.sign, su - (slitW + solidW) * 0.5, yWin, solidW, winH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_middle_corridor_wall');
              addFaceBox(wd.axis, wd.sign, su + (slitW + solidW) * 0.5, yWin, solidW, winH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_middle_corridor_wall');
            }
          } else {
            // Solid monolithic party-wall panel
            addFaceBox(wd.axis, wd.sign, 0, yWin, span, winH, wallT, 0, 'concrete', 0, pal.concreteMain, 'EXT_party_wall');
          }
        }
      }

      // Exposed 3D physical utility lines on corridor/rear faces
      if (isPartyOrCorridor) {
        // Continuous vertical electrical conduit chase riser extending floor-by-floor
        const conduitU = (seed * 17 + wd.sign * 3) % 2 === 0 ? span * 0.32 : -span * 0.32;
        addFaceBox(wd.axis, wd.sign, conduitU, y0 + fh * 0.5, 0.54, fh, 0.52, -0.14, 'rust', 15, pal.steelUtility, 'EXT_utility_line');

        // Industrial junction trunks at floor level
        if (f % 2 === 1) {
          addFaceBox(wd.axis, wd.sign, conduitU, y0 + 0.48, 0.74, 0.96, 0.56, -0.16, 'rust', 20, pal.steelUtility, 'EXT_junction_box');
        }
      }
    }

    // Heavy horizontal cantilevered concrete brow slab over every story
    addPerimeterRing(browY, browH, b.w, b.d, wallT + browProud, browProud, 'concrete', pal.concreteDark, 'EXT_middle_brow');

    y0 = floorTop;
  }

  // ---- 3. TOP ZONE: Monolithic Flat Slab & Parapet with Heavy Coping ----
  const roofY = y0;
  const ph = 1.15; // heavy brutalist parapet height
  const pt = 0.55; // parapet thickness

  // Heavy flat roof deck slab sealing the hollow shell
  add(0, roofY - 0.12, 0, Math.max(1, b.w - 0.2), 0.40, Math.max(1, b.d - 0.2), 'concrete', 260, pal.concreteDark, 'EXT_roof_deck');

  // Stark perimeter raw concrete parapet walls
  add(0, roofY + 0.12 + ph * 0.5,  hz - pt * 0.5, b.w, ph, pt, 'concrete', 0, pal.concreteMain, 'EXT_parapet_wall');
  add(0, roofY + 0.12 + ph * 0.5, -hz + pt * 0.5, b.w, ph, pt, 'concrete', 0, pal.concreteMain, 'EXT_parapet_wall');
  add( hx - pt * 0.5, roofY + 0.12 + ph * 0.5, 0, pt, ph, Math.max(0.5, b.d - 2 * pt), 'concrete', 0, pal.concreteMain, 'EXT_parapet_wall');
  add(-hx + pt * 0.5, roofY + 0.12 + ph * 0.5, 0, pt, ph, Math.max(0.5, b.d - 2 * pt), 'concrete', 0, pal.concreteMain, 'EXT_parapet_wall');

  // Heavy chamfered concrete coping cap
  addPerimeterRing(roofY + 0.12 + ph + 0.10, 0.20, b.w, b.d, pt + 0.16, 0.10, 'concrete', pal.concretePlinth, 'EXT_parapet_coping');

  // ---- 4. Boxy Mechanical Penthouses & Industrial Rooftop Units ----
  // Central concrete elevator machine override room
  const pentW = Math.min(b.w * 0.44, 7.2);
  const pentD = Math.min(b.d * 0.42, 5.6);
  const pentH = 3.2;
  const pentX = (seed % 3 === 0) ? -hx * 0.18 : (seed % 3 === 1) ? hx * 0.18 : 0;
  const pentZ = (seed % 2 === 0) ? -hz * 0.15 : hz * 0.15;

  add(pentX, roofY + pentH * 0.5, pentZ, pentW, pentH, pentD, 'concrete', 240, pal.concreteMain, 'EXT_penthouse');
  // Elevator penthouse coping
  add(pentX, roofY + pentH + 0.10, pentZ, pentW + 0.4, 0.20, pentD + 0.4, 'concrete', 60, pal.concretePlinth, 'EXT_penthouse_coping');

  // Industrial HVAC chiller enclosures with horizontal intake louvers
  const chillerX = pentX > 0 ? pentX - pentW * 0.5 - 2.0 : pentX + pentW * 0.5 + 2.0;
  if (Math.abs(chillerX) < hx - 2.0) {
    add(chillerX, roofY + 0.95, pentZ, 2.8, 1.9, 2.2, 'rust', 120, pal.steelUtility, 'EXT_chiller');
    // Louver panel sitting on chiller deck
    add(chillerX, roofY + 1.9 + 0.25, pentZ, 2.2, 0.50, 1.8, 'rust', 20, pal.louverIntake, 'EXT_chiller_louver');
  }

  // Heavy industrial ventilation exhaust flues / steel utility stacks
  const stackX = (seed % 2 === 0) ? hx * 0.28 : -hx * 0.28;
  const stackZ = (seed % 3 === 0) ? hz * 0.28 : -hz * 0.28;
  add(stackX, roofY + 2.1, stackZ, 0.65, 4.2, 0.65, 'rust', 35, pal.steelUtility, 'EXT_exhaust_flue');

  // Electrical utility conduit junction boxes terminating on the roof
  add(stackX + 0.8, roofY + 0.55, stackZ, 0.75, 1.1, 0.55, 'rust', 25, pal.steelUtility, 'EXT_junction_box');

  return specs;
}

// ============================================================
// 2. Party-Wall Footprints & Narrow Service Corridors Layout
// ============================================================

// Populates corridor metadata for public utility poles and lighting across all sectors
function registerBrutalistCorridors() {
  BRUTALIST_CORRIDORS.length = 0;
  if (typeof BUILDINGS === 'undefined' || !Array.isArray(BUILDINGS)) return;

  const cityBldgs = BUILDINGS.filter(b => b.style === 'city' || b.grammar === 'brutalist' || b.style === 'brutalist');
  const seen = new Set();

  for (let i = 0; i < cityBldgs.length; i++) {
    for (let j = i + 1; j < cityBldgs.length; j++) {
      const b1 = cityBldgs[i], b2 = cityBldgs[j];

      // Case 1: Adjacent along X (same Z row, corridor running north-south along Z)
      if (Math.abs(b1.z - b2.z) <= 3.2) {
        const left = b1.x < b2.x ? b1 : b2;
        const right = b1.x < b2.x ? b2 : b1;
        const gap = (right.x - right.w * 0.5) - (left.x + left.w * 0.5);
        const overlapZ = Math.min(left.z + left.d * 0.5, right.z + right.d * 0.5) - Math.max(left.z - left.d * 0.5, right.z - right.d * 0.5);
        if (gap >= 1.4 && gap <= 2.4 && overlapZ >= 4.5) {
          const cx = (left.x + left.w * 0.5 + right.x - right.w * 0.5) * 0.5;
          const cz = (left.z + right.z) * 0.5;
          const key = 'z_' + Math.round(cx * 10) + '_' + Math.round(cz * 10);
          if (!seen.has(key)) {
            seen.add(key);
            const sf1 = typeof buildingStreetFaces === 'function' ? buildingStreetFaces(left) : null;
            const sf2 = typeof buildingStreetFaces === 'function' ? buildingStreetFaces(right) : null;
            const facesPZ = (sf1 && sf1.faces && sf1.faces.pz) || (sf2 && sf2.faces && sf2.faces.pz) || (cz <= 500);

            let mouthZ, normalZ, poleZ;
            if (facesPZ) {
              mouthZ = Math.max(left.z + left.d * 0.5, right.z + right.d * 0.5);
              normalZ = -1; // look north into corridor from south mouth
              poleZ = mouthZ + 2.5;
            } else {
              mouthZ = Math.min(left.z - left.d * 0.5, right.z - right.d * 0.5);
              normalZ = 1; // look south into corridor from north mouth
              poleZ = mouthZ - 2.5;
            }

            BRUTALIST_CORRIDORS.push({
              id: 'corridor_z_' + Math.round(cx) + '_' + Math.round(cz),
              axis: 'z',
              normalX: 0,
              normalZ,
              corridorCenter: { x: cx, z: cz },
              mouthX: cx,
              mouthZ,
              length: overlapZ,
              width: 1.8,
              poleX: cx,
              poleZ,
            });
          }
        }
      }

      // Case 2: Adjacent along Z (same X column, corridor running east-west along X)
      if (Math.abs(b1.x - b2.x) <= 3.2) {
        const bottom = b1.z < b2.z ? b1 : b2;
        const top = b1.z < b2.z ? b2 : b1;
        const gap = (top.z - top.d * 0.5) - (bottom.z + bottom.d * 0.5);
        const overlapX = Math.min(bottom.x + bottom.w * 0.5, top.x + top.w * 0.5) - Math.max(bottom.x - bottom.w * 0.5, top.x - top.w * 0.5);
        if (gap >= 1.4 && gap <= 2.4 && overlapX >= 4.5) {
          const cx = (bottom.x + top.x) * 0.5;
          const cz = (bottom.z + bottom.d * 0.5 + top.z - top.d * 0.5) * 0.5;
          const key = 'x_' + Math.round(cx * 10) + '_' + Math.round(cz * 10);
          if (!seen.has(key)) {
            seen.add(key);
            const facesPX = cx < 200;
            let mouthX, normalX, poleX;
            if (facesPX) {
              mouthX = Math.max(bottom.x + bottom.w * 0.5, top.x + top.w * 0.5);
              normalX = -1; // look west into corridor from east mouth
              poleX = mouthX + 4.5;
            } else {
              mouthX = Math.min(bottom.x - bottom.w * 0.5, top.x - top.w * 0.5);
              normalX = 1; // look east into corridor from west mouth
              poleX = mouthX - 4.5;
            }

            BRUTALIST_CORRIDORS.push({
              id: 'corridor_x_' + Math.round(cx) + '_' + Math.round(cz),
              axis: 'x',
              normalX,
              normalZ: 0,
              corridorCenter: { x: cx, z: cz },
              mouthX,
              mouthZ: cz,
              length: overlapX,
              width: 1.8,
              poleX,
              poleZ: cz,
            });
          }
        }
      }

      // Case 3: Adjacent along 30-degree diagonal parcels
      if (b1.diagonalParcel && b2.diagonalParcel && Math.abs(b1.ry - b2.ry) < 0.1) {
        const ddx = b2.x - b1.x, ddz = b2.z - b1.z;
        const dist = Math.hypot(ddx, ddz);
        const avgDim = (b1.d + b2.d) * 0.5;
        const gap = +(dist - avgDim).toFixed(2);
        if (gap >= 1.4 && gap <= 2.4) {
          const cx = (b1.x + b2.x) * 0.5, cz = (b1.z + b2.z) * 0.5;
          const key = 'diag_' + Math.round(cx * 10) + '_' + Math.round(cz * 10);
          if (!seen.has(key)) {
            seen.add(key);
            const udx = ddx / dist, udz = ddz / dist;
            const normalX = -udz, normalZ = udx;
            const mouthX = cx + normalX * (b1.w * 0.5);
            const mouthZ = cz + normalZ * (b1.w * 0.5);
            BRUTALIST_CORRIDORS.push({
              id: 'corridor_diag_' + Math.round(cx) + '_' + Math.round(cz),
              axis: 'diag',
              normalX,
              normalZ,
              corridorCenter: { x: cx, z: cz },
              mouthX,
              mouthZ,
              length: (b1.w + b2.w) * 0.5,
              width: 1.8,
              poleX: mouthX + normalX * 2.5,
              poleZ: mouthZ + normalZ * 2.5,
            });
          }
        }
      }
    }
  }
}

if (!(typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE)) {
  registerBrutalistCorridors();
}

// ============================================================
// 3. Public Utility Poles with Security Floodlights & Cameras
// ============================================================

function initBrutalistUtilityPoles() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  if (brutalistUtilityPoles.length) return;
  registerBrutalistCorridors();

  // Shared reusable geometries
  const baseGeo    = new THREE.CylinderGeometry(0.22, 0.26, 0.50, 10);
  const poleGeo    = new THREE.CylinderGeometry(0.12, 0.15, 6.8, 10);
  const capGeo     = new THREE.CylinderGeometry(0.16, 0.13, 0.22, 8);
  const crossarmGeo = new THREE.BoxGeometry(1.9, 0.12, 0.14);
  const insulatorGeo = new THREE.CylinderGeometry(0.05, 0.06, 0.20, 6);
  const transGeo   = new THREE.CylinderGeometry(0.26, 0.26, 0.82, 10);
  const armGeo     = new THREE.BoxGeometry(0.75, 0.08, 0.08);
  const floodGeo   = new THREE.BoxGeometry(0.36, 0.22, 0.28);
  const lensGeo    = new THREE.PlaneGeometry(0.32, 0.18);
  const camBodyGeo = new THREE.BoxGeometry(0.18, 0.16, 0.38);
  const camLensGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.12, 8);
  camLensGeo.rotateX(Math.PI * 0.5);
  const ledGeo     = new THREE.SphereGeometry(0.024, 6, 6);

  // Materials
  const matPole = typeof MAT_CURB === 'function' ? MAT_CURB() : new THREE.MeshStandardMaterial({ color: 0x686e74, roughness: 0.88, metalness: 0.1 });
  const matIron = typeof MAT_IRON === 'function' ? MAT_IRON() : new THREE.MeshStandardMaterial({ color: 0x3a4046, roughness: 0.55, metalness: 0.75 });
  const matGlass = typeof MAT_GLASS === 'function' ? MAT_GLASS() : new THREE.MeshStandardMaterial({ color: 0x1a2430, roughness: 0.2, metalness: 0.5 });
  const matFloodLens = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffeedd,
    emissiveIntensity: 2.5,
    roughness: 0.2,
    metalness: 0.1,
  });
  const matCameraLed = new THREE.MeshBasicMaterial({ color: 0xff1a10 }); // clean static red optic LED

  for (const c of BRUTALIST_CORRIDORS) {
    let x = c.poleX, z = c.poleZ;
    let baseH = typeof heightAt === 'function' ? heightAt(x, z) : 0;
    let lift = typeof sidewalkLiftAt === 'function' ? sidewalkLiftAt(x, z) : 0.186;
    let gy = baseH + lift;

    if (typeof MASTER_PLANNER !== 'undefined') {
      let a = MASTER_PLANNER.anchorProp({
        kind: 'utility_pole', surface: 'sidewalk',
        x, z, hx: 0.30, hz: 0.30, hy: 3.6,
        allowSnap: true, allowNudge: true, maxSnapDist: 8,
      });
      if (!a.ok) {
        a = MASTER_PLANNER.anchorProp({
          kind: 'utility_pole', surface: 'terrain',
          x, z, hx: 0.30, hz: 0.30, hy: 3.6,
          allowSnap: false, allowNudge: true,
        });
      }
      if (a.ok) {
        x = a.x; z = a.z; gy = a.y;
        c.poleX = x; c.poleZ = z;
      }
    }

    const poleGroup = new THREE.Group();
    poleGroup.name = 'EXT_utility_pole';
    poleGroup.position.set(x, gy + 3.6, z);
    if (typeof scene !== 'undefined' && scene) scene.add(poleGroup);
    if (typeof registerExtMesh === 'function') registerExtMesh(poleGroup);
    else if (typeof window !== 'undefined' && window.EXT_MESHES) window.EXT_MESHES.push(poleGroup);

    const vis = new THREE.Group();
    vis.position.y = -3.6; // offset so visual origin matches base
    poleGroup.add(vis);

    // 1. Concrete Base Plinth & Steel Mast
    const baseMesh = new THREE.Mesh(baseGeo, matPole);
    baseMesh.position.y = 0.25;
    baseMesh.castShadow = baseMesh.receiveShadow = true;

    const mastMesh = new THREE.Mesh(poleGeo, matPole);
    mastMesh.position.y = 3.65;
    mastMesh.castShadow = mastMesh.receiveShadow = true;

    const capMesh = new THREE.Mesh(capGeo, matIron);
    capMesh.position.y = 7.15;
    capMesh.castShadow = true;
    vis.add(baseMesh, mastMesh, capMesh);

    // 2. High-Voltage Distribution Transformer & Crossarms
    const crossarm1 = new THREE.Mesh(crossarmGeo, matIron);
    crossarm1.position.set(0, 6.75, 0);
    crossarm1.rotation.y = c.normalX !== 0 ? 0 : Math.PI * 0.5;
    crossarm1.castShadow = true;
    vis.add(crossarm1);

    const crossarm2 = new THREE.Mesh(crossarmGeo, matIron);
    crossarm2.position.set(0, 6.35, 0);
    crossarm2.rotation.y = c.normalX !== 0 ? 0 : Math.PI * 0.5;
    crossarm2.castShadow = true;
    vis.add(crossarm2);

    // Insulators
    for (const off of [-0.75, -0.25, 0.25, 0.75]) {
      const ins = new THREE.Mesh(insulatorGeo, matPole);
      if (c.normalX !== 0) ins.position.set(off, 6.90, 0);
      else ins.position.set(0, 6.90, off);
      vis.add(ins);
    }

    // Heavy utility transformer drum
    const trans = new THREE.Mesh(transGeo, matIron);
    const transOff = c.normalX !== 0 ? (c.normalX > 0 ? -0.32 : 0.32) : 0.32;
    trans.position.set(c.normalX !== 0 ? transOff : 0, 5.2, c.normalX === 0 ? transOff : 0);
    trans.castShadow = trans.receiveShadow = true;
    vis.add(trans);

    // 3. Dual Security Floodlights Aimed Down the Narrow Corridor
    const aimYaw = Math.atan2(c.normalX, c.normalZ); // yaw toward corridor mouth
    const floodRig = new THREE.Group();
    floodRig.name = 'EXT_security_floodlight';
    floodRig.position.set(0, 5.8, 0);
    floodRig.rotation.y = aimYaw;
    vis.add(floodRig);
    if (typeof registerExtMesh === 'function') registerExtMesh(floodRig);

    // Cantilever bracket arm
    const fArm = new THREE.Mesh(armGeo, matIron);
    fArm.position.set(0, 0, 0.42);
    fArm.castShadow = true;
    floodRig.add(fArm);

    // Dual floodlight heads angled down at 32°
    const fHeadGroup = new THREE.Group();
    fHeadGroup.position.set(0, 0, 0.80);
    fHeadGroup.rotation.x = 0.55; // ~31.5° downward tilt into corridor
    floodRig.add(fHeadGroup);

    for (const sx of [-0.24, 0.24]) {
      const floodCasing = new THREE.Mesh(floodGeo, matIron);
      floodCasing.name = 'EXT_floodlight_casing';
      floodCasing.position.set(sx, 0, 0);
      floodCasing.castShadow = true;

      const floodLens = new THREE.Mesh(lensGeo, matFloodLens);
      floodLens.name = 'EXT_floodlight_lens';
      floodLens.position.set(sx, 0, 0.145);
      fHeadGroup.add(floodCasing, floodLens);
    }

    // Active corridor spotlight
    const spot = new THREE.SpotLight(0xffeedd, 2.2, 28, 0.52, 0.65, 1.2);
    spot.position.set(x + c.normalX * 0.8, gy + 5.8, z + c.normalZ * 0.8);
    // Target positioned down the corridor centerline
    const targetObj = new THREE.Object3D();
    targetObj.position.set(
      c.corridorCenter.x,
      gy + 0.6,
      c.corridorCenter.z
    );
    if (typeof scene !== 'undefined' && scene) {
      scene.add(targetObj);
      spot.target = targetObj;
      scene.add(spot);
    }

    // 4. Industrial CCTV Surveillance Security Camera
    const camRig = new THREE.Group();
    camRig.name = 'EXT_camera_rig';
    camRig.position.set(0, 4.85, 0);
    camRig.rotation.y = aimYaw;
    vis.add(camRig);

    const camArm = new THREE.Mesh(armGeo, matIron);
    camArm.position.set(0, 0, 0.32);
    camArm.scale.set(0.6, 0.8, 0.8);
    camRig.add(camArm);

    const camHead = new THREE.Group();
    camHead.position.set(0, -0.08, 0.62);
    camHead.rotation.x = 0.28; // ~16° tilt aiming straight down the narrow corridor
    camRig.add(camHead);

    const camBody = new THREE.Mesh(camBodyGeo, matIron);
    camBody.name = 'EXT_cctv_camera';
    camBody.castShadow = true;
    if (typeof registerExtMesh === 'function') registerExtMesh(camBody);

    const camLens = new THREE.Mesh(camLensGeo, matGlass);
    camLens.position.set(0, -0.01, 0.20);

    const camLed = new THREE.Mesh(ledGeo, matCameraLed);
    camLed.position.set(0.06, 0.05, 0.19); // top-corner surveillance LED

    camHead.add(camBody, camLens, camLed);

    // 5. Physics Body & Telekinesis Integration
    const rec = {
      corridor: c,
      group: poleGroup,
      vis,
      spot,
      targetObj,
      floodMat: matFloodLens,
      mass: 45,
      support: 3.6,
      home: new CANNON.Vec3(x, gy + 3.6, z),
      hitMeshes: [],
      held: false,
    };

    const body = new CANNON.Body({ mass: rec.mass, position: rec.home.clone() });
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.24, 3.6, 0.24)));
    body.allowSleep = true;
    if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
    body.sleep();
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.addBody(body);
    rec.body = body;

    // Register mesh references for crosshair / TK raycasting
    poleGroup.traverse(o => {
      if (o.isMesh) {
        o.userData.lamp = rec;
        o.userData.brutalistPole = rec;
        rec.hitMeshes.push(o);
      }
    });

    brutalistUtilityPoles.push(rec);
  }
}

// TK hooks & per-frame loop updates
function brutalistPoleHitMeshes() {
  const out = [];
  for (let i = 0; i < brutalistUtilityPoles.length; i++) {
    out.push(...brutalistUtilityPoles[i].hitMeshes);
  }
  return out;
}

function updateBrutalistUtilityPoles(dt, time) {
  if (!brutalistUtilityPoles.length) return;

  const maxActiveSpots = 8;
  const distList = [];
  const hasDistFn = typeof distToPlayer === 'function';

  for (let i = 0; i < brutalistUtilityPoles.length; i++) {
    const p = brutalistUtilityPoles[i];
    const b = p.body;
    if (!b) continue;

    const px = b.position.x, pz = b.position.z;
    const d = hasDistFn ? distToPlayer(px, pz) : 0;
    distList.push({ p, dist: d });

    if (!p.held && b.sleepState === CANNON.Body.SLEEPING) continue;

    // Settle / clamp to ground if dynamic
    const gy = typeof surfaceHeightAt === 'function'
      ? surfaceHeightAt(px, pz)
      : (typeof heightAt === 'function' ? heightAt(px, pz) + 0.186 : 0);

    if (b.type === CANNON.Body.DYNAMIC && typeof settleDynamicBodyOnGround === 'function') {
      settleDynamicBodyOnGround(b, gy, dt);
    } else {
      const floorY = gy + p.support;
      if (b.position.y < floorY) b.position.y = floorY;
    }

    p.group.position.set(b.position.x, b.position.y, b.position.z);
    p.group.quaternion.copy(b.quaternion);

    if (p.spot) {
      p.spot.position.set(b.position.x, b.position.y + 2.2, b.position.z);
    }
  }

  // Budget active SpotLights to nearest 8 upright poles (prevents shader uniform overflow)
  distList.sort((a, b) => a.dist - b.dist);
  let activeCount = 0;
  for (let i = 0; i < distList.length; i++) {
    const item = distList[i];
    const p = item.p;
    const b = p.body;
    const q = b.quaternion;
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const isUpright = !p.held && upY > 0.55;

    const canLight = isUpright && (item.dist <= 95 || !hasDistFn) && (activeCount < maxActiveSpots);
    if (canLight) activeCount++;

    if (p.spot) {
      p.spot.visible = canLight;
    }
    if (p.floodMat) {
      p.floodMat.emissiveIntensity = isUpright ? 2.5 : 0.05;
    }
  }
}

function resetBrutalistUtilityPoles() {
  for (let i = 0; i < brutalistUtilityPoles.length; i++) {
    const p = brutalistUtilityPoles[i];
    p.held = false;
    if (p.body) {
      p.body.position.copy(p.home);
      p.body.quaternion.set(0, 0, 0, 1);
      p.body.velocity.set(0, 0, 0);
      p.body.angularVelocity.set(0, 0, 0);
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.allowSleep = true;
      p.body.sleep();
    }
    p.group.position.copy(p.home);
    p.group.quaternion.set(0, 0, 0, 1);
    if (p.spot) {
      p.spot.visible = (i < 8);
      p.spot.position.set(p.home.x, p.home.y + 2.2, p.home.z);
    }
    if (p.floodMat) {
      p.floodMat.emissiveIntensity = 2.5;
    }
  }
}

// Global exports
if (typeof window !== 'undefined') {
  window.generateBrutalistBuildingSpecs = generateBrutalistBuildingSpecs;
  window.initBrutalistUtilityPoles = initBrutalistUtilityPoles;
  window.updateBrutalistUtilityPoles = updateBrutalistUtilityPoles;
  window.resetBrutalistUtilityPoles = resetBrutalistUtilityPoles;
  window.brutalistPoleHitMeshes = brutalistPoleHitMeshes;
}

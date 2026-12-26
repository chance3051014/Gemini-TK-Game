// ============================================================
// config.js — all static tuning data for PSION.
// Loaded first; every other file shares these globals.
// ============================================================
//
// FILE MAP (each `// ---- name ----` is a tuning block):
//   world/chunk/terrain · telekinesis · POIs/clearings ·
//   settlement layout · buildings · rubble limits · prop
//   archetypes · interactables · survey drones · sentries/wanted ·
//   enemies · JOTUN spikes · player vitals · progression/skills ·
//   audio/weather/misc tail

const WORLD_CLEAN_SLATE = true;   // keep all legacy procedural clutter spawners disabled
const WORLD_MASTER_PLAN = true;   // authoritative Master Planner urban architecture active
const WORLD_SIZE = 3200;          // meters — ~10.2 km² continuous global terrain
const WORLD_HALF = WORLD_SIZE / 2;
const CHUNK = 200;                // meters per streaming chunk
const CHUNK_COUNT = WORLD_SIZE / CHUNK;   // 16 → chunk indices -8..7
const CHUNK_SEGS = 44;            // terrain segments per detailed chunk
const LOAD_RADIUS = 2;            // chunks kept detailed around player (5×5)
const SHELL_SEGS = 128;           // far low-detail shell covering whole map
const WATER_Y = -6;               // sea level
const CANNON_GROUP_BUILDING = 8;  // static building blocks
const MAX_WADE_DEPTH = 0.9;       // deeper water blocks the player

const EYE_HEIGHT = 1.65;
const PLAYER_RADIUS = 0.45;
const WALK_SPEED = 7.0;
const SPRINT_MULT = 1.65;
const JUMP_VEL = 7.6;
// TK hover (Space×2 airborne): powered flight-lite — drains energy while
// active, top speed scales with mastery, W/S follow camera pitch
const HOVER_SPEED_BASE = 13.0;    // m/s at TK Lv1
const HOVER_SPEED_PER_LVL = 2.8;  // +m/s per mastery level
const HOVER_SPEED_CAP = 85.0;     // hard ceiling on hover speed
const HOVER_ACCEL = 3.4;          // horizontal ease rate toward wish velocity
const HOVER_VACCEL = 6.0;         // vertical ease rate — arrests falls fast
const HOVER_SINK = 0;             // idle vertical drift while hovering — 0 = true hover
const GRAVITY = 14.8;
const MOUSE_SENS = 0.0023;
const STEP_UP = 0.55;             // max ledge the player can walk up

// ---- Telekinesis tuning ----
const TK = {
  energyMax: 100,
  energyStart: 100,
  regen: 24,               // per second
  regenDelay: 0.9,         // seconds after release before regen
  grabRange: 120,          // hard cap on TK targeting distance (m)
  holdRangeMin: 3,
  holdRangeMax: 120,         // absolute cap — effective max is tkRangeMax()
  throwBoost: 1.18,        // velocity multiplier on release
  hurlBoost: 1.9,          // RMB "yeet" multiplier
  drainBase: 2.2,          // energy/sec base while holding
  drainPerMass: 3.2,       // extra per kg
  enemyMass: 70,           // kg-equivalent used for TK grab/throw/hold/drain
  holdDrainBase: 1.5,      // tk/sec per pinned object (MMB hold power)
  holdDrainMass: 0.03,     // extra per kg pinned
  holdMax: 4,              // max simultaneous pins
  hoverDrainBase: 2.2,
  hoverMassScale: 1.0,
  hoverLevelK: 1.7,
  shoveRangeBase: 6,
  shoveRangePerLevel: 2,
  shoveDamage: 10,
  heavyGrabRadius: 10,     // meters — heavy grab captures all valid targets within this radius
};

// ---- Urban Master Plan bounds & civic plaza spawn ----
const URBAN_PLAN_BOUNDS = {
  x0: -250, z0: -250,
  x1:  250, z1:  250,
  plateauRadius: 310,      // guaranteed planar urban datum radius (y = 0)
  transitionRadius: 680,   // smooth transition apron into continuous foothills
};
const SOUTH_SHIFT_Z = 350.0; // Exact +350 m southern expansion delta (city anchored at z <= 210)
const CLEARINGS = [];
const SPAWN = { x: 0, z: 680 }; // River-town gateway just north of the shifted river bridge (z = 696..750)

// ---- Settlement (populated cleanly by MASTER_PLANNER Stage 2) ----
const SETTLEMENT = {
  forest: null,
  town:   { x: 0, z: 0 },
  paths:  [],
};
const HOUSES = [];

// ---- Street alignment utilities ----
// Find the adjacent street segment from SETTLEMENT.paths (closest road centerline).
function getAdjacentStreetSegment(b, paths) {
  if (!b) return null;
  const pList = paths || (typeof SETTLEMENT !== 'undefined' && SETTLEMENT.paths) || [];
  const roads = pList.filter(p => p.road && !p.spur);
  let best = null, bestDist = Infinity;
  for (const r of roads) {
    const x0 = r.x0 !== undefined ? r.x0 : r.x;
    const x1 = r.x1 !== undefined ? r.x1 : r.x;
    const z0 = r.z0, z1 = r.z1;
    const dx = x1 - x0, dz = z1 - z0;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((b.x - x0) * dx + (b.z - z0) * dz) / len2)) : 0;
    const px = x0 + t * dx, pz = z0 + t * dz;
    const dist = Math.hypot(b.x - px, b.z - pz);
    if (dist < bestDist) {
      bestDist = dist;
      best = {
        road: r, dist, px, pz, t,
        x0, z0, x1, z1, dx, dz,
        len: Math.sqrt(len2),
      };
    }
  }
  return best;
}

// Compute the street segment tangent, tangent normal vector, and canonical rotation angle (ry)
// aligned to the tangent normal of the adjacent street segment.
function streetTangentNormal(segment, b) {
  if (!segment) return { x: 1, z: 0, angle: 0, tangent: { x: 0, z: 1 } };
  const r = segment.road || segment;
  const x0 = r.x0 !== undefined ? r.x0 : r.x;
  const x1 = r.x1 !== undefined ? r.x1 : r.x;
  const z0 = r.z0, z1 = r.z1;
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz) || 1;
  const tx = dx / len, tz = dz / len;

  let nx = -tz, nz = tx;
  if (b) {
    const px = segment.px !== undefined ? segment.px : (x0 + x1) * 0.5;
    const pz = segment.pz !== undefined ? segment.pz : (z0 + z1) * 0.5;
    const toBX = b.x - px, toBZ = b.z - pz;
    if (toBX * nx + toBZ * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
  }

  // Exact Three.js Y-up right-handed yaw: local +Z maps to (sin(ry), cos(ry)),
  // local +X maps to (cos(ry), -sin(ry)). Aligning local +Z with road tangent (tx, tz)
  // guarantees local walls are strictly parallel & perpendicular to road tangent/normal.
  let angle = Math.atan2(tx, tz);
  while (angle > Math.PI / 4) angle -= Math.PI / 2;
  while (angle <= -Math.PI / 4) angle += Math.PI / 2;
  if (Math.abs(angle) < 1e-4) angle = 0;

  return { x: nx, z: nz, tangent: { x: tx, z: tz }, angle };
}

// Set building rotation (b.ry) aligned to the tangent normal of the adjacent street segment.
function alignBuildingRotationToStreet(b, paths) {
  if (!b) return 0;
  const seg = getAdjacentStreetSegment(b, paths);
  if (!seg) return b.ry || 0;
  const normalInfo = streetTangentNormal(seg, b);
  b.ry = normalInfo.angle;
  return b.ry;
}

if (typeof window !== 'undefined') {
  window.getAdjacentStreetSegment = getAdjacentStreetSegment;
  window.streetTangentNormal = streetTangentNormal;
  window.alignBuildingRotationToStreet = alignBuildingRotationToStreet;
}

// ---- Buildings (wiped — zero legacy block geometry or procedural city fill) ----
const BUILDINGS = [];
const CITY_FILL_DISTRICTS = [];

// ---- Occupation layer (js/occupation.js) ----
// The Combine holds the city. Property destruction and crimes against
// occupation forces raise ALERT (0-100, persisted); levels surge the
// response. Strongpoints are destructible military sites — wreck the
// `core` building to liberate one.
const OCCUPATION = {
  alertMax: 100,
  decayNear: 1.3,        // alert/sec bleed near roads
  decayFar: 3.6,
  farDist: 120,
  graceT: 5,             // no decay right after a crime
  // escalation tiers — index doubles as the response level fed to
  // sentry dispatch (escalationLevel() = max(wanted, this))
  levels: [
    { at: 0,  name: 'OCCUPIED',      desc: 'standard patrols' },
    { at: 25, name: 'SURGE',         desc: 'reinforcements probing the streets' },
    { at: 50, name: 'MOBILIZATION',  desc: 'heavy response units deploying' },
    { at: 75, name: 'CRACKDOWN',     desc: 'total mobilization — they know your name' },
  ],
  // surge patrols — extra pairs spawned on the road net while alert holds
  surgeEvery: [0, 16, 10, 6],       // seconds between surge pairs per level
  surgeCap:   [0, 4, 7, 10],        // max live 'surge'-tagged units per level
  // strongpoints — buildings are ordinary destructible defs tagged
  // occ:<id>; `core: true` marks the objective structure. Liberation
  // fires when the core drops below 35% intact blocks.
  strongpoints: [],
};

// ---- Destructible building rubble limits ----
// Static pieces are cheap; awake cannon bodies are not. Past these caps,
// extra impact hits fail to dislodge and unsupported collapse pieces
// crumble quietly instead of becoming more dynamic bodies.
const BUILDING_RUBBLE = { maxActive: 72, perBuilding: 48 };
// Support-collapse budget is stricter than impact dislodging: mass
// collapses become debris past these limits, and far blocks never
// become dynamic bodies at all.
const BUILDING_COLLAPSE = { maxActive: 48, perBuilding: 32, radius: 130 };
// Settled rubble cleanup: only old, sleeping/slow blocks beyond these
// ranges are removed, and only a few per frame so it never pops visibly.
const BUILDING_RUBBLE_TTL = { minAge: 16, settle: 1.8, dist: 50, farAge: 45, farDist: 24, perFrame: 10 };
const BUILDING_BASE_BURY = 0.35; // foundations sink below the lowest terrain point
const DEBRIS_TTL = 20; // seconds — small tree debris self-cleans, faster than rubble

// ---- Dynamic prop archetypes (telekinesis toys) ----
// mass in kg — TK hold speed & energy drain scale with it
const PROP_TYPES = {
  // dmg = base damage vs enemies before speed/mastery scaling —
  // heavier classes hit harder but velocity is the main driver
  crate:   { mass: 5,  dims: [1.0, 1.0, 1.0],    support: 0.5,  color: 0xb08040, name: 'crate',   dmg: 9  },
  plank:   { mass: 2,  dims: [2.2, 0.12, 0.5],   support: 0.06, color: 0x9a7040, name: 'plank',   dmg: 6  },
  stone:   { mass: 1,  dims: [0.4, 0.38, 0.36],  support: 0.19, color: 0x9aa0a8, name: 'stone',   dmg: 5  },
  barrel:  { mass: 7,  dims: [0.72, 0.95, 0.72], support: 0.475, explosive: true,  color: 0xcc4422, name: 'barrel',  dmg: 10 },
  boulder: { mass: 45, dims: [1.6, 1.4, 1.5],    support: 0.7,  color: 0x777d85, name: 'boulder', dmg: 14 },
  block:   { mass: 24, dims: [1.5, 1.5, 1.5],    support: 0.75, color: 0x8d9299, name: 'block',   dmg: 16 },
  pillar:  { mass: 18, dims: [1.24, 2.7, 1.24],  support: 1.35, color: 0x6f747c, name: 'pillar',  dmg: 12 },
  slab:    { mass: 140, dims: [3.2, 0.5, 2.2],   support: 0.25, color: 0x9a9a92, name: 'slab',    dmg: 20 },
  monolith:{ mass: 420, dims: [2.2, 3.4, 1.6],   support: 1.7,  color: 0x565c68, name: 'monolith',dmg: 30 },
  leaf:    { mass: 0.2,  dims: [0.48, 0.08, 0.48], support: 0.04, color: 0x55a03a, name: 'leaf',  dmg: 1.5 },
  branch:  { mass: 1.4,  dims: [0.2, 1.8, 0.2],   support: 0.09, color: 0x6b4a2c, name: 'branch',  dmg: 4  },
  ice:     { mass: 2.5,  dims: [0.5, 0.8, 0.5],   support: 0.3,  color: 0x9fd4ff, name: 'ice',     dmg: 8  },
  // thrown knives — blacksmith stock, never rolls in the world. Light,
  // fast, and they out-punch their weight class thanks to blade dmg.
  // stackMax caps hotbar stacks; throwSpeed beats the 17 m/s rock toss.
  knife_wood:  { mass: 0.3, dims: [0.05, 0.02, 0.38], support: 0.02, color: 0x9a6a34, name: 'wood knife',  dmg: 8,  throwSpeed: 23, stackMax: 10 },
  knife_stone: { mass: 0.5, dims: [0.05, 0.02, 0.38], support: 0.02, color: 0x8a9098, name: 'stone knife', dmg: 13, throwSpeed: 26, stackMax: 10 },
  knife_iron:  { mass: 0.8, dims: [0.05, 0.02, 0.40], support: 0.02, color: 0xaebac8, name: 'iron knife',  dmg: 20, throwSpeed: 29, stackMax: 10 },
};
const PROP_SPAWN_TABLE = [ // [type, weight]
  ['crate',   30],
  ['plank',   22],
  ['stone',   50],
  ['leaf',    38],   // same rate as stones — shares the stone pool budget
  ['barrel',  12],
  ['boulder', 3],
  ['block',   12],
  ['pillar',   6],
  ['slab',     4],   // rare — mid-tier TK goal
  ['monolith', 2],   // very rare — endgame TK goal
];
const PROPS_PER_CHUNK_MIN = 7;
const PROPS_PER_CHUNK_VAR = 7;

// Guaranteed prop clusters at points of interest — permanent (never
// despawn) so there's always something to grab when you arrive.
// spread = radius in meters around the cluster center.
const PROP_CLUSTERS = [];
const NATURE_CLUSTERS = [];
const PROP_GLB = {};

const PROP_POOL = {           // max simultaneous instances per type
  crate: 220, plank: 220, stone: 360, leaf: 900, branch: 240, barrel: 120, boulder: 140, block: 140, pillar: 60,
  slab: 40, monolith: 24, ice: 160,
  knife_wood: 80, knife_stone: 80, knife_iron: 80, // shop-bought blades — held + flying + lost
};

// ---- Interactable environment (wiped) ----
const NATURE_POOL = {
  tree: 3400,
  leafCluster: 7200,
  leafBulbous: 2400,
  twig: 1800,
  rock: 1800,
  bush: 1800,
};
const ENV_GATES = [];
const ENV_RESOURCES = ['wood', 'stone', 'fiber', 'tech'];

// ---- Survey drones (wiped) ----
const DRONES = [];
const DRONE = {
  hp: 30,
  radius: 0.55,
  hoverMin: 2.5,
  hoverMax: 9,
  fleeRange: 26,
  speed: 6.5,
  stunTime: 2.2,
  respawnTime: 18,
};

// ---- Combine surveillance drones (wiped) ----
const SENTRIES = [];
const SENTRY = {
  scanRange: 46,        // horizontal acquire distance
  scanVert: 22,         // vertical window around the drone
  loseMult: 1.7,        // break sight beyond scanRange * this
  scanDt: 0.22,         // seconds between scan ticks per drone
  trackNeed: 3.5,       // continuous sighting before a player report
  trackNeedRebel: 2.0,  // quicker mark for rebel signatures
  loseSightT: 2.5,      // seconds without LOS before track drops
  reportHeat: 25,       // heat added when a wanted player is reported
  coolT: 9,             // post-report re-acquire cooldown
  pingTtl: 22,          // minimap blip lifetime for a spotted player
  rebelTtl: 30,         // minimap blip lifetime for a marked rebel
  tkMass: 18,           // kg for TK carry/throw math
};
// wanted/heat — GTA-style: units start in peaceful patrol and treat the player
// as a civilian until a unit is damaged or TK is used inside an unobstructed
// sight cone; breaking LOS behind buildings enters a flashing searching cooldown.
const WANTED = {
  maxLevel: 3,
  crimeHeat: 32,          // heat for damaging/attacking a unit
  killHeat: 22,           // extra heat per unit kill / vehicle destruction
  tkWitnessHeat: 26,      // heat when grab/push/throw is witnessed in sight cone
  heavyTkWitnessHeat: 40, // heat when heavy grab / heavy throw is witnessed
  decayNear: 2.2,         // heat/sec decay near roads
  decayFar: 6.0,          // heat/sec decay beyond farDist of any road
  farDist: 120,
  graceT: 4,              // legacy decay grace timer
  losGraceT: 2.0,         // seconds without LOS before switching pursuit -> searching
  searchTimeBase: 10.0,   // base searching cooldown duration (seconds) at Wanted Lv1
  searchTimePerLv: 4.5,   // extra searching cooldown seconds per higher wanted level
  troopSightRange: 34,    // unobstructed sight-cone range for foot troops (m)
  troopSightHalfFov: 1.08,// ~62 deg half-angle (124 deg forward sight cone)
  vehicleSightRange: 44,  // unobstructed sight-cone range for enforcer vehicles (m)
  vehicleSightHalfFov: 0.96, // ~55 deg half-angle (110 deg forward sight cone)
  closeAwarenessR: 2.8,   // 360-deg close personal-space awareness radius (m)
  copWarnDuration: 2.2,   // seconds a police cop holds fire & issues stand-down warning on non-violent visible TK
  responseHeat: 45,       // wanted level 2+ spawns response units
  responseCd: 26,         // seconds between response spawns
  responseMax: 4,         // max live 'response'-tagged units
};

// Stealth Pass 1 (Splinter Cell x TK Foundation):
// Dual-LOS TK flagging, prop impact sound distractions, and lightweight
// light/shadow/crouch visibility scaling.
const STEALTH = {
  // Crouch stance ([C] toggle)
  crouchEyeHeight: 1.05,         // camera eye height when crouched (standing EYE_HEIGHT = 1.65)
  crouchSpeedMult: 0.56,         // walk speed multiplier while crouched
  crouchLerpRate: 11.0,          // eye-height blend speed

  // Dual-LOS & suspicious investigate behavior
  tkActiveWindow: 4.0,           // seconds a grabbed/launched TK prop stays tracked
  witnessPollInterval: 0.22,     // ~4.5 Hz live check of held/flying TK objects & investigating guards
  investigateWalkMax: 11.0,      // max seconds walking toward an object/sound spot before giving up
  investigateScanTime: 4.5,      // seconds scanning left/right at the spot before returning to patrol
  investigateArriveDist: 2.4,    // distance to investigate spot to begin scanning
  investigateSpeedMult: 0.68,    // cautious alert walk pace while investigating
  investigateSpotCloseRange: 13.5, // base close/mid exposed detection range while investigating (scaled by visibility)
  investigateObjNearPlayer: 6.5, // spotting an exposed player right next to the disturbed spot escalates
  unseenHitSquadRadius: 20.0,    // m radius within which nearby squadmates investigate an unseen hit origin
  unseenKillSquadRadius: 18.0,   // m radius within which nearby squadmates investigate an unseen fallen ally
  unseenHitTraceDist: 7.5,       // max m back along incoming hit vector to set cautious investigate origin

  // Prop impact sound distractions
  noiseMinSpeed: 2.8,            // m/s minimum impact speed for a TK-moved prop to emit distraction noise
  noiseCooldownPerBody: 0.45,    // seconds debounce per body so rolling doesn't spam
  noiseSmallMassMax: 2.5,        // kg threshold for small cans/rocks/bottles
  noiseSmallRadiusMin: 12,       // m distraction radius for light small-prop taps
  noiseSmallRadiusMax: 18,       // m distraction radius for fast small-prop throws
  noiseMedMassMax: 25,           // kg threshold for crates/barrels/medium props
  noiseMedRadiusMin: 18,
  noiseMedRadiusMax: 26,
  noiseHeavyRadiusMin: 26,
  noiseHeavyRadiusMax: 38,
  noiseAlertMaxGuards: 4,        // cap closest unalerted guards lured per single impact

  // Light / shadow / crouch visibility scalar (0..1)
  visMin: 0.16,
  visMax: 1.0,
  ambientDayBase: 0.72,          // open daylight base exposure
  ambientNightBase: 0.22,        // open nighttime base exposure
  lampPoolMaxBoost: 0.58,        // max visibility boost standing under an active streetlamp
  floodlightBoost: 0.72,         // harsh checkpoint/threshold floodlight exposure boost
  crouchVisMult: 0.66,           // crouching drops visibility ~34%
  sprintVisBoost: 0.12,          // sprinting increases profile/visibility
  hoverVisBoost: 0.18,           // hovering in open air increases visibility
  foliageShadowMax: 0.34,        // concealment from nearby foliage/trees
  wallCoverShadow: 0.18,         // shadow/cover reduction tucked near solid building wall
  detectRangeMinScale: 0.44,     // sight-range multiplier at visibility=0 (lerps to 1.0 at visibility=1)
  hiddenThreshold: 0.34,
  dimThreshold: 0.66,
};

// TK Progression & Low-Level Toppling Pass:
// Lv 21+ structural concrete/brick gating, early fragile detachment (glass/signs/trim/awnings),
// hybrid strain + smart-play XP bonuses with gentle same-object diminishing returns,
// and small-prop multi-grab scaling.
const TK_PROGRESSION = {
  structuralUnlockLevel: 21,     // full attached structural concrete/brick building blocks & roots
  fragileGlassLevel: 1,          // window glazing panes shatter right from Lv 1
  fragileTrimLevel: 1,           // loose wooden trim / vents / small utility boxes
  fragileSignLevel: 3,           // bolted small metal wall signs & brackets
  fragileAwningLevel: 6,         // loose corrugated awnings / side-door rain canopies

  // Multi-grab small props perk (scales smoothly with mastery)
  multiGrabMaxMass: 3.5,         // kg ceiling per prop for small-prop multi-grab
  multiGrabRadiusBase: 2.35,     // m capture radius around aimed small prop
  multiGrabRadiusPerLv: 0.11,    // extra m per level (capped at 4.8m)
  multiGrabRadiusMax: 4.8,
  multiGrabTiers: [
    { minLevel: 1,  count: 1 },
    { minLevel: 3,  count: 2 },
    { minLevel: 7,  count: 3 },
    { minLevel: 12, count: 4 },
    { minLevel: 18, count: 5 },
    { minLevel: 21, count: 6 },
    { minLevel: 35, count: 7 },
    { minLevel: 50, count: 8 },
  ],

  // Pin duration perk scaling (reduces pin TK drain per level)
  pinDurationBonusPerLv: 0.05,   // +5% pin duration per level (2.0x by Lv 21)

  // Hybrid XP: strain + gentle same-object diminishing returns
  xpCurveBase: 85,               // snappy early Lv 1 -> 21 pacing (~1h with story beats)
  xpCurveExp: 1.26,
  strainNearCapStart: 0.45,      // mass/liftCap threshold where strain bonus ramps up
  strainMaxMult: 1.45,           // up to 1.45x XP when lifting/throwing near weight ceiling
  sameObjWindowSec: 18.0,        // seconds before same-object diminishing counter resets
  sameObjMoveResetDist: 3.5,     // meters moved that clears in-place farming penalty
  sameObjSteps: [1.0, 0.80, 0.55, 0.35, 0.22, 0.15], // gentle decay floor 15%

  // Grounded smart-play bonus XP awards & per-tag cooldowns (s)
  bonusXp: {
    DISTRACTION: 28,
    STEALTH:     32,
    PIN:         26,
    'COVER RIP': 30,
    CLEAN:       45,
  },
  bonusCooldownSec: {
    DISTRACTION: 3.0,
    STEALTH:     3.2,
    PIN:         2.5,
    'COVER RIP': 3.5,
    CLEAN:       12.0,
  },
  pinFastSpeedMin: 3.5,          // m/s threshold for pinning a moving projectile/prop
  coverRipEnemyDist: 7.0,        // m max distance from an active enemy to count as cover rip
  coverRipMinMass: 2.0,          // kg minimum prop mass to count as meaningful cover
  cleanMaxCollateral: 1,         // max collateral hits allowed to earn CLEAN encounter bonus
};


// ---- Enemy-driven Combine Enforcer patrol vehicles ----
// Street loops aligned to the Master Planner arterial/collector road grid
// (x, z in {-180, -90, 0, 90, 180}) with lane offsets so cruisers drive cleanly
// down open avenues and steer around buildings during pursuit.
const ENFORCER_VEHICLES = {
  patrolSpeed: 10.5,      // m/s calm street patrol speed
  searchSpeed: 13.5,      // m/s searching sweep speed
  pursueSpeedBase: 15.5,  // m/s active pursuit base speed (+per wanted level)
  pursueSpeedMax: 21.0,   // hard speed cap for smooth building avoidance
  steerRate: 2.6,         // rad/s max steering turn rate
  respawnTime: 35,        // seconds before a destroyed cruiser respawns on route
  hp: 260,
  routes: [
    // 1. Civic Core Loop bordering Central Civic Plaza (visible right from spawn)
    { id: 'cruiser_civic', startIdx: 0, pts: [[3, 2], [87, 2], [87, 87], [3, 87]] },
    // 2. West Midtown Ring
    { id: 'cruiser_west',  startIdx: 1, pts: [[-87, 3], [-3, 3], [-3, 87], [-87, 87]] },
    // 3. North Boulevard Loop
    { id: 'cruiser_north', startIdx: 0, pts: [[-87, -87], [87, -87], [87, -3], [-87, -3]] },
    // 4. Primary North-South Arterial Spine
    { id: 'cruiser_ns',    startIdx: 0, pts: [[3, -162], [3, 162], [-3, 162], [-3, -162]] },
    // 5. Primary East-West Arterial Spine
    { id: 'cruiser_ew',    startIdx: 1, pts: [[-162, 3], [162, 3], [162, -3], [-162, -3]] },
    // 6. South District Loop
    { id: 'cruiser_south', startIdx: 2, pts: [[-87, 93], [87, 93], [87, 174], [-87, 174]] },
    // 7. Band 2 — Commercial Strip & Greenbelt Loop (z = 424..516; light patrolling cars only, never enters Band 1 z >= 540)
    { id: 'cruiser_band2_strip', startIdx: 0, zone: 'band2', lightPatrol: true, pts: [[2.4, 424], [84, 424], [84, 516], [2.4, 516]] },
    // 8. Band 3 — Utility & Auto Edge Loop (z = 326..421; light patrolling cars only, zero on-foot patrols)
    { id: 'cruiser_band3_utility', startIdx: 1, zone: 'band3', lightPatrol: true, pts: [[-84, 326], [-2.4, 326], [-2.4, 421], [-84, 421]] },
  ],
};

// ---- Red Faction-inspired 3-Tier Destruction & Off-Screen Repair Standard ----
const DESTRUCTION_TIERS_CFG = {
  // Tier 1: 'prop' — loose TK-able objects everywhere (bins, chairs, cones, signs, cars)
  // Tier 2: 'destructible' — breakable surfaces + simple support collapse (Bands 1–3) / full chunk demolition (Band 4 + city)
  // Tier 3: 'story_protected' — intact core shell on story landmarks with full surface havoc (glass/signs/cracks/dust/panic)
  tiers: { PROP: 'prop', DESTRUCTIBLE: 'destructible', STORY_PROTECTED: 'story_protected' },
  treeBreakMinMass: 180,        // kg TK lift capacity required to snap/topple trees (Lv 7+ or heavy vehicle/slab impact)
  treeBreakMinLevel: 7,         // TK level threshold for direct TK tree snapping
  treeHeavyImpactMomentum: 900, // kg·m/s heavy prop/car/slab momentum that snaps trees on contact
  supportCollapseRatio: 0.5,    // fraction of load-bearing supports lost before attached roof/canopy drops
  gasPumpBlastRadius: 11.5,     // meters blast radius when a gas pump is smashed/detonated
  gasPumpBlastDamage: 145,      // damage to nearby enemies/cars/supports from a fuel pump blast
};

const OFFSCREEN_REPAIR_CFG = {
  enabled: true,
  minTimeSec: 120.0,            // 2 minutes elapsed since destruction before eligible for quiet repair
  minPlayerDist: 145.0,         // player must be >= 145 m away (and outside immediate sightline pop-in)
  checkIntervalSec: 2.0,        // seconds between off-screen repair sweeps
  maxRepairsPerTick: 2,         // amortize restorations to prevent frame spikes
};

// ---- Ground enemies (small health pool, weak to fast TK-thrown props) ----
const ENEMY = {
  respawnTime: 28,
};
// Per-kind stats — zombie is the baseline shambling melee; spider is a
// low, wide skitterer: faster, less health, less reach.
const ENEMY_KINDS = {
  // mass = TK-equivalent kg — gates what level can seize/throw them:
  // bug 25→Lv2, spider 35→Lv2, zombie 50→Lv3, enforcer 80→Lv4, cop 75→Lv4, barbarian 90→Lv5, rifleman 115→Lv6, boss 400→Lv18
  // (boss/barbarian currently unused — kept as templates for future bosses)
  zombie: { hp: 30, speed: 1.9, aggroRange: 5,  attackRange: 1.7, attackDmg: 9, attackCd: 1.2, weaponReach: 1.5, mass: 50 },
  spider:{ hp: 18, speed: 3.4, aggroRange: 14, attackRange: 1.7, attackDmg: 6, attackCd: 0.8, weaponReach: 1.6, mass: 35, spitDmg: 5 },
  // flying bug — drone-like flight, much lighter TK target (25 kg).
  // flyHigh/flyMid/flyLow = cruise / hunting / strike altitude (m above ground)
  bug:   { hp: 16, speed: 4.6, aggroRange: 16, attackRange: 2.0, attackDmg: 8, attackCd: 0.7, weaponReach: 2.0, mass: 25, flyHigh: 3.5, flyMid: 2.2, flyLow: 1.3 },
  // boss — a armored barbarian ~2.9 m tall; too heavy for low-level TK
  boss:  { hp: 5000, speed: 2.6, aggroRange: 26, attackRange: 3.4, attackDmg: 34, attackCd: 1.7, weaponReach: 3.2, mass: 400 },
  // barbarian — camp guard, slightly larger than a thrall
  barbarian: { hp: 55, speed: 2.2, aggroRange: 14, attackRange: 2.1, attackDmg: 13, attackCd: 1.1, weaponReach: 2.0, mass: 90 },
  // ice giant — JOTUN, warden of the northern peaks. ~15 m of glacier,
  // TK-wielding, aegis-shielded until his three ice spikes fall
  icegiant: { hp: 60000, speed: 1.35, aggroRange: 60, attackRange: 16, attackDmg: 45, attackCd: 2.4, weaponReach: 26, mass: 5000, respawn: 300 },
  // Combine enforcer — tough frontline contractor trooper that pushes cover/flanks.
  // faction:'combine' keeps it passive until witnessed hostile action.
  enforcer: { hp: 135, speed: 3.45, aggroRange: 20, attackRange: 2.1, attackDmg: 14, attackCd: 1.05, weaponReach: 2.0, mass: 80, faction: 'combine', armor: 0.25, corpse: true },
  // Combine response units — modern human hostiles. faction:'combine' =
  // passive until harmed; `gun` gives them a ranged bolt attack and a
  // TK-seizable weapon (initEnemyWeapon). `armor` shaves incoming damage.
  // cop: light patrol pistol — quick shots, little plate. rifleman:
  // heavier contractor rifle — slower, harder-hitting, better armored.
  cop:      { hp: 70,  speed: 3.6, aggroRange: 26, attackRange: 1.9, attackDmg: 6,  attackCd: 0.9, weaponReach: 1.8, mass: 75,  faction: 'combine', armor: 0.15, corpse: true,
              gun: { dmg: 9,  speed: 55, rate: 0.85, spread: 0.035, range: 24 } },
  rifleman: { hp: 140, speed: 3.0, aggroRange: 34, attackRange: 2.1, attackDmg: 10, attackCd: 1.0, weaponReach: 2.0, mass: 115, faction: 'combine', armor: 0.3, corpse: true,
              gun: { dmg: 16, speed: 70, rate: 1.5,  spread: 0.015, range: 32 } },
  // Rebel cells — TK users hunted under the "Safety Enforcer" laws.
  // faction 'rebel' = hostile from spawn (no passive rule, no squad
  // alert needed); they fight with lead pipes and scavenged rifles.
  // corpses persist like all human dead.
  rebel:       { hp: 85,  speed: 4.2, aggroRange: 30, attackRange: 1.8, attackDmg: 11, attackCd: 0.9, weaponReach: 1.9, mass: 70, faction: 'rebel', armor: 0.1, corpse: true },
  rebel_rifle: { hp: 110, speed: 3.4, aggroRange: 36, attackRange: 2.0, attackDmg: 8,  attackCd: 1.0, weaponReach: 2.0, mass: 95, faction: 'rebel', armor: 0.2, corpse: true,
              gun: { dmg: 13, speed: 62, rate: 1.1,  spread: 0.025, range: 28 } },
};
// Spider spit — every `every`-th attack lobs a slow arcing glob (not a
// prop: no body, no TK target). `range` is the max engage distance.
const SPIDER_SPIT = { range: 15, every: 3, minSpeed: 3, maxSpeed: 11, arc: 0.95, hitR: 0.95, life: 4.5 };
const ENEMY_SPAWNS = [
  // Central Civic Plaza & primary arterial patrols (grouped for multi-target heavy grabs)
  { x: 4,   z: 8,   type: 'enforcer' },
  { x: 9,   z: 5,   type: 'cop' },
  { x: 6,   z: 12,  type: 'rifleman' },

  { x: -10, z: 22,  type: 'rebel' },
  { x: -14, z: 26,  type: 'rebel_rifle' },
  { x: -8,  z: 28,  type: 'rebel' },

  { x: 28,  z: -6,  type: 'cop' },
  { x: 33,  z: -4,  type: 'enforcer' },
  { x: 30,  z: -11, type: 'rifleman' },

  { x: 52,  z: 26,  type: 'rebel' },
  { x: 56,  z: 22,  type: 'rebel_rifle' },

  { x: 22,  z: 62,  type: 'cop' },
  { x: 26,  z: 66,  type: 'enforcer' },

  { x: -34, z: -8,  type: 'rifleman' },
  { x: -38, z: -4,  type: 'cop' },

  { x: -18, z: -42, type: 'rebel' },
  { x: -14, z: -46, type: 'rebel_rifle' },
];

const CAMP = {
  x: 0, z: 0,
  huts: [],
  hutMass: 160,
  riderMass: 90,
};

const ICE_GIANT = {
  spikes: [],
  spikeHp: 700,
  spikeHalf: 2.3,
  shieldRadius: 25,
  boltDamage: 16,
  boltSpeed: 30,
  boltCount: 3,
};

// ---- Player vitals (self-damage only: falls, explosions, debris) ----
const PLAYER = {
  mass: 80,              // kg — self-lift weight for TK hover drain
  hpMax: 100,
  hpRegen: 15,
  hpRegenPct: 0.15,      // 15% max HP/sec after 3s out of damage
  hpRegenDelay: 3.0,
  fallSafe: 15,         // landing speed (m/s) above this starts hurting
  fallDmgPer: 4,
};

// ---- TK Feel Pass: Slot [1] Gravel Pouch, In-Flight Homing & Scaling ----
const TK_FEEL = {
  gravel: {
    maxCharges: 4,
    maxChargesLv12: 6,    // +2 max pips unlocked at TK Level 12+
    chargesUpgradeLevel: 12,
    fireCooldown: 0.22,   // seconds between pebble flicks
    reloadTime: 1.10,     // seconds for ground-swirl palm reload at Lv 1
    reloadTimeLv12: 0.88, // quicker reload pull at Lv 12
    reloadTimeLv21: 0.72, // crisp rapid pull at Lv 21+
    autoReloadDelay: 0.16,// brief beat after last shot before auto-reload starts
    energyCost: 1.6,      // light TK pulse per shot
    gravity: 15.5,        // ballistic gravity on pebble chips (m/s^2)
    maxLife: 2.8,         // max flight seconds before chip despawns
    hitRadius: 0.62,      // swept hit radius against enemy/drone center mass (m)
    speedLv1: 24.0,       // m/s at TK Level 1
    speedLv20: 54.0,      // m/s at TK Level 20
    speedCap: 72.0,       // m/s ceiling at Lv 100
    dmgLv1: 7.0,          // light interrupt/distraction at Lv 1
    dmgLv20: 38.0,        // lethal precision shot at Lv 20
    dmgCap: 68.0,         // high-mastery ceiling at Lv 100
    impulseLv1: 12.0,     // N·s directional Cannon.js impulse at TK Level 1
    impulseLv20: 42.0,    // N·s directional Cannon.js impulse at TK Level 20
    impulseCap: 72.0,     // N·s high-mastery ceiling at Lv 100
    noiseMass: 0.25,      // kg equivalent for Stealth Pass 1 distraction ring (12-16m)
    poolActiveMax: 24,    // max simultaneous flying pebble instances (supports Scattershot fans)
    poolSwirlMax: 24,     // max simultaneous reload swirl / orbiting chip instances
    mods: {
      scatter: {
        pellets: 5,
        spreadDeg: 4.8,
        dmgMult: 0.44,
        speedMult: 0.94,
        gravityMult: 1.04,
        homingMult: 0.85,
        maxLife: 2.4,
        noiseMult: 1.35,
        staggerMult: 1.35,
        impulseMult: 0.72,
        maxDeltaV: 14.0,
        enemyKbMax: 4.8,
        energyCost: 2.0,
      },
      slug: {
        pellets: 1,
        spreadDeg: 0,
        dmgMult: 1.55,
        speedMult: 1.38,
        gravityMult: 0.48,
        homingMult: 1.28,
        maxLife: 3.6,
        noiseMult: 0.72,
        staggerMult: 1.10,
        impulseMult: 2.35,
        maxDeltaV: 22.0,
        enemyKbMax: 7.8,
        energyCost: 2.2,
      },
    },
  },
  shield: {
    unlockLevel: 7,
    poolShards: 28,        // single InstancedMesh shard count (0 CANNON bodies)
    energyDrainPerSec: 6.5,// base TK energy drain/s while raised (scales with tkDrainMult)
    blockCost: 3.2,        // extra TK pulse per intercepted shot/projectile
    minActivateEnergy: 5.0,
    breakLockoutSec: 1.2,
    wide: {
      halfAngleDeg: 78,
      arcWidth: 1.38,
      arcHeight: 0.96,
      radius: 1.72,
      spinRate: 1.9,
      blockCostMult: 1.0,
    },
    deflect: {
      halfAngleDeg: 48,
      arcWidth: 0.94,
      arcHeight: 0.84,
      radius: 1.58,
      spinRate: 5.6,
      blockCostMult: 1.15,
      returnSpeedMult: 1.28,
      returnDmgMult: 2.2,
    },
  },
  debrisBall: {
    unlockLevel: 18,
    minStartEnergyFrac: 0.04,  // minimum TK energy fraction to begin charging
    seedMass: 45,              // kg starter core (~0.90m diameter on initial press)
    massDensityK: 62.5,        // mass = 62.5 * baseDiam^3 (Lv20 4.0m = 4,000kg; Lv50 12.0m = 108,000kg)
    diamLv18: 3.45,            // m base diameter cap at Lv 18
    diamLv20: 4.00,            // m base diameter cap at Lv 20 (Burst ~4.48m, Heavy ~3.52m)
    diamLv50: 12.00,           // m base diameter cap at Lv 50 (Burst ~13.44m, Heavy ~10.56m)
    diamCeiling: 14.00,        // m absolute asymptotic base diameter ceiling (never infinite)
    chargeSecLv18: 11.5,       // s slow unmistakable growth to cap at Lv 18
    chargeSecLv50: 18.0,       // s growth to full 3-story scale at Lv 50
    chargeSecCap: 20.0,        // s max charge duration at Lv 100
    energyOverloadGrace: 0.85, // s hold grace once energy empties before auto-release
    pullScanInterval: 0.18,    // s between nearby loose prop intake scans
    structScanInterval: 0.85,  // s between Lv 21+ structural building chunk pulls
    maxAttachedProps: 12,      // max real world props riding on one ball (stay displaced on land)
    maxRubbleBodies: 32,       // capped Cannon.js ring buffer for newly spawned rubble/shrapnel
    rubbleLingerSec: 15.0,     // s newly spawned rubble lingers before fading/sinking
    rubbleFadeSec: 2.2,        // s soft fade + ground sink before geometry/body disposal
    visualChipPool: 72,        // physics-free visual dust/chip instances (fade in 1-3 s)
    shellChunks: 44,           // InstancedMesh shell chunks forming the rotating rubble sphere
    launchSpeedBase: 24.0,     // m/s launch speed for small early-release ball
    launchSpeedMax: 42.0,      // m/s launch speed at high charge/level
    gravity: 7.4,              // m/s^2 ballistic arc during flight
    maxFlightSec: 6.5,         // s max flight duration before forced detonation
    burst: {
      radiusMult: 1.12,        // looser, wider spiky shell (~4.48m Lv20, ~13.44m Lv50)
      massMult: 1.00,
      shellSpread: 1.14,       // spikier protruding chunks
      speedMult: 1.04,
      gravityMult: 1.02,
      penetrationsBase: 0,     // pops on first solid impact into crowd-control shrapnel nova
      novaRadiusMult: 3.4,     // wide blast radius relative to ball radius
      novaDmgMult: 1.22,
      novaShrapnelMin: 10,
      novaShrapnelMax: 18,
      toppleMomentumMin: 48000,
    },
    heavy: {
      radiusMult: 0.88,        // tighter, denser core (~3.52m Lv20, ~10.56m Lv50)
      massMult: 1.25,          // +25% denser wrecking mass
      shellSpread: 0.90,       // tightly compressed interlocking core
      speedMult: 0.96,
      gravityMult: 0.78,       // heavier momentum holds a flatter line
      penetrationsBase: 2,     // resists popping on first hit; punches through cover/walls/supports
      novaRadiusMult: 2.1,
      novaDmgMult: 1.45,
      novaShrapnelMin: 6,
      novaShrapnelMax: 12,
      toppleMomentumMin: 34000,
    },
  },
  smallProp: {
    lightMassMax: 12.0,   // kg threshold for everyday small props (cans, stones, bottles, bricks)
    speedLv1: 18.5,       // m/s launch at TK Level 1
    speedLv20: 44.0,      // m/s high-velocity launch at TK Level 20
    speedCap: 55.0,       // matches CCD velocity guard ceiling
    minBaseDmg: 6.0,      // ensures light everyday objects (tin cans) scale cleanly with speed
  },
  homing: {
    coneDeg: 11.5,        // forward acquisition half-angle (zero camera/reticle tug)
    maxRange: 46.0,       // m acquisition range along aim ray
    maxTrackRange: 58.0,  // m cancel distance in flight
    maxDuration: 1.45,    // seconds max mid-air curve
    breakAngleDeg: 48.0,  // cancel if target falls behind or sharply off flight path
    minSpeedFrac: 0.48,   // cancel if projectile slows below 48% of launch speed
    minSpeedAbs: 5.5,     // m/s absolute speed floor for homing
    gravelTurnRate: 2.6,  // rad/s (~149 deg/s) smooth mid-air bend for gravel chips
    propTurnRate: 2.1,    // rad/s (~120 deg/s) smooth mid-air bend for small thrown props
    leadTime: 0.14,       // subtle target velocity lead (seconds, capped at 2.4m)
  },
  arc: {
    gravelOpacity: 0.34,
    propOpacity: 0.36,
    markerOpacity: 0.40,
  },
};

// ---- Natural TK Level Unlocks & Core Stat Upgrade Definitions ----
const TK_UPGRADES = {
  unlocks: {
    grab: 1,
    gravel: 1,
    hurl: 1,
    hover: 1,      // kept accessible for testing
    shove: 2,
    pin: 4,
    pull: 5,
    shield: 7,     // Slot [2] Debris Shield
    gravel6: 12,   // Slot [1] Gravel Pouch +2 max pips (6/6)
    debrisBall: 18,// Slot [3] Accumulating Debris Ball
    structural: 21,// Structural building-chunk tear
    seismic: 21,
    massPin: 28,   // Slot [4] Endgame Ultimate: Wide-Range Freeze / Mass Pin
  },
  stats: {
    maxHp: {
      id: 'maxHp',
      name: 'MAX HP',
      desc: 'Reinforces physical resilience against gunfire, falls, and impacts.',
      maxRank: 5,
      costs: [1, 1, 2, 2, 3],
      perRank: 20, // +20 Max HP per tier (100 -> 200)
    },
    tkMax: {
      id: 'tkMax',
      name: 'TK ENERGY MAX',
      desc: 'Expands your total telekinetic reserve for holds, gravel volleys, and Debris Shield.',
      maxRank: 5,
      costs: [1, 1, 2, 2, 3],
      perRankPct: 15, // +15% TK Energy Max per tier (+75% at max)
    },
    tkRegen: {
      id: 'tkRegen',
      name: 'TK ENERGY REGEN',
      desc: 'Accelerates telekinetic recovery between throws, pins, and shield blocks.',
      maxRank: 5,
      costs: [1, 1, 2, 2, 3],
      perRankPct: 16, // +16% TK Energy Regen per tier (+80% at max)
    },
  },
};

// ---- Shared Act 1 Story Gating Flags ----
// Keeps the player believing they are the only TK user at game start.
// The North Liaison pass flips `window.STORY_FLAGS.visitedNorthLiaison = true`.
const STORY_FLAGS = (typeof window !== 'undefined' && window.STORY_FLAGS) ? window.STORY_FLAGS : {
  visitedNorthLiaison: false,
  heardForestRumor: false,
};
if (typeof STORY_FLAGS.visitedNorthLiaison !== 'boolean') STORY_FLAGS.visitedNorthLiaison = false;
if (typeof STORY_FLAGS.heardForestRumor !== 'boolean') STORY_FLAGS.heardForestRumor = false;

function isMentorUnlocked() {
  const f = (typeof window !== 'undefined' && window.STORY_FLAGS) ? window.STORY_FLAGS : STORY_FLAGS;
  return Boolean(f && (f.visitedNorthLiaison || f.heardForestRumor));
}

if (typeof window !== 'undefined') {
  window.STORY_FLAGS = STORY_FLAGS;
  window.isMentorUnlocked = isMentorUnlocked;
}
if (typeof globalThis !== 'undefined') {
  globalThis.STORY_FLAGS = STORY_FLAGS;
  globalThis.isMentorUnlocked = isMentorUnlocked;
}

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
const GRAVITY = 22;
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
const CLEARINGS = [];
const SPAWN = { x: 24, z: 24 }; // Central Civic Plaza promenade overlooking the primary crossroads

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
  responseHeat: 45,       // wanted level 2+ spawns response units
  responseCd: 26,         // seconds between response spawns
  responseMax: 4,         // max live 'response'-tagged units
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
  ],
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
  // Combine enforcer — contractor trooper. faction:'combine' keeps it
  // passive until the player harms it (provokeCombine in enemies.js);
  // story chapters spawn them as the patrol presence
  enforcer: { hp: 90, speed: 3.1, aggroRange: 18, attackRange: 2.1, attackDmg: 12, attackCd: 1.1, weaponReach: 2.0, mass: 80, faction: 'combine', corpse: true },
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
  hpRegen: 12,
  hpRegenDelay: 5,
  fallSafe: 15,         // landing speed (m/s) above this starts hurting
  fallDmgPer: 4,
};

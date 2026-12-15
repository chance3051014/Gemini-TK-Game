# PSION — Project State

First-person 3D telekinesis sandbox. Vanilla JS, **no build step** — classic
scripts + vendored UMD libs. Runs from `file://` or any static server.

> Last updated: asset/code cleanup pass — all MakeHuman (mh_*) bodies,
> KayKit rigs, Quaternius civilians, tevy.dev is next, unused PolyHaven
> props/textures, old Kenney cars, and ~60 one-off debug scripts removed.
> Characters are now Grab3D (soldiers/rebels/casual_man) + tevy.dev
> (casual_walker pool, road_worker/Ellis — both slated for Grab3D
> replacement); `?civpick` lineup removed; dormant
> zombie/barbarian GLB bodies dropped (kinds remain as config templates).
> Prior: destructible-building visual pass (beveled/chamfered
> instanced geometry, dimension-aware UV tiling, PolyHaven PBR concrete/
> stone/rust sets, building-base terrain alignment, rubble release/sleep
> fixes), point-grip TK hold (grab anchor = raycast hit point, pendulum
> torque, ground clamp), guided-hurl rework (crosshair-arrival release
> after 1 s min guide, enemies guidable via kbx/kbz/vy steering), far
> shell distance discard (SHELL_HIDE_DIST=540), road tessellation fix,
> duplicate city window-pane removal, dead-code/perf cleanup pass,
> building damage accumulation (hit→crack stages→shatter), TK tether
> (shift+LMB two-point transfer along a bezier, mid-air catch to cancel),
> sharp building edges (bevel removed — it scaled per-instance into
> block-grid grooves), grey brick city facades (whitewashed_brick PH
> set on wall/piers/columns/parapet; slabs+roofs stay concrete).

## Run it

- Double-click `index.html`, **or**
- `node serve.js` → http://localhost:8137
- If Node isn’t installed, use Devin’s Electron as Node:
  `ELECTRON_RUN_AS_NODE=1 "C:/Users/meibolreyes/AppData/Local/Programs/Devin/Devin.exe" serve.js`

## Verify / syntax check

No npm toolchain. One command does everything — syntax-checks all `js/*.js`
and runs every `verify_*.js` harness:

```bash
ELECTRON_RUN_AS_NODE=1 "C:/Users/meibolreyes/AppData/Local/Programs/Devin/Devin.exe" check.js
```

(With a real Node installed, plain `node check.js` works the same.) The
harnesses share `verify_stub.js` for DOM/canvas/localStorage stubs — extend
that file rather than copying stub code into new harnesses.

## Tech stack

- `lib/three.min.js` — three.js r149 (UMD; `Object3D.attach` available)
- `lib/cannon.js` — cannon.js 0.6.2 physics (UMD)
- Classic `<script>` globals; load order matters (`index.html`).

## File map

| File | Role |
|---|---|
| `js/config.js` | All tuning: world/chunks, TK (+hold pins), props (+`dmg`, `ice`), buildings/rubble, enemies+bosses+barbarian (`ENEMY_KINDS.icegiant`, `ICE_GIANT` spikes/aegis), `CAMP`, `PROP_CLUSTERS`/`NATURE_CLUSTERS`, player vitals + hover constants |
| `js/noise.js` | Seeded RNG + value noise; `heightAt()` ground truth + `terrainCrates` deformation + `terrainDamageAt()` |
| `js/world.js` | Renderer/lights/fog, terrain chunks + far shell, streamed decor, buildings visuals, water, minimap, terrain detail texture |
| `js/characters.js` | GLB character pipeline: `CHAR_GLB`/`CHAR_KIND` model maps (Grab3D soldiers/rebels/civilians + tevy.dev walker/worker, CC0, `assets/characters/realistic/*.glb`), async preload via UMD `lib/GLTFLoader.js`+`lib/SkeletonUtils.js`, `charGLBSpawn` (skinned clone normalized to height, accessory meshes stripped, optional atlas tint), `charGLBSetAnim`/`charGLBUpdate` clip driver with per-pack name prefs + aliases, `charGLBAttachWeapon` hand-slot reparent, FP-arms carve from `rogue_hooded` |
| `js/props.js` | Instanced props + cannon bodies; break/explode; terrain grounding; water buoyancy; debris TTL (`DEBRIS_TTL=20`s); `createProp` accepts `opts.scale/mass/debris`; `body.__prop` tag |
| `js/environment.js` | World-interaction core: shared env state + temps, `initEnvironment` orchestration, collision spatial index (`forEachCollisionBox`/`collisionAABBS`), resources, `updateEnvironment` dispatcher, world resets |
| `js/env_nature.js` | Nature pools (multi-part trees, per-part detach, leaf-cluster crowns), chunk registration, matrices, TK grab/release, physics, colliders/raycast |
| `js/env_sites.js` | POI sites: blast gates, breakable windows, caches, E-key interactions, `environmentAABBS` |
| `js/env_buildings.js` | Destructible buildings: instanced wall blocks, support collapse, TK grab/rubble, raycast |
| `js/env_forces.js` | Radial TK forces: shockwaves + terrain damage, tractor pull gravity wells |
| `js/env_kinematic.js` | Analytic collision for kinematic enemies/drones/hover vs static blocks, parked nature, each other, player (`kinematicCollide`, nature grid) |
| `js/enemies.js` | Hostiles + bosses + barbarians + Combine units + rebels: patrol/aggro/melee, aerial bug flight bands, spider spit, TK-able enemy projectiles, detachable weapons (axe/zombie blade/**pistols, rifles & lead pipes**), gun bolt system (`gunShot`/`updateShots` tracers), fall/wall/slam damage, shockwaves, TK pickup, `enemyKbScale`, `pinned`/`tkSlowT`/`ridingHut` states, boss rigs, `damageEnemy` aegis gate + `stats.armor` reduction, **faction/provoked** (Combine passive until harmed, squad alert; rebels hostile from spawn), `storyTag`/`noRespawn`, **persistent human corpses** (`stats.corpse` kinds clone their own GLB frozen in the death/crumple pose via `makeCorpse`, procedural `ragdollTick` flop on death/hard-landing/slam, FIFO cap 10), deferred `removeBody` via `pendingBodyRemovals` |
| `js/camp.js` | Camp site: campfire + (currently dormant) hut container system — 3 TK-able hut bodies (floor + walled interior + hide door), containment scan, rider glue, combined mass, hut wall/floor resolve for enemies+player. `CAMP.huts` is empty post-GORM |
| `js/icegiant.js` | JOTUN: ~40 m ice-giant rig, 3 destructible ice spikes + aegis shield (visual bubble + static cannon sphere + TK-held repel), ice-bolt volleys, TK prop-hurl channel, ground slam, spike shatter→ice-prop debris, reset |
| `js/intro.js` | Opening: first-person POV walk north up the spawn road (~44 s) with Dan (enforcer rig, amber visor) delivering the Combine recruitment pitch; 6-line typewriter dialogue, 4 pedestrian walkers, Space/Esc skip, `playerControlActive()` gate, `psion_intro_v1` seen-persistence, reset/replay |
| `js/drones.js` | Survey motes: hover/flee/stun/held/dead/respawn TK targets |
| `js/player.js` | FP controller, collisions, vitals/fall/debris damage, **TK hover** + air-control regimes, fall-damage level resist, deep-water swim-out, respawn cleanup, FPS viewmodel |
| `js/tk.js` | Targeting/LOS, grab/hold/throw, shockwave, energy, **MMB hold-pins**, level-scaled throw caps, selection-box FX; target kinds incl. `hut`, `lamp`, `axe`, `treepart` |
| `js/inventory.js` | 5-slot hotbar: E-collect small props, 1–5 select, F throw; held item is a kinematic ghost prop in off-hand |
| `js/dmgnums.js` | Floating damage numbers (DOM overlay) — enemies only, via `damageEnemy()` choke point |
| `js/progression.js` | TK mastery XP/levels (`LEVEL_CAP` 100), lift cap/power/drain/energy curves, `tkDistMult`/`tkFarPower`, skill points (+1/level, +1/boss kill), `prog.skills` unlocks, gold, localStorage save, **ascension** (`xpMult` ×4/ascend, `ascend()` resets level/xp/points/skills, `prog.ascensions` persisted), reset |
| `js/skills.js` | Skill tree data + TAB character menu: SKILLS tree view (SVG edges + node divs), INVENTORY slots+stats panel, `skillUnlocked`/`denySkill`/`unlockSkill`, pause-via-pointer-unlock |
| `js/fx.js` | Particle pools/bursts (+`fxDashBurst`/`fxDashTrail`/`fxTkMotes` reused for hover FX) |
| `js/audio.js` | WebAudio synth SFX |
| `js/ui.js` | HUD bars/coords+speed/power/resources/interact/FPS/minimap/toasts/overlays/help/boss bar (nearest living boss, dynamic name) |
| `js/lighting.js` | Day/night cycle (480 s): sun↔moon key light + visible sun/moon sprites, sky/fog grading, stars, window glow, managed point lamps, weather state machine (clear/overcast/rain — cloud cards, rain streaks, fog/exposure grading), HUD clock |
| `js/settlement.js` | Spawn area: forest disc + paths + city district (lamps), E-key NPC/quest hooks (greeter → `greeterTalk`, `handler` → `storyTalk`), quest panel merges `storyQuestsHTML()`; forest sparse (22 trees / 12 bushes / 8 rocks, uniform); `buildRebelCamp()` — static west-ridge rebel cell at (-150,415); `buildStreetscape()` — parking lots, fences, sidewalk furniture, ambient strollers; `buildHumanoid()` — proper NPC rigs (legs/arms/head/face) |
| `js/story.js` | **Combine arc** — chapter/quest spine (`STORY_CHAPTERS`: THE ENGAGEMENT → THE WORK → THE LIST; talk/kill/reach/level stages, gold contract payouts, dialog scripts, epilogue barks), state in `prog.story` (persisted, wiped by `ascend()`/`resetProgress`), spawn-by-deficit kill packs + session-flagged ambient packs, handler NPC at (214,408), **greeter Ellis** — chapter/flag-aware dialog scenes run as `npcConvo` conversations (shop.js) with ≤2 choice buttons, one-time intel (`gGaveIntel`) marks the rebel camp via objective-pillar fallback, `storyOnKill`/`storyOnLevel`/`updateStory` hooks |
| `js/main.js` | Init order + loop (`updateInventory` after `updatePropPhysics`, `updateAxes` after `updateEnemies`, `updateCamps`/`updateIceGiants` after `updateAxes`, `updateDamageNumbers` after `updateFX`) |

## World

- 3200×3200 m, 200 m chunks, detail radius 2, low ring 3, far shell always on.
  Far shell uses `farShellMat()` — fragments within `SHELL_HIDE_DIST` (540 m,
  inside the ≥600 m guaranteed chunk coverage) are shader-discarded so its
  coarse 25 m sampling can't poke through detail terrain, roads, or craters.
- `heightAt(x,z)` = continent fbm + mountains/highlands + clearing flats +
  `terrainCrates` dents. Water `WATER_Y=-6`; deep water blocks movement.
- POIs: spawn settlement `(200,565)` (forest `(200,585)` r=50 + paths +
  village at `(200,508)`, see `js/settlement.js`), pod `(0,380)`,
  pillars `(580,-660)`, watchtower `(-180,-80)`, foothills `(-60,-1150)`,
  ruins `(-520,-330)`. `SPAWN = (200,650)` — south end of the spawn road;
  the intro walks the player ~104 m north to the village approach
  (`z≈546`) before handing over control.
- **Old barbarian camp** at `(200,300)` — GORM, his guards, and the 3 TK-able
  huts are removed (`CAMP.huts` is empty; the hut/rider system in camp.js
  is dormant but intact). The campfire remains as a landmark, now held by
  2 passive Combine enforcers — the faction's forward post (story ch.2).
- Nature is pooled/TK-aware; permanent `NATURE_CLUSTERS` at POIs plus the
  settlement forest (`initForest`, chunkKey `'poi'`, re-run by `resetNature`);
  thinned to 42 trees / 30 bushes / 16 rocks with `nearWalk()` keeping
  full density along the spawn path.
- Settlement ground cover only: `SETTLEMENT_PROP_TABLE` (stone/boulder/leaf)
  applies to prop spawns inside the settlement clearing; `leaf` props spawn at
  stone's table weight but share the stone pool budget (`smallGroundCount()`
  vs `PROP_POOL.stone`) so small ground items stay capped.
- `PROP_CLUSTERS` are permanent POI loot caches (boss arena at `(200,362)`,
  etc.) — `initClusterProps()` in props.js, respawned by `resetProps`.
- Sites: blast gates, breakable windows, caches, salvage resources
  (`WOOD/STONE/FIBER/TECH`). Service-light switches are removed for now.

## Terrain deformation / look

- `terrainCrates` dents are part of `heightAt()`, so player/props/enemies/AI
  ground queries all see them.
- Sources: RMB shockwave near ground (`r≈2.4`, depth `0.3`) and hard prop
  landings (`impact>14`, mass-scaled smaller craters). Crater list caps at 96;
  oldest is restored.
- `world.js` refreshes affected loaded chunk meshes (`deformTerrainChunks`).
- Visuals: `terrainDetailTexture()` canvas noise used as `map`+`bumpMap`
  (repeat 64); `terrainColor()` blends damaged ground grass→dirt→stone while
  excluding water/snow.
- Limitation: far shell is built once at init, so late craters don’t rewrite it
  until reload; static nature/buildings placed before a crater may need rebuild/settle.
- `deformFarShell()` (world.js) re-displaces + recolors far-shell verts
  within crater radius on every deformation — craters now show at distance
  (shell verts are sparse; detail chunks remain the primary visual).
- **Village removed** — HOUSES emptied; houses, NPCs, doors,
  blacksmith shop trigger, and inn all gone. The only talkable NPCs
  are the greeter (Ellis — story dialogue) and the Combine `handler`.
  Shop code remains but is unreachable; verify_shop injects a
  synthetic smith NPC.
- **Modern city district**: 16 destructible `city` towers (4–8 floors,
  h 8–24) fill the old village block — mixed downtown density. New
  `concrete` instanced pool (cap 2400). Every piece collapses via the
  existing support system; glass curtain-wall bays are destructible
  `glass` blocks (old floating `env_sites` window panes are skipped for
  `city` style). City district is enemy-free and prop-free: lamps + buildings only;
  wilds pickets remain south of the city on the camp trail. Roads: SETTLEMENT.paths entries flagged `road:true` render asphalt
  core + concrete edge; buildPath auto-spurs every city tower to the
  main road. Road meshes tessellate ~2 m along length so long arterials
  don't chord below terrain. Cage clearing widened r22→r36 (flat spawn plaza).

## Telekinesis rules

- LMB seize/release-throw · RMB held = aimed yeet · RMB tap = shove + radial
  shockwave · Ctrl toggles pull mode (RMB = reel/tractor) · scroll = hold
  distance · **MMB = hold-pin** (see below) · grab range scales with mastery.
  Everything except LMB grab is a skill-tree unlock (TAB menu) — locked
  verbs answer with a `denySkill` toast instead of firing.
- Shockwave: expanding ring from aim point (`shockwaveAimPoint(tkForceRange())`
  fallback); target points <~1.3 m from camera are ignored. Near-ground waves
  also call `damageTerrain()`. Push/pull reach is mastery-gated:
  `tkForceRange = TK.shoveRangeBase 6 + TK.shoveRangePerLevel 2*(L-1)` —
  6 m at Lv1 growing ~2 m/level; targets beyond it are ignored for the
  directed shove/tractor (the wave still fires at the marched aim point).
  Wave radius = `min(tkForceRange, SHOCK_MAX_R 8 / TRACTOR.maxR 11)`.
  The player's push deals `TK.shoveDamage` (10) flat to every enemy/drone
  it catches — aimed target pays once, wave skips it (`w.affected` pre-seed);
  boss-cast shockwaves (`dmg=0`) stay knockback-only.
- Energy is progression-scaled: `tkEnergyMax/Start = (24 + 14*(L-1)) * postTenMult()`,
  `tkRegen = (6 + 2.2*L) * postTenMult()`, regen delay 0.9 s. `postTenMult()`
  compounds ×1.10 per level past Lv10. Hold drain =
  `(TK.drainBase 2.2 + mass*TK.drainPerMass 3.2) * tkDrainMult()`.
- `liftCap = 12 + 24*(L-1)` kg (Lv1=12 → Lv18=420 ≈ monolith; boulders
  15–124 kg feel heavy at Lv1, broadly useful ~Lv3, all by ~Lv6);
  `tkPowerMult = 0.8+0.15L` (softer early, still wins late);
  `tkDrainMult = 1/(1+0.08L)`; `tkLiftMult = min(1, 0.14+0.07*(L-1))`.
- Reach/power scale with mastery: `tkRangeMax = min(TK.grabRange, 15+3.2*(L-1))`;
  `tkDistMult(dist)` scales hold speed, hurl power and shove power from 100%
  point-blank down to `tkFarPower()` at max range — 25% at Lv1 → 100% by Lv10.
- **No seize level gate**: `seizeMass > liftCap()` no longer rejects — it costs
  6 energy + denied sfx. Too-heavy *enemies* get `tkSlowT = 2.5`s (speed ×0.35,
  gravity-sap); too-heavy *objects* just refuse to lift.
- **Projectile damage** = `PROP_TYPES[type].dmg × (impactSpeed/20) × power`,
  where `power = tkPowerMult()` ONLY for TK-thrown bodies (`__tkThrowT`
  timestamp, 2.5 s window — set by hurl/release/reel/inventory-throw);
  incidental impacts (explosions, falls) use power 1. Mass is NOT in the
  formula. Building blocks 14, drones 5, unknown debris mass-lite fallback.
  All impact-damage formulas are UNCAPPED (speed-proportional).
- **Throw caps scale with level**: `pCap = 14+2.2(L-1)`, `sCap = 18+3(L-1)`,
  `power = min(pCap, 26×tkPowerMult×dMult/√mass)`,
  `speed = min(sCap, power×2.6+5)` — early throws are slow AND weak,
  heavy props stay slow (√mass), late throws reach damage-worthy speeds.
- **Hold drag scales with crosshair lag**: hold speed cap ×(1 + min(1,
  lag/14)×0.9) — up to ~2× when the object trails the hold point, feeding
  faster slams.
- **MMB hold-pins** (`tk.holds`, max `TK.holdMax=4`): pin aimed object, or
  pin the LMB-held object in place (`pinHeldObject`). Cost
  `TK.holdDrainBase 1.5 + mass×TK.holdDrainMass 0.03` tk/sec per pin.
  Pins: prop/hut/lamp/axe/building → body KINEMATIC frozen; enemy → `e.pinned`
  (AI suspended, still damageable); drone → mode 'held'. MMB-on-pin or
  LMB-grab releases; energy-out releases all. NOT pinnable: nature/sites/
  treeparts. Pinned blocks are standable platforms for enemies.
  - Building pins snapshot `prevState` + transform: unpin restores 'static'
    via `buildingBlockRestStatic()` (rebuilds AABB/grid/collision box) IFF
    the block was intact at pin time AND hasn't moved (pos <2 cm, quat
    dot >0.9999); rubble-at-pin or shifted blocks stay 'dynamic'.
  - Pinned huts set `hut.pinned` → hide door forced shut (`updateCamps`
    door target 0) — occupants are contained until unpin.
- Grabbable: dynamic props, nature (+ individual crown parts), drones, enemies,
  lamps, the boss axe, intact building blocks, dynamic rubble, breakable site
  targets, **huts**.
- `seizeMass` still gates the *grab* for special objects — the boss axe needs
  200 kg-equivalent of lift mastery but only weighs 50 kg once held.
- Targeting: prop/drone/enemy/lamp/axe/hut meshes + nature trunk & part
  raycasts + static building AABB raycast + dynamic rubble OBB raycast.
  Precise part hits supersede the coarse whole-tree volume. Nature hit
  volumes are refined per kind (`hitR`/`hitHH`): standing trees raycast as a
  thin trunk capsule (0.5·s radius, ±1.6·s tall) so crowns/bases no longer
  shadow props beside them; rocks/bushes use tightened spheres (0.95·s /
  0.85·s); non-standing trees keep the generous `targetRadius` fallback.
  Selection clears
  every frame, excludes the held object, rejects non-finite/zero-distance hits.
- **Point-grip hold** (prop/building/nature with Box/Sphere shapes): the
  raycast hit point is stored as `grabLocal` (body-local offset); the hold
  spring measures error at the GRAB POINT (it rides the crosshair) and
  subtracts ω×r for center velocity. Torque `τ/m = r × (spring + gravity)`
  / isotropic inertia → `angularVelocity`, so objects pivot/pendulum-swing
  around the seized point; `GRIP_*` constants tune it. Lowest-corner
  (or sphere-radius) ground clamp keeps free ends on terrain. Other kinds
  keep center-grab. Release preserves spin → physical throws.
- **Guided hurl**: RMB-hold past `GUIDE_HOLD_T` 0.3 s fires a homing throw
  (`GUIDE_STEER`/`GUIDE_DUR` tier tables). Steering releases once the
  projectile reaches the aim point — but only after `GUIDE_MIN_T` 1.0 s,
  since held objects launch on the crosshair. Enemies are guidable too:
  they steer `e.kbx/kbz/vy` (kinematic flight model) and drop guidance on
  landing (bugs exempt — powered hover keeps vy=0).
- **Tether (shift+LMB ×2)**: first click arms `tk.tetherSrc` (any seizable
  target, not site dressing); second click picks a destination point
  (TK-target surface point → analytic terrain ray-march → view-ray
  fallback) and seizes the source via `seizeTarget()` (shared with
  `tryGrab`). `h.tether = {from,to,ctrl,t,dur,speed}` makes `updateHold`
  drive the hold point along a straight line (quadratic bezier with
  midpoint control = no arc; LINEAR timing — no ease-out, constant pull
  speed) instead of the camera ray — all grip torque/collide helpers still
  apply. `tr.speed = max(8, prog.level × 0.5)` m/s — half the TK level,
  8 m/s floor, NO mass penalty (the pull is the power; L90 ≈ 45 m/s
  wrecking-ball speed) — paces `dur` and floors `maxSpeed` in
  updateHold. On grab-point arrival within a speed-scaled radius of the
  destination it releases via `releaseHeld(1.4)` — keeps + boosts the
  impact velocity so the block SLAMS into the target (magnetized crash;
  feeds building damage-accumulation on walls). Failsafe tr.t>1.6 →
  drop where it got to. beamLine draws source→aim while armed and
  object→destination in flight; modeTag shows 'TK TETHER'. ONLY cancel =
  plain-LMB catch on the flying body (`pickTargetCandidate(true)`
  includes held; match kind+rec+drone). Synchronous retarget on clicks —
  `pickTargetCandidate()` was extracted from `updateTarget()`.
- **Seismic cluster hold (building blocks only)**: requires the `seismic`
  skill node (cost 12, req `eternalPull`, minLevel 40). `seizeTarget`
  seeds `h.cluster` on ANY intact static building grab; the growth tick
  lives in `updateHold` (NOT `updateClusterHold` — that only runs at
  size >1, so ticking there deadlocks growth at 1 block). Every
  `SEISMIC_GROW_T` base (3 s; `seismicGrowInterval()` → 1 s past Lv50)
  `buildingClusterGrow()` attaches static blocks
  whose WORLD-space box (record transform applied to local coords) still
  touches a carried member within `SEISMIC_ADJ_EPS` (0.9 m) — pulling
  the tear ~1 m clear of the structure stops growth instead of
  streaming fragments in from it, ordered by tier — blocks at/above the
  grabbed floor first — then nearest to the anchor. Per-ring cap `SEISMIC_TICK_MAX`
  (24 blocks) and mass budget `seismicCap() = 1500 + 220×(level−40)` kg
  (0 without the skill). Cluster-seeded holds drain energy at
  `CLUSTER_DRAIN_K` (2%) even at size 1 — full per-kg drain would fizzle
  a heavy seed block before the first ring. `buildingHeldCollide`
  wrecking hits are DISABLED for cluster holds (`!h.cluster` gate) — the
  padded held box always overlaps flush neighbors, so any carry speed
  pulped the facade before the grip could grow; breaking comes from
  `buildingClusterCollide` (grown tears, sp>4, mass-scaled impact) and
  throw impacts instead. Building blocks also have a rotation lock:
  `grabOrigin` is recorded at seize and grip torque + spin stay disabled
  until the block is pulled `BUILDING_ROT_LOCK` (1.25 m) away — blocks
  stay perfectly aligned while positioning, only pivoting once freed.
  Release → `launchBuildingCluster()` enters TEAR FLIGHT: members stay
  'held'/kinematic, share one velocity (`cl.sv* × boost`) with manual
  gravity (g=20) in `updateTearFlights()` — the chunk flies rigid
  instead of detonating on let-go. It bursts via `detonateTearFlight()`
  on terrain contact, fast (>5 m/s) overlap with any collision box
  (its own building's leftovers count — smashing back into the facade
  IS an impact), or a 6 s timeout; max 2 concurrent flights. Launch
  speed = `cl.sv × boost × tearThrowMult()` — ramps 1x→2x across
  Lv50–100 — with a standing-hurl floor `tearThrowMinSpeed()`
  (10×tearThrowMult → 20 m/s at Lv100): below the floor the grip
  launches the chunk itself, keeping swing direction or falling back
  to camera aim. Dynamics
  then take over with impact velocity + support rescan. New members
  inherit `cl.sv*`; `h.mass` tracks cluster mass. Held recs are pinned
  in the streaming queue; modeTag shows 'TK SEISMIC'.
- **Deferred body removal**: `killBuildingBlock` queues corpses in
  `pendingBodyRemovals`, drained at the top of `updateBuildings`
  (post-`PHYS_WORLD.step`). Blocks die inside cannon collide dispatches
  during narrowphase — splicing `world.bodies` there crashed the
  `_wakeUpAfterNarrowphase` sweep. `resetBuildings` clears the queue.
- Held building blocks are kinematic and collide via `buildingHeldCollide()`;
  held props via `heldPropCollide()`; `heldPlowCollide()` wakes sleeping
  dynamics and manually plows kinematic enemies/hovering drones and parked
  nature; goal is no clipping.
- Enemy knockback scales by `enemyKbScale(e) = clamp(70/mass, .15, 1)` — the
  boss shrugs off hits that stagger 70 kg thralls. Applied to plow
  collisions, RMB shove, release bumps, and physical impacts (momentum-
  scaled `impact×1.6×m/(m+eMass)`, cap 16).
- Thrown enemies keep momentum: `kbx/kbz` decay `0.4/s` airborne vs `3.2/s`
  grounded; hard landings bounce at 32%.
- **Enemy damage**: fall damage `(impact−8)×1.8` uncapped on landings >9 m/s;
  held-SLAM gets a level-scaled speed cap `(16+2.2L)/√(mass/70)` and damages
  on ground impact once per slam (`slamReady` re-arms after 0.6 m lift);
  wall splats `(impact−6)×1.7` >6 m/s; physical prop impacts use the
  class×speed×mastery formula above. ALL uncapped.
- **Hut collision group**: hut bodies use `collisionFilterGroup: 8`; ALL enemy
  bodies get `collisionFilterMask = ~8` — cannon never resolves enemy↔hut
  (riders overlap by design). Enemy↔hut is handled analytically in camp.js.

## Inventory (hotbar)

- 5 slots, bottom-center HUD (`#hotbar`, `.inv-slot`), keys **1–5** select.
- **E collects** `stone/leaf/plank/branch/crate` within 3.6 m — checked
  *before* doors/NPCs in settlement.js. Same-type stacks (`×n`); lands in the
  active slot if compatible else first empty; auto-selects what you picked up.
- Active slot's item is a real prop held kinematic in the lower-right off-hand
  (`collisionFilterMask = 0` ghost, gentle bob, `writeInstanceMatrix` per frame).
  Parallel to TK — you can hold a boulder AND a stone at once.
- **F throws**: dynamic body, ~17 m/s along camera + loft, random tumble,
  `audioThrow`, `__tkThrowT` mark (counts as a TK-strength throw); stack
  decrements and next item jumps into hand.
- Collected items keep real `mass`/`scale` (plucked 5× leaves stay big).
  Held/collectable props are excluded from TK grab and E-collect.
- `inventoryReset()` runs inside `resetWorld()` before `resetProps()`.

## Nature / trees

- Two tree styles via `makeNatureRecord(x, z, s, hue, detail)`:
  - **Normal** (wilderness/chunks): trunk + 3 angled branches + 4 leaf
    clusters, 8 instanced parts.
  - **Detail/weeping** (forest only, `initForest` passes `detail:true`): trunk +
    4 drooping main branches + 20 twigs + 21 leaf clusters, ~46 parts — the
    willow/coppice inverted-root look. Forest target is only ~65 trees.
- **Foliage is leaf clusters, not blobs**: `leafClusterGeometry()` merges 11
  leaf-prop dome shells into one unit-ball geometry; each crown instance is a
  tuft of leaves (same instance count/slots/colors as the old icosahedron
  blobs). Per-cluster rotation is derived deterministically from local
  offset + tree hue (no two crowns stamp identically); crowns run ~15–20%
  larger scales. Plucking a cluster detaches a normal-sized `leaf` prop
  (`propScale` clamped 0.9–1.5, not inflated to cluster radius).
- **Trunk taper**: `treeTrunk` cylinder top radius 0.16→0.07 — pointed
  leader tip instead of a flat cap (visual only; collider unchanged).
- **Leaf sizing synced everywhere**: leaf prop geo r≈0.5 with y-flat 0.45
  (was 0.34/0.22 — was paper-thin edge-on), crown domes thickened to match,
  Cannon hemisphere + `PROP_TYPES.leaf` dims + selection box all updated
  together. `leafColor()` paints `instanceColor` once per record
  (`_leafPainted`) instead of every matrix write.
- Pool slots map instance→record (`naturePoolSlot`), so raycasts against
  `treeTrunk`/`treeBranch`/`treeTwig`/`treeLeaf` instanced meshes resolve
  per-part via `treePartFromHit()`.
- **Plucking**: TK-seizing a crown part calls `detachNaturePart()` — the
  instance hides permanently (slot −1) and a matching scaled `leaf`/`branch`
  prop spawns in its place, inheriting transform + tumble, then is seized.
- **Tree breakage** (`spawnTreeDebris`) bursts 9–14 leaf + 3–5 branch props
  through the canopy volume with inherited momentum; debris bypasses the
  stone/leaf ground-cover budget (`opts.debris`).
- **Debris TTL**: `DEBRIS_TTL = 20`s — debris props self-remove via
  `updatePropPhysics`; kinematic (held) debris slides `spawnT` instead.
- Forest spacing enforces canopy non-overlap: exclusion ≈ `2.6·leafScale`
  (detail) with 0.3 m air gap, 14000-attempt guard.

## Village / settlement

- **Dormant**: `HOUSES` in config.js is empty — no buildings spawn. The
  builder below is intact if the village ever returns; the only talkable
  NPCs in the world are the greeter and the Combine `handler`.
- Non-uniform buildings: timber cottages (per-house wall/roof tints, plank
  texture, timber frame, stone footing, trimmed doors, gable braces),
  **stone blacksmith** (`smith: true`, forge/chimney/interior), and the
  **Gilded Hart inn** (largest, 10.5×8, `inn: true` — counter, tables,
  kegs, hearth firelight, awning, INN sign, innkeeper NPC).
- Village is organized around the central N-S path so players walk door
  to door: the inn `(184,516)` and smithy `(216,509)` anchor the center
  flanking the path, cottages ring them, and every doorstep has a light
  path link to the main trail. `cfg.front` picks the door face —
  `'front'`/`'back'` (±z) or `'left'`/`'right'` (±x); 7 of 8 buildings
  face the path, house 3 stays perpendicular as a non-essential filler.
  Door frame/step/collider/AABB, leaf yaw+swing sign, winX skip, and all
  door-side yard dressing (awning, signs, crates, firewood, bushes)
  follow the face — `dxy(u,v)` maps door-local coords to house-local.
- `HOUSE_PADS` auto-derives from `HOUSES` in config.js.
- Street lamps are TK-able physics objects (18 kg, `lamp` kind): light only
  while upright on ground — grabbed/tipped = dark until reset (`resetLamps`).
- Paths: spawn→village `z 494→664`, village→wilds `z 360→494` at x=200,
  continuing to camp at z≈300.
- `PROP_CLUSTERS` camp hollow at `(200,304)`: 14 mixed stones/leaves/
  planks/crates/barrels/boulder = TK ammo; rebel camp at `(-150,415)`:
  14 crates/barrels/planks/branches/stones/boulders = supplies + cover.
- **Rebel camp** (`buildRebelCamp` in settlement.js, `REBEL_CAMP
  (-150,415)`): 3 canvas ridge tents (static colliders), 3 sandbag
  segments ringing the east face, red banner pole (the List's sigil),
  flickering campfire + point light (`rebelFires`), garrisoned by 5
  hostile rebels (`ENEMY_SPAWNS`). Ellis's one-time intel
  (`GREETER_INTEL`) points here — the objective pillar marks it until
  the player closes within 45 m (`gIntelSeen`).
- **Streetscape** (`buildStreetscape`, persistent like lamps): two
  parking lots flanking the arterial north of the cross street
  (west x160-192 / east x210-228, z449-461 — the gap between the
  z=440 and z=470 building rows) with curb-cut aprons to the arterial
  sidewalk, stall stripes, wheel-stop spacing, 5 parked sedans
  (`buildParkedCar`), unlit light poles, and post-and-rail perimeter
  fences open at the apron. Sidewalk furniture: 8 benches facing the
  road (`buildBench` — wood slats + iron frames), trash cans beside
  every other bench, 4 hydrants at the junction corners. Two ambient
  `strollers` ping-pong the arterial + cross-street sidewalks
  (`updateStrollers` — walk-cycle limbs, heading ease, no E-interact).
  Placement rule: lots only at curb cuts, fences only on lot edges,
  benches/cans/hydrants on sidewalk strips only.
- **Downtown dressing** (`buildDowntown`, persistent): road paint —
  centerline dashes on both streets, continental crosswalks at the
  intersection, manhole covers; 8 curbside sedans (right-hand traffic
  directions) + a delivery truck, all with `clutterSolid` AABB +
  cannon bodies; six `storefront()` facades on the cross-street rows
  (canvas-text signs + striped awnings + blade signs: PAWN, HOTEL,
  METRO DINER, NOODLE BAR, APEX, CAFE); corner news kiosk + bus
  shelter; 16 street trees on sidewalk grass; alley dumpsters,
  trash bags, pallets, news boxes, planters. Two more strollers +
  two `stand:true` townsfolk (idle anim only, `face:` heading).
- **Urban greening** (`buildUrbanGreening`, persistent): grass reads
  as landscaped, not leftover — every street tree gets a curbed soil
  `buildTreePit` (2 m stone curb square + mulch disc + blocking AABB);
  ten `buildFrontageBed` lawns line the cross-street facades (curb
  rects, shrub border on the building edge, flower drift on the street
  edge, one small tree mid-lawn); six extra trees on the deep north
  frontage strip; scattered shrub/flower clumps in alleys and corridor
  verges; and `buildPocketPlaza(222,513)` — a real pocket park with
  paver walks (`groundDecal` drape), curbed lawn panels, a fountain
  centerpiece, trees, benches, planters.
- **Back-of-house alleys** (`buildAlleys`, persistent): the deep bands
  between building rows and the x-gaps now read as working alleys —
  `buildFireEscape` rusted-steel rigs (grated landings, alternating
  ship-stairs, railings, wall struts; `baseY` lifts street-face units
  above awnings) on rear/side walls; paved service strips down both
  interior bands; dumpsters, pallets, drainpipes, wall AC units,
  wheatposter placards (`THE LIST`, `REWARD`, `MISSING`), catenary
  `buildWire` runs, `buildSteamVent` smoke sprites (animated in
  `updateSettlement`), and `buildPuddle` discs whose shared material
  opacity tracks `weather.rainF`. Band-B interior gets mid-block
  trees, a 3-box `buildGardenBed` community garden, and paver spurs
  linking the plaza to both sidewalks.
- **Sky + weather** (`lighting.js`): the 480 s day/night cycle now has
  visible bodies — additive sun sprite + moon sprite riding the same
  celestial arc as the key light, 16 drifting cloud cards (lightened
  texture, y 300–580, coverage `0.14 + over*0.62 + rainF*0.3` so
  fair-weather cumulus always read and overcast becomes a deck), and a
  weather state machine (`weather.mode` clear/overcast/rain, ~1-2 min
  cadence, eased `over`/`rainF` blends). Overcast/rain dim the key
  light, close fog (far 1500→~470), grey the sky, lift ambient, drop
  exposure, and fade stars/sun; rain adds 420 wind-slanted streak
  segments in a player-following box (`rainLines`). HUD clock appends
  `· CLOUDY`/`· RAIN`.
- **Mid-rise infill + FOV**: 12 rear-rank `city` buildings (h 9–15)
  fill the second rank north (z=420) and south (z=580) of the tower
  rows — same arterial corridor gap (x≈180–233 keeps the wilds trail,
  handler, and spawn clear). Tagged `rear: true` so `buildPath` skips
  curb spurs for them (alley access only — spurHits only tests building
  footprints and would have paved through the parking lots). Base
  camera FOV 75→70 (`player.js` fovT, `world.js` init) — narrower
  frame makes the district feel closer/denser.
- **Arterial frontage + parking lot**: 9 `city` buildings (w14×d24,
  h10–17) line both sides of the arterial south of the cross street —
  west x≈176–190 at z 508–664 (5 bldgs), east x≈210–224 at z 542–664
  (4 bldgs). ~10m gaps between neighbors read as cross-alleyways;
  4–9m service alleys behind them to the tower rows. Replaced the
  two arterial street trees on that stretch (north pair kept — the
  wilds trailhead stays open). A third parking lot (x210–232,
  z508–534, 3 cars) sits on the SE corner of the cross street —
  the "occasional" corner lot. `tighten_rows.js` widened the tower
  rows earlier so non-corridor gaps are ~5m.
- **Flat city grade + full building pools**: `clearingHeight` now
  gives clearings a true flat core (100% out to r·0.5, blend to
  r·0.9 — the old formula started smoothing immediately so large
  clearings never reached target height). The spawn clearing became
  {x200,z600,r110,h14} matching the settlement grade — the whole
  spawn→cross-street walk samples a level 14 m. Building instanced
  pools were exhausted (concrete 3200/3200) so ~1500 specs — all in
  the farthest, last-generated buildings — were silently dropped,
  leaving distant towers as bare glass window grids. Caps raised
  (concrete 6144, glass 2048, stone 2600, rust 128) and
  `allocBuildingSlot` now warns once on exhaustion.
- **Elliptical clearings**: `clearingHeight` accepts `rx`/`rz` (normalized
  elliptical distance, `r` still works for circles) with a wider flat
  core (62%) and gentler blend (97%). The district is now two
  overlapping h14 ellipses — `settlement` {200,580,rx165,rz125} and
  `northCity` {200,455,rx165,rz92} — plus the spawn pad, so every
  building row z410–664 sits on level ground with smooth ~50 m rims
  instead of a step at the wilds edge. `inSettlement` (props.js) and
  `inClearing` (world.js decor scatter) handle ellipses too.
- **City pad + 15° slope cap**: district clearings replaced by one rect
  clearing `{name:'settlement', x0:36,z0:346,x1:369,z1:679, rim:100,
  h:'auto'}` — buildings+roads bounds (x95–310,z360–664) squared and
  scaled ×1.2 area. `rectTargetH` resolves 'auto' to the average of
  surrounding terrain (~10.3 m). `heightAt` ends with a hard cap:
  terrain may not rise more than tan(15°)·dist above pad grade
  measured from the rect edge, so rim hills grade into the city.
  `inSettlement`/`inClearing` handle `x0/z0/x1/z1` rects.
- **South-highlands mask fix**: `baseHeight`'s `mS` was `1 - ss(720,1560,z)`
  which applied the +12–67 m boost to EVERY z<720 — nearly the whole map.
  Terrain around spawn was a 30–40 m wall (h≈38 at z700 vs city h14).
  Corrected to `ss(720,1560,z)` so highlands only ramp in near the south
  map edge; wilds around spawn are now rolling ~10–17 m grade blending
  into the city plateau instead of cliffing.
- **NPC rigs** (`buildHumanoid`): townsfolk are jointed humanoids —
  hip→thigh→**knee**→shin→foot legs (long, hips ~1.04), short torso
  pivot (breathing scale + weight shift in `updateSettlement`),
  **neck cylinder + attached head** with eyes and hair-or-hat variants
  (`spot.pants`/`hair`/`skin`; `hat` still works), shoulder→upper-arm→
  **elbow**→forearm→hand arms (shorter than legs, relaxed elbow bend).
  Strollers run a real walk cycle on the joints (`updateStrollers` —
  thigh swing, knee flex, counter-swing arms, torso lean); idle NPCs
  get breathing/weight-shift/arm-sway. Ellis wears hair, no hat; the
  handler keeps his hooded look.
- **Character textures (GMod/Source look)**: `charTexture()`/`charMat()`
  in world.js paint 128 px canvas uniforms — base cloth, deterministic
  fabric speckle, panel seams, optional faction accent band, worn-edge
  vignette; `NearestFilter` keeps texels crisp (the pixelation IS the
  style). Cached per variant in `_charTexCache` (~40 textures). Applied
  to all soldier uniforms in enemies.js (enforcer orange Combine
  stripe, cop light band, rifleman tan webbing, rebel red List ID,
  zombie/rebel earth tones) and to buildHumanoid shirt/pants/hat.
  Skin/hair/eyes/visors/weapons stay flat — cloth is what carries it.
  `verify_stub.js` ctx2d now stubs gradient/pattern factories.
- **Seamless building slabs + trim**: `buildingBlockMaterial` now
  computes UVs in WORLD space (dominant world-normal axis picks the
  face plane) instead of per-block local coords — the PolyHaven
  concrete/stone texture flows continuously across adjacent blocks,
  so intact walls read as poured slabs, not tiled chunks. Bevel
  0.045→0.02. The static→dynamic chunk swap on impact was already
  the architecture (intact = static bodies + AABBs, hits activate
  physics blocks). City trim: window piers every 2nd bay (was 3rd),
  glass panes 0.88 bay width leaving mullion reveals, parapet coping
  strips as the roof edge. `aBuildingFace` attribute no longer
  consumed by the shader (geometry still carries it, harmless).
- **Proportioned rigs (GMod body shapes)**: enemies.js gained `pCap`/
  `pSph`/`pCyl`/`pMesh` — cached capsule/sphere/cylinder geometries so
  rigs read as bodies, not stacked blocks. Every humanoid rig converted:
  zombie/enforcer/cop/rifleman/rebel×2/barbarian now have capsule limbs,
  tapered-capsule torsos under the (still boxy, correct) armor/gear,
  and sphere skulls under helmets/masks/balaclavas; eyes/visor positions
  re-seated on the smaller skulls. `buildHumanoid` civilians re-proportioned
  (head r0.21→0.125, real shoulder/hip widths, slimmer arms, smaller
  hats/hair, speech bubble 2.45→2.1). Intro `buildPedRig` converted to
  capsules + sphere head + charMat textures. Pivots/anim API unchanged —
  only mesh shapes moved. Boss/ice giant/spider/bug/mechs untouched.
- **GLB characters**: humanoid enemies (zombie/enforcer/cop/rifleman/
  rebel×2/barbarian) and all townsfolk (NPCs + strollers via
  `buildHumanoid`) now render as skinned glTF models — KayKit Skeleton
  Minion/Knight/Rogue(-Hooded)/Barbarian for hostiles (Combine kinds get
  warm/steel atlas tints), 14 Quaternius civilians for townsfolk.
  Primitive rigs stay in-scene invisible (logic pivots + E-ray proxies);
  enemy weapon groups reparent onto the model's `handr` bone so TK
  seize/throw still works, `hitMeshes` rebuilt on the skinned surface.
  Clip mapping: idle/walk/run by speed, melee `attack`/gun `shoot` on
  swingT, `hit` while held/pinned/airborne; death keeps the tilt keel +
  primitive corpse swap. Models stream async — `attachEnemyGLB` /
  `tryAttachHumanoidGLB` retry each frame until the cache fills, so
  early worldgen spawns upgrade automatically. Boss/ice giant/spider/
  bug/mechs and intro peds remain primitive rigs.

## Intro cutscene (`js/intro.js`)

- **First-person POV walk**: on JACK IN (fresh save), a ~44 s
  (`INTRO_T`) first-person sequence walks the player north up the spawn
  road from `SPAWN (200,650)` to the village approach (`z≈546`). The
  camera rides `INTRO_PATH` keyframes (smoothstep-interpolated, gentle
  weave, head-bob) at eye height; `updateIntro` writes
  `player.pos`/`respawnPos` along the path every frame.
- **Dan** — the player's friend, an Combine enforcer (`buildDanRig`
  wraps `buildEnforcerRig` with an amber `MeshBasicMaterial` visor
  override so he reads as an ally, not a hostile). He walks ~1.4 m
  left of the camera on a parallel offset, matches the path speed,
  and delivers all six `INTRO_LINES` beats (crime is down, the Combine
  pays fair, "sign the contract", report to the liaison). Subtitle is
  the shared typewriter/fade DOM (`#subtitle` + `#subtitleText`,
  `DAN —` prefix); the player never speaks.
- **Pedestrians**: 4 lightweight `buildPedRig` townsfolk walk south
  (+z) past the player on the road edges (`INTRO_PEDS`), simple
  box-built rigs with hat/shirt palettes and swing walk cycles.
- **Skip**: Space or Esc ends the cutscene early (`endIntroCutscene`).
- **Control gate**: `playerControlActive()` returns false while
  `INTRO.active` — same contract the old cage cutscene used;
  `updatePlayer` early-outs, look is ignored, `#hud.cutscene` hides
  the HUD. The world keeps simulating.
- **Handoff**: on end, `player.pos`/`respawnPos` land at the path end
  (~`z=546`), Dan + peds are removed from the scene, the subtitle
  hides, and control returns with the player facing down-road.
- **Persistence**: `localStorage['psion_intro_v1']` — plays once ever.
  `RESTART WORLD` (`resetCharacter()`) clears the flag and replays it;
  `RESET WORLD` (`resetWorld()`) leaves it alone. `initIntro()`
  pre-builds Dan/peds hidden; `resetIntro()` restores them for replay.

## Barbarian camp (`js/camp.js`) — dormant

- **GORM, his guards, and the 3 TK-able huts are removed** from
  `ENEMY_SPAWNS` and `CAMP.huts` is empty. The campfire remains at
  `(200,300)` as a landmark, now held by 2 passive Combine enforcers —
  the faction's forward post on the old camp ground (story ch.2).
- **The hut system is dormant but intact**: `camp.js` still owns hut
  bodies (floor + walled interior + hide door), the containment/rider
  scan, combined mass, and hut wall/floor resolve for enemies+player —
  it simply iterates an empty `CAMP.huts` array. Restoring huts is a
  config edit, not a rewrite. The `boss`/`barbarian` enemy kinds and
  `buildBossRig`/`buildBarbarianRig` rigs likewise remain as dormant
  templates (the boss kind is the chassis pattern for the future mech).

## Enemies + boss

- `ENEMY_KINDS`: zombie (30 hp, **50 kg TK** → Lv3), spider (18, **35 kg**
  → Lv2), bug (16, flying, **25 kg** → Lv2), **barbarian** (55 hp, 90 kg,
  ~2.0 m rig → Lv5 — gendered: male horned helm+beard, female cap+braid),
  **boss (5000 hp, 400 kg → Lv18)**, **icegiant (60000 hp, 5000 kg)**,
  plus Combine humans: enforcer/cop/rifleman (faction `combine`,
  passive-until-harmed).
- **Human corpses persist** (`stats.corpse`): at keel-over completion a
  fresh rig is rebuilt frozen mid-fall (`makeCorpse`, `CORPSES` FIFO cap
  24, cleared by `resetEnemies`) — bodies stay on the ground as
  environmental storytelling. Visual only: no physics, not TK-targetable.
  Enemy `mass` = TK-equivalent kg for seize/drain/throw AND
  `enemyKbScale` — it defines the level-gated challenge curve.
- **Bugs are drones, not ground creatures**: they spawn ~6 m up
  (`BUG_SPAWN_ALT` 3.5) and hold a powered-flight altitude band —   `flyHigh` 3.5 m, `flyMid` 2.2 m while hunting, `flyLow` 1.3 m to strike.
  `hoverBob` is the smoothed altitude offset; bugs only go ballistic
  (`airborne`) with real `vy`, can crash-land to terrain, then climb
  back — TK throws reposition them like drones, not like thralls.
- **Spider spit** (`SPIDER_SPIT`, every 3rd attack via `e.spitN`): a
  non-TK-able arcing glob (no body, no hitMeshes) lobs at the player
  from ≤15 m, speed `max(3, min(11, dist×0.85))` m/s, 5 dmg on a ~1 m
  proximity hit or terrain impact. Attack counter is shared between
  melee bites and ranged feints, so the pattern is bite-bite-spit while
  closing. Spider aggro raised 8→14 m so the spit range matters.
- **Spit & thrower rocks hang longer**: spit gravity factor 0.4 (was 0.85) + arc 0.95; enemyProj rocks get a per-frame +55% gravity counter-boost in updateEnemyProjectiles (~2.5x hang time) — both are now interceptable threats.
- **Enemy-thrown projectiles are real props**: `barbarianThrow()` lobs an
  actual `stone` prop (1 kg, debris-flagged, `rec.enemyProj` marks it for
  player-hit detection only). Catchable midair, returnable for normal
  impact damage — the foundation for future enemy projectile attacks.
  `updateEnemyProjectiles()` proximity-checks `propBodies` vs the player.
- **Thrower variant is dormant**: `v:'thrower'` spawns (hold at range,
  lob rocks on `attackCd×1.5`, slow strafe) went away with the barbarian
  guards; the code path remains for future ranged-human enemies.
- **Disarmable weapons**: `initBossAxe` generalized to
  `initEnemyWeapon(e, rig, opts)` — GORM's axe AND every zombie blade are
  detachable TK objects via `e.axe`/`updateAxes`/`axeReattach` (already
  generic). Zombie blade: 3 kg, seizeMass 15 (~Lv2). `buildEnemyRig`
  wraps the blade in `weaponGroup`; disarmed enemies measure melee reach
  from the chest (`e.axe.detached` → `_wp` = body+1.1), not the dropped
  weapon.
- **Wilds trail spawns**: mixed bug/spider/zombie spawns at z 250–352
  flanking the path to the camp — escalating pressure, plus 2 Combine
  riflemen overwatching the trail and 2 passive enforcers at the camp
  fire-pit (the faction's forward post).
- **Boss healthbar** (`#bossBar`, top-center): appears <30 m, hysteresis hides
  >35 m, hidden while dead/respawning.
- **Boss axe is a separate TK object** (`initBossAxe`): `userData.axe` meshes
  raycast before the boss's own hitboxes; `seizeMass 200` / `mass 50`; drops
  with corpse on kill; `axeReattach` on world reset.
- Enemy melee only lands if `e.weapon` world position is within
  `weaponReach` of the player's chest.
- **"Immovable" boss**: knockback channels all ×`enemyKbScale` (≈0.175);
  physical impacts momentum-scaled — pebbles do ~nothing, boulders stagger.
- **Airborne enemies crack against walls** (`enemyWallHit`): penetration
  resolve + into-wall velocity cancel + `(impact−6)×1.7` damage >6 m/s —
  houses are solid but NOT TK-able.
- **Enemies stand on platforms**: hut floor (`hutFloorAt`) and building
  block tops (`buildingBlockColliders`, ~0.55 m step) feed `groundY`;
  `enemyWorldPush` filters AABBs whose top is at foot level so they don't
  get shoved off their own footing.
- **TK-slow**: grabbing an enemy above `liftCap` sets `tkSlowT` (speed ×0.35).
- **Pinned**: `e.pinned` freezes AI mid-pose (damage still applies);
  cleared on grab/release/respawn/reset.

## JOTUN — the ice giant (`js/icegiant.js`)

- **Spawn**: `ENEMY_SPAWNS` entry `(-60,-1150)` — the foothills arena at
  the mountain-range foothills, facing the northern peaks. `ENEMY_KINDS.
  icegiant`: **60 000 hp**, speed 1.35, aggro 60 m, reach 16, weaponReach
  26, attack 45, mass 5000 (unseizable — grab drains energy + applies
  `tkSlowT`), 300 s respawn. `boss:true` → boss healthbar shows **JOTUN**
  (nearest-boss selection in ui.js; the dormant `boss` kind would show
  its own name if ever respawned; bar distance is measured feet-to-feet
  via `e.lift`).
- **Rig** (`buildIceGiantRig`): ~40 m (3.3× authored ~12 m) — glacier
  blue palette, pillar legs, massive chest, crystal crown, glowing cyan
  eyes + TK core (`group.userData.core`, pulses while channeling),
  icicle skirt, snow caps, crystal-fist weapon. Kinematic cannon body
  (half-extents 5.4/19.5/5.0, lift 20), standard enemy gait at 0.42×.
  TK selBox for him is `[13,41,13]` (targetDims kind-check).
- **TK powers** (all gated on `!pinned && !held`):
  - **Ice-bolt volley** — 3 arcing shards (30 m/s, 16 dmg) from the fist
    at 10–80 m, every ~5.5 s.
  - **TK hurl** — seizes nearest dynamic prop ≤90 kg within 26 m
    (skips KINEMATIC = held/pinned/ghost), 0.75 s channel where the prop
    visibly rides his fist (core pulses), then launches at the player's
    chest (26–48 m/s). Cooldown ~9–14 s.
  - **Ground slam** — `environmentShockwave` + terrain crater + debris
    when player within 9 m, ~11 s cooldown.
  - **Footfalls** — `audioLand` + camera shake under 55/25 m while moving.
- **TK aegis** — the shield. While ANY of the 3 spikes lives:
  - `e.iceAegis = true` → `damageEnemy()` returns early for ALL sources
    (props, TK, falls, slams — every path funnels through it).
  - Visual: 25 m icosahedron bubble (translucent fill + wireframe,
    slow rotate/pulse) centered on the giant.
  - Physical: static cannon `Sphere(25)` in PHYS_WORLD — thrown/dynamic
    props genuinely BOUNCE off it; TK-held props are analytically
    repelled at 0.92×R each frame (kinematic bodies can't be pushed by
    contacts).
- **Ice spikes** (`ICE_GIANT.spikes`): scalene triangle ~522 m
  perimeter on the mountainside — `(-140,-1190)` h≈69, `(40,-1230)`
  h≈109, `(-30,-1070)` h≈62 (30–80 m above the h=26 arena floor).
  Each: ~10 m crystal cluster + static cannon box + `STATIC_AABBS`
  entry (blocks player/enemies/arc). `spikeHp 700`; any prop/dynamic
  impact >5 m/s deals `min(500, impact×16)` — a fast boulder ≈2 hits.
  Shatter → 6–8 `ice` props burst out as TK ammo + `fxDebris`/`audioBreak`.
- **Shield break**: all 3 dead → toast + `environmentShockwave` at the
  giant + 150 XP; `iceAegisOn()` stays false → he takes damage. Spikes
  do NOT respawn with him — the aegis stays broken until `RESET WORLD`
  (`resetIce()` restores spike meshes/bodies/AABBs, clears bolts, frees
  channeled props). If spikes are still alive when he respawns, the
  aegis returns with him.
- **`ice` prop type**: shard (0.5×0.8×0.5, 2.5 kg, `dmg 8`), pool 160,
  arena cluster at foothills spawns them as ammo.
- Boss-bar edge cases handled: hurl channel released on boss death /
  `resetIce` / `respawnEnemy`; powers freeze while pinned or TK-held;
  bolts persist after his death (already thrown) but stop spawning.

## Buildings

- Buildings are weighted block structures, not HP bars. Static blocks have
  cannon bodies + AABBs in a 16 m spatial grid (`forEachCollisionBox`).
  Dynamic/held blocks have no AABB — `buildingBlockColliders()` exposes
  rotation-aware world boxes so the player collides with rubble, can stand
  on it, AND enemies can stand on pinned/dynamic tops.
- Impact/shockwave hits queue static→dynamic; support is rechecked bottom-up
  so lost support topples blocks; hard landings break into salvage/XP.
- **Damage accumulation**: every `hitBuildingBlock` impact >2 adds
  `impact × BUILDING_DMG_PER_HIT (1.1)` to `block.damage` — even below the
  dislodge threshold (`6 + mass×0.045`). At `dmgMax = 24 + mass×0.10`
  (~26 walls/glass, ~58 floor plates) the block SHATTERS via
  `breakBuildingBlock` (AABB/staticCount cleaned for static blocks first).
  Crack visual = per-instance tint darkening in 3 stages
  (`BUILDING_DAMAGE_TINT` 1.0/0.68/0.42; glass untinted, still accumulates).
  Damage persists through dynamic/held states — weakened blocks stay weak.
  'held' blocks still count as support and `buildingHeldCollide()` only
  resolves penetration. Support is BINARY — any block beneath with >0.4 m
  overlap on both axes within ~1 m props the block up (area-fraction
  thresholds collapse wide plates; see commit 3324559).
  `buildingRubbleRelease()` sets `rec.dirty` so releasing a carried block
  re-runs the scan — without it upper structure floats forever (eca35ff).
- Caps: `BUILDING_RUBBLE = {maxActive:320, perBuilding:120}`;
  `BUILDING_COLLAPSE = {maxActive:140, perBuilding:64, radius:170}`.
- Pickup: intact blocks via `buildingRaycast()`; rubble via `rubbleRaycast()`.
  `buildingGrab()` wakes sleeping rubble; carry speed scales with `block.mass`.
- Rubble cleanup `BUILDING_RUBBLE_TTL`: settled/sleeping blocks older than
  25 s and >60 m, or older than 120 s and >30 m; max 8/frame.
- Houses are NOT TK-able (meshes aren't targets); walls are physical for
  player, props, and thrown enemies.

## Player / movement

- HP 100, regen 12/s after 5 s; fall damage >15 m/s scaled by
  `PLAYER.fallDmgPer`, reduced **5% per TK level** (immune at Lv21+);
  debris/enemy/barrel damage unchanged.
- **TK hover** (Space×2 airborne, toggle): powered flight-lite — gravity
  suspended, velocity eases toward camera-space wish dir (W/S follow pitch:
  look up to climb, down to dive; A/D strafe flat). Top speed
  `hoverSpeedMax() = min(85, 13 + 2.8×(L-1))` m/s. Idle drifts down
  `HOVER_SINK -0.6` m/s. Costs literal self-carry drain
  `(TK.hoverDrainBase 2.2 + PLAYER.mass 80 × TK.drainPerMass 3.2 ×
  TK.hoverMassScale 1.0) × tkDrainMult() × hoverDrainMult()` where
  `hoverDrainMult() = 1/(1 + TK.hoverLevelK 1.7 × (L-1))` — strength-gated:
  **~0.1 s/bar at Lv1 → ~10 s/bar at Lv8 → ~75 s at Lv15**.
  `tk.lastUseT` refreshed → blocks regen while flying); empty energy,
  Space again, or touchdown ends it. Engage bleeds fall speed
  (`vel.y×0.35`, floor −6). FX: foot shimmer + speed motes + FOV widen to
  +9° speed-scaled.
- **Air control, 4 regimes**: grounded = normal accel; hover = powered
  ease toward wish (above); boosted air (hSpeed > 1.15×run speed) =
  velocity DIRECTION steers toward input preserving magnitude; normal air
  = accel 4.
- Speed shown in coords HUD (`SPD x.x m/s`, horizontal).
- Death overlay → REBOOT respawns at spawn, releases held objects + all pins,
  sends held enemies and any enemies within 25 m of respawn home, restores energy.

## UI

- HUD: crosshair/selection, TK+HP bars, coords+speed, power tag, resources,
  interact prompt, minimap, toast, help (H), mute (M), FPS counter (~4×/s),
  boss bar, hotbar.
- **Damage numbers** (`#dmgnums`): DOM overlay spawned only inside
  `damageEnemy()` — covers props/TK/falls/slams/walls/rider-landings;
  props/terrain/player never show numbers. Cap 40, rise+fade 0.85 s,
  ≥20 dmg renders larger/orange.
- Pause menu: RESTART WORLD (`resetCharacter()` → full restart: progress,
  world, intro-seen flag wiped, spawn at SPAWN, intro replays; gated behind a
  confirm dialog — `#confirmOverlay`) and RESET WORLD
  (`resetWorld()` → terrain, buildings, sites, nature, settlement, props,
  drones, enemies, lamps, camps, ice giants, shockwaves, inventory, pins).
  RESET WORLD keeps position, HP, energy, TK level, resources.

## Damage numbers cheat-sheet

| Source | Formula |
|---|---|
| Prop/block/drone impact | `typeDmg × (speed/20) × (tkPowerMult if TK-thrown)` |
| TK plow contact | `speed × mass × 0.35` (uncapped) |
| Held slam / fall / hut-rider landing | `(impact−8) × 1.8` uncapped, thresholds 9/8 m/s |
| Wall splat | `(impact−6) × 1.7` uncapped, threshold 6 m/s |
| Shockwave | knockback only, `2+5·fall` |

## Performance / streaming

- **Progressive building generation** — `BUILDINGS` no longer registers
  synchronously. `queueBuildingGeneration()` (env_buildings.js) sorts
  jobs nearest-first and `pumpBuildingQueue()` in main.js's animate()
  generates ~3 ms of buildings per frame (always >=1 so it can't stall),
  including while paused/cutscene. `pendingFootprints` holds AABBs for
  ungenerated buildings so `insideAnyBuilding` (props.js) still gates
  spawns until real colliders replace them. `resetBuildings` uses the
  same queue — RESET WORLD no longer hitches.
- **Enemy visual streaming** — enemy records, cannon bodies, and AI run
  at all distances, but the THREE rig hides past `ENEMY_STREAM_OUT`=195 m
  (hysteresis re-show at `ENEMY_STREAM_IN`=150 m) via `e.vis` in
  updateEnemies. Hidden enemies are excluded from `enemyHitMeshes()` and
  `hitMeshes()`, and `axeHitMeshes()` only includes them when visible or
  the axe is detached. Visual writes (mesh position/rotation/limb anim)
  are all guarded by `e.vis`; `killEnemy` reads `e.body.position` for FX
  since hidden meshes go stale. `respawnEnemy`/`resetEnemies` restore
  `mesh.visible` from `e.vis`.
- Earlier GPU pass (commit c98d1f8): SHELL_SEGS 128, 1024 PCF shadows,
  mesh.count caps on all pools, no foliage shadows.
- **Physics broadphase** — SAPBroadphase degraded to ~O(N²) in the dense
  city: ~2934 static building bodies cost ~40 ms per internal step even
  with zero dynamics (measured headless). Switched to GridBroadphase
  (340×3×340 over ±1760 m, ~10 m cells → ~9 ms buildings-only) and maxSubSteps
  3→2 so low-fps frames can't enter a substep death spiral. This cannon
  build never sets `body.shape` — initWorld wraps `PHYS_WORLD.addBody` to
  assign `shapes[0]` for single-shape bodies (GridBroadphase requirement).
- **Building collision groups** — static/held blocks use
  `CANNON_GROUP_BUILDING` (8) with mask `~8`, so the ~3k static blocks
  never generate static-vs-static pairs; dynamic rubble and held blocks
  flip to group 1 / mask -1 on activation so they still collide with
  everything (env_buildings.js state transitions + tk.js release paths).
- **Frame profiler** — `?prof` URL flag appends per-system ms/frame to
  the FPS tag (TK_PROF in main.js, rendered in ui.js).
- **Aim raycast** — updateTarget runs at ~30 Hz (every other frame);
  building instanced meshes (incl. concrete) are raycast for precise
  per-block picks, coarse AABB fallbacks only when no precise hit lands.

## Known limitations / unfinished

- Quests: the legacy "Protect the Town" quest is retired — the greeter
  is story dialogue now. The main arc lives in `js/story.js` — the
  Combine recruitment/defection storyline under the "Safety Enforcer"
  premise (the Combine was founded to hunt TK users; the hunted are
  "the List"). 3 chapters: THE ENGAGEMENT → THE WORK → THE LIST,
  single-run 0–100 (ascension is replayability only, story resets per
  cycle). The handler NPC waits at `(214,408)` on the trail between
  village and camp; E-talk runs dialog scripts, kill/reach stages
  auto-advance, contracts pay gold. **Rebels** (`rebel` melee lead
  pipe / `rebel_rifle` scavenged gun, `faction:'rebel'`) are the
  hunted TK users — hostile from spawn, civilian-masked reskins of
  the cop/rifleman rigs, persistent corpses; story kill packs spawn
  them tagged `rebel`. The greeter **Ellis** (`greeterTalk`) and the
  handler's talk-stage scripts both run as `npcConvo` conversations —
  beats advance via CONTINUE button, line-click, or E/Space/Enter;
  choice beats show ≤2 option buttons (`onPick` splices response beats);
  Ellis's scenes are chapter/flag-aware (grievance → conflicted →
  frightened → post-arc);
  flags `gLean`/`gDefend`/`gKeptQuiet`/`gHeardBounty`/`gGaveIntel`/
  `gIntelSeen` persist in `prog.story.flags`. Telling him about the
  bounty once reveals the rebel camp intel + marker. Story state
  persists in `prog.story` and resets per ascension cycle
  (`s.cycle = prog.ascensions`). Combine enemies
  (`faction:'combine'` — `enforcer`, `cop`, `rifleman` kinds) never aggro until
  harmed — `damageEnemy` → `provokeCombine` alerts the squad within
  24 m. Armed units (`stats.gun` in ENEMY_KINDS) hold mid-range and fire
  tracer bolts (`gunShot`/`updateShots` — terrain/wall/player hit, no TK
  target) instead of closing to melee; their weapons ride the generic
  `initEnemyWeapon` 'axe' TK path so a pistol/rifle/pipe can be seized
  mid-fight (disarmed = fists only). `stats.armor` is a flat damage
  reduction in `damageEnemy`. City patrols: 3 cops + 1 rifleman near
  (-520,-330); 2 riflemen overwatch the wilds trail; all passive.
  Gold lives on `prog.gold`
  (persisted in `psion_tk_v1`, wiped by `resetProgress`/RESTART WORLD),
  shown as `GOLD n` first in the resource tag; `spendGold(n)` is the
  shop-currency hook for vendors.
- **First shop live** (`js/shop.js`): after the blacksmith's bubble line
  finishes, `pendingDialog` opens `#npcDialog` — pointer unlocks,
  `uiModalOpen` suppresses the pause overlay, TRADE swaps to the wares
  view. LEAVE/CLOSE/backdrop/Esc relock the pointer. The same panel
  hosts `npcConvo` story conversations (beats auto-advance; LEAVE/Esc
  abandons without firing `onDone`). Chat bubbles
  word-wrap + auto-shrink into a 440×140 canvas (was single-line
  360×92 — long lines clipped).
- **Blacksmith stock = throwing knives** (`SHOP_STOCK`): wood 2g/0.3 kg/
  8 dmg/23 m/s, stone 4g/0.5 kg/13 dmg/26 m/s, iron 7g/0.8 kg/20 dmg/
  29 m/s — all faster than the 17 m/s rock toss. New `PROP_TYPES`
  `knife_*` entries carry `throwSpeed` + `stackMax: 10`; `addToInventory`
  caps stacks and returns success, `inventoryHasRoom` gates purchases.
  Thrown knives are re-collectable via E (`INV_TYPES`). Blade damage
  flows through the normal `PROP_TYPES.dmg × impact/20 × tkPowerMult`
  path since `invThrow` marks `__tkThrowT`.
- **Self-hit fix**: props marked `__tkThrowT` get a 0.45 s grace in the
  player debris-bonk check (player.js), and `invThrow` nudges the
  release point 0.45 m along the throw line + 0.18 up — aiming steeply
  down no longer bonks your own capsule and flips the throw backwards.
- **Skill tree** (`js/skills.js`): the player starts with only Grab;
  Shove/Pin/Pull/Hurl/Hover are tree nodes bought with skill points
  (`prog.points`, persisted; +1 per TK level-up, +1 per boss kill via
  `killEnemy`'s `e.boss` branch — JOTUN pays; the dormant `boss` kind
  would too). Layout:
  Grab core → Shove above (1pt) → Hurl above Shove (2pt) → Guided
  Hurl above Hurl (3pt, req hurl) + Pull beside Shove (2pt, minLevel 5);
  Pin right of Grab (2pt, minLevel 4); Hover below Grab (3pt, minLevel 8).
  Guided Hurl: RMB-while-holding defers the throw — release <0.3s is a
  normal hurl, hold past GUIDE_HOLD_T fires a homing launch;
  updateGuided steers the body toward the live aim point (tracked target
  or 45m view-ray point) at constant speed, turn ~3.4/sqrt(mass), while
  RMB held, max GUIDE_MAX_T=3.2s. `minLevel` gates nodes even with points
  banked (`skillLevelMet`, popup shows REQUIRES TK LEVEL n). All power
  entry points gate on `skillUnlocked(id)` → `denySkill` toast.
  Pre-skill saves migrate: missing `points`+`skills` keys grants
  `points = level` once. TAB opens `#tabMenu` — a manila-folder tab
  bar (NOT the ESC pause path): INVENTORY is the landing view, SKILLS
  only renders when its tab is clicked; views replace each other in
  one panel, unspent points badge the SKILLS tab. Exits pointer lock
  (sim pauses), `uiModalOpen` suppresses PAUSED; Tab toggles,
  Esc/backdrop/CLOSE relock. The SKILLS view is a 1600×1000 pannable
  world — blank state-colored squares joined by curved SVG edges;
  hover pops a tooltip card, click unlocks. Drag pans (6px threshold,
  post-drag clicks swallowed), wheel zooms 0.45–2.4× toward cursor,
  first open centers on Grab, pan clamps to 90px margin. INVENTORY
  shows the 5 hotbar slots + stat sidebar (level/xp, points, gold,
  lift cap, energy, hover speed, force range, hp). HUD `powerTag`
  appends `PTS n` when banked.
- Building interiors are still solid; doors/gates/windows/caches are dressing.
- Inventory items are type+scale+mass records — the exact collected instance
  isn't preserved.
- Barbarians inside a hut can't be TK-targeted through walls (hut mesh wins
  the raycast); they CAN be damaged by slams/impacts while riding.
- Hut rider glue ignores hut tilt (rideY is body-relative) — extreme tumbles
  may clip occupants through thatch briefly.
- Pinned huts lock their doors — enemies inside mill at the doorway until
  unpin; a pinned hut dropped from a carry (pinHeldObject) keeps doors shut
  the same way.
- Deep water blocks horizontal entry only while low (`pos.y ≤ WATER_Y+0.9`)
  — hovers/falls can cross lakes above the surface, and `inDeepWater` lets
  you swim back out if you drop in (prevents soft-lock on the lakebed).
- Hover top speed ~85 m/s cap moves ~1.4 m/frame — thin collision boxes
  can theoretically be skipped between frames; substep movement if noticed.
- Far shell doesn’t live-update late terrain craters; some static objects can
  float over fresh dents until rebuilt/settled.
- Props/enemies/nature despawn or stream by distance; no world-state save.
- Desktop pointer-lock only; untested on weak iGPUs.

## City district (modern downtown, spawn area)

- 30 destructible `style:'city'` towers in `BUILDINGS` (config.js) on a real
  street grid: x=200 arterial (z 360–664) + z=500 cross street (x 95–305).
  Rows at z420/440/470 (north) and z524/556/580 (south); non-corridor
  x-gaps tightened to ~5 m (`tighten_rows.js` — widen w, keep corridor
  gaps at the arterial untouched), giving continuous street walls.
  `rear:true` infill skips curb spurs. Village/blacksmith/inn/house NPCs
  are gone — `HOUSES = []` cleanly disables settlement.js house code.
- `buildingSpecs()` city branch (world.js): massing bands that step in
  (2–3 bands, upper floors inset ~1–4 m), terrace slabs at setbacks, taller
  ground-floor lobby with darker tint, spandrel bands + glass curtain walls
  (piers every 3rd bay), corner columns, balconies on street-axis faces,
  entrance canopy on columns, parapet + penthouse bulkhead + roof dressing
  (tank/AC/antenna). Wall runs stop at column inner faces so glass never
  intersects pillars. Every piece is a TK-able destructible block.
- `settlement.js buildPath()`: footprint-checked driveway spurs (nearest
  street only if the segment clears other buildings — `spurHits()`),
  sidewalk strips flanking real roads, curb planters, ~10 streetlamps.
- `HOUSE_PADS` (noise.js) now includes city towers — per-footprint terrain
  pads keep bases flush; without them towers clip into slopes.
- Pools (env_buildings.js): buildingStone 2200 / buildingRust 96 /
  buildingConcrete 3200 / buildingGlass 1400. Per-instance facade tint via
  `setColorAt` (warm/cool/neutral per building).
- **PolyHaven PBR pass**: `assets/textures/<id>/` holds CC0 1k jpg sets
  (diff/nor_gl/rough): concrete_wall_008, stone_wall_04, rusty_metal_02,
  concrete_pavement, asphalt_02. `phTexture()`/`phSurfMat()` in world.js;
  building pools use real PBR. Roads/sidewalks NOT textured (vertex-color
  gradient system multiplies the terrain grain). Glass stays clean.
- Known visual limit: instanced unit-box UVs stretch the texture per face —
  large walls look softer than piers. Triplanar/per-instance UV would fix.
- **Headless tooling** (dev deps, `node shot.js`/`probe.js`): Playwright +
  http-server on :8123. shot.js = screenshot + console errors; probe.js =
  live scene metrics. "1 FPS" headless is SwiftShader, not real perf.
- City spec audits are done in-page: `buildingSpecs(rec.def)` + a replica
  of the `updateBuildingSupport` predicate catches unsupported blocks
  (antenna/thin-piece and setback-floor traps). Terrain pads + support
  rules: features need ≥0.4 m overlap beneath; blocks with minY ≤0.9 are
  ground-exempt; held blocks count as support.

## Conventions / gotchas

- Keep `heightAt()` pure/deterministic; terrain edits must go through
  `addTerrainCrater()` + `deformTerrainChunks()`.
- Dynamic building blocks have no static AABB — use `rubbleRaycast()` for TK.
- Nature bodies join `PHYS_WORLD` only when disturbed (`bodyAdded` flag);
  parked records are resolved manually via `natureColliders()` (player), the
  `_natureGrid` spatial grid (dynamics/kinematics), and `heldPlowCollide`.
- Collision model (cannon only resolves pairs containing a dynamic body):
  - Dynamic↔dynamic (props, rubble, loose nature, stunned drones, huts vs
    props): cannon.
  - Kinematic enemies + hover drones: `kinematicCollide()` analytically resolves
    them vs static grid blocks, dynamic/held rubble (`buildingBlockColliders`),
    parked nature (grid), props, each other, and the player — culled to 120 m.
  - Parked nature vs dynamics: `dynamicVsParkedNature()`.
  - TK-held blocks: `buildingHeldCollide()` + `heldPropCollide()` +
    `heldPlowCollide()`.
  - Hut walls/floor/door: `hutResolveActor`/`hutFloorAt`/`hutContainsFeet` in
    camp.js — called for enemies (updateCamps) and player (resolveStatics).
- Perf: `markInstanceRange()` + `flushInstanceUpdates()` (world.js) upload only
  dirty slot spans; keep `setMatrixAt` callers routed through it. Do NOT put
  thousands of static bodies in `PHYS_WORLD` — that dropped FPS to ~5.
  Detail trees cost ~46 instances each — forest capped at ~65.
- Held/pinned flags matter — clear on release/death/respawn/reset:
  `e.held`, `e.pinned`, `e.ridingHut`, `e.tkSlowT`, `block.state='held'`,
  `rec.state='held'` (nature), `inv.heldProp`, `ax.detached`, `tk.holds`,
  `body.__tkThrowT` (2.5 s damage-mastery window).
- Cannon body tags: `__prop`, `__enemy`, `__drone`, `__buildingBlock` —
  used by damage/knockback/push code; hut bodies are group 8 (enemies exempt
  via mask ~8).
- `updateTarget()` clears `selBox`/`tk.target` at the start of every frame;
  keep that or stale targets can stick.
- Cannon kinematic bodies are velocity-driven; enemy/building release must
  restore the correct body type and AI flags.
- Inventory held prop uses `collisionFilterMask = 0` (ghost in hand) — restore
  `rec.__mask` on throw/clear or it can never collide again.
- Classic scripts share globals; `typeof fn === 'function'` guards are used for
  cross-module optional calls. Top-level `const`/`let` are also visible across
  files.
- Brace-balance matters: a stray `}` in tk.js once killed the whole file
  (`Illegal continue`) and every TK function went undefined — check the
  browser console first when the title screen won't start.
- **lib/cannon.js is patched** — `Broadphase.makePairsUnique` was rewritten
  (commit 17c539a): the stock pop-loop leaked stale keys and pushed
  undefined pairs under GridBroadphase's duplicate-per-bin output,
  crashing `Narrowphase.getContacts` on the first step (freeze after
  JACK IN). If the lib is ever upgraded, re-apply this fix.
- **Physics perf root cause (commit e2c6ccb):** the ~90ms `physics`
  reading was NOT broadphase/narrowphase/solver (~10ms combined).
  `World.collisionMatrixTick` reset cannon's ArrayCollisionMatrix —
  an n(n-1)/2 array (~5.4M entries at ~3.3k bodies) — twice per frame.
  Both matrices are now ObjectCollisionMatrix (hash map of real
  contacts only). Result: ~60fps within seconds of load.
- **?prof instrumentation stays** (inert without the flag): per-system
  ms in the FPS tag plus cannon's internalStep breakdown
  (`bp/np/sol/pairs`) and mean awake-dynamic count. Enable
  `World.doProfiling` via `PHYS_WORLD.doProfiling = true` in main.js
  when TK_PROF is set — do NOT reference TK_PROF inside initWorld
  (it runs before the const declaration → TDZ crash).
- **lib/cannon.js patches to preserve on upgrade:**
  `Broadphase.makePairsUnique` rewrite (17c539a) and
  `profile.broadphasePairs` counter (eeb9508).
- **Shell-edit hazard:** perl `s///` with `$1` inside bash double
  quotes expands to empty — ate `new CANNON.World()` and the
  `const TK_PROF` line (8cec048, 94764d9). Use single quotes or
  the edit tool for capture-group replacements.
- **GLB hover fix (commit 48e01b1):** Grab3D soldier exports store mesh
  geometry in metres but bones in centimetres under a 0.01 armature.
  charGLBSpawn sized root scale from the geometry box alone (~0.018m)
  → ~105x scale → skinned verts rendered ~170m up as a "running in
  place" figure near the horizon. Fix: bounding box now also expands
  by skeleton bone world positions; skinned meshes get
  frustumCulled=false. Applies to ALL charGLBSpawn callers (enemies,
  civilians, intro peds).
- **mh walk posture fix (commits a630c24, 77b33cb):** mh_* walk clips
  bake in a ~20° forward hunch and arms carried 40-60° out with ~90°
  elbow bends. `charGLBSpineFix` was generalized to `charGLBWalkFix`
  (characters.js): after mixer.update, gated to walk/run/sneak/crawl
  clips, it counter-pitches spine_01 about the character's right axis
  (-0.36 rad), adducts upperarm_l/r about the forward axis (+X local
  = character's LEFT, verified via bone positions), and extends
  lowerarm_l/r about the mediolateral axis. Bone names are mh-rig
  specific (spine_01, upperarm_l, lowerarm_l) so Grab3D rigs no-op.
  Measured: lean 19°→8°, abduction 42°→<8°, elbow 87°→~35°, swing
  preserved. Call sites: settlement.js strollers, intro.js peds,
  enemies.js (future-proof no-op). Probe: armcheck.js.
- **mh walk arm fix, round 2 (commit f50bfc9):** the 'walk' clip's arm
  data is broken beyond abduction — both upper arms ~35° abducted AND
  pitched oppositely (L ~24° fwd, R ~37° back) with ~90° elbows.
  charGLBWalkFix adds per-side sagittal depitch (_UARM_PITCH_L/R about
  the mediolateral axis) plus a leg-synced counter-swing driven by
  thigh_l/calf_l bone world positions (NOTE: mh leg bones are
  thigh_*/calf_*, NOT upperleg_*/lowerleg_* — first attempt silently
  no-oped). Swing+depitch gated to cn === 'walk' exactly so the 'run'
  clip's good arm anim is untouched. Tuning constants live at the top
  of charGLBWalkFix. Probe: armcheck.js (clip-screen + fixedWalk
  sweep), armwalk.js (live walkers, no manual anim).
- **Surveillance drones + wanted system (Phase 2, js/sentries.js):**
  3 Combine patrol craft fly road routes (SENTRIES in config.js —
  arterial/cross-street loop, wilds run, west approach to rebel camp).
  KINEMATIC bodies moved by velocity ONLY — never manual position
  integration (double-moves). They climb over building AABBs via
  forEachCollisionBox lookahead, same as survey motes. Perception:
  scan ticks every SENTRY.scanDt, radius SENTRY.scanRange, 3D
  segment-vs-AABB losBlocked(). Targets: player ONLY when wantedLevel>0
  (clean players ignored), rebels always. Track states
  patrol→track→cool; sustained sighting reports: sentryCrime() heat,
  'SPOTTED — position transmitted' toast, red radarBlip. Rebel marks
  drop orange blips (addRadarBlip dedupes by proximity+color).
  WANTED/heat: provokeCombine +WANTED.crimeHeat, combine killEnemy
  +WANTED.killHeat; decays WANTED.decayNear/Far by distToRoad()
  (point-to-segment over SETTLEMENT.paths). wantedLevel 1-3 =
  1+floor(heat/35). Level≥2 + heat≥responseHeat spawns 'response'-
  tagged cop/rifleman (enforcer at lvl3) pairs at nearestRoadPoint,
  provoked, noRespawn, capped by responseMax/cooldown.
  HUD: #alertTag (pips + WANTED + ◉ SPOTTED pulse) driven from
  uiUpdate via wantedLevel()/sentrySpotted(). Minimap: radarBlips
  rendered inside drawMinimap's clipped+panned transform.
  resetSentries wired into resetWorld. NOT TK-able/damageable by
  design. Probe: sentrycheck.js, sentrydbg.js, dcheck.js.
  GOTCHA: headless probes run ~1-5fps; PHYS_WORLD.time advances at
  ~6% real-time (dt clamp 0.05) — "frozen" kinematics in probes are
  probe-slowness, not bugs.
- **Kenney car GLBs (assets/vehicles/, js/vehicles.js):** parked cars +
  delivery truck now spawn from the CC0 Kenney Car Kit (9 models:
  sedan/sedan-sports/hatchback-sports/suv/suv-luxury/van/taxi/
  delivery + shared Textures/colormap.png — GLBs reference it
  externally, keep the Textures/ dir beside them). carGLBSpawn
  normalizes per spawn: X→1.85 m, Z→4.4 m, Y untouched; wheel nodes
  counter-scaled so they stay circular (models are half-length with
  realistic wheels). Front is local +Z. Cars picked deterministically
  by position via carPick(); primitive box sedans/truck remain as
  buildParkedCarPrim/buildDeliveryTruckPrim fallbacks while GLBs
  download — carRequestUpgrade + vehiclesUpdate (called in
  updateSettlement) swap them in. preloadVehicles warms all 9 at
  script eval (~1.7 MB). GOTCHA: ground/center offset lives on the
  INNER root, not the wrap — callers overwrite wrap.position.
  CONTINUE: car direction is ongoing — possible next steps: per-car
  paint recolor (UV remap to colormap swatches), Combine police car,
  drivable vehicles, wreck variants, more models (firetruck etc.).

## verify harnesses + marker audit (this commit)

New headless regression suites, auto-discovered by check.js's verify_*.js
glob (zero wiring needed): verify_assets.js (every CHAR_GLB/CHAR_KIND/
CAR_GLB path exists on disk + valid GLB magic + key references resolve —
covers the 'enforcer' silent-null bug class), verify_enemies.js (spawn
types in ENEMY_KINDS, kind stats/faction/armor/gun sanity, CHAR_KIND
coverage for spawned kinds, sentry response kinds valid),
verify_sentries.js (SENTRY/WANTED config, heat decay math near/far from
roads, wantedLevel thresholds, response dispatch spawn+cap+cooldown,
SPOTTED reporting requires wantedLevel>0 — clean players are ignored,
rebel marking drops orange blip without heat). GOTCHA learned:
updateSentries skips the player branch entirely when wantedLevel()===0,
so sighting tests must sentryCrime() first.

Marker audit: removed duplicated banner in env_kinematic.js, updated
stale townsfolk-rigs header in settlement.js (primitives are now
invisible rig carriers under GLB bodies), clarified story.js quest
helpers marker, added missing section markers to drones.js,
vehicles.js, shop.js. main.js/inventory.js/noise.js left bare — small
and cohesive, FILE MAP covers them.

## city expansion: compound bodies + procedural east wing (this commit)

BIG ARCHITECTURE CHANGE — buildings no longer put a cannon body per
block in the world. beginBuildingRecord creates ONE compound static
body per building (~106 total for the whole city vs ~18k before);
makeBuildingBlock adds each block's Box as a compound shape (spec-local
offset, compound yaw == block yaw so transforms match exactly) and
keeps the per-block CANNON.Body UNADDED (block.bodyInWorld=false).
First touch — hitBuildingBlock break, buildingGrab, activateBuildingBlock
collapse, killBuildingBlock — calls blockLeavingStatic (drops that
block's compound shape) + blockPhysicsReady (adds the real body);
ensureBuildingMaterialized queues the record and updateBuildings adds
~24 bodies/frame until done, then removes the compound. Compound hits
resolve back to blocks via buildingBlockFromContact (contact.ri/rj are
body-local pivots -> world point -> buildingBlockAtPoint over static
aabbs); props.js/env_nature.js collide handlers route through it,
enemies.js treats __compoundRec as a building hit. resetBuildings also
cleans half-generated pendingBuildings recs (compound + slots).
Cannon API note: this lib has computeAABB()+aabbNeedsUpdate, NOT
updateAABB(). verify_buildings.js covers all of it (29 checks).

PART A — city expansion: CITY_FILL_DISTRICTS in config.js generates
jittered-grid filler 'city' buildings (53 east-wing towers/mid-rises,
x405-635 z412-672) + eastwing rect clearing in CLEARINGS. Pool caps
bumped: brick 16384, concrete 12288, glass 6144, stone 4096 — total
city is now 106 buildings / 17,992 blocks. KNOWN COST: ~18k unadded
CANNON.Body objects still allocated at generation (~25MB, spread over
frames by pumpBuildingQueue). NEXT-LEVEL OPTIMIZATION if needed: store
spec transforms on the block and lazy-create bodies only on
materialization — bigger refactor, every block.body read needs audit.

## polish pass + animation retargeting (sessions through 96d8d16)

DONE:
- postfx.js: custom bloom+vignette+grade pipeline (r149 has no
  examples/js). Composite uniforms at bottom of initPostFX:
  bloomAmt .38, exposureAmt .88, satAmt 1.0, vignetteAmt .24.
  MSAA on sceneRT is 2x. Per-pass prof keys pxScene/pxBright/pxBlur/
  pxComp appear in ?prof tag.
- enemies.js: morale/rout + blast suppression (fa8f985); provoked
  timestamps + ~8s stand-down when wanted/alert cold (2c9f0b6);
  god mode [G] -> player.god no-ops damagePlayer.
- Real GLB clips: tools/retarget_char.py (Blender 4.5 headless at
  C:\Users\meibolreyes\Vibecode\tools\blender-4.5.9-windows-x64\
  blender.exe) retargets mh_3366 mocap onto the 3 Grab3D soldier
  rigs -> idle(rifle_aim_idle)/rifle_fire/hit_reaction/death baked
  into soldier_camo/scifi_soldier/rogue_hooded.glb. CHAR_CLIP_ALIAS
  now only maps attack->walk. charGLBAimPose only runs while
  locomoting (walk/run) so it doesn't double-bend real clips.
- charGLBAttachWeapon seats weapons at measured palm-center offsets
  (_PALM_OFFSETS, from GLB skin-weight centroids); Grab3D bone names
  are MIRRORED — 'LeftHand' is the anatomical right/weapon hand.
- charGLBSupportArm: two-bone IK + CCD puts the support hand on the
  gun when in reach; auto-disengages when the weapon is carried out
  of reach (walking) so the arm doesn't stretch.
- Perf: settlement statics merged (dc ~2870->~970); trees halved;
  fpsTag selectable, 1s refresh, sticky HITCH line (>80ms frames).

OPEN / NEXT:
- FREEZE INVESTIGATION: user sees ~26-30fps then periodic freeze,
  "render hits 3000". Steady state measured healthy: 59fps,
  pxScene:16ms, dc:1085, tri:4.95M — GPU-bound scene pass. The spike
  is periodic; HITCH line will name the system. Suspects: chunk
  streaming (world), shader compile batch, GC.
- Next perf lever if needed: merge each car GLB (~150 draw calls).
- Freesound ambient audio: needs user's freesound.org account+API
  key, then wire loops into audio.js.
- Blender is installed; retarget_char.py can bake more clips
  (rifle_reload, strafe_*, pistol_idle) by editing SPECS.
- Untracked scratch probes at repo root (aimdebug.js, armcheck.js,
  griprobe.js is committed, ikprobe.js committed, etc.) — cleanup
  candidates.

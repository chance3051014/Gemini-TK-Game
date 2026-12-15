# PSION — telekinetic sandbox

A first-person 3D sandbox built with Three.js + cannon.js. No build step,
no dependencies to install — the libraries are vendored in `lib/`.

## Run it

**Option A — just open it:** double-click `index.html`. Everything is
classic scripts, so it works straight from the file system.

**Option B — local server (recommended):**

```
node serve.js
```

then open http://localhost:8137

(If you don't have Node installed, Option A works fine.)

## Controls

| Input | Action |
|---|---|
| WASD / arrows | move |
| Mouse | look |
| Shift | sprint |
| Space | jump |
| **LMB** | seize object — release to throw |
| **RMB** (while holding) | yeet — 1.9× throw |
| **RMB** (tap) | telekinetic shockwave — radial knockback / self-launch when aimed underfoot |
| Scroll wheel | hold distance |
| **E** | use cache / gate / service switch |
| H | toggle help | 
| M | mute |

## What's in the world

- **~10.2 km² terrain** (3200×3200 m) — rolling hills, a mountain range
  to the north, highlands to the south, lakes at sea level
- **Chunked streaming** — terrain/detail/props load around you, a
  low-detail ring + far shell hides pop-in
- **Telekinesis** — gaze-target (crosshair ring), energy meter,
  mass-based hold speed, springy carry, throw/hurl
- **TK Mastery (progression)** — Resonance XP from holding/throwing/
  shoving/breaking. Levels raise mass ceiling (`liftCap()`), hold
  speed (`tkPowerMult()`) and efficiency (`tkDrainMult()`).
  One-time milestone toasts at Lv 2/4/7/10/15/22. Saved to
  localStorage (`psion_tk_v1`). See `js/progression.js`.
- **Start in the ruined city** — spawn is the city clearing at (-520,-330), facing the buildings
- **Props**: crates (breakable), planks, barrels (explode!), boulders,
  concrete blocks, stone pillars — all real rigid bodies
- **Interactable nature** — trees can be uprooted/replanted or felled,
  rocks can be shoved and broken for stone, bushes break for fiber;
  permanent clusters guarantee toys at every POI
- **POI sites** — blast gates with sliding panels + switches, breakable
  windows, service-light switches, and caches that restore TK energy
- **Salvage resources** — wood / stone / fiber / tech counters in the HUD
- **TK shockwaves** — RMB emits an expanding knockback wave; aimed underfoot it launches you
- **Destructible buildings** — buildings are individual weighted blocks; hard hits/shockwaves pop panels loose, unsupported sections topple and break apart, with awake-rubble caps (`BUILDING_RUBBLE`) keeping collapses smooth
- **Survey motes** — neutral drones that flee you; grab them, throw
  them, watch them tumble and recover. Moving target practice.
- Juices: particles, camera shake, synth SFX, minimap, fall/crush damage

## Architecture (for extending it)

```
js/config.js   all tuning constants — world size, TK feel, prop stats
js/noise.js    seeded RNG + value noise; heightAt(x,z) is THE ground truth
js/world.js    renderer/scene/lights, terrain chunks + LOD, instanced
               decor, buildings + colliders, minimap prerender
js/props.js    instanced prop pools + cannon bodies, break/explode,
               terrain grounding, water buoyancy
js/environment.js  TK-aware nature pools (trees/rocks/bushes), rubble-capped
               destructible buildings (spatial-grid colliders), gates,
               windows, switches, caches, salvage resources, E-key use
js/drones.js   survey mote AI (hover/flee/stun/held/dead/respawn)
js/player.js   FP controller, collisions (terrain/AABB/trees/props),
               HP, camera bob & shake
js/tk.js       targeting raycast + LOS, grab/hold/throw, energy, beam FX
js/progression.js  TK mastery: XP, levels, lift cap, milestones, save
js/fx.js       particle pools + burst helpers
js/audio.js    WebAudio synth SFX
js/ui.js       HUD, overlays, bars, minimap draw
js/main.js     init order + game loop
```

### Hooks for your plotline

- `player.pos` — player feet position; `camera` — view
- `prog.level`, `prog.xp`, `liftCap()`, `awardTkXp(n)` — progression state & API
- `propBodies` — every live prop record `{type, body, rec…}`
- `natureRecords` — pooled tree/rock/bush records `{kind, body, state…}`
- `envResources` — `{wood, stone, fiber, tech}` salvage counters
- `drones` — drone records `{mode, hp, body, home…}`
- `damagePlayer(dmg, src)`, `shakeCamera(n)`, `fx*(...)` — game feel APIs
- `heightAt(x,z)` — terrain height anywhere (AI, spawns, placement)
- `forEachCollisionBox(minX,maxX,minZ,maxZ,fn)` — spatial-grid collision queries (buildings + gates)

## Known v1 limitations

- No save system, no enemies/quests yet (by design — your plot goes here)
- Nature objects stream with chunks; thrown trees/rocks despawn if their
  chunk unloads while far away.
- Building interiors are still solid boxes — gates/windows/switches are
  interactive dressing, not walkable interiors.
- Props despawn if you throw them beyond ~500 m of you
- Can't swim — deep water blocks movement (floating barrels await at shore)
- Desktop only (pointer lock required)

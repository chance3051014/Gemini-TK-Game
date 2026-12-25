# PSION — Project State

> Concise living snapshot of the live codebase. See [`DESIGN.md`](DESIGN.md) for creative direction and invariants.

## Stack & Run
- **Runtime**: Zero-build vanilla JS via classic `<script>` tags in `index.html` (cache-busted with `?v=N`).
- **Libs**: Three.js r149 (`lib/three.min.js`), Cannon.js 0.6.2 (`lib/cannon.js`), GLTF/FBX loaders in `lib/`.
- **Serve**: `node serve.js` (or `PLAY.bat`) → `http://localhost:3000` (`PORT` env var supported).
- **Verify**: `node check.js` (syntax-checks all 53 `js/*.js` files + runs 36 `verify_*.js` harnesses); `node verify_scripts.js` checks `index.html` load parity; Playwright helpers (`shot.js`, `visual.js`, `probe.js`, `audit_probe.js`/`audit.js`).

## Module Map (`js/` — 53 files)
- **Core / Loop**: `config.js` (tuning, `SOUTH_SHIFT_Z = 350`, `SPAWN`, `TK_FEEL`, `TK_UPGRADES`), `noise.js` (`heightAt`), `main.js`.
- **World / Bands / City**: `south_river.js` (river/lake/bridge + 4-band spine), `south_town.js`, `band_fill.js` (Band 1–3 road closures, lot pads, low-rise filler), `band_foliage.js` (contextual 4-tint batched foliage), `east_forest.js` (expanded NE woods + hat/Mentor arc), `tk_progression_world.js`, `master_planner.js`, `master_planner_builder.js`, `world.js`, `brutalist_buildings.js`, `settlement.js`, `world_dressing.js`, `material_pipeline.js`, `lighting.js`, `postfx.js`.
- **Destruction / Props / Nature**: `destruction_tiers.js` (3-tier destruction, support collapse, breakable trees, off-screen repair), `structural_assemblies.js`, `voronoi_fracture.js`, `env_buildings.js`, `env_nature.js`, `env_sites.js`, `env_forces.js`, `env_kinematic.js`, `environment.js`, `props.js`, `phprops.js`, `camp.js`.
- **AI / Stealth / Occupation**: `characters.js`, `enemies.js`, `drones.js`, `vehicles.js`, `sentries.js` (dual-LOS + sound rings), `occupation.js`, `icegiant.js`.
- **Player / TK / Traversal / RPG**: `player.js` (FP controller, roof-standing, 3 s HP regen, hands/weapons), `tk.js` (grab/shove/pin/pull/tether, Slots `[1]`–`[3]`), `traversal.js` (double-tap Ground Dash + Dash/Hover stealth sound cues), `mass_pin.js` (Slot `[4]` Wide-Range Freeze / Mass Pin), `inventory.js`, `progression.js`, `skills.js`, `shop.js`.
- **Story / Audio / UI**: `intro.js` (Dan bridge walk), `north_liaison.js` (Band 3 intake office + recruiter), `ellis.js` (Band 1 diner local), `story.js`, `audio.js`, `ui.js`, `fx.js`, `dmgnums.js`.

## Completed & Verified Systems
- **4-Band World (`z = 210..696`) & Anchored City (`z <= 210`)**:
  - River/lake/bridge (`z = 696..750`), spawn `{ x: 0, z: 680 }`, and `+350 m` shifted 4-band transition up to anchored brutalist city grid (`z <= 210`).
  - `band_fill.js` closes Band 1–3 dead-end ladder roads with perimeter connectors/turnarounds and fills blank grass interiors with asphalt/concrete/gravel/park pads plus instanced low-rise filler.
  - `band_foliage.js` adds contextual 4-tint Pacific NW foliage (pine/olive/sage/amber) in 5 batched `InstancedMesh` calls with zero eager Cannon bodies.
  - Road-to-dirt seam at east Main Street (`x = 149..156.5`) strictly Y-separated to eliminate z-fighting.
- **Destruction, Physics & Repair**:
  - 3-tier system (`prop` / `destructible` / `story_protected`): intact story shells allow surface damage, glass/sign breaks, dust, and panic.
  - Load-bearing support collapse, explosive gas pumps, breakable trees (hat tree protected), lazy Cannon body allocation, capped rubble ring buffers, momentum crush damage, and throttled off-screen repair (`>= 145 m` away, `>= 120 s` elapsed).
- **Stealth Pass 1 + Escalation / Enemy Tactics**:
  - Dual-LOS detection (`?` investigate vs. `!` pursuit), crouch `[C]` scaling, shatterable lamp bulbs, and `fxSoundRing` noise propagation across Gravel, Dash, Hover, and Mass Pin.
  - Light Band 2/3 cruiser patrols (`occupation.js` / `vehicles.js`) plus enemy/drone/sentry tactical escalation.
- **Full 4-Slot TK Hotbar (`[1]`–`[4]`) + `[5]` Pickups**:
  - **`[1]` Gravel Pouch (Lv 1; 6/6 at Lv 12)**: orbiting chips, hit impulse/flinch, reload swirl, lamp shatter; A/B mods **Scattershot / Condensed Slug**.
  - **`[2]` Debris Shield (Lv 7)**: curved 28-shard `InstancedMesh` arc with reticle gap; A/B mods **Wide Guard / Deflect**.
  - **`[3]` Debris Ball (Lv 18; structural tear Lv 21+)**: growing debris sphere + pointing-finger hold/release, punch-through collapse; A/B mods **Burst / Heavy Mass**.
  - **`[4]` Mass Pin Ultimate (Lv 28)**: `30 m` radial freeze pulse (`6 s` hold, `24 s` cd, `45` energy, `48 m` sound ring) suspending enemies, drones, bullets/spits, vehicles, and up to 90 loose props.
  - **`[5]` World Pickups**: `E` collect, `F` throw.
- **Traversal & Stealth Audio (`js/traversal.js`)**:
  - Double-tap `W/A/S/D` TK Ground Dash (`240 ms` window, `7.0 m` over `0.20 s`, `0.70 s` cd, `8` energy, collision-substepped, carryover sprint speed).
  - `fxSoundRing` cues: `12 m` on Dash, `25 m` periodic (`1.2 s`) during active TK Hover.
- **Playable Act 1 Story Loop (Shared `window.STORY_FLAGS`)**:
  - **Neighbor Hat (`east_forest.js`)**: Older Neighbor (`6.9, 676.8`) calls out; non-colliding brown hat perched on hero pine (`175.8, 657.6`) uses live FP TK grab + scroll-glide return (+35 XP).
  - **Hidden East Forest Camp**: Tucked south (`204.5, 669.5`) inside expanded woods (`288` pines, `335` shrubs, `158` rocks, `20` logs, `x = 154..290, z = 600..706`). Trail curves NE tapering at `(274.5, 608.5)`. Single cairn gap (`200.6, 653.4`) stays walkable; dense pines + tall shrubs block sightlines from `(169, 663)` and the trail. Mentor & hooded lantern stay absent/unlit while locked.
  - **North Liaison (`north_liaison.js`)**: Band 3 intake office (`-15.6, 390.0`, `story_protected`) along Valley Ave with recruiter NPC and choice (`consider` / `decline`); flips `STORY_FLAGS.visitedNorthLiaison = true`.
  - **Neighbor Follow-Up**: Once `visitedNorthLiaison` is set and player is `> 100 m` away, Neighbor relocates east (`19.8, 673.0`) to deliver the forest rumor (`heardForestRumor = true`).
  - **Mentor `"Hey."` Reveal**: Once unlocked, entering the `4.5 m` clearing radius plays a quiet `1.45 s` pause → abrupt `"Hey."` → one-shot cutscene (silent levitating river stone + hum + 2-option Dan choice).
  - **Ellis (`ellis.js`)**: Band 1 local beside Valley Diner (`7.1, 649.1`) with 2-state voiced/subtitled dialogue reacting to `visitedNorthLiaison` and `liaisonChoice` (`metEllis = true`).

## Open Roadmap / Polish Queue
- [ ] **Dan Band 4 Meet-Up (`js/dan_return.js`)**: post-Act-1 encounter bridging Band 3/4 into the anchored city.
- [ ] **Slot `[2]` Lv 15 Homing Shield Throw**: mid-tier Debris Shield offensive upgrade bridging Lv 7 → Lv 18.
- [ ] **Soften Legacy Hover Cyan Particles**: replace boxy cyan hover squares with subtler dust/air ripple FX.
- [ ] **North Liaison Exterior Dressing**: modest bollards, planter/curb props, and subtle facade detail around `(-15.6, 390.0)`.
- [ ] **Real `.mp3` Voice Clips + Directional Audio**: populate `assets/audio/voices/*.mp3` (currently `speechSynthesis` fallback) and add WebAudio `PannerNode` spatialization.
- [ ] **Hideout #2 Moving-Pebble Hook**: environmental breadcrumb leading players toward the next TK sanctuary.
- [ ] **Auto-Vault / Mantle**: smooth curb, fence, and low-ledge traversal polish.
- [ ] **Floaty Ragdolls**: tune `ragdollTick` (`enemies.js`) weight/gravity on steep impacts.
- [ ] **Enforcer HQ**: far-sector late-game stronghold buffered away from opening areas.

## Known Debt / Parked
- `verify_east_forest.js` and `verify_scripts.js` pass (`45/45` and all scripts loaded). Older harnesses in `node check.js` may lag recent world-layout updates; treat `node --check` + targeted suites as the live baseline.
- Dormant legacy code remains parked (`camp.js` huts, village `HOUSES`, unused `shop.js` blacksmith trigger); `tevy.dev` character rigs remain swappable via 1-line model configs.

# PSION — North-Star Design Document

> First-person 3D brutalist telekinetic action sandbox. This document defines the creative, world-design, gameplay, and technical invariants for all future passes.
>
> For live implementation status, module map, and open roadmap, see [`PROJECT_STATE.md`](PROJECT_STATE.md).

---

## 1. Vision, Endgame & Quality Bar

- **Genre & Fantasy**: First-person 3D brutalist telekinetic action game. The player awakens with telekinesis in an occupied coastal-valley city and learns to wield everyday matter—then architecture itself—with physical weight and consequence.
- **Quality Bar**: Target the cohesive craft of an older published title (*inFAMOUS*, *Control*, *Grand Theft Auto V*, *Garry's Mod*) **on the first pass**, rather than rough placeholders intended to be patched later. Every new area, surface, prop, and interaction ships grounded, proportioned, well-lit, and visually intentional.
- **Core Loop**: Primarily **open free-roam sandbox play**—experimenting with physics, traversal, stealth, and destruction. The story acts as onboarding, framing, and a guide that anchors large-scale scripted physics/destruction set-pieces.
- **Endgame**: Gradually dismantle or purify the enforcer occupation until it either reforms into a just civic force (like real officers) or retreats from local districts back toward **Enforcer HQ**. Withdrawal is deliberately **slow and staged** so the world remains alive and reactive and never feels empty too early.
- **Moral Tone** (*inFAMOUS* + *Friendly Neighborhood Spider-Man*): The player tries to do what is right, while reckless TK collateral damage naturally distresses nearby civilians. Use dynamic, in-the-moment NPC reactions for now; a persistent reputation/karma meter is reserved for future consideration.

---

## 2. World Structure (Open Free-Roam Region, No Hard Borders)

A continuous, concentric valley moving from quiet nature inward to dense brutalist concrete, with open road hooks continuing outward for future towns.

| Ring | Role & Mood | Key Elements & Rules |
| --- | --- | --- |
| **Outer Ring** (Outskirts & Valley) | Pine forest, riverbank, eastern lake, quiet approach. | Localized low-lying fog/mist **only** over the river valley, lake, and pine woods (`z >= 340`)—never blanket global fog—so ground exploration stays atmospheric and inviting even after unlocking hover. Includes open E/W road hooks for future towns, story-driven rebel camps, and **2–3 TK-only hideouts** (first scripted; discovered through environmental pattern recognition—stacked pebbles, training targets, hanging symbolic pieces—with **no glowing beacons or UI markers**). |
| **Middle Ring** (River Town) | Realistically parceled, slightly rundown yet lived-in local town (*"making the best of what they have"*). | Fills the widened `z = 210..346` corridor north of the bridge (`z = 346..400`, crown `z = 373`). Features gently curving E–W Main Street (`z ≈ 309..319`, `x = -148..148`), non-grid North Connector, angled side lanes (*East Mill Lane*, *West Creek Lane*), front parking cutouts, setbacks, alleys, and deeper riverfront yards (13 graded parcels: `RF-01..04`, `TM-01..06`, `CF-01..03`). **Strictly NO broken/rusted cars or jagged apocalyptic junk** in the intro or town area. |
| **Inner Ring** (Brutalist City) | Dense brutalist concrete grid (`z <= 210`). | Primary large-scale destruction playground that quickly draws enforcer response. The central propaganda broadcast tower is an **ambient city landmark, NOT the Enforcer HQ**. |
| **Far Sector** (Enforcer HQ) | Late-game militarized stronghold. | Separated by a buffer gap on the **far side of the city**—**must NOT be visible during the first 20–30 minutes** of play. Source of escalating late-game threats including APCs and flying drones. |

---

## 3. Powers, Factions & Stealth

### Powers & Expansion Roadmap
- **Core Telekinesis**: Grab, throw, push, pull, **Pin** (freeze objects or NPCs in place), and distraction throws.
- **Future Expansion**: Additional `-kinesis` disciplines (pyrokinesis, hydrokinesis, etc.) are scoped as long-term expansion after core TK physics, feel, and progression are rock-solid.

### Key Characters
- **Dan**: A *"good"* enforcer featured in the opening walk across the south bridge. Keep his **center-focus camera framing** intact so he remains immediately recognizable when he reappears later in the story.
- **Ellis**: A watchful local who confides in the player (referencing a kid arrested for fishing). Keep bridge storytelling subtle and non-expository: **one overturned bucket** near the railing (`z = 372.4`) and **one weathered `NO LOITERING` sign** (`z = 385.8`)—no literal fishing text on the bridge.

### Factions & Moral Rules
- **Police (`cop`)**: Civic officers who **will not shoot** the player when the player helps a civilian during a story beat.
- **Enforcers**: Occupation troops who **will shoot regardless**. Higher escalation draws heavier response units (APCs, flying drones) originating from Enforcer HQ.
- **Civilians**: React dynamically in the moment to nearby violence, rescued locals, and TK collateral damage.

### Dual Line-of-Sight Stealth
- Flagging the player as a **TK user** requires **dual line-of-sight**: an enforcer must simultaneously see **both the player AND the manipulated object**.
- Seeing **only the object move** (player occluded) triggers **suspicion and a search** for an unknown TK user, enabling stealth distractions, traps, and hit-and-run play.

---

## 4. Progression, Placement & Technical Standards

### Progression (Levels 1–20)
- **Scrappy Start (Level 1)**: Begin with **5–10 sparse, light props** near the river/south bank (twigs, leaves, loose rocks, tin cans). **Building pieces and heavy masonry must NOT be liftable at Level 1.**
- **Pacing (Lv 1–20)**: Prioritize unlocking telekinetic moves, control, precision, and utility before unlocking large-scale architectural destruction.

### Contextual Prop Placement
- **Never scatter props randomly.** Every prop must be anchored logically to its parent geometry:
  - Sidewalks, curbs, and building aprons (bollards, bins, planters, barriers, signs).
  - Tree trunks and woodland clearings (fallen sticks, stones, hideout markers).
  - Shorelines and riverbanks (reeds, boulders, river pebbles, cans).
  - Keep sightlines clear down the bridge and Main Street corridors.

### Technical & Runtime Standards
- **Stack**: Zero-build vanilla JS with classic `<script>` tags in `index.html`, **Three.js r149**, and **Cannon.js 0.6.2**. Cache-bust modified scripts via `?v=N` in `index.html`.
- **Performance**: Target **60–75 FPS**. Avoid expensive multi-pass planar reflections or bloated real-time shadows; batch repeated elements with `InstancedMesh`, keep localized mist/water passes single-pass, and use **lazy `CANNON.Body` allocation** for static/distant breakables.
- **Materials & Textures**: Use crisp **1024px / 512px procedural canvas textures** with matching roughness/bump variation and modest anisotropic filtering (`min(4, maxAnisotropy)`). Reuse shared Master Planner asphalt/sidewalk materials so road seams remain flush with zero color jump.
- **Voice Prototyping**: Editable browser `speechSynthesis` synced to intro subtitles, with drop-in `assets/audio/voices/<line_id>.mp3` audio override fallback when recorded lines are present.
- **Verification**: Check modified scripts with `node --check js/<file>.js`, keep `WORLD_CLEAN_SLATE` unchanged unless explicitly directed, and run `node check.js` to confirm zero regressions.

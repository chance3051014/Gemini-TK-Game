# PSION

First-person 3D brutalist telekinetic action sandbox where you wake up with telekinesis in an occupied coastal-valley city and scale from pebbles to tearing down buildings. Zero build step — libraries are vendored in `lib/`.

## Run Locally
- **Recommended**: double-click `PLAY.bat`, or run:
  ```bash
  node serve.js
  ```
  then open **http://localhost:3000**
- **Syntax & test suite**: `node check.js`

## Core Controls
| Input | Action |
| --- | --- |
| `WASD` / `Shift` / `Space` / `C` | Move / Sprint / Jump / Crouch (stealth) |
| `LMB` | Grab object (release to throw) / Fire equipped TK slot |
| `RMB` | Shove (or Hurl when holding) |
| `MMB` | Pin object or NPC in place |
| `Ctrl` + `RMB` | Toggle Pull mode (reel / gravity well) |
| `1` – `4` | TK slots: `[1]` Gravel · `[2]` Shield · `[3]` Debris Ball · `[4]` Mass Pin (reserved) |
| `5` / `E` / `F` | World pickups: collect (`E`) / throw (`F`) |
| `TAB` | Inventory, core stat upgrades & swappable A/B ability mods |
| `R` / `M` / `H` | Reload Gravel (or toggle Heavy Grab) / Mute / Help |

## Docs
- [`DESIGN.md`](DESIGN.md) — North-star creative, world, faction, and technical design invariants.
- [`PROJECT_STATE.md`](PROJECT_STATE.md) — Current implementation status, module map, roadmap, and known debt.

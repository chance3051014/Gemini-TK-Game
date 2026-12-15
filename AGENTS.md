# Agent notes

## Terminology

- "the app" / "Devin" = the Devin desktop application itself
- "the game" / "the page" = the telekinesis game running in the browser
- If ambiguous, confirm which one is meant before acting.

## Tool-use guardrail

Never issue the same `read` call twice in a row. If the content is already
in context, the next action must be the pending `edit`/`write` (or a
different tool) — a repeated identical read is itself the signal that a
repetition loop has started. This project uses classic `<script>` tags with
no build step; `edit` requires a prior `read` of the file, which is already
satisfied after the first read.

## Verify

- `node --check js/<file>.js` — syntax check a single file
- `node check.js` — runs all repo verification suites
- `git diff --check` — whitespace/conflict-marker check
- Cache-bust `index.html` script tags with `?v=N` after JS changes
- `node visual.js [out.png] [waitSec]` — screenshot + in-page pixel
  analysis (luminance, sky uniformity, edge density, palette size,
  ascii composition map, auto-flags like "SKY FEATURELESS" /
  "GROUND NEARLY EMPTY"). Use for visual-density checks; the agent
  cannot see images, so judge changes from this report + the PNG.
- `node shot.js [out.png] [waitSec]` — screenshot only, no analysis.
- `node probe.js [page] [waitSec]` — live game-state metrics dump.
- `node audit_probe.js [waitSec]` then `node audit.js` — dumps every
  scene object's world position to `placed.json` (gitignored) and
  flags prop blobs inside buildings, on roads, near spawn, or
  overlapping. Use for placement audits; expect false positives for
  wall-mounted props, road paint, and intentional clusters.

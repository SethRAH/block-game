# 2026-12-05: Harder levels (generator v4, levels 101–600)

**Status:** PR open, not merged (the owner merges after a phone test).
**Branch:** `SethRAH/harder-levels-v4`

## TL;DR

500 new levels (101–600, stages 21–120) from a new level generator, v4. They
are harder because there is more to *think* about, not because they are
longer: she still can never lose. Levels 1–100 are byte-identical. Stars now
use a **par** stored per level; for 1–100 par is the perfect move count, so
their stars are unchanged.

## What changed

- **Generator v4, scoped to 101+** (`LEVEL_GEN_HISTORY`). Built to the PR 0
  spike's recommended curve: 3–4 target lines with crossing rows and columns
  whose shared cell is a tile (clear order matters), 4–7 holes, two-piece gaps
  on L4/L5, at most one scripted first-tray piece, goal bias 4 and generosity 2.
- **Accept filters.** A layout is kept only if the simulated young player
  passes the slog and swap bars on two independent sets of 100 runs, a single
  par puts the greedy player at 45–65% three stars and the half-focused one at
  20–35% on both sets, the true minimum moves (the perfect player within its
  budget, or the best sim run) is inside the level's window, and a third
  re-check set passes the shipped guardrails less a margin.
- **Par in the table** (`PrebuiltEntry.par`, `PlayableLevel.par`); the UI calls
  the unchanged `starsFor(placements, par)`.
- **Faster sims and tray draws** (same results; goldens unchanged): the
  simulated player shares work between runs of one level, and the tray
  generator scores pieces from per-board line counts and row bitmasks.
- **Parallel `npm run levels`** on worker threads, with a resumable cache.

## Measured (shipped levels 101–600, fresh seeds: 200 half-focused + 100 greedy runs each)

| Band | Result | Guardrail |
|---|---|---|
| Half-focused median placements | 16 typical, 20 max | ≤ 20 |
| Half-focused p90 placements | 26 typical, 35 max | ≤ 35 |
| Runs needing > 2 swaps | 4.7% mean, 11% max per level; pooled p90 = 2 | p90 ≤ 2 |
| 3 stars, greedy player (pooled) | 56.7% | 40–70% |
| 3 stars, half-focused player (pooled) | 24.7% | 15–40% |
| Perfect moves | L1 7.0, L2 7.1, L3 7.5, L4 7.6, L5 8.2 (range 6–10) | ~6–7 → ~9–10 |

The stage-end target (~9–10) was only partly met: from stage 25 the build tries
a window one move higher first, but most L5s (and about half of the L3/L4s)
fell back to the base window to stay inside the slog and swap bars.

## How it was checked

- Levels 1–100 regenerate exactly (full regen in CI), and their goldens and
  the 1–60 aggregate hash are unchanged.
- CI band tests (`tests/levels-v4-bands-*.test.ts`, four parallel shards)
  replay every v4 level on fresh seeds. A sampled regenerate-and-compare of
  six v4 levels guards against a stale table.
- Building the table took about 3.5 h of wall time on 15 workers, including
  rebuilding the levels the third re-check sent back.

## What's next

The owner's phone test (`npm run dev:host`), then PR 3 (rewards for stages 21+).

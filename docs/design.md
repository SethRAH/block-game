# Child Puzzle Game — Design Doc (v0.1)

**Goal:** An ad-free, kid-friendly block puzzle game for a 6-year-old to replace ad-heavy mobile puzzle games. No ads, no accounts, no links out, no social features. Single player only.

## Status (as of 2026-12-06)
Levels and stages are built (PR C) on top of the endless prototype, live at
https://sethrah.github.io/block-game/ once merged. What it does today:

| Design point | Shipped behaviour |
|---|---|
| Board | 8×8. Tray of 3; refills when all 3 are placed. |
| Pieces | Dot, lines of 2–5, 2×2, L, J, T, S, Z, each in fixed orientations. **No rotation.** No 3×3. |
| Clearing | Full rows **and** columns clear, both in one move if they fill together. |
| No game over | When no tray piece fits, the tray dims and a big, calm **"Swap pieces?"** button appears. It redraws the unused pieces and always gives at least one that fits (falling back to the 1×1 dot). There is no game-over screen. |
| Undo | Unlimited, one move at a time. A swap counts as a move, so it can be undone too. "New" asks *New game? Yes / No* first. |
| Fair generator | Every refilled or swapped tray has at least one piece that fits. A tunable `generosity` setting favours pieces that complete or nearly complete lines (default 1; this is the future difficulty lever). |
| Score | Only goes up: 1 per cell, 10 per line, plus a combo bonus of 5·n·(n−1) for n lines at once. |
| Drag | The piece floats above the finger (finger offset), at board-cell size. A ghost on the board shows the landing spot, green if it fits and red if not. Rows/columns about to clear glow. A bad drop sends the piece back to the tray. |
| Game feel | A snap animation and synthesized click on placement. Cleared cells pop away in a wave with a short rising sound; more lines play more notes. `prefers-reduced-motion` is respected. |
| Saving | The game and its full undo history are saved on the device (localStorage) after every move. A corrupt save starts a new game instead of crashing. |
| PWA | Installable, full screen (`standalone`), works offline, updates automatically. |
| Level map | Home screen. Stages of 5 levels on a winding path; the star total at the top, each level's best stars under it, a 🎁 per stage. Levels unlock in order. A win always returns here; the next level never auto-starts. Reopening the app returns to the screen it was on. |
| Levels | 600 levels (120 stages), **pre-generated at build time** into `src/core/prebuilt-levels.json`, so a tap never runs the slow generator. Goal tiles are gold ★ tiles; the big HUD reads "★ N left". Undo is fresh per level and off once won; a small **Restart** (with confirm) restarts from the saved start board, even after a reload. "Swap pieces?" works as in endless. The level in progress and its undo history are saved after every move. |
| Stars | 1–3 per win, never 0: 3 within 2×par+2 placements, 2 within 4×par+4, else 1 (swaps and undone moves don't count). Only the best per level is kept. Par is stored per level: for levels 1–100 it is the perfect-play move count (unchanged); for 101+ it is picked from how simulated players actually do (see below). |
| Stage end + reward | A bigger, calm "Stage done!" and a new block **color theme** (a palette swap; stored cell colors never change). Seven hand-picked reward themes for stages 1–7; stages 8–20 celebrate without a new theme; every stage from 21 on (levels 101+) unlocks its own **generated** theme (see below). Replaying a stage never re-grants one. Themes are picked on the map (the picker scrolls once there are many). The gold goal tile is never themed. No streaks or nags. |
| Free play | The endless game, from a button on the map. Its save is unchanged. |

**Not built yet:** haptics, particles, bigger combo effects, full sound design, and other rewards (stickers, backgrounds).

**How levels are generated:** level *generation* is in core (`src/core/levels.ts`). Each level number gives the same seeded board: target lines holding goal tiles, nearly full, with holes cut as varied catalog shapes (bars, 2×2, L, T…). Every stage of 5 levels follows the same curve, counted in the moves a *perfect* player needs: L1 one line, 3 moves; L2 two lines, 4; L3 a row crossing a column, 5; L4 three lines, 6–7; L5 three lines with one gap that needs two pieces, 8–9. The first tray is fully scripted for L1–L3, partly for L4, and comes from the generator on L5; the goal-line help rises across the stage. Each next stage starts gentle again and is a little harder overall (wider shapes, a bit less generous). From stage 5 (level 21) the warm-up L1 is varied: its line steps through all 16 rows and columns, so no two stages share one, and one of its three pieces is a shaped piece (an L, J, T…) that drops into its gap and hangs over the empty board. It stays easy: a greedy player always finishes it in 3, and it is playtested to a gentler pace than other levels. Levels 1–20 are unchanged (generator v3 is scoped to levels 21 and up, so saves of levels 1–20 carry over). All 100 levels have a different board and first tray. Every level is solvable: a perfect-player solver (`src/core/solver.ts`) wins it before it is kept, and a simulated young player (`src/core/playtest.ts`) playtests it so it doesn't drag. Tests check that perfect-play moves rise through every stage, that levels 1–30 (and 1–60) finish quickly for the simulated player (median ≤ 20 placements, ≤ 35 in 90% of runs), and pin the levels with golden snapshots. The app does not run this generator while playing; it reads the pre-built table.

**Harder levels (101–600, generator v4):** from stage 21 levels get harder by making her *think* more, not by being longer (she still can never lose). Each stage still ramps from L1 to L5 and resets, but every level has 3–4 target lines, rows and columns that cross at a shared *tile* (so which line to clear first matters), 4–7 holes, a two-piece gap on L4/L5, at most one scripted piece in the first tray, and a modest generator (goal bias 4, generosity 2). The fewest moves anyone needs (the perfect player, or the best of hundreds of simulated runs) is about 7 at a stage's start and 8–10 at its end (8.2 on average: from stage 25 the build first tries one move more, but most stage ends fall back to the base window to stay brisk). Each level is kept only if a simulated young player finishes it briskly on two separate sets of 100 runs (median ≤ 18 placements, 90% within 32, at most 5% of runs needing more than 2 swaps) and again on a third set (against the shipped guardrails less a small margin), and only if a single **par** exists that gives a focused player 3 stars about half the time (45–65%) and a half-focused one about a quarter of the time (20–35%); that par is stored with the level. Levels 1–100 are byte-identical (v4 is scoped to 101+, so their saves carry over). CI replays every shipped v4 level on fresh seeds and checks the slog, swap and 3-star bands.

**Stage 21+ themes (generated):** a hundred hand-picked palettes isn't practical, so each stage from 21 gets a palette generated from its stage number (`src/ui/palette.ts`), always the same one. A palette is 8 colors in a perceptual color space (OKLCH): a random "look" (a full rainbow or an arc of the color wheel, vivid or pastel), hues spread over it with neighbouring hues alternating light and dark, dealt out so consecutive block colors are never neighbours on the wheel. It is kept only if it is **readable** on the dark board: every color has at least 4.5:1 contrast against the board, every two colors are clearly apart (and consecutive ones more so), and none looks like the gold goal tile. It must also look different from the hand-picked themes and the previous 12 stages' palettes, and never nearly repeat an older one. Unlocks are recorded as `theme:stage-N` in the saved `unlocked` list, so no save format changed.

The sections below are the original design (v0.1), kept as written. Notes in
*italics* mark where the shipped prototype answers or differs from them.

## Player
- 6 years old, a confident and proud early reader → short text on buttons is fine, but no long instructions.
- Drags comfortably.
- Gets frustrated easily → no punishing fail states.
- The appeal is the mechanic plus satisfying clear animations and sounds, not social play.

## Core mechanic
Block-placement puzzle (genre: Block Blast / 1010! / Woodoku).
- Square grid (start with 8×8).
- A tray of 3 pieces; drag each onto the grid. When all 3 are placed, the tray refills.
- A full **row or column** clears.
- **Level goal:** the board starts with pre-placed tiles; clear them all to win.

*Shipped: the 8×8 board, tray of 3 and row/column clears, with pre-oriented pieces and no rotation. The level goal is not built yet; the prototype starts from an empty board (endless mode).*

## Fail-state rules (no game over)
- **Undo: unlimited.** Take back placements one at a time.
- **Rescue:** if no piece fits, offer a friendly "Swap pieces?" instead of ending the level.
- **Fair generator:** each tray always has at least one piece that fits, with a bias toward pieces that nearly complete lines.
- No lives, no timers, no score to lose.

## Levels and stages
- **Levels are generated**, not handmade. Each one generates a starting tile pattern to clear.
- Generated levels should be solvable. One approach: build a level backward from a finished board, or check it with a simple solver before showing it.
- Seed each level so a given level number can be reproduced (handy for debugging and for replaying a favorite).
- **Levels are short** (about 1–3 min).
- **Stages:** about 5 levels each, ending in a bigger celebration and a reward (sticker, new block color theme, new background).
- **Difficulty ramps up within a stage, then resets** at the start of the next. Each stage goes easy → harder, and a new stage starts easy again, possibly a little harder overall than the last.
- Difficulty levers: number and spread of starting tiles, piece sizes and shapes in the tray, how generous the fair generator is.
- **Visible level map/path** so "3 more levels" or "finish this stage" is concrete for her.
- Rewards should feel satisfying without being compulsive: no streaks, daily login rewards or "one more" nags.
- **Stopping points are enforced by verbal rules only.** No built-in parent controls.

## Game feel (top priority)
- Piece snaps into place with a click; ghost preview of the landing spot while dragging.
- Highlight rows/columns that are about to clear.
- Clear: sweep/pop animation, particles, rising sound.
- Bigger effects for combos (several lines at once, back-to-back clears).
- Haptics where supported (Android browsers yes, iOS Safari no).

*Shipped: ghost preview, about-to-clear highlight, snap with click, and a sweep/pop clear with a rising sound. Not yet: particles, bigger combo effects (combos score a bonus but look the same), haptics.*

## Platform: PWA (decided)
- Static site, installable as a PWA on a phone: home-screen install gives full screen, no address bar, offline play.
- Progress saved locally on the device (no accounts).
- The Fire tablet is out of scope (too little use to justify the extra work).

## Theme and art
Deferred. Prototype and core functionality come first; theming (possibly chosen with her) comes later.

## Open questions
1. Endless "relax" mode (no level goal, just place pieces and clear lines for as long as you like): include it later or skip it?
   *Endless mode is what shipped first, as the prototype. Whether it stays alongside levels is still open.*
2. Tech stack: plain canvas/DOM vs a small game framework.
   *Decided: plain DOM (the board is a CSS grid, no canvas), Vite + TypeScript, no game framework.*
3. Stage length (5 levels?) and what the stage-end reward actually is.

## Next step
Build a rough prototype (grid + drag-and-drop + row/column clear + undo, no art) as a PWA and test it on the phone:
- Does dragging feel right at phone size (finger covering the piece, needing an offset)?
- Watch her play it: what makes her smile, get frustrated or quit?

*Done: the prototype is live (see Status). It drags with a finger offset (the piece floats above the finger). Next: watch her play it, then build levels and stages.*

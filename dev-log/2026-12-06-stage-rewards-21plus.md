# 2026-12-06: Rewards for stages 21+ (generated color themes)

**Status:** PR open, not merged (the owner merges after a phone test).
**Branch:** `SethRAH/stage-rewards-21plus`

## TL;DR

Every stage from 21 to 120 (levels 101–600) now ends with a new block color
theme, like stages 1–7 do. A hundred hand-picked palettes isn't practical, so
each one is generated from its stage number, readable on the dark board and
different from its neighbours. Stars, levels, generation, the stage-end screen
and the Free-play save are untouched.

## What changed

- **`src/ui/palette.ts` (new, pure).** OKLCH color math, the readability guard
  (`paletteProblem`) and the generator (`stagePaletteSeries`). Each stage seeds
  the core RNG with its number and tries candidates until one passes:
  - contrast ≥ 4.5:1 for every color against the board (`#0f172a`);
  - OKLab ΔE ≥ 0.07 between any two colors, ≥ 0.12 between consecutive
    indices (c1–c2 … c8–c1);
  - ΔE ≥ 0.06 from the gold goal tile's face;
  - palette distance ≥ 0.04 from the 8 hand-picked themes and the previous 12
    stages, ≥ 0.025 from every older stage (no near-repeats).
  Readability is never traded away: if nothing distinct enough turned up, the
  most distinct readable candidate wins (it never happens for 21–120).
- **`src/ui/themes.ts`.** `rewardForStage` returns the generated theme for
  stages 21+ (`theme:stage-N`); stages 1–7 and 8–20 are unchanged.
  `availableThemes` lists classic, the hand-picked unlocked ones, then the
  generated unlocked ones by stage. Generation is lazy and memoized (about
  60 ms on a desktop for all 100), so a new player never pays for it.
- **Map picker** scrolls after about two and a half rows and keeps the chosen
  theme in view.

## Decisions

- No "good place to stop" line: the stage-end screen stays neutral and shows
  the existing "New colors!" (owner decision).
- Ids are `theme:stage-N`, recorded in the existing `SaveData.unlocked`; no
  migration. A player already past stage 21 gets each stage's theme the next
  time she wins that stage's last level.
- The goal tile (index 9) keeps its fixed gold, never a palette variable.

## How it was checked

`tests/stage-rewards.test.ts`: unlock-once for 21+, replay never re-grants;
stages 1–7 pinned; 8–20 still reward-less; golden colors for stages 21, 60 and
120 and a fresh generator rebuilds all; every palette passes the guard and the
distinctness rules; `applyTheme` sets only `--c1`..`--c8` and board indices
don't change; an old save loads unchanged and `unlocked` only grows.

/**
 * The v4 staleness guard: regenerate a SAMPLE of shipped v4 levels (101+)
 * and compare with the committed table. Building one v4 level takes ~10 s–3
 * min (it is playtested hundreds of times), so CI regenerates only these;
 * levels 1–100 are regenerated in full by prebuilt.test.ts. A change to the
 * v4 construction, the playtester, the solver or the tray generator changes
 * these levels too, so a stale table still fails here.
 * The sample is quick-to-build levels across stage positions (the build log
 * prints each level's time).
 */
import { describe, it, expect } from 'vitest';
import { applyMove, createLevel, isLevelComplete, levelGenVersion, playableLevel } from '../src/core/index.ts';
import type { PrebuiltTable } from '../src/core/prebuilt-format.ts';
import table from '../src/core/prebuilt-levels.json';

// L1, L2, L3, L4 of different stages (no L5 builds quickly enough for CI),
// plus two levels the third re-check (set C) sent back for a rebuild (261, 592).
const SAMPLE = [501, 202, 508, 499, 261, 592] as const;
const TIMEOUT_MS = 300_000;
const committed = table as PrebuiltTable;

describe('v4 levels: sampled regenerate-and-compare', () => {
  it.each(SAMPLE)('level %i matches a fresh build exactly, and its recorded solution wins', (n) => {
    // Act: one fresh build (what prebuiltEntry() stores, plus the solution).
    const level = createLevel(n);
    // Assert: the committed raw entry is exactly that build.
    expect(level.genVersion).toBe(levelGenVersion(n));
    expect(committed.levels[n - 1], `level ${n}`).toEqual({
      board: level.start.board,
      tray: level.start.tray.map((p) => p?.id ?? null),
      rngState: level.start.rngState,
      perfect: level.solution.length,
      par: level.par,
    });
    const playable = playableLevel(n)!;
    expect(playable.start).toEqual(level.start);
    expect(playable.gen).toEqual(level.gen);
    expect(playable.par).toBe(level.par);
    // The recorded solution (the solver's, or a swap-free sim witness) wins.
    let s = playable.start;
    expect(isLevelComplete(s)).toBe(false);
    for (const m of level.solution) {
      const res = applyMove(s, m.slot, m.r, m.c, playable.gen);
      if (!res.ok) throw new Error(`level ${n}: solution move rejected (${res.error})`);
      s = res.result.state;
    }
    expect(isLevelComplete(s), `level ${n} won`).toBe(true);
  }, TIMEOUT_MS);
});

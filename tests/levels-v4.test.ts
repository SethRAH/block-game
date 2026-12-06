/**
 * Gen v4 (levels 101+): the curve, the par helpers and the sim witness.
 * The band guardrails on the SHIPPED v4 levels are in levels-v4-bands-*.test.ts;
 * the sampled regenerate-and-compare is in prebuilt-v4-regen.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  applyMove,
  isLevelComplete,
  LEVEL_GEN_VERSION,
  levelGenVersion,
  levelPar,
  levelParams,
  LEVELS_PER_STAGE,
  parFromSpread,
  starsFor,
  V4_CALIBRATION,
} from '../src/core/index.ts';
import { playLevel, playRun } from '../src/core/playtest.ts';
import { threeStarRate } from '../src/core/stars.ts';
import { cachedLevel } from './helpers.ts';

const FIRST_V4_STAGE = 21;
const LAST_STAGE = 200;

describe('the v4 curve (stage 21 on)', () => {
  it('starts at level 101 and is the newest generator', () => {
    expect(LEVEL_GEN_VERSION).toBe(4);
    expect(levelGenVersion(100)).toBe(3);
    expect(levelGenVersion(101)).toBe(4);
  });

  it('follows the spike curve: lines, crossing, holes, gaps, scripting, generator', () => {
    for (let stage = FIRST_V4_STAGE; stage <= LAST_STAGE; stage++) {
      const ps = [1, 2, 3, 4, 5].map((l) => levelParams(stage, l));
      expect(ps.map((p) => p.targetLines)).toEqual([3, 3, 4, 4, 4]);
      expect(ps.map((p) => p.crossLines)).toEqual([1, 1, 2, 2, 2]);
      expect(ps.map((p) => [p.minHoles, p.maxHoles])).toEqual([[4, 5], [5, 5], [5, 6], [6, 7], [6, 7]]);
      expect(ps.map((p) => p.bigGaps)).toEqual([0, 0, 0, 1, 1]);
      expect(ps.map((p) => p.scripted)).toEqual([1, 1, 0, 0, 0]);
      for (const p of ps) {
        expect(p.crossTile).toBe(true);
        expect([p.generosity, p.goalBias]).toEqual([2, 4]);
        for (const f of ['L', 'J', 'T', 'S', 'Z', 'square', 'line5']) expect(p.holeFamilies).toContain(f);
      }
    }
  });

  it('bigGap always agrees with bigGaps (the flag and the count cannot drift)', () => {
    for (let stage = 1; stage <= LAST_STAGE; stage++) {
      for (let l = 1; l <= LEVELS_PER_STAGE; l++) {
        const p = levelParams(stage, l);
        if (p.bigGaps !== undefined) expect(p.bigGap).toBe(p.bigGaps > 0);
        // …and the v4-only fields never leak into v2/v3 params (their goldens hash them).
        if (stage < FIRST_V4_STAGE) expect([p.bigGaps, p.crossTile, p.fallbackMoves]).toEqual([undefined, undefined, undefined]);
      }
    }
  });

  it('move windows: base for stages 21–24, the floor raised by exactly +1 from stage 25, with the base as fallback', () => {
    const BASE = [[6, 7], [6, 8], [7, 9], [7, 9], [8, 10]];
    for (let stage = FIRST_V4_STAGE; stage <= LAST_STAGE; stage++) {
      const raised = stage >= 25;
      [1, 2, 3, 4, 5].forEach((l) => {
        const p = levelParams(stage, l);
        const [lo, hi] = BASE[l - 1]!;
        expect([p.minMoves, p.maxMoves]).toEqual(raised ? [lo! + 1, hi! + 1] : [lo, hi]);
        expect(p.fallbackMoves).toEqual(raised ? [lo, hi] : undefined);
        expect(p.minMoves).toBeLessThanOrEqual(9);
      });
    }
  });

  it('the window rises across each stage: L1 ~6–7 true moves, L5 ~9–10 at its peak', () => {
    for (let stage = FIRST_V4_STAGE; stage <= LAST_STAGE; stage++) {
      for (let l = 2; l <= LEVELS_PER_STAGE; l++) {
        expect(levelParams(stage, l).minMoves).toBeGreaterThanOrEqual(levelParams(stage, l - 1).minMoves);
        expect(levelParams(stage, l).maxMoves).toBeGreaterThanOrEqual(levelParams(stage, l - 1).maxMoves);
      }
    }
    expect(levelParams(30, 5).minMoves).toBe(9);
    expect(levelParams(30, 5).maxMoves).toBe(11);
  });

  it('the accept filters are the owner-approved ones', () => {
    expect(V4_CALIBRATION.runs).toBeGreaterThanOrEqual(100);
    expect([V4_CALIBRATION.slogMedian, V4_CALIBRATION.slogP90, V4_CALIBRATION.swapP90]).toEqual([18, 32, 2]);
    expect(V4_CALIBRATION.swapOverFrac).toBe(0.05);
    expect(V4_CALIBRATION.greedyThree).toEqual([0.45, 0.65]);
    expect(V4_CALIBRATION.halfThree).toEqual([0.2, 0.35]);
  });
});

describe('par', () => {
  it('threeStarRate counts runs at or under the EXISTING 3-star bar (2·par + 2)', () => {
    expect(threeStarRate([], 3)).toBe(0);
    expect(threeStarRate([8, 9, 10], 3)).toBeCloseTo(1 / 3); // bar = 8
    expect(threeStarRate([8, 9, 10], 4)).toBe(1); // bar = 10
  });

  it('parFromSpread picks the single par whose bar puts both players inside their bands', () => {
    // Greedy runs 10..19, half runs 14..33: par 6 (bar 14) → greedy 50%, half 5% (too low);
    // par 8 (bar 18) → greedy 90% (too high); par 7 (bar 16) → greedy 70%, half 15%.
    const greedy = Array.from({ length: 10 }, (_, i) => 10 + i);
    const half = Array.from({ length: 20 }, (_, i) => 14 + i);
    expect(parFromSpread(greedy, half, [0.4, 0.7], [0.15, 0.4])).toBe(7);
    // Its choice really sits inside both bands.
    expect(threeStarRate(greedy, 7)).toBeLessThanOrEqual(0.7);
    expect(threeStarRate(half, 7)).toBeGreaterThanOrEqual(0.15);
  });

  it('parFromSpread rejects a spread no par fits (null), and prefers the band centres', () => {
    // Every greedy run equals every half run: both rates move together, so no par puts
    // greedy at 45–65% while half sits at 20–35%.
    expect(parFromSpread([10, 10, 10], [10, 10, 10], [0.45, 0.65], [0.2, 0.35])).toBeNull();
    const greedy = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const half = [10, 12, 14, 16, 18, 20, 22, 24, 26, 28];
    const p = parFromSpread(greedy, half, [0, 1], [0, 1])!;
    // With full-width bands every par qualifies; the closest to both centres wins.
    expect(Math.abs(threeStarRate(greedy, p) - 0.5) + Math.abs(threeStarRate(half, p) - 0.5)).toBeLessThanOrEqual(
      Math.min(...[3, 4, 5, 6, 7, 8].map((q) => Math.abs(threeStarRate(greedy, q) - 0.5) + Math.abs(threeStarRate(half, q) - 0.5))),
    );
  });

  it('levelPar is the stored par, else the perfect move count (levels 1–100 unchanged)', () => {
    const moves = [{ slot: 0, r: 0, c: 0 }, { slot: 1, r: 0, c: 0 }, { slot: 2, r: 0, c: 0 }];
    expect(levelPar({ solution: moves })).toBe(3);
    expect(levelPar({ solution: moves, par: 5 })).toBe(5);
    expect(levelPar({ solution: [] })).toBe(1);
    expect(levelPar(cachedLevel(7))).toBe(cachedLevel(7).solution.length);
    expect(cachedLevel(7).par).toBeUndefined();
  });

  it('starsFor is unchanged: the same rule, now fed the stored par', () => {
    expect([starsFor(12, 5), starsFor(13, 5), starsFor(24, 5), starsFor(25, 5)]).toEqual([3, 2, 2, 1]);
  });
});

describe('playRun (the sim witness)', () => {
  it('matches playLevel exactly (same driver stream), and a swap-free win replays', () => {
    for (const n of [3, 9, 17, 28]) {
      const level = cachedLevel(n);
      for (const [seed, focus] of [[1, 0.5], [2, 1], [3, 0]] as const) {
        const run = playRun(level.start, level.gen, seed, focus);
        expect(run.placed).toBe(playLevel(level.start, level.gen, seed, focus));
        expect(run.moves).toHaveLength(run.placed);
        if (run.swaps > 0) continue;
        let s = level.start;
        for (const m of run.moves) {
          const res = applyMove(s, m.slot, m.r, m.c, level.gen);
          if (!res.ok) throw new Error(res.error);
          s = res.result.state;
        }
        expect(isLevelComplete(s)).toBe(true);
      }
    }
  });

  it('reports a capped run as cap + 1', () => {
    const level = cachedLevel(30);
    expect(playRun(level.start, level.gen, 5, 0, 1).placed).toBe(2);
  });
});

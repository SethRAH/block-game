/**
 * Gen v4 (levels 101–600): an INDEPENDENT re-check of the shipped guardrails.
 *
 * levels-v4-bands-*.test.ts already measures every v4 level with the shared
 * `measureLevel` (v4-bands.ts). This file deliberately shares none of that
 * code, so a mistake in it (or in its seed stream) cannot hide a slog:
 *  • its own seed stream (a seeded Rng per level, disjoint from the build's
 *    calibration seeds and from v4-bands.ts' `bandSeed`),
 *  • its own nearest-rank quantile (not playtest.ts' `quantile`),
 *  • its own 3-star bar (2·par + 2 written out, not `starsFor`),
 *  • a different cut of the data: pooled 3-star rates per STAGE SLOT (L1…L5)
 *    and per 100-level BAND of the range, not per shard.
 *
 * Sample: one level per v4 stage (stages 21–120), rotating through the stage
 * slots (stage s plays slot s mod 5 + 1), so all 100 stages and all five slots
 * are covered evenly. Run counts: {@link HALF_RUNS} half-focused and
 * {@link GREEDY_RUNS} greedy runs per level = 18 000 simulated runs (~10–15 s).
 */
import { describe, it, expect } from 'vitest';
import { createRng, LEVEL_COUNT, LEVELS_PER_STAGE, playableLevel, type PlayableLevel } from '../src/core/index.ts';
import { playRun, type PlayRun } from '../src/core/playtest.ts';

const FIRST_V4 = 101;
const FIRST_V4_STAGE = 21;
const HALF_RUNS = 120;
const GREEDY_RUNS = 60;
const CAP = 60;
const TIMEOUT_MS = 300_000;

/** The design's guardrails (docs/design.md, "Harder levels"). */
const SLOG_MEDIAN = 20;
const SLOG_P90 = 35;
const SWAP_P90 = 2;
/**
 * Per level, the fraction of half-focused runs over 2 swaps that fails a
 * level. The bar is 10% (p90 <= 2); with 120 runs a level truly at ~8% reads
 * over 10% often, so allow sampling noise up to 15%. Pooled, the exact p90 <= 2
 * is asserted.
 */
const SWAP_OVER_LEVEL_MAX = 0.15;
const GREEDY_THREE: readonly [number, number] = [0.4, 0.7];
const HALF_THREE: readonly [number, number] = [0.15, 0.4];
/** Per-slot / per-band cuts are smaller pools, so they get a wider "roughly in band" check. */
const GREEDY_THREE_LOOSE: readonly [number, number] = [0.3, 0.8];
const HALF_THREE_LOOSE: readonly [number, number] = [0.1, 0.5];

/** Nearest-rank quantile, written independently of playtest.ts. */
function nearestRank(xs: readonly number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[rank - 1]!;
}

const isThree = (placed: number, par: number): boolean => placed <= 2 * par + 2;

/** Seeds for level `n`: a seeded Rng keyed on the level, never Math.random. */
function seedsFor(n: number, count: number, salt: number): number[] {
  const rng = createRng((0x7e57_ab1e ^ Math.imul(n, 0x85eb_ca6b) ^ salt) >>> 0);
  return Array.from({ length: count }, () => rng.int(0, 0xffff_ffff) >>> 0);
}

interface Sampled {
  readonly n: number;
  readonly slot: number;
  readonly level: PlayableLevel;
  readonly half: readonly PlayRun[];
  readonly greedy: readonly PlayRun[];
}

function sampleLevels(): number[] {
  const ns: number[] = [];
  const lastStage = LEVEL_COUNT / LEVELS_PER_STAGE;
  for (let stage = FIRST_V4_STAGE; stage <= lastStage; stage++) {
    ns.push((stage - 1) * LEVELS_PER_STAGE + (stage % LEVELS_PER_STAGE) + 1);
  }
  return ns;
}

function measure(n: number): Sampled {
  const level = playableLevel(n);
  if (!level) throw new Error(`level ${n} is not shipped`);
  const half = seedsFor(n, HALF_RUNS, 0x4a1f).map((s) => playRun(level.start, level.gen, s, 0.5, CAP));
  const greedy = seedsFor(n, GREEDY_RUNS, 0x6eed).map((s) => playRun(level.start, level.gen, s, 1, CAP));
  return { n, slot: ((n - 1) % LEVELS_PER_STAGE) + 1, level, half, greedy };
}

const rate = (runs: readonly PlayRun[], par: number): number => runs.filter((r) => isThree(r.placed, par)).length / runs.length;
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('v4 guardrails, independent re-sample (one level per stage 21–120)', () => {
  let sampled: Sampled[] = [];

  it('the sample covers every v4 stage once and every stage slot evenly', () => {
    // Arrange / Act
    const ns = sampleLevels();
    // Assert
    expect(LEVEL_COUNT).toBe(600);
    expect(ns).toHaveLength(100);
    expect(ns[0]).toBeGreaterThanOrEqual(FIRST_V4);
    expect(ns.at(-1)).toBeLessThanOrEqual(LEVEL_COUNT);
    expect(new Set(ns.map((n) => Math.ceil(n / LEVELS_PER_STAGE))).size).toBe(100);
    const perSlot = [1, 2, 3, 4, 5].map((l) => ns.filter((n) => ((n - 1) % LEVELS_PER_STAGE) + 1 === l).length);
    expect(perSlot).toEqual([20, 20, 20, 20, 20]);
  });

  it('per level: half-focused median <= 20 and p90 <= 35 placements; swaps rarely over 2', () => {
    // Act
    sampled = sampleLevels().map(measure);
    // Assert
    const bad: string[] = [];
    for (const s of sampled) {
      const placed = s.half.map((r) => r.placed);
      const median = nearestRank(placed, 0.5);
      const p90 = nearestRank(placed, 0.9);
      const over = s.half.filter((r) => r.swaps > SWAP_P90).length / s.half.length;
      if (median > SLOG_MEDIAN) bad.push(`${s.n}: median ${median}`);
      if (p90 > SLOG_P90) bad.push(`${s.n}: p90 ${p90}`);
      if (over > SWAP_OVER_LEVEL_MAX) bad.push(`${s.n}: ${(over * 100).toFixed(1)}% of runs over ${SWAP_P90} swaps`);
    }
    expect(bad).toEqual([]);
  }, TIMEOUT_MS);

  it('pooled "Swap pieces?": p90 <= 2 swaps per level over every half-focused run', () => {
    expect(sampled).toHaveLength(100);
    const swaps = sampled.flatMap((s) => s.half.map((r) => r.swaps));
    expect(swaps).toHaveLength(100 * HALF_RUNS);
    expect(nearestRank(swaps, 0.9)).toBeLessThanOrEqual(SWAP_P90);
    // Greedy play is never MORE swap-hungry than half-focused play, pooled.
    expect(mean(sampled.flatMap((s) => s.greedy.map((r) => r.swaps)))).toBeLessThanOrEqual(mean(swaps));
  });

  it('pooled 3-star rates at the stored par: greedy 40–70%, half-focused 15–40%', () => {
    expect(sampled).toHaveLength(100);
    const greedy = mean(sampled.map((s) => rate(s.greedy, s.level.par)));
    const half = mean(sampled.map((s) => rate(s.half, s.level.par)));
    expect(greedy).toBeGreaterThanOrEqual(GREEDY_THREE[0]);
    expect(greedy).toBeLessThanOrEqual(GREEDY_THREE[1]);
    expect(half).toBeGreaterThanOrEqual(HALF_THREE[0]);
    expect(half).toBeLessThanOrEqual(HALF_THREE[1]);
    // A focused player earns 3 stars more often than a half-focused one.
    expect(greedy).toBeGreaterThan(half);
  });

  it('3-star rates are roughly in band for EVERY stage slot (L1…L5), not only on average', () => {
    expect(sampled).toHaveLength(100);
    const off: string[] = [];
    for (let slot = 1; slot <= LEVELS_PER_STAGE; slot++) {
      const group = sampled.filter((s) => s.slot === slot);
      const g = mean(group.map((s) => rate(s.greedy, s.level.par)));
      const h = mean(group.map((s) => rate(s.half, s.level.par)));
      if (g < GREEDY_THREE_LOOSE[0] || g > GREEDY_THREE_LOOSE[1]) off.push(`L${slot}: greedy ${g.toFixed(2)}`);
      if (h < HALF_THREE_LOOSE[0] || h > HALF_THREE_LOOSE[1]) off.push(`L${slot}: half ${h.toFixed(2)}`);
    }
    expect(off).toEqual([]);
  });

  it('3-star rates are roughly in band across the whole range (each 100-level band), with no drift', () => {
    expect(sampled).toHaveLength(100);
    const off: string[] = [];
    for (let lo = FIRST_V4; lo <= LEVEL_COUNT; lo += 100) {
      const group = sampled.filter((s) => s.n >= lo && s.n < lo + 100);
      expect(group.length, `band ${lo}`).toBe(20);
      const g = mean(group.map((s) => rate(s.greedy, s.level.par)));
      const h = mean(group.map((s) => rate(s.half, s.level.par)));
      if (g < GREEDY_THREE_LOOSE[0] || g > GREEDY_THREE_LOOSE[1]) off.push(`${lo}–${lo + 99}: greedy ${g.toFixed(2)}`);
      if (h < HALF_THREE_LOOSE[0] || h > HALF_THREE_LOOSE[1]) off.push(`${lo}–${lo + 99}: half ${h.toFixed(2)}`);
      // The slog median holds in every band too (later levels must not quietly drag).
      const med = nearestRank(group.flatMap((s) => s.half.map((r) => r.placed)), 0.5);
      if (med > SLOG_MEDIAN) off.push(`${lo}–${lo + 99}: pooled half median ${med}`);
    }
    expect(off).toEqual([]);
  });
});

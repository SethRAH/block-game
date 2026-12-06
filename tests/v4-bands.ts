/**
 * Shared measurement for the gen-v4 (levels 101+) BAND tests. Each shipped v4
 * level is read from the pre-generated table (no generation, so this is cheap
 * enough for CI) and played by the simulated young player on FRESH seeds that
 * the build's calibration never used:
 *  • half-focused (focus .5): the anti-slog and swap guardrails,
 *  • greedy (focus 1) and half-focused: 3-star rates at the STORED par.
 * The band tests are split over several files (levels-v4-bands-*.test.ts) so
 * vitest runs them in parallel.
 */
import { playableLevel, starsFor } from '../src/core/index.ts';
import { playRun, quantile } from '../src/core/playtest.ts';

/**
 * Fresh-seed runs per level. The per-level swap guardrail (p90 <= 2, i.e. at
 * most 10% of runs over 2 swaps) sits only a few points above where typical
 * levels land (~5%), so it needs many runs to measure without noise.
 */
export const HALF_RUNS = 200;
export const GREEDY_RUNS = 100;
/** Per-level guardrails (the design's anti-slog bars). */
export const SLOG_MEDIAN = 20;
export const SLOG_P90 = 35;
export const SWAP_P90 = 2;
/**
 * Per level, the swap guardrail (p90 <= 2: at most 10% of runs need more than
 * 2 swaps) is asserted with a sampling allowance: shipped levels land at up to
 * ~8% (measured on 2000 runs), where 200 runs read over 10% about one time in
 * five. So a level fails only above 12.5% of its runs over 2 swaps, which a
 * level truly at the bar almost never reaches and one at 15%+ almost always
 * does. The exact p90 <= 2 is asserted POOLED over all the shard's runs.
 */
export const SWAP_OVER_LEVEL_MAX = 0.125;
/** Pooled 3-star bands over all v4 levels. */
export const GREEDY_THREE: readonly [number, number] = [0.4, 0.7];
export const HALF_THREE: readonly [number, number] = [0.15, 0.4];

/** Run cap: past the p90 bar, a run counts as a slog whatever its length. */
const CAP = 60;

export interface BandReport {
  readonly n: number;
  readonly perfect: number;
  readonly par: number;
  readonly halfMedian: number;
  readonly halfP90: number;
  readonly swapP90: number;
  /** Half-focused runs that needed more than {@link SWAP_P90} swaps (count). */
  readonly swapOver: number;
  /** Every half-focused run's swap count (for the pooled p90). */
  readonly swaps: readonly number[];
  /** Runs (of both players) that finished within the cap: each is a solvability witness. */
  readonly wins: number;
  /** Fewest placements any run needed. */
  readonly best: number;
  readonly greedyThree: number;
  readonly halfThree: number;
}

/** Driver seed for run `k` of level `n` (a stream disjoint from the build's calibration seeds). */
const bandSeed = (n: number, focus: number, k: number): number =>
  (0xb4d5_0000 ^ Math.imul(n, 0x2c1b3c6d) ^ (focus === 1 ? 0x51 : 0x5e) ^ Math.imul(k + 1, 0x297a2d39)) >>> 0;

export function measureLevel(n: number): BandReport {
  const level = playableLevel(n);
  if (!level) throw new Error(`level ${n} is not shipped`);
  const half = Array.from({ length: HALF_RUNS }, (_, k) => playRun(level.start, level.gen, bandSeed(n, 0.5, k), 0.5, CAP));
  const greedy = Array.from({ length: GREEDY_RUNS }, (_, k) => playRun(level.start, level.gen, bandSeed(n, 1, k), 1, CAP));
  const placed = (xs: typeof half) => xs.map((x) => x.placed);
  const three = (xs: typeof half) => xs.filter((x) => starsFor(x.placed, level.par) === 3).length / xs.length;
  const all = [...half, ...greedy];
  return {
    n,
    perfect: level.perfect,
    par: level.par,
    halfMedian: quantile(placed(half), 0.5),
    halfP90: quantile(placed(half), 0.9),
    swapP90: quantile(half.map((x) => x.swaps), 0.9),
    swapOver: half.filter((x) => x.swaps > SWAP_P90).length,
    swaps: half.map((x) => x.swaps),
    wins: all.filter((x) => x.placed <= CAP).length,
    best: Math.min(...placed(all)),
    greedyThree: three(greedy),
    halfThree: three(half),
  };
}

/** The shipped v4 levels, split into `shards` near-equal whole-stage ranges; returns shard `i` (0-based). */
export function shardRange(first: number, last: number, shards: number, i: number): [number, number] {
  const stages = Math.round((last - first + 1) / 5);
  const per = Math.ceil(stages / shards);
  const a = first + i * per * 5;
  return [a, Math.min(last, a + per * 5 - 1)];
}

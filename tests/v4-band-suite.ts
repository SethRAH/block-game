/** The band test body, shared by the levels-v4-bands-*.test.ts shards. */
import { describe, it, expect } from 'vitest';
import { LEVEL_COUNT, levelGenVersion } from '../src/core/index.ts';
import { quantile } from '../src/core/playtest.ts';
import {
  GREEDY_THREE,
  HALF_THREE,
  measureLevel,
  shardRange,
  SLOG_MEDIAN,
  SLOG_P90,
  HALF_RUNS,
  SWAP_OVER_LEVEL_MAX,
  SWAP_P90,
  type BandReport,
} from './v4-bands.ts';

export const FIRST_V4 = 101;
export const SHARDS = 4;
const TIMEOUT_MS = 600_000;

export function bandSuite(shard: number): void {
  const [first, last] = shardRange(FIRST_V4, LEVEL_COUNT, SHARDS, shard);
  describe(`v4 band guardrails, levels ${first}–${last} (fresh seeds)`, () => {
    let reports: BandReport[] = [];

    it('every level in the shard is a shipped v4 level', () => {
      expect(LEVEL_COUNT).toBeGreaterThanOrEqual(400);
      expect(levelGenVersion(first)).toBe(4);
      expect(last).toBeGreaterThanOrEqual(first);
    });

    it('per level: no slog (half median <= 20, p90 <= 35), swaps in band, solvable (sim witness)', () => {
      reports = [];
      const bad: string[] = [];
      for (let n = first; n <= last; n++) {
        const r = measureLevel(n);
        reports.push(r);
        if (r.halfMedian > SLOG_MEDIAN) bad.push(`${n}: half median ${r.halfMedian}`);
        if (r.halfP90 > SLOG_P90) bad.push(`${n}: half p90 ${r.halfP90}`);
        if (r.swapOver > SWAP_OVER_LEVEL_MAX * HALF_RUNS) bad.push(`${n}: ${r.swapOver}/${HALF_RUNS} runs over ${SWAP_P90} swaps`);
        if (r.wins === 0) bad.push(`${n}: no sim run won`);
        // Perfect play earns 3 stars at the stored par.
        if (r.perfect > 2 * r.par + 2) bad.push(`${n}: perfect ${r.perfect} is not 3 stars at par ${r.par}`);
      }
      expect(bad).toEqual([]);
    }, TIMEOUT_MS);

    it('pooled swaps: p90 <= 2 over every half-focused run of the shard', () => {
      expect(reports.length).toBe(last - first + 1);
      const all = reports.flatMap((r) => r.swaps);
      expect(quantile(all, 0.9)).toBeLessThanOrEqual(SWAP_P90);
    });

    it('pooled 3-star rates at the stored par: greedy 40–70%, half-focused 15–40%', () => {
      expect(reports.length).toBe(last - first + 1);
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
      const greedy = mean(reports.map((r) => r.greedyThree));
      const half = mean(reports.map((r) => r.halfThree));
      expect(greedy).toBeGreaterThanOrEqual(GREEDY_THREE[0]);
      expect(greedy).toBeLessThanOrEqual(GREEDY_THREE[1]);
      expect(half).toBeGreaterThanOrEqual(HALF_THREE[0]);
      expect(half).toBeLessThanOrEqual(HALF_THREE[1]);
    });
  });
}

/**
 * prebuilt-format.ts — the on-disk shape of the PRE-GENERATED level table
 * (`prebuilt-levels.json`, written by `npm run levels`).
 *
 * `createLevel` runs a solver and a playtest per level (~70 ms, worst ~0.6 s),
 * far too slow for a tap on a phone, so the levels we ship are generated once,
 * ahead of time, and the app only ever READS this table. It is tied to
 * {@link LEVEL_GEN_VERSION}: tests/prebuilt.test.ts regenerates every level and
 * fails if the table is stale, so bumping the generator forces a regenerate.
 */
import { createLevel } from './levels.ts';

/** How many levels ship (20 stages of 5). */
export const PREBUILT_LEVELS = 100;

/** One level's starting position. Seed and score are derived, not stored. */
export interface PrebuiltEntry {
  /** The starting board (row-major cells, GOAL tiles included). */
  readonly board: readonly number[];
  /** The first tray, as catalog piece ids (`null` never occurs at a start). */
  readonly tray: readonly (string | null)[];
  /** The RNG state after generation, so refills match `createLevel` exactly. */
  readonly rngState: number;
  /** Placements the perfect player needs (the star yardstick). */
  readonly perfect: number;
}

export interface PrebuiltTable {
  readonly genVersion: number;
  readonly levels: readonly PrebuiltEntry[];
}

/** Generate the table entry for level `n` (slow: build time / tests only). */
export function prebuiltEntry(n: number): PrebuiltEntry {
  const level = createLevel(n);
  return {
    board: level.start.board,
    tray: level.start.tray.map((p) => p?.id ?? null),
    rngState: level.start.rngState,
    perfect: level.solution.length,
  };
}

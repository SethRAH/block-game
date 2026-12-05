/**
 * prebuilt.ts — read a level from the PRE-GENERATED table. Pure and fast:
 * this is what the UI calls when she taps a level. It never runs the level
 * generator (see prebuilt-format.ts for why, and for how the table is kept in
 * step with LEVEL_GEN_VERSION).
 */
import { LEVEL_GEN_VERSION, type GameState, type GeneratorOptions } from './game.ts';
import { levelGenOptions, levelParams, levelPosition, levelSeed } from './levels.ts';
import { parseGameState } from './serialize.ts';
import type { PrebuiltTable } from './prebuilt-format.ts';
import table from './prebuilt-levels.json';

/** A playable level, ready to go. */
export interface PlayableLevel {
  readonly levelNumber: number;
  /** The starting state (goal + filler tiles and the first tray). */
  readonly start: GameState;
  /** Pass to every `applyMove` / `swapTray` of this level. */
  readonly gen: GeneratorOptions;
  /** Placements the perfect player needs. */
  readonly perfect: number;
  /**
   * The STORED star par: pass to `starsFor(placements, par)`. The table's
   * `par` for v4 levels (101+), else `perfect` (levels 1–100, unchanged).
   */
  readonly par: number;
}

const TABLE = table as PrebuiltTable;

/**
 * How many levels are playable. 0 if the table was built by a different
 * generator version (a stale table is never trusted; tests prevent shipping one).
 */
export const LEVEL_COUNT = TABLE.genVersion === LEVEL_GEN_VERSION ? TABLE.levels.length : 0;

/** The generator options level `n` plays with (cheap: no generation). */
export function levelGen(n: number): GeneratorOptions {
  const { stage, level } = levelPosition(n);
  return levelGenOptions(levelParams(stage, level));
}

/** Level `n` from the table, or `null` if it isn't shipped (or the entry is bad). */
export function playableLevel(n: number): PlayableLevel | null {
  if (!Number.isInteger(n) || n < 1 || n > LEVEL_COUNT) return null;
  const entry = TABLE.levels[n - 1];
  if (!entry) return null;
  const start = parseGameState({
    board: entry.board,
    tray: entry.tray.map((id) => (id === null ? null : { id })),
    score: 0,
    seed: levelSeed(n),
    rngState: entry.rngState,
  });
  if (!start) return null;
  return { levelNumber: n, start, gen: levelGen(n), perfect: entry.perfect, par: entry.par ?? entry.perfect };
}

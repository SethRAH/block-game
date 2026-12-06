/**
 * stars.ts — how many stars (1–3) a won level earns. Pure.
 *
 * Gentle on purpose (the player is 6): winning ALWAYS earns at least one star,
 * and the bars sit around what a simulated young player (playtest.ts) actually
 * needs — roughly twice the perfect-play move count — so typical play earns
 * 2–3 stars. Only placements count; swaps and undone moves do not.
 */
import type { History } from './undo.ts';

/** Most stars a level can earn. */
export const MAX_STARS = 3;

/**
 * Stars for a win that took `placements` placements on a level whose par is
 * `par` — the level's STORED par (prebuilt table), which for levels 1–100 is
 * the perfect player's move count: 3 within about twice par, 2 within about
 * four times, otherwise 1. (Unchanged rule; v4 only changes what par is.)
 */
export function starsFor(placements: number, par: number): number {
  if (placements <= 2 * par + 2) return 3;
  if (placements <= 4 * par + 4) return 2;
  return 1;
}

/**
 * Par from a simulated spread (v4 levels): the single par in `1..maxPar`
 * whose 3-star bar ({@link starsFor}) puts the fraction of `greedyRuns` (each
 * a placement count) on 3 stars inside `greedyBand` AND of `halfRuns` inside
 * `halfBand` (both inclusive); among several, the one nearest both band
 * centres (then the smallest). `null` when no par qualifies.
 */
export function parFromSpread(
  greedyRuns: readonly number[],
  halfRuns: readonly number[],
  greedyBand: readonly [number, number],
  halfBand: readonly [number, number],
  maxPar = 60,
): number | null {
  const centre = (b: readonly [number, number]) => (b[0] + b[1]) / 2;
  let best: number | null = null;
  let bestCost = Infinity;
  for (let par = 1; par <= maxPar; par++) {
    const g = threeStarRate(greedyRuns, par);
    const h = threeStarRate(halfRuns, par);
    if (g < greedyBand[0] || g > greedyBand[1] || h < halfBand[0] || h > halfBand[1]) continue;
    const cost = Math.abs(g - centre(greedyBand)) + Math.abs(h - centre(halfBand));
    if (cost < bestCost) {
      best = par;
      bestCost = cost;
    }
  }
  return best;
}

/** The fraction of `runs` (placement counts) that earn 3 stars at `par`; 0 for no runs. */
export function threeStarRate(runs: readonly number[], par: number): number {
  if (runs.length === 0) return 0;
  return runs.filter((x) => starsFor(x, par) === 3).length / runs.length;
}

/**
 * Placements made along `history` (its past states then the present). A
 * placement always raises the score (every cell scores) and a swap never
 * does, so this counts the score rises. Undone moves are not in the history,
 * so they don't count.
 */
export function placementsIn(history: History): number {
  const states = [...history.past, history.present];
  let n = 0;
  for (let i = 1; i < states.length; i++) if (states[i]!.score > states[i - 1]!.score) n++;
  return n;
}

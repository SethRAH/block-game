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
 * Stars for a win that took `placements` placements on a level whose perfect
 * player needs `perfect`: 3 within about twice perfect play, 2 within about
 * four times, otherwise 1.
 */
export function starsFor(placements: number, perfect: number): number {
  if (placements <= 2 * perfect + 2) return 3;
  if (placements <= 4 * perfect + 4) return 2;
  return 1;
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

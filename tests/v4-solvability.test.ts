/**
 * Gen v4 (levels 101–600): every shipped level is completable and can never
 * leave her stuck — checked with a witness that does NOT come from the
 * generator's own tools.
 *
 * The band suite counts a sim win (playtest.ts) as a solvability witness; the
 * regen test replays the recorded solution of six levels. Here, for EVERY v4
 * level:
 *  • the start is not already won, has goals, and is not stuck; a "Swap
 *    pieces?" at the start keeps the board and still offers a fitting piece;
 *  • a tiny greedy player written in this file (placements AND swaps, through
 *    the public API only) wins it, and its recorded actions replay to the same
 *    win through an undo History and through a JSON save/reload;
 *  • the stored par is a sane positive integer, and 3 stars at that par are
 *    actually reachable: some greedy sim run (swap-free, so it replays with
 *    `applyMove` alone) wins within 2·par + 2, re-checked by replaying it here.
 */
import { describe, it, expect } from 'vitest';
import {
  applyMove,
  commit,
  createHistory,
  createRng,
  GOAL,
  isLevelComplete,
  isStuck,
  LEVEL_COUNT,
  parseHistory,
  playableLevel,
  swapTray,
  undo,
  type GameState,
  type GeneratorOptions,
  type History,
  type PlayableLevel,
} from '../src/core/index.ts';
import { playRun } from '../src/core/playtest.ts';
import { anyFits } from './helpers.ts';

const FIRST_V4 = 101;
const TIMEOUT_MS = 300_000;
/** Placements the in-file greedy player may use before a level counts as not won. */
const WITNESS_CAP = 80;
/** Driver seeds tried per level (the first win is kept). */
const WITNESS_SEEDS = 6;
/** Greedy sim runs tried per level for a 3-star witness. */
const THREE_STAR_SEEDS = 40;
/** A par well past this would make 3 stars meaningless for a 7–10 move level. */
const PAR_MAX = 15;

const V4 = Array.from({ length: LEVEL_COUNT - FIRST_V4 + 1 }, (_, i) => FIRST_V4 + i);

type Action = { readonly kind: 'place'; readonly slot: number; readonly r: number; readonly c: number } | { readonly kind: 'swap' };

const goals = (s: GameState): number => s.board.filter((v) => v === GOAL).length;

/** Empty cells left in the rows/columns that still hold a goal (fewer = closer to a win). */
function goalLineGap(s: GameState): number {
  let gap = 0;
  for (let i = 0; i < 8; i++) {
    const row = s.board.slice(i * 8, i * 8 + 8);
    const col = Array.from({ length: 8 }, (_, r) => s.board[r * 8 + i]!);
    if (row.includes(GOAL)) gap += row.filter((v) => v === 0).length;
    if (col.includes(GOAL)) gap += col.filter((v) => v === 0).length;
  }
  return gap;
}

/**
 * The in-file witness player: clear the most goals, then the most lines, then
 * leave the goal lines as full as possible; ties broken by a seeded Rng. When
 * no tray piece fits it swaps (the only way out besides undo).
 */
function greedyWitness(level: PlayableLevel, seed: number): Action[] | null {
  const rng = createRng(seed);
  let s = level.start;
  const actions: Action[] = [];
  let placed = 0;
  while (!isLevelComplete(s)) {
    if (placed >= WITNESS_CAP || actions.length > WITNESS_CAP * 3) return null;
    if (isStuck(s)) {
      s = swapTray(s, level.gen);
      actions.push({ kind: 'swap' });
      continue;
    }
    let best: { a: Action; next: GameState; key: number[] } | null = null;
    for (let slot = 0; slot < 3; slot++) {
      if (!s.tray[slot]) continue;
      for (let r = 0; r < 8; r++)
        for (let c = 0; c < 8; c++) {
          const res = applyMove(s, slot, r, c, level.gen);
          if (!res.ok) continue;
          const next = res.result.state;
          const cleared = res.result.cleared.rows.length + res.result.cleared.cols.length;
          const key = [goals(s) - goals(next), cleared, -goalLineGap(next), rng.next()];
          if (!best || greater(key, best.key)) best = { a: { kind: 'place', slot, r, c }, next, key };
        }
    }
    if (!best) throw new Error(`level ${level.levelNumber}: not stuck, yet no legal placement`);
    s = best.next;
    actions.push(best.a);
    placed++;
  }
  return actions;
}

function greater(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

function replay(start: GameState, actions: readonly Action[], gen: GeneratorOptions): History {
  let h = createHistory(start);
  for (const a of actions) {
    if (a.kind === 'swap') {
      h = commit(h, swapTray(h.present, gen));
      continue;
    }
    const res = applyMove(h.present, a.slot, a.r, a.c, gen);
    if (!res.ok) throw new Error(`replay rejected ${JSON.stringify(a)}: ${res.error}`);
    h = commit(h, res.result.state);
  }
  return h;
}

describe('v4 levels never start won, never start stuck', () => {
  it('every level 101–600 is shipped, has goals, is not already complete, and its first tray fits', () => {
    expect(LEVEL_COUNT).toBe(600);
    const bad: string[] = [];
    for (const n of V4) {
      const level = playableLevel(n);
      if (!level) {
        bad.push(`${n}: not shipped`);
        continue;
      }
      if (isLevelComplete(level.start)) bad.push(`${n}: starts complete`);
      if (goals(level.start) === 0) bad.push(`${n}: no goal tiles`);
      if (isStuck(level.start) || !anyFits(level.start)) bad.push(`${n}: starts stuck`);
      if (level.start.tray.some((p) => p === null)) bad.push(`${n}: first tray has an empty slot`);
      if (level.start.score !== 0) bad.push(`${n}: score ${level.start.score}`);
    }
    expect(bad).toEqual([]);
  });

  it('a "Swap pieces?" at the start of every level keeps the board and offers a fitting piece', () => {
    const bad: string[] = [];
    for (const n of V4) {
      const level = playableLevel(n)!;
      let s = level.start;
      // Three swaps in a row: each one must still rescue.
      for (let k = 0; k < 3; k++) {
        s = swapTray(s, level.gen);
        if (!anyFits(s)) bad.push(`${n}: swap ${k + 1} offers no fitting piece`);
        if (JSON.stringify(s.board) !== JSON.stringify(level.start.board)) bad.push(`${n}: swap changed the board`);
        if (isLevelComplete(s)) bad.push(`${n}: a swap won the level`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('every v4 level is completable (independent witness)', () => {
  it('the in-file greedy player wins every level 101–600, and its actions replay to the same win through undo and save/reload', () => {
    const bad: string[] = [];
    for (const n of V4) {
      const level = playableLevel(n)!;
      // Act: find a witness (seeded; the first seed nearly always wins).
      let actions: Action[] | null = null;
      for (let k = 0; k < WITNESS_SEEDS && !actions; k++) actions = greedyWitness(level, (n * 7919 + k) >>> 0);
      if (!actions) {
        bad.push(`${n}: no witness win within ${WITNESS_CAP} placements on ${WITNESS_SEEDS} seeds`);
        continue;
      }
      // Assert: replayed on a fresh copy of the level, it wins.
      const h = replay(playableLevel(n)!.start, actions, level.gen);
      if (!isLevelComplete(h.present)) bad.push(`${n}: replay did not win`);
      // No proper prefix of the replay is already a win (the start isn't, and the win is the last action).
      if (h.past.some((s) => isLevelComplete(s))) bad.push(`${n}: won before the last action`);
      // Save/reload (JSON) of the winning history is exact.
      const reloaded = parseHistory(JSON.parse(JSON.stringify(h)));
      if (!reloaded || JSON.stringify(reloaded) !== JSON.stringify(h)) bad.push(`${n}: history did not survive save/reload`);
      // Undoing every action returns exactly to the start.
      let back = h;
      for (let i = 0; i < actions.length; i++) back = undo(back);
      if (JSON.stringify(back.present) !== JSON.stringify(level.start)) bad.push(`${n}: undo-all did not return to the start`);
    }
    expect(bad).toEqual([]);
  }, TIMEOUT_MS);
});

describe('the stored par is sane, and 3 stars at it are reachable', () => {
  it('par is a positive integer within a sane bound on every v4 level', () => {
    const bad: string[] = [];
    for (const n of V4) {
      const { par, perfect } = playableLevel(n)!;
      if (!Number.isInteger(par) || par < 1 || par > PAR_MAX) bad.push(`${n}: par ${par}`);
      if (!Number.isInteger(perfect) || perfect < 1) bad.push(`${n}: perfect ${perfect}`);
    }
    expect(bad).toEqual([]);
  });

  it('every v4 level has a replayed, swap-free win within 2·par + 2 placements (3 stars)', () => {
    const bad: string[] = [];
    for (const n of V4) {
      const level = playableLevel(n)!;
      const bar = 2 * level.par + 2;
      let witnessed = false;
      for (let k = 0; k < THREE_STAR_SEEDS && !witnessed; k++) {
        const run = playRun(level.start, level.gen, (0x3571_0000 ^ Math.imul(n, 0x9e37_79b1) ^ k) >>> 0, 1, bar);
        if (run.swaps > 0 || run.placed > bar) continue;
        // Re-check the sim's claim by replaying its placements with applyMove alone.
        let s = level.start;
        for (const m of run.moves) {
          const res = applyMove(s, m.slot, m.r, m.c, level.gen);
          if (!res.ok) throw new Error(`level ${n}: sim move rejected (${res.error})`);
          s = res.result.state;
        }
        witnessed = isLevelComplete(s) && run.moves.length <= bar;
      }
      if (!witnessed) bad.push(`${n}: no 3-star (<= ${bar}) witness in ${THREE_STAR_SEEDS} greedy runs (par ${level.par})`);
    }
    expect(bad).toEqual([]);
  }, TIMEOUT_MS);
});

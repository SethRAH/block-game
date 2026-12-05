/**
 * playtest.ts — a seeded simulated YOUNG player (pure; no DOM, storage or
 * timers): the "does this level drag?" yardstick. createLevel playtests every
 * candidate layout with it, and the anti-slog test (tests/invariants.test.ts)
 * replays it on unseen seeds.
 *
 * Model of a young player: on each placement, with probability `focus` she
 * makes the best-looking move (see {@link moveValue}), otherwise she drops a
 * random tray piece at a random legal spot. When stuck she swaps (a swap is
 * not a placement).
 * `focus = 0` is a purely random player; `focus = 1` is greedy.
 */
import { BOARD_SIZE } from './constants.ts';
import {
  applyMove,
  GOAL,
  isLevelComplete,
  isStuck,
  swapTray,
  type GameState,
  type GeneratorOptions,
} from './game.ts';
import { placements } from './grid.ts';
import { createRng } from './rng.ts';
import type { SolverMove } from './solver.ts';

interface Candidate {
  readonly slot: number;
  readonly r: number;
  readonly c: number;
}

/**
 * How good a placement looks to her, compared lexicographically: goal tiles
 * it clears, lines it clears, then how much of the goal lines' remaining
 * holes it fills. Computed without copying the board.
 */
function moveValue(s: GameState, m: Candidate): [number, number, number] {
  const piece = s.tray[m.slot]!;
  const filled = new Set(piece.cells.map((p) => (m.r + p.r) * BOARD_SIZE + (m.c + p.c)));
  const at = (r: number, c: number) => filled.has(r * BOARD_SIZE + c) || s.board[r * BOARD_SIZE + c] !== 0;
  const cleared = new Set<number>();
  let lines = 0;
  for (let i = 0; i < BOARD_SIZE; i++) {
    let row = true;
    let col = true;
    for (let j = 0; j < BOARD_SIZE; j++) {
      if (!at(i, j)) row = false;
      if (!at(j, i)) col = false;
    }
    if (row) {
      lines++;
      for (let j = 0; j < BOARD_SIZE; j++) cleared.add(i * BOARD_SIZE + j);
    }
    if (col) {
      lines++;
      for (let j = 0; j < BOARD_SIZE; j++) cleared.add(j * BOARD_SIZE + i);
    }
  }
  let goals = 0;
  for (const i of cleared) if (s.board[i] === GOAL) goals++;
  // Progress: for each goal line the piece touches, the fraction of that
  // line's remaining hole it fills (so finishing a nearly-full line wins).
  let progress = 0;
  for (const row of [true, false]) {
    const touched = new Map<number, number>();
    for (const p of piece.cells) {
      const line = row ? m.r + p.r : m.c + p.c;
      touched.set(line, (touched.get(line) ?? 0) + 1);
    }
    for (const [line, added] of touched) {
      let empty = 0;
      let goal = false;
      for (let j = 0; j < BOARD_SIZE; j++) {
        const v = s.board[row ? line * BOARD_SIZE + j : j * BOARD_SIZE + line];
        if (v === 0) empty++;
        if (v === GOAL) goal = true;
      }
      if (goal) progress += added / empty;
    }
  }
  return [goals, lines, progress];
}

function better(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** One simulated playthrough, in detail. */
export interface PlayRun {
  /** Placements made (`cap + 1` if the level was not finished within `cap`). */
  readonly placed: number;
  /** Swaps made (each when stuck; a swap is not a placement). */
  readonly swaps: number;
  /**
   * The placements, in order. When `swaps === 0` and the run finished, this
   * replays with `applyMove` alone, so it is a solvability WITNESS.
   */
  readonly moves: readonly SolverMove[];
}

/**
 * {@link playLevel}, but reporting swaps and the moves made. Same driver RNG
 * stream, so `playRun(...).placed === playLevel(...)` for the same arguments.
 */
export function playRun(
  start: GameState,
  gen: GeneratorOptions,
  driverSeed: number,
  focus: number,
  cap = 200,
): PlayRun {
  void [start, gen, driverSeed, focus, cap];
  throw new Error('not implemented (API freeze)');
}

/**
 * Play `start` to completion. Returns the number of placements it took, or
 * `cap + 1` if the level was not finished within `cap` placements.
 */
export function playLevel(
  start: GameState,
  gen: GeneratorOptions,
  driverSeed: number,
  focus: number,
  cap = 200,
): number {
  const rng = createRng(driverSeed);
  let s = start;
  let placed = 0;
  while (!isLevelComplete(s)) {
    if (placed >= cap) return cap + 1;
    if (isStuck(s)) {
      s = swapTray(s, gen);
      continue;
    }
    const moves: Candidate[] = [];
    s.tray.forEach((p, slot) => {
      if (p) for (const { r, c } of placements(s.board, p)) moves.push({ slot, r, c });
    });
    let move = rng.pick(moves);
    if (rng.next() < focus) {
      rng.shuffle(moves); // break ties at random, not by board position
      let best = [0, 0, 0];
      for (const m of moves) {
        const v = moveValue(s, m);
        if (better(v, best)) {
          best = v;
          move = m;
        }
      }
    }
    const res = applyMove(s, move.slot, move.r, move.c, gen);
    if (!res.ok) throw new Error(`sim chose an illegal move: ${res.error}`);
    s = res.result.state;
    placed++;
  }
  return placed;
}

/**
 * Whether a GREEDY player (focus 1) wins `s` within `moves` placements
 * however she breaks ties: every best-looking move ({@link moveValue}) is
 * tried, depth first. For small, fully scripted levels (the v3 warm-up), where
 * it proves a level has no tempting wrong fit. A swap is a dead end here.
 */
export function greedyAlwaysWins(s: GameState, gen: GeneratorOptions, moves: number): boolean {
  if (isLevelComplete(s)) return true;
  if (moves === 0 || isStuck(s)) return false;
  let best: Candidate[] = [];
  let bestValue = [0, 0, 0];
  s.tray.forEach((p, slot) => {
    if (!p) return;
    for (const { r, c } of placements(s.board, p)) {
      const m = { slot, r, c };
      const v = moveValue(s, m);
      if (better(v, bestValue)) {
        bestValue = v;
        best = [m];
      } else if (best.length > 0 && !better(bestValue, v)) best.push(m);
    }
  });
  // No move looks good at all: she would play at random, so no guarantee.
  if (best.length === 0) return false;
  return best.every((m) => {
    const res = applyMove(s, m.slot, m.r, m.c, gen);
    return res.ok && greedyAlwaysWins(res.result.state, gen, moves - 1);
  });
}

/** The q-quantile (0..1) of `xs`, nearest-rank. */
export function quantile(xs: readonly number[], q: number): number {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

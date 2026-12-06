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

/** Per-state line counts, so each candidate move is scored without scanning the board. */
interface LineStats {
  readonly rowEmpty: readonly number[];
  readonly colEmpty: readonly number[];
  readonly rowGoals: readonly number[];
  readonly colGoals: readonly number[];
}

function lineStats(board: GameState['board']): LineStats {
  const rowEmpty = new Array<number>(BOARD_SIZE).fill(0);
  const colEmpty = new Array<number>(BOARD_SIZE).fill(0);
  const rowGoals = new Array<number>(BOARD_SIZE).fill(0);
  const colGoals = new Array<number>(BOARD_SIZE).fill(0);
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const v = board[r * BOARD_SIZE + c];
      if (v === 0) {
        rowEmpty[r]!++;
        colEmpty[c]!++;
      } else if (v === GOAL) {
        rowGoals[r]!++;
        colGoals[c]!++;
      }
    }
  }
  return { rowEmpty, colEmpty, rowGoals, colGoals };
}

/**
 * How good a placement looks to her, compared lexicographically: goal tiles
 * it clears, lines it clears, then how much of the goal lines' remaining
 * holes it fills. `m` must be a LEGAL placement (on empty cells); `st` is
 * {@link lineStats} of `s.board`. Computed without copying the board.
 */
function moveValue(s: GameState, m: Candidate, st: LineStats): [number, number, number] {
  const piece = s.tray[m.slot]!;
  const rowAdded = new Map<number, number>();
  const colAdded = new Map<number, number>();
  for (const p of piece.cells) {
    rowAdded.set(m.r + p.r, (rowAdded.get(m.r + p.r) ?? 0) + 1);
    colAdded.set(m.c + p.c, (colAdded.get(m.c + p.c) ?? 0) + 1);
  }
  // A line clears when the piece fills all its empty cells (it only covers empty ones).
  const fullRows: number[] = [];
  const fullCols: number[] = [];
  for (const [r, added] of rowAdded) if (st.rowEmpty[r] === added) fullRows.push(r);
  for (const [c, added] of colAdded) if (st.colEmpty[c] === added) fullCols.push(c);
  // Goal tiles cleared: those in full rows plus full columns, minus the crossings counted twice.
  let goals = 0;
  for (const r of fullRows) goals += st.rowGoals[r]!;
  for (const c of fullCols) goals += st.colGoals[c]!;
  for (const r of fullRows) for (const c of fullCols) if (s.board[r * BOARD_SIZE + c] === GOAL) goals--;
  // Progress: for each goal line the piece touches, the fraction of that
  // line's remaining hole it fills (so finishing a nearly-full line wins).
  let progress = 0;
  for (const [r, added] of rowAdded) if (st.rowGoals[r]! > 0) progress += added / st.rowEmpty[r]!;
  for (const [c, added] of colAdded) if (st.colGoals[c]! > 0) progress += added / st.colEmpty[c]!;
  return [goals, fullRows.length + fullCols.length, progress];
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
 * One state reached by the simulated player, with what every run from it can
 * share: whether it is won / stuck, its legal moves, their values, and the
 * states each move (or the swap) leads to. Everything here is a pure function
 * of the state, so sharing it never changes a run.
 */
interface SimNode {
  readonly s: GameState;
  readonly won: boolean;
  readonly stuck: boolean;
  options?: Candidate[];
  st?: LineStats;
  values?: Map<Candidate, [number, number, number]>;
  next?: Map<number, SimNode>;
}

/**
 * The tree of states the runs of ONE level start have reached. Calibration
 * plays hundreds of runs from the same start, and they share most of their
 * early states (greedy runs differ only in tie-breaks), so each state's moves,
 * values and successors are computed once. Reset whenever a different start
 * (or generator option object) is played; bounded in size.
 */
let simTree: { start: GameState; gen: GeneratorOptions; root: SimNode; size: number } | null = null;
const SIM_TREE_MAX = 250_000;
const SWAP_KEY = -1;

function simNode(s: GameState): SimNode {
  const won = isLevelComplete(s);
  return { s, won, stuck: !won && isStuck(s) };
}

function rootFor(start: GameState, gen: GeneratorOptions): SimNode {
  if (!simTree || simTree.start !== start || simTree.gen !== gen) {
    simTree = { start, gen, root: simNode(start), size: 1 };
  }
  return simTree.root;
}

function successor(node: SimNode, key: number, make: () => GameState): SimNode {
  const known = node.next?.get(key);
  if (known) return known;
  const child = simNode(make());
  if (simTree && simTree.size < SIM_TREE_MAX) {
    (node.next ??= new Map()).set(key, child);
    simTree.size++;
  }
  return child;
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
  const rng = createRng(driverSeed);
  let node = rootFor(start, gen);
  let swaps = 0;
  const moves: SolverMove[] = [];
  while (!node.won) {
    if (moves.length >= cap) return { placed: cap + 1, swaps, moves };
    const s = node.s;
    if (node.stuck) {
      node = successor(node, SWAP_KEY, () => swapTray(s, gen));
      swaps++;
      continue;
    }
    if (!node.options) {
      const options: Candidate[] = [];
      s.tray.forEach((p, slot) => {
        if (p) for (const { r, c } of placements(s.board, p)) options.push({ slot, r, c });
      });
      node.options = options;
    }
    let move = rng.pick(node.options);
    if (rng.next() < focus) {
      // Break ties at random, not by board position (a shuffled copy: the
      // permutation depends only on the length and the rng).
      const order = rng.shuffle(node.options.slice());
      const st = (node.st ??= lineStats(s.board));
      const values = (node.values ??= new Map());
      let best = [0, 0, 0];
      for (const m of order) {
        let v = values.get(m);
        if (!v) {
          v = moveValue(s, m, st);
          values.set(m, v);
        }
        if (better(v, best)) {
          best = v;
          move = m;
        }
      }
    }
    const m = move;
    node = successor(node, (m.slot * BOARD_SIZE + m.r) * BOARD_SIZE + m.c, () => {
      const res = applyMove(s, m.slot, m.r, m.c, gen);
      if (!res.ok) throw new Error(`sim chose an illegal move: ${res.error}`);
      return res.result.state;
    });
    moves.push({ slot: m.slot, r: m.r, c: m.c });
  }
  return { placed: moves.length, swaps, moves };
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
  return playRun(start, gen, driverSeed, focus, cap).placed;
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
  const st = lineStats(s.board);
  s.tray.forEach((p, slot) => {
    if (!p) return;
    for (const { r, c } of placements(s.board, p)) {
      const m = { slot, r, c };
      const v = moveValue(s, m, st);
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

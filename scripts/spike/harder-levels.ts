/**
 * ⚠️ SPIKE — throwaway measurement harness for "harder levels (101+)". NOT
 * wired into the app, the prebuilt table or `npm run levels`; nothing in
 * src/ imports it. It does not change level generation or LEVEL_GEN_VERSION.
 *
 * It generates candidate levels for level numbers 101+ at chosen LEVER
 * settings (a parameterised copy of levels.ts construction + a solver copy
 * with a configurable search budget), then measures the guardrail bands on
 * seeds the construction never saw:
 *   • anti-slog: half-focused sim (focus .5) median / p90 placements
 *   • swaps: p90 swaps per run (half-focused sim)
 *   • 3-star rates under the EXISTING starsFor(), with par taken from the
 *     sim spread (calibration seeds), for the greedy (focus 1) and
 *     half-focused sims
 *   • perfect moves (solver, budgeted BFS)
 *
 * Run:  node --experimental-strip-types --no-warnings scripts/spike/harder-levels.ts <curve> <firstStage> <lastStage> [out.json]
 * Fully deterministic: every RNG is seeded from the level number.
 */
import { writeFileSync } from 'node:fs';
import { BOARD_SIZE, TRAY_SIZE } from '../../src/core/constants.ts';
import {
  applyMove,
  isLevelComplete,
  isStuck,
  swapTray,
  type Cell,
  type ClearedLines,
  type Coord,
  type GameState,
  type GeneratorOptions,
  type Piece,
  type TraySlot,
} from '../../src/core/game.ts';
import { drawTray } from '../../src/core/generator.ts';
import { emptyBoard, findFullLines, placements } from '../../src/core/grid.ts';
import { levelSeed } from '../../src/core/levels.ts';
import { GOAL, PALETTE_SIZE, PIECES } from '../../src/core/pieces.ts';
import { quantile } from '../../src/core/playtest.ts';
import { createRng, type Rng } from '../../src/core/rng.ts';
import { starsFor } from '../../src/core/stars.ts';

// ── Levers ──────────────────────────────────────────────────────────────────

export interface Levers {
  lines: number; // target lines
  cross: number; // of which cross the others
  holes: [number, number];
  bigGaps: number; // two-piece gaps (0..2)
  scripted: number; // first-tray hole pieces
  moves: [number, number]; // perfect-move window
  tier: number; // 0..2 hole-family tier
  generosity: number;
  goalBias: number;
  /** Intersection of a row and a column target must be a TILE (so clearing one first costs the other). */
  crossTile?: boolean;
}

const FAMILY_TIERS = [
  ['dot', 'line2', 'line3', 'square', 'L', 'J', 'T'],
  ['dot', 'line2', 'line3', 'line4', 'square', 'L', 'J', 'T'],
  ['dot', 'line2', 'line3', 'line4', 'line5', 'square', 'L', 'J', 'T', 'S', 'Z'],
];

// ── Solver (copy of solver.ts with a budget parameter) ───────────────────────

interface Move {
  slot: number;
  r: number;
  c: number;
}
const stateKey = (s: GameState): string =>
  `${s.board.join('')}|${s.tray.map((p) => p?.id ?? '-').join(',')}|${s.rngState}`;

export function candidateMoves(s: GameState, targets: ClearedLines): Move[] {
  const goalRows = new Set<number>();
  const goalCols = new Set<number>();
  s.board.forEach((v, i) => {
    if (v !== GOAL) return;
    const r = Math.floor(i / BOARD_SIZE);
    const c = i % BOARD_SIZE;
    if (targets.rows.includes(r)) goalRows.add(r);
    if (targets.cols.includes(c)) goalCols.add(c);
  });
  const rowEmpty = new Array<number>(BOARD_SIZE).fill(0);
  const colEmpty = new Array<number>(BOARD_SIZE).fill(0);
  s.board.forEach((v, i) => {
    if (v !== 0) return;
    rowEmpty[Math.floor(i / BOARD_SIZE)]!++;
    colEmpty[i % BOARD_SIZE]!++;
  });
  const onTarget = (r: number, c: number) => targets.rows.includes(r) || targets.cols.includes(c);
  const onGoalLine = (r: number, c: number) => goalRows.has(r) || goalCols.has(c);
  const finishes = (cells: ReadonlyArray<readonly [number, number]>) => {
    const check = (row: boolean, lines: ReadonlySet<number>) => {
      for (const line of lines) {
        const added = cells.filter(([y, x]) => (row ? y : x) === line).length;
        if (added > 0 && added === (row ? rowEmpty : colEmpty)[line]) return true;
      }
      return false;
    };
    return check(true, goalRows) || check(false, goalCols);
  };
  const holeMoves: Move[] = [];
  const dumps: Move[] = [];
  const seen = new Set<string>();
  s.tray.forEach((piece, slot) => {
    if (!piece || seen.has(piece.id)) return;
    seen.add(piece.id);
    const spots = placements(s.board, piece);
    const cellsAt = (r: number, c: number) => piece.cells.map((p) => [r + p.r, c + p.c] as const);
    const holes = spots.filter(({ r, c }) => {
      const cells = cellsAt(r, c);
      if (!cells.some(([y, x]) => onGoalLine(y, x))) return false;
      return cells.every(([y, x]) => onTarget(y, x)) || finishes(cells);
    });
    for (const { r, c } of holes) holeMoves.push({ slot, r, c });
    if (holes.length > 0) return;
    const dump =
      spots.find(({ r, c }) => cellsAt(r, c).every(([y, x]) => !onTarget(y, x))) ??
      spots.find(({ r, c }) => cellsAt(r, c).every(([y, x]) => !onGoalLine(y, x)));
    if (dump) dumps.push({ slot, ...dump });
  });
  return holeMoves.length > 0 ? holeMoves : dumps;
}

/** BFS shortest win; null = none within maxMoves, 'budget' = gave up. */
export function solve(
  start: GameState,
  gen: GeneratorOptions,
  targets: ClearedLines,
  maxMoves: number,
  budget: number,
): Move[] | null | 'budget' {
  let frontier: Array<{ s: GameState; path: Move[] }> = [{ s: start, path: [] }];
  const seen = new Set<string>([stateKey(start)]);
  for (let depth = 0; depth < maxMoves && frontier.length > 0; depth++) {
    const next: typeof frontier = [];
    for (const { s, path } of frontier) {
      for (const m of candidateMoves(s, targets)) {
        const res = applyMove(s, m.slot, m.r, m.c, gen);
        if (!res.ok) continue;
        const after = res.result.state;
        const route = [...path, m];
        if (isLevelComplete(after)) return route;
        if (isStuck(after)) continue;
        const key = stateKey(after);
        if (seen.has(key)) continue;
        seen.add(key);
        if (seen.size > budget) return 'budget';
        next.push({ s: after, path: route });
      }
    }
    frontier = next;
  }
  return null;
}

// ── Sim player (copy of playtest.ts that also counts swaps) ─────────────────

export function moveValue(s: GameState, m: Move): [number, number, number] {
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
const better = (a: readonly number[], b: readonly number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
};

export function sim(
  start: GameState,
  gen: GeneratorOptions,
  driverSeed: number,
  focus: number,
  cap = 200,
): { placed: number; swaps: number } {
  const rng = createRng(driverSeed);
  let s = start;
  let placed = 0;
  let swaps = 0;
  while (!isLevelComplete(s)) {
    if (placed >= cap) return { placed: cap + 1, swaps };
    if (isStuck(s)) {
      s = swapTray(s, gen);
      swaps++;
      continue;
    }
    const moves: Move[] = [];
    s.tray.forEach((p, slot) => {
      if (p) for (const { r, c } of placements(s.board, p)) moves.push({ slot, r, c });
    });
    let move = rng.pick(moves);
    if (rng.next() < focus) {
      rng.shuffle(moves);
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
    if (!res.ok) throw new Error(res.error);
    s = res.result.state;
    placed++;
  }
  return { placed, swaps };
}

// ── Construction (parameterised copy of levels.ts) ──────────────────────────

interface Hole {
  piece: Piece;
  r: number;
  c: number;
}
const idx = (r: number, c: number) => r * BOARD_SIZE + c;
const onBoard = (r: number, c: number) => r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE;
const familyOf = (p: Piece) => p.id.replace(/-\d+$/, '');
const NEIGHBOURS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const holeCells = (h: Hole): Coord[] => h.piece.cells.map((p) => ({ r: h.r + p.r, c: h.c + p.c }));
function shapeKey(cells: readonly Coord[]): string {
  const minR = Math.min(...cells.map((p) => p.r));
  const minC = Math.min(...cells.map((p) => p.c));
  return cells
    .map((p) => (p.r - minR) * BOARD_SIZE + (p.c - minC))
    .sort((a, b) => a - b)
    .join(',');
}
const SHAPE_KEYS = new Set(PIECES.map((p) => shapeKey(p.cells)));

function pickLines(k: number, block: boolean, rng: Rng): number[] {
  if (k === 0) return [];
  if (block) {
    const first = rng.int(0, BOARD_SIZE - k);
    return Array.from({ length: k }, (_, j) => first + j);
  }
  return rng.shuffle([...Array(BOARD_SIZE).keys()]).slice(0, k).sort((a, b) => a - b);
}

function pickTargets(L: Levers, rng: Rng): ClearedLines {
  const main = pickLines(L.lines - L.cross, rng.next() < 0.5, rng);
  const cross = pickLines(L.cross, false, rng);
  return rng.next() < 0.5 ? { rows: main, cols: cross } : { rows: cross, cols: main };
}

function tryCarve(targets: ClearedLines, families: Piece[][], L: Levers, rng: Rng): Hole[][] | null {
  const onTarget = (p: Coord) => targets.rows.includes(p.r) || targets.cols.includes(p.c);
  const isCross = (p: Coord) => targets.rows.includes(p.r) && targets.cols.includes(p.c);
  const taken = new Set<number>();
  const near = new Set<number>();
  const fits = (h: Hole, ok: (i: number) => boolean) =>
    holeCells(h).every((p) => onTarget(p) && ok(idx(p.r, p.c)) && !(L.crossTile && isCross(p)));
  const spotsFor = (piece: Piece, ok: (i: number) => boolean): Hole[] => {
    const out: Hole[] = [];
    for (let r = 0; r <= BOARD_SIZE - piece.h; r++)
      for (let c = 0; c <= BOARD_SIZE - piece.w; c++) if (fits({ piece, r, c }, ok)) out.push({ piece, r, c });
    return out;
  };
  const claim = (hs: readonly Hole[]) => {
    for (const p of hs.flatMap(holeCells)) {
      taken.add(idx(p.r, p.c));
      for (const [dr, dc] of NEIGHBOURS) if (onBoard(p.r + dr, p.c + dc)) near.add(idx(p.r + dr, p.c + dc));
    }
  };
  const randomSpot = (ok: (i: number) => boolean, extra: (h: Hole) => boolean = () => true): Hole | null => {
    const options = families
      .map((fam) => fam.map((piece) => spotsFor(piece, ok).filter(extra)).filter((s) => s.length > 0))
      .filter((fam) => fam.length > 0);
    return options.length === 0 ? null : rng.pick(rng.pick(rng.pick(options)));
  };
  const groups: Hole[][] = [];
  for (let g = 0; g < L.bigGaps; g++) {
    const a = randomSpot((i) => !near.has(i));
    if (!a) return null;
    const aCells = new Set(holeCells(a).map((p) => idx(p.r, p.c)));
    const touches = (h: Hole) =>
      holeCells(h).some((p) =>
        NEIGHBOURS.some(([dr, dc]) => onBoard(p.r + dr, p.c + dc) && aCells.has(idx(p.r + dr, p.c + dc))),
      );
    const b = randomSpot((i) => !aCells.has(i) && !near.has(i), touches);
    if (!b) return null;
    if (SHAPE_KEYS.has(shapeKey([...holeCells(a), ...holeCells(b)]))) return null;
    groups.push([a, b]);
    claim([a, b]);
  }
  const count = rng.int(L.holes[0], L.holes[1]);
  for (let k = 0; k < count; k++) {
    const h = randomSpot((i) => !near.has(i));
    if (!h) return null;
    groups.push([h]);
    claim([h]);
  }
  const lines = [
    ...targets.rows.map((r) => (p: Coord) => p.r === r),
    ...targets.cols.map((c) => (p: Coord) => p.c === c),
  ];
  for (const inLine of lines) {
    const cells = [...Array(BOARD_SIZE * BOARD_SIZE).keys()]
      .map((i) => ({ r: Math.floor(i / BOARD_SIZE), c: i % BOARD_SIZE }))
      .filter(inLine);
    const holesIn = cells.filter((p) => taken.has(idx(p.r, p.c))).length;
    if (holesIn === 0 || holesIn === BOARD_SIZE) return null;
  }
  return groups;
}

function fillTiles(targets: ClearedLines, holeSet: ReadonlySet<number>, rng: Rng): Cell[] {
  const board: Cell[] = emptyBoard().slice();
  const lines = [
    ...targets.rows.map((r) => Array.from({ length: BOARD_SIZE }, (_, j) => idx(r, j))),
    ...targets.cols.map((c) => Array.from({ length: BOARD_SIZE }, (_, j) => idx(j, c))),
  ];
  const goals = new Set<number>();
  const tiles = new Set<number>();
  for (const line of lines) {
    const free = line.filter((i) => !holeSet.has(i));
    free.forEach((i) => tiles.add(i));
    const n = rng.int(1, Math.min(3, free.length));
    rng.shuffle(free).slice(0, n).forEach((i) => goals.add(i));
  }
  for (const i of [...tiles].sort((a, b) => a - b)) board[i] = goals.has(i) ? GOAL : rng.int(1, PALETTE_SIZE);
  return board;
}

// ── Measurement ─────────────────────────────────────────────────────────────

/** Construction-time filters (on CALIBRATION seeds; evaluation uses fresh ones). */
export interface Filters {
  calRuns: number;
  slogMedian: number; // half-focused calibration median must be <= this
  slogP90: number;
  swapP90: number;
  budget: number; // solver state budget
  maxCandidates: number;
  requireParFit: boolean;
  /** Reject a layout if any calibration sim finishes in fewer than the move window's floor (the solver's count is not a true minimum). */
  trueMin: boolean;
  /** Calibration star bands are shrunk by this margin (each side) so the fresh-seed evaluation lands inside the real band. */
  starMargin: number;
}

export interface LevelReport {
  n: number;
  stage: number;
  pos: number;
  perfect: number;
  bestSeen: number;
  calBest?: number;
  greedyGap?: number;
  parFit: boolean;
  par: number;
  candidates: number;
  budgetHits: number;
  ms: number;
  half: { median: number; p90: number; swapP90: number; swapMean: number; three: number };
  greedy: { median: number; p90: number; three: number; swapP90: number };
  ok: boolean;
  why?: Record<string, number>;
}

const NO_SOLVER = process.env.SOLVER === '0';
const SWAP_CAL_FRAC = Number(process.env.SWAP_FRAC ?? 0.1);
const runSeed = (base: number, k: number) => (base ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0;

/**
 * Par from the sim spread: the par whose 3-star bar (2·par+2, the EXISTING
 * starsFor rule) puts the greedy calibration runs nearest 40–70% and the
 * half-focused ones nearest 15–40% (ties → nearest the band centres).
 * Returns the par and whether both bands were met on calibration.
 */
export function parFromSpread(greedyRuns: number[], halfRuns: number[], margin = 0): { par: number; fits: boolean } {
  const rate = (xs: number[], p: number) => xs.filter((x) => starsFor(x, p) === 3).length / xs.length;
  const miss = (v: number, lo: number, hi: number) => (v < lo ? lo - v : v > hi ? v - hi : 0);
  let best = { par: 1, fits: false, cost: Infinity };
  for (let p = 1; p <= 60; p++) {
    const g = rate(greedyRuns, p);
    const h = rate(halfRuns, p);
    const m = miss(g, 0.4 + margin, 0.7 - margin) + miss(h, 0.15 + margin, 0.4 - margin);
    const cost = m * 100 + Math.abs(g - 0.55) + Math.abs(h - 0.275);
    if (cost < best.cost) best = { par: p, fits: m === 0, cost };
  }
  return { par: best.par, fits: best.fits };
}

export function buildAndMeasure(
  n: number,
  stage: number,
  pos: number,
  L: Levers,
  F: Filters,
  evalRuns: number,
): LevelReport {
  const t0 = performance.now();
  const gen: GeneratorOptions = { generosity: L.generosity, goalBias: L.goalBias };
  const seed = levelSeed(n) ^ 0x5b1ce; // spike: distinct from prod seeds
  const rng = createRng(seed);
  const families = FAMILY_TIERS[L.tier]!.map((f) => PIECES.filter((p) => familyOf(p) === f));
  let budgetHits = 0;
  const why: Record<string, number> = {};
  const rej = (k: string) => { why[k] = (why[k] ?? 0) + 1; };
  for (let tries = 0; tries < F.maxCandidates; ) {
    const targets = pickTargets(L, rng);
    for (let a = 0; a < 40 && tries < F.maxCandidates; a++, tries++) {
      const groups = tryCarve(targets, families, L, rng);
      if (!groups) { rej('carve'); continue; }
      const singles = groups.filter((g) => g.length === 1).map((g) => g[0]!);
      const holeSet = new Set(groups.flat().flatMap(holeCells).map((p) => idx(p.r, p.c)));
      const board = fillTiles(targets, holeSet, rng);
      const full = findFullLines(board);
      if (full.rows.length + full.cols.length > 0) throw new Error('complete line at start');
      const drawn = drawTray(board, rng, gen);
      const scripted = rng.shuffle(singles.slice()).slice(0, L.scripted).map((h) => h.piece);
      const tray: TraySlot[] = rng.shuffle([...scripted, ...drawn.slice(scripted.length)]);
      if (tray.length !== TRAY_SIZE) continue;
      const start: GameState = { board, tray, score: 0, seed, rngState: rng.getState() };
      // SOLVER=0: no BFS; the best calibration sim run is the solvability witness and the move window applies to it.
      const sol = NO_SOLVER ? new Array<Move>(99) : solve(start, gen, targets, L.moves[1], F.budget);
      if (sol === 'budget') {
        budgetHits++; rej('budget');
        continue;
      }
      if (!sol) { rej('noSolution<=max'); continue; }
      if (!NO_SOLVER && sol.length < L.moves[0]) { rej('tooShort'); continue; }
      // calibration playtest (seeds A)
      // (early exit, like playsBriskly: stop once the bars can no longer be met)
      const calHalf: Array<{ placed: number; swaps: number }> = [];
      let slow = 0, draggy = 0, swappy = 0, dead = false;
      for (let k = 0; k < F.calRuns && !dead; k++) {
        const x = sim(start, gen, runSeed(seed, k), 0.5, F.slogP90 + 10);
        calHalf.push(x);
        if (x.placed > F.slogMedian) slow++;
        if (x.placed > F.slogP90) draggy++;
        if (x.swaps > F.swapP90) swappy++;
        dead = slow > F.calRuns / 2 || draggy > F.calRuns / 10 || swappy > F.calRuns * SWAP_CAL_FRAC;
      }
      if (dead) { rej(slow > F.calRuns / 2 ? 'slogMedian' : draggy > F.calRuns / 10 ? 'slogP90' : 'swaps'); continue; }
      const calPlaced = calHalf.map((x) => x.placed);
      const calGreedy = Array.from({ length: F.calRuns }, (_, k) => sim(start, gen, runSeed(seed ^ 0xabc, k), 1).placed);
      const calBest = Math.min(sol.length, ...calGreedy, ...calPlaced);
      if (F.trueMin && calBest < L.moves[0]) { rej('simBeatsFloor'); continue; }
      if (NO_SOLVER && calBest > L.moves[1]) { rej('witnessTooLong'); continue; }
      const { par, fits } = parFromSpread(calGreedy, calPlaced, F.starMargin);
      if (F.requireParFit && !fits) { rej('starsNoPar'); continue; }
      // evaluation (fresh seeds B)
      const half = Array.from({ length: evalRuns }, (_, k) => sim(start, gen, runSeed(seed ^ 0x77777, k), 0.5));
      const greedy = Array.from({ length: evalRuns }, (_, k) => sim(start, gen, runSeed(seed ^ 0x99999, k), 1));
      const three = (xs: { placed: number }[]) => xs.filter((x) => starsFor(x.placed, par) === 3).length / xs.length;
      const hp = half.map((x) => x.placed);
      const gp = greedy.map((x) => x.placed);
      return {
        n,
        stage,
        pos,
        // In SOLVER=0 mode, still ask the BFS (window hi, same budget) for a side measurement: -1 = could not confirm.
        perfect: NO_SOLVER ? (() => { const x = solve(start, gen, targets, Math.max(L.moves[1], 12), F.budget); return Array.isArray(x) ? x.length : -1; })() : sol.length,
        calBest,
        greedyGap: 0,
        bestSeen: Math.min(sol.length, ...gp, ...hp),
        parFit: fits,
        par,
        candidates: tries + 1,
        budgetHits,
        ms: Math.round(performance.now() - t0),
        half: {
          median: quantile(hp, 0.5),
          p90: quantile(hp, 0.9),
          swapP90: quantile(half.map((x) => x.swaps), 0.9),
          swapMean: half.reduce((a, x) => a + x.swaps, 0) / half.length,
          three: three(half),
        },
        greedy: {
          median: quantile(gp, 0.5),
          p90: quantile(gp, 0.9),
          three: three(greedy),
          swapP90: quantile(greedy.map((x) => x.swaps), 0.9),
        },
        ok: true,
      };
    }
  }
  return {
    n, stage, pos, perfect: -1, bestSeen: -1, parFit: false, par: -1, candidates: F.maxCandidates, budgetHits,
    ms: Math.round(performance.now() - t0),
    half: { median: -1, p90: -1, swapP90: -1, swapMean: -1, three: -1 },
    greedy: { median: -1, p90: -1, three: -1, swapP90: -1 },
    ok: false,
    why,
  } as LevelReport;
}

// ── Lever curves to sweep ───────────────────────────────────────────────────

/** `k` = stages past stage 20 (0 = stage 21 = levels 101–105); `pos` 1..5. */
export type Curve = (k: number, pos: number) => Levers;

export const CURVES: Record<string, Curve> = {
  /** Today's L4/L5 settings, for a baseline. */
  today: (_k, pos) =>
    pos <= 3
      ? { lines: 3, cross: 1, holes: [3, 3], bigGaps: 0, scripted: 2, moves: [6, 7], tier: 2, generosity: 3.5, goalBias: 12 }
      : { lines: 3, cross: 1, holes: [2, 2], bigGaps: 1, scripted: 0, moves: [8, 9], tier: 2, generosity: 4, goalBias: 14 },
};

/** A parametric family: everything the sweep varies, per stage position. */
export function makeCurve(o: {
  goalBias: number[]; // per pos
  generosity: number[];
  scripted: number[];
  moves: Array<[number, number]>;
  lines: number[];
  cross: number[];
  holes: Array<[number, number]>;
  bigGaps: number[];
  crossTile: boolean;
  floorStep?: number; // + perfect moves per this many stages (raises the floor)
  floorMax?: number;
  capLo?: number;
}): Curve {
  return (k, pos) => {
    const i = pos - 1;
    const bump = o.floorStep ? Math.min(o.floorMax ?? 2, Math.floor(k / o.floorStep)) : 0;
    const [lo, hi] = o.moves[i]!;
    return {
      lines: o.lines[i]!,
      cross: o.cross[i]!,
      holes: o.holes[i]!,
      bigGaps: o.bigGaps[i]!,
      scripted: o.scripted[i]!,
      moves: [Math.min(lo + bump, o.capLo ?? 12), Math.min(hi + bump, 12)],
      tier: 2,
      generosity: o.generosity[i]!,
      goalBias: o.goalBias[i]!,
      crossTile: o.crossTile,
    };
  };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('harder-levels.ts')) {
  const [, , name = 'today', a = '21', b = '28', out, configJson] = process.argv;
  const curve = configJson ? makeCurve(JSON.parse(configJson)) : CURVES[name];
  if (!curve) throw new Error(`no curve ${name}`);
  const F: Filters = {
    calRuns: Number(process.env.CAL ?? 40),
    trueMin: process.env.TRUEMIN === '1',
    starMargin: Number(process.env.MARGIN ?? 0),
    slogMedian: Number(process.env.SLOG_MED ?? 17),
    slogP90: Number(process.env.SLOG_P90 ?? 30),
    swapP90: Number(process.env.SWAP_P90 ?? 2),
    budget: Number(process.env.BUDGET ?? 6000),
    maxCandidates: Number(process.env.MAXC ?? 1500),
    requireParFit: process.env.PARFIT === '1',
  };
  const reports: LevelReport[] = [];
  for (let stage = Number(a); stage <= Number(b); stage++) {
    for (const pos of (process.env.POS ?? "1,2,3,4,5").split(",").map(Number)) {
      const n = (stage - 1) * 5 + pos;
      const r = buildAndMeasure(n, stage, pos, curve(stage - 21, pos), F, 100);
      reports.push(r);
      console.log(JSON.stringify(r));
    }
  }
  if (out) writeFileSync(out, JSON.stringify(reports, null, 1));
}

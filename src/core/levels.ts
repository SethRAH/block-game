/**
 * levels.ts — seeded level GENERATION (pure; no DOM, storage or timers).
 *
 * A level is an ordinary {@link GameState} whose board starts with pre-placed
 * GOAL and filler tiles; it is played with the unchanged `applyMove` /
 * `swapTray`, passing the level's {@link GeneratorOptions} on every move.
 *
 * ── The curve (every stage, a little harder overall each stage) ─────────────
 * "Moves" = placements the PERFECT player (solver.ts) needs.
 *   L1  1 target line                 first tray fully scripted   3 moves
 *   L2  2 parallel lines              fully scripted              4
 *   L3  a row crossing a column       fully scripted              5
 *   L4  3 lines                       partly scripted             6–7
 *   L5  3–4 lines, one gap needing    tray from the generator     8–9
 *       more than one piece
 * "Scripted" = that many first-tray slots are exactly hole pieces; the other
 * slots, and every later tray, come from the seeded generator, whose goal-line
 * bias rises across the stage so the bigger levels don't drag.
 *
 * ── Construction (solvable by construction) ─────────────────────────────────
 *  1. Pick the target lines (rows and/or columns; the main ones sometimes
 *     side by side so 2-high shapes fit).
 *  2. Carve piece-shaped HOLES: each is a catalog piece in its fixed
 *     orientation (bars, 2×2, L/J, T, S/Z…) lying wholly on target-line cells;
 *     holes never touch each other. On L5 one gap is two touching pieces that
 *     no single piece fills. Every target line gets a hole and keeps a tile.
 *  3. Fill the rest of each target line with GOAL tiles (1–3 per line) and
 *     plain filler, so every target line is nearly full.
 *  4. Build the first tray (scripted hole pieces + generator draws).
 *  5. Run the perfect player against the REAL rules and generator. The layout
 *     is kept only if it wins within the level's move range; its moves are
 *     recorded in {@link Level.solution}. So every level is solvable, and the
 *     move count is a measured fact, not a hope.
 * A level never starts with a complete line (it would clear on load): every
 * target line has a hole, and no other line can hold more than 4 tiles.
 * `createLevel` asserts this.
 *
 * ── Varied warm-ups (generator v3, levels 21 and up) ───────────────────────
 * A one-line, three-hole L1 has few layouts, so stage after stage looked the
 * same (and levels 71 and 76 came out identical under v2). From v3, L1 keeps
 * its params (1 line, 3 holes, fully scripted, 3 moves) but:
 *  • its target line is a fixed walk over all 16 lines (rows and columns
 *    alternating, positions spread), so 16 stages in a row never repeat a line;
 *  • one hole is plugged by a SHAPED piece (an L, T, square, or a cross-wise
 *    bar…) that covers exactly that hole and overhangs the empty board, so
 *    the first tray isn't always three straight bars. Only one: the perfect
 *    player only searches overhangs that finish a line, so the shaped piece
 *    is the last placement of the perfect solution. And it must not tempt:
 *    a greedy player wins in exactly 3 however she breaks ties
 *    (`greedyAlwaysWins`), so a shaped piece that would fit snugly into the
 *    WRONG hole is rejected.
 * Levels 1–20 (stamped v2 by {@link levelGenVersion}) take the old path,
 * byte for byte.
 *
 * ── Reproducibility ─────────────────────────────────────────────────────────
 * A level number must reproduce the exact same level forever, and golden
 * snapshots (tests/level-gen.test.ts) pin levels 1–30. Changing ANYTHING that
 * alters a generated level — the algorithm, {@link levelParams}, the solver,
 * the generator, the piece catalog, the order of RNG calls — requires bumping
 * LEVEL_GEN_VERSION (which discards in-progress saves made with the old
 * version) and regenerating the snapshots on purpose. A bump that only
 * changes later levels is scoped with LEVEL_GEN_HISTORY in game.ts: gate the
 * new behaviour on `levelGenVersion(n)` so earlier levels stay identical.
 */
import { BOARD_SIZE, TRAY_SIZE } from './constants.ts';
import {
  levelGenVersion,
  type Board,
  type Cell,
  type ClearedLines,
  type Coord,
  type GameState,
  type GeneratorOptions,
  type Piece,
  type TraySlot,
} from './game.ts';
import { drawTray } from './generator.ts';
import { emptyBoard, findFullLines } from './grid.ts';
import { GOAL, PALETTE_SIZE, PIECES } from './pieces.ts';
import { createRng, type Rng } from './rng.ts';
import { greedyAlwaysWins, playLevel, playRun, type PlayRun } from './playtest.ts';
import { parFromSpread, threeStarRate } from './stars.ts';
import { solveLevel, type SolverMove } from './solver.ts';

/** Levels per stage. Difficulty ramps across a stage, then resets. */
export const LEVELS_PER_STAGE = 5;

/** Where a level number sits: its 1-based stage and 1-based level within it. */
export interface LevelPosition {
  readonly stage: number;
  readonly level: number;
}

/** The difficulty knobs of one level. Plain JSON. */
export interface LevelParams {
  /** Number of target lines holding goal tiles (1–4)… */
  readonly targetLines: number;
  /** …of which this many run across the others (a row crossing columns). */
  readonly crossLines: number;
  /** Bounds on the number of separate holes carved. */
  readonly minHoles: number;
  readonly maxHoles: number;
  /** Whether one gap is two touching pieces that no single piece fills. */
  readonly bigGap: boolean;
  /** First-tray slots that are hole pieces; the rest come from the generator. */
  readonly scripted: number;
  /** Bounds on the placements the perfect player needs. */
  readonly minMoves: number;
  readonly maxMoves: number;
  /** Catalog families the holes are cut from. */
  readonly holeFamilies: readonly string[];
  /** Refill tuning (see {@link GeneratorOptions}). */
  readonly generosity: number;
  readonly goalBias: number;
  // ── v4 only (levels 101+); absent on v2/v3 params, so their goldens hold ──
  /**
   * v4: how many two-piece gaps to carve (0–2). Supersedes `bigGap` (which a
   * v4 level sets to `bigGaps > 0`, for readers that only know the flag).
   */
  readonly bigGaps?: number;
  /**
   * v4: a cell where a target row crosses a target column is always a TILE,
   * never a hole, so clearing one of the two lines first matters.
   */
  readonly crossTile?: boolean;
  /**
   * v4: the stage's BASE move window. `minMoves`/`maxMoves` may sit one higher
   * (later stages raise the floor by at most +1); when no layout meets the
   * raised window, construction falls back to this one instead of failing.
   * Absent when the window was not raised.
   */
  readonly fallbackMoves?: readonly [number, number];
}

/** One move of a level's built-in perfect solution: tray slot + top-left. */
export type LevelMove = SolverMove;

/** A generated level. Plain JSON. */
export interface Level {
  readonly levelNumber: number;
  /** The generator version this level was last changed in ({@link levelGenVersion}). */
  readonly genVersion: number;
  readonly params: LevelParams;
  /** Pass to every `applyMove` / `swapTray` of this level. */
  readonly gen: GeneratorOptions;
  /** The target lines (the only lines holding tiles at the start). */
  readonly targets: ClearedLines;
  /** The starting state: goal + filler tiles and the first tray. */
  readonly start: GameState;
  /**
   * A shortest perfect-player win from `start` (with `gen`); its length is the
   * level's move count. Later trays in it are the generator's real refills.
   */
  readonly solution: readonly LevelMove[];
  /**
   * v4 only (levels 101+): the star yardstick, picked from the simulated
   * players' spread (see {@link V4_CALIBRATION}) and passed to `starsFor`.
   * Absent on older levels, whose par is their perfect move count
   * (`solution.length`) — see {@link levelPar}.
   */
  readonly par?: number;
}

/**
 * The par a level's stars are measured against: the stored v4 `par`, else
 * (levels 1–100) its perfect move count. Never below 1.
 */
export function levelPar(level: Pick<Level, 'par' | 'solution'>): number {
  return Math.max(1, level.par ?? level.solution.length);
}

function assertPositive(what: string, n: number): void {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`${what} must be a positive integer, got ${n}`);
}

/** Stage and level-within-stage for level number `n` (1-based). */
export function levelPosition(n: number): LevelPosition {
  assertPositive('level number', n);
  return { stage: Math.floor((n - 1) / LEVELS_PER_STAGE) + 1, level: ((n - 1) % LEVELS_PER_STAGE) + 1 };
}

// ── The curve (index = level within stage − 1) ──────────────────────────────
// Tuned against the perfect player (solver.ts) and the simulated young player
// (playtest.ts, also run by the anti-slog test in tests/invariants.test.ts).

const CURVE = [
  { lines: 1, cross: 0, holes: [3, 3], bigGap: false, scripted: 3, moves: [3, 3] },
  { lines: 2, cross: 0, holes: [4, 4], bigGap: false, scripted: 3, moves: [4, 4] },
  { lines: 2, cross: 1, holes: [4, 4], bigGap: false, scripted: 3, moves: [5, 5] },
  { lines: 3, cross: 1, holes: [3, 3], bigGap: false, scripted: 2, moves: [6, 7] },
  { lines: 3, cross: 1, holes: [2, 2], bigGap: true, scripted: 0, moves: [8, 9] },
] as const;

/** Hole families by EFFECTIVE difficulty: always varied, widening as it rises. */
const FAMILY_TIERS = [
  ['dot', 'line2', 'line3', 'square', 'L', 'J', 'T'],
  ['dot', 'line2', 'line3', 'line4', 'square', 'L', 'J', 'T'],
  ['dot', 'line2', 'line3', 'line4', 'line5', 'square', 'L', 'J', 'T', 'S', 'Z'],
] as const;

/** Goal-line bias and generosity RISE across a stage so later levels don't drag. */
const GENEROSITY = [3, 3, 3.5, 4, 4.5] as const;
const GOAL_BIAS = [6, 8, 10, 12, 14] as const;
/** From stage 3 on, every level is this much less generous. */
const LATER_STAGE_GENEROSITY_CUT = 0.5;

/**
 * The difficulty knobs for level `level` (1–5) of stage `stage`. Every stage
 * follows the same escalating curve and is a little harder overall than the
 * last: from stage 2 the hole shapes widen a tier (by EFFECTIVE difficulty),
 * and from stage 3 the generator is a little less generous. (A fourth target
 * line on L5 was tried and dropped: it pushed the slog test past its bars.)
 * Returns a fresh object every call: nothing in it aliases module state.
 */
export function levelParams(stage: number, level: number): LevelParams {
  assertPositive('stage', stage);
  if (!Number.isInteger(level) || level < 1 || level > LEVELS_PER_STAGE) {
    throw new RangeError(`level within stage must be 1..${LEVELS_PER_STAGE}, got ${level}`);
  }
  if (levelGenVersion((stage - 1) * LEVELS_PER_STAGE + level) >= 4) return levelParamsV4(stage, level);
  const i = level - 1;
  const step = CURVE[i]!;
  // Effective difficulty: the level's place in the curve plus the stage bump.
  const effective = Math.min(FAMILY_TIERS.length - 1, Math.floor(i / 2) + (stage >= 2 ? 1 : 0));
  return {
    targetLines: step.lines,
    crossLines: step.cross,
    minHoles: step.holes[0],
    maxHoles: step.holes[1],
    bigGap: step.bigGap,
    scripted: step.scripted,
    minMoves: step.moves[0],
    maxMoves: step.moves[1],
    holeFamilies: [...FAMILY_TIERS[effective]!],
    generosity: GENEROSITY[i]! - (stage >= 3 ? LATER_STAGE_GENEROSITY_CUT : 0),
    goalBias: GOAL_BIAS[i]!,
  };
}

/**
 * The v4 curve (levels 101+, stage 21 on), per level within the stage — the
 * PR 0 spike's recommendation (scripts/spike/recommended-curve.json). Harder
 * by THINKING, not by length: more target lines, crossing lines whose shared
 * cell is a tile (so clear order matters), more holes and two-piece gaps,
 * fewer scripted pieces, and a modest generator (goal bias 4, generosity 2 —
 * the top of the range the spike found keeps levels brisk). `moves` is the
 * TRUE-minimum window (min of the perfect player and the simulated players).
 */
const CURVE_V4 = [
  { lines: 3, cross: 1, holes: [4, 5], bigGaps: 0, scripted: 1, moves: [6, 7] },
  { lines: 3, cross: 1, holes: [5, 5], bigGaps: 0, scripted: 1, moves: [6, 8] },
  { lines: 4, cross: 2, holes: [5, 6], bigGaps: 0, scripted: 0, moves: [7, 9] },
  { lines: 4, cross: 2, holes: [6, 7], bigGaps: 1, scripted: 0, moves: [7, 9] },
  { lines: 4, cross: 2, holes: [6, 7], bigGaps: 1, scripted: 0, moves: [8, 10] },
] as const;
const GENEROSITY_V4 = 2;
const GOAL_BIAS_V4 = 4;
/** The v4 floor rises by +1 from this many stages past stage 21 on (never more than +1). */
const V4_FLOOR_STEP_STAGES = 4;
/** The raised floor never goes above this. */
const V4_FLOOR_CAP = 9;

function levelParamsV4(stage: number, level: number): LevelParams {
  const step = CURVE_V4[level - 1]!;
  const [lo, hi] = step.moves;
  const bump = stage - 21 >= V4_FLOOR_STEP_STAGES ? 1 : 0;
  const raised = bump > 0 && lo + bump <= V4_FLOOR_CAP;
  return {
    targetLines: step.lines,
    crossLines: step.cross,
    minHoles: step.holes[0],
    maxHoles: step.holes[1],
    bigGap: step.bigGaps > 0,
    scripted: step.scripted,
    minMoves: raised ? lo + 1 : lo,
    maxMoves: raised ? hi + 1 : hi,
    holeFamilies: [...FAMILY_TIERS[FAMILY_TIERS.length - 1]!],
    generosity: GENEROSITY_V4,
    goalBias: GOAL_BIAS_V4,
    bigGaps: step.bigGaps,
    crossTile: true,
    ...(raised ? { fallbackMoves: [lo, hi] as const } : {}),
  };
}

/** The generator options a level plays with on every move. */
export function levelGenOptions(params: LevelParams): GeneratorOptions {
  return { generosity: params.generosity, goalBias: params.goalBias };
}

/** The fixed seed of level `n` (a uint32). */
export function levelSeed(n: number): number {
  assertPositive('level number', n);
  return (Math.imul(n, 0x9e3779b1) ^ 0x1e7e1) >>> 0;
}

// ── Construction ────────────────────────────────────────────────────────────

/**
 * Every candidate that passes the perfect player is also PLAYTESTED by the
 * simulated young player (playtest.ts, half-focused) and dropped if it drags.
 * These limits are stricter than the anti-slog test's (median <= 20, p90 <=
 * 35), which then checks levels 1–30 on seeds the filter never saw.
 */
const PLAYTESTS = 16;
const PLAYTEST_FOCUS = 0.5;
const PLAYTEST_MEDIAN = 14;
const PLAYTEST_P90 = 26;
/** The v3 warm-up (a stage's L1, levels 21+) is held to a gentler pace. */
const WARM_UP_MEDIAN = 8;
const WARM_UP_P90 = 16;

/**
 * Whether the simulated young player finishes `start` briskly enough: at most
 * half the runs over `median` (default PLAYTEST_MEDIAN) and at most 10% over
 * `p90` (default PLAYTEST_P90). Runs are capped at the p90 bar and the check
 * stops as soon as it has failed.
 */
function playsBriskly(
  start: GameState,
  gen: GeneratorOptions,
  seed: number,
  median = PLAYTEST_MEDIAN,
  p90 = PLAYTEST_P90,
): boolean {
  const slowAllowed = Math.floor(PLAYTESTS / 2);
  const draggyAllowed = Math.floor(PLAYTESTS / 10);
  let slow = 0;
  let draggy = 0;
  for (let k = 0; k < PLAYTESTS; k++) {
    const placed = playLevel(start, gen, (seed ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0, PLAYTEST_FOCUS, p90);
    if (placed > median) slow++;
    if (placed > p90) draggy++;
    if (slow > slowAllowed || draggy > draggyAllowed) return false;
  }
  return true;
}

// ── v4 (levels 101+): harder by THINKING, not by length ───────────────────

/**
 * v4 acceptance filters. A candidate layout must pass them on independent
 * sets of simulated-player seeds (calibration A, re-check B, and a final
 * slog / swap re-check C) before it is
 * kept, so per-level band noise does not leak into the shipped levels.
 *
 * "Perfect moves" for v4 = min(perfect player within `solverBudget` states,
 * best calibration sim run). A sim win is a valid solvability witness, so the
 * solver's ~12-move horizon does not cap a level; the level's recorded
 * `solution` is the shortest REPLAYABLE witness (the solver's, or a swap-free
 * sim run's).
 */
export interface V4Calibration {
  /** Runs per seed set, for EACH of the half-focused and greedy sims (>= 100). */
  readonly runs: number;
  /** Half-focused sim (focus .5): median placements must be <= this… */
  readonly slogMedian: number;
  /** …and its p90 <= this. */
  readonly slogP90: number;
  /** Half-focused sim: p90 swaps per run <= this… */
  readonly swapP90: number;
  /** …and at most this fraction of runs may swap more than `swapP90` times. */
  readonly swapOverFrac: number;
  /**
   * Par is the single value whose 3-star bar (the EXISTING `starsFor`) puts
   * this fraction of greedy runs (focus 1) on 3 stars, on both seed sets…
   */
  readonly greedyThree: readonly [number, number];
  /** …and this fraction of half-focused runs. No such par: layout rejected. */
  readonly halfThree: readonly [number, number];
  /** Perfect-player search budget (distinct states) per candidate. */
  readonly solverBudget: number;
  /** Layout candidates tried at the BASE move window before the build fails (a raised window gets fewer, then falls back). */
  readonly maxCandidates: number;
}

/**
 * The shipped v4 filters (the PR 0 spike's recommendation, with its star bands
 * 40–70% / 15–40% shrunk by a 5-point margin each side).
 */
export const V4_CALIBRATION: V4Calibration = {
  runs: 100,
  slogMedian: 18,
  slogP90: 32,
  swapP90: 2,
  swapOverFrac: 0.05,
  greedyThree: [0.45, 0.65],
  halfThree: [0.2, 0.35],
  solverBudget: 6000,
  maxCandidates: 40000,
};

/** Layout candidates to try (each is solved by the perfect player). */
const MAX_CANDIDATES = 4000;
/** Carving attempts per choice of target lines. */
const CARVE_ATTEMPTS = 40;

interface Hole {
  readonly piece: Piece;
  readonly r: number;
  readonly c: number;
}

const idx = (r: number, c: number): number => r * BOARD_SIZE + c;
const onBoard = (r: number, c: number): boolean => r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE;
const familyOf = (p: Piece): string => p.id.replace(/-\d+$/, '');
const NEIGHBOURS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;

function holeCells(h: Hole): Coord[] {
  return h.piece.cells.map((p) => ({ r: h.r + p.r, c: h.c + p.c }));
}

/** Every catalog shape as a set-of-cells key, to tell "fits in one piece". */
const SHAPE_KEYS = new Set(PIECES.map((p) => shapeKey(p.cells)));

function shapeKey(cells: readonly Coord[]): string {
  const minR = Math.min(...cells.map((p) => p.r));
  const minC = Math.min(...cells.map((p) => p.c));
  return cells
    .map((p) => (p.r - minR) * BOARD_SIZE + (p.c - minC))
    .sort((a, b) => a - b)
    .join(',');
}

/** `k` distinct lines; with `block`, a run of adjacent ones. */
function pickLines(k: number, block: boolean, rng: Rng): number[] {
  if (block) {
    const first = rng.int(0, BOARD_SIZE - k);
    return Array.from({ length: k }, (_, j) => first + j);
  }
  return rng.shuffle([...Array(BOARD_SIZE).keys()]).slice(0, k).sort((a, b) => a - b);
}

/**
 * v3 L1: the target line of the `k`-th varied warm-up (k = 0, 1, …). Steps
 * by 7 through the 16 lines (7 is coprime to 16, so all 16 come up before
 * any repeats); even = a row, odd = a column.
 */
function warmUpLine(k: number): ClearedLines {
  const j = (5 + 7 * k) % (2 * BOARD_SIZE);
  const line = j >> 1;
  return j % 2 === 0 ? { rows: [line], cols: [] } : { rows: [], cols: [line] };
}

/**
 * v3 L1: a SHAPED piece for one of the `holes` (a random one), from
 * `families`: placed somewhere, its cells on the target line are exactly that
 * hole and the rest overhang the empty board. Never the hole's own shape.
 * Returns the hole's index and the piece, or null if none fits.
 */
function shapedPlug(
  board: Board,
  targets: ClearedLines,
  holes: readonly Hole[],
  families: ReadonlyArray<readonly Piece[]>,
  rng: Rng,
): { at: number; piece: Piece } | null {
  const onTarget = (p: Coord) => targets.rows.includes(p.r) || targets.cols.includes(p.c);
  const plugs = (piece: Piece, hole: Hole): boolean => {
    const want = new Set(holeCells(hole).map((p) => idx(p.r, p.c)));
    for (let r = 0; r <= BOARD_SIZE - piece.h; r++) {
      for (let c = 0; c <= BOARD_SIZE - piece.w; c++) {
        const cells = holeCells({ piece, r, c });
        const on = cells.filter(onTarget);
        if (on.length !== want.size || !on.every((p) => want.has(idx(p.r, p.c)))) continue;
        if (cells.every((p) => board[idx(p.r, p.c)] === 0)) return true;
      }
    }
    return false;
  };
  const at = rng.int(0, holes.length - 1);
  const hole = holes[at]!;
  // Family first (as when carving), so many-orientation shapes don't swamp the rest.
  const options = families
    .map((fam) => fam.filter((p) => p.id !== hole.piece.id && plugs(p, hole)))
    .filter((fam) => fam.length > 0);
  return options.length === 0 ? null : { at, piece: rng.pick(rng.pick(options)) };
}

function pickTargets(params: LevelParams, rng: Rng): ClearedLines {
  const main = pickLines(params.targetLines - params.crossLines, rng.next() < 0.5, rng);
  const cross = pickLines(params.crossLines, false, rng);
  return rng.next() < 0.5 ? { rows: main, cols: cross } : { rows: cross, cols: main };
}

/**
 * Try once to carve the holes. Returns the single-piece holes plus the big
 * gap's two pieces (if any), or null when this attempt's choices don't work.
 */
function tryCarve(
  targets: ClearedLines,
  families: ReadonlyArray<readonly Piece[]>,
  params: LevelParams,
  rng: Rng,
): { holes: Hole[]; gap: Hole[] } | null {
  const onTarget = (p: Coord) => targets.rows.includes(p.r) || targets.cols.includes(p.c);
  const taken = new Set<number>(); // hole cells
  const near = new Set<number>(); // hole cells plus their 4-neighbours
  const fits = (h: Hole, ok: (i: number) => boolean) =>
    holeCells(h).every((p) => onTarget(p) && ok(idx(p.r, p.c)));
  const spotsFor = (piece: Piece, ok: (i: number) => boolean): Hole[] => {
    const out: Hole[] = [];
    for (let r = 0; r <= BOARD_SIZE - piece.h; r++) {
      for (let c = 0; c <= BOARD_SIZE - piece.w; c++) if (fits({ piece, r, c }, ok)) out.push({ piece, r, c });
    }
    return out;
  };
  const claim = (hs: readonly Hole[]) => {
    for (const p of hs.flatMap(holeCells)) {
      taken.add(idx(p.r, p.c));
      for (const [dr, dc] of NEIGHBOURS) {
        const r = p.r + dr;
        const c = p.c + dc;
        if (onBoard(r, c)) near.add(idx(r, c));
      }
    }
  };
  /** A random spot for a random piece: family first (so bars don't swamp L/T), then shape. */
  const randomSpot = (ok: (i: number) => boolean, extra: (h: Hole) => boolean = () => true): Hole | null => {
    const options = families
      .map((fam) => fam.map((piece) => spotsFor(piece, ok).filter(extra)).filter((s) => s.length > 0))
      .filter((fam) => fam.length > 0);
    return options.length === 0 ? null : rng.pick(rng.pick(rng.pick(options)));
  };

  const gap: Hole[] = [];
  if (params.bigGap) {
    // Two touching pieces whose union is no single catalog shape.
    const a = randomSpot(() => true);
    if (!a) return null;
    const aCells = new Set(holeCells(a).map((p) => idx(p.r, p.c)));
    // (Bounds-checked: idx() of an off-board neighbour would wrap to another row.)
    const touches = (h: Hole) =>
      holeCells(h).some((p) =>
        NEIGHBOURS.some(([dr, dc]) => onBoard(p.r + dr, p.c + dc) && aCells.has(idx(p.r + dr, p.c + dc))),
      );
    const b = randomSpot((i) => !aCells.has(i), touches);
    if (!b) return null;
    if (SHAPE_KEYS.has(shapeKey([...holeCells(a), ...holeCells(b)]))) return null;
    gap.push(a, b);
    claim(gap);
  }

  const holes: Hole[] = [];
  const count = rng.int(params.minHoles, params.maxHoles);
  for (let k = 0; k < count; k++) {
    const h = randomSpot((i) => !near.has(i));
    if (!h) return null;
    holes.push(h);
    claim([h]);
  }

  // Every target line needs a hole (so it isn't complete) and a tile (for a goal).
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
  return { holes, gap };
}

/** Goal and filler tiles on every non-hole cell of the target lines. */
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

// ── v4 construction ─────────────────────────────────────────────────────────

/**
 * v4 carving: `bigGaps` two-piece gaps (each two touching pieces no single
 * piece fills, kept apart from other holes), then single holes; with
 * `crossTile`, no hole covers a cell where a target row meets a target column.
 * Returns hole GROUPS (a gap is a group of two), or null on a dead end.
 */
function tryCarveV4(
  targets: ClearedLines,
  families: ReadonlyArray<readonly Piece[]>,
  params: LevelParams,
  rng: Rng,
): Hole[][] | null {
  const onTarget = (p: Coord) => targets.rows.includes(p.r) || targets.cols.includes(p.c);
  const isCross = (p: Coord) => targets.rows.includes(p.r) && targets.cols.includes(p.c);
  const taken = new Set<number>();
  const near = new Set<number>();
  const fits = (h: Hole, ok: (i: number) => boolean) =>
    holeCells(h).every((p) => onTarget(p) && ok(idx(p.r, p.c)) && !(params.crossTile && isCross(p)));
  const spotsFor = (piece: Piece, ok: (i: number) => boolean): Hole[] => {
    const out: Hole[] = [];
    for (let r = 0; r <= BOARD_SIZE - piece.h; r++) {
      for (let c = 0; c <= BOARD_SIZE - piece.w; c++) if (fits({ piece, r, c }, ok)) out.push({ piece, r, c });
    }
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
  for (let g = 0; g < (params.bigGaps ?? 0); g++) {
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
  const count = rng.int(params.minHoles, params.maxHoles);
  for (let k = 0; k < count; k++) {
    const h = randomSpot((i) => !near.has(i));
    if (!h) return null;
    groups.push([h]);
    claim([h]);
  }
  // Every target line needs a hole (so it isn't complete) and a tile (for a goal).
  for (const row of [true, false]) {
    for (const line of row ? targets.rows : targets.cols) {
      let holesIn = 0;
      for (let j = 0; j < BOARD_SIZE; j++) if (taken.has(row ? idx(line, j) : idx(j, line))) holesIn++;
      if (holesIn === 0 || holesIn === BOARD_SIZE) return null;
    }
  }
  return groups;
}

/** Driver seed of calibration run `k` of seed set `set` (0 = A, 1 = B) of a level seeded `seed`. */
const calSeed = (seed: number, set: number, focus: number, k: number): number =>
  ((seed ^ (set === 0 ? 0x0ca1a000 : 0x0ca1b000) ^ (focus === 1 ? 0x6eed : 0)) ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0;

/** Half-focused (0.5) and greedy (1) runs of one calibration seed set. */
interface CalSet {
  readonly half: readonly PlayRun[];
  readonly greedy: readonly PlayRun[];
}

/**
 * One v4 calibration seed set, or null as soon as the half-focused runs can
 * no longer meet {@link V4_CALIBRATION}'s slog / swap bars (early exit).
 */
function calibrate(
  start: GameState,
  gen: GeneratorOptions,
  seed: number,
  set: number,
  minMoves: number,
): CalSet | null {
  const C = V4_CALIBRATION;
  const cap = C.slogP90 + 10;
  // Greedy runs find the short wins: a probe of them first drops a layout that
  // beats the floor before the (slower) half-focused runs. Same seeds, so the
  // order changes only how soon a doomed layout is dropped.
  const greedy: PlayRun[] = [];
  const greedyRun = (k: number): boolean => {
    const run = playRun(start, gen, calSeed(seed, set, 1, k), 1, cap);
    greedy.push(run);
    return run.placed >= minMoves;
  };
  for (let k = 0; k < GREEDY_PROBE; k++) if (!greedyRun(k)) return null;
  const half: PlayRun[] = [];
  let slow = 0;
  let draggy = 0;
  let swappy = 0;
  for (let k = 0; k < C.runs; k++) {
    const run = playRun(start, gen, calSeed(seed, set, 0.5, k), 0.5, cap);
    if (run.placed < minMoves) return null;
    half.push(run);
    if (run.placed > C.slogMedian) slow++;
    if (run.placed > C.slogP90) draggy++;
    if (run.swaps > C.swapP90) swappy++;
    if (slow > C.runs / 2 || draggy > C.runs / 10 || swappy > C.runs * C.swapOverFrac) return null;
    // Pre-screen: after the first PRESCREEN runs, drop a layout that is plainly too slow.
    for (const p of PRESCREEN) {
      if (k + 1 === p.runs && (slow > p.slow || draggy > p.draggy)) return null;
    }
  }
  for (let k = GREEDY_PROBE; k < C.runs; k++) if (!greedyRun(k)) return null;
  return { half, greedy };
}

/**
 * The final re-check on a THIRD seed set (C): half-focused runs only, against
 * the SHIPPED guardrails (median <= 20, p90 <= 35, swap p90 <= 2 — i.e. at
 * most 10% of runs over 2 swaps) less a one-step margin. Sets A and B hold a
 * layout to stricter bars, but the swap bar (5%) sits where many layouts land,
 * so a few whose true rate is near 10% got through both; this catches them.
 * Runs last, so it costs only the layouts that passed everything else.
 */
const RECHECK = { runs: 100, median: 19, p90: 34, swapOverFrac: 0.08, cap: 60 } as const;

function recheckBrisk(start: GameState, gen: GeneratorOptions, seed: number): boolean {
  const C = V4_CALIBRATION;
  let slow = 0;
  let draggy = 0;
  let swappy = 0;
  for (let k = 0; k < RECHECK.runs; k++) {
    const run = playRun(start, gen, (seed ^ 0x0ca1c000 ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0, 0.5, RECHECK.cap);
    if (run.placed > RECHECK.median) slow++;
    if (run.placed > RECHECK.p90) draggy++;
    if (run.swaps > C.swapP90) swappy++;
    if (slow > RECHECK.runs / 2 || draggy > RECHECK.runs / 10 || swappy > RECHECK.runs * RECHECK.swapOverFrac) {
      return false;
    }
  }
  return true;
}

/** Greedy calibration runs played before the half-focused ones (see {@link calibrate}). */
const GREEDY_PROBE = 25;

/**
 * Checkpoints: after the first `runs` half-focused runs, a layout with more
 * than `slow` runs over the median bar (or `draggy` over the p90 bar) is
 * plainly too slow and is dropped early instead of after ~50 runs. A layout
 * whose true median sits exactly AT the bar trips one with under ~1.5% chance.
 */
const PRESCREEN = [
  { runs: 20, slow: 14, draggy: 5 },
  { runs: 40, slow: 27, draggy: 8 },
] as const;

/** Whether `par`'s 3-star rates for one seed set sit inside the shrunk v4 bands. */
function parFits(set: CalSet, par: number): boolean {
  const C = V4_CALIBRATION;
  const g = threeStarRate(set.greedy.map((r) => r.placed), par);
  const h = threeStarRate(set.half.map((r) => r.placed), par);
  return g >= C.greedyThree[0] && g <= C.greedyThree[1] && h >= C.halfThree[0] && h <= C.halfThree[1];
}

/** Everything a kept v4 layout carries besides its board. */
interface V4Accepted {
  readonly solution: readonly SolverMove[];
  readonly par: number;
}

/**
 * The v4 acceptance pipeline for one candidate start (see {@link V4_CALIBRATION}):
 *  1. calibration seed set A, then a re-check on set B: slog and swap bars;
 *  2. a single par (from the pooled spread) inside the star bands on BOTH sets;
 *  3. true-minimum moves (perfect player within its budget, and every sim
 *     run) inside `[minMoves, maxMoves]`;
 *  4. the shortest REPLAYABLE witness (the solver's, else a swap-free sim
 *     run) becomes the solution, and still earns 3 stars at par;
 *  5. a last slog / swap re-check on a third seed set C ({@link recheckBrisk}).
 */
function acceptV4(
  start: GameState,
  gen: GeneratorOptions,
  targets: ClearedLines,
  seed: number,
  minMoves: number,
  maxMoves: number,
): V4Accepted | null {
  const a = calibrate(start, gen, seed, 0, minMoves);
  if (!a) return null;
  const b = calibrate(start, gen, seed, 1, minMoves);
  if (!b) return null;
  const sims = [a, b].flatMap((x) => [...x.half, ...x.greedy]);
  const bestSim = Math.min(...sims.map((r) => r.placed));
  const par = parFromSpread(
    [...a.greedy, ...b.greedy].map((r) => r.placed),
    [...a.half, ...b.half].map((r) => r.placed),
    V4_CALIBRATION.greedyThree,
    V4_CALIBRATION.halfThree,
  );
  if (par === null || !parFits(a, par) || !parFits(b, par)) return null;
  // The perfect player, only looking for something SHORTER than the sims found.
  const solved = solveLevel(start, gen, targets, bestSim - 1, V4_CALIBRATION.solverBudget);
  if (solved && solved.length < minMoves) return null;
  const witness = sims
    .filter((r) => r.swaps === 0 && r.placed === r.moves.length)
    .reduce<PlayRun | null>((w, r) => (w === null || r.placed < w.placed ? r : w), null);
  const solution = solved ?? witness?.moves ?? null;
  if (!solution || solution.length > maxMoves) return null;
  if (solution.length > 2 * par + 2) return null; // perfect play always earns 3 stars
  if (!recheckBrisk(start, gen, seed)) return null;
  return { solution: solution.map((m) => ({ ...m })), par };
}

/** Candidates tried at a RAISED move window before falling back to the base window. */
const V4_RAISED_CANDIDATES = 2500;
/** Carving attempts (most are cheap dead ends) per move window. */
const V4_MAX_CARVES = 2_000_000;

/** v4: generate level `n` (see {@link acceptV4}); falls back to the base move window. */
function createLevelV4(n: number, stage: number, level: number, params: LevelParams): Level {
  if (params.bigGap !== (params.bigGaps ?? 0) > 0) throw new Error(`level ${n}: bigGap and bigGaps disagree`);
  const gen = levelGenOptions(params);
  const seed = levelSeed(n);
  const rng = createRng(seed);
  const families = params.holeFamilies.map((f) => PIECES.filter((p) => familyOf(p) === f));
  const windows: Array<readonly [number, number]> = [[params.minMoves, params.maxMoves]];
  if (params.fallbackMoves) windows.push(params.fallbackMoves);
  for (const [w, [minMoves, maxMoves]] of windows.entries()) {
    // A raised window gets a smaller budget before falling back to the base one.
    const budget = w === 0 && windows.length > 1 ? V4_RAISED_CANDIDATES : V4_CALIBRATION.maxCandidates;
    // `tries` counts carved layouts (each is playtested); carving dead ends are cheap.
    let carves = 0;
    for (let tries = 0; tries < budget && carves < V4_MAX_CARVES; ) {
      const targets = pickTargets(params, rng);
      for (let a = 0; a < CARVE_ATTEMPTS && tries < budget; a++, carves++) {
        const groups = tryCarveV4(targets, families, params, rng);
        if (!groups) continue;
        tries++;
        const singles = groups.filter((g) => g.length === 1).map((g) => g[0]!);
        const holeSet = new Set(groups.flat().flatMap(holeCells).map((p) => idx(p.r, p.c)));
        const board = fillTiles(targets, holeSet, rng);
        const drawn = drawTray(board, rng, gen);
        const scripted = rng.shuffle(singles.slice()).slice(0, params.scripted).map((h) => h.piece);
        const tray: TraySlot[] = rng.shuffle([...scripted, ...drawn.slice(scripted.length)]);
        if (tray.length !== TRAY_SIZE) throw new Error('tray size');
        const start: GameState = { board, tray, score: 0, seed, rngState: rng.getState() };
        const ok = acceptV4(start, gen, targets, seed, minMoves, maxMoves);
        if (!ok) continue;
        assertFreshBoard(n, board);
        return {
          levelNumber: n,
          genVersion: levelGenVersion(n),
          params,
          gen,
          targets,
          start,
          solution: ok.solution,
          par: ok.par,
        };
      }
    }
  }
  throw new Error(`level ${n} (stage ${stage} L${level}): no layout met the v4 bands`);
}

/**
 * Generate level `n`: deterministic in `n`, solvable by construction (its
 * perfect-play solution is found and recorded), and stamped with
 * its {@link levelGenVersion}. Throws on an invalid level number (or,
 * defensively, if construction ever failed its own guarantees).
 */
export function createLevel(n: number): Level {
  const { stage, level } = levelPosition(n);
  const params = levelParams(stage, level);
  const gen = levelGenOptions(params);
  const seed = levelSeed(n);
  const rng = createRng(seed);
  const families = params.holeFamilies.map((f) => PIECES.filter((p) => familyOf(p) === f));
  const genVersion = levelGenVersion(n);
  if (genVersion >= 4) return createLevelV4(n, stage, level, params);
  // v3+ (levels 21 and up): the varied warm-up. Older levels take the v2 path unchanged.
  const variedWarmUp = genVersion >= 3 && level === 1;

  for (let tries = 0; tries < MAX_CANDIDATES; ) {
    const targets = variedWarmUp ? warmUpLine(stage - 1) : pickTargets(params, rng);
    for (let a = 0; a < CARVE_ATTEMPTS && tries < MAX_CANDIDATES; a++, tries++) {
      const carved = tryCarve(targets, families, params, rng);
      if (!carved) continue;
      const { holes, gap } = carved;
      const holeSet = new Set([...holes, ...gap].flatMap(holeCells).map((p) => idx(p.r, p.c)));
      const board = fillTiles(targets, holeSet, rng);

      // First tray: `scripted` hole pieces, the rest drawn by the generator.
      const drawn = drawTray(board, rng, gen);
      const scripted = rng.shuffle(holes.slice()).slice(0, params.scripted).map((h) => h.piece);
      if (variedWarmUp) {
        const plug = shapedPlug(board, targets, holes, families, rng);
        if (!plug) continue;
        // `holes` are in carve order; swap the plugged hole's own piece for the shaped one.
        const own = scripted.indexOf(holes[plug.at]!.piece);
        if (own < 0) continue;
        scripted[own] = plug.piece;
      }
      const tray: TraySlot[] = rng.shuffle([...scripted, ...drawn.slice(scripted.length)]);
      if (tray.length !== TRAY_SIZE) throw new Error('tray size');

      const start: GameState = { board, tray, score: 0, seed, rngState: rng.getState() };
      const solution = solveLevel(start, gen, targets, params.maxMoves);
      if (!solution || solution.length < params.minMoves) continue;
      const brisk = variedWarmUp
        ? playsBriskly(start, gen, seed, WARM_UP_MEDIAN, WARM_UP_P90)
        : playsBriskly(start, gen, seed);
      if (!brisk) continue;
      // A warm-up with a shaped piece must have no tempting wrong fit: a greedy
      // player wins in exactly its move count however she breaks ties.
      if (variedWarmUp && !greedyAlwaysWins(start, gen, solution.length)) continue;

      assertFreshBoard(n, board);
      return { levelNumber: n, genVersion, params, gen, targets, start, solution };
    }
  }
  throw new Error(`level ${n}: no layout met its difficulty`);
}

/** A level must start with goals to clear and NO complete line (it would auto-clear). */
function assertFreshBoard(n: number, board: Board): void {
  const full = findFullLines(board);
  if (full.rows.length > 0 || full.cols.length > 0) throw new Error(`level ${n} starts with a complete line`);
  if (!board.includes(GOAL)) throw new Error(`level ${n} has no goal tiles`);
}

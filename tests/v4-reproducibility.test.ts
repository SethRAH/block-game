/**
 * Gen v4 (levels 101–600): reproducibility, distinctness, the bigGap/bigGaps
 * agreement on GENERATED levels, and par storage — complementing
 * prebuilt-v4-regen.test.ts (six sampled rebuilds), prebuilt-integrity (raw
 * table shape, board+tray distinctness) and levels-v4.test.ts (the curve's
 * params, par helpers).
 *
 * Rebuild sample: levels no other test rebuilds, chosen because they build in
 * ~0.5–3.5 s each (an L5 takes minutes, so none is rebuilt here): 106 (L1),
 * 302 (L2), 403 (L3), 109 and 404 (L4). Two of them are built a second time to
 * prove repeat calls agree. ~15 s in all.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  createHistory,
  createLevel,
  createRng,
  GOAL,
  isLevelComplete,
  LEVEL_COUNT,
  levelGenVersion,
  levelPar,
  levelSeed,
  LEVELS_PER_STAGE,
  parseHistory,
  playableLevel,
  starsFor,
  undo,
  type Level,
} from '../src/core/index.ts';
import type { PrebuiltEntry, PrebuiltTable } from '../src/core/prebuilt-format.ts';
import table from '../src/core/prebuilt-levels.json';
import { act, fnv, levelHash, randomScript, type Action } from './helpers.ts';

const committed = table as PrebuiltTable;
const FIRST_V4 = 101;
const V4 = Array.from({ length: LEVEL_COUNT - FIRST_V4 + 1 }, (_, i) => FIRST_V4 + i);
const REBUILD = [106, 302, 403, 109, 404] as const;
const REPEAT = [106, 302] as const;
const TIMEOUT_MS = 180_000;

afterEach(() => {
  vi.doUnmock('../src/core/prebuilt-levels.json');
  vi.resetModules();
});

/** The raw table entry createLevel(n) would be stored as (what scripts/build-levels.ts writes). */
function entryOf(level: Level): PrebuiltEntry {
  return {
    board: level.start.board,
    tray: level.start.tray.map((p) => p?.id ?? null),
    rngState: level.start.rngState,
    perfect: level.solution.length,
    ...(level.par === undefined ? {} : { par: level.par }),
  };
}

const built = new Map<number, Level>();
function build(n: number): Level {
  let l = built.get(n);
  if (!l) {
    l = createLevel(n);
    built.set(n, l);
  }
  return l;
}

describe('v4 rebuilds equal the committed table (levels not sampled elsewhere)', () => {
  it.each(REBUILD)('level %i: a fresh createLevel is the committed entry, field for field', (n) => {
    // Act
    const level = build(n);
    // Assert
    expect(level.levelNumber).toBe(n);
    expect(level.genVersion).toBe(4);
    expect(level.start.seed).toBe(levelSeed(n));
    expect(committed.levels[n - 1]).toEqual(entryOf(level));
    // Key order on disk is part of the byte-identical promise.
    expect(Object.keys(committed.levels[n - 1]!)).toEqual(['board', 'tray', 'rngState', 'perfect', 'par']);
    // The playable level is the built one.
    const playable = playableLevel(n)!;
    expect(playable.start).toEqual(level.start);
    expect(playable.gen).toEqual(level.gen);
    expect(playable.perfect).toBe(level.solution.length);
    expect(playable.par).toBe(level.par);
  }, TIMEOUT_MS);

  it.each(REPEAT)('level %i: repeated calls agree, whatever ran in between (no hidden state)', (n) => {
    // Arrange: the first build, then unrelated generator and RNG use.
    const first = build(n);
    const other = build(n === 106 ? 302 : 106);
    const noise = createRng(12345);
    for (let i = 0; i < 1000; i++) noise.next();
    // Act
    const again = createLevel(n);
    // Assert
    expect(again).toEqual(first);
    expect(levelHash(again)).toBe(levelHash(first));
    expect(levelHash(again)).not.toBe(levelHash(other));
  }, TIMEOUT_MS);

  it.each(REBUILD)('level %i: the generated params say bigGap exactly when bigGaps > 0, matching its stage slot', (n) => {
    const { params } = build(n);
    const slot = ((n - 1) % LEVELS_PER_STAGE) + 1;
    expect(params.bigGaps).toBeDefined();
    expect(params.bigGap).toBe((params.bigGaps ?? 0) > 0);
    expect(params.bigGaps).toBe(slot >= 4 ? 1 : 0);
  }, TIMEOUT_MS);

  it.each(REBUILD)('level %i: its recorded solution wins and earns 3 stars at the stored par', (n) => {
    const level = build(n);
    let h = createHistory(level.start);
    for (const m of level.solution) h = act(h, { kind: 'place', ...m }, level.gen);
    expect(isLevelComplete(h.present)).toBe(true);
    expect(starsFor(level.solution.length, levelPar(level))).toBe(3);
    expect(levelPar(level)).toBe(level.par);
  }, TIMEOUT_MS);
});

describe('v4 seeds and levels are distinct', () => {
  it('every level 101–600 starts from its own seed (levelSeed), and no seed repeats across 1–600', () => {
    const seeds = new Map<number, number>();
    const dups: string[] = [];
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const s = playableLevel(n)!.start.seed;
      if (s !== levelSeed(n)) dups.push(`${n}: seed ${s} is not levelSeed(${n})`);
      const prev = seeds.get(s);
      if (prev !== undefined) dups.push(`${prev} and ${n} share seed ${s}`);
      seeds.set(s, n);
    }
    expect(dups).toEqual([]);
  });

  it('no two v4 levels share a starting BOARD, even with different trays (stricter than board + tray)', () => {
    // The 71/76 regression (two identical levels) guarded against at board level.
    const seen = new Map<string, number>();
    const dups: number[][] = [];
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const key = JSON.stringify(committed.levels[n - 1]!.board);
      const prev = seen.get(key);
      if (prev !== undefined && n >= FIRST_V4) dups.push([prev, n]);
      seen.set(key, n);
    }
    expect(dups).toEqual([]);
  });

  it('no two v4 levels share their goal-tile layout (where the gold ★ tiles sit)', () => {
    const seen = new Map<string, number>();
    const dups: number[][] = [];
    for (const n of V4) {
      const key = committed.levels[n - 1]!.board.map((v) => (v === GOAL ? 1 : 0)).join('');
      const prev = seen.get(key);
      if (prev !== undefined) dups.push([prev, n]);
      seen.set(key, n);
    }
    expect(dups).toEqual([]);
  });

  it('neighbouring levels differ (each stage slot vs the same slot of the next stage, and within a stage)', () => {
    const same: number[][] = [];
    for (const n of V4) {
      for (const m of [n + 1, n + LEVELS_PER_STAGE]) {
        if (m > LEVEL_COUNT) continue;
        const a = committed.levels[n - 1]!;
        const b = committed.levels[m - 1]!;
        if (fnv(JSON.stringify(a.board)) === fnv(JSON.stringify(b.board))) same.push([n, m]);
      }
    }
    expect(same).toEqual([]);
  });
});

describe('v4 play is reproducible through undo, replay and save/reload', () => {
  const SAMPLE = [101, 105, 157, 233, 309, 410, 476, 552, 600] as const;

  it.each(SAMPLE)('level %i: the same script replays identically, and a mid-game JSON reload changes nothing', (n) => {
    // Arrange: a seeded script of placements, swaps and undos.
    const level = playableLevel(n)!;
    const script: Action[] = randomScript(level.start, 40, 0xbeef + n, level.gen);
    // Act: play it twice, the second time reloading the history halfway.
    const play = (reloadAt: number | null) => {
      let h = createHistory(playableLevel(n)!.start);
      const states = [h.present];
      script.forEach((a, i) => {
        if (i === reloadAt) h = parseHistory(JSON.parse(JSON.stringify(h)))!;
        h = act(h, a, level.gen);
        states.push(h.present);
      });
      return { h, states };
    };
    const once = play(null);
    const reloaded = play(20);
    // Assert
    expect(reloaded.states).toEqual(once.states);
    expect(reloaded.h).toEqual(once.h);
    // Undoing everything that is still undoable lands on the shipped start.
    let back = once.h;
    while (back.past.length > 0) back = undo(back);
    expect(back.present).toEqual(level.start);
  });

  it('playableLevel(n) is pure: equal on every call, and a mutated copy never leaks into the next', () => {
    for (const n of [101, 350, 600]) {
      const a = playableLevel(n)!;
      (a.start.board as number[])[0] = 7;
      (a.start.tray as unknown[])[0] = null;
      const b = playableLevel(n)!;
      expect(b.start.board).toEqual(committed.levels[n - 1]!.board);
      expect(b.start.tray.map((p) => p?.id ?? null)).toEqual(committed.levels[n - 1]!.tray);
      expect(playableLevel(n)).toEqual(b);
    }
  });
});

/** Import prebuilt.ts fresh against a substitute table. */
async function loadWithTable(t: unknown): Promise<typeof import('../src/core/prebuilt.ts')> {
  vi.resetModules();
  vi.doMock('../src/core/prebuilt-levels.json', () => ({ default: t }));
  return import('../src/core/prebuilt.ts');
}

describe('par storage round-trips (PlayableLevel.par = entry.par ?? entry.perfect)', () => {
  it('every shipped level has a numeric par: the stored one on 101–600, perfect on 1–100', () => {
    const bad: string[] = [];
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const e = committed.levels[n - 1]!;
      const p = playableLevel(n)!;
      if (typeof p.par !== 'number') bad.push(`${n}: par is ${typeof p.par}`);
      const want = levelGenVersion(n) >= 4 ? e.par : e.perfect;
      if (want === undefined) bad.push(`${n}: v4 entry without par`);
      if (p.par !== want) bad.push(`${n}: par ${p.par}, want ${want}`);
      if (n < FIRST_V4 && 'par' in e) bad.push(`${n}: a frozen level grew a par field`);
    }
    expect(bad).toEqual([]);
  });

  it('par is a real per-level value on v4, not a copy of perfect (it differs on some levels)', () => {
    const differ = V4.filter((n) => playableLevel(n)!.par !== playableLevel(n)!.perfect);
    expect(differ.length).toBeGreaterThan(0);
  });

  it('a v4 entry that lost its par falls back to perfect; a present par is passed through untouched', async () => {
    // Arrange
    const levels = committed.levels.map((e) => ({ ...e }));
    const { par: _dropped, ...noPar } = levels[150]!; // level 151
    levels[150] = noPar;
    levels[151] = { ...levels[151]!, par: 9 }; // level 152
    // Act
    const m = await loadWithTable({ ...committed, levels });
    // Assert
    expect(m.playableLevel(151)!.par).toBe(committed.levels[150]!.perfect);
    expect(m.playableLevel(152)!.par).toBe(9);
    expect(m.playableLevel(153)!.par).toBe(committed.levels[152]!.par);
  });

  // KNOWN GAP (not fixed here; tests only): playableLevel() promises `null` for a
  // bad entry and refuses a bad board / tray / rngState, but passes `par` through
  // unchecked, so a damaged table could hand the UI par 0, a negative, a
  // fraction or a string. Unreachable with the committed table (the integrity
  // test pins every par as an integer >= 1), so this is hardening only.
  // `it.fails` keeps the suite green and flips to a failure once it is fixed.
  it.fails('KNOWN GAP: a damaged par (0, -2, 2.5, "5") is refused like any other bad field', async () => {
    const levels = committed.levels.map((e) => ({ ...e }));
    const bads: unknown[] = [0, -2, 2.5, '5'];
    bads.forEach((par, i) => {
      levels[200 + i] = { ...levels[200 + i]!, par: par as number };
    });
    const m = await loadWithTable({ ...committed, levels });
    for (let i = 0; i < bads.length; i++) expect(m.playableLevel(201 + i), `par ${String(bads[i])}`).toBeNull();
  });
});

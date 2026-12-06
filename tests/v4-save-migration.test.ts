/**
 * Save migration across the gen v2 → v3 → v4 history, complementing
 * save-migration.test.ts (which covers v2/v3 saves of levels 1–100, a
 * whole-campaign bump, key separation and corrupt saves):
 *  • the full version × level-range matrix: a save loads ONLY when stamped
 *    with its own range's version (v2 for 1–20, v3 for 21–100, v4 for 101+);
 *  • a real, played v4 save (placements, swaps and undos) round-trips and
 *    RESUMES: the next refill after a reload is the one it would have been;
 *  • a device holding all three generations at once (a v2-era level save,
 *    v3-era progress, a v4 save…) under the v4 build, then under a future
 *    bump scoped to later levels and a whole-campaign bump: only the affected
 *    level save resets, every other key stays byte-identical, nothing is written;
 *  • a whole v4 play session (save per move, win, progress, screen) writes
 *    only the level, progress and screen keys;
 *  • corrupt or mismatched v4 saves → a fresh level, never a throw.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  applyMove,
  commit,
  createHistory,
  GOAL,
  isLevelComplete,
  LEVEL_GEN_VERSION,
  levelGenVersion,
  newGame,
  placementsIn,
  playableLevel,
  starsFor,
  swapTray,
  type GameState,
  type History,
} from '../src/core/index.ts';
import { playRun } from '../src/core/playtest.ts';
import * as storage from '../src/pwa/storage.ts';
import {
  clearLevel,
  ENDLESS_KEY,
  LEVEL_KEY,
  loadEndless,
  loadLevel,
  loadSave,
  PROGRESS_KEY,
  saveEndless,
  saveLevel,
  saveScreen,
  saveThemeChoice,
  SCREEN_KEY,
  THEME_KEY,
  writeSave,
  type LevelSave,
  type SaveData,
} from '../src/pwa/storage.ts';
import { recordWin } from '../src/ui/progress.ts';
import { REWARD_THEMES } from '../src/ui/themes.ts';
import { act, randomScript } from './helpers.ts';

/** In-memory localStorage that records which keys were written / removed. */
class FakeStorage {
  data = new Map<string, string>();
  touched = new Set<string>();
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.touched.add(k);
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.touched.add(k);
    this.data.delete(k);
  }
}

let store: FakeStorage;
beforeEach(() => {
  store = new FakeStorage();
  (globalThis as { localStorage?: unknown }).localStorage = store;
});
afterEach(() => {
  vi.doUnmock('../src/core/game.ts');
  vi.resetModules();
});

/** A real save of shipped level `n` after a seeded random script (placements, swaps, undos). */
function playedSave(n: number, steps = 6, driver = 1): LevelSave {
  const level = playableLevel(n)!;
  const script = randomScript(level.start, steps, driver + n, level.gen);
  let h = createHistory(level.start);
  for (const a of script) {
    const next = act(h, a, level.gen);
    if (isLevelComplete(next.present)) break; // a won level is cleared, not saved
    h = next;
  }
  return { levelNumber: n, genVersion: levelGenVersion(n), start: level.start, history: h };
}

/** The storage module as a build whose levelGenVersion is `fn` would load it. */
async function storageWith(fn: (n: number) => number, newest: number): Promise<typeof storage> {
  vi.resetModules();
  vi.doMock('../src/core/game.ts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/core/game.ts')>()),
    LEVEL_GEN_VERSION: newest,
    levelGenVersion: fn,
  }));
  return import('../src/pwa/storage.ts');
}

const RANGES: ReadonlyArray<{ readonly levels: readonly number[]; readonly version: number }> = [
  { levels: [1, 2, 19, 20], version: 2 },
  { levels: [21, 50, 99, 100], version: 3 },
  { levels: [101, 102, 105, 106, 250, 301, 455, 599, 600], version: 4 },
];

describe('the version × level-range matrix under LEVEL_GEN_VERSION = 4', () => {
  it('the build is v4 and each range carries its own version', () => {
    expect(LEVEL_GEN_VERSION).toBe(4);
    for (const { levels, version } of RANGES) for (const n of levels) expect(levelGenVersion(n), `level ${n}`).toBe(version);
  });

  it.each(RANGES.flatMap(({ levels, version }) => levels.map((n) => [n, version] as const)))(
    'level %i loads only when stamped v%i (v1, the other versions and v5 reset to fresh)',
    (n, version) => {
      // Arrange
      const save = playedSave(n, 4);
      for (const stamp of [1, 2, 3, 4, 5, 0, -1]) {
        // Act
        saveLevel({ ...save, genVersion: stamp });
        const loaded = loadLevel();
        // Assert
        if (stamp === version) expect(loaded, `level ${n} stamped v${stamp}`).toEqual(save);
        else expect(loaded, `level ${n} stamped v${stamp}`).toBeNull();
      }
    },
  );

  it('a v3-stamped save of a v4 level (101+) is refused, and so is a v4-stamped save of a v3 level', () => {
    // The two sides of the v4 boundary, with real saves of each.
    saveLevel({ ...playedSave(101), genVersion: 3 });
    expect(loadLevel()).toBeNull();
    saveLevel({ ...playedSave(100), genVersion: 4 });
    expect(loadLevel()).toBeNull();
    saveLevel(playedSave(101));
    expect(loadLevel()?.genVersion).toBe(4);
    saveLevel(playedSave(100));
    expect(loadLevel()?.genVersion).toBe(3);
  });
});

describe('a played v4 save round-trips and resumes exactly', () => {
  it.each([101, 103, 104, 205, 350, 498, 600])('level %i: reload, then the same next moves give the same states', (n) => {
    // Arrange: a real mid-level save (with swaps and undos in its making).
    const save = playedSave(n, 10, 7);
    const level = playableLevel(n)!;
    saveLevel(save);
    // Act
    const loaded = loadLevel();
    // Assert: exact round-trip, goal tiles included.
    expect(loaded).toEqual(save);
    expect(loaded!.start.board.filter((v) => v === GOAL).length).toBe(level.start.board.filter((v) => v === GOAL).length);
    // Continue playing from both copies: a fixed script of placements and swaps.
    const cont = randomScript(save.history.present, 8, 99 + n, level.gen);
    let a = save.history;
    let b = loaded!.history;
    for (const step of cont) {
      a = act(a, step, level.gen);
      b = act(b, step, level.gen);
      expect(b.present).toEqual(a.present);
      if (isLevelComplete(a.present)) break;
    }
  });

  it('Restart after a reload (from the SAVED start) is exactly the shipped start', () => {
    for (const n of [101, 300, 600]) {
      saveLevel(playedSave(n, 8));
      const loaded = loadLevel()!;
      expect(createHistory(loaded.start)).toEqual(createHistory(playableLevel(n)!.start));
    }
  });

  it('when the undo history is trimmed to fit the quota, a v4 save still resumes at the same state', () => {
    // Arrange: refuse any write over a size the full history exceeds.
    const save = playedSave(150, 20, 3);
    const full = JSON.stringify(save).length;
    const limited = new FakeStorage();
    const set = limited.setItem.bind(limited);
    limited.setItem = (k, v) => {
      if (v.length > full * 0.6) throw new Error('QuotaExceededError');
      set(k, v);
    };
    (globalThis as { localStorage?: unknown }).localStorage = limited;
    expect(save.history.past.length).toBeGreaterThan(2);
    // Act
    saveLevel(save);
    const loaded = loadLevel();
    // Assert
    expect(loaded).not.toBeNull();
    expect(loaded!.history.present).toEqual(save.history.present);
    expect(loaded!.start).toEqual(save.start);
    expect(loaded!.history.past.length).toBeLessThan(save.history.past.length);
    expect(loaded!.genVersion).toBe(4);
  });
});

/** Every key a device that played through v2, v3 and v4 would hold. */
function seedDevice(): { endless: History; progress: SaveData } {
  const endless = createHistory(newGame(42));
  saveEndless(endless);
  const progress: SaveData = {
    level: 152,
    bestStars: Object.fromEntries(Array.from({ length: 151 }, (_, i) => [String(i + 1), ((i * 7) % 3) + 1])),
    unlocked: REWARD_THEMES.slice(0, 7).map((t) => t.id),
  };
  writeSave(progress);
  saveThemeChoice(REWARD_THEMES[3]!.id);
  saveScreen('level');
  return { endless, progress };
}

describe('a device holding all three generations, across updates', () => {
  it.each([
    ['v2 save of level 20', 20],
    ['v3 save of level 100', 100],
    ['v4 save of level 151', 151],
  ] as const)('under the v4 build, a %s resumes, and nothing else is touched', (_name, n) => {
    // Arrange
    const { endless, progress } = seedDevice();
    const save = playedSave(n);
    saveLevel(save);
    const before = new Map(store.data);
    store.touched.clear();
    // Act
    const level = loadLevel();
    // Assert
    expect(level).toEqual(save);
    expect(loadEndless()).toEqual(endless);
    expect(loadSave()).toEqual(progress);
    expect(store.data).toEqual(before);
    expect(store.touched.size).toBe(0);
  });

  it('a future bump SCOPED to 301+ keeps v4 saves of 101–300 and resets only 301+; other keys byte-identical', async () => {
    // Arrange: a hypothetical v5 changing levels 301+ only.
    const scoped = (n: number): number => (n >= 301 ? 5 : levelGenVersion(n));
    seedDevice();
    const keep = playedSave(300);
    const drop = playedSave(301);
    const old3 = playedSave(76);
    const next = await storageWith(scoped, 5);
    for (const [save, resumes] of [[keep, true], [drop, false], [old3, true]] as const) {
      saveLevel(save); // written by the v4 build
      const before = new Map(store.data);
      store.touched.clear();
      // Act
      const loaded = next.loadLevel();
      // Assert
      if (resumes) expect(loaded, `level ${save.levelNumber}`).toEqual(save);
      else expect(loaded, `level ${save.levelNumber}`).toBeNull();
      expect(next.loadSave()).toEqual(loadSave());
      expect(store.data).toEqual(before); // reading never rewrites or deletes
      expect(store.touched.size).toBe(0);
    }
  });

  it('a whole-campaign bump (v5 everywhere) resets v2, v3 and v4 level saves alike; other keys byte-identical', async () => {
    const { endless, progress } = seedDevice();
    const next = await storageWith(() => 5, 5);
    for (const n of [20, 100, 151, 600]) {
      saveLevel(playedSave(n));
      const before = new Map(store.data);
      expect(next.loadLevel(), `level ${n}`).toBeNull();
      expect(next.loadEndless()).toEqual(endless);
      expect(next.loadSave()).toEqual(progress);
      expect(next.loadThemeChoice()).toBe(REWARD_THEMES[3]!.id);
      expect(next.loadScreen()).toBe('level');
      expect(store.data).toEqual(before);
    }
  });
});

describe('a whole v4 play session writes only its own keys', () => {
  it('saving each move, then winning (progress, clear, screen) leaves endless and theme byte-identical', () => {
    // Arrange
    seedDevice();
    const endlessRaw = store.data.get(ENDLESS_KEY);
    const themeRaw = store.data.get(THEME_KEY);
    const n = 152;
    const level = playableLevel(n)!;
    // The first swap-free greedy run (seeded), so it replays with applyMove alone.
    const run = Array.from({ length: 20 }, (_, k) => playRun(level.start, level.gen, 2024 + k, 1, 60)).find((r) => r.swaps === 0 && r.placed <= 60)!;
    expect(run).toBeDefined();
    store.touched.clear();
    // Act: the UI's sequence — save after every move, then the win bookkeeping.
    const base: LevelSave = { levelNumber: n, genVersion: levelGenVersion(n), start: level.start, history: createHistory(level.start) };
    let h = base.history;
    for (const m of run.moves) {
      const res = applyMove(h.present, m.slot, m.r, m.c, level.gen);
      if (!res.ok) throw new Error(res.error);
      h = commit(h, res.result.state);
      if (!isLevelComplete(h.present)) saveLevel({ ...base, history: h });
    }
    expect(isLevelComplete(h.present)).toBe(true);
    const outcome = recordWin(loadSave(), n, starsFor(placementsIn(h), level.par));
    writeSave(outcome.data);
    clearLevel();
    saveScreen('map');
    // Assert
    expect([...store.touched].sort()).toEqual([LEVEL_KEY, PROGRESS_KEY, SCREEN_KEY].sort());
    expect(store.data.get(ENDLESS_KEY)).toBe(endlessRaw);
    expect(store.data.get(THEME_KEY)).toBe(themeRaw);
    expect(store.data.has(LEVEL_KEY)).toBe(false);
    expect(loadSave().level).toBe(153);
    expect(loadSave().bestStars['152']).toBe(starsFor(run.placed, level.par));
  });
});

describe('corrupt or mismatched v4 saves → a fresh level, never a throw', () => {
  const corruptions: ReadonlyArray<[string, (s: LevelSave) => unknown]> = [
    ['genVersion as a string', (s) => ({ ...s, genVersion: '4' })],
    ['genVersion missing', ({ genVersion: _g, ...rest }) => rest],
    ['levelNumber 0', (s) => ({ ...s, levelNumber: 0 })],
    ['levelNumber 150.5', (s) => ({ ...s, levelNumber: 150.5 })],
    ['a start with every goal cleared (already won)', (s) => ({ ...s, start: { ...s.start, board: s.start.board.map((v) => (v === GOAL ? 0 : v)) } })],
    ['a history state from another seed', (s) => ({ ...s, history: { ...s.history, present: { ...s.history.present, seed: s.start.seed + 1 } } })],
    ['a board cell out of range', (s) => ({ ...s, start: { ...s.start, board: s.start.board.map((v, i) => (i === 0 ? 99 : v)) } })],
    ['an unknown tray piece', (s) => ({ ...s, history: { ...s.history, present: { ...s.history.present, tray: [{ id: 'nope' }, null, null] } } })],
    ['history.past not an array', (s) => ({ ...s, history: { ...s.history, past: {} } })],
    ['a bare GameState', (s) => s.start],
    ['an endless envelope', (s) => ({ v: 1, history: s.history })],
  ];

  it.each(corruptions)('%s', (_name, corrupt) => {
    // Arrange: a real v4 save, then the damage.
    const good = JSON.parse(JSON.stringify(playedSave(222, 5))) as LevelSave;
    store.data.set(LEVEL_KEY, JSON.stringify(corrupt(good)));
    // Act / Assert
    expect(() => loadLevel()).not.toThrow();
    expect(loadLevel()).toBeNull();
    // …and the undamaged save still loads (the corruption, not the level, was the problem).
    store.data.set(LEVEL_KEY, JSON.stringify(good));
    expect(loadLevel()?.levelNumber).toBe(222);
  });

  it('a v4-stamped save of an UNSHIPPED level (601+) parses (the UI’s resumable() then drops it: no table entry)', () => {
    // Documents current behaviour: storage validates shape + version only;
    // playableLevel(601) is null, so the UI never resumes it.
    const s = playedSave(600);
    saveLevel({ ...s, levelNumber: 601 });
    expect(loadLevel()?.levelNumber).toBe(601);
    expect(playableLevel(601)).toBeNull();
  });

  it('a save whose present state was swapped (no placement) still round-trips', () => {
    const level = playableLevel(333)!;
    const h = commit(createHistory(level.start), swapTray(level.start, level.gen));
    const save: LevelSave = { levelNumber: 333, genVersion: 4, start: level.start, history: h };
    saveLevel(save);
    const loaded = loadLevel();
    expect(loaded).toEqual(save);
    expect((loaded!.history.present as GameState).board).toEqual(level.start.board);
  });
});

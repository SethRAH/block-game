/**
 * Complementary save-migration coverage for PR C (beyond storage.test.ts):
 *  • a real "app update" that bumps LEVEL_GEN_VERSION: the old level save is
 *    discarded (fresh level), while the endless save and progress survive;
 *  • a bump SCOPED to later levels (levelGenVersion) keeps saves of earlier ones;
 *  • every writer touches only its own key, and every key is distinct;
 *  • a legacy placeholder key is ignored and never touched;
 *  • corrupt / truncated saves → fresh, never a throw;
 *  • THEME_KEY / SCREEN_KEY exact stored format, round-trips and bad values.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  applyMove,
  commit,
  createHistory,
  GOAL,
  LEVEL_GEN_VERSION,
  levelGenVersion,
  newGame,
  playableLevel,
  type History,
} from '../src/core/index.ts';
import * as storage from '../src/pwa/storage.ts';
import {
  clearLevel,
  DEFAULT_SAVE,
  ENDLESS_KEY,
  LEVEL_KEY,
  loadEndless,
  loadLevel,
  loadSave,
  loadScreen,
  loadThemeChoice,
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
  type Screen,
} from '../src/pwa/storage.ts';
import { CLASSIC, resolveTheme, REWARD_THEMES, THEMES } from '../src/ui/themes.ts';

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

function played(start: History['present'], moves: number, gen?: object): History {
  let h = createHistory(start);
  for (let i = 0; i < moves; i++) {
    let next: History | null = null;
    for (let slot = 0; slot < 3 && !next; slot++)
      for (let r = 0; r < 8 && !next; r++)
        for (let c = 0; c < 8 && !next; c++) {
          const res = applyMove(h.present, slot, r, c, gen);
          if (res.ok && (!start.board.includes(GOAL) || res.result.state.board.includes(GOAL))) next = commit(h, res.result.state);
        }
    if (!next) break;
    h = next;
  }
  return h;
}

/** A real in-progress level save, from the shipped table. */
function levelSave(n: number, moves = 1): LevelSave {
  const level = playableLevel(n)!;
  return { levelNumber: n, genVersion: levelGenVersion(n), start: level.start, history: played(level.start, moves, level.gen) };
}

/**
 * The storage module as a build whose generator stamps EVERY level with
 * version `v` would load it (a whole-campaign bump).
 */
async function storageAtGenVersion(v: number): Promise<typeof storage> {
  vi.resetModules();
  vi.doMock('../src/core/game.ts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/core/game.ts')>()),
    LEVEL_GEN_VERSION: v,
    levelGenVersion: () => v,
  }));
  return import('../src/pwa/storage.ts');
}

describe('an app update that bumps LEVEL_GEN_VERSION', () => {
  it('sanity: the version-substitute harness accepts a save at the SAME version', async () => {
    saveLevel(levelSave(3));
    const same = await storageAtGenVersion(levelGenVersion(3));
    expect(same.loadLevel()?.levelNumber).toBe(3);
  });

  it('discards the in-progress level (→ fresh) but keeps endless and progress byte-for-byte', async () => {
    // Arrange: everything the current build writes.
    const endless = played(newGame(5), 6);
    saveEndless(endless);
    const progress: SaveData = { level: 9, bestStars: { '1': 3, '5': 2, '8': 1 }, unlocked: [REWARD_THEMES[0]!.id] };
    writeSave(progress);
    saveLevel(levelSave(9, 2));
    saveThemeChoice(REWARD_THEMES[0]!.id);
    saveScreen('level');
    const before = new Map(store.data);

    // Act: the next build (generator v+1) starts up and reads everything.
    const next = await storageAtGenVersion(levelGenVersion(9) + 1);
    const level = next.loadLevel();
    const loadedEndless = next.loadEndless();
    const loadedProgress = next.loadSave();
    const theme = next.loadThemeChoice();
    const screen = next.loadScreen();

    // Assert
    expect(level).toBeNull(); // the old level starts fresh
    expect(loadedEndless).toEqual(endless);
    expect(loadedProgress).toEqual(progress); // stars and themes are never lost to a regenerate
    expect(theme).toBe(REWARD_THEMES[0]!.id);
    expect(screen).toBe('level'); // the UI then finds no resumable level and shows the map
    expect(store.data).toEqual(before); // reading never rewrites or deletes anything
  });

  it('a save from an OLDER generator is refused by the current build', async () => {
    const v = levelGenVersion(2) - 1;
    const older = await storageAtGenVersion(v);
    const s = levelSave(2);
    older.saveLevel({ ...s, genVersion: v });
    expect(JSON.parse(store.data.get(LEVEL_KEY)!).genVersion).toBe(v);
    expect(loadLevel()).toBeNull();
  });

  it('the endless save format carries no generator version, so it can never be invalidated by one', () => {
    saveEndless(played(newGame(2), 3));
    const raw = JSON.parse(store.data.get(ENDLESS_KEY)!) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(['history', 'v']);
    expect(raw.v).toBe(1);
  });
});

describe('the v3 bump is scoped to levels 21 and up', () => {
  // v3 changed only the stage-5+ warm-ups; levels 1–20 are byte-identical to
  // v2, so a save of one of them made before the update must still resume.
  // v4 changed only levels 101+, so 21–100 keep version 3.
  it('levels 1–20 keep version 2, 21–100 version 3, 101 and up are version 4', () => {
    expect(LEVEL_GEN_VERSION).toBe(4);
    for (const n of [1, 5, 11, 16, 20]) expect(levelGenVersion(n), `level ${n}`).toBe(2);
    for (const n of [21, 22, 26, 71, 76, 100]) expect(levelGenVersion(n), `level ${n}`).toBe(3);
    for (const n of [101, 102, 105, 106, 400, 12_345]) expect(levelGenVersion(n), `level ${n}`).toBe(4);
  });

  it('a v3 save of level 21–100 (made before the v4 update) still resumes', () => {
    for (const n of [21, 76, 100]) {
      saveLevel({ ...levelSave(n, 2), genVersion: 3 });
      expect(loadLevel()?.levelNumber, `level ${n}`).toBe(n);
    }
  });

  it('a v2 save of level 1–20 (made before the update) still resumes', () => {
    for (const n of [1, 16, 20]) {
      saveLevel({ ...levelSave(n, 2), genVersion: 2 });
      expect(loadLevel()?.levelNumber, `level ${n}`).toBe(n);
    }
  });

  it('a v2 save of level 21+ is discarded (→ fresh), a v3 one resumes', () => {
    for (const n of [21, 22, 76]) {
      saveLevel({ ...levelSave(n, 2), genVersion: 2 });
      expect(loadLevel(), `level ${n} v2`).toBeNull();
      saveLevel({ ...levelSave(n, 2), genVersion: 3 });
      expect(loadLevel()?.levelNumber, `level ${n} v3`).toBe(n);
    }
  });
});

describe('keys and writers stay separate', () => {
  const KEYS = [ENDLESS_KEY, LEVEL_KEY, PROGRESS_KEY, THEME_KEY, SCREEN_KEY];

  it('every key is distinct, namespaced and versioned', () => {
    expect(new Set(KEYS).size).toBe(KEYS.length);
    for (const k of KEYS) expect(k).toMatch(/^block-game:[a-z]+:v\d+$/);
    expect(ENDLESS_KEY).toBe('block-game:endless:v1'); // the shipped endless key, unchanged
  });

  const writers: [string, () => void, string][] = [
    ['saveEndless', () => saveEndless(createHistory(newGame(1))), ENDLESS_KEY],
    ['saveLevel', () => saveLevel(levelSave(1)), LEVEL_KEY],
    ['clearLevel', () => clearLevel(), LEVEL_KEY],
    ['writeSave', () => writeSave(DEFAULT_SAVE), PROGRESS_KEY],
    ['saveThemeChoice', () => saveThemeChoice('theme:ocean'), THEME_KEY],
    ['saveScreen', () => saveScreen('endless'), SCREEN_KEY],
  ];
  it.each(writers)('%s touches only its own key', (_name, write, key) => {
    write();
    expect([...store.touched]).toEqual([key]);
  });

  it('readers never write', () => {
    store.data.set(LEVEL_KEY, '{oops');
    store.data.set(PROGRESS_KEY, '[]');
    loadEndless();
    loadLevel();
    loadSave();
    loadThemeChoice();
    loadScreen();
    expect(store.touched.size).toBe(0);
  });

  it('the legacy placeholder key block-game:save:v1 is ignored and never touched', () => {
    const legacy = JSON.stringify({ level: 12, bestStars: { '1': 3 }, unlocked: ['theme:candy'] });
    store.data.set('block-game:save:v1', legacy);
    expect(loadSave()).toEqual(DEFAULT_SAVE); // not silently adopted
    writeSave({ level: 2, bestStars: { '1': 1 }, unlocked: [] });
    saveLevel(levelSave(1));
    clearLevel();
    expect(store.data.get('block-game:save:v1')).toBe(legacy);
    expect(store.touched.has('block-game:save:v1')).toBe(false);
  });

  it('a level save in the endless slot (and vice versa) is rejected, not misread', () => {
    store.data.set(ENDLESS_KEY, JSON.stringify(levelSave(2)));
    store.data.set(LEVEL_KEY, JSON.stringify({ v: 1, history: createHistory(newGame(4)) }));
    expect(loadEndless()).toBeNull();
    expect(loadLevel()).toBeNull();
  });
});

describe('corrupt or old level saves → a fresh level, never a throw', () => {
  it('every truncation of a real save is refused', () => {
    const raw = JSON.stringify(levelSave(6, 3));
    for (let cut = 0; cut < raw.length; cut += Math.max(1, Math.floor(raw.length / 300))) {
      store.data.set(LEVEL_KEY, raw.slice(0, cut));
      expect(() => loadLevel()).not.toThrow();
      expect(loadLevel()).toBeNull();
    }
    store.data.set(LEVEL_KEY, raw);
    expect(loadLevel()?.levelNumber).toBe(6);
  });

  it('old or foreign shapes are refused', () => {
    const good = JSON.parse(JSON.stringify(levelSave(3))) as Record<string, unknown>;
    const shapes: unknown[] = [
      { v: 1, level: 3, history: good.history }, // an endless-style envelope with a level number
      { ...good, genVersion: String(levelGenVersion(3)) }, // version as a string
      { ...good, levelNumber: 3, genVersion: levelGenVersion(3), start: good.history }, // start is a history
      { ...good, history: good.start }, // history is a bare state
    ];
    for (const s of shapes) {
      store.data.set(LEVEL_KEY, JSON.stringify(s));
      expect(loadLevel()).toBeNull();
    }
  });

  it('a level save whose start is a DIFFERENT level is still self-consistent, so it loads as saved', () => {
    // Documents current behaviour: the save is trusted as one game (the UI
    // checks only that its level number ships and is unlocked).
    const s = { ...levelSave(4), levelNumber: 5 };
    saveLevel(s);
    expect(loadLevel()?.levelNumber).toBe(5);
  });
});

describe('THEME_KEY and SCREEN_KEY', () => {
  it('store the plain id / screen name (not JSON)', () => {
    saveThemeChoice('theme:forest');
    saveScreen('endless');
    expect(store.data.get(THEME_KEY)).toBe('theme:forest');
    expect(store.data.get(SCREEN_KEY)).toBe('endless');
  });

  it.each(THEMES.map((t) => t.id))('theme %s round-trips and resolves once unlocked', (id) => {
    saveThemeChoice(id);
    expect(loadThemeChoice()).toBe(id);
    const all = REWARD_THEMES.map((t) => t.id);
    expect(resolveTheme(loadThemeChoice(), all).id).toBe(id);
  });

  it('a chosen theme that is not (or no longer) unlocked falls back to classic, and comes back once unlocked', () => {
    const ocean = REWARD_THEMES[1]!;
    saveThemeChoice(ocean.id);
    expect(resolveTheme(loadThemeChoice(), [])).toBe(CLASSIC);
    expect(loadThemeChoice()).toBe(ocean.id); // the choice itself is kept
    expect(resolveTheme(loadThemeChoice(), [ocean.id])).toBe(ocean);
  });

  it.each(['', ' ', 'theme:nope', 'theme:candy ', 'THEME:CANDY', '"theme:candy"', 'null', 'undefined', 'x'.repeat(10_000)])(
    'a bad stored theme %j falls back to classic',
    (bad) => {
      store.data.set(THEME_KEY, bad);
      expect(resolveTheme(loadThemeChoice(), REWARD_THEMES.map((t) => t.id))).toBe(CLASSIC);
    },
  );

  it.each<Screen>(['map', 'level', 'endless'])('screen %s round-trips', (s) => {
    saveScreen(s);
    expect(loadScreen()).toBe(s);
  });

  it.each(['', 'Level', ' level', 'level\n', '"level"', 'ENDLESS', 'endless ', 'stage', '0', '{}'])(
    'a bad stored screen %j opens the map',
    (bad) => {
      store.data.set(SCREEN_KEY, bad);
      expect(loadScreen()).toBe('map');
    },
  );
});

import { describe, it, expect } from 'vitest';
import {
  applyMove,
  commit,
  createHistory,
  newGame,
  placementsIn,
  starsFor,
  swapTray,
  undo,
  type History,
} from '../src/core/index.ts';
import { DEFAULT_SAVE, parseSaveData, type SaveData } from '../src/pwa/storage.ts';
import { goalsLeft } from '../src/ui/play.ts';
import { nodeState, recordWin, visibleStages } from '../src/ui/progress.ts';
import {
  availableThemes,
  CLASSIC,
  resolveTheme,
  REWARD_THEMES,
  rewardForStage,
  THEMES,
} from '../src/ui/themes.ts';

function placeAnywhere(h: History): History {
  const s = h.present;
  for (let slot = 0; slot < 3; slot++)
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        const res = applyMove(s, slot, r, c);
        if (res.ok) return commit(h, res.result.state);
      }
  throw new Error('no move');
}

describe('stars', () => {
  it('always at least 1 for a win, 3 near perfect play', () => {
    expect(starsFor(3, 3)).toBe(3);
    expect(starsFor(8, 3)).toBe(3); // 2·3 + 2
    expect(starsFor(9, 3)).toBe(2);
    expect(starsFor(16, 3)).toBe(2); // 4·3 + 4
    expect(starsFor(17, 3)).toBe(1);
    expect(starsFor(500, 9)).toBe(1);
  });

  it('counts placements only: swaps and undone moves are free', () => {
    let h = createHistory(newGame(3));
    h = placeAnywhere(h);
    h = commit(h, swapTray(h.present));
    h = placeAnywhere(h);
    expect(placementsIn(h)).toBe(2);
    h = undo(h);
    expect(placementsIn(h)).toBe(1);
  });
});

describe('recordWin', () => {
  it('keeps the BEST stars, unlocks the next level, and does not mutate its input', () => {
    const start: SaveData = { level: 3, bestStars: { '1': 3, '2': 2 }, unlocked: [] };
    const snapshot = structuredClone(start);
    const a = recordWin(start, 2, 1);
    expect(start).toEqual(snapshot);
    expect(a.data.bestStars['2']).toBe(2); // a worse replay keeps the best
    expect(a.data.level).toBe(3); // replaying an old level never re-locks
    const b = recordWin(start, 3, 3);
    expect(b.data.bestStars['3']).toBe(3);
    expect(b.data.level).toBe(4);
    expect(b.stageEnd).toBe(false);
    expect(b.reward).toBeNull();
  });

  it("a stage's last level grants its theme once, recorded in unlocked", () => {
    const first = recordWin({ ...DEFAULT_SAVE, level: 5 }, 5, 2);
    expect(first.stageEnd).toBe(true);
    expect(first.reward?.id).toBe(rewardForStage(1)!.id);
    expect(first.data.unlocked).toEqual([rewardForStage(1)!.id]);
    const again = recordWin(first.data, 5, 3);
    expect(again.stageEnd).toBe(true);
    expect(again.reward).toBeNull();
    expect(again.data.unlocked).toEqual([rewardForStage(1)!.id]);
    expect(recordWin({ ...DEFAULT_SAVE, level: 10 }, 10, 3).reward?.id).toBe(rewardForStage(2)!.id);
  });

  it('past the last reward theme, a stage end still celebrates with no reward', () => {
    const n = (REWARD_THEMES.length + 1) * 5;
    const out = recordWin({ ...DEFAULT_SAVE, level: n }, n, 3);
    expect(out.stageEnd).toBe(true);
    expect(out.reward).toBeNull();
  });

  it('always produces data the storage parser accepts', () => {
    let data: SaveData = DEFAULT_SAVE;
    for (let n = 1; n <= 40; n++) data = recordWin(data, n, (n % 3) + 1).data;
    expect(parseSaveData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  });
});

describe('map', () => {
  const data: SaveData = { level: 7, bestStars: { '1': 3, '2': 1, '3': 2, '4': 3, '5': 3, '6': 1 }, unlocked: [] };

  it('levels unlock in order', () => {
    expect(nodeState(data, 1)).toBe('done');
    expect(nodeState(data, 6)).toBe('done');
    expect(nodeState(data, 7)).toBe('open');
    expect(nodeState(data, 8)).toBe('locked');
    expect(nodeState(DEFAULT_SAVE, 1)).toBe('open');
    expect(nodeState(DEFAULT_SAVE, 2)).toBe('locked');
  });

  it('shows the reached stages plus one locked preview, capped at what ships', () => {
    expect(visibleStages(DEFAULT_SAVE, 100)).toBe(2);
    expect(visibleStages(data, 100)).toBe(3);
    expect(visibleStages({ ...data, level: 101 }, 100)).toBe(20);
    expect(visibleStages({ ...data, level: 6 }, 5)).toBe(1);
  });
});

describe('themes', () => {
  it('each theme maps every palette index to a color, with unique short ids', () => {
    const ids = new Set(THEMES.map((t) => t.id));
    expect(ids.size).toBe(THEMES.length);
    for (const t of THEMES) {
      expect(t.colors).toHaveLength(8);
      for (const c of t.colors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(t.id.length).toBeLessThanOrEqual(64); // SaveData's reward-id bound
    }
  });

  it('only unlocked themes are available; an unknown choice falls back to classic', () => {
    expect(availableThemes([])).toEqual([CLASSIC]);
    const candy = REWARD_THEMES[0]!;
    expect(availableThemes([candy.id, 'sticker:cat'])).toEqual([CLASSIC, candy]);
    expect(resolveTheme(candy.id, [candy.id])).toBe(candy);
    expect(resolveTheme(candy.id, [])).toBe(CLASSIC); // chosen but not unlocked
    expect(resolveTheme('nonsense', [])).toBe(CLASSIC);
    expect(resolveTheme(null, [])).toBe(CLASSIC);
  });
});

describe('goal counter', () => {
  it('counts the GOAL cells left on the board', () => {
    expect(goalsLeft(newGame(1).board)).toBe(0);
    expect(goalsLeft([9, 0, 9, 3, 9])).toBe(3);
  });
});

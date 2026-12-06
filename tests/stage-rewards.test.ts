/**
 * Rewards for stages 21+ (levels 101+): one GENERATED color theme per stage.
 *  • unlock-once: the first win of a stage's last level grants its theme;
 *    replays never re-grant or duplicate it; stages 8–20 stay reward-less;
 *  • stages 1–7 keep their exact hand-picked themes;
 *  • generated palettes are deterministic (golden), readable on the dark board
 *    (contrast + color-distance guard), and distinct from their neighbours;
 *  • applying a theme only sets --c1..--c8 — never the GOAL tile, never the
 *    stored board indices;
 *  • no save migration: an old save loads as-is and `unlocked` only grows.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { GOAL, LEVEL_COUNT, LEVELS_PER_STAGE, PALETTE_SIZE, playableLevel } from '../src/core/index.ts';
import { DEFAULT_SAVE, parseSaveData, type SaveData } from '../src/pwa/storage.ts';
import {
  BOARD_BG,
  contrast,
  deltaE,
  DISTINCT_WINDOW,
  GOAL_FACES,
  MIN_ANY_DISTANCE,
  MIN_BOARD_CONTRAST,
  MIN_GOAL_DELTA,
  MIN_NEXT_DELTA,
  MIN_PAIR_DELTA,
  MIN_THEME_DISTANCE,
  oklchHex,
  paletteDistance,
  paletteProblem,
  stagePaletteSeries,
} from '../src/ui/palette.ts';
import { recordWin } from '../src/ui/progress.ts';
import {
  applyTheme,
  availableThemes,
  CLASSIC,
  FIRST_GENERATED_STAGE,
  LAST_STAGE,
  resolveTheme,
  REWARD_THEMES,
  rewardForStage,
  stageTheme,
  stageThemeId,
  themeById,
  THEMES,
  type Theme,
} from '../src/ui/themes.ts';

const lastLevelOf = (stage: number): number => stage * LEVELS_PER_STAGE;
const generated: Theme[] = Array.from({ length: LAST_STAGE - FIRST_GENERATED_STAGE + 1 }, (_, i) =>
  stageTheme(FIRST_GENERATED_STAGE + i)!,
);

describe('which stages give a reward', () => {
  it('ships stages 21..120 and a generated theme for each', () => {
    expect(LAST_STAGE).toBe(LEVEL_COUNT / LEVELS_PER_STAGE);
    expect(LAST_STAGE).toBeGreaterThanOrEqual(120);
    expect(generated).toHaveLength(LAST_STAGE - 20);
    for (const [i, t] of generated.entries()) {
      const stage = FIRST_GENERATED_STAGE + i;
      expect(t.id).toBe(`theme:stage-${stage}`);
      expect(rewardForStage(stage)).toBe(t); // the same object every time
      expect(themeById(t.id)).toBe(t);
    }
  });

  it('stages 1–7 keep their hand-picked themes, exactly', () => {
    expect(REWARD_THEMES.map((t) => t.id)).toEqual([
      'theme:candy', 'theme:ocean', 'theme:sunset', 'theme:forest', 'theme:rainbow', 'theme:space', 'theme:fruit',
    ]);
    expect(REWARD_THEMES[0]!.colors).toEqual(['#fda4af', '#f9a8d4', '#f0abfc', '#c4b5fd', '#a5b4fc', '#93c5fd', '#fcd34d', '#fdba74']);
    expect(REWARD_THEMES[6]!.colors).toEqual(['#fde047', '#f87171', '#fb923c', '#a3e635', '#c084fc', '#f472b6', '#4ade80', '#fca5a5']);
    expect(CLASSIC.colors).toEqual(['#facc15', '#38bdf8', '#f97316', '#a78bfa', '#34d399', '#f472b6', '#4ade80', '#fb7185']);
    for (let s = 1; s <= 7; s++) expect(rewardForStage(s)).toBe(REWARD_THEMES[s - 1]);
    expect(THEMES).toEqual([CLASSIC, ...REWARD_THEMES]);
  });

  it('stages 8–20 stay reward-less, and nothing exists outside the shipped stages', () => {
    for (let s = 8; s < FIRST_GENERATED_STAGE; s++) expect(rewardForStage(s)).toBeNull();
    for (const s of [0, -1, 1.5, NaN, LAST_STAGE + 1, 10_000]) expect(rewardForStage(s)).toBeNull();
    expect(stageTheme(7)).toBeNull();
    expect(stageTheme(20)).toBeNull();
  });
});

describe('unlock-once for a stage 21+ reward', () => {
  it("the first win of stage 21's last level grants its theme; a replay never re-grants it", () => {
    const n = lastLevelOf(21); // level 105
    const before: SaveData = { level: n, bestStars: { '104': 2 }, unlocked: ['theme:candy'] };

    const first = recordWin(before, n, 2);
    expect(first.stageEnd).toBe(true);
    expect(first.reward).toBe(stageTheme(21));
    expect(first.data.unlocked).toEqual(['theme:candy', 'theme:stage-21']);

    const again = recordWin(first.data, n, 3);
    expect(again.stageEnd).toBe(true); // still the calm stage-end celebration …
    expect(again.reward).toBeNull(); // … but no "New colors!" the second time
    expect(again.data.unlocked).toEqual(['theme:candy', 'theme:stage-21']);
  });

  it('non-final levels of a 21+ stage never grant anything', () => {
    for (let n = 101; n < 105; n++) {
      const out = recordWin({ ...DEFAULT_SAVE, level: n }, n, 3);
      expect(out.stageEnd).toBe(false);
      expect(out.reward).toBeNull();
      expect(out.data.unlocked).toEqual([]);
    }
  });

  it('every stage 21+ grants exactly its own theme, once', () => {
    let data: SaveData = { ...DEFAULT_SAVE, level: 101, unlocked: REWARD_THEMES.map((t) => t.id) };
    for (let stage = FIRST_GENERATED_STAGE; stage <= LAST_STAGE; stage++) {
      const out = recordWin(data, lastLevelOf(stage), 1);
      expect(out.reward?.id).toBe(stageThemeId(stage));
      expect(recordWin(out.data, lastLevelOf(stage), 3).reward).toBeNull();
      data = out.data;
    }
    expect(new Set(data.unlocked).size).toBe(data.unlocked.length);
    expect(data.unlocked).toHaveLength(7 + generated.length);
    expect(parseSaveData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  });
});

describe('generated palettes', () => {
  it('are deterministic: pinned colors, and a fresh generator rebuilds the same ones', () => {
    expect(stageTheme(21)!.colors).toEqual(['#a9b519', '#05e9fa', '#b195ff', '#86e989', '#02b8fd', '#faafff', '#05c6a5', '#b6ceff']);
    expect(stageTheme(60)!.colors).toEqual(['#6dbd30', '#bfdeff', '#ff6b92', '#00fed1', '#a392ff', '#ffceb9', '#05b8d2', '#ffc3fc']);
    expect(stageTheme(120)!.colors).toEqual(['#d0a001', '#31f2d1', '#81a3ff', '#cbdf61', '#04bdcf', '#d7c8ff', '#5dc16d', '#a2daff']);

    const fresh = stagePaletteSeries(FIRST_GENERATED_STAGE, THEMES.map((t) => t.colors), PALETTE_SIZE);
    for (const t of [...generated].reverse()) expect(fresh(Number(t.id.split('-')[1]))).toEqual(t.colors);
  });

  it('every one is readable: contrast on the board, distinct colors, unlike the goal tile', () => {
    for (const t of generated) {
      expect(t.colors).toHaveLength(PALETTE_SIZE);
      expect(paletteProblem(t.colors), t.id).toBeNull();
      for (const c of t.colors) {
        expect(c).toMatch(/^#[0-9a-f]{6}$/);
        expect(contrast(c, BOARD_BG)).toBeGreaterThanOrEqual(MIN_BOARD_CONTRAST);
        for (const g of GOAL_FACES) expect(deltaE(c, g)).toBeGreaterThanOrEqual(MIN_GOAL_DELTA);
      }
      for (let i = 0; i < PALETTE_SIZE; i++)
        for (let j = i + 1; j < PALETTE_SIZE; j++) {
          const next = j === i + 1 || (i === 0 && j === PALETTE_SIZE - 1);
          expect(deltaE(t.colors[i]!, t.colors[j]!)).toBeGreaterThanOrEqual(next ? MIN_NEXT_DELTA : MIN_PAIR_DELTA);
        }
    }
  });

  it('are distinct: from the hand-picked themes and recent stages, and never a near-repeat', () => {
    expect(new Set(generated.map((t) => t.id)).size).toBe(generated.length);
    for (const [i, t] of generated.entries()) {
      for (const h of THEMES) expect(paletteDistance(t.colors, h.colors)).toBeGreaterThanOrEqual(MIN_THEME_DISTANCE);
      for (let j = 0; j < i; j++) {
        const d = paletteDistance(t.colors, generated[j]!.colors);
        expect(d).toBeGreaterThanOrEqual(i - j <= DISTINCT_WINDOW ? MIN_THEME_DISTANCE : MIN_ANY_DISTANCE);
      }
    }
  });

  it('the guard itself: catches dark, look-alike and goal-like colors', () => {
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(deltaE('#123456', '#123456')).toBe(0);
    expect(oklchHex(0.7, 0.4, 30)).toMatch(/^#[0-9a-f]{6}$/); // out of gamut → clamped, still a color
    const ok = stageTheme(21)!.colors;
    expect(paletteProblem(ok)).toBeNull();
    expect(paletteProblem(['#1e3a8a', ...ok.slice(1)])).toMatch(/too dark/);
    expect(paletteProblem([ok[0]!, ok[0]!, ...ok.slice(2)])).toMatch(/~/);
    expect(paletteProblem(['#fde68a', ...ok.slice(1)])).toMatch(/goal/);
  });
});

describe('applying a theme', () => {
  const realDocument = (globalThis as { document?: unknown }).document;
  afterEach(() => {
    (globalThis as { document?: unknown }).document = realDocument;
  });

  it('sets --c1..--c8 only (never the GOAL tile) and leaves board indices alone', () => {
    const props = new Map<string, string>();
    (globalThis as { document?: unknown }).document = {
      documentElement: { style: { setProperty: (k: string, v: string) => props.set(k, v) } },
    };
    const level = playableLevel(105)!;
    const board = JSON.stringify(level.start.board);
    const t = stageTheme(21)!;

    applyTheme(t);

    expect([...props.keys()]).toEqual(Array.from({ length: PALETTE_SIZE }, (_, i) => `--c${i + 1}`));
    for (let i = 0; i < PALETTE_SIZE; i++) expect(props.get(`--c${i + 1}`)).toBe(t.colors[i]);
    expect(JSON.stringify(level.start.board)).toBe(board); // stored indices never change
    expect(JSON.parse(board).flat(2)).toContain(GOAL); // and the level still has its goal tiles
  });

  it('style.css never themes the GOAL tile', () => {
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
    expect(GOAL).toBe(PALETTE_SIZE + 1);
    expect(css).not.toMatch(new RegExp(`--c${GOAL}\\b`));
    // The goal's --col is a fixed color, not a palette variable.
    const goalRule = new RegExp(`\\[data-c='${GOAL}'\\]\\s*\\{\\s*--col:\\s*([^;]+);`).exec(css);
    expect(goalRule?.[1]).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('no save migration', () => {
  it('an old save (hand-picked themes only) loads unchanged and the list only grows', () => {
    const old = { level: 106, bestStars: { '1': 3, '105': 1 }, unlocked: ['theme:candy', 'theme:ocean', 'sticker:cat'] };
    const loaded = parseSaveData(JSON.parse(JSON.stringify(old)))!;
    expect(loaded).toEqual(old);
    expect(availableThemes(loaded.unlocked).map((t) => t.id)).toEqual(['theme:classic', 'theme:candy', 'theme:ocean']);

    // She already beat level 105 before this update: replaying it now grants stage 21's theme once.
    const out = recordWin(loaded, 105, 2);
    expect(out.data.unlocked).toEqual([...old.unlocked, 'theme:stage-21']);
    expect(out.data.bestStars).toEqual({ '1': 3, '105': 2 });
    expect(out.data.level).toBe(106);
    expect(recordWin(out.data, 105, 3).data.unlocked).toEqual(out.data.unlocked);
  });

  it('the picker lists every unlocked theme, generated ones by stage; unknown ids are ignored', () => {
    const unlocked = ['theme:stage-40', 'theme:fruit', 'theme:stage-21', 'theme:stage-7', 'theme:stage-021', `theme:stage-${LAST_STAGE + 1}`, 'theme:candy'];
    expect(availableThemes(unlocked).map((t) => t.id)).toEqual([
      'theme:classic', 'theme:candy', 'theme:fruit', 'theme:stage-21', 'theme:stage-40',
    ]);
    expect(resolveTheme('theme:stage-40', unlocked)).toBe(stageTheme(40));
    expect(resolveTheme('theme:stage-41', unlocked)).toBe(CLASSIC); // not unlocked
    expect(resolveTheme('theme:stage-7', unlocked)).toBe(CLASSIC); // not a real theme
  });
});

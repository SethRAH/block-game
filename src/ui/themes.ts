/**
 * themes.ts — block COLOR THEMES (palette swaps), the stage-end rewards.
 *
 * Board cells store a theme-agnostic palette INDEX (1..PALETTE_SIZE); a theme
 * only changes which CSS color each index maps to (via the `--c1`..`--c8`
 * custom properties that style.css reads). Stored indices never change, so
 * switching themes needs no save migration.
 *
 * Stages 1–7 unlock the hand-picked {@link REWARD_THEMES}; stages 8–20 have no
 * reward; every stage from {@link FIRST_GENERATED_STAGE} on unlocks its own
 * GENERATED theme ({@link stageTheme}, see `palette.ts`): deterministic per
 * stage number, readable on the dark board, and distinct from its neighbours.
 * The GOAL tile (index PALETTE_SIZE + 1) is never themed.
 *
 * The catalog is pure data; only {@link applyTheme} touches the DOM.
 */
import { LEVEL_COUNT, LEVELS_PER_STAGE, PALETTE_SIZE } from '../core/index.ts';
import { stagePaletteSeries } from './palette.ts';

export interface Theme {
  /** Reward id, as recorded in `SaveData.unlocked` (the classic one is free). */
  readonly id: string;
  /** Short name for the picker. */
  readonly name: string;
  /** CSS colors for palette indices 1..PALETTE_SIZE. */
  readonly colors: readonly string[];
}

/** Everyone starts with this one; it is never "unlocked". */
export const CLASSIC: Theme = {
  id: 'theme:classic',
  name: 'Classic',
  colors: ['#facc15', '#38bdf8', '#f97316', '#a78bfa', '#34d399', '#f472b6', '#4ade80', '#fb7185'],
};

/** Stage rewards, in the order stages unlock them (stage 1 → the first). */
export const REWARD_THEMES: readonly Theme[] = [
  { id: 'theme:candy', name: 'Candy', colors: ['#fda4af', '#f9a8d4', '#f0abfc', '#c4b5fd', '#a5b4fc', '#93c5fd', '#fcd34d', '#fdba74'] },
  { id: 'theme:ocean', name: 'Ocean', colors: ['#67e8f9', '#22d3ee', '#38bdf8', '#60a5fa', '#2dd4bf', '#5eead4', '#a5f3fc', '#818cf8'] },
  { id: 'theme:sunset', name: 'Sunset', colors: ['#fde047', '#fb923c', '#f87171', '#f472b6', '#fbbf24', '#f97316', '#e879f9', '#fca5a5'] },
  { id: 'theme:forest', name: 'Forest', colors: ['#bef264', '#4ade80', '#22c55e', '#a3e635', '#86efac', '#facc15', '#2dd4bf', '#d9f99d'] },
  { id: 'theme:rainbow', name: 'Rainbow', colors: ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'] },
  { id: 'theme:space', name: 'Space', colors: ['#e0e7ff', '#a78bfa', '#818cf8', '#c084fc', '#f0abfc', '#67e8f9', '#fde68a', '#94a3b8'] },
  { id: 'theme:fruit', name: 'Fruit', colors: ['#fde047', '#f87171', '#fb923c', '#a3e635', '#c084fc', '#f472b6', '#4ade80', '#fca5a5'] },
];

/** The hand-picked themes: classic plus the stage 1–7 rewards. */
export const THEMES: readonly Theme[] = [CLASSIC, ...REWARD_THEMES];

/** The first stage whose reward is a generated theme (levels 101+). */
export const FIRST_GENERATED_STAGE = 21;
/** The last stage that ships (and so the last generated theme). */
export const LAST_STAGE = Math.floor(LEVEL_COUNT / LEVELS_PER_STAGE);

/** The stable reward id of stage `stage`'s generated theme. */
export const stageThemeId = (stage: number): string => `theme:stage-${stage}`;
const STAGE_ID_RE = /^theme:stage-([1-9]\d{0,5})$/;

const stagePalette = stagePaletteSeries(
  FIRST_GENERATED_STAGE,
  THEMES.map((t) => t.colors),
  PALETTE_SIZE,
);
const stageThemes = new Map<number, Theme>();

/**
 * Stage `stage`'s generated theme (stages {@link FIRST_GENERATED_STAGE} to
 * {@link LAST_STAGE}), else `null`. Built lazily — the first call for a stage
 * builds every generated palette before it — and always the same object.
 */
export function stageTheme(stage: number): Theme | null {
  if (!Number.isInteger(stage) || stage < FIRST_GENERATED_STAGE || stage > LAST_STAGE) return null;
  let t = stageThemes.get(stage);
  if (!t) {
    t = { id: stageThemeId(stage), name: `Stage ${stage} colors`, colors: stagePalette(stage) };
    stageThemes.set(stage, t);
  }
  return t;
}

/** The stage a generated theme's id belongs to, or `null` if it is not one. */
function stageOfId(id: string | null): number | null {
  const m = id === null ? null : STAGE_ID_RE.exec(id);
  return m && stageTheme(Number(m[1])) ? Number(m[1]) : null;
}

export function themeById(id: string | null): Theme | undefined {
  const stage = stageOfId(id);
  return stage !== null ? (stageTheme(stage) ?? undefined) : THEMES.find((t) => t.id === id);
}

/**
 * The theme finishing stage `stage` unlocks: hand-picked for stages 1–7, none
 * for 8–20, a generated one for 21 up to the last shipped stage.
 */
export function rewardForStage(stage: number): Theme | null {
  if (stage >= FIRST_GENERATED_STAGE) return stageTheme(stage);
  return REWARD_THEMES[stage - 1] ?? null;
}

/**
 * Themes the player may pick, in unlock order: classic, every unlocked
 * hand-picked theme, then every unlocked generated theme by stage. Ids that
 * are not themes (or not shipped stages) are ignored.
 */
export function availableThemes(unlocked: readonly string[]): Theme[] {
  const handPicked = THEMES.filter((t) => t === CLASSIC || unlocked.includes(t.id));
  const stages = unlocked
    .map(stageOfId)
    .filter((s): s is number => s !== null)
    .sort((a, b) => a - b);
  return [...handPicked, ...stages.map((s) => stageTheme(s)!)];
}

/** The theme to show: the chosen one if it is available, else classic. */
export function resolveTheme(choice: string | null, unlocked: readonly string[]): Theme {
  return availableThemes(unlocked).find((t) => t.id === choice) ?? CLASSIC;
}

/** Swap the palette: set `--c1`..`--c8` on the document root. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement.style;
  for (let i = 0; i < PALETTE_SIZE; i++) root.setProperty(`--c${i + 1}`, theme.colors[i] ?? CLASSIC.colors[i]!);
}

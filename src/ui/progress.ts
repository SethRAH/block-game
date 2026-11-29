/**
 * progress.ts — pure progress rules for the level map (no DOM, no storage):
 * recording a win, and which map nodes are done / open / locked.
 */
import { LEVELS_PER_STAGE, levelPosition } from '../core/index.ts';
import type { SaveData } from '../pwa/storage.ts';
import { rewardForStage, type Theme } from './themes.ts';

export interface WinOutcome {
  /** Progress after the win (a new object; the input is not mutated). */
  readonly data: SaveData;
  /** Stars earned this time. */
  readonly stars: number;
  /** True when this was a stage's last level. */
  readonly stageEnd: boolean;
  /** The theme unlocked by THIS win (first stage completion only), else null. */
  readonly reward: Theme | null;
}

/**
 * Record winning level `n` with `stars`: keep the BEST stars for the level,
 * unlock the next level, and on a stage's last level grant its reward theme
 * (once — replaying never re-grants or duplicates it).
 */
export function recordWin(data: SaveData, n: number, stars: number): WinOutcome {
  const key = String(n);
  const best = Math.max(data.bestStars[key] ?? 0, stars);
  const { stage, level } = levelPosition(n);
  const stageEnd = level === LEVELS_PER_STAGE;
  const theme = stageEnd ? rewardForStage(stage) : null;
  const reward = theme && !data.unlocked.includes(theme.id) ? theme : null;
  return {
    data: {
      level: Math.max(data.level, n + 1),
      bestStars: { ...data.bestStars, [key]: best },
      unlocked: reward ? [...data.unlocked, reward.id] : [...data.unlocked],
    },
    stars,
    stageEnd,
    reward,
  };
}

export type NodeState = 'done' | 'open' | 'locked';

/** A level is open once every earlier one is won; done once it has stars. */
export function nodeState(data: SaveData, n: number): NodeState {
  if (n > data.level) return 'locked';
  return data.bestStars[String(n)] !== undefined ? 'done' : 'open';
}

/**
 * How many stages the map shows: every stage with an open level, plus the
 * next one (locked) as something to look forward to — capped at what ships.
 */
export function visibleStages(data: SaveData, levelCount: number): number {
  const stages = Math.ceil(levelCount / LEVELS_PER_STAGE);
  const reached = Math.ceil(Math.min(data.level, levelCount) / LEVELS_PER_STAGE);
  return Math.min(stages, reached + 1);
}

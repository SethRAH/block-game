/**
 * Complementary coverage for PR C's pure progress rules (beyond progress.test.ts):
 *  • stars.ts — threshold edges over a whole grid, monotonicity, and that swaps
 *    and undone moves never count, on REAL shipped levels and in a seeded fuzz;
 *  • a full simulated campaign: levels unlock strictly in order, each reward
 *    theme is granted exactly once and in stage order, and replays never
 *    re-grant, re-lock, or lower anything.
 */
import { describe, it, expect } from 'vitest';
import {
  applyMove,
  commit,
  createHistory,
  createRng,
  LEVEL_COUNT,
  LEVELS_PER_STAGE,
  MAX_STARS,
  newGame,
  placementsIn,
  playableLevel,
  starsFor,
  swapTray,
  undo,
  type History,
} from '../src/core/index.ts';
import { DEFAULT_SAVE, parseSaveData, totalStars, type SaveData } from '../src/pwa/storage.ts';
import { nodeState, recordWin, visibleStages } from '../src/ui/progress.ts';
import {
  availableThemes,
  CLASSIC,
  FIRST_GENERATED_STAGE,
  LAST_STAGE,
  resolveTheme,
  REWARD_THEMES,
  rewardForStage,
  stageTheme,
} from '../src/ui/themes.ts';
import { act, cachedLevel, chooseAction } from './helpers.ts';

describe('starsFor: thresholds and monotonicity', () => {
  it('sits exactly on 2·perfect+2 and 4·perfect+4 for every plausible level size', () => {
    for (let perfect = 1; perfect <= 40; perfect++) {
      const three = 2 * perfect + 2;
      const two = 4 * perfect + 4;
      expect(starsFor(perfect, perfect)).toBe(3); // perfect play
      expect(starsFor(three, perfect)).toBe(3);
      expect(starsFor(three + 1, perfect)).toBe(2);
      expect(starsFor(two, perfect)).toBe(2);
      expect(starsFor(two + 1, perfect)).toBe(1);
    }
  });

  it('is always 1..MAX_STARS, never rises with more placements, never falls with a harder level', () => {
    for (let perfect = 1; perfect <= 30; perfect++) {
      let prev = MAX_STARS;
      for (let placements = 0; placements <= 400; placements++) {
        const s = starsFor(placements, perfect);
        expect(Number.isInteger(s) && s >= 1 && s <= MAX_STARS).toBe(true);
        expect(s).toBeLessThanOrEqual(prev);
        prev = s;
        expect(starsFor(placements, perfect + 1)).toBeGreaterThanOrEqual(s);
      }
    }
  });

  it('a huge count still earns a star (a win is never 0 stars)', () => {
    expect(starsFor(Number.MAX_SAFE_INTEGER, 1)).toBe(1);
  });
});

/** Play `moves` on a level history, with the level's generator options. */
function playMoves(h: History, moves: readonly { slot: number; r: number; c: number }[], gen: object): History {
  for (const m of moves) {
    const res = applyMove(h.present, m.slot, m.r, m.c, gen);
    if (!res.ok) throw new Error(`move rejected: ${res.error}`);
    h = commit(h, res.result.state);
  }
  return h;
}

/** Any legal placement on the present state (for detours). */
function anyPlacement(h: History, gen: object): History | null {
  const s = h.present;
  for (let slot = 0; slot < 3; slot++)
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++) {
        const res = applyMove(s, slot, r, c, gen);
        if (res.ok) return commit(h, res.result.state);
      }
  return null;
}

describe('placementsIn on real shipped levels', () => {
  const LEVELS = [1, 3, 5, 6, 10, 23, 50, 100];

  it.each(LEVELS)('level %i: the perfect solution counts exactly `perfect` and earns 3 stars', (n) => {
    // Arrange
    const level = playableLevel(n)!;
    const solution = cachedLevel(n).solution;
    // Act
    const h = playMoves(createHistory(level.start), solution, level.gen);
    // Assert
    expect(placementsIn(h)).toBe(level.perfect);
    expect(starsFor(placementsIn(h), level.perfect)).toBe(3);
  });

  it.each(LEVELS)('level %i: undone placements and undone swaps along the way cost nothing', (n) => {
    // Arrange
    const level = playableLevel(n)!;
    const solution = cachedLevel(n).solution;
    let h = createHistory(level.start);
    // Act: before every solution move, try a placement then take it back, and a swap then take it back.
    for (const m of solution) {
      const tried = anyPlacement(h, level.gen);
      if (tried) h = undo(tried);
      h = undo(commit(h, swapTray(h.present, level.gen)));
      h = playMoves(h, [m], level.gen);
    }
    // Assert
    expect(placementsIn(h)).toBe(level.perfect);
    expect(starsFor(placementsIn(h), level.perfect)).toBe(3);
  });

  it('a KEPT swap is not a placement either (score unchanged, count unchanged)', () => {
    const level = playableLevel(7)!;
    let h = createHistory(level.start);
    h = commit(h, swapTray(h.present, level.gen));
    h = commit(h, swapTray(h.present, level.gen));
    expect(placementsIn(h)).toBe(0);
    h = anyPlacement(h, level.gen)!;
    h = commit(h, swapTray(h.present, level.gen));
    expect(placementsIn(h)).toBe(1);
  });

  it('Restart (a fresh history from the start) resets the count', () => {
    const level = playableLevel(4)!;
    const played = playMoves(createHistory(level.start), cachedLevel(4).solution.slice(0, 2), level.gen);
    expect(placementsIn(played)).toBe(2);
    expect(placementsIn(createHistory(level.start))).toBe(0);
  });
});

describe('placementsIn fuzz (seeded): equals the true number of live placements', () => {
  it.each([1, 2, 3, 4, 5])('driver seed %i, 300 random placements / swaps / undos', (seed) => {
    // Arrange: track the true count alongside the history (a stack mirrors undo).
    const pick = createRng(1000 + seed);
    let h = createHistory(newGame(seed));
    const counts = [0];
    // Act
    for (let i = 0; i < 300; i++) {
      const a = chooseAction(h, pick);
      h = act(h, a);
      if (a.kind === 'undo') counts.pop();
      else counts.push(counts[counts.length - 1]! + (a.kind === 'place' ? 1 : 0));
      // Assert at every step
      expect(placementsIn(h)).toBe(counts[counts.length - 1]);
    }
  });
});

/** Every node 1..count must be done below `level`, open at it, locked above it. */
function expectInOrder(data: SaveData, count: number): void {
  for (let n = 1; n <= count; n++) {
    const want = n < data.level ? 'done' : n === data.level ? 'open' : 'locked';
    expect(nodeState(data, n), `level ${n} with progress ${data.level}`).toBe(want);
  }
}

describe('a whole campaign, in order, then replayed', () => {
  const count = LEVEL_COUNT;

  it('ships whole stages and at least as many stages as reward themes', () => {
    expect(count % LEVELS_PER_STAGE).toBe(0);
    expect(count / LEVELS_PER_STAGE).toBeGreaterThanOrEqual(REWARD_THEMES.length);
  });

  it('unlocks one level at a time and grants each reward theme once, in stage order', () => {
    // Arrange
    const rng = createRng(77);
    let data: SaveData = DEFAULT_SAVE;
    const granted: string[] = [];
    expectInOrder(data, count);
    let prevVisible = visibleStages(data, count);

    // Act + Assert after every win
    for (let n = 1; n <= count; n++) {
      expect(nodeState(data, n)).toBe('open'); // the only level she can play next
      const stars = rng.int(1, 3);
      const out = recordWin(data, n, stars);
      data = out.data;

      expect(data.level).toBe(n + 1);
      expect(data.bestStars[String(n)]).toBe(stars);
      expect(out.stageEnd).toBe(n % LEVELS_PER_STAGE === 0);
      const stage = Math.ceil(n / LEVELS_PER_STAGE);
      expect(out.reward).toBe(out.stageEnd ? rewardForStage(stage) : null);
      if (out.reward) granted.push(out.reward.id);
      expect(data.unlocked).toEqual(granted);

      expectInOrder(data, count);
      const visible = visibleStages(data, count);
      expect(visible).toBeGreaterThanOrEqual(prevVisible);
      prevVisible = visible;
    }

    // Assert: the end state
    // Stages 1–7: the hand-picked themes; 8–20: none; 21 on: one generated theme each.
    const stageThemes = Array.from({ length: LAST_STAGE - FIRST_GENERATED_STAGE + 1 }, (_, i) =>
      stageTheme(FIRST_GENERATED_STAGE + i)!,
    );
    expect(stageThemes.length).toBeGreaterThan(0);
    expect(granted).toEqual([...REWARD_THEMES, ...stageThemes].map((t) => t.id));
    expect(availableThemes(data.unlocked)).toEqual([CLASSIC, ...REWARD_THEMES, ...stageThemes]);
    for (const t of [...REWARD_THEMES, ...stageThemes]) expect(resolveTheme(t.id, data.unlocked)).toBe(t);
    expect(visibleStages(data, count)).toBe(count / LEVELS_PER_STAGE);
    expect(parseSaveData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  }, 30_000); // a whole 600-level campaign: ~1 s alone, slower under full-suite load

  it('replaying every level in any order never re-grants, re-locks, or lowers a best', () => {
    // Arrange: a finished campaign.
    let data: SaveData = DEFAULT_SAVE;
    for (let n = 1; n <= count; n++) data = recordWin(data, n, 1).data;
    const unlockedAfter = [...data.unlocked];
    const rng = createRng(4242);

    // Act: 3 shuffled replays of all levels with random stars.
    for (let round = 0; round < 3; round++) {
      const order = rng.shuffle(Array.from({ length: count }, (_, i) => i + 1));
      for (const n of order) {
        const before = data;
        const out = recordWin(before, n, rng.int(1, 3));
        data = out.data;
        // Assert
        expect(out.reward).toBeNull();
        expect(data.unlocked).toEqual(unlockedAfter);
        expect(data.level).toBe(count + 1);
        expect(data.bestStars[String(n)]).toBeGreaterThanOrEqual(before.bestStars[String(n)]!);
        expect(totalStars(data)).toBeGreaterThanOrEqual(totalStars(before));
      }
    }
    expect(totalStars(data)).toBeLessThanOrEqual(count * MAX_STARS);
    expect(parseSaveData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  });

  it('a theme already present in unlocked is never re-granted or duplicated', () => {
    const candy = rewardForStage(1)!;
    const out = recordWin({ level: 5, bestStars: {}, unlocked: ['sticker:cat', candy.id] }, 5, 3);
    expect(out.reward).toBeNull();
    expect(out.data.unlocked).toEqual(['sticker:cat', candy.id]);
  });

  it('other, unrelated unlocks do not block a stage reward', () => {
    const out = recordWin({ level: 10, bestStars: {}, unlocked: ['sticker:cat', rewardForStage(1)!.id] }, 10, 2);
    expect(out.reward).toBe(rewardForStage(2));
    expect(out.data.unlocked).toEqual(['sticker:cat', rewardForStage(1)!.id, rewardForStage(2)!.id]);
  });

  it('a tampered best for a still-locked level does not unlock it', () => {
    const data: SaveData = { level: 2, bestStars: { '1': 3, '9': 3 }, unlocked: [] };
    expect(nodeState(data, 9)).toBe('locked');
    expect(nodeState(data, 2)).toBe('open');
  });

  it('past the last shipped level, every shipped node is done and no stage is hidden', () => {
    let data: SaveData = DEFAULT_SAVE;
    for (let n = 1; n <= count; n++) data = recordWin(data, n, 2).data;
    for (let n = 1; n <= count; n++) expect(nodeState(data, n)).toBe('done');
    expect(visibleStages({ ...data, level: 100_000 }, count)).toBe(count / LEVELS_PER_STAGE);
  });
});

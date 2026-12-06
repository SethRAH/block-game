import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import {
  applyMove,
  isLevelComplete,
  LEVEL_COUNT,
  LEVEL_GEN_VERSION,
  levelGen,
  playableLevel,
} from '../src/core/index.ts';
import { PREBUILT_LEVELS } from '../src/core/prebuilt-format.ts';
import table from '../src/core/prebuilt-levels.json';
import { cachedLevel } from './helpers.ts';

/** Regenerating levels 1–100 takes several seconds. */
const REGEN_TIMEOUT_MS = 120_000;
/**
 * The last level fully regenerated here. A v4 level (101+) takes ~30 s–2 min
 * to build, so those are regenerated from a SAMPLE (prebuilt-v4-regen.test.ts)
 * and checked by the band tests (levels-v4-bands-*.test.ts) instead.
 */
const FULL_REGEN_LAST = 100;

describe('pre-generated level table', () => {
  it('is built by the current generator version and ships every level', () => {
    expect(table.genVersion).toBe(LEVEL_GEN_VERSION);
    expect(table.levels.length).toBe(PREBUILT_LEVELS);
    expect(LEVEL_COUNT).toBe(PREBUILT_LEVELS);
  });

  // The staleness guard: if this fails, run `npm run levels` and commit the result.
  it('matches createLevel exactly for every level 1–100, and its perfect solution wins', () => {
    for (let n = 1; n <= FULL_REGEN_LAST; n++) {
      const level = cachedLevel(n);
      const playable = playableLevel(n);
      expect(playable, `level ${n}`).not.toBeNull();
      expect(playable!.start, `level ${n} start`).toEqual(level.start);
      expect(playable!.gen, `level ${n} gen`).toEqual(level.gen);
      expect(playable!.perfect, `level ${n} perfect`).toBe(level.solution.length);
      expect(playable!.par, `level ${n} par`).toBe(level.solution.length); // 1–100: par = perfect

      let s = playable!.start;
      expect(isLevelComplete(s)).toBe(false);
      for (const m of level.solution) {
        const res = applyMove(s, m.slot, m.r, m.c, playable!.gen);
        if (!res.ok) throw new Error(`level ${n}: solution move rejected (${res.error})`);
        s = res.result.state;
      }
      expect(isLevelComplete(s), `level ${n} won`).toBe(true);
    }
  }, REGEN_TIMEOUT_MS);

  it('returns null for levels that are not shipped', () => {
    for (const n of [0, -1, 1.5, NaN, PREBUILT_LEVELS + 1]) expect(playableLevel(n)).toBeNull();
  });

  it('hands out independent states (callers cannot corrupt the table)', () => {
    const a = playableLevel(1)!;
    (a.start.board as number[])[0] = 5;
    expect(playableLevel(1)!.start.board[0]).not.toBe(5);
  });

  it('levelGen is the generator tuning createLevel uses', () => {
    for (const n of [1, 5, 6, 12, 25]) expect(levelGen(n)).toEqual(cachedLevel(n).gen);
  });
});

describe('no level generation on the play path', () => {
  // createLevel / the solver / the playtester are slow (~70 ms, worst ~0.6 s
  // per level): the app must only ever read the pre-generated table.
  const SLOW =
    /\b(createLevel|solveLevel|playLevel|prebuiltEntry)\b|levels\.ts'|solver\.ts'|playtest\.ts'|prebuilt-format\.ts'/;
  const files = [
    ...readdirSync('src/ui').map((f) => `src/ui/${f}`),
    ...readdirSync('src/pwa').map((f) => `src/pwa/${f}`),
    'src/main.ts',
  ];

  it.each(files)('%s never calls the level generator', (file) => {
    expect(readFileSync(file, 'utf8')).not.toMatch(SLOW);
  });

  it('the runtime loader reads the table and never generates', () => {
    const src = readFileSync('src/core/prebuilt.ts', 'utf8');
    expect(src).not.toMatch(/\b(createLevel|solveLevel|playLevel|prebuiltEntry)\(/);
    // Type-only imports are erased; a VALUE import would pull the generator in.
    expect(src).not.toMatch(/^import (?!type )[^;]*from '\.\/(solver|playtest|prebuilt-format)\.ts'/m);
  });
});

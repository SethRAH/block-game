/**
 * Complementary checks on the PRE-GENERATED level table (PR C), beyond the
 * full regenerate-and-compare in prebuilt.test.ts:
 *  • the committed JSON file itself (raw entries, exact bytes `npm run levels` writes),
 *  • a LEVEL_GEN_VERSION mismatch really disables the table (forces a rebuild),
 *  • corrupt entries are refused rather than played,
 *  • the "no generator on the play path" static guard keeps covering the right files.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GOAL, LEVEL_GEN_VERSION, levelGenVersion, LEVELS_PER_STAGE, PALETTE_SIZE, pieceById } from '../src/core/index.ts';
import { findFullLines } from '../src/core/grid.ts';
import { PREBUILT_LEVELS, prebuiltEntry, type PrebuiltTable } from '../src/core/prebuilt-format.ts';

const TABLE_PATH = 'src/core/prebuilt-levels.json';
const rawText = readFileSync(TABLE_PATH, 'utf8');
const committed = JSON.parse(rawText) as PrebuiltTable;

afterEach(() => {
  vi.doUnmock('../src/core/prebuilt-levels.json');
  vi.resetModules();
});

describe('committed prebuilt-levels.json', () => {
  it('is byte-for-byte what scripts/build-levels.ts writes for its own content', () => {
    // Arrange: the script's exact serialization (one level per line, trailing newline).
    const body = committed.levels.map((l) => '    ' + JSON.stringify(l)).join(',\n');
    const expected = `{\n  "genVersion": ${committed.genVersion},\n  "levels": [\n${body}\n  ]\n}\n`;
    // Assert: so hand edits / reformatting / reordered keys are caught.
    expect(rawText).toBe(expected);
  });

  it('every raw entry has exactly the stored fields, in range', () => {
    expect(Object.keys(committed).sort()).toEqual(['genVersion', 'levels']);
    expect(committed.genVersion).toBe(LEVEL_GEN_VERSION);
    expect(committed.levels).toHaveLength(PREBUILT_LEVELS);
    expect(PREBUILT_LEVELS % LEVELS_PER_STAGE).toBe(0); // whole stages only

    committed.levels.forEach((e, i) => {
      const n = i + 1;
      // Levels 1–100 (gen v2/v3) carry no par (their par is `perfect`); v4 levels store one.
      const keys = levelGenVersion(n) >= 4 ? ['board', 'tray', 'rngState', 'perfect', 'par'] : ['board', 'tray', 'rngState', 'perfect'];
      expect(Object.keys(e), `level ${n}`).toEqual(keys);
      if (e.par !== undefined) {
        expect(Number.isInteger(e.par) && e.par >= 1, `level ${n} par`).toBe(true);
        expect(e.perfect, `level ${n}: perfect play earns 3 stars at par`).toBeLessThanOrEqual(2 * e.par + 2);
      }
      const full = findFullLines(e.board);
      expect(full.rows.length + full.cols.length, `level ${n} starts with a complete line`).toBe(0);
      expect(e.board, `level ${n} board`).toHaveLength(64);
      for (const v of e.board) expect(Number.isInteger(v) && v >= 0 && v <= GOAL, `level ${n} cell ${v}`).toBe(true);
      expect(e.board.filter((v) => v === GOAL).length, `level ${n} goals`).toBeGreaterThan(0);
      expect(e.board.some((v) => v > PALETTE_SIZE && v !== GOAL)).toBe(false);
      expect(e.tray, `level ${n} tray`).toHaveLength(3);
      for (const id of e.tray) expect(id !== null && pieceById(id) !== undefined, `level ${n} piece ${id}`).toBe(true);
      expect(Number.isInteger(e.rngState) && e.rngState >= 0 && e.rngState <= 0xffffffff).toBe(true);
      expect(Number.isInteger(e.perfect) && e.perfect >= 1, `level ${n} perfect`).toBe(true);
    });
  });

  it('EVERY shipped level is distinct: no two share a board + first tray', () => {
    // Under gen v2 levels 71 and 76 (the first level of stages 15 and 16) were
    // identical: a one-line L1 has few layouts. v3 walks the warm-up's target
    // line over all 16 lines and gives it a shaped piece, so no known
    // duplicates are left, and none is allowed.
    const KNOWN_DUPLICATES: number[][] = [];
    const firstSeen = new Map<string, number>();
    const dups: number[][] = [];
    committed.levels.forEach((e, i) => {
      const key = JSON.stringify([e.board, e.tray]);
      const prev = firstSeen.get(key);
      if (prev === undefined) firstSeen.set(key, i + 1);
      else dups.push([prev, i + 1]);
    });
    expect(dups).toEqual(KNOWN_DUPLICATES);
  });

  it('raw entries equal a fresh prebuiltEntry() at stage boundaries and the ends', () => {
    // A sample (the full regenerate is in prebuilt.test.ts); compares the RAW
    // stored entry, not the parsed GameState, so the on-disk shape is pinned too.
    for (const n of [1, 2, 5, 6, 10, 11, 50, 51, 95, 96, 99, 100]) {
      expect(committed.levels[n - 1], `level ${n}`).toEqual(prebuiltEntry(n));
    }
  }, 60_000);

  it('the build script stamps the CURRENT LEVEL_GEN_VERSION and writes every shipped level', () => {
    const script = readFileSync('scripts/build-levels.ts', 'utf8');
    expect(script).toMatch(/genVersion: LEVEL_GEN_VERSION/);
    expect(script).toMatch(/length: PREBUILT_LEVELS/);
    expect(script).toMatch(/prebuilt-levels\.json/);
  });
});

/** Import prebuilt.ts fresh against a substitute table. */
async function loadWithTable(table: unknown): Promise<typeof import('../src/core/prebuilt.ts')> {
  vi.resetModules();
  vi.doMock('../src/core/prebuilt-levels.json', () => ({ default: table }));
  return import('../src/core/prebuilt.ts');
}

describe('a stale or damaged table is never played', () => {
  it('sanity: the substitute-table harness loads the real table unchanged', async () => {
    const m = await loadWithTable(committed);
    expect(m.LEVEL_COUNT).toBe(PREBUILT_LEVELS);
    expect(m.playableLevel(1)).not.toBeNull();
  });

  it.each([LEVEL_GEN_VERSION - 1, LEVEL_GEN_VERSION + 1, 0])(
    'a table built by generator v%i ships 0 levels (forces `npm run levels`)',
    async (v) => {
      // Arrange
      const m = await loadWithTable({ ...committed, genVersion: v });
      // Act / Assert
      expect(m.LEVEL_COUNT).toBe(0);
      for (const n of [1, 2, PREBUILT_LEVELS]) expect(m.playableLevel(n)).toBeNull();
    },
  );

  it('a table missing its genVersion is treated as stale', async () => {
    const m = await loadWithTable({ levels: committed.levels });
    expect(m.LEVEL_COUNT).toBe(0);
    expect(m.playableLevel(1)).toBeNull();
  });

  it('a corrupt entry is refused (null), neighbours still play', async () => {
    const levels = committed.levels.map((e) => ({ ...e }));
    levels[1] = { ...levels[1]!, board: levels[1]!.board.slice(0, 10) }; // short board
    levels[2] = { ...levels[2]!, tray: ['no-such-piece', 'dot-0', 'dot-0'] }; // unknown piece
    levels[3] = { ...levels[3]!, board: levels[3]!.board.map((v, i) => (i === 0 ? 42 : v)) }; // bad cell
    const m = await loadWithTable({ ...committed, levels });
    expect(m.playableLevel(1)).not.toBeNull();
    expect(m.playableLevel(2)).toBeNull();
    expect(m.playableLevel(3)).toBeNull();
    expect(m.playableLevel(4)).toBeNull();
    expect(m.playableLevel(5)).not.toBeNull();
  });

  it('a shorter table ships only what it has', async () => {
    const m = await loadWithTable({ ...committed, levels: committed.levels.slice(0, 7) });
    expect(m.LEVEL_COUNT).toBe(7);
    expect(m.playableLevel(7)).not.toBeNull();
    expect(m.playableLevel(8)).toBeNull();
  });
});

describe('the "no generator on the play path" guard keeps holding', () => {
  // Same pattern as prebuilt.test.ts; duplicated so these self-tests pin it.
  const SLOW =
    /\b(createLevel|solveLevel|playLevel|prebuiltEntry)\b|levels\.ts'|solver\.ts'|playtest\.ts'|prebuilt-format\.ts'/;

  function tsFilesUnder(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f).replace(/\\/g, '/');
      return statSync(p).isDirectory() ? tsFilesUnder(p) : p.endsWith('.ts') ? [p] : [];
    });
  }

  it('the guard pattern flags every way of reaching the generator', () => {
    const bad = [
      "import { createLevel } from '../core/index.ts';",
      'const l = createLevel(3);',
      'solveLevel(s, gen)',
      'playLevel(level, rng)',
      'prebuiltEntry(4)',
      "import { levelSeed } from '../core/levels.ts';",
      "import { solveLevel } from '../core/solver.ts';",
      "import '../core/playtest.ts';",
      "import { PREBUILT_LEVELS } from '../core/prebuilt-format.ts';",
    ];
    for (const s of bad) expect(s, s).toMatch(SLOW);
    // …and does not trip on the legitimate table reader.
    for (const ok of ['playableLevel(n)', 'LEVEL_COUNT', 'levelGen(n)', "from '../core/index.ts'"]) {
      expect(ok).not.toMatch(SLOW);
    }
  });

  it('covers every .ts under src/ui and src/pwa, nested folders included, plus main.ts', () => {
    const files = [...tsFilesUnder('src/ui'), ...tsFilesUnder('src/pwa'), 'src/main.ts'];
    expect(files.length).toBeGreaterThanOrEqual(10);
    expect(files).toContain('src/ui/index.ts');
    expect(files).toContain('src/pwa/storage.ts');
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(SLOW);
  });

  it('the app never imports core internals directly, only the public barrel', () => {
    // Keeps the guard meaningful: every core value the app uses is a named
    // import from core/index.ts, so the name check above sees it.
    for (const f of [...tsFilesUnder('src/ui'), ...tsFilesUnder('src/pwa'), 'src/main.ts']) {
      const imports = [...readFileSync(f, 'utf8').matchAll(/from '([^']*\/core\/[^']*)'/g)].map((m) => m[1]);
      for (const i of imports) expect(i, `${f} imports ${i}`).toMatch(/\/core\/index\.ts$/);
    }
  });
});

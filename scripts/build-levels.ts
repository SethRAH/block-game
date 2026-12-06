/**
 * Pre-generate the shipped level table: `npm run levels`.
 * Writes src/core/prebuilt-levels.json from createLevel(1..PREBUILT_LEVELS).
 * Re-run (and commit the result) whenever LEVEL_GEN_VERSION changes;
 * tests/prebuilt.test.ts fails until you do.
 *
 * A v4 level (101+) takes ~30 s–2 min to generate (it is playtested hundreds
 * of times), so levels are built in PARALLEL on worker threads, one level per
 * task. Every level is deterministic in its number, so the result does not
 * depend on the worker count or order. `LEVEL_WORKERS=n` overrides the count.
 *
 * `npm run levels -- --reuse-below=N` keeps the committed entries of levels
 * 1..N-1 (only when the table already has the current genVersion) and
 * regenerates the rest — for iterating on the v4 levels without rebuilding
 * the frozen ones. A clean build never needs it.
 *
 * `LEVEL_CACHE=<file>` appends every finished entry to that file (JSON lines)
 * and, on the next run, reuses the entries it already holds — so a long build
 * that is interrupted, or fails on one level, resumes instead of starting over.
 * Only use it while the generator is unchanged; delete the file otherwise.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { LEVEL_GEN_VERSION } from '../src/core/game.ts';
import { PREBUILT_LEVELS, prebuiltEntry, type PrebuiltEntry, type PrebuiltTable } from '../src/core/prebuilt-format.ts';

const OUT = new URL('../src/core/prebuilt-levels.json', import.meta.url);

/** The exact bytes of the table file: one level per line, so diffs stay readable. */
function serializeTable(table: PrebuiltTable): string {
  const body = table.levels.map((l) => '    ' + JSON.stringify(l)).join(',\n');
  return `{\n  "genVersion": ${table.genVersion},\n  "levels": [\n${body}\n  ]\n}\n`;
}

type Job = { n: number };
type Done = { n: number; entry?: PrebuiltEntry; error?: string; ms: number };

if (!isMainThread) {
  parentPort!.on('message', ({ n }: Job) => {
    const t = performance.now();
    let msg: Done;
    try {
      msg = { n, entry: prebuiltEntry(n), ms: Math.round(performance.now() - t) };
    } catch (e) {
      msg = { n, error: String(e), ms: Math.round(performance.now() - t) };
    }
    parentPort!.postMessage(msg);
  });
} else {
  await main();
}

async function main(): Promise<void> {
  const t0 = performance.now();
  const reuseArg = process.argv.find((a) => a.startsWith('--reuse-below='));
  const reuseBelow = reuseArg ? Number(reuseArg.split('=')[1]) : 1;
  const levels: Array<PrebuiltEntry | undefined> = new Array(PREBUILT_LEVELS);
  if (reuseBelow > 1) {
    const old = JSON.parse(readFileSync(OUT, 'utf8')) as PrebuiltTable;
    if (old.genVersion !== LEVEL_GEN_VERSION) throw new Error('--reuse-below needs a table of the current genVersion');
    for (let n = 1; n < reuseBelow && n <= old.levels.length; n++) levels[n - 1] = old.levels[n - 1];
  }
  const cache = process.env.LEVEL_CACHE;
  if (cache && existsSync(cache)) {
    for (const line of readFileSync(cache, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const { v, n, entry } = JSON.parse(line) as { v: number; n: number; entry: PrebuiltEntry };
      if (v === LEVEL_GEN_VERSION && n >= 1 && n <= PREBUILT_LEVELS && !levels[n - 1]) levels[n - 1] = entry;
    }
  }
  // Slowest (v4) levels first, so the pool doesn't end on one long straggler.
  const todo = Array.from({ length: PREBUILT_LEVELS }, (_, i) => i + 1)
    .filter((n) => !levels[n - 1])
    .sort((a, b) => b - a);
  const workers = Math.max(1, Math.min(todo.length, Number(process.env.LEVEL_WORKERS) || availableParallelism() - 1));
  const failures: string[] = [];
  let done = 0;
  const total = todo.length;
  await Promise.all(
    Array.from({ length: workers }, () => {
      const w = new Worker(new URL(import.meta.url));
      return new Promise<void>((resolve, reject) => {
        const next = () => {
          const n = todo.shift();
          if (n === undefined) {
            void w.terminate().then(() => resolve());
            return;
          }
          w.postMessage({ n } satisfies Job);
        };
        w.on('message', (m: Done) => {
          done++;
          if (m.entry) {
            levels[m.n - 1] = m.entry;
            if (cache) appendFileSync(cache, JSON.stringify({ v: LEVEL_GEN_VERSION, n: m.n, entry: m.entry }) + '\n');
          } else failures.push(`level ${m.n}: ${m.error}`);
          if (m.n > 100 || m.error) {
            const tag = m.entry ? `perfect ${m.entry.perfect} par ${m.entry.par ?? '-'}` : 'FAILED';
            console.log(`  level ${m.n}: ${tag} (${(m.ms / 1000).toFixed(1)} s) [${done}/${total}]`);
          }
          next();
        });
        w.on('error', reject);
        next();
      });
    }),
  );
  if (failures.length > 0) {
    console.error(failures.join('\n'));
    throw new Error(`${failures.length} level(s) failed; table NOT written`);
  }
  const table: PrebuiltTable = { genVersion: LEVEL_GEN_VERSION, levels: levels as PrebuiltEntry[] };
  writeFileSync(OUT, serializeTable(table));
  const secs = Math.round((performance.now() - t0) / 1000);
  console.log(`wrote ${levels.length} levels (gen v${LEVEL_GEN_VERSION}) in ${secs} s on ${workers} workers`);
}

/**
 * Pre-generate the shipped level table: `npm run levels`.
 * Writes src/core/prebuilt-levels.json from createLevel(1..PREBUILT_LEVELS).
 * Re-run (and commit the result) whenever LEVEL_GEN_VERSION changes;
 * tests/prebuilt.test.ts fails until you do.
 */
import { writeFileSync } from 'node:fs';
import { LEVEL_GEN_VERSION } from '../src/core/game.ts';
import { PREBUILT_LEVELS, prebuiltEntry, type PrebuiltTable } from '../src/core/prebuilt-format.ts';

const t0 = performance.now();
const levels = Array.from({ length: PREBUILT_LEVELS }, (_, i) => prebuiltEntry(i + 1));
const table: PrebuiltTable = { genVersion: LEVEL_GEN_VERSION, levels };
// One level per line: small, and diffs stay readable.
const body = levels.map((l) => '    ' + JSON.stringify(l)).join(',\n');
const json = `{\n  "genVersion": ${table.genVersion},\n  "levels": [\n${body}\n  ]\n}\n`;
const out = new URL('../src/core/prebuilt-levels.json', import.meta.url);
writeFileSync(out, json);
console.log(`wrote ${levels.length} levels (gen v${LEVEL_GEN_VERSION}) in ${Math.round(performance.now() - t0)} ms`);

/** SPIKE: summarise harder-levels.ts JSON outputs per stage position. Usage: summarize.ts out1.json [out2.json ...] */
import { readFileSync } from 'node:fs';
import { quantile } from '../../src/core/playtest.ts';
import type { LevelReport } from './harder-levels.ts';
const pct = (x: number) => `${Math.round(x * 100)}%`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
for (const f of process.argv.slice(2)) {
  const all = JSON.parse(readFileSync(f, 'utf8')) as LevelReport[];
  const name = f.replace(/.*[\/]/, '').replace('.json', '');
  const rows: string[] = [];
  let pass = 0;
  for (let pos = 0; pos <= 5; pos++) {
    const rs = all.filter((r) => (pos === 0 || r.pos === pos));
    const ok = rs.filter((r) => r.ok);
    const fail = rs.length - ok.length;
    const slogOk = ok.filter((r) => r.half.median <= 20 && r.half.p90 <= 35).length;
    const swapOk = ok.filter((r) => r.half.swapP90 <= 2).length;
    const gOk = ok.filter((r) => r.greedy.three >= 0.4 && r.greedy.three <= 0.7).length;
    const hOk = ok.filter((r) => r.half.three >= 0.15 && r.half.three <= 0.4).length;
    const allOk = ok.filter((r) => r.half.median <= 20 && r.half.p90 <= 35 && r.half.swapP90 <= 2 && r.greedy.three >= 0.4 && r.greedy.three <= 0.7 && r.half.three >= 0.15 && r.half.three <= 0.4).length;
    if (pos === 0) pass = allOk / Math.max(1, rs.length);
    const P = ok.map((r) => r.perfect);
    rows.push(
      `  ${pos === 0 ? 'ALL' : 'L' + pos} n=${rs.length} fail=${fail} perfect ${Math.min(...P)}-${Math.max(...P)} (avg ${mean(P).toFixed(1)}) trueMin ${Math.min(...ok.map((r) => r.bestSeen))}-${Math.max(...ok.map((r) => r.bestSeen))} (avg ${mean(ok.map((r) => r.bestSeen)).toFixed(1)}) grMed ${mean(ok.map((r) => r.greedy.median)).toFixed(1)}` +
        ` | half med ${quantile(ok.map((r) => r.half.median), 0.5)}/max ${Math.max(...ok.map((r) => r.half.median))} p90 max ${Math.max(...ok.map((r) => r.half.p90))} slogOK ${slogOk}/${ok.length}` +
        ` | swapP90 max ${Math.max(...ok.map((r) => r.half.swapP90))} ok ${swapOk}/${ok.length} (mean/run ${mean(ok.map((r) => r.half.swapMean)).toFixed(2)})` +
        ` | 3★ greedy ${pct(mean(ok.map((r) => r.greedy.three)))} inBand ${gOk}/${ok.length}, half ${pct(mean(ok.map((r) => r.half.three)))} inBand ${hOk}/${ok.length}` +
        ` | allBands ${allOk}/${rs.length} | ${Math.round(mean(ok.map((r) => r.ms)))}ms cand ${Math.round(mean(ok.map((r) => r.candidates)))}`,
    );
  }
  console.log(`${name}  [ALL-BANDS ${pct(pass)}]`);
  console.log(rows.join('\n'));
}

/** SPIKE: today's shipped levels measured on the same bands (stars with the shipped par = solver perfect, and with par-from-spread). */
import { createLevel, levelPosition } from '../../src/core/levels.ts';
import { quantile } from '../../src/core/playtest.ts';
import { starsFor } from '../../src/core/stars.ts';
import { parFromSpread, sim } from './harder-levels.ts';
const [a, b] = [Number(process.argv[2] ?? 76), Number(process.argv[3] ?? 100)];
for (let n = a; n <= b; n++) {
  const L = createLevel(n);
  const { level } = levelPosition(n);
  const half = Array.from({ length: 100 }, (_, k) => sim(L.start, L.gen, 7_000 + k, 0.5));
  const gr = Array.from({ length: 100 }, (_, k) => sim(L.start, L.gen, 9_000 + k, 1));
  const hp = half.map((x) => x.placed), gp = gr.map((x) => x.placed);
  const cal = parFromSpread(Array.from({ length: 40 }, (_, k) => sim(L.start, L.gen, 3_000 + k, 1).placed), Array.from({ length: 40 }, (_, k) => sim(L.start, L.gen, 5_000 + k, 0.5).placed));
  const three = (xs: number[], p: number) => Math.round((100 * xs.filter((x) => starsFor(x, p) === 3).length) / xs.length);
  console.log(JSON.stringify({ n, pos: level, perfect: L.solution.length, halfMed: quantile(hp, 0.5), halfP90: quantile(hp, 0.9), swapP90: quantile(half.map((x) => x.swaps), 0.9), greedyMed: quantile(gp, 0.5), best: Math.min(...gp, ...hp), threeShipped: [three(gp, L.solution.length), three(hp, L.solution.length)], spreadPar: cal.par, threeSpread: [three(gp, cal.par), three(hp, cal.par)] }));
}

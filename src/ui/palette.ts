/**
 * palette.ts — procedural block palettes for the stage 21+ reward themes, and
 * the readability guard every generated palette must pass. Pure math: no DOM,
 * no storage, no Math.random (randomness comes from the seeded core RNG, so a
 * stage number always gives the exact same colors).
 *
 * Colors are built in OKLCH (perceptual lightness / chroma / hue) and gamut-
 * mapped into sRGB by lowering chroma. Each palette picks 8 hues over a span of
 * the wheel; hue-neighbours alternate light/dark so even close hues stay apart,
 * and the hues are dealt to palette indices in a stride so blocks with
 * consecutive indices are never neighbours on the wheel.
 *
 * The guard ({@link paletteProblem}) checks, for a young player on the dark
 * board: each color's WCAG contrast against the board, the perceptual distance
 * (OKLab ΔE) between every two colors, and the distance from the gold GOAL tile
 * (which is never themed).
 */
import { createRng, type Rng } from '../core/index.ts';

/** The board's background (style.css `--board-bg`). */
export const BOARD_BG = '#0f172a';
/** The GOAL tile's face (style.css: radial #fffbeb → #fde68a, a gold ★). */
export const GOAL_FACES: readonly string[] = ['#fde68a', '#fffbeb'];

/** Minimum WCAG contrast ratio of a block color against {@link BOARD_BG}. */
export const MIN_BOARD_CONTRAST = 4.5;
/** Minimum OKLab ΔE between any two colors of one palette. */
export const MIN_PAIR_DELTA = 0.07;
/** Minimum OKLab ΔE between consecutive palette indices (c1–c2, …, c8–c1). */
export const MIN_NEXT_DELTA = 0.12;
/** Minimum OKLab ΔE between a block color and the GOAL tile's face. */
export const MIN_GOAL_DELTA = 0.06;

// ── Color math ────────────────────────────────────────────────────────────────

type Lab = readonly [number, number, number];

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** WCAG relative luminance of a `#rrggbb` color. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two `#rrggbb` colors (1..21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `#rrggbb` → OKLab. */
export function oklab(hex: string): Lab {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Perceptual distance (OKLab ΔE) between two `#rrggbb` colors. */
export function deltaE(a: string, b: string): number {
  return labDelta(oklab(a), oklab(b));
}

const labDelta = (p: Lab, q: Lab): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const GOAL_LABS: readonly Lab[] = GOAL_FACES.map(oklab);

/** OKLCH → linear sRGB (may fall outside 0..1). */
function oklchToLinear(L: number, C: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (rgb: readonly number[]): boolean => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);

/** OKLCH → `#rrggbb`, lowering chroma until the color fits in sRGB. */
export function oklchHex(L: number, C: number, hDeg: number): string {
  let rgb = oklchToLinear(L, C, hDeg);
  if (!inGamut(rgb)) {
    // Bisect for the largest chroma (to ~0.001) that still fits.
    let [lo, hi] = [0, C];
    while (hi - lo > 0.001) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, hDeg))) lo = mid;
      else hi = mid;
    }
    rgb = oklchToLinear(L, lo, hDeg);
  }
  const hex = rgb
    .map((v) => Math.round(fromLinear(Math.min(1, Math.max(0, v))) * 255))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  return `#${hex}`;
}

// ── The guard ────────────────────────────────────────────────────────────────

/**
 * Why `colors` is hard to read on the board, or `null` if it is fine: too
 * little contrast with the board, two colors too alike (any pair, and more so
 * for consecutive indices), or a color too close to the GOAL tile.
 */
export function paletteProblem(colors: readonly string[]): string | null {
  const labs = colors.map(oklab);
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i]!;
    if (contrast(c, BOARD_BG) < MIN_BOARD_CONTRAST) return `${c} too dark on the board`;
    for (const g of GOAL_LABS) if (labDelta(labs[i]!, g) < MIN_GOAL_DELTA) return `${c} looks like a goal tile`;
  }
  for (let i = 0; i < colors.length; i++) {
    for (let j = i + 1; j < colors.length; j++) {
      const d = labDelta(labs[i]!, labs[j]!);
      const consecutive = j === i + 1 || (i === 0 && j === colors.length - 1);
      if (d < (consecutive ? MIN_NEXT_DELTA : MIN_PAIR_DELTA)) return `${colors[i]} ~ ${colors[j]}`;
    }
  }
  return null;
}

/**
 * How different two palettes look as a whole (order-free): the mean distance
 * from each color to the nearest color of the other palette, both ways.
 */
export function paletteDistance(a: readonly string[], b: readonly string[]): number {
  return labDistance(a.map(oklab), b.map(oklab));
}

function labDistance(a: readonly Lab[], b: readonly Lab[]): number {
  const oneWay = (x: readonly Lab[], y: readonly Lab[]): number => {
    let sum = 0;
    for (const p of x) {
      let nearest = Infinity;
      for (const q of y) nearest = Math.min(nearest, labDelta(p, q));
      sum += nearest;
    }
    return sum / x.length;
  };
  return (oneWay(a, b) + oneWay(b, a)) / 2;
}

// ── The generator ────────────────────────────────────────────────────────────

/**
 * One candidate palette of `size` colors from `rng`. A "look" is picked —
 * full rainbow, a wide arc, or a half-wheel family; vivid or pastel — then
 * hues are spread over the arc and dealt to indices with a stride of 3 (which
 * is coprime with 8), so consecutive indices sit far apart on the wheel.
 */
export function candidatePalette(rng: Rng, size: number): string[] {
  const base = rng.next() * 360;
  const span = rng.pick([360, 270, 210, 170, 140]);
  const pastel = rng.next() < 0.35;
  const lightL = pastel ? 0.9 + rng.next() * 0.03 : 0.84 + rng.next() * 0.05;
  const darkL = pastel ? 0.76 + rng.next() * 0.04 : 0.7 + rng.next() * 0.05;
  const chroma = pastel ? 0.09 + rng.next() * 0.03 : 0.15 + rng.next() * 0.05;
  const steps = span === 360 ? size : size - 1;
  const hues = Array.from({ length: size }, (_, k) => {
    const L = k % 2 === 0 ? darkL : lightL; // hue-neighbours alternate light/dark
    return oklchHex(L, chroma, base + (span * k) / steps);
  });
  return Array.from({ length: size }, (_, i) => hues[(i * 3) % size]!);
}

// ── Stage palettes ───────────────────────────────────────────────────────────

/** A new stage palette must be at least this far ({@link paletteDistance}) … */
export const MIN_THEME_DISTANCE = 0.04;
/** … from every fixed palette and from the palettes of this many stages before it, */
export const DISTINCT_WINDOW = 12;
/** … and at least this far from EVERY earlier stage's palette (no near-repeats). */
export const MIN_ANY_DISTANCE = 0.025;
/** Candidates tried per stage before settling for one that is only readable. */
const MAX_TRIES = 400;
/** Seed salt, so stage palettes never share a stream with a level's seed. */
const SEED_SALT = 0x7a1e77e5;

/**
 * Deterministic palettes for consecutive stages, starting at `firstStage`.
 * Stage `s`'s palette is the first candidate from its own seeded stream that
 * passes {@link paletteProblem} and is at least {@link MIN_THEME_DISTANCE} from
 * every `fixed` palette and from the previous {@link DISTINCT_WINDOW} stages',
 * and at least {@link MIN_ANY_DISTANCE} from every earlier stage's.
 * (If none in {@link MAX_TRIES} is distinct enough, the most distinct READABLE
 * one wins: readability is never traded away.) Palettes are memoized, since
 * stage `s` depends on the stages before it.
 */
export function stagePaletteSeries(
  firstStage: number,
  fixed: readonly (readonly string[])[],
  size: number,
): (stage: number) => readonly string[] {
  const fixedLab = fixed.map((p) => p.map(oklab));
  const made: string[][] = [];
  const madeLab: Lab[][] = [];

  const build = (stage: number): string[] => {
    const rng = createRng((Math.imul(stage, 0x9e3779b1) ^ SEED_SALT) >>> 0);
    const near = [...fixedLab, ...madeLab.slice(-DISTINCT_WINDOW)];
    const far = madeLab.slice(0, -DISTINCT_WINDOW);
    let best: string[] | null = null;
    let bestDist = -1;
    for (let t = 0; t < MAX_TRIES; t++) {
      const p = candidatePalette(rng, size);
      if (paletteProblem(p) !== null) continue;
      const lab = p.map(oklab);
      // Distance to the closest fixed or recent palette (stopping early once too close) …
      let dist = Infinity;
      for (const o of near) if ((dist = Math.min(dist, labDistance(lab, o))) < bestDist) break;
      // … and a near-repeat of any older stage's palette counts as no distance at all.
      if (dist >= MIN_THEME_DISTANCE && far.some((o) => labDistance(lab, o) < MIN_ANY_DISTANCE)) dist = 0;
      if (dist >= MIN_THEME_DISTANCE) return p;
      if (dist > bestDist) [best, bestDist] = [p, dist];
    }
    if (!best) throw new Error(`no readable palette for stage ${stage}`);
    return best;
  };

  return (stage: number): readonly string[] => {
    if (!Number.isInteger(stage) || stage < firstStage) throw new RangeError(`stage ${stage}`);
    while (made.length <= stage - firstStage) {
      const p = build(firstStage + made.length);
      made.push(p);
      madeLab.push(p.map(oklab));
    }
    return made[stage - firstStage]!;
  };
}

/**
 * celebrate.ts — the "Level done!" / "Stage done!" overlays. Calm on purpose:
 * stars pop in, a stage end adds gently drifting stars and shows the new color
 * theme. The only way on is the big "Map" button — never an auto-start of the
 * next level, and no "one more" nag.
 */
import { MAX_STARS } from '../core/index.ts';
import { el } from './dom.ts';
import { playStageWin, playWin } from './sound.ts';
import type { Theme } from './themes.ts';

export interface Celebration {
  readonly stars: number;
  /** A stage's last level: the bigger celebration. */
  readonly stageEnd: boolean;
  /** The theme this win unlocked, if any. */
  readonly reward: Theme | null;
  onDone(): void;
}

/** A row of `colors` as little blocks (a theme preview). */
export function swatch(colors: readonly string[], cls = 'swatch'): HTMLElement {
  const row = el('div', cls);
  for (const color of colors) {
    const b = el('span', 'swatch-block');
    b.style.setProperty('--col', color);
    row.append(b);
  }
  return row;
}

export function showCelebration(parent: HTMLElement, c: Celebration): void {
  const overlay = el('div', c.stageEnd ? 'celebrate celebrate-stage' : 'celebrate');
  const card = el('div', 'celebrate-card');
  card.append(el('h1', 'celebrate-title', c.stageEnd ? 'Stage done!' : 'Level done!'));

  const stars = el('div', 'celebrate-stars');
  for (let i = 0; i < MAX_STARS; i++) {
    const s = el('span', i < c.stars ? 'cstar on' : 'cstar', '★');
    s.style.animationDelay = `${250 + i * 220}ms`;
    stars.append(s);
  }
  card.append(stars);

  if (c.reward) {
    card.append(el('div', 'celebrate-reward', 'New colors!'), swatch(c.reward.colors, 'swatch swatch-big'));
  }

  const mapBtn = el('button', 'btn btn-big', 'Map');
  mapBtn.addEventListener('click', () => c.onDone(), { once: true });
  card.append(mapBtn);

  if (c.stageEnd) {
    // Gently drifting stars behind the card.
    for (let i = 0; i < 14; i++) {
      const f = el('span', 'drift', '★');
      f.style.left = `${(i * 37) % 100}%`;
      f.style.animationDelay = `${(i * 0.45) % 3}s`;
      f.style.fontSize = `${1 + ((i * 7) % 5) * 0.35}rem`;
      overlay.append(f);
    }
  }
  overlay.append(card);
  parent.append(overlay);
  if (c.stageEnd) playStageWin();
  else playWin();
}

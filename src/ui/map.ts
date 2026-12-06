/**
 * map.ts — the level map: stages of 5 levels drawn as a winding path. It is
 * the natural stopping point (a win comes back here). It shows the star total,
 * each level's best stars, each stage's reward, a "Free play" button for the
 * endless game, and (once she has earned some) a color theme picker.
 */
import { LEVELS_PER_STAGE, MAX_STARS } from '../core/index.ts';
import { totalStars, type SaveData } from '../pwa/storage.ts';
import { swatch } from './celebrate.ts';
import { el, replayClass } from './dom.ts';
import type { Screen } from './play.ts';
import { nodeState, visibleStages } from './progress.ts';
import { availableThemes, rewardForStage, type Theme } from './themes.ts';

export interface MapOptions {
  readonly data: SaveData;
  /** How many levels ship. */
  readonly levelCount: number;
  /** The level with a saved game in progress, if any. */
  readonly inProgress: number | null;
  /** The theme in use. */
  readonly theme: Theme;
  onLevel(n: number): void;
  onFreePlay(): void;
  onTheme(theme: Theme): void;
}

/** Node positions along a stage's wavy path, in % of the path box. */
const PATH_X = [10, 30, 50, 70, 90];
const PATH_Y = [30, 70, 30, 70, 30];

function starRow(stars: number): HTMLElement {
  const row = el('span', 'node-stars');
  for (let i = 0; i < MAX_STARS; i++) row.append(el('span', i < stars ? 'nstar on' : 'nstar', '★'));
  return row;
}

export function createMapScreen(o: MapOptions): Screen {
  const { data } = o;
  const app = el('main', 'map');

  // ── Top: star total + Free play ────────────────────────────────────────────
  const top = el('header', 'map-top');
  const total = el('div', 'map-total', `★ ${totalStars(data)}`);
  total.setAttribute('aria-label', `${totalStars(data)} stars`);
  const free = el('button', 'btn btn-free', 'Free play');
  free.addEventListener('click', () => o.onFreePlay());
  top.append(total, free);

  // ── The path ───────────────────────────────────────────────────────────────
  const scroll = el('div', 'map-scroll');
  let focus: HTMLElement | null = null;
  const stages = visibleStages(data, o.levelCount);
  const svgNs = 'http://www.w3.org/2000/svg';

  for (let s = 1; s <= stages; s++) {
    const section = el('section', 'stage');
    const head = el('div', 'stage-head');
    head.append(el('h2', 'stage-title', `Stage ${s}`));
    const reward = rewardForStage(s);
    if (reward) {
      const got = data.unlocked.includes(reward.id);
      head.append(got ? swatch(reward.colors, 'swatch swatch-small') : el('span', 'stage-gift', '🎁'));
    }
    section.append(head);

    const path = el('div', 'path');
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'path-line');
    const line = document.createElementNS(svgNs, 'polyline');
    line.setAttribute('points', PATH_X.map((x, i) => `${x},${PATH_Y[i]}`).join(' '));
    svg.append(line);
    path.append(svg);

    for (let i = 0; i < LEVELS_PER_STAGE; i++) {
      const n = (s - 1) * LEVELS_PER_STAGE + i + 1;
      if (n > o.levelCount) break;
      const state = nodeState(data, n);
      const node = el('button', `node node-${state}`);
      node.dataset.level = String(n);
      node.style.left = `${PATH_X[i]}%`;
      node.style.top = `${PATH_Y[i]}%`;
      node.append(el('span', 'node-num', state === 'locked' ? '🔒' : String(n)));
      if (state === 'done') node.append(starRow(data.bestStars[String(n)] ?? 0));
      if (n === o.inProgress && state !== 'locked') node.classList.add('node-resume');
      if (state === 'open' && !focus) {
        node.classList.add('node-next');
        focus = node;
      }
      node.setAttribute('aria-label', state === 'locked' ? `Level ${n}, locked` : `Level ${n}`);
      node.addEventListener('click', () => {
        if (state === 'locked') replayClass(node, 'bounce');
        else o.onLevel(n);
      });
      path.append(node);
    }
    section.append(path);
    scroll.append(section);
  }
  if (data.level > o.levelCount) scroll.append(el('div', 'map-end', 'More soon!'));

  // ── Theme picker (once there is a choice) ──────────────────────────────────
  app.append(top, scroll);
  const themes = availableThemes(data.unlocked);
  if (themes.length > 1) {
    const picker = el('footer', 'themes');
    const buttons: HTMLButtonElement[] = [];
    for (const t of themes) {
      const b = el('button', 'theme-btn');
      b.setAttribute('aria-label', t.name);
      b.classList.toggle('on', t.id === o.theme.id);
      b.append(swatch(t.colors.slice(0, 4), 'swatch swatch-small'));
      b.addEventListener('click', () => {
        for (const x of buttons) x.classList.toggle('on', x === b);
        o.onTheme(t);
      });
      buttons.push(b);
      picker.append(b);
    }
    app.append(picker);
  }

  // Bring the next level (or the end) into view once laid out.
  requestAnimationFrame(() => {
    const target = focus ?? scroll.lastElementChild;
    if (target instanceof HTMLElement) target.scrollIntoView({ block: 'center' });
    // With many themes the picker scrolls: keep the chosen one in view.
    app.querySelector<HTMLElement>('.theme-btn.on')?.scrollIntoView({ block: 'nearest' });
  });

  return { el: app, destroy(): void {} };
}

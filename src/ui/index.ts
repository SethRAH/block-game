/**
 * Presentation layer — rendering, drag-and-drop input, animations, sound.
 * This is the ONLY layer allowed to touch the DOM. It reads from and drives
 * the pure logic in src/core, and persists via src/pwa.
 *
 * Screens:
 *  • the level MAP (map.ts) — home, and where every win returns;
 *  • a LEVEL (play.ts in level mode) — clear the ★ goal tiles;
 *  • FREE PLAY (play.ts in endless mode) — the original endless game, with its
 *    save key and format unchanged.
 * Levels are read from the pre-generated table (core/prebuilt.ts): tapping a
 * level never runs the level generator.
 */
import {
  createHistory,
  LEVEL_COUNT,
  LEVEL_GEN_VERSION,
  newGame,
  placementsIn,
  playableLevel,
  starsFor,
  type History,
} from '../core/index.ts';
import {
  clearLevel,
  loadEndless,
  loadLevel,
  loadSave,
  loadScreen,
  loadThemeChoice,
  saveEndless,
  saveLevel,
  saveScreen,
  saveThemeChoice,
  writeSave,
  type LevelSave,
  type Screen as ScreenName,
} from '../pwa/storage.ts';
import { showCelebration } from './celebrate.ts';
import { createMapScreen } from './map.ts';
import { createPlayScreen, type Screen } from './play.ts';
import { recordWin } from './progress.ts';
import { applyTheme, resolveTheme, type Theme } from './themes.ts';

/** Let the last clear finish popping before the celebration covers the board. */
const CELEBRATE_DELAY_MS = 650;

/** A fresh random seed for a new endless game (UI choice, not game logic). */
function randomSeed(): number {
  try {
    return crypto.getRandomValues(new Uint32Array(1))[0]!;
  } catch {
    return Date.now() >>> 0;
  }
}

const freshEndless = (): History => createHistory(newGame(randomSeed()));

export function mount(root: HTMLElement): void {
  let data = loadSave();
  let theme = resolveTheme(loadThemeChoice(), data.unlocked);
  applyTheme(theme);
  let current: Screen | null = null;

  function show(screen: Screen, name: ScreenName): void {
    current?.destroy();
    current = screen;
    root.replaceChildren(screen.el);
    saveScreen(name);
  }

  function setTheme(t: Theme): void {
    theme = t;
    applyTheme(t);
    saveThemeChoice(t.id);
  }

  /** The saved level `n` may be resumed: it exists, ships, and is unlocked. */
  function resumable(save: LevelSave | null): save is LevelSave {
    return !!save && save.levelNumber <= data.level && playableLevel(save.levelNumber) !== null;
  }

  function showMap(): void {
    const saved = loadLevel();
    show(
      createMapScreen({
        data,
        levelCount: LEVEL_COUNT,
        inProgress: resumable(saved) ? saved.levelNumber : null,
        theme,
        onLevel: showLevel,
        onFreePlay: showEndless,
        onTheme: setTheme,
      }),
      'map',
    );
  }

  function showEndless(): void {
    show(
      createPlayScreen({
        kind: 'endless',
        history: loadEndless() ?? freshEndless(),
        resetLabel: 'New',
        resetQuestion: 'New game?',
        fresh: freshEndless,
        save: saveEndless,
        onMap: showMap,
      }),
      'endless',
    );
  }

  /** Play level `n`: resume its saved game, else start it fresh from the table. */
  function showLevel(n: number): void {
    const level = playableLevel(n);
    if (!level || n > data.level) return showMap();
    const saved = loadLevel();
    const ls: LevelSave =
      resumable(saved) && saved.levelNumber === n
        ? saved
        : { levelNumber: n, genVersion: LEVEL_GEN_VERSION, start: level.start, history: createHistory(level.start) };

    const screen = createPlayScreen({
      kind: 'level',
      history: ls.history,
      gen: level.gen,
      resetLabel: 'Restart',
      resetQuestion: 'Restart?',
      fresh: () => createHistory(ls.start), // the SAVED start, so Restart survives a reload
      save: (history) => saveLevel({ ...ls, history }),
      onMap: showMap,
      onWin: (history) => {
        const outcome = recordWin(data, n, starsFor(placementsIn(history), level.perfect));
        data = outcome.data;
        writeSave(data);
        clearLevel();
        saveScreen('map'); // a reload during the celebration lands on the map
        window.setTimeout(() => {
          if (current !== screen) return; // she already left
          if (outcome.reward) setTheme(outcome.reward);
          showCelebration(screen.el, { ...outcome, onDone: showMap });
        }, CELEBRATE_DELAY_MS);
      },
    });
    show(screen, 'level');
  }

  // Reopen where she was: a level in progress, free play, or the map.
  const last = loadScreen();
  const saved = loadLevel();
  if (last === 'level' && resumable(saved)) showLevel(saved.levelNumber);
  else if (last === 'endless') showEndless();
  else showMap();
}

/**
 * Block browser zoom gestures that fight with dragging: iOS pinch
 * (gesturestart) and double-tap zoom. touch-action in CSS covers Android.
 */
export function blockZoomGestures(): void {
  const stop = (e: Event): void => e.preventDefault();
  document.addEventListener('gesturestart', stop, { passive: false });
  document.addEventListener('dblclick', stop, { passive: false });
}

/**
 * play.ts — the play screen shared by endless ("Free play") and levels: the
 * top bar, the 8×8 board as a CSS grid of DOM cells (no canvas), the tray of
 * 3, drag with a finger offset, ghost + about-to-clear preview, snap/clear
 * animation and sound, Undo, and the big "Swap pieces?" rescue. There is no
 * game over.
 *
 * What differs between the modes is passed in as a {@link PlayMode}: the big
 * HUD number (score vs. "★ N left"), the reset button (New vs. Restart),
 * where the game is saved, and what happens on a win.
 */
import {
  applyMove,
  BOARD_SIZE,
  canPlaceAt,
  canUndo,
  cellAt,
  commit,
  GOAL,
  isLevelComplete,
  isStuck,
  previewClears,
  swapTray,
  TRAY_SIZE,
  undo,
  type ClearedLines,
  type GeneratorOptions,
  type History,
  type Piece,
} from '../core/index.ts';
import { el, replayClass } from './dom.ts';
import { playClear, playSnap, unlockAudio } from './sound.ts';

/** How far above the finger the dragged piece floats, in board cells. */
const LIFT_CELLS = 1.4;
/** Minimum lift in CSS px, so small cells still clear a fingertip. */
const MIN_LIFT_PX = 48;

export interface PlayMode {
  /** `endless` shows the score; `level` shows the goal tiles left and can be won. */
  readonly kind: 'endless' | 'level';
  /** The game to show. */
  readonly history: History;
  /** Generator tuning passed to every move (a level's; endless passes none). */
  readonly gen?: GeneratorOptions;
  /** The small reset button and its confirm question. */
  readonly resetLabel: string;
  readonly resetQuestion: string;
  /** The game the reset button starts (a new endless game / this level's start). */
  fresh(): History;
  /** Persist the game (after every move, and when the page is hidden). */
  save(history: History): void;
  /** Level mode: every goal tile is cleared. Input is locked from here on. */
  onWin?(history: History): void;
  /** The small "Map" button. */
  onMap(): void;
}

export interface Screen {
  readonly el: HTMLElement;
  /** Save and remove page-level listeners (when switching screens). */
  destroy(): void;
}

interface Drag {
  readonly pointerId: number;
  readonly slot: number;
  readonly piece: Piece;
  readonly slotEl: HTMLElement;
  readonly floatEl: HTMLElement;
  /** Board geometry captured at drag start. */
  readonly boardLeft: number;
  readonly boardTop: number;
  readonly pitch: number;
  /** Current snapped target (top-left cell), or null when off the board. */
  target: { r: number; c: number; ok: boolean } | null;
}

/** Goal tiles still on the board. */
export function goalsLeft(board: readonly number[]): number {
  let n = 0;
  for (const v of board) if (v === GOAL) n++;
  return n;
}

export function createPlayScreen(mode: PlayMode): Screen {
  const isLevel = mode.kind === 'level';
  let history: History = mode.history;
  let drag: Drag | null = null;
  /** A level is won: the board stays visible but takes no more input. */
  let won = isLevel && isLevelComplete(history.present);
  const page = new AbortController();
  const { signal } = page;

  // ── Build the DOM once ─────────────────────────────────────────────────────
  const app = el('main', `app play-${mode.kind}`);

  const bar = el('header', 'bar');
  const scoreWrap = el('div', 'score-wrap');
  const scoreEl = el('div', isLevel ? 'goals' : 'score', '0');
  const scorePop = el('div', 'score-pop');
  scoreWrap.append(scoreEl, scorePop);
  const actions = el('div', 'actions');
  const undoBtn = el('button', 'btn btn-undo', 'Undo');
  const side = el('div', 'side');
  const resetBtn = el('button', 'btn btn-reset', mode.resetLabel);
  const mapBtn = el('button', 'btn btn-map', 'Map');
  side.append(resetBtn, mapBtn);
  actions.append(undoBtn, side);
  const confirmEl = el('div', 'confirm');
  const confirmText = el('span', 'confirm-text', mode.resetQuestion);
  const yesBtn = el('button', 'btn btn-yes', 'Yes');
  const noBtn = el('button', 'btn', 'No');
  confirmEl.append(confirmText, yesBtn, noBtn);
  confirmEl.hidden = true;
  bar.append(scoreWrap, actions, confirmEl);

  const boardEl = el('div', 'board');
  const cells: HTMLElement[] = [];
  for (let i = 0; i < BOARD_SIZE * BOARD_SIZE; i++) {
    const cell = el('div', 'cell');
    cells.push(cell);
    boardEl.append(cell);
  }

  const trayWrap = el('div', 'tray-wrap');
  const trayEl = el('div', 'tray');
  const slotEls: HTMLElement[] = [];
  for (let i = 0; i < TRAY_SIZE; i++) {
    const slot = el('div', 'slot');
    slot.dataset.slot = String(i);
    slotEls.push(slot);
    trayEl.append(slot);
  }
  const swapBtn = el('button', 'btn btn-swap', 'Swap pieces?');
  swapBtn.hidden = true;
  trayWrap.append(trayEl, swapBtn);

  app.append(bar, boardEl, trayWrap);

  // ── Rendering ──────────────────────────────────────────────────────────────
  function pieceGrid(piece: Piece, cls: string): HTMLElement {
    const grid = el('div', cls);
    grid.style.setProperty('--w', String(piece.w));
    grid.style.setProperty('--h', String(piece.h));
    for (const p of piece.cells) {
      const b = el('div', 'block');
      b.dataset.c = String(piece.color);
      b.style.gridRow = String(p.r + 1);
      b.style.gridColumn = String(p.c + 1);
      grid.append(b);
    }
    return grid;
  }

  function renderBoard(): void {
    const board = history.present.board;
    for (let i = 0; i < cells.length; i++) cells[i]!.dataset.c = String(board[i] ?? 0);
  }

  function renderTray(): void {
    const stuck = !won && isStuck(history.present);
    history.present.tray.forEach((piece, i) => {
      const slot = slotEls[i]!;
      slot.replaceChildren();
      slot.classList.toggle('empty', piece === null);
      slot.classList.toggle('dim', stuck || won);
      if (piece) slot.append(pieceGrid(piece, 'mini'));
    });
    swapBtn.hidden = !stuck;
    trayWrap.classList.toggle('stuck', stuck);
  }

  function renderBar(): void {
    if (isLevel) {
      scoreEl.textContent = `★ ${goalsLeft(history.present.board)} left`;
    } else {
      const score = String(history.present.score);
      scoreEl.textContent = score;
      scoreEl.style.setProperty('--digits', String(score.length)); // shrinks long scores to fit
    }
    undoBtn.disabled = won || !canUndo(history);
    resetBtn.disabled = won;
  }

  function render(): void {
    renderBoard();
    renderTray();
    renderBar();
  }

  // ── Persistence ────────────────────────────────────────────────────────────
  // After a level is won its save is already cleared; never write it back.
  const save = (): void => {
    if (!won) mode.save(history);
  };
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') save();
    },
    { signal },
  );
  window.addEventListener('pagehide', save, { signal });

  // ── Ghost preview ──────────────────────────────────────────────────────────
  function clearGhost(): void {
    for (const cell of cells) cell.classList.remove('ghost-ok', 'ghost-bad', 'will-clear');
  }

  function showGhost(piece: Piece, r: number, c: number, ok: boolean, lines: ClearedLines | null): void {
    clearGhost();
    for (const p of piece.cells) {
      const rr = r + p.r;
      const cc = c + p.c;
      if (cellAt(history.present.board, rr, cc) === undefined) continue;
      cells[rr * BOARD_SIZE + cc]!.classList.add(ok ? 'ghost-ok' : 'ghost-bad');
    }
    if (lines) {
      for (const row of lines.rows)
        for (let j = 0; j < BOARD_SIZE; j++) cells[row * BOARD_SIZE + j]!.classList.add('will-clear');
      for (const col of lines.cols)
        for (let j = 0; j < BOARD_SIZE; j++) cells[j * BOARD_SIZE + col]!.classList.add('will-clear');
    }
  }

  // ── Drag ───────────────────────────────────────────────────────────────────
  function positionFloat(d: Drag, x: number, y: number): void {
    const w = d.piece.w * d.pitch;
    const h = d.piece.h * d.pitch;
    const lift = Math.max(MIN_LIFT_PX, LIFT_CELLS * d.pitch);
    // Piece centered horizontally on the finger, floating ABOVE it.
    const left = x - w / 2;
    const top = y - h - lift;
    d.floatEl.style.transform = `translate(${left}px, ${top}px)`;

    // Snap from the PIECE position (not the finger) to the nearest cell.
    const r = Math.round((top - d.boardTop) / d.pitch);
    const c = Math.round((left - d.boardLeft) / d.pitch);
    const overlapsBoard = r > -d.piece.h && r < BOARD_SIZE && c > -d.piece.w && c < BOARD_SIZE;
    if (!overlapsBoard) {
      d.target = null;
      clearGhost();
      return;
    }
    const ok = canPlaceAt(history.present, d.slot, r, c);
    d.target = { r, c, ok };
    showGhost(d.piece, r, c, ok, ok ? previewClears(history.present, d.slot, r, c) : null);
  }

  function startDrag(e: PointerEvent, slot: number): void {
    const piece = history.present.tray[slot];
    if (!piece || drag || won || !confirmEl.hidden) return;
    const slotEl = slotEls[slot]!;
    const rect = boardEl.getBoundingClientRect();
    const pitch = rect.width / BOARD_SIZE;

    const floatEl = pieceGrid(piece, 'float');
    floatEl.style.setProperty('--pitch', `${pitch}px`);
    document.body.append(floatEl);
    slotEl.classList.add('lifted');

    try {
      slotEl.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best-effort; we still track by pointerId.
    }
    drag = {
      pointerId: e.pointerId,
      slot,
      piece,
      slotEl,
      floatEl,
      boardLeft: rect.left,
      boardTop: rect.top,
      pitch,
      target: null,
    };
    positionFloat(drag, e.clientX, e.clientY);
  }

  function endDrag(drop: boolean): void {
    const d = drag;
    if (!d) return;
    drag = null;
    clearGhost();
    d.floatEl.remove();
    d.slotEl.classList.remove('lifted');
    try {
      if (d.slotEl.hasPointerCapture(d.pointerId)) d.slotEl.releasePointerCapture(d.pointerId);
    } catch {
      // ignore
    }
    if (drop && d.target?.ok) place(d.slot, d.piece, d.target.r, d.target.c);
    else if (drop && d.target) replayClass(d.slotEl, 'bounce'); // invalid drop → back to tray
  }

  slotEls.forEach((slotEl, slot) => {
    slotEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      unlockAudio();
      if (drag) return; // a second finger is ignored
      startDrag(e, slot);
    });
    slotEl.addEventListener('pointermove', (e) => {
      if (drag && e.pointerId === drag.pointerId) {
        e.preventDefault();
        positionFloat(drag, e.clientX, e.clientY);
      }
    });
    slotEl.addEventListener('pointerup', (e) => {
      if (drag && e.pointerId === drag.pointerId) endDrag(true);
    });
    slotEl.addEventListener('pointercancel', (e) => {
      if (drag && e.pointerId === drag.pointerId) endDrag(false);
    });
    slotEl.addEventListener('lostpointercapture', (e) => {
      if (drag && e.pointerId === drag.pointerId) endDrag(false);
    });
  });
  // Losing the page mid-drag (app switch, call) sends the piece back.
  window.addEventListener('blur', () => endDrag(false), { signal });

  // ── Moves ──────────────────────────────────────────────────────────────────
  function place(slot: number, piece: Piece, r: number, c: number): void {
    const before = history.present.board;
    const res = applyMove(history.present, slot, r, c, mode.gen);
    if (!res.ok) return;
    const { state, cleared, scoreDelta } = res.result;
    history = commit(history, state);
    if (isLevel && isLevelComplete(state)) won = true;
    else save();
    render();
    animatePlacement(before, piece, r, c, cleared);
    if (isLevel) {
      if (goalsLeft(state.board) < goalsLeft(before)) replayClass(scoreEl, 'bump');
    } else showScorePop(scoreDelta);
    playSnap();
    const lines = cleared.rows.length + cleared.cols.length;
    if (lines > 0) playClear(lines);
    if (won) mode.onWin?.(history);
  }

  function animatePlacement(
    before: readonly number[],
    piece: Piece,
    r: number,
    c: number,
    cleared: ClearedLines,
  ): void {
    const clearing = new Set<number>();
    for (const row of cleared.rows) for (let j = 0; j < BOARD_SIZE; j++) clearing.add(row * BOARD_SIZE + j);
    for (const col of cleared.cols) for (let j = 0; j < BOARD_SIZE; j++) clearing.add(j * BOARD_SIZE + col);

    const placed = new Set(piece.cells.map((p) => (r + p.r) * BOARD_SIZE + (c + p.c)));
    for (const i of placed) if (!clearing.has(i)) replayClass(cells[i]!, 'snap');

    // Cleared cells: a brief pop of the color that was there, then empty.
    for (const i of clearing) {
      const color = placed.has(i) ? piece.color : (before[i] ?? 0);
      const pop = el('div', 'pop');
      pop.dataset.c = String(color);
      // Sweep outward from the placed piece, so the clear reads as a wave.
      const rr = Math.floor(i / BOARD_SIZE);
      const cc = i % BOARD_SIZE;
      const dist = Math.abs(rr - (r + piece.h / 2)) + Math.abs(cc - (c + piece.w / 2));
      pop.style.animationDelay = `${Math.round(dist * 25)}ms`;
      pop.addEventListener('animationend', () => pop.remove(), { once: true });
      cells[i]!.append(pop);
    }
  }

  function showScorePop(delta: number): void {
    if (delta <= 0) return;
    scorePop.textContent = `+${delta}`;
    replayClass(scorePop, 'show');
    replayClass(scoreEl, 'bump');
  }

  swapBtn.addEventListener('click', () => {
    if (drag || won) return;
    history = commit(history, swapTray(history.present, mode.gen));
    save();
    render();
    for (const s of slotEls) replayClass(s, 'swapped');
  });

  undoBtn.addEventListener('click', () => {
    if (drag || won || !canUndo(history)) return;
    history = undo(history);
    save();
    render();
  });

  mapBtn.addEventListener('click', () => {
    if (!drag) mode.onMap();
  });

  // New game / Restart, with a confirm step so a stray tap doesn't lose the board.
  let confirmTimer = 0;
  function setConfirm(open: boolean): void {
    confirmEl.hidden = !open;
    actions.hidden = open;
    window.clearTimeout(confirmTimer);
    if (open) confirmTimer = window.setTimeout(() => setConfirm(false), 5000);
  }
  resetBtn.addEventListener('click', () => {
    if (!drag && !won) setConfirm(true);
  });
  noBtn.addEventListener('click', () => setConfirm(false));
  yesBtn.addEventListener('click', () => {
    setConfirm(false);
    history = mode.fresh(); // a fresh start clears undo
    save();
    render();
  });

  render();
  save();

  return {
    el: app,
    destroy(): void {
      endDrag(false);
      save();
      window.clearTimeout(confirmTimer);
      page.abort();
    },
  };
}

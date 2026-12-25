// Мягкий туман войны (спека `roblox-grafika.md` §7.1): какой плотности туман в каждом пикселе
// картинки и как он меняется со временем. Чистый расчёт без Roblox API; что видно, решает
// `src/game/fog.ts`. Отрисовка — client/fogView.ts, проверки — tests/robloxFog.test.ts.

import { clearArray, fillAll, filled, floor, len, max, min } from 'platform';
import { WORLD } from 'game/constants';
import type { FogGrid } from 'game/fog';
import { smoothNoise } from './scenery';

export const FOG_VIEW = {
  /** Клеток за краем карты, на которых туман тает: там земля ещё ровная. */
  marginTiles: 3,
  exploredDensity: 0.5,
  /** За сколько секунд плотность проходит от полной до нуля. */
  fadeSec: 0.3,
  /** Насколько пятна дымки светлее или темнее основного тона. */
  shadeSpread: 0.3,
} as const;

const MARGIN = FOG_VIEW.marginTiles;

/** Картинка: пиксель на клетку и поля вокруг карты. */
export const FOG_IMAGE = {
  cols: WORLD.cols + MARGIN * 2,
  rows: WORLD.rows + MARGIN * 2,
} as const;

/** Плотность тумана по пикселям картинки: 1 — сплошной, 0 — его нет. */
export interface FogField {
  shown: number[];
  target: number[];
  /** Плотность клеток карты по последней сетке, без смягчения: по ней ищутся изменения. */
  tiles: number[];
  /** Насколько каждый пиксель гаснет за краем карты. */
  rim: number[];
  /** Пиксели, которые ещё не дошли до цели. */
  moving: number[];
  isMoving: boolean[];
}

/** Множитель плотности за краем карты: на краю 1, у края картинки 0. */
export function rimFade(imageCol: number, imageRow: number): number {
  const beyondCol = max(MARGIN - imageCol, imageCol - (MARGIN + WORLD.cols - 1));
  const beyondRow = max(MARGIN - imageRow, imageRow - (MARGIN + WORLD.rows - 1));
  const beyond = max(beyondCol, beyondRow, 0);
  const left = 1 - beyond / MARGIN;
  return left * left * (3 - 2 * left);
}

/** Яркость пятна дымки: около 1. */
export function fogShade(imageCol: number, imageRow: number): number {
  const noise = smoothNoise(imageCol, imageRow, 11, 101) * 0.65 + smoothNoise(imageCol, imageRow, 5, 102) * 0.35;
  return 1 + (noise * 2 - 1) * FOG_VIEW.shadeSpread;
}

/** Всё закрыто туманом. */
export function createFogField(): FogField {
  const size = FOG_IMAGE.cols * FOG_IMAGE.rows;
  const field: FogField = {
    shown: filled(size, 0),
    target: filled(size, 0),
    tiles: filled(WORLD.cols * WORLD.rows, 1),
    rim: filled(size, 0),
    moving: [],
    isMoving: filled(size, false),
  };
  for (let row = 0; row < FOG_IMAGE.rows; row++) {
    for (let col = 0; col < FOG_IMAGE.cols; col++) field.rim[row * FOG_IMAGE.cols + col] = rimFade(col, row);
  }
  closeFog(field);
  return field;
}

/** Закрыть всё сразу, без перехода (новая партия). */
export function closeFog(field: FogField): void {
  setFog(field, 1);
}

/** Убрать весь туман сразу (фон меню); новая партия закрывает карту заново. */
export function openFog(field: FogField): void {
  setFog(field, 0);
}

function setFog(field: FogField, density: number): void {
  clearArray(field.moving);
  fillAll(field.tiles, density);
  fillAll(field.isMoving, false);
  for (let i = 0; i < FOG_IMAGE.cols * FOG_IMAGE.rows; i++) {
    field.shown[i] = field.rim[i] * density;
    field.target[i] = field.rim[i] * density;
  }
}

function clampTo(value: number, count: number): number {
  return max(0, min(count - 1, value));
}

/** Плотность клетки, усреднённая с соседями (веса 1-2-1); за картой продолжается её край. */
export function softDensity(tiles: readonly number[], col: number, row: number): number {
  let sum = 0;
  for (let dr = -1; dr <= 1; dr++) {
    const rowStart = clampTo(row + dr, WORLD.rows) * WORLD.cols;
    const rowWeight = dr === 0 ? 2 : 1;
    sum +=
      rowWeight *
      (tiles[rowStart + clampTo(col - 1, WORLD.cols)] +
        2 * tiles[rowStart + clampTo(col, WORLD.cols)] +
        tiles[rowStart + clampTo(col + 1, WORLD.cols)]);
  }
  return sum / 16;
}

/** Пересчитать цель пикселей, на которые влияет клетка: соседи, а у края карты — и поля. */
function aimAround(field: FogField, col: number, row: number): void {
  const colFrom = col === 0 ? -MARGIN : col - 1;
  const colTo = col === WORLD.cols - 1 ? col + MARGIN : col + 1;
  const rowFrom = row === 0 ? -MARGIN : row - 1;
  const rowTo = row === WORLD.rows - 1 ? row + MARGIN : row + 1;
  for (let r = rowFrom; r <= rowTo; r++) {
    for (let c = colFrom; c <= colTo; c++) {
      const index = fogPixelOf(c, r);
      field.target[index] = softDensity(field.tiles, c, r) * field.rim[index];
      if (field.isMoving[index]) continue;
      field.isMoving[index] = true;
      field.moving.push(index);
    }
  }
}

/**
 * Задать новую цель по сетке тумана. Обходятся все клетки, но считаются только пиксели рядом с
 * изменившимися: туман пересчитывается пять раз в секунду, а меняется обычно узкая полоса.
 * В `changedTiles` попадают номера изменившихся клеток.
 */
export function aimFog(field: FogField, grid: FogGrid, changedTiles: number[]): void {
  clearArray(changedTiles);
  for (let index = 0; index < WORLD.cols * WORLD.rows; index++) {
    const density = grid.visible[index] === 1 ? 0 : grid.explored[index] === 1 ? FOG_VIEW.exploredDensity : 1;
    if (field.tiles[index] === density) continue;
    field.tiles[index] = density;
    changedTiles.push(index);
  }
  for (const index of changedTiles) {
    aimAround(field, index % WORLD.cols, floor(index / WORLD.cols));
  }
}

/**
 * Продвинуть плотность к цели. В `changed` попадают пиксели, которые изменились; возвращает,
 * есть ли такие. Обходятся только пиксели в движении.
 */
export function stepFog(field: FogField, dt: number, changed: number[]): boolean {
  clearArray(changed);
  const count = len(field.moving);
  if (count === 0 || dt <= 0) return false;
  const step = dt / FOG_VIEW.fadeSec;
  const still: number[] = [];
  for (let i = 0; i < count; i++) {
    const index = field.moving[i];
    const target = field.target[index];
    const gap = target - field.shown[index];
    changed.push(index);
    if (gap <= step && gap >= -step) {
      field.shown[index] = target;
      field.isMoving[index] = false;
    } else {
      field.shown[index] += gap > 0 ? step : -step;
      still.push(index);
    }
  }
  field.moving = still;
  return true;
}

/** Пиксель картинки над клеткой карты. */
export function fogPixelOf(col: number, row: number): number {
  return (row + MARGIN) * FOG_IMAGE.cols + col + MARGIN;
}

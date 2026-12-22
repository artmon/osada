import { SPRITES } from '../../game/constants';
import type { UnitType } from '../../game/types';
import type { UnitAnim } from './unitSprites';

/**
 * Чистые функции выбора кадра и направления для спрайтов юнитов
 * (спека `.claude/grafika-i-animatsii.md` §3). Без Canvas — тестируются в node.
 */

export type Facing = 1 | -1;

/** Анимация по состоянию юнита: бой важнее стройки, стройка важнее ходьбы. */
export function chooseUnitAnim(
  type: UnitType,
  moving: boolean,
  attacking: boolean,
  building: boolean,
): UnitAnim {
  if (type === 'builder') {
    if (building && !moving) return 'build';
    return moving ? 'walk' : 'idle';
  }
  if (attacking) return 'attack';
  return moving ? 'walk' : 'idle';
}

/** Номер кадра атласа: время симуляции + сдвиг фазы по id юнита. */
export function unitFrameIndex(anim: UnitAnim, timeSec: number, unitId: number): number {
  const frames = SPRITES.frames[anim];
  const cycles = timeSec / SPRITES.cycleSec[anim] + unitId * SPRITES.phaseSpreadPerId;
  const phase = cycles - Math.floor(cycles);
  const index = Math.floor(phase * frames);
  return index >= frames ? frames - 1 : index;
}

/**
 * Накопленное смещение по X с насыщением: фигурка разворачивается, только когда
 * накопит `facingHysteresisPx` в новую сторону — мелкое дрожание её не дёргает.
 */
export function accumulateFacingDx(accumulated: number, dx: number): number {
  const limit = SPRITES.facingHysteresisPx;
  const next = accumulated + dx;
  return next > limit ? limit : next < -limit ? -limit : next;
}

export function facingFromAccumulated(current: Facing, accumulated: number): Facing {
  const limit = SPRITES.facingHysteresisPx;
  if (accumulated >= limit) return 1;
  if (accumulated <= -limit) return -1;
  return current;
}

/** Взгляд на цель (удар, стройка); если цель почти на одной вертикали — не меняется. */
export function facingToward(current: Facing, fromX: number, toX: number): Facing {
  const dx = toX - fromX;
  if (dx > 1) return 1;
  if (dx < -1) return -1;
  return current;
}

/** Ступень масштаба атласа: наименьшая, не меньше нужной плотности пикселей; иначе самая крупная. */
export function atlasScaleFor(zoom: number, pixelRatio: number): number {
  const scales = SPRITES.atlasScales;
  const needed = zoom * pixelRatio - 1e-3;
  for (let i = 0; i < scales.length; i++) {
    if (scales[i] >= needed) return scales[i];
  }
  return scales[scales.length - 1];
}

/**
 * Сортировка вставками первых `count` индексов по возрастанию ключа (Y юнита):
 * кто ниже на экране — рисуется позже. Устойчивая, без аллокаций.
 */
export function sortIndicesByKey(indices: Int32Array, count: number, keys: Float64Array): void {
  for (let i = 1; i < count; i++) {
    const index = indices[i];
    const key = keys[index];
    let j = i - 1;
    while (j >= 0 && keys[indices[j]] > key) {
      indices[j + 1] = indices[j];
      j--;
    }
    indices[j + 1] = index;
  }
}

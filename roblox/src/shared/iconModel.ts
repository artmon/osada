// Иконки интерфейса (спека `roblox-grafika.md` §8.2): что бывает на иконке и как навести на это
// камеру. Чистый расчёт без Roblox API: сами рамки с мешами — client/icons.ts, проверки —
// tests/robloxMenu.test.ts.

import { abs, max, min } from 'platform';
import type { BuildableBuildingKind, UnitType } from 'game/types';

export type IconName = UnitType | BuildableBuildingKind | 'gold';

/** Камера в осях взгляда: сдвиг вправо и вверх и отход назад от начала координат. */
export interface IconView {
  x: number;
  y: number;
  distance: number;
}

/**
 * Встать так, чтобы все точки уместились в кадр и крайняя его касалась. Точки заданы в осях
 * камеры: x — вправо, y — вверх, z — к зрителю; `tanX`, `tanY` — тангенсы половин углов обзора.
 */
export function fitIcon(
  xs: readonly number[],
  ys: readonly number[],
  zs: readonly number[],
  tanX: number,
  tanY: number,
): IconView {
  const x = (min(...xs) + max(...xs)) / 2;
  const y = (min(...ys) + max(...ys)) / 2;
  let distance = 0;
  let index = 0;
  for (const z of zs) {
    const reach = max(abs(xs[index] - x) / tanX, abs(ys[index] - y) / tanY);
    distance = max(distance, z + reach);
    index++;
  }
  return { x, y, distance };
}

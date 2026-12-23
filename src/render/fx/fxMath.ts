/**
 * Чистые функции слоя эффектов (спека `.claude/grafika-i-animatsii.md` §4.4).
 * Без Canvas — тестируются в node.
 */

/**
 * Прошёл ли цикл через фазу `phase` (0..1) за интервал (prevSec, nowSec].
 * Цикл длится `cycleSec`, `offset` — сдвиг в долях цикла (свой у каждого юнита).
 * Так снаряд вылетает ровно один раз за цикл анимации и без состояния на юнита.
 */
export function crossedPhase(
  prevSec: number,
  nowSec: number,
  cycleSec: number,
  offset: number,
  phase: number,
): boolean {
  if (cycleSec <= 0 || nowSec <= prevSec) return false;
  return Math.floor(nowSec / cycleSec + offset - phase) > Math.floor(prevSec / cycleSec + offset - phase);
}

/** Подъём снаряда над прямой «старт → цель» в доле пути t (0..1): парабола высотой `arc`. */
export function arcLift(t: number, arc: number): number {
  return 4 * arc * t * (1 - t);
}

/** Детерминированный «шум» 0..1 по целому зерну (без Math.random — картинка воспроизводима). */
export function fxNoise(seed: number): number {
  let h = Math.imul(seed | 0, 374761393) + 668265263;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
}

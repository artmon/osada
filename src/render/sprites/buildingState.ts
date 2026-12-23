import { SPRITES } from '../../game/constants';

/**
 * Чистые функции визуального состояния построек (спека `.claude/grafika-i-animatsii.md` §4.2).
 * Без Canvas — тестируются в node.
 */

/** 0 — цела, 1 — трещины и дым (HP < 50 %), 2 — ещё и огонь (HP < 25 %). */
export type DamageLevel = 0 | 1 | 2;

export function buildingDamageLevel(hp: number, maxHp: number): DamageLevel {
  if (maxHp <= 0) return 0;
  const ratio = hp / maxHp;
  if (ratio < SPRITES.damageFireRatio) return 2;
  if (ratio < SPRITES.damageCrackRatio) return 1;
  return 0;
}

/** Доля высоты спрайта, «выросшая» к этому моменту стройки (0..1). */
export function constructionReveal(progressSec: number | undefined, totalSec: number | undefined): number {
  if (totalSec === undefined || totalSec <= 0) return 1;
  const ratio = (progressSec ?? 0) / totalSec;
  return ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
}

/** Дробная часть фазы цикла 0..1 для живых эффектов (дым, огонь). */
export function cyclePhase(timeSec: number, cycleSec: number, offset: number): number {
  const cycles = timeSec / cycleSec + offset;
  return cycles - Math.floor(cycles);
}

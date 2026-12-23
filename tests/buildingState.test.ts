import { describe, expect, it } from 'vitest';
import { SPRITES } from '../src/game/constants';
import { buildingDamageLevel, constructionReveal, cyclePhase } from '../src/render/sprites/buildingState';

describe('уровень повреждений постройки', () => {
  it('целая и слегка побитая — без трещин', () => {
    expect(buildingDamageLevel(100, 100)).toBe(0);
    expect(buildingDamageLevel(100 * SPRITES.damageCrackRatio, 100)).toBe(0);
  });

  it('ниже половины — трещины и дым, ниже четверти — ещё и огонь', () => {
    expect(buildingDamageLevel(100 * SPRITES.damageCrackRatio - 1, 100)).toBe(1);
    expect(buildingDamageLevel(100 * SPRITES.damageFireRatio, 100)).toBe(1);
    expect(buildingDamageLevel(100 * SPRITES.damageFireRatio - 1, 100)).toBe(2);
    expect(buildingDamageLevel(0, 100)).toBe(2);
  });

  it('нулевой запас прочности не делит на ноль', () => {
    expect(buildingDamageLevel(0, 0)).toBe(0);
  });
});

describe('«вырастание» здания при стройке', () => {
  it('доля прогресса в пределах 0..1', () => {
    expect(constructionReveal(0, 12)).toBe(0);
    expect(constructionReveal(3, 12)).toBeCloseTo(0.25, 6);
    expect(constructionReveal(12, 12)).toBe(1);
    expect(constructionReveal(20, 12)).toBe(1);
    expect(constructionReveal(-1, 12)).toBe(0);
  });

  it('без прогресса — ноль, без времени стройки — здание целиком', () => {
    expect(constructionReveal(undefined, 12)).toBe(0);
    expect(constructionReveal(5, undefined)).toBe(1);
    expect(constructionReveal(5, 0)).toBe(1);
  });
});

describe('фаза цикла эффекта', () => {
  it('всегда в [0, 1) и повторяется через цикл', () => {
    for (let step = 0; step < 300; step++) {
      const phase = cyclePhase(step / 30, 2.4, 0.137 * step);
      expect(phase).toBeGreaterThanOrEqual(0);
      expect(phase).toBeLessThan(1);
    }
    expect(cyclePhase(1, 2, 0)).toBeCloseTo(cyclePhase(3, 2, 0), 9);
    expect(cyclePhase(0.5, 2, 0)).toBeCloseTo(0.25, 9);
  });
});

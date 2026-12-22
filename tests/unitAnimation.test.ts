import { describe, expect, it } from 'vitest';
import { SPRITES } from '../src/game/constants';
import {
  accumulateFacingDx,
  atlasScaleFor,
  chooseUnitAnim,
  facingFromAccumulated,
  facingToward,
  sortIndicesByKey,
  unitFrameIndex,
  type Facing,
} from '../src/render/sprites/unitAnimation';

describe('выбор анимации юнита', () => {
  it('боевой юнит: атака важнее ходьбы, иначе ходьба или покой', () => {
    expect(chooseUnitAnim('infantry', false, false, false)).toBe('idle');
    expect(chooseUnitAnim('infantry', true, false, false)).toBe('walk');
    expect(chooseUnitAnim('archer', true, true, false)).toBe('attack');
    expect(chooseUnitAnim('siege', false, true, false)).toBe('attack');
  });

  it('строитель не атакует и строит только стоя у стройки', () => {
    expect(chooseUnitAnim('builder', false, false, true)).toBe('build');
    expect(chooseUnitAnim('builder', true, false, true)).toBe('walk');
    expect(chooseUnitAnim('builder', false, true, false)).toBe('idle');
    expect(chooseUnitAnim('builder', true, true, false)).toBe('walk');
  });
});

describe('номер кадра', () => {
  it('всегда в пределах числа кадров анимации', () => {
    for (const anim of ['idle', 'walk', 'attack', 'build'] as const) {
      for (let id = 0; id < 50; id++) {
        for (let step = 0; step < 200; step++) {
          const frame = unitFrameIndex(anim, step / 30, id);
          expect(frame).toBeGreaterThanOrEqual(0);
          expect(frame).toBeLessThan(SPRITES.frames[anim]);
          expect(Number.isInteger(frame)).toBe(true);
        }
      }
    }
  });

  it('за цикл проходит все кадры по порядку', () => {
    const frames = SPRITES.frames.walk;
    const seen: number[] = [];
    for (let f = 0; f < frames; f++) {
      seen.push(unitFrameIndex('walk', ((f + 0.5) / frames) * SPRITES.cycleSec.walk, 0));
    }
    expect(seen).toEqual(Array.from({ length: frames }, (_, i) => i));
  });

  it('юниты с разными id шагают не в ногу', () => {
    expect(unitFrameIndex('walk', 0, 1)).not.toBe(unitFrameIndex('walk', 0, 2));
  });
});

describe('направление взгляда', () => {
  it('мелкое дрожание не разворачивает фигурку', () => {
    let facing: Facing = 1;
    let acc: number = SPRITES.facingHysteresisPx;
    for (const dx of [-1, 0.5, -1, 0.8, -0.9]) {
      acc = accumulateFacingDx(acc, dx);
      facing = facingFromAccumulated(facing, acc);
    }
    expect(facing).toBe(1);
  });

  it('устойчивое движение влево разворачивает, накопление насыщается', () => {
    let facing: Facing = 1;
    let acc: number = SPRITES.facingHysteresisPx;
    for (let i = 0; i < 20; i++) {
      acc = accumulateFacingDx(acc, -1.2);
      facing = facingFromAccumulated(facing, acc);
    }
    expect(facing).toBe(-1);
    expect(acc).toBe(-SPRITES.facingHysteresisPx);
  });

  it('взгляд на цель: вертикальная цель направление не меняет', () => {
    expect(facingToward(1, 100, 40)).toBe(-1);
    expect(facingToward(-1, 100, 160)).toBe(1);
    expect(facingToward(-1, 100, 100.5)).toBe(-1);
  });
});

describe('ступень атласа', () => {
  it('наименьшая ступень, покрывающая зум × DPR', () => {
    const scales = SPRITES.atlasScales;
    expect(atlasScaleFor(0.5, 1)).toBe(scales[0]);
    expect(atlasScaleFor(1, 1)).toBe(1);
    expect(atlasScaleFor(1, 2)).toBe(2);
    expect(atlasScaleFor(1.2, 2)).toBe(3);
  });

  it('сверх самой крупной ступени берётся она же', () => {
    expect(atlasScaleFor(2, 3)).toBe(SPRITES.atlasScales[SPRITES.atlasScales.length - 1]);
  });
});

describe('сортировка по Y', () => {
  it('упорядочивает только первые count индексов и устойчива', () => {
    const keys = Float64Array.from([50, 10, 30, 10, 99]);
    const order = Int32Array.from([0, 1, 2, 3, 4]);
    sortIndicesByKey(order, 4, keys);
    expect(Array.from(order)).toEqual([1, 3, 2, 0, 4]);
  });

  it('пустой и единичный наборы не ломаются', () => {
    const keys = Float64Array.from([5]);
    const order = Int32Array.from([0]);
    sortIndicesByKey(order, 0, keys);
    sortIndicesByKey(order, 1, keys);
    expect(Array.from(order)).toEqual([0]);
  });
});

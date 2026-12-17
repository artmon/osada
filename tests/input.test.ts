import { describe, expect, it } from 'vitest';
import { CAMERA } from '../src/game/constants';
import { normalizeWheelDelta } from '../src/input/mouse';

describe('Нормализация колеса мыши', () => {
  it('пиксельный режим (Chrome) не меняет дельту', () => {
    expect(normalizeWheelDelta(-100, 0, CAMERA.wheelLinePx, 720)).toBe(-100);
  });

  it('строчный режим (Firefox) переводит строки в пиксели', () => {
    expect(normalizeWheelDelta(3, 1, CAMERA.wheelLinePx, 720)).toBe(3 * CAMERA.wheelLinePx);
    expect(normalizeWheelDelta(-3, 1, CAMERA.wheelLinePx, 720)).toBe(-3 * CAMERA.wheelLinePx);
  });

  it('страничный режим умножает на высоту страницы', () => {
    expect(normalizeWheelDelta(1, 2, CAMERA.wheelLinePx, 720)).toBe(720);
  });
});

import { describe, expect, it } from 'vitest';
import {
  clearArray,
  copyArray,
  copySet,
  fillAll,
  filled,
  hypot,
  isFiniteNumber,
  len,
  removeAt,
  reverseInPlace,
  round,
  setSize,
  take,
} from 'platform';
import { sortBy } from '../src/game/sort';
import robloxPlatformSource from '../roblox/src/platform.ts?raw';
import webPlatformSource from '../src/platform/web.ts?raw';

function exportedNames(source: string): string[] {
  const names = [...source.matchAll(/^export (?:function|const) (\w+)/gm)].map((match) => match[1]);
  return names.sort();
}

describe('платформенный слой', () => {
  it('веб- и Roblox-реализации экспортируют один и тот же набор', () => {
    const web = exportedNames(webPlatformSource);
    const roblox = exportedNames(robloxPlatformSource);
    expect(web.length).toBeGreaterThan(0);
    expect(roblox).toEqual(web);
  });

  it('round округляет половину вверх, как Math.round', () => {
    for (const value of [0, 0.4, 0.5, 1.5, 2.5, -0.5, -1.5, -2.4, -2.6, 17.49]) {
      expect(round(value)).toBe(Math.round(value) + 0);
    }
  });

  it('hypot и isFiniteNumber', () => {
    expect(hypot(3, 4)).toBe(5);
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(Infinity)).toBe(false);
    expect(isFiniteNumber(-Infinity)).toBe(false);
    expect(isFiniteNumber(NaN)).toBe(false);
  });

  it('операции с массивами не трогают исходник там, где не должны', () => {
    const source = [1, 2, 3, 4];
    expect(take(source, 2)).toEqual([1, 2]);
    expect(take(source, 10)).toEqual([1, 2, 3, 4]);
    const copy = copyArray(source);
    expect(removeAt(copy, 1)).toBe(2);
    expect(copy).toEqual([1, 3, 4]);
    expect(removeAt(copy, 7)).toBeUndefined();
    reverseInPlace(copy);
    expect(copy).toEqual([4, 3, 1]);
    expect(source).toEqual([1, 2, 3, 4]);
    expect(filled(3, 7)).toEqual([7, 7, 7]);
    const set = new Set([1, 2]);
    const cloned = copySet(set);
    cloned.add(3);
    expect(set.size).toBe(2);
    expect(setSize(set)).toBe(2);
    expect(setSize(cloned)).toBe(3);
    expect(len(source)).toBe(4);
    const buffer = filled(3, 7);
    fillAll(buffer, 0);
    expect(buffer).toEqual([0, 0, 0]);
    clearArray(buffer);
    expect(len(buffer)).toBe(0);
  });
});

describe('sortBy', () => {
  it('сортирует на месте и возвращает тот же массив', () => {
    const array = [5, 1, 4, 2, 3];
    expect(sortBy(array, (a, b) => a - b)).toBe(array);
    expect(array).toEqual([1, 2, 3, 4, 5]);
  });

  it('стабильна и совпадает с Array.sort на случайных данных', () => {
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 50; round++) {
      const items = Array.from({ length: Math.floor(next() * 40) }, (_, id) => ({
        id,
        key: Math.floor(next() * 6),
      }));
      const expected = items.slice().sort((a, b) => a.key - b.key);
      expect(sortBy(items.slice(), (a, b) => a.key - b.key)).toEqual(expected);
    }
  });
});

// Платформенный слой для веба. Логика `src/game/` не обращается к `Math`, `.length`,
// `.size`, `splice` и типизированным массивам напрямую: в roblox-ts их нет.
// Вторая реализация того же набора — `roblox/src/platform.ts`; сигнатуры обязаны совпадать.

export const INF = Infinity;
export const SQRT2 = Math.SQRT2;

export const floor = Math.floor;
export const ceil = Math.ceil;
export const abs = Math.abs;
export const sqrt = Math.sqrt;
export const min: (...values: number[]) => number = Math.min;
export const max: (...values: number[]) => number = Math.max;

/** Округление к ближайшему, половина — вверх (как `Math.round`). */
export function round(value: number): number {
  return Math.floor(value + 0.5);
}

export function hypot(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

export function isFiniteNumber(value: number): boolean {
  return Number.isFinite(value);
}

export function len(array: readonly unknown[]): number {
  return array.length;
}

export function setSize(set: ReadonlySet<unknown>): number {
  return set.size;
}

export function copySet<T>(set: ReadonlySet<T>): Set<T> {
  return new Set(set);
}

/** Новый массив длины `size`, заполненный `value`. */
export function filled<T>(size: number, value: T): T[] {
  return new Array<T>(size).fill(value);
}

export function fillAll<T>(array: T[], value: T): void {
  array.fill(value);
}

export function clearArray(array: unknown[]): void {
  array.length = 0;
}

/** Удаляет элемент по индексу со сдвигом хвоста и возвращает его. */
export function removeAt<T>(array: T[], index: number): T | undefined {
  return array.splice(index, 1)[0];
}

export function copyArray<T>(array: readonly T[]): T[] {
  return array.slice();
}

/** Первые `count` элементов новым массивом. */
export function take<T>(array: readonly T[], count: number): T[] {
  return array.slice(0, count);
}

export function reverseInPlace(array: unknown[]): void {
  array.reverse();
}

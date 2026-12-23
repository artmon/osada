// Платформенный слой для Roblox (roblox-ts). Сигнатуры обязаны совпадать
// с `src/platform/web.ts` — логика `src/game/` импортирует модуль как 'platform'.

export const INF = math.huge;
export const SQRT2 = math.sqrt(2);

export const floor = math.floor;
export const ceil = math.ceil;
export const abs = math.abs;
export const sqrt = math.sqrt;
export const min: (...values: number[]) => number = math.min;
export const max: (...values: number[]) => number = math.max;

/** Округление к ближайшему, половина — вверх (как `Math.round` в вебе). */
export function round(value: number): number {
	return math.floor(value + 0.5);
}

export function hypot(dx: number, dy: number): number {
	return math.sqrt(dx * dx + dy * dy);
}

export function isFiniteNumber(value: number): boolean {
	return value === value && value !== math.huge && value !== -math.huge;
}

export function len(array: readonly unknown[]): number {
	return array.size();
}

export function setSize(set: ReadonlySet<unknown>): number {
	return set.size();
}

export function copySet<T>(set: ReadonlySet<T>): Set<T> {
	const result = new Set<T>();
	for (const value of set) result.add(value);
	return result;
}

/** Новый массив длины `size`, заполненный `value`. */
export function filled<T extends defined>(size: number, value: T): T[] {
	return table.create(size, value);
}

export function fillAll<T extends defined>(array: T[], value: T): void {
	for (let i = 0; i < array.size(); i++) array[i] = value;
}

export function clearArray(array: unknown[]): void {
	array.clear();
}

/** Удаляет элемент по индексу со сдвигом хвоста и возвращает его. */
export function removeAt<T extends defined>(array: T[], index: number): T | undefined {
	return array.remove(index);
}

export function copyArray<T extends defined>(array: readonly T[]): T[] {
	return [...array];
}

/** Первые `count` элементов новым массивом. */
export function take<T extends defined>(array: readonly T[], count: number): T[] {
	const result: T[] = [];
	const limit = math.min(count, array.size());
	for (let i = 0; i < limit; i++) result.push(array[i]);
	return result;
}

export function reverseInPlace(array: defined[]): void {
	let i = 0;
	let j = array.size() - 1;
	while (i < j) {
		const tmp = array[i];
		array[i] = array[j];
		array[j] = tmp;
		i++;
		j--;
	}
}

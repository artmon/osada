import { len } from 'platform';

/**
 * Стабильная сортировка на месте (вставками с бинарным поиском позиции).
 * Собственная, а не `Array.sort`: в roblox-ts компаратор возвращает boolean и
 * сортировка нестабильна, а логике нужен одинаковый порядок на обеих платформах.
 * `compare` — как в JS: отрицательное, если `a` раньше `b`.
 */
export function sortBy<T>(array: T[], compare: (a: T, b: T) => number): T[] {
  const size = len(array);
  for (let i = 1; i < size; i++) {
    const item = array[i];
    let lo = 0;
    let hi = i;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(item, array[mid]) < 0) hi = mid;
      else lo = mid + 1;
    }
    for (let j = i; j > lo; j--) array[j] = array[j - 1];
    array[lo] = item;
  }
  return array;
}

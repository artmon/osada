import { abs, clearArray, filled, floor, INF, isFiniteNumber, len, max, min, removeAt, reverseInPlace, SQRT2 } from 'platform';
import type { TilePoint } from './constants';
import type { GameMap } from './map';
import { inBounds, isWalkable, tileIndex } from './map';

export type { TilePoint } from './constants';

const DIAG = SQRT2;
const STEPS: ReadonlyArray<{ dc: number; dr: number; cost: number }> = [
  { dc: 1, dr: 0, cost: 1 },
  { dc: -1, dr: 0, cost: 1 },
  { dc: 0, dr: 1, cost: 1 },
  { dc: 0, dr: -1, cost: 1 },
  { dc: 1, dr: 1, cost: DIAG },
  { dc: 1, dr: -1, cost: DIAG },
  { dc: -1, dr: 1, cost: DIAG },
  { dc: -1, dr: -1, cost: DIAG },
];

/**
 * Можно ли шагнуть из (col, row) в (col + dc, row + dr).
 * Для диагонального шага запрещено «срезать угол»: обе ортогональные клетки
 * должны быть проходимы.
 */
export function canStep(
  map: GameMap,
  blocked: ReadonlySet<number> | undefined,
  col: number,
  row: number,
  dc: number,
  dr: number,
): boolean {
  if (!isWalkable(map, col + dc, row + dr, blocked)) return false;
  if (dc !== 0 && dr !== 0) {
    if (!isWalkable(map, col + dc, row, blocked)) return false;
    if (!isWalkable(map, col, row + dr, blocked)) return false;
  }
  return true;
}

/**
 * Маска проходимости всей карты (1 — можно стоять) для данного набора препятствий.
 * Обходы карты ниже читают её вместо вызова `isWalkable` на каждого соседа: в Luau
 * вызовы функций дороги, и без маски одно поле строилось десятки миллисекунд.
 */
function walkableMask(map: GameMap, blocked: ReadonlySet<number> | undefined): number[] {
  const mask = filled(map.cols * map.rows, 0);
  let index = 0;
  for (let row = 0; row < map.rows; row++) {
    for (let col = 0; col < map.cols; col++) {
      if (isWalkable(map, col, row, blocked)) mask[index] = 1;
      index++;
    }
  }
  return mask;
}

/**
 * Клетка-сосед (col + dc, row + dr) по правилам `canStep`, но по готовой маске;
 * -1 — шагнуть нельзя (край карты, препятствие или срез угла).
 */
function stepIndex(mask: number[], cols: number, rows: number, col: number, row: number, dc: number, dr: number): number {
  const nextCol = col + dc;
  const nextRow = row + dr;
  if (nextCol < 0 || nextRow < 0 || nextCol >= cols || nextRow >= rows) return -1;
  const index = nextRow * cols + nextCol;
  if (mask[index] === 0) return -1;
  if (dc !== 0 && dr !== 0) {
    if (mask[row * cols + nextCol] === 0) return -1;
    if (mask[nextRow * cols + col] === 0) return -1;
  }
  return index;
}

/**
 * Двоичная куча по стоимости на двух параллельных массивах — без объекта на запись.
 * Порядок выдачи равных стоимостей зависит только от порядка вставок, поэтому
 * маршруты детерминированы.
 */
class MinHeap {
  private readonly indices: number[] = [];
  private readonly costs: number[] = [];
  private size = 0;
  /** Стоимость записи, которую вернул последний `pop`. */
  poppedCost = 0;

  count(): number {
    return this.size;
  }

  push(index: number, cost: number): void {
    const indices = this.indices;
    const costs = this.costs;
    let i = this.size;
    this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (costs[parent] <= cost) break;
      indices[i] = indices[parent];
      costs[i] = costs[parent];
      i = parent;
    }
    indices[i] = index;
    costs[i] = cost;
  }

  /** Индекс клетки с наименьшей стоимостью; -1 — куча пуста. */
  pop(): number {
    if (this.size === 0) return -1;
    const indices = this.indices;
    const costs = this.costs;
    const top = indices[0];
    this.poppedCost = costs[0];
    this.size--;
    const size = this.size;
    if (size > 0) {
      const lastIndex = indices[size];
      const lastCost = costs[size];
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        if (left >= size) break;
        const right = left + 1;
        // При равенстве — левый потомок, как и раньше (правый берётся только строго меньший).
        const child = right < size && costs[right] < costs[left] ? right : left;
        if (costs[child] >= lastCost) break;
        indices[i] = indices[child];
        costs[i] = costs[child];
        i = child;
      }
      indices[i] = lastIndex;
      costs[i] = lastCost;
    }
    return top;
  }
}

/**
 * Поле расстояний (Dijkstra) от одной или нескольких целей до всех проходимых клеток.
 * Для движения группы юнитов с общей целью: юнит на каждой клетке идёт к соседу
 * с меньшим dist (nextStep). Поле статично для данного набора препятствий;
 * при изменении препятствий (разрушена стена) строится новое поле.
 */
export class FlowField {
  readonly dist: number[];
  private readonly map: GameMap;
  private readonly blocked: ReadonlySet<number> | undefined;

  constructor(map: GameMap, targets: readonly TilePoint[], blocked?: ReadonlySet<number>) {
    this.map = map;
    this.blocked = blocked;
    // Обычный массив double: Float32 дал бы расхождение dist с double-стоимостью
    // в куче, и запись ошибочно считалась бы устаревшей.
    this.dist = filled(map.cols * map.rows, INF);
    this.compute(targets);
  }

  private compute(targets: readonly TilePoint[]): void {
    const cols = this.map.cols;
    const rows = this.map.rows;
    const mask = walkableMask(this.map, this.blocked);
    const dist = this.dist;
    const heap = new MinHeap();
    for (const target of targets) {
      if (!inBounds(this.map, target.col, target.row)) continue;
      const index = tileIndex(this.map, target.col, target.row);
      if (mask[index] === 0) continue;
      if (dist[index] > 0) {
        dist[index] = 0;
        heap.push(index, 0);
      }
    }
    while (heap.count() > 0) {
      const current = heap.pop();
      const cost = heap.poppedCost;
      if (cost > dist[current]) continue;
      const col = current % cols;
      const row = floor(current / cols);
      for (const step of STEPS) {
        const nextIndex = stepIndex(mask, cols, rows, col, row, step.dc, step.dr);
        if (nextIndex < 0) continue;
        const nextCost = cost + step.cost;
        if (nextCost < dist[nextIndex]) {
          dist[nextIndex] = nextCost;
          heap.push(nextIndex, nextCost);
        }
      }
    }
  }

  distAt(col: number, row: number): number {
    if (!inBounds(this.map, col, row)) return INF;
    return this.dist[tileIndex(this.map, col, row)];
  }

  isReachable(col: number, row: number): boolean {
    return isFiniteNumber(this.distAt(col, row));
  }

  /** Следующая клетка на пути к цели; undefined — уже в цели или путь недостижим. */
  nextStep(col: number, row: number): TilePoint | undefined {
    const current = this.distAt(col, row);
    if (!isFiniteNumber(current) || current === 0) return undefined;
    let best: TilePoint | undefined = undefined;
    let bestDist = current;
    for (const step of STEPS) {
      if (!canStep(this.map, this.blocked, col, row, step.dc, step.dr)) continue;
      const nextCol = col + step.dc;
      const nextRow = row + step.dr;
      const nextDist = this.distAt(nextCol, nextRow);
      if (nextDist < bestDist) {
        bestDist = nextDist;
        best = { col: nextCol, row: nextRow };
      }
    }
    return best;
  }
}

/**
 * A* по сетке от start до goal (включительно). Возвращает undefined, если путь не существует.
 * Диагональные шаги не срезают углы препятствий. Путь включает start и goal.
 */
export function findPath(
  map: GameMap,
  start: TilePoint,
  goal: TilePoint,
  blocked?: ReadonlySet<number>,
): TilePoint[] | undefined {
  if (!isWalkable(map, start.col, start.row, blocked)) return undefined;
  if (!isWalkable(map, goal.col, goal.row, blocked)) return undefined;
  const cols = map.cols;
  const rows = map.rows;
  const size = cols * rows;
  const mask = walkableMask(map, blocked);
  const gScore = filled(size, INF);
  const cameFrom = filled(size, -1);
  const closed = filled(size, 0);
  const startIndex = tileIndex(map, start.col, start.row);
  const goalIndex = tileIndex(map, goal.col, goal.row);
  const open = new MinHeap();
  gScore[startIndex] = 0;
  open.push(startIndex, heuristic(start.col, start.row, goal));

  while (open.count() > 0) {
    const current = open.pop();
    if (closed[current] !== 0) continue;
    closed[current] = 1;
    if (current === goalIndex) {
      const path: TilePoint[] = [];
      let index = goalIndex;
      while (index !== -1) {
        path.push({ col: index % cols, row: floor(index / cols) });
        index = cameFrom[index];
      }
      reverseInPlace(path);
      return path;
    }
    const col = current % cols;
    const row = floor(current / cols);
    const currentScore = gScore[current];
    for (const step of STEPS) {
      const neighborIndex = stepIndex(mask, cols, rows, col, row, step.dc, step.dr);
      if (neighborIndex < 0) continue;
      if (closed[neighborIndex] !== 0) continue;
      const tentative = currentScore + step.cost;
      if (tentative < gScore[neighborIndex]) {
        gScore[neighborIndex] = tentative;
        cameFrom[neighborIndex] = current;
        open.push(neighborIndex, tentative + heuristic(col + step.dc, row + step.dr, goal));
      }
    }
  }
  return undefined;
}

/**
 * LRU-кэш последних N flow field-полей с общей целью (спека §15). reserve поднимает
 * ёмкость до числа одновременно идущих групп, иначе поля вытесняли бы друг друга
 * и пересчитывались каждый тик.
 * Ключ — клетка цели; при изменении препятствий (разрушение стены) создаётся
 * новый кэш/поле.
 */
export class FlowFieldCache {
  /** Номер связной области каждой клетки (-1 — непроходима); undefined — пересчитать. */
  private regions: number[] | undefined = undefined;
  private readonly entries: Array<{
    col: number;
    row: number;
    blocked: ReadonlySet<number> | undefined;
    field: FlowField;
  }> = [];
  private readonly baseCapacity: number;
  private capacity: number;

  constructor(
    private readonly map: GameMap,
    capacity: number,
  ) {
    this.baseCapacity = max(1, capacity);
    this.capacity = this.baseCapacity;
  }

  count(): number {
    return len(this.entries);
  }

  /** Сколько разных целей нужно в этом тике; ниже базовой ёмкости кэш не сжимается. */
  reserve(goals: number): void {
    this.capacity = max(this.baseCapacity, goals);
    while (len(this.entries) > this.capacity) this.entries.shift();
  }

  /** Есть ли уже готовое поле до этой цели (порядок вытеснения не меняет). */
  has(target: TilePoint, blocked?: ReadonlySet<number>): boolean {
    return this.entries.some(
      (entry) => entry.col === target.col && entry.row === target.row && entry.blocked === blocked,
    );
  }

  /** Сбросить кэш (например, после разрушения постройки изменился набор препятствий). */
  clear(): void {
    clearArray(this.entries);
    this.regions = undefined;
  }

  /**
   * Есть ли путь между клетками. Области считаются один раз до следующего clear(),
   * поэтому ответ мгновенный — в отличие от A*, который при тупике обходит всю карту.
   */
  connected(from: TilePoint, to: TilePoint, blocked?: ReadonlySet<number>): boolean {
    if (!inBounds(this.map, from.col, from.row) || !inBounds(this.map, to.col, to.row)) return false;
    this.regions ??= labelRegions(this.map, blocked);
    const region = this.regions[tileIndex(this.map, from.col, from.row)];
    return region >= 0 && region === this.regions[tileIndex(this.map, to.col, to.row)];
  }

  get(target: TilePoint, blocked?: ReadonlySet<number>): FlowField {
    for (let i = 0; i < len(this.entries); i++) {
      const entry = this.entries[i];
      if (entry.col === target.col && entry.row === target.row && entry.blocked === blocked) {
        removeAt(this.entries, i);
        this.entries.push(entry);
        return entry.field;
      }
    }
    const field = new FlowField(this.map, [target], blocked);
    this.entries.push({ col: target.col, row: target.row, blocked, field });
    if (len(this.entries) > this.capacity) this.entries.shift();
    return field;
  }
}

/** Разметить связные области проходимых клеток по тем же правилам шага, что и у маршрутов. */
function labelRegions(map: GameMap, blocked: ReadonlySet<number> | undefined): number[] {
  const cols = map.cols;
  const rows = map.rows;
  const mask = walkableMask(map, blocked);
  const regions = filled(cols * rows, -1);
  const stack: number[] = [];
  let nextRegion = 0;
  for (let start = 0; start < cols * rows; start++) {
    if (regions[start] >= 0) continue;
    if (mask[start] === 0) continue;
    regions[start] = nextRegion;
    stack.push(start);
    for (let index = stack.pop(); index !== undefined; index = stack.pop()) {
      const col = index % cols;
      const row = floor(index / cols);
      for (const step of STEPS) {
        const neighbor = stepIndex(mask, cols, rows, col, row, step.dc, step.dr);
        if (neighbor < 0) continue;
        if (regions[neighbor] >= 0) continue;
        regions[neighbor] = nextRegion;
        stack.push(neighbor);
      }
    }
    nextRegion++;
  }
  return regions;
}

/** Октильная эвристика (шаг 1 по ортогонали, √2 по диагонали). */
function heuristic(col: number, row: number, to: TilePoint): number {
  const dx = abs(col - to.col);
  const dy = abs(row - to.row);
  const short = min(dx, dy);
  const long = max(dx, dy);
  return long - short + short * DIAG;
}

import type { TilePoint } from './constants';
import type { GameMap } from './map';
import { inBounds, isWalkable, tileIndex } from './map';

export type { TilePoint } from './constants';

const DIAG = Math.SQRT2;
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

class MinHeap {
  private readonly items: Array<{ index: number; cost: number }> = [];

  get size(): number {
    return this.items.length;
  }

  push(index: number, cost: number): void {
    this.items.push({ index, cost });
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent].cost <= this.items[i].cost) break;
      [this.items[parent], this.items[i]] = [this.items[i], this.items[parent]];
      i = parent;
    }
  }

  pop(): { index: number; cost: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop();
    if (last && this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let smallest = i;
        if (left < this.items.length && this.items[left].cost < this.items[smallest].cost) smallest = left;
        if (right < this.items.length && this.items[right].cost < this.items[smallest].cost) smallest = right;
        if (smallest === i) break;
        [this.items[smallest], this.items[i]] = [this.items[i], this.items[smallest]];
        i = smallest;
      }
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
  readonly dist: Float64Array;
  private readonly map: GameMap;
  private readonly blocked: ReadonlySet<number> | undefined;

  constructor(map: GameMap, targets: readonly TilePoint[], blocked?: ReadonlySet<number>) {
    this.map = map;
    this.blocked = blocked;
    // Float64, а не Float32: иначе округление dist расходится с double-стоимостью
    // в куче и запись ошибочно считается устаревшей.
    this.dist = new Float64Array(map.cols * map.rows).fill(Infinity);
    this.compute(targets);
  }

  private compute(targets: readonly TilePoint[]): void {
    const heap = new MinHeap();
    for (const target of targets) {
      if (!isWalkable(this.map, target.col, target.row, this.blocked)) continue;
      const index = tileIndex(this.map, target.col, target.row);
      if (this.dist[index] > 0) {
        this.dist[index] = 0;
        heap.push(index, 0);
      }
    }
    while (heap.size > 0) {
      const current = heap.pop();
      if (!current) break;
      if (current.cost > this.dist[current.index]) continue;
      const col = current.index % this.map.cols;
      const row = Math.floor(current.index / this.map.cols);
      for (const step of STEPS) {
        if (!canStep(this.map, this.blocked, col, row, step.dc, step.dr)) continue;
        const nextCol = col + step.dc;
        const nextRow = row + step.dr;
        if (!inBounds(this.map, nextCol, nextRow)) continue;
        const nextIndex = tileIndex(this.map, nextCol, nextRow);
        const nextCost = current.cost + step.cost;
        if (nextCost < this.dist[nextIndex]) {
          this.dist[nextIndex] = nextCost;
          heap.push(nextIndex, nextCost);
        }
      }
    }
  }

  distAt(col: number, row: number): number {
    if (!inBounds(this.map, col, row)) return Infinity;
    return this.dist[tileIndex(this.map, col, row)];
  }

  isReachable(col: number, row: number): boolean {
    return Number.isFinite(this.distAt(col, row));
  }

  /** Следующая клетка на пути к цели; null — уже в цели или путь недостижим. */
  nextStep(col: number, row: number): TilePoint | null {
    const current = this.distAt(col, row);
    if (!Number.isFinite(current) || current === 0) return null;
    let best: TilePoint | null = null;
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
 * A* по сетке от start до goal (включительно). Возвращает null, если путь не существует.
 * Диагональные шаги не срезают углы препятствий. Путь включает start и goal.
 */
export function findPath(
  map: GameMap,
  start: TilePoint,
  goal: TilePoint,
  blocked?: ReadonlySet<number>,
): TilePoint[] | null {
  if (!isWalkable(map, start.col, start.row, blocked)) return null;
  if (!isWalkable(map, goal.col, goal.row, blocked)) return null;
  const size = map.cols * map.rows;
  const gScore = new Float64Array(size).fill(Infinity);
  const cameFrom = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const startIndex = tileIndex(map, start.col, start.row);
  const goalIndex = tileIndex(map, goal.col, goal.row);
  const open = new MinHeap();
  gScore[startIndex] = 0;
  open.push(startIndex, heuristic(start, goal));

  while (open.size > 0) {
    const current = open.pop();
    if (!current) break;
    if (closed[current.index]) continue;
    closed[current.index] = 1;
    if (current.index === goalIndex) {
      const path: TilePoint[] = [];
      let index = goalIndex;
      while (index !== -1) {
        path.push({ col: index % map.cols, row: Math.floor(index / map.cols) });
        index = cameFrom[index];
      }
      path.reverse();
      return path;
    }
    const col = current.index % map.cols;
    const row = Math.floor(current.index / map.cols);
    for (const step of STEPS) {
      if (!canStep(map, blocked, col, row, step.dc, step.dr)) continue;
      const neighborCol = col + step.dc;
      const neighborRow = row + step.dr;
      const neighborIndex = tileIndex(map, neighborCol, neighborRow);
      if (closed[neighborIndex]) continue;
      const tentative = gScore[current.index] + step.cost;
      if (tentative < gScore[neighborIndex]) {
        gScore[neighborIndex] = tentative;
        cameFrom[neighborIndex] = current.index;
        open.push(neighborIndex, tentative + heuristic({ col: neighborCol, row: neighborRow }, goal));
      }
    }
  }
  return null;
}

/**
 * LRU-кэш последних N flow field-полей с общей целью (спека §15). reserve поднимает
 * ёмкость до числа одновременно идущих групп, иначе поля вытесняли бы друг друга
 * и пересчитывались каждый тик.
 * Ключ — клетка цели; при изменении препятствий (разрушение стены) создаётся
 * новый кэш/поле.
 */
export class FlowFieldCache {
  /** Номер связной области каждой клетки (-1 — непроходима); null — пересчитать. */
  private regions: Int32Array | null = null;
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
    this.baseCapacity = Math.max(1, capacity);
    this.capacity = this.baseCapacity;
  }

  get size(): number {
    return this.entries.length;
  }

  /** Сколько разных целей нужно в этом тике; ниже базовой ёмкости кэш не сжимается. */
  reserve(goals: number): void {
    this.capacity = Math.max(this.baseCapacity, goals);
    while (this.entries.length > this.capacity) this.entries.shift();
  }

  /** Есть ли уже готовое поле до этой цели (порядок вытеснения не меняет). */
  has(target: TilePoint, blocked?: ReadonlySet<number>): boolean {
    return this.entries.some(
      (entry) => entry.col === target.col && entry.row === target.row && entry.blocked === blocked,
    );
  }

  /** Сбросить кэш (например, после разрушения постройки изменился набор препятствий). */
  clear(): void {
    this.entries.length = 0;
    this.regions = null;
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
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry.col === target.col && entry.row === target.row && entry.blocked === blocked) {
        this.entries.splice(i, 1);
        this.entries.push(entry);
        return entry.field;
      }
    }
    const field = new FlowField(this.map, [target], blocked);
    this.entries.push({ col: target.col, row: target.row, blocked, field });
    if (this.entries.length > this.capacity) this.entries.shift();
    return field;
  }
}

/** Разметить связные области проходимых клеток по тем же правилам шага, что и у маршрутов. */
function labelRegions(map: GameMap, blocked: ReadonlySet<number> | undefined): Int32Array {
  const regions = new Int32Array(map.cols * map.rows).fill(-1);
  const stack: number[] = [];
  let next = 0;
  for (let start = 0; start < regions.length; start++) {
    if (regions[start] >= 0) continue;
    if (!isWalkable(map, start % map.cols, Math.floor(start / map.cols), blocked)) continue;
    regions[start] = next;
    stack.push(start);
    for (let index = stack.pop(); index !== undefined; index = stack.pop()) {
      const col = index % map.cols;
      const row = Math.floor(index / map.cols);
      for (const step of STEPS) {
        if (!canStep(map, blocked, col, row, step.dc, step.dr)) continue;
        const neighbor = tileIndex(map, col + step.dc, row + step.dr);
        if (regions[neighbor] >= 0) continue;
        regions[neighbor] = next;
        stack.push(neighbor);
      }
    }
    next++;
  }
  return regions;
}

/** Октильная эвристика (шаг 1 по ортогонали, √2 по диагонали). */
function heuristic(from: TilePoint, to: TilePoint): number {
  const dx = Math.abs(from.col - to.col);
  const dy = Math.abs(from.row - to.row);
  const min = Math.min(dx, dy);
  const max = Math.max(dx, dy);
  return max - min + min * DIAG;
}

import { describe, expect, it } from 'vitest';
import { TERRAIN, type Terrain } from '../src/game/constants';
import { createMap, isWalkable, tileIndex, type GameMap } from '../src/game/map';
import { canStep, findPath, FlowField, FlowFieldCache, type TilePoint } from '../src/game/pathfinding';
import { createWorld } from '../src/game/world';

function makePlainMap(cols: number, rows: number): GameMap {
  return { cols, rows, terrain: new Array<Terrain>(cols * rows).fill(TERRAIN.PLAIN) };
}

function expectValidPath(map: GameMap, path: TilePoint[], blocked?: ReadonlySet<number>): void {
  for (let i = 0; i < path.length; i++) {
    const tile = path[i];
    expect(isWalkable(map, tile.col, tile.row, blocked), `клетка ${i} (${tile.col},${tile.row})`).toBe(true);
    if (i === 0) continue;
    const prev = path[i - 1];
    const dc = tile.col - prev.col;
    const dr = tile.row - prev.row;
    expect(Math.max(Math.abs(dc), Math.abs(dr))).toBe(1);
    expect(canStep(map, blocked, prev.col, prev.row, dc, dr)).toBe(true);
  }
}

describe('Pathfinding: A* и flow field', () => {
  const map = createMap();

  it('A* ведёт через мост над рекой и обходит лес/воду', () => {
    const start: TilePoint = { col: 50, row: 18 };
    const goal: TilePoint = { col: 70, row: 18 };
    const path = findPath(map, start, goal);
    expect(path).not.toBeUndefined();
    if (!path) return;
    expect(path[0]).toEqual(start);
    expect(path[path.length - 1]).toEqual(goal);
    expectValidPath(map, path);
    // Пересечение реки — только по клеткам моста.
    for (const tile of path) {
      if (tile.col >= 58 && tile.col <= 61) {
        expect(map.terrain[tileIndex(map, tile.col, tile.row)]).toBe(TERRAIN.BRIDGE);
      }
    }
    expect(path.length).toBeLessThan(200);
  });

  it('A* возвращает undefined для недостижимой цели (вода, лес, blocked)', () => {
    expect(findPath(map, { col: 50, row: 18 }, { col: 59, row: 30 })).toBeUndefined();
    expect(findPath(map, { col: 50, row: 18 }, { col: 20, row: 12 })).toBeUndefined();
    const blocked = new Set<number>();
    for (let row = 0; row < map.rows; row++) {
      blocked.add(tileIndex(map, 60, row));
    }
    expect(findPath(map, { col: 50, row: 18 }, { col: 70, row: 18 }, blocked)).toBeUndefined();
  });

  it('FlowField: расстояния убывают к цели по мосту, nextStep доводит до цели', () => {
    const goal: TilePoint = { col: 70, row: 18 };
    const field = new FlowField(map, [goal]);
    expect(field.isReachable(50, 18)).toBe(true);
    expect(field.distAt(goal.col, goal.row)).toBe(0);
    expect(field.nextStep(goal.col, goal.row)).toBeUndefined();

    let current: TilePoint = { col: 50, row: 18 };
    let steps = 0;
    let prevDist = field.distAt(current.col, current.row);
    while (current.col !== goal.col || current.row !== goal.row) {
      const next = field.nextStep(current.col, current.row);
      expect(next, `тупик в (${current.col},${current.row})`).not.toBeUndefined();
      if (!next) return;
      expect(isWalkable(map, next.col, next.row)).toBe(true);
      const dist = field.distAt(next.col, next.row);
      expect(dist).toBeLessThan(prevDist);
      prevDist = dist;
      current = next;
      steps++;
      if (steps > 300) throw new Error('слишком длинный путь');
    }
    // Река пересечена по мосту.
    expect(steps).toBeLessThan(300);
  });

  it('FlowField и A* не срезают углы препятствий', () => {
    const small = makePlainMap(3, 3);
    const blocked = new Set([tileIndex(small, 1, 0), tileIndex(small, 0, 1)]);
    // Из (0,0) в (1,1) можно только диагональю, но обе ортогональные клетки заняты.
    expect(findPath(small, { col: 0, row: 0 }, { col: 1, row: 1 }, blocked)).toBeUndefined();
    const field = new FlowField(small, [{ col: 1, row: 1 }], blocked);
    expect(field.distAt(0, 0)).toBe(Infinity);
    expect(field.nextStep(0, 0)).toBeUndefined();

    // С одним свободным ортогональным проходом путь идёт в обход, а не по диагонали.
    const singleBlocked = new Set([tileIndex(small, 1, 0)]);
    const path = findPath(small, { col: 0, row: 0 }, { col: 1, row: 1 }, singleBlocked);
    expect(path).toEqual([
      { col: 0, row: 0 },
      { col: 0, row: 1 },
      { col: 1, row: 1 },
    ]);
    const field2 = new FlowField(small, [{ col: 1, row: 1 }], singleBlocked);
    expect(field2.distAt(0, 0)).toBe(2);
  });

  it('стоимость диагонали — √2, ортогонального шага — 1', () => {
    const small = makePlainMap(2, 2);
    const field = new FlowField(small, [{ col: 1, row: 1 }]);
    expect(field.distAt(1, 1)).toBe(0);
    expect(field.distAt(0, 1)).toBe(1);
    expect(field.distAt(1, 0)).toBe(1);
    expect(field.distAt(0, 0)).toBeCloseTo(Math.SQRT2, 6);
  });

  it('перестройка поля после снятия стены открывает путь', () => {
    const room = makePlainMap(10, 10);
    const wall = new Set<number>();
    for (let row = 0; row < 10; row++) wall.add(tileIndex(room, 5, row));
    const target: TilePoint = { col: 9, row: 9 };
    const closed = new FlowField(room, [target], wall);
    expect(closed.isReachable(0, 0)).toBe(false);
    expect(findPath(room, { col: 0, row: 0 }, target, wall)).toBeUndefined();

    // Разрушена одна секция стены — поле перестраивается без неё.
    const opened = new Set(wall);
    opened.delete(tileIndex(room, 5, 5));
    const field = new FlowField(room, [target], opened);
    expect(field.isReachable(0, 0)).toBe(true);
    const path = findPath(room, { col: 0, row: 0 }, target, opened);
    expect(path).not.toBeUndefined();
    if (path) {
      expectValidPath(room, path, opened);
      expect(path.some((t) => t.col === 5 && t.row === 5)).toBe(true);
    }
  });

  it('FlowField принимает несколько целей и игнорирует недостижимые клетки цели', () => {
    const small = makePlainMap(5, 1);
    small.terrain[1] = TERRAIN.WATER;
    const field = new FlowField(small, [
      { col: 0, row: 0 },
      { col: 4, row: 0 },
    ]);
    expect(field.distAt(0, 0)).toBe(0);
    expect(field.distAt(4, 0)).toBe(0);
    expect(field.distAt(1, 0)).toBe(Infinity);
    expect(field.distAt(2, 0)).toBe(2);
    const singleTarget = new FlowField(small, [{ col: 0, row: 0 }]);
    expect(singleTarget.distAt(2, 0)).toBe(Infinity);
    const unreachableTarget = new FlowField(small, [{ col: 1, row: 0 }]);
    expect(unreachableTarget.distAt(0, 0)).toBe(Infinity);
  });

  it('поле и связность на боевой карте совпадают с эталоном по правилам canStep', () => {
    // Поле строится по маске проходимости, а не через canStep на каждого соседа:
    // эталон ниже — прямые релаксации Беллмана — Форда с canStep, без кучи и маски.
    const world = createWorld(map);
    const blocked = world.blockedTiles;
    const target = { col: 40, row: 40 };
    const reference = new Array<number>(map.cols * map.rows).fill(Infinity);
    reference[tileIndex(map, target.col, target.row)] = 0;
    for (let changed = true; changed; ) {
      changed = false;
      for (let row = 0; row < map.rows; row++) {
        for (let col = 0; col < map.cols; col++) {
          const from = reference[tileIndex(map, col, row)];
          if (from === Infinity) continue;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dc === 0 && dr === 0) continue;
              if (!canStep(map, blocked, col, row, dc, dr)) continue;
              const cost = from + (dc !== 0 && dr !== 0 ? Math.SQRT2 : 1);
              const index = tileIndex(map, col + dc, row + dr);
              if (cost < reference[index] - 1e-9) {
                reference[index] = cost;
                changed = true;
              }
            }
          }
        }
      }
    }

    const field = new FlowField(map, [target], blocked);
    const cache = new FlowFieldCache(map, 2);
    let reachable = 0;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        const expected = reference[tileIndex(map, col, row)];
        if (expected === Infinity) {
          expect(field.distAt(col, row), `клетка (${col},${row})`).toBe(Infinity);
        } else {
          expect(field.distAt(col, row), `клетка (${col},${row})`).toBeCloseTo(expected, 6);
          reachable++;
        }
        expect(cache.connected({ col, row }, target, blocked), `связность (${col},${row})`).toBe(expected !== Infinity);
      }
    }
    expect(reachable).toBeGreaterThan(1000);
  });
});

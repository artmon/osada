import { describe, expect, it } from 'vitest';
import { MAP_LAYOUT, TERRAIN, WORLD, type Rect, type TilePoint } from '../src/game/constants';
import { createMap, isWalkable, rectTiles, terrainAt, type GameMap } from '../src/game/map';

function mirrorRect(rect: Rect): Rect {
  return {
    col: WORLD.cols - (rect.col + rect.cols),
    row: WORLD.rows - (rect.row + rect.rows),
    cols: rect.cols,
    rows: rect.rows,
  };
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.col === b.col && a.row === b.row && a.cols === b.cols && a.rows === b.rows;
}

function rectContains(rect: Rect, col: number, row: number): boolean {
  return col >= rect.col && col < rect.col + rect.cols && row >= rect.row && row < rect.row + rect.rows;
}

function inAnyBridge(col: number, row: number): boolean {
  return MAP_LAYOUT.bridges.some((bridge) => rectContains(bridge, col, row));
}

function chebyshevToRect(a: Rect, b: Rect): number {
  // Минимальное расстояние Чебышева между клетками двух прямоугольников (0 — пересекаются/касаются).
  const dx = Math.max(0, Math.max(a.col - (b.col + b.cols - 1), b.col - (a.col + a.cols - 1)));
  const dy = Math.max(0, Math.max(a.row - (b.row + b.rows - 1), b.row - (a.row + a.rows - 1)));
  return Math.max(dx, dy);
}

function rectAroundPoint(point: TilePoint): Rect {
  return { col: point.col, row: point.row, cols: 1, rows: 1 };
}

describe('Карта (спека §4)', () => {
  const map: GameMap = createMap();

  it('имеет размер 120×80 и все четыре типа террейна', () => {
    expect(map.cols).toBe(120);
    expect(map.rows).toBe(80);
    expect(map.terrain).toHaveLength(120 * 80);
    const types = new Set(map.terrain);
    expect(types).toEqual(new Set([TERRAIN.PLAIN, TERRAIN.FOREST, TERRAIN.WATER, TERRAIN.BRIDGE]));
  });

  it('симметрична поворотом на 180° вокруг центра', () => {
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        const mirrored = terrainAt(map, WORLD.cols - 1 - col, WORLD.rows - 1 - row);
        expect(terrainAt(map, col, row), `клетка (${col},${row})`).toBe(mirrored);
      }
    }
  });

  it('река — колонки 58..61 на всю высоту, кроме двух мостов 4×5', () => {
    expect(MAP_LAYOUT.river).toEqual({ col: 58, cols: 4 });
    expect(MAP_LAYOUT.bridges).toHaveLength(2);
    const rows = MAP_LAYOUT.bridges.map((b) => `${b.row}..${b.row + b.rows - 1}`).sort();
    expect(rows).toEqual(['16..20', '59..63']);
    for (const bridge of MAP_LAYOUT.bridges) {
      expect(bridge.col).toBe(58);
      expect(bridge.cols).toBe(4);
      expect(bridge.rows).toBe(5);
      expect(sameRect(mirrorRect(bridge), MAP_LAYOUT.bridges[0]) || sameRect(mirrorRect(bridge), MAP_LAYOUT.bridges[1])).toBe(true);
    }
    for (let row = 0; row < map.rows; row++) {
      for (let col = 58; col <= 61; col++) {
        const expected = inAnyBridge(col, row) ? TERRAIN.BRIDGE : TERRAIN.WATER;
        expect(terrainAt(map, col, row), `(${col},${row})`).toBe(expected);
      }
    }
  });

  it('леса попарно симметричны, не перекрывают воду/базы/жилы и отстоят от них минимум на 2 клетки равнины', () => {
    expect(MAP_LAYOUT.forests).toHaveLength(12);
    for (const forest of MAP_LAYOUT.forests) {
      const mirror = mirrorRect(forest);
      expect(
        MAP_LAYOUT.forests.some((other) => sameRect(other, mirror)),
        `нет зеркала леса (${forest.col},${forest.row})`,
      ).toBe(true);
    }
    const baseRects = Object.values(MAP_LAYOUT.bases).flatMap((base) => [base.outer, base.castle, base.gate]);
    const veinRects = MAP_LAYOUT.veins.map(rectAroundPoint);
    const riverRect: Rect = { col: MAP_LAYOUT.river.col, row: 0, cols: MAP_LAYOUT.river.cols, rows: WORLD.rows };
    const obstacles = [riverRect, ...MAP_LAYOUT.bridges, ...baseRects, ...veinRects];
    for (const forest of MAP_LAYOUT.forests) {
      // 2 клетки равнины между лесом и препятствием ⇒ расстояние Чебышева ≥ 3.
      for (const obstacle of obstacles) {
        expect(chebyshevToRect(forest, obstacle), `лес (${forest.col},${forest.row}) близко к препятствию`).toBeGreaterThanOrEqual(3);
      }
      for (const tile of rectTiles(forest)) {
        expect(terrainAt(map, tile.col, tile.row), `лес (${tile.col},${tile.row})`).toBe(TERRAIN.FOREST);
      }
    }
  });

  it('6 жил: 3 пары, симметричны 180°, все в полосе x=40..80 и на равнине', () => {
    expect(MAP_LAYOUT.veins).toHaveLength(6);
    const keys = new Set<string>();
    for (const vein of MAP_LAYOUT.veins) {
      expect(vein.col).toBeGreaterThanOrEqual(40);
      expect(vein.col).toBeLessThanOrEqual(80);
      expect(vein.row).toBeGreaterThanOrEqual(0);
      expect(vein.row).toBeLessThan(WORLD.rows);
      const key = `${vein.col},${vein.row}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
      expect(
        MAP_LAYOUT.veins.some(
          (other) => other.col === WORLD.cols - 1 - vein.col && other.row === WORLD.rows - 1 - vein.row,
        ),
      ).toBe(true);
      expect(terrainAt(map, vein.col, vein.row), `жила (${vein.col},${vein.row})`).toBe(TERRAIN.PLAIN);
    }
  });

  it('базы симметричны, замок внутри стен, проход в стене со стороны центра, террейн под базами — равнина', () => {
    const { player, ai } = MAP_LAYOUT.bases;
    expect(sameRect(mirrorRect(player.outer), ai.outer)).toBe(true);
    expect(sameRect(mirrorRect(player.castle), ai.castle)).toBe(true);
    expect(sameRect(mirrorRect(player.gate), ai.gate)).toBe(true);
    for (const base of [player, ai]) {
      expect(base.outer.cols).toBe(6);
      expect(base.outer.rows).toBe(6);
      expect(base.castle.cols).toBe(4);
      expect(base.castle.rows).toBe(4);
      expect(base.gate.cols).toBe(2);
      expect(base.gate.rows).toBe(1);
      expect(base.castle.col > base.outer.col && base.castle.col + base.castle.cols < base.outer.col + base.outer.cols).toBe(true);
      expect(base.castle.row > base.outer.row && base.castle.row + base.castle.rows < base.outer.row + base.outer.rows).toBe(true);
      // Проход лежит на границе внешнего контура.
      const gateTiles = rectTiles(base.gate);
      for (const tile of gateTiles) {
        expect(rectContains(base.outer, tile.col, tile.row)).toBe(true);
        expect(tile.row === base.outer.row || tile.row === base.outer.row + base.outer.rows - 1).toBe(true);
      }
      for (const tile of rectTiles(base.outer)) {
        expect(terrainAt(map, tile.col, tile.row)).toBe(TERRAIN.PLAIN);
      }
    }
    // Проход игрока — в верхней стене (к центру), AI — в нижней.
    expect(player.gate.row).toBe(player.outer.row);
    expect(ai.gate.row).toBe(ai.outer.row + ai.outer.rows - 1);
  });

  it('проходимость: равнина и мост проходимы, лес и вода — нет, blocked перекрывает мост', () => {
    expect(isWalkable(map, 0, 0)).toBe(true);
    expect(isWalkable(map, 58, 18)).toBe(true);
    expect(isWalkable(map, 58, 30)).toBe(false);
    expect(isWalkable(map, 20, 12)).toBe(false);
    expect(isWalkable(map, -1, 0)).toBe(false);
    const blocked = new Set([18 * map.cols + 58]);
    expect(isWalkable(map, 58, 18, blocked)).toBe(false);
    expect(isWalkable(map, 58, 17, blocked)).toBe(true);
  });
});

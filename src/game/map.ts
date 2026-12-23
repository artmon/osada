import { abs, filled, floor, max } from 'platform';
import { MAP_LAYOUT, TERRAIN, WORLD, type Rect, type Terrain, type TilePoint } from './constants';

export { TERRAIN, type Terrain } from './constants';

export interface GameMap {
  cols: number;
  rows: number;
  terrain: Terrain[];
}

/** Создать карту по фиксированной раскладке из constants.ts (спека §4). */
export function createMap(layout = MAP_LAYOUT): GameMap {
  const cols = WORLD.cols;
  const rows = WORLD.rows;
  const terrain: Terrain[] = filled<Terrain>(cols * rows, TERRAIN.PLAIN);

  for (const forest of layout.forests) {
    fillRect(terrain, cols, rows, forest, TERRAIN.FOREST);
  }

  for (let row = 0; row < rows; row++) {
    for (let col = layout.river.col; col < layout.river.col + layout.river.cols; col++) {
      setTile(terrain, cols, rows, col, row, TERRAIN.WATER);
    }
  }

  for (const bridge of layout.bridges) {
    fillRect(terrain, cols, rows, bridge, TERRAIN.BRIDGE);
  }

  return { cols, rows, terrain };
}

function fillRect(terrain: Terrain[], cols: number, rows: number, rect: Rect, value: Terrain): void {
  for (let row = rect.row; row < rect.row + rect.rows; row++) {
    for (let col = rect.col; col < rect.col + rect.cols; col++) {
      setTile(terrain, cols, rows, col, row, value);
    }
  }
}

function setTile(terrain: Terrain[], cols: number, rows: number, col: number, row: number, value: Terrain): void {
  if (col < 0 || row < 0 || col >= cols || row >= rows) return;
  terrain[row * cols + col] = value;
}

export function inBounds(map: GameMap, col: number, row: number): boolean {
  return col >= 0 && row >= 0 && col < map.cols && row < map.rows;
}

export function tileIndex(map: GameMap, col: number, row: number): number {
  return row * map.cols + col;
}

export function tileOfIndex(map: GameMap, index: number): { col: number; row: number } {
  return { col: index % map.cols, row: floor(index / map.cols) };
}

/** Террейн клетки; вне карты — вода (непроходимо). */
export function terrainAt(map: GameMap, col: number, row: number): Terrain {
  if (!inBounds(map, col, row)) return TERRAIN.WATER;
  return map.terrain[row * map.cols + col];
}

/**
 * Проходима ли клетка: равнина и мост проходимы, лес и вода — нет.
 * blocked — динамические препятствия (стены, замок, башни) из мира.
 */
export function isWalkable(map: GameMap, col: number, row: number, blocked?: ReadonlySet<number>): boolean {
  if (!inBounds(map, col, row)) return false;
  const terrain = terrainAt(map, col, row);
  if (terrain !== TERRAIN.PLAIN && terrain !== TERRAIN.BRIDGE) return false;
  if (blocked && blocked.has(tileIndex(map, col, row))) return false;
  return true;
}

/**
 * Ближайшая проходимая клетка к (col, row): сама клетка, если проходима,
 * иначе поиск по расширяющимся квадратным кольцам (Чебышев). undefined — карта
 * полностью непроходима (не бывает на нашей карте).
 */
export function nearestWalkable(
  map: GameMap,
  col: number,
  row: number,
  blocked?: ReadonlySet<number>,
): TilePoint | undefined {
  if (isWalkable(map, col, row, blocked)) return { col, row };
  const maxRadius = max(map.cols, map.rows);
  for (let radius = 1; radius <= maxRadius; radius++) {
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        if (max(abs(dc), abs(dr)) !== radius) continue;
        const c = col + dc;
        const r = row + dr;
        if (isWalkable(map, c, r, blocked)) return { col: c, row: r };
      }
    }
  }
  return undefined;
}

/** Все клетки прямоугольника (для тестов раскладки). */
export function rectTiles(rect: Rect): Array<{ col: number; row: number }> {
  const tiles: Array<{ col: number; row: number }> = [];
  for (let row = rect.row; row < rect.row + rect.rows; row++) {
    for (let col = rect.col; col < rect.col + rect.cols; col++) {
      tiles.push({ col, row });
    }
  }
  return tiles;
}

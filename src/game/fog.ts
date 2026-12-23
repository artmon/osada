import { abs, ceil, fillAll, filled, floor, max, min } from 'platform';
import { BUILDINGS, FOG, TERRAIN, UNITS, WORLD } from './constants';
import { inBounds, terrainAt, tileIndex, type GameMap } from './map';
import type { Building, PlayerId, Unit } from './types';

const TILE = WORLD.tileSize;

/** Состояние клетки для игрока (спека §9): неизвестно → разведано → видимо. */
export const FOG_STATE = {
  Unknown: 0,
  Explored: 1,
  Visible: 2,
} as const;

/**
 * Что нужно туману от мира. `World` подходит целиком; клиент Roblox-версии собирает
 * такой же объект из реплицированных сущностей и считает туман той же функцией.
 */
export interface FogSource {
  map: GameMap;
  units: ReadonlyArray<Pick<Unit, 'owner' | 'type' | 'x' | 'y' | 'hp'>>;
  buildings: ReadonlyArray<Pick<Building, 'owner' | 'kind' | 'col' | 'row' | 'cols' | 'rows' | 'hp' | 'complete'>>;
  /** Клетки живых построек — блокируют обзор. */
  blockedTiles: ReadonlySet<number>;
}

export type FogState = (typeof FOG_STATE)[keyof typeof FOG_STATE];

/** Сетка тумана одного игрока: видимость сейчас + память о разведанных клетках. */
export interface FogGrid {
  owner: PlayerId;
  cols: number;
  rows: number;
  /** 1 — клетка видима прямо сейчас. */
  visible: number[];
  /** 1 — клетка когда-либо была видима (разведано). */
  explored: number[];
  /** Остаток до следующего пересчёта, сек. */
  timer: number;
  /** Растёт при каждом пересчёте — для кэша слоя отрисовки. */
  revision: number;
}

export function createFogGrid(map: GameMap, owner: PlayerId = 'player'): FogGrid {
  const size = map.cols * map.rows;
  return {
    owner,
    cols: map.cols,
    rows: map.rows,
    visible: filled(size, 0),
    explored: filled(size, 0),
    timer: 0,
    revision: 0,
  };
}

/** Состояние клетки (вне карты — «неизвестно»). */
export function fogStateAt(grid: FogGrid, col: number, row: number): FogState {
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return FOG_STATE.Unknown;
  const idx = row * grid.cols + col;
  if (grid.visible[idx] === 1) return FOG_STATE.Visible;
  if (grid.explored[idx] === 1) return FOG_STATE.Explored;
  return FOG_STATE.Unknown;
}

export function isCellVisible(grid: FogGrid, col: number, row: number): boolean {
  return fogStateAt(grid, col, row) === FOG_STATE.Visible;
}

export function isCellExplored(grid: FogGrid, col: number, row: number): boolean {
  return fogStateAt(grid, col, row) !== FOG_STATE.Unknown;
}

/** Свои юниты видны всегда; вражеские — только если их клетка сейчас видима. */
export function isUnitVisibleTo(grid: FogGrid, unit: Unit): boolean {
  if (unit.owner === grid.owner) return true;
  const col = floor(unit.x / TILE);
  const row = floor(unit.y / TILE);
  return isCellVisible(grid, col, row);
}

/** Свои постройки видны всегда; вражеские — если хотя бы одна клетка контура разведана. */
export function isBuildingVisibleTo(grid: FogGrid, building: Building): boolean {
  if (building.owner === grid.owner) return true;
  for (let row = building.row; row < building.row + building.rows; row++) {
    for (let col = building.col; col < building.col + building.cols; col++) {
      if (isCellExplored(grid, col, row)) return true;
    }
  }
  return false;
}

/** Блокирует ли клетка обзор: лес и живые постройки (стены/замок/башни); вода — нет. */
function blocksSight(world: FogSource, col: number, row: number, ignored: ReadonlySet<number> | undefined): boolean {
  const idx = tileIndex(world.map, col, row);
  if (ignored && ignored.has(idx)) return false;
  if (terrainAt(world.map, col, row) === TERRAIN.FOREST) return true;
  return world.blockedTiles.has(idx);
}

/**
 * Прямая видимость между клетками по Бресенхему: промежуточные клетки не должны
 * блокировать обзор. Сама цель видима, даже если это лес или стена.
 */
function lineOfSight(
  world: FogSource,
  c0: number,
  r0: number,
  c1: number,
  r1: number,
  ignored: ReadonlySet<number> | undefined,
): boolean {
  if (c0 === c1 && r0 === r1) return true;
  let col = c0;
  let row = r0;
  const dx = abs(c1 - c0);
  const dy = abs(r1 - r0);
  const sx = c0 < c1 ? 1 : -1;
  const sy = r0 < r1 ? 1 : -1;
  let err = dx - dy;
  while (col !== c1 || row !== r1) {
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      col += sx;
    }
    if (e2 < dx) {
      err += dx;
      row += sy;
    }
    if (col === c1 && row === r1) return true;
    if (blocksSight(world, col, row, ignored)) return false;
  }
  return true;
}

function revealFrom(
  world: FogSource,
  grid: FogGrid,
  srcCol: number,
  srcRow: number,
  radiusTiles: number,
  ignored: ReadonlySet<number> | undefined,
): void {
  if (radiusTiles <= 0) return;
  const map = world.map;
  const r = ceil(radiusTiles);
  const r2 = radiusTiles * radiusTiles + 1e-9;
  const rowStart = max(0, srcRow - r);
  const rowEnd = min(map.rows - 1, srcRow + r);
  const colStart = max(0, srcCol - r);
  const colEnd = min(map.cols - 1, srcCol + r);
  for (let row = rowStart; row <= rowEnd; row++) {
    const dr = row - srcRow;
    for (let col = colStart; col <= colEnd; col++) {
      const dc = col - srcCol;
      if (dc * dc + dr * dr > r2) continue;
      const idx = row * map.cols + col;
      if (grid.visible[idx] === 1) continue;
      if (!lineOfSight(world, srcCol, srcRow, col, row, ignored)) continue;
      grid.visible[idx] = 1;
      grid.explored[idx] = 1;
    }
  }
}

function buildingFootprint(building: Pick<Building, 'col' | 'row' | 'cols' | 'rows'>, map: GameMap): Set<number> {
  const cells = new Set<number>();
  for (let row = building.row; row < building.row + building.rows; row++) {
    for (let col = building.col; col < building.col + building.cols; col++) {
      cells.add(tileIndex(map, col, row));
    }
  }
  return cells;
}

/**
 * Полный пересчёт видимости (спека §9): свои юниты (радиус обзора типа), замок 8,
 * башня 9; лес и стены/постройки блокируют обзор; видимое запоминается в explored.
 */
export function recomputeFog(world: FogSource, grid: FogGrid): void {
  fillAll(grid.visible, 0);

  for (const unit of world.units) {
    if (unit.owner !== grid.owner || unit.hp <= 0) continue;
    const col = floor(unit.x / TILE);
    const row = floor(unit.y / TILE);
    if (!inBounds(world.map, col, row)) continue;
    revealFrom(world, grid, col, row, UNITS[unit.type].visionTiles, undefined);
  }

  for (const building of world.buildings) {
    if (building.owner !== grid.owner || building.hp <= 0) continue;
    if (building.complete === false) continue;
    let radius = 0;
    if (building.kind === 'castle') radius = FOG.castleVisionTiles;
    else if (building.kind === 'tower') radius = FOG.towerVisionTiles;
    else radius = BUILDINGS[building.kind].visionTiles ?? 0;
    if (radius <= 0) continue;
    const centerCol = building.col + floor(building.cols / 2);
    const centerRow = building.row + floor(building.rows / 2);
    revealFrom(
      world,
      grid,
      centerCol,
      centerRow,
      radius,
      buildingFootprint(building, world.map),
    );
  }

  grid.revision++;
}

/**
 * Тик тумана: пересчёт не чаще 5 раз/сек (спека §9), независимо от шага симуляции.
 */
export function updateFog(world: FogSource, grid: FogGrid, dt: number): void {
  grid.timer -= dt;
  if (grid.timer > 1e-9) return;
  grid.timer = max(grid.timer, -FOG.updateIntervalSec) + FOG.updateIntervalSec;
  recomputeFog(world, grid);
}

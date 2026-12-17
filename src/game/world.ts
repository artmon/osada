import { BUILDINGS, MAP_LAYOUT, PATHFINDING, UNITS, WORLD, type Rect } from './constants';
import { nearestWalkable, tileIndex, type GameMap } from './map';
import { FlowFieldCache } from './pathfinding';
import type { Building, BuildingKind, Command, PlayerId, Unit, UnitType, Vein } from './types';
import { updateUnits } from './units';

interface BaseLayout {
  outer: Rect;
  castle: Rect;
  gate: Rect;
  towers: ReadonlyArray<{ col: number; row: number }>;
}

export interface World {
  map: GameMap;
  units: Unit[];
  buildings: Building[];
  veins: Vein[];
  /** Непроходимые клетки от целых построек (для pathfinding). */
  blockedTiles: Set<number>;
  fieldCache: FlowFieldCache;
  timeSec: number;
  nextId: number;
}

export function createWorld(map: GameMap): World {
  const world: World = {
    map,
    units: [],
    buildings: [],
    veins: [],
    blockedTiles: new Set<number>(),
    fieldCache: new FlowFieldCache(map, PATHFINDING.flowFieldCacheSize),
    timeSec: 0,
    nextId: 1,
  };

  addBase(world, 'player', MAP_LAYOUT.bases.player);
  addBase(world, 'ai', MAP_LAYOUT.bases.ai);

  for (const vein of MAP_LAYOUT.veins) {
    world.veins.push({ id: world.nextId++, col: vein.col, row: vein.row });
  }

  return world;
}

function inRect(rect: Rect, col: number, row: number): boolean {
  return col >= rect.col && col < rect.col + rect.cols && row >= rect.row && row < rect.row + rect.rows;
}

function addBuilding(
  world: World,
  owner: PlayerId,
  kind: BuildingKind,
  col: number,
  row: number,
  cols: number,
  rows: number,
): void {
  const stats = BUILDINGS[kind];
  const building: Building = {
    id: world.nextId++,
    owner,
    kind,
    col,
    row,
    cols,
    rows,
    hp: stats.hp,
    maxHp: stats.hp,
  };
  world.buildings.push(building);
  for (let r = row; r < row + rows; r++) {
    for (let c = col; c < col + cols; c++) {
      world.blockedTiles.add(tileIndex(world.map, c, r));
    }
  }
}

function addBase(world: World, owner: PlayerId, base: BaseLayout): void {
  addBuilding(
    world,
    owner,
    'castle',
    base.castle.col,
    base.castle.row,
    BUILDINGS.castle.cols,
    BUILDINGS.castle.rows,
  );

  for (const tower of base.towers) {
    addBuilding(world, owner, 'tower', tower.col, tower.row, BUILDINGS.tower.cols, BUILDINGS.tower.rows);
  }

  const outer = base.outer;
  for (let row = outer.row; row < outer.row + outer.rows; row++) {
    for (let col = outer.col; col < outer.col + outer.cols; col++) {
      const onPerimeter =
        row === outer.row || row === outer.row + outer.rows - 1 || col === outer.col || col === outer.col + outer.cols - 1;
      if (!onPerimeter) continue;
      if (inRect(base.gate, col, row)) continue;
      if (base.towers.some((tower) => tower.col === col && tower.row === row)) continue;
      addBuilding(world, owner, 'wall', col, row, BUILDINGS.wall.cols, BUILDINGS.wall.rows);
    }
  }
}

/** Создать юнита в центре клетки (col, row). */
export function spawnUnit(world: World, owner: PlayerId, type: UnitType, col: number, row: number): Unit {
  const stats = UNITS[type];
  const unit: Unit = {
    id: world.nextId++,
    owner,
    type,
    x: (col + 0.5) * WORLD.tileSize,
    y: (row + 0.5) * WORLD.tileSize,
    hp: stats.hp,
    maxHp: stats.hp,
    destination: null,
  };
  world.units.push(unit);
  return unit;
}

/**
 * Отладочный спавн этапа 2: по одному юниту каждого типа у прохода каждой базы
 * (симметрично 180°). В этапе 3 его заменит очередь производства.
 */
export function spawnDebugUnits(world: World): void {
  const playerSlots: ReadonlyArray<{ type: UnitType; col: number; row: number }> = [
    { type: 'infantry', col: 10, row: 63 },
    { type: 'archer', col: 11, row: 63 },
    { type: 'cavalry', col: 10, row: 62 },
    { type: 'siege', col: 11, row: 62 },
  ];
  for (const slot of playerSlots) {
    spawnUnit(world, 'player', slot.type, slot.col, slot.row);
    spawnUnit(world, 'ai', slot.type, WORLD.cols - 1 - slot.col, WORLD.rows - 1 - slot.row);
  }
}

export function buildingAtTile(world: World, col: number, row: number): Building | undefined {
  for (const building of world.buildings) {
    if (col >= building.col && col < building.col + building.cols && row >= building.row && row < building.row + building.rows) {
      return building;
    }
  }
  return undefined;
}

export function veinAtTile(world: World, col: number, row: number): Vein | undefined {
  for (const vein of world.veins) {
    if (vein.col === col && vein.row === row) return vein;
  }
  return undefined;
}

function findUnit(world: World, id: number): Unit | undefined {
  for (const unit of world.units) {
    if (unit.id === id) return unit;
  }
  return undefined;
}

/** Применить приказ на тике симуляции: валидация владельца и цели. */
export function applyCommand(world: World, command: Command): void {
  if (command.type === 'stop') {
    for (const id of command.unitIds) {
      const unit = findUnit(world, id);
      if (unit && unit.owner === command.player) unit.destination = null;
    }
    return;
  }

  if (command.unitIds.length === 0) return;
  if (command.col < 0 || command.row < 0 || command.col >= world.map.cols || command.row >= world.map.rows) return;
  if (veinAtTile(world, command.col, command.row)) return;

  const target = nearestWalkable(world.map, command.col, command.row, world.blockedTiles);
  if (!target) return;
  for (const id of command.unitIds) {
    const unit = findUnit(world, id);
    if (!unit || unit.owner !== command.player) continue;
    unit.destination = { col: target.col, row: target.row };
  }
}

export function updateWorld(world: World, dt: number): void {
  updateUnits(world, dt);
  world.timeSec += dt;
}

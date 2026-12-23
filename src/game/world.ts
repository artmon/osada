import { hypot, len, max, min, removeAt } from 'platform';
import { entityHp, entityOwner, findEntity, resetCombatOrders, updateCombat } from './combat';
import {
  createEmptyQueue,
  demolishBuilding,
  handleBuildCommand,
  handleResumeBuildCommand,
  updateConstruction,
} from './construction';
import { AUDIO, BUILDINGS, ECONOMY, MAP_LAYOUT, PATHFINDING, WORLD, type Rect } from './constants';
import { recomputeControl, updateEconomy } from './economy';
import { nearestWalkable, tileIndex, type GameMap } from './map';
import { FlowFieldCache } from './pathfinding';
import { cancelRecruit, queueRecruit, updateProduction } from './production';
import { checkTimeLimit, surrender } from './simulation';
import type {
  Building,
  BuildingKind,
  Command,
  DeathFade,
  MatchStats,
  Outcome,
  Winner,
  PlayerId,
  ProductionQueue,
  SimEvent,
  Unit,
  Vein,
} from './types';
import { updateUnits } from './units';

export { spawnUnit } from './units';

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
  gold: Record<PlayerId, number>;
  incomePerSec: Record<PlayerId, number>;
  queues: Record<PlayerId, ProductionQueue>;
  controlTimer: number;
  outcome: Outcome;
  /** Время партии в момент завершения (сек), undefined пока игра идёт. */
  outcomeAtSec: number | undefined;
  /** Победитель или ничья; `outcome` — он же от лица стороны `'player'`. */
  winner: Winner | undefined;
  /** Лимит партии в секундах (PvP); без лимита — `undefined`. */
  limitSec: number | undefined;
  /** Статистика каждой стороны для экрана исхода. */
  stats: Record<PlayerId, MatchStats>;
  /** Затухание погибших сущностей (только для отрисовки). */
  fades: DeathFade[];
  /** События последнего шага симуляции (для звука); очищаются в начале updateWorld. */
  events: SimEvent[];
}

export function createWorld(map: GameMap, limitSec?: number): World {
  const world: World = {
    map,
    units: [],
    buildings: [],
    veins: [],
    blockedTiles: new Set<number>(),
    fieldCache: new FlowFieldCache(map, PATHFINDING.flowFieldCacheSize),
    timeSec: 0,
    nextId: 1,
    gold: { player: ECONOMY.startingGold, ai: ECONOMY.startingGold },
    incomePerSec: { player: 0, ai: 0 },
    queues: { player: createEmptyQueue(), ai: createEmptyQueue() },
    controlTimer: ECONOMY.controlIntervalSec,
    outcome: 'playing',
    outcomeAtSec: undefined,
    winner: undefined,
    limitSec,
    stats: {
      player: { produced: 0, lost: 0, goldSpent: 0 },
      ai: { produced: 0, lost: 0, goldSpent: 0 },
    },
    fades: [],
    events: [],
  };

  addBase(world, 'player', MAP_LAYOUT.bases.player);
  addBase(world, 'ai', MAP_LAYOUT.bases.ai);

  for (const vein of MAP_LAYOUT.veins) {
    world.veins.push({ id: world.nextId++, col: vein.col, row: vein.row, controller: undefined });
  }

  recomputeControl(world);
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

function isAlive(unit: Unit): boolean {
  return unit.hp > 0;
}

/** Применить приказ на тике симуляции: валидация владельца и цели. */
export function applyCommand(world: World, command: Command): void {
  if (command.type === 'surrender') {
    surrender(world, command.player);
    return;
  }
  if (world.outcome !== 'playing') return;

  if (command.type === 'build') {
    handleBuildCommand(world, command);
    return;
  }

  if (command.type === 'resumeBuild') {
    handleResumeBuildCommand(world, command);
    return;
  }

  if (command.type === 'demolish') {
    demolishBuilding(world, command.player, command.buildingId);
    return;
  }

  if (command.type === 'stop') {
    for (const id of command.unitIds) {
      const unit = findUnit(world, id);
      if (!unit || unit.owner !== command.player || !isAlive(unit)) continue;
      unit.destination = undefined;
      resetCombatOrders(unit);
      unit.buildTargetId = undefined;
    }
    return;
  }

  if (command.type === 'recruit') {
    queueRecruit(world, command.player, command.unitType, command.buildingId);
    return;
  }

  if (command.type === 'cancelRecruit') {
    cancelRecruit(world, command.player, command.slotIndex, command.buildingId);
    return;
  }

  if (command.type === 'attackTarget') {
    const target = findEntity(world, command.targetId);
    if (!target || entityOwner(target) === command.player || entityHp(target) <= 0) return;
    for (const id of command.unitIds) {
      const unit = findUnit(world, id);
      if (!unit || unit.owner !== command.player || !isAlive(unit)) continue;
      // Строитель не выполняет боевые приказы и не теряет назначенную стройку.
      if (unit.type === 'builder') continue;
      unit.destination = undefined;
      resetCombatOrders(unit);
      unit.attackTargetId = command.targetId;
    }
    return;
  }

  if (len(command.unitIds) === 0) return;
  if (command.col < 0 || command.row < 0 || command.col >= world.map.cols || command.row >= world.map.rows) return;
  if (veinAtTile(world, command.col, command.row)) return;

  const target = nearestWalkable(world.map, command.col, command.row, world.blockedTiles);
  if (!target) return;
  for (const id of command.unitIds) {
    const unit = findUnit(world, id);
    if (!unit || unit.owner !== command.player || !isAlive(unit)) continue;
    unit.destination = { col: target.col, row: target.row };
    resetCombatOrders(unit);
    unit.buildTargetId = undefined;
    if (command.type === 'attackMove' && unit.type !== 'builder') {
      unit.attackMove = true;
      unit.attackMoveDestination = { col: target.col, row: target.row };
    }
  }
}

function decayFades(world: World, dt: number): void {
  for (let i = len(world.fades) - 1; i >= 0; i--) {
    world.fades[i].ttl -= dt;
    if (world.fades[i].ttl <= 0) removeAt(world.fades, i);
  }
}

export function updateWorld(world: World, dt: number): void {
  decayFades(world, dt);
  if (world.outcome !== 'playing') return;
  updateUnits(world, dt);
  updateCombat(world, dt);
  if (world.outcome !== 'playing') return;
  updateConstruction(world, dt);
  updateEconomy(world, dt);
  updateProduction(world, dt);
  for (const unit of world.units) {
    unit.attackFlashTtl = max(0, unit.attackFlashTtl - dt);
  }
  for (const building of world.buildings) {
    if (building.shotTtl !== undefined && building.shotTtl > 0) {
      building.shotTtl = max(0, building.shotTtl - dt);
    }
  }
  emitAlertIfThreatened(world);
  world.timeSec += dt;
  checkTimeLimit(world);
}

/** Тревога «враг у базы»: любой вражеский юнит в радиусе тревоги от замка стороны. */
function emitAlertIfThreatened(world: World): void {
  const radiusPx = AUDIO.alertRadiusTiles * WORLD.tileSize;
  for (const building of world.buildings) {
    if (building.kind !== 'castle' || building.hp <= 0) continue;
    const left = building.col * WORLD.tileSize;
    const top = building.row * WORLD.tileSize;
    const right = left + building.cols * WORLD.tileSize;
    const bottom = top + building.rows * WORLD.tileSize;
    for (const unit of world.units) {
      if (unit.owner === building.owner || unit.hp <= 0) continue;
      const nx = max(left, min(unit.x, right));
      const ny = max(top, min(unit.y, bottom));
      if (hypot(unit.x - nx, unit.y - ny) <= radiusPx) {
        world.events.push({ type: 'alert', owner: building.owner });
        break;
      }
    }
  }
}

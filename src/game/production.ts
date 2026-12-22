import { BUILDINGS, ECONOMY, PRODUCTION, UNITS, UNIT_ORDER, WORLD } from './constants';
import {
  findSpawnCellAround,
  gateCells,
  isBuildingComplete,
  isProductionBuildingKind,
} from './construction';
import { PLAYERS } from './economy';
import type { Building, PlayerId, ProductionQueue, UnitType } from './types';
import { spawnUnit } from './units';
import type { World } from './world';

function countArmy(world: World, owner: PlayerId): number {
  let count = 0;
  for (const unit of world.units) {
    if (unit.owner === owner && unit.hp > 0) count++;
  }
  return count;
}

/** Клетки прохода у замка игрока (2 клетки, спека §5); реэкспорт из construction. */
export { gateCells };

/** Свободная клетка прохода (без юнита в ней), иначе первая клетка прохода. */
function pickGateCell(world: World, owner: PlayerId): { col: number; row: number } {
  const cells = gateCells(owner);
  for (const cell of cells) {
    let occupied = false;
    for (const unit of world.units) {
      if (Math.floor(unit.x / WORLD.tileSize) === cell.col && Math.floor(unit.y / WORLD.tileSize) === cell.row) {
        occupied = true;
        break;
      }
    }
    if (!occupied) return cell;
  }
  return cells[0];
}

/** Найти производственное здание (без buildingId — свой живой замок). */
export function resolveProductionBuilding(
  world: World,
  owner: PlayerId,
  buildingId?: number | null,
): Building | null {
  if (buildingId === undefined || buildingId === null) {
    for (const building of world.buildings) {
      if (building.owner === owner && building.kind === 'castle' && building.hp > 0) return building;
    }
    return null;
  }
  for (const building of world.buildings) {
    if (
      building.id === buildingId &&
      building.owner === owner &&
      building.hp > 0 &&
      isProductionBuildingKind(building.kind)
    ) {
      return building;
    }
  }
  return null;
}

/** Очередь найма здания (у замка — общая мировая очередь игрока). */
export function productionQueueOf(
  world: World,
  owner: PlayerId,
  buildingId?: number | null,
): ProductionQueue | null {
  const building = resolveProductionBuilding(world, owner, buildingId);
  if (!building) return null;
  if (building.kind === 'castle') return world.queues[owner];
  return building.queue ?? null;
}

/** Производит ли здание этот тип юнита (замок — все, включая строителя). */
export function producesUnit(kind: Building['kind'], unitType: UnitType): boolean {
  if (kind === 'castle') return UNIT_ORDER.includes(unitType);
  if (!isProductionBuildingKind(kind)) return false;
  const produces = BUILDINGS[kind].produces;
  return produces ? produces.includes(unitType) : false;
}

/** Можно ли сейчас поставить этот заказ в очередь здания/замка. */
export function canQueueRecruit(
  world: World,
  owner: PlayerId,
  unitType: UnitType,
  buildingId?: number | null,
): boolean {
  const building = resolveProductionBuilding(world, owner, buildingId);
  if (!building || !isBuildingComplete(building)) return false;
  if (!producesUnit(building.kind, unitType)) return false;
  const queue = productionQueueOf(world, owner, building.id);
  if (!queue || queue.orders.length >= PRODUCTION.queueSize) return false;
  return world.gold[owner] >= UNITS[unitType].cost;
}

/** Поставить заказ в очередь найма (стоимость списывается сразу). */
export function queueRecruit(
  world: World,
  owner: PlayerId,
  unitType: UnitType,
  buildingId?: number | null,
): boolean {
  if (!canQueueRecruit(world, owner, unitType, buildingId)) return false;
  const building = resolveProductionBuilding(world, owner, buildingId);
  if (!building) return false;
  const queue = productionQueueOf(world, owner, building.id);
  if (!queue) return false;
  const cost = UNITS[unitType].cost;
  world.gold[owner] -= cost;
  if (owner === 'player') world.stats.goldSpent += cost;
  queue.orders.push(unitType);
  return true;
}

/** Отменить заказ в очереди (не текущий в производстве) с возвратом 100% стоимости. */
export function cancelRecruit(
  world: World,
  owner: PlayerId,
  slotIndex: number,
  buildingId?: number | null,
): boolean {
  const building = resolveProductionBuilding(world, owner, buildingId);
  if (!building) return false;
  const queue = productionQueueOf(world, owner, building.id);
  if (!queue) return false;
  if (slotIndex <= 0 || slotIndex >= queue.orders.length) return false;
  const [unitType] = queue.orders.splice(slotIndex, 1);
  const cost = UNITS[unitType].cost;
  world.gold[owner] += cost;
  if (owner === 'player') world.stats.goldSpent = Math.max(0, world.stats.goldSpent - cost);
  return true;
}

function processQueue(
  world: World,
  owner: PlayerId,
  building: Building,
  queue: ProductionQueue,
  dt: number,
  fromCastle: boolean,
): void {
  if (queue.orders.length === 0) {
    queue.progressSec = 0;
    queue.waitingForSlot = false;
    return;
  }

  const unitType = queue.orders[0];
  const buildTime = UNITS[unitType].buildTimeSec;
  if (queue.progressSec < buildTime) {
    queue.progressSec = Math.min(buildTime, queue.progressSec + dt);
  }
  if (queue.progressSec < buildTime) return;

  if (countArmy(world, owner) >= ECONOMY.armyLimit) {
    queue.waitingForSlot = true;
    return;
  }

  const cell = fromCastle ? pickGateCell(world, owner) : findSpawnCellAround(world, building);
  if (!cell) {
    queue.waitingForSlot = true;
    return;
  }
  spawnUnit(world, owner, unitType, cell.col, cell.row);
  world.events.push({ type: 'unitReady', owner });
  if (owner === 'player') world.stats.produced++;
  queue.orders.shift();
  queue.progressSec = 0;
  queue.waitingForSlot = false;
}

/**
 * Тик производства (спека §6): замок и все достроенные новые производственные
 * здания ведут независимые очереди до 5 заказов; готовый юнит выходит у замка
 * на проходе, у нового здания — на свободной клетке кольца вокруг него.
 */
export function updateProduction(world: World, dt: number): void {
  for (const owner of PLAYERS) {
    const castle = resolveProductionBuilding(world, owner);
    if (castle) processQueue(world, owner, castle, world.queues[owner], dt, true);

    for (const building of world.buildings) {
      if (building.owner !== owner) continue;
      if (building.kind === 'castle' || !isProductionBuildingKind(building.kind)) continue;
      if (building.hp <= 0 || !isBuildingComplete(building) || !building.queue) continue;
      processQueue(world, owner, building, building.queue, dt, false);
    }
  }
}

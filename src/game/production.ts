import { ECONOMY, MAP_LAYOUT, PRODUCTION, UNITS, WORLD } from './constants';
import { hasCastle, PLAYERS } from './economy';
import type { PlayerId, ProductionQueue, UnitType } from './types';
import { spawnUnit } from './units';
import type { World } from './world';

function countArmy(world: World, owner: PlayerId): number {
  let count = 0;
  for (const unit of world.units) {
    if (unit.owner === owner && unit.hp > 0) count++;
  }
  return count;
}

/** Клетки прохода у замка игрока (2 клетки, спека §5). */
export function gateCells(owner: PlayerId): ReadonlyArray<{ col: number; row: number }> {
  const base = owner === 'player' ? MAP_LAYOUT.bases.player : MAP_LAYOUT.bases.ai;
  const cells: Array<{ col: number; row: number }> = [];
  for (let c = base.gate.col; c < base.gate.col + base.gate.cols; c++) {
    for (let r = base.gate.row; r < base.gate.row + base.gate.rows; r++) {
      cells.push({ col: c, row: r });
    }
  }
  return cells;
}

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

/** Можно ли сейчас поставить этот заказ (замок жив, очередь не полна, хватает золота). */
export function canQueueRecruit(world: World, owner: PlayerId, unitType: UnitType): boolean {
  if (!hasCastle(world, owner)) return false;
  if (world.queues[owner].orders.length >= PRODUCTION.queueSize) return false;
  return world.gold[owner] >= UNITS[unitType].cost;
}

/** Поставить заказ в очередь найма (стоимость списывается сразу). */
export function queueRecruit(world: World, owner: PlayerId, unitType: UnitType): boolean {
  if (!canQueueRecruit(world, owner, unitType)) return false;
  const cost = UNITS[unitType].cost;
  world.gold[owner] -= cost;
  if (owner === 'player') world.stats.goldSpent += cost;
  world.queues[owner].orders.push(unitType);
  return true;
}

/** Отменить заказ в очереди (не текущий в производстве) с возвратом 100% стоимости. */
export function cancelRecruit(world: World, owner: PlayerId, slotIndex: number): boolean {
  const queue = world.queues[owner];
  if (slotIndex <= 0 || slotIndex >= queue.orders.length) return false;
  const [unitType] = queue.orders.splice(slotIndex, 1);
  const cost = UNITS[unitType].cost;
  world.gold[owner] += cost;
  if (owner === 'player') world.stats.goldSpent = Math.max(0, world.stats.goldSpent - cost);
  return true;
}

/**
 * Тик производства (спека §6): последовательная очередь до 5 заказов,
 * текущий заказ (индекс 0) копит прогресс; готовый юнит выходит на свободной
 * клетке прохода у замка. Если лимит армии 60 достигнут — очередь ждёт
 * освобождения слота (стоимость уже списана).
 */
export function updateProduction(world: World, dt: number): void {
  for (const owner of PLAYERS) {
    const queue = world.queues[owner];
    if (queue.orders.length === 0) {
      queue.progressSec = 0;
      queue.waitingForSlot = false;
      continue;
    }
    if (!hasCastle(world, owner)) continue;

    const unitType = queue.orders[0];
    const buildTime = UNITS[unitType].buildTimeSec;
    if (queue.progressSec < buildTime) {
      queue.progressSec = Math.min(buildTime, queue.progressSec + dt);
    }
    if (queue.progressSec < buildTime) continue;

    if (countArmy(world, owner) >= ECONOMY.armyLimit) {
      queue.waitingForSlot = true;
      continue;
    }
    const cell = pickGateCell(world, owner);
    spawnUnit(world, owner, unitType, cell.col, cell.row);
    world.events.push({ type: 'unitReady', owner });
    if (owner === 'player') world.stats.produced++;
    queue.orders.shift();
    queue.progressSec = 0;
    queue.waitingForSlot = false;
  }
}

export function createQueue(): ProductionQueue {
  return { orders: [], progressSec: 0, waitingForSlot: false };
}

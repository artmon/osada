import { abs, floor, hypot, INF, len, min, sqrt } from 'platform';
import { COMBAT, PATHFINDING, UNIT_MOVEMENT, UNITS, WORLD } from './constants';
import { isWalkable, nearestWalkable, tileIndex } from './map';
import { canStep, findPath } from './pathfinding';
import type { PlayerId, TilePoint, Unit, UnitType } from './types';
import type { World } from './world';

/** Создать юнита в центре клетки (col, row). */
export function spawnUnit(world: World, owner: PlayerId, unitType: UnitType, col: number, row: number): Unit {
  const stats = UNITS[unitType];
  const unit: Unit = {
    id: world.nextId++,
    owner,
    type: unitType,
    x: (col + 0.5) * WORLD.tileSize,
    y: (row + 0.5) * WORLD.tileSize,
    hp: stats.hp,
    maxHp: stats.hp,
    destination: undefined,
    attackTargetId: undefined,
    attackMove: false,
    attackMoveDestination: undefined,
    autoTargetId: undefined,
    idleAnchor: undefined,
    attackFlashTtl: 0,
    attackFlashX: 0,
    attackFlashY: 0,
    usePath: false,
    path: undefined,
    pathIndex: 0,
    pathGoal: undefined,
    buildTargetId: undefined,
    settleBestTiles: INF,
    settleTimerSec: 0,
  };
  world.units.push(unit);
  return unit;
}

/**
 * Шаг движения и мягкого расталкивания юнитов (спека §7, §15).
 * Группы идут по общему flow field к цели приказа, одиночки и мелкие группы — по A*;
 * юниты не блокируют друг друга в поиске пути, расталкивание не выталкивает их в непроходимые клетки.
 */
export function updateUnits(world: World, dt: number): void {
  moveUnits(world, dt);
  applySeparation(world);
}

/** Сбросить индивидуальный маршрут (при новом приказе, стопе или гибели цели). */
export function clearUnitPath(unit: Unit): void {
  unit.usePath = false;
  unit.path = undefined;
  unit.pathIndex = 0;
  unit.pathGoal = undefined;
  resetSettle(unit);
}

/** Начать отсчёт прибытия в толпе заново (новый приказ, погоня или перенос цели). */
function resetSettle(unit: Unit): void {
  unit.settleBestTiles = INF;
  unit.settleTimerSec = 0;
}

/**
 * После изменения построек: маршруты через занятые клетки сбрасываются (юнит построит
 * новый), а цели приказов, на которых теперь стоит здание, переносятся на ближайшую
 * проходимую клетку. Маршруты, которых стройка не задела, остаются.
 */
export function revalidateUnitRoutes(world: World): void {
  const retarget = (point: TilePoint): TilePoint | undefined =>
    isWalkable(world.map, point.col, point.row, world.blockedTiles)
      ? point
      : nearestWalkable(world.map, point.col, point.row, world.blockedTiles);
  for (const unit of world.units) {
    if (unit.path?.some((cell) => !isWalkable(world.map, cell.col, cell.row, world.blockedTiles))) {
      unit.path = undefined;
      unit.pathIndex = 0;
      unit.pathGoal = undefined;
    }
    if (unit.destination) {
      const destination = retarget(unit.destination);
      if (destination !== unit.destination) resetSettle(unit);
      unit.destination = destination;
    }
    if (unit.attackMoveDestination) unit.attackMoveDestination = retarget(unit.attackMoveDestination);
  }
}

/** Число юнитов, идущих к каждой клетке по приказу (преследователи идут по A* и не в счёт). */
function countGroups(world: World): Map<number, number> {
  const groups = new Map<number, number>();
  for (const unit of world.units) {
    if (!unit.destination || unit.usePath) continue;
    const key = tileIndex(world.map, unit.destination.col, unit.destination.row);
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return groups;
}

function moveUnits(world: World, dt: number): void {
  const groups = countGroups(world);
  let fields = 0;
  for (const [, size] of groups) if (size >= PATHFINDING.flowFieldMinGroup) fields++;
  world.fieldCache.reserve(fields);

  for (const unit of world.units) {
    const destination = unit.destination;
    if (!destination) {
      if (unit.usePath || unit.path !== undefined) clearUnitPath(unit);
      continue;
    }
    if (unit.usePath || followsOwnPath(unit, destination)) {
      moveUnitAlongPath(world, unit, dt);
      continue;
    }
    const size = groups.get(tileIndex(world.map, destination.col, destination.row)) ?? 0;
    // Поредевшая у цели группа дохаживает по готовому полю, а не строит маршруты заново.
    if (
      size >= PATHFINDING.flowFieldMinGroup ||
      world.fieldCache.has(destination, world.blockedTiles)
    ) {
      moveUnitByFlowField(world, unit, destination, dt);
    } else {
      moveUnitAlongPath(world, unit, dt);
    }
  }
}

function followsOwnPath(unit: Unit, destination: TilePoint): boolean {
  return (
    unit.path !== undefined &&
    unit.pathGoal !== undefined &&
    unit.pathGoal.col === destination.col &&
    unit.pathGoal.row === destination.row
  );
}

/** Стоит ли в клетке цели другой юнит — или сам юнит уже в ней, но до центра не пускают. */
function isGoalCrowded(world: World, unit: Unit, destination: TilePoint): boolean {
  const tile = WORLD.tileSize;
  return world.units.some(
    (other) =>
      (other === unit || other.hp > 0) &&
      floor(other.x / tile) === destination.col &&
      floor(other.y / tile) === destination.row,
  );
}

/**
 * Прибытие в толпе (спека §15): центр клетки цели достаётся одному, остальные упирались бы
 * в него вечно. Юнит, который рядом с занятой целью и давно к ней не приближается, пришёл.
 * remainingTiles — остаток пути, а не расстояние по прямой: через стену цель не «рядом».
 */
function settleInCrowd(
  world: World,
  unit: Unit,
  destination: TilePoint,
  remainingTiles: number,
  dt: number,
): boolean {
  if (unit.usePath || remainingTiles > UNIT_MOVEMENT.settleRadiusTiles) return false;
  if (remainingTiles < unit.settleBestTiles - UNIT_MOVEMENT.settleProgressTiles) {
    unit.settleBestTiles = remainingTiles;
    unit.settleTimerSec = 0;
    return false;
  }
  unit.settleTimerSec += dt;
  if (unit.settleTimerSec < UNIT_MOVEMENT.settleSec) return false;
  if (!isGoalCrowded(world, unit, destination)) return false;
  finishOrder(unit);
  return true;
}

/**
 * Завершить приказ там, где юнит стоит: до цели не дойти или место у неё занято. Снимается целиком: иначе атака-движение заново ставила бы
 * цель и искала путь каждый тик. Преследование (usePath) решает само, что делать дальше.
 */
function finishOrder(unit: Unit): void {
  if (!unit.usePath) {
    unit.attackMove = false;
    unit.attackMoveDestination = undefined;
  }
  unit.destination = undefined;
  clearUnitPath(unit);
}

function moveUnitByFlowField(world: World, unit: Unit, destination: TilePoint, dt: number): void {
  const tile = WORLD.tileSize;
  const col = floor(unit.x / tile);
  const row = floor(unit.y / tile);
  if (!isWalkable(world.map, col, row, world.blockedTiles)) {
    finishOrder(unit);
    return;
  }

  const field = world.fieldCache.get(destination, world.blockedTiles);
  if (!field.isReachable(col, row)) {
    finishOrder(unit);
    return;
  }

  let targetCol: number;
  let targetRow: number;
  if (field.distAt(col, row) === 0) {
    targetCol = destination.col;
    targetRow = destination.row;
  } else {
    const nextCell = field.nextStep(col, row);
    if (!nextCell) {
      finishOrder(unit);
      return;
    }
    targetCol = nextCell.col;
    targetRow = nextCell.row;
  }

  const targetX = (targetCol + 0.5) * tile;
  const targetY = (targetRow + 0.5) * tile;
  const dx = targetX - unit.x;
  const dy = targetY - unit.y;
  const distance = hypot(dx, dy);
  const step = UNITS[unit.type].speedTilesPerSec * tile * dt;
  const remainingTiles = distance / tile + field.distAt(targetCol, targetRow);
  if (settleInCrowd(world, unit, destination, remainingTiles, dt)) return;

  if (distance <= step || distance < 0.001) {
    unit.x = targetX;
    unit.y = targetY;
    if (targetCol === destination.col && targetRow === destination.row) {
      unit.destination = undefined;
    }
  } else {
    unit.x += (dx / distance) * step;
    unit.y += (dy / distance) * step;
  }
}

function stepToward(unit: Unit, targetX: number, targetY: number, step: number): number {
  const dx = targetX - unit.x;
  const dy = targetY - unit.y;
  const distance = hypot(dx, dy);
  if (distance <= step || distance < 0.001) {
    unit.x = targetX;
    unit.y = targetY;
    return 0;
  }
  unit.x += (dx / distance) * step;
  unit.y += (dy / distance) * step;
  return distance - step;
}

/** Построить маршрут от текущей клетки; false — дойти нельзя. */
function buildPath(world: World, unit: Unit, col: number, row: number, destination: TilePoint): boolean {
  const path = findPath(world.map, { col, row }, destination, world.blockedTiles);
  if (!path) return false;
  unit.path = path;
  unit.pathGoal = { col: destination.col, row: destination.row };
  unit.pathIndex = len(path) > 1 ? 1 : 0;
  return true;
}

/**
 * Движение по индивидуальному A*-маршруту (погоня, одиночки и мелкие группы).
 * Маршрут кэшируется в юните и пересчитывается при смене клетки цели или когда
 * в следующую клетку нельзя шагнуть: юнита вытолкнули или на пути встало здание.
 */
function moveUnitAlongPath(world: World, unit: Unit, dt: number): void {
  const tile = WORLD.tileSize;
  const destination = unit.destination;
  if (!destination) {
    clearUnitPath(unit);
    return;
  }
  const col = floor(unit.x / tile);
  const row = floor(unit.y / tile);
  if (!followsOwnPath(unit, destination) && !buildPath(world, unit, col, row, destination)) {
    finishOrder(unit);
    return;
  }

  let nextCell = nextPathCell(unit, col, row);
  const reachable =
    nextCell !== undefined &&
    ((nextCell.col === col && nextCell.row === row) ||
      (abs(nextCell.col - col) <= 1 &&
        abs(nextCell.row - row) <= 1 &&
        canStep(world.map, world.blockedTiles, col, row, nextCell.col - col, nextCell.row - row)));
  if (!reachable) {
    if (!buildPath(world, unit, col, row, destination)) {
      finishOrder(unit);
      return;
    }
    nextCell = nextPathCell(unit, col, row);
  }
  if (!nextCell) return;
  if (settleInCrowd(world, unit, destination, remainingPathTiles(unit, nextCell), dt)) return;

  const step = UNITS[unit.type].speedTilesPerSec * tile * dt;
  const left = stepToward(unit, (nextCell.col + 0.5) * tile, (nextCell.row + 0.5) * tile, step);
  if (left === 0 && nextCell.col === destination.col && nextCell.row === destination.row) {
    unit.destination = undefined;
    clearUnitPath(unit);
  }
}

/** Следующая клетка маршрута; клетка, в которой юнит уже стоит, пропускается, кроме последней. */
function nextPathCell(unit: Unit, col: number, row: number): TilePoint | undefined {
  const path = unit.path;
  if (!path || len(path) === 0) return undefined;
  while (unit.pathIndex < len(path) - 1) {
    const cell = path[unit.pathIndex];
    if (cell.col !== col || cell.row !== row) break;
    unit.pathIndex++;
  }
  return path[unit.pathIndex];
}

/** Остаток маршрута в клетках; Infinity, если до цели ещё заведомо дальше settleRadiusTiles. */
function remainingPathTiles(unit: Unit, nextCell: TilePoint): number {
  const path = unit.path;
  if (!path || len(path) - 1 - unit.pathIndex > UNIT_MOVEMENT.settleRadiusTiles) return INF;
  const tile = WORLD.tileSize;
  let tiles = hypot((nextCell.col + 0.5) * tile - unit.x, (nextCell.row + 0.5) * tile - unit.y) / tile;
  for (let i = unit.pathIndex + 1; i < len(path); i++) {
    tiles += hypot(path[i].col - path[i - 1].col, path[i].row - path[i - 1].row);
  }
  return tiles;
}

/**
 * Шаг бездействующего юнита к врагу: не дальше idleLeashTiles от места, где он стоял,
 * и только по проходимым клеткам.
 */
export function stepIdleUnit(world: World, unit: Unit, targetX: number, targetY: number, dt: number): void {
  const tile = WORLD.tileSize;
  const anchor = unit.idleAnchor ?? { x: unit.x, y: unit.y };
  const distance = hypot(targetX - unit.x, targetY - unit.y);
  if (distance < 0.001) return;
  const step = min(distance, UNITS[unit.type].speedTilesPerSec * tile * dt);
  const x = unit.x + ((targetX - unit.x) / distance) * step;
  const y = unit.y + ((targetY - unit.y) / distance) * step;
  if (hypot(x - anchor.x, y - anchor.y) > COMBAT.idleLeashTiles * tile) return;
  const col = floor(unit.x / tile);
  const row = floor(unit.y / tile);
  const dc = floor(x / tile) - col;
  const dr = floor(y / tile) - row;
  if ((dc !== 0 || dr !== 0) && !canStep(world.map, world.blockedTiles, col, row, dc, dr)) return;
  unit.idleAnchor = anchor;
  unit.x = x;
  unit.y = y;
}

function applySeparation(world: World): void {
  const units = world.units;
  const tile = WORLD.tileSize;
  for (let i = 0; i < len(units); i++) {
    const a = units[i];
    for (let j = i + 1; j < len(units); j++) {
      const b = units[j];
      const minDist = (UNITS[a.type].radiusTiles + UNITS[b.type].radiusTiles) * tile;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distSq = dx * dx + dy * dy;
      if (distSq >= minDist * minDist) continue;

      let nx: number;
      let ny: number;
      let dist: number;
      if (distSq < 1e-9) {
        nx = a.id < b.id ? 1 : -1;
        ny = 0;
        dist = 0;
      } else {
        dist = sqrt(distSq);
        nx = dx / dist;
        ny = dy / dist;
      }
      const overlap = minDist - dist;
      const push = overlap * 0.5 * UNIT_MOVEMENT.separationStrength;
      // Идущие к разным целям расходятся правым бортом: точно навстречу друг другу
      // одно лишь отталкивание по линии центров держало бы их на месте вечно.
      const side = headingApart(a, b) ? push * UNIT_MOVEMENT.sidestepStrength : 0;
      tryMove(world, a, -nx * push - ny * side, -ny * push + nx * side);
      tryMove(world, b, nx * push + ny * side, ny * push - nx * side);
    }
  }
}

function headingApart(a: Unit, b: Unit): boolean {
  if (!a.destination || !b.destination) return false;
  return a.destination.col !== b.destination.col || a.destination.row !== b.destination.row;
}

function canStandAt(world: World, x: number, y: number): boolean {
  const col = floor(x / WORLD.tileSize);
  const row = floor(y / WORLD.tileSize);
  return isWalkable(world.map, col, row, world.blockedTiles);
}

function tryMove(world: World, unit: { x: number; y: number }, dx: number, dy: number): void {
  if (canStandAt(world, unit.x + dx, unit.y + dy)) {
    unit.x += dx;
    unit.y += dy;
    return;
  }
  if (dx !== 0 && canStandAt(world, unit.x + dx, unit.y)) {
    unit.x += dx;
    return;
  }
  if (dy !== 0 && canStandAt(world, unit.x, unit.y + dy)) {
    unit.y += dy;
  }
}

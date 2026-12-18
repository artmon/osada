import { UNIT_MOVEMENT, UNITS, WORLD } from './constants';
import { isWalkable } from './map';
import { canStep, findPath } from './pathfinding';
import type { PlayerId, TilePoint, Unit, UnitType } from './types';
import type { World } from './world';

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
    attackTargetId: null,
    attackMove: false,
    attackMoveDestination: null,
    autoTargetId: null,
    attackFlashTtl: 0,
    attackFlashX: 0,
    attackFlashY: 0,
    usePath: false,
    path: null,
    pathIndex: 0,
    pathGoal: null,
  };
  world.units.push(unit);
  return unit;
}

/**
 * Шаг движения и мягкого расталкивания юнитов (спека §7, §15).
 * Юниты идут по общему flow field к цели приказа, не блокируя друг друга
 * в поиске пути; расталкивание не выталкивает их в непроходимые клетки.
 */
export function updateUnits(world: World, dt: number): void {
  moveUnits(world, dt);
  applySeparation(world);
}

/** Сбросить индивидуальный маршрут (при новом приказе, стопе или гибели цели). */
export function clearUnitPath(unit: Unit): void {
  unit.usePath = false;
  unit.path = null;
  unit.pathIndex = 0;
  unit.pathGoal = null;
}

function moveUnits(world: World, dt: number): void {
  for (const unit of world.units) {
    const destination = unit.destination;
    if (!destination) {
      if (unit.usePath || unit.path !== null) clearUnitPath(unit);
      continue;
    }
    if (unit.usePath) moveUnitAlongPath(world, unit, dt);
    else moveUnitByFlowField(world, unit, destination, dt);
  }
}

function moveUnitByFlowField(world: World, unit: Unit, destination: TilePoint, dt: number): void {
  const tile = WORLD.tileSize;
  const col = Math.floor(unit.x / tile);
  const row = Math.floor(unit.y / tile);
  if (!isWalkable(world.map, col, row, world.blockedTiles)) {
    unit.destination = null;
    return;
  }

  const field = world.fieldCache.get(destination, world.blockedTiles);
  if (!field.isReachable(col, row)) {
    unit.destination = null;
    return;
  }

  let targetCol: number;
  let targetRow: number;
  if (field.distAt(col, row) === 0) {
    targetCol = destination.col;
    targetRow = destination.row;
  } else {
    const next = field.nextStep(col, row);
    if (!next) {
      unit.destination = null;
      return;
    }
    targetCol = next.col;
    targetRow = next.row;
  }

  const targetX = (targetCol + 0.5) * tile;
  const targetY = (targetRow + 0.5) * tile;
  const dx = targetX - unit.x;
  const dy = targetY - unit.y;
  const distance = Math.hypot(dx, dy);
  const step = UNITS[unit.type].speedTilesPerSec * tile * dt;

  if (distance <= step || distance < 0.001) {
    unit.x = targetX;
    unit.y = targetY;
    if (targetCol === destination.col && targetRow === destination.row) {
      unit.destination = null;
    }
  } else {
    unit.x += (dx / distance) * step;
    unit.y += (dy / distance) * step;
  }
}

function stepToward(unit: Unit, targetX: number, targetY: number, step: number): number {
  const dx = targetX - unit.x;
  const dy = targetY - unit.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= step || distance < 0.001) {
    unit.x = targetX;
    unit.y = targetY;
    return 0;
  }
  unit.x += (dx / distance) * step;
  unit.y += (dy / distance) * step;
  return distance - step;
}

/**
 * Движение по индивидуальному A*-маршруту (погоня за одиночной целью).
 * Маршрут кэшируется в юните и пересчитывается только при смене клетки цели
 * или если расталкивание увело юнита с маршрута дальше соседней клетки.
 */
function moveUnitAlongPath(world: World, unit: Unit, dt: number): void {
  const tile = WORLD.tileSize;
  const destination = unit.destination;
  if (!destination) {
    clearUnitPath(unit);
    return;
  }
  const col = Math.floor(unit.x / tile);
  const row = Math.floor(unit.y / tile);
  if (!isWalkable(world.map, col, row, world.blockedTiles)) {
    unit.destination = null;
    clearUnitPath(unit);
    return;
  }

  if (
    !unit.path ||
    !unit.pathGoal ||
    unit.pathGoal.col !== destination.col ||
    unit.pathGoal.row !== destination.row
  ) {
    const path = findPath(world.map, { col, row }, destination, world.blockedTiles);
    if (!path) {
      unit.destination = null;
      clearUnitPath(unit);
      return;
    }
    unit.path = path;
    unit.pathGoal = { col: destination.col, row: destination.row };
    unit.pathIndex = path.length > 1 ? 1 : path.length;
  }

  const step = UNITS[unit.type].speedTilesPerSec * tile * dt;

  // Пропустить клетки маршрута, в которых юнит уже находится.
  while (unit.pathIndex < unit.path.length) {
    const next = unit.path[unit.pathIndex];
    if (next.col === col && next.row === row) unit.pathIndex++;
    else break;
  }

  if (unit.pathIndex >= unit.path.length) {
    // Осталась целевая клетка маршрута (в т.ч. случай старт == цель).
    const goal = unit.path[unit.path.length - 1];
    const keepMoving = stepToward(unit, (goal.col + 0.5) * tile, (goal.row + 0.5) * tile, step);
    if (keepMoving === 0) {
      unit.destination = null;
      clearUnitPath(unit);
    }
    return;
  }

  let next = unit.path[unit.pathIndex];
  const expected = unit.path[unit.pathIndex - 1];
  if (expected.col !== col || expected.row !== row) {
    const dc = next.col - col;
    const dr = next.row - row;
    const adjacent = Math.abs(dc) <= 1 && Math.abs(dr) <= 1;
    if (!adjacent || !canStep(world.map, world.blockedTiles, col, row, dc, dr)) {
      const path = findPath(world.map, { col, row }, destination, world.blockedTiles);
      if (!path) {
        unit.destination = null;
        clearUnitPath(unit);
        return;
      }
      unit.path = path;
      unit.pathGoal = { col: destination.col, row: destination.row };
      unit.pathIndex = path.length > 1 ? 1 : path.length;
      if (unit.pathIndex >= unit.path.length) return;
      next = unit.path[unit.pathIndex];
    }
  }

  const targetX = (next.col + 0.5) * tile;
  const targetY = (next.row + 0.5) * tile;
  const keepMoving = stepToward(unit, targetX, targetY, step);
  if (keepMoving === 0) {
    unit.pathIndex++;
  }
}

function applySeparation(world: World): void {
  const units = world.units;
  const tile = WORLD.tileSize;
  for (let i = 0; i < units.length; i++) {
    const a = units[i];
    for (let j = i + 1; j < units.length; j++) {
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
        dist = Math.sqrt(distSq);
        nx = dx / dist;
        ny = dy / dist;
      }
      const overlap = minDist - dist;
      const push = overlap * 0.5 * UNIT_MOVEMENT.separationStrength;
      tryMove(world, a, -nx * push, -ny * push);
      tryMove(world, b, nx * push, ny * push);
    }
  }
}

function canStandAt(world: World, x: number, y: number): boolean {
  const col = Math.floor(x / WORLD.tileSize);
  const row = Math.floor(y / WORLD.tileSize);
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

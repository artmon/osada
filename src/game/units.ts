import { UNIT_MOVEMENT, UNITS, WORLD } from './constants';
import { isWalkable } from './map';
import type { PlayerId, Unit, UnitType } from './types';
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

function moveUnits(world: World, dt: number): void {
  const tile = WORLD.tileSize;
  for (const unit of world.units) {
    const destination = unit.destination;
    if (!destination) continue;

    const col = Math.floor(unit.x / tile);
    const row = Math.floor(unit.y / tile);
    if (!isWalkable(world.map, col, row, world.blockedTiles)) {
      unit.destination = null;
      continue;
    }

    const field = world.fieldCache.get(destination, world.blockedTiles);
    if (!field.isReachable(col, row)) {
      unit.destination = null;
      continue;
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
        continue;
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

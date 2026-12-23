import { abs, floor, hypot, INF, len, max, min, removeAt } from 'platform';
import { BUILDINGS, COMBAT, DAMAGE_MULTIPLIERS, UNITS, WORLD } from './constants';
import { cleanupRemovedBuilding, clearEntityReferences, pushDeathFade } from './construction';
import { nearestWalkable } from './map';
import { handleCastlesFallen } from './simulation';
import type { Building, BuildingKind, PlayerId, TilePoint, Unit, UnitType } from './types';
import { clearUnitPath, stepIdleUnit } from './units';
import type { World } from './world';

export type Entity = { kind: 'unit'; unit: Unit } | { kind: 'building'; building: Building };

const EPS = 1e-6;

/** Найти юнита или постройку по общему id мира. */
export function findEntity(world: World, id: number): Entity | undefined {
  for (const unit of world.units) {
    if (unit.id === id) return { kind: 'unit', unit };
  }
  for (const building of world.buildings) {
    if (building.id === id) return { kind: 'building', building };
  }
  return undefined;
}

export function entityOwner(entity: Entity): PlayerId {
  return entity.kind === 'unit' ? entity.unit.owner : entity.building.owner;
}

export function entityHp(entity: Entity): number {
  return entity.kind === 'unit' ? entity.unit.hp : entity.building.hp;
}

function entityId(entity: Entity): number {
  return entity.kind === 'unit' ? entity.unit.id : entity.building.id;
}

/** Расстояние от точки до ближайшей точки прямоугольника постройки (в пикселях мира). */
function distanceToBuilding(building: Building, x: number, y: number): number {
  const left = building.col * WORLD.tileSize;
  const top = building.row * WORLD.tileSize;
  const right = left + building.cols * WORLD.tileSize;
  const bottom = top + building.rows * WORLD.tileSize;
  const nx = max(left, min(x, right));
  const ny = max(top, min(y, bottom));
  return hypot(x - nx, y - ny);
}

/** Расстояние до цели в пикселях: до центра юнита или до края постройки. */
function distanceToEntity(entity: Entity, x: number, y: number): number {
  if (entity.kind === 'unit') return hypot(entity.unit.x - x, entity.unit.y - y);
  return distanceToBuilding(entity.building, x, y);
}

export function damageMultiplier(attacker: UnitType, target: UnitType): number {
  return DAMAGE_MULTIPLIERS[attacker][target];
}

/** Урон по цели за dt; по постройкам осада бьёт ×3, остальные ×1. */
function applyDamage(world: World, attacker: Unit, entity: Entity, dt: number): void {
  if (entityHp(entity) <= 0) return;
  const stats = UNITS[attacker.type];
  world.events.push(
    attacker.type === 'archer'
      ? { type: 'archerShot', owner: attacker.owner }
      : { type: 'meleeHit', owner: attacker.owner },
  );
  if (entity.kind === 'unit') {
    const multiplier = damageMultiplier(attacker.type, entity.unit.type);
    entity.unit.hp -= stats.dps * multiplier * dt;
  } else {
    const multiplier = attacker.type === 'siege' ? COMBAT.siegeBuildingMultiplier : 1;
    entity.building.hp -= stats.dps * multiplier * dt;
  }
  attacker.attackFlashTtl = COMBAT.attackFlashSec;
  if (entity.kind === 'unit') {
    attacker.attackFlashX = entity.unit.x;
    attacker.attackFlashY = entity.unit.y;
  } else {
    attacker.attackFlashX = (entity.building.col + entity.building.cols / 2) * WORLD.tileSize;
    attacker.attackFlashY = (entity.building.row + entity.building.rows / 2) * WORLD.tileSize;
  }
}

function inAttackRange(attacker: Unit, entity: Entity): boolean {
  const range = UNITS[attacker.type].attackRangeTiles * WORLD.tileSize;
  return distanceToEntity(entity, attacker.x, attacker.y) <= range + EPS;
}

/** Радиус агрессии: дальность атаки + 1 клетка (спека §8). */
function aggressionRangeTiles(unit: Unit): number {
  return UNITS[unit.type].attackRangeTiles + COMBAT.aggressionExtraTiles;
}

function inAggroRange(attacker: Unit, entity: Entity): boolean {
  const range = aggressionRangeTiles(attacker) * WORLD.tileSize;
  return distanceToEntity(entity, attacker.x, attacker.y) <= range + EPS;
}

function nearestEnemy(world: World, unit: Unit, radiusTiles: number): Entity | undefined {
  const radius = radiusTiles * WORLD.tileSize;
  let best: Entity | undefined = undefined;
  let bestDist = INF;
  for (const other of world.units) {
    if (other.owner === unit.owner || other.hp <= 0) continue;
    const dist = hypot(other.x - unit.x, other.y - unit.y);
    if (dist <= radius + EPS && dist < bestDist) {
      best = { kind: 'unit', unit: other };
      bestDist = dist;
    }
  }
  for (const building of world.buildings) {
    if (building.owner === unit.owner || building.hp <= 0) continue;
    const dist = distanceToBuilding(building, unit.x, unit.y);
    if (dist <= radius + EPS && dist < bestDist) {
      best = { kind: 'building', building };
      bestDist = dist;
    }
  }
  return best;
}

/** Точка пересечения отрезка P→Q с прямоугольником постройки; t в [0,1] или undefined. */
function segmentRectEntry(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  building: Building,
): number | undefined {
  const left = building.col * WORLD.tileSize;
  const top = building.row * WORLD.tileSize;
  const right = left + building.cols * WORLD.tileSize;
  const bottom = top + building.rows * WORLD.tileSize;
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tMin = 0;
  let tMax = 1;

  if (abs(dx) < EPS) {
    if (x0 < left || x0 > right) return undefined;
  } else {
    let t1 = (left - x0) / dx;
    let t2 = (right - x0) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return undefined;
  }

  if (abs(dy) < EPS) {
    if (y0 < top || y0 > bottom) return undefined;
  } else {
    let t1 = (top - y0) / dy;
    let t2 = (bottom - y0) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return undefined;
  }

  return tMin >= 0 && tMin <= 1 ? tMin : undefined;
}

/**
 * Ближайшая вражеская постройка на отрезке от юнита к целевой постройке
 * (стена перед замком). Возвращает undefined, если путь свободен.
 */
export function blockingBuilding(
  world: World,
  unit: Unit,
  target: Building,
  kind?: BuildingKind,
): Building | undefined {
  const targetCol = target.col + target.cols / 2;
  const targetRow = target.row + target.rows / 2;
  const x1 = targetCol * WORLD.tileSize;
  const y1 = targetRow * WORLD.tileSize;
  let best: Building | undefined = undefined;
  let bestT = INF;
  for (const building of world.buildings) {
    if (building.id === target.id || building.owner === unit.owner || building.hp <= 0) continue;
    if (kind && building.kind !== kind) continue;
    const t = segmentRectEntry(unit.x, unit.y, x1, y1, building);
    if (t !== undefined && t < bestT) {
      best = building;
      bestT = t;
    }
  }
  return best;
}

/**
 * Детерминированная клетка подхода к постройке: зависит только от цели и
 * владельца атакующих, а не от позиции конкретного юнита. Все юниты одной
 * команды, штурмующие одну постройку, идут к общей клетке — одно поле пути
 * на цель. Игрок подходит снизу-слева, AI — сверху-справа (базы зеркальны).
 * Клетки, до которых от юнита нет пути, пропускаются.
 */
function chaseCellForBuilding(
  world: World,
  building: Building,
  owner: PlayerId,
  from: TilePoint,
): TilePoint | undefined {
  const minCol = building.col - 1;
  const maxCol = building.col + building.cols;
  const minRow = building.row - 1;
  const maxRow = building.row + building.rows;
  const onRing = (col: number, row: number): boolean =>
    row === minRow || row === maxRow || col === minCol || col === maxCol;
  const fits = (col: number, row: number): boolean =>
    onRing(col, row) && world.fieldCache.connected(from, { col, row }, world.blockedTiles);

  if (owner === 'player') {
    for (let row = maxRow; row >= minRow; row--) {
      for (let col = minCol; col <= maxCol; col++) {
        if (fits(col, row)) return { col, row };
      }
    }
    return undefined;
  }

  for (let row = minRow; row <= maxRow; row++) {
    for (let col = maxCol; col >= minCol; col--) {
      if (fits(col, row)) return { col, row };
    }
  }
  return undefined;
}

function chaseCellForEntity(world: World, entity: Entity, unit: Unit): TilePoint | undefined {
  const from = {
    col: floor(unit.x / WORLD.tileSize),
    row: floor(unit.y / WORLD.tileSize),
  };
  if (entity.kind === 'building') {
    return chaseCellForBuilding(world, entity.building, unit.owner, from);
  }
  const col = floor(entity.unit.x / WORLD.tileSize);
  const row = floor(entity.unit.y / WORLD.tileSize);
  const cell = nearestWalkable(world.map, col, row, world.blockedTiles);
  return cell && world.fieldCache.connected(from, cell, world.blockedTiles) ? cell : undefined;
}

/**
 * Подойти к цели (если не в радиусе) и нанести урон, когда в радиусе атаки.
 * Погоня за конкретной целью идёт индивидуальным A*-маршрутом (одиночная цель,
 * спека §15): flow field остаётся только для групповых приказов по точке и не
 * вытесняется из кэша десятками преследователей.
 */
function engage(world: World, unit: Unit, target: Entity, dt: number): void {
  if (inAttackRange(unit, target)) {
    unit.destination = undefined;
    clearUnitPath(unit);
    applyDamage(world, unit, target, dt);
    return;
  }
  unit.usePath = true;
  unit.destination = chaseCellForEntity(world, target, unit);
}

/** Сбросить боевые приказы юнита. */
export function resetCombatOrders(unit: Unit): void {
  unit.attackTargetId = undefined;
  unit.autoTargetId = undefined;
  unit.idleAnchor = undefined;
  unit.attackMove = false;
  unit.attackMoveDestination = undefined;
  clearUnitPath(unit);
}

/** Явная атака цели: преследование, стены на пути, возврат к автоатаке после смерти цели. */
function updateAttackTarget(world: World, unit: Unit, dt: number): void {
  if (unit.attackTargetId === undefined) return;
  const target = findEntity(world, unit.attackTargetId);
  if (!target || entityOwner(target) === unit.owner || entityHp(target) <= 0) {
    unit.attackTargetId = undefined;
    unit.destination = undefined;
    clearUnitPath(unit);
    return;
  }
  if (target.kind === 'building') {
    const blocker = blockingBuilding(world, unit, target.building);
    if (blocker) {
      engage(world, unit, { kind: 'building', building: blocker }, dt);
      return;
    }
  }
  engage(world, unit, target, dt);
}

/** Атака-движение: идти к точке, останавливаясь на врагов в радиусе агрессии. */
function updateAttackMove(world: World, unit: Unit, dt: number): void {
  if (!unit.attackMove) return;
  let target: Entity | undefined = undefined;
  if (unit.autoTargetId !== undefined) {
    const current = findEntity(world, unit.autoTargetId);
    if (
      current &&
      entityOwner(current) !== unit.owner &&
      entityHp(current) > 0 &&
      inAggroRange(unit, current)
    ) {
      target = current;
    } else {
      unit.autoTargetId = undefined;
    }
  }
  if (!target) {
    target = nearestEnemy(world, unit, aggressionRangeTiles(unit));
  }
  // Врага, до которого не достать и не дойти (за рекой, за зданиями), атака-движение минует.
  if (target && !inAttackRange(unit, target) && !chaseCellForEntity(world, target, unit)) {
    target = undefined;
  }
  unit.autoTargetId = target ? entityId(target) : undefined;
  if (target) {
    engage(world, unit, target, dt);
    return;
  }
  const destination = unit.attackMoveDestination;
  // Сбрасывается только маршрут погони: маршрут к точке приказа ещё нужен.
  if (unit.usePath) clearUnitPath(unit);
  if (!destination) {
    unit.attackMove = false;
    return;
  }
  const col = floor(unit.x / WORLD.tileSize);
  const row = floor(unit.y / WORLD.tileSize);
  if (unit.destination === undefined && col === destination.col && row === destination.row) {
    unit.attackMove = false;
    unit.attackMoveDestination = undefined;
    return;
  }
  unit.destination = destination;
}

/** Ближайшая к (x, y) точка цели: центр юнита или край постройки. */
function closestPoint(entity: Entity, x: number, y: number): { x: number; y: number } {
  if (entity.kind === 'unit') return { x: entity.unit.x, y: entity.unit.y };
  const { col, row, cols, rows } = entity.building;
  return {
    x: max(col * WORLD.tileSize, min(x, (col + cols) * WORLD.tileSize)),
    y: max(row * WORLD.tileSize, min(y, (row + rows) * WORLD.tileSize)),
  };
}

/**
 * Бездействующий юнит сам атакует ближайшего врага в радиусе дальности + 1 (спека §8):
 * бьёт только со своей дальности, а до врага в лишней клетке сначала дотягивается шагом.
 */
function updateIdleAutoAttack(world: World, unit: Unit, dt: number): void {
  if (unit.destination !== undefined || unit.attackTargetId !== undefined || unit.attackMove) {
    unit.idleAnchor = undefined;
    return;
  }
  const target = nearestEnemy(world, unit, aggressionRangeTiles(unit));
  unit.autoTargetId = target ? entityId(target) : undefined;
  if (!target) {
    unit.idleAnchor = undefined;
    return;
  }
  if (inAttackRange(unit, target)) {
    applyDamage(world, unit, target, dt);
    return;
  }
  const point = closestPoint(target, unit.x, unit.y);
  stepIdleUnit(world, unit, point.x, point.y, dt);
}

/** Автоатака башен: ближайший вражеский юнит в радиусе 6 клеток. */
function updateTowers(world: World, dt: number): void {
  for (const building of world.buildings) {
    if (building.kind !== 'tower' || building.hp <= 0) continue;
    const stats = BUILDINGS.tower;
    const range = (stats.attackRangeTiles ?? 0) * WORLD.tileSize;
    const dps = stats.dps ?? 0;
    const cx = (building.col + 0.5) * WORLD.tileSize;
    const cy = (building.row + 0.5) * WORLD.tileSize;
    let best: Unit | undefined = undefined;
    let bestDist = INF;
    for (const unit of world.units) {
      if (unit.owner === building.owner || unit.hp <= 0) continue;
      const dist = hypot(unit.x - cx, unit.y - cy);
      if (dist <= range + EPS && dist < bestDist) {
        best = unit;
        bestDist = dist;
      }
    }
    if (best) {
      best.hp -= dps * dt;
      building.shotTtl = COMBAT.attackFlashSec;
      building.shotX = best.x;
      building.shotY = best.y;
      world.events.push({ type: 'towerShot', owner: building.owner });
    }
  }
}

/**
 * Тик боя (спека §7.1, §8): явная атака цели, атака-движение, автоатака
 * бездействующих юнитов, автоатака башен, смерть и разрушение. Урон непрерывный.
 */
export function updateCombat(world: World, dt: number): void {
  if (world.outcome !== 'playing') return;

  for (const unit of world.units) {
    if (unit.hp <= 0) continue;
    // Строитель не участвует в бою: ни явных атак, ни атаки-движения, ни автоатаки.
    if (unit.type === 'builder') continue;
    if (unit.attackTargetId !== undefined) {
      updateAttackTarget(world, unit, dt);
    } else if (unit.attackMove) {
      updateAttackMove(world, unit, dt);
    } else {
      updateIdleAutoAttack(world, unit, dt);
    }
  }

  updateTowers(world, dt);
  removeDead(world);
}

function removeDead(world: World): void {
  for (let i = len(world.units) - 1; i >= 0; i--) {
    const unit = world.units[i];
    if (unit.hp > 0) continue;
    clearEntityReferences(world, unit.id);
    pushDeathFade(
      world,
      unit.x,
      unit.y,
      UNITS[unit.type].radiusTiles * WORLD.tileSize,
      unit.owner,
      unit,
    );
    removeAt(world.units, i);
    world.stats[unit.owner].lost++;
  }

  let playerCastleFell = false;
  let aiCastleFell = false;
  for (let i = len(world.buildings) - 1; i >= 0; i--) {
    const building = world.buildings[i];
    if (building.hp > 0) continue;
    pushDeathFade(
      world,
      (building.col + building.cols / 2) * WORLD.tileSize,
      (building.row + building.rows / 2) * WORLD.tileSize,
      (max(building.cols, building.rows) * WORLD.tileSize) / 2,
      building.owner,
    );
    removeAt(world.buildings, i);
    cleanupRemovedBuilding(world, building);
    world.events.push({
      type: 'buildingDestroyed',
      owner: building.owner,
      kind: building.kind,
    });
    if (building.kind === 'castle') {
      if (building.owner === 'player') playerCastleFell = true;
      else aiCastleFell = true;
    }
  }
  handleCastlesFallen(world, playerCastleFell, aiCastleFell);
}

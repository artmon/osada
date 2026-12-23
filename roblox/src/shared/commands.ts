// Приём команд на сервере (спека §5.2): разбор и проверка того, что прислал клиент.
// Чистые функции: типы аргументов (число/массив) проверяет вызывающий код Roblox.

import { floor, isFiniteNumber, len } from 'platform';
import { BUILD_ORDER } from 'game/constants';
import { isBuildingVisibleTo, isUnitVisibleTo, type FogGrid } from 'game/fog';
import type { Building, Command, PlayerId, Unit } from 'game/types';
import type { World } from 'game/world';
import { NET, OP, unitTypeOfCode } from './protocol';

export interface DecodeResult {
  command: Command | undefined;
  /** Причина отказа; undefined — команда принята. */
  reason: string | undefined;
}

function reject(reason: string): DecodeResult {
  return { command: undefined, reason };
}

function accept(command: Command): DecodeResult {
  return { command, reason: undefined };
}

function isInt(value: number): boolean {
  return isFiniteNumber(value) && floor(value) === value;
}

function findUnit(world: World, id: number): Unit | undefined {
  for (const unit of world.units) {
    if (unit.id === id) return unit;
  }
  return undefined;
}

function findBuilding(world: World, id: number): Building | undefined {
  for (const building of world.buildings) {
    if (building.id === id) return building;
  }
  return undefined;
}

function inMap(world: World, col: number, row: number): boolean {
  return isInt(col) && isInt(row) && col >= 0 && row >= 0 && col < world.map.cols && row < world.map.rows;
}

/**
 * Свои живые юниты из списка клиента. Несуществующие id молча пропускаются (юнит мог погибнуть,
 * пока команда шла), чужой id — отказ всей команде. Возвращает undefined при отказе.
 */
function ownUnitIds(world: World, side: PlayerId, ids: number[]): number[] | undefined {
  const result: number[] = [];
  for (const id of ids) {
    if (!isInt(id)) return undefined;
    const unit = findUnit(world, id);
    if (unit === undefined || unit.hp <= 0) continue;
    if (unit.owner !== side) return undefined;
    result.push(id);
  }
  return result;
}

/** 0 — «без здания» (очередь замка); иначе своя живая постройка. */
function ownBuildingId(world: World, side: PlayerId, id: number): Building | undefined {
  const building = findBuilding(world, id);
  if (building === undefined || building.hp <= 0 || building.owner !== side) return undefined;
  return building;
}

/**
 * Разобрать команду клиента. Сторона подставляется сервером, а не берётся из сообщения.
 * `fog` — туман стороны: приказ атаковать цель, которую игрок не видит, отклоняется.
 */
export function decodeCommand(
  world: World,
  fog: FogGrid,
  side: PlayerId,
  op: number,
  a: number,
  b: number,
  c: number,
  ids: number[],
): DecodeResult {
  if (!isInt(op) || !isInt(a) || !isInt(b) || !isInt(c)) return reject('нецелые поля');
  if (len(ids) > NET.maxIdsPerCommand) return reject('слишком много id');

  if (op === OP.surrender) return accept({ type: 'surrender', player: side });

  if (op === OP.recruit || op === OP.cancelRecruit) {
    let buildingId: number | undefined = undefined;
    if (b !== 0) {
      if (ownBuildingId(world, side, b) === undefined) return reject('чужое или несуществующее здание');
      buildingId = b;
    }
    if (op === OP.recruit) {
      const unitType = unitTypeOfCode(a);
      if (unitType === undefined) return reject('неизвестный тип юнита');
      return accept({ type: 'recruit', player: side, unitType, buildingId });
    }
    if (a < 0) return reject('отрицательный слот очереди');
    return accept({ type: 'cancelRecruit', player: side, slotIndex: a, buildingId });
  }

  if (op === OP.demolish) {
    if (ownBuildingId(world, side, a) === undefined) return reject('чужое или несуществующее здание');
    return accept({ type: 'demolish', player: side, buildingId: a });
  }

  const unitIds = ownUnitIds(world, side, ids);
  if (unitIds === undefined) return reject('чужой юнит в приказе');

  if (op === OP.stop) return accept({ type: 'stop', player: side, unitIds });

  if (op === OP.move || op === OP.attackMove) {
    if (!inMap(world, a, b)) return reject('точка вне карты');
    if (op === OP.move) return accept({ type: 'move', player: side, unitIds, col: a, row: b });
    return accept({ type: 'attackMove', player: side, unitIds, col: a, row: b });
  }

  if (op === OP.attackTarget) {
    const unit = findUnit(world, a);
    if (unit !== undefined) {
      if (unit.owner === side) return reject('цель — свой юнит');
      if (!isUnitVisibleTo(fog, unit)) return reject('цель не видна');
      return accept({ type: 'attackTarget', player: side, unitIds, targetId: a });
    }
    const building = findBuilding(world, a);
    if (building === undefined) return reject('цель не найдена');
    if (building.owner === side) return reject('цель — своя постройка');
    if (!isBuildingVisibleTo(fog, building)) return reject('цель не видна');
    return accept({ type: 'attackTarget', player: side, unitIds, targetId: a });
  }

  if (op === OP.build) {
    if (a < 0 || a >= len(BUILD_ORDER)) return reject('неизвестный тип постройки');
    if (!inMap(world, b, c)) return reject('точка вне карты');
    return accept({
      type: 'build',
      player: side,
      builderIds: unitIds,
      buildingKind: BUILD_ORDER[a],
      col: b,
      row: c,
    });
  }

  if (op === OP.resumeBuild) {
    if (ownBuildingId(world, side, a) === undefined) return reject('чужое или несуществующее здание');
    return accept({ type: 'resumeBuild', player: side, builderIds: unitIds, buildingId: a });
  }

  return reject('неизвестная операция');
}

/** Ограничение частоты команд: не больше `NET.commandsPerSec` за скользящую секунду-окно. */
export interface RateLimiter {
  windowStartSec: number;
  count: number;
}

export function createRateLimiter(): RateLimiter {
  return { windowStartSec: 0, count: 0 };
}

export function allowCommand(limiter: RateLimiter, nowSec: number): boolean {
  if (nowSec - limiter.windowStartSec >= 1 || nowSec < limiter.windowStartSec) {
    limiter.windowStartSec = nowSec;
    limiter.count = 0;
  }
  limiter.count++;
  return limiter.count <= NET.commandsPerSec;
}

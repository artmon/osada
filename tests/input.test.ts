import { describe, expect, it } from 'vitest';
import { CAMERA, WORLD } from '../src/game/constants';
import type { Unit } from '../src/game/types';
import { normalizeWheelDelta } from '../src/input/mouse';
import { pickEnemyUnitAt, pickPlayerUnitAt, selectPlayerUnitIdsInRect } from '../src/input/selection';

describe('Нормализация колеса мыши', () => {
  it('пиксельный режим (Chrome) не меняет дельту', () => {
    expect(normalizeWheelDelta(-100, 0, CAMERA.wheelLinePx, 720)).toBe(-100);
  });

  it('строчный режим (Firefox) переводит строки в пиксели', () => {
    expect(normalizeWheelDelta(3, 1, CAMERA.wheelLinePx, 720)).toBe(3 * CAMERA.wheelLinePx);
    expect(normalizeWheelDelta(-3, 1, CAMERA.wheelLinePx, 720)).toBe(-3 * CAMERA.wheelLinePx);
  });

  it('страничный режим умножает на высоту страницы', () => {
    expect(normalizeWheelDelta(1, 2, CAMERA.wheelLinePx, 720)).toBe(720);
  });
});

function makeUnit(id: number, owner: Unit['owner'], type: Unit['type'], col: number, row: number): Unit {
  return {
    id,
    owner,
    type,
    x: (col + 0.5) * WORLD.tileSize,
    y: (row + 0.5) * WORLD.tileSize,
    hp: 10,
    maxHp: 10,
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
}

describe('Выделение юнитов', () => {
  const units: Unit[] = [
    makeUnit(1, 'player', 'infantry', 10, 10),
    makeUnit(2, 'player', 'cavalry', 11, 10),
    makeUnit(3, 'ai', 'infantry', 10, 10),
    makeUnit(4, 'player', 'archer', 20, 20),
  ];

  it('клик выбирает ближайшего своего юнита в пределах радиуса', () => {
    // В точке юнита 1 есть и враг — должен выбраться свой.
    const target = units[0];
    const picked = pickPlayerUnitAt(units, target.x + 2, target.y + 2);
    expect(picked?.id).toBe(1);
    // Только вражеский юнит не выбирается.
    expect(pickPlayerUnitAt([units[2]], units[2].x, units[2].y)).toBeNull();
    // Вне радиуса — null.
    expect(pickPlayerUnitAt(units, target.x + 100, target.y + 100)).toBeNull();
  });

  it('pickEnemyUnitAt выбирает только вражеского живого юнита в радиусе клика', () => {
    const enemy = units[2];
    expect(pickEnemyUnitAt(units, 'player', enemy.x, enemy.y)?.id).toBe(3);
    // Свой юнит в той же точке не выбирается как враг.
    expect(pickEnemyUnitAt(units, 'ai', enemy.x, enemy.y)?.id).toBe(1);
    expect(pickEnemyUnitAt(units, 'ai', enemy.x + 100, enemy.y + 100)).toBeNull();
    const dead = { ...enemy, hp: 0 };
    expect(pickEnemyUnitAt([dead], 'player', dead.x, dead.y)).toBeNull();
  });

  it('рамка выбирает своих юнитов по центру в прямоугольнике (включая границы)', () => {
    const a = units[0];
    const b = units[1];
    const ids = selectPlayerUnitIdsInRect(units, 0, 0, b.x + 1, b.y + 1);
    expect(ids.sort((x, y) => x - y)).toEqual([1, 2]);
    // Точные границы центра включают юнита.
    expect(selectPlayerUnitIdsInRect([units[3]], a.x, a.y, a.x, a.y)).toEqual([]);
    const own = makeUnit(5, 'player', 'siege', 30, 30);
    expect(selectPlayerUnitIdsInRect([own], own.x, own.y, own.x, own.y)).toEqual([5]);
  });
});

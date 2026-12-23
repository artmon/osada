import { describe, expect, it } from 'vitest';
import { PATHFINDING, SIMULATION, UNIT_MOVEMENT, UNITS, WORLD } from '../src/game/constants';
import { createBuildingSite } from '../src/game/construction';
import { createMap, isWalkable } from '../src/game/map';
import type { Command, Unit, UnitType } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';
import { updateUnits } from '../src/game/units';
import { updateCombat } from '../src/game/combat';

const STEP = SIMULATION.stepSec;

function emptyWorld(): World {
  return createWorld(createMap());
}

function tileOf(x: number, y: number): { col: number; row: number } {
  return { col: Math.floor(x / WORLD.tileSize), row: Math.floor(y / WORLD.tileSize) };
}

function run(world: World, seconds: number, check?: () => void): void {
  const ticks = Math.round(seconds / STEP);
  for (let i = 0; i < ticks; i++) {
    updateUnits(world, STEP);
    check?.();
  }
}

describe('Движение юнитов', () => {
  it('пехота проходит 1 клетку/сек, кавалерия быстрее', () => {
    const worldInf = emptyWorld();
    const infantry = spawnUnit(worldInf, 'player', 'infantry', 20, 20);
    const startX = infantry.x;
    applyCommand(worldInf, { type: 'move', player: 'player', unitIds: [infantry.id], col: 25, row: 20 });
    run(worldInf, 1);

    const worldCav = emptyWorld();
    const cavalry = spawnUnit(worldCav, 'player', 'cavalry', 20, 20);
    const cavStartX = cavalry.x;
    applyCommand(worldCav, { type: 'move', player: 'player', unitIds: [cavalry.id], col: 25, row: 20 });
    run(worldCav, 1);

    const infTiles = (infantry.x - startX) / WORLD.tileSize;
    const cavTiles = (cavalry.x - cavStartX) / WORLD.tileSize;
    expect(infTiles).toBeCloseTo(UNITS.infantry.speedTilesPerSec, 1);
    expect(cavTiles).toBeCloseTo(UNITS.cavalry.speedTilesPerSec, 1);
    expect(cavTiles).toBeGreaterThan(infTiles);
  });

  it('доходит до центра целевой клетки и снимает цель', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'archer', 20, 20);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 23, row: 20 });
    run(world, 6);

    expect(unit.destination).toBeUndefined();
    expect(unit.x).toBeCloseTo((23 + 0.5) * WORLD.tileSize, 5);
    expect(unit.y).toBeCloseTo((20 + 0.5) * WORLD.tileSize, 5);
  });

  it('пересекает реку только по мосту и не встаёт на воду/лес', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'cavalry', 54, 61);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 64, row: 61 });

    let sawBridgeCrossing = false;
    run(world, 8, () => {
      // Расталкивания нет (один юнит), проверяем, что центр всегда на проходимой клетке.
      const tile = tileOf(unit.x, unit.y);
      expect(isWalkable(world.map, tile.col, tile.row, world.blockedTiles)).toBe(true);
      if (tile.col >= 58 && tile.col <= 61) sawBridgeCrossing = true;
    });

    expect(sawBridgeCrossing).toBe(true);
    expect(unit.destination).toBeUndefined();
    expect(tileOf(unit.x, unit.y)).toEqual({ col: 64, row: 61 });
  });

  it('обходит постройки базы (не проходит сквозь стену)', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'cavalry', 10, 60);
    // Цель — за стеной базы с другой стороны: кратчайший путь через стену запрещён.
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 16, row: 66 });

    run(world, 12, () => {
      const tile = tileOf(unit.x, unit.y);
      expect(isWalkable(world.map, tile.col, tile.row, world.blockedTiles)).toBe(true);
    });

    expect(unit.destination).toBeUndefined();
    expect(tileOf(unit.x, unit.y)).toEqual({ col: 16, row: 66 });
  });

  it('цель на краю карты: достигает центра клетки у границы', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'cavalry', 2, 2);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 0, row: 0 });
    run(world, 3);

    expect(unit.destination).toBeUndefined();
    expect(unit.x).toBeCloseTo(0.5 * WORLD.tileSize, 5);
    expect(unit.y).toBeCloseTo(0.5 * WORLD.tileSize, 5);
  });
});

describe('Расталкивание юнитов', () => {
  it('разводит двух юнитов из одной точки и оставляет их на проходимых клетках', () => {
    const world = emptyWorld();
    const a = spawnUnit(world, 'player', 'infantry', 20, 20);
    const b = spawnUnit(world, 'player', 'infantry', 20, 20);
    const minDist = (UNITS.infantry.radiusTiles * 2) * WORLD.tileSize;

    run(world, 2, () => {
      for (const unit of [a, b]) {
        const tile = tileOf(unit.x, unit.y);
        expect(isWalkable(world.map, tile.col, tile.row, world.blockedTiles)).toBe(true);
      }
    });

    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    expect(distance).toBeGreaterThan(minDist * 0.9);
    expect(distance).toBeLessThanOrEqual(minDist + 0.01);
  });

  it('не выталкивает юнитов в непроходимые клетки у стены', () => {
    const world = emptyWorld();
    // (7,64) — равнина слева от башни игрока (8,64).
    const a = spawnUnit(world, 'player', 'infantry', 7, 64);
    const b = spawnUnit(world, 'player', 'infantry', 7, 64);

    run(world, 2, () => {
      for (const unit of [a, b]) {
        const tile = tileOf(unit.x, unit.y);
        expect(isWalkable(world.map, tile.col, tile.row, world.blockedTiles)).toBe(true);
      }
    });
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.1 * WORLD.tileSize);
  });
});

describe('Встречное движение', () => {
  it('два юнита точно навстречу друг другу расходятся и доходят', () => {
    const world = emptyWorld();
    const a = spawnUnit(world, 'player', 'infantry', 20, 30);
    const b = spawnUnit(world, 'player', 'infantry', 28, 30);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [a.id], col: 28, row: 30 });
    applyCommand(world, { type: 'move', player: 'player', unitIds: [b.id], col: 20, row: 30 });
    run(world, 15);
    expect(a.destination).toBeUndefined();
    expect(b.destination).toBeUndefined();
  });
});

describe('Прибытие в толпе', () => {
  const GOAL = { col: 30, row: 45 };
  const MIX: readonly UnitType[] = ['siege', 'infantry', 'archer', 'siege', 'cavalry'];

  function distanceToGoal(unit: Unit): number {
    return Math.hypot(unit.x / WORLD.tileSize - (GOAL.col + 0.5), unit.y / WORLD.tileSize - (GOAL.row + 0.5));
  }

  /** Держать юнита на месте: так продвижения к цели заведомо нет. */
  function runPinned(world: World, unit: Unit, seconds: number): void {
    const { x, y } = unit;
    run(world, seconds, () => {
      unit.x = x;
      unit.y = y;
    });
  }

  for (const type of ['move', 'attackMove'] as const) {
    for (const size of [10, 15, 20, 60]) {
      it(`${size} разных юнитов с приказом ${type} в одну клетку завершают его`, () => {
        const world = emptyWorld();
        const unitIds = Array.from(
          { length: size },
          (_, i) => spawnUnit(world, 'player', MIX[i % MIX.length], 20 + (i % 8), 50 + Math.floor(i / 8)).id,
        );
        applyCommand(world, { type, player: 'player', unitIds, ...GOAL });
        for (let i = 0; i < 40 / STEP; i++) updateWorld(world, STEP);
        for (const unit of world.units) {
          expect(unit.destination).toBeUndefined();
          expect(unit.attackMove).toBe(false);
          expect(distanceToGoal(unit)).toBeLessThan(UNIT_MOVEMENT.settleRadiusTiles);
        }
      });
    }
  }

  it('двое, пришедшие к цели с разных сторон, не держат друг друга', () => {
    const world = emptyWorld();
    const unitIds = [
      spawnUnit(world, 'player', 'siege', GOAL.col - 4, GOAL.row).id,
      spawnUnit(world, 'player', 'siege', GOAL.col + 4, GOAL.row).id,
    ];
    applyCommand(world, { type: 'move', player: 'player', unitIds, ...GOAL });
    run(world, 10);
    for (const unit of world.units) {
      expect(unit.destination).toBeUndefined();
      expect(distanceToGoal(unit)).toBeLessThan(1);
    }
  });

  it('занятая цель за рекой не «рядом»: юнит обходит по мосту', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', 62, 50);
    const unit = spawnUnit(world, 'player', 'cavalry', 57, 50);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 62, row: 50 });
    run(world, 25);
    expect(unit.destination).toBeUndefined();
    expect(unit.x / WORLD.tileSize).toBeGreaterThan(62 - 1);
  });

  it('задержка у свободной цели приказ не снимает, у занятой — снимает', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', GOAL.col - 2, GOAL.row);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], ...GOAL });
    runPinned(world, unit, UNIT_MOVEMENT.settleSec * 3);
    expect(unit.destination).toEqual(GOAL);
    spawnUnit(world, 'player', 'infantry', GOAL.col, GOAL.row);
    runPinned(world, unit, 0.1);
    expect(unit.destination).toBeUndefined();
  });

  it('дальше settleRadiusTiles и в погоне приказ не снимается', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', GOAL.col, GOAL.row);
    const far = spawnUnit(world, 'player', 'infantry', GOAL.col - UNIT_MOVEMENT.settleRadiusTiles - 1, GOAL.row);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [far.id], ...GOAL });
    runPinned(world, far, UNIT_MOVEMENT.settleSec * 3);
    expect(far.destination).toEqual(GOAL);
    const chaser = spawnUnit(world, 'player', 'infantry', GOAL.col + 2, GOAL.row);
    chaser.usePath = true;
    chaser.destination = { ...GOAL };
    runPinned(world, chaser, UNIT_MOVEMENT.settleSec * 3);
    expect(chaser.destination).toEqual(GOAL);
  });

  it('новый приказ начинает отсчёт заново', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', GOAL.col, GOAL.row);
    const unit = spawnUnit(world, 'player', 'infantry', GOAL.col - 2, GOAL.row);
    const order: Command = { type: 'move', player: 'player', unitIds: [unit.id], ...GOAL };
    applyCommand(world, order);
    runPinned(world, unit, UNIT_MOVEMENT.settleSec * 0.8);
    applyCommand(world, order);
    runPinned(world, unit, UNIT_MOVEMENT.settleSec * 0.8);
    expect(unit.destination).toEqual(GOAL);
  });
});

describe('Много разных целей', () => {
  /** groups групп по size юнитов, у каждой своя цель. */
  function orderGroups(world: World, groups: number, size: number): void {
    for (let g = 0; g < groups; g++) {
      const unitIds: number[] = [];
      for (let i = 0; i < size; i++) {
        const n = g * size + i;
        unitIds.push(spawnUnit(world, 'player', 'infantry', 16 + (n % 10), 24 + Math.floor(n / 10)).id);
      }
      applyCommand(world, { type: 'move', player: 'player', unitIds, col: 28 + g, row: 45 });
    }
  }

  it('поля групп не вытесняют друг друга: каждое строится один раз', () => {
    const world = emptyWorld();
    const groups = PATHFINDING.flowFieldCacheSize + 5;
    orderGroups(world, groups, PATHFINDING.flowFieldMinGroup);
    updateUnits(world, STEP);
    expect(world.fieldCache.count()).toBe(groups);
    const fields = Array.from({ length: groups }, (_, g) =>
      world.fieldCache.get({ col: 28 + g, row: 45 }, world.blockedTiles),
    );
    run(world, 0.5);
    fields.forEach((field, g) => {
      expect(world.fieldCache.get({ col: 28 + g, row: 45 }, world.blockedTiles)).toBe(field);
    });
  });

  it('одиночные приказы идут по своему маршруту, построенному один раз, и доходят', () => {
    const world = emptyWorld();
    orderGroups(world, 20, 1);
    updateUnits(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
    const paths = world.units.map((unit) => unit.path);
    expect(paths.every((path) => path !== undefined)).toBe(true);
    run(world, 0.2);
    world.units.forEach((unit, i) => expect(unit.path).toBe(paths[i]));
    run(world, 60);
    expect(world.units.every((unit) => unit.destination === undefined)).toBe(true);
    world.units.forEach((unit, i) => {
      expect(Math.hypot(unit.x / WORLD.tileSize - (28.5 + i), unit.y / WORLD.tileSize - 45.5)).toBeLessThan(1.5);
    });
  });

  it('атака-движение одиночки не строит маршрут заново каждый тик', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 20, 30);
    applyCommand(world, { type: 'attackMove', player: 'player', unitIds: [unit.id], col: 30, row: 30 });
    updateUnits(world, STEP);
    const path = unit.path;
    expect(path).not.toBeUndefined();
    for (let i = 0; i < 10; i++) {
      updateCombat(world, STEP);
      updateUnits(world, STEP);
    }
    expect(unit.path).toBe(path);
  });
});

describe('Постройка на пути', () => {
  for (const chase of [true, false]) {
    it(`юнит обходит здание, поставленное на маршруте (${chase ? 'погоня' : 'приказ'})`, () => {
      const world = emptyWorld();
      const unit = spawnUnit(world, 'player', 'infantry', 20, 30);
      unit.usePath = chase;
      unit.destination = { col: 30, row: 30 };
      run(world, 0.2);
      createBuildingSite(world, 'ai', 'barracks', 23, 30);
      run(world, 20, () => {
        const { col, row } = tileOf(unit.x, unit.y);
        expect(isWalkable(world.map, col, row, world.blockedTiles)).toBe(true);
      });
      expect(tileOf(unit.x, unit.y)).toEqual({ col: 30, row: 30 });
    });
  }

  it('здание на точке приказа: группа доходит до соседней клетки', () => {
    const world = emptyWorld();
    const ids = Array.from({ length: 5 }, (_, i) => spawnUnit(world, 'player', 'infantry', 20, 28 + i).id);
    applyCommand(world, { type: 'attackMove', player: 'player', unitIds: ids, col: 28, row: 30 });
    run(world, 0.2);
    createBuildingSite(world, 'ai', 'barracks', 28, 30);
    run(world, 20);
    for (const unit of world.units) {
      expect(Math.hypot(unit.x / WORLD.tileSize - 28.5, unit.y / WORLD.tileSize - 30.5)).toBeLessThan(3);
    }
  });
});

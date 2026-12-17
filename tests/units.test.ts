import { describe, expect, it } from 'vitest';
import { SIMULATION, UNITS, WORLD } from '../src/game/constants';
import { createMap, isWalkable } from '../src/game/map';
import { applyCommand, createWorld, spawnUnit, type World } from '../src/game/world';
import { updateUnits } from '../src/game/units';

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

    expect(unit.destination).toBeNull();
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
    expect(unit.destination).toBeNull();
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

    expect(unit.destination).toBeNull();
    expect(tileOf(unit.x, unit.y)).toEqual({ col: 16, row: 66 });
  });

  it('цель на краю карты: достигает центра клетки у границы', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'cavalry', 2, 2);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 0, row: 0 });
    run(world, 3);

    expect(unit.destination).toBeNull();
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

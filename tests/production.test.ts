import { describe, expect, it } from 'vitest';
import { ECONOMY, PRODUCTION, SIMULATION, UNITS, WORLD } from '../src/game/constants';
import { createMap } from '../src/game/map';
import { cancelRecruit, gateCells, queueRecruit, updateProduction } from '../src/game/production';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';

const STEP = SIMULATION.stepSec;

function emptyWorld(): World {
  return createWorld(createMap());
}

function runProduction(world: World, seconds: number): void {
  const ticks = Math.round(seconds / STEP);
  for (let i = 0; i < ticks; i++) updateProduction(world, STEP);
}

function tileOf(x: number, y: number): { col: number; row: number } {
  return { col: Math.floor(x / WORLD.tileSize), row: Math.floor(y / WORLD.tileSize) };
}

describe('Очередь найма', () => {
  it('ставит заказ, списывая стоимость сразу', () => {
    const world = emptyWorld();
    expect(queueRecruit(world, 'player', 'infantry')).toBe(true);
    expect(world.gold.player).toBe(ECONOMY.startingGold - UNITS.infantry.cost);
    expect(world.queues.player.orders).toEqual(['infantry']);
  });

  it('не ставит заказ без золота', () => {
    const world = emptyWorld();
    world.gold.player = UNITS.cavalry.cost - 1;
    expect(queueRecruit(world, 'player', 'cavalry')).toBe(false);
    expect(world.gold.player).toBe(UNITS.cavalry.cost - 1);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('не ставит заказ в полную очередь (5 заказов)', () => {
    const world = emptyWorld();
    world.gold.player = 10_000;
    for (let i = 0; i < PRODUCTION.queueSize; i++) {
      expect(queueRecruit(world, 'player', 'infantry')).toBe(true);
    }
    expect(queueRecruit(world, 'player', 'infantry')).toBe(false);
    expect(world.queues.player.orders).toHaveLength(PRODUCTION.queueSize);
  });

  it('не ставит заказ без замка', () => {
    const world = emptyWorld();
    world.buildings = world.buildings.filter((b) => !(b.owner === 'player' && b.kind === 'castle'));
    expect(queueRecruit(world, 'player', 'infantry')).toBe(false);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('отмена не-текущего заказа возвращает 100% стоимости, текущий не отменяется', () => {
    const world = emptyWorld();
    queueRecruit(world, 'player', 'infantry'); // 10
    queueRecruit(world, 'player', 'archer'); // 25
    expect(world.gold.player).toBe(25);

    expect(cancelRecruit(world, 'player', 0)).toBe(false);
    expect(cancelRecruit(world, 'player', 5)).toBe(false);
    expect(cancelRecruit(world, 'player', 2)).toBe(false);

    expect(cancelRecruit(world, 'player', 1)).toBe(true);
    expect(world.queues.player.orders).toEqual(['infantry']);
    expect(world.gold.player).toBe(50);
  });
});

describe('Производство юнитов', () => {
  it('выпускает заказ через время найма на клетке прохода у замка', () => {
    const world = emptyWorld();
    queueRecruit(world, 'player', 'infantry');
    runProduction(world, UNITS.infantry.buildTimeSec - 0.1);
    expect(world.units).toHaveLength(0);

    runProduction(world, 0.2);
    expect(world.units).toHaveLength(1);
    const unit = world.units[0];
    expect(unit.owner).toBe('player');
    expect(unit.type).toBe('infantry');
    expect(unit.hp).toBe(UNITS.infantry.hp);
    expect(gateCells('player').map((c) => `${c.col},${c.row}`)).toContain(
      `${tileOf(unit.x, unit.y).col},${tileOf(unit.x, unit.y).row}`,
    );
    expect(world.queues.player.orders).toEqual([]);
    expect(world.queues.player.progressSec).toBe(0);
  });

  it('обрабатывает очередь последовательно', () => {
    const world = emptyWorld();
    queueRecruit(world, 'player', 'infantry');
    queueRecruit(world, 'player', 'archer');

    runProduction(world, UNITS.infantry.buildTimeSec + 0.05);
    expect(world.units.map((u) => u.type)).toEqual(['infantry']);
    expect(world.queues.player.orders).toEqual(['archer']);

    runProduction(world, UNITS.archer.buildTimeSec + 0.05);
    expect(world.units.map((u) => u.type)).toEqual(['infantry', 'archer']);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('выбирает свободную клетку прохода, если первая занята', () => {
    const world = emptyWorld();
    const cells = gateCells('player');
    spawnUnit(world, 'player', 'infantry', cells[0].col, cells[0].row);
    queueRecruit(world, 'player', 'infantry');
    runProduction(world, UNITS.infantry.buildTimeSec + 0.05);

    expect(world.units).toHaveLength(2);
    const spawned = world.units[1];
    expect(tileOf(spawned.x, spawned.y)).toEqual({ col: cells[1].col, row: cells[1].row });
  });

  it('при лимите армии 60 очередь ждёт освобождения слота (стоимость уже списана)', () => {
    const world = emptyWorld();
    for (let i = 0; i < ECONOMY.armyLimit; i++) {
      spawnUnit(world, 'player', 'infantry', 20, 20);
    }
    world.gold.player = 1000;
    queueRecruit(world, 'player', 'infantry');
    expect(world.gold.player).toBe(1000 - UNITS.infantry.cost);

    runProduction(world, UNITS.infantry.buildTimeSec + 1);
    expect(world.units).toHaveLength(ECONOMY.armyLimit);
    expect(world.queues.player.orders).toEqual(['infantry']);
    expect(world.queues.player.waitingForSlot).toBe(true);
    expect(world.queues.player.progressSec).toBe(UNITS.infantry.buildTimeSec);

    world.units.pop();
    runProduction(world, STEP);
    expect(world.units).toHaveLength(ECONOMY.armyLimit);
    expect(world.queues.player.orders).toEqual([]);
    expect(world.queues.player.waitingForSlot).toBe(false);
  });

  it('очереди игрока и AI независимы, AI выпускает у своего прохода', () => {
    const world = emptyWorld();
    world.gold.ai = 1000;
    queueRecruit(world, 'player', 'infantry');
    queueRecruit(world, 'ai', 'siege');
    runProduction(world, UNITS.siege.buildTimeSec + 0.05);

    const playerUnits = world.units.filter((u) => u.owner === 'player');
    const aiUnits = world.units.filter((u) => u.owner === 'ai');
    expect(playerUnits).toHaveLength(1);
    expect(aiUnits).toHaveLength(1);
    expect(tileOf(aiUnits[0].x, aiUnits[0].y)).toEqual({
      col: gateCells('ai')[0].col,
      row: gateCells('ai')[0].row,
    });
  });

  it('приказ recruit и cancelRecruit работают через applyCommand/updateWorld', () => {
    const world = emptyWorld();
    applyCommand(world, { type: 'recruit', player: 'player', unitType: 'infantry' });
    expect(world.gold.player).toBe(50);
    expect(world.queues.player.orders).toEqual(['infantry']);

    applyCommand(world, { type: 'recruit', player: 'player', unitType: 'archer' });
    applyCommand(world, { type: 'cancelRecruit', player: 'player', slotIndex: 1 });
    expect(world.gold.player).toBe(50);
    expect(world.queues.player.orders).toEqual(['infantry']);

    const ticks = Math.round((UNITS.infantry.buildTimeSec + 0.1) / STEP);
    for (let i = 0; i < ticks; i++) updateWorld(world, STEP);
    expect(world.units).toHaveLength(1);
    expect(world.units[0].type).toBe('infantry');
  });
});

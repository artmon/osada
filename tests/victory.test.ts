import { describe, expect, it } from 'vitest';
import { ECONOMY, SIMULATION, UNITS } from '../src/game/constants';
import { updateCombat } from '../src/game/combat';
import { createMap, tileIndex } from '../src/game/map';
import { updateProduction } from '../src/game/production';
import { queueRecruit } from '../src/game/production';
import { setWinner, surrender } from '../src/game/simulation';
import type { Building } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';

const STEP = SIMULATION.stepSec;

function freshWorld(): World {
  return createWorld(createMap());
}

function castleOf(world: World, owner: 'player' | 'ai'): Building {
  const castle = world.buildings.find((b) => b.owner === owner && b.kind === 'castle');
  if (!castle) throw new Error('нет замка');
  return castle;
}

/** Убрать все постройки владельца, кроме замка, чтобы лучник мог подойти к замку. */
function openApproachToCastle(world: World, owner: 'player' | 'ai'): void {
  world.buildings = world.buildings.filter((b) => b.owner !== owner || b.kind === 'castle');
  world.blockedTiles.clear();
  for (const b of world.buildings) {
    for (let r = b.row; r < b.row + b.rows; r++) {
      for (let c = b.col; c < b.col + b.cols; c++) {
        world.blockedTiles.add(tileIndex(world.map, c, r));
      }
    }
  }
  world.fieldCache.clear();
}

describe('Победа и поражение', () => {
  it('разрушение замка AI даёт победу и останавливает симуляцию', () => {
    const world = freshWorld();
    const castle = castleOf(world, 'ai');
    openApproachToCastle(world, 'ai');
    castle.hp = 10;
    const spawnCol = castle.col + 1;
    const spawnRow = castle.row - 1;
    const archer = spawnUnit(world, 'player', 'archer', spawnCol, spawnRow);
    expect(world.outcome).toBe('playing');

    for (let i = 0; i < 120 && world.outcome === 'playing'; i++) updateCombat(world, STEP);
    expect(world.outcome).toBe('victory');
    expect(world.outcomeAtSec).toBe(world.timeSec);
    expect(world.buildings.includes(castle)).toBe(false);
    expect(archer.hp).toBeGreaterThan(0);
  });

  it('разрушение своего замка даёт поражение', () => {
    const world = freshWorld();
    const castle = castleOf(world, 'player');
    openApproachToCastle(world, 'player');
    castle.hp = 10;
    spawnUnit(world, 'ai', 'archer', castle.col + 1, castle.row - 1);
    for (let i = 0; i < 120 && world.outcome === 'playing'; i++) updateCombat(world, STEP);
    expect(world.outcome).toBe('defeat');
  });

  it('после завершения партии время, золото и приказы заморожены', () => {
    const world = freshWorld();
    const unit = spawnUnit(world, 'player', 'cavalry', 30, 25);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 35, row: 25 });
    updateWorld(world, STEP);
    const timeBefore = world.timeSec;
    const goldBefore = world.gold.player;
    setWinner(world, 'player');
    expect(world.outcomeAtSec).toBe(timeBefore);

    const xBefore = unit.x;
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 20, row: 25 });
    applyCommand(world, { type: 'recruit', player: 'player', unitType: 'infantry' });
    for (let i = 0; i < 60; i++) updateWorld(world, STEP);
    expect(world.timeSec).toBe(timeBefore);
    expect(world.gold.player).toBe(goldBefore);
    expect(unit.x).toBe(xBefore);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('«Сдаться» сразу завершает партию поражением', () => {
    const world = freshWorld();
    spawnUnit(world, 'player', 'infantry', 30, 25);
    applyCommand(world, { type: 'surrender', player: 'player' });
    expect(world.outcome).toBe('defeat');
    expect(world.outcomeAtSec).toBe(0);
  });

  it('повторная сдача/исход не меняют уже зафиксированный результат', () => {
    const world = freshWorld();
    world.timeSec = 42;
    setWinner(world, 'player');
    surrender(world, 'player');
    expect(world.outcome).toBe('victory');
    expect(world.outcomeAtSec).toBe(42);
  });

  it('«Ещё раз»: новый мир с той же карты начинает партию заново', () => {
    const map = createMap();
    const first = createWorld(map);
    setWinner(first, 'ai');
    first.stats.player.produced = 7;
    const second = createWorld(map);
    expect(second.outcome).toBe('playing');
    expect(second.outcomeAtSec).toBeUndefined();
    expect(second.timeSec).toBe(0);
    expect(second.stats.player).toEqual({ produced: 0, lost: 0, goldSpent: 0 });
    expect(second.stats.ai).toEqual({ produced: 0, lost: 0, goldSpent: 0 });
    expect(second.winner).toBeUndefined();
    expect(second.units).toHaveLength(0);
    expect(second.fades).toHaveLength(0);
    expect(second.gold.player).toBe(ECONOMY.startingGold);
  });
});

describe('Статистика партии', () => {
  it('учитывает потраченное золото (с учётом возврата), произведённых и потерянных юнитов', () => {
    const world = freshWorld();
    world.gold.player = 1000;
    queueRecruit(world, 'player', 'infantry'); // 10
    queueRecruit(world, 'player', 'archer'); // 25
    expect(world.stats.player.goldSpent).toBe(UNITS.infantry.cost + UNITS.archer.cost);

    // Отмена не-текущего заказа возвращает золото и уменьшает счётчик трат.
    applyCommand(world, { type: 'cancelRecruit', player: 'player', slotIndex: 1 });
    expect(world.stats.player.goldSpent).toBe(UNITS.infantry.cost);

    const ticks = Math.round(UNITS.infantry.buildTimeSec / STEP) + 1;
    for (let i = 0; i < ticks; i++) updateProduction(world, STEP);
    expect(world.stats.player.produced).toBe(1);

    const victim = world.units.find((u) => u.owner === 'player');
    expect(victim).toBeDefined();
    if (victim) victim.hp = 0;
    updateCombat(world, STEP);
    expect(world.stats.player.lost).toBe(1);
  });
});

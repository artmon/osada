import { describe, expect, it } from 'vitest';
import { ECONOMY, MAP_LAYOUT, WORLD } from '../src/game/constants';
import { recomputeControl, updateEconomy } from '../src/game/economy';
import { createMap } from '../src/game/map';
import { createWorld, spawnUnit, type World } from '../src/game/world';

function emptyWorld(): World {
  return createWorld(createMap());
}

function run(world: World, seconds: number): void {
  const step = 1 / 30;
  const ticks = Math.round(seconds / step);
  for (let i = 0; i < ticks; i++) updateEconomy(world, step);
}

const VEIN = MAP_LAYOUT.veins[0];

describe('Экономика', () => {
  it('старт: 60 золота, доход замка 5/сек, жилы нейтральны', () => {
    const world = emptyWorld();
    expect(world.gold).toEqual({ player: ECONOMY.startingGold, ai: ECONOMY.startingGold });
    expect(world.incomePerSec).toEqual({ player: ECONOMY.castleIncomePerSec, ai: ECONOMY.castleIncomePerSec });
    expect(world.veins.every((v) => v.controller === undefined)).toBe(true);
  });

  it('замок приносит золото по ставке ECONOMY.castleIncomePerSec обоим игрокам', () => {
    const world = emptyWorld();
    run(world, 2);
    expect(world.gold.player).toBeCloseTo(ECONOMY.startingGold + ECONOMY.castleIncomePerSec * 2, 5);
    expect(world.gold.ai).toBeCloseTo(ECONOMY.startingGold + ECONOMY.castleIncomePerSec * 2, 5);
  });

  it('свой юнит в радиусе 2 клеток захватывает жилу и даёт доход жилы', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 2);
    run(world, ECONOMY.controlIntervalSec);

    const vein = world.veins[0];
    expect(vein.controller).toBe('player');
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec + ECONOMY.veinIncomePerSec);
    expect(world.incomePerSec.ai).toBe(ECONOMY.castleIncomePerSec);

    const before = world.gold.player;
    run(world, 1);
    expect(world.gold.player - before).toBeCloseTo(world.incomePerSec.player, 5);
  });

  it('граница радиуса 2 клетки включительно, чуть дальше — уже нет', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 2);
    recomputeControl(world);
    expect(world.veins[0].controller).toBe('player');

    unit.y += 0.01;
    recomputeControl(world);
    expect(world.veins[0].controller).toBeUndefined();
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec);
  });

  it('юниты обоих игроков в радиусе — жила нейтральна, доход не идёт', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 1);
    spawnUnit(world, 'ai', 'infantry', VEIN.col + 1, VEIN.row);
    recomputeControl(world);

    expect(world.veins[0].controller).toBeUndefined();
    expect(world.incomePerSec).toEqual({
      player: ECONOMY.castleIncomePerSec,
      ai: ECONOMY.castleIncomePerSec,
    });
  });

  it('два юнита у разных жил дают +20/сек', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', MAP_LAYOUT.veins[0].col, MAP_LAYOUT.veins[0].row + 1);
    spawnUnit(world, 'player', 'archer', MAP_LAYOUT.veins[1].col, MAP_LAYOUT.veins[1].row + 1);
    recomputeControl(world);

    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec + 2 * ECONOMY.veinIncomePerSec);
    expect(world.veins[0].controller).toBe('player');
    expect(world.veins[1].controller).toBe('player');
  });

  it('уход юнита из радиуса снимает контроль при следующем пересчёте', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 1);
    recomputeControl(world);
    expect(world.veins[0].controller).toBe('player');

    unit.x = (VEIN.col + 10) * WORLD.tileSize;
    recomputeControl(world);
    expect(world.veins[0].controller).toBeUndefined();
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec);
  });

  it('контроль пересчитывается раз в 0.5 с, а не каждый тик', () => {
    const world = emptyWorld();
    spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 1);
    // До первого пересчёта (0.5 с) жила ещё нейтральна.
    updateEconomy(world, 0.25);
    expect(world.veins[0].controller).toBeUndefined();
    updateEconomy(world, 0.25);
    expect(world.veins[0].controller).toBe('player');
  });

  it('без замка игрок не получает базовый доход замка', () => {
    const world = emptyWorld();
    world.buildings = world.buildings.filter((b) => !(b.owner === 'player' && b.kind === 'castle'));
    recomputeControl(world);
    expect(world.incomePerSec.player).toBe(0);
    expect(world.incomePerSec.ai).toBe(ECONOMY.castleIncomePerSec);
  });

  it('жила контролируется живым юнитом (hp > 0)', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', VEIN.col, VEIN.row + 1);
    unit.hp = 0;
    recomputeControl(world);
    expect(world.veins[0].controller).toBeUndefined();
  });
});

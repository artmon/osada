import { describe, expect, it } from 'vitest';
import { createAiState, updateAi } from '../src/game/ai';
import { ECONOMY, MAP_LAYOUT, PRODUCTION, SIMULATION, UNITS, WORLD } from '../src/game/constants';
import { createMap } from '../src/game/map';
import type { Command, PlayerId, UnitType } from '../src/game/types';
import { applyCommand, createWorld, updateWorld, type World } from '../src/game/world';

const STEP = SIMULATION.stepSec;

/** Инварианты мира: живые юниты в границах, уникальные id, лимиты армии и очередей. */
function checkInvariants(world: World): void {
  const seen = new Set<number>();
  const aliveByOwner: Record<PlayerId, number> = { player: 0, ai: 0 };
  for (const unit of world.units) {
    if (unit.hp <= 0) throw new Error(`юнит ${unit.id} с hp ${unit.hp} не удалён из мира`);
    if (seen.has(unit.id)) throw new Error(`дублирующийся id юнита ${unit.id}`);
    seen.add(unit.id);
    if (!Number.isFinite(unit.x) || !Number.isFinite(unit.y)) {
      throw new Error(`нечисловые координаты юнита ${unit.id}`);
    }
    if (unit.x < 0 || unit.y < 0 || unit.x > WORLD.width || unit.y > WORLD.height) {
      throw new Error(`юнит ${unit.id} вне карты: (${unit.x}, ${unit.y})`);
    }
    aliveByOwner[unit.owner]++;
  }
  if (aliveByOwner.player > ECONOMY.armyLimit || aliveByOwner.ai > ECONOMY.armyLimit) {
    throw new Error(`превышен лимит армии: игрок ${aliveByOwner.player}, ИИ ${aliveByOwner.ai}`);
  }
  if (
    world.queues.player.orders.length > PRODUCTION.queueSize ||
    world.queues.ai.orders.length > PRODUCTION.queueSize
  ) {
    throw new Error('превышен размер очереди производства');
  }
}

/** Клетка снаружи ворот базы (со стороны центра карты) — цель атака-движения игрока. */
function outsideGateCell(owner: PlayerId): { col: number; row: number } {
  const base = MAP_LAYOUT.bases[owner];
  const direction = base.gate.row > base.castle.row ? 1 : -1;
  return { col: base.gate.col, row: base.gate.row + direction };
}

function runMatch(options: { scriptedPlayer: boolean; limitSec: number }) {
  const world = createWorld(createMap());
  const ai = createAiState(world, 'ai');
  const maxTicks = Math.ceil(options.limitSec / STEP);
  const target = outsideGateCell('ai');
  const recruitTypes: UnitType[] = ['infantry', 'archer', 'infantry', 'cavalry'];
  const minRecruitCost = Math.min(...recruitTypes.map((type) => UNITS[type].cost));
  let recruitIndex = 0;
  let nextRecruitAt = 0;
  let nextAttackAt = 90;
  let ticks = 0;

  while (world.outcome === 'playing' && ticks < maxTicks) {
    for (const command of updateAi(world, ai, STEP)) applyCommand(world, command);

    if (options.scriptedPlayer) {
      if (world.timeSec >= nextRecruitAt) {
        nextRecruitAt = world.timeSec + 2;
        while (
          world.queues.player.orders.length < PRODUCTION.queueSize &&
          world.gold.player >= minRecruitCost
        ) {
          const type = recruitTypes[recruitIndex % recruitTypes.length];
          applyCommand(world, { type: 'recruit', player: 'player', unitType: type });
          recruitIndex++;
        }
      }
      if (world.timeSec >= nextAttackAt) {
        nextAttackAt = world.timeSec + 60;
        const ids = world.units
          .filter((unit) => unit.owner === 'player' && unit.hp > 0)
          .map((unit) => unit.id);
        if (ids.length >= 8) {
          const command: Command = {
            type: 'attackMove',
            player: 'player',
            unitIds: ids,
            col: target.col,
            row: target.row,
          };
          applyCommand(world, command);
        }
      }
    }

    updateWorld(world, STEP);
    checkInvariants(world);
    ticks++;
  }

  return { world, ticks, maxTicks };
}

describe('Полная партия с ИИ', () => {
  it('ИИ против бездействующего игрока завершает партию за 8–15 минут', () => {
    const { world, maxTicks } = runMatch({ scriptedPlayer: false, limitSec: 15 * 60 });

    expect(world.outcome).toBe('defeat');
    expect(world.outcomeAtSec).not.toBeNull();
    expect(world.timeSec).toBeGreaterThanOrEqual(8 * 60);
    expect(world.timeSec).toBeLessThanOrEqual(15 * 60);
    expect(maxTicks).toBeGreaterThan(0);
    const playerCastleAlive = world.buildings.some(
      (building) => building.owner === 'player' && building.kind === 'castle' && building.hp > 0,
    );
    expect(playerCastleAlive).toBe(false);
  }, 30_000);

  it('против скриптового игрока партия доходит до исхода без утечек юнитов', () => {
    const limitSec = 20 * 60;
    const { world, ticks, maxTicks } = runMatch({ scriptedPlayer: true, limitSec });
    expect(world.outcome).not.toBe('playing');
    expect(ticks).toBeLessThanOrEqual(maxTicks);
    expect(world.outcomeAtSec).not.toBeNull();

    // После исхода мир не меняется: команды не применяются, юниты не размножаются.
    const unitsAfterOutcome = world.units.length;
    const buildingsAfterOutcome = world.buildings.length;
    for (let i = 0; i < 60; i++) {
      applyCommand(world, { type: 'recruit', player: 'player', unitType: 'infantry' });
      applyCommand(world, { type: 'recruit', player: 'ai', unitType: 'infantry' });
      updateWorld(world, STEP);
    }
    expect(world.units.length).toBe(unitsAfterOutcome);
    expect(world.buildings.length).toBe(buildingsAfterOutcome);
    checkInvariants(world);
  }, 30_000);
});

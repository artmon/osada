import { describe, expect, it } from 'vitest';
import { createAiState, updateAi } from '../src/game/ai';
import { AI, MAP_LAYOUT, SIMULATION, WORLD } from '../src/game/constants';
import { createMap } from '../src/game/map';
import { gateCells } from '../src/game/production';
import type { Command, PlayerId, Unit, UnitType, Vein } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';

const TILE = WORLD.tileSize;

function freshWorld(): World {
  return createWorld(createMap());
}

function veinCoords(world: World, ids: number[]): Array<[number, number]> {
  return ids
    .map((id) => world.veins.find((vein) => vein.id === id))
    .filter((vein): vein is Vein => Boolean(vein))
    .map((vein) => [vein.col, vein.row] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function distanceToVein(unit: Unit, vein: Vein): number {
  return Math.hypot(unit.x - (vein.col + 0.5) * TILE, unit.y - (vein.row + 0.5) * TILE) / TILE;
}

function recruitType(commands: Command[]): UnitType | null {
  for (const command of commands) {
    if (command.type === 'recruit') return command.unitType;
  }
  return null;
}

describe('ИИ: цели и экономика', () => {
  it('выбирает ближайшую центральную и ближайшую к реке "свою" жилу для обеих сторон', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    expect(veinCoords(world, ai.targetVeinIds)).toEqual([
      [56, 16],
      [73, 35],
    ]);

    const playerAi = createAiState(world, 'player');
    expect(veinCoords(world, playerAi.targetVeinIds)).toEqual([
      [46, 44],
      [63, 63],
    ]);
  });

  it('первые 2 заказа — пехота; осада недоступна, пока армия меньше 6', () => {
    const fresh = freshWorld();
    const freshAi = createAiState(fresh, 'ai');
    fresh.gold.ai = 1000;
    const firstCommands = updateAi(fresh, freshAi, AI.thinkIntervalSec);
    expect(recruitType(firstCommands)).toBe('infantry');
    for (const command of firstCommands) applyCommand(fresh, command);
    const secondCommands = updateAi(fresh, freshAi, AI.thinkIntervalSec);
    expect(recruitType(secondCommands)).toBe('infantry');

    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 100;
    // Имитируем прошлые заказы, при которых следующей по долям должна быть осада.
    ai.totalOrders = 17;
    ai.orderCounts = { infantry: 8, archer: 5, cavalry: 4, siege: 0 };

    // Армии нет (0 живых + 0 в очереди) — осада запрещена.
    const noArmy = updateAi(world, ai, AI.thinkIntervalSec);
    expect(recruitType(noArmy)).not.toBe('siege');
    expect(recruitType(noArmy)).toBe('cavalry');

    // 6 юнитов армии — осада доступна и по долям выбирается именно она.
    for (let i = 0; i < 6; i++) spawnUnit(world, 'ai', 'infantry', 90 + i, 4);
    world.queues.ai.orders.length = 0;
    ai.totalOrders = 17;
    ai.orderCounts = { infantry: 8, archer: 5, cavalry: 4, siege: 0 };
    const withArmy = updateAi(world, ai, AI.thinkIntervalSec);
    expect(recruitType(withArmy)).toBe('siege');
  });

  it('если золота больше 150 и очередь пуста — заказывает осаду даже вопреки долям', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    for (let i = 0; i < 6; i++) spawnUnit(world, 'ai', 'infantry', 90 + i, 4);
    world.gold.ai = AI.richGold + 1;
    ai.totalOrders = 10;
    ai.orderCounts = { infantry: 10, archer: 0, cavalry: 0, siege: 0 };
    const commands = updateAi(world, ai, AI.thinkIntervalSec);
    expect(recruitType(commands)).toBe('siege');
  });

  it('доли заказов стремятся к 40/25/20/15', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    for (let i = 0; i < 6; i++) spawnUnit(world, 'ai', 'infantry', 90 + i, 4);
    const orders: UnitType[] = [];
    for (let i = 0; i < 20; i++) {
      world.gold.ai = 100; // меньше richGold — проверяем именно доли
      world.queues.ai.orders.length = 0;
      const commands = updateAi(world, ai, AI.thinkIntervalSec);
      const type = recruitType(commands);
      expect(type).not.toBeNull();
      if (type) orders.push(type);
      for (const command of commands) applyCommand(world, command);
      world.queues.ai.orders.length = 0;
    }
    expect(orders.slice(0, 2)).toEqual(['infantry', 'infantry']);
    const counts: Record<UnitType, number> = { infantry: 0, archer: 0, cavalry: 0, siege: 0 };
    for (const type of orders) counts[type]++;
    expect(Math.abs(counts.infantry - 8)).toBeLessThanOrEqual(1);
    expect(Math.abs(counts.archer - 5)).toBeLessThanOrEqual(1);
    expect(Math.abs(counts.cavalry - 4)).toBeLessThanOrEqual(1);
    expect(Math.abs(counts.siege - 3)).toBeLessThanOrEqual(1);
  });
});

describe('ИИ: защита и жилы', () => {
  it('защита базы: реакция 1.5–3 с, бойцы атакуют ближайшего к замку врага, осада отходит к воротам', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const enemy = spawnUnit(world, 'player', 'infantry', 98, 13);
    const infantry = spawnUnit(world, 'ai', 'infantry', 103, 13);
    const siege = spawnUnit(world, 'ai', 'siege', 104, 14);

    const step = SIMULATION.stepSec;
    let elapsed = 0;
    let reactionAt: number | null = null;
    for (let i = 0; i < Math.ceil(4 / step); i++) {
      const commands = updateAi(world, ai, step);
      for (const command of commands) {
        if (command.type === 'attackTarget' && command.unitIds.includes(infantry.id)) {
          if (reactionAt === null) reactionAt = elapsed;
        }
        applyCommand(world, command);
      }
      elapsed += step;
    }

    expect(reactionAt).not.toBeNull();
    if (reactionAt !== null) {
      expect(reactionAt).toBeGreaterThanOrEqual(AI.reactionMinSec - step);
      expect(reactionAt).toBeLessThanOrEqual(AI.reactionMaxSec + step);
    }
    expect(infantry.attackTargetId).toBe(enemy.id);
    expect(siege.attackTargetId).toBeNull();
    const gate = gateCells('ai')[0];
    expect(siege.destination).toEqual({ col: gate.col, row: gate.row });
  });

  it('держит по 2 стрелка/пехотинца у каждой из двух жил', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const units = [
      spawnUnit(world, 'ai', 'infantry', 90, 4),
      spawnUnit(world, 'ai', 'infantry', 91, 4),
      spawnUnit(world, 'ai', 'archer', 92, 4),
      spawnUnit(world, 'ai', 'archer', 93, 4),
    ];
    const commands = updateAi(world, ai, AI.thinkIntervalSec);
    for (const command of commands) applyCommand(world, command);

    const veins = ai.targetVeinIds
      .map((id) => world.veins.find((vein) => vein.id === id))
      .filter((vein): vein is Vein => Boolean(vein));
    expect(veins).toHaveLength(2);
    const step = SIMULATION.stepSec;
    for (let i = 0; i < Math.ceil(80 / step); i++) updateWorld(world, step);
    for (const vein of veins) {
      const guards = units.filter((unit) => distanceToVein(unit, vein) <= AI.veinGuardRadiusTiles + 1e-6);
      expect(guards).toHaveLength(AI.veinGuardsMin);
      expect(vein.controller).toBe('ai');
    }
  });

  it('возвращает захваченную врагом жилу отрядом из 4 свободных юнитов', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const vein = world.veins.find((v) => v.id === ai.targetVeinIds[0]);
    if (!vein) throw new Error('нет целевой жилы');
    vein.controller = 'player';

    const squad = [
      spawnUnit(world, 'ai', 'infantry', 90, 4),
      spawnUnit(world, 'ai', 'infantry', 91, 4),
      spawnUnit(world, 'ai', 'cavalry', 92, 4),
      spawnUnit(world, 'ai', 'archer', 93, 4),
    ];
    const commands = updateAi(world, ai, AI.thinkIntervalSec);
    const retake = commands.find(
      (command): command is Extract<Command, { type: 'attackMove' }> =>
        command.type === 'attackMove' && squad.every((unit) => command.unitIds.includes(unit.id)),
    );
    expect(retake).toBeDefined();
    if (retake) {
      expect(Math.abs(retake.col - vein.col)).toBeLessThanOrEqual(1);
      expect(Math.abs(retake.row - vein.row)).toBeLessThanOrEqual(1);
    }
    for (const command of commands) applyCommand(world, command);
    for (const unit of squad) expect(unit.attackMove).toBe(true);
  });

  it('менее 4 свободных юнитов — жилу не штурмует', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const vein = world.veins.find((v) => v.id === ai.targetVeinIds[0]);
    if (!vein) throw new Error('нет целевой жилы');
    vein.controller = 'player';
    const squad = [
      spawnUnit(world, 'ai', 'infantry', 90, 4),
      spawnUnit(world, 'ai', 'infantry', 91, 4),
      spawnUnit(world, 'ai', 'archer', 92, 4),
    ];
    const commands = updateAi(world, ai, AI.thinkIntervalSec);
    const retake = commands.find(
      (command): command is Extract<Command, { type: 'attackMove' }> =>
        command.type === 'attackMove' && squad.some((unit) => command.unitIds.includes(unit.id)),
    );
    expect(retake).toBeUndefined();
  });
});

describe('ИИ: волны и атака', () => {
  function spawnArmy(world: World, owner: PlayerId, composition: UnitType[], col = 90): Unit[] {
    const units: Unit[] = [];
    for (let i = 0; i < composition.length; i++) {
      units.push(spawnUnit(world, owner, composition[i], col + (i % 10), 2 + Math.floor(i / 10)));
    }
    return units;
  }

  it('армия 12 без осады не идёт волной, а с осадой — идёт атака-движением к мосту', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const noSiege: UnitType[] = [
      'infantry', 'infantry', 'infantry', 'infantry', 'archer', 'archer',
      'archer', 'archer', 'cavalry', 'cavalry', 'cavalry', 'cavalry',
    ];
    spawnArmy(world, 'ai', noSiege);
    const firstCommands = updateAi(world, ai, AI.thinkIntervalSec);
    expect(ai.waveActive).toBe(false);
    for (const command of firstCommands) applyCommand(world, command);

    const siege = spawnUnit(world, 'ai', 'siege', 100, 4);
    const secondCommands = updateAi(world, ai, AI.thinkIntervalSec);
    expect(ai.waveActive).toBe(true);
    expect(ai.waveStage).toBe('bridge');
    const attackMove = secondCommands.find(
      (command): command is Extract<Command, { type: 'attackMove' }> =>
        command.type === 'attackMove' && command.unitIds.length > 0,
    );
    expect(attackMove).toBeDefined();
    if (attackMove) {
      // Дальний берег ближайшего к базе AI моста (раскладка из MAP_LAYOUT).
      const nearestBridge = MAP_LAYOUT.bridges
        .slice()
        .sort(
          (a, b) =>
            Math.hypot(
              a.col + a.cols / 2 - (MAP_LAYOUT.bases.ai.castle.col + MAP_LAYOUT.bases.ai.castle.cols / 2),
              a.row + a.rows / 2 - (MAP_LAYOUT.bases.ai.castle.row + MAP_LAYOUT.bases.ai.castle.rows / 2),
            ) -
            Math.hypot(
              b.col + b.cols / 2 - (MAP_LAYOUT.bases.ai.castle.col + MAP_LAYOUT.bases.ai.castle.cols / 2),
              b.row + b.rows / 2 - (MAP_LAYOUT.bases.ai.castle.row + MAP_LAYOUT.bases.ai.castle.rows / 2),
            ),
        )[0];
      expect(attackMove.col).toBe(nearestBridge.col - 1);
      expect(attackMove.row).toBe(nearestBridge.row + Math.floor(nearestBridge.rows / 2));
    }
    // В гарнизоне остаются 3 пехотинца; осада и 6 остальных бойцов идут в волне.
    expect(ai.waveUnitIds).toHaveLength(10);
    expect(ai.waveUnitIds).toContain(siege.id);
    for (const command of secondCommands) applyCommand(world, command);
    expect(siege.attackMove).toBe(true);
  });

  it('армия 18 без осады уходит волной; при обеих жилах игрока ждёт 18', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    for (const vein of world.veins) {
      if (ai.targetVeinIds.includes(vein.id)) vein.controller = 'player';
    }
    const units = spawnArmy(world, 'ai', [
      'siege', 'siege', 'infantry', 'infantry', 'infantry', 'infantry',
      'archer', 'archer', 'archer', 'cavalry', 'cavalry', 'cavalry',
    ]);
    expect(units).toHaveLength(12);
    updateAi(world, ai, AI.thinkIntervalSec);
    expect(ai.waveActive).toBe(false);

    spawnArmy(world, 'ai', [
      'infantry', 'infantry', 'infantry', 'archer', 'cavalry', 'cavalry', 'cavalry',
    ], 80);
    updateAi(world, ai, AI.thinkIntervalSec);
    expect(ai.waveActive).toBe(true);
    expect(ai.waveStage).toBe('bridge');
  });

  it('волна, прерванная защитой базы, после снятия угрозы пересобирается и снова идёт к мосту', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    spawnArmy(world, 'ai', [
      'siege', 'siege', 'infantry', 'infantry', 'infantry', 'infantry', 'infantry',
      'archer', 'archer', 'archer', 'cavalry', 'cavalry',
    ]);
    const step = SIMULATION.stepSec;
    const tick = (): void => {
      for (const command of updateAi(world, ai, step)) applyCommand(world, command);
      updateWorld(world, step);
    };
    for (let i = 0; i < Math.ceil(AI.thinkIntervalSec / step) + 2; i++) tick();
    expect(ai.waveActive).toBe(true);
    expect(ai.waveStage).toBe('bridge');
    const bridgePoint = ai.waveBridgePoint;
    expect(bridgePoint).not.toBeNull();
    if (!bridgePoint) return;

    // Враг подходит к замку ИИ — включается оборона, волна распускается.
    const threat = spawnUnit(world, 'player', 'infantry', 98, 13);
    let ticks = 0;
    while (!ai.defenseActive && ticks < Math.ceil(5 / step)) {
      tick();
      ticks++;
    }
    expect(ai.defenseActive).toBe(true);

    // Даём ИИ «подумать» во время обороны.
    for (let i = 0; i < Math.ceil(AI.thinkIntervalSec / step) + 2; i++) tick();
    expect(ai.waveActive).toBe(false);
    expect(ai.waveStage).toBeNull();

    // Угроза уничтожена: оборона снимается, волна пересобирается и получает приказ снова.
    threat.hp = 0;
    let relaunched = false;
    ticks = 0;
    while (!relaunched && ticks < Math.ceil(6 / step)) {
      tick();
      ticks++;
      if (ai.waveActive) relaunched = true;
    }
    expect(relaunched).toBe(true);
    expect(ai.waveStage).toBe('bridge');
    expect(ai.waveUnitIds.length).toBeGreaterThan(0);
    const waveUnits = world.units.filter((unit) => ai.waveUnitIds.includes(unit.id));
    expect(waveUnits).toHaveLength(ai.waveUnitIds.length);
    for (const unit of waveUnits) {
      expect(unit.attackMove).toBe(true);
      expect(unit.attackMoveDestination).toEqual(bridgePoint);
    }
  });

  it('армия меньше 12 не идёт волной', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    spawnArmy(world, 'ai', [
      'siege', 'siege', 'infantry', 'infantry', 'infantry',
      'archer', 'archer', 'archer', 'cavalry', 'cavalry', 'cavalry',
    ]);
    updateAi(world, ai, AI.thinkIntervalSec);
    expect(ai.waveActive).toBe(false);
  });
});

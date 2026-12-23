import { describe, expect, it } from 'vitest';
import { createAiState, updateAi } from '../src/game/ai';
import { AI, MAP_LAYOUT, SIMULATION, WORLD } from '../src/game/constants';
import {
  canPlaceBuilding,
  createBuildingSite,
  handleBuildCommand,
  rebuildBlockedTiles,
} from '../src/game/construction';
import { findPath } from '../src/game/pathfinding';
import { createMap, isWalkable } from '../src/game/map';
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

function recruitType(commands: Command[]): UnitType | undefined {
  for (const command of commands) {
    if (command.type === 'recruit') return command.unitType;
  }
  return undefined;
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
      expect(type).not.toBeUndefined();
      if (type) orders.push(type);
      for (const command of commands) applyCommand(world, command);
      world.queues.ai.orders.length = 0;
    }
    expect(orders.slice(0, 2)).toEqual(['infantry', 'infantry']);
    const counts: Record<UnitType, number> = { infantry: 0, archer: 0, cavalry: 0, siege: 0, builder: 0 };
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
    let reactionAt: number | undefined = undefined;
    for (let i = 0; i < Math.ceil(4 / step); i++) {
      const commands = updateAi(world, ai, step);
      for (const command of commands) {
        if (command.type === 'attackTarget' && command.unitIds.includes(infantry.id)) {
          if (reactionAt === undefined) reactionAt = elapsed;
        }
        applyCommand(world, command);
      }
      elapsed += step;
    }

    expect(reactionAt).not.toBeUndefined();
    if (reactionAt !== undefined) {
      expect(reactionAt).toBeGreaterThanOrEqual(AI.reactionMinSec - step);
      expect(reactionAt).toBeLessThanOrEqual(AI.reactionMaxSec + step);
    }
    expect(infantry.attackTargetId).toBe(enemy.id);
    expect(siege.attackTargetId).toBeUndefined();
    const gate = gateCells('ai')[0];
    expect(siege.destination).toEqual({ col: gate.col, row: gate.row });
  });

  it('несколько осадных орудий отходят к воротам и не получают приказ снова и снова', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const enemy = spawnUnit(world, 'player', 'infantry', 100, 22);
    const sieges = [0, 1, 2, 3, 4, 5].map((i) => spawnUnit(world, 'ai', 'siege', 104 + i, 20));
    let lateOrders = 0;
    for (let i = 0; i < 40 / SIMULATION.stepSec; i++) {
      for (const command of updateAi(world, ai, SIMULATION.stepSec)) {
        if (command.type === 'move' && world.timeSec > 25) lateOrders++;
        applyCommand(world, command);
      }
      updateWorld(world, SIMULATION.stepSec);
      // Угроза стоит на месте и не гибнет: оборона длится весь тест.
      enemy.hp = enemy.maxHp;
      enemy.x = 100.5 * TILE;
      enemy.y = 22.5 * TILE;
      for (const siege of sieges) siege.hp = siege.maxHp;
    }
    expect(ai.defenseActive).toBe(true);
    expect(lateOrders).toBe(0);
    for (const siege of sieges) expect(siege.destination).toBeUndefined();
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

function spawnArmy(world: World, owner: PlayerId, composition: UnitType[], col = 90): Unit[] {
  const units: Unit[] = [];
  for (let i = 0; i < composition.length; i++) {
    units.push(spawnUnit(world, owner, composition[i], col + (i % 10), 2 + Math.floor(i / 10)));
  }
  return units;
}

describe('ИИ: волны и атака', () => {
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
    expect(bridgePoint).not.toBeUndefined();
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
    expect(ai.waveStage).toBeUndefined();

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

describe('Постройка игрока на точке волны', () => {
  it('волна получает новую точку и переходит мост', () => {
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
    while (!ai.waveActive && world.timeSec < 5) tick();
    const point = ai.waveBridgePoint;
    expect(point).not.toBeUndefined();
    if (!point) return;

    createBuildingSite(world, 'player', 'barracks', point.col - 1, point.row);
    expect(isWalkable(world.map, point.col, point.row, world.blockedTiles)).toBe(false);
    while (ai.waveStage === 'bridge' && world.timeSec < 180) tick();
    expect(ai.waveActive).toBe(true);
    expect(ai.waveStage).not.toBe('bridge');
  });
});

type AttackTarget = Extract<Command, { type: 'attackTarget' }>;

function attackTargets(commands: Command[]): AttackTarget[] {
  return commands.filter((command): command is AttackTarget => command.type === 'attackTarget');
}

describe('ИИ не выпадает из партии из-за построек', () => {
  it('игрок застроил оба моста — волна пробивает проход и переходит реку', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    for (const [col, row] of [[62, 16], [62, 18], [62, 20], [56, 59], [56, 61], [56, 63]]) {
      expect(canPlaceBuilding(world, 'barracks', col, row)).toBe(true);
      createBuildingSite(world, 'player', 'barracks', col, row).complete = true;
    }
    const gates = [gateCells('ai')[0], gateCells('player')[0]] as const;
    expect(findPath(world.map, gates[0], gates[1], world.blockedTiles)).toBeUndefined();

    spawnArmy(world, 'ai', [
      'siege', 'siege', 'infantry', 'infantry', 'infantry', 'infantry', 'infantry',
      'archer', 'archer', 'archer', 'cavalry', 'cavalry',
    ]);
    const step = SIMULATION.stepSec;
    const across = (): boolean =>
      world.units.some((unit) => unit.owner === 'ai' && unit.x < MAP_LAYOUT.river.col * TILE);
    while (!across() && world.timeSec < 240) {
      for (const command of updateAi(world, ai, step)) applyCommand(world, command);
      updateWorld(world, step);
    }
    expect(across()).toBe(true);
  });

  it('место под здание не запирает ворота, даже когда остальные заняты', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    for (const id of ai.targetVeinIds) {
      const vein = world.veins.find((candidate) => candidate.id === id);
      if (vein) createBuildingSite(world, 'ai', 'mine', vein.col, vein.row).complete = true;
    }
    // Все места на минимальном расстоянии от замка, кроме клеток перед воротами.
    createBuildingSite(world, 'ai', 'barracks', 108, 8).complete = true;
    createBuildingSite(world, 'ai', 'workshop', 112, 12).complete = true;
    spawnUnit(world, 'ai', 'infantry', 104, 12);
    for (let i = 0; i < AI.baseStableArmy; i++) spawnUnit(world, 'ai', 'infantry', 90 + i, 25);
    spawnUnit(world, 'ai', 'builder', 100, 20);
    world.gold.ai = 1000;

    const build = updateAi(world, ai, AI.thinkIntervalSec).find(
      (command): command is Extract<Command, { type: 'build' }> => command.type === 'build',
    );
    expect(build?.buildingKind).toBe('stable');
    if (!build) return;
    expect(handleBuildCommand(world, build)).toBe(true);
    for (const gate of gateCells('ai')) {
      expect(findPath(world.map, gate, gateCells('player')[0], world.blockedTiles)).not.toBeUndefined();
      // Обе клетки прямо перед воротами свободны.
      expect(isWalkable(world.map, gate.col, gate.row + 1, world.blockedTiles)).toBe(true);
    }
  });

  it('недостижимая недостройка не занимает строителя', () => {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    const builder = spawnUnit(world, 'ai', 'builder', 100, 20);
    const site = createBuildingSite(world, 'ai', 'barracks', 95, 25);
    world.gold.ai = 0;
    const resumed = (): boolean =>
      updateAi(world, ai, AI.thinkIntervalSec).some((command) => command.type === 'resumeBuild');
    expect(resumed()).toBe(true);
    // Кольцо чужих зданий вокруг стройки.
    for (const col of [93, 95, 97]) {
      for (const row of [23, 25, 27]) {
        if (col !== 95 || row !== 25) createBuildingSite(world, 'player', 'barracks', col, row);
      }
    }
    expect(site.complete).toBe(false);
    expect(builder.buildTargetId).toBeUndefined();
    expect(resumed()).toBe(false);
  });
});

describe('ИИ: доли найма в отдельных зданиях', () => {
  function workshopOrder(siegeOrders: number): boolean {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    const workshop = createBuildingSite(world, 'ai', 'workshop', 100, 20);
    workshop.complete = true;
    spawnArmy(world, 'ai', Array.from({ length: 8 }, (): UnitType => 'infantry'));
    ai.totalOrders = 20;
    ai.orderCounts = { infantry: 20 - siegeOrders, archer: 0, cavalry: 0, siege: siegeOrders };
    world.gold.ai = AI.richGold;
    return updateAi(world, ai, AI.thinkIntervalSec).some(
      (command) => command.type === 'recruit' && command.buildingId === workshop.id,
    );
  }

  it('мастерская ждёт, пока осады больше целевой доли, и заказывает её при нехватке', () => {
    expect(workshopOrder(5)).toBe(false);
    expect(workshopOrder(1)).toBe(true);
  });
});

describe('ИИ против новых построек игрока', () => {
  function siegeTargetId(keep: ReadonlyArray<'wall' | 'tower'>, auxCol: number): {
    target: number | undefined;
    aux: number;
    world: World;
  } {
    const world = freshWorld();
    world.buildings = world.buildings.filter(
      (b) =>
        b.owner === 'ai' || b.kind === 'castle' || keep.some((kind) => kind === b.kind),
    );
    rebuildBlockedTiles(world);
    const aux = createBuildingSite(world, 'player', 'barracks', auxCol, 60);
    const siege = spawnUnit(world, 'ai', 'siege', 18, 60);
    const ai = createAiState(world, 'ai');
    ai.waveActive = true;
    ai.waveStage = 'assault';
    ai.waveUnitIds = [siege.id];
    ai.waveBasePoint = { col: 10, row: 62 };
    const command = attackTargets(updateAi(world, ai, AI.thinkIntervalSec)).find((c) =>
      c.unitIds.includes(siege.id),
    );
    return { target: command?.targetId, aux: aux.id, world };
  }
  const kindOf = (world: World, id: number | undefined): string | undefined =>
    world.buildings.find((b) => b.id === id)?.kind;

  it('осада выбирает стену, затем башню, затем здание в радиусе 8, затем замок', () => {
    const wall = siegeTargetId(['wall', 'tower'], 22);
    expect(kindOf(wall.world, wall.target)).toBe('wall');
    const tower = siegeTargetId(['tower'], 22);
    expect(kindOf(tower.world, tower.target)).toBe('tower');
    const near = siegeTargetId([], 22);
    expect(near.target).toBe(near.aux);
    const far = siegeTargetId([], 18 + AI.siegeNewBuildingRadiusTiles + 2);
    expect(kindOf(far.world, far.target)).toBe('castle');
  });

  it('свободные бойцы сносят здание игрока в радиусе 12 от замка, дальнее не трогают', () => {
    const run = (row: number): { ids: number[]; aux: number } => {
      const world = freshWorld();
      const ai = createAiState(world, 'ai');
      world.gold.ai = 0;
      spawnUnit(world, 'ai', 'cavalry', 105, 18);
      const aux = createBuildingSite(world, 'player', 'barracks', 109, row);
      return {
        ids: attackTargets(updateAi(world, ai, AI.thinkIntervalSec)).map((c) => c.targetId),
        aux: aux.id,
      };
    };
    const near = run(20);
    expect(near.ids).toContain(near.aux);
    const far = run(15 + AI.defenseNewBuildingRadiusTiles + 2);
    expect(far.ids).not.toContain(far.aux);
  });
});

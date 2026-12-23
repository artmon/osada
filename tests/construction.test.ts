import { describe, expect, it } from 'vitest';
import { createAiState, updateAi } from '../src/game/ai';
import {
  AI,
  BUILD_ORDER,
  BUILDINGS,
  CONSTRUCTION,
  ECONOMY,
  MAP_LAYOUT,
  TERRAIN,
  UNITS,
  WORLD,
} from '../src/game/constants';
import {
  canPlaceBuilding,
  createBuildingSite,
  isBuildingComplete,
  updateConstruction,
} from '../src/game/construction';
import { recomputeControl } from '../src/game/economy';
import { createMap, terrainAt, tileIndex } from '../src/game/map';
import { canQueueRecruit, queueRecruit, updateProduction } from '../src/game/production';
import type { BuildableBuildingKind, Building, Command, PlayerId, Unit } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';
import { updateCombat } from '../src/game/combat';

const TILE = WORLD.tileSize;
const STEP = 1 / 30;

function freshWorld(): World {
  return createWorld(createMap());
}

function lastBuilding(world: World): Building {
  const building = world.buildings[world.buildings.length - 1];
  if (!building) throw new Error('нет построек');
  return building;
}

/** Поставить стройку и при желании сразу назначить строителя в зону работ. */
function placeSite(
  world: World,
  owner: PlayerId,
  builder: Unit,
  kind: BuildableBuildingKind,
  col: number,
  row: number,
): Building {
  applyCommand(world, {
    type: 'build',
    player: owner,
    builderIds: [builder.id],
    buildingKind: kind,
    col,
    row,
  });
  return lastBuilding(world);
}

function putInWorkRange(unit: Unit, building: Building): void {
  unit.x = (building.col - 0.5) * TILE;
  unit.y = (building.row + 0.5) * TILE;
  unit.destination = undefined;
}

function buildAndComplete(
  world: World,
  owner: PlayerId,
  kind: BuildableBuildingKind,
  col: number,
  row: number,
): Building {
  world.gold[owner] = 1000;
  const builder = spawnUnit(world, owner, 'builder', col - 1, row);
  const building = placeSite(world, owner, builder, kind, col, row);
  putInWorkRange(builder, building);
  updateConstruction(world, BUILDINGS[kind].buildTimeSec ?? 1);
  if (!isBuildingComplete(building)) throw new Error('стройка не завершилась');
  // Убираем тестового строителя, чтобы он не влиял на контроль жил и лимиты.
  builder.hp = 0;
  updateCombat(world, STEP);
  return building;
}

describe('Размещение построек (canPlaceBuilding)', () => {
  it('казарма 2×2 ставится на равнину и требует все 4 клетки равнины', () => {
    const world = freshWorld();
    expect(canPlaceBuilding(world, 'barracks', 6, 58)).toBe(true);
    for (const kind of ['barracks', 'stable', 'workshop'] as const) {
      expect(canPlaceBuilding(world, kind, 6, 58)).toBe(true);
      expect(BUILDINGS[kind].cols).toBe(2);
      expect(BUILDINGS[kind].rows).toBe(2);
    }
  });

  it('не ставится на воду/лес/мост и за пределами карты', () => {
    const map = createMap();
    const world = createWorld(map);
    const water = { col: MAP_LAYOUT.river.col, row: 0 };
    const forest = { col: MAP_LAYOUT.forests[0].col, row: MAP_LAYOUT.forests[0].row };
    const bridge = {
      col: MAP_LAYOUT.bridges[0].col,
      row: MAP_LAYOUT.bridges[0].row + 1,
    };
    expect(terrainAt(map, water.col, water.row)).toBe(TERRAIN.WATER);
    expect(terrainAt(map, forest.col, forest.row)).toBe(TERRAIN.FOREST);
    expect(terrainAt(map, bridge.col, bridge.row)).toBe(TERRAIN.BRIDGE);
    for (const cell of [water, forest, bridge]) {
      expect(canPlaceBuilding(world, 'barracks', cell.col, cell.row)).toBe(false);
    }
    // 2×2, задевающий эти клетки одной из четырёх тайлов.
    expect(canPlaceBuilding(world, 'barracks', water.col - 1, 0)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', forest.col - 1, forest.row - 1)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', bridge.col - 1, bridge.row)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', -1, 10)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', map.cols, 10)).toBe(false);
  });

  it('занятость постройкой, центром юнита и клетками ворот обеих баз', () => {
    const world = freshWorld();
    createBuildingSite(world, 'player', 'barracks', 6, 58);
    expect(canPlaceBuilding(world, 'barracks', 6, 58)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', 7, 59)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', 8, 58)).toBe(true);

    const world2 = freshWorld();
    spawnUnit(world2, 'player', 'infantry', 7, 59);
    expect(canPlaceBuilding(world2, 'barracks', 6, 58)).toBe(false);

    for (const owner of ['player', 'ai'] as const) {
      const gate = MAP_LAYOUT.bases[owner].gate;
      const world3 = freshWorld();
      // Сносим стену рядом с воротами не нужно: проверяем саму клетку ворот.
      expect(canPlaceBuilding(world3, 'barracks', gate.col, gate.row)).toBe(false);
      expect(canPlaceBuilding(world3, 'barracks', gate.col - 1, gate.row - 1)).toBe(false);
    }
  });

  it('шахта только на свободной клетке жилы; на жиле нельзя обычное здание', () => {
    const world = freshWorld();
    const vein = world.veins[0];
    expect(canPlaceBuilding(world, 'mine', vein.col, vein.row)).toBe(true);
    expect(canPlaceBuilding(world, 'mine', 6, 58)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', vein.col - 1, vein.row - 1)).toBe(false);
    expect(canPlaceBuilding(world, 'barracks', vein.col, vein.row)).toBe(false);

    createBuildingSite(world, 'player', 'mine', vein.col, vein.row);
    expect(canPlaceBuilding(world, 'mine', vein.col, vein.row)).toBe(false);
    expect(canPlaceBuilding(world, 'mine', world.veins[1].col, world.veins[1].row)).toBe(true);
  });
});

describe('Команда build и стройка', () => {
  it('build списывает цену, создаёт стройку и назначает строителя', () => {
    const world = freshWorld();
    world.gold.player = 200;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: [builder.id],
      buildingKind: 'barracks',
      col: 6,
      row: 58,
    });
    const building = lastBuilding(world);
    expect(building.kind).toBe('barracks');
    expect(building.owner).toBe('player');
    expect(building.complete).toBe(false);
    expect(building.progressSec).toBe(0);
    expect(building.hp).toBe(BUILDINGS.barracks.hp);
    expect(building.maxHp).toBe(BUILDINGS.barracks.hp);
    expect(building.queue?.orders).toEqual([]);
    expect(world.gold.player).toBe(200 - (BUILDINGS.barracks.cost ?? 0));
    expect(world.stats.player.goldSpent).toBe(BUILDINGS.barracks.cost);
    expect(builder.buildTargetId).toBe(building.id);
    expect(builder.destination).not.toBeUndefined();
    for (let row = 58; row < 60; row++) {
      for (let col = 6; col < 8; col++) {
        expect(world.blockedTiles.has(tileIndex(world.map, col, row))).toBe(true);
      }
    }
  });

  it('build отклоняется без строителя, при нехватке золота и плохом месте', () => {
    const world = freshWorld();
    world.gold.player = 10;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const infantry = spawnUnit(world, 'player', 'infantry', 4, 60);

    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: [builder.id],
      buildingKind: 'barracks',
      col: 6,
      row: 58,
    });
    expect(world.gold.player).toBe(10);
    expect(world.buildings.filter((b) => b.kind === 'barracks')).toHaveLength(0);

    world.gold.player = 500;
    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: [infantry.id],
      buildingKind: 'barracks',
      col: 6,
      row: 58,
    });
    expect(world.buildings.filter((b) => b.kind === 'barracks')).toHaveLength(0);

    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: [builder.id],
      buildingKind: 'barracks',
      col: -1,
      row: 58,
    });
    expect(world.gold.player).toBe(500);
    expect(builder.buildTargetId).toBeUndefined();
  });

  it('стройка идёт только при строителе в зоне работ и с destination === undefined', () => {
    const world = freshWorld();
    world.gold.player = 500;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const building = placeSite(world, 'player', builder, 'barracks', 6, 58);
    expect(building.progressSec).toBe(0);

    // destination ещё указывает на клетку подхода — прогресса нет.
    updateConstruction(world, 1);
    expect(building.progressSec).toBe(0);

    // В зоне работ (1 клетка от прямоугольника) — прогресс идёт.
    putInWorkRange(builder, building);
    updateConstruction(world, 1);
    expect(building.progressSec).toBeCloseTo(1, 6);

    // Вне радиуса работы — прогресс стоит.
    builder.x = (building.col - CONSTRUCTION.workRangeTiles - 1.5) * TILE;
    updateConstruction(world, 1);
    expect(building.progressSec).toBeCloseTo(1, 6);
  });

  it('несколько строителей ускоряют стройку линейно и завершают её', () => {
    const world = freshWorld();
    world.gold.player = 500;
    const a = spawnUnit(world, 'player', 'builder', 4, 58);
    const b = spawnUnit(world, 'player', 'builder', 4, 60);
    const building = placeSite(world, 'player', a, 'barracks', 6, 58);
    applyCommand(world, {
      type: 'resumeBuild',
      player: 'player',
      builderIds: [b.id],
      buildingId: building.id,
    });
    putInWorkRange(a, building);
    putInWorkRange(b, building);

    updateConstruction(world, 1);
    expect(building.progressSec).toBeCloseTo(2, 6);
    expect(isBuildingComplete(building)).toBe(false);

    const total = BUILDINGS.barracks.buildTimeSec ?? 0;
    updateConstruction(world, total / 2 - 1);
    expect(isBuildingComplete(building)).toBe(true);
    expect(building.progressSec).toBe(total);
    expect(a.buildTargetId).toBeUndefined();
    expect(b.buildTargetId).toBeUndefined();
    expect(a.destination).toBeUndefined();
    expect(b.destination).toBeUndefined();
  });

  it('уход/смерть строителя сохраняют прогресс, resumeBuild продолжает', () => {
    const world = freshWorld();
    world.gold.player = 500;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const building = placeSite(world, 'player', builder, 'barracks', 6, 58);
    putInWorkRange(builder, building);
    updateConstruction(world, 3);
    expect(building.progressSec).toBeCloseTo(3, 6);

    // Приказ движения сбрасывает назначение и замораживает прогресс.
    applyCommand(world, {
      type: 'move',
      player: 'player',
      unitIds: [builder.id],
      col: 4,
      row: 56,
    });
    expect(builder.buildTargetId).toBeUndefined();
    updateConstruction(world, 5);
    expect(building.progressSec).toBeCloseTo(3, 6);
    expect(isBuildingComplete(building)).toBe(false);

    // Любой свой строитель возобновляет.
    const other = spawnUnit(world, 'player', 'builder', 4, 60);
    applyCommand(world, {
      type: 'resumeBuild',
      player: 'player',
      builderIds: [other.id],
      buildingId: building.id,
    });
    expect(other.buildTargetId).toBe(building.id);
    putInWorkRange(other, building);
    other.hp = 0;
    updateCombat(world, STEP);
    updateConstruction(world, 5);
    expect(building.progressSec).toBeCloseTo(3, 6);

    const third = spawnUnit(world, 'player', 'builder', 4, 62);
    applyCommand(world, {
      type: 'resumeBuild',
      player: 'player',
      builderIds: [third.id],
      buildingId: building.id,
    });
    putInWorkRange(third, building);
    const total = BUILDINGS.barracks.buildTimeSec ?? 0;
    updateConstruction(world, total - 3);
    expect(isBuildingComplete(building)).toBe(true);
  });

  it('гибель недостроенного здания очищает ссылки, blockedTiles и поле пути', () => {
    const world = freshWorld();
    world.gold.player = 500;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const building = placeSite(world, 'player', builder, 'barracks', 6, 58);
    putInWorkRange(builder, building);
    updateConstruction(world, 2);
    const idx = tileIndex(world.map, 6, 58);
    expect(world.blockedTiles.has(idx)).toBe(true);

    building.hp = 0;
    updateCombat(world, STEP);
    expect(world.buildings.includes(building)).toBe(false);
    expect(builder.buildTargetId).toBeUndefined();
    expect(builder.destination).toBeUndefined();
    expect(world.blockedTiles.has(idx)).toBe(false);
    expect(world.events.some((e) => e.type === 'buildingDestroyed' && e.kind === 'barracks')).toBe(
      true,
    );
    // Прогресс не влияет на новые постройки на освободившемся месте.
    expect(canPlaceBuilding(world, 'barracks', 6, 58)).toBe(true);
  });

  it('демонтаж: своё здание без возврата, замок и чужое нельзя, очередь теряется', () => {
    const world = freshWorld();
    const wall = world.buildings.find((b) => b.owner === 'player' && b.kind === 'wall');
    if (!wall) throw new Error('нет стены');
    world.gold.player = 300;
    applyCommand(world, { type: 'demolish', player: 'player', buildingId: wall.id });
    expect(world.buildings.includes(wall)).toBe(false);
    expect(world.gold.player).toBe(300);
    expect(
      world.events.some((e) => e.type === 'buildingDestroyed' && e.kind === 'wall'),
    ).toBe(true);

    const castle = world.buildings.find((b) => b.owner === 'player' && b.kind === 'castle');
    if (!castle) throw new Error('нет замка');
    applyCommand(world, { type: 'demolish', player: 'player', buildingId: castle.id });
    expect(world.buildings.includes(castle)).toBe(true);

    const enemyWall = world.buildings.find((b) => b.owner === 'ai' && b.kind === 'wall');
    if (!enemyWall) throw new Error('нет вражеской стены');
    applyCommand(world, { type: 'demolish', player: 'player', buildingId: enemyWall.id });
    expect(world.buildings.includes(enemyWall)).toBe(true);

    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 300;
    queueRecruit(world, 'player', 'infantry', barracks.id);
    const afterQueue = world.gold.player;
    applyCommand(world, { type: 'demolish', player: 'player', buildingId: barracks.id });
    expect(world.buildings.includes(barracks)).toBe(false);
    expect(world.gold.player).toBe(afterQueue);
    expect(world.blockedTiles.has(tileIndex(world.map, 6, 58))).toBe(false);
  });
});

describe('Шахта и контроль жилы', () => {
  it('достроенная шахта даёт +5/с без юнитов и блокирует вражеский контроль', () => {
    const world = freshWorld();
    const vein = world.veins[0];
    world.gold.player = 500;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const mine = placeSite(world, 'player', builder, 'mine', vein.col, vein.row);

    // Недостроенная шахта контроля не даёт.
    const enemy = spawnUnit(world, 'ai', 'infantry', vein.col, vein.row);
    recomputeControl(world);
    expect(vein.controller).toBe('ai');
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec);

    putInWorkRange(builder, mine);
    updateConstruction(world, BUILDINGS.mine.buildTimeSec ?? 0);
    expect(isBuildingComplete(mine)).toBe(true);
    // Контроль пересчитан сразу при завершении.
    expect(vein.controller).toBe('player');
    expect(world.incomePerSec.player).toBe(
      ECONOMY.castleIncomePerSec + ECONOMY.veinIncomePerSec,
    );
    // Враг рядом не перехватывает контроль, пока шахта цела.
    recomputeControl(world);
    expect(vein.controller).toBe('player');

    // Убираем врага и игрока (у строителя шахта уже не в пути) — доход остаётся.
    enemy.hp = 0;
    builder.hp = 0;
    updateCombat(world, STEP);
    recomputeControl(world);
    expect(vein.controller).toBe('player');
    expect(world.incomePerSec.player).toBe(
      ECONOMY.castleIncomePerSec + ECONOMY.veinIncomePerSec,
    );
  });

  it('после разрушения/сноса шахты жила возвращается к контролю юнитами', () => {
    const world = freshWorld();
    const vein = world.veins[1];
    const mine = buildAndComplete(world, 'player', 'mine', vein.col, vein.row);
    recomputeControl(world);
    expect(vein.controller).toBe('player');

    const enemy = spawnUnit(world, 'ai', 'infantry', vein.col, vein.row);
    applyCommand(world, { type: 'demolish', player: 'player', buildingId: mine.id });
    expect(vein.controller).toBe('ai');
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec);

    enemy.hp = 0;
    updateCombat(world, STEP);
    recomputeControl(world);
    expect(vein.controller).toBeUndefined();
  });

  it('разрушенная боем шахта снимает контроль и доход', () => {
    const world = freshWorld();
    const vein = world.veins[2];
    const mine = buildAndComplete(world, 'player', 'mine', vein.col, vein.row);
    recomputeControl(world);
    const income = world.incomePerSec.player;
    expect(income).toBe(ECONOMY.castleIncomePerSec + ECONOMY.veinIncomePerSec);

    mine.hp = 0;
    updateCombat(world, STEP);
    expect(world.veins.find((v) => v.id === vein.id)?.controller).toBeUndefined();
    expect(world.incomePerSec.player).toBe(ECONOMY.castleIncomePerSec);
  });
});

describe('Производство новых зданий', () => {
  it('казарма производит только пехоту и лучников, и только после завершения', () => {
    const world = freshWorld();
    world.gold.player = 1000;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const building = placeSite(world, 'player', builder, 'barracks', 6, 58);
    const beforeGold = world.gold.player;

    expect(canQueueRecruit(world, 'player', 'infantry', building.id)).toBe(false);
    expect(queueRecruit(world, 'player', 'infantry', building.id)).toBe(false);
    expect(world.gold.player).toBe(beforeGold);
    expect(building.queue?.orders).toEqual([]);

    putInWorkRange(builder, building);
    updateConstruction(world, BUILDINGS.barracks.buildTimeSec ?? 0);
    world.gold.player = 1000;

    expect(canQueueRecruit(world, 'player', 'infantry', building.id)).toBe(true);
    expect(canQueueRecruit(world, 'player', 'archer', building.id)).toBe(true);
    expect(canQueueRecruit(world, 'player', 'cavalry', building.id)).toBe(false);
    expect(canQueueRecruit(world, 'player', 'siege', building.id)).toBe(false);
    expect(canQueueRecruit(world, 'player', 'builder', building.id)).toBe(false);
    expect(queueRecruit(world, 'player', 'cavalry', building.id)).toBe(false);
    expect(world.gold.player).toBe(1000);
    expect(queueRecruit(world, 'player', 'infantry', building.id)).toBe(true);
    expect(building.queue?.orders).toEqual(['infantry']);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('конюшня и мастерская имеют свои разрешённые типы', () => {
    const world = freshWorld();
    const stable = buildAndComplete(world, 'player', 'stable', 6, 58);
    const workshop = buildAndComplete(world, 'player', 'workshop', 10, 58);
    world.gold.player = 1000;
    expect(canQueueRecruit(world, 'player', 'cavalry', stable.id)).toBe(true);
    expect(canQueueRecruit(world, 'player', 'infantry', stable.id)).toBe(false);
    expect(canQueueRecruit(world, 'player', 'siege', workshop.id)).toBe(true);
    expect(canQueueRecruit(world, 'player', 'archer', workshop.id)).toBe(false);
  });

  it('очереди замка и здания идут параллельно, юнит выходит на кольце вокруг здания', () => {
    const world = freshWorld();
    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 1000;
    world.queues.player.orders.length = 0;
    world.queues.player.progressSec = 0;
    expect(queueRecruit(world, 'player', 'infantry', barracks.id)).toBe(true);
    expect(queueRecruit(world, 'player', 'archer')).toBe(true);

    updateProduction(world, UNITS.infantry.buildTimeSec);
    const units = world.units.filter((u) => u.owner === 'player');
    expect(units).toHaveLength(1);
    expect(units[0].type).toBe('infantry');
    const col = Math.floor(units[0].x / TILE);
    const row = Math.floor(units[0].y / TILE);
    const onRing =
      (col === 5 || col === 8) && row >= 57 && row <= 60 ||
      (row === 57 || row === 60) && col >= 5 && col <= 8;
    expect(onRing).toBe(true);
    expect(world.queues.player.orders).toEqual(['archer']);
    expect(world.queues.player.progressSec).toBeGreaterThan(0);

    updateProduction(world, UNITS.archer.buildTimeSec);
    expect(world.units.filter((u) => u.owner === 'player')).toHaveLength(2);
    expect(world.queues.player.orders).toEqual([]);
  });

  it('отмена заказа с buildingId возвращает 100% стоимости', () => {
    const world = freshWorld();
    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 1000;
    queueRecruit(world, 'player', 'infantry', barracks.id);
    queueRecruit(world, 'player', 'archer', barracks.id);
    const cost = UNITS.archer.cost;
    const goldBefore = world.gold.player;
    const spentBefore = world.stats.player.goldSpent;
    applyCommand(world, {
      type: 'cancelRecruit',
      player: 'player',
      slotIndex: 1,
      buildingId: barracks.id,
    });
    expect(barracks.queue?.orders).toEqual(['infantry']);
    expect(world.gold.player).toBe(goldBefore + cost);
    expect(world.stats.player.goldSpent).toBe(spentBefore - cost);
  });

  it('при лимите армии 60 очередь ждёт свободного слота и не теряет заказ', () => {
    const world = freshWorld();
    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 1000;
    queueRecruit(world, 'player', 'infantry', barracks.id);

    let alive = () => world.units.filter((u) => u.owner === 'player' && u.hp > 0);
    // Строитель уже занимает один слот; добиваем армию до лимита.
    for (let i = alive().length; i < ECONOMY.armyLimit; i++) {
      spawnUnit(world, 'player', 'infantry', 30 + (i % 15), 30 + Math.floor(i / 15));
    }
    expect(alive()).toHaveLength(ECONOMY.armyLimit);
    updateProduction(world, UNITS.infantry.buildTimeSec ?? 0);
    expect(barracks.queue?.waitingForSlot).toBe(true);
    expect(barracks.queue?.orders).toEqual(['infantry']);
    expect(alive()).toHaveLength(ECONOMY.armyLimit);

    // Освобождаем слот — заказ выходит, очередь пустеет.
    const victim = world.units.find(
      (u) => u.owner === 'player' && u.hp > 0 && u.type === 'infantry',
    );
    if (!victim) throw new Error('нет юнита');
    victim.hp = 0;
    updateCombat(world, STEP);
    expect(alive()).toHaveLength(ECONOMY.armyLimit - 1);
    updateProduction(world, 0.01);
    expect(barracks.queue?.waitingForSlot).toBe(false);
    expect(barracks.queue?.orders).toEqual([]);
    expect(alive()).toHaveLength(ECONOMY.armyLimit);
  });

  it('разрушение здания уничтожает его очередь без возврата', () => {
    const world = freshWorld();
    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 1000;
    queueRecruit(world, 'player', 'infantry', barracks.id);
    queueRecruit(world, 'player', 'infantry', barracks.id);
    const goldAfter = world.gold.player;
    barracks.hp = 0;
    updateCombat(world, STEP);
    expect(world.buildings.includes(barracks)).toBe(false);
    expect(world.gold.player).toBe(goldAfter);
    expect(world.buildings.filter((b) => b.owner === 'player' && b.kind === 'barracks')).toHaveLength(
      0,
    );
  });
});

describe('Строитель', () => {
  it('не атакует, может быть убит, игнорирует attackTarget, ходит по move/attackMove', () => {
    const world = freshWorld();
    const builder = spawnUnit(world, 'player', 'builder', 30, 30);
    const enemy = spawnUnit(world, 'ai', 'infantry', 31, 30);
    const enemyHp = enemy.hp;
    updateCombat(world, 1);
    expect(enemy.hp).toBe(enemyHp);
    expect(builder.hp).toBeLessThan(builder.maxHp);

    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [builder.id],
      targetId: enemy.id,
    });
    expect(builder.attackTargetId).toBeUndefined();

    applyCommand(world, {
      type: 'attackMove',
      player: 'player',
      unitIds: [builder.id],
      col: 33,
      row: 30,
    });
    expect(builder.destination).not.toBeUndefined();
    expect(builder.attackMove).toBe(false);

    applyCommand(world, {
      type: 'stop',
      player: 'player',
      unitIds: [builder.id],
    });
    expect(builder.destination).toBeUndefined();
  });

  it('строитель в смешанном отряде не получает attackTarget, бойцы получают', () => {
    const world = freshWorld();
    const builder = spawnUnit(world, 'player', 'builder', 30, 30);
    const infantry = spawnUnit(world, 'player', 'infantry', 30, 31);
    const enemy = spawnUnit(world, 'ai', 'infantry', 32, 30);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [builder.id, infantry.id],
      targetId: enemy.id,
    });
    expect(builder.attackTargetId).toBeUndefined();
    expect(infantry.attackTargetId).toBe(enemy.id);
  });

  it('move/stop сбрасывают buildTargetId, а attackMove у строителя — просто движение', () => {
    const world = freshWorld();
    world.gold.player = 500;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    const building = placeSite(world, 'player', builder, 'barracks', 6, 58);
    expect(builder.buildTargetId).toBe(building.id);
    applyCommand(world, {
      type: 'stop',
      player: 'player',
      unitIds: [builder.id],
    });
    expect(builder.buildTargetId).toBeUndefined();

    applyCommand(world, {
      type: 'resumeBuild',
      player: 'player',
      builderIds: [builder.id],
      buildingId: building.id,
    });
    expect(builder.buildTargetId).toBe(building.id);
    applyCommand(world, {
      type: 'move',
      player: 'player',
      unitIds: [builder.id],
      col: 4,
      row: 56,
    });
    expect(builder.buildTargetId).toBeUndefined();
  });

  it('занимает слот лимита армии и нанимается только в замке', () => {
    const world = freshWorld();
    world.gold.player = 1000;
    expect(canQueueRecruit(world, 'player', 'builder')).toBe(true);
    expect(queueRecruit(world, 'player', 'builder')).toBe(true);
    expect(world.queues.player.orders).toEqual(['builder']);
    updateProduction(world, UNITS.builder.buildTimeSec ?? 0);
    const builder = world.units.find((u) => u.owner === 'player' && u.type === 'builder');
    expect(builder).toBeDefined();

    const barracks = buildAndComplete(world, 'player', 'barracks', 6, 58);
    world.gold.player = 1000;
    expect(canQueueRecruit(world, 'player', 'builder', barracks.id)).toBe(false);
  });
});

describe('ИИ: строитель, постройки и параллельные очереди', () => {
  function aiWorld(): { world: World; ai: ReturnType<typeof createAiState> } {
    const world = freshWorld();
    const ai = createAiState(world, 'ai');
    world.gold.ai = 1000;
    return { world, ai };
  }

  function aiTick(world: World, ai: ReturnType<typeof createAiState>): Command[] {
    return updateAi(world, ai, AI.thinkIntervalSec);
  }

  function applyAll(world: World, commands: Command[]): void {
    for (const command of commands) applyCommand(world, command);
  }

  function occupyTargetVeins(world: World, ai: ReturnType<typeof createAiState>): void {
    for (const veinId of ai.targetVeinIds) {
      const vein = world.veins.find((v) => v.id === veinId);
      if (!vein) continue;
      const mine = createBuildingSite(world, 'ai', 'mine', vein.col, vein.row);
      mine.complete = true;
    }
  }

  function addArmy(world: World, count: number, col: number, row: number): void {
    for (let i = 0; i < count; i++) spawnUnit(world, 'ai', 'infantry', col + i, row);
  }

  function findBuildCommand(
    commands: Command[],
  ): Extract<Command, { type: 'build' }> | undefined {
    return commands.find((c): c is Extract<Command, { type: 'build' }> => c.type === 'build');
  }

  function outsideBaseOuter(owner: PlayerId, col: number, row: number): boolean {
    const outer = MAP_LAYOUT.bases[owner].outer;
    const cols = BUILDINGS.barracks.cols;
    const rows = BUILDINGS.barracks.rows;
    return (
      col + cols <= outer.col ||
      col >= outer.col + outer.cols ||
      row + rows <= outer.row ||
      row >= outer.row + outer.rows
    );
  }

  it('нанимает строителя при армии ≥ 2 и не нанимает второго, пока жив первый', () => {
    const { world, ai } = aiWorld();
    spawnUnit(world, 'ai', 'infantry', 100, 20);
    spawnUnit(world, 'ai', 'infantry', 101, 20);
    const commands = aiTick(world, ai);
    const builders = commands.filter((c) => c.type === 'recruit' && c.unitType === 'builder');
    expect(builders).toHaveLength(1);

    applyAll(world, commands);
    // Строитель в очереди — второй заказ не нужен.
    const again = aiTick(world, ai);
    expect(again.filter((c) => c.type === 'recruit' && c.unitType === 'builder')).toHaveLength(0);

    // Доставляем строителя из очереди.
    for (let i = 0; i < 10; i++) updateWorld(world, 1);
    expect(world.units.some((u) => u.owner === 'ai' && u.type === 'builder')).toBe(true);

    const whileAlive = aiTick(world, ai);
    expect(whileAlive.filter((c) => c.type === 'recruit' && c.unitType === 'builder')).toHaveLength(0);
  });

  it('свободный строитель ставит шахту на целевой жиле', () => {
    const { world, ai } = aiWorld();
    spawnUnit(world, 'ai', 'infantry', 100, 20);
    spawnUnit(world, 'ai', 'infantry', 101, 20);
    spawnUnit(world, 'ai', 'builder', 100, 22);
    const commands = aiTick(world, ai);
    const build = commands.find((c) => c.type === 'build');
    expect(build).toBeDefined();
    if (build?.type !== 'build') return;
    expect(build.buildingKind).toBe('mine');
    const targetVeins = ai.targetVeinIds
      .map((id) => world.veins.find((v) => v.id === id))
      .filter((v): v is NonNullable<typeof v> => Boolean(v));
    expect(targetVeins.some((v) => v.col === build.col && v.row === build.row)).toBe(true);
    applyAll(world, commands);
    const mine = world.buildings.find((b) => b.kind === 'mine' && b.owner === 'ai');
    expect(mine).toBeDefined();
    expect(mine?.complete).toBe(false);
  });

  it('продолжает свою недостроенную постройку, затем строит базовые здания', () => {
    const { world, ai } = aiWorld();
    const builder = spawnUnit(world, 'ai', 'builder', 20, 20);
    const site = createBuildingSite(world, 'ai', 'barracks', 6, 58);
    const resumeCommands = aiTick(world, ai);
    const resume = resumeCommands.find((c) => c.type === 'resumeBuild');
    expect(resume).toBeDefined();
    if (resume?.type === 'resumeBuild') {
      expect(resume.buildingId).toBe(site.id);
      applyAll(world, resumeCommands);
      expect(builder.buildTargetId).toBe(site.id);
    }

    // Достраиваем вручную и освобождаем строителя.
    site.complete = true;
    builder.buildTargetId = undefined;
    builder.destination = undefined;

    // Занимаем целевые жилы шахтами, чтобы следующей задачей стали казармы.
    for (const veinId of ai.targetVeinIds) {
      const vein = world.veins.find((v) => v.id === veinId);
      if (!vein) continue;
      const mine = createBuildingSite(world, 'ai', 'mine', vein.col, vein.row);
      mine.complete = true;
    }
    for (let i = 0; i < AI.baseBarracksArmy; i++) {
      spawnUnit(world, 'ai', 'infantry', 90 + i, 20);
    }
    world.gold.ai = 1000;
    const commands = aiTick(world, ai);
    const build = commands.find(
      (c) => c.type === 'build' && c.buildingKind === 'barracks',
    );
    expect(build).toBeDefined();
    if (build?.type === 'build') {
      expect(canPlaceBuilding(world, 'barracks', build.col, build.row)).toBe(true);
      const base = MAP_LAYOUT.bases.ai.outer;
      const insideOuter =
        build.col >= base.col &&
        build.col + 2 <= base.col + base.cols &&
        build.row >= base.row &&
        build.row + 2 <= base.row + base.rows;
      expect(insideOuter).toBe(false);
    }
  });

  it('строит базовые stable/workshop по гейтам армии (8/10) вне кольца стен', () => {
    const setup = (
      army: number,
      buildings: readonly BuildableBuildingKind[],
      gold = 1000,
    ): { world: World; ai: ReturnType<typeof createAiState> } => {
      const { world, ai } = aiWorld();
      occupyTargetVeins(world, ai);
      spawnUnit(world, 'ai', 'builder', 20, 20);
      const spots = [
        { col: 100, row: 12 },
        { col: 102, row: 15 },
        { col: 102, row: 18 },
      ];
      buildings.forEach((kind, index) => {
        const spot = spots[index];
        if (!spot) throw new Error('нет места');
        const site = createBuildingSite(world, 'ai', kind, spot.col, spot.row);
        site.complete = true;
      });
      addArmy(world, army, 30, 30);
      world.gold.ai = gold;
      return { world, ai };
    };

    // Армия 7: до конюшни (8) не доросли — новых построек нет.
    const belowStable = setup(7, ['barracks']);
    expect(findBuildCommand(aiTick(belowStable.world, belowStable.ai))).toBeUndefined();

    // Армия 8: казарма уже есть → строит конюшню.
    const stable = setup(AI.baseStableArmy, ['barracks']);
    const stableCmd = findBuildCommand(aiTick(stable.world, stable.ai));
    expect(stableCmd?.buildingKind).toBe('stable');
    if (stableCmd) {
      expect(canPlaceBuilding(stable.world, 'stable', stableCmd.col, stableCmd.row)).toBe(true);
      expect(outsideBaseOuter('ai', stableCmd.col, stableCmd.row)).toBe(true);
    }

    // Армия 10: казарма и конюшня есть → строит мастерскую.
    const workshop = setup(AI.baseWorkshopArmy, ['barracks', 'stable']);
    const workshopCmd = findBuildCommand(aiTick(workshop.world, workshop.ai));
    expect(workshopCmd?.buildingKind).toBe('workshop');
    if (workshopCmd) {
      expect(canPlaceBuilding(workshop.world, 'workshop', workshopCmd.col, workshopCmd.row)).toBe(
        true,
      );
      expect(outsideBaseOuter('ai', workshopCmd.col, workshopCmd.row)).toBe(true);
    }
  });

  it('ставит передовую казарму у своего берега моста при армии ≥ 12 и золоте ≥ 120', () => {
    const setup = (
      army: number,
      gold: number,
    ): { world: World; ai: ReturnType<typeof createAiState> } => {
      const { world, ai } = aiWorld();
      occupyTargetVeins(world, ai);
      spawnUnit(world, 'ai', 'builder', 20, 20);
      const baseSpots = [
        { kind: 'barracks' as const, col: 100, row: 12 },
        { kind: 'stable' as const, col: 102, row: 15 },
        { kind: 'workshop' as const, col: 102, row: 18 },
      ];
      for (const spot of baseSpots) {
        const site = createBuildingSite(world, 'ai', spot.kind, spot.col, spot.row);
        site.complete = true;
      }
      addArmy(world, army, 30, 30);
      world.gold.ai = gold;
      return { world, ai };
    };

    // Ближайший к базе AI мост — (58,16,4×5); свой берег (со стороны центра) — col 62, row 18.
    const shore = { col: 62, row: 18 };

    const armyLow = setup(AI.forwardBarracksArmy - 1, 1000);
    expect(findBuildCommand(aiTick(armyLow.world, armyLow.ai))).toBeUndefined();

    const goldLow = setup(AI.forwardBarracksArmy, AI.forwardBarracksGold - 1);
    expect(findBuildCommand(aiTick(goldLow.world, goldLow.ai))).toBeUndefined();

    const ok = setup(AI.forwardBarracksArmy, 1000);
    const commands = aiTick(ok.world, ok.ai);
    const build = findBuildCommand(commands);
    expect(build?.buildingKind).toBe('barracks');
    if (!build) return;
    expect(canPlaceBuilding(ok.world, 'barracks', build.col, build.row)).toBe(true);
    for (let dc = 0; dc < 2; dc++) {
      for (let dr = 0; dr < 2; dr++) {
        expect(terrainAt(ok.world.map, build.col + dc, build.row + dr)).toBe(TERRAIN.PLAIN);
      }
    }
    const dist = Math.hypot(build.col + 1 - shore.col, build.row + 1 - shore.row);
    expect(dist).toBeLessThanOrEqual(AI.forwardBarracksBridgeRadiusTiles + 1e-6);
    expect(outsideBaseOuter('ai', build.col, build.row)).toBe(true);

    // После постановки передовой казармы у берега второй не заказывает.
    applyAll(ok.world, commands);
    const placed = lastBuilding(ok.world);
    placed.complete = true;
    const builder = ok.world.units.find((u) => u.owner === 'ai' && u.type === 'builder');
    if (builder) {
      builder.buildTargetId = undefined;
      builder.destination = undefined;
    }
    expect(findBuildCommand(aiTick(ok.world, ok.ai))).toBeUndefined();
  });

  it('параллельно заказывает юнитов в замке и достроенной казарме', () => {
    const { world, ai } = aiWorld();
    const barracks = createBuildingSite(world, 'ai', 'barracks', 100, 20);
    barracks.complete = true;
    for (let i = 0; i < AI.siegeMinArmy; i++) spawnUnit(world, 'ai', 'infantry', 95 + i, 22);
    world.gold.ai = 1000;
    const commands = aiTick(world, ai);
    const recruits = commands.filter((c) => c.type === 'recruit');
    const fromBarracks = recruits.filter((c) => c.type === 'recruit' && c.buildingId === barracks.id);
    const fromCastle = recruits.filter((c) => c.type === 'recruit' && c.buildingId === undefined);
    expect(fromBarracks.length).toBeGreaterThanOrEqual(1);
    expect(fromCastle.length).toBeGreaterThanOrEqual(1);
    for (const command of fromBarracks) {
      if (command.type !== 'recruit') continue;
      expect(['infantry', 'archer']).toContain(command.unitType);
    }
  });

  it('BUILD_ORDER содержит все 4 типа строений', () => {
    expect(BUILD_ORDER).toEqual(['barracks', 'stable', 'workshop', 'mine']);
  });
});

describe('Строители на настоящем движении', () => {
  function buildTime(starts: ReadonlyArray<readonly [number, number]>, shove = false): number {
    const world = freshWorld();
    world.gold.player = 1000;
    const builders = starts.map(([col, row]) => spawnUnit(world, 'player', 'builder', col, row));
    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: builders.map((unit) => unit.id),
      buildingKind: 'barracks',
      col: 6,
      row: 58,
    });
    const building = lastBuilding(world);
    let shoved = !shove;
    while (!isBuildingComplete(building) && world.timeSec < 60) {
      updateWorld(world, STEP);
      if (!shoved && (building.progressSec ?? 0) > 1) {
        builders[0].x -= 3 * TILE;
        shoved = true;
      }
    }
    expect(isBuildingComplete(building)).toBe(true);
    return world.timeSec;
  }

  it('второй строитель действительно ускоряет стройку, откуда бы ни пришёл', () => {
    const total = BUILDINGS.barracks.buildTimeSec ?? 0;
    expect(buildTime([[4, 58], [4, 60]])).toBeLessThan(total * 0.75);
    expect(buildTime([[4, 57], [4, 58]])).toBeLessThan(total * 0.75);
    expect(buildTime([[9, 58], [9, 59]])).toBeLessThan(total * 0.75);
  });

  it('вытолкнутый строитель сам возвращается и достраивает', () => {
    expect(buildTime([[4, 58]], true)).toBeLessThan(30);
  });

  it('строители достраивают здание, вокруг которого стоит толпа', () => {
    const world = freshWorld();
    world.gold.player = 1000;
    for (let row = 57; row <= 60; row++) {
      for (let col = 5; col <= 8; col++) {
        const inside = col >= 6 && col <= 7 && row >= 58 && row <= 59;
        if (!inside) spawnUnit(world, 'player', 'siege', col, row);
      }
    }
    const builders = [56, 58, 60].map((row) => spawnUnit(world, 'player', 'builder', 2, row));
    applyCommand(world, {
      type: 'build',
      player: 'player',
      builderIds: builders.map((unit) => unit.id),
      buildingKind: 'barracks',
      col: 6,
      row: 58,
    });
    const building = lastBuilding(world);
    while (!isBuildingComplete(building) && world.timeSec < 60) updateWorld(world, STEP);
    expect(isBuildingComplete(building)).toBe(true);
    for (const builder of builders) {
      expect(builder.buildTargetId).toBeUndefined();
      expect(builder.destination).toBeUndefined();
    }
  });

  it('до стройки не дойти — строитель освобождается', () => {
    const world = freshWorld();
    world.gold.player = 1000;
    const builder = spawnUnit(world, 'player', 'builder', 4, 58);
    // Строитель заперт: все соседние клетки заняты.
    for (let row = 57; row <= 59; row++) {
      for (let col = 3; col <= 5; col++) {
        if (col !== 4 || row !== 58) world.blockedTiles.add(tileIndex(world.map, col, row));
      }
    }
    const site = createBuildingSite(world, 'player', 'barracks', 12, 58);
    for (let row = 57; row <= 59; row++) {
      for (let col = 3; col <= 5; col++) {
        if (col !== 4 || row !== 58) world.blockedTiles.add(tileIndex(world.map, col, row));
      }
    }
    applyCommand(world, {
      type: 'resumeBuild',
      player: 'player',
      builderIds: [builder.id],
      buildingId: site.id,
    });
    expect(builder.buildTargetId).toBeUndefined();
    expect(builder.destination).toBeUndefined();
  });
});

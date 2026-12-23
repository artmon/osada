import { describe, expect, it } from 'vitest';
import {
  BUILDINGS,
  COMBAT,
  DAMAGE_MULTIPLIERS,
  RENDER,
  SIMULATION,
  UNITS,
  WORLD,
} from '../src/game/constants';
import { damageMultiplier, findEntity, updateCombat } from '../src/game/combat';
import { createMap, tileIndex } from '../src/game/map';
import type { Building, UnitType } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';

const STEP = SIMULATION.stepSec;
const TILE = WORLD.tileSize;

function runCombat(world: World, seconds: number): void {
  const ticks = Math.round(seconds / STEP);
  for (let i = 0; i < ticks; i++) updateCombat(world, STEP);
}

/** Мир без юнитов; постройки остаются (нужны для тестов стен/башен/замка). */
function freshWorld(): World {
  return createWorld(createMap());
}

function buildingOf(world: World, owner: 'player' | 'ai', kind: Building['kind'], col?: number): Building {
  const building = world.buildings.find(
    (b) => b.owner === owner && b.kind === kind && (col === undefined || b.col === col),
  );
  if (!building) throw new Error(`нет постройки ${owner}/${kind}/${col}`);
  return building;
}

describe('Множители урона (спека §7.1)', () => {
  it('матрица множителей совпадает со спекой', () => {
    expect(DAMAGE_MULTIPLIERS).toEqual({
      infantry: { infantry: 1, archer: 0.75, cavalry: 2, siege: 1.5, builder: 1 },
      archer: { infantry: 1.5, archer: 1, cavalry: 0.75, siege: 1, builder: 1 },
      cavalry: { infantry: 0.75, archer: 1.5, cavalry: 1, siege: 2, builder: 1 },
      siege: { infantry: 0.25, archer: 0.25, cavalry: 0.25, siege: 0.25, builder: 1 },
      builder: { infantry: 0, archer: 0, cavalry: 0, siege: 0, builder: 0 },
    });
    const types: UnitType[] = ['infantry', 'archer', 'cavalry', 'siege', 'builder'];
    for (const a of types) {
      for (const b of types) {
        expect(damageMultiplier(a, b)).toBe(DAMAGE_MULTIPLIERS[a][b]);
      }
    }
  });

  it('DPS умножается на множитель: пехота бьёт кавалерию ×2, осада пехоту ×0.25', () => {
    const world = freshWorld();
    const infantry = spawnUnit(world, 'player', 'infantry', 30, 25);
    const cavalry = spawnUnit(world, 'ai', 'cavalry', 31, 25);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [infantry.id],
      targetId: cavalry.id,
    });
    // Кавалерия не должна отвечать: hp ей хватит на 1 сек (6*... не важно), проверим урон за 1 тик.
    const before = cavalry.hp;
    updateCombat(world, STEP);
    expect(before - cavalry.hp).toBeCloseTo(
      UNITS.infantry.dps * DAMAGE_MULTIPLIERS.infantry.cavalry * STEP,
      6,
    );

    const world2 = freshWorld();
    const siege = spawnUnit(world2, 'player', 'siege', 30, 25);
    const enemyInf = spawnUnit(world2, 'ai', 'infantry', 32, 25);
    applyCommand(world2, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [siege.id],
      targetId: enemyInf.id,
    });
    const before2 = enemyInf.hp;
    updateCombat(world2, STEP);
    expect(before2 - enemyInf.hp).toBeCloseTo(
      UNITS.siege.dps * DAMAGE_MULTIPLIERS.siege.infantry * STEP,
      6,
    );
  });
});

describe('Автоатака', () => {
  it('бездействующий юнит дотягивается до врага в радиусе дальности + 1 и бьёт со своей дальности', () => {
    const world = freshWorld();
    const own = spawnUnit(world, 'player', 'archer', 30, 25);
    const startX = own.x;
    // Лучник: дальность 5, агрессия 6 клеток. Цель на 6 клетках — замечена, но ещё не достать.
    const enemy = spawnUnit(world, 'ai', 'siege', 36, 25);
    updateCombat(world, STEP);
    expect(enemy.hp).toBe(enemy.maxHp);
    expect(own.destination).toBeUndefined();
    expect(own.autoTargetId).toBe(enemy.id);

    let hitDistance: number | undefined = undefined;
    for (let i = 0; i < 60 && hitDistance === undefined; i++) {
      updateCombat(world, STEP);
      if (enemy.hp < enemy.maxHp) hitDistance = (enemy.x - own.x) / TILE;
    }
    expect(hitDistance).not.toBeUndefined();
    expect(hitDistance ?? Infinity).toBeLessThanOrEqual(UNITS.archer.attackRangeTiles + 1e-6);
    expect(own.x - startX).toBeLessThanOrEqual(COMBAT.idleLeashTiles * TILE + 1e-6);

    const world2 = freshWorld();
    spawnUnit(world2, 'player', 'archer', 30, 25);
    const far = spawnUnit(world2, 'ai', 'infantry', 37, 25);
    updateCombat(world2, STEP);
    expect(far.hp).toBe(far.maxHp);
  });

  it('бездействующего юнита нельзя увести дальше 1 клетки от его места', () => {
    const world = freshWorld();
    const own = spawnUnit(world, 'player', 'infantry', 30, 25);
    const startX = own.x;
    const bait = spawnUnit(world, 'ai', 'cavalry', 32, 25);
    for (let i = 0; i < 300; i++) {
      bait.hp = bait.maxHp;
      own.hp = own.maxHp;
      bait.x = own.x + 1.6 * TILE;
      updateCombat(world, STEP);
    }
    expect(own.x).toBeGreaterThan(startX);
    expect(own.x - startX).toBeLessThanOrEqual(COMBAT.idleLeashTiles * TILE + 1e-6);
  });

  it('приказ движения отключает автоатаку, пока юнит идёт', () => {
    const world = freshWorld();
    const own = spawnUnit(world, 'player', 'infantry', 30, 25);
    const enemy = spawnUnit(world, 'ai', 'infantry', 31, 25);
    applyCommand(world, { type: 'move', player: 'player', unitIds: [own.id], col: 30, row: 30 });
    expect(own.destination).not.toBeUndefined();
    updateCombat(world, STEP);
    expect(enemy.hp).toBe(enemy.maxHp);
    expect(own.autoTargetId).toBeUndefined();
  });
});

describe('Приказы атаки', () => {
  it('атака цели: юнит подходит и убивает цель, затем цель исчезает из мира', () => {
    const world = freshWorld();
    const archer = spawnUnit(world, 'player', 'archer', 30, 25);
    const target = spawnUnit(world, 'ai', 'infantry', 38, 25);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [archer.id],
      targetId: target.id,
    });
    expect(archer.attackTargetId).toBe(target.id);
    updateCombat(world, STEP);
    // Цель вне дальности 5 клеток — юнит получил клетку преследования.
    expect(archer.destination).not.toBeUndefined();

    for (let i = 0; i < 600 && findEntity(world, target.id); i++) {
      updateWorld(world, STEP);
    }
    expect(findEntity(world, target.id)).toBeUndefined();
    expect(world.units.some((u) => u.id === target.id)).toBe(false);
    expect(archer.attackTargetId).toBeUndefined();
  });

  it('нельзя атаковать свою цель; чужие юниты игнорируют приказ', () => {
    const world = freshWorld();
    const own = spawnUnit(world, 'player', 'infantry', 30, 25);
    const ownTarget = spawnUnit(world, 'player', 'archer', 31, 25);
    const enemy = spawnUnit(world, 'ai', 'infantry', 32, 25);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [own.id, enemy.id],
      targetId: ownTarget.id,
    });
    expect(own.attackTargetId).toBeUndefined();
    expect(enemy.attackTargetId).toBeUndefined();

    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [own.id, enemy.id],
      targetId: enemy.id,
    });
    expect(own.attackTargetId).toBe(enemy.id);
    expect(enemy.attackTargetId).toBeUndefined();
  });

  it('атака-движение: бьёт встреченного врага, затем идёт к точке и завершает приказ', () => {
    const world = freshWorld();
    const archer = spawnUnit(world, 'player', 'archer', 30, 25);
    const blocker = spawnUnit(world, 'ai', 'infantry', 33, 25);
    applyCommand(world, {
      type: 'attackMove',
      player: 'player',
      unitIds: [archer.id],
      col: 40,
      row: 25,
    });
    expect(archer.attackMove).toBe(true);
    expect(archer.attackMoveDestination).toEqual({ col: 40, row: 25 });

    updateCombat(world, STEP);
    expect(archer.autoTargetId).toBe(blocker.id);
    expect(blocker.hp).toBeLessThan(blocker.maxHp);

    for (let i = 0; i < 900 && findEntity(world, blocker.id); i++) updateCombat(world, STEP);
    expect(findEntity(world, blocker.id)).toBeUndefined();

    // Враг мёртв — возвращается к атака-движению к исходной точке.
    updateCombat(world, STEP);
    expect(archer.autoTargetId).toBeUndefined();
    expect(archer.attackMove).toBe(true);
    expect(archer.destination).not.toBeUndefined();
  });

  it('атака-движение без врагов доходит до точки и снимает приказ', () => {
    const world = freshWorld();
    const cavalry = spawnUnit(world, 'player', 'cavalry', 30, 25);
    applyCommand(world, {
      type: 'attackMove',
      player: 'player',
      unitIds: [cavalry.id],
      col: 34,
      row: 25,
    });
    for (let i = 0; i < 300; i++) updateWorld(world, STEP);
    expect(Math.floor(cavalry.x / TILE)).toBe(34);
    expect(Math.floor(cavalry.y / TILE)).toBe(25);
    expect(cavalry.attackMove).toBe(false);
    expect(cavalry.attackMoveDestination).toBeUndefined();
    expect(cavalry.destination).toBeUndefined();
  });

  it('стоп сбрасывает атаку, атака-движение и автоцель', () => {
    const world = freshWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 30, 25);
    const enemy = spawnUnit(world, 'ai', 'infantry', 45, 25);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [unit.id],
      targetId: enemy.id,
    });
    applyCommand(world, { type: 'stop', player: 'player', unitIds: [unit.id] });
    expect(unit.attackTargetId).toBeUndefined();
    expect(unit.autoTargetId).toBeUndefined();
    expect(unit.attackMove).toBe(false);
    expect(unit.destination).toBeUndefined();
  });
});

describe('Постройки и осада', () => {
  it('осада наносит по постройкам ×3, пехота ×1', () => {
    const world = freshWorld();
    const wall = buildingOf(world, 'ai', 'wall', 109);
    const siege = spawnUnit(world, 'player', 'siege', wall.col, wall.row - 2);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [siege.id],
      targetId: wall.id,
    });
    const before = wall.hp;
    runCombat(world, 1);
    expect(before - wall.hp).toBeCloseTo(UNITS.siege.dps * COMBAT.siegeBuildingMultiplier, 1);

    const world2 = freshWorld();
    const wall2 = buildingOf(world2, 'ai', 'wall', 109);
    const infantry = spawnUnit(world2, 'player', 'infantry', wall2.col, wall2.row - 1);
    applyCommand(world2, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [infantry.id],
      targetId: wall2.id,
    });
    const before2 = wall2.hp;
    runCombat(world2, 1);
    expect(before2 - wall2.hp).toBeCloseTo(UNITS.infantry.dps, 1);
  });

  it('приказ атаковать замок за стеной бьёт ближайшую стену на пути', () => {
    const world = freshWorld();
    const castle = buildingOf(world, 'ai', 'castle');
    const topWall = buildingOf(world, 'ai', 'wall', 109);
    const siege = spawnUnit(world, 'player', 'siege', 109, 8);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [siege.id],
      targetId: castle.id,
    });
    runCombat(world, 1);
    expect(castle.hp).toBe(castle.maxHp);
    expect(topWall.hp).toBeLessThan(topWall.maxHp);
  });

  it('уничтоженная стена удаляется, освобождает клетку и сбрасывает кэш пути', () => {
    const world = freshWorld();
    const wall = buildingOf(world, 'ai', 'wall', 109);
    wall.hp = 10;
    const siege = spawnUnit(world, 'player', 'siege', 109, 8);
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [siege.id],
      targetId: wall.id,
    });
    world.fieldCache.get({ col: 100, row: 20 }, world.blockedTiles);
    expect(world.fieldCache.count()).toBeGreaterThan(0);
    runCombat(world, 0.5);
    expect(world.buildings.includes(wall)).toBe(false);
    expect(world.blockedTiles.has(tileIndex(world.map, wall.col, wall.row))).toBe(false);
    expect(world.fieldCache.count()).toBe(0);
    expect(world.fades.length).toBeGreaterThan(0);
  });

  it('башня автоатакует ближайшего врага в радиусе 6 клеток (15 DPS)', () => {
    const world = freshWorld();
    const tower = buildingOf(world, 'ai', 'tower');
    // Оставляем только одну башню, чтобы не мешали соседние.
    world.buildings = world.buildings.filter((b) => b.id === tower.id);
    const target = spawnUnit(world, 'player', 'archer', tower.col, tower.row + 2);
    runCombat(world, 1);
    expect(target.hp).toBeCloseTo(UNITS.archer.hp - (BUILDINGS.tower.dps ?? 0), 4);

    const world2 = freshWorld();
    const tower2 = buildingOf(world2, 'ai', 'tower');
    world2.buildings = world2.buildings.filter((b) => b.id === tower2.id);
    const far = spawnUnit(world2, 'player', 'archer', tower2.col, tower2.row + 7);
    runCombat(world2, 1);
    expect(far.hp).toBe(far.maxHp);
  });

  it('20 атакующих одну стену идут к общей клетке подхода по A*-маршруту без flow field', () => {
    const world = freshWorld();
    const wall = buildingOf(world, 'ai', 'wall', 109);
    world.buildings = world.buildings.filter((b) => b.id === wall.id);
    world.blockedTiles.clear();
    world.blockedTiles.add(tileIndex(world.map, wall.col, wall.row));
    world.fieldCache.clear();

    const units = [];
    for (let i = 0; i < 20; i++) {
      const col = 104 + (i % 10);
      const row = 5 + Math.floor(i / 10) * 2;
      units.push(spawnUnit(world, 'player', 'infantry', col, row));
    }
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: units.map((u) => u.id),
      targetId: wall.id,
    });
    // 1-й тик: бой назначает общую клетку подхода и включает A*.
    updateWorld(world, STEP);
    const destination = units[0].destination;
    expect(destination).not.toBeUndefined();
    for (const unit of units) {
      expect(unit.destination).toEqual(destination);
      expect(unit.usePath).toBe(true);
    }

    // 2-й тик: каждый строит свой A*-маршрут, flow field не создаётся вовсе.
    updateWorld(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
    for (const unit of units) expect(unit.path).not.toBeUndefined();

    // Следующие тики переиспользуют маршруты, пока цель стоит на месте.
    updateWorld(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
    for (const unit of units) expect(unit.path).not.toBeUndefined();
  });

  it('20 атакующих 5 разных построек: общая клетка на постройку, flow field не создаётся', () => {
    const world = freshWorld();
    const targets = world.buildings.filter(
      (b) => b.owner === 'ai' && b.kind === 'wall' && b.row === 10 && b.col >= 106 && b.col < 111,
    );
    expect(targets).toHaveLength(5);
    world.buildings = targets;
    world.blockedTiles.clear();
    for (const b of targets) world.blockedTiles.add(tileIndex(world.map, b.col, b.row));
    world.fieldCache.clear();

    const units = [];
    for (const target of targets) {
      const unitIds: number[] = [];
      for (const row of [2, 4, 6, 8]) {
        const unit = spawnUnit(world, 'player', 'infantry', target.col, row);
        units.push(unit);
        unitIds.push(unit.id);
      }
      applyCommand(world, {
        type: 'attackTarget',
        player: 'player',
        unitIds,
        targetId: target.id,
      });
    }
    expect(units).toHaveLength(20);
    updateWorld(world, STEP);
    const destinations = new Set<string>();
    for (const unit of units) {
      expect(unit.destination).not.toBeUndefined();
      expect(unit.usePath).toBe(true);
      if (unit.destination) destinations.add(`${unit.destination.col},${unit.destination.row}`);
    }
    expect(destinations.size).toBe(5);

    updateWorld(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
    updateWorld(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
  });

  it('40 преследователей с разными целями-юнитами не строят flow field на цель', () => {
    const world = freshWorld();
    // Убираем постройки, чтобы никто не отвлекался на стены/замки.
    world.buildings = [];
    world.blockedTiles.clear();
    world.fieldCache.clear();
    const pursuers = [];
    const targets = [];
    for (let i = 0; i < 40; i++) {
      const col = 64 + (i % 20);
      const row = 3 + Math.floor(i / 20) * 4;
      pursuers.push(spawnUnit(world, 'player', 'infantry', col, row));
      targets.push(spawnUnit(world, 'ai', 'archer', col + 8, row));
    }
    for (let i = 0; i < 40; i++) {
      applyCommand(world, {
        type: 'attackTarget',
        player: 'player',
        unitIds: [pursuers[i].id],
        targetId: targets[i].id,
      });
    }
    for (let tick = 0; tick < 3; tick++) updateWorld(world, STEP);
    expect(world.fieldCache.count()).toBe(0);
    for (const unit of pursuers) {
      expect(unit.usePath).toBe(true);
      expect(unit.path).not.toBeUndefined();
    }
  });

  it('смерть юнита удаляет его, пишет статистику потерь и создаёт затухание с типом и id погибшего', () => {
    const world = freshWorld();
    const victim = spawnUnit(world, 'player', 'infantry', 30, 25);
    victim.hp = 0.1;
    spawnUnit(world, 'ai', 'archer', 33, 25);
    updateCombat(world, STEP);
    expect(world.units.some((u) => u.id === victim.id)).toBe(false);
    expect(world.stats.player.lost).toBe(1);
    expect(world.fades).toHaveLength(1);
    expect(world.fades[0].ttl).toBeCloseTo(RENDER.deathFadeSec, 6);
    expect(world.fades[0].unitType).toBe('infantry');
    expect(world.fades[0].unitId).toBe(victim.id);
  });

  it('атака ближней цели: пехота бьёт лучника с множителем ×0.75 в упор', () => {
    const world = freshWorld();
    const infantry = spawnUnit(world, 'player', 'infantry', 30, 25);
    const target = spawnUnit(world, 'ai', 'archer', 31, 25);
    target.hp = 100;
    applyCommand(world, {
      type: 'attackTarget',
      player: 'player',
      unitIds: [infantry.id],
      targetId: target.id,
    });
    updateCombat(world, STEP);
    expect(target.hp).toBeCloseTo(
      100 - UNITS.infantry.dps * DAMAGE_MULTIPLIERS.infantry.archer * STEP,
      6,
    );
    expect(infantry.attackFlashTtl).toBe(COMBAT.attackFlashSec);
  });
});

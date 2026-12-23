import { describe, expect, it } from 'vitest';
import { BUILDINGS, ECONOMY, MAP_LAYOUT, PATHFINDING, UNIT_ORDER, WORLD } from '../src/game/constants';
import { createMap, isWalkable, tileIndex } from '../src/game/map';
import { FlowFieldCache } from '../src/game/pathfinding';
import {
  applyCommand,
  buildingAtTile,
  createWorld,
  spawnUnit,
  veinAtTile,
  type World,
} from '../src/game/world';

function mirror(col: number, row: number): { col: number; row: number } {
  return { col: WORLD.cols - 1 - col, row: WORLD.rows - 1 - row };
}

describe('Начальный мир', () => {
  it('создаёт базы, жилы и блокирует клетки построек', () => {
    const world = createWorld(createMap());

    const castles = world.buildings.filter((b) => b.kind === 'castle');
    const towers = world.buildings.filter((b) => b.kind === 'tower');
    const walls = world.buildings.filter((b) => b.kind === 'wall');
    expect(castles).toHaveLength(2);
    expect(towers).toHaveLength(4);
    expect(walls).toHaveLength(32);
    expect(world.veins).toHaveLength(6);

    for (const b of world.buildings) {
      expect(b.hp).toBe(BUILDINGS[b.kind].hp);
      expect(b.maxHp).toBe(b.hp);
      expect(b.cols).toBe(BUILDINGS[b.kind].cols);
      expect(b.rows).toBe(BUILDINGS[b.kind].rows);
      for (let r = b.row; r < b.row + b.rows; r++) {
        for (let c = b.col; c < b.col + b.cols; c++) {
          expect(world.blockedTiles.has(tileIndex(world.map, c, r))).toBe(true);
          expect(isWalkable(world.map, c, r, world.blockedTiles)).toBe(false);
        }
      }
    }
    for (const vein of world.veins) {
      expect(veinAtTile(world, vein.col, vein.row)).toBe(vein);
      expect(isWalkable(world.map, vein.col, vein.row, world.blockedTiles)).toBe(true);
    }
  });

  it('симметричен поворотом на 180°: постройки и жилы', () => {
    const world = createWorld(createMap());
    for (const b of world.buildings) {
      const m = mirror(b.col + b.cols - 1, b.row + b.rows - 1);
      const twin = buildingAtTile(world, m.col, m.row);
      expect(twin, `зеркало ${b.kind} (${b.col},${b.row})`).toBeDefined();
      expect(twin?.kind).toBe(b.kind);
      expect(twin?.cols).toBe(b.cols);
      expect(twin?.rows).toBe(b.rows);
      expect(twin?.owner).not.toBe(b.owner);
    }
    for (const vein of world.veins) {
      const m = mirror(vein.col, vein.row);
      expect(veinAtTile(world, m.col, m.row), `зеркало жилы (${vein.col},${vein.row})`).toBeDefined();
    }
  });

  it('проход в стене каждой базы свободен и ведёт наружу', () => {
    const world = createWorld(createMap());
    for (const base of [MAP_LAYOUT.bases.player, MAP_LAYOUT.bases.ai]) {
      for (let c = base.gate.col; c < base.gate.col + base.gate.cols; c++) {
        expect(buildingAtTile(world, c, base.gate.row)).toBeUndefined();
        expect(isWalkable(world.map, c, base.gate.row, world.blockedTiles)).toBe(true);
      }
    }
  });

  it('стартует без юнитов: все жилы нейтральны, у каждого базовый доход замка', () => {
    const world = createWorld(createMap());
    expect(world.units).toHaveLength(0);
    for (const vein of world.veins) {
      expect(vein.controller).toBeUndefined();
    }
    expect(world.gold.player).toBe(ECONOMY.startingGold);
    expect(world.gold.ai).toBe(ECONOMY.startingGold);
    expect(world.incomePerSec).toEqual({
      player: ECONOMY.castleIncomePerSec,
      ai: ECONOMY.castleIncomePerSec,
    });
    expect(UNIT_ORDER).toEqual(['infantry', 'archer', 'cavalry', 'siege', 'builder']);
  });
});

describe('Приказы мира', () => {
  function emptyWorld(): World {
    const world = createWorld(createMap());
    world.units.length = 0;
    world.veins.length = 0;
    for (const vein of MAP_LAYOUT.veins) {
      world.veins.push({ id: world.nextId++, col: vein.col, row: vein.row, controller: undefined });
    }
    return world;
  }

  it('move назначает цель только живым своим юнитам', () => {
    const world = emptyWorld();
    const own = spawnUnit(world, 'player', 'infantry', 20, 20);
    const enemy = spawnUnit(world, 'ai', 'infantry', 30, 20);
    const otherOwn = spawnUnit(world, 'player', 'archer', 21, 20);

    applyCommand(world, {
      type: 'move',
      player: 'player',
      unitIds: [own.id, enemy.id, 9999],
      col: 25,
      row: 20,
    });
    expect(own.destination).toEqual({ col: 25, row: 20 });
    expect(enemy.destination).toBeUndefined();
    expect(otherOwn.destination).toBeUndefined();
  });

  it('stop снимает цель только у своих юнитов', () => {
    const world = emptyWorld();
    const own = spawnUnit(world, 'player', 'infantry', 20, 20);
    const enemy = spawnUnit(world, 'ai', 'infantry', 30, 20);
    own.destination = { col: 25, row: 20 };
    enemy.destination = { col: 35, row: 20 };

    applyCommand(world, { type: 'stop', player: 'player', unitIds: [own.id, enemy.id] });
    expect(own.destination).toBeUndefined();
    expect(enemy.destination).toEqual({ col: 35, row: 20 });
  });

  it('игнорирует цель вне карты, на жиле и с пустым списком юнитов', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 20, 20);

    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: -1, row: 20 });
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: 20, row: WORLD.rows });
    expect(unit.destination).toBeUndefined();

    const vein = world.veins[0];
    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: vein.col, row: vein.row });
    expect(unit.destination).toBeUndefined();

    applyCommand(world, { type: 'move', player: 'player', unitIds: [], col: 25, row: 20 });
    expect(unit.destination).toBeUndefined();
  });

  it('цель на своей постройке заменяется ближайшей проходимой клеткой', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 20, 20);
    const castle = MAP_LAYOUT.bases.player.castle;

    applyCommand(world, {
      type: 'move',
      player: 'player',
      unitIds: [unit.id],
      col: castle.col,
      row: castle.row,
    });
    const destination = unit.destination;
    expect(destination).not.toBeUndefined();
    if (!destination) return;
    expect(isWalkable(world.map, destination.col, destination.row, world.blockedTiles)).toBe(true);
    expect(destination).toEqual({ col: MAP_LAYOUT.bases.player.gate.col, row: MAP_LAYOUT.bases.player.gate.row });
  });

  it('цель в воде или лесу заменяется ближайшей проходимой', () => {
    const world = emptyWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 20, 20);

    applyCommand(world, { type: 'move', player: 'player', unitIds: [unit.id], col: MAP_LAYOUT.river.col, row: 30 });
    const riverTarget = unit.destination;
    expect(riverTarget).not.toBeUndefined();
    if (!riverTarget) return;
    expect(isWalkable(world.map, riverTarget.col, riverTarget.row, world.blockedTiles)).toBe(true);

    const forest = MAP_LAYOUT.forests[0];
    applyCommand(world, {
      type: 'move',
      player: 'player',
      unitIds: [unit.id],
      col: forest.col + 1,
      row: forest.row + 1,
    });
    const forestTarget = unit.destination;
    expect(forestTarget).not.toBeUndefined();
    if (!forestTarget) return;
    expect(isWalkable(world.map, forestTarget.col, forestTarget.row, world.blockedTiles)).toBe(true);
  });
});

describe('Кэш flow field', () => {
  it('переиспользует поле для той же цели и вытесняет старое по LRU', () => {
    const map = createMap();
    const cache = new FlowFieldCache(map, PATHFINDING.flowFieldCacheSize);
    const a = cache.get({ col: 20, row: 20 });
    expect(cache.get({ col: 20, row: 20 })).toBe(a);
    expect(cache.count()).toBe(1);

    for (let i = 1; i < PATHFINDING.flowFieldCacheSize; i++) {
      cache.get({ col: 20 + i, row: 20 });
    }
    expect(cache.count()).toBe(PATHFINDING.flowFieldCacheSize);
    // Обращение к самому старому должно сделать его свежим.
    expect(cache.get({ col: 20, row: 20 })).toBe(a);
    cache.get({ col: 20 + PATHFINDING.flowFieldCacheSize, row: 20 });
    expect(cache.count()).toBe(PATHFINDING.flowFieldCacheSize);
    expect(cache.get({ col: 20, row: 20 })).toBe(a);
    // Цель 21 вытеснена.
    expect(cache.get({ col: 21, row: 20 })).not.toBe(cache.get({ col: 20, row: 20 }));
  });

  it('разный набор препятствий не делит кэш', () => {
    const map = createMap();
    const cache = new FlowFieldCache(map, 4);
    const blockedA = new Set<number>([tileIndex(map, 20, 20)]);
    const blockedB = new Set<number>([tileIndex(map, 20, 21)]);
    const fieldA = cache.get({ col: 25, row: 20 }, blockedA);
    const fieldB = cache.get({ col: 25, row: 20 }, blockedB);
    expect(fieldB).not.toBe(fieldA);
    expect(cache.get({ col: 25, row: 20 }, blockedA)).toBe(fieldA);
  });
});

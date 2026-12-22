import { describe, expect, it } from 'vitest';
import { createAiState, updateAi } from '../src/game/ai';
import { AI, BUILDINGS, FOG, MAP_LAYOUT, SIMULATION, TERRAIN, UNITS, WORLD } from '../src/game/constants';
import {
  createFogGrid,
  FOG_STATE,
  fogStateAt,
  isBuildingVisibleTo,
  isCellExplored,
  isCellVisible,
  isUnitVisibleTo,
  recomputeFog,
  updateFog,
} from '../src/game/fog';
import { createBuildingSite } from '../src/game/construction';
import { createMap, tileIndex } from '../src/game/map';
import type { Building, BuildingKind, PlayerId } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';

const TILE = WORLD.tileSize;

/** Карта без леса и реки — чтобы проверять радиусы/лучи без случайных препятствий. */
function openWorld(): World {
  const map = createMap();
  map.terrain.fill(TERRAIN.PLAIN);
  const world = createWorld(map);
  world.buildings.length = 0;
  world.blockedTiles.clear();
  return world;
}

function makeBuilding(
  id: number,
  owner: PlayerId,
  kind: BuildingKind,
  col: number,
  row: number,
): Building {
  const stats = BUILDINGS[kind];
  return {
    id,
    owner,
    kind,
    col,
    row,
    cols: stats.cols,
    rows: stats.rows,
    hp: stats.hp,
    maxHp: stats.hp,
  };
}

function rebuildBlocked(world: World): void {
  world.blockedTiles.clear();
  for (const building of world.buildings) {
    if (building.hp <= 0) continue;
    for (let row = building.row; row < building.row + building.rows; row++) {
      for (let col = building.col; col < building.col + building.cols; col++) {
        world.blockedTiles.add(tileIndex(world.map, col, row));
      }
    }
  }
}

describe('Туман войны: состояния и обзор', () => {
  it('в начале партии видна своя база, база врага — неизвестна; клетки вне карты неизвестны', () => {
    const world = createWorld(createMap());
    const fog = createFogGrid(world.map, 'player');
    expect(fogStateAt(fog, 0, 0)).toBe(FOG_STATE.Unknown);

    recomputeFog(world, fog);
    const playerCastle = MAP_LAYOUT.bases.player.castle;
    const aiCastle = MAP_LAYOUT.bases.ai.castle;
    expect(
      isCellVisible(fog, playerCastle.col + 1, playerCastle.row + 1),
    ).toBe(true);
    expect(
      fogStateAt(fog, aiCastle.col + 1, aiCastle.row + 1),
    ).toBe(FOG_STATE.Unknown);
    expect(fogStateAt(fog, -1, 0)).toBe(FOG_STATE.Unknown);
    expect(fogStateAt(fog, WORLD.cols, 0)).toBe(FOG_STATE.Unknown);
  });

  it('радиус обзора юнита равен visionTiles его типа', () => {
    for (const type of ['infantry', 'archer', 'cavalry', 'siege'] as const) {
      const world = openWorld();
      const cx = 30;
      const cy = 30;
      spawnUnit(world, 'player', type, cx, cy);
      const fog = createFogGrid(world.map, 'player');
      recomputeFog(world, fog);
      const r = UNITS[type].visionTiles;
      expect(isCellVisible(fog, cx + r, cy)).toBe(true);
      expect(isCellVisible(fog, cx, cy + r)).toBe(true);
      expect(isCellVisible(fog, cx + r + 1, cy)).toBe(false);
      expect(isCellVisible(fog, cx, cy + r + 1)).toBe(false);
    }
  });

  it('замок видит на 8 клеток, башня — на 9; стены и жилы обзор не дают', () => {
    // Только замок игрока (без стен, башен и юнитов).
    const castleWorld = openWorld();
    castleWorld.buildings.push(makeBuilding(9001, 'player', 'castle', 40, 40));
    rebuildBlocked(castleWorld);
    const castleFog = createFogGrid(castleWorld.map, 'player');
    recomputeFog(castleWorld, castleFog);
    // Центр замка — середина его прямоугольника.
    const castleCenterCol = 40 + Math.floor(BUILDINGS.castle.cols / 2);
    const castleCenterRow = 40 + Math.floor(BUILDINGS.castle.rows / 2);
    expect(isCellVisible(castleFog, castleCenterCol + FOG.castleVisionTiles, castleCenterRow)).toBe(true);
    expect(isCellVisible(castleFog, castleCenterCol + FOG.castleVisionTiles + 1, castleCenterRow)).toBe(false);

    // Только башня.
    const towerWorld = openWorld();
    towerWorld.buildings.push(makeBuilding(9002, 'player', 'tower', 40, 40));
    rebuildBlocked(towerWorld);
    const towerFog = createFogGrid(towerWorld.map, 'player');
    recomputeFog(towerWorld, towerFog);
    expect(isCellVisible(towerFog, 40, 40 - FOG.towerVisionTiles)).toBe(true);
    expect(isCellVisible(towerFog, 40, 40 - FOG.towerVisionTiles - 1)).toBe(false);

    // Одна стена игрока — света нет.
    const wallWorld = openWorld();
    wallWorld.buildings.push(makeBuilding(9003, 'player', 'wall', 40, 40));
    rebuildBlocked(wallWorld);
    const wallFog = createFogGrid(wallWorld.map, 'player');
    recomputeFog(wallWorld, wallFog);
    expect(fogStateAt(wallFog, 40, 40)).toBe(FOG_STATE.Unknown);

    // Жила сама не светит.
    const world = openWorld();
    const veinFog = createFogGrid(world.map, 'player');
    recomputeFog(world, veinFog);
    for (const vein of world.veins) {
      expect(fogStateAt(veinFog, vein.col, vein.row)).toBe(FOG_STATE.Unknown);
    }
  });

  it('достроенное здание открывает обзор, недостроенное — нет', () => {
    const world = openWorld();
    const grid = createFogGrid(world.map);
    const site = createBuildingSite(world, 'player', 'barracks', 40, 45);
    recomputeFog(world, grid);
    expect(isCellVisible(grid, 39, 45)).toBe(false);
    site.complete = true;
    recomputeFog(world, grid);
    expect(isCellVisible(grid, 39, 45)).toBe(true);
    const center = 41;
    const vision = BUILDINGS.barracks.visionTiles ?? 0;
    expect(isCellVisible(grid, center + vision, 46)).toBe(true);
    expect(isCellVisible(grid, center + vision + 1, 46)).toBe(false);
  });

  it('лес блокирует обзор за собой, но сама клетка леса видна', () => {
    const world = openWorld();
    const map = world.map;
    // Полоса леса на col 31, rows 28..32.
    for (let row = 28; row <= 32; row++) {
      map.terrain[row * map.cols + 31] = TERRAIN.FOREST;
    }
    spawnUnit(world, 'player', 'infantry', 30, 30);
    const fog = createFogGrid(map, 'player');
    recomputeFog(world, fog);
    expect(isCellVisible(fog, 31, 30)).toBe(true);
    // За лесом на расстоянии 2 (итого 3 от юнита) — не видно.
    expect(isCellVisible(fog, 32, 30)).toBe(false);
    // В открытую сторону (вниз) видно.
    expect(isCellVisible(fog, 30, 34)).toBe(true);
  });

  it('вода обзор не блокирует', () => {
    const world = openWorld();
    const map = world.map;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 58; col < 62; col++) {
        map.terrain[row * map.cols + col] = TERRAIN.WATER;
      }
    }
    spawnUnit(world, 'player', 'archer', 57, 30);
    const fog = createFogGrid(map, 'player');
    recomputeFog(world, fog);
    // Через 4 клетки воды на расстоянии 7 (радиус лучника 7) — видно.
    expect(isCellVisible(fog, 64, 30)).toBe(true);
  });

  it('стены и постройки блокируют обзор за собой', () => {
    const world = openWorld();
    world.buildings.push(makeBuilding(9100, 'ai', 'wall', 32, 30));
    rebuildBlocked(world);
    spawnUnit(world, 'player', 'infantry', 30, 30);
    const fog = createFogGrid(world.map, 'player');
    recomputeFog(world, fog);
    expect(isCellVisible(fog, 32, 30)).toBe(true);
    expect(isCellVisible(fog, 34, 30)).toBe(false);

    // Стена разрушена — обзор открывается.
    world.buildings.length = 0;
    rebuildBlocked(world);
    recomputeFog(world, fog);
    expect(isCellVisible(fog, 34, 30)).toBe(true);
  });

  it('свои юниты видны всегда, враги — только на видимой клетке; разведанное запоминается', () => {
    const world = openWorld();
    const own = spawnUnit(world, 'player', 'infantry', 30, 30);
    const enemy = spawnUnit(world, 'ai', 'infantry', 37, 30);
    const fog = createFogGrid(world.map, 'player');
    recomputeFog(world, fog);

    expect(isUnitVisibleTo(fog, own)).toBe(true);
    // Враг на расстоянии 7 — вне радиуса пехоты 5.
    expect(isUnitVisibleTo(fog, enemy)).toBe(false);
    expect(fogStateAt(fog, 37, 30)).toBe(FOG_STATE.Unknown);

    // Подводим своего юнита ближе: клетка врага (расстояние 4) видна.
    own.x = (33 + 0.5) * TILE;
    recomputeFog(world, fog);
    expect(isUnitVisibleTo(fog, enemy)).toBe(true);
    expect(fogStateAt(fog, 37, 30)).toBe(FOG_STATE.Visible);

    // Отводим обратно: клетка врага становится разведанной, но не видимой.
    own.x = (30 + 0.5) * TILE;
    recomputeFog(world, fog);
    expect(isUnitVisibleTo(fog, enemy)).toBe(false);
    expect(fogStateAt(fog, 37, 30)).toBe(FOG_STATE.Explored);
    expect(isCellExplored(fog, 37, 30)).toBe(true);
    expect(isCellVisible(fog, 37, 30)).toBe(false);

    // Свой юнит виден даже там, где туман ещё не пересчитан.
    own.x = (100 + 0.5) * TILE;
    expect(isUnitVisibleTo(fog, own)).toBe(true);
  });

  it('вражеские постройки видны, если разведана хотя бы одна их клетка; свои — всегда', () => {
    const world = openWorld();
    const ownCastle = makeBuilding(9200, 'player', 'castle', 90, 70);
    const enemyTower = makeBuilding(9201, 'ai', 'tower', 36, 30);
    world.buildings.push(ownCastle, enemyTower);
    rebuildBlocked(world);
    spawnUnit(world, 'player', 'infantry', 30, 30);
    const fog = createFogGrid(world.map, 'player');
    recomputeFog(world, fog);

    expect(isBuildingVisibleTo(fog, ownCastle)).toBe(true);
    // Башня на расстоянии 6 от пехоты — за пределами обзора.
    expect(isBuildingVisibleTo(fog, enemyTower)).toBe(false);

    // Разведали клетку башни (например, лучником с радиусом 7).
    const archer = spawnUnit(world, 'player', 'archer', 30, 30);
    recomputeFog(world, fog);
    expect(fogStateAt(fog, 36, 30)).toBe(FOG_STATE.Visible);
    expect(isBuildingVisibleTo(fog, enemyTower)).toBe(true);

    // Уводим обоих юнитов: клетка башни становится разведанной, постройка всё ещё видна.
    archer.x = (20 + 0.5) * TILE;
    world.units[0].x = (20 + 0.5) * TILE;
    recomputeFog(world, fog);
    expect(fogStateAt(fog, 36, 30)).toBe(FOG_STATE.Explored);
    expect(isBuildingVisibleTo(fog, enemyTower)).toBe(true);
  });

  it('пересчёт сетки идёт не чаще 5 раз/сек и обновляется при движении', () => {
    const world = openWorld();
    const unit = spawnUnit(world, 'player', 'infantry', 30, 30);
    const fog = createFogGrid(world.map, 'player');
    const step = SIMULATION.stepSec;

    updateFog(world, fog, step);
    const rev1 = fog.revision;
    expect(rev1).toBe(1);
    expect(isCellVisible(fog, 34, 30)).toBe(true);

    // Юнит телепортирован далеко: до 0.2 с сетка не пересчитывается.
    unit.x = (70 + 0.5) * TILE;
    unit.y = (20 + 0.5) * TILE;
    let elapsed = step;
    updateFog(world, fog, step);
    expect(fog.revision).toBe(rev1);
    expect(isCellVisible(fog, 74, 20)).toBe(false);

    // Досчитываем до интервала обновления — сетка пересчитана, новая позиция видна.
    while (fog.revision === rev1 && elapsed < FOG.updateIntervalSec * 2) {
      updateFog(world, fog, step);
      elapsed += step;
    }
    expect(fog.revision).toBeGreaterThan(rev1);
    expect(isCellVisible(fog, 74, 20)).toBe(true);

    // За интервал (0.5 с = 15 шагов) должно быть ~2–3 пересчёта, не 15.
    const before = fog.revision;
    for (let i = 0; i < 15; i++) updateFog(world, fog, step);
    const updates = fog.revision - before;
    expect(updates).toBeGreaterThanOrEqual(2);
    expect(updates).toBeLessThanOrEqual(3);
  });

  it('ИИ игнорирует туман: волна запускается при пустой сетке игрока', () => {
    const world = createWorld(createMap());
    const ai = createAiState(world, 'ai');
    world.gold.ai = 0;
    const order = ['siege', 'infantry', 'archer', 'cavalry'] as const;
    for (let i = 0; i < AI.waveMinArmy; i++) {
      const unitType = i < 2 ? 'siege' : order[i % order.length];
      spawnUnit(world, 'ai', unitType, 90 + (i % 10), 2 + Math.floor(i / 10));
    }
    const fog = createFogGrid(world.map, 'player');
    // Туман игрока вообще не пересчитан — всё неизвестно.
    expect(fog.revision).toBe(0);
    for (let i = 0; i < Math.ceil(AI.thinkIntervalSec / SIMULATION.stepSec) + 2; i++) {
      for (const command of updateAi(world, ai, SIMULATION.stepSec)) applyCommand(world, command);
      updateWorld(world, SIMULATION.stepSec);
    }
    expect(ai.waveActive).toBe(true);
    expect(ai.waveStage).toBe('bridge');
  });
});

// Местность Roblox-версии (спека .claude/roblox-grafika.md §5): раскладка декора, земли и моделей.

import { describe, expect, it } from 'vitest';
import { MAP_LAYOUT, TERRAIN, WORLD } from '../src/game/constants';
import { createMap, terrainAt } from '../src/game/map';
import { MAP_STUDS, VIEW } from '../roblox/src/shared/cameraMath';
import { SCENERY_MODELS, SCENERY_ORDER, WORLD_TEXTURES } from '../roblox/src/shared/models';
import {
  chance,
  edgeProps,
  forestProps,
  GROUND,
  groundAt,
  groundHeight,
  groundProps,
  isTrail,
  SCENERY,
  smoothNoise,
  tilesOutside,
  type Prop,
} from '../roblox/src/shared/scenery';

const map = createMap();
const S = VIEW.studsPerTile;

function topOf(prop: Prop): number {
  const model = SCENERY_MODELS[prop.model];
  return prop.y + (model.y + model.height / 2) * prop.scale * prop.stretch;
}

describe('модели местности', () => {
  it('у каждой модели есть меш, размеры и место в очереди загрузки', () => {
    expect([...SCENERY_ORDER].sort()).toEqual(Object.keys(SCENERY_MODELS).sort());
    expect(new Set(SCENERY_ORDER).size).toBe(SCENERY_ORDER.length);
    for (const [name, model] of Object.entries(SCENERY_MODELS)) {
      expect(model.meshId, name).toMatch(/^\d+$/);
      expect(Math.min(model.width, model.height, model.depth), name).toBeGreaterThan(0);
    }
    expect(WORLD_TEXTURES.own).not.toBe(WORLD_TEXTURES.enemy);
  });
});

describe('повторяемый случай', () => {
  it('остаётся в пределах 0…1 и за краем карты, значения разнообразны', () => {
    const seen = new Set<number>();
    for (let row = -SCENERY.marginTiles; row < WORLD.rows + SCENERY.marginTiles; row += 3) {
      for (let col = -SCENERY.marginTiles; col < WORLD.cols + SCENERY.marginTiles; col += 3) {
        const value = chance(col, row, 7);
        seen.add(Math.floor(value * 20));
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(1);
        const noise = smoothNoise(col, row, 9, 7);
        expect(noise).toBeGreaterThanOrEqual(0);
        expect(noise).toBeLessThanOrEqual(1);
      }
    }
    expect(seen.size).toBe(20);
  });

  it('две сборки дают один и тот же мир', () => {
    expect(forestProps()).toEqual(forestProps());
    expect(groundProps()).toEqual(groundProps());
    expect(edgeProps()).toEqual(edgeProps());
  });
});

describe('земля', () => {
  it('лес и река раскрашены по карте логики', () => {
    for (let row = 0; row < WORLD.rows; row++) {
      for (let col = 0; col < WORLD.cols; col++) {
        const terrain = terrainAt(map, col, row);
        const ground = groundAt(col, row);
        expect(ground === GROUND.forest).toBe(terrain === TERRAIN.FOREST);
        expect(ground === GROUND.river).toBe(terrain === TERRAIN.WATER || terrain === TERRAIN.BRIDGE);
      }
    }
  });

  it('тропа ведёт от ворот к обоим мостам и нигде не заходит в лес', () => {
    for (const base of [MAP_LAYOUT.bases.player, MAP_LAYOUT.bases.ai]) {
      // Обход по клеткам тропы от клетки перед воротами.
      const outward = base.gate.row === base.outer.row ? -1 : 1;
      const queue: { col: number; row: number }[] = [{ col: base.gate.col, row: base.gate.row + outward }];
      const seen = new Set([`${queue[0].col},${queue[0].row}`]);
      expect(isTrail(queue[0].col, queue[0].row)).toBe(true);
      for (const cell of queue) {
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const col = cell.col + dc;
          const row = cell.row + dr;
          if (seen.has(`${col},${row}`) || groundAt(col, row) !== GROUND.path) continue;
          seen.add(`${col},${row}`);
          queue.push({ col, row });
        }
      }
      const side = base === MAP_LAYOUT.bases.player ? MAP_LAYOUT.river.col - 1 : MAP_LAYOUT.river.col + MAP_LAYOUT.river.cols;
      for (const bridge of MAP_LAYOUT.bridges) {
        const reached = Array.from({ length: bridge.rows }, (_, i) => seen.has(`${side},${bridge.row + i}`));
        expect(reached).toContain(true);
      }
    }
    for (let row = 0; row < WORLD.rows; row++) {
      for (let col = 0; col < WORLD.cols; col++) {
        if (isTrail(col, row)) expect(terrainAt(map, col, row), `${col},${row}`).not.toBe(TERRAIN.FOREST);
      }
    }
  });

  it('карта плоская, холмы за краем растут постепенно', () => {
    for (let row = -SCENERY.marginTiles; row < WORLD.rows + SCENERY.marginTiles; row++) {
      for (let col = -SCENERY.marginTiles; col < WORLD.cols + SCENERY.marginTiles; col++) {
        const height = groundHeight(col, row);
        const away = tilesOutside(col, row) * S;
        if (away === 0) expect(height).toBe(0);
        expect(height).toBeLessThanOrEqual(Math.min(SCENERY.hillMaxStuds, away * SCENERY.edgeHeightPerStud));
      }
    }
  });
});

describe('предметы', () => {
  it('в каждой клетке леса ровно одно дерево, не выше предела', () => {
    const props = forestProps();
    const cells = new Set(props.map((prop) => `${prop.col},${prop.row}`));
    const forestTiles = map.terrain.filter((terrain) => terrain === TERRAIN.FOREST).length;
    expect(cells.size).toBe(props.length);
    expect(props.length).toBe(forestTiles);
    expect(new Set(props.map((prop) => prop.model)).size).toBeGreaterThanOrEqual(4);
    for (const prop of props) {
      expect(terrainAt(map, prop.col, prop.row)).toBe(TERRAIN.FOREST);
      expect(topOf(prop)).toBeLessThanOrEqual(SCENERY.treeMaxStuds);
    }
  });

  it('декор поля не лежит на тропах, базах, жилах и мостах и не выходит из своей клетки', () => {
    const props = groundProps();
    expect(props.length).toBeGreaterThan(300);
    expect(props.length).toBeLessThan(1500);
    for (const prop of props) {
      const terrain = terrainAt(map, prop.col, prop.row);
      expect([TERRAIN.PLAIN, TERRAIN.WATER]).toContain(terrain);
      expect(isTrail(prop.col, prop.row)).toBe(false);
      expect(Math.floor(prop.x / S)).toBe(prop.col);
      expect(Math.floor(prop.z / S)).toBe(prop.row);
      for (const vein of MAP_LAYOUT.veins) expect(prop.col === vein.col && prop.row === vein.row).toBe(false);
      for (const base of [MAP_LAYOUT.bases.player, MAP_LAYOUT.bases.ai]) {
        const { col, row, cols, rows } = base.outer;
        expect(prop.col >= col && prop.col < col + cols && prop.row >= row && prop.row < row + rows).toBe(false);
      }
    }
  });

  it('предметы за краем карты не заслоняют поле ни с какой стороны', () => {
    const props = edgeProps();
    expect(props.length).toBeLessThan(900);
    for (const prop of props) {
      const model = SCENERY_MODELS[prop.model];
      const radius = (Math.max(model.width, model.depth) / 2) * prop.scale;
      const dx = Math.max(-prop.x, prop.x - MAP_STUDS.width, 0);
      const dz = Math.max(-prop.z, prop.z - MAP_STUDS.depth, 0);
      const away = Math.hypot(dx, dz);
      expect(prop.col).toBe(-1);
      expect(away, `${prop.model} ${prop.x},${prop.z}`).toBeGreaterThan(radius);
      expect(topOf(prop), `${prop.model} ${prop.x},${prop.z}`).toBeLessThanOrEqual(away * 1.2);
    }
  });
});

// Вид построек Roblox-версии (спека .claude/roblox-grafika.md §6): модели, стены, этапы стройки,
// повреждения и тайминги. Создание деталей — в roblox/src/client/buildings.ts, проверяется в Studio.

import { describe, expect, it } from 'vitest';
import { BUILDINGS, MAP_LAYOUT, SPRITES, WORLD } from '../src/game/constants';
import type { BuildingKind } from '../src/game/types';
import {
  BUILD_STAGES,
  buildingPlaces,
  buildingTop,
  buildStage,
  collapseShare,
  damageLevel,
  placesTop,
  popScale,
  RUIN,
  ruinPlaces,
  ruinShare,
  stagePlaces,
  wallPlaces,
  type ModelPlace,
} from '../roblox/src/shared/buildingModel';
import { VIEW } from '../roblox/src/shared/cameraMath';
import { BUILDING_MODELS, BUILDING_ORDER, MODELS, SCENERY_ORDER } from '../roblox/src/shared/models';

const S = VIEW.studsPerTile;
const KINDS = Object.keys(BUILDINGS) as BuildingKind[];

/** Полуразмеры модели на земле с учётом поворота на четверть оборота. */
function reach(place: ModelPlace): { x: number; z: number } {
  const model = BUILDING_MODELS[place.model];
  const width = (model.width * place.scaleX) / 2;
  const depth = (model.depth * place.scaleZ) / 2;
  const quarter = Math.abs(Math.sin(place.yaw)) > 0.5;
  return { x: Math.abs(place.x) + (quarter ? depth : width), z: Math.abs(place.z) + (quarter ? width : depth) };
}

describe('модели построек', () => {
  it('у каждой модели свой меш, и все они загружаются', () => {
    const names = Object.keys(MODELS);
    expect(new Set([...BUILDING_ORDER, ...SCENERY_ORDER])).toEqual(new Set(names));
    expect(BUILDING_ORDER.length + SCENERY_ORDER.length).toBe(names.length);
    const ids = Object.values(MODELS).map((model) => model.meshId);
    expect(ids.every((id) => /^\d+$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('постройка и её стройка помещаются в свой контур, поле вокруг не перекрыто', () => {
    for (const kind of KINDS) {
      const half = (BUILDINGS[kind].cols * S) / 2;
      const sets = [buildingPlaces(kind, 8, 66, false)];
      if (BUILDINGS[kind].buildTimeSec !== undefined) {
        for (let stage = 0; stage < BUILD_STAGES; stage++) sets.push(stagePlaces(kind, stage, false));
      }
      for (const place of sets.flat()) {
        const { x, z } = reach(place);
        expect(Math.max(x, z), `${kind} ${place.model}`).toBeLessThanOrEqual(half + 0.6);
      }
    }
  });

  it('за постройкой не теряется больше одной клетки поля', () => {
    // На сколько стадов позади центра модель закрывает землю при наклоне камеры.
    const hidden = (height: number) => (height * VIEW.tiltCos) / VIEW.tiltSin;
    for (const kind of KINDS) {
      const half = (BUILDINGS[kind].rows * S) / 2;
      expect(hidden(buildingTop(kind, true, 1)) - half, kind).toBeLessThanOrEqual(S);
    }
  });

  it('у ворот за замком видно вышедших юнитов', () => {
    const { castle, gate } = MAP_LAYOUT.bases.player;
    const toGate = (castle.row + castle.rows / 2 - (gate.row + gate.rows / 2)) * S;
    const hidden = (buildingTop('castle', true, 1) * VIEW.tiltCos) / VIEW.tiltSin;
    expect(hidden).toBeLessThanOrEqual(toGate - S / 2);
  });

  it('фасад поворачивается к зрителю вместе с картой, стены — нет', () => {
    for (const kind of KINDS) {
      const [straight] = buildingPlaces(kind, 9, 64, false);
      const [flipped] = buildingPlaces(kind, 9, 64, true);
      const turn = Math.abs(straight.yaw - flipped.yaw);
      expect(turn, kind).toBeCloseTo(kind === 'wall' ? 0 : Math.PI, 3);
    }
  });
});

describe('стены', () => {
  const { outer, gate } = MAP_LAYOUT.bases.player;

  it('в углу — столб и два коротких пролёта к соседям, на прямой — один пролёт', () => {
    const corner = wallPlaces(outer.col, outer.row + outer.rows - 1);
    expect(corner.map((place) => place.model).sort()).toEqual(['wall', 'wall', 'wallPost']);
    // Левый нижний угол: пролёты уходят вправо и вверх.
    expect(corner.some((place) => place.x > 0 && place.z === 0)).toBe(true);
    expect(corner.some((place) => place.z < 0 && place.x === 0)).toBe(true);
    expect(wallPlaces(outer.col, outer.row + 2).map((place) => place.model)).toEqual(['wall']);
    expect(wallPlaces(outer.col + 2, outer.row + outer.rows - 1).map((place) => place.model)).toEqual(['wall']);
  });

  it('пролёты смотрят наружу от базы', () => {
    // Лицо модели при нулевом повороте — на −Z; поворот на yaw уводит его в (−sin, −cos).
    const face = (col: number, row: number) => {
      const wall = wallPlaces(col, row)[0];
      return [Math.round(-Math.sin(wall.yaw)) + 0, Math.round(-Math.cos(wall.yaw)) + 0];
    };
    const lastCol = outer.col + outer.cols - 1;
    const lastRow = outer.row + outer.rows - 1;
    expect(face(outer.col + 1, outer.row)).toEqual([0, -1]);
    expect(face(outer.col + 1, lastRow)).toEqual([0, 1]);
    expect(face(outer.col, outer.row + 2)).toEqual([-1, 0]);
    expect(face(lastCol, outer.row + 2)).toEqual([1, 0]);
  });

  it('у ворот столбы стоят по обе стороны проёма', () => {
    const left = wallPlaces(gate.col - 1, gate.row).filter((place) => place.model === 'wallPost');
    const right = wallPlaces(gate.col + gate.cols, gate.row).filter((place) => place.model === 'wallPost');
    expect(left.map((place) => place.x > 0)).toEqual([true]);
    expect(right.map((place) => place.x < 0)).toEqual([true]);
  });

  it('базы одинаковы с точностью до поворота карты на 180°', () => {
    for (let row = outer.row; row < outer.row + outer.rows; row++) {
      for (let col = outer.col; col < outer.col + outer.cols; col++) {
        const own = wallPlaces(col, row).map((place) => [place.model, place.x + 0, place.z + 0]);
        const mirrored = wallPlaces(WORLD.cols - 1 - col, WORLD.rows - 1 - row).map((place) => [place.model, 0 - place.x, 0 - place.z]);
        const inside = col > outer.col && col < outer.col + outer.cols - 1 && row > outer.row && row < outer.row + outer.rows - 1;
        if (!inside) expect(mirrored.sort(), `${col},${row}`).toEqual(own.sort());
      }
    }
  });
});

describe('стройка и повреждения', () => {
  it('этапы идут по третям прогресса, готовая — отдельно', () => {
    expect([0, 0.3, 0.34, 0.6, 0.67, 1].map((progress) => buildStage(false, progress))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(buildStage(true, 0)).toBe(BUILD_STAGES);
    for (const kind of KINDS) {
      const tops = [0, 1, 2].map((stage) => placesTop([stagePlaces(kind, stage, false)[0]]));
      expect(tops[0]).toBeLessThan(tops[1]);
      expect(tops[1]).toBeLessThan(tops[2]);
    }
  });

  it('дым и огонь — с тех же долей HP, что в вебе', () => {
    expect(damageLevel(100, 100)).toBe(0);
    expect(damageLevel(100 * SPRITES.damageCrackRatio, 100)).toBe(0);
    expect(damageLevel(100 * SPRITES.damageCrackRatio - 1, 100)).toBe(1);
    expect(damageLevel(100 * SPRITES.damageFireRatio, 100)).toBe(1);
    expect(damageLevel(100 * SPRITES.damageFireRatio - 1, 100)).toBe(2);
  });

  it('новый этап выскакивает и встаёт ровно в полный размер', () => {
    expect(popScale(0)).toBeLessThan(1);
    expect(Math.max(...Array.from({ length: 40 }, (_, i) => popScale(i / 100)))).toBeGreaterThan(1);
    expect(popScale(0.35)).toBe(1);
    expect(popScale(10)).toBe(1);
  });

  it('руины лежат, потом уходят в землю; у шахты вместо них жила', () => {
    expect(collapseShare(0)).toBe(0);
    expect(collapseShare(RUIN.collapseSec)).toBe(1);
    expect(ruinShare(RUIN.holdSec)).toBe(0);
    expect(ruinShare(RUIN.holdSec + RUIN.sinkSec)).toBe(1);
    for (const kind of KINDS) {
      const half = (BUILDINGS[kind].cols * S) / 2;
      const ruins = ruinPlaces(kind, false);
      expect(ruins.length, kind).toBe(kind === 'mine' ? 0 : 1);
      for (const place of ruins) expect(Math.max(reach(place).x, reach(place).z), kind).toBeLessThanOrEqual(half + 0.6);
    }
  });
});

// Живые мелочи Roblox-версии: ветер, флаги, река, бабочки, птицы, места огней у построек.

import { describe, expect, it } from 'vitest';
import { BUILDINGS, MAP_LAYOUT } from '../src/game/constants';
import type { BuildingKind } from '../src/game/types';
import {
  AMBIENT,
  birdSlot,
  butterflyAt,
  flagBend,
  flowerSpots,
  foamSpots,
  foamX,
  LIFE,
  lifeOffset,
  RIVER,
  streams,
  streamZ,
  treeLean,
  wave,
} from '../roblox/src/shared/ambientModel';
import { buildingTop } from '../roblox/src/shared/buildingModel';
import { MAP_STUDS, VIEW } from '../roblox/src/shared/cameraMath';
import { chunkScale, FX_LOOK, softCount } from '../roblox/src/shared/fxModel';

const S = VIEW.studsPerTile;
const TIMES = Array.from({ length: 400 }, (_, i) => i * 0.083);
const KINDS = Object.keys(LIFE) as BuildingKind[];

describe('ветер', () => {
  it('волна периодична, непрерывна и не выходит за ±1', () => {
    let prev = wave(-0.001);
    for (let t = 0; t < 3; t += 0.001) {
      const value = wave(t);
      expect(Math.abs(value)).toBeLessThanOrEqual(1);
      expect(Math.abs(value - prev)).toBeLessThan(0.02);
      prev = value;
    }
    expect(wave(0.25)).toBeCloseTo(1);
    expect(wave(0.75)).toBeCloseTo(-1);
    expect(wave(7.3)).toBeCloseTo(wave(0.3));
  });

  it('угол полотнищ совпадает с направлением ветра', () => {
    expect(Math.hypot(AMBIENT.windX, AMBIENT.windZ)).toBeCloseTo(1, 3);
    // Поворот вокруг Y переводит ось X в (cos, −sin).
    expect(Math.cos(AMBIENT.windYaw)).toBeCloseTo(AMBIENT.windX, 3);
    expect(-Math.sin(AMBIENT.windYaw)).toBeCloseTo(AMBIENT.windZ, 3);
  });

  it('полотнище у древка почти неподвижно, край ходит сильнее всего и не сворачивается', () => {
    const reach = (segment: number) => Math.max(...TIMES.map((t) => Math.abs(flagBend(segment, t, 0.3))));
    for (let i = 1; i < AMBIENT.flagSegments; i++) expect(reach(i)).toBeGreaterThan(reach(i - 1));
    for (const t of TIMES) {
      let turned = 0;
      for (let i = 0; i < AMBIENT.flagSegments; i++) turned += flagBend(i, t, 0);
      expect(Math.abs(turned)).toBeLessThan(Math.PI / 2);
    }
  });

  it('дерево качается слегка, соседние — вразнобой', () => {
    for (const t of TIMES) expect(Math.abs(treeLean(100, 40, t))).toBeLessThanOrEqual(AMBIENT.treeLean);
    const a = TIMES.map((t) => treeLean(100, 40, t));
    const b = TIMES.map((t) => treeLean(130, 40, t));
    expect(Math.max(...a) - Math.min(...a)).toBeGreaterThan(AMBIENT.treeLean * 0.5);
    expect(Math.max(...a.map((value, i) => Math.abs(value - b[i])))).toBeGreaterThan(AMBIENT.treeLean * 0.2);
  });
});

describe('река', () => {
  it('пена держится кромки воды у обоих берегов и не выходит на траву', () => {
    const left = MAP_LAYOUT.river.col * S;
    const right = left + MAP_LAYOUT.river.cols * S;
    const spots = foamSpots();
    expect(new Set(spots.map((spot) => spot.side))).toEqual(new Set([1, -1]));
    for (const spot of spots) {
      for (const t of [0, 0.8, 1.6, 2.4]) {
        const x = foamX(spot, t);
        const outside = Math.max(left - x, x - right);
        expect(outside).toBeLessThan(2);
        expect(outside).toBeGreaterThan(0);
      }
    }
  });

  it('пена сплошная: у каждого берега нет больших просветов', () => {
    for (const side of [1, -1]) {
      const z = foamSpots()
        .filter((spot) => spot.side === side)
        .map((spot) => spot.z);
      for (let i = 1; i < z.length; i++) expect(z[i] - z[i - 1]).toBeLessThan(AMBIENT.foamStepStuds * 2);
      expect(z[0]).toBeLessThan(0);
      expect(z[z.length - 1]).toBeGreaterThan(MAP_STUDS.depth);
    }
  });

  it('штрихи плывут по течению внутри русла и возвращаются в начало', () => {
    for (const stream of streams()) {
      expect(stream.x).toBeGreaterThan(RIVER.left);
      expect(stream.x).toBeLessThan(RIVER.right);
      let wraps = 0;
      for (let t = 0; t < 400; t += 0.5) {
        const z = streamZ(stream, t);
        expect(z).toBeGreaterThanOrEqual(RIVER.from);
        expect(z).toBeLessThanOrEqual(RIVER.to);
        const step = streamZ(stream, t + 0.5) - z;
        if (step < 0) wraps++;
        else expect(step).toBeCloseTo(stream.speed * 0.5, 5);
      }
      expect(wraps).toBeGreaterThan(0);
    }
  });
});

describe('бабочки и птицы', () => {
  it('цветов хватает, они на карте; бабочка порхает рядом с цветком и над землёй', () => {
    const spots = flowerSpots();
    expect(spots.length).toBeGreaterThan(AMBIENT.butterflies);
    for (const spot of spots) {
      expect(Math.floor(spot.x / S)).toBe(spot.col);
      expect(Math.floor(spot.z / S)).toBe(spot.row);
    }
    const at = { x: 0, y: 0, z: 0 };
    for (let seed = 1; seed <= AMBIENT.butterflies; seed++) {
      for (const t of TIMES) {
        butterflyAt(seed, t, at);
        expect(Math.hypot(at.x, at.z)).toBeLessThan(4);
        expect(at.y).toBeGreaterThan(0.6);
        expect(at.y).toBeLessThan(3);
      }
    }
  });

  it('стая летит клином: вожак впереди, остальные по обе стороны и не сталкиваются', () => {
    const slots = Array.from({ length: AMBIENT.birds }, (_, i) => birdSlot(i));
    expect(slots[0].back).toBe(0);
    expect(Math.abs(slots[0].side)).toBe(0);
    expect(slots.some((slot) => slot.side > 0) && slots.some((slot) => slot.side < 0)).toBe(true);
    for (let i = 0; i < slots.length; i++) {
      for (let j = 0; j < i; j++) {
        expect(Math.hypot(slots[i].back - slots[j].back, slots[i].side - slots[j].side)).toBeGreaterThan(3);
      }
    }
  });
});

describe('жизнь построек', () => {
  it('окна, труба, горн и мишень — в пределах постройки, флаги — у её верха', () => {
    for (const kind of KINDS) {
      const { cols, rows } = BUILDINGS[kind];
      const life = LIFE[kind];
      const spots = [...life.flags, ...life.windows, ...(life.chimney ? [life.chimney] : []), ...(life.hearth ? [life.hearth] : [])];
      for (const spot of spots) {
        const at = lifeOffset(kind, spot, false);
        expect(Math.abs(at.x)).toBeLessThanOrEqual((cols * S) / 2);
        expect(Math.abs(at.z)).toBeLessThanOrEqual((rows * S) / 2);
        expect(at.y).toBeGreaterThan(0);
        expect(at.y).toBeLessThanOrEqual(buildingTop(kind, true, 1) * 1.05);
      }
      for (const flag of life.flags) {
        expect(lifeOffset(kind, flag, false).y).toBeGreaterThan(buildingTop(kind, true, 1) * 0.9);
      }
      for (const window of life.windows) expect(Math.hypot(window.nx, window.nz)).toBeCloseTo(1, 2);
      if (life.target) {
        expect(Math.abs(life.target.x)).toBeLessThan((cols * S) / 2);
        expect(Math.abs(life.target.z)).toBeLessThan((rows * S) / 2);
      }
    }
  });

  it('на повёрнутой карте точки зеркально отходят к своему зрителю', () => {
    const spot = LIFE.workshop.chimney;
    if (!spot) throw new Error('у мастерской нет трубы');
    const near = lifeOffset('workshop', spot, false);
    const far = lifeOffset('workshop', spot, true);
    expect(far.x).toBeCloseTo(-near.x);
    expect(far.z).toBeCloseTo(-near.z);
    expect(far.y).toBe(near.y);
  });
});

describe('вид эффектов', () => {
  it('на слабом устройстве мягких частиц меньше, но не ноль', () => {
    for (const count of [1, 2, 7, 16]) {
      expect(softCount(count, false)).toBe(count);
      expect(softCount(count, true)).toBeLessThanOrEqual(count);
      expect(softCount(count, true)).toBeGreaterThanOrEqual(1);
    }
    expect(softCount(16, true)).toBe(8);
  });

  it('обломок сначала целый, потом плавно сходит на нет', () => {
    expect(chunkScale(0)).toBe(1);
    expect(chunkScale(FX_LOOK.shrinkFrom)).toBe(1);
    expect(chunkScale(1)).toBe(0);
    let prev = 1;
    for (let t = 0; t <= 1; t += 0.05) {
      expect(chunkScale(t)).toBeLessThanOrEqual(prev);
      prev = chunkScale(t);
    }
  });
});

// Живые мелочи (спека `roblox-grafika.md` §5.1 и §6): ветер, флаги, деревья, река, бабочки, птицы и
// места, где у построек горит свет и идёт дым. Только на вид: правил игры не касается. Чистый расчёт
// без Roblox API; создание — client/ambient.ts, client/flags.ts и client/buildings.ts, проверки —
// tests/robloxAmbient.test.ts.

import { floor } from 'platform';
import { FX, MAP_LAYOUT, type TilePoint } from 'game/constants';
import type { BuildingKind } from 'game/types';
import { lookScale } from './buildingModel';
import { MAP_STUDS, VIEW } from './cameraMath';
import { chance, groundProps } from './scenery';

const S = VIEW.studsPerTile;

export const AMBIENT = {
  /** Куда дует ветер (единичный вектор) и тот же поворот для полотнищ, радианы. */
  windX: 0.94,
  windZ: 0.3412,
  windYaw: -0.3482,
  flagSegments: 5,
  /** Наибольший изгиб звена полотнища, радианы: у древка его почти нет. */
  flagBend: 0.42,
  /** Наклон дерева, радианы, и период качания, сек. */
  treeLean: 0.045,
  treeSwaySec: 3.4,
  /** Сколько деревьев качается разом: дальше — лишняя работа, глазу не видно. */
  maxSwaying: 260,
  foamStepStuds: 2,
  foamDriftStuds: 0.4,
  foamSec: 3.2,
  streamCount: 44,
  butterflies: 7,
  butterfliesReduced: 3,
  birds: 5,
  /** Раз в сколько секунд пролетает стайка и с какой скоростью. */
  flockEverySec: 38,
  flockStudsPerSec: 21,
  flockHeight: 15,
} as const;

/** Плавная волна −1…1 с периодом 1: парабола вместо синуса, на глаз неотличима. */
export function wave(cycles: number): number {
  const t = cycles - floor(cycles);
  return t < 0.5 ? 16 * t * (0.5 - t) : -16 * (t - 0.5) * (1 - t);
}

/** Изгиб звена `segment` полотнища относительно предыдущего: волна бежит от древка к краю. */
export function flagBend(segment: number, timeSec: number, phase: number): number {
  const share = (segment + 1) / AMBIENT.flagSegments;
  return wave(timeSec * FX.flagWaveHz + phase - segment * 0.2) * AMBIENT.flagBend * share;
}

/** Наклон дерева по ветру: порыв идёт по лесу волной, у каждого дерева своя дрожь. */
export function treeLean(x: number, z: number, timeSec: number): number {
  const along = (x * AMBIENT.windX + z * AMBIENT.windZ) / 60;
  const gust = wave(timeSec / AMBIENT.treeSwaySec - along);
  const shiver = wave(timeSec * 0.9 + x * 0.37 + z * 0.23);
  return AMBIENT.treeLean * (0.35 + 0.5 * gust + 0.15 * shiver);
}

// --- Река -------------------------------------------------------------------------------------

/** На сколько стадов ниже края карты и выше него тянется живая вода. */
const RIVER_REACH = 60;
/** От границы русла до кромки воды: берег пологий. */
const SHORE_STUDS = 0.8;

export const RIVER = {
  left: MAP_LAYOUT.river.col * S - SHORE_STUDS,
  right: (MAP_LAYOUT.river.col + MAP_LAYOUT.river.cols) * S + SHORE_STUDS,
  from: -RIVER_REACH,
  to: MAP_STUDS.depth + RIVER_REACH,
} as const;

/** Пятно пены у берега; `side` — куда от него вода: 1 — вправо, −1 — влево. */
export interface FoamSpot {
  x: number;
  z: number;
  radius: number;
  side: number;
  phase: number;
}

export function foamSpots(): FoamSpot[] {
  const spots: FoamSpot[] = [];
  const count = floor((RIVER.to - RIVER.from) / AMBIENT.foamStepStuds);
  for (let bank = 0; bank < 2; bank++) {
    for (let i = 0; i < count; i++) {
      spots.push({
        x: bank === 0 ? RIVER.left : RIVER.right,
        z: RIVER.from + (i + chance(i, bank, 201) * 0.6) * AMBIENT.foamStepStuds,
        radius: 0.7 + chance(i, bank, 202) * 0.7,
        side: bank === 0 ? 1 : -1,
        phase: i * 0.13 + chance(i, bank, 203) * 0.3,
      });
    }
  }
  return spots;
}

/** Место пятна по X: волна накатывает на берег и отходит. */
export function foamX(spot: FoamSpot, timeSec: number): number {
  return spot.x + spot.side * wave(timeSec / AMBIENT.foamSec + spot.phase) * AMBIENT.foamDriftStuds;
}

/** Светлый штрих на воде, плывёт по течению. */
export interface Stream {
  x: number;
  start: number;
  length: number;
  speed: number;
}

export function streams(): Stream[] {
  const list: Stream[] = [];
  const inset = 3;
  for (let i = 0; i < AMBIENT.streamCount; i++) {
    list.push({
      x: RIVER.left + inset + chance(i, 1, 211) * (RIVER.right - RIVER.left - inset * 2),
      start: chance(i, 2, 211) * (RIVER.to - RIVER.from),
      length: 1.6 + chance(i, 3, 211) * 2.6,
      speed: 2 + chance(i, 4, 211) * 1.6,
    });
  }
  return list;
}

export function streamZ(stream: Stream, timeSec: number): number {
  const reach = RIVER.to - RIVER.from;
  const turns = (stream.start + stream.speed * timeSec) / reach;
  return RIVER.from + (turns - floor(turns)) * reach;
}

// --- Бабочки и птицы --------------------------------------------------------------------------

export interface FlowerSpot extends TilePoint {
  x: number;
  z: number;
}

/** Где растут цветы: над ними порхают бабочки. */
export function flowerSpots(): FlowerSpot[] {
  const spots: FlowerSpot[] = [];
  for (const prop of groundProps()) {
    if (prop.model !== 'flowersGold' && prop.model !== 'flowersWhite' && prop.model !== 'flowersRed') continue;
    spots.push({ col: prop.col, row: prop.row, x: prop.x, z: prop.z });
  }
  return spots;
}

export interface Offset3 {
  x: number;
  y: number;
  z: number;
}

/** Сдвиг бабочки от её цветка; пишется в `out`, чтобы не создавать объект каждый кадр. */
export function butterflyAt(seed: number, timeSec: number, out: Offset3): void {
  out.x = 1.9 * wave(timeSec * 0.11 + seed * 0.37) + 0.6 * wave(timeSec * 0.43 + seed * 0.71);
  out.y = 1.5 + 0.5 * wave(timeSec * 0.29 + seed * 0.53) + 0.2 * wave(timeSec * 1.3 + seed);
  out.z = 1.9 * wave(timeSec * 0.13 + seed * 0.59) + 0.6 * wave(timeSec * 0.37 + seed * 0.17);
}

/** Место птицы в клине: `back` — сколько позади вожака, `side` — вбок. */
export function birdSlot(index: number): { back: number; side: number } {
  const pair = floor((index + 1) / 2);
  return { back: pair * 2.6, side: index % 2 === 0 ? pair * 2.1 : -pair * 2.1 };
}

// --- Жизнь построек ---------------------------------------------------------------------------

/** Точка модели набора: метры, фасад смотрит на +Z. */
export interface ModelPoint {
  x: number;
  y: number;
  z: number;
}

export interface FlagPoint extends ModelPoint {
  /** Масштаб флага; 1 — полотнище 2 стада. */
  size: number;
}

export interface WindowPoint extends ModelPoint {
  /** Куда смотрит окно. */
  nx: number;
  nz: number;
}

export interface BuildingLife {
  flags: readonly FlagPoint[];
  windows: readonly WindowPoint[];
  /** Труба и горн: дым и огонь. */
  chimney?: ModelPoint;
  hearth?: ModelPoint;
  /** Мишень: сдвиг от центра постройки, стады. */
  target?: { x: number; z: number };
}

/** Проём окна у моделей набора, метры. */
export const WINDOW = { width: 0.07, height: 0.19 } as const;

const NO_LIFE: BuildingLife = { flags: [], windows: [] };

/** Места сняты с исходных моделей KayKit. */
export const LIFE: Record<BuildingKind, BuildingLife> = {
  castle: {
    flags: [{ x: 0, y: 3.93, z: 0, size: 2.3 }],
    windows: [
      { x: 0, y: 2.884, z: 0.394, nx: 0, nz: 1 },
      { x: -0.341, y: 2.884, z: 0.197, nx: -0.866, nz: 0.5 },
      { x: 0.341, y: 2.884, z: 0.197, nx: 0.866, nz: 0.5 },
      { x: -0.354, y: 2.251, z: 0.204, nx: -0.866, nz: 0.5 },
      { x: 0.354, y: 2.251, z: 0.204, nx: 0.866, nz: 0.5 },
      { x: -0.135, y: 1.411, z: 0.83, nx: -0.5, nz: 0.866 },
      { x: 0.795, y: 0.651, z: 0.615, nx: 0.5, nz: 0.866 },
    ],
  },
  tower: { flags: [{ x: 0, y: 2.17, z: 0, size: 1.3 }], windows: [] },
  wall: NO_LIFE,
  barracks: {
    flags: [
      { x: -0.44, y: 1.62, z: 0.44, size: 1.1 },
      { x: 0.44, y: 1.62, z: 0.44, size: 1.1 },
    ],
    windows: [
      { x: -0.44, y: 1.068, z: 0.654, nx: 0, nz: 1 },
      { x: 0.44, y: 1.068, z: 0.654, nx: 0, nz: 1 },
    ],
    target: { x: 2.4, z: 3.9 },
  },
  stable: NO_LIFE,
  workshop: {
    flags: [],
    windows: [],
    chimney: { x: 0.355, y: 1, z: -0.265 },
    hearth: { x: 0.36, y: 0.2, z: 0.12 },
  },
  mine: NO_LIFE,
};

/** Точка модели в стадах от центра постройки: фасад смотрит на своего зрителя. */
export function lifeOffset(kind: BuildingKind, point: ModelPoint, flipped: boolean): Offset3 {
  const scale = lookScale(kind);
  const side = flipped ? -1 : 1;
  return { x: point.x * scale.ground * side, y: point.y * scale.height, z: point.z * scale.ground * side };
}

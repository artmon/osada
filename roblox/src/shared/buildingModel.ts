// Вид построек (спека `roblox-grafika.md` §6): какие модели где стоят, этап стройки, степень
// повреждений, тайминги появления и руин. Чистый расчёт без Roblox API: создание деталей —
// в `client/buildings.ts`, проверки — в `tests/robloxBuildings.test.ts`.

import { floor, max, min } from 'platform';
import { BUILDINGS, MAP_LAYOUT, SPRITES, type Rect } from 'game/constants';
import type { BuildingKind } from 'game/types';
import { VIEW } from './cameraMath';
import { BUILDING_MODELS, type BuildingModel } from './models';

const S = VIEW.studsPerTile;

/** Повороты вокруг вертикали: модель после импорта смотрит фасадом на −Z. */
const YAW = { north: 0, west: 1.5708, south: 3.1416, east: -1.5708 } as const;

/** Модель на месте: сдвиг от центра контура в стадах, поворот в радианах, масштаб по осям. */
export interface ModelPlace {
  model: BuildingModel;
  x: number;
  z: number;
  yaw: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

export const BUILD_STAGES = 3;

export const RUIN = {
  /** Постройка проседает, руины лежат, затем уходят в землю. */
  collapseSec: 0.7,
  holdSec: 7,
  sinkSec: 1.5,
  maxCount: 24,
} as const;

const POP = { sec: 0.35, from: 0.72, peak: 1.1, peakAt: 0.6 } as const;

/** Масштаб построек: по земле и по высоте. Выше — за постройкой теряются юниты. */
const LOOKS: Record<Exclude<BuildingKind, 'wall'>, { model: BuildingModel; ground: number; height: number }> = {
  // Ворота у своей базы — прямо за замком: ниже натуральных пропорций, чтобы было видно, кто вышел.
  castle: { model: 'castle', ground: 7, height: 2.7 },
  tower: { model: 'tower', ground: 3.6, height: 3.3 },
  barracks: { model: 'barracks', ground: 5, height: 4.2 },
  stable: { model: 'stable', ground: 4.7, height: 5 },
  workshop: { model: 'workshop', ground: 5.2, height: 5.2 },
  mine: { model: 'mine', ground: 2.2, height: 2.2 },
};

const WALL = { thickness: 2.6, height: 2.3, postGround: 4.2, postHeight: 3.3, gatePostInset: 0.75 } as const;
const STAGE_MODELS: readonly BuildingModel[] = ['stageA', 'stageB', 'stageC'];
/** Масштаб этапа и лесов у постройки 2×2; у одноклеточной — вдвое меньше. */
const STAGE = { ground: 5.4, height: 5, scaffoldGround: 3.7, scaffoldHeight: 3.4 } as const;

/** Масштаб модели постройки по земле и по высоте; у стены он свой у каждого пролёта. */
export function lookScale(kind: BuildingKind): { ground: number; height: number } {
  return kind === 'wall' ? { ground: 1, height: 1 } : LOOKS[kind];
}

function place(model: BuildingModel, x: number, z: number, yaw: number, ground: number, height: number): ModelPlace {
  return { model, x, z, yaw, scaleX: ground, scaleY: height, scaleZ: ground };
}

/** Фасад смотрит на зрителя: у второго игрока карта повёрнута на 180°. */
function facing(flipped: boolean): number {
  return flipped ? YAW.north : YAW.south;
}

function contains(rect: Rect, col: number, row: number): boolean {
  return col >= rect.col && col < rect.col + rect.cols && row >= rect.row && row < rect.row + rect.rows;
}

function wallRun(x: number, z: number, yaw: number, lengthStuds: number): ModelPlace {
  return {
    model: 'wall',
    x,
    z,
    yaw,
    scaleX: lengthStuds / BUILDING_MODELS.wall.width,
    scaleY: WALL.height,
    scaleZ: WALL.thickness,
  };
}

/**
 * Форма стены по раскладке базы, а не по видимым соседям: туман ничего не выдаёт, и пролёты не
 * перестраиваются, когда соседа разрушили.
 */
export function wallPlaces(col: number, row: number): ModelPlace[] {
  for (const base of [MAP_LAYOUT.bases.player, MAP_LAYOUT.bases.ai]) {
    const outer: Rect = base.outer;
    if (!contains(outer, col, row)) continue;
    const top = row === outer.row;
    const left = col === outer.col;
    const bottom = row === outer.row + outer.rows - 1;
    const right = col === outer.col + outer.cols - 1;
    const alongX = top || bottom;
    const alongZ = left || right;
    const yawX = top ? YAW.north : YAW.south;
    const yawZ = left ? YAW.west : YAW.east;
    const post = (x: number, z: number) => place('wallPost', x, z, YAW.north, WALL.postGround, WALL.postHeight);
    if (alongX && alongZ) {
      const quarter = S / 4;
      return [
        post(0, 0),
        wallRun(left ? quarter : -quarter, 0, yawX, S / 2),
        wallRun(0, top ? quarter : -quarter, yawZ, S / 2),
      ];
    }
    if (alongZ) return [wallRun(0, 0, yawZ, S)];
    const places = [wallRun(0, 0, yawX, S)];
    // Проём ворот обрамляют столбы на краю соседних пролётов.
    if (contains(base.gate, col + 1, row)) places.push(post(S / 2 - WALL.gatePostInset, 0));
    if (contains(base.gate, col - 1, row)) places.push(post(-S / 2 + WALL.gatePostInset, 0));
    return places;
  }
  return [wallRun(0, 0, YAW.north, S)];
}

/** Готовая постройка. */
export function buildingPlaces(kind: BuildingKind, col: number, row: number, flipped: boolean): ModelPlace[] {
  if (kind === 'wall') return wallPlaces(col, row);
  const look = LOOKS[kind];
  return [place(look.model, 0, 0, facing(flipped), look.ground, look.height)];
}

/** Этап стройки 0…2; готовая постройка — `BUILD_STAGES`. */
export function buildStage(complete: boolean, progress: number): number {
  if (complete) return BUILD_STAGES;
  return max(0, min(BUILD_STAGES - 1, floor(progress * BUILD_STAGES)));
}

/** Стройка: дом растёт от фундамента к стенам, вокруг леса. */
export function stagePlaces(kind: BuildingKind, stage: number, flipped: boolean): ModelPlace[] {
  const share = BUILDINGS[kind].cols > 1 ? 1 : 0.5;
  const yaw = facing(flipped);
  return [
    place(STAGE_MODELS[stage], 0, 0, yaw, STAGE.ground * share, STAGE.height * share),
    place('scaffolding', 0, 0, yaw, STAGE.scaffoldGround * share, STAGE.scaffoldHeight * share),
  ];
}

/** Верхняя точка набора моделей, стады. */
export function placesTop(places: readonly ModelPlace[]): number {
  let top = 0;
  for (const item of places) {
    const model = BUILDING_MODELS[item.model];
    top = max(top, (model.y + model.height / 2) * item.scaleY);
  }
  return top;
}

/** Высота постройки в её нынешнем виде — над ней рисуется полоска HP. */
export function buildingTop(kind: BuildingKind, complete: boolean, progress: number): number {
  if (!complete) return placesTop(stagePlaces(kind, buildStage(false, progress), false));
  if (kind === 'wall') return BUILDING_MODELS.wall.height * WALL.height;
  return placesTop(buildingPlaces(kind, 0, 0, false));
}

/** Руины на месте постройки. У шахты их нет: там снова открывается жила. */
export function ruinPlaces(kind: BuildingKind, flipped: boolean): ModelPlace[] {
  if (kind === 'mine') return [];
  const cols = BUILDINGS[kind].cols;
  if (cols === 1) return [place('rubble', 0, 0, facing(flipped), 4, 4)];
  return [place('ruins', 0, 0, facing(flipped), cols * 2.3, cols > 2 ? 5.5 : 4)];
}

/** Повреждения: 0 — цела, 1 — дым, 2 — дым и огонь. */
export function damageLevel(hp: number, maxHp: number): number {
  const ratio = hp / maxHp;
  if (ratio < SPRITES.damageFireRatio) return 2;
  return ratio < SPRITES.damageCrackRatio ? 1 : 0;
}

/** Масштаб «выскакивания» нового этапа: чуть больше полного и обратно; после — ровно 1. */
export function popScale(ageSec: number): number {
  const t = ageSec / POP.sec;
  if (t >= 1) return 1;
  if (t < POP.peakAt) return POP.from + (POP.peak - POP.from) * (max(0, t) / POP.peakAt);
  return POP.peak + (1 - POP.peak) * ((t - POP.peakAt) / (1 - POP.peakAt));
}

/** Доля высоты, на которую постройка просела через `ageSec` после гибели: падает с ускорением. */
export function collapseShare(ageSec: number): number {
  const t = max(0, min(1, ageSec / RUIN.collapseSec));
  return t * t;
}

/** Доля высоты, на которую руины ушли в землю; 1 — пора убирать. */
export function ruinShare(ageSec: number): number {
  return max(0, min(1, (ageSec - RUIN.holdSec) / RUIN.sinkSec));
}

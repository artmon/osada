// Правила эффектов и звука на клиенте (спека §6.1, §6.6): какая анимация у юнита, когда
// вылетает снаряд, какие звуки можно играть, когда звучит тревога. Чистый модуль без Roblox API:
// отрисовка — в client/fx.ts и client/entities.ts, проверки — в tests/robloxFx.test.ts.

import { floor, hypot, len, max, min } from 'platform';
import { AUDIO, FX, SPRITES, WORLD } from 'game/constants';
import type { UnitType } from 'game/types';
import { towerShotOf, type ClientBuilding, type ClientStore, type ClientUnit } from './clientState';
import { OUTCOME_CODE } from './protocol';
import type { SoundId } from './sounds';

export const FX_VIEW = {
  /** Сдвиг между снапшотами меньше этого (пиксели мира) — юнит стоит. */
  moveThresholdPx: 0.5,
  /** Сколько частиц даёт разрушение постройки самое большее (замок — 16 клеток). */
  maxCollapseTiles: 8,
  /** Фаза цикла стройки, в которую бьёт молот. */
  hammerPhase: 0.5,
  /** Дальше этого (клетки) от стройки строитель к ней не поворачивается. */
  buildReachTiles: 3,
} as const;

/** Вид эффектов (спека `roblox-grafika.md` §4.2). Когда они случаются, задаёт `FX` из правил игры. */
export const FX_LOOK = {
  /** Точек вспышек каждого вида: берутся по кругу, старая уступает новой. */
  pool: 24,
  hoofDust: 2,
  arrowDust: 2,
  impactDust: 16,
  impactChunks: 8,
  hammerChips: 3,
  hammerSparks: 3,
  meleeSparks: 7,
  collapseSmokePerTile: 3,
  /** Во сколько раз меньше мягких частиц в тач-раскладке. */
  reduced: 0.5,
  /** С какой доли жизни комья и щепки начинают уменьшаться. */
  shrinkFrom: 0.6,
} as const;

/** Сколько мягких частиц выпустить; хотя бы одна остаётся и на слабом устройстве. */
export function softCount(count: number, reduced: boolean): number {
  return reduced ? max(1, floor(count * FX_LOOK.reduced)) : count;
}

/** Размер твёрдой частицы в доле жизни `t` (0…1): к концу она сходит на нет. */
export function chunkScale(t: number): number {
  if (t <= FX_LOOK.shrinkFrom) return 1;
  return max(0, (1 - t) / (1 - FX_LOOK.shrinkFrom));
}

export type UnitAnim = 'idle' | 'walk' | 'attack' | 'build';

/** Анимация по состоянию юнита, как в вебе: бой важнее стройки, стройка важнее ходьбы. */
export function chooseUnitAnim(unitType: UnitType, moving: boolean, attacking: boolean, working: boolean): UnitAnim {
  if (unitType === 'builder') {
    if (working && !moving) return 'build';
    return moving ? 'walk' : 'idle';
  }
  if (attacking) return 'attack';
  return moving ? 'walk' : 'idle';
}

/** Движется ли юнит: между двумя последними снапшотами он сместился. */
export function isMoving(unit: ClientUnit): boolean {
  return hypot(unit.x - unit.fromX, unit.y - unit.fromY) > FX_VIEW.moveThresholdPx;
}

/** Анимация юнита клиента; после исхода партии все стоят: мир замер, флаги атаки уже не меняются. */
export function unitAnimOf(unit: ClientUnit, playing: boolean): UnitAnim {
  if (!playing) return 'idle';
  return chooseUnitAnim(unit.type, isMoving(unit), unit.attacking, unit.working);
}

/** Сдвиг фазы анимации юнита в долях цикла: соседи не двигаются в унисон. */
export function phaseOffset(id: number): number {
  return id * SPRITES.phaseSpreadPerId;
}

/** Фаза цикла анимации 0..1 в момент `timeSec`. */
export function animPhase(anim: UnitAnim, timeSec: number, id: number): number {
  const cycles = timeSec / SPRITES.cycleSec[anim] + phaseOffset(id);
  return cycles - floor(cycles);
}

/**
 * Прошёл ли цикл через фазу `phase` (0..1) за интервал (prevSec, nowSec] — то же правило,
 * что в вебе (src/render/fx/fxMath.ts): эффект случается ровно раз за цикл и без состояния на юнита.
 */
export function crossedPhase(prevSec: number, nowSec: number, cycleSec: number, offset: number, phase: number): boolean {
  if (cycleSec <= 0 || nowSec <= prevSec) return false;
  return floor(nowSec / cycleSec + offset - phase) > floor(prevSec / cycleSec + offset - phase);
}

/** Подъём снаряда над прямой «старт → цель» в доле пути t (0..1): парабола высотой `arc`. */
export function arcLift(t: number, arc: number): number {
  return 4 * arc * t * (1 - t);
}

export type AttackStyle = 'arrow' | 'stone' | 'melee';

export function attackStyle(unitType: UnitType): AttackStyle {
  if (unitType === 'archer') return 'arrow';
  if (unitType === 'siege') return 'stone';
  return 'melee';
}

/** Фаза цикла атаки, в которую вылетает снаряд или приходится удар. */
export function releasePhase(unitType: UnitType): number {
  const style = attackStyle(unitType);
  if (style === 'arrow') return FX.releasePhase.archer;
  if (style === 'stone') return FX.releasePhase.siege;
  return FX.releasePhase.melee;
}

export type FxKind = 'arrow' | 'stone' | 'melee' | 'hammer' | 'tower' | 'hoof' | 'collapse';

/** Событие эффекта за кадр; координаты — пиксели мира. */
export interface FxEvent {
  kind: FxKind;
  /** Стреляет или бьёт своя сторона: от этого зависит оперение стрелы (у обломков не важно). */
  own: boolean;
  x: number;
  y: number;
  /** Цель снаряда; у остальных совпадает с точкой события. */
  toX: number;
  toY: number;
  /** Размер разрушенной постройки в клетках (для обломков), иначе 0. */
  tiles: number;
}

export interface WorldPoint {
  x: number;
  y: number;
}

/** Ближайшая к точке (x, y) точка контура постройки, пиксели мира. */
function nearestOnBuilding(building: ClientBuilding, x: number, y: number): WorldPoint {
  const left = building.col * WORLD.tileSize;
  const top = building.row * WORLD.tileSize;
  return {
    x: max(left, min(x, left + building.cols * WORLD.tileSize)),
    y: max(top, min(y, top + building.rows * WORLD.tileSize)),
  };
}

/** Куда бьёт молотом строитель: ближайший край ближайшей своей недостройки; undefined — её рядом нет. */
export function buildSiteOf(store: ClientStore, unit: ClientUnit): WorldPoint | undefined {
  let best: WorldPoint | undefined;
  let bestDist = FX_VIEW.buildReachTiles * WORLD.tileSize;
  for (const [, building] of store.buildings) {
    if (building.owner !== unit.owner || building.complete) continue;
    const point = nearestOnBuilding(building, unit.x, unit.y);
    const dist = hypot(point.x - unit.x, point.y - unit.y);
    if (dist >= bestDist) continue;
    bestDist = dist;
    // Стоит вплотную или внутри контура — направление берётся на центр постройки.
    best =
      dist > FX_VIEW.moveThresholdPx
        ? point
        : { x: (building.col + building.cols / 2) * WORLD.tileSize, y: (building.row + building.rows / 2) * WORLD.tileSize };
  }
  return best;
}

function pushEvent(
  out: FxEvent[],
  kind: FxKind,
  own: boolean,
  x: number,
  y: number,
  toX: number,
  toY: number,
  tiles = 0,
): void {
  out.push({ kind, own, x, y, toX, toY, tiles });
}

/** Удар рядом с бьющим в сторону цели, но не дальше размаха. */
function pushHit(out: FxEvent[], kind: FxKind, own: boolean, unit: ClientUnit, toX: number, toY: number): void {
  const dx = toX - unit.x;
  const dy = toY - unit.y;
  const dist = hypot(dx, dy);
  const reach = dist > 0 ? min(1, FX.meleeReachPx / dist) : 0;
  const hitX = unit.x + dx * reach;
  const hitY = unit.y + dy * reach;
  pushEvent(out, kind, own, hitX, hitY, hitX, hitY);
}

/**
 * Собрать эффекты за интервал (prevSec, nowSec] по состоянию клиента: выстрелы и удары — по
 * фазе анимации атаки, выстрелы башен и пыль конницы — по своему периоду, обломки — по
 * очереди исчезнувших построек (она здесь же опустошается).
 * После большого разрыва времени (свёрнутое окно) периодические эффекты не догоняются;
 * после исхода партии остаются только обломки.
 */
export function collectFxEvents(store: ClientStore, prevSec: number, nowSec: number, out: FxEvent[]): void {
  for (const collapse of store.collapses) {
    const tiles = min(FX_VIEW.maxCollapseTiles, collapse.cols * collapse.rows);
    pushEvent(out, 'collapse', false, collapse.x, collapse.y, collapse.x, collapse.y, tiles);
  }
  if (len(store.collapses) > 0) store.collapses = [];

  // После исхода мир на сервере замирает вместе с флагами атаки — новых выстрелов быть не должно.
  if (store.outcome !== OUTCOME_CODE.playing) return;
  if (nowSec <= prevSec || nowSec - prevSec > FX.maxFrameGapSec) return;

  for (const [id, unit] of store.units) {
    const moving = isMoving(unit);
    const anim = chooseUnitAnim(unit.type, moving, unit.attacking, unit.working);
    const offset = phaseOffset(id);
    const own = unit.owner === store.owner;
    if (anim === 'attack') {
      if (!crossedPhase(prevSec, nowSec, SPRITES.cycleSec.attack, offset, releasePhase(unit.type))) continue;
      const style = attackStyle(unit.type);
      if (style === 'melee') {
        // Удар рисуется рядом с бьющим: цель-постройка велика, её центр далеко.
        pushHit(out, 'melee', own, unit, unit.aimX, unit.aimY);
      } else {
        pushEvent(out, style, own, unit.x, unit.y, unit.aimX, unit.aimY);
      }
    } else if (anim === 'build') {
      if (!crossedPhase(prevSec, nowSec, SPRITES.cycleSec.build, offset, FX_VIEW.hammerPhase)) continue;
      const site = buildSiteOf(store, unit);
      if (site !== undefined) pushHit(out, 'hammer', own, unit, site.x, site.y);
    } else if (unit.type === 'cavalry' && moving) {
      if (crossedPhase(prevSec, nowSec, FX.hoofDustEverySec, offset, 0)) {
        pushEvent(out, 'hoof', own, unit.x, unit.y, unit.x, unit.y);
      }
    }
  }

  for (const [id, building] of store.buildings) {
    if (building.kind !== 'tower') continue;
    const shot = towerShotOf(store, id, nowSec);
    if (shot === undefined) continue;
    if (!crossedPhase(prevSec, nowSec, FX.towerShotEverySec, phaseOffset(id), 0)) continue;
    const x = (building.col + building.cols / 2) * WORLD.tileSize;
    const y = (building.row + building.rows / 2) * WORLD.tileSize;
    pushEvent(out, 'tower', building.owner === store.owner, x, y, shot.x, shot.y);
  }
}

/** Каким звуком сопровождается эффект; undefined — беззвучный. */
export function soundOfFx(kind: FxKind): SoundId | undefined {
  if (kind === 'arrow') return 'archerShot';
  if (kind === 'stone') return 'siegeShot';
  if (kind === 'melee') return 'meleeHit';
  if (kind === 'tower') return 'towerShot';
  if (kind === 'collapse') return 'collapse';
  return undefined;
}

const MIN_INTERVAL_SEC: Record<SoundId, number> = {
  tick: AUDIO.tickMinIntervalSec,
  unitReady: AUDIO.unitReadyMinIntervalSec,
  archerShot: AUDIO.archerMinIntervalSec,
  siegeShot: AUDIO.towerMinIntervalSec,
  meleeHit: AUDIO.meleeMinIntervalSec,
  towerShot: AUDIO.towerMinIntervalSec,
  collapse: AUDIO.collapseMinIntervalSec,
  alert: AUDIO.alertMinIntervalSec,
  victory: 0,
  defeat: 0,
};

/** Ограничитель звука: свой минимальный интервал у каждого звука и общий бюджет на кадр. */
export interface SoundGate {
  lastAtSec: Map<SoundId, number>;
  frameSec: number;
  frameCount: number;
}

export function createSoundGate(): SoundGate {
  return { lastAtSec: new Map<SoundId, number>(), frameSec: -1, frameCount: 0 };
}

/** Можно ли сыграть звук в кадре с временем `nowSec`; разрешённый звук сразу учитывается. */
export function allowSound(gate: SoundGate, id: SoundId, nowSec: number): boolean {
  if (nowSec !== gate.frameSec) {
    gate.frameSec = nowSec;
    gate.frameCount = 0;
  }
  // Итог партии звучит один раз — шумный бой не должен его вытеснить.
  const outcome = id === 'victory' || id === 'defeat';
  if (!outcome && gate.frameCount >= AUDIO.maxEventsPerTick) return false;
  const last = gate.lastAtSec.get(id);
  if (last !== undefined && nowSec - last < MIN_INTERVAL_SEC[id]) return false;
  gate.lastAtSec.set(id, nowSec);
  gate.frameCount++;
  return true;
}

/**
 * Тревога «враг у базы»: вражеский юнит в радиусе тревоги от своего замка. Клиент знает только
 * видимых врагов, но радиус равен обзору замка, так что подошедший враг виден.
 */
export function enemyNearCastle(store: ClientStore): boolean {
  const radiusPx = AUDIO.alertRadiusTiles * WORLD.tileSize;
  for (const [, building] of store.buildings) {
    if (building.owner !== store.owner || building.kind !== 'castle' || building.hp <= 0) continue;
    const left = building.col * WORLD.tileSize;
    const top = building.row * WORLD.tileSize;
    const right = left + building.cols * WORLD.tileSize;
    const bottom = top + building.rows * WORLD.tileSize;
    for (const [, unit] of store.units) {
      if (unit.owner === store.owner || unit.hp <= 0) continue;
      const nx = max(left, min(unit.x, right));
      const ny = max(top, min(unit.y, bottom));
      if (hypot(unit.x - nx, unit.y - ny) <= radiusPx) return true;
    }
  }
  return false;
}

// Что сервер отправляет клиенту: сборка строк снапшота и фильтр тумана (спека §5.3).
// Чистые функции; состояние «что клиент уже знает» — в ClientView.

import { floor, len } from 'platform';
import { BUILDINGS, PRODUCTION } from 'game/constants';
import { isProductionBuildingKind } from 'game/construction';
import { isCellVisible, isUnitVisibleTo, type FogGrid } from 'game/fog';
import type { Building, PlayerId, ProductionQueue } from 'game/types';
import type { World } from 'game/world';
import {
  buildingKindCode,
  buildingKindOfCode,
  EMPTY_SLOT,
  GONE,
  hpToByte,
  NET,
  ownerCode,
  packUnitFlags,
  quantizeAim,
  progressToSteps,
  quantizePos,
  queueProgressSteps,
  unitTypeCode,
  veinCode,
  VEIN_CODE,
} from './protocol';

/** Знания одного клиента о мире: по ним считаются разницы. */
export interface ClientView {
  owner: PlayerId;
  /** id юнитов из последнего отправленного снапшота. */
  sentUnits: Set<number>;
  /** Последний отправленный вид каждой известной клиенту постройки (строка протокола). */
  buildings: Map<number, number[]>;
  /** Кто держал каждую жилу, когда клиент видел её в последний раз (VEIN_CODE). */
  veins: number[];
}

export function createClientView(owner: PlayerId): ClientView {
  return { owner, sentUnits: new Set<number>(), buildings: new Map<number, number[]>(), veins: [] };
}

export interface UnitRows {
  /** Плоский массив: id, x, y, hp, флаги, цель dx, dy — NET.unitRowSize чисел на юнита. */
  rows: number[];
  /** Плоский массив: id башни, x и y цели — стреляющие сейчас башни, которые клиент вправе видеть. */
  towers: number[];
  /** Плоский массив пар: id, причина (GONE) — юниты, пропавшие с прошлого раза. */
  gone: number[];
}

/**
 * Юниты, которые клиент вправе видеть: свои — всегда, чужие — пока их клетка видима его туману.
 * Попутно считает, кто пропал с прошлого вызова: ушёл в туман или погиб.
 */
export function collectUnitRows(world: World, fog: FogGrid, view: ClientView): UnitRows {
  const rows: number[] = [];
  const gone: number[] = [];
  const nowVisible = new Set<number>();
  const alive = new Set<number>();

  for (const unit of world.units) {
    if (unit.hp <= 0) continue;
    alive.add(unit.id);
    if (!isUnitVisibleTo(fog, unit)) continue;
    nowVisible.add(unit.id);
    rows.push(unit.id);
    rows.push(quantizePos(unit.x));
    rows.push(quantizePos(unit.y));
    rows.push(hpToByte(unit.hp, unit.maxHp));
    const attacking = unit.attackFlashTtl > 0;
    const working = unit.type === 'builder' && unit.buildTargetId !== undefined && unit.destination === undefined;
    rows.push(packUnitFlags(unit.type, unit.owner, attacking, working));
    // Куда бьёт: клиенту нужно для разворота, снаряда и искр. Цель — в пределах дальности
    // атаки, то есть рядом с юнитом, которого клиент и так видит.
    rows.push(attacking ? quantizeAim(unit.attackFlashX - unit.x) : 0);
    rows.push(attacking ? quantizeAim(unit.attackFlashY - unit.y) : 0);
  }

  const towers: number[] = [];
  for (const building of world.buildings) {
    if (len(towers) >= NET.maxTowerShots * NET.towerRowSize) break;
    if (building.shotTtl === undefined || building.shotTtl <= 0) continue;
    if (building.shotX === undefined || building.shotY === undefined) continue;
    const own = building.owner === view.owner;
    if (!own && !anyCellVisible(fog, building.col, building.row, building.cols, building.rows)) continue;
    towers.push(building.id);
    towers.push(quantizePos(building.shotX));
    towers.push(quantizePos(building.shotY));
  }

  for (const id of view.sentUnits) {
    if (nowVisible.has(id)) continue;
    gone.push(id);
    gone.push(alive.has(id) ? GONE.hidden : GONE.dead);
  }

  view.sentUnits = nowVisible;
  return { rows, gone, towers };
}

function buildingRow(building: Building): number[] {
  return [
    building.id,
    ownerCode(building.owner),
    buildingKindCode(building.kind),
    building.col,
    building.row,
    hpToByte(building.hp, building.maxHp),
    building.complete === false ? 0 : 1,
    progressToSteps(building.kind, building.progressSec),
  ];
}

function sameRow(a: number[], b: number[]): boolean {
  for (let i = 0; i < NET.buildingRowSize; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function anyCellVisible(fog: FogGrid, col: number, row: number, cols: number, rows: number): boolean {
  for (let r = row; r < row + rows; r++) {
    for (let c = col; c < col + cols; c++) {
      if (isCellVisible(fog, c, r)) return true;
    }
  }
  return false;
}

export interface BuildingChanges {
  /** Плоский массив строк по NET.buildingRowSize чисел: новые и изменившиеся постройки. */
  upserts: number[];
  /** id построек, которых больше нет (и клиент вправе об этом узнать). */
  removes: number[];
}

/**
 * Разница по постройкам. Свои — текущее состояние всегда. Чужие обновляются, только пока
 * хотя бы одна клетка контура видима; иначе клиент остаётся с последним виденным состоянием,
 * в том числе если постройку уже разрушили (узнает, когда снова увидит место).
 */
export function collectBuildingChanges(world: World, fog: FogGrid, view: ClientView): BuildingChanges {
  const upserts: number[] = [];
  const removes: number[] = [];
  const present = new Set<number>();
  const myCode = ownerCode(view.owner);

  for (const building of world.buildings) {
    if (building.hp <= 0) continue;
    present.add(building.id);
    const own = building.owner === view.owner;
    if (!own && !anyCellVisible(fog, building.col, building.row, building.cols, building.rows)) continue;
    const row = buildingRow(building);
    const known = view.buildings.get(building.id);
    if (known !== undefined && sameRow(known, row)) continue;
    view.buildings.set(building.id, row);
    for (const value of row) upserts.push(value);
  }

  for (const [id, row] of view.buildings) {
    if (present.has(id)) continue;
    const kind = buildingKindOfCode(row[2]);
    const cols = kind !== undefined ? BUILDINGS[kind].cols : 1;
    const rows = kind !== undefined ? BUILDINGS[kind].rows : 1;
    if (row[1] === myCode || anyCellVisible(fog, row[3], row[4], cols, rows)) removes.push(id);
  }
  for (const id of removes) view.buildings.delete(id);

  return { upserts, removes };
}

/** Сколько пакетов снапшота нужно на `rowCount` юнитов (минимум один — пустой тоже шлётся). */
export function packetCount(rows: number[]): number {
  const units = len(rows) / NET.unitRowSize;
  let packets = 1;
  while (packets * NET.unitsPerPacket < units) packets++;
  return packets;
}

/** Данные для интерфейса клиента — сообщение «hud» (спека §5.3). */
export interface HudData {
  /** Время партии, целые секунды. */
  timeSec: number;
  /** Сколько живых юнитов у стороны (для лимита армии). */
  army: number;
  /** Код владельца каждой жилы в порядке MAP_LAYOUT.veins. */
  veins: number[];
  /** Плоские строки очередей по NET.queueRowSize: свои производственные здания. */
  queues: number[];
  /** Статистика партии: нанято, потеряно, потрачено золота. */
  stats: number[];
}

function pushQueueRow(rows: number[], buildingId: number, queue: ProductionQueue): void {
  rows.push(buildingId);
  const current = len(queue.orders) > 0 ? queue.orders[0] : undefined;
  rows.push(current !== undefined ? queueProgressSteps(current, queue.progressSec) : 0);
  rows.push(queue.waitingForSlot ? 1 : 0);
  for (let i = 0; i < PRODUCTION.queueSize; i++) {
    rows.push(i < len(queue.orders) ? unitTypeCode(queue.orders[i]) : EMPTY_SLOT);
  }
}

/**
 * Собрать данные интерфейса для стороны клиента. Владелец жилы обновляется, только пока её
 * клетка видима туману стороны: что происходит с жилой в тумане, клиент не узнаёт.
 */
export function collectHud(world: World, fog: FogGrid, view: ClientView): HudData {
  while (len(view.veins) < len(world.veins)) view.veins.push(VEIN_CODE.neutral);
  for (let i = 0; i < len(world.veins); i++) {
    const vein = world.veins[i];
    if (vein.controller === view.owner || isCellVisible(fog, vein.col, vein.row)) {
      view.veins[i] = veinCode(vein.controller);
    } else if (view.veins[i] === veinCode(view.owner)) {
      // Своей жила быть перестала — это клиент знает и без обзора (доход упал).
      view.veins[i] = VEIN_CODE.neutral;
    }
  }
  const veins: number[] = [];
  for (const code of view.veins) veins.push(code);

  let army = 0;
  for (const unit of world.units) {
    if (unit.owner === view.owner && unit.hp > 0) army++;
  }

  const queues: number[] = [];
  pushQueueRow(queues, 0, world.queues[view.owner]);
  for (const building of world.buildings) {
    if (building.owner !== view.owner || building.hp <= 0) continue;
    if (building.kind === 'castle' || !isProductionBuildingKind(building.kind)) continue;
    if (building.queue === undefined) continue;
    pushQueueRow(queues, building.id, building.queue);
  }

  return {
    timeSec: floor(world.timeSec),
    army,
    veins,
    queues,
    stats: [
      world.stats[view.owner].produced,
      world.stats[view.owner].lost,
      floor(world.stats[view.owner].goldSpent),
    ],
  };
}

function sameNumbers(a: number[], b: number[]): boolean {
  if (len(a) !== len(b)) return false;
  for (let i = 0; i < len(a); i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Совпадают ли два набора данных интерфейса (сервер шлёт «hud» только при изменениях). */
export function sameHud(a: HudData | undefined, b: HudData): boolean {
  if (a === undefined) return false;
  return (
    a.timeSec === b.timeSec &&
    a.army === b.army &&
    sameNumbers(a.veins, b.veins) &&
    sameNumbers(a.queues, b.queues) &&
    sameNumbers(a.stats, b.stats)
  );
}

/**
 * Сетка разведанного для вернувшегося игрока (спека §7.2): 1 бит на клетку, младший бит —
 * первая клетка байта. 120 × 80 клеток — 1200 байт.
 */
export function packExplored(grid: FogGrid): number[] {
  const cells = len(grid.explored);
  const bytes: number[] = [];
  for (let first = 0; first < cells; first += 8) {
    let value = 0;
    let weight = 1;
    for (let bit = 0; bit < 8 && first + bit < cells; bit++) {
      if (grid.explored[first + bit] === 1) value += weight;
      weight *= 2;
    }
    bytes.push(value);
  }
  return bytes;
}

/** Добавить клиенту разведанные клетки из пакета; `false` — пакет не того размера. */
export function applyExplored(grid: FogGrid, bytes: readonly number[]): boolean {
  const cells = len(grid.explored);
  if (len(bytes) !== floor((cells + 7) / 8)) return false;
  for (let index = 0; index < len(bytes); index++) {
    let value = bytes[index];
    for (let bit = 0; bit < 8 && index * 8 + bit < cells; bit++) {
      if (value % 2 === 1) grid.explored[index * 8 + bit] = 1;
      value = floor(value / 2);
    }
  }
  grid.revision++;
  return true;
}

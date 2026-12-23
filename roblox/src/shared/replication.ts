// Что сервер отправляет клиенту: сборка строк снапшота и фильтр тумана (спека §5.3).
// Чистые функции; состояние «что клиент уже знает» — в ClientView.

import { len } from 'platform';
import { BUILDINGS } from 'game/constants';
import { isCellVisible, isUnitVisibleTo, type FogGrid } from 'game/fog';
import type { Building, PlayerId } from 'game/types';
import type { World } from 'game/world';
import {
  buildingKindCode,
  buildingKindOfCode,
  GONE,
  hpToByte,
  NET,
  ownerCode,
  packUnitFlags,
  progressToSteps,
  quantizePos,
} from './protocol';

/** Знания одного клиента о мире: по ним считаются разницы. */
export interface ClientView {
  owner: PlayerId;
  /** id юнитов из последнего отправленного снапшота. */
  sentUnits: Set<number>;
  /** Последний отправленный вид каждой известной клиенту постройки (строка протокола). */
  buildings: Map<number, number[]>;
}

export function createClientView(owner: PlayerId): ClientView {
  return { owner, sentUnits: new Set<number>(), buildings: new Map<number, number[]>() };
}

export interface UnitRows {
  /** Плоский массив: id, x, y, hp, флаги — NET.unitRowSize чисел на юнита. */
  rows: number[];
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
    rows.push(packUnitFlags(unit.type, unit.owner, unit.attackFlashTtl > 0));
  }

  for (const id of view.sentUnits) {
    if (nowVisible.has(id)) continue;
    gone.push(id);
    gone.push(alive.has(id) ? GONE.hidden : GONE.dead);
  }

  view.sentUnits = nowVisible;
  return { rows, gone };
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

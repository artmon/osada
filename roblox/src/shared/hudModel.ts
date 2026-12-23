// Логика интерфейса клиента без Roblox API (спека .claude/roblox-port.md §6.3, §6.5):
// что под курсором, что делает клик, какую панель показывать, можно ли поставить постройку,
// как приказ кодируется в аргументы RemoteEvent «Command». Чистый модуль, тесты — vitest.

import { floor, hypot, len } from 'platform';
import {
  PVP,
  BUILD_ORDER,
  BUILDINGS,
  ECONOMY,
  MAP_LAYOUT,
  PRODUCTION,
  SELECTION,
  TERRAIN,
  UNIT_ORDER,
  UNITS,
  WORLD,
} from 'game/constants';
import { gateCells, isProductionBuildingKind } from 'game/construction';
import { isCellVisible, type FogGrid } from 'game/fog';
import { inBounds, terrainAt, type GameMap } from 'game/map';
import type { BuildableBuildingKind, UnitType } from 'game/types';
import {
  unitDrawX,
  unitDrawY,
  type ClientBuilding,
  type ClientQueue,
  type ClientStore,
  type ClientUnit,
} from './clientState';
import { isMoving } from './fxModel';
import { NET, OP, unitTypeCode, veinCode } from './protocol';

const TILE = WORLD.tileSize;

/** Что выделено: свои юниты либо одна своя постройка (вместе не бывают). */
export interface UiSelection {
  unitIds: number[];
  buildingId: number | undefined;
}

export function createSelection(): UiSelection {
  return { unitIds: [], buildingId: undefined };
}

/** Убрать из выделения погибших юнитов и снесённую постройку. Возвращает true, если что-то изменилось. */
export function pruneSelection(store: ClientStore, selection: UiSelection): boolean {
  let changed = false;
  const alive: number[] = [];
  for (const id of selection.unitIds) {
    const unit = store.units.get(id);
    if (unit !== undefined && unit.owner === store.owner) alive.push(id);
    else changed = true;
  }
  if (changed) selection.unitIds = alive;
  if (selection.buildingId !== undefined) {
    const building = store.buildings.get(selection.buildingId);
    if (building === undefined || building.owner !== store.owner) {
      selection.buildingId = undefined;
      changed = true;
    }
  }
  return changed;
}

/**
 * Ближайший к точке юнит нужной стороны, в силуэт которого попал клик (пиксели мира).
 * `slopPx` — допуск «под палец» на тач-экране: настолько клик может промахнуться мимо силуэта.
 */
export function pickUnitAt(
  store: ClientStore,
  xPx: number,
  yPx: number,
  nowSec: number,
  own: boolean,
  slopPx = 0,
): ClientUnit | undefined {
  let best: ClientUnit | undefined = undefined;
  let bestDist = 0;
  for (const [, unit] of store.units) {
    if ((unit.owner === store.owner) !== own) continue;
    const radius = UNITS[unit.type].radiusTiles * TILE * SELECTION.clickRadiusScale + slopPx;
    const dist = hypot(unitDrawX(unit, nowSec) - xPx, unitDrawY(unit, nowSec) - yPx);
    if (dist > radius) continue;
    // При равном расстоянии — меньший id: результат не зависит от порядка обхода Map.
    if (best === undefined || dist < bestDist || (dist === bestDist && unit.id < best.id)) {
      best = unit;
      bestDist = dist;
    }
  }
  return best;
}

export function buildingAtTile(store: ClientStore, col: number, row: number): ClientBuilding | undefined {
  for (const [, building] of store.buildings) {
    if (
      col >= building.col &&
      col < building.col + building.cols &&
      row >= building.row &&
      row < building.row + building.rows
    ) {
      return building;
    }
  }
  return undefined;
}

export function veinOnTile(col: number, row: number): boolean {
  for (const vein of MAP_LAYOUT.veins) {
    if (vein.col === col && vein.row === row) return true;
  }
  return false;
}

function buildingVisible(fog: FogGrid, building: ClientBuilding): boolean {
  for (let row = building.row; row < building.row + building.rows; row++) {
    for (let col = building.col; col < building.col + building.cols; col++) {
      if (isCellVisible(fog, col, row)) return true;
    }
  }
  return false;
}

export type ClickAction =
  | { kind: 'none' }
  | { kind: 'selectUnit'; unitId: number; additive: boolean }
  | { kind: 'selectBuilding'; buildingId: number }
  | { kind: 'resumeBuild'; buildingId: number }
  | { kind: 'attack'; targetId: number }
  | { kind: 'move'; col: number; row: number };

function selectedBuilderIds(store: ClientStore, selection: UiSelection): number[] {
  const ids: number[] = [];
  for (const id of selection.unitIds) {
    const unit = store.units.get(id);
    if (unit !== undefined && unit.owner === store.owner && unit.type === 'builder') ids.push(id);
  }
  return ids;
}

export function hasSelectedBuilder(store: ClientStore, selection: UiSelection): boolean {
  return len(selectedBuilderIds(store, selection)) > 0;
}

/**
 * ЛКМ — универсальная кнопка, правила те же, что в вебе (`src/input/selection.ts`):
 * свой юнит — выделить (Shift добавляет), своя постройка — выбрать её либо продолжить
 * стройку выделенными строителями, враг — атака цели, земля — движение, жила — ничего.
 * Юниты (свой, затем вражеский) проверяются раньше построек: фигурка стоит перед постройкой,
 * а земля под курсором при наклонной камере лежит за ней — уже в клетке постройки.
 * Точек две: (xPx, yPx) — где луч курсора пересёк землю, (bodyXPx, bodyYPx) — где он
 * прошёл на высоте середины юнита: камера наклонена, и клик по фигурке попадает в землю за ней.
 */
export function resolvePrimaryClick(
  store: ClientStore,
  fog: FogGrid,
  selection: UiSelection,
  xPx: number,
  yPx: number,
  bodyXPx: number,
  bodyYPx: number,
  nowSec: number,
  shift: boolean,
  slopPx = 0,
): ClickAction {
  const own = pickUnitAt(store, bodyXPx, bodyYPx, nowSec, true, slopPx);
  if (own !== undefined) return { kind: 'selectUnit', unitId: own.id, additive: shift };

  const canOrder = !shift && len(selection.unitIds) > 0;
  const enemy = pickUnitAt(store, bodyXPx, bodyYPx, nowSec, false, slopPx);
  if (enemy !== undefined && canOrder) return { kind: 'attack', targetId: enemy.id };

  const col = floor(xPx / TILE);
  const row = floor(yPx / TILE);
  // Постройка высокая: клик по её стене или крыше попадает в землю за ней.
  const building =
    buildingAtTile(store, col, row) ?? buildingAtTile(store, floor(bodyXPx / TILE), floor(bodyYPx / TILE));
  if (building !== undefined && building.owner === store.owner) {
    if (!building.complete && hasSelectedBuilder(store, selection)) {
      return { kind: 'resumeBuild', buildingId: building.id };
    }
    return { kind: 'selectBuilding', buildingId: building.id };
  }
  if (!canOrder) return { kind: 'none' };
  // Чужая постройка в тумане остаётся на карте «последней виденной», но атаковать её нельзя.
  if (building !== undefined) {
    return buildingVisible(fog, building) ? { kind: 'attack', targetId: building.id } : { kind: 'none' };
  }
  if (col < 0 || row < 0 || col >= WORLD.cols || row >= WORLD.rows) return { kind: 'none' };
  if (veinOnTile(col, row)) return { kind: 'none' };
  return { kind: 'move', col, row };
}

/** Что показывает нижняя панель. */
export type HudPanel =
  | {
      kind: 'recruit';
      /** 0 — замок. */
      buildingId: number;
      unitTypes: UnitType[];
      queue: ClientQueue | undefined;
      /** Здание достроено и принимает заказы. */
      ready: boolean;
    }
  | { kind: 'build' };

function castleOf(store: ClientStore): ClientBuilding | undefined {
  for (const [, building] of store.buildings) {
    if (building.owner === store.owner && building.kind === 'castle') return building;
  }
  return undefined;
}

/**
 * Контекст панели, как в вебе (`src/game/hud.ts`): выбранное производственное здание —
 * его типы и очередь; иначе выделен строитель — постройки; иначе — замок.
 */
export function resolveHudPanel(store: ClientStore, selection: UiSelection): HudPanel {
  if (selection.buildingId !== undefined) {
    const building = store.buildings.get(selection.buildingId);
    if (
      building !== undefined &&
      building.owner === store.owner &&
      building.kind !== 'castle' &&
      isProductionBuildingKind(building.kind)
    ) {
      const produces = BUILDINGS[building.kind].produces;
      const unitTypes: UnitType[] = [];
      if (produces !== undefined) {
        for (const unitType of produces) unitTypes.push(unitType);
      }
      return {
        kind: 'recruit',
        buildingId: building.id,
        unitTypes,
        queue: store.queues.get(building.id),
        ready: building.complete,
      };
    }
  }
  if (hasSelectedBuilder(store, selection)) return { kind: 'build' };
  const unitTypes: UnitType[] = [];
  for (const unitType of UNIT_ORDER) unitTypes.push(unitType);
  return { kind: 'recruit', buildingId: 0, unitTypes, queue: store.queues.get(0), ready: castleOf(store) !== undefined };
}

/** Доступна ли кнопка найма: здание готово, очередь не полна, золота хватает. */
export function canRecruit(store: ClientStore, panel: HudPanel, unitType: UnitType): boolean {
  if (panel.kind !== 'recruit' || !panel.ready) return false;
  if (panel.queue !== undefined && len(panel.queue.orders) >= PRODUCTION.queueSize) return false;
  return store.gold >= UNITS[unitType].cost;
}

export function canAffordBuilding(store: ClientStore, kind: BuildableBuildingKind): boolean {
  return store.gold >= (BUILDINGS[kind].cost ?? 0);
}

/** Сколько жил держит игрок. */
export function ownVeinCount(store: ClientStore): number {
  let count = 0;
  const own = veinCode(store.owner);
  for (const code of store.veins) {
    if (code === own) count++;
  }
  return count;
}

/** Можно ли снести постройку из панели: своя и не замок. */
export function canDemolish(store: ClientStore, building: ClientBuilding): boolean {
  return building.owner === store.owner && building.kind !== 'castle';
}

/**
 * Предварительная проверка размещения по тому, что знает клиент (цвет призрака).
 * Правила — как у `canPlaceBuilding` в логике; окончательно решает сервер: он знает и то,
 * что скрыто туманом.
 */
export function canPlaceLocally(
  store: ClientStore,
  map: GameMap,
  kind: BuildableBuildingKind,
  col: number,
  row: number,
): boolean {
  const stats = BUILDINGS[kind];
  for (let r = row; r < row + stats.rows; r++) {
    for (let c = col; c < col + stats.cols; c++) {
      if (!inBounds(map, c, r)) return false;
      for (const cell of gateCells('player')) {
        if (cell.col === c && cell.row === r) return false;
      }
      for (const cell of gateCells('ai')) {
        if (cell.col === c && cell.row === r) return false;
      }
      if (buildingAtTile(store, c, r) !== undefined) return false;
      if (kind === 'mine') {
        if (!veinOnTile(c, r)) return false;
      } else {
        if (terrainAt(map, c, r) !== TERRAIN.PLAIN) return false;
        if (veinOnTile(c, r)) return false;
      }
    }
  }
  for (const [, unit] of store.units) {
    const unitCol = floor(unit.x / TILE);
    const unitRow = floor(unit.y / TILE);
    if (unitCol >= col && unitCol < col + stats.cols && unitRow >= row && unitRow < row + stats.rows) return false;
  }
  return true;
}

/** Левый верхний угол постройки, центр которой — под курсором (пиксели мира). */
export function placementOrigin(kind: BuildableBuildingKind, xPx: number, yPx: number): { col: number; row: number } {
  const stats = BUILDINGS[kind];
  return {
    col: floor(xPx / TILE - (stats.cols - 1) / 2),
    row: floor(yPx / TILE - (stats.rows - 1) / 2),
  };
}

// --- Кодирование приказов: аргументы (op, a, b, c) для RemoteEvent «Command» ---------------

/** Не больше NET.maxIdsPerCommand идентификаторов в одной команде. */
export function clampIds(ids: number[]): number[] {
  if (len(ids) <= NET.maxIdsPerCommand) return ids;
  const out: number[] = [];
  for (let i = 0; i < NET.maxIdsPerCommand; i++) out.push(ids[i]);
  return out;
}

export function recruitArgs(unitType: UnitType, buildingId: number): number[] {
  return [OP.recruit, unitTypeCode(unitType), buildingId, 0];
}

export function cancelRecruitArgs(slot: number, buildingId: number): number[] {
  return [OP.cancelRecruit, slot, buildingId, 0];
}

export function buildArgs(kind: BuildableBuildingKind, col: number, row: number): number[] {
  let index = 0;
  for (let i = 0; i < len(BUILD_ORDER); i++) {
    if (BUILD_ORDER[i] === kind) index = i;
  }
  return [OP.build, index, col, row];
}

/** Что показывает таймер: в матче с лимитом — остаток до него, иначе время от начала партии. */
export function clockSec(store: ClientStore): number {
  if (store.limitSec <= 0) return store.timeSec;
  const left = store.limitSec - store.timeSec;
  return left > 0 ? left : 0;
}

/** Таймер подсвечивается, когда до лимита осталось мало. */
export function clockWarning(store: ClientStore): boolean {
  return store.limitSec > 0 && store.limitSec - store.timeSec <= PVP.limitWarningSec;
}

/** Время партии «м:сс». */
export function formatTime(totalSec: number): string {
  const sec = floor(totalSec);
  const minutes = floor(sec / 60);
  const seconds = sec - minutes * 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

/** Сводка выделенных юнитов для правой панели: количество по типам и суммарное HP. */
export interface SelectionSummary {
  counts: Array<{ unitType: UnitType; count: number }>;
  hp: number;
  maxHp: number;
  total: number;
}

export type UnitStateKey = 'building' | 'attacking' | 'moving' | 'idle';

/**
 * Чем занят юнит, насколько это видно клиенту (как в вебе: стройка, бой, движение, покой).
 * Строитель по дороге к стройке для клиента «движется»: цель стройки не реплицируется.
 */
export function unitStateKey(unit: ClientUnit): UnitStateKey {
  if (unit.working) return 'building';
  if (unit.attacking) return 'attacking';
  if (isMoving(unit)) return 'moving';
  return 'idle';
}

/** Строка состояния выбранной постройки: что она сейчас делает. */
export function buildingStatusKey(building: ClientBuilding): 'construction' | 'mining' | 'ready' {
  if (!building.complete) return 'construction';
  return building.kind === 'mine' ? 'mining' : 'ready';
}

export function summarizeSelection(store: ClientStore, selection: UiSelection): SelectionSummary {
  const counts: Array<{ unitType: UnitType; count: number }> = [];
  let hp = 0;
  let maxHp = 0;
  let total = 0;
  for (const unitType of UNIT_ORDER) {
    let count = 0;
    for (const id of selection.unitIds) {
      const unit = store.units.get(id);
      if (unit === undefined || unit.type !== unitType) continue;
      count++;
      hp += unit.hp;
      maxHp += unit.maxHp;
    }
    if (count > 0) counts.push({ unitType, count });
    total += count;
  }
  return { counts, hp, maxHp, total };
}

export const ARMY_LIMIT = ECONOMY.armyLimit;

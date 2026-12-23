// Состояние мира на клиенте: что прислал сервер, без 3D (спека §5.3, §6.1).
// Чистый модуль: порядок и потери пакетов проверяются в vitest.

import { len, max, min } from 'platform';
import { BUILDINGS, UNITS, WORLD } from 'game/constants';
import type { FogSource } from 'game/fog';
import type { GameMap } from 'game/map';
import type { BuildingKind, PlayerId, UnitType } from 'game/types';
import {
  buildingKindOfCode,
  dequantizeAim,
  dequantizePos,
  EMPTY_SLOT,
  flagsAttacking,
  flagsOwnerCode,
  flagsUnitTypeCode,
  flagsWorking,
  GONE,
  NET,
  OUTCOME_CODE,
  ownerOfCode,
  unitTypeOfCode,
} from './protocol';

export interface ClientUnit {
  id: number;
  owner: PlayerId;
  /** Имя поля как у Unit в логике — объект подходит туману (FogSource). */
  type: UnitType;
  /** Последняя известная позиция (пиксели мира) — цель интерполяции. */
  x: number;
  y: number;
  /** Откуда ведётся интерполяция и когда она началась (время клиента, сек). */
  fromX: number;
  fromY: number;
  movedAtSec: number;
  hp: number;
  maxHp: number;
  attacking: boolean;
  /** Куда бьёт (пиксели мира); имеет смысл, пока `attacking`. */
  aimX: number;
  aimY: number;
  /** Строитель возводит постройку. */
  working: boolean;
  /** Номер снапшота, из которого взято состояние: более старые пакеты игнорируются. */
  seq: number;
  seenAtSec: number;
}

export interface ClientBuilding {
  id: number;
  owner: PlayerId;
  kind: BuildingKind;
  col: number;
  row: number;
  cols: number;
  rows: number;
  hp: number;
  maxHp: number;
  complete: boolean;
  /** Прогресс стройки 0..1. */
  progress: number;
}

/** Выстрел башни: куда стреляет и когда клиент в последний раз об этом слышал. */
export interface ClientTowerShot {
  x: number;
  y: number;
  seq: number;
  seenAtSec: number;
}

/** Погибший юнит — для анимации падения (эффект, не состояние мира). */
export interface ClientDeath {
  id: number;
  owner: PlayerId;
  unitType: UnitType;
  x: number;
  y: number;
}

/** Исчезнувшая постройка (разрушена или снесена) — для обломков и звука. */
export interface ClientCollapse {
  /** Центр контура, пиксели мира. */
  x: number;
  y: number;
  cols: number;
  rows: number;
}

/** Очередь найма своего здания, как её показывает интерфейс. */
export interface ClientQueue {
  orders: UnitType[];
  /** Прогресс текущего заказа 0..1. */
  progress: number;
  /** Заказ готов, но армия на лимите. */
  waiting: boolean;
}

export interface ClientStats {
  produced: number;
  lost: number;
  goldSpent: number;
}

export interface ClientStore {
  owner: PlayerId;
  /** Матч двух людей (иначе соло против ИИ). */
  pvp: boolean;
  /** Лимит партии, сек; 0 — без лимита. */
  limitSec: number;
  /** Матч идёт на отдельном сервере: после него игрок возвращается на обычный (спека §7.1). */
  remote: boolean;
  units: Map<number, ClientUnit>;
  buildings: Map<number, ClientBuilding>;
  /** id → seq сообщения об исчезновении: запоздавший пакет не воскресит юнита. */
  goneSeq: Map<number, number>;
  /** Очереди для отрисовки: какие постройки пересоздать/обновить и какие убрать. */
  changedBuildings: number[];
  removedBuildings: number[];
  /** Стреляющие башни по id постройки. */
  towerShots: Map<number, ClientTowerShot>;
  /** Очередь для отрисовки: юниты, погибшие на глазах у клиента. */
  deaths: ClientDeath[];
  /** Очередь для эффектов: исчезнувшие постройки. */
  collapses: ClientCollapse[];
  /** Сколько своих юнитов появилось с прошлого опроса (звук «юнит готов»). */
  arrivals: number;
  /** Свои юниты, убранные по устареванию: вернувшись после обрыва связи, они не «наняты». */
  staleOwn: Set<number>;
  gold: number;
  incomePerSec: number;
  outcome: number;
  lastSeq: number;
  /** Время партии, сек (приходит раз в секунду). */
  timeSec: number;
  /** Живых своих юнитов (лимит армии считается по серверу, а не по видимым моделям). */
  army: number;
  /** Код владельца каждой жилы (VEIN_CODE) в порядке MAP_LAYOUT.veins; neutral — ничья или неизвестно. */
  veins: number[];
  /** Очереди найма по id здания; 0 — замок. */
  queues: Map<number, ClientQueue>;
  stats: ClientStats;
}

export function createClientStore(owner: PlayerId, pvp = false, limitSec = 0, remote = false): ClientStore {
  return {
    owner,
    pvp,
    limitSec,
    remote,
    units: new Map<number, ClientUnit>(),
    buildings: new Map<number, ClientBuilding>(),
    goneSeq: new Map<number, number>(),
    changedBuildings: [],
    removedBuildings: [],
    towerShots: new Map<number, ClientTowerShot>(),
    deaths: [],
    collapses: [],
    arrivals: 0,
    staleOwn: new Set<number>(),
    gold: 0,
    incomePerSec: 0,
    outcome: OUTCOME_CODE.playing,
    lastSeq: 0,
    timeSec: 0,
    army: 0,
    veins: [],
    queues: new Map<number, ClientQueue>(),
    stats: { produced: 0, lost: 0, goldSpent: 0 },
  };
}

/** Доля пути интерполяции 0..1 для юнита в момент `nowSec`. */
export function interpolationAlpha(unit: ClientUnit, nowSec: number): number {
  return max(0, min(1, (nowSec - unit.movedAtSec) / NET.interpolationSec));
}

/** Применить пакет снапшота (плоские строки по NET.unitRowSize). Возвращает число принятых строк. */
export function applySnapshotRows(store: ClientStore, seq: number, rows: number[], nowSec: number): number {
  let applied = 0;
  const total = len(rows);
  for (let i = 0; i + NET.unitRowSize <= total; i += NET.unitRowSize) {
    const id = rows[i];
    const goneAt = store.goneSeq.get(id);
    if (goneAt !== undefined && goneAt >= seq) continue;
    const flags = rows[i + 4];
    const unitType = unitTypeOfCode(flagsUnitTypeCode(flags));
    if (unitType === undefined) continue;
    const x = dequantizePos(rows[i + 1]);
    const y = dequantizePos(rows[i + 2]);
    const maxHp = UNITS[unitType].hp;
    const hp = (rows[i + 3] / 255) * maxHp;
    const attacking = flagsAttacking(flags);
    const working = flagsWorking(flags);
    const aimX = x + dequantizeAim(rows[i + 5]);
    const aimY = y + dequantizeAim(rows[i + 6]);

    const known = store.units.get(id);
    if (known === undefined) {
      const owner = ownerOfCode(flagsOwnerCode(flags));
      // Свои юниты видны всегда, значит новый свой id — только что нанятый.
      if (owner === store.owner && !store.staleOwn.delete(id)) store.arrivals++;
      store.units.set(id, {
        id,
        owner,
        type: unitType,
        x,
        y,
        fromX: x,
        fromY: y,
        movedAtSec: nowSec,
        hp,
        maxHp,
        attacking,
        aimX,
        aimY,
        working,
        seq,
        seenAtSec: nowSec,
      });
      applied++;
      continue;
    }
    if (seq < known.seq) continue;
    if (seq > known.seq) {
      // Интерполяция продолжается с того места, где юнит нарисован сейчас.
      const alpha = interpolationAlpha(known, nowSec);
      known.fromX = known.fromX + (known.x - known.fromX) * alpha;
      known.fromY = known.fromY + (known.y - known.fromY) * alpha;
      known.movedAtSec = nowSec;
    }
    known.x = x;
    known.y = y;
    known.hp = hp;
    known.attacking = attacking;
    known.aimX = aimX;
    known.aimY = aimY;
    known.working = working;
    known.seq = seq;
    known.seenAtSec = nowSec;
    applied++;
  }
  return applied;
}

/** Применить строки стреляющих башен из пакета снапшота (плоские, по NET.towerRowSize). */
export function applyTowerShots(store: ClientStore, seq: number, rows: number[], nowSec: number): void {
  for (let i = 0; i + NET.towerRowSize <= len(rows); i += NET.towerRowSize) {
    const id = rows[i];
    const known = store.towerShots.get(id);
    if (known !== undefined && known.seq > seq) continue;
    store.towerShots.set(id, {
      x: dequantizePos(rows[i + 1]),
      y: dequantizePos(rows[i + 2]),
      seq,
      seenAtSec: nowSec,
    });
  }
}

/** Стреляет ли башня сейчас: её строка приходила недавно. Устаревшие записи чистит. */
export function towerShotOf(store: ClientStore, buildingId: number, nowSec: number): ClientTowerShot | undefined {
  const shot = store.towerShots.get(buildingId);
  if (shot === undefined) return undefined;
  if (nowSec - shot.seenAtSec > NET.towerShotHoldSec) {
    store.towerShots.delete(buildingId);
    return undefined;
  }
  return shot;
}

/** Применить надёжное сообщение состояния. */
export function applyState(
  store: ClientStore,
  seq: number,
  upserts: number[],
  removes: number[],
  gone: number[],
  gold: number,
  incomePerSec: number,
  outcome: number,
): void {
  store.lastSeq = max(store.lastSeq, seq);
  store.gold = gold;
  store.incomePerSec = incomePerSec;
  store.outcome = outcome;

  for (let i = 0; i + NET.buildingRowSize <= len(upserts); i += NET.buildingRowSize) {
    const kind = buildingKindOfCode(upserts[i + 2]);
    if (kind === undefined) continue;
    const stats = BUILDINGS[kind];
    const id = upserts[i];
    store.buildings.set(id, {
      id,
      owner: ownerOfCode(upserts[i + 1]),
      kind,
      col: upserts[i + 3],
      row: upserts[i + 4],
      cols: stats.cols,
      rows: stats.rows,
      hp: (upserts[i + 5] / 255) * stats.hp,
      maxHp: stats.hp,
      complete: upserts[i + 6] === 1,
      progress: upserts[i + 7] / 20,
    });
    store.changedBuildings.push(id);
  }

  for (const id of removes) {
    const building = store.buildings.get(id);
    if (building !== undefined) {
      store.buildings.delete(id);
      store.removedBuildings.push(id);
      store.collapses.push({
        x: (building.col + building.cols / 2) * WORLD.tileSize,
        y: (building.row + building.rows / 2) * WORLD.tileSize,
        cols: building.cols,
        rows: building.rows,
      });
    }
    store.towerShots.delete(id);
  }

  for (let i = 0; i + 2 <= len(gone); i += 2) {
    const id = gone[i];
    store.goneSeq.set(id, seq);
    // Снапшот новее этого сообщения уже показал юнита снова — не убираем его.
    const known = store.units.get(id);
    if (known !== undefined && known.seq > seq) continue;
    store.staleOwn.delete(id);
    if (known !== undefined && gone[i + 1] === GONE.dead) {
      store.deaths.push({ id, owner: known.owner, unitType: known.type, x: known.x, y: known.y });
    }
    store.units.delete(id);
  }

  // Записи об исчезновении нужны только против запоздавших пакетов — старые чистим.
  const expired: number[] = [];
  for (const [id, goneAt] of store.goneSeq) {
    if (seq - goneAt > 50) expired.push(id);
  }
  for (const id of expired) store.goneSeq.delete(id);
}

/** Применить сообщение «hud»: время, армия, жилы, очереди найма, статистика. */
export function applyHud(
  store: ClientStore,
  timeSec: number,
  army: number,
  veins: number[],
  queues: number[],
  stats: number[],
): void {
  store.timeSec = timeSec;
  store.army = army;
  const owners: number[] = [];
  for (const code of veins) owners.push(code);
  store.veins = owners;
  store.queues.clear();
  for (let i = 0; i + NET.queueRowSize <= len(queues); i += NET.queueRowSize) {
    const orders: UnitType[] = [];
    for (let slot = 3; slot < NET.queueRowSize; slot++) {
      const code = queues[i + slot];
      if (code === EMPTY_SLOT) continue;
      const unitType = unitTypeOfCode(code);
      if (unitType !== undefined) orders.push(unitType);
    }
    store.queues.set(queues[i], { orders, progress: queues[i + 1] / 20, waiting: queues[i + 2] === 1 });
  }
  if (len(stats) >= 3) store.stats = { produced: stats[0], lost: stats[1], goldSpent: stats[2] };
}

/** Где юнит нарисован в момент `nowSec` (пиксели мира): интерполяция между двумя снапшотами. */
export function unitDrawX(unit: ClientUnit, nowSec: number): number {
  return unit.fromX + (unit.x - unit.fromX) * interpolationAlpha(unit, nowSec);
}

export function unitDrawY(unit: ClientUnit, nowSec: number): number {
  return unit.fromY + (unit.y - unit.fromY) * interpolationAlpha(unit, nowSec);
}

/** Убрать юнитов, которых давно нет в снапшотах. Возвращает число убранных. */
export function dropStaleUnits(store: ClientStore, nowSec: number): number {
  const stale: number[] = [];
  for (const [id, unit] of store.units) {
    if (nowSec - unit.seenAtSec > NET.staleUnitSec) stale.push(id);
  }
  for (const id of stale) {
    const unit = store.units.get(id);
    if (unit !== undefined && unit.owner === store.owner) store.staleOwn.add(id);
    store.units.delete(id);
  }
  return len(stale);
}

/**
 * Источник для тумана клиента (тот же recomputeFog, что на сервере): свои юниты и известные
 * постройки. Чужая постройка, о которой клиент ещё не знает, обзор у него не блокирует —
 * расхождение с сервером только в картинке и исчезает, как только постройка увидена.
 */
export function buildFogSource(store: ClientStore, map: GameMap): FogSource {
  const units: ClientUnit[] = [];
  for (const [, unit] of store.units) {
    if (unit.owner === store.owner) units.push(unit);
  }
  const buildings: ClientBuilding[] = [];
  const blockedTiles = new Set<number>();
  for (const [, building] of store.buildings) {
    buildings.push(building);
    for (let row = building.row; row < building.row + building.rows; row++) {
      for (let col = building.col; col < building.col + building.cols; col++) {
        blockedTiles.add(row * map.cols + col);
      }
    }
  }
  return { map, units, buildings, blockedTiles };
}

/** Центр клетки в пикселях мира — для расстановки построек и местности. */
export function tileCenterPx(index: number): number {
  return (index + 0.5) * WORLD.tileSize;
}

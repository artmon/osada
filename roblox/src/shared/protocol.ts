// Сетевой протокол Roblox-версии (спека .claude/roblox-port.md §5.2–5.3).
// Чистый модуль на переносимом диалекте: компилируется и rbxtsc, и tsc (тесты vitest).

import { ceil, floor, len, max, min, round } from 'platform';
import { BUILDINGS, PRODUCTION, UNIT_ORDER, UNITS } from 'game/constants';
import type { BuildingKind, Outcome, PlayerId, UnitType } from 'game/types';

export const NET = {
  remotesFolder: 'OsadaRemotes',
  commandRemote: 'Command',
  stateRemote: 'State',
  snapshotRemote: 'Snapshot',
  /** Период отправки снапшота и надёжного состояния, сек (10 раз/с). */
  snapshotIntervalSec: 0.1,
  /**
   * Юнитов в одном пакете: 8 байт заголовка + 76 × 12 байт = 920 байт, и ещё до 8 выстрелов
   * башен по 8 байт в первом пакете — 984 байта.
   * UnreliableRemoteEvent отбрасывает пакеты больше 1000 байт.
   */
  unitsPerPacket: 76,
  /** Строка юнита: id, x, y, hp, флаги, смещение цели атаки по x и по y. */
  unitRowSize: 7,
  /** Строка стреляющей башни: id постройки, x и y цели. */
  towerRowSize: 3,
  maxTowerShots: 8,
  /** Смещение цели атаки от юнита едет байтом со знаком в единицах по 8 пикселей (±31 клетка). */
  aimScale: 8,
  /** Башня считается стреляющей, пока её строка приходила не дольше этого времени назад. */
  towerShotHoldSec: 0.3,
  buildingRowSize: 8,
  /** Строка очереди найма: id здания (0 — замок), прогресс 0..20, ждёт слот 0/1, затем заказы. */
  queueRowSize: 3 + PRODUCTION.queueSize,
  /** Квантование координат: 1/16 пикселя мира, помещается в u16 (3840 × 16 = 61440). */
  posScale: 16,
  /** Сколько шагов симуляции допускается за кадр сервера; остальное отставание сбрасывается. */
  maxStepsPerFrame: 4,
  commandsPerSec: 30,
  maxIdsPerCommand: 80,
  /** Клиент плавно доводит юнита до новой позиции за это время. */
  interpolationSec: 0.1,
  /** Юнит, которого нет в снапшотах дольше этого, убирается (страховка от потерь). */
  staleUnitSec: 1.5,
} as const;

/** Коды операций RemoteEvent «Command»: (op, a, b, c, ids). */
export const OP = {
  ready: 0,
  move: 1,
  stop: 2,
  attackTarget: 3,
  attackMove: 4,
  surrender: 5,
  recruit: 6,
  cancelRecruit: 7,
  build: 8,
  resumeBuild: 9,
  demolish: 10,
  /** Отменить поиск соперника. */
  cancelSearch: 11,
  /** Клиент запустился и просит своё текущее состояние (меню, матч, ожидание). */
  sync: 12,
  /** С сервера матча на обычный сервер; a = 1 — сразу искать нового соперника. */
  toLobby: 13,
  /** Прислать таблицу лидеров. */
  board: 14,
} as const;

export const OUTCOME_CODE = {
  playing: 0,
  victory: 1,
  defeat: 2,
  /** Матч остановлен из-за ошибки симуляции (спека §8). */
  failed: 3,
  /** Ничья: лимит времени PvP при равных замках. */
  draw: 4,
} as const;

/** Сообщение в меню (аргумент `menu`): почему игрок здесь оказался. */
export const NOTICE = {
  none: 0,
  /** Соперник не подключился к матчу. */
  noShow: 1,
  /** Сервер матча потерян. */
  matchLost: 2,
  teleportFailed: 3,
  /** Очередь подбора недоступна. */
  queueFailed: 4,
} as const;

/** Режим в `ready` (аргумент a) и в `hello`. */
export const MODE_CODE = {
  solo: 0,
  pvp: 1,
} as const;

/** Кто держит золотую жилу в сообщении «hud». */
export const VEIN_CODE = {
  neutral: 0,
  player: 1,
  ai: 2,
} as const;

/** Пустой слот очереди найма в сообщении «hud». */
export const EMPTY_SLOT = -1;

/** Причина исчезновения юнита у клиента. */
export const GONE = {
  hidden: 0,
  dead: 1,
} as const;

export const BUILDING_KINDS: readonly BuildingKind[] = [
  'castle',
  'tower',
  'wall',
  'barracks',
  'stable',
  'workshop',
  'mine',
];

export function ownerCode(owner: PlayerId): number {
  return owner === 'player' ? 0 : 1;
}

export function ownerOfCode(code: number): PlayerId {
  return code === 0 ? 'player' : 'ai';
}

export function unitTypeCode(unitType: UnitType): number {
  for (let i = 0; i < len(UNIT_ORDER); i++) {
    if (UNIT_ORDER[i] === unitType) return i;
  }
  return 0;
}

export function unitTypeOfCode(code: number): UnitType | undefined {
  if (code < 0 || code >= len(UNIT_ORDER) || floor(code) !== code) return undefined;
  return UNIT_ORDER[code];
}

export function buildingKindCode(kind: BuildingKind): number {
  for (let i = 0; i < len(BUILDING_KINDS); i++) {
    if (BUILDING_KINDS[i] === kind) return i;
  }
  return 0;
}

export function buildingKindOfCode(code: number): BuildingKind | undefined {
  if (code < 0 || code >= len(BUILDING_KINDS) || floor(code) !== code) return undefined;
  return BUILDING_KINDS[code];
}

/** Координата мира (пиксели) → целое для u16. */
export function quantizePos(value: number): number {
  return max(0, min(65535, round(value * NET.posScale)));
}

export function dequantizePos(value: number): number {
  return value / NET.posScale;
}

/** Доля HP в байт: 0 — только у мёртвого, живой получает не меньше 1. */
export function hpToByte(hp: number, maxHp: number): number {
  if (hp <= 0 || maxHp <= 0) return 0;
  return max(1, min(255, ceil((hp / maxHp) * 255)));
}

/** Байт флагов юнита: тип (0..7) + сторона × 8 + атакует × 16 + строит × 32. */
export function packUnitFlags(unitType: UnitType, owner: PlayerId, attacking: boolean, working: boolean): number {
  return unitTypeCode(unitType) + ownerCode(owner) * 8 + (attacking ? 16 : 0) + (working ? 32 : 0);
}

/** Строитель занят стройкой (стоит у постройки и возводит её). */
export function flagsWorking(flags: number): boolean {
  return floor(flags / 32) % 2 === 1;
}

/** Смещение цели от юнита (пиксели мира) → целое −127..127 для байта со знаком. */
export function quantizeAim(deltaPx: number): number {
  return max(-127, min(127, round(deltaPx / NET.aimScale)));
}

export function dequantizeAim(value: number): number {
  return value * NET.aimScale;
}

export function flagsUnitTypeCode(flags: number): number {
  return flags % 8;
}

export function flagsOwnerCode(flags: number): number {
  return floor(flags / 8) % 2;
}

export function flagsAttacking(flags: number): boolean {
  return floor(flags / 16) % 2 === 1;
}

/** Прогресс стройки 0..1 → 0..20 (шаг 5 %, чтобы не слать обновление каждый тик). */
export function progressToSteps(kind: BuildingKind, progressSec: number | undefined): number {
  const total = BUILDINGS[kind].buildTimeSec;
  if (total === undefined || total <= 0 || progressSec === undefined) return 0;
  return max(0, min(20, floor((progressSec / total) * 20)));
}

/** Прогресс текущего заказа 0..1 → 0..20 (шаг 5 %). */
export function queueProgressSteps(unitType: UnitType, progressSec: number): number {
  const total = UNITS[unitType].buildTimeSec;
  if (total <= 0) return 0;
  return max(0, min(20, floor((progressSec / total) * 20)));
}

export function veinCode(controller: PlayerId | undefined): number {
  if (controller === undefined) return VEIN_CODE.neutral;
  return controller === 'player' ? VEIN_CODE.player : VEIN_CODE.ai;
}

/** Исход от лица стороны → код для клиента. */
export function outcomeCodeOf(outcome: Outcome): number {
  if (outcome === 'victory') return OUTCOME_CODE.victory;
  if (outcome === 'defeat') return OUTCOME_CODE.defeat;
  if (outcome === 'draw') return OUTCOME_CODE.draw;
  return OUTCOME_CODE.playing;
}

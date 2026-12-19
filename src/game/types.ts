export type PlayerId = 'player' | 'ai';

export type UnitType = 'infantry' | 'archer' | 'cavalry' | 'siege';

export type BuildingKind = 'castle' | 'tower' | 'wall';

export interface TilePoint {
  col: number;
  row: number;
}

/** Юнит в мировых координатах; x/y — центр фигуры в пикселях мира. */
export interface Unit {
  id: number;
  owner: PlayerId;
  type: UnitType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  /** Текущая цель движения (клетка), null — юнит бездействует. */
  destination: TilePoint | null;
  /** Приказ атаковать конкретную цель (юнит или постройка). */
  attackTargetId: number | null;
  /** Приказ «атака-движение»: идти в точку, атакуя встреченных врагов. */
  attackMove: boolean;
  /** Конечная точка атака-движения (сохраняется, пока юнит отвлекается на бой). */
  attackMoveDestination: TilePoint | null;
  /** Текущая цель автоатаки/атака-движения (не преследуется за пределами радиуса). */
  autoTargetId: number | null;
  /** Остаток вспышки атаки для отрисовки, сек. */
  attackFlashTtl: number;
  /** Координаты цели последней атаки (снимок для линии выстрела в рендере). */
  attackFlashX: number;
  attackFlashY: number;
  /** Движение по индивидуальному A*-маршруту (преследование цели) вместо flow field. */
  usePath: boolean;
  /** Маршрут A* от клетки старта до цели включительно; null — не построен. */
  path: TilePoint[] | null;
  /** Индекс следующей клетки маршрута. */
  pathIndex: number;
  /** Клетка, для которой построен path (при смене цели пересчитывается). */
  pathGoal: TilePoint | null;
}

export interface Building {
  id: number;
  owner: PlayerId;
  kind: BuildingKind;
  col: number;
  row: number;
  cols: number;
  rows: number;
  hp: number;
  maxHp: number;
}

export interface Vein {
  id: number;
  col: number;
  row: number;
  /** Текущий владелец контроля (пересчитывается раз в 0.5 с), null — нейтральна. */
  controller: PlayerId | null;
}

export interface MoveCommand {
  type: 'move';
  player: PlayerId;
  unitIds: number[];
  col: number;
  row: number;
}

export interface StopCommand {
  type: 'stop';
  player: PlayerId;
  unitIds: number[];
}

export interface AttackTargetCommand {
  type: 'attackTarget';
  player: PlayerId;
  unitIds: number[];
  targetId: number;
}

export interface AttackMoveCommand {
  type: 'attackMove';
  player: PlayerId;
  unitIds: number[];
  col: number;
  row: number;
}

export interface SurrenderCommand {
  type: 'surrender';
  player: PlayerId;
}

export interface RecruitCommand {
  type: 'recruit';
  player: PlayerId;
  unitType: UnitType;
}

export interface CancelRecruitCommand {
  type: 'cancelRecruit';
  player: PlayerId;
  slotIndex: number;
}

export interface ProductionQueue {
  orders: UnitType[];
  progressSec: number;
  /** Текущий заказ готов, но армия достигла лимита 60 — ждём слот. */
  waitingForSlot: boolean;
}

export type Command =
  | MoveCommand
  | StopCommand
  | AttackTargetCommand
  | AttackMoveCommand
  | SurrenderCommand
  | RecruitCommand
  | CancelRecruitCommand;

export interface MatchStats {
  produced: number;
  lost: number;
  goldSpent: number;
}

export type Outcome = 'playing' | 'victory' | 'defeat';

/** Событие симуляции для звука (спека §13); мир копит их за шаг. */
export type SimEvent =
  | { type: 'unitReady'; owner: PlayerId }
  | { type: 'archerShot'; owner: PlayerId }
  | { type: 'meleeHit'; owner: PlayerId }
  | { type: 'towerShot'; owner: PlayerId }
  | { type: 'buildingDestroyed'; owner: PlayerId; kind: BuildingKind }
  | { type: 'alert' }
  | { type: 'outcome'; outcome: Exclude<Outcome, 'playing'> };

/** Затухание погибшего юнита/постройки (спека §11, 0.2 с). */
export interface DeathFade {
  x: number;
  y: number;
  radius: number;
  owner: PlayerId;
  ttl: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

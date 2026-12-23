export type PlayerId = 'player' | 'ai';

export type UnitType = 'infantry' | 'archer' | 'cavalry' | 'siege' | 'builder';

/** Боевые типы (без строителя) — для долей заказов ИИ и матрицы урона. */
export type CombatUnitType = Exclude<UnitType, 'builder'>;

export type BuildingKind = 'castle' | 'tower' | 'wall' | 'barracks' | 'stable' | 'workshop' | 'mine';

/** Постройки, которые игрок/ИИ может возводить строителями. */
export type BuildableBuildingKind = 'barracks' | 'stable' | 'workshop' | 'mine';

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
  /** Текущая цель движения (клетка), undefined — юнит бездействует. */
  destination: TilePoint | undefined;
  /** Приказ атаковать конкретную цель (юнит или постройка). */
  attackTargetId: number | undefined;
  /** Приказ «атака-движение»: идти в точку, атакуя встреченных врагов. */
  attackMove: boolean;
  /** Конечная точка атака-движения (сохраняется, пока юнит отвлекается на бой). */
  attackMoveDestination: TilePoint | undefined;
  /** Текущая цель автоатаки/атака-движения (не преследуется за пределами радиуса). */
  autoTargetId: number | undefined;
  /** Где юнит стоял, когда шагнул к врагу без приказа; дальше idleLeashTiles от неё не отходит. */
  idleAnchor: { x: number; y: number } | undefined;
  /** Остаток вспышки атаки для отрисовки, сек. */
  attackFlashTtl: number;
  /** Координаты цели последней атаки (снимок для линии выстрела в рендере). */
  attackFlashX: number;
  attackFlashY: number;
  /** Преследование цели: только индивидуальный A*-маршрут, без flow field. */
  usePath: boolean;
  /** Маршрут A* от клетки старта до цели включительно; undefined — не построен. */
  path: TilePoint[] | undefined;
  /** Индекс следующей клетки маршрута. */
  pathIndex: number;
  /** Клетка, для которой построен path (при смене цели пересчитывается). */
  pathGoal: TilePoint | undefined;
  /** Назначенная стройка (id здания), undefined — строитель не занят стройкой. */
  buildTargetId: number | undefined;
  /** Наименьший достигнутый остаток пути до цели приказа, клетки (Infinity — ещё не рядом). */
  settleBestTiles: number;
  /** Сколько секунд юнит рядом с целью не приближается к ней. */
  settleTimerSec: number;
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
  /** false — идёт стройка; отсутствует/true — здание готово. */
  complete?: boolean;
  /** Накопленный прогресс стройки, сек. */
  progressSec?: number;
  /** Очередь найма новых производственных зданий (у замка — world.queues). */
  queue?: ProductionQueue;
  /** Только для рендера: башня недавно стреляла (сек до нуля) и по какой точке. */
  shotTtl?: number;
  shotX?: number;
  shotY?: number;
}

export interface Vein {
  id: number;
  col: number;
  row: number;
  /** Текущий владелец контроля (пересчитывается раз в 0.5 с), undefined — нейтральна. */
  controller: PlayerId | undefined;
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
  /** Очередь конкретного производственного здания; без поля — очередь замка. */
  buildingId?: number;
}

export interface CancelRecruitCommand {
  type: 'cancelRecruit';
  player: PlayerId;
  slotIndex: number;
  buildingId?: number;
}

export interface BuildCommand {
  type: 'build';
  player: PlayerId;
  builderIds: number[];
  buildingKind: BuildableBuildingKind;
  col: number;
  row: number;
}

export interface ResumeBuildCommand {
  type: 'resumeBuild';
  player: PlayerId;
  builderIds: number[];
  buildingId: number;
}

export interface DemolishCommand {
  type: 'demolish';
  player: PlayerId;
  buildingId: number;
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
  | CancelRecruitCommand
  | BuildCommand
  | ResumeBuildCommand
  | DemolishCommand;

export interface MatchStats {
  produced: number;
  lost: number;
  goldSpent: number;
}

/** Исход от лица стороны `'player'` (веб-версия); выводится из победителя `World.winner`. */
export type Outcome = 'playing' | 'victory' | 'defeat' | 'draw';

/** Чем кончилась партия: победившая сторона или ничья (лимит времени при равных замках). */
export type Winner = PlayerId | 'draw';

/** Событие симуляции для звука (спека §13); мир копит их за шаг. */
export type SimEvent =
  | { type: 'unitReady'; owner: PlayerId }
  | { type: 'archerShot'; owner: PlayerId }
  | { type: 'meleeHit'; owner: PlayerId }
  | { type: 'towerShot'; owner: PlayerId }
  | { type: 'buildingDestroyed'; owner: PlayerId; kind: BuildingKind }
  | { type: 'alert'; owner: PlayerId }
  | { type: 'outcome'; outcome: Exclude<Outcome, 'playing'>; winner: Winner };

/** Затухание погибшего юнита/постройки (спека §11). */
export interface DeathFade {
  x: number;
  y: number;
  radius: number;
  owner: PlayerId;
  /** Только для рендера: тип и id погибшего юнита (у построек отсутствуют). */
  unitType?: UnitType;
  unitId?: number;
  ttl: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

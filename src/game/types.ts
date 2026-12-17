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

export type Command = MoveCommand | StopCommand | RecruitCommand | CancelRecruitCommand;

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

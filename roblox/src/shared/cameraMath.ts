// Камера и перевод координат логики в стады (спека §6.1). Чистая математика без Roblox API.

import { max, min } from 'platform';
import { WORLD } from 'game/constants';

export const VIEW = {
  /** 1 клетка = 4 стада. */
  studsPerTile: 4,
  /** Наклон камеры 55° от горизонта: синус и косинус (в платформенном слое тригонометрии нет). */
  tiltSin: 0.8192,
  tiltCos: 0.5736,
  fieldOfViewDeg: 50,
  minDistance: 50,
  maxDistance: 260,
  startDistance: 130,
  /** Скорость панорамы клавишами/краем: доля дистанции камеры в секунду. */
  panPerDistance: 0.9,
  /** Ширина полосы у края экрана, в которой включается панорама, px. */
  edgePx: 10,
  /** Шаг зума на одно деление колеса: доля дистанции. */
  zoomStep: 0.12,
} as const;

export const MAP_STUDS = {
  width: WORLD.cols * VIEW.studsPerTile,
  depth: WORLD.rows * VIEW.studsPerTile,
} as const;

/** Пиксели мира логики → стады (по обеим осям одинаково). */
export function pxToStuds(px: number): number {
  return (px / WORLD.tileSize) * VIEW.studsPerTile;
}

export interface CameraState {
  /** Точка на земле, в которую смотрит камера (стады): x — вправо, z — «вниз» по карте. */
  focusX: number;
  focusZ: number;
  distance: number;
}

export function createCameraState(focusX: number, focusZ: number): CameraState {
  const state: CameraState = { focusX: 0, focusZ: 0, distance: VIEW.startDistance };
  panCamera(state, focusX, focusZ);
  return state;
}

/** Сдвинуть точку фокуса; фокус не выходит за пределы карты. */
export function panCamera(state: CameraState, dx: number, dz: number): void {
  state.focusX = max(0, min(MAP_STUDS.width, state.focusX + dx));
  state.focusZ = max(0, min(MAP_STUDS.depth, state.focusZ + dz));
}

/** Умножить дистанцию камеры (щипок): `factor` < 1 — приблизить. */
export function scaleCameraDistance(state: CameraState, factor: number): void {
  state.distance = max(VIEW.minDistance, min(VIEW.maxDistance, state.distance * factor));
}

/** Зум колесом: `wheel` > 0 — приблизить. */
export function zoomCamera(state: CameraState, wheel: number): void {
  scaleCameraDistance(state, 1 - wheel * VIEW.zoomStep);
}

/** Высота камеры над землёй и её отступ «на зрителя» от точки фокуса. */
export function cameraHeight(state: CameraState): number {
  return state.distance * VIEW.tiltSin;
}

export function cameraBack(state: CameraState): number {
  return state.distance * VIEW.tiltCos;
}

// Тач-управление и раскладка HUD под телефон (спека .claude/roblox-port.md §6.4, §6.5).
// Чистый модуль на переносимом диалекте: распознаватель жестов и размеры панелей
// проверяются тестами в node (tests/robloxTouch.test.ts), Roblox API здесь нет.

import { hypot, len, max, min, removeAt } from 'platform';
import { PRODUCTION, WORLD } from 'game/constants';

export const TOUCH = {
  /** Сколько держать палец на месте, чтобы протяжка стала рамкой выделения, с. */
  longPressSec: 0.35,
  /** Сдвиг пальца, до которого касание ещё считается тапом, px. */
  tapSlopPx: 12,
  /** Минимальная сторона кнопки на тач-экране, pt (спека §6.4). */
  minButtonPt: 44,
  /** Кнопок отрядов на экране (на ПК отрядов 9 — на цифрах). */
  groupCount: 3,
  /** Нажатие «+»/«−» равно стольким делениям колеса мыши. */
  zoomButtonSteps: 2,
  /** Допуск тапа по юниту: на столько пикселей экрана палец может промахнуться мимо фигурки. */
  fingerSlopPx: 14,
  /** Сторона метки «рамка готова» после долгого нажатия, px. */
  armedMarkPx: 18,
} as const;

// --- Жесты -------------------------------------------------------------------------------

/**
 * idle — пальцев нет; pending — один палец, ещё не сдвинулся; pan — протяжка одним пальцем;
 * armed — долгое нажатие состоялось, протяжка даст рамку; rect — рамка; pinch — два пальца;
 * camera — после щипка остался один палец: он двигает только камеру.
 */
export type GesturePhase = 'idle' | 'pending' | 'pan' | 'armed' | 'rect' | 'pinch' | 'camera';

/**
 * tap — короткое касание в (x, y); pan — палец в (x, y), сдвиг (dx, dy); armed — долгое
 * нажатие в (x, y); rect / rectEnd — рамка от (startX, startY) до (x, y), у rect ещё и сдвиг
 * пальца (dx, dy): вне обычного режима рамки нет, и протяжка двигает камеру; rectCancel — рамку
 * убрать; pinch — множитель расстояния между пальцами `scale` (> 1 — разводят) и сдвиг
 * середины (dx, dy); camera — сдвиг (dx, dy) пальца, оставшегося после щипка: в отличие от
 * pan, им двигают только камеру — призрак постройки под этот палец не прыгает.
 */
export type GestureKind =
  | 'tap'
  | 'pan'
  | 'armed'
  | 'rect'
  | 'rectEnd'
  | 'rectCancel'
  | 'pinch'
  | 'camera';

export interface GestureEvent {
  kind: GestureKind;
  x: number;
  y: number;
  dx: number;
  dy: number;
  startX: number;
  startY: number;
  scale: number;
}

export interface GestureState {
  phase: GesturePhase;
  /** Пальцы на экране: не больше двух, остальные игнорируются. */
  ids: number[];
  xs: number[];
  ys: number[];
  startX: number;
  startY: number;
  startSec: number;
  /** Середина между двумя пальцами и расстояние между ними на прошлом событии. */
  pinchX: number;
  pinchY: number;
  pinchDist: number;
}

export function createGesture(): GestureState {
  return {
    phase: 'idle',
    ids: [],
    xs: [],
    ys: [],
    startX: 0,
    startY: 0,
    startSec: 0,
    pinchX: 0,
    pinchY: 0,
    pinchDist: 0,
  };
}

function emit(
  out: GestureEvent[],
  kind: GestureKind,
  x: number,
  y: number,
  dx: number,
  dy: number,
  startX: number,
  startY: number,
  scale: number,
): void {
  out.push({ kind, x, y, dx, dy, startX, startY, scale });
}

function indexOfId(state: GestureState, id: number): number {
  for (let i = 0; i < len(state.ids); i++) {
    if (state.ids[i] === id) return i;
  }
  return -1;
}

function capturePinch(state: GestureState): void {
  state.pinchX = (state.xs[0] + state.xs[1]) / 2;
  state.pinchY = (state.ys[0] + state.ys[1]) / 2;
  state.pinchDist = hypot(state.xs[1] - state.xs[0], state.ys[1] - state.ys[0]);
}

/** Долгое нажатие состоялось, если палец всё ещё в фазе pending. */
function armIfHeld(state: GestureState, nowSec: number, out: GestureEvent[]): void {
  if (state.phase !== 'pending' || nowSec - state.startSec < TOUCH.longPressSec) return;
  state.phase = 'armed';
  emit(out, 'armed', state.startX, state.startY, 0, 0, state.startX, state.startY, 1);
}

/** Палец коснулся экрана. Третий и следующие пальцы не учитываются. */
export function touchDown(
  state: GestureState,
  id: number,
  x: number,
  y: number,
  nowSec: number,
  out: GestureEvent[],
): void {
  if (len(state.ids) >= 2 || indexOfId(state, id) >= 0) return;
  state.ids.push(id);
  state.xs.push(x);
  state.ys.push(y);
  if (len(state.ids) === 1) {
    state.phase = 'pending';
    state.startX = x;
    state.startY = y;
    state.startSec = nowSec;
    return;
  }
  // Второй палец: всё, что делал первый, отменяется — дальше щипок и панорама двумя пальцами.
  if (state.phase === 'armed' || state.phase === 'rect') emit(out, 'rectCancel', x, y, 0, 0, 0, 0, 1);
  state.phase = 'pinch';
  capturePinch(state);
}

export function touchMove(
  state: GestureState,
  id: number,
  x: number,
  y: number,
  nowSec: number,
  out: GestureEvent[],
): void {
  const index = indexOfId(state, id);
  if (index < 0) return;
  const prevX = state.xs[index];
  const prevY = state.ys[index];
  state.xs[index] = x;
  state.ys[index] = y;

  if (state.phase === 'pinch') {
    if (len(state.ids) < 2) return;
    const oldX = state.pinchX;
    const oldY = state.pinchY;
    const oldDist = state.pinchDist;
    capturePinch(state);
    // Пальцы почти в одной точке: отношение расстояний шумит, зум не меняем.
    const scale = oldDist > 1 && state.pinchDist > 1 ? state.pinchDist / oldDist : 1;
    emit(out, 'pinch', state.pinchX, state.pinchY, state.pinchX - oldX, state.pinchY - oldY, 0, 0, scale);
    return;
  }

  if (state.phase === 'camera') {
    emit(out, 'camera', x, y, x - prevX, y - prevY, 0, 0, 1);
    return;
  }

  const moved = hypot(x - state.startX, y - state.startY) > TOUCH.tapSlopPx;
  if (state.phase === 'pending') {
    // Кадр мог не успеть отметить долгое нажатие до первого сдвига пальца.
    armIfHeld(state, nowSec, out);
  }
  if (state.phase === 'pending') {
    if (!moved) return;
    state.phase = 'pan';
    // Сдвиг от точки касания: камера не теряет первые пиксели протяжки.
    emit(out, 'pan', x, y, x - state.startX, y - state.startY, state.startX, state.startY, 1);
    return;
  }
  if (state.phase === 'armed') {
    if (!moved) return;
    state.phase = 'rect';
    emit(out, 'rect', x, y, x - state.startX, y - state.startY, state.startX, state.startY, 1);
    return;
  }
  if (state.phase === 'rect') {
    emit(out, 'rect', x, y, x - prevX, y - prevY, state.startX, state.startY, 1);
    return;
  }
  if (state.phase === 'pan') emit(out, 'pan', x, y, x - prevX, y - prevY, state.startX, state.startY, 1);
}

/** Палец отпущен или касание отменено системой (`cancelled`): отменённое тапом не считается. */
export function touchUp(
  state: GestureState,
  id: number,
  x: number,
  y: number,
  nowSec: number,
  cancelled: boolean,
  out: GestureEvent[],
): void {
  const index = indexOfId(state, id);
  if (index < 0) return;
  removeAt(state.ids, index);
  removeAt(state.xs, index);
  removeAt(state.ys, index);

  if (state.phase === 'pinch') {
    // Остался один палец — он продолжает двигать камеру (и только её: пальцы редко отпускают
    // одновременно, и призрак постройки не должен прыгать под оставшийся); тапом его
    // отпускание не станет.
    state.phase = len(state.ids) === 0 ? 'idle' : 'camera';
    return;
  }
  const phase = state.phase;
  state.phase = 'idle';
  if (phase === 'pending') {
    // Долго держали и отпустили, не сдвинув: ни тап, ни рамка.
    if (!cancelled && nowSec - state.startSec < TOUCH.longPressSec) {
      emit(out, 'tap', state.startX, state.startY, 0, 0, state.startX, state.startY, 1);
    }
  } else if (phase === 'armed') {
    emit(out, 'rectCancel', x, y, 0, 0, 0, 0, 1);
  } else if (phase === 'rect') {
    if (cancelled) emit(out, 'rectCancel', x, y, 0, 0, 0, 0, 1);
    else emit(out, 'rectEnd', x, y, 0, 0, state.startX, state.startY, 1);
  }
}

/** Раз в кадр: отметить долгое нажатие неподвижного пальца. */
export function gestureTick(state: GestureState, nowSec: number, out: GestureEvent[]): void {
  armIfHeld(state, nowSec, out);
}

/** Сбросить все пальцы (игра перекрыта экраном, окно потеряло фокус). */
export function cancelGesture(state: GestureState, out: GestureEvent[]): void {
  if (state.phase === 'armed' || state.phase === 'rect') emit(out, 'rectCancel', 0, 0, 0, 0, 0, 0, 1);
  state.phase = 'idle';
  state.ids = [];
  state.xs = [];
  state.ys = [];
}

// --- Раскладка HUD -------------------------------------------------------------------------

export const HUD_LAYOUT = {
  /** Раскладка задана в пикселях для окна такой высоты; дальше — общий масштаб. */
  referenceHeight: 900,
  minScale: 0.6,
  maxScale: 1.6,
  /** На тач-экране мельче не масштабируем: кнопки должны остаться не меньше 44 pt. */
  touchMinScale: 0.8,
  /** Самый маленький экран, на который рассчитана тач-раскладка, pt (альбомная ориентация). */
  minTouchWidth: 667,
  minTouchHeight: 360,
  /** Отступ панелей от края экрана, реальные px (не масштабируется). */
  margin: 10,
  /** Зазор между соседними панелями на экране, реальные px. */
  topGap: 8,
  /** Предел сдвига точки фокуса камеры вверх, доля высоты экрана. */
  maxViewShift: 0.3,
  minimapPxPerTile: 1.8,
  minimapPad: 6,
  actionButtons: 5,
  /** Кнопок в тач-ряду: атака, стоп, снять, вся армия, отряды, зум «+» и «−». */
  touchBarButtons: 6 + TOUCH.groupCount,
} as const;

/** Общий масштаб интерфейса для окна данной высоты. */
export function hudScale(viewportHeight: number, touch: boolean): number {
  const low = touch ? HUD_LAYOUT.touchMinScale : HUD_LAYOUT.minScale;
  return max(low, min(HUD_LAYOUT.maxScale, viewportHeight / HUD_LAYOUT.referenceHeight));
}

/**
 * Масштаб для окна данных размеров: обычный — по высоте, а в узком окне меньше, чтобы нижний док
 * и верхняя строка поместились по ширине. Ниже наименьшего масштаба не опускается. `left` и `right` —
 * отступы верхней строки от краёв экрана, px: её теснит системная панель Roblox.
 */
export function fitHudScale(
  metrics: HudMetrics,
  viewportWidth: number,
  viewportHeight: number,
  left: number,
  right: number,
): number {
  const low = metrics.touch ? HUD_LAYOUT.touchMinScale : HUD_LAYOUT.minScale;
  const dock = (viewportWidth - HUD_LAYOUT.margin * 2) / metrics.panelsW;
  const topRoom = viewportWidth - left - right - HUD_LAYOUT.topGap * 2;
  const top = topRoom / (metrics.goldW + metrics.timerW + metrics.surrenderW);
  return max(low, min(hudScale(viewportHeight, metrics.touch), dock, top));
}

/**
 * Стоит ли таймер слева от «Сдаться», а не по центру. На телефоне — всегда, на ПК — когда по центру
 * его перекрыла бы строка золота (`left` — её левый край на экране, px).
 */
export function timerAtSide(metrics: HudMetrics, scale: number, viewportWidth: number, left: number): boolean {
  if (metrics.touch) return true;
  const goldRight = left + metrics.goldW * scale + HUD_LAYOUT.topGap;
  return viewportWidth / 2 - (metrics.timerW * scale) / 2 < goldRight;
}

/** Не помещается ли панель выделения справа от нижней панели (ПК): тогда она стоит над доком. */
export function sideAboveDock(metrics: HudMetrics, scale: number, viewportWidth: number): boolean {
  if (metrics.touch) return false;
  const used = metrics.panelsW * scale + HUD_LAYOUT.topGap + metrics.sideW * scale;
  return used + HUD_LAYOUT.margin * 2 > viewportWidth;
}

/**
 * На какую долю высоты экрана поднять точку фокуса камеры над серединой. На телефоне низ
 * экрана закрыт доком, и середина свободного поля выше середины экрана: без сдвига то, на что
 * наведена камера (замок на старте, точка с миникарты), оказалось бы под панелями.
 */
export function viewShiftFraction(metrics: HudMetrics, scale: number, viewportHeight: number): number {
  if (!metrics.touch || viewportHeight <= 0) return 0;
  const bottom = (metrics.dockH * scale + HUD_LAYOUT.margin) / viewportHeight;
  const top = (metrics.goldH * scale + HUD_LAYOUT.margin) / viewportHeight;
  return max(0, min(HUD_LAYOUT.maxViewShift, (bottom - top) / 2));
}

/** Размеры панелей HUD в пикселях раскладки (до общего масштаба). */
export interface HudMetrics {
  touch: boolean;
  gap: number;
  pad: number;
  /** Кнопка действия нижней панели (найм, постройка). */
  buttonW: number;
  buttonH: number;
  /** Сторона фигурки на кнопке действия и в верхней строке. */
  iconSize: number;
  topIcon: number;
  /** Слот очереди найма. */
  slotW: number;
  slotH: number;
  bottomW: number;
  bottomH: number;
  minimapW: number;
  minimapH: number;
  /** Сторона кнопки тач-ряда; 0 — ряда нет (ПК). */
  barButton: number;
  barW: number;
  hintH: number;
  hintW: number;
  /** Высота стопки правее миникарты: нижняя панель, тач-ряд, подсказка. */
  stackH: number;
  /** Миникарта и панели правее неё, без строки подсказки: столько места по ширине нужно всегда. */
  panelsW: number;
  /** Левый нижний док: миникарта, нижняя панель, тач-ряд и подсказка. */
  dockW: number;
  dockH: number;
  /** Верхняя строка: золото, таймер, «Сдаться». */
  goldW: number;
  goldH: number;
  timerW: number;
  surrenderW: number;
  surrenderH: number;
  /** Панель выделения. */
  sideW: number;
  sideH: number;
  demolishW: number;
  demolishH: number;
}

export function hudMetrics(touch: boolean): HudMetrics {
  const gap = 6;
  const pad = 8;
  const count = HUD_LAYOUT.actionButtons;
  const buttonW = touch ? 104 : 118;
  // На ПК кнопка выше: рядом с двумя строками цены и времени стоит фигурка (R8.6).
  const buttonH = touch ? 58 : 78;
  const slotH = touch ? 56 : 34;
  const slotW = 82;
  const bottomW = max(count * buttonW + (count - 1) * gap, PRODUCTION.queueSize * (slotW + gap) - gap) + pad * 2;
  const bottomH = pad + slotH + gap + buttonH + pad;
  const minimapW = WORLD.cols * HUD_LAYOUT.minimapPxPerTile + HUD_LAYOUT.minimapPad * 2;
  const minimapH = WORLD.rows * HUD_LAYOUT.minimapPxPerTile + HUD_LAYOUT.minimapPad * 2;
  const barButton = touch ? 56 : 0;
  const barW = touch ? HUD_LAYOUT.touchBarButtons * (barButton + gap) - gap : 0;
  const hintH = 26;
  const panelLeft = minimapW + 10;
  const hintW = touch ? max(bottomW, barW) : 760;
  const stackH = bottomH + (touch ? gap + barButton : 0) + hintH;
  return {
    touch,
    gap,
    pad,
    buttonW,
    buttonH,
    iconSize: touch ? 44 : 56,
    topIcon: 30,
    slotW,
    slotH,
    bottomW,
    bottomH,
    minimapW,
    minimapH,
    barButton,
    barW,
    hintH,
    hintW,
    stackH,
    panelsW: panelLeft + max(bottomW, barW),
    dockW: panelLeft + max(bottomW, barW, hintW),
    dockH: max(minimapH, stackH),
    goldW: touch ? 400 : 470,
    goldH: 36,
    timerW: 90,
    surrenderW: touch ? 128 : 120,
    surrenderH: touch ? 64 : 36,
    sideW: 230,
    sideH: touch ? 200 : 176,
    demolishW: touch ? 110 : 96,
    demolishH: touch ? 56 : 28,
  };
}

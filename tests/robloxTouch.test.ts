// Тесты тач-управления Roblox-версии (этап R4): распознаватель жестов, раскладка HUD под
// телефон и зум щипком. Модули чистые — исполняются в node; Roblox API здесь нет.

import { describe, expect, it } from 'vitest';
import { createCameraState, scaleCameraDistance, VIEW, zoomCamera } from '../roblox/src/shared/cameraMath';
import { SELECTION, UNITS, WORLD } from '../src/game/constants';
import { createFogGrid } from '../src/game/fog';
import { createMap } from '../src/game/map';
import { applySnapshotRows, createClientStore } from '../roblox/src/shared/clientState';
import { createSelection, pickUnitAt, resolvePrimaryClick } from '../roblox/src/shared/hudModel';
import { packUnitFlags, quantizePos } from '../roblox/src/shared/protocol';
import { STRINGS } from '../roblox/src/shared/strings';
import {
  cancelGesture,
  createGesture,
  fitHudScale,
  gestureTick,
  HUD_LAYOUT,
  hudMetrics,
  hudScale,
  sideAboveDock,
  timerAtSide,
  TOUCH,
  touchDown,
  touchMove,
  touchUp,
  viewShiftFraction,
  type GestureEvent,
} from '../roblox/src/shared/touchModel';

const SLOP = TOUCH.tapSlopPx;
const LONG = TOUCH.longPressSec;

function kinds(events: GestureEvent[]): string[] {
  return events.map((event) => event.kind);
}

describe('жесты: один палец', () => {
  it('короткое касание без сдвига — тап в точке касания', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 200, 0, out);
    touchMove(g, 1, 100 + SLOP - 1, 200, 0.05, out);
    touchUp(g, 1, 100 + SLOP - 1, 200, 0.1, false, out);
    expect(kinds(out)).toEqual(['tap']);
    expect(out[0]).toMatchObject({ x: 100, y: 200 });
    expect(g.phase).toBe('idle');
  });

  it('протяжка дальше порога — камера, тапа нет; первые пиксели не теряются', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 100, 0, out);
    touchMove(g, 1, 100 + SLOP + 8, 100, 0.05, out);
    touchMove(g, 1, 100 + SLOP + 18, 105, 0.1, out);
    touchUp(g, 1, 100 + SLOP + 18, 105, 0.15, false, out);
    expect(kinds(out)).toEqual(['pan', 'pan']);
    expect(out[0]).toMatchObject({ dx: SLOP + 8, dy: 0 });
    expect(out[1]).toMatchObject({ dx: 10, dy: 5 });
    const total = out.reduce((sum, event) => sum + event.dx, 0);
    expect(total).toBe(SLOP + 18);
  });

  it('долгое нажатие и протяжка — рамка от точки касания', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 50, 60, 0, out);
    gestureTick(g, LONG - 0.01, out);
    expect(out).toHaveLength(0);
    gestureTick(g, LONG, out);
    expect(kinds(out)).toEqual(['armed']);
    gestureTick(g, LONG + 0.1, out);
    expect(out).toHaveLength(1);
    touchMove(g, 1, 150, 160, LONG + 0.2, out);
    touchUp(g, 1, 170, 180, LONG + 0.3, false, out);
    expect(kinds(out)).toEqual(['armed', 'rect', 'rectEnd']);
    expect(out[1]).toMatchObject({ startX: 50, startY: 60, x: 150, y: 160, dx: 100, dy: 100 });
    expect(out[2]).toMatchObject({ startX: 50, startY: 60, x: 170, y: 180 });
  });

  it('рамка сообщает сдвиг пальца: вне обычного режима им двигают камеру', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 50, 60, 0, out);
    gestureTick(g, LONG, out);
    touchMove(g, 1, 80, 60, LONG + 0.1, out);
    touchMove(g, 1, 95, 70, LONG + 0.2, out);
    expect(kinds(out)).toEqual(['armed', 'rect', 'rect']);
    expect(out[1]).toMatchObject({ dx: 30, dy: 0 });
    expect(out[2]).toMatchObject({ dx: 15, dy: 10 });
  });

  it('тап по юниту прощает промах на ширину пальца', () => {
    const store = createClientStore('player');
    const flags = packUnitFlags('infantry', 'player', false, false);
    applySnapshotRows(store, 1, [7, quantizePos(320), quantizePos(320), 255, flags, 0, 0], 0);
    const radius = UNITS.infantry.radiusTiles * WORLD.tileSize * SELECTION.clickRadiusScale;
    expect(pickUnitAt(store, 320 + radius + 6, 320, 0, true)).toBeUndefined();
    expect(pickUnitAt(store, 320 + radius + 6, 320, 0, true, 8)?.id).toBe(7);
    const fog = createFogGrid(createMap(), 'player');
    const selection = createSelection();
    const far = resolvePrimaryClick(store, fog, selection, 320 + radius + 6, 320, 320 + radius + 6, 320, 0, false);
    expect(far.kind).toBe('none');
    const near = resolvePrimaryClick(store, fog, selection, 320 + radius + 6, 320, 320 + radius + 6, 320, 0, false, 8);
    expect(near).toMatchObject({ kind: 'selectUnit', unitId: 7 });
  });

  it('долгое нажатие засчитывается и без кадра между касанием и сдвигом', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 50, 60, 0, out);
    touchMove(g, 1, 50 + SLOP + 5, 60, LONG + 0.05, out);
    expect(kinds(out)).toEqual(['armed', 'rect']);
  });

  it('долго держали и отпустили на месте — ни тапа, ни рамки', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 50, 60, 0, out);
    gestureTick(g, LONG, out);
    touchUp(g, 1, 50, 60, LONG + 0.2, false, out);
    expect(kinds(out)).toEqual(['armed', 'rectCancel']);

    const late = createGesture();
    const lateOut: GestureEvent[] = [];
    touchDown(late, 1, 50, 60, 0, lateOut);
    touchUp(late, 1, 50, 60, LONG + 0.2, false, lateOut);
    expect(lateOut).toHaveLength(0);
  });

  it('отменённое системой касание — не тап и не выделение рамкой', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 10, 10, 0, out);
    touchUp(g, 1, 10, 10, 0.05, true, out);
    expect(out).toHaveLength(0);

    touchDown(g, 2, 10, 10, 1, out);
    gestureTick(g, 1 + LONG, out);
    touchMove(g, 2, 90, 90, 1 + LONG + 0.1, out);
    touchUp(g, 2, 90, 90, 1 + LONG + 0.2, true, out);
    expect(kinds(out)).toEqual(['armed', 'rect', 'rectCancel']);
  });
});

describe('жесты: два пальца', () => {
  it('щипок: множитель — отношение расстояний, середина двигает камеру', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 100, 0, out);
    touchDown(g, 2, 200, 100, 0.01, out);
    expect(g.phase).toBe('pinch');
    touchMove(g, 2, 300, 100, 0.05, out);
    expect(kinds(out)).toEqual(['pinch']);
    expect(out[0].scale).toBeCloseTo(2);
    expect(out[0]).toMatchObject({ dx: 50, dy: 0 });
  });

  it('второй палец отменяет рамку и тап; оставшийся палец двигает камеру без тапа', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 100, 0, out);
    gestureTick(g, LONG, out);
    touchDown(g, 2, 200, 100, LONG + 0.1, out);
    expect(kinds(out)).toEqual(['armed', 'rectCancel']);
    touchUp(g, 2, 200, 100, LONG + 0.2, false, out);
    // Не pan: в режиме размещения pan двигает призрак под палец, а после щипка — только камера.
    expect(g.phase).toBe('camera');
    touchMove(g, 1, 110, 100, LONG + 0.3, out);
    touchMove(g, 1, 111, 104, LONG + 0.35, out);
    touchUp(g, 1, 111, 104, LONG + 0.4, false, out);
    expect(kinds(out)).toEqual(['armed', 'rectCancel', 'camera', 'camera']);
    expect(out[2]).toMatchObject({ dx: 10, dy: 0 });
    expect(out[3]).toMatchObject({ dx: 1, dy: 4 });
    expect(g.phase).toBe('idle');
  });

  it('после щипка второй палец можно вернуть: снова щипок', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 100, 0, out);
    touchDown(g, 2, 200, 100, 0.01, out);
    touchUp(g, 2, 200, 100, 0.1, false, out);
    touchDown(g, 3, 200, 100, 0.2, out);
    expect(g.phase).toBe('pinch');
    touchMove(g, 3, 300, 100, 0.3, out);
    expect(kinds(out)).toEqual(['pinch']);
  });

  it('пальцы в одной точке зум не меняют; третий палец и чужие id игнорируются', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 100, 100, 0, out);
    touchDown(g, 2, 100, 100, 0, out);
    touchDown(g, 3, 400, 400, 0, out);
    expect(g.ids).toEqual([1, 2]);
    touchMove(g, 3, 500, 500, 0.1, out);
    touchUp(g, 3, 500, 500, 0.2, false, out);
    expect(out).toHaveLength(0);
    touchMove(g, 2, 160, 100, 0.3, out);
    expect(out[0].scale).toBe(1);
  });

  it('сброс жеста убирает рамку и забывает пальцы', () => {
    const g = createGesture();
    const out: GestureEvent[] = [];
    touchDown(g, 1, 10, 10, 0, out);
    gestureTick(g, LONG, out);
    touchMove(g, 1, 90, 90, LONG + 0.1, out);
    cancelGesture(g, out);
    expect(kinds(out)).toEqual(['armed', 'rect', 'rectCancel']);
    expect(g.phase).toBe('idle');
    touchMove(g, 1, 120, 120, LONG + 0.2, out);
    touchUp(g, 1, 120, 120, LONG + 0.3, false, out);
    expect(out).toHaveLength(3);
  });
});

describe('зум камеры', () => {
  it('щипок и кнопки не выводят дистанцию за пределы', () => {
    const state = createCameraState(0, 0);
    scaleCameraDistance(state, 0.001);
    expect(state.distance).toBe(VIEW.minDistance);
    scaleCameraDistance(state, 1000);
    expect(state.distance).toBe(VIEW.maxDistance);
    zoomCamera(state, TOUCH.zoomButtonSteps);
    expect(state.distance).toBeCloseTo(VIEW.maxDistance * (1 - TOUCH.zoomButtonSteps * VIEW.zoomStep));
  });
});

describe('раскладка HUD', () => {
  const desktop = hudMetrics(false);
  const touch = hudMetrics(true);
  const scale = HUD_LAYOUT.touchMinScale;

  it('масштаб: на ПК 0,6–1,6, на тач-экране не мельче 0,8', () => {
    expect(hudScale(900, false)).toBe(1);
    expect(hudScale(300, false)).toBe(HUD_LAYOUT.minScale);
    expect(hudScale(5000, false)).toBe(HUD_LAYOUT.maxScale);
    expect(hudScale(375, true)).toBe(HUD_LAYOUT.touchMinScale);
    expect(hudScale(1024, true)).toBeCloseTo(1024 / 900);
  });

  it('на тач-экране все кнопки HUD не меньше 44×44 pt', () => {
    const sides = [
      touch.buttonW,
      touch.buttonH,
      touch.slotW,
      touch.slotH,
      touch.barButton,
      touch.demolishW,
      touch.demolishH,
      touch.surrenderH - 8,
      touch.surrenderW - 8,
    ];
    for (const side of sides) expect(side * scale).toBeGreaterThanOrEqual(TOUCH.minButtonPt);
  });

  it('тач-раскладка помещается на самый маленький поддерживаемый экран', () => {
    const width = HUD_LAYOUT.minTouchWidth / scale;
    const height = HUD_LAYOUT.minTouchHeight / scale;
    const margin = HUD_LAYOUT.margin / scale;
    // Док во всю ширину: миникарта, правее — нижняя панель, тач-ряд и подсказка.
    expect(margin * 2 + touch.dockW).toBeLessThanOrEqual(width);
    expect(touch.barW).toBeLessThanOrEqual(touch.dockW - touch.minimapW - 10);
    expect(touch.bottomW).toBeLessThanOrEqual(touch.dockW - touch.minimapW - 10);
    // Панель выделения слева под строкой золота не доходит до миникарты.
    const sideBottom = margin + touch.goldH + 6 / scale + touch.sideH;
    expect(sideBottom).toBeLessThanOrEqual(height - margin - touch.minimapH);
    // По горизонтали она уже миникарты, поэтому не задевает и стопку правее.
    expect(touch.sideW).toBeLessThanOrEqual(touch.minimapW + 10);
    // Строка золота, таймер и «Сдаться» в одну строку.
    expect(margin * 2 + touch.goldW + 8 / scale + touch.timerW + 8 / scale + touch.surrenderW).toBeLessThanOrEqual(width);
  });

  it('в обычном широком окне масштаб прежний — по высоте, таймер по центру, выделение справа', () => {
    const left = HUD_LAYOUT.margin;
    const right = HUD_LAYOUT.margin;
    for (const [w, h] of [[1920, 1080], [1280, 720], [2560, 1440]]) {
      const fit = fitHudScale(desktop, w, h, left, right);
      expect(fit).toBe(hudScale(h, false));
      expect(timerAtSide(desktop, fit, w, left)).toBe(false);
      expect(sideAboveDock(desktop, fit, w)).toBe(false);
    }
    expect(fitHudScale(touch, 844, 390, 56, 56)).toBe(hudScale(390, true));
    // Планшет 4:3.
    expect(fitHudScale(touch, 1024, 768, 10, 10)).toBe(hudScale(768, true));
  });

  it('в узком окне ПК панели не выходят за край и не перекрывают друг друга', () => {
    // Последние два случая — слева кнопки системной панели Roblox.
    const windows = [
      [723, 750, 10], [800, 900, 10], [1000, 1000, 10], [1024, 768, 10], [900, 1400, 10], [620, 900, 130], [723, 750, 220],
    ];
    const right = HUD_LAYOUT.margin;
    for (const [w, h, left] of windows) {
      const fit = fitHudScale(desktop, w, h, left, right);
      expect(HUD_LAYOUT.margin * 2 + desktop.panelsW * fit).toBeLessThanOrEqual(w + 1e-6);
      // Верхняя строка слева направо: золото, таймер, «Сдаться».
      const goldRight = left + desktop.goldW * fit;
      const surrenderLeft = w - right - desktop.surrenderW * fit;
      const timerW = desktop.timerW * fit;
      const timerLeft = timerAtSide(desktop, fit, w, left) ? surrenderLeft - HUD_LAYOUT.topGap - timerW : (w - timerW) / 2;
      expect(timerLeft).toBeGreaterThanOrEqual(goldRight + HUD_LAYOUT.topGap - 1e-6);
      expect(timerLeft + timerW).toBeLessThanOrEqual(surrenderLeft);
      // Панель выделения рядом с нижней панелью только там, где ей хватает места.
      if (!sideAboveDock(desktop, fit, w)) {
        const sideLeft = w - HUD_LAYOUT.margin - desktop.sideW * fit;
        expect(sideLeft).toBeGreaterThan(HUD_LAYOUT.margin + desktop.panelsW * fit);
      }
    }
    // Мельче наименьшего масштаба интерфейс не становится.
    expect(fitHudScale(desktop, 300, 900, 10, 10)).toBe(HUD_LAYOUT.minScale);
    expect(fitHudScale(touch, 300, 900, 10, 10)).toBe(HUD_LAYOUT.touchMinScale);
  });

  it('точка фокуса камеры поднята к середине свободного поля только на тач-экране', () => {
    expect(viewShiftFraction(desktop, 1, 900)).toBe(0);
    expect(viewShiftFraction(touch, scale, 0)).toBe(0);
    const phone = viewShiftFraction(touch, scale, 375);
    const bottom = (touch.dockH * scale + HUD_LAYOUT.margin) / 375;
    const top = (touch.goldH * scale + HUD_LAYOUT.margin) / 375;
    expect(phone).toBeCloseTo((bottom - top) / 2);
    expect(phone).toBeGreaterThan(0.1);
    // На планшете док занимает меньшую долю экрана — и сдвиг меньше.
    expect(viewShiftFraction(touch, hudScale(820, true), 820)).toBeLessThan(phone);
    expect(viewShiftFraction(touch, 10, 375)).toBe(HUD_LAYOUT.maxViewShift);
  });

  it('раскладка ПК: кнопка действия выше ради фигурки (R8.6), тач-ряда нет', () => {
    expect(desktop.buttonW).toBe(118);
    expect(desktop.bottomW).toBe(5 * 118 + 4 * 6 + 16);
    expect(desktop.bottomH).toBe(8 + 34 + 6 + 78 + 8);
    expect(touch.buttonH).toBe(58);
    expect(desktop.barButton).toBe(0);
    expect(desktop.barW).toBe(0);
    expect(desktop.stackH).toBe(desktop.bottomH + desktop.hintH);
    expect(touch.stackH).toBe(touch.bottomH + touch.gap + touch.barButton + touch.hintH);
    expect(touch.barW).toBe(HUD_LAYOUT.touchBarButtons * touch.barButton + (HUD_LAYOUT.touchBarButtons - 1) * touch.gap);
  });
});

describe('строки тач-управления', () => {
  it('подписи тач-кнопок короткие, справка описывает тач на обоих языках', () => {
    for (const locale of ['ru', 'en'] as const) {
      const strings = STRINGS[locale];
      for (const label of [strings.touchAttack, strings.touchStop, strings.touchDeselect, strings.touchAll]) {
        expect(label.length).toBeGreaterThan(0);
        expect(label.length).toBeLessThanOrEqual(6);
      }
      const text = strings.help.map((section) => section.lines.join(' ')).join(' ');
      expect(text).toContain(`1–${TOUCH.groupCount}`);
      expect(text).toContain(strings.touchPlace);
    }
  });
});

import { HUD, PRODUCTION, UNIT_ORDER } from './constants';
import type { ScreenRect, UnitType } from './types';
import type { World } from './world';

export interface HudButton {
  unitType: UnitType;
  rect: ScreenRect;
}

export interface HudLayout {
  goldPanel: ScreenRect;
  timerPanel: ScreenRect;
  surrenderButton: ScreenRect;
  soundButton: ScreenRect;
  pauseButton: ScreenRect;
  minimap: ScreenRect;
  outcomePanel: ScreenRect;
  restartButton: ScreenRect;
  recruitPanel: ScreenRect;
  selectionPanel: ScreenRect;
  buttons: HudButton[];
  queueSlots: ScreenRect[];
}

/**
 * Раскладка HUD по размерам вьюпорта (чистая функция, общая для рендера
 * и hit-test ввода). Нижняя панель найма — по центру, панель выделения —
 * справа, золото — слева сверху, таймер — сверху по центру.
 */
export function computeHudLayout(viewportWidth: number, viewportHeight: number): HudLayout {
  const buttonCount = UNIT_ORDER.length;
  const buttonsWidth = buttonCount * HUD.buttonWidth + (buttonCount - 1) * HUD.buttonGap;
  const queueCount = PRODUCTION.queueSize;
  const queueWidth = queueCount * HUD.queueSlotWidth + (queueCount - 1) * HUD.queueSlotGap;
  const contentWidth = Math.max(buttonsWidth, queueWidth);
  const recruitPanel: ScreenRect = {
    x: Math.round((viewportWidth - contentWidth) / 2 - HUD.panelPadding),
    y: Math.round(
      viewportHeight - HUD.bottomMargin - HUD.panelPadding * 2 - HUD.queueSlotHeight - HUD.queueGap - HUD.buttonHeight,
    ),
    width: contentWidth + HUD.panelPadding * 2,
    height: HUD.panelPadding * 2 + HUD.queueSlotHeight + HUD.queueGap + HUD.buttonHeight,
  };

  const queueStartX = recruitPanel.x + (recruitPanel.width - queueWidth) / 2;
  const queueY = recruitPanel.y + HUD.panelPadding;
  const queueSlots: ScreenRect[] = [];
  for (let i = 0; i < queueCount; i++) {
    queueSlots.push({
      x: Math.round(queueStartX + i * (HUD.queueSlotWidth + HUD.queueSlotGap)),
      y: queueY,
      width: HUD.queueSlotWidth,
      height: HUD.queueSlotHeight,
    });
  }

  const buttonsStartX = recruitPanel.x + (recruitPanel.width - buttonsWidth) / 2;
  const buttonsY = queueY + HUD.queueSlotHeight + HUD.queueGap;
  const buttons: HudButton[] = UNIT_ORDER.map((unitType, i) => ({
    unitType,
    rect: {
      x: Math.round(buttonsStartX + i * (HUD.buttonWidth + HUD.buttonGap)),
      y: buttonsY,
      width: HUD.buttonWidth,
      height: HUD.buttonHeight,
    },
  }));

  const surrenderButton: ScreenRect = {
    x: viewportWidth - HUD.sideMargin - HUD.surrenderButtonWidth,
    y: HUD.topMargin,
    width: HUD.surrenderButtonWidth,
    height: HUD.topButtonHeight,
  };
  const pauseButton: ScreenRect = {
    x: surrenderButton.x - HUD.topButtonGap - HUD.pauseButtonWidth,
    y: HUD.topMargin,
    width: HUD.pauseButtonWidth,
    height: HUD.topButtonHeight,
  };
  const soundButton: ScreenRect = {
    x: pauseButton.x - HUD.topButtonGap - HUD.soundButtonWidth,
    y: HUD.topMargin,
    width: HUD.soundButtonWidth,
    height: HUD.topButtonHeight,
  };
  let minimapY = viewportHeight - HUD.bottomMargin - HUD.minimapHeight;
  // На узких вьюпортах миникарта пересекается с панелью найма по X — поднимаем её выше панели.
  if (HUD.sideMargin + HUD.minimapWidth > recruitPanel.x) {
    minimapY = Math.max(
      HUD.topMargin,
      recruitPanel.y - HUD.hintGap - HUD.minimapPanelPadding - HUD.minimapHeight,
    );
  }
  const minimap: ScreenRect = {
    x: HUD.sideMargin,
    y: minimapY,
    width: HUD.minimapWidth,
    height: HUD.minimapHeight,
  };
  const timerPanel: ScreenRect = {
    x: Math.max(
      HUD.sideMargin,
      Math.min(
        Math.round((viewportWidth - HUD.timerPanelWidth) / 2),
        soundButton.x - HUD.topButtonGap - HUD.timerPanelWidth,
      ),
    ),
    y: HUD.topMargin,
    width: HUD.timerPanelWidth,
    height: HUD.timerPanelHeight,
  };

  const outcomeWidth = Math.max(
    0,
    Math.min(HUD.outcomePanelWidth, viewportWidth - HUD.sideMargin * 2),
  );
  const outcomeHeight = Math.max(0, Math.min(HUD.outcomePanelHeight, viewportHeight));
  const outcomePanel: ScreenRect = {
    x: Math.round((viewportWidth - outcomeWidth) / 2),
    y: Math.max(0, Math.round((viewportHeight - outcomeHeight) / 2)),
    width: outcomeWidth,
    height: outcomeHeight,
  };
  const restartWidth = Math.max(
    0,
    Math.min(HUD.outcomeButtonWidth, outcomePanel.width - HUD.panelPadding * 2),
  );
  const restartButton: ScreenRect = {
    x: Math.round(outcomePanel.x + (outcomePanel.width - restartWidth) / 2),
    y: outcomePanel.y + outcomePanel.height - HUD.panelPadding - HUD.outcomeButtonHeight,
    width: restartWidth,
    height: HUD.outcomeButtonHeight,
  };

  return {
    goldPanel: {
      x: HUD.sideMargin,
      y: HUD.topMargin,
      width: HUD.goldPanelWidth,
      height: HUD.goldPanelHeight,
    },
    timerPanel,
    surrenderButton,
    soundButton,
    pauseButton,
    minimap,
    outcomePanel,
    restartButton,
    recruitPanel,
    selectionPanel: {
      x: viewportWidth - HUD.sideMargin - HUD.selectionPanelWidth,
      y: HUD.topMargin + HUD.topButtonHeight + HUD.topButtonGap,
      width: HUD.selectionPanelWidth,
      height: 0,
    },
    buttons,
    queueSlots,
  };
}

export interface SelectionPanelMetrics {
  lines: number;
  /** Смещение от верха панели до первой строки под заголовком. */
  linesTop: number;
  /** Смещение от верха панели до полосы HP (ниже текстовых строк). */
  barY: number;
  height: number;
}

/** Единая раскладка панели выделения: заголовок, строки текста, затем полоса HP. */
export function selectionPanelMetrics(typeCount: number): SelectionPanelMetrics {
  const lines = typeCount + 1;
  const linesTop = HUD.panelPadding + HUD.selectionTitleHeightPx;
  const barY =
    linesTop +
    lines * HUD.selectionLineHeightPx +
    Math.round((HUD.selectionHpRowPx - HUD.hpBarHeightPx) / 2);
  const height = linesTop + lines * HUD.selectionLineHeightPx + HUD.selectionHpRowPx + HUD.panelPadding;
  return { lines, linesTop, barY, height };
}

/**
 * Высота панели выделения по фактическим живым выделенным юнитам:
 * 0 — панель не рисуется (нет выделенных/все погибли).
 * Одна строка на каждый тип + строка состояния/суммарного HP.
 */
export function selectionPanelHeight(world: World, selectedIds: ReadonlySet<number>): number {
  if (selectedIds.size === 0) return 0;
  const types = new Set<UnitType>();
  for (const unit of world.units) {
    if (unit.owner === 'player' && unit.hp > 0 && selectedIds.has(unit.id)) types.add(unit.type);
  }
  if (types.size === 0) return 0;
  return selectionPanelMetrics(types.size).height;
}

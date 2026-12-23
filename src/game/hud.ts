import { len, max, min, round, setSize } from 'platform';
import { BUILDINGS, BUILD_ORDER, HUD, PRODUCTION, UNIT_ORDER } from './constants';
import { isProductionBuildingKind } from './construction';
import type {
  BuildableBuildingKind,
  Building,
  ScreenRect,
  UnitType,
} from './types';
import type { World } from './world';

export interface HudRecruitButton {
  kind: 'recruit';
  unitType: UnitType;
  rect: ScreenRect;
}

export interface HudBuildButton {
  kind: 'build';
  buildingKind: BuildableBuildingKind;
  rect: ScreenRect;
}

export type HudButton = HudRecruitButton | HudBuildButton;

export type HudPanel =
  | {
      mode: 'recruit';
      unitTypes: readonly UnitType[];
      /** Очередь выбранного здания; undefined — очередь замка. */
      buildingId: number | undefined;
      building: Building | undefined;
      showQueue: boolean;
    }
  | {
      mode: 'build';
      buildKinds: readonly BuildableBuildingKind[];
      buildingId: undefined;
      building: undefined;
      showQueue: false;
    };

export interface HudLayout {
  goldPanel: ScreenRect;
  timerPanel: ScreenRect;
  surrenderButton: ScreenRect;
  helpButton: ScreenRect;
  soundButton: ScreenRect;
  pauseButton: ScreenRect;
  minimap: ScreenRect;
  outcomePanel: ScreenRect;
  restartButton: ScreenRect;
  recruitPanel: ScreenRect;
  /** Область строки очереди/подсказки под верхним краем нижней панели. */
  queueArea: ScreenRect;
  /** Очередь какого здания показывает панель: undefined — замка. */
  buildingId: number | undefined;
  selectionPanel: ScreenRect;
  buttons: HudButton[];
  queueSlots: ScreenRect[];
}

/** Найти живую свою постройку по id (для панели выделения и сноса). */
export function findOwnAliveBuilding(world: World, id: number | undefined): Building | undefined {
  if (id === undefined) return undefined;
  for (const building of world.buildings) {
    if (building.id === id && building.owner === 'player' && building.hp > 0) return building;
  }
  return undefined;
}

function createDefaultPanel(): HudPanel {
  return {
    mode: 'recruit',
    unitTypes: UNIT_ORDER,
    buildingId: undefined,
    building: undefined,
    showQueue: true,
  };
}

/**
 * Контекст нижней панели (спека §5.1):
 * 1) выбранное своё производственное здание — его кнопки и очередь;
 * 2) иначе при живом выделенном строителе — кнопки построек;
 * 3) иначе — панель замка.
 */
export function resolveHudPanel(
  world: World,
  selectedIds: ReadonlySet<number>,
  selectedBuildingId: number | undefined,
): HudPanel {
  const building = findOwnAliveBuilding(world, selectedBuildingId);
  if (building && isProductionBuildingKind(building.kind)) {
    const unitTypes: readonly UnitType[] =
      building.kind === 'castle'
        ? UNIT_ORDER
        : (BUILDINGS[building.kind].produces ?? []);
    return {
      mode: 'recruit',
      unitTypes,
      buildingId: building.kind === 'castle' ? undefined : building.id,
      building,
      showQueue: building.kind === 'castle' || building.complete !== false,
    };
  }
  if (hasSelectedBuilder(world, selectedIds)) {
    return {
      mode: 'build',
      buildKinds: BUILD_ORDER,
      buildingId: undefined,
      building: undefined,
      showQueue: false,
    };
  }
  return createDefaultPanel();
}

export function hasSelectedBuilder(world: World, selectedIds: ReadonlySet<number>): boolean {
  if (setSize(selectedIds) === 0) return false;
  for (const unit of world.units) {
    if (
      unit.owner === 'player' &&
      unit.hp > 0 &&
      unit.type === 'builder' &&
      selectedIds.has(unit.id)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Раскладка HUD по размерам вьюпорта (чистая функция, общая для рендера
 * и hit-test ввода). Нижняя панель контекстная, панель выделения — справа,
 * золото — слева сверху, таймер — сверху по центру.
 */
export function computeHudLayout(
  viewportWidth: number,
  viewportHeight: number,
  panel: HudPanel = createDefaultPanel(),
): HudLayout {
  const buttonCount = panel.mode === 'recruit' ? len(panel.unitTypes) : len(panel.buildKinds);
  const buttonsWidth = buttonCount * HUD.buttonWidth + max(0, buttonCount - 1) * HUD.buttonGap;
  const queueCount = PRODUCTION.queueSize;
  const queueWidth = queueCount * HUD.queueSlotWidth + (queueCount - 1) * HUD.queueSlotGap;
  const contentWidth = max(buttonsWidth, queueWidth);
  const recruitPanel: ScreenRect = {
    x: round((viewportWidth - contentWidth) / 2 - HUD.panelPadding),
    y: round(
      viewportHeight - HUD.bottomMargin - HUD.panelPadding * 2 - HUD.queueSlotHeight - HUD.queueGap - HUD.buttonHeight,
    ),
    width: contentWidth + HUD.panelPadding * 2,
    height: HUD.panelPadding * 2 + HUD.queueSlotHeight + HUD.queueGap + HUD.buttonHeight,
  };

  const queueStartX = recruitPanel.x + (recruitPanel.width - queueWidth) / 2;
  const queueY = recruitPanel.y + HUD.panelPadding;
  const queueSlots: ScreenRect[] = [];
  if (panel.showQueue) {
    for (let i = 0; i < queueCount; i++) {
      queueSlots.push({
        x: round(queueStartX + i * (HUD.queueSlotWidth + HUD.queueSlotGap)),
        y: queueY,
        width: HUD.queueSlotWidth,
        height: HUD.queueSlotHeight,
      });
    }
  }
  const queueArea: ScreenRect = {
    x: recruitPanel.x + HUD.panelPadding,
    y: queueY,
    width: contentWidth,
    height: HUD.queueSlotHeight,
  };

  const buttonsStartX = recruitPanel.x + (recruitPanel.width - buttonsWidth) / 2;
  const buttonsY = queueY + HUD.queueSlotHeight + HUD.queueGap;
  let buttons: HudButton[];
  if (panel.mode === 'recruit') {
    buttons = panel.unitTypes.map((unitType, i) => ({
      kind: 'recruit' as const,
      unitType,
      rect: {
        x: round(buttonsStartX + i * (HUD.buttonWidth + HUD.buttonGap)),
        y: buttonsY,
        width: HUD.buttonWidth,
        height: HUD.buttonHeight,
      },
    }));
  } else {
    buttons = panel.buildKinds.map((buildingKind, i) => ({
      kind: 'build' as const,
      buildingKind,
      rect: {
        x: round(buttonsStartX + i * (HUD.buttonWidth + HUD.buttonGap)),
        y: buttonsY,
        width: HUD.buttonWidth,
        height: HUD.buttonHeight,
      },
    }));
  }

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
  const helpButton: ScreenRect = {
    x: soundButton.x - HUD.topButtonGap - HUD.helpButtonWidth,
    y: HUD.topMargin,
    width: HUD.helpButtonWidth,
    height: HUD.topButtonHeight,
  };
  let minimapY = viewportHeight - HUD.bottomMargin - HUD.minimapHeight;
  // На узких вьюпортах миникарта пересекается с панелью найма по X — поднимаем её выше панели.
  if (HUD.sideMargin + HUD.minimapWidth > recruitPanel.x) {
    minimapY = max(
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
    x: max(
      HUD.sideMargin,
      min(
        round((viewportWidth - HUD.timerPanelWidth) / 2),
        helpButton.x - HUD.topButtonGap - HUD.timerPanelWidth,
      ),
    ),
    y: HUD.topMargin,
    width: HUD.timerPanelWidth,
    height: HUD.timerPanelHeight,
  };

  const outcomeWidth = max(
    0,
    min(HUD.outcomePanelWidth, viewportWidth - HUD.sideMargin * 2),
  );
  const outcomeHeight = max(0, min(HUD.outcomePanelHeight, viewportHeight));
  const outcomePanel: ScreenRect = {
    x: round((viewportWidth - outcomeWidth) / 2),
    y: max(0, round((viewportHeight - outcomeHeight) / 2)),
    width: outcomeWidth,
    height: outcomeHeight,
  };
  const restartWidth = max(
    0,
    min(HUD.outcomeButtonWidth, outcomePanel.width - HUD.panelPadding * 2),
  );
  const restartButton: ScreenRect = {
    x: round(outcomePanel.x + (outcomePanel.width - restartWidth) / 2),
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
    helpButton,
    soundButton,
    pauseButton,
    minimap,
    outcomePanel,
    restartButton,
    recruitPanel,
    queueArea,
    buildingId: panel.mode === 'recruit' ? panel.buildingId : undefined,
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
    round((HUD.selectionHpRowPx - HUD.hpBarHeightPx) / 2);
  const height = linesTop + lines * HUD.selectionLineHeightPx + HUD.selectionHpRowPx + HUD.panelPadding;
  return { lines, linesTop, barY, height };
}

export function canDemolishBuilding(building: Building): boolean {
  return building.owner === 'player' && building.hp > 0 && building.kind !== 'castle';
}

export interface BuildingPanelMetrics {
  statusOffsetY: number;
  hpOffsetY: number;
  barOffsetY: number;
  height: number;
  demolishButton: ScreenRect | undefined;
}

/** Раскладка панели выбранной постройки (статус, HP, кнопка «Снести»). */
export function buildingSelectionPanelMetrics(
  rect: ScreenRect,
  building: Building,
): BuildingPanelMetrics {
  const linesTop = HUD.panelPadding + HUD.selectionTitleHeightPx;
  const statusOffsetY = linesTop;
  const hpOffsetY = linesTop + HUD.selectionLineHeightPx;
  const barOffsetY =
    linesTop +
    2 * HUD.selectionLineHeightPx +
    round((HUD.selectionHpRowPx - HUD.hpBarHeightPx) / 2);
  const baseHeight =
    linesTop + 2 * HUD.selectionLineHeightPx + HUD.selectionHpRowPx + HUD.panelPadding;
  const demolishButton = canDemolishBuilding(building)
    ? {
        x: rect.x + HUD.panelPadding,
        y: rect.y + baseHeight,
        width: rect.width - HUD.panelPadding * 2,
        height: HUD.topButtonHeight,
      }
    : undefined;
  const height = demolishButton
    ? baseHeight + HUD.topButtonHeight + HUD.panelPadding
    : baseHeight;
  return { statusOffsetY, hpOffsetY, barOffsetY, height, demolishButton };
}

export function buildingSelectionPanelHeight(building: Building): number {
  return buildingSelectionPanelMetrics(
    { x: 0, y: 0, width: HUD.selectionPanelWidth, height: 0 },
    building,
  ).height;
}

/**
 * Высота панели выделения по фактическому выделению: выбранная своя постройка
 * или живые выделенные юниты (одна строка на тип + строка состояния/HP).
 */
export function selectionPanelHeight(
  world: World,
  selectedIds: ReadonlySet<number>,
  selectedBuildingId: number | undefined = undefined,
): number {
  const building = findOwnAliveBuilding(world, selectedBuildingId);
  if (building) return buildingSelectionPanelHeight(building);
  if (setSize(selectedIds) === 0) return 0;
  const types = new Set<UnitType>();
  for (const unit of world.units) {
    if (unit.owner === 'player' && unit.hp > 0 && selectedIds.has(unit.id)) types.add(unit.type);
  }
  if (setSize(types) === 0) return 0;
  return selectionPanelMetrics(setSize(types)).height;
}

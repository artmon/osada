// Единый источник чисел карты, камеры, юнитов, раскладки и визуальных констант.
// Балансовые числа экономики/боя добавляются на следующих этапах
// (спека .claude/siege-rts.md, §4, §5, §7, §10).

import type { BuildingKind, UnitType } from './types';

export type { TilePoint } from './types';

export const SIMULATION = {
  stepSec: 1 / 30,
} as const;

export const INPUT = {
  dragThresholdPx: 5,
} as const;

export const PATHFINDING = {
  flowFieldCacheSize: 8,
} as const;

export const WORLD = {
  cols: 120,
  rows: 80,
  tileSize: 32,
  width: 120 * 32,
  height: 80 * 32,
} as const;

export const CAMERA = {
  minZoom: 0.5,
  maxZoom: 2,
  defaultZoom: 1,
  wheelZoomStep: 1.1,
  /** Пикселей прокрутки на один щелчок колеса (для масштабирования к курсору). */
  wheelPxPerNotch: 100,
  /** Пикселей в строке для WheelEvent.deltaMode === DOM_DELTA_LINE (Firefox). */
  wheelLinePx: 16,
  keyZoomStepsPerSec: 8,
  panSpeedPxPerSec: 700,
  edgePanMarginPx: 16,
  edgePanSpeedPxPerSec: 600,
} as const;

export const RENDER = {
  borderWidth: 4,
  hintFontPx: 12,
  unitHpBarWidthPx: 28,
  unitHpBarHeightPx: 4,
  unitHpBarOffsetPx: 8,
  unitOutlinePx: 2,
  hpMediumRatio: 0.5,
  hpLowRatio: 0.25,
  selectionRectFill: 'rgba(255, 255, 255, 0.08)',
  selectionRectLinePx: 1,
  veinHalfSizePx: 12,
  veinPulseHz: 1.5,
  veinPulseAmplitude: 0.15,
  buildingInsetPx: 3,
  buildingBattlements: 4,
  /** Длительность затухания погибшего юнита/постройки, сек (спека §11). */
  deathFadeSec: 0.2,
  buildingHpBarWidthPx: 40,
  buildingHpBarHeightPx: 4,
  buildingHpBarOffsetPx: 6,
  attackLineWidthPx: 1.5,
  attackLineAlpha: 0.75,
  deathFadeAlpha: 0.55,
  /** Цвета тумана войны (RGBA, спека §9): неизвестно — чёрно, разведано — серо-синий. */
  fogUnknownRgb: [6, 8, 12] as const,
  fogUnknownAlpha: 255,
  fogExploredRgb: [24, 34, 52] as const,
  fogExploredAlpha: 155,
} as const;

export const COLORS = {
  outside: '#14110c',
  border: '#0b0906',
  grid: 'rgba(0, 0, 0, 0.12)',
  hint: 'rgba(255, 255, 255, 0.85)',
  selection: '#ffffff',
  teams: {
    player: '#3b82f6',
    ai: '#ef4444',
  },
  unitOutline: '#101010',
  attackFlash: '#fff3c4',
  hpBar: {
    background: 'rgba(0, 0, 0, 0.65)',
    high: '#22c55e',
    medium: '#eab308',
    low: '#ef4444',
  },
  buildings: {
    castle: '#3b2f24',
    towerRoof: '#2a2118',
    wall: '#8b7355',
    wallBorder: '#4a3b2c',
  },
  vein: '#eab308',
  veinDark: '#a16207',
  terrain: {
    plain: '#3d5a2c',
    plainAlt: '#425f2f',
    plainDry: '#4a6132',
    forest: '#22381c',
    forestAlt: '#27411f',
    canopy: '#2f5727',
    canopyLight: '#3c6b30',
    water: '#274a73',
    waterAlt: '#2d5481',
    waterWave: '#3d6a9c',
    bridge: '#8a6a3f',
    bridgePlank: '#6b4f2c',
    bridgeRail: '#4a3520',
  },
} as const;

// Террейн: значения пишутся в массив карты.
export const TERRAIN = {
  PLAIN: 0,
  FOREST: 1,
  WATER: 2,
  BRIDGE: 3,
} as const;

export type Terrain = (typeof TERRAIN)[keyof typeof TERRAIN];

// --- Юниты (спека §7) ---------------------------------------------------------
// На этапе 2 используются hp, скорость и радиус; стоимость/урон/дальность/обзор
// добавляются вместе с экономикой и боем.

export interface UnitStats {
  name: string;
  /** Короткая подпись на кнопке найма в HUD. */
  shortName: string;
  hp: number;
  speedTilesPerSec: number;
  radiusTiles: number;
  cost: number;
  buildTimeSec: number;
  dps: number;
  attackRangeTiles: number;
  visionTiles: number;
}

export const UNITS = {
  infantry: {
    name: 'Пехота',
    shortName: 'Пехота',
    hp: 35,
    speedTilesPerSec: 1.0,
    radiusTiles: 0.3,
    cost: 10,
    buildTimeSec: 3,
    dps: 5,
    attackRangeTiles: 1,
    visionTiles: 5,
  },
  archer: {
    name: 'Лучники',
    shortName: 'Лучники',
    hp: 20,
    speedTilesPerSec: 0.8,
    radiusTiles: 0.28,
    cost: 25,
    buildTimeSec: 6,
    dps: 8,
    attackRangeTiles: 5,
    visionTiles: 7,
  },
  cavalry: {
    name: 'Кавалерия',
    shortName: 'Кавалерия',
    hp: 45,
    speedTilesPerSec: 2.5,
    radiusTiles: 0.38,
    cost: 40,
    buildTimeSec: 10,
    dps: 6,
    attackRangeTiles: 1,
    visionTiles: 8,
  },
  siege: {
    name: 'Осадное орудие',
    shortName: 'Осадное',
    hp: 60,
    speedTilesPerSec: 0.4,
    radiusTiles: 0.42,
    cost: 80,
    buildTimeSec: 20,
    dps: 20,
    attackRangeTiles: 4,
    visionTiles: 6,
  },
} as const satisfies Record<UnitType, UnitStats>;

/** Множители урона атакующий → цель (спека §7.1). */
export const DAMAGE_MULTIPLIERS: Record<UnitType, Record<UnitType, number>> = {
  infantry: { infantry: 1, archer: 0.75, cavalry: 2, siege: 1.5 },
  archer: { infantry: 1.5, archer: 1, cavalry: 0.75, siege: 1 },
  cavalry: { infantry: 0.75, archer: 1.5, cavalry: 1, siege: 2 },
  siege: { infantry: 0.25, archer: 0.25, cavalry: 0.25, siege: 0.25 },
};

export const COMBAT = {
  /** Автоатака/атака-движение ищут врага в радиусе дальности + 1 клетка. */
  aggressionExtraTiles: 1,
  /** Осадное орудие наносит по постройкам ×3 урона. */
  siegeBuildingMultiplier: 3,
  /** Длительность вспышки атаки/выстрела для отрисовки, сек. */
  attackFlashSec: 0.18,
} as const;

/** Порядок кнопок найма в HUD (спека §10.3). */
export const UNIT_ORDER: readonly UnitType[] = ['infantry', 'archer', 'cavalry', 'siege'];

export const UNIT_MOVEMENT = {
  separationStrength: 0.5,
} as const;

export const SELECTION = {
  groupCount: 9,
  /** Допуск клика по силуэту юнита (шеврон/осада шире базового радиуса). */
  clickRadiusScale: 1.3,
} as const;

// --- Экономика и производство (спека §6) ---------------------------------------

export const ECONOMY = {
  startingGold: 60,
  castleIncomePerSec: 5,
  veinIncomePerSec: 10,
  /** Радиус контроля жилы в клетках (от центра жилы до центра юнита). */
  veinControlRadiusTiles: 2,
  /** Период пересчёта контроля жил, сек. */
  controlIntervalSec: 0.5,
  armyLimit: 60,
} as const;

export const PRODUCTION = {
  queueSize: 5,
} as const;

// --- ИИ (спека §12) -------------------------------------------------------------
export const AI = {
  /** Тик мышления, сек. */
  thinkIntervalSec: 1,
  /** Задержка реакции на угрозу у замка, сек (детерминированно в диапазоне). */
  reactionMinSec: 1.5,
  reactionMaxSec: 3,
  /** Шаг детерминированного разброса задержки реакции, сек, и множитель id угрозы. */
  reactionStepSec: 0.1,
  reactionHashMul: 7,
  /** Радиус обнаружения врага у своего замка, клетки. */
  defenseRadiusTiles: 12,
  /** Радиус сбора свободных юнитов на защиту, клетки. */
  defenseGatherRadiusTiles: 18,
  /** Сколько жил держит ИИ: ближайшая центральная + ближайшая к реке. */
  veinCount: 2,
  /** Максимальное расстояние жилы до русла реки в клетках (для выбора «своей у реки»). */
  riverVeinMaxDistanceTiles: 2,
  /** Радиус, в котором юнит считается стоящим у жилы. */
  veinGuardRadiusTiles: 2,
  /** Гарнизон жилы: минимум и максимум пехоты/лучников. */
  veinGuardsMin: 2,
  veinGuardsMax: 3,
  /** При каком числе пехоты/лучников в армии гарнизон жилы расширяется до максимума. */
  veinThirdGuardArmy: 12,
  /** Минимум свободных юнитов для отряда возврата захваченной жилы. */
  veinRetakeMinUnits: 4,
  /** Целевые доли заказов найма. */
  composition: { infantry: 0.4, archer: 0.25, cavalry: 0.2, siege: 0.15 },
  /** Первые N заказов — пехота. */
  firstInfantryCount: 2,
  /** Осада доступна только после N юнитов армии (живых + в очереди). */
  siegeMinArmy: 6,
  /** Если золота больше этого и очередь пуста — заказывается осада. */
  richGold: 150,
  /** Размер армии для волны (с осадой или при 18+ без неё). */
  waveMinArmy: 12,
  /** Размер армии, при котором волна идёт даже без осады и при чужих жилах. */
  waveNoSiegeArmy: 18,
  /** Сколько пехотинцев остаётся в гарнизоне базы. */
  garrisonInfantry: 3,
  /** Через сколько секунд без осады волна может уйти без неё (детерминированный таймер). */
  noSiegeWaveDelaySec: 180,
  /** Радиус прибытия волны к мосту/проходу, клетки. */
  waveBridgeArriveRadiusTiles: 6,
  /** Радиус начала штурма у замка игрока, клетки. */
  waveAssaultRadiusTiles: 8,
  /** Допуск прибытия волны к точке сбора у ворот, клетки. */
  waveBaseArriveRadiusTiles: 3,
  /** Радиус прикрытия осады остальными бойцами, клетки. */
  waveCoverRadiusTiles: 5,
} as const;

// --- HUD (спека §10.3) ---------------------------------------------------------

export const HUD = {
  topMargin: 12,
  sideMargin: 12,
  bottomMargin: 12,
  panelPadding: 10,
  panelRadius: 8,
  panelBg: 'rgba(20, 17, 12, 0.86)',
  panelBorder: 'rgba(245, 240, 225, 0.18)',
  text: '#f5f0e1',
  textMuted: 'rgba(245, 240, 225, 0.62)',
  textDisabled: 'rgba(245, 240, 225, 0.3)',
  accent: '#eab308',
  buttonWidth: 124,
  buttonHeight: 68,
  buttonGap: 8,
  buttonBg: '#2c251b',
  buttonReadyBg: '#3a3022',
  buttonDisabledBg: '#1d1913',
  buttonBorder: '#6b5b45',
  buttonDisabledBorder: 'rgba(107, 91, 69, 0.4)',
  queueSlotWidth: 64,
  queueSlotHeight: 44,
  queueSlotGap: 6,
  queueGap: 8,
  goldPanelWidth: 196,
  goldPanelHeight: 54,
  timerPanelWidth: 112,
  timerPanelHeight: 32,
  selectionPanelWidth: 224,
  soundButtonWidth: 112,
  pauseButtonWidth: 104,
  minimapWidth: 240,
  minimapHeight: 160,
  minimapPanelPadding: 3,
  selectionTitleHeightPx: 20,
  selectionLineHeightPx: 18,
  selectionHpRowPx: 20,
  surrenderButtonWidth: 96,
  topButtonHeight: 32,
  topButtonGap: 8,
  outcomePanelWidth: 360,
  outcomePanelHeight: 240,
  outcomeButtonWidth: 160,
  outcomeButtonHeight: 44,
  outcomeButtonGap: 18,
  outcomeTitleFontPx: 28,
  overlay: 'rgba(10, 8, 6, 0.68)',
  hintGap: 6,
  titleFontPx: 15,
  fontPx: 13,
  smallFontPx: 11,
  timerFontPx: 18,
  iconSizePx: 20,
  hpBarHeightPx: 8,
  progressBarHeightPx: 5,
  buttonCornerRadius: 6,
  slotCornerRadius: 5,
} as const;

// --- Туман войны (спека §9) ----------------------------------------------------

export const FOG = {
  /** Период пересчёта сетки видимости, сек (5 раз/сек). */
  updateIntervalSec: 0.2,
  /** Радиус обзора замка в клетках. */
  castleVisionTiles: 8,
  /** Радиус обзора башни в клетках. */
  towerVisionTiles: 9,
} as const;

// --- Звук (спека §13) --------------------------------------------------------

export const AUDIO = {
  /** Громкость мастера (0..1). */
  masterVolume: 0.35,
  /** Не более ~4 одновременных звуковых событий за тик/кадр. */
  maxEventsPerTick: 4,
  /** Минимальные интервалы между повторами одного звука, сек. */
  tickMinIntervalSec: 0.03,
  unitReadyMinIntervalSec: 0.12,
  archerMinIntervalSec: 0.08,
  meleeMinIntervalSec: 1 / 8,
  towerMinIntervalSec: 0.18,
  collapseMinIntervalSec: 0.15,
  alertMinIntervalSec: 10,
  /** Радиус тревоги «враг у базы игрока», клетки: совпадает с обзором замка. */
  alertRadiusTiles: FOG.castleVisionTiles,
} as const;

// --- Постройки (спека §5) -----------------------------------------------------

export interface BuildingStats {
  hp: number;
  cols: number;
  rows: number;
  /** Автоатака башни (спека §5); у замка и стены отсутствует. */
  attackRangeTiles?: number;
  dps?: number;
}

export const BUILDINGS = {
  castle: { hp: 1500, cols: 4, rows: 4 },
  tower: { hp: 250, cols: 1, rows: 1, attackRangeTiles: 6, dps: 15 },
  wall: { hp: 150, cols: 1, rows: 1 },
} as const satisfies Record<BuildingKind, BuildingStats>;

// --- Раскладка карты 120×80 (спека §4) -------------------------------------
// Все прямоугольники заданы в клетках; поворот на 180° вокруг центра карты
// переводит клетку (col, row) в (119 - col, 79 - row).

export interface Rect {
  col: number;
  row: number;
  cols: number;
  rows: number;
}

export const MAP_LAYOUT = {
  /** Река: колонки 58..61 на всю высоту. */
  river: { col: 58, cols: 4 },
  /** Мосты 4×5 клеток; пара симметрична поворотом 180° (16..20 ↔ 59..63). */
  bridges: [
    { col: 58, row: 16, cols: 4, rows: 5 },
    { col: 58, row: 59, cols: 4, rows: 5 },
  ],
  /** Леса: 6 пар симметричных прямоугольников (левая половина + зеркало). */
  forests: [
    { col: 20, row: 12, cols: 8, rows: 6 },
    { col: 34, row: 32, cols: 7, rows: 7 },
    { col: 14, row: 42, cols: 6, rows: 8 },
    { col: 44, row: 54, cols: 6, rows: 5 },
    { col: 26, row: 62, cols: 7, rows: 6 },
    { col: 46, row: 6, cols: 7, rows: 6 },
    { col: 92, row: 62, cols: 8, rows: 6 },
    { col: 79, row: 41, cols: 7, rows: 7 },
    { col: 100, row: 30, cols: 6, rows: 8 },
    { col: 70, row: 21, cols: 6, rows: 5 },
    { col: 87, row: 12, cols: 7, rows: 6 },
    { col: 67, row: 68, cols: 7, rows: 6 },
  ],
  /** Золотые жилы: 3 пары, симметричные 180°, все в центральной полосе x=40..79. */
  veins: [
    { col: 40, row: 24 },
    { col: 56, row: 16 },
    { col: 46, row: 44 },
    { col: 79, row: 55 },
    { col: 63, row: 63 },
    { col: 73, row: 35 },
  ],
  /**
   * Базы: внешний контур 6×6, внутри замок 4×4, проход 2×1 в стене
   * со стороны центра (верхняя стена у игрока, нижняя у AI) и 2 башни
   * в ближайших к центру углах периметра; остальные клетки периметра — стены.
   */
  bases: {
    player: {
      outer: { col: 8, row: 64, cols: 6, rows: 6 },
      castle: { col: 9, row: 65, cols: 4, rows: 4 },
      gate: { col: 10, row: 64, cols: 2, rows: 1 },
      towers: [
        { col: 8, row: 64 },
        { col: 13, row: 64 },
      ],
    },
    ai: {
      outer: { col: 106, row: 10, cols: 6, rows: 6 },
      castle: { col: 107, row: 11, cols: 4, rows: 4 },
      gate: { col: 108, row: 15, cols: 2, rows: 1 },
      towers: [
        { col: 106, row: 15 },
        { col: 111, row: 15 },
      ],
    },
  },
} as const;

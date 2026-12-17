// Единый источник чисел карты, камеры, раскладки и визуальных констант.
// Балансовые числа юнитов/экономики добавляются на следующих этапах
// (спека .claude/siege-rts.md, §4, §10.1).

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
  /** Пикселей в строке для WheelEvent.deltaMode === DOM_DELTA_LINE (Firefox). */
  wheelLinePx: 16,
  keyZoomStepsPerSec: 8,
  panSpeedPxPerSec: 700,
  edgePanMarginPx: 16,
  edgePanSpeedPxPerSec: 600,
} as const;

export const RENDER = {
  borderWidth: 4,
  hintMargin: 16,
  hintFontPx: 14,
} as const;

export const COLORS = {
  outside: '#14110c',
  border: '#0b0906',
  grid: 'rgba(0, 0, 0, 0.12)',
  hint: 'rgba(255, 255, 255, 0.85)',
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

// --- Раскладка карты 120×80 (спека §4) -------------------------------------
// Все прямоугольники заданы в клетках; поворот на 180° вокруг центра карты
// переводит клетку (col, row) в (119 - col, 79 - row).

export interface Rect {
  col: number;
  row: number;
  cols: number;
  rows: number;
}

export interface TilePoint {
  col: number;
  row: number;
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
   * Базы: внешний контур стен 6×6, внутри замок 4×4 и проход 2×1 в стене
   * со стороны центра карты (верхняя стена у игрока, нижняя у AI).
   */
  bases: {
    player: {
      outer: { col: 8, row: 64, cols: 6, rows: 6 },
      castle: { col: 9, row: 65, cols: 4, rows: 4 },
      gate: { col: 10, row: 64, cols: 2, rows: 1 },
    },
    ai: {
      outer: { col: 106, row: 10, cols: 6, rows: 6 },
      castle: { col: 107, row: 11, cols: 4, rows: 4 },
      gate: { col: 108, row: 15, cols: 2, rows: 1 },
    },
  },
} as const;

// Раскладка местности для глаз (спека `roblox-grafika.md` §5): оттенки земли, лес, цветы, камни,
// край карты. Чистый детерминированный расчёт — у обоих игроков мир одинаковый. На правила игры
// не влияет: проходимость и клетки по-прежнему задают только `src/game/`.

import { floor, hypot, max, min } from 'platform';
import { MAP_LAYOUT, WORLD, type Rect, type TilePoint } from 'game/constants';
import { MAP_STUDS, VIEW } from './cameraMath';
import type { SceneryModel } from './models';

const S = VIEW.studsPerTile;

/** Вид земли в клетке. */
export const GROUND = {
  grass: 0,
  grassLight: 1,
  grassDark: 2,
  forest: 3,
  path: 4,
  sand: 5,
  river: 6,
} as const;

export const SCENERY = {
  /** Сколько клеток земли строится за краем карты: дальше камера не видит. */
  marginTiles: 92,
  /** Половина ширины тропы, клетки. */
  pathHalfWidth: 1.1,
  /** Холмы за краем: сколько клеток от края ровно и какой высоты они бывают, стады. */
  flatRimTiles: 3,
  hillMaxStuds: 13,
  /**
   * Выше этой доли расстояния до края предметы за картой не поднимаются: иначе у ближнего к
   * камере края они закрыли бы клетки поля (наклон камеры 55° даёт предел 1,43).
   */
  edgeHeightPerStud: 0.8,
  /** Верхушка дерева: выше начинает прятать юнитов за лесом. */
  treeMaxStuds: 6,
} as const;

/** Предмет на карте: место в стадах, поворот в радианах, масштаб модели. */
export interface Prop {
  model: SceneryModel;
  /** Клетка, вместе с которой предмет прячется под туманом и под постройкой; за картой — −1. */
  col: number;
  row: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  /** Множитель высоты поверх масштаба. */
  stretch: number;
}

// --- Повторяемый «случай» ---------------------------------------------------------------------

const PRIME = 1000003;
/** Сдвиг координат: за краем карты они отрицательные, а `%` в Luau и JS там расходится. */
const OFFSET = 1000;
const TAU = 6.2832;

/** Число 0…1 по клетке и номеру вопроса `salt`. */
export function chance(col: number, row: number, salt: number): number {
  let h = ((col + OFFSET) * 374761 + (row + OFFSET) * 668265 + salt * 91193) % PRIME;
  h = (h * h + 12345) % PRIME;
  h = (h * 48271 + salt) % PRIME;
  return h / PRIME;
}

function between(col: number, row: number, salt: number, low: number, high: number): number {
  return low + chance(col, row, salt) * (high - low);
}

/** Плавный шум 0…1 с пятнами размером `size` клеток. */
export function smoothNoise(col: number, row: number, size: number, salt: number): number {
  const x = col / size;
  const y = row / size;
  const x0 = floor(x);
  const y0 = floor(y);
  const ease = (t: number) => t * t * (3 - 2 * t);
  const fx = ease(x - x0);
  const fy = ease(y - y0);
  const top = chance(x0, y0, salt) * (1 - fx) + chance(x0 + 1, y0, salt) * fx;
  const bottom = chance(x0, y0 + 1, salt) * (1 - fx) + chance(x0 + 1, y0 + 1, salt) * fx;
  return top * (1 - fy) + bottom * fy;
}

// --- Земля ------------------------------------------------------------------------------------

function inRect(rect: Rect, col: number, row: number, margin: number): boolean {
  return (
    col >= rect.col - margin &&
    col < rect.col + rect.cols + margin &&
    row >= rect.row - margin &&
    row < rect.row + rect.rows + margin
  );
}

export function isInsideMap(col: number, row: number): boolean {
  return col >= 0 && row >= 0 && col < WORLD.cols && row < WORLD.rows;
}

/** Река продолжается и за краем карты. */
export function isRiverCol(col: number, margin = 0): boolean {
  const river = MAP_LAYOUT.river;
  return col >= river.col - margin && col < river.col + river.cols + margin;
}

export function isForest(col: number, row: number, margin = 0): boolean {
  return MAP_LAYOUT.forests.some((forest) => inRect(forest, col, row, margin));
}

function isBridge(col: number, row: number, margin = 0): boolean {
  return MAP_LAYOUT.bridges.some((bridge) => inRect(bridge, col, row, margin));
}

function isBase(col: number, row: number, margin: number): boolean {
  return (
    inRect(MAP_LAYOUT.bases.player.outer, col, row, margin) || inRect(MAP_LAYOUT.bases.ai.outer, col, row, margin)
  );
}

function isGate(col: number, row: number): boolean {
  return inRect(MAP_LAYOUT.bases.player.gate, col, row, 0) || inRect(MAP_LAYOUT.bases.ai.gate, col, row, 0);
}

function nearVein(col: number, row: number, margin: number): boolean {
  return MAP_LAYOUT.veins.some(
    (vein) =>
      col >= vein.col - margin && col <= vein.col + margin && row >= vein.row - margin && row <= vein.row + margin,
  );
}

/**
 * Тропы нижнего игрока: от ворот к обоим мостам, точки в клетках. Тропы соперника — те же,
 * повёрнутые на 180°, как и вся карта.
 */
const TRAILS: readonly TilePoint[][] = [
  [
    { col: 11, row: 63 },
    { col: 13, row: 59 },
    { col: 22, row: 57 },
    { col: 33, row: 60 },
    { col: 43, row: 61.5 },
    { col: 59, row: 61.5 },
  ],
  [
    { col: 13, row: 59 },
    { col: 9, row: 49 },
    { col: 12, row: 37 },
    { col: 24, row: 27 },
    { col: 36, row: 21 },
    { col: 47, row: 18.5 },
    { col: 59, row: 18.5 },
  ],
];

function distanceToSegment(x: number, y: number, a: TilePoint, b: TilePoint): number {
  const dx = b.col - a.col;
  const dy = b.row - a.row;
  const t = max(0, min(1, ((x - a.col) * dx + (y - a.row) * dy) / (dx * dx + dy * dy)));
  return hypot(x - a.col - dx * t, y - a.row - dy * t);
}

export function isTrail(col: number, row: number): boolean {
  // Край тропы неровный: ширина чуть гуляет вдоль пути.
  const width = SCENERY.pathHalfWidth + (smoothNoise(col, row, 3, 5) - 0.5) * 0.8;
  for (const flipped of [false, true]) {
    const x = flipped ? WORLD.cols - (col + 0.5) : col + 0.5;
    const y = flipped ? WORLD.rows - (row + 0.5) : row + 0.5;
    for (const trail of TRAILS) {
      let previous: TilePoint | undefined = undefined;
      for (const point of trail) {
        if (previous !== undefined && distanceToSegment(x, y, previous, point) < width) return true;
        previous = point;
      }
    }
  }
  return false;
}

/** Вид земли; координаты могут быть и за краем карты. */
export function groundAt(col: number, row: number): number {
  if (isRiverCol(col)) return GROUND.river;
  if (isInsideMap(col, row)) {
    if (isForest(col, row)) return GROUND.forest;
    // Утоптано внутри стен, в воротах, на тропах и вокруг жил — их видно издалека.
    if (isBase(col, row, -1) || isGate(col, row) || isTrail(col, row) || nearVein(col, row, 1)) return GROUND.path;
  }
  if (isRiverCol(col, 1)) return GROUND.sand;
  if (isRiverCol(col, 2) && smoothNoise(col, row, 4, 9) > 0.55) return GROUND.sand;
  const tone = smoothNoise(col, row, 9, 7) * 0.65 + smoothNoise(col, row, 4, 8) * 0.35;
  if (tone > 0.6) return GROUND.grassLight;
  if (tone < 0.4) return GROUND.grassDark;
  return GROUND.grass;
}

/** Расстояние в клетках от клетки за краем до карты; внутри карты — 0. */
export function tilesOutside(col: number, row: number): number {
  const dx = max(0, max(-col, col - WORLD.cols + 1));
  const dy = max(0, max(-row, row - WORLD.rows + 1));
  return hypot(dx, dy);
}

/** Высота земли, стады: карта плоская (0), за краем — холмы, у реки они сходят к берегу. */
export function groundHeight(col: number, row: number): number {
  const river = MAP_LAYOUT.river;
  const toRiver = max(river.col - col, col - (river.col + river.cols - 1));
  const free = min(tilesOutside(col, row) - SCENERY.flatRimTiles, (toRiver - 2) * 1.5);
  if (free <= 0) return 0;
  const hill = smoothNoise(col, row, 11, 21) * 0.7 + smoothNoise(col, row, 5, 22) * 0.3;
  return hill * min(SCENERY.hillMaxStuds, free * S * 0.35);
}

// --- Предметы ---------------------------------------------------------------------------------

function propAt(model: SceneryModel, col: number, row: number, spread: number, scale: number, stretch = 1): Prop {
  return {
    model,
    col,
    row,
    x: (col + 0.5 + between(col, row, 31, -spread, spread)) * S,
    y: 0,
    z: (row + 0.5 + between(col, row, 32, -spread, spread)) * S,
    yaw: between(col, row, 33, 0, TAU),
    scale,
    stretch,
  };
}

/** Дерево рощи: породы растут группами, а не вперемешку. */
function treeModel(col: number, row: number): SceneryModel {
  const grove = smoothNoise(col, row, 7, 41) + between(col, row, 42, -0.12, 0.12);
  if (grove < 0.42) return 'treeFir';
  if (grove < 0.58) return 'treeOval';
  return 'treeRound';
}

function tree(col: number, row: number, scale: number): Prop {
  const model = treeModel(col, row);
  return propAt(model, col, row, 0.28, scale, model === 'treeRound' ? 1.15 : 1);
}

export function forestProps(): Prop[] {
  const props: Prop[] = [];
  for (const forest of MAP_LAYOUT.forests) {
    for (let row = forest.row; row < forest.row + forest.rows; row++) {
      for (let col = forest.col; col < forest.col + forest.cols; col++) {
        const pick = chance(col, row, 43);
        if (pick < 0.07) props.push(propAt('saplingsFir', col, row, 0.1, 2.1));
        else if (pick < 0.12) props.push(propAt('saplingsOval', col, row, 0.1, 2.1));
        else props.push(tree(col, row, between(col, row, 44, 3.9, 4.9)));
      }
    }
  }
  return props;
}

/** Можно ли украсить клетку: не река, не тропа, не база и не жила. */
function isMeadow(col: number, row: number): boolean {
  if (isRiverCol(col, 1) || isBridge(col, row, 1) || isForest(col, row)) return false;
  return !isBase(col, row, 1) && !nearVein(col, row, 1) && groundAt(col, row) !== GROUND.path;
}

function meadowProp(col: number, row: number): Prop | undefined {
  const pick = chance(col, row, 51);
  // Кусты жмутся к лесу: посреди поля их принимали бы за преграду.
  if (isForest(col, row, 1) && pick < 0.3) return propAt('bush', col, row, 0.2, between(col, row, 52, 3.2, 4.6));
  const bloom = smoothNoise(col, row, 6, 53);
  if (bloom > 0.64 && pick < 0.34) {
    const color = smoothNoise(col, row, 13, 54);
    const model: SceneryModel = color < 0.42 ? 'flowersWhite' : color < 0.58 ? 'flowersGold' : 'flowersRed';
    return propAt(model, col, row, 0.25, between(col, row, 55, 3.6, 5));
  }
  if (pick < 0.4 || pick > 0.49) return undefined;
  if (pick < 0.46) return propAt('tuft', col, row, 0.35, between(col, row, 56, 3.6, 5.6));
  if (pick < 0.472) return propAt('rockFlat', col, row, 0.3, between(col, row, 57, 4, 7));
  if (pick < 0.484) return propAt('rock', col, row, 0.3, between(col, row, 58, 3.2, 6));
  return propAt('rockPile', col, row, 0.25, between(col, row, 59, 3.4, 5));
}

/** Поверхность воды, стады. */
export const WATER_LEVEL = -1;

function riverProp(col: number, row: number): Prop | undefined {
  if (isInsideMap(col, row) && isBridge(col, row, 1)) return undefined;
  const pick = chance(col, row, 61);
  const calm = smoothNoise(col, row, 5, 62);
  if (calm < 0.5) return undefined;
  const river = MAP_LAYOUT.river;
  let prop: Prop | undefined = undefined;
  if ((col === river.col || col === river.col + river.cols - 1) && pick < 0.2) {
    prop = propAt('waterPlant', col, row, 0.2, between(col, row, 63, 7, 11));
  } else if (pick > 0.8) {
    prop = propAt(pick > 0.9 ? 'lilyBig' : 'lily', col, row, 0.3, between(col, row, 64, 7, 10));
  }
  if (prop !== undefined) prop.y = WATER_LEVEL;
  return prop;
}

/** Цветы, трава, камни, кувшинки — всё, что лежит в пределах карты вне леса. */
export function groundProps(): Prop[] {
  const props: Prop[] = [];
  for (let row = 0; row < WORLD.rows; row++) {
    for (let col = 0; col < WORLD.cols; col++) {
      let prop: Prop | undefined = undefined;
      if (isRiverCol(col)) prop = riverProp(col, row);
      else if (isMeadow(col, row)) prop = meadowProp(col, row);
      if (prop !== undefined) props.push(prop);
    }
  }
  return props;
}

/** Кольца холмов и гор вокруг карты: отступ от края, шаг и масштаб в стадах. */
const RINGS = [
  { offset: 46, step: 34, scale: 13, mountains: 0.25 },
  { offset: 92, step: 46, scale: 21, mountains: 0.6 },
  { offset: 160, step: 66, scale: 32, mountains: 0.85 },
  { offset: 250, step: 96, scale: 46, mountains: 1 },
] as const;

function toTile(studs: number): number {
  return floor(studs / S);
}

function pushEdge(props: Prop[], model: SceneryModel, x: number, z: number, scale: number, stretch: number): void {
  const col = toTile(x);
  const row = toTile(z);
  props.push({
    model,
    col: -1,
    row: -1,
    x,
    y: groundHeight(col, row) - 0.3,
    z,
    yaw: between(col, row, 71, 0, TAU),
    scale,
    stretch,
  });
}

/** Лес, холмы и горы за краем карты. */
export function edgeProps(): Prop[] {
  const props: Prop[] = [];
  // Перелески ближнего пояса: чем дальше от поля, тем гуще.
  const belt = 26;
  for (let row = -belt; row < WORLD.rows + belt; row += 2) {
    for (let col = -belt; col < WORLD.cols + belt; col += 2) {
      const away = tilesOutside(col, row);
      if (away < 4 || away > belt || isRiverCol(col, 4)) continue;
      const dense = smoothNoise(col, row, 8, 72);
      if (dense < 0.52 || chance(col, row, 73) > 0.5) continue;
      const scale = min(5.4, (away * S * SCENERY.edgeHeightPerStud) / 2.6);
      const model: SceneryModel = dense > 0.6 ? 'saplingsFir' : treeModel(col, row);
      // Разброс внутри шага: иначе одиночные деревья выстраиваются в ровный ряд.
      const x = (col + 0.5 + between(col, row, 77, -0.8, 0.8)) * S;
      const z = (row + 0.5 + between(col, row, 78, -0.8, 0.8)) * S;
      pushEdge(props, model, x, z, scale, 1);
    }
  }
  const river = MAP_LAYOUT.river;
  const riverX = (river.col + river.cols / 2) * S;
  for (const ring of RINGS) {
    const place = (x: number, z: number) => {
      const col = toTile(x);
      const row = toTile(z);
      const scale = ring.scale * between(col, row, 74, 0.85, 1.15);
      // Склон не должен наезжать на русло.
      if (x + scale > riverX - 14 && x - scale < riverX + 14) return;
      const model: SceneryModel = chance(col, row, 75) < ring.mountains ? 'mountain' : 'hills';
      pushEdge(props, model, x, z, scale, between(col, row, 76, 0.7, 0.95));
    };
    for (let x = -ring.offset; x <= MAP_STUDS.width + ring.offset; x += ring.step) {
      place(x, -ring.offset);
      place(x + ring.step / 2, MAP_STUDS.depth + ring.offset);
    }
    for (let z = ring.step - ring.offset; z < MAP_STUDS.depth + ring.offset; z += ring.step) {
      place(-ring.offset, z);
      place(MAP_STUDS.width + ring.offset, z);
    }
  }
  return props;
}

import { BUILDINGS, FX, SPRITES } from '../../game/constants';
import type { BuildingKind } from '../../game/types';
import { P, TAU, beginSprite, box, circle, dot, limb, oval, paint, poly, type TeamPalette } from './primitives';

/**
 * Векторные спрайты построек (спека `.claude/grafika-i-animatsii.md` §4.2).
 * Начало координат — левый верхний угол контура клеток (footprint) в дизайн-пикселях
 * (клетка = SPRITES.designTilePx). Здание «стоит» на контуре и поднимается над ним
 * на `rise` — эта часть перекрывает то, что позади. Только рисование в ctx.
 */

const T = SPRITES.designTilePx;

/**
 * На сколько дизайн-пикселей спрайт поднимается над верхом контура клеток — вместе
 * с флагами, трубой и обводкой: по этому числу отводится ячейка атласа, выше рисовать нельзя.
 */
export const BUILDING_RISE: Record<BuildingKind, number> = {
  castle: 21,
  tower: 41,
  wall: 10,
  barracks: 34,
  stable: 23,
  workshop: 30,
  mine: 16,
};

/** До какой высоты над контуром сжимается замок (без флага), дизайн-px. */
const CASTLE_BODY_RISE = 12;

/** Подъём замка в координатах его рисунка (до вертикального сжатия). */
const CASTLE_DRAWN_RISE = 46;

export const BUILDING_KINDS: readonly BuildingKind[] = [
  'castle',
  'tower',
  'wall',
  'barracks',
  'stable',
  'workshop',
  'mine',
];

export function buildingDesignWidth(kind: BuildingKind): number {
  return BUILDINGS[kind].cols * T;
}

export function buildingDesignHeight(kind: BuildingKind): number {
  return BUILDINGS[kind].rows * T;
}

// --- Детали -------------------------------------------------------------------

/** Короткие штрихи кладки внутри прямоугольника (детерминированный узор). */
function bricks(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.save();
  ctx.beginPath();
  const rowH = 6;
  let row = 0;
  for (let yy = y + rowH; yy < y + h - 1; yy += rowH) {
    const shift = row % 2 === 0 ? 3 : 9;
    for (let xx = x + shift; xx < x + w - 5; xx += 13) {
      ctx.moveTo(xx, yy);
      ctx.lineTo(xx + 5, yy);
    }
    row++;
  }
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = P.mortar;
  ctx.globalAlpha = 0.55;
  ctx.stroke();
  ctx.restore();
}

/** Зубцы по верхней кромке стены. */
function merlons(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  count: number,
  size: number,
  fill: string,
): void {
  const gap = (w - count * size) / (count - 1);
  for (let i = 0; i < count; i++) box(ctx, x + i * (size + gap), y - size, size, size + 1, 0.8, fill);
}

/** Двускатная/шатровая крыша цвета команды с тёмным правым скатом и рядами черепицы. */
function roof(ctx: CanvasRenderingContext2D, points: readonly number[], team: TeamPalette, shadeFromX: number): void {
  poly(ctx, points, team.main);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
  ctx.clip();
  let minY = points[1];
  let maxY = points[1];
  let maxX = points[0];
  for (let i = 2; i < points.length; i += 2) {
    minY = Math.min(minY, points[i + 1]);
    maxY = Math.max(maxY, points[i + 1]);
    maxX = Math.max(maxX, points[i]);
  }
  ctx.fillStyle = team.dark;
  ctx.globalAlpha = 0.45;
  ctx.fillRect(shadeFromX, minY, maxX - shadeFromX + 1, maxY - minY);
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  for (let y = minY + 6; y < maxY; y += 6) {
    ctx.moveTo(points[0] - 40, y);
    ctx.lineTo(maxX + 40, y);
  }
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = team.dark;
  ctx.stroke();
  ctx.restore();
}

/** Древко флага. Полотнище в атлас не печётся: его рисует `drawBuildingFlag` каждый кадр. */
function flag(ctx: CanvasRenderingContext2D, x: number, baseY: number, height: number): void {
  limb(ctx, x, baseY, x, baseY - height, 1.2, P.woodDark);
}

const CASTLE_SQUASH = (4 * T + CASTLE_BODY_RISE) / (4 * T + CASTLE_DRAWN_RISE);

/**
 * Верх древка флага в координатах спрайта (дизайн-px от левого верхнего угла контура)
 * или undefined, если у постройки флага нет. У замка учтено вертикальное сжатие рисунка.
 */
export const BUILDING_FLAG: Record<BuildingKind, { readonly x: number; readonly y: number } | undefined> = {
  castle: { x: 64, y: 4 * T - (4 * T + 54) * CASTLE_SQUASH },
  tower: { x: 16, y: -38 },
  wall: undefined,
  barracks: { x: 2 * T - 7, y: -31 },
  stable: undefined,
  workshop: undefined,
  mine: { x: 12.4, y: -12.6 },
};

/** Жерло трубы мастерской и золото в вагонетке шахты — точки живых эффектов (дизайн-px). */
export const WORKSHOP_CHIMNEY = { x: 50, y: -28 } as const;
export const MINE_GOLD = { x: 17, y: 20 } as const;

/**
 * Полотнище флага, колышущееся на ветру: `wave` — фаза волны в радианах.
 * Начало координат — как у спрайта постройки.
 */
export function drawBuildingFlag(
  ctx: CanvasRenderingContext2D,
  kind: BuildingKind,
  team: TeamPalette,
  wave: number,
): void {
  const anchor = BUILDING_FLAG[kind];
  if (!anchor) return;
  const length = FX.flagLengthPx;
  const height = FX.flagHeightPx;
  const amp = FX.flagWavePx;
  const x = anchor.x;
  const y = anchor.y;
  // Волна нарастает от древка к свободному краю.
  const mid = Math.sin(wave) * amp * 0.5;
  const tip = Math.sin(wave - 1.1) * amp;
  beginSprite(ctx);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + length * 0.5, y + mid, x + length, y + height * 0.5 + tip);
  ctx.quadraticCurveTo(x + length * 0.5, y + height * 0.75 + mid, x, y + height);
  ctx.closePath();
  paint(ctx, team.light);
}

function archDoor(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string): void {
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + w / 2);
  ctx.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  paint(ctx, fill);
}

function planks(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, step: number): void {
  ctx.save();
  ctx.beginPath();
  for (let xx = x + step; xx < x + w - 1; xx += step) {
    ctx.moveTo(xx, y + 1);
    ctx.lineTo(xx, y + h - 1);
  }
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = P.woodDark;
  ctx.globalAlpha = 0.6;
  ctx.stroke();
  ctx.restore();
}

// --- Постройки ----------------------------------------------------------------

function drawWall(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  // Лицевая грань и верхняя площадка; соседние клетки стыкуются в сплошную стену.
  box(ctx, 0.6, 11, T - 1.2, T - 11.6, 1.2, P.stone);
  bricks(ctx, 0.6, 11, T - 1.2, T - 11.6);
  box(ctx, 0.6, -9, T - 1.2, 20.6, 1.6, P.stoneLight);
  ctx.beginPath();
  ctx.rect(0.6, 9, T - 1.2, 2.4);
  paint(ctx, team.main);
  box(ctx, 3, -6.4, 7, 5, 0.8, P.stoneShade);
  box(ctx, T - 10, -6.4, 7, 5, 0.8, P.stoneShade);
}

function drawTower(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  box(ctx, 5, -2, 22, T + 1.4, 2, P.stone);
  bricks(ctx, 5, -2, 22, T);
  ctx.save();
  ctx.fillStyle = P.stoneShade;
  ctx.globalAlpha = 0.45;
  ctx.fillRect(20.6, -1.4, 5.8, T + 0.4);
  ctx.restore();
  box(ctx, 14.4, 7, 3.2, 9.6, 1.4, P.opening);
  box(ctx, 2.4, -10, 27.2, 9.4, 1.4, P.stoneLight);
  merlons(ctx, 2.4, -10, 27.2, 4, 5, P.stoneLight);
  roof(ctx, [6.4, -13.6, 16, -30, 25.6, -13.6], team, 16);
  flag(ctx, 16, -29, 9);
}

function drawCastle(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  const w = 4 * T;
  const h = 4 * T;
  // Замок нарисован с подъёмом CASTLE_DRAWN_RISE и сжат по вертикали до CASTLE_BODY_RISE:
  // иначе донжон закрывал бы проход в стене за замком, где появляются нанятые юниты.
  ctx.translate(0, h);
  ctx.scale(1, (h + CASTLE_BODY_RISE) / (h + CASTLE_DRAWN_RISE));
  ctx.translate(0, -h);
  // Двор (верхняя площадка стен) и лицевая куртина.
  box(ctx, 8, 4, w - 16, 52, 2, P.stoneLight);
  box(ctx, 8, 52, w - 16, h - 54, 2, P.stone);
  bricks(ctx, 8, 52, w - 16, h - 54);
  merlons(ctx, 30, 52, w - 60, 7, 7, P.stoneLight);

  // Донжон с шатровой крышей и флагом.
  box(ctx, 40, -10, 48, 70, 2, P.stone);
  bricks(ctx, 40, -10, 48, 70);
  ctx.save();
  ctx.fillStyle = P.stoneShade;
  ctx.globalAlpha = 0.4;
  ctx.fillRect(74, -9, 13.4, 68);
  ctx.restore();
  box(ctx, 36, -16, 56, 9, 1.4, P.stoneLight);
  merlons(ctx, 36, -16, 56, 6, 6, P.stoneLight);
  roof(ctx, [42, -20, 64, -44, 86, -20], team, 64);
  flag(ctx, 64, -42, 12);
  box(ctx, 51, 8, 5, 12, 2, P.opening);
  box(ctx, 72, 8, 5, 12, 2, P.opening);
  box(ctx, 61.5, 28, 5, 12, 2, P.opening);

  // Угловые башни.
  for (const tx of [0, w - 28]) {
    box(ctx, tx + 2, 22, 24, h - 24, 2, P.stone);
    bricks(ctx, tx + 2, 22, 24, h - 24);
    ctx.save();
    ctx.fillStyle = P.stoneShade;
    ctx.globalAlpha = 0.4;
    ctx.fillRect(tx + 19, 23, 6.4, h - 26);
    ctx.restore();
    box(ctx, tx, 14, 28, 10, 1.4, P.stoneLight);
    merlons(ctx, tx, 14, 28, 4, 5.4, P.stoneLight);
    roof(ctx, [tx + 3, 9, tx + 14, -12, tx + 25, 9], team, tx + 14);
    box(ctx, tx + 12, 44, 4, 11, 1.6, P.opening);
    box(ctx, tx + 12, 84, 4, 11, 1.6, P.opening);
  }

  // Ворота с решёткой и знамёна по сторонам.
  archDoor(ctx, 50, 82, 28, h - 84, P.door);
  ctx.save();
  ctx.beginPath();
  for (let x = 55.6; x < 78; x += 5.6) {
    ctx.moveTo(x, 86);
    ctx.lineTo(x, h - 2.6);
  }
  ctx.moveTo(51, 104);
  ctx.lineTo(77, 104);
  ctx.lineWidth = 1;
  ctx.strokeStyle = P.doorDark;
  ctx.stroke();
  ctx.restore();
  for (const bx of [34, 84]) {
    poly(ctx, [bx, 68, bx + 10, 68, bx + 10, 92, bx + 5, 87, bx, 92], team.main);
    dot(ctx, bx + 5, 76, 2.2, team.light);
  }
}

function drawBarracks(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  const w = 2 * T;
  const h = 2 * T;
  box(ctx, 4, 12, w - 8, h - 14, 2, P.stone);
  bricks(ctx, 4, 12, w - 8, h - 14);
  roof(ctx, [0, 16, 9, -20, w - 9, -20, w, 16], team, w / 2);
  box(ctx, 6.4, -23, w - 12.8, 4.4, 1.6, team.dark);
  // Дверь, скрещённые мечи над ней и щиты по сторонам.
  archDoor(ctx, 24, 32, 16, h - 34, P.door);
  dot(ctx, 36.4, 48, 1.1, P.strawDark);
  limb(ctx, 25, 29, 39, 19, 1.5, P.steel);
  limb(ctx, 39, 29, 25, 19, 1.5, P.steel);
  for (const sx of [13.6, w - 13.6]) {
    circle(ctx, sx, 38, 6, team.main);
    circle(ctx, sx, 38, 3.4, team.light);
    dot(ctx, sx, 38, 1.2, P.steel);
  }
  flag(ctx, w - 7, -18, 13);
}

function drawStable(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  const w = 2 * T;
  const h = 2 * T;
  box(ctx, 4, 14, w - 8, h - 16, 1.6, P.wood);
  planks(ctx, 4, 14, w - 8, h - 16, 6.5);
  // Фронтон амбара.
  roof(ctx, [0, 17, w / 2, -20, w, 17], team, w / 2);
  limb(ctx, 0.8, 16.6, w / 2, -19.4, 1.8, team.dark);
  limb(ctx, w - 0.8, 16.6, w / 2, -19.4, 1.8, team.dark);
  circle(ctx, w / 2, 3, 4.6, P.opening);
  // Ворота стойла с конём и подкова над ними.
  box(ctx, 19, 28, 26, h - 30, 1.6, P.opening);
  oval(ctx, 30, 43, 5.4, 4, P.horse, -0.5);
  poly(ctx, [26.4, 46, 34, 47, 36, 61.4, 24, 61.4], P.horse);
  dot(ctx, 28.4, 41.6, 0.9, P.eye);
  poly(ctx, [31.6, 39.4, 33.4, 35.6, 34.6, 40], P.horse);
  box(ctx, 19, 49, 26, 3, 0.8, P.woodDark);
  ctx.save();
  ctx.beginPath();
  ctx.arc(w / 2, 22.6, 3.6, Math.PI * 0.2, Math.PI * 0.8, true);
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = P.steel;
  ctx.stroke();
  ctx.restore();
  // Тюк сена.
  box(ctx, 47.6, 49, 12, 12.4, 2, P.hay);
  limb(ctx, 47.6, 55, 59.6, 55, 0.8, P.strawDark);
}

function drawWorkshop(ctx: CanvasRenderingContext2D, team: TeamPalette): void {
  const w = 2 * T;
  const h = 2 * T;
  // Труба позади крыши.
  box(ctx, 45, -26, 10, 20, 1.2, P.stoneShade);
  box(ctx, 43.6, -28, 12.8, 4.4, 1.2, P.stone);
  // Фахверк: штукатурка с деревянными балками.
  box(ctx, 4, 12, w - 8, h - 14, 1.6, P.plaster);
  limb(ctx, 5, 36, w - 5, 36, 1.8, P.woodDark);
  limb(ctx, 22, 13, 22, h - 3, 1.8, P.woodDark);
  limb(ctx, 42, 13, 42, h - 3, 1.8, P.woodDark);
  limb(ctx, 6, 14, 21, 35, 1.4, P.woodDark);
  roof(ctx, [0, 15, 7, -14, w - 7, -14, w, 15], team, w / 2);
  box(ctx, 5, -17, w - 10, 4.2, 1.6, team.dark);
  // Шестерня-вывеска.
  ctx.save();
  ctx.translate(13, 49);
  for (let i = 0; i < 8; i++) {
    ctx.rotate(TAU / 8);
    box(ctx, -1.6, -8.4, 3.2, 4, 0.6, P.steelDark);
  }
  ctx.restore();
  circle(ctx, 13, 49, 5.8, P.steelDark);
  circle(ctx, 13, 49, 2.2, P.opening);
  // Ворота мастерской и колесо у стены.
  box(ctx, 25, 40, 14, h - 42, 1.4, P.door);
  planks(ctx, 25, 40, 14, h - 42, 4.6);
  circle(ctx, 51, 54, 6.6, P.woodDark);
  circle(ctx, 51, 54, 4.8, P.wood);
  limb(ctx, 46.4, 54, 55.6, 54, 0.8, P.woodDark);
  limb(ctx, 51, 49.4, 51, 58.6, 0.8, P.woodDark);
  dot(ctx, 51, 54, 1.3, P.steelDark);
}

function drawMine(ctx: CanvasRenderingContext2D): void {
  // Скальный холм с входом в штольню.
  poly(ctx, [0.8, T - 1, 3, 9, 10, -4, 19, -10, 27, -2, T - 0.8, 12, T - 0.8, T - 1], P.rock);
  poly(ctx, [19, -10, 27, -2, T - 0.8, 12, T - 0.8, T - 1, 23, T - 1, 24, 8], P.rockDark);
  box(ctx, 8.6, 10, 14.8, T - 11, 1.2, P.opening);
  limb(ctx, 8.6, T - 1.6, 8.6, 9.6, 2.2, P.wood);
  limb(ctx, 23.4, T - 1.6, 23.4, 9.6, 2.2, P.wood);
  limb(ctx, 6.6, 9, 25.4, 9, 2.4, P.woodDark);
  // Вагонетка с золотом.
  box(ctx, 11, 21.6, 10, 6.4, 1, P.woodDark);
  dot(ctx, 13.4, 21, 1.9, P.gold);
  dot(ctx, 17, 20.4, 2.2, P.gold);
  dot(ctx, 19.6, 21.4, 1.5, P.gold);
  dot(ctx, 13, 29.4, 1.6, P.boot);
  dot(ctx, 19, 29.4, 1.6, P.boot);
  dot(ctx, 5, 4.6, 1.3, P.gold);
  dot(ctx, 27.4, 17, 1.2, P.gold);
  flag(ctx, 12.4, -3.6, 9);
}

/**
 * Рисует готовую постройку. Перед вызовом ctx сдвинут в левый верхний угол
 * контура клеток и масштабирован.
 */
export function drawBuildingSprite(ctx: CanvasRenderingContext2D, kind: BuildingKind, team: TeamPalette): void {
  ctx.save();
  beginSprite(ctx);
  switch (kind) {
    case 'castle':
      drawCastle(ctx, team);
      break;
    case 'tower':
      drawTower(ctx, team);
      break;
    case 'wall':
      drawWall(ctx, team);
      break;
    case 'barracks':
      drawBarracks(ctx, team);
      break;
    case 'stable':
      drawStable(ctx, team);
      break;
    case 'workshop':
      drawWorkshop(ctx, team);
      break;
    case 'mine':
      drawMine(ctx);
      break;
  }
  ctx.restore();
}

/** Стройплощадка: утоптанная земля по контуру и строительные леса во весь рост здания. */
export function drawScaffoldSprite(ctx: CanvasRenderingContext2D, kind: BuildingKind): void {
  const w = buildingDesignWidth(kind);
  const h = buildingDesignHeight(kind);
  const top = -BUILDING_RISE[kind] + 3;
  ctx.save();
  beginSprite(ctx);
  box(ctx, 1.5, h * 0.55, w - 3, h * 0.45 - 1.5, 3, P.dirt);
  const posts = Math.max(2, Math.round(w / 20));
  for (let i = 0; i < posts; i++) {
    const x = 3 + (i * (w - 6)) / (posts - 1);
    limb(ctx, x, h - 2, x, top, 1.6, P.wood);
  }
  const levels = Math.max(2, Math.round((h - top) / 20));
  for (let i = 1; i <= levels; i++) {
    const y = h - 2 - (i * (h - 4 - top)) / levels;
    limb(ctx, 2, y, w - 2, y, 1.4, P.woodDark);
  }
  limb(ctx, 3, h - 2, w - 3, top + 2, 1.1, P.leatherLight);
  ctx.restore();
}

/** Трещины повреждённого здания; level 1 — редкие, 2 — частые. Рисуются поверх спрайта. */
export function drawBuildingCracks(ctx: CanvasRenderingContext2D, kind: BuildingKind, level: number): void {
  const w = buildingDesignWidth(kind);
  const h = buildingDesignHeight(kind);
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = SPRITES.damageCrackColor;
  ctx.beginPath();
  crack(ctx, w * 0.24, h * 0.3, w * 0.12, h * 0.42);
  if (level >= 2) {
    crack(ctx, w * 0.72, h * 0.2, -w * 0.1, h * 0.5);
    crack(ctx, w * 0.5, h * 0.55, w * 0.1, h * 0.36);
  }
  ctx.stroke();
  ctx.restore();
}

function crack(ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number): void {
  ctx.moveTo(x, y);
  ctx.lineTo(x + dx * 0.55, y + dy * 0.3);
  ctx.lineTo(x + dx * 0.2, y + dy * 0.55);
  ctx.lineTo(x + dx, y + dy);
  ctx.moveTo(x + dx * 0.55, y + dy * 0.3);
  ctx.lineTo(x + dx * 1.3, y + dy * 0.42);
}

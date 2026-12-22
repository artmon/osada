import { SPRITES } from '../../game/constants';
import type { UnitType } from '../../game/types';

/**
 * Векторные спрайты юнитов (спека `.claude/grafika-i-animatsii.md` §4.1).
 * Фигурка рисуется лицом вправо в дизайн-пикселях (клетка = SPRITES.designTilePx),
 * начало координат — точка у ног, Y вверх отрицательный. Зеркалирование и масштаб —
 * забота вызывающего (атлас). Функции чистые относительно мира: только рисуют в ctx.
 */

export type UnitAnim = 'idle' | 'walk' | 'attack' | 'build';

export interface TeamPalette {
  main: string;
  dark: string;
  light: string;
}

/** Габариты спрайта в дизайн-пикселях относительно точки у ног (с запасом на анимацию). */
export interface SpriteBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Полуширина тени-эллипса. */
  shadowRx: number;
  /** Высота макушки стоящей фигурки над точкой у ног (для HP-бара). */
  headTop: number;
}

export const UNIT_SPRITE_BOUNDS: Record<UnitType, SpriteBounds> = {
  infantry: { left: 16, right: 26, top: 40, bottom: 4, shadowRx: 9, headTop: 38 },
  archer: { left: 16, right: 25, top: 38, bottom: 4, shadowRx: 8, headTop: 34 },
  cavalry: { left: 24, right: 40, top: 50, bottom: 5, shadowRx: 17, headTop: 47 },
  siege: { left: 26, right: 26, top: 48, bottom: 5, shadowRx: 19, headTop: 31 },
  builder: { left: 16, right: 22, top: 40, bottom: 4, shadowRx: 8, headTop: 32 },
};

/** Какие анимации есть у типа юнита (строитель не атакует, остальные не строят). */
export function unitAnims(type: UnitType): readonly UnitAnim[] {
  return type === 'builder' ? BUILDER_ANIMS : COMBAT_ANIMS;
}

const COMBAT_ANIMS: readonly UnitAnim[] = ['idle', 'walk', 'attack'];
const BUILDER_ANIMS: readonly UnitAnim[] = ['idle', 'walk', 'build'];

const P = SPRITES.palette;
const TAU = Math.PI * 2;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mixChannel(channel: number, target: number, amount: number): number {
  return Math.round(channel + (target - channel) * amount);
}

/** Смешивает #rrggbb с чёрным (amount < 0) или белым (amount > 0). */
export function shadeHex(hex: string, amount: number): string {
  const value = parseInt(hex.slice(1), 16);
  const target = amount < 0 ? 0 : 255;
  const k = clamp01(Math.abs(amount));
  const r = mixChannel((value >> 16) & 0xff, target, k);
  const g = mixChannel((value >> 8) & 0xff, target, k);
  const b = mixChannel(value & 0xff, target, k);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export function teamPalette(mainHex: string): TeamPalette {
  return {
    main: mainHex,
    dark: shadeHex(mainHex, -SPRITES.teamDarken),
    light: shadeHex(mainHex, SPRITES.teamLighten),
  };
}

// --- Примитивы ---------------------------------------------------------------

function paint(ctx: CanvasRenderingContext2D, fill: string): void {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  paint(ctx, fill);
}

function oval(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: string,
  rotation: number = 0,
): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rotation, 0, TAU);
  paint(ctx, fill);
}

function box(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  paint(ctx, fill);
}

/** Закрашенный многоугольник по плоскому списку координат [x0, y0, x1, y1, ...]. */
function poly(ctx: CanvasRenderingContext2D, points: readonly number[], fill: string): void {
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
  paint(ctx, fill);
}

/** «Конечность»: толстая линия с тёмной окантовкой. */
function limb(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  color: string,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineWidth = width + SPRITES.outlinePx * 2;
  ctx.strokeStyle = P.outline;
  ctx.stroke();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Тень-эллипс у ног. Рисуется отдельно от спрайта (под ним). */
export function drawUnitShadow(ctx: CanvasRenderingContext2D, type: UnitType): void {
  const rx = UNIT_SPRITE_BOUNDS[type].shadowRx;
  ctx.beginPath();
  ctx.ellipse(0, 0.5, rx, rx * 0.36, 0, 0, TAU);
  ctx.fillStyle = SPRITES.shadow;
  ctx.fill();
}

// --- Общая поза человечка ----------------------------------------------------

interface Gait {
  /** Смещение корпуса по вертикали (отрицательное — вверх). */
  bob: number;
  /** Вынос ближней/дальней ноги по X и подъём стопы. */
  nearX: number;
  nearLift: number;
  farX: number;
  farLift: number;
}

const gait: Gait = { bob: 0, nearX: 0, nearLift: 0, farX: 0, farLift: 0 };

function computeGait(anim: UnitAnim, t: number): Gait {
  if (anim === 'walk') {
    const s = Math.sin(t * TAU);
    gait.nearX = s * 3.6;
    gait.farX = -s * 3.6;
    gait.nearLift = Math.max(0, Math.cos(t * TAU)) * 1.8;
    gait.farLift = Math.max(0, -Math.cos(t * TAU)) * 1.8;
    gait.bob = -Math.abs(Math.cos(t * TAU)) * 1.1;
  } else {
    gait.nearX = 1.2;
    gait.farX = -1.4;
    gait.nearLift = 0;
    gait.farLift = 0;
    gait.bob = anim === 'idle' ? -(0.5 - 0.5 * Math.cos(t * TAU)) * 0.9 : 0;
  }
  return gait;
}

function drawLegs(ctx: CanvasRenderingContext2D, g: Gait, pants: string): void {
  const hipY = -8 + g.bob * 0.5;
  // Дальняя нога темнее, рисуется первой.
  limb(ctx, -1.2, hipY, -1.6 + g.farX, -1.4 - g.farLift, 3, P.boot);
  limb(ctx, 1.4, hipY, 1.6 + g.nearX, -1.4 - g.nearLift, 3.2, pants);
  oval(ctx, 2.6 + g.nearX, -1.2 - g.nearLift, 2.6, 1.6, P.boot);
}

function drawTorso(ctx: CanvasRenderingContext2D, bob: number, fill: string, belt: string): void {
  box(ctx, -5.2, -18.5 + bob, 10.6, 12, 3.4, fill);
  ctx.beginPath();
  ctx.rect(-5.2, -10.4 + bob, 10.6, 1.9);
  paint(ctx, belt);
}

function drawFace(ctx: CanvasRenderingContext2D, bob: number): void {
  circle(ctx, 0.6, -24 + bob, 6.4, P.skin);
  dot(ctx, 2.4, -24 + bob, 0.95, P.eye);
  dot(ctx, 5.2, -24 + bob, 0.95, P.eye);
  dot(ctx, -1.6, -21.6 + bob, 1.3, P.skinShade);
}

/** Плавный переход 0..1 на отрезке [a, b]. */
function ramp(t: number, a: number, b: number): number {
  const k = clamp01((t - a) / (b - a));
  return k * k * (3 - 2 * k);
}

/** Угол замаха оружия: стойка → замах назад → удар вперёд → возврат. */
function swingAngle(t: number, rest: number, back: number, strike: number): number {
  if (t < 0.32) return rest + (back - rest) * ramp(t, 0, 0.32);
  if (t < 0.52) return back + (strike - back) * ramp(t, 0.32, 0.52);
  return strike + (rest - strike) * ramp(t, 0.6, 1);
}

// --- Пехота ------------------------------------------------------------------

function drawInfantry(ctx: CanvasRenderingContext2D, team: TeamPalette, anim: UnitAnim, t: number): void {
  const g = computeGait(anim, t);
  const attacking = anim === 'attack';
  const lunge = attacking ? Math.sin(ramp(t, 0.3, 0.55) * Math.PI) * 2.2 : 0;
  const angle = attacking
    ? swingAngle(t, -1.05, -2.5, 0.45)
    : -1.05 + (anim === 'walk' ? Math.sin(t * TAU) * 0.18 : 0);

  ctx.save();
  ctx.translate(lunge, 0);
  drawLegs(ctx, g, P.pants);
  drawTorso(ctx, g.bob, team.main, P.leather);

  // Меч в ближней руке.
  const handX = 6.4;
  const handY = -13 + g.bob;
  const tipX = handX + Math.cos(angle) * 14.5;
  const tipY = handY + Math.sin(angle) * 14.5;
  limb(ctx, 3.4, -15.6 + g.bob, handX, handY, 2.8, team.dark);
  limb(ctx, handX, handY, tipX, tipY, 2.3, P.steel);
  const guardX = handX + Math.cos(angle) * 2.6;
  const guardY = handY + Math.sin(angle) * 2.6;
  limb(
    ctx,
    guardX - Math.sin(angle) * 2.6,
    guardY + Math.cos(angle) * 2.6,
    guardX + Math.sin(angle) * 2.6,
    guardY - Math.cos(angle) * 2.6,
    1.6,
    P.strawDark,
  );
  circle(ctx, handX, handY, 1.9, P.skin);

  // Голова и шлем с плюмажем.
  drawFace(ctx, g.bob);
  const hy = -24 + g.bob;
  ctx.beginPath();
  ctx.arc(0.6, hy - 2.2, 7, Math.PI * 1.02, Math.PI * 1.98);
  ctx.closePath();
  paint(ctx, P.steel);
  box(ctx, -6.9, hy - 4, 15, 2.2, 1, P.steelDark);
  box(ctx, 3, hy - 3.2, 1.6, 3.4, 0.8, P.steelDark);
  ctx.beginPath();
  ctx.moveTo(-1.5, hy - 9);
  ctx.quadraticCurveTo(-6.5, hy - 15.9, -9.5, hy - 8.6);
  ctx.quadraticCurveTo(-5, hy - 10.4, 2.4, hy - 9);
  ctx.closePath();
  paint(ctx, team.main);

  // Круглый щит перед корпусом.
  const sx = -4.4;
  const sy = -12.4 + g.bob;
  circle(ctx, sx, sy, 6.2, team.main);
  circle(ctx, sx, sy, 4.1, team.light);
  circle(ctx, sx, sy, 1.6, P.steel);
  ctx.restore();
}

// --- Лучник ------------------------------------------------------------------

function drawArcher(ctx: CanvasRenderingContext2D, team: TeamPalette, anim: UnitAnim, t: number): void {
  const g = computeGait(anim, t);
  const attacking = anim === 'attack';
  // Натяжение тетивы: 0 — отпущена, 1 — натянута до упора.
  const pull = attacking ? (t < 0.62 ? ramp(t, 0.05, 0.55) : 0) : 0;
  const recoil = attacking && t >= 0.62 ? Math.sin(ramp(t, 0.62, 0.85) * Math.PI) * 0.8 : 0;

  drawLegs(ctx, g, P.pants);

  // Плащ за спиной и колчан.
  poly(ctx, [-4.6, -18 + g.bob, -8.6, -6.2 + g.bob * 0.5, -2.4, -6.6 + g.bob * 0.5, 0, -18 + g.bob], team.dark);
  ctx.save();
  ctx.translate(-5.6, -15.5 + g.bob);
  ctx.rotate(-0.38);
  box(ctx, -1.7, -4.6, 3.4, 9.4, 1.2, P.leather);
  limb(ctx, -0.8, -5.2, -1.2, -8, 1, P.cloth);
  limb(ctx, 0.9, -5.2, 1.1, -8.4, 1, P.cloth);
  ctx.restore();

  drawTorso(ctx, g.bob, P.leatherLight, team.main);

  // Лук в вытянутой руке.
  const bowX = 9.4 - recoil;
  const bowY = -14 + g.bob;
  const topX = bowX - 2.6;
  const topY = bowY - 9.6;
  const botY = bowY + 9.6;
  const nockX = topX - pull * 6.4;
  limb(ctx, 3, -15.4 + g.bob, bowX, bowY, 2.6, P.leatherLight);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(topX, topY);
  ctx.quadraticCurveTo(bowX + 4.8 - pull * 1.4, bowY, topX, botY);
  ctx.lineWidth = 2.2 + SPRITES.outlinePx * 2;
  ctx.strokeStyle = P.outline;
  ctx.stroke();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = P.wood;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(topX, topY);
  ctx.lineTo(nockX, bowY);
  ctx.lineTo(topX, botY);
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = P.string;
  ctx.stroke();
  ctx.restore();
  if (attacking && t < 0.62) {
    // Стрела на тетиве до выстрела.
    limb(ctx, nockX, bowY, nockX + 13.5, bowY, 1, P.wood);
    poly(ctx, [nockX + 13, bowY - 1.7, nockX + 16.6, bowY, nockX + 13, bowY + 1.7], P.steel);
  }
  // Рука, тянущая тетиву.
  limb(ctx, -1.6, -15.4 + g.bob, nockX - 0.4, bowY + 0.4, 2.6, P.leatherLight);
  circle(ctx, nockX - 0.4, bowY + 0.4, 1.8, P.skin);
  circle(ctx, bowX, bowY, 1.8, P.skin);

  // Голова в капюшоне цвета команды.
  const hy = -24 + g.bob;
  ctx.beginPath();
  ctx.moveTo(-11.4, hy - 1.6);
  ctx.quadraticCurveTo(-8, hy - 9, 0, hy - 8.2);
  ctx.arc(0, hy - 0.6, 7.6, -Math.PI / 2, Math.PI * 0.72);
  ctx.quadraticCurveTo(-7.6, hy + 4.4, -11.4, hy - 1.6);
  ctx.closePath();
  paint(ctx, team.main);
  oval(ctx, 2.3, hy + 0.3, 4.5, 5.1, P.skin);
  dot(ctx, 2.6, hy + 0.1, 0.95, P.eye);
  dot(ctx, 5.2, hy + 0.1, 0.95, P.eye);
}

// --- Строитель ---------------------------------------------------------------

function drawBuilder(ctx: CanvasRenderingContext2D, team: TeamPalette, anim: UnitAnim, t: number): void {
  const g = computeGait(anim, t);
  const building = anim === 'build';
  const angle = building
    ? swingAngle(t, -1.25, -2.35, 0.5)
    : -1.25 + (anim === 'walk' ? Math.sin(t * TAU) * 0.14 : 0);
  const crouch = building ? Math.sin(ramp(t, 0.32, 0.56) * Math.PI) * 1.2 : 0;
  const bob = g.bob + crouch;

  drawLegs(ctx, g, P.pants);
  drawTorso(ctx, bob, team.main, P.leather);
  // Фартук.
  box(ctx, -2.2, -15.4 + bob, 7.6, 9.2, 1.6, P.leatherLight);
  limb(ctx, -1.4, -15.2 + bob, -3.2, -18.2 + bob, 1, P.leather);

  // Молоток.
  const handX = 6.6;
  const handY = -13.2 + bob;
  const headX = handX + Math.cos(angle) * 11;
  const headY = handY + Math.sin(angle) * 11;
  limb(ctx, 3.2, -15.6 + bob, handX, handY, 2.8, team.dark);
  limb(ctx, handX - Math.cos(angle) * 2, handY - Math.sin(angle) * 2, headX, headY, 1.7, P.wood);
  ctx.save();
  ctx.translate(headX, headY);
  ctx.rotate(angle);
  box(ctx, -2.2, -4.4, 4.6, 8.8, 1, P.steelDark);
  ctx.restore();
  circle(ctx, handX, handY, 1.9, P.skin);

  // Голова и соломенная шляпа.
  drawFace(ctx, bob);
  const hy = -24 + bob;
  ctx.beginPath();
  ctx.arc(0.4, hy - 3.6, 5.6, Math.PI, 0);
  ctx.closePath();
  paint(ctx, P.straw);
  oval(ctx, 0.6, hy - 3.6, 10.2, 2.5, P.straw);
  ctx.beginPath();
  ctx.rect(-5, hy - 5.6, 10.8, 1.5);
  ctx.fillStyle = team.main;
  ctx.fill();
}

// --- Кавалерия ---------------------------------------------------------------

function horseLeg(
  ctx: CanvasRenderingContext2D,
  hipX: number,
  hipY: number,
  swing: number,
  color: string,
): void {
  // Два сегмента: бедро качается, голень подгибается при выносе назад.
  const kneeX = hipX + Math.sin(swing) * 5.2;
  const kneeY = hipY + Math.cos(swing) * 5.2;
  const bend = swing - Math.max(0, -swing) * 0.9 - 0.12;
  const hoofX = kneeX + Math.sin(bend) * 5.4;
  const hoofY = Math.min(-0.8, kneeY + Math.cos(bend) * 5.4);
  limb(ctx, hipX, hipY, kneeX, kneeY, 3, color);
  limb(ctx, kneeX, kneeY, hoofX, hoofY, 2.4, color);
  oval(ctx, hoofX + 0.5, hoofY, 1.9, 1.4, P.boot);
}

function drawCavalry(ctx: CanvasRenderingContext2D, team: TeamPalette, anim: UnitAnim, t: number): void {
  const walking = anim === 'walk';
  const attacking = anim === 'attack';
  const phase = t * TAU;
  const bob = walking ? -Math.abs(Math.sin(phase)) * 1.8 : anim === 'idle' ? -(0.5 - 0.5 * Math.cos(phase)) * 0.7 : 0;
  const pitch = walking ? Math.sin(phase) * 0.05 : 0;
  const stride = walking ? 0.75 : 0;
  const frontSwing = stride ? Math.sin(phase) * stride : 0.08;
  const hindSwing = stride ? Math.sin(phase + Math.PI * 0.85) * stride : -0.08;
  const thrust = attacking ? Math.sin(ramp(t, 0.25, 0.5) * Math.PI * 0.5) * (1 - ramp(t, 0.6, 1)) * 8 : 0;

  // Дальние ноги.
  horseLeg(ctx, -9, -10.5 + bob, -hindSwing * 0.9, P.horseDark);
  horseLeg(ctx, 8.6, -10.5 + bob, -frontSwing * 0.9, P.horseDark);

  ctx.save();
  ctx.translate(0, bob);
  ctx.rotate(pitch);

  // Хвост.
  const tailSway = walking ? Math.sin(phase + 1) * 2.4 : Math.sin(phase) * 0.8;
  ctx.beginPath();
  ctx.moveTo(-12.6, -17.4);
  ctx.quadraticCurveTo(-20 - tailSway, -17, -19.2 - tailSway, -6.4);
  ctx.quadraticCurveTo(-15.4 - tailSway * 0.5, -11, -11.4, -13.2);
  ctx.closePath();
  paint(ctx, P.horseMane);

  // Корпус, шея, голова.
  oval(ctx, 0, -14.4, 13.6, 6.6, P.horse);
  poly(ctx, [7.4, -19.4, 13.6, -29.4, 18.6, -26.6, 13.4, -12.4], P.horse);
  oval(ctx, 18.6, -27.2, 5.6, 3.3, P.horse, 0.5);
  poly(ctx, [13.4, -30.4, 14.2, -34.2, 16.6, -30.4], P.horse);
  dot(ctx, 18.4, -28.6, 0.95, P.eye);
  dot(ctx, 22.4, -25, 0.6, P.horseMane);
  // Грива.
  ctx.beginPath();
  ctx.moveTo(13.2, -31);
  ctx.quadraticCurveTo(8.2, -28, 6.2, -19.4);
  ctx.lineTo(9.4, -19.4);
  ctx.quadraticCurveTo(10.6, -25.6, 14.6, -29.6);
  ctx.closePath();
  paint(ctx, P.horseMane);
  // Уздечка.
  ctx.beginPath();
  ctx.moveTo(19.6, -24.4);
  ctx.lineTo(4.6, -19.6);
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = P.leather;
  ctx.stroke();
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;

  // Попона цвета команды.
  ctx.beginPath();
  ctx.moveTo(-8.4, -20.4);
  ctx.lineTo(7.6, -20.4);
  ctx.lineTo(8.6, -9.6);
  ctx.quadraticCurveTo(0, -6.4, -9.4, -9.6);
  ctx.closePath();
  paint(ctx, team.main);
  ctx.beginPath();
  ctx.moveTo(-9, -11.4);
  ctx.quadraticCurveTo(0, -8.4, 8.4, -11.4);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = team.light;
  ctx.stroke();
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;

  // Всадник: нога, корпус, голова в шлеме.
  limb(ctx, 0.6, -20, 2.6, -12.4, 3, P.pants);
  oval(ctx, 3.6, -11.6, 2.4, 1.5, P.boot);
  box(ctx, -4.2, -32, 8.8, 12.4, 3, team.main);
  ctx.beginPath();
  ctx.rect(-4.2, -22.6, 8.8, 1.7);
  paint(ctx, P.leather);
  circle(ctx, 0.8, -36.6, 5.4, P.skin);
  dot(ctx, 2.6, -36.4, 0.9, P.eye);
  dot(ctx, 5, -36.4, 0.9, P.eye);
  ctx.beginPath();
  ctx.arc(0.8, -37.4, 5.9, Math.PI * 1.02, Math.PI * 1.98);
  ctx.closePath();
  paint(ctx, P.steel);
  box(ctx, -5.2, -38.8, 12.2, 1.9, 0.9, P.steelDark);
  ctx.beginPath();
  ctx.moveTo(-0.6, -43);
  ctx.quadraticCurveTo(-5.4, -49, -8.4, -42.4);
  ctx.quadraticCurveTo(-4.2, -44.2, 2.4, -43);
  ctx.closePath();
  paint(ctx, team.main);

  // Копьё с флажком.
  const tilt = attacking ? 0.1 * ramp(t, 0.2, 0.5) * (1 - ramp(t, 0.6, 1)) : 0;
  ctx.save();
  ctx.translate(3 + thrust, -25);
  ctx.rotate(-0.13 + tilt);
  limb(ctx, -12, 0, 22, 0, 1.6, P.wood);
  poly(ctx, [21.6, -2.1, 27.6, 0, 21.6, 2.1], P.steel);
  const flutter = Math.sin(phase * 2) * 1.2;
  poly(ctx, [19.6, 0.8, 12.6, 3.8 + flutter, 19.6, 6.4], team.light);
  ctx.restore();
  limb(ctx, 1.6, -29, 4 + thrust, -25.2, 2.6, team.dark);
  circle(ctx, 4 + thrust, -25.2, 1.8, P.skin);
  ctx.restore();

  // Ближние ноги поверх корпуса.
  horseLeg(ctx, -8, -10 + bob, hindSwing, P.horse);
  horseLeg(ctx, 9.6, -10 + bob, frontSwing, P.horse);
}

// --- Осадное орудие ----------------------------------------------------------

function wheel(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rotation: number): void {
  circle(ctx, x, y, r, P.woodDark);
  circle(ctx, x, y, r - 1.6, P.wood);
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = rotation + (i * Math.PI) / 4;
    ctx.moveTo(x - Math.cos(a) * (r - 1.6), y - Math.sin(a) * (r - 1.6));
    ctx.lineTo(x + Math.cos(a) * (r - 1.6), y + Math.sin(a) * (r - 1.6));
  }
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = P.woodDark;
  ctx.stroke();
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;
  circle(ctx, x, y, 1.4, P.steelDark);
}

function drawSiege(ctx: CanvasRenderingContext2D, team: TeamPalette, anim: UnitAnim, t: number): void {
  const walking = anim === 'walk';
  const attacking = anim === 'attack';
  const phase = t * TAU;
  const rattle = walking ? Math.sin(phase * 2) * 0.5 : 0;
  // Колёса крутятся только на ходу; четверть оборота за цикл — кратно симметрии спиц (45°), петля без шва.
  const roll = walking ? phase * 0.25 : 0;
  // Рычаг: 0 — взведён (ковш сзади внизу), 1 — выброшен вперёд-вверх.
  let fire = 0;
  if (attacking) fire = t < 0.3 ? ramp(t, 0.08, 0.3) : 1 - ramp(t, 0.5, 1);
  const kick = attacking ? Math.sin(ramp(t, 0.22, 0.45) * Math.PI) * 1.4 : 0;
  const loaded = !attacking || t < 0.2 || t > 0.86;

  ctx.save();
  ctx.translate(-kick, rattle);

  // Дальние колёса и рама.
  wheel(ctx, -11.6, -6.6, 5.6, roll);
  wheel(ctx, 11.6, -6.6, 5.6, roll);
  box(ctx, -17, -11.6, 34, 4.4, 1.4, P.wood);
  // Стойки с перекладиной.
  limb(ctx, -6.4, -10.4, 1.6, -25, 2.8, P.woodDark);
  limb(ctx, 10.4, -10.4, 2.4, -25, 2.8, P.woodDark);
  limb(ctx, -13.6, -10.4, -1, -19, 2, P.woodDark);

  // Рычаг с ковшом и противовесом.
  const angle = Math.PI * 0.9 + fire * Math.PI * 0.72;
  const px = 2;
  const py = -25;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const bucketX = px + cos * 17;
  const bucketY = py + sin * 17;
  const weightX = px - cos * 6.4;
  const weightY = py - sin * 6.4;
  // Канат от рамы к рычагу.
  ctx.beginPath();
  ctx.moveTo(-13.6, -11);
  ctx.lineTo(px + cos * 11, py + sin * 11);
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = P.rope;
  ctx.stroke();
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;
  limb(ctx, weightX, weightY, bucketX, bucketY, 2.6, P.wood);
  box(ctx, weightX - 3.4, weightY - 1, 6.8, 6.8, 1.4, P.stoneDark);
  if (loaded) circle(ctx, bucketX, bucketY - 2, 3, P.stone);
  ctx.beginPath();
  ctx.arc(bucketX, bucketY - 1.2, 3.8, 0.1, Math.PI - 0.1);
  ctx.closePath();
  paint(ctx, P.leather);
  circle(ctx, px, py, 1.9, P.steelDark);

  // Щит команды на раме и флажок на стойке.
  poly(ctx, [-4.6, -13.4, 4.6, -13.4, 4.6, -8.4, 0, -4.4, -4.6, -8.4], team.main);
  poly(ctx, [-2.2, -11.6, 2.2, -11.6, 2.2, -8.8, 0, -6.8, -2.2, -8.8], team.light);
  limb(ctx, 13.4, -11, 13.4, -27, 1.1, P.woodDark);
  const flutter = Math.sin(phase * (walking ? 2 : 1)) * 1.3;
  poly(ctx, [13.4, -27, 21.4, -24.4 + flutter, 13.4, -21.6], team.main);

  // Ближние колёса.
  wheel(ctx, -9.6, -5.4, 5.8, roll + 0.4);
  wheel(ctx, 13.6, -5.4, 5.8, roll + 0.4);
  ctx.restore();
}

// --- Точка входа -------------------------------------------------------------

/**
 * Рисует юнита лицом вправо. `t` — фаза цикла анимации 0..1.
 * Перед вызовом ctx должен быть сдвинут в точку у ног и масштабирован.
 */
export function drawUnitSprite(
  ctx: CanvasRenderingContext2D,
  type: UnitType,
  team: TeamPalette,
  anim: UnitAnim,
  t: number,
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;
  switch (type) {
    case 'infantry':
      drawInfantry(ctx, team, anim, t);
      break;
    case 'archer':
      drawArcher(ctx, team, anim, t);
      break;
    case 'cavalry':
      drawCavalry(ctx, team, anim, t);
      break;
    case 'siege':
      drawSiege(ctx, team, anim, t);
      break;
    case 'builder':
      drawBuilder(ctx, team, anim, t);
      break;
  }
  ctx.restore();
}

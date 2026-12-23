import { SPRITES } from '../../game/constants';

/**
 * Общие примитивы векторных спрайтов (юниты и здания): палитра, оттенки цвета
 * команды и закрашенные фигуры с тёмной обводкой. Обводка берётся из текущих
 * `ctx.strokeStyle`/`ctx.lineWidth` — их задаёт точка входа спрайта.
 */

export interface TeamPalette {
  main: string;
  dark: string;
  light: string;
}

export const P = SPRITES.palette;
export const TAU = Math.PI * 2;

export function clamp01(v: number): number {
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

/** Блик-звёздочка радиуса `r` с центром (x, y); цвет и прозрачность задаёт вызывающий. */
export function sparkle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
}

/** Задаёт обводку спрайта; вызывается точкой входа перед рисованием. */
export function beginSprite(ctx: CanvasRenderingContext2D): void {
  ctx.lineJoin = 'round';
  ctx.lineWidth = SPRITES.outlinePx;
  ctx.strokeStyle = P.outline;
}

export function paint(ctx: CanvasRenderingContext2D, fill: string): void {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();
}

export function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  paint(ctx, fill);
}

export function oval(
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

export function box(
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
export function poly(ctx: CanvasRenderingContext2D, points: readonly number[], fill: string): void {
  ctx.beginPath();
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
  paint(ctx, fill);
}

/** «Конечность»: толстая линия с тёмной окантовкой. */
export function limb(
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

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
}

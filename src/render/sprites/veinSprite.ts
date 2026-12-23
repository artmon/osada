import { TERRAIN_ART } from '../../game/constants';
import { P, TAU, beginSprite, oval, poly } from './primitives';

const S = TERRAIN_ART.veinSizePx;
/** Контуры камней и самородков в px мира — константы модуля, чтобы не создавать массивы в кадре. */
const ROCK_BACK: readonly number[] = [-S * 0.92, S * 0.5, -S * 0.7, -S * 0.1, -S * 0.2, -S * 0.36, S * 0.1, S * 0.5];
const ROCK_MAIN: readonly number[] = [-S * 0.3, S * 0.52, -S * 0.12, -S * 0.5, S * 0.42, -S * 0.74, S * 0.84, -S * 0.06, S * 0.92, S * 0.52];
const ROCK_SHADE: readonly number[] = [S * 0.42, -S * 0.74, S * 0.84, -S * 0.06, S * 0.92, S * 0.52, S * 0.52, S * 0.52, S * 0.5, -S * 0.2];
const GOLD_TOP: readonly number[] = [-S * 0.08, -S * 0.2, S * 0.16, -S * 0.5, S * 0.4, -S * 0.24, S * 0.22, S * 0.04];
const GOLD_LEFT: readonly number[] = [-S * 0.6, S * 0.12, -S * 0.44, -S * 0.12, -S * 0.24, S * 0.06, -S * 0.4, S * 0.3];
const GOLD_LOW: readonly number[] = [S * 0.0, S * 0.2, S * 0.2, S * 0.12, S * 0.3, S * 0.36, S * 0.08, S * 0.44];

/**
 * Золотая жила (спека `.claude/grafika-i-animatsii.md` §4.3): россыпь камней с самородками
 * и мерцающим бликом. Начало координат — центр клетки жилы, единица — px мира.
 * `ringColor` — цвет команды-владельца (кольцо у основания) или null для ничьей жилы.
 */
export function drawVeinSprite(
  ctx: CanvasRenderingContext2D,
  ringColor: string | null,
  timeSec: number,
  seed: number,
): void {
  const art = TERRAIN_ART;
  const s = art.veinSizePx;
  ctx.save();
  beginSprite(ctx);

  if (ringColor) {
    ctx.beginPath();
    ctx.ellipse(0, s * 0.42, s * 1.02, s * 0.5, 0, 0, TAU);
    ctx.lineWidth = art.veinRingPx;
    ctx.strokeStyle = ringColor;
    ctx.stroke();
    beginSprite(ctx);
  }

  // Тень и камни.
  ctx.beginPath();
  ctx.ellipse(0, s * 0.5, s * 0.9, s * 0.3, 0, 0, TAU);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
  ctx.fill();
  poly(ctx, ROCK_BACK, art.veinRockDark);
  poly(ctx, ROCK_MAIN, art.veinRock);
  poly(ctx, ROCK_SHADE, art.veinRockDark);

  // Самородки.
  poly(ctx, GOLD_TOP, art.veinGold);
  poly(ctx, GOLD_LEFT, art.veinGold);
  poly(ctx, GOLD_LOW, art.veinGoldDark);
  oval(ctx, s * 0.62, s * 0.3, s * 0.12, s * 0.1, art.veinGold);
  ctx.fillStyle = art.veinGoldLight;
  ctx.beginPath();
  ctx.arc(s * 0.12, -s * 0.32, s * 0.07, 0, TAU);
  ctx.arc(-s * 0.46, s * 0.02, s * 0.05, 0, TAU);
  ctx.fill();

  // Блик-звёздочка: вспыхивает и гаснет, у каждой жилы своя фаза.
  const cycles = timeSec * art.veinSparkleHz + seed * 0.173;
  const phase = cycles - Math.floor(cycles);
  // За цикл — две вспышки на разных самородках.
  const first = phase < 0.5;
  const glow = Math.sin((first ? phase : phase - 0.5) * 2 * Math.PI);
  if (glow > 0.05) {
    const r = art.veinSparklePx * glow;
    const x = first ? s * 0.2 : -s * 0.44;
    const y = first ? -s * 0.4 : -s * 0.02;
    ctx.globalAlpha = glow;
    ctx.fillStyle = P.cloth;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.fill();
  }
  ctx.restore();
}

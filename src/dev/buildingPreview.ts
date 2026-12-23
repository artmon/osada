import { BUILDINGS, COLORS, SPRITES } from '../game/constants';
import type { PlayerId } from '../game/types';
import {
  BUILDING_KINDS,
  BUILDING_RISE,
  buildingDesignHeight,
  buildingDesignWidth,
  drawBuildingCracks,
  drawBuildingFlag,
  drawBuildingSprite,
  drawScaffoldSprite,
} from '../render/sprites/buildingSprites';
import { teamPalette } from '../render/sprites/primitives';

/**
 * Dev-страница `sprites.html`, блок построек: все здания обеих команд,
 * строительные леса и трещины (спека `.claude/grafika-i-animatsii.md` §4.2).
 * В сборку игры не входит.
 */

const SCALE = 2;
const WIDTH = 1190;
const GAP = 26;
const ROW_GAP = 34;
const HEADER_H = 34;
const LABEL_H = 20;
const OWNERS: readonly PlayerId[] = ['player', 'ai'];
const TEXT = '#e9dcc0';

const ROW_KINDS = BUILDING_KINDS;
let maxRise = 0;
let maxHeight = 0;
for (const kind of ROW_KINDS) {
  maxRise = Math.max(maxRise, BUILDING_RISE[kind]);
  maxHeight = Math.max(maxHeight, buildingDesignHeight(kind));
}
const ROW_H = (maxRise + maxHeight) * SCALE + LABEL_H + 12;
/** Ряды: игрок, противник, стройка (леса + половина здания), сильные повреждения. */
const ROWS = ['Игрок', 'Противник', 'Стройка 50 %', 'Повреждения'] as const;
const HEIGHT = HEADER_H + ROWS.length * (ROW_H + ROW_GAP);

function start(): void {
  const canvas = document.getElementById('buildings');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Не найден canvas #buildings');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(WIDTH * dpr);
  canvas.height = Math.round(HEIGHT * dpr);
  canvas.style.width = `${WIDTH}px`;
  canvas.style.height = `${HEIGHT}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = TEXT;
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillText('Постройки (×2)', 0, 14);

  for (let r = 0; r < ROWS.length; r++) {
    const top = HEADER_H + r * (ROW_H + ROW_GAP);
    ctx.fillStyle = COLORS.terrain.plain;
    ctx.fillRect(0, top, WIDTH, ROW_H);
    ctx.fillStyle = TEXT;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(ROWS[r], 8, top + 12);
    const owner = OWNERS[r === 1 ? 1 : 0];
    const palette = teamPalette(COLORS.teams[owner]);
    let x = 70;
    for (const kind of ROW_KINDS) {
      const w = buildingDesignWidth(kind);
      const h = buildingDesignHeight(kind);
      const baseY = top + ROW_H - LABEL_H - 6;
      const originY = baseY - h * SCALE;
      ctx.save();
      ctx.translate(x, originY);
      ctx.scale(SCALE, SCALE);
      // Контур клеток — чтобы видеть, насколько спрайт выходит за него.
      ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
      ctx.fillRect(0, 0, w, h);
      if (r === 2) {
        drawScaffoldSprite(ctx, kind);
        ctx.save();
        ctx.beginPath();
        const total = BUILDING_RISE[kind] + h;
        ctx.rect(-4, h - total * 0.5, w + 8, total * 0.5 + 4);
        ctx.clip();
        drawBuildingSprite(ctx, kind, palette);
        ctx.restore();
      } else {
        drawBuildingSprite(ctx, kind, palette);
        drawBuildingFlag(ctx, kind, palette, 0);
        if (r === 3) drawBuildingCracks(ctx, kind, 2);
      }
      ctx.restore();
      ctx.fillStyle = TEXT;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(BUILDINGS[kind].name, x + (w * SCALE) / 2, baseY + 14);
      x += w * SCALE + GAP;
    }
  }
  console.info(`[sprites] постройки: ${ROW_KINDS.length} видов, клетка ${SPRITES.designTilePx} px`);
}

start();

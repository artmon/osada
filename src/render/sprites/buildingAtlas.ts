import { COLORS, SPRITES } from '../../game/constants';
import type { BuildingKind, PlayerId } from '../../game/types';
import {
  BUILDING_KINDS,
  BUILDING_RISE,
  buildingDesignHeight,
  buildingDesignWidth,
  drawBuildingSprite,
  drawScaffoldSprite,
} from './buildingSprites';
import { teamPalette } from './primitives';
import { ScaleCache } from './scaleCache';

/**
 * Атлас построек (спека `.claude/grafika-i-animatsii.md` §4.2): на каждый вид —
 * спрайт игрока, спрайт противника и строительные леса. Повреждения (трещины, дым,
 * огонь) в атлас не входят — рисуются поверх.
 */

/** Колонка ячейки в ряду вида постройки. */
const COLUMN_PLAYER = 0;
const COLUMN_AI = 1;
const COLUMN_SCAFFOLD = 2;
const COLUMNS = 3;

interface BuildingSheet {
  canvas: HTMLCanvasElement;
  scale: number;
  rowY: Record<BuildingKind, number>;
}

const PAD = SPRITES.buildingPadPx;

function cellDesignWidth(kind: BuildingKind): number {
  return buildingDesignWidth(kind) + PAD * 2;
}

function cellDesignHeight(kind: BuildingKind): number {
  return BUILDING_RISE[kind] + buildingDesignHeight(kind) + PAD * 2;
}

function cellStride(kind: BuildingKind, scale: number): number {
  return Math.ceil(cellDesignWidth(kind) * scale) + SPRITES.atlasPaddingPx;
}

function buildSheet(scale: number): BuildingSheet {
  const started = performance.now();
  const rowY: Record<BuildingKind, number> = {
    castle: 0,
    tower: 0,
    wall: 0,
    barracks: 0,
    stable: 0,
    workshop: 0,
    mine: 0,
  };
  let width = 0;
  let height = 0;
  for (const kind of BUILDING_KINDS) {
    rowY[kind] = height;
    width = Math.max(width, cellStride(kind, scale) * COLUMNS);
    height += Math.ceil(cellDesignHeight(kind) * scale) + SPRITES.atlasPaddingPx;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен: атлас построек не построить');
  const palettes = {
    player: teamPalette(COLORS.teams.player),
    ai: teamPalette(COLORS.teams.ai),
  };
  for (const kind of BUILDING_KINDS) {
    const stride = cellStride(kind, scale);
    const originY = rowY[kind] + (PAD + BUILDING_RISE[kind]) * scale;
    for (let column = 0; column < COLUMNS; column++) {
      // Клип по ячейке: что бы ни нарисовал спрайт, в соседние ячейки листа оно не попадёт.
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.rect(column * stride, rowY[kind], cellDesignWidth(kind) * scale, cellDesignHeight(kind) * scale);
      ctx.clip();
      ctx.setTransform(scale, 0, 0, scale, column * stride + PAD * scale, originY);
      if (column === COLUMN_SCAFFOLD) drawScaffoldSprite(ctx, kind);
      else drawBuildingSprite(ctx, kind, column === COLUMN_PLAYER ? palettes.player : palettes.ai);
      ctx.restore();
    }
  }
  console.info(
    `[atlas] постройки ×${scale}: ${width}×${height} px за ${(performance.now() - started).toFixed(1)} мс`,
  );
  return { canvas, scale, rowY };
}

export class BuildingAtlas {
  private readonly sheets = new ScaleCache<BuildingSheet>(buildSheet);

  /**
   * Рисует постройку: (left, top) — экранные координаты левого верхнего угла контура клеток.
   * `reveal` 0..1 — какая доля высоты спрайта видна снизу (стройка), 1 — целиком.
   */
  drawBuilding(
    ctx: CanvasRenderingContext2D,
    atlasScale: number,
    kind: BuildingKind,
    owner: PlayerId,
    left: number,
    top: number,
    zoom: number,
    reveal: number = 1,
  ): void {
    this.drawCell(ctx, atlasScale, kind, owner === 'player' ? COLUMN_PLAYER : COLUMN_AI, left, top, zoom, reveal);
  }

  drawScaffold(
    ctx: CanvasRenderingContext2D,
    atlasScale: number,
    kind: BuildingKind,
    left: number,
    top: number,
    zoom: number,
  ): void {
    this.drawCell(ctx, atlasScale, kind, COLUMN_SCAFFOLD, left, top, zoom, 1);
  }

  private drawCell(
    ctx: CanvasRenderingContext2D,
    atlasScale: number,
    kind: BuildingKind,
    column: number,
    left: number,
    top: number,
    zoom: number,
    reveal: number,
  ): void {
    if (reveal <= 0) return;
    const sheet = this.sheets.get(atlasScale);
    const scale = sheet.scale;
    const designW = cellDesignWidth(kind);
    const designH = cellDesignHeight(kind);
    const shown = reveal >= 1 ? 1 : reveal;
    const hidden = designH * (1 - shown);
    ctx.drawImage(
      sheet.canvas,
      column * cellStride(kind, scale),
      sheet.rowY[kind] + hidden * scale,
      designW * scale,
      designH * shown * scale,
      left - PAD * zoom,
      top - (PAD + BUILDING_RISE[kind]) * zoom + hidden * zoom,
      designW * zoom,
      designH * shown * zoom,
    );
  }
}

import { COLORS, SPRITES } from '../../game/constants';
import type { PlayerId, UnitType } from '../../game/types';
import {
  UNIT_SPRITE_BOUNDS,
  drawUnitSprite,
  teamPalette,
  unitAnims,
  type UnitAnim,
} from './unitSprites';

/**
 * Атлас кадров юнитов (спека `.claude/grafika-i-animatsii.md` §3.1): все кадры
 * тип × команда × анимация пререндерятся в offscreen-canvas под ступень масштаба,
 * в кадре игры остаётся один `drawImage`. Ступени строятся лениво и кэшируются.
 */

const UNIT_TYPES: readonly UnitType[] = ['infantry', 'archer', 'cavalry', 'siege', 'builder'];
const OWNERS: readonly PlayerId[] = ['player', 'ai'];

interface AtlasSheet {
  canvas: HTMLCanvasElement;
  scale: number;
  /** Верх ряда (px канвы) для пары тип/команда. */
  rowY: Record<UnitType, Record<PlayerId, number>>;
}

/** Номер первой ячейки анимации в ряду типа; -1 — такой анимации у типа нет. */
function buildAnimOffsets(type: UnitType): Record<UnitAnim, number> {
  const offsets: Record<UnitAnim, number> = { idle: -1, walk: -1, attack: -1, build: -1 };
  let offset = 0;
  for (const anim of unitAnims(type)) {
    offsets[anim] = offset;
    offset += SPRITES.frames[anim];
  }
  return offsets;
}

const ANIM_OFFSETS: Record<UnitType, Record<UnitAnim, number>> = {
  infantry: buildAnimOffsets('infantry'),
  archer: buildAnimOffsets('archer'),
  cavalry: buildAnimOffsets('cavalry'),
  siege: buildAnimOffsets('siege'),
  builder: buildAnimOffsets('builder'),
};

function animOffset(type: UnitType, anim: UnitAnim): number {
  const offset = ANIM_OFFSETS[type][anim];
  if (offset < 0) throw new Error(`У юнита ${type} нет анимации ${anim}`);
  return offset;
}

function framesInRow(type: UnitType): number {
  let total = 0;
  for (const anim of unitAnims(type)) total += SPRITES.frames[anim];
  return total;
}

function cellWidth(type: UnitType, scale: number): number {
  const b = UNIT_SPRITE_BOUNDS[type];
  return Math.ceil((b.left + b.right) * scale) + SPRITES.atlasPaddingPx;
}

function cellHeight(type: UnitType, scale: number): number {
  const b = UNIT_SPRITE_BOUNDS[type];
  return Math.ceil((b.top + b.bottom) * scale) + SPRITES.atlasPaddingPx;
}

function emptyRows(): Record<UnitType, Record<PlayerId, number>> {
  return {
    infantry: { player: 0, ai: 0 },
    archer: { player: 0, ai: 0 },
    cavalry: { player: 0, ai: 0 },
    siege: { player: 0, ai: 0 },
    builder: { player: 0, ai: 0 },
  };
}

function buildSheet(scale: number): AtlasSheet {
  let width = 0;
  let height = 0;
  const rowY = emptyRows();
  for (const type of UNIT_TYPES) {
    width = Math.max(width, framesInRow(type) * cellWidth(type, scale));
    for (const owner of OWNERS) {
      rowY[type][owner] = height;
      height += cellHeight(type, scale);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен: атлас спрайтов не построить');

  for (const type of UNIT_TYPES) {
    const bounds = UNIT_SPRITE_BOUNDS[type];
    const cw = cellWidth(type, scale);
    for (const owner of OWNERS) {
      const palette = teamPalette(COLORS.teams[owner]);
      for (const anim of unitAnims(type)) {
        const frames = SPRITES.frames[anim];
        const first = animOffset(type, anim);
        for (let f = 0; f < frames; f++) {
          ctx.setTransform(
            scale,
            0,
            0,
            scale,
            (first + f) * cw + bounds.left * scale,
            rowY[type][owner] + bounds.top * scale,
          );
          drawUnitSprite(ctx, type, palette, anim, f / frames);
        }
      }
    }
  }
  return { canvas, scale, rowY };
}

export class UnitAtlas {
  private readonly sheets = new Map<number, AtlasSheet>();
  /** Ступень, которой рисовали в прошлый раз: при вытеснении её не трогаем. */
  private lastScale = 0;

  private readonly evictUnused = (_sheet: AtlasSheet, scale: number): void => {
    if (scale !== this.lastScale) this.sheets.delete(scale);
  };

  private sheet(scale: number): AtlasSheet {
    let sheet = this.sheets.get(scale);
    if (!sheet) {
      // В кэше не больше SPRITES.atlasCacheSize ступеней: остаётся прошлая и новая.
      if (this.sheets.size >= SPRITES.atlasCacheSize) this.sheets.forEach(this.evictUnused);
      const started = performance.now();
      sheet = buildSheet(scale);
      this.sheets.set(scale, sheet);
      console.info(
        `[atlas] юниты ×${scale}: ${sheet.canvas.width}×${sheet.canvas.height} px за ${(performance.now() - started).toFixed(1)} мс`,
      );
    }
    this.lastScale = scale;
    return sheet;
  }

  /**
   * Рисует кадр так, что точка у ног оказывается в (footX, footY) экрана.
   * `atlasScale` — ступень из `atlasScaleFor`, `zoom` — зум камеры.
   */
  drawFrame(
    ctx: CanvasRenderingContext2D,
    atlasScale: number,
    type: UnitType,
    owner: PlayerId,
    anim: UnitAnim,
    frame: number,
    footX: number,
    footY: number,
    zoom: number,
    mirrored: boolean,
  ): void {
    const sheet = this.sheet(atlasScale);
    const bounds = UNIT_SPRITE_BOUNDS[type];
    const scale = sheet.scale;
    const srcW = (bounds.left + bounds.right) * scale;
    const srcH = (bounds.top + bounds.bottom) * scale;
    const srcX = (animOffset(type, anim) + frame) * cellWidth(type, scale);
    const srcY = sheet.rowY[type][owner];
    const dstW = (bounds.left + bounds.right) * zoom;
    const dstH = (bounds.top + bounds.bottom) * zoom;
    if (mirrored) {
      ctx.save();
      ctx.translate(footX, footY);
      ctx.scale(-1, 1);
      ctx.drawImage(sheet.canvas, srcX, srcY, srcW, srcH, -bounds.left * zoom, -bounds.top * zoom, dstW, dstH);
      ctx.restore();
    } else {
      ctx.drawImage(
        sheet.canvas,
        srcX,
        srcY,
        srcW,
        srcH,
        footX - bounds.left * zoom,
        footY - bounds.top * zoom,
        dstW,
        dstH,
      );
    }
  }
}

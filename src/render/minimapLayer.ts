import type { Camera } from '../camera/camera';
import { COLORS, HUD, RENDER, TERRAIN, WORLD } from '../game/constants';
import {
  FOG_STATE,
  fogStateAt,
  isBuildingVisibleTo,
  isUnitVisibleTo,
  type FogGrid,
} from '../game/fog';
import { terrainAt, type GameMap } from '../game/map';
import type { ScreenRect } from '../game/types';
import type { World } from '../game/world';

function hexToRgb(hex: string): [number, number, number] {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function tileHash(col: number, row: number): number {
  const h = (col * 374761393 + row * 668265263) | 0;
  return ((h ^ (h >>> 13)) >>> 0) / 0xffffffff;
}

/**
 * Миникарта (спека §10, §11, §9): уменьшенная карта с туманом, точками юнитов
 * и построек, рамкой камеры. Буфер 120×80 пересобирается только при смене
 * тумана (5 раз/сек); точки и рамка рисуются поверх каждый кадр без аллокаций.
 */
export class MinimapLayer {
  private readonly cols: number;
  private readonly rows: number;
  /** Базовые цвета клеток (RGB) без тумана. */
  private readonly baseColors: Uint8Array;
  private readonly canvas: HTMLCanvasElement;
  private readonly canvasCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private grid: FogGrid | undefined = undefined;
  private revision = -1;

  constructor(map: GameMap) {
    this.cols = map.cols;
    this.rows = map.rows;
    const pal = COLORS.terrain;
    const plain = [hexToRgb(pal.plain), hexToRgb(pal.plainAlt), hexToRgb(pal.plainDry)] as const;
    const forest = [hexToRgb(pal.forest), hexToRgb(pal.forestAlt)] as const;
    const water = [hexToRgb(pal.water), hexToRgb(pal.waterAlt)] as const;
    const bridge = hexToRgb(pal.bridge);

    this.baseColors = new Uint8Array(this.cols * this.rows * 3);
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        const t = terrainAt(map, col, row);
        const roll = tileHash(col, row);
        let rgb: readonly [number, number, number];
        if (t === TERRAIN.WATER) rgb = water[roll > 0.5 ? 1 : 0];
        else if (t === TERRAIN.FOREST) rgb = forest[roll > 0.5 ? 1 : 0];
        else if (t === TERRAIN.BRIDGE) rgb = bridge;
        else rgb = plain[Math.floor(roll * 3) % 3];
        const p = (row * this.cols + col) * 3;
        this.baseColors[p] = rgb[0];
        this.baseColors[p + 1] = rgb[1];
        this.baseColors[p + 2] = rgb[2];
      }
    }

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.cols;
    this.canvas.height = this.rows;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать offscreen-контекст миникарты');
    this.canvasCtx = ctx;
    this.image = ctx.createImageData(this.cols, this.rows);
  }

  private rebuild(fog: FogGrid): void {
    const data = this.image.data;
    const base = this.baseColors;
    const unknown = RENDER.fogUnknownRgb;
    const explored = RENDER.fogExploredRgb;
    const alpha = RENDER.fogExploredAlpha / 255;
    for (let i = 0, p = 0; i < fog.visible.length; i++, p += 4) {
      if (fog.visible[i] === 1) {
        data[p] = base[i * 3];
        data[p + 1] = base[i * 3 + 1];
        data[p + 2] = base[i * 3 + 2];
      } else if (fog.explored[i] === 1) {
        data[p] = Math.round(base[i * 3] * (1 - alpha) + explored[0] * alpha);
        data[p + 1] = Math.round(base[i * 3 + 1] * (1 - alpha) + explored[1] * alpha);
        data[p + 2] = Math.round(base[i * 3 + 2] * (1 - alpha) + explored[2] * alpha);
      } else {
        data[p] = unknown[0];
        data[p + 1] = unknown[1];
        data[p + 2] = unknown[2];
      }
      data[p + 3] = 255;
    }
    this.canvasCtx.putImageData(this.image, 0, 0);
    this.grid = fog;
    this.revision = fog.revision;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    rect: ScreenRect,
    world: World,
    fog: FogGrid,
  ): void {
    if (this.grid !== fog || this.revision !== fog.revision) this.rebuild(fog);

    // Подложка-панель под миникартой.
    const pad = HUD.minimapPanelPadding;
    ctx.fillStyle = HUD.panelBgBottom;
    ctx.fillRect(rect.x - pad, rect.y - pad, rect.width + pad * 2, rect.height + pad * 2);
    ctx.strokeStyle = HUD.panelBorder;
    ctx.lineWidth = 2;
    ctx.strokeRect(rect.x - pad, rect.y - pad, rect.width + pad * 2, rect.height + pad * 2);
    ctx.strokeStyle = HUD.panelInnerBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x - pad + 1.5, rect.y - pad + 1.5, rect.width + pad * 2 - 3, rect.height + pad * 2 - 3);

    const prevSmoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, 0, 0, this.cols, this.rows, rect.x, rect.y, rect.width, rect.height);
    ctx.imageSmoothingEnabled = prevSmoothing;

    const sx = rect.width / WORLD.width;
    const sy = rect.height / WORLD.height;
    const tileSx = WORLD.tileSize * sx;
    const tileSy = WORLD.tileSize * sy;

    // Жилы: видны, если клетка разведана; цвет команды — только при текущей видимости.
    for (const vein of world.veins) {
      const state = fogStateAt(fog, vein.col, vein.row);
      if (state === FOG_STATE.Unknown) continue;
      const vx = rect.x + (vein.col + 0.5) * tileSx;
      const vy = rect.y + (vein.row + 0.5) * tileSy;
      ctx.fillStyle =
        state === FOG_STATE.Visible && vein.controller ? COLORS.teams[vein.controller] : COLORS.vein;
      ctx.fillRect(vx - 2, vy - 2, 4, 4);
    }

    // Постройки: свои — всегда, вражеские — при разведанном контуре.
    for (const building of world.buildings) {
      if (building.hp <= 0) continue;
      if (!isBuildingVisibleTo(fog, building)) continue;
      ctx.fillStyle = COLORS.teams[building.owner];
      ctx.fillRect(
        rect.x + building.col * tileSx,
        rect.y + building.row * tileSy,
        building.cols * tileSx,
        building.rows * tileSy,
      );
    }

    // Юниты: свои — всегда, враги — только на видимой клетке.
    for (const unit of world.units) {
      if (unit.hp <= 0) continue;
      if (!isUnitVisibleTo(fog, unit)) continue;
      const ux = rect.x + unit.x * sx;
      const uy = rect.y + unit.y * sy;
      ctx.fillStyle = COLORS.teams[unit.owner];
      ctx.fillRect(ux - 1.5, uy - 1.5, 3, 3);
    }

    // Рамка камеры.
    const vis = camera.visibleWorldRect();
    const x0 = Math.max(0, vis.x);
    const y0 = Math.max(0, vis.y);
    const x1 = Math.min(WORLD.width, vis.x + vis.width);
    const y1 = Math.min(WORLD.height, vis.y + vis.height);
    if (x1 > x0 && y1 > y0) {
      ctx.strokeStyle = COLORS.selection;
      ctx.lineWidth = 1;
      ctx.strokeRect(
        rect.x + x0 * sx + 0.5,
        rect.y + y0 * sy + 0.5,
        (x1 - x0) * sx,
        (y1 - y0) * sy,
      );
    }
  }
}

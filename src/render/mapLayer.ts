import type { Camera } from '../camera/camera';
import { COLORS, TERRAIN, WORLD } from '../game/constants';
import { terrainAt, type GameMap } from '../game/map';

const TILE = WORLD.tileSize;

/** Детерминированный «шум» по координатам клетки (без Math.random). */
function tileHash(col: number, row: number): number {
  let h = (col * 374761393 + row * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 0xffffffff;
}

/**
 * Слой карты: террейн пререндерится один раз в offscreen-canvas 3840×2560
 * и блитится видимой частью (спека §11).
 */
export class MapLayer {
  private readonly canvas: HTMLCanvasElement;

  constructor(map: GameMap) {
    const canvas = document.createElement('canvas');
    canvas.width = WORLD.width;
    canvas.height = WORLD.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать offscreen-контекст карты');
    this.prerender(ctx, map);
    this.canvas = canvas;
  }

  private prerender(ctx: CanvasRenderingContext2D, map: GameMap): void {
    const palette = COLORS.terrain;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        const x = col * TILE;
        const y = row * TILE;
        const terrain = terrainAt(map, col, row);
        const roll = tileHash(col, row);

        if (terrain === TERRAIN.WATER) {
          ctx.fillStyle = roll > 0.5 ? palette.water : palette.waterAlt;
          ctx.fillRect(x, y, TILE, TILE);
          ctx.strokeStyle = palette.waterWave;
          ctx.lineWidth = 1;
          ctx.beginPath();
          const waveY = y + 8 + Math.floor(roll * 4) * 4;
          ctx.moveTo(x + 4, waveY);
          ctx.lineTo(x + 13, waveY);
          ctx.moveTo(x + 18, waveY + 6);
          ctx.lineTo(x + 28, waveY + 6);
          ctx.stroke();
        } else if (terrain === TERRAIN.BRIDGE) {
          ctx.fillStyle = palette.bridge;
          ctx.fillRect(x, y, TILE, TILE);
          ctx.strokeStyle = palette.bridgePlank;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let plank = y + 8; plank < y + TILE; plank += 8) {
            ctx.moveTo(x, plank + 0.5);
            ctx.lineTo(x + TILE, plank + 0.5);
          }
          ctx.stroke();
          ctx.fillStyle = palette.bridgeRail;
          if (terrainAt(map, col - 1, row) !== TERRAIN.BRIDGE) ctx.fillRect(x, y, 3, TILE);
          if (terrainAt(map, col + 1, row) !== TERRAIN.BRIDGE) ctx.fillRect(x + TILE - 3, y, 3, TILE);
        } else if (terrain === TERRAIN.FOREST) {
          ctx.fillStyle = roll > 0.5 ? palette.forest : palette.forestAlt;
          ctx.fillRect(x, y, TILE, TILE);
          const cx = x + 8 + Math.floor(tileHash(col + 17, row + 5) * 16);
          const cy = y + 9 + Math.floor(tileHash(col + 3, row + 29) * 14);
          ctx.fillStyle = palette.canopy;
          ctx.beginPath();
          ctx.arc(cx, cy, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = palette.canopyLight;
          ctx.beginPath();
          ctx.arc(cx - 2, cy - 2, 3.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = roll > 0.75 ? palette.plainDry : roll > 0.4 ? palette.plainAlt : palette.plain;
          ctx.fillRect(x, y, TILE, TILE);
          if (tileHash(col + 51, row + 7) > 0.7) {
            ctx.strokeStyle = palette.plainDry;
            ctx.lineWidth = 1;
            const gx = x + 6 + Math.floor(roll * 14);
            const gy = y + 8 + Math.floor(tileHash(col + 9, row + 41) * 14);
            ctx.beginPath();
            ctx.moveTo(gx, gy + 5);
            ctx.lineTo(gx + 2, gy);
            ctx.lineTo(gx + 4, gy + 5);
            ctx.stroke();
          }
        }
      }
    }

    // Сетка клеток — часть пререндера, не пересчитывается каждый кадр.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let col = 0; col <= map.cols; col++) {
      const x = Math.min(WORLD.width - 0.5, col * TILE) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, WORLD.height);
    }
    for (let row = 0; row <= map.rows; row++) {
      const y = Math.min(WORLD.height - 0.5, row * TILE) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(WORLD.width, y);
    }
    ctx.stroke();
  }

  /** Нарисовать только видимую часть карты. */
  draw(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const visible = camera.visibleWorldRect();
    const left = Math.max(0, Math.floor(visible.x));
    const top = Math.max(0, Math.floor(visible.y));
    const right = Math.min(WORLD.width, Math.ceil(visible.x + visible.width));
    const bottom = Math.min(WORLD.height, Math.ceil(visible.y + visible.height));
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return;
    const dest = camera.worldToScreen(left, top);
    const zoom = camera.currentZoom;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, left, top, width, height, dest.x, dest.y, width * zoom, height * zoom);
  }
}

import type { Camera } from '../camera/camera';
import { RENDER, WORLD } from '../game/constants';
import type { FogGrid } from '../game/fog';

const TILE = WORLD.tileSize;

/**
 * Слой тумана войны (спека §9): сетка видимости рисуется в буфер 120×80
 * (1 пиксель на клетку) и растягивается на видимую часть карты без сглаживания.
 * Пересборка буфера — только при смене ревизии сетки (5 раз/сек), не каждый кадр.
 */
export class FogLayer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private grid: FogGrid | undefined = undefined;
  private revision = -1;

  constructor(cols: number, rows: number) {
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать offscreen-контекст тумана');
    this.canvas = canvas;
    this.ctx = ctx;
    this.image = ctx.createImageData(cols, rows);
  }

  private rebuild(fog: FogGrid): void {
    const data = this.image.data;
    const unknown = RENDER.fogUnknownRgb;
    const explored = RENDER.fogExploredRgb;
    for (let i = 0, p = 0; i < fog.visible.length; i++, p += 4) {
      if (fog.visible[i] === 1) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 0;
      } else if (fog.explored[i] === 1) {
        data[p] = explored[0];
        data[p + 1] = explored[1];
        data[p + 2] = explored[2];
        data[p + 3] = RENDER.fogExploredAlpha;
      } else {
        data[p] = unknown[0];
        data[p + 1] = unknown[1];
        data[p + 2] = unknown[2];
        data[p + 3] = RENDER.fogUnknownAlpha;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
    this.grid = fog;
    this.revision = fog.revision;
  }

  draw(ctx: CanvasRenderingContext2D, camera: Camera, fog: FogGrid): void {
    if (this.grid !== fog || this.revision !== fog.revision) this.rebuild(fog);
    const visible = camera.visibleWorldRect();
    const startCol = Math.min(fog.cols, Math.max(0, Math.floor(visible.x / TILE)));
    const startRow = Math.min(fog.rows, Math.max(0, Math.floor(visible.y / TILE)));
    const endCol = Math.min(fog.cols, Math.max(0, Math.ceil((visible.x + visible.width) / TILE)));
    const endRow = Math.min(fog.rows, Math.max(0, Math.ceil((visible.y + visible.height) / TILE)));
    if (endCol <= startCol || endRow <= startRow) return;

    const zoom = camera.currentZoom;
    const dx = camera.screenX(startCol * TILE);
    const dy = camera.screenY(startRow * TILE);
    const dw = (endCol - startCol) * TILE * zoom;
    const dh = (endRow - startRow) * TILE * zoom;
    const prevSmoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.canvas,
      startCol,
      startRow,
      endCol - startCol,
      endRow - startRow,
      dx,
      dy,
      dw,
      dh,
    );
    ctx.imageSmoothingEnabled = prevSmoothing;
  }
}

import type { Camera } from '../camera/camera';
import { COLORS, RENDER, WORLD } from '../game/constants';
import type { GameMap } from '../game/map';
import { MapLayer } from './mapLayer';

/** Рендерер этапа 1: фон, пререндеренный террейн, рамка мира и подсказка. */
export class Renderer {
  private readonly mapLayer: MapLayer;

  constructor(map: GameMap) {
    this.mapLayer = new MapLayer(map);
  }

  draw(ctx: CanvasRenderingContext2D, camera: Camera, viewportWidth: number, viewportHeight: number): void {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    this.mapLayer.draw(ctx, camera);

    const topLeft = camera.worldToScreen(0, 0);
    const bottomRight = camera.worldToScreen(WORLD.width, WORLD.height);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = RENDER.borderWidth;
    ctx.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);

    ctx.fillStyle = COLORS.hint;
    ctx.font = `${RENDER.hintFontPx}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      'Осада — карта. Стрелки / край экрана — камера, колесо и +/− — зум.',
      RENDER.hintMargin,
      RENDER.hintMargin,
    );
  }
}

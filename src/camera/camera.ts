export interface CameraConfig {
  worldWidth: number;
  worldHeight: number;
  minZoom: number;
  maxZoom: number;
  defaultZoom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/**
 * Камера в мировых координатах: центр вида + зум.
 * Чистая логика без DOM — тестируется в node.
 */
export class Camera {
  private centerX: number;
  private centerY: number;
  private zoom: number;
  private viewport: Viewport = { width: 0, height: 0 };

  constructor(private readonly config: CameraConfig) {
    this.centerX = config.worldWidth / 2;
    this.centerY = config.worldHeight / 2;
    this.zoom = clamp(config.defaultZoom, config.minZoom, config.maxZoom);
  }

  get center(): { x: number; y: number } {
    return { x: this.centerX, y: this.centerY };
  }

  get currentZoom(): number {
    return this.zoom;
  }

  setViewport(width: number, height: number): void {
    this.viewport = { width: Math.max(1, width), height: Math.max(1, height) };
    this.clamp();
  }

  /** Поставить центр камеры в мировую точку (с ограничением границами карты). */
  centerOn(worldX: number, worldY: number): void {
    this.centerX = worldX;
    this.centerY = worldY;
    this.clamp();
  }

  /** Сдвинуть вид на dx/dy в экранных пикселях (перетаскивание/клавиши). */
  panByScreen(dxScreen: number, dyScreen: number): void {
    this.centerX += dxScreen / this.zoom;
    this.centerY += dyScreen / this.zoom;
    this.clamp();
  }

  /**
   * Зум относительно точки экрана (курсора): мировая точка под курсором
   * остаётся на месте.
   */
  zoomAt(screenX: number, screenY: number, factor: number): void {
    const before = this.screenToWorld(screenX, screenY);
    const next = clamp(this.zoom * factor, this.config.minZoom, this.config.maxZoom);
    if (next === this.zoom) return;
    this.zoom = next;
    const after = this.worldToScreen(before.x, before.y);
    // panByScreen(dx) сдвигает центр камеры на +dx/zoom, т.е. содержимое — на -dx экрана.
    this.panByScreen(after.x - screenX, after.y - screenY);
  }

  /** Экранные координаты мировой точки (без аллокаций — для рендера юнитов). */
  screenX(worldX: number): number {
    return (worldX - this.centerX) * this.zoom + this.viewport.width / 2;
  }

  screenY(worldY: number): number {
    return (worldY - this.centerY) * this.zoom + this.viewport.height / 2;
  }

  worldToScreen(worldX: number, worldY: number): { x: number; y: number } {
    return {
      x: this.screenX(worldX),
      y: this.screenY(worldY),
    };
  }

  screenToWorld(screenX: number, screenY: number): { x: number; y: number } {
    return {
      x: (screenX - this.viewport.width / 2) / this.zoom + this.centerX,
      y: (screenY - this.viewport.height / 2) / this.zoom + this.centerY,
    };
  }

  /** Видимый прямоугольник в мировых координатах (для отсечения отрисовки). */
  visibleWorldRect(): { x: number; y: number; width: number; height: number } {
    const halfW = this.viewport.width / 2 / this.zoom;
    const halfH = this.viewport.height / 2 / this.zoom;
    return {
      x: this.centerX - halfW,
      y: this.centerY - halfH,
      width: halfW * 2,
      height: halfH * 2,
    };
  }

  private clamp(): void {
    const halfW = this.viewport.width / 2 / this.zoom;
    const halfH = this.viewport.height / 2 / this.zoom;
    const { worldWidth, worldHeight } = this.config;
    this.centerX =
      halfW * 2 >= worldWidth ? worldWidth / 2 : clamp(this.centerX, halfW, worldWidth - halfW);
    this.centerY =
      halfH * 2 >= worldHeight ? worldHeight / 2 : clamp(this.centerY, halfH, worldHeight - halfH);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

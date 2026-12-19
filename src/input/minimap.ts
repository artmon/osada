import type { Camera } from '../camera/camera';
import { WORLD } from '../game/constants';
import type { HudLayout } from '../game/hud';
import type { ScreenRect } from '../game/types';
import type { World } from '../game/world';
import { hitMinimap } from './hudHit';

/** Экранная точка на миникарте → мировая точка карты (с ограничением границ). */
export function minimapScreenToWorld(
  rect: ScreenRect,
  x: number,
  y: number,
): { x: number; y: number } {
  const nx = rect.width > 0 ? (x - rect.x) / rect.width : 0;
  return {
    x: clamp(nx, 0, 1) * WORLD.width,
    y: clamp(rect.height > 0 ? (y - rect.y) / rect.height : 0, 0, 1) * WORLD.height,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Клик и перетаскивание по миникарте перемещают камеру (спека §10.1):
 * координата точки на миникарте линейно отображается в мир.
 */
export class MinimapInput {
  private dragging = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly getLayout: () => HudLayout,
    private readonly camera: Camera,
    private readonly getWorld: () => World,
  ) {
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('blur', this.onCancel);
    window.addEventListener('pointercancel', this.onCancel);
  }

  destroy(): void {
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('blur', this.onCancel);
    window.removeEventListener('pointercancel', this.onCancel);
  }

  private centerAt(clientX: number, clientY: number): void {
    const bounds = this.canvas.getBoundingClientRect();
    const layout = this.getLayout();
    const target = minimapScreenToWorld(layout.minimap, clientX - bounds.left, clientY - bounds.top);
    this.camera.centerOn(target.x, target.y);
  }

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    if (this.getWorld().outcome !== 'playing') return;
    const bounds = this.canvas.getBoundingClientRect();
    const x = e.clientX - bounds.left;
    const y = e.clientY - bounds.top;
    if (!hitMinimap(this.getLayout(), x, y)) return;
    e.preventDefault();
    this.dragging = true;
    this.centerAt(e.clientX, e.clientY);
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.dragging) return;
    if (this.getWorld().outcome !== 'playing') {
      this.dragging = false;
      return;
    }
    this.centerAt(e.clientX, e.clientY);
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.dragging = false;
  };

  private readonly onCancel = (): void => {
    this.dragging = false;
  };
}

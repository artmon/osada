import type { Camera } from '../camera/camera';
import { INPUT } from '../game/constants';

interface Point {
  x: number;
  y: number;
}

/**
 * Перетаскивание карты правой кнопкой (спека §10.1): карта «прилипает» к курсору,
 * как в картах и редакторах. Короткий клик ПКМ без движения — снятие выделения
 * (onClick), поэтому одно и то же нажатие не может и снять выделение, и утащить карту.
 */
export class CameraPanInput {
  private start: Point | undefined = undefined;
  private last: Point | undefined = undefined;
  private moved = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: Camera,
    private readonly onClick: () => void,
  ) {
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('blur', this.onCancel);
    window.addEventListener('pointercancel', this.onCancel);
  }

  /** Идёт ли перетаскивание (для курсора «grabbing»). */
  get isDragging(): boolean {
    return this.moved;
  }

  destroy(): void {
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('blur', this.onCancel);
    window.removeEventListener('pointercancel', this.onCancel);
  }

  private point(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 2) return;
    e.preventDefault();
    const p = this.point(e);
    this.start = p;
    this.last = p;
    this.moved = false;
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.start || !this.last) return;
    const p = this.point(e);
    if (!this.moved) {
      // Порог тот же, что у рамки выделения: клик не должен дёргать камеру.
      if (Math.hypot(p.x - this.start.x, p.y - this.start.y) <= INPUT.dragThresholdPx) return;
      this.moved = true;
    }
    // Тянем карту за курсором: курсор вправо — камера влево.
    this.camera.panByScreen(this.last.x - p.x, this.last.y - p.y);
    this.last = p;
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button !== 2 || !this.start) return;
    const dragged = this.moved;
    this.cancel();
    if (!dragged) this.onClick();
  };

  private readonly onCancel = (): void => {
    this.cancel();
  };

  private cancel(): void {
    this.start = undefined;
    this.last = undefined;
    this.moved = false;
  }
}

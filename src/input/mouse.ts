import { CAMERA } from '../game/constants';

const DELTA_MODE_LINE = 1;
const DELTA_MODE_PAGE = 2;

/**
 * Привести дельту колеса к пикселям. Браузеры сообщают deltaY в разных единицах:
 * Chrome — пиксели (deltaMode 0), Firefox по умолчанию — строки (1), реже — страницы (2).
 * Без нормализации один щелчок в Firefox зумил бы почти в 100 раз слабее.
 */
export function normalizeWheelDelta(deltaY: number, deltaMode: number, linePx: number, pagePx: number): number {
  if (deltaMode === DELTA_MODE_LINE) return deltaY * linePx;
  if (deltaMode === DELTA_MODE_PAGE) return deltaY * pagePx;
  return deltaY;
}

/** Позиция курсора в экранных (CSS) пикселях и колесо мыши. */
export class Mouse {
  x = 0;
  y = 0;
  private wheelDelta = 0;
  private inside = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    canvas.addEventListener('mousemove', (e) => {
      this.updatePosition(e);
      this.inside = true;
    });
    canvas.addEventListener('mouseenter', (e) => {
      this.updatePosition(e);
      this.inside = true;
    });
    canvas.addEventListener('mouseleave', () => {
      this.inside = false;
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const pagePx = this.canvas.clientHeight > 0 ? this.canvas.clientHeight : 1;
        this.wheelDelta += normalizeWheelDelta(e.deltaY, e.deltaMode, CAMERA.wheelLinePx, pagePx);
        this.updatePosition(e);
      },
      { passive: false },
    );
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get pointerInside(): boolean {
    return this.inside;
  }

  /** Забрать накопленную прокрутку колеса за кадр (в пикселях). */
  consumeWheel(): number {
    const d = this.wheelDelta;
    this.wheelDelta = 0;
    return d;
  }

  private updatePosition(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.x = e.clientX - rect.left;
    this.y = e.clientY - rect.top;
  }
}

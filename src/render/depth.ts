/**
 * Объекты, которые рисуются вперемешку с юнитами по глубине (спека
 * `.claude/grafika-i-animatsii.md` §3.2): кто ниже на экране — тот поверх.
 */
export interface DepthOccluders {
  /** Рисует все ещё не нарисованные объекты, чья нижняя кромка не ниже `worldY`. */
  drawUpTo(ctx: CanvasRenderingContext2D, worldY: number): void;
  /** Рисует всё, что осталось. */
  flush(ctx: CanvasRenderingContext2D): void;
}

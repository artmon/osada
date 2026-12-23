import { SPRITES } from '../../game/constants';

/**
 * Кэш листов атласа по ступеням масштаба: строит лист лениво и держит не больше
 * `SPRITES.atlasCacheSize` ступеней (прошлую использованную и новую).
 */
export class ScaleCache<T> {
  private readonly sheets = new Map<number, T>();
  private lastScale = 0;

  private readonly evictUnused = (_sheet: T, scale: number): void => {
    if (scale !== this.lastScale) this.sheets.delete(scale);
  };

  constructor(private readonly build: (scale: number) => T) {}

  get(scale: number): T {
    let sheet = this.sheets.get(scale);
    if (sheet === undefined) {
      if (this.sheets.size >= SPRITES.atlasCacheSize) this.sheets.forEach(this.evictUnused);
      sheet = this.build(scale);
      this.sheets.set(scale, sheet);
    }
    this.lastScale = scale;
    return sheet;
  }
}

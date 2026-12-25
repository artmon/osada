// Палитра-атлас KayKit: 8×4 ячейки, в каждой вертикальный градиент. Здесь — варианты под сторону.
import { decodePng, encodePng } from './preview.mjs';

export const PALETTE_COLS = 8;
export const PALETTE_ROWS = 4;

/** Копия палитры, где ячейки `cells` залиты градиентом: {'столбец,строка': [верх, …, низ]}. */
export function repaint(texture, cells) {
  const { width, height } = texture;
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const row = (y / height) * PALETTE_ROWS;
      const stops = cells[`${Math.floor((x / width) * PALETTE_COLS)},${Math.floor(row)}`];
      out.set(stops === undefined ? texture.rgb(x, y) : gradient(stops, row % 1), (y * width + x) * 3);
    }
  }
  return encodePng(width, height, out);
}

function gradient(stops, t) {
  const at = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(at));
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * (at - i)));
}

/** Закопчённая копия палитры для горящих построек: темнее и серее, цвет стороны ещё читается. */
export function burnt(png) {
  const texture = decodePng(png);
  const { width, height } = texture;
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = texture.rgb(x, y);
      const grey = (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) * 0.42;
      out.set(rgb.map((v) => Math.round(v * 0.38 + grey * 0.4)), (y * width + x) * 3);
    }
  }
  return encodePng(width, height, out);
}

/**
 * Общая палитра юнитов: занятые ячейки всех исходных палитр переносятся в одну, одинаковые цвета
 * сливаются. Весь отряд рисуется с одной картинкой, цвет стороны — подменой картинки.
 */
export class UnitPalette {
  cells = [];

  /** Номер ячейки с градиентом `stops`; `team` — ячейка, которая перекрашивается под сторону. */
  cell(stops, team) {
    const same = this.cells.findIndex((c) => c.team === team && (team !== undefined || c.stops.every((s, i) => s.every((v, k) => Math.abs(v - stops[i][k]) <= 10))));
    if (same >= 0) return same;
    if (this.cells.length === PALETTE_COLS * PALETTE_ROWS) throw new Error('палитра юнитов переполнена');
    this.cells.push({ stops, team });
    return this.cells.length - 1;
  }

  /** Перевести меш с палитры `texture` на общую. `team`: {'столбец,строка': имя ячейки стороны}. */
  take(mesh, texture, team = {}) {
    const uv = [];
    for (let i = 0; i < mesh.uv.length; i += 2) {
      const col = Math.min(PALETTE_COLS - 1, Math.floor(mesh.uv[i] * PALETTE_COLS));
      const row = Math.min(PALETTE_ROWS - 1, Math.floor(mesh.uv[i + 1] * PALETTE_ROWS));
      const x = Math.floor(((col + 0.5) / PALETTE_COLS) * texture.width);
      const stops = [0.06, 0.28, 0.5, 0.72, 0.94].map((t) => texture.rgb(x, Math.floor(((row + t) / PALETTE_ROWS) * texture.height)));
      const n = this.cell(stops, team[`${col},${row}`]);
      const shade = Math.min(0.94, Math.max(0.06, mesh.uv[i + 1] * PALETTE_ROWS - row));
      uv.push(((n % PALETTE_COLS) + 0.5) / PALETTE_COLS, (Math.floor(n / PALETTE_COLS) + shade) / PALETTE_ROWS);
    }
    return { ...mesh, uv };
  }

  /** Картинка для стороны; `teams`: {имя ячейки стороны: градиент}. */
  png(teams, cellSize = 32) {
    const [width, height] = [PALETTE_COLS * cellSize, PALETTE_ROWS * cellSize * 2];
    const out = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const row = (y / height) * PALETTE_ROWS;
        const item = this.cells[Math.floor(x / cellSize) + PALETTE_COLS * Math.floor(row)];
        if (item === undefined) continue;
        out.set(gradient(item.team === undefined ? item.stops : teams[item.team], row % 1), (y * width + x) * 3);
      }
    }
    return encodePng(width, height, out);
  }
}

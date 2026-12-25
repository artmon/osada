// Палитра-атлас KayKit: 8×4 ячейки, в каждой вертикальный градиент. Здесь — варианты под сторону.
import { encodePng } from './preview.mjs';

export const PALETTE_COLS = 8;
export const PALETTE_ROWS = 4;
/** Свободная ячейка палитры персонажей, занятая цветом стороны. */
export const TEAM_CELL = [0, 3];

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

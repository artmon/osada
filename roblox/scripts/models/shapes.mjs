// Свои low-poly детали в палитре KayKit: то, чего нет в наборе (кусты, цветы, золотая жила).
import { around, compose, normalize, transformPoint, transformVector } from './math.mjs';
import { PALETTE_COLS, PALETTE_ROWS } from './palette.mjs';

/** Повторяемый «случай»: модель должна собираться одинаковой при каждом запуске. */
export function random(seed) {
  let state = seed;
  return (min = 0, max = 1) => {
    state = (state * 16807) % 2147483647;
    return min + ((state % 100000) / 100000) * (max - min);
  };
}

/** Копилка треугольников с плоскими гранями; цвет — ячейка палитры, `shade` 0 (светлый верх) … 1 (тёмный низ). */
export class Shape {
  position = [];
  normal = [];
  uv = [];
  index = [];

  triangle(a, b, c, cell, shades) {
    const u = b.map((v, i) => v - a[i]);
    const v = c.map((w, i) => w - a[i]);
    const n = normalize([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    [a, b, c].forEach((p, i) => {
      this.index.push(this.position.length / 3);
      this.position.push(...p);
      this.normal.push(...n);
      this.uv.push((cell[0] + 0.5) / PALETTE_COLS, (cell[1] + 0.08 + shades[i] * 0.84) / PALETTE_ROWS);
    });
  }

  /** Гранёный шар: икосаэдр, при `detail` = 1 — с одним делением. `jitter` мнёт форму, `size` — полуоси. */
  blob(center, size, cell, { detail = 0, jitter = 0, rand = () => 0, light = 0, dark = 1 } = {}) {
    const g = (1 + Math.sqrt(5)) / 2;
    const base = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]].map(normalize);
    let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]]
      .map((f) => f.map((i) => base[i]));
    for (let d = 0; d < detail; d++) {
      const mid = (a, b) => normalize(a.map((v, i) => (v + b[i]) / 2));
      faces = faces.flatMap(([a, b, c]) => {
        const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
        return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
      });
    }
    const moved = new Map();
    const place = (p) => {
      const key = p.map((v) => v.toFixed(4)).join();
      if (!moved.has(key)) {
        const k = 1 + rand(-jitter, jitter);
        moved.set(key, p.map((v, i) => center[i] + v * size[i] * k));
      }
      return moved.get(key);
    };
    for (const face of faces) {
      const shades = face.map((p) => light + (dark - light) * (0.5 - p[1] / 2));
      this.triangle(...face.map(place), cell, shades);
    }
    return this;
  }

  /** Усечённая пирамида вокруг вертикали: ствол, стебель, самородок. */
  prism(center, bottom, top, height, sides, cell, { turn = 0, light = 0.1, dark = 0.9 } = {}) {
    const ring = (r, y) => Array.from({ length: sides }, (_, i) => {
      const a = turn + (i / sides) * Math.PI * 2;
      return [center[0] + Math.cos(a) * r, center[1] + y, center[2] - Math.sin(a) * r];
    });
    const [low, high] = [ring(bottom, 0), ring(top, height)];
    const cap = [center[0], center[1] + height, center[2]];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      this.triangle(low[i], low[j], high[j], cell, [dark, dark, light]);
      if (top > 0) {
        this.triangle(low[i], high[j], high[i], cell, [dark, light, light]);
        this.triangle(high[i], high[j], cap, cell, [light, light, light]);
      }
    }
    return this;
  }

  /** Брусок с центром `center`; `turn` — поворот вокруг вертикали, `lean` — наклон вокруг X. */
  box(center, size, cell, { turn = 0, lean = 0, light = 0.1, dark = 0.8 } = {}) {
    const matrix = compose(center, around([0, 1, 0], turn));
    const tilt = compose([0, 0, 0], around([1, 0, 0], lean));
    const at = (x, y, z) => transformPoint(matrix, transformPoint(tilt, [x * size[0] / 2, y * size[1] / 2, z * size[2] / 2]));
    const quad = (a, b, c, d, shades) => {
      this.triangle(at(...a), at(...b), at(...c), cell, [shades[0], shades[1], shades[2]]);
      this.triangle(at(...a), at(...c), at(...d), cell, [shades[0], shades[2], shades[3]]);
    };
    const side = [dark, dark, light, light];
    quad([-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], side);
    quad([1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1], side);
    quad([1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1], side);
    quad([-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1], side);
    quad([-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1], [light, light, light, light]);
    quad([-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1], [dark, dark, dark, dark]);
    return this;
  }

  /**
   * Округлое тело вдоль ломаной в плоскости YZ: `rings` — [{ at: [y, z], r: [полуширина X, полувысота] }].
   * `x` — сдвиг вбок, `sides` — сколько граней; концы закрыты.
   */
  loft(rings, cell, { x = 0, sides = 8, light = 0.1, dark = 0.8 } = {}) {
    const circles = rings.map(({ at, r }, i) => {
      const [a, b] = [rings[Math.max(0, i - 1)].at, rings[Math.min(rings.length - 1, i + 1)].at];
      const along = normalize([0, b[0] - a[0], b[1] - a[1]]);
      const up = [0, along[2], -along[1]];
      return Array.from({ length: sides }, (_, k) => {
        const angle = ((k + 0.5) / sides) * Math.PI * 2;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        return { p: [x + c * r[0], at[0] + up[1] * s * r[1], at[1] + up[2] * s * r[1]], shade: light + (dark - light) * (0.5 - (up[1] * s) / 2) };
      });
    });
    const face = (a, b, c) => this.triangle(a.p, c.p, b.p, cell, [a.shade, c.shade, b.shade]);
    for (let i = 0; i + 1 < circles.length; i++) {
      for (let k = 0; k < sides; k++) {
        const n = (k + 1) % sides;
        face(circles[i][k], circles[i + 1][n], circles[i][n]);
        face(circles[i][k], circles[i + 1][k], circles[i + 1][n]);
      }
    }
    for (const [ring, order] of [[circles[0], 1], [circles[circles.length - 1], -1]]) {
      for (let k = 1; k + 1 < sides; k++) (order > 0 ? face(ring[0], ring[k], ring[k + 1]) : face(ring[0], ring[k + 1], ring[k]));
    }
    return this;
  }

  /** Добавить готовый меш набора: сдвиг, поворот вокруг вертикали, общий масштаб. */
  add(mesh, { at = [0, 0, 0], turn = 0, scale = 1 } = {}) {
    const matrix = compose(at, around([0, 1, 0], turn), [scale, scale, scale]);
    const rotation = compose([0, 0, 0], around([0, 1, 0], turn));
    const base = this.position.length / 3;
    for (let i = 0; i < mesh.position.length; i += 3) {
      this.position.push(...transformPoint(matrix, mesh.position.slice(i, i + 3)));
      this.normal.push(...transformVector(rotation, mesh.normal.slice(i, i + 3)));
    }
    this.uv.push(...mesh.uv);
    for (const i of mesh.index) this.index.push(base + i);
    return this;
  }
}

const LEAF = [1, 2];
const GRASS = [0, 2];
const WOOD = [5, 0];
const STONE = [2, 0];
const GOLD = [2, 3];
const WHITE = [1, 0];
const RED = [7, 2];

/** Детали мира в метрах набора: 1 м ≈ высота ёлки. */
export function ownShapes() {
  const shapes = {};
  let rand = random(11);
  shapes.treeRound = new Shape()
    .prism([0, 0, 0], 0.075, 0.05, 0.4, 6, WOOD)
    .blob([0, 0.62, 0], [0.34, 0.32, 0.34], LEAF, { detail: 1, jitter: 0.06, rand })
    .blob([0.2, 0.46, 0.1], [0.2, 0.17, 0.2], LEAF, { jitter: 0.05, rand, light: 0.25 })
    .blob([-0.18, 0.5, -0.1], [0.21, 0.18, 0.21], LEAF, { jitter: 0.05, rand, light: 0.2 });
  rand = random(23);
  shapes.bush = new Shape()
    .blob([0, 0.13, 0], [0.24, 0.2, 0.22], LEAF, { detail: 1, jitter: 0.07, rand })
    .blob([0.21, 0.08, 0.07], [0.15, 0.13, 0.15], LEAF, { jitter: 0.05, rand, light: 0.2 })
    .blob([-0.19, 0.08, -0.06], [0.16, 0.14, 0.15], LEAF, { jitter: 0.05, rand, light: 0.2 });
  const flowers = (seed, petal) => {
    const pick = random(seed);
    const shape = new Shape();
    for (let i = 0; i < 6; i++) {
      const a = i * 2.4 + pick(-0.3, 0.3);
      const r = 0.08 + i * 0.045;
      const at = [Math.cos(a) * r, 0, Math.sin(a) * r];
      const h = pick(0.1, 0.17);
      shape.prism(at, 0.055, 0, h * 0.8, 3, GRASS, { turn: a, light: 0.1, dark: 0.7 });
      shape.blob([at[0], h, at[2]], [0.052, 0.036, 0.052], petal, { light: 0, dark: 0.6 });
    }
    return shape;
  };
  shapes.flowersGold = flowers(5, GOLD);
  shapes.flowersWhite = flowers(17, WHITE);
  shapes.flowersRed = flowers(31, RED);
  shapes.tuft = new Shape();
  for (let i = 0; i < 5; i++) {
    const a = i * 1.26;
    shapes.tuft.prism([Math.cos(a) * 0.06, 0, Math.sin(a) * 0.06], 0.045, 0, 0.13 + (i % 3) * 0.05, 3, GRASS, { turn: a, light: 0, dark: 0.75 });
  }
  rand = random(41);
  shapes.goldRock = new Shape()
    .blob([0, 0.12, 0], [0.42, 0.3, 0.38], STONE, { jitter: 0.14, rand, light: 0.05, dark: 0.8 })
    .blob([0.27, 0.06, 0.2], [0.2, 0.16, 0.19], STONE, { jitter: 0.12, rand, light: 0.05, dark: 0.8 })
    .blob([-0.3, 0.05, -0.16], [0.19, 0.15, 0.2], STONE, { jitter: 0.12, rand, light: 0.05, dark: 0.8 });
  shapes.gold = new Shape();
  for (const [x, y, z, k] of [[0.02, 0.38, 0.06, 0.13], [0.24, 0.28, -0.14, 0.1], [-0.22, 0.28, 0.17, 0.11], [0.3, 0.2, 0.24, 0.09], [-0.32, 0.17, -0.2, 0.09], [0.02, 0.2, 0.36, 0.1]]) {
    shapes.gold.blob([x, y, z], [k, k * 1.15, k], GOLD, { jitter: 0.1, rand, light: 0, dark: 0.8 });
  }
  return shapes;
}

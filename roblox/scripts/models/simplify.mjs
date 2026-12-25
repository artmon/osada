// Упрощение меша: рёбра схлопываются в порядке наименьшей ошибки (квадрики Гарланда — Хекберта).
// Границы цветов палитры и открытые края держатся, нормали считаются заново.
import { normalize } from './math.mjs';
import { PALETTE_COLS, PALETTE_ROWS } from './palette.mjs';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cellOf = (uv) => Math.floor(uv[0] * PALETTE_COLS) + PALETTE_COLS * Math.floor(uv[1] * PALETTE_ROWS);

/** Во сколько раз граница цвета или открытый край важнее обычной плоскости. */
const EDGE_WEIGHT = 4;

function addPlane(q, n, point, weight) {
  const p = [...n, -dot(n, point)];
  for (let i = 0, k = 0; i < 4; i++) for (let j = i; j < 4; j++) q[k++] += p[i] * p[j] * weight;
}

function errorAt(q, [x, y, z]) {
  return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
}

/** Меш не более чем из `target` треугольников (если форма позволяет) с пересчитанными нормалями. */
export function simplify(mesh, target) {
  const points = [];
  const known = new Map();
  const weld = (i) => {
    const p = Array.from(mesh.position.slice(i * 3, i * 3 + 3));
    const key = p.map((v) => Math.round(v * 2e4)).join();
    if (!known.has(key)) {
      known.set(key, points.length);
      points.push(p);
    }
    return known.get(key);
  };
  let faces = [];
  for (let f = 0; f < mesh.index.length; f += 3) {
    const corner = [0, 1, 2].map((k) => mesh.index[f + k]);
    const v = corner.map(weld);
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    faces.push({ v, uv: corner.map((i) => Array.from(mesh.uv.slice(i * 2, i * 2 + 2))) });
  }
  const normalOf = (v) => cross(sub(points[v[1]], points[v[0]]), sub(points[v[2]], points[v[0]]));

  const quadrics = points.map(() => new Float64Array(10));
  const edges = new Map();
  for (const face of faces) {
    const raw = normalOf(face.v);
    const area = Math.hypot(...raw);
    const n = normalize(raw);
    for (const v of face.v) addPlane(quadrics[v], n, points[v], area);
    for (let k = 0; k < 3; k++) {
      const [a, b] = [face.v[k], face.v[(k + 1) % 3]];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push({ a, b, n, cell: cellOf(face.uv[k]) });
    }
  }
  for (const sides of edges.values()) {
    if (sides.length === 2 && sides[0].cell === sides[1].cell) continue;
    for (const { a, b, n } of sides) {
      const along = sub(points[b], points[a]);
      const wall = normalize(cross(along, n));
      const weight = dot(along, along) * EDGE_WEIGHT;
      for (const v of [a, b]) addPlane(quadrics[v], wall, points[v], weight);
    }
  }

  while (faces.length > target) {
    const around = points.map(() => []);
    faces.forEach((face) => face.v.forEach((v) => around[v].push(face)));
    const candidates = [];
    const seen = new Set();
    for (const face of faces) {
      for (let k = 0; k < 3; k++) {
        const [a, b] = [face.v[k], face.v[(k + 1) % 3]];
        for (const [from, to] of [[a, b], [b, a]]) {
          const key = from * points.length + to;
          if (seen.has(key)) continue;
          seen.add(key);
          const p = points[to];
          candidates.push({ from, to, cost: Math.max(0, errorAt(quadrics[from], p) + errorAt(quadrics[to], p)) + 1e-9 * dot(sub(points[from], p), sub(points[from], p)) });
        }
      }
    }
    candidates.sort((x, y) => x.cost - y.cost);
    // За проход схлопываются непересекающиеся рёбра: быстро, а порядок ошибок почти не страдает.
    const locked = new Set();
    let removed = 0;
    let limit = Math.max(1, Math.floor(candidates.length * 0.04));
    for (const { from, to } of candidates) {
      if (limit <= 0 || faces.length - removed <= target) break;
      const ring = around[from];
      if (ring.some((face) => face.v.some((v) => locked.has(v)))) continue;
      const flips = ring.some((face) => {
        if (face.v.includes(to)) return false;
        const before = normalOf(face.v);
        const after = normalOf(face.v.map((v) => (v === from ? to : v)));
        return dot(before, after) <= 0.25 * Math.hypot(...before) * Math.hypot(...after);
      });
      if (flips) continue;
      const uvAt = new Map();
      for (const face of around[to]) uvAt.set(cellOf(face.uv[face.v.indexOf(to)]), face.uv[face.v.indexOf(to)]);
      for (const face of ring) {
        face.v.forEach((v) => locked.add(v));
        if (face.v.includes(to)) {
          face.dead = true;
          removed++;
          continue;
        }
        const k = face.v.indexOf(from);
        face.v[k] = to;
        face.uv[k] = uvAt.get(cellOf(face.uv[k])) ?? face.uv[k];
      }
      for (let i = 0; i < 10; i++) quadrics[to][i] += quadrics[from][i];
      limit--;
    }
    if (removed === 0) break;
    faces = faces.filter((face) => !face.dead);
  }
  return shade(points, faces);
}

/** Сглаженные нормали с изломом: грани, расходящиеся сильнее `crease`, остаются острыми. */
function shade(points, faces, crease = Math.cos(0.9)) {
  const raw = faces.map(({ v }) => cross(sub(points[v[1]], points[v[0]]), sub(points[v[2]], points[v[0]])));
  const unit = raw.map(normalize);
  const around = points.map(() => []);
  faces.forEach((face, f) => face.v.forEach((v) => around[v].push(f)));
  const out = { position: [], normal: [], uv: [], index: [] };
  const seen = new Map();
  faces.forEach((face, f) => {
    face.v.forEach((v, k) => {
      const sum = [0, 0, 0];
      for (const g of around[v]) if (dot(unit[f], unit[g]) > crease) raw[g].forEach((x, i) => (sum[i] += x));
      const normal = normalize(sum);
      const key = [v, ...normal.map((x) => Math.round(x * 50)), ...face.uv[k].map((x) => Math.round(x * 4000))].join();
      if (!seen.has(key)) {
        seen.set(key, out.position.length / 3);
        out.position.push(...points[v]);
        out.normal.push(...normal);
        out.uv.push(...face.uv[k]);
      }
      out.index.push(seen.get(key));
    });
  });
  return out;
}

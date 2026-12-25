// Матрицы 4×4 по столбцам (как в glTF) и кватернионы [x, y, z, w].

export function compose(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

export function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

export function transformPoint(m, p) {
  return [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
}

export function transformVector(m, p) {
  return [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2]);
}

export function slerp(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = dot < 0 ? -1 : 1;
  dot = Math.min(1, dot * sign);
  const angle = Math.acos(dot);
  const ka = angle < 1e-4 ? 1 - t : Math.sin((1 - t) * angle) / Math.sin(angle);
  const kb = (angle < 1e-4 ? t : Math.sin(t * angle) / Math.sin(angle)) * sign;
  return normalize(a.map((v, i) => v * ka + b[i] * kb));
}

export function normalize(v) {
  const size = Math.hypot(...v) || 1;
  return v.map((x) => x / size);
}

/** Кватернион поворота матрицы без масштаба. */
export function quaternionOf(m) {
  const [m00, m10, m20, , m01, m11, m21, , m02, m12, m22] = m;
  const trace = m00 + m11 + m22;
  let q;
  if (trace > 0) q = [m21 - m12, m02 - m20, m10 - m01, 1 + trace];
  else if (m00 > m11 && m00 > m22) q = [1 + m00 - m11 - m22, m01 + m10, m02 + m20, m21 - m12];
  else if (m11 > m22) q = [m01 + m10, 1 + m11 - m00 - m22, m12 + m21, m02 - m20];
  else q = [m02 + m20, m12 + m21, 1 + m22 - m00 - m11, m10 - m01];
  return normalize(q);
}

/** Поворот вокруг оси на угол, кватернион. */
export function around(axis, angle) {
  return [...axis.map((v) => v * Math.sin(angle / 2)), Math.cos(angle / 2)];
}

/** Матрица поворота вокруг оси `axis`, проходящей через точку `point`. */
export function turnAt(point, axis, angle) {
  return multiply(compose(point, around(axis, angle)), compose(point.map((v) => -v)));
}

/** Кратчайший поворот направления `from` в направление `to` вокруг точки `point`. */
export function swingAt(point, from, to) {
  const [a, b] = [normalize(from), normalize(to)];
  const axis = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const size = Math.hypot(...axis);
  if (size < 1e-6) return compose();
  return turnAt(point, normalize(axis), Math.atan2(size, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
}

/** Матрица, у которой оси X, Y, Z смотрят в заданные стороны (ортогональные), а начало — в точке. */
export function basis(point, x, y, z) {
  return [...x, 0, ...y, 0, ...z, 0, ...point, 1];
}

// Программный растеризатор: посмотреть модель до загрузки в Roblox. Без зависимостей.
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { compose, normalize, transformPoint, transformVector } from './math.mjs';

export function decodePng(buffer) {
  let at = 8;
  const idat = [];
  let width, height, colorType, bitDepth, palette;
  while (at < buffer.length) {
    const size = buffer.readUInt32BE(at);
    const kind = buffer.toString('latin1', at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + size);
    if (kind === 'IHDR') [width, height, bitDepth, colorType] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9]];
    if (kind === 'PLTE') palette = data;
    if (kind === 'IDAT') idat.push(data);
    at += size + 12;
  }
  if (bitDepth !== 8) throw new Error(`PNG: глубина ${bitDepth} не поддержана`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const add = [0, a, b, (a + b) >> 1, paeth][filter];
      out[y * stride + x] = raw[y * (stride + 1) + 1 + x] + add;
    }
  }
  const rgb = (x, y) => {
    const i = y * stride + x * channels;
    if (colorType === 3) return [palette[out[i] * 3], palette[out[i] * 3 + 1], palette[out[i] * 3 + 2]];
    return channels < 3 ? [out[i], out[i], out[i]] : [out[i], out[i + 1], out[i + 2]];
  };
  return { width, height, rgb };
}

export function encodePng(width, height, rgb) {
  const raw = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** `items`: [{mesh, matrix, texture}]; камера смотрит сверху-спереди. Возвращает PNG. */
export function render(items, { width = 1200, height = 500, center = [0, 1, 0], scale = 100, yaw = 0.6, pitch = 0.6 }) {
  const color = Buffer.alloc(width * height * 3, 90);
  const depth = new Float32Array(width * height).fill(-Infinity);
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const view = (p) => {
    const d = p.map((v, i) => v - center[i]);
    const x = d[0] * cy - d[2] * sy;
    const z = d[0] * sy + d[2] * cy;
    return [width / 2 + x * scale, height / 2 - (d[1] * cp - z * sp) * scale, d[1] * sp + z * cp];
  };
  const light = normalize([0.5, 0.9, 0.6]);
  for (const { mesh, matrix = compose(), texture } of items) {
    const vertex = (i) => {
      const at = (array, w) => Array.from(array.slice(i * w, (i + 1) * w));
      return { s: view(transformPoint(matrix, at(mesh.position, 3))), n: transformVector(matrix, at(mesh.normal, 3)), uv: at(mesh.uv, 2) };
    };
    for (let f = 0; f < mesh.index.length; f += 3) {
      const [a, b, c] = [vertex(mesh.index[f]), vertex(mesh.index[f + 1]), vertex(mesh.index[f + 2])];
      const area = (b.s[0] - a.s[0]) * (c.s[1] - a.s[1]) - (b.s[1] - a.s[1]) * (c.s[0] - a.s[0]);
      if (area >= 0) continue;
      const range = (k, limit) => [Math.max(0, Math.floor(Math.min(a.s[k], b.s[k], c.s[k]))), Math.min(limit - 1, Math.ceil(Math.max(a.s[k], b.s[k], c.s[k])))];
      const [x0, x1] = range(0, width);
      const [y0, y1] = range(1, height);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const wb = ((x - a.s[0]) * (c.s[1] - a.s[1]) - (y - a.s[1]) * (c.s[0] - a.s[0])) / area;
          const wc = ((b.s[0] - a.s[0]) * (y - a.s[1]) - (b.s[1] - a.s[1]) * (x - a.s[0])) / area;
          const wa = 1 - wb - wc;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const mix = (k, w) => a[k][w] * wa + b[k][w] * wb + c[k][w] * wc;
          const z = mix('s', 2);
          const i = y * width + x;
          if (z <= depth[i]) continue;
          depth[i] = z;
          const lit = 0.45 + 0.6 * Math.max(0, mix('n', 0) * light[0] + mix('n', 1) * light[1] + mix('n', 2) * light[2]);
          const clamp = (v, max) => Math.min(max - 1, Math.max(0, Math.floor(v * max)));
          const rgb = texture.rgb(clamp(mix('uv', 0), texture.width), clamp(mix('uv', 1), texture.height));
          for (let k = 0; k < 3; k++) color[i * 3 + k] = Math.min(255, rgb[k] * lit);
        }
      }
    }
  }
  return encodePng(width, height, color);
}

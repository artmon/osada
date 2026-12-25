// Рисованная земля: светлый бесшовный узор мягкими мазками. Цвет задаёт оттенок слота Terrain,
// поэтому одна картинка служит траве, тропе, песку и лесной подстилке.
import { encodePng } from './preview.mjs';
import { random } from './shapes.mjs';

const SIZE = 512;
const BASE = 226;

export function groundTexture() {
  const light = new Float32Array(SIZE * SIZE).fill(BASE);
  const rand = random(97);
  // Крупные пятна: едва заметная неровность тона.
  for (let i = 0; i < 26; i++) stroke(light, rand(0, SIZE), rand(0, SIZE), rand(40, 90), rand(30, 70), rand(0, Math.PI), rand(-9, 9), 1);
  // Мазки кистью: короткие, с чётким краем — рисованный вид, а не шум.
  for (let i = 0; i < 150; i++) stroke(light, rand(0, SIZE), rand(0, SIZE), rand(9, 20), rand(3, 6), rand(-0.5, 0.5), i % 3 === 0 ? -15 : 12, 0.3);
  const rgb = Buffer.alloc(SIZE * SIZE * 3);
  light.forEach((v, i) => rgb.fill(Math.max(0, Math.min(255, Math.round(v))), i * 3, i * 3 + 3));
  return encodePng(SIZE, SIZE, rgb);
}

/** Овальный мазок с заворотом через край; `soft` — доля радиуса, на которой он гаснет. */
function stroke(light, cx, cy, rx, ry, angle, delta, soft) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const reach = Math.ceil(Math.max(rx, ry));
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const d = Math.hypot((dx * cos + dy * sin) / rx, (dy * cos - dx * sin) / ry);
      if (d >= 1) continue;
      const x = (Math.floor(cx) + dx + SIZE) % SIZE;
      const y = (Math.floor(cy) + dy + SIZE) % SIZE;
      light[y * SIZE + x] += delta * Math.min(1, (1 - d) / soft);
    }
  }
}

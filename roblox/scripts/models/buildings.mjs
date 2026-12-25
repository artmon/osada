// Постройки, которых нет в наборе целиком: каждая собирается в один меш из деталей KayKit и своих.
// Фасад смотрит на +Z; 1 клетка карты у построек 2×2 — примерно 0,75 м, у одноклеточных — 1 м.
import { random, Shape } from './shapes.mjs';

const TEAM = [0, 3];
const WOOD = [5, 0];
const TIMBER = [6, 0];
const STONE = [2, 0];
const STONE_DARK = [3, 0];
const SHADE = [4, 0];
const PLASTER = [5, 3];
const HAY = [2, 3];
const HIDE = [2, 1];
const HIDE_DARK = [7, 3];

function whole(parts) {
  const shape = new Shape();
  for (const part of parts) shape.add(part, { at: part.at });
  return shape;
}

/** Лошадь в загоне: видна сверху целиком; `turn` = 0 — мордой к +Z. */
function horse(shape, at, turn, hide, mane) {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const place = (x, y, z) => [at[0] + x * cos + z * sin, y, at[1] - x * sin + z * cos];
  const part = (x, y, z, size, cell, lean = 0) => shape.box(place(x, y, z), size, cell, { turn, lean, light: 0.05, dark: 0.75 });
  for (const x of [-0.05, 0.05]) for (const z of [-0.13, 0.13]) part(x, 0.08, z, [0.045, 0.16, 0.05], mane);
  part(0, 0.23, 0, [0.16, 0.17, 0.38], hide);
  part(0, 0.35, 0.2, [0.095, 0.24, 0.12], hide, 0.5);
  part(0, 0.46, 0.31, [0.09, 0.1, 0.19], hide, 0.35);
  part(0, 0.43, 0.4, [0.08, 0.07, 0.05], PLASTER, 0.35);
  part(0, 0.4, 0.15, [0.035, 0.24, 0.05], mane, 0.5);
  part(0, 0.22, -0.21, [0.05, 0.2, 0.05], mane, 0.25);
  for (const x of [-0.03, 0.03]) part(x, 0.54, 0.25, [0.026, 0.055, 0.03], hide);
}

function hay(shape, x, y, z, turn) {
  shape.box([x, y + 0.07, z], [0.24, 0.14, 0.15], HAY, { turn });
  shape.box([x, y + 0.07, z], [0.03, 0.146, 0.156], TIMBER, { turn });
}

/** Двускатная крыша цвета стороны вдоль X: доски двух оттенков, коньковый брус и обвязка торцов. */
function roof(shape, { ridge, eave, middle, half, length }) {
  const slope = Math.atan2(ridge - eave, half);
  const run = Math.hypot(ridge - eave, half);
  const planks = 9;
  for (const side of [-1, 1]) {
    const [y, z] = [(ridge + eave) / 2, middle + (side * half) / 2];
    for (let i = 0; i < planks; i++) {
      const x = ((i + 0.5) / planks - 0.5) * length;
      const tone = (i % 3) * 0.16;
      shape.box([x, y + (i % 2) * 0.012, z], [length / planks + 0.004, 0.05, run + 0.04], TEAM, { lean: side * slope, light: tone, dark: tone + 0.45 });
    }
    for (const end of [-1, 1]) shape.box([(end * length) / 2, y + 0.015, z], [0.07, 0.09, run + 0.06], WOOD, { lean: side * slope });
  }
  shape.box([0, ridge + 0.03, middle], [length + 0.08, 0.075, 0.09], WOOD);
}

function stable(kit) {
  const shape = new Shape();
  const [front, back] = [-0.02, -0.7];
  const middle = (front + back) / 2;
  shape.box([0, 0.03, middle], [1.42, 0.06, 0.8], STONE);
  // Стены и темнота внутри: стойла читаются как проёмы.
  shape.box([0, 0.33, back + 0.05], [1.3, 0.56, 0.08], PLASTER);
  shape.box([0, 0.33, back + 0.12], [1.24, 0.54, 0.04], SHADE);
  for (const side of [-1, 1]) {
    shape.box([side * 0.63, 0.33, middle], [0.07, 0.56, 0.66], PLASTER);
    shape.box([side * 0.67, 0.33, middle], [0.03, 0.06, 0.66], TIMBER);
    for (let step = 0; step < 4; step++) shape.box([side * 0.63, 0.63 + step * 0.09, middle], [0.06, 0.1, 0.7 - step * 0.18], PLASTER);
  }
  for (const x of [-0.64, -0.215, 0.215, 0.64]) shape.box([x, 0.33, front], [0.085, 0.6, 0.085], WOOD);
  shape.box([0, 0.6, front], [1.38, 0.08, 0.1], WOOD);
  for (const x of [-0.43, 0, 0.43]) for (const y of [0.14, 0.23]) shape.box([x, y, front], [0.35, 0.05, 0.04], TIMBER);
  roof(shape, { ridge: 1.02, eave: 0.56, middle, half: 0.45, length: 1.5 });
  // Загон с двумя лошадьми, сеном и поилкой.
  for (const x of [-0.7, -0.24, 0.24, 0.7]) shape.box([x, 0.13, 0.74], [0.055, 0.26, 0.055], WOOD);
  for (const x of [-0.47, 0.47]) for (const y of [0.1, 0.19]) shape.box([x, y, 0.74], [0.46, 0.035, 0.03], TIMBER);
  for (const side of [-1, 1]) for (const y of [0.1, 0.19]) shape.box([side * 0.7, y, 0.38], [0.03, 0.035, 0.72], TIMBER);
  horse(shape, [-0.22, 0.32], 1.15, HIDE, HIDE_DARK);
  horse(shape, [0.38, 0.4], -0.35, HIDE_DARK, SHADE);
  hay(shape, -0.53, 0, 0.6, 0.35);
  hay(shape, -0.33, 0, 0.63, -0.15);
  for (const part of kit('barrel')) shape.add(part, { at: [0.6, 0, 0.12], scale: 0.9 });
  return shape;
}

function workshop(kit) {
  const shape = new Shape();
  for (const part of kit('building_blacksmith_blue')) shape.add(part, { at: [0.06, 0.01, -0.12] });
  // Готовая катапульта во дворе: по ней здание узнают с игровой камеры.
  const turn = 0.5;
  for (const part of kit('building_tower_catapult_blue')) {
    if (!part.name.startsWith('catapult')) continue;
    const arm = part.name.startsWith('catapult_arm');
    const y = arm ? part.at[1] : 0;
    const z = arm ? part.at[2] : 0;
    const k = 0.72;
    shape.add(part, { at: [-0.42 + Math.sin(turn) * z * k, 0.02 + y * k, 0.55 + Math.cos(turn) * z * k], turn, scale: k });
  }
  for (const part of kit('resource_lumber')) shape.add(part, { at: [0.52, 0, 0.6], turn: 0.25, scale: 0.75 });
  return shape;
}

function mine(kit) {
  const shape = new Shape();
  for (const part of kit('building_mine_blue')) shape.add(part, { at: part.at });
  const rand = random(7);
  for (const [x, y, z, k] of [[-0.34, 0.92, 0.2, 0.13], [0.42, 0.86, 0.05, 0.14], [0.06, 1.12, -0.2, 0.12], [0.62, 0.34, 0.5, 0.11], [-0.62, 0.5, 0.36, 0.11], [-0.5, 0.95, -0.4, 0.12]]) {
    shape.blob([x, y, z], [k, k * 1.15, k], HAY, { jitter: 0.1, rand, light: 0, dark: 0.8 });
  }
  for (const part of kit('flag_blue')) shape.add(part, { at: [0.2, 1.0, 0.0], turn: -Math.PI / 2, scale: 3 });
  return shape;
}

/** Угловой столб стены и столб у ворот: 1 м — ширина клетки. */
function wallPost() {
  const shape = new Shape();
  shape.box([0, 0.09, 0], [0.62, 0.18, 0.62], STONE_DARK, { light: 0, dark: 0.6 });
  shape.box([0, 0.42, 0], [0.52, 0.6, 0.52], STONE);
  shape.box([0, 0.72, 0], [0.62, 0.1, 0.62], STONE, { light: 0, dark: 0.5 });
  for (const x of [-1, 1]) for (const z of [-1, 1]) shape.box([x * 0.23, 0.83, z * 0.23], [0.16, 0.14, 0.16], STONE, { light: 0, dark: 0.5 });
  return shape;
}

/** Обломки одноклеточной постройки: камни и сломанные брёвна. */
function rubble() {
  const shape = new Shape();
  const rand = random(19);
  for (const [x, z, k] of [[-0.24, 0.1, 0.2], [0.18, -0.16, 0.23], [0.3, 0.22, 0.14], [-0.12, -0.3, 0.15], [0.02, 0.32, 0.12], [-0.38, -0.12, 0.1]]) {
    shape.blob([x, k * 0.35, z], [k, k * 0.75, k * 0.9], STONE, { jitter: 0.16, rand, light: 0.1, dark: 0.9 });
  }
  shape.box([0.02, 0.16, 0.05], [0.07, 0.07, 0.8], TIMBER, { turn: 0.7, lean: 0.22 });
  shape.box([-0.1, 0.12, -0.04], [0.06, 0.06, 0.62], WOOD, { turn: -0.9, lean: -0.18 });
  return shape;
}

export function buildingShapes(kit) {
  return {
    stable: stable(kit),
    workshop: workshop(kit),
    mine: mine(kit),
    tower: whole(kit('building_tower_A_blue')),
    wallPost: wallPost(),
    stageA: whole(kit('building_stage_A')),
    stageB: whole(kit('building_stage_B')),
    stageC: whole(kit('building_stage_C')),
    scaffolding: whole(kit('building_scaffolding')),
    ruins: whole(kit('building_destroyed')),
    rubble: rubble(),
  };
}

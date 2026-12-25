// Пять юнитов игры: из каких мешей собраны и как двигаются (спека `roblox-grafika.md` §4).
// Люди — персонажи KayKit с их анимациями, лук, молот, конь и катапульта — свои.
// Всё в осях набора: лицом к +Z, метры; поза детали — матрица, переводящая её меш в место на юните.
import { join } from 'node:path';
import { readGltf, readPrimitive } from './gltf.mjs';
import { around, basis, compose, multiply, normalize, swingAt, transformPoint, transformVector, turnAt } from './math.mjs';
import { UnitPalette } from './palette.mjs';
import { decodePng } from './preview.mjs';
import { invertRigid, mergeMeshes, moveMesh, readBody, readSkeleton } from './rig.mjs';
import { Shape } from './shapes.mjs';
import { simplify } from './simplify.mjs';

const TAU = Math.PI * 2;
/** Фаза удара или вылета снаряда в цикле атаки — `FX.releasePhase` в `src/game/constants.ts`. */
const RELEASE = { melee: 0.5, archer: 0.7, siege: 0.55 };
/** Голова набора велика для взгляда сверху: корпуса и оружия за ней не видно. */
const HEAD_SCALE = 0.88;

const BONES = {
  hips: 'Body', spine: 'Body', chest: 'Body', head: 'Head',
  ...Object.fromEntries(['l', 'r'].flatMap((s) => {
    const side = s.toUpperCase();
    return [
      [`upperarm.${s}`, `ArmUp${side}`],
      ...['lowerarm', 'wrist', 'hand', 'handslot'].map((bone) => [`${bone}.${s}`, `ArmLow${side}`]),
      ...['upperleg', 'lowerleg', 'foot', 'toes'].map((bone) => [`${bone}.${s}`, `Leg${side}`]),
    ];
  })),
};
/** Кость, за которой деталь следует целиком. */
const PIVOT = {
  Body: 'chest', Head: 'head', ArmUpL: 'upperarm.l', ArmLowL: 'lowerarm.l', ArmUpR: 'upperarm.r', ArmLowR: 'lowerarm.r', LegL: 'lowerleg.l', LegR: 'lowerleg.r',
};
const LIMBS = Object.keys(PIVOT);
const armBones = (s) => ['upperarm', 'lowerarm', 'wrist', 'hand', 'handslot'].map((bone) => `${bone}.${s}`);
const legBones = (s) => ['upperleg', 'lowerleg', 'foot', 'toes'].map((bone) => `${bone}.${s}`);

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const smooth = (t) => t * t * (3 - 2 * t);
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const originOf = (m) => [m[12], m[13], m[14]];
const shift = (x, y, z) => compose([x, y, z]);
const chain = (...matrices) => matrices.reduce(multiply);

/** Значение по ключам [[фаза, число или вектор], …] с плавным ходом между ними. */
function keyed(keys, t, ease = smooth) {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
  const [[t0, a], [t1, b]] = [keys[i], keys[i + 1]];
  const k = ease(clamp01((t - t0) / (t1 - t0)));
  return Array.isArray(a) ? mix(a, b, k) : a + (b - a) * k;
}

/** Предмет в точке `point`: его ось Y смотрит вдоль `dir`, ось X — ближе к `side`. */
function aim(point, dir, side) {
  const y = normalize(dir);
  const z = normalize(cross(side, y));
  return basis(point, cross(y, z), y, z);
}

function bend(pose, bones, matrix) {
  for (const bone of bones) pose.set(bone, multiply(matrix, pose.get(bone)));
}

/** Рука тянется кистью в точку `target`; локоть отводится в сторону `hint`. */
function reach(pose, side, target, hint) {
  const [shoulder, elbow, hand] = ['upperarm', 'lowerarm', 'handslot'].map((bone) => originOf(pose.get(`${bone}.${side}`)));
  const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const [a, b] = [dist(shoulder, elbow), dist(elbow, hand)];
  const dir = normalize(target.map((v, i) => v - shoulder[i]));
  const d = Math.min((a + b) * 0.995, Math.max(Math.abs(a - b) * 1.05, dist(target, shoulder)));
  const along = (a * a - b * b + d * d) / (2 * d);
  const off = Math.sqrt(Math.max(0, a * a - along * along));
  const lean = hint[0] * dir[0] + hint[1] * dir[1] + hint[2] * dir[2];
  const out = normalize(hint.map((v, i) => v - dir[i] * lean));
  const newElbow = shoulder.map((v, i) => v + dir[i] * along + out[i] * off);
  const newHand = shoulder.map((v, i) => v + dir[i] * d);
  bend(pose, armBones(side), swingAt(shoulder, elbow.map((v, i) => v - shoulder[i]), newElbow.map((v, i) => v - shoulder[i])));
  const moved = originOf(pose.get(`handslot.${side}`));
  bend(pose, armBones(side).slice(1), swingAt(newElbow, moved.map((v, i) => v - newElbow[i]), newHand.map((v, i) => v - newElbow[i])));
}

/** Фаза цикла 0..1 → доля анимации набора: удар набора в момент `hit` попадает в фазу `release`. */
const warped = (hit, release = RELEASE.melee, from = 0, to = 1) => (t) => (t < release ? from + (hit - from) * (t / release) : hit + (to - hit) * ((t - release) / (1 - release)));

export function buildUnits(src) {
  const palette = new UnitPalette();
  const load = (file) => {
    const doc = readGltf(join(src, 'adventurers', file));
    const view = doc.json.bufferViews[doc.json.images[0].bufferView];
    const texture = decodePng(Buffer.from(doc.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)));
    return { doc, texture };
  };
  const [knight, rogue, barbarian] = ['Knight.glb', 'Rogue_Hooded.glb', 'Barbarian.glb'].map(load);
  const skeleton = readSkeleton(knight.doc);

  /** Меши персонажа: {деталь: меш}; `budget` — сколько треугольников оставить детали. */
  const body = ({ doc, texture }, { team, attach = {}, budget }) => {
    const parts = readBody(doc, { bones: BONES, attach });
    const meshOf = ([name, limit]) => {
      const mesh = simplify(palette.take(parts[name], texture, team[name]), limit);
      if (!name.startsWith('Head')) return [name, mesh];
      const at = originOf(skeleton.bindOf('head'));
      return [name, moveMeshScaled(mesh, at, HEAD_SCALE)];
    };
    const { Cape: cape, ...rest } = Object.fromEntries(Object.entries(budget).map(meshOf));
    // Плащ упрощается отдельно: вместе с корпусом его тонкий край вытягивается в шип.
    return cape === undefined ? rest : { ...rest, Body: mergeMeshes([rest.Body, cape]) };
  };
  /** Вещь набора в осях кисти: рукоять в нуле, вверх по +Y. */
  const item = ({ doc, texture }, name, team, limit) => {
    const node = doc.json.nodes.find((n) => n.name === name);
    return moveMesh(simplify(palette.take(readPrimitive(doc, node.mesh), texture, team), limit), compose(node.translation, node.rotation));
  };

  const paint = (...stops) => {
    const n = palette.cell(stops.length === 5 ? stops : [0, 1, 2, 3, 4].map((i) => mix(stops[0], stops[1], i / 4)));
    return [n % 8, Math.floor(n / 8)];
  };
  const teamCell = (() => {
    const n = palette.cell([], 'team');
    return [n % 8, Math.floor(n / 8)];
  })();
  const WOOD = paint([190, 124, 78], [112, 66, 42]);
  const TIMBER = paint([150, 94, 60], [84, 50, 34]);
  const IRON = paint([176, 186, 194], [92, 102, 112]);
  const DARK = paint([74, 62, 56], [34, 28, 28]);
  const STONE = paint([186, 184, 176], [108, 106, 104]);
  const STRAW = paint([255, 222, 116], [206, 146, 48]);
  const HIDE = paint([196, 126, 78], [122, 70, 44]);
  const CREAM = paint([250, 238, 214], [206, 184, 150]);

  const meshes = {};
  const units = {};
  const put = (prefix, parts) => {
    for (const [name, mesh] of Object.entries(parts)) meshes[prefix + name] = mesh;
  };

  // --- Люди -------------------------------------------------------------------------------------

  const limbMatrix = (pose, name) => multiply(pose.get(PIVOT[name]), skeleton.inverseOf(PIVOT[name]));
  const clipPose = (name) => (t) => skeleton.pose(name, t);
  /**
   * Юнит-человек. `held`: {деталь: { mesh, place(pose, фаза, клип) }} — предметы в руках;
   * `clips`: {клип: [кадров, поза от фазы, цикл ли]}.
   */
  const human = (prefix, held, clips) => ({
    parts: [...LIMBS.map((name) => ({ name, mesh: prefix + name })), ...Object.entries(held).map(([name, { mesh }]) => ({ name, mesh }))],
    clips: Object.fromEntries(Object.entries(clips).map(([clip, [frames, poseAt, loop = true]]) => [clip, {
      frames, loop,
      at: (t) => {
        const pose = poseAt(t);
        return [...LIMBS.map((name) => limbMatrix(pose, name)), ...Object.values(held).map(({ place }) => place(pose, t, clip))];
      },
    }])),
  });
  const inHand = (side) => (pose) => pose.get(`handslot.${side}`);

  put('knight', body(knight, {
    team: { Body: { '3,0': 'team', '0,1': 'team' }, Cape: { '0,1': 'team' }, Head: { '3,0': 'team' } },
    attach: { Knight_Cape: 'Cape' },
    budget: { Body: 290, Cape: 50, Head: 120, ArmUpL: 46, ArmLowL: 84, ArmUpR: 46, ArmLowR: 84, LegL: 84, LegR: 84 },
  }));
  // Под шлемом видно только лицо: затылок и темя убраны, иначе после упрощения они торчат наружу.
  const headAt = originOf(skeleton.bindOf('head'));
  const helmet = moveMesh(item(knight, 'Knight_Helmet', { '3,0': 'team' }, 270), skeleton.bindOf('head'));
  meshes.knightHead = mergeMeshes([keepFaces(meshes.knightHead, ([, y, z]) => z > 0.12 && y < headAt[1] + 0.62), moveMeshScaled(helmet, headAt, HEAD_SCALE)]);
  meshes.sword = item(knight, '1H_Sword', {}, 90);
  meshes.shield = item(knight, 'Badge_Shield', { '5,1': 'team', '6,1': 'team' }, 120);
  units.infantry = human('knight', { Weapon: { mesh: 'sword', place: inHand('r') }, Shield: { mesh: 'shield', place: inHand('l') } }, {
    idle: [8, clipPose('Idle')],
    walk: [16, clipPose('Running_B')],
    attack: [20, (t) => skeleton.pose('1H_Melee_Attack_Slice_Diagonal', warped(0.42, RELEASE.melee, 0.06, 1)(t))],
    attack2: [20, (t) => skeleton.pose('1H_Melee_Attack_Chop', warped(0.58, RELEASE.melee, 0.06, 1)(t))],
    death: [14, clipPose('Death_A'), false],
  });

  put('archer', body(rogue, {
    team: { Body: { '1,1': 'team' }, Cape: { '1,1': 'team' }, Head: { '1,1': 'team' }, ArmUpL: { '1,1': 'team' }, ArmUpR: { '1,1': 'team' }, ArmLowL: { '1,1': 'team' }, ArmLowR: { '1,1': 'team' } },
    attach: { Rogue_Cape: 'Cape' },
    budget: { Body: 290, Cape: 50, Head: 340, ArmUpL: 50, ArmLowL: 80, ArmUpR: 50, ArmLowR: 80, LegL: 76, LegR: 76 },
  }));
  /** Колчан за правым плечом: место верха и направление стрел в позе привязки. */
  const QUIVER_AT = [-0.13, 1.12, -0.33];
  const QUIVER_DIR = normalize([-0.34, 0.92, -0.12]);
  const quiverDoc = readGltf(join(src, 'adventurers/quiver.gltf'));
  const quiver = simplify(palette.take(readPrimitive(quiverDoc, 0), rogue.texture, { '1,1': 'team' }), 110);
  meshes.archerBody = mergeMeshes([meshes.archerBody, moveMesh(quiver, aim(QUIVER_AT.map((v, i) => v - QUIVER_DIR[i] * 0.22), QUIVER_DIR, [1, 0, 0]))]);
  // Лук: рукоять в нуле, плечи вдоль Y, стрела летит к +Z.
  const bow = new Shape();
  const limb = (sign) => bow.loft([[0, 0.02, 0.042], [0.22, 0.05, 0.04], [0.44, -0.02, 0.034], [0.62, -0.17, 0.024], [0.7, -0.17, 0.02]].map(([y, z, r]) => ({ at: [y * sign, z], r: [r, r] })), WOOD, { sides: 5, light: 0, dark: 0.7 });
  limb(1);
  limb(-1);
  bow.box([0, 0, 0.02], [0.1, 0.18, 0.1], DARK);
  bow.box([0, 0, -0.17], [0.014, 1.3, 0.014], CREAM, { light: 0, dark: 0.2 });
  meshes.bow = bow;
  // Стрела: пятка в нуле, летит вдоль +Y.
  const arrow = new Shape();
  arrow.box([0, 0.36, 0], [0.032, 0.72, 0.032], CREAM);
  arrow.prism([0, 0.7, 0], 0.055, 0, 0.14, 4, IRON);
  arrow.box([0, 0.08, 0], [0.13, 0.15, 0.012], teamCell, { light: 0, dark: 0.5 });
  arrow.box([0, 0.08, 0], [0.012, 0.15, 0.13], teamCell, { light: 0, dark: 0.5 });
  meshes.arrow = arrow;

  const TORSO_TURN = -0.85;
  const upper = ['chest', 'spine', ...armBones('l'), ...armBones('r')];
  const RIGHT_HAND = [
    [0, [-0.42, 0.95, -0.16]], [0.16, [-0.22, 1.5, -0.34]], [0.2, [-0.22, 1.52, -0.32]], [0.36, [0.03, 1.12, 0.44]],
    [0.6, [-0.12, 1.16, 0.0]], [0.7, [-0.13, 1.16, -0.03]], [0.76, [-0.38, 1.12, -0.3]], [1, [-0.42, 0.95, -0.16]],
  ];
  /** Натянул — выстрелил — достал стрелу: корпус боком, левая рука вытянута к цели. */
  const shoot = (t) => {
    const pose = skeleton.pose('Idle', 0);
    bend(pose, upper, turnAt([0, 0, 0], [0, 1, 0], TORSO_TURN));
    bend(pose, [...legBones('l')], shift(-0.02, 0, 0.17));
    bend(pose, [...legBones('r')], chain(shift(-0.02, 0, -0.15), turnAt(originOf(pose.get('upperleg.r')), [0, 1, 0], -0.5)));
    const kick = keyed([[0, 0], [0.68, 0], [0.74, 1], [0.95, 0], [1, 0]], t);
    const pull = keyed([[0, 0], [0.36, 0], [0.62, 1], [0.7, 1], [0.76, 0], [1, 0]], t);
    const lean = turnAt([0, 0.45, 0], [1, 0, 0], -0.1 * pull + 0.07 * kick);
    bend(pose, [...upper, 'head'], lean);
    reach(pose, 'l', [0.08, 1.13 + 0.04 * kick, 0.8], [0.3, -1, 0]);
    reach(pose, 'r', keyed(RIGHT_HAND, t), [-1, -0.15, -0.35]);
    return pose;
  };
  const idleHand = skeleton.pose('Idle', 0).get('handslot.l');
  const carried = multiply(invertRigid(idleHand), basis(originOf(idleHand), ...bowAxes(0.55, -0.25)));
  const quiverArrow = (pose) => multiply(limbMatrix(pose, 'Body'), aim(QUIVER_AT.map((v, i) => v - QUIVER_DIR[i] * 0.42), QUIVER_DIR, [1, 0, 0]));
  units.archer = human('archer', {
    Bow: { mesh: 'bow', place: (pose, t, clip) => (clip === 'attack' ? basis(originOf(pose.get('handslot.l')), ...bowAxes(0, -0.28)) : multiply(pose.get('handslot.l'), carried)) },
    Arrow: {
      mesh: 'arrow',
      place: (pose, t, clip) => {
        if (clip !== 'attack' || t < 0.17 || t > RELEASE.archer + 0.001) return quiverArrow(pose);
        const [hand, grip] = [originOf(pose.get('handslot.r')), originOf(pose.get('handslot.l'))];
        const toBow = normalize(grip.map((v, i) => v - hand[i]));
        return aim(hand, keyed([[0, [-0.2, 1, 0]], [0.2, [-0.2, 1, 0]], [0.34, toBow], [1, toBow]], t), [1, 0, 0]);
      },
    },
  }, {
    idle: [8, clipPose('Idle')],
    walk: [16, clipPose('Running_B')],
    attack: [28, shoot],
    death: [14, clipPose('Death_A'), false],
  });

  put('builder', body(barbarian, {
    team: Object.fromEntries(['Body', 'ArmUpL', 'ArmUpR', 'ArmLowL', 'ArmLowR'].map((name) => [name, { '0,1': 'team', '1,1': 'team' }])),
    budget: { Body: 330, Head: 300, ArmUpL: 50, ArmLowL: 84, ArmUpR: 50, ArmLowR: 84, LegL: 80, LegR: 80 },
  }));
  // Соломенная шляпа с лентой цвета стороны: сверху строителя узнают по ней.
  const hat = new Shape();
  hat.prism([0, 1.83, 0.02], 0.66, 0.6, 0.06, 12, STRAW, { light: 0.05, dark: 0.9 });
  hat.prism([0, 1.87, 0.02], 0.43, 0.42, 0.11, 10, teamCell, { light: 0.1, dark: 0.6 });
  hat.prism([0, 1.98, 0.02], 0.41, 0.27, 0.22, 10, STRAW, { light: 0, dark: 0.5 });
  meshes.builderHead = mergeMeshes([meshes.builderHead, hat]);
  const hammer = new Shape();
  hammer.box([0, 0.3, 0], [0.075, 0.96, 0.075], WOOD);
  hammer.box([0, 0.78, 0], [0.52, 0.27, 0.27], IRON, { light: 0, dark: 0.7 });
  hammer.box([0, 0.78, 0], [0.13, 0.3, 0.3], DARK, { light: 0, dark: 0.7 });
  meshes.hammer = hammer;
  units.builder = human('builder', { Weapon: { mesh: 'hammer', place: inHand('r') } }, {
    idle: [8, clipPose('Idle')],
    walk: [16, clipPose('Running_B')],
    build: [20, (t) => skeleton.pose('1H_Melee_Attack_Chop', warped(0.58, 0.5, 0.12, 1)(t))],
    death: [14, clipPose('Death_A'), false],
  });

  // --- Всадник ----------------------------------------------------------------------------------

  const horse = new Shape();
  const ring = (y, z, x, h = x) => ({ at: [y, z], r: [x, h] });
  horse.loft([ring(0.86, -0.7, 0.13, 0.15), ring(0.89, -0.56, 0.26, 0.27), ring(0.86, -0.1, 0.27, 0.27), ring(0.88, 0.34, 0.27, 0.29), ring(0.94, 0.56, 0.16, 0.2)], HIDE, { sides: 8 });
  horse.loft([ring(0.85, -0.5, 0.31, 0.31), ring(0.83, -0.1, 0.32, 0.32), ring(0.85, 0.3, 0.32, 0.32)], teamCell, { sides: 8, light: 0.05, dark: 0.75 });
  horse.box([0, 1.17, -0.08], [0.34, 0.08, 0.44], DARK);
  horse.box([0, 1.24, -0.29], [0.32, 0.14, 0.07], DARK);
  horse.loft([ring(0.98, -0.66, 0.05), ring(0.92, -0.84, 0.09), ring(0.62, -0.94, 0.08), ring(0.4, -0.92, 0.03)], DARK, { sides: 5 });
  meshes.horseBody = horse;
  const NECK = [0, 1.0, 0.44];
  const neck = new Shape();
  neck.loft([ring(0.92, 0.36, 0.16, 0.24), ring(1.2, 0.56, 0.14, 0.18), ring(1.44, 0.68, 0.12, 0.14)], HIDE, { sides: 7 });
  neck.loft([ring(1.56, 0.58, 0.13, 0.12), ring(1.52, 0.74, 0.16, 0.17), ring(1.38, 0.98, 0.115, 0.115), ring(1.3, 1.1, 0.1, 0.09)], HIDE, { sides: 7 });
  neck.loft([ring(1.335, 1.05, 0.12, 0.112), ring(1.27, 1.16, 0.1, 0.08)], CREAM, { sides: 7 });
  neck.loft([ring(1.47, 0.84, 0.15, 0.15), ring(1.44, 0.89, 0.143, 0.143)], teamCell, { sides: 7 });
  for (const x of [-0.08, 0.08]) neck.prism([x, 1.64, 0.62], 0.05, 0, 0.16, 4, HIDE);
  for (const x of [-0.145, 0.145]) neck.box([x, 1.53, 0.8], [0.03, 0.07, 0.07], DARK, { light: 0.8, dark: 1 });
  for (const [y, z, k] of [[1.66, 0.6, 0.16], [1.53, 0.46, 0.2], [1.36, 0.37, 0.22], [1.19, 0.26, 0.2]]) neck.box([0, y, z], [0.09, k, 0.2], DARK, { lean: -0.5 });
  meshes.horseHead = moveMeshScaled(neck, NECK, 1.28);
  const leg = new Shape();
  leg.loft([ring(0.04, 0, 0.1, 0.13), ring(-0.3, 0, 0.075, 0.085), ring(-0.58, 0.01, 0.065, 0.07)], HIDE, { sides: 6 });
  leg.loft([ring(-0.56, 0.015, 0.075, 0.085), ring(-0.72, 0.03, 0.095, 0.11)], DARK, { sides: 6 });
  meshes.horseLeg = leg;
  const LEGS = [[0.16, 0.72, 0.36], [-0.16, 0.72, 0.36], [0.16, 0.72, -0.48], [-0.16, 0.72, -0.48]];

  // Посадка: из позы на стуле ноги разводятся по бокам коня, левая рука держит повод.
  const seat = skeleton.pose('Sit_Chair_Pose', 0);
  const hips = originOf(seat.get('hips'));
  bend(seat, [...seat.keys()], shift(-hips[0], 1.23 - hips[1], -0.1 - hips[2]));
  for (const [s, sign] of [['l', 1], ['r', -1]]) {
    const joint = originOf(seat.get(`upperleg.${s}`));
    bend(seat, legBones(s), chain(shift(sign * 0.12, -0.02, 0), turnAt(joint, [0, 1, 0], sign * 0.5), turnAt(joint, [1, 0, 0], 0.75)));
  }
  reach(seat, 'l', [0.1, 1.5, 0.36], [1, -0.4, -0.3]);
  const seated = (name) => moveMesh(meshes[`knight${name}`], limbMatrix(seat, name));
  meshes.riderBody = simplify(mergeMeshes(['Body', 'ArmUpL', 'ArmLowL', 'LegL', 'LegR'].map(seated)), 460);
  // Правая рука — одна деталь, вытянутая вдоль +Y от плеча.
  const bindShoulder = originOf(skeleton.bindOf('upperarm.r'));
  const armLength = Math.hypot(...originOf(skeleton.bindOf('handslot.r')).map((v, i) => v - bindShoulder[i])) - 0.02;
  const straight = invertRigid(basis(bindShoulder, [0, 1, 0], [-1, 0, 0], [0, 0, 1]));
  meshes.riderArm = moveMesh(simplify(mergeMeshes([meshes.knightArmUpR, meshes.knightArmLowR]), 100), straight);
  const SHOULDER = originOf(seat.get('upperarm.r'));
  const headSeat = limbMatrix(seat, 'Head');
  const REST_ARM = { arm: [-0.55, -0.6, 0.55], blade: [-0.12, 0.92, 0.4] };
  /** Кони и всадник: `s` — {pitch, bob, legs[4], neck, lean, arm, blade}. */
  const cavalry = (s) => {
    const hind = [0, 0.05, -0.5];
    const root = chain(shift(0, s.bob ?? 0, 0), turnAt(hind, [1, 0, 0], -(s.pitch ?? 0)));
    const trunk = turnAt([0, 0.86, -0.1], [1, 0, 0], s.rock ?? 0);
    const horseAt = multiply(root, trunk);
    const rider = chain(horseAt, shift(0, s.lift ?? 0, 0), turnAt([0, 1.2, -0.1], [1, 0, 0], (s.lean ?? 0) + (s.pitch ?? 0) * 0.6));
    const arm = multiply(rider, aim(SHOULDER, s.arm ?? REST_ARM.arm, [0, 1, 0.3]));
    const hand = transformPoint(arm, [0, armLength, 0]);
    return [
      horseAt,
      multiply(horseAt, turnAt(NECK, [1, 0, 0], s.neck ?? 0)),
      ...LEGS.map((at, i) => chain(horseAt, shift(...at), compose([0, 0, 0], around([1, 0, 0], s.legs?.[i] ?? 0)))),
      rider,
      multiply(rider, headSeat),
      arm,
      aim(hand, transformVector(rider, s.blade ?? REST_ARM.blade), [0, 0.2, 1]),
    ];
  };
  units.cavalry = {
    parts: [['Horse', 'horseBody'], ['HorseHead', 'horseHead'], ['LegFL', 'horseLeg'], ['LegFR', 'horseLeg'], ['LegBL', 'horseLeg'], ['LegBR', 'horseLeg'], ['Rider', 'riderBody'], ['Head', 'knightHead'], ['Arm', 'riderArm'], ['Weapon', 'sword']].map(([name, mesh]) => ({ name, mesh })),
    clips: {
      idle: { frames: 10, loop: true, at: (t) => cavalry({ neck: 0.07 * Math.sin(t * TAU), lift: 0.012 * Math.sin(t * TAU), lean: 0.02 * Math.sin(t * TAU + 1) }) },
      walk: {
        frames: 16, loop: true,
        at: (t) => {
          const wave = (offset) => Math.sin((t + offset) * TAU);
          return cavalry({
            bob: 0.07 + 0.09 * wave(0.1), rock: 0.13 * wave(0.32), neck: 0.16 + 0.15 * wave(0.05), lift: 0.03 * wave(-0.15), lean: 0.22 + 0.05 * wave(0),
            // Галоп: передняя и задняя пары выбрасываются по очереди, ноги в паре чуть вразнобой.
            legs: [0, 0.1, 0.45, 0.55].map((offset) => 0.82 * wave(offset)),
            arm: [-0.62, -0.42, 0.42 + 0.1 * wave(0.2)], blade: [-0.12, 0.72, 0.68 + 0.1 * wave(0.2)],
          });
        },
      },
      attack: {
        // Конь встаёт на дыбы на замахе и опускается вместе с ударом.
        frames: 24, loop: true,
        at: (t) => {
          const rear = keyed([[0, 0], [0.3, 1], [0.5, 0.05], [0.6, 0], [1, 0]], t);
          return cavalry({
            pitch: 0.34 * rear, neck: 0.2 * rear + keyed([[0, 0], [0.4, 0], [0.55, 0.22], [1, 0]], t), legs: [-0.95 * rear, -0.6 * rear, 0.3 * rear, 0.3 * rear],
            lean: keyed([[0, 0], [0.3, -0.12], [0.52, 0.32], [0.7, 0.25], [1, 0]], t),
            arm: keyed([[0, REST_ARM.arm], [0.3, [-0.45, 0.85, -0.3]], [0.5, [-0.55, -0.05, 0.85]], [0.64, [-0.1, -0.55, 0.8]], [1, REST_ARM.arm]], t),
            blade: keyed([[0, REST_ARM.blade], [0.3, [-0.2, 0.7, -0.75]], [0.5, [-0.35, -0.2, 0.95]], [0.64, [0.35, -0.6, 0.75]], [1, REST_ARM.blade]], t),
          });
        },
      },
      death: {
        frames: 14, loop: false,
        at: (t) => {
          const fall = clamp01(t / 0.75) ** 2;
          const roll = chain(shift(0.1 * fall, 0, 0), turnAt([-0.24, 0.05, 0], [0, 0, 1], 1.42 * fall));
          const slide = chain(shift(-0.5 * fall, 0, 0.12 * fall), turnAt([0, 1.2, -0.1], [1, 0, 0], -0.35 * fall));
          const pose = cavalry({ pitch: 0.3 * Math.sin(Math.PI * clamp01(t / 0.6)), neck: 0.35 * fall, legs: [-0.7, 0.5, 0.6, -0.4].map((v) => v * smooth(clamp01(t * 1.4))), arm: mix(REST_ARM.arm, [0.15, 0.35, 0.9], fall), blade: mix(REST_ARM.blade, [0.3, 0.1, 0.95], fall) });
          return pose.map((m, i) => (i < 6 ? multiply(roll, m) : chain(roll, slide, m)));
        },
      },
    },
  };

  // --- Катапульта -------------------------------------------------------------------------------

  const WHEEL = { r: 0.33, front: 0.52, back: -0.56 };
  const frame = new Shape();
  for (const x of [-0.36, 0.36]) {
    frame.box([x, 0.42, 0], [0.13, 0.17, 1.72], WOOD);
    frame.box([x, 0.86, 0.04], [0.11, 0.98, 0.13], TIMBER, { lean: 0.32 });
    frame.box([x, 0.8, 0.42], [0.09, 0.86, 0.1], TIMBER, { lean: -0.42 });
    frame.box([x, 1.24, 0.22], [0.15, 0.13, 0.19], IRON);
  }
  for (const z of [-0.78, -0.3, 0.74]) frame.box([0, 0.42, z], [0.66, 0.13, 0.13], TIMBER);
  frame.box([0, 0.4, 0.02], [0.6, 0.2, 0.44], DARK);
  frame.box([0, 1.24, 0.22], [0.86, 0.11, 0.11], WOOD);
  frame.box([0, 1.24, 0.2], [0.34, 0.19, 0.19], teamCell, { light: 0, dark: 0.7 });
  // Щит спереди: по нему сторону видно и сверху, и спереди.
  for (let i = 0; i < 4; i++) frame.box([(i - 1.5) * 0.265, 0.72, 0.88], [0.255, 0.62 + (i % 2) * 0.06, 0.07], teamCell, { lean: -0.3, light: (i % 2) * 0.16, dark: 0.7 + (i % 2) * 0.16 });
  frame.box([0, 0.86, 0.86], [1.1, 0.07, 0.11], IRON, { lean: -0.3 });
  frame.box([0, 0.56, 0.95], [1.1, 0.07, 0.11], IRON, { lean: -0.3 });
  // Ворот сзади.
  frame.box([0, 0.56, -0.7], [0.92, 0.1, 0.1], WOOD);
  frame.box([0, 0.56, -0.7], [0.26, 0.15, 0.15], CREAM, { light: 0.2, dark: 0.7 });
  for (const x of [-0.48, 0.48]) for (const lean of [0.5, 0.5 + Math.PI / 2]) frame.box([x, 0.56, -0.7], [0.04, 0.4, 0.05], TIMBER, { lean });
  meshes.siegeFrame = frame;
  const rim = new Shape();
  rim.prism([0, 0.48, 0], WHEEL.r, WHEEL.r, 0.13, 12, TIMBER, { light: 0.25, dark: 0.95 });
  rim.prism([0, 0.6, 0], 0.1, 0.08, 0.07, 6, IRON);
  for (const turn of [0, Math.PI / 2]) rim.box([0, 0.605, 0], [WHEEL.r * 1.86, 0.035, 0.085], WOOD, { turn, light: 0, dark: 0.3 });
  const wheels = [-1, 1].map((side) => moveMesh(rim, compose([0, 0, 0], around([0, 0, 1], (-side * Math.PI) / 2))));
  const axle = new Shape();
  axle.box([0, 0, 0], [1.0, 0.08, 0.08], DARK);
  meshes.siegeAxle = mergeMeshes([...wheels, axle]);
  // Ложка: ось в нуле, лежит вдоль −Z.
  const spoon = new Shape();
  spoon.box([0, 0, -0.42], [0.11, 0.11, 0.98], WOOD);
  spoon.box([0, 0, 0], [0.5, 0.13, 0.13], IRON);
  spoon.box([0, 0.0, -0.62], [0.14, 0.14, 0.1], CREAM, { light: 0.2, dark: 0.7 });
  spoon.prism([0, -0.02, -1.02], 0.12, 0.24, 0.16, 8, TIMBER, { light: 0.2, dark: 0.9 });
  spoon.prism([0, 0.142, -1.02], 0.19, 0.19, 0.002, 8, DARK, { light: 0.7, dark: 0.9 });
  meshes.siegeArm = spoon;
  const rock = new Shape();
  rock.blob([0, 0, 0], [0.2, 0.18, 0.2], STONE, { light: 0, dark: 0.9 });
  meshes.siegeStone = rock;
  const HINGE = [0, 0.52, 0.06];
  /** `s`: angle — подъём ложки, roll — поворот колёс, push — сдвиг, pitch, loaded — камень в ложке. */
  const catapult = (s) => {
    const root = chain(shift(0, s.bob ?? 0, s.push ?? 0), turnAt([0, 0.1, WHEEL.back], [1, 0, 0], s.pitch ?? 0));
    const arm = chain(root, shift(...HINGE), compose([0, 0, 0], around([1, 0, 0], s.angle ?? 0.2)));
    const spin = s.roll ?? 0;
    const hidden = multiply(root, shift(0, 0.4, 0.02));
    const loaded = multiply(arm, shift(0, 0.2, -1.02));
    return [root, ...[WHEEL.front, WHEEL.back].map((z) => chain(shift(0, WHEEL.r, z + (s.push ?? 0)), compose([0, 0, 0], around([1, 0, 0], spin)))), arm, s.loaded === false ? hidden : loaded];
  };
  units.siege = {
    parts: [['Frame', 'siegeFrame'], ['AxleF', 'siegeAxle'], ['AxleB', 'siegeAxle'], ['Arm', 'siegeArm'], ['Stone', 'siegeStone']].map(([name, mesh]) => ({ name, mesh })),
    clips: {
      idle: { frames: 4, loop: true, at: (t) => catapult({ angle: 0.2 + 0.012 * Math.sin(t * TAU) }) },
      walk: { frames: 16, loop: true, at: (t) => catapult({ roll: t * TAU, bob: 0.018 * Math.sin(t * TAU * 2), pitch: 0.018 * Math.sin(t * TAU * 2 + 1), angle: 0.2 + 0.03 * Math.sin(t * TAU * 2 + 2) }) },
      attack: {
        // Ложка лежит взведённой, бьёт о перекладину в момент вылета камня, затем её взводят снова.
        frames: 28, loop: true,
        at: (t) => {
          const push = keyed([[0, 0], [0.42, 0], [0.52, 0.07], [0.62, -0.17], [0.9, 0], [1, 0]], t);
          return catapult({
            angle: t < 0.55 ? keyed([[0, 0.2], [0.3, 0.12], [0.4, 0.1], [0.55, 1.52]], t, (k) => k * k) : keyed([[0.55, 1.52], [0.6, 1.36], [0.65, 1.48], [0.98, 0.2], [1, 0.2]], t),
            push, roll: push / WHEEL.r, pitch: keyed([[0, 0], [0.45, 0], [0.56, 0.07], [0.68, -0.03], [0.8, 0], [1, 0]], t),
            loaded: t <= RELEASE.siege + 0.001 || t > 0.97,
          });
        },
      },
      death: {
        // Рама оседает на бок, колёса разъезжаются, ложка падает.
        frames: 14, loop: false,
        at: (t) => {
          const [fall, drop] = [clamp01(t / 0.7) ** 2, clamp01(t / 0.55) ** 2];
          const [root, front, back, arm, stone] = catapult({ angle: 0.2 });
          const collapse = chain(shift(0, -0.2 * drop, 0), turnAt([0, 0.3, 0], [0, 0, 1], 0.2 * fall), turnAt([0, 0.3, -0.6], [1, 0, 0], 0.13 * fall));
          return [
            multiply(collapse, root),
            chain(shift(0.12 * fall, -0.12 * fall, 0.42 * fall), turnAt([0, WHEEL.r, WHEEL.front], [0, 1, 0], 0.5 * fall), turnAt([0, WHEEL.r, WHEEL.front], [0, 0, 1], 0.12 * fall), front),
            chain(shift(-0.14 * fall, -0.12 * fall, -0.36 * fall), turnAt([0, WHEEL.r, WHEEL.back], [0, 1, 0], -0.6 * fall), turnAt([0, WHEEL.r, WHEEL.back], [0, 0, 1], -0.2 * fall), back),
            chain(collapse, turnAt(HINGE, [1, 0, 0], 0.9 * Math.sin(Math.PI * clamp01(t / 0.7)) - 0.12 * fall), arm),
            chain(shift(0.5 * fall, -0.79 * fall, -0.35 * fall), stone),
          ];
        },
      },
    },
  };

  // Упавшие ложатся на землю: конь и всадник, катапульта и её камень — порознь, остальные — целиком.
  const splitAt = { cavalry: 6, siege: 4 };
  for (const [unit, { parts, clips }] of Object.entries(units)) {
    const all = parts.map((_, i) => i);
    const groups = unit in splitAt ? [all.slice(0, splitAt[unit]), all.slice(splitAt[unit])] : [all];
    const { at } = clips.death;
    clips.death.at = (t) => settle(at(t), parts.map((p) => meshes[p.mesh]), groups);
  }

  return { palette, meshes, units };
}

/** На сколько лежащая фигура вминается в траву, метры: иначе касается земли одной точкой. */
const SINK = 0.1;

/** Нижняя точка деталей `group` по вершинам мешей. */
export function lowestOf(matrices, meshes, group) {
  let low = Infinity;
  for (const i of group) {
    const { position } = meshes[i];
    for (let v = 0; v < position.length; v += 3) low = Math.min(low, transformPoint(matrices[i], [position[v], position[v + 1], position[v + 2]])[1]);
  }
  return low;
}

/**
 * Путь за цикл шага, метры: с какой скоростью уходит назад точка, которой юнит опирается на землю.
 * Опора — кадры, где самая низкая точка не выше `CONTACT` над нижней за цикл; отрыв и перенос не в счёт.
 */
const CONTACT = 0.04;
export function strideOf(clip, meshes) {
  const steps = 160;
  const samples = [];
  for (let k = 0; k < steps; k++) {
    const [from, to] = [clip.at(k / steps), clip.at(((k + 1) / steps) % 1)];
    let best = { y: Infinity, back: 0 };
    meshes.forEach(({ position }, i) => {
      for (let v = 0; v < position.length; v += 3) {
        const point = [position[v], position[v + 1], position[v + 2]];
        const at = transformPoint(from[i], point);
        if (at[1] < best.y) best = { y: at[1], back: (at[2] - transformPoint(to[i], point)[2]) * steps };
      }
    });
    samples.push(best);
  }
  const low = Math.min(...samples.map((s) => s.y));
  const held = samples.filter((s) => s.y < low + CONTACT && s.back > 0);
  return held.reduce((sum, s) => sum + s.back, 0) / held.length;
}

/** Поднять каждую группу деталей, если она ушла под землю глубже `SINK`. */
function settle(matrices, meshes, groups) {
  const out = [...matrices];
  for (const group of groups) {
    const lift = -SINK - lowestOf(matrices, meshes, group);
    if (lift > 0) for (const i of group) out[i] = multiply(shift(0, lift, 0), matrices[i]);
  }
  return out;
}

/** Оси лука: наклон плеч вперёд `tip` и вбок `side`. */
function bowAxes(tip, side) {
  const up = normalize([side, Math.cos(tip), Math.sin(tip)]);
  const x = normalize(cross(up, [0, -Math.sin(tip), Math.cos(tip)]));
  return [x, up, cross(x, up)];
}

function moveMeshScaled(mesh, center, k) {
  return { ...mesh, position: mesh.position.map((v, i) => center[i % 3] + (v - center[i % 3]) * k) };
}

/** Только треугольники, чей центр подходит под условие. */
function keepFaces(mesh, test) {
  const index = [];
  for (let f = 0; f < mesh.index.length; f += 3) {
    const corners = mesh.index.slice(f, f + 3);
    const center = [0, 1, 2].map((k) => corners.reduce((sum, v) => sum + mesh.position[v * 3 + k] / 3, 0));
    if (test(center)) index.push(...corners);
  }
  return { ...mesh, index };
}

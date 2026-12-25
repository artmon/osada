// Готовит модели к загрузке в Roblox: assets-src → assets-build (GLB, превью, позы анимаций).
// Запуск: node scripts/models/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundsOf, readGltf, readPrimitive, writeGlb } from './gltf.mjs';
import { compose } from './math.mjs';
import { burnt, repaint, TEAM_CELL } from './palette.mjs';
import { decodePng, render } from './preview.mjs';
import { buildRig } from './rig.mjs';
import { ownShapes } from './shapes.mjs';
import { buildingShapes } from './buildings.mjs';
import { groundTexture } from './ground.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(ROOT, 'assets-src');
const OUT = join(ROOT, 'assets-build');
mkdirSync(OUT, { recursive: true });

/** Градиенты стороны, сверху вниз. «Свой» всегда синий. */
const TEAM = {
  blue: [[74, 168, 255], [44, 116, 226], [30, 72, 168]],
  red: [[255, 112, 92], [218, 52, 46], [150, 26, 38]],
};
/** Трава и листва теплее, чем в наборе: иначе холмы жёлтые, а ёлки бирюзовые. */
const NATURE = {
  '0,2': [[156, 208, 88], [112, 176, 66], [84, 146, 54]],
  '1,2': [[104, 186, 74], [62, 146, 62], [34, 100, 54]],
};
/** Ячейки палитры, которыми в наборе покрашены синие постройки. */
const BUILDING_TEAM_CELLS = ['0,3', '1,1'];

const KNIGHT = {
  team: { Knight_Body: ['3,0'], Knight_Helmet: ['3,0'], Knight_Cape: ['0,1'], Badge_Shield: ['5,1'] },
  bones: {
    hips: 'Body', spine: 'Body', chest: 'Body', head: 'Head',
    'upperarm.l': 'ArmUpL', 'lowerarm.l': 'ArmLowL', 'wrist.l': 'ArmLowL', 'hand.l': 'ArmLowL', 'handslot.l': 'ArmLowL',
    'upperarm.r': 'ArmUpR', 'lowerarm.r': 'ArmLowR', 'wrist.r': 'ArmLowR', 'hand.r': 'ArmLowR', 'handslot.r': 'ArmLowR',
    'upperleg.l': 'LegL', 'lowerleg.l': 'LegL', 'foot.l': 'LegL', 'toes.l': 'LegL',
    'upperleg.r': 'LegR', 'lowerleg.r': 'LegR', 'foot.r': 'LegR', 'toes.r': 'LegR',
  },
  attach: { '1H_Sword': 'Weapon', Badge_Shield: 'Shield', Knight_Helmet: 'Head', Knight_Cape: 'Body' },
  pivot: {
    Body: 'chest', Head: 'head', ArmUpL: 'upperarm.l', ArmLowL: 'lowerarm.l', ArmUpR: 'upperarm.r', ArmLowR: 'lowerarm.r',
    LegL: 'lowerleg.l', LegR: 'lowerleg.r', Weapon: 'handslot.r', Shield: 'handslot.l',
  },
};
/** Какие анимации набора нужны и сколько кадров оставить. */
const CLIPS = { idle: ['Idle', 8], walk: ['Walking_A', 16], attack: ['1H_Melee_Attack_Slice_Diagonal', 20], attack2: ['1H_Melee_Attack_Chop', 20], death: ['Death_A', 14] };

const WORLD = ['building_castle_blue', 'building_barracks_blue', 'building_tower_A_blue', 'wall_straight', 'tree_single_A', 'tree_single_B', 'trees_A_medium', 'trees_B_medium', 'rock_single_C', 'hills_A_trees', 'mountain_A_grass_trees', 'flag_blue'];
/** Второй набор (R8.1): детали местности. Текстура та же, что у `WORLD`. */
const DECOR = ['waterlily_A', 'waterlily_B', 'waterplant_A', 'rock_single_A', 'rock_single_E'];

function buildKnight() {
  const doc = readGltf(join(SRC, 'adventurers/Knight.glb'));
  const view = doc.json.bufferViews[doc.json.images[0].bufferView];
  const png = Buffer.from(doc.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
  const source = decodePng(png);
  const skins = Object.fromEntries(Object.entries(TEAM).map(([team, stops]) => [team, repaint(source, { [TEAM_CELL.join()]: stops })]));
  for (const [team, skin] of Object.entries(skins)) writeFileSync(join(OUT, `knight-${team}.png`), skin);
  const textures = Object.values(skins).map(decodePng);
  const rig = buildRig(doc, KNIGHT);
  // Части разнесены по X, чтобы импорт не слил их и порядок легко сверить.
  writeFileSync(join(OUT, 'knight.glb'), writeGlb(rig.parts.map((p, i) => ({ ...p, translation: [i * 2, 0, 0] })), skins.blue));
  const clips = {};
  const items = [];
  let row = 0;
  for (const [key, [name, frames]] of Object.entries(CLIPS)) {
    const clip = rig.bake(name, frames);
    clips[key] = clip;
    for (let k = 0; k < 6; k++) {
      const pose = clip.frames[Math.round((k * frames) / 6)];
      rig.parts.forEach((mesh, i) => items.push({ mesh, texture: textures[k % 2], matrix: multiplyOffset([k * 2.6 - 6.5, -row * 3, 0], pose[i]) }));
    }
    row++;
  }
  writeFileSync(join(OUT, 'knight-preview.png'), render(items, { width: 1500, height: 1500, center: [0, -4.8, 0], scale: 88, yaw: Math.PI + 0.6, pitch: 0.45 }));
  writeFileSync(join(OUT, 'knight-poses.json'), JSON.stringify({ parts: rig.parts.map(({ name, size, center }) => ({ name, size, center })), rest: rig.rest, clips }));
  for (const p of rig.parts) console.log('knight', p.name, 'tri', p.index.length / 3, 'size', p.size.map((v) => v.toFixed(3)).join(' '));
}

function multiplyOffset(offset, pose) {
  return compose(pose.p.map((v, i) => v + offset[i]), pose.q);
}

/** Меши файла набора вместе со сдвигом узла `at`; поворот и масштаб узла не поддержаны. */
function readParts(name) {
  const doc = readGltf(join(SRC, 'hexagon', `${name}.gltf`));
  return doc.json.nodes.filter((node) => node.mesh !== undefined).map((node) => {
    if (node.rotation || node.scale || node.matrix) throw new Error(`${name}: у узла ${node.name} свой поворот или масштаб`);
    return { ...readPrimitive(doc, node.mesh), name: node.name, at: node.translation ?? [0, 0, 0] };
  });
}

/** То же для моделей, что грузятся как есть: сдвиг узла там молча поставил бы деталь не на место. */
function readModels(name) {
  return readParts(name).map(({ at, ...mesh }) => {
    if (at.some((v) => v !== 0)) throw new Error(`${name}: у узла ${mesh.name} свой сдвиг`);
    return mesh;
  });
}

function buildWorld() {
  const source = decodePng(readFileSync(join(SRC, 'hexagon/hexagons_medieval.png')));
  const skins = {};
  for (const [team, stops] of Object.entries(TEAM)) {
    skins[team] = repaint(source, { ...NATURE, ...Object.fromEntries(BUILDING_TEAM_CELLS.map((cell) => [cell, stops])) });
    writeFileSync(join(OUT, `world-${team}.png`), skins[team]);
    writeFileSync(join(OUT, `world-${team}-burnt.png`), burnt(skins[team]));
  }
  const own = Object.entries(ownShapes()).map(([name, shape]) => ({ ...shape, name }));
  writeSet('world', WORLD.map(readModels), skins.blue, 52);
  writeSet('decor', [...DECOR.map(readModels), ...own.map((mesh) => [mesh])], skins.blue, 105, 1.4);
  const buildings = Object.entries(buildingShapes(readParts)).map(([name, shape]) => [{ ...shape, name }]);
  writeSet('buildings', buildings, skins.blue, 78, 2.3);
}

/** GLB и превью набора: модели в ряд, части одной модели — на одном месте. */
function writeSet(file, models, skin, scale, step = 3) {
  const texture = decodePng(skin);
  const placed = models.flatMap((parts, i) => parts.map((mesh) => ({ ...mesh, translation: [i * step, 0, 0] })));
  for (const mesh of placed) {
    const { min, max } = boundsOf(mesh.position);
    const text = (values) => values.map((v) => v.toFixed(3)).join(' ');
    // После импорта модель развёрнута на 180° вокруг Y: центр меша — (−x, y, −z).
    console.log(file, mesh.name, 'tri', mesh.index.length / 3, 'size', text(max.map((v, i) => v - min[i])), 'center', text(max.map((v, i) => (v + min[i]) / 2)));
  }
  writeFileSync(join(OUT, `${file}.glb`), writeGlb(placed, skin));
  const items = placed.map((mesh) => ({ mesh, texture, matrix: compose(mesh.translation) }));
  writeFileSync(join(OUT, `${file}-preview.png`), render(items, { width: 1900, height: 420, center: [((models.length - 1) * step) / 2, 0.5, 0], scale, yaw: 0, pitch: 0.6 }));
}

buildKnight();
buildWorld();
writeFileSync(join(OUT, 'ground.png'), groundTexture());

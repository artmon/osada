// Готовит модели к загрузке в Roblox: assets-src → assets-build (GLB, превью, позы анимаций).
// Запуск: node scripts/models/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundsOf, readGltf, readPrimitive, writeGlb } from './gltf.mjs';
import { around, compose, multiply } from './math.mjs';
import { burnt, repaint } from './palette.mjs';
import { posesModule } from './poses.mjs';
import { decodePng, render } from './preview.mjs';
import { ownShapes } from './shapes.mjs';
import { buildingShapes } from './buildings.mjs';
import { buildUnits, lowestOf } from './units.mjs';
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

const WORLD = ['building_castle_blue', 'building_barracks_blue', 'building_tower_A_blue', 'wall_straight', 'tree_single_A', 'tree_single_B', 'trees_A_medium', 'trees_B_medium', 'rock_single_C', 'hills_A_trees', 'mountain_A_grass_trees', 'flag_blue'];
/** Второй набор (R8.1): детали местности. Текстура та же, что у `WORLD`. */
const DECOR = ['waterlily_A', 'waterlily_B', 'waterplant_A', 'rock_single_A', 'rock_single_E'];

/** Сборка падает, если в каком-то кадре деталь ушла под землю: по центрам деталей в игре этого не видно. */
const DEEPEST_M = 0.2;
function checkGround(unit, meshes, clips) {
  for (const [name, clip] of Object.entries(clips)) {
    for (let k = 0; k < clip.frames; k++) {
      const low = lowestOf(clip.at(k / (clip.loop ? clip.frames : clip.frames - 1)), meshes, meshes.map((_, i) => i));
      if (low < -DEEPEST_M) throw new Error(`${unit} ${name}, кадр ${k}: ${low.toFixed(2)} м под землёй`);
    }
  }
}

/** Юниты: набор мешей, палитры сторон, таблица поз для игры и превью каждого клипа. */
function buildUnitSet() {
  const { palette, meshes, units } = buildUnits(SRC);
  const skins = Object.fromEntries(Object.entries(TEAM).map(([team, stops]) => [team, palette.png({ team: stops })]));
  for (const [team, skin] of Object.entries(skins)) writeFileSync(join(OUT, `units-${team}.png`), skin);
  const textures = Object.values(skins).map(decodePng);
  const list = Object.entries(meshes).map(([name, mesh], i) => ({ ...mesh, name, translation: [i * 3, 0, 0] }));
  writeFileSync(join(OUT, 'units.glb'), writeGlb(list, skins.blue));
  for (const [unit, { parts, clips }] of Object.entries(units)) {
    console.log(unit, 'частей', parts.length, 'треугольников', parts.reduce((sum, p) => sum + meshes[p.mesh].index.length / 3, 0));
    checkGround(unit, parts.map((p) => meshes[p.mesh]), clips);
    const items = [];
    Object.entries(clips).forEach(([, clip], row) => {
      for (let k = 0; k < 8; k++) {
        const matrices = clip.at(clip.loop ? k / 8 : k / 7);
        parts.forEach((part, i) => items.push({ mesh: meshes[part.mesh], texture: textures[row % 2], matrix: multiply(compose([k * 2.6 - 9.1, -row * 3, 0], around([0, 1, 0], k % 2 === 0 ? 0.6 : Math.PI + 0.6)), matrices[i]) }));
      }
    });
    const rows = Object.keys(clips).length;
    writeFileSync(join(OUT, `unit-${unit}.png`), render(items, { width: 1800, height: rows * 250 + 40, center: [0, 0.9 - (rows - 1) * 1.5, 0], scale: 84, yaw: 0, pitch: 0.55 }));
  }
  writeFileSync(join(ROOT, 'src/shared/unitPoses.ts'), posesModule(units, meshes));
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

buildUnitSet();
buildWorld();
writeFileSync(join(OUT, 'ground.png'), groundTexture());

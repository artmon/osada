// Персонаж KayKit → жёсткие части: каждая часть привязана к одной кости и двигается целиком.
// Модель разворачивается лицом в −Z — «вперёд» в Roblox.
import { boundsOf, readAccessor, readPrimitive } from './gltf.mjs';
import { compose, multiply, quaternionOf, slerp, transformPoint, transformVector } from './math.mjs';
import { PALETTE_COLS, PALETTE_ROWS, TEAM_CELL } from './palette.mjs';

const TURN = compose([0, 0, 0], [0, 1, 0, 0]);

function parentsOf(json) {
  const parent = new Map();
  json.nodes.forEach((node, i) => (node.children ?? []).forEach((child) => parent.set(child, i)));
  return parent;
}

function localTransforms(json) {
  return json.nodes.map((n) => ({ t: n.translation ?? [0, 0, 0], q: n.rotation ?? [0, 0, 0, 1], s: n.scale ?? [1, 1, 1] }));
}

function worldMatrices(json, parent, locals) {
  const world = new Array(json.nodes.length);
  const get = (i) => {
    if (world[i] === undefined) {
      const own = compose(locals[i].t, locals[i].q, locals[i].s);
      world[i] = parent.has(i) ? multiply(get(parent.get(i)), own) : own;
    }
    return world[i];
  };
  json.nodes.forEach((_, i) => get(i));
  return world;
}

function sampleChannel(times, values, width, time, isRotation) {
  const last = times.length - 1;
  const at = (i) => Array.from(values.subarray(i * width, (i + 1) * width));
  if (time <= times[0]) return at(0);
  if (time >= times[last]) return at(last);
  let i = 0;
  while (times[i + 1] < time) i++;
  const t = (time - times[i]) / (times[i + 1] - times[i]);
  const [a, b] = [at(i), at(i + 1)];
  return isRotation ? slerp(a, b, t) : a.map((v, k) => v + (b[k] - v) * t);
}

/**
 * `spec`: { bones: {имя кости: имя части}, attach: {имя узла: имя части} }.
 * Треугольник уходит в часть кости с наибольшим суммарным весом.
 * `spec.team`: {имя узла: ячейки палитры}, которые перекрашиваются в цвет стороны.
 */
export function buildRig(doc, spec) {
  const { json } = doc;
  const parent = parentsOf(json);
  const rest = worldMatrices(json, parent, localTransforms(json));
  const nodeIndex = (name) => json.nodes.findIndex((n) => n.name === name);
  const skin = json.skins[0];
  const inverseBind = readAccessor(doc, skin.inverseBindMatrices);
  const inverseOf = (node) => {
    const i = skin.joints.indexOf(node);
    if (i < 0) throw new Error(`узел ${json.nodes[node].name} не кость`);
    return Array.from(inverseBind.subarray(i * 16, (i + 1) * 16));
  };

  const parts = new Map();
  const partOf = (name) => {
    if (!parts.has(name)) parts.set(name, { name, position: [], normal: [], uv: [], index: [], seen: new Map() });
    return parts.get(name);
  };
  const addVertex = (nodeName, part, key, position, normal, uv) => {
    if (!part.seen.has(key)) {
      part.seen.set(key, part.position.length / 3);
      part.position.push(...transformPoint(TURN, position));
      part.normal.push(...transformVector(TURN, normal));
      part.uv.push(...teamUv(uv, spec.team[nodeName]));
    }
    part.index.push(part.seen.get(key));
  };
  const vec = (array, i, width) => Array.from(array.subarray(i * width, (i + 1) * width));

  json.nodes.forEach((node, nodeId) => {
    if (node.mesh === undefined) return;
    if (node.skin !== undefined) {
      const mesh = readPrimitive(doc, node.mesh);
      for (let f = 0; f < mesh.index.length; f += 3) {
        const weight = new Map();
        for (let k = 0; k < 3; k++) {
          const v = mesh.index[f + k];
          for (let j = 0; j < 4; j++) {
            const bone = json.nodes[skin.joints[mesh.joints[v * 4 + j]]].name;
            const name = spec.bones[bone];
            if (name === undefined && mesh.weights[v * 4 + j] > 0) throw new Error(`кость ${bone} без части`);
            if (name !== undefined) weight.set(name, (weight.get(name) ?? 0) + mesh.weights[v * 4 + j]);
          }
        }
        const name = [...weight].sort((a, b) => b[1] - a[1])[0][0];
        for (let k = 0; k < 3; k++) {
          const v = mesh.index[f + k];
          addVertex(node.name, partOf(name), `${nodeId}:${v}`, vec(mesh.position, v, 3), vec(mesh.normal, v, 3), vec(mesh.uv, v, 2));
        }
      }
    } else if (spec.attach[node.name] !== undefined) {
      // Вещь на кости: вершины переводятся в позу привязки кости-родителя.
      const mesh = readPrimitive(doc, node.mesh);
      const bone = parent.get(nodeId);
      const bind = invertRigid(inverseOf(bone));
      const own = multiply(bind, compose(node.translation, node.rotation, node.scale));
      const part = partOf(spec.attach[node.name]);
      for (const v of mesh.index) {
        addVertex(node.name, part, `${nodeId}:${v}`, transformPoint(own, vec(mesh.position, v, 3)), transformVector(own, vec(mesh.normal, v, 3)), vec(mesh.uv, v, 2));
      }
    }
  });

  const list = [...parts.values()].map((part) => {
    const bone = spec.pivot[part.name];
    const { min, max } = boundsOf(part.position);
    const center = min.map((v, i) => (v + max[i]) / 2);
    const position = part.position.map((v, i) => v - center[i % 3]);
    return { name: part.name, bone: nodeIndex(bone), center, size: max.map((v, i) => v - min[i]), position, normal: part.normal, uv: part.uv, index: part.index };
  });

  /** Поза части: центр меша и поворот относительно точки на земле (−Z — вперёд). */
  const poseOf = (world, part) => {
    const bind = inverseOf(part.bone);
    const m = multiply(multiply(TURN, multiply(world[part.bone], bind)), TURN);
    return { p: transformPoint(m, part.center), q: quaternionOf(m) };
  };

  const bake = (name, frames) => {
    const animation = json.animations.find((a) => a.name === name);
    if (animation === undefined) throw new Error(`нет анимации ${name}`);
    const channels = animation.channels.map((c) => {
      const sampler = animation.samplers[c.sampler];
      if ((sampler.interpolation ?? 'LINEAR') !== 'LINEAR') throw new Error(`${name}: ${sampler.interpolation} не поддержан`);
      return { node: c.target.node, path: c.target.path, times: readAccessor(doc, sampler.input), values: readAccessor(doc, sampler.output) };
    });
    const duration = Math.max(...channels.map((c) => c.times[c.times.length - 1]));
    const out = [];
    for (let f = 0; f <= frames; f++) {
      const locals = localTransforms(json);
      for (const c of channels) {
        const key = { translation: 't', rotation: 'q', scale: 's' }[c.path];
        if (key === undefined) continue;
        locals[c.node][key] = sampleChannel(c.times, c.values, key === 'q' ? 4 : 3, (duration * f) / frames, key === 'q');
      }
      const world = worldMatrices(json, parent, locals);
      out.push(list.map((part) => poseOf(world, part)));
    }
    return { name, duration, frames: out };
  };

  return { parts: list, rest: list.map((part) => poseOf(rest, part)), bake };
}

/** Перенести цвет из ячейки палитры в ячейку стороны; место внутри градиента сохраняется. */
function teamUv([u, v], cells) {
  const col = Math.floor(u * PALETTE_COLS);
  const row = Math.floor(v * PALETTE_ROWS);
  if (cells === undefined || !cells.includes(`${col},${row}`)) return [u, v];
  return [u - (col - TEAM_CELL[0]) / PALETTE_COLS, v - (row - TEAM_CELL[1]) / PALETTE_ROWS];
}

/** Обратная к жёсткому преобразованию с равномерным масштабом 1. */
function invertRigid(m) {
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = transformVector(r, [m[12], m[13], m[14]]);
  r[12] = -t[0];
  r[13] = -t[1];
  r[14] = -t[2];
  return r;
}

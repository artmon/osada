// Персонаж KayKit → геометрия по костям и позы анимаций. Всё — в осях набора (лицом к +Z).
// У всех персонажей набора один скелет, поэтому поза кости подходит детали любого из них.
import { readAccessor, readPrimitive } from './gltf.mjs';
import { compose, multiply, slerp, transformPoint, transformVector } from './math.mjs';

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

/** Обратная к жёсткому преобразованию с масштабом 1. */
export function invertRigid(m) {
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = transformVector(r, [m[12], m[13], m[14]]);
  r[12] = -t[0];
  r[13] = -t[1];
  r[14] = -t[2];
  return r;
}

/** Меш, все точки которого прошли через жёсткое преобразование. */
export function moveMesh(mesh, matrix) {
  const out = { position: [], normal: [], uv: Array.from(mesh.uv), index: Array.from(mesh.index) };
  for (let i = 0; i < mesh.position.length; i += 3) {
    out.position.push(...transformPoint(matrix, Array.from(mesh.position.slice(i, i + 3))));
    out.normal.push(...transformVector(matrix, Array.from(mesh.normal.slice(i, i + 3))));
  }
  return out;
}

export function mergeMeshes(meshes) {
  const out = { position: [], normal: [], uv: [], index: [] };
  for (const mesh of meshes) {
    const base = out.position.length / 3;
    for (const v of mesh.position) out.position.push(v);
    for (const v of mesh.normal) out.normal.push(v);
    for (const v of mesh.uv) out.uv.push(v);
    for (const i of mesh.index) out.index.push(base + i);
  }
  return out;
}

/** Скелет: место каждой кости в позе привязки и в любой момент анимации. */
export function readSkeleton(doc) {
  const { json } = doc;
  const parent = parentsOf(json);
  const nodeOf = (name) => {
    const i = json.nodes.findIndex((n) => n.name === name);
    if (i < 0) throw new Error(`нет узла ${name}`);
    return i;
  };
  const skin = json.skins[0];
  const inverseBind = readAccessor(doc, skin.inverseBindMatrices);
  const inverse = new Map(skin.joints.map((node, i) => [json.nodes[node].name, Array.from(inverseBind.subarray(i * 16, (i + 1) * 16))]));
  const inverseOf = (bone) => {
    if (!inverse.has(bone)) throw new Error(`${bone} не кость`);
    return inverse.get(bone);
  };
  const boneMap = (world) => new Map([...inverse.keys()].map((bone) => [bone, world[nodeOf(bone)]]));

  /** Кости в доле `t` (0…1) анимации: Map имя → матрица в осях набора. */
  const pose = (name, t) => {
    const animation = json.animations.find((a) => a.name === name);
    if (animation === undefined) throw new Error(`нет анимации ${name}`);
    const channels = animation.channels.map((c) => {
      const sampler = animation.samplers[c.sampler];
      if ((sampler.interpolation ?? 'LINEAR') !== 'LINEAR') throw new Error(`${name}: ${sampler.interpolation} не поддержан`);
      return { node: c.target.node, path: c.target.path, times: readAccessor(doc, sampler.input), values: readAccessor(doc, sampler.output) };
    });
    const duration = Math.max(...channels.map((c) => c.times[c.times.length - 1]));
    const locals = localTransforms(json);
    for (const c of channels) {
      const key = { translation: 't', rotation: 'q', scale: 's' }[c.path];
      if (key === undefined) continue;
      locals[c.node][key] = sampleChannel(c.times, c.values, key === 'q' ? 4 : 3, duration * t, key === 'q');
    }
    return boneMap(worldMatrices(json, parent, locals));
  };
  const bindOf = (bone) => invertRigid(inverseOf(bone));
  return { pose, bindOf, inverseOf };
}

/**
 * Геометрия персонажа по частям, в позе привязки. `bones`: {кость: часть}; `attach`: {узел: часть}.
 * Треугольник уходит в часть кости с наибольшим суммарным весом.
 */
export function readBody(doc, { bones, attach }) {
  const { json } = doc;
  const parent = parentsOf(json);
  const skeleton = readSkeleton(doc);
  const skin = json.skins[0];
  const parts = {};
  const append = (name, mesh, corners) => {
    const part = (parts[name] ??= { position: [], normal: [], uv: [], index: [] });
    for (const v of corners) {
      part.index.push(part.position.length / 3);
      for (let k = 0; k < 3; k++) {
        part.position.push(mesh.position[v * 3 + k]);
        part.normal.push(mesh.normal[v * 3 + k]);
      }
      part.uv.push(mesh.uv[v * 2], mesh.uv[v * 2 + 1]);
    }
  };
  json.nodes.forEach((node, nodeId) => {
    if (node.mesh === undefined) return;
    if (node.skin === undefined) {
      const name = attach[node.name];
      if (name === undefined) return;
      // Вещь на кости: вершины переводятся в позу привязки кости-родителя.
      const bone = json.nodes[parent.get(nodeId)].name;
      const own = multiply(skeleton.bindOf(bone), compose(node.translation, node.rotation, node.scale));
      const mesh = moveMesh(readPrimitive(doc, node.mesh), own);
      append(name, mesh, mesh.index);
      return;
    }
    const mesh = readPrimitive(doc, node.mesh);
    for (let f = 0; f < mesh.index.length; f += 3) {
      const corners = [mesh.index[f], mesh.index[f + 1], mesh.index[f + 2]];
      const weight = new Map();
      for (const v of corners) {
        for (let j = 0; j < 4; j++) {
          const w = mesh.weights[v * 4 + j];
          if (w === 0) continue;
          const bone = json.nodes[skin.joints[mesh.joints[v * 4 + j]]].name;
          if (bones[bone] === undefined) throw new Error(`кость ${bone} без части`);
          weight.set(bones[bone], (weight.get(bones[bone]) ?? 0) + w);
        }
      }
      append([...weight].sort((a, b) => b[1] - a[1])[0][0], mesh, corners);
    }
  });
  return parts;
}

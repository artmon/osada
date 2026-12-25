// Чтение и запись glTF/GLB без зависимостей: ровно то, что нужно для наборов KayKit.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const COMPONENT = {
  5121: [Uint8Array, 1],
  5123: [Uint16Array, 2],
  5125: [Uint32Array, 4],
  5126: [Float32Array, 4],
};
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function readGltf(path) {
  const raw = readFileSync(path);
  if (raw.toString('latin1', 0, 4) !== 'glTF') {
    const json = JSON.parse(raw.toString('utf8'));
    return { json, bin: readFileSync(join(dirname(path), json.buffers[0].uri)), dir: dirname(path) };
  }
  const jsonLength = raw.readUInt32LE(12);
  const json = JSON.parse(raw.toString('utf8', 20, 20 + jsonLength));
  const binStart = 20 + jsonLength + 8;
  return { json, bin: raw.subarray(binStart, binStart + raw.readUInt32LE(20 + jsonLength)), dir: dirname(path) };
}

export function readAccessor(doc, index) {
  const accessor = doc.json.accessors[index];
  const view = doc.json.bufferViews[accessor.bufferView];
  const [Type, size] = COMPONENT[accessor.componentType];
  const width = WIDTH[accessor.type];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = view.byteStride ?? width * size;
  const out = new Type(accessor.count * width);
  for (let i = 0; i < accessor.count; i++) {
    const bytes = Uint8Array.prototype.slice.call(doc.bin, start + i * stride, start + i * stride + width * size);
    out.set(new Type(bytes.buffer), i * width);
  }
  return out;
}

export function readPrimitive(doc, meshIndex) {
  const mesh = doc.json.meshes[meshIndex];
  if (mesh.primitives.length !== 1) throw new Error(`${mesh.name}: ожидался один примитив`);
  const { attributes, indices } = mesh.primitives[0];
  const read = (name) => (attributes[name] === undefined ? undefined : readAccessor(doc, attributes[name]));
  return {
    position: read('POSITION'),
    normal: read('NORMAL'),
    uv: read('TEXCOORD_0'),
    joints: read('JOINTS_0'),
    weights: read('WEIGHTS_0'),
    index: readAccessor(doc, indices),
  };
}

/** Собрать GLB: `meshes` — [{name, position, normal, uv, index, translation}], одна текстура PNG на всё. */
export function writeGlb(meshes, png) {
  const chunks = [];
  let length = 0;
  const json = {
    asset: { version: '2.0', generator: 'osada models' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    accessors: [],
    bufferViews: [],
    materials: [{ name: 'atlas', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
    textures: [{ source: 0 }],
    images: [{ name: 'atlas', mimeType: 'image/png', bufferView: 0 }],
    buffers: [],
  };
  const addView = (data, target) => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, ...(target ? { target } : {}) });
    chunks.push(bytes, Buffer.alloc(pad));
    length += bytes.length + pad;
    return json.bufferViews.length - 1;
  };
  const addAccessor = (data, type, componentType, target, bounds) => {
    json.accessors.push({ bufferView: addView(data, target), componentType, count: data.length / WIDTH[type], type, ...bounds });
    return json.accessors.length - 1;
  };
  addView(png);
  for (const mesh of meshes) {
    const { min, max } = boundsOf(mesh.position);
    const primitive = {
      attributes: {
        POSITION: addAccessor(Float32Array.from(mesh.position), 'VEC3', 5126, 34962, { min, max }),
        NORMAL: addAccessor(Float32Array.from(mesh.normal), 'VEC3', 5126, 34962),
        TEXCOORD_0: addAccessor(Float32Array.from(mesh.uv), 'VEC2', 5126, 34962),
      },
      indices: addAccessor(Uint32Array.from(mesh.index), 'SCALAR', 5125, 34963),
      material: 0,
    };
    json.meshes.push({ name: mesh.name, primitives: [primitive] });
    json.nodes.push({ name: mesh.name, mesh: json.meshes.length - 1, translation: mesh.translation ?? [0, 0, 0] });
    json.scenes[0].nodes.push(json.nodes.length - 1);
  }
  json.buffers.push({ byteLength: length });
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4 !== 0) text += ' ';
  const head = Buffer.from(text);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + head.length + 8 + length, 8);
  header.writeUInt32LE(head.length, 12);
  header.write('JSON', 16, 'latin1');
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(length, 0);
  binHeader.write('BIN\0', 4, 'latin1');
  return Buffer.concat([header, head, binHeader, ...chunks]);
}

export function boundsOf(position) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < position.length; i++) {
    min[i % 3] = Math.min(min[i % 3], position[i]);
    max[i % 3] = Math.max(max[i % 3], position[i]);
  }
  return { min, max };
}

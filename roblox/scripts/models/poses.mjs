// Таблица поз для игры: `src/shared/unitPoses.ts`. Числа — целые, чтобы файл был компактным.
import { boundsOf } from './gltf.mjs';
import { quaternionOf, transformPoint } from './math.mjs';
import { strideOf } from './units.mjs';

export const POSITION_STEPS = 1000;
export const ROTATION_STEPS = 10000;

/** Центр детали и поворот в осях игры: импорт Roblox разворачивает модель на 180° вокруг вертикали. */
function placeOf(matrix, center) {
  const [x, y, z] = transformPoint(matrix, center);
  const [qx, qy, qz, qw] = quaternionOf(matrix);
  return [...[-x, y, -z].map((v) => Math.round(v * POSITION_STEPS)), ...[-qx, qy, -qz, qw].map((v) => Math.round(v * ROTATION_STEPS))];
}

export function posesModule(units, meshes) {
  const centers = Object.fromEntries(Object.entries(meshes).map(([name, mesh]) => {
    const { min, max } = boundsOf(mesh.position);
    return [name, min.map((v, i) => (v + max[i]) / 2)];
  }));
  const lines = [
    '// Сгенерировано `node scripts/models/build.mjs` из анимаций KayKit и своих движений (scripts/models/units.mjs).',
    '// Руками не править. Кадр — по 7 целых на деталь: центр x, y, z (тысячные метра) и кватернион x, y, z, w',
    '// (десятитысячные); «вперёд» — −Z, точка на земле — ноль.',
    '',
    "import type { UnitType } from 'game/types';",
    '',
    `export const POSITION_STEPS = ${POSITION_STEPS};`,
    `export const ROTATION_STEPS = ${ROTATION_STEPS};`,
    '',
    `export type UnitMesh =\n${Object.keys(meshes).map((name) => `  | '${name}'`).join('\n')};`,
    '',
    "export type ClipName = 'idle' | 'walk' | 'attack' | 'attack2' | 'build' | 'death';",
    '',
    'export interface PoseClip {',
    '  /** Зациклен: последний кадр плавно переходит в первый. */',
    '  loop: boolean;',
    '  frames: number;',
    '  data: readonly number[];',
    '}',
    '',
    'export interface UnitRig {',
    '  /** Меш каждой детали; порядок — как в кадрах. */',
    '  parts: readonly UnitMesh[];',
    '  /** Путь за один цикл шага, метры: по точкам, которыми юнит опирается на землю. */',
    '  strideM: number;',
    '  clips: { readonly [clip in ClipName]?: PoseClip };',
    '}',
    '',
    'export const UNIT_RIGS: Record<UnitType, UnitRig> = {',
  ];
  for (const [unit, { parts, clips }] of Object.entries(units)) {
    lines.push(`  ${unit}: {`, `    parts: [${parts.map((p) => `'${p.mesh}'`).join(', ')}],`, `    strideM: ${strideOf(clips.walk, parts.map((p) => meshes[p.mesh])).toFixed(2)},`, '    clips: {');
    for (const [name, clip] of Object.entries(clips)) {
      lines.push(`      ${name}: {`, `        loop: ${clip.loop},`, `        frames: ${clip.frames},`, '        data: [');
      for (let k = 0; k < clip.frames; k++) {
        const matrices = clip.at(k / (clip.loop ? clip.frames : clip.frames - 1));
        lines.push(`          ${matrices.flatMap((m, i) => placeOf(m, centers[parts[i].mesh])).map((v) => (v === 0 ? 0 : v)).join(', ')},`);
      }
      lines.push('        ],', '      },');
    }
    lines.push('    },', '  },');
  }
  lines.push('};', '');
  return lines.join('\n');
}

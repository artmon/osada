// Юниты Roblox-версии (спека .claude/roblox-grafika.md §4): таблица поз, выбор клипа, шаг без
// скольжения, повороты, гибель. Чистые правила — roblox/src/shared/unitMotion.ts.

import { describe, expect, it } from 'vitest';
import { FX, SPRITES, UNIT_ORDER, UNITS } from '../src/game/constants';
import type { UnitType } from '../src/game/types';
import { VIEW } from '../roblox/src/shared/cameraMath';
import { FX_VIEW, phaseOffset, releasePhase } from '../roblox/src/shared/fxModel';
import { UNIT_MESHES, UNIT_TEXTURES } from '../roblox/src/shared/models';
import {
  bankOf,
  blendShare,
  clipOf,
  clipPhase,
  deathAt,
  framesAt,
  inView,
  MOTION,
  placeOf,
  POSE_STRIDE,
  turnBetween,
  turnStep,
  UNIT_LOOK,
  unitHeight,
  walkCycleSec,
  type FramePair,
} from '../roblox/src/shared/unitMotion';
import { UNIT_RIGS, type ClipName, type PoseClip, type UnitMesh } from '../roblox/src/shared/unitPoses';

const clipsOf = (type: UnitType): [ClipName, PoseClip][] => Object.entries(UNIT_RIGS[type].clips) as [ClipName, PoseClip][];
const pair = (): FramePair => ({ from: 0, to: 0, share: 0 });

/** Место детали с мешем `mesh` в фазе клипа (ближайший кадр). */
function placeAt(type: UnitType, name: ClipName, mesh: UnitMesh, phase: number) {
  const { parts, clips } = UNIT_RIGS[type];
  const clip = clips[name];
  if (clip === undefined) throw new Error(`${type}: нет клипа ${name}`);
  const frame = Math.round(phase * (clip.loop ? clip.frames : clip.frames - 1)) % clip.frames;
  return placeOf(clip, parts.length, frame, parts.indexOf(mesh));
}

describe('таблица поз', () => {
  it('у каждого юнита есть все нужные клипы', () => {
    for (const type of UNIT_ORDER) {
      const names = clipsOf(type).map(([name]) => name);
      const wanted: ClipName[] = type === 'builder' ? ['idle', 'walk', 'build', 'death'] : ['idle', 'walk', 'attack', 'death'];
      expect(names).toEqual(expect.arrayContaining(wanted));
    }
    expect(UNIT_RIGS.infantry.clips.attack2).toBeDefined();
  });

  it('в кадрах ровно столько чисел, сколько деталей, а кватернионы единичные', () => {
    for (const type of UNIT_ORDER) {
      const count = UNIT_RIGS[type].parts.length;
      expect(count).toBeLessThanOrEqual(10);
      for (const [name, clip] of clipsOf(type)) {
        expect(clip.data.length, `${type} ${name}`).toBe(clip.frames * count * POSE_STRIDE);
        for (let frame = 0; frame < clip.frames; frame++) {
          for (let part = 0; part < count; part++) {
            const p = placeOf(clip, count, frame, part);
            expect(Math.hypot(p.qx, p.qy, p.qz, p.qw)).toBeCloseTo(1, 2);
          }
        }
      }
    }
  });

  // Глубину по вершинам мешей проверяет сборка моделей (`checkGround`), здесь — центры деталей.
  it('центры деталей не улетают от юнита и не уходят под землю', () => {
    for (const type of UNIT_ORDER) {
      const count = UNIT_RIGS[type].parts.length;
      for (const [name, clip] of clipsOf(type)) {
        for (let frame = 0; frame < clip.frames; frame++) {
          for (let part = 0; part < count; part++) {
            const p = placeOf(clip, count, frame, part);
            // Упавший всадник лежит во весь рост — дальше от точки юнита, чем кто-либо в бою.
            expect(Math.hypot(p.x, p.z), `${type} ${name} ${part}`).toBeLessThan(name === 'death' ? 3 : 2);
            expect(p.y, `${type} ${name} ${part}`).toBeGreaterThan(-0.05);
            expect(p.y, `${type} ${name} ${part}`).toBeLessThan(UNIT_LOOK[type].heightM + 0.9);
          }
        }
      }
    }
  });

  it('у каждого меша есть ID, и все ID разные', () => {
    const ids = Object.values(UNIT_MESHES).map((mesh) => mesh.meshId);
    for (const id of ids) expect(id).toMatch(/^\d+$/);
    expect(new Set(ids).size).toBe(ids.length);
    expect(UNIT_TEXTURES.own).not.toBe(UNIT_TEXTURES.enemy);
    for (const type of UNIT_ORDER) for (const mesh of UNIT_RIGS[type].parts) expect(UNIT_MESHES[mesh]).toBeDefined();
  });
});

describe('удар и выстрел попадают на releasePhase', () => {
  it('меч пехоты и всадника в момент удара впереди, а на замахе — нет', () => {
    for (const [type, name] of [['infantry', 'attack'], ['infantry', 'attack2'], ['cavalry', 'attack']] as const) {
      const hit = placeAt(type, name, 'sword', releasePhase(type));
      const swing = placeAt(type, name, 'sword', releasePhase(type) - 0.2);
      expect(hit.z, `${type} ${name}`).toBeLessThan(-0.5);
      expect(hit.z, `${type} ${name}`).toBeLessThan(swing.z - 0.3);
    }
  });

  it('стрела лежит на луке до выстрела и пропадает из рук сразу после', () => {
    const release = FX.releasePhase.archer;
    expect(placeAt('archer', 'attack', 'arrow', release - 0.03).z).toBeLessThan(-0.2);
    expect(placeAt('archer', 'attack', 'arrow', release + 0.05).z).toBeGreaterThan(0.1);
  });

  it('камень покидает ложку на вылете: до него он высоко, после — спрятан в раме', () => {
    const release = FX.releasePhase.siege;
    expect(placeAt('siege', 'attack', 'siegeStone', release - 0.02).y).toBeGreaterThan(1);
    expect(placeAt('siege', 'attack', 'siegeStone', release + 0.05).y).toBeLessThan(0.6);
  });

  it('молот строителя бьёт в фазу щепок', () => {
    const high = placeAt('builder', 'build', 'hammer', FX_VIEW.hammerPhase - 0.15);
    const low = placeAt('builder', 'build', 'hammer', FX_VIEW.hammerPhase + 0.05);
    expect(high.y - low.y).toBeGreaterThan(0.5);
  });
});

describe('выбор клипа и фазы', () => {
  it('пехота чередует удары, остальные бьют одним клипом', () => {
    const cycle = SPRITES.cycleSec.attack;
    const start = cycle * 10;
    expect(clipOf('infantry', 'attack', start + 0.01, 0)).toBe('attack');
    expect(clipOf('infantry', 'attack', start + cycle + 0.01, 0)).toBe('attack2');
    expect(clipOf('infantry', 'attack', start + 2 * cycle + 0.01, 0)).toBe('attack');
    expect(clipOf('cavalry', 'attack', start + cycle + 0.01, 0)).toBe('attack');
    expect(clipOf('infantry', 'walk', start, 0)).toBe('walk');
  });

  it('удар сменяется ровно на границе цикла, а не посреди взмаха', () => {
    const id = 7;
    const cycle = SPRITES.cycleSec.attack;
    for (let i = 0; i < 400; i++) {
      const [a, b] = [i * 0.01, (i + 1) * 0.01];
      if (clipOf('infantry', 'attack', a, id) === clipOf('infantry', 'attack', b, id)) continue;
      expect(clipPhase('infantry', 'attack', b, id)).toBeLessThan(0.011 / cycle);
    }
  });

  it('путь шага сходится с ходом опорной ноги в таблице поз — ноги не скользят', () => {
    for (const type of ['infantry', 'archer', 'builder', 'cavalry'] as const) {
      const { parts, clips } = UNIT_RIGS[type];
      const walk = clips.walk!;
      const legs = parts.flatMap((mesh, i) => (mesh.includes('Leg') ? [i] : []));
      // Стопа — низ детали: в покое нога стоит на земле, поэтому до стопы ровно высота центра.
      const foot = (frame: number, leg: number) => {
        const half = placeOf(clips.idle!, parts.length, 0, leg).y;
        const p = placeOf(walk, parts.length, frame % walk.frames, leg);
        return { y: p.y - half * (1 - 2 * (p.qx ** 2 + p.qz ** 2)), z: p.z - half * 2 * (p.qy * p.qz + p.qw * p.qx) };
      };
      const speeds: number[] = [];
      for (let frame = 0; frame < walk.frames; frame++) {
        for (const leg of legs) {
          const [from, to] = [foot(frame, leg), foot(frame + 1, leg)];
          // Опора — стопа у земли и уходит назад (+Z).
          if (from.y < 0.1 && to.z > from.z) speeds.push((to.z - from.z) * walk.frames);
        }
      }
      expect(speeds.length, type).toBeGreaterThan(2);
      // Среднее занижено кадрами отрыва стопы, наибольшее — разгар опоры: путь шага между ними.
      const mean = speeds.reduce((sum, v) => sum + v, 0) / speeds.length;
      expect(UNIT_RIGS[type].strideM, type).toBeGreaterThan(mean);
      expect(UNIT_RIGS[type].strideM, type).toBeLessThan(Math.max(...speeds) * 1.1);
    }
  });

  it('колёса катапульты за цикл прокатываются на путь шага', () => {
    // Радиус колеса — высота оси над землёй; за цикл один оборот.
    const radius = placeAt('siege', 'idle', 'siegeAxle', 0).y;
    expect(UNIT_RIGS.siege.strideM).toBeCloseTo(2 * Math.PI * radius, 1);
  });

  it('за цикл юнит проходит путь шага и не мельтешит', () => {
    for (const type of UNIT_ORDER) {
      const studs = walkCycleSec(type) * UNITS[type].speedTilesPerSec * VIEW.studsPerTile;
      expect(studs).toBeCloseTo(UNIT_RIGS[type].strideM * UNIT_LOOK[type].scale, 6);
      // Быстрее трёх шагов в секунду — мельтешение.
      expect(walkCycleSec(type)).toBeGreaterThan(0.33);
    }
  });

  it('фаза всегда 0..1, соседи не шагают в ногу', () => {
    for (const type of UNIT_ORDER) {
      for (const time of [0, 3.7, 912.4]) {
        const phase = clipPhase(type, 'walk', time, 5);
        expect(phase).toBeGreaterThanOrEqual(0);
        expect(phase).toBeLessThan(1);
      }
    }
    expect(clipPhase('infantry', 'walk', 4, 1)).not.toBeCloseTo(clipPhase('infantry', 'walk', 4, 2), 3);
    expect(phaseOffset(0)).toBe(0);
  });

  it('зацикленный клип переходит из последнего кадра в первый, разовый — замирает', () => {
    const out = pair();
    framesAt({ loop: true, frames: 4, data: [] }, 0.9, out);
    expect([out.from, out.to]).toEqual([3, 0]);
    expect(out.share).toBeCloseTo(0.6);
    framesAt({ loop: true, frames: 4, data: [] }, 1, out);
    expect([out.from, out.to]).toEqual([0, 1]);
    framesAt({ loop: false, frames: 4, data: [] }, 1, out);
    expect([out.from, out.to, out.share]).toEqual([3, 3, 0]);
    framesAt({ loop: false, frames: 4, data: [] }, 0.5, out);
    expect([out.from, out.to, out.share]).toEqual([1, 2, 0.5]);
  });
});

describe('плавность', () => {
  it('переход между позами — от 0 к 1 за blendSec', () => {
    expect(blendShare(0)).toBe(0);
    expect(blendShare(MOTION.blendSec / 2)).toBeCloseTo(0.5);
    expect(blendShare(MOTION.blendSec)).toBe(1);
    expect(blendShare(5)).toBe(1);
  });

  it('поворот идёт кратчайшим путём через ±π и сходится к цели', () => {
    expect(turnBetween(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(turnBetween(-3, 3)).toBeCloseTo(6 - 2 * Math.PI);
    let yaw = 3;
    for (let i = 0; i < 120; i++) yaw += turnStep(yaw, -3, 1 / 60);
    expect(turnBetween(yaw, -3)).toBeCloseTo(0, 5);
    // Долгий кадр не проскакивает цель.
    expect(turnStep(0, 1, 10)).toBeCloseTo(1);
    expect(turnStep(0, 1, 0)).toBe(0);
  });

  it('кренится только всадник, внутрь поворота и в пределах', () => {
    expect(bankOf('infantry', 5)).toBe(0);
    expect(bankOf('cavalry', 2)).toBeGreaterThan(0);
    expect(bankOf('cavalry', -100)).toBe(-MOTION.maxBank);
  });

  it('гибель: сначала падает, потом уходит в землю, потом исчезает', () => {
    expect(deathAt(0)).toEqual({ fall: 0, sink: 0, over: false });
    const lying = deathAt(MOTION.fallSec + 0.1);
    expect([lying.fall, lying.sink]).toEqual([1, 0]);
    expect(deathAt((MOTION.sinkFromSec + MOTION.deathSec) / 2).sink).toBeCloseTo(0.5);
    expect(deathAt(MOTION.deathSec).over).toBe(true);
  });
});

it('камень разбитой катапульты скатывается на землю, а не висит в воздухе', () => {
  expect(placeAt('siege', 'death', 'siegeStone', 0).y).toBeGreaterThan(0.9);
  const lying = placeAt('siege', 'death', 'siegeStone', 1).y;
  // Радиус камня 0,18 м: центр лежит чуть ниже этой высоты.
  expect(lying).toBeGreaterThan(0.05);
  expect(lying).toBeLessThan(0.2);
});

describe('размеры и экран', () => {
  it('люди чуть ниже клетки, всадник выше пехоты, катапульта ниже', () => {
    expect(unitHeight('infantry')).toBeLessThan(VIEW.studsPerTile);
    expect(unitHeight('cavalry')).toBeGreaterThan(unitHeight('infantry'));
    expect(unitHeight('siege')).toBeLessThan(unitHeight('infantry'));
  });

  it('за краем экрана и за камерой юнит не виден, у самого края — ещё виден', () => {
    expect(inView(0, 0, 100, 0.8, 0.45)).toBe(true);
    expect(inView(83, 0, 100, 0.8, 0.45)).toBe(true);
    expect(inView(120, 0, 100, 0.8, 0.45)).toBe(false);
    expect(inView(0, -70, 100, 0.8, 0.45)).toBe(false);
    expect(inView(0, 0, -5, 0.8, 0.45)).toBe(false);
  });
});

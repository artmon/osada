// Как движется юнит (спека `roblox-grafika.md` §4): какой клип и кадр показать, как быстро
// перебирать ногами, поворачиваться, падать. Чистый модуль: сами позы — в `unitPoses.ts`,
// применяет их client/entities.ts, проверки — в tests/robloxUnits.test.ts.

import { abs, floor, max, min } from 'platform';
import { SPRITES, UNITS } from 'game/constants';
import type { UnitType } from 'game/types';
import { VIEW } from './cameraMath';
import { animPhase, phaseOffset, type UnitAnim } from './fxModel';
import { POSITION_STEPS, ROTATION_STEPS, UNIT_RIGS, type ClipName, type PoseClip } from './unitPoses';

const PI = 3.14159265358979;

export interface UnitLook {
  /** Стадов в метре модели. */
  scale: number;
  /** Высота фигурки, метры: над ней рисуется полоска HP. */
  heightM: number;
  /** Наклон от камеры, радианы: иначе сверху видны одни макушки. */
  tilt: number;
}

export const UNIT_LOOK: Record<UnitType, UnitLook> = {
  infantry: { scale: 1.6, heightM: 2.35, tilt: 0.244 },
  archer: { scale: 1.6, heightM: 2.3, tilt: 0.244 },
  builder: { scale: 1.6, heightM: 2.25, tilt: 0.244 },
  cavalry: { scale: 1.35, heightM: 3.2, tilt: 0.14 },
  siege: { scale: 1.7, heightM: 1.6, tilt: 0 },
};

export const MOTION = {
  /** Переход от позы на экране к новому движению. */
  blendSec: 0.18,
  /** Доля оставшегося поворота за секунду (сглаживание к цели). */
  turnPerSec: 12,
  /** Наклон всадника внутрь поворота: радиан на радиан/с и предел. */
  bankPerTurn: 0.05,
  maxBank: 0.24,
  /** Гибель: падение, пауза, уход в землю. */
  fallSec: 0.55,
  sinkFromSec: 1.1,
  deathSec: 1.7,
  maxDying: 48,
  /** Раз в сколько кадров двигать юнита за краем экрана. */
  hiddenEvery: 4,
  /** Запас вокруг экрана, стады: тень и оружие выступают за точку юнита. */
  viewMargin: 6,
} as const;

/** Высота фигурки юнита, стады. */
export function unitHeight(unitType: UnitType): number {
  return UNIT_LOOK[unitType].heightM * UNIT_LOOK[unitType].scale;
}

/** Длительность цикла шага, сек: за неё юнит на своей скорости проходит ровно один шаг модели. */
export function walkCycleSec(unitType: UnitType): number {
  const look = UNIT_LOOK[unitType];
  return (UNIT_RIGS[unitType].strideM * look.scale) / (UNITS[unitType].speedTilesPerSec * VIEW.studsPerTile);
}

/** Клип движения; пехота чередует два удара от цикла к циклу. */
export function clipOf(unitType: UnitType, anim: UnitAnim, timeSec: number, id: number): ClipName {
  if (anim !== 'attack' || unitType !== 'infantry') return anim;
  const cycle = floor(timeSec / SPRITES.cycleSec.attack + phaseOffset(id));
  return cycle % 2 === 0 ? 'attack' : 'attack2';
}

/** Фаза клипа 0..1. Шаг идёт со скоростью юнита, остальное — по общим циклам: на них же завязаны эффекты. */
export function clipPhase(unitType: UnitType, anim: UnitAnim, timeSec: number, id: number): number {
  if (anim !== 'walk') return animPhase(anim, timeSec, id);
  const cycles = timeSec / walkCycleSec(unitType) + phaseOffset(id);
  return cycles - floor(cycles);
}

/** Два соседних кадра и доля пути между ними. */
export interface FramePair {
  from: number;
  to: number;
  share: number;
}

/** Кадры клипа в фазе 0..1; пишет в `out`, чтобы не создавать объект на юнита каждый кадр. */
export function framesAt(clip: PoseClip, phase: number, out: FramePair): void {
  const at = max(0, min(1, phase)) * (clip.loop ? clip.frames : clip.frames - 1);
  const index = floor(at);
  out.share = at - index;
  if (clip.loop) {
    out.from = index % clip.frames;
    out.to = (index + 1) % clip.frames;
  } else {
    out.from = min(index, clip.frames - 1);
    out.to = min(index + 1, clip.frames - 1);
  }
}

/** Место детали: центр (метры модели) и кватернион. */
export interface PartPlace {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

/** Чисел на деталь в таблице поз. */
export const POSE_STRIDE = 7;

/** Прочитать деталь `part` из `parts` в кадре `frame`. */
export function placeOf(clip: PoseClip, parts: number, frame: number, part: number): PartPlace {
  const at = (frame * parts + part) * POSE_STRIDE;
  const data = clip.data;
  return {
    x: data[at] / POSITION_STEPS,
    y: data[at + 1] / POSITION_STEPS,
    z: data[at + 2] / POSITION_STEPS,
    qx: data[at + 3] / ROTATION_STEPS,
    qy: data[at + 4] / ROTATION_STEPS,
    qz: data[at + 5] / ROTATION_STEPS,
    qw: data[at + 6] / ROTATION_STEPS,
  };
}

/** Доля новой позы через `ageSec` после смены движения. */
export function blendShare(ageSec: number): number {
  const t = max(0, min(1, ageSec / MOTION.blendSec));
  return t * t * (3 - 2 * t);
}

/** Кратчайший поворот от угла `from` к углу `to`, −π..π. */
export function turnBetween(from: number, to: number): number {
  const turns = (to - from) / (2 * PI);
  return (turns - floor(turns + 0.5)) * 2 * PI;
}

/** На сколько повернуться за кадр: плавно и не проскакивая цель. */
export function turnStep(yaw: number, target: number, dt: number): number {
  return turnBetween(yaw, target) * min(1, max(0, dt) * MOTION.turnPerSec);
}

/** Наклон внутрь поворота: влево — положительный. Кренится только всадник. */
export function bankOf(unitType: UnitType, turnPerSec: number): number {
  if (unitType !== 'cavalry') return 0;
  return max(-MOTION.maxBank, min(MOTION.maxBank, turnPerSec * MOTION.bankPerTurn));
}

/** Гибель: фаза падения 0..1 и какая доля высоты уже ушла в землю. */
export interface DeathMoment {
  fall: number;
  sink: number;
  over: boolean;
}

export function deathAt(ageSec: number): DeathMoment {
  const sink = (ageSec - MOTION.sinkFromSec) / (MOTION.deathSec - MOTION.sinkFromSec);
  return { fall: max(0, min(1, ageSec / MOTION.fallSec)), sink: max(0, min(1, sink)), over: ageSec >= MOTION.deathSec };
}

/**
 * Виден ли юнит: точка в осях камеры (x — вправо, y — вверх, `depth` — вперёд), стады;
 * `tanX`, `tanY` — тангенсы половин углов обзора.
 */
export function inView(x: number, y: number, depth: number, tanX: number, tanY: number): boolean {
  if (depth <= 0) return false;
  return abs(x) <= depth * tanX + MOTION.viewMargin && abs(y) <= depth * tanY + MOTION.viewMargin;
}

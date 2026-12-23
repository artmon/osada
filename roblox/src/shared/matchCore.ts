// Ядро серверного матча (спека §5.1): мир, ИИ, туман человека и тик с фиксированным шагом.
// Без Roblox API — тот же код исполняется в vitest.

import { clearArray } from 'platform';
import { createAiState, updateAi, type AiState } from 'game/ai';
import { SIMULATION } from 'game/constants';
import { createFogGrid, recomputeFog, updateFog, type FogGrid } from 'game/fog';
import { createMap, type GameMap } from 'game/map';
import type { Command, PlayerId } from 'game/types';
import { applyCommand, createWorld, updateWorld, type World } from 'game/world';
import { NET } from './protocol';
import { createClientView, type ClientView } from './replication';

export interface MatchCore {
  world: World;
  ai: AiState;
  /** Сторона человека (в соло — всегда 'player'). */
  side: PlayerId;
  fog: FogGrid;
  view: ClientView;
  /** Принятые команды человека, применяются в начале следующего шага. */
  pending: Command[];
  accumulatorSec: number;
  /** Номер отправки снапшота; общий у пакетов и надёжного сообщения одного раза. */
  seq: number;
  snapshotTimerSec: number;
  /** Сколько времени симуляции сброшено из-за отставания сервера. */
  droppedSec: number;
}

let sharedMap: GameMap | undefined;

/** Карта неизменяема и одна на все матчи сервера. */
function getMap(): GameMap {
  if (sharedMap === undefined) sharedMap = createMap();
  return sharedMap;
}

export function createSoloMatch(): MatchCore {
  const map = getMap();
  const world = createWorld(map);
  const side: PlayerId = 'player';
  const fog = createFogGrid(map, side);
  recomputeFog(world, fog);
  return {
    world,
    ai: createAiState(world),
    side,
    fog,
    view: createClientView(side),
    pending: [],
    accumulatorSec: 0,
    seq: 0,
    snapshotTimerSec: 0,
    droppedSec: 0,
  };
}

/** Один шаг симуляции — тот же порядок, что в вебе (src/main.ts, stepSimulation). */
function stepMatch(core: MatchCore, step: number): void {
  const world = core.world;
  clearArray(world.events);
  for (const command of core.pending) applyCommand(world, command);
  clearArray(core.pending);
  for (const command of updateAi(world, core.ai, step)) applyCommand(world, command);
  updateWorld(world, step);
  updateFog(world, core.fog, step);
}

/**
 * Продвинуть матч на `dt` секунд реального времени. Не больше NET.maxStepsPerFrame шагов
 * за вызов; лишнее отставание сбрасывается и копится в droppedSec. Возвращает число шагов.
 */
export function advanceMatch(core: MatchCore, dt: number): number {
  const step = SIMULATION.stepSec;
  core.accumulatorSec += dt;
  let steps = 0;
  while (core.accumulatorSec >= step && steps < NET.maxStepsPerFrame) {
    stepMatch(core, step);
    core.accumulatorSec -= step;
    steps++;
  }
  if (core.accumulatorSec >= step) {
    core.droppedSec += core.accumulatorSec;
    core.accumulatorSec = 0;
  }
  return steps;
}

/** Пора ли отправлять снапшот; при «да» увеличивает seq. */
export function snapshotDue(core: MatchCore, dt: number): boolean {
  core.snapshotTimerSec += dt;
  if (core.snapshotTimerSec < NET.snapshotIntervalSec) return false;
  core.snapshotTimerSec -= NET.snapshotIntervalSec;
  if (core.snapshotTimerSec > NET.snapshotIntervalSec) core.snapshotTimerSec = 0;
  core.seq++;
  return true;
}

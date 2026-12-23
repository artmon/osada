// Ядро серверного матча (спека §5.1): мир, ИИ (в соло), места людей с их туманом и тик с
// фиксированным шагом.
// Без Roblox API — тот же код исполняется в vitest.

import { clearArray } from 'platform';
import { createAiState, updateAi, type AiState } from 'game/ai';
import { PVP, SIMULATION } from 'game/constants';
import { createFogGrid, recomputeFog, updateFog, type FogGrid } from 'game/fog';
import { createMap, type GameMap } from 'game/map';
import type { Command, PlayerId } from 'game/types';
import { applyCommand, createWorld, updateWorld, type World } from 'game/world';
import { advancePresence, createPresence, isCancelled, setPresent, type Presence } from './presence';
import { NET } from './protocol';
import { createClientView, type ClientView } from './replication';

export type MatchMode = 'solo' | 'pvp';

/** Место человека в матче: его сторона, туман и то, что сервер считает известным клиенту. */
export interface MatchSeat {
  side: PlayerId;
  fog: FogGrid;
  view: ClientView;
}

export interface MatchCore {
  world: World;
  mode: MatchMode;
  /** ИИ стороны 'ai'; в PvP его нет. */
  ai: AiState | undefined;
  /** Соло — одно место ('player'); PvP — по месту на сторону, где есть человек. */
  seats: MatchSeat[];
  /** Принятые команды человека, применяются в начале следующего шага. */
  pending: Command[];
  accumulatorSec: number;
  /** Номер отправки снапшота; общий у пакетов и надёжного сообщения одного раза. */
  seq: number;
  snapshotTimerSec: number;
  /** Сколько времени симуляции сброшено из-за отставания сервера. */
  droppedSec: number;
  /** Присутствие людей (только PvP): ожидание второго, пауза, бюджет отсутствия. */
  presence: Presence | undefined;
}

let sharedMap: GameMap | undefined;

/** Карта неизменяема и одна на все матчи сервера. */
function getMap(): GameMap {
  if (sharedMap === undefined) sharedMap = createMap();
  return sharedMap;
}

function createSeat(world: World, side: PlayerId): MatchSeat {
  const fog = createFogGrid(world.map, side);
  recomputeFog(world, fog);
  return { side, fog, view: createClientView(side) };
}

function createCore(world: World, mode: MatchMode, ai: AiState | undefined, sides: readonly PlayerId[]): MatchCore {
  const seats: MatchSeat[] = [];
  for (const side of sides) seats.push(createSeat(world, side));
  return {
    world,
    mode,
    ai,
    seats,
    pending: [],
    accumulatorSec: 0,
    seq: 0,
    snapshotTimerSec: 0,
    droppedSec: 0,
    presence: undefined,
  };
}

export function createSoloMatch(): MatchCore {
  const world = createWorld(getMap());
  return createCore(world, 'solo', createAiState(world), ['player']);
}

/**
 * Матч двух людей: ИИ нет, действует лимит времени (спека §4.3). `sides` — стороны, за которые
 * играют люди; обычно обе, одна — только для проверки в Studio без второго клиента.
 */
export function createPvpMatch(sides: readonly PlayerId[] = ['player', 'ai']): MatchCore {
  const world = createWorld(getMap(), PVP.matchLimitSec);
  const core = createCore(world, 'pvp', undefined, sides);
  core.presence = createPresence();
  return core;
}

/** Отметить, что человек стороны пришёл или вышел (спека §7.2). */
export function setSidePresent(core: MatchCore, side: PlayerId, present: boolean): void {
  if (core.presence !== undefined) setPresent(core.presence, side, present);
}

/** Матч отменён без исхода: соперник не пришёл или оба вышли. */
export function matchCancelled(core: MatchCore): boolean {
  return core.presence !== undefined && isCancelled(core.presence);
}

/** Идёт ли партия: не на паузе, не ждёт второго игрока и не отменена. */
export function matchRunning(core: MatchCore): boolean {
  return core.presence === undefined || core.presence.status === 'running';
}

export function seatOf(core: MatchCore, side: PlayerId): MatchSeat | undefined {
  for (const seat of core.seats) {
    if (seat.side === side) return seat;
  }
  return undefined;
}

/** Один шаг симуляции — тот же порядок, что в вебе (src/main.ts, stepSimulation). */
function stepMatch(core: MatchCore, step: number): void {
  const world = core.world;
  clearArray(world.events);
  for (const command of core.pending) applyCommand(world, command);
  clearArray(core.pending);
  if (core.ai !== undefined) {
    for (const command of updateAi(world, core.ai, step)) applyCommand(world, command);
  }
  updateWorld(world, step);
  for (const seat of core.seats) updateFog(world, seat.fog, step);
}

/**
 * Продвинуть матч на `dt` секунд реального времени. Не больше NET.maxStepsPerFrame шагов
 * за вызов; лишнее отставание сбрасывается и копится в droppedSec. Возвращает число шагов.
 * В PvP сначала продвигается присутствие: пауза, неявка, исчерпанный бюджет отсутствия.
 */
export function advanceMatch(core: MatchCore, dt: number): number {
  const step = SIMULATION.stepSec;
  const presence = core.presence;
  if (presence !== undefined) {
    const hadForfeit = presence.forfeit !== undefined;
    // На паузе и в ожидании второго игрока симуляция стоит, время партии не идёт.
    if (advancePresence(presence, dt) !== 'running') return 0;
    if (!hadForfeit && presence.forfeit !== undefined) {
      core.pending.push({ type: 'surrender', player: presence.forfeit });
    }
  }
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

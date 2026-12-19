import type { Outcome, PlayerId } from './types';
import type { World } from './world';

/** Зафиксировать исход партии (первый сработавший исход остаётся окончательным). */
export function setOutcome(world: World, outcome: Exclude<Outcome, 'playing'>): void {
  if (world.outcome !== 'playing') return;
  world.outcome = outcome;
  world.outcomeAtSec = world.timeSec;
  world.events.push({ type: 'outcome', outcome });
}

/** Сдача игрока (спека §8, §10.3): сразу поражение, симуляция останавливается. */
export function surrender(world: World, player: PlayerId): void {
  if (world.outcome !== 'playing') return;
  setOutcome(world, player === 'player' ? 'defeat' : 'victory');
}

/** Разрушение постройки: падение замка завершает партию (спека §8). */
export function handleBuildingDestroyed(world: World, building: { owner: PlayerId; kind: string }): void {
  if (building.kind !== 'castle') return;
  setOutcome(world, building.owner === 'ai' ? 'victory' : 'defeat');
}

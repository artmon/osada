import type { Outcome, PlayerId, Winner } from './types';
import type { World } from './world';

export function otherPlayer(player: PlayerId): PlayerId {
  return player === 'player' ? 'ai' : 'player';
}

/** Исход от лица стороны: `'player'` — как его показывает веб-версия. */
export function outcomeFor(winner: Winner | undefined, side: PlayerId): Outcome {
  if (winner === undefined) return 'playing';
  if (winner === 'draw') return 'draw';
  return winner === side ? 'victory' : 'defeat';
}

/** Зафиксировать исход партии (первый сработавший исход остаётся окончательным). */
export function setWinner(world: World, winner: Winner): void {
  if (world.outcome !== 'playing') return;
  const outcome = outcomeFor(winner, 'player');
  if (outcome === 'playing') return;
  world.winner = winner;
  world.outcome = outcome;
  world.outcomeAtSec = world.timeSec;
  world.events.push({ type: 'outcome', outcome, winner });
}

/** Сдача стороны (спека §8, §10.3): побеждает другая сторона, симуляция останавливается. */
export function surrender(world: World, player: PlayerId): void {
  setWinner(world, otherPlayer(player));
}

/** Разрушение постройки: падение замка завершает партию (спека §8). */
export function handleBuildingDestroyed(world: World, building: { owner: PlayerId; kind: string }): void {
  if (building.kind !== 'castle') return;
  setWinner(world, otherPlayer(building.owner));
}

function castleHp(world: World, owner: PlayerId): number {
  for (const building of world.buildings) {
    if (building.owner === owner && building.kind === 'castle') return building.hp;
  }
  return 0;
}

/** Лимит времени (спека §8): побеждает сторона с большим HP замка, при равенстве — ничья. */
export function checkTimeLimit(world: World): void {
  if (world.limitSec === undefined || world.outcome !== 'playing') return;
  if (world.timeSec < world.limitSec) return;
  const player = castleHp(world, 'player');
  const ai = castleHp(world, 'ai');
  if (player === ai) setWinner(world, 'draw');
  else setWinner(world, player > ai ? 'player' : 'ai');
}

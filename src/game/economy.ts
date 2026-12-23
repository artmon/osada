import { ECONOMY, WORLD } from './constants';
import type { Building, PlayerId } from './types';
import type { World } from './world';

export const PLAYERS: readonly PlayerId[] = ['player', 'ai'];

export function hasCastle(world: World, owner: PlayerId): boolean {
  return world.buildings.some((b: Building) => b.owner === owner && b.kind === 'castle' && b.hp > 0);
}

/**
 * Контроль жилы: игрок владеет ею, если в радиусе 2 клеток от центра жилы
 * есть хотя бы один его живой юнит; если в радиусе есть юниты обоих игроков —
 * жила нейтральна (спека §6).
 */
function computeVeinController(world: World, veinCol: number, veinRow: number): PlayerId | undefined {
  // Достроенная шахта на клетке жилы принудительно удерживает контроль за своим владельцем.
  for (const building of world.buildings) {
    if (
      building.kind === 'mine' &&
      building.hp > 0 &&
      building.complete !== false &&
      building.col === veinCol &&
      building.row === veinRow
    ) {
      return building.owner;
    }
  }
  const cx = (veinCol + 0.5) * WORLD.tileSize;
  const cy = (veinRow + 0.5) * WORLD.tileSize;
  const radiusSq = (ECONOMY.veinControlRadiusTiles * WORLD.tileSize) ** 2;
  let playerNear = false;
  let aiNear = false;
  for (const unit of world.units) {
    if (unit.hp <= 0) continue;
    const dx = unit.x - cx;
    const dy = unit.y - cy;
    if (dx * dx + dy * dy > radiusSq) continue;
    if (unit.owner === 'player') playerNear = true;
    else aiNear = true;
    if (playerNear && aiNear) return undefined;
  }
  if (playerNear) return 'player';
  if (aiNear) return 'ai';
  return undefined;
}

/** Пересчитать контроллеров всех жил и доход/сек каждого игрока. */
export function recomputeControl(world: World): void {
  const controlled: Record<PlayerId, number> = { player: 0, ai: 0 };
  for (const vein of world.veins) {
    vein.controller = computeVeinController(world, vein.col, vein.row);
    if (vein.controller) controlled[vein.controller]++;
  }
  for (const player of PLAYERS) {
    const castleIncome = hasCastle(world, player) ? ECONOMY.castleIncomePerSec : 0;
    world.incomePerSec[player] = castleIncome + controlled[player] * ECONOMY.veinIncomePerSec;
  }
}

/**
 * Тик экономики: накопление золота и периодический (раз в 0.5 с) пересчёт
 * контроля жил. Газ не сгорает, накопление не ограничено (спека §6).
 */
export function updateEconomy(world: World, dt: number): void {
  world.controlTimer -= dt;
  if (world.controlTimer <= 1e-9) {
    recomputeControl(world);
    world.controlTimer += ECONOMY.controlIntervalSec;
    if (world.controlTimer <= 1e-9) world.controlTimer = ECONOMY.controlIntervalSec;
  }
  for (const player of PLAYERS) {
    world.gold[player] += world.incomePerSec[player] * dt;
  }
}

import { AI, MAP_LAYOUT, PRODUCTION, UNITS, WORLD } from './constants';
import { blockingBuilding } from './combat';
import { gateCells } from './production';
import { findPath } from './pathfinding';
import { isWalkable, nearestWalkable } from './map';
import type { Building, Command, PlayerId, TilePoint, Unit, UnitType, Vein } from './types';
import type { World } from './world';

const EPS = 1e-6;
const TILE = WORLD.tileSize;
const GUARD_CELL_OFFSETS: ReadonlyArray<{ dc: number; dr: number }> = [
  { dc: -1, dr: 0 },
  { dc: 1, dr: 0 },
  { dc: 0, dr: -1 },
  { dc: 0, dr: 1 },
  { dc: -1, dr: -1 },
  { dc: 1, dr: -1 },
  { dc: -1, dr: 1 },
  { dc: 1, dr: 1 },
];

export type AiWaveStage = 'bridge' | 'march' | 'assault';

export interface AiState {
  owner: PlayerId;
  opponent: PlayerId;
  thinkTimer: number;
  /** Ближайшие к своей базе жилы (id), которые ИИ держит. */
  targetVeinIds: number[];
  /** Задержка реакции на угрозу у замка, сек; null — таймер не запущен. */
  defenseDelayLeft: number | null;
  defenseActive: boolean;
  /** Всего заказов и по типам (для целевых долей состава). */
  orderCounts: Record<UnitType, number>;
  totalOrders: number;
  waveActive: boolean;
  waveStage: AiWaveStage | null;
  waveUnitIds: number[];
  waveBridgePoint: TilePoint | null;
  waveBasePoint: TilePoint | null;
  /** Сколько секунд нет живой осады (для детерминированного послабления). */
  noSiegeTimer: number;
}

function opponentOf(owner: PlayerId): PlayerId {
  return owner === 'player' ? 'ai' : 'player';
}

function unitTypes(): readonly UnitType[] {
  return ['infantry', 'archer', 'cavalry', 'siege'];
}

function emptyOrderCounts(): Record<UnitType, number> {
  return { infantry: 0, archer: 0, cavalry: 0, siege: 0 };
}

function findCastle(world: World, owner: PlayerId): Building | null {
  for (const building of world.buildings) {
    if (building.owner === owner && building.kind === 'castle' && building.hp > 0) return building;
  }
  return null;
}

function distanceToBuildingPx(building: Building, x: number, y: number): number {
  const left = building.col * TILE;
  const top = building.row * TILE;
  const right = left + building.cols * TILE;
  const bottom = top + building.rows * TILE;
  const nx = Math.max(left, Math.min(x, right));
  const ny = Math.max(top, Math.min(y, bottom));
  return Math.hypot(x - nx, y - ny);
}

function distanceTiles(x: number, y: number, col: number, row: number): number {
  return Math.hypot(x - (col + 0.5) * TILE, y - (row + 0.5) * TILE) / TILE;
}

function tileOfUnit(unit: Unit): TilePoint {
  return { col: Math.floor(unit.x / TILE), row: Math.floor(unit.y / TILE) };
}

function aliveUnits(world: World, owner: PlayerId): Unit[] {
  const result: Unit[] = [];
  for (const unit of world.units) {
    if (unit.owner === owner && unit.hp > 0) result.push(unit);
  }
  return result;
}

function findVein(world: World, id: number): Vein | null {
  for (const vein of world.veins) {
    if (vein.id === id) return vein;
  }
  return null;
}

function veinPathLength(world: World, start: TilePoint, vein: Vein): number {
  const goal = nearestWalkable(world.map, vein.col, vein.row, world.blockedTiles) ?? {
    col: vein.col,
    row: vein.row,
  };
  const path = findPath(world.map, start, goal, world.blockedTiles);
  return path ? path.length : Infinity;
}

function riverDistanceTiles(col: number): number {
  const riverStart = MAP_LAYOUT.river.col;
  const riverEnd = riverStart + MAP_LAYOUT.river.cols - 1;
  if (col < riverStart) return riverStart - col;
  if (col > riverEnd) return col - riverEnd;
  return 0;
}

/**
 * Две жилы под контроль ИИ (спека §12): ближайшая к своей базе центральная
 * и ближайшая к своей базе «своя» жила у реки. Выбор детерминирован по длине
 * проходимого пути от ворот базы.
 */
function computeTargetVeins(world: World, owner: PlayerId): number[] {
  const gates = gateCells(owner);
  const start = nearestWalkable(world.map, gates[0].col, gates[0].row, world.blockedTiles) ?? {
    col: gates[0].col,
    row: gates[0].row,
  };
  const scored = world.veins.map((vein) => ({
    vein,
    length: veinPathLength(world, start, vein),
    riverDistance: riverDistanceTiles(vein.col),
  }));
  scored.sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    if (a.vein.col !== b.vein.col) return a.vein.col - b.vein.col;
    return a.vein.row - b.vein.row;
  });
  const nearestCentral = scored[0];
  const riverCandidates = scored
    .filter((entry) => entry.riverDistance <= AI.riverVeinMaxDistanceTiles)
    .sort((a, b) => {
      if (a.length !== b.length) return a.length - b.length;
      if (a.vein.col !== b.vein.col) return a.vein.col - b.vein.col;
      return a.vein.row - b.vein.row;
    });
  const selected: Vein[] = [];
  if (nearestCentral) selected.push(nearestCentral.vein);
  if (riverCandidates.length > 0 && selected.length < AI.veinCount) {
    const riverPick = riverCandidates.find(
      (entry) => !selected.some((vein) => vein.id === entry.vein.id),
    );
    if (riverPick) selected.push(riverPick.vein);
  }
  for (const entry of scored) {
    if (selected.length >= AI.veinCount) break;
    if (!selected.some((vein) => vein.id === entry.vein.id)) selected.push(entry.vein);
  }
  return selected.map((vein) => vein.id);
}

export function createAiState(world: World, owner: PlayerId = 'ai'): AiState {
  return {
    owner,
    opponent: opponentOf(owner),
    thinkTimer: 0,
    targetVeinIds: computeTargetVeins(world, owner),
    defenseDelayLeft: null,
    defenseActive: false,
    orderCounts: emptyOrderCounts(),
    totalOrders: 0,
    waveActive: false,
    waveStage: null,
    waveUnitIds: [],
    waveBridgePoint: null,
    waveBasePoint: null,
    noSiegeTimer: 0,
  };
}

/** Детерминированная задержка реакции 1.5–3 с по id угрозы. */
function reactionDelayFor(threatId: number): number {
  const steps = Math.max(1, Math.round((AI.reactionMaxSec - AI.reactionMinSec) / AI.reactionStepSec));
  return (
    AI.reactionMinSec +
    ((threatId * AI.reactionHashMul) % (steps + 1)) * AI.reactionStepSec
  );
}

/** Полный сброс состояния волны (гибель/оборона): точки маршрута тоже обнуляются. */
function resetWave(ai: AiState): void {
  ai.waveActive = false;
  ai.waveStage = null;
  ai.waveUnitIds = [];
  ai.waveBridgePoint = null;
  ai.waveBasePoint = null;
}

function findNearestThreat(world: World, ai: AiState, castle: Building): Unit | null {
  const radiusPx = AI.defenseRadiusTiles * TILE;
  let best: Unit | null = null;
  let bestDist = Infinity;
  for (const unit of world.units) {
    if (unit.owner !== ai.opponent || unit.hp <= 0) continue;
    const dist = distanceToBuildingPx(castle, unit.x, unit.y);
    if (dist > radiusPx + EPS) continue;
    if (dist < bestDist - EPS || (Math.abs(dist - bestDist) <= EPS && best && unit.id < best.id)) {
      best = unit;
      bestDist = dist;
    }
  }
  return best;
}

/** Гарнизон и свободные юниты рядом с замком атакуют ближайшего к замку врага; осада отходит к воротам. */
function generateDefenseCommands(world: World, ai: AiState, commands: Command[]): void {
  const castle = findCastle(world, ai.owner);
  if (!castle) return;
  const threat = findNearestThreat(world, ai, castle);
  if (!threat) return;
  const gatherPx = AI.defenseGatherRadiusTiles * TILE;
  const gate = gateCells(ai.owner)[0];
  const attackIds: number[] = [];
  const retreatIds: number[] = [];

  for (const unit of world.units) {
    if (unit.owner !== ai.owner || unit.hp <= 0) continue;
    const dist = distanceToBuildingPx(castle, unit.x, unit.y);
    if (dist > gatherPx + EPS) continue;

    if (unit.type === 'siege') {
      const atGateTile = tileOfUnit(unit);
      const atGate = atGateTile.col === gate.col && atGateTile.row === gate.row;
      const movingToGate =
        unit.destination !== null &&
        unit.destination.col === gate.col &&
        unit.destination.row === gate.row &&
        unit.attackTargetId === null;
      if ((atGate && unit.attackTargetId === null && unit.destination === null) || movingToGate) continue;
      retreatIds.push(unit.id);
      continue;
    }

    if (unit.attackTargetId === threat.id) continue;
    attackIds.push(unit.id);
  }

  if (attackIds.length > 0) {
    commands.push({
      type: 'attackTarget',
      player: ai.owner,
      unitIds: attackIds,
      targetId: threat.id,
    });
  }
  if (retreatIds.length > 0) {
    commands.push({
      type: 'move',
      player: ai.owner,
      unitIds: retreatIds,
      col: gate.col,
      row: gate.row,
    });
  }
}

function guardCellsForVein(world: World, vein: Vein): TilePoint[] {
  const cells: TilePoint[] = [];
  for (const offset of GUARD_CELL_OFFSETS) {
    const col = vein.col + offset.dc;
    const row = vein.row + offset.dr;
    if (!isWalkable(world.map, col, row, world.blockedTiles)) continue;
    cells.push({ col, row });
  }
  if (cells.length > 0) return cells;
  const fallback = nearestWalkable(world.map, vein.col, vein.row, world.blockedTiles);
  return fallback ? [fallback] : [{ col: vein.col, row: vein.row }];
}

function isGuardCapable(unit: Unit): boolean {
  return unit.type === 'infantry' || unit.type === 'archer';
}

function distanceUnitToVein(unit: Unit, vein: Vein): number {
  return distanceTiles(unit.x, unit.y, vein.col, vein.row);
}

/** Юниты у жил, возврат захваченной жилы и назначение гарнизона. */
function generateVeinCommands(world: World, ai: AiState, commands: Command[]): void {
  const veins: Vein[] = [];
  for (const id of ai.targetVeinIds) {
    const vein = findVein(world, id);
    if (vein) veins.push(vein);
  }
  if (veins.length === 0) return;

  const units = aliveUnits(world, ai.owner);
  const waveSet = new Set<number>(ai.waveActive ? ai.waveUnitIds : []);
  const guardCells = new Map<number, TilePoint[]>();
  for (const vein of veins) guardCells.set(vein.id, guardCellsForVein(world, vein));

  const atAnyVein = (unit: Unit): boolean =>
    veins.some((vein) => distanceUnitToVein(unit, vein) <= AI.veinGuardRadiusTiles + EPS);

  const assigned = new Set<number>();

  // Приоритет: вернуть захваченную врагом жилу отрядом из 4+ свободных юнитов.
  for (const vein of veins) {
    if (vein.controller !== ai.opponent) continue;
    const free = units.filter(
      (unit) =>
        unit.type !== 'siege' &&
        !waveSet.has(unit.id) &&
        !assigned.has(unit.id) &&
        !atAnyVein(unit) &&
        unit.destination === null &&
        unit.attackTargetId === null &&
        !unit.attackMove,
    );
    if (free.length < AI.veinRetakeMinUnits) continue;
    const sorted = free
      .slice()
      .sort((a, b) => distanceUnitToVein(a, vein) - distanceUnitToVein(b, vein) || a.id - b.id);
    const squad = sorted.slice(0, AI.veinRetakeMinUnits);
    const cells = guardCells.get(vein.id) ?? [];
    const target = cells[0] ?? { col: vein.col, row: vein.row };
    const ids = squad.map((unit) => unit.id);
    for (const id of ids) assigned.add(id);
    commands.push({
      type: 'attackMove',
      player: ai.owner,
      unitIds: ids,
      col: target.col,
      row: target.row,
    });
  }

  const guardCapableCount = units.filter((unit) => isGuardCapable(unit) && !waveSet.has(unit.id)).length;
  const desiredGuards =
    guardCapableCount >= AI.veinThirdGuardArmy ? AI.veinGuardsMax : AI.veinGuardsMin;

  for (const vein of veins) {
    // Захваченную жилу либо уже штурмует отряд возврата, либо гарнизон не пополняем до 4+ свободных.
    if (vein.controller === ai.opponent) continue;
    const cells = guardCells.get(vein.id) ?? [];
    if (cells.length === 0) continue;

    const stationed = units.filter(
      (unit) =>
        isGuardCapable(unit) &&
        !waveSet.has(unit.id) &&
        distanceUnitToVein(unit, vein) <= AI.veinGuardRadiusTiles + EPS,
    );
    const enRoute = units.filter(
      (unit) =>
        isGuardCapable(unit) &&
        !waveSet.has(unit.id) &&
        unit.destination !== null &&
        cells.some((cell) => cell.col === unit.destination?.col && cell.row === unit.destination?.row),
    );
    const presentIds = new Set<number>();
    for (const unit of stationed) presentIds.add(unit.id);
    for (const unit of enRoute) presentIds.add(unit.id);
    let count = presentIds.size;
    if (count >= desiredGuards) continue;

    const usedCells = new Set<string>();
    for (const unit of enRoute) {
      if (unit.destination) usedCells.add(`${unit.destination.col},${unit.destination.row}`);
    }
    for (const unit of stationed) {
      usedCells.add(`${Math.floor(unit.x / TILE)},${Math.floor(unit.y / TILE)}`);
    }

    const free = units
      .filter(
        (unit) =>
          isGuardCapable(unit) &&
          !waveSet.has(unit.id) &&
          !assigned.has(unit.id) &&
          !atAnyVein(unit) &&
          unit.destination === null &&
          unit.attackTargetId === null &&
          !unit.attackMove,
      )
      .sort((a, b) => distanceUnitToVein(a, vein) - distanceUnitToVein(b, vein) || a.id - b.id);

    for (const unit of free) {
      if (count >= desiredGuards) break;
      let cell = cells.find((candidate) => !usedCells.has(`${candidate.col},${candidate.row}`));
      if (!cell) cell = cells[count % cells.length];
      usedCells.add(`${cell.col},${cell.row}`);
      assigned.add(unit.id);
      count++;
      commands.push({
        type: 'move',
        player: ai.owner,
        unitIds: [unit.id],
        col: cell.col,
        row: cell.row,
      });
    }
  }
}

function pickNextRecruitType(world: World, ai: AiState): UnitType | null {
  const queue = world.queues[ai.owner];
  if (queue.orders.length >= PRODUCTION.queueSize) return null;
  if (!findCastle(world, ai.owner)) return null;

  const aliveCount = aliveUnits(world, ai.owner).length;
  const effectiveArmy = aliveCount + queue.orders.length;
  const siegeAllowed = effectiveArmy >= AI.siegeMinArmy;

  if (ai.totalOrders < AI.firstInfantryCount) return 'infantry';

  if (
    queue.orders.length === 0 &&
    world.gold[ai.owner] > AI.richGold &&
    siegeAllowed &&
    world.gold[ai.owner] >= UNITS.siege.cost
  ) {
    return 'siege';
  }

  const nextTotal = ai.totalOrders + 1;
  let best: UnitType | null = null;
  let bestDeficit = -Infinity;
  for (const type of unitTypes()) {
    if (type === 'siege' && !siegeAllowed) continue;
    const deficit = AI.composition[type] * nextTotal - ai.orderCounts[type];
    if (deficit > bestDeficit + EPS) {
      bestDeficit = deficit;
      best = type;
    }
  }
  return best;
}

function generateRecruitCommand(world: World, ai: AiState, commands: Command[]): void {
  const type = pickNextRecruitType(world, ai);
  if (!type) return;
  if (world.gold[ai.owner] < UNITS[type].cost) return;
  ai.orderCounts[type]++;
  ai.totalOrders++;
  commands.push({ type: 'recruit', player: ai.owner, unitType: type });
}

/** Ближайший к своей базе мост и клетка на дальнем (противоположном) берегу в сторону врага. */
function nearestBridgeWaypoint(world: World, owner: PlayerId): TilePoint {
  const base = MAP_LAYOUT.bases[owner];
  const cx = base.castle.col + base.castle.cols / 2;
  const cy = base.castle.row + base.castle.rows / 2;
  let best: { col: number; row: number; cols: number; rows: number } = MAP_LAYOUT.bridges[0];
  let bestDist = Infinity;
  for (const bridge of MAP_LAYOUT.bridges) {
    const dist = Math.hypot(bridge.col + bridge.cols / 2 - cx, bridge.row + bridge.rows / 2 - cy);
    if (dist < bestDist - EPS) {
      bestDist = dist;
      best = bridge;
    }
  }
  const exitCol = owner === 'ai' ? best.col - 1 : best.col + best.cols;
  const exitRow = best.row + Math.floor(best.rows / 2);
  return nearestWalkable(world.map, exitCol, exitRow, world.blockedTiles) ?? {
    col: exitCol,
    row: exitRow,
  };
}

/** Проходимая клетка снаружи ворот базы (со стороны центра карты). */
function outsideGateCell(world: World, owner: PlayerId): TilePoint {
  const base = MAP_LAYOUT.bases[owner];
  const direction = base.gate.row > base.castle.row ? 1 : -1;
  const col = base.gate.col;
  const row = base.gate.row + direction;
  return nearestWalkable(world.map, col, row, world.blockedTiles) ?? { col, row };
}

function isOpponentSideOfRiver(unit: Unit, owner: PlayerId): boolean {
  const col = Math.floor(unit.x / TILE);
  if (owner === 'ai') return col < MAP_LAYOUT.river.col;
  return col >= MAP_LAYOUT.river.col + MAP_LAYOUT.river.cols;
}

function launchWave(world: World, ai: AiState, commands: Command[]): boolean {
  const units = aliveUnits(world, ai.owner);
  const targetVeins: Vein[] = [];
  for (const id of ai.targetVeinIds) {
    const vein = findVein(world, id);
    if (vein) targetVeins.push(vein);
  }
  const atVein = (unit: Unit): boolean =>
    targetVeins.some((vein) => distanceUnitToVein(unit, vein) <= AI.veinGuardRadiusTiles + EPS);

  const castle = findCastle(world, ai.owner);
  if (!castle) return false;
  const notAtVeins = units.filter((unit) => !atVein(unit));
  const infantry = notAtVeins
    .filter((unit) => unit.type === 'infantry')
    .sort(
      (a, b) =>
        distanceToBuildingPx(castle, a.x, a.y) - distanceToBuildingPx(castle, b.x, b.y) ||
        a.id - b.id,
    );
  const garrisonIds = new Set<number>(
    infantry.slice(0, Math.min(AI.garrisonInfantry, infantry.length)).map((unit) => unit.id),
  );
  const waveMembers = notAtVeins.filter((unit) => !garrisonIds.has(unit.id));
  if (waveMembers.length === 0) return false;

  const bridgePoint = nearestBridgeWaypoint(world, ai.owner);
  const basePoint = outsideGateCell(world, ai.opponent);
  ai.waveActive = true;
  ai.waveStage = 'bridge';
  ai.waveUnitIds = waveMembers.map((unit) => unit.id);
  ai.waveBridgePoint = bridgePoint;
  ai.waveBasePoint = basePoint;
  commands.push({
    type: 'attackMove',
    player: ai.owner,
    unitIds: ai.waveUnitIds,
    col: bridgePoint.col,
    row: bridgePoint.row,
  });
  return true;
}

function maybeLaunchWave(world: World, ai: AiState, commands: Command[]): void {
  if (ai.waveActive) return;
  const units = aliveUnits(world, ai.owner);
  const army = units.length;
  if (army < AI.waveMinArmy) return;

  const siegeCount = units.filter((unit) => unit.type === 'siege').length;
  const targetVeins: Vein[] = [];
  for (const id of ai.targetVeinIds) {
    const vein = findVein(world, id);
    if (vein) targetVeins.push(vein);
  }
  const playerHoldsBoth =
    targetVeins.length >= AI.veinCount &&
    targetVeins.every((vein) => vein.controller === ai.opponent);

  if (army >= AI.waveNoSiegeArmy) {
    launchWave(world, ai, commands);
    return;
  }
  if (playerHoldsBoth) return;
  if (siegeCount === 0 && ai.noSiegeTimer < AI.noSiegeWaveDelaySec) return;
  launchWave(world, ai, commands);
}

function selectSiegeTarget(
  world: World,
  siege: Unit,
  opponent: PlayerId,
  castle: Building,
): Building {
  const wall = blockingBuilding(world, siege, castle, 'wall');
  if (wall) return wall;

  let bestTower: Building | null = null;
  let bestDist = Infinity;
  for (const building of world.buildings) {
    if (building.owner !== opponent || building.kind !== 'tower' || building.hp <= 0) continue;
    const dist = distanceToBuildingPx(building, siege.x, siege.y);
    if (dist < bestDist - EPS || (Math.abs(dist - bestDist) <= EPS && bestTower && building.id < bestTower.id)) {
      bestTower = building;
      bestDist = dist;
    }
  }
  if (bestTower) return bestTower;
  return castle;
}

function runAssault(world: World, ai: AiState, commands: Command[], aliveWave: Unit[]): void {
  const opponentCastle = findCastle(world, ai.opponent);
  if (!opponentCastle) return;
  const siegeUnits = aliveWave.filter((unit) => unit.type === 'siege');
  const coverUnits = aliveWave.filter((unit) => unit.type !== 'siege');

  // Осада бьёт стены на пути, затем башни, затем замок.
  const groups = new Map<number, number[]>();
  for (const siege of siegeUnits) {
    const target = selectSiegeTarget(world, siege, ai.opponent, opponentCastle);
    if (siege.attackTargetId === target.id) continue;
    const ids = groups.get(target.id) ?? [];
    ids.push(siege.id);
    groups.set(target.id, ids);
  }
  for (const [targetId, ids] of groups) {
    commands.push({ type: 'attackTarget', player: ai.owner, unitIds: ids, targetId });
  }

  // Остальные прикрывают осаду рядом и атакуют встретившихся врагов.
  if (siegeUnits.length > 0) {
    const anchorUnit = siegeUnits.slice().sort((a, b) => a.id - b.id)[0];
    const anchorTile = tileOfUnit(anchorUnit);
    const anchorCell =
      nearestWalkable(world.map, anchorTile.col, anchorTile.row, world.blockedTiles) ?? anchorTile;
    const coverIds: number[] = [];
    for (const unit of coverUnits) {
      const anchorX = (anchorCell.col + 0.5) * TILE;
      const anchorY = (anchorCell.row + 0.5) * TILE;
      const dist = Math.hypot(unit.x - anchorX, unit.y - anchorY) / TILE;
      if (dist <= AI.waveCoverRadiusTiles + EPS) continue;
      if (
        unit.attackMove &&
        unit.attackMoveDestination &&
        unit.attackMoveDestination.col === anchorCell.col &&
        unit.attackMoveDestination.row === anchorCell.row
      ) {
        continue;
      }
      coverIds.push(unit.id);
    }
    if (coverIds.length > 0) {
      commands.push({
        type: 'attackMove',
        player: ai.owner,
        unitIds: coverIds,
        col: anchorCell.col,
        row: anchorCell.row,
      });
    }
    return;
  }

  // Осады не осталось — уцелевшие бойцы идут к воротам и бьют встреченных врагов.
  const basePoint = ai.waveBasePoint ?? outsideGateCell(world, ai.opponent);
  const moveIds: number[] = [];
  for (const unit of coverUnits) {
    const dist = distanceToBuildingPx(opponentCastle, unit.x, unit.y) / TILE;
    const alreadyGoing =
      unit.attackMove &&
      unit.attackMoveDestination !== null &&
      unit.attackMoveDestination.col === basePoint.col &&
      unit.attackMoveDestination.row === basePoint.row;
    if (alreadyGoing) continue;
    if (unit.attackTargetId !== null || dist <= AI.waveCoverRadiusTiles + EPS) continue;
    moveIds.push(unit.id);
  }
  if (moveIds.length > 0) {
    commands.push({
      type: 'attackMove',
      player: ai.owner,
      unitIds: moveIds,
      col: basePoint.col,
      row: basePoint.row,
    });
  }
}

function pruneWave(world: World, ai: AiState): Unit[] {
  const aliveIds = new Set<number>();
  for (const unit of world.units) {
    if (unit.hp > 0 && unit.owner === ai.owner) aliveIds.add(unit.id);
  }
  ai.waveUnitIds = ai.waveUnitIds.filter((id) => aliveIds.has(id));
  const aliveWave = world.units.filter(
    (unit) => unit.owner === ai.owner && unit.hp > 0 && ai.waveUnitIds.includes(unit.id),
  );
  if (aliveWave.length === 0) resetWave(ai);
  return aliveWave;
}

function updateWave(world: World, ai: AiState, commands: Command[]): void {
  const aliveWave = pruneWave(world, ai);
  if (!ai.waveActive || aliveWave.length === 0) return;

  if (ai.waveStage === 'bridge') {
    const bridgePoint = ai.waveBridgePoint;
    if (!bridgePoint) {
      ai.waveStage = 'march';
    } else {
      const allAcross = aliveWave.every((unit) => {
        if (isOpponentSideOfRiver(unit, ai.owner)) return true;
        const tile = tileOfUnit(unit);
        return Math.hypot(tile.col - bridgePoint.col, tile.row - bridgePoint.row) <= AI.waveBridgeArriveRadiusTiles;
      });
      if (allAcross) {
        ai.waveStage = 'march';
      } else {
        // Перевыдаём приказ бойцам, потерявшим его (например, после защиты базы).
        const pending = aliveWave.filter(
          (unit) =>
            !isOpponentSideOfRiver(unit, ai.owner) &&
            (!unit.attackMove ||
              !unit.attackMoveDestination ||
              unit.attackMoveDestination.col !== bridgePoint.col ||
              unit.attackMoveDestination.row !== bridgePoint.row),
        );
        if (pending.length > 0) {
          commands.push({
            type: 'attackMove',
            player: ai.owner,
            unitIds: pending.map((unit) => unit.id),
            col: bridgePoint.col,
            row: bridgePoint.row,
          });
        }
      }
    }
  }

  if (ai.waveStage === 'march') {
    const basePoint = ai.waveBasePoint ?? outsideGateCell(world, ai.opponent);
    ai.waveBasePoint = basePoint;
    const opponentCastle = findCastle(world, ai.opponent);
    const nearBase = aliveWave.some((unit) => {
      const tile = tileOfUnit(unit);
      if (
        Math.hypot(tile.col - basePoint.col, tile.row - basePoint.row) <=
        AI.waveBaseArriveRadiusTiles
      ) {
        return true;
      }
      if (!opponentCastle) return false;
      return distanceToBuildingPx(opponentCastle, unit.x, unit.y) / TILE <= AI.waveAssaultRadiusTiles;
    });
    if (nearBase) {
      ai.waveStage = 'assault';
    } else {
      // Повторно выдаём приказ идущим бойцам, если он был сброшен.
      const pending = aliveWave.filter(
        (unit) =>
          !unit.attackMove ||
          !unit.attackMoveDestination ||
          unit.attackMoveDestination.col !== basePoint.col ||
          unit.attackMoveDestination.row !== basePoint.row,
      );
      if (pending.length > 0) {
        commands.push({
          type: 'attackMove',
          player: ai.owner,
          unitIds: pending.map((unit) => unit.id),
          col: basePoint.col,
          row: basePoint.row,
        });
      }
    }
  }

  if (ai.waveStage === 'assault') runAssault(world, ai, commands, aliveWave);
}

/**
 * Тик ИИ (спека §12): мышление раз в 1 с + отсчёт задержки реакции на угрозу
 * каждый тик симуляции. Возвращает команды, которые нужно применить к миру.
 */
export function updateAi(world: World, ai: AiState, dt: number): Command[] {
  const commands: Command[] = [];
  if (world.outcome !== 'playing') return commands;
  const castle = findCastle(world, ai.owner);
  if (!castle) return commands;

  const hasSiege = world.units.some(
    (unit) => unit.owner === ai.owner && unit.type === 'siege' && unit.hp > 0,
  );
  ai.noSiegeTimer = hasSiege ? 0 : ai.noSiegeTimer + dt;

  let defenseIssued = false;
  const threat = findNearestThreat(world, ai, castle);
  if (!threat) {
    ai.defenseActive = false;
    ai.defenseDelayLeft = null;
  } else if (!ai.defenseActive) {
    if (ai.defenseDelayLeft === null) {
      ai.defenseDelayLeft = reactionDelayFor(threat.id);
    }
    ai.defenseDelayLeft -= dt;
    if (ai.defenseDelayLeft <= 0) {
      ai.defenseDelayLeft = null;
      ai.defenseActive = true;
      generateDefenseCommands(world, ai, commands);
      defenseIssued = true;
    }
  }

  ai.thinkTimer += dt;
  if (ai.thinkTimer < AI.thinkIntervalSec) return commands;
  ai.thinkTimer -= AI.thinkIntervalSec;

  if (ai.waveActive) pruneWave(world, ai);

  if (ai.defenseActive) {
    // Оборона базы важнее волны: распускаем волну, чтобы после защиты
    // она пересобралась и не осталась без приказов на полпути.
    if (ai.waveActive) resetWave(ai);
    if (!defenseIssued) generateDefenseCommands(world, ai, commands);
  } else {
    generateVeinCommands(world, ai, commands);
  }

  generateRecruitCommand(world, ai, commands);

  if (!ai.defenseActive) {
    if (ai.waveActive) updateWave(world, ai, commands);
    else maybeLaunchWave(world, ai, commands);
  }

  return commands;
}


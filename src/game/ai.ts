import { abs, ceil, copyArray, copySet, floor, hypot, INF, len, max, min, round, setSize, take } from 'platform';
import { sortBy } from './sort';
import { AI, BUILDINGS, COMBAT, MAP_LAYOUT, PRODUCTION, UNITS, WORLD } from './constants';
import { blockingBuilding } from './combat';
import { buildingFootprintTiles, canPlaceBuilding, canReachSite, isBuildingComplete, isProductionBuildingKind } from './construction';
import { gateCells } from './production';
import { findPath } from './pathfinding';
import { isWalkable, nearestWalkable, tileIndex } from './map';
import type {
  BuildableBuildingKind,
  Building,
  CombatUnitType,
  Command,
  PlayerId,
  TilePoint,
  Unit,
  UnitType,
  Vein,
} from './types';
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
  /** Задержка реакции на угрозу у замка, сек; undefined — таймер не запущен. */
  defenseDelayLeft: number | undefined;
  defenseActive: boolean;
  /** Всего боевых заказов и по типам (для целевых долей состава; строитель не входит). */
  orderCounts: Record<CombatUnitType, number>;
  totalOrders: number;
  waveActive: boolean;
  waveStage: AiWaveStage | undefined;
  waveUnitIds: number[];
  waveBridgePoint: TilePoint | undefined;
  waveBasePoint: TilePoint | undefined;
  /** Сколько секунд нет живой осады (для детерминированного послабления). */
  noSiegeTimer: number;
}

function opponentOf(owner: PlayerId): PlayerId {
  return owner === 'player' ? 'ai' : 'player';
}

function unitTypes(): readonly CombatUnitType[] {
  return ['infantry', 'archer', 'cavalry', 'siege'];
}

function emptyOrderCounts(): Record<CombatUnitType, number> {
  return { infantry: 0, archer: 0, cavalry: 0, siege: 0 };
}

const NEW_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'barracks',
  'stable',
  'workshop',
  'mine',
]);

function findCastle(world: World, owner: PlayerId): Building | undefined {
  for (const building of world.buildings) {
    if (building.owner === owner && building.kind === 'castle' && building.hp > 0) return building;
  }
  return undefined;
}

function distanceToBuildingPx(building: Building, x: number, y: number): number {
  const left = building.col * TILE;
  const top = building.row * TILE;
  const right = left + building.cols * TILE;
  const bottom = top + building.rows * TILE;
  const nx = max(left, min(x, right));
  const ny = max(top, min(y, bottom));
  return hypot(x - nx, y - ny);
}

function distanceTiles(x: number, y: number, col: number, row: number): number {
  return hypot(x - (col + 0.5) * TILE, y - (row + 0.5) * TILE) / TILE;
}

function tileOfUnit(unit: Unit): TilePoint {
  return { col: floor(unit.x / TILE), row: floor(unit.y / TILE) };
}

function aliveUnits(world: World, owner: PlayerId): Unit[] {
  const result: Unit[] = [];
  for (const unit of world.units) {
    if (unit.owner === owner && unit.hp > 0 && unit.type !== 'builder') result.push(unit);
  }
  return result;
}

function aliveBuilders(world: World, owner: PlayerId): Unit[] {
  const result: Unit[] = [];
  for (const unit of world.units) {
    if (unit.owner === owner && unit.hp > 0 && unit.type === 'builder') result.push(unit);
  }
  return result;
}

function queuedBuilderCount(world: World, owner: PlayerId): number {
  let count = 0;
  for (const order of world.queues[owner].orders) {
    if (order === 'builder') count++;
  }
  for (const building of world.buildings) {
    if (building.owner !== owner || building.hp <= 0 || !building.queue) continue;
    for (const order of building.queue.orders) {
      if (order === 'builder') count++;
    }
  }
  return count;
}

function findVein(world: World, id: number): Vein | undefined {
  for (const vein of world.veins) {
    if (vein.id === id) return vein;
  }
  return undefined;
}

function veinPathLength(world: World, start: TilePoint, vein: Vein): number {
  const goal = nearestWalkable(world.map, vein.col, vein.row, world.blockedTiles) ?? {
    col: vein.col,
    row: vein.row,
  };
  const path = findPath(world.map, start, goal, world.blockedTiles);
  return path ? len(path) : INF;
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
    pathLength: veinPathLength(world, start, vein),
    riverDistance: riverDistanceTiles(vein.col),
  }));
  sortBy(scored, (a, b) => {
    if (a.pathLength !== b.pathLength) return a.pathLength - b.pathLength;
    if (a.vein.col !== b.vein.col) return a.vein.col - b.vein.col;
    return a.vein.row - b.vein.row;
  });
  const nearestCentral = scored[0];
  // `scored` уже отсортирован тем же ключом, фильтр порядок сохраняет.
  const riverCandidates = scored.filter(
    (entry) => entry.riverDistance <= AI.riverVeinMaxDistanceTiles,
  );
  const selected: Vein[] = [];
  if (nearestCentral) selected.push(nearestCentral.vein);
  if (len(riverCandidates) > 0 && len(selected) < AI.veinCount) {
    const riverPick = riverCandidates.find(
      (entry) => !selected.some((vein) => vein.id === entry.vein.id),
    );
    if (riverPick) selected.push(riverPick.vein);
  }
  for (const entry of scored) {
    if (len(selected) >= AI.veinCount) break;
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
    defenseDelayLeft: undefined,
    defenseActive: false,
    orderCounts: emptyOrderCounts(),
    totalOrders: 0,
    waveActive: false,
    waveStage: undefined,
    waveUnitIds: [],
    waveBridgePoint: undefined,
    waveBasePoint: undefined,
    noSiegeTimer: 0,
  };
}

/** Детерминированная задержка реакции 1.5–3 с по id угрозы. */
function reactionDelayFor(threatId: number): number {
  const steps = max(1, round((AI.reactionMaxSec - AI.reactionMinSec) / AI.reactionStepSec));
  return (
    AI.reactionMinSec +
    ((threatId * AI.reactionHashMul) % (steps + 1)) * AI.reactionStepSec
  );
}

/** Полный сброс состояния волны (гибель/оборона): точки маршрута тоже обнуляются. */
function resetWave(ai: AiState): void {
  ai.waveActive = false;
  ai.waveStage = undefined;
  ai.waveUnitIds = [];
  ai.waveBridgePoint = undefined;
  ai.waveBasePoint = undefined;
}

function findNearestThreat(world: World, ai: AiState, castle: Building): Unit | undefined {
  const radiusPx = AI.defenseRadiusTiles * TILE;
  let best: Unit | undefined = undefined;
  let bestDist = INF;
  for (const unit of world.units) {
    if (unit.owner !== ai.opponent || unit.hp <= 0 || unit.type === 'builder') continue;
    const dist = distanceToBuildingPx(castle, unit.x, unit.y);
    if (dist > radiusPx + EPS) continue;
    if (dist < bestDist - EPS || (abs(dist - bestDist) <= EPS && best && unit.id < best.id)) {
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
  if (!threat) {
    generateAuxDefenseCommands(world, ai, commands);
    return;
  }
  const gatherPx = AI.defenseGatherRadiusTiles * TILE;
  const gate = gateCells(ai.owner)[0];
  const attackIds: number[] = [];
  const retreatIds: number[] = [];

  for (const unit of world.units) {
    if (unit.owner !== ai.owner || unit.hp <= 0) continue;
    const dist = distanceToBuildingPx(castle, unit.x, unit.y);
    if (dist > gatherPx + EPS) continue;

    if (unit.type === 'siege') {
      // Клетка ворот вмещает одного: остальные останавливаются рядом (спека §15).
      const atGate = distanceTiles(unit.x, unit.y, gate.col, gate.row) <= AI.siegeRetreatRadiusTiles + EPS;
      const movingToGate =
        unit.destination !== undefined &&
        unit.destination.col === gate.col &&
        unit.destination.row === gate.row &&
        unit.attackTargetId === undefined;
      if ((atGate && unit.attackTargetId === undefined && unit.destination === undefined) || movingToGate) continue;
      retreatIds.push(unit.id);
      continue;
    }

    if (unit.attackTargetId === threat.id) continue;
    attackIds.push(unit.id);
  }

  if (len(attackIds) > 0) {
    commands.push({
      type: 'attackTarget',
      player: ai.owner,
      unitIds: attackIds,
      targetId: threat.id,
    });
  }
  if (len(retreatIds) > 0) {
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
  if (len(cells) > 0) return cells;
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
  if (len(veins) === 0) return;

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
        unit.destination === undefined &&
        unit.attackTargetId === undefined &&
        !unit.attackMove,
    );
    if (len(free) < AI.veinRetakeMinUnits) continue;
    const sorted = sortBy(
      copyArray(free),
      (a, b) => distanceUnitToVein(a, vein) - distanceUnitToVein(b, vein) || a.id - b.id,
    );
    const squad = take(sorted, AI.veinRetakeMinUnits);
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

  const guardCapableCount = len(units.filter((unit) => isGuardCapable(unit) && !waveSet.has(unit.id)));
  const desiredGuards =
    guardCapableCount >= AI.veinThirdGuardArmy ? AI.veinGuardsMax : AI.veinGuardsMin;

  for (const vein of veins) {
    // Захваченную жилу либо уже штурмует отряд возврата, либо гарнизон не пополняем до 4+ свободных.
    if (vein.controller === ai.opponent) continue;
    const cells = guardCells.get(vein.id) ?? [];
    if (len(cells) === 0) continue;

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
        unit.destination !== undefined &&
        cells.some((cell) => cell.col === unit.destination?.col && cell.row === unit.destination?.row),
    );
    const presentIds = new Set<number>();
    for (const unit of stationed) presentIds.add(unit.id);
    for (const unit of enRoute) presentIds.add(unit.id);
    let count = setSize(presentIds);
    if (count >= desiredGuards) continue;

    const usedCells = new Set<string>();
    for (const unit of enRoute) {
      if (unit.destination) usedCells.add(`${unit.destination.col},${unit.destination.row}`);
    }
    for (const unit of stationed) {
      usedCells.add(`${floor(unit.x / TILE)},${floor(unit.y / TILE)}`);
    }

    const free = sortBy(
      units.filter(
        (unit) =>
          isGuardCapable(unit) &&
          !waveSet.has(unit.id) &&
          !assigned.has(unit.id) &&
          !atAnyVein(unit) &&
          unit.destination === undefined &&
          unit.attackTargetId === undefined &&
          !unit.attackMove,
      ),
      (a, b) => distanceUnitToVein(a, vein) - distanceUnitToVein(b, vein) || a.id - b.id,
    );

    for (const unit of free) {
      if (count >= desiredGuards) break;
      let cell = cells.find((candidate) => !usedCells.has(`${candidate.col},${candidate.row}`));
      if (!cell) cell = cells[count % len(cells)];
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

function isCombatType(unitType: UnitType): unitType is CombatUnitType {
  return unitType !== 'builder';
}

function allowedCombatTypes(kind: Building['kind']): readonly CombatUnitType[] {
  if (kind === 'castle') return unitTypes();
  const produces = BUILDINGS[kind].produces ?? [];
  return produces.filter(isCombatType);
}

function queuedCombatOrderCount(world: World, owner: PlayerId): number {
  let count = 0;
  for (const order of world.queues[owner].orders) {
    if (isCombatType(order)) count++;
  }
  for (const building of world.buildings) {
    if (building.owner !== owner || building.hp <= 0 || !building.queue) continue;
    if (!isBuildingComplete(building)) continue;
    for (const order of building.queue.orders) {
      if (isCombatType(order)) count++;
    }
  }
  return count;
}

function pickNextRecruitType(
  world: World,
  ai: AiState,
  allowed: readonly CombatUnitType[],
  effectiveArmy: number,
  queueEmpty: boolean,
  nextTotal: number,
  skipSurplus: boolean,
): CombatUnitType | undefined {
  const siegeAllowed = effectiveArmy >= AI.siegeMinArmy && allowed.includes('siege');

  if (ai.totalOrders < AI.firstInfantryCount && allowed.includes('infantry')) return 'infantry';

  if (
    queueEmpty &&
    world.gold[ai.owner] > AI.richGold &&
    siegeAllowed &&
    world.gold[ai.owner] >= UNITS.siege.cost
  ) {
    return 'siege';
  }

  let best: CombatUnitType | undefined = undefined;
  let bestDeficit = -INF;
  for (const unitType of unitTypes()) {
    if (!allowed.includes(unitType)) continue;
    if (unitType === 'siege' && !siegeAllowed) continue;
    const deficit = AI.composition[unitType] * nextTotal - ai.orderCounts[unitType];
    if (skipSurplus && deficit <= EPS) continue;
    if (deficit > bestDeficit + EPS) {
      bestDeficit = deficit;
      best = unitType;
    }
  }
  return best;
}

interface Budget {
  gold: number;
}

/**
 * Параллельные очереди ИИ: замок и все достроенные новые производственные
 * здания независимо заказывают разрешённые типы по целевым долям состава.
 */
function generateRecruitCommands(
  world: World,
  ai: AiState,
  commands: Command[],
  budget: Budget,
  effectiveArmyBase: number,
  castleReserveSlots: number,
): number {
  const castle = findCastle(world, ai.owner);
  interface Source {
    building: Building | undefined;
    queue: World['queues'][PlayerId];
    allowed: readonly CombatUnitType[];
  }
  const sources: Source[] = [];
  if (castle) {
    sources.push({
      building: undefined,
      queue: world.queues[ai.owner],
      allowed: allowedCombatTypes('castle'),
    });
  }
  for (const building of world.buildings) {
    if (
      building.owner !== ai.owner ||
      building.hp <= 0 ||
      building.kind === 'castle' ||
      !isProductionBuildingKind(building.kind) ||
      !isBuildingComplete(building) ||
      !building.queue
    ) {
      continue;
    }
    sources.push({
      building,
      queue: building.queue,
      allowed: allowedCombatTypes(building.kind),
    });
  }

  let pendingOrders = 0;
  let pendingCastleOrders = 0;
  for (const source of sources) {
    if (len(source.allowed) === 0) continue;
    const capacity =
      source.building === undefined
        ? PRODUCTION.queueSize - min(castleReserveSlots, PRODUCTION.queueSize)
        : PRODUCTION.queueSize;
    if (len(source.queue.orders) >= capacity) continue;
    // У замка учитываем уже добавленные в этом тике заказы (их максимум один).
    const queueEmpty = len(source.queue.orders) === 0 && pendingOrders === 0;
    const effectiveArmy = effectiveArmyBase + pendingOrders;
    const unitType = pickNextRecruitType(
      world,
      ai,
      source.allowed,
      effectiveArmy,
      queueEmpty,
      ai.totalOrders + 1,
      // Замок умеет всё и заказывает всегда; здание ждёт, пока его типы снова в дефиците.
      source.building !== undefined,
    );
    if (!unitType) continue;
    const cost = UNITS[unitType].cost;
    if (budget.gold < cost) continue;
    budget.gold -= cost;
    ai.orderCounts[unitType]++;
    ai.totalOrders++;
    pendingOrders++;
    if (source.building === undefined) pendingCastleOrders++;
    commands.push({
      type: 'recruit',
      player: ai.owner,
      unitType,
      ...(source.building ? { buildingId: source.building.id } : {}),
    });
  }
  return pendingCastleOrders;
}

function builderHireEligible(world: World, ai: AiState): boolean {
  if (len(aliveBuilders(world, ai.owner)) > 0) return false;
  if (queuedBuilderCount(world, ai.owner) > 0) return false;
  if (len(aliveUnits(world, ai.owner)) < AI.builderMinArmy) return false;
  if (world.gold[ai.owner] < UNITS.builder.cost) return false;
  if (!findCastle(world, ai.owner)) return false;
  return len(world.queues[ai.owner].orders) < PRODUCTION.queueSize;
}

function generateBuilderHireCommand(ai: AiState, commands: Command[]): void {
  // Стоимость строителя уже зарезервирована в бюджете производства.
  commands.push({ type: 'recruit', player: ai.owner, unitType: 'builder' });
}

function tileDistanceBetween(ax: number, ay: number, bx: number, by: number): number {
  return hypot(ax - bx, ay - by);
}

function buildingCenterTile(building: Building): { col: number; row: number } {
  return { col: building.col + building.cols / 2, row: building.row + building.rows / 2 };
}

function hasOwnBuildingNear(
  world: World,
  owner: PlayerId,
  kinds: readonly Building['kind'][],
  originCol: number,
  originRow: number,
  radiusTiles: number,
): boolean {
  for (const building of world.buildings) {
    if (building.owner !== owner || building.hp <= 0) continue;
    if (!kinds.includes(building.kind)) continue;
    const c = buildingCenterTile(building);
    if (tileDistanceBetween(c.col, c.row, originCol, originRow) <= radiusTiles + EPS) return true;
  }
  return false;
}

function footprintOverlapsRect(
  col: number,
  row: number,
  cols: number,
  rows: number,
  rect: { col: number; row: number; cols: number; rows: number },
): boolean {
  return (
    col < rect.col + rect.cols &&
    col + cols > rect.col &&
    row < rect.row + rect.rows &&
    row + rows > rect.row
  );
}

/** Препятствия без построек противника: их можно сломать, свои ИИ не сносит. */
function tilesWithoutOpponent(world: World, owner: PlayerId): Set<number> {
  const blocked = copySet(world.blockedTiles);
  for (const building of world.buildings) {
    if (building.owner === owner) continue;
    for (const tile of buildingFootprintTiles(building.col, building.row, building.cols, building.rows)) {
      blocked.delete(tileIndex(world.map, tile.col, tile.row));
    }
  }
  return blocked;
}

/** Полоса перед своими воротами: здание здесь заперло бы выход из замка. */
function gateApron(owner: PlayerId): { col: number; row: number; cols: number; rows: number } {
  const { gate, castle } = MAP_LAYOUT.bases[owner];
  const row = gate.row > castle.row ? gate.row + gate.rows : gate.row - AI.gateClearTiles;
  return { col: gate.col, row, cols: gate.cols, rows: AI.gateClearTiles };
}

/** Останется ли после постройки путь от своих ворот до ворот противника. */
function keepsWayOut(
  world: World,
  owner: PlayerId,
  spot: TilePoint,
  stats: { cols: number; rows: number },
): boolean {
  const blocked = tilesWithoutOpponent(world, owner);
  for (const tile of buildingFootprintTiles(spot.col, spot.row, stats.cols, stats.rows)) {
    blocked.add(tileIndex(world.map, tile.col, tile.row));
  }
  return findPath(world.map, gateCells(owner)[0], gateCells(opponentOf(owner))[0], blocked) !== undefined;
}

/**
 * Детерминированный поиск места рядом с точкой: вне кольца своих стен, не перед воротами,
 * достижимо для строителя и не перекрывает выход с базы.
 */
function findPlacementSpot(
  world: World,
  builder: Unit,
  kind: BuildableBuildingKind,
  originCol: number,
  originRow: number,
  radiusTiles: number,
): TilePoint | undefined {
  const stats = BUILDINGS[kind];
  const owner = builder.owner;
  const avoid = [MAP_LAYOUT.bases[owner].outer, gateApron(owner)];
  const span = ceil(radiusTiles);
  const spots: Array<TilePoint & { dist: number }> = [];
  for (let row = floor(originRow) - span; row <= floor(originRow) + span; row++) {
    for (let col = floor(originCol) - span; col <= floor(originCol) + span; col++) {
      if (avoid.some((rect) => footprintOverlapsRect(col, row, stats.cols, stats.rows, rect))) continue;
      const dist = tileDistanceBetween(
        col + stats.cols / 2,
        row + stats.rows / 2,
        originCol,
        originRow,
      );
      if (dist > radiusTiles + EPS) continue;
      if (canPlaceBuilding(world, kind, col, row)) spots.push({ col, row, dist });
    }
  }
  sortBy(spots, (a, b) =>
    abs(a.dist - b.dist) > EPS ? a.dist - b.dist : a.row - b.row || a.col - b.col,
  );
  const spot = spots.find(
    (candidate) =>
      canReachSite(world, builder, { ...candidate, cols: stats.cols, rows: stats.rows }) &&
      keepsWayOut(world, owner, candidate, stats),
  );
  return spot ? { col: spot.col, row: spot.row } : undefined;
}

/** Точка своего берега у ближайшего к базе моста. */
function ownBridgeShoreCell(world: World, owner: PlayerId): TilePoint {
  const base = MAP_LAYOUT.bases[owner];
  const cx = base.castle.col + base.castle.cols / 2;
  const cy = base.castle.row + base.castle.rows / 2;
  let best: { col: number; row: number; cols: number; rows: number } = MAP_LAYOUT.bridges[0];
  let bestDist = INF;
  for (const bridge of MAP_LAYOUT.bridges) {
    const dist = hypot(bridge.col + bridge.cols / 2 - cx, bridge.row + bridge.rows / 2 - cy);
    if (dist < bestDist - EPS) {
      bestDist = dist;
      best = bridge;
    }
  }
  const shoreCol = owner === 'ai' ? best.col + best.cols : best.col - 1;
  const shoreRow = best.row + floor(best.rows / 2);
  return (
    nearestWalkable(world.map, shoreCol, shoreRow, world.blockedTiles) ?? {
      col: shoreCol,
      row: shoreRow,
    }
  );
}

/** Своя недостройка, до которой строитель может дойти: недостижимая заняла бы его навсегда. */
function findUnfinishedOwnBuilding(world: World, builder: Unit): Building | undefined {
  for (const building of world.buildings) {
    if (building.owner !== builder.owner || building.hp <= 0 || building.complete !== false) continue;
    if (canReachSite(world, builder, building)) return building;
  }
  return undefined;
}

/**
 * Задачи свободного строителя ИИ (один приказ за тик мышления):
 * 1) продолжить свою стройку; 2) шахта на целевой жиле; 3) базовые казармы/
 * конюшня/мастерская; 4) передовая казарма у своего берега моста.
 */
function generateBuilderTaskCommands(
  world: World,
  ai: AiState,
  commands: Command[],
  budget: Budget,
): void {
  const builders = aliveBuilders(world, ai.owner);
  const builder = builders.find((unit) => unit.buildTargetId === undefined && unit.destination === undefined);
  if (!builder) return;

  // 1. Продолжить недостроенную свою постройку.
  const unfinished = findUnfinishedOwnBuilding(world, builder);
  if (unfinished) {
    commands.push({
      type: 'resumeBuild',
      player: ai.owner,
      builderIds: [builder.id],
      buildingId: unfinished.id,
    });
    return;
  }

  const castle = findCastle(world, ai.owner);
  if (!castle) return;
  const castleCenter = buildingCenterTile(castle);
  const army = len(aliveUnits(world, ai.owner));

  // 2. Шахты на целевых жилах.
  for (const veinId of ai.targetVeinIds) {
    const vein = findVein(world, veinId);
    if (!vein) continue;
    let occupied = false;
    for (const building of world.buildings) {
      if (building.hp <= 0) continue;
      if (
        vein.col >= building.col &&
        vein.col < building.col + building.cols &&
        vein.row >= building.row &&
        vein.row < building.row + building.rows
      ) {
        occupied = true;
        break;
      }
    }
    if (occupied) continue;
    const cost = BUILDINGS.mine.cost ?? 0;
    if (budget.gold < cost) continue;
    if (!canPlaceBuilding(world, 'mine', vein.col, vein.row)) continue;
    if (!canReachSite(world, builder, { col: vein.col, row: vein.row, cols: 1, rows: 1 })) continue;
    budget.gold -= cost;
    commands.push({
      type: 'build',
      player: ai.owner,
      builderIds: [builder.id],
      buildingKind: 'mine',
      col: vein.col,
      row: vein.row,
    });
    return;
  }

  // 3. Базовые производственные здания вне кольца стен.
  const baseChecks: Array<{ kind: BuildableBuildingKind; minArmy: number }> = [
    { kind: 'barracks', minArmy: AI.baseBarracksArmy },
    { kind: 'stable', minArmy: AI.baseStableArmy },
    { kind: 'workshop', minArmy: AI.baseWorkshopArmy },
  ];
  for (const check of baseChecks) {
    if (army < check.minArmy) continue;
    if (
      hasOwnBuildingNear(
        world,
        ai.owner,
        [check.kind],
        castleCenter.col,
        castleCenter.row,
        AI.baseBuildingRadiusTiles,
      )
    ) {
      continue;
    }
    const cost = BUILDINGS[check.kind].cost ?? 0;
    if (budget.gold < cost) continue;
    const spot = findPlacementSpot(
      world,
      builder,
      check.kind,
      castleCenter.col,
      castleCenter.row,
      AI.baseBuildSearchRadiusTiles,
    );
    if (!spot) continue;
    budget.gold -= cost;
    commands.push({
      type: 'build',
      player: ai.owner,
      builderIds: [builder.id],
      buildingKind: check.kind,
      col: spot.col,
      row: spot.row,
    });
    return;
  }

  // 4. Передовая казарма у своего берега ближайшего моста.
  if (army >= AI.forwardBarracksArmy && budget.gold >= AI.forwardBarracksGold) {
    const shore = ownBridgeShoreCell(world, ai.owner);
    if (
      !hasOwnBuildingNear(
        world,
        ai.owner,
        ['barracks'],
        shore.col,
        shore.row,
        AI.forwardBarracksBridgeRadiusTiles,
      )
    ) {
      const spot = findPlacementSpot(
        world,
        builder,
        'barracks',
        shore.col,
        shore.row,
        AI.forwardBuildSearchRadiusTiles,
      );
      if (spot) {
        budget.gold -= BUILDINGS.barracks.cost ?? 0;
        commands.push({
          type: 'build',
          player: ai.owner,
          builderIds: [builder.id],
          buildingKind: 'barracks',
          col: spot.col,
          row: spot.row,
        });
      }
    }
  }
}

/** Ближайший к своей базе мост и клетка на дальнем (противоположном) берегу в сторону врага. */
function nearestBridgeWaypoint(world: World, owner: PlayerId): TilePoint {
  const base = MAP_LAYOUT.bases[owner];
  const cx = base.castle.col + base.castle.cols / 2;
  const cy = base.castle.row + base.castle.rows / 2;
  let best: { col: number; row: number; cols: number; rows: number } = MAP_LAYOUT.bridges[0];
  let bestDist = INF;
  for (const bridge of MAP_LAYOUT.bridges) {
    const dist = hypot(bridge.col + bridge.cols / 2 - cx, bridge.row + bridge.rows / 2 - cy);
    if (dist < bestDist - EPS) {
      bestDist = dist;
      best = bridge;
    }
  }
  const exitCol = owner === 'ai' ? best.col - 1 : best.col + best.cols;
  const exitRow = best.row + floor(best.rows / 2);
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
  const col = floor(unit.x / TILE);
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
  const infantry = sortBy(
    notAtVeins.filter((unit) => unit.type === 'infantry'),
    (a, b) =>
      distanceToBuildingPx(castle, a.x, a.y) - distanceToBuildingPx(castle, b.x, b.y) ||
      a.id - b.id,
  );
  const garrisonIds = new Set<number>(
    take(infantry, AI.garrisonInfantry).map((unit) => unit.id),
  );
  const waveMembers = notAtVeins.filter((unit) => !garrisonIds.has(unit.id));
  if (len(waveMembers) === 0) return false;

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
  const army = len(units);
  if (army < AI.waveMinArmy) return;

  const siegeCount = len(units.filter((unit) => unit.type === 'siege'));
  const targetVeins: Vein[] = [];
  for (const id of ai.targetVeinIds) {
    const vein = findVein(world, id);
    if (vein) targetVeins.push(vein);
  }
  const playerHoldsBoth =
    len(targetVeins) >= AI.veinCount &&
    targetVeins.every((vein) => vein.controller === ai.opponent);

  if (army >= AI.waveNoSiegeArmy) {
    launchWave(world, ai, commands);
    return;
  }
  if (playerHoldsBoth) return;
  if (siegeCount === 0 && ai.noSiegeTimer < AI.noSiegeWaveDelaySec) return;
  launchWave(world, ai, commands);
}

function findNearestEnemyAuxBuilding(
  world: World,
  ai: AiState,
  castle: Building,
): Building | undefined {
  const radius = AI.defenseNewBuildingRadiusTiles * TILE;
  let best: Building | undefined = undefined;
  let bestDist = INF;
  for (const building of world.buildings) {
    if (building.owner !== ai.opponent || building.hp <= 0) continue;
    if (!NEW_BUILDING_KINDS.has(building.kind)) continue;
    const cx = (building.col + building.cols / 2) * TILE;
    const cy = (building.row + building.rows / 2) * TILE;
    const dist = distanceToBuildingPx(castle, cx, cy);
    if (dist > radius + EPS) continue;
    if (
      dist < bestDist - EPS ||
      (abs(dist - bestDist) <= EPS && best && building.id < best.id)
    ) {
      best = building;
      bestDist = dist;
    }
  }
  return best;
}

/** Свободные бойцы ИИ атакуют вражескую новую постройку рядом с замком. */
function generateAuxDefenseCommands(world: World, ai: AiState, commands: Command[]): void {
  const castle = findCastle(world, ai.owner);
  if (!castle) return;
  const target = findNearestEnemyAuxBuilding(world, ai, castle);
  if (!target) return;
  const gatherPx = AI.defenseGatherRadiusTiles * TILE;
  const attackIds: number[] = [];
  for (const unit of world.units) {
    if (unit.owner !== ai.owner || unit.hp <= 0 || unit.type === 'builder') continue;
    if (distanceToBuildingPx(castle, unit.x, unit.y) > gatherPx + EPS) continue;
    if (unit.destination !== undefined || unit.attackTargetId !== undefined || unit.attackMove) continue;
    attackIds.push(unit.id);
  }
  if (len(attackIds) > 0) {
    commands.push({
      type: 'attackTarget',
      player: ai.owner,
      unitIds: attackIds,
      targetId: target.id,
    });
  }
}

function selectSiegeTarget(
  world: World,
  siege: Unit,
  opponent: PlayerId,
  castle: Building,
): Building {
  const wall = blockingBuilding(world, siege, castle, 'wall');
  if (wall) return wall;

  let bestTower: Building | undefined = undefined;
  let bestDist = INF;
  for (const building of world.buildings) {
    if (building.owner !== opponent || building.kind !== 'tower' || building.hp <= 0) continue;
    const dist = distanceToBuildingPx(building, siege.x, siege.y);
    if (dist < bestDist - EPS || (abs(dist - bestDist) <= EPS && bestTower && building.id < bestTower.id)) {
      bestTower = building;
      bestDist = dist;
    }
  }
  if (bestTower) return bestTower;

  // Ближайшая вражеская новая постройка в радиусе 8 клеток от осады.
  let bestNew: Building | undefined = undefined;
  let bestNewDist = INF;
  const newRadius = AI.siegeNewBuildingRadiusTiles * TILE;
  for (const building of world.buildings) {
    if (building.owner !== opponent || building.hp <= 0) continue;
    if (!NEW_BUILDING_KINDS.has(building.kind)) continue;
    const dist = distanceToBuildingPx(building, siege.x, siege.y);
    if (dist > newRadius + EPS) continue;
    if (
      dist < bestNewDist - EPS ||
      (abs(dist - bestNewDist) <= EPS && bestNew && building.id < bestNew.id)
    ) {
      bestNew = building;
      bestNewDist = dist;
    }
  }
  if (bestNew) return bestNew;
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
  if (len(siegeUnits) > 0) {
    const anchorUnit = sortBy(copyArray(siegeUnits), (a, b) => a.id - b.id)[0];
    const anchorTile = tileOfUnit(anchorUnit);
    const anchorCell =
      nearestWalkable(world.map, anchorTile.col, anchorTile.row, world.blockedTiles) ?? anchorTile;
    const coverIds: number[] = [];
    for (const unit of coverUnits) {
      const anchorX = (anchorCell.col + 0.5) * TILE;
      const anchorY = (anchorCell.row + 0.5) * TILE;
      const dist = hypot(unit.x - anchorX, unit.y - anchorY) / TILE;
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
    if (len(coverIds) > 0) {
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
      unit.attackMoveDestination !== undefined &&
      unit.attackMoveDestination.col === basePoint.col &&
      unit.attackMoveDestination.row === basePoint.row;
    if (alreadyGoing) continue;
    if (unit.attackTargetId !== undefined || dist <= AI.waveCoverRadiusTiles + EPS) continue;
    moveIds.push(unit.id);
  }
  if (len(moveIds) > 0) {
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
  if (len(aliveWave) === 0) resetWave(ai);
  return aliveWave;
}

function walkableWavePoint(world: World, point: TilePoint | undefined): TilePoint | undefined {
  if (!point || isWalkable(world.map, point.col, point.row, world.blockedTiles)) return point;
  return nearestWalkable(world.map, point.col, point.row, world.blockedTiles);
}

interface Breach {
  building: Building;
  /** Свободная клетка вплотную к зданию, до которой можно дойти. */
  approach: TilePoint;
}

/** Первая постройка противника на пути к точке, если обойти его постройки нельзя. */
function findBreach(world: World, ai: AiState, from: TilePoint, point: TilePoint): Breach | undefined {
  const path = findPath(world.map, from, point, tilesWithoutOpponent(world, ai.owner));
  if (!path) return undefined;
  for (let i = 1; i < len(path); i++) {
    const cell = path[i];
    if (!world.blockedTiles.has(tileIndex(world.map, cell.col, cell.row))) continue;
    const building = world.buildings.find(
      (candidate) =>
        candidate.hp > 0 &&
        cell.col >= candidate.col &&
        cell.col < candidate.col + candidate.cols &&
        cell.row >= candidate.row &&
        cell.row < candidate.row + candidate.rows,
    );
    return building ? { building, approach: path[i - 1] } : undefined;
  }
  return undefined;
}

function isHeadingTo(unit: Unit, point: TilePoint): boolean {
  return (
    unit.attackMove &&
    unit.attackMoveDestination !== undefined &&
    unit.attackMoveDestination.col === point.col &&
    unit.attackMoveDestination.row === point.row
  );
}

/**
 * Повести бойцов волны к точке атакой-движением (кто уже идёт — не трогаем). Если игрок
 * застроил все пути, отрезанные пробивают проход: осада бьёт мешающее здание, остальные
 * подходят к нему и атакуют встреченное.
 */
function orderWaveTo(
  world: World,
  ai: AiState,
  units: readonly Unit[],
  point: TilePoint,
  commands: Command[],
): void {
  const free: number[] = [];
  let cut: Unit[] = [];
  for (const unit of units) {
    if (!world.fieldCache.connected(tileOfUnit(unit), point, world.blockedTiles)) cut.push(unit);
    else if (!isHeadingTo(unit, point)) free.push(unit.id);
  }
  if (len(free) > 0) {
    commands.push({
      type: 'attackMove',
      player: ai.owner,
      unitIds: free,
      col: point.col,
      row: point.row,
    });
  }

  while (len(cut) > 0) {
    // Отрезанные друг от друга группы пробиваются каждая со своей стороны.
    const from = tileOfUnit(cut[0]);
    const group = cut.filter(
      (unit) =>
        unit === cut[0] || world.fieldCache.connected(from, tileOfUnit(unit), world.blockedTiles),
    );
    cut = cut.filter((unit) => !group.includes(unit));
    const breach = findBreach(world, ai, from, point);
    if (!breach) continue;
    const siegeIds: number[] = [];
    const coverIds: number[] = [];
    for (const unit of group) {
      if (unit.type === 'siege') {
        if (unit.attackTargetId !== breach.building.id) siegeIds.push(unit.id);
        continue;
      }
      const reach = UNITS[unit.type].attackRangeTiles + COMBAT.aggressionExtraTiles;
      if (distanceToBuildingPx(breach.building, unit.x, unit.y) / TILE <= reach + EPS) continue;
      if (!isHeadingTo(unit, breach.approach)) coverIds.push(unit.id);
    }
    if (len(siegeIds) > 0) {
      commands.push({
        type: 'attackTarget',
        player: ai.owner,
        unitIds: siegeIds,
        targetId: breach.building.id,
      });
    }
    if (len(coverIds) > 0) {
      commands.push({
        type: 'attackMove',
        player: ai.owner,
        unitIds: coverIds,
        col: breach.approach.col,
        row: breach.approach.row,
      });
    }
  }
}

function updateWave(world: World, ai: AiState, commands: Command[]): void {
  const aliveWave = pruneWave(world, ai);
  if (!ai.waveActive || len(aliveWave) === 0) return;

  // На точке волны могли построить здание — без переноса бойцы стояли бы без цели.
  ai.waveBridgePoint = walkableWavePoint(world, ai.waveBridgePoint);
  ai.waveBasePoint = walkableWavePoint(world, ai.waveBasePoint);

  if (ai.waveStage === 'bridge') {
    const bridgePoint = ai.waveBridgePoint;
    if (!bridgePoint) {
      ai.waveStage = 'march';
    } else {
      const allAcross = aliveWave.every((unit) => {
        if (isOpponentSideOfRiver(unit, ai.owner)) return true;
        const tile = tileOfUnit(unit);
        return hypot(tile.col - bridgePoint.col, tile.row - bridgePoint.row) <= AI.waveBridgeArriveRadiusTiles;
      });
      if (allAcross) {
        ai.waveStage = 'march';
      } else {
        // Перевыдаём приказ бойцам, потерявшим его (например, после защиты базы).
        const pending = aliveWave.filter((unit) => !isOpponentSideOfRiver(unit, ai.owner));
        orderWaveTo(world, ai, pending, bridgePoint, commands);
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
        hypot(tile.col - basePoint.col, tile.row - basePoint.row) <=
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
      orderWaveTo(world, ai, aliveWave, basePoint, commands);
    }
  }

  if (ai.waveStage === 'assault') {
    // Отрезанные от базы игрока сначала пробивают проход, остальные штурмуют.
    const basePoint = ai.waveBasePoint ?? outsideGateCell(world, ai.opponent);
    const joined = aliveWave.filter((unit) =>
      world.fieldCache.connected(tileOfUnit(unit), basePoint, world.blockedTiles),
    );
    orderWaveTo(world, ai, aliveWave.filter((unit) => !joined.includes(unit)), basePoint, commands);
    if (len(joined) > 0) runAssault(world, ai, commands, joined);
  }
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
    ai.defenseDelayLeft = undefined;
  } else if (!ai.defenseActive) {
    if (ai.defenseDelayLeft === undefined) {
      ai.defenseDelayLeft = reactionDelayFor(threat.id);
    }
    ai.defenseDelayLeft -= dt;
    if (ai.defenseDelayLeft <= 0) {
      ai.defenseDelayLeft = undefined;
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

  const builderEligible = builderHireEligible(world, ai);
  const budget: Budget = { gold: world.gold[ai.owner] };
  const effectiveArmyBase =
    len(aliveUnits(world, ai.owner)) + queuedCombatOrderCount(world, ai.owner);
  const pendingCastleOrders = generateRecruitCommands(
    world,
    ai,
    commands,
    budget,
    effectiveArmyBase,
    builderEligible ? 1 : 0,
  );
  if (
    builderEligible &&
    budget.gold >= UNITS.builder.cost &&
    len(world.queues[ai.owner].orders) + pendingCastleOrders < PRODUCTION.queueSize
  ) {
    budget.gold -= UNITS.builder.cost;
    generateBuilderHireCommand(ai, commands);
  }
  generateBuilderTaskCommands(world, ai, commands, budget);

  if (!ai.defenseActive) {
    if (ai.waveActive) updateWave(world, ai, commands);
    else maybeLaunchWave(world, ai, commands);
    if (!ai.defenseActive) generateAuxDefenseCommands(world, ai, commands);
  }

  return commands;
}


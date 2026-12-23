import { floor, hypot, INF, isFiniteNumber, len, max, min, removeAt } from 'platform';
import {
  BUILD_ORDER,
  BUILDINGS,
  CONSTRUCTION,
  MAP_LAYOUT,
  RENDER,
  TERRAIN,
  WORLD,
} from './constants';
import { recomputeControl } from './economy';
import { inBounds, isWalkable, terrainAt, tileIndex } from './map';
import type {
  BuildCommand,
  BuildableBuildingKind,
  Building,
  BuildingKind,
  DeathFade,
  PlayerId,
  ProductionQueue,
  ResumeBuildCommand,
  TilePoint,
  Unit,
} from './types';
import { FlowField } from './pathfinding';
import { clearUnitPath, revalidateUnitRoutes } from './units';
import type { World } from './world';

const TILE = WORLD.tileSize;
const EPS = 1e-6;

/** Производственные здания (имеют очередь найма). */
export function isProductionBuildingKind(
  kind: BuildingKind,
): kind is 'castle' | 'barracks' | 'stable' | 'workshop' {
  return kind === 'castle' || kind === 'barracks' || kind === 'stable' || kind === 'workshop';
}

export function isBuildableKind(kind: string): kind is BuildableBuildingKind {
  return (BUILD_ORDER as readonly string[]).includes(kind);
}

/** Готово ли здание (старые/базовые постройки без complete считаются готовыми). */
export function isBuildingComplete(building: Building): boolean {
  return building.complete !== false;
}

/** Пустая очередь производства. */
export function createEmptyQueue(): ProductionQueue {
  return { orders: [], progressSec: 0, waitingForSlot: false };
}

export function buildingFootprintTiles(col: number, row: number, cols: number, rows: number): TilePoint[] {
  const tiles: TilePoint[] = [];
  for (let r = row; r < row + rows; r++) {
    for (let c = col; c < col + cols; c++) tiles.push({ col: c, row: r });
  }
  return tiles;
}

function veinOnTile(world: World, col: number, row: number): boolean {
  for (const vein of world.veins) {
    if (vein.col === col && vein.row === row) return true;
  }
  return false;
}

function buildingOccupies(world: World, col: number, row: number): boolean {
  for (const building of world.buildings) {
    if (building.hp <= 0) continue;
    if (
      col >= building.col &&
      col < building.col + building.cols &&
      row >= building.row &&
      row < building.row + building.rows
    ) {
      return true;
    }
  }
  return false;
}

function unitCenterInFootprint(world: World, col: number, row: number, cols: number, rows: number): boolean {
  for (const unit of world.units) {
    if (unit.hp <= 0) continue;
    const uc = floor(unit.x / TILE);
    const ur = floor(unit.y / TILE);
    if (uc >= col && uc < col + cols && ur >= row && ur < row + rows) return true;
  }
  return false;
}

/** Клетки прохода у замка игрока (2 клетки, спека §5). */
export function gateCells(owner: PlayerId): ReadonlyArray<TilePoint> {
  const base = owner === 'player' ? MAP_LAYOUT.bases.player : MAP_LAYOUT.bases.ai;
  const cells: TilePoint[] = [];
  for (let c = base.gate.col; c < base.gate.col + base.gate.cols; c++) {
    for (let r = base.gate.row; r < base.gate.row + base.gate.rows; r++) {
      cells.push({ col: c, row: r });
    }
  }
  return cells;
}

function isGateCell(col: number, row: number): boolean {
  for (const owner of ['player', 'ai'] as const) {
    for (const cell of gateCells(owner)) {
      if (cell.col === col && cell.row === row) return true;
    }
  }
  return false;
}

/**
 * Можно ли поставить постройку этого типа с левым верхним углом в (col, row).
 * Шахта — только на клетке жилы; barracks/stable/workshop — 2×2 равнины без жил;
 * footprint не пересекает живые постройки, центры юнитов и клетки проходов баз.
 */
export function canPlaceBuilding(
  world: World,
  kind: BuildableBuildingKind,
  col: number,
  row: number,
): boolean {
  const stats = BUILDINGS[kind];
  const cols = stats.cols;
  const rows = stats.rows;
  const tiles = buildingFootprintTiles(col, row, cols, rows);

  for (const tile of tiles) {
    if (!inBounds(world.map, tile.col, tile.row)) return false;
    if (isGateCell(tile.col, tile.row)) return false;
    if (buildingOccupies(world, tile.col, tile.row)) return false;
  }
  if (unitCenterInFootprint(world, col, row, cols, rows)) return false;

  if (kind === 'mine') {
    return tiles.every((tile) => veinOnTile(world, tile.col, tile.row));
  }

  for (const tile of tiles) {
    if (terrainAt(world.map, tile.col, tile.row) !== TERRAIN.PLAIN) return false;
    if (veinOnTile(world, tile.col, tile.row)) return false;
  }
  return true;
}

/**
 * Послать строителя к его стройке: ближайшая по пути клетка кольца, которую не занял
 * другой строитель этой же стройки. Не дойти ни до одной — назначение снимается,
 * строитель свободен, прогресс стройки остаётся.
 */
function sendBuilder(world: World, builder: Unit, building: Building): void {
  const start = { col: floor(builder.x / TILE), row: floor(builder.y / TILE) };
  const field = new FlowField(world.map, [start], world.blockedTiles);
  const taken = new Set<number>();
  for (const unit of world.units) {
    if (unit === builder || unit.hp <= 0 || unit.buildTargetId !== building.id) continue;
    const cell = unit.destination ?? { col: floor(unit.x / TILE), row: floor(unit.y / TILE) };
    taken.add(tileIndex(world.map, cell.col, cell.row));
  }
  let best: TilePoint | undefined = undefined;
  let bestDist = INF;
  let bestTaken = true;
  for (let row = building.row - 1; row <= building.row + building.rows; row++) {
    for (let col = building.col - 1; col <= building.col + building.cols; col++) {
      const dist = field.distAt(col, row);
      if (!isFiniteNumber(dist)) continue;
      const cellTaken = taken.has(tileIndex(world.map, col, row));
      // Свободная клетка всегда лучше занятой, среди равных — ближайшая.
      if (cellTaken === bestTaken ? dist < bestDist : bestTaken) {
        best = { col, row };
        bestDist = dist;
        bestTaken = cellTaken;
      }
    }
  }
  clearUnitPath(builder);
  builder.destination = best;
  builder.buildTargetId = best ? building.id : undefined;
}

/** Может ли юнит дойти хотя бы до одной клетки вплотную к прямоугольнику постройки. */
export function canReachSite(
  world: World,
  unit: Unit,
  site: { col: number; row: number; cols: number; rows: number },
): boolean {
  const from = { col: floor(unit.x / TILE), row: floor(unit.y / TILE) };
  for (let row = site.row - 1; row <= site.row + site.rows; row++) {
    for (let col = site.col - 1; col <= site.col + site.cols; col++) {
      if (world.fieldCache.connected(from, { col, row }, world.blockedTiles)) return true;
    }
  }
  return false;
}

function isCellOccupiedByUnit(world: World, col: number, row: number): boolean {
  for (const unit of world.units) {
    if (unit.hp <= 0) continue;
    if (floor(unit.x / TILE) === col && floor(unit.y / TILE) === row) return true;
  }
  return false;
}

/** Первая свободная проходимая клетка кольца вокруг здания для выхода юнита. */
export function findSpawnCellAround(world: World, building: Building): TilePoint | undefined {
  for (let row = building.row - 1; row <= building.row + building.rows; row++) {
    for (let col = building.col - 1; col <= building.col + building.cols; col++) {
      const inside =
        col >= building.col &&
        col < building.col + building.cols &&
        row >= building.row &&
        row < building.row + building.rows;
      if (inside) continue;
      if (!isWalkable(world.map, col, row, world.blockedTiles)) continue;
      if (isCellOccupiedByUnit(world, col, row)) continue;
      return { col, row };
    }
  }
  return undefined;
}

/** Создать фундамент/стройку (HP уже полное, клетки заблокированы). */
export function createBuildingSite(
  world: World,
  owner: PlayerId,
  kind: BuildableBuildingKind,
  col: number,
  row: number,
): Building {
  const stats = BUILDINGS[kind];
  const building: Building = {
    id: world.nextId++,
    owner,
    kind,
    col,
    row,
    cols: stats.cols,
    rows: stats.rows,
    hp: stats.hp,
    maxHp: stats.hp,
    complete: false,
    progressSec: 0,
  };
  if (kind !== 'mine') building.queue = createEmptyQueue();
  world.buildings.push(building);
  rebuildBlockedTiles(world);
  return building;
}

/** Пересобрать blockedTiles, сбросить кэш flow field и поправить маршруты после изменения построек. */
export function rebuildBlockedTiles(world: World): void {
  world.blockedTiles.clear();
  for (const building of world.buildings) {
    if (building.hp <= 0) continue;
    for (let row = building.row; row < building.row + building.rows; row++) {
      for (let col = building.col; col < building.col + building.cols; col++) {
        world.blockedTiles.add(tileIndex(world.map, col, row));
      }
    }
  }
  world.fieldCache.clear();
  revalidateUnitRoutes(world);
}

/** Снять ссылки на погибшую/снесённую цель у всех юнитов. */
export function clearEntityReferences(world: World, deadId: number): void {
  for (const unit of world.units) {
    if (unit.attackTargetId === deadId) {
      unit.attackTargetId = undefined;
      unit.destination = undefined;
      clearUnitPath(unit);
    }
    if (unit.autoTargetId === deadId) {
      unit.autoTargetId = undefined;
      if (unit.attackMove) {
        clearUnitPath(unit);
        unit.destination = unit.attackMoveDestination;
      }
    }
  }
}

/** Отвязать строителей от постройки (по умолчанию они останавливаются). */
export function detachBuilders(world: World, buildingId: number, stop = true): void {
  for (const unit of world.units) {
    if (unit.buildTargetId !== buildingId) continue;
    unit.buildTargetId = undefined;
    if (stop) {
      unit.destination = undefined;
      clearUnitPath(unit);
    }
  }
}

/** Затухание погибшей/снесённой сущности (общее для боя и сноса). */
export function pushDeathFade(
  world: World,
  x: number,
  y: number,
  radius: number,
  owner: PlayerId,
  unit?: Unit,
): void {
  const fade: DeathFade = { x, y, radius, owner, ttl: RENDER.deathFadeSec };
  if (unit) {
    fade.unitType = unit.type;
    fade.unitId = unit.id;
  }
  world.fades.push(fade);
}

/** Очистка ссылок после удаления постройки из world.buildings. */
export function cleanupRemovedBuilding(world: World, building: Building): void {
  detachBuilders(world, building.id, true);
  clearEntityReferences(world, building.id);
  rebuildBlockedTiles(world);
  if (building.kind === 'mine') recomputeControl(world);
}

function resetUnitOrdersForBuilder(unit: Unit): void {
  unit.attackTargetId = undefined;
  unit.autoTargetId = undefined;
  unit.attackMove = false;
  unit.attackMoveDestination = undefined;
  clearUnitPath(unit);
}

function findUnit(world: World, id: number): Unit | undefined {
  for (const unit of world.units) {
    if (unit.id === id) return unit;
  }
  return undefined;
}

function findBuilding(world: World, id: number): Building | undefined {
  for (const building of world.buildings) {
    if (building.id === id) return building;
  }
  return undefined;
}

function validBuilders(world: World, player: PlayerId, ids: readonly number[]): Unit[] {
  const result: Unit[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const unit = findUnit(world, id);
    if (!unit || unit.owner !== player || unit.hp <= 0 || unit.type !== 'builder') continue;
    result.push(unit);
  }
  return result;
}

/** Команда build: списание цены, создание стройки, назначение строителей. */
export function handleBuildCommand(world: World, command: BuildCommand): boolean {
  if (!isBuildableKind(command.buildingKind)) return false;
  const builders = validBuilders(world, command.player, command.builderIds);
  if (len(builders) === 0) return false;
  const kind = command.buildingKind;
  if (!canPlaceBuilding(world, kind, command.col, command.row)) return false;
  const cost = BUILDINGS[kind].cost ?? 0;
  if (world.gold[command.player] < cost) return false;

  world.gold[command.player] -= cost;
  if (command.player === 'player') world.stats.goldSpent += cost;
  const building = createBuildingSite(world, command.player, kind, command.col, command.row);
  for (const builder of builders) {
    resetUnitOrdersForBuilder(builder);
    sendBuilder(world, builder, building);
  }
  return true;
}

/** Команда resumeBuild: назначить строителей на свою недостроенную постройку. */
export function handleResumeBuildCommand(world: World, command: ResumeBuildCommand): boolean {
  const building = findBuilding(world, command.buildingId);
  if (!building || building.owner !== command.player || building.hp <= 0) return false;
  if (building.complete !== false) return false;
  const builders = validBuilders(world, command.player, command.builderIds);
  if (len(builders) === 0) return false;
  for (const builder of builders) {
    resetUnitOrdersForBuilder(builder);
    sendBuilder(world, builder, building);
  }
  return true;
}

/** Снос своей постройки (кроме замка) без возврата золота. */
export function demolishBuilding(world: World, player: PlayerId, buildingId: number): boolean {
  const index = world.buildings.findIndex((building) => building.id === buildingId);
  if (index < 0) return false;
  const building = world.buildings[index];
  if (building.owner !== player || building.hp <= 0 || building.kind === 'castle') return false;
  pushDeathFade(
    world,
    (building.col + building.cols / 2) * TILE,
    (building.row + building.rows / 2) * TILE,
    (max(building.cols, building.rows) * TILE) / 2,
    building.owner,
  );
  removeAt(world.buildings, index);
  cleanupRemovedBuilding(world, building);
  world.events.push({ type: 'buildingDestroyed', owner: building.owner, kind: building.kind });
  return true;
}

function distanceToBuildingRect(building: Building, x: number, y: number): number {
  const left = building.col * TILE;
  const top = building.row * TILE;
  const right = left + building.cols * TILE;
  const bottom = top + building.rows * TILE;
  const nx = max(left, min(x, right));
  const ny = max(top, min(y, bottom));
  return hypot(x - nx, y - ny);
}

/**
 * Тик стройки: каждый строитель в радиусе работы даёт +dt прогресса
 * (несколько строителей ускоряют пропорционально). При завершении здание
 * становится готовым, строители освобождаются, шахта сразу пересчитывает контроль.
 */
export function updateConstruction(world: World, dt: number): void {
  const workRadiusPx = CONSTRUCTION.workRangeTiles * TILE;
  for (const building of world.buildings) {
    if (building.complete !== false || building.hp <= 0) continue;
    const total = BUILDINGS[building.kind].buildTimeSec ?? 0;
    let workers = 0;
    for (const unit of world.units) {
      if (
        unit.owner !== building.owner ||
        unit.hp <= 0 ||
        unit.type !== 'builder' ||
        unit.buildTargetId !== building.id ||
        unit.destination !== undefined
      ) {
        continue;
      }
      if (distanceToBuildingRect(building, unit.x, unit.y) <= workRadiusPx + EPS) workers++;
      // Вытолкнули из радиуса работы — возвращается сам.
      else sendBuilder(world, unit, building);
    }
    let progress = building.progressSec ?? 0;
    if (workers > 0) progress = min(total, progress + workers * dt);
    building.progressSec = progress;
    if (progress >= total - EPS) {
      building.progressSec = total;
      building.complete = true;
      detachBuilders(world, building.id, true);
      if (building.kind === 'mine') recomputeControl(world);
    }
  }
}

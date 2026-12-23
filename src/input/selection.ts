import type { Camera } from '../camera/camera';
import { INPUT, SELECTION, UNITS, WORLD } from '../game/constants';
import { isBuildingVisibleTo, isUnitVisibleTo, type FogGrid } from '../game/fog';
import type { BuildableBuildingKind, Building, Command, PlayerId, ScreenRect, Unit } from '../game/types';
import { buildingAtTile, veinAtTile, type World } from '../game/world';
import type { Keyboard } from './keyboard';

const GROUP_COUNT = SELECTION.groupCount;

/** Ближайший вражеский юнит под мировой точкой (ЛКМ по врагу — атака цели). */
export function pickEnemyUnitAt(
  units: readonly Unit[],
  owner: 'player' | 'ai',
  worldX: number,
  worldY: number,
): Unit | undefined {
  let best: Unit | undefined = undefined;
  let bestDistSq = Infinity;
  for (const unit of units) {
    if (unit.owner === owner || unit.hp <= 0) continue;
    const radius = UNITS[unit.type].radiusTiles * WORLD.tileSize * SELECTION.clickRadiusScale;
    const dx = unit.x - worldX;
    const dy = unit.y - worldY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= radius * radius && distSq < bestDistSq) {
      best = unit;
      bestDistSq = distSq;
    }
  }
  return best;
}

/** Ближайший свой юнит под мировой точкой (клик). */
export function pickPlayerUnitAt(units: readonly Unit[], worldX: number, worldY: number): Unit | undefined {
  let best: Unit | undefined = undefined;
  let bestDistSq = Infinity;
  for (const unit of units) {
    if (unit.owner !== 'player') continue;
    const radius = UNITS[unit.type].radiusTiles * WORLD.tileSize * SELECTION.clickRadiusScale;
    const dx = unit.x - worldX;
    const dy = unit.y - worldY;
    const distSq = dx * dx + dy * dy;
    if (distSq <= radius * radius && distSq < bestDistSq) {
      best = unit;
      bestDistSq = distSq;
    }
  }
  return best;
}

/** Вражеский юнит и постройка под точкой, которые игрок видит: скрытое туманом клик не выдаёт. */
export function pickVisibleTargets(
  world: World,
  fog: FogGrid,
  worldX: number,
  worldY: number,
): { enemyUnit: Unit | undefined; building: Building | undefined } {
  const col = Math.floor(worldX / WORLD.tileSize);
  const row = Math.floor(worldY / WORLD.tileSize);
  const visibleUnits = world.units.filter((unit) => isUnitVisibleTo(fog, unit));
  const building = buildingAtTile(world, col, row);
  return {
    enemyUnit: pickEnemyUnitAt(visibleUnits, fog.owner, worldX, worldY),
    building: building && isBuildingVisibleTo(fog, building) ? building : undefined,
  };
}

/** ID своих юнитов, чей центр попал в мировой прямоугольник выделения. */
export function selectPlayerUnitIdsInRect(
  units: readonly Unit[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number[] {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const ids: number[] = [];
  for (const unit of units) {
    if (unit.owner !== 'player') continue;
    if (unit.x >= minX && unit.x <= maxX && unit.y >= minY && unit.y <= maxY) ids.push(unit.id);
  }
  return ids;
}

/** Что находится под курсором при клике ЛКМ (спека §10.2). */
export interface PrimaryClickContext {
  shiftKey: boolean;
  selectedCount: number;
  playerUnitId: number | undefined;
  enemyUnitId: number | undefined;
  building: { id: number; owner: PlayerId; incomplete?: boolean } | undefined;
  onVein: boolean;
}

export type PrimaryClickAction =
  | { type: 'select'; unitId: number; additive: boolean }
  | { type: 'attack'; targetId: number }
  | { type: 'building'; buildingId: number; incomplete: boolean }
  | { type: 'move' }
  | { type: 'none' };

/**
 * ЛКМ — универсальная кнопка (спека §10.1–10.2): по своему юниту выделяет
 * (Shift добавляет), по своей постройке выбирает её либо продолжает стройку,
 * по земле отдаёт приказ движения, по врагу — приказ атаки цели.
 */
export function resolvePrimaryClick(context: PrimaryClickContext): PrimaryClickAction {
  if (context.playerUnitId !== undefined) {
    return { type: 'select', unitId: context.playerUnitId, additive: context.shiftKey };
  }
  if (context.building && context.building.owner === 'player') {
    return {
      type: 'building',
      buildingId: context.building.id,
      incomplete: context.building.incomplete === true,
    };
  }
  if (context.shiftKey) return { type: 'none' };
  if (context.selectedCount === 0) return { type: 'none' };
  if (context.enemyUnitId !== undefined) return { type: 'attack', targetId: context.enemyUnitId };
  if (context.building) return { type: 'attack', targetId: context.building.id };
  if (context.onVein) return { type: 'none' };
  return { type: 'move' };
}

function digitIndex(code: string): number {
  let digit = 0;
  if (code.startsWith('Digit')) digit = Number(code.slice(5));
  else if (code.startsWith('Numpad')) digit = Number(code.slice(6));
  if (!Number.isInteger(digit) || digit < 1 || digit > GROUP_COUNT) return -1;
  return digit - 1;
}

interface Point {
  x: number;
  y: number;
}

/**
 * Выделение и приказы игрока (спека §10.1–10.2):
 * рамка ЛКМ / Shift-добавление / Esc / Ctrl+A / отряды Ctrl+1–9 и 1–9,
 * ЛКМ по земле — движение, по врагу — атака цели, по своей постройке — выбор
 * или resumeBuild строителями, Q+ЛКМ — атака-движение, Space — стоп.
 * Выбор кнопки постройки включает режим размещения; ПКМ-клик/Esc его отменяют.
 * ПКМ с перетаскиванием — камера. Все клавиши — по event.code.
 */
export class Selection {
  private readonly selected = new Set<number>();
  private selectedBuilding: number | undefined = undefined;
  private placement: BuildableBuildingKind | undefined = undefined;
  private dragStart: Point | undefined = undefined;
  private dragCurrent: Point | undefined = undefined;
  private attackMoveArmed = false;
  private readonly groups: Array<Set<number>> = Array.from({ length: GROUP_COUNT }, () => new Set<number>());
  private readonly unsubscribeKey: () => void;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    keyboard: Keyboard,
    private readonly camera: Camera,
    private readonly getWorld: () => World,
    private readonly getFog: () => FogGrid,
    private readonly emit: (command: Command) => void,
    private readonly isHudPoint: (x: number, y: number) => boolean = () => false,
    private readonly onOrder: () => void = () => {},
  ) {
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    this.unsubscribeKey = keyboard.onKeyDown(this.onKeyDown);
  }

  get selectedIds(): ReadonlySet<number> {
    return this.selected;
  }

  /** Выбранная своя постройка (если её снесли/разрушили — undefined). */
  get selectedBuildingId(): number | undefined {
    if (this.selectedBuilding === undefined) return undefined;
    const world = this.getWorld();
    const alive = world.buildings.some(
      (building) =>
        building.id === this.selectedBuilding && building.owner === 'player' && building.hp > 0,
    );
    if (!alive) {
      this.selectedBuilding = undefined;
      return undefined;
    }
    return this.selectedBuilding;
  }

  get isAttackMoveArmed(): boolean {
    return this.attackMoveArmed;
  }

  /** Что размещается; если выделенные строители погибли, режим заканчивается. */
  get placementKind(): BuildableBuildingKind | undefined {
    if (this.placement !== undefined && this.aliveSelectedBuilderIds(this.getWorld()).length === 0) {
      this.placement = undefined;
    }
    return this.placement;
  }

  get isPlacementMode(): boolean {
    return this.placementKind !== undefined;
  }

  /** Включить режим размещения постройки (кнопка постройки в панели строителя). */
  beginPlacement(kind: BuildableBuildingKind): void {
    if (this.aliveSelectedBuilderIds(this.getWorld()).length === 0) return;
    this.placement = kind;
    this.attackMoveArmed = false;
    this.dragStart = undefined;
    this.dragCurrent = undefined;
  }

  /** Отменить режим размещения, не сбрасывая выделение. */
  cancelPlacement(): void {
    this.placement = undefined;
  }

  /** Сбросить выделение, отряды и режимы (например, при рестарте). */
  clear(): void {
    this.deselect();
    for (const group of this.groups) group.clear();
  }

  /** Снять выделение юнитов/постройки и активные режимы (ПКМ/Esc). */
  deselect(): void {
    this.selected.clear();
    this.selectedBuilding = undefined;
    this.placement = undefined;
    this.dragStart = undefined;
    this.dragCurrent = undefined;
    this.attackMoveArmed = false;
  }

  /** ПКМ-клик/Esc: активный режим размещения отменяется первым, иначе сброс выделения. */
  cancelOrDeselect(): void {
    if (this.placement !== undefined) {
      this.placement = undefined;
      return;
    }
    this.deselect();
  }

  get dragRect(): ScreenRect | undefined {
    if (!this.dragStart || !this.dragCurrent) return undefined;
    const x = Math.min(this.dragStart.x, this.dragCurrent.x);
    const y = Math.min(this.dragStart.y, this.dragCurrent.y);
    return {
      x,
      y,
      width: Math.abs(this.dragCurrent.x - this.dragStart.x),
      height: Math.abs(this.dragCurrent.y - this.dragStart.y),
    };
  }

  destroy(): void {
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    this.unsubscribeKey();
  }

  private point(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private alivePlayerSelectedIds(world: World): number[] {
    const ids: number[] = [];
    for (const unit of world.units) {
      if (unit.owner === 'player' && unit.hp > 0 && this.selected.has(unit.id)) ids.push(unit.id);
    }
    return ids;
  }

  private aliveSelectedBuilderIds(world: World): number[] {
    const ids: number[] = [];
    for (const unit of world.units) {
      if (
        unit.owner === 'player' &&
        unit.hp > 0 &&
        unit.type === 'builder' &&
        this.selected.has(unit.id)
      ) {
        ids.push(unit.id);
      }
    }
    return ids;
  }

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (this.getWorld().outcome !== 'playing') return;
    const p = this.point(e);
    if (this.isHudPoint(p.x, p.y)) {
      if (e.button === 0) this.attackMoveArmed = false;
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    if (this.placement !== undefined) {
      this.issueBuildClick(p);
      return;
    }
    if (this.attackMoveArmed) {
      this.attackMoveArmed = false;
      this.issueAttackMove(e);
      return;
    }
    this.dragStart = p;
    this.dragCurrent = p;
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.dragStart) return;
    this.dragCurrent = this.point(e);
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button !== 0 || !this.dragStart) return;
    const start = this.dragStart;
    const end = this.point(e);
    this.dragStart = undefined;
    this.dragCurrent = undefined;

    const world = this.getWorld();
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    if (distance <= INPUT.dragThresholdPx) {
      this.handlePrimaryClick(end, e.shiftKey);
      return;
    }

    const minX = Math.min(start.x, end.x);
    const minY = Math.min(start.y, end.y);
    const maxX = Math.max(start.x, end.x);
    const maxY = Math.max(start.y, end.y);
    const a = this.camera.screenToWorld(minX, minY);
    const b = this.camera.screenToWorld(maxX, maxY);
    const ids = selectPlayerUnitIdsInRect(world.units, a.x, a.y, b.x, b.y);
    if (!e.shiftKey) this.selected.clear();
    this.selectedBuilding = undefined;
    for (const id of ids) this.selected.add(id);
  };

  private worldPointAtScreen(screen: Point): { x: number; y: number } | undefined {
    const worldPoint = this.camera.screenToWorld(screen.x, screen.y);
    if (
      worldPoint.x < 0 ||
      worldPoint.y < 0 ||
      worldPoint.x >= WORLD.width ||
      worldPoint.y >= WORLD.height
    ) {
      return undefined;
    }
    return worldPoint;
  }

  private issueBuildClick(screen: Point): void {
    const kind = this.placement;
    this.placement = undefined;
    if (!kind) return;
    const worldPoint = this.worldPointAtScreen(screen);
    if (!worldPoint) return;
    const world = this.getWorld();
    const builderIds = this.aliveSelectedBuilderIds(world);
    if (builderIds.length === 0) return;
    const col = Math.floor(worldPoint.x / WORLD.tileSize);
    const row = Math.floor(worldPoint.y / WORLD.tileSize);
    this.onOrder();
    this.emit({
      type: 'build',
      player: 'player',
      builderIds,
      buildingKind: kind,
      col,
      row,
    });
  }

  private issueAttackMove(e: MouseEvent): void {
    if (this.selected.size === 0) return;
    const worldPoint = this.worldPointAtScreen(this.point(e));
    if (!worldPoint) return;
    const col = Math.floor(worldPoint.x / WORLD.tileSize);
    const row = Math.floor(worldPoint.y / WORLD.tileSize);
    const world = this.getWorld();
    if (veinAtTile(world, col, row)) return;
    const unitIds = this.alivePlayerSelectedIds(world);
    if (unitIds.length === 0) return;
    this.onOrder();
    this.emit({ type: 'attackMove', player: 'player', unitIds, col, row });
  }

  /**
   * Клик ЛКМ: выделение своего юнита/постройки либо приказ движения/атаки
   * (спека §10.2). Решение принимает чистая resolvePrimaryClick.
   */
  private handlePrimaryClick(screen: Point, shiftKey: boolean): void {
    const world = this.getWorld();
    const point = this.camera.screenToWorld(screen.x, screen.y);
    const playerUnit = pickPlayerUnitAt(world.units, point.x, point.y);
    const worldPoint = this.worldPointAtScreen(screen);

    // Клик за пределами карты (рамка мира) — только выделение, без приказа.
    if (!worldPoint) {
      if (!playerUnit) return;
      if (!shiftKey) this.selected.clear();
      this.selectedBuilding = undefined;
      this.selected.add(playerUnit.id);
      return;
    }

    const col = Math.floor(worldPoint.x / WORLD.tileSize);
    const row = Math.floor(worldPoint.y / WORLD.tileSize);
    const { enemyUnit, building: buildingHere } = pickVisibleTargets(
      world,
      this.getFog(),
      worldPoint.x,
      worldPoint.y,
    );
    const action = resolvePrimaryClick({
      shiftKey,
      selectedCount: this.alivePlayerSelectedIds(world).length,
      playerUnitId: playerUnit ? playerUnit.id : undefined,
      enemyUnitId: enemyUnit ? enemyUnit.id : undefined,
      building: buildingHere
        ? {
            id: buildingHere.id,
            owner: buildingHere.owner,
            incomplete: buildingHere.complete === false,
          }
        : undefined,
      onVein: veinAtTile(world, col, row) !== undefined,
    });

    if (action.type === 'select') {
      if (!action.additive) this.selected.clear();
      this.selectedBuilding = undefined;
      this.selected.add(action.unitId);
      return;
    }
    if (action.type === 'building') {
      const building = world.buildings.find(
        (candidate) => candidate.id === action.buildingId && candidate.hp > 0,
      );
      if (!building) return;
      const builderIds = this.aliveSelectedBuilderIds(world);
      if (action.incomplete && builderIds.length > 0) {
        this.selectedBuilding = undefined;
        this.onOrder();
        this.emit({
          type: 'resumeBuild',
          player: 'player',
          builderIds,
          buildingId: building.id,
        });
        return;
      }
      this.selected.clear();
      this.selectedBuilding = building.id;
      this.placement = undefined;
      return;
    }
    if (action.type === 'none') return;

    const unitIds = this.alivePlayerSelectedIds(world);
    if (unitIds.length === 0) return;
    this.onOrder();
    if (action.type === 'attack') {
      this.emit({ type: 'attackTarget', player: 'player', unitIds, targetId: action.targetId });
      return;
    }
    this.emit({ type: 'move', player: 'player', unitIds, col, row });
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const ctrl = e.ctrlKey || e.metaKey;

    if (e.code === 'Escape') {
      if (this.placement !== undefined) {
        this.placement = undefined;
        return;
      }
      this.deselect();
      return;
    }

    const world = this.getWorld();
    if (world.outcome !== 'playing') return;

    if (e.code === 'KeyA' && ctrl) {
      e.preventDefault();
      this.selected.clear();
      this.selectedBuilding = undefined;
      this.placement = undefined;
      for (const unit of world.units) {
        if (unit.owner === 'player') this.selected.add(unit.id);
      }
      return;
    }

    // Q — атака-движение (A занята камерой, спека §10.2).
    if (e.code === 'KeyQ' && !ctrl && !e.altKey) {
      this.placement = undefined;
      if (this.alivePlayerSelectedIds(world).length > 0) this.attackMoveArmed = true;
      return;
    }

    // Space — стоп (S занята камерой).
    if (e.code === 'Space' && !ctrl && !e.altKey) {
      this.attackMoveArmed = false;
      this.placement = undefined;
      const unitIds = this.alivePlayerSelectedIds(world);
      if (unitIds.length > 0) {
        this.onOrder();
        this.emit({ type: 'stop', player: 'player', unitIds });
      }
      return;
    }

    const group = digitIndex(e.code);
    if (group < 0) return;
    if (ctrl) {
      e.preventDefault();
      this.groups[group] = new Set(this.alivePlayerSelectedIds(world));
      return;
    }
    if (e.altKey) return;
    this.selected.clear();
    this.selectedBuilding = undefined;
    this.placement = undefined;
    const members = this.groups[group];
    for (const unit of world.units) {
      if (unit.owner === 'player' && members.has(unit.id)) this.selected.add(unit.id);
    }
  };
}

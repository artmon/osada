import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Camera } from '../src/camera/camera';
import { CAMERA, WORLD } from '../src/game/constants';
import type { Command, Unit } from '../src/game/types';
import { createBuildingSite } from '../src/game/construction';
import { createFogGrid, recomputeFog } from '../src/game/fog';
import { createMap } from '../src/game/map';
import { createWorld, spawnUnit } from '../src/game/world';
import { Keyboard } from '../src/input/keyboard';
import { normalizeWheelDelta } from '../src/input/mouse';
import {
  pickEnemyUnitAt,
  pickPlayerUnitAt,
  pickVisibleTargets,
  resolvePrimaryClick,
  Selection,
  selectPlayerUnitIdsInRect,
  type PrimaryClickContext,
} from '../src/input/selection';

describe('Нормализация колеса мыши', () => {
  it('пиксельный режим (Chrome) не меняет дельту', () => {
    expect(normalizeWheelDelta(-100, 0, CAMERA.wheelLinePx, 720)).toBe(-100);
  });

  it('строчный режим (Firefox) переводит строки в пиксели', () => {
    expect(normalizeWheelDelta(3, 1, CAMERA.wheelLinePx, 720)).toBe(3 * CAMERA.wheelLinePx);
    expect(normalizeWheelDelta(-3, 1, CAMERA.wheelLinePx, 720)).toBe(-3 * CAMERA.wheelLinePx);
  });

  it('страничный режим умножает на высоту страницы', () => {
    expect(normalizeWheelDelta(1, 2, CAMERA.wheelLinePx, 720)).toBe(720);
  });
});

function makeUnit(id: number, owner: Unit['owner'], type: Unit['type'], col: number, row: number): Unit {
  return {
    id,
    owner,
    type,
    x: (col + 0.5) * WORLD.tileSize,
    y: (row + 0.5) * WORLD.tileSize,
    hp: 10,
    maxHp: 10,
    destination: undefined,
    attackTargetId: undefined,
    attackMove: false,
    attackMoveDestination: undefined,
    autoTargetId: undefined,
    idleAnchor: undefined,
    buildTargetId: undefined,
    attackFlashTtl: 0,
    attackFlashX: 0,
    attackFlashY: 0,
    usePath: false,
    path: undefined,
    pathIndex: 0,
    pathGoal: undefined,
    settleBestTiles: Infinity,
    settleTimerSec: 0,
  };
}

describe('Выделение юнитов', () => {
  const units: Unit[] = [
    makeUnit(1, 'player', 'infantry', 10, 10),
    makeUnit(2, 'player', 'cavalry', 11, 10),
    makeUnit(3, 'ai', 'infantry', 10, 10),
    makeUnit(4, 'player', 'archer', 20, 20),
  ];

  it('клик выбирает ближайшего своего юнита в пределах радиуса', () => {
    // В точке юнита 1 есть и враг — должен выбраться свой.
    const target = units[0];
    const picked = pickPlayerUnitAt(units, target.x + 2, target.y + 2);
    expect(picked?.id).toBe(1);
    // Только вражеский юнит не выбирается.
    expect(pickPlayerUnitAt([units[2]], units[2].x, units[2].y)).toBeUndefined();
    // Вне радиуса — undefined.
    expect(pickPlayerUnitAt(units, target.x + 100, target.y + 100)).toBeUndefined();
  });

  it('pickEnemyUnitAt выбирает только вражеского живого юнита в радиусе клика', () => {
    const enemy = units[2];
    expect(pickEnemyUnitAt(units, 'player', enemy.x, enemy.y)?.id).toBe(3);
    // Свой юнит в той же точке не выбирается как враг.
    expect(pickEnemyUnitAt(units, 'ai', enemy.x, enemy.y)?.id).toBe(1);
    expect(pickEnemyUnitAt(units, 'ai', enemy.x + 100, enemy.y + 100)).toBeUndefined();
    const dead = { ...enemy, hp: 0 };
    expect(pickEnemyUnitAt([dead], 'player', dead.x, dead.y)).toBeUndefined();
  });

  it('рамка выбирает своих юнитов по центру в прямоугольнике (включая границы)', () => {
    const a = units[0];
    const b = units[1];
    const ids = selectPlayerUnitIdsInRect(units, 0, 0, b.x + 1, b.y + 1);
    expect(ids.sort((x, y) => x - y)).toEqual([1, 2]);
    // Точные границы центра включают юнита.
    expect(selectPlayerUnitIdsInRect([units[3]], a.x, a.y, a.x, a.y)).toEqual([]);
    const own = makeUnit(5, 'player', 'siege', 30, 30);
    expect(selectPlayerUnitIdsInRect([own], own.x, own.y, own.x, own.y)).toEqual([5]);
  });
});

describe('Клик ЛКМ: выделение или приказ', () => {
  const base: PrimaryClickContext = {
    shiftKey: false,
    selectedCount: 3,
    playerUnitId: undefined,
    enemyUnitId: undefined,
    building: undefined,
    onVein: false,
  };

  it('свой юнит выделяется, Shift добавляет к выделению', () => {
    expect(resolvePrimaryClick({ ...base, playerUnitId: 7 })).toEqual({
      type: 'select',
      unitId: 7,
      additive: false,
    });
    expect(resolvePrimaryClick({ ...base, playerUnitId: 7, shiftKey: true })).toEqual({
      type: 'select',
      unitId: 7,
      additive: true,
    });
  });

  it('свой юнит важнее врага в той же точке', () => {
    expect(resolvePrimaryClick({ ...base, playerUnitId: 7, enemyUnitId: 9 })).toEqual({
      type: 'select',
      unitId: 7,
      additive: false,
    });
  });

  it('по земле при выделении — приказ движения', () => {
    expect(resolvePrimaryClick(base)).toEqual({ type: 'move' });
  });

  it('без выделения приказов нет', () => {
    expect(resolvePrimaryClick({ ...base, selectedCount: 0 })).toEqual({ type: 'none' });
    expect(resolvePrimaryClick({ ...base, selectedCount: 0, enemyUnitId: 9 })).toEqual({ type: 'none' });
  });

  it('по вражескому юниту — атака цели', () => {
    expect(resolvePrimaryClick({ ...base, enemyUnitId: 9 })).toEqual({ type: 'attack', targetId: 9 });
  });

  it('по вражеской постройке — атака, по своей — выбор постройки', () => {
    expect(resolvePrimaryClick({ ...base, building: { id: 4, owner: 'ai' } })).toEqual({
      type: 'attack',
      targetId: 4,
    });
    expect(resolvePrimaryClick({ ...base, building: { id: 5, owner: 'player' } })).toEqual({
      type: 'building',
      buildingId: 5,
      incomplete: false,
    });
    expect(
      resolvePrimaryClick({ ...base, building: { id: 6, owner: 'player', incomplete: true } }),
    ).toEqual({ type: 'building', buildingId: 6, incomplete: true });
  });

  it('по жиле приказов нет — юниты не идут в препятствие', () => {
    expect(resolvePrimaryClick({ ...base, onVein: true })).toEqual({ type: 'none' });
  });

  it('Shift по земле не меняет выделение и не отдаёт приказ', () => {
    expect(resolvePrimaryClick({ ...base, shiftKey: true })).toEqual({ type: 'none' });
    expect(resolvePrimaryClick({ ...base, shiftKey: true, enemyUnitId: 9 })).toEqual({
      type: 'none',
    });
  });
});

describe('Клавиатура', () => {
  function press(target: EventTarget, type: 'keydown' | 'keyup', code: string): void {
    target.dispatchEvent(Object.assign(new Event(type), { code }));
  }

  it('Cmd+A на macOS не оставляет A зажатой: keyup буквы при Cmd не приходит', () => {
    const target = new EventTarget();
    const keyboard = new Keyboard(target as unknown as Window);
    press(target, 'keydown', 'MetaLeft');
    press(target, 'keydown', 'KeyA');
    expect(keyboard.modifierHeld).toBe(true);
    press(target, 'keyup', 'MetaLeft');
    expect(keyboard.modifierHeld).toBe(false);
    expect(keyboard.isDown('KeyA')).toBe(false);
  });

  it('отпущенный Shift не сбрасывает остальные клавиши', () => {
    const target = new EventTarget();
    const keyboard = new Keyboard(target as unknown as Window);
    press(target, 'keydown', 'KeyA');
    press(target, 'keyup', 'ShiftLeft');
    expect(keyboard.isDown('KeyA')).toBe(true);
  });
});

describe('Клик сквозь туман', () => {
  it('скрытый враг и неразведанная постройка не становятся целью, видимые — становятся', () => {
    const map = createMap();
    const world = createWorld(map);
    const fog = createFogGrid(map, 'player');
    const enemy = spawnUnit(world, 'ai', 'infantry', 40, 25);
    const castle = world.buildings.find((b) => b.owner === 'ai' && b.kind === 'castle');
    if (!castle) throw new Error('нет замка ИИ');
    const castleX = (castle.col + 0.5) * WORLD.tileSize;
    const castleY = (castle.row + 0.5) * WORLD.tileSize;

    recomputeFog(world, fog);
    expect(pickVisibleTargets(world, fog, enemy.x, enemy.y).enemyUnit).toBeUndefined();
    expect(pickVisibleTargets(world, fog, castleX, castleY).building).toBeUndefined();

    spawnUnit(world, 'player', 'infantry', 37, 25);
    fog.explored.fill(1);
    recomputeFog(world, fog);
    expect(pickVisibleTargets(world, fog, enemy.x, enemy.y).enemyUnit).toBe(enemy);
    expect(pickVisibleTargets(world, fog, castleX, castleY).building).toBe(castle);
  });
});

describe('Режим размещения построек', () => {
  const TILE = WORLD.tileSize;

  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setup() {
    const map = createMap();
    const world = createWorld(map);
    const builder = spawnUnit(world, 'player', 'builder', 30, 30);
    const fog = createFogGrid(map, 'player');
    recomputeFog(world, fog);
    const camera = new Camera({
      worldWidth: WORLD.width,
      worldHeight: WORLD.height,
      minZoom: CAMERA.minZoom,
      maxZoom: CAMERA.maxZoom,
      defaultZoom: 1,
    });
    camera.setViewport(1280, 720);
    camera.centerOn(builder.x, builder.y);
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    });
    const commands: Command[] = [];
    const selection = new Selection(
      canvas as unknown as HTMLCanvasElement,
      new Keyboard(window),
      camera,
      () => world,
      () => fog,
      (command) => commands.push(command),
    );
    const click = (col: number, row: number): void => {
      const p = camera.worldToScreen((col + 0.5) * TILE, (row + 0.5) * TILE);
      const init = { button: 0, clientX: p.x, clientY: p.y, shiftKey: false };
      canvas.dispatchEvent(Object.assign(new Event('mousedown', { cancelable: true }), init));
      window.dispatchEvent(Object.assign(new Event('mouseup'), init));
    };
    return { world, builder, selection, commands, click };
  }

  it('без выделенного строителя не включается', () => {
    const { selection } = setup();
    selection.beginPlacement('barracks');
    expect(selection.isPlacementMode).toBe(false);
  });

  it('щелчок по карте отдаёт build выделенным строителям и завершает режим', () => {
    const { builder, selection, commands, click } = setup();
    click(30, 30);
    expect([...selection.selectedIds]).toEqual([builder.id]);
    selection.beginPlacement('barracks');
    expect(selection.placementKind).toBe('barracks');
    click(33, 31);
    expect(commands).toEqual([
      {
        type: 'build',
        player: 'player',
        builderIds: [builder.id],
        buildingKind: 'barracks',
        col: 33,
        row: 31,
      },
    ]);
    expect(selection.isPlacementMode).toBe(false);
  });

  it('первая отмена снимает только размещение, вторая — выделение', () => {
    const { builder, selection, click } = setup();
    click(30, 30);
    selection.beginPlacement('mine');
    selection.cancelOrDeselect();
    expect(selection.isPlacementMode).toBe(false);
    expect([...selection.selectedIds]).toEqual([builder.id]);
    selection.cancelOrDeselect();
    expect(selection.selectedIds.size).toBe(0);
  });

  it('строитель погиб во время размещения — режим заканчивается', () => {
    const { builder, selection, click } = setup();
    click(30, 30);
    selection.beginPlacement('barracks');
    builder.hp = 0;
    expect(selection.isPlacementMode).toBe(false);
  });

  it('щелчок по своей недостройке со строителем — resumeBuild, без него — выбор здания', () => {
    const { world, builder, selection, commands, click } = setup();
    const site = createBuildingSite(world, 'player', 'barracks', 33, 30);
    click(30, 30);
    click(33, 30);
    expect(commands).toEqual([
      { type: 'resumeBuild', player: 'player', builderIds: [builder.id], buildingId: site.id },
    ]);
    expect([...selection.selectedIds]).toEqual([builder.id]);
    selection.deselect();
    click(33, 30);
    expect(commands).toHaveLength(1);
    expect(selection.selectedBuildingId).toBe(site.id);
  });
});

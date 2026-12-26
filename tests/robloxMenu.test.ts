// Меню и иконки Roblox-версии (спека .claude/roblox-grafika.md §8): сцена за меню и наведение
// камеры на фигурку. Чистые правила — roblox/src/shared/menuScene.ts и iconModel.ts.

import { describe, expect, it } from 'vitest';
import { MAP_LAYOUT, UNITS, WORLD } from '../src/game/constants';
import { createMap, isWalkable } from '../src/game/map';
import { MAP_STUDS } from '../roblox/src/shared/cameraMath';
import { isMoving, buildSiteOf, unitAnimOf } from '../roblox/src/shared/fxModel';
import { fitIcon } from '../roblox/src/shared/iconModel';
import {
  createMenuStore,
  marchAt,
  marchMenu,
  MENU_BUILDERS,
  MENU_CAMERA,
  MENU_SQUADS,
  menuTanY,
  menuYaw,
} from '../roblox/src/shared/menuScene';

const map = createMap();

function occupied(store: ReturnType<typeof createMenuStore>): Set<number> {
  const cells = new Set<number>();
  for (const building of store.buildings.values()) {
    for (let row = building.row; row < building.row + building.rows; row++) {
      for (let col = building.col; col < building.col + building.cols; col++) {
        const cell = row * WORLD.cols + col;
        expect(cells.has(cell), `клетка ${col},${row} занята дважды`).toBe(false);
        cells.add(cell);
      }
    }
  }
  return cells;
}

describe('сцена за меню', () => {
  it('база игрока целиком, замок на своём месте, постройки не пересекаются и стоят на траве', () => {
    const store = createMenuStore(map);
    const { castle, towers } = MAP_LAYOUT.bases.player;
    const kinds = [...store.buildings.values()];
    expect(kinds.filter((item) => item.kind === 'castle')).toMatchObject([{ col: castle.col, row: castle.row }]);
    for (const tower of towers) expect(kinds.some((item) => item.kind === 'tower' && item.col === tower.col && item.row === tower.row)).toBe(true);
    expect(kinds.every((item) => item.owner === 'player')).toBe(true);
    expect(store.changedBuildings).toHaveLength(store.buildings.size);
    for (const cell of occupied(store)) {
      expect(isWalkable(map, cell % WORLD.cols, Math.floor(cell / WORLD.cols))).toBe(true);
    }
  });

  it('отряды весь круг идут по свободной земле внутри карты', () => {
    const store = createMenuStore(map);
    const cells = occupied(store);
    for (const squad of MENU_SQUADS) {
      const lap = 2 * (squad.right - squad.left + squad.bottom - squad.top);
      for (let distance = 0; distance < lap; distance += 0.25) {
        const { col, row } = marchAt(squad, distance);
        const cell = { col: Math.floor(col), row: Math.floor(row) };
        expect(isWalkable(map, cell.col, cell.row), `${squad.unitType} ${col},${row}`).toBe(true);
        expect(cells.has(cell.row * WORLD.cols + cell.col), `${squad.unitType} ${col},${row}`).toBe(false);
      }
    }
  });

  it('путь непрерывен, скорость — как у юнита в партии, колонна не догоняет свой хвост', () => {
    for (const squad of MENU_SQUADS) {
      const lap = 2 * (squad.right - squad.left + squad.bottom - squad.top);
      expect(squad.count * squad.gap).toBeLessThan(lap);
      const before = marchAt(squad, lap - 0.001);
      const after = marchAt(squad, lap + 0.001);
      expect(Math.hypot(after.col - before.col, after.row - before.row)).toBeLessThan(0.01);
    }
    const store = createMenuStore(map);
    const first = store.units.get(1)!;
    const from = { x: first.x, y: first.y };
    marchMenu(store, 1);
    expect(Math.hypot(first.x - from.x, first.y - from.y)).toBeCloseTo(UNITS.infantry.speedTilesPerSec * WORLD.tileSize);
  });

  it('идущие показаны в шаге, строители работают у стройки', () => {
    const store = createMenuStore(map);
    marchMenu(store, 12.3);
    let builders = 0;
    for (const unit of store.units.values()) {
      if (unit.type === 'builder') {
        builders++;
        expect(unitAnimOf(unit, true)).toBe('build');
        expect(buildSiteOf(store, unit)).toBeDefined();
      } else {
        expect(isMoving(unit)).toBe(true);
        expect(unitAnimOf(unit, true)).toBe('walk');
      }
    }
    expect(builders).toBe(MENU_BUILDERS.length);
  });

  it('камера ходит по дуге туда и обратно и не выезжает за карту', () => {
    expect(menuYaw(MENU_CAMERA.cycleSec)).toBeCloseTo(menuYaw(0));
    for (let time = 0; time < MENU_CAMERA.cycleSec; time += 1) {
      const yaw = menuYaw(time);
      expect(Math.abs(yaw - MENU_CAMERA.yaw)).toBeLessThanOrEqual(MENU_CAMERA.swing + 1e-9);
      const x = MENU_CAMERA.centerX + Math.sin(yaw) * MENU_CAMERA.distance;
      const z = MENU_CAMERA.centerZ + Math.cos(yaw) * MENU_CAMERA.distance;
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(MAP_STUDS.width);
      // К югу от базы за краем карты лес ниже камеры: допускается небольшой запас.
      expect(z).toBeLessThan(MAP_STUDS.depth + 15);
      expect(Math.abs(menuYaw(time + 1) - yaw)).toBeLessThan(0.05);
    }
  });
});

describe('поле зрения меню', () => {
  const base = Math.tan((MENU_CAMERA.fieldOfViewDeg * Math.PI) / 360);
  const degrees = (tanY: number) => (Math.atan(tanY) * 360) / Math.PI;

  it('на планшете шире, чтобы карта теней покрывала углы кадра', () => {
    expect(degrees(menuTanY(base, 4 / 3, true))).toBeCloseTo(52, 0);
    for (const aspect of [4 / 3, 1.43, 1.52, 1.6]) {
      expect(menuTanY(base, aspect, true) * aspect).toBeGreaterThanOrEqual(MENU_CAMERA.touchTanX - 1e-9);
    }
  });

  it('на телефоне и на ПК прежнее', () => {
    expect(menuTanY(base, 844 / 390, true)).toBe(base);
    for (const aspect of [724 / 753, 4 / 3, 16 / 9]) expect(menuTanY(base, aspect, false)).toBe(base);
    expect(menuTanY(base, 0, true)).toBe(base);
  });
});

describe('камера иконки', () => {
  const tan = Math.tan(Math.PI / 15);
  /** Доля кадра, на которой видна точка: 1 — на самом краю. */
  const share = (view: ReturnType<typeof fitIcon>, x: number, y: number, z: number, tanX: number, tanY: number) =>
    Math.max(Math.abs(x - view.x) / tanX, Math.abs(y - view.y) / tanY) / (view.distance - z);

  it('все точки в кадре, крайняя — ровно на границе', () => {
    const xs = [-1, 2, 0.5, 1];
    const ys = [0, 3, 1, -0.5];
    const zs = [0.4, -1, 2, 0];
    for (const aspect of [1, 1.6, 0.7]) {
      const view = fitIcon(xs, ys, zs, tan * aspect, tan);
      const shares = xs.map((x, i) => share(view, x, ys[i], zs[i], tan * aspect, tan));
      expect(Math.max(...shares)).toBeCloseTo(1);
      expect(view.distance).toBeGreaterThan(Math.max(...zs));
    }
  });

  it('маленькая и большая модель занимают одинаковую часть кадра', () => {
    const small = fitIcon([-1, 1], [0, 2], [0, 0], tan, tan);
    const big = fitIcon([-10, 10], [0, 20], [0, 0], tan, tan);
    expect(big.distance).toBeCloseTo(small.distance * 10);
    expect(big.y).toBeCloseTo(10);
  });
});

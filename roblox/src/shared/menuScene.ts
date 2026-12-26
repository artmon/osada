// Живой фон меню (спека `roblox-grafika.md` §8.1): база на настоящей карте, отряды ходят по кругу,
// камера плывёт по дуге. Чистый расчёт без Roblox API: это не симуляция, а состояние для тех же
// отрисовщиков, что в партии. Показ — client/menuBackdrop.ts, проверки — tests/robloxMenu.test.ts.

import { max } from 'platform';
import { BUILDINGS, MAP_LAYOUT, UNITS, WORLD } from 'game/constants';
import type { GameMap } from 'game/map';
import type { BuildingKind, UnitType } from 'game/types';
import { createWorld } from 'game/world';
import { wave } from './ambientModel';
import { VIEW } from './cameraMath';
import { createClientStore, type ClientStore, type ClientUnit } from './clientState';

const S = VIEW.studsPerTile;
const OWNER = 'player';

/** Постройки рядом с базой: левый верхний угол в клетках. */
const EXTRAS: readonly { kind: BuildingKind; col: number; row: number; progress: number }[] = [
  { kind: 'barracks', col: 17, row: 65, progress: 1 },
  { kind: 'workshop', col: 20, row: 66, progress: 1 },
  { kind: 'stable', col: 23, row: 68, progress: 0.75 },
  { kind: 'tower', col: 4, row: 66, progress: 1 },
];

/** Отряд идёт колонной по прямоугольнику; числа — в клетках. */
export interface MenuSquad {
  unitType: UnitType;
  count: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Расстояние между соседями в колонне. */
  gap: number;
}

export const MENU_SQUADS: readonly MenuSquad[] = [
  { unitType: 'infantry', count: 8, left: 6.6, top: 62.6, right: 15.4, bottom: 71.4, gap: 0.95 },
  { unitType: 'archer', count: 5, left: 5.5, top: 73, right: 14.5, bottom: 75.5, gap: 1 },
  { unitType: 'cavalry', count: 4, left: 17, top: 71.5, right: 26, bottom: 76, gap: 1.8 },
];

/** Строители у недостроенной конюшни. */
export const MENU_BUILDERS: readonly { col: number; row: number }[] = [
  { col: 23.4, row: 70.5 },
  { col: 24.8, row: 70.5 },
];

const castle = MAP_LAYOUT.bases.player.castle;

export const MENU_CAMERA = {
  /** Центр замка, стады. */
  centerX: (castle.col + castle.cols / 2) * S,
  centerZ: (castle.row + castle.rows / 2) * S,
  /** Точка взгляда над землёй. */
  lookY: 4,
  distance: 62,
  height: 34,
  /** Середина дуги и её размах, радианы: 0 — с юга, плюс — к востоку. */
  yaw: 0.25,
  swing: 0.6,
  /** Туда и обратно. */
  cycleSec: 120,
  fieldOfViewDeg: 45,
  /**
   * Тач-экран: тангенс половины поля зрения по горизонтали не меньше этого. В более узком кадре (планшет 4:3)
   * карта теней движка не покрывает ближние углы и красит их как тень.
   */
  touchTanX: 0.65,
  /** Замок сдвинут влево от середины экрана на эту долю его ширины: справа панель меню. */
  shift: 0.2,
} as const;

/** Тангенс половины вертикального поля зрения: `tanY` — обычный, `aspect` — ширина экрана к высоте. */
export function menuTanY(tanY: number, aspect: number, touch: boolean): number {
  return touch && aspect > 0 ? max(tanY, MENU_CAMERA.touchTanX / aspect) : tanY;
}

/** Угол камеры вокруг замка. */
export function menuYaw(timeSec: number): number {
  return MENU_CAMERA.yaw + MENU_CAMERA.swing * wave(timeSec / MENU_CAMERA.cycleSec);
}

/** Точка колонны (клетки) и направление шага. */
export interface MarchPoint {
  col: number;
  row: number;
  dirCol: number;
  dirRow: number;
}

/** Где на своём прямоугольнике тот, кто прошёл `distance` клеток (по часовой стрелке). */
export function marchAt(squad: MenuSquad, distance: number): MarchPoint {
  const width = squad.right - squad.left;
  const height = squad.bottom - squad.top;
  let left = distance % (2 * (width + height));
  if (left < width) return { col: squad.left + left, row: squad.top, dirCol: 1, dirRow: 0 };
  left -= width;
  if (left < height) return { col: squad.right, row: squad.top + left, dirCol: 0, dirRow: 1 };
  left -= height;
  if (left < width) return { col: squad.right - left, row: squad.bottom, dirCol: -1, dirRow: 0 };
  left -= width;
  return { col: squad.left, row: squad.bottom - left, dirCol: 0, dirRow: -1 };
}

function createUnit(id: number, unitType: UnitType, col: number, row: number, working: boolean): ClientUnit {
  const x = col * WORLD.tileSize;
  const y = row * WORLD.tileSize;
  return {
    id,
    owner: OWNER,
    type: unitType,
    x,
    y,
    fromX: x,
    fromY: y,
    movedAtSec: 0,
    hp: UNITS[unitType].hp,
    maxHp: UNITS[unitType].hp,
    attacking: false,
    aimX: 0,
    aimY: 0,
    working,
    seq: 0,
    seenAtSec: 0,
  };
}

/** Состояние «партии» для фона: своя база, постройки рядом, отряды и строители. */
export function createMenuStore(map: GameMap): ClientStore {
  const store = createClientStore(OWNER);
  let lastId = 0;
  const add = (kind: BuildingKind, col: number, row: number, progress: number) => {
    lastId++;
    const stats = BUILDINGS[kind];
    store.buildings.set(lastId, {
      id: lastId,
      owner: OWNER,
      kind,
      col,
      row,
      cols: stats.cols,
      rows: stats.rows,
      hp: stats.hp,
      maxHp: stats.hp,
      complete: progress >= 1,
      progress,
    });
    store.changedBuildings.push(lastId);
  };
  // База — такая же, как на старте партии.
  for (const building of createWorld(map).buildings) {
    if (building.owner === OWNER) add(building.kind, building.col, building.row, 1);
  }
  for (const extra of EXTRAS) add(extra.kind, extra.col, extra.row, extra.progress);

  let unitId = 0;
  for (const squad of MENU_SQUADS) {
    for (let i = 0; i < squad.count; i++) {
      unitId++;
      store.units.set(unitId, createUnit(unitId, squad.unitType, squad.left, squad.top, false));
    }
  }
  for (const spot of MENU_BUILDERS) {
    unitId++;
    store.units.set(unitId, createUnit(unitId, 'builder', spot.col, spot.row, true));
  }
  marchMenu(store, 0);
  return store;
}

/** Передвинуть отряды: каждый идёт со скоростью своего типа, шаг совпадает с землёй. */
export function marchMenu(store: ClientStore, timeSec: number): void {
  let unitId = 0;
  for (const squad of MENU_SQUADS) {
    const speed = UNITS[squad.unitType].speedTilesPerSec;
    for (let i = 0; i < squad.count; i++) {
      unitId++;
      const unit = store.units.get(unitId);
      if (unit === undefined) continue;
      // Последний в колонне выходит из угла, первый уже впереди: расстояние не бывает отрицательным.
      const at = marchAt(squad, timeSec * speed + (squad.count - 1 - i) * squad.gap);
      unit.x = at.col * WORLD.tileSize;
      unit.y = at.row * WORLD.tileSize;
      // Интерполяция давно закончена, а сдвиг «откуда» говорит отрисовке: юнит идёт и куда смотрит.
      unit.fromX = unit.x - at.dirCol * WORLD.tileSize;
      unit.fromY = unit.y - at.dirRow * WORLD.tileSize;
    }
  }
}

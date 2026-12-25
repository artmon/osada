// Мягкий туман Roblox-версии (спека .claude/roblox-grafika.md §7.1): плотность, мягкий край,
// плавная смена. Чистые правила — roblox/src/shared/fogModel.ts.

import { describe, expect, it } from 'vitest';
import { WORLD } from '../src/game/constants';
import { createFogGrid, type FogGrid } from '../src/game/fog';
import { createMap } from '../src/game/map';
import {
  aimFog,
  closeFog,
  createFogField,
  FOG_IMAGE,
  fogPixelOf,
  fogShade,
  openFog,
  FOG_VIEW,
  rimFade,
  softDensity,
  stepFog,
} from '../roblox/src/shared/fogModel';

/** Сетка, где квадрат с центром в клетке виден, а вокруг него — разведан. */
function gridWith(col: number, row: number, visible: number, explored: number): FogGrid {
  const grid = createFogGrid(createMap());
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const away = Math.max(Math.abs(c - col), Math.abs(r - row));
      const index = r * grid.cols + c;
      if (away <= visible) grid.visible[index] = 1;
      if (away <= explored) grid.explored[index] = 1;
    }
  }
  return grid;
}

function settle(field: ReturnType<typeof createFogField>): void {
  stepFog(field, FOG_VIEW.fadeSec * 2, []);
}

/** Плотность в клетках строки 40, когда переход закончился. */
function settledLine(grid: FogGrid, cols: number[]): number[] {
  const field = createFogField();
  aimFog(field, grid, []);
  settle(field);
  return cols.map((col) => field.shown[fogPixelOf(col, 40)]);
}

describe('плотность тумана', () => {
  it('вдали от границ: неизвестное закрыто, разведанное приглушено, видимое чисто', () => {
    const line = settledLine(gridWith(40, 40, 4, 10), [40, 47, 60]);
    expect(line).toEqual([0, FOG_VIEW.exploredDensity, 1]);
  });

  it('край мягкий: плотность растёт ступенями, а не скачком', () => {
    expect(settledLine(gridWith(40, 40, 4, 4), [43, 44, 45, 46])).toEqual([0, 0.25, 0.75, 1]);
  });

  it('у края карты видимая клетка чистая, и поле рядом с ней тоже', () => {
    const field = createFogField();
    aimFog(field, gridWith(0, 0, 4, 4), []);
    settle(field);
    for (let row = -FOG_VIEW.marginTiles; row <= 3; row++) {
      for (let col = -FOG_VIEW.marginTiles; col <= 3; col++) expect(field.shown[fogPixelOf(col, row)]).toBe(0);
    }
  });

  it('частичный пересчёт даёт то же, что полный: и внутри карты, и на полях', () => {
    const field = createFogField();
    // Отряд идёт вдоль края карты в угол, разведанное за ним остаётся.
    const grid = gridWith(-9, -9, 0, 0);
    for (let step = 0; step <= 12; step++) {
      const seen = gridWith(WORLD.cols - 13 + step, WORLD.rows - 1 - (step % 3), 4, 4);
      grid.visible = seen.visible;
      grid.explored = grid.explored.map((was, i) => was || seen.explored[i]);
      aimFog(field, grid, []);
      stepFog(field, 0.05, []);
    }
    settle(field);
    for (let row = 0; row < FOG_IMAGE.rows; row++) {
      for (let col = 0; col < FOG_IMAGE.cols; col++) {
        const wanted =
          softDensity(field.tiles, col - FOG_VIEW.marginTiles, row - FOG_VIEW.marginTiles) * rimFade(col, row);
        expect(field.shown[row * FOG_IMAGE.cols + col]).toBeCloseTo(wanted, 9);
      }
    }
  });

  it('сообщает изменившиеся клетки, а без изменений — ни одной', () => {
    const field = createFogField();
    const changed: number[] = [];
    const grid = gridWith(40, 40, 2, 2);
    aimFog(field, grid, changed);
    expect(changed.length).toBe(25);
    expect(changed).toContain(40 * WORLD.cols + 40);
    settle(field);
    aimFog(field, grid, changed);
    expect(changed).toEqual([]);
    expect(field.moving).toEqual([]);
  });
});

describe('край карты', () => {
  it('над картой туман полный, за краем тает до нуля', () => {
    const middle = FOG_VIEW.marginTiles + 20;
    expect(rimFade(FOG_VIEW.marginTiles, middle)).toBe(1);
    expect(rimFade(FOG_VIEW.marginTiles + WORLD.cols - 1, middle)).toBe(1);
    for (let col = 0; col < FOG_VIEW.marginTiles; col++) {
      expect(rimFade(col, middle)).toBeLessThan(rimFade(col + 1, middle));
      expect(rimFade(col, middle)).toBeCloseTo(rimFade(FOG_IMAGE.cols - 1 - col, middle), 9);
    }
    expect(rimFade(0, middle)).toBe(0);
    expect(rimFade(middle, FOG_IMAGE.rows - 1)).toBe(0);
  });

  it('пиксель клетки учитывает поля', () => {
    expect(fogPixelOf(0, 0)).toBe(FOG_VIEW.marginTiles * FOG_IMAGE.cols + FOG_VIEW.marginTiles);
    expect(fogPixelOf(WORLD.cols - 1, WORLD.rows - 1)).toBeLessThan(FOG_IMAGE.cols * FOG_IMAGE.rows);
  });
});

describe('смена тумана', () => {
  it('в начале всё закрыто и ничего не меняется', () => {
    const field = createFogField();
    expect(field.shown[fogPixelOf(10, 10)]).toBe(1);
    expect(stepFog(field, 1, [])).toBe(false);
  });

  it('полностью открывается за fadeSec, на полпути — наполовину', () => {
    const field = createFogField();
    aimFog(field, gridWith(40, 40, 6, 6), []);
    const pixel = fogPixelOf(40, 40);
    const changed: number[] = [];
    expect(stepFog(field, FOG_VIEW.fadeSec / 2, changed)).toBe(true);
    expect(changed).toContain(pixel);
    expect(field.shown[pixel]).toBeCloseTo(0.5, 9);
    stepFog(field, FOG_VIEW.fadeSec / 2 + 0.001, changed);
    expect(field.shown[pixel]).toBe(0);
    expect(field.moving).toEqual([]);
    expect(stepFog(field, 1, changed)).toBe(false);
    expect(changed).toEqual([]);
  });

  it('меняются только пиксели рядом с открытым', () => {
    const field = createFogField();
    const changed: number[] = [];
    aimFog(field, gridWith(40, 40, 2, 2), []);
    stepFog(field, 0.01, changed);
    // Квадрат 5×5 клеток и кайма в одну клетку вокруг него.
    expect(changed.length).toBe(49);
  });

  it('цель сменилась на полпути — плотность идёт обратно без скачка и без дублей', () => {
    const field = createFogField();
    const pixel = fogPixelOf(40, 40);
    aimFog(field, gridWith(40, 40, 6, 6), []);
    stepFog(field, FOG_VIEW.fadeSec * 0.8, []);
    const before = field.shown[pixel];
    aimFog(field, gridWith(40, 40, -1, 6), []);
    expect(new Set(field.moving).size).toBe(field.moving.length);
    expect(field.shown[pixel]).toBe(before);
    settle(field);
    expect(field.shown[pixel]).toBe(FOG_VIEW.exploredDensity);
  });

  it('новая партия закрывает всё сразу', () => {
    const field = createFogField();
    aimFog(field, gridWith(40, 40, 6, 9), []);
    stepFog(field, FOG_VIEW.fadeSec / 3, []);
    closeFog(field);
    expect(field).toEqual(createFogField());
    aimFog(field, gridWith(40, 40, 6, 9), []);
    settle(field);
    expect(field.shown[fogPixelOf(40, 40)]).toBe(0);
  });

  it('фон меню открывает карту целиком, а партия закрывает её заново', () => {
    const field = createFogField();
    aimFog(field, gridWith(40, 40, 6, 9), []);
    openFog(field);
    expect(Math.max(...field.shown)).toBe(0);
    expect(stepFog(field, 1, [])).toBe(false);
    closeFog(field);
    expect(field).toEqual(createFogField());
  });
});

it('пятна дымки держатся около основного тона', () => {
  for (let row = 0; row < FOG_IMAGE.rows; row++) {
    for (let col = 0; col < FOG_IMAGE.cols; col++) {
      const shade = fogShade(col, row);
      expect(Math.abs(shade - 1)).toBeLessThanOrEqual(FOG_VIEW.shadeSpread + 1e-9);
    }
  }
});

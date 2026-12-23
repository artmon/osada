import { describe, expect, it } from 'vitest';
import { COMBAT, FX, SIMULATION } from '../src/game/constants';
import { createMap } from '../src/game/map';
import { createWorld, spawnUnit, updateWorld } from '../src/game/world';
import { arcLift, crossedPhase, fxNoise } from '../src/render/fx/fxMath';
import { FxLayer } from '../src/render/fxLayer';

const STEP = SIMULATION.stepSec;

describe('crossedPhase — момент выстрела в цикле анимации', () => {
  it('срабатывает ровно один раз за цикл при любом шаге кадра', () => {
    const cycle = 0.6;
    for (const dt of [1 / 30, 1 / 60, 1 / 144, 0.05]) {
      let fired = 0;
      let prev = 0;
      for (let t = dt; t <= cycle * 10 + 1e-9; t += dt) {
        if (crossedPhase(prev, t, cycle, 0.37, 0.7)) fired++;
        prev = t;
      }
      expect(fired).toBe(10);
    }
  });

  it('не срабатывает, если время стоит или идёт назад', () => {
    expect(crossedPhase(1, 1, 0.6, 0, 0.5)).toBe(false);
    expect(crossedPhase(2, 1, 0.6, 0, 0.5)).toBe(false);
    expect(crossedPhase(0, 1, 0, 0, 0.5)).toBe(false);
  });

  it('учитывает сдвиг фазы юнита', () => {
    // Цикл 1 с, фаза 0.5: без сдвига срабатывает в 0.5 с, со сдвигом 0.25 — в 0.25 с.
    expect(crossedPhase(0.4, 0.6, 1, 0, 0.5)).toBe(true);
    expect(crossedPhase(0.2, 0.3, 1, 0.25, 0.5)).toBe(true);
    expect(crossedPhase(0.4, 0.6, 1, 0.25, 0.5)).toBe(false);
  });
});

describe('arcLift и fxNoise', () => {
  it('дуга начинается и кончается на земле, вершина — посередине', () => {
    expect(arcLift(0, 40)).toBe(0);
    expect(arcLift(1, 40)).toBe(0);
    expect(arcLift(0.5, 40)).toBe(40);
  });

  it('шум детерминирован и лежит в [0, 1)', () => {
    for (let seed = 0; seed < 500; seed++) {
      const value = fxNoise(seed);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      expect(fxNoise(seed)).toBe(value);
    }
  });
});

describe('башня запоминает точку выстрела для рендера', () => {
  it('shotTtl взводится при стрельбе и гаснет, когда целей нет', () => {
    const world = createWorld(createMap());
    const tower = world.buildings.find((b) => b.owner === 'ai' && b.kind === 'tower');
    if (!tower) throw new Error('нет башни ИИ');
    world.buildings = world.buildings.filter((b) => b.id === tower.id);
    const target = spawnUnit(world, 'player', 'archer', tower.col, tower.row + 2);
    updateWorld(world, STEP);
    expect(tower.shotTtl).toBeGreaterThan(0);
    expect(tower.shotX).toBeCloseTo(target.x, 4);
    expect(tower.shotY).toBeCloseTo(target.y, 4);

    world.units = world.units.filter((u) => u.id !== target.id);
    const steps = Math.ceil(COMBAT.attackFlashSec / STEP) + 1;
    for (let i = 0; i < steps; i++) updateWorld(world, STEP);
    expect(tower.shotTtl).toBe(0);
  });
});

describe('FxLayer — пулы эффектов без Canvas', () => {
  it('замок разрушен: обломки появляются после исхода и со временем исчезают', () => {
    const world = createWorld(createMap());
    const fx = new FxLayer();
    fx.update(world, false, 0);
    updateWorld(world, STEP);
    fx.update(world, false, STEP);
    const castle = world.buildings.find((b) => b.owner === 'ai' && b.kind === 'castle');
    if (!castle) throw new Error('нет замка ИИ');
    castle.hp = 0;
    updateWorld(world, STEP);
    expect(world.outcome).not.toBe('playing');
    const frozen = world.timeSec;

    fx.update(world, false, STEP * 2);
    expect(fx.particleCount).toBeGreaterThan(0);
    // На паузе эффекты стоят.
    const before = fx.particleCount;
    fx.update(world, true, 1);
    expect(fx.particleCount).toBe(before);

    for (let t = 1; t < 4; t += 1 / 60) fx.update(world, false, t);
    expect(fx.particleCount).toBe(0);
    expect(world.timeSec).toBe(frozen);
  });

  it('лучник в бою выпускает стрелы, пул не переполняется, новая партия его очищает', () => {
    const world = createWorld(createMap());
    const fx = new FxLayer();
    for (let i = 0; i < 40; i++) {
      const archer = spawnUnit(world, 'player', 'archer', 30 + (i % 8), 25 + Math.floor(i / 8));
      archer.attackFlashX = archer.x + 100;
      archer.attackFlashY = archer.y;
    }
    let peak = 0;
    for (let step = 1; step <= 90; step++) {
      for (const unit of world.units) unit.attackFlashTtl = COMBAT.attackFlashSec;
      world.timeSec = step * STEP;
      fx.update(world, false, step * STEP);
      peak = Math.max(peak, fx.projectileCount);
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(FX.maxProjectiles);

    world.timeSec = 0;
    fx.update(world, false, 10);
    expect(fx.projectileCount).toBe(0);
    expect(fx.particleCount).toBe(0);
  });

  it('скачок времени больше порога сбрасывает эффекты, а не догоняет их', () => {
    const world = createWorld(createMap());
    const fx = new FxLayer();
    const siege = spawnUnit(world, 'player', 'siege', 30, 25);
    siege.attackFlashX = siege.x + 120;
    siege.attackFlashY = siege.y;
    for (let step = 1; step <= 40 && fx.projectileCount === 0; step++) {
      siege.attackFlashTtl = COMBAT.attackFlashSec;
      world.timeSec = step * STEP;
      fx.update(world, false, step * STEP);
    }
    expect(fx.projectileCount).toBe(1);
    world.timeSec += FX.maxFrameGapSec * 4;
    fx.update(world, false, 100);
    expect(fx.projectileCount).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { Sfx, SoundGate, soundForEvent } from '../src/audio/sfx';
import { AUDIO, SIMULATION, UNITS } from '../src/game/constants';
import { createMap } from '../src/game/map';
import { queueRecruit } from '../src/game/production';
import type { SimEvent } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld } from '../src/game/world';

describe('Звук: шлюз троттлинга', () => {
  it('ближний бой — не чаще 8 раз в секунду', () => {
    const gate = new SoundGate();
    const minInterval = 1 / 8;
    expect(AUDIO.meleeMinIntervalSec).toBeCloseTo(minInterval, 9);
    expect(gate.allow('meleeHit', 0)).toBe(true);
    expect(gate.allow('meleeHit', minInterval * 0.5)).toBe(false);
    expect(gate.allow('meleeHit', minInterval + 0.001)).toBe(true);
    // За секунду с шагом 1/60 пройдёт не больше 8 ударов.
    const g2 = new SoundGate();
    let count = 0;
    for (let t = 0; t < 1; t += 1 / 60) {
      if (g2.allow('meleeHit', t)) count++;
    }
    expect(count).toBeLessThanOrEqual(8);
  });

  it('тревога у базы — не чаще раза в 10 секунд', () => {
    const gate = new SoundGate();
    expect(AUDIO.alertMinIntervalSec).toBe(10);
    expect(gate.allow('alert', 1)).toBe(true);
    expect(gate.allow('alert', 5)).toBe(false);
    expect(gate.allow('alert', 10.5)).toBe(false);
    expect(gate.allow('alert', 11)).toBe(true);
  });

  it('не более 4 звуковых событий за один тик/кадр', () => {
    const gate = new SoundGate();
    const ids = ['tick', 'unitReady', 'archerShot', 'meleeHit', 'towerShot'] as const;
    let allowed = 0;
    for (const id of ids) if (gate.allow(id, 1)) allowed++;
    expect(allowed).toBe(AUDIO.maxEventsPerTick);
    // В следующем тике (время сдвинулось) бюджет снова полный.
    expect(gate.allow('towerShot', 1.2)).toBe(true);
  });

  it('аккорд победы/поражения звучит и в самом шумном тике', () => {
    const gate = new SoundGate();
    for (const id of ['meleeHit', 'archerShot', 'towerShot', 'collapse'] as const) {
      expect(gate.allow(id, 1)).toBe(true);
    }
    expect(gate.allow('alert', 1)).toBe(false);
    expect(gate.allow('victory', 1)).toBe(true);
    expect(gate.allow('defeat', 1)).toBe(true);
  });

  it('reset сбрасывает историю', () => {
    const gate = new SoundGate();
    expect(gate.allow('alert', 1)).toBe(true);
    gate.reset();
    expect(gate.allow('alert', 1.1)).toBe(true);
  });
});

describe('Звук: отображение событий и безопасность без WebAudio', () => {
  it('события симуляции превращаются в звуки по таблице §13', () => {
    expect(soundForEvent({ type: 'unitReady', owner: 'player' })).toBe('unitReady');
    expect(soundForEvent({ type: 'unitReady', owner: 'ai' })).toBeUndefined();
    expect(soundForEvent({ type: 'archerShot', owner: 'player' })).toBe('archerShot');
    expect(soundForEvent({ type: 'meleeHit', owner: 'ai' })).toBe('meleeHit');
    expect(soundForEvent({ type: 'towerShot', owner: 'player' })).toBe('towerShot');
    expect(soundForEvent({ type: 'buildingDestroyed', owner: 'ai', kind: 'wall' })).toBe('collapse');
    expect(soundForEvent({ type: 'alert', owner: 'player' })).toBe('alert');
    expect(soundForEvent({ type: 'alert', owner: 'ai' })).toBeUndefined();
    expect(soundForEvent({ type: 'outcome', outcome: 'draw', winner: 'draw' })).toBeUndefined();
    expect(soundForEvent({ type: 'outcome', outcome: 'victory', winner: 'player' })).toBe('victory');
    expect(soundForEvent({ type: 'outcome', outcome: 'defeat', winner: 'ai' })).toBe('defeat');
  });

  it('без AudioContext (node) Sfx не падает, mute переключается', () => {
    const sfx = new Sfx();
    expect(sfx.muted).toBe(false);
    expect(sfx.toggleMute()).toBe(true);
    expect(sfx.muted).toBe(true);
    expect(sfx.toggleMute()).toBe(false);
    expect(() => {
      sfx.unlock();
      sfx.play('tick', 1);
      sfx.handleEvents([{ type: 'alert', owner: 'player' }], 1);
    }).not.toThrow();
  });
});

describe('Звук: мир порождает события', () => {
  it('готовый юнит даёт unitReady в шаге производства', () => {
    const world = createWorld(createMap());
    expect(queueRecruit(world, 'player', 'infantry')).toBe(true);
    const step = SIMULATION.stepSec;
    let sawReady = false;
    for (let i = 0; i < Math.ceil((UNITS.infantry.buildTimeSec + 0.5) / step); i++) {
      world.events.length = 0;
      updateWorld(world, step);
      if (world.events.some((event) => event.type === 'unitReady' && event.owner === 'player')) {
        sawReady = true;
        break;
      }
    }
    expect(sawReady).toBe(true);
  });

  it('выстрел лучника, удар ближнего боя и выстрел башни попадают в события шага', () => {
    const world = createWorld(createMap());
    spawnUnit(world, 'player', 'archer', 30, 30);
    spawnUnit(world, 'player', 'infantry', 34, 30);
    spawnUnit(world, 'ai', 'infantry', 31, 30);
    spawnUnit(world, 'ai', 'infantry', 35, 30);
    spawnUnit(world, 'ai', 'infantry', 8, 61);
    world.events.length = 0;
    updateWorld(world, SIMULATION.stepSec);
    const types = new Set(world.events.map((event) => event.type));
    expect(types.has('archerShot')).toBe(true);
    expect(types.has('meleeHit')).toBe(true);
    expect(types.has('towerShot')).toBe(true);
  });

  it('разрушение постройки и замка даёт buildingDestroyed и outcome', () => {
    const world = createWorld(createMap());
    const tower = world.buildings.find((b) => b.owner === 'player' && b.kind === 'tower');
    const castle = world.buildings.find((b) => b.owner === 'player' && b.kind === 'castle');
    if (!tower || !castle) throw new Error('нет построек игрока');
    tower.hp = 0;
    world.events.length = 0;
    updateWorld(world, SIMULATION.stepSec);
    expect(world.events.some((event) => event.type === 'buildingDestroyed' && event.kind === 'tower')).toBe(true);

    castle.hp = 0;
    world.events.length = 0;
    updateWorld(world, SIMULATION.stepSec);
    const events = world.events;
    expect(events.some((event) => event.type === 'buildingDestroyed' && event.kind === 'castle')).toBe(true);
    const outcome = events.find((event): event is Extract<SimEvent, { type: 'outcome' }> => event.type === 'outcome');
    expect(outcome?.outcome).toBe('defeat');
  });

  it('тревога срабатывает при враге у замка игрока; сдача даёт outcome', () => {
    const world = createWorld(createMap());
    spawnUnit(world, 'ai', 'infantry', 10, 60);
    world.events.length = 0;
    updateWorld(world, SIMULATION.stepSec);
    expect(world.events.some((event) => event.type === 'alert')).toBe(true);

    // Сдача в реальном цикле: команда → шаг мира → событие исхода не теряется.
    const world2 = createWorld(createMap());
    applyCommand(world2, { type: 'surrender', player: 'player' });
    updateWorld(world2, SIMULATION.stepSec);
    expect(world2.events.some((event) => event.type === 'outcome' && event.outcome === 'defeat')).toBe(true);
  });
});

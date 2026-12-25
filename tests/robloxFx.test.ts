// Эффекты и звук Roblox-версии (спека .claude/roblox-port.md §6.1, §6.6): чистые правила из
// roblox/src/shared/fxModel.ts и очереди эффектов в состоянии клиента. Отрисовка — в Studio.

import { describe, expect, it } from 'vitest';
import { AUDIO, FX, MAP_LAYOUT, SPRITES, UNIT_ORDER, WORLD } from '../src/game/constants';
import type { PlayerId, UnitType } from '../src/game/types';
import {
  applySnapshotRows,
  applyState,
  applyTowerShots,
  createClientStore,
  dropStaleUnits,
  towerShotOf,
  type ClientStore,
} from '../roblox/src/shared/clientState';
import {
  allowSound,
  animPhase,
  arcLift,
  attackStyle,
  buildSiteOf,
  chooseUnitAnim,
  collectFxEvents,
  createSoundGate,
  crossedPhase,
  enemyNearCastle,
  FX_VIEW,
  isMoving,
  releasePhase,
  soundOfFx,
  unitAnimOf,
  type FxEvent,
} from '../roblox/src/shared/fxModel';
import { buildingStatusKey, unitStateKey } from '../roblox/src/shared/hudModel';
import {
  buildingKindCode,
  GONE,
  NET,
  OUTCOME_CODE,
  ownerCode,
  packUnitFlags,
  quantizeAim,
  quantizePos,
} from '../roblox/src/shared/protocol';
import { SOUND_ORDER, SOUNDS } from '../roblox/src/shared/sounds';
import { STRINGS } from '../roblox/src/shared/strings';

const TILE = WORLD.tileSize;
const CASTLE = MAP_LAYOUT.bases.player.castle;
const ATTACK_CYCLE = SPRITES.cycleSec.attack;

interface RowOptions {
  unitType?: UnitType;
  owner?: PlayerId;
  attacking?: boolean;
  working?: boolean;
  aimDx?: number;
  aimDy?: number;
}

function row(id: number, x: number, y: number, options: RowOptions = {}): number[] {
  const flags = packUnitFlags(
    options.unitType ?? 'infantry',
    options.owner ?? 'player',
    options.attacking ?? false,
    options.working ?? false,
  );
  return [id, quantizePos(x), quantizePos(y), 255, flags, quantizeAim(options.aimDx ?? 0), quantizeAim(options.aimDy ?? 0)];
}

function buildingRow(id: number, owner: PlayerId, kind: 'castle' | 'tower' | 'mine', col: number, row_: number): number[] {
  return [id, ownerCode(owner), buildingKindCode(kind), col, row_, 255, 1, 20];
}

function state(store: ClientStore, seq: number, upserts: number[], removes: number[], gone: number[]): void {
  applyState(store, seq, upserts, removes, gone, 0, 0, OUTCOME_CODE.playing);
}

/** Все эффекты за `seconds`, кадрами по 1/60 с. */
function simulate(store: ClientStore, fromSec: number, seconds: number): FxEvent[] {
  const out: FxEvent[] = [];
  const frame = 1 / 60;
  let prev = fromSec;
  for (let t = fromSec + frame; t <= fromSec + seconds + 1e-9; t += frame) {
    collectFxEvents(store, prev, t, out);
    prev = t;
  }
  return out;
}

describe('анимация юнита', () => {
  it('бой важнее ходьбы; строитель не атакует, а строит только стоя', () => {
    expect(chooseUnitAnim('infantry', false, false, false)).toBe('idle');
    expect(chooseUnitAnim('infantry', true, false, false)).toBe('walk');
    expect(chooseUnitAnim('archer', true, true, false)).toBe('attack');
    expect(chooseUnitAnim('builder', false, true, false)).toBe('idle');
    expect(chooseUnitAnim('builder', false, false, true)).toBe('build');
    expect(chooseUnitAnim('builder', true, false, true)).toBe('walk');
  });

  it('движение определяется по сдвигу между снапшотами', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(1, 100, 100), 0);
    const unit = store.units.get(1);
    if (!unit) throw new Error('юнит не создан');
    expect(isMoving(unit)).toBe(false);
    applySnapshotRows(store, 2, row(1, 104, 100), 0.1);
    expect(isMoving(unit)).toBe(true);
    applySnapshotRows(store, 3, row(1, 104, 100), 0.3);
    expect(isMoving(unit)).toBe(false);
  });

  it('фаза цикла лежит в 0..1 и у разных юнитов сдвинута', () => {
    for (const t of [0, 0.37, 12.5, 999.9]) {
      const phase = animPhase('walk', t, 7);
      expect(phase).toBeGreaterThanOrEqual(0);
      expect(phase).toBeLessThan(1);
    }
    expect(animPhase('walk', 1, 1)).not.toBeCloseTo(animPhase('walk', 1, 2), 3);
  });

  it('стиль атаки и фаза выстрела — по типу юнита, числа из constants.ts', () => {
    expect(attackStyle('archer')).toBe('arrow');
    expect(attackStyle('siege')).toBe('stone');
    expect(attackStyle('infantry')).toBe('melee');
    expect(attackStyle('cavalry')).toBe('melee');
    expect(releasePhase('archer')).toBe(FX.releasePhase.archer);
    expect(releasePhase('siege')).toBe(FX.releasePhase.siege);
    expect(releasePhase('cavalry')).toBe(FX.releasePhase.melee);
  });
});

describe('фаза и дуга', () => {
  it('фаза пересекается ровно раз за цикл при любом шаге кадра', () => {
    for (const frame of [1 / 144, 1 / 60, 1 / 20]) {
      let crossings = 0;
      let prev = 3;
      for (let t = 3 + frame; t <= 3 + 10 * ATTACK_CYCLE + 1e-9; t += frame) {
        if (crossedPhase(prev, t, ATTACK_CYCLE, 0.37, 0.7)) crossings++;
        prev = t;
      }
      expect(crossings).toBe(10);
    }
    expect(crossedPhase(5, 5, ATTACK_CYCLE, 0, 0.5)).toBe(false);
    expect(crossedPhase(5, 4, ATTACK_CYCLE, 0, 0.5)).toBe(false);
    expect(crossedPhase(0, 1, 0, 0, 0.5)).toBe(false);
  });

  it('дуга снаряда: ноль на концах, вершина посередине', () => {
    expect(arcLift(0, 10)).toBe(0);
    expect(arcLift(1, 10)).toBe(0);
    expect(arcLift(0.5, 10)).toBe(10);
  });
});

describe('события эффектов', () => {
  it('лучник выпускает стрелу в цель раз за цикл атаки', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(4, 200, 200, { unitType: 'archer', attacking: true, aimDx: 96, aimDy: -40 }), 0);
    const events = simulate(store, 10, 3 * ATTACK_CYCLE);
    expect(events.length).toBe(3);
    for (const event of events) {
      expect(event.kind).toBe('arrow');
      expect(event.x).toBeCloseTo(200, 1);
      expect(event.toX).toBeCloseTo(296, 1);
      expect(event.toY).toBeCloseTo(160, 1);
    }
  });

  it('осадная машина бросает камень, ближний бой даёт удар рядом с бьющим', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(5, 200, 200, { unitType: 'siege', attacking: true, aimDx: 160 }), 0);
    // Цель пехотинца — центр большой постройки далеко от него: искры всё равно у юнита.
    applySnapshotRows(store, 1, row(6, 500, 500, { attacking: true, aimDx: 64 }), 0);
    const events = simulate(store, 10, ATTACK_CYCLE);
    const stone = events.find((event) => event.kind === 'stone');
    const melee = events.find((event) => event.kind === 'melee');
    if (!stone || !melee) throw new Error('нет события');
    expect(stone.toX).toBeCloseTo(360, 1);
    expect(melee.x).toBeCloseTo(500 + FX.meleeReachPx, 1);
    expect(melee.y).toBeCloseTo(500, 1);
    expect(events.length).toBe(2);
  });

  it('кто не атакует, эффектов не даёт; конница на ходу поднимает пыль', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(1, 100, 100), 0);
    applySnapshotRows(store, 1, row(2, 300, 300, { unitType: 'cavalry' }), 0);
    expect(simulate(store, 10, 2)).toEqual([]);

    applySnapshotRows(store, 2, row(2, 310, 300, { unitType: 'cavalry' }), 0.1);
    const events = simulate(store, 10, 4 * FX.hoofDustEverySec);
    expect(events.length).toBe(4);
    expect(events.every((event) => event.kind === 'hoof')).toBe(true);
  });

  it('после разрыва времени эффекты не догоняются, а обломки не теряются', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(4, 200, 200, { unitType: 'archer', attacking: true, aimDx: 96 }), 0);
    state(store, 1, buildingRow(9, 'player', 'mine', 10, 10), [], []);
    state(store, 2, [], [9], []);
    const out: FxEvent[] = [];
    collectFxEvents(store, 10, 10 + FX.maxFrameGapSec + 5, out);
    expect(out.map((event) => event.kind)).toEqual(['collapse']);
  });

  it('после исхода партии новых выстрелов нет, обломки остаются; юниты стоят', () => {
    for (const outcome of [OUTCOME_CODE.victory, OUTCOME_CODE.defeat]) {
      const store = createClientStore('player');
      applySnapshotRows(store, 1, row(4, 200, 200, { unitType: 'archer', attacking: true, aimDx: 96 }), 0);
      state(store, 1, [...buildingRow(3, 'player', 'tower', 20, 30), ...buildingRow(9, 'player', 'mine', 10, 10)], [], []);
      applyState(store, 2, [], [9], [], 0, 0, outcome);
      const events: FxEvent[] = [];
      const frame = 1 / 60;
      let prev = 10;
      for (let t = 10 + frame; t <= 12; t += frame) {
        // Сервер после исхода шлёт замерший мир: башня «стреляет» в каждом снапшоте.
        applyTowerShots(store, 3, [3, quantizePos(900), quantizePos(1000)], t);
        collectFxEvents(store, prev, t, events);
        prev = t;
      }
      expect(events.map((event) => event.kind)).toEqual(['collapse']);
      const archer = store.units.get(4);
      if (!archer) throw new Error('юнит не создан');
      expect(unitAnimOf(archer, false)).toBe('idle');
      expect(unitAnimOf(archer, true)).toBe('attack');
    }
  });

  it('башня стреляет, пока о её выстреле приходят строки, и замолкает без них', () => {
    const store = createClientStore('player');
    state(store, 1, buildingRow(3, 'player', 'tower', 20, 30), [], []);
    expect(simulate(store, 10, 2)).toEqual([]);

    const events: FxEvent[] = [];
    const frame = 1 / 60;
    let prev = 10;
    for (let t = 10 + frame; t <= 10 + 4 * FX.towerShotEverySec + 1e-9; t += frame) {
      applyTowerShots(store, 2, [3, quantizePos(900), quantizePos(1000)], t);
      collectFxEvents(store, prev, t, events);
      prev = t;
    }
    expect(events.length).toBe(4);
    expect(events[0].kind).toBe('tower');
    expect(events[0].x).toBe(20.5 * TILE);
    expect(events[0].y).toBe(30.5 * TILE);
    expect(events[0].toX).toBeCloseTo(900, 1);

    expect(towerShotOf(store, 3, prev + NET.towerShotHoldSec + 0.01)).toBeUndefined();
    expect(simulate(store, prev + 1, 2)).toEqual([]);
  });

  it('выстрел помнит свою сторону: от неё зависит оперение стрелы', () => {
    for (const viewer of ['player', 'ai'] as const) {
      const store = createClientStore(viewer);
      applySnapshotRows(store, 1, row(4, 200, 200, { unitType: 'archer', owner: 'player', attacking: true, aimDx: 96 }), 0);
      state(store, 1, buildingRow(3, 'ai', 'tower', 20, 30), [], []);
      applyTowerShots(store, 2, [3, quantizePos(900), quantizePos(1000)], 10);
      const events: FxEvent[] = [];
      for (let t = 10; t < 10 + NET.towerShotHoldSec + ATTACK_CYCLE * 2; t += 1 / 60) {
        applyTowerShots(store, 2, [3, quantizePos(900), quantizePos(1000)], t);
        collectFxEvents(store, t, t + 1 / 60, events);
      }
      const arrows = events.filter((event) => event.kind === 'arrow');
      const shots = events.filter((event) => event.kind === 'tower');
      expect(arrows.length).toBeGreaterThan(0);
      expect(shots.length).toBeGreaterThan(0);
      expect(arrows.every((event) => event.own === (viewer === 'player'))).toBe(true);
      expect(shots.every((event) => event.own === (viewer === 'ai'))).toBe(true);
    }
  });

  it('строки выстрела со старым seq не откатывают цель', () => {
    const store = createClientStore('player');
    applyTowerShots(store, 5, [3, quantizePos(900), quantizePos(1000)], 1);
    applyTowerShots(store, 4, [3, quantizePos(100), quantizePos(100)], 1.01);
    expect(towerShotOf(store, 3, 1.02)?.x).toBeCloseTo(900, 1);
  });

  it('исчезнувшая постройка даёт обломки по её размеру, один раз', () => {
    const store = createClientStore('player');
    state(store, 1, [...buildingRow(1, 'player', 'castle', CASTLE.col, CASTLE.row), ...buildingRow(2, 'player', 'mine', 5, 6)], [], []);
    state(store, 2, [], [1, 2, 777], []);
    const out: FxEvent[] = [];
    collectFxEvents(store, 10, 10.016, out);
    expect(out.length).toBe(2);
    const castle = out.find((event) => event.tiles === FX_VIEW.maxCollapseTiles);
    const mine = out.find((event) => event.tiles === 1);
    if (!castle || !mine) throw new Error('нет обломков');
    expect(mine.x).toBe(5.5 * TILE);
    expect(mine.y).toBe(6.5 * TILE);
    expect(store.removedBuildings).toEqual([1, 2]);

    const again: FxEvent[] = [];
    collectFxEvents(store, 10.016, 10.032, again);
    expect(again).toEqual([]);
  });
});

describe('очереди эффектов в состоянии клиента', () => {
  it('погибший на глазах попадает в очередь падения, ушедший в туман — нет', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, [...row(1, 100, 100, { owner: 'ai', unitType: 'archer' }), ...row(2, 300, 300, { owner: 'ai' })], 0);
    state(store, 2, [], [], [1, GONE.dead, 2, GONE.hidden, 99, GONE.dead]);
    expect(store.deaths).toEqual([{ id: 1, owner: 'ai', unitType: 'archer', x: 100, y: 100 }]);
    expect(store.units.size).toBe(0);
  });

  it('новый свой юнит считается прибывшим, чужой и уже известный — нет', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, [...row(1, 100, 100), ...row(2, 300, 300, { owner: 'ai' })], 0);
    expect(store.arrivals).toBe(1);
    applySnapshotRows(store, 2, [...row(1, 110, 100), ...row(3, 50, 50)], 0.1);
    expect(store.arrivals).toBe(2);
  });

  it('свой юнит, вернувшийся после обрыва связи, не считается нанятым', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(1, 100, 100), 0);
    store.arrivals = 0;
    expect(dropStaleUnits(store, NET.staleUnitSec + 1)).toBe(1);
    applySnapshotRows(store, 2, row(1, 100, 100), NET.staleUnitSec + 2);
    expect(store.arrivals).toBe(0);
    expect(store.units.has(1)).toBe(true);
    // Погибший за время обрыва из списка вычёркивается: новый юнит с другим id — уже найм.
    applySnapshotRows(store, 3, row(5, 100, 100), NET.staleUnitSec + 3);
    expect(store.arrivals).toBe(1);
  });

  it('цель атаки и флаг стройки доходят до юнита клиента', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(1, 100, 100, { unitType: 'archer', attacking: true, aimDx: 80, aimDy: 24 }), 0);
    applySnapshotRows(store, 1, row(2, 300, 300, { unitType: 'builder', working: true }), 0);
    const archer = store.units.get(1);
    const builder = store.units.get(2);
    if (!archer || !builder) throw new Error('юниты не созданы');
    expect(archer.aimX).toBeCloseTo(180, 1);
    expect(archer.aimY).toBeCloseTo(124, 1);
    expect(archer.working).toBe(false);
    expect(builder.working).toBe(true);
    expect(unitStateKey(archer)).toBe('attacking');
    expect(unitStateKey(builder)).toBe('building');

    applySnapshotRows(store, 2, row(1, 120, 100, { unitType: 'archer' }), 0.1);
    expect(unitStateKey(archer)).toBe('moving');
    applySnapshotRows(store, 3, row(1, 120, 100, { unitType: 'archer' }), 0.2);
    expect(unitStateKey(archer)).toBe('idle');
  });
});

describe('звук', () => {
  it('у каждого звука свой минимальный интервал', () => {
    const gate = createSoundGate();
    expect(allowSound(gate, 'meleeHit', 1)).toBe(true);
    expect(allowSound(gate, 'meleeHit', 1 + AUDIO.meleeMinIntervalSec / 2)).toBe(false);
    expect(allowSound(gate, 'meleeHit', 1 + AUDIO.meleeMinIntervalSec + 0.001)).toBe(true);
    expect(allowSound(gate, 'alert', 2)).toBe(true);
    expect(allowSound(gate, 'alert', 2 + AUDIO.alertMinIntervalSec - 0.5)).toBe(false);
    expect(allowSound(gate, 'alert', 2 + AUDIO.alertMinIntervalSec + 0.001)).toBe(true);
  });

  it('за кадр — не больше бюджета, но итог партии звучит всегда', () => {
    const gate = createSoundGate();
    const frame = ['tick', 'unitReady', 'archerShot', 'siegeShot', 'meleeHit', 'towerShot', 'collapse'] as const;
    let played = 0;
    for (const id of frame) if (allowSound(gate, id, 7)) played++;
    expect(played).toBe(AUDIO.maxEventsPerTick);
    expect(allowSound(gate, 'victory', 7)).toBe(true);
    // Следующий кадр — бюджет новый.
    expect(allowSound(gate, 'collapse', 7.016)).toBe(true);
  });

  it('эффекты озвучены, пыль — нет; у каждого звука есть запись в карте', () => {
    expect(soundOfFx('arrow')).toBe('archerShot');
    expect(soundOfFx('stone')).toBe('siegeShot');
    expect(soundOfFx('melee')).toBe('meleeHit');
    expect(soundOfFx('tower')).toBe('towerShot');
    expect(soundOfFx('collapse')).toBe('collapse');
    expect(soundOfFx('hoof')).toBeUndefined();
    expect(Object.keys(SOUNDS).sort()).toEqual([...SOUND_ORDER].sort());
    for (const id of SOUND_ORDER) {
      const spec = SOUNDS[id];
      expect(spec.assetId).toMatch(/^\d*$/);
      expect(spec.voices).toBeGreaterThanOrEqual(1);
      expect(spec.volume).toBeGreaterThan(0);
      expect(spec.volume).toBeLessThanOrEqual(1);
    }
  });

  it('тревога: видимый враг в радиусе обзора своего замка', () => {
    const store = createClientStore('player');
    state(store, 1, buildingRow(1, 'player', 'castle', CASTLE.col, CASTLE.row), [], []);
    const edgeX = (CASTLE.col + CASTLE.cols) * TILE;
    const y = (CASTLE.row + 1) * TILE;
    const radius = AUDIO.alertRadiusTiles * TILE;
    applySnapshotRows(store, 1, row(1, edgeX + radius - 4, y), 0);
    expect(enemyNearCastle(store)).toBe(false);
    applySnapshotRows(store, 1, row(2, edgeX + radius + 40, y, { owner: 'ai' }), 0);
    expect(enemyNearCastle(store)).toBe(false);
    applySnapshotRows(store, 2, row(2, edgeX + radius - 4, y, { owner: 'ai' }), 0.1);
    expect(enemyNearCastle(store)).toBe(true);
  });
});

describe('строки состояния в правой панели', () => {
  it('постройка: стройка, добыча шахты или «готово»', () => {
    const store = createClientStore('player');
    state(store, 1, [...buildingRow(1, 'player', 'mine', 5, 6), ...buildingRow(2, 'player', 'tower', 8, 8)], [], []);
    state(store, 2, [3, ownerCode('player'), buildingKindCode('barracks'), 12, 12, 255, 0, 10], [], []);
    const get = (id: number) => {
      const building = store.buildings.get(id);
      if (!building) throw new Error('нет постройки');
      return building;
    };
    expect(buildingStatusKey(get(1))).toBe('mining');
    expect(buildingStatusKey(get(2))).toBe('ready');
    expect(buildingStatusKey(get(3))).toBe('construction');
  });

  it('подписи состояний есть на обоих языках', () => {
    for (const locale of ['ru', 'en'] as const) {
      const strings = STRINGS[locale];
      expect(Object.keys(strings.unitStates).sort()).toEqual(['attacking', 'building', 'idle', 'moving']);
      for (const text of Object.values(strings.unitStates)) expect(text.length).toBeGreaterThan(0);
      expect(strings.mineIncome).toContain('+');
      expect(strings.buildingReady.length).toBeGreaterThan(0);
    }
    expect(UNIT_ORDER.length).toBe(5);
  });
});

describe('строитель за работой', () => {
  /** Недостроенная башня 1×1 игрока в клетке (10, 10). */
  function siteStore(complete = false): ClientStore {
    const store = createClientStore('player');
    state(store, 1, [5, ownerCode('player'), buildingKindCode('tower'), 10, 10, 128, complete ? 1 : 0, 10], [], []);
    return store;
  }

  it('бьёт молотом в сторону стройки раз за цикл, без звука', () => {
    const store = siteStore();
    applySnapshotRows(store, 2, row(1, 9 * TILE, 10.5 * TILE, { unitType: 'builder', working: true }), 0);
    const events = simulate(store, 10, SPRITES.cycleSec.build * 4);
    expect(events.map((event) => event.kind)).toEqual(['hammer', 'hammer', 'hammer', 'hammer']);
    expect(events[0].x).toBeGreaterThan(9 * TILE);
    expect(events[0].x).toBeLessThanOrEqual(10 * TILE);
    expect(events[0].y).toBeCloseTo(10.5 * TILE, 0);
    expect(soundOfFx('hammer')).toBeUndefined();
  });

  it('смотрит на недостройку рядом, а не на готовую, чужую или далёкую', () => {
    const near = row(1, 9 * TILE, 10.5 * TILE, { unitType: 'builder', working: true });
    const siteFor = (store: ClientStore, unitRow: number[]) => {
      applySnapshotRows(store, 2, unitRow, 0);
      const unit = store.units.get(1);
      if (!unit) throw new Error('строитель не создан');
      return buildSiteOf(store, unit);
    };
    expect(siteFor(siteStore(), near)?.x).toBeCloseTo(10 * TILE, 0);
    expect(siteFor(siteStore(true), near)).toBeUndefined();
    expect(siteFor(siteStore(), row(1, 9 * TILE, 10.5 * TILE, { unitType: 'builder', owner: 'ai', working: true }))).toBeUndefined();
    expect(siteFor(siteStore(), row(1, 2 * TILE, 10.5 * TILE, { unitType: 'builder', working: true }))).toBeUndefined();
    // Внутри контура направление — на центр постройки.
    expect(siteFor(siteStore(), row(1, 10.2 * TILE, 10.5 * TILE, { unitType: 'builder', working: true }))?.x).toBeCloseTo(10.5 * TILE, 0);
  });
});

// Тесты интерфейсной части Roblox-версии (этап R2): данные HUD в репликации, правила клика,
// панели, размещение построек, кодирование приказов и строки двух языков.
// Модули чистые — исполняются в node; Roblox API здесь нет.

import { describe, expect, it } from 'vitest';
import { BUILD_ORDER, BUILDINGS, ECONOMY, MAP_LAYOUT, PRODUCTION, SIMULATION, UNIT_ORDER, UNITS, WORLD } from '../src/game/constants';
import { recomputeFog } from '../src/game/fog';
import { createMap } from '../src/game/map';
import { spawnUnit } from '../src/game/world';
import {
  applyHud,
  applySnapshotRows,
  applyState,
  createClientStore,
  type ClientStore,
} from '../roblox/src/shared/clientState';
import { decodeCommand } from '../roblox/src/shared/commands';
import {
  buildArgs,
  buildingAtTile,
  cancelRecruitArgs,
  canAffordBuilding,
  canDemolish,
  canPlaceLocally,
  canRecruit,
  clampIds,
  createSelection,
  formatTime,
  ownVeinCount,
  pickUnitAt,
  placementOrigin,
  pruneSelection,
  recruitArgs,
  resolveHudPanel,
  resolvePrimaryClick,
  summarizeSelection,
  veinOnTile,
} from '../roblox/src/shared/hudModel';
import { advanceMatch, createSoloMatch, type MatchCore } from '../roblox/src/shared/matchCore';
import {
  EMPTY_SLOT,
  NET,
  OP,
  OUTCOME_CODE,
  queueProgressSteps,
  unitTypeCode,
  VEIN_CODE,
  veinCode,
} from '../roblox/src/shared/protocol';
import {
  collectBuildingChanges,
  collectHud,
  collectUnitRows,
  sameHud,
} from '../roblox/src/shared/replication';
import { STRINGS, type Strings } from '../roblox/src/shared/strings';

const TILE = WORLD.tileSize;
const STEP = SIMULATION.stepSec;
const PLAYER_CASTLE = MAP_LAYOUT.bases.player.castle;
/** Угловая башня ИИ: в отличие от замка за стенами, её видно снаружи базы. */
const ENEMY_TOWER = MAP_LAYOUT.bases.ai.towers[0];
const NOW = 100;

/** Клетка в открытом поле перед воротами игрока. */
function field(): { col: number; row: number } {
  return { col: PLAYER_CASTLE.col + 1, row: PLAYER_CASTLE.row - 5 };
}

function center(col: number): number {
  return (col + 0.5) * TILE;
}

/** Довести до клиента всё, что сервер отправил бы сейчас: юниты, постройки, данные интерфейса. */
function sync(core: MatchCore, store: ClientStore): void {
  recomputeFog(core.world, core.seats[0].fog);
  core.seq++;
  const units = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
  const changes = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
  // Время клиента заведомо позже конца интерполяции: юнит стоит там, где его видит сервер.
  applySnapshotRows(store, core.seq, units.rows, NOW - 1);
  applyState(
    store,
    core.seq,
    changes.upserts,
    changes.removes,
    units.gone,
    Math.floor(core.world.gold[core.seats[0].side]),
    core.world.incomePerSec[core.seats[0].side],
    OUTCOME_CODE.playing,
  );
  const hud = collectHud(core.world, core.seats[0].fog, core.seats[0].view);
  applyHud(store, hud.timeSec, hud.army, hud.veins, hud.queues, hud.stats);
}

function setup() {
  const core = createSoloMatch();
  const store = createClientStore('player');
  const map = createMap();
  return { core, store, map };
}

function run(core: MatchCore, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / STEP); i++) advanceMatch(core, STEP);
}

function submit(core: MatchCore, args: number[], ids: number[]): void {
  const decoded = decodeCommand(core.world, core.seats[0].fog, core.seats[0].side, args[0], args[1], args[2], args[3], ids);
  if (!decoded.command) throw new Error(`команда отклонена: ${decoded.reason}`);
  core.pending.push(decoded.command);
}

describe('данные интерфейса в репликации', () => {
  it('прогресс заказа — шагами по 5 %, не больше 100 %', () => {
    expect(queueProgressSteps('infantry', 0)).toBe(0);
    expect(queueProgressSteps('infantry', UNITS.infantry.buildTimeSec / 2)).toBe(10);
    expect(queueProgressSteps('infantry', UNITS.infantry.buildTimeSec * 3)).toBe(20);
  });

  it('очередь замка, армия, время и статистика доходят до клиента', () => {
    const { core, store } = setup();
    submit(core, recruitArgs('infantry', 0), []);
    submit(core, recruitArgs('archer', 0), []);
    // Чуть больше секунды: 30 шагов по 1/30 дают 0,99999… и целая секунда ещё не набегает.
    run(core, 1.2);
    sync(core, store);

    const queue = store.queues.get(0);
    expect(queue?.orders).toEqual(['infantry', 'archer']);
    expect(queue?.progress).toBeGreaterThan(0.3);
    expect(queue?.progress).toBeLessThan(0.7);
    expect(queue?.waiting).toBe(false);
    expect(store.timeSec).toBe(1);
    expect(store.army).toBe(0);
    expect(store.stats.goldSpent).toBe(UNITS.infantry.cost + UNITS.archer.cost);

    run(core, UNITS.infantry.buildTimeSec + UNITS.archer.buildTimeSec + 1);
    sync(core, store);
    expect(store.queues.get(0)?.orders).toEqual([]);
    expect(store.army).toBe(2);
    expect(store.stats.produced).toBe(2);
  });

  it('строка очереди имеет фиксированную длину, пустые слоты помечены', () => {
    const { core } = setup();
    submit(core, recruitArgs('cavalry', 0), []);
    run(core, STEP);
    const hud = collectHud(core.world, core.seats[0].fog, core.seats[0].view);
    expect(hud.queues.length).toBe(NET.queueRowSize);
    expect(hud.queues[0]).toBe(0);
    expect(hud.queues[3]).toBe(unitTypeCode('cavalry'));
    expect(hud.queues.slice(4)).toEqual(new Array(PRODUCTION.queueSize - 1).fill(EMPTY_SLOT));
  });

  it('владелец жилы виден только из разведанного: чужая жила в тумане остаётся «ничьей»', () => {
    const { core, store } = setup();
    const veins = core.world.veins;
    // Жила 0 — у игрока под присмотром, жила 1 — занята ИИ вдали от глаз игрока.
    veins[0].controller = 'player';
    veins[1].controller = 'ai';
    sync(core, store);
    expect(store.veins[0]).toBe(veinCode('player'));
    expect(store.veins[1]).toBe(VEIN_CODE.neutral);
    expect(ownVeinCount(store)).toBe(1);

    // Игрок увидел вторую жилу — узнал владельца; потерял из виду — помнит последнее.
    const scout = spawnUnit(core.world, 'player', 'infantry', veins[1].col + 1, veins[1].row);
    sync(core, store);
    expect(store.veins[1]).toBe(veinCode('ai'));
    scout.hp = 0;
    core.world.units = core.world.units.filter((unit) => unit !== scout);
    sync(core, store);
    expect(store.veins[1]).toBe(veinCode('ai'));

    // Свою жилу потерял — узнаёт сразу, даже без обзора.
    veins[0].controller = 'ai';
    sync(core, store);
    expect(store.veins[0]).not.toBe(veinCode('player'));
    expect(ownVeinCount(store)).toBe(0);
  });

  it('сообщение уходит только при изменениях', () => {
    const { core } = setup();
    const first = collectHud(core.world, core.seats[0].fog, core.seats[0].view);
    expect(sameHud(undefined, first)).toBe(false);
    expect(sameHud(first, collectHud(core.world, core.seats[0].fog, core.seats[0].view))).toBe(true);
    run(core, 1.2);
    expect(sameHud(first, collectHud(core.world, core.seats[0].fog, core.seats[0].view))).toBe(false);
  });
});

describe('что под курсором и что делает клик', () => {
  function scene() {
    const base = setup();
    const at = field();
    const soldier = spawnUnit(base.core.world, 'player', 'infantry', at.col, at.row);
    const builder = spawnUnit(base.core.world, 'player', 'builder', at.col + 2, at.row);
    const enemy = spawnUnit(base.core.world, 'ai', 'infantry', at.col + 4, at.row);
    sync(base.core, base.store);
    const click = (col: number, row: number, selected: number[], shift = false, buildingId?: number) =>
      resolvePrimaryClick(
        base.store,
        base.core.seats[0].fog,
        { unitIds: selected, buildingId },
        center(col),
        center(row),
        center(col),
        center(row),
        NOW,
        shift,
      );
    return { ...base, at, soldier, builder, enemy, click };
  }

  it('юнит выбирается по силуэту, из двух — ближайший', () => {
    const { store, at, soldier, enemy } = scene();
    expect(pickUnitAt(store, center(at.col), center(at.row), NOW, true)?.id).toBe(soldier.id);
    expect(pickUnitAt(store, center(at.col), center(at.row), NOW, false)).toBeUndefined();
    expect(pickUnitAt(store, center(at.col + 4) + 3, center(at.row), NOW, false)?.id).toBe(enemy.id);
    expect(pickUnitAt(store, center(at.col + 1), center(at.row + 3), NOW, true)).toBeUndefined();
  });

  it('свой юнит — выделить, Shift — добавить', () => {
    const { at, soldier, click } = scene();
    expect(click(at.col, at.row, [])).toEqual({ kind: 'selectUnit', unitId: soldier.id, additive: false });
    expect(click(at.col, at.row, [], true)).toEqual({ kind: 'selectUnit', unitId: soldier.id, additive: true });
  });

  it('земля — движение, враг — атака; без выделения и с Shift — ничего', () => {
    const { at, soldier, enemy, click } = scene();
    expect(click(at.col + 1, at.row + 2, [soldier.id])).toEqual({ kind: 'move', col: at.col + 1, row: at.row + 2 });
    expect(click(at.col + 4, at.row, [soldier.id])).toEqual({ kind: 'attack', targetId: enemy.id });
    expect(click(at.col + 1, at.row + 2, [])).toEqual({ kind: 'none' });
    expect(click(at.col + 1, at.row + 2, [soldier.id], true)).toEqual({ kind: 'none' });
  });

  it('враг перед своей постройкой: луч упёрся в землю за ним, в клетку постройки — всё равно атака', () => {
    const { core, store, soldier, builder } = scene();
    const gate = MAP_LAYOUT.bases.player.towers[0];
    // Враг стоит вплотную к южной стороне своей для игрока башни; курсор — на его фигурке,
    // а точка на земле под курсором — уже клетка башни.
    const foe = spawnUnit(core.world, 'ai', 'infantry', gate.col, gate.row + 1);
    sync(core, store);
    const tower = buildingAtTile(store, gate.col, gate.row);
    expect(tower?.owner).toBe('player');
    const act = (selected: number[], shift: boolean) =>
      resolvePrimaryClick(
        store,
        core.seats[0].fog,
        { unitIds: selected, buildingId: undefined },
        center(gate.col),
        center(gate.row),
        center(gate.col),
        center(gate.row + 1),
        NOW,
        shift,
      );
    expect(act([soldier.id], false)).toEqual({ kind: 'attack', targetId: foe.id });
    expect(act([builder.id], false)).toEqual({ kind: 'attack', targetId: foe.id });
    // Приказывать некому или зажат Shift — щелчок выбирает постройку, как раньше.
    expect(act([], false)).toEqual({ kind: 'selectBuilding', buildingId: tower?.id });
    expect(act([soldier.id], true)).toEqual({ kind: 'selectBuilding', buildingId: tower?.id });
  });

  it('по жиле приказ движения не отдаётся, за картой — тоже', () => {
    const { soldier, click } = scene();
    const vein = MAP_LAYOUT.veins[0];
    expect(veinOnTile(vein.col, vein.row)).toBe(true);
    expect(click(vein.col, vein.row, [soldier.id])).toEqual({ kind: 'none' });
    expect(click(-1, 5, [soldier.id])).toEqual({ kind: 'none' });
  });

  it('своя постройка выбирается; чужая в тумане не атакуется, видимая — атакуется', () => {
    const { core, store, soldier, click } = scene();
    const own = PLAYER_CASTLE;
    const castle = buildingAtTile(store, own.col, own.row);
    expect(castle?.kind).toBe('castle');
    expect(click(own.col, own.row, [soldier.id])).toEqual({ kind: 'selectBuilding', buildingId: castle?.id });

    // Чужая башня: пока её видит разведчик — цель атаки; ушла в туман — клиент её помнит
    // («последнее виденное»), но приказ атаки по ней не отдаёт.
    const scout = spawnUnit(core.world, 'player', 'infantry', ENEMY_TOWER.col - 2, ENEMY_TOWER.row + 2);
    sync(core, store);
    const seen = buildingAtTile(store, ENEMY_TOWER.col, ENEMY_TOWER.row);
    expect(seen?.owner).toBe('ai');
    expect(click(ENEMY_TOWER.col, ENEMY_TOWER.row, [soldier.id])).toEqual({ kind: 'attack', targetId: seen?.id });
    core.world.units = core.world.units.filter((unit) => unit !== scout);
    sync(core, store);
    expect(buildingAtTile(store, ENEMY_TOWER.col, ENEMY_TOWER.row)).toBeDefined();
    expect(click(ENEMY_TOWER.col, ENEMY_TOWER.row, [soldier.id])).toEqual({ kind: 'none' });
  });

  it('клик по стене высокой постройки попадает в неё, а не в землю за ней', () => {
    const { store, core, soldier } = scene();
    const own = PLAYER_CASTLE;
    const castle = buildingAtTile(store, own.col, own.row);
    // Луч упёрся в землю за замком (клетка севернее), но на высоте фигур прошёл над замком.
    const action = resolvePrimaryClick(
      store,
      core.seats[0].fog,
      { unitIds: [soldier.id], buildingId: undefined },
      center(own.col - 3),
      center(own.row + 1),
      center(own.col),
      center(own.row + 1),
      NOW,
      false,
    );
    expect(action).toEqual({ kind: 'selectBuilding', buildingId: castle?.id });
  });

  it('недостроенное здание: строители продолжают стройку, остальные его выбирают', () => {
    const { core, store, at, soldier, builder, click } = scene();
    const spot = { col: at.col - 4, row: at.row };
    core.world.gold.player = 500;
    expect(canPlaceLocally(store, createMap(), 'barracks', spot.col, spot.row)).toBe(true);
    submit(core, buildArgs('barracks', spot.col, spot.row), [builder.id]);
    run(core, STEP);
    sync(core, store);
    const site = buildingAtTile(store, spot.col, spot.row);
    expect(site).toMatchObject({ kind: 'barracks', complete: false });
    expect(click(spot.col, spot.row, [builder.id])).toEqual({ kind: 'resumeBuild', buildingId: site?.id });
    expect(click(spot.col, spot.row, [soldier.id])).toEqual({ kind: 'selectBuilding', buildingId: site?.id });
  });

  it('погибшие юниты и снесённая постройка уходят из выделения', () => {
    const { core, store, soldier, builder } = scene();
    const selection = { unitIds: [soldier.id, builder.id, 999999], buildingId: 424242 as number | undefined };
    expect(pruneSelection(store, selection)).toBe(true);
    expect(selection).toEqual({ unitIds: [soldier.id, builder.id], buildingId: undefined });
    expect(pruneSelection(store, selection)).toBe(false);

    core.world.units = core.world.units.filter((unit) => unit !== soldier);
    sync(core, store);
    expect(pruneSelection(store, selection)).toBe(true);
    expect(selection.unitIds).toEqual([builder.id]);
  });

  it('сводка выделения: количество по типам в порядке панели и суммарное HP', () => {
    const { store, soldier, builder } = scene();
    const summary = summarizeSelection(store, { unitIds: [builder.id, soldier.id], buildingId: undefined });
    expect(summary.counts).toEqual([
      { unitType: 'infantry', count: 1 },
      { unitType: 'builder', count: 1 },
    ]);
    expect(summary.total).toBe(2);
    expect(summary.maxHp).toBe(UNITS.infantry.hp + UNITS.builder.hp);
    expect(summary.hp).toBeCloseTo(summary.maxHp, 5);
  });
});

describe('нижняя панель', () => {
  it('без выделения — замок со всеми типами; кнопка зависит от золота и места в очереди', () => {
    const { core, store } = setup();
    sync(core, store);
    const panel = resolveHudPanel(store, createSelection());
    expect(panel).toMatchObject({ kind: 'recruit', buildingId: 0, ready: true });
    if (panel.kind !== 'recruit') throw new Error('ожидалась панель найма');
    expect(panel.unitTypes).toEqual([...UNIT_ORDER]);
    expect(canRecruit(store, panel, 'infantry')).toBe(true);
    expect(canRecruit(store, panel, 'siege')).toBe(ECONOMY.startingGold >= UNITS.siege.cost);

    core.world.gold.player = 1000;
    for (let i = 0; i < PRODUCTION.queueSize; i++) submit(core, recruitArgs('infantry', 0), []);
    run(core, STEP);
    sync(core, store);
    const full = resolveHudPanel(store, createSelection());
    expect(canRecruit(store, full, 'infantry')).toBe(false);
  });

  it('выделен строитель — постройки; выбрано своё здание — его типы и очередь', () => {
    const { core, store } = setup();
    const at = field();
    const builder = spawnUnit(core.world, 'player', 'builder', at.col, at.row);
    core.world.gold.player = 500;
    sync(core, store);
    expect(resolveHudPanel(store, { unitIds: [builder.id], buildingId: undefined })).toEqual({ kind: 'build' });
    expect(canAffordBuilding(store, 'barracks')).toBe(true);
    core.world.gold.player = 10;
    sync(core, store);
    expect(canAffordBuilding(store, 'barracks')).toBe(false);

    core.world.gold.player = 500;
    const spot = { col: at.col - 4, row: at.row };
    submit(core, buildArgs('barracks', spot.col, spot.row), [builder.id]);
    run(core, STEP);
    sync(core, store);
    const site = buildingAtTile(store, spot.col, spot.row);
    if (!site) throw new Error('нет стройки');
    const building = resolveHudPanel(store, { unitIds: [], buildingId: site.id });
    expect(building).toMatchObject({ kind: 'recruit', buildingId: site.id, unitTypes: ['infantry', 'archer'], ready: false });
    expect(canRecruit(store, building, 'infantry')).toBe(false);
    expect(canDemolish(store, site)).toBe(true);

    run(core, (BUILDINGS.barracks.buildTimeSec ?? 0) + 8);
    sync(core, store);
    const done = resolveHudPanel(store, { unitIds: [], buildingId: site.id });
    expect(done).toMatchObject({ ready: true });
    submit(core, recruitArgs('archer', site.id), []);
    submit(core, recruitArgs('archer', site.id), []);
    run(core, STEP);
    sync(core, store);
    expect(store.queues.get(site.id)?.orders).toEqual(['archer', 'archer']);
    submit(core, cancelRecruitArgs(1, site.id), []);
    run(core, STEP);
    sync(core, store);
    expect(store.queues.get(site.id)?.orders).toEqual(['archer']);
  });

  it('замок снести нельзя, чужое здание — тоже', () => {
    const { core, store } = setup();
    spawnUnit(core.world, 'player', 'infantry', ENEMY_TOWER.col - 2, ENEMY_TOWER.row + 2);
    sync(core, store);
    const own = buildingAtTile(store, PLAYER_CASTLE.col, PLAYER_CASTLE.row);
    const enemy = buildingAtTile(store, ENEMY_TOWER.col, ENEMY_TOWER.row);
    if (!own || !enemy) throw new Error('нет построек');
    expect(canDemolish(store, own)).toBe(false);
    expect(canDemolish(store, enemy)).toBe(false);
  });
});

describe('размещение построек', () => {
  it('шахта — только на жиле, здание 2×2 — только на равнине без жил и построек', () => {
    const { core, store, map } = setup();
    sync(core, store);
    const vein = MAP_LAYOUT.veins[0];
    const at = field();
    expect(canPlaceLocally(store, map, 'mine', vein.col, vein.row)).toBe(true);
    expect(canPlaceLocally(store, map, 'mine', at.col, at.row)).toBe(false);
    expect(canPlaceLocally(store, map, 'barracks', at.col - 4, at.row)).toBe(true);
    expect(canPlaceLocally(store, map, 'barracks', vein.col - 1, vein.row)).toBe(false);
    expect(canPlaceLocally(store, map, 'barracks', PLAYER_CASTLE.col, PLAYER_CASTLE.row)).toBe(false);
    expect(canPlaceLocally(store, map, 'barracks', MAP_LAYOUT.river.col, 10)).toBe(false);
    expect(canPlaceLocally(store, map, 'barracks', WORLD.cols - 1, 10)).toBe(false);
  });

  it('юнит на месте постройки мешает; проверка клиента согласна с сервером', () => {
    const { core, store, map } = setup();
    const at = field();
    const builder = spawnUnit(core.world, 'player', 'builder', at.col + 3, at.row);
    spawnUnit(core.world, 'player', 'infantry', at.col, at.row);
    core.world.gold.player = 500;
    sync(core, store);
    expect(canPlaceLocally(store, map, 'barracks', at.col, at.row)).toBe(false);
    expect(canPlaceLocally(store, map, 'barracks', at.col - 4, at.row)).toBe(true);
    // Разрешённое клиентом место сервер принимает: стройка появляется.
    submit(core, buildArgs('barracks', at.col - 4, at.row), [builder.id]);
    run(core, STEP);
    expect(core.world.buildings.some((b) => b.kind === 'barracks' && b.owner === 'player')).toBe(true);
  });

  it('призрак центрируется под курсором', () => {
    expect(placementOrigin('mine', center(10), center(20))).toEqual({ col: 10, row: 20 });
    // 2×2: курсор в середине четвёрки клеток (10..11, 20..21).
    expect(placementOrigin('barracks', 11 * TILE, 21 * TILE)).toEqual({ col: 10, row: 20 });
  });
});

describe('кодирование приказов', () => {
  it('найм, отмена и стройка разбираются сервером в те же команды', () => {
    const { core } = setup();
    const at = field();
    const builder = spawnUnit(core.world, 'player', 'builder', at.col, at.row);
    recomputeFog(core.world, core.seats[0].fog);
    const decode = (args: number[], ids: number[]) =>
      decodeCommand(core.world, core.seats[0].fog, core.seats[0].side, args[0], args[1], args[2], args[3], ids).command;
    for (const unitType of UNIT_ORDER) {
      expect(decode(recruitArgs(unitType, 0), [])).toMatchObject({ type: 'recruit', unitType });
    }
    expect(decode(cancelRecruitArgs(2, 0), [])).toMatchObject({ type: 'cancelRecruit', slotIndex: 2 });
    for (const kind of BUILD_ORDER) {
      expect(decode(buildArgs(kind, 20, 60), [builder.id])).toMatchObject({ type: 'build', buildingKind: kind, col: 20, row: 60 });
    }
    expect(buildArgs('barracks', 1, 2)[0]).toBe(OP.build);
  });

  it('в команде не больше допустимого числа id', () => {
    const ids: number[] = [];
    for (let i = 0; i < NET.maxIdsPerCommand + 25; i++) ids.push(i + 1);
    expect(clampIds(ids).length).toBe(NET.maxIdsPerCommand);
    expect(clampIds([1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('время партии — м:сс', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.9)).toBe('1:05');
    expect(formatTime(600)).toBe('10:00');
  });
});

describe('строки интерфейса', () => {
  function keysOf(strings: Strings): string[] {
    return Object.keys(strings).sort();
  }

  it('у русского и английского одинаковые наборы строк', () => {
    expect(keysOf(STRINGS.en)).toEqual(keysOf(STRINGS.ru));
    for (const key of keysOf(STRINGS.ru)) {
      const ru = (STRINGS.ru as unknown as Record<string, unknown>)[key];
      const en = (STRINGS.en as unknown as Record<string, unknown>)[key];
      expect(typeof en, key).toBe(typeof ru);
      if (typeof ru === 'string') {
        expect(ru.length, key).toBeGreaterThan(0);
        expect((en as string).length, key).toBeGreaterThan(0);
      }
    }
  });

  it('названия есть для всех юнитов и построек, справка — тех же разделов', () => {
    for (const locale of ['ru', 'en'] as const) {
      const strings = STRINGS[locale];
      expect(Object.keys(strings.unitNames).sort()).toEqual([...UNIT_ORDER].sort());
      expect(Object.keys(strings.buildingNames).sort()).toEqual(Object.keys(BUILDINGS).sort());
    }
    expect(STRINGS.en.help.length).toBe(STRINGS.ru.help.length);
    for (let i = 0; i < STRINGS.ru.help.length; i++) {
      expect(STRINGS.en.help[i].lines.length).toBe(STRINGS.ru.help[i].lines.length);
    }
  });

  it('числа в справке берутся из констант баланса', () => {
    for (const locale of ['ru', 'en'] as const) {
      const text = STRINGS[locale].help.map((section) => section.lines.join(' ')).join(' ');
      expect(text).toContain(`+${ECONOMY.veinIncomePerSec}`);
      expect(text).toContain(`${ECONOMY.armyLimit}`);
      expect(text).toContain(`(${UNITS.siege.cost})`);
      expect(text).toContain(`${BUILDINGS.mine.cost}`);
    }
  });
});

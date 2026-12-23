// Чистая часть Roblox-слоя (roblox/src/shared): протокол, репликация с фильтром тумана,
// проверка команд, ядро матча, состояние клиента. Roblox API здесь нет — тот же код
// компилируется в Luau (спека .claude/roblox-port.md §5, §9).

import { describe, expect, it } from 'vitest';
import { MAP_LAYOUT, SIMULATION, UNIT_ORDER, UNITS, WORLD } from '../src/game/constants';
import { createFogGrid, recomputeFog } from '../src/game/fog';
import { createMap } from '../src/game/map';
import type { PlayerId, UnitType } from '../src/game/types';
import { spawnUnit } from '../src/game/world';
import {
  cameraBack,
  cameraHeight,
  createCameraState,
  MAP_STUDS,
  panCamera,
  pxToStuds,
  VIEW,
  zoomCamera,
} from '../roblox/src/shared/cameraMath';
import {
  applySnapshotRows,
  applyState,
  buildFogSource,
  createClientStore,
  dropStaleUnits,
  interpolationAlpha,
} from '../roblox/src/shared/clientState';
import { allowCommand, createRateLimiter, decodeCommand } from '../roblox/src/shared/commands';
import { advanceMatch, createSoloMatch, snapshotDue, type MatchCore } from '../roblox/src/shared/matchCore';
import {
  BUILDING_KINDS,
  buildingKindCode,
  buildingKindOfCode,
  dequantizeAim,
  dequantizePos,
  flagsAttacking,
  flagsOwnerCode,
  flagsUnitTypeCode,
  flagsWorking,
  GONE,
  hpToByte,
  NET,
  OP,
  OUTCOME_CODE,
  ownerCode,
  ownerOfCode,
  packUnitFlags,
  progressToSteps,
  quantizeAim,
  quantizePos,
  unitTypeCode,
  unitTypeOfCode,
} from '../roblox/src/shared/protocol';
import { collectBuildingChanges, collectUnitRows, packetCount } from '../roblox/src/shared/replication';

const TILE = WORLD.tileSize;
const STEP = SIMULATION.stepSec;
const AI_CASTLE = MAP_LAYOUT.bases.ai.castle;
const PLAYER_CASTLE = MAP_LAYOUT.bases.player.castle;

/** Клетка в открытом поле рядом с базой стороны (за воротами). */
function fieldNear(owner: PlayerId): { col: number; row: number } {
  return owner === 'player'
    ? { col: PLAYER_CASTLE.col + 1, row: PLAYER_CASTLE.row - 5 }
    : { col: AI_CASTLE.col + 1, row: AI_CASTLE.row + 8 };
}

function unitIdsInRows(rows: number[]): number[] {
  const ids: number[] = [];
  for (let i = 0; i < rows.length; i += NET.unitRowSize) ids.push(rows[i]);
  return ids;
}

function upsertIds(upserts: number[]): number[] {
  const ids: number[] = [];
  for (let i = 0; i < upserts.length; i += NET.buildingRowSize) ids.push(upserts[i]);
  return ids;
}

function refreshFog(core: MatchCore): void {
  recomputeFog(core.world, core.seats[0].fog);
}

describe('протокол', () => {
  it('координаты квантуются с точностью 1/16 пикселя и помещаются в u16', () => {
    for (const value of [0, 0.03, 16.5, 1234.5678, WORLD.width]) {
      const q = quantizePos(value);
      expect(Number.isInteger(q)).toBe(true);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThanOrEqual(65535);
      expect(Math.abs(dequantizePos(q) - value)).toBeLessThanOrEqual(0.5 / NET.posScale + 1e-9);
    }
    expect(quantizePos(-5)).toBe(0);
    expect(quantizePos(1e9)).toBe(65535);
  });

  it('байт HP: 0 только у мёртвого, живой не меньше 1, полный — 255', () => {
    expect(hpToByte(0, 35)).toBe(0);
    expect(hpToByte(-3, 35)).toBe(0);
    expect(hpToByte(0.01, 900)).toBe(1);
    expect(hpToByte(35, 35)).toBe(255);
    expect(hpToByte(17.5, 35)).toBe(128);
  });

  it('флаги юнита кодируют тип, сторону, атаку и стройку без потерь', () => {
    const owners: PlayerId[] = ['player', 'ai'];
    for (const unitType of UNIT_ORDER) {
      for (const owner of owners) {
        for (const attacking of [false, true]) {
          for (const working of [false, true]) {
            const flags = packUnitFlags(unitType, owner, attacking, working);
            expect(flags).toBeLessThanOrEqual(255);
            expect(unitTypeOfCode(flagsUnitTypeCode(flags))).toBe(unitType);
            expect(ownerOfCode(flagsOwnerCode(flags))).toBe(owner);
            expect(flagsAttacking(flags)).toBe(attacking);
            expect(flagsWorking(flags)).toBe(working);
          }
        }
      }
    }
  });

  it('смещение цели атаки помещается в байт со знаком и покрывает любую дальность', () => {
    let longest = 0;
    for (const unitType of UNIT_ORDER) longest = Math.max(longest, UNITS[unitType].attackRangeTiles);
    // Цель-постройка задаётся центром: к дальности добавляется половина замка.
    const reachPx = (longest + 3) * TILE;
    expect(Math.abs(dequantizeAim(quantizeAim(reachPx)) - reachPx)).toBeLessThanOrEqual(NET.aimScale / 2);
    expect(quantizeAim(-reachPx)).toBe(-quantizeAim(reachPx));
    expect(quantizeAim(1e6)).toBe(127);
    expect(quantizeAim(-1e6)).toBe(-127);
  });

  it('коды типов и построек обратимы, чужие коды отвергаются', () => {
    for (const unitType of UNIT_ORDER) expect(unitTypeOfCode(unitTypeCode(unitType))).toBe(unitType);
    for (const kind of BUILDING_KINDS) expect(buildingKindOfCode(buildingKindCode(kind))).toBe(kind);
    expect(unitTypeOfCode(-1)).toBeUndefined();
    expect(unitTypeOfCode(UNIT_ORDER.length)).toBeUndefined();
    expect(unitTypeOfCode(1.5)).toBeUndefined();
    expect(buildingKindOfCode(99)).toBeUndefined();
    expect(ownerOfCode(ownerCode('ai'))).toBe('ai');
  });

  it('прогресс стройки — шагами по 5 %; у базовых построек его нет', () => {
    expect(progressToSteps('barracks', undefined)).toBe(0);
    expect(progressToSteps('barracks', 6)).toBe(10);
    expect(progressToSteps('barracks', 1000)).toBe(20);
    expect(progressToSteps('castle', 5)).toBe(0);
  });

  it('пакет снапшота не превышает лимит UnreliableRemoteEvent в 1000 байт', () => {
    // 8 байт заголовка, 12 на юнита, 8 на стреляющую башню (спека §5.3).
    expect(8 + NET.unitsPerPacket * 12 + NET.maxTowerShots * 8).toBeLessThanOrEqual(1000);
    expect(packetCount([])).toBe(1);
    expect(packetCount(new Array(NET.unitRowSize * NET.unitsPerPacket).fill(0))).toBe(1);
    expect(packetCount(new Array(NET.unitRowSize * (NET.unitsPerPacket + 1)).fill(0))).toBe(2);
    expect(packetCount(new Array(NET.unitRowSize * 120).fill(0))).toBe(2);
    expect(NET.unitsPerPacket * 2).toBeGreaterThanOrEqual(120);
  });
});

describe('репликация юнитов с фильтром тумана', () => {
  it('свои юниты уходят всегда, чужие — только из видимых клеток', () => {
    const core = createSoloMatch();
    const near = fieldNear('player');
    const own = spawnUnit(core.world, 'player', 'infantry', near.col, near.row);
    const seen = spawnUnit(core.world, 'ai', 'archer', near.col + 2, near.row);
    const far = fieldNear('ai');
    const hidden = spawnUnit(core.world, 'ai', 'cavalry', far.col, far.row);
    refreshFog(core);

    const { rows, gone } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    const ids = unitIdsInRows(rows);
    expect(ids).toContain(own.id);
    expect(ids).toContain(seen.id);
    expect(ids).not.toContain(hidden.id);
    expect(gone).toEqual([]);
    expect(rows.length % NET.unitRowSize).toBe(0);
  });

  it('строка юнита несёт позицию, HP и флаги', () => {
    const core = createSoloMatch();
    const near = fieldNear('player');
    const unit = spawnUnit(core.world, 'player', 'cavalry', near.col, near.row);
    unit.hp = unit.maxHp / 2;
    unit.attackFlashTtl = 0.1;
    refreshFog(core);

    const { rows } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    const at = rows.indexOf(unit.id);
    expect(at % NET.unitRowSize).toBe(0);
    expect(dequantizePos(rows[at + 1])).toBeCloseTo(unit.x, 1);
    expect(dequantizePos(rows[at + 2])).toBeCloseTo(unit.y, 1);
    expect(rows[at + 3]).toBe(128);
    expect(unitTypeOfCode(flagsUnitTypeCode(rows[at + 4]))).toBe('cavalry');
    expect(flagsAttacking(rows[at + 4])).toBe(true);
  });

  it('у атакующего строка несёт смещение до цели, у остальных — нули', () => {
    const core = createSoloMatch();
    const near = fieldNear('player');
    const archer = spawnUnit(core.world, 'player', 'archer', near.col, near.row);
    const idle = spawnUnit(core.world, 'player', 'infantry', near.col + 1, near.row + 1);
    archer.attackFlashTtl = 0.1;
    archer.attackFlashX = archer.x + 96;
    archer.attackFlashY = archer.y - 40;
    // Старая цель у того, кто уже не бьёт, клиенту не уходит.
    idle.attackFlashX = 5;
    idle.attackFlashY = 5;
    refreshFog(core);

    const { rows } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    const at = rows.indexOf(archer.id);
    expect(dequantizeAim(rows[at + 5])).toBe(96);
    expect(dequantizeAim(rows[at + 6])).toBe(-40);
    const other = rows.indexOf(idle.id);
    expect(rows[other + 5]).toBe(0);
    expect(rows[other + 6]).toBe(0);
  });

  it('флаг стройки — только у строителя, который стоит у своей стройки', () => {
    const core = createSoloMatch();
    const near = fieldNear('player');
    const builder = spawnUnit(core.world, 'player', 'builder', near.col, near.row);
    refreshFog(core);
    const flagsOf = (): number => {
      const { rows } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
      return rows[rows.indexOf(builder.id) + 4];
    };
    expect(flagsWorking(flagsOf())).toBe(false);
    builder.buildTargetId = 12345;
    builder.destination = { col: near.col + 3, row: near.row };
    expect(flagsWorking(flagsOf())).toBe(false);
    builder.destination = undefined;
    expect(flagsWorking(flagsOf())).toBe(true);
  });

  it('выстрел своей башни уходит всегда, чужой — только из видимых клеток', () => {
    const core = createSoloMatch();
    const ownTower = core.world.buildings.find((b) => b.owner === 'player' && b.kind === 'tower');
    const enemyTower = core.world.buildings.find((b) => b.owner === 'ai' && b.kind === 'tower');
    if (!ownTower || !enemyTower) throw new Error('нет башен');
    for (const tower of [ownTower, enemyTower]) {
      tower.shotTtl = 0.2;
      tower.shotX = 400;
      tower.shotY = 300;
    }
    refreshFog(core);

    const { towers } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    expect(towers).toEqual([ownTower.id, quantizePos(400), quantizePos(300)]);

    ownTower.shotTtl = 0;
    expect(collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view).towers).toEqual([]);
  });

  it('пропавший юнит попадает в gone с причиной: ушёл в туман или погиб', () => {
    const core = createSoloMatch();
    const near = fieldNear('player');
    spawnUnit(core.world, 'player', 'infantry', near.col, near.row);
    const leaving = spawnUnit(core.world, 'ai', 'archer', near.col + 2, near.row);
    const dying = spawnUnit(core.world, 'ai', 'archer', near.col - 2, near.row);
    refreshFog(core);
    collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);

    const far = fieldNear('ai');
    leaving.x = (far.col + 0.5) * TILE;
    leaving.y = (far.row + 0.5) * TILE;
    core.world.units.splice(core.world.units.indexOf(dying), 1);
    refreshFog(core);

    const { rows, gone } = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    expect(unitIdsInRows(rows)).not.toContain(leaving.id);
    const reasons = new Map<number, number>();
    for (let i = 0; i < gone.length; i += 2) reasons.set(gone[i], gone[i + 1]);
    expect(reasons.get(leaving.id)).toBe(GONE.hidden);
    expect(reasons.get(dying.id)).toBe(GONE.dead);
    expect(reasons.size).toBe(2);

    // Второй раз о тех же юнитах не сообщается.
    expect(collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view).gone).toEqual([]);
  });
});

describe('репликация построек', () => {
  it('сначала клиент получает только свои постройки, затем — только изменения', () => {
    const core = createSoloMatch();
    const first = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    const ownIds = core.world.buildings.filter((b) => b.owner === 'player').map((b) => b.id);
    expect(upsertIds(first.upserts).sort((a, b) => a - b)).toEqual(ownIds.sort((a, b) => a - b));
    expect(first.removes).toEqual([]);

    const second = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    expect(second.upserts).toEqual([]);
    expect(second.removes).toEqual([]);

    const wall = core.world.buildings.find((b) => b.owner === 'player' && b.kind === 'wall');
    if (!wall) throw new Error('нет стены игрока');
    wall.hp -= 30;
    const third = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    expect(upsertIds(third.upserts)).toEqual([wall.id]);
    expect(third.upserts[5]).toBe(hpToByte(wall.hp, wall.maxHp));
  });

  it('чужая постройка в тумане остаётся в последнем виденном состоянии', () => {
    const core = createSoloMatch();
    collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    const enemyWall = core.world.buildings.find((b) => b.owner === 'ai' && b.kind === 'wall');
    const enemyCastle = core.world.buildings.find((b) => b.owner === 'ai' && b.kind === 'castle');
    if (!enemyWall || !enemyCastle) throw new Error('нет базы ИИ');

    // Разведчик у базы ИИ: постройки видны и уходят клиенту.
    const spot = fieldNear('ai');
    const scout = spawnUnit(core.world, 'player', 'cavalry', spot.col, spot.row);
    refreshFog(core);
    const seen = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    expect(seen.upserts.length).toBeGreaterThan(0);
    const seenIds = upsertIds(seen.upserts);
    for (const id of seenIds) {
      expect(core.world.buildings.find((b) => b.id === id)?.owner).toBe('ai');
    }

    // Разведчик ушёл домой: урон и снос в тумане клиенту не сообщаются.
    const visibleWall = core.world.buildings.find((b) => b.owner === 'ai' && seenIds.includes(b.id) && b.kind !== 'castle');
    if (!visibleWall) throw new Error('разведчик не увидел ни одной постройки ИИ');
    const home = fieldNear('player');
    scout.x = (home.col + 0.5) * TILE;
    scout.y = (home.row + 0.5) * TILE;
    refreshFog(core);
    visibleWall.hp -= 40;
    expect(collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view).upserts).toEqual([]);
    core.world.buildings.splice(core.world.buildings.indexOf(visibleWall), 1);
    const whileHidden = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    expect(whileHidden.removes).toEqual([]);
    expect(core.seats[0].view.buildings.has(visibleWall.id)).toBe(true);

    // Вернулся — узнал, что постройки больше нет.
    scout.x = (spot.col + 0.5) * TILE;
    scout.y = (spot.row + 0.5) * TILE;
    refreshFog(core);
    const back = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    expect(back.removes).toEqual([visibleWall.id]);
    expect(core.seats[0].view.buildings.has(visibleWall.id)).toBe(false);
  });

  it('о сносе своей постройки клиент узнаёт сразу', () => {
    const core = createSoloMatch();
    collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    const tower = core.world.buildings.find((b) => b.owner === 'player' && b.kind === 'tower');
    if (!tower) throw new Error('нет башни игрока');
    core.world.buildings.splice(core.world.buildings.indexOf(tower), 1);
    expect(collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view).removes).toEqual([tower.id]);
  });
});

describe('приём команд', () => {
  function setup() {
    const core = createSoloMatch();
    const near = fieldNear('player');
    const a = spawnUnit(core.world, 'player', 'infantry', near.col, near.row);
    const b = spawnUnit(core.world, 'player', 'builder', near.col + 1, near.row);
    const enemyNear = spawnUnit(core.world, 'ai', 'infantry', near.col + 3, near.row);
    const far = fieldNear('ai');
    const enemyFar = spawnUnit(core.world, 'ai', 'infantry', far.col, far.row);
    refreshFog(core);
    const decode = (op: number, x: number, y: number, z: number, ids: number[]) =>
      decodeCommand(core.world, core.seats[0].fog, core.seats[0].side, op, x, y, z, ids);
    return { core, a, b, enemyNear, enemyFar, decode };
  }

  it('приказ движения принимается со стороной сервера и только своими живыми юнитами', () => {
    const { a, b, decode } = setup();
    const result = decode(OP.move, 20, 30, 0, [a.id, b.id, 999999]);
    expect(result.reason).toBeUndefined();
    expect(result.command).toEqual({ type: 'move', player: 'player', unitIds: [a.id, b.id], col: 20, row: 30 });
    expect(decode(OP.attackMove, 20, 30, 0, [a.id]).command?.type).toBe('attackMove');
    expect(decode(OP.stop, 0, 0, 0, [a.id]).command).toEqual({ type: 'stop', player: 'player', unitIds: [a.id] });
  });

  it('чужой юнит в списке — отказ всей команде', () => {
    const { a, enemyNear, decode } = setup();
    const result = decode(OP.move, 20, 30, 0, [a.id, enemyNear.id]);
    expect(result.command).toBeUndefined();
    expect(result.reason).toBeDefined();
  });

  it('точка вне карты, нецелые поля, лишние id и неизвестная операция отклоняются', () => {
    const { a, decode } = setup();
    expect(decode(OP.move, WORLD.cols, 3, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.move, -1, 3, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.move, 2.5, 3, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.move, Number.NaN, 3, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.move, 2, Number.POSITIVE_INFINITY, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.move, 2, 3, 0, [a.id + 0.5]).command).toBeUndefined();
    expect(decode(OP.move, 2, 3, 0, new Array(NET.maxIdsPerCommand + 1).fill(a.id)).command).toBeUndefined();
    expect(decode(77, 0, 0, 0, []).command).toBeUndefined();
  });

  it('атаковать можно только видимого врага', () => {
    const { a, b, enemyNear, enemyFar, decode } = setup();
    expect(decode(OP.attackTarget, enemyNear.id, 0, 0, [a.id]).command).toEqual({
      type: 'attackTarget',
      player: 'player',
      unitIds: [a.id],
      targetId: enemyNear.id,
    });
    expect(decode(OP.attackTarget, enemyFar.id, 0, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.attackTarget, b.id, 0, 0, [a.id]).command).toBeUndefined();
    expect(decode(OP.attackTarget, 424242, 0, 0, [a.id]).command).toBeUndefined();
  });

  it('найм: тип по коду, здание — только своё', () => {
    const { core, decode } = setup();
    expect(decode(OP.recruit, unitTypeCode('archer'), 0, 0, []).command).toEqual({
      type: 'recruit',
      player: 'player',
      unitType: 'archer',
      buildingId: undefined,
    });
    expect(decode(OP.recruit, 42, 0, 0, []).command).toBeUndefined();
    const enemyCastle = core.world.buildings.find((b) => b.owner === 'ai' && b.kind === 'castle');
    const ownCastle = core.world.buildings.find((b) => b.owner === 'player' && b.kind === 'castle');
    if (!enemyCastle || !ownCastle) throw new Error('нет замков');
    expect(decode(OP.recruit, 0, enemyCastle.id, 0, []).command).toBeUndefined();
    expect(decode(OP.recruit, 0, ownCastle.id, 0, []).command).toMatchObject({ buildingId: ownCastle.id });
    expect(decode(OP.cancelRecruit, 1, 0, 0, []).command).toEqual({
      type: 'cancelRecruit',
      player: 'player',
      slotIndex: 1,
      buildingId: undefined,
    });
    expect(decode(OP.cancelRecruit, -1, 0, 0, []).command).toBeUndefined();
    expect(decode(OP.demolish, enemyCastle.id, 0, 0, []).command).toBeUndefined();
    expect(decode(OP.demolish, ownCastle.id, 0, 0, []).command).toEqual({
      type: 'demolish',
      player: 'player',
      buildingId: ownCastle.id,
    });
  });

  it('стройка и сдача', () => {
    const { b, decode } = setup();
    expect(decode(OP.build, 3, 20, 60, [b.id]).command).toEqual({
      type: 'build',
      player: 'player',
      builderIds: [b.id],
      buildingKind: 'mine',
      col: 20,
      row: 60,
    });
    expect(decode(OP.build, 4, 20, 60, [b.id]).command).toBeUndefined();
    expect(decode(OP.build, 0, 20, WORLD.rows, [b.id]).command).toBeUndefined();
    expect(decode(OP.resumeBuild, 424242, 0, 0, [b.id]).command).toBeUndefined();
    expect(decode(OP.surrender, 0, 0, 0, []).command).toEqual({ type: 'surrender', player: 'player' });
  });

  it('ограничение частоты: 30 команд в секунду, затем отказ до следующего окна', () => {
    const limiter = createRateLimiter();
    let allowed = 0;
    for (let i = 0; i < 100; i++) if (allowCommand(limiter, 10 + i * 0.005)) allowed++;
    expect(allowed).toBe(NET.commandsPerSec);
    expect(allowCommand(limiter, 11.1)).toBe(true);
  });
});

describe('ядро матча', () => {
  it('шаг фиксированный; остаток времени копится', () => {
    const core = createSoloMatch();
    expect(advanceMatch(core, STEP * 2.5)).toBe(2);
    expect(core.world.timeSec).toBeCloseTo(STEP * 2, 9);
    expect(advanceMatch(core, STEP * 0.6)).toBe(1);
    expect(core.droppedSec).toBe(0);
  });

  it('отставание больше 4 шагов за кадр сбрасывается и учитывается', () => {
    const core = createSoloMatch();
    expect(advanceMatch(core, 1)).toBe(NET.maxStepsPerFrame);
    expect(core.droppedSec).toBeGreaterThan(0.8);
    expect(core.accumulatorSec).toBe(0);
  });

  it('снапшот — 10 раз в секунду, seq растёт', () => {
    const core = createSoloMatch();
    let sent = 0;
    for (let i = 0; i < 300; i++) if (snapshotDue(core, 1 / 60)) sent++;
    expect(sent).toBeGreaterThanOrEqual(49);
    expect(sent).toBeLessThanOrEqual(50);
    expect(core.seq).toBe(sent);
  });

  it('команда клиента доходит до мира: заказ в замке даёт юнита', () => {
    const core = createSoloMatch();
    const decoded = decodeCommand(core.world, core.seats[0].fog, core.seats[0].side, OP.recruit, unitTypeCode('infantry'), 0, 0, []);
    if (!decoded.command) throw new Error(decoded.reason);
    core.pending.push(decoded.command);
    const goldBefore = core.world.gold.player;
    advanceMatch(core, STEP);
    expect(core.pending).toEqual([]);
    expect(core.world.gold.player).toBeLessThan(goldBefore);
    for (let i = 0; i < 30 * (UNITS.infantry.buildTimeSec + 1); i++) advanceMatch(core, STEP);
    expect(core.world.units.some((u) => u.owner === 'player' && u.type === 'infantry')).toBe(true);
  });
});

describe('состояние клиента', () => {
  function row(id: number, x: number, y: number, unitType: UnitType = 'infantry', owner: PlayerId = 'player'): number[] {
    return [id, quantizePos(x), quantizePos(y), 255, packUnitFlags(unitType, owner, false, false), 0, 0];
  }

  it('юнит создаётся из снапшота и плавно доводится до новой позиции', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(7, 100, 200), 5);
    const unit = store.units.get(7);
    if (!unit) throw new Error('юнит не создан');
    expect(unit.type).toBe('infantry');
    expect(unit.owner).toBe('player');
    expect(unit.maxHp).toBe(UNITS.infantry.hp);
    expect(interpolationAlpha(unit, 5)).toBe(0);

    applySnapshotRows(store, 2, row(7, 110, 200), 5.1);
    expect(unit.fromX).toBeCloseTo(100, 5);
    expect(unit.x).toBeCloseTo(110, 5);
    expect(interpolationAlpha(unit, 5.1 + NET.interpolationSec / 2)).toBeCloseTo(0.5, 5);

    // Новый снапшот посреди интерполяции: продолжаем с нарисованной точки, без скачка.
    applySnapshotRows(store, 3, row(7, 120, 200), 5.1 + NET.interpolationSec / 2);
    expect(unit.fromX).toBeCloseTo(105, 5);
    expect(interpolationAlpha(unit, 99)).toBe(1);
  });

  it('пакет со старым seq не откатывает юнита', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 5, row(7, 100, 200), 1);
    applySnapshotRows(store, 4, row(7, 50, 50), 1.05);
    expect(store.units.get(7)?.x).toBeCloseTo(100, 5);
  });

  it('запоздавший пакет не воскрешает исчезнувшего юнита, а новый — возвращает', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 5, row(9, 100, 200, 'archer', 'ai'), 1);
    applyState(store, 6, [], [], [9, GONE.hidden], 60, 2, OUTCOME_CODE.playing);
    expect(store.units.has(9)).toBe(false);
    applySnapshotRows(store, 5, row(9, 100, 200, 'archer', 'ai'), 1.2);
    applySnapshotRows(store, 6, row(9, 100, 200, 'archer', 'ai'), 1.2);
    expect(store.units.has(9)).toBe(false);
    applySnapshotRows(store, 7, row(9, 130, 200, 'archer', 'ai'), 1.3);
    expect(store.units.get(9)?.owner).toBe('ai');
  });

  it('сообщение об исчезновении, опоздавшее к новому снапшоту, юнита не убирает', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 5, row(9, 100, 200, 'archer', 'ai'), 1);
    // Юнит скрылся в снапшоте 6 и снова виден в 7; ненадёжный пакет 7 обогнал надёжное сообщение 6.
    applySnapshotRows(store, 7, row(9, 130, 200, 'archer', 'ai'), 1.2);
    applyState(store, 6, [], [], [9, GONE.hidden], 60, 2, OUTCOME_CODE.playing);
    expect(store.units.get(9)?.x).toBeCloseTo(130, 5);
  });

  it('давно не обновлявшийся юнит убирается', () => {
    const store = createClientStore('player');
    applySnapshotRows(store, 1, row(7, 100, 200), 1);
    expect(dropStaleUnits(store, 1 + NET.staleUnitSec / 2)).toBe(0);
    expect(dropStaleUnits(store, 1 + NET.staleUnitSec + 0.1)).toBe(1);
    expect(store.units.size).toBe(0);
  });

  it('постройки, золото и исход приходят надёжным сообщением', () => {
    const store = createClientStore('player');
    const upserts = [40, ownerCode('ai'), buildingKindCode('barracks'), 100, 20, 128, 0, 10];
    applyState(store, 1, upserts, [], [], 75, 2.5, OUTCOME_CODE.playing);
    const building = store.buildings.get(40);
    expect(building).toMatchObject({ owner: 'ai', kind: 'barracks', col: 100, row: 20, cols: 2, rows: 2, complete: false });
    expect(building?.progress).toBeCloseTo(0.5, 5);
    expect(store.gold).toBe(75);
    expect(store.incomePerSec).toBe(2.5);
    expect(store.changedBuildings).toEqual([40]);

    applyState(store, 2, [], [40, 41], [], 80, 2.5, OUTCOME_CODE.victory);
    expect(store.buildings.size).toBe(0);
    expect(store.removedBuildings).toEqual([40]);
    expect(store.outcome).toBe(OUTCOME_CODE.victory);
  });
});

describe('сервер → клиент целиком', () => {
  /** Одна отправка: то же, что делает серверный скрипт, но без упаковки в buffer. */
  function replicate(core: MatchCore, store: ReturnType<typeof createClientStore>, nowSec: number): number {
    const units = collectUnitRows(core.world, core.seats[0].fog, core.seats[0].view);
    const changes = collectBuildingChanges(core.world, core.seats[0].fog, core.seats[0].view);
    for (let i = 0; i < units.rows.length; i += NET.unitRowSize) {
      expect(units.rows[i]).toBeLessThan(2 ** 32);
      expect(units.rows[i + 1]).toBeLessThanOrEqual(65535);
      expect(units.rows[i + 2]).toBeLessThanOrEqual(65535);
      expect(units.rows[i + 3]).toBeGreaterThanOrEqual(1);
      expect(units.rows[i + 3]).toBeLessThanOrEqual(255);
      expect(units.rows[i + 4]).toBeLessThanOrEqual(255);
    }
    applySnapshotRows(store, core.seq, units.rows, nowSec);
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
    return units.rows.length / NET.unitRowSize;
  }

  it('туман клиента по реплицированному состоянию совпадает с туманом сервера', () => {
    const core = createSoloMatch();
    const store = createClientStore(core.seats[0].side);
    const near = fieldNear('player');
    spawnUnit(core.world, 'player', 'archer', near.col, near.row - 6);
    refreshFog(core);
    core.seq = 1;
    replicate(core, store, 0);

    const map = createMap();
    const clientFog = createFogGrid(map, core.seats[0].side);
    recomputeFog(buildFogSource(store, map), clientFog);
    expect(clientFog.visible).toEqual(core.seats[0].fog.visible);
  });

  it('две минуты соло-матча: клиент знает ровно то, что вправе видеть', () => {
    const core = createSoloMatch();
    const store = createClientStore(core.seats[0].side);
    const recruit = decodeCommand(core.world, core.seats[0].fog, core.seats[0].side, OP.recruit, unitTypeCode('infantry'), 0, 0, []);
    let nowSec = 0;
    let maxUnits = 0;
    for (let frame = 0; frame < 30 * 120; frame++) {
      if (frame % 150 === 0 && recruit.command) core.pending.push(recruit.command);
      advanceMatch(core, STEP);
      nowSec += STEP;
      if (snapshotDue(core, STEP)) maxUnits = Math.max(maxUnits, replicate(core, store, nowSec));
    }
    expect(core.droppedSec).toBe(0);
    expect(maxUnits).toBeGreaterThan(0);

    const serverOwn = core.world.units.filter((u) => u.owner === 'player').map((u) => u.id).sort((a, b) => a - b);
    const clientOwn = [...store.units.values()].filter((u) => u.owner === 'player').map((u) => u.id).sort((a, b) => a - b);
    expect(clientOwn).toEqual(serverOwn);

    // Чужой юнит у клиента есть, только если сервер считает его клетку видимой.
    for (const unit of store.units.values()) {
      if (unit.owner === 'player') continue;
      const serverUnit = core.world.units.find((u) => u.id === unit.id);
      expect(serverUnit).toBeDefined();
      if (!serverUnit) continue;
      const idx = Math.floor(serverUnit.y / TILE) * WORLD.cols + Math.floor(serverUnit.x / TILE);
      expect(core.seats[0].fog.visible[idx]).toBe(1);
    }

    // Свои постройки клиент знает все и в актуальном состоянии.
    for (const building of core.world.buildings) {
      if (building.owner !== 'player') continue;
      const known = store.buildings.get(building.id);
      expect(known).toBeDefined();
      expect(known?.kind).toBe(building.kind);
      expect(known?.complete).toBe(building.complete !== false);
    }
    // Чужие — только на разведанных клетках.
    for (const building of store.buildings.values()) {
      if (building.owner === 'player') continue;
      let explored = false;
      for (let r = building.row; r < building.row + building.rows; r++) {
        for (let c = building.col; c < building.col + building.cols; c++) {
          if (core.seats[0].fog.explored[r * WORLD.cols + c] === 1) explored = true;
        }
      }
      expect(explored).toBe(true);
    }
  });
});

describe('камера', () => {
  it('карта 120×80 клеток = 480×320 стадов', () => {
    expect(MAP_STUDS.width).toBe(480);
    expect(MAP_STUDS.depth).toBe(320);
    expect(pxToStuds(TILE)).toBe(VIEW.studsPerTile);
    expect(pxToStuds(WORLD.width)).toBe(MAP_STUDS.width);
  });

  it('фокус не выходит за карту, зум — за пределы', () => {
    const state = createCameraState(50, 60);
    expect(state.focusX).toBe(50);
    panCamera(state, -1000, 5000);
    expect(state.focusX).toBe(0);
    expect(state.focusZ).toBe(MAP_STUDS.depth);
    for (let i = 0; i < 100; i++) zoomCamera(state, 1);
    expect(state.distance).toBe(VIEW.minDistance);
    for (let i = 0; i < 100; i++) zoomCamera(state, -1);
    expect(state.distance).toBe(VIEW.maxDistance);
  });

  it('наклон 55°: синус и косинус согласованы, камера выше и «ближе к зрителю» фокуса', () => {
    expect(VIEW.tiltSin).toBeCloseTo(Math.sin((55 * Math.PI) / 180), 3);
    expect(VIEW.tiltCos).toBeCloseTo(Math.cos((55 * Math.PI) / 180), 3);
    const state = createCameraState(0, 0);
    expect(cameraHeight(state)).toBeCloseTo(VIEW.startDistance * VIEW.tiltSin, 9);
    expect(cameraBack(state)).toBeGreaterThan(0);
  });
});

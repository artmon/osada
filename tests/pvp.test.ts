// Правила партии двух людей (siege-rts.md §8, roblox-port.md §4.2–4.3): победитель по сторонам,
// ничья, лимит времени, статистика и тревога для каждой стороны, симметрия карты.

import { describe, expect, it } from 'vitest';
import { MAP_LAYOUT, PVP, SIMULATION, UNITS, WORLD } from '../src/game/constants';
import { updateCombat } from '../src/game/combat';
import { createMap, terrainAt } from '../src/game/map';
import { queueRecruit, updateProduction } from '../src/game/production';
import { checkTimeLimit, otherPlayer, outcomeFor, setWinner, surrender } from '../src/game/simulation';
import type { Building, PlayerId } from '../src/game/types';
import { applyCommand, createWorld, spawnUnit, updateWorld, type World } from '../src/game/world';
import {
  advanceMatch,
  createPvpMatch,
  createSoloMatch,
  seatOf,
  setSidePresent,
  type MatchCore,
} from '../roblox/src/shared/matchCore';
import { createClientStore } from '../roblox/src/shared/clientState';
import { decodeCommand } from '../roblox/src/shared/commands';
import { clockSec, clockWarning } from '../roblox/src/shared/hudModel';
import { OP, OUTCOME_CODE, outcomeCodeOf, unitTypeCode } from '../roblox/src/shared/protocol';
import { collectHud, collectUnitRows } from '../roblox/src/shared/replication';
import { NET } from '../roblox/src/shared/protocol';

const STEP = SIMULATION.stepSec;

function castleOf(world: World, owner: PlayerId): Building {
  const castle = world.buildings.find((b) => b.owner === owner && b.kind === 'castle');
  if (!castle) throw new Error('нет замка');
  return castle;
}

describe('победитель по сторонам', () => {
  it('исход от лица стороны выводится из победителя', () => {
    expect(outcomeFor(undefined, 'player')).toBe('playing');
    expect(outcomeFor('player', 'player')).toBe('victory');
    expect(outcomeFor('player', 'ai')).toBe('defeat');
    expect(outcomeFor('ai', 'ai')).toBe('victory');
    expect(outcomeFor('draw', 'player')).toBe('draw');
    expect(outcomeFor('draw', 'ai')).toBe('draw');
    expect(otherPlayer('player')).toBe('ai');
    expect(otherPlayer('ai')).toBe('player');
  });

  it('сдача отдаёт победу другой стороне, событие несёт победителя', () => {
    const world = createWorld(createMap());
    surrender(world, 'ai');
    expect(world.winner).toBe('player');
    expect(world.outcome).toBe('victory');
    expect(world.events).toContainEqual({ type: 'outcome', outcome: 'victory', winner: 'player' });

    const second = createWorld(createMap());
    applyCommand(second, { type: 'surrender', player: 'player' });
    expect(second.winner).toBe('ai');
    expect(second.outcome).toBe('defeat');
  });

  it('первый исход окончателен', () => {
    const world = createWorld(createMap());
    setWinner(world, 'draw');
    setWinner(world, 'player');
    expect(world.winner).toBe('draw');
    expect(world.outcome).toBe('draw');
  });

  it('падение замка: побеждает сторона, чей замок устоял', () => {
    const world = createWorld(createMap());
    castleOf(world, 'player').hp = 0;
    updateCombat(world, STEP);
    expect(world.winner).toBe('ai');
  });

  it('оба замка пали в один шаг — ничья, а не победа по порядку в списке', () => {
    const world = createWorld(createMap());
    castleOf(world, 'player').hp = 0;
    castleOf(world, 'ai').hp = 0;
    updateCombat(world, STEP);
    expect(world.winner).toBe('draw');
    expect(world.outcome).toBe('draw');
    expect(world.buildings.some((b) => b.kind === 'castle')).toBe(false);
  });
});

describe('лимит времени', () => {
  it('без лимита партия не кончается по времени', () => {
    const world = createWorld(createMap());
    world.timeSec = PVP.matchLimitSec * 2;
    checkTimeLimit(world);
    expect(world.limitSec).toBeUndefined();
    expect(world.outcome).toBe('playing');
  });

  it('по истечении лимита побеждает сторона с большим HP замка', () => {
    const world = createWorld(createMap(), 1);
    castleOf(world, 'player').hp -= 5;
    world.timeSec = 1 - STEP / 2;
    updateWorld(world, STEP);
    expect(world.winner).toBe('ai');
    expect(world.outcomeAtSec).toBeCloseTo(1 + STEP / 2);

    const other = createWorld(createMap(), 1);
    castleOf(other, 'ai').hp -= 5;
    other.timeSec = 1;
    checkTimeLimit(other);
    expect(other.winner).toBe('player');
  });

  it('равные замки — ничья; до лимита партия идёт', () => {
    const world = createWorld(createMap(), 10);
    world.timeSec = 9.9;
    checkTimeLimit(world);
    expect(world.outcome).toBe('playing');
    world.timeSec = 10;
    checkTimeLimit(world);
    expect(world.winner).toBe('draw');
    expect(world.outcome).toBe('draw');
    // После исхода симуляция стоит.
    const before = world.timeSec;
    updateWorld(world, STEP);
    expect(world.timeSec).toBe(before);
  });
});

describe('статистика и тревога по сторонам', () => {
  it('найм, траты и потери считаются для каждой стороны отдельно', () => {
    const world = createWorld(createMap());
    world.gold.ai = 1000;
    queueRecruit(world, 'ai', 'archer');
    queueRecruit(world, 'player', 'infantry');
    expect(world.stats.ai.goldSpent).toBe(UNITS.archer.cost);
    expect(world.stats.player.goldSpent).toBe(UNITS.infantry.cost);

    const ticks = Math.round(UNITS.archer.buildTimeSec / STEP) + 1;
    for (let i = 0; i < ticks; i++) updateProduction(world, STEP);
    expect(world.stats.ai.produced).toBe(1);
    expect(world.stats.player.produced).toBe(1);

    const victim = world.units.find((u) => u.owner === 'ai');
    if (!victim) throw new Error('нет юнита');
    victim.hp = 0;
    updateCombat(world, STEP);
    expect(world.stats.ai.lost).toBe(1);
    expect(world.stats.player.lost).toBe(0);
  });

  it('тревога приходит той стороне, у чьего замка враг', () => {
    const world = createWorld(createMap());
    const castle = castleOf(world, 'ai');
    spawnUnit(world, 'player', 'builder', castle.col + 1, castle.row + castle.rows + 3);
    updateWorld(world, STEP);
    const alerts = world.events.filter((event) => event.type === 'alert');
    expect(alerts).toEqual([{ type: 'alert', owner: 'ai' }]);
  });
});

describe('карта честна для обеих сторон', () => {
  it('местность симметрична поворотом на 180°', () => {
    const map = createMap();
    for (let row = 0; row < WORLD.rows; row++) {
      for (let col = 0; col < WORLD.cols; col++) {
        expect(terrainAt(map, col, row)).toBe(terrainAt(map, WORLD.cols - 1 - col, WORLD.rows - 1 - row));
      }
    }
  });

  it('жилы и базы переходят друг в друга при повороте', () => {
    const veins = MAP_LAYOUT.veins.map((v) => `${v.col},${v.row}`);
    for (const vein of MAP_LAYOUT.veins) {
      expect(veins).toContain(`${WORLD.cols - 1 - vein.col},${WORLD.rows - 1 - vein.row}`);
    }
    const mirror = (r: { col: number; row: number; cols: number; rows: number }) => ({
      col: WORLD.cols - r.col - r.cols,
      row: WORLD.rows - r.row - r.rows,
      cols: r.cols,
      rows: r.rows,
    });
    const { player, ai } = MAP_LAYOUT.bases;
    expect(mirror(player.outer)).toEqual(ai.outer);
    expect(mirror(player.castle)).toEqual(ai.castle);
    expect(mirror(player.gate)).toEqual(ai.gate);
    const aiTowers = ai.towers.map((t) => `${t.col},${t.row}`);
    for (const tower of player.towers) {
      expect(aiTowers).toContain(`${WORLD.cols - 1 - tower.col},${WORLD.rows - 1 - tower.row}`);
    }
  });

  it('стартовые условия сторон одинаковы', () => {
    const world = createWorld(createMap());
    expect(world.gold.player).toBe(world.gold.ai);
    expect(world.incomePerSec.player).toBe(world.incomePerSec.ai);
    expect(castleOf(world, 'player').hp).toBe(castleOf(world, 'ai').hp);
    const count = (owner: PlayerId) => world.buildings.filter((b) => b.owner === owner).length;
    expect(count('player')).toBe(count('ai'));
  });
});

/** Матч, в который пришли оба игрока: партия идёт (roblox-port.md §7.1). */
function seatedPvpMatch(): MatchCore {
  const core = createPvpMatch();
  setSidePresent(core, 'player', true);
  setSidePresent(core, 'ai', true);
  return core;
}

describe('матч двух людей (ядро сервера)', () => {
  it('два места, свой туман у каждого, ИИ нет, действует лимит', () => {
    const core = createPvpMatch();
    expect(core.mode).toBe('pvp');
    expect(core.ai).toBeUndefined();
    expect(core.world.limitSec).toBe(PVP.matchLimitSec);
    expect(core.seats.map((seat) => seat.side)).toEqual(['player', 'ai']);
    const player = seatOf(core, 'player');
    const ai = seatOf(core, 'ai');
    if (!player || !ai) throw new Error('нет места');
    expect(player.fog).not.toBe(ai.fog);
    const aiCastle = MAP_LAYOUT.bases.ai.castle;
    const idx = aiCastle.row * WORLD.cols + aiCastle.col;
    expect(ai.fog.visible[idx]).toBe(1);
    expect(player.fog.visible[idx]).toBe(0);

    const solo = createSoloMatch();
    expect(solo.mode).toBe('solo');
    expect(solo.ai).toBeDefined();
    expect(solo.world.limitSec).toBeUndefined();
    expect(solo.seats.map((seat) => seat.side)).toEqual(['player']);
  });

  it('без приказов людей сторона ai ничего не делает: ИИ в PvP не играет', () => {
    const core = seatedPvpMatch();
    for (let i = 0; i < 30 * 20; i++) advanceMatch(core, STEP);
    expect(core.world.units.length).toBe(0);
    expect(core.world.gold.ai).toBe(core.world.gold.player);
    expect(core.world.outcome).toBe('playing');
  });

  it('команда места исполняется от его стороны, каждый видит только своё', () => {
    const core = seatedPvpMatch();
    const ai = seatOf(core, 'ai');
    const player = seatOf(core, 'player');
    if (!player || !ai) throw new Error('нет места');
    const decoded = decodeCommand(core.world, ai.fog, ai.side, OP.recruit, unitTypeCode('infantry'), 0, 0, []);
    expect(decoded.command).toMatchObject({ type: 'recruit', player: 'ai' });
    if (decoded.command) core.pending.push(decoded.command);
    const ticks = Math.round(UNITS.infantry.buildTimeSec / STEP) + 5;
    for (let i = 0; i < ticks; i++) advanceMatch(core, STEP);
    expect(core.world.units.filter((u) => u.owner === 'ai').length).toBe(1);

    expect(collectUnitRows(core.world, ai.fog, ai.view).rows.length).toBe(NET.unitRowSize);
    expect(collectUnitRows(core.world, player.fog, player.view).rows.length).toBe(0);
    expect(collectHud(core.world, ai.fog, ai.view).stats).toEqual([1, 0, UNITS.infantry.cost]);
    expect(collectHud(core.world, player.fog, player.view).stats).toEqual([0, 0, 0]);
    expect(collectHud(core.world, ai.fog, ai.view).army).toBe(1);
  });

  it('сдача одной стороны: у неё поражение, у соперника победа; коды исхода', () => {
    const core = seatedPvpMatch();
    const ai = seatOf(core, 'ai');
    if (!ai) throw new Error('нет места');
    const decoded = decodeCommand(core.world, ai.fog, ai.side, OP.surrender, 0, 0, 0, []);
    if (decoded.command) core.pending.push(decoded.command);
    advanceMatch(core, STEP);
    expect(core.world.winner).toBe('player');
    expect(outcomeCodeOf(outcomeFor(core.world.winner, 'ai'))).toBe(OUTCOME_CODE.defeat);
    expect(outcomeCodeOf(outcomeFor(core.world.winner, 'player'))).toBe(OUTCOME_CODE.victory);
    expect(outcomeCodeOf('draw')).toBe(OUTCOME_CODE.draw);
    expect(outcomeCodeOf('playing')).toBe(OUTCOME_CODE.playing);
  });

  it('матч с одним местом (проверка в Studio) собирается на любой стороне', () => {
    const core = createPvpMatch(['ai']);
    expect(core.seats.length).toBe(1);
    expect(core.seats[0].side).toBe('ai');
    expect(seatOf(core, 'player')).toBeUndefined();
  });
});

describe('таймер клиента', () => {
  it('в соло — время от начала, в PvP — остаток до лимита с подсветкой в конце', () => {
    const solo = createClientStore('player');
    solo.timeSec = 75;
    expect(clockSec(solo)).toBe(75);
    expect(clockWarning(solo)).toBe(false);

    const pvp = createClientStore('ai', true, PVP.matchLimitSec);
    expect(pvp.pvp).toBe(true);
    pvp.timeSec = 60;
    expect(clockSec(pvp)).toBe(PVP.matchLimitSec - 60);
    expect(clockWarning(pvp)).toBe(false);
    pvp.timeSec = PVP.matchLimitSec - PVP.limitWarningSec;
    expect(clockWarning(pvp)).toBe(true);
    pvp.timeSec = PVP.matchLimitSec + 3;
    expect(clockSec(pvp)).toBe(0);
  });
});

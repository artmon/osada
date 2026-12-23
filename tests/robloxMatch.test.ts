// Подбор соперника, присутствие игроков и пауза матча двух людей (roblox-port.md §7.1–7.2):
// окно рейтинга, порядок захвата пары, неявка, бюджет отсутствия, закрытие пустого матча,
// сетка разведанного для вернувшегося.

import { describe, expect, it } from 'vitest';
import { PVP, RATING, SIMULATION } from '../src/game/constants';
import { createFogGrid } from '../src/game/fog';
import { createMap } from '../src/game/map';
import {
  advanceMatch,
  createPvpMatch,
  createSoloMatch,
  matchCancelled,
  matchRunning,
  setSidePresent,
} from '../roblox/src/shared/matchCore';
import {
  activeRecords,
  canPair,
  claimStale,
  isEarlier,
  pickOpponent,
  QUEUE,
  ratingWindow,
  type QueueEntry,
} from '../roblox/src/shared/matchmaking';
import {
  absentSide,
  advancePresence,
  createPresence,
  isCancelled,
  pauseSecondsLeft,
  setPresent,
} from '../roblox/src/shared/presence';
import { NOTICE, OP, OUTCOME_CODE } from '../roblox/src/shared/protocol';
import { applyExplored, packExplored } from '../roblox/src/shared/replication';

const STEP = SIMULATION.stepSec;
const NOW = 1_000_000;

function entry(userId: number, waitedSec: number, rating: number = RATING.start): QueueEntry {
  return { userId, rating, joinedAtSec: NOW - waitedSec, claim: undefined };
}

describe('окно рейтинга', () => {
  it('±100 сразу, +100 за каждые 10 с, после 60 с — любой соперник', () => {
    expect(ratingWindow(0)).toBe(PVP.queueWindowBase);
    expect(ratingWindow(9.9)).toBe(100);
    expect(ratingWindow(10)).toBe(200);
    expect(ratingWindow(35)).toBe(400);
    expect(ratingWindow(59)).toBe(600);
    expect(ratingWindow(PVP.queueAnyAfterSec)).toBeUndefined();
    expect(ratingWindow(500)).toBeUndefined();
    // Часы серверов расходятся: отрицательное ожидание — как нулевое.
    expect(ratingWindow(-5)).toBe(100);
  });

  it('пара годится по окну того, кто ждёт дольше', () => {
    expect(canPair(entry(1, 0, 1000), entry(2, 0, 1100), NOW)).toBe(true);
    expect(canPair(entry(1, 0, 1000), entry(2, 0, 1101), NOW)).toBe(false);
    // Второй ждёт 20 с: его окно ±300 покрывает разницу.
    expect(canPair(entry(1, 0, 1000), entry(2, 20, 1300), NOW)).toBe(true);
    expect(canPair(entry(1, 20, 1000), entry(2, 0, 1300), NOW)).toBe(true);
    expect(canPair(entry(1, 0, 1000), entry(2, 20, 1301), NOW)).toBe(false);
    expect(canPair(entry(1, 0, 1000), entry(2, 60, 3000), NOW)).toBe(true);
  });
});

describe('выбор соперника', () => {
  it('раньше вошёл тот, у кого меньше время входа; при равном — меньше userId', () => {
    expect(isEarlier(entry(5, 10), entry(1, 5))).toBe(true);
    expect(isEarlier(entry(1, 5), entry(5, 10))).toBe(false);
    expect(isEarlier(entry(1, 5), entry(2, 5))).toBe(true);
    expect(isEarlier(entry(2, 5), entry(1, 5))).toBe(false);
  });

  it('захватывают только вошедших раньше: встречного захвата быть не может', () => {
    const early = entry(1, 30);
    const late = entry(2, 5);
    const entries = [early, late];
    expect(pickOpponent(late, entries, NOW)).toBe(early);
    expect(pickOpponent(early, entries, NOW)).toBeUndefined();
    // Одно время входа: захватывает тот, у кого больше userId.
    const a = entry(10, 7);
    const b = entry(11, 7);
    expect(pickOpponent(b, [a, b], NOW)).toBe(a);
    expect(pickOpponent(a, [a, b], NOW)).toBeUndefined();
  });

  it('из подходящих берётся ждущий дольше всех; занятые и не по рейтингу пропускаются', () => {
    const me = entry(9, 0, 1000);
    const longest = entry(1, 50);
    const claimed = entry(2, 55);
    claimed.claim = { matchId: 'm', by: 3, side: 'player', atSec: NOW };
    const farRating = entry(3, 40, 1900);
    const recent = entry(4, 20);
    expect(pickOpponent(me, [recent, claimed, farRating, longest, me], NOW)).toBe(longest);
    // Сильный игрок ждёт минуту — годится любому.
    const veteran = entry(5, 61, 2500);
    expect(pickOpponent(me, [veteran, me], NOW)).toBe(veteran);
    expect(pickOpponent(me, [me], NOW)).toBeUndefined();
    expect(pickOpponent(me, [], NOW)).toBeUndefined();
  });

  it('три игрока: каждый захват идёт от позднего к раннему, циклов нет', () => {
    const a = entry(1, 30);
    const b = entry(2, 20);
    const c = entry(3, 10);
    const all = [a, b, c];
    expect(pickOpponent(c, all, NOW)).toBe(a);
    expect(pickOpponent(b, all, NOW)).toBe(a);
    expect(pickOpponent(a, all, NOW)).toBeUndefined();
    // «a» заняли — «c» берёт «b», а «b» брать некого.
    a.claim = { matchId: 'm', by: 9, side: 'ai', atSec: NOW };
    expect(pickOpponent(c, all, NOW)).toBe(b);
    expect(pickOpponent(b, all, NOW)).toBeUndefined();
  });

  it('захват без записи матча устаревает', () => {
    const claim = { matchId: 'm', by: 1, side: 'player' as const, atSec: NOW };
    expect(claimStale(claim, NOW + QUEUE.claimStaleSec)).toBe(false);
    expect(claimStale(claim, NOW + QUEUE.claimStaleSec + 1)).toBe(true);
  });

  it('записи активного матча: стороны противоположны, соперники указывают друг на друга', () => {
    const [mine, theirs] = activeRecords('guid', 7, 'ai', 8, NOW);
    expect(mine).toEqual({ matchId: 'guid', side: 'ai', opponentId: 8, createdAtSec: NOW, started: false });
    expect(theirs).toEqual({ matchId: 'guid', side: 'player', opponentId: 7, createdAtSec: NOW, started: false });
    expect(activeRecords('g', 1, 'player', 2, NOW)[1].side).toBe('ai');
  });

  it('сроки хранения: запись матча переживает партию с паузами, запись очереди — пару опросов', () => {
    expect(QUEUE.activeTtlSec).toBeGreaterThan(PVP.matchLimitSec + 2 * PVP.reconnectGraceSec);
    expect(QUEUE.entryTtlSec).toBeGreaterThan(QUEUE.pollSec * 3);
    expect(QUEUE.claimStaleSec).toBeGreaterThan(QUEUE.pollSec * 2);
    expect(QUEUE.claimStaleSec).toBeLessThan(PVP.noShowSec);
  });
});

describe('присутствие игроков', () => {
  function advance(presence: ReturnType<typeof createPresence>, seconds: number): void {
    for (let i = 0; i < Math.round(seconds / STEP); i++) advancePresence(presence, STEP);
  }

  it('матч ждёт обоих и начинается, когда пришли оба', () => {
    const presence = createPresence();
    expect(advancePresence(presence, STEP)).toBe('waiting');
    setPresent(presence, 'ai', true);
    expect(advancePresence(presence, STEP)).toBe('waiting');
    expect(presence.started).toBe(false);
    setPresent(presence, 'player', true);
    expect(advancePresence(presence, STEP)).toBe('running');
    expect(presence.started).toBe(true);
    expect(isCancelled(presence)).toBe(false);
  });

  it('соперник не пришёл за 30 с после первого — отмена; до первого отсчёт не идёт', () => {
    const presence = createPresence();
    advance(presence, PVP.noShowSec * 2);
    expect(presence.status).toBe('waiting');
    expect(presence.waitSec).toBe(0);
    setPresent(presence, 'player', true);
    advance(presence, PVP.noShowSec - 1);
    expect(presence.status).toBe('waiting');
    advance(presence, 1.5);
    expect(presence.status).toBe('noShow');
    expect(isCancelled(presence)).toBe(true);
    // Отменённый матч не оживает, даже если второй всё же пришёл.
    setPresent(presence, 'ai', true);
    expect(advancePresence(presence, STEP)).toBe('noShow');
    expect(presence.started).toBe(false);
  });

  it('первый пришёл и ушёл до старта — отсчёт неявки продолжается', () => {
    const presence = createPresence();
    setPresent(presence, 'player', true);
    advance(presence, 5);
    setPresent(presence, 'player', false);
    advance(presence, PVP.noShowSec);
    expect(presence.status).toBe('noShow');
  });

  function started(): ReturnType<typeof createPresence> {
    const presence = createPresence();
    setPresent(presence, 'player', true);
    setPresent(presence, 'ai', true);
    advancePresence(presence, STEP);
    return presence;
  }

  it('выход одного — пауза, тратится его бюджет; вернулся — партия идёт', () => {
    const presence = started();
    setPresent(presence, 'ai', false);
    expect(advancePresence(presence, STEP)).toBe('paused');
    expect(absentSide(presence)).toBe('ai');
    advance(presence, 20);
    expect(presence.status).toBe('paused');
    expect(presence.budgetSec.ai).toBeCloseTo(PVP.reconnectGraceSec - 20 - STEP, 5);
    expect(presence.budgetSec.player).toBe(PVP.reconnectGraceSec);
    expect(pauseSecondsLeft(presence)).toBe(40);
    setPresent(presence, 'ai', true);
    expect(advancePresence(presence, STEP)).toBe('running');
    expect(absentSide(presence)).toBeUndefined();
    expect(presence.forfeit).toBeUndefined();
  });

  it('бюджет отсутствия суммарный на матч: исчерпан — поражение отсутствующему', () => {
    const presence = started();
    setPresent(presence, 'player', false);
    advance(presence, 40);
    setPresent(presence, 'player', true);
    advance(presence, 5);
    expect(presence.status).toBe('running');
    setPresent(presence, 'player', false);
    advance(presence, 19);
    expect(presence.status).toBe('paused');
    expect(presence.forfeit).toBeUndefined();
    advance(presence, 1.5);
    expect(presence.forfeit).toBe('player');
    // Партия «идёт», чтобы сдача отсутствующего применилась шагом симуляции.
    expect(presence.status).toBe('running');
    expect(presence.budgetSec.player).toBe(0);
    expect(presence.budgetSec.ai).toBe(PVP.reconnectGraceSec);
  });

  it('оба вышли — бюджеты не тратятся, через 60 с матч отменён; возврат одного сбрасывает отсчёт', () => {
    const presence = started();
    setPresent(presence, 'player', false);
    setPresent(presence, 'ai', false);
    advance(presence, 30);
    expect(presence.status).toBe('paused');
    expect(absentSide(presence)).toBeUndefined();
    expect(pauseSecondsLeft(presence)).toBe(PVP.emptyCloseSec - 30);
    expect(presence.budgetSec.player).toBe(PVP.reconnectGraceSec);
    expect(presence.budgetSec.ai).toBe(PVP.reconnectGraceSec);
    setPresent(presence, 'player', true);
    advance(presence, 1);
    expect(presence.emptySec).toBe(0);
    expect(absentSide(presence)).toBe('ai');
    setPresent(presence, 'player', false);
    advance(presence, PVP.emptyCloseSec - 1);
    expect(presence.status).toBe('paused');
    advance(presence, 1.5);
    expect(presence.status).toBe('abandoned');
    expect(isCancelled(presence)).toBe(true);
    expect(presence.forfeit).toBeUndefined();
  });
});

describe('пауза в ядре матча', () => {
  function seated() {
    const core = createPvpMatch();
    setSidePresent(core, 'player', true);
    setSidePresent(core, 'ai', true);
    return core;
  }

  it('до прихода обоих симуляция стоит', () => {
    const core = createPvpMatch();
    setSidePresent(core, 'player', true);
    for (let i = 0; i < 30 * 5; i++) expect(advanceMatch(core, STEP)).toBe(0);
    expect(core.world.timeSec).toBe(0);
    expect(matchRunning(core)).toBe(false);
    setSidePresent(core, 'ai', true);
    expect(advanceMatch(core, STEP)).toBe(1);
    expect(matchRunning(core)).toBe(true);
  });

  it('на паузе время партии и золото стоят, лимит не приближается; после возврата идут', () => {
    const core = seated();
    for (let i = 0; i < 30 * 3; i++) advanceMatch(core, STEP);
    const time = core.world.timeSec;
    const gold = core.world.gold.player;
    expect(time).toBeGreaterThan(2.9);
    setSidePresent(core, 'ai', false);
    for (let i = 0; i < 30 * 10; i++) expect(advanceMatch(core, STEP)).toBe(0);
    expect(core.world.timeSec).toBe(time);
    expect(core.world.gold.player).toBe(gold);
    expect(matchRunning(core)).toBe(false);
    expect(matchCancelled(core)).toBe(false);
    setSidePresent(core, 'ai', true);
    for (let i = 0; i < 30; i++) advanceMatch(core, STEP);
    expect(core.world.timeSec).toBeGreaterThan(time + 0.9);
    expect(core.world.outcome).toBe('playing');
  });

  it('бюджет отсутствующего исчерпан — победа оставшемуся', () => {
    const core = seated();
    advanceMatch(core, STEP);
    setSidePresent(core, 'player', false);
    for (let i = 0; i < 30 * (PVP.reconnectGraceSec + 1); i++) advanceMatch(core, STEP);
    expect(core.world.winner).toBe('ai');
    expect(core.world.outcome).toBe('defeat');
    expect(matchCancelled(core)).toBe(false);
  });

  it('неявка и уход обоих отменяют матч без победителя', () => {
    const noShow = createPvpMatch();
    setSidePresent(noShow, 'ai', true);
    for (let i = 0; i < 30 * (PVP.noShowSec + 1); i++) advanceMatch(noShow, STEP);
    expect(matchCancelled(noShow)).toBe(true);
    expect(noShow.world.winner).toBeUndefined();

    const empty = seated();
    advanceMatch(empty, STEP);
    setSidePresent(empty, 'player', false);
    setSidePresent(empty, 'ai', false);
    for (let i = 0; i < 30 * (PVP.emptyCloseSec + 1); i++) advanceMatch(empty, STEP);
    expect(matchCancelled(empty)).toBe(true);
    expect(empty.world.winner).toBeUndefined();
  });

  it('в соло присутствия нет: партия идёт всегда', () => {
    const solo = createSoloMatch();
    expect(solo.presence).toBeUndefined();
    expect(matchRunning(solo)).toBe(true);
    expect(matchCancelled(solo)).toBe(false);
    expect(advanceMatch(solo, STEP)).toBe(1);
  });
});

describe('сетка разведанного для вернувшегося', () => {
  it('упаковка в биты и обратно восстанавливает разведанное', () => {
    const map = createMap();
    const source = createFogGrid(map, 'ai');
    const cells = source.explored.length;
    for (let i = 0; i < cells; i++) source.explored[i] = (i * 7 + (i % 13)) % 3 === 0 ? 1 : 0;
    source.explored[0] = 1;
    source.explored[cells - 1] = 1;
    const bytes = packExplored(source);
    expect(bytes.length).toBe(Math.ceil(cells / 8));
    for (const value of bytes) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(255);
    }
    const target = createFogGrid(map, 'ai');
    const revision = target.revision;
    expect(applyExplored(target, bytes)).toBe(true);
    expect(target.explored).toEqual(source.explored);
    expect(target.revision).toBeGreaterThan(revision);
  });

  it('разведанное только добавляется; пакет не того размера отбрасывается', () => {
    const map = createMap();
    const empty = createFogGrid(map, 'player');
    const target = createFogGrid(map, 'player');
    target.explored[5] = 1;
    expect(applyExplored(target, packExplored(empty))).toBe(true);
    expect(target.explored[5]).toBe(1);
    expect(applyExplored(target, [1, 2, 3])).toBe(false);
  });
});

describe('протокол R6', () => {
  it('коды операций и сообщений не пересекаются', () => {
    const ops = Object.values(OP);
    expect(new Set(ops).size).toBe(ops.length);
    expect(OP.sync).not.toBe(OP.ready);
    const notices = Object.values(NOTICE);
    expect(new Set(notices).size).toBe(notices.length);
    expect(NOTICE.none).toBe(0);
    const outcomes = Object.values(OUTCOME_CODE);
    expect(new Set(outcomes).size).toBe(outcomes.length);
  });
});

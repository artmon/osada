// Рейтинг и профиль (roblox-port.md §7.3): Elo, лимит пары, счётчики, повторная запись.

import { describe, expect, it } from 'vitest';
import { RATING } from '../src/game/constants';
import {
  applyPvp,
  applySolo,
  createProfile,
  eloDelta,
  expectedScore,
  pairCount,
  pairRated,
  profileKey,
  rankOf,
  scoreOf,
  settlePvp,
  RATING_CODE,
  type Profile,
} from '../roblox/src/shared/rating';
import { boardName, ownBoardLine, profileLine, ratingLine, signedDelta } from '../roblox/src/shared/ratingText';
import { STRINGS } from '../roblox/src/shared/strings';

const NOW = 1_800_000_000;

function withRating(rating: number): Profile {
  const profile = createProfile();
  profile.rating = rating;
  return profile;
}

/** Сыграть рейтинговый матч пары и вернуть новые профили. */
function play(a: Profile, b: Profile, scoreA: number, matchId: string, atSec: number): [Profile, Profile] {
  const [ca, cb] = settlePvp(matchId, a, 1, b, 2, scoreA, atSec);
  const na = applyPvp(a, ca);
  const nb = applyPvp(b, cb);
  if (na === undefined || nb === undefined) throw new Error('матч уже записан');
  return [na, nb];
}

describe('Elo', () => {
  it('у равных ожидание 0,5, изменение ±K/2', () => {
    expect(expectedScore(1000, 1000)).toBeCloseTo(0.5);
    expect(eloDelta(1000, 1000, 1)).toBe(RATING.k / 2);
    expect(eloDelta(1000, 1000, 0)).toBe(-RATING.k / 2);
    expect(eloDelta(1000, 1000, 0.5)).toBe(0);
  });

  it('разница в scale даёт шансы 10 к 1', () => {
    expect(expectedScore(1000 + RATING.scale, 1000)).toBeCloseTo(10 / 11);
  });

  it('победа над сильным даёт больше, чем над слабым', () => {
    expect(eloDelta(1000, 1400, 1)).toBeGreaterThan(eloDelta(1000, 1000, 1));
    expect(eloDelta(1400, 1000, 1)).toBeLessThan(eloDelta(1000, 1000, 1));
    // Фаворит за победу получает мало, но не теряет.
    expect(eloDelta(1400, 1000, 1)).toBeGreaterThanOrEqual(0);
  });

  it('очки стороны по победителю', () => {
    expect(scoreOf('player', 'player')).toBe(1);
    expect(scoreOf('player', 'ai')).toBe(0);
    expect(scoreOf('draw', 'ai')).toBe(0.5);
  });
});

describe('матч из очереди', () => {
  it('сумма рейтингов сохраняется, счётчики идут обоим', () => {
    const [a, b] = play(withRating(1100), withRating(950), 0, 'm1', NOW);
    expect(a.rating + b.rating).toBe(1100 + 950);
    expect(a.rating).toBeLessThan(1100);
    expect(a.pvpLosses).toBe(1);
    expect(b.pvpWins).toBe(1);
    expect(a.applied).toEqual(['m1']);
    expect(pairCount(a, 2, NOW)).toBe(1);
    expect(pairCount(b, 1, NOW)).toBe(1);
  });

  it('ничья равных рейтинг не меняет, но считается', () => {
    const [a, b] = play(createProfile(), createProfile(), 0.5, 'm1', NOW);
    expect(a.rating).toBe(RATING.start);
    expect(a.pvpDraws).toBe(1);
    expect(b.pvpDraws).toBe(1);
  });

  it('повторная запись того же матча ничего не меняет', () => {
    const a = createProfile();
    const [change] = settlePvp('m1', a, 1, createProfile(), 2, 1, NOW);
    const once = applyPvp(a, change);
    expect(once).toBeDefined();
    expect(applyPvp(once as Profile, change)).toBeUndefined();
  });

  it('исходный профиль не меняется', () => {
    const a = createProfile();
    const [change] = settlePvp('m1', a, 1, createProfile(), 2, 1, NOW);
    applyPvp(a, change);
    expect(a).toEqual(createProfile());
  });

  it('рейтинг не опускается ниже минимума', () => {
    const low = withRating(RATING.min + 3);
    const [change] = settlePvp('m1', low, 1, withRating(RATING.min + 3), 2, 0, NOW);
    expect((applyPvp(low, change) as Profile).rating).toBe(RATING.min);
  });

  it('профиль помнит только последние матчи', () => {
    let a = createProfile();
    for (let i = 0; i < RATING.appliedKeep + 5; i++) {
      // Разные соперники: лимит пары не мешает.
      const [change] = settlePvp(`m${i}`, a, 1, createProfile(), 100 + i, 0.5, NOW + i);
      a = applyPvp(a, change) as Profile;
    }
    expect(a.applied.length).toBe(RATING.appliedKeep);
    expect(a.applied[a.applied.length - 1]).toBe(`m${RATING.appliedKeep + 4}`);
    expect(a.applied[0]).toBe('m5');
  });
});

describe('лимит пары', () => {
  it('четвёртый матч за сутки рейтинг не меняет, счётчики идут', () => {
    let a = createProfile();
    let b = createProfile();
    for (let i = 0; i < RATING.pairLimit; i++) [a, b] = play(a, b, 1, `m${i}`, NOW + i * 60);
    const ratingA = a.rating;
    const nowSec = NOW + 3600;
    expect(pairRated(a, 1, b, 2, nowSec)).toBe(false);
    const [ca, cb] = settlePvp('extra', a, 1, b, 2, 1, nowSec);
    expect(ca.rated).toBe(false);
    expect(ca.delta).toBe(0);
    expect(cb.delta).toBe(0);
    const na = applyPvp(a, ca) as Profile;
    expect(na.rating).toBe(ratingA);
    expect(na.pvpWins).toBe(RATING.pairLimit + 1);
    // Нерейтинговый матч лимит не продлевает.
    expect(pairCount(na, 2, nowSec)).toBe(RATING.pairLimit);
  });

  it('через сутки пара снова рейтинговая, старые отметки убираются', () => {
    let a = createProfile();
    let b = createProfile();
    for (let i = 0; i < RATING.pairLimit; i++) [a, b] = play(a, b, 1, `m${i}`, NOW);
    const later = NOW + RATING.pairWindowSec;
    expect(pairRated(a, 1, b, 2, later - 1)).toBe(false);
    expect(pairRated(a, 1, b, 2, later)).toBe(true);
    [a, b] = play(a, b, 1, 'next', later);
    expect(a.recent.length).toBe(1);
  });

  it('лимит набран в одном профиле — матч нерейтинговый', () => {
    let a = createProfile();
    let b = createProfile();
    for (let i = 0; i < RATING.pairLimit; i++) [a, b] = play(a, b, 1, `m${i}`, NOW);
    // Профиль соперника потерял отметки (например, запись не дошла).
    expect(pairRated(a, 1, createProfile(), 2, NOW + 1)).toBe(false);
    expect(pairRated(createProfile(), 1, b, 2, NOW + 1)).toBe(false);
  });

  it('другой соперник лимитом не задет', () => {
    let a = createProfile();
    let b = createProfile();
    for (let i = 0; i < RATING.pairLimit; i++) [a, b] = play(a, b, 1, `m${i}`, NOW);
    expect(pairRated(a, 1, createProfile(), 3, NOW + 1)).toBe(true);
  });
});

describe('соло и таблица', () => {
  it('соло меняет только свои счётчики', () => {
    const won = applySolo(createProfile(), true);
    const lost = applySolo(won, false);
    expect(lost.soloWins).toBe(1);
    expect(lost.soloLosses).toBe(1);
    expect(lost.rating).toBe(RATING.start);
    expect(lost.pvpWins + lost.pvpLosses + lost.pvpDraws).toBe(0);
  });

  it('ключ содержит userId, место считается с единицы', () => {
    expect(profileKey(42)).toBe('User_42');
    const rows = [
      { userId: 7, rating: 1200 },
      { userId: 9, rating: 1100 },
    ];
    expect(rankOf(rows, 9)).toBe(2);
    expect(rankOf(rows, 1)).toBe(0);
  });
});

describe('тексты рейтинга', () => {
  const ru = STRINGS.ru;
  const en = STRINGS.en;

  it('строка профиля в меню', () => {
    const view = { rating: 1016, pvpWins: 3, pvpLosses: 1, pvpDraws: 0, soloWins: 5, soloLosses: 2 };
    expect(profileLine(ru, view)).toBe('Рейтинг 1016 · PvP 3–1–0 · Соло 5–2');
    expect(profileLine(en, view)).toBe('Rating 1016 · PvP 3–1–0 · Solo 5–2');
  });

  it('изменение со знаком', () => {
    expect(signedDelta(16)).toBe('+16');
    expect(signedDelta(-8)).toBe('−8');
    expect(signedDelta(0)).toBe('±0');
  });

  it('строка на экране итога по коду сервера', () => {
    expect(ratingLine(ru, RATING_CODE.rated, 16, 1016)).toBe('Рейтинг: 1016 (+16)');
    expect(ratingLine(ru, RATING_CODE.rated, -16, 984)).toBe('Рейтинг: 984 (−16)');
    expect(ratingLine(ru, RATING_CODE.pairLimit, 0, 1000)).toContain(ru.ratingPairLimit);
    expect(ratingLine(ru, RATING_CODE.pairLimit, 0, 1000)).toContain('1000');
    expect(ratingLine(en, RATING_CODE.pending, 0, 0)).toBe(en.ratingPending);
    // Неизвестный код — тоже «позже», а не выдуманные числа.
    expect(ratingLine(ru, 99, 5, 5)).toBe(ru.ratingPending);
  });

  it('таблица: имя без данных и строка о себе', () => {
    expect(boardName(ru, '')).toBe(ru.boardPlayer);
    expect(boardName(ru, 'Dana')).toBe('Dana');
    expect(ownBoardLine(ru, 4, 1016)).toBe('Вы: #4 · Рейтинг 1016');
    expect(ownBoardLine(en, 0, 1000)).toBe('You: unranked · Rating 1000');
    // Рейтинг серверу неизвестен — число не выдумывается.
    expect(ownBoardLine(en, 0, -1)).toBe('You: unranked');
  });
});

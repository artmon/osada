// Рейтинг и профиль игрока (спека §7.3): расчёт Elo, лимит матчей одной пары, счётчики.
// Чистые функции без Roblox API; хранением занимается `server/profiles.ts`.

import { RATING } from 'game/constants';
import type { PlayerId } from 'game/types';
import { len, max, round } from 'platform';

/** Отметка рейтингового матча с соперником: для лимита пары. */
export interface PairStamp {
  opponentId: number;
  atSec: number;
}

export interface Profile {
  /** Версия формата записи. */
  v: number;
  rating: number;
  pvpWins: number;
  pvpLosses: number;
  pvpDraws: number;
  soloWins: number;
  soloLosses: number;
  recent: PairStamp[];
  /** Id последних записанных матчей из очереди. */
  applied: string[];
}

export const PROFILE_VERSION = 1;

/** Как рейтинг дозаписывается при сбоях хранилища и как часто читается таблица. */
export const RATING_IO = {
  profileStore: 'osada_profile_v1',
  boardStore: 'osada_rating_v1',
  keyPrefix: 'User_',
  attempts: 3,
  retryPauseSec: 1,
  /** Очередь дозаписи исходов: период и число повторов. */
  pendingEverySec: 30,
  pendingTries: 10,
  /** Таблица перечитывается не чаще, клиент просит её не чаще. */
  boardRefreshSec: 60,
  boardRequestCooldownSec: 2,
} as const;

/** Итог записи рейтинга для экрана исхода. */
export const RATING_CODE = {
  /** Рейтинг изменён (изменение может быть нулевым). */
  rated: 0,
  /** Лимит матчей с этим соперником: рейтинг не меняется. */
  pairLimit: 1,
  /** Запись не удалась и отложена. */
  pending: 2,
} as const;

export function createProfile(): Profile {
  return {
    v: PROFILE_VERSION,
    rating: RATING.start,
    pvpWins: 0,
    pvpLosses: 0,
    pvpDraws: 0,
    soloWins: 0,
    soloLosses: 0,
    recent: [],
    applied: [],
  };
}

export function copyProfile(profile: Profile): Profile {
  const recent: PairStamp[] = [];
  for (const stamp of profile.recent) recent.push({ opponentId: stamp.opponentId, atSec: stamp.atSec });
  const applied: string[] = [];
  for (const id of profile.applied) applied.push(id);
  return {
    v: profile.v,
    rating: profile.rating,
    pvpWins: profile.pvpWins,
    pvpLosses: profile.pvpLosses,
    pvpDraws: profile.pvpDraws,
    soloWins: profile.soloWins,
    soloLosses: profile.soloLosses,
    recent,
    applied,
  };
}

export function profileKey(userId: number): string {
  return `${RATING_IO.keyPrefix}${userId}`;
}

/** Очки стороны за исход матча: победа 1, ничья 0,5, поражение 0. */
export function scoreOf(winner: PlayerId | 'draw' | undefined, side: PlayerId): number {
  if (winner === 'draw' || winner === undefined) return 0.5;
  return winner === side ? 1 : 0;
}

/** Ожидаемые очки игрока с рейтингом `rating` против `opponent`. */
export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / RATING.scale));
}

/** Изменение рейтинга игрока за матч, целое. Сопернику — то же с обратным знаком. */
export function eloDelta(rating: number, opponent: number, score: number): number {
  const delta = round(RATING.k * (score - expectedScore(rating, opponent)));
  // Округление малого отрицательного даёт «минус ноль»: в тексте он выглядел бы как «-0».
  return delta === 0 ? 0 : delta;
}

/** Сколько рейтинговых матчей с этим соперником в профиле за окно лимита. */
export function pairCount(profile: Profile, opponentId: number, nowSec: number): number {
  let count = 0;
  for (const stamp of profile.recent) {
    if (stamp.opponentId === opponentId && nowSec - stamp.atSec < RATING.pairWindowSec) count++;
  }
  return count;
}

/** Меняет ли матч пары рейтинг: лимит не набран ни в одном из профилей. */
export function pairRated(
  a: Profile,
  aId: number,
  b: Profile,
  bId: number,
  nowSec: number,
): boolean {
  return pairCount(a, bId, nowSec) < RATING.pairLimit && pairCount(b, aId, nowSec) < RATING.pairLimit;
}

export interface PvpChange {
  matchId: string;
  opponentId: number;
  /** Очки игрока: 1, 0,5 или 0. */
  score: number;
  /** Рейтинговый ли матч; иначе меняются только счётчики. */
  rated: boolean;
  /** Изменение рейтинга (0 у нерейтингового). */
  delta: number;
  atSec: number;
}

/**
 * Изменения обоим игрокам за матч из очереди. `scoreA` — очки игрока A. Считается по
 * профилям, прочитанным перед записью; сами профили не меняются.
 */
export function settlePvp(
  matchId: string,
  a: Profile,
  aId: number,
  b: Profile,
  bId: number,
  scoreA: number,
  nowSec: number,
): [PvpChange, PvpChange] {
  const rated = pairRated(a, aId, b, bId, nowSec);
  const delta = rated ? eloDelta(a.rating, b.rating, scoreA) : 0;
  return [
    { matchId, opponentId: bId, score: scoreA, rated, delta, atSec: nowSec },
    { matchId, opponentId: aId, score: 1 - scoreA, rated, delta: 0 - delta, atSec: nowSec },
  ];
}

/**
 * Записать матч в профиль. Возвращает новый профиль или `undefined`, если этот матч уже
 * записан: повторная запись после сбоя ничего не меняет.
 */
export function applyPvp(profile: Profile, change: PvpChange): Profile | undefined {
  for (const id of profile.applied) {
    if (id === change.matchId) return undefined;
  }
  const result = copyProfile(profile);
  if (change.score >= 1) result.pvpWins += 1;
  else if (change.score <= 0) result.pvpLosses += 1;
  else result.pvpDraws += 1;

  // Отметки старше окна лимита больше не нужны.
  const recent: PairStamp[] = [];
  for (const stamp of result.recent) {
    if (change.atSec - stamp.atSec < RATING.pairWindowSec) recent.push(stamp);
  }
  if (change.rated) {
    result.rating = max(RATING.min, result.rating + change.delta);
    recent.push({ opponentId: change.opponentId, atSec: change.atSec });
  }
  result.recent = recent;

  const applied: string[] = [];
  const skip = len(result.applied) + 1 - RATING.appliedKeep;
  for (let i = 0; i < len(result.applied); i++) {
    if (i >= skip) applied.push(result.applied[i]);
  }
  applied.push(change.matchId);
  result.applied = applied;
  return result;
}

/** Записать исход соло-партии: на рейтинг не влияет. */
export function applySolo(profile: Profile, won: boolean): Profile {
  const result = copyProfile(profile);
  if (won) result.soloWins += 1;
  else result.soloLosses += 1;
  return result;
}

export interface BoardRow {
  userId: number;
  rating: number;
}

/** Место игрока в таблице (с 1) или 0, если его в ней нет. */
export function rankOf(rows: readonly BoardRow[], userId: number): number {
  for (let i = 0; i < len(rows); i++) {
    if (rows[i].userId === userId) return i + 1;
  }
  return 0;
}

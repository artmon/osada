// Тексты рейтинга для меню, экрана итога и таблицы лидеров (спека §7.3). Чистые функции.

import { RATING_CODE } from './rating';
import type { Strings } from './strings';

/** Рейтинг и счётчики игрока, как их прислал сервер. */
export interface ProfileView {
  rating: number;
  pvpWins: number;
  pvpLosses: number;
  pvpDraws: number;
  soloWins: number;
  soloLosses: number;
}

/** Строка под заголовком меню: «Рейтинг 1000 · PvP 3–1–0 · Соло 5–2». */
export function profileLine(strings: Strings, profile: ProfileView): string {
  return (
    `${strings.rating} ${profile.rating} · ` +
    `${strings.pvpRecord} ${profile.pvpWins}–${profile.pvpLosses}–${profile.pvpDraws} · ` +
    `${strings.soloRecord} ${profile.soloWins}–${profile.soloLosses}`
  );
}

/** Изменение рейтинга со знаком: «+16», «−8», «±0». */
export function signedDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `−${0 - delta}`;
  return '±0';
}

/** Строка рейтинга на экране итога по ответу сервера. */
export function ratingLine(strings: Strings, code: number, delta: number, rating: number): string {
  if (code === RATING_CODE.rated) return `${strings.rating}: ${rating} (${signedDelta(delta)})`;
  if (code === RATING_CODE.pairLimit) return `${strings.rating}: ${rating} — ${strings.ratingPairLimit}`;
  return strings.ratingPending;
}

/** Имя в строке таблицы: сервер шлёт пустое, если имя получить не удалось. */
export function boardName(strings: Strings, name: string): string {
  return name === '' ? strings.boardPlayer : name;
}

/**
 * Строка о себе под таблицей: «Вы: #4 · Рейтинг 1016» / «Вы: вне таблицы · Рейтинг 1000».
 * Отрицательный рейтинг — сервер его не знает: число не показывается.
 */
export function ownBoardLine(strings: Strings, rank: number, rating: number): string {
  const place = rank > 0 ? `#${rank}` : strings.boardUnranked;
  if (rating < 0) return `${strings.boardYou}: ${place}`;
  return `${strings.boardYou}: ${place} · ${strings.rating} ${rating}`;
}

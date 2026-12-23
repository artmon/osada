// Присутствие игроков в матче двух людей (спека .claude/roblox-port.md §7.1–7.2): ожидание
// второго игрока, пауза при выходе, бюджет отсутствия, закрытие пустого матча.
// Чистый модуль на переносимом диалекте.

import { ceil, max } from 'platform';
import { PVP } from 'game/constants';
import type { PlayerId } from 'game/types';

export type PresenceStatus =
  /** Матч ещё не начался: ждём, пока придут оба. */
  | 'waiting'
  | 'running'
  /** Кого-то нет: тик не идёт. */
  | 'paused'
  /** Соперник так и не пришёл — матч отменён. */
  | 'noShow'
  /** Оба вышли и не вернулись — матч отменён. */
  | 'abandoned';

export interface Presence {
  present: Record<PlayerId, boolean>;
  /** Остаток бюджета отсутствия стороны, сек. */
  budgetSec: Record<PlayerId, number>;
  /** Оба игрока пришли, партия пошла. */
  started: boolean;
  /** Сколько ждём второго игрока с прихода первого. */
  waitSec: number;
  /** Кто-то уже приходил: с этого момента идёт отсчёт неявки. */
  anyoneArrived: boolean;
  /** Сколько оба игрока отсутствуют подряд. */
  emptySec: number;
  status: PresenceStatus;
  /** Сторона, чей бюджет исчерпан: ей засчитывается поражение. Выставляется один раз. */
  forfeit: PlayerId | undefined;
}

export function createPresence(): Presence {
  return {
    present: { player: false, ai: false },
    budgetSec: { player: PVP.reconnectGraceSec, ai: PVP.reconnectGraceSec },
    started: false,
    waitSec: 0,
    anyoneArrived: false,
    emptySec: 0,
    status: 'waiting',
    forfeit: undefined,
  };
}

export function setPresent(presence: Presence, side: PlayerId, present: boolean): void {
  presence.present[side] = present;
  if (present) presence.anyoneArrived = true;
}

/** Матч отменён без исхода. */
export function isCancelled(presence: Presence): boolean {
  return presence.status === 'noShow' || presence.status === 'abandoned';
}

/**
 * Продвинуть присутствие на `dt` секунд. Возвращает новый статус; `forfeit` выставляется, когда
 * у отсутствующего кончился бюджет (партию после этого завершает сдача этой стороны).
 */
export function advancePresence(presence: Presence, dt: number): PresenceStatus {
  if (isCancelled(presence)) return presence.status;
  const player = presence.present.player;
  const ai = presence.present.ai;

  if (!presence.started) {
    if (player && ai) {
      presence.started = true;
      presence.status = 'running';
      return presence.status;
    }
    if (presence.anyoneArrived) presence.waitSec += dt;
    presence.status = presence.waitSec >= PVP.noShowSec ? 'noShow' : 'waiting';
    return presence.status;
  }

  if (player && ai) {
    presence.emptySec = 0;
    presence.status = 'running';
    return presence.status;
  }
  if (!player && !ai) {
    // Оба вышли: бюджеты не тратятся, идёт общий отсчёт до закрытия.
    presence.emptySec += dt;
    presence.status = presence.emptySec >= PVP.emptyCloseSec ? 'abandoned' : 'paused';
    return presence.status;
  }
  presence.emptySec = 0;
  const absent: PlayerId = player ? 'ai' : 'player';
  presence.budgetSec[absent] = max(0, presence.budgetSec[absent] - dt);
  if (presence.budgetSec[absent] <= 0 && presence.forfeit === undefined) presence.forfeit = absent;
  // С исчерпанным бюджетом матч идёт дальше: сдача отсутствующего завершит его на этом же шаге.
  presence.status = presence.forfeit !== undefined ? 'running' : 'paused';
  return presence.status;
}

/** Сторона, которой сейчас нет (если нет одной); при обоих отсутствующих — `undefined`. */
export function absentSide(presence: Presence): PlayerId | undefined {
  if (presence.present.player === presence.present.ai) return undefined;
  return presence.present.player ? 'ai' : 'player';
}

/** Сколько секунд показывать в отсчёте паузы: остаток бюджета вышедшего или время до закрытия. */
export function pauseSecondsLeft(presence: Presence): number {
  const absent = absentSide(presence);
  if (absent !== undefined) return ceil(presence.budgetSec[absent]);
  return ceil(max(0, PVP.emptyCloseSec - presence.emptySec));
}

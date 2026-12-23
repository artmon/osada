// Правила подбора соперника (спека .claude/roblox-port.md §7.1): окно рейтинга, порядок
// захвата пары, сроки хранения записей. Чистый модуль на переносимом диалекте: исполняется
// и в Roblox, и в vitest. Хранилище и телепорт — в `server/store.ts` и `server/teleport.ts`.

import { abs, floor, len, max } from 'platform';
import { PVP } from 'game/constants';
import type { PlayerId } from 'game/types';

export const QUEUE = {
  queueMap: 'osada_queue_v1',
  activeMap: 'osada_active_v1',
  /** Период опроса очереди сервером, сек. */
  pollSec: 3,
  /** Срок жизни записи очереди: сервер перезаписывает её, пока игрок ищет. */
  entryTtlSec: 45,
  /** Сколько записей очереди читается за опрос. */
  rangeLimit: 100,
  /** Захват без записи активного матча старше этого снимается (сервер захватившего упал). */
  claimStaleSec: 20,
  /** Срок жизни записи активного матча: лимит партии с запасом на паузы. */
  activeTtlSec: PVP.matchLimitSec + 10 * 60,
  /** Попыток на запрос к хранилищу или телепорт и пауза между ними. */
  attempts: 3,
  retryPauseSec: 1,
} as const;

/** Отметка «этого игрока взяли в матч»: её ставит захвативший, атомарно. */
export interface QueueClaim {
  matchId: string;
  /** userId захватившего. */
  by: number;
  /** Сторона владельца записи в этом матче. */
  side: PlayerId;
  atSec: number;
}

export interface QueueEntry {
  userId: number;
  rating: number;
  /** Время входа в очередь, сек (`os.time()`): общее для всех серверов. */
  joinedAtSec: number;
  claim: QueueClaim | undefined;
}

/** Запись «у игрока идёт матч»: по ней его пускает сервер матча и возвращает обычный сервер. */
export interface ActiveRecord {
  /** GUID матча; он же id зарезервированного сервера. */
  matchId: string;
  side: PlayerId;
  opponentId: number;
  createdAtSec: number;
  /** Матч начался (оба игрока пришли): после этого сервер без матча в памяти — потерянный матч. */
  started: boolean;
}

/** Окно рейтинга после `waitSec` ожидания; `undefined` — годится любой соперник. */
export function ratingWindow(waitSec: number): number | undefined {
  if (waitSec >= PVP.queueAnyAfterSec) return undefined;
  const steps = floor(max(0, waitSec) / PVP.queueWindowStepSec);
  return PVP.queueWindowBase + steps * PVP.queueWindowStep;
}

/** Вошёл ли `a` в очередь раньше `b` (при равном времени — у кого меньше userId). */
export function isEarlier(a: QueueEntry, b: QueueEntry): boolean {
  if (a.joinedAtSec !== b.joinedAtSec) return a.joinedAtSec < b.joinedAtSec;
  return a.userId < b.userId;
}

/** Годится ли пара: разница рейтинга укладывается в окно того, кто ждёт дольше. */
export function canPair(a: QueueEntry, b: QueueEntry, nowSec: number): boolean {
  const waitSec = max(nowSec - a.joinedAtSec, nowSec - b.joinedAtSec);
  const window = ratingWindow(waitSec);
  return window === undefined || abs(a.rating - b.rating) <= window;
}

/**
 * Кого захватывать игроку `me`: только вошедших раньше него и ещё не захваченных — так два
 * сервера не захватят друг друга встречно. Из подходящих — тот, кто ждёт дольше всех.
 */
export function pickOpponent(me: QueueEntry, entries: readonly QueueEntry[], nowSec: number): QueueEntry | undefined {
  let best: QueueEntry | undefined;
  for (let i = 0; i < len(entries); i++) {
    const other = entries[i];
    if (other.userId === me.userId || other.claim !== undefined) continue;
    if (!isEarlier(other, me) || !canPair(me, other, nowSec)) continue;
    if (best === undefined || isEarlier(other, best)) best = other;
  }
  return best;
}

/** Захват устарел: записи активного матча так и не появилось. */
export function claimStale(claim: QueueClaim, nowSec: number): boolean {
  return nowSec - claim.atSec > QUEUE.claimStaleSec;
}

/** Пара записей активного матча: захвативший и захваченный на противоположных сторонах. */
export function activeRecords(
  matchId: string,
  claimerId: number,
  claimerSide: PlayerId,
  opponentId: number,
  nowSec: number,
): [ActiveRecord, ActiveRecord] {
  const opponentSide: PlayerId = claimerSide === 'player' ? 'ai' : 'player';
  return [
    { matchId, side: claimerSide, opponentId, createdAtSec: nowSec, started: false },
    { matchId, side: opponentSide, opponentId: claimerId, createdAtSec: nowSec, started: false },
  ];
}

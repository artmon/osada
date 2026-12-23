// Хранилище подбора (спека .claude/roblox-port.md §7.1): очередь ищущих и записи активных
// матчей. Онлайн — MemoryStoreService, общий для всех серверов игры; локально (место не
// опубликовано, Studio без доступа к сервисам) — то же в памяти сервера.

import type { PlayerId } from "game/types";
import { QUEUE, type ActiveRecord, type QueueClaim, type QueueEntry } from "../shared/matchmaking";

const LOG = "[Osada]";

/** Ответ хранилища: `ok` — запрос выполнен; значение может отсутствовать и при `ok`. */
export interface StoreResult<T> {
	ok: boolean;
	value: T | undefined;
}

export interface MatchStore {
	/** Общее для всех серверов хранилище (иначе — память этого сервера). */
	online: boolean;
	listQueue(): StoreResult<QueueEntry[]>;
	getQueueEntry(userId: number): StoreResult<QueueEntry>;
	putQueueEntry(entry: QueueEntry): boolean;
	removeQueueEntry(userId: number): boolean;
	/** Продлить срок жизни своей свободной записи; занятую и отсутствующую не трогает. */
	touchQueueEntry(userId: number): boolean;
	/** Поставить захват, если запись есть и свободна. `value` — удалось ли. */
	claim(userId: number, claim: QueueClaim): StoreResult<boolean>;
	/** Снять захват этого матча (чужой захват не трогается). */
	clearClaim(userId: number, matchId: string): boolean;
	getActive(userId: number): StoreResult<ActiveRecord>;
	setActive(userId: number, record: ActiveRecord): boolean;
	/** Отметить в записи, что матч начался. */
	markStarted(userId: number, matchId: string): boolean;
	/** Стереть запись; с `matchId` — только если она об этом матче. */
	removeActive(userId: number, matchId?: string): boolean;
}

function isSide(value: unknown): value is PlayerId {
	return value === "player" || value === "ai";
}

function parseClaim(value: unknown): QueueClaim | undefined {
	if (!typeIs(value, "table")) return undefined;
	const raw = value as { matchId?: unknown; by?: unknown; side?: unknown; atSec?: unknown };
	if (!typeIs(raw.matchId, "string") || !typeIs(raw.by, "number") || !typeIs(raw.atSec, "number")) return undefined;
	if (!isSide(raw.side)) return undefined;
	return { matchId: raw.matchId, by: raw.by, side: raw.side, atSec: raw.atSec };
}

/** Данные из хранилища проверяются: туда пишут все серверы, в том числе прежних версий. */
function parseEntry(value: unknown): QueueEntry | undefined {
	if (!typeIs(value, "table")) return undefined;
	const raw = value as { userId?: unknown; rating?: unknown; joinedAtSec?: unknown; claim?: unknown };
	if (!typeIs(raw.userId, "number") || !typeIs(raw.rating, "number") || !typeIs(raw.joinedAtSec, "number")) {
		return undefined;
	}
	return { userId: raw.userId, rating: raw.rating, joinedAtSec: raw.joinedAtSec, claim: parseClaim(raw.claim) };
}

function parseActive(value: unknown): ActiveRecord | undefined {
	if (!typeIs(value, "table")) return undefined;
	const raw = value as { matchId?: unknown; side?: unknown; opponentId?: unknown; createdAtSec?: unknown; started?: unknown };
	if (!typeIs(raw.matchId, "string") || !typeIs(raw.opponentId, "number") || !typeIs(raw.createdAtSec, "number")) {
		return undefined;
	}
	if (!isSide(raw.side)) return undefined;
	return {
		matchId: raw.matchId,
		side: raw.side,
		opponentId: raw.opponentId,
		createdAtSec: raw.createdAtSec,
		started: raw.started === true,
	};
}

/** Запрос с повторами (спека §7.1): до QUEUE.attempts попыток, ошибки — в лог. */
function attempt<T>(what: string, call: () => T): StoreResult<T> {
	let lastError = "";
	for (let i = 1; i <= QUEUE.attempts; i++) {
		const [ok, result] = pcall(call);
		if (ok) return { ok: true, value: result as T };
		lastError = tostring(result);
		if (i < QUEUE.attempts) task.wait(QUEUE.retryPauseSec);
	}
	warn(`${LOG} хранилище: ${what} не удалось за ${QUEUE.attempts} попытки: ${lastError}`);
	return { ok: false, value: undefined };
}

function createOnlineStore(queue: MemoryStoreSortedMap, active: MemoryStoreHashMap): MatchStore {
	const key = (userId: number) => tostring(userId);
	return {
		online: true,
		listQueue() {
			const result = attempt("чтение очереди", () => queue.GetRangeAsync(Enum.SortDirection.Ascending, QUEUE.rangeLimit));
			if (!result.ok || result.value === undefined) return { ok: false, value: undefined };
			const entries: QueueEntry[] = [];
			for (const item of result.value) {
				const entry = parseEntry(item.value);
				if (entry !== undefined) entries.push(entry);
			}
			return { ok: true, value: entries };
		},
		getQueueEntry(userId) {
			const result = attempt("чтение записи очереди", () => {
				const [value] = queue.GetAsync(key(userId));
				return value;
			});
			return { ok: result.ok, value: parseEntry(result.value) };
		},
		putQueueEntry(entry) {
			return attempt("запись в очередь", () => queue.SetAsync(key(entry.userId), entry, QUEUE.entryTtlSec)).ok;
		},
		removeQueueEntry(userId) {
			return attempt("удаление из очереди", () => queue.RemoveAsync(key(userId))).ok;
		},
		touchQueueEntry(userId) {
			return attempt("продление записи очереди", () => {
				queue.UpdateAsync(
					key(userId),
					(value) => {
						const entry = parseEntry(value);
						if (entry === undefined || entry.claim !== undefined) return undefined;
						return entry;
					},
					QUEUE.entryTtlSec,
				);
			}).ok;
		},
		claim(userId, claim) {
			let claimed = false;
			const result = attempt("захват соперника", () => {
				claimed = false;
				queue.UpdateAsync(
					key(userId),
					(value) => {
						const entry = parseEntry(value);
						// Записи нет или её уже заняли — обновление отменяется.
						if (entry === undefined || entry.claim !== undefined) {
							claimed = false;
							return undefined;
						}
						claimed = true;
						entry.claim = claim;
						return entry;
					},
					QUEUE.entryTtlSec,
				);
			});
			return { ok: result.ok, value: result.ok && claimed };
		},
		clearClaim(userId, matchId) {
			return attempt("снятие захвата", () => {
				queue.UpdateAsync(
					key(userId),
					(value) => {
						const entry = parseEntry(value);
						if (entry === undefined || entry.claim === undefined || entry.claim.matchId !== matchId) return undefined;
						entry.claim = undefined;
						return entry;
					},
					QUEUE.entryTtlSec,
				);
			}).ok;
		},
		getActive(userId) {
			const result = attempt("чтение активного матча", () => active.GetAsync(key(userId)));
			return { ok: result.ok, value: parseActive(result.value) };
		},
		setActive(userId, record) {
			return attempt("запись активного матча", () => active.SetAsync(key(userId), record, QUEUE.activeTtlSec)).ok;
		},
		markStarted(userId, matchId) {
			return attempt("отметка начала матча", () => {
				active.UpdateAsync(
					key(userId),
					(value: unknown) => {
						const record = parseActive(value);
						if (record === undefined || record.matchId !== matchId || record.started) return undefined;
						record.started = true;
						return record;
					},
					QUEUE.activeTtlSec,
				);
			}).ok;
		},
		removeActive(userId, matchId) {
			if (matchId === undefined) return attempt("удаление активного матча", () => active.RemoveAsync(key(userId))).ok;
			const current = this.getActive(userId);
			if (!current.ok) return false;
			if (current.value === undefined || current.value.matchId !== matchId) return true;
			return attempt("удаление активного матча", () => active.RemoveAsync(key(userId))).ok;
		},
	};
}

/** То же хранилище в памяти сервера: пары собираются только среди его игроков. */
function createLocalStore(): MatchStore {
	const queue = new Map<number, QueueEntry>();
	const active = new Map<number, ActiveRecord>();
	const copyEntry = (entry: QueueEntry): QueueEntry => ({
		userId: entry.userId,
		rating: entry.rating,
		joinedAtSec: entry.joinedAtSec,
		claim: entry.claim,
	});
	return {
		online: false,
		listQueue() {
			const entries: QueueEntry[] = [];
			for (const [, entry] of queue) entries.push(copyEntry(entry));
			return { ok: true, value: entries };
		},
		getQueueEntry(userId) {
			const entry = queue.get(userId);
			return { ok: true, value: entry !== undefined ? copyEntry(entry) : undefined };
		},
		putQueueEntry(entry) {
			queue.set(entry.userId, copyEntry(entry));
			return true;
		},
		removeQueueEntry(userId) {
			queue.delete(userId);
			return true;
		},
		touchQueueEntry() {
			return true;
		},
		claim(userId, claim) {
			const entry = queue.get(userId);
			if (entry === undefined || entry.claim !== undefined) return { ok: true, value: false };
			entry.claim = claim;
			return { ok: true, value: true };
		},
		clearClaim(userId, matchId) {
			const entry = queue.get(userId);
			if (entry !== undefined && entry.claim !== undefined && entry.claim.matchId === matchId) entry.claim = undefined;
			return true;
		},
		getActive(userId) {
			return { ok: true, value: active.get(userId) };
		},
		setActive(userId, record) {
			active.set(userId, record);
			return true;
		},
		markStarted(userId, matchId) {
			const record = active.get(userId);
			if (record !== undefined && record.matchId === matchId) record.started = true;
			return true;
		},
		removeActive(userId, matchId) {
			const record = active.get(userId);
			if (record !== undefined && (matchId === undefined || record.matchId === matchId)) active.delete(userId);
			return true;
		},
	};
}

/**
 * Выбрать хранилище: онлайн, если место опубликовано и MemoryStore отвечает на пробное чтение
 * (до `QUEUE.attempts` попыток); иначе локальное. Вызов ждёт ответа сервиса.
 *
 * `forceOnline` — этот сервер зарезервирован под матч: локальный режим на нём бессмыслен (его
 * игроки пришли по записям общего хранилища), поэтому при сбое пробы хранилище всё равно
 * онлайн, а каждое обращение к нему повторяется само.
 */
export function createMatchStore(forceOnline: boolean): MatchStore {
	if (game.PlaceId === 0) {
		print(`${LOG} подбор: локальный режим (место не опубликовано)`);
		return createLocalStore();
	}
	const [made, maps] = pcall(() => {
		const service = game.GetService("MemoryStoreService");
		return [service.GetSortedMap(QUEUE.queueMap), service.GetHashMap(QUEUE.activeMap)] as const;
	});
	if (!made) {
		warn(`${LOG} подбор: MemoryStore недоступен, локальный режим: ${tostring(maps)}`);
		return createLocalStore();
	}
	const [queue, active] = maps as unknown as [MemoryStoreSortedMap, MemoryStoreHashMap];
	let lastError = "";
	for (let i = 1; i <= QUEUE.attempts; i++) {
		const [ok, err] = pcall(() => active.GetAsync("probe"));
		if (ok) {
			print(`${LOG} подбор: онлайн-режим (MemoryStore доступен, попытка ${i})`);
			return createOnlineStore(queue, active);
		}
		lastError = tostring(err);
		warn(`${LOG} подбор: проба MemoryStore не удалась (попытка ${i} из ${QUEUE.attempts}): ${lastError}`);
		if (i < QUEUE.attempts) task.wait(QUEUE.retryPauseSec);
	}
	if (forceOnline) {
		warn(`${LOG} подбор: проба MemoryStore не прошла, но это сервер матча — режим онлайн`);
		return createOnlineStore(queue, active);
	}
	warn(`${LOG} подбор: MemoryStore недоступен, локальный режим: ${lastError}`);
	return createLocalStore();
}

// Хранилище профилей и таблицы лидеров (спека .claude/roblox-port.md §7.3). Онлайн — DataStore
// и OrderedDataStore; локально (место не опубликовано, проверка в Studio) — память сервера.
// Правила рейтинга — в `shared/rating.ts`, здесь только чтение и запись.

import { RATING } from "game/constants";
import {
	copyProfile,
	createProfile,
	profileKey,
	PROFILE_VERSION,
	RATING_IO,
	type BoardRow,
	type PairStamp,
	type Profile,
} from "../shared/rating";
import type { StoreResult } from "./store";

const RunService = game.GetService("RunService");
const UserService = game.GetService("UserService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";

export interface ProfileStore {
	/** Настоящие хранилища (а не память этого сервера). */
	online: boolean;
	/** Профиль игрока; у нового — стартовый. */
	load(userId: number): StoreResult<Profile>;
	/**
	 * Изменить профиль. `change` получает текущий профиль и возвращает новый или `undefined`,
	 * если менять нечего. Может вызываться несколько раз и не должна ждать. Результат —
	 * профиль после записи.
	 */
	update(userId: number, change: (profile: Profile) => Profile | undefined): StoreResult<Profile>;
	/** Записать рейтинг игрока в таблицу. */
	setScore(userId: number, rating: number): boolean;
	/** Верх таблицы по убыванию рейтинга. */
	top(count: number): StoreResult<BoardRow[]>;
}

function count(value: unknown, fallback: number): number {
	// `value === value` отсекает NaN.
	if (!typeIs(value, "number") || value !== value || value < 0 || value === math.huge) return fallback;
	return math.floor(value);
}

/** Привести прочитанное к профилю: чужие и испорченные поля заменяются стартовыми. */
function parseProfile(value: unknown): Profile {
	const profile = createProfile();
	if (!typeIs(value, "table")) return profile;
	const raw = value as {
		rating?: unknown;
		pvpWins?: unknown;
		pvpLosses?: unknown;
		pvpDraws?: unknown;
		soloWins?: unknown;
		soloLosses?: unknown;
		recent?: unknown;
		applied?: unknown;
	};
	profile.rating = math.max(RATING.min, count(raw.rating, RATING.start));
	profile.pvpWins = count(raw.pvpWins, 0);
	profile.pvpLosses = count(raw.pvpLosses, 0);
	profile.pvpDraws = count(raw.pvpDraws, 0);
	profile.soloWins = count(raw.soloWins, 0);
	profile.soloLosses = count(raw.soloLosses, 0);
	if (typeIs(raw.recent, "table")) {
		for (const item of raw.recent as unknown[]) {
			if (!typeIs(item, "table")) continue;
			const stamp = item as { opponentId?: unknown; atSec?: unknown };
			if (typeIs(stamp.opponentId, "number") && typeIs(stamp.atSec, "number")) {
				const parsed: PairStamp = { opponentId: stamp.opponentId, atSec: stamp.atSec };
				profile.recent.push(parsed);
			}
		}
	}
	if (typeIs(raw.applied, "table")) {
		for (const item of raw.applied as unknown[]) {
			if (typeIs(item, "string")) profile.applied.push(item);
		}
	}
	return profile;
}

function attempt<T>(what: string, call: () => T): StoreResult<T> {
	let lastError = "";
	for (let i = 1; i <= RATING_IO.attempts; i++) {
		const [ok, result] = pcall(call);
		if (ok) return { ok: true, value: result as T };
		lastError = tostring(result);
		if (i < RATING_IO.attempts) task.wait(RATING_IO.retryPauseSec);
	}
	warn(`${LOG} профили: ${what} не удалось за ${RATING_IO.attempts} попытки: ${lastError}`);
	return { ok: false, value: undefined };
}

function createOnlineProfiles(profiles: DataStore, board: OrderedDataStore): ProfileStore {
	return {
		online: true,
		load(userId) {
			return attempt(`чтение профиля ${userId}`, () => {
				const [value] = profiles.GetAsync(profileKey(userId));
				return parseProfile(value);
			});
		},
		update(userId, change) {
			return attempt(`запись профиля ${userId}`, () => {
				let final = createProfile();
				profiles.UpdateAsync<unknown, Profile>(profileKey(userId), (old) => {
					const current = parseProfile(old);
					const changed = change(current);
					final = changed ?? current;
					// Без изменений запись отменяется; userId в метаданных — под автоудаление данных игрока.
					if (changed === undefined) return $tuple(undefined);
					changed.v = PROFILE_VERSION;
					return $tuple(changed, [userId]);
				});
				return final;
			});
		},
		setScore(userId, rating) {
			return attempt(`запись рейтинга ${userId} в таблицу`, () => {
				board.SetAsync(profileKey(userId), math.max(0, math.floor(rating)));
				return true;
			}).ok;
		},
		top(size) {
			return attempt("чтение таблицы", () => {
				const pages = board.GetSortedAsync(false, size);
				const rows: BoardRow[] = [];
				for (const item of pages.GetCurrentPage()) {
					const [id] = string.match(item.key, `^${RATING_IO.keyPrefix}(%-?%d+)$`);
					const userId = tonumber(id);
					if (userId !== undefined && typeIs(item.value, "number")) rows.push({ userId, rating: item.value });
				}
				return rows;
			});
		},
	};
}

function createLocalProfiles(): ProfileStore {
	const profiles = new Map<number, Profile>();
	const scores = new Map<number, number>();
	// Только в Studio: `OsadaDebugBoardSeed` = N заполняет таблицу выдуманными строками.
	const seed = RunService.IsStudio() ? Workspace.GetAttribute("OsadaDebugBoardSeed") : undefined;
	if (typeIs(seed, "number") && seed > 0) {
		for (let i = 1; i <= math.min(200, math.floor(seed)); i++) scores.set(-100 - i, RATING.start + 600 - i * 17);
		print(`${LOG} отладка: таблица лидеров заполнена, строк=${scores.size()}`);
	}
	return {
		online: false,
		load(userId) {
			return { ok: true, value: copyProfile(profiles.get(userId) ?? createProfile()) };
		},
		update(userId, change) {
			const current = profiles.get(userId) ?? createProfile();
			const changed = change(copyProfile(current));
			if (changed !== undefined) profiles.set(userId, changed);
			return { ok: true, value: copyProfile(changed ?? current) };
		},
		setScore(userId, rating) {
			scores.set(userId, math.max(0, math.floor(rating)));
			return true;
		},
		top(size) {
			const rows: BoardRow[] = [];
			for (const [userId, rating] of scores) rows.push({ userId, rating });
			// Равные рейтинги — по id, чтобы порядок не прыгал между чтениями.
			rows.sort((a, b) => (a.rating !== b.rating ? a.rating > b.rating : a.userId < b.userId));
			const result: BoardRow[] = [];
			for (let i = 0; i < math.min(size, rows.size()); i++) result.push(rows[i]);
			return { ok: true, value: result };
		},
	};
}

/** `online` — режим подбора (`MatchStore.online`): профили живут там же, где очередь. */
export function createProfileStore(online: boolean): ProfileStore {
	if (!online) {
		print(`${LOG} профили: локальный режим (в памяти сервера)`);
		return createLocalProfiles();
	}
	const [made, stores] = pcall(() => {
		const service = game.GetService("DataStoreService");
		return [service.GetDataStore(RATING_IO.profileStore), service.GetOrderedDataStore(RATING_IO.boardStore)] as const;
	});
	if (!made) {
		// Очередь онлайн, а DataStore нет: рейтинг в этой сессии сервера не сохранится.
		warn(`${LOG} профили: DataStore недоступен, профили в памяти сервера: ${tostring(stores)}`);
		return createLocalProfiles();
	}
	const [profiles, board] = stores as unknown as [DataStore, OrderedDataStore];
	print(`${LOG} профили: онлайн-режим (DataStore ${RATING_IO.profileStore}, таблица ${RATING_IO.boardStore})`);
	return createOnlineProfiles(profiles, board);
}

/** Имена игроков для таблицы: один запрос на все неизвестные id, результат кэшируется. */
export function createNameCache(): (userIds: readonly number[]) => Map<number, string> {
	const known = new Map<number, string>();
	return (userIds) => {
		const missing: number[] = [];
		for (const userId of userIds) {
			// Отрицательные id — выдуманные соперники отладки.
			if (!known.has(userId) && userId > 0) missing.push(userId);
		}
		if (missing.size() > 0) {
			const [ok, infos] = pcall(() => UserService.GetUserInfosByUserIdsAsync(missing));
			if (ok) {
				for (const info of infos as UserInfo[]) known.set(info.Id, info.DisplayName);
			} else {
				warn(`${LOG} таблица: имена не получены (${missing.size()} игроков): ${tostring(infos)}`);
			}
		}
		const result = new Map<number, string>();
		for (const userId of userIds) {
			const name = known.get(userId);
			if (name !== undefined) result.set(userId, name);
		}
		return result;
	};
}

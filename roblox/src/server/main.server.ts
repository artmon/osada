// Сервер «Осады»: соло-матч на каждого игрока, подбор соперника и PvP-матч, тик симуляции,
// приём команд, репликация с фильтром тумана, пауза и возврат в матч, замеры
// (спека .claude/roblox-port.md §5, §7, §8).

import { allowCommand, createRateLimiter, decodeCommand, type RateLimiter } from "../shared/commands";
import { RATING } from "game/constants";
import { outcomeFor } from "game/simulation";
import type { PlayerId } from "game/types";
import { applyCommand } from "game/world";
import {
	advanceMatch,
	createPvpMatch,
	createSoloMatch,
	matchCancelled,
	matchRunning,
	setSidePresent,
	snapshotDue,
	type MatchCore,
	type MatchMode,
	type MatchSeat,
} from "../shared/matchCore";
import {
	activeRecords,
	claimStale,
	pickOpponent,
	QUEUE,
	type ActiveRecord,
	type QueueEntry,
} from "../shared/matchmaking";
import { absentSide, pauseSecondsLeft } from "../shared/presence";
import { MODE_CODE, NET, NOTICE, OP, OUTCOME_CODE, outcomeCodeOf, ownerCode } from "../shared/protocol";
import {
	collectBuildingChanges,
	collectHud,
	collectUnitRows,
	createClientView,
	packetCount,
	packExplored,
	sameHud,
	type HudData,
} from "../shared/replication";
import { bytesToBuffer, createRemotes, packUnitRows } from "../shared/wire";
import { createMatchStore, type MatchStore } from "./store";
import { joinTeleportData, onTeleportFailed, teleportToLobby, teleportToMatch, type OsadaTeleportData } from "./teleport";

const HttpService = game.GetService("HttpService");
const Players = game.GetService("Players");
const RunService = game.GetService("RunService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const METRICS_INTERVAL_SEC = 10;
/** Выстрелы башен едут только с первым пакетом снапшота. */
const NO_TOWERS: number[] = [];
/** Не чаще одного ready или sync (новый матч или полный снапшот) в секунду на игрока. */
const READY_COOLDOWN_SEC = 1;
/** Запись очереди продлевается, когда ей больше стольких секунд (срок жизни — QUEUE.entryTtlSec). */
const ENTRY_REFRESH_SEC = 20;
const SIDES: readonly PlayerId[] = ["player", "ai"];
/** Куда идёт телепорт: в сообщении `transfer` клиенту. */
const TRANSFER_TO_MATCH = 0;
const TRANSFER_TO_LOBBY = 1;

/** Место в матче: сторона, её игрок (пока он на сервере) и то, что ему уже отправлено. */
interface ServerSeat {
	/** `undefined` — игрок вышел; место ждёт его возвращения (спека §7.2). */
	player: Player | undefined;
	userId: number;
	seat: MatchSeat;
	/** Отправить надёжное состояние, даже если ничего не изменилось (после hello). */
	forceState: boolean;
	lastGold: number;
	lastIncome: number;
	lastOutcome: number;
	/** Последние отправленные данные интерфейса: «hud» уходит только при изменениях. */
	lastHud: HudData | undefined;
}

interface ServerMatch {
	id: number;
	core: MatchCore;
	seats: ServerSeat[];
	/** Id матча из подбора (он же id сервера матча); у соло и отладочных матчей его нет. */
	matchId: string | undefined;
	startedAtSec: number;
	/** Матч остановлен из-за исключения в симуляции. */
	failed: boolean;
	/** Исход уже записан в лог. */
	finished: boolean;
	/** Оба игрока пришли: hello разослан, в записях стоит started. */
	startAnnounced: boolean;
	/** Последний отправленный отсчёт паузы; -1 — паузы нет. */
	lastPauseSec: number;
	/** Повторить отсчёт паузы: в матч сел игрок, который его ещё не видел. */
	pauseResend: boolean;
	loggedDroppedSec: number;
}

type SessionState = "loading" | "menu" | "searching" | "transfer" | "match";

/** Игрок на сервере: что он сейчас видит и что ему положено показать. */
interface Session {
	player: Player;
	/** Клиент запустился и прислал sync: до этого ему ничего не шлётся. */
	synced: boolean;
	/** Запись активного матча прочитана, роль игрока на этом сервере известна. */
	resolved: boolean;
	state: SessionState;
	notice: number;
	transferKind: number;
	/** Сразу после меню поставить в очередь («Ещё раз» с сервера матча). */
	requeue: boolean;
	/** Запись активного матча, в который игрока нужно посадить. */
	record: ActiveRecord | undefined;
	/** Запись очереди, пока игрок ищет соперника. */
	entry: QueueEntry | undefined;
	entryPutAtSec: number;
	/** Идущий телепорт: куда, с чем и какая это попытка — чтобы повторить после срыва. */
	transferRecord: ActiveRecord | undefined;
	transferNotice: number;
	transferRequeue: boolean;
	transferAttempt: number;
}

// Аватара нет: игрок управляет армией через камеру (спека §6.1).
Players.CharacterAutoLoads = false;

const remotes = createRemotes();
const matches: ServerMatch[] = [];
/** userId → матч, в котором игрок сейчас сидит. */
const matchOfUser = new Map<number, ServerMatch>();
/** id матча из подбора → матч на этом сервере. */
const hosted = new Map<string, ServerMatch>();
const sessions = new Map<number, Session>();
let nextMatchId = 1;
/** Ограничение частоты — на игрока, а не на матч: новый матч его не обнуляет. */
const limiters = new Map<number, RateLimiter>();
const lastReadySec = new Map<number, number>();
const lastSyncSec = new Map<number, number>();
/**
 * Зарезервированный сервер матча (в Studio id сервера пуст — там роль сервера определяется по
 * данным телепорта игрока).
 */
const reservedServer = game.PrivateServerId !== "" && game.PrivateServerOwnerId === 0;
let store: MatchStore | undefined;
/** Опросить очередь, не дожидаясь периода: кто-то только что встал в неё. */
let pollRequested = false;

const metrics = {
	elapsedSec: 0,
	frames: 0,
	tickSumSec: 0,
	tickMaxSec: 0,
	packets: 0,
	packetBytes: 0,
	packetMaxBytes: 0,
	rejected: 0,
};

/** Хранилище подбора выбирается при старте пробным запросом; до ответа вызов ждёт. */
function getStore(): MatchStore {
	while (store === undefined) task.wait(0.1);
	return store;
}

function userIds(match: ServerMatch): string {
	const ids: string[] = [];
	for (const seat of match.seats) ids.push(`${seat.userId}:${seat.seat.side}${seat.player === undefined ? "(нет)" : ""}`);
	return ids.size() > 0 ? ids.join(",") : "-";
}

function seatOfUser(match: ServerMatch, userId: number): ServerSeat | undefined {
	for (const seat of match.seats) {
		if (seat.userId === userId) return seat;
	}
	return undefined;
}

function seatOfPlayer(match: ServerMatch, player: Player): ServerSeat | undefined {
	for (const seat of match.seats) {
		if (seat.player === player) return seat;
	}
	return undefined;
}

function hasPlayers(match: ServerMatch): boolean {
	for (const seat of match.seats) {
		if (seat.player !== undefined) return true;
	}
	return false;
}

function outcomeCode(match: ServerMatch, side: PlayerId): number {
	if (match.failed) return OUTCOME_CODE.failed;
	return outcomeCodeOf(outcomeFor(match.core.world.winner, side));
}

/** Сессия ещё относится к этому игроку на сервере (после ожидания сети могла смениться). */
function alive(session: Session): boolean {
	return sessions.get(session.player.UserId) === session && session.player.Parent !== undefined;
}

function sendHello(match: ServerMatch, seat: ServerSeat): void {
	const player = seat.player;
	if (player === undefined) return;
	// Клиент начинает с чистого листа: сбрасываем то, что считали ему известным.
	seat.seat.view = createClientView(seat.seat.side);
	seat.forceState = true;
	seat.lastHud = undefined;
	const remote = match.matchId !== undefined && store !== undefined && store.online;
	remotes.state.FireClient(
		player,
		"hello",
		ownerCode(seat.seat.side),
		match.core.mode === "pvp" ? MODE_CODE.pvp : MODE_CODE.solo,
		match.core.world.limitSec ?? 0,
		remote ? 1 : 0,
	);
	// Вернувшемуся в идущую партию — память о разведанном (спека §7.2).
	if (match.core.world.timeSec > 0) {
		remotes.state.FireClient(player, "explored", bytesToBuffer(packExplored(seat.seat.fog)));
	}
	// Отсчёт паузы, если она идёт, придёт заново со следующим тиком.
	match.pauseResend = true;
}

function removeMatch(match: ServerMatch): void {
	const index = matches.indexOf(match);
	if (index >= 0) matches.remove(index);
	if (match.matchId !== undefined && hosted.get(match.matchId) === match) hosted.delete(match.matchId);
}

/** Стереть записи активного матча обоих игроков (вызов ждёт хранилище). */
function clearRecords(match: ServerMatch): void {
	const matchId = match.matchId;
	if (matchId === undefined) return;
	const current = getStore();
	for (const seat of match.seats) current.removeActive(seat.userId, matchId);
}

function matchOver(match: ServerMatch): boolean {
	return match.failed || match.core.world.outcome !== "playing" || matchCancelled(match.core);
}

/**
 * Игрок покидает матч. `explicit` — он сам начал новую партию: в идущем PvP это сдача.
 * Выход из игры в матче из подбора — пауза и ожидание возвращения (спека §7.2).
 */
function leaveMatch(player: Player, reason: string, explicit: boolean): void {
	const match = matchOfUser.get(player.UserId);
	if (match === undefined) return;
	matchOfUser.delete(player.UserId);
	const seat = seatOfPlayer(match, player);
	if (seat === undefined) return;
	seat.player = undefined;
	const core = match.core;
	const world = core.world;
	if (!matchOver(match)) {
		if (core.mode === "pvp" && match.matchId !== undefined && !explicit) {
			setSidePresent(core, seat.seat.side, false);
			print(`${LOG} матч #${match.id}: игрок вышел (${reason}), ждём возвращения: userId=${player.UserId} сторона=${seat.seat.side}`);
			return;
		}
		if (core.mode === "pvp" && (hasPlayers(match) || match.matchId !== undefined)) {
			// Сдача применяется сразу: на паузе шаги симуляции не идут.
			applyCommand(world, { type: "surrender", player: seat.seat.side });
			print(`${LOG} матч #${match.id}: игрок ушёл (${reason}), засчитана сдача: userId=${player.UserId} сторона=${seat.seat.side}`);
		} else {
			print(
				`${LOG} матч #${match.id} закрыт (${reason}): userId=${player.UserId} ` +
					`время_партии=${string.format("%.0f", world.timeSec)}с`,
			);
		}
	}
	if (hasPlayers(match)) return;
	if (matchOver(match)) finishMatch(match);
	if (matchOver(match) || match.matchId === undefined) removeMatch(match);
}

function createMatch(core: MatchCore, matchId: string | undefined): ServerMatch {
	const match: ServerMatch = {
		id: nextMatchId++,
		core,
		seats: [],
		matchId,
		startedAtSec: os.clock(),
		failed: false,
		finished: false,
		startAnnounced: false,
		lastPauseSec: -1,
		pauseResend: false,
		loggedDroppedSec: 0,
	};
	matches.push(match);
	if (matchId !== undefined) hosted.set(matchId, match);
	return match;
}

function addSeat(match: ServerMatch, seat: MatchSeat, userId: number, player: Player | undefined): ServerSeat {
	const serverSeat: ServerSeat = {
		player,
		userId,
		seat,
		forceState: true,
		lastGold: -1,
		lastIncome: -1,
		lastOutcome: -1,
		lastHud: undefined,
	};
	match.seats.push(serverSeat);
	if (player !== undefined) matchOfUser.set(userId, match);
	return serverSeat;
}

/** Показать игроку меню (с сообщением) или то, что положено его состоянию. */
function pushSession(session: Session): void {
	if (!session.synced || !session.resolved || !alive(session)) return;
	const player = session.player;
	if (session.state === "menu") {
		remotes.state.FireClient(player, "menu", session.notice);
		session.notice = NOTICE.none;
		if (session.requeue) {
			session.requeue = false;
			findOpponent(session);
		}
		return;
	}
	if (session.state === "searching") {
		remotes.state.FireClient(player, "searching");
		return;
	}
	if (session.state === "transfer") {
		remotes.state.FireClient(player, "transfer", session.transferKind);
		return;
	}
	if (session.state !== "match") return;
	const match = matchOfUser.get(player.UserId);
	const seat = match !== undefined ? seatOfPlayer(match, player) : undefined;
	if (match !== undefined && seat !== undefined) {
		// Повторный sync в идущей партии — просьба о полном снапшоте.
		if (match.core.presence === undefined || match.core.presence.started) sendHello(match, seat);
		else remotes.state.FireClient(player, "waiting");
		return;
	}
	if (session.record !== undefined) attachToMatch(session, session.record);
	else toMenu(session, NOTICE.none);
}

function toMenu(session: Session, notice: number): void {
	session.state = "menu";
	session.notice = notice;
	session.record = undefined;
	session.entry = undefined;
	pushSession(session);
}

/** Вернуть игрока на обычный сервер (онлайн) или в меню этого сервера (локально). */
function returnToLobby(session: Session, notice: number, requeue: boolean): void {
	const current = getStore();
	if (!alive(session)) return;
	if (!current.online) {
		session.requeue = requeue;
		toMenu(session, notice);
		return;
	}
	session.state = "transfer";
	session.transferKind = TRANSFER_TO_LOBBY;
	session.transferRecord = undefined;
	session.transferNotice = notice;
	session.transferRequeue = requeue;
	session.transferAttempt = 1;
	pushSession(session);
	if (!teleportToLobby(session.player, notice, requeue)) transferFailed(session);
}

/** Телепортировать игрока на сервер матча по его записи. Вызов ждёт ответа сервиса. */
function sendToMatch(session: Session, record: ActiveRecord): void {
	session.state = "transfer";
	session.transferKind = TRANSFER_TO_MATCH;
	session.transferRecord = record;
	session.transferAttempt = 1;
	pushSession(session);
	if (!teleportToMatch(session.player, record.matchId)) transferFailed(session);
}

/**
 * Телепорт не удался окончательно: игрок остаётся в меню этого сервера. Запись неначатого
 * матча стирается — иначе следующий вход снова повёл бы в матч, которого не будет; сопернику
 * придёт отмена «не пришёл». Запись идущего матча остаётся: перезаход вернёт в партию.
 */
function transferFailed(session: Session): void {
	const record = session.transferRecord;
	session.transferRecord = undefined;
	if (record !== undefined && !record.started) {
		const userId = session.player.UserId;
		task.spawn(() => getStore().removeActive(userId, record.matchId));
	}
	if (alive(session) && session.state === "transfer") toMenu(session, NOTICE.teleportFailed);
}

/**
 * Телепорт сорвался уже после успешного вызова (`TeleportInitFailed`): повторяем с теми же
 * параметрами до `QUEUE.attempts` попыток с паузой, затем меню (спека §7.1).
 */
function retryTransfer(session: Session, reason: string): void {
	if (!alive(session) || session.state !== "transfer") return;
	if (session.transferAttempt >= QUEUE.attempts) {
		warn(`${LOG} телепорт сорван ${session.transferAttempt} раз подряд (${reason}): userId=${session.player.UserId}`);
		transferFailed(session);
		return;
	}
	session.transferAttempt += 1;
	const attempt = session.transferAttempt;
	print(`${LOG} телепорт сорван (${reason}): userId=${session.player.UserId} — попытка ${attempt} из ${QUEUE.attempts}`);
	task.delay(QUEUE.retryPauseSec, () => {
		// За паузу игрок мог выйти, а телепорт — смениться другим.
		if (!alive(session) || session.state !== "transfer" || session.transferAttempt !== attempt) return;
		const record = session.transferRecord;
		const sent =
			session.transferKind === TRANSFER_TO_MATCH && record !== undefined
				? teleportToMatch(session.player, record.matchId)
				: teleportToLobby(session.player, session.transferNotice, session.transferRequeue);
		if (!sent) transferFailed(session);
	});
}

/** Этот ли сервер ведёт матч из записи. */
function hostsMatch(record: ActiveRecord, data: OsadaTeleportData): boolean {
	const current = getStore();
	if (!current.online) return hosted.has(record.matchId);
	if (RunService.IsStudio()) return data.osadaMatch === record.matchId || hosted.has(record.matchId);
	return game.PrivateServerId === record.matchId;
}

/** Только в Studio: укоротить лимит времени матча атрибутом `OsadaDebugLimitSec`. */
function applyDebugLimit(core: MatchCore): void {
	if (!RunService.IsStudio()) return;
	const limit = Workspace.GetAttribute("OsadaDebugLimitSec");
	if (typeIs(limit, "number") && limit > 0) core.world.limitSec = limit;
}

/**
 * Посадить игрока в матч из его записи: первый пришедший создаёт матч, оба пришли — партия
 * начинается; вернувшийся в идущую партию получает её состояние заново (спека §7.1–7.2).
 */
function attachToMatch(session: Session, record: ActiveRecord): void {
	const player = session.player;
	const userId = player.UserId;
	let match = hosted.get(record.matchId);
	if (match === undefined) {
		if (record.started) {
			// Матч шёл, а в памяти сервера его нет: сервер перезапускался.
			warn(`${LOG} матч ${record.matchId} потерян: userId=${userId} — запись стирается, игрок возвращается в меню`);
			session.record = undefined;
			task.spawn(() => {
				getStore().removeActive(userId, record.matchId);
				returnToLobby(session, NOTICE.matchLost, false);
			});
			return;
		}
		const core = createPvpMatch(SIDES);
		applyDebugLimit(core);
		match = createMatch(core, record.matchId);
		for (const seat of core.seats) {
			addSeat(match, seat, seat.side === record.side ? userId : record.opponentId, undefined);
		}
		print(`${LOG} матч #${match.id} создан: id=${record.matchId} игроки=${userIds(match)} матчей=${matches.size()}`);
	}
	const seat = seatOfUser(match, userId);
	if (seat === undefined || seat.seat.side !== record.side || matchOver(match)) {
		warn(`${LOG} матч ${record.matchId}: игроку нет места или матч окончен: userId=${userId}`);
		session.record = undefined;
		task.spawn(() => {
			getStore().removeActive(userId, record.matchId);
			returnToLobby(session, NOTICE.none, false);
		});
		return;
	}
	session.state = "match";
	session.record = undefined;
	seat.player = player;
	matchOfUser.set(userId, match);
	setSidePresent(match.core, seat.seat.side, true);
	const presence = match.core.presence;
	if (presence !== undefined && presence.started) {
		print(`${LOG} матч #${match.id}: игрок вернулся: userId=${userId} сторона=${seat.seat.side}`);
		sendHello(match, seat);
	} else {
		remotes.state.FireClient(player, "waiting");
	}
}

/** Идёт ли у игрока матч этого режима: повторный ready тогда — просьба о полном снапшоте. */
function resendIfPlaying(player: Player, mode: MatchMode): boolean {
	const match = matchOfUser.get(player.UserId);
	if (match === undefined || matchOver(match) || match.core.mode !== mode) return false;
	const seat = seatOfPlayer(match, player);
	if (seat === undefined) return false;
	print(`${LOG} повторный ready, полный снапшот: userId=${player.UserId}`);
	sendHello(match, seat);
	return true;
}

function cancelSearch(session: Session): void {
	if (session.state !== "searching") return;
	const userId = session.player.UserId;
	session.state = "menu";
	session.entry = undefined;
	print(`${LOG} поиск соперника отменён: userId=${userId}`);
	// Если игрока успели захватить, запись матча тоже стирается: соперник получит «не пришёл».
	task.spawn(() => {
		const current = getStore();
		current.removeQueueEntry(userId);
		current.removeActive(userId);
	});
}

function startSolo(session: Session): void {
	const player = session.player;
	if (resendIfPlaying(player, "solo")) return;
	cancelSearch(session);
	leaveMatch(player, "новый матч", true);
	const core = createSoloMatch();
	const match = createMatch(core, undefined);
	addSeat(match, core.seats[0], player.UserId, player);
	session.state = "match";
	print(`${LOG} матч #${match.id} начат: режим=solo игроки=${userIds(match)} матчей=${matches.size()}`);
	sendHello(match, match.seats[0]);
}

/**
 * Только в Studio: атрибут Workspace `OsadaDebugPvpSide` = "player" | "ai" запускает PvP-матч
 * с одним человеком на этой стороне и воображаемым соперником — проверить сторону, поворот
 * карты, лимит времени и паузу без второго клиента.
 */
function debugPvpSide(): PlayerId | undefined {
	if (!RunService.IsStudio()) return undefined;
	const value = Workspace.GetAttribute("OsadaDebugPvpSide");
	if (value === "player" || value === "ai") return value;
	return undefined;
}

function startDebugPvp(session: Session, side: PlayerId): void {
	const player = session.player;
	const core = createPvpMatch([side]);
	applyDebugLimit(core);
	const other: PlayerId = side === "player" ? "ai" : "player";
	setSidePresent(core, side, true);
	setSidePresent(core, other, true);
	const grace = Workspace.GetAttribute("OsadaDebugGraceSec");
	if (core.presence !== undefined && typeIs(grace, "number") && grace > 0) core.presence.budgetSec[other] = grace;
	const match = createMatch(core, undefined);
	addSeat(match, core.seats[0], player.UserId, player);
	session.state = "match";
	print(`${LOG} матч #${match.id} создан: режим=pvp (отладка, один человек) игроки=${userIds(match)}`);
}

/**
 * Только в Studio: атрибут `OsadaDebugGhostWaitSec` кладёт в очередь запись несуществующего
 * игрока, вошедшего на столько секунд раньше, — проверить захват пары, экран ожидания и отмену
 * «соперник не пришёл» без второго клиента. `OsadaDebugGhostRating` задаёт его рейтинг.
 */
function putDebugGhost(current: MatchStore, entry: QueueEntry): void {
	if (!RunService.IsStudio()) return;
	const waitSec = Workspace.GetAttribute("OsadaDebugGhostWaitSec");
	if (!typeIs(waitSec, "number") || waitSec <= 0) return;
	if (Workspace.GetAttribute("OsadaDebugGhostClaims") === true) {
		// Призрак сам захватывает игрока, как это сделал бы ищущий другого сервера: отметка на
		// записи очереди и записи матча обоим. Проверяется путь захваченного игрока.
		const matchId = HttpService.GenerateGUID(false);
		const [ghostRecord, mine] = activeRecords(matchId, -1, "player", entry.userId, entry.joinedAtSec);
		current.claim(entry.userId, { matchId, by: -1, side: mine.side, atSec: entry.joinedAtSec });
		current.setActive(-1, ghostRecord);
		current.setActive(entry.userId, mine);
		print(`${LOG} отладка: призрак захватил игрока, матч=${matchId}`);
		return;
	}
	const rating = Workspace.GetAttribute("OsadaDebugGhostRating");
	const ghost: QueueEntry = {
		userId: -1,
		rating: typeIs(rating, "number") ? rating : entry.rating,
		joinedAtSec: entry.joinedAtSec - waitSec,
		claim: undefined,
	};
	current.putQueueEntry(ghost);
	print(`${LOG} отладка: в очереди призрак, рейтинг=${ghost.rating} ждёт=${waitSec}с`);
}

function failSearch(session: Session, why: string): void {
	if (!alive(session) || session.state !== "searching") return;
	const userId = session.player.UserId;
	warn(`${LOG} поиск соперника прерван (${why}): userId=${userId}`);
	toMenu(session, NOTICE.queueFailed);
	// Запись могла остаться в очереди: игрока в меню захватывать уже нельзя.
	task.spawn(() => getStore().removeQueueEntry(userId));
}

function findOpponent(session: Session): void {
	const player = session.player;
	if (resendIfPlaying(player, "pvp")) return;
	if (session.state === "searching") {
		remotes.state.FireClient(player, "searching");
		return;
	}
	leaveMatch(player, "новый матч", true);
	const side = debugPvpSide();
	if (side !== undefined) {
		startDebugPvp(session, side);
		return;
	}
	const entry: QueueEntry = { userId: player.UserId, rating: RATING.start, joinedAtSec: os.time(), claim: undefined };
	session.state = "searching";
	session.entry = entry;
	session.entryPutAtSec = os.time();
	print(`${LOG} поиск соперника: userId=${player.UserId} рейтинг=${entry.rating}`);
	remotes.state.FireClient(player, "searching");
	task.spawn(() => {
		const current = getStore();
		// Прежняя запись матча (сорванный телепорт, брошенный матч) мешала бы новому подбору.
		current.removeActive(entry.userId);
		if (session.entry !== entry) return;
		if (!current.putQueueEntry(entry)) {
			failSearch(session, "очередь недоступна");
			return;
		}
		putDebugGhost(current, entry);
		pollRequested = true;
	});
}

/**
 * Пара найдена — начать перевод ищущего в матч. Состояние меняется сразу, без ожидания
 * хранилища: с этого момента «Отмена» и новая партия отклоняются, а следующий опрос очереди не
 * начнёт второй перевод. `searching` — запись очереди, по которой шёл этот поиск: если игрок
 * за время ожидания отменил его, вышел или начал новый, перевода нет (возвращается false).
 */
function beginMatchTransfer(session: Session, searching: QueueEntry, record: ActiveRecord): boolean {
	if (!alive(session) || session.state !== "searching" || session.entry !== searching) return false;
	session.state = "transfer";
	session.transferKind = TRANSFER_TO_MATCH;
	session.transferRecord = record;
	session.transferAttempt = 1;
	session.entry = undefined;
	task.spawn(() => startTransfer(session, record));
	return true;
}

/**
 * Отправить найденного соперника в матч: телепорт (онлайн) или посадка на этом сервере.
 * Сессия уже в состоянии `transfer` — его ставит `beginMatchTransfer`.
 */
function startTransfer(session: Session, record: ActiveRecord): void {
	const current = getStore();
	current.removeQueueEntry(session.player.UserId);
	if (!alive(session) || session.state !== "transfer") return;
	if (!current.online) {
		session.record = record;
		attachToMatch(session, record);
		return;
	}
	sendToMatch(session, record);
}

/**
 * Захватить соперника (спека §7.1): отметка на его записи, затем на своей; обе стоят —
 * пишутся записи активного матча. Любой сбой откатывает сделанное.
 */
function tryClaim(session: Session, searching: QueueEntry, own: QueueEntry, opponent: QueueEntry, nowSec: number): void {
	const current = getStore();
	const userId = own.userId;
	const matchId = HttpService.GenerateGUID(false);
	const mySide: PlayerId = math.random() < 0.5 ? "player" : "ai";
	const [mine, theirs] = activeRecords(matchId, userId, mySide, opponent.userId, nowSec);
	const first = current.claim(opponent.userId, { matchId, by: userId, side: theirs.side, atSec: nowSec });
	if (!first.ok || first.value !== true) return;
	// В списке этого опроса соперник тоже занят: другой ищущий сервера его уже не выберет.
	opponent.claim = { matchId, by: userId, side: theirs.side, atSec: nowSec };
	const second = current.claim(userId, { matchId, by: userId, side: mySide, atSec: nowSec });
	if (!second.ok || second.value !== true) {
		current.clearClaim(opponent.userId, matchId);
		return;
	}
	own.claim = { matchId, by: userId, side: mySide, atSec: nowSec };
	if (!current.setActive(userId, mine) || !current.setActive(opponent.userId, theirs)) {
		warn(`${LOG} подбор: запись матча ${matchId} не удалась — захват снят`);
		current.removeActive(userId, matchId);
		current.removeActive(opponent.userId, matchId);
		current.clearClaim(opponent.userId, matchId);
		current.clearClaim(userId, matchId);
		return;
	}
	print(
		`${LOG} подбор: пара найдена матч=${matchId} ${userId}:${mySide} и ${opponent.userId}:${theirs.side} ` +
			`ожидание=${nowSec - own.joinedAtSec}с/${nowSec - opponent.joinedAtSec}с`,
	);
	// Захват ждал хранилище: игрок мог отменить поиск, выйти или начать новый поиск (тогда у
	// сессии уже другая запись очереди). Перевод начинается, только если поиск тот же.
	if (beginMatchTransfer(session, searching, mine)) return;
	// Его запись матча не нужна, соперник получит отмену «не пришёл».
	current.removeActive(userId, matchId);
}

/** Один опрос очереди на всех ищущих этого сервера (спека §7.1). */
function pollQueue(): void {
	const searchers: Session[] = [];
	for (const [, session] of sessions) {
		if (session.state === "searching" && session.entry !== undefined) searchers.push(session);
	}
	if (searchers.size() === 0) return;
	const current = getStore();
	const list = current.listQueue();
	if (!list.ok || list.value === undefined) {
		for (const session of searchers) failSearch(session, "очередь недоступна");
		return;
	}
	const entries = list.value;
	for (const session of searchers) {
		const entry = session.entry;
		if (entry === undefined || session.state !== "searching" || !alive(session)) continue;
		const userId = entry.userId;
		const nowSec = os.time();
		let own: QueueEntry | undefined;
		for (const item of entries) {
			if (item.userId === userId) own = item;
		}
		if (own === undefined) {
			// Запись могла не попасть в прочитанный диапазон или истечь.
			const single = current.getQueueEntry(userId);
			if (!single.ok) {
				failSearch(session, "очередь недоступна");
				continue;
			}
			own = single.value;
			if (own === undefined) {
				if (session.entry === entry) {
					current.putQueueEntry(entry);
					session.entryPutAtSec = nowSec;
				}
				continue;
			}
		}
		const claim = own.claim;
		if (claim !== undefined) {
			const active = current.getActive(userId);
			if (active.ok && active.value !== undefined && active.value.matchId === claim.matchId) {
				// Чтение записи ждало хранилище: перевод — только если поиск всё тот же.
				beginMatchTransfer(session, entry, active.value);
			} else if (active.ok && claimStale(claim, nowSec)) {
				warn(`${LOG} подбор: захват без матча снят: userId=${userId} матч=${claim.matchId}`);
				current.clearClaim(userId, claim.matchId);
			}
			continue;
		}
		if (nowSec - session.entryPutAtSec >= ENTRY_REFRESH_SEC) {
			// Продление без потери чужого захвата: запись меняется только пока свободна.
			session.entryPutAtSec = nowSec;
			current.touchQueueEntry(userId);
		}
		const opponent = pickOpponent(own, entries, nowSec);
		if (opponent !== undefined) tryClaim(session, entry, own, opponent, nowSec);
	}
}

function rejectCommand(player: Player, op: unknown, reason: string): void {
	metrics.rejected++;
	warn(`${LOG} команда отклонена: userId=${player.UserId} op=${tostring(op)} причина=${reason}`);
}

remotes.command.OnServerEvent.Connect((player, op, a, b, c, ids) => {
	// Лимит частоты — первым делом: он действует на любые сообщения, включая мусор и ready.
	let limiter = limiters.get(player.UserId);
	if (limiter === undefined) {
		limiter = createRateLimiter();
		limiters.set(player.UserId, limiter);
	}
	if (!allowCommand(limiter, os.clock())) {
		metrics.rejected++;
		// Одно предупреждение на окно, чтобы поток лишних команд не забивал лог.
		if (limiter.count === NET.commandsPerSec + 1) {
			warn(`${LOG} команды отбрасываются: userId=${player.UserId} причина=превышена частота`);
		}
		return;
	}
	if (!typeIs(op, "number") || !typeIs(a, "number") || !typeIs(b, "number") || !typeIs(c, "number")) {
		rejectCommand(player, op, "поля не числа");
		return;
	}
	const session = sessions.get(player.UserId);
	if (session === undefined || session.player !== player) {
		rejectCommand(player, op, "нет сессии");
		return;
	}
	if (op === OP.ready || op === OP.sync || op === OP.toLobby) {
		// У sync свой счётчик: щелчок в меню сразу после него не должен отбрасываться.
		const stamps = op === OP.sync ? lastSyncSec : lastReadySec;
		const now = os.clock();
		const last = stamps.get(player.UserId);
		if (last !== undefined && now - last < READY_COOLDOWN_SEC) {
			rejectCommand(player, op, "ready или sync чаще раза в секунду");
			return;
		}
		stamps.set(player.UserId, now);
		if (op === OP.sync) {
			// Клиент запустился: с этого момента ему можно слать состояние (спека §5.1).
			session.synced = true;
			pushSession(session);
			return;
		}
		if (!session.resolved || session.state === "loading" || session.state === "transfer") {
			rejectCommand(player, op, "игрок ещё не в меню");
			return;
		}
		if (op === OP.toLobby) {
			// С сервера матча после партии — на обычный сервер; локально это просто меню.
			leaveMatch(player, "в меню", true);
			task.spawn(() => returnToLobby(session, NOTICE.none, a === 1));
			return;
		}
		if (reservedServer) {
			// На сервере матча новых партий нет: игрок возвращается на обычный сервер.
			leaveMatch(player, "новый матч", true);
			task.spawn(() => returnToLobby(session, NOTICE.none, a === MODE_CODE.pvp));
			return;
		}
		if (a === MODE_CODE.pvp) findOpponent(session);
		else if (a === MODE_CODE.solo) startSolo(session);
		else rejectCommand(player, op, "неизвестный режим");
		return;
	}
	if (op === OP.cancelSearch) {
		cancelSearch(session);
		return;
	}
	const match = matchOfUser.get(player.UserId);
	const seat = match !== undefined ? seatOfPlayer(match, player) : undefined;
	if (match === undefined || seat === undefined) {
		rejectCommand(player, op, "нет матча");
		return;
	}
	// После исхода, на паузе и до прихода соперника команды молча отбрасываются.
	if (matchOver(match) || !matchRunning(match.core)) return;

	const cleanIds: number[] = [];
	if (ids !== undefined) {
		if (!typeIs(ids, "table")) {
			rejectCommand(player, op, "ids не массив");
			return;
		}
		for (const value of ids as unknown[]) {
			if (!typeIs(value, "number")) {
				rejectCommand(player, op, "id не число");
				return;
			}
			cleanIds.push(value);
			if (cleanIds.size() > NET.maxIdsPerCommand) break;
		}
	}

	const core = match.core;
	const result = decodeCommand(core.world, seat.seat.fog, seat.seat.side, op, a, b, c, cleanIds);
	if (result.command === undefined) {
		rejectCommand(player, op, result.reason ?? "?");
		return;
	}
	core.pending.push(result.command);
});

function replicate(match: ServerMatch, seat: ServerSeat): void {
	const player = seat.player;
	if (player === undefined) return;
	const core = match.core;
	const world = core.world;
	const side = seat.seat.side;
	const units = collectUnitRows(world, seat.seat.fog, seat.seat.view);
	const changes = collectBuildingChanges(world, seat.seat.fog, seat.seat.view);

	const total = units.rows.size() / NET.unitRowSize;
	// Пустой снапшот тоже отправляется одним пакетом: клиент видит, что связь жива.
	const packets = packetCount(units.rows);
	for (let index = 0; index < packets; index++) {
		const first = index * NET.unitsPerPacket;
		const count = math.min(NET.unitsPerPacket, total - first);
		const packet = packUnitRows(core.seq, units.rows, first, count, index === 0 ? units.towers : NO_TOWERS);
		remotes.snapshot.FireClient(player, packet);
		const bytes = buffer.len(packet);
		metrics.packets++;
		metrics.packetBytes += bytes;
		metrics.packetMaxBytes = math.max(metrics.packetMaxBytes, bytes);
	}

	// Время, армия, жилы, очереди и статистика: меняются редко, идут отдельным сообщением.
	const hud = collectHud(world, seat.seat.fog, seat.seat.view);
	if (!sameHud(seat.lastHud, hud)) {
		seat.lastHud = hud;
		remotes.state.FireClient(player, "hud", hud.timeSec, hud.army, hud.veins, hud.queues, hud.stats);
	}

	const gold = math.floor(world.gold[side]);
	const income = world.incomePerSec[side];
	const outcome = outcomeCode(match, side);
	const changed =
		seat.forceState ||
		changes.upserts.size() > 0 ||
		changes.removes.size() > 0 ||
		units.gone.size() > 0 ||
		gold !== seat.lastGold ||
		income !== seat.lastIncome ||
		outcome !== seat.lastOutcome;
	if (!changed) return;
	seat.forceState = false;
	seat.lastGold = gold;
	seat.lastIncome = income;
	seat.lastOutcome = outcome;
	remotes.state.FireClient(
		player,
		"state",
		core.seq,
		changes.upserts,
		changes.removes,
		units.gone,
		gold,
		income,
		outcome,
	);
}

function logFinished(match: ServerMatch): void {
	if (match.finished) return;
	match.finished = true;
	const world = match.core.world;
	const result = match.failed ? "ошибка" : world.winner === "draw" ? "ничья" : `победил ${world.winner}`;
	const stats = (side: PlayerId) =>
		`${side}: нанято=${world.stats[side].produced} потеряно=${world.stats[side].lost} ` +
		`потрачено=${math.floor(world.stats[side].goldSpent)}`;
	print(
		`${LOG} матч #${match.id} завершён: режим=${match.core.mode} игроки=${userIds(match)} исход=${result} ` +
			`время_партии=${string.format("%.0f", world.timeSec)}с ` +
			`длительность=${string.format("%.0f", os.clock() - match.startedAtSec)}с ` +
			`${stats("player")}; ${stats("ai")}`,
	);
}

/** Исход записан в лог, записи активного матча стёрты: вернуться в этот матч уже нельзя. */
function finishMatch(match: ServerMatch): void {
	if (match.finished) return;
	logFinished(match);
	if (match.matchId !== undefined) task.spawn(() => clearRecords(match));
}

/** Оба игрока пришли: партия началась (спека §7.1). */
function announceStart(match: ServerMatch): void {
	match.startAnnounced = true;
	match.startedAtSec = os.clock();
	print(`${LOG} матч #${match.id} начат: режим=${match.core.mode} игроки=${userIds(match)} матчей=${matches.size()}`);
	for (const seat of match.seats) sendHello(match, seat);
	const matchId = match.matchId;
	if (matchId === undefined) return;
	task.spawn(() => {
		const current = getStore();
		for (const seat of match.seats) current.markStarted(seat.userId, matchId);
	});
}

/** Матч отменён без исхода: соперник не пришёл или оба вышли (спека §7.1–7.2). */
function cancelMatch(match: ServerMatch): void {
	const presence = match.core.presence;
	const why = presence !== undefined && presence.status === "noShow" ? "соперник не пришёл" : "оба игрока вышли";
	print(`${LOG} матч #${match.id} отменён (${why}): игроки=${userIds(match)}`);
	match.finished = true;
	removeMatch(match);
	const present: Session[] = [];
	for (const seat of match.seats) {
		const player = seat.player;
		if (player === undefined) continue;
		seat.player = undefined;
		matchOfUser.delete(player.UserId);
		const session = sessions.get(player.UserId);
		if (session !== undefined) present.push(session);
	}
	task.spawn(() => {
		clearRecords(match);
		for (const session of present) returnToLobby(session, NOTICE.noShow, false);
	});
}

/** Только в Studio: `OsadaDebugOpponentAway` изображает выход воображаемого соперника. */
function applyDebugAbsence(match: ServerMatch): void {
	const core = match.core;
	if (match.matchId !== undefined || core.presence === undefined || !RunService.IsStudio()) return;
	if (match.seats.size() !== 1) return;
	const other: PlayerId = match.seats[0].seat.side === "player" ? "ai" : "player";
	setSidePresent(core, other, Workspace.GetAttribute("OsadaDebugOpponentAway") !== true);
}

/** Отсчёт паузы присутствующим: раз в секунду, и «resume», когда она кончилась. */
function reportPause(match: ServerMatch): void {
	const presence = match.core.presence;
	if (presence === undefined || !presence.started) return;
	const sec = presence.status === "paused" ? pauseSecondsLeft(presence) : -1;
	const resend = match.pauseResend && sec >= 0;
	match.pauseResend = false;
	if (sec === match.lastPauseSec && !resend) return;
	const resumed = sec < 0;
	if (sec !== match.lastPauseSec && (match.lastPauseSec < 0 || resumed)) {
		print(`${LOG} матч #${match.id}: ${resumed ? "пауза снята" : `пауза, осталось ${sec}с`}`);
	}
	match.lastPauseSec = sec;
	const absent = absentSide(presence);
	for (const seat of match.seats) {
		if (seat.player === undefined) continue;
		if (resumed) remotes.state.FireClient(seat.player, "resume");
		else remotes.state.FireClient(seat.player, "pause", absent !== undefined ? ownerCode(absent) : -1, sec);
	}
}

function tickMatch(match: ServerMatch, dt: number): void {
	const core = match.core;
	if (core.world.outcome === "playing") {
		applyDebugAbsence(match);
		advanceMatch(core, dt);
		if (matchCancelled(core)) {
			cancelMatch(match);
			return;
		}
		const presence = core.presence;
		if (presence !== undefined && presence.started && !match.startAnnounced) announceStart(match);
		reportPause(match);
		if (core.droppedSec - match.loggedDroppedSec >= 1) {
			warn(
				`${LOG} сервер не успевает: матч #${match.id} ` +
					`сброшено=${string.format("%.1f", core.droppedSec)}с симуляции`,
			);
			match.loggedDroppedSec = core.droppedSec;
		}
	} else {
		finishMatch(match);
		if (!hasPlayers(match)) {
			removeMatch(match);
			return;
		}
	}
	// До прихода соперника клиенту нечего показывать; на паузе снапшоты идут, чтобы юниты
	// не убирались у клиента как устаревшие.
	const started = core.presence === undefined || core.presence.started;
	if (started && snapshotDue(core, dt)) {
		for (const seat of match.seats) replicate(match, seat);
	}
}

RunService.Heartbeat.Connect((dt) => {
	const frameStart = os.clock();
	// Копия списка: матч может удалиться из него, пока идёт обход.
	for (const match of [...matches]) {
		if (match.failed) continue;
		// xpcall, а не try/catch: стек нужно снять в момент ошибки, пока он не размотан.
		const [ok, trace] = xpcall(
			() => tickMatch(match, dt),
			(err) => debug.traceback(tostring(err)),
		);
		if (!ok) {
			// Спека §8: матч останавливается, игрок получает исход «ошибка», стек — в лог.
			match.failed = true;
			warn(`${LOG} исключение в матче #${match.id} игроки=${userIds(match)}: ${tostring(trace)}`);
			finishMatch(match);
			for (const seat of match.seats) {
				if (seat.player === undefined) continue;
				remotes.state.FireClient(seat.player, "state", match.core.seq, [], [], [], 0, 0, OUTCOME_CODE.failed);
			}
		}
	}
	const frameSec = os.clock() - frameStart;

	metrics.elapsedSec += dt;
	metrics.frames++;
	metrics.tickSumSec += frameSec;
	metrics.tickMaxSec = math.max(metrics.tickMaxSec, frameSec);
	if (metrics.elapsedSec < METRICS_INTERVAL_SEC) return;

	if (matches.size() > 0) {
		let unitCount = 0;
		for (const match of matches) unitCount += match.core.world.units.size();
		const avgPacket = metrics.packets > 0 ? metrics.packetBytes / metrics.packets : 0;
		print(
			`${LOG} замер: матчей=${matches.size()} юнитов=${unitCount} ` +
				`тик ср=${string.format("%.2f", (metrics.tickSumSec / metrics.frames) * 1000)}мс ` +
				`макс=${string.format("%.2f", metrics.tickMaxSec * 1000)}мс ` +
				`пакет ср=${string.format("%.0f", avgPacket)}Б макс=${metrics.packetMaxBytes}Б ` +
				`пакетов/с=${string.format("%.1f", metrics.packets / metrics.elapsedSec)} ` +
				`отклонено=${metrics.rejected}`,
		);
	}
	metrics.elapsedSec = 0;
	metrics.frames = 0;
	metrics.tickSumSec = 0;
	metrics.tickMaxSec = 0;
	metrics.packets = 0;
	metrics.packetBytes = 0;
	metrics.packetMaxBytes = 0;
	metrics.rejected = 0;
});

// --- Игроки ---------------------------------------------------------------------------------

/**
 * Определить, что делать с пришедшим игроком (спека §7.1–7.2): посадить в матч этого сервера,
 * отправить на сервер его матча, вернуть на обычный сервер или показать меню. Ждёт хранилище.
 */
function resolveSession(session: Session): void {
	const player = session.player;
	const userId = player.UserId;
	const current = getStore();
	const data = joinTeleportData(player);
	const active = current.getActive(userId);
	if (!alive(session)) return;
	session.resolved = true;
	const record = active.value;
	if (record !== undefined) {
		if (hostsMatch(record, data)) {
			session.state = "match";
			session.record = record;
			pushSession(session);
			return;
		}
		if (!current.online) {
			// Матча в памяти сервера уже нет — запись осталась от него.
			current.removeActive(userId, record.matchId);
			toMenu(session, NOTICE.none);
			return;
		}
		if (data.osadaNotice === NOTICE.matchLost) {
			// Сервер матча сам отправил игрока сюда: матча на нём нет или он не смог прочитать
			// запись. Вести обратно по той же записи — ходить по кругу.
			print(`${LOG} матч ${record.matchId} потерян: userId=${userId} — запись стёрта, меню`);
			current.removeActive(userId, record.matchId);
			toMenu(session, NOTICE.matchLost);
			return;
		}
		print(`${LOG} игрок с активным матчем ${record.matchId}: userId=${userId} — на сервер матча`);
		sendToMatch(session, record);
		return;
	}
	if (current.online && reservedServer) {
		// На сервере матча без записи делать нечего. Запись не прочиталась — матч для игрока
		// потерян: обычный сервер сотрёт её и покажет меню, а не вернёт сюда.
		warn(`${LOG} игрок без записи на сервере матча: userId=${userId} прочитано=${active.ok} — на обычный сервер`);
		returnToLobby(session, active.ok ? NOTICE.none : NOTICE.matchLost, false);
		return;
	}
	if (!active.ok) warn(`${LOG} запись активного матча не прочитана: userId=${userId} — показываем меню`);
	session.requeue = data.osadaRequeue === true;
	const notice = data.osadaNotice;
	toMenu(session, notice !== undefined && notice > NOTICE.none && notice <= NOTICE.queueFailed ? notice : NOTICE.none);
}

function onPlayerAdded(player: Player): void {
	const session: Session = {
		player,
		synced: false,
		resolved: false,
		state: "loading",
		notice: NOTICE.none,
		transferKind: TRANSFER_TO_MATCH,
		requeue: false,
		record: undefined,
		entry: undefined,
		entryPutAtSec: 0,
		transferRecord: undefined,
		transferNotice: NOTICE.none,
		transferRequeue: false,
		transferAttempt: 0,
	};
	sessions.set(player.UserId, session);
	task.spawn(() => resolveSession(session));
}

Players.PlayerAdded.Connect(onPlayerAdded);
for (const player of Players.GetPlayers()) onPlayerAdded(player);

Players.PlayerRemoving.Connect((player) => {
	const userId = player.UserId;
	limiters.delete(userId);
	lastReadySec.delete(userId);
	lastSyncSec.delete(userId);
	const session = sessions.get(userId);
	if (session !== undefined && session.player === player) {
		sessions.delete(userId);
		if (session.state === "searching") {
			session.entry = undefined;
			task.spawn(() => getStore().removeQueueEntry(userId));
		}
	}
	leaveMatch(player, "вышел из игры", false);
});

// Телепорт сорвался после успешного вызова: игрок остался здесь — повторяем, затем меню.
onTeleportFailed((player, reason) => {
	const session = sessions.get(player.UserId);
	if (session !== undefined && session.player === player) retryTransfer(session, reason);
});

// --- Подбор ---------------------------------------------------------------------------------

task.spawn(() => {
	store = createMatchStore(reservedServer);
	let waitedSec = 0;
	while (true) {
		// Период опроса; свежая запись в очереди опрашивается сразу.
		const stepSec = task.wait(0.25);
		waitedSec += stepSec;
		if (waitedSec < QUEUE.pollSec && !pollRequested) continue;
		waitedSec = 0;
		pollRequested = false;
		const [ok, trace] = xpcall(pollQueue, (err) => debug.traceback(tostring(err)));
		if (!ok) warn(`${LOG} ошибка опроса очереди: ${tostring(trace)}`);
	}
});

// Сервер закрывается с незавершённым матчем: записи стираются, чтобы игроков не вело сюда.
game.BindToClose(() => {
	for (const match of [...matches]) {
		if (match.matchId === undefined || match.finished) continue;
		print(`${LOG} сервер закрывается: матч #${match.id} не завершён — записи стираются`);
		clearRecords(match);
	}
});

print(`${LOG} server started: ${reservedServer ? "сервер матча" : "обычный сервер"}`);

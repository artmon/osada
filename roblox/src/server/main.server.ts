// Сервер «Осады»: соло-матч на каждого игрока и PvP-матч на пару, тик симуляции, приём команд,
// репликация с фильтром тумана, данные интерфейса, замеры (спека .claude/roblox-port.md §5, §8).

import { allowCommand, createRateLimiter, decodeCommand, type RateLimiter } from "../shared/commands";
import { outcomeFor } from "game/simulation";
import type { PlayerId } from "game/types";
import {
	advanceMatch,
	createPvpMatch,
	createSoloMatch,
	snapshotDue,
	type MatchCore,
	type MatchMode,
	type MatchSeat,
} from "../shared/matchCore";
import { MODE_CODE, NET, OP, OUTCOME_CODE, outcomeCodeOf, ownerCode } from "../shared/protocol";
import {
	collectBuildingChanges,
	collectHud,
	collectUnitRows,
	createClientView,
	packetCount,
	sameHud,
	type HudData,
} from "../shared/replication";
import { createRemotes, packUnitRows } from "../shared/wire";

const Players = game.GetService("Players");
const RunService = game.GetService("RunService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const METRICS_INTERVAL_SEC = 10;
/** Выстрелы башен едут только с первым пакетом снапшота. */
const NO_TOWERS: number[] = [];
/** Не чаще одного ready (новый матч или полный снапшот) в секунду на игрока. */
const READY_COOLDOWN_SEC = 1;

/** Игрок в матче: его место в ядре и то, что ему уже отправлено. */
interface ServerSeat {
	player: Player;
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
	startedAtSec: number;
	/** Матч остановлен из-за исключения в симуляции. */
	failed: boolean;
	/** Исход уже записан в лог. */
	finished: boolean;
	loggedDroppedSec: number;
}

// Аватара нет: игрок управляет армией через камеру (спека §6.1).
Players.CharacterAutoLoads = false;

const remotes = createRemotes();
const matches: ServerMatch[] = [];
/** userId → матч, в котором у игрока есть место. */
const matchOfUser = new Map<number, ServerMatch>();
/**
 * Игрок, ждущий соперника. До очереди и отдельных серверов (этап R6) пара собирается из двух
 * игроков одного сервера — этого достаточно для локальной проверки двумя клиентами.
 */
let waiting: Player | undefined;
let nextMatchId = 1;
/** Ограничение частоты — на игрока, а не на матч: новый матч его не обнуляет. */
const limiters = new Map<number, RateLimiter>();
const lastReadySec = new Map<number, number>();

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

function userIds(match: ServerMatch): string {
	const ids: string[] = [];
	for (const seat of match.seats) ids.push(`${seat.player.UserId}:${seat.seat.side}`);
	return ids.size() > 0 ? ids.join(",") : "-";
}

function seatOfPlayer(match: ServerMatch, player: Player): ServerSeat | undefined {
	for (const seat of match.seats) {
		if (seat.player === player) return seat;
	}
	return undefined;
}

function outcomeCode(match: ServerMatch, side: PlayerId): number {
	if (match.failed) return OUTCOME_CODE.failed;
	return outcomeCodeOf(outcomeFor(match.core.world.winner, side));
}

function sendHello(match: ServerMatch, seat: ServerSeat): void {
	// Клиент начинает с чистого листа: сбрасываем то, что считали ему известным.
	seat.seat.view = createClientView(seat.seat.side);
	seat.forceState = true;
	seat.lastHud = undefined;
	remotes.state.FireClient(
		seat.player,
		"hello",
		ownerCode(seat.seat.side),
		match.core.mode === "pvp" ? MODE_CODE.pvp : MODE_CODE.solo,
		match.core.world.limitSec ?? 0,
	);
}

function removeMatch(match: ServerMatch): void {
	const index = matches.indexOf(match);
	if (index >= 0) matches.remove(index);
}

/**
 * Игрок покидает матч (вышел из игры или начал новый). В идущем PvP это сдача: пауза и
 * переподключение появятся на этапе R6. Матч без игроков удаляется.
 */
function leaveMatch(player: Player, reason: string): void {
	const match = matchOfUser.get(player.UserId);
	if (match === undefined) return;
	matchOfUser.delete(player.UserId);
	const seat = seatOfPlayer(match, player);
	if (seat === undefined) return;
	match.seats.remove(match.seats.indexOf(seat));
	const world = match.core.world;
	if (!match.failed && world.outcome === "playing") {
		if (match.core.mode === "pvp" && match.seats.size() > 0) {
			match.core.pending.push({ type: "surrender", player: seat.seat.side });
			print(`${LOG} матч #${match.id}: игрок ушёл (${reason}), засчитана сдача: userId=${player.UserId} сторона=${seat.seat.side}`);
		} else {
			print(
				`${LOG} матч #${match.id} закрыт (${reason}): userId=${player.UserId} ` +
					`время_партии=${string.format("%.0f", world.timeSec)}с`,
			);
		}
	}
	if (match.seats.size() === 0) removeMatch(match);
}

function createMatch(core: MatchCore, players: Player[]): ServerMatch {
	const match: ServerMatch = {
		id: nextMatchId++,
		core,
		seats: [],
		startedAtSec: os.clock(),
		failed: false,
		finished: false,
		loggedDroppedSec: 0,
	};
	for (let i = 0; i < players.size(); i++) {
		match.seats.push({
			player: players[i],
			seat: core.seats[i],
			forceState: true,
			lastGold: -1,
			lastIncome: -1,
			lastOutcome: -1,
			lastHud: undefined,
		});
		matchOfUser.set(players[i].UserId, match);
	}
	matches.push(match);
	print(`${LOG} матч #${match.id} начат: режим=${core.mode} игроки=${userIds(match)} матчей=${matches.size()}`);
	for (const seat of match.seats) sendHello(match, seat);
	return match;
}

/** Идёт ли у игрока матч этого режима: повторный ready тогда — просьба о полном снапшоте. */
function resendIfPlaying(player: Player, mode: MatchMode): boolean {
	const match = matchOfUser.get(player.UserId);
	if (match === undefined || match.failed || match.core.mode !== mode) return false;
	if (match.core.world.outcome !== "playing") return false;
	const seat = seatOfPlayer(match, player);
	if (seat === undefined) return false;
	print(`${LOG} повторный ready, полный снапшот: userId=${player.UserId}`);
	sendHello(match, seat);
	return true;
}

function cancelSearch(player: Player): void {
	if (waiting !== player) return;
	waiting = undefined;
	print(`${LOG} поиск соперника отменён: userId=${player.UserId}`);
}

function startSolo(player: Player): void {
	if (resendIfPlaying(player, "solo")) return;
	cancelSearch(player);
	leaveMatch(player, "новый матч");
	createMatch(createSoloMatch(), [player]);
}

/**
 * Только в Studio: атрибут Workspace `OsadaDebugPvpSide` = "player" | "ai" запускает PvP-матч
 * с одним человеком на этой стороне и пустой второй — проверить сторону и поворот карты без
 * второго клиента. `OsadaDebugLimitSec` укорачивает лимит времени.
 */
function debugPvpSide(): PlayerId | undefined {
	if (!RunService.IsStudio()) return undefined;
	const value = Workspace.GetAttribute("OsadaDebugPvpSide");
	if (value === "player" || value === "ai") return value;
	return undefined;
}

function startPvp(first: Player, second: Player | undefined, sides: PlayerId[]): void {
	const core = createPvpMatch(sides);
	if (RunService.IsStudio()) {
		const limit = Workspace.GetAttribute("OsadaDebugLimitSec");
		if (typeIs(limit, "number") && limit > 0) core.world.limitSec = limit;
	}
	createMatch(core, second !== undefined ? [first, second] : [first]);
}

function findOpponent(player: Player): void {
	if (resendIfPlaying(player, "pvp")) return;
	leaveMatch(player, "новый матч");
	const side = debugPvpSide();
	if (side !== undefined) {
		cancelSearch(player);
		startPvp(player, undefined, [side]);
		return;
	}
	if (waiting !== undefined && waiting !== player && waiting.Parent !== undefined) {
		const opponent = waiting;
		waiting = undefined;
		// Кто ждал дольше, играет за сторону 'player'; второй видит карту повёрнутой.
		startPvp(opponent, player, ["player", "ai"]);
		return;
	}
	waiting = player;
	print(`${LOG} поиск соперника: userId=${player.UserId}`);
	remotes.state.FireClient(player, "searching");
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
	if (op === OP.ready) {
		const now = os.clock();
		const last = lastReadySec.get(player.UserId);
		if (last !== undefined && now - last < READY_COOLDOWN_SEC) {
			rejectCommand(player, op, "ready чаще раза в секунду");
			return;
		}
		lastReadySec.set(player.UserId, now);
		if (a === MODE_CODE.pvp) findOpponent(player);
		else if (a === MODE_CODE.solo) startSolo(player);
		else rejectCommand(player, op, "неизвестный режим");
		return;
	}
	if (op === OP.cancelSearch) {
		cancelSearch(player);
		return;
	}
	const match = matchOfUser.get(player.UserId);
	const seat = match !== undefined ? seatOfPlayer(match, player) : undefined;
	if (match === undefined || seat === undefined) {
		rejectCommand(player, op, "нет матча");
		return;
	}
	if (match.failed || match.core.world.outcome !== "playing") return;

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
		remotes.snapshot.FireClient(seat.player, packet);
		const bytes = buffer.len(packet);
		metrics.packets++;
		metrics.packetBytes += bytes;
		metrics.packetMaxBytes = math.max(metrics.packetMaxBytes, bytes);
	}

	// Время, армия, жилы, очереди и статистика: меняются редко, идут отдельным сообщением.
	const hud = collectHud(world, seat.seat.fog, seat.seat.view);
	if (!sameHud(seat.lastHud, hud)) {
		seat.lastHud = hud;
		remotes.state.FireClient(seat.player, "hud", hud.timeSec, hud.army, hud.veins, hud.queues, hud.stats);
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
		seat.player,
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

function tickMatch(match: ServerMatch, dt: number): void {
	const core = match.core;
	if (core.world.outcome === "playing") {
		advanceMatch(core, dt);
		if (core.droppedSec - match.loggedDroppedSec >= 1) {
			warn(
				`${LOG} сервер не успевает: матч #${match.id} ` +
					`сброшено=${string.format("%.1f", core.droppedSec)}с симуляции`,
			);
			match.loggedDroppedSec = core.droppedSec;
		}
	} else {
		logFinished(match);
	}
	if (snapshotDue(core, dt)) {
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
			logFinished(match);
			for (const seat of match.seats) {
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

Players.PlayerRemoving.Connect((player) => {
	limiters.delete(player.UserId);
	lastReadySec.delete(player.UserId);
	cancelSearch(player);
	leaveMatch(player, "вышел из игры");
});

print(`${LOG} server started`);

// Сервер «Осады»: соло-матч на каждого игрока, тик симуляции, приём команд,
// репликация с фильтром тумана, данные интерфейса, замеры (спека .claude/roblox-port.md §5, §8).

import { allowCommand, createRateLimiter, decodeCommand, type RateLimiter } from "../shared/commands";
import { advanceMatch, createSoloMatch, snapshotDue, type MatchCore } from "../shared/matchCore";
import { NET, OP, OUTCOME_CODE, ownerCode } from "../shared/protocol";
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

const LOG = "[Osada]";
const METRICS_INTERVAL_SEC = 10;
/** Выстрелы башен едут только с первым пакетом снапшота. */
const NO_TOWERS: number[] = [];
/** Не чаще одного ready (новый матч или полный снапшот) в секунду на игрока. */
const READY_COOLDOWN_SEC = 1;

interface ServerMatch {
	core: MatchCore;
	player: Player;
	startedAtSec: number;
	/** Матч остановлен из-за исключения в симуляции. */
	failed: boolean;
	/** Исход уже записан в лог. */
	finished: boolean;
	/** Отправить надёжное состояние, даже если ничего не изменилось (после hello). */
	forceState: boolean;
	lastGold: number;
	lastIncome: number;
	lastOutcome: number;
	/** Последние отправленные данные интерфейса: «hud» уходит только при изменениях. */
	lastHud: HudData | undefined;
	loggedDroppedSec: number;
}

// Аватара нет: игрок управляет армией через камеру (спека §6.1).
Players.CharacterAutoLoads = false;

const remotes = createRemotes();
const matches = new Map<number, ServerMatch>();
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

function outcomeCode(match: ServerMatch): number {
	if (match.failed) return OUTCOME_CODE.failed;
	const outcome = match.core.world.outcome;
	if (outcome === "victory") return OUTCOME_CODE.victory;
	if (outcome === "defeat") return OUTCOME_CODE.defeat;
	return OUTCOME_CODE.playing;
}

function sendHello(match: ServerMatch): void {
	// Клиент начинает с чистого листа: сбрасываем то, что считали ему известным.
	match.core.view = createClientView(match.core.side);
	match.forceState = true;
	match.lastHud = undefined;
	remotes.state.FireClient(match.player, "hello", ownerCode(match.core.side));
}

function startMatch(player: Player): void {
	const existing = matches.get(player.UserId);
	if (existing !== undefined && !existing.failed && existing.core.world.outcome === "playing") {
		print(`${LOG} повторный ready, полный снапшот: userId=${player.UserId}`);
		sendHello(existing);
		return;
	}
	const match: ServerMatch = {
		core: createSoloMatch(),
		player,
		startedAtSec: os.clock(),
		failed: false,
		finished: false,
		forceState: true,
		lastGold: -1,
		lastIncome: -1,
		lastOutcome: -1,
		lastHud: undefined,
		loggedDroppedSec: 0,
	};
	matches.set(player.UserId, match);
	print(`${LOG} матч начат: режим=соло userId=${player.UserId} матчей=${matches.size()}`);
	sendHello(match);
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
		startMatch(player);
		return;
	}
	const match = matches.get(player.UserId);
	if (match === undefined) {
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
	const result = decodeCommand(core.world, core.fog, core.side, op, a, b, c, cleanIds);
	if (result.command === undefined) {
		rejectCommand(player, op, result.reason ?? "?");
		return;
	}
	core.pending.push(result.command);
});

function replicate(match: ServerMatch): void {
	const core = match.core;
	const world = core.world;
	const units = collectUnitRows(world, core.fog, core.view);
	const changes = collectBuildingChanges(world, core.fog, core.view);

	const total = units.rows.size() / NET.unitRowSize;
	// Пустой снапшот тоже отправляется одним пакетом: клиент видит, что связь жива.
	const packets = packetCount(units.rows);
	for (let index = 0; index < packets; index++) {
		const first = index * NET.unitsPerPacket;
		const count = math.min(NET.unitsPerPacket, total - first);
		const packet = packUnitRows(core.seq, units.rows, first, count, index === 0 ? units.towers : NO_TOWERS);
		remotes.snapshot.FireClient(match.player, packet);
		const bytes = buffer.len(packet);
		metrics.packets++;
		metrics.packetBytes += bytes;
		metrics.packetMaxBytes = math.max(metrics.packetMaxBytes, bytes);
	}

	// Время, армия, жилы, очереди и статистика: меняются редко, идут отдельным сообщением.
	const hud = collectHud(world, core.fog, core.view);
	if (!sameHud(match.lastHud, hud)) {
		match.lastHud = hud;
		remotes.state.FireClient(match.player, "hud", hud.timeSec, hud.army, hud.veins, hud.queues, hud.stats);
	}

	const gold = math.floor(world.gold[core.side]);
	const income = world.incomePerSec[core.side];
	const outcome = outcomeCode(match);
	const changed =
		match.forceState ||
		changes.upserts.size() > 0 ||
		changes.removes.size() > 0 ||
		units.gone.size() > 0 ||
		gold !== match.lastGold ||
		income !== match.lastIncome ||
		outcome !== match.lastOutcome;
	if (!changed) return;
	match.forceState = false;
	match.lastGold = gold;
	match.lastIncome = income;
	match.lastOutcome = outcome;
	remotes.state.FireClient(
		match.player,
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
	const outcome = match.failed ? "ошибка" : world.outcome;
	print(
		`${LOG} матч завершён: режим=соло userId=${match.player.UserId} исход=${outcome} ` +
			`время_партии=${string.format("%.0f", world.timeSec)}с ` +
			`длительность=${string.format("%.0f", os.clock() - match.startedAtSec)}с ` +
			`нанято=${world.stats.produced} потеряно=${world.stats.lost} потрачено=${math.floor(world.stats.goldSpent)}`,
	);
}

function tickMatch(match: ServerMatch, dt: number): void {
	const core = match.core;
	if (core.world.outcome === "playing") {
		advanceMatch(core, dt);
		if (core.droppedSec - match.loggedDroppedSec >= 1) {
			warn(
				`${LOG} сервер не успевает: userId=${match.player.UserId} ` +
					`сброшено=${string.format("%.1f", core.droppedSec)}с симуляции`,
			);
			match.loggedDroppedSec = core.droppedSec;
		}
	} else {
		logFinished(match);
	}
	if (snapshotDue(core, dt)) replicate(match);
}

RunService.Heartbeat.Connect((dt) => {
	const frameStart = os.clock();
	for (const [, match] of matches) {
		if (match.failed) continue;
		// xpcall, а не try/catch: стек нужно снять в момент ошибки, пока он не размотан.
		const [ok, trace] = xpcall(
			() => tickMatch(match, dt),
			(err) => debug.traceback(tostring(err)),
		);
		if (!ok) {
			// Спека §8: матч останавливается, игрок получает исход «ошибка», стек — в лог.
			match.failed = true;
			warn(`${LOG} исключение в матче userId=${match.player.UserId}: ${tostring(trace)}`);
			logFinished(match);
			remotes.state.FireClient(match.player, "state", match.core.seq, [], [], [], 0, 0, OUTCOME_CODE.failed);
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
		for (const [, match] of matches) unitCount += match.core.world.units.size();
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
	const match = matches.get(player.UserId);
	if (match === undefined) return;
	matches.delete(player.UserId);
	if (!match.finished) {
		print(
			`${LOG} матч закрыт (игрок вышел): userId=${player.UserId} ` +
				`время_партии=${string.format("%.0f", match.core.world.timeSec)}с матчей=${matches.size()}`,
		);
	}
});

print(`${LOG} server started`);

// Телепорт между обычным сервером и сервером матча (спека .claude/roblox-port.md §7.1).
// Зарезервированный сервер задаётся GUID в TeleportOptions.ReservedServerId: первый телепорт с
// новым id создаёт сервер, следующие ведут на него же.

import { QUEUE } from "../shared/matchmaking";

const TeleportService = game.GetService("TeleportService");

const LOG = "[Osada]";

/** Данные телепорта видны клиенту: по ним ничего не решается, кроме сообщений и удобств. */
export interface OsadaTeleportData {
	/** Id матча — в Studio по нему сверяется сервер матча (там PrivateServerId пуст). */
	osadaMatch?: string;
	/** Код сообщения для меню (`NOTICE`). */
	osadaNotice?: number;
	/** Сразу искать нового соперника. */
	osadaRequeue?: boolean;
}

function teleport(player: Player, what: string, options: TeleportOptions): boolean {
	let lastError = "";
	for (let i = 1; i <= QUEUE.attempts; i++) {
		if (player.Parent === undefined) return false;
		const [ok, result] = pcall(() => TeleportService.TeleportAsync(game.PlaceId, [player], options));
		if (ok) {
			print(`${LOG} телепорт (${what}): userId=${player.UserId} попытка=${i}`);
			return true;
		}
		lastError = tostring(result);
		if (i < QUEUE.attempts) task.wait(QUEUE.retryPauseSec);
	}
	warn(`${LOG} телепорт (${what}) не удался за ${QUEUE.attempts} попытки: userId=${player.UserId} ${lastError}`);
	return false;
}

/** На сервер матча. Вызов ждёт ответа сервиса. */
export function teleportToMatch(player: Player, matchId: string): boolean {
	const options = new Instance("TeleportOptions");
	options.ReservedServerId = matchId;
	const data: OsadaTeleportData = { osadaMatch: matchId };
	options.SetTeleportData(data as unknown as TeleportData);
	return teleport(player, `матч ${matchId}`, options);
}

/** На обычный сервер игры. */
export function teleportToLobby(player: Player, notice: number, requeue: boolean): boolean {
	const options = new Instance("TeleportOptions");
	const data: OsadaTeleportData = { osadaNotice: notice, osadaRequeue: requeue };
	options.SetTeleportData(data as unknown as TeleportData);
	return teleport(player, "обычный сервер", options);
}

/** Данные телепорта, с которыми игрок пришёл на этот сервер. */
export function joinTeleportData(player: Player): OsadaTeleportData {
	const [ok, info] = pcall(() => player.GetJoinData());
	if (!ok || info === undefined) return {};
	const raw = info.TeleportData as unknown;
	if (!typeIs(raw, "table")) return {};
	const data = raw as { osadaMatch?: unknown; osadaNotice?: unknown; osadaRequeue?: unknown };
	return {
		osadaMatch: typeIs(data.osadaMatch, "string") ? data.osadaMatch : undefined,
		osadaNotice: typeIs(data.osadaNotice, "number") ? data.osadaNotice : undefined,
		osadaRequeue: data.osadaRequeue === true,
	};
}

/**
 * Телепорт начался, но сорвался уже после успешного вызова: Roblox сообщает об этом событием.
 * `onFailed` возвращает игрока в понятное состояние (меню с сообщением).
 */
export function onTeleportFailed(onFailed: (player: Player, reason: string) => void): void {
	TeleportService.TeleportInitFailed.Connect((player, result, message) => {
		warn(`${LOG} телепорт сорван: userId=${player.UserId} результат=${result.Name} ${message}`);
		onFailed(player, result.Name);
	});
}

// Клиент «Осады» (спека .claude/roblox-port.md §6): местность, камера, приём состояния и
// снапшотов, отрисовка юнитов и построек, туман, ввод, HUD, меню и экран итога.

import { MAP_LAYOUT } from "game/constants";
import { createFogGrid, recomputeFog, type FogGrid } from "game/fog";
import { createMap } from "game/map";
import type { PlayerId } from "game/types";
import { MAP_STUDS, VIEW } from "../shared/cameraMath";
import {
	applyHud,
	applySnapshotRows,
	applyTowerShots,
	applyState,
	buildFogSource,
	createClientStore,
	dropStaleUnits,
	type ClientStore,
} from "../shared/clientState";
import { cancelRecruitArgs, createSelection, recruitArgs } from "../shared/hudModel";
import { OP, OUTCOME_CODE, ownerOfCode } from "../shared/protocol";
import { STRINGS, type Locale } from "../shared/strings";
import { unpackUnitRows, waitForRemotes } from "../shared/wire";
import { CameraController } from "./camera";
import { EntityView } from "./entities";
import { FxView } from "./fx";
import { SoundBoard } from "./sound";
import { enemyNearCastle } from "../shared/fxModel";
import { FogView } from "./fogView";
import { makeScreenGui, refreshScales, setClickHandler } from "./gui";
import { Hud } from "./hud";
import { InputController } from "./input";
import { Minimap } from "./minimap";
import { Overlays } from "./overlays";
import { Screens } from "./screens";
import { buildTerrain } from "./terrain";

const LocalizationService = game.GetService("LocalizationService");
const Players = game.GetService("Players");
const RunService = game.GetService("RunService");
const StarterGui = game.GetService("StarterGui");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const FOG_INTERVAL_SEC = 0.2;
const HUD_INTERVAL_SEC = 0.1;
/** Сервер принимает ready не чаще раза в секунду — повтор, если ответа нет. */
const READY_RETRY_SEC = 2;

// --- Мир ----------------------------------------------------------------------------------

const worldFolder = new Instance("Folder");
worldFolder.Name = "OsadaWorld";
worldFolder.Parent = Workspace;

const map = createMap();
const terrain = buildTerrain(worldFolder);
const fogView = new FogView(worldFolder, terrain);
// До начала партии вся карта под туманом: за меню не видно ни леса, ни жил.
fogView.apply(createFogGrid(map, "player"));
const entities = new EntityView(worldFolder);
const sound = new SoundBoard();
const fx = new FxView(worldFolder, (id, nowSec) => sound.play(id, nowSec));
setClickHandler(() => sound.play("tick", os.clock()));
/** Первую секунду партии «юнит готов» молчит: стартовый снапшот — не найм. */
const ARRIVAL_GRACE_SEC = 1;
let matchStartedAtSec = 0;
const overlays = new Overlays(worldFolder);

function castleFocus(owner: PlayerId): Vector2 {
	const castle = MAP_LAYOUT.bases[owner].castle;
	return new Vector2(
		(castle.col + castle.cols / 2) * VIEW.studsPerTile,
		(castle.row + castle.rows / 2) * VIEW.studsPerTile,
	);
}

const startFocus = castleFocus("player");
const cameraController = new CameraController(startFocus.X, startFocus.Y);

let store: ClientStore | undefined;
let fog: FogGrid | undefined;
let fogTimerSec = 0;
let hudTimerSec = 0;
let hudDirty = true;
let snapshotErrors = 0;
let renderErrors = 0;
let outcomeShown = false;
/** Когда отправлен ready, на который ещё нет ответа; undefined — не ждём. */
let readySentAtSec: number | undefined;

// --- Интерфейс ----------------------------------------------------------------------------

// Системные панели Roblox не нужны: аватара и инвентаря нет, цифры заняты отрядами.
// Окно чата лежит поверх левой части поля и перехватывает щелчки (проверка R2 в Studio);
// в соло он не нужен, для PvP вернётся отдельным решением (этап R5).
task.spawn(() => {
	for (let attempt = 0; attempt < 10; attempt++) {
		const [ok] = pcall(() => {
			StarterGui.SetCoreGuiEnabled(Enum.CoreGuiType.Backpack, false);
			StarterGui.SetCoreGuiEnabled(Enum.CoreGuiType.PlayerList, false);
			StarterGui.SetCoreGuiEnabled(Enum.CoreGuiType.Health, false);
			StarterGui.SetCoreGuiEnabled(Enum.CoreGuiType.EmotesMenu, false);
			StarterGui.SetCoreGuiEnabled(Enum.CoreGuiType.Chat, false);
		});
		if (ok) return;
		task.wait(0.5);
	}
	warn(`${LOG} не удалось скрыть системные панели Roblox`);
});

const locale: Locale = string.sub(LocalizationService.RobloxLocaleId, 1, 2) === "ru" ? "ru" : "en";
const strings = STRINGS[locale];

const remotes = waitForRemotes();
const playerGui = Players.LocalPlayer.WaitForChild("PlayerGui");
const hudGui = makeScreenGui("OsadaHud", 10, playerGui);
const screensGui = makeScreenGui("OsadaScreens", 20, playerGui);

const selection = createSelection();

function send(args: number[], ids: number[]): void {
	remotes.command.FireServer(args[0], args[1], args[2], args[3], ids);
}

function requestMatch(): void {
	readySentAtSec = os.clock();
	screens.setConnecting();
	remotes.command.FireServer(OP.ready, 0, 0, 0, []);
}

const screens: Screens = new Screens(screensGui, strings, {
	startSolo: () => requestMatch(),
	confirmSurrender: () => send([OP.surrender, 0, 0, 0], []),
});

function playing(): boolean {
	return store !== undefined && store.outcome === OUTCOME_CODE.playing;
}

const hud: Hud = new Hud(hudGui, strings, {
	recruit: (unitType, buildingId) => send(recruitArgs(unitType, buildingId), []),
	cancelRecruit: (slot, buildingId) => send(cancelRecruitArgs(slot, buildingId), []),
	startPlacement: (kind) => input.startPlacement(kind),
	demolish: (buildingId) => send([OP.demolish, buildingId, 0, 0], []),
	surrender: () => {
		if (playing()) screens.showConfirm(true);
	},
});

const minimap = new Minimap(hud.dock, (x, z) => cameraController.focusOn(x, z));

const input: InputController = new InputController(
	{
		map,
		selection,
		overlays,
		getStore: () => store,
		getFog: () => fog,
		send,
		isBlocked: () => !playing() || screens.isBlocking(),
		minimapDragging: () => minimap.isDragging(),
		onChanged: () => {
			hudDirty = true;
		},
	},
	hudGui,
);

screens.showMenu(true);

// --- Сеть ---------------------------------------------------------------------------------

const snapshotRows: number[] = [];
const snapshotTowers: number[] = [];

function outcomeName(outcome: number): string {
	if (outcome === OUTCOME_CODE.victory) return "победа";
	if (outcome === OUTCOME_CODE.defeat) return "поражение";
	if (outcome === OUTCOME_CODE.failed) return "ошибка сервера";
	return "идёт";
}

remotes.state.OnClientEvent.Connect((...args: unknown[]) => {
	const kind = args[0];
	if (kind === "hello") {
		const owner = ownerOfCode(args[1] as number);
		store = createClientStore(owner);
		fog = createFogGrid(map, owner);
		fogTimerSec = 0;
		hudDirty = true;
		outcomeShown = false;
		readySentAtSec = undefined;
		entities.clear();
		fx.clear();
		matchStartedAtSec = os.clock();
		fogView.reset();
		minimap.reset();
		input.reset();
		screens.showMenu(false);
		screens.showHelp(false);
		screens.showConfirm(false);
		screens.showOutcome(undefined);
		hud.setVisible(true);
		const focus = castleFocus(owner);
		cameraController.focusOn(focus.X, focus.Y);
		print(`${LOG} матч начат: сторона=${owner} язык=${locale}`);
		return;
	}
	if (store === undefined) return;
	if (kind === "hud") {
		applyHud(store, args[1] as number, args[2] as number, args[3] as number[], args[4] as number[], args[5] as number[]);
		hudDirty = true;
		return;
	}
	if (kind !== "state") return;
	const before = store.outcome;
	applyState(
		store,
		args[1] as number,
		args[2] as number[],
		args[3] as number[],
		args[4] as number[],
		args[5] as number,
		args[6] as number,
		args[7] as number,
	);
	hudDirty = true;
	if (store.outcome !== before) print(`${LOG} исход матча: ${outcomeName(store.outcome)}`);
});

remotes.snapshot.OnClientEvent.Connect((packet: unknown) => {
	if (store === undefined) return;
	if (!typeIs(packet, "buffer")) return;
	const seq = unpackUnitRows(packet, snapshotRows, snapshotTowers);
	if (seq < 0) {
		snapshotErrors++;
		if (snapshotErrors === 1) warn(`${LOG} битый пакет снапшота (${buffer.len(packet)} Б)`);
		return;
	}
	const nowSec = os.clock();
	applySnapshotRows(store, seq, snapshotRows, nowSec);
	applyTowerShots(store, seq, snapshotTowers, nowSec);
});

// --- Кадр ---------------------------------------------------------------------------------

/** Границы видимой земли (стады): по углам экрана, для рамки на миникарте. */
function viewBounds(): [Vector2, Vector2] {
	const camera = Workspace.CurrentCamera;
	let minX = 0;
	let minZ = 0;
	let maxX = MAP_STUDS.width;
	let maxZ = MAP_STUDS.depth;
	if (camera !== undefined) {
		const size = camera.ViewportSize;
		let first = true;
		for (const corner of [new Vector2(0, 0), new Vector2(size.X, 0), new Vector2(0, size.Y), new Vector2(size.X, size.Y)]) {
			const ray = camera.ViewportPointToRay(corner.X, corner.Y);
			if (ray.Direction.Y > -0.001) continue;
			const point = ray.Origin.add(ray.Direction.mul(-ray.Origin.Y / ray.Direction.Y));
			if (first) {
				first = false;
				minX = point.X;
				maxX = point.X;
				minZ = point.Z;
				maxZ = point.Z;
			} else {
				minX = math.min(minX, point.X);
				maxX = math.max(maxX, point.X);
				minZ = math.min(minZ, point.Z);
				maxZ = math.max(maxZ, point.Z);
			}
		}
	}
	return [new Vector2(minX, minZ), new Vector2(maxX, maxZ)];
}

let lastViewport = new Vector2(0, 0);

RunService.RenderStepped.Connect((dt) => {
	cameraController.update(dt);

	const camera = Workspace.CurrentCamera;
	if (camera !== undefined && camera.ViewportSize !== lastViewport) {
		lastViewport = camera.ViewportSize;
		refreshScales();
		hud.layoutTop();
	}

	const now = os.clock();
	if (readySentAtSec !== undefined && now - readySentAtSec > READY_RETRY_SEC) {
		warn(`${LOG} сервер не ответил на ready за ${READY_RETRY_SEC} с — повтор`);
		requestMatch();
	}

	const current = store;
	const grid = fog;
	const [ok, err] = pcall(() => {
		input.update();
		overlays.update(current, selection, now, dt);
		if (current === undefined || grid === undefined) return;

		// Эффекты читают состояние юнитов до того, как отрисовка заберёт очередь погибших.
		fx.update(current, now, dt);
		entities.sync(current, now);
		if (current.arrivals > 0) {
			if (now - matchStartedAtSec > ARRIVAL_GRACE_SEC) sound.play("unitReady", now);
			current.arrivals = 0;
		}
		fogTimerSec -= dt;
		if (fogTimerSec <= 0) {
			fogTimerSec = FOG_INTERVAL_SEC;
			dropStaleUnits(current, now);
			recomputeFog(buildFogSource(current, map), grid);
			fogView.apply(grid);
			minimap.updateSlow(current, grid);
			if (current.outcome === OUTCOME_CODE.playing && enemyNearCastle(current)) sound.play("alert", now);
		}
		const [viewMin, viewMax] = viewBounds();
		minimap.updateFast(current, now, viewMin, viewMax);

		hudTimerSec -= dt;
		if (hudDirty || hudTimerSec <= 0) {
			hudDirty = false;
			hudTimerSec = HUD_INTERVAL_SEC;
			hud.update(current, selection, input.mode);
			if (current.outcome !== OUTCOME_CODE.playing) {
				// Итог показывается один раз; пока он открыт, статистика дообновляется.
				if (!outcomeShown) {
					outcomeShown = true;
					if (current.outcome === OUTCOME_CODE.victory) sound.play("victory", now);
					else if (current.outcome === OUTCOME_CODE.defeat) sound.play("defeat", now);
					screens.showOutcome(current);
				} else if (screens.isOutcomeVisible()) {
					screens.showOutcome(current);
				}
			}
		}
	});
	if (!ok) {
		// Ошибка может повторяться каждый кадр — в лог идут только первые несколько.
		renderErrors++;
		if (renderErrors <= 5) warn(`${LOG} ошибка кадра (${renderErrors}): ${tostring(err)}`);
	}
});

print(`${LOG} client started`);

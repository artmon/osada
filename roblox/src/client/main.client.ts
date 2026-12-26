// Клиент «Осады» (спека .claude/roblox-port.md §6): местность, камера, приём состояния и
// снапшотов, отрисовка юнитов и построек, туман, ввод, HUD, меню и экран итога.

import { MAP_LAYOUT } from "game/constants";
import { createFogGrid, recomputeFog, type FogGrid } from "game/fog";
import { applyExplored } from "../shared/replication";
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
import { MODE_CODE, NOTICE, OP, OUTCOME_CODE, ownerOfCode } from "../shared/protocol";
import { RATING_IO } from "../shared/rating";
import { ownBoardLine, profileLine, ratingLine } from "../shared/ratingText";
import { STRINGS, type Locale, type Strings } from "../shared/strings";
import { bufferToBytes, unpackUnitRows, waitForRemotes } from "../shared/wire";
import { CameraController } from "./camera";
import { BuildingView } from "./buildings";
import { AmbientView } from "./ambient";
import { EntityView } from "./entities";
import { FxView } from "./fx";
import { SoundBoard } from "./sound";
import { enemyNearCastle } from "../shared/fxModel";
import { FlagField } from "./flags";
import { FogView } from "./fogView";
import { makeScreenGui, refreshScales, setClickHandler, setTouchLayout, uiScale } from "./gui";
import { Hud } from "./hud";
import { IconFactory } from "./icons";
import { InputController } from "./input";
import { MenuBackdrop } from "./menuBackdrop";
import { Minimap } from "./minimap";
import { ModelLibrary } from "./modelLibrary";
import { Overlays } from "./overlays";
import { Screens } from "./screens";
import { hudMetrics, TOUCH, viewShiftFraction, type HudMetrics } from "../shared/touchModel";
import { TouchController } from "./touch";
import { TouchBar } from "./touchBar";
import { TerrainView } from "./terrain";
import { UnitLibrary } from "./unitLibrary";

const LocalizationService = game.GetService("LocalizationService");
const Players = game.GetService("Players");
const RunService = game.GetService("RunService");
const StarterGui = game.GetService("StarterGui");
const GuiService = game.GetService("GuiService");
const UserInputService = game.GetService("UserInputService");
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
const library = new ModelLibrary();
const flags = new FlagField(worldFolder);
const terrain = new TerrainView(worldFolder, library, flags);
// До меню и до начала партии вся карта под туманом.
const fogView = new FogView(worldFolder, terrain);
const unitLibrary = new UnitLibrary();
const entities = new EntityView(worldFolder, unitLibrary);
const icons = new IconFactory(library, unitLibrary);
const buildings = new BuildingView(worldFolder, library, flags);
const ambient = new AmbientView(worldFolder, terrain);
const sound = new SoundBoard();
const fx = new FxView(worldFolder, (id, nowSec) => sound.play(id, nowSec), (kind) => entities.createShotMesh(kind));
setClickHandler(() => sound.play("tick", os.clock()));
/** Первую секунду партии «юнит готов» молчит: стартовый снапшот — не найм. */
const ARRIVAL_GRACE_SEC = 1;
let matchStartedAtSec = 0;
const overlays = new Overlays(worldFolder, library);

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
/** Когда последний раз просили таблицу лидеров: сервер отвечает не чаще раза в 2 с. */
let boardRequestedAtSec: number | undefined;
/** Когда отправлен ready, на который ещё нет ответа; undefined — не ждём. */
let readySentAtSec: number | undefined;
/** Сервер ещё не ответил на sync: клиент не знает, показывать меню или вести в матч. */
let syncSentAtSec: number | undefined = 0;

// --- Интерфейс ----------------------------------------------------------------------------

// Системные панели Roblox не нужны: аватара и инвентаря нет, цифры заняты отрядами.
// Окно чата лежит поверх левой части поля и перехватывает щелчки (проверка R2 в Studio);
// чата нет ни в соло, ни в PvP (решение владельца 23.12.2026).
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
// Игра только в альбомной ориентации (спека §6.4); в файле места то же задано для StarterGui.
const [orientationOk, orientationError] = pcall(() => {
	(playerGui as PlayerGui).ScreenOrientation = Enum.ScreenOrientation.LandscapeSensor;
});
if (!orientationOk) warn(`[Osada] альбомная ориентация не задана: ${orientationError}`);
// Стандартных тач-джойстика и кнопки прыжка нет: аватара в игре нет.
const [touchControlsOk, touchControlsError] = pcall(() => {
	GuiService.TouchControlsEnabled = false;
});
if (!touchControlsOk) warn(`[Osada] штатные тач-кнопки не отключены: ${touchControlsError}`);
// Слой рамки выделения — под HUD. Координаты камеры (`ViewportSize`, лучи, проекция) идут от
// угла безопасной зоны устройства, как и у ScreenGui с IgnoreGuiInset: отдельный пересчёт под
// вырезы экрана не нужен (проверено на эмуляторе телефона в Studio).
const overlayGui = makeScreenGui("OsadaOverlay", 5, playerGui);
const hudGui = makeScreenGui("OsadaHud", 10, playerGui);
const screensGui = makeScreenGui("OsadaScreens", 20, playerGui);

const backdrop = new MenuBackdrop(screensGui, map, { terrain, fog: fogView, buildings, entities, ambient });

const selection = createSelection();

function send(args: number[], ids: number[]): void {
	remotes.command.FireServer(args[0], args[1], args[2], args[3], ids);
}

/** Режим последней запрошенной партии: его же повторяют «Ещё раз» и повтор ready. */
let requestedPvp = false;
/** Вид повёрнут на 180°: игрок на стороне 'ai' тоже видит свою базу внизу слева. */
let viewFlipped = false;

function requestMatch(pvp: boolean): void {
	requestedPvp = pvp;
	readySentAtSec = os.clock();
	screens.setConnecting(pvp);
	remotes.command.FireServer(OP.ready, pvp ? MODE_CODE.pvp : MODE_CODE.solo, 0, 0, []);
}

/** Меню вместо партии: её состояние больше не нужно, за меню — живая сцена. */
function enterMenu(notice = ""): void {
	store = undefined;
	fog = undefined;
	viewFlipped = false;
	hudVisible = false;
	hud.setVisible(false);
	input.reset();
	fx.clear();
	backdrop.start();
	screens.showMenu(true, notice);
}

const screens: Screens = new Screens(screensGui, strings, {
	startSolo: () => requestMatch(false),
	findOpponent: () => requestMatch(true),
	cancelSearch: () => {
		readySentAtSec = undefined;
		remotes.command.FireServer(OP.cancelSearch, 0, 0, 0, []);
		screens.showSearching(false);
		enterMenu();
	},
	openBoard: () => {
		const now = os.clock();
		// Повторное открытие сразу после запроса: ответ уже показан или вот-вот придёт.
		if (boardRequestedAtSec !== undefined && now - boardRequestedAtSec < RATING_IO.boardRequestCooldownSec + 0.5) {
			return;
		}
		boardRequestedAtSec = now;
		screens.setBoardLoading();
		remotes.command.FireServer(OP.board, 0, 0, 0, []);
	},
	toMenu: () => {
		screens.showOutcome(undefined);
		if (store !== undefined && store.remote) {
			// Партия шла на сервере матча: меню — на обычном сервере (спека §7.1).
			screens.showStatus(strings.returning);
			remotes.command.FireServer(OP.toLobby, 0, 0, 0, []);
			return;
		}
		enterMenu();
	},
	playAgain: () => {
		if (store !== undefined && store.remote) {
			screens.showOutcome(undefined);
			screens.showStatus(strings.returning);
			remotes.command.FireServer(OP.toLobby, 1, 0, 0, []);
			return;
		}
		if (requestedPvp) {
			// Соперника снова ищут из меню: экран итога больше не нужен.
			screens.showOutcome(undefined);
			enterMenu();
		}
		requestMatch(requestedPvp);
	},
	confirmSurrender: () => send([OP.surrender, 0, 0, 0], []),
}, icons);

function playing(): boolean {
	return store !== undefined && store.outcome === OUTCOME_CODE.playing;
}

/**
 * Раскладка под палец или под мышь. `PreferredInput` — рекомендованный Roblox признак (он
 * меняется, когда игрок берётся за другое устройство ввода); в типах roblox-ts его ещё нет.
 */
function prefersTouch(): boolean {
	const [ok, value] = pcall(() => (UserInputService as unknown as { PreferredInput: EnumItem }).PreferredInput);
	if (ok && value !== undefined) return value === Enum.PreferredInput.Touch;
	return UserInputService.TouchEnabled && !UserInputService.MouseEnabled;
}

let hud: Hud;
let minimap: Minimap;
let touchBar: TouchBar | undefined;
let hudVisible = false;
let hudLayout: HudMetrics = hudMetrics(false);
let viewShift = 0;

/** Сдвиг точки фокуса камеры под текущие раскладку и размер окна. */
function applyViewShift(): void {
	const camera = Workspace.CurrentCamera;
	const height = camera !== undefined ? camera.ViewportSize.Y : 0;
	viewShift = viewShiftFraction(hudLayout, uiScale(), height);
	cameraController.setViewShift(viewShift);
}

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
		fieldCenter: () => {
			const camera = Workspace.CurrentCamera;
			if (camera === undefined) return new Vector2(0, 0);
			return new Vector2(camera.ViewportSize.X / 2, camera.ViewportSize.Y * (0.5 - viewShift));
		},
		onChanged: () => {
			hudDirty = true;
		},
	},
	overlayGui,
);

/** Собрать HUD под раскладку; при смене устройства ввода он пересоздаётся целиком. */
function buildHud(touch: boolean): void {
	if (minimap !== undefined) minimap.destroy();
	if (hud !== undefined) hud.destroy();
	setTouchLayout(touch);
	const metrics = hudMetrics(touch);
	hudLayout = metrics;
	applyViewShift();
	hud = new Hud(
		hudGui,
		strings,
		{
			recruit: (unitType, buildingId) => send(recruitArgs(unitType, buildingId), []),
			cancelRecruit: (slot, buildingId) => send(cancelRecruitArgs(slot, buildingId), []),
			startPlacement: (kind) => input.startPlacement(kind),
			demolish: (buildingId) => send([OP.demolish, buildingId, 0, 0], []),
			surrender: () => {
				if (playing()) screens.showConfirm(true, store !== undefined && store.pvp);
			},
		},
		metrics,
		icons,
	);
	minimap = new Minimap(hud.dock, (x, z) => cameraController.focusOn(x, z));
	minimap.setFlipped(viewFlipped);
	touchBar = touch
		? new TouchBar(hud.dock, hud.panelLeft, metrics, strings, {
				attackMove: () => input.toggleAttackMove(),
				stop: () => input.stop(),
				deselect: () => input.clearSelection(),
				selectAll: () => input.selectAll(),
				selectGroup: (index) => input.selectGroup(index),
				saveGroup: (index) => input.saveGroup(index),
				zoom: (steps) => cameraController.zoomBy(steps),
				confirmPlacement: () => input.confirmPlacement(),
				cancelMode: () => input.cancelMode(),
			})
		: undefined;
	hud.setVisible(hudVisible);
	const camera = Workspace.CurrentCamera;
	if (camera !== undefined) screens.layout(camera.ViewportSize.Y, uiScale());
	input.setTouchScheme(touch);
	cameraController.setTouchScheme(touch);
	entities.setShadows(!touch);
	backdrop.setTouch(touch);
	fx.setReduced(touch);
	ambient.setReduced(touch);
	hudDirty = true;
	// Туман и постройки на новой миникарте появятся со следующим пересчётом тумана.
	fogTimerSec = 0;
	print(`${LOG} раскладка: ${touch ? "тач" : "мышь и клавиатура"}`);
}

let touchScheme = prefersTouch();
buildHud(touchScheme);
const [preferredOk, preferredError] = pcall(() => {
	(UserInputService as unknown as Instance).GetPropertyChangedSignal("PreferredInput" as never).Connect(() => {
		const touch = prefersTouch();
		if (touch === touchScheme) return;
		touchScheme = touch;
		buildHud(touch);
	});
});
if (!preferredOk) warn(`[Osada] смена раскладки на лету недоступна: ${preferredError}`);

const touchInput = new TouchController({
	input,
	camera: cameraController,
	isBlocked: () => !playing() || screens.isBlocking(),
});

const groupSizes: number[] = [];

// Что показывать — меню или идущий матч — скажет сервер в ответ на sync.
screens.showStatus(strings.connecting);

function noticeText(text: Strings, code: number): string {
	if (code === NOTICE.noShow) return text.notices.noShow;
	if (code === NOTICE.matchLost) return text.notices.matchLost;
	if (code === NOTICE.teleportFailed) return text.notices.teleportFailed;
	if (code === NOTICE.queueFailed) return text.notices.queueFailed;
	return "";
}

// --- Сеть ---------------------------------------------------------------------------------

const snapshotRows: number[] = [];
const snapshotTowers: number[] = [];

function outcomeName(outcome: number): string {
	if (outcome === OUTCOME_CODE.victory) return "победа";
	if (outcome === OUTCOME_CODE.defeat) return "поражение";
	if (outcome === OUTCOME_CODE.draw) return "ничья";
	if (outcome === OUTCOME_CODE.failed) return "ошибка сервера";
	return "идёт";
}

remotes.state.OnClientEvent.Connect((...args: unknown[]) => {
	const kind = args[0];
	syncSentAtSec = undefined;
	if (kind === "menu") {
		const notice = typeIs(args[1], "number") ? args[1] : NOTICE.none;
		readySentAtSec = undefined;
		screens.showStatus(undefined);
		screens.showSearching(false);
		screens.showPause(undefined);
		// Меню поверх идущей у клиента партии не показывается: её закроет экран итога.
		if (!playing()) {
			screens.showOutcome(undefined);
			enterMenu(noticeText(strings, notice));
		}
		print(`${LOG} меню: сообщение=${notice}`);
		return;
	}
	if (kind === "profile") {
		// Рейтинг и счётчики игрока — строка в меню (спека §7.3).
		const value = (index: number) => (typeIs(args[index], "number") ? (args[index] as number) : 0);
		screens.setProfile(
			profileLine(strings, {
				rating: value(1),
				pvpWins: value(2),
				pvpLosses: value(3),
				pvpDraws: value(4),
				soloWins: value(5),
				soloLosses: value(6),
			}),
		);
		return;
	}
	if (kind === "rating") {
		// Итог записи рейтинга после матча из очереди — строка на экране итога.
		const code = typeIs(args[1], "number") ? args[1] : -1;
		const delta = typeIs(args[2], "number") ? args[2] : 0;
		const rating = typeIs(args[3], "number") ? args[3] : 0;
		screens.setOutcomeRating(ratingLine(strings, code, delta, rating));
		print(`${LOG} рейтинг: код=${code} изменение=${delta} стало=${rating}`);
		return;
	}
	if (kind === "board") {
		const names = args[2];
		const ratings = args[3];
		if (args[1] !== 1 || !typeIs(names, "table") || !typeIs(ratings, "table")) {
			screens.setBoardFailed();
			return;
		}
		const rank = typeIs(args[4], "number") ? args[4] : 0;
		const rating = typeIs(args[5], "number") ? args[5] : -1;
		screens.setBoard(names as string[], ratings as number[], rank, ownBoardLine(strings, rank, rating));
		return;
	}
	if (kind === "transfer" || kind === "waiting") {
		readySentAtSec = undefined;
		screens.showMenu(false);
		screens.showBoard(false);
		screens.showSearching(false);
		screens.showOutcome(undefined);
		const text = kind === "waiting" ? strings.waitingOpponent : args[1] === 1 ? strings.returning : strings.transferring;
		screens.showStatus(text);
		print(`${LOG} ожидание: ${kind}`);
		return;
	}
	if (kind === "pause") {
		screens.showPause(typeIs(args[2], "number") ? args[2] : 0);
		return;
	}
	if (kind === "resume") {
		screens.showPause(undefined);
		return;
	}
	if (kind === "explored") {
		// Вернувшемуся в партию — память о разведанном (спека §7.2).
		const packet = args[1];
		if (fog !== undefined && typeIs(packet, "buffer") && !applyExplored(fog, bufferToBytes(packet))) {
			warn(`${LOG} сетка разведанного не того размера (${buffer.len(packet)} Б)`);
		}
		return;
	}
	if (kind === "searching") {
		// Сервер поставил в ожидание соперника: ready доставлен, повторять его не нужно.
		readySentAtSec = undefined;
		screens.showStatus(undefined);
		screens.showMenu(false);
		screens.showBoard(false);
		screens.showSearching(true);
		print(`${LOG} поиск соперника`);
		return;
	}
	if (kind === "hello") {
		const owner = ownerOfCode(args[1] as number);
		const pvp = args[2] === MODE_CODE.pvp;
		const limitSec = typeIs(args[3], "number") ? args[3] : 0;
		const remote = args[4] === 1;
		backdrop.stop();
		store = createClientStore(owner, pvp, limitSec, remote);
		requestedPvp = pvp;
		viewFlipped = owner === "ai";
		cameraController.setFlipped(viewFlipped);
		minimap.setFlipped(viewFlipped);
		buildings.setFlipped(viewFlipped);
		entities.setFlipped(viewFlipped);
		overlays.setFlipped(viewFlipped);
		fog = createFogGrid(map, owner);
		fogTimerSec = 0;
		hudDirty = true;
		outcomeShown = false;
		readySentAtSec = undefined;
		screens.setOutcomeRating(undefined);
		entities.clear();
		buildings.clear();
		fx.clear();
		ambient.reset();
		matchStartedAtSec = os.clock();
		fogView.reset();
		minimap.reset();
		input.reset();
		screens.showMenu(false);
		screens.showSearching(false);
		screens.showStatus(undefined);
		screens.showPause(undefined);
		screens.showHelp(false);
		screens.showBoard(false);
		screens.showConfirm(false);
		screens.showOutcome(undefined);
		hudVisible = true;
		hud.setVisible(true);
		const focus = castleFocus(owner);
		cameraController.focusOn(focus.X, focus.Y);
		print(
			`${LOG} матч начат: режим=${pvp ? "pvp" : "соло"} сторона=${owner} лимит=${limitSec}с ` +
				`сервер_матча=${remote ? "да" : "нет"} язык=${locale}`,
		);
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

// Обработчики подключены — просим у сервера текущее состояние (спека §5.1).
syncSentAtSec = os.clock();
remotes.command.FireServer(OP.sync, 0, 0, 0, []);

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

/** Подогнать интерфейс под размер окна и системную панель Roblox. */
function relayout(): void {
	refreshScales();
	hud.layoutTop();
	screens.layout(lastViewport.Y, uiScale());
	applyViewShift();
}

// Отступ системной панели может обновиться позже размера окна, а масштаб зависит от обоих.
GuiService.GetPropertyChangedSignal("TopbarInset").Connect(relayout);

RunService.RenderStepped.Connect((dt) => {
	if (!backdrop.isActive()) cameraController.update(dt);
	backdrop.updateView(os.clock(), dt);

	const camera = Workspace.CurrentCamera;
	if (camera !== undefined && camera.ViewportSize !== lastViewport) {
		lastViewport = camera.ViewportSize;
		relayout();
	}

	const now = os.clock();
	if (syncSentAtSec !== undefined && now - syncSentAtSec > READY_RETRY_SEC) {
		// Первый sync и его повторы, пока сервер не ответил (спека §5.1).
		syncSentAtSec = now;
		remotes.command.FireServer(OP.sync, 0, 0, 0, []);
	}
	if (readySentAtSec !== undefined && now - readySentAtSec > READY_RETRY_SEC) {
		warn(`${LOG} сервер не ответил на ready за ${READY_RETRY_SEC} с — повтор`);
		requestMatch(requestedPvp);
	}

	const current = store;
	const grid = fog;
	const [ok, err] = pcall(() => {
		input.update();
		touchInput.update();
		overlays.update(current, selection, now, dt);
		fogView.update(dt);
		terrain.animate(dt);
		const [viewMin, viewMax] = viewBounds();
		flags.update(now, viewMin, viewMax);
		ambient.update(now, viewMin, viewMax);
		if (!touchScheme) terrain.sway(now, viewMin, viewMax);
		screens.update();
		backdrop.updateWorld(now);
		if (current === undefined || grid === undefined) return;

		// Эффекты читают состояние юнитов до того, как отрисовка заберёт очередь погибших.
		fx.update(current, now, dt);
		entities.sync(current, now);
		buildings.sync(current, now);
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
			terrain.update(current);
			minimap.updateSlow(current, grid);
			if (current.outcome === OUTCOME_CODE.playing && enemyNearCastle(current)) sound.play("alert", now);
		}
		minimap.updateFast(current, now, viewMin, viewMax);

		hudTimerSec -= dt;
		if (hudDirty || hudTimerSec <= 0) {
			hudDirty = false;
			hudTimerSec = HUD_INTERVAL_SEC;
			hud.update(current, selection, input.mode);
			if (touchBar !== undefined) {
				for (let i = 0; i < TOUCH.groupCount; i++) groupSizes[i] = input.groupSize(i);
				touchBar.update({
					mode: input.mode,
					hasUnits: selection.unitIds.size() > 0,
					hasSelection: selection.unitIds.size() > 0 || selection.buildingId !== undefined,
					hasArmy: current.army > 0,
					canPlace: input.canConfirmPlacement(),
					groupSizes,
				});
			}
			if (current.outcome !== OUTCOME_CODE.playing) {
				// Итог показывается один раз; пока он открыт, статистика дообновляется.
				if (!outcomeShown) {
					outcomeShown = true;
					screens.showPause(undefined);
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

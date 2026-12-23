// Клиент «Осады», этап R1: местность, камера, приём состояния и снапшотов, отрисовка
// юнитов и построек, туман (спека .claude/roblox-port.md §6). Ввод и HUD — этап R2.

import { MAP_LAYOUT } from "game/constants";
import { createFogGrid, recomputeFog, type FogGrid } from "game/fog";
import { createMap } from "game/map";
import { VIEW } from "../shared/cameraMath";
import {
	applySnapshotRows,
	applyState,
	buildFogSource,
	createClientStore,
	dropStaleUnits,
	type ClientStore,
} from "../shared/clientState";
import { OP, OUTCOME_CODE, ownerOfCode, unitTypeCode } from "../shared/protocol";
import { unpackUnitRows, waitForRemotes } from "../shared/wire";
import { CameraController } from "./camera";
import { EntityView } from "./entities";
import { FogView } from "./fogView";
import { buildTerrain } from "./terrain";

const Players = game.GetService("Players");
const RunService = game.GetService("RunService");
const UserInputService = game.GetService("UserInputService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const FOG_INTERVAL_SEC = 0.2;

const worldFolder = new Instance("Folder");
worldFolder.Name = "OsadaWorld";
worldFolder.Parent = Workspace;

const map = createMap();
const terrain = buildTerrain(worldFolder);
const fogView = new FogView(worldFolder, terrain);
const entities = new EntityView(worldFolder);

function castleFocus(owner: "player" | "ai"): Vector2 {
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
let snapshotErrors = 0;
let renderErrors = 0;

// --- Временная строка состояния: полноценный HUD появится на этапе R2 -------------------

const statusGui = new Instance("ScreenGui");
statusGui.Name = "OsadaStatus";
statusGui.ResetOnSpawn = false;
statusGui.IgnoreGuiInset = true;
const statusLabel = new Instance("TextLabel");
statusLabel.Size = new UDim2(0, 560, 0, 28);
statusLabel.Position = new UDim2(0, 12, 0, 44);
statusLabel.BackgroundColor3 = Color3.fromRGB(26, 22, 16);
statusLabel.BackgroundTransparency = 0.25;
statusLabel.TextColor3 = Color3.fromRGB(236, 224, 196);
statusLabel.TextXAlignment = Enum.TextXAlignment.Left;
statusLabel.Font = Enum.Font.SourceSansSemibold;
statusLabel.TextSize = 18;
statusLabel.Text = "  Подключение…";
statusLabel.Parent = statusGui;
statusGui.Parent = Players.LocalPlayer.WaitForChild("PlayerGui");

function outcomeText(outcome: number): string {
	if (outcome === OUTCOME_CODE.victory) return " · ПОБЕДА";
	if (outcome === OUTCOME_CODE.defeat) return " · ПОРАЖЕНИЕ";
	if (outcome === OUTCOME_CODE.failed) return " · ОШИБКА СЕРВЕРА";
	return "";
}

function updateStatus(current: ClientStore): void {
	let own = 0;
	let enemy = 0;
	for (const [, unit] of current.units) {
		if (unit.owner === current.owner) own++;
		else enemy++;
	}
	statusLabel.Text =
		`  Золото ${current.gold} (+${string.format("%.1f", current.incomePerSec)}/с) · ` +
		`свои ${own} · враги в поле зрения ${enemy} · построек ${current.buildings.size()}` +
		outcomeText(current.outcome);
}

// --- Сеть ---------------------------------------------------------------------------------

const remotes = waitForRemotes();
const snapshotRows: number[] = [];

remotes.state.OnClientEvent.Connect((...args: unknown[]) => {
	const kind = args[0];
	if (kind === "hello") {
		const owner = ownerOfCode(args[1] as number);
		store = createClientStore(owner);
		fog = createFogGrid(map, owner);
		fogTimerSec = 0;
		entities.clear();
		fogView.reset();
		const focus = castleFocus(owner);
		cameraController.focusOn(focus.X, focus.Y);
		print(`${LOG} матч начат: сторона=${owner}`);
		return;
	}
	if (kind !== "state" || store === undefined) return;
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
	if (store.outcome !== before) print(`${LOG} исход матча:${outcomeText(store.outcome)}`);
});

remotes.snapshot.OnClientEvent.Connect((packet: unknown) => {
	if (store === undefined) return;
	if (!typeIs(packet, "buffer")) return;
	const seq = unpackUnitRows(packet, snapshotRows);
	if (seq < 0) {
		snapshotErrors++;
		if (snapshotErrors === 1) warn(`${LOG} битый пакет снапшота (${buffer.len(packet)} Б)`);
		return;
	}
	applySnapshotRows(store, seq, snapshotRows, os.clock());
});

// --- Временный ввод R1: цифры 1–5 заказывают юнита в замке (как в вебе) --------------------

const RECRUIT_KEYS = new Map<Enum.KeyCode, number>([
	[Enum.KeyCode.One, unitTypeCode("infantry")],
	[Enum.KeyCode.Two, unitTypeCode("archer")],
	[Enum.KeyCode.Three, unitTypeCode("cavalry")],
	[Enum.KeyCode.Four, unitTypeCode("siege")],
	[Enum.KeyCode.Five, unitTypeCode("builder")],
]);

UserInputService.InputBegan.Connect((input, processed) => {
	if (processed || input.UserInputType !== Enum.UserInputType.Keyboard) return;
	const code = RECRUIT_KEYS.get(input.KeyCode);
	if (code === undefined) return;
	remotes.command.FireServer(OP.recruit, code, 0, 0, []);
});

// --- Кадр ---------------------------------------------------------------------------------

RunService.RenderStepped.Connect((dt) => {
	cameraController.update(dt);
	const current = store;
	const grid = fog;
	if (current === undefined || grid === undefined) return;

	const [ok, err] = pcall(() => {
		entities.sync(current, os.clock());
		fogTimerSec -= dt;
		if (fogTimerSec <= 0) {
			fogTimerSec = FOG_INTERVAL_SEC;
			dropStaleUnits(current, os.clock());
			recomputeFog(buildFogSource(current, map), grid);
			fogView.apply(grid);
			updateStatus(current);
		}
	});
	if (!ok) {
		// Ошибка может повторяться каждый кадр — в лог идут только первые несколько.
		renderErrors++;
		if (renderErrors <= 5) warn(`${LOG} ошибка отрисовки (${renderErrors}): ${tostring(err)}`);
	}
});

remotes.command.FireServer(OP.ready, 0, 0, 0, []);
print(`${LOG} client started`);

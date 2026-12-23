// Ввод на ПК (спека §6.3): выделение кликом и рамкой, приказы ЛКМ, короткий ПКМ — снять
// выделение или отменить режим, Q — атака-движение, Пробел — стоп, Ctrl+A — вся армия,
// Ctrl+1–9 / 1–9 — отряды, режим размещения постройки с призраком.
// Правила клика — в shared/hudModel (общие с тестами), здесь только события и проекция.

import { INPUT, SELECTION, WORLD } from "game/constants";
import type { FogGrid } from "game/fog";
import type { GameMap } from "game/map";
import type { BuildableBuildingKind } from "game/types";
import { pxToStuds, VIEW } from "../shared/cameraMath";
import { unitDrawX, unitDrawY, type ClientStore } from "../shared/clientState";
import {
	buildArgs,
	canAffordBuilding,
	canPlaceLocally,
	clampIds,
	placementOrigin,
	pruneSelection,
	resolvePrimaryClick,
	veinOnTile,
	type UiSelection,
} from "../shared/hudModel";
import { OP } from "../shared/protocol";
import { UNIT_PICK_HEIGHT } from "./entities";
import type { InputMode } from "./hud";
import { KeyActions } from "./keys";
import type { Overlays } from "./overlays";

const UserInputService = game.GetService("UserInputService");
const Workspace = game.GetService("Workspace");

const S = VIEW.studsPerTile;
const TILE = WORLD.tileSize;

const DIGIT_KEYS = [
	Enum.KeyCode.One,
	Enum.KeyCode.Two,
	Enum.KeyCode.Three,
	Enum.KeyCode.Four,
	Enum.KeyCode.Five,
	Enum.KeyCode.Six,
	Enum.KeyCode.Seven,
	Enum.KeyCode.Eight,
	Enum.KeyCode.Nine,
];

export interface InputDeps {
	map: GameMap;
	selection: UiSelection;
	overlays: Overlays;
	getStore: () => ClientStore | undefined;
	getFog: () => FogGrid | undefined;
	/** Отправить приказ: аргументы (op, a, b, c) и список id. */
	send: (args: number[], ids: number[]) => void;
	/** Игра перекрыта экраном или партия не идёт: мир не принимает ввод. */
	isBlocked: () => boolean;
	minimapDragging: () => boolean;
	/** Выделение или режим изменились — HUD нужно перерисовать сразу. */
	onChanged: () => void;
}

/** Точка пересечения луча курсора с горизонтальной плоскостью, в пикселях мира логики. */
function planePoint(screen: Vector2, heightStuds: number): Vector2 | undefined {
	const camera = Workspace.CurrentCamera;
	if (camera === undefined) return undefined;
	const ray = camera.ViewportPointToRay(screen.X, screen.Y);
	if (ray.Direction.Y > -0.001) return undefined;
	const t = (heightStuds - ray.Origin.Y) / ray.Direction.Y;
	const point = ray.Origin.add(ray.Direction.mul(t));
	return new Vector2((point.X / S) * TILE, (point.Z / S) * TILE);
}

function ctrlDown(): boolean {
	return (
		UserInputService.IsKeyDown(Enum.KeyCode.LeftControl) ||
		UserInputService.IsKeyDown(Enum.KeyCode.RightControl) ||
		UserInputService.IsKeyDown(Enum.KeyCode.LeftMeta) ||
		UserInputService.IsKeyDown(Enum.KeyCode.RightMeta)
	);
}

function shiftDown(): boolean {
	return UserInputService.IsKeyDown(Enum.KeyCode.LeftShift) || UserInputService.IsKeyDown(Enum.KeyCode.RightShift);
}

export class InputController {
	mode: InputMode = "normal";
	private placementKind: BuildableBuildingKind | undefined;
	private groups: number[][] = [];
	private leftDown = false;
	private leftStart = new Vector2(0, 0);
	private dragging = false;
	private rightDown = false;
	private rightStart = new Vector2(0, 0);
	private rect: Frame;
	private keys = new KeyActions("OsadaPlay");

	constructor(
		private deps: InputDeps,
		gui: ScreenGui,
	) {
		for (let i = 0; i < SELECTION.groupCount; i++) this.groups.push([]);

		const rect = new Instance("Frame");
		rect.BackgroundColor3 = Color3.fromRGB(120, 255, 130);
		rect.BackgroundTransparency = 0.85;
		rect.BorderSizePixel = 0;
		rect.Visible = false;
		const stroke = new Instance("UIStroke");
		stroke.Color = Color3.fromRGB(120, 255, 130);
		stroke.Thickness = 1.5;
		stroke.Parent = rect;
		rect.Parent = gui;
		this.rect = rect;

		UserInputService.InputBegan.Connect((input, processed) => {
			if (processed || this.deps.isBlocked()) return;
			if (input.UserInputType === Enum.UserInputType.MouseButton1) {
				if (this.deps.minimapDragging()) return;
				this.leftDown = true;
				this.dragging = false;
				this.leftStart = UserInputService.GetMouseLocation();
			} else if (input.UserInputType === Enum.UserInputType.MouseButton2) {
				this.rightDown = true;
				this.rightStart = UserInputService.GetMouseLocation();
			}
		});
		UserInputService.InputChanged.Connect((input) => {
			if (input.UserInputType !== Enum.UserInputType.MouseMovement || !this.leftDown) return;
			const mouse = UserInputService.GetMouseLocation();
			if (!this.dragging && this.mode === "normal") {
				if (mouse.sub(this.leftStart).Magnitude > INPUT.dragThresholdPx) this.dragging = true;
			}
			if (this.dragging) this.showRect(mouse);
		});
		UserInputService.InputEnded.Connect((input) => {
			if (input.UserInputType === Enum.UserInputType.MouseButton1) {
				if (!this.leftDown) return;
				this.leftDown = false;
				const wasDragging = this.dragging;
				this.dragging = false;
				this.rect.Visible = false;
				if (this.deps.isBlocked()) return;
				const mouse = UserInputService.GetMouseLocation();
				if (wasDragging) this.selectInRect(this.leftStart, mouse);
				else this.click(mouse);
			} else if (input.UserInputType === Enum.UserInputType.MouseButton2) {
				if (!this.rightDown) return;
				this.rightDown = false;
				if (this.deps.isBlocked()) return;
				// Протяжка ПКМ двигает камеру; снять выделение — только короткий щелчок.
				const moved = UserInputService.GetMouseLocation().sub(this.rightStart).Magnitude;
				if (moved <= INPUT.dragThresholdPx) this.secondaryClick();
			}
		});
		UserInputService.WindowFocusReleased.Connect(() => this.cancelPointer());

		this.keys.bind("AttackMove", Enum.KeyCode.Q, () => this.beginAttackMove());
		this.keys.bind("Stop", Enum.KeyCode.Space, () => this.stop());
		this.keys.bind("SelectAll", Enum.KeyCode.A, () => {
			if (ctrlDown()) this.selectAll();
		});
		for (let i = 0; i < math.min(DIGIT_KEYS.size(), SELECTION.groupCount); i++) {
			const index = i;
			this.keys.bind(`Group${i + 1}`, DIGIT_KEYS[i], () => this.groupKey(index));
		}
	}

	/** Новый матч: выделение, отряды и режимы сбрасываются. */
	reset(): void {
		this.deps.selection.unitIds = [];
		this.deps.selection.buildingId = undefined;
		for (let i = 0; i < this.groups.size(); i++) this.groups[i] = [];
		this.cancelPointer();
		this.setMode("normal", undefined);
	}

	private cancelPointer(): void {
		this.leftDown = false;
		this.rightDown = false;
		this.dragging = false;
		this.rect.Visible = false;
	}

	private setMode(mode: InputMode, kind: BuildableBuildingKind | undefined): void {
		if (this.mode === mode && this.placementKind === kind) return;
		this.mode = mode;
		this.placementKind = kind;
		if (mode !== "placement") this.deps.overlays.setGhost(undefined, 0, 0, false);
		this.deps.onChanged();
	}

	/** Кнопка постройки в панели строителя. */
	startPlacement(kind: BuildableBuildingKind): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked()) return;
		if (this.builderIds(store).size() === 0 || !canAffordBuilding(store, kind)) return;
		this.setMode("placement", kind);
	}

	private builderIds(store: ClientStore): number[] {
		const ids: number[] = [];
		for (const id of this.deps.selection.unitIds) {
			const unit = store.units.get(id);
			if (unit !== undefined && unit.owner === store.owner && unit.type === "builder") ids.push(id);
		}
		return ids;
	}

	private selectUnits(ids: number[], additive: boolean): void {
		const selection = this.deps.selection;
		if (additive) {
			const known = new Set<number>();
			for (const id of selection.unitIds) known.add(id);
			for (const id of ids) {
				if (!known.has(id)) selection.unitIds.push(id);
			}
		} else {
			selection.unitIds = ids;
		}
		selection.buildingId = undefined;
		this.deps.onChanged();
	}

	private showRect(mouse: Vector2): void {
		const minX = math.min(this.leftStart.X, mouse.X);
		const minY = math.min(this.leftStart.Y, mouse.Y);
		this.rect.Position = new UDim2(0, minX, 0, minY);
		this.rect.Size = new UDim2(0, math.abs(mouse.X - this.leftStart.X), 0, math.abs(mouse.Y - this.leftStart.Y));
		this.rect.Visible = true;
	}

	private selectInRect(from: Vector2, to: Vector2): void {
		const store = this.deps.getStore();
		const camera = Workspace.CurrentCamera;
		if (store === undefined || camera === undefined) return;
		const minX = math.min(from.X, to.X);
		const maxX = math.max(from.X, to.X);
		const minY = math.min(from.Y, to.Y);
		const maxY = math.max(from.Y, to.Y);
		const now = os.clock();
		const ids: number[] = [];
		for (const [id, unit] of store.units) {
			if (unit.owner !== store.owner) continue;
			const world = new Vector3(pxToStuds(unitDrawX(unit, now)), UNIT_PICK_HEIGHT, pxToStuds(unitDrawY(unit, now)));
			const [point] = camera.WorldToViewportPoint(world);
			if (point.Z <= 0) continue;
			if (point.X >= minX && point.X <= maxX && point.Y >= minY && point.Y <= maxY) ids.push(id);
		}
		// Пустая рамка выделение не сбрасывает: для этого есть правый щелчок.
		if (ids.size() === 0) return;
		this.selectUnits(ids, shiftDown());
	}

	private click(mouse: Vector2): void {
		const store = this.deps.getStore();
		const fog = this.deps.getFog();
		if (store === undefined || fog === undefined) return;
		const ground = planePoint(mouse, 0);
		const body = planePoint(mouse, UNIT_PICK_HEIGHT);
		if (ground === undefined || body === undefined) return;
		const selection = this.deps.selection;
		const col = math.floor(ground.X / TILE);
		const row = math.floor(ground.Y / TILE);

		if (this.mode === "placement") {
			const kind = this.placementKind;
			const builders = this.builderIds(store);
			if (kind === undefined || builders.size() === 0) {
				this.setMode("normal", undefined);
				return;
			}
			const origin = placementOrigin(kind, ground.X, ground.Y);
			// Запрещённое место (красный призрак) — щелчок ничего не делает, режим остаётся.
			if (!canPlaceLocally(store, this.deps.map, kind, origin.col, origin.row)) return;
			if (!canAffordBuilding(store, kind)) return;
			this.deps.send(buildArgs(kind, origin.col, origin.row), clampIds(builders));
			this.setMode("normal", undefined);
			return;
		}

		if (this.mode === "attackMove") {
			const inside = col >= 0 && row >= 0 && col < WORLD.cols && row < WORLD.rows;
			if (inside && !veinOnTile(col, row) && selection.unitIds.size() > 0) {
				this.deps.send([OP.attackMove, col, row, 0], clampIds(selection.unitIds));
				this.deps.overlays.showOrder(pxToStuds(ground.X), pxToStuds(ground.Y), true);
			}
			this.setMode("normal", undefined);
			return;
		}

		const action = resolvePrimaryClick(
			store,
			fog,
			selection,
			ground.X,
			ground.Y,
			body.X,
			body.Y,
			os.clock(),
			shiftDown(),
		);
		if (action.kind === "selectUnit") {
			// Shift+щелчок по уже выделенному убирает его из выделения (спека §6.3);
			// рамка с Shift только добавляет.
			const at = action.additive ? selection.unitIds.indexOf(action.unitId) : -1;
			if (at >= 0) {
				selection.unitIds.remove(at);
				this.deps.onChanged();
			} else {
				this.selectUnits([action.unitId], action.additive);
			}
		} else if (action.kind === "selectBuilding") {
			selection.unitIds = [];
			selection.buildingId = action.buildingId;
			this.deps.onChanged();
		} else if (action.kind === "resumeBuild") {
			this.deps.send([OP.resumeBuild, action.buildingId, 0, 0], clampIds(this.builderIds(store)));
			this.deps.overlays.showOrder(pxToStuds(ground.X), pxToStuds(ground.Y), false);
		} else if (action.kind === "attack") {
			this.deps.send([OP.attackTarget, action.targetId, 0, 0], clampIds(selection.unitIds));
			this.deps.overlays.showOrder(pxToStuds(ground.X), pxToStuds(ground.Y), true);
		} else if (action.kind === "move") {
			this.deps.send([OP.move, action.col, action.row, 0], clampIds(selection.unitIds));
			this.deps.overlays.showOrder(pxToStuds(ground.X), pxToStuds(ground.Y), false);
		}
	}

	private secondaryClick(): void {
		if (this.mode !== "normal") {
			this.setMode("normal", undefined);
			return;
		}
		const selection = this.deps.selection;
		if (selection.unitIds.size() === 0 && selection.buildingId === undefined) return;
		selection.unitIds = [];
		selection.buildingId = undefined;
		this.deps.onChanged();
	}

	private beginAttackMove(): void {
		if (this.deps.isBlocked() || this.deps.selection.unitIds.size() === 0) return;
		this.setMode("attackMove", undefined);
	}

	private stop(): void {
		const ids = this.deps.selection.unitIds;
		if (this.deps.isBlocked() || ids.size() === 0) return;
		this.deps.send([OP.stop, 0, 0, 0], clampIds(ids));
	}

	private selectAll(): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked()) return;
		const ids: number[] = [];
		for (const [id, unit] of store.units) {
			if (unit.owner === store.owner) ids.push(id);
		}
		this.selectUnits(ids, false);
	}

	private groupKey(index: number): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked()) return;
		if (ctrlDown()) {
			const saved: number[] = [];
			for (const id of this.deps.selection.unitIds) saved.push(id);
			this.groups[index] = saved;
			return;
		}
		const alive: number[] = [];
		for (const id of this.groups[index]) {
			const unit = store.units.get(id);
			if (unit !== undefined && unit.owner === store.owner) alive.push(id);
		}
		this.groups[index] = alive;
		if (alive.size() === 0) return;
		const ids: number[] = [];
		for (const id of alive) ids.push(id);
		this.selectUnits(ids, false);
	}

	/** Раз в кадр: чистка выделения, отмена режимов, призрак постройки. */
	update(): void {
		const store = this.deps.getStore();
		const blocked = this.deps.isBlocked();
		this.keys.setEnabled(!blocked);
		if (store === undefined || blocked) {
			if (this.leftDown || this.dragging) this.cancelPointer();
			this.setMode("normal", undefined);
			return;
		}
		if (pruneSelection(store, this.deps.selection)) this.deps.onChanged();

		if (this.mode === "attackMove" && this.deps.selection.unitIds.size() === 0) this.setMode("normal", undefined);
		if (this.mode !== "placement") return;
		const kind = this.placementKind;
		if (kind === undefined || this.builderIds(store).size() === 0) {
			this.setMode("normal", undefined);
			return;
		}
		const ground = planePoint(UserInputService.GetMouseLocation(), 0);
		if (ground === undefined) return;
		const origin = placementOrigin(kind, ground.X, ground.Y);
		const allowed = canPlaceLocally(store, this.deps.map, kind, origin.col, origin.row) && canAffordBuilding(store, kind);
		this.deps.overlays.setGhost(kind, origin.col, origin.row, allowed);
	}
}

// Ввод на ПК (спека §6.3): выделение кликом и рамкой, приказы ЛКМ, короткий ПКМ — снять
// выделение или отменить режим, Q — атака-движение, Пробел — стоп, Ctrl+A — вся армия,
// Ctrl+1–9 / 1–9 — отряды, режим размещения постройки с призраком.
// Тач (спека §6.4) приходит сюда же готовыми жестами из client/touch.ts и кнопками тач-ряда.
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
import { TOUCH } from "../shared/touchModel";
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
	/** Середина свободного от HUD поля в координатах окна: там появляется призрак на таче. */
	fieldCenter: () => Vector2;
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
	/** Тач-раскладка: постройка ставится кнопкой, призрак стоит там, куда его перетащили. */
	private touchScheme = false;
	/** Точка призрака на земле (пиксели мира) в тач-раскладке. */
	private ghostPx: Vector2 | undefined;
	private ghostAllowed = false;
	/** Допуск выбора юнита для текущего щелчка, пиксели мира: у тапа — «под палец», у мыши 0. */
	private pickSlopPx = 0;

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
			// В тач-раскладке мир слушает только жесты: касание не должно сработать ещё и как мышь.
			if (processed || this.touchScheme || this.deps.isBlocked()) return;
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
			if (this.dragging) this.showRect(this.leftStart, mouse);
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
			this.keys.bind(`Group${i + 1}`, DIGIT_KEYS[i], () => {
				if (ctrlDown()) this.saveGroup(index);
				else this.selectGroup(index);
			});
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
		if (mode !== "placement") {
			this.deps.overlays.setGhost(undefined, 0, 0, false);
			this.ghostPx = undefined;
			this.ghostAllowed = false;
		}
		this.deps.onChanged();
	}

	/** Кнопка постройки в панели строителя. */
	startPlacement(kind: BuildableBuildingKind): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked()) return;
		if (this.builderIds(store).size() === 0 || !canAffordBuilding(store, kind)) return;
		this.setMode("placement", kind);
		if (this.touchScheme) {
			// Призрак появляется посреди свободного поля; дальше его двигают пальцем.
			this.ghostPx = planePoint(this.deps.fieldCenter(), 0);
		}
	}

	// --- Тач: жесты и кнопки (спека §6.4) ---------------------------------------------------

	setTouchScheme(touch: boolean): void {
		if (this.touchScheme === touch) return;
		this.touchScheme = touch;
		this.cancelPointer();
		this.setMode("normal", undefined);
	}

	/** Короткое касание: в режиме размещения переносит призрак, иначе — то же, что ЛКМ. */
	tap(viewport: Vector2): void {
		if (this.deps.isBlocked()) return;
		if (this.mode === "placement" && this.touchScheme) {
			this.moveGhost(viewport);
			return;
		}
		// Палец толще курсора: допуск экрана пересчитывается в пиксели мира у точки тапа.
		const here = planePoint(viewport, UNIT_PICK_HEIGHT);
		const beside = planePoint(viewport.add(new Vector2(TOUCH.fingerSlopPx, 0)), UNIT_PICK_HEIGHT);
		this.pickSlopPx = here !== undefined && beside !== undefined ? beside.sub(here).Magnitude : 0;
		this.click(viewport);
		this.pickSlopPx = 0;
	}

	/** Призрак постройки следует за пальцем. */
	moveGhost(viewport: Vector2): void {
		if (this.mode !== "placement") return;
		const ground = planePoint(viewport, 0);
		if (ground !== undefined) this.ghostPx = ground;
	}

	/** Протяжка одним пальцем двигает призрак, а не камеру. */
	dragMovesGhost(): boolean {
		return this.mode === "placement" && this.touchScheme;
	}

	/** Кнопка «Поставить»: строить там, где стоит призрак. */
	confirmPlacement(): void {
		const store = this.deps.getStore();
		const ground = this.ghostPx;
		if (store === undefined || ground === undefined || this.deps.isBlocked()) return;
		this.placeAt(store, ground);
	}

	/** Можно ли строить там, где сейчас призрак (для кнопки «Поставить»). */
	canConfirmPlacement(): boolean {
		return this.mode === "placement" && this.ghostAllowed;
	}

	/** Кнопка «Отмена»: выйти из режима размещения или атаки-движения. */
	cancelMode(): void {
		this.setMode("normal", undefined);
	}

	/** Рамка выделения доступна только в обычном режиме. */
	rectUpdate(from: Vector2, to: Vector2): void {
		if (this.mode !== "normal" || this.deps.isBlocked()) return;
		this.showRect(from, to);
	}

	rectFinish(from: Vector2, to: Vector2): void {
		this.rect.Visible = false;
		if (this.mode !== "normal" || this.deps.isBlocked()) return;
		this.selectInRect(from, to);
	}

	rectHide(): void {
		this.rect.Visible = false;
	}

	/** Снять выделение (на ПК — короткий ПКМ). */
	clearSelection(): void {
		const selection = this.deps.selection;
		if (selection.unitIds.size() === 0 && selection.buildingId === undefined) return;
		selection.unitIds = [];
		selection.buildingId = undefined;
		this.deps.onChanged();
	}

	/** Кнопка «Атака»: включить атаку-движение, повторное нажатие — выключить. */
	toggleAttackMove(): void {
		if (this.mode === "attackMove") this.setMode("normal", undefined);
		else this.beginAttackMove();
	}

	/** Сколько живых юнитов в отряде (подпись кнопки отряда). */
	groupSize(index: number): number {
		const store = this.deps.getStore();
		const group = this.groups[index];
		if (store === undefined || group === undefined) return 0;
		let count = 0;
		for (const id of group) {
			const unit = store.units.get(id);
			if (unit !== undefined && unit.owner === store.owner) count++;
		}
		return count;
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

	private showRect(from: Vector2, to: Vector2): void {
		this.rect.Position = new UDim2(0, math.min(from.X, to.X), 0, math.min(from.Y, to.Y));
		this.rect.Size = new UDim2(0, math.abs(to.X - from.X), 0, math.abs(to.Y - from.Y));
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

	/** Поставить постройку центром в точку земли (пиксели мира). */
	private placeAt(store: ClientStore, ground: Vector2): void {
		const kind = this.placementKind;
		const builders = this.builderIds(store);
		if (kind === undefined || builders.size() === 0) {
			this.setMode("normal", undefined);
			return;
		}
		const origin = placementOrigin(kind, ground.X, ground.Y);
		// Запрещённое место (красный призрак) — ничего не делаем, режим остаётся.
		if (!canPlaceLocally(store, this.deps.map, kind, origin.col, origin.row)) return;
		if (!canAffordBuilding(store, kind)) return;
		this.deps.send(buildArgs(kind, origin.col, origin.row), clampIds(builders));
		this.setMode("normal", undefined);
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
			this.placeAt(store, ground);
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
			this.pickSlopPx,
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
		this.clearSelection();
	}

	private beginAttackMove(): void {
		if (this.deps.isBlocked() || this.deps.selection.unitIds.size() === 0) return;
		this.setMode("attackMove", undefined);
	}

	stop(): void {
		const ids = this.deps.selection.unitIds;
		if (this.deps.isBlocked() || ids.size() === 0) return;
		this.deps.send([OP.stop, 0, 0, 0], clampIds(ids));
	}

	selectAll(): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked()) return;
		const ids: number[] = [];
		for (const [id, unit] of store.units) {
			if (unit.owner === store.owner) ids.push(id);
		}
		this.selectUnits(ids, false);
	}

	/** Запомнить текущее выделение как отряд. */
	saveGroup(index: number): void {
		if (this.deps.getStore() === undefined || this.deps.isBlocked() || this.groups[index] === undefined) return;
		const saved: number[] = [];
		for (const id of this.deps.selection.unitIds) saved.push(id);
		this.groups[index] = saved;
		this.deps.onChanged();
	}

	/** Выбрать отряд; погибшие из него выбывают. */
	selectGroup(index: number): void {
		const store = this.deps.getStore();
		if (store === undefined || this.deps.isBlocked() || this.groups[index] === undefined) return;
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
		// На ПК призрак под курсором; на таче — там, куда его перетащили.
		const ground = this.touchScheme ? this.ghostPx : planePoint(UserInputService.GetMouseLocation(), 0);
		if (ground === undefined) return;
		const origin = placementOrigin(kind, ground.X, ground.Y);
		const allowed = canPlaceLocally(store, this.deps.map, kind, origin.col, origin.row) && canAffordBuilding(store, kind);
		if (allowed !== this.ghostAllowed) {
			this.ghostAllowed = allowed;
			this.deps.onChanged();
		}
		this.deps.overlays.setGhost(kind, origin.col, origin.row, allowed);
	}
}

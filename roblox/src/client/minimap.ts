// Миникарта (спека §6.5): местность, жилы, постройки, юниты, грубый туман и рамка камеры.
// Щелчок или протяжка по миникарте переносит фокус камеры.

import { MAP_LAYOUT, WORLD } from "game/constants";
import { FOG_STATE, fogStateAt, type FogGrid } from "game/fog";
import { MAP_STUDS } from "../shared/cameraMath";
import { HUD_LAYOUT } from "../shared/touchModel";
import { unitDrawX, unitDrawY, type ClientStore } from "../shared/clientState";
import { VEIN_CODE, veinCode } from "../shared/protocol";
import { makeFrame, makePanel, THEME } from "./gui";
import { PALETTE } from "./parts";

const UserInputService = game.GetService("UserInputService");

/** Пикселей раскладки на клетку карты. */
const PX = HUD_LAYOUT.minimapPxPerTile;
const WIDTH = WORLD.cols * PX;
const HEIGHT = WORLD.rows * PX;
/** Сторона клетки грубого тумана в клетках карты. */
const FOG_CELL = 4;
const FOG_COLS = WORLD.cols / FOG_CELL;
const FOG_ROWS = WORLD.rows / FOG_CELL;
const PAD = HUD_LAYOUT.minimapPad;

function scaleRect(col: number, row: number, cols: number, rows: number): [UDim2, UDim2] {
	return [
		new UDim2(cols / WORLD.cols, 0, rows / WORLD.rows, 0),
		new UDim2(col / WORLD.cols, 0, row / WORLD.rows, 0),
	];
}

export class Minimap {
	readonly panel: Frame;
	private area: TextButton;
	private fogCells: Frame[] = [];
	private fogStates: number[] = [];
	private veinDots: Frame[] = [];
	private unitDots: Frame[] = [];
	private buildingDots = new Map<number, Frame>();
	private buildingsLayer: Frame;
	private unitsLayer: Frame;
	private viewFrame: Frame;
	private dragging = false;
	/** Карта повёрнута на 180° — как её видит камера стороны 'ai'. */
	private flipped = false;
	/** Палец, который ведёт по миникарте (тач). */
	private touch: InputObject | undefined;
	private connections: RBXScriptConnection[] = [];

	constructor(parent: Instance, onFocus: (xStuds: number, zStuds: number) => void) {
		// Стоит в левом нижнем углу дока HUD и масштабируется вместе с ним.
		this.panel = makePanel(
			parent,
			new UDim2(0, WIDTH + PAD * 2, 0, HEIGHT + PAD * 2),
			new UDim2(0, 0, 1, 0),
			new Vector2(0, 1),
			false,
		);
		const area = new Instance("TextButton");
		area.Size = new UDim2(0, WIDTH, 0, HEIGHT);
		area.Position = new UDim2(0, PAD, 0, PAD);
		area.BackgroundColor3 = PALETTE.grass;
		area.BorderSizePixel = 0;
		area.AutoButtonColor = false;
		area.Text = "";
		area.ClipsDescendants = true;
		area.Parent = this.panel;
		this.area = area;

		const river = MAP_LAYOUT.river;
		const [riverSize, riverPos] = scaleRect(river.col, 0, river.cols, WORLD.rows);
		makeFrame(area, riverSize, riverPos, PALETTE.water);
		for (const bridge of MAP_LAYOUT.bridges) {
			const [size, pos] = scaleRect(bridge.col, bridge.row, bridge.cols, bridge.rows);
			makeFrame(area, size, pos, PALETTE.bridge);
		}
		for (const forest of MAP_LAYOUT.forests) {
			const [size, pos] = scaleRect(forest.col, forest.row, forest.cols, forest.rows);
			makeFrame(area, size, pos, PALETTE.canopyDark);
		}
		for (const vein of MAP_LAYOUT.veins) {
			const dot = makeFrame(
				area,
				new UDim2(0, 6, 0, 6),
				new UDim2((vein.col + 0.5) / WORLD.cols, -3, (vein.row + 0.5) / WORLD.rows, -3),
				PALETTE.gold,
			);
			dot.ZIndex = 2;
			const stroke = new Instance("UIStroke");
			stroke.Thickness = 1.5;
			stroke.Color = Color3.fromRGB(40, 32, 20);
			stroke.Parent = dot;
			this.veinDots.push(dot);
		}

		this.buildingsLayer = makeFrame(area, new UDim2(1, 0, 1, 0), new UDim2(0, 0, 0, 0), PALETTE.grass);
		this.buildingsLayer.BackgroundTransparency = 1;
		this.buildingsLayer.ZIndex = 3;

		const fogLayer = makeFrame(area, new UDim2(1, 0, 1, 0), new UDim2(0, 0, 0, 0), PALETTE.fogOnMap);
		fogLayer.BackgroundTransparency = 1;
		fogLayer.ZIndex = 4;
		for (let row = 0; row < FOG_ROWS; row++) {
			for (let col = 0; col < FOG_COLS; col++) {
				const cell = makeFrame(
					fogLayer,
					new UDim2(1 / FOG_COLS, 1, 1 / FOG_ROWS, 1),
					new UDim2(col / FOG_COLS, 0, row / FOG_ROWS, 0),
					PALETTE.fogOnMap,
				);
				this.fogCells.push(cell);
				this.fogStates.push(-1);
			}
		}

		this.unitsLayer = makeFrame(area, new UDim2(1, 0, 1, 0), new UDim2(0, 0, 0, 0), PALETTE.grass);
		this.unitsLayer.BackgroundTransparency = 1;
		this.unitsLayer.ZIndex = 5;

		this.viewFrame = makeFrame(area, new UDim2(0, 10, 0, 10), new UDim2(0, 0, 0, 0), THEME.text);
		this.viewFrame.BackgroundTransparency = 1;
		this.viewFrame.ZIndex = 6;
		const viewStroke = new Instance("UIStroke");
		viewStroke.Thickness = 1.5;
		viewStroke.Color = THEME.text;
		viewStroke.Parent = this.viewFrame;

		// Позиция берётся из InputObject: она в той же системе координат, что и AbsolutePosition.
		// GetMouseLocation() здесь не годится — он считает от самого верха экрана, и щелчок
		// уезжал на высоту верхней вставки (58 px ≈ 27 клеток; найдено проверкой R2 в Studio).
		const focusAt = (position: Vector3) => {
			const size = area.AbsoluteSize;
			if (size.X <= 0 || size.Y <= 0) return;
			let fx = math.clamp((position.X - area.AbsolutePosition.X) / size.X, 0, 1);
			let fy = math.clamp((position.Y - area.AbsolutePosition.Y) / size.Y, 0, 1);
			if (this.flipped) {
				fx = 1 - fx;
				fy = 1 - fy;
			}
			onFocus(fx * MAP_STUDS.width, fy * MAP_STUDS.depth);
		};
		area.InputBegan.Connect((input) => {
			if (input.UserInputType === Enum.UserInputType.Touch) {
				this.touch = input;
				focusAt(input.Position);
				return;
			}
			if (input.UserInputType !== Enum.UserInputType.MouseButton1) return;
			this.dragging = true;
			focusAt(input.Position);
		});
		this.connections.push(
			UserInputService.InputEnded.Connect((input) => {
				if (input.UserInputType === Enum.UserInputType.MouseButton1) this.dragging = false;
				else if (input === this.touch) this.touch = undefined;
			}),
		);
		this.connections.push(
			UserInputService.InputChanged.Connect((input) => {
				if (this.dragging && input.UserInputType === Enum.UserInputType.MouseMovement) focusAt(input.Position);
				else if (input === this.touch) focusAt(input.Position);
			}),
		);
	}

	/** HUD пересоздаётся при смене раскладки: подписки на общий ввод снимаются. */
	destroy(): void {
		for (const connection of this.connections) connection.Disconnect();
		this.connections.clear();
		this.dragging = false;
		this.touch = undefined;
		this.panel.Destroy();
	}

	/** Повернуть миникарту вместе с видом камеры (всё содержимое поворачивается разом). */
	setFlipped(flipped: boolean): void {
		this.flipped = flipped;
		this.area.Rotation = flipped ? 180 : 0;
	}

	/** Идёт ли протяжка по миникарте: рамку выделения в мире в это время не начинать. */
	isDragging(): boolean {
		return this.dragging;
	}

	reset(): void {
		for (const [, dot] of this.buildingDots) dot.Destroy();
		this.buildingDots.clear();
		for (const dot of this.unitDots) dot.Visible = false;
		for (let i = 0; i < this.fogStates.size(); i++) this.fogStates[i] = -1;
	}

	/** Туман и постройки: меняются редко, обновляются вместе с пересчётом тумана. */
	updateSlow(store: ClientStore, fog: FogGrid): void {
		for (let row = 0; row < FOG_ROWS; row++) {
			for (let col = 0; col < FOG_COLS; col++) {
				let state: number = FOG_STATE.Unknown;
				for (let dr = 0; dr < FOG_CELL && state !== FOG_STATE.Visible; dr++) {
					for (let dc = 0; dc < FOG_CELL; dc++) {
						const tile = fogStateAt(fog, col * FOG_CELL + dc, row * FOG_CELL + dr);
						if (tile === FOG_STATE.Visible) {
							state = tile;
							break;
						}
						if (tile === FOG_STATE.Explored) state = tile;
					}
				}
				const index = row * FOG_COLS + col;
				if (this.fogStates[index] === state) continue;
				this.fogStates[index] = state;
				this.fogCells[index].BackgroundTransparency =
					state === FOG_STATE.Visible ? 1 : state === FOG_STATE.Explored ? 0.55 : 0;
			}
		}

		for (const [id, dot] of this.buildingDots) {
			if (!store.buildings.has(id)) {
				dot.Destroy();
				this.buildingDots.delete(id);
			}
		}
		for (const [id, building] of store.buildings) {
			let dot = this.buildingDots.get(id);
			if (dot === undefined) {
				const [size, pos] = scaleRect(building.col, building.row, building.cols, building.rows);
				dot = makeFrame(this.buildingsLayer, size, pos, THEME.own);
				dot.ZIndex = 3;
				this.buildingDots.set(id, dot);
			}
			const color = building.owner === store.owner ? THEME.own : THEME.enemy;
			if (dot.BackgroundColor3 !== color) dot.BackgroundColor3 = color;
		}

		for (let i = 0; i < this.veinDots.size(); i++) {
			const code = store.veins[i];
			const color =
				code === undefined || code === VEIN_CODE.neutral
					? PALETTE.gold
					: code === veinCode(store.owner)
						? THEME.own
						: THEME.enemy;
			if (this.veinDots[i].BackgroundColor3 !== color) this.veinDots[i].BackgroundColor3 = color;
		}
	}

	/** Юниты и рамка камеры: каждый кадр интерфейса. `view` — границы видимой земли в стадах. */
	updateFast(store: ClientStore, nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		let used = 0;
		for (const [, unit] of store.units) {
			let dot = this.unitDots[used];
			if (dot === undefined) {
				dot = makeFrame(this.unitsLayer, new UDim2(0, 3, 0, 3), new UDim2(0, 0, 0, 0), THEME.own);
				dot.ZIndex = 5;
				this.unitDots.push(dot);
			}
			dot.Visible = true;
			dot.BackgroundColor3 = unit.owner === store.owner ? THEME.own : THEME.enemy;
			dot.Position = new UDim2(
				unitDrawX(unit, nowSec) / WORLD.width,
				-1,
				unitDrawY(unit, nowSec) / WORLD.height,
				-1,
			);
			used++;
		}
		for (let i = used; i < this.unitDots.size(); i++) {
			if (this.unitDots[i].Visible) this.unitDots[i].Visible = false;
		}

		const x0 = math.clamp(viewMin.X / MAP_STUDS.width, 0, 1);
		const x1 = math.clamp(viewMax.X / MAP_STUDS.width, 0, 1);
		const y0 = math.clamp(viewMin.Y / MAP_STUDS.depth, 0, 1);
		const y1 = math.clamp(viewMax.Y / MAP_STUDS.depth, 0, 1);
		this.viewFrame.Position = new UDim2(x0, 0, y0, 0);
		this.viewFrame.Size = new UDim2(math.max(0.01, x1 - x0), 0, math.max(0.01, y1 - y0), 0);
	}
}

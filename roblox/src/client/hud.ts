// HUD партии (спека §6.5): золото/доход/жилы/армия, таймер, «Сдаться», нижняя контекстная
// панель с очередью найма, правая панель выделения со «Снести», строка подсказки.

import { BUILD_ORDER, BUILDINGS, ECONOMY, MAP_LAYOUT, PRODUCTION, UNITS } from "game/constants";
import type { BuildableBuildingKind, UnitType } from "game/types";
import type { ClientStore } from "../shared/clientState";
import {
	canAffordBuilding,
	canDemolish,
	canRecruit,
	formatTime,
	buildingStatusKey,
	ownVeinCount,
	resolveHudPanel,
	summarizeSelection,
	unitStateKey,
	type HudPanel,
	type UiSelection,
} from "../shared/hudModel";
import type { Strings } from "../shared/strings";
import {
	makeButton,
	makeDock,
	makeFrame,
	makeLabel,
	makePanel,
	setButtonEnabled,
	setText,
	setVisible,
	THEME,
} from "./gui";
import { MINIMAP_SIZE } from "./minimap";

const GuiService = game.GetService("GuiService");

const BUTTON_COUNT = 5;
const BUTTON_W = 118;
const BUTTON_H = 58;
const GAP = 6;
const PAD = 8;
const SLOT = 34;
const BOTTOM_W = BUTTON_COUNT * BUTTON_W + (BUTTON_COUNT - 1) * GAP + PAD * 2;
const BOTTOM_H = PAD + SLOT + GAP + BUTTON_H + PAD;
const SIDE_W = 230;
const SIDE_H = 176;
const HINT_W = 760;

export type InputMode = "normal" | "attackMove" | "placement";

export interface HudCallbacks {
	recruit: (unitType: UnitType, buildingId: number) => void;
	cancelRecruit: (slot: number, buildingId: number) => void;
	startPlacement: (kind: BuildableBuildingKind) => void;
	demolish: (buildingId: number) => void;
	surrender: () => void;
}

interface ActionButton {
	button: TextButton;
	title: TextLabel;
	detail: TextLabel;
}

interface QueueSlot {
	button: TextButton;
	bar: Frame;
}

export class Hud {
	/** Левый нижний угол: миникарта (её создаёт клиент), нижняя панель и подсказка. */
	readonly dock: Frame;
	private root: Frame;
	private goldLabel: TextLabel;
	private timeLabel: TextLabel;
	private bottom: Frame;
	private buttons: ActionButton[] = [];
	private slots: QueueSlot[] = [];
	private queueNote: TextLabel;
	private side: Frame;
	private sideTitle: TextLabel;
	private sideLines: TextLabel;
	private sideHp: TextLabel;
	private hpBack: Frame;
	private hpFill: Frame;
	private demolishButton: TextButton;
	private hint: TextLabel;
	private topLeft: Frame;
	private topRight: Frame;
	private topCenter: Frame;
	/** Панель, по которой построены кнопки в прошлый раз: обработчики читают её же. */
	private panel: HudPanel | undefined;
	private selectedBuildingId: number | undefined;

	constructor(
		parent: Instance,
		private strings: Strings,
		private callbacks: HudCallbacks,
	) {
		const root = new Instance("Frame");
		root.Size = new UDim2(1, 0, 1, 0);
		root.BackgroundTransparency = 1;
		root.Visible = false;
		root.Parent = parent;
		this.root = root;

		// --- Верх: золото, таймер, «Сдаться» -------------------------------------------------
		this.topLeft = makePanel(root, new UDim2(0, 470, 0, 36), new UDim2(0, 10, 0, 10), new Vector2(0, 0));
		this.goldLabel = makeLabel(this.topLeft, new UDim2(1, -20, 1, 0), new UDim2(0, 10, 0, 0), "", 20, true);
		this.goldLabel.RichText = true;

		this.topCenter = makePanel(root, new UDim2(0, 90, 0, 36), new UDim2(0.5, 0, 0, 10), new Vector2(0.5, 0));
		this.timeLabel = makeLabel(this.topCenter, new UDim2(1, 0, 1, 0), new UDim2(0, 0, 0, 0), "0:00", 22, true);
		this.timeLabel.TextXAlignment = Enum.TextXAlignment.Center;

		this.topRight = makePanel(root, new UDim2(0, 120, 0, 36), new UDim2(1, -10, 0, 10), new Vector2(1, 0));
		const surrender = makeButton(
			this.topRight,
			new UDim2(1, -8, 1, -8),
			new UDim2(0, 4, 0, 4),
			strings.surrender,
			18,
		);
		surrender.Activated.Connect(() => this.callbacks.surrender());

		// --- Низ: очередь и кнопки ------------------------------------------------------------
		// Миникарта, панель и подсказка стоят в одном доке: общий масштаб, зазоры не разъезжаются.
		const panelLeft = MINIMAP_SIZE.width + 10;
		this.dock = makeDock(
			root,
			new UDim2(0, panelLeft + math.max(BOTTOM_W, HINT_W), 0, math.max(MINIMAP_SIZE.height, BOTTOM_H + 30)),
			new UDim2(0, 10, 1, -10),
			new Vector2(0, 1),
		);
		this.bottom = makePanel(
			this.dock,
			new UDim2(0, BOTTOM_W, 0, BOTTOM_H),
			new UDim2(0, panelLeft, 1, 0),
			new Vector2(0, 1),
			false,
		);
		for (let i = 0; i < PRODUCTION.queueSize; i++) {
			const slot = makeButton(
				this.bottom,
				new UDim2(0, SLOT * 2.4, 0, SLOT),
				new UDim2(0, PAD + i * (SLOT * 2.4 + GAP), 0, PAD),
				"",
				15,
			);
			slot.BackgroundColor3 = THEME.slot;
			slot.ClipsDescendants = true;
			const bar = makeFrame(slot, new UDim2(0, 0, 0, 4), new UDim2(0, 0, 1, -4), THEME.good);
			const index = i;
			slot.Activated.Connect(() => {
				const panel = this.panel;
				// Текущий заказ (слот 0) уже готовится — его отменить нельзя, как в вебе.
				if (panel === undefined || panel.kind !== "recruit" || index === 0) return;
				this.callbacks.cancelRecruit(index, panel.buildingId);
			});
			this.slots.push({ button: slot, bar });
		}
		this.queueNote = makeLabel(
			this.bottom,
			new UDim2(1, -PAD * 2, 0, SLOT),
			new UDim2(0, PAD, 0, PAD),
			"",
			17,
		);
		this.queueNote.TextColor3 = THEME.textDim;

		for (let i = 0; i < BUTTON_COUNT; i++) {
			const button = makeButton(
				this.bottom,
				new UDim2(0, BUTTON_W, 0, BUTTON_H),
				new UDim2(0, PAD + i * (BUTTON_W + GAP), 0, PAD + SLOT + GAP),
				"",
				16,
			);
			const title = makeLabel(button, new UDim2(1, -12, 0, 24), new UDim2(0, 8, 0, 6), "", 19, true);
			const detail = makeLabel(button, new UDim2(1, -12, 0, 20), new UDim2(0, 8, 0, 32), "", 16);
			detail.TextColor3 = THEME.gold;
			const index = i;
			button.Activated.Connect(() => this.onAction(index));
			this.buttons.push({ button, title, detail });
		}

		// --- Справа: выделение -----------------------------------------------------------------
		this.side = makePanel(root, new UDim2(0, SIDE_W, 0, SIDE_H), new UDim2(1, -10, 1, -10), new Vector2(1, 1));
		this.sideTitle = makeLabel(this.side, new UDim2(1, -20, 0, 24), new UDim2(0, 10, 0, 6), "", 20, true);
		this.sideLines = makeLabel(this.side, new UDim2(1, -20, 0, 88), new UDim2(0, 10, 0, 30), "", 16);
		this.sideLines.TextYAlignment = Enum.TextYAlignment.Top;
		this.sideLines.TextWrapped = true;
		this.hpBack = makeFrame(this.side, new UDim2(1, -20, 0, 8), new UDim2(0, 10, 1, -52), THEME.slot);
		this.hpFill = makeFrame(this.hpBack, new UDim2(1, 0, 1, 0), new UDim2(0, 0, 0, 0), THEME.good);
		this.sideHp = makeLabel(this.side, new UDim2(0.5, 0, 0, 22), new UDim2(0, 10, 1, -40), "", 17);
		this.demolishButton = makeButton(
			this.side,
			new UDim2(0, 96, 0, 28),
			new UDim2(1, -106, 1, -38),
			strings.demolish,
			17,
		);
		this.demolishButton.Activated.Connect(() => {
			if (this.selectedBuildingId !== undefined) this.callbacks.demolish(this.selectedBuildingId);
		});

		// --- Подсказка -------------------------------------------------------------------------
		this.hint = makeLabel(
			this.dock,
			new UDim2(0, HINT_W, 0, 22),
			new UDim2(0, panelLeft + 4, 1, -(BOTTOM_H + 26)),
			"",
			17,
		);
		this.hint.TextStrokeTransparency = 0.4;

		this.layoutTop();
	}

	/** Верхние панели не должны перекрываться системной полосой Roblox. */
	layoutTop(): void {
		const inset = GuiService.TopbarInset;
		const left = math.max(10, inset.Min.X + 6);
		const camera = game.GetService("Workspace").CurrentCamera;
		const viewportWidth = camera !== undefined ? camera.ViewportSize.X : 1280;
		const right = inset.Max.X > 0 ? math.max(10, viewportWidth - inset.Max.X + 6) : 10;
		this.topLeft.Position = new UDim2(0, left, 0, 10);
		this.topRight.Position = new UDim2(1, -right, 0, 10);
	}

	setVisible(visible: boolean): void {
		setVisible(this.root, visible);
	}

	private onAction(index: number): void {
		const panel = this.panel;
		if (panel === undefined) return;
		if (panel.kind === "recruit") {
			const unitType = panel.unitTypes[index];
			if (unitType !== undefined) this.callbacks.recruit(unitType, panel.buildingId);
			return;
		}
		const kind = BUILD_ORDER[index];
		if (kind !== undefined) this.callbacks.startPlacement(kind);
	}

	update(store: ClientStore, selection: UiSelection, mode: InputMode): void {
		const strings = this.strings;

		const limit = ECONOMY.armyLimit;
		setText(
			this.goldLabel,
			`<font color="#F0C648">${strings.gold} ${store.gold}</font>   +${string.format("%.0f", store.incomePerSec)}${strings.perSec}` +
				`   ·   ${strings.veins} ${ownVeinCount(store)}/${MAP_LAYOUT.veins.size()}` +
				`   ·   ${strings.army} ${store.army}/${limit}`,
		);
		setText(this.timeLabel, formatTime(store.timeSec));

		const panel = resolveHudPanel(store, selection);
		this.panel = panel;
		this.updateBottom(store, panel);
		this.updateSide(store, selection);

		let hint = strings.hintDefault;
		if (mode === "attackMove") hint = strings.hintAttackMove;
		else if (mode === "placement") hint = strings.hintPlacement;
		else if (panel.kind === "recruit" && panel.queue !== undefined && panel.queue.orders.size() > 1) {
			hint = strings.hintBuilding;
		}
		setText(this.hint, hint);
	}

	private updateBottom(store: ClientStore, panel: HudPanel): void {
		const strings = this.strings;
		for (let i = 0; i < BUTTON_COUNT; i++) {
			const item = this.buttons[i];
			if (panel.kind === "recruit") {
				const unitType = panel.unitTypes[i];
				setVisible(item.button, unitType !== undefined);
				if (unitType === undefined) continue;
				const stats = UNITS[unitType];
				setText(item.title, strings.unitNames[unitType]);
				setText(item.detail, `${stats.cost} ${strings.goldShort} · ${stats.buildTimeSec}${strings.secShort}`);
				const enabled = canRecruit(store, panel, unitType);
				setButtonEnabled(item.button, enabled);
				item.title.TextColor3 = enabled ? THEME.text : THEME.textDim;
			} else {
				const kind = BUILD_ORDER[i];
				setVisible(item.button, kind !== undefined);
				if (kind === undefined) continue;
				const stats = BUILDINGS[kind];
				setText(item.title, strings.buildingNames[kind]);
				setText(
					item.detail,
					`${stats.cost ?? 0} ${strings.goldShort} · ${stats.buildTimeSec ?? 0}${strings.secShort}`,
				);
				const enabled = canAffordBuilding(store, kind);
				setButtonEnabled(item.button, enabled);
				item.title.TextColor3 = enabled ? THEME.text : THEME.textDim;
			}
		}

		const queue = panel.kind === "recruit" ? panel.queue : undefined;
		const count = queue !== undefined ? queue.orders.size() : 0;
		for (let i = 0; i < this.slots.size(); i++) {
			const slot = this.slots[i];
			const order = queue !== undefined ? queue.orders[i] : undefined;
			setVisible(slot.button, order !== undefined);
			if (order === undefined || queue === undefined) continue;
			let text = strings.unitNames[order];
			if (i === 0) {
				text = queue.waiting ? strings.queuePaused : `${text} ${math.floor(queue.progress * 100)}%`;
				slot.bar.Size = new UDim2(queue.waiting ? 1 : queue.progress, 0, 0, 4);
				slot.bar.BackgroundColor3 = queue.waiting ? THEME.warn : THEME.good;
			} else {
				slot.bar.Size = new UDim2(0, 0, 0, 4);
			}
			setText(slot.button, text);
		}
		let note = "";
		if (panel.kind === "recruit" && !panel.ready) note = strings.notReady;
		else if (panel.kind === "recruit" && count === 0) note = strings.queueEmpty;
		setText(this.queueNote, note);
		setVisible(this.queueNote, note !== "");
	}

	private setHp(hp: number, maxHp: number): void {
		const fraction = maxHp > 0 ? math.clamp(hp / maxHp, 0, 1) : 0;
		this.hpFill.Size = new UDim2(fraction, 0, 1, 0);
		this.hpFill.BackgroundColor3 = fraction > 0.6 ? THEME.good : fraction > 0.3 ? THEME.warn : THEME.bad;
		setText(this.sideHp, `${this.strings.hp}: ${math.ceil(hp)}/${math.ceil(maxHp)}`);
	}

	private updateSide(store: ClientStore, selection: UiSelection): void {
		const strings = this.strings;
		this.selectedBuildingId = undefined;
		const building = selection.buildingId !== undefined ? store.buildings.get(selection.buildingId) : undefined;
		if (building !== undefined) {
			setVisible(this.side, true);
			setText(this.sideTitle, strings.buildingNames[building.kind]);
			const status = buildingStatusKey(building);
			setText(
				this.sideLines,
				status === "construction"
					? `${strings.underConstruction} ${math.floor(building.progress * 100)}%`
					: status === "mining"
						? strings.mineIncome
						: strings.buildingReady,
			);
			this.setHp(building.hp, building.maxHp);
			const demolishable = canDemolish(store, building);
			setVisible(this.demolishButton, demolishable);
			if (demolishable) this.selectedBuildingId = building.id;
			return;
		}
		const summary = summarizeSelection(store, selection);
		if (summary.total === 0) {
			setVisible(this.side, false);
			return;
		}
		setVisible(this.side, true);
		setVisible(this.demolishButton, false);
		if (summary.counts.size() === 1) {
			const only = summary.counts[0];
			setText(
				this.sideTitle,
				only.count > 1 ? `${strings.unitNames[only.unitType]} × ${only.count}` : strings.unitNames[only.unitType],
			);
			// У одного юнита — чем он занят; у группы одного типа строка пустая.
			let state = "";
			if (summary.total === 1) {
				for (const id of selection.unitIds) {
					const unit = store.units.get(id);
					if (unit !== undefined) state = strings.unitStates[unitStateKey(unit)];
				}
			}
			setText(this.sideLines, state);
		} else {
			setText(this.sideTitle, `${strings.army}: ${summary.total}`);
			let lines = "";
			for (const item of summary.counts) {
				lines += `${lines === "" ? "" : "\n"}${strings.unitNames[item.unitType]} × ${item.count}`;
			}
			setText(this.sideLines, lines);
		}
		this.setHp(summary.hp, summary.maxHp);
	}
}

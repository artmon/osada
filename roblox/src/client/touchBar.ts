// Ряд тач-кнопок над нижней панелью (спека §6.4): «Атака», «Стоп», «Снять», «Все», отряды
// 1–3 (тап — выбрать, долгое нажатие — запомнить), зум «+» и «−»; в режиме размещения —
// «Поставить» и «Отмена». На ПК ряд не создаётся: там это клавиши.

import type { Strings } from "../shared/strings";
import { TOUCH, type HudMetrics } from "../shared/touchModel";
import { makeButton, makeLabel, setButtonEnabled, setText, setVisible, THEME } from "./gui";
import type { InputMode } from "./hud";

export interface TouchBarCallbacks {
	attackMove: () => void;
	stop: () => void;
	deselect: () => void;
	selectAll: () => void;
	selectGroup: (index: number) => void;
	saveGroup: (index: number) => void;
	/** Зум: `steps` > 0 — приблизить. */
	zoom: (steps: number) => void;
	confirmPlacement: () => void;
	cancelMode: () => void;
}

export interface TouchBarState {
	mode: InputMode;
	/** Выделены свои юниты — им можно приказывать. */
	hasUnits: boolean;
	/** Выделено хоть что-то (юниты или постройка). */
	hasSelection: boolean;
	hasArmy: boolean;
	canPlace: boolean;
	groupSizes: number[];
}

interface GroupButton {
	button: TextButton;
	count: TextLabel;
}

export class TouchBar {
	private root: Frame;
	private normal: Frame;
	private placement: Frame;
	private attack: TextButton;
	private stop: TextButton;
	private deselect: TextButton;
	private all: TextButton;
	private groups: GroupButton[] = [];
	private place: TextButton;

	constructor(
		parent: Instance,
		panelLeft: number,
		private metrics: HudMetrics,
		strings: Strings,
		private callbacks: TouchBarCallbacks,
	) {
		const m = metrics;
		const root = new Instance("Frame");
		root.Size = new UDim2(0, m.barW, 0, m.barButton);
		root.Position = new UDim2(0, panelLeft, 1, -(m.bottomH + m.gap));
		root.AnchorPoint = new Vector2(0, 1);
		root.BackgroundTransparency = 1;
		root.BorderSizePixel = 0;
		root.Parent = parent;
		this.root = root;

		const wide = m.barButton * 3 + m.gap * 2;
		this.normal = this.makeRow(m.barW);
		// Ряд размещения — ровно под две кнопки: пустая правая часть касания не съедает.
		this.placement = this.makeRow(wide * 2 + m.gap);
		this.placement.Visible = false;

		let slot = 0;
		const add = (text: string, textSize: number): TextButton => {
			const button = makeButton(
				this.normal,
				new UDim2(0, m.barButton, 0, m.barButton),
				new UDim2(0, slot * (m.barButton + m.gap), 0, 0),
				text,
				textSize,
			);
			slot++;
			return button;
		};
		this.attack = add(strings.touchAttack, 16);
		this.attack.Activated.Connect(() => this.callbacks.attackMove());
		this.stop = add(strings.touchStop, 16);
		this.stop.Activated.Connect(() => this.callbacks.stop());
		this.deselect = add(strings.touchDeselect, 16);
		this.deselect.Activated.Connect(() => this.callbacks.deselect());
		this.all = add(strings.touchAll, 16);
		this.all.Activated.Connect(() => this.callbacks.selectAll());
		for (let i = 0; i < TOUCH.groupCount; i++) this.addGroup(add(`${i + 1}`, 22), i);
		const zoomIn = add("+", 28);
		zoomIn.Activated.Connect(() => this.callbacks.zoom(TOUCH.zoomButtonSteps));
		const zoomOut = add("−", 28);
		zoomOut.Activated.Connect(() => this.callbacks.zoom(-TOUCH.zoomButtonSteps));

		this.place = makeButton(this.placement, new UDim2(0, wide, 0, m.barButton), new UDim2(0, 0, 0, 0), strings.touchPlace, 20);
		this.place.Activated.Connect(() => this.callbacks.confirmPlacement());
		const cancel = makeButton(
			this.placement,
			new UDim2(0, wide, 0, m.barButton),
			new UDim2(0, wide + m.gap, 0, 0),
			strings.touchCancel,
			20,
		);
		cancel.Activated.Connect(() => this.callbacks.cancelMode());
	}

	/**
	 * Ряд поглощает касания: погашенная кнопка (`Active = false`) и зазоры между кнопками
	 * иначе пропускали бы тап в мир — приказом или прыжком призрака под кнопку.
	 */
	private makeRow(width: number): Frame {
		const row = new Instance("Frame");
		row.Size = new UDim2(0, width, 1, 0);
		row.Active = true;
		row.BackgroundTransparency = 1;
		row.BorderSizePixel = 0;
		row.Parent = this.root;
		return row;
	}

	/** Кнопка отряда: тап выбирает, долгое нажатие запоминает текущее выделение. */
	private addGroup(button: TextButton, index: number): void {
		const count = makeLabel(button, new UDim2(1, -6, 0, 16), new UDim2(0, 0, 1, -18), "", 14);
		count.TextXAlignment = Enum.TextXAlignment.Right;
		count.TextColor3 = THEME.gold;
		this.groups.push({ button, count });

		let pressId = 0;
		let held = false;
		let saved = false;
		button.InputBegan.Connect((input) => {
			const kind = input.UserInputType;
			if (kind !== Enum.UserInputType.Touch && kind !== Enum.UserInputType.MouseButton1) return;
			pressId++;
			const id = pressId;
			held = true;
			saved = false;
			task.delay(TOUCH.longPressSec, () => {
				if (!held || id !== pressId) return;
				saved = true;
				this.callbacks.saveGroup(index);
				// Вспышка: отряд запомнен.
				button.BackgroundColor3 = THEME.good;
				task.delay(0.25, () => {
					button.BackgroundColor3 = THEME.button;
				});
			});
		});
		button.InputEnded.Connect((input) => {
			const kind = input.UserInputType;
			if (kind === Enum.UserInputType.Touch || kind === Enum.UserInputType.MouseButton1) held = false;
		});
		button.Activated.Connect(() => {
			// Отпускание после долгого нажатия — не выбор отряда.
			if (!saved) this.callbacks.selectGroup(index);
		});
	}

	update(state: TouchBarState): void {
		const placing = state.mode === "placement";
		setVisible(this.normal, !placing);
		setVisible(this.placement, placing);
		if (placing) {
			setButtonEnabled(this.place, state.canPlace);
			return;
		}
		setButtonEnabled(this.attack, state.hasUnits);
		setButtonEnabled(this.stop, state.hasUnits);
		setButtonEnabled(this.deselect, state.hasSelection);
		setButtonEnabled(this.all, state.hasArmy);
		// Включённая атака-движение подсвечена: следующий тап по земле — приказ.
		if (state.hasUnits) {
			const color = state.mode === "attackMove" ? THEME.bad : THEME.button;
			if (this.attack.BackgroundColor3 !== color) this.attack.BackgroundColor3 = color;
		}
		for (let i = 0; i < this.groups.size(); i++) {
			const size = state.groupSizes[i] ?? 0;
			setText(this.groups[i].count, size > 0 ? `${size}` : "");
		}
	}
}

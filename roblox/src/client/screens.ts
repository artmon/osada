// Экраны поверх игры (спека §6.5): меню, «Как играть», итог партии, подтверждение сдачи.
// Кнопки высотой 56 px раскладки: на телефоне (масштаб не меньше 0,8) это не меньше 44 pt.

import type { ClientStore } from "../shared/clientState";
import { formatTime } from "../shared/hudModel";
import { OUTCOME_CODE } from "../shared/protocol";
import type { Strings } from "../shared/strings";
import { makeButton, makeLabel, makePanel, setText, setVisible, THEME } from "./gui";

const CENTER = new Vector2(0.5, 0.5);
const BUTTON_H = 56;
const HELP_W = 680;
const HELP_H = 560;

function makeShade(parent: Instance, transparency: number): Frame {
	const shade = new Instance("Frame");
	shade.Size = new UDim2(1, 0, 1, 0);
	shade.BackgroundColor3 = Color3.fromRGB(8, 6, 4);
	shade.BackgroundTransparency = transparency;
	shade.BorderSizePixel = 0;
	// Затемнение перехватывает щелчки: мир под открытым экраном не получает приказов.
	shade.Active = true;
	shade.Visible = false;
	shade.Parent = parent;
	return shade;
}

function centered(label: TextLabel): TextLabel {
	label.TextXAlignment = Enum.TextXAlignment.Center;
	return label;
}

export interface ScreenCallbacks {
	startSolo: () => void;
	findOpponent: () => void;
	cancelSearch: () => void;
	/** «В меню» с экрана итога. */
	toMenu: () => void;
	/** «Ещё раз»: новая партия в том же режиме. */
	playAgain: () => void;
	confirmSurrender: () => void;
}

export class Screens {
	private menu: Frame;
	private soloButton: TextButton;
	private pvpButton: TextButton;
	private menuNotice: TextLabel;
	private searching: Frame;
	private status: Frame;
	private statusText: TextLabel;
	private pause: Frame;
	private pauseTime: TextLabel;
	private confirmQuestion: TextLabel;
	private help: Frame;
	private helpPanel: Frame;
	private outcome: Frame;
	private outcomeTitle: TextLabel;
	private outcomeValues: TextLabel[] = [];
	private confirm: Frame;

	constructor(
		parent: Instance,
		private strings: Strings,
		private callbacks: ScreenCallbacks,
	) {
		// --- Меню ------------------------------------------------------------------------------
		this.menu = makeShade(parent, 0.35);
		const menuPanel = makePanel(this.menu, new UDim2(0, 420, 0, 424), new UDim2(0.5, 0, 0.5, 0), CENTER);
		const title = centered(makeLabel(menuPanel, new UDim2(1, 0, 0, 70), new UDim2(0, 0, 0, 18), strings.title, 60, true));
		title.TextColor3 = THEME.gold;
		const subtitle = centered(
			makeLabel(menuPanel, new UDim2(1, -40, 0, 44), new UDim2(0, 20, 0, 90), strings.subtitle, 18),
		);
		subtitle.TextWrapped = true;
		subtitle.TextColor3 = THEME.textDim;
		this.soloButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 150), strings.menuSolo, 24);
		this.soloButton.Activated.Connect(() => this.callbacks.startSolo());
		this.pvpButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 218), strings.menuPvp, 24);
		this.pvpButton.Activated.Connect(() => this.callbacks.findOpponent());
		const helpButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 286), strings.menuHelp, 20);
		helpButton.Activated.Connect(() => this.showHelp(true));
		// Почему игрок вернулся в меню: матч отменён, телепорт не удался и т. п. (спека §7.1).
		this.menuNotice = centered(makeLabel(menuPanel, new UDim2(1, -40, 0, 56), new UDim2(0, 20, 0, 352), "", 17));
		this.menuNotice.TextWrapped = true;
		this.menuNotice.TextColor3 = THEME.warn;

		// --- Ожидание: подключение, телепорт, соперник ещё не пришёл ----------------------------
		this.status = makeShade(parent, 0.35);
		const statusPanel = makePanel(this.status, new UDim2(0, 460, 0, 120), new UDim2(0.5, 0, 0.5, 0), CENTER);
		this.statusText = centered(makeLabel(statusPanel, new UDim2(1, -40, 1, -20), new UDim2(0, 20, 0, 10), "", 22, true));
		this.statusText.TextWrapped = true;

		// --- Пауза: соперник отключился (спека §7.2) --------------------------------------------
		this.pause = makeShade(parent, 0.5);
		const pausePanel = makePanel(this.pause, new UDim2(0, 460, 0, 170), new UDim2(0.5, 0, 0.5, 0), CENTER);
		const pauseTitle = centered(makeLabel(pausePanel, new UDim2(1, -40, 0, 44), new UDim2(0, 20, 0, 16), strings.pauseTitle, 26, true));
		pauseTitle.TextColor3 = THEME.warn;
		centered(makeLabel(pausePanel, new UDim2(1, -40, 0, 30), new UDim2(0, 20, 0, 66), strings.pauseLeft, 19));
		this.pauseTime = centered(makeLabel(pausePanel, new UDim2(1, -40, 0, 44), new UDim2(0, 20, 0, 104), "", 34, true));

		// --- Поиск соперника -------------------------------------------------------------------
		this.searching = makeShade(parent, 0.35);
		const searchPanel = makePanel(this.searching, new UDim2(0, 420, 0, 170), new UDim2(0.5, 0, 0.5, 0), CENTER);
		centered(makeLabel(searchPanel, new UDim2(1, -40, 0, 60), new UDim2(0, 20, 0, 18), strings.searching, 24, true));
		const cancelSearch = makeButton(searchPanel, new UDim2(0, 200, 0, BUTTON_H), new UDim2(0.5, -100, 1, -(BUTTON_H + 14)), strings.cancel, 20);
		cancelSearch.Activated.Connect(() => this.callbacks.cancelSearch());

		// --- «Как играть» ----------------------------------------------------------------------
		this.help = makeShade(parent, 0.45);
		const helpPanel = makePanel(this.help, new UDim2(0, HELP_W, 0, HELP_H), new UDim2(0.5, 0, 0.5, 0), CENTER);
		this.helpPanel = helpPanel;
		centered(makeLabel(helpPanel, new UDim2(1, 0, 0, 40), new UDim2(0, 0, 0, 8), strings.menuHelp, 26, true));
		const scroll = new Instance("ScrollingFrame");
		scroll.Size = new UDim2(1, -32, 1, -(52 + BUTTON_H + 20));
		scroll.Position = new UDim2(0, 16, 0, 52);
		scroll.BackgroundTransparency = 1;
		scroll.BorderSizePixel = 0;
		scroll.ScrollBarThickness = 6;
		scroll.ScrollBarImageColor3 = THEME.panelEdge;
		scroll.AutomaticCanvasSize = Enum.AutomaticSize.Y;
		scroll.CanvasSize = new UDim2(0, 0, 0, 0);
		scroll.Parent = helpPanel;
		const list = new Instance("UIListLayout");
		list.Padding = new UDim(0, 6);
		list.SortOrder = Enum.SortOrder.LayoutOrder;
		list.Parent = scroll;
		let order = 0;
		for (const section of strings.help) {
			const heading = makeLabel(scroll, new UDim2(1, -12, 0, 30), new UDim2(0, 0, 0, 0), section.title, 21, true);
			heading.TextColor3 = THEME.gold;
			heading.LayoutOrder = order++;
			for (const line of section.lines) {
				const text = makeLabel(scroll, new UDim2(1, -12, 0, 0), new UDim2(0, 0, 0, 0), line, 18);
				text.AutomaticSize = Enum.AutomaticSize.Y;
				text.TextWrapped = true;
				text.TextYAlignment = Enum.TextYAlignment.Top;
				text.LayoutOrder = order++;
			}
		}
		const closeHelp = makeButton(helpPanel, new UDim2(0, 160, 0, BUTTON_H), new UDim2(0.5, -80, 1, -(BUTTON_H + 10)), strings.close, 20);
		closeHelp.Activated.Connect(() => this.showHelp(false));

		// --- Итог партии -----------------------------------------------------------------------
		this.outcome = makeShade(parent, 0.5);
		const outcomePanel = makePanel(this.outcome, new UDim2(0, 400, 0, 310), new UDim2(0.5, 0, 0.5, 0), CENTER);
		this.outcomeTitle = centered(
			makeLabel(outcomePanel, new UDim2(1, 0, 0, 60), new UDim2(0, 0, 0, 14), "", 44, true),
		);
		const rows = [strings.statTime, strings.statProduced, strings.statLost, strings.statSpent];
		for (let i = 0; i < rows.size(); i++) {
			makeLabel(outcomePanel, new UDim2(0.6, 0, 0, 28), new UDim2(0, 30, 0, 86 + i * 32), rows[i], 20);
			const value = makeLabel(outcomePanel, new UDim2(0.3, 0, 0, 28), new UDim2(0.7, -30, 0, 86 + i * 32), "", 20, true);
			value.TextXAlignment = Enum.TextXAlignment.Right;
			this.outcomeValues.push(value);
		}
		const again = makeButton(outcomePanel, new UDim2(0, 160, 0, BUTTON_H), new UDim2(0, 30, 1, -(BUTTON_H + 18)), strings.again, 22);
		again.Activated.Connect(() => this.callbacks.playAgain());
		const toMenu = makeButton(outcomePanel, new UDim2(0, 160, 0, BUTTON_H), new UDim2(1, -190, 1, -(BUTTON_H + 18)), strings.toMenu, 22);
		toMenu.Activated.Connect(() => this.callbacks.toMenu());

		// --- Подтверждение сдачи ----------------------------------------------------------------
		this.confirm = makeShade(parent, 0.5);
		const confirmPanel = makePanel(this.confirm, new UDim2(0, 420, 0, 170), new UDim2(0.5, 0, 0.5, 0), CENTER);
		const question = centered(
			makeLabel(confirmPanel, new UDim2(1, -40, 0, 70), new UDim2(0, 20, 0, 14), strings.surrenderQuestion, 21),
		);
		question.TextWrapped = true;
		this.confirmQuestion = question;
		const yes = makeButton(confirmPanel, new UDim2(0, 170, 0, BUTTON_H), new UDim2(0, 30, 1, -(BUTTON_H + 14)), strings.yes, 20);
		yes.Activated.Connect(() => {
			this.showConfirm(false);
			this.callbacks.confirmSurrender();
		});
		const no = makeButton(confirmPanel, new UDim2(0, 170, 0, BUTTON_H), new UDim2(1, -200, 1, -(BUTTON_H + 14)), strings.no, 20);
		no.Activated.Connect(() => this.showConfirm(false));
	}

	/** Справка не выше окна: на телефоне панель ужимается, текст прокручивается. */
	layout(viewportHeight: number, scale: number): void {
		const height = math.min(HELP_H, math.floor(viewportHeight / scale) - 24);
		this.helpPanel.Size = new UDim2(0, HELP_W, 0, math.max(200, height));
	}

	/** `notice` — сообщение под кнопками; без него прежнее стирается. */
	showMenu(visible: boolean, notice = ""): void {
		setVisible(this.menu, visible);
		if (visible) {
			setText(this.menuNotice, notice);
			setText(this.soloButton, this.strings.menuSolo);
			setText(this.pvpButton, this.strings.menuPvp);
		}
	}

	/** Нажатая кнопка режима показывает ожидание, пока сервер не ответил. */
	setConnecting(pvp: boolean): void {
		setText(pvp ? this.pvpButton : this.soloButton, this.strings.connecting);
	}

	showSearching(visible: boolean): void {
		setVisible(this.searching, visible);
	}

	/** Экран ожидания с текстом; `undefined` — скрыть. */
	showStatus(text: string | undefined): void {
		if (text !== undefined) setText(this.statusText, text);
		setVisible(this.status, text !== undefined);
	}

	/** Отсчёт паузы в секундах; `undefined` — паузы нет. */
	showPause(secondsLeft: number | undefined): void {
		if (secondsLeft !== undefined) setText(this.pauseTime, formatTime(secondsLeft));
		setVisible(this.pause, secondsLeft !== undefined);
	}

	showHelp(visible: boolean): void {
		setVisible(this.help, visible);
	}

	/** `pvp` — вопрос напоминает, что победа уйдёт сопернику. */
	showConfirm(visible: boolean, pvp = false): void {
		if (visible) {
			setText(this.confirmQuestion, pvp ? this.strings.surrenderQuestionPvp : this.strings.surrenderQuestion);
		}
		setVisible(this.confirm, visible);
	}

	/** Показать итог по состоянию клиента; `undefined` — скрыть. */
	showOutcome(store: ClientStore | undefined): void {
		if (store === undefined) {
			setVisible(this.outcome, false);
			return;
		}
		const strings = this.strings;
		let title = strings.serverError;
		let color: Color3 = THEME.warn;
		if (store.outcome === OUTCOME_CODE.victory) {
			title = strings.victory;
			color = THEME.good;
		} else if (store.outcome === OUTCOME_CODE.defeat) {
			title = strings.defeat;
			color = THEME.bad;
		} else if (store.outcome === OUTCOME_CODE.draw) {
			title = strings.draw;
		}
		setText(this.outcomeTitle, title);
		this.outcomeTitle.TextColor3 = color;
		setText(this.outcomeValues[0], formatTime(store.timeSec));
		setText(this.outcomeValues[1], `${store.stats.produced}`);
		setText(this.outcomeValues[2], `${store.stats.lost}`);
		setText(this.outcomeValues[3], `${store.stats.goldSpent}`);
		setVisible(this.outcome, true);
		setVisible(this.confirm, false);
	}

	isOutcomeVisible(): boolean {
		return this.outcome.Visible;
	}

	/** Открыт ли экран, перекрывающий игру: ввод в мир и горячие клавиши в это время молчат. */
	isBlocking(): boolean {
		return (
			this.menu.Visible ||
			this.searching.Visible ||
			this.status.Visible ||
			this.pause.Visible ||
			this.help.Visible ||
			this.outcome.Visible ||
			this.confirm.Visible
		);
	}
}

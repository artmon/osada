// Экраны поверх игры (спека §6.5): меню, «Как играть», таблица лидеров, итог партии,
// подтверждение сдачи.
// Кнопки высотой 56 px раскладки: на телефоне (масштаб не меньше 0,8) это не меньше 44 pt.

import type { ClientStore } from "../shared/clientState";
import { formatTime } from "../shared/hudModel";
import { OUTCOME_CODE } from "../shared/protocol";
import { RATING } from "game/constants";
import { boardName } from "../shared/ratingText";
import type { IconName } from "../shared/iconModel";
import type { Strings } from "../shared/strings";
import { makeButton, makeLabel, makePanel, setText, setVisible, THEME } from "./gui";
import { IconSlot, type IconFactory } from "./icons";

const CENTER = new Vector2(0.5, 0.5);
/** Панель меню — справа: слева виден замок, а левый верхний угол занят кнопками Roblox. */
const MENU_X = 0.74;
const BUTTON_H = 56;
const HELP_W = 680;
const HELP_H = 560;
const BOARD_W = 520;
const BOARD_H = 560;
const BOARD_ROW_H = 30;
const OUTCOME_H = 310;
/** Строка рейтинга на экране итога: панель становится выше на столько. */
const OUTCOME_RATING_H = 40;

/**
 * Затемнение под экраном. Это кнопка без текста, а не Frame: `Active` у Frame закрывает от
 * щелчков только мир, а кнопки интерфейса под ним продолжают нажиматься — сквозь открытую
 * таблицу или справку запускалась партия из меню.
 */
function makeShade(parent: Instance, transparency: number): GuiObject {
	const shade = new Instance("TextButton");
	shade.Text = "";
	shade.AutoButtonColor = false;
	shade.Size = new UDim2(1, 0, 1, 0);
	shade.BackgroundColor3 = Color3.fromRGB(8, 6, 4);
	shade.BackgroundTransparency = transparency;
	shade.BorderSizePixel = 0;
	shade.Active = true;
	shade.Visible = false;
	shade.Parent = parent;
	return shade;
}

/** Название игры: золото с перепадом цвета и тёмной обводкой. */
function decorateTitle(title: TextLabel): void {
	title.FontFace = new Font(Font.fromEnum(Enum.Font.Merriweather).Family, Enum.FontWeight.Heavy);
	title.TextColor3 = new Color3(1, 1, 1);
	const gradient = new Instance("UIGradient");
	gradient.Rotation = 90;
	gradient.Color = new ColorSequence(Color3.fromRGB(255, 232, 140), Color3.fromRGB(226, 150, 40));
	gradient.Parent = title;
	const stroke = new Instance("UIStroke");
	stroke.Color = Color3.fromRGB(58, 32, 10);
	stroke.Thickness = 3;
	stroke.Parent = title;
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
	/** Открыта таблица лидеров: запросить её у сервера. */
	openBoard: () => void;
	/** «Ещё раз»: новая партия в том же режиме. */
	playAgain: () => void;
	confirmSurrender: () => void;
}

export class Screens {
	private menu: GuiObject;
	private soloButton: TextButton;
	private pvpButton: TextButton;
	private menuNotice: TextLabel;
	private menuIcons: { slot: IconSlot; name: IconName }[] = [];
	private menuProfile: TextLabel;
	private board: GuiObject;
	private boardPanel: Frame;
	private boardList: ScrollingFrame;
	private boardStatus: TextLabel;
	private boardOwn: TextLabel;
	private boardRows: { frame: Frame; rank: TextLabel; name: TextLabel; rating: TextLabel }[] = [];
	private outcomePanel: Frame;
	private outcomeRating: TextLabel;
	private searching: GuiObject;
	private status: GuiObject;
	private statusText: TextLabel;
	private pause: GuiObject;
	private pauseTime: TextLabel;
	private confirmQuestion: TextLabel;
	private help: GuiObject;
	private helpPanel: Frame;
	private outcome: GuiObject;
	private outcomeTitle: TextLabel;
	private outcomeValues: TextLabel[] = [];
	private confirm: GuiObject;

	constructor(
		parent: Instance,
		private strings: Strings,
		private callbacks: ScreenCallbacks,
		private icons: IconFactory,
	) {
		// --- Меню ------------------------------------------------------------------------------
		// Фон меню — живая сцена, поэтому затемнения нет; щелчки в мир всё равно не проходят.
		this.menu = makeShade(parent, 1);
		// Высота 468 px раскладки: на телефоне в альбомной ориентации меню помещается целиком.
		const menuPanel = makePanel(this.menu, new UDim2(0, 420, 0, 468), new UDim2(MENU_X, 0, 0.5, 0), CENTER);
		const title = centered(makeLabel(menuPanel, new UDim2(1, 0, 0, 64), new UDim2(0, 0, 0, 12), strings.title, 60, true));
		decorateTitle(title);
		const subtitle = centered(
			makeLabel(menuPanel, new UDim2(1, -16, 0, 40), new UDim2(0, 8, 0, 78), strings.subtitle, 17),
		);
		subtitle.TextWrapped = true;
		subtitle.TextColor3 = THEME.textDim;
		// Рейтинг и счётчики игрока (спека §7.3); пусто, пока профиль не пришёл.
		this.menuProfile = centered(makeLabel(menuPanel, new UDim2(1, -20, 0, 24), new UDim2(0, 10, 0, 122), "", 18, true));
		this.menuProfile.TextColor3 = THEME.gold;
		this.soloButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 154), strings.menuSolo, 24, true);
		this.soloButton.Activated.Connect(() => this.callbacks.startSolo());
		this.pvpButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 218), strings.menuPvp, 24);
		this.pvpButton.Activated.Connect(() => this.callbacks.findOpponent());
		const boardButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 282), strings.menuBoard, 20);
		boardButton.Activated.Connect(() => {
			this.showBoard(true);
			this.callbacks.openBoard();
		});
		const helpButton = makeButton(menuPanel, new UDim2(1, -80, 0, BUTTON_H), new UDim2(0, 40, 0, 346), strings.menuHelp, 20);
		helpButton.Activated.Connect(() => this.showHelp(true));
		const menuIcon = (button: TextButton, name: IconName) => {
			const size = BUTTON_H - 6;
			this.menuIcons.push({ slot: new IconSlot(button, new UDim2(0, size, 0, size), new UDim2(0, 10, 0, 3), this.icons), name });
		};
		menuIcon(this.soloButton, "infantry");
		menuIcon(this.pvpButton, "cavalry");
		menuIcon(boardButton, "gold");
		menuIcon(helpButton, "builder");
		// Почему игрок вернулся в меню: матч отменён, телепорт не удался и т. п. (спека §7.1).
		this.menuNotice = centered(makeLabel(menuPanel, new UDim2(1, -40, 0, 52), new UDim2(0, 20, 0, 408), "", 17));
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

		// --- Таблица лидеров (спека §7.3) -------------------------------------------------------
		this.board = makeShade(parent, 0.45);
		const boardPanel = makePanel(this.board, new UDim2(0, BOARD_W, 0, BOARD_H), new UDim2(0.5, 0, 0.5, 0), CENTER);
		this.boardPanel = boardPanel;
		centered(makeLabel(boardPanel, new UDim2(1, 0, 0, 40), new UDim2(0, 0, 0, 8), strings.menuBoard, 26, true));
		const boardList = new Instance("ScrollingFrame");
		boardList.Size = new UDim2(1, -32, 1, -(52 + 36 + BUTTON_H + 20));
		boardList.Position = new UDim2(0, 16, 0, 52);
		boardList.BackgroundTransparency = 1;
		boardList.BorderSizePixel = 0;
		boardList.ScrollBarThickness = 6;
		boardList.ScrollBarImageColor3 = THEME.panelEdge;
		boardList.CanvasSize = new UDim2(0, 0, 0, 0);
		boardList.Parent = boardPanel;
		this.boardList = boardList;
		this.boardStatus = centered(makeLabel(boardPanel, new UDim2(1, -60, 0, 80), new UDim2(0, 30, 0, 90), "", 19));
		this.boardStatus.TextWrapped = true;
		this.boardStatus.TextColor3 = THEME.textDim;
		this.boardOwn = centered(
			makeLabel(boardPanel, new UDim2(1, -32, 0, 30), new UDim2(0, 16, 1, -(BUTTON_H + 20 + 32)), "", 19, true),
		);
		this.boardOwn.TextColor3 = THEME.gold;
		const closeBoard = makeButton(boardPanel, new UDim2(0, 160, 0, BUTTON_H), new UDim2(0.5, -80, 1, -(BUTTON_H + 10)), strings.close, 20);
		closeBoard.Activated.Connect(() => this.showBoard(false));

		// --- Итог партии -----------------------------------------------------------------------
		this.outcome = makeShade(parent, 0.5);
		const outcomePanel = makePanel(this.outcome, new UDim2(0, 400, 0, OUTCOME_H), new UDim2(0.5, 0, 0.5, 0), CENTER);
		this.outcomePanel = outcomePanel;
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
		// Изменение рейтинга после матча из очереди (спека §7.3); у остальных партий строки нет.
		this.outcomeRating = centered(
			makeLabel(outcomePanel, new UDim2(1, -40, 0, OUTCOME_RATING_H), new UDim2(0, 20, 0, 86 + rows.size() * 32), "", 19, true),
		);
		this.outcomeRating.TextWrapped = true;
		this.outcomeRating.TextColor3 = THEME.gold;
		this.outcomeRating.Visible = false;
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

	/** Справка и таблица не выше окна: на телефоне панели ужимаются, текст прокручивается. */
	layout(viewportHeight: number, scale: number): void {
		const room = math.floor(viewportHeight / scale) - 24;
		this.helpPanel.Size = new UDim2(0, HELP_W, 0, math.max(200, math.min(HELP_H, room)));
		this.boardPanel.Size = new UDim2(0, BOARD_W, 0, math.max(240, math.min(BOARD_H, room)));
	}

	/** Строка рейтинга и счётчиков под заголовком меню. */
	setProfile(text: string): void {
		setText(this.menuProfile, text);
	}

	/** Открыть или закрыть таблицу; содержимое остаётся прежним, пока не придёт новое. */
	showBoard(visible: boolean): void {
		setVisible(this.board, visible);
	}

	/** Таблица запрошена у сервера: «Загрузка…» до ответа. */
	setBoardLoading(): void {
		this.fillBoard([], [], 0);
		setText(this.boardStatus, this.strings.boardLoading);
		setText(this.boardOwn, "");
	}

	/** Таблица пришла: `rank` — место игрока (0 — не в таблице), `own` — строка о нём. */
	setBoard(names: readonly string[], ratings: readonly number[], rank: number, own: string): void {
		this.fillBoard(names, ratings, rank);
		setText(this.boardStatus, names.size() === 0 ? this.strings.boardEmpty : "");
		setText(this.boardOwn, own);
	}

	setBoardFailed(): void {
		this.fillBoard([], [], 0);
		setText(this.boardStatus, this.strings.boardFailed);
		setText(this.boardOwn, "");
	}

	/** Строки таблицы создаются один раз и переиспользуются. */
	private fillBoard(names: readonly string[], ratings: readonly number[], rank: number): void {
		const count = math.min(names.size(), ratings.size(), RATING.boardSize);
		for (let i = this.boardRows.size(); i < count; i++) {
			const frame = new Instance("Frame");
			frame.Size = new UDim2(1, -10, 0, BOARD_ROW_H);
			frame.Position = new UDim2(0, 0, 0, i * BOARD_ROW_H);
			frame.BackgroundColor3 = THEME.button;
			frame.BorderSizePixel = 0;
			frame.Parent = this.boardList;
			const place = makeLabel(frame, new UDim2(0, 44, 1, 0), new UDim2(0, 8, 0, 0), `${i + 1}`, 19, true);
			place.TextColor3 = THEME.textDim;
			const name = makeLabel(frame, new UDim2(1, -150, 1, 0), new UDim2(0, 56, 0, 0), "", 19);
			name.TextTruncate = Enum.TextTruncate.AtEnd;
			const rating = makeLabel(frame, new UDim2(0, 80, 1, 0), new UDim2(1, -88, 0, 0), "", 19, true);
			rating.TextXAlignment = Enum.TextXAlignment.Right;
			this.boardRows.push({ frame, rank: place, name, rating });
		}
		for (let i = 0; i < this.boardRows.size(); i++) {
			const row = this.boardRows[i];
			const shown = i < count;
			setVisible(row.frame, shown);
			if (!shown) continue;
			setText(row.name, boardName(this.strings, names[i]));
			setText(row.rating, `${ratings[i]}`);
			// Своя строка подсвечена; остальные — «зеброй».
			const own = i + 1 === rank;
			row.frame.BackgroundTransparency = own ? 0 : i % 2 === 0 ? 0.6 : 1;
			row.name.TextColor3 = own ? THEME.gold : THEME.text;
			row.rating.TextColor3 = own ? THEME.gold : THEME.text;
		}
		this.boardList.CanvasSize = new UDim2(0, 0, 0, count * BOARD_ROW_H);
	}

	/** Строка рейтинга на экране итога; `undefined` — убрать её. */
	setOutcomeRating(text: string | undefined): void {
		if (text !== undefined) setText(this.outcomeRating, text);
		setVisible(this.outcomeRating, text !== undefined);
		this.outcomePanel.Size = new UDim2(0, 400, 0, OUTCOME_H + (text !== undefined ? OUTCOME_RATING_H : 0));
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

	/** Каждый кадр: фигурки на кнопках меню появляются, когда загрузились их меши. */
	update(): void {
		if (!this.menu.Visible) return;
		for (const icon of this.menuIcons) icon.slot.show(icon.name);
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
			this.board.Visible ||
			this.outcome.Visible ||
			this.confirm.Visible
		);
	}
}

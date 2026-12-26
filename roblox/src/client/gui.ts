// Общие кирпичики интерфейса в стиле «тёмное дерево» (спека §6.5): панели, подписи, кнопки.
// Панели масштабируются целиком через UIScale — раскладка задаётся в пикселях для высоты 900.

import { fitHudScale, HUD_LAYOUT, hudMetrics } from "../shared/touchModel";

const GuiService = game.GetService("GuiService");
const Workspace = game.GetService("Workspace");

export const THEME = {
	panel: Color3.fromRGB(38, 29, 21),
	panelEdge: Color3.fromRGB(112, 84, 52),
	button: Color3.fromRGB(74, 55, 37),
	buttonHover: Color3.fromRGB(98, 73, 48),
	buttonDisabled: Color3.fromRGB(48, 40, 33),
	slot: Color3.fromRGB(26, 20, 15),
	text: Color3.fromRGB(238, 226, 198),
	textDim: Color3.fromRGB(160, 146, 122),
	gold: Color3.fromRGB(240, 198, 72),
	/** Главная кнопка меню. */
	primary: Color3.fromRGB(158, 98, 30),
	primaryHover: Color3.fromRGB(190, 122, 40),
	good: Color3.fromRGB(110, 200, 96),
	warn: Color3.fromRGB(228, 180, 60),
	bad: Color3.fromRGB(214, 74, 60),
	own: Color3.fromRGB(70, 124, 232),
	enemy: Color3.fromRGB(214, 70, 58),
} as const;

let scales: UIScale[] = [];
let layout = hudMetrics(false);

/** Отступы верхней строки от левого и правого края экрана: её не перекрывает системная полоса Roblox. */
export function topInsets(viewportWidth: number): [left: number, right: number] {
	const inset = GuiService.TopbarInset;
	const left = math.max(HUD_LAYOUT.margin, inset.Min.X + 6);
	const right = inset.Max.X > 0 ? math.max(HUD_LAYOUT.margin, viewportWidth - inset.Max.X + 6) : HUD_LAYOUT.margin;
	return [left, right];
}

/** Текущий общий масштаб интерфейса: позиции панелей на экране считаются с его учётом. */
export function uiScale(): number {
	const camera = Workspace.CurrentCamera;
	if (camera === undefined) return 1;
	const size = camera.ViewportSize;
	const [left, right] = topInsets(size.X);
	return fitHudScale(layout, size.X, size.Y, left, right);
}

/** Тач-раскладка масштабируется не мельче, чем позволяют кнопки 44 pt. */
export function setTouchLayout(touch: boolean): void {
	layout = hudMetrics(touch);
	refreshScales();
}

/** Пересчитать масштаб всех панелей под текущий размер окна. */
export function refreshScales(): void {
	const scale = uiScale();
	// HUD пересоздаётся при смене раскладки: масштабы удалённых панелей выбрасываются.
	const alive: UIScale[] = [];
	for (const item of scales) {
		if (item.Parent === undefined) continue;
		item.Scale = scale;
		alive.push(item);
	}
	scales = alive;
}

function addScale(target: GuiObject): void {
	const scale = new Instance("UIScale");
	scale.Scale = uiScale();
	scale.Parent = target;
	scales.push(scale);
}

/** Лёгкий перепад света сверху вниз: дерево не выглядит плоской заливкой. */
function addShading(target: GuiObject, bottom: number): void {
	const gradient = new Instance("UIGradient");
	gradient.Rotation = 90;
	gradient.Color = new ColorSequence(new Color3(1, 1, 1), new Color3(bottom, bottom, bottom));
	gradient.Parent = target;
}

export function makeScreenGui(name: string, order: number, parent: Instance): ScreenGui {
	const gui = new Instance("ScreenGui");
	gui.Name = name;
	gui.ResetOnSpawn = false;
	gui.IgnoreGuiInset = true;
	gui.DisplayOrder = order;
	gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling;
	gui.Parent = parent;
	return gui;
}

/**
 * Прозрачный контейнер с общим масштабом для нескольких панелей: их взаимное расположение
 * задаётся в пикселях раскладки и не разъезжается при смене размера окна.
 */
export function makeDock(parent: Instance, size: UDim2, position: UDim2, anchor: Vector2): Frame {
	const frame = new Instance("Frame");
	frame.Size = size;
	frame.Position = position;
	frame.AnchorPoint = anchor;
	frame.BackgroundTransparency = 1;
	frame.BorderSizePixel = 0;
	addScale(frame);
	frame.Parent = parent;
	return frame;
}

/**
 * Панель с рамкой; `Active` — щелчки по ней не проходят в мир. Масштабируется от своей
 * точки привязки; внутри дока (`scaled = false`) масштаб берётся у дока.
 */
export function makePanel(parent: Instance, size: UDim2, position: UDim2, anchor: Vector2, scaled = true): Frame {
	const frame = new Instance("Frame");
	frame.Size = size;
	frame.Position = position;
	frame.AnchorPoint = anchor;
	frame.BackgroundColor3 = THEME.panel;
	frame.BackgroundTransparency = 0.08;
	frame.BorderSizePixel = 0;
	frame.Active = true;
	const corner = new Instance("UICorner");
	corner.CornerRadius = new UDim(0, 6);
	corner.Parent = frame;
	const stroke = new Instance("UIStroke");
	stroke.Color = THEME.panelEdge;
	stroke.Thickness = 2;
	stroke.Parent = frame;
	addShading(frame, 0.72);
	if (scaled) addScale(frame);
	frame.Parent = parent;
	return frame;
}

export function makeFrame(parent: Instance, size: UDim2, position: UDim2, color: Color3): Frame {
	const frame = new Instance("Frame");
	frame.Size = size;
	frame.Position = position;
	frame.BackgroundColor3 = color;
	frame.BorderSizePixel = 0;
	frame.Parent = parent;
	return frame;
}

export function makeLabel(
	parent: Instance,
	size: UDim2,
	position: UDim2,
	text: string,
	textSize: number,
	bold = false,
): TextLabel {
	const label = new Instance("TextLabel");
	label.Size = size;
	label.Position = position;
	label.BackgroundTransparency = 1;
	label.Font = bold ? Enum.Font.SourceSansBold : Enum.Font.SourceSansSemibold;
	label.TextSize = textSize;
	label.TextColor3 = THEME.text;
	label.TextXAlignment = Enum.TextXAlignment.Left;
	label.TextYAlignment = Enum.TextYAlignment.Center;
	label.Text = text;
	label.Parent = parent;
	return label;
}

let clickHandler: (() => void) | undefined;

/** Что делать при нажатии любой кнопки интерфейса (звук щелчка). */
export function setClickHandler(handler: () => void): void {
	clickHandler = handler;
}

export function makeButton(
	parent: Instance,
	size: UDim2,
	position: UDim2,
	text: string,
	textSize: number,
	primary = false,
): TextButton {
	const button = new Instance("TextButton");
	button.Size = size;
	button.Position = position;
	button.BackgroundColor3 = primary ? THEME.primary : THEME.button;
	button.BorderSizePixel = 0;
	button.AutoButtonColor = false;
	button.Font = Enum.Font.SourceSansBold;
	button.TextSize = textSize;
	button.TextColor3 = THEME.text;
	button.Text = text;
	const corner = new Instance("UICorner");
	corner.CornerRadius = new UDim(0, 5);
	corner.Parent = button;
	const stroke = new Instance("UIStroke");
	stroke.Color = THEME.panelEdge;
	stroke.Thickness = 1;
	stroke.ApplyStrokeMode = Enum.ApplyStrokeMode.Border;
	stroke.Parent = button;
	addShading(button, 0.8);
	// Базовый цвет запоминается при наведении: у слотов очереди он свой, не THEME.button.
	let baseColor = button.BackgroundColor3;
	let hovered = false;
	button.MouseEnter.Connect(() => {
		if (!button.Active || hovered) return;
		hovered = true;
		baseColor = button.BackgroundColor3;
		button.BackgroundColor3 = primary ? THEME.primaryHover : THEME.buttonHover;
	});
	button.MouseLeave.Connect(() => {
		if (!hovered) return;
		hovered = false;
		if (button.Active) button.BackgroundColor3 = baseColor;
	});
	button.Activated.Connect(() => {
		if (button.Active && clickHandler !== undefined) clickHandler();
	});
	button.Parent = parent;
	return button;
}

/** Включить/выключить кнопку: выключенная тусклая и не реагирует на щелчок. */
export function setButtonEnabled(button: TextButton, enabled: boolean): void {
	if (button.Active === enabled) return;
	button.Active = enabled;
	button.BackgroundColor3 = enabled ? THEME.button : THEME.buttonDisabled;
	button.TextColor3 = enabled ? THEME.text : THEME.textDim;
}

/** Подпись меняется только при изменении текста: лишние присваивания перерисовывают GUI. */
export function setText(label: TextLabel | TextButton, text: string): void {
	if (label.Text !== text) label.Text = text;
}

export function setVisible(object: GuiObject, visible: boolean): void {
	if (object.Visible !== visible) object.Visible = visible;
}

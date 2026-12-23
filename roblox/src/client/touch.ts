// Тач-ввод (спека §6.4): касания → жесты (shared/touchModel) → выделение, приказы и камера.
// Тап — выбор или приказ, долгое нажатие и протяжка — рамка, протяжка одним пальцем — камера
// (в режиме размещения — призрак постройки), два пальца — зум и панорама.

import {
	cancelGesture,
	createGesture,
	gestureTick,
	TOUCH,
	touchDown,
	touchMove,
	touchUp,
	type GestureEvent,
} from "../shared/touchModel";
import type { CameraController } from "./camera";
import type { InputController } from "./input";

const GuiService = game.GetService("GuiService");
const UserInputService = game.GetService("UserInputService");

export interface TouchDeps {
	input: InputController;
	camera: CameraController;
	/** Игра перекрыта экраном или партия не идёт: мир не принимает касания. */
	isBlocked: () => boolean;
}

export class TouchController {
	private gesture = createGesture();
	private ids = new Map<InputObject, number>();
	private nextId = 1;
	private events: GestureEvent[] = [];

	constructor(private deps: TouchDeps) {
		UserInputService.TouchStarted.Connect((touch, processed) => {
			// Касание кнопки или панели — не жест по миру.
			if (processed || this.deps.isBlocked()) return;
			const id = this.nextId++;
			this.ids.set(touch, id);
			const point = this.viewportPoint(touch);
			touchDown(this.gesture, id, point.X, point.Y, os.clock(), this.events);
			this.dispatch();
		});
		UserInputService.TouchMoved.Connect((touch) => {
			const id = this.ids.get(touch);
			if (id === undefined) return;
			const point = this.viewportPoint(touch);
			touchMove(this.gesture, id, point.X, point.Y, os.clock(), this.events);
			this.dispatch();
		});
		UserInputService.TouchEnded.Connect((touch) => {
			const id = this.ids.get(touch);
			if (id === undefined) return;
			this.ids.delete(touch);
			const point = this.viewportPoint(touch);
			const cancelled = touch.UserInputState === Enum.UserInputState.Cancel;
			touchUp(this.gesture, id, point.X, point.Y, os.clock(), cancelled, this.events);
			this.dispatch();
		});
		UserInputService.WindowFocusReleased.Connect(() => this.cancel());
	}

	/**
	 * Позиция касания в координатах окна: `InputObject.Position` отсчитывается от точки под
	 * системной вставкой, а лучи камеры и рамка выделения — от верхнего левого угла окна.
	 */
	private viewportPoint(touch: InputObject): Vector2 {
		const [inset] = GuiService.GetGuiInset();
		return new Vector2(touch.Position.X + inset.X, touch.Position.Y + inset.Y);
	}

	private cancel(): void {
		if (this.gesture.phase === "idle" && this.ids.size() === 0) return;
		this.ids.clear();
		cancelGesture(this.gesture, this.events);
		this.dispatch();
	}

	private dispatch(): void {
		const { input, camera } = this.deps;
		// Очередь забирается до обработки: если обработчик бросит ошибку, события (например,
		// тап с приказом) не повторятся при следующем касании.
		const events = this.events;
		this.events = [];
		for (const event of events) {
			const at = new Vector2(event.x, event.y);
			const start = new Vector2(event.startX, event.startY);
			if (event.kind === "tap") {
				input.tap(at);
			} else if (event.kind === "pan") {
				if (input.dragMovesGhost()) input.moveGhost(at);
				else camera.dragBy(event.dx, event.dy);
			} else if (event.kind === "armed") {
				// Метка под пальцем: рамка готова, можно тянуть (вне обычного режима рамки нет).
				const half = TOUCH.armedMarkPx / 2;
				input.rectUpdate(at.sub(new Vector2(half, half)), at.add(new Vector2(half, half)));
			} else if (event.kind === "rect") {
				// Рамка есть только в обычном режиме; в остальных протяжка после долгого нажатия
				// работает как обычная: двигает призрак постройки или камеру.
				if (input.dragMovesGhost()) input.moveGhost(at);
				else if (input.mode !== "normal") camera.dragBy(event.dx, event.dy);
				else input.rectUpdate(start, at);
			} else if (event.kind === "rectEnd") {
				input.rectFinish(start, at);
			} else if (event.kind === "rectCancel") {
				input.rectHide();
			} else if (event.kind === "pinch") {
				camera.pinchBy(event.scale);
				camera.dragBy(event.dx, event.dy);
			} else if (event.kind === "camera") {
				camera.dragBy(event.dx, event.dy);
			}
		}
	}

	/** Раз в кадр: долгое нажатие и сброс жеста, когда игру перекрыл экран. */
	update(): void {
		if (this.deps.isBlocked()) {
			this.cancel();
			return;
		}
		if (this.gesture.phase !== "pending") return;
		gestureTick(this.gesture, os.clock(), this.events);
		this.dispatch();
	}
}

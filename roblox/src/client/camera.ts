// Камера RTS на ПК (спека §6.1): Scriptable, наклон 55°, панорама WASD/стрелки/край экрана/
// ПКМ-драг, зум колесом. Математика — shared/cameraMath.

import {
	cameraBack,
	cameraHeight,
	createCameraState,
	panCamera,
	scaleCameraDistance,
	VIEW,
	zoomCamera,
	type CameraState,
} from "../shared/cameraMath";

const UserInputService = game.GetService("UserInputService");
const Workspace = game.GetService("Workspace");

export class CameraController {
	private state: CameraState;
	private dragging = false;
	private lastX = 0;
	private lastY = 0;
	private windowFocused = true;
	/** Тач-раскладка: панорамы краем экрана нет — «курсор» там остаётся после касания. */
	private touchScheme = false;
	/** Точка фокуса показывается выше середины экрана на эту долю его высоты (низ закрыт HUD). */
	private viewShift = 0;
	/**
	 * 1 — камера смотрит с юга (сторона 'player'), −1 — с севера: второй игрок видит карту
	 * повёрнутой на 180°, и своя база у него тоже внизу слева.
	 */
	private facing = 1;

	constructor(focusX: number, focusZ: number) {
		this.state = createCameraState(focusX, focusZ);

		UserInputService.InputBegan.Connect((input) => {
			if (input.UserInputType !== Enum.UserInputType.MouseButton2) return;
			this.dragging = true;
			this.lastX = input.Position.X;
			this.lastY = input.Position.Y;
		});
		UserInputService.InputEnded.Connect((input) => {
			if (input.UserInputType === Enum.UserInputType.MouseButton2) this.dragging = false;
		});
		UserInputService.InputChanged.Connect((input, processed) => {
			if (input.UserInputType === Enum.UserInputType.MouseWheel) {
				if (!processed) zoomCamera(this.state, input.Position.Z);
				return;
			}
			if (input.UserInputType !== Enum.UserInputType.MouseMovement || !this.dragging) return;
			// Если Roblox захватил курсор, позиция стоит на месте, а смещение приходит в Delta.
			let dx = input.Delta.X;
			let dy = input.Delta.Y;
			if (dx === 0 && dy === 0) {
				dx = input.Position.X - this.lastX;
				dy = input.Position.Y - this.lastY;
			}
			this.lastX = input.Position.X;
			this.lastY = input.Position.Y;
			this.dragBy(dx, dy);
		});
		UserInputService.WindowFocusReleased.Connect(() => {
			this.windowFocused = false;
			this.dragging = false;
		});
		UserInputService.WindowFocused.Connect(() => {
			this.windowFocused = true;
		});
	}

	focusOn(focusX: number, focusZ: number): void {
		this.state.focusX = focusX;
		this.state.focusZ = focusZ;
		panCamera(this.state, 0, 0);
	}

	/** Повернуть вид на 180° (сторона 'ai'). */
	setFlipped(flipped: boolean): void {
		this.facing = flipped ? -1 : 1;
	}

	setTouchScheme(touch: boolean): void {
		this.touchScheme = touch;
	}

	setViewShift(fraction: number): void {
		this.viewShift = fraction;
	}

	/** Зум кнопками: `steps` > 0 — приблизить, в делениях колеса. */
	zoomBy(steps: number): void {
		zoomCamera(this.state, steps);
	}

	/** Щипок: во сколько раз изменилось расстояние между пальцами. */
	pinchBy(scale: number): void {
		if (scale > 0) scaleCameraDistance(this.state, 1 / scale);
	}

	/** Карта «тянется» за курсором или пальцем: сдвиг фокуса противоположен движению. */
	dragBy(dxPx: number, dyPx: number): void {
		const camera = Workspace.CurrentCamera;
		if (camera === undefined) return;
		const viewportHeight = math.max(1, camera.ViewportSize.Y);
		const studsPerPx =
			(2 * this.state.distance * math.tan(math.rad(VIEW.fieldOfViewDeg) / 2)) / viewportHeight;
		// По вертикали экрана земля сжата наклоном камеры.
		panCamera(
			this.state,
			-dxPx * studsPerPx * this.facing,
			((-dyPx * studsPerPx) / VIEW.tiltSin) * this.facing,
		);
	}

	update(dt: number): void {
		const camera = Workspace.CurrentCamera;
		if (camera === undefined) return;

		let dirX = 0;
		let dirZ = 0;
		if (this.windowFocused && UserInputService.GetFocusedTextBox() === undefined) {
			// С зажатым Ctrl/Cmd буквы — сочетания (Ctrl+A — вся армия), а не панорама: иначе
			// камера уезжала влево при каждом выборе армии (найдено проверкой R2 в Studio).
			const letters =
				!UserInputService.IsKeyDown(Enum.KeyCode.LeftControl) &&
				!UserInputService.IsKeyDown(Enum.KeyCode.RightControl) &&
				!UserInputService.IsKeyDown(Enum.KeyCode.LeftMeta) &&
				!UserInputService.IsKeyDown(Enum.KeyCode.RightMeta);
			if ((letters && UserInputService.IsKeyDown(Enum.KeyCode.A)) || UserInputService.IsKeyDown(Enum.KeyCode.Left)) dirX -= 1;
			if ((letters && UserInputService.IsKeyDown(Enum.KeyCode.D)) || UserInputService.IsKeyDown(Enum.KeyCode.Right)) dirX += 1;
			if ((letters && UserInputService.IsKeyDown(Enum.KeyCode.W)) || UserInputService.IsKeyDown(Enum.KeyCode.Up)) dirZ -= 1;
			if ((letters && UserInputService.IsKeyDown(Enum.KeyCode.S)) || UserInputService.IsKeyDown(Enum.KeyCode.Down)) dirZ += 1;

			if (!this.dragging && !this.touchScheme) {
				const mouse = UserInputService.GetMouseLocation();
				const viewport = camera.ViewportSize;
				const inside = mouse.X >= 0 && mouse.Y >= 0 && mouse.X <= viewport.X && mouse.Y <= viewport.Y;
				if (inside) {
					if (mouse.X <= VIEW.edgePx) dirX -= 1;
					if (mouse.X >= viewport.X - VIEW.edgePx) dirX += 1;
					if (mouse.Y <= VIEW.edgePx) dirZ -= 1;
					if (mouse.Y >= viewport.Y - VIEW.edgePx) dirZ += 1;
				}
			}
		}
		if (dirX !== 0 || dirZ !== 0) {
			const speed = this.state.distance * VIEW.panPerDistance * dt;
			panCamera(
				this.state,
				math.clamp(dirX, -1, 1) * speed * this.facing,
				math.clamp(dirZ, -1, 1) * speed * this.facing,
			);
		}

		const focus = new Vector3(this.state.focusX, 0, this.state.focusZ);
		// Камера смотрит в точку «ниже» фокуса: сам фокус поднимается к середине свободного поля.
		const groundPerScreen =
			(2 * this.state.distance * math.tan(math.rad(VIEW.fieldOfViewDeg) / 2)) / VIEW.tiltSin;
		const target = focus.add(new Vector3(0, 0, this.viewShift * groundPerScreen * this.facing));
		const position = target.add(
			new Vector3(0, cameraHeight(this.state), cameraBack(this.state) * this.facing),
		);
		// Стандартные скрипты камеры могут вернуть свой режим — держим Scriptable каждый кадр.
		camera.CameraType = Enum.CameraType.Scriptable;
		camera.FieldOfView = VIEW.fieldOfViewDeg;
		camera.CFrame = CFrame.lookAt(position, target);
		camera.Focus = new CFrame(focus);
	}
}

// Живой фон меню (спека `roblox-grafika.md` §8.1): база на настоящей карте теми же отрисовщиками,
// что в партии, медленный облёт и занавес на время загрузки и переходов.
// Что где стоит и ходит — shared/menuScene.ts.

import type { GameMap } from "game/map";
import type { ClientStore } from "../shared/clientState";
import { createMenuStore, marchMenu, MENU_CAMERA, menuTanY, menuYaw } from "../shared/menuScene";
import type { AmbientView } from "./ambient";
import type { BuildingView } from "./buildings";
import type { EntityView } from "./entities";
import type { FogView } from "./fogView";
import { PALETTE } from "./parts";
import type { TerrainView } from "./terrain";

const Workspace = game.GetService("Workspace");

/** За сколько секунд занавес открывается: первый раз и при переходе в партию. */
const OPEN_SEC = 0.9;
const CUT_SEC = 0.45;
/** Дольше занавес не ждёт: лучше простые фигурки, чем пустой фон. */
const MAX_WAIT_SEC = 25;
/** Всё загружено, но движок ещё дорисовывает дальние скалы и землю: столько ждём после загрузки. */
const SETTLE_SEC = 1;

export interface BackdropViews {
	terrain: TerrainView;
	fog: FogView;
	buildings: BuildingView;
	entities: EntityView;
	ambient: AmbientView;
}

export class MenuBackdrop {
	private store: ClientStore | undefined;
	private startedAtSec = 0;
	/** Когда всё впервые оказалось загружено; дальше занавес задержки не ждёт. */
	private loadedAtSec: number | undefined;
	private curtain: Frame;
	/** Занавес: 1 — закрыт, 0 — открыт. */
	private closed = 0;
	private openSec = OPEN_SEC;
	private touch = false;

	constructor(
		parent: Instance,
		private map: GameMap,
		private views: BackdropViews,
	) {
		const curtain = new Instance("Frame");
		curtain.Name = "Curtain";
		curtain.Size = new UDim2(1, 0, 1, 0);
		curtain.BackgroundColor3 = PALETTE.fogOnMap;
		curtain.BorderSizePixel = 0;
		curtain.Active = false;
		// Под всеми экранами: меню видно и работает поверх закрытого занавеса.
		curtain.ZIndex = 0;
		curtain.Visible = false;
		curtain.Parent = parent;
		this.curtain = curtain;
	}

	isActive(): boolean {
		return this.store !== undefined;
	}

	/** На планшете кадр шире — см. MENU_CAMERA.touchTanX. */
	setTouch(touch: boolean): void {
		this.touch = touch;
	}

	/** Поставить сцену вместо прошедшей партии. */
	start(): void {
		if (this.store !== undefined) return;
		const { buildings, entities, ambient, fog } = this.views;
		this.drop(OPEN_SEC);
		entities.clear();
		buildings.clear();
		ambient.reset();
		entities.setFlipped(false);
		buildings.setFlipped(false);
		fog.open();
		this.store = createMenuStore(this.map);
		this.views.terrain.update(this.store);
		this.startedAtSec = os.clock();
	}

	/** Началась партия: мир за занавесом собирает она сама. */
	stop(): void {
		this.store = undefined;
		this.drop(CUT_SEC);
	}

	/** Каждый кадр, до отрисовки мира: занавес и камера. */
	updateView(nowSec: number, dt: number): void {
		// Сцену открываем, когда всё загрузилось: иначе лес и отряды подменялись бы на глазах.
		const loaded = this.views.terrain.isBuilt() && this.views.entities.isLoaded();
		if (loaded && this.loadedAtSec === undefined) this.loadedAtSec = nowSec;
		const settled = this.loadedAtSec !== undefined && nowSec - this.loadedAtSec >= SETTLE_SEC;
		const waiting = this.store !== undefined && !settled && nowSec - this.startedAtSec < MAX_WAIT_SEC;
		if (this.closed > 0 && !waiting) {
			this.closed = math.max(0, this.closed - dt / this.openSec);
			this.curtain.BackgroundTransparency = 1 - this.closed;
			this.curtain.Visible = this.closed > 0;
		}
		if (this.store !== undefined) this.aimCamera(nowSec - this.startedAtSec);
	}

	/** Каждый кадр: отряды и постройки сцены. */
	updateWorld(nowSec: number): void {
		const store = this.store;
		if (store === undefined) return;
		marchMenu(store, nowSec - this.startedAtSec);
		this.views.entities.sync(store, nowSec);
		this.views.buildings.sync(store, nowSec);
	}

	private drop(openSec: number): void {
		this.closed = 1;
		this.openSec = openSec;
		this.curtain.BackgroundTransparency = 0;
		this.curtain.Visible = true;
	}

	private aimCamera(timeSec: number): void {
		const camera = Workspace.CurrentCamera;
		if (camera === undefined) return;
		const yaw = menuYaw(timeSec);
		const center = new Vector3(MENU_CAMERA.centerX, MENU_CAMERA.lookY, MENU_CAMERA.centerZ);
		const size = camera.ViewportSize;
		const aspect = size.Y > 0 ? size.X / size.Y : 0;
		const baseTan = math.tan(math.rad(MENU_CAMERA.fieldOfViewDeg) / 2);
		const tanY = menuTanY(baseTan, aspect, this.touch);
		// Кадр шире — камера на столько же ближе: замок остаётся того же размера.
		const near = baseTan / tanY;
		const back = new Vector3(math.sin(yaw), 0, math.cos(yaw)).mul(MENU_CAMERA.distance * near);
		const eye = center.add(back).add(new Vector3(0, (MENU_CAMERA.height - MENU_CAMERA.lookY) * near, 0));
		const facing = CFrame.lookAt(eye, center);
		const screenWidth = 2 * center.sub(eye).Magnitude * tanY * aspect;
		camera.CameraType = Enum.CameraType.Scriptable;
		camera.FieldOfView = math.deg(math.atan(tanY)) * 2;
		camera.CFrame = facing.add(facing.RightVector.mul(screenWidth * MENU_CAMERA.shift));
		camera.Focus = new CFrame(center);
	}
}

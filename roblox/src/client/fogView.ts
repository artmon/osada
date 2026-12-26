// Туман войны (спека `roblox-grafika.md` §7.1): картинка на плоскости у земли, пиксель на клетку.
// Картинку нельзя создать или записать (настройка игры выключена, мало памяти) — запасные плиты
// 2×2 клетки. При выключенной настройке картинка создаётся, но запись в неё падает, причём не сразу:
// запрет приходит уже после запуска, поэтому неудача проверяется при каждой записи.
// Плотность считает shared/fogModel.ts, здесь она только попадает на экран.

import { WORLD } from "game/constants";
import type { FogGrid } from "game/fog";
import { MAP_STUDS, VIEW } from "../shared/cameraMath";
import {
	aimFog,
	closeFog,
	createFogField,
	FOG_IMAGE,
	fogPixelOf,
	fogShade,
	openFog,
	stepFog,
	type FogField,
} from "../shared/fogModel";
import { makePart, PALETTE } from "./parts";
import type { TerrainView } from "./terrain";

const AssetService = game.GetService("AssetService");
const RunService = game.GetService("RunService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const S = VIEW.studsPerTile;
/** Высота тумана: чуть выше земли, ниже построек и декора. */
const FOG_Y = 0.55;
const CANVAS_PER_TILE = 8;
/** Запасная плита накрывает столько клеток по стороне. */
const PLATE_TILES = 2;
/** Первые секунды картинка перезаписывается и без изменений: так запрет замечается вовремя. */
const PROBE_SEC = 15;
const PROBE_EVERY_SEC = 0.5;

interface FogSurface {
	/** Показать новую плотность изменившихся пикселей; строка — причина, почему не вышло. */
	paint(field: FogField, changed: readonly number[]): string | undefined;
	paintAll(field: FogField): string | undefined;
}

/** Картинка с плавными краями: сглаживание между пикселями делает движок. */
class ImageSurface implements FogSurface {
	private pixels = buffer.create(FOG_IMAGE.cols * FOG_IMAGE.rows * 4);
	private size = new Vector2(FOG_IMAGE.cols, FOG_IMAGE.rows);

	constructor(
		folder: Folder,
		private image: EditableImage,
	) {
		for (let row = 0; row < FOG_IMAGE.rows; row++) {
			for (let col = 0; col < FOG_IMAGE.cols; col++) {
				const offset = (row * FOG_IMAGE.cols + col) * 4;
				const shade = fogShade(col, row);
				const tone = (channel: number) => math.clamp(math.round(channel * 255 * shade), 0, 255);
				buffer.writeu8(this.pixels, offset, tone(PALETTE.fogMist.R));
				buffer.writeu8(this.pixels, offset + 1, tone(PALETTE.fogMist.G));
				buffer.writeu8(this.pixels, offset + 2, tone(PALETTE.fogMist.B));
			}
		}
		const plane = makePart(
			undefined,
			new Vector3(FOG_IMAGE.rows * S, 0.1, FOG_IMAGE.cols * S),
			new Vector3(MAP_STUDS.width / 2, FOG_Y - 0.05, MAP_STUDS.depth / 2),
			PALETTE.fogMist,
		);
		plane.Name = "Mist";
		// На верхней грани картинка идёт вправо вдоль −Z детали и вниз вдоль +X; с этим поворотом
		// столбцы ложатся вдоль X мира, строки — вдоль Z.
		plane.Orientation = new Vector3(0, -90, 0);
		plane.Transparency = 1;
		const gui = new Instance("SurfaceGui");
		gui.Face = Enum.NormalId.Top;
		gui.SizingMode = Enum.SurfaceGuiSizingMode.FixedSize;
		gui.CanvasSize = this.size.mul(CANVAS_PER_TILE);
		// Солнце на туман не действует: ни блика, ни разницы между сторонами карты.
		gui.LightInfluence = 0;
		gui.Active = false;
		const label = new Instance("ImageLabel");
		label.BackgroundTransparency = 1;
		label.BorderSizePixel = 0;
		label.Active = false;
		label.Size = new UDim2(1, 0, 1, 0);
		label.ImageContent = Content.fromObject(image);
		label.Parent = gui;
		gui.Parent = plane;
		plane.Parent = folder;
	}

	paint(field: FogField, changed: readonly number[]): string | undefined {
		for (const index of changed) this.writeAlpha(field, index);
		return this.flush();
	}

	paintAll(field: FogField): string | undefined {
		for (let i = 0; i < field.shown.size(); i++) this.writeAlpha(field, i);
		return this.flush();
	}

	private flush(): string | undefined {
		const [ok, err] = pcall(() => this.image.WritePixelsBuffer(Vector2.zero, this.size, this.pixels));
		return ok ? undefined : tostring(err);
	}

	private writeAlpha(field: FogField, index: number): void {
		buffer.writeu8(this.pixels, index * 4 + 3, math.round(field.shown[index] * 255));
	}
}

/** Запасной вид: плиты над картой, плотность — средняя по клеткам плиты. */
class PlateSurface implements FogSurface {
	private plates: Part[] = [];
	/** Плита каждого пикселя картинки; за картой плит нет. */
	private plateOfPixel = new Map<number, number>();
	private pixels: number[][] = [];

	constructor(folder: Folder) {
		const size = PLATE_TILES * S;
		for (let row = 0; row < WORLD.rows / PLATE_TILES; row++) {
			for (let col = 0; col < WORLD.cols / PLATE_TILES; col++) {
				const center = new Vector3((col + 0.5) * size, FOG_Y - 0.05, (row + 0.5) * size);
				const plate = makePart(folder, new Vector3(size, 0.1, size), center, PALETTE.fogPlate);
				const pixels: number[] = [];
				for (let dr = 0; dr < PLATE_TILES; dr++) {
					for (let dc = 0; dc < PLATE_TILES; dc++) {
						const pixel = fogPixelOf(col * PLATE_TILES + dc, row * PLATE_TILES + dr);
						pixels.push(pixel);
						this.plateOfPixel.set(pixel, this.plates.size());
					}
				}
				this.plates.push(plate);
				this.pixels.push(pixels);
			}
		}
	}

	paint(field: FogField, changed: readonly number[]): undefined {
		const plates = new Set<number>();
		for (const pixel of changed) {
			const plate = this.plateOfPixel.get(pixel);
			if (plate !== undefined) plates.add(plate);
		}
		for (const plate of plates) this.paintPlate(field, plate);
		return undefined;
	}

	paintAll(field: FogField): undefined {
		for (let i = 0; i < this.plates.size(); i++) this.paintPlate(field, i);
		return undefined;
	}

	private paintPlate(field: FogField, index: number): void {
		const pixels = this.pixels[index];
		let sum = 0;
		for (const pixel of pixels) sum += field.shown[pixel];
		this.plates[index].Transparency = 1 - sum / pixels.size();
	}
}

function createSurface(folder: Folder): FogSurface {
	if (RunService.IsStudio() && Workspace.GetAttribute("OsadaDebugFogPlates") === true) {
		print(`${LOG} туман: запасные плиты по отладочному атрибуту`);
		return new PlateSurface(folder);
	}
	const [ok, result] = pcall(() => {
		const image = AssetService.CreateEditableImage({ Size: new Vector2(FOG_IMAGE.cols, FOG_IMAGE.rows) }) as
			| EditableImage
			| undefined;
		return image !== undefined ? new ImageSurface(folder, image) : undefined;
	});
	if (ok && result !== undefined) return result;
	return fallbackSurface(folder, ok ? "не хватило памяти под картинку" : tostring(result));
}

function fallbackSurface(folder: Folder, reason: string): FogSurface {
	warn(`${LOG} туман: ${reason} — запасные плиты (нужна настройка игры «Allow Mesh / Image APIs»)`);
	folder.ClearAllChildren();
	return new PlateSurface(folder);
}

export class FogView {
	private field = createFogField();
	private changed: number[] = [];
	private changedTiles: number[] = [];
	private surface: FogSurface;
	private folder: Folder;
	private ageSec = 0;
	private probeSec = 0;

	constructor(
		parent: Instance,
		private terrain: TerrainView,
	) {
		const folder = new Instance("Folder");
		folder.Name = "Fog";
		folder.Parent = parent;
		this.folder = folder;
		this.surface = createSurface(folder);
		this.repaint();
	}

	/** Всё закрыть (новый матч). */
	reset(): void {
		closeFog(this.field);
		this.repaint();
		this.terrain.hideAll();
	}

	/** Убрать туман со всей карты (фон меню); партия закрывает её заново через `reset`. */
	open(): void {
		openFog(this.field);
		this.repaint();
		this.terrain.showAll();
	}

	/** Новая сетка тумана: дальше картинка сама плавно приходит к ней. */
	apply(grid: FogGrid): void {
		aimFog(this.field, grid, this.changedTiles);
		// Неразведанной клетка снова не становится: всякое изменение — это разведанная клетка.
		for (const tile of this.changedTiles) this.terrain.reveal(tile);
	}

	/** Каждый кадр. */
	update(dt: number): void {
		if (stepFog(this.field, dt, this.changed)) this.check(this.surface.paint(this.field, this.changed));
		if (this.ageSec >= PROBE_SEC) return;
		this.ageSec += dt;
		this.probeSec += dt;
		if (this.probeSec < PROBE_EVERY_SEC) return;
		this.probeSec = 0;
		this.repaint();
	}

	private repaint(): void {
		this.check(this.surface.paintAll(this.field));
	}

	/** Запись не удалась — дальше туман рисуют плиты. */
	private check(failure: string | undefined): void {
		if (failure === undefined) return;
		this.surface = fallbackSurface(this.folder, failure);
		this.surface.paintAll(this.field);
	}
}

// Иконки интерфейса (спека `roblox-grafika.md` §8.2): неподвижная 3D-фигурка в ViewportFrame.
// Движок рисует такую рамку один раз, пока в ней ничего не меняется. Что и как видно —
// shared/iconModel.ts; меши — те же, что в мире.

import { UNIT_ORDER } from "game/constants";
import type { UnitType } from "game/types";
import { lookScale } from "../shared/buildingModel";
import { fitIcon, type IconName } from "../shared/iconModel";
import type { ModelName } from "../shared/models";
import type { ModelLibrary } from "./modelLibrary";
import type { UnitLibrary } from "./unitLibrary";

const FIELD_OF_VIEW = 24;
/** Откуда смотрит камера: фасад и лицо моделей обращены к −Z, взгляд — спереди сбоку и чуть сверху. */
const UNIT_SIDES: Record<UnitType, Vector3> = {
	infantry: new Vector3(-0.55, 0.32, -1),
	archer: new Vector3(-0.55, 0.32, -1),
	builder: new Vector3(-0.55, 0.32, -1),
	// Длинные видны сбоку: спереди это узкая полоска.
	cavalry: new Vector3(-1, 0.3, -0.6),
	siege: new Vector3(-1, 0.55, -0.75),
};
const MODEL_SIDE = new Vector3(-0.6, 0.62, -1);
const LIGHT = new Vector3(0.35, -0.8, 0.75);
/** Недоступное: фигурка тускнеет вместе с подписью. */
const DIM_COLOR = Color3.fromRGB(165, 160, 152);
const DIM_TRANSPARENCY = 0.4;

function isUnit(name: IconName): name is UnitType {
	return UNIT_ORDER.includes(name as UnitType);
}

function modelsOf(name: Exclude<IconName, UnitType>): ModelName[] {
	return name === "gold" ? ["goldRock", "gold"] : [name];
}

/** Поставить камеру так, чтобы детали заполнили рамку. */
function aimCamera(camera: Camera, parts: readonly BasePart[], side: Vector3, aspect: number): void {
	const facing = CFrame.lookAt(side, Vector3.zero).Rotation;
	const xs: number[] = [];
	const ys: number[] = [];
	const zs: number[] = [];
	for (const part of parts) {
		const half = part.Size.div(2);
		for (const x of [-1, 1]) {
			for (const y of [-1, 1]) {
				for (const z of [-1, 1]) {
					const corner = facing.PointToObjectSpace(part.CFrame.PointToWorldSpace(half.mul(new Vector3(x, y, z))));
					xs.push(corner.X);
					ys.push(corner.Y);
					zs.push(corner.Z);
				}
			}
		}
	}
	const tan = math.tan(math.rad(FIELD_OF_VIEW) / 2);
	const view = fitIcon(xs, ys, zs, tan * aspect, tan);
	camera.FieldOfView = FIELD_OF_VIEW;
	camera.CFrame = facing.mul(new CFrame(view.x, view.y, view.distance));
}

export class IconFactory {
	constructor(
		private models: ModelLibrary,
		private units: UnitLibrary,
	) {}

	/** Рамка с фигуркой во весь родитель; undefined — меши ещё не загрузились. */
	create(parent: GuiObject, name: IconName): ViewportFrame | undefined {
		if (!this.isReady(name)) return undefined;
		const frame = new Instance("ViewportFrame");
		const parts = isUnit(name) ? this.unitParts(frame, name) : this.modelParts(frame, name);
		frame.Name = name;
		frame.Size = new UDim2(1, 0, 1, 0);
		frame.BackgroundTransparency = 1;
		frame.BorderSizePixel = 0;
		frame.Active = false;
		frame.Ambient = Color3.fromRGB(150, 150, 160);
		frame.LightColor = Color3.fromRGB(255, 246, 226);
		frame.LightDirection = LIGHT;
		const camera = new Instance("Camera");
		const size = parent.Size;
		const aspect = size.Y.Offset > 0 && size.X.Offset > 0 ? size.X.Offset / size.Y.Offset : 1;
		aimCamera(camera, parts, isUnit(name) ? UNIT_SIDES[name] : MODEL_SIDE, aspect);
		camera.Parent = frame;
		frame.CurrentCamera = camera;
		frame.Parent = parent;
		return frame;
	}

	/** Загружено ли всё для фигурки: спрашивают часто, поэтому до готовности ничего не создаётся. */
	private isReady(name: IconName): boolean {
		return isUnit(name) ? this.units.has(name) : modelsOf(name).every((model) => this.models.has(model));
	}

	private unitParts(frame: ViewportFrame, unitType: UnitType): BasePart[] {
		const clip = this.units.clip(unitType, "idle");
		if (clip === undefined) return [];
		const parts = this.units.create(frame, unitType);
		for (let i = 0; i < parts.size(); i++) parts[i].CFrame = clip.frames[0][i];
		return parts;
	}

	private modelParts(frame: ViewportFrame, name: Exclude<IconName, UnitType>): BasePart[] {
		const look = name === "gold" ? { ground: 1, height: 1 } : lookScale(name);
		const parts: BasePart[] = [];
		for (const model of modelsOf(name)) {
			const part = this.models.create(model, CFrame.identity, new Vector3(look.ground, look.height, look.ground));
			if (part === undefined) continue;
			part.Parent = frame;
			parts.push(part);
		}
		return parts;
	}
}

/** Место под иконку: фигурка создаётся при первом показе и потом только включается. */
export class IconSlot {
	readonly frame: Frame;
	private icons = new Map<IconName, ViewportFrame>();
	private shown: IconName | undefined;
	private dimmed = false;

	constructor(
		parent: Instance,
		size: UDim2,
		position: UDim2,
		private factory: IconFactory,
	) {
		const frame = new Instance("Frame");
		frame.Name = "Icon";
		frame.Size = size;
		frame.Position = position;
		frame.BackgroundTransparency = 1;
		frame.BorderSizePixel = 0;
		frame.Active = false;
		frame.Parent = parent;
		this.frame = frame;
	}

	/** Показать иконку; `false` — её пока нет (меши грузятся), повторить позже. */
	show(name: IconName | undefined): boolean {
		if (name === this.shown) return true;
		let icon: ViewportFrame | undefined;
		if (name !== undefined) {
			icon = this.icons.get(name) ?? this.factory.create(this.frame, name);
			if (icon !== undefined) this.icons.set(name, icon);
		}
		const previous = this.shown !== undefined ? this.icons.get(this.shown) : undefined;
		if (previous !== undefined) previous.Visible = false;
		this.shown = icon !== undefined ? name : undefined;
		if (icon === undefined) return name === undefined;
		icon.Visible = true;
		this.tint(icon);
		return true;
	}

	setDimmed(dimmed: boolean): void {
		if (this.dimmed === dimmed) return;
		this.dimmed = dimmed;
		const icon = this.shown !== undefined ? this.icons.get(this.shown) : undefined;
		if (icon !== undefined) this.tint(icon);
	}

	private tint(icon: ViewportFrame): void {
		icon.ImageColor3 = this.dimmed ? DIM_COLOR : new Color3(1, 1, 1);
		icon.ImageTransparency = this.dimmed ? DIM_TRANSPARENCY : 0;
	}
}

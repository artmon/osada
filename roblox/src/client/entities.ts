// Юниты и постройки из примитивов (спека §6.1): закреплённые Part без Humanoid и физики.
// Юниты двигаются одним BulkMoveTo за кадр, модели берутся из пула по типу.

import type { BuildingKind, UnitType } from "game/types";
import { interpolationAlpha, type ClientBuilding, type ClientStore, type ClientUnit } from "../shared/clientState";
import { pxToStuds, VIEW } from "../shared/cameraMath";
import { makePart, PALETTE } from "./parts";

const Workspace = game.GetService("Workspace");

const S = VIEW.studsPerTile;
const PARKED = new CFrame(0, -500, 0);
/**
 * Юниты крупнее «честного» масштаба, а постройки ниже: с наклонной камеры фигурки
 * должны читаться и не прятаться за стенами (проверка R1, спека §10).
 */
const UNIT_SCALE = 1.35;
/** Сдвиг меньше этого (пиксели мира) не меняет направление взгляда юнита. */
const TURN_THRESHOLD_PX = 0.5;

interface PartSpec {
	size: Vector3;
	/** Центр детали относительно точки на земле (юнит) или центра контура (постройка). */
	offset: Vector3;
	/** Цвет; undefined — цвет стороны. */
	color?: Color3;
	shape?: Enum.PartType;
}

const UNIT_SPECS: Record<UnitType, PartSpec[]> = {
	infantry: [
		{ size: new Vector3(1.3, 1.8, 1), offset: new Vector3(0, 0.9, 0) },
		{ size: new Vector3(0.9, 0.9, 0.9), offset: new Vector3(0, 2.25, 0), color: PALETTE.skin, shape: Enum.PartType.Ball },
		{ size: new Vector3(0.15, 1.6, 0.15), offset: new Vector3(0.8, 1.3, -0.3), color: PALETTE.stone },
	],
	archer: [
		{ size: new Vector3(1.05, 1.7, 0.85), offset: new Vector3(0, 0.85, 0) },
		{ size: new Vector3(0.9, 0.9, 0.9), offset: new Vector3(0, 2.15, 0), color: PALETTE.hood, shape: Enum.PartType.Ball },
		{ size: new Vector3(0.12, 1.9, 0.12), offset: new Vector3(-0.75, 1.2, -0.35), color: PALETTE.woodLight },
	],
	cavalry: [
		{ size: new Vector3(1.1, 1.3, 2.8), offset: new Vector3(0, 1.15, 0), color: PALETTE.horse },
		{ size: new Vector3(0.7, 0.9, 0.8), offset: new Vector3(0, 2.0, -1.5), color: PALETTE.horse },
		{ size: new Vector3(0.95, 1.3, 0.85), offset: new Vector3(0, 2.45, 0.1) },
		{ size: new Vector3(0.8, 0.8, 0.8), offset: new Vector3(0, 3.45, 0.1), color: PALETTE.skin, shape: Enum.PartType.Ball },
	],
	siege: [
		{ size: new Vector3(2.2, 1, 3.2), offset: new Vector3(0, 0.8, 0), color: PALETTE.woodDark },
		{ size: new Vector3(0.35, 0.35, 3), offset: new Vector3(0, 1.9, -0.4), color: PALETTE.wood },
		{ size: new Vector3(0.9, 0.9, 0.9), offset: new Vector3(0, 1.75, 1.1) },
	],
	builder: [
		{ size: new Vector3(1.05, 1.5, 0.85), offset: new Vector3(0, 0.75, 0) },
		{ size: new Vector3(0.95, 0.95, 0.95), offset: new Vector3(0, 1.95, 0), color: PALETTE.helmet, shape: Enum.PartType.Ball },
	],
};

const BUILDING_SPECS: Record<BuildingKind, PartSpec[]> = {
	castle: [
		{ size: new Vector3(12, 4.4, 12), offset: new Vector3(0, 2.2, 0), color: PALETTE.stone },
		{ size: new Vector3(3.4, 6, 3.4), offset: new Vector3(-6, 3, -6), color: PALETTE.stoneDark },
		{ size: new Vector3(3.4, 6, 3.4), offset: new Vector3(6, 3, -6), color: PALETTE.stoneDark },
		{ size: new Vector3(3.4, 6, 3.4), offset: new Vector3(-6, 3, 6), color: PALETTE.stoneDark },
		{ size: new Vector3(3.4, 6, 3.4), offset: new Vector3(6, 3, 6), color: PALETTE.stoneDark },
		{ size: new Vector3(5, 1.6, 5), offset: new Vector3(0, 5.2, 0) },
	],
	tower: [
		{ size: new Vector3(3, 5.6, 3), offset: new Vector3(0, 2.8, 0), color: PALETTE.stoneDark },
		{ size: new Vector3(3.6, 1, 3.6), offset: new Vector3(0, 6.1, 0) },
	],
	wall: [{ size: new Vector3(S, 2.4, S), offset: new Vector3(0, 1.2, 0), color: PALETTE.stone }],
	barracks: [
		{ size: new Vector3(7, 3, 7), offset: new Vector3(0, 1.5, 0), color: PALETTE.wood },
		{ size: new Vector3(7.5, 1, 7.5), offset: new Vector3(0, 3.5, 0) },
	],
	stable: [
		{ size: new Vector3(7, 2.6, 7), offset: new Vector3(0, 1.3, 0), color: PALETTE.woodLight },
		{ size: new Vector3(7.5, 0.9, 7.5), offset: new Vector3(0, 3.05, 0) },
	],
	workshop: [
		{ size: new Vector3(7, 3.2, 7), offset: new Vector3(0, 1.6, 0), color: PALETTE.woodDark },
		{ size: new Vector3(7.5, 0.9, 7.5), offset: new Vector3(0, 3.65, 0) },
		{ size: new Vector3(1.4, 2, 1.4), offset: new Vector3(2, 4.9, 2), color: PALETTE.stoneDark },
	],
	mine: [
		{ size: new Vector3(3.4, 2, 3.4), offset: new Vector3(0, 1, 0), color: PALETTE.stoneDark },
		{ size: new Vector3(3.7, 0.7, 3.7), offset: new Vector3(0, 2.35, 0) },
	],
};

function specsHeight(specs: PartSpec[], scale: number): number {
	let top = 0;
	for (const spec of specs) top = math.max(top, (spec.offset.Y + spec.size.Y / 2) * scale);
	return top;
}

/** Высота фигурки юнита в стадах — над ней рисуется полоска HP. */
export function unitHeight(unitType: UnitType): number {
	return specsHeight(UNIT_SPECS[unitType], UNIT_SCALE);
}

export function buildingHeight(kind: BuildingKind): number {
	return specsHeight(BUILDING_SPECS[kind], 1);
}

/** Высота, на которой луч курсора «попадает в юнита»: примерно середина фигурки. */
export const UNIT_PICK_HEIGHT = 1.4;

interface UnitVisual {
	unitType: UnitType;
	parts: Part[];
	offsets: CFrame[];
	teamParts: Part[];
	/** Для какой стороны сейчас покрашена модель: true — «свой». */
	own: boolean | undefined;
	yaw: number;
}

interface BuildingVisual {
	kind: BuildingKind;
	own: boolean;
	parts: Part[];
}

export class EntityView {
	private unitsFolder: Folder;
	private buildingsFolder: Folder;
	private units = new Map<number, UnitVisual>();
	private pool = new Map<UnitType, UnitVisual[]>();
	private buildings = new Map<number, BuildingVisual>();
	/** Переиспользуемые списки для BulkMoveTo. */
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];
	private releaseIds: number[] = [];

	constructor(parent: Instance) {
		this.unitsFolder = new Instance("Folder");
		this.unitsFolder.Name = "Units";
		this.unitsFolder.Parent = parent;
		this.buildingsFolder = new Instance("Folder");
		this.buildingsFolder.Name = "Buildings";
		this.buildingsFolder.Parent = parent;
	}

	/** Убрать всё (новый матч): модели юнитов уходят в пул, постройки удаляются. */
	clear(): void {
		for (const [, visual] of this.units) this.release(visual);
		this.units.clear();
		for (const [, visual] of this.buildings) {
			for (const part of visual.parts) part.Destroy();
		}
		this.buildings.clear();
	}

	sync(store: ClientStore, nowSec: number): void {
		this.syncBuildings(store);
		this.syncUnits(store, nowSec);
	}

	private acquire(unit: ClientUnit): UnitVisual {
		const free = this.pool.get(unit.type);
		const pooled = free !== undefined ? free.pop() : undefined;
		if (pooled !== undefined) return pooled;

		const parts: Part[] = [];
		const offsets: CFrame[] = [];
		const teamParts: Part[] = [];
		for (const spec of UNIT_SPECS[unit.type]) {
			const part = makePart(
				this.unitsFolder,
				spec.size.mul(UNIT_SCALE),
				new Vector3(0, -500, 0),
				spec.color ?? PALETTE.own,
				spec.shape,
			);
			parts.push(part);
			offsets.push(new CFrame(spec.offset.mul(UNIT_SCALE)));
			if (spec.color === undefined) teamParts.push(part);
		}
		return { unitType: unit.type, parts, offsets, teamParts, own: undefined, yaw: 0 };
	}

	private release(visual: UnitVisual): void {
		for (const part of visual.parts) part.CFrame = PARKED;
		let free = this.pool.get(visual.unitType);
		if (free === undefined) {
			free = [];
			this.pool.set(visual.unitType, free);
		}
		free.push(visual);
	}

	private syncUnits(store: ClientStore, nowSec: number): void {
		const moveParts = this.moveParts;
		const moveFrames = this.moveFrames;
		moveParts.clear();
		moveFrames.clear();

		for (const [id, unit] of store.units) {
			let visual = this.units.get(id);
			if (visual === undefined) {
				visual = this.acquire(unit);
				this.units.set(id, visual);
			}
			const own = unit.owner === store.owner;
			if (visual.own !== own) {
				visual.own = own;
				const color = own ? PALETTE.own : PALETTE.enemy;
				for (const part of visual.teamParts) part.Color = color;
			}

			const dx = unit.x - unit.fromX;
			const dy = unit.y - unit.fromY;
			// «Вперёд» у детали — −Z; y логики растёт в сторону +Z.
			if (math.abs(dx) > TURN_THRESHOLD_PX || math.abs(dy) > TURN_THRESHOLD_PX) visual.yaw = math.atan2(-dx, -dy);
			const alpha = interpolationAlpha(unit, nowSec);
			const base = new CFrame(pxToStuds(unit.fromX + dx * alpha), 0, pxToStuds(unit.fromY + dy * alpha)).mul(
				CFrame.Angles(0, visual.yaw, 0),
			);
			for (let i = 0; i < visual.parts.size(); i++) {
				moveParts.push(visual.parts[i]);
				moveFrames.push(base.mul(visual.offsets[i]));
			}
		}

		const releaseIds = this.releaseIds;
		releaseIds.clear();
		for (const [id] of this.units) {
			if (!store.units.has(id)) releaseIds.push(id);
		}
		for (const id of releaseIds) {
			const visual = this.units.get(id);
			if (visual !== undefined) this.release(visual);
			this.units.delete(id);
		}

		if (moveParts.size() > 0) Workspace.BulkMoveTo(moveParts, moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
	}

	private syncBuildings(store: ClientStore): void {
		for (const id of store.removedBuildings) this.removeBuilding(id);
		store.removedBuildings.clear();
		for (const id of store.changedBuildings) {
			const building = store.buildings.get(id);
			if (building !== undefined) this.upsertBuilding(building, building.owner === store.owner);
		}
		store.changedBuildings.clear();
	}

	private removeBuilding(id: number): void {
		const visual = this.buildings.get(id);
		if (visual === undefined) return;
		for (const part of visual.parts) part.Destroy();
		this.buildings.delete(id);
	}

	private upsertBuilding(building: ClientBuilding, own: boolean): void {
		let visual = this.buildings.get(building.id);
		if (visual !== undefined && (visual.kind !== building.kind || visual.own !== own)) {
			this.removeBuilding(building.id);
			visual = undefined;
		}
		if (visual === undefined) {
			const centerX = (building.col + building.cols / 2) * S;
			const centerZ = (building.row + building.rows / 2) * S;
			const parts: Part[] = [];
			for (const spec of BUILDING_SPECS[building.kind]) {
				const color = spec.color ?? (own ? PALETTE.own : PALETTE.enemy);
				parts.push(
					makePart(
						this.buildingsFolder,
						spec.size,
						new Vector3(centerX + spec.offset.X, spec.offset.Y, centerZ + spec.offset.Z),
						color,
						spec.shape,
					),
				);
			}
			visual = { kind: building.kind, own, parts };
			this.buildings.set(building.id, visual);
		}
		// Стройка: полупрозрачный контур, плотнеет по мере прогресса.
		const transparency = building.complete ? 0 : 0.7 - 0.5 * building.progress;
		for (const part of visual.parts) part.Transparency = transparency;
	}
}

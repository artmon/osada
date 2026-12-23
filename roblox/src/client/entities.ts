// Юниты и постройки из примитивов (спека §6.1): закреплённые Part без Humanoid и физики.
// Юниты двигаются одним BulkMoveTo за кадр, модели берутся из пула по типу.

import type { BuildingKind, UnitType } from "game/types";
import { interpolationAlpha, type ClientBuilding, type ClientStore, type ClientUnit } from "../shared/clientState";
import { pxToStuds, VIEW } from "../shared/cameraMath";
import { OUTCOME_CODE } from "../shared/protocol";
import { animPhase, attackStyle, isMoving, releasePhase, unitAnimOf, type UnitAnim } from "../shared/fxModel";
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
const TAU = math.pi * 2;

/** Программные анимации (спека §6.1): размахи в стадах и радианах. */
const ANIM = {
	idleBob: 0.04,
	walkBob: 0.16,
	cavalryBob: 0.3,
	walkLean: 0.07,
	meleeLunge: 0.6,
	meleeLean: 0.32,
	archerLean: 0.2,
	siegeRecoil: 0.45,
	siegeLean: 0.1,
	buildLean: 0.42,
	/** Гибель: фигурка падает набок, затем уходит в землю. */
	deathSec: 0.9,
	deathFallShare: 0.35,
	deathSinkFrom: 0.5,
	maxDying: 48,
	/** Недостроенная постройка растёт от этой доли высоты до полной. */
	buildMinHeight: 0.2,
} as const;

/** Пик 0→1→0 в фазе `peak` цикла: замах до пика, возврат после. */
function peakAt(phase: number, peak: number): number {
	return phase < peak ? phase / peak : (1 - phase) / (1 - peak);
}

/** Поза юнита относительно его точки на земле: «вперёд» — −Z, наклон вперёд — отрицательный X. */
function unitPose(unit: ClientUnit, anim: UnitAnim, phase: number): CFrame {
	if (anim === "walk") {
		const bob = math.abs(math.sin(phase * TAU)) * (unit.type === "cavalry" ? ANIM.cavalryBob : ANIM.walkBob);
		return new CFrame(0, bob, 0).mul(CFrame.Angles(-ANIM.walkLean, 0, math.sin(phase * TAU) * ANIM.walkLean));
	}
	if (anim === "attack") {
		const peak = releasePhase(unit.type);
		const style = attackStyle(unit.type);
		if (style === "melee") {
			const k = peakAt(phase, peak);
			return new CFrame(0, 0, -ANIM.meleeLunge * k).mul(CFrame.Angles(-ANIM.meleeLean * k, 0, 0));
		}
		if (style === "arrow") {
			// Натягивает лук, отклоняясь назад, и распрямляется после выстрела.
			return CFrame.Angles(ANIM.archerLean * peakAt(phase, peak), 0, 0);
		}
		// Катапульта: отдача после броска.
		const k = phase >= peak ? (1 - phase) / (1 - peak) : 0;
		return new CFrame(0, 0, ANIM.siegeRecoil * k).mul(CFrame.Angles(ANIM.siegeLean * k, 0, 0));
	}
	if (anim === "build") {
		return CFrame.Angles(-ANIM.buildLean * math.abs(math.sin(phase * TAU)), 0, 0);
	}
	return new CFrame(0, math.sin(phase * TAU) * ANIM.idleBob, 0);
}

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
	/** Где фигурка стояла в прошлом кадре — отсюда она падает при гибели. */
	base: CFrame;
}

interface DyingVisual {
	visual: UnitVisual;
	base: CFrame;
	startSec: number;
}

interface BuildingVisual {
	kind: BuildingKind;
	own: boolean;
	parts: Part[];
	centerX: number;
	centerZ: number;
	/** Доля высоты, выставленная деталям сейчас. */
	heightShare: number;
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
	private dying: DyingVisual[] = [];
	private deadIds = new Set<number>();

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
		for (const item of this.dying) this.release(item.visual);
		this.dying.clear();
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
		return { unitType: unit.type, parts, offsets, teamParts, own: undefined, yaw: 0, base: PARKED };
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
		const playing = store.outcome === OUTCOME_CODE.playing;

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
			const anim = unitAnimOf(unit, playing);
			// «Вперёд» у детали — −Z; y логики растёт в сторону +Z.
			if (anim === "attack") {
				// В бою юнит смотрит на цель, а не туда, куда его подвинуло.
				const aimX = unit.aimX - unit.x;
				const aimY = unit.aimY - unit.y;
				if (math.abs(aimX) > TURN_THRESHOLD_PX || math.abs(aimY) > TURN_THRESHOLD_PX) {
					visual.yaw = math.atan2(-aimX, -aimY);
				}
			} else if (isMoving(unit)) {
				visual.yaw = math.atan2(-dx, -dy);
			}
			const alpha = interpolationAlpha(unit, nowSec);
			const base = new CFrame(pxToStuds(unit.fromX + dx * alpha), 0, pxToStuds(unit.fromY + dy * alpha)).mul(
				CFrame.Angles(0, visual.yaw, 0),
			);
			visual.base = base;
			const posed = base.mul(unitPose(unit, anim, animPhase(anim, nowSec, id)));
			for (let i = 0; i < visual.parts.size(); i++) {
				moveParts.push(visual.parts[i]);
				moveFrames.push(posed.mul(visual.offsets[i]));
			}
		}

		// Погибшие на глазах падают и уходят в землю; ушедшие в туман исчезают сразу.
		const deadIds = this.deadIds;
		deadIds.clear();
		for (const death of store.deaths) deadIds.add(death.id);
		store.deaths.clear();

		const releaseIds = this.releaseIds;
		releaseIds.clear();
		for (const [id] of this.units) {
			if (!store.units.has(id)) releaseIds.push(id);
		}
		for (const id of releaseIds) {
			const visual = this.units.get(id);
			this.units.delete(id);
			if (visual === undefined) continue;
			if (deadIds.has(id) && this.dying.size() < ANIM.maxDying) {
				this.dying.push({ visual, base: visual.base, startSec: nowSec });
			} else {
				this.release(visual);
			}
		}

		for (let i = this.dying.size() - 1; i >= 0; i--) {
			const item = this.dying[i];
			const t = (nowSec - item.startSec) / ANIM.deathSec;
			if (t >= 1) {
				this.release(item.visual);
				this.dying.unorderedRemove(i);
				continue;
			}
			const fall = math.min(1, t / ANIM.deathFallShare);
			const sink = math.max(0, (t - ANIM.deathSinkFrom) / (1 - ANIM.deathSinkFrom));
			const height = unitHeight(item.visual.unitType);
			const posed = item.base.mul(new CFrame(0, -sink * height, 0)).mul(CFrame.Angles(0, 0, (fall * math.pi) / 2));
			for (let p = 0; p < item.visual.parts.size(); p++) {
				moveParts.push(item.visual.parts[p]);
				moveFrames.push(posed.mul(item.visual.offsets[p]));
			}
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
			visual = { kind: building.kind, own, parts, centerX, centerZ, heightShare: 1 };
			this.buildings.set(building.id, visual);
		}
		// Стройка: полупрозрачный контур растёт и плотнеет по мере прогресса.
		const transparency = building.complete ? 0 : 0.5 - 0.4 * building.progress;
		for (const part of visual.parts) part.Transparency = transparency;
		const share = building.complete ? 1 : ANIM.buildMinHeight + (1 - ANIM.buildMinHeight) * building.progress;
		if (share !== visual.heightShare) {
			visual.heightShare = share;
			const specs = BUILDING_SPECS[building.kind];
			for (let i = 0; i < visual.parts.size(); i++) {
				const spec = specs[i];
				const part = visual.parts[i];
				part.Size = new Vector3(spec.size.X, spec.size.Y * share, spec.size.Z);
				part.Position = new Vector3(
					visual.centerX + spec.offset.X,
					spec.offset.Y * share,
					visual.centerZ + spec.offset.Z,
				);
			}
		}
	}
}

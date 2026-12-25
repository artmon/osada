// Пометки в мире поверх моделей (спека §6.5): кольца выделения, полоски HP, рамка выбранной
// постройки, призрак размещения и метка приказа. Всё — закреплённые Part из пула.

import { BUILDINGS } from "game/constants";
import type { BuildableBuildingKind } from "game/types";
import { buildingPlaces, buildingTop } from "../shared/buildingModel";
import { pxToStuds, VIEW } from "../shared/cameraMath";
import { unitDrawX, unitDrawY, type ClientStore } from "../shared/clientState";
import type { UiSelection } from "../shared/hudModel";
import { unitHeight } from "../shared/unitMotion";
import type { ModelLibrary } from "./modelLibrary";
import { makePart } from "./parts";

const Workspace = game.GetService("Workspace");

const S = VIEW.studsPerTile;
const PARKED = new CFrame(0, -600, 0);
const FLAT = CFrame.Angles(0, 0, math.pi / 2);

const COLORS = {
	ring: Color3.fromRGB(150, 255, 120),
	barBack: Color3.fromRGB(20, 16, 12),
	hpHigh: Color3.fromRGB(96, 214, 84),
	hpMid: Color3.fromRGB(232, 190, 60),
	hpLow: Color3.fromRGB(220, 70, 56),
	ghostOk: Color3.fromRGB(90, 220, 110),
	ghostBad: Color3.fromRGB(230, 70, 60),
	orderMove: Color3.fromRGB(120, 255, 130),
	orderAttack: Color3.fromRGB(255, 90, 70),
} as const;

const UNIT_BAR_WIDTH = 2.6;
const BAR_HEIGHT = 0.32;
const MARKER_SEC = 0.45;
const GHOST_TRANSPARENCY = 0.45;

interface Bar {
	back: Part;
	fill: Part;
	/** Какая доля и ширина уже выставлены — Size меняется только при изменении. */
	fraction: number;
	width: number;
}

function hpColor(fraction: number): Color3 {
	if (fraction > 0.6) return COLORS.hpHigh;
	if (fraction > 0.3) return COLORS.hpMid;
	return COLORS.hpLow;
}

export class Overlays {
	private folder: Folder;
	private rings: Part[] = [];
	private bars: Bar[] = [];
	private outline: Part[] = [];
	/** Силуэты построек по типу; пока меши не загружены — простая коробка. */
	private ghosts = new Map<BuildableBuildingKind, BasePart>();
	private ghostBox: Part;
	private ghost: BasePart | undefined;
	private flipped = false;
	private marker: Part;
	private markerLeftSec = 0;
	private markerX = 0;
	private markerZ = 0;
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];

	constructor(
		parent: Instance,
		private library: ModelLibrary,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Overlays";
		this.folder.Parent = parent;
		for (let i = 0; i < 4; i++) {
			const edge = makePart(this.folder, new Vector3(1, 0.25, 0.3), new Vector3(0, -600, 0), COLORS.ring);
			edge.Material = Enum.Material.Neon;
			this.outline.push(edge);
		}
		this.ghostBox = makePart(this.folder, new Vector3(S, 2, S), new Vector3(0, -600, 0), COLORS.ghostOk);
		this.ghostBox.Transparency = GHOST_TRANSPARENCY;
		this.marker = makePart(
			this.folder,
			new Vector3(0.2, 3, 3),
			new Vector3(0, -600, 0),
			COLORS.orderMove,
			Enum.PartType.Cylinder,
		);
		this.marker.Material = Enum.Material.Neon;
	}

	/** Метка приказа: кольцо в точке, сжимается и гаснет. */
	showOrder(xStuds: number, zStuds: number, attack: boolean): void {
		this.markerLeftSec = MARKER_SEC;
		this.markerX = xStuds;
		this.markerZ = zStuds;
		this.marker.Color = attack ? COLORS.orderAttack : COLORS.orderMove;
	}

	/** Призрак постройки: левый верхний угол в клетках; `kind === undefined` — скрыть. */
	setGhost(kind: BuildableBuildingKind | undefined, col: number, row: number, allowed: boolean): void {
		const previous = this.ghost;
		this.ghost = kind !== undefined ? this.ghostOf(kind) : undefined;
		if (previous !== undefined && previous !== this.ghost) previous.CFrame = PARKED;
		const ghost = this.ghost;
		if (kind === undefined || ghost === undefined) return;
		const stats = BUILDINGS[kind];
		const center = new CFrame((col + stats.cols / 2) * S, 0, (row + stats.rows / 2) * S);
		ghost.Color = allowed ? COLORS.ghostOk : COLORS.ghostBad;
		if (ghost.IsA("MeshPart")) {
			const place = buildingPlaces(kind, col, row, this.flipped)[0];
			const scale = new Vector3(place.scaleX, place.scaleY, place.scaleZ);
			this.library.place(ghost, place.model, center.mul(CFrame.Angles(0, place.yaw, 0)), scale);
		} else {
			const height = buildingTop(kind, true, 1);
			ghost.Size = new Vector3(stats.cols * S, height, stats.rows * S);
			ghost.CFrame = center.add(new Vector3(0, height / 2, 0));
		}
	}

	/** Карта повёрнута: силуэт смотрит фасадом туда же, куда будущая постройка. */
	setFlipped(flipped: boolean): void {
		this.flipped = flipped;
	}

	private ghostOf(kind: BuildableBuildingKind): BasePart {
		const known = this.ghosts.get(kind);
		if (known !== undefined) return known;
		const place = buildingPlaces(kind, 0, 0, false)[0];
		const mesh = this.library.create(place.model, PARKED, new Vector3(1, 1, 1));
		if (mesh === undefined) return this.ghostBox;
		mesh.TextureID = "";
		mesh.Transparency = GHOST_TRANSPARENCY;
		mesh.CastShadow = false;
		mesh.Parent = this.folder;
		this.ghosts.set(kind, mesh);
		return mesh;
	}

	private ring(index: number): Part {
		while (this.rings.size() <= index) {
			const ring = makePart(
				this.folder,
				new Vector3(0.15, 3.4, 3.4),
				new Vector3(0, -600, 0),
				COLORS.ring,
				Enum.PartType.Cylinder,
			);
			// Матовое, а не Neon: на светлой траве свечение расплывалось и прятало юнитов.
			ring.Transparency = 0.35;
			this.rings.push(ring);
		}
		return this.rings[index];
	}

	private bar(index: number): Bar {
		while (this.bars.size() <= index) {
			const back = makePart(this.folder, new Vector3(1, BAR_HEIGHT, 0.06), new Vector3(0, -600, 0), COLORS.barBack);
			const fill = makePart(this.folder, new Vector3(1, BAR_HEIGHT * 0.7, 0.06), new Vector3(0, -600, 0), COLORS.hpHigh);
			fill.Material = Enum.Material.Neon;
			this.bars.push({ back, fill, fraction: -1, width: -1 });
		}
		return this.bars[index];
	}

	/** Поставить полоску: центр над сущностью, повёрнута к камере. */
	private placeBar(index: number, center: Vector3, width: number, fraction: number, facing: CFrame): void {
		const bar = this.bar(index);
		const clamped = math.clamp(fraction, 0, 1);
		if (bar.width !== width) {
			bar.width = width;
			bar.fraction = -1;
			bar.back.Size = new Vector3(width + 0.16, BAR_HEIGHT, 0.06);
		}
		// Шаг 2 %: Size не дёргается от мелких изменений HP.
		const stepped = math.max(0.02, math.round(clamped * 50) / 50);
		if (bar.fraction !== stepped) {
			bar.fraction = stepped;
			bar.fill.Size = new Vector3(width * stepped, BAR_HEIGHT * 0.7, 0.06);
			bar.fill.Color = hpColor(stepped);
		}
		const base = new CFrame(center).mul(facing);
		this.moveParts.push(bar.back);
		this.moveFrames.push(base);
		this.moveParts.push(bar.fill);
		// Заполнение прижато к левому краю и чуть ближе к камере, чем подложка.
		this.moveFrames.push(base.mul(new CFrame(-(width * (1 - stepped)) / 2, 0, 0.05)));
	}

	update(store: ClientStore | undefined, selection: UiSelection, nowSec: number, dt: number): void {
		const camera = Workspace.CurrentCamera;
		const moveParts = this.moveParts;
		const moveFrames = this.moveFrames;
		moveParts.clear();
		moveFrames.clear();

		let ringCount = 0;
		let barCount = 0;
		let outlined = false;

		if (store !== undefined && camera !== undefined) {
			const facing = camera.CFrame.Rotation;
			const selected = new Set<number>();
			for (const id of selection.unitIds) selected.add(id);

			for (const [id, unit] of store.units) {
				const isSelected = selected.has(id);
				const damaged = unit.hp < unit.maxHp - 0.5;
				if (!isSelected && !damaged) continue;
				const x = pxToStuds(unitDrawX(unit, nowSec));
				const z = pxToStuds(unitDrawY(unit, nowSec));
				if (isSelected) {
					moveParts.push(this.ring(ringCount));
					moveFrames.push(new CFrame(x, 0.12, z).mul(FLAT));
					ringCount++;
				}
				this.placeBar(
					barCount,
					new Vector3(x, unitHeight(unit.type) + 0.9, z),
					UNIT_BAR_WIDTH,
					unit.hp / unit.maxHp,
					facing,
				);
				barCount++;
			}

			for (const [id, building] of store.buildings) {
				const isSelected = selection.buildingId === id;
				const damaged = building.hp < building.maxHp - 0.5;
				const centerX = (building.col + building.cols / 2) * S;
				const centerZ = (building.row + building.rows / 2) * S;
				if (isSelected || damaged) {
					this.placeBar(
						barCount,
						new Vector3(centerX, buildingTop(building.kind, building.complete, building.progress) + 1.4, centerZ),
						math.max(3, building.cols * S * 0.8),
						building.hp / building.maxHp,
						facing,
					);
					barCount++;
				}
				if (!isSelected) continue;
				outlined = true;
				const width = building.cols * S + 0.6;
				const depth = building.rows * S + 0.6;
				const y = 0.15;
				this.outline[0].Size = new Vector3(width, 0.25, 0.3);
				this.outline[1].Size = new Vector3(width, 0.25, 0.3);
				this.outline[2].Size = new Vector3(0.3, 0.25, depth);
				this.outline[3].Size = new Vector3(0.3, 0.25, depth);
				this.outline[0].CFrame = new CFrame(centerX, y, centerZ - depth / 2);
				this.outline[1].CFrame = new CFrame(centerX, y, centerZ + depth / 2);
				this.outline[2].CFrame = new CFrame(centerX - width / 2, y, centerZ);
				this.outline[3].CFrame = new CFrame(centerX + width / 2, y, centerZ);
			}
		}

		for (let i = ringCount; i < this.rings.size(); i++) {
			moveParts.push(this.rings[i]);
			moveFrames.push(PARKED);
		}
		for (let i = barCount; i < this.bars.size(); i++) {
			moveParts.push(this.bars[i].back);
			moveFrames.push(PARKED);
			moveParts.push(this.bars[i].fill);
			moveFrames.push(PARKED);
		}
		if (!outlined) {
			for (const edge of this.outline) {
				moveParts.push(edge);
				moveFrames.push(PARKED);
			}
		}

		if (this.markerLeftSec > 0) {
			this.markerLeftSec -= dt;
			const left = math.max(0, this.markerLeftSec / MARKER_SEC);
			const diameter = 1.2 + 3 * left;
			this.marker.Size = new Vector3(0.2, diameter, diameter);
			this.marker.Transparency = 1 - left;
			moveParts.push(this.marker);
			moveFrames.push(left > 0 ? new CFrame(this.markerX, 0.14, this.markerZ).mul(FLAT) : PARKED);
		}

		if (moveParts.size() > 0) Workspace.BulkMoveTo(moveParts, moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
	}
}

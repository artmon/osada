// Постройки (спека `roblox-grafika.md` §6): модели, этапы стройки, дым и огонь, обрушение и руины.
// Что где стоит и когда меняется — `shared/buildingModel.ts`; здесь только создание деталей.

import { BUILDINGS, SPRITES } from "game/constants";
import type { BuildingKind } from "game/types";
import { AMBIENT } from "../shared/ambientModel";
import {
	BUILD_STAGES,
	buildingPlaces,
	buildingTop,
	buildStage,
	collapseShare,
	damageLevel,
	placesTop,
	popScale,
	RUIN,
	ruinPlaces,
	ruinShare,
	stagePlaces,
	type ModelPlace,
} from "../shared/buildingModel";
import { VIEW } from "../shared/cameraMath";
import type { ClientBuilding, ClientStore } from "../shared/clientState";
import { WORLD_TEXTURES } from "../shared/models";
import { BuildingLifeView } from "./buildingLife";
import { fade, PARTICLE } from "./bursts";
import type { FlagField } from "./flags";
import type { ModelLibrary } from "./modelLibrary";
import { makePart, PALETTE } from "./parts";

const S = VIEW.studsPerTile;
const DUST_COLOR = Color3.fromRGB(206, 186, 150);
/** Дым сносит туда же, куда тянет флаги, стады/с². */
const SMOKE_WIND = new Vector3(AMBIENT.windX, 0, AMBIENT.windZ).mul(1.6);
/** Дрожь при обрушении, стады. */
const SHAKE = 0.18;

interface FallbackSpec {
	size: Vector3;
	offset: Vector3;
	/** Цвет; undefined — цвет стороны. */
	color?: Color3;
}

/** Запасной вид из примитивов: меши не загрузились или ещё не готовы. */
const FALLBACK: Record<BuildingKind, FallbackSpec[]> = {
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

/** Деталь постройки; `item` есть только у мешей — у примитивов анимации масштаба нет. */
interface Piece {
	part: BasePart;
	item: ModelPlace | undefined;
	/** Положение без анимаций. */
	home: CFrame;
}

interface DamageFx {
	anchor: Part;
	smoke: ParticleEmitter;
	fires: ParticleEmitter[];
	light: PointLight;
}

interface BuildingVisual {
	kind: BuildingKind;
	own: boolean;
	col: number;
	row: number;
	stage: number;
	damage: number;
	pieces: Piece[];
	fx: DamageFx | undefined;
	/** Флаги, окна, дым из трубы — только у готовой постройки из мешей. */
	life: BuildingLifeView | undefined;
	/** Когда начал «выскакивать» нынешний этап. */
	popAtSec: number | undefined;
}

/** Обрушение или руины: детали уходят в землю по своему расписанию. */
interface Sinking {
	pieces: Piece[];
	top: number;
	startSec: number;
	ruin: boolean;
	col: number;
	row: number;
	cols: number;
	rows: number;
}

export class BuildingView {
	private folder: Folder;
	private buildings = new Map<number, BuildingVisual>();
	private sinking: Sinking[] = [];
	private flipped = false;
	/** С каким набором моделей нарисованы нынешние постройки (`ModelLibrary.version`). */
	private drawnVersion = 0;

	constructor(
		parent: Instance,
		private library: ModelLibrary,
		private flags: FlagField,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Buildings";
		this.folder.Parent = parent;
	}

	/** Карта повёрнута: фасады смотрят в другую сторону. Вызывается до первой постройки матча. */
	setFlipped(flipped: boolean): void {
		this.flipped = flipped;
	}

	/** Убрать всё (новый матч). */
	clear(): void {
		for (const [, visual] of this.buildings) this.destroyVisual(visual);
		this.buildings.clear();
		for (const item of this.sinking) destroyPieces(item.pieces);
		this.sinking.clear();
	}

	sync(store: ClientStore, nowSec: number): void {
		for (const id of store.removedBuildings) this.collapse(id, nowSec);
		store.removedBuildings.clear();
		if (this.library.version !== this.drawnVersion) {
			// Модели догрузились посреди партии: простые постройки меняются на настоящие.
			this.drawnVersion = this.library.version;
			for (const [, visual] of this.buildings) this.destroyVisual(visual);
			this.buildings.clear();
			for (const [, building] of store.buildings) this.upsert(building, store, nowSec, false);
		}
		for (const id of store.changedBuildings) {
			const building = store.buildings.get(id);
			if (building !== undefined) this.upsert(building, store, nowSec, true);
		}
		store.changedBuildings.clear();
		this.animate(nowSec);
		for (const [id, visual] of this.buildings) {
			if (visual.life === undefined) continue;
			// Чужие очереди клиенту неизвестны: у врага окна горят ровно.
			const queue = visual.own ? store.queues.get(visual.kind === "castle" ? 0 : id) : undefined;
			visual.life.setBusy(queue !== undefined && queue.orders.size() > 0);
		}
	}

	// --- Состояние ----------------------------------------------------------------------------

	private upsert(building: ClientBuilding, store: ClientStore, nowSec: number, animated: boolean): void {
		const own = building.owner === store.owner;
		const stage = buildStage(building.complete, building.progress);
		let visual = this.buildings.get(building.id);
		if (visual !== undefined && (visual.kind !== building.kind || visual.own !== own)) {
			this.destroyVisual(visual);
			this.buildings.delete(building.id);
			visual = undefined;
		}
		if (visual === undefined) {
			this.removeRuinsUnder(building);
			visual = {
				kind: building.kind,
				own,
				col: building.col,
				row: building.row,
				stage: -1,
				damage: 0,
				pieces: [],
				fx: undefined,
				life: undefined,
				popAtSec: undefined,
			};
			this.buildings.set(building.id, visual);
			// Чужая постройка просто показалась из тумана — «выскакивает» только своя закладка.
			animated = animated && own && !building.complete;
		}
		if (visual.stage !== stage) {
			visual.stage = stage;
			this.rebuild(visual);
			if (animated) {
				visual.popAtSec = nowSec;
				if (stage === BUILD_STAGES) this.puff(visual, 14);
			}
			this.applyDamage(visual, damageLevel(building.hp, building.maxHp), true);
			if (visual.popAtSec === undefined) this.giveLife(visual);
		} else {
			this.applyDamage(visual, damageLevel(building.hp, building.maxHp), false);
		}
	}

	/** Флаги и огни ставятся, когда постройка перестала «выскакивать»: они не масштабируются. */
	private giveLife(visual: BuildingVisual): void {
		if (visual.life !== undefined || visual.stage !== BUILD_STAGES) return;
		if (visual.pieces.isEmpty() || visual.pieces[0].item === undefined) return;
		visual.life = new BuildingLifeView(this.folder, this.flags, visual.kind, this.centerOf(visual), this.flipped, visual.own);
	}

	private rebuild(visual: BuildingVisual): void {
		destroyPieces(visual.pieces);
		dropLife(visual);
		const complete = visual.stage === BUILD_STAGES;
		const places = complete
			? buildingPlaces(visual.kind, visual.col, visual.row, this.flipped)
			: stagePlaces(visual.kind, visual.stage, this.flipped);
		visual.pieces =
			this.createPieces(places, visual, visual.own) ?? this.createFallback(visual, complete ? 0 : 0.4);
	}

	private centerOf(visual: { kind: BuildingKind; col: number; row: number }): Vector3 {
		const stats = BUILDINGS[visual.kind];
		return new Vector3((visual.col + stats.cols / 2) * S, 0, (visual.row + stats.rows / 2) * S);
	}

	/** Меши набора; undefined — хотя бы одного нет, нужен запасной вид. */
	private createPieces(
		places: ModelPlace[],
		at: { kind: BuildingKind; col: number; row: number },
		own: boolean,
	): Piece[] | undefined {
		const center = this.centerOf(at);
		const pieces: Piece[] = [];
		for (const item of places) {
			const ground = new CFrame(center.add(new Vector3(item.x, 0, item.z))).mul(CFrame.Angles(0, item.yaw, 0));
			const part = this.library.create(item.model, ground, new Vector3(item.scaleX, item.scaleY, item.scaleZ));
			if (part === undefined) {
				destroyPieces(pieces);
				return undefined;
			}
			if (!own) part.TextureID = `rbxassetid://${WORLD_TEXTURES.enemy}`;
			part.Parent = this.folder;
			pieces.push({ part, item, home: ground });
		}
		return pieces;
	}

	private createFallback(visual: BuildingVisual, transparency: number): Piece[] {
		const center = this.centerOf(visual);
		const pieces: Piece[] = [];
		for (const spec of FALLBACK[visual.kind]) {
			const color = spec.color ?? (visual.own ? PALETTE.own : PALETTE.enemy);
			const part = makePart(this.folder, spec.size, center.add(spec.offset), color);
			part.Transparency = transparency;
			pieces.push({ part, item: undefined, home: part.CFrame });
		}
		return pieces;
	}

	private destroyVisual(visual: BuildingVisual): void {
		destroyPieces(visual.pieces);
		if (visual.fx !== undefined) visual.fx.anchor.Destroy();
		visual.fx = undefined;
		dropLife(visual);
	}

	// --- Повреждения --------------------------------------------------------------------------

	private applyDamage(visual: BuildingVisual, level: number, force: boolean): void {
		if (visual.damage === level && !force) return;
		visual.damage = level;
		const burnt = level === 2;
		const texture = visual.own
			? burnt
				? WORLD_TEXTURES.ownBurnt
				: WORLD_TEXTURES.own
			: burnt
				? WORLD_TEXTURES.enemyBurnt
				: WORLD_TEXTURES.enemy;
		for (const piece of visual.pieces) {
			if (piece.part.IsA("MeshPart")) piece.part.TextureID = `rbxassetid://${texture}`;
		}
		if (level > 0 && visual.fx === undefined) visual.fx = this.createDamageFx(visual);
		const fx = visual.fx;
		if (fx === undefined) return;
		fx.smoke.Enabled = level > 0;
		fx.light.Enabled = burnt;
		for (const fire of fx.fires) fire.Enabled = burnt;
	}

	private createDamageFx(visual: BuildingVisual): DamageFx {
		const stats = BUILDINGS[visual.kind];
		const top = buildingTop(visual.kind, true, 1);
		const size = math.max(1, stats.cols * 0.75);
		const anchor = this.createAnchor(this.centerOf(visual));
		const attach = (x: number, y: number, z: number) => {
			const point = new Instance("Attachment");
			point.Position = new Vector3(x, y, z);
			point.Parent = anchor;
			return point;
		};
		const smoke = new Instance("ParticleEmitter");
		smoke.Texture = PARTICLE.smoke;
		smoke.Color = new ColorSequence(Color3.fromRGB(58, 54, 52), Color3.fromRGB(120, 116, 112));
		smoke.Transparency = fade(0.1);
		smoke.LightInfluence = 0.6;
		smoke.Size = new NumberSequence(size * 0.9, size * 2.6);
		smoke.Lifetime = new NumberRange(1.6, SPRITES.damageSmokeCycleSec);
		smoke.Rate = 9;
		smoke.Speed = new NumberRange(2.2, 3.4);
		smoke.SpreadAngle = new Vector2(14, 14);
		smoke.Rotation = new NumberRange(0, 360);
		smoke.RotSpeed = new NumberRange(-25, 25);
		smoke.Acceleration = SMOKE_WIND;
		smoke.Parent = attach(0, top * 0.75, 0);

		const fires: ParticleEmitter[] = [];
		const side = this.flipped ? -1 : 1;
		for (const spot of SPRITES.damageFireSpots) {
			const fire = new Instance("ParticleEmitter");
			fire.Texture = PARTICLE.fire;
			fire.Color = new ColorSequence(Color3.fromRGB(255, 205, 80), Color3.fromRGB(235, 70, 18));
			// Днём на яркой траве чисто светящееся пламя почти не видно — нужна плотность.
			fire.LightEmission = 0.5;
			fire.Brightness = 2.6;
			fire.LightInfluence = 0;
			fire.Transparency = fade(0);
			fire.Size = new NumberSequence(size * 1.4, 0.3);
			fire.Lifetime = new NumberRange(0.45, 0.8);
			fire.Rate = 26;
			fire.Speed = new NumberRange(3.5, 5.5);
			fire.SpreadAngle = new Vector2(10, 10);
			fire.Rotation = new NumberRange(0, 360);
			const x = (spot.x - 0.5) * stats.cols * S * side;
			// Очаги — со стороны зрителя, иначе пламя пряталось бы за стенами.
			fire.Parent = attach(x, top * 0.5, stats.rows * S * 0.32 * side);
			fires.push(fire);
		}
		const light = new Instance("PointLight");
		light.Color = Color3.fromRGB(255, 120, 50);
		light.Range = 5 + stats.cols * 2;
		light.Brightness = 0.5;
		light.Parent = attach(0, top * 0.6, stats.rows * S * 0.4 * side);
		return { anchor, smoke, fires, light };
	}

	private createAnchor(position: Vector3): Part {
		const anchor = makePart(this.folder, new Vector3(0.2, 0.2, 0.2), position, DUST_COLOR);
		anchor.Name = "Fx";
		anchor.Transparency = 1;
		return anchor;
	}

	/** Клуб пыли у земли по контуру постройки. */
	private puff(at: { kind: BuildingKind; col: number; row: number }, count: number): void {
		const stats = BUILDINGS[at.kind];
		const anchor = this.createAnchor(this.centerOf(at).add(new Vector3(0, 0.8, 0)));
		anchor.Size = new Vector3(stats.cols * S, 1, stats.rows * S);
		const dust = new Instance("ParticleEmitter");
		dust.Texture = PARTICLE.smoke;
		dust.Color = new ColorSequence(DUST_COLOR);
		dust.Transparency = fade(0.1);
		dust.Size = new NumberSequence(1.6, 4.2);
		dust.Lifetime = new NumberRange(0.6, 1.2);
		dust.Speed = new NumberRange(1.5, 4);
		dust.SpreadAngle = new Vector2(70, 70);
		dust.Rotation = new NumberRange(0, 360);
		dust.Drag = 2;
		dust.Enabled = false;
		dust.Parent = anchor;
		dust.Emit(count + stats.cols * stats.rows * 4);
		task.delay(1.5, () => anchor.Destroy());
	}

	// --- Обрушение и руины --------------------------------------------------------------------

	private collapse(id: number, nowSec: number): void {
		const visual = this.buildings.get(id);
		if (visual === undefined) return;
		this.buildings.delete(id);
		if (visual.fx !== undefined) visual.fx.anchor.Destroy();
		dropLife(visual);
		const stats = BUILDINGS[visual.kind];
		const area = { col: visual.col, row: visual.row, cols: stats.cols, rows: stats.rows, startSec: nowSec };
		const top = buildingTop(visual.kind, true, 1);
		settle(visual.pieces);
		this.sinking.push({ ...area, pieces: visual.pieces, top, ruin: false });
		this.puff(visual, 12);
		// От незаконченной стройки остаётся только пыль.
		if (visual.stage !== BUILD_STAGES) return;
		const places = ruinPlaces(visual.kind, this.flipped);
		const ruins = this.createPieces(places, visual, visual.own);
		if (ruins === undefined || ruins.size() === 0) return;
		settle(ruins);
		this.sinking.push({ ...area, pieces: ruins, top: placesTop(places), ruin: true });
		this.dropExtraRuins();
	}

	/** Самые старые руины уступают место новым. */
	private dropExtraRuins(): void {
		let count = 0;
		for (let i = this.sinking.size() - 1; i >= 0; i--) {
			const item = this.sinking[i];
			if (!item.ruin) continue;
			count++;
			if (count <= RUIN.maxCount) continue;
			destroyPieces(item.pieces);
			this.sinking.remove(i);
		}
	}

	private removeRuinsUnder(area: { col: number; row: number; cols: number; rows: number }): void {
		for (let i = this.sinking.size() - 1; i >= 0; i--) {
			const item = this.sinking[i];
			const apart =
				item.col >= area.col + area.cols ||
				area.col >= item.col + item.cols ||
				item.row >= area.row + area.rows ||
				area.row >= item.row + item.rows;
			if (apart) continue;
			destroyPieces(item.pieces);
			this.sinking.remove(i);
		}
	}

	private animate(nowSec: number): void {
		for (const [, visual] of this.buildings) {
			if (visual.popAtSec === undefined) continue;
			const scale = popScale(nowSec - visual.popAtSec);
			for (const piece of visual.pieces) this.scalePiece(piece, scale);
			if (scale !== 1) continue;
			visual.popAtSec = undefined;
			this.giveLife(visual);
		}
		for (let i = this.sinking.size() - 1; i >= 0; i--) {
			const item = this.sinking[i];
			const age = nowSec - item.startSec;
			const share = item.ruin ? ruinShare(age) : collapseShare(age);
			if (share >= 1) {
				destroyPieces(item.pieces);
				this.sinking.remove(i);
				continue;
			}
			if (share === 0) continue;
			const shake = item.ruin ? 0 : (math.random() * 2 - 1) * SHAKE;
			const offset = new Vector3(shake, -share * item.top, 0);
			for (const piece of item.pieces) piece.part.CFrame = piece.home.add(offset);
		}
	}

	private scalePiece(piece: Piece, scale: number): void {
		const item = piece.item;
		if (item === undefined || !piece.part.IsA("MeshPart")) return;
		this.library.place(
			piece.part,
			item.model,
			piece.home,
			new Vector3(item.scaleX, item.scaleY, item.scaleZ).mul(scale),
		);
	}
}

/** Перед обрушением «дом» детали — её нынешнее место: у меша это центр, а не точка на земле. */
function settle(pieces: Piece[]): void {
	for (const piece of pieces) piece.home = piece.part.CFrame;
}

function dropLife(visual: BuildingVisual): void {
	visual.life?.destroy();
	visual.life = undefined;
}

function destroyPieces(pieces: Piece[]): void {
	for (const piece of pieces) piece.part.Destroy();
	pieces.clear();
}

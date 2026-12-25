// Юниты (спека `roblox-grafika.md` §4): закреплённые меши без Humanoid и физики, позы — из таблицы.
// Все детали двигаются одним BulkMoveTo за кадр, фигурки берутся из пула по типу.
// Правила движения — shared/unitMotion.ts; пока меши не загрузились — фигурки из примитивов.

import type { UnitType } from "game/types";
import { pxToStuds } from "../shared/cameraMath";
import { interpolationAlpha, type ClientStore, type ClientUnit } from "../shared/clientState";
import { animPhase, buildSiteOf, isMoving, unitAnimOf, type UnitAnim } from "../shared/fxModel";
import { UNIT_MESHES, UNIT_TEXTURES } from "../shared/models";
import { OUTCOME_CODE } from "../shared/protocol";
import {
	bankOf,
	blendShare,
	clipOf,
	clipPhase,
	deathAt,
	framesAt,
	inView,
	MOTION,
	turnStep,
	UNIT_LOOK,
	unitHeight,
	type FramePair,
} from "../shared/unitMotion";
import { UNIT_RIGS } from "../shared/unitPoses";
import type { ShotKind } from "./fx";
import { PALETTE } from "./parts";
import type { RigClip, UnitLibrary } from "./unitLibrary";
import { buildPrimitive, primitivePose } from "./unitPrimitives";

const Workspace = game.GetService("Workspace");

const PARKED = new CFrame(0, -500, 0);
/** Снаряд в полёте крупнее, чем в руках: иначе с высоты камеры его не видно. */
const SHOT_SCALE = { arrow: 1.3, stone: 1.8 } as const;
/** Сдвиг меньше этого (пиксели мира) не меняет направление взгляда юнита. */
const TURN_THRESHOLD_PX = 0.5;
/** Время между кадрами больше этого — скачок: повороты и наклоны не догоняются. */
const MAX_FRAME_SEC = 0.1;
/** Сглаживание крена всадника, доля за секунду. */
const BANK_PER_SEC = 8;

/** Высота, на которой луч курсора «попадает в юнита»: примерно середина фигурки. */
export const UNIT_PICK_HEIGHT = 1.4;

interface UnitVisual {
	unitType: UnitType;
	/** Собран из мешей; иначе — из примитивов. */
	rig: boolean;
	parts: BasePart[];
	/** Места деталей примитивной фигурки; у мешей — пусто. */
	offsets: CFrame[];
	teamParts: Part[];
	/** Для какой стороны сейчас покрашена фигурка: true — «свой». */
	own: boolean | undefined;
	/** Показанная поза и та, с которой начался переход к нынешнему движению. */
	shown: CFrame[];
	before: CFrame[];
	anim: UnitAnim | undefined;
	changedSec: number;
	yaw: number;
	targetYaw: number;
	bank: number;
	/** Стройка, у которой работает строитель, уже найдена. */
	siteFound: boolean;
	/** Только что появился: поворачиваться и переходить не из чего. */
	fresh: boolean;
	/** Точка на земле и поворот в прошлом кадре — отсюда юнит падает при гибели. */
	ground: Vector3;
}

interface DyingVisual {
	visual: UnitVisual;
	startSec: number;
}

export class EntityView {
	private folder: Folder;
	private units = new Map<number, UnitVisual>();
	private pool = new Map<UnitType, UnitVisual[]>();
	/** Переиспользуемые списки для BulkMoveTo. */
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];
	private releaseIds: number[] = [];
	private dying: DyingVisual[] = [];
	private deadIds = new Set<number>();
	private pair: FramePair = { from: 0, to: 0, share: 0 };
	private frame = 0;
	private prevSec: number | undefined;
	private flipped = false;
	private shadows = true;
	/** Камера этого кадра — для отсева юнитов за краем экрана. */
	private eye = CFrame.identity;
	private tanX = 1;
	private tanY = 1;

	constructor(
		parent: Instance,
		private library: UnitLibrary,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Units";
		this.folder.Parent = parent;
	}

	/** Меши юнитов загружены (или не загрузятся): фигурки больше не подменяются. */
	isLoaded(): boolean {
		return this.library.ready;
	}

	/** Меш снаряда: стрела с оперением стороны или камень катапульты. */
	createShotMesh(kind: ShotKind): MeshPart | undefined {
		if (kind === "stone") return this.library.createMesh("siegeStone", UNIT_LOOK.siege.scale * SHOT_SCALE.stone);
		const arrow = this.library.createMesh("arrow", UNIT_LOOK.archer.scale * SHOT_SCALE.arrow);
		if (arrow !== undefined && kind === "enemyArrow") arrow.TextureID = `rbxassetid://${UNIT_TEXTURES.enemy}`;
		return arrow;
	}

	/** Карта повёрнута для второго игрока: наклон фигурок от камеры — в другую сторону. */
	setFlipped(flipped: boolean): void {
		this.flipped = flipped;
	}

	/** Тени юнитов: на телефоне выключены. */
	setShadows(enabled: boolean): void {
		if (this.shadows === enabled) return;
		this.shadows = enabled;
		for (const [, visual] of this.units) this.applyShadows(visual);
		for (const item of this.dying) this.applyShadows(item.visual);
		for (const [, free] of this.pool) for (const visual of free) this.applyShadows(visual);
	}

	/** Убрать всё (новый матч): фигурки уходят в пул. */
	clear(): void {
		for (const [, visual] of this.units) this.release(visual);
		this.units.clear();
		for (const item of this.dying) this.release(item.visual);
		this.dying.clear();
		this.prevSec = undefined;
	}

	private applyShadows(visual: UnitVisual): void {
		if (!visual.rig) return;
		const meshes = UNIT_RIGS[visual.unitType].parts;
		for (let i = 0; i < visual.parts.size(); i++) visual.parts[i].CastShadow = this.shadows && UNIT_MESHES[meshes[i]].shadow;
	}

	private acquire(unitType: UnitType): UnitVisual {
		const rig = this.library.has(unitType);
		const free = this.pool.get(unitType);
		while (free !== undefined) {
			const pooled = free.pop();
			if (pooled === undefined) break;
			if (pooled.rig === rig) {
				pooled.fresh = true;
				pooled.anim = undefined;
				pooled.bank = 0;
				pooled.yaw = 0;
				pooled.targetYaw = 0;
				pooled.siteFound = false;
				return pooled;
			}
			// Меши догрузились — фигурка из примитивов больше не нужна.
			for (const part of pooled.parts) part.Destroy();
		}

		const primitive = rig ? undefined : buildPrimitive(this.folder, unitType);
		const parts: BasePart[] = primitive !== undefined ? primitive.parts : this.library.create(this.folder, unitType);
		const visual: UnitVisual = {
			unitType,
			rig,
			parts,
			offsets: primitive !== undefined ? primitive.offsets : [],
			teamParts: primitive !== undefined ? primitive.teamParts : [],
			own: undefined,
			shown: parts.map(() => CFrame.identity),
			before: parts.map(() => CFrame.identity),
			anim: undefined,
			changedSec: 0,
			yaw: 0,
			targetYaw: 0,
			bank: 0,
			siteFound: false,
			fresh: true,
			ground: Vector3.zero,
		};
		this.applyShadows(visual);
		return visual;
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

	private paint(visual: UnitVisual, own: boolean): void {
		if (visual.own === own) return;
		visual.own = own;
		if (visual.rig) {
			const texture = `rbxassetid://${own ? UNIT_TEXTURES.own : UNIT_TEXTURES.enemy}`;
			for (const part of visual.parts) (part as MeshPart).TextureID = texture;
		} else {
			for (const part of visual.teamParts) part.Color = own ? PALETTE.own : PALETTE.enemy;
		}
	}

	/** Начать переход к новому движению от того, что сейчас на экране. */
	private startBlend(visual: UnitVisual, anim: UnitAnim | undefined, nowSec: number): void {
		visual.anim = anim;
		// У только что появившегося прежней позы нет — переход считается законченным.
		visual.changedSec = visual.fresh ? -math.huge : nowSec;
		for (let i = 0; i < visual.shown.size(); i++) visual.before[i] = visual.shown[i];
	}

	/** Записать детали в список перемещения: поза клипа с переходом от прежнего движения. */
	private pushRig(visual: UnitVisual, clip: RigClip, phase: number, root: CFrame, nowSec: number): void {
		const pair = this.pair;
		framesAt(clip.source, phase, pair);
		const from = clip.frames[pair.from];
		const to = clip.frames[pair.to];
		const age = nowSec - visual.changedSec;
		const share = age < MOTION.blendSec ? blendShare(age) : 1;
		for (let i = 0; i < visual.parts.size(); i++) {
			let place = from[i].Lerp(to[i], pair.share);
			if (share < 1) place = visual.before[i].Lerp(place, share);
			visual.shown[i] = place;
			this.moveParts.push(visual.parts[i]);
			this.moveFrames.push(root.mul(place));
		}
	}

	private pushPrimitive(visual: UnitVisual, posed: CFrame): void {
		for (let i = 0; i < visual.parts.size(); i++) {
			this.moveParts.push(visual.parts[i]);
			this.moveFrames.push(posed.mul(visual.offsets[i]));
		}
	}

	/** Основание фигурки: точка на земле, наклон от камеры (доля `tilt`), поворот и крен. */
	private rootOf(visual: UnitVisual, ground: Vector3, tilt: number): CFrame {
		const lean = visual.rig ? UNIT_LOOK[visual.unitType].tilt * tilt * (this.flipped ? 1 : -1) : 0;
		return new CFrame(ground).mul(CFrame.Angles(lean, 0, 0)).mul(CFrame.Angles(0, visual.yaw, visual.bank));
	}

	/** Куда смотреть: в бою — на цель, на стройке — на постройку, в пути — по движению. */
	private aimYaw(store: ClientStore, unit: ClientUnit, anim: UnitAnim, visual: UnitVisual): void {
		let dx = 0;
		let dy = 0;
		if (anim === "attack") {
			dx = unit.aimX - unit.x;
			dy = unit.aimY - unit.y;
		} else if (anim === "build") {
			// Перебор построек — пока стройка не найдена: с места она не сдвинется, но строка о ней
			// может прийти позже флага работы.
			if (visual.anim === "build" && visual.siteFound) return;
			const site = buildSiteOf(store, unit);
			visual.siteFound = site !== undefined;
			if (site === undefined) return;
			dx = site.x - unit.x;
			dy = site.y - unit.y;
		} else if (isMoving(unit)) {
			dx = unit.x - unit.fromX;
			dy = unit.y - unit.fromY;
		}
		// «Вперёд» у фигурки — −Z; y логики растёт в сторону +Z.
		if (math.abs(dx) > TURN_THRESHOLD_PX || math.abs(dy) > TURN_THRESHOLD_PX) visual.targetYaw = math.atan2(-dx, -dy);
	}

	private readCamera(): void {
		const camera = Workspace.CurrentCamera;
		if (camera === undefined) return;
		const size = camera.ViewportSize;
		this.eye = camera.CFrame;
		this.tanY = math.tan(math.rad(camera.FieldOfView) / 2);
		this.tanX = size.Y > 0 ? (this.tanY * size.X) / size.Y : this.tanY;
	}

	sync(store: ClientStore, nowSec: number): void {
		this.moveParts.clear();
		this.moveFrames.clear();
		this.frame++;
		const dt = math.clamp(nowSec - (this.prevSec ?? nowSec), 0, MAX_FRAME_SEC);
		this.prevSec = nowSec;
		this.readCamera();
		const playing = store.outcome === OUTCOME_CODE.playing;

		for (const [id, unit] of store.units) this.syncUnit(store, id, unit, playing, nowSec, dt);
		this.collectGone(store, nowSec);
		this.syncDying(nowSec);

		if (this.moveParts.size() > 0) {
			Workspace.BulkMoveTo(this.moveParts, this.moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
		}
	}

	private syncUnit(store: ClientStore, id: number, unit: ClientUnit, playing: boolean, nowSec: number, dt: number): void {
		let visual = this.units.get(id);
		let facing = 0;
		if (visual !== undefined && !visual.rig && this.library.has(unit.type)) {
			// Меши догрузились посреди партии: фигурка из примитивов меняется на настоящую.
			for (const part of visual.parts) part.Destroy();
			facing = visual.targetYaw;
			visual = undefined;
		}
		if (visual === undefined) {
			visual = this.acquire(unit.type);
			visual.targetYaw = facing;
			this.units.set(id, visual);
		}
		this.paint(visual, unit.owner === store.owner);

		const anim = unitAnimOf(unit, playing);
		this.aimYaw(store, unit, anim, visual);
		if (visual.anim !== anim) this.startBlend(visual, anim, nowSec);
		const turn = visual.fresh ? visual.targetYaw - visual.yaw : turnStep(visual.yaw, visual.targetYaw, dt);
		visual.yaw += turn;
		const bank = visual.fresh || dt <= 0 ? 0 : bankOf(unit.type, turn / dt);
		visual.bank += (bank - visual.bank) * math.min(1, dt * BANK_PER_SEC);

		const alpha = interpolationAlpha(unit, nowSec);
		const ground = new Vector3(
			pxToStuds(unit.fromX + (unit.x - unit.fromX) * alpha),
			0,
			pxToStuds(unit.fromY + (unit.y - unit.fromY) * alpha),
		);
		visual.ground = ground;

		const seen = this.eye.PointToObjectSpace(ground);
		const visible = inView(seen.X, seen.Y, -seen.Z, this.tanX, this.tanY);
		if (!visible && !visual.fresh && (this.frame + id) % MOTION.hiddenEvery !== 0) return;
		visual.fresh = false;

		const root = this.rootOf(visual, ground, 1);
		const clip = visual.rig ? this.library.clip(unit.type, clipOf(unit.type, anim, nowSec, id)) : undefined;
		if (clip !== undefined) {
			this.pushRig(visual, clip, clipPhase(unit.type, anim, nowSec, id), root, nowSec);
		} else if (!visual.rig) {
			this.pushPrimitive(visual, root.mul(primitivePose(unit.type, anim, animPhase(anim, nowSec, id))));
		}
	}

	/** Погибшие на глазах падают; ушедшие в туман исчезают сразу. */
	private collectGone(store: ClientStore, nowSec: number): void {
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
			if (deadIds.has(id) && this.dying.size() < MOTION.maxDying) {
				this.startBlend(visual, undefined, nowSec);
				this.dying.push({ visual, startSec: nowSec });
			} else {
				this.release(visual);
			}
		}
	}

	private syncDying(nowSec: number): void {
		for (let i = this.dying.size() - 1; i >= 0; i--) {
			const { visual, startSec } = this.dying[i];
			const moment = deathAt(nowSec - startSec);
			if (moment.over) {
				this.release(visual);
				this.dying.unorderedRemove(i);
				continue;
			}
			const ground = visual.ground.sub(new Vector3(0, moment.sink * unitHeight(visual.unitType) * 0.6, 0));
			// Упавший лежит на земле ровно: наклон от камеры уходит вместе с падением.
			const root = this.rootOf(visual, ground, 1 - moment.fall);
			const clip = visual.rig ? this.library.clip(visual.unitType, "death") : undefined;
			if (clip !== undefined) {
				this.pushRig(visual, clip, moment.fall, root, nowSec);
			} else {
				this.pushPrimitive(visual, root.mul(CFrame.Angles(0, 0, (moment.fall * math.pi) / 2)));
			}
		}
	}
}

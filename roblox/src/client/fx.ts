// Снаряды и частицы (спека `roblox-port.md` §6.1, вид — `roblox-grafika.md` §4.2): клиентские эффекты
// по событиям из shared/fxModel.ts. Твёрдое — закреплённые детали из пулов, мягкое — вспышки частиц
// (client/bursts.ts); при переполнении новые эффекты просто не появляются.

import { FX } from "game/constants";
import { AMBIENT } from "../shared/ambientModel";
import { pxToStuds } from "../shared/cameraMath";
import type { ClientStore } from "../shared/clientState";
import { buildingTop } from "../shared/buildingModel";
import { arcLift, chunkScale, collectFxEvents, FX_LOOK, soundOfFx, type FxEvent } from "../shared/fxModel";
import type { SoundId } from "../shared/sounds";
import { Burst, fade, PARTICLE } from "./bursts";
import { makePart } from "./parts";

const Workspace = game.GetService("Workspace");

const PARKED = new CFrame(0, -700, 0);

const COLORS = {
	arrow: Color3.fromRGB(91, 58, 30),
	arrowTrail: Color3.fromRGB(255, 250, 232),
	stone: Color3.fromRGB(138, 135, 128),
	spark: Color3.fromRGB(255, 226, 150),
	sparkCold: Color3.fromRGB(255, 150, 60),
	dust: Color3.fromRGB(206, 186, 150),
	earth: Color3.fromRGB(138, 100, 62),
	debris: Color3.fromRGB(128, 136, 148),
	chip: Color3.fromRGB(214, 160, 100),
	smokeDark: Color3.fromRGB(96, 92, 88),
	smokeLight: Color3.fromRGB(168, 162, 154),
} as const;

/** Размеры в стадах: эффекты крупнее «честного» масштаба, как и юниты (спека §6.1). */
const SIZE = {
	arrow: new Vector3(0.14, 0.14, 1.6),
	stone: new Vector3(0.9, 0.9, 0.9),
	earth: 0.55,
	debris: 0.6,
	chip: 0.3,
} as const;

/** Меш стрелы вытянут вверх, а лететь должен остриём вперёд. */
const ARROW_TURN = CFrame.Angles(-math.pi / 2, 0, 0);
/** Оборотов камня в секунду. */
const STONE_SPIN = 1.6;
const TRAIL_SEC = { arrow: 0.12, stone: 0.3 } as const;
/** Комья летят выше, чем в стороны. */
const CHUNK_SPIN = 12;
/** Обломки постройки разлетаются по её площади. */
const RUIN_SPREAD = 2.5;
/** Клеток постройки на одно облако дыма. */
const TILES_PER_SMOKE = 2;

const ARROW_FROM = pxToStuds(FX.arrowFromPx);
const ARROW_TO = pxToStuds(FX.arrowToPx);
const STONE_FROM = pxToStuds(FX.stoneFromPx);
/** Стрела вылетает от лука в вытянутой руке, а не из груди лучника. */
const BOW_REACH = 1.3;
/** Лучники стоят на площадке под крышей башни. */
const TOWER_TOP = buildingTop("tower", true, 1) * 0.75;
const GRAVITY = pxToStuds(FX.gravityPx);

interface Projectile {
	part: BasePart;
	trail: Trail;
	/** Поворот детали относительно направления полёта. */
	turn: CFrame;
	kind: ShotKind;
	from: Vector3;
	to: Vector3;
	arc: number;
	durationSec: number;
	ageSec: number;
}

interface Particle {
	part: Part;
	position: Vector3;
	velocity: Vector3;
	size: number;
	/** Скорость кувырка, радиан в секунду. */
	spin: Vector3;
	/** Упал: лежит, как лёг, и только уменьшается. */
	landed: boolean;
	lifeSec: number;
	ageSec: number;
}

/** Стрелы сторон различаются оперением, поэтому запас у каждой свой. */
export type ShotKind = "ownArrow" | "enemyArrow" | "stone";

/** Снаряд, готовый к новому выстрелу. */
interface Shot {
	part: BasePart;
	trail: Trail;
	turn: CFrame;
}

function spread(amount: number): number {
	return (math.random() * 2 - 1) * amount;
}

/** Меш юнита для снаряда; undefined — ещё не загрузился. */
export type ShotMeshSource = (kind: ShotKind) => BasePart | undefined;

export class FxView {
	private folder: Folder;
	private freeShots: Record<ShotKind, Shot[]> = { ownArrow: [], enemyArrow: [], stone: [] };
	private freeParticles: Part[] = [];
	private projectiles: Projectile[] = [];
	private particles: Particle[] = [];
	private events: FxEvent[] = [];
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];
	private prevSec: number | undefined;
	private reduced = false;
	private dust: Burst;
	private ring: Burst;
	private sparks: Burst;
	private flash: Burst;
	private smoke: Burst;

	constructor(
		parent: Instance,
		private onSound: (id: SoundId, nowSec: number) => void,
		private meshOf: ShotMeshSource,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Fx";
		this.folder.Parent = parent;
		const anchor = makePart(this.folder, Vector3.one, new Vector3(0, -20, 0), COLORS.dust);
		anchor.Transparency = 1;
		this.dust = new Burst(anchor, setupDust);
		this.ring = new Burst(anchor, setupRing);
		this.sparks = new Burst(anchor, setupSparks);
		this.flash = new Burst(anchor, setupFlash);
		this.smoke = new Burst(anchor, setupSmoke);
	}

	/** Слабое устройство: мягких частиц меньше. */
	setReduced(reduced: boolean): void {
		this.reduced = reduced;
	}

	/** Убрать всё (новый матч). */
	clear(): void {
		for (const item of this.projectiles) this.freeProjectile(item);
		this.projectiles.clear();
		for (const item of this.particles) this.freeParticle(item.part);
		this.particles.clear();
		for (const burst of [this.dust, this.ring, this.sparks, this.flash, this.smoke]) burst.clear();
		this.prevSec = undefined;
	}

	update(store: ClientStore, nowSec: number, dt: number): void {
		const events = this.events;
		events.clear();
		collectFxEvents(store, this.prevSec ?? nowSec, nowSec, events);
		this.prevSec = nowSec;
		for (const event of events) {
			this.spawn(event);
			const sound = soundOfFx(event.kind);
			if (sound !== undefined) this.onSound(sound, nowSec);
		}

		this.moveParts.clear();
		this.moveFrames.clear();
		this.moveProjectiles(dt);
		this.moveParticles(dt);
		if (this.moveParts.isEmpty()) return;
		Workspace.BulkMoveTo(this.moveParts, this.moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
	}

	private moveProjectiles(dt: number): void {
		for (let i = this.projectiles.size() - 1; i >= 0; i--) {
			const item = this.projectiles[i];
			item.ageSec += dt;
			if (item.ageSec >= item.durationSec) {
				if (item.kind === "stone") this.impact(item.to);
				else this.dust.emit(item.to, FX_LOOK.arrowDust, this.reduced);
				this.freeProjectile(item);
				this.projectiles.unorderedRemove(i);
				continue;
			}
			this.moveParts.push(item.part);
			this.moveFrames.push(flightFrame(item));
		}
	}

	private moveParticles(dt: number): void {
		for (let i = this.particles.size() - 1; i >= 0; i--) {
			const item = this.particles[i];
			item.ageSec += dt;
			if (item.ageSec >= item.lifeSec) {
				this.freeParticle(item.part);
				this.particles.unorderedRemove(i);
				continue;
			}
			const size = item.size * chunkScale(item.ageSec / item.lifeSec);
			if (size < item.size) item.part.Size = Vector3.one.mul(math.max(0.05, size));
			if (!item.landed) {
				item.velocity = item.velocity.add(new Vector3(0, -GRAVITY * dt, 0));
				item.position = item.position.add(item.velocity.mul(dt));
				item.landed = item.position.Y < size / 2;
			}
			if (item.landed) {
				item.position = new Vector3(item.position.X, size / 2, item.position.Z);
				this.moveParts.push(item.part);
				this.moveFrames.push(item.part.CFrame.Rotation.add(item.position));
				continue;
			}
			const turn = item.spin.mul(item.ageSec);
			this.moveParts.push(item.part);
			this.moveFrames.push(new CFrame(item.position).mul(CFrame.Angles(turn.X, turn.Y, turn.Z)));
		}
	}

	private spawn(event: FxEvent): void {
		const x = pxToStuds(event.x);
		const z = pxToStuds(event.y);
		const arrow = event.own ? "ownArrow" : "enemyArrow";
		if (event.kind === "arrow") {
			const dx = pxToStuds(event.toX) - x;
			const dz = pxToStuds(event.toY) - z;
			const reach = BOW_REACH / math.max(BOW_REACH, math.sqrt(dx * dx + dz * dz));
			const from = new Vector3(x + dx * reach, ARROW_FROM, z + dz * reach);
			this.shoot(arrow, from, event, ARROW_TO, FX.arrowFlightSec, pxToStuds(FX.arrowArcPx));
		} else if (event.kind === "tower") {
			const from = new Vector3(x, TOWER_TOP, z);
			this.shoot(arrow, from, event, ARROW_TO, FX.arrowFlightSec, pxToStuds(FX.arrowArcPx));
		} else if (event.kind === "stone") {
			this.shoot("stone", new Vector3(x, STONE_FROM, z), event, 0.3, FX.stoneFlightSec, pxToStuds(FX.stoneArcPx));
		} else if (event.kind === "melee") {
			const at = new Vector3(x, 1.6, z);
			this.flash.emit(at, 1, this.reduced);
			this.sparks.emit(at, FX_LOOK.meleeSparks, this.reduced);
		} else if (event.kind === "hammer") {
			const at = new Vector3(x, 1, z);
			this.sparks.emit(at, FX_LOOK.hammerSparks, this.reduced);
			this.scatter(at, 0, FX_LOOK.hammerChips, COLORS.chip, SIZE.chip, pxToStuds(FX.sparkSpeedPx));
		} else if (event.kind === "hoof") {
			this.dust.emit(new Vector3(x, 0.3, z), FX_LOOK.hoofDust, this.reduced);
		} else if (event.kind === "collapse") {
			const center = new Vector3(x, 1, z);
			const debris = FX.collapseDebrisPerTile * event.tiles;
			this.scatter(center, RUIN_SPREAD, debris, COLORS.debris, SIZE.debris, pxToStuds(FX.debrisSpeedPx));
			for (let tiles = 0; tiles < event.tiles; tiles += TILES_PER_SMOKE) {
				const at = center.add(new Vector3(spread(RUIN_SPREAD), math.random(), spread(RUIN_SPREAD)));
				this.smoke.emit(at, FX_LOOK.collapseSmokePerTile * TILES_PER_SMOKE, this.reduced);
			}
		}
	}

	/** Удар камня: вспышка, кольцо пыли и комья земли. */
	private impact(at: Vector3): void {
		this.flash.emit(at.add(new Vector3(0, 0.6, 0)), 1, this.reduced);
		this.ring.emit(at, FX_LOOK.impactDust, this.reduced);
		this.scatter(at, 0.4, FX_LOOK.impactChunks, COLORS.earth, SIZE.earth, pxToStuds(FX.debrisSpeedPx));
	}

	/** Твёрдые куски разлетаются вверх и в стороны. */
	private scatter(center: Vector3, area: number, count: number, color: Color3, size: number, speed: number): void {
		for (let i = 0; i < count; i++) {
			if (this.particles.size() >= FX.maxParticles) return;
			const part = this.freeParticles.pop() ?? makePart(this.folder, Vector3.one, PARKED.Position, color);
			const own = size * (0.6 + math.random() * 0.8);
			part.Size = Vector3.one.mul(own);
			part.Color = color;
			this.particles.push({
				part,
				position: center.add(new Vector3(spread(area), 0, spread(area))),
				velocity: new Vector3(spread(speed * 0.5), (0.4 + math.random() * 0.6) * speed, spread(speed * 0.5)),
				size: own,
				spin: new Vector3(spread(CHUNK_SPIN), spread(CHUNK_SPIN), spread(CHUNK_SPIN)),
				landed: false,
				lifeSec: FX.debrisLifeSec * (0.9 + math.random() * 0.5),
				ageSec: 0,
			});
		}
	}

	private shoot(kind: ShotKind, from: Vector3, event: FxEvent, toHeight: number, durationSec: number, arc: number): void {
		if (this.projectiles.size() >= FX.maxProjectiles) return;
		const shot = this.freeShots[kind].pop() ?? this.createShot(kind);
		const to = new Vector3(pxToStuds(event.toX), toHeight, pxToStuds(event.toY));
		const item: Projectile = { ...shot, kind, from, to, arc, durationSec, ageSec: 0 };
		// След включается уже на месте вылета: иначе он тянулся бы из-под карты.
		item.part.CFrame = flightFrame(item);
		item.trail.Clear();
		item.trail.Enabled = true;
		this.projectiles.push(item);
	}

	private createShot(kind: ShotKind): Shot {
		const stone = kind === "stone";
		const mesh = this.meshOf(kind);
		const part =
			mesh ??
			(stone
				? makePart(this.folder, SIZE.stone, PARKED.Position, COLORS.stone, Enum.PartType.Ball)
				: makePart(this.folder, SIZE.arrow, PARKED.Position, COLORS.arrow));
		part.CFrame = PARKED;
		part.Parent = this.folder;
		const half = stone ? 0.35 : 0.08;
		const ends = [half, -half].map((shift) => {
			const at = new Instance("Attachment");
			at.Position = new Vector3(shift, 0, 0);
			at.Parent = part;
			return at;
		});
		const trail = new Instance("Trail");
		trail.Attachment0 = ends[0];
		trail.Attachment1 = ends[1];
		trail.Enabled = false;
		trail.FaceCamera = true;
		trail.Lifetime = stone ? TRAIL_SEC.stone : TRAIL_SEC.arrow;
		trail.Color = new ColorSequence(stone ? COLORS.dust : COLORS.arrowTrail);
		trail.Transparency = new NumberSequence(stone ? 0.35 : 0.3, 1);
		trail.Parent = part;
		return { part, trail, turn: mesh !== undefined && !stone ? ARROW_TURN : CFrame.identity };
	}

	private freeProjectile(item: Projectile): void {
		item.trail.Enabled = false;
		item.trail.Clear();
		item.part.CFrame = PARKED;
		this.freeShots[item.kind].push({ part: item.part, trail: item.trail, turn: item.turn });
	}

	private freeParticle(part: Part): void {
		part.CFrame = PARKED;
		this.freeParticles.push(part);
	}
}

/** Где снаряд сейчас: стрела смотрит по полёту, камень кувыркается. */
function flightFrame(item: Projectile): CFrame {
	const t = item.ageSec / item.durationSec;
	const position = item.from.Lerp(item.to, t).add(new Vector3(0, arcLift(t, item.arc), 0));
	if (item.kind === "stone") {
		const angle = item.ageSec * STONE_SPIN * math.pi * 2;
		return new CFrame(position).mul(CFrame.Angles(angle, angle * 0.4, 0));
	}
	// Смотрим вдоль дуги; в самом конце — по последнему отрезку, а не в собственную точку.
	const back = math.min(t, 0.95);
	const start = item.from.Lerp(item.to, back).add(new Vector3(0, arcLift(back, item.arc), 0));
	const ahead = item.from.Lerp(item.to, back + 0.05).add(new Vector3(0, arcLift(back + 0.05, item.arc), 0));
	const along = ahead.sub(start);
	if (along.Magnitude < 0.001) return new CFrame(position).mul(item.turn);
	return CFrame.lookAt(position, position.add(along)).mul(item.turn);
}

// --- Вид вспышек ------------------------------------------------------------------------------

function setupDust(emitter: ParticleEmitter): void {
	emitter.Texture = PARTICLE.smoke;
	emitter.Color = new ColorSequence(COLORS.dust);
	emitter.Transparency = fade(0.25);
	emitter.LightInfluence = 0.6;
	emitter.Size = new NumberSequence(0.7, 1.8);
	emitter.Lifetime = new NumberRange(0.4, 0.7);
	emitter.Speed = new NumberRange(0.8, 2);
	emitter.SpreadAngle = new Vector2(70, 70);
}

/** Плоское кольцо: частицы быстро расходятся вдоль земли и вязнут. */
function setupRing(emitter: ParticleEmitter): void {
	emitter.Texture = PARTICLE.smoke;
	emitter.Color = new ColorSequence(COLORS.dust);
	emitter.Transparency = fade(0.05);
	emitter.LightInfluence = 0.6;
	emitter.Size = new NumberSequence(1.4, 3);
	emitter.Lifetime = new NumberRange(0.6, 0.95);
	emitter.Speed = new NumberRange(9, 13);
	emitter.Drag = 5;
	emitter.EmissionDirection = Enum.NormalId.Front;
	emitter.SpreadAngle = new Vector2(0, 180);
	emitter.Acceleration = new Vector3(0, 1.5, 0);
}

function setupSparks(emitter: ParticleEmitter): void {
	emitter.Texture = PARTICLE.spark;
	emitter.Color = new ColorSequence(COLORS.spark, COLORS.sparkCold);
	emitter.LightEmission = 0.7;
	emitter.LightInfluence = 0;
	emitter.Brightness = 2;
	emitter.Size = new NumberSequence(0.55, 0.1);
	emitter.Lifetime = new NumberRange(0.2, 0.4);
	emitter.Speed = new NumberRange(6, 12);
	emitter.SpreadAngle = new Vector2(75, 75);
	emitter.Acceleration = new Vector3(0, -30, 0);
}

function setupFlash(emitter: ParticleEmitter): void {
	emitter.Texture = PARTICLE.spark;
	emitter.Color = new ColorSequence(COLORS.arrowTrail, COLORS.spark);
	emitter.LightEmission = 0.8;
	emitter.LightInfluence = 0;
	emitter.Brightness = 3;
	emitter.Size = new NumberSequence(1.2, 2.6);
	emitter.Transparency = new NumberSequence(0.1, 1);
	emitter.Lifetime = new NumberRange(0.12, 0.16);
	emitter.Speed = new NumberRange(0, 0);
}

function setupSmoke(emitter: ParticleEmitter): void {
	emitter.Texture = PARTICLE.smoke;
	emitter.Color = new ColorSequence(COLORS.smokeDark, COLORS.smokeLight);
	emitter.Transparency = fade(0.2);
	emitter.LightInfluence = 0.6;
	emitter.Size = new NumberSequence(1.4, 3.8);
	emitter.Lifetime = new NumberRange(1, 1.7);
	emitter.Speed = new NumberRange(2, 4.5);
	emitter.Drag = 1;
	emitter.SpreadAngle = new Vector2(45, 45);
	emitter.Acceleration = new Vector3(AMBIENT.windX, 0.8, AMBIENT.windZ);
}

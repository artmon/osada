// Снаряды и частицы (спека §6.1): клиентские эффекты по событиям из shared/fxModel.ts.
// Всё — закреплённые Part из пулов; при переполнении новые эффекты просто не появляются.

import { FX } from "game/constants";
import { pxToStuds } from "../shared/cameraMath";
import type { ClientStore } from "../shared/clientState";
import { buildingTop } from "../shared/buildingModel";
import { arcLift, collectFxEvents, soundOfFx, type FxEvent } from "../shared/fxModel";
import type { SoundId } from "../shared/sounds";
import { makePart } from "./parts";

const Workspace = game.GetService("Workspace");

const PARKED = new CFrame(0, -700, 0);

const COLORS = {
	arrow: Color3.fromRGB(91, 58, 30),
	stone: Color3.fromRGB(138, 135, 128),
	spark: Color3.fromRGB(255, 226, 150),
	dust: Color3.fromRGB(176, 158, 124),
	debris: Color3.fromRGB(120, 112, 100),
	chip: Color3.fromRGB(214, 160, 100),
	smoke: Color3.fromRGB(96, 92, 88),
} as const;

/** Размеры в стадах: эффекты крупнее «честного» масштаба, как и юниты (спека §6.1). */
const SIZE = {
	arrow: new Vector3(0.14, 0.14, 1.6),
	stone: new Vector3(0.9, 0.9, 0.9),
	spark: 0.22,
	dust: 0.5,
	debris: 0.4,
	chip: 0.26,
	smoke: 1.1,
} as const;

const ARROW_FROM = pxToStuds(FX.arrowFromPx);
const ARROW_TO = pxToStuds(FX.arrowToPx);
const STONE_FROM = pxToStuds(FX.stoneFromPx);
/** Стрела вылетает от лука в вытянутой руке, а не из груди лучника. */
const BOW_REACH = 1.3;
/** Щепок от удара молота. */
const CHIP_COUNT = 3;
/** Лучники стоят на площадке под крышей башни. */
const TOWER_TOP = buildingTop("tower", true, 1) * 0.75;
const GRAVITY = pxToStuds(FX.gravityPx);

interface Projectile {
	part: Part;
	stone: boolean;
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
	gravity: number;
	lifeSec: number;
	ageSec: number;
}

function spread(amount: number): number {
	return (math.random() * 2 - 1) * amount;
}

export class FxView {
	private folder: Folder;
	private freeArrows: Part[] = [];
	private freeStones: Part[] = [];
	private freeParticles: Part[] = [];
	private projectiles: Projectile[] = [];
	private particles: Particle[] = [];
	private events: FxEvent[] = [];
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];
	private prevSec: number | undefined;

	constructor(
		parent: Instance,
		private onSound: (id: SoundId, nowSec: number) => void,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Fx";
		this.folder.Parent = parent;
	}

	/** Убрать всё (новый матч). */
	clear(): void {
		for (const item of this.projectiles) this.freeProjectile(item);
		this.projectiles.clear();
		for (const item of this.particles) this.freeParticle(item.part);
		this.particles.clear();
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

		const moveParts = this.moveParts;
		const moveFrames = this.moveFrames;
		moveParts.clear();
		moveFrames.clear();

		for (let i = this.projectiles.size() - 1; i >= 0; i--) {
			const item = this.projectiles[i];
			item.ageSec += dt;
			const t = item.ageSec / item.durationSec;
			if (t >= 1) {
				if (item.stone) this.burst(item.to, FX.impactDustCount, FX.impactDebrisCount);
				this.freeProjectile(item);
				this.projectiles.unorderedRemove(i);
				continue;
			}
			const position = item.from.Lerp(item.to, t).add(new Vector3(0, arcLift(t, item.arc), 0));
			moveParts.push(item.part);
			if (item.stone) {
				moveFrames.push(new CFrame(position));
			} else {
				const ahead = math.min(1, t + 0.05);
				const target = item.from.Lerp(item.to, ahead).add(new Vector3(0, arcLift(ahead, item.arc), 0));
				moveFrames.push(CFrame.lookAt(position, target));
			}
		}

		for (let i = this.particles.size() - 1; i >= 0; i--) {
			const item = this.particles[i];
			item.ageSec += dt;
			if (item.ageSec >= item.lifeSec) {
				this.freeParticle(item.part);
				this.particles.unorderedRemove(i);
				continue;
			}
			item.velocity = item.velocity.add(new Vector3(0, -item.gravity * dt, 0));
			item.position = item.position.add(item.velocity.mul(dt));
			if (item.position.Y < 0.05) item.position = new Vector3(item.position.X, 0.05, item.position.Z);
			moveParts.push(item.part);
			moveFrames.push(new CFrame(item.position));
		}

		if (moveParts.size() > 0) Workspace.BulkMoveTo(moveParts, moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
	}

	private spawn(event: FxEvent): void {
		const x = pxToStuds(event.x);
		const z = pxToStuds(event.y);
		if (event.kind === "arrow") {
			const dx = pxToStuds(event.toX) - x;
			const dz = pxToStuds(event.toY) - z;
			const reach = BOW_REACH / math.max(BOW_REACH, math.sqrt(dx * dx + dz * dz));
			this.shoot(false, new Vector3(x + dx * reach, ARROW_FROM, z + dz * reach), event, ARROW_TO, FX.arrowFlightSec, pxToStuds(FX.arrowArcPx));
		} else if (event.kind === "tower") {
			const from = new Vector3(x, TOWER_TOP, z);
			this.shoot(false, from, event, ARROW_TO, FX.arrowFlightSec, pxToStuds(FX.arrowArcPx));
		} else if (event.kind === "stone") {
			this.shoot(true, new Vector3(x, STONE_FROM, z), event, 0.3, FX.stoneFlightSec, pxToStuds(FX.stoneArcPx));
		} else if (event.kind === "melee") {
			for (let i = 0; i < FX.sparkCount; i++) {
				const speed = pxToStuds(FX.sparkSpeedPx);
				this.emit(
					new Vector3(x, 1.6, z),
					new Vector3(spread(speed), math.random() * speed, spread(speed)),
					COLORS.spark,
					SIZE.spark,
					FX.sparkLifeSec,
					GRAVITY,
				);
			}
		} else if (event.kind === "hammer") {
			const speed = pxToStuds(FX.sparkSpeedPx);
			const from = new Vector3(x, 1, z);
			for (let i = 0; i < CHIP_COUNT; i++) {
				this.emit(from, new Vector3(spread(speed * 0.7), (0.5 + math.random() * 0.5) * speed, spread(speed * 0.7)), COLORS.chip, SIZE.chip, FX.debrisLifeSec, GRAVITY);
			}
			this.emit(from, new Vector3(spread(speed), speed * 0.6, spread(speed)), COLORS.spark, SIZE.spark, FX.sparkLifeSec, GRAVITY);
		} else if (event.kind === "hoof") {
			const speed = pxToStuds(FX.dustSpeedPx);
			this.emit(new Vector3(x, 0.2, z), new Vector3(spread(speed), speed * 0.5, spread(speed)), COLORS.dust, SIZE.dust, FX.dustLifeSec, 0);
		} else if (event.kind === "collapse") {
			const center = new Vector3(x, 1, z);
			this.burst(center, 0, FX.collapseDebrisPerTile * event.tiles);
			const rise = pxToStuds(FX.collapseSmokeRisePx);
			for (let i = 0; i < FX.collapseSmokePerTile * event.tiles; i++) {
				this.emit(
					center.add(new Vector3(spread(2.5), math.random() * 1.5, spread(2.5))),
					new Vector3(spread(0.6), rise, spread(0.6)),
					COLORS.smoke,
					SIZE.smoke,
					FX.collapseSmokeLifeSec,
					0,
				);
			}
		}
	}

	/** Пыль и обломки от точки удара. */
	private burst(center: Vector3, dust: number, debris: number): void {
		const dustSpeed = pxToStuds(FX.dustSpeedPx);
		for (let i = 0; i < dust; i++) {
			this.emit(center, new Vector3(spread(dustSpeed), dustSpeed * 0.6, spread(dustSpeed)), COLORS.dust, SIZE.dust, FX.dustLifeSec, 0);
		}
		const debrisSpeed = pxToStuds(FX.debrisSpeedPx);
		for (let i = 0; i < debris; i++) {
			this.emit(
				center,
				new Vector3(spread(debrisSpeed * 0.5), math.random() * debrisSpeed, spread(debrisSpeed * 0.5)),
				COLORS.debris,
				SIZE.debris,
				FX.debrisLifeSec,
				GRAVITY,
			);
		}
	}

	private shoot(stone: boolean, from: Vector3, event: FxEvent, toHeight: number, durationSec: number, arc: number): void {
		if (this.projectiles.size() >= FX.maxProjectiles) return;
		const free = stone ? this.freeStones : this.freeArrows;
		let part = free.pop();
		if (part === undefined) {
			part = stone
				? makePart(this.folder, SIZE.stone, PARKED.Position, COLORS.stone, Enum.PartType.Ball)
				: makePart(this.folder, SIZE.arrow, PARKED.Position, COLORS.arrow);
		}
		const to = new Vector3(pxToStuds(event.toX), toHeight, pxToStuds(event.toY));
		this.projectiles.push({ part, stone, from, to, arc, durationSec, ageSec: 0 });
	}

	private emit(position: Vector3, velocity: Vector3, color: Color3, size: number, lifeSec: number, gravity: number): void {
		if (this.particles.size() >= FX.maxParticles) return;
		let part = this.freeParticles.pop();
		if (part === undefined) {
			part = makePart(this.folder, new Vector3(size, size, size), PARKED.Position, color);
		}
		if (part.Size.X !== size) part.Size = new Vector3(size, size, size);
		if (part.Color !== color) part.Color = color;
		this.particles.push({ part, position, velocity, gravity, lifeSec, ageSec: 0 });
	}

	private freeProjectile(item: Projectile): void {
		item.part.CFrame = PARKED;
		(item.stone ? this.freeStones : this.freeArrows).push(item.part);
	}

	private freeParticle(part: Part): void {
		part.CFrame = PARKED;
		this.freeParticles.push(part);
	}
}

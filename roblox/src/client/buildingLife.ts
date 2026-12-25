// Жизнь готовой постройки (спека `roblox-grafika.md` §6): флаги, свет в окнах, горн, дым из трубы,
// мишень. Места — `LIFE` в `shared/ambientModel.ts`.

import type { BuildingKind } from "game/types";
import { AMBIENT, LIFE, lifeOffset, WINDOW, type Offset3 } from "../shared/ambientModel";
import { lookScale } from "../shared/buildingModel";
import { fade, PARTICLE } from "./bursts";
import type { Flag, FlagField } from "./flags";
import { makePart, PALETTE } from "./parts";

const WINDOW_IDLE = Color3.fromRGB(236, 160, 66);
const WINDOW_BUSY = Color3.fromRGB(255, 214, 120);
/** Свет чуть впереди проёма, иначе он спорил бы со стеной. */
const WINDOW_INSET = 0.05;
const CHIMNEY_RATE = { idle: 1.6, busy: 5 } as const;
const HEARTH_RATE = { idle: 7, busy: 20 } as const;
const HEARTH_LIGHT = { idle: 0.6, busy: 1.6 } as const;
const TARGET_RINGS = [
	{ radius: 0.95, color: Color3.fromRGB(244, 236, 218) },
	{ radius: 0.66, color: Color3.fromRGB(214, 74, 58) },
	{ radius: 0.36, color: Color3.fromRGB(248, 206, 84) },
] as const;

function toVector(offset: Offset3): Vector3 {
	return new Vector3(offset.x, offset.y, offset.z);
}

export class BuildingLifeView {
	private flags: Flag[] = [];
	private windows: Part[] = [];
	private parts: Part[] = [];
	private chimney: ParticleEmitter | undefined;
	private hearth: { fire: ParticleEmitter; light: PointLight } | undefined;
	private busy = false;

	constructor(
		private folder: Instance,
		private field: FlagField,
		kind: BuildingKind,
		center: Vector3,
		flipped: boolean,
		own: boolean,
	) {
		const life = LIFE[kind];
		const side = flipped ? -1 : 1;
		const scale = lookScale(kind);
		for (const spot of life.flags) {
			this.flags.push(field.add(center.add(toVector(lifeOffset(kind, spot, flipped))), spot.size, own));
		}
		for (const spot of life.windows) {
			const normal = new Vector3(spot.nx * side, 0, spot.nz * side);
			const at = center.add(toVector(lifeOffset(kind, spot, flipped))).add(normal.mul(WINDOW_INSET));
			const size = new Vector3(WINDOW.width * scale.ground, WINDOW.height * scale.height, 0.06);
			const pane = this.part(size, at, WINDOW_IDLE);
			pane.CFrame = CFrame.lookAt(at, at.add(normal));
			pane.Material = Enum.Material.Neon;
			this.windows.push(pane);
		}
		if (life.chimney !== undefined) {
			this.chimney = this.createSmoke(center.add(toVector(lifeOffset(kind, life.chimney, flipped))));
		}
		if (life.hearth !== undefined) {
			this.hearth = this.createHearth(center.add(toVector(lifeOffset(kind, life.hearth, flipped))));
		}
		if (life.target !== undefined) {
			this.createTarget(center.add(new Vector3(life.target.x * side, 0, life.target.z * side)), side);
		}
	}

	/** Идёт наём: окна ярче, горн и труба работают вовсю. */
	setBusy(busy: boolean): void {
		if (this.busy === busy) return;
		this.busy = busy;
		const mode = busy ? "busy" : "idle";
		for (const pane of this.windows) pane.Color = busy ? WINDOW_BUSY : WINDOW_IDLE;
		if (this.chimney !== undefined) this.chimney.Rate = CHIMNEY_RATE[mode];
		if (this.hearth !== undefined) {
			this.hearth.fire.Rate = HEARTH_RATE[mode];
			this.hearth.light.Brightness = HEARTH_LIGHT[mode];
		}
	}

	destroy(): void {
		for (const flag of this.flags) this.field.remove(flag);
		for (const part of this.parts) part.Destroy();
	}

	private part(size: Vector3, position: Vector3, color: Color3, shape?: Enum.PartType): Part {
		const part = makePart(this.folder, size, position, color, shape);
		this.parts.push(part);
		return part;
	}

	private anchor(position: Vector3): Part {
		const anchor = this.part(new Vector3(0.2, 0.2, 0.2), position, PALETTE.stone);
		anchor.Transparency = 1;
		return anchor;
	}

	private createSmoke(position: Vector3): ParticleEmitter {
		const smoke = new Instance("ParticleEmitter");
		smoke.Texture = PARTICLE.smoke;
		smoke.Color = new ColorSequence(Color3.fromRGB(150, 146, 142), Color3.fromRGB(226, 226, 226));
		smoke.Transparency = fade(0.25);
		smoke.LightInfluence = 0.5;
		smoke.Size = new NumberSequence(0.7, 2.6);
		smoke.Lifetime = new NumberRange(2, 2.8);
		smoke.Rate = CHIMNEY_RATE.idle;
		smoke.Speed = new NumberRange(2, 2.8);
		smoke.SpreadAngle = new Vector2(8, 8);
		smoke.Rotation = new NumberRange(0, 360);
		smoke.RotSpeed = new NumberRange(-20, 20);
		smoke.Acceleration = new Vector3(AMBIENT.windX, 0, AMBIENT.windZ).mul(1.3);
		smoke.Parent = this.anchor(position);
		return smoke;
	}

	private createHearth(position: Vector3): { fire: ParticleEmitter; light: PointLight } {
		const anchor = this.anchor(position);
		const fire = new Instance("ParticleEmitter");
		fire.Texture = PARTICLE.fire;
		fire.Color = new ColorSequence(Color3.fromRGB(255, 214, 96), Color3.fromRGB(240, 90, 24));
		fire.LightEmission = 0.6;
		fire.LightInfluence = 0;
		fire.Brightness = 2;
		fire.Transparency = fade(0.1);
		fire.Size = new NumberSequence(0.9, 0.2);
		fire.Lifetime = new NumberRange(0.3, 0.55);
		fire.Rate = HEARTH_RATE.idle;
		fire.Speed = new NumberRange(0.8, 1.6);
		fire.SpreadAngle = new Vector2(20, 20);
		fire.Rotation = new NumberRange(0, 360);
		fire.Parent = anchor;
		const light = new Instance("PointLight");
		light.Color = Color3.fromRGB(255, 140, 60);
		light.Range = 7;
		light.Brightness = HEARTH_LIGHT.idle;
		light.Parent = anchor;
		return { fire, light };
	}

	/** Мишень для стрельб: круги к зрителю, две ноги и стрела чуть в стороне от яблочка. */
	private createTarget(foot: Vector3, side: number): void {
		const face = new CFrame(foot.add(new Vector3(0, 1.25, 0)))
			.mul(CFrame.Angles(0, side > 0 ? math.pi : 0, 0))
			.mul(CFrame.Angles(0.22, 0, 0));
		// Ось цилиндра — вдоль X, а смотреть он должен вдоль −Z, на зрителя.
		const flat = CFrame.Angles(0, math.pi / 2, 0);
		for (let i = 0; i < TARGET_RINGS.size(); i++) {
			const ring = TARGET_RINGS[i];
			const disc = this.part(
				new Vector3(0.2, ring.radius * 2, ring.radius * 2),
				foot,
				ring.color,
				Enum.PartType.Cylinder,
			);
			disc.CFrame = face.mul(new CFrame(0, 0, -0.05 * i)).mul(flat);
			disc.CastShadow = i === 0;
		}
		for (const x of [-0.5, 0.5]) {
			const leg = this.part(new Vector3(0.16, 2, 0.16), foot, PALETTE.wood);
			leg.CFrame = face.mul(new CFrame(x, -0.55, 0.22)).mul(CFrame.Angles(0, 0, x * 0.3));
		}
		const arrow = this.part(new Vector3(0.09, 0.09, 1), foot, PALETTE.woodLight);
		arrow.CFrame = face.mul(new CFrame(0.22, 0.16, -0.6)).mul(CFrame.Angles(0.12, 0.1, 0));
		const feather = this.part(new Vector3(0.3, 0.3, 0.22), foot, PALETTE.own);
		feather.Color = Color3.fromRGB(250, 250, 246);
		feather.CFrame = arrow.CFrame.mul(new CFrame(0, 0, -0.45));
	}
}

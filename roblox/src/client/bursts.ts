// Мягкие вспышки — пыль, дым, искры (спека `roblox-grafika.md` §4.2): пул точек на одном якоре.
// Точек несколько: в одном кадре эффект случается в разных местах, а точка успевает быть только в одном.

import { FX_LOOK, softCount } from "../shared/fxModel";

export const PARTICLE = {
	smoke: "rbxasset://textures/particles/smoke_main.dds",
	fire: "rbxasset://textures/particles/fire_main.dds",
	spark: "rbxasset://textures/particles/sparkles_main.dds",
} as const;

/** Прозрачность частиц: быстрое появление, `from` почти до конца и исчезновение. */
export function fade(from: number): NumberSequence {
	return new NumberSequence([
		new NumberSequenceKeypoint(0, 1),
		new NumberSequenceKeypoint(0.12, from),
		new NumberSequenceKeypoint(0.6, from + 0.1),
		new NumberSequenceKeypoint(1, 1),
	]);
}

export class Burst {
	private points: { at: Attachment; emitter: ParticleEmitter }[] = [];
	private cursor = 0;

	constructor(anchor: BasePart, setup: (emitter: ParticleEmitter) => void) {
		for (let i = 0; i < FX_LOOK.pool; i++) {
			const at = new Instance("Attachment");
			at.Parent = anchor;
			const emitter = new Instance("ParticleEmitter");
			emitter.Enabled = false;
			emitter.Rotation = new NumberRange(0, 360);
			setup(emitter);
			emitter.Parent = at;
			this.points.push({ at, emitter });
		}
	}

	emit(position: Vector3, count: number, reduced: boolean): void {
		const point = this.points[this.cursor];
		this.cursor = (this.cursor + 1) % this.points.size();
		point.at.WorldPosition = position;
		point.emitter.Emit(softCount(count, reduced));
	}

	clear(): void {
		for (const point of this.points) point.emitter.Clear();
	}
}

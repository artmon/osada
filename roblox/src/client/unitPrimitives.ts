// Запасной вид юнитов: фигурки из примитивов, пока меши не загрузились или если загрузить их не вышло.

import type { UnitType } from "game/types";
import { attackStyle, releasePhase, type UnitAnim } from "../shared/fxModel";
import { makePart, PALETTE } from "./parts";

/** Крупнее «честного» масштаба: с наклонной камеры фигурки должны читаться (проверка R1). */
const UNIT_SCALE = 1.35;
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
} as const;

/** Пик 0→1→0 в фазе `peak` цикла: замах до пика, возврат после. */
function peakAt(phase: number, peak: number): number {
	return phase < peak ? phase / peak : (1 - phase) / (1 - peak);
}

/** Поза юнита относительно его точки на земле: «вперёд» — −Z, наклон вперёд — отрицательный X. */
export function primitivePose(unitType: UnitType, anim: UnitAnim, phase: number): CFrame {
	if (anim === "walk") {
		const bob = math.abs(math.sin(phase * TAU)) * (unitType === "cavalry" ? ANIM.cavalryBob : ANIM.walkBob);
		return new CFrame(0, bob, 0).mul(CFrame.Angles(-ANIM.walkLean, 0, math.sin(phase * TAU) * ANIM.walkLean));
	}
	if (anim === "attack") {
		const peak = releasePhase(unitType);
		const style = attackStyle(unitType);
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
	/** Центр детали относительно точки на земле. */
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

/** Детали фигурки с местами относительно точки на земле и те из них, что красятся в цвет стороны. */
export function buildPrimitive(parent: Instance, unitType: UnitType): { parts: Part[]; offsets: CFrame[]; teamParts: Part[] } {
	const parts: Part[] = [];
	const offsets: CFrame[] = [];
	const teamParts: Part[] = [];
	for (const spec of UNIT_SPECS[unitType]) {
		const part = makePart(parent, spec.size.mul(UNIT_SCALE), new Vector3(0, -500, 0), spec.color ?? PALETTE.own, spec.shape);
		parts.push(part);
		offsets.push(new CFrame(spec.offset.mul(UNIT_SCALE)));
		if (spec.color === undefined) teamParts.push(part);
	}
	return { parts, offsets, teamParts };
}

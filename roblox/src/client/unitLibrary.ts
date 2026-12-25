// Меши и позы юнитов (спека `roblox-grafika.md` §4): меши грузятся по ID и клонируются, таблица поз
// один раз переводится в CFrame — дальше кадр только смешивает готовое.

import type { UnitType } from "game/types";
import { UNIT_MESHES, UNIT_TEXTURES } from "../shared/models";
import { placeOf, UNIT_LOOK } from "../shared/unitMotion";
import { UNIT_RIGS, type ClipName, type PoseClip, type UnitMesh } from "../shared/unitPoses";
import { loadMeshPartAsync, preloadTextures } from "./modelLibrary";

const LOG = "[Osada]";
/** Строители и пехота нужны в бою первыми. */
const LOAD_ORDER: readonly UnitType[] = ["builder", "infantry", "archer", "cavalry", "siege"];

/** Клип, готовый к показу: `frames[кадр][деталь]` — место детали относительно точки юнита. */
export interface RigClip {
	source: PoseClip;
	frames: CFrame[][];
}

function bakeClip(unitType: UnitType, source: PoseClip): RigClip {
	const count = UNIT_RIGS[unitType].parts.size();
	const scale = UNIT_LOOK[unitType].scale;
	const frames: CFrame[][] = [];
	for (let frame = 0; frame < source.frames; frame++) {
		const places: CFrame[] = [];
		for (let part = 0; part < count; part++) {
			const p = placeOf(source, count, frame, part);
			places.push(new CFrame(p.x * scale, p.y * scale, p.z * scale, p.qx, p.qy, p.qz, p.qw));
		}
		frames.push(places);
	}
	return { source, frames };
}

export class UnitLibrary {
	/** Загрузка закончилась: кого нет, того рисуют примитивы. */
	ready = false;
	private templates = new Map<UnitMesh, MeshPart>();
	private clips = new Map<UnitType, Map<ClipName, RigClip>>();
	/** Юниты, у которых загружены все меши: половину фигурки не показываем. */
	private complete = new Set<UnitType>();

	constructor() {
		for (const unitType of LOAD_ORDER) {
			const baked = new Map<ClipName, RigClip>();
			for (const [name, clip] of pairs(UNIT_RIGS[unitType].clips)) baked.set(name, bakeClip(unitType, clip));
			this.clips.set(unitType, baked);
		}
		task.spawn(() => preloadTextures([UNIT_TEXTURES.own, UNIT_TEXTURES.enemy]));
		task.spawn(() => this.loadAsync());
	}

	/** Можно ли собрать юнита из мешей. */
	has(unitType: UnitType): boolean {
		return this.complete.has(unitType);
	}

	clip(unitType: UnitType, name: ClipName): RigClip | undefined {
		return this.clips.get(unitType)?.get(name);
	}

	/** Детали юнита в порядке таблицы поз. */
	create(parent: Instance, unitType: UnitType): MeshPart[] {
		const scale = UNIT_LOOK[unitType].scale;
		const parts: MeshPart[] = [];
		for (const mesh of UNIT_RIGS[unitType].parts) {
			const template = this.templates.get(mesh);
			if (template === undefined) error(`${LOG} меш ${mesh} ещё не загружен`);
			const part = template.Clone();
			part.Size = template.Size.mul(scale);
			part.Parent = parent;
			parts.push(part);
		}
		return parts;
	}

	/** Отдельный меш юнита (снаряд); undefined — ещё не загрузился. */
	createMesh(mesh: UnitMesh, scale: number): MeshPart | undefined {
		const template = this.templates.get(mesh);
		if (template === undefined) return undefined;
		const part = template.Clone();
		part.Size = template.Size.mul(scale);
		return part;
	}

	private loadAsync(): void {
		const startedAt = os.clock();
		const requested = new Set<UnitMesh>();
		let pending = 0;
		for (const unitType of LOAD_ORDER) {
			for (const mesh of UNIT_RIGS[unitType].parts) {
				if (requested.has(mesh)) continue;
				requested.add(mesh);
				pending++;
				task.spawn(() => {
					const spec = UNIT_MESHES[mesh];
					const [ok, result] = pcall(() => loadMeshPartAsync(mesh, spec.meshId, UNIT_TEXTURES.own, spec.shadow));
					if (ok) this.templates.set(mesh, result as MeshPart);
					else warn(`${LOG} меш юнита ${mesh} не загрузился: ${tostring(result)}`);
					this.refreshComplete();
					pending--;
				});
			}
		}
		while (pending > 0) task.wait(0.05);
		this.ready = true;
		print(
			`${LOG} меши юнитов: ${this.templates.size()} из ${requested.size()} ` +
				`за ${math.round((os.clock() - startedAt) * 1000)} мс`,
		);
	}

	private refreshComplete(): void {
		for (const unitType of LOAD_ORDER) {
			if (this.complete.has(unitType)) continue;
			if (UNIT_RIGS[unitType].parts.every((mesh) => this.templates.has(mesh))) this.complete.add(unitType);
		}
	}
}

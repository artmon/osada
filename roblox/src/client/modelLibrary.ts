// Загрузка мешей по ID (спека `roblox-grafika.md` §3.1): каждый меш создаётся один раз, дальше
// клонируется. Меш не загрузился — `create` вернёт undefined, и рисуется запасной вид.

import { SCENERY_MODELS, SCENERY_ORDER, WORLD_TEXTURES, type SceneryModel } from "../shared/models";

const AssetService = game.GetService("AssetService");

const LOG = "[Osada]";
/** Дольше не ждём: лучше простой лес сразу, чем красивый через минуту. */
const LOAD_TIMEOUT_SEC = 20;

/** Метода ещё нет в типах roblox-ts. */
interface MeshFactory {
	CreateMeshPartAsync(this: MeshFactory, content: Content, options: object): MeshPart;
}

export class ModelLibrary {
	private templates = new Map<SceneryModel, MeshPart>();

	/** Загрузить все модели; ждёт завершения, ошибки по одной модели остальным не мешают. */
	loadAsync(): void {
		const startedAt = os.clock();
		let pending = 0;
		for (const model of SCENERY_ORDER) {
			const spec = SCENERY_MODELS[model];
			if (spec.meshId === "") continue;
			pending++;
			task.spawn(() => {
				const [ok, result] = pcall(() =>
					(AssetService as unknown as MeshFactory).CreateMeshPartAsync(
						Content.fromUri(`rbxassetid://${spec.meshId}`),
						{ CollisionFidelity: Enum.CollisionFidelity.Box },
					),
				);
				if (ok) {
					const part = result as MeshPart;
					part.Name = model;
					part.Anchored = true;
					part.CanCollide = false;
					part.CanTouch = false;
					part.CanQuery = false;
					part.CastShadow = spec.shadow;
					part.Material = Enum.Material.SmoothPlastic;
					part.Color = new Color3(1, 1, 1);
					part.TextureID = `rbxassetid://${WORLD_TEXTURES.own}`;
					this.templates.set(model, part);
				} else {
					warn(`${LOG} модель ${model} не загрузилась: ${tostring(result)}`);
				}
				pending--;
			});
		}
		while (pending > 0 && os.clock() - startedAt < LOAD_TIMEOUT_SEC) task.wait(0.05);
		if (pending > 0) warn(`${LOG} не дождались моделей: ${pending}`);
		print(
			`${LOG} модели мира: ${this.templates.size()} из ${SCENERY_ORDER.size()} ` +
				`за ${math.round((os.clock() - startedAt) * 1000)} мс`,
		);
	}

	/** Копия модели в точке на земле; без родителя. */
	create(model: SceneryModel, ground: CFrame, scale: number, stretch = 1): MeshPart | undefined {
		const template = this.templates.get(model);
		if (template === undefined) return undefined;
		const spec = SCENERY_MODELS[model];
		const part = template.Clone();
		const size = new Vector3(scale, scale * stretch, scale);
		part.Size = template.Size.mul(size);
		part.CFrame = ground.mul(new CFrame(new Vector3(spec.x, spec.y, spec.z).mul(size)));
		return part;
	}
}

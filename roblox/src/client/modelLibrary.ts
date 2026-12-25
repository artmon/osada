// Загрузка мешей по ID (спека `roblox-grafika.md` §3.1): каждый меш создаётся один раз, дальше
// клонируется. Меш не загрузился — `create` вернёт undefined, и рисуется запасной вид.

import { BUILDING_ORDER, MODELS, SCENERY_ORDER, WORLD_TEXTURES, type ModelName } from "../shared/models";

const AssetService = game.GetService("AssetService");
const ContentProvider = game.GetService("ContentProvider");

const LOG = "[Osada]";
/** Дольше не ждём: лучше простой лес сразу, чем красивый через минуту. */
const LOAD_TIMEOUT_SEC = 20;

/** Метода ещё нет в типах roblox-ts. */
interface MeshFactory {
	CreateMeshPartAsync(this: MeshFactory, content: Content, options: object): MeshPart;
}

export class ModelLibrary {
	/** Загрузка закончилась (или вышло время): кого нет, того рисует запасной вид. */
	ready = false;
	/** Растёт, когда набор готов и с каждым мешем, опоздавшим к этому: пора перерисовать стоящее. */
	version = 0;
	private templates = new Map<ModelName, MeshPart>();

	constructor() {
		task.spawn(() => this.loadAsync());
		// Вторая палитра и копоть нужны внезапно: без предзагрузки постройка мигала бы белым.
		task.spawn(() => {
			const textures = [WORLD_TEXTURES.enemy, WORLD_TEXTURES.ownBurnt, WORLD_TEXTURES.enemyBurnt];
			const [ok, problem] = pcall(() =>
				ContentProvider.PreloadAsync(textures.map((id) => `rbxassetid://${id}`)),
			);
			if (!ok) warn(`${LOG} палитры не загрузились заранее: ${tostring(problem)}`);
		});
	}

	/** Дождаться конца загрузки. */
	waitAsync(): void {
		while (!this.ready) task.wait(0.05);
	}

	/** Загрузить все модели; ошибки по одной модели остальным не мешают. */
	private loadAsync(): void {
		const order: ModelName[] = [...BUILDING_ORDER, ...SCENERY_ORDER];
		const startedAt = os.clock();
		let pending = 0;
		for (const model of order) {
			const spec = MODELS[model];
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
					if (this.ready) this.version++;
				} else {
					warn(`${LOG} модель ${model} не загрузилась: ${tostring(result)}`);
				}
				pending--;
			});
		}
		while (pending > 0 && os.clock() - startedAt < LOAD_TIMEOUT_SEC) task.wait(0.05);
		if (pending > 0) warn(`${LOG} не дождались моделей: ${pending}`);
		print(
			`${LOG} модели мира: ${this.templates.size()} из ${order.size()} ` +
				`за ${math.round((os.clock() - startedAt) * 1000)} мс`,
		);
		this.ready = true;
		this.version++;
	}

	/** Копия модели в точке на земле; без родителя. */
	create(model: ModelName, ground: CFrame, scale: Vector3): MeshPart | undefined {
		const template = this.templates.get(model);
		if (template === undefined) return undefined;
		const part = template.Clone();
		this.place(part, model, ground, scale);
		return part;
	}

	/** Поставить модель на землю в новом масштабе. */
	place(part: MeshPart, model: ModelName, ground: CFrame, scale: Vector3): void {
		const template = this.templates.get(model);
		if (template === undefined) return;
		const spec = MODELS[model];
		part.Size = template.Size.mul(scale);
		part.CFrame = ground.mul(new CFrame(new Vector3(spec.x, spec.y, spec.z).mul(scale)));
	}
}

// Загрузка мешей по ID (спека `roblox-grafika.md` §3.1): каждый меш создаётся один раз, дальше
// клонируется. Меш не загрузился — `create` вернёт undefined, и рисуется запасной вид.

import { BUILDING_MODELS, BUILDING_ORDER, MODELS, SCENERY_ORDER, WORLD_TEXTURES, type BuildingModel, type ModelName } from "../shared/models";

const AssetService = game.GetService("AssetService");
const ContentProvider = game.GetService("ContentProvider");

const LOG = "[Osada]";
/** Дольше не ждём: лучше простой лес сразу, чем красивый через минуту. */
const LOAD_TIMEOUT_SEC = 20;

/** Метода ещё нет в типах roblox-ts. */
interface MeshFactory {
	CreateMeshPartAsync(this: MeshFactory, content: Content, options: object): MeshPart;
}

/** Меш по ID: закреплённая деталь без столкновений, готовая к клонированию. Ошибку бросает наружу. */
export function loadMeshPartAsync(name: string, meshId: string, textureId: string, shadow: boolean): MeshPart {
	const part = (AssetService as unknown as MeshFactory).CreateMeshPartAsync(
		Content.fromUri(`rbxassetid://${meshId}`),
		{ CollisionFidelity: Enum.CollisionFidelity.Box },
	);
	part.Name = name;
	part.Anchored = true;
	part.CanCollide = false;
	part.CanTouch = false;
	part.CanQuery = false;
	part.CastShadow = shadow;
	part.Material = Enum.Material.SmoothPlastic;
	part.Color = new Color3(1, 1, 1);
	part.TextureID = `rbxassetid://${textureId}`;
	return part;
}

/** Картинки, которые понадобятся внезапно: без предзагрузки модель мигала бы белым. */
export function preloadTextures(ids: readonly string[]): void {
	const [ok, problem] = pcall(() => ContentProvider.PreloadAsync(ids.map((id) => `rbxassetid://${id}`)));
	if (!ok) warn(`${LOG} палитры не загрузились заранее: ${tostring(problem)}`);
}

export class ModelLibrary {
	/** Загрузка закончилась (или вышло время): кого нет, того рисует запасной вид. */
	ready = false;
	/** Растёт, когда набор готов и с каждым опоздавшим мешем построек: пора перерисовать стоящее. */
	version = 0;
	private templates = new Map<ModelName, MeshPart>();

	constructor() {
		task.spawn(() => this.loadAsync());
		task.spawn(() => preloadTextures([WORLD_TEXTURES.enemy, WORLD_TEXTURES.ownBurnt, WORLD_TEXTURES.enemyBurnt]));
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
				const [ok, result] = pcall(() => loadMeshPartAsync(model, spec.meshId, WORLD_TEXTURES.own, spec.shadow));
				if (ok) {
					this.templates.set(model, result as MeshPart);
					// Опоздавшие деревья постройкам не важны: их перерисовка ничего не даст.
					if (this.ready && BUILDING_MODELS[model as BuildingModel] !== undefined) this.version++;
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

	/** Загружена ли модель. */
	has(model: ModelName): boolean {
		return this.templates.has(model);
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

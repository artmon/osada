// Местность (спека `roblox-grafika.md` §5): земля и вода — `ground.ts`, лес, декор, жилы, мосты и
// край карты — модели. Что где стоит, решает `shared/scenery.ts`; здесь только создание деталей
// и их видимость: предмет прячется в неразведанной клетке и под постройкой.

import { MAP_LAYOUT, WORLD } from "game/constants";
import { AMBIENT, treeLean } from "../shared/ambientModel";
import { MAP_STUDS, VIEW } from "../shared/cameraMath";
import type { ClientStore } from "../shared/clientState";
import { FOG_VIEW } from "../shared/fogModel";
import type { SceneryModel } from "../shared/models";
import { VEIN_CODE, veinCode } from "../shared/protocol";
import { chance, edgeProps, forestProps, groundProps, SCENERY, WATER_LEVEL, type Prop } from "../shared/scenery";
import type { Flag, FlagField } from "./flags";
import { buildGroundAsync } from "./ground";
import type { ModelLibrary } from "./modelLibrary";
import { makePart, PALETTE } from "./parts";

const Workspace = game.GetService("Workspace");

const S = VIEW.studsPerTile;
const LOG = "[Osada]";

/** Сколько предметов создаётся за кадр при загрузке. */
const PROPS_PER_FRAME = 160;
const VEIN_SCALE = 4.6;
/** Самородки крупнее камня под ними: жилу нельзя спутать с простым валуном. */
const GOLD_SCALE = 5.8;
const FLAG = { size: 1, pole: 3.7 } as const;
/** Дерево за краем кадра на столько стадов ещё качается. */
const SWAY_MARGIN = 6;

const TREES: ReadonlySet<SceneryModel> = new Set<SceneryModel>([
	"treeFir",
	"treeOval",
	"treeRound",
	"saplingsFir",
	"saplingsOval",
]);

const BRIDGE = {
	/** Верх настила чуть выше земли: ниже колец выделения он быть не должен. */
	deckTop: 0.1,
	plankStuds: 2,
	railHeight: 1.5,
	postDepth: 4,
} as const;

function cellIndex(col: number, row: number): number {
	return row * WORLD.cols + col;
}

interface VeinView {
	cell: number;
	flag: Flag;
	/** Последний применённый код владельца. */
	code: number;
}

/** Верх подложки под картой: ниже речного дна, внутри вокселей земли. */
const UNDERLAY_TOP = -7;
/** Верх равнины вокруг карты: чуть ниже земли. */
const FAR_TOP = -0.1;

/** Дерево, которое качает ветер: `rest` — место меша относительно комля. */
interface Tree {
	part: BasePart;
	root: CFrame;
	rest: CFrame;
	/** −1 — за краем карты, тумана там нет. */
	cell: number;
}

export class TerrainView {
	private folder: Folder;
	/** Предметы по клеткам карты. */
	private props = new Map<number, BasePart[]>();
	/** Разведанные клетки: декор на них виден. */
	private explored = new Set<number>();
	/** Клетки, где декор ещё проявляется: насколько он уже виден, 0…1. */
	private appearing = new Map<number, number>();
	/** Клетки под постройками: декор на них спрятан. */
	private covered = new Set<number>();
	private veins: VeinView[] = [];
	private trees: Tree[] = [];
	private populated = false;
	private grounded = false;
	private swayFrom = 0;
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];

	constructor(
		parent: Instance,
		private library: ModelLibrary,
		private flags: FlagField,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Terrain";
		this.folder.Parent = parent;
		this.buildFarPlane();
		for (const bridge of MAP_LAYOUT.bridges) this.buildBridge(bridge.col, bridge.row, bridge.cols, bridge.rows);
		// Земля и модели появляются за меню; ошибка в одном не отменяет другое.
		this.runAsync("земля", () => {
			const [ok, err] = pcall(buildGroundAsync);
			this.grounded = true;
			if (ok) return;
			this.buildPlainGround();
			throw err;
		});
		this.runAsync("модели мира", () => {
			const [ok, err] = pcall(() => this.populateAsync());
			this.populated = true;
			if (!ok) throw err;
		});
	}

	private runAsync(name: string, job: () => void): void {
		task.spawn(() => {
			const [ok, err] = pcall(job);
			if (!ok) warn(`${LOG} ${name}: ${tostring(err)}`);
		});
	}

	/** Клетка разведана: её декор плавно проявляется вместе с уходящим туманом. */
	reveal(cell: number): void {
		if (this.explored.has(cell)) return;
		this.explored.add(cell);
		this.appearing.set(cell, 0);
	}

	/** Показать декор всей карты сразу (фон меню). */
	showAll(): void {
		this.appearing.clear();
		for (let cell = 0; cell < WORLD.cols * WORLD.rows; cell++) this.explored.add(cell);
		for (const [cell] of this.props) this.refreshCell(cell);
	}

	/** Земля построена, декор расставлен (или не вышло — ждать больше нечего). */
	isBuilt(): boolean {
		return this.grounded && this.populated;
	}

	/** Новая партия: снова ничего не разведано. */
	hideAll(): void {
		const cells = this.explored;
		this.explored = new Set<number>();
		this.appearing.clear();
		for (const cell of cells) this.refreshCell(cell);
	}

	/** Каждый кадр: проявить декор недавно разведанных клеток. */
	animate(dt: number): void {
		if (this.appearing.isEmpty()) return;
		const done: number[] = [];
		for (const [cell, before] of this.appearing) {
			const shown = before + dt / FOG_VIEW.fadeSec;
			if (shown >= 1) done.push(cell);
			else this.appearing.set(cell, shown);
		}
		for (const cell of done) {
			this.appearing.delete(cell);
			this.refreshCell(cell);
		}
		for (const [cell] of this.appearing) this.refreshCell(cell);
	}

	/** Виден ли декор клетки: разведана и не застроена. */
	isPropShown(col: number, row: number): boolean {
		return this.shownShare(cellIndex(col, row)) > 0;
	}

	/** Каждый кадр: ветер качает деревья в кадре. Если их слишком много — по очереди. */
	sway(nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		const total = this.trees.size();
		const parts = this.moveParts;
		const frames = this.moveFrames;
		let looked = 0;
		while (looked < total && parts.size() < AMBIENT.maxSwaying) {
			const tree = this.trees[this.swayFrom];
			this.swayFrom = (this.swayFrom + 1) % total;
			looked++;
			const at = tree.root.Position;
			if (at.X < viewMin.X - SWAY_MARGIN || at.X > viewMax.X + SWAY_MARGIN) continue;
			if (at.Z < viewMin.Y - SWAY_MARGIN || at.Z > viewMax.Y + SWAY_MARGIN) continue;
			if (tree.cell >= 0 && this.shownShare(tree.cell) === 0) continue;
			const lean = treeLean(at.X, at.Z, nowSec);
			// Наклон по ветру: ось поворота лежит в плоскости земли поперёк него.
			const tilt = CFrame.Angles(lean * AMBIENT.windZ, 0, -lean * AMBIENT.windX);
			parts.push(tree.part);
			frames.push(tree.root.mul(tilt).mul(tree.rest));
		}
		if (parts.isEmpty()) return;
		Workspace.BulkMoveTo(parts, frames, Enum.BulkMoveMode.FireCFrameChanged);
		parts.clear();
		frames.clear();
	}

	/** Спрятать декор под постройками и переставить флажки жил. */
	update(store: ClientStore): void {
		const covered = new Set<number>();
		for (const [, building] of store.buildings) {
			for (let row = building.row; row < building.row + building.rows; row++) {
				for (let col = building.col; col < building.col + building.cols; col++) covered.add(cellIndex(col, row));
			}
		}
		const previous = this.covered;
		this.covered = covered;
		for (const cell of previous) if (!covered.has(cell)) this.refreshCell(cell);
		for (const cell of covered) if (!previous.has(cell)) this.refreshCell(cell);

		const ownCode = veinCode(store.owner);
		for (let i = 0; i < this.veins.size(); i++) {
			const vein = this.veins[i];
			const code = store.veins[i] ?? VEIN_CODE.neutral;
			if (vein.code === code) continue;
			vein.code = code;
			this.flags.paint(vein.flag, code === ownCode);
			this.refreshCell(vein.cell);
		}
	}

	private refreshCell(cell: number): void {
		const shown = this.shownShare(cell);
		const parts = this.props.get(cell);
		if (parts !== undefined) for (const part of parts) setShown(part, shown);
		for (const vein of this.veins) {
			if (vein.cell !== cell) continue;
			this.flags.setShown(vein.flag, vein.code !== VEIN_CODE.neutral ? shown : 0);
		}
	}

	/** Насколько виден декор клетки: 0…1. */
	private shownShare(cell: number): number {
		if (!this.explored.has(cell) || this.covered.has(cell)) return 0;
		return this.appearing.get(cell) ?? 1;
	}

	private addToCell(col: number, row: number, parts: BasePart[]): void {
		const cell = cellIndex(col, row);
		let list = this.props.get(cell);
		if (list === undefined) {
			list = [];
			this.props.set(cell, list);
		}
		const shown = this.shownShare(cell);
		for (const part of parts) {
			list.push(part);
			setShown(part, shown);
			part.Parent = this.folder;
		}
	}

	// --- Наполнение ---------------------------------------------------------------------------

	private populateAsync(): void {
		this.library.waitAsync();
		for (const vein of MAP_LAYOUT.veins) this.buildVein(vein.col, vein.row);
		let count = 0;
		for (const props of [forestProps(), groundProps(), edgeProps()]) {
			for (const prop of props) {
				this.addProp(prop);
				count++;
				if (count % PROPS_PER_FRAME === 0) task.wait();
			}
		}
		print(`${LOG} предметов на карте: ${count}`);
	}

	private addProp(prop: Prop): void {
		const ground = new CFrame(prop.x, prop.y, prop.z).mul(CFrame.Angles(0, prop.yaw, 0));
		const mesh = this.library.create(prop.model, ground, new Vector3(prop.scale, prop.scale * prop.stretch, prop.scale));
		const parts = mesh !== undefined ? [mesh] : fallbackParts(prop.model, prop.x, prop.y, prop.z);
		if (mesh !== undefined && TREES.has(prop.model)) {
			const root = new CFrame(prop.x, prop.y, prop.z);
			const cell = prop.col >= 0 ? cellIndex(prop.col, prop.row) : -1;
			this.trees.push({ part: mesh, root, rest: root.ToObjectSpace(mesh.CFrame), cell });
		}
		if (prop.col >= 0) {
			this.addToCell(prop.col, prop.row, parts);
		} else {
			for (const part of parts) part.Parent = this.folder;
		}
	}

	private buildVein(col: number, row: number): void {
		const x = (col + 0.5) * S;
		const z = (row + 0.5) * S;
		const ground = new CFrame(x, 0, z).mul(CFrame.Angles(0, chance(col, row, 81) * math.pi * 2, 0));
		const rock = this.library.create("goldRock", ground, uniform(VEIN_SCALE));
		const gold = this.library.create("gold", ground, uniform(GOLD_SCALE));
		if (rock !== undefined && gold !== undefined) {
			gold.Reflectance = 0.12;
			addGlint(gold);
			this.addToCell(col, row, [rock, gold]);
		} else {
			const base = makePart(this.folder, new Vector3(3.2, 1.2, 3.2), new Vector3(x, 0.6, z), PALETTE.rock);
			const nugget = makePart(this.folder, new Vector3(2, 1.4, 2), new Vector3(x, 1.5, z), PALETTE.gold);
			nugget.Orientation = new Vector3(0, 45, 0);
			this.addToCell(col, row, [base, nugget]);
		}

		const flag = this.flags.add(new Vector3(x + 1.4, 0, z - 1.6), FLAG.size, true, FLAG.pole);
		this.flags.setShown(flag, 0);
		this.veins.push({ cell: cellIndex(col, row), flag, code: VEIN_CODE.neutral });
	}

	/** Мост: настил из досок поперёк реки и перила по бокам. */
	private buildBridge(col: number, row: number, cols: number, rows: number): void {
		const x0 = col * S - 1;
		const length = cols * S + 2;
		const depth = rows * S;
		const centerZ = row * S + depth / 2;
		const count = length / BRIDGE.plankStuds;
		for (let i = 0; i < count; i++) {
			const tone = chance(col + i, row, 91);
			const color = tone < 0.33 ? PALETTE.plankDark : tone < 0.66 ? PALETTE.plank : PALETTE.plankLight;
			const plank = makePart(
				this.folder,
				new Vector3(BRIDGE.plankStuds - 0.12, 0.4, depth - chance(col + i, row, 92) * 0.7),
				new Vector3(x0 + (i + 0.5) * BRIDGE.plankStuds, BRIDGE.deckTop - 0.2, centerZ),
				color,
			);
			plank.CastShadow = true;
		}
		// Перила выше тумана: каждый пролёт прячется вместе со своей клеткой.
		for (const side of [-1, 1]) {
			const z = centerZ + side * (depth / 2 - 0.3);
			const railRow = side < 0 ? row : row + rows - 1;
			for (let i = 0; i < cols; i++) {
				const first = i === 0;
				const last = i === cols - 1;
				const left = first ? x0 : (col + i) * S;
				const right = last ? x0 + length : (col + i + 1) * S;
				const railSize = new Vector3(right - left, 0.3, 0.35);
				const parts = [this.bridgePart(railSize, (left + right) / 2, BRIDGE.railHeight, z, PALETTE.plankLight)];
				const posts = last ? [left + 0.3, right - 0.3] : [left + 0.3];
				for (const x of posts) {
					// Опора уходит до самого русла.
					const size = new Vector3(0.6, BRIDGE.railHeight + BRIDGE.postDepth + 0.3, 0.6);
					parts.push(this.bridgePart(size, x, (BRIDGE.railHeight + 0.3 - BRIDGE.postDepth) / 2, z, PALETTE.plankDark));
				}
				this.addToCell(col + i, railRow, parts);
			}
		}
	}

	private bridgePart(size: Vector3, x: number, y: number, z: number, color: Color3): Part {
		const part = makePart(undefined, size, new Vector3(x, y, z), color);
		part.CastShadow = true;
		return part;
	}

	/** Равнина за построенной землёй: у горизонта не должно быть обрыва. */
	private buildFarPlane(): void {
		const margin = SCENERY.marginTiles * S;
		const reach = 1024;
		const width = MAP_STUDS.width + margin * 2;
		const depth = MAP_STUDS.depth + margin * 2;
		const centerX = MAP_STUDS.width / 2;
		const centerZ = MAP_STUDS.depth / 2;
		// Плиты толстые, до подложки под картой: между ними не остаётся щели, в которую видно небо.
		const thick = FAR_TOP - UNDERLAY_TOP;
		const plate = (sizeX: number, sizeZ: number, x: number, z: number) =>
			makePart(this.folder, new Vector3(sizeX, thick, sizeZ), new Vector3(x, FAR_TOP - thick / 2, z), PALETTE.farGrass);
		for (const side of [-1, 1]) {
			const z = centerZ + (side * (depth + reach)) / 2;
			// Углы — отдельные плиты: деталь длиннее 2048 стадов движок обрежет.
			plate(width, reach, centerX, z);
			for (const corner of [-1, 1]) plate(reach, reach, centerX + (corner * (width + reach)) / 2, z);
			plate(reach, depth, centerX + (side * (width + reach)) / 2, centerZ);
		}
		// Под самой картой: движок дорисовывает воксели не сразу, и без подложки сквозь землю видно небо.
		const under = new Vector3(width, 1, depth);
		makePart(this.folder, under, new Vector3(centerX, UNDERLAY_TOP - 0.5, centerZ), PALETTE.farGrass);
	}

	/** Terrain не построился: плоская трава и вода, чтобы партия шла не над пустотой. */
	private buildPlainGround(): void {
		const margin = SCENERY.marginTiles * S;
		const river = MAP_LAYOUT.river;
		const depth = MAP_STUDS.depth + margin * 2;
		const centerZ = MAP_STUDS.depth / 2;
		const strip = (from: number, to: number, top: number, color: Color3) =>
			makePart(this.folder, new Vector3(to - from, 1, depth), new Vector3((from + to) / 2, top - 0.5, centerZ), color);
		const riverFrom = river.col * S;
		const riverTo = (river.col + river.cols) * S;
		strip(-margin, riverFrom, 0, PALETTE.farGrass);
		strip(riverTo, MAP_STUDS.width + margin, 0, PALETTE.farGrass);
		strip(riverFrom, riverTo, WATER_LEVEL, PALETTE.water);
	}
}

function uniform(scale: number): Vector3 {
	return new Vector3(scale, scale, scale);
}

function setShown(part: BasePart, share: number): void {
	part.Transparency = 1 - share;
	const glint = part.FindFirstChildOfClass("ParticleEmitter");
	if (glint !== undefined) glint.Enabled = share > 0;
}

/** Редкие искорки на самородках. */
function addGlint(part: BasePart): void {
	const glint = new Instance("ParticleEmitter");
	glint.Texture = "rbxasset://textures/particles/sparkles_main.dds";
	glint.Color = new ColorSequence(Color3.fromRGB(255, 236, 150));
	glint.LightEmission = 1;
	glint.Rate = 1.5;
	glint.Lifetime = new NumberRange(0.5, 0.9);
	glint.Speed = new NumberRange(0.2, 0.6);
	glint.Size = new NumberSequence([
		new NumberSequenceKeypoint(0, 0),
		new NumberSequenceKeypoint(0.5, 0.7),
		new NumberSequenceKeypoint(1, 0),
	]);
	glint.Parent = part;
}

/** Запасной вид, если меш не загрузился. Мелкий декор просто не рисуется. */
function fallbackParts(model: SceneryModel, x: number, y: number, z: number): BasePart[] {
	if (model === "rock" || model === "rockPile") {
		return [makePart(undefined, new Vector3(1.4, 0.8, 1.2), new Vector3(x, y + 0.4, z), PALETTE.rock)];
	}
	if (
		model !== "treeFir" &&
		model !== "treeOval" &&
		model !== "treeRound" &&
		model !== "saplingsFir" &&
		model !== "saplingsOval"
	) {
		return [];
	}
	return [
		makePart(undefined, new Vector3(0.7, 2.4, 0.7), new Vector3(x, y + 1.2, z), PALETTE.trunk),
		makePart(undefined, new Vector3(3.4, 3.4, 3.4), new Vector3(x, y + 3.4, z), PALETTE.canopy, Enum.PartType.Ball),
	];
}

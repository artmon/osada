// Земля и вода из вокселей Terrain (спека `roblox-grafika.md` §5). Воксель — 4 стада, ровно
// клетка карты. Вид земли задают слоты материалов: один рисованный узор, у каждого вида свой тон.

import { WORLD } from "game/constants";
import { VIEW } from "../shared/cameraMath";
import { GROUND, groundAt, groundHeight, isRiverCol, SCENERY, WATER_LEVEL } from "../shared/scenery";

const MaterialService = game.GetService("MaterialService");
const Workspace = game.GetService("Workspace");

const LOG = "[Osada]";
const VOXEL = 4;
/** Имя варианта материала из `default.project.json`. */
const VARIANT = "OsadaGround";
/** Слоты 2–22 заняты стандартными материалами. */
const FIRST_SLOT = 30;
/** Низ земли и число слоёв: хватает и на русло, и на холмы за краем. */
const BOTTOM = -12;
const LAYERS = 6;
const RIVER_BED = -4;
/** Полос карты за один заход: между ними кадр, чтобы загрузка не подвисала. */
const CHUNK_COLS = 24;

const TINTS: Record<number, Color3> = {
	[GROUND.grass]: Color3.fromRGB(132, 184, 76),
	[GROUND.grassLight]: Color3.fromRGB(152, 200, 86),
	[GROUND.grassDark]: Color3.fromRGB(112, 168, 70),
	[GROUND.forest]: Color3.fromRGB(88, 138, 62),
	[GROUND.path]: Color3.fromRGB(206, 168, 116),
	[GROUND.sand]: Color3.fromRGB(236, 214, 158),
	[GROUND.river]: Color3.fromRGB(196, 180, 136),
};

/** Методов слотов ещё нет в типах roblox-ts. */
interface SlotTerrain {
	SetMaterialSlot(this: SlotTerrain, slot: number, material: Enum.Material, variant: string, color: Color3): void;
	WriteVoxelChannels(this: SlotTerrain, region: Region3, resolution: number, channels: object): void;
}

/**
 * Заполненность вокселя, при которой гладкая поверхность ложится на высоту `height`
 * (замер в Studio: слой с низом `floorY` даёт высоту `floorY + 2 + 4 × заполненность`).
 */
function occupancyFor(height: number, floorY: number): number {
	return math.clamp((height - floorY - VOXEL / 2) / VOXEL, 0, 1);
}

/** То же для воды: её поверхность — `floorY + 4 × заполненность` (замер в Studio), без сдвига земли. */
function waterOccupancyFor(height: number, floorY: number): number {
	return math.clamp((height - floorY) / VOXEL, 0, 1);
}

function setupMaterials(terrain: Terrain): void {
	const slots = terrain as unknown as SlotTerrain;
	const variant = MaterialService.WaitForChild(VARIANT, 5);
	if (variant === undefined) warn(`${LOG} нет материала ${VARIANT}: земля без рисунка`);
	for (const [kind, color] of pairs(TINTS)) {
		slots.SetMaterialSlot(FIRST_SLOT + kind, Enum.Material.Ground, variant !== undefined ? VARIANT : "", color);
	}
	terrain.WaterColor = Color3.fromRGB(64, 164, 214);
	terrain.WaterTransparency = 0.25;
	terrain.WaterReflectance = 0.05;
	terrain.WaterWaveSize = 0.08;
	terrain.WaterWaveSpeed = 8;
}

/** Полоса карты: столбцы `fromCol`…`toCol` (не включая) на всю глубину вместе с полями. */
function writeStrip(terrain: Terrain, fromCol: number, toCol: number): void {
	const fromRow = -SCENERY.marginTiles;
	const rows = WORLD.rows + SCENERY.marginTiles * 2;
	const materials: number[][][] = [];
	const solids: number[][][] = [];
	const liquids: number[][][] = [];
	for (let col = fromCol; col < toCol; col++) {
		const materialCol: number[][] = [];
		const solidCol: number[][] = [];
		const liquidCol: number[][] = [];
		for (let layer = 0; layer < LAYERS; layer++) {
			materialCol.push(table.create(rows, 0));
			solidCol.push(table.create(rows, 0));
			liquidCol.push(table.create(rows, 0));
		}
		const river = isRiverCol(col);
		// Вода заходит под берег, иначе у кромки видна щель.
		const wet = isRiverCol(col, 1);
		for (let r = 0; r < rows; r++) {
			const row = fromRow + r;
			const slot = FIRST_SLOT + groundAt(col, row);
			const height = river ? RIVER_BED : groundHeight(col, row);
			for (let layer = 0; layer < LAYERS; layer++) {
				const floorY = BOTTOM + layer * VOXEL;
				const solid = occupancyFor(height, floorY);
				if (solid > 0) {
					materialCol[layer][r] = slot;
					solidCol[layer][r] = solid;
				}
				if (wet && solid < 1) liquidCol[layer][r] = waterOccupancyFor(WATER_LEVEL, floorY);
			}
		}
		materials.push(materialCol);
		solids.push(solidCol);
		liquids.push(liquidCol);
	}
	const region = new Region3(
		new Vector3(fromCol * VOXEL, BOTTOM, fromRow * VOXEL),
		new Vector3(toCol * VOXEL, BOTTOM + LAYERS * VOXEL, (fromRow + rows) * VOXEL),
	);
	(terrain as unknown as SlotTerrain).WriteVoxelChannels(region, VOXEL, {
		SolidMaterialIndex: materials,
		SolidOccupancy: solids,
		LiquidOccupancy: liquids,
	});
}

/** Построить землю; ждёт между полосами. */
export function buildGroundAsync(): void {
	assert(VIEW.studsPerTile === VOXEL, "клетка карты должна совпадать с вокселем");
	const startedAt = os.clock();
	const terrain = Workspace.Terrain;
	setupMaterials(terrain);
	const lastCol = WORLD.cols + SCENERY.marginTiles;
	// Сначала сама карта, потом окрестности.
	const starts: number[] = [];
	for (let col = 0; col < WORLD.cols; col += CHUNK_COLS) starts.push(col);
	for (let col = WORLD.cols; col < lastCol; col += CHUNK_COLS) starts.push(col);
	for (let col = -SCENERY.marginTiles; col < 0; col += CHUNK_COLS) starts.push(col);
	for (const start of starts) {
		const limit = start < 0 ? 0 : start < WORLD.cols ? WORLD.cols : lastCol;
		writeStrip(terrain, start, math.min(limit, start + CHUNK_COLS));
		task.wait();
	}
	print(`${LOG} земля построена за ${math.round((os.clock() - startedAt) * 1000)} мс`);
}

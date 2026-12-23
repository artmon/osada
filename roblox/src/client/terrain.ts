// Местность: строится кодом один раз по MAP_LAYOUT (спека §6.1).

import { MAP_LAYOUT, WORLD } from "game/constants";
import { MAP_STUDS, VIEW } from "../shared/cameraMath";
import { makePart, PALETTE } from "./parts";

const S = VIEW.studsPerTile;

/** Плита тумана накрывает 2×2 клетки; декор привязан к плите, чтобы прятаться вместе с ней. */
export const FOG_PLATE_TILES = 2;
export const FOG_PLATE_COLS = WORLD.cols / FOG_PLATE_TILES;
export const FOG_PLATE_ROWS = WORLD.rows / FOG_PLATE_TILES;

export function plateIndexOfTile(col: number, row: number): number {
	return math.floor(row / FOG_PLATE_TILES) * FOG_PLATE_COLS + math.floor(col / FOG_PLATE_TILES);
}

export interface Terrain {
	/** Декор (деревья, жилы) по индексу плиты тумана. */
	sceneryByPlate: Map<number, BasePart[]>;
}

function addScenery(terrain: Terrain, col: number, row: number, part: BasePart): void {
	const index = plateIndexOfTile(col, row);
	let list = terrain.sceneryByPlate.get(index);
	if (list === undefined) {
		list = [];
		terrain.sceneryByPlate.set(index, list);
	}
	list.push(part);
}

export function buildTerrain(parent: Instance): Terrain {
	const folder = new Instance("Folder");
	folder.Name = "Terrain";
	folder.Parent = parent;

	const terrain: Terrain = { sceneryByPlate: new Map<number, BasePart[]>() };
	const width = MAP_STUDS.width;
	const depth = MAP_STUDS.depth;

	// Подложка намного шире карты (у края карты за ней не видно неба) и того же цвета, что
	// неразведанный туман: всё за краем читается как «темнота». Верх травы — y = 0.
	makePart(folder, new Vector3(2048, 1, 2048), new Vector3(width / 2, -1.2, depth / 2), PALETTE.fog);
	makePart(folder, new Vector3(width, 1, depth), new Vector3(width / 2, -0.5, depth / 2), PALETTE.grass);

	const river = MAP_LAYOUT.river;
	makePart(
		folder,
		new Vector3(river.cols * S, 0.2, depth),
		new Vector3((river.col + river.cols / 2) * S, 0.05, depth / 2),
		PALETTE.water,
	);

	for (const bridge of MAP_LAYOUT.bridges) {
		makePart(
			folder,
			new Vector3(bridge.cols * S + 1, 0.3, bridge.rows * S),
			new Vector3((bridge.col + bridge.cols / 2) * S, 0.2, (bridge.row + bridge.rows / 2) * S),
			PALETTE.bridge,
		);
	}

	for (const forest of MAP_LAYOUT.forests) {
		makePart(
			folder,
			new Vector3(forest.cols * S, 0.1, forest.rows * S),
			new Vector3((forest.col + forest.cols / 2) * S, 0.05, (forest.row + forest.rows / 2) * S),
			PALETTE.forestFloor,
		);
		for (let row = forest.row; row < forest.row + forest.rows; row++) {
			for (let col = forest.col; col < forest.col + forest.cols; col++) {
				// Детерминированный разброс, чтобы лес не выглядел сеткой.
				const jitterX = (((col * 7 + row * 13) % 5) / 5 - 0.4) * 1.4;
				const jitterZ = (((col * 11 + row * 3) % 5) / 5 - 0.4) * 1.4;
				const scale = 0.85 + ((col * 5 + row * 7) % 4) * 0.1;
				const x = (col + 0.5) * S + jitterX;
				const z = (row + 0.5) * S + jitterZ;
				const trunk = makePart(folder, new Vector3(0.7, 2.4 * scale, 0.7), new Vector3(x, 1.2 * scale, z), PALETTE.trunk);
				const canopy = makePart(
					folder,
					new Vector3(3.4 * scale, 3.4 * scale, 3.4 * scale),
					new Vector3(x, 3.4 * scale, z),
					(col + row) % 2 === 0 ? PALETTE.canopy : PALETTE.canopyDark,
					Enum.PartType.Ball,
				);
				addScenery(terrain, col, row, trunk);
				addScenery(terrain, col, row, canopy);
			}
		}
	}

	for (const vein of MAP_LAYOUT.veins) {
		const x = (vein.col + 0.5) * S;
		const z = (vein.row + 0.5) * S;
		const rock = makePart(folder, new Vector3(3.2, 1.2, 3.2), new Vector3(x, 0.6, z), PALETTE.rock);
		const nugget = makePart(folder, new Vector3(2, 1.4, 2), new Vector3(x, 1.5, z), PALETTE.gold);
		nugget.Material = Enum.Material.Metal;
		nugget.Orientation = new Vector3(0, 45, 0);
		addScenery(terrain, vein.col, vein.row, rock);
		addScenery(terrain, vein.col, vein.row, nugget);
	}

	return terrain;
}

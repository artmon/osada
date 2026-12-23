// Туман войны плитами 2×2 клетки (спека §6.2, вариант «б»): меняется только прозрачность
// изменившихся плит. Плиты лежат у земли; декор неразведанных плит прячется.

import { FOG_STATE, fogStateAt, type FogGrid } from "game/fog";
import { VIEW } from "../shared/cameraMath";
import { makePart, PALETTE } from "./parts";
import { FOG_PLATE_COLS, FOG_PLATE_ROWS, FOG_PLATE_TILES, type Terrain } from "./terrain";

const PLATE_Y = 0.55;
/** Прозрачность плиты по состоянию: не разведано / разведано / видимо. */
const TRANSPARENCY = [0, 0.55, 1];

export class FogView {
	private plates: Part[] = [];
	/** Последнее применённое состояние каждой плиты; -1 — ещё не применялось. */
	private states: number[] = [];

	constructor(
		parent: Instance,
		private terrain: Terrain,
	) {
		const folder = new Instance("Folder");
		folder.Name = "Fog";
		folder.Parent = parent;
		const size = FOG_PLATE_TILES * VIEW.studsPerTile;
		for (let row = 0; row < FOG_PLATE_ROWS; row++) {
			for (let col = 0; col < FOG_PLATE_COLS; col++) {
				const plate = makePart(
					folder,
					new Vector3(size, 0.1, size),
					new Vector3((col + 0.5) * size, PLATE_Y, (row + 0.5) * size),
					PALETTE.fog,
				);
				this.plates.push(plate);
				this.states.push(-1);
			}
		}
	}

	/** Всё закрыть (новый матч). */
	reset(): void {
		for (let i = 0; i < this.plates.size(); i++) this.setPlate(i, FOG_STATE.Unknown);
	}

	/** Привести плиты к сетке тумана. Возвращает число изменившихся плит. */
	apply(grid: FogGrid): number {
		let changed = 0;
		for (let row = 0; row < FOG_PLATE_ROWS; row++) {
			for (let col = 0; col < FOG_PLATE_COLS; col++) {
				// Плита показывает лучшее состояние из своих клеток: скрытые сущности сервер не шлёт.
				let state = 0;
				for (let dr = 0; dr < FOG_PLATE_TILES; dr++) {
					for (let dc = 0; dc < FOG_PLATE_TILES; dc++) {
						const cell = fogStateAt(grid, col * FOG_PLATE_TILES + dc, row * FOG_PLATE_TILES + dr);
						if (cell > state) state = cell;
					}
				}
				if (this.setPlate(row * FOG_PLATE_COLS + col, state)) changed++;
			}
		}
		return changed;
	}

	private setPlate(index: number, state: number): boolean {
		if (this.states[index] === state) return false;
		this.states[index] = state;
		this.plates[index].Transparency = TRANSPARENCY[state];
		const scenery = this.terrain.sceneryByPlate.get(index);
		if (scenery !== undefined) {
			const hidden = state === FOG_STATE.Unknown ? 1 : 0;
			for (const part of scenery) part.Transparency = hidden;
		}
		return true;
	}
}

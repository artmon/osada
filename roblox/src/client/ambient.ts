// Живые мелочи (спека `roblox-grafika.md` §5.1): пена и штрихи на реке, бабочки, птицы. Где что и как
// движется — `shared/ambientModel.ts`; здесь детали и отсев того, чего в кадре нет.

import {
	AMBIENT,
	birdSlot,
	butterflyAt,
	flowerSpots,
	foamSpots,
	foamX,
	RIVER,
	streams,
	streamZ,
	wave,
	type FlowerSpot,
	type FoamSpot,
	type Offset3,
	type Stream,
} from "../shared/ambientModel";
import { crossedPhase } from "../shared/fxModel";
import { WATER_LEVEL } from "../shared/scenery";
import { makePart } from "./parts";
import type { TerrainView } from "./terrain";

const Workspace = game.GetService("Workspace");

const PARKED = new CFrame(0, -700, 0);
const FLAT = CFrame.Angles(0, 0, math.pi / 2);
/** Пена и штрихи лежат на воде: выше — висели бы, ниже — их скрывала бы рябь. */
const FOAM_Y = WATER_LEVEL + 0.14;
const STREAM_Y = WATER_LEVEL + 0.05;
const VIEW_MARGIN = 4;
/** Бабочка ищет новый цветок, если прежний ушёл из кадра, но не чаще. */
const REHOME_SEC = 1.5;
/** За сколько секунд бабочка перелетает к новому цветку. */
const FLY_SEC = 1.2;
const FLAP_HZ = 7;
const BIRD_FLAP_HZ = 2.6;

const COLORS = {
	foam: Color3.fromRGB(238, 250, 255),
	/** Непрозрачный: полупрозрачное рисовалось бы поверх тумана. */
	stream: Color3.fromRGB(164, 226, 244),
	bird: Color3.fromRGB(246, 246, 244),
	birdWing: Color3.fromRGB(214, 220, 226),
} as const;

/** Без синего и красного: это цвета сторон. */
const BUTTERFLY_COLORS = [
	Color3.fromRGB(255, 168, 56),
	Color3.fromRGB(255, 250, 236),
	Color3.fromRGB(196, 130, 240),
	Color3.fromRGB(255, 226, 92),
];

interface Butterfly {
	wings: [Part, Part];
	seed: number;
	home: Vector3 | undefined;
	/** Цветок, над которым порхает: его могут застроить. */
	flower: FlowerSpot | undefined;
	from: Vector3;
	homeSinceSec: number;
	checkAtSec: number;
	last: Vector3;
}

interface Bird {
	body: Part;
	wings: [Part, Part];
	back: number;
	side: number;
	phase: number;
}

export class AmbientView {
	private folder: Folder;
	private foam: { part: Part; spot: FoamSpot }[] = [];
	private streams: { part: Part; stream: Stream }[] = [];
	private flowers: FlowerSpot[] = flowerSpots();
	private butterflies: Butterfly[] = [];
	private birds: Bird[] = [];
	/** Стая в полёте: откуда, куда и когда вылетела. */
	private flight: { from: Vector3; heading: CFrame; distance: number; startSec: number } | undefined;
	private prevSec: number | undefined;
	private butterflyLimit: number = AMBIENT.butterflies;
	private offset: Offset3 = { x: 0, y: 0, z: 0 };
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];

	constructor(
		parent: Instance,
		private terrain: TerrainView,
	) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Ambient";
		this.folder.Parent = parent;
		for (const spot of foamSpots()) {
			const size = new Vector3(0.1, spot.radius * 2, spot.radius * 2);
			const part = makePart(this.folder, size, Vector3.zero, COLORS.foam, Enum.PartType.Cylinder);
			part.CFrame = new CFrame(foamX(spot, 0), FOAM_Y, spot.z).mul(FLAT);
			this.foam.push({ part, spot });
		}
		for (const stream of streams()) {
			const part = makePart(this.folder, new Vector3(0.2, 0.06, stream.length), Vector3.zero, COLORS.stream);
			part.Position = new Vector3(stream.x, STREAM_Y, streamZ(stream, 0));
			this.streams.push({ part, stream });
		}
		for (let i = 0; i < AMBIENT.butterflies; i++) this.butterflies.push(this.createButterfly(i));
		for (let i = 0; i < AMBIENT.birds; i++) this.birds.push(this.createBird(i));
	}

	/** Слабое устройство: бабочек меньше. */
	setReduced(reduced: boolean): void {
		this.butterflyLimit = reduced ? AMBIENT.butterfliesReduced : AMBIENT.butterflies;
		for (let i = this.butterflyLimit; i < this.butterflies.size(); i++) this.park(this.butterflies[i]);
	}

	/** Новая партия: бабочки ищут цветы заново, стая улетает. */
	reset(): void {
		for (const item of this.butterflies) this.park(item);
		this.landBirds();
		this.prevSec = undefined;
	}

	update(nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		this.moveRiver(nowSec, viewMin, viewMax);
		for (let i = 0; i < this.butterflyLimit; i++) this.moveButterfly(this.butterflies[i], nowSec, viewMin, viewMax);
		this.moveBirds(nowSec, viewMin, viewMax);
		this.prevSec = nowSec;
		if (this.moveParts.isEmpty()) return;
		Workspace.BulkMoveTo(this.moveParts, this.moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
		this.moveParts.clear();
		this.moveFrames.clear();
	}

	private move(part: BasePart, frame: CFrame): void {
		this.moveParts.push(part);
		this.moveFrames.push(frame);
	}

	private moveRiver(nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		if (viewMax.X < RIVER.left - VIEW_MARGIN || viewMin.X > RIVER.right + VIEW_MARGIN) return;
		const near = viewMin.Y - VIEW_MARGIN;
		const far = viewMax.Y + VIEW_MARGIN;
		for (const { part, spot } of this.foam) {
			if (spot.z < near || spot.z > far) continue;
			this.move(part, new CFrame(foamX(spot, nowSec), FOAM_Y, spot.z).mul(FLAT));
		}
		for (const { part, stream } of this.streams) {
			this.move(part, new CFrame(stream.x, STREAM_Y, streamZ(stream, nowSec)));
		}
	}

	// --- Бабочки ------------------------------------------------------------------------------

	private createButterfly(index: number): Butterfly {
		const color = BUTTERFLY_COLORS[index % BUTTERFLY_COLORS.size()];
		const wing = () => {
			const part = makePart(this.folder, new Vector3(0.62, 0.05, 0.74), Vector3.zero, color);
			part.CFrame = PARKED;
			return part;
		};
		return {
			wings: [wing(), wing()],
			seed: index + 1,
			home: undefined,
			flower: undefined,
			from: Vector3.zero,
			homeSinceSec: 0,
			checkAtSec: 0,
			last: Vector3.zero,
		};
	}

	private park(item: Butterfly): void {
		item.home = undefined;
		item.flower = undefined;
		item.checkAtSec = 0;
		for (const wing of item.wings) wing.CFrame = PARKED;
	}

	private moveButterfly(item: Butterfly, nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		if (nowSec >= item.checkAtSec) {
			item.checkAtSec = nowSec + REHOME_SEC;
			this.rehome(item, nowSec, viewMin, viewMax);
		}
		if (item.home !== undefined) this.flutter(item, item.home, nowSec);
	}

	/** Прежний цветок ушёл из кадра или застроен — выбрать новый. */
	private rehome(item: Butterfly, nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		if (item.flower !== undefined && this.isFlowerGood(item.flower, viewMin, viewMax)) return;
		const spot = this.pickFlower(viewMin, viewMax);
		if (spot === undefined) {
			if (item.home !== undefined) this.park(item);
			return;
		}
		const target = new Vector3(spot.x, 0, spot.z);
		// Издалека не летит, а появляется на месте: через всю карту это была бы пуля.
		const home = item.home;
		item.from = home !== undefined && home.sub(target).Magnitude < 30 ? home : target;
		item.home = target;
		item.flower = spot;
		item.homeSinceSec = nowSec;
	}

	/** Полёт вокруг цветка (или к нему, если он новый). */
	private flutter(item: Butterfly, home: Vector3, nowSec: number): void {
		const share = math.min(1, (nowSec - item.homeSinceSec) / FLY_SEC);
		const base = item.from.Lerp(home, share * share * (3 - 2 * share));
		butterflyAt(item.seed, nowSec, this.offset);
		const position = base.add(new Vector3(this.offset.x, this.offset.y, this.offset.z));
		const ahead = position.sub(item.last);
		item.last = position;
		const flat = new Vector3(ahead.X, 0, ahead.Z);
		const facing = flat.Magnitude > 0.001 ? CFrame.lookAt(position, position.add(flat)) : new CFrame(position);
		const flap = 0.5 + 0.75 * wave(nowSec * FLAP_HZ + item.seed * 0.31);
		this.move(item.wings[0], facing.mul(CFrame.Angles(0, 0, flap)).mul(new CFrame(0.33, 0, 0)));
		this.move(item.wings[1], facing.mul(CFrame.Angles(0, 0, -flap)).mul(new CFrame(-0.33, 0, 0)));
	}

	/** Цветок в кадре, разведан и не застроен. */
	private isFlowerGood(spot: FlowerSpot, viewMin: Vector2, viewMax: Vector2): boolean {
		if (spot.x < viewMin.X || spot.x > viewMax.X || spot.z < viewMin.Y || spot.z > viewMax.Y) return false;
		return this.terrain.isPropShown(spot.col, spot.row);
	}

	/** Случайный подходящий цветок. */
	private pickFlower(viewMin: Vector2, viewMax: Vector2): FlowerSpot | undefined {
		let picked: FlowerSpot | undefined;
		let seen = 0;
		for (const spot of this.flowers) {
			if (!this.isFlowerGood(spot, viewMin, viewMax)) continue;
			seen++;
			if (math.random() * seen < 1) picked = spot;
		}
		return picked;
	}

	// --- Птицы --------------------------------------------------------------------------------

	private createBird(index: number): Bird {
		const make = (size: Vector3, color: Color3) => {
			const part = makePart(this.folder, size, Vector3.zero, color);
			part.CFrame = PARKED;
			part.CastShadow = true;
			return part;
		};
		const slot = birdSlot(index);
		return {
			body: make(new Vector3(0.42, 0.36, 1.5), COLORS.bird),
			wings: [
				make(new Vector3(1.5, 0.08, 0.66), COLORS.birdWing),
				make(new Vector3(1.5, 0.08, 0.66), COLORS.birdWing),
			],
			back: slot.back,
			side: slot.side,
			phase: index * 0.23,
		};
	}

	private landBirds(): void {
		this.flight = undefined;
		for (const bird of this.birds) {
			bird.body.CFrame = PARKED;
			for (const wing of bird.wings) wing.CFrame = PARKED;
		}
	}

	private moveBirds(nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		if (this.flight === undefined) {
			if (!crossedPhase(this.prevSec ?? nowSec, nowSec, AMBIENT.flockEverySec, 0, 0.3)) return;
			// Наискосок через середину кадра, начало и конец — за его краем.
			const center = new Vector3((viewMin.X + viewMax.X) / 2, AMBIENT.flockHeight, (viewMin.Y + viewMax.Y) / 2);
			const reach = viewMax.sub(viewMin).Magnitude / 2 + 20;
			const heading = CFrame.Angles(0, math.random() * math.pi * 2, 0);
			const from = center.sub(heading.LookVector.mul(reach));
			this.flight = { from, heading, distance: reach * 2, startSec: nowSec };
		}
		const flight = this.flight;
		const flown = (nowSec - flight.startSec) * AMBIENT.flockStudsPerSec;
		if (flown > flight.distance) {
			this.landBirds();
			return;
		}
		const lead = flight.heading.add(flight.from.add(flight.heading.LookVector.mul(flown)));
		for (const bird of this.birds) {
			const beat = wave(nowSec * BIRD_FLAP_HZ + bird.phase);
			const body = lead.mul(new CFrame(bird.side, beat * 0.18, bird.back));
			const flap = 0.12 + beat * 0.5;
			this.move(bird.body, body);
			this.move(bird.wings[0], body.mul(CFrame.Angles(0, 0, flap)).mul(new CFrame(0.85, 0, 0)));
			this.move(bird.wings[1], body.mul(CFrame.Angles(0, 0, -flap)).mul(new CFrame(-0.85, 0, 0)));
		}
	}
}

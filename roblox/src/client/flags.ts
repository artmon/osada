// Флаги на ветру (спека `roblox-grafika.md` §5.1): древко и полотнище из звеньев. Одни и те же флаги
// у построек и у занятых жил; двигает их один общий проход за кадр.

import { AMBIENT, flagBend } from "../shared/ambientModel";
import { makePart, PALETTE } from "./parts";

const Workspace = game.GetService("Workspace");

/** Размеры флага масштаба 1, стады. */
const POLE = { height: 1.9, thick: 0.14 } as const;
const CLOTH = { length: 2, height: 0.95, thick: 0.07 } as const;
/** К краю полотнище сужается вдвое и чуть провисает. */
const TAPER = 0.5;
const DROOP = 0.035;
/** Звенья чуть длиннее шага: на изгибе не видно щелей. */
const OVERLAP = 1.12;
/** Флаг за краем кадра на столько стадов ещё двигается. */
const VIEW_MARGIN = 14;

/** Полосы цвета стороны и светлые: сплошной флаг терялся бы на крыше того же цвета. */
const COLORS = {
	own: Color3.fromRGB(38, 116, 240),
	enemy: Color3.fromRGB(226, 58, 48),
	stripe: Color3.fromRGB(255, 250, 238),
} as const;

export interface Flag {
	pole: Part;
	cloth: Part[];
	/** Верх древка: отсюда идёт полотнище. */
	top: CFrame;
	segment: number;
	phase: number;
	visible: boolean;
	own: boolean | undefined;
}

export class FlagField {
	private folder: Folder;
	private flags = new Set<Flag>();
	private moveParts: BasePart[] = [];
	private moveFrames: CFrame[] = [];

	constructor(parent: Instance) {
		this.folder = new Instance("Folder");
		this.folder.Name = "Flags";
		this.folder.Parent = parent;
	}

	/** Поставить флаг; `base` — низ древка, `poleHeight` — если древко нужно выше обычного. */
	add(base: Vector3, size: number, own: boolean, poleHeight = POLE.height * size): Flag {
		const thick = POLE.thick * math.max(1, size);
		const pole = makePart(
			this.folder,
			new Vector3(thick, poleHeight, thick),
			base.add(new Vector3(0, poleHeight / 2, 0)),
			PALETTE.woodDark,
		);
		const cloth: Part[] = [];
		const segment = (CLOTH.length * size) / AMBIENT.flagSegments;
		for (let i = 0; i < AMBIENT.flagSegments; i++) {
			const height = CLOTH.height * size * (1 - (TAPER * i) / (AMBIENT.flagSegments - 1));
			const part = makePart(this.folder, new Vector3(segment * OVERLAP, height, CLOTH.thick), base, COLORS.own);
			part.CastShadow = true;
			cloth.push(part);
		}
		const flag: Flag = {
			pole,
			cloth,
			top: new CFrame(base.add(new Vector3(0, poleHeight - (CLOTH.height * size) / 2, 0))).mul(
				CFrame.Angles(0, AMBIENT.windYaw, 0),
			),
			segment,
			// Соседние флаги полощутся вразнобой.
			phase: (base.X * 0.13 + base.Z * 0.29) % 1,
			visible: true,
			own: undefined,
		};
		this.paint(flag, own);
		this.flags.add(flag);
		this.place(flag, os.clock());
		this.flush();
		return flag;
	}

	remove(flag: Flag): void {
		this.flags.delete(flag);
		flag.pole.Destroy();
		for (const part of flag.cloth) part.Destroy();
	}

	paint(flag: Flag, own: boolean): void {
		if (flag.own === own) return;
		flag.own = own;
		for (let i = 0; i < flag.cloth.size(); i++) {
			flag.cloth[i].Color = i % 2 === 1 ? COLORS.stripe : own ? COLORS.own : COLORS.enemy;
		}
	}

	/** Насколько флаг виден: 0…1. */
	setShown(flag: Flag, share: number): void {
		flag.visible = share > 0;
		flag.pole.Transparency = 1 - share;
		for (const part of flag.cloth) part.Transparency = 1 - share;
	}

	/** Каждый кадр: качнуть флаги, попавшие в кадр. */
	update(nowSec: number, viewMin: Vector2, viewMax: Vector2): void {
		for (const flag of this.flags) {
			if (!flag.visible) continue;
			const at = flag.top.Position;
			if (at.X < viewMin.X - VIEW_MARGIN || at.X > viewMax.X + VIEW_MARGIN) continue;
			if (at.Z < viewMin.Y - VIEW_MARGIN || at.Z > viewMax.Y + VIEW_MARGIN) continue;
			this.place(flag, nowSec);
		}
		this.flush();
	}

	private place(flag: Flag, nowSec: number): void {
		let joint = flag.top;
		for (let i = 0; i < flag.cloth.size(); i++) {
			joint = joint.mul(CFrame.Angles(0, flagBend(i, nowSec, flag.phase), -DROOP));
			this.moveParts.push(flag.cloth[i]);
			this.moveFrames.push(joint.mul(new CFrame(flag.segment / 2, 0, 0)));
			joint = joint.mul(new CFrame(flag.segment, 0, 0));
		}
	}

	private flush(): void {
		if (this.moveParts.isEmpty()) return;
		Workspace.BulkMoveTo(this.moveParts, this.moveFrames, Enum.BulkMoveMode.FireCFrameChanged);
		this.moveParts.clear();
		this.moveFrames.clear();
	}
}

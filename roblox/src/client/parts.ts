// Общие помощники для деталей мира: всё закреплено, без физики и столкновений (спека §6.1).

export const PALETTE = {
	/** Местность на миникарте. */
	grass: Color3.fromRGB(96, 138, 72),
	canopyDark: Color3.fromRGB(38, 86, 46),
	water: Color3.fromRGB(58, 112, 168),
	bridge: Color3.fromRGB(140, 104, 64),
	/** Равнина у горизонта, тон травы Terrain на свету. */
	farGrass: Color3.fromRGB(118, 162, 70),
	trunk: Color3.fromRGB(94, 66, 42),
	canopy: Color3.fromRGB(46, 102, 52),
	plank: Color3.fromRGB(176, 122, 80),
	plankDark: Color3.fromRGB(148, 98, 64),
	plankLight: Color3.fromRGB(198, 146, 98),
	gold: Color3.fromRGB(232, 190, 64),
	rock: Color3.fromRGB(112, 108, 100),
	stone: Color3.fromRGB(150, 146, 138),
	stoneDark: Color3.fromRGB(110, 106, 100),
	wood: Color3.fromRGB(128, 92, 58),
	woodDark: Color3.fromRGB(92, 66, 44),
	woodLight: Color3.fromRGB(168, 132, 88),
	skin: Color3.fromRGB(226, 188, 150),
	hood: Color3.fromRGB(70, 110, 60),
	helmet: Color3.fromRGB(230, 196, 70),
	horse: Color3.fromRGB(110, 76, 50),
	/** Туман: картинка в мире, запасные плиты (темнеют под светом) и миникарта. */
	fogMist: Color3.fromRGB(50, 64, 98),
	fogPlate: Color3.fromRGB(42, 52, 74),
	fogOnMap: Color3.fromRGB(24, 34, 56),
	/** «Свой» всегда синий, соперник — красный. */
	own: Color3.fromRGB(58, 110, 220),
	enemy: Color3.fromRGB(204, 62, 52),
} as const;

export function makePart(
	parent: Instance | undefined,
	size: Vector3,
	position: Vector3,
	color: Color3,
	shape?: Enum.PartType,
): Part {
	const part = new Instance("Part");
	part.Anchored = true;
	part.CanCollide = false;
	part.CanTouch = false;
	part.CanQuery = false;
	part.CastShadow = false;
	part.Material = Enum.Material.SmoothPlastic;
	part.TopSurface = Enum.SurfaceType.Smooth;
	part.BottomSurface = Enum.SurfaceType.Smooth;
	if (shape !== undefined) part.Shape = shape;
	part.Size = size;
	part.Position = position;
	part.Color = color;
	part.Parent = parent;
	return part;
}

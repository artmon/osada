// Единый источник чисел карты, камеры, юнитов, раскладки и визуальных констант.
// Балансовые числа экономики/боя добавляются на следующих этапах
// (спека .claude/siege-rts.md, §4, §5, §7, §10).

import type { BuildingKind, UnitType } from './types';

export type { TilePoint } from './types';

export const SIMULATION = {
  stepSec: 1 / 30,
} as const;

export const INPUT = {
  dragThresholdPx: 5,
} as const;

export const PATHFINDING = {
  flowFieldCacheSize: 8,
  /** С какого числа юнитов с общей целью строится flow field; меньшие группы идут по A*. */
  flowFieldMinGroup: 4,
} as const;

export const WORLD = {
  cols: 120,
  rows: 80,
  tileSize: 32,
  width: 120 * 32,
  height: 80 * 32,
} as const;

export const CAMERA = {
  minZoom: 0.5,
  maxZoom: 2,
  defaultZoom: 1,
  wheelZoomStep: 1.1,
  /** Пикселей прокрутки на один щелчок колеса (для масштабирования к курсору). */
  wheelPxPerNotch: 100,
  /** Пикселей в строке для WheelEvent.deltaMode === DOM_DELTA_LINE (Firefox). */
  wheelLinePx: 16,
  keyZoomStepsPerSec: 8,
  panSpeedPxPerSec: 700,
  edgePanMarginPx: 16,
  edgePanSpeedPxPerSec: 600,
} as const;

export const RENDER = {
  borderWidth: 4,
  hintFontPx: 12,
  unitHpBarWidthPx: 28,
  unitHpBarHeightPx: 4,
  unitHpBarOffsetPx: 8,
  hpMediumRatio: 0.5,
  hpLowRatio: 0.25,
  selectionRectFill: 'rgba(255, 255, 255, 0.08)',
  selectionRectLinePx: 1,
  /** Длительность затухания погибшего юнита/постройки, сек (спека §11, этап 10: падение фигурки). */
  deathFadeSec: 0.4,
  buildingHpBarWidthPx: 40,
  buildingHpBarHeightPx: 4,
  buildingHpBarOffsetPx: 6,
  /** Полоса прогресса стройки: предел ширины (px экрана), доля ширины здания, отступ от низа (px мира). */
  constructionBarMaxWidthPx: 48,
  constructionBarWidthRatio: 0.75,
  constructionBarInsetPx: 4,
  /** Цвета тумана войны (RGBA, спека §9): неизвестно — чёрно, разведано — серо-синий. */
  fogUnknownRgb: [6, 8, 12] as const,
  fogUnknownAlpha: 255,
  fogExploredRgb: [24, 34, 52] as const,
  fogExploredAlpha: 155,
  placementValidFill: 'rgba(34, 197, 94, 0.3)',
  placementInvalidFill: 'rgba(239, 68, 68, 0.3)',
  placementValidStroke: '#22c55e',
  placementInvalidStroke: '#ef4444',
} as const;

export const COLORS = {
  outside: '#14110c',
  border: '#0b0906',
  grid: 'rgba(0, 0, 0, 0.06)',
  hint: 'rgba(255, 255, 255, 0.85)',
  selection: '#ffffff',
  teams: {
    player: '#3b82f6',
    ai: '#ef4444',
  },
  hpBar: {
    background: 'rgba(0, 0, 0, 0.65)',
    high: '#22c55e',
    medium: '#eab308',
    low: '#ef4444',
  },
  vein: '#eab308',
  veinDark: '#a16207',
  terrain: {
    plain: '#6aa349',
    plainAlt: '#669f45',
    plainDry: '#71a84d',
    plainPatchLight: '#8fc05a',
    plainPatchDark: '#4f8736',
    tuft: '#3f7a2c',
    flowers: ['#f6f1dc', '#f4cf4a', '#e98bb0', '#b79bf0'],
    stone: '#9a9a94',
    stoneDark: '#6d6d68',
    forest: '#3f7030',
    forestAlt: '#39672b',
    trunk: '#70472a',
    canopy: '#2f7a34',
    canopyLight: '#49a045',
    canopyDark: '#1f5a2a',
    water: '#3f8fd0',
    waterAlt: '#3987c8',
    waterWave: '#9fd4f4',
    waterDeep: '#2c6fb0',
    shore: '#e3d39b',
    shoreFoam: '#e8f6fb',
    bridge: '#b28350',
    bridgePlank: '#8a5f36',
    bridgeRail: '#5e3d20',
    outline: '#2a1d14',
  },
} as const;

/**
 * Спрайты юнитов (этап 10, `.claude/grafika-i-animatsii.md`): только визуал, на симуляцию не влияет.
 * Фигурки рисуются в «дизайн-пикселях» при клетке `designTilePx`, начало координат — у ног.
 */
export const SPRITES = {
  designTilePx: 32,
  /** Число кадров анимации в атласе. */
  frames: { idle: 2, walk: 6, attack: 4, build: 4 },
  /** Длительность одного цикла анимации, сек. */
  cycleSec: { idle: 1.6, walk: 0.6, attack: 0.7, build: 0.6 },
  /** Ступени масштаба атласа (дизайн-пиксель → пиксели канвы); берётся наименьшая ≥ зум × DPR. */
  atlasScales: [1, 2, 3],
  /** Сколько построенных ступеней атласа держать в памяти (прошлая и текущая). */
  atlasCacheSize: 2,
  /** Зазор между ячейками атласа, px канвы: соседние кадры не «протекают» при сглаживании. */
  atlasPaddingPx: 2,
  /** На сколько ниже центра хитбокса стоят ноги фигурки, px мира: хитбокс приходится на ноги и корпус. */
  footOffsetPx: 7,
  /** Смещение по X (px мира), которое надо накопить, чтобы фигурка развернулась. */
  facingHysteresisPx: 3,
  /** Смещение за шаг симуляции (px мира), с которого юнит считается идущим: мелкие расталкивания не в счёт. */
  moveEpsPx: 0.3,
  /** Сколько секунд после последнего смещения юнит ещё считается идущим (шаг симуляции реже кадра). */
  walkHoldSec: 0.12,
  /** Разброс фазы анимации между юнитами (доля цикла на единицу id), чтобы строй не шагал в ногу. */
  phaseSpreadPerId: 0.37,
  /** Кольцо выделения у ног: отношение к полуширине тени и толщина линии, px экрана. */
  selectionRingScale: 1.25,
  selectionRingPx: 2,
  /** Здания: поля вокруг спрайта в атласе (дизайн-px) и прозрачность призрака размещения. */
  buildingPadPx: 3,
  placementGhostAlpha: 0.6,
  /** Пороги повреждений здания (доля HP): ниже первого — трещины и дым, ниже второго — ещё и огонь. */
  damageCrackRatio: 0.5,
  damageFireRatio: 0.25,
  damageCrackColor: 'rgba(28, 20, 14, 0.8)',
  damageSmokeColor: 'rgba(70, 66, 62, 0.5)',
  damageSmokePuffs: 3,
  damageSmokeCycleSec: 2.4,
  damageSmokeRisePx: 26,
  damageSmokeRadiusPx: 5,
  damageFireOuter: '#f97316',
  damageFireInner: '#fde047',
  damageFireHz: 7,
  /** Размер пламени (внешнее/внутреннее), px мира, и глубина мерцания (доля размера). */
  damageFireOuterPx: 7,
  damageFireInnerPx: 4,
  damageFireFlicker: 0.4,
  /** Очаги огня: доли ширины/высоты контура клеток. */
  damageFireSpots: [
    { x: 0.3, y: 0.42 },
    { x: 0.68, y: 0.24 },
  ],
  /** Боковой снос клубов дыма, px мира. */
  damageSmokeSwayPx: 3,
  /** Рамка выделенной своей постройки по контуру её клеток, px экрана. */
  buildingSelectionPx: 2,
  /** Гибель: угол падения (рад) и облачко пыли. */
  deathFallAngle: 1.45,
  deathDustColor: 'rgba(214, 196, 160, 0.55)',
  deathDustRadiusPx: 9,
  outlinePx: 1.1,
  shadow: 'rgba(0, 0, 0, 0.28)',
  /** Насколько темнее/светлее основного цвета команды её тень и блик (доля 0..1). */
  teamDarken: 0.32,
  teamLighten: 0.38,
  palette: {
    outline: '#2a1d14',
    skin: '#f2c79a',
    skinShade: '#d9a273',
    eye: '#2a1d14',
    steel: '#c9d2dc',
    steelDark: '#8c97a6',
    wood: '#a9743f',
    woodDark: '#70472a',
    leather: '#8a5a33',
    leatherLight: '#b98652',
    cloth: '#e9dcc0',
    pants: '#4a3b33',
    boot: '#2f241d',
    straw: '#e8c860',
    strawDark: '#c29a3a',
    horse: '#9b6a3f',
    horseDark: '#6f4526',
    horseMane: '#3a281c',
    stone: '#9a9a94',
    stoneDark: '#6d6d68',
    rope: '#d8c08a',
    string: '#f4ead0',
    stoneLight: '#bdb8aa',
    stoneShade: '#84847e',
    mortar: '#5f5d57',
    plaster: '#e3d3ab',
    door: '#5c3d24',
    doorDark: '#3d2817',
    opening: '#241c17',
    hay: '#e6c85c',
    dirt: '#6a5338',
    rock: '#7c7770',
    rockDark: '#57534e',
    gold: '#f2c230',
  },
} as const;

/**
 * Оформление местности в пререндере (этап 10.3): только визуал. Доли — вероятность
 * появления детали на клетке (детерминированно от хэша клетки), размеры — px мира.
 */
export const TERRAIN_ART = {
  /** Крупные светлые/тёмные пятна травы: шаг сетки пятен (клеток), радиус и прозрачность. */
  patchStepTiles: 5,
  patchRadiusPx: 110,
  patchAlpha: 0.16,
  tuftChance: 0.34,
  flowerChance: 0.1,
  stoneChance: 0.035,
  /** Ширина песчаной кромки и пены у берега. */
  shorePx: 6,
  foamPx: 2,
  waveChance: 0.6,
  /** Дерево: радиус кроны и высота ствола; второе дерево на клетке — с этой вероятностью. */
  treeCanopyPx: 11,
  treeTrunkPx: 7,
  secondTreeChance: 0.45,
  bridgePlankPx: 8,
  bridgeRailPx: 4,
  outlinePx: 1,
  /** Жила: размер рисунка (px мира), частота и размах блеска, кольцо владельца. */
  veinSizePx: 15,
  veinSparkleHz: 0.9,
  veinSparklePx: 4.5,
  veinRingPx: 2,
  veinGold: '#f2c230',
  veinGoldLight: '#fff1a8',
  veinGoldDark: '#b7791a',
  veinRock: '#7c7770',
  veinRockDark: '#57534e',
} as const;

/**
 * Снаряды, частицы и «живой мир» (этап 10.4): только визуал, урон по-прежнему мгновенный.
 * Размеры — px мира, времена — секунды симуляции (на паузе эффекты замирают;
 * после исхода партии уже летящее доигрывается по реальному времени).
 */
export const FX = {
  /** Размеры пулов: при переполнении новые эффекты просто не появляются. */
  maxProjectiles: 96,
  maxParticles: 384,
  /** Больший разрыв времени между кадрами считается скачком: эффекты не догоняются. */
  maxFrameGapSec: 0.25,
  /** Фаза цикла анимации атаки, в которую вылетает снаряд / приходится удар. */
  releasePhase: { archer: 0.7, siege: 0.55, melee: 0.5 },
  arrowFlightSec: 0.22,
  arrowArcPx: 10,
  arrowLengthPx: 11,
  arrowWidthPx: 1.6,
  /** Высота над землёй, с которой летит стрела лучника и куда она попадает. */
  arrowFromPx: 15,
  arrowToPx: 9,
  towerShotEverySec: 0.45,
  /** Откуда стреляет башня: высота над верхом её клетки. */
  towerMuzzlePx: 14,
  stoneFlightSec: 0.5,
  stoneArcPx: 46,
  stoneRadiusPx: 3.6,
  stoneFromPx: 22,
  /** Ближний удар рисуется не дальше этого расстояния от бьющего (цель-здание велика). */
  meleeReachPx: 20,
  sparkCount: 4,
  sparkSpeedPx: 70,
  sparkLifeSec: 0.22,
  sparkSizePx: 2,
  impactDustCount: 5,
  impactDebrisCount: 4,
  dustSpeedPx: 22,
  dustLifeSec: 0.55,
  dustSizePx: 4,
  debrisSpeedPx: 85,
  debrisLifeSec: 0.6,
  debrisSizePx: 2.6,
  gravityPx: 260,
  hoofDustEverySec: 0.24,
  hoofDustSizePx: 3,
  /** Разрушение постройки: частиц на клетку контура. */
  collapseDebrisPerTile: 5,
  collapseSmokePerTile: 3,
  collapseSmokeLifeSec: 1.1,
  collapseSmokeSizePx: 9,
  collapseSmokeRisePx: 26,
  /** Флаги: частота и размах волны полотнища. */
  flagWaveHz: 1.1,
  flagWavePx: 1.7,
  flagLengthPx: 10,
  flagHeightPx: 6.6,
  /** Дым из трубы мастерской. */
  chimneyPuffs: 3,
  chimneyCycleSec: 2.6,
  chimneyRisePx: 20,
  chimneyRadiusPx: 3.4,
  chimneySwayPx: 3,
  /** Блеск золота в вагонетке шахты. */
  mineSparkleHz: 0.7,
  mineSparklePx: 3.2,
  colors: {
    arrow: '#5b3a1e',
    arrowHead: '#d9dee6',
    stone: '#8a8780',
    stoneShadow: 'rgba(0, 0, 0, 0.28)',
    spark: '#ffe9a3',
    dust: '#cdbb93',
    debrisStone: '#8f8b84',
    debrisWood: '#7a5230',
    smoke: '#5a5550',
    chimney: '#e9e4da',
  },
} as const;

// Террейн: значения пишутся в массив карты.
export const TERRAIN = {
  PLAIN: 0,
  FOREST: 1,
  WATER: 2,
  BRIDGE: 3,
} as const;

export type Terrain = (typeof TERRAIN)[keyof typeof TERRAIN];

// --- Юниты (спека §7) ---------------------------------------------------------
// На этапе 2 используются hp, скорость и радиус; стоимость/урон/дальность/обзор
// добавляются вместе с экономикой и боем.

export interface UnitStats {
  name: string;
  /** Короткая подпись на кнопке найма в HUD. */
  shortName: string;
  hp: number;
  speedTilesPerSec: number;
  radiusTiles: number;
  cost: number;
  buildTimeSec: number;
  dps: number;
  attackRangeTiles: number;
  visionTiles: number;
}

export const UNITS = {
  infantry: {
    name: 'Пехота',
    shortName: 'Пехота',
    hp: 35,
    speedTilesPerSec: 1.5,
    radiusTiles: 0.3,
    cost: 10,
    buildTimeSec: 2,
    dps: 5,
    attackRangeTiles: 1,
    visionTiles: 5,
  },
  archer: {
    name: 'Лучники',
    shortName: 'Лучники',
    hp: 20,
    speedTilesPerSec: 1.2,
    radiusTiles: 0.28,
    cost: 25,
    buildTimeSec: 3,
    dps: 8,
    attackRangeTiles: 5,
    visionTiles: 7,
  },
  cavalry: {
    name: 'Кавалерия',
    shortName: 'Кавалерия',
    hp: 45,
    speedTilesPerSec: 2.5,
    radiusTiles: 0.38,
    cost: 40,
    buildTimeSec: 5,
    dps: 6,
    attackRangeTiles: 1,
    visionTiles: 8,
  },
  siege: {
    name: 'Осадное орудие',
    shortName: 'Осадное',
    hp: 60,
    speedTilesPerSec: 1.1,
    radiusTiles: 0.42,
    cost: 80,
    buildTimeSec: 10,
    dps: 20,
    attackRangeTiles: 4,
    visionTiles: 6,
  },
  builder: {
    name: 'Строитель',
    shortName: 'Строитель',
    hp: 25,
    speedTilesPerSec: 1.5,
    radiusTiles: 0.3,
    cost: 30,
    buildTimeSec: 4,
    dps: 0,
    attackRangeTiles: 0,
    visionTiles: 6,
  },
} as const satisfies Record<UnitType, UnitStats>;

/** Множители урона атакующий → цель (спека §7.1). */
export const DAMAGE_MULTIPLIERS: Record<UnitType, Record<UnitType, number>> = {
  infantry: { infantry: 1, archer: 0.75, cavalry: 2, siege: 1.5, builder: 1 },
  archer: { infantry: 1.5, archer: 1, cavalry: 0.75, siege: 1, builder: 1 },
  cavalry: { infantry: 0.75, archer: 1.5, cavalry: 1, siege: 2, builder: 1 },
  siege: { infantry: 0.25, archer: 0.25, cavalry: 0.25, siege: 0.25, builder: 1 },
  builder: { infantry: 0, archer: 0, cavalry: 0, siege: 0, builder: 0 },
};

export const COMBAT = {
  /** Автоатака/атака-движение ищут врага в радиусе дальности + 1 клетка. */
  aggressionExtraTiles: 1,
  /** Насколько бездействующий юнит может сместиться к врагу от своей позиции, клетки. */
  idleLeashTiles: 1,
  /** Осадное орудие наносит по постройкам ×3 урона. */
  siegeBuildingMultiplier: 3,
  /** Длительность вспышки атаки/выстрела для отрисовки, сек. */
  attackFlashSec: 0.18,
} as const;

/** Порядок кнопок найма в HUD (спека §10.3). */
export const UNIT_ORDER: readonly UnitType[] = ['infantry', 'archer', 'cavalry', 'siege', 'builder'];

export const UNIT_MOVEMENT = {
  separationStrength: 0.5,
  /** Доля бокового смещения при встрече юнитов с разными целями, чтобы разойтись. */
  sidestepStrength: 0.5,
  /** Прибытие в толпе (спека §15): не дальше скольких клеток пути до цели оно засчитывается. */
  settleRadiusTiles: 5,
  /** Сколько секунд без приближения к занятой цели завершают приказ. */
  settleSec: 1.5,
  /** Приближение меньше этого (клетки пути) — толкотня на месте, а не продвижение. */
  settleProgressTiles: 0.1,
} as const;

export const SELECTION = {
  groupCount: 9,
  /** Допуск клика по силуэту юнита (шеврон/осада шире базового радиуса). */
  clickRadiusScale: 1.3,
} as const;

// --- Экономика и производство (спека §6) ---------------------------------------

export const ECONOMY = {
  startingGold: 60,
  castleIncomePerSec: 2,
  veinIncomePerSec: 5,
  /** Радиус контроля жилы в клетках (от центра жилы до центра юнита). */
  veinControlRadiusTiles: 2,
  /** Период пересчёта контроля жил, сек. */
  controlIntervalSec: 0.5,
  armyLimit: 60,
} as const;

export const PRODUCTION = {
  queueSize: 5,
} as const;

/** Порядок кнопок построек в нижней панели (строитель). */
export const BUILD_ORDER = ['barracks', 'stable', 'workshop', 'mine'] as const;

export const CONSTRUCTION = {
  /** Радиус работы строителя от прямоугольника постройки, клетки. */
  workRangeTiles: 1,
} as const;

// --- ИИ (спека §12) -------------------------------------------------------------
export const AI = {
  /** Тик мышления, сек. */
  thinkIntervalSec: 1,
  /** Задержка реакции на угрозу у замка, сек (детерминированно в диапазоне). */
  reactionMinSec: 1.5,
  reactionMaxSec: 3,
  /** Шаг детерминированного разброса задержки реакции, сек, и множитель id угрозы. */
  reactionStepSec: 0.1,
  reactionHashMul: 7,
  /** Радиус обнаружения врага у своего замка, клетки. */
  defenseRadiusTiles: 12,
  /** Радиус сбора свободных юнитов на защиту, клетки. */
  defenseGatherRadiusTiles: 18,
  /** Осада, стоящая не дальше этого от ворот своего замка, считается отошедшей, клетки. */
  siegeRetreatRadiusTiles: 3,
  /** Сколько жил держит ИИ: ближайшая центральная + ближайшая к реке. */
  veinCount: 2,
  /** Максимальное расстояние жилы до русла реки в клетках (для выбора «своей у реки»). */
  riverVeinMaxDistanceTiles: 2,
  /** Радиус, в котором юнит считается стоящим у жилы. */
  veinGuardRadiusTiles: 2,
  /** Гарнизон жилы: минимум и максимум пехоты/лучников. */
  veinGuardsMin: 2,
  veinGuardsMax: 3,
  /** При каком числе пехоты/лучников в армии гарнизон жилы расширяется до максимума. */
  veinThirdGuardArmy: 12,
  /** Минимум свободных юнитов для отряда возврата захваченной жилы. */
  veinRetakeMinUnits: 4,
  /** Целевые доли заказов найма. */
  composition: { infantry: 0.4, archer: 0.25, cavalry: 0.2, siege: 0.15 },
  /** Первые N заказов — пехота. */
  firstInfantryCount: 2,
  /** Осада доступна только после N юнитов армии (живых + в очереди). */
  siegeMinArmy: 6,
  /** Если золота больше этого и очередь пуста — заказывается осада. */
  richGold: 150,
  /** Размер армии для волны (с осадой или при 18+ без неё). */
  waveMinArmy: 12,
  /** Размер армии, при котором волна идёт даже без осады и при чужих жилах. */
  waveNoSiegeArmy: 18,
  /** Сколько пехотинцев остаётся в гарнизоне базы. */
  garrisonInfantry: 3,
  /** Через сколько секунд без осады волна может уйти без неё (детерминированный таймер). */
  noSiegeWaveDelaySec: 180,
  /** Радиус прибытия волны к мосту/проходу, клетки. */
  waveBridgeArriveRadiusTiles: 6,
  /** Радиус начала штурма у замка игрока, клетки. */
  waveAssaultRadiusTiles: 8,
  /** Допуск прибытия волны к точке сбора у ворот, клетки. */
  waveBaseArriveRadiusTiles: 3,
  /** Радиус прикрытия осады остальными бойцами, клетки. */
  waveCoverRadiusTiles: 5,
  /** Строитель: минимум живой армии и условия найма. */
  builderMinArmy: 2,
  /** Армия бойцов для базовых казарм/конюшни/мастерской. */
  baseBarracksArmy: 4,
  baseStableArmy: 8,
  baseWorkshopArmy: 10,
  /** Радиус «у базы» для проверки наличия базового здания, клетки. */
  baseBuildingRadiusTiles: 10,
  /** Радиус поиска места под базовое здание вне кольца стен, клетки. */
  baseBuildSearchRadiusTiles: 6,
  /** Полоса перед своими воротами, которую ИИ не застраивает, клетки. */
  gateClearTiles: 2,
  /** Передовая казарма: армия, золото, радиус от своего берега моста и поиска места. */
  forwardBarracksArmy: 12,
  forwardBarracksGold: 120,
  forwardBarracksBridgeRadiusTiles: 8,
  forwardBuildSearchRadiusTiles: 8,
  /** Осада ИИ бьёт новые постройки игрока в радиусе 8 клеток. */
  siegeNewBuildingRadiusTiles: 8,
  /** Оборона ИИ атакует новые постройки игрока в радиусе 12 клеток от замка. */
  defenseNewBuildingRadiusTiles: 12,
} as const;

// --- HUD (спека §10.3) ---------------------------------------------------------

export const HUD = {
  topMargin: 12,
  sideMargin: 12,
  bottomMargin: 12,
  panelPadding: 10,
  panelRadius: 8,
  /** Панели «тёмное дерево»: градиент сверху вниз, тёмная рамка и светлая кромка внутри. */
  panelBgTop: 'rgba(66, 46, 28, 0.94)',
  panelBgBottom: 'rgba(38, 26, 16, 0.94)',
  panelBorder: '#1c120a',
  panelInnerBorder: 'rgba(214, 170, 110, 0.34)',
  text: '#f5f0e1',
  textMuted: 'rgba(245, 240, 225, 0.62)',
  textDisabled: 'rgba(245, 240, 225, 0.3)',
  accent: '#eab308',
  buttonWidth: 124,
  buttonHeight: 68,
  buttonGap: 8,
  /** Кнопки: градиент [верх, низ] по состояниям, блик по верхней кромке. */
  buttonBg: ['#4a3622', '#33251a'],
  buttonReadyBg: ['#7a5a34', '#553c22'],
  buttonActiveBg: ['#8f6a2c', '#63481c'],
  buttonDisabledBg: ['#2a2019', '#211912'],
  buttonBorder: '#1c120a',
  buttonDisabledBorder: 'rgba(28, 18, 10, 0.6)',
  buttonHighlight: 'rgba(255, 226, 170, 0.28)',
  slotEmptyBg: 'rgba(0, 0, 0, 0.22)',
  slotEmptyBorder: 'rgba(28, 18, 10, 0.5)',
  /** Иконки-спрайты: сторона квадрата на кнопке и в слоте очереди, прозрачность недоступной. */
  iconBoxPx: 40,
  queueIconBoxPx: 26,
  iconDisabledAlpha: 0.38,
  queueSlotWidth: 64,
  queueSlotHeight: 44,
  queueSlotGap: 6,
  queueGap: 8,
  goldPanelWidth: 196,
  goldPanelHeight: 54,
  timerPanelWidth: 112,
  timerPanelHeight: 32,
  selectionPanelWidth: 224,
  helpButtonWidth: 104,
  soundButtonWidth: 112,
  pauseButtonWidth: 104,
  minimapWidth: 240,
  minimapHeight: 160,
  minimapPanelPadding: 3,
  selectionTitleHeightPx: 20,
  selectionLineHeightPx: 18,
  selectionHpRowPx: 20,
  surrenderButtonWidth: 96,
  topButtonHeight: 32,
  topButtonGap: 8,
  outcomePanelWidth: 360,
  outcomePanelHeight: 240,
  outcomeButtonWidth: 160,
  outcomeButtonHeight: 44,
  outcomeButtonGap: 18,
  outcomeTitleFontPx: 28,
  overlay: 'rgba(10, 8, 6, 0.68)',
  hintGap: 6,
  titleFontPx: 15,
  fontPx: 13,
  smallFontPx: 11,
  timerFontPx: 18,
  hpBarHeightPx: 8,
  progressBarHeightPx: 5,
  buttonCornerRadius: 6,
  slotCornerRadius: 5,
} as const;

// --- Туман войны (спека §9) ----------------------------------------------------

export const FOG = {
  /** Период пересчёта сетки видимости, сек (5 раз/сек). */
  updateIntervalSec: 0.2,
  /** Радиус обзора замка в клетках. */
  castleVisionTiles: 8,
  /** Радиус обзора башни в клетках. */
  towerVisionTiles: 9,
} as const;

// --- Матч двух людей (roblox-port.md §4.3) ----------------------------------

/** Матч двух людей (Roblox-версия, `roblox-port.md` §4.3). В вебе и в соло не действует. */
export const PVP = {
  /** Лимит партии: дальше исход решает HP замков. */
  matchLimitSec: 40 * 60,
  /** Бюджет отсутствия игрока на весь матч: пока он не исчерпан, матч ждёт на паузе. */
  reconnectGraceSec: 60,
  /** За сколько до лимита таймер подсвечивается. */
  limitWarningSec: 5 * 60,
  /** Оба игрока вышли: через столько матч закрывается как отменённый. */
  emptyCloseSec: 60,
  /** Соперник не пришёл на сервер матча за это время — матч отменяется. */
  noShowSec: 30,
  /** Подбор: стартовое окно рейтинга и его рост за каждые `queueWindowStepSec` ожидания. */
  queueWindowBase: 100,
  queueWindowStep: 100,
  queueWindowStepSec: 10,
  /** После стольких секунд ожидания годится любой соперник. */
  queueAnyAfterSec: 60,
} as const;

/** Рейтинг игрока (`roblox-port.md` §7.3). */
export const RATING = {
  start: 1000,
  /** Ниже рейтинг не опускается. */
  min: 0,
  /** Коэффициент Elo: наибольшее изменение за матч. */
  k: 32,
  /** Разница рейтингов, при которой шансы сильного 10 к 1. */
  scale: 400,
  /** Одна и та же пара меняет рейтинг не чаще `pairLimit` раз за `pairWindowSec`. */
  pairLimit: 3,
  pairWindowSec: 24 * 60 * 60,
  /** Сколько id последних матчей помнит профиль: повторная запись матча ничего не меняет. */
  appliedKeep: 20,
  /** Строк в таблице лидеров. */
  boardSize: 50,
} as const;

// --- Звук (спека §13) --------------------------------------------------------

export const AUDIO = {
  /** Громкость мастера (0..1). */
  masterVolume: 0.35,
  /** Не более ~4 одновременных звуковых событий за тик/кадр. */
  maxEventsPerTick: 4,
  /** Минимальные интервалы между повторами одного звука, сек. */
  tickMinIntervalSec: 0.03,
  unitReadyMinIntervalSec: 0.12,
  archerMinIntervalSec: 0.08,
  meleeMinIntervalSec: 1 / 8,
  towerMinIntervalSec: 0.18,
  collapseMinIntervalSec: 0.15,
  alertMinIntervalSec: 10,
  /** Радиус тревоги «враг у базы игрока», клетки: совпадает с обзором замка. */
  alertRadiusTiles: FOG.castleVisionTiles,
} as const;

// --- Постройки (спека §5) -----------------------------------------------------

export interface BuildingStats {
  name: string;
  hp: number;
  cols: number;
  rows: number;
  /** Автоатака башни (спека §5); у замка и стены отсутствует. */
  attackRangeTiles?: number;
  dps?: number;
  /** Цена и время стройки для новых зданий (у базовых отсутствуют). */
  cost?: number;
  buildTimeSec?: number;
  /** Радиус обзора достроенного здания, клетки. */
  visionTiles?: number;
  /** Какие юниты производит здание. */
  produces?: readonly UnitType[];
}

export const BUILDINGS: Record<BuildingKind, BuildingStats> = {
  castle: { name: 'Замок', hp: 900, cols: 4, rows: 4 },
  tower: { name: 'Башня', hp: 160, cols: 1, rows: 1, attackRangeTiles: 6, dps: 10 },
  wall: { name: 'Стена', hp: 100, cols: 1, rows: 1 },
  barracks: {
    name: 'Казармы',
    hp: 300,
    cols: 2,
    rows: 2,
    cost: 80,
    buildTimeSec: 12,
    visionTiles: 6,
    produces: ['infantry', 'archer'] as const,
  },
  stable: {
    name: 'Конюшня',
    hp: 350,
    cols: 2,
    rows: 2,
    cost: 120,
    buildTimeSec: 15,
    visionTiles: 6,
    produces: ['cavalry'] as const,
  },
  workshop: {
    name: 'Мастерская',
    hp: 300,
    cols: 2,
    rows: 2,
    cost: 180,
    buildTimeSec: 20,
    visionTiles: 6,
    produces: ['siege'] as const,
  },
  mine: {
    name: 'Шахта',
    hp: 150,
    cols: 1,
    rows: 1,
    cost: 50,
    buildTimeSec: 8,
    visionTiles: 5,
    produces: [] as const,
  },
};

// --- Раскладка карты 120×80 (спека §4) -------------------------------------
// Все прямоугольники заданы в клетках; поворот на 180° вокруг центра карты
// переводит клетку (col, row) в (119 - col, 79 - row).

export interface Rect {
  col: number;
  row: number;
  cols: number;
  rows: number;
}

export const MAP_LAYOUT = {
  /** Река: колонки 58..61 на всю высоту. */
  river: { col: 58, cols: 4 },
  /** Мосты 4×5 клеток; пара симметрична поворотом 180° (16..20 ↔ 59..63). */
  bridges: [
    { col: 58, row: 16, cols: 4, rows: 5 },
    { col: 58, row: 59, cols: 4, rows: 5 },
  ],
  /** Леса: 6 пар симметричных прямоугольников (левая половина + зеркало). */
  forests: [
    { col: 20, row: 12, cols: 8, rows: 6 },
    { col: 34, row: 32, cols: 7, rows: 7 },
    { col: 14, row: 42, cols: 6, rows: 8 },
    { col: 44, row: 54, cols: 6, rows: 5 },
    { col: 26, row: 62, cols: 7, rows: 6 },
    { col: 46, row: 6, cols: 7, rows: 6 },
    { col: 92, row: 62, cols: 8, rows: 6 },
    { col: 79, row: 41, cols: 7, rows: 7 },
    { col: 100, row: 30, cols: 6, rows: 8 },
    { col: 70, row: 21, cols: 6, rows: 5 },
    { col: 87, row: 12, cols: 7, rows: 6 },
    { col: 67, row: 68, cols: 7, rows: 6 },
  ],
  /** Золотые жилы: 3 пары, симметричные 180°, все в центральной полосе x=40..79. */
  veins: [
    { col: 40, row: 24 },
    { col: 56, row: 16 },
    { col: 46, row: 44 },
    { col: 79, row: 55 },
    { col: 63, row: 63 },
    { col: 73, row: 35 },
  ],
  /**
   * Базы: внешний контур 6×6, внутри замок 4×4, проход 2×1 в стене
   * со стороны центра (верхняя стена у игрока, нижняя у AI) и 2 башни
   * в ближайших к центру углах периметра; остальные клетки периметра — стены.
   */
  bases: {
    player: {
      outer: { col: 8, row: 64, cols: 6, rows: 6 },
      castle: { col: 9, row: 65, cols: 4, rows: 4 },
      gate: { col: 10, row: 64, cols: 2, rows: 1 },
      towers: [
        { col: 8, row: 64 },
        { col: 13, row: 64 },
      ],
    },
    ai: {
      outer: { col: 106, row: 10, cols: 6, rows: 6 },
      castle: { col: 107, row: 11, cols: 4, rows: 4 },
      gate: { col: 108, row: 15, cols: 2, rows: 1 },
      towers: [
        { col: 106, row: 15 },
        { col: 111, row: 15 },
      ],
    },
  },
} as const;

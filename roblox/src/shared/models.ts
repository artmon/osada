// Модели мира (спека `roblox-grafika.md` §3.1): имя → меш в аккаунте владельца. Наборы собирает
// `roblox/scripts/models/build.mjs`; заменить модель — поменять ID и размеры здесь.
// Пустой ID — вместо модели рисуется запасной вид из примитивов.

import type { UnitMesh } from './unitPoses';

export type SceneryModel =
  | 'treeFir'
  | 'treeOval'
  | 'treeRound'
  | 'saplingsFir'
  | 'saplingsOval'
  | 'bush'
  | 'flowersGold'
  | 'flowersWhite'
  | 'flowersRed'
  | 'tuft'
  | 'rockFlat'
  | 'rock'
  | 'rockPile'
  | 'lily'
  | 'lilyBig'
  | 'waterPlant'
  | 'goldRock'
  | 'gold'
  | 'flag'
  | 'hills'
  | 'mountain';

export type BuildingModel =
  | 'castle'
  | 'tower'
  | 'wall'
  | 'wallPost'
  | 'barracks'
  | 'stable'
  | 'workshop'
  | 'mine'
  | 'stageA'
  | 'stageB'
  | 'stageC'
  | 'scaffolding'
  | 'ruins'
  | 'rubble';

export type ModelName = SceneryModel | BuildingModel;

/** Порядок загрузки построек: сначала свой замок со стенами. */
export const BUILDING_ORDER: readonly BuildingModel[] = [
  'castle',
  'wall',
  'wallPost',
  'tower',
  'barracks',
  'stable',
  'workshop',
  'mine',
  'stageA',
  'stageB',
  'stageC',
  'scaffolding',
  'ruins',
  'rubble',
];

/** Порядок загрузки местности: сначала то, что видно у замка на старте. */
export const SCENERY_ORDER: readonly SceneryModel[] = [
  'treeFir',
  'treeOval',
  'treeRound',
  'saplingsFir',
  'saplingsOval',
  'bush',
  'tuft',
  'flowersGold',
  'flowersWhite',
  'flowersRed',
  'rockFlat',
  'rock',
  'rockPile',
  'goldRock',
  'gold',
  'flag',
  'hills',
  'mountain',
  'lily',
  'lilyBig',
  'waterPlant',
];

export interface ModelSpec {
  meshId: string;
  /** Размер меша в метрах набора (1 м = 1 стад при масштабе 1). */
  width: number;
  height: number;
  depth: number;
  /** Центр меша относительно точки на земле, метры (уже с разворотом импорта на 180°). */
  x: number;
  y: number;
  z: number;
  shadow: boolean;
}

function spec(
  meshId: string,
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  shadow: boolean,
): ModelSpec {
  return { meshId, width, height, depth, x, y, z, shadow };
}

export const SCENERY_MODELS: Record<SceneryModel, ModelSpec> = {
  treeFir: spec('113274791188369', 0.574, 1.196, 0.547, 0.001, 0.496, 0.028, true),
  treeOval: spec('121665891673155', 0.685, 1.213, 0.72, 0, 0.506, 0, true),
  treeRound: spec('127716689617881', 0.737, 0.922, 0.684, -0.006, 0.461, -0.006, true),
  saplingsFir: spec('136821810073612', 1.751, 1.295, 1.814, -0.014, 0.627, -0.034, true),
  saplingsOval: spec('106529603806722', 1.864, 1.174, 1.833, -0.04, 0.566, 0.057, true),
  bush: spec('115921002541593', 0.672, 0.386, 0.462, -0.004, 0.137, -0.003, true),
  flowersGold: spec('121080376725865', 0.603, 0.184, 0.448, 0.012, 0.092, 0.011, false),
  flowersWhite: spec('115235426333338', 0.657, 0.191, 0.434, -0.015, 0.096, -0.015, false),
  flowersRed: spec('118709477253853', 0.638, 0.199, 0.447, -0.012, 0.1, -0.009, false),
  tuft: spec('75526337743555', 0.19, 0.23, 0.181, -0.01, 0.115, 0, false),
  rockFlat: spec('124136427790222', 0.298, 0.069, 0.284, 0, 0.035, 0.015, false),
  rock: spec('110619726487861', 0.344, 0.195, 0.344, 0.013, 0.097, 0.01, true),
  rockPile: spec('122098883406414', 0.488, 0.195, 0.348, 0.011, 0.097, 0.011, true),
  lily: spec('127452119013322', 0.145, 0.017, 0.145, 0, 0.009, 0, false),
  lilyBig: spec('92082416331445', 0.211, 0.017, 0.211, 0, 0.009, 0, false),
  waterPlant: spec('138748199022248', 0.198, 0.132, 0.216, 0.023, 0.047, 0.015, false),
  goldRock: spec('117944290370869', 0.92, 0.529, 0.712, 0.008, 0.139, -0.017, true),
  gold: spec('121201389400814', 0.77, 0.423, 0.718, 0.012, 0.293, -0.08, true),
  flag: spec('77936317854677', 0.055, 0.277, 0.264, 0, 0.139, 0.11, true),
  hills: spec('85912266550851', 1.755, 1.332, 1.737, -0.056, 0.666, -0.035, false),
  mountain: spec('134811308809181', 1.855, 2.176, 1.876, -0.034, 1.088, -0.001, false),
};

export const BUILDING_MODELS: Record<BuildingModel, ModelSpec> = {
  castle: spec('103650976120668', 1.975, 3.979, 2.256, 0, 1.99, 0, true),
  tower: spec('86269089765184', 0.993, 2.192, 1.153, 0, 1.096, -0.003, true),
  wall: spec('88173119549866', 2, 1.1, 0.8, 0, 0.55, 0, true),
  wallPost: spec('98058490995557', 0.62, 0.9, 0.62, 0, 0.45, 0, true),
  barracks: spec('102020904720669', 1.44, 1.64, 1.566, 0, 0.82, -0.063, true),
  stable: spec('129468940244927', 1.58, 1.091, 1.686, 0, 0.542, 0.02, true),
  workshop: spec('71149629570596', 1.517, 0.99, 1.478, -0.032, 0.495, -0.059, true),
  mine: spec('119602697750968', 1.743, 1.833, 1.92, -0.055, 0.916, 0.06, true),
  stageA: spec('121070293988125', 1.047, 0.286, 0.875, -0.043, 0.137, -0.095, true),
  stageB: spec('96218746210316', 1.021, 0.636, 1.131, -0.014, 0.312, 0.01, true),
  stageC: spec('89318218698707', 1.16, 0.986, 1.127, -0.08, 0.487, 0.01, true),
  scaffolding: spec('105674699807040', 1.9, 1.299, 2.109, -0.022, 0.647, 0.032, true),
  ruins: spec('90423720547878', 1.539, 0.994, 1.306, -0.051, 0.483, 0.06, true),
  rubble: spec('74154540588388', 0.9, 0.351, 0.855, 0.025, 0.106, 0.003, true),
};

export const MODELS: Record<ModelName, ModelSpec> = { ...SCENERY_MODELS, ...BUILDING_MODELS };

/** Палитра набора: у построек и флагов цвет стороны — подмена картинки, геометрия общая. */
export const WORLD_TEXTURES = {
  own: '76572750597951',
  enemy: '109138177824658',
  /** Закопчённая палитра горящих построек. */
  ownBurnt: '130597979201940',
  enemyBurnt: '76663075436121',
} as const;

export interface UnitMeshSpec {
  meshId: string;
  /** Тень дают только крупные детали: от рук и оружия её не видно, а стоит она столько же. */
  shadow: boolean;
}

/** Меши юнитов (спека §4.1); из каких собран юнит и как движется — `unitPoses.ts`. */
export const UNIT_MESHES: Record<UnitMesh, UnitMeshSpec> = {
  knightBody: { meshId: '125706754434974', shadow: true },
  knightHead: { meshId: '80500637259939', shadow: true },
  knightArmUpL: { meshId: '75700131171622', shadow: false },
  knightArmLowL: { meshId: '119612912844576', shadow: false },
  knightArmUpR: { meshId: '81626935160518', shadow: false },
  knightArmLowR: { meshId: '116013949789428', shadow: false },
  knightLegL: { meshId: '93815377153015', shadow: false },
  knightLegR: { meshId: '106544901338800', shadow: false },
  sword: { meshId: '95010953292574', shadow: false },
  shield: { meshId: '139775868452688', shadow: true },
  archerBody: { meshId: '72841404325088', shadow: true },
  archerHead: { meshId: '72043248107459', shadow: true },
  archerArmUpL: { meshId: '112140888797263', shadow: false },
  archerArmLowL: { meshId: '118926150742750', shadow: false },
  archerArmUpR: { meshId: '77613198453624', shadow: false },
  archerArmLowR: { meshId: '121051424220019', shadow: false },
  archerLegL: { meshId: '117610126948311', shadow: false },
  archerLegR: { meshId: '122529531344352', shadow: false },
  bow: { meshId: '82765822242240', shadow: false },
  arrow: { meshId: '117357215969184', shadow: false },
  builderBody: { meshId: '111109886260835', shadow: true },
  builderHead: { meshId: '119425876407729', shadow: true },
  builderArmUpL: { meshId: '128376535475694', shadow: false },
  builderArmLowL: { meshId: '125376659098676', shadow: false },
  builderArmUpR: { meshId: '121919590417845', shadow: false },
  builderArmLowR: { meshId: '119813041998879', shadow: false },
  builderLegL: { meshId: '113938873968081', shadow: false },
  builderLegR: { meshId: '75839480568048', shadow: false },
  hammer: { meshId: '130387677398503', shadow: false },
  horseBody: { meshId: '135260710962890', shadow: true },
  horseHead: { meshId: '131942717613358', shadow: true },
  horseLeg: { meshId: '103638686755777', shadow: false },
  riderBody: { meshId: '109347125454131', shadow: true },
  riderArm: { meshId: '107775320301876', shadow: false },
  siegeFrame: { meshId: '80055783233281', shadow: true },
  siegeAxle: { meshId: '89653151109589', shadow: true },
  siegeArm: { meshId: '139079078120882', shadow: true },
  siegeStone: { meshId: '78905854184124', shadow: false },
};

/** Общая палитра юнитов: свой — синий, соперник — красный. */
export const UNIT_TEXTURES = {
  own: '101796533657703',
  enemy: '118467856455253',
} as const;

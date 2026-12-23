// Звуки игры (спека §6.6): карта «событие → asset ID» из бесплатной библиотеки Creator Store.
// Пустой ID — событие без звука. Заменить звук — поменять ID здесь, код трогать не нужно.

export type SoundId =
  | 'tick'
  | 'unitReady'
  | 'archerShot'
  | 'siegeShot'
  | 'meleeHit'
  | 'towerShot'
  | 'collapse'
  | 'alert'
  | 'victory'
  | 'defeat';

export const SOUND_ORDER: readonly SoundId[] = [
  'tick',
  'unitReady',
  'archerShot',
  'siegeShot',
  'meleeHit',
  'towerShot',
  'collapse',
  'alert',
  'victory',
  'defeat',
];

export interface SoundSpec {
  /** ID ассета в Creator Store; пустая строка — без звука. */
  assetId: string;
  /** Громкость относительно общей (AUDIO.masterVolume). */
  volume: number;
  /** Сколько экземпляров звучит одновременно (частые звуки накладываются). */
  voices: number;
}

export const SOUNDS: Record<SoundId, SoundSpec> = {
  // Roblox — Roblox_UI_Bright_Click
  tick: { assetId: '15675059323', volume: 0.6, voices: 1 },
  // SodaBreadle — UI - Click 1
  unitReady: { assetId: '87437544236708', volume: 0.9, voices: 1 },
  // HeyOverHere — arrow_whoosh1
  archerShot: { assetId: '609350494', volume: 0.5, voices: 3 },
  // ProSoundEffects — Rock Drop On Concrete Drops Breaks 10
  siegeShot: { assetId: '9118588165', volume: 0.9, voices: 2 },
  // ProSoundEffects — Shield Clang As Hit Metal Sword Hubcap 1
  meleeHit: { assetId: '9119072660', volume: 0.45, voices: 3 },
  // HeyOverHere — arrow_whoosh1
  towerShot: { assetId: '609350494', volume: 0.6, voices: 2 },
  // ProSoundEffects — Rocks Knock Against Each Other 3
  collapse: { assetId: '9118689425', volume: 1, voices: 2 },
  // Noskur — Viking War Horn
  alert: { assetId: '6875748361', volume: 0.8, voices: 1 },
  // APM Music — Victorious Journey Sting
  victory: { assetId: '94590027038118', volume: 1, voices: 1 },
  // APM Music — Loser Sting Four A
  defeat: { assetId: '1846942471', volume: 1, voices: 1 },
};

// Звук (спека §6.6): Audio API — AudioPlayer → Wire → AudioDeviceOutput, без 3D-позиции.
// Какие звуки и какие ассеты — shared/sounds.ts; когда можно играть — шлюз из shared/fxModel.ts.

import { AUDIO } from "game/constants";
import { allowSound, createSoundGate } from "../shared/fxModel";
import { SOUND_ORDER, SOUNDS, type SoundId } from "../shared/sounds";

const SoundService = game.GetService("SoundService");

const LOG = "[Osada]";
/** Через сколько секунд после старта проверяется, что ассеты загрузились. */
const LOAD_CHECK_SEC = 8;
/** AUDIO.masterVolume подобран под синтез WebAudio; записанные звуки тише — усиливаем. */
const VOLUME_GAIN = 2;

interface Voices {
	players: AudioPlayer[];
	nextIndex: number;
}

export class SoundBoard {
	private gate = createSoundGate();
	private voices = new Map<SoundId, Voices>();

	constructor() {
		const folder = new Instance("Folder");
		folder.Name = "OsadaAudio";
		const output = new Instance("AudioDeviceOutput");
		output.Parent = folder;

		let configured = 0;
		for (const id of SOUND_ORDER) {
			const spec = SOUNDS[id];
			if (spec.assetId === "") continue;
			configured++;
			const players: AudioPlayer[] = [];
			for (let i = 0; i < spec.voices; i++) {
				const player = new Instance("AudioPlayer");
				player.Name = `${id}${i}`;
				player.Asset = `rbxassetid://${spec.assetId}`;
				player.Volume = spec.volume * AUDIO.masterVolume * VOLUME_GAIN;
				player.Parent = folder;
				const wire = new Instance("Wire");
				wire.SourceInstance = player;
				wire.TargetInstance = output;
				wire.Parent = player;
				players.push(player);
			}
			this.voices.set(id, { players, nextIndex: 0 });
		}
		folder.Parent = SoundService;
		print(`${LOG} звук: настроено ${configured} из ${SOUND_ORDER.size()}`);

		task.delay(LOAD_CHECK_SEC, () => {
			const failed: string[] = [];
			for (const [id, voices] of this.voices) {
				if (!voices.players[0].IsReady) failed.push(`${id} (${SOUNDS[id].assetId})`);
			}
			if (failed.size() > 0) warn(`${LOG} звуки не загрузились: ${failed.join(", ")}`);
		});
	}

	/** Сыграть звук, если его пропускает шлюз (свой интервал и бюджет на кадр). */
	play(id: SoundId, nowSec: number): void {
		const voices = this.voices.get(id);
		if (voices === undefined) return;
		if (!allowSound(this.gate, id, nowSec)) return;
		const player = voices.players[voices.nextIndex];
		voices.nextIndex = (voices.nextIndex + 1) % voices.players.size();
		player.TimePosition = 0;
		player.Play();
	}
}

import { AUDIO } from '../game/constants';
import type { SimEvent } from '../game/types';

/** Идентификаторы синтезируемых звуков (спека §13). */
export type SoundId =
  | 'tick'
  | 'unitReady'
  | 'archerShot'
  | 'meleeHit'
  | 'towerShot'
  | 'collapse'
  | 'alert'
  | 'victory'
  | 'defeat';

const MIN_INTERVAL_SEC: Record<SoundId, number> = {
  tick: AUDIO.tickMinIntervalSec,
  unitReady: AUDIO.unitReadyMinIntervalSec,
  archerShot: AUDIO.archerMinIntervalSec,
  meleeHit: AUDIO.meleeMinIntervalSec,
  towerShot: AUDIO.towerMinIntervalSec,
  collapse: AUDIO.collapseMinIntervalSec,
  alert: AUDIO.alertMinIntervalSec,
  victory: 0,
  defeat: 0,
};

/** Событие симуляции → звук (undefined — событие без звука). */
export function soundForEvent(event: SimEvent): SoundId | undefined {
  switch (event.type) {
    case 'unitReady':
      // Двойной «бип» — только для готового юнита игрока.
      return event.owner === 'player' ? 'unitReady' : undefined;
    case 'archerShot':
      return 'archerShot';
    case 'meleeHit':
      return 'meleeHit';
    case 'towerShot':
      return 'towerShot';
    case 'buildingDestroyed':
      return 'collapse';
    case 'alert':
      // Тревога — только у своей базы.
      return event.owner === 'player' ? 'alert' : undefined;
    case 'outcome':
      // У ничьей своего звука нет.
      if (event.outcome === 'victory') return 'victory';
      return event.outcome === 'defeat' ? 'defeat' : undefined;
  }
}

/**
 * Чистый шлюз троттлинга: не чаще интервала на звук и не более
 * ~4 событий за тик/кадр (спека §13). Не зависит от WebAudio, тестируется в node.
 */
export class SoundGate {
  private readonly lastPlayed: Record<SoundId, number> = {
    tick: -Infinity,
    unitReady: -Infinity,
    archerShot: -Infinity,
    meleeHit: -Infinity,
    towerShot: -Infinity,
    collapse: -Infinity,
    alert: -Infinity,
    victory: -Infinity,
    defeat: -Infinity,
  };
  private budgetTime = -Infinity;
  private budgetUsed = 0;

  allow(id: SoundId, timeSec: number): boolean {
    if (timeSec !== this.budgetTime) {
      this.budgetTime = timeSec;
      this.budgetUsed = 0;
    }
    // Итог партии звучит один раз — шумный бой не должен его вытеснить.
    const outcome = id === 'victory' || id === 'defeat';
    if (!outcome && this.budgetUsed >= AUDIO.maxEventsPerTick) return false;
    const interval = MIN_INTERVAL_SEC[id];
    if (timeSec - this.lastPlayed[id] < interval - 1e-9) return false;
    this.lastPlayed[id] = timeSec;
    if (!outcome) this.budgetUsed++;
    return true;
  }

  reset(): void {
    for (const id of Object.keys(this.lastPlayed) as SoundId[]) this.lastPlayed[id] = -Infinity;
    this.budgetTime = -Infinity;
    this.budgetUsed = 0;
  }
}

/** Детерминированный шум для шумовых сигналов (без Math.random — стабильно). */
function fillNoise(data: Float32Array): void {
  let seed = 0x1234567;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = (seed / 0x7fffffff) * 2 - 1;
  }
}

/**
 * Синтезатор звука на WebAudio (спека §13): только осцилляторы и шум с
 * огибающими, без файлов. AudioContext создаётся по первому жесту пользователя.
 */
export class Sfx {
  private ctx: AudioContext | undefined = undefined;
  private master: GainNode | undefined = undefined;
  private noiseBuffer: AudioBuffer | undefined = undefined;
  private mutedFlag = false;
  private readonly gate = new SoundGate();

  get muted(): boolean {
    return this.mutedFlag;
  }

  /** Сбросить историю троттлинга (новая партия). */
  resetGate(): void {
    this.gate.reset();
  }

  /** Переключить mute; возвращает новое состояние (true — выключен). */
  toggleMute(): boolean {
    this.mutedFlag = !this.mutedFlag;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(
        this.mutedFlag ? 0 : AUDIO.masterVolume,
        this.ctx.currentTime,
        0.01,
      );
    }
    return this.mutedFlag;
  }

  /** Создать/возобновить AudioContext по первому жесту пользователя (клик/клавиша). */
  unlock(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.mutedFlag ? 0 : AUDIO.masterVolume;
      this.master.connect(this.ctx.destination);
      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Проиграть звуки по событиям симуляции за кадр (с троттлингом). */
  handleEvents(events: readonly SimEvent[], timeSec: number = this.nowSec()): void {
    if (this.mutedFlag || !this.ctx || !this.master) return;
    for (const event of events) {
      const id = soundForEvent(event);
      if (id) this.play(id, timeSec);
    }
  }

  /** Сыграть звук по идентификатору (UI-«тик» и события мира). */
  play(id: SoundId, timeSec: number = this.nowSec()): void {
    if (this.mutedFlag || !this.ctx || !this.master) return;
    if (!this.gate.allow(id, timeSec)) return;
    switch (id) {
      case 'tick':
        this.tone('square', 1000, 1000, 0, 0.03, 0.12);
        break;
      case 'unitReady':
        this.tone('sine', 660, 660, 0, 0.07, 0.18);
        this.tone('sine', 880, 880, 0.08, 0.1, 0.18);
        break;
      case 'archerShot':
        this.noise(0, 0.12, 0.18, 'bandpass', 2200, 700, 1.5);
        break;
      case 'meleeHit':
        this.tone('triangle', 170, 90, 0, 0.06, 0.22);
        this.noise(0, 0.04, 0.1, 'lowpass', 900, 300);
        break;
      case 'towerShot':
        this.tone('sine', 110, 48, 0, 0.22, 0.35);
        this.noise(0, 0.18, 0.12, 'lowpass', 400, 100);
        break;
      case 'collapse':
        this.noise(0, 0.45, 0.28, 'lowpass', 1200, 120, 0.8);
        this.tone('sawtooth', 120, 50, 0, 0.3, 0.12);
        break;
      case 'alert':
        this.tone('square', 880, 880, 0, 0.08, 0.16);
        this.tone('square', 880, 880, 0.12, 0.08, 0.16);
        break;
      case 'victory':
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) =>
          this.tone('sine', freq, freq, i * 0.12, 0.3, 0.16),
        );
        break;
      case 'defeat':
        [392, 329.63, 261.63, 196].forEach((freq, i) =>
          this.tone('sine', freq, freq, i * 0.14, 0.34, 0.16),
        );
        break;
    }
  }

  private nowSec(): number {
    return typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    fillNoise(data);
    return buffer;
  }

  private tone(
    type: OscillatorType,
    freqFrom: number,
    freqTo: number,
    startOffset: number,
    duration: number,
    peak: number,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqFrom, t0);
    if (freqTo !== freqFrom) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqTo), t0 + duration);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), t0 + Math.min(0.01, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  private noise(
    startOffset: number,
    duration: number,
    peak: number,
    filterType: BiquadFilterType,
    freqFrom: number,
    freqTo: number,
    q = 1,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    const buffer = this.noiseBuffer;
    if (!ctx || !master || !buffer) return;
    const t0 = ctx.currentTime + startOffset;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freqFrom, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t0 + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.0001, peak), t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }
}

import type { GameEventMap } from '../types/game';
import type { EventBus } from './EventBus';

type SfxKind = GameEventMap['audio:play']['sfx'];

interface WindowWithWebkitAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
}

export class AudioEngine {
  private readonly unsubscribe: () => void;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private disposed = false;

  constructor(events: EventBus) {
    this.unsubscribe = events.on('audio:play', ({ sfx }) => {
      this.play(sfx);
    });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      try {
        this.masterGain.gain.setValueAtTime(muted ? 0 : 0.35, this.ctx.currentTime);
      } catch {
        this.masterGain.gain.value = muted ? 0 : 0.35;
      }
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  unlock(): void {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        Promise.resolve(ctx.resume()).catch(() => {});
      } catch {
        // Graceful fallback
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (this.disposed || typeof window === 'undefined') return null;

    const AudioCtx =
      window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      const ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.35;
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.masterGain = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer) return this.noiseBuffer;
    try {
      const length = Math.floor(ctx.sampleRate * 0.8);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
      return buffer;
    } catch {
      return null;
    }
  }

  private play(sfx: SfxKind): void {
    if (this.disposed || this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    if (ctx.state === 'suspended') {
      try {
        Promise.resolve(ctx.resume()).catch(() => {});
      } catch {
        // Ignore
      }
    }

    const now = ctx.currentTime;
    try {
      switch (sfx) {
        case 'lance':
          this.playTone(ctx, 'sawtooth', 980, 320, now, 0.14, 0.22);
          this.playTone(ctx, 'sine', 1650, 740, now, 0.11, 0.16);
          break;
        case 'plasma_charge':
          this.playTone(ctx, 'sine', 220, 680, now, 0.28, 0.18);
          this.playTone(ctx, 'triangle', 440, 1100, now, 0.28, 0.12);
          break;
        case 'plasma_boom':
          this.playNoise(ctx, now, 0.48, 340, 'lowpass', 0.45);
          this.playTone(ctx, 'sine', 140, 32, now, 0.5, 0.5);
          break;
        case 'beam':
          this.playTone(ctx, 'sawtooth', 180, 145, now, 0.55, 0.24);
          this.playTone(ctx, 'sine', 520, 610, now, 0.55, 0.15);
          this.playNoise(ctx, now, 0.45, 1800, 'bandpass', 0.2);
          break;
        case 'starfall':
          for (let i = 0; i < 4; i++) {
            const t = now + i * 0.08;
            this.playTone(ctx, 'sine', 1400 - i * 120, 420, t, 0.16, 0.16);
          }
          break;
        case 'dash':
          this.playNoise(ctx, now, 0.16, 2200, 'bandpass', 0.22);
          this.playTone(ctx, 'triangle', 540, 1180, now, 0.12, 0.14);
          break;
        case 'barrier':
          this.playTone(ctx, 'sine', 420, 660, now, 0.18, 0.18);
          this.playTone(ctx, 'triangle', 840, 990, now + 0.03, 0.16, 0.1);
          break;
        case 'parry':
          this.playTone(ctx, 'sine', 880, 1760, now, 0.18, 0.28);
          this.playTone(ctx, 'triangle', 1320, 2640, now + 0.04, 0.2, 0.22);
          break;
        case 'giant_slam':
          this.playNoise(ctx, now, 0.42, 220, 'lowpass', 0.48);
          this.playTone(ctx, 'sine', 95, 28, now, 0.45, 0.55);
          break;
        case 'giant_roar':
          this.playTone(ctx, 'sawtooth', 135, 62, now, 0.6, 0.3);
          this.playNoise(ctx, now, 0.55, 520, 'bandpass', 0.25);
          break;
        case 'hit':
          this.playTone(ctx, 'triangle', 320, 110, now, 0.09, 0.2);
          break;
        case 'crit':
          this.playTone(ctx, 'sine', 780, 1480, now, 0.14, 0.24);
          this.playTone(ctx, 'triangle', 1170, 580, now + 0.02, 0.14, 0.18);
          break;
        case 'victory': {
          const notes = [523.25, 659.25, 783.99, 1046.5];
          notes.forEach((freq, idx) => {
            this.playTone(ctx, 'triangle', freq, freq, now + idx * 0.11, 0.35, 0.22);
          });
          break;
        }
        case 'defeat': {
          const notes = [392, 349.23, 311.13, 261.63];
          notes.forEach((freq, idx) => {
            this.playTone(ctx, 'sawtooth', freq, freq * 0.94, now + idx * 0.16, 0.32, 0.16);
          });
          break;
        }
      }
    } catch {
      // Ignore Web Audio scheduling errors in restricted contexts
    }
  }

  private playTone(
    ctx: AudioContext,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    startTime: number,
    duration: number,
    peakGain: number
  ): void {
    if (!this.masterGain) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.015, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private playNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterFreq: number,
    filterType: BiquadFilterType,
    peakGain: number
  ): void {
    if (!this.masterGain) return;
    const buffer = this.getNoiseBuffer(ctx);
    if (!buffer) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    if (this.ctx) {
      try {
        Promise.resolve(this.ctx.close()).catch(() => {});
      } catch {
        // Ignore
      }
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
    }
  }
}

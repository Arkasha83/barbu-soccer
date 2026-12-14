// Sound: the original 2008 WAVs (grunts, whistle, goal, jingle) plus a few synthesized
// extras (kick thud, board knock, post clang, crowd). Web Audio, unlocked on first input.

import type { Match, MatchEvent } from '../engine/Match';

const WAVS = {
  grunt: 'original/sounds/grunt.wav',
  grunt2: 'original/sounds/grunt2.wav',
  whistle: 'original/sounds/whistle.wav',
  goal: 'original/sounds/goal.wav',
  jingle: 'original/sounds/bs.wav',
} as const;

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers: Partial<Record<keyof typeof WAVS, AudioBuffer>> = {};
  private crowd: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  muted = false;

  /** Must be called from a user gesture (browsers block audio until then). */
  unlock(): void {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    this.master.connect(this.ctx.destination);
    for (const [k, url] of Object.entries(WAVS)) {
      fetch(url).then((r) => r.arrayBuffer()).then((b) => this.ctx!.decodeAudioData(b)).then((buf) => { this.buffers[k as keyof typeof WAVS] = buf; }).catch(() => {});
    }
    this.startCrowd();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.02);
  }

  play(name: keyof typeof WAVS, volume = 1, rate = 1): void {
    const ctx = this.ctx;
    const buf = this.buffers[name];
    if (!ctx || !buf || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = volume;
    src.connect(g).connect(this.master);
    src.start();
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noiseBuffer(seconds: number): AudioBuffer | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  private noise(dur: number, vol: number, freq: number, q = 1): void {
    const ctx = this.ctx;
    const buf = this.noiseBuffer(dur);
    if (!ctx || !buf || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start();
  }

  /** Low crowd murmur that swells after goals. */
  private startCrowd(): void {
    const ctx = this.ctx;
    const buf = this.noiseBuffer(2);
    if (!ctx || !buf || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 700;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(f).connect(gain).connect(this.master);
    src.start();
    this.crowd = { src, gain };
  }

  /** Crowd level 0..1 (menus 0, in play ~0.25). */
  setCrowd(level: number): void {
    if (!this.crowd || !this.ctx) return;
    this.crowd.gain.gain.setTargetAtTime(level * 0.12, this.ctx.currentTime, 0.4);
  }

  private cheer(): void {
    if (!this.crowd || !this.ctx) return;
    const g = this.crowd.gain.gain;
    const t = this.ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0.5, t + 0.25);
    g.setTargetAtTime(0.03, t + 1.6, 0.8);
  }

  /** Map match events to sounds. Team 0's barbu grunts low, team 1 high, like the original. */
  onEvents(m: Match, events: MatchEvent[]): void {
    for (const e of events) {
      switch (e.kind) {
        case 'kick':
          this.noise(0.08, Math.min(0.9, e.power / 500), 220, 1.2);
          this.tone(110, 0.12, 'sine', 0.5, 50);
          if (e.power > 380) this.play(m.players[e.team].barbu === 'brun' ? 'grunt' : 'grunt2', 0.8);
          break;
        case 'touch':
          this.noise(0.05, 0.25, 300, 1);
          if (Math.random() < 0.25) this.play(m.players[e.team].barbu === 'brun' ? 'grunt' : 'grunt2', 0.5, 1.1);
          break;
        case 'wall':
          this.noise(0.09, Math.min(0.5, e.speed / 600), 160, 2);
          break;
        case 'post':
          this.tone(1180, 0.5, 'triangle', 0.25, 1100);
          this.tone(1770, 0.35, 'sine', 0.12);
          break;
        case 'net':
          this.noise(0.15, Math.min(0.4, e.speed / 700), 900, 0.7);
          break;
        case 'bump':
          this.noise(0.07, 0.3, 140, 1.5);
          this.play(Math.random() < 0.5 ? 'grunt' : 'grunt2', 0.45, 0.9);
          break;
        case 'goal':
          this.play('goal', 1);
          this.cheer();
          break;
        case 'whistle':
          this.play('whistle', 0.8);
          break;
        case 'fulltime':
          this.play('whistle', 0.9);
          setTimeout(() => this.play('whistle', 0.9), 450);
          setTimeout(() => this.play('whistle', 1, 0.9), 900);
          break;
        default:
          break;
      }
    }
  }

  click(): void {
    this.tone(880, 0.05, 'square', 0.06);
  }
}

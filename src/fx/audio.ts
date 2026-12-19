// All sound effects are synthesized with WebAudio (no audio assets).
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastHit = 0;
  muted = false;

  /** Must be called from a user gesture. */
  unlock(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    void this.ctx.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.5;
  }

  private tone(
    freq: number,
    to: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    delay = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  private burstNoise(dur: number, freq: number, q: number, vol: number, delay = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || this.muted) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  /** Wooden clack, louder for harder impacts (0..1). */
  hit(strength: number): void {
    const now = performance.now();
    if (now - this.lastHit < 35) return;
    this.lastHit = now;
    const s = Math.min(1, strength);
    this.burstNoise(0.06 + s * 0.05, 1800 + Math.random() * 900, 6, 0.25 + s * 0.6);
    this.tone(900 + Math.random() * 300, 500, 0.06, 'triangle', 0.08 + s * 0.15);
  }

  flick(power: number): void {
    this.burstNoise(0.08, 3200, 3, 0.5);
    this.tone(300 + power * 500, 1400 + power * 1200, 0.25, 'square', 0.12);
  }

  pull(power: number): void {
    this.tone(200 + power * 600, 220 + power * 620, 0.05, 'sine', 0.05);
  }

  knockout(): void {
    this.burstNoise(0.6, 120, 0.7, 1.0);
    this.tone(180, 40, 0.5, 'sawtooth', 0.35);
    [660, 880, 1320].forEach((f, i) => this.tone(f, f * 1.01, 0.15, 'square', 0.12, 0.08 + i * 0.07));
  }

  flip(): void {
    [523, 784, 1046, 1568].forEach((f, i) => this.tone(f, f, 0.18, 'triangle', 0.18, i * 0.06));
  }

  combo(n: number): void {
    for (let i = 0; i < Math.min(n, 6); i++) this.tone(600 + i * 150, 900 + i * 200, 0.12, 'square', 0.12, i * 0.07);
  }

  turn(): void {
    this.tone(880, 1320, 0.12, 'sine', 0.15);
    this.tone(1320, 1760, 0.12, 'sine', 0.12, 0.1);
  }

  win(): void {
    const notes = [523, 659, 784, 1046, 784, 1046, 1318];
    notes.forEach((f, i) => this.tone(f, f, 0.22, 'square', 0.16, i * 0.12));
    for (let i = 0; i < 6; i++) this.burstNoise(0.4, 400 + i * 300, 1, 0.4, 0.9 + i * 0.25);
  }

  lose(): void {
    [392, 370, 349, 262].forEach((f, i) => this.tone(f, f * 0.97, 0.4, 'sawtooth', 0.14, i * 0.3));
  }

  draw(): void {
    [523, 523, 392].forEach((f, i) => this.tone(f, f, 0.25, 'triangle', 0.16, i * 0.2));
  }
}

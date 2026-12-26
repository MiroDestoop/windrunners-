// Sound effects with Web Audio: no files. On/off is kept in localStorage.

const KEY = 'windrunners-sound';
let ctx: AudioContext | null = null;
let on = localStorage.getItem(KEY) !== 'off';

export function soundOn(): boolean {
  return on;
}

export function toggleSound(): boolean {
  on = !on;
  localStorage.setItem(KEY, on ? 'on' : 'off');
  return on;
}

function ac(): AudioContext | null {
  if (!on) return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function tone(freq: number, dur: number, opts: { type?: OscillatorType; gain?: number; delay?: number; slide?: number } = {}) {
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime + (opts.delay ?? 0);
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = opts.type ?? 'sine';
  o.frequency.setValueAtTime(freq, t0);
  if (opts.slide) o.frequency.exponentialRampToValueAtTime(opts.slide, t0 + dur);
  g.gain.setValueAtTime(opts.gain ?? 0.15, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(c.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

function noise(dur: number, opts: { gain?: number; delay?: number; freq?: number } = {}) {
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime + (opts.delay ?? 0);
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = opts.freq ?? 1200;
  const g = c.createGain();
  g.gain.value = opts.gain ?? 0.3;
  src.connect(f).connect(g).connect(c.destination);
  src.start(t0);
}

export const sfx = {
  roll(n: number) {
    for (let i = 0; i < Math.min(n, 6); i++) noise(0.05, { delay: i * 0.045 + Math.random() * 0.02, freq: 1800 + Math.random() * 1500, gain: 0.25 });
  },
  keep() {
    tone(660, 0.08, { type: 'triangle', gain: 0.1 });
  },
  storm() {
    noise(0.25, { freq: 300, gain: 0.4 });
    tone(110, 0.3, { type: 'sawtooth', gain: 0.06, slide: 60 });
  },
  crash() {
    noise(0.6, { freq: 200, gain: 0.6 });
    tone(180, 0.6, { type: 'sawtooth', gain: 0.1, slide: 40 });
  },
  move() {
    noise(0.5, { freq: 700, gain: 0.15 });
  },
  buy() {
    tone(880, 0.12, { type: 'triangle', gain: 0.1 });
    tone(1320, 0.18, { type: 'triangle', gain: 0.1, delay: 0.08 });
  },
  turn() {
    tone(520, 0.1, { gain: 0.08 });
    tone(780, 0.12, { gain: 0.08, delay: 0.1 });
  },
  win() {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, { type: 'triangle', gain: 0.12, delay: i * 0.13 }));
  },
  error() {
    tone(200, 0.15, { type: 'square', gain: 0.05 });
  },
};

// Procedural WebAudio sound effects and music (no asset files).

export class Audio {
  constructor() {
    this.ctx = null;
    this.sfxVol = 0.8;
    this.musicVol = 0.45;
    this.musicOn = false;
    this.musicWanted = false;
    this.aimNode = null;
    this.lastPlay = new Map();
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const c = this.ctx;
    this.master = c.createGain();
    this.master.gain.value = 0.9;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(c.destination);
    this.sfx = c.createGain();
    this.sfx.gain.value = this.sfxVol;
    this.sfx.connect(this.master);
    this.music = c.createGain();
    this.music.gain.value = this.musicVol * 0.5;
    this.music.connect(this.master);
    const len = c.sampleRate;
    this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    if (this.musicWanted) this.startMusic();
  }

  setSfx(v) {
    this.sfxVol = v;
    if (this.sfx) this.sfx.gain.value = v;
  }
  setMusic(v) {
    this.musicVol = v;
    if (this.music) this.music.gain.value = v * 0.5;
    if (v <= 0.001) this.stopMusic();
    else if (this.musicWanted) this.startMusic();
  }

  _throttle(key, ms) {
    const now = performance.now();
    const last = this.lastPlay.get(key) || 0;
    if (now - last < ms) return false;
    this.lastPlay.set(key, now);
    return true;
  }

  _osc(type, f0, f1, dur, vol, when = 0, dest = this.sfx) {
    const c = this.ctx;
    const t = c.currentTime + when;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
    return o;
  }

  _noise(dur, vol, f0, f1, q = 1, when = 0, type = 'bandpass') {
    const c = this.ctx;
    const t = c.currentTime + when;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  play(name, p = {}) {
    if (!this.ctx || this.sfxVol <= 0) return;
    switch (name) {
      case 'hit': {
        if (!this._throttle('hit', 45)) return;
        const pw = Math.min(1, (p.power || 5) / 14);
        this._osc('sine', 180 - pw * 80, 50, 0.18 + pw * 0.12, 0.35 + pw * 0.4);
        this._noise(0.08 + pw * 0.1, 0.25 + pw * 0.35, 2400, 600, 0.8);
        this._osc('triangle', 520 + Math.random() * 120, 260, 0.06, 0.1 * pw);
        break;
      }
      case 'bump':
        if (!this._throttle('bump', 60)) return;
        this._osc('square', 220, 110, 0.07, 0.08);
        break;
      case 'fall':
        this._osc('sine', 600, 90, 0.9, 0.18);
        this._osc('triangle', 300, 60, 0.9, 0.1);
        break;
      case 'ko':
        this._osc('sine', 90, 30, 1.1, 0.7);
        this._noise(0.9, 0.5, 900, 80, 0.7, 0, 'lowpass');
        this._osc('sawtooth', 1200, 300, 0.4, 0.06, 0.02);
        this._osc('triangle', 1600, 1580, 0.5, 0.08, 0.05);
        break;
      case 'count':
        this._osc('square', 440, 440, 0.12, 0.12);
        break;
      case 'go':
        this._osc('square', 660, 660, 0.35, 0.12);
        this._osc('square', 990, 990, 0.35, 0.08);
        this._osc('sine', 1320, 1320, 0.45, 0.08, 0.02);
        break;
      case 'land':
        if (!this._throttle('land', 60)) return;
        this._osc('sine', 140, 60, 0.15, 0.25);
        this._noise(0.08, 0.12, 1200, 300, 0.7);
        break;
      case 'shock':
        this._osc('sine', 110, 32, 0.5, 0.45);
        this._noise(0.35, 0.35, 1600, 120, 0.6);
        break;
      case 'pu_spawn':
        [0, 0.07, 0.14, 0.21].forEach((w, i) => this._osc('triangle', 880 * Math.pow(1.26, i), 880 * Math.pow(1.26, i), 0.25, 0.09, w));
        break;
      case 'pu_pick':
        this._osc('sawtooth', 300, 1200, 0.35, 0.12);
        this._osc('sine', 600, 2400, 0.35, 0.1);
        break;
      case 'fire':
        this._osc('sawtooth', 1400, 80, 0.45, 0.22);
        this._noise(0.45, 0.35, 5000, 200, 0.6);
        break;
      case 'dash':
        if (!this._throttle('dash', 80)) return;
        this._osc('sawtooth', 220, 700, 0.18, 0.14);
        this._noise(0.2, 0.22, 900, 3200, 0.9);
        break;
      case 'dodge':
        if (!this._throttle('dodge', 80)) return;
        this._osc('sine', 900, 380, 0.12, 0.1);
        this._noise(0.1, 0.14, 3800, 1200, 1.2);
        break;
      case 'byhit':
        this._osc('sine', 70, 28, 1.2, 0.9);
        this._noise(0.6, 0.6, 3000, 100, 0.5);
        this._osc('square', 220, 55, 0.5, 0.18);
        break;
      case 'zone_warn':
        [0, 0.18, 0.36].forEach((w) => this._osc('square', 880, 660, 0.12, 0.08, w));
        break;
      case 'zone_drop':
        this._noise(1.2, 0.5, 400, 40, 0.6, 0, 'lowpass');
        this._osc('sine', 60, 30, 1, 0.5);
        break;
      case 'tile':
        if (!this._throttle('tile', 50)) return;
        this._noise(0.25, 0.15, 1800, 200, 1.5);
        this._osc('triangle', 300 + Math.random() * 200, 80, 0.2, 0.05);
        break;
      case 'obst':
        this._osc('sawtooth', 80, 160, 0.25, 0.12);
        this._noise(0.3, 0.15, 600, 1600, 1.2);
        break;
      case 'camp':
        this._osc('square', 200, 180, 0.15, 0.08);
        this._osc('square', 200, 180, 0.15, 0.08, 0.2);
        break;
      case 'sudden':
        [0, 0.25, 0.5].forEach((w) => this._osc('sawtooth', 110, 105, 0.22, 0.15, w));
        break;
      case 'win':
        [523, 659, 784, 1047].forEach((f, i) => this._osc('triangle', f, f, 0.5, 0.12, i * 0.11));
        break;
      case 'lose':
        [392, 330, 262].forEach((f, i) => this._osc('triangle', f, f * 0.98, 0.45, 0.1, i * 0.16));
        break;
      case 'click':
        this._osc('triangle', 1200, 900, 0.05, 0.06);
        break;
      case 'emote':
        this._osc('sine', 900, 1300, 0.12, 0.06);
        break;
      default:
    }
  }

  aimStart() {
    if (!this.ctx || this.aimNode) return;
    const c = this.ctx;
    const o = c.createOscillator();
    const o2 = c.createOscillator();
    const g = c.createGain();
    o.type = 'sawtooth';
    o2.type = 'square';
    o.frequency.value = 110;
    o2.frequency.value = 112;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 400;
    f.Q.value = 6;
    g.gain.value = 0.0001;
    g.gain.exponentialRampToValueAtTime(0.12, c.currentTime + 0.1);
    o.connect(f);
    o2.connect(f);
    f.connect(g).connect(this.sfx);
    o.start();
    o2.start();
    this.aimNode = { o, o2, g, f };
  }
  aimUpdate(k) {
    if (!this.aimNode) return;
    const t = this.ctx.currentTime;
    this.aimNode.o.frequency.setTargetAtTime(110 + k * 330, t, 0.05);
    this.aimNode.o2.frequency.setTargetAtTime(112 + k * 340, t, 0.05);
    this.aimNode.f.frequency.setTargetAtTime(400 + k * 2600, t, 0.05);
  }
  aimStop() {
    if (!this.aimNode) return;
    const { o, o2, g } = this.aimNode;
    const t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
    o.stop(t + 0.1);
    o2.stop(t + 0.1);
    this.aimNode = null;
  }

  // ------------------------------------------------------------- music
  wantMusic(on) {
    this.musicWanted = on;
    if (on) this.startMusic();
    else this.stopMusic();
  }

  startMusic() {
    if (!this.ctx || this.musicOn || this.musicVol <= 0.001) return;
    this.musicOn = true;
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.1;
    this.timer = setInterval(() => this._schedule(), 50);
  }

  stopMusic() {
    this.musicOn = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  _schedule() {
    if (!this.ctx) return;
    const bpm = 112;
    const s16 = 60 / bpm / 4;
    // Am - F - C - G progression, synthwave arps
    const roots = [57, 53, 60, 55];
    const chords = [
      [0, 3, 7, 12],
      [0, 4, 7, 12],
      [0, 4, 7, 11],
      [0, 4, 7, 10],
    ];
    while (this.nextTime < this.ctx.currentTime + 0.2) {
      const bar = Math.floor(this.step / 16) % 4;
      const s = this.step % 16;
      const root = roots[bar];
      const ch = chords[bar];
      const when = this.nextTime - this.ctx.currentTime;
      const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
      if (s % 2 === 0) this._mnote('sawtooth', midi(root - 24 + (s % 8 === 6 ? 12 : 0)), s16 * 1.8, 0.16, when, 500);
      const arp = ch[(s * 3) % 4] + (s >= 8 ? 12 : 0);
      this._mnote('square', midi(root + arp), s16 * 0.9, 0.045, when, 2200);
      if (s % 4 === 0) this._kick(when);
      if (s % 8 === 4) this._snare(when);
      if (s % 2 === 1) this._hat(when);
      this.nextTime += s16;
      this.step++;
    }
  }

  _mnote(type, f, dur, vol, when, cutoff) {
    const c = this.ctx;
    const t = c.currentTime + Math.max(0, when);
    const o = c.createOscillator();
    const fl = c.createBiquadFilter();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = f;
    fl.type = 'lowpass';
    fl.frequency.value = cutoff;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(fl).connect(g).connect(this.music);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  _kick(when) {
    const c = this.ctx;
    const t = c.currentTime + Math.max(0, when);
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g).connect(this.music);
    o.start(t);
    o.stop(t + 0.22);
  }
  _snare(when) {
    const c = this.ctx;
    const t = c.currentTime + Math.max(0, when);
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 1200;
    const g = c.createGain();
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    s.connect(f).connect(g).connect(this.music);
    s.start(t, Math.random() * 0.5);
    s.stop(t + 0.18);
  }
  _hat(when) {
    const c = this.ctx;
    const t = c.currentTime + Math.max(0, when);
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7000;
    const g = c.createGain();
    g.gain.setValueAtTime(0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    s.connect(f).connect(g).connect(this.music);
    s.start(t, Math.random() * 0.5);
    s.stop(t + 0.05);
  }
}

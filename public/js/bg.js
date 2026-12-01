// "Higher dimension" backdrop: rotating 4D polytopes, drifting shards and a receding polygon grid.

const TESS_V = [];
for (let i = 0; i < 16; i++) TESS_V.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1, i & 8 ? 1 : -1]);
const TESS_E = [];
for (let i = 0; i < 16; i++)
  for (let j = i + 1; j < 16; j++) {
    const d = i ^ j;
    if (d && (d & (d - 1)) === 0) TESS_E.push([i, j]);
  }

// 24-cell: permutations of (±1, ±1, 0, 0)
const C24_V = [];
for (let a = 0; a < 4; a++)
  for (let b = a + 1; b < 4; b++)
    for (const sa of [-1, 1])
      for (const sb of [-1, 1]) {
        const v = [0, 0, 0, 0];
        v[a] = sa;
        v[b] = sb;
        C24_V.push(v);
      }
const C24_E = [];
for (let i = 0; i < C24_V.length; i++)
  for (let j = i + 1; j < C24_V.length; j++) {
    let d = 0;
    for (let k = 0; k < 4; k++) d += (C24_V[i][k] - C24_V[j][k]) ** 2;
    if (Math.abs(d - 2) < 1e-6) C24_E.push([i, j]);
  }

function rot4(v, t, speed = 1) {
  let [x, y, z, w] = v;
  const a = t * 0.31 * speed;
  const b = t * 0.23 * speed;
  const c = t * 0.17 * speed;
  let ca = Math.cos(a);
  let sa = Math.sin(a);
  [x, w] = [x * ca - w * sa, x * sa + w * ca];
  ca = Math.cos(b);
  sa = Math.sin(b);
  [y, w] = [y * ca - w * sa, y * sa + w * ca];
  ca = Math.cos(c);
  sa = Math.sin(c);
  [x, z] = [x * ca - z * sa, x * sa + z * ca];
  [y, z] = [y * Math.cos(0.5) - z * Math.sin(0.5), y * Math.sin(0.5) + z * Math.cos(0.5)];
  return [x, y, z, w];
}

const _pts = [];
export function drawPolytope(ctx, cx, cy, size, t, alpha = 1, kind = 'tess', speed = 1) {
  const V = kind === 'tess' ? TESS_V : C24_V;
  const E = kind === 'tess' ? TESS_E : C24_E;
  _pts.length = 0;
  for (const v of V) {
    const [x, y, z, w] = rot4(v, t, speed);
    const k4 = 1 / (2.6 - w);
    const X = x * k4;
    const Y = y * k4;
    const Z = z * k4;
    const k3 = 1 / (2.4 - Z);
    _pts.push([cx + X * k3 * size, cy + Y * k3 * size, w]);
  }
  ctx.lineWidth = Math.max(1, size / 260);
  for (const [i, j] of E) {
    const p = _pts[i];
    const q = _pts[j];
    const wm = (p[2] + q[2]) / 2;
    const hue = 190 + (wm + 1) * 60;
    ctx.strokeStyle = `hsla(${hue}, 100%, 65%, ${alpha * (0.35 + 0.25 * (wm + 1))})`;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
    ctx.stroke();
  }
  for (const p of _pts) {
    ctx.fillStyle = `rgba(255,255,255,${alpha * (0.35 + 0.3 * (p[2] + 1))})`;
    const s = Math.max(1.5, size / 160) * (1 + p[2] * 0.3);
    ctx.fillRect(p[0] - s / 2, p[1] - s / 2, s, s);
  }
}

export class Background {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.t = 0;
    this.px = 0;
    this.py = 0;
    this.tx = 0;
    this.ty = 0;
    this.shards = Array.from({ length: 28 }, () => this._shard(true));
    window.addEventListener('pointermove', (e) => {
      this.tx = (e.clientX / window.innerWidth - 0.5) * 2;
      this.ty = (e.clientY / window.innerHeight - 0.5) * 2;
    });
  }
  _shard(initial) {
    return {
      x: Math.random(),
      y: initial ? Math.random() : 1.1,
      z: 0.3 + Math.random() * 0.9,
      r: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.6,
      vy: -(0.008 + Math.random() * 0.02),
      s: 6 + Math.random() * 22,
      hue: [190, 285, 320, 45][(Math.random() * 4) | 0],
      sides: 3 + ((Math.random() * 3) | 0),
    };
  }
  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
  }
  render(dt) {
    this.resize();
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.t += dt;
    this.px += (this.tx - this.px) * Math.min(1, dt * 2);
    this.py += (this.ty - this.py) * Math.min(1, dt * 2);
    const g = ctx.createRadialGradient(W * 0.62, H * 0.42, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    g.addColorStop(0, '#1a1240');
    g.addColorStop(0.45, '#0b0a1c');
    g.addColorStop(1, '#040309');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    this._grid(ctx, W, H);
    const S = Math.min(W, H);
    drawPolytope(ctx, W * 0.7 + this.px * 18 * this.dpr, H * 0.45 + this.py * 12 * this.dpr, S * 0.95, this.t, 0.55, 'tess', 0.8);
    drawPolytope(ctx, W * 0.14 - this.px * 30 * this.dpr, H * 0.18 - this.py * 20 * this.dpr, S * 0.32, this.t * 1.3 + 5, 0.25, 'c24', 0.7);
    for (const s of this.shards) {
      s.y += s.vy * dt * s.z;
      s.r += s.vr * dt;
      if (s.y < -0.1) Object.assign(s, this._shard(false));
      const x = s.x * W + this.px * 40 * s.z * this.dpr;
      const y = s.y * H + this.py * 26 * s.z * this.dpr;
      const size = s.s * s.z * this.dpr;
      ctx.beginPath();
      for (let i = 0; i < s.sides; i++) {
        const a = s.r + (i / s.sides) * Math.PI * 2;
        ctx.lineTo(x + Math.cos(a) * size, y + Math.sin(a) * size * 0.7);
      }
      ctx.closePath();
      ctx.fillStyle = `hsla(${s.hue}, 100%, 60%, ${0.05 + 0.08 * s.z})`;
      ctx.fill();
      ctx.strokeStyle = `hsla(${s.hue}, 100%, 70%, ${0.15 + 0.25 * s.z})`;
      ctx.lineWidth = this.dpr;
      ctx.stroke();
    }
  }
  _grid(ctx, W, H) {
    const horizon = H * 0.62;
    const vx = W * 0.5 + this.px * 30 * this.dpr;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizon, W, H - horizon);
    ctx.clip();
    const fade = ctx.createLinearGradient(0, horizon, 0, H);
    fade.addColorStop(0, 'rgba(255,63,216,0)');
    fade.addColorStop(1, 'rgba(255,63,216,0.35)');
    ctx.strokeStyle = fade;
    ctx.lineWidth = this.dpr;
    const off = (this.t * 0.35) % 1;
    for (let i = 0; i < 14; i++) {
      const k = (i + off) / 14;
      const y = horizon + (H - horizon) * k * k;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    for (let i = -16; i <= 16; i++) {
      ctx.beginPath();
      ctx.moveTo(vx + i * W * 0.02, horizon);
      ctx.lineTo(vx + i * W * 0.22, H);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(vx + i * W * 0.02, horizon);
      ctx.lineTo(vx + (i + 1) * W * 0.22, H);
      ctx.globalAlpha = 0.35;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
}

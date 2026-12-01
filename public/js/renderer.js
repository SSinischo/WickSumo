// Canvas 2.5D renderer for WickSumo matches.
import { hexToRgb, rgba, mix, identity3, roll3, orthonormalize, drawPolyBall } from './mesh.js';
import { drawPolytope } from './bg.js';
import { octVertices, TILE, polyNorm } from '../shared/arena.js';
import { TUNE } from '../shared/config.js';

const TAU = Math.PI * 2;
const TRAIL_TINT = [[255, 200, 61], [34, 229, 255], [61, 255, 176]]; // Baba Yaga, dash, dodge
const SQ3 = Math.sqrt(3);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const PLATFORM_T = 1.6;
const TILE_T = 1.2;

export class Camera {
  constructor() {
    this.pitch = 0.8;
    this.sp = Math.sin(this.pitch);
    this.cp = Math.cos(this.pitch);
    this.cx = 0;
    this.cy = 0;
    this.R = 14;
    this.pos = [0, 0, 0];
    this.out = [0, 0, 0];
    this.W = 1;
    this.H = 1;
    this.F = 1;
    this.shakeAmt = 0;
    this.sx = 0;
    this.sy = 0;
    this.midY = 0.56;
  }
  setViewport(W, H) {
    this.W = W;
    this.H = H;
    this._update();
  }
  frame(tx, ty, R, dt, snap) {
    const k = snap ? 1 : 1 - Math.exp(-dt * 2.6);
    this.cx += (tx - this.cx) * k;
    this.cy += (ty - this.cy) * k;
    this.R += (R - this.R) * (snap ? 1 : 1 - Math.exp(-dt * 1.8));
    this.shakeAmt *= Math.exp(-dt * 7);
    const s = this.shakeAmt * Math.min(this.W, this.H) * 0.012;
    this.sx = (Math.random() - 0.5) * s;
    this.sy = (Math.random() - 0.5) * s;
    this._update();
  }
  shake(a) {
    this.shakeAmt = Math.min(2.5, this.shakeAmt + a);
  }
  _update() {
    const D = this.R * 3.0;
    this.D = D;
    this.pos[0] = this.cx;
    this.pos[1] = this.cy - D * this.cp;
    this.pos[2] = D * this.sp;
    // Fit the framed disc (plus platform thickness / ball height) between the HUD and the screen bottom.
    const rel = (y, z) => {
      const dy = y - this.pos[1];
      const dz = z - this.pos[2];
      return -(dy * this.sp + dz * this.cp) / (dy * this.cp - dz * this.sp);
    };
    const nearN = rel(this.cy - this.R, -1.8);
    const farN = rel(this.cy + this.R, 2.8);
    const top = this.H * 0.12;
    const bottom = this.H * 0.985;
    const avail = bottom - top;
    this.F = Math.min(avail / (nearN - farN), (this.W * 0.46 * D) / this.R);
    this.mid = (top + bottom) / 2 - ((nearN + farN) / 2) * this.F;
  }
  project(x, y, z) {
    const dx = x - this.pos[0];
    const dy = y - this.pos[1];
    const dz = z - this.pos[2];
    const yc = dy * this.sp + dz * this.cp;
    let zc = dy * this.cp - dz * this.sp;
    if (zc < 0.5) zc = 0.5;
    const f = this.F / zc;
    this.out[0] = this.W / 2 + dx * f + this.sx;
    this.out[1] = this.mid - yc * f + this.sy;
    this.out[2] = f;
    return this.out;
  }
  // Same as project() but returns a fresh array (for when two points are needed at once).
  p(x, y, z) {
    const o = this.project(x, y, z);
    return [o[0], o[1], o[2]];
  }
  unproject(sx, sy) {
    const xn = (sx - this.W / 2 - this.sx) / this.F;
    const yn = -(sy - this.mid - this.sy) / this.F;
    const dx = xn;
    const dy = yn * this.sp + this.cp;
    const dz = yn * this.cp - this.sp;
    if (dz >= -1e-4) return null;
    const t = -this.pos[2] / dz;
    return [this.pos[0] + dx * t, this.pos[1] + dy * t];
  }
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cam = new Camera();
    this.quality = 'auto';
    this.dprCap = 2;
    this.frameTimes = [];
    this.time = 0;
    this.reset();
  }

  setQuality(q) {
    this.quality = q;
    this.dprCap = q === 'low' ? 1 : 2;
    this.resize(true);
  }

  reset() {
    this.vis = new Map();
    this.tileVis = null;
    this.parts = [];
    this.rings = [];
    this.texts = [];
    this.banners = [];
    this.beams = [];
    this.pieces = [];
    this.flash = 0;
    this.flashColor = [255, 255, 255];
    this.prevOuter = null;
    this.prevHole = null;
    this.snapCam = true;
    this.emotes = new Map();
    this.cracks = null;
  }

  resize(force) {
    const dpr = Math.min(this.dprCap, window.devicePixelRatio || 1);
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (force || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.dpr = dpr;
      this.bgCache = null;
    }
    this.cam.setViewport(this.canvas.width, this.canvas.height);
  }

  _autoQuality(dt) {
    if (this.quality !== 'auto') return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 90) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    if (avg > 0.024 && this.dprCap > 1) {
      this.dprCap = Math.max(1, this.dprCap - 0.5);
      this.resize(true);
    } else if (avg < 0.0135 && this.dprCap < Math.min(2, window.devicePixelRatio || 1)) {
      this.dprCap = Math.min(2, this.dprCap + 0.25);
      this.resize(true);
    }
  }

  // ------------------------------------------------------------ helpers
  _ballVis(b) {
    let v = this.vis.get(b.id);
    if (!v) {
      v = { M: identity3(), lx: b.x, ly: b.y, trail: [], flash: 0, rgb: hexToRgb(b.colorHex), n: 0 };
      this.vis.set(b.id, v);
    }
    return v;
  }

  shake(a) {
    this.cam.shake(a);
  }

  emote(id, text) {
    this.emotes.set(id, { text, t: 0 });
  }

  // ------------------------------------------------------------ events -> effects
  onEvent(e, view) {
    const me = view.meId;
    const ball = (id) => view.balls.find((b) => b.id === id);
    switch (e.type) {
      case 'hit': {
        // Collisions are the only thing that still throws sparks, and only a few of them.
        const p = e.p;
        const a = ball(e.a);
        const b = ball(e.b);
        const n = Math.min(8, Math.round(p * 0.5));
        this._burst(e.x, e.y, 0.9, n, a ? hexToRgb(a.colorHex) : [255, 255, 255], p * 0.5);
        if (b) this._burst(e.x, e.y, 0.9, n >> 1, hexToRgb(b.colorHex), p * 0.4);
        this.rings.push({ x: e.x, y: e.y, r0: 0.4, r1: 1 + p * 0.15, life: 0.25, t: 0, c: [255, 255, 255], w: 1.2, a: 0.4 });
        const involvesMe = e.a === me || e.b === me;
        if (p > 6) this.shake(Math.min(1.2, (p - 6) * (involvesMe ? 0.12 : 0.05)));
        for (const id of [e.a, e.b]) {
          const v = this.vis.get(id);
          if (v) v.flash = Math.min(1, p / 12);
        }
        if (e.dash) {
          const pw = e.pw || 1;
          this.rings.push({ x: e.x, y: e.y, r0: 0.5, r1: 2.4 + (pw - 1) * 1.2, life: 0.3, t: 0, c: [34, 229, 255], w: 1.5 + (pw - 1) * 0.6, a: 0.55 });
          this._burst(e.x, e.y, 1, Math.round(5 + (pw - 1) * 2), [34, 229, 255], 8 + (pw - 1) * 2);
          this.shake((involvesMe ? 0.9 : 0.4) * pw);
        }
        break;
      }
      case 'byhit': {
        const t = ball(e.target);
        this._burst(e.x, e.y, 1, 12, [255, 200, 61], 12);
        if (t) this._burst(e.x, e.y, 1, 5, hexToRgb(t.colorHex), 9);
        this.rings.push({ x: e.x, y: e.y, r0: 0.5, r1: 5, life: 0.4, t: 0, c: [255, 200, 61], w: 2, a: 0.6 });
        this.texts.push({ x: e.x, y: e.y, z: 3.4, text: 'BABA YAGA!', c: '#ffc83d', t: 0, life: 1.4, size: 1.25 });
        this.shake(2);
        this.flash = 0.35;
        this.flashColor = [255, 220, 120];
        break;
      }
      case 'fire': {
        this.rings.push({ x: e.x, y: e.y, r0: 0.6, r1: 2.2, life: 0.25, t: 0, c: [255, 200, 61], w: 1.2, a: 0.45 });
        this.shake(e.id === me ? 0.6 : 0.25);
        break;
      }
      case 'by_stop':
        this.rings.push({ x: e.x, y: e.y, r0: 0.4, r1: 1.8, life: 0.25, t: 0, c: [255, 200, 61], w: 1.2, a: 0.45 });
        break;
      case 'dash': {
        const pw = e.p || 1;
        this.rings.push({ x: e.x, y: e.y, r0: 0.5, r1: 1.8 + (pw - 1) * 0.8, life: 0.22, t: 0, c: [34, 229, 255], w: 1.2 + (pw - 1) * 0.5, a: 0.45 });
        if (e.id === me) this.shake(0.3 * pw);
        break;
      }
      case 'dash_cancel':
        this.rings.push({ x: e.x, y: e.y, r0: 1.6, r1: 0.4, life: 0.2, t: 0, c: [255, 77, 106], w: 1.2, a: 0.5 });
        break;
      case 'dodge':
        this.rings.push({ x: e.x, y: e.y, r0: 0.4, r1: 1.4, life: 0.18, t: 0, c: [61, 255, 176], w: 1, a: 0.4 });
        break;
      case 'ko': {
        const b = ball(e.id);
        const c = b ? hexToRgb(b.colorHex) : [255, 255, 255];
        // place the beam on the rim near where the ball left the arena
        this.beams.push({ x: e.x, y: e.y, c, t: 0, life: 1.1 });
        this.shake(e.id === me ? 2.2 : 1.1);
        this.flash = e.id === me ? 0.35 : 0.12;
        this.flashColor = c;
        const killer = e.by ? ball(e.by) : null;
        if (killer && e.id === me) this.banners.push({ text: `${killer.name} RIPPED YOUR RAG`, c: '#ff4d6a', t: 0, life: 2.6, size: 1, row: 0 });
        else if (b && e.by === me) this.banners.push({ text: `YOU RIPPED ${b.name}'s RAG`, c: '#ffc83d', t: 0, life: 2.0, size: 0.5, row: 1 });
        break;
      }
      case 'shock': {
        const b = ball(e.id);
        const c = b ? hexToRgb(b.colorHex) : [255, 255, 255];
        this.rings.push({ x: e.x, y: e.y, r0: 0.6, r1: e.r, life: 0.4, t: 0, c, w: 1.5, a: 0.35 });
        this.shake(e.id === view.meId ? 0.5 : 0.3);
        break;
      }
      case 'pu_spawn': {
        this.rings.push({ x: e.x, y: e.y, r0: 6, r1: 0.8, life: 0.7, t: 0, c: [255, 200, 61], w: 2, a: 0.6 });
        this.texts.push({ x: e.x, y: e.y, z: 3.2, text: 'BABA YAGA', c: '#ffc83d', t: 0, life: 1.6, size: 1 });
        break;
      }
      case 'pu_pick': {
        this.rings.push({ x: e.x, y: e.y, r0: 0.5, r1: 3, life: 0.4, t: 0, c: [255, 200, 61], w: 1.5, a: 0.5 });
        const b = ball(e.id);
        if (b) this.texts.push({ x: b.x, y: b.y, z: 3.5, text: e.id === me ? 'YOU HAVE THE BABA YAGA' : `${b.name} has the Baba Yaga`, c: '#ffc83d', t: 0, life: 1.8, size: e.id === me ? 0.9 : 0.7, follow: e.id });
        break;
      }
      case 'camp': {
        const b = ball(e.id);
        if (b) this.texts.push({ x: b.x, y: b.y, z: 3, text: 'EDGE CAMPING!', c: '#ff4d6a', t: 0, life: 1.4, size: 0.7, follow: e.id });
        break;
      }
      case 'obst_rise':
        this.rings.push({ x: e.x, y: e.y, r0: 0.5, r1: 2.4, life: 0.3, t: 0, c: [141, 107, 255], w: 1.2, a: 0.45 });
        this.shake(0.2);
        break;
      case 'bump':
        this._burst(e.x, e.y, 0.8, Math.min(4, Math.round(e.p * 0.35)), [190, 170, 255], e.p * 0.3);
        break;
      case 'zone_drop':
        this.shake(0.7);
        break;
      case 'go':
        this.flash = 0.25;
        this.flashColor = [255, 255, 255];
        break;
      case 'over':
        this.flash = 0.3;
        this.flashColor = [255, 255, 255];
        break;
      default:
    }
  }

  _burst(x, y, z, n, c, speed, dirx = 0, diry = 0, up = 6) {
    const max = this.quality === 'low' ? 180 : 420;
    for (let i = 0; i < n && this.parts.length < max; i++) {
      const a = Math.random() * TAU;
      const s = speed * (0.3 + Math.random() * 0.8);
      this.parts.push({
        x,
        y,
        z,
        vx: Math.cos(a) * s + dirx * speed * 0.6,
        vy: Math.sin(a) * s + diry * speed * 0.6,
        vz: Math.random() * up,
        t: 0,
        life: 0.45 + Math.random() * 0.6,
        size: 0.12 + Math.random() * 0.22,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 16,
        c,
      });
    }
  }

  // ------------------------------------------------------------ main render
  render(view, dt) {
    this.time += dt;
    this._autoQuality(dt);
    this.resize(false);
    const ctx = this.ctx;
    const cam = this.cam;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const arena = view.arena;

    this._frameCamera(view, dt);
    this._background(ctx, W, H, view);

    // detect zone drops for falling ring pieces
    if (arena.type !== 'hex') this._detectRingDrops(arena);

    const below = [];
    const above = [];
    for (const b of view.balls) {
      const v = this._ballVis(b);
      v.rgb = hexToRgb(b.colorHex);
      const dx = b.x - v.lx;
      const dy = b.y - v.ly;
      if (dx * dx + dy * dy < 36) roll3(v.M, dx, dy, b.radius);
      if (++v.n % 30 === 0) orthonormalize(v.M);
      v.lx = b.x;
      v.ly = b.y;
      v.flash = Math.max(0, v.flash - dt * 4);
      if (b.dashing || b.boosting || b.dodging) {
        v.trail.push({ x: b.x, y: b.y, z: b.z, t: this.time, k: b.dashing ? 0 : b.boosting ? 1 : 2 });
      }
      while (v.trail.length && this.time - v.trail[0].t > 0.16) v.trail.shift();
      if (b.state === 'dead' || b.state === 'out') continue;
      if (b.state === 'falling' && b.z < -0.05) below.push(b);
      else above.push(b);
    }

    if (arena.type === 'hex') this._hexFloor(ctx, view, below, dt);
    else this._polyFloor(ctx, view, below);

    this._decals(ctx, view);

    // depth-sorted above-floor objects
    const items = [];
    for (const b of above) items.push({ y: b.y, k: 0, o: b });
    for (const o of view.obstacles) items.push({ y: o.y, k: 1, o });
    if (view.powerup) items.push({ y: view.powerup.y, k: 2, o: view.powerup });
    items.sort((a, b) => b.y - a.y);
    for (const it of items) {
      if (it.k === 0) this._drawBall(ctx, it.o, view);
      else if (it.k === 1) this._drawObstacle(ctx, it.o, view);
      else this._drawPowerup(ctx, it.o, view);
    }

    if (arena.type !== 'hex') for (const b of below) if (this._inFront(b, arena)) this._drawBall(ctx, b, view);

    this._effects(ctx, dt, view);
    this._labels(ctx, view);
    this._offscreen(ctx, view);

    if (this.flash > 0.01) {
      ctx.fillStyle = rgba(this.flashColor, this.flash);
      ctx.fillRect(0, 0, W, H);
      this.flash *= Math.exp(-dt * 6);
    }
    this._vignette(ctx, W, H, view);
    this.snapCam = false;
  }

  _frameCamera(view, dt) {
    const arena = view.arena;
    const extent = (arena.type === 'hex' ? arena.hexOuterApothem() * 1.1 : arena.outer * 1.082) + 0.6;
    let tx = 0;
    let ty = 0;
    let R = Math.max(9, extent);
    // Staged / entering balls sit outside the rim: widen the frame while anyone is flying in.
    const entering = view.balls.some((b) => b.state === 'staged' || (b.state === 'entering' && Math.hypot(b.x, b.y) > extent - 1));
    if (entering) R += 3.2;
    this.entryWiden = entering;
    if (extent > 16) {
      const me = view.balls.find((b) => b.id === view.meId);
      const meActive = me && (me.state === 'alive' || me.state === 'entering' || (me.state === 'falling' && me.z > -3));
      let minx = Infinity;
      let maxx = -Infinity;
      let miny = Infinity;
      let maxy = -Infinity;
      let n = 0;
      for (const b of view.balls) {
        if (b.state !== 'alive' && b.state !== 'entering' && b.state !== 'staged' && !(b.state === 'falling' && b.z > -3)) continue;
        if (view.phase === 'countdown' && b.state === 'staged' && b.id !== view.meId) continue;
        // Big arenas on small screens: follow the local player and whoever is close to them.
        if (meActive && b !== me && Math.hypot(b.x - me.x, b.y - me.y) > 15) continue;
        const w = b.id === view.meId ? 2 : 1;
        for (let k = 0; k < w; k++) {
          minx = Math.min(minx, b.x);
          maxx = Math.max(maxx, b.x);
          miny = Math.min(miny, b.y);
          maxy = Math.max(maxy, b.y);
          n++;
        }
      }
      if (n) {
        tx = (minx + maxx) / 2;
        ty = (miny + maxy) / 2;
        const half = Math.max((maxx - minx) / 2, ((maxy - miny) / 2) * 1.25);
        R = clamp(half + 6.5, 12, meActive ? Math.min(extent, 21) : extent);
        const lim = Math.max(0, extent - R);
        const l = Math.hypot(tx, ty);
        if (l > lim) {
          tx *= lim / l;
          ty *= lim / l;
        }
      } else R = extent;
      this.followMode = meActive;
    } else this.followMode = false;
    this.cam.frame(tx, ty, R, dt, this.snapCam);
  }

  // Edge-of-screen arrows for opponents outside the view (big arenas).
  _offscreen(ctx, view) {
    if (!this.followMode) return;
    const cam = this.cam;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const m = 26 * this.dpr;
    const top = H * 0.13;
    const me = view.balls.find((b) => b.id === view.meId);
    for (const b of view.balls) {
      if (b === me || (b.state !== 'alive' && b.state !== 'entering')) continue;
      const p = cam.project(b.x, b.y, b.radius);
      const x = p[0];
      const y = p[1];
      if (x > 0 && x < W && y > top && y < H) continue;
      const cx = W / 2;
      const cy = (top + H) / 2;
      const dx = x - cx;
      const dy = y - cy;
      const k = Math.min((W / 2 - m) / Math.abs(dx || 1e-6), ((H - top) / 2 - m) / Math.abs(dy || 1e-6));
      const ex = cx + dx * k;
      const ey = cy + dy * k;
      const ang = Math.atan2(dy, dx);
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(ang);
      const s = 11 * this.dpr;
      ctx.beginPath();
      ctx.moveTo(s, 0);
      ctx.lineTo(-s * 0.7, s * 0.75);
      ctx.lineTo(-s * 0.35, 0);
      ctx.lineTo(-s * 0.7, -s * 0.75);
      ctx.closePath();
      ctx.fillStyle = b.colorHex;
      ctx.fill();
      ctx.strokeStyle = 'rgba(5,4,14,0.8)';
      ctx.lineWidth = 2 * this.dpr;
      ctx.stroke();
      ctx.restore();
      if (me) {
        const d = Math.round(Math.hypot(b.x - me.x, b.y - me.y));
        ctx.font = `800 ${10 * this.dpr}px ${getFont()}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fff';
        ctx.fillText(`${d}m`, ex - Math.cos(ang) * 20 * this.dpr, ey - Math.sin(ang) * 20 * this.dpr + 4 * this.dpr);
      }
    }
  }

  _background(ctx, W, H, view) {
    if (!this.bgCache) {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      const grd = g.createRadialGradient(W * 0.5, H * 0.6, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
      grd.addColorStop(0, '#191138');
      grd.addColorStop(0.5, '#0a0918');
      grd.addColorStop(1, '#030208');
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < 160; i++) {
        const x = Math.random() * W;
        const y = Math.random() * H;
        const s = Math.random() * 1.6 * this.dpr;
        g.fillStyle = `hsla(${200 + Math.random() * 120}, 100%, 85%, ${0.2 + Math.random() * 0.6})`;
        g.fillRect(x, y, s, s);
      }
      this.bgCache = c;
    }
    ctx.drawImage(this.bgCache, 0, 0);
    // far-below hypercube drifting under the arena
    const p = this.cam.project(0, 0, -30);
    drawPolytope(ctx, p[0], p[1] + H * 0.08, Math.min(W, H) * 1.1, this.time * 0.6, view.arena.suddenDeath ? 0.32 : 0.18, 'tess', 0.6);
  }

  _vignette(ctx, W, H, view) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, view.arena.suddenDeath ? 'rgba(80,0,20,0.55)' : 'rgba(0,0,0,0.5)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  _poly(ctx, pts, z) {
    const cam = this.cam;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = cam.project(pts[i][0], pts[i][1], z);
      if (i) ctx.lineTo(p[0], p[1]);
      else ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
  }

  _polyAppend(ctx, pts, z, reverse) {
    const cam = this.cam;
    const n = pts.length;
    for (let k = 0; k < n; k++) {
      const i = reverse ? n - 1 - k : k;
      const p = cam.project(pts[i][0], pts[i][1], z);
      if (k) ctx.lineTo(p[0], p[1]);
      else ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
  }

  _quad(ctx, a, b, z0, z1) {
    const cam = this.cam;
    ctx.beginPath();
    let p = cam.project(a[0], a[1], z0);
    ctx.moveTo(p[0], p[1]);
    p = cam.project(b[0], b[1], z0);
    ctx.lineTo(p[0], p[1]);
    p = cam.project(b[0], b[1], z1);
    ctx.lineTo(p[0], p[1]);
    p = cam.project(a[0], a[1], z1);
    ctx.lineTo(p[0], p[1]);
    ctx.closePath();
  }

  _faceVisible(ax, ay, nx, ny, z) {
    const c = this.cam.pos;
    return nx * (c[0] - ax) + ny * (c[1] - ay) + 0 * (c[2] - z) > 0;
  }

  _inFront(b, arena) {
    // A falling ball outside the rim on the camera side is drawn after the platform.
    if (polyNorm(b.x, b.y) < arena.hole) return false;
    return b.y < this.cam.cy;
  }

  // ------------------------------------------------------------ octagon platform
  _detectRingDrops(arena) {
    if (this.prevOuter === null) {
      this.prevOuter = arena.outer;
      this.prevHole = arena.hole;
      return;
    }
    const dO = this.prevOuter - arena.outer;
    const dH = arena.hole - this.prevHole;
    if (dO > 0.4) this._spawnRingPieces(arena.outer, this.prevOuter, false);
    else if (dO > 0.001 && Math.random() < dO * 40) this._edgeDebris(arena.outer, false);
    if (dH > 0.4) this._spawnRingPieces(this.prevHole, arena.hole, true);
    else if (dH > 0.001 && Math.random() < dH * 40) this._edgeDebris(arena.hole, true);
    this.prevOuter = arena.outer;
    this.prevHole = arena.hole;
  }

  _spawnRingPieces(inner, outer, hole) {
    const vi = octVertices(inner);
    const vo = octVertices(outer);
    for (let k = 0; k < 8; k++) {
      const k2 = (k + 1) % 8;
      const pts = [vo[k], vo[k2], vi[k2], vi[k]];
      const cx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4;
      const cy = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4;
      const l = Math.hypot(cx, cy) || 1;
      this.pieces.push({ pts, cx, cy, dx: cx / l, dy: cy / l, t: 0, life: 1.8, z: 0, hole });
    }
  }

  _edgeDebris(apo, hole) {
    const a = Math.random() * TAU;
    const r = apo / Math.max(0.93, Math.cos(((a % (TAU / 8)) + TAU / 8) % (TAU / 8) - TAU / 16));
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    this.parts.push({ x, y, z: -0.2, vx: (Math.cos(a) * (hole ? -1 : 1)) * 0.6, vy: (Math.sin(a) * (hole ? -1 : 1)) * 0.6, vz: -1, t: 0, life: 1.2, size: 0.3 + Math.random() * 0.4, rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 6, c: [90, 80, 170] });
  }

  _drawPieces(ctx, front, dt) {
    if (!front) {
      for (let i = this.pieces.length - 1; i >= 0; i--) {
        const p = this.pieces[i];
        p.t += dt;
        if (p.t > p.life) this.pieces.splice(i, 1);
      }
    }
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i];
      const isFront = !p.hole && p.cy < this.cam.cy;
      if (isFront !== front) continue;
      const k = p.t / p.life;
      const z = -9 * p.t * p.t - 0.2;
      const shrink = 1 - k * 0.35;
      const off = p.t * 1.2 * (p.hole ? -1 : 1);
      const pts = p.pts.map(([x, y]) => [p.cx + (x - p.cx) * shrink + p.dx * off, p.cy + (y - p.cy) * shrink + p.dy * off]);
      ctx.globalAlpha = 1 - k;
      this._poly(ctx, pts, z);
      ctx.fillStyle = '#2a2266';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,90,120,0.8)';
      ctx.lineWidth = 1.5 * this.dpr;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  _polyFloor(ctx, view, below) {
    const arena = view.arena;
    const outer = arena.outer;
    const hole = arena.hole;
    const dt = view.dt || 0.016;
    // behind-the-platform falling stuff first (balls dropping through the hole are drawn later, clipped to it)
    this._drawPieces(ctx, false, dt);
    const inHole = [];
    for (const b of below) {
      if (hole > 0.05 && polyNorm(b.x, b.y) < hole) inHole.push(b);
      else if (!this._inFront(b, arena)) this._drawBall(ctx, b, view);
    }
    if (outer <= 0.05) {
      this._drawPieces(ctx, true, 0);
      return;
    }
    const vo = octVertices(outer);
    const cam = this.cam;
    const T = PLATFORM_T;
    // outer side walls
    for (let k = 0; k < 8; k++) {
      const a = vo[k];
      const b = vo[(k + 1) % 8];
      const na = ((k + 1) * TAU) / 8;
      const nx = Math.cos(na);
      const ny = Math.sin(na);
      if (!this._faceVisible((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, nx, ny, 0)) continue;
      this._quad(ctx, a, b, 0, -T);
      const shade = 0.55 + 0.35 * Math.max(0, -ny);
      const p0 = cam.p((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0);
      const p1 = cam.project((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, -T);
      const g = ctx.createLinearGradient(p0[0], p0[1], p1[0], p1[1]);
      g.addColorStop(0, rgba([70 * shade, 52 * shade, 160 * shade], 1));
      g.addColorStop(1, rgba([18, 12, 46], 1));
      ctx.fillStyle = g;
      ctx.fill();
    }
    // top surface (with hole)
    ctx.beginPath();
    this._polyAppend(ctx, vo, 0, false);
    let vh = null;
    if (hole > 0.05) {
      vh = octVertices(hole);
      this._polyAppend(ctx, vh, 0, true);
    }
    const c0 = cam.p(0, 0, 0);
    const edgeP = cam.project(outer, 0, 0);
    const rad = Math.abs(edgeP[0] - c0[0]) * 1.1;
    const grd = ctx.createRadialGradient(c0[0], c0[1], 0, c0[0], c0[1], Math.max(10, rad));
    grd.addColorStop(0, arena.suddenDeath ? '#4a1e5a' : '#3a2f86');
    grd.addColorStop(1, arena.suddenDeath ? '#2a0c2e' : '#1c1648');
    ctx.fillStyle = grd;
    ctx.fill('evenodd');

    // zone rings
    const bounds = [];
    if (arena.type === 'classic') {
      for (let k = 1; k <= arena.zones; k++) bounds.push(arena.A - k * arena.zoneW);
    } else {
      for (let k = 1; k <= arena.zones; k++) bounds.push(k * arena.zoneW);
    }
    bounds.push(arena.A);
    const visible = bounds.filter((a) => a < outer - 0.05 && a > hole + 0.05).sort((a, b) => a - b);
    const rings = [hole > 0.05 ? hole : 0, ...visible, outer];
    ctx.lineWidth = Math.max(1, this.dpr);
    for (let i = 1; i < rings.length; i++) {
      const a0 = rings[i - 1];
      const a1 = rings[i];
      if (i % 2 === 0 && a0 > 0) {
        ctx.beginPath();
        this._polyAppend(ctx, octVertices(a1), 0, false);
        this._polyAppend(ctx, octVertices(a0), 0, true);
        ctx.fillStyle = 'rgba(120,140,255,0.06)';
        ctx.fill('evenodd');
      }
      // low-poly tessellation between ring a0 and a1
      const vi = a0 > 0.05 ? octVertices(a0) : null;
      const vO = octVertices(a1);
      ctx.strokeStyle = 'rgba(150,170,255,0.10)';
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const o = vO[k];
        const o2 = vO[(k + 1) % 8];
        const mid = vi ? [(vi[k][0] + vi[(k + 1) % 8][0]) / 2, (vi[k][1] + vi[(k + 1) % 8][1]) / 2] : [0, 0];
        let p = cam.project(o[0], o[1], 0);
        ctx.moveTo(p[0], p[1]);
        p = cam.project(mid[0], mid[1], 0);
        ctx.lineTo(p[0], p[1]);
        p = cam.project(o2[0], o2[1], 0);
        ctx.lineTo(p[0], p[1]);
      }
      ctx.stroke();
      if (a0 > 0.05 && i < rings.length - 1) {
        ctx.strokeStyle = 'rgba(150,170,255,0.28)';
        this._poly(ctx, octVertices(a1), 0);
        ctx.stroke();
      }
    }
    // zone warning ring
    const w = arena.warn;
    if (w) {
      const lo = Math.min(w.from, w.to);
      const hi = Math.max(w.from, w.to);
      const pulse = 0.35 + 0.35 * Math.sin(this.time * (8 + w.p * 14));
      ctx.beginPath();
      this._polyAppend(ctx, octVertices(Math.min(hi, outer)), 0, false);
      if (lo > 0.05) this._polyAppend(ctx, octVertices(lo), 0, true);
      ctx.fillStyle = `rgba(255,60,90,${0.18 + pulse * 0.35})`;
      ctx.fill('evenodd');
      this._cracks(ctx, lo, hi, w.p);
    }
    // inner hole walls (far side visible through the hole), clipped to the opening so they never paint over the top
    if (vh) {
      ctx.save();
      this._poly(ctx, vh, 0);
      ctx.clip();
      for (let k = 0; k < 8; k++) {
        const a = vh[k];
        const b = vh[(k + 1) % 8];
        const na = ((k + 1) * TAU) / 8;
        const nx = -Math.cos(na);
        const ny = -Math.sin(na);
        if (!this._faceVisible((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, nx, ny, 0)) continue;
        this._quad(ctx, a, b, 0, -T);
        ctx.fillStyle = '#1a1442';
        ctx.fill();
      }
      ctx.restore();
      if (inHole.length) this._drawHoleBalls(ctx, view, inHole, vh);
      ctx.strokeStyle = `rgba(255,63,216,${0.6 + 0.3 * Math.sin(this.time * 3)})`;
      ctx.lineWidth = 2 * this.dpr;
      this._poly(ctx, vh, 0);
      ctx.stroke();
    }
    // spokes
    ctx.strokeStyle = 'rgba(150,170,255,0.08)';
    ctx.lineWidth = this.dpr;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const p0 = vh ? cam.p(vh[k][0], vh[k][1], 0) : cam.p(0, 0, 0);
      const p1 = cam.project(vo[k][0], vo[k][1], 0);
      ctx.moveTo(p0[0], p0[1]);
      ctx.lineTo(p1[0], p1[1]);
    }
    ctx.stroke();
    // neon rim
    ctx.lineWidth = 2.5 * this.dpr;
    ctx.strokeStyle = arena.suddenDeath ? `rgba(255,77,106,${0.7 + 0.3 * Math.sin(this.time * 6)})` : 'rgba(34,229,255,0.85)';
    this._poly(ctx, vo, 0);
    ctx.stroke();
    ctx.lineWidth = 6 * this.dpr;
    ctx.strokeStyle = arena.suddenDeath ? 'rgba(255,77,106,0.15)' : 'rgba(34,229,255,0.15)';
    ctx.stroke();
    this._drawPieces(ctx, true, 0);
  }

  // A ball sinking into the hole: everything above floor level stays visible, the rest only shows through the
  // opening (extended upward past the far rim, since the ball is in front of the far side of the platform).
  _drawHoleBalls(ctx, view, balls, vh) {
    const cam = this.cam;
    const W = this.canvas.width;
    const TOP = -1e4;
    const poly = vh.map((v) => {
      const p = cam.project(v[0], v[1], 0);
      return [p[0], v[1] > 0 ? TOP : p[1]];
    });
    const signedArea = (pts) => {
      let s = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        s += a[0] * b[1] - b[0] * a[1];
      }
      return s;
    };
    const ccw = signedArea(poly) > 0;
    for (const b of balls) {
      const y0 = cam.project(b.x, b.y, 0)[1];
      let rect = [
        [-10, TOP],
        [W + 10, TOP],
        [W + 10, y0],
        [-10, y0],
      ];
      if (signedArea(rect) > 0 !== ccw) rect = rect.reverse();
      ctx.save();
      ctx.beginPath();
      for (const path of [poly, rect]) {
        path.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.closePath();
      }
      ctx.clip();
      this._drawBall(ctx, b, view);
      ctx.restore();
    }
  }

  _cracks(ctx, lo, hi, p) {
    if (!this.cracks) {
      this.cracks = [];
      for (let i = 0; i < 40; i++) this.cracks.push({ a: Math.random() * TAU, segs: Array.from({ length: 4 }, () => [(Math.random() - 0.5) * 0.25, Math.random()]) });
    }
    ctx.strokeStyle = `rgba(255,200,210,${0.25 + p * 0.6})`;
    ctx.lineWidth = Math.max(1, this.dpr);
    ctx.beginPath();
    const n = Math.floor(10 + p * 30);
    for (let i = 0; i < n; i++) {
      const c = this.cracks[i];
      let a = c.a;
      const sector = Math.cos(((((a % (TAU / 8)) + TAU / 8) % (TAU / 8)) - TAU / 16));
      let r = lo / sector;
      let pp = this.cam.project(Math.cos(a) * r, Math.sin(a) * r, 0);
      ctx.moveTo(pp[0], pp[1]);
      for (const s of c.segs) {
        a += s[0] * 0.3;
        r = (lo + (hi - lo) * Math.min(1, s[1] * (0.4 + p))) / sector;
        pp = this.cam.project(Math.cos(a) * r, Math.sin(a) * r, 0);
        ctx.lineTo(pp[0], pp[1]);
      }
    }
    ctx.stroke();
  }

  // ------------------------------------------------------------ hex floor
  _initTileVis(arena) {
    const tiles = arena.tiles;
    const order = tiles.map((t, i) => i).sort((a, b) => tiles[b].y - tiles[a].y);
    const idx = new Map(tiles.map((t, i) => [t.q + ',' + t.r, i]));
    const front = tiles.map((t) => [idx.get(t.q + ',' + (t.r - 1)), idx.get(t.q + 1 + ',' + (t.r - 1)), idx.get(t.q - 1 + ',' + t.r)]);
    this.tileVis = { order, front, st: tiles.map((t) => ({ s: t.state, at: -10 })) };
  }

  _hexFloor(ctx, view, below, dt) {
    const arena = view.arena;
    if (!this.tileVis || this.tileVis.st.length !== arena.tiles.length) this._initTileVis(arena);
    const tv = this.tileVis;
    const tiles = arena.tiles;
    const now = this.time;
    for (let i = 0; i < tiles.length; i++) {
      const s = tv.st[i];
      if (s.s !== tiles[i].state) {
        const prev = s.s;
        s.s = tiles[i].state;
        s.at = now;
        if ((s.s === TILE.GONE || s.s === TILE.DEAD) && prev !== TILE.GONE && prev !== TILE.DEAD && view.onTileFall) view.onTileFall(tiles[i]);
      }
    }
    below.sort((a, b) => b.y - a.y);
    let bi = 0;
    const s = arena.hexS;
    const inset = 0.93;
    const corners = [];
    for (let k = 0; k < 6; k++) corners.push([Math.cos((k * TAU) / 6) * s * inset, Math.sin((k * TAU) / 6) * s * inset]);
    const pts = corners.map(() => [0, 0]);
    for (const i of tv.order) {
      const t = tiles[i];
      while (bi < below.length && below[bi].y > t.y) this._drawBall(ctx, below[bi++], view);
      const st = tv.st[i];
      let z = 0;
      let alpha = 1;
      const age = now - st.at;
      if (t.state === TILE.GONE || t.state === TILE.DEAD) {
        if (age > 1.3) continue;
        z = -10 * age * age;
        alpha = 1 - age / 1.3;
      } else if (t.state === TILE.RISING) {
        const k = clamp(age / TUNE.hexRiseTime, 0, 1);
        z = -3 * (1 - k) * (1 - k);
        alpha = 0.3 + 0.7 * k;
      }
      let jx = 0;
      let jy = 0;
      if (t.state === TILE.CRACK || (t.state === TILE.SOLID && t.integrity < 0.3)) {
        const a = t.state === TILE.CRACK ? 0.09 : 0.035;
        jx = (Math.random() - 0.5) * a * 2;
        jy = (Math.random() - 0.5) * a * 2;
      }
      for (let k = 0; k < 6; k++) {
        pts[k][0] = t.x + corners[k][0] + jx;
        pts[k][1] = t.y + corners[k][1] + jy;
      }
      const warned = arena.isWarned(t);
      const dmg = 1 - t.integrity;
      let base = (t.ring + (t.q & 1)) % 2 ? [58, 46, 132] : [48, 38, 112];
      if (arena.suddenDeath) base = mix(base, [90, 30, 70], 0.4);
      if (t.state === TILE.CRACK) base = mix(base, [255, 70, 100], 0.65);
      else if (dmg > 0.05) base = mix(base, [255, 110, 90], dmg * 0.6);
      if (warned) base = mix(base, [255, 170, 60], 0.25 + 0.25 * Math.sin(now * 10));
      ctx.globalAlpha = alpha;
      // side faces when exposed
      const fr = tv.front[i];
      let exposed = z !== 0;
      if (!exposed)
        for (const f of fr) {
          if (f === undefined) {
            exposed = true;
            break;
          }
          const ft = tiles[f];
          if (ft.state !== TILE.SOLID && ft.state !== TILE.CRACK) {
            exposed = true;
            break;
          }
        }
      if (exposed) {
        for (const [a, b, na] of [
          [2, 3, 150],
          [3, 4, 210],
          [4, 5, 270],
          [5, 0, 330],
          [1, 2, 90],
          [0, 1, 30],
        ]) {
          const nr = (na * Math.PI) / 180;
          if (!this._faceVisible((pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2, Math.cos(nr), Math.sin(nr), z)) continue;
          this._quad(ctx, pts[a], pts[b], z, z - TILE_T);
          const sh = 0.5 + 0.3 * Math.max(0, -Math.sin(nr));
          ctx.fillStyle = rgba([base[0] * sh * 0.7, base[1] * sh * 0.7, base[2] * sh * 0.8], 1);
          ctx.fill();
        }
      }
      this._poly(ctx, pts, z);
      ctx.fillStyle = rgba(base, 1);
      ctx.fill();
      ctx.lineWidth = Math.max(1, this.dpr);
      ctx.strokeStyle = warned ? 'rgba(255,190,80,0.9)' : t.state === TILE.CRACK ? 'rgba(255,200,210,0.9)' : 'rgba(150,170,255,0.22)';
      ctx.stroke();
      if (dmg > 0.35 && t.state === TILE.SOLID) {
        // cracks
        ctx.strokeStyle = `rgba(255,220,230,${(dmg - 0.35) * 1.2})`;
        ctx.beginPath();
        const c = this.cam.p(t.x, t.y, z);
        for (let k = 0; k < 3; k++) {
          const p = this.cam.project(pts[(k * 2 + i) % 6][0], pts[(k * 2 + i) % 6][1], z);
          ctx.moveTo(c[0], c[1]);
          ctx.lineTo(c[0] + (p[0] - c[0]) * dmg, c[1] + (p[1] - c[1]) * dmg);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    while (bi < below.length) this._drawBall(ctx, below[bi++], view);
  }

  // ------------------------------------------------------------ decals (floor overlays)
  _floorCircle(ctx, x, y, r, z = 0.02, n = 28) {
    const cam = this.cam;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const p = cam.project(x + Math.cos(a) * r, y + Math.sin(a) * r, z);
      if (i) ctx.lineTo(p[0], p[1]);
      else ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
  }

  _floorNgon(ctx, x, y, r, n, rot, z = 0.02) {
    const cam = this.cam;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = rot + (i / n) * TAU;
      const p = cam.project(x + Math.cos(a) * r, y + Math.sin(a) * r, z);
      if (i) ctx.lineTo(p[0], p[1]);
      else ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
  }

  _decals(ctx, view) {
    const arena = view.arena;
    const dpr = this.dpr;
    // obstacle telegraphs
    for (const o of view.obstacles) {
      if (o.phase !== 'warn') continue;
      const k = clamp(o.t / TUNE.obstWarn, 0, 1);
      this._floorNgon(ctx, o.x, o.y, o.r, o.sides, o.rot);
      ctx.fillStyle = `rgba(255,170,60,${0.12 + 0.25 * k})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(255,190,80,${0.5 + 0.5 * Math.sin(this.time * 18)})`;
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
      this._floorNgon(ctx, o.x, o.y, o.r * k, o.sides, o.rot);
      ctx.fillStyle = 'rgba(255,190,80,0.35)';
      ctx.fill();
    }
    // power-up floor ring
    if (view.powerup) {
      const pu = view.powerup;
      const pulse = (this.time * 1.4) % 1;
      this._floorNgon(ctx, pu.x, pu.y, 1.2 + pulse * 1.6, 6, this.time * 0.8);
      ctx.strokeStyle = `rgba(255,200,61,${0.8 * (1 - pulse)})`;
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
      this._floorNgon(ctx, pu.x, pu.y, 1.1, 6, -this.time);
      ctx.fillStyle = 'rgba(255,200,61,0.18)';
      ctx.fill();
    }
    for (const b of view.balls) {
      if (b.state !== 'alive' && b.state !== 'entering' && b.state !== 'staged') continue;
      // shadow (only over floor)
      const onFloor = arena.supportAt(b.x, b.y);
      if (onFloor) {
        const hgt = Math.max(0, b.z);
        const k = 1 / (1 + hgt * 0.35);
        this._floorCircle(ctx, b.x + hgt * 0.15, b.y + hgt * 0.1, b.radius * (0.95 + hgt * 0.05), 0.01, 18);
        ctx.fillStyle = `rgba(0,0,10,${0.45 * k})`;
        ctx.fill();
      }
      if (b.id === view.meId && b.state === 'alive') {
        this._floorNgon(ctx, b.x, b.y, b.radius * 1.45, 6, this.time * 0.6);
        ctx.strokeStyle = rgba(hexToRgb(b.colorHex), 0.75);
        ctx.lineWidth = 2 * dpr;
        ctx.stroke();
      }
      if (b.camping && b.state === 'alive') {
        this._floorCircle(ctx, b.x, b.y, b.radius * (1.6 + 0.2 * Math.sin(this.time * 12)), 0.02, 20);
        ctx.strokeStyle = 'rgba(255,77,106,0.85)';
        ctx.lineWidth = 2.5 * dpr;
        ctx.stroke();
      }
      if (b.aiming && b.state === 'alive') this._aimLine(ctx, b, view);
      if (b.charging && b.state === 'alive') this._chargeLane(ctx, b);
      if (b.dropping) this._dropMarker(ctx, b);
    }
    // staged launch pads during countdown
    if (view.phase === 'countdown') {
      for (const b of view.balls) {
        if (b.state !== 'staged' || !b.entry) continue;
        const e = b.entry;
        const c = rgba(hexToRgb(b.colorHex), 0.6);
        this._floorNgon(ctx, e.tx, e.ty, 1.3, 6, this.time);
        ctx.strokeStyle = c;
        ctx.lineWidth = 2 * dpr;
        ctx.setLineDash([6 * dpr, 6 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  // Drop-in respawn: a big circle in the ball's colour closes in on the landing spot as it falls.
  _dropMarker(ctx, b) {
    const dpr = this.dpr;
    const u = Math.sqrt(clamp(1 - b.z / TUNE.dropHeight, 0, 1));
    const r = b.radius + (TUNE.dropRing - b.radius) * (1 - u);
    const rgb = hexToRgb(b.colorHex);
    this._floorCircle(ctx, b.x, b.y, r, 0.03, 40);
    ctx.fillStyle = rgba(rgb, 0.1 + 0.15 * u);
    ctx.fill();
    ctx.strokeStyle = rgba(rgb, 0.65 + 0.35 * u);
    ctx.lineWidth = (2 + 2 * u) * dpr;
    ctx.stroke();
    this._floorCircle(ctx, b.x, b.y, b.radius * 0.35, 0.03, 16);
    ctx.fillStyle = rgba(rgb, 0.8);
    ctx.fill();
  }

  _aimLine(ctx, b, view) {
    const arena = view.arena;
    const dx = Math.cos(b.aimAngle);
    const dy = Math.sin(b.aimAngle);
    let L = 0;
    while (L < 70 && arena.supportAt(b.x + dx * (L + 0.5), b.y + dy * (L + 0.5))) L += 0.5;
    const start = b.radius + 0.2;
    const total = Math.max(start + 0.5, L + 3.5);
    const w = b.id === view.meId ? 0.32 : 0.24;
    const nx = -dy * w;
    const ny = dx * w;
    const urgency = clamp((b.aimTime - (TUNE.byMaxAim - 1.2)) / 1.2, 0, 1);
    const flash = urgency > 0 ? 0.5 + 0.5 * Math.sin(this.time * 30) : 1;
    const cam = this.cam;
    const seg = (a0, a1, color) => {
      ctx.beginPath();
      let p = cam.project(b.x + dx * a0 + nx, b.y + dy * a0 + ny, 0.03);
      ctx.moveTo(p[0], p[1]);
      p = cam.project(b.x + dx * a1 + nx, b.y + dy * a1 + ny, 0.03);
      ctx.lineTo(p[0], p[1]);
      p = cam.project(b.x + dx * a1 - nx, b.y + dy * a1 - ny, 0.03);
      ctx.lineTo(p[0], p[1]);
      p = cam.project(b.x + dx * a0 - nx, b.y + dy * a0 - ny, 0.03);
      ctx.lineTo(p[0], p[1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    seg(start, Math.max(start, L), `rgba(255,200,61,${0.55 * flash})`);
    if (L + 3.5 > L) seg(Math.max(start, L), total, `rgba(255,77,106,${0.35 * flash})`);
    // chevrons
    ctx.fillStyle = `rgba(255,245,200,${0.9 * flash})`;
    const off = (this.time * 7) % 1.6;
    for (let a = start + off; a < total - 0.4; a += 1.6) {
      const tipx = b.x + dx * (a + 0.5);
      const tipy = b.y + dy * (a + 0.5);
      ctx.beginPath();
      let p = cam.project(tipx, tipy, 0.04);
      ctx.moveTo(p[0], p[1]);
      p = cam.project(b.x + dx * a + nx * 1.6, b.y + dy * a + ny * 1.6, 0.04);
      ctx.lineTo(p[0], p[1]);
      p = cam.project(b.x + dx * (a + 0.2), b.y + dy * (a + 0.2), 0.04);
      ctx.lineTo(p[0], p[1]);
      p = cam.project(b.x + dx * a - nx * 1.6, b.y + dy * a - ny * 1.6, 0.04);
      ctx.lineTo(p[0], p[1]);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Dash telegraph, visible to everyone: a short carat just ahead of the ball pointing along the aim. It does not
  // show distance; it is 40% opaque at the start of a charge and fully opaque at a full charge.
  _chargeLane(ctx, b) {
    const cam = this.cam;
    const level = clamp(b.chargeLevel ?? b.chargeFrac, 0, 1);
    const dx = Math.cos(b.chargeAngle);
    const dy = Math.sin(b.chargeAngle);
    const r = b.radius;
    const tip = r * 2.85;
    const back = r * 1.3;
    const side = r * 0.85;
    const px = -dy;
    const py = dx;
    ctx.beginPath();
    let p = cam.project(b.x + dx * (tip - back) + px * side, b.y + dy * (tip - back) + py * side, 0.04);
    ctx.moveTo(p[0], p[1]);
    p = cam.project(b.x + dx * tip, b.y + dy * tip, 0.04);
    ctx.lineTo(p[0], p[1]);
    p = cam.project(b.x + dx * (tip - back) - px * side, b.y + dy * (tip - back) - py * side, 0.04);
    ctx.lineTo(p[0], p[1]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = 4.5 * this.dpr;
    ctx.strokeStyle = rgba(mix([34, 229, 255], [235, 253, 255], level), 0.4 + 0.6 * level);
    ctx.stroke();
  }

  // The dash charge shown on the ball itself: a thin outline that fills in clockwise as the charge builds
  // (following the power curve, not the clock) and glows once the charge is full.
  _chargeOutline(ctx, b, z, alpha) {
    const dpr = this.dpr;
    const p = this.cam.p(b.x, b.y, z + b.radius);
    const r = b.radius * p[2] * 1.07;
    const frac = clamp(b.chargeLevel ?? b.chargeFrac, 0, 1);
    const full = frac >= 0.999;
    const cyan = [34, 229, 255];
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(p[0], p[1], r, 0, TAU);
    ctx.strokeStyle = rgba(cyan, 0.28);
    ctx.lineWidth = 1.5 * dpr;
    ctx.stroke();
    if (frac > 0.01) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, -Math.PI / 2, -Math.PI / 2 + TAU * frac);
      ctx.strokeStyle = rgba(mix(cyan, [255, 255, 255], 0.2 + 0.4 * frac), 0.85);
      ctx.lineWidth = (2 + frac) * dpr;
      ctx.stroke();
    }
    if (full) {
      const pulse = 0.75 + 0.25 * Math.sin(this.time * 14);
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, 0, TAU);
      ctx.shadowColor = rgba(cyan, 1);
      ctx.shadowBlur = 16 * dpr * pulse;
      ctx.strokeStyle = rgba([225, 253, 255], pulse);
      ctx.lineWidth = 3.2 * dpr;
      ctx.stroke();
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawBullet(ctx, b, z, alpha) {
    const cam = this.cam;
    const speed = Math.hypot(b.vx, b.vy) || 1;
    const ux = b.vx / speed;
    const uy = b.vy / speed;
    const center = cam.p(b.x, b.y, z + b.radius);
    const forward = cam.p(b.x + ux, b.y + uy, z + b.radius);
    const angle = Math.atan2(forward[1] - center[1], forward[0] - center[0]);
    const scale = b.radius * center[2];
    const length = scale * 2.6;
    const width = scale * 0.75;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(center[0], center[1]);
    ctx.rotate(angle);

    const trail = ctx.createLinearGradient(-length * 1.6, 0, -length * 0.5, 0);
    trail.addColorStop(0, 'rgba(255,200,61,0)');
    trail.addColorStop(1, 'rgba(255,200,61,0.35)');
    ctx.fillStyle = trail;
    ctx.fillRect(-length * 1.6, -width * 0.6, length * 1.1, width * 1.2);

    this._bulletBody(ctx, length, width, b.colorHex);
    ctx.restore();
  }

  // The bullet drawn along +x (casing, copper tip and a coloured band); callers position and rotate the context.
  _bulletBody(ctx, length, width, band) {
    ctx.fillStyle = '#b8862b';
    ctx.fillRect(-length * 0.5, -width, length * 0.55, width * 2);
    ctx.fillStyle = '#8a6420';
    ctx.fillRect(-length * 0.5, -width * 1.08, length * 0.08, width * 2.16);

    const tip = ctx.createLinearGradient(0, -width, 0, width);
    tip.addColorStop(0, '#f2b37a');
    tip.addColorStop(0.5, '#c8763a');
    tip.addColorStop(1, '#7a3e18');
    ctx.fillStyle = tip;
    ctx.beginPath();
    ctx.moveTo(length * 0.05, -width);
    ctx.quadraticCurveTo(length * 0.45, -width, length * 0.6, 0);
    ctx.quadraticCurveTo(length * 0.45, width, length * 0.05, width);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = band;
    ctx.fillRect(-length * 0.3, -width, length * 0.12, width * 2);
  }

  // ------------------------------------------------------------ objects
  _drawBall(ctx, b, view) {
    const v = this._ballVis(b);
    const cam = this.cam;
    let alpha = 1;
    if (b.state === 'falling') alpha = clamp(1 + b.z / 14, 0, 1);
    if (alpha <= 0.02) return;
    let z = b.z;
    if (b.state === 'staged') z += Math.sin(this.time * 3 + b.radius * 7) * 0.25;
    if (b.protect && b.state === 'alive') alpha *= 0.65 + 0.35 * Math.sin(this.time * 22);
    // light motion blur: a few faint afterimages
    if (v.trail.length > 1) {
      for (let i = 0; i < v.trail.length - 1; i += 2) {
        const tr = v.trail[i];
        const k = i / v.trail.length;
        const p = cam.project(tr.x, tr.y, tr.z + b.radius);
        ctx.fillStyle = rgba(mix(v.rgb, TRAIL_TINT[tr.k || 0], 0.5), 0.09 * k);
        ctx.beginPath();
        ctx.arc(p[0], p[1], b.radius * p[2] * (0.6 + 0.4 * k), 0, TAU);
        ctx.fill();
      }
    }
    if (b.dashing && b.state === 'alive') {
      this._drawBullet(ctx, b, z, alpha);
      return;
    }
    // Baba Yaga aura
    if (b.hasBY && b.state === 'alive') {
      const p = cam.project(b.x, b.y, z + b.radius);
      const r = b.radius * p[2] * 1.7;
      ctx.save();
      ctx.translate(p[0], p[1]);
      ctx.rotate(this.time * 2);
      for (let k = 0; k < 3; k++) {
        ctx.rotate(TAU / 3);
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(r * 0.75, r * 0.12);
        ctx.lineTo(r * 0.75, -r * 0.12);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255,200,61,0.9)';
        ctx.fill();
      }
      const g = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.15);
      g.addColorStop(0, 'rgba(255,200,61,0)');
      g.addColorStop(1, 'rgba(255,200,61,0.25)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.15, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    drawPolyBall(ctx, cam, b.x, b.y, z + b.radius, b.radius, v.M, v.rgb, {
      alpha,
      glow: v.flash * 0.8 + (b.dashing ? 0.35 : 0) + (b.boosting ? 0.3 : 0) + (b.dodging ? 0.15 : 0),
      edge: 0.22,
      lineWidth: 0.8 * this.dpr,
    });
    if (b.charging && b.state === 'alive') this._chargeOutline(ctx, b, z, alpha);
    // spawn shield
    if (b.protect && b.state === 'alive') {
      const p = cam.project(b.x, b.y, z + b.radius);
      const r = b.radius * p[2] * 1.35;
      ctx.save();
      ctx.translate(p[0], p[1]);
      ctx.rotate(-this.time);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) ctx.lineTo(Math.cos((k * TAU) / 6) * r, Math.sin((k * TAU) / 6) * r);
      ctx.closePath();
      ctx.strokeStyle = 'rgba(160,240,255,0.8)';
      ctx.lineWidth = 2 * this.dpr;
      ctx.stroke();
      ctx.fillStyle = 'rgba(120,220,255,0.08)';
      ctx.fill();
      ctx.restore();
    }
  }

  _drawObstacle(ctx, o, view) {
    if (o.phase === 'warn') return;
    const H = 2.3;
    let h = H;
    if (o.phase === 'rise') h = H * clamp(o.t / TUNE.obstRise, 0, 1);
    else if (o.phase === 'sink') h = H * (1 - clamp(o.t / TUNE.obstSink, 0, 1));
    const n = o.sides;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = o.rot + (i / n) * TAU;
      pts.push([o.x + Math.cos(a) * o.r, o.y + Math.sin(a) * o.r]);
    }
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const na = o.rot + ((i + 0.5) / n) * TAU;
      const nx = Math.cos(na);
      const ny = Math.sin(na);
      if (!this._faceVisible((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, nx, ny, h / 2)) continue;
      this._quad(ctx, a, b, h, 0);
      const sh = 0.45 + 0.4 * Math.max(0, -ny * 0.8 - nx * 0.3);
      ctx.fillStyle = rgba([60 * sh + 20, 40 * sh + 15, 150 * sh + 30], 0.95);
      ctx.fill();
      ctx.strokeStyle = 'rgba(180,150,255,0.5)';
      ctx.lineWidth = this.dpr;
      ctx.stroke();
    }
    this._poly(ctx, pts, h);
    ctx.fillStyle = '#7a5cff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(230,220,255,0.95)';
    ctx.lineWidth = 1.5 * this.dpr;
    ctx.stroke();
    // inner glyph
    const inner = pts.map(([x, y]) => [o.x + (x - o.x) * 0.5, o.y + (y - o.y) * 0.5]);
    this._poly(ctx, inner, h + 0.01);
    ctx.strokeStyle = 'rgba(34,229,255,0.7)';
    ctx.stroke();
    if (o.phase === 'up' && o.life - o.t < 1.5) {
      this._poly(ctx, pts, h);
      ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.25 * Math.sin(this.time * 20)})`;
      ctx.fill();
    }
  }

  _drawPowerup(ctx, pu, view) {
    const cam = this.cam;
    const remain = TUNE.byLifetime - pu.t;
    if (remain < 3 && Math.sin(this.time * 18) < -0.3) return;
    const z = 1.5 + Math.sin(this.time * 2.5) * 0.25;
    // beam
    const p0 = cam.p(pu.x, pu.y, 0);
    const p1 = cam.project(pu.x, pu.y, 8);
    const g = ctx.createLinearGradient(p0[0], p0[1], p1[0], p1[1]);
    g.addColorStop(0, 'rgba(255,200,61,0.35)');
    g.addColorStop(1, 'rgba(255,200,61,0)');
    ctx.fillStyle = g;
    const w = 0.6 * p0[2];
    const topW = 0.6 * p1[2];
    ctx.beginPath();
    ctx.moveTo(p0[0] - w / 2, p0[1]);
    ctx.lineTo(p1[0] - topW / 2, p1[1]);
    ctx.lineTo(p1[0] + topW / 2, p1[1]);
    ctx.lineTo(p0[0] + w / 2, p0[1]);
    ctx.closePath();
    ctx.fill();
    const pc = cam.project(pu.x, pu.y, z);
    const rg = ctx.createRadialGradient(pc[0], pc[1], 0, pc[0], pc[1], 1.6 * pc[2]);
    rg.addColorStop(0, 'rgba(255,220,120,0.5)');
    rg.addColorStop(1, 'rgba(255,200,61,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(pc[0], pc[1], 1.6 * pc[2], 0, TAU);
    ctx.fill();
    // a bullet floating point-up
    const len = pc[2] * 2.2;
    ctx.save();
    ctx.translate(pc[0], pc[1]);
    ctx.rotate(-Math.PI / 2);
    this._bulletBody(ctx, len, len * 0.2, '#ffc83d');
    ctx.restore();
  }

  // ------------------------------------------------------------ particles / effects
  _effects(ctx, dt, view) {
    const cam = this.cam;
    // beams
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.t += dt;
      if (b.t > b.life) {
        this.beams.splice(i, 1);
        continue;
      }
      const k = b.t / b.life;
      const p0 = cam.p(b.x, b.y, -6);
      const p1 = cam.project(b.x, b.y, 14);
      const w = (1.4 + k * 2) * p0[2] * (1 - k * 0.5);
      const g = ctx.createLinearGradient(p0[0], p0[1], p1[0], p1[1]);
      g.addColorStop(0, rgba(b.c, 0));
      g.addColorStop(0.3, rgba(b.c, 0.85 * (1 - k)));
      g.addColorStop(1, rgba([255, 255, 255], 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(p0[0] - w * 0.2, p0[1]);
      ctx.lineTo(p1[0] - w, p1[1]);
      ctx.lineTo(p1[0] + w, p1[1]);
      ctx.lineTo(p0[0] + w * 0.2, p0[1]);
      ctx.closePath();
      ctx.fill();
    }
    // rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.t += dt;
      if (r.t > r.life) {
        this.rings.splice(i, 1);
        continue;
      }
      const k = r.t / r.life;
      const e = 1 - (1 - k) * (1 - k);
      this._floorNgon(ctx, r.x, r.y, r.r0 + (r.r1 - r.r0) * e, 12, k, r.z || 0.05);
      ctx.strokeStyle = rgba(r.c, (1 - k) * (r.a ?? 1));
      ctx.lineWidth = r.w * this.dpr * (1 - k * 0.6);
      ctx.stroke();
    }
    // shards
    const parts = this.parts;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.t += dt;
      if (p.t > p.life) {
        parts[i] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      p.vz -= 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= 1 - 1.5 * dt;
      p.vy *= 1 - 1.5 * dt;
      p.rot += p.vr * dt;
      const k = 1 - p.t / p.life;
      const pp = cam.project(p.x, p.y, p.z);
      const s = p.size * pp[2];
      ctx.fillStyle = rgba(p.c, k);
      ctx.beginPath();
      ctx.moveTo(pp[0] + Math.cos(p.rot) * s, pp[1] + Math.sin(p.rot) * s);
      ctx.lineTo(pp[0] + Math.cos(p.rot + 2.3) * s, pp[1] + Math.sin(p.rot + 2.3) * s);
      ctx.lineTo(pp[0] + Math.cos(p.rot + 4.1) * s * 0.6, pp[1] + Math.sin(p.rot + 4.1) * s * 0.6);
      ctx.closePath();
      ctx.fill();
    }
  }

  _labels(ctx, view) {
    const cam = this.cam;
    const dpr = this.dpr;
    const showDmg = view.damageOn;
    const base = Math.max(11, Math.min(22, this.canvas.height / 34 / dpr)) * dpr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const b of view.balls) {
      if (b.state !== 'alive' && b.state !== 'entering' && b.state !== 'staged') continue;
      const p = cam.project(b.x, b.y, b.z + b.radius * 2 + 0.55);
      let y = p[1];
      const isMe = b.id === view.meId;
      if (showDmg) {
        const d = Math.round(b.damage);
        ctx.font = `italic 900 ${base * 1.05}px ${getFont()}`;
        ctx.lineWidth = 3.5 * dpr;
        ctx.strokeStyle = 'rgba(5,4,14,0.85)';
        const txt = `${d}%`;
        ctx.strokeText(txt, p[0], y);
        ctx.fillStyle = damageColor(b.damage);
        ctx.fillText(txt, p[0], y);
        y -= base * 1.05;
      }
      ctx.font = `800 ${base * 0.62}px ${getFont()}`;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = 'rgba(5,4,14,0.8)';
      const name = isMe ? 'YOU' : b.takeover ? `${b.name} (BOT)` : b.name;
      ctx.strokeText(name, p[0], y);
      ctx.fillStyle = isMe ? '#ffffff' : rgba(mix(hexToRgb(b.colorHex), [255, 255, 255], 0.35), 0.95);
      ctx.fillText(name, p[0], y);
      // lives pips
      if (view.lives > 1) {
        const n = Math.min(b.lives, 9);
        const s = base * 0.2;
        const total = n * s * 2.4;
        let x = p[0] - total / 2 + s * 1.2;
        const yy = (showDmg ? p[1] : p[1]) + s * 2;
        ctx.fillStyle = b.colorHex;
        for (let k = 0; k < n; k++) {
          ctx.beginPath();
          ctx.moveTo(x, yy - s);
          ctx.lineTo(x + s, yy);
          ctx.lineTo(x, yy + s);
          ctx.lineTo(x - s, yy);
          ctx.closePath();
          ctx.fill();
          x += s * 2.4;
        }
      }
      if (isMe && b.state === 'alive') {
        const ty = y - base * 0.9 + Math.sin(this.time * 5) * 2 * dpr;
        ctx.fillStyle = b.colorHex;
        ctx.beginPath();
        ctx.moveTo(p[0] - base * 0.35, ty - base * 0.3);
        ctx.lineTo(p[0] + base * 0.35, ty - base * 0.3);
        ctx.lineTo(p[0], ty + base * 0.1);
        ctx.closePath();
        ctx.fill();
      }
      const em = this.emotes.get(b.id);
      if (em) {
        em.t += view.dt || 0.016;
        if (em.t > 2.2) this.emotes.delete(b.id);
        else {
          const ey = y - base * 1.6 - em.t * 6 * dpr;
          ctx.font = `900 ${base * 0.9}px ${getFont()}`;
          ctx.globalAlpha = Math.min(1, (2.2 - em.t) * 2);
          ctx.fillStyle = 'rgba(10,8,30,0.85)';
          const w = ctx.measureText(em.text).width + base * 0.8;
          ctx.fillRect(p[0] - w / 2, ey - base * 0.9, w, base * 1.25);
          ctx.fillStyle = '#fff';
          ctx.fillText(em.text, p[0], ey);
          ctx.globalAlpha = 1;
        }
      }
    }
    // floating texts
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.t += view.dt || 0.016;
      if (t.t > t.life) {
        this.texts.splice(i, 1);
        continue;
      }
      if (t.follow) {
        const b = view.balls.find((x) => x.id === t.follow);
        if (b) {
          t.x = b.x;
          t.y = b.y;
        }
      }
      const k = t.t / t.life;
      const p = cam.project(t.x, t.y, t.z + k * 1.5);
      const sc = k < 0.15 ? 0.6 + (k / 0.15) * 0.4 : 1;
      ctx.font = `italic 900 ${base * t.size * 1.3 * sc}px ${getFont()}`;
      ctx.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
      ctx.lineWidth = 4 * dpr;
      ctx.strokeStyle = 'rgba(5,4,14,0.85)';
      ctx.strokeText(t.text, p[0], p[1]);
      ctx.fillStyle = t.c;
      ctx.fillText(t.text, p[0], p[1]);
      ctx.globalAlpha = 1;
    }
    this._banners(ctx, view, base);
  }

  // Big screen-space call-outs ("<name> RIPPED YOUR RAG"); the bigger the size, the more prominent.
  _banners(ctx, view, base) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    for (let i = this.banners.length - 1; i >= 0; i--) {
      const t = this.banners[i];
      t.t += view.dt || 0.016;
      if (t.t > t.life) {
        this.banners.splice(i, 1);
        continue;
      }
      const k = t.t / t.life;
      const intro = Math.min(1, t.t / 0.18);
      let fs = base * 2.6 * t.size * (1 + (1 - intro) * 0.6);
      ctx.font = `italic 900 ${fs}px ${getFont()}`;
      const width = ctx.measureText(t.text).width;
      if (width > W * 0.9) {
        fs *= (W * 0.9) / width;
        ctx.font = `italic 900 ${fs}px ${getFont()}`;
      }
      ctx.globalAlpha = intro * (k > 0.75 ? (1 - k) / 0.25 : 1);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, fs * 0.12);
      ctx.strokeStyle = 'rgba(5,4,14,0.9)';
      const y = H * (0.4 + 0.1 * t.row);
      ctx.strokeText(t.text, W / 2, y);
      ctx.fillStyle = t.c;
      ctx.fillText(t.text, W / 2, y);
      ctx.globalAlpha = 1;
    }
  }
}

let _font = null;
function getFont() {
  if (!_font) _font = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  return _font;
}

export function damageColor(d) {
  if (d < 35) return '#ffffff';
  if (d < 70) return '#ffe66b';
  if (d < 110) return '#ffa23d';
  if (d < 160) return '#ff5a4d';
  return '#ff2266';
}

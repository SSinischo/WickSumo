// Low-poly meshes (icosphere balls, octahedron power-up) + color helpers shared by renderer and previews.

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgba(c, a = 1) {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
}
export function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function buildIcosphere(subdiv) {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(norm3);
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ].map((f, i) => ({ v: f, g: i }));
  for (let s = 0; s < subdiv; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? a + '_' + b : b + '_' + a;
      if (cache.has(k)) return cache.get(k);
      const m = norm3([(verts[a][0] + verts[b][0]) / 2, (verts[a][1] + verts[b][1]) / 2, (verts[a][2] + verts[b][2]) / 2]);
      verts.push(m);
      cache.set(k, verts.length - 1);
      return verts.length - 1;
    };
    const nf = [];
    for (const f of faces) {
      const [a, b, c] = f.v;
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      nf.push({ v: [a, ab, ca], g: f.g, sub: 0 }, { v: [b, bc, ab], g: f.g, sub: 1 }, { v: [c, ca, bc], g: f.g, sub: 2 }, { v: [ab, bc, ca], g: f.g, sub: 3 });
    }
    faces = nf;
  }
  return { verts, faces };
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

export const ICO = buildIcosphere(1);
const ICO_N = ICO.verts.length;

export const OCTA = {
  verts: [[0, 0, 1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1]],
  faces: [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1], [5, 2, 1], [5, 3, 2], [5, 4, 3], [5, 1, 4]],
};

export function identity3() {
  return new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
}

// Rotate orientation matrix M by angle around a unit axis (premultiply).
export function rotate3(M, ax, ay, az, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const t = 1 - c;
  const r00 = t * ax * ax + c;
  const r01 = t * ax * ay - s * az;
  const r02 = t * ax * az + s * ay;
  const r10 = t * ax * ay + s * az;
  const r11 = t * ay * ay + c;
  const r12 = t * ay * az - s * ax;
  const r20 = t * ax * az - s * ay;
  const r21 = t * ay * az + s * ax;
  const r22 = t * az * az + c;
  const m = M.slice();
  for (let j = 0; j < 3; j++) {
    M[j] = r00 * m[j] + r01 * m[3 + j] + r02 * m[6 + j];
    M[3 + j] = r10 * m[j] + r11 * m[3 + j] + r12 * m[6 + j];
    M[6 + j] = r20 * m[j] + r21 * m[3 + j] + r22 * m[6 + j];
  }
}

// Roll orientation for a planar displacement (dx, dy) of a ball with radius r.
export function roll3(M, dx, dy, r) {
  const d = Math.hypot(dx, dy);
  if (d < 1e-5) return;
  rotate3(M, -dy / d, dx / d, 0, d / r);
}

export function orthonormalize(M) {
  let [a0, a1, a2] = [M[0], M[3], M[6]];
  let l = Math.hypot(a0, a1, a2);
  a0 /= l;
  a1 /= l;
  a2 /= l;
  let [b0, b1, b2] = [M[1], M[4], M[7]];
  const d = a0 * b0 + a1 * b1 + a2 * b2;
  b0 -= d * a0;
  b1 -= d * a1;
  b2 -= d * a2;
  l = Math.hypot(b0, b1, b2);
  b0 /= l;
  b1 /= l;
  b2 /= l;
  M[0] = a0;
  M[3] = a1;
  M[6] = a2;
  M[1] = b0;
  M[4] = b1;
  M[7] = b2;
  M[2] = a1 * b2 - a2 * b1;
  M[5] = a2 * b0 - a0 * b2;
  M[8] = a0 * b1 - a1 * b0;
}

const LIGHT = norm3([-0.45, -0.55, 0.85]);
const _wx = new Float64Array(ICO_N);
const _wy = new Float64Array(ICO_N);
const _wz = new Float64Array(ICO_N);
const _sx = new Float64Array(ICO_N);
const _sy = new Float64Array(ICO_N);

// cam must expose: pos [x,y,z] and project(x,y,z) -> fills cam.out = [sx, sy, scale]
export function drawPolyBall(ctx, cam, cx, cy, cz, r, M, rgb, opts = {}) {
  const alpha = opts.alpha ?? 1;
  const glow = opts.glow || 0;
  const verts = ICO.verts;
  for (let i = 0; i < ICO_N; i++) {
    const v = verts[i];
    const x = M[0] * v[0] + M[1] * v[1] + M[2] * v[2];
    const y = M[3] * v[0] + M[4] * v[1] + M[5] * v[2];
    const z = M[6] * v[0] + M[7] * v[1] + M[8] * v[2];
    _wx[i] = x;
    _wy[i] = y;
    _wz[i] = z;
    cam.project(cx + x * r, cy + y * r, cz + z * r);
    _sx[i] = cam.out[0];
    _sy[i] = cam.out[1];
  }
  const cp = cam.pos;
  const dark = opts.dark || mix(rgb, [10, 8, 30], 0.55);
  const edge = opts.edge ?? 0.22;
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';
  ctx.lineWidth = opts.lineWidth || 0.8;
  for (const f of ICO.faces) {
    const [a, b, c] = f.v;
    // world-space face normal ~ centroid direction (unit sphere)
    let nx = _wx[a] + _wx[b] + _wx[c];
    let ny = _wy[a] + _wy[b] + _wy[c];
    let nz = _wz[a] + _wz[b] + _wz[c];
    const nl = Math.hypot(nx, ny, nz);
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const vx = cp[0] - (cx + nx * r);
    const vy = cp[1] - (cy + ny * r);
    const vz = cp[2] - (cz + nz * r);
    if (nx * vx + ny * vy + nz * vz <= 0) continue;
    const lam = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
    const vl = Math.hypot(vx, vy, vz);
    // Blinn-ish specular
    const hx = LIGHT[0] + vx / vl;
    const hy = LIGHT[1] + vy / vl;
    const hz = LIGHT[2] + vz / vl;
    const hl = Math.hypot(hx, hy, hz);
    const spec = Math.pow(Math.max(0, (nx * hx + ny * hy + nz * hz) / hl), 24) * 0.55;
    const checker = (f.g + (f.sub === 3 ? 1 : 0)) % 2 === 0;
    const base = checker ? rgb : dark;
    const sh = 0.32 + 0.78 * lam + glow;
    const rr = Math.min(255, base[0] * sh + 255 * spec);
    const gg = Math.min(255, base[1] * sh + 255 * spec);
    const bb = Math.min(255, base[2] * sh + 255 * spec);
    const col = `rgb(${rr | 0},${gg | 0},${bb | 0})`;
    ctx.beginPath();
    ctx.moveTo(_sx[a], _sy[a]);
    ctx.lineTo(_sx[b], _sy[b]);
    ctx.lineTo(_sx[c], _sy[c]);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.stroke();
    if (edge > 0) {
      ctx.strokeStyle = `rgba(255,255,255,${edge * (0.4 + lam * 0.6)})`;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.lineWidth = opts.lineWidth || 0.8;
    }
  }
  ctx.globalAlpha = 1;
}

const _ox = new Float64Array(6);
const _oy = new Float64Array(6);
export function drawOcta(ctx, cam, cx, cy, cz, r, rot, rgb, alpha = 1) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const wv = OCTA.verts.map((v) => [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2] * 1.35]);
  for (let i = 0; i < 6; i++) {
    cam.project(cx + wv[i][0] * r, cy + wv[i][1] * r, cz + wv[i][2] * r);
    _ox[i] = cam.out[0];
    _oy[i] = cam.out[1];
  }
  ctx.globalAlpha = alpha;
  const cp = cam.pos;
  for (const f of OCTA.faces) {
    const [a, b, d] = f;
    const ux = wv[b][0] - wv[a][0];
    const uy = wv[b][1] - wv[a][1];
    const uz = wv[b][2] - wv[a][2];
    const vx = wv[d][0] - wv[a][0];
    const vy = wv[d][1] - wv[a][1];
    const vz = wv[d][2] - wv[a][2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    const fx = cp[0] - (cx + wv[a][0] * r);
    const fy = cp[1] - (cy + wv[a][1] * r);
    const fz = cp[2] - (cz + wv[a][2] * r);
    if (nx * fx + ny * fy + nz * fz <= 0) continue;
    const lam = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
    const sh = 0.45 + 0.85 * lam;
    ctx.beginPath();
    ctx.moveTo(_ox[a], _oy[a]);
    ctx.lineTo(_ox[b], _oy[b]);
    ctx.lineTo(_ox[d], _oy[d]);
    ctx.closePath();
    ctx.fillStyle = rgba([Math.min(255, rgb[0] * sh), Math.min(255, rgb[1] * sh), Math.min(255, rgb[2] * sh)], 1);
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,20,0,0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// Simple orthographic camera for UI previews (looking slightly down at the origin).
export class PreviewCam {
  constructor(w, h, scale, pitch = 0.35) {
    this.w = w;
    this.h = h;
    this.scale = scale;
    this.sp = Math.sin(pitch);
    this.cpitch = Math.cos(pitch);
    this.pos = [0, -1000 * this.cpitch, 1000 * this.sp];
    this.out = [0, 0, 0];
  }
  project(x, y, z) {
    const yc = y * this.sp + z * this.cpitch;
    this.out[0] = this.w / 2 + x * this.scale;
    this.out[1] = this.h / 2 - yc * this.scale;
    this.out[2] = this.scale;
  }
}

// Animated ball preview canvas (home, character select, results).
export class BallPreview {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.M = identity3();
    rotate3(this.M, 1, 0, 0, 0.6);
    this.color = [34, 229, 255];
    this.size = 1;
    this.t = 0;
  }
  set(hex, sizeScale = 1) {
    this.color = hexToRgb(hex);
    this.size = sizeScale;
  }
  draw(dt) {
    const c = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(c.clientWidth * dpr) || c.width;
    const h = Math.round(c.clientHeight * dpr) || c.height;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = this.ctx;
    this.t += dt;
    ctx.clearRect(0, 0, w, h);
    const R = Math.min(w, h) * 0.3 * this.size;
    const cam = new PreviewCam(w, h * 0.92, R);
    // floor hexagon
    ctx.save();
    ctx.translate(w / 2, h * 0.46 + R * 1.05);
    ctx.scale(1, 0.34);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + this.t * 0.3;
      ctx.lineTo(Math.cos(a) * R * 1.45, Math.sin(a) * R * 1.45);
    }
    ctx.closePath();
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.5);
    g.addColorStop(0, rgba(this.color, 0.45));
    g.addColorStop(1, rgba(this.color, 0));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = rgba(this.color, 0.6);
    ctx.lineWidth = 2 / 0.34;
    ctx.stroke();
    ctx.restore();
    roll3(this.M, dt * 0.9, dt * 0.35, 1);
    orthonormalize(this.M);
    const bob = Math.sin(this.t * 2) * 0.05;
    drawPolyBall(ctx, cam, 0, 0, bob, 1, this.M, this.color, { edge: 0.3, lineWidth: 1 });
  }
}

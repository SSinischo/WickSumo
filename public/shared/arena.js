// Arena geometry and floor state: classic (shrinking octagon), hole (growing hole) and hex (crumbling tiles).
import { BASE_APOTHEM, POLY_SIDES, HEX_SIZE, shrinkPlan, TUNE, BAL } from './config.js';

const TAU = Math.PI * 2;
const SQ3 = Math.sqrt(3);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function makeNormTable(n, offset) {
  const sector = TAU / n;
  const table = [];
  for (let k = -n; k <= n; k++) table.push([Math.cos(offset + k * sector), Math.sin(offset + k * sector)]);
  return { n, sector, offset, table };
}
const OCT = makeNormTable(POLY_SIDES, 0);
const HEXN = makeNormTable(6, Math.PI / 6);

function nearestNormal(T, x, y) {
  const k = Math.round((Math.atan2(y, x) - T.offset) / T.sector);
  return T.table[k + T.n];
}

// "Polygon norm": the apothem of the regular octagon passing through (x, y).
export function polyNorm(x, y) {
  const n = nearestNormal(OCT, x, y);
  return x * n[0] + y * n[1];
}
export function polyNormal(x, y) {
  return nearestNormal(OCT, x, y);
}
export function hexNorm(x, y) {
  const n = nearestNormal(HEXN, x, y);
  return x * n[0] + y * n[1];
}
export const OCT_CIRCUM = 1 / Math.cos(Math.PI / POLY_SIDES);

export function octVertices(apothem) {
  const out = [];
  const R = apothem * OCT_CIRCUM;
  for (let k = 0; k < POLY_SIDES; k++) {
    const a = ((k + 0.5) * TAU) / POLY_SIDES;
    out.push([Math.cos(a) * R, Math.sin(a) * R]);
  }
  return out;
}

export const TILE = { SOLID: 0, CRACK: 1, GONE: 2, RISING: 3, DEAD: 4 };
const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function hexCenter(q, r, s = HEX_SIZE) {
  return [s * 1.5 * q, s * SQ3 * (r + q / 2)];
}
export function pixelToAxial(x, y, s = HEX_SIZE) {
  const qf = ((2 / 3) * x) / s;
  const rf = ((-1 / 3) * x + (SQ3 / 3) * y) / s;
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const sr = Math.round(sf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(sr - sf);
  if (dq > dr && dq > ds) q = -r - sr;
  else if (dr > ds) r = -q - sr;
  return [q, r];
}
export const hexDist = (q, r) => (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;

const RING2 = [];
for (let dq = -2; dq <= 2; dq++)
  for (let dr = -2; dr <= 2; dr++) {
    const d = hexDist(dq, dr);
    if (d >= 1 && d <= 2) RING2.push([dq, dr]);
  }

export class Arena {
  constructor(settings, rng) {
    this.type = settings.arena;
    this.shrink = settings.shrink;
    this.size = settings.size;
    this.pace = shrinkPlan(settings.shrinkTime);
    this.A = BASE_APOTHEM * settings.size;
    this.time = 0;
    this.outer = this.A;
    this.hole = 0;
    this.warn = null;
    this.suddenDeath = false;
    if (this.type === 'hex') this._initHex(settings, rng);
    else this._initPoly();
  }

  // ---------- octagon arenas ----------
  _initPoly() {
    const p = this.pace;
    const small = this.size < 1;
    if (this.type === 'classic') {
      // Below 1x the floor shrinks to a fixed fraction of its size, so tiny arenas still have a floor at the end.
      this.minA = small ? this.A * (0.473 + (1 - this.size) * 0.3) : 5.2 + (this.size - 1) * 1.2;
      this.zones = clamp(Math.round((this.A - this.minA) / 2.6), small ? 2 : 3, 8);
      this.zoneW = (this.A - this.minA) / this.zones;
    } else {
      this.ringMin = small ? this.A * (0.345 + (1 - this.size) * 0.4) : 3.8 + (this.size - 1) * 0.8;
      this.maxH = this.A - this.ringMin;
      this.zones = clamp(Math.round(this.maxH / 2.6), small ? 2 : 3, 8);
      this.zoneW = this.maxH / this.zones;
    }
    // Zones: the last drop lands exactly at the shrink time. Continuous: the floor reaches its final size then.
    if (p.total < Infinity) {
      const span = p.total - p.grace;
      p.interval = this.shrink === 'zones' ? span / (this.zones - 1) : span / this.zones;
      p.warn = Math.min(p.warn, p.interval * 0.8);
    }
    this.lastZoneAt = p.total;
    this.sdAt = this.lastZoneAt + p.sdDelay;
    this.sdRate = (this.zoneW / p.interval) * 0.9;
  }

  _progress(t) {
    const p = this.pace;
    if (t < p.grace) return 0;
    if (this.shrink === 'zones') return Math.min(this.zones, Math.floor((t - p.grace) / p.interval) + 1);
    return clamp((t - p.grace) / p.interval, 0, this.zones);
  }

  outerAt(t) {
    if (this.type !== 'classic') return this.A;
    let a = this.A - this._progress(t) * this.zoneW;
    if (t > this.sdAt) a -= (t - this.sdAt) * this.sdRate;
    return Math.max(0, a);
  }

  holeAt(t) {
    if (this.type !== 'hole') return 0;
    let h = this._progress(t) * this.zoneW;
    if (t > this.sdAt) h += (t - this.sdAt) * this.sdRate;
    return Math.min(this.A, h);
  }

  _polyWarn(t) {
    if (this.shrink !== 'zones') return null;
    const p = this.pace;
    const count = this._progress(t);
    if (count >= this.zones) return null;
    const next = p.grace + count * p.interval;
    if (t < next - p.warn || t >= next) return null;
    const prog = (t - (next - p.warn)) / p.warn;
    if (this.type === 'classic') {
      return { from: this.A - count * this.zoneW, to: this.A - (count + 1) * this.zoneW, p: prog, hole: false };
    }
    return { from: count * this.zoneW, to: (count + 1) * this.zoneW, p: prog, hole: true };
  }

  // ---------- hex arena ----------
  _initHex(settings, rng) {
    const s = HEX_SIZE;
    this.hexS = s;
    const R = Math.max(1, Math.round(this.A / (s * SQ3) - 0.5));
    this.hexR = R;
    this.span = 2 * R + 1;
    this.tileIndex = new Int16Array(this.span * this.span).fill(-1);
    this.tiles = [];
    for (let q = -R; q <= R; q++) {
      for (let r = Math.max(-R, -q - R); r <= Math.min(R, -q + R); r++) {
        const [x, y] = hexCenter(q, r, s);
        this.tileIndex[(q + R) * this.span + (r + R)] = this.tiles.length;
        this.tiles.push({ q, r, x, y, ring: hexDist(q, r), state: TILE.SOLID, integrity: 1, timer: 0, occ: 0, doomAt: Infinity, warnDur: 0 });
      }
    }
    this.respawn = settings.hexRespawn;
    const p = this.pace;
    const steps = Math.max(0, R - 1);
    // Each outer ring collapses in turn; the last one is gone exactly at the shrink time.
    let interval = 12;
    let lastStart = 0;
    if (p.total < Infinity) {
      if (this.shrink === 'zones') {
        lastStart = p.total - p.warn;
        if (steps > 1) interval = Math.max(2, (lastStart - p.grace) / (steps - 1));
      } else {
        if (steps > 1) interval = Math.max(2, (p.total - 1.6 - p.grace) / (steps - 0.05));
        lastStart = p.total - 1.6 - 0.95 * interval;
      }
      p.interval = interval;
      p.warn = Math.min(p.warn, interval * 0.8);
    }
    const schedule = (ring, T, spread) => {
      const ringTiles = this.tiles.filter((t) => t.ring === ring);
      if (this.shrink === 'zones' || !spread) {
        for (const t of ringTiles) {
          t.doomAt = T + p.warn;
          t.warnDur = p.warn;
        }
      } else {
        rng.shuffle(ringTiles);
        ringTiles.forEach((t, i) => {
          t.doomAt = T + 1.6 + (i / ringTiles.length) * interval * 0.95;
          t.warnDur = 1.6;
        });
      }
    };
    this.lastZoneAt = p.total;
    this.sdAt = this.lastZoneAt + p.sdDelay;
    if (p.total < Infinity) {
      for (let k = 0; k < steps; k++) schedule(R - k, lastStart - (steps - 1 - k) * interval, true);
      schedule(1, this.sdAt, true);
      schedule(0, this.sdAt + 12 * 0.8, false);
    }
    this.zones = steps;
    this.zoneW = s * SQ3;
  }

  tileAt(x, y) {
    const [q, r] = pixelToAxial(x, y, this.hexS);
    return this._idx(q, r);
  }
  _idx(q, r) {
    const R = this.hexR;
    if (q < -R || q > R || r < -R || r > R) return -1;
    return this.tileIndex[(q + R) * this.span + (r + R)];
  }
  _tileOk(i, future) {
    if (i < 0) return false;
    const t = this.tiles[i];
    if (t.state === TILE.SOLID) {
      if (t.doomAt - this.time <= future) return false;
      // An occupied tile is predicted to crack once its integrity drains away.
      if (future > 0 && t.occ > 0 && t.integrity / (BAL.hexDrain * t.occ) + TUNE.hexCrackTime < future) return false;
      return true;
    }
    if (t.state === TILE.CRACK) return t.timer > future && t.doomAt - this.time > future;
    return false;
  }

  // True once the floor has (almost) completely disappeared in sudden death.
  collapsed() {
    if (this.type === 'hex') {
      for (const t of this.tiles) if (t.state !== TILE.DEAD) return false;
      return true;
    }
    return this.outer - this.hole < 1.2;
  }
  _hexScan(x, y, future) {
    const s = this.hexS;
    const inr = (s * SQ3) / 2;
    const [q, r] = pixelToAxial(x, y, s);
    const here = this._idx(q, r);
    if (!this._tileOk(here, future)) {
      const [cx, cy] = hexCenter(q, r, s);
      const d = Math.hypot(x - cx, y - cy);
      return { dist: d - inr, dx: cx - x, dy: cy - y, bad: true };
    }
    let best = 2.5 * s * SQ3;
    let bx = 0;
    let by = 0;
    for (let k = 0; k < RING2.length; k++) {
      const nq = q + RING2[k][0];
      const nr = r + RING2[k][1];
      if (this._tileOk(this._idx(nq, nr), future)) continue;
      const [cx, cy] = hexCenter(nq, nr, s);
      const d = Math.hypot(cx - x, cy - y) - inr;
      if (d < best) {
        best = d;
        bx = cx - x;
        by = cy - y;
      }
    }
    return { dist: best, dx: bx, dy: by, bad: false };
  }
  hexOuterApothem() {
    let ring = 0;
    for (const t of this.tiles) if (t.state !== TILE.DEAD && t.ring > ring) ring = t.ring;
    return (ring + 0.5) * this.hexS * SQ3;
  }

  // ---------- common queries ----------
  supportAt(x, y) {
    if (this.type === 'hex') return this._tileOk(this.tileAt(x, y), 0);
    const pn = polyNorm(x, y);
    return pn < this.outer && pn >= this.hole;
  }

  supportAtFuture(x, y, ahead) {
    if (this.type === 'hex') return this._tileOk(this.tileAt(x, y), ahead);
    const t = this.time + ahead;
    const pn = polyNorm(x, y);
    return pn < this.outerAt(t) && pn >= this.holeAt(t);
  }

  // Signed distance (positive = on the floor) to the nearest place you would fall.
  edgeDist(x, y, ahead = 0) {
    if (this.type === 'hex') return this._hexScan(x, y, ahead).dist;
    const t = this.time + ahead;
    const outer = ahead ? this.outerAt(t) : this.outer;
    const hole = ahead ? this.holeAt(t) : this.hole;
    const pn = polyNorm(x, y);
    let d = outer - pn;
    if (hole > 0) d = Math.min(d, pn - hole);
    return d;
  }

  // Unit vector pointing toward the nearest fall boundary.
  edgeDir(x, y, ahead = 0) {
    if (this.type === 'hex') {
      const s = this._hexScan(x, y, ahead);
      const l = Math.hypot(s.dx, s.dy);
      if (l < 1e-6) {
        const m = Math.hypot(x, y) || 1;
        return [x / m || 1, y / m];
      }
      return [s.dx / l, s.dy / l];
    }
    const n = polyNormal(x, y);
    const t = this.time + ahead;
    const outer = ahead ? this.outerAt(t) : this.outer;
    const hole = ahead ? this.holeAt(t) : this.hole;
    const pn = polyNorm(x, y);
    if (hole > 0 && pn - hole < outer - pn) return [-n[0], -n[1]];
    return [n[0], n[1]];
  }

  // Distance to the outer rim (used for edge-camping detection).
  outerDist(x, y) {
    if (this.type === 'hex') return this.hexOuterApothem() - hexNorm(x, y);
    return this.outer - polyNorm(x, y);
  }

  // Width of the playable band (used to switch off camping when the arena is tiny).
  room() {
    if (this.type === 'hex') return this.hexOuterApothem();
    return this.outer - this.hole;
  }

  // Distance from origin to the outer rim along direction (dx, dy).
  rimAlong(dx, dy) {
    if (this.type === 'hex') return this.hexOuterApothem() / Math.max(0.5, hexNorm(dx, dy));
    return this.outer / Math.max(0.5, polyNorm(dx, dy));
  }

  // Closest point to (x, y) that is solidly on the floor (used for entry landing spots).
  nearestSafe(x, y) {
    if (this.type === 'hex') {
      let best = null;
      let bd = Infinity;
      for (let i = 0; i < this.tiles.length; i++) {
        const t = this.tiles[i];
        if (!this._tileOk(i, 2) || this.edgeDist(t.x, t.y) < 1) continue;
        const d = (t.x - x) ** 2 + (t.y - y) ** 2;
        if (d < bd) {
          bd = d;
          best = [t.x, t.y];
        }
      }
      return best || [0, 0];
    }
    const pn = polyNorm(x, y) || 1;
    const target = Math.min(Math.max(pn, this.hole + 1.5), this.outer - 1.5);
    return [(x * target) / pn, (y * target) / pn];
  }

  // Pick a safe landing point away from `avoid` positions.
  safePoint(rng, avoid = [], minEdge = 3) {
    let best = null;
    let bestScore = -Infinity;
    for (let i = 0; i < 48; i++) {
      let x;
      let y;
      if (this.type === 'hex') {
        const t = this.tiles[Math.floor(rng.next() * this.tiles.length)];
        if (t.state !== TILE.SOLID || t.integrity < 0.6 || t.doomAt - this.time < 4) continue;
        x = t.x;
        y = t.y;
      } else {
        const a = rng.next() * TAU;
        const lo = this.hole;
        const hi = this.outer;
        const rr = lo + (hi - lo) * Math.sqrt(0.15 + 0.85 * rng.next());
        x = Math.cos(a) * rr;
        y = Math.sin(a) * rr;
      }
      const fut = Math.min(this.edgeDist(x, y), this.edgeDist(x, y, 2.5));
      if (fut <= 0.5) continue;
      let near = 99;
      for (const p of avoid) near = Math.min(near, Math.hypot(p[0] - x, p[1] - y));
      const score = Math.min(fut, minEdge + 2) * 1.5 + Math.min(near, 9);
      if (score > bestScore) {
        bestScore = score;
        best = [x, y];
      }
    }
    if (!best) {
      // Fallback: best tile / ring midpoint.
      if (this.type === 'hex') {
        let bt = null;
        for (let i = 0; i < this.tiles.length; i++) {
          const t = this.tiles[i];
          if (this._tileOk(i, 0) && (!bt || t.integrity > bt.integrity)) bt = t;
        }
        best = bt ? [bt.x, bt.y] : [0, 0];
      } else {
        const r = this.hole > 0 ? (this.hole + this.outer) / 2 : 0;
        best = [r, 0];
      }
    }
    return best;
  }

  update(dt, balls) {
    this.time += dt;
    if (this.type === 'hex') {
      this._updateHex(dt, balls);
    } else {
      this.outer = this.outerAt(this.time);
      this.hole = this.holeAt(this.time);
      this.warn = this._polyWarn(this.time);
    }
    this.suddenDeath = this.time >= this.sdAt;
  }

  _updateHex(dt, balls) {
    const tiles = this.tiles;
    for (let i = 0; i < tiles.length; i++) tiles[i].occ = 0;
    for (const b of balls) {
      if (b.state !== 'alive' || b.z > 0.05) continue;
      const i = this.tileAt(b.x, b.y);
      if (i >= 0) tiles[i].occ += b.mass;
    }
    const time = this.time;
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      if (t.state === TILE.DEAD) continue;
      if (time >= t.doomAt) {
        t.state = TILE.DEAD;
        continue;
      }
      switch (t.state) {
        case TILE.SOLID:
          if (t.occ > 0) {
            t.integrity -= BAL.hexDrain * t.occ * dt;
            if (t.integrity <= 0) {
              t.integrity = 0;
              t.state = TILE.CRACK;
              t.timer = TUNE.hexCrackTime;
            }
          } else if (t.integrity < 1) t.integrity = Math.min(1, t.integrity + BAL.hexRegen * dt);
          break;
        case TILE.CRACK:
          t.timer -= dt;
          if (t.timer <= 0) {
            t.state = TILE.GONE;
            t.timer = this.respawn;
          }
          break;
        case TILE.GONE:
          t.timer -= dt;
          if (t.timer <= 0) {
            t.state = TILE.RISING;
            t.timer = TUNE.hexRiseTime;
          }
          break;
        case TILE.RISING:
          t.timer -= dt;
          if (t.timer <= 0) {
            t.state = TILE.SOLID;
            t.integrity = 1;
          }
          break;
      }
    }
  }

  // ---------- network sync ----------
  encodeTiles() {
    let s = '';
    const time = this.time;
    for (const t of this.tiles) {
      const warn = t.state !== TILE.DEAD && t.doomAt - time <= t.warnDur ? 5 : 0;
      const q = Math.min(4, Math.floor(t.integrity * 5));
      s += ALPH[t.state * 10 + warn + q];
    }
    return s;
  }

  decodeTiles(str) {
    if (!this.tiles || !str || str.length !== this.tiles.length) return;
    for (let i = 0; i < str.length; i++) {
      const code = ALPH.indexOf(str[i]);
      const t = this.tiles[i];
      t.state = Math.floor(code / 10);
      t.warnFlag = code % 10 >= 5;
      t.integrity = ((code % 5) + 0.5) / 5;
    }
  }

  dyn() {
    if (this.type === 'hex') return { t: this.encodeTiles(), sd: this.suddenDeath ? 1 : 0 };
    const w = this.warn;
    return {
      o: +this.outer.toFixed(3),
      h: +this.hole.toFixed(3),
      w: w ? [+w.from.toFixed(2), +w.to.toFixed(2), +w.p.toFixed(2)] : 0,
      sd: this.suddenDeath ? 1 : 0,
    };
  }

  applyDyn(d) {
    if (!d) return;
    if (this.type === 'hex') {
      if (d.t) this.decodeTiles(d.t);
    } else {
      this.outer = d.o;
      this.hole = d.h;
      this.warn = d.w ? { from: d.w[0], to: d.w[1], p: d.w[2], hole: this.type === 'hole' } : null;
    }
    this.suddenDeath = !!d.sd;
  }

  isWarned(tile) {
    if (tile.warnFlag !== undefined) return tile.warnFlag;
    return tile.state !== TILE.DEAD && tile.doomAt - this.time <= tile.warnDur;
  }
}

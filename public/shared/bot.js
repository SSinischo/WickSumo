// Bot AI for WickSumo: a short-horizon rollout planner with difficulty profiles.
import { TUNE, BAL, knockback, byImpactSpeed, dashPower } from './config.js';
import { RNG } from './rng.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const BOT_PROFILES = {
  easy: {
    think: 0.26,
    noise: 1.0,
    velNoise: 1.6,
    horizon: 0.6,
    commit: 0.6,
    dirs: 8,
    throttles: [0.75],
    aggression: 0.55,
    safety: 0.6,
    lapse: 0.06,
    scoreNoise: 18,
    byThreshold: -0.15,
    aimDelay: [0.8, 1.5],
    aimNoise: 0.2,
    dodge: 0.1,
    dashUse: 0.35,
    chargeUse: 0, // chance a dash is charged up instead of tapped
    chargeMax: 0, // longest charge (s) the bot will plan
    evade: 0.1,
    puDesire: 0.6,
    step: 0.06,
    threat: 0.3,
  },
  medium: {
    think: 0.15,
    noise: 0.35,
    velNoise: 0.6,
    horizon: 0.6,
    commit: 0.6,
    dirs: 12,
    throttles: [0.92, 0.5],
    aggression: 0.6,
    safety: 0.9,
    lapse: 0.04,
    scoreNoise: 6,
    byThreshold: 0.2,
    aimDelay: [0.45, 0.85],
    aimNoise: 0.07,
    dodge: 0.55,
    dashUse: 0.7,
    chargeUse: 0.4,
    chargeMax: 1,
    evade: 0.45,
    puDesire: 0.9,
    step: 0.05,
    threat: 0.7,
  },
  hard: {
    think: 0.06,
    noise: 0,
    velNoise: 0,
    horizon: 0.57,
    commit: 0.64,
    dirs: 16,
    throttles: [1, 0.5],
    aggression: 0.72,
    safety: 1.1,
    lapse: 0,
    scoreNoise: 0,
    byThreshold: 0.45,
    aimDelay: [0.3, 0.42],
    aimNoise: 0,
    dodge: 1.0,
    dashUse: 1,
    chargeUse: 0.7,
    chargeMax: 1.9,
    evade: 0.8,
    puDesire: 1.2,
    step: 0.05,
    threat: 1.0,
  },
};

export const BOT_WEIGHTS = {
  fall: 1000,
  safe: 10,
  danger: 70,
  ko: 380,
  push: 22,
  approach: 1.6,
  ram: 10,
  pu: 1.4,
  pick: 70,
  dodge: 90,
  camp: 8,
  tile: 22,
  keep: 2.5,
  threat: 7,
  center: 5, // pull toward the middle of the floor, scaled by how much damage the bot has to heal
};

const MAXN = 6;

export class BotBrain {
  constructor(difficulty, seed = 1, overrides = null) {
    this.difficulty = BOT_PROFILES[difficulty] ? difficulty : 'medium';
    this.p = { ...BOT_PROFILES[this.difficulty], ...(overrides?.profile || {}) };
    this.w = { ...BOT_WEIGHTS, ...(overrides?.weights || {}) };
    this.rng = new RNG(seed);
    this.timer = this.rng.range(0, this.p.think);
    this.mx = 0;
    this.my = 0;
    this.act = false;
    this.ax = 0;
    this.ay = 0;
    this.choice = -1;
    this.targetId = null;
    this.targetFocus = 0;
    this.focusTime = 0;
    this.obs = new Map();
    this.aimPlan = null;
    this.aimClock = 0;
    this.aimRelease = 0;
    this.dashHold = false;
    this.dashGoal = 0;
    this.dashTarget = null;
    this.noiseX = new Float64Array(MAXN);
    this.noiseY = new Float64Array(MAXN);
    // rollout scratch
    const f = () => new Float64Array(MAXN);
    this.c = {
      n: 0,
      ox: f(), oy: f(), ovx: f(), ovy: f(), oax: f(), oay: f(), om: f(), or: f(), okb: f(), odrag: f(), oacc: f(), oval: f(), othreat: f(),
      X: f(), Y: f(), VX: f(), VY: f(), fallen: f(), touched: f(),
      ids: [],
      obst: [],
      threats: [],
    };
  }

  reset() {
    this.targetId = null;
    this.targetFocus = 0;
    this.aimPlan = null;
    this.act = false;
    this.dashHold = false;
  }

  _observe(game, dt) {
    for (const b of game.balls) {
      let o = this.obs.get(b.id);
      if (!o) {
        o = { vx: b.vx, vy: b.vy, ax: 0, ay: 0 };
        this.obs.set(b.id, o);
      }
      if (b.state === 'alive' && !b.dashing && !b.charging && dt > 0) {
        const rx = (b.vx - o.vx) / dt + b.drag * b.vx;
        const ry = (b.vy - o.vy) / dt + b.drag * b.vy;
        const l = Math.hypot(rx, ry);
        if (l < b.accel * 1.4) {
          o.ax += (rx - o.ax) * 0.3;
          o.ay += (ry - o.ay) * 0.3;
        }
      } else {
        o.ax *= 0.5;
        o.ay *= 0.5;
      }
      o.vx = b.vx;
      o.vy = b.vy;
    }
  }

  update(game, me, dt) {
    this._observe(game, dt);
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = this.p.think * this.rng.range(0.85, 1.15);
      this._think(game, me);
      this._considerDash(game, me);
    }
    this._considerEvade(game, me, dt);
    if (me.charging) this._chargeDash(game, me);
    else if (!me.input.dashReq) this.dashHold = false;
    if (me.aiming && this.aimPlan) {
      this.aimClock += dt;
      this._trackAim(game, me);
      if (this.aimClock >= this.aimRelease) this.act = false;
    } else if (!me.hasBY) {
      this.act = false;
      this.aimPlan = null;
    }
    me.input.mx = this.mx;
    me.input.my = this.my;
    me.input.act = this.act;
    me.input.ax = this.ax;
    me.input.ay = this.ay;
    me.input.dashHeld = this.dashHold;
  }

  // ---------------------------------------------------------------- think
  _think(game, me) {
    const p = this.p;
    const rng = this.rng;
    if (me.hasBY && !me.aiming && !this.act) this._considerShot(game, me);
    if (me.aiming || this.act) {
      this.mx = 0;
      this.my = 0;
      return;
    }
    if (p.lapse && rng.chance(p.lapse)) {
      this.timer += 0.25;
      return;
    }
    const ctx = this._buildCtx(game, me);
    const cands = this._candidates(game, me, ctx);
    let best = -Infinity;
    let bi = 0;
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      let s = this._rollout(game, me, ctx, c[0], c[1]);
      if (i === this.choice) s += this.w.keep;
      if (p.scoreNoise) s += rng.gauss() * p.scoreNoise;
      if (s > best) {
        best = s;
        bi = i;
      }
    }
    this.choice = bi;
    this.mx = cands[bi][0];
    this.my = cands[bi][1];
    this.lastBest = best;
  }

  _candidates(game, me, ctx) {
    const p = this.p;
    const out = [];
    const off = this.rng.next() * (TAU / p.dirs);
    for (const th of p.throttles) {
      for (let k = 0; k < p.dirs; k++) {
        const a = off + (k / p.dirs) * TAU;
        out.push([Math.cos(a) * th, Math.sin(a) * th]);
      }
    }
    out.push([0, 0]);
    const sp = Math.hypot(me.vx, me.vy);
    if (sp > 0.5) out.push([(-me.vx / sp) * p.throttles[0], (-me.vy / sp) * p.throttles[0]]);
    const toSafe = norm(ctx.sx - me.x, ctx.sy - me.y);
    out.push([toSafe[0] * p.throttles[0], toSafe[1] * p.throttles[0]]);
    if (ctx.ti >= 0) {
      const t = norm(ctx.ox[ctx.ti] + ctx.ovx[ctx.ti] * 0.3 - me.x, ctx.oy[ctx.ti] + ctx.ovy[ctx.ti] * 0.3 - me.y);
      out.push([t[0] * p.throttles[0], t[1] * p.throttles[0]]);
    }
    if (ctx.pu) {
      const t = norm(ctx.pux - me.x, ctx.puy - me.y);
      out.push([t[0] * p.throttles[0], t[1] * p.throttles[0]]);
    }
    // keep the previous choice index stable for hysteresis only if the candidate set matches
    if (this.choice >= out.length) this.choice = -1;
    return out;
  }

  _buildCtx(game, me) {
    const p = this.p;
    const c = this.c;
    const arena = game.arena;
    const rng = this.rng;
    c.h = p.step;
    c.N = Math.max(4, Math.round(p.horizon / p.step));
    c.H = c.N * c.h;
    c.commit = p.commit;
    c.m = me.mass;
    c.r = me.radius;
    c.accel = me.accel;
    c.drag = me.drag;
    c.kb = game.knock(me);
    c.n = 0;
    c.ids.length = 0;
    let n = 0;
    for (const b of game.balls) {
      if (b === me || b.state !== 'alive' || n >= MAXN) continue;
      const o = this.obs.get(b.id) || { ax: 0, ay: 0 };
      const nx = p.noise ? rng.gauss() * p.noise * 0.5 : 0;
      const ny = p.noise ? rng.gauss() * p.noise * 0.5 : 0;
      c.ox[n] = b.x + nx;
      c.oy[n] = b.y + ny;
      c.ovx[n] = b.vx + (p.velNoise ? rng.gauss() * p.velNoise * 0.5 : 0);
      c.ovy[n] = b.vy + (p.velNoise ? rng.gauss() * p.velNoise * 0.5 : 0);
      c.oax[n] = b.dashing || b.charging ? 0 : o.ax;
      c.oay[n] = b.dashing || b.charging ? 0 : o.ay;
      c.om[n] = b.mass;
      c.or[n] = b.radius;
      c.okb[n] = game.knock(b);
      c.odrag[n] = b.dashing ? 0 : b.aiming ? b.drag + TUNE.aimDrag : b.drag;
      c.oacc[n] = b.accel;
      c.oval[n] = 1 + (b.lives <= 1 ? 0.3 : 0) + (b.hasBY ? 0.2 : 0);
      c.othreat[n] = b.dashing ? 0 : 1;
      c.ids.push(b.id);
      n++;
    }
    c.n = n;
    // safe point
    if (arena.type === 'hole') {
      const ang = Math.atan2(me.y, me.x);
      const rr = (arena.holeAt(arena.time + 2) + arena.A) / 2;
      c.sx = Math.cos(ang) * rr;
      c.sy = Math.sin(ang) * rr;
    } else if (arena.type === 'hex') {
      let bs = -Infinity;
      c.sx = 0;
      c.sy = 0;
      for (const t of arena.tiles) {
        if (t.state !== 0) continue;
        const d = Math.hypot(t.x - me.x, t.y - me.y);
        if (d > 9) continue;
        const s = Math.min(arena.edgeDist(t.x, t.y, 1), 4) * 2 + t.integrity * 2 - d * 0.3 - (t.doomAt - arena.time < 5 ? 6 : 0);
        if (s > bs) {
          bs = s;
          c.sx = t.x;
          c.sy = t.y;
        }
      }
    } else {
      c.sx = 0;
      c.sy = 0;
    }
    // target
    c.ti = -1;
    c.pressure = 0;
    const retained = this.targetFocus * Math.exp(-Math.max(0, game.time - this.focusTime) / TUNE.botFocusTime);
    this.focusTime = game.time;
    let bestT = -Infinity;
    for (let j = 0; j < n; j++) {
      const d = Math.hypot(c.ox[j] - me.x, c.oy[j] - me.y);
      const m = arena.edgeDist(c.ox[j], c.oy[j]);
      const b = game.byId.get(c.ids[j]);
      const pressure = this._idlePressure(game, b);
      const current = b.id === this.targetId;
      const contact = me.touch[b.id];
      const combat = contact === undefined ? 0 : Math.exp(-Math.max(0, game.time - contact) / 4);
      const focus = b.protect > 0 ? 0 : Math.max(pressure, current ? retained : 0, current && this.targetFocus > 0 ? combat * 0.8 : 0);
      let v = 1.2 / (1 + d / 6) + (3 - clamp(m, 0, 6) / 2) * 0.25 + (b.damage / 100) * 0.3 + (b.lives <= 1 ? 0.2 : 0) + (b.hasBY ? 0.3 : 0);
      // A close, damaged rival at the rim is a better opportunity than a distant spectator.
      v += this._finishOpportunity(game, me, b) * 5 + focus * 2;
      if (b.protect > 0) v -= 0.4;
      if (current) v += 0.5;
      // Gumbel noise makes score differences change selection odds, not impose a cutoff.
      v -= 0.18 * Math.log(-Math.log(clamp(rng.next(), 1e-9, 1 - 1e-9)));
      if (v > bestT) {
        bestT = v;
        c.ti = j;
        c.pressure = focus;
      }
    }
    this.targetId = c.ti >= 0 ? c.ids[c.ti] : null;
    this.targetFocus = c.pressure;
    if (c.ti >= 0) {
      const e = arena.edgeDir(c.ox[c.ti], c.oy[c.ti]);
      c.tex = e[0];
      c.tey = e[1];
    }
    // obstacles: solid now or rising soon
    c.obst.length = 0;
    for (const o of game.obstacles) {
      if (o.solid || (o.phase === 'warn' && TUNE.obstWarn - o.t < c.H)) c.obst.push(o);
    }
    // threats: aim lines and dashes
    c.threats.length = 0;
    for (const b of game.balls) {
      if (b === me || b.state !== 'alive') continue;
      if (b.aiming) c.threats.push([b.x, b.y, b.aimX, b.aimY, b.radius + me.radius + 0.9, 1]);
      else if (b.dashing) {
        const s = Math.hypot(b.vx, b.vy) || 1;
        c.threats.push([b.x, b.y, b.vx / s, b.vy / s, b.radius + me.radius + 0.5, 2]);
      } else if (b.charging) {
        // A charging dash is telegraphed and its aim swings slowly: step out of the line.
        c.threats.push([b.x, b.y, b.boostDx, b.boostDy, b.radius + me.radius + 0.5, 2]);
      } else if (b.hasBY) {
        c.threats.push([b.x, b.y, 0, 0, 0, 0]);
      }
    }
    // power-up desire
    c.pu = false;
    if (game.powerup && !me.hasBY) {
      const pu = game.powerup;
      const dMe = Math.hypot(pu.x - me.x, pu.y - me.y);
      let dOther = Infinity;
      for (let j = 0; j < n; j++) dOther = Math.min(dOther, Math.hypot(pu.x - c.ox[j], pu.y - c.oy[j]));
      c.pu = true;
      c.pux = pu.x;
      c.puy = pu.y;
      c.puDesire = (dMe < dOther + 3 ? p.puDesire : p.puDesire * 0.3) * (pu.t > TUNE.byLifetime - 1 ? 0.2 : 1);
    }
    c.campCheck = arena.room() > TUNE.campMinRoom;
    c.campTime = me.campTime / TUNE.campGrace;
    c.hex = arena.type === 'hex';
    // Damaged bots value standing in the middle, where damage slowly heals.
    c.heal = game.settings.damage ? Math.min(2, me.damage / 100) : 0;
    c.half = arena.type === 'hole' ? arena.room() / 2 : arena.room();
    return c;
  }

  _idlePressure(game, target) {
    if (!game.settings.damage || target.state !== 'alive' || target.protect > 0) return 0;
    let alive = 0;
    let damage = 0;
    for (const b of game.balls) {
      if (b.state !== 'alive') continue;
      alive++;
      if (b !== target) damage += b.damage;
    }
    if (alive < 3) return 0;
    const gap = Math.max(0, damage / (alive - 1) - target.damage);
    const idle = (target.disengagedTime / TUNE.botIdleTime) ** 3;
    const lowDamage = 1 / (1 + (target.damage / TUNE.botIdleDamage) ** 2);
    return (idle / (1 + idle)) * lowDamage * gap / (gap + TUNE.botIdleDamageGap);
  }

  _finishOpportunity(game, me, target) {
    if (target.protect > 0) return 0;
    const distance = Math.hypot(target.x - me.x, target.y - me.y);
    const edge = Math.max(0, game.arena.edgeDist(target.x, target.y));
    return (target.damage / (target.damage + 50)) / (1 + (distance / 4) ** 4) / (1 + (edge / 2) ** 2);
  }

  _attackInterest(game, me, target) {
    const focus = target.id === this.targetId ? this.targetFocus : 0;
    return Math.max(this._idlePressure(game, target), focus) + this._finishOpportunity(game, me, target);
  }

  _rollout(game, me, c, ix, iy) {
    const arena = game.arena;
    const p = this.p;
    const W = this.w;
    const n = c.n;
    const { X, Y, VX, VY, fallen, touched } = c;
    for (let j = 0; j < n; j++) {
      X[j] = c.ox[j];
      Y[j] = c.oy[j];
      VX[j] = c.ovx[j];
      VY[j] = c.ovy[j];
      fallen[j] = -1;
      touched[j] = 0;
    }
    let x = me.x;
    let y = me.y;
    let vx = me.vx;
    let vy = me.vy;
    const h = c.h;
    const rest = 1 + BAL.restitution;
    let selfFall = -1;
    let picked = false;
    const pickR = c.r + TUNE.byPickupRadius;
    for (let s = 0; s < c.N; s++) {
      const t = (s + 1) * h;
      let ax;
      let ay;
      if (t <= c.commit) {
        ax = ix;
        ay = iy;
      } else if (c.hex) {
        // On hex floors the straight path to safety can cross gaps: just brake.
        const sp = Math.hypot(vx, vy);
        const k = sp > 1e-3 ? -Math.min(1, sp / 2) / sp : 0;
        ax = vx * k;
        ay = vy * k;
      } else {
        ax = (c.sx - x) * 0.3 - vx * 0.22;
        ay = (c.sy - y) * 0.3 - vy * 0.22;
        const l = Math.hypot(ax, ay);
        if (l > 1) {
          ax /= l;
          ay /= l;
        }
      }
      vx += (ax * c.accel - vx * c.drag) * h;
      vy += (ay * c.accel - vy * c.drag) * h;
      x += vx * h;
      y += vy * h;
      const decay = Math.exp(-t * 2);
      for (let j = 0; j < n; j++) {
        if (fallen[j] >= 0) continue;
        VX[j] += (c.oax[j] * decay - VX[j] * c.odrag[j]) * h;
        VY[j] += (c.oay[j] * decay - VY[j] * c.odrag[j]) * h;
        X[j] += VX[j] * h;
        Y[j] += VY[j] * h;
        const dx = X[j] - x;
        const dy = Y[j] - y;
        const rs = c.r + c.or[j];
        const d2 = dx * dx + dy * dy;
        if (d2 < rs * rs) {
          const d = Math.sqrt(d2) || 1e-6;
          const nx = dx / d;
          const ny = dy / d;
          const ima = 1 / c.m;
          const imb = 1 / c.om[j];
          const ov = rs - d;
          x -= (nx * ov * ima) / (ima + imb);
          y -= (ny * ov * ima) / (ima + imb);
          X[j] += (nx * ov * imb) / (ima + imb);
          Y[j] += (ny * ov * imb) / (ima + imb);
          const vrel = (vx - VX[j]) * nx + (vy - VY[j]) * ny;
          if (vrel > 0) {
            const J = (rest * vrel) / (ima + imb);
            vx -= nx * J * ima * c.kb;
            vy -= ny * J * ima * c.kb;
            VX[j] += nx * J * imb * c.okb[j];
            VY[j] += ny * J * imb * c.okb[j];
            touched[j] = 1;
          }
        }
      }
      for (let k = 0; k < c.obst.length; k++) {
        const o = c.obst[k];
        const dx = x - o.x;
        const dy = y - o.y;
        const rs = c.r + o.cr;
        const d2 = dx * dx + dy * dy;
        if (d2 < rs * rs) {
          const d = Math.sqrt(d2) || 1e-6;
          const nx = dx / d;
          const ny = dy / d;
          x = o.x + nx * rs;
          y = o.y + ny * rs;
          const vn = vx * nx + vy * ny;
          if (vn < 0) {
            vx -= 1.85 * vn * nx;
            vy -= 1.85 * vn * ny;
          }
        }
      }
      if (!arena.supportAtFuture(x, y, t)) {
        selfFall = t;
        break;
      }
      for (let j = 0; j < n; j++) {
        if (fallen[j] < 0 && !arena.supportAtFuture(X[j], Y[j], t)) fallen[j] = t;
      }
      if (c.pu && !picked) {
        const dx = x - c.pux;
        const dy = y - c.puy;
        if (dx * dx + dy * dy < pickR * pickR) picked = true;
      }
    }
    if (selfFall >= 0) return -W.fall * (2 - selfFall / c.H);

    let score = 0;
    const H = c.H;
    const m = arena.edgeDist(x, y, H);
    const e = arena.edgeDir(x, y, H);
    const vOut = Math.max(0, vx * e[0] + vy * e[1]);
    const margin = m - (vOut * vOut) / (2 * c.accel);
    const safety = p.safety;
    score += W.safe * safety * Math.min(margin, 3.5);
    if (margin < 0.5) score += W.danger * safety * (margin - 0.5);
    if (c.campCheck && arena.outerDist(x, y) < TUNE.campDist) score -= W.camp * (1 + c.campTime);
    if (c.heal > 0 && c.half > 0) score += W.center * c.heal * clamp(m / c.half, 0, 1);

    for (let j = 0; j < n; j++) {
      if (fallen[j] >= 0) {
        score += W.ko * c.oval[j] * (touched[j] ? 1 : 0.5);
        continue;
      }
      if (touched[j]) {
        const mj = arena.edgeDist(X[j], Y[j], H);
        const ej = arena.edgeDir(X[j], Y[j], H);
        const vo = Math.max(0, VX[j] * ej[0] + VY[j] * ej[1]);
        const mg = mj - (vo * vo) / (2 * c.oacc[j]);
        score += W.push * p.aggression * (3 - clamp(mg, -3, 3));
      }
      // threat: an opponent lined up behind me toward my nearest edge
      if (c.othreat[j] && margin < 5) {
        const dx = x - X[j];
        const dy = y - Y[j];
        const dj = Math.hypot(dx, dy);
        if (dj < 7 && dj > 1e-3) {
          const align = (dx * e[0] + dy * e[1]) / dj;
          if (align > 0.3) {
            const closing = Math.max(0, (VX[j] * dx + VY[j] * dy) / dj - (vx * dx + vy * dy) / dj);
            score -= W.threat * p.threat * (align - 0.3) * ((5 - margin) / 5) * (c.om[j] / c.m) * (1 - dj / 7) * (1 + closing / 8) * 4;
          }
        }
      }
    }

    const ti = c.ti;
    if (ti >= 0 && fallen[ti] < 0) {
      const px = X[ti] - c.tex * (c.r + c.or[ti] + 0.6);
      const py = Y[ti] - c.tey * (c.r + c.or[ti] + 0.6);
      const dist = Math.hypot(x - px, y - py);
      score -= W.approach * p.aggression * (1 + c.pressure * 3) * dist;
      if (dist < 5) {
        const rel = (vx - VX[ti]) * c.tex + (vy - VY[ti]) * c.tey;
        score += W.ram * p.aggression * (clamp(rel, 0, 14) / 14) * (1 - dist / 5);
      }
    }

    if (c.pu) {
      score -= W.pu * c.puDesire * Math.hypot(x - c.pux, y - c.puy);
      if (picked) score += W.pick * c.puDesire;
    }

    for (let k = 0; k < c.threats.length; k++) {
      const th = c.threats[k];
      if (!th[5]) continue;
      const rx = x - th[0];
      const ry = y - th[1];
      const along = rx * th[2] + ry * th[3];
      if (along <= 0) continue;
      const perp = Math.abs(rx * th[3] - ry * th[2]);
      if (perp < th[4]) score -= W.dodge * p.dodge * (1 - perp / th[4]) * th[5];
    }

    if (c.hex) {
      const i = arena.tileAt(x, y);
      if (i >= 0) {
        const tt = arena.tiles[i];
        if (tt.integrity < 0.55) score -= W.tile * (0.55 - tt.integrity) * (vx * vx + vy * vy < 9 ? 2 : 1) * 4;
      }
    }
    return score;
  }

  // ---------------------------------------------------------------- Dash / Dodge
  _request(me, kind, dx, dy) {
    me.input[kind] = true;
    me.input.rdx = dx;
    me.input.rdy = dy;
  }

  _considerDash(game, me) {
    const p = this.p;
    if (!p.dashUse || me.dashCd > 0 || me.charging || me.boostT > 0 || me.dodgeT > 0 || me.dashing || me.aiming || me.hasBY) return;
    if (!this.rng.chance(0.3)) return;
    const arena = game.arena;
    // Charging leaves the bot frozen and cancellable, so only plan it when nobody is close enough to interrupt.
    const wantCharge = p.chargeMax > 0 && this.rng.chance(p.chargeUse) && this._safeToCharge(game, me);
    const goal = wantCharge ? this.rng.range(0.4, 1) * p.chargeMax : 0;
    // A charged dash goes proportionally further.
    const reach = me.speed * me.dashAdj * game.settings.dashSpeed * TUNE.dashTime * (goal > 0 ? dashPower(game.settings, goal) : 1);
    let best = null;
    let bestV = 0;
    for (const t of game.balls) {
      if (t === me || t.state !== 'alive' || t.protect > 0) continue;
      const still = goal <= 0 || Math.hypot(t.vx, t.vy) < 5;
      const lead = (still ? Math.max(goal, TUNE.dashCharge) : TUNE.dashCharge) + 0.12;
      const tx = t.x + t.vx * lead - me.x;
      const ty = t.y + t.vy * lead - me.y;
      const d = Math.hypot(tx, ty);
      if (d < me.radius + t.radius + 0.3 || d > reach + 0.5) continue;
      const ux = tx / d;
      const uy = ty / d;
      // A miss must not carry us over the rim, and the victim should be at risk.
      const over = Math.max(d + 2.2, reach * 0.9);
      if (!arena.supportAtFuture(me.x + ux * over, me.y + uy * over, 0.7) || arena.edgeDist(me.x + ux * over, me.y + uy * over) < 0.8) continue;
      let v = 0.4 + t.damage / 200 + (arena.edgeDist(t.x, t.y) < 4 ? 0.5 : 0) - (t.dodgeCd <= 0 ? 0.2 * (1 - p.dashUse) : 0);
      if (t.hasBY) v += 0.25;
      v += this._attackInterest(game, me, t);
      if (v > bestV) {
        bestV = v;
        best = { dx: ux, dy: uy, id: t.id, goal: still ? goal : 0 };
      }
    }
    if (!best || bestV * p.dashUse <= 0.38) return;
    this._request(me, 'dashReq', best.dx, best.dy);
    this.ax = best.dx;
    this.ay = best.dy;
    this.dashTarget = best.id;
    this.dashGoal = best.goal;
    this.dashHold = best.goal > TUNE.dashCharge;
  }

  _safeToCharge(game, me) {
    for (const o of game.balls) {
      if (o === me || o.state !== 'alive') continue;
      if (o.aiming || o.hasBY || o.dashing || o.boostT > 0 || o.charging) return false;
      const ox = me.x - o.x;
      const oy = me.y - o.y;
      const d = Math.hypot(ox, oy) || 1;
      const closing = (o.vx * ox + o.vy * oy) / d;
      if (d < 2.4 + o.radius || (d < 6 && closing > 4)) return false;
    }
    return true;
  }

  // While a held charge builds: keep the aim on the target and release once charged and lined up.
  _chargeDash(game, me) {
    if (!this.dashHold) return;
    const t = game.byId.get(this.dashTarget);
    let release = !t || t.state !== 'alive';
    if (!release) {
      const lead = 0.3;
      const dx = t.x + t.vx * lead - me.x;
      const dy = t.y + t.vy * lead - me.y;
      const l = Math.hypot(dx, dy) || 1;
      this.ax = dx / l;
      this.ay = dy / l;
      const aligned = me.boostDx * this.ax + me.boostDy * this.ay > 0.96;
      if (me.dashChargeT >= this.dashGoal && (aligned || me.dashChargeT > this.dashGoal + 0.7)) release = true;
      // Somebody is rushing us: launch now rather than wait to be cancelled.
      for (const o of game.balls) {
        if (o === me || o.state !== 'alive') continue;
        const ox = me.x - o.x;
        const oy = me.y - o.y;
        const od = Math.hypot(ox, oy) || 1;
        if (od < 3.5 + o.radius && (o.vx * ox + o.vy * oy) / od > 4) release = true;
      }
    }
    if (release) this.dashHold = false;
  }

  _considerEvade(game, me, dt) {
    const p = this.p;
    if (!p.evade || me.state !== 'alive' || game.phase !== 'play') return;
    if (me.dodgeCd > 0 || me.dodgeT > 0 || me.dashing || me.charging) return;
    this.evadeLock = Math.max(0, (this.evadeLock || 0) - dt);
    if (this.evadeLock > 0) return;
    const arena = game.arena;
    const reach = me.speed * game.settings.dodgeSpeed * TUNE.dodgeTime;
    // Sidestep a fast ball (Baba Yaga shot or dash) that is about to hit us.
    for (const o of game.balls) {
      if (o === me || o.state !== 'alive' || !(o.dashing || o.boostT > 0)) continue;
      const s = Math.hypot(o.vx, o.vy);
      if (s < 8) continue;
      const ux = o.vx / s;
      const uy = o.vy / s;
      const rx = me.x - o.x;
      const ry = me.y - o.y;
      const along = rx * ux + ry * uy;
      const perp = rx * uy - ry * ux;
      const rs = o.radius + me.radius;
      const eta = (along - rs) / s;
      if (along <= 0 || eta > 0.2 || eta < 0.02 || Math.abs(perp) > rs + 0.4) continue;
      this.evadeLock = 0.6;
      if (!this.rng.chance(p.evade)) return;
      let side = perp >= 0 ? 1 : -1;
      if (Math.abs(perp) < 0.2) side = arena.edgeDist(me.x + uy * reach, me.y - ux * reach) > arena.edgeDist(me.x - uy * reach, me.y + ux * reach) ? 1 : -1;
      if (arena.edgeDist(me.x + side * uy * reach, me.y - side * ux * reach) < 0.6) side = -side;
      this._request(me, 'dodgeReq', side * uy, -side * ux);
      return;
    }
    // Emergency brake: dodging kills all momentum, so use it when sliding toward the void.
    const sp = Math.hypot(me.vx, me.vy);
    if (sp > 5 && p.evade >= 0.4 && me.landGuard <= 0) {
      const k = 0.85 / me.drag;
      if (!arena.supportAtFuture(me.x + me.vx * k, me.y + me.vy * k, 0.5) && arena.edgeDist(me.x, me.y) < 3.5) {
        this.evadeLock = 0.6;
        if (!this.rng.chance(p.evade)) return;
        const e = arena.edgeDir(me.x, me.y);
        this._request(me, 'dodgeReq', -e[0], -e[1]);
      }
    }
  }

  // ---------------------------------------------------------------- Baba Yaga
  _evalShot(game, me, target) {
    const arena = game.arena;
    const u = me.speed * TUNE.bySpeedMult;
    const Dx = target.x - me.x;
    const Dy = target.y - me.y;
    const a = target.vx * target.vx + target.vy * target.vy - u * u;
    const b = 2 * (Dx * target.vx + Dy * target.vy);
    const cc = Dx * Dx + Dy * Dy;
    const disc = b * b - 4 * a * cc;
    if (a >= 0 || disc < 0) return null;
    const tau = (-b - Math.sqrt(disc)) / (2 * a);
    if (!(tau > 0) || tau > 1.3) return null;
    const ix = target.x + target.vx * tau;
    const iy = target.y + target.vy * tau;
    const dl = Math.hypot(ix - me.x, iy - me.y) || 1;
    const dx = (ix - me.x) / dl;
    const dy = (iy - me.y) / dl;
    // path must stay on the floor and clear of obstacles / other balls
    for (let s = 0.6; s < dl - target.radius; s += 0.6) {
      const px = me.x + dx * s;
      const py = me.y + dy * s;
      if (!arena.supportAtFuture(px, py, s / u + 0.3)) return null;
    }
    for (const o of game.obstacles) {
      if (!o.solid && o.phase !== 'warn') continue;
      if (segDist(me.x, me.y, ix, iy, o.x, o.y) < o.cr + me.radius) return null;
    }
    for (const o of game.balls) {
      if (o === me || o === target || o.state !== 'alive') continue;
      const along = (o.x - me.x) * dx + (o.y - me.y) * dy;
      if (along > 0 && along < dl && Math.abs((o.x - me.x) * dy - (o.y - me.y) * dx) < o.radius + me.radius) return null;
    }
    const react = Math.max(0, tau - 0.12);
    const evade = 0.5 * target.accel * react * react;
    const pHit = clamp(1 - evade / (me.radius + target.radius), 0, 1);
    // KO estimate: knockback distance vs. distance to edge along the shot
    const kv = byImpactSpeed(game.settings, me, target, Math.max(1, knockback(target.damage))) + Math.max(0, target.vx * dx + target.vy * dy);
    const cD = target.drag;
    const aT = target.accel;
    const travel = kv / cD - (aT / (cD * cD)) * Math.log(1 + (cD * kv) / aT);
    let edge = 0;
    for (; edge < 40; edge += 0.5) {
      if (!arena.supportAtFuture(ix + dx * edge, iy + dy * edge, tau + 0.4)) break;
    }
    const koP = clamp((travel - edge) / 3 + 0.5, 0, 1);
    // A miss no longer sends the shooter over the rim (it halts at the edge), so it costs little.
    const ev = pHit * (koP + 0.2 + this._attackInterest(game, me, target) * 0.6) - (1 - pHit) * 0.25;
    return { ev, dx, dy, tau, pHit, koP, id: target.id };
  }

  _considerShot(game, me) {
    const p = this.p;
    let best = null;
    for (const t of game.balls) {
      if (t === me || t.state !== 'alive') continue;
      const s = this._evalShot(game, me, t);
      if (s && (!best || s.ev > best.ev)) best = s;
    }
    const urgency = me.byHeld > TUNE.byHoldTime - 2.5 ? 0.5 : 0;
    if (best && best.ev > p.byThreshold - urgency) {
      this.aimPlan = best;
      this.act = true;
      this.aimClock = 0;
      this.aimRelease = this.rng.range(...p.aimDelay);
      this.aimErr = p.aimNoise ? this.rng.gauss() * p.aimNoise : 0;
      this._setAim(best.dx, best.dy);
    }
  }

  _trackAim(game, me) {
    const t = game.byId.get(this.aimPlan.id);
    let s = t && t.state === 'alive' ? this._evalShot(game, me, t) : null;
    if (!s || s.ev < this.p.byThreshold - 0.6) {
      // Look for a better target while still aiming
      let best = s;
      for (const o of game.balls) {
        if (o === me || o.state !== 'alive') continue;
        const e = this._evalShot(game, me, o);
        if (e && (!best || e.ev > best.ev)) best = e;
      }
      s = best;
      if (s) this.aimPlan = s;
      if (!s || s.ev < this.p.byThreshold - 0.6) {
        // Delay the release while there is still time before auto-fire.
        if (me.aimTime < TUNE.byMaxAim - 0.4) this.aimRelease = Math.max(this.aimRelease, this.aimClock + 0.1);
      }
    }
    if (s) this._setAim(s.dx, s.dy);
  }

  _setAim(dx, dy) {
    const e = this.aimErr || 0;
    const c = Math.cos(e);
    const s = Math.sin(e);
    this.ax = dx * c - dy * s;
    this.ay = dx * s + dy * c;
  }
}

function norm(x, y) {
  const l = Math.hypot(x, y);
  return l > 1e-6 ? [x / l, y / l] : [0, 0];
}

function segDist(ax, ay, bx, by, px, py) {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy || 1;
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / l2, 0, 1);
  return Math.hypot(ax + vx * t - px, ay + vy * t - py);
}

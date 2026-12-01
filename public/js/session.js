// Game sessions: LocalSession runs the engine in the browser; NetSession interpolates server snapshots.
import { Game, STATE_CODES, PHASE_CODES, OBST_PHASES, FLAG } from '../shared/engine.js';
import { Arena } from '../shared/arena.js';
import { RNG } from '../shared/rng.js';
import { DT, TUNE, colorHex, ballStats, dashPower, dashChargeFrac, dashChargeLevel } from '../shared/config.js';

function makeView(settings, arena, meId) {
  return {
    arena,
    balls: [],
    powerup: null,
    obstacles: [],
    phase: 'countdown',
    countdown: 3,
    playTime: 0,
    meId,
    damageOn: settings.damage,
    lives: settings.lives,
    settings,
    dt: 0.016,
    winner: null,
  };
}

const SKIP_BUDGET_MS = 12;
const IDLE = { mx: 0, my: 0, act: false, ax: 0, ay: 0 };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class LocalSession {
  constructor({ settings, players, meId, seed }) {
    this.kind = 'local';
    this.game = new Game({ settings, players, seed });
    this.meId = meId;
    this.acc = 0;
    this.speed = 1;
    this.skipping = false;
    this.paused = false;
    this.prev = new Map();
    this.view = makeView(settings, this.game.arena, meId);
    this.onEvent = null;
    this.lastInput = { mx: 0, my: 0, act: false, ax: 0, ay: 0 };
    this._build(1);
  }

  setInput(inp) {
    // dash/dodge are one-shot presses: keep them latched until a simulation step consumes them.
    const dash = inp.dash || this.lastInput.dash;
    const dodge = inp.dodge || this.lastInput.dodge;
    this.lastInput = { ...inp, dash, dodge };
  }

  update(dt) {
    this.view.dt = dt;
    if (this.paused) {
      this.lastInput = { ...this.lastInput, dash: false, dodge: false };
      return this.view;
    }
    const g = this.game;
    if (this.skipping) {
      // Fast-forward to the end of the match within a per-frame time budget; only eliminations are reported.
      const t0 = now();
      while (!g.finished && now() - t0 < SKIP_BUDGET_MS) {
        for (let i = 0; i < 20 && !g.finished; i++) {
          g.setInput(this.meId, IDLE);
          g.step(DT);
          const evs = g.drainEvents();
          if (this.onEvent) for (const e of evs) if (e.type === 'elim') this.onEvent(e, this.view);
        }
      }
      this.prev.clear();
      this._build(1);
      return this.view;
    }
    this.acc = Math.min(this.acc + dt * this.speed, 0.25 * this.speed);
    while (this.acc >= DT) {
      for (const b of g.balls) {
        let p = this.prev.get(b.id);
        if (!p) this.prev.set(b.id, (p = {}));
        p.x = b.x;
        p.y = b.y;
        p.z = b.z;
      }
      g.setInput(this.meId, this.lastInput);
      if (this.lastInput.dash || this.lastInput.dodge) this.lastInput = { ...this.lastInput, dash: false, dodge: false };
      g.step(DT);
      this.acc -= DT;
      const evs = g.drainEvents();
      if (this.onEvent) for (const e of evs) this.onEvent(e, this.view);
    }
    this._build(this.acc / DT);
    return this.view;
  }

  _build(alpha) {
    const g = this.game;
    const v = this.view;
    v.phase = g.phase;
    v.countdown = g.countdown;
    v.playTime = g.playTime;
    v.winner = g.winner;
    v.powerup = g.powerup;
    v.obstacles = g.obstacles;
    v.balls.length = 0;
    for (const b of g.balls) {
      const p = this.prev.get(b.id);
      const k = p && Math.hypot(b.x - p.x, b.y - p.y) < 4 ? alpha : 1;
      v.balls.push({
        id: b.id,
        name: b.name,
        colorHex: colorHex(b.color),
        color: b.color,
        weight: b.weight,
        radius: b.radius,
        bot: b.bot,
        x: p ? p.x + (b.x - p.x) * k : b.x,
        y: p ? p.y + (b.y - p.y) * k : b.y,
        z: p ? p.z + (b.z - p.z) * k : b.z,
        vx: b.vx,
        vy: b.vy,
        state: b.state,
        damage: b.damage,
        lives: b.lives,
        hasBY: b.hasBY,
        aiming: b.aiming,
        aimAngle: Math.atan2(b.aimY, b.aimX),
        aimTime: b.aimTime,
        byHeld: b.byHeld,
        dashing: b.dashing,
        boosting: b.boostT > 0,
        dodging: b.dodgeT > 0,
        charging: b.charging,
        chargeAngle: Math.atan2(b.boostDy, b.boostDx),
        chargeT: b.dashChargeT,
        chargeFrac: b.charging ? dashChargeFrac(this.game.settings, b.dashChargeT) : 0,
        chargeLevel: b.charging ? dashChargeLevel(this.game.settings, b.dashChargeT) : 0,
        chargePower: b.charging ? dashPower(this.game.settings, b.dashChargeT) : 1,
        dashCd: b.dashCd,
        dashCdMax: this.game.settings.dashCooldown * b.dashCdMult,
        dodgeCd: b.dodgeCd,
        dodgeCdMax: this.game.settings.dodgeCooldown,
        protect: b.protect > 0,
        camping: b.camping,
        takeover: !!b.takeover,
        dropping: b.state === 'entering' && !!(b.entry && b.entry.drop),
        entry: b.entry,
      });
    }
  }

  get finished() {
    return this.game.finished;
  }
  results() {
    return this.game.results();
  }
  destroy() {}
}

export class NetSession {
  constructor({ init, meId, net }) {
    this.kind = 'net';
    this.net = net;
    this.meId = meId;
    this.settings = init.settings;
    this.arena = new Arena(this.settings, new RNG(init.seed));
    this.players = new Map(
      init.players.map((p) => [
        p.id,
        { ...p, colorHex: colorHex(p.color), radius: ballStats(p.weight).radius, dashCdMax: this.settings.dashCooldown * ballStats(p.weight).dashCd },
      ]),
    );
    this.view = makeView(this.settings, this.arena, meId);
    this.snaps = [];
    this.offset = null;
    this.delay = 0.1;
    this.events = [];
    this.onEvent = null;
    this.lastSent = 0;
    this.lastKey = '';
    this.ended = false;
    this.paused = false;
    this.speed = 1;
  }

  onSnapshot(s, ev, recvMs) {
    const balls = new Map();
    for (const b of s.b) {
      balls.set(b[0], {
        x: b[1],
        y: b[2],
        z: b[3],
        vx: b[4],
        vy: b[5],
        state: STATE_CODES[b[6]],
        damage: b[7],
        lives: b[8],
        flags: b[9],
        aim: b[10],
        aimT: b[11],
        dashCd: b[12] || 0,
        dodgeCd: b[13] || 0,
      });
    }
    const snap = { t: s.t, phase: PHASE_CODES[s.ph], cd: s.cd, pt: s.pt, balls, a: s.a, pu: s.pu, o: s.o, w: s.w };
    if (s.a && s.a.t) this.arena.decodeTiles(s.a.t);
    if (this.snaps.length && s.t <= this.snaps[this.snaps.length - 1].t) this.snaps.length = 0;
    this.snaps.push(snap);
    while (this.snaps.length > 40) this.snaps.shift();
    const sample = s.t - recvMs / 1000;
    if (this.offset === null || Math.abs(sample - this.offset) > 1) this.offset = sample;
    else if (sample > this.offset) this.offset += (sample - this.offset) * 0.25;
    else this.offset += (sample - this.offset) * 0.02;
    if (ev && ev.length) for (const e of ev) this.events.push(e);
  }

  setInput(inp) {
    const now = performance.now();
    const q = (v) => Math.round(v * 100) / 100;
    // One-shot presses are held back until a message actually goes out, so throttling never drops them.
    if (inp.dash) this.pendDash = true;
    if (inp.dodge) this.pendDodge = true;
    const held = inp.dashHeld ? 1 : 0;
    // Starting or releasing a charge matters to the millisecond, so those messages skip the throttle.
    const urgent = this.pendDash || this.pendDodge || held !== (this.lastHeld || 0);
    const msg = { type: 'in', mx: q(inp.mx), my: q(inp.my), act: inp.act ? 1 : 0, ax: q(inp.ax), ay: q(inp.ay) };
    if (held) msg.dashHeld = 1;
    if (urgent) {
      if (this.pendDash) msg.dash = 1;
      if (this.pendDodge) msg.dodge = 1;
    } else {
      const key = `${msg.mx},${msg.my},${msg.act},${msg.ax},${msg.ay},${held}`;
      if (key === this.lastKey && now - this.lastSent < 120) return;
      if (now - this.lastSent < 30 && msg.act === (this.lastAct ? 1 : 0)) return;
      this.lastKey = key;
    }
    this.pendDash = this.pendDodge = false;
    this.lastSent = now;
    this.lastAct = !!msg.act;
    this.lastHeld = held;
    this.net.send(msg);
  }

  update(dt) {
    const v = this.view;
    v.dt = dt;
    if (!this.snaps.length) return v;
    const now = performance.now() / 1000;
    let rt = now + this.offset - this.delay;
    const newest = this.snaps[this.snaps.length - 1];
    if (rt > newest.t + 0.05) this.delay = Math.min(0.3, this.delay + 0.004);
    else if (this.snaps.length > 2 && rt < this.snaps[this.snaps.length - 3].t) this.delay = Math.max(0.07, this.delay - 0.001);
    let a = this.snaps[0];
    let b = null;
    for (let i = 0; i < this.snaps.length; i++) {
      if (this.snaps[i].t <= rt) a = this.snaps[i];
      else {
        b = this.snaps[i];
        break;
      }
    }
    if (rt < a.t) rt = a.t;
    let k = 0;
    if (b) k = Math.min(1, Math.max(0, (rt - a.t) / (b.t - a.t || 1)));
    const ext = b ? 0 : Math.min(0.1, rt - a.t);
    // drop old snapshots
    while (this.snaps.length > 3 && this.snaps[1].t < rt - 0.2) this.snaps.shift();

    v.phase = a.phase;
    v.countdown = b ? a.cd + (b.cd - a.cd) * k : a.cd;
    v.playTime = a.pt;
    v.winner = a.w;
    // arena
    const A = this.arena;
    if (A.type !== 'hex' && a.a) {
      const o = b && b.a ? a.a.o + (b.a.o - a.a.o) * k : a.a.o;
      const h = b && b.a ? a.a.h + (b.a.h - a.a.h) * k : a.a.h;
      A.applyDyn({ ...a.a, o, h });
    } else if (a.a) A.suddenDeath = !!a.a.sd;
    // balls
    v.balls.length = 0;
    for (const [id, sa] of a.balls) {
      const p = this.players.get(id);
      if (!p) continue;
      const sb = b ? b.balls.get(id) : null;
      const teleport = sb && Math.hypot(sb.x - sa.x, sb.y - sa.y) > 6;
      const kk = sb && !teleport ? k : 0;
      const lerp = (x, y) => x + (y - x) * kk;
      const f = sa.flags;
      const charging = !!(f & FLAG.CHARGE);
      const chargeT = charging ? (sb && sb.flags & FLAG.CHARGE ? lerp(sa.aimT, sb.aimT) : sa.aimT) : 0;
      v.balls.push({
        id,
        name: p.name,
        colorHex: p.colorHex,
        color: p.color,
        weight: p.weight,
        radius: p.radius,
        bot: p.bot,
        x: sb ? lerp(sa.x, sb.x) : sa.x + sa.vx * ext,
        y: sb ? lerp(sa.y, sb.y) : sa.y + sa.vy * ext,
        z: sb ? lerp(sa.z, sb.z) : sa.z,
        vx: sa.vx,
        vy: sa.vy,
        state: sa.state,
        damage: sa.damage,
        lives: sa.lives,
        hasBY: !!(f & FLAG.BY),
        aiming: !!(f & FLAG.AIM),
        aimAngle: sb && sb.flags & FLAG.AIM ? lerpAngle(sa.aim, sb.aim, kk) : sa.aim,
        aimTime: f & FLAG.CHARGE ? 0 : sa.aimT,
        byHeld: f & FLAG.CHARGE ? 0 : sa.aimT,
        dashing: !!(f & FLAG.DASH),
        boosting: !!(f & FLAG.BOOST),
        dodging: !!(f & FLAG.DODGE),
        charging,
        chargeAngle: charging && sb && sb.flags & FLAG.CHARGE ? lerpAngle(sa.aim, sb.aim, kk) : sa.aim,
        chargeT,
        chargeFrac: charging ? dashChargeFrac(this.settings, chargeT) : 0,
        chargeLevel: charging ? dashChargeLevel(this.settings, chargeT) : 0,
        chargePower: charging ? dashPower(this.settings, chargeT) : 1,
        dashCd: sa.dashCd,
        dashCdMax: p.dashCdMax,
        dodgeCd: sa.dodgeCd,
        dodgeCdMax: this.settings.dodgeCooldown,
        protect: !!(f & FLAG.PROTECT),
        camping: !!(f & FLAG.CAMP),
        takeover: !!(f & FLAG.TAKEOVER),
        dropping: !!(f & FLAG.DROP),
        entry: null,
      });
    }
    v.powerup = a.pu ? { x: a.pu[0], y: a.pu[1], t: a.pu[2] } : null;
    v.obstacles = (a.o || []).map((o) => ({
      id: o[0],
      x: o[1],
      y: o[2],
      r: o[3],
      sides: o[4],
      rot: o[5],
      phase: OBST_PHASES[o[6]],
      t: o[7] + (b ? (b.t - a.t) * k : 0),
      life: o[8],
    }));
    // events in time order
    if (this.events.length && this.onEvent) {
      const due = [];
      this.events = this.events.filter((e) => {
        if (e.t <= rt + 0.02) {
          due.push(e);
          return false;
        }
        return true;
      });
      for (const e of due) this.onEvent(e, v);
    }
    return v;
  }

  get finished() {
    return this.ended;
  }
  destroy() {}
}

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export { TUNE };

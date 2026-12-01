// WickSumo simulation engine. Runs identically in the browser (vs bots) and on the server (multiplayer).
import { DT, SUBSTEPS, GRAVITY, TUNE, BAL, ballStats, knockback, dashPower, dashDuration, byImpactSpeed, matchTimeLimit } from './config.js';
import { Arena } from './arena.js';
import { RNG } from './rng.js';
import { BotBrain } from './bot.js';

const TAU = Math.PI * 2;
export const STATE_CODES = ['staged', 'entering', 'alive', 'falling', 'dead', 'out'];
export const PHASE_CODES = ['countdown', 'play', 'over'];
export const OBST_PHASES = ['warn', 'rise', 'up', 'sink'];
export const FLAG = { BY: 1, AIM: 2, DASH: 4, PROTECT: 8, CAMP: 16, TAKEOVER: 32, BOOST: 64, DODGE: 128, CHARGE: 256, DROP: 512 };

const r2 = (v) => Math.round(v * 100) / 100;
const newInput = () => ({ mx: 0, my: 0, act: false, ax: 0, ay: 0, dashReq: false, dashHeld: false, dodgeReq: false, rdx: 0, rdy: 0 });
const r1 = (v) => Math.round(v * 10) / 10;

export class Game {
  constructor({ settings, players, seed = (Math.random() * 2 ** 31) | 0, countdown = 3 }) {
    this.settings = settings;
    this.seed = seed;
    this.rng = new RNG(seed);
    this.arena = new Arena(settings, this.rng);
    this.time = 0;
    this.playTime = 0;
    this.phase = 'countdown';
    this.countdown = countdown;
    this.events = [];
    this.powerup = null;
    this.puTimer = settings.byFreq > 0 ? this.rng.range(...TUNE.byFirstSpawn) : Infinity;
    this.obstacles = [];
    this.obstTimer = this.rng.range(4, 8);
    this.nextObstId = 1;
    this.winner = null;
    this.draw = false;
    this.overTime = 0;
    this.finished = false;
    this.balls = players.map((p, i) => this._makeBall(p, i));
    this.byId = new Map(this.balls.map((b) => [b.id, b]));
    this.brains = new Map();
    this.balls.forEach((b, i) => {
      if (b.bot) this.brains.set(b.id, new BotBrain(b.bot, (seed + 7919 * (i + 1)) >>> 0, players[i].botCfg || null));
    });
    this._stage();
  }

  _makeBall(p, i) {
    const st = ballStats(p.weight);
    return {
      id: p.id,
      name: p.name,
      color: p.color,
      weight: p.weight,
      bot: p.bot || null,
      takeover: null,
      mass: st.mass,
      radius: st.radius,
      speed: st.speed,
      dashAdj: st.dashAdj,
      dashCdMult: st.dashCd,
      drag: st.drag,
      accel: st.accel,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      state: 'staged',
      lives: this.settings.lives,
      damage: this.settings.damage ? 0 : TUNE.fixedDamage,
      input: newInput(),
      prevAct: false,
      faceX: 0,
      faceY: 1,
      hasBY: false,
      byHeld: 0,
      aiming: false,
      aimTime: 0,
      aimX: 0,
      aimY: 1,
      dashing: false,
      dashTime: 0,
      charging: false, // holding (or finishing a tap of) the dash button: frozen in place, aim swinging slowly
      dashChargeT: 0, // seconds charged so far
      dashFrozen: false, // cleared when a tapped dash is knocked back during its minimum delay
      dashReleased: false, // button no longer held: the dash launches as soon as the minimum delay is over
      dashOver: 0, // time spent at a full charge
      dashPower: 1, // damage/knockback multiplier of the dash currently being launched
      boostT: 0,
      boostDur: TUNE.dashTime,
      boostDy: 0,
      boostSpeed: 0,
      dodgeT: 0,
      dodgeLast: false,
      dodgeDx: 0,
      dodgeDy: 0,
      dashCd: 0,
      dodgeCd: 0,
      landGuard: 0,
      lastHitBy: null,
      lastHitTime: -99,
      touch: {}, // ball id -> game time this ball was last in contact with it
      campTime: 0,
      camping: false,
      disengagedTime: 0,
      protect: 0,
      timer: 0,
      fallStart: 0,
      entry: null,
      slot: i,
      stats: { kos: 0, falls: 0, selfKOs: 0, hits: 0, byShots: 0, byHits: 0, dashes: 0, dashHits: 0, dodges: 0, maxDamage: 0, dmgGiven: 0, dmgTaken: 0, dist: 0, place: 0, elimKey: 0 },
    };
  }

  emit(e) {
    e.t = this.time;
    this.events.push(e);
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ---------- staging / entry ----------
  _stage() {
    const n = this.balls.length;
    const base = -Math.PI / 2;
    this.balls.forEach((b, i) => {
      const a = base + (i / n) * TAU;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      const rim = this.arena.rimAlong(dx, dy);
      let land = [dx * (rim - 3.4), dy * (rim - 3.4)];
      if (!this.arena.supportAt(land[0], land[1]) || this.arena.edgeDist(land[0], land[1]) < 1) land = this.arena.nearestSafe(land[0], land[1]);
      this._prepareEntry(b, land, dx, dy);
      b.state = 'staged';
      b.x = b.entry.sx;
      b.y = b.entry.sy;
      b.z = b.entry.sz;
    });
  }

  _prepareEntry(b, land, dx, dy) {
    if (dx === undefined) {
      const l = Math.hypot(land[0], land[1]);
      if (l < 0.5) {
        const a = this.rng.next() * TAU;
        dx = Math.cos(a);
        dy = Math.sin(a);
      } else {
        dx = land[0] / l;
        dy = land[1] / l;
      }
    }
    // Launch from just outside the rim (or from up to 7.5 units back for deep landing spots).
    const rim = this.arena.rimAlong(dx, dy);
    const along = land[0] * dx + land[1] * dy;
    const back = Math.min(Math.max(2, rim - along + 2.6), 7.5);
    const sx = land[0] + dx * back;
    const sy = land[1] + dy * back;
    const dist = Math.hypot(land[0] - sx, land[1] - sy);
    const dur = Math.max(TUNE.entrySpeedTime, dist / 9.5);
    b.entry = { sx, sy, sz: TUNE.entryHeight, tx: land[0], ty: land[1], t: 0, dur };
  }

  _go() {
    this.phase = 'play';
    this.countdown = 0;
    this.emit({ type: 'go' });
    for (const b of this.balls) {
      b.state = 'entering';
      b.entry.t = 0;
    }
  }

  _respawn(b) {
    const avoid = [];
    for (const o of this.balls) if (o !== b && (o.state === 'alive' || o.state === 'entering')) avoid.push([o.x, o.y]);
    for (const ob of this.obstacles) avoid.push([ob.x, ob.y]);
    const land = this.arena.safePoint(this.rng, avoid, 3);
    if (this.settings.respawn === 'drop') {
      // Fall straight down from above; the player can steer the landing spot while dropping.
      b.entry = { drop: true, sx: land[0], sy: land[1], sz: TUNE.dropHeight, tx: land[0], ty: land[1], t: 0, dur: TUNE.dropTime };
    } else this._prepareEntry(b, land);
    b.state = 'entering';
    b.x = b.entry.sx;
    b.y = b.entry.sy;
    b.z = b.entry.sz;
    b.vx = b.vy = b.vz = 0;
    b.dashCd = b.dodgeCd = 0;
    this._clearCharge(b);
    b.boostT = b.dodgeT = 0;
    b.damage = this.settings.damage ? 0 : TUNE.fixedDamage;
    b.campTime = 0;
    b.camping = false;
    b.disengagedTime = 0;
    this.emit({ type: 'spawn', id: b.id });
  }

  // ---------- public control ----------
  setInput(id, inp) {
    const b = this.byId.get(id);
    if (!b || b.bot || b.takeover) return;
    const mx = Number(inp.mx) || 0;
    const my = Number(inp.my) || 0;
    const l = Math.hypot(mx, my);
    const s = l > 1 ? 1 / l : 1;
    b.input.mx = mx * s;
    b.input.my = my * s;
    b.input.act = !!inp.act;
    // Dash/dodge presses are one-shot requests, consumed by the next simulation step; dashHeld is the live button state.
    if (inp.dash) b.input.dashReq = true;
    if (inp.dodge) b.input.dodgeReq = true;
    b.input.dashHeld = !!inp.dashHeld;
    const ax = Number(inp.ax) || 0;
    const ay = Number(inp.ay) || 0;
    const al = Math.hypot(ax, ay);
    b.input.ax = al > 1e-6 ? ax / al : 0;
    b.input.ay = al > 1e-6 ? ay / al : 0;
  }

  setTakeover(id, difficulty) {
    const b = this.byId.get(id);
    if (!b || b.bot) return;
    if (difficulty) {
      b.takeover = difficulty;
      this.brains.set(id, new BotBrain(difficulty, (this.seed ^ 0x5bd1e995 ^ b.slot) >>> 0));
    } else {
      b.takeover = null;
      this.brains.delete(id);
      b.input = newInput();
    }
  }

  knock(b) {
    return knockback(b.damage) * (b.protect > 0 ? TUNE.spawnProtectKb : 1);
  }

  // ---------- main step ----------
  step(dt = DT) {
    this.time += dt;
    if (this.phase === 'countdown') {
      const prev = Math.ceil(this.countdown);
      this.countdown -= dt;
      if (this.countdown <= 0) this._go();
      else if (Math.ceil(this.countdown) !== prev) this.emit({ type: 'count', n: Math.ceil(this.countdown) });
      return;
    }
    const playing = this.phase === 'play';
    if (playing) {
      this.playTime += dt;
      this._thinkBots(dt);
    }
    this._processInputs(dt);
    const h = dt / SUBSTEPS;
    for (let s = 0; s < SUBSTEPS; s++) this._physics(h);
    if (playing) {
      const wasSD = this.arena.suddenDeath;
      const prevWarn = !!this.arena.warn;
      this.arena.update(dt, this.balls);
      if (!wasSD && this.arena.suddenDeath) this.emit({ type: 'sudden' });
      if (!prevWarn && this.arena.warn) this.emit({ type: 'zone_warn' });
      if (prevWarn && !this.arena.warn) this.emit({ type: 'zone_drop' });
    }
    this._checkSupport();
    if (playing) {
      this._camping(dt);
      this._updatePowerup(dt);
      this._updateObstacles(dt);
    }
    this._lifecycle(dt);
    if (playing) this._checkWin();
    else {
      this.overTime += dt;
      if (this.overTime >= TUNE.overDelay) this.finished = true;
    }
  }

  _thinkBots(dt) {
    for (const b of this.balls) {
      if (this.settings.damage && b.state === 'alive' && b.protect <= 0) b.disengagedTime += dt;
      else b.disengagedTime = 0;
    }
    for (const b of this.balls) {
      const brain = this.brains.get(b.id);
      if (!brain) continue;
      if (b.state === 'alive') brain.update(this, b, dt);
      else {
        b.input.mx = b.input.my = 0;
        b.input.act = false;
        b.input.dashReq = b.input.dodgeReq = b.input.dashHeld = false;
        brain.reset?.();
      }
    }
  }

  _processInputs(dt) {
    for (const b of this.balls) {
      const inp = b.input;
      b.dashCd = Math.max(0, b.dashCd - dt);
      b.dodgeCd = Math.max(0, b.dodgeCd - dt);
      const wantDash = inp.dashReq;
      const wantDodge = inp.dodgeReq;
      inp.dashReq = inp.dodgeReq = false;
      if (b.state !== 'alive') {
        b.aiming = false;
        b.prevAct = inp.act;
        inp.rdx = inp.rdy = 0;
        continue;
      }
      const ml = Math.hypot(inp.mx, inp.my);
      if (ml > 0.2) {
        b.faceX = inp.mx / ml;
        b.faceY = inp.my / ml;
      }
      if (this.phase === 'play') {
        if (wantDodge) this._dodge(b);
        else if (wantDash) this._dash(b);
        if (b.charging) this._updateCharge(b, dt);
      } else if (b.charging) this._clearCharge(b);
      inp.rdx = inp.rdy = 0;
      if (b.hasBY && !b.dashing && !b.charging && b.boostT <= 0) {
        if (!b.aiming) {
          b.byHeld += dt;
          if (inp.act && !b.prevAct) {
            b.aiming = true;
            b.aimTime = 0;
            if (Math.hypot(inp.ax, inp.ay) > 0.2) {
              b.aimX = inp.ax;
              b.aimY = inp.ay;
            } else {
              b.aimX = b.faceX;
              b.aimY = b.faceY;
            }
            this.emit({ type: 'aim', id: b.id });
          } else if (b.byHeld > TUNE.byHoldTime) {
            b.hasBY = false;
            this.puTimer = this.rng.range(...TUNE.byRespawn);
            this.emit({ type: 'by_fizzle', id: b.id });
          }
        }
        if (b.aiming) {
          b.aimTime += dt;
          const al = Math.hypot(inp.ax, inp.ay);
          if (al > 0.2) {
            b.aimX = inp.ax / al;
            b.aimY = inp.ay / al;
          }
          const release = !inp.act && b.aimTime >= TUNE.byMinAim;
          if (release || b.aimTime >= TUNE.byMaxAim) this._fire(b);
        }
      }
      b.prevAct = inp.act;
    }
  }

  // Direction a dash/dodge request points in: explicit (bots), aim, move input, then current motion.
  _actionDir(b) {
    const inp = b.input;
    const pick = (x, y) => {
      const l = Math.hypot(x, y);
      return l > 0.2 ? [x / l, y / l] : null;
    };
    return pick(inp.rdx, inp.rdy) || pick(inp.ax, inp.ay) || pick(inp.mx, inp.my) || null;
  }

  _dash(b) {
    if (b.dashCd > 0 || b.charging || b.boostT > 0 || b.dodgeT > 0 || b.dashing || b.aiming) return;
    let d = this._actionDir(b);
    if (!d) {
      const sp = Math.hypot(b.vx, b.vy);
      d = sp > 1 ? [b.vx / sp, b.vy / sp] : [b.faceX, b.faceY];
    }
    b.charging = true;
    b.dashChargeT = 0;
    b.dashFrozen = true;
    b.dashOver = 0;
    // A press that is already released (a tap) can't be cancelled by a hit, only bounced.
    b.dashReleased = !b.input.dashHeld;
    b.vx = b.vy = 0;
    b.landGuard = 0;
    b.boostDx = d[0];
    b.boostDy = d[1];
  }

  _clearCharge(b) {
    b.charging = false;
    b.dashFrozen = false;
    b.dashChargeT = 0;
    b.dashOver = 0;
  }

  // Runs once per tick while charging: swing the aim slowly, then launch on release (after the minimum delay).
  _updateCharge(b, dt) {
    if (!b.input.dashHeld) b.dashReleased = true;
    b.dashChargeT += dt;
    const d = this._actionDir(b);
    if (d) {
      const cur = Math.atan2(b.boostDy, b.boostDx);
      let diff = Math.atan2(d[1], d[0]) - cur;
      while (diff > Math.PI) diff -= TAU;
      while (diff < -Math.PI) diff += TAU;
      const step = TUNE.dashAimTurn * dt;
      const a = cur + (Math.abs(diff) <= step ? diff : Math.sign(diff) * step);
      b.boostDx = Math.cos(a);
      b.boostDy = Math.sin(a);
    }
    if (b.dashReleased) {
      if (b.dashChargeT >= TUNE.dashCharge - 1e-9) this._launchDash(b);
    } else if (b.dashChargeT >= this.settings.dashChargeTime) {
      b.dashOver += dt;
      if (b.dashOver >= TUNE.dashOverhold) this._launchDash(b);
    }
  }

  _launchDash(b) {
    b.dashPower = dashPower(this.settings, b.dashChargeT);
    this._clearCharge(b);
    b.boostDur = dashDuration(b.dashPower);
    b.boostT = b.boostDur;
    b.boostSpeed = b.speed * b.dashAdj * this.settings.dashSpeed;
    b.dashCd = this.settings.dashCooldown * b.dashCdMult;
    b.stats.dashes++;
    this.emit({ type: 'dash', id: b.id, x: r2(b.x), y: r2(b.y), dx: r2(b.boostDx), dy: r2(b.boostDy), p: r2(b.dashPower) });
  }

  // A hit while charging: a held charge is cancelled outright (and goes on cooldown); a tapped
  // dash only loses its freeze, so the knockback plays out (without steering) and the dash still launches.
  _interruptDash(b) {
    if (!b.charging) return;
    if (b.dashReleased) {
      b.dashFrozen = false;
      return;
    }
    this._clearCharge(b);
    b.dashCd = this.settings.dashCooldown * b.dashCdMult;
    this.emit({ type: 'dash_cancel', id: b.id, x: r2(b.x), y: r2(b.y) });
  }

  _dodge(b) {
    if (b.dodgeCd > 0 || b.dodgeT > 0 || b.dashing || b.charging) return;
    let d = this._actionDir(b);
    if (!d) {
      // No direction held: sidestep perpendicular to the current motion, toward the safer side.
      const sp = Math.hypot(b.vx, b.vy);
      const fx = sp > 0.5 ? b.vx / sp : b.faceX;
      const fy = sp > 0.5 ? b.vy / sp : b.faceY;
      const reach = 3;
      const left = this.arena.edgeDist(b.x - fy * reach, b.y + fx * reach);
      const right = this.arena.edgeDist(b.x + fy * reach, b.y - fx * reach);
      d = right > left ? [fy, -fx] : [-fy, fx];
    }
    b.dodgeT = TUNE.dodgeTime;
    b.dodgeDx = d[0];
    b.dodgeDy = d[1];
    b.boostT = 0;
    b.vx = b.vy = 0;
    b.dodgeCd = this.settings.dodgeCooldown;
    b.stats.dodges++;
    this.emit({ type: 'dodge', id: b.id, x: r2(b.x), y: r2(b.y), dx: r2(d[0]), dy: r2(d[1]) });
  }

  _fire(b) {
    b.hasBY = false;
    b.aiming = false;
    b.dashing = true;
    b.dashTime = 0;
    b.landGuard = 0;
    const sp = b.speed * TUNE.bySpeedMult;
    b.vx = b.aimX * sp;
    b.vy = b.aimY * sp;
    b.stats.byShots++;
    this.puTimer = this.rng.range(...TUNE.byRespawn);
    this.emit({ type: 'fire', id: b.id, x: r2(b.x), y: r2(b.y), dx: r2(b.aimX), dy: r2(b.aimY) });
  }

  _physics(h) {
    const balls = this.balls;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.state === 'alive') {
        const px = b.x;
        const py = b.y;
        b.dodgeLast = false;
        if (b.dashing) {
          b.dashTime += h;
          if (b.dashTime > TUNE.byDashMax) b.dashing = false;
        } else if (b.dodgeT > 0) {
          // Quick sidestep: pure displacement, no momentum carried in or out.
          b.dodgeT -= h;
          b.dodgeLast = b.dodgeT <= 0;
          b.vx = b.vy = 0;
          const sp = b.speed * this.settings.dodgeSpeed;
          b.x += b.dodgeDx * sp * h;
          b.y += b.dodgeDy * sp * h;
        } else if (b.charging) {
          // Frozen in place; once a tapped dash has been knocked loose it just slides, without steering.
          if (b.dashFrozen) b.vx = b.vy = 0;
          else {
            const f = Math.max(0, 1 - b.drag * h);
            b.vx *= f;
            b.vy *= f;
          }
        } else if (b.boostT > 0) {
          b.boostT -= h;
          const u = Math.min(1, 1 - b.boostT / b.boostDur);
          const k = u < TUNE.dashHold ? 1 : 1 + (b.speed / b.boostSpeed - 1) * ((u - TUNE.dashHold) / (1 - TUNE.dashHold));
          b.vx = b.boostDx * b.boostSpeed * k;
          b.vy = b.boostDy * b.boostSpeed * k;
        } else {
          let drag = b.drag;
          if (b.aiming) drag += TUNE.aimDrag;
          else {
            b.vx += b.input.mx * b.accel * h;
            b.vy += b.input.my * b.accel * h;
          }
          const f = Math.max(0, 1 - drag * h);
          b.vx *= f;
          b.vy *= f;
        }
        b.x += b.vx * h;
        b.y += b.vy * h;
        if (b.dashing && !this.arena.supportAt(b.x, b.y) && this.arena.supportAt(px, py)) {
          // A Baba Yaga that misses halts at the rim instead of flying into the void.
          b.x = px;
          b.y = py;
          b.vx = b.vy = 0;
          b.dashing = false;
          this.emit({ type: 'by_stop', id: b.id, x: r2(b.x), y: r2(b.y) });
        }
        if (b.landGuard > 0) {
          b.landGuard -= h;
          // Respawn momentum must not carry the ball over the rim: halt right at the edge instead.
          if (!this.arena.supportAt(b.x, b.y) && this.arena.supportAt(px, py)) {
            const mx = b.x - px;
            const my = b.y - py;
            const ml = Math.hypot(mx, my) || 1;
            b.x = px;
            b.y = py;
            const vn = (b.vx * mx + b.vy * my) / ml;
            if (vn > 0) {
              b.vx -= (vn * mx) / ml;
              b.vy -= (vn * my) / ml;
            }
          }
        }
        if (this.phase === 'play') b.stats.dist += Math.hypot(b.x - px, b.y - py);
      } else if (b.state === 'entering') {
        const e = b.entry;
        e.t += h;
        const u = Math.min(1, e.t / e.dur);
        if (e.drop) {
          this._steerDrop(b, h);
          b.z = e.sz * (1 - u * u);
          b.vx = b.vy = 0;
        } else {
          b.x = e.sx + (e.tx - e.sx) * u;
          b.y = e.sy + (e.ty - e.sy) * u;
          b.z = e.sz * (1 - u) + 1.6 * 4 * u * (1 - u);
          b.vx = (e.tx - e.sx) / e.dur;
          b.vy = (e.ty - e.sy) / e.dur;
        }
        if (u >= 1) {
          b.state = 'alive';
          b.z = 0;
          b.protect = TUNE.spawnProtect;
          b.landGuard = TUNE.landGuard;
          this.emit({ type: 'land', id: b.id, x: r2(b.x), y: r2(b.y) });
          if (e.drop) this._shockwave(b);
        }
      } else if (b.state === 'falling') {
        b.vz -= GRAVITY * h;
        b.z += b.vz * h;
        b.x += b.vx * h;
        b.y += b.vy * h;
        const f = 1 - 0.4 * h;
        b.vx *= f;
        b.vy *= f;
      }
    }
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a.state !== 'alive') continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (b.state === 'alive') this._collide(a, b);
      }
      for (const o of this.obstacles) if (o.solid) this._collideObstacle(a, o);
    }
  }

  // Move a dropping ball's landing spot with the movement input, never past the floor's edge.
  _steerDrop(b, h) {
    const sp = b.speed * TUNE.dropSteer * h;
    const nx = b.x + b.input.mx * sp;
    const ny = b.y + b.input.my * sp;
    if (nx === b.x && ny === b.y) return;
    const ok = (x, y) => this.arena.edgeDist(x, y) > b.radius * 0.6;
    if (ok(nx, ny)) {
      b.x = nx;
      b.y = ny;
    } else if (ok(nx, b.y)) b.x = nx;
    else if (ok(b.x, ny)) b.y = ny;
    b.entry.tx = b.x;
    b.entry.ty = b.y;
  }

  // Landing shockwave of a drop-in respawn: shoves nearby balls outward (strength is a lobby setting).
  _shockwave(s) {
    const amt = this.settings.dropShock || 0;
    if (amt <= 0) return;
    const R = TUNE.shockRadius * (0.75 + 0.25 * amt);
    for (const o of this.balls) {
      if (o === s || o.state !== 'alive') continue;
      let dx = o.x - s.x;
      let dy = o.y - s.y;
      const d = Math.hypot(dx, dy);
      const reach = R + o.radius;
      if (d >= reach) continue;
      if (d < 1e-6) {
        const a = this.rng.next() * TAU;
        dx = Math.cos(a);
        dy = Math.sin(a);
      } else {
        dx /= d;
        dy /= d;
      }
      const f = 1 - d / reach;
      const sp = ((TUNE.shockSpeed * amt * (0.35 + 0.65 * f)) / o.mass) * (o.protect > 0 ? TUNE.spawnProtectKb : 1);
      o.vx += dx * sp;
      o.vy += dy * sp;
      this._interruptDash(o);
      o.boostT = o.dodgeT = 0;
      o.landGuard = 0;
      if (this.phase === 'play') {
        s.disengagedTime = o.disengagedTime = 0;
        o.lastHitBy = s.id;
        o.lastHitTime = this.time;
      }
    }
    this.emit({ type: 'shock', id: s.id, x: r2(s.x), y: r2(s.y), r: r2(R) });
  }

  _collide(a, b) {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    const rs = a.radius + b.radius;
    const d2 = dx * dx + dy * dy;
    if (d2 >= rs * rs) return;
    let d = Math.sqrt(d2);
    if (d < 1e-6) {
      const ang = this.rng.next() * TAU;
      dx = Math.cos(ang);
      dy = Math.sin(ang);
      d = 1;
    }
    const nx = dx / d;
    const ny = dy / d;
    const ima = 1 / a.mass;
    const imb = 1 / b.mass;
    const ims = ima + imb;
    const overlap = rs - Math.min(d, rs);
    // A dodging ball has no momentum and never shoves others: it alone yields to the overlap.
    const ad = a.dodgeT > 0 || a.dodgeLast;
    const bd = b.dodgeT > 0 || b.dodgeLast;
    const wa = ad === bd ? ima : ad ? 1 : 0;
    const wb = ad === bd ? imb : bd ? 1 : 0;
    const ws = wa + wb;
    a.x -= (nx * overlap * wa) / ws;
    a.y -= (ny * overlap * wa) / ws;
    b.x += (nx * overlap * wb) / ws;
    b.y += (ny * overlap * wb) / ws;
    // Balls that keep bumping while one rolls the other along (dribbling) are one ongoing contact: rolling
    // into someone only hurts again once the pair has stayed apart for the re-hit delay.
    const lastTouch = a.touch[b.id];
    const rolling = lastTouch !== undefined && this.time - lastTouch < this.settings.rehitDelay;
    a.touch[b.id] = b.touch[a.id] = this.time;

    if (a.dashing !== b.dashing) {
      if (a.dashing) this._byImpact(a, b);
      else this._byImpact(b, a);
      return;
    }
    if (a.dashing && b.dashing) {
      a.dashing = false;
      b.dashing = false;
    }
    const va = a.vx * nx + a.vy * ny;
    const vb = b.vx * nx + b.vy * ny;
    const vrel = va - vb;
    if (vrel <= 0) return;
    // A ram is a boosting dash; a charged dash also shoves its victim harder.
    const dashA = a.boostT > 0 && vrel > TUNE.dashMinHit;
    const dashB = b.boostT > 0 && vrel > TUNE.dashMinHit;
    const powA = dashA ? a.dashPower : 1;
    const powB = dashB ? b.dashPower : 1;
    const J = ((1 + BAL.restitution) * vrel) / ims;
    const ka = this.knock(a) * powB;
    const kb = this.knock(b) * powA;
    a.vx -= nx * J * ima * ka;
    a.vy -= ny * J * ima * ka;
    b.vx += nx * J * imb * kb;
    b.vy += ny * J * imb * kb;
    // Small extra bounce so two balls pushing into each other separate instead of rolling together.
    const bounce = (this.settings.bounce || 0) * TUNE.bounceSpeed;
    if (bounce > 0 && !ad && !bd) {
      const sep = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (sep < bounce) {
        const J2 = (bounce - sep) / ims;
        a.vx -= nx * J2 * ima;
        a.vy -= ny * J2 * ima;
        b.vx += nx * J2 * imb;
        b.vy += ny * J2 * imb;
      }
    }

    // How fast each ball was closing on the other (a dodging ball has no momentum). The boost is spent on impact.
    const ca = ad ? 0 : Math.max(0, va);
    const cb = bd ? 0 : Math.max(0, -vb);
    if (dashA) a.boostT = 0;
    if (dashB) b.boostT = 0;
    if (vrel > 1.5) {
      this._interruptDash(a);
      this._interruptDash(b);
      a.dodgeT = b.dodgeT = 0;
      a.landGuard = b.landGuard = 0;
    }

    if (this.phase !== 'play') return;
    if (vrel > 1.2) a.disengagedTime = b.disengagedTime = 0;
    if (ca > 0.8) {
      b.lastHitBy = a.id;
      b.lastHitTime = this.time;
    }
    if (cb > 0.8) {
      a.lastHitBy = b.id;
      a.lastHitTime = this.time;
    }
    // Only the ball that is clearly closing faster deals damage and takes none itself;
    // near-equal closing speeds are a clash where both just bounce.
    if (vrel > BAL.dmgMinImpact) {
      let atk = null;
      if (ca - cb > TUNE.clashMargin) atk = a;
      else if (cb - ca > TUNE.clashMargin) atk = b;
      const aIsAtk = atk === a;
      const dash = aIsAtk ? dashA : dashB;
      if (atk && (dash || !rolling)) {
        const def = aIsAtk ? b : a;
        const ratio = Math.sqrt(atk.mass / def.mass);
        const massF = dash ? 1 + (ratio - 1) * (1 - BAL.dashMassBlend) : ratio;
        // Catching a ball that is still moving away only hits as hard as the closing speed.
        const impact = Math.min(aIsAtk ? ca : cb, vrel);
        const dmg = BAL.dmgPerSpeed * impact * massF * (dash ? this.settings.dashDamage * (aIsAtk ? powA : powB) : 1);
        this._addDamage(def, dmg, atk);
        atk.stats.hits++;
        if (dash) atk.stats.dashHits++;
      }
    }
    if (vrel > 1.2) {
      const ev = { type: 'hit', a: a.id, b: b.id, x: r2((a.x + b.x) / 2), y: r2((a.y + b.y) / 2), p: r1(vrel) };
      if (dashA || dashB) {
        ev.dash = dashA ? a.id : b.id;
        ev.pw = r2(dashA ? powA : powB);
      }
      this.emit(ev);
    }
  }

  _byImpact(s, v) {
    const sp = Math.hypot(s.vx, s.vy) || 1;
    const dx = s.vx / sp;
    const dy = s.vy / sp;
    const k = Math.max(1, knockback(v.damage)) * (v.protect > 0 ? 0.6 : 1);
    const push = byImpactSpeed(this.settings, s, v, k);
    v.vx += dx * push;
    v.vy += dy * push;
    s.vx = 0;
    s.vy = 0;
    s.dashing = false;
    this._interruptDash(v);
    v.boostT = v.dodgeT = 0;
    v.landGuard = 0;
    if (v.aiming) {
      // Getting blindsided cancels the aim; the Baba Yaga is kept.
      v.aiming = false;
    }
    if (this.phase === 'play') {
      s.disengagedTime = v.disengagedTime = 0;
      this._addDamage(v, TUNE.byDamage, s);
      v.lastHitBy = s.id;
      v.lastHitTime = this.time;
      s.stats.byHits++;
      s.stats.hits++;
    }
    this.emit({ type: 'byhit', id: s.id, target: v.id, x: r2(v.x), y: r2(v.y), dx: r2(dx), dy: r2(dy) });
  }

  _collideObstacle(b, o) {
    const dx = b.x - o.x;
    const dy = b.y - o.y;
    const rs = b.radius + o.cr;
    const d2 = dx * dx + dy * dy;
    if (d2 >= rs * rs) return;
    const d = Math.sqrt(d2) || 1e-6;
    const nx = dx / d;
    const ny = dy / d;
    b.x = o.x + nx * rs;
    b.y = o.y + ny * rs;
    const vn = b.vx * nx + b.vy * ny;
    if (o.phase === 'rise') {
      // Rising pillar pops anything standing on its footprint.
      this._interruptDash(b);
      b.vx += nx * 7;
      b.vy += ny * 7;
    }
    if (vn < 0) {
      // Reflect the momentum into the obstacle: 0x stops dead against it, 1x is a perfect mirror bounce.
      const k = 1 + this.settings.obstacleBounce;
      b.vx -= k * vn * nx;
      b.vy -= k * vn * ny;
      b.dashing = false;
      b.boostT = 0;
      if (-vn > 2) this.emit({ type: 'bump', id: b.id, x: r2(b.x - nx * b.radius), y: r2(b.y - ny * b.radius), p: r1(-vn) });
    }
  }

  _addDamage(b, amt, src = null) {
    if (!this.settings.damage || b.protect > 0 || amt <= 0) return;
    const dealt = Math.min(TUNE.maxDamage - b.damage, amt * this.settings.damageMult);
    if (dealt <= 0) return;
    b.damage += dealt;
    if (b.damage > b.stats.maxDamage) b.stats.maxDamage = b.damage;
    b.stats.dmgTaken += dealt;
    if (src) src.stats.dmgGiven += dealt;
  }

  _checkSupport() {
    for (const b of this.balls) {
      if (b.state !== 'alive') continue;
      if (!this.arena.supportAt(b.x, b.y)) {
        b.state = 'falling';
        b.vz = 0;
        b.fallStart = this.time;
        b.postGame = this.phase !== 'play';
        b.dashing = false;
        b.aiming = false;
        this._clearCharge(b);
        b.boostT = b.dodgeT = 0;
        if (b.hasBY) {
          b.hasBY = false;
          this.puTimer = this.rng.range(...TUNE.byRespawn);
        }
        this.emit({ type: 'fall', id: b.id, x: r2(b.x), y: r2(b.y) });
      }
    }
  }

  _camping(dt) {
    const room = this.arena.room() > TUNE.campMinRoom;
    for (const b of this.balls) {
      if (b.state !== 'alive') continue;
      if (b.protect > 0) b.protect = Math.max(0, b.protect - dt);
      const near = room && this.arena.outerDist(b.x, b.y) < TUNE.campDist;
      if (near) b.campTime += dt;
      else b.campTime = Math.max(0, b.campTime - 2 * dt);
      const camping = b.campTime > TUNE.campGrace;
      if (camping && !b.camping) this.emit({ type: 'camp', id: b.id });
      b.camping = camping;
      if (camping && this.settings.damage) {
        b.damage = Math.min(TUNE.maxDamage, b.damage + TUNE.campRate * dt);
        if (b.damage > b.stats.maxDamage) b.stats.maxDamage = b.damage;
      } else if (this.settings.damage && b.damage > 0) {
        const c = this.centrality(b.x, b.y);
        if (c > TUNE.centerFrac) b.damage = Math.max(0, b.damage - TUNE.centerHeal * ((c - TUNE.centerFrac) / (1 - TUNE.centerFrac)) * dt);
      }
    }
  }

  // 0 at the rim (or the edge of a hole) up to 1 at the middle of the floor.
  centrality(x, y) {
    const a = this.arena;
    const half = a.type === 'hole' ? a.room() / 2 : a.room();
    const d = a.type === 'hex' ? a.outerDist(x, y) : a.edgeDist(x, y);
    return half > 0 ? Math.min(1, Math.max(0, d / half)) : 0;
  }

  _updatePowerup(dt) {
    if (!(this.settings.byFreq > 0)) return;
    const pu = this.powerup;
    if (pu) {
      pu.t += dt;
      if (pu.t > TUNE.byLifetime || this.arena.edgeDist(pu.x, pu.y) < 0.6) {
        this.powerup = null;
        this.puTimer = this.rng.range(...TUNE.byRespawn);
        this.emit({ type: 'pu_expire', x: r2(pu.x), y: r2(pu.y) });
        return;
      }
      for (const b of this.balls) {
        if (b.state !== 'alive' || b.dashing || b.hasBY || b.charging) continue;
        const r = b.radius + TUNE.byPickupRadius;
        if ((b.x - pu.x) ** 2 + (b.y - pu.y) ** 2 < r * r) {
          b.hasBY = true;
          b.byHeld = 0;
          this.powerup = null;
          this.emit({ type: 'pu_pick', id: b.id, x: r2(pu.x), y: r2(pu.y) });
          return;
        }
      }
      return;
    }
    if (this.balls.some((b) => b.hasBY || b.dashing)) return;
    // The frequency setting speeds the countdown up (4x => a new Baba Yaga roughly every 7s).
    this.puTimer -= dt * this.settings.byFreq;
    if (this.puTimer > 0) return;
    const avoid = this.balls.filter((b) => b.state === 'alive').map((b) => [b.x, b.y]);
    const p = this.arena.safePoint(this.rng, avoid, 4);
    if (this.arena.edgeDist(p[0], p[1]) < 2.5 || this.arena.edgeDist(p[0], p[1], 4) < 1.5) {
      this.puTimer = 1.5;
      return;
    }
    this.powerup = { x: p[0], y: p[1], t: 0 };
    this.emit({ type: 'pu_spawn', x: r2(p[0]), y: r2(p[1]) });
  }

  _obstacleConfig() {
    const f = this.settings.obstacleFreq;
    return { max: Math.min(24, Math.max(1, Math.round((1 + this.settings.size) * f))), gap: [3.5 / f, 7.5 / f] };
  }

  _updateObstacles(dt) {
    if (!(this.settings.obstacleFreq > 0)) return;
    const cfg = this._obstacleConfig();
    this.obstTimer -= dt;
    if (this.obstTimer <= 0) {
      this.obstTimer = this.rng.range(...cfg.gap);
      if (this.obstacles.length < cfg.max) this._spawnObstacle(cfg);
    }
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      o.t += dt;
      if (o.phase !== 'sink' && this.arena.edgeDist(o.x, o.y) < o.r * 0.6) {
        o.phase = 'sink';
        o.t = 0;
        o.solid = false;
        this.emit({ type: 'obst_fall', id: o.id, x: r2(o.x), y: r2(o.y) });
      }
      if (o.phase === 'warn' && o.t >= TUNE.obstWarn) {
        o.phase = 'rise';
        o.t = 0;
        o.solid = true;
        this.emit({ type: 'obst_rise', id: o.id, x: r2(o.x), y: r2(o.y) });
      } else if (o.phase === 'rise' && o.t >= TUNE.obstRise) {
        o.phase = 'up';
        o.t = 0;
      } else if (o.phase === 'up' && o.t >= o.life) {
        o.phase = 'sink';
        o.t = 0;
      } else if (o.phase === 'sink') {
        if (o.t > TUNE.obstSink * 0.5) o.solid = false;
        if (o.t >= TUNE.obstSink) this.obstacles.splice(i, 1);
      }
    }
  }

  _spawnObstacle(cfg) {
    for (let tries = 0; tries < 24; tries++) {
      const sides = this.rng.int(4, 6);
      const r = Math.min(this.arena.A * 0.4, this.rng.range(0.9, 1.6) * this.settings.obstacleSize * Math.min(1.25, 0.85 + this.settings.size * 0.15));
      const p = this.arena.safePoint(this.rng, [], 3);
      const x = p[0] + this.rng.range(-2, 2);
      const y = p[1] + this.rng.range(-2, 2);
      if (this.arena.edgeDist(x, y) < r + 1.4 || this.arena.edgeDist(x, y, 4) < r) continue;
      let ok = true;
      for (const o of this.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + r + 2.2) ok = false;
      if (this.powerup && Math.hypot(this.powerup.x - x, this.powerup.y - y) < r + 2) ok = false;
      for (const b of this.balls) {
        if (b.state === 'alive' && Math.hypot(b.x - x, b.y - y) < r + b.radius + 0.4) ok = false;
      }
      if (!ok) continue;
      const cr = (r * (1 + Math.cos(Math.PI / sides))) / 2;
      this.obstacles.push({
        id: this.nextObstId++,
        x,
        y,
        r,
        cr,
        sides,
        rot: this.rng.next() * TAU,
        phase: 'warn',
        t: 0,
        life: this.settings.obstacleLife * this.rng.range(0.85, 1.15),
        solid: false,
      });
      this.emit({ type: 'obst_warn', x: r2(x), y: r2(y) });
      return;
    }
  }

  _lifecycle(dt) {
    const eliminated = [];
    const playing = this.phase === 'play';
    for (const b of this.balls) {
      if (b.state === 'falling') {
        // Falls that start after the match is decided are purely cosmetic.
        if (!b.postGame && this.time - b.fallStart >= TUNE.fallTime) {
          if (this._loseLife(b)) eliminated.push(b);
        }
      } else if (b.state === 'dead') {
        if (!playing) continue;
        b.timer -= dt;
        if (b.timer <= 0) {
          if (this.arena.room() > 2) this._respawn(b);
          else b.timer = 0.5;
        }
      }
    }
    if (eliminated.length && playing) {
      const remaining = this.balls.filter((b) => b.state !== 'out').length;
      for (const b of eliminated) {
        b.stats.place = remaining + 1;
        this.emit({ type: 'elim', id: b.id, place: remaining + 1 });
      }
    }
  }

  _loseLife(b) {
    b.lives = Math.max(0, b.lives - 1);
    b.stats.falls++;
    const killer = b.lastHitBy !== null && this.time - b.lastHitTime <= TUNE.koCreditWindow + TUNE.fallTime ? this.byId.get(b.lastHitBy) : null;
    if (killer && killer !== b) killer.stats.kos++;
    else b.stats.selfKOs++;
    this.emit({ type: 'ko', id: b.id, by: killer && killer !== b ? killer.id : null, lives: b.lives, x: r2(b.x), y: r2(b.y) });
    b.lastHitBy = null;
    b.hasBY = false;
    b.aiming = false;
    b.dashing = false;
    this._clearCharge(b);
    b.boostT = b.dodgeT = 0;
    b.vx = b.vy = b.vz = 0;
    if (b.lives > 0 && this.phase === 'play') {
      b.state = 'dead';
      b.timer = TUNE.respawnDelay;
      return false;
    }
    b.state = 'out';
    b.stats.elimKey = b.fallStart;
    return true;
  }

  _checkWin() {
    const notOut = this.balls.filter((b) => b.state !== 'out');
    const contenders = notOut.filter((b) => !(b.state === 'falling' && b.lives <= 1));
    const collapsed = this.arena.collapsed();
    const timeUp = this.playTime >= matchTimeLimit(this.settings);
    // After a total collapse nobody can respawn, so the match ends once nobody is left on (or flying onto) the floor.
    const settled = collapsed && !notOut.some((b) => b.state === 'alive' || b.state === 'entering');
    if (contenders.length >= 2 && !timeUp && !settled) return;
    let winner = null;
    if (contenders.length === 1) winner = contenders[0];
    else {
      // Rank by lives left (after any pending fall), then who fell last, then lowest damage.
      const pool = contenders.length ? contenders : notOut;
      const key = (b) => [b.lives - (b.state === 'falling' ? 1 : 0), b.state === 'falling' || b.state === 'dead' ? b.fallStart : Infinity, -b.damage];
      const cmp = (a, b) => {
        const ka = key(a);
        const kb = key(b);
        for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
        return 0;
      };
      const sorted = [...pool].sort(cmp);
      if (sorted.length === 1 || cmp(sorted[0], sorted[1]) !== 0) winner = sorted[0];
    }
    this.phase = 'over';
    this.overTime = 0;
    this.winner = winner ? winner.id : null;
    this.draw = !winner;
    this._finalizePlaces(contenders);
    this.emit({ type: 'over', winner: this.winner });
  }

  _finalizePlaces(contenders) {
    const key = (b) => {
      if (b.id === this.winner) return 1e9;
      if (contenders.includes(b)) return 1e8 + b.lives * 1000 - b.damage;
      if (b.state === 'out') return b.stats.elimKey;
      return b.fallStart;
    };
    const sorted = [...this.balls].sort((a, b) => key(b) - key(a));
    let place = 1;
    sorted.forEach((b, i) => {
      if (i > 0 && key(b) !== key(sorted[i - 1])) place = i + 1;
      b.stats.place = place;
    });
  }

  results() {
    return {
      winner: this.winner,
      draw: this.draw,
      duration: r1(this.playTime),
      players: this.balls
        .map((b) => ({
          id: b.id,
          name: b.name,
          color: b.color,
          weight: b.weight,
          bot: b.bot,
          place: b.stats.place,
          kos: b.stats.kos,
          falls: b.stats.falls,
          selfKOs: b.stats.selfKOs,
          hits: b.stats.hits,
          byShots: b.stats.byShots,
          byHits: b.stats.byHits,
          dashes: b.stats.dashes,
          dashHits: b.stats.dashHits,
          dodges: b.stats.dodges,
          maxDamage: Math.round(b.stats.maxDamage),
          dmgGiven: Math.round(b.stats.dmgGiven),
          dmgTaken: Math.round(b.stats.dmgTaken),
          dist: Math.round(b.stats.dist),
          lives: b.lives,
        }))
        .sort((a, b) => a.place - b.place),
      damage: this.settings.damage,
    };
  }

  // ---------- network ----------
  initInfo() {
    return {
      settings: this.settings,
      seed: this.seed,
      players: this.balls.map((b) => ({ id: b.id, name: b.name, color: b.color, weight: b.weight, bot: b.bot })),
    };
  }

  flags(b) {
    return (
      (b.hasBY ? FLAG.BY : 0) |
      (b.aiming ? FLAG.AIM : 0) |
      (b.dashing ? FLAG.DASH : 0) |
      (b.protect > 0 ? FLAG.PROTECT : 0) |
      (b.camping ? FLAG.CAMP : 0) |
      (b.takeover ? FLAG.TAKEOVER : 0) |
      (b.boostT > 0 ? FLAG.BOOST : 0) |
      (b.dodgeT > 0 ? FLAG.DODGE : 0) |
      (b.charging ? FLAG.CHARGE : 0) |
      (b.state === 'entering' && b.entry && b.entry.drop ? FLAG.DROP : 0)
    );
  }

  snapshot() {
    return {
      t: +this.time.toFixed(3),
      ph: PHASE_CODES.indexOf(this.phase),
      cd: r2(this.countdown),
      pt: r1(this.playTime),
      b: this.balls.map((b) => [
        b.id,
        r2(b.x),
        r2(b.y),
        r2(b.z),
        r2(b.vx),
        r2(b.vy),
        STATE_CODES.indexOf(b.state),
        r1(b.damage),
        b.lives,
        this.flags(b),
        r2(b.charging ? Math.atan2(b.boostDy, b.boostDx) : Math.atan2(b.aimY, b.aimX)),
        r2(b.charging ? b.dashChargeT : b.aiming ? b.aimTime : b.hasBY ? b.byHeld : 0),
        r1(b.dashCd),
        r1(b.dodgeCd),
      ]),
      a: this.arena.dyn(),
      pu: this.powerup ? [r2(this.powerup.x), r2(this.powerup.y), r1(this.powerup.t)] : 0,
      o: this.obstacles.map((o) => [o.id, r2(o.x), r2(o.y), r2(o.r), o.sides, r2(o.rot), OBST_PHASES.indexOf(o.phase), r2(o.t), r1(o.life)]),
      w: this.winner,
    };
  }
}

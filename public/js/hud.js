// DOM heads-up display: player chips, countdown, banners, kill feed, Baba Yaga button, spectate bar.
import { TUNE } from '../shared/config.js';
import { damageColor } from './renderer.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class Hud {
  constructor() {
    this.chipsEl = document.getElementById('chips');
    this.cdEl = document.getElementById('countdown');
    this.bannerEl = document.getElementById('banner');
    this.kfEl = document.getElementById('killfeed');
    this.byEl = document.getElementById('by-button');
    this.byHint = document.getElementById('by-hint');
    this.actEl = document.getElementById('action-btns');
    this.dashBtn = document.getElementById('dash-button');
    this.dodgeBtn = document.getElementById('dodge-button');
    this.dashKey = document.getElementById('dash-key');
    this.dodgeKey = document.getElementById('dodge-key');
    this.dashTip = document.getElementById('dash-tip');
    this.dodgeTip = document.getElementById('dodge-tip');
    this.touchTipTime = 0;
    this.touchUsed = { dash: false, dodge: false };
    this.specEl = document.getElementById('spectate');
    this.specText = document.getElementById('spectate-text');
    this.ffwdBtn = document.getElementById('btn-ffwd');
    this.hintEl = document.getElementById('controls-hint');
    this.pingEl = document.getElementById('ping');
    this.chips = new Map();
    this.bannerTimer = 0;
    this.bannerPrio = 0;
    this.lastCd = null;
    this.goTimer = 0;
  }

  start(view, { online, hint, ffwd }) {
    this.touchTipTime = 0;
    this.touchUsed = { dash: false, dodge: false };
    this.dashTip.classList.remove('show');
    this.dodgeTip.classList.remove('show');
    this.chipsEl.innerHTML = '';
    this.chips.clear();
    this.kfEl.innerHTML = '';
    this.online = online;
    this.lastCd = null;
    this.goTimer = 0;
    this.bannerEl.className = 'banner';
    this.bannerEl.textContent = '';
    this.bannerTimer = 0;
    this.bannerPrio = 0;
    this.cdEl.textContent = '';
    this.specEl.classList.remove('show');
    this.ffwdBtn.style.display = ffwd ? '' : 'none';
    this.ffwdBtn.classList.remove('on');
    this.ffwdBtn.disabled = false;
    this.ffwdBtn.textContent = 'Skip to results ▸▸';
    this._buildChips(view);
    this.hintEl.textContent = hint || '';
    this.hintEl.classList.toggle('show', !!hint);
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hintEl.classList.remove('show'), 7000);
    this.pingEl.textContent = '';
  }

  _buildChips(view) {
    this.chipsEl.innerHTML = '';
    this.chips.clear();
    for (const b of view.balls) {
      const el = document.createElement('div');
      el.className = 'chip' + (b.id === view.meId ? ' me' : '');
      el.style.setProperty('--c', b.colorHex);
      el.innerHTML = `<span class="chip-name">${esc(b.id === view.meId ? 'You' : b.name)}</span><div class="chip-row"><span class="chip-dmg"></span><span class="chip-lives"></span></div><span class="chip-by"></span>`;
      this.chipsEl.appendChild(el);
      this.chips.set(b.id, { el, dmg: el.querySelector('.chip-dmg'), lives: el.querySelector('.chip-lives'), by: el.querySelector('.chip-by'), last: {} });
    }
  }

  banner(text, cls = '', dur = 2.2, prio = 1) {
    if (this.bannerTimer > 0 && prio < this.bannerPrio) return;
    this.bannerEl.textContent = text;
    this.bannerEl.className = `banner show ${cls}`;
    this.bannerTimer = dur;
    this.bannerPrio = prio;
  }

  killfeed(html) {
    const el = document.createElement('div');
    el.className = 'kf';
    el.innerHTML = html;
    this.kfEl.prepend(el);
    while (this.kfEl.children.length > 4) this.kfEl.lastChild.remove();
    setTimeout(() => el.classList.add('fade'), 3500);
    setTimeout(() => el.remove(), 4200);
  }

  onEvent(e, view) {
    if (e.id === view.meId && (e.type === 'dash' || e.type === 'dodge')) {
      this.touchUsed[e.type] = true;
      (e.type === 'dash' ? this.dashTip : this.dodgeTip).classList.remove('show');
    }
    const ball = (id) => view.balls.find((b) => b.id === id);
    const tag = (b) => (b ? `<span style="color:${b.colorHex}">${esc(b.id === view.meId ? 'You' : b.name)}</span>` : '?');
    switch (e.type) {
      case 'ko': {
        const v = ball(e.id);
        const k = e.by ? ball(e.by) : null;
        if (k) this.killfeed(`${tag(k)} ⟶ ${tag(v)}`);
        else this.killfeed(`${tag(v)} fell off`);
        const c = this.chips.get(e.id);
        if (c) {
          c.el.classList.remove('hit');
          void c.el.offsetWidth;
          c.el.classList.add('hit');
        }
        if (e.id === view.meId && e.lives > 0) this.banner(`${e.lives} ${e.lives === 1 ? 'life' : 'lives'} left`, 'danger', 1.6, 2);
        if (e.by === view.meId) this.banner('KO!', 'gold', 1.2, 2);
        break;
      }
      case 'zone_warn':
        this.banner(view.arena.type === 'hole' ? 'The hole is growing' : 'The edge is collapsing', 'warn', 2.5, 1);
        break;
      case 'sudden':
        this.banner('Sudden death', 'danger', 3, 3);
        break;
      case 'pu_spawn':
        this.banner('Baba Yaga has appeared', 'gold', 2, 1);
        break;
      case 'pu_pick': {
        const b = ball(e.id);
        if (e.id === view.meId) this.banner(this.actionHint || 'Hold to aim · release to fire', 'gold', 2.6, 2);
        else if (b) this.banner(`${b.name} has the Baba Yaga`, 'gold', 2, 1);
        break;
      }
      case 'by_fizzle':
        if (e.id === view.meId) this.banner('The Baba Yaga faded', 'warn', 1.6, 1);
        break;
      case 'camp':
        if (e.id === view.meId) this.banner('Edge camping: damage rising!', 'danger', 1.8, 2);
        break;
      case 'elim':
        if (e.id === view.meId) this.banner(`Eliminated · #${e.place}`, 'danger', 2.5, 3);
        break;
      case 'hit': {
        for (const id of [e.a, e.b]) {
          const c = this.chips.get(id);
          if (c && e.p > 7) {
            c.el.classList.remove('hit');
            void c.el.offsetWidth;
            c.el.classList.add('hit');
          }
        }
        break;
      }
      default:
    }
  }

  update(view, dt, extra = {}) {
    if (this.chips.size !== view.balls.length) this._buildChips(view);
    // countdown
    if (view.phase === 'countdown') {
      const n = Math.max(1, Math.ceil(view.countdown));
      if (n !== this.lastCd) {
        this.lastCd = n;
        this.cdEl.textContent = n;
        this.cdEl.classList.remove('pulse');
        void this.cdEl.offsetWidth;
        this.cdEl.classList.add('pulse');
      }
    } else if (this.lastCd !== null && this.lastCd !== 'GO') {
      this.lastCd = 'GO';
      this.cdEl.textContent = 'GO!';
      this.cdEl.classList.remove('pulse');
      void this.cdEl.offsetWidth;
      this.cdEl.classList.add('pulse');
      this.goTimer = 0.9;
    }
    if (this.goTimer > 0) {
      this.goTimer -= dt;
      if (this.goTimer <= 0) this.cdEl.textContent = '';
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.remove('show');
    }
    // chips
    let me = null;
    for (const b of view.balls) {
      if (b.id === view.meId) me = b;
      const c = this.chips.get(b.id);
      if (!c) continue;
      const out = b.state === 'out';
      const d = Math.round(b.damage);
      const L = c.last;
      if (L.out !== out) {
        c.el.classList.toggle('out', out);
        L.out = out;
        L.d = null;
      }
      if (out) {
        if (L.place !== extra.places?.get(b.id)) {
          L.place = extra.places?.get(b.id);
          c.dmg.innerHTML = `<span class="chip-place">${L.place ? '#' + L.place : 'OUT'}</span>`;
        }
      } else if (L.d !== d) {
        L.d = d;
        if (view.damageOn) {
          c.dmg.innerHTML = `${d}<small>%</small>`;
          c.dmg.style.color = damageColor(d);
        } else c.dmg.innerHTML = '';
      }
      if (L.lives !== b.lives || L.maxLives !== view.lives) {
        L.lives = b.lives;
        L.maxLives = view.lives;
        if (view.lives <= 6) {
          let h = '';
          for (let i = 0; i < view.lives; i++) h += `<i class="${i < b.lives ? '' : 'lost'}"></i>`;
          c.lives.innerHTML = h;
        } else c.lives.innerHTML = `<b>×${b.lives}</b>`;
      }
      const by = b.hasBY || b.aiming;
      if (L.by !== by) {
        L.by = by;
        c.by.textContent = by ? '◆' : '';
      }
    }
    // Dash / Dodge buttons
    const showAct = !!me && me.state === 'alive';
    const touchActive = !!me && (me.state === 'alive' || (view.phase === 'countdown' && me.state === 'staged'))
      && extra.mode === 'touch' && !extra.paused && !extra.spectator;
    if (touchActive && view.phase === 'play') this.touchTipTime += dt;
    const showTips = touchActive && (view.phase === 'countdown' || view.phase === 'play')
      && (this.touchTipTime < 6 || this.touchTipTime >= 20);
    this.dashTip.classList.toggle('show', showTips && !this.touchUsed.dash);
    this.dodgeTip.classList.toggle('show', showTips && !this.touchUsed.dodge);
    this.actEl.classList.toggle('show', showAct);
    const mode = extra.mode || 'mouse';
    if (this.actEl.dataset.mode !== mode) {
      this.actEl.dataset.mode = mode;
      const keys = { pad: ['X / RB', 'B / LB'] }[mode] || ['Shift', 'Q'];
      this.dashKey.textContent = keys[0];
      this.dodgeKey.textContent = keys[1];
    }
    if (showAct) {
      for (const [btn, cd, max] of [
        [this.dashBtn, me.dashCd, me.dashCdMax],
        [this.dodgeBtn, me.dodgeCd, me.dodgeCdMax],
      ]) {
        const frac = cd > 0 ? Math.min(1, cd / (max || 1)) : 0;
        btn.style.setProperty('--cd', frac.toFixed(2));
        btn.classList.toggle('ready', frac === 0);
      }
      const keyName = ({ pad: 'X / RB', touch: 'Hold' })[mode] || 'Shift';
      this.dashKey.textContent = me.charging ? `${Math.round(me.chargePower * 100)}%` : keyName;
      this.dashBtn.style.setProperty('--ch', (me.charging ? me.chargeLevel ?? me.chargeFrac : 0).toFixed(3));
      this.dashBtn.classList.toggle('charging', !!me.charging);
      this.dashBtn.classList.toggle('full', !!me.charging && me.chargeFrac >= 1);
    }
    // Baba Yaga button
    const showBy = me && me.state === 'alive' && (me.hasBY || me.aiming);
    this.byEl.classList.toggle('show', !!showBy);
    if (showBy) {
      this.byEl.classList.toggle('aiming', me.aiming);
      const frac = me.aiming ? me.aimTime / TUNE.byMaxAim : me.byHeld / TUNE.byHoldTime;
      this.byEl.style.setProperty('--dash', String(Math.round(290 * Math.min(1, Math.max(0, frac)))));
      const key = { mouse: 'Space', keys: 'Space', pad: 'A / RT' }[extra.mode] || 'Hold';
      this.byHint.textContent = me.aiming ? 'Release' : key;
    }
    // spectate
    const spectating = (me && me.state === 'out' && view.phase === 'play') || extra.spectator;
    this.specEl.classList.toggle('show', !!spectating);
    if (spectating) this.specText.textContent = extra.spectator ? 'Spectating' : `Eliminated${extra.places?.get(view.meId) ? ' · #' + extra.places.get(view.meId) : ''}`;
    if (extra.ping !== undefined) this.pingEl.textContent = extra.ping ? `${Math.round(extra.ping)} ms` : '';
  }

  hide() {
    this.dashTip.classList.remove('show');
    this.dodgeTip.classList.remove('show');
    this.byEl.classList.remove('show');
    this.actEl.classList.remove('show');
    this.specEl.classList.remove('show');
    this.cdEl.textContent = '';
    this.bannerEl.classList.remove('show');
  }
}

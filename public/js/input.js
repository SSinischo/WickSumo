// Unified input: touch joystick + action zones, mouse steering/aiming, keyboard (WASD/arrows) and gamepad.
// Actions: Baba Yaga (hold to aim, release to fire), Dash (hold to charge, release to launch) and Dodge.
// Keys:  Baba Yaga = Space · Dash = Shift / J · Dodge = Q / K · Mouse buttons = Dash / Dodge
// Pad:   Baba Yaga = A / RT · Dash = X / RB · Dodge = B / LB

const BY_KEYS = [' '];
const DASH_KEYS = ['shift', 'j'];
const DODGE_KEYS = ['q', 'k'];

export class Input {
  constructor({ layer, joystick, knob, byButton, dashButton, dodgeButton, onPause }) {
    this.layer = layer;
    this.joyEl = joystick;
    this.knobEl = knob;
    this.byEl = byButton;
    this.dashEl = dashButton;
    this.dodgeEl = dodgeButton;
    this.onPause = onPause;
    this.mode = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
    this.joy = { id: null, ox: 0, oy: 0, x: 0, y: 0, vx: 0, vy: 0 };
    this.by = { id: null, sx: 0, sy: 0, dx: 0, dy: 0, down: false };
    this.mouse = { x: 0, y: 0, inside: false, moved: 0 };
    this.keys = new Set();
    this.keyAct = false;
    this.pad = { x: 0, y: 0, act: false, startPrev: false, dash: false, dodge: false };
    this.actLatchUntil = 0;
    this.pressDash = false;
    this.dashPointers = new Set();
    this.pressDodge = false;
    this.touchActionsEnabled = false;
    this.enabled = false;
    this._bind();
  }

  _bind() {
    const L = this.layer;
    L.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointermove', (e) => this._move(e), { passive: false });
    window.addEventListener('pointerup', (e) => this._up(e));
    window.addEventListener('pointercancel', (e) => this._up(e));
    L.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mouseleave', () => {
      this.mouse.inside = false;
    });
    this.byEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.by.id = e.pointerId;
      this.by.sx = e.clientX;
      this.by.sy = e.clientY;
      this.by.dx = this.by.dy = 0;
      this.by.down = true;
      this.actLatchUntil = performance.now() + 120;
      try {
        this.byEl.setPointerCapture(e.pointerId);
      } catch {}
    });
    this.byEl.addEventListener('contextmenu', (e) => e.preventDefault());
    for (const [el, kind] of [
      [this.dashEl, 'pressDash'],
      [this.dodgeEl, 'pressDodge'],
    ]) {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.enabled) {
          this[kind] = true;
          if (kind === 'pressDash') this.dashPointers.add(e.pointerId);
        }
      });
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      const k = e.key.toLowerCase();
      if (k === 'escape' || k === 'p') {
        this.onPause?.();
        return;
      }
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        this.keys.add(k);
        this.mode = 'keys';
        e.preventDefault();
      }
      if (BY_KEYS.includes(k)) {
        if (!this.keyAct) this.actLatchUntil = performance.now() + 120;
        this.keyAct = true;
        e.preventDefault();
      }
      if (DASH_KEYS.includes(k)) {
        if (!e.repeat) this.pressDash = true;
        this.keys.add(k);
        e.preventDefault();
      }
      if (DODGE_KEYS.includes(k)) {
        if (!e.repeat) this.pressDodge = true;
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      this.keys.delete(k);
      if (BY_KEYS.includes(k)) this.keyAct = false;
    });
    window.addEventListener('blur', () => this.resetAll());
  }

  resetAll() {
    this.keys.clear();
    this.keyAct = false;
    this.by.down = false;
    this.by.id = null;
    this.pressDash = false;
    this.dashPointers.clear();
    this.pressDodge = false;
    this._endJoy();
  }

  _down(e) {
    if (!this.enabled) return;
    if (e.pointerType === 'mouse') {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      this.mouse.inside = true;
      if (e.button === 0) {
        this.pressDash = true;
        this.dashPointers.add(e.pointerId);
      } else if (e.button === 2) this.pressDodge = true;
      if (this.mode !== 'mouse') this.mode = 'mouse';
      return;
    }
    e.preventDefault();
    this.layer.setPointerCapture(e.pointerId);
    this.mode = 'touch';
    // Reserve the rightmost 35% for actions; a gesture keeps its original role until release.
    if (e.clientX >= window.innerWidth * 0.65) {
      if (this.touchActionsEnabled) {
        if (e.clientY >= window.innerHeight / 2) {
          this.pressDash = true;
          this.dashPointers.add(e.pointerId);
        } else this.pressDodge = true;
      }
      return;
    }
    if (this.joy.id === null) {
      const r = this._joyRadius();
      const x = Math.min(Math.max(e.clientX, r + 8), window.innerWidth - r - 8);
      const y = Math.min(Math.max(e.clientY, r + 8), window.innerHeight - r - 8);
      this.joy.id = e.pointerId;
      this.joy.ox = x;
      this.joy.oy = y;
      this.joy.x = e.clientX;
      this.joy.y = e.clientY;
      this.joyEl.style.left = x + 'px';
      this.joyEl.style.top = y + 'px';
      this.joyEl.classList.add('on');
      this._updateJoy();
    }
  }

  _move(e) {
    if (e.pointerId === this.joy.id) {
      e.preventDefault();
      this.joy.x = e.clientX;
      this.joy.y = e.clientY;
      this._updateJoy();
    } else if (e.pointerId === this.by.id) {
      this.by.dx = e.clientX - this.by.sx;
      this.by.dy = e.clientY - this.by.sy;
    } else if (e.pointerType === 'mouse') {
      const dx = e.clientX - this.mouse.x;
      const dy = e.clientY - this.mouse.y;
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      this.mouse.inside = true;
      this.mouse.moved += Math.abs(dx) + Math.abs(dy);
      if (this.mode !== 'mouse' && this.mouse.moved > 40) this.mode = 'mouse';
    }
  }

  _up(e) {
    this.dashPointers.delete(e.pointerId);
    if (e.pointerId === this.joy.id) this._endJoy();
    if (e.pointerId === this.by.id) {
      this.by.id = null;
      this.by.down = false;
    }
  }

  _endJoy() {
    this.joy.id = null;
    this.joy.vx = this.joy.vy = 0;
    this.joyEl.classList.remove('on');
    this.knobEl.style.transform = '';
  }

  _joyRadius() {
    return Math.max(44, Math.min(70, window.innerHeight * 0.13));
  }

  _updateJoy() {
    const R = this._joyRadius();
    let dx = this.joy.x - this.joy.ox;
    let dy = this.joy.y - this.joy.oy;
    const l = Math.hypot(dx, dy);
    if (l > R) {
      // Drag the base along so the stick never "runs out".
      const k = (l - R) / l;
      this.joy.ox += dx * k;
      this.joy.oy += dy * k;
      this.joyEl.style.left = this.joy.ox + 'px';
      this.joyEl.style.top = this.joy.oy + 'px';
      dx = this.joy.x - this.joy.ox;
      dy = this.joy.y - this.joy.oy;
    }
    this.knobEl.style.transform = `translate(${dx}px, ${dy}px)`;
    let m = Math.hypot(dx, dy) / R;
    const dz = 0.12;
    m = m < dz ? 0 : Math.min(1, (m - dz) / (1 - dz));
    const ll = Math.hypot(dx, dy) || 1;
    this.joy.vx = (dx / ll) * m;
    this.joy.vy = (-dy / ll) * m;
  }

  _pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      let x = p.axes[0] || 0;
      let y = -(p.axes[1] || 0);
      const m = Math.hypot(x, y);
      if (m < 0.2) x = y = 0;
      else {
        const k = Math.min(1, (m - 0.2) / 0.8) / m;
        x *= k;
        y *= k;
      }
      const act = !!(p.buttons[0]?.pressed || p.buttons[7]?.pressed);
      const dash = !!(p.buttons[2]?.pressed || p.buttons[5]?.pressed);
      const dodge = !!(p.buttons[1]?.pressed || p.buttons[4]?.pressed);
      const start = !!p.buttons[9]?.pressed;
      if (start && !this.pad.startPrev) this.onPause?.();
      this.pad.startPrev = start;
      if (x || y || act || dash || dodge) this.mode = 'pad';
      if (act && !this.pad.act) this.actLatchUntil = performance.now() + 120;
      if (dash && !this.pad.dash) this.pressDash = true;
      if (dodge && !this.pad.dodge) this.pressDodge = true;
      this.pad.x = x;
      this.pad.y = y;
      this.pad.act = act;
      this.pad.dash = dash;
      this.pad.dodge = dodge;
      return;
    }
    this.pad.x = this.pad.y = 0;
    this.pad.act = this.pad.dash = this.pad.dodge = this.pad.startPrev = false;
  }

  // Convert a screen-space direction (x right, y up) into a world direction, correcting for camera tilt.
  _screenToWorld(x, y, cam) {
    if (!x && !y) return [0, 0];
    const m = Math.min(1, Math.hypot(x, y));
    const wx = x;
    const wy = y / cam.sp;
    const l = Math.hypot(wx, wy);
    return [(wx / l) * m, (wy / l) * m];
  }

  read(me, cam) {
    this._pollPad();
    const out = { mx: 0, my: 0, act: false, ax: 0, ay: 0, dash: false, dashHeld: false, dodge: false };
    const now = performance.now();
    out.act = this.by.down || this.keyAct || this.pad.act || now < this.actLatchUntil;
    out.dash = this.pressDash;
    out.dashHeld = this.dashPointers.size > 0 || DASH_KEYS.some((k) => this.keys.has(k)) || this.pad.dash;
    out.dodge = this.pressDodge;
    this.pressDash = this.pressDodge = false;
    if (this.mode === 'touch') {
      const v = this._screenToWorld(this.joy.vx, this.joy.vy, cam);
      out.mx = v[0];
      out.my = v[1];
      if (Math.hypot(v[0], v[1]) > 0.25) {
        out.ax = v[0];
        out.ay = v[1];
      } else if (Math.hypot(this.by.dx, this.by.dy) > 14) {
        const a = this._screenToWorld(this.by.dx, -this.by.dy, cam);
        out.ax = a[0];
        out.ay = a[1];
      }
    } else if (this.mode === 'keys') {
      let x = 0;
      let y = 0;
      if (this.keys.has('a') || this.keys.has('arrowleft')) x -= 1;
      if (this.keys.has('d') || this.keys.has('arrowright')) x += 1;
      if (this.keys.has('w') || this.keys.has('arrowup')) y += 1;
      if (this.keys.has('s') || this.keys.has('arrowdown')) y -= 1;
      const v = this._screenToWorld(x, y, cam);
      out.mx = v[0];
      out.my = v[1];
      out.ax = v[0];
      out.ay = v[1];
    } else if (this.mode === 'pad') {
      const v = this._screenToWorld(this.pad.x, this.pad.y, cam);
      out.mx = v[0];
      out.my = v[1];
      out.ax = v[0];
      out.ay = v[1];
    } else if (this.mode === 'mouse' && me && this.mouse.inside) {
      const dpr = cam.W / window.innerWidth;
      const w = cam.unproject(this.mouse.x * dpr, this.mouse.y * dpr);
      if (w) {
        const dx = w[0] - me.x;
        const dy = w[1] - me.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.35) {
          const m = Math.min(1, (d - 0.35) / 3);
          out.mx = (dx / d) * m;
          out.my = (dy / d) * m;
          out.ax = dx / d;
          out.ay = dy / d;
        }
      }
    }
    return out;
  }

  get usingTouch() {
    return this.mode === 'touch';
  }
}

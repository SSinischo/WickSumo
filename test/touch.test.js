import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Input } from '../public/js/input.js';
import { Hud } from '../public/js/hud.js';

function element() {
  const classes = new Set();
  const listeners = new Map();
  return {
    style: { setProperty() {} },
    dataset: {},
    children: [],
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    emit(name, event) {
      for (const fn of listeners.get(name) || []) fn(event);
    },
    setPointerCapture(id) { this.captured = id; },
    appendChild(child) { this.children.push(child); },
    querySelector: () => element(),
  };
}

function environment(t) {
  const elements = new Map();
  const win = Object.assign(element(), { innerWidth: 1000, innerHeight: 400 });
  const globals = {
    window: win,
    document: Object.assign(element(), {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, element());
        return elements.get(id);
      },
      createElement: () => element(),
    }),
    navigator: { getGamepads: () => [] },
    matchMedia: () => ({ matches: true }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  }
  return { win, elements };
}

function setupInput(t) {
  const env = environment(t);
  const input = new Input({
    layer: element(), joystick: element(), knob: element(),
    byButton: element(), dashButton: element(), dodgeButton: element(),
  });
  input.enabled = input.touchActionsEnabled = true;
  const pointer = (id, x, y, type = 'touch', button = 0) => ({
    pointerId: id, clientX: x, clientY: y, pointerType: type, button,
    preventDefault() {}, stopPropagation() {},
  });
  const read = () => input.read(null, { sp: 1 });
  return { ...env, input, pointer, read };
}

test('wide right-side zones preserve simultaneous steering and held dash across boundaries', (t) => {
  const { input, pointer, read, win } = setupInput(t);
  input.layer.emit('pointerdown', pointer(1, 300, 250));
  win.emit('pointermove', pointer(1, 345, 250));
  input.layer.emit('pointerdown', pointer(2, 650, 200));
  let out = read();
  assert.ok(out.mx > 0);
  assert.equal(out.dash, true);
  assert.equal(out.dashHeld, true);
  assert.equal(out.dodge, false);
  assert.equal(input.joy.id, 1);
  assert.equal(input.layer.captured, 2);

  win.emit('pointermove', pointer(2, 600, 50));
  out = read();
  assert.equal(out.dash, false, 'press is a one-shot');
  assert.equal(out.dashHeld, true, 'moving out of the zone keeps charging');
  assert.equal(out.dodge, false, 'crossing the midpoint does not Dodge');
  win.emit('pointerup', pointer(2, 600, 50));
  assert.equal(read().dashHeld, false);
  assert.equal(input.joy.id, 1, 'releasing Dash does not release the joystick');

  input.layer.emit('pointerdown', pointer(3, 999, 199));
  out = read();
  assert.equal(out.dodge, true);
  assert.equal(out.dash, false);
  assert.equal(read().dodge, false);
});

test('touch taps, cancellation, reset, inactive zones and viewport resizing', (t) => {
  const { input, pointer, read, win } = setupInput(t);
  input.layer.emit('pointerdown', pointer(1, 900, 300));
  win.emit('pointerup', pointer(1, 900, 300));
  const tap = read();
  assert.deepEqual([tap.dash, tap.dashHeld], [true, false]);
  input.layer.emit('pointerdown', pointer(2, 900, 300));
  win.emit('pointercancel', pointer(2, 900, 300));
  assert.equal(read().dashHeld, false);
  input.layer.emit('pointerdown', pointer(3, 900, 300));
  input.resetAll();
  assert.equal(read().dashHeld, false);
  input.touchActionsEnabled = false;
  input.layer.emit('pointerdown', pointer(4, 900, 300));
  assert.equal(read().dash, false);
  assert.equal(input.joy.id, null);
  input.touchActionsEnabled = true;
  win.innerWidth = 600;
  win.innerHeight = 300;
  input.layer.emit('pointerdown', pointer(5, 390, 149));
  assert.equal(read().dodge, true, 'boundaries follow the current viewport');
  input.layer.emit('pointerdown', pointer(6, 389, 149));
  assert.equal(input.joy.id, 6);
  input.enabled = false;
  input.resetAll();
  input.layer.emit('pointerdown', pointer(7, 500, 200));
  assert.equal(read().dash, false);
});

test('mouse, keyboard, gamepad and Baba Yaga retain their controls', (t) => {
  const { input, pointer, read, win } = setupInput(t);
  input.layer.emit('pointerdown', pointer(1, 900, 50, 'mouse'));
  assert.equal(read().dash, true, 'left click remains Dash even in the top-right');
  win.emit('pointerup', pointer(1, 900, 50, 'mouse'));
  input.layer.emit('pointerdown', pointer(2, 300, 300, 'mouse', 2));
  assert.equal(read().dodge, true);
  const key = (name) => ({ key: name, preventDefault() {} });
  win.emit('keydown', key('Shift'));
  assert.equal(read().dashHeld, true);
  win.emit('keyup', key('Shift'));
  assert.equal(read().dashHeld, false);
  win.emit('keydown', key('Q'));
  assert.equal(read().dodge, true);
  navigator.getGamepads = () => [{
    connected: true, axes: [1, 0], buttons: [{ pressed: false }, {}, { pressed: true }],
  }];
  assert.equal(read().dashHeld, true);
  navigator.getGamepads = () => [];
  input.byEl.emit('pointerdown', pointer(3, 900, 200));
  const out = read();
  assert.equal(out.act, true);
  assert.equal(out.dash, false);
  assert.equal(out.dodge, false);
  win.emit('pointerup', pointer(3, 900, 200));
  assert.equal(input.by.down, false);
});

function setupHud(t) {
  const { elements } = environment(t);
  const hud = new Hud();
  const view = {
    phase: 'countdown', countdown: 3, meId: 'me', lives: 3, damageOn: false,
    balls: [{ id: 'me', name: 'Me', colorHex: '#22e5ff', state: 'alive', lives: 3, damage: 0 }],
  };
  hud.start(view, {});
  t.after(() => clearTimeout(hud.hintTimer));
  const update = (dt, extra = {}) => hud.update(view, dt, { mode: 'touch', ...extra });
  const shown = (kind) => elements.get(`${kind}-tip`).classList.contains('show');
  return { hud, view, update, shown };
}

test('ghost tips show initially, return at exactly 20 seconds, and clear independently on successful use', (t) => {
  const { hud, view, update, shown } = setupHud(t);
  view.balls[0].state = 'staged';
  update(10);
  assert.equal(hud.touchTipTime, 0, 'countdown does not count as active play');
  assert.equal(shown('dash'), true);
  assert.equal(shown('dodge'), true);
  assert.equal(hud.actEl.dataset.mode, 'touch');
  view.phase = 'play';
  view.balls[0].state = 'alive';
  update(5.99);
  assert.equal(shown('dash'), true);
  update(0.01);
  assert.equal(shown('dash'), false, 'initial tip ends at 6 seconds');
  update(13.99);
  assert.equal(shown('dodge'), false);
  update(0.01);
  assert.equal(shown('dash'), true, 'reminder returns at 20 seconds');
  hud.onEvent({ type: 'dash', id: 'bot' }, view);
  update(1);
  assert.equal(shown('dash'), true, 'another player does not dismiss the tip');
  hud.onEvent({ type: 'dash', id: 'me' }, view);
  assert.equal(shown('dash'), false);
  update(100);
  assert.equal(shown('dash'), false, 'used mechanics never nag again this match');
  assert.equal(shown('dodge'), true, 'unused mechanic remains visible indefinitely');
  hud.onEvent({ type: 'dodge', id: 'me' }, view);
  assert.equal(shown('dodge'), false);
  hud.start(view, {});
  update(0);
  assert.equal(shown('dash'), true, 'a new match resets reminders');
  assert.equal(shown('dodge'), true);
});

test('tips hide and reminder clock stops during menus, other input modes, respawns and spectating', (t) => {
  const { hud, view, update, shown } = setupHud(t);
  view.phase = 'play';
  update(1);
  for (const extra of [{ paused: true }, { mode: 'mouse' }, { mode: 'keys' }, { mode: 'pad' }, { spectator: true }]) {
    update(30, extra);
    assert.equal(shown('dash'), false);
    assert.equal(shown('dodge'), false);
    assert.equal(hud.touchTipTime, 1);
  }
  for (const state of ['falling', 'entering', 'out']) {
    view.balls[0].state = state;
    update(30);
    assert.equal(shown('dash'), false);
    assert.equal(hud.touchTipTime, 1);
  }
  view.balls[0].state = 'alive';
  update(0);
  assert.equal(shown('dash'), true);
  view.phase = 'over';
  update(30);
  assert.equal(shown('dash'), false);
  assert.equal(hud.touchTipTime, 1);
  view.phase = 'play';
  update(0);
  hud.hide();
  assert.equal(shown('dash'), false);
  assert.equal(shown('dodge'), false);
});

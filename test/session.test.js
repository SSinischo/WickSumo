import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalSession, NetSession } from '../public/js/session.js';
import { Renderer } from '../public/js/renderer.js';
import { defaultSettings, DT } from '../public/shared/config.js';

test('custom colors reach local and network views and match results', () => {
  const local = new LocalSession({
    settings: defaultSettings(),
    players: [
      { id: 'a', name: 'A', weight: 3, color: '#12abef' },
      { id: 'b', name: 'B', weight: 3, color: 'cyan' },
    ],
    meId: 'a',
    seed: 3,
  });
  const init = local.game.initInfo();
  const net = new NetSession({ init, meId: 'a', net: { send() {} } });
  net.onSnapshot(local.game.snapshot(), [], performance.now());
  for (const view of [local.update(0), net.update(0)]) {
    assert.equal(view.balls.find((b) => b.id === 'a').colorHex, '#12abef');
    assert.equal(view.balls.find((b) => b.id === 'b').colorHex, '#22e5ff');
  }
  assert.equal(init.players.find((p) => p.id === 'a').color, '#12abef');
  assert.equal(local.results().players.find((p) => p.id === 'a').color, '#12abef');
});

function chargeSession() {
  const local = new LocalSession({
    settings: defaultSettings(),
    players: [
      { id: 'a', name: 'A', weight: 3, color: 'cyan' },
      { id: 'b', name: 'B', weight: 3, color: 'red' },
    ],
    meId: 'a',
    seed: 3,
  });
  for (let i = 0; i < 300; i++) local.update(DT);
  const a = local.game.byId.get('a');
  a.x = a.y = 0;
  const b = local.game.byId.get('b');
  b.x = 8;
  b.y = 8;
  return { local, a, g: local.game };
}

test('local and network views expose the dash charge, its live aim and its progress', () => {
  const { local, g } = chargeSession();
  const held = { dashHeld: true, ax: 0, ay: -1, mx: 0, my: 0 };
  local.setInput({ ...held, dash: true });
  for (let i = 0; i < 30; i++) {
    local.update(DT);
    local.setInput(held);
  }
  const net = new NetSession({ init: g.initInfo(), meId: 'a', net: { send() {} } });
  net.delay = 0;
  const compare = (charging, boosting) => {
    net.onSnapshot(g.snapshot(), [], performance.now());
    // The test advances simulation time faster than the real network clock.
    net.offset = g.snapshot().t - performance.now() / 1000 + 0.001;
    const views = [local.update(0), net.update(0)].map((v) => v.balls.find((b) => b.id === 'a'));
    for (const ball of views) {
      assert.equal(ball.charging, charging);
      assert.equal(ball.boosting, boosting);
      if (charging) {
        assert.ok(Math.abs(ball.chargeAngle + Math.PI / 2) < 0.01, 'aim angle');
        assert.equal(ball.vx, 0);
        assert.equal(ball.vy, 0);
        assert.ok(Math.abs(ball.chargeT - 0.5) < 0.1, `charge time ${ball.chargeT}`);
        assert.ok(Math.abs(ball.chargeFrac - ball.chargeT / 2) < 1e-6);
        assert.ok(ball.chargeLevel > 0 && ball.chargeLevel < ball.chargeFrac, `level ${ball.chargeLevel} trails the clock ${ball.chargeFrac}`);
        assert.ok(ball.chargePower > 1 && ball.chargePower < 1.25, `power ${ball.chargePower}`);
      }
    }
    return views;
  };
  compare(true, false);
  local.setInput({ ...held, dashHeld: false });
  for (let i = 0; i < 3; i++) local.update(DT);
  const [l] = compare(false, true);
  assert.equal(l.chargeFrac, 0);
  assert.equal(l.chargePower, 1);
});

test('network input sends the held state straight away on press and on release', () => {
  const sent = [];
  const net = new NetSession({ init: { settings: defaultSettings(), seed: 1, players: [{ id: 'a', name: 'A', color: 'cyan', weight: 3 }] }, meId: 'a', net: { send: (m) => sent.push(m) } });
  const base = { mx: 0, my: 0, act: false, ax: 1, ay: 0 };
  net.setInput({ ...base, dash: true, dashHeld: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].dash, 1);
  assert.equal(sent[0].dashHeld, 1);
  net.setInput({ ...base, dashHeld: true });
  assert.equal(sent.length, 1, 'unchanged inputs are still throttled');
  net.setInput({ ...base, dashHeld: false });
  assert.equal(sent.length, 2, 'release is sent immediately, not throttled');
  assert.equal(sent[1].dashHeld, undefined);
  assert.equal(sent[1].dash, undefined);
  // a quick tap (press + release inside one frame) arrives as a press without the held flag
  net.setInput({ ...base, ax: 0, ay: 1, dash: true, dashHeld: false });
  assert.equal(sent[2].dash, 1);
  assert.equal(sent[2].dashHeld, undefined);
});

function recordingCtx() {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get: (t, k) => {
        if (k === 'calls') return calls;
        if (k in t) return t[k];
        return (...args) => {
          calls.push([k, ...args]);
          return { addColorStop() {} };
        };
      },
      set: (t, k, v) => {
        t[k] = v;
        return true;
      },
    },
  );
  return ctx;
}

test('every player sees the dash lane of a charging ball, not just its owner', () => {
  const renderer = new Renderer({ getContext: () => ({}) });
  renderer.cam.setViewport(800, 600);
  renderer.cam.frame(0, 0, 11, 1, true);
  const settings = defaultSettings();
  const ball = (id, charging) => ({ id, state: 'alive', x: id === 'a' ? 0 : 5, y: 0, z: 0, radius: 1, weight: 3, colorHex: '#22e5ff', charging, chargeAngle: 0.5, chargeFrac: 0.5, chargePower: 1.3, chargeT: 1 });
  const draw = (view) => {
    const ctx = recordingCtx();
    renderer.dpr = 1;
    renderer._decals(ctx, view);
    return ctx.calls;
  };
  const arena = { supportAt: () => true, type: 'classic' };
  const base = { arena, obstacles: [], powerup: null, phase: 'play', settings };
  const idle = draw({ ...base, meId: 'a', balls: [ball('a', false), ball('b', false)] });
  const other = draw({ ...base, meId: 'a', balls: [ball('a', false), ball('b', true)] });
  const mine = draw({ ...base, meId: 'a', balls: [ball('a', true), ball('b', false)] });
  const spectator = draw({ ...base, meId: 'zz', balls: [ball('a', false), ball('b', true)] });
  const strokes = (calls) => calls.filter((c) => c[0] === 'stroke').length;
  assert.ok(strokes(other) > strokes(idle), "another player's charge is drawn");
  assert.ok(strokes(mine) > strokes(idle), 'your own charge is drawn');
  const spectatorIdle = draw({ ...base, meId: 'zz', balls: [ball('a', false), ball('b', false)] });
  assert.ok(strokes(spectator) > strokes(spectatorIdle), 'spectators see it too');
});

test('the dash indicator is a short carat whose opacity follows the charge level', () => {
  const renderer = new Renderer({ getContext: () => ({}) });
  renderer.cam.setViewport(800, 600);
  renderer.cam.frame(0, 0, 11, 1, true);
  renderer.dpr = 1;
  const alphaAt = (level, power = 1.3) => {
    const ctx = recordingCtx();
    renderer._chargeLane(ctx, { x: 0, y: 0, radius: 1, chargeAngle: 0, chargeLevel: level, chargeFrac: level, chargePower: power });
    const match = /rgba\(\d+,\d+,\d+,([\d.]+)\)/.exec(ctx.strokeStyle);
    return { alpha: +match[1], calls: ctx.calls };
  };
  const start = alphaAt(0);
  const end = alphaAt(1, 3);
  assert.ok(Math.abs(start.alpha - 0.4) < 0.01, `starts at 40% (${start.alpha})`);
  assert.ok(Math.abs(end.alpha - 1) < 0.01, `ends fully opaque (${end.alpha})`);
  assert.ok(alphaAt(0.5).alpha > start.alpha && alphaAt(0.5).alpha < end.alpha);
  // it is one short carat (3 points), the same size whatever the power, so it says nothing about distance
  const pts = (r) => r.calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo');
  assert.equal(pts(start).length, 3);
  assert.deepEqual(pts(start), pts(end));
});

test('a held charge keeps growing in the view that drives the HUD', () => {
  const { local, g } = chargeSession();
  local.setInput({ dash: true, dashHeld: true, ax: 1, ay: 0, mx: 0, my: 0 });
  for (let i = 0; i < 60; i++) {
    local.update(DT);
    local.setInput({ dashHeld: true, ax: 1, ay: 0, mx: 0, my: 0 });
  }
  const view = local.update(0);
  const a = view.balls.find((b) => b.id === 'a');
  assert.ok(a.charging && a.chargeFrac > 0.4 && a.chargePower > 1);
  assert.equal(g.byId.get('a').charging, true);
});
test('dash launch and impact use visual effects without floating text', () => {
  const renderer = new Renderer({ getContext: () => ({}) });
  const view = { meId: 'a', balls: [{ id: 'a', colorHex: '#22e5ff' }] };
  renderer.onEvent({ type: 'dash', id: 'a', x: 0, y: 0, dx: 1, dy: 0 }, view);
  assert.ok(renderer.rings.length > 0);
  assert.equal(renderer.parts.length, 0, 'launching a dash throws no confetti');
  renderer.onEvent({ type: 'hit', a: 'a', b: 'b', x: 1, y: 0, p: 10, dash: 'a' }, view);
  assert.equal(renderer.texts.length, 0);
  assert.ok(renderer.rings.some((r) => r.c[0] === 34 && r.c[1] === 229 && r.c[2] === 255));
});

test('only collisions throw triangle confetti, and only a little', () => {
  const view = { meId: 'a', balls: [{ id: 'a', colorHex: '#22e5ff' }, { id: 'b', colorHex: '#ff3fd8' }] };
  const quiet = [
    { type: 'dash', id: 'a', x: 0, y: 0, dx: 1, dy: 0, p: 3 },
    { type: 'dash_cancel', id: 'a', x: 0, y: 0 },
    { type: 'dodge', id: 'a', x: 0, y: 0, dx: 1, dy: 0 },
    { type: 'fire', id: 'a', x: 0, y: 0, dx: 1, dy: 0 },
    { type: 'ko', id: 'b', by: 'a', x: 0, y: 0 },
    { type: 'fall', id: 'b', x: 0, y: 0 },
    { type: 'land', id: 'b', x: 0, y: 0 },
    { type: 'shock', id: 'b', x: 0, y: 0, r: 4.5 },
    { type: 'pu_pick', id: 'a', x: 0, y: 0 },
    { type: 'pu_expire', x: 0, y: 0 },
    { type: 'obst_rise', x: 0, y: 0 },
    { type: 'obst_fall', x: 0, y: 0 },
  ];
  for (const e of quiet) {
    const renderer = new Renderer({ getContext: () => ({}) });
    renderer.onEvent(e, view);
    assert.equal(renderer.parts.length, 0, `${e.type} makes no confetti`);
  }
  const renderer = new Renderer({ getContext: () => ({}) });
  renderer.onEvent({ type: 'hit', a: 'a', b: 'b', x: 0, y: 0, p: 20 }, view);
  assert.ok(renderer.parts.length > 0, 'a collision still sparks');
  assert.ok(renderer.parts.length <= 12, `but lightly (${renderer.parts.length})`);
  renderer.reset();
  renderer.onEvent({ type: 'byhit', id: 'a', target: 'b', x: 0, y: 0, dx: 1, dy: 0 }, view);
  assert.ok(renderer.parts.length > 0 && renderer.parts.length <= 20);
});

test('shockwave rings are thin and faint', () => {
  const view = { meId: 'a', balls: [{ id: 'a', colorHex: '#22e5ff' }] };
  const renderer = new Renderer({ getContext: () => ({}) });
  renderer.onEvent({ type: 'shock', id: 'a', x: 0, y: 0, r: 4.5 }, view);
  assert.equal(renderer.rings.length, 1, 'a single ring');
  assert.ok(renderer.rings[0].w <= 2 && renderer.rings[0].a <= 0.4);
  renderer.reset();
  renderer.onEvent({ type: 'hit', a: 'a', b: 'b', x: 0, y: 0, p: 12, dash: 'a', pw: 3 }, view);
  assert.ok(renderer.rings.every((r) => r.w <= 3 && r.a <= 0.6), 'even a full-charge ram ring is light');
});

test('getting ripped shows big text, and ripping someone shows smaller text', () => {
  const view = { meId: 'a', balls: [{ id: 'a', name: 'Me', colorHex: '#22e5ff' }, { id: 'b', name: 'Rag Ripper', colorHex: '#ff3fd8' }] };
  const renderer = new Renderer({ getContext: () => ({}) });
  renderer.onEvent({ type: 'ko', id: 'a', by: 'b', x: 0, y: 0 }, view);
  assert.equal(renderer.banners.length, 1);
  assert.equal(renderer.banners[0].text, 'Rag Ripper RIPPED YOUR RAG');
  const big = renderer.banners[0].size;
  renderer.reset();
  renderer.onEvent({ type: 'ko', id: 'b', by: 'a', x: 0, y: 0 }, view);
  assert.equal(renderer.banners.length, 1);
  assert.equal(renderer.banners[0].text, "YOU RIPPED Rag Ripper's RAG");
  assert.ok(renderer.banners[0].size < big, 'the KO text is smaller');
  renderer.reset();
  renderer.onEvent({ type: 'ko', id: 'a', by: null, x: 0, y: 0 }, view);
  renderer.onEvent({ type: 'ko', id: 'b', by: null, x: 0, y: 0 }, view);
  assert.equal(renderer.banners.length, 0, 'falling on your own, or nobody you touched, shows nothing');
  const third = { meId: 'a', balls: [...view.balls, { id: 'c', name: 'C', colorHex: '#fff' }] };
  renderer.onEvent({ type: 'ko', id: 'c', by: 'b', x: 0, y: 0 }, third);
  assert.equal(renderer.banners.length, 0, 'other players’ KOs are not announced');
});

test('skip fast-forwards a local match straight to the results', () => {
  const local = new LocalSession({
    settings: { ...defaultSettings(), lives: 1 },
    players: [
      { id: 'a', name: 'A', weight: 3, color: 'cyan' },
      { id: 'b', name: 'B', weight: 3, color: 'red', bot: 'hard' },
      { id: 'c', name: 'C', weight: 3, color: 'lime', bot: 'hard' },
    ],
    meId: 'a',
    seed: 9,
  });
  const seen = [];
  local.onEvent = (e) => seen.push(e.type);
  for (let i = 0; i < 300; i++) local.update(DT);
  local.game.byId.get('a').x = 100;
  for (let i = 0; i < 200; i++) local.update(DT);
  assert.equal(local.game.byId.get('a').state, 'out');
  assert.ok(!local.finished);
  seen.length = 0;
  local.skipping = true;
  let frames = 0;
  while (!local.finished && frames++ < 2000) local.update(DT);
  assert.ok(local.finished, 'match reached the results');
  assert.ok(local.results().players.length === 3);
  assert.ok(seen.every((t) => t === 'elim'), 'only eliminations are reported while skipping');
});

test('drop-in landing shows a shockwave without floating text', () => {
  const renderer = new Renderer({ getContext: () => ({}) });
  const view = { meId: 'a', balls: [{ id: 'a', colorHex: '#22e5ff' }] };
  renderer.onEvent({ type: 'shock', id: 'a', x: 0, y: 0, r: 4.5 }, view);
  assert.ok(renderer.rings.some((r) => r.r1 === 4.5));
  assert.equal(renderer.texts.length, 0);
});

test('charged dashes and cancelled charges have their own effects', () => {
  const renderer = new Renderer({ getContext: () => ({}) });
  const view = { meId: 'a', balls: [{ id: 'a', colorHex: '#22e5ff' }] };
  renderer.onEvent({ type: 'dash', id: 'a', x: 0, y: 0, dx: 1, dy: 0, p: 1 }, view);
  const tap = Math.max(...renderer.rings.map((r) => r.r1));
  renderer.reset();
  renderer.onEvent({ type: 'dash', id: 'a', x: 0, y: 0, dx: 1, dy: 0, p: 2 }, view);
  assert.ok(Math.max(...renderer.rings.map((r) => r.r1)) > tap, 'a full charge launches with a bigger burst');
  renderer.reset();
  renderer.onEvent({ type: 'dash_cancel', id: 'a', x: 0, y: 0 }, view);
  assert.ok(renderer.rings.length > 0 && renderer.parts.length === 0);
  assert.equal(renderer.texts.length, 0);
  renderer.reset();
  renderer.onEvent({ type: 'hit', a: 'a', b: 'b', x: 1, y: 0, p: 10, dash: 'a', pw: 2 }, view);
  const strong = renderer.rings.filter((r) => r.c[0] === 34).reduce((m, r) => Math.max(m, r.r1), 0);
  renderer.reset();
  renderer.onEvent({ type: 'hit', a: 'a', b: 'b', x: 1, y: 0, p: 10, dash: 'a', pw: 1 }, view);
  const weak = renderer.rings.filter((r) => r.c[0] === 34).reduce((m, r) => Math.max(m, r.r1), 0);
  assert.ok(strong > weak, 'charged rams hit with a bigger shockwave');
});
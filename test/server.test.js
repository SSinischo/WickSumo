import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer, parseOrigins, originAllowed } from '../server/server.js';

let srv;
let url;

before(async () => {
  srv = createServer({ log: () => {} });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${srv.server.address().port}/ws`;
});

after(async () => {
  for (const r of srv.rooms.rooms.values()) r.stopLoop();
  for (const c of srv.wss.clients) c.terminate();
  await new Promise((r) => srv.wss.close(r));
  await new Promise((r) => srv.server.close(r));
});

class Client {
  constructor(token) {
    this.msgs = [];
    this.waiters = [];
    this.token = token;
  }
  async open(profile = {}) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => !(w.pred(m) && (w.res(m), true)));
    });
    await new Promise((r) => this.ws.on('open', r));
    this.send({ type: 'hello', token: this.token, name: 'Tester', color: 'cyan', weight: 2, ...profile });
    const w = await this.wait((m) => m.type === 'welcome');
    this.id = w.id;
    this.token = w.token;
    return this;
  }
  send(m) {
    this.ws.send(JSON.stringify(m));
  }
  wait(pred, ms = 4000) {
    const found = this.msgs.find(pred);
    if (found) {
      this.msgs.splice(this.msgs.indexOf(found), 1);
      return Promise.resolve(found);
    }
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout waiting for message')), ms);
      this.waiters.push({ pred, res: (m) => (clearTimeout(t), this.msgs.splice(this.msgs.indexOf(m), 1), res(m)) });
    });
  }
  lastRoom() {
    return [...this.msgs].reverse().find((m) => m.type === 'room');
  }
  close() {
    this.ws.close();
  }
}

test('static files are served and traversal is blocked', async () => {
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /WickSumo/);
  const js = await fetch(base + '/shared/engine.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const bad = await fetch(base + '/..%2f..%2fpackage.json');
  assert.ok([403, 404].includes(bad.status));
  const h = await fetch(base + '/healthz');
  assert.equal((await h.json()).ok, true);
});

test('host creates a room, friend joins by code, game runs with snapshots', async () => {
  const host = await new Client().open({ name: 'Host', color: 'gold' });
  host.send({ type: 'create', settings: { arena: 'hex', lives: 2 } });
  const joined = await host.wait((m) => m.type === 'joined');
  assert.match(joined.code, /^[A-Z]{4}$/);
  const room = await host.wait((m) => m.type === 'room' && m.members.length === 1);
  assert.equal(room.hostId, host.id);
  assert.equal(room.settings.arena, 'hex');

  const friend = await new Client().open({ name: 'Host', color: 'gold' });
  friend.send({ type: 'join', code: joined.code.toLowerCase() });
  await friend.wait((m) => m.type === 'joined');
  const r2 = await friend.wait((m) => m.type === 'room' && m.members.length === 2);
  const f = r2.members.find((m) => m.id === friend.id);
  assert.notEqual(f.color, 'gold', 'color made unique');
  assert.notEqual(f.name, 'Host', 'name made unique');

  // non-host cannot change settings
  friend.send({ type: 'settings', settings: { lives: 9 } });
  host.send({ type: 'addBot', difficulty: 'hard' });
  const r3 = await host.wait((m) => m.type === 'room' && m.members.length === 3);
  assert.equal(r3.settings.lives, 2);
  assert.equal(r3.members.find((m) => m.bot).bot, 'hard');

  friend.send({ type: 'ready', v: true });
  await host.wait((m) => m.type === 'room' && m.members.some((x) => x.id === friend.id && x.ready));
  friend.send({ type: 'start' }); // ignored, not host
  host.send({ type: 'start' });
  const start = await friend.wait((m) => m.type === 'start');
  assert.equal(start.init.players.length, 3);
  const snap = await friend.wait((m) => m.type === 's');
  assert.equal(snap.s.b.length, 3);
  assert.ok(typeof snap.s.a.t === 'string', 'hex tiles included');
  friend.send({ type: 'in', mx: 1, my: 0, act: 0, ax: 1, ay: 0 });
  await friend.wait((m) => m.type === 's' && m.s.ph === 1, 6000);

  // host leaves mid-game -> friend becomes host, game continues
  host.send({ type: 'leave' });
  const r4 = await friend.wait((m) => m.type === 'room' && m.hostId === friend.id);
  assert.equal(r4.phase, 'game');
  await friend.wait((m) => m.type === 's');
  friend.close();
  host.close();
});

test('spawn frequencies and damage multiplier synchronize and persist into online matches', async () => {
  const host = await new Client().open();
  let friend;
  try {
    host.send({ type: 'create', settings: { byFreq: 0, obstacleFreq: 0, damageMult: 0.25 } });
    const joined = await host.wait((m) => m.type === 'joined');
    friend = await new Client().open({ color: 'gold' });
    friend.send({ type: 'join', code: joined.code });
    await friend.wait((m) => m.type === 'joined');
    const initial = await friend.wait((m) => m.type === 'room');
    assert.equal(initial.settings.byFreq, 0);
    assert.equal(initial.settings.obstacleFreq, 0);
    assert.equal(initial.settings.damageMult, 0.25);

    host.send({ type: 'settings', settings: { byFreq: 2, obstacleFreq: 1, damageMult: 3 } });
    const enabled = await friend.wait((m) => m.type === 'room' && m.settings.damageMult === 3);
    assert.equal(enabled.settings.byFreq, 2);
    assert.equal(enabled.settings.obstacleFreq, 1);
    host.send({ type: 'settings', settings: { byFreq: 0, obstacleFreq: 0 } });
    const disabled = await friend.wait((m) => m.type === 'room' && m.settings.damageMult === 3 && m.settings.byFreq === 0);
    assert.equal(disabled.settings.obstacleFreq, 0);
    assert.equal(disabled.settings.damageMult, 3, 'partial updates preserve the multiplier');

    friend.send({ type: 'ready', v: true });
    await host.wait((m) => m.type === 'room' && m.members.some((p) => p.id === friend.id && p.ready));
    host.send({ type: 'start' });
    const start = await friend.wait((m) => m.type === 'start');
    assert.equal(start.init.settings.byFreq, 0);
    assert.equal(start.init.settings.obstacleFreq, 0);
    assert.equal(start.init.settings.damageMult, 3);
    assert.equal(srv.rooms.rooms.get(joined.code).game.settings.damageMult, 3);
  } finally {
    friend?.close();
    host.close();
  }
});

test('custom colors synchronize, remain unique, and cannot inject styles', async () => {
  const host = await new Client().open({ name: 'Host', color: '#123ABC' });
  let friend;
  let third;
  try {
    host.send({ type: 'create' });
    const joined = await host.wait((m) => m.type === 'joined');
    const initial = await host.wait((m) => m.type === 'room' && m.members.length === 1);
    assert.equal(initial.members[0].color, '#123abc');

    friend = await new Client().open({ name: 'Friend', color: '#123AbC' });
    friend.send({ type: 'join', code: joined.code });
    const room = await friend.wait((m) => m.type === 'room' && m.members.length === 2);
    assert.equal(room.members.find((m) => m.id === friend.id).color, 'cyan');

    host.send({ type: 'profile', color: '#22E5FF' });
    assert.equal((await host.wait((m) => m.type === 'error')).msg, 'That color is taken.');
    const afterPresetConflict = await host.wait((m) => m.type === 'room' && m.members.length === 2);
    assert.equal(afterPresetConflict.members.find((m) => m.id === host.id).color, '#123abc');

    friend.send({ type: 'profile', color: '#123ABC' });
    assert.equal((await friend.wait((m) => m.type === 'error')).msg, 'That color is taken.');
    friend.send({ type: 'profile', color: '#00FFAA' });
    const changed = await host.wait((m) => m.type === 'room' && m.members.some((p) => p.id === friend.id && p.color === '#00ffaa'));
    assert.equal(changed.members.find((m) => m.id === host.id).color, '#123abc');

    host.send({ type: 'profile', color: '#22E5FF' });
    await host.wait((m) => m.type === 'room' && m.members.some((p) => p.id === host.id && p.color === 'cyan'));
    third = await new Client().open({ name: 'Third', color: '#22e5ff' });
    third.send({ type: 'join', code: joined.code });
    const joinedThird = await third.wait((m) => m.type === 'room' && m.members.length === 3);
    assert.notEqual(joinedThird.members.find((m) => m.id === third.id).color, 'cyan');

    friend.send({ type: 'profile', color: '#22e5ff' });
    assert.equal((await friend.wait((m) => m.type === 'error')).msg, 'That color is taken.');
    friend.send({ type: 'profile', color: '#123456; color:red' });
    assert.equal((await friend.wait((m) => m.type === 'error')).msg, 'Invalid color.');
    const afterInvalid = await friend.wait((m) => m.type === 'room' && m.members.length === 3 && m.members.some((p) => p.id === friend.id && p.color === '#00ffaa'));
    assert.equal(afterInvalid.members.find((m) => m.id === friend.id).color, '#00ffaa');

    host.send({ type: 'start' });
    const start = await friend.wait((m) => m.type === 'start');
    assert.equal(start.init.players.find((p) => p.id === friend.id).color, '#00ffaa');
    assert.equal(start.init.players.find((p) => p.id === host.id).color, 'cyan');
  } finally {
    if (third) third.close();
    if (friend) friend.close();
    host.close();
  }
});

test('dash and dodge inputs reach the server game and settings are sanitized', async () => {
  const host = await new Client().open({ name: 'Dasher' });
  host.send({ type: 'create', settings: { dashSpeed: 99, dashCooldown: 9, dodgeCooldown: 7 } });
  await host.wait((m) => m.type === 'joined');
  const room = await host.wait((m) => m.type === 'room');
  assert.equal(room.settings.dashSpeed, 3, 'clamped to max');
  assert.equal(room.settings.dashCooldown, 9);
  host.send({ type: 'addBot', difficulty: 'easy' });
  await host.wait((m) => m.type === 'room' && m.members.length === 2);
  host.send({ type: 'start' });
  await host.wait((m) => m.type === 'start');
  const me = (m) => m.s.b.find((b) => b[0] === host.id);
  let seen = null;
  for (let i = 0; i < 400 && !seen; i++) {
    host.send({ type: 'in', mx: 1, my: 0, act: 0, ax: 1, ay: 0, dash: 1, dodge: 1 });
    const snap = await host.wait((m) => m.type === 's', 2000);
    const b = me(snap);
    if (b[6] === 2 && (b[12] > 0 || b[13] > 0)) seen = b;
  }
  assert.ok(seen, 'cooldowns appear in snapshots once an action fired');
  assert.ok(seen[13] > 5, 'dodge took priority and started its cooldown');
  let charge = null;
  for (let i = 0; i < 120 && !charge; i++) {
    host.send({ type: 'in', mx: 0, my: 0, act: 0, ax: -seen[1], ay: -seen[2], dash: 1 });
    const snap = await host.wait((m) => m.type === 's', 2000);
    seen = me(snap);
    if (seen[9] & 256) charge = seen;
  }
  assert.ok(charge, 'dash charge flag reaches online clients');
  assert.equal(charge[9] & 64, 0, 'not boosting during charge');
  assert.equal(charge[4], 0, 'charging freezes horizontal motion');
  assert.equal(charge[5], 0, 'charging freezes vertical motion');
  host.close();
});

test('holding dash online keeps the charge going until the button is released', async () => {
  const host = await new Client().open({ name: 'Charger' });
  const friend = await new Client().open({ name: 'Target' });
  try {
    host.send({ type: 'create', settings: { dashChargeTime: 2, dashChargeMax: 3 } });
    const joined = await host.wait((m) => m.type === 'joined');
    const room = await host.wait((m) => m.type === 'room');
    assert.equal(room.settings.dashChargeTime, 2);
    assert.equal(room.settings.dashChargeMax, 3);
    friend.send({ type: 'join', code: joined.code });
    await friend.wait((m) => m.type === 'joined');
    friend.send({ type: 'ready', v: true });
    await host.wait((m) => m.type === 'room' && m.members.some((x) => x.id === friend.id && x.ready));
    host.send({ type: 'start' });
    await host.wait((m) => m.type === 'start');
    const me = (m) => m.s.b.find((b) => b[0] === host.id);
    const aim = { mx: 0, my: 0, act: 0, ax: 1, ay: 0 };
    let row = null;
    for (let i = 0; i < 400 && !(row && row[6] === 2); i++) {
      host.send({ type: 'in', ...aim });
      row = me(await host.wait((m) => m.type === 's', 2000));
    }
    assert.ok(row && row[6] === 2, 'host is on the floor');
    host.send({ type: 'in', ...aim, dash: 1, dashHeld: 1 });
    let charging = 0;
    let lastCharge = 0;
    for (let i = 0; i < 24; i++) {
      host.send({ type: 'in', ...aim, dashHeld: 1 });
      row = me(await host.wait((m) => m.type === 's', 2000));
      if (row[9] & 256) {
        charging++;
        lastCharge = row[11];
        assert.equal(row[4], 0, 'frozen while charging');
        assert.equal(row[5], 0);
      }
    }
    assert.ok(charging >= 18, `still charging after holding for 0.8s (${charging} snapshots)`);
    assert.ok(lastCharge > 0.4, `charge time is in the snapshot (${lastCharge})`);
    host.send({ type: 'in', ...aim });
    let launched = false;
    for (let i = 0; i < 20 && !launched; i++) {
      launched = !!(me(await host.wait((m) => m.type === 's', 2000))[9] & 64);
    }
    assert.ok(launched, 'releasing the button launches the dash');
  } finally {
    friend.close();
    host.close();
  }
});
test('reconnecting with the session token resumes the same seat', async () => {
  const a = await new Client().open({ name: 'Alpha', color: '#A1B2C3' });
  a.send({ type: 'create' });
  const j = await a.wait((m) => m.type === 'joined');
  a.send({ type: 'addBot', difficulty: 'easy' });
  await a.wait((m) => m.type === 'room' && m.members.length === 2);
  a.send({ type: 'start' });
  await a.wait((m) => m.type === 'start');
  const token = a.token;
  const id = a.id;
  a.ws.terminate();
  await new Promise((r) => setTimeout(r, 150));
  const b = await new Client(token).open({ name: 'Alpha' });
  assert.equal(b.id, id, 'same member id');
  const joined = await b.wait((m) => m.type === 'joined');
  assert.equal(joined.code, j.code);
  const st = await b.wait((m) => m.type === 'start');
  assert.equal(st.resume, true);
  assert.equal(st.init.players.find((p) => p.id === id).color, '#a1b2c3');
  await b.wait((m) => m.type === 's');
  b.close();
});

test('joining an unknown room reports an error', async () => {
  const c = await new Client().open();
  c.send({ type: 'join', code: 'ZZZZ' });
  const e = await c.wait((m) => m.type === 'error');
  assert.equal(e.code, 'noroom');
  c.close();
});

test('room is full at 6 players; extra joiners spectate', async () => {
  const host = await new Client().open();
  host.send({ type: 'create' });
  const j = await host.wait((m) => m.type === 'joined');
  for (let i = 0; i < 5; i++) host.send({ type: 'addBot', difficulty: 'easy' });
  await host.wait((m) => m.type === 'room' && m.members.length === 6);
  host.send({ type: 'addBot', difficulty: 'easy' });
  const late = await new Client().open();
  late.send({ type: 'join', code: j.code });
  const r = await late.wait((m) => m.type === 'room' && m.members.length === 7);
  assert.equal(r.members.find((m) => m.id === late.id).spectator, true);
  assert.equal(r.members.filter((m) => !m.spectator).length, 6);
  host.close();
  late.close();
});

test('promoted spectators keep their custom color when it is available', async () => {
  const host = await new Client().open();
  let first;
  let second;
  try {
    host.send({ type: 'create' });
    const joined = await host.wait((m) => m.type === 'joined');
    for (let i = 0; i < 5; i++) host.send({ type: 'addBot', difficulty: 'easy' });
    const full = await host.wait((m) => m.type === 'room' && m.members.length === 6);
    const bots = full.members.filter((m) => m.bot);

    first = await new Client().open({ name: 'First', color: 'gold' });
    first.send({ type: 'join', code: joined.code });
    const firstRoom = await first.wait((m) => m.type === 'room' && m.members.length === 7);
    assert.equal(firstRoom.members.find((m) => m.id === first.id).spectator, true);
    first.send({ type: 'profile', color: '#A1B2C3' });
    await first.wait((m) => m.type === 'room' && m.members.some((p) => p.id === first.id && p.color === '#a1b2c3'));

    second = await new Client().open({ name: 'Second', color: '#a1b2c3' });
    second.send({ type: 'join', code: joined.code });
    const secondRoom = await second.wait((m) => m.type === 'room' && m.members.length === 8);
    assert.equal(secondRoom.members.find((m) => m.id === second.id).spectator, true);
    assert.equal(secondRoom.members.find((m) => m.id === second.id).color, '#a1b2c3');

    host.send({ type: 'removeBot', id: bots[0].id });
    const promoted = await first.wait((m) => m.type === 'room' && m.members.some((p) => p.id === first.id && !p.spectator));
    assert.equal(promoted.members.find((m) => m.id === first.id).color, '#a1b2c3');

    host.send({ type: 'removeBot', id: bots[1].id });
    const promotedSecond = await second.wait((m) => m.type === 'room' && m.members.some((p) => p.id === second.id && !p.spectator));
    assert.notEqual(promotedSecond.members.find((m) => m.id === second.id).color, '#a1b2c3');
  } finally {
    if (second) second.close();
    if (first) first.close();
    host.close();
  }
});

test('healthz can be read from other sites', async () => {
  const base = url.replace('ws://', 'http://').replace(/\/ws$/, '');
  const res = await fetch(base + '/healthz');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('ALLOWED_ORIGINS limits which sites can open a game connection', async () => {
  assert.deepEqual(parseOrigins(' https://a.example/, https://b.example ,'), ['https://a.example', 'https://b.example']);
  assert.equal(originAllowed('https://evil.example', 'game.example', []), true, 'no list: anyone');
  assert.equal(originAllowed('https://a.example', 'game.example', ['https://a.example']), true);
  assert.equal(originAllowed('https://evil.example', 'game.example', ['https://a.example']), false);
  assert.equal(originAllowed('https://game.example', 'game.example', ['https://a.example']), true, 'own page');
  assert.equal(originAllowed(undefined, 'game.example', ['https://a.example']), true, 'non-browser client');

  const s = createServer({ log: () => {}, allowedOrigins: ['https://a.example'] });
  await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const wsUrl = `ws://127.0.0.1:${s.server.address().port}/ws`;
  const attempt = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(wsUrl, { origin });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('error', () => resolve('error'));
  });
  try {
    assert.equal(await attempt('https://a.example'), 'open');
    assert.equal(await attempt('https://evil.example'), 401);
  } finally {
    for (const c of s.wss.clients) c.terminate();
    await new Promise((r) => s.wss.close(r));
    await new Promise((r) => s.server.close(r));
  }
});

// WickSumo app controller: screens, lobbies (local + online), match lifecycle.
import {
  COLORS,
  COLOR_IDS,
  WEIGHT_NAMES,
  DEFAULT_WEIGHT,
  DIFFICULTIES,
  BOT_NAMES,
  MAX_PLAYERS,
  MIN_PLAYERS,
  TUNE,
  colorHex,
  sanitizeColor,
  defaultSettings,
  sanitizeSettings,
  sanitizeName,
  sanitizeWeight,
  displayStats,
  ballStats,
} from '../shared/config.js';
import { Background } from './bg.js';
import { BallPreview } from './mesh.js';
import { Renderer } from './renderer.js';
import { Input } from './input.js';
import { Audio } from './audio.js';
import { Hud } from './hud.js';
import { Net } from './net.js';
import { findServer } from './online.js';
import { LocalSession, NetSession } from './session.js';
import { SettingsForm, renderPlayers } from './lobby.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('wicksumo.' + k);
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('wicksumo.' + k, JSON.stringify(v));
    } catch {}
  },
};
const isTouch = matchMedia('(pointer: coarse)').matches;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ------------------------------------------------------------------ state
const app = {
  screen: 'home',
  prevScreen: 'home',
  profile: (() => {
    const p = store.get('profile', null) || {};
    return {
      name: sanitizeName(p.name, 'Player'),
      color: sanitizeColor(p.color) || COLOR_IDS[Math.floor(Math.random() * 6)],
      weight: p.weight === undefined ? DEFAULT_WEIGHT : sanitizeWeight(p.weight),
    };
  })(),
  prefs: { sfx: 0.8, music: 0.4, haptics: true, quality: 'auto', fps: false, ...store.get('prefs', {}) },
  mode: null, // 'local' | 'online'
  local: store.get('local', null),
  room: null,
  you: null,
  session: null,
  net: null,
  places: new Map(),
  results: null,
  firstMatch: !store.get('played', false),
  takenColors: new Set(),
  lastMatch: null,
};
if (!app.local || !app.local.settings) app.local = { settings: defaultSettings(), bots: null };
app.local.settings = sanitizeSettings(app.local.settings);
if (!store.get('profile', null)) store.set('profile', app.profile);

const bg = new Background($('#bg'));
const renderer = new Renderer($('#game'));
renderer.setQuality(app.prefs.quality);
const audio = new Audio();
audio.setSfx(app.prefs.sfx);
audio.setMusic(app.prefs.music);
const hud = new Hud();
const previews = {
  home: new BallPreview($('#home-ball')),
  char: new BallPreview($('#char-ball')),
  results: new BallPreview($('#winner-ball')),
};
const input = new Input({
  layer: $('#touch-layer'),
  joystick: $('#joystick'),
  knob: $('#joy-knob'),
  byButton: $('#by-button'),
  dashButton: $('#dash-button'),
  dodgeButton: $('#dodge-button'),
  onPause: () => togglePause(),
});

// ------------------------------------------------------------------ screens
function show(name) {
  if (name !== app.screen) app.prevScreen = app.screen;
  app.screen = name;
  for (const s of $$('.screen')) s.classList.toggle('active', s.dataset.screen === name);
  document.body.classList.toggle('in-game', name === 'game');
  input.enabled = name === 'game';
  if (name !== 'game') {
    input.resetAll();
    hud.hide();
    audio.aimStop();
  }
  if (name === 'home') refreshHome();
}

function toast(msg, error = false, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), ms);
}

function overlay(id, on) {
  $('#' + id).classList.toggle('show', on);
}

function haptic(ms) {
  if (app.prefs.haptics && navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {}
  }
}

function refreshHome() {
  $('#home-name').textContent = app.profile.name;
  $('#home-class').textContent = WEIGHT_NAMES[app.profile.weight];
  previews.home.set(colorHex(app.profile.color), 0.86 + 0.2 * (app.profile.weight / 6));
}

function saveProfile() {
  store.set('profile', app.profile);
  refreshHome();
  if (app.mode === 'online' && app.net) app.net.send({ type: 'profile', ...app.profile });
  if (app.mode === 'local') renderLobby();
}

// ------------------------------------------------------------------ character select
let previewColor = null;

function buildCharScreen() {
  const sw = $('#swatches');
  sw.innerHTML = '';
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = c.hex;
    b.style.background = `linear-gradient(135deg, ${c.hex}, color-mix(in srgb, ${c.hex} 55%, #000))`;
    b.title = c.name;
    b.setAttribute('aria-label', c.name);
    b.dataset.color = c.id;
    b.addEventListener('click', () => {
      previewColor = null;
      app.profile.color = c.id;
      audio.play('click');
      updateCharScreen();
      saveProfile();
    });
    sw.appendChild(b);
  }
  const custom = $('#custom-color');
  custom.addEventListener('input', () => {
    previewColor = sanitizeColor(custom.value);
    updateCharScreen();
  });
  custom.addEventListener('change', () => {
    const color = sanitizeColor(custom.value);
    previewColor = null;
    if (!color) {
      toast('Invalid color.', true);
    } else if (app.takenColors.has(color) && color !== app.profile.color) {
      toast('That color is taken.', true);
    } else {
      app.profile.color = color;
      audio.play('click');
      updateCharScreen();
      saveProfile();
      return;
    }
    updateCharScreen();
  });
  custom.addEventListener('cancel', () => {
    previewColor = null;
    updateCharScreen();
  });
  const w = $('#weight');
  w.addEventListener('input', () => {
    app.profile.weight = sanitizeWeight(w.value);
    updateCharScreen();
  });
  w.addEventListener('change', () => saveProfile());
  const n = $('#char-name');
  n.addEventListener('input', () => {
    app.profile.name = sanitizeName(n.value, 'Player');
  });
  n.addEventListener('change', () => saveProfile());
  n.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') n.blur();
  });
}

function updateCharScreen() {
  const p = app.profile;
  const selectedColor = previewColor || p.color;
  for (const b of $$('.swatch')) {
    const selected = b.dataset.color === selectedColor;
    const taken = app.takenColors.has(b.dataset.color) && b.dataset.color !== p.color;
    b.classList.toggle('sel', selected);
    b.classList.toggle('taken', taken);
    b.disabled = taken;
    b.setAttribute('aria-pressed', String(selected));
  }
  $('#custom-color-wrap').classList.toggle('sel', !COLOR_IDS.includes(selectedColor));
  if (previewColor === null) $('#custom-color').value = colorHex(p.color);
  $('#weight').value = p.weight;
  $('#weight-name').textContent = WEIGHT_NAMES[p.weight];
  if (document.activeElement !== $('#char-name')) $('#char-name').value = p.name;
  const st = displayStats(p.weight);
  $('#stats').innerHTML = [
    ['Speed', st.speed],
    ['Agility', st.agility],
    ['Power', st.power],
    ['Stability', st.grip],
  ]
    .map(([k, v]) => `<span>${k}</span><div class="stat-bar"><i style="width:${Math.round(v * 100)}%"></i></div>`)
    .join('');
  previews.char.set(colorHex(selectedColor), 0.8 + 0.28 * (p.weight / 6));
}

function openChar() {
  previewColor = null;
  if (app.screen !== 'lobby') app.takenColors.clear();
  updateCharScreen();
  show('char');
}

// ------------------------------------------------------------------ local lobby
function localMembers() {
  const me = { id: 'me', name: app.profile.name, color: app.profile.color, weight: app.profile.weight, bot: null, ready: true, connected: true };
  return [me, ...app.local.bots];
}

function ensureLocalBots() {
  if (!Array.isArray(app.local.bots) || !app.local.bots.length) {
    app.local.bots = [];
    for (let i = 0; i < 3; i++) addLocalBot('medium', true);
  }
  // keep colors unique vs the player
  const used = new Set([app.profile.color]);
  for (const b of app.local.bots) {
    if (used.has(b.color)) b.color = COLOR_IDS.find((c) => !used.has(c));
    used.add(b.color);
  }
}

function addLocalBot(diff, silent) {
  if (app.local.bots.length + 1 >= MAX_PLAYERS) return;
  const used = new Set([app.profile.color, ...app.local.bots.map((b) => b.color)]);
  const free = COLOR_IDS.filter((c) => !used.has(c));
  const names = new Set(app.local.bots.map((b) => b.name));
  const pool = BOT_NAMES.filter((n) => !names.has(n));
  app.local.bots.push({
    id: 'bot' + Math.random().toString(36).slice(2, 7),
    name: pool[Math.floor(Math.random() * pool.length)] || 'Bot',
    color: free[Math.floor(Math.random() * free.length)] || COLOR_IDS[0],
    weight: Math.floor(Math.random() * 7),
    bot: diff,
    ready: true,
    connected: true,
  });
  if (!silent) {
    store.set('local', app.local);
    renderLobby();
  }
}

function openLocalLobby() {
  app.mode = 'local';
  ensureLocalBots();
  store.set('local', app.local);
  renderLobby();
  show('lobby');
}

// ------------------------------------------------------------------ lobby rendering (both modes)
const settingsForm = new SettingsForm($('#settings-form'), (key, v, live) => {
  if (app.mode === 'local') {
    app.local.settings = sanitizeSettings({ ...app.local.settings, [key]: v });
    if (!live) store.set('local', app.local);
  } else if (app.mode === 'online' && app.net) {
    clearTimeout(settingsForm.timer);
    const send = () => app.net.send({ type: 'settings', settings: { [key]: v } });
    if (live) settingsForm.timer = setTimeout(send, 120);
    else send();
  }
  if (!live) audio.play('click');
});

function lobbyState() {
  if (app.mode === 'local') {
    return { members: localMembers(), youId: 'me', hostId: 'me', settings: app.local.settings, code: null, phase: 'lobby' };
  }
  const r = app.room;
  if (!r) return null;
  return { members: r.members, youId: app.you, hostId: r.hostId, settings: r.settings, code: r.code, phase: r.phase };
}

function renderLobby() {
  const st = lobbyState();
  if (!st) return;
  const isHost = st.youId === st.hostId;
  const online = app.mode === 'online';
  $('#lobby-title').textContent = online ? 'Online lobby' : 'Vs Bots';
  $('#room-code-wrap').style.display = online ? '' : 'none';
  $('#room-code').textContent = st.code || '----';
  const count = renderPlayers($('#player-list'), {
    members: st.members,
    youId: st.youId,
    hostId: st.hostId,
    editable: isHost,
    onEdit: () => openChar(),
    onRemove: (m) => {
      audio.play('click');
      if (!online) {
        app.local.bots = app.local.bots.filter((b) => b.id !== m.id);
        store.set('local', app.local);
        renderLobby();
      } else app.net.send({ type: m.bot ? 'removeBot' : 'kick', id: m.id });
    },
    onCycleBot: (m) => {
      audio.play('click');
      const next = DIFFICULTIES[(DIFFICULTIES.indexOf(m.bot) + 1) % DIFFICULTIES.length];
      if (!online) {
        const b = app.local.bots.find((x) => x.id === m.id);
        if (b) b.bot = next;
        store.set('local', app.local);
        renderLobby();
      } else app.net.send({ type: 'botDiff', id: m.id, difficulty: next });
    },
  });
  $('#player-count').textContent = `${count}/${MAX_PLAYERS}`;
  $('#add-bot').style.display = isHost && count < MAX_PLAYERS ? '' : 'none';
  $('#host-note').textContent = isHost ? '' : 'Host controls these';
  settingsForm.update(st.settings, isHost);
  const btnStart = $('#btn-start');
  const btnReady = $('#btn-ready');
  btnStart.style.display = isHost ? '' : 'none';
  btnStart.disabled = count < MIN_PLAYERS;
  const me = st.members.find((m) => m.id === st.youId);
  btnReady.style.display = online && !isHost && me && !me.spectator ? '' : 'none';
  btnReady.classList.toggle('on', !!(me && me.ready));
  btnReady.querySelector('b').textContent = me && me.ready ? 'Ready ✓' : 'Ready';
  app.takenColors = new Set(st.members.filter((m) => m.id !== st.youId && !m.spectator).map((m) => m.color));
  if (app.screen === 'char') updateCharScreen();
}

// ------------------------------------------------------------------ online
function ensureNet() {
  if (app.net) return app.net;
  app.net = new Net({
    onMessage: onNetMessage,
    onStatus: (s, msg) => {
      if (s === 'reconnecting') toast('Connection lost, reconnecting…', true, 4000);
      else if (s === 'open' && app.room) toast('Reconnected');
      else if (s === 'failed') {
        overlay('connecting', false);
        if (app.mode === 'online') {
          toast(msg || 'Could not reach the server', true, 4000);
          leaveOnline(true);
        }
      }
    },
  });
  return app.net;
}

async function goOnline(action, code) {
  audio.unlock();
  app.mode = 'online';
  overlay('connecting', true);
  $('#connecting-text').textContent = action === 'create' ? 'Creating room…' : `Joining ${code}…`;
  const server = await findServer();
  if (app.mode !== 'online') return; // cancelled while checking
  if (!server) {
    overlay('connecting', false);
    app.mode = null;
    toast('Online play isn’t available right now. Try Vs Bots!', true, 4500);
    return;
  }
  const net = ensureNet();
  net.serverUrl = server;
  try {
    if (!net.id) await net.connect({ ...app.profile });
    if (action === 'create') net.send({ type: 'create', settings: app.local.settings });
    else net.send({ type: 'join', code });
  } catch (err) {
    overlay('connecting', false);
    toast('Could not reach the multiplayer server. Is it running?', true, 4500);
    app.mode = null;
  }
}

function leaveOnline(silent) {
  if (app.net) {
    if (!silent) app.net.send({ type: 'leave' });
    const n = app.net;
    setTimeout(() => n.close(), 100);
  }
  app.net = null;
  app.room = null;
  app.you = null;
  app.mode = null;
  endSession();
  document.body.classList.remove('online');
  history.replaceState(null, '', location.pathname);
  show('home');
}

function onNetMessage(msg, recv) {
  switch (msg.type) {
    case 'joined':
      app.you = msg.you;
      overlay('connecting', false);
      document.body.classList.add('online');
      history.replaceState(null, '', `${location.pathname}?join=${msg.code}`);
      break;
    case 'room': {
      const prevPhase = app.room?.phase;
      app.room = msg;
      const me = msg.members.find((m) => m.id === app.you);
      if (me && !me.spectator) {
        // Mirror server-side adjustments (unique color/name) for this room without overwriting the saved profile.
        if (me.color !== app.profile.color || me.name !== app.profile.name) {
          app.profile.color = me.color;
          app.profile.name = me.name;
          refreshHome();
        }
      }
      renderLobby();
      if (app.screen === 'results') updateResultsButtons();
      if (msg.phase === 'lobby' && (app.screen === 'home' || app.screen === 'results' || (prevPhase !== 'lobby' && app.screen === 'game'))) {
        endSession();
        show('lobby');
      }
      if (msg.phase === 'results' && app.screen === 'home') show('lobby');
      break;
    }
    case 'start': {
      overlay('connecting', false);
      overlay('pause', false);
      const s = new NetSession({ init: msg.init, meId: app.you, net: app.net });
      startSession(s, { online: true, resume: msg.resume });
      break;
    }
    case 's':
      if (app.session && app.session.kind === 'net') app.session.onSnapshot(msg.s, msg.ev, recv);
      break;
    case 'end':
      if (app.session && app.session.kind === 'net') {
        app.session.ended = true;
        setTimeout(() => showResults(msg.results), app.screen === 'game' ? 900 : 0);
      } else showResults(msg.results);
      break;
    case 'notice':
      toast(msg.msg);
      break;
    case 'emote':
      if (app.screen === 'game') {
        renderer.emote(msg.id, { gg: 'GG', wow: 'WOW', lol: 'LOL', rip: 'RIP', yaga: '✎ Baba Yaga', hi: '👋' }[msg.e] || '!');
        audio.play('emote');
      }
      break;
    case 'error':
      overlay('connecting', false);
      toast(msg.msg, true, 3500);
      if (!app.room) {
        app.mode = null;
        if (msg.code === 'noroom') history.replaceState(null, '', location.pathname);
      }
      break;
    case 'kicked':
      toast(msg.reason || 'Removed from room', true);
      leaveOnline(true);
      break;
    default:
  }
}

// ------------------------------------------------------------------ match lifecycle
function startLocalMatch(quick) {
  audio.unlock();
  app.mode = 'local';
  let settings = app.local.settings;
  let bots = app.local.bots;
  if (quick) {
    settings = sanitizeSettings({ ...defaultSettings() });
    ensureLocalBots();
    const used = new Set([app.profile.color]);
    bots = Array.from({ length: 3 }, (_, i) => {
      const color = COLOR_IDS.find((c) => !used.has(c) && Math.random() < 0.5) || COLOR_IDS.find((c) => !used.has(c));
      used.add(color);
      return { id: 'q' + i, name: BOT_NAMES[(Math.random() * BOT_NAMES.length) | 0] + (i ? '' : ''), color, weight: Math.floor(Math.random() * 7), bot: 'medium' };
    });
    const names = new Set();
    for (const b of bots) {
      while (names.has(b.name)) b.name = BOT_NAMES[(Math.random() * BOT_NAMES.length) | 0];
      names.add(b.name);
    }
  }
  const players = [{ id: 'me', name: app.profile.name, color: app.profile.color, weight: app.profile.weight, bot: null }, ...bots.map((b) => ({ id: b.id, name: b.name, color: b.color, weight: b.weight, bot: b.bot }))];
  app.lastMatch = { settings, players, quick };
  const s = new LocalSession({ settings, players, meId: 'me', seed: (Math.random() * 2 ** 31) | 0 });
  startSession(s, { online: false });
}

function startSession(s, { online, resume }) {
  endSession();
  app.session = s;
  app.places = new Map();
  app.results = null;
  renderer.reset();
  s.onEvent = onGameEvent;
  const view = s.update(0);
  const hint = app.firstMatch
    ? input.usingTouch
      ? 'Drag on the left to roll'
      : 'Steer with the mouse or WASD · Left click = Dash (hold to charge) · Right click = Dodge · Space = Baba Yaga'
    : '';
  hud.actionHint = input.usingTouch ? 'Hold the Baba Yaga button to aim, release to fire' : 'Hold Space to aim · release to fire';
  hud.start(view, { online, hint, ffwd: !online });
  overlay('pause', false);
  show('game');
  if (isTouch && !document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement
      .requestFullscreen({ navigationUI: 'hide' })
      .then(() => screen.orientation?.lock?.('landscape').catch(() => {}))
      .catch(() => {});
  }
  audio.wantMusic(app.prefs.music > 0);
  if (!resume) store.set('played', true);
  app.firstMatch = false;
}

function endSession() {
  if (app.session) app.session.destroy();
  app.session = null;
  audio.aimStop();
  audio.wantMusic(false);
}

function onGameEvent(e, view) {
  renderer.onEvent(e, view);
  hud.onEvent(e, view);
  const me = view.meId;
  switch (e.type) {
    case 'hit': {
      const mine = e.a === me || e.b === me;
      audio.play('hit', { power: e.p * (mine ? 1 : 0.75) });
      if (mine && e.p > 4) haptic(Math.min(45, 10 + e.p * 2));
      break;
    }
    case 'byhit':
      audio.play('byhit');
      if (e.target === me || e.id === me) haptic(90);
      break;
    case 'fire':
      audio.play('fire');
      if (e.id === me) haptic(30);
      break;
    case 'dash':
      audio.play('dash');
      if (e.id === me) haptic(20);
      break;
    case 'dodge':
      audio.play('dodge');
      if (e.id === me) haptic(12);
      break;
    case 'ko':
      audio.play('ko');
      if (e.id === me) haptic([60, 40, 120]);
      break;
    case 'fall':
      audio.play('fall');
      break;
    case 'land':
      audio.play('land');
      break;
    case 'shock':
      audio.play('shock');
      if (e.id === me) haptic(35);
      break;
    case 'count':
      audio.play('count');
      break;
    case 'go':
      audio.play('go');
      break;
    case 'pu_spawn':
      audio.play('pu_spawn');
      break;
    case 'pu_pick':
      audio.play('pu_pick');
      if (e.id === me) haptic(40);
      break;
    case 'zone_warn':
      audio.play('zone_warn');
      break;
    case 'zone_drop':
      audio.play('zone_drop');
      break;
    case 'obst_rise':
      audio.play('obst');
      break;
    case 'camp':
      if (e.id === me) audio.play('camp');
      break;
    case 'sudden':
      audio.play('sudden');
      break;
    case 'bump':
      audio.play('bump');
      break;
    case 'elim':
      app.places.set(e.id, e.place);
      break;
    case 'over':
      if (e.winner === me) audio.play('win');
      break;
    default:
  }
}

function showResults(res) {
  if (!res) return;
  app.results = res;
  endSession();
  overlay('pause', false);
  const me = app.mode === 'online' ? app.you : 'me';
  const mine = res.players.find((p) => p.id === me);
  const winner = res.players.find((p) => p.id === res.winner);
  const title = $('#results-title');
  let t;
  let lose = false;
  if (res.draw) t = 'Draw';
  else if (mine && mine.place === 1) t = 'Victory';
  else if (mine) {
    t = `#${mine.place}`;
    lose = true;
  } else t = 'Match over';
  title.textContent = t;
  title.classList.toggle('lose', lose);
  title.style.animation = 'none';
  void title.offsetWidth;
  title.style.animation = '';
  $('#results-sub').textContent = winner ? `${winner.id === me ? 'You win' : winner.name + ' wins'} · ${Math.round(res.duration)}s` : `${Math.round(res.duration)}s`;
  previews.results.set(colorHex(winner ? winner.color : app.profile.color), 1);
  const dmg = res.damage !== false;
  const rows = res.players
    .map(
      (p) =>
        `<tr class="${p.id === me ? 'me' : ''}"><td class="place ${p.place === 1 ? 'p1' : ''}">${p.place}</td><td class="name"><span class="p-dot" style="display:inline-block;width:0.9rem;height:0.9rem;vertical-align:-0.1rem;margin-right:0.4rem;background:${colorHex(p.color)}"></span>${esc(p.id === me ? p.name + ' (you)' : p.name)}${p.bot ? ` <span class="tag ${p.bot}">${p.bot}</span>` : ''}</td><td>${p.kos}</td><td>${p.falls}</td><td>${dmg ? (p.dmgGiven ?? 0) : '–'}</td><td>${dmg ? (p.dmgTaken ?? 0) : '–'}</td><td>${dmg ? p.maxDamage + '%' : '–'}</td><td>${p.dist ?? 0}</td><td>${p.byHits}/${p.byShots}</td></tr>`,
    )
    .join('');
  $('#results-table').innerHTML = `<thead><tr><th>#</th><th style="text-align:left">Player</th><th>KOs</th><th>Falls</th><th title="Damage dealt">Dealt</th><th title="Damage taken">Taken</th><th title="Highest damage %">Peak</th><th title="Distance travelled">Dist</th><th>Yaga</th></tr></thead><tbody>${rows}</tbody>`;
  updateResultsButtons();
  if (mine && mine.place !== 1) audio.play('lose');
  show('results');
}

function updateResultsButtons() {
  const online = app.mode === 'online';
  const isHost = online ? app.room && app.room.hostId === app.you : true;
  $('#btn-rematch').disabled = !isHost;
  $('#btn-to-lobby').disabled = online && !isHost;
  $('#btn-rematch').querySelector('b').textContent = isHost ? 'Rematch ↻' : 'Waiting for host';
}

function togglePause(force) {
  if (app.screen !== 'game' || !app.session) return;
  const el = $('#pause');
  const on = force !== undefined ? force : !el.classList.contains('show');
  overlay('pause', on);
  $('#btn-restart').style.display = app.session.kind === 'local' ? '' : 'none';
  $('#pause h2').textContent = app.session.kind === 'local' ? 'Paused' : 'Menu';
  if (app.session.kind === 'local') app.session.paused = on;
  if (on) audio.aimStop();
}

// ------------------------------------------------------------------ actions
function onAction(action, el) {
  audio.unlock();
  switch (action) {
    case 'quick':
      audio.play('click');
      startLocalMatch(true);
      break;
    case 'bots':
      audio.play('click');
      openLocalLobby();
      break;
    case 'host':
      audio.play('click');
      goOnline('create');
      break;
    case 'char':
      audio.play('click');
      openChar();
      break;
    case 'char-back':
    case 'char-done':
      audio.play('click');
      previewColor = null;
      app.profile.name = sanitizeName($('#char-name').value, 'Player');
      saveProfile();
      show(app.prevScreen === 'lobby' && app.mode ? 'lobby' : 'home');
      break;
    case 'howto':
      overlay('howto', true);
      break;
    case 'close-howto':
      overlay('howto', false);
      break;
    case 'settings':
      syncPrefsUI();
      overlay('settings', true);
      break;
    case 'close-settings':
      overlay('settings', false);
      break;
    case 'fullscreen':
      if (document.fullscreenElement) document.exitFullscreen?.();
      else document.documentElement.requestFullscreen?.().catch(() => toast('Fullscreen not available here'));
      break;
    case 'lobby-leave':
      audio.play('click');
      if (app.mode === 'online') leaveOnline(false);
      else {
        app.mode = null;
        show('home');
      }
      break;
    case 'share':
      shareRoom();
      break;
    case 'ready': {
      const me = app.room?.members.find((m) => m.id === app.you);
      app.net?.send({ type: 'ready', v: !(me && me.ready) });
      audio.play('click');
      break;
    }
    case 'start':
      audio.play('click');
      if (app.mode === 'local') startLocalMatch(false);
      else {
        const unready = app.room.members.filter((m) => !m.bot && !m.spectator && !m.ready && m.id !== app.room.hostId);
        if (unready.length && !el.dataset.confirm) {
          el.dataset.confirm = '1';
          toast(`${unready.length} player(s) not ready. Tap Start again to go anyway.`);
          setTimeout(() => delete el.dataset.confirm, 3000);
          return;
        }
        delete el.dataset.confirm;
        app.net.send({ type: 'start' });
      }
      break;
    case 'pause':
      togglePause();
      break;
    case 'resume':
      togglePause(false);
      break;
    case 'restart':
      overlay('pause', false);
      if (app.lastMatch) startLocalMatch(app.lastMatch.quick);
      break;
    case 'quit':
      overlay('pause', false);
      if (app.mode === 'online') leaveOnline(false);
      else {
        endSession();
        show(app.lastMatch?.quick ? 'home' : 'lobby');
        if (!app.lastMatch?.quick) renderLobby();
      }
      break;
    case 'ffwd': {
      const s = app.session;
      if (s && s.kind === 'local' && !s.skipping && !s.finished) {
        s.skipping = true;
        s.paused = false;
        el.disabled = true;
        el.classList.add('on');
        el.textContent = 'Skipping…';
      }
      break;
    }
    case 'emote':
      $('#emote-bar').classList.toggle('show');
      break;
    case 'home':
      if (app.mode === 'online') leaveOnline(false);
      else {
        app.mode = null;
        show('home');
      }
      break;
    case 'to-lobby':
      if (app.mode === 'online') app.net?.send({ type: 'toLobby' });
      else {
        if (app.lastMatch?.quick) {
          openLocalLobby();
        } else {
          renderLobby();
          show('lobby');
        }
      }
      break;
    case 'rematch':
      if (app.mode === 'online') app.net?.send({ type: 'start' });
      else if (app.lastMatch) startLocalMatch(app.lastMatch.quick);
      break;
    case 'cancel-connect':
      overlay('connecting', false);
      leaveOnline(true);
      break;
    default:
  }
}

async function shareRoom() {
  const code = app.room?.code;
  if (!code) return;
  const url = `${location.origin}${location.pathname}?join=${code}`;
  try {
    if (navigator.share && isTouch) {
      await navigator.share({ title: 'WickSumo', text: `Join my WickSumo room: ${code}`, url });
      return;
    }
  } catch {}
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied');
  } catch {
    toast(`Room code: ${code}`);
  }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el) onAction(el.dataset.action, el);
  const bot = e.target.closest('[data-bot]');
  if (bot) {
    audio.play('click');
    if (app.mode === 'local') addLocalBot(bot.dataset.bot);
    else app.net?.send({ type: 'addBot', difficulty: bot.dataset.bot });
  }
  const em = e.target.closest('[data-emote]');
  if (em) {
    app.net?.send({ type: 'emote', e: em.dataset.emote });
    $('#emote-bar').classList.remove('show');
  }
});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('#join-code')
    .value.toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 4);
  if (code.length !== 4) {
    toast('Enter the 4-letter room code', true);
    $('#join-code').focus();
    return;
  }
  $('#join-code').blur();
  goOnline('join', code);
});
$('#join-code').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
});

// ------------------------------------------------------------------ preferences
function syncPrefsUI() {
  $('#pref-sfx').value = app.prefs.sfx;
  $('#pref-music').value = app.prefs.music;
  $('#pref-haptics').checked = app.prefs.haptics;
  $('#pref-quality').value = app.prefs.quality;
  $('#pref-fps').checked = app.prefs.fps;
}
function savePrefs() {
  store.set('prefs', app.prefs);
}
$('#pref-sfx').addEventListener('input', (e) => {
  app.prefs.sfx = +e.target.value;
  audio.setSfx(app.prefs.sfx);
  savePrefs();
});
$('#pref-sfx').addEventListener('change', () => audio.play('hit', { power: 8 }));
$('#pref-music').addEventListener('input', (e) => {
  app.prefs.music = +e.target.value;
  audio.setMusic(app.prefs.music);
  if (app.screen === 'game') audio.wantMusic(app.prefs.music > 0);
  savePrefs();
});
$('#pref-haptics').addEventListener('change', (e) => {
  app.prefs.haptics = e.target.checked;
  savePrefs();
  haptic(30);
});
$('#pref-quality').addEventListener('change', (e) => {
  app.prefs.quality = e.target.value;
  renderer.setQuality(app.prefs.quality);
  savePrefs();
});
$('#pref-fps').addEventListener('change', (e) => {
  app.prefs.fps = e.target.checked;
  savePrefs();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    input.resetAll();
    if (app.screen === 'game' && app.session?.kind === 'local' && !app.session.finished) togglePause(true);
  }
});
document.addEventListener('pointerdown', () => audio.unlock(), { once: true });
document.addEventListener('keydown', () => audio.unlock(), { once: true });
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// ------------------------------------------------------------------ main loop
let last = performance.now();
let fpsAcc = 0;
let fpsN = 0;
function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  if (app.screen === 'game' && app.session) {
    const s = app.session;
    const view = s.view;
    const me = view.balls.find((b) => b.id === view.meId);
    const paused = (s.kind === 'local' && s.paused) || $('#pause').classList.contains('show');
    input.touchActionsEnabled = !!me && me.state === 'alive' && view.phase === 'play' && !paused;
    const inp = input.read(me, renderer.cam);
    if (!paused) s.setInput(inp);
    else s.setInput({ mx: 0, my: 0, act: false, ax: 0, ay: 0 });
    s.update(dt);
    view.onTileFall = tileFallSound;
    renderer.render(view, dt);
    const spectator = app.mode === 'online' && !me;
    hud.update(view, dt, { places: app.places, mode: input.mode, spectator, paused, ping: app.mode === 'online' ? app.net?.rtt : undefined });
    // aim / dash charge tone
    if (me && (me.aiming || me.charging)) {
      audio.aimStart();
      audio.aimUpdate(me.charging ? me.chargeFrac : Math.min(1, me.aimTime / TUNE.byMaxAim));
    } else audio.aimStop();
    if (s.kind === 'local' && s.finished && !app.results) showResults(s.results());
  } else {
    if (app.screen !== 'game') bg.render(dt);
    const p = previews[app.screen];
    if (p) p.draw(dt);
  }
  if (app.prefs.fps) {
    fpsAcc += dt;
    fpsN++;
    if (fpsAcc > 0.5) {
      $('#fps').textContent = `${Math.round(fpsN / fpsAcc)} fps · ${renderer.dpr?.toFixed(2) || ''}x`;
      fpsAcc = 0;
      fpsN = 0;
    }
  } else if ($('#fps').textContent) $('#fps').textContent = '';
  requestAnimationFrame(frame);
}

let lastTileSound = 0;
function tileFallSound() {
  const now = performance.now();
  if (now - lastTileSound > 70) {
    lastTileSound = now;
    audio.play('tile');
  }
}

// ------------------------------------------------------------------ boot
buildCharScreen();
refreshHome();
show('home');
requestAnimationFrame(frame);

findServer().then((server) => {
  const hint = $('[data-action="host"] small');
  if (!server && hint) hint.textContent = 'Unavailable right now';
});

const params = new URLSearchParams(location.search);
const joinCode = (params.get('join') || params.get('room') || location.hash.replace('#', '') || '')
  .toUpperCase()
  .replace(/[^A-Z]/g, '')
  .slice(0, 4);
if (joinCode.length === 4) {
  $('#join-code').value = joinCode;
  goOnline('join', joinCode);
}

// Exposed for debugging / automated checks.
window.__wicksumo = { app, renderer, input, startLocalMatch, show };

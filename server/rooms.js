// Room / lobby management for WickSumo multiplayer. The server runs the authoritative simulation.
import crypto from 'node:crypto';
import { Game } from '../public/shared/engine.js';
import {
  DT,
  MAX_PLAYERS,
  MIN_PLAYERS,
  COLOR_IDS,
  DIFFICULTIES,
  BOT_NAMES,
  defaultSettings,
  sanitizeSettings,
  sanitizeName,
  sanitizeColor,
  sanitizeWeight,
  DEFAULT_WEIGHT,
} from '../public/shared/config.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_ROOMS = 500;
const MAX_SPECTATORS = 6;
const RECONNECT_GRACE_MS = 60_000;
const HOST_GRACE_MS = 10_000;
const EMPTY_ROOM_TTL_MS = 60_000;
const SNAPSHOT_EVERY = 2; // ticks (30 Hz)
const MAX_BUFFERED = 512 * 1024;
const EMOTES = ['gg', 'wow', 'lol', 'rip', 'yaga', 'hi'];

let nextId = 1;
const newId = (p) => p + (nextId++).toString(36);

export class RoomManager {
  constructor({ log = console.log } = {}) {
    this.rooms = new Map();
    this.tokens = new Map(); // token -> { code, memberId }
    this.log = log;
  }

  stats() {
    let players = 0;
    for (const r of this.rooms.values()) players += [...r.members.values()].filter((m) => !m.bot && m.connected).length;
    return { rooms: this.rooms.size, players };
  }

  handleConnection(ws) {
    const client = { ws, id: null, token: null, room: null, profile: { name: 'Player', color: 'cyan', weight: DEFAULT_WEIGHT }, rate: { t: Date.now(), n: 0 }, alive: true };
    ws.__client = client;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      if (!this._rateOk(client)) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      try {
        this._onMessage(client, msg);
      } catch (err) {
        this.log('message error', err);
      }
    });
    ws.on('pong', () => (client.alive = true));
    ws.on('close', () => this._onClose(client));
    ws.on('error', () => {});
  }

  heartbeat(wss) {
    for (const ws of wss.clients) {
      if (ws.__client && ws.__client.alive === false) {
        ws.terminate();
        continue;
      }
      if (ws.__client) ws.__client.alive = false;
      try {
        ws.ping();
      } catch {}
    }
  }

  _rateOk(client) {
    const now = Date.now();
    if (now - client.rate.t > 1000) {
      client.rate.t = now;
      client.rate.n = 0;
    }
    client.rate.n++;
    if (client.rate.n > 300) {
      client.ws.close(4008, 'rate limit');
      return false;
    }
    return client.rate.n <= 120;
  }

  send(client, msg) {
    const ws = client.ws;
    if (!ws || ws.readyState !== 1) return;
    ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  _onMessage(client, msg) {
    client.ws.__client = client;
    if (msg.type === 'hello') return this._hello(client, msg);
    if (!client.id) return;
    if (msg.type === 'ping') return this.send(client, { type: 'pong', c: msg.c, s: Date.now() });
    if (msg.type === 'create') return this._create(client, msg);
    if (msg.type === 'join') return this._join(client, msg);
    const room = client.room;
    if (!room) return;
    const m = room.members.get(client.id);
    if (!m) return;
    switch (msg.type) {
      case 'in':
        return room.input(m, msg);
      case 'leave':
        return this._leave(client, true);
      case 'profile':
        return room.setProfile(m, msg, client);
      case 'ready':
        return room.setReady(m, !!msg.v);
      case 'settings':
        return room.isHost(m) && room.setSettings(msg.settings);
      case 'addBot':
        return room.isHost(m) && room.addBot(msg.difficulty);
      case 'removeBot':
        return room.isHost(m) && room.removeMember(String(msg.id), true);
      case 'botDiff':
        return room.isHost(m) && room.setBotDifficulty(String(msg.id), msg.difficulty);
      case 'kick':
        return room.isHost(m) && this._kick(room, String(msg.id));
      case 'start':
        return room.isHost(m) && room.start();
      case 'toLobby':
        return room.isHost(m) && room.toLobby();
      case 'emote':
        return room.emote(m, msg.e);
      default:
    }
  }

  _hello(client, msg) {
    client.profile = {
      name: sanitizeName(msg.name),
      color: sanitizeColor(msg.color) || 'cyan',
      weight: sanitizeWeight(msg.weight),
    };
    const token = typeof msg.token === 'string' && /^[a-f0-9]{32}$/.test(msg.token) ? msg.token : crypto.randomBytes(16).toString('hex');
    client.token = token;
    const prev = this.tokens.get(token);
    if (prev) {
      const room = this.rooms.get(prev.code);
      const m = room && room.members.get(prev.memberId);
      if (room && m && !m.bot) {
        if (m.client && m.client !== client && m.client.ws.readyState === 1) {
          // Same token opened twice: the newest connection wins.
          this.send(m.client, { type: 'kicked', reason: 'Opened in another tab' });
          m.client.room = null;
          m.client.ws.close();
        }
        client.id = m.id;
        client.room = room;
        room.reconnect(m, client);
        this.send(client, { type: 'welcome', id: client.id, token });
        room.sendJoined(m);
        return;
      }
      this.tokens.delete(token);
    }
    client.id = newId('u');
    this.send(client, { type: 'welcome', id: client.id, token });
  }

  _create(client, msg) {
    if (client.room) this._leave(client, true);
    if (this.rooms.size >= MAX_ROOMS) return this.send(client, { type: 'error', msg: 'Server is full, try again later.' });
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    } while (this.rooms.has(code));
    const room = new Room(this, code, sanitizeSettings(msg.settings || defaultSettings()));
    this.rooms.set(code, room);
    const m = room.addHuman(client, false);
    room.hostId = m.id;
    this.tokens.set(client.token, { code, memberId: m.id });
    this.log(`room ${code} created (${this.rooms.size} rooms)`);
    room.sendJoined(m);
    room.broadcastRoom();
  }

  _join(client, msg) {
    const code = String(msg.code || '')
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .slice(0, 4);
    const room = this.rooms.get(code);
    if (!room) return this.send(client, { type: 'error', msg: `Room ${code || '????'} not found.`, code: 'noroom' });
    if (client.room === room) return room.sendJoined(room.members.get(client.id));
    if (client.room) this._leave(client, true);
    const players = room.participants().length;
    const spectators = [...room.members.values()].filter((x) => x.spectator).length;
    const asSpectator = room.phase === 'game' || players >= MAX_PLAYERS;
    if (asSpectator && spectators >= MAX_SPECTATORS) return this.send(client, { type: 'error', msg: 'Room is full.' });
    const m = room.addHuman(client, asSpectator);
    this.tokens.set(client.token, { code, memberId: m.id });
    room.sendJoined(m);
    room.broadcastRoom();
    room.notice(`${m.name} joined${asSpectator ? ' as spectator' : ''}`);
  }

  _kick(room, id) {
    const m = room.members.get(id);
    if (!m || m.id === room.hostId) return;
    if (m.bot) return room.removeMember(id, true);
    if (m.client) {
      this.send(m.client, { type: 'kicked', reason: 'Removed by host' });
      m.client.room = null;
    }
    if (m.token) this.tokens.delete(m.token);
    room.removeMember(id, true);
  }

  _leave(client, explicit) {
    const room = client.room;
    if (!room) return;
    client.room = null;
    const m = room.members.get(client.id);
    if (!m) return;
    if (explicit) {
      this.tokens.delete(client.token);
      room.removeMember(m.id, true);
      room.notice(`${m.name} left`);
    }
  }

  _onClose(client) {
    const room = client.room;
    if (!room) return;
    const m = room.members.get(client.id);
    if (!m || m.client !== client) return;
    room.disconnect(m);
  }

  destroyRoom(room) {
    room.stopLoop();
    for (const m of room.members.values()) if (m.token) this.tokens.delete(m.token);
    this.rooms.delete(room.code);
    this.log(`room ${room.code} closed (${this.rooms.size} rooms)`);
  }
}

class Room {
  constructor(mgr, code, settings) {
    this.mgr = mgr;
    this.code = code;
    this.settings = settings;
    this.members = new Map();
    this.hostId = null;
    this.phase = 'lobby';
    this.game = null;
    this.results = null;
    this.loop = null;
    this.emptySince = null;
    this.order = 0;
  }

  isHost(m) {
    return m && m.id === this.hostId;
  }

  participants() {
    return [...this.members.values()].filter((m) => !m.spectator).sort((a, b) => a.order - b.order);
  }

  _freeColor(pref) {
    const used = new Set([...this.members.values()].filter((m) => !m.spectator).map((m) => m.color));
    if (pref && !used.has(pref)) return pref;
    return COLOR_IDS.find((c) => !used.has(c)) || COLOR_IDS[0];
  }

  addHuman(client, spectator) {
    const p = client.profile;
    const m = {
      id: client.id,
      name: this._uniqueName(p.name),
      color: spectator ? p.color : this._freeColor(p.color),
      weight: p.weight,
      bot: null,
      ready: false,
      connected: true,
      spectator,
      client,
      token: client.token,
      order: this.order++,
      disconnectedAt: 0,
    };
    this.members.set(m.id, m);
    client.room = this;
    this.emptySince = null;
    return m;
  }

  _uniqueName(name) {
    const names = new Set([...this.members.values()].map((m) => m.name.toLowerCase()));
    if (!names.has(name.toLowerCase())) return name;
    for (let i = 2; i < 99; i++) {
      const n = name.slice(0, 10) + i;
      if (!names.has(n.toLowerCase())) return n;
    }
    return name;
  }

  addBot(difficulty) {
    if (this.phase === 'game') return;
    if (this.participants().length >= MAX_PLAYERS) return;
    const diff = DIFFICULTIES.includes(difficulty) ? difficulty : 'medium';
    const used = new Set([...this.members.values()].map((m) => m.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    const id = newId('b');
    this.members.set(id, {
      id,
      name,
      color: this._freeColor(COLOR_IDS[(Math.random() * COLOR_IDS.length) | 0]),
      weight: Math.floor(Math.random() * 7),
      bot: diff,
      ready: true,
      connected: true,
      spectator: false,
      order: this.order++,
    });
    this.broadcastRoom();
  }

  setBotDifficulty(id, difficulty) {
    const m = this.members.get(id);
    if (!m || !m.bot || !DIFFICULTIES.includes(difficulty) || this.phase === 'game') return;
    m.bot = difficulty;
    this.broadcastRoom();
  }

  removeMember(id, broadcast) {
    const m = this.members.get(id);
    if (!m) return;
    this.members.delete(id);
    if (this.game && !m.bot && !m.spectator) this.game.setTakeover(id, 'medium');
    if (id === this.hostId) this._migrateHost();
    this._promoteSpectators();
    if (!this._hasHumans()) {
      this.mgr.destroyRoom(this);
      return;
    }
    if (broadcast) this.broadcastRoom();
  }

  _hasHumans() {
    return [...this.members.values()].some((m) => !m.bot);
  }

  _migrateHost() {
    const humans = [...this.members.values()].filter((m) => !m.bot).sort((a, b) => Number(b.connected) - Number(a.connected) || Number(a.spectator) - Number(b.spectator) || a.order - b.order);
    this.hostId = humans.length ? humans[0].id : null;
    if (this.hostId) this.notice(`${humans[0].name} is now the host`);
  }

  _promoteSpectators() {
    if (this.phase === 'game') return;
    for (const m of [...this.members.values()].sort((a, b) => a.order - b.order)) {
      if (!m.spectator) continue;
      if (this.participants().length >= MAX_PLAYERS) break;
      const color = this._freeColor(m.color);
      m.spectator = false;
      m.color = color;
    }
  }

  setProfile(m, msg, client) {
    if (this.phase === 'game' && !m.spectator) return;
    if (msg.name !== undefined) {
      const n = sanitizeName(msg.name, m.name);
      if (n !== m.name) m.name = this._uniqueName(n);
    }
    if (msg.weight !== undefined) m.weight = sanitizeWeight(msg.weight);
    if (msg.color !== undefined) {
      const color = sanitizeColor(msg.color);
      if (!color) {
        this.mgr.send(client, { type: 'error', msg: 'Invalid color.' });
      } else if (color !== m.color) {
        const taken = [...this.members.values()].some((o) => o !== m && !o.spectator && o.color === color);
        if (taken && !m.spectator) this.mgr.send(client, { type: 'error', msg: 'That color is taken.' });
        else m.color = color;
      }
    }
    client.profile = { name: m.name, color: m.color, weight: m.weight };
    this.broadcastRoom();
  }

  setReady(m, v) {
    m.ready = v;
    this.broadcastRoom();
  }

  setSettings(s) {
    if (this.phase === 'game') return;
    this.settings = sanitizeSettings({ ...this.settings, ...(s || {}) });
    this.broadcastRoom();
  }

  emote(m, e) {
    if (!EMOTES.includes(e)) return;
    const now = Date.now();
    if (m.lastEmote && now - m.lastEmote < 1200) return;
    m.lastEmote = now;
    this.broadcast({ type: 'emote', id: m.id, e });
  }

  input(m, msg) {
    if (!this.game || m.spectator) return;
    this.game.setInput(m.id, msg);
  }

  start() {
    if (this.phase === 'game') return;
    const parts = this.participants();
    if (parts.length < MIN_PLAYERS) return this.notice('Need at least 2 players (add a bot!)');
    const players = parts.map((m) => ({ id: m.id, name: m.name, color: m.color, weight: m.weight, bot: m.bot }));
    this.game = new Game({ settings: this.settings, players, seed: crypto.randomInt(2 ** 31) });
    for (const m of parts) if (!m.bot && !m.connected) this.game.setTakeover(m.id, 'medium');
    this.phase = 'game';
    this.results = null;
    this.lastTiles = null;
    for (const m of this.members.values()) if (!m.bot) m.ready = false;
    this.broadcastRoom();
    this.broadcast({ type: 'start', init: this.game.initInfo() });
    this._sendSnapshot(true);
    this.startLoop();
  }

  startLoop() {
    this.stopLoop();
    this.tick = 0;
    this.acc = 0;
    this.last = performance.now();
    this.loop = setInterval(() => this._update(), 1000 / 60);
  }

  stopLoop() {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
  }

  _update() {
    const g = this.game;
    if (!g) return this.stopLoop();
    const now = performance.now();
    this.acc += Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    let steps = 0;
    while (this.acc >= DT && steps < 8) {
      g.step(DT);
      this.acc -= DT;
      steps++;
      this.tick++;
      if (this.tick % SNAPSHOT_EVERY === 0) this._sendSnapshot(false);
      if (g.finished) return this._end();
    }
  }

  _sendSnapshot(full) {
    const snap = this.game.snapshot();
    if (snap.a && snap.a.t !== undefined) {
      if (!full && snap.a.t === this.lastTiles) delete snap.a.t;
      else this.lastTiles = snap.a.t;
    }
    const msg = JSON.stringify({ type: 's', s: snap, ev: this.game.drainEvents() });
    for (const m of this.members.values()) {
      if (!m.client || !m.connected) continue;
      const ws = m.client.ws;
      if (ws.readyState !== 1 || ws.bufferedAmount > MAX_BUFFERED) continue;
      ws.send(msg);
    }
  }

  _end() {
    this.stopLoop();
    this._sendSnapshot(true);
    this.results = this.game.results();
    this.game = null;
    this.phase = 'results';
    this._promoteSpectators();
    this._dropStale();
    this.broadcast({ type: 'end', results: this.results });
    this.broadcastRoom();
  }

  toLobby() {
    if (this.phase === 'game') return;
    this.phase = 'lobby';
    this._promoteSpectators();
    this.broadcastRoom();
  }

  disconnect(m) {
    m.connected = false;
    m.client = null;
    m.disconnectedAt = Date.now();
    if (this.game && !m.spectator) this.game.setTakeover(m.id, 'medium');
    if (m.id === this.hostId) {
      // Give the host a moment to come back (e.g. a page refresh) before handing over control.
      setTimeout(() => {
        if (this.mgr.rooms.has(this.code) && this.hostId === m.id && !m.connected) {
          this._migrateHost();
          this.broadcastRoom();
        }
      }, HOST_GRACE_MS).unref?.();
    }
    this.notice(`${m.name} disconnected`);
    this.broadcastRoom();
    setTimeout(() => {
      if (!this.mgr.rooms.has(this.code)) return;
      if (!m.connected && this.members.get(m.id) === m && this.phase !== 'game') {
        if (m.token) this.mgr.tokens.delete(m.token);
        this.removeMember(m.id, true);
      }
    }, RECONNECT_GRACE_MS).unref?.();
    if (![...this.members.values()].some((x) => !x.bot && x.connected)) {
      this.emptySince = Date.now();
      setTimeout(() => {
        if (this.mgr.rooms.has(this.code) && this.emptySince && Date.now() - this.emptySince >= EMPTY_ROOM_TTL_MS - 50) this.mgr.destroyRoom(this);
      }, EMPTY_ROOM_TTL_MS).unref?.();
    }
  }

  _dropStale() {
    for (const m of [...this.members.values()]) {
      if (!m.bot && !m.connected && Date.now() - m.disconnectedAt > RECONNECT_GRACE_MS) {
        if (m.token) this.mgr.tokens.delete(m.token);
        this.members.delete(m.id);
      }
    }
    if (!this.members.has(this.hostId)) this._migrateHost();
  }

  reconnect(m, client) {
    m.client = client;
    m.connected = true;
    m.disconnectedAt = 0;
    this.emptySince = null;
    if (this.game && !m.spectator) this.game.setTakeover(m.id, null);
    if (!this.hostId || !this.members.has(this.hostId)) this.hostId = m.id;
    this.notice(`${m.name} reconnected`);
    this.broadcastRoom();
  }

  sendJoined(m) {
    if (!m || !m.client) return;
    this.mgr.send(m.client, { type: 'joined', code: this.code, you: m.id });
    this.mgr.send(m.client, this.roomState());
    if (this.game) {
      this.mgr.send(m.client, { type: 'start', init: this.game.initInfo(), resume: true });
      const snap = this.game.snapshot();
      this.mgr.send(m.client, { type: 's', s: snap, ev: [] });
    } else if (this.phase === 'results' && this.results) {
      this.mgr.send(m.client, { type: 'end', results: this.results });
    }
  }

  roomState() {
    return {
      type: 'room',
      code: this.code,
      hostId: this.hostId,
      phase: this.phase,
      settings: this.settings,
      members: [...this.members.values()]
        .sort((a, b) => a.order - b.order)
        .map((m) => ({ id: m.id, name: m.name, color: m.color, weight: m.weight, bot: m.bot, ready: m.ready, connected: m.connected, spectator: m.spectator })),
    };
  }

  broadcastRoom() {
    this.broadcast(this.roomState());
  }

  notice(text) {
    this.broadcast({ type: 'notice', msg: text });
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const m of this.members.values()) if (m.client && m.connected) this.mgr.send(m.client, s);
  }
}

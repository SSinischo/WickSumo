// WebSocket client with session-token reconnects and RTT measurement.

const TOKEN_KEY = 'wicksumo.token';

export class Net {
  constructor({ onMessage, onStatus }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.ws = null;
    this.want = false;
    this.retries = 0;
    this.rtt = 0;
    this.profile = null;
    this.id = null;
    this.queue = [];
  }

  get token() {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }
  set token(v) {
    try {
      sessionStorage.setItem(TOKEN_KEY, v);
    } catch {}
  }

  url() {
    if (this.serverUrl) return this.serverUrl; // set from online.js
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = location.pathname.replace(/[^/]*$/, '');
    return `${proto}//${location.host}${base}ws`;
  }

  connect(profile) {
    this.profile = profile;
    this.want = true;
    return new Promise((resolve, reject) => {
      this._resolve = resolve;
      this._reject = reject;
      this._open();
    });
  }

  _open() {
    if (this.ws) {
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {}
    }
    let ws;
    try {
      ws = new WebSocket(this.url());
    } catch (err) {
      this._fail('Could not open connection');
      return;
    }
    this.ws = ws;
    const timeout = setTimeout(() => {
      if (ws.readyState !== 1) ws.close();
    }, 6000);
    ws.onopen = () => {
      clearTimeout(timeout);
      this.retries = 0;
      ws.send(JSON.stringify({ type: 'hello', token: this.token, ...this.profile }));
      this.onStatus?.('open');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.send({ type: 'ping', c: performance.now() }), 2000);
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        this.id = msg.id;
        this.token = msg.token;
        for (const q of this.queue) ws.send(q);
        this.queue.length = 0;
        if (this._resolve) {
          this._resolve(msg);
          this._resolve = this._reject = null;
        }
      } else if (msg.type === 'pong') {
        const r = performance.now() - msg.c;
        this.rtt = this.rtt ? this.rtt * 0.7 + r * 0.3 : r;
      }
      this.onMessage?.(msg, performance.now());
    };
    ws.onclose = () => {
      clearTimeout(timeout);
      clearInterval(this.pingTimer);
      if (!this.want) return;
      if (this.retries > 14) return this._fail('Connection lost');
      this.retries++;
      this.onStatus?.('reconnecting');
      setTimeout(() => this.want && this._open(), Math.min(4000, 300 * 2 ** Math.min(this.retries, 4)));
    };
    ws.onerror = () => {};
  }

  _fail(msg) {
    this.want = false;
    this.onStatus?.('failed', msg);
    if (this._reject) {
      this._reject(new Error(msg));
      this._resolve = this._reject = null;
    }
  }

  send(obj) {
    const s = JSON.stringify(obj);
    if (this.ws && this.ws.readyState === 1 && this.id) this.ws.send(s);
    else if (obj.type !== 'in' && obj.type !== 'ping' && this.queue.length < 20) this.queue.push(s);
  }

  close() {
    this.want = false;
    clearInterval(this.pingTimer);
    if (this.ws) {
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {}
    }
    this.ws = null;
    this.id = null;
  }
}

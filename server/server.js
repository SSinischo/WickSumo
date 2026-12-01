// WickSumo server: serves the static client and hosts authoritative multiplayer rooms over WebSocket.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RoomManager } from './rooms.js';

const ROOT = path.resolve(fileURLToPath(new URL('../public', import.meta.url)));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** Parses ALLOWED_ORIGINS: a comma-separated list such as 'https://sumo.amplify.app,https://www.sinischo.com'. */
export function parseOrigins(value) {
  return String(value || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

/**
 * Which pages may open a game connection. The page this server serves itself is
 * always allowed. With no list, any site may connect; with one, only those sites
 * (so other websites cannot run their copy of the game on this server).
 */
export function originAllowed(origin, host, allowed) {
  if (!allowed.length || !origin) return true; // no list, or not a browser (tests, curl)
  try {
    if (new URL(origin).host === host) return true;
  } catch {
    return false;
  }
  return allowed.includes(origin);
}

export function createServer({ log = console.log, allowedOrigins = parseOrigins(process.env.ALLOWED_ORIGINS) } = {}) {
  const rooms = new RoomManager({ log });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') {
      // Readable from any site: the game on a static host checks it before offering online play.
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      return res.end(JSON.stringify({ ok: true, ...rooms.stats() }));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(ROOT, '.' + path.posix.normalize(rel));
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
      res.writeHead(403);
      return res.end();
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('Not found');
      }
      const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      const headers = {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache',
        etag,
        'x-content-type-options': 'nosniff',
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      res.writeHead(200, { ...headers, 'content-length': st.size });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    });
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 8 * 1024,
    verifyClient: ({ origin, req }) => originAllowed(origin, req.headers.host, allowedOrigins),
  });
  wss.on('connection', (ws) => rooms.handleConnection(ws));
  const hb = setInterval(() => rooms.heartbeat(wss), 15000);
  wss.on('close', () => clearInterval(hb));
  return { server, wss, rooms };
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, wss } = createServer();
  const onError = (err) => {
    if (err.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is already in use. Try: PORT=${PORT + 1} npm start\n`);
    else console.error(err);
    process.exit(1);
  };
  server.on('error', onError);
  wss.on('error', onError);
  server.listen(PORT, HOST, () => {
    const allowed = parseOrigins(process.env.ALLOWED_ORIGINS);
    console.log(`\n  WickSumo is running!`);
    console.log(`  Accepting players from: ${allowed.length ? ['this server', ...allowed].join(', ') : 'any site'}`);
    console.log(`  Local:   http://localhost:${PORT}`);
    for (const ip of lanAddresses()) console.log(`  Network: http://${ip}:${PORT}`);
    console.log('');
  });
}

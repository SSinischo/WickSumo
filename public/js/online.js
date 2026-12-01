// Where online rooms are hosted.
//
// Bot matches run entirely in the browser. Online rooms need the Node server
// (server/server.js). When that server serves the game itself (`npm start`, or
// the Docker image), it is found automatically.
//
// On a static host (Amplify: sumo.sinischo.com) there is no server, so online
// play stays off until SERVER_URL points at a deployed one, for example
// 'wss://wicksumo.onrender.com/ws'. That server must list this site in its
// ALLOWED_ORIGINS (see README, "Turning on online play").
export const SERVER_URL = '';

// A server on a free plan may be asleep; waking it can take about a minute.
const WAKE_TIMEOUT_MS = 75000;

let found = null;

/** Resolves to the WebSocket URL to use, or '' when online play is unavailable. */
export function findServer() {
  if (!found) found = probe();
  return found;
}

async function healthy(url, timeoutMs) {
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    const data = res.ok ? await res.json() : null;
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

async function probe() {
  const base = location.pathname.replace(/[^/]*$/, '');
  // Served by the game server itself: it answers /healthz next to the page.
  if (await healthy(`${base}healthz`, 5000)) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${base}ws`;
  }
  if (!SERVER_URL) return '';
  // A separately hosted server: check it is up (this also wakes a sleeping one).
  const health = SERVER_URL.replace(/^ws/, 'http').replace(/\/ws\/?$/, '/healthz');
  return (await healthy(health, WAKE_TIMEOUT_MS)) ? SERVER_URL : '';
}

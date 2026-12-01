// Where online rooms are hosted.
//
// Bot matches run entirely in the browser. Online rooms need the Node server
// in games/wicksumo (see its README). When that server serves the game itself
// (`npm start`, or the Docker image), it is found automatically.
//
// On a static host such as sinischo.com there is no server, so online play is
// switched off unless SERVER_URL points at a deployed one, for example
// 'wss://wicksumo.example.com/ws'.
export const SERVER_URL = '';

let found = null;

/** Resolves to the WebSocket URL to use, or '' when online play is unavailable. */
export function findServer() {
  if (!found) found = probe();
  return found;
}

async function probe() {
  const base = location.pathname.replace(/[^/]*$/, '');
  // The game server answers /healthz; a static host does not.
  try {
    const res = await fetch(`${base}healthz`, { cache: 'no-store' });
    const data = res.ok ? await res.json() : null;
    if (data?.ok) {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${location.host}${base}ws`;
    }
  } catch {
    // Not served by the game server.
  }
  return SERVER_URL;
}

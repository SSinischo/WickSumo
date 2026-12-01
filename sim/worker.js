// Worker thread: runs batches of headless WickSumo matches.
import { parentPort, workerData } from 'node:worker_threads';
import { Game } from '../public/shared/engine.js';
import { BAL, TUNE, sanitizeSettings, matchTimeLimit } from '../public/shared/config.js';
import { BOT_WEIGHTS, BOT_PROFILES } from '../public/shared/bot.js';

export function runMatch(job) {
  const settings = sanitizeSettings(job.settings);
  const g = new Game({ settings, players: job.players, seed: job.seed, countdown: 0.05 });
  const limit = matchTimeLimit(settings) + 20;
  const counts = { hits: 0, byFire: 0, byHit: 0, falls: 0, pickups: 0, kos: 0, selfKOs: 0 };
  while (!g.finished && g.time < limit) {
    g.step();
    if (g.events.length) {
      for (const e of g.events) {
        if (e.type === 'fire') counts.byFire++;
        else if (e.type === 'byhit') counts.byHit++;
        else if (e.type === 'pu_pick') counts.pickups++;
        else if (e.type === 'ko') {
          counts.falls++;
          if (e.by) counts.kos++;
          else counts.selfKOs++;
        }
      }
      g.events.length = 0;
    }
  }
  const r = g.results();
  return { ...r, timedOut: !g.finished, counts, tag: job.tag };
}

if (parentPort && workerData?.worker) {
  parentPort.on('message', (msg) => {
    if (msg.type === 'config') {
      Object.assign(BAL, msg.bal || {});
      Object.assign(TUNE, msg.tune || {});
      Object.assign(BOT_WEIGHTS, msg.botWeights || {});
      for (const [k, v] of Object.entries(msg.profiles || {})) Object.assign(BOT_PROFILES[k], v);
      parentPort.postMessage({ type: 'ready' });
    } else if (msg.type === 'job') {
      let res;
      try {
        res = runMatch(msg.job);
      } catch (err) {
        res = { error: String(err && err.stack ? err.stack : err), tag: msg.job.tag, job: msg.job };
      }
      parentPort.postMessage({ type: 'result', id: msg.id, res });
    }
  });
}

// Self-play tuner for the hard bot: coordinate search over planner weights / profile values.
// Usage: node sim/tune.js [--games 400] [--rounds 2]
import os from 'node:os';
import fs from 'node:fs';
import { Pool, mkPlayers } from './balance.js';
import { RNG } from '../public/shared/rng.js';
import { BOT_WEIGHTS, BOT_PROFILES } from '../public/shared/bot.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
    return acc;
  }, []),
);
const GAMES = Number(args.games || 400);
const ROUNDS = Number(args.rounds || 2);
const DIFF = args.diff || 'hard';

const ARENAS = [
  { arena: 'classic', shrink: 'zones' },
  { arena: 'classic', shrink: 'continuous' },
  { arena: 'hole', shrink: 'zones' },
  { arena: 'hex', shrink: 'zones', hexRespawn: 8 },
];

function makeJobs(cand, base, seed) {
  const rng = new RNG(seed);
  const jobs = [];
  for (let k = 0; k < GAMES; k++) {
    const st = { ...ARENAS[k % ARENAS.length], size: [1, 1.5][(k >> 2) % 2], lives: 3, damage: true, babaYaga: true, obstaclesOn: k % 5 === 0 };
    const w = rng.int(0, 6);
    const ffa = k % 3 === 2;
    let specs;
    if (!ffa) specs = k % 2 ? [{ c: true }, { c: false }] : [{ c: false }, { c: true }];
    else specs = rng.shuffle([{ c: true }, { c: true }, { c: false }, { c: false }]);
    const players = mkPlayers(specs.map(() => ({ bot: DIFF, weight: w })));
    players.forEach((p, i) => {
      p.botCfg = specs[i].c ? cand : base;
      p.cand = specs[i].c;
    });
    jobs.push({ tag: ffa ? 'ffa' : 'duel', seed: rng.int(1, 1e9), settings: st, players, candIds: players.filter((p) => p.cand).map((p) => p.id) });
  }
  return jobs;
}

async function evaluate(pool, cand, base, seed) {
  const jobs = makeJobs(cand, base, seed);
  const res = await pool.run(jobs);
  let score = 0;
  let total = 0;
  res.forEach((r, i) => {
    if (r.error || r.draw) return;
    const win = r.players.find((p) => p.place === 1);
    if (!win) return;
    total++;
    if (jobs[i].candIds.includes(win.id)) score++;
  });
  return score / Math.max(1, total);
}

const PARAM_SETS = {
  weights: [
    ['weights', 'safe'],
    ['weights', 'danger'],
    ['weights', 'push'],
    ['weights', 'approach'],
    ['weights', 'ram'],
    ['weights', 'threat'],
    ['weights', 'ko'],
    ['weights', 'dodge'],
    ['weights', 'pu'],
    ['profile', 'safety'],
    ['profile', 'aggression'],
    ['profile', 'commit'],
    ['profile', 'horizon'],
    ['profile', 'byThreshold'],
  ],
  structure: [
    ['profile', 'horizon'],
    ['profile', 'commit'],
    ['profile', 'step'],
    ['profile', 'dirs'],
    ['profile', 'think'],
    ['profile', 'safety'],
    ['profile', 'aggression'],
    ['profile', 'threat'],
    ['weights', 'danger'],
    ['weights', 'approach'],
    ['weights', 'push'],
  ],
};
const PARAMS = PARAM_SETS[args.params || 'weights'];
const INT_KEYS = new Set(['dirs']);

async function main() {
  const pool = new Pool(Math.max(1, os.cpus().length - 2), {});
  let best = { weights: { ...BOT_WEIGHTS }, profile: { ...BOT_PROFILES[DIFF] } };
  const log = [];
  let seed = 1000;
  try {
    for (let round = 0; round < ROUNDS; round++) {
      for (const [group, key] of PARAMS) {
        const cur = best[group][key];
        let steps = key === 'byThreshold' ? [cur + 0.15, cur - 0.15] : [cur * 1.25, cur * 0.8];
        if (INT_KEYS.has(key)) steps = [Math.round(cur * 1.5), Math.max(6, Math.round(cur * 0.75))];
        for (const v of steps) {
          const cand = { weights: { ...best.weights }, profile: { ...best.profile } };
          cand[group][key] = +v.toFixed(3);
          const wr = await evaluate(pool, cand, best, seed++);
          const line = `r${round} ${group}.${key} ${cur} -> ${cand[group][key]}: candidate win share ${(wr * 100).toFixed(1)}%`;
          console.log(line);
          log.push(line);
          if (wr > 0.545) {
            best = cand;
            console.log('  ACCEPTED');
            log.push('  ACCEPTED');
            break;
          }
        }
      }
    }
  } finally {
    pool.close();
  }
  console.log('\nBest weights:', JSON.stringify(best.weights));
  console.log('Best profile:', JSON.stringify(best.profile));
  fs.writeFileSync(new URL('./tune-result.json', import.meta.url), JSON.stringify({ best, log }, null, 2));
}

main();

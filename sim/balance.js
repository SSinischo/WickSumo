// Headless balance / bot simulations for WickSumo.
// Usage: node sim/balance.js --mode modes|ladder|weights|duels|tune [--n 40] [--bal '{"speedLight":13}']
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { RNG } from '../public/shared/rng.js';
import { WEIGHT_NAMES, COLOR_IDS } from '../public/shared/config.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
    return acc;
  }, []),
);
const MODE = args.mode || 'modes';
const N = Number(args.n || 0);
const THREADS = Number(args.threads || Math.max(1, os.cpus().length - 2));
const parse = (s) => (s ? JSON.parse(s) : {});

export class Pool {
  constructor(n, config) {
    this.workers = [];
    this.queue = [];
    this.pending = new Map();
    this.nextId = 1;
    const url = new URL('./worker.js', import.meta.url);
    this.ready = Promise.all(
      Array.from({ length: n }, () => {
        const w = new Worker(fileURLToPath(url), { workerData: { worker: true } });
        w.busy = false;
        this.workers.push(w);
        return new Promise((res) => {
          w.on('message', (m) => {
            if (m.type === 'ready') res();
            else if (m.type === 'result') {
              const cb = this.pending.get(m.id);
              this.pending.delete(m.id);
              w.busy = false;
              cb(m.res);
              this._pump();
            }
          });
          w.on('error', (e) => console.error('worker error', e));
          w.postMessage({ type: 'config', ...config });
        });
      }),
    );
  }
  _pump() {
    for (const w of this.workers) {
      if (w.busy || !this.queue.length) continue;
      const { job, cb } = this.queue.shift();
      const id = this.nextId++;
      this.pending.set(id, cb);
      w.busy = true;
      w.postMessage({ type: 'job', id, job });
    }
  }
  async run(jobs, onProgress) {
    await this.ready;
    let done = 0;
    return Promise.all(
      jobs.map(
        (job) =>
          new Promise((res) => {
            this.queue.push({
              job,
              cb: (r) => {
                done++;
                if (onProgress) onProgress(done, jobs.length);
                res(r);
              },
            });
            this._pump();
          }),
      ),
    );
  }
  close() {
    for (const w of this.workers) w.terminate();
  }
}

export function mkPlayers(specs) {
  return specs.map((s, i) => ({ id: 'p' + i, name: (s.bot || 'bot') + i, color: COLOR_IDS[i], weight: s.weight ?? 3, bot: s.bot || 'medium' }));
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-');
const progress = (d, t) => {
  if (process.stdout.isTTY) process.stdout.write(`\r  ${d}/${t}   `);
};

async function modesTest(pool, rng) {
  const n = N || 6;
  const jobs = [];
  for (const arena of ['classic', 'hole', 'hex'])
    for (const shrink of ['zones', 'continuous'])
      for (const size of [1, 2, 3])
        for (const obstacles of ['off', 'many'])
          for (let k = 0; k < n; k++) {
            const count = rng.int(2, 6);
            const specs = Array.from({ length: count }, () => ({ bot: rng.pick(['easy', 'medium', 'hard']), weight: rng.int(0, 6) }));
            jobs.push({
              tag: `${arena}/${shrink}/x${size}/${obstacles}`,
              seed: rng.int(1, 1e9),
              settings: { arena, shrink, size, obstaclesOn: obstacles === 'many', obstacleFreq: 2, lives: rng.int(1, 4), damage: rng.chance(0.75), babaYaga: true, hexRespawn: rng.int(3, 15), shrinkTime: rng.pick([30, 60, 90]) },
              players: mkPlayers(specs),
            });
          }
  const res = await pool.run(jobs, progress);
  console.log('');
  const groups = new Map();
  let errors = 0;
  for (const r of res) {
    if (r.error) {
      errors++;
      if (errors < 4) console.log('ERROR', r.tag, r.error);
      continue;
    }
    const g = groups.get(r.tag) || { n: 0, dur: 0, max: 0, timeouts: 0, falls: 0, self: 0, fire: 0, byhit: 0, draws: 0 };
    g.n++;
    g.dur += r.duration;
    g.max = Math.max(g.max, r.duration);
    g.timeouts += r.timedOut ? 1 : 0;
    g.falls += r.counts.falls;
    g.self += r.counts.selfKOs;
    g.fire += r.counts.byFire;
    g.byhit += r.counts.byHit;
    g.draws += r.draw ? 1 : 0;
    groups.set(r.tag, g);
  }
  console.log('tag'.padEnd(28), 'avgDur', 'maxDur', 'tOut', 'falls/m', 'selfKO', 'BYfire', 'BYhit', 'draws');
  for (const [tag, g] of groups) {
    console.log(
      tag.padEnd(28),
      (g.dur / g.n).toFixed(0).padStart(6),
      g.max.toFixed(0).padStart(6),
      String(g.timeouts).padStart(4),
      (g.falls / g.n).toFixed(1).padStart(7),
      pct(g.self, g.falls).padStart(6),
      String(g.fire).padStart(6),
      pct(g.byhit, g.fire).padStart(6),
      String(g.draws).padStart(5),
    );
  }
  console.log('errors:', errors);
}

function baseSettings(extra = {}) {
  return { arena: 'classic', shrink: 'zones', size: 1, lives: 3, damage: true, babaYaga: true, obstaclesOn: false, shrinkTime: 60, ...extra };
}

const ARENA_MIX = [
  { arena: 'classic', shrink: 'zones' },
  { arena: 'classic', shrink: 'continuous' },
  { arena: 'hole', shrink: 'zones' },
  { arena: 'hex', shrink: 'zones', hexRespawn: 8 },
];

async function ladder(pool, rng) {
  const n = N || 120;
  // FFA with two of each difficulty
  const jobs = [];
  for (let k = 0; k < n; k++) {
    const specs = rng.shuffle(['easy', 'easy', 'medium', 'medium', 'hard', 'hard'].map((d) => ({ bot: d, weight: rng.int(0, 6) })));
    jobs.push({ tag: 'ffa', seed: rng.int(1, 1e9), settings: baseSettings({ ...rng.pick(ARENA_MIX), size: rng.pick([1, 1.5, 2]) }), players: mkPlayers(specs) });
  }
  for (const [a, b] of [
    ['hard', 'medium'],
    ['medium', 'easy'],
    ['hard', 'easy'],
  ]) {
    for (let k = 0; k < n; k++) {
      const w = rng.int(0, 6);
      const specs = k % 2 ? [{ bot: a, weight: w }, { bot: b, weight: w }] : [{ bot: b, weight: w }, { bot: a, weight: w }];
      jobs.push({ tag: `${a}-v-${b}`, seed: rng.int(1, 1e9), settings: baseSettings({ ...rng.pick(ARENA_MIX) }), players: mkPlayers(specs) });
    }
  }
  const res = await pool.run(jobs, progress);
  console.log('');
  const ffa = { easy: 0, medium: 0, hard: 0, draws: 0, n: 0 };
  const duel = {};
  const selfKO = { easy: [0, 0], medium: [0, 0], hard: [0, 0] };
  const byStats = { easy: [0, 0], medium: [0, 0], hard: [0, 0] };
  let dur = 0;
  for (const r of res) {
    if (r.error) {
      console.log('ERROR', r.error);
      continue;
    }
    const win = r.players.find((p) => p.place === 1 && !r.draw);
    for (const p of r.players) {
      selfKO[p.bot][0] += p.selfKOs;
      selfKO[p.bot][1] += p.falls;
      byStats[p.bot][0] += p.byHits;
      byStats[p.bot][1] += p.byShots;
    }
    if (r.tag === 'ffa') {
      ffa.n++;
      dur += r.duration;
      if (win) ffa[win.bot]++;
      else ffa.draws++;
    } else {
      const d = (duel[r.tag] ||= { a: 0, b: 0, draw: 0 });
      const [a] = r.tag.split('-v-');
      if (!win) d.draw++;
      else if (win.bot === a) d.a++;
      else d.b++;
    }
  }
  console.log(`FFA (2 easy, 2 medium, 2 hard) x${ffa.n}, avg ${Math.round(dur / ffa.n)}s: hard ${pct(ffa.hard, ffa.n)}  medium ${pct(ffa.medium, ffa.n)}  easy ${pct(ffa.easy, ffa.n)}  draws ${ffa.draws}`);
  for (const [k, d] of Object.entries(duel)) console.log(`${k.padEnd(16)} first wins ${pct(d.a, d.a + d.b + d.draw)} (draws ${d.draw})`);
  for (const k of Object.keys(selfKO)) console.log(`${k.padEnd(7)} self-KO share of falls ${pct(selfKO[k][0], selfKO[k][1])}, BY hit rate ${pct(byStats[k][0], byStats[k][1])} (${byStats[k][1]} shots)`);
  return { ffa, duel };
}

export async function weightsTest(pool, rng, difficulty = 'hard', n = N || 300, quiet = false) {
  const jobs = [];
  for (let k = 0; k < n; k++) {
    const count = rng.pick([4, 6]);
    const specs = Array.from({ length: count }, () => ({ bot: difficulty, weight: rng.int(0, 6) }));
    jobs.push({ tag: 'w', seed: rng.int(1, 1e9), settings: baseSettings({ ...rng.pick(ARENA_MIX), size: rng.pick([1, 1.5, 2]) }), players: mkPlayers(specs) });
  }
  const res = await pool.run(jobs, quiet ? null : progress);
  const app = new Array(7).fill(0);
  const exp = new Array(7).fill(0);
  const wins = new Array(7).fill(0);
  const kos = new Array(7).fill(0);
  const falls = new Array(7).fill(0);
  for (const r of res) {
    if (r.error) {
      console.log('ERROR', r.error);
      continue;
    }
    for (const p of r.players) {
      app[p.weight]++;
      exp[p.weight] += 1 / r.players.length;
      if (p.place === 1 && !r.draw) wins[p.weight]++;
      kos[p.weight] += p.kos;
      falls[p.weight] += p.falls;
    }
  }
  const ratio = wins.map((w, i) => (exp[i] ? w / exp[i] : 0));
  if (!quiet) {
    console.log(`\nWeight balance (${difficulty} bots, ${n} FFA matches). 1.00 = fair share of wins`);
    for (let i = 0; i < 7; i++) {
      console.log(`${WEIGHT_NAMES[i].padEnd(9)} winRatio ${ratio[i].toFixed(2)}  KO/game ${(kos[i] / app[i]).toFixed(2)}  falls/game ${(falls[i] / app[i]).toFixed(2)}  (n=${app[i]})`);
    }
  }
  return ratio;
}

async function duels(pool, rng) {
  const n = N || 40;
  const classes = [0, 2, 3, 4, 6];
  const jobs = [];
  for (const a of classes)
    for (const b of classes) {
      if (a >= b) continue;
      for (let k = 0; k < n; k++) {
        const specs = k % 2 ? [{ bot: 'hard', weight: a }, { bot: 'hard', weight: b }] : [{ bot: 'hard', weight: b }, { bot: 'hard', weight: a }];
        jobs.push({ tag: `${a}:${b}`, seed: rng.int(1, 1e9), settings: baseSettings({ ...rng.pick(ARENA_MIX) }), players: mkPlayers(specs) });
      }
    }
  const res = await pool.run(jobs, progress);
  console.log('');
  const m = {};
  for (const r of res) {
    if (r.error) continue;
    const [a] = r.tag.split(':').map(Number);
    const win = r.players.find((p) => p.place === 1 && !r.draw);
    const d = (m[r.tag] ||= [0, 0]);
    if (win) d[win.weight === a ? 0 : 1]++;
  }
  console.log('Hard-bot duels: lighter-class win rate');
  for (const [k, d] of Object.entries(m)) {
    const [a, b] = k.split(':').map(Number);
    console.log(`${WEIGHT_NAMES[a].padEnd(9)} vs ${WEIGHT_NAMES[b].padEnd(9)} ${pct(d[0], d[0] + d[1])}`);
  }
}

async function autobal(rng) {
  const iters = Number(args.iters || 6);
  const base = parse(args.bal);
  let adj = base.speedAdj || [1, 1, 1, 1, 1, 1, 1];
  const history = [];
  for (let it = 0; it < iters; it++) {
    const pool = new Pool(THREADS, { bal: { ...base, speedAdj: adj } });
    const seedRng = new RNG(1000 + it);
    const rh = await weightsTest(pool, seedRng, 'hard', Number(args.nh || 600), true);
    const rm = await weightsTest(pool, seedRng, 'medium', Number(args.nm || 400), true);
    pool.close();
    const comb = rh.map((v, i) => 0.55 * v + 0.45 * rm[i]);
    const err = Math.sqrt(comb.reduce((a, v) => a + (v - 1) ** 2, 0) / 7);
    console.log(`iter ${it}: adj [${adj.map((v) => v.toFixed(3)).join(', ')}]`);
    console.log(`   hard [${rh.map((v) => v.toFixed(2)).join(' ')}]  medium [${rm.map((v) => v.toFixed(2)).join(' ')}]  rms err ${err.toFixed(3)}`);
    history.push({ adj: [...adj], err });
    // Move each class's speed against its excess win share, then smooth so the curve stays monotonic.
    let next = adj.map((a, i) => a * Math.pow(1 / Math.max(0.3, comb[i]), 0.12));
    const mean = next.reduce((a, b) => a + b, 0) / 7;
    next = next.map((v) => v / mean);
    adj = next.map((v, i) => +(0.25 * (next[i - 1] ?? v) + 0.5 * v + 0.25 * (next[i + 1] ?? v)).toFixed(4));
  }
  const best = history.reduce((a, b) => (b.err < a.err ? b : a));
  console.log(`\nBest speedAdj (rms ${best.err.toFixed(3)}): ${JSON.stringify(best.adj.map((v) => +v.toFixed(3)))}`);
}

async function main() {
  const rng = new RNG(Number(args.seed || 12345));
  const config = { bal: parse(args.bal), tune: parse(args.tune), botWeights: parse(args.weights), profiles: parse(args.profiles) };
  if (MODE === 'autobal') {
    const t0 = Date.now();
    await autobal(rng);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return;
  }
  const pool = new Pool(THREADS, config);
  const t0 = Date.now();
  try {
    if (MODE === 'modes') await modesTest(pool, rng);
    else if (MODE === 'ladder') await ladder(pool, rng);
    else if (MODE === 'weights') {
      await weightsTest(pool, rng, args.diff || 'hard');
    } else if (MODE === 'duels') await duels(pool, rng);
    else console.log('unknown mode');
  } finally {
    pool.close();
  }
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s using ${THREADS} threads`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

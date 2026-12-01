import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, FLAG } from '../public/shared/engine.js';
import { Arena, TILE, polyNorm } from '../public/shared/arena.js';
import { RNG } from '../public/shared/rng.js';
import { BotBrain } from '../public/shared/bot.js';
import { sanitizeSettings, defaultSettings, ballStats, knockback, TUNE, DT, WEIGHT_STEPS, sanitizeName, dashPower, dashDuration, dashChargeLevel, byImpactSpeed, matchTimeLimit, SHRINK_INFINITE, SETTINGS_SCHEMA } from '../public/shared/config.js';

const players = (n, bot = 'medium') => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, color: 'cyan', weight: i % 7, bot }));

function run(game, seconds) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps && !game.finished; i++) game.step(DT);
  return game;
}

test('settings are sanitized and clamped', () => {
  const s = sanitizeSettings({ arena: 'nope', size: 9, lives: 0, damage: 0, hexRespawn: 7.4, obstaclesOn: 1, shrinkTime: 7 });
  assert.equal(s.arena, 'classic');
  assert.equal(s.size, 3);
  assert.equal(s.lives, 1);
  assert.equal(s.damage, false);
  assert.equal(s.hexRespawn, 7);
  assert.equal(s.obstacleFreq, 1);
  assert.equal(s.shrinkTime, SETTINGS_SCHEMA.shrinkTime.min, 'shrink time is clamped');
  assert.deepEqual(sanitizeSettings(null), defaultSettings());
  assert.equal(sanitizeSettings({ size: 1.6 }).size, 1.6, 'size sliders are fine-grained');
  assert.equal(sanitizeSettings({ size: 1.33 }).size, 1.35);
  assert.equal(sanitizeSettings({ size: 0.1 }).size, 0.25, 'arenas can be as small as 0.25x');
  assert.equal(sanitizeSettings({ size: 0.25 }).size, 0.25);
});

test('the shrink duration is an exact number of seconds, or infinite', () => {
  assert.equal(sanitizeSettings({ shrinkTime: 95 }).shrinkTime, 95);
  assert.equal(sanitizeSettings({ shrinkTime: 0 }).shrinkTime, SHRINK_INFINITE, 'zero means never shrink');
  assert.equal(sanitizeSettings({ shrinkTime: -3 }).shrinkTime, SHRINK_INFINITE);
  assert.equal(sanitizeSettings({ shrinkTime: 9999 }).shrinkTime, SETTINGS_SCHEMA.shrinkTime.max);
  assert.equal(sanitizeSettings({ shrinkTime: 'x' }).shrinkTime, defaultSettings().shrinkTime);
  assert.equal(sanitizeSettings({ shrinkTime: 0 }).shrinkTime, 0);
});

test('Baba Yaga frequency is a clamped setting', () => {
  assert.equal(defaultSettings().byFreq, 1);
  assert.equal(sanitizeSettings({ byFreq: 99 }).byFreq, SETTINGS_SCHEMA.byFreq.max);
  assert.equal(sanitizeSettings({ byFreq: 0 }).byFreq, 0);
  assert.equal(sanitizeSettings({ byFreq: 2.5 }).byFreq, 2.5);
});

test('zero frequency disables spawning and legacy toggles migrate to frequencies', () => {
  assert.equal(sanitizeSettings({ babaYaga: false, byFreq: 2 }).byFreq, 0);
  assert.equal(sanitizeSettings({ obstaclesOn: false, obstacleFreq: 2 }).obstacleFreq, 0);
  assert.equal(sanitizeSettings({ obstaclesOn: true }).obstacleFreq, 1);
  assert.equal(sanitizeSettings({ babaYaga: null }).byFreq, 1);
  assert.equal(sanitizeSettings({ obstaclesOn: true, obstacleFreq: null }).obstacleFreq, 1);
  assert.equal(sanitizeSettings({ obstaclesOn: true, obstacleFreq: 2 }).obstacleFreq, 2);
  assert.equal('babaYaga' in defaultSettings(), false);
  assert.equal('obstaclesOn' in defaultSettings(), false);
  const { g } = setupDuel({ byFreq: 0, obstacleFreq: 0, shrinkTime: 0 });
  g.puTimer = g.obstTimer = 0;
  g._updatePowerup(60);
  g._updateObstacles(60);
  assert.equal(g.powerup, null);
  assert.equal(g.obstacles.length, 0);
  assert.ok(!g.drainEvents().some((e) => e.type === 'pu_spawn' || e.type === 'obst_warn'));
});

test('damage multiplier is clamped and scales hit damage and recorded stats', () => {
  assert.equal(defaultSettings().damageMult, 1);
  assert.equal(sanitizeSettings({ damageMult: 0 }).damageMult, 0.25);
  assert.equal(sanitizeSettings({ damageMult: 99 }).damageMult, 3);
  for (const damageMult of [0.25, 1, 3]) {
    const { g, a, b } = setupDuel({ damageMult });
    g._addDamage(b, 20, a);
    assert.equal(b.damage, 20 * damageMult);
    assert.equal(b.stats.dmgTaken, 20 * damageMult);
    assert.equal(a.stats.dmgGiven, 20 * damageMult);
    assert.equal(b.stats.maxDamage, 20 * damageMult);
    b.protect = 1;
    g._addDamage(b, 20, a);
    assert.equal(b.damage, 20 * damageMult, 'protection still blocks damage');
    b.protect = 0;
    b.damage = TUNE.maxDamage - 1;
    const taken = b.stats.dmgTaken;
    g._addDamage(b, 20, a);
    assert.equal(b.damage, TUNE.maxDamage);
    assert.equal(b.stats.dmgTaken - taken, 1, 'stats count only damage below the cap');
  }
  const { g, a, b } = setupDuel({ damage: false, damageMult: 3 });
  g._addDamage(b, 20, a);
  assert.equal(b.damage, TUNE.fixedDamage);
  assert.equal(b.stats.dmgTaken, 0);
});

// Two balls overlapping by a hair along x, with a on the left.
function contactPair(settings = {}) {
  const { g, a, b } = setupDuel(settings);
  a.touch = {};
  b.touch = {};
  a.x = b.x - (a.radius + b.radius) + 0.01;
  return { g, a, b };
}

test('rolling someone along (dribbling) deals no damage, a run-up hit still does', () => {
  assert.equal(defaultSettings().rehitDelay, 1);
  assert.equal(sanitizeSettings({ rehitDelay: 99 }).rehitDelay, SETTINGS_SCHEMA.rehitDelay.max);
  assert.equal(sanitizeSettings({ rehitDelay: 0 }).rehitDelay, 0);
  const dribble = (settings, damage, gap) => {
    const { g, a, b } = setupDuel(settings);
    b.damage = damage;
    a.x = b.x - (a.radius + b.radius) - gap;
    g.setInput(a.id, { mx: 1, my: 0 });
    let first = 0;
    for (let i = 0; i < 4 / DT; i++) {
      g.step();
      if (!first) first = b.stats.dmgTaken;
    }
    return { first, total: b.stats.dmgTaken };
  };
  assert.ok(dribble({ rehitDelay: 0, bounce: 3 }, 100, 0.05).total > 5, 'without a re-hit delay the light bumps add up');
  assert.equal(dribble({ bounce: 3 }, 100, 0.05).total, 0, 'pushing from contact never hurts');
  assert.equal(dribble({}, 200, 0.05).total, 0);
  const runUp = dribble({}, 50, 6);
  assert.ok(runUp.first > 5, 'the first hit after a run-up deals damage');
  assert.equal(runUp.total, runUp.first, 'rolling on after the hit adds nothing');
});

test('the re-hit delay counts time apart, and dashes ignore it', () => {
  const hit = (since, dash = false) => {
    const { g, a, b } = contactPair();
    if (since !== null) a.touch[b.id] = b.touch[a.id] = g.time - since;
    a.vx = 8;
    if (dash) {
      a.boostT = 0.2;
      a.dashPower = 1;
    }
    g._collide(a, b);
    return b.stats.dmgTaken;
  };
  assert.ok(hit(null) > 0, 'first contact hurts');
  assert.equal(hit(0.5), 0, 'touched half a second ago: still the same push');
  assert.ok(Math.abs(hit(1.5) - hit(null)) < 1e-9, 'apart for longer than the delay: a fresh hit');
  assert.ok(hit(0, true) > 0, 'a dash always hurts');
  const { g, a, b } = contactPair();
  a.vx = 8;
  g._collide(a, b);
  assert.equal(a.touch[b.id], g.time, 'contact is remembered by both balls');
  assert.equal(b.touch[a.id], g.time);
});

test('catching a retreating ball only hits as hard as the closing speed', () => {
  const hit = (bvx) => {
    const { g, a, b } = contactPair({ rehitDelay: 0 });
    a.vx = 10;
    b.vx = bvx;
    g._collide(a, b);
    return b.stats.dmgTaken;
  };
  const still = hit(0);
  assert.ok(still > 0);
  assert.ok(Math.abs(hit(5) / still - 0.5) < 1e-9, 'half the closing speed, half the damage');
});

test('names are sanitized', () => {
  assert.equal(sanitizeName('  <b>Hi</b>  '), 'bHi/b');
  assert.equal(sanitizeName(''), 'Player');
  assert.equal(sanitizeName('a'.repeat(40)).length, 12);
});

test('weight classes trade speed for mass monotonically', () => {
  let prev = null;
  for (let w = 0; w < WEIGHT_STEPS; w++) {
    const s = ballStats(w);
    if (prev) {
      assert.ok(s.mass > prev.mass, 'heavier mass');
      assert.ok(s.speed < prev.speed, 'slower top speed');
    }
    prev = s;
  }
});

test('knockback is 1.0 at the fixed 50% damage', () => {
  assert.ok(Math.abs(knockback(TUNE.fixedDamage) - 1) < 1e-9);
  assert.ok(knockback(150) > knockback(50));
});

for (const arena of ['classic', 'hole', 'hex']) {
  for (const shrink of ['zones', 'continuous']) {
    test(`a ${arena}/${shrink} bot match always finishes with results`, () => {
      const settings = sanitizeSettings({ arena, shrink, lives: 2, obstaclesOn: true, obstacleFreq: 2, shrinkTime: 30 });
      const g = new Game({ settings, players: players(4), seed: 1234 });
      run(g, TUNE.hardTimeLimit + 30);
      assert.ok(g.finished, 'match finished');
      const r = g.results();
      assert.equal(r.players.length, 4);
      const places = r.players.map((p) => p.place);
      assert.ok(places.includes(1));
      if (!r.draw) assert.equal(r.players.find((p) => p.id === r.winner).place, 1);
    });
  }
}

test('players enter the arena with momentum after the countdown', () => {
  const g = new Game({ settings: sanitizeSettings({}), players: players(2), seed: 5 });
  assert.ok(g.balls.every((b) => b.state === 'staged'));
  assert.ok(g.balls.every((b) => polyNorm(b.x, b.y) > g.arena.outer), 'staged outside the rim');
  run(g, 3.05);
  assert.ok(g.balls.every((b) => b.state === 'entering'));
  const landed = new Map();
  for (let i = 0; i < 120 && landed.size < 2; i++) {
    g.step();
    for (const b of g.balls) if (b.state === 'alive' && !landed.has(b.id)) landed.set(b.id, Math.hypot(b.vx, b.vy));
  }
  assert.equal(landed.size, 2);
  for (const v of landed.values()) assert.ok(v > 5, 'landed with momentum');
});

test('damage stays fixed at 50% when disabled', () => {
  const g = new Game({ settings: sanitizeSettings({ damage: false }), players: players(4, 'hard'), seed: 9 });
  for (let i = 0; i < 60 * 40 && !g.finished; i++) {
    g.step();
    for (const b of g.balls) assert.equal(b.damage, TUNE.fixedDamage);
  }
});

function setupDuel(settings = {}) {
  const g = new Game({ settings: sanitizeSettings({ babaYaga: true, ...settings }), players: players(2, null), seed: 3, countdown: 0.01 });
  run(g, 1.6);
  const [a, b] = g.balls;
  for (const x of g.balls) {
    x.state = 'alive';
    x.z = 0;
    x.vx = x.vy = 0;
    x.protect = 0;
  }
  a.x = -4;
  a.y = 0;
  b.x = 2;
  b.y = 0;
  return { g, a, b };
}

test('Baba Yaga: aim line, 3x dash and full momentum transfer on hit', () => {
  const { g, a, b } = setupDuel();
  a.hasBY = true;
  g.setInput(a.id, { mx: 0, my: 0, act: true, ax: 1, ay: 0 });
  g.step();
  assert.ok(a.aiming, 'aiming after pressing');
  g.setInput(a.id, { act: false, ax: 1, ay: 0 });
  for (let i = 0; i < 30 && !a.dashing; i++) g.step();
  assert.ok(a.dashing, 'fires after minimum aim time');
  assert.ok(Math.abs(Math.hypot(a.vx, a.vy) - a.speed * TUNE.bySpeedMult) < 1e-6, 'dash at 3x top speed');
  const dmgBefore = b.damage;
  const expected = byImpactSpeed(g.settings, a, b, Math.max(1, knockback(dmgBefore)));
  for (let i = 0; i < 30 && a.dashing; i++) g.step();
  assert.ok(!a.dashing, 'dash stopped on impact');
  assert.ok(Math.hypot(a.vx, a.vy) < 1e-6, 'shooter stopped instantly');
  assert.ok(Math.abs(b.vx - expected) / expected < 0.08, `victim got the impact (${b.vx} vs ${expected})`);
  assert.ok(b.stats.dmgTaken >= dmgBefore + TUNE.byDamage - 1e-6);
});

test('a Baba Yaga hit shoves 2.5x as hard as a fully charged dash ram', () => {
  const ram = (fire) => {
    const { g, a, b } = setupDuel({ dashDamage: 1 });
    a.x = -4;
    b.x = 2;
    b.damage = 50;
    if (fire) {
      a.hasBY = true;
      g.setInput(a.id, { act: true, ax: 1, ay: 0 });
      g.step();
      g.setInput(a.id, { act: false, ax: 1, ay: 0 });
      for (let i = 0; i < 30 && !a.dashing; i++) g.step();
    } else {
      a.dashPower = g.settings.dashChargeMax;
      a.boostDx = 1;
      a.boostDy = 0;
      a.boostSpeed = a.speed * a.dashAdj * g.settings.dashSpeed;
      a.boostT = a.boostDur = TUNE.dashTime;
    }
    for (let i = 0; i < 60 && b.vx === 0; i++) g.step();
    return b.vx;
  };
  const dash = ram(false);
  const by = ram(true);
  assert.ok(dash > 0 && by > 0);
  assert.ok(Math.abs(by / dash - TUNE.byImpact) < 0.35, `Baba Yaga ${by.toFixed(1)} vs full dash ${dash.toFixed(1)} -> ${(by / dash).toFixed(2)}x`);
});

test('a Baba Yaga that misses stops at the edge instead of falling off', () => {
  const { g, a } = setupDuel();
  a.hasBY = true;
  a.y = 5;
  g.setInput(a.id, { act: true, ax: 0, ay: 1 });
  g.step();
  g.setInput(a.id, { act: false, ax: 0, ay: 1 });
  let stopped = false;
  for (let i = 0; i < 120; i++) {
    g.step();
    if (g.drainEvents().some((e) => e.type === 'by_stop' && e.id === a.id)) stopped = true;
  }
  assert.ok(stopped, 'the stop is announced');
  assert.equal(a.state, 'alive', 'still on the floor');
  assert.ok(!a.dashing);
  assert.ok(Math.hypot(a.vx, a.vy) < 1e-6, 'came to rest');
  assert.ok(g.arena.supportAt(a.x, a.y));
  assert.ok(g.arena.edgeDist(a.x, a.y) < 0.8, `rests at the rim (${g.arena.edgeDist(a.x, a.y).toFixed(2)} from the edge)`);
});

test('the Baba Yaga power-up can be disabled', () => {
  const g = new Game({ settings: sanitizeSettings({ babaYaga: false }), players: players(3), seed: 77 });
  let spawned = false;
  for (let i = 0; i < 60 * 120 && !g.finished; i++) {
    g.step();
    if (g.powerup) spawned = true;
  }
  assert.equal(spawned, false);
});

test('losing all lives eliminates; respawns in between', () => {
  const { g, a } = setupDuel({ lives: 2 });
  a.x = 100;
  g.step();
  assert.equal(a.state, 'falling');
  run(g, TUNE.fallTime + 0.05);
  assert.equal(a.lives, 1);
  assert.equal(a.state, 'dead');
  run(g, TUNE.respawnDelay + 0.05);
  assert.equal(a.state, 'entering');
  run(g, 2);
  assert.equal(a.state, 'alive');
  a.x = 100;
  run(g, TUNE.fallTime + 0.2);
  assert.equal(a.state, 'out');
  assert.ok(g.phase === 'over');
  assert.equal(g.winner, g.balls[1].id);
});

test('edge camping raises damage', () => {
  const { g, a, b } = setupDuel();
  a.x = g.arena.outer - 1;
  a.y = 0;
  b.x = -6;
  b.y = 0;
  a.damage = 10;
  for (let i = 0; i < 60 * 5; i++) {
    a.x = g.arena.outer - 1;
    a.vx = a.vy = 0;
    b.vx = b.vy = 0;
    g.step();
  }
  assert.ok(a.camping, 'flagged as camping');
  assert.ok(a.damage > 10 + TUNE.campRate, 'camping added damage');
});

test('landing a hit no longer heals the attacker', () => {
  const { g, a, b } = setupDuel();
  a.x = g.arena.outer - 3;
  a.y = 0;
  b.x = a.x + a.radius + b.radius + 0.05;
  b.y = 0;
  a.damage = 40;
  a.vx = 12;
  g.step();
  assert.ok(b.damage > 0, 'victim took damage');
  assert.equal(a.damage, 40, 'attacker was not healed by the hit');
});

test('standing in the middle slowly lowers damage, more so the closer to the centre', () => {
  const heal = (x, seconds = 4) => {
    const { g, a, b } = setupDuel();
    a.damage = 60;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      a.x = x;
      a.y = 0;
      a.vx = a.vy = 0;
      b.vx = b.vy = 0;
      b.x = -6;
      b.y = 0;
      g.step();
    }
    return 60 - a.damage;
  };
  const centre = heal(0);
  const nearCentre = heal(3);
  const rim = heal(10, 2);
  assert.ok(centre > 0 && centre < TUNE.centerHeal * 4 + 0.5, `slow heal (${centre})`);
  assert.ok(Math.abs(centre - 30) < 0.6, 'heals 7.5% per second, 2.5x the previous rate');
  assert.ok(nearCentre > 0 && nearCentre < centre, 'weaker away from the centre');
  assert.equal(rim, 0, 'no healing near the rim');
  const off = setupDuel({ damage: false });
  off.a.x = off.a.y = 0;
  run(off.g, 2);
  assert.equal(off.a.damage, TUNE.fixedDamage, 'damage off stays fixed');
});

test('damage heals toward the middle of a hole arena band and never below zero', () => {
  const { g, a, b } = setupDuel({ arena: 'hole' });
  const mid = (g.arena.outer + g.arena.hole) / 2;
  b.x = -mid;
  b.y = 0;
  a.damage = 0.5;
  for (let i = 0; i < 120; i++) {
    a.x = mid;
    a.y = 0;
    a.vx = a.vy = 0;
    b.vx = b.vy = 0;
    b.x = -mid;
    g.step();
  }
  assert.equal(a.damage, 0);
});

test('hex tiles crumble under weight and respawn after the configured time', () => {
  const settings = sanitizeSettings({ arena: 'hex', hexRespawn: 3 });
  const g = new Game({ settings, players: players(2, null), seed: 11, countdown: 0.01 });
  run(g, 1.6);
  const a = g.balls[0];
  const i = g.arena.tileAt(0, 0);
  const tile = g.arena.tiles[i];
  a.x = 0;
  a.y = 0;
  let sawGone = false;
  let goneAt = 0;
  for (let k = 0; k < 60 * 6; k++) {
    if (a.state === 'alive') {
      a.x = 0;
      a.y = 0;
      a.vx = a.vy = 0;
    }
    g.step();
    if (tile.state === TILE.GONE && !sawGone) {
      sawGone = true;
      goneAt = g.arena.time;
    }
  }
  assert.ok(sawGone, 'tile fell');
  const t0 = g.arena.time;
  while (tile.state !== TILE.SOLID && g.arena.time - t0 < 10) g.step();
  assert.equal(tile.state, TILE.SOLID);
  assert.ok(Math.abs(g.arena.time - goneAt - (3 + TUNE.hexRiseTime)) < 0.1, 'respawned after the configured delay');
});

test('heavier balls crumble hex tiles faster', () => {
  const times = [];
  for (const w of [0, 6]) {
    const arena = new Arena(sanitizeSettings({ arena: 'hex' }), new RNG(1));
    const ball = { state: 'alive', z: 0, x: 0, y: 0, mass: ballStats(w).mass };
    let t = 0;
    while (arena.tiles[arena.tileAt(0, 0)].state === TILE.SOLID && t < 10) {
      arena.update(DT, [ball]);
      t += DT;
    }
    times.push(t);
  }
  assert.ok(times[1] < times[0]);
});

test('arena sizes scale up to 3x and zones shrink classic arenas', () => {
  const a1 = new Arena(sanitizeSettings({ size: 1 }), new RNG(1));
  const a3 = new Arena(sanitizeSettings({ size: 3 }), new RNG(1));
  assert.ok(Math.abs(a3.A / a1.A - 3) < 1e-9);
  const t = a1.pace.grace + a1.pace.interval * 1.5;
  assert.ok(a1.outerAt(t) < a1.A);
  const hole = new Arena(sanitizeSettings({ arena: 'hole' }), new RNG(1));
  assert.equal(hole.outerAt(t), hole.A);
  assert.ok(hole.holeAt(t) > 0);
  const cont = new Arena(sanitizeSettings({ shrink: 'continuous' }), new RNG(1));
  const o1 = cont.outerAt(cont.pace.grace + 1);
  const o2 = cont.outerAt(cont.pace.grace + 1.5);
  assert.ok(o2 < o1 && o1 - o2 < 0.5, 'continuous shrink is smooth');
});

test('the arena is fully shrunk exactly at the chosen duration', () => {
  for (const shrinkTime of [20, 60, 145]) {
    for (const size of [0.25, 1, 3]) {
      const zones = new Arena(sanitizeSettings({ shrinkTime, size, shrink: 'zones' }), new RNG(1));
      assert.ok(zones.outerAt(shrinkTime - 0.05) > zones.outerAt(shrinkTime + 0.05) - 1e-9);
      assert.ok(Math.abs(zones.outerAt(shrinkTime + 0.05) - zones.minA) < 1e-6, `zones ${shrinkTime}s x${size}: final size reached at the shrink time`);
      assert.ok(zones.outerAt(shrinkTime - 0.05) > zones.minA + zones.zoneW * 0.5, 'last drop has not happened a moment earlier');
      const cont = new Arena(sanitizeSettings({ shrinkTime, size, shrink: 'continuous' }), new RNG(1));
      assert.ok(Math.abs(cont.outerAt(shrinkTime) - cont.minA) < 1e-6, `continuous ${shrinkTime}s x${size}`);
      assert.ok(cont.outerAt(shrinkTime - 2) > cont.minA);
      const hole = new Arena(sanitizeSettings({ shrinkTime, size, arena: 'hole', shrink: 'zones' }), new RNG(1));
      assert.ok(Math.abs(hole.holeAt(shrinkTime + 0.05) - hole.maxH) < 1e-6);
      assert.ok(hole.holeAt(shrinkTime - 0.05) < hole.maxH - 1e-6);
    }
  }
});

test('hex tiles finish collapsing at the chosen duration', () => {
  for (const shrink of ['zones', 'continuous']) {
    const a = new Arena(sanitizeSettings({ arena: 'hex', size: 2, shrinkTime: 90, shrink }), new RNG(3));
    const outer = a.tiles.filter((t) => t.ring >= 1 && t.ring < a.hexR + 1 && t.doomAt < a.sdAt);
    const last = Math.max(...outer.map((t) => t.doomAt));
    assert.ok(Math.abs(last - 90) < 1.2, `${shrink}: last pre-sudden-death tile falls at ${last.toFixed(1)}s`);
    assert.ok(Math.abs(a.sdAt - 110) < 1e-9, 'sudden death follows 20s later');
  }
});

test('an infinite shrink time keeps the arena at full size forever', () => {
  for (const arena of ['classic', 'hole', 'hex']) {
    const s = sanitizeSettings({ arena, shrinkTime: 0 });
    const a = new Arena(s, new RNG(2));
    assert.equal(a.sdAt, Infinity);
    for (const t of [10, 500, 1e6]) {
      a.time = t;
      if (arena === 'hex') assert.ok(a.tiles.every((tile) => tile.doomAt === Infinity));
      else {
        assert.equal(a.outerAt(t), a.A);
        assert.equal(a.holeAt(t), 0);
      }
    }
    assert.ok(matchTimeLimit(s) >= TUNE.hardTimeLimit);
  }
  const g = new Game({ settings: sanitizeSettings({ shrinkTime: 0, lives: 9 }), players: players(2, 'hard'), seed: 8, countdown: 0.05 });
  run(g, 200);
  assert.ok(g.arena.outer === g.arena.A && !g.arena.suddenDeath, 'no shrinking or sudden death');
});

test('long shrink durations are not cut off by the match time limit', () => {
  assert.ok(matchTimeLimit(sanitizeSettings({ shrinkTime: 300 })) > 300 + 20);
  assert.equal(matchTimeLimit(sanitizeSettings({ shrinkTime: 30 })), TUNE.hardTimeLimit);
});

test('tiny 0.25x arenas of every type still work and finish', () => {
  for (const arena of ['classic', 'hole', 'hex']) {
    for (const shrink of ['zones', 'continuous']) {
      const settings = sanitizeSettings({ arena, shrink, size: 0.25, lives: 2, shrinkTime: 20 });
      const g = new Game({ settings, players: players(3), seed: 11 });
      assert.ok(g.arena.room() > 0, `${arena} has a floor`);
      run(g, matchTimeLimit(settings) + 30);
      assert.ok(g.finished, `${arena}/${shrink} 0.25x match finished`);
      for (const b of g.balls) assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y));
    }
  }
});

test('obstacle settings default to off with bounce 0.5x, and are clamped', () => {
  const d = defaultSettings();
  assert.equal(d.obstacleFreq, 0);
  assert.equal(d.obstacleBounce, 0.5);
  assert.equal(sanitizeSettings({ obstacleBounce: 9 }).obstacleBounce, 3);
  assert.equal(sanitizeSettings({ obstacleBounce: -1 }).obstacleBounce, 0);
  assert.equal(sanitizeSettings({ obstacleBounce: 2.25 }).obstacleBounce, 2.25);
  assert.equal(sanitizeSettings({ obstacleSize: 99 }).obstacleSize, SETTINGS_SCHEMA.obstacleSize.max);
  assert.equal(sanitizeSettings({ obstacleFreq: 0 }).obstacleFreq, 0);
  assert.equal(sanitizeSettings({ obstacleLife: 1 }).obstacleLife, SETTINGS_SCHEMA.obstacleLife.min);
  assert.ok(SETTINGS_SCHEMA.obstacleSize.default > 1, 'obstacles are bigger than they used to be');
});

test('obstacles reflect the momentum of whoever hits them, scaled by the bounce setting', () => {
  const reflected = (obstacleBounce) => {
    const { g, a } = setupDuel({ obstacleBounce, babaYaga: false });
    const o = { id: 1, x: 0, y: 0, r: 1.5, cr: 1.4, sides: 5, rot: 0, phase: 'up', t: 0, life: 99, solid: true };
    g.obstacles.push(o);
    a.x = -3.2;
    a.y = 0;
    a.vx = 10;
    let pre = a.vx;
    for (let i = 0; i < 200; i++) {
      pre = a.vx;
      g.step();
      if (a.vx < pre * 0.5) break;
    }
    return -a.vx / pre;
  };
  const none = reflected(0);
  assert.ok(Math.abs(none) < 0.12, `no bounce: stops dead against it (${none})`);
  const half = reflected(0.5);
  const full = reflected(1);
  const triple = reflected(3);
  assert.ok(Math.abs(half - 0.5) < 0.12, `0.5x -> ${half.toFixed(2)}`);
  assert.ok(Math.abs(full - 1) < 0.15, `1x -> ${full.toFixed(2)}`);
  assert.ok(Math.abs(triple - 3) < 0.4, `3x -> ${triple.toFixed(2)}`);
});

test('obstacle frequency, size and duration are configurable', () => {
  const collect = (extra) => {
    const g = new Game({ settings: sanitizeSettings({ obstaclesOn: true, size: 2, shrinkTime: 0, lives: 9, ...extra }), players: players(2, null), seed: 12, countdown: 0.01 });
    run(g, 0.5);
    for (const b of g.balls) b.state = 'alive';
    const seen = new Map();
    let warns = 0;
    for (let i = 0; i < 60 * 150; i++) {
      g.balls[0].x = -15;
      g.balls[1].x = 15;
      for (const b of g.balls) {
        b.y = 0;
        b.vx = b.vy = 0;
      }
      g.step();
      for (const e of g.drainEvents()) if (e.type === 'obst_warn') warns++;
      for (const o of g.obstacles) seen.set(o.id, o);
    }
    const all = [...seen.values()];
    const avg = (f) => all.reduce((s, o) => s + f(o), 0) / all.length;
    return { warns, r: avg((o) => o.r), life: avg((o) => o.life), n: all.length };
  };
  const base = collect({});
  assert.ok(base.n > 3);
  const often = collect({ obstacleFreq: 4 });
  assert.ok(often.warns > base.warns * 1.8, `frequency: ${often.warns} vs ${base.warns} spawns`);
  const small = collect({ obstacleSize: 0.5 });
  const large = collect({ obstacleSize: 3 });
  assert.ok(large.r > small.r * 2.5, `size: ${large.r.toFixed(2)} vs ${small.r.toFixed(2)}`);
  const brief = collect({ obstacleLife: 4 });
  const long = collect({ obstacleLife: 30 });
  assert.ok(Math.abs(brief.life - 4) < 0.6 && Math.abs(long.life - 30) < 4, `duration: ${brief.life.toFixed(1)} / ${long.life.toFixed(1)}`);
  const off = new Game({ settings: sanitizeSettings({ obstaclesOn: false }), players: players(2, null), seed: 12, countdown: 0.01 });
  run(off, 60);
  assert.equal(off.obstacles.length, 0, 'no obstacles when switched off');
});

test('the Baba Yaga frequency setting speeds up spawns (4x is roughly every 7 seconds)', () => {
  const avgGap = (byFreq) => {
    const g = new Game({ settings: sanitizeSettings({ byFreq, shrinkTime: 0, lives: 9 }), players: players(2, null), seed: 31, countdown: 0.01 });
    run(g, 0.5);
    for (const b of g.balls) {
      b.state = 'alive';
      b.z = 0;
    }
    const gaps = [];
    let last = g.playTime;
    for (let i = 0; i < 60 * 600; i++) {
      g.balls[0].x = -6;
      g.balls[1].x = 6;
      for (const b of g.balls) {
        b.y = 0;
        b.vx = b.vy = 0;
      }
      g.step();
      if (g.drainEvents().some((e) => e.type === 'pu_spawn')) {
        gaps.push(g.playTime - last);
        last = g.playTime;
        g.powerup.t = 100; // expire it straight away so only the countdown is measured
      }
    }
    assert.ok(gaps.length > 5, `${gaps.length} spawns`);
    return gaps.slice(1).reduce((s, v) => s + v, 0) / (gaps.length - 1);
  };
  const normal = avgGap(1);
  const fast = avgGap(4);
  assert.ok(normal > 20 && normal < 35, `default average ${normal.toFixed(1)}s`);
  assert.ok(fast > 5 && fast < 9, `4x average ${fast.toFixed(1)}s`);
});

test('hex tile state survives network encoding', () => {
  const s = sanitizeSettings({ arena: 'hex', size: 2 });
  const src = new Arena(s, new RNG(4));
  src.tiles[3].state = TILE.GONE;
  src.tiles[5].state = TILE.CRACK;
  src.tiles[7].integrity = 0.3;
  const dst = new Arena(s, new RNG(99));
  dst.decodeTiles(src.encodeTiles());
  assert.equal(dst.tiles[3].state, TILE.GONE);
  assert.equal(dst.tiles[5].state, TILE.CRACK);
  assert.ok(Math.abs(dst.tiles[7].integrity - 0.3) < 0.15);
});

test('snapshots are compact and JSON-safe', () => {
  const g = new Game({ settings: sanitizeSettings({ arena: 'hex', size: 3, obstaclesOn: true, obstacleFreq: 2 }), players: players(6), seed: 2 });
  run(g, 20);
  const json = JSON.stringify(g.snapshot());
  assert.ok(json.length < 4000, `snapshot ${json.length} bytes`);
});


test('dash / dodge settings are sanitized and clamped', () => {
  const d = defaultSettings();
  assert.equal(d.dashSpeed, 1.6, 'dash is slightly weaker than before (was 1.8)');
  assert.equal(d.dashDamage, 1.2, 'dash is slightly weaker than before (was 1.3)');
  assert.equal(d.dashCooldown, 1.75);
  assert.equal(d.dodgeCooldown, 1);
  assert.equal(d.dashChargeTime, 2);
  assert.equal(d.dashChargeMax, 3, 'a full charge is 3x by default');
  assert.ok(d.dashSpeed > 1 && d.dashDamage > 1 && d.dodgeSpeed > 0);
  const s = sanitizeSettings({ dashSpeed: 99, dashDamage: -4, dashCooldown: 'x', dodgeSpeed: 1.26, dodgeCooldown: 0, dashChargeTime: 99, dashChargeMax: 0 });
  assert.equal(s.dashSpeed, 3);
  assert.equal(s.dashDamage, 1);
  assert.equal(s.dashCooldown, d.dashCooldown);
  assert.equal(s.dodgeSpeed, 1.25);
  assert.equal(s.dodgeCooldown, 0.5);
  assert.equal(s.dashChargeTime, SETTINGS_SCHEMA.dashChargeTime.max);
  assert.equal(s.dashChargeMax, 1);
  assert.equal(sanitizeSettings({ dashCooldown: 1.234 }).dashCooldown, 1.25);
  assert.equal(sanitizeSettings({ dashChargeTime: 1.5, dashChargeMax: 3 }).dashChargeMax, 3);
});

test('slider settings are fine-grained', () => {
  for (const [key, spec] of Object.entries(SETTINGS_SCHEMA)) {
    if (spec.type === 'num') assert.ok(spec.step <= 0.05 || ['hexRespawn', 'shrinkTime', 'obstacleLife'].includes(key), `${key} step ${spec.step}`);
  }
  const s = sanitizeSettings({ bounce: 0.35, dropShock: 1.15, dashDamage: 1.14, dodgeCooldown: 0.85 });
  assert.equal(s.bounce, 0.35);
  assert.equal(s.dropShock, 1.15);
  assert.equal(s.dashDamage, 1.14);
  assert.equal(s.dodgeCooldown, 0.85);
});

test('dash power climbs exponentially: 100% on a tap, ~150% after 1s, 300% when fully charged', () => {
  const s = defaultSettings();
  assert.equal(dashPower(s, 0), 1);
  assert.equal(dashPower(s, TUNE.dashCharge), 1, 'a tap is exactly 1x');
  assert.ok(Math.abs(dashPower(s, 1) - 1.5) < 0.01, `1s -> ${dashPower(s, 1)}`);
  assert.ok(Math.abs(dashPower(s, 2) - 3) < 1e-9);
  assert.equal(dashPower(s, 5), 3, 'capped at a full charge');
  // exponential: each extra slice of charge adds more than the previous one
  const steps = [0.4, 0.8, 1.2, 1.6, 2].map((t) => dashPower(s, t));
  for (let i = 2; i < steps.length; i++) assert.ok(steps[i] - steps[i - 1] > steps[i - 1] - steps[i - 2]);
  // the top multiplier and the charge duration are configurable
  const big = sanitizeSettings({ dashChargeMax: 4, dashChargeTime: 1 });
  assert.ok(Math.abs(dashPower(big, 1) - 4) < 1e-9);
  assert.ok(dashPower(big, 0.6) < 4 && dashPower(big, 0.6) > 1);
  assert.equal(dashPower(sanitizeSettings({ dashChargeMax: 1 }), 2), 1, 'a 1x top power disables the bonus');
});

test('a full charge makes a dash last, and travel, 6x as long as a tap', () => {
  assert.equal(dashDuration(1), TUNE.dashTime);
  assert.ok(Math.abs(dashDuration(3) - 6 * TUNE.dashTime) < 1e-9, 'a 3x charge lasts 6x as long');
  assert.ok(Math.abs(dashDuration(2) - 3.5 * TUNE.dashTime) < 1e-9);
  const travel = (seconds) => {
    const { g, a, b } = setupDuel({ dashSpeed: 2, size: 3 });
    a.x = -31;
    b.x = 0;
    b.y = 25;
    holdDash(g, a);
    for (let i = 1; i < Math.round(seconds / DT); i++) {
      keepHeld(g, a);
      g.step();
    }
    g.setInput(a.id, { dashHeld: false, mx: 0, my: 0, ax: 1, ay: 0 });
    for (let i = 0; i < 30 && !(a.boostT > 0); i++) g.step();
    const x0 = a.x;
    const power = a.dashPower;
    let boostSteps = 0;
    for (let i = 0; i < 120 && a.boostT > 0; i++) {
      g.setInput(a.id, { mx: 0, my: 0 });
      g.step();
      boostSteps++;
    }
    return { dist: a.x - x0, power, secs: boostSteps * DT };
  };
  const tap = travel(0.1);
  const full = travel(2);
  assert.ok(Math.abs(full.power - 3) < 0.01);
  assert.ok(Math.abs(full.secs / tap.secs - 6) < 0.4, `boost lasts ${(full.secs / tap.secs).toFixed(2)}x as long`);
  assert.ok(Math.abs(full.dist / tap.dist - 6) < 0.6, `goes ${(full.dist / tap.dist).toFixed(2)}x as far`);
});

test('the dash charge level follows the power curve, not the clock', () => {
  const s = defaultSettings();
  assert.equal(dashChargeLevel(s, 0), 0);
  assert.equal(dashChargeLevel(s, TUNE.dashCharge), 0, 'a tap is level 0');
  assert.equal(dashChargeLevel(s, s.dashChargeTime), 1);
  assert.equal(dashChargeLevel(s, 99), 1);
  const half = dashChargeLevel(s, s.dashChargeTime / 2);
  assert.ok(half > 0 && half < 0.3, `half the time is only ${(half * 100).toFixed(0)}% of the way up the curve`);
  assert.ok(Math.abs(half - (dashPower(s, s.dashChargeTime / 2) - 1) / (s.dashChargeMax - 1)) < 1e-9);
  assert.equal(dashChargeLevel(sanitizeSettings({ dashChargeMax: 1 }), 1), 0.5, 'with no bonus it falls back to time');
});

// Presses dash with the button held; returns the ball for convenience.
function holdDash(g, a, dir = [1, 0]) {
  g.setInput(a.id, { dash: true, dashHeld: true, mx: dir[0], my: dir[1], ax: dir[0], ay: dir[1] });
  g.step();
}
const keepHeld = (g, a, dir = [1, 0]) => g.setInput(a.id, { dashHeld: true, mx: dir[0], my: dir[1], ax: dir[0], ay: dir[1] });

test('tapping Dash still freezes for 200ms, boosts in the aimed direction, then goes on cooldown', () => {
  const { g, a } = setupDuel({ dashSpeed: 2, dashCooldown: 4 });
  a.x = -8;
  a.vx = 10;
  g.setInput(a.id, { dash: true, mx: 1, my: 0, ax: 1, ay: 0 });
  for (let i = 0; i < 11; i++) {
    g.step();
    assert.equal(a.x, -8, 'no movement during the 200ms delay');
    assert.equal(a.vx, 0, 'momentum cancelled');
    assert.ok(a.charging, 'still charging');
    assert.equal(a.boostT, 0, 'not boosting early');
    assert.ok(g.flags(a) & FLAG.CHARGE);
    assert.ok(!g.drainEvents().some((e) => e.type === 'dash'), 'no launch effect early');
    g.setInput(a.id, { mx: 1, my: 0, ax: 1, ay: 0, dash: true, dodge: true });
  }
  g.step();
  g.step();
  assert.ok(!a.charging);
  assert.equal(a.dodgeT, 0, 'cannot cancel the charge with dodge');
  assert.ok(a.boostT > 0);
  const launch = g.drainEvents().filter((e) => e.type === 'dash');
  assert.equal(launch.length, 1);
  assert.equal(launch[0].p, 1, 'a tap launches at 100% power');
  assert.ok(Math.abs(Math.hypot(a.vx, a.vy) - a.speed * a.dashAdj * 2) < 1e-6, 'boost speed = multiplier x top speed');
  assert.ok(a.vx > 0 && Math.abs(a.vy) < 1e-9, 'launched in the aimed direction');
  assert.ok(a.dashCd > 4 * a.dashCdMult - 0.1, 'cooldown started at launch');
  assert.equal(a.stats.dashes, 1);
  run(g, TUNE.dashTime + 0.05);
  assert.ok(a.boostT <= 0, 'boost over');
  assert.ok(Math.hypot(a.vx, a.vy) < a.speed * 1.2, 'eased back to roughly top speed');
  g.setInput(a.id, { dash: true, mx: 0, my: 0 });
  g.step();
  assert.equal(a.stats.dashes, 1, 'cannot dash while on cooldown');
  assert.ok(!a.charging);
  run(g, 4);
  assert.equal(a.dashCd, 0);
});

test('holding Dash charges until release; power grows with the hold, then launches', () => {
  const launchPower = (seconds) => {
    const { g, a } = setupDuel({ dashSpeed: 2 });
    a.x = -8;
    holdDash(g, a);
    for (let i = 1; i < Math.round(seconds / DT); i++) {
      keepHeld(g, a);
      g.step();
    }
    assert.ok(a.charging, 'still charging while held');
    assert.equal(a.x, -8, 'frozen in place');
    assert.equal(a.boostT, 0);
    g.drainEvents();
    g.setInput(a.id, { dashHeld: false, mx: 1, my: 0, ax: 1, ay: 0 });
    g.step();
    assert.ok(!a.charging, 'released -> launched');
    assert.ok(a.boostT > 0);
    return g.drainEvents().find((e) => e.type === 'dash').p;
  };
  const tap = launchPower(0.3);
  const one = launchPower(1);
  const full = launchPower(2);
  assert.ok(tap < 1.06, `short hold ~100% (${tap})`);
  assert.ok(Math.abs(one - 1.5) < 0.03, `1s hold ~150% (${one})`);
  assert.ok(Math.abs(full - 3) < 0.03, `full charge 300% (${full})`);
});

test('releasing before 200ms still waits out the minimum delay and launches as a tap', () => {
  const { g, a } = setupDuel();
  holdDash(g, a);
  g.setInput(a.id, { dashHeld: false, mx: 1, my: 0, ax: 1, ay: 0 });
  for (let i = 0; i < 8; i++) {
    g.step();
    assert.ok(a.charging, 'delay not over yet');
    assert.equal(a.boostT, 0);
  }
  run(g, 0.1);
  assert.ok(a.boostT > 0 || a.stats.dashes === 1);
  assert.equal(a.stats.dashes, 1);
});

test('a fully charged dash waits for release, but launches by itself after the overhold safety', () => {
  const { g, a } = setupDuel({ dashChargeTime: 1 });
  holdDash(g, a);
  for (let i = 0; i < Math.round((1 + TUNE.dashOverhold - 0.1) / DT); i++) {
    keepHeld(g, a);
    g.step();
    assert.ok(a.charging);
  }
  assert.ok(a.dashChargeT >= 1, 'charge is capped by the setting but the player is still frozen');
  for (let i = 0; i < 12; i++) {
    keepHeld(g, a);
    g.step();
  }
  assert.ok(!a.charging, 'safety launch');
  assert.equal(a.stats.dashes, 1);
  assert.ok(Math.abs(g.drainEvents().find((e) => e.type === 'dash').p - defaultSettings().dashChargeMax) < 1e-9, 'at full power');
});

test('the dash aim swings slowly while charging so it can be dodged', () => {
  const { g, a } = setupDuel();
  holdDash(g, a, [1, 0]);
  keepHeld(g, a, [-1, 0]);
  g.step();
  const first = Math.atan2(a.boostDy, a.boostDx);
  assert.ok(Math.abs(first) < TUNE.dashAimTurn * DT * 1.5 + 1e-6, 'aim did not snap around');
  for (let i = 0; i < 30; i++) {
    keepHeld(g, a, [-1, 0]);
    g.step();
  }
  const half = Math.abs(Math.atan2(a.boostDy, a.boostDx));
  assert.ok(half > 0.5 && half < Math.PI - 0.3, `still turning after 0.5s (${half.toFixed(2)})`);
  assert.ok(Math.abs(half - TUNE.dashAimTurn * (31 * DT)) < 0.1, 'turn rate is limited');
  for (let i = 0; i < 60; i++) {
    keepHeld(g, a, [-1, 0]);
    g.step();
  }
  assert.ok(a.boostDx < -0.99, 'eventually points where the player aims');
  // the Baba Yaga aim, by contrast, is instant
  const by = setupDuel();
  by.a.hasBY = true;
  by.g.setInput(by.a.id, { act: true, ax: 1, ay: 0 });
  by.g.step();
  by.g.setInput(by.a.id, { act: true, ax: -1, ay: 0 });
  by.g.step();
  assert.ok(by.a.aimX < -0.99);
});

test('without a held direction the dash keeps its aim while charging', () => {
  const { g, a } = setupDuel();
  holdDash(g, a, [0, 1]);
  for (let i = 0; i < 30; i++) {
    g.setInput(a.id, { dashHeld: true, mx: 0, my: 0, ax: 0, ay: 0 });
    g.step();
  }
  assert.ok(Math.abs(a.boostDy - 1) < 1e-9 && Math.abs(a.boostDx) < 1e-9);
});

test('a charged dash hits harder: damage and knockback scale with the charge power', () => {
  const ram = (seconds) => {
    const { g, a, b } = setupDuel({ dashSpeed: 2 });
    a.x = -3.5;
    b.x = 2;
    holdDash(g, a);
    for (let i = 1; i < Math.round(seconds / DT); i++) {
      keepHeld(g, a);
      g.step();
    }
    g.setInput(a.id, { dashHeld: false, mx: 1, my: 0, ax: 1, ay: 0 });
    let dmg = 0;
    let vx = 0;
    let pw = 1;
    for (let i = 0; i < 40; i++) {
      g.step();
      if (b.damage > 0 && !dmg) {
        dmg = b.damage;
        vx = b.vx;
        pw = g.drainEvents().find((e) => e.type === 'hit')?.pw ?? 1;
      }
    }
    return { dmg, vx, pw };
  };
  const tap = ram(0.2);
  const full = ram(2);
  assert.ok(tap.dmg > 0 && full.dmg > 0);
  assert.ok(Math.abs(full.dmg / tap.dmg - 3) < 0.15, `damage x${(full.dmg / tap.dmg).toFixed(2)}`);
  assert.ok(full.vx > tap.vx * 1.8, 'knockback scales too');
  assert.ok(Math.abs(full.pw - 3) < 0.05, 'the hit event reports the power');
});

test('a dash can be tuned down to no charge bonus', () => {
  const { g, a, b } = setupDuel({ dashChargeMax: 1 });
  a.x = -3.5;
  b.x = 2;
  holdDash(g, a);
  for (let i = 1; i < 90; i++) {
    keepHeld(g, a);
    g.step();
  }
  g.setInput(a.id, { dashHeld: false });
  run(g, 0.6);
  const plain = setupDuel({ dashChargeMax: 1 });
  plain.a.x = -3.5;
  plain.b.x = 2;
  plain.g.setInput(plain.a.id, { dash: true, ax: 1, ay: 0 });
  run(plain.g, 0.6);
  assert.ok(Math.abs(b.stats.dmgTaken - plain.b.stats.dmgTaken) < 1e-6);
  assert.ok(b.stats.dmgTaken > 0);
});

test('a dash ram deals the configured extra damage', () => {
  const hit = (dashDamage, useDash) => {
    const { g, a, b } = setupDuel({ dashDamage, dashSpeed: 2 });
    a.x = -2;
    b.x = 2;
    g.setInput(a.id, { dash: useDash, mx: 1, my: 0, ax: 1, ay: 0 });
    for (let i = 0; i < 30 && b.damage === 0; i++) {
      g.step();
      g.setInput(a.id, { mx: 1, my: 0, ax: 1, ay: 0 });
    }
    return b.damage;
  };
  const plain = hit(1, true);
  const boosted = hit(2, true);
  assert.ok(plain > 0);
  assert.ok(Math.abs(boosted / plain - 2) < 0.05, `damage multiplier applied (${boosted} vs ${plain})`);
});

test('Dodge cancels momentum, sidesteps quickly and carries no momentum', () => {
  const { g, a } = setupDuel({ dodgeSpeed: 2, dodgeCooldown: 3 });
  a.x = 0;
  a.y = 0;
  a.vx = 10;
  g.setInput(a.id, { dodge: true, mx: 0, my: 0, ax: 0, ay: 1 });
  g.step();
  assert.ok(a.dodgeT > 0);
  const x0 = a.x;
  run(g, TUNE.dodgeTime + 0.02);
  assert.ok(a.dodgeT <= 0, 'dodge finished');
  assert.ok(Math.hypot(a.vx, a.vy) < 1e-6, 'no momentum left over');
  assert.ok(a.y > a.speed * 2 * TUNE.dodgeTime * 0.8, 'moved in the aimed direction');
  assert.ok(Math.abs(a.x - x0) < 0.3, 'forward momentum was cancelled');
  assert.ok(a.dodgeCd > 2.5, 'cooldown started');
});

test('Dodge without a direction sidesteps perpendicular to the motion', () => {
  const { g, a } = setupDuel();
  a.x = 0;
  a.vx = 8;
  g.setInput(a.id, { dodge: true, mx: 0, my: 0, ax: 0, ay: 0 });
  run(g, 0.3);
  assert.ok(Math.abs(a.y) > 1.5 && Math.abs(a.x) < 0.5);
});

test('a dodging heavy ball cannot shove a lighter one, and a dodge escapes a dash', () => {
  const { g, a, b } = setupDuel({ dashSpeed: 2.5 });
  a.x = -6;
  b.x = 0;
  // b dashes at a; a dodges sideways just in time
  g.setInput(b.id, { dash: true, ax: -1, ay: 0, mx: -1, my: 0 });
  g.step();
  g.setInput(b.id, { mx: -1, my: 0, ax: -1, ay: 0 });
  let dodged = false;
  for (let i = 0; i < 60 && (b.dashChargeT > 0 || b.boostT > 0); i++) {
    if (!dodged && Math.hypot(a.x - b.x, a.y - b.y) < 4.2) {
      g.setInput(a.id, { dodge: true, ax: 0, ay: 1 });
      dodged = true;
    }
    g.step();
  }
  assert.ok(dodged);
  assert.equal(a.damage, 0, 'dodged the dash without damage');
  // momentum-free ram: dodging into a stationary ball does not move or hurt it
  const d2 = setupDuel();
  const [x, y] = [d2.a, d2.b];
  x.x = -1.5;
  x.y = 0;
  y.x = 0;
  y.y = 0;
  x.mass = 5;
  d2.g.setInput(x.id, { dodge: true, ax: 1, ay: 0 });
  for (let i = 0; i < 12; i++) d2.g.step();
  assert.ok(Math.abs(y.x) < 1e-6 && Math.hypot(y.vx, y.vy) < 1e-6, 'victim not shoved');
  assert.equal(y.damage, 0);
});

test('charging dash is visible in snapshots with its live aim direction and charge time', () => {
  const { g, a } = setupDuel();
  holdDash(g, a, [0, -1]);
  for (let i = 0; i < 29; i++) {
    keepHeld(g, a, [0, -1]);
    g.step();
  }
  const row = g.snapshot().b.find((b) => b[0] === a.id);
  assert.ok(row[9] & FLAG.CHARGE);
  assert.equal(row[9] & FLAG.BOOST, 0);
  assert.equal(row[4], 0, 'frozen: no horizontal speed');
  assert.equal(row[5], 0, 'frozen: no vertical speed');
  assert.ok(Math.abs(row[10] + Math.PI / 2) < 0.01, 'aim angle is sent');
  assert.ok(Math.abs(row[11] - 0.5) < 0.05, 'charge time is sent');
  g.setInput(a.id, { dashHeld: false });
  g.step();
  const after = g.snapshot().b.find((b) => b[0] === a.id);
  assert.equal(after[9] & FLAG.CHARGE, 0);
  assert.ok(after[9] & FLAG.BOOST);
  assert.equal(FLAG.CHARGE & FLAG.DROP, 0, 'charge and drop flags do not collide');
});

test('getting hit while holding a charge cancels it, and standard physics apply', () => {
  const { g, a, b } = setupDuel({ dashCooldown: 3 });
  a.x = 0;
  b.x = a.radius + b.radius + 0.05;
  b.vx = -12;
  holdDash(g, a);
  assert.ok(a.vx < 0, 'hit knocks the charging player back');
  assert.ok(!a.charging, 'charge cancelled');
  assert.ok(!a.dashFrozen);
  assert.equal(a.boostT, 0);
  assert.ok(a.damage > 0);
  assert.ok(a.dashCd > 2, 'a cancelled charge still goes on cooldown');
  assert.ok(g.drainEvents().some((e) => e.type === 'dash_cancel'));
  // normal control is back: steering now changes the velocity
  const vy0 = a.vy;
  for (let i = 0; i < 10; i++) {
    g.setInput(a.id, { dashHeld: true, mx: 0, my: 1 });
    g.step();
  }
  assert.ok(a.vy > vy0 + 1, 'free to steer again');
  run(g, 0.5);
  assert.equal(a.stats.dashes, 0, 'cancelled charge never launches');
  assert.ok(!g.drainEvents().some((e) => e.type === 'dash'));
});

test('releasing the button after a hit does not launch a cancelled charge, and holding does not restart it', () => {
  const { g, a, b } = setupDuel();
  a.x = 0;
  b.x = a.radius + b.radius + 0.05;
  b.vx = -12;
  holdDash(g, a);
  for (let i = 0; i < 30; i++) {
    keepHeld(g, a);
    g.step();
    assert.ok(!a.charging, 'still holding the button does not restart the dash');
  }
  g.setInput(a.id, { dashHeld: false });
  g.step();
  assert.equal(a.stats.dashes, 0);
});

test('a tapped dash that is hit during its 200ms delay bounces back (no steering) but still launches', () => {
  const { g, a, b } = setupDuel({ dashSpeed: 2 });
  a.x = 0;
  b.x = 6;
  g.setInput(a.id, { dash: true, mx: 1, my: 0, ax: 1, ay: 0 });
  g.step();
  g.step();
  assert.ok(a.charging && a.dashFrozen);
  // somebody slams into the charging player from the side
  b.x = a.x;
  b.y = -(a.radius + b.radius + 0.05);
  b.vx = 0;
  b.vy = 12;
  g.setInput(a.id, { mx: 1, my: 0, ax: 1, ay: 0 });
  g.step();
  assert.ok(a.vy > 0.5, `bounced back (${a.vy})`);
  assert.ok(a.charging, 'the tapped dash is NOT cancelled');
  assert.ok(!a.dashFrozen, 'but the freeze is gone');
  assert.ok(a.damage > 0);
  const vx0 = a.vx;
  const vy0 = a.vy;
  g.setInput(a.id, { mx: 1, my: 0 });
  g.step();
  assert.ok(a.vx <= vx0 + 1e-9, 'bounce is not steered (no rolling)');
  assert.ok(a.vy < vy0 && a.vy > 0, 'only drag slows it');
  g.setInput(a.id, { mx: 1, my: 0, ax: 1, ay: 0 });
  let launched = false;
  for (let i = 0; i < 12 && !launched; i++) {
    g.step();
    launched = g.drainEvents().some((e) => e.type === 'dash');
  }
  assert.ok(launched, 'the dash launches once the delay is over');
  assert.equal(a.stats.dashes, 1);
  assert.ok(a.boostT > 0);
});

test('a held charge that is released during its minimum delay turns into an uncancellable tap', () => {
  const { g, a, b } = setupDuel();
  a.x = 0;
  holdDash(g, a);
  g.setInput(a.id, { dashHeld: false, ax: 1, ay: 0 });
  g.step();
  b.x = a.x;
  b.y = -(a.radius + b.radius + 0.05);
  b.vx = 0;
  b.vy = 12;
  g.step();
  assert.ok(a.charging, 'released buttons cannot be cancelled by a hit');
  run(g, 0.2);
  assert.equal(a.stats.dashes, 1);
});

test('other things that shove a charging player also interrupt a held charge', () => {
  const { g, a } = setupDuel({ respawn: 'drop' });
  const b = g.balls[1];
  holdDash(g, a);
  assert.ok(a.charging);
  g._shockwave(Object.assign(b, { x: a.x + 1, y: a.y }));
  assert.ok(!a.charging, 'a landing shockwave cancels a held charge');
});

test('falling and respawning clear a pending dash charge', () => {
  const { g, a } = setupDuel();
  holdDash(g, a);
  a.x = 100;
  g.step();
  assert.equal(a.state, 'falling');
  assert.equal(a.charging, false);
  assert.equal(a.dashChargeT, 0);
  run(g, TUNE.fallTime + TUNE.respawnDelay + 1);
  assert.equal(a.state, 'alive');
  assert.equal(a.charging, false);
  assert.equal(a.dashChargeT, 0);
  assert.equal(a.boostT, 0);
});

test('a charging player cannot dodge, pick up the Baba Yaga or start a second dash', () => {
  const { g, a } = setupDuel();
  holdDash(g, a);
  g.setInput(a.id, { dashHeld: true, dodge: true, dash: true, ax: 1, ay: 0 });
  g.step();
  assert.equal(a.dodgeT, 0);
  assert.ok(a.charging);
  g.powerup = { x: a.x, y: a.y, t: 0 };
  g.step();
  assert.ok(!a.hasBY, 'frozen players do not grab the power-up');
  assert.ok(g.powerup);
});

test('match end clears charging so nobody stays frozen', () => {
  const { g, a } = setupDuel({ lives: 1 });
  holdDash(g, a);
  g.balls[1].x = 100;
  run(g, 3);
  assert.equal(g.phase, 'over');
  keepHeld(g, a);
  run(g, 0.1);
  assert.ok(!a.charging);
});

test('only the ball that rams deals damage; the rammer takes none', () => {
  for (const speed of [4, 8, 14]) {
    const { g, a, b } = setupDuel();
    a.x = -3;
    a.vx = speed;
    b.x = a.x + a.radius + b.radius + 0.05;
    b.vx = 0;
    g.step();
    assert.ok(b.damage > 0, `victim hurt at ${speed}`);
    assert.equal(a.damage, 0, `rammer unhurt at ${speed}`);
  }
});

test('the rammer takes no damage even when the victim is moving toward them', () => {
  const { g, a, b } = setupDuel();
  a.x = -3;
  a.vx = 12;
  b.x = a.x + a.radius + b.radius + 0.05;
  b.vx = -3;
  g.step();
  assert.ok(b.damage > 0);
  assert.equal(a.damage, 0);
});

test('a head-on clash of equal speeds hurts neither ball', () => {
  const { g, a, b } = setupDuel();
  a.x = -3;
  a.vx = 8;
  b.x = a.x + a.radius + b.radius + 0.05;
  b.vx = -8;
  g.step();
  assert.equal(a.damage, 0);
  assert.equal(b.damage, 0);
  assert.ok(a.vx < 8 && b.vx > -8, 'they still bounce');
});

test('damage never goes both ways across a long random brawl', () => {
  // Whichever ball was closing faster at each contact must be the only one damaged.
  const g = new Game({ settings: sanitizeSettings({ babaYaga: false, lives: 9 }), players: players(2, null), seed: 8, countdown: 0.01 });
  run(g, 1.6);
  const [a, b] = g.balls;
  const rng = new RNG(99);
  let contacts = 0;
  for (let n = 0; n < 400; n++) {
    for (const x of g.balls) {
      x.state = 'alive';
      x.z = 0;
      x.protect = 0;
      x.damage = 0;
      x.vx = x.vy = 0;
      x.dodgeT = x.boostT = 0;
      x.landGuard = 0;
    }
    a.x = -2;
    a.y = 0;
    b.x = a.x + a.radius + b.radius + 0.02;
    b.y = 0;
    a.vx = rng.range(-6, 14);
    b.vx = rng.range(-14, 6);
    const va = a.vx;
    const vb = b.vx;
    g.step();
    const ca = Math.max(0, va);
    const cb = Math.max(0, -vb);
    if (va - vb > 2.5) {
      contacts++;
      assert.ok(a.damage === 0 || b.damage === 0, `both damaged: a=${a.damage} b=${b.damage} (va ${va}, vb ${vb})`);
      if (ca - cb > TUNE.clashMargin) assert.equal(a.damage, 0);
      if (cb - ca > TUNE.clashMargin) assert.equal(b.damage, 0);
    }
  }
  assert.ok(contacts > 100);
});

test('a dash ram never damages the dashing player', () => {
  const { g, a, b } = setupDuel({ dashSpeed: 2 });
  a.x = -3.5;
  b.x = 2;
  b.vx = -2;
  holdDash(g, a);
  for (let i = 1; i < 60; i++) {
    keepHeld(g, a);
    g.step();
  }
  g.setInput(a.id, { dashHeld: false });
  run(g, 0.8);
  assert.ok(b.damage > 0);
  assert.equal(a.damage, 0);
});

test('Baba Yaga hits never hurt the shooter', () => {
  const { g, a, b } = setupDuel();
  a.hasBY = true;
  g.setInput(a.id, { act: true, ax: 1, ay: 0 });
  g.step();
  g.setInput(a.id, { act: false, ax: 1, ay: 0 });
  run(g, 1);
  assert.ok(b.stats.dmgTaken >= TUNE.byDamage - 1e-6);
  assert.equal(a.damage, 0);
});

test('match stats track damage given, damage taken and distance travelled', () => {
  const { g, a, b } = setupDuel();
  a.x = -3;
  a.vx = 12;
  b.x = a.x + a.radius + b.radius + 0.05;
  const start = { x: a.x, y: a.y };
  g.step();
  assert.ok(a.stats.dmgGiven > 0);
  assert.ok(Math.abs(a.stats.dmgGiven - b.stats.dmgTaken) < 1e-6, 'given matches what the victim took');
  assert.ok(Math.abs(b.stats.dmgTaken - b.stats.maxDamage) < 1e-6);
  assert.equal(a.stats.dmgTaken, 0);
  assert.equal(b.stats.dmgGiven, 0);
  run(g, 0.5);
  const r = g.results();
  const ra = r.players.find((p) => p.id === a.id);
  const rb = r.players.find((p) => p.id === b.id);
  assert.equal(ra.dmgGiven, Math.round(a.stats.dmgGiven));
  assert.equal(rb.dmgTaken, Math.round(b.stats.dmgTaken));
  assert.equal(ra.dmgTaken, 0);
  assert.ok(ra.dist >= 1 && ra.dist >= Math.round(Math.hypot(a.x - start.x, a.y - start.y)) - 1, `distance ${ra.dist}`);
  assert.equal(r.damage, true);
});

test('distance travelled counts real movement and ignores standing still', () => {
  const { g, a, b } = setupDuel();
  b.x = 9;
  b.y = 0;
  a.stats.dist = 0;
  run(g, 1);
  const idle = a.stats.dist;
  assert.ok(idle < 0.1, `idle ${idle}`);
  g.setInput(a.id, { mx: 0, my: 1 });
  run(g, 0.5);
  const moved = a.stats.dist - idle;
  assert.ok(moved > 1.5 && moved < 8, `moved ${moved}`);
});

test('damage stats are not recorded when damage % is off', () => {
  const { g, a, b } = setupDuel({ damage: false });
  a.x = -3;
  a.vx = 12;
  b.x = a.x + a.radius + b.radius + 0.05;
  g.step();
  assert.equal(a.stats.dmgGiven, 0);
  assert.equal(g.results().damage, false);
});

test('full bot matches produce plausible stats for everyone', () => {
  const g = new Game({ settings: sanitizeSettings({ lives: 2, pace: 'fast' }), players: players(4, 'hard'), seed: 21 });
  run(g, TUNE.hardTimeLimit + 30);
  const r = g.results();
  let given = 0;
  let taken = 0;
  for (const p of r.players) {
    assert.ok(p.dist > 0, `${p.name} travelled ${p.dist}`);
    given += p.dmgGiven;
    taken += p.dmgTaken;
  }
  assert.ok(r.players.reduce((s, p) => s + p.dist, 0) > 50);
  assert.ok(given > 0);
  assert.ok(Math.abs(given - taken) <= r.players.length * 1.5, `damage given (${given}) equals damage taken (${taken}) up to rounding`);
});

test('respawn momentum halts at the rim instead of throwing the player off', () => {
  const edge = (guard) => {
    const { g, a } = setupDuel();
    a.x = g.arena.outer - 3;
    a.y = 0;
    a.vx = 14;
    a.landGuard = guard;
    run(g, 1.2);
    return { a, g };
  };
  const safe = edge(TUNE.landGuard);
  assert.equal(safe.a.state, 'alive', 'stayed on the floor');
  assert.ok(safe.g.arena.supportAt(safe.a.x, safe.a.y));
  assert.ok(safe.a.x > safe.g.arena.outer - 1.2, 'halted right at the edge');
  const unguarded = edge(0);
  assert.notEqual(unguarded.a.state, 'alive', 'control: without the guard it falls');
});

test('a freshly respawned ball never falls off from its own landing momentum', () => {
  for (let seed = 1; seed < 40; seed++) {
    const g = new Game({ settings: sanitizeSettings({ lives: 3, arena: seed % 2 ? 'classic' : 'hole' }), players: players(2, null), seed, countdown: 0.01 });
    run(g, 1.6);
    const a = g.balls[0];
    a.x = 100;
    a.vx = a.vy = 0;
    g.step();
    run(g, TUNE.fallTime + TUNE.respawnDelay + 0.1);
    let landed = false;
    for (let i = 0; i < 60 * 3; i++) {
      g.step();
      if (a.state === 'alive') landed = true;
      if (landed) assert.notEqual(a.state, 'falling', `seed ${seed}: fell after landing`);
    }
    assert.ok(landed);
  }
});

test('contact bounce pushes touching balls apart and can be turned off', () => {
  const sep = (bounce) => {
    const { g, a, b } = setupDuel({ bounce });
    a.x = 0;
    b.x = a.radius + b.radius - 0.02;
    a.vx = 0.6;
    b.vx = 0;
    g.step();
    return b.vx - a.vx;
  };
  assert.equal(sanitizeSettings({}).bounce, 1);
  assert.equal(sanitizeSettings({ bounce: 99 }).bounce, 3);
  const off = sep(0);
  const on = sep(1);
  const strong = sep(2);
  assert.ok(off < TUNE.bounceSpeed * 0.5, 'without bounce a gentle push barely separates');
  assert.ok(on >= TUNE.bounceSpeed * 0.95, 'bounce enforces a minimum separation speed');
  assert.ok(strong > on, 'bounce is configurable');
});

function dropGame(settings = {}) {
  const g = new Game({ settings: sanitizeSettings({ lives: 3, respawn: 'drop', babaYaga: false, obstaclesOn: false, ...settings }), players: players(2, null), seed: 5, countdown: 0.01 });
  run(g, 1.6);
  const [a, b] = g.balls;
  for (const x of g.balls) {
    x.state = 'alive';
    x.z = 0;
    x.vx = x.vy = 0;
    x.protect = 0;
  }
  a.x = 100;
  g.step();
  assert.equal(a.state, 'falling');
  let i = 0;
  while (a.state !== 'entering' && i++ < 600) g.step();
  assert.equal(a.state, 'entering');
  g.drainEvents();
  return { g, a, b };
}

test('drop-in respawn falls from above for 1s while the player steers the landing spot', () => {
  assert.equal(sanitizeSettings({}).respawn, 'roll');
  assert.equal(sanitizeSettings({ respawn: 'x' }).respawn, 'roll');
  const { g, a } = dropGame();
  assert.ok(a.entry.drop);
  assert.ok(a.z > 10, 'starts high above the arena');
  assert.ok(g.flags(a) & FLAG.DROP);
  const x0 = a.x;
  const y0 = a.y;
  const towardCentre = Math.hypot(x0, y0) > 1 ? [-x0 / Math.hypot(x0, y0), -y0 / Math.hypot(x0, y0)] : [1, 0];
  g.setInput(a.id, { mx: towardCentre[0], my: towardCentre[1] });
  let steps = 0;
  let prevZ = a.z;
  while (a.state === 'entering') {
    g.step();
    steps++;
    assert.ok(a.z <= prevZ + 1e-9, 'falls monotonically');
    if (a.state === 'entering') assert.equal(a.vx, 0);
    prevZ = a.z;
  }
  assert.ok(Math.abs(steps * DT - TUNE.dropTime) < 2 * DT, `fall lasts ${TUNE.dropTime}s (${steps * DT})`);
  assert.equal(a.state, 'alive');
  assert.equal(a.z, 0);
  const moved = Math.hypot(a.x - x0, a.y - y0);
  assert.ok(moved > 1 && moved < a.speed * TUNE.dropSteer * TUNE.dropTime + 0.3, `steered a limited distance (${moved})`);
  assert.ok(g.arena.supportAt(a.x, a.y));
  assert.equal(g.flags(a) & FLAG.DROP, 0);
  assert.ok(g.drainEvents().some((e) => e.type === 'land'));
});

test('steering a drop never leaves the floor', () => {
  const { g, a } = dropGame();
  const d = Math.hypot(a.x, a.y) || 1;
  g.setInput(a.id, { mx: a.x / d, my: a.y / d });
  while (a.state === 'entering') {
    g.step();
    assert.ok(g.arena.edgeDist(a.x, a.y) > 0, 'landing spot stays on the platform');
  }
  assert.equal(a.state, 'alive');
});

test('a drop-in landing shockwave knocks nearby players back (configurable)', () => {
  const push = (dropShock) => {
    const { g, a, b } = dropGame({ dropShock });
    a.entry.tx = a.x = 0;
    a.entry.ty = a.y = 0;
    b.x = 2.2;
    b.y = 0;
    b.vx = b.vy = 0;
    while (a.state === 'entering') {
      b.x = 2.2;
      b.vx = b.vy = 0;
      g.step();
    }
    const evs = g.drainEvents();
    return { vx: b.vx, shock: evs.find((e) => e.type === 'shock'), b };
  };
  const off = push(0);
  assert.equal(off.vx, 0);
  assert.equal(off.shock, undefined);
  const on = push(1);
  assert.ok(on.vx > 2, `pushed outward (${on.vx})`);
  assert.ok(on.shock && on.shock.r > 0);
  assert.equal(on.b.lastHitBy, 'p0', 'shockwave gets KO credit');
  const strong = push(2);
  assert.ok(strong.vx > on.vx * 1.5);
});

test('roll-in respawn is still the default', () => {
  const { g, a } = setupDuel({ lives: 3 });
  a.x = 100;
  g.step();
  let i = 0;
  while (a.state !== 'entering' && i++ < 600) g.step();
  assert.ok(!a.entry.drop);
  assert.equal(g.flags(a) & FLAG.DROP, 0);
});

function byShotKoRate(size, shots = 120, wShoot = 3, wVic = 3) {
  const rng = new RNG(1234 + Math.round(size * 100));
  let ko = 0;
  for (let n = 0; n < shots; n++) {
    const g = new Game({
      settings: sanitizeSettings({ babaYaga: true, size, lives: 3 }),
      players: [
        { id: 'a', name: 'A', color: 'cyan', weight: wShoot },
        { id: 'b', name: 'B', color: 'cyan', weight: wVic },
      ],
      seed: n + 1,
      countdown: 0.01,
    });
    run(g, 1.6);
    const [a, b] = g.balls;
    for (const x of g.balls) {
      x.state = 'alive';
      x.z = 0;
      x.vx = x.vy = 0;
      x.protect = 0;
      x.landGuard = 0;
    }
    const spot = (ball) => {
      for (;;) {
        const ang = rng.next() * Math.PI * 2;
        const r = Math.sqrt(rng.next()) * (g.arena.outer - 1.2);
        const x = Math.cos(ang) * r;
        const y = Math.sin(ang) * r;
        if (g.arena.supportAt(x, y) && g.arena.edgeDist(x, y) > 1) {
          ball.x = x;
          ball.y = y;
          return;
        }
      }
    };
    spot(a);
    do spot(b);
    while (Math.hypot(a.x - b.x, a.y - b.y) < 3);
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const aim = { ax: (b.x - a.x) / d, ay: (b.y - a.y) / d };
    a.hasBY = true;
    g.setInput('a', { act: true, ...aim });
    g.step();
    g.setInput('a', { act: false, ...aim });
    let hit = false;
    for (let i = 0; i < 60 * 4; i++) {
      g.step();
      if (g.drainEvents().some((e) => e.type === 'byhit')) hit = true;
      if (b.state === 'falling' || b.state === 'dead' || b.lives < 3) break;
    }
    assert.ok(hit, 'every aimed shot lands on an idle target');
    if (b.state === 'falling' || b.state === 'dead' || b.lives < 3) ko++;
  }
  return ko / shots;
}

test('a Baba Yaga hit KOs an undamaged player most of the time on every arena size', () => {
  for (const size of [1, 1.5, 2, 3]) {
    const rate = byShotKoRate(size);
    assert.ok(rate >= 0.7, `size ${size}: ${(rate * 100).toFixed(0)}% KO at 0% damage`);
  }
});

test('Baba Yaga impact does not depend on arena size, so it is a reliable KO even on big arenas', () => {
  const shooter = { ...ballStats(3) };
  const victim = { ...ballStats(3) };
  const s = defaultSettings();
  assert.equal(byImpactSpeed({ ...s, size: 3 }, shooter, victim, 1), byImpactSpeed({ ...s, size: 1 }, shooter, victim, 1));
  assert.equal(TUNE.byImpact, 2.5);
  // even the worst matchup (lightest shooter vs. heaviest victim) on a big arena KOs most of the time
  assert.ok(byShotKoRate(3, 100, 0, 6) >= 0.65);
});

test('Baba Yaga knocks even a centred player off a 3x arena', () => {
  const g = new Game({ settings: sanitizeSettings({ babaYaga: true, size: 3 }), players: players(2, null), seed: 1, countdown: 0.01 });
  run(g, 1.6);
  const [a, b] = g.balls;
  for (const x of g.balls) {
    x.state = 'alive';
    x.z = 0;
    x.vx = x.vy = 0;
    x.protect = 0;
    x.landGuard = 0;
  }
  a.x = -10;
  a.y = 0;
  b.x = 0;
  b.y = 0;
  a.hasBY = true;
  g.setInput(a.id, { act: true, ax: 1, ay: 0 });
  g.step();
  g.setInput(a.id, { act: false, ax: 1, ay: 0 });
  run(g, 1);
  assert.ok(b.state !== 'alive' || b.lives < 3, 'a centred player on a 3x arena is knocked clean off');
});

test('bots charge dashes (harder bots more), release them and the dash events carry the power', () => {
  const stats = { easy: { dashes: 0, charged: 0 }, hard: { dashes: 0, charged: 0 } };
  for (const diff of ['easy', 'hard']) {
    for (let seed = 1; seed <= 6; seed++) {
      const g = new Game({ settings: sanitizeSettings({ lives: 3, babaYaga: false }), players: players(3, diff), seed, countdown: 0.5 });
      for (let i = 0; i < 60 * 80 && !g.finished; i++) {
        g.step();
        for (const e of g.drainEvents()) {
          if (e.type !== 'dash') continue;
          stats[diff].dashes++;
          assert.ok(e.p >= 1 && e.p <= defaultSettings().dashChargeMax + 1e-9, `power in range (${e.p})`);
          if (e.p > 1.05) stats[diff].charged++;
        }
      }
    }
  }
  assert.ok(stats.hard.dashes > 5, `hard bots dash (${stats.hard.dashes})`);
  assert.ok(stats.hard.charged > 0, 'hard bots use charged dashes');
  assert.equal(stats.easy.charged, 0, 'easy bots only tap');
});

test('a bot that is hit while charging recovers and does not stay frozen', () => {
  const g = new Game({ settings: sanitizeSettings({ lives: 3, babaYaga: false }), players: players(2, 'hard'), seed: 5, countdown: 0.5 });
  let frozen = 0;
  let worst = 0;
  for (let i = 0; i < 60 * 120 && !g.finished; i++) {
    g.step();
    for (const b of g.balls) {
      if (b.charging) {
        frozen += DT;
        worst = Math.max(worst, frozen);
      } else frozen = 0;
    }
  }
  assert.ok(worst < TUNE.dashOverhold + 2.5, `no bot stays charged for long (${worst.toFixed(2)}s)`);
});

test('bots see a charging dash as a threat lane along its live aim', () => {
  const { g, a, b } = setupDuel();
  const brain = new BotBrain('hard', 7);
  a.x = -8;
  a.y = 0;
  b.x = -1;
  b.y = 0;
  const before = brain._buildCtx(g, b).threats.length;
  holdDash(g, a, [0, 1]);
  const ctx = brain._buildCtx(g, b);
  assert.equal(ctx.threats.length, before + 1);
  const t = ctx.threats[ctx.threats.length - 1];
  assert.ok(Math.abs(t[0] - a.x) < 1e-9 && Math.abs(t[2]) < 1e-9 && Math.abs(t[3] - 1) < 1e-9, 'lane starts at the charger and follows its aim');
  assert.ok(t[5] > 0, 'it has a threat weight');
});
test('default dash and dodge cooldowns apply to bots and humans alike', () => {
  const { g, a } = setupDuel();
  g.setInput(a.id, { dodge: true, ax: 0, ay: 1 });
  g.step();
  assert.ok(Math.abs(a.dodgeCd - 1) < 1e-9, 'dodge cooldown is 1s');
  const d = setupDuel();
  d.g.setInput(d.a.id, { dash: true, ax: 1, ay: 0 });
  run(d.g, 0.4);
  assert.ok(Math.abs(d.a.dashCd - (1.75 * d.a.dashCdMult - 0.2)) < 0.05, 'dash cooldown scales from 1.75s and starts at launch');
});
test('snapshots stay compact with several players charging', () => {
  const g = new Game({ settings: sanitizeSettings({ arena: 'hex', size: 3, obstaclesOn: true, obstacleFreq: 2 }), players: players(6, null), seed: 2, countdown: 0.01 });
  run(g, 3);
  for (const b of g.balls) {
    b.state = 'alive';
    g.setInput(b.id, { dash: true, dashHeld: true, ax: 1, ay: 0 });
  }
  g.step();
  const snap = g.snapshot();
  assert.ok(snap.b.every((row) => row[9] & FLAG.CHARGE || row[6] !== 2));
  assert.ok(JSON.stringify(snap).length < 4000);
});
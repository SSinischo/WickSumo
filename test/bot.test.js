import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../public/shared/engine.js';
import { BotBrain } from '../public/shared/bot.js';
import { DT, TUNE, sanitizeSettings } from '../public/shared/config.js';

function setup(settings = {}) {
  const game = new Game({
    settings: sanitizeSettings({ byFreq: 0, obstacleFreq: 0, shrinkTime: 0, ...settings }),
    players: Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, weight: 3 })),
    seed: 17,
  });
  game.phase = 'play';
  const positions = [[-4, -2], [-4, 2], [0, 4], [5, -2]];
  game.balls.forEach((b, i) => {
    b.state = 'alive';
    [b.x, b.y] = positions[i];
    b.z = b.vx = b.vy = b.protect = 0;
    b.damage = i === 3 ? 0 : 55;
  });
  return { game, me: game.balls[0], idle: game.balls[3] };
}

test('disengagement attention scales smoothly with time and damage', () => {
  const { game, idle } = setup();
  const brain = new BotBrain('hard');
  assert.equal(brain._idlePressure(game, idle), 0);
  const pressure = [];
  for (const time of [2, 4, 8, 12, 24]) {
    idle.disengagedTime = time;
    pressure.push(brain._idlePressure(game, idle));
  }
  assert.ok(pressure.every((v, i) => v > 0 && v < 1 && (!i || v > pressure[i - 1])));
  const atZero = brain._idlePressure(game, idle);
  idle.damage = 15;
  const at15 = brain._idlePressure(game, idle);
  idle.damage = 15.01;
  const above15 = brain._idlePressure(game, idle);
  assert.ok(atZero > at15 && at15 > above15 && above15 > 0);
  assert.ok(at15 - above15 < 0.001, 'no abrupt cutoff at 15%');
  idle.damage = 0;
  for (const change of [
    () => { idle.protect = 1; },
    () => { idle.state = 'entering'; },
    () => { game.settings.damage = false; },
  ]) {
    idle.disengagedTime = 20;
    change();
    assert.equal(brain._idlePressure(game, idle), 0);
    game._thinkBots(DT);
    assert.equal(idle.disengagedTime, 0);
    idle.protect = 0;
    idle.state = 'alive';
    idle.damage = 0;
    game.settings.damage = true;
  }
});

test('damage gaps scale attention continuously and duels disable special pressure', () => {
  const { game, idle } = setup();
  const brain = new BotBrain('hard');
  idle.disengagedTime = 20;
  game.balls.forEach((b) => { b.damage = 0; });
  assert.equal(brain._idlePressure(game, idle), 0, 'no focus when everyone is untouched');
  const pressure = [];
  for (const gap of [1, 10, 24.99, 25, 25.01, 100]) {
    game.balls[0].damage = gap;
    pressure.push(brain._idlePressure(game, idle));
  }
  assert.ok(pressure.every((v, i) => v > 0 && (!i || v > pressure[i - 1])));
  assert.ok(pressure[4] - pressure[2] < 0.001, 'no abrupt cutoff at a 25-point gap');
  game.balls[1].state = 'dead';
  game.balls[2].state = 'out';
  assert.equal(brain._idlePressure(game, idle), 0, 'no special pressure in duels');
});

for (const difficulty of ['easy', 'medium', 'hard']) {
  test(`${difficulty} bots increasingly choose disengaged players across seeded decisions`, () => {
    const { game, me, idle } = setup();
    const counts = [];
    for (const time of [0, 8, 24]) {
      idle.disengagedTime = time;
      let chosen = 0;
      for (let seed = 1; seed <= 200; seed++) {
        const brain = new BotBrain(difficulty, seed);
        brain._buildCtx(game, me);
        if (brain.targetId === idle.id) chosen++;
      }
      counts.push(chosen);
    }
    assert.ok(counts[0] < counts[1] && counts[1] < counts[2], `increasing selection counts: ${counts}`);
    assert.ok(counts[2] >= 150, `idle player gets meaningful attention: ${counts[2]}/200`);
  });
}

test('a first hit does not erase pursuit and continued combat sustains interest', () => {
  const { game, me, idle } = setup();
  const brain = new BotBrain('hard', 7);
  idle.disengagedTime = 24;
  brain._buildCtx(game, me);
  assert.equal(brain.targetId, idle.id);
  const initial = brain.targetFocus;
  idle.disengagedTime = 0;
  idle.damage = 20;
  idle.x = me.x + me.radius + idle.radius - 0.1;
  idle.y = me.y;
  me.vx = 5;
  game._collide(me, idle);
  for (let i = 1; i <= 8 * 60; i++) {
    game.time += DT;
    me.touch[idle.id] = game.time;
    brain._buildCtx(game, me);
    assert.equal(brain.targetId, idle.id, 'stays in the ongoing fight');
    assert.ok(brain.targetFocus >= initial * 0.9);
  }
  game.time += TUNE.botFocusTime * 10;
  const ctx = brain._buildCtx(game, me);
  assert.ok(ctx.pressure < 0.001, 'old pursuit eventually fades without renewed combat');
});

test('nearby 200% rim opponents overwhelmingly beat a distant untouched target', () => {
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const { game, me, idle } = setup();
    const victim = game.balls[1];
    me.x = 7;
    me.y = 0;
    victim.x = game.arena.outer - 0.8;
    victim.y = 0;
    victim.damage = 200;
    idle.x = -5;
    idle.y = 0;
    idle.disengagedTime = 60;
    let finished = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const brain = new BotBrain(difficulty, seed);
      brain.targetId = idle.id;
      brain.targetFocus = 1;
      brain._buildCtx(game, me);
      if (brain.targetId === victim.id) finished++;
    }
    assert.ok(finished >= 198, `${difficulty} retains finishing opportunities: ${finished}/200`);
  }
});

test('damage-free clashes, Baba Yaga and shockwaves reset both combat timers', () => {
  for (const kind of ['clash', 'by', 'shock']) {
    const { game, me, idle } = setup();
    me.disengagedTime = idle.disengagedTime = 20;
    me.x = 0;
    me.y = idle.y = 0;
    idle.x = me.radius + idle.radius - 0.1;
    me.damage = idle.damage = 0;
    if (kind === 'clash') {
      me.vx = 4;
      idle.vx = -4;
      game._collide(me, idle);
      assert.equal(me.damage + idle.damage, 0);
    } else if (kind === 'by') {
      me.vx = 20;
      game._byImpact(me, idle);
    } else game._shockwave(me);
    assert.equal(me.disengagedTime, 0, kind);
    assert.equal(idle.disengagedTime, 0, kind);
  }
});

test('respawning clears accumulated disengagement', () => {
  const { game, idle } = setup();
  idle.disengagedTime = 20;
  game._respawn(idle);
  assert.equal(idle.disengagedTime, 0);
});

test('bots close in and engage an idle low-damage human in a live simulation', () => {
  const { game, idle } = setup();
  for (const b of game.balls.slice(0, 3)) {
    b.bot = 'hard';
    game.brains.set(b.id, new BotBrain('hard', 17 + b.slot));
  }
  let engaged = false;
  for (let i = 0; i < 20 / DT && game.phase === 'play'; i++) {
    game.step(DT);
    if (Object.keys(idle.touch).length || idle.stats.dmgTaken > 0) {
      engaged = true;
      break;
    }
  }
  assert.ok(engaged, 'idle human receives physical pressure, not just a target-score bonus');
});

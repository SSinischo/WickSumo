import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, Renderer } from '../public/js/renderer.js';

test('Baba Yaga beacon follows the projected vertical axis away from screen centre', () => {
  const cam = new Camera();
  cam.setViewport(1280, 720);
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { cam, time: 0, _bulletBody() {} });
  const points = [];
  const gradient = { addColorStop() {} };
  const ctx = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    beginPath() {},
    moveTo: (x, y) => points.push([x, y]),
    lineTo: (x, y) => points.push([x, y]),
    closePath() {},
    fill() {},
    arc() {},
    save() {},
    translate() {},
    rotate() {},
    restore() {},
  };
  const pu = { x: 6, y: 3, t: 0 };
  const base = cam.p(pu.x, pu.y, 0);
  const top = cam.p(pu.x, pu.y, 8);
  assert.notEqual(base[0], top[0], 'perspective moves the top horizontally');
  renderer._drawPowerup(ctx, pu, {});
  assert.equal(points.length, 4);
  assert.ok(Math.abs((points[0][0] + points[3][0]) / 2 - base[0]) < 1e-9);
  assert.ok(Math.abs((points[1][0] + points[2][0]) / 2 - top[0]) < 1e-9);
  assert.equal(points[0][1], base[1]);
  assert.equal(points[1][1], top[1]);
  assert.ok(Math.abs(points[2][0] - points[1][0] - 0.6 * top[2]) < 1e-9);
});

test('dash predictor is longer and sharper without indicating charge distance', () => {
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { cam: { project: (x, y) => [x, y] }, dpr: 1 });
  const draw = (level) => {
    const points = [];
    const ctx = {
      beginPath() {},
      moveTo: (x, y) => points.push([x, y]),
      lineTo: (x, y) => points.push([x, y]),
      stroke() {},
    };
    renderer._chargeLane(ctx, { x: 0, y: 0, radius: 1, chargeAngle: 0, chargeLevel: level });
    return { points, ctx };
  };
  const start = draw(0);
  const full = draw(1);
  assert.deepEqual(start.points, full.points, 'geometry stays fixed throughout charging');
  assert.equal(start.points[1][0], 2.85);
  assert.ok(start.points[1][0] > 2.5, 'tip is further ahead than before');
  const length = start.points[1][0] - start.points[0][0];
  assert.ok(length / start.points[0][1] > 0.95, 'arms form a more acute point');
  assert.equal(start.ctx.lineJoin, 'miter');
  assert.notEqual(start.ctx.strokeStyle, full.ctx.strokeStyle, 'charge still controls visibility');
});

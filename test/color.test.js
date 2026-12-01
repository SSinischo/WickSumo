import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLORS, colorHex, sanitizeColor } from '../public/shared/config.js';

test('preset colors and their hex values normalize to the existing preset IDs', () => {
  for (const preset of COLORS) {
    assert.equal(sanitizeColor(preset.id), preset.id);
    assert.equal(sanitizeColor(preset.hex.toUpperCase()), preset.id);
    assert.equal(colorHex(preset.id), preset.hex);
    assert.equal(colorHex(preset.hex.toUpperCase()), preset.hex);
  }
});

test('custom colors accept any six-digit RGB value and reject unsafe or malformed values', () => {
  for (const [input, expected] of [
    ['#000000', '#000000'],
    ['#FFFFFF', '#ffffff'],
    ['#12AbEF', '#12abef'],
  ]) {
    assert.equal(sanitizeColor(input), expected);
    assert.equal(colorHex(input), expected);
  }
  for (const invalid of [null, undefined, 123, {}, '', 'red', '#123', '#12345678', '#123456\n', '#123456; color:red', '<img>']) {
    assert.equal(sanitizeColor(invalid), null);
    assert.equal(colorHex(invalid), '#ffffff');
  }
});

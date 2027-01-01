import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTerrariumHeight, decodeTerrariumImageData } from '../src/explore/terrarium.js';

test('Terrarium decode maps known RGB values to height', () => {
  assert.equal(decodeTerrariumHeight(128, 0, 0), 0);
  assert.equal(decodeTerrariumHeight(128, 1, 0), 1);
  assert.equal(decodeTerrariumHeight(127, 255, 0), -1);
  assert.equal(decodeTerrariumHeight(128, 0, 128), 0.5);
  assert.equal(decodeTerrariumHeight(134, 56, 78), 134 * 256 + 56 + 78 / 256 - 32768);
});

test('Terrarium decode reads packed image bytes', () => {
  const data = Uint8ClampedArray.from([128, 0, 0, 255, 128, 10, 64, 255]);
  const heights = decodeTerrariumImageData(data, 2, 1);
  assert.equal(heights[0], 0);
  assert.equal(heights[1], 10 + 64 / 256);
});

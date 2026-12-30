import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeSsd, mergeBoxes } from './boxes.ts';

test('merge keeps the whole face over a tile-cut half, and separate faces', () => {
  const whole = { x: 0, y: 0, width: 100, height: 100 };
  const half = { x: 0, y: 0, width: 50, height: 100 };
  const other = { x: 200, y: 0, width: 40, height: 40 };
  assert.deepEqual(mergeBoxes([half, other, whole]), [whole, other]);
});

test('decode scales by the long edge, clips, offsets and filters', () => {
  const coords = [
    0.1, 0.2, 0.3, 0.4, // normal
    0.4, 0.9, 0.9, 1.2, // clipped right and bottom
    0.6, 0.1, 0.9, 0.2, // entirely in the padding below the image
    0, 0, 1, 1, // low score
  ];
  assert.deepEqual(decodeSsd(coords, [0.9, 0.9, 0.9, 0.1], 200, 100, 0.15, 10, 5), [
    { x: 50, y: 25, width: 40, height: 40 },
    { x: 190, y: 85, width: 20, height: 20 },
  ]);
});

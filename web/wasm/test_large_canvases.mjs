// The advertised tablet canvases must work in the actual renderer, not only in the TypeScript validator.
import assert from 'node:assert/strict';
import createFirmware from './firmware.mjs';

const canvases = [
  [1024, 768, 4, 6, 'iPad mini 1 landscape'],
  [768, 1024, 3, 8, 'iPad mini 1 portrait'],
  [2048, 1536, 6, 7, 'iPad 9.7 landscape'],
  [2224, 1668, 6, 8, 'iPad 10.5 landscape'],
  [2360, 1640, 7, 8, 'iPad 10.9 landscape'],
  [2266, 1488, 5, 5, 'iPad mini 6 landscape'],
  [2388, 1668, 7, 8, 'iPad Pro 11 landscape'],
  [2420, 1668, 7, 8, 'iPad Pro 11 M4 landscape'],
  [2732, 2048, 8, 8, 'iPad Pro 12.9 landscape'],
  [2048, 2732, 6, 8, 'iPad Pro 12.9 portrait'],
  [2752, 2064, 8, 8, 'iPad Pro 13 landscape'],
  [2064, 2752, 6, 8, 'iPad Pro 13 portrait'],
];
for (const [width, height, columns, rows, name] of canvases) {
  const module = await createFirmware({ board: 'wavesharep4' });
  assert.equal(module._preview_init(width, height, 255, columns, rows), 1, name);
  module._preview_render();
  assert.notEqual(module._preview_frame(), 0, name);
  console.log('PASS', name, width + 'x' + height, 'heap', module.HEAPU8.length);
}

const tooLarge = await createFirmware({ board: 'wavesharep4' });
assert.equal(tooLarge._preview_init(3072, 3072, 255, 8, 8), 0, 'canvas over 6 Mi pixels is refused');
console.log('PASS over-cap canvas refused');

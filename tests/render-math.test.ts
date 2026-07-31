import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CURVE, buildCurveLut, curveAt } from '../src/data/curve.ts';
import { buildLutData } from '../src/data/gradients.ts';
import { depositAlpha } from '../src/data/deposition.ts';

test('aura LUT is transparent at both reaches and opaque in the colour band', () => {
  const lut = buildLutData(['#3186FF', '#FEC700', '#FC413D']);
  assert.equal(lut[3], 0);
  assert.equal(lut[lut.length - 1], 0);
  const alphas = Array.from({ length: lut.length / 4 }, (_, i) => lut[i * 4 + 3]);
  assert.ok(Math.max(...alphas) >= 250);
});

test('default influence curve stays bounded and increasing', () => {
  let previous = -1;
  for (let i = 0; i <= 100; i++) {
    const value = curveAt(DEFAULT_CURVE, i / 100);
    assert.ok(value >= 0 && value <= 1);
    assert.ok(value >= previous);
    previous = value;
  }
  assert.equal(buildCurveLut(DEFAULT_CURVE).length, 256 * 4);
});

test('time-based deposition is gradual and asymptotic', () => {
  assert.equal(depositAlpha(0), 0);
  assert.ok(depositAlpha(0.01) < depositAlpha(0.1));
  assert.ok(depositAlpha(0.1) < depositAlpha(1));
  assert.ok(depositAlpha(10) < 1);
});

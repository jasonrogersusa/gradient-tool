import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CURVE, buildCurveLut, curveAt } from '../src/data/curve.ts';
import { buildLutData } from '../src/data/gradients.ts';
import { depositAlpha } from '../src/data/deposition.ts';

test('LUT starts at the opaque near-black core and fades out only at the far reach', () => {
  const lut = buildLutData(['#3186FF', '#FEC700', '#FC413D']);
  const n = lut.length / 4;
  const at = (i: number) => [lut[i * 4], lut[i * 4 + 1], lut[i * 4 + 2], lut[i * 4 + 3]];

  // t=0 is the fill inside the contour, not empty space: near-black and fully
  // opaque. Asserting transparency here would describe the pre-SDF renderer.
  const [r0, g0, b0, a0] = at(0);
  assert.equal(a0, 255);
  assert.ok(Math.max(r0, g0, b0) < 80, `core should be near-black, got ${[r0, g0, b0]}`);

  // Exactly one fade, and it does not start until the last stop (0.92).
  assert.equal(at(n - 1)[3], 0);
  const alphas = Array.from({ length: n }, (_, i) => lut[i * 4 + 3]);
  const firstDrop = alphas.findIndex((a) => a < 255);
  assert.ok(
    firstDrop / n > 0.9,
    `ramp should stay opaque until the last stop, fade began at ${(firstDrop / n).toFixed(3)}`,
  );
  // Monotonic from there -- no dip-and-recover anywhere in the tail.
  for (let i = firstDrop + 1; i < n; i++) {
    assert.ok(alphas[i] <= alphas[i - 1], `alpha rose again at sample ${i}`);
  }
});

test('LUT holds its last colour while the alpha fades', () => {
  // Fading toward black instead of holding the hue is what turns the outer
  // bleed muddy -- see REBUILD.md 2.3.
  const lut = buildLutData(['#3186FF', '#FEC700', '#FC413D']);
  const n = lut.length / 4;
  const rgb = (i: number) => [lut[i * 4], lut[i * 4 + 1], lut[i * 4 + 2]];
  const [r1, g1, b1] = rgb(n - 1);
  const [r2, g2, b2] = rgb(n - 2);
  assert.ok(
    Math.abs(r1 - r2) < 20 && Math.abs(g1 - g2) < 20 && Math.abs(b1 - b2) < 20,
    `colour should hold across the fade, got ${[r2, g2, b2]} -> ${[r1, g1, b1]}`,
  );
  assert.ok(Math.max(r1, g1, b1) > 200, 'the held colour must stay saturated');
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

export type Point = { x: number; y: number };

/**
 * Falloff profile as a set of knobs rather than a two-handle ease, so the
 * influence can rise, dip and rise again across a region. Interpolation is
 * monotone cubic (Fritsch-Carlson): it passes through every knob and handles
 * non-monotonic shapes, but never overshoots the way Catmull-Rom would, so a
 * curve you draw inside the box stays inside it.
 */
export type Curve = { points: Point[] };

export const MAX_KNOBS = 10;
export const CURVE_LUT_SIZE = 256;

export const DEFAULT_CURVE: Curve = {
  points: [
    { x: 0, y: 0 },
    { x: 0.32, y: 0.06 },
    { x: 0.68, y: 0.9 },
    { x: 1, y: 1 },
  ],
};

function tangents(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  if (n === 2) {
    const s = (ys[1] - ys[0]) / (xs[1] - xs[0]);
    return [s, s];
  }
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));

  const m = new Array<number>(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0; // local extremum: flatten so the curve cannot overshoot
    } else {
      const h0 = xs[i] - xs[i - 1];
      const h1 = xs[i + 1] - xs[i];
      const w1 = 2 * h1 + h0;
      const w2 = h1 + 2 * h0;
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  return m;
}

export function curveAt(c: Curve, t: number): number {
  const pts = c.points;
  if (pts.length === 0) return t;
  if (pts.length === 1) return pts[0].y;

  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  if (t <= xs[0]) return ys[0];
  if (t >= xs[xs.length - 1]) return ys[ys.length - 1];

  let i = 0;
  while (i < xs.length - 2 && t > xs[i + 1]) i++;

  const m = tangents(xs, ys);
  const h = xs[i + 1] - xs[i];
  const s = (t - xs[i]) / h;
  const s2 = s * s;
  const s3 = s2 * s;

  // Hermite basis
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;

  return h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1];
}

/** Sampled polyline — exact for any interpolation, unlike faking bezier controls. */
export function curvePath(c: Curve, size: number, samples = 120): string {
  const cmds: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const y = Math.min(1, Math.max(0, curveAt(c, t)));
    cmds.push(`${i === 0 ? 'M' : 'L'} ${(t * size).toFixed(2)} ${((1 - y) * size).toFixed(2)}`);
  }
  return cmds.join(' ');
}

export function buildCurveLut(c: Curve, size = CURVE_LUT_SIZE): Uint8Array {
  const out = new Uint8Array(size * 4);
  for (let i = 0; i < size; i++) {
    const y = Math.min(1, Math.max(0, curveAt(c, i / (size - 1))));
    const v = Math.round(y * 255);
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/**
 * One curve per row, so every region carries its own falloff. Sampled at exact
 * row centres in the shader, which returns the row verbatim under linear
 * filtering rather than bleeding neighbouring regions together.
 */
export function buildCurveAtlas(curves: Curve[], rows: number): Uint8Array {
  const out = new Uint8Array(CURVE_LUT_SIZE * rows * 4);
  for (let r = 0; r < rows; r++) {
    out.set(buildCurveLut(curves[r] ?? DEFAULT_CURVE), r * CURVE_LUT_SIZE * 4);
  }
  return out;
}

// ---- editing ---------------------------------------------------------------

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function addKnob(c: Curve, x: number, y: number): { curve: Curve; index: number } {
  if (c.points.length >= MAX_KNOBS) return { curve: c, index: -1 };
  const p = { x: clamp01(x), y: clamp01(y) };
  const points = [...c.points, p].sort((a, b) => a.x - b.x);
  return { curve: { points }, index: points.indexOf(p) };
}

export function removeKnob(c: Curve, index: number): Curve {
  // The endpoints anchor the domain; removing them would leave it undefined.
  if (index <= 0 || index >= c.points.length - 1) return c;
  return { points: c.points.filter((_, i) => i !== index) };
}

/**
 * Endpoints keep their x pinned at 0 and 1; only their height is editable.
 * Interior knobs are penned between their neighbours so the array never needs
 * re-sorting mid-drag, which would make the knob you are holding change index.
 */
export function moveKnob(c: Curve, index: number, x: number, y: number): Curve {
  const last = c.points.length - 1;
  const GAP = 0.01;
  let nx: number;
  if (index === 0) nx = 0;
  else if (index === last) nx = 1;
  else {
    nx = Math.min(c.points[index + 1].x - GAP, Math.max(c.points[index - 1].x + GAP, x));
  }
  return {
    points: c.points.map((p, i) => (i === index ? { x: nx, y: clamp01(y) } : p)),
  };
}

// Brand scale from Refs/gradients.png
export const BRAND = {
  red: '#FC413D',
  yellow: '#FEC700',
  green: '#00AF57',
  blue: '#3186FF',
  purple: '#4B31E3',
  pink: '#FFACC2',
} as const;

/** A ramp is an ordered list of aura colours read INSIDE -> OUT. */
export type Ramp = { id: string; name: string; colors: string[] };

export const RAMPS: Ramp[] = [
  // Measured directly off the reference files.
  { id: 'ref-speed', name: 'Speed', colors: [BRAND.blue, BRAND.yellow, BRAND.red] },
  { id: 'ref-96', name: '96%', colors: [BRAND.purple, BRAND.red, BRAND.yellow] },
  // The 7 documented pairs.
  { id: 'red-yellow', name: 'Red-Yellow', colors: [BRAND.red, BRAND.yellow] },
  { id: 'yellow-green', name: 'Yellow-Green', colors: [BRAND.yellow, BRAND.green] },
  { id: 'green-blue', name: 'Green-Blue', colors: [BRAND.green, BRAND.blue] },
  { id: 'blue-purple', name: 'Blue-Purple', colors: [BRAND.blue, BRAND.purple] },
  { id: 'red-pink', name: 'Red-Pink', colors: [BRAND.red, BRAND.pink] },
  { id: 'red-purple', name: 'Red-Purple', colors: [BRAND.red, BRAND.purple] },
  { id: 'pink-purple', name: 'Pink-Purple', colors: [BRAND.pink, BRAND.purple] },
];

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/**
 * The base artwork is deliberately not part of this LUT. The aura fades in
 * inside the contour, crosses a dark optical seam at the edge, then moves
 * through the warm colours before fading into the canvas.
 */
const INNER_PEAK = 0.34;
const EDGE = 0.50;
const OUTER_FIRST = 0.62;
const OUTER_LAST = 0.86;
const LUT_SIZE = 512;

export function buildLutData(colors: string[]): Uint8Array {
  const rgb = colors.map(hexToRgb);
  const seam: [number, number, number] = [5, 8, 14];
  // Transparent inside -> cool inner bloom -> dark contour -> warm fringe -> clear.
  const stops: { t: number; c: [number, number, number]; a: number }[] = [
    { t: 0, c: rgb[0], a: 0 },
    { t: INNER_PEAK, c: rgb[0], a: 0.96 },
    { t: EDGE, c: seam, a: 0.92 },
  ];
  const outer = rgb.length > 1 ? rgb.slice(1) : rgb;
  for (let i = 0; i < outer.length; i++) {
    const t = outer.length === 1
      ? OUTER_FIRST
      : OUTER_FIRST + (OUTER_LAST - OUTER_FIRST) * (i / (outer.length - 1));
    stops.push({ t, c: outer[i], a: 1 });
  }
  stops.push({ t: 1, c: outer[outer.length - 1], a: 0 });

  const out = new Uint8Array(LUT_SIZE * 4);
  let si = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / (LUT_SIZE - 1);
    while (si < stops.length - 2 && t > stops[si + 1].t) si++;
    const a = stops[si];
    const b = stops[si + 1];
    const span = b.t - a.t;
    const f = span <= 0 ? 0 : Math.min(1, Math.max(0, (t - a.t) / span));
    out[i * 4 + 0] = Math.round(a.c[0] + (b.c[0] - a.c[0]) * f);
    out[i * 4 + 1] = Math.round(a.c[1] + (b.c[1] - a.c[1]) * f);
    out[i * 4 + 2] = Math.round(a.c[2] + (b.c[2] - a.c[2]) * f);
    out[i * 4 + 3] = Math.round(255 * (a.a + (b.a - a.a) * f));
  }
  return out;
}

/** CSS preview, shown outermost -> innermost like the rendered aura. */
export function rampCss(colors: string[]): string {
  return `linear-gradient(90deg, transparent, ${[...colors].reverse().join(', ')}, transparent)`;
}

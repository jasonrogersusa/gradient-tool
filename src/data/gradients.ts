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
 * Measured from the references (REBUILD.md §2.1–2.2). The ramp is indexed by
 * signed distance to the contour, so t=0 is deep inside the shape and t=1 is
 * clear of it. The near-black fill is NOT a separate layer — it is LUT(0),
 * which is why a cross-section through a stroke reads as a palindrome.
 *
 * The warm stops are compressed into the outer ~15%; that asymmetry is the
 * falloff character and must not be "evened out".
 */
export const CORE_MIX = 0.18; // colours[0] * this = the near-black fill
const FIRST_STOP = 0.52; // where colours[0] reaches full strength
const LAST_STOP = 0.92; // where the outermost colour sits
const LUT_SIZE = 512;

export function buildLutData(colors: string[]): Uint8Array {
  const rgb = colors.map(hexToRgb);
  const core: [number, number, number] = [
    rgb[0][0] * CORE_MIX,
    rgb[0][1] * CORE_MIX,
    rgb[0][2] * CORE_MIX,
  ];

  const stops: { t: number; c: [number, number, number]; a: number }[] = [
    { t: 0, c: core, a: 1 },
  ];
  const n = rgb.length;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? FIRST_STOP : FIRST_STOP + (LAST_STOP - FIRST_STOP) * (i / (n - 1));
    stops.push({ t, c: rgb[i], a: 1 });
  }
  // Fade out holding the final colour so linear interpolation cannot fringe.
  stops.push({ t: 1, c: rgb[n - 1], a: 0 });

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

/** CSS preview of a ramp, outermost colour first (how it reads on canvas). */
export function rampCss(colors: string[]): string {
  const rgb = hexToRgb(colors[0]);
  const core = `rgb(${rgb.map((v) => Math.round(v * CORE_MIX)).join(',')})`;
  return `linear-gradient(90deg, ${[...colors].reverse().join(', ')}, ${core})`;
}

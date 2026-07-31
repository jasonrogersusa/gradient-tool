/**
 * Text -> alpha silhouette.
 *
 * Canvas 2D cannot reach a variable font's axes: the font shorthand rejects
 * percentage font-stretch, ctx.fontStretch only takes the nine CSS keywords,
 * and `oblique <deg>` is dropped. So text is laid out as SVG, where
 * font-variation-settings reaches every axis continuously, and rasterised
 * through an Image. The font is embedded as a data URI because an SVG loaded
 * into an Image cannot fetch external resources.
 *
 * opsz and GRAD are pinned in the subset -- see PLAN.md section 5b.
 */

export const EM = 100; // SVG user units per em

export type TextParams = {
  text: string;
  wght: number; // 1..1000
  wdth: number; // 25..151
  slnt: number; // -10..0
  rond: number; // 0..100
  tracking: number; // em
  lineHeight: number; // multiplier
  align: 'left' | 'center' | 'right';
  padding: number; // fraction of the frame
};

type Box = { x: number; y: number; w: number; h: number };

let fontDataUri = '';
let fontReady: Promise<void> | null = null;

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x2000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

export function loadFont(): Promise<void> {
  if (!fontReady) {
    fontReady = (async () => {
      // Must go through BASE_URL: a hardcoded '/fonts/...' resolves against the
      // domain root, which 404s wherever the app is served from a subpath (e.g.
      // GitHub Pages at /<repo>/). Vite rewrites asset URLs in HTML and CSS but
      // cannot see a path built inside a fetch() call.
      const res = await fetch(`${import.meta.env.BASE_URL}fonts/GSF-display.woff2`);
      if (!res.ok) throw new Error(`font fetch failed: ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      fontDataUri = `data:font/woff2;base64,${toBase64(bytes)}`;
      // Also register for DOM use, so getBBox() below can measure.
      const face = new FontFace('GSF', bytes.buffer as ArrayBuffer);
      document.fonts.add(await face.load());
    })();
  }
  return fontReady;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function textStyle(p: TextParams): string {
  return (
    `font-family:GSF;font-size:${EM}px;fill:#fff;white-space:pre;` +
    `letter-spacing:${p.tracking}em;` +
    `font-variation-settings:'wght' ${p.wght},'wdth' ${p.wdth},` +
    `'slnt' ${p.slnt},'ROND' ${p.rond};`
  );
}

function lineMarkup(p: TextParams): string {
  const lines = p.text.split('\n');
  const anchor = p.align === 'left' ? 'start' : p.align === 'right' ? 'end' : 'middle';
  return lines
    .map(
      (l, i) =>
        `<text x="0" y="${i * EM * p.lineHeight}" text-anchor="${anchor}" ` +
        `style="${textStyle(p)}">${esc(l)}</text>`,
    )
    .join('');
}

// ---- measuring -------------------------------------------------------------

let measureSvg: SVGSVGElement | null = null;

function ensureMeasureSvg(): SVGSVGElement {
  if (!measureSvg) {
    measureSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    measureSvg.setAttribute('width', '10');
    measureSvg.setAttribute('height', '10');
    measureSvg.style.cssText =
      'position:absolute;left:-10000px;top:0;visibility:hidden;overflow:visible;';
    document.body.appendChild(measureSvg);
  }
  return measureSvg;
}

/** Font-metric bounds. Generous, and guaranteed to contain the ink. */
function metricBox(p: TextParams): Box | null {
  const svg = ensureMeasureSvg();
  svg.innerHTML = lineMarkup(p);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  svg.querySelectorAll('text').forEach((t) => {
    const b = (t as SVGGraphicsElement).getBBox();
    if (b.width <= 0 && b.height <= 0) return;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
  });
  svg.innerHTML = '';
  if (!isFinite(x0)) return null;
  // Pad so a glyph that overshoots its metrics cannot be clipped in the probe.
  const mx = (x1 - x0) * 0.1 + EM * 0.2;
  const my = (y1 - y0) * 0.1 + EM * 0.2;
  return { x: x0 - mx, y: y0 - my, w: x1 - x0 + 2 * mx, h: y1 - y0 + 2 * my };
}

function svgDoc(width: number, height: number, inner: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">` +
    `<defs><style>@font-face{font-family:GSF;src:url(${fontDataUri}) format('woff2');}</style></defs>` +
    inner +
    `</svg>`
  );
}

function rasterize(
  svg: string,
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
): Promise<CanvasRenderingContext2D> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(ctx);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('SVG rasterisation failed'));
    };
    img.src = url;
  });
}

function inkBox(ctx: CanvasRenderingContext2D, w: number, h: number): Box | null {
  const data = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const PROBE_LONG_EDGE = 900;

/**
 * True ink bounds in user units. The probe is rendered inside the metric box,
 * so it spends its whole pixel budget on the text and the result is tight.
 */
async function trueInkBox(p: TextParams): Promise<Box | null> {
  const mb = metricBox(p);
  if (!mb) return null;

  const scale = PROBE_LONG_EDGE / Math.max(mb.w, mb.h);
  const pw = Math.max(1, Math.round(mb.w * scale));
  const ph = Math.max(1, Math.round(mb.h * scale));

  const probeCanvas = document.createElement('canvas');
  const inner =
    `<svg x="0" y="0" width="${pw}" height="${ph}" ` +
    `viewBox="${mb.x} ${mb.y} ${mb.w} ${mb.h}" preserveAspectRatio="none">` +
    lineMarkup(p) +
    `</svg>`;
  const ctx = await rasterize(svgDoc(pw, ph, inner), probeCanvas, pw, ph);

  const ink = inkBox(ctx, pw, ph);
  if (!ink) return null;
  return {
    x: mb.x + (ink.x / pw) * mb.w,
    y: mb.y + (ink.y / ph) * mb.h,
    w: (ink.w / pw) * mb.w,
    h: (ink.h / ph) * mb.h,
  };
}

/** Cache the ink box across effect-parameter changes; only type changes matter. */
let inkCache: { key: string; box: Box | null } | null = null;

export function typeKey(p: TextParams): string {
  return [p.text, p.wght, p.wdth, p.slnt, p.rond, p.tracking, p.lineHeight, p.align].join('|');
}

/**
 * Renders the silhouette at w x h, auto-fitted to the frame. Returns its own
 * canvas rather than writing to a shared one: draws are async, so two in
 * flight at once would otherwise scribble over each other's pixels and could
 * upload the wrong silhouette.
 *
 * Only the alpha channel is consumed downstream.
 */
export async function renderText(
  p: TextParams,
  w: number,
  h: number,
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  const key = typeKey(p);
  if (!inkCache || inkCache.key !== key) {
    inkCache = { key, box: await trueInkBox(p) };
  }
  const box = inkCache.box;

  if (!box) {
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.clearRect(0, 0, w, h);
    return canvas;
  }

  const px = w * p.padding;
  const py = h * p.padding;
  const aw = Math.max(1, w - 2 * px);
  const ah = Math.max(1, h - 2 * py);
  const par =
    p.align === 'left' ? 'xMinYMid meet'
    : p.align === 'right' ? 'xMaxYMid meet'
    : 'xMidYMid meet';

  const inner =
    `<svg x="${px}" y="${py}" width="${aw}" height="${ah}" ` +
    `viewBox="${box.x} ${box.y} ${box.w} ${box.h}" preserveAspectRatio="${par}">` +
    lineMarkup(p) +
    `</svg>`;

  await rasterize(svgDoc(w, h, inner), canvas, w, h);
  return canvas;
}

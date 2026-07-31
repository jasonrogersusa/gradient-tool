import { MASK_TILE, MAX_REGIONS } from '../gl/engine';
import { depositAlpha } from './deposition';

/**
 * Sprayed regions. A spray paints into a per-region mask; the mask is blurred
 * when composited into the atlas, and that blurred field IS the raw falloff
 * the region's curve then reshapes. So a sprayed shape needs no distance
 * function and no extra controls of its own.
 */

export type Bounds = { x: number; y: number; hx: number; hy: number };

/**
 * Blur radius as a fraction of the tile. Deliberately small: fusing the grains
 * into a smooth field is what made spray read as a solid blob. Leaving them
 * partly distinct is what gives the influence — and so the gradient sitting on
 * it — an aerosol speckle.
 */
const BLUR_FRAC = 0.006;

export function newMask(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = MASK_TILE;
  c.height = MASK_TILE;
  return c;
}

/**
 * One dab, in frame-normalised coords. Radius is in height units so a brush
 * keeps its size when the frame aspect changes.
 */
export type SprayPoint = { x: number; y: number };

/**
 * Deposits one time slice of spray along a pointer segment. The amount is
 * divided across evenly spaced dabs, so input-event frequency and pointer
 * velocity do not turn the brush into a stamp. Source-over accumulation is
 * the discrete form of `1 - exp(-deposit)` and gives gradual tonal buildup.
 */
export function spraySegment(
  mask: HTMLCanvasElement,
  from: SprayPoint,
  to: SprayPoint,
  radius: number,
  aspect: number,
  amount: number,
  softness: number,
): void {
  const ctx = mask.getContext('2d')!;
  const rx = Math.max(1, (radius / aspect) * MASK_TILE);
  const ry = Math.max(1, radius * MASK_TILE);
  const dx = (to.x - from.x) * MASK_TILE;
  const dy = (to.y - from.y) * MASK_TILE;
  const dist = Math.hypot(dx, dy);
  const count = Math.max(1, Math.ceil(dist / Math.max(1, ry * 0.22)));
  const perDab = Math.max(0, amount) / count;
  const alpha = depositAlpha(perDab);
  const inner = Math.min(0.88, Math.max(0, 1 - softness));

  ctx.globalCompositeOperation = 'source-over';
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    const cx = (from.x + (to.x - from.x) * t) * MASK_TILE;
    const cy = (from.y + (to.y - from.y) * t) * MASK_TILE;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / ry, 1);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(inner, `rgba(255,255,255,${alpha})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, ry, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export type Extent = { x0: number; y0: number; x1: number; y1: number };

/**
 * Bounds are grown per dab rather than measured by scanning the mask: exact,
 * and it avoids a 147k-pixel readback on every pointer move.
 */
export function growExtent(
  prev: Extent | undefined,
  x: number,
  y: number,
  radius: number,
  aspect: number,
): Extent {
  const rx = radius / aspect; // radius is in height units; x is width-normalised
  const ry = radius;
  return {
    x0: Math.min(prev?.x0 ?? Infinity, x - rx),
    y0: Math.min(prev?.y0 ?? Infinity, y - ry),
    x1: Math.max(prev?.x1 ?? -Infinity, x + rx),
    y1: Math.max(prev?.y1 ?? -Infinity, y + ry),
  };
}

/** The mesh frame for a sprayed region. hx is in height units, like every box. */
export function extentToBounds(e: Extent, aspect: number): Bounds {
  return {
    x: (e.x0 + e.x1) / 2,
    y: (e.y0 + e.y1) / 2,
    hx: Math.max(0.03, ((e.x1 - e.x0) / 2) * aspect),
    hy: Math.max(0.03, (e.y1 - e.y0) / 2),
  };
}

let atlas: HTMLCanvasElement | null = null;

/**
 * Composites every spray mask into one atlas: a single sampler, because
 * GLSL ES 3.00 forbids indexing a sampler array by a loop variable.
 */
export type MaskLayer = { mask: HTMLCanvasElement | null; mx: number; my: number };

export function buildAtlas(layers: MaskLayer[]): HTMLCanvasElement {
  if (!atlas) {
    atlas = document.createElement('canvas');
    atlas.width = MASK_TILE * MAX_REGIONS;
    atlas.height = MASK_TILE;
  }
  const ctx = atlas.getContext('2d')!;
  ctx.filter = 'none';
  ctx.clearRect(0, 0, atlas.width, atlas.height);
  ctx.filter = `blur(${MASK_TILE * BLUR_FRAC}px)`;
  // The offset is applied here rather than in the shader, so moving a sprayed
  // region costs nothing at draw time. Each tile MUST be clipped: an offset
  // mask (or just the blur) otherwise spills into the neighbouring region's
  // tile, which that region then reads as its own influence — a gradient blob
  // floating where nothing was ever painted.
  layers.forEach((l, i) => {
    if (!l.mask) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(i * MASK_TILE, 0, MASK_TILE, MASK_TILE);
    ctx.clip();
    ctx.drawImage(l.mask, (i + l.mx) * MASK_TILE, l.my * MASK_TILE);
    ctx.restore();
  });
  ctx.filter = 'none';
  return atlas;
}

/**
 * High-resolution halation compositor.
 *
 * The previous renderer mapped colour directly onto a signed-distance field.
 * That is excellent for precise contour bands, but the references are made of
 * overlapping optical blooms. This engine therefore keeps the sharp source
 * separate and builds every coloured layer from independently expanded and
 * blurred copies of its alpha mask.
 */

export type HalationPreset = 'localized' | 'directional' | 'tight';
export type DiagnosticMode = 'final' | 'source' | 'influence' | 'outer' | 'inner';

// Kept exported for the legacy history/spray modules. The new primary UI no
// longer exposes those systems, but retaining the constants keeps old saved
// data and utility tests source-compatible while the renderer is evaluated.
export const MAX_REGIONS = 6;
export const MESH_N = 4;
export const MASK_TILE = 384;

export type DrawParams = {
  strength: number;
  bloomSize: number;
  placement: { x: number; y: number };
  preset: HalationPreset;
  baseColor: string;
  hasBase: boolean;
  diagnostic: DiagnosticMode;
  background: [number, number, number, number];
};

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available in this browser.');
  return ctx;
}

function rgba([r, g, b, a]: [number, number, number, number]): string {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

function colouriseAlpha(
  alpha: HTMLCanvasElement,
  colour: string,
): HTMLCanvasElement {
  const out = makeCanvas(alpha.width, alpha.height);
  const ctx = context(out);
  ctx.drawImage(alpha, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, out.width, out.height);
  return out;
}

function influenceMask(
  w: number,
  h: number,
  placement: { x: number; y: number },
  preset: HalationPreset,
): HTMLCanvasElement {
  const canvas = makeCanvas(w, h);
  const ctx = context(canvas);

  if (preset === 'tight') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    return canvas;
  }

  const cx = placement.x * w;
  const cy = placement.y * h;

  if (preset === 'directional') {
    const direction = placement.x >= 0.5 ? 1 : -1;
    const gradient = ctx.createLinearGradient(
      cx - direction * w * 0.46,
      cy,
      cx + direction * w * 0.13,
      cy,
    );
    gradient.addColorStop(0, 'rgba(255,255,255,0)');
    gradient.addColorStop(0.48, 'rgba(255,255,255,0.10)');
    gradient.addColorStop(0.76, 'rgba(255,255,255,0.72)');
    gradient.addColorStop(1, '#fff');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    return canvas;
  }

  // Draw the radial field in stretched coordinates so it follows a letter
  // more naturally than a perfect circular spotlight.
  const rx = Math.max(1, w * 0.27);
  // Keep localized blooms on the selected line/letter. A broad vertical field
  // made adjacent lines glow, which is specifically unlike the SPEED sample.
  const ry = Math.max(1, h * 0.20);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  gradient.addColorStop(0, '#fff');
  gradient.addColorStop(0.42, 'rgba(255,255,255,0.94)');
  gradient.addColorStop(0.76, 'rgba(255,255,255,0.18)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(-cx, -cy * (rx / ry), w, h * (rx / ry));
  ctx.restore();
  return canvas;
}

function expandedBloom(
  mask: HTMLCanvasElement,
  influence: HTMLCanvasElement,
  colour: string,
  blur: number,
  spread: number,
  shiftX: number,
  shiftY: number,
  opacity: number,
): HTMLCanvasElement {
  const alpha = makeCanvas(mask.width, mask.height);
  const ctx = context(alpha);
  const steps = Math.max(8, Math.ceil(spread / 3));

  ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
  ctx.filter = `blur(${Math.max(0, blur)}px)`;
  ctx.drawImage(mask, shiftX, shiftY);
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    ctx.drawImage(
      mask,
      shiftX + Math.cos(angle) * spread,
      shiftY + Math.sin(angle) * spread,
    );
  }
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(influence, 0, 0);
  return colouriseAlpha(alpha, colour);
}

function innerBloom(
  mask: HTMLCanvasElement,
  influence: HTMLCanvasElement,
  blur: number,
  shiftX: number,
  opacity: number,
): HTMLCanvasElement {
  const alpha = makeCanvas(mask.width, mask.height);
  const ctx = context(alpha);
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
  ctx.filter = `blur(${Math.max(0, blur)}px)`;
  ctx.drawImage(mask, shiftX, 0);
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(influence, 0, 0);
  return colouriseAlpha(alpha, '#3186ff');
}

function grayscale(source: HTMLCanvasElement): HTMLCanvasElement {
  const out = makeCanvas(source.width, source.height);
  const ctx = context(out);
  ctx.fillStyle = '#111318';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(source, 0, 0);
  return out;
}

export class Engine {
  private readonly canvas: HTMLCanvasElement;
  private readonly out: CanvasRenderingContext2D;
  private source: HTMLCanvasElement | null = null;
  private base: HTMLCanvasElement | null = null;
  private width = 0;
  private height = 0;
  private workWidth = 0;
  private workHeight = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.out = context(canvas);
  }

  resize(w: number, h: number): void {
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    // Preview frames are genuinely supersampled. Very large exports already
    // contain enough pixels, so the ceiling avoids pathological allocations.
    const scale = Math.max(1, Math.min(2, 3000 / Math.max(w, h)));
    this.workWidth = Math.max(1, Math.round(w * scale));
    this.workHeight = Math.max(1, Math.round(h * scale));
  }

  get renderWidth(): number {
    return this.workWidth;
  }

  get renderHeight(): number {
    return this.workHeight;
  }

  setSource(src: HTMLCanvasElement): void {
    this.source = src;
  }

  setBase(src: HTMLCanvasElement): void {
    this.base = src;
  }

  render(params: DrawParams): void {
    if (!this.source || !this.width || !this.height) return;
    const w = this.workWidth;
    const h = this.workHeight;
    const mask = this.source;
    const influence = influenceMask(w, h, params.placement, params.preset);
    const strength = Math.max(0, Math.min(1, params.strength));
    const amount = Math.max(0, Math.min(1, params.bloomSize));
    const unit = Math.min(w, h) * (0.0035 + amount * 0.0125);
    const side = params.placement.x >= 0.5 ? 1 : -1;
    const direction = params.preset === 'directional' ? side * unit * 4.5 : side * unit * 0.65;

    const outerRed = expandedBloom(
      mask, influence, '#fc413d', unit * 2.6, unit * 2.2,
      direction * 1.3, 0, strength * 0.42,
    );
    const outerYellow = expandedBloom(
      mask, influence, '#fec700', unit * 1.35, unit * 1.35,
      direction * 0.78, 0, strength * 0.68,
    );
    const edgeBlue = expandedBloom(
      mask, influence, '#3186ff', unit * 0.72, unit * 0.55,
      direction * 0.36, 0, strength * 0.82,
    );
    const inner = innerBloom(
      mask,
      influence,
      unit * 1.65,
      direction * 0.42,
      strength * (params.preset === 'tight' ? 0.13 : 0.88),
    );

    const outer = makeCanvas(w, h);
    const outerCtx = context(outer);
    outerCtx.drawImage(outerRed, 0, 0);
    outerCtx.drawImage(outerYellow, 0, 0);
    outerCtx.drawImage(edgeBlue, 0, 0);

    const final = makeCanvas(w, h);
    const ctx = context(final);
    if (params.background[3] > 0) {
      ctx.fillStyle = rgba(params.background);
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(outer, 0, 0);

    if (params.hasBase && this.base) {
      ctx.drawImage(this.base, 0, 0);
    } else {
      ctx.drawImage(colouriseAlpha(mask, params.baseColor), 0, 0);
    }
    ctx.drawImage(inner, 0, 0);

    let result = final;
    if (params.diagnostic === 'source') result = grayscale(mask);
    if (params.diagnostic === 'influence') result = grayscale(influence);
    if (params.diagnostic === 'outer') {
      result = makeCanvas(w, h);
      const diagnosticCtx = context(result);
      diagnosticCtx.fillStyle = rgba(params.background);
      diagnosticCtx.fillRect(0, 0, w, h);
      diagnosticCtx.drawImage(outer, 0, 0);
    }
    if (params.diagnostic === 'inner') {
      result = makeCanvas(w, h);
      const diagnosticCtx = context(result);
      diagnosticCtx.fillStyle = rgba(params.background);
      diagnosticCtx.fillRect(0, 0, w, h);
      diagnosticCtx.drawImage(colouriseAlpha(mask, params.baseColor), 0, 0);
      diagnosticCtx.drawImage(inner, 0, 0);
    }

    this.out.clearRect(0, 0, this.width, this.height);
    this.out.imageSmoothingEnabled = true;
    this.out.imageSmoothingQuality = 'high';
    this.out.drawImage(result, 0, 0, this.width, this.height);
  }
}

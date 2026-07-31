export type MaskMode = 'alpha' | 'luminance' | 'manual';

export function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not read ${file.name}`));
    };
    image.src = url;
  });
}

function coverRect(iw: number, ih: number, w: number, h: number) {
  const s = Math.max(w / iw, h / ih);
  const dw = iw * s;
  const dh = ih * s;
  return { x: (w - dw) / 2, y: (h - dh) / 2, w: dw, h: dh };
}

function drawCover(image: CanvasImageSource, iw: number, ih: number, w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const d = coverRect(iw, ih, w, h);
  ctx.drawImage(image, d.x, d.y, d.w, d.h);
  return canvas;
}

export function renderImageLayers(
  image: HTMLImageElement,
  maskImage: HTMLImageElement | null,
  mode: MaskMode,
  threshold: number,
  softness: number,
  w: number,
  h: number,
): { base: HTMLCanvasElement; mask: HTMLCanvasElement } {
  const base = drawCover(image, image.naturalWidth, image.naturalHeight, w, h);
  const source = mode === 'manual' && maskImage
    ? drawCover(maskImage, maskImage.naturalWidth, maskImage.naturalHeight, w, h)
    : base;
  const srcCtx = source.getContext('2d', { willReadFrequently: true })!;
  const data = srcCtx.getImageData(0, 0, w, h);
  const out = new ImageData(w, h);
  const feather = Math.max(0.001, softness);

  for (let i = 0; i < data.data.length; i += 4) {
    const a = data.data[i + 3] / 255;
    let value: number;
    if (mode === 'alpha') {
      value = a;
    } else {
      const luma = (data.data[i] * 0.2126 + data.data[i + 1] * 0.7152 + data.data[i + 2] * 0.0722) / 255;
      const x = (luma - threshold) / feather;
      value = Math.min(1, Math.max(0, x * 0.5 + 0.5)) * a;
    }
    const v = Math.round(value * 255);
    out.data[i] = 255;
    out.data[i + 1] = 255;
    out.data[i + 2] = 255;
    out.data[i + 3] = v;
  }

  const mask = document.createElement('canvas');
  mask.width = w;
  mask.height = h;
  mask.getContext('2d')!.putImageData(out, 0, 0);
  return { base, mask };
}

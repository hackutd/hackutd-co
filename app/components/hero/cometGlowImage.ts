/**
 * Rasterises the comet's glow once, so the page shows a picture of the blur
 * instead of running it.
 *
 * Live, the glow was the ribbon under an SVG feGaussianBlur inside the reveal
 * mask. The mask's path changes on every scroll frame, and Safari answers that
 * by re-blurring the whole viewport each time: about 23fps through the hero,
 * against 57fps with the filter gone. A blurred image holds no detail finer
 * than its blur radius, so it is drawn at a quarter of the viewBox and scaled
 * back up.
 */

type GlowGradient = Readonly<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stops: ReadonlyArray<Readonly<{ offset: number; color: string }>>;
}>;

export type CometGlowImage = {
  href: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

const RASTER_SCALE = 0.25;

function gaussianKernel(sigma: number) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;

  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] /= sum;
  }

  return { kernel, radius };
}

/** One pass of a separable Gaussian along `stride`, on premultiplied RGBA. */
function blurPass(
  source: Float32Array,
  target: Float32Array,
  lineCount: number,
  lineLength: number,
  lineStride: number,
  stride: number,
  kernel: Float32Array,
  radius: number,
) {
  for (let line = 0; line < lineCount; line += 1) {
    const lineStart = line * lineStride;

    for (let i = 0; i < lineLength; i += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      const from = Math.max(0, i - radius);
      const to = Math.min(lineLength - 1, i + radius);

      for (let j = from; j <= to; j += 1) {
        const weight = kernel[j - i + radius];
        const index = lineStart + j * stride;
        r += source[index] * weight;
        g += source[index + 1] * weight;
        b += source[index + 2] * weight;
        a += source[index + 3] * weight;
      }

      const out = lineStart + i * stride;
      target[out] = r;
      target[out + 1] = g;
      target[out + 2] = b;
      target[out + 3] = a;
    }
  }
}

/**
 * `ribbonPath` and `gradient` are in viewBox units, as is `blurStdDev`. The
 * image overhangs the viewBox by the blur's reach on every side, so ribbon just
 * outside the frame still bleeds in the way it did under the filter.
 */
export function renderCometGlowImage(
  ribbonPath: string,
  gradient: GlowGradient,
  viewBoxWidth: number,
  viewBoxHeight: number,
  blurStdDev: number,
): CometGlowImage | null {
  const pad = blurStdDev * 3;
  const width = Math.ceil((viewBoxWidth + pad * 2) * RASTER_SCALE);
  const height = Math.ceil((viewBoxHeight + pad * 2) * RASTER_SCALE);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!ribbonPath || !context) {
    return null;
  }

  context.scale(RASTER_SCALE, RASTER_SCALE);
  context.translate(pad, pad);
  const fill = context.createLinearGradient(
    gradient.x1,
    gradient.y1,
    gradient.x2,
    gradient.y2,
  );
  for (const stop of gradient.stops) {
    fill.addColorStop(stop.offset, stop.color);
  }
  context.fillStyle = fill;
  context.fill(new Path2D(ribbonPath));

  const image = context.getImageData(0, 0, width, height);
  const pixels = image.data;
  const premultiplied = new Float32Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255;
    premultiplied[i] = pixels[i] * alpha;
    premultiplied[i + 1] = pixels[i + 1] * alpha;
    premultiplied[i + 2] = pixels[i + 2] * alpha;
    premultiplied[i + 3] = alpha;
  }

  const { kernel, radius } = gaussianKernel(blurStdDev * RASTER_SCALE);
  const scratch = new Float32Array(pixels.length);
  blurPass(premultiplied, scratch, height, width, width * 4, 4, kernel, radius);
  blurPass(scratch, premultiplied, width, height, 4, width * 4, kernel, radius);

  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = premultiplied[i + 3];
    pixels[i] = alpha > 0 ? premultiplied[i] / alpha : 0;
    pixels[i + 1] = alpha > 0 ? premultiplied[i + 1] / alpha : 0;
    pixels[i + 2] = alpha > 0 ? premultiplied[i + 2] / alpha : 0;
    pixels[i + 3] = alpha * 255;
  }
  context.putImageData(image, 0, 0);

  return {
    href: canvas.toDataURL("image/png"),
    x: -pad,
    y: -pad,
    width: width / RASTER_SCALE,
    height: height / RASTER_SCALE,
  };
}

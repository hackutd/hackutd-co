// Bakes the timeline markers' drop shadow into the logo files.
//
// The markers ride the trail's wave, so their transform changes every frame.
// A live SVG filter on them is re-rasterised on each of those frames; a shadow
// that is part of the image costs nothing.
//
//   node scripts/bake-marker-shadows.mjs
//
// Reads app/assets/timeline/logos/*.webp and writes the padded, shadowed
// versions to app/assets/timeline/markers/ (timeline/sceneConfig.ts imports
// those). PAD must match MARKER_SHADOW.pad in that file.

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const SRC = "app/assets/timeline/logos";
const OUT = "app/assets/timeline/markers";
const PAD = 0.3;

// The shadows were authored in timeline SVG units, where a marker's longer
// edge is about 100 units.
const UNITS = 100;
const SHADOWS = [
  { dy: 6, blur: 4, color: [0, 0, 0], opacity: 0.35 },
  { dy: 0, blur: 3, color: [255, 255, 255], opacity: 0.2 },
];

fs.mkdirSync(OUT, { recursive: true });

for (const file of fs.readdirSync(SRC).filter((f) => f.endsWith(".webp"))) {
  const logo = sharp(path.join(SRC, file)).ensureAlpha();
  const { width, height } = await logo.metadata();
  const longEdge = Math.max(width, height);
  const pad = Math.round(longEdge * PAD);
  const pxPerUnit = longEdge / UNITS;
  const canvas = {
    width: width + pad * 2,
    height: height + pad * 2,
    channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  };

  const alpha = await logo.clone().extractChannel("alpha").toBuffer();
  const layers = [];
  for (const shadow of SHADOWS) {
    const mask = await sharp({ create: { ...canvas, channels: 3, background: "#000" } })
      .composite([
        { input: alpha, left: pad, top: pad + Math.round(shadow.dy * pxPerUnit) },
      ])
      .extractChannel(0)
      .blur(Math.max(0.3, shadow.blur * pxPerUnit))
      .linear(shadow.opacity, 0)
      .raw()
      .toBuffer();
    const [r, g, b] = shadow.color;
    const layer = await sharp({
      create: { ...canvas, channels: 3, background: { r, g, b } },
    })
      .joinChannel(mask, {
        raw: { width: canvas.width, height: canvas.height, channels: 1 },
      })
      .png()
      .toBuffer();
    layers.push({ input: layer });
  }

  await sharp({ create: canvas })
    .composite([
      ...layers,
      { input: await logo.png().toBuffer(), left: pad, top: pad },
    ])
    .webp({ quality: 90, alphaQuality: 90 })
    .toFile(path.join(OUT, file));
  console.log(file, `${canvas.width}x${canvas.height}`);
}

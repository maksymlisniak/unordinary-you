import { useEffect, useState } from "react";

const WIDTH = 556, HEIGHT = 795;

/** Box blur over one channel, horizontally and then vertically. */
function blur(source: Float32Array, radius: number) {
  let input = source;
  for (const [length, lines, step, lineStep] of [[WIDTH, HEIGHT, 1, WIDTH], [HEIGHT, WIDTH, WIDTH, 1]] as const) {
    const output = new Float32Array(input.length);
    for (let line = 0; line < lines; line++) {
      const start = line * lineStep;
      const at = (index: number) => input[start + Math.min(length - 1, Math.max(0, index)) * step]!;
      let sum = 0;
      for (let index = -radius; index <= radius; index++) sum += at(index);
      for (let index = 0; index < length; index++) {
        output[start + index * step] = sum / (2 * radius + 1);
        sum += at(index + radius + 1) - at(index - radius);
      }
    }
    input = output;
  }
  return input;
}

/** Turns RGBA pixels into graphite on warm paper: edges from a dodge against the blurred picture, hatching in the shadows. */
function drawPencil(pixels: Uint8ClampedArray) {
  const count = WIDTH * HEIGHT;
  const grey = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const alpha = pixels[i * 4 + 3]! / 255;
    grey[i] = (pixels[i * 4]! * .3 + pixels[i * 4 + 1]! * .59 + pixels[i * 4 + 2]! * .11) * alpha + 255 * (1 - alpha);
  }
  const soft = blur(blur(grey, 5), 5);
  for (let i = 0; i < count; i++) {
    const x = i % WIDTH, y = Math.floor(i / WIDTH), light = grey[i]! / 255;
    let value = Math.min(1, (grey[i]! + 6) / (soft[i]! + 6)) ** 2.6;
    if (light < .42 && (x + y) % 7 < 2) value *= .72;
    if (light < .2 && (x - y + HEIGHT * 9) % 9 < 2) value *= .78;
    pixels[i * 4] = 48 + value * 201;
    pixels[i * 4 + 1] = 38 + value * 207;
    pixels[i * 4 + 2] = 32 + value * 204;
    pixels[i * 4 + 3] = 255;
  }
}

export function hasPicture(pixels: Uint8ClampedArray) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
  return false;
}

/** Draws a picture as a pencil sketch, cropped like the easel. Everything happens on the device; plain pixel work, because Safari has no canvas filters. */
async function sketch(src: string): Promise<Blob> {
  const image = document.createElement("img");
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || !image.naturalWidth) throw new Error("sketch_unavailable");
  const scale = Math.max(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight);
  const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
  let data: ImageData;
  // Safari may draw nothing the first time for a large photo, even after decode(). Then every pixel is still transparent: draw it again.
  for (let attempt = 0; ; attempt++) {
    context.drawImage(image, (WIDTH - width) / 2, (HEIGHT - height) / 2, width, height);
    data = context.getImageData(0, 0, WIDTH, HEIGHT);
    if (hasPicture(data.data)) break;
    if (attempt === 20) throw new Error("sketch_unavailable");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  drawPencil(data.data);
  context.putImageData(data, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("sketch_unavailable")), "image/jpeg", .88));
}

/** The pencil sketch of `src` as an object URL: `undefined` while it is drawn, `null` when this device cannot draw it. */
export function usePencilSketch(src: string | null) {
  const [drawn, setDrawn] = useState<{ src: string; url: string | null }>();
  useEffect(() => {
    if (!src) return;
    let cancelled = false, url: string | null = null;
    sketch(src).then(blob => {
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setDrawn({ src, url });
    }, () => { if (!cancelled) setDrawn({ src, url: null }); }); // The sketch is decoration: without it the photo itself stays on the easel.
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [src]);
  return src && drawn?.src === src ? drawn.url : undefined;
}

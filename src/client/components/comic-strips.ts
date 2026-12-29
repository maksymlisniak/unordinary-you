/** Lays out a drawn comic page so that no balloon covers a face: each strip is cut out at its gutters and set below a band for its balloons. The PDF renderer (comic.py) mirrors this file. */
export type Line = { panel: number; side: "left" | "right"; text: string; at?: number; hidden?: true; outside?: true };
/** A drawn strip: its edges as fractions of the page image. */
export type Frame = { left: number; top: number; right: number; bottom: number };
/** A placed strip in cqw, percent of the sheet's width. */
export type Strip = { left: number; top: number; width: number; height: number };

const columns = 512, rows = 768;

/** Widest a balloon may be, in percent of the strip: two in one strip share it by length of text. */
export function balloonWidth(line: Line, balloons: Line[]) {
  const other = balloons.find(item => item !== line && item.panel === line.panel);
  if (!other) return 62;
  return Math.round(Math.min(62, Math.max(30, 92 * line.text.length / (line.text.length + other.text.length))));
}

/** Finds the three strips in a page scaled to 512×768 RGBA by its light, even gutters; undefined when a gutter isn't clear. */
export function findFrames(pixels: Uint8ClampedArray): Frame[] | undefined {
  const light = (x: number, y: number) => { const at = (y * columns + x) * 4; return pixels[at] * .299 + pixels[at + 1] * .587 + pixels[at + 2] * .114; };
  // A line is paper when the averages of its 64 parts are all light and nearly equal.
  const paper = (length: number, across: number, value: (along: number, across: number) => number) => Array.from({ length }, (_, along) => {
    const step = across / 64;
    let low = 255, high = 0;
    for (let part = 0; part < 64; part++) {
      let sum = 0;
      for (let i = 0; i < step; i++) sum += value(along, part * step + i);
      low = Math.min(low, sum / step); high = Math.max(high, sum / step);
    }
    return low > 200 && high - low < 30;
  });
  const flatRows = paper(rows, columns, (y, x) => light(x, y)), flatColumns = paper(columns, rows, (x, y) => light(x, y));
  const margin = (lines: boolean[], most: number) => { const end = lines.slice(0, most).indexOf(false); return end < 0 ? most : end; };
  const edges = [margin(flatRows, 40)];
  for (const third of [rows / 3, rows * 2 / 3]) {
    let best: [number, number] | undefined;
    for (let y = third - 50; y < third + 50; y++) if (flatRows[y]) {
      const start = y;
      while (y < third + 50 && flatRows[y]) y++;
      const off = (run: [number, number]) => Math.abs((run[0] + run[1]) / 2 - third);
      if (y - start >= 2 && y - start <= 26 && (!best || off([start, y]) < off(best))) best = [start, y];
    }
    if (!best) return;
    edges.push(...best);
  }
  edges.push(rows - margin([...flatRows].reverse(), 40));
  const left = margin(flatColumns, 26) / columns, right = 1 - margin([...flatColumns].reverse(), 26) / columns;
  return [0, 2, 4].map(at => ({ left, right, top: edges[at] / rows, bottom: edges[at + 1] / rows }));
}

const area = { width: 95.8, height: 141 }, gap = 1.4;
/** How far a balloon reaches into its strip, in cqw. */
export const overlap = .8;

/** Places the strips under their balloon bands, as large as the page allows. `ratio` is the page image's height over its width. */
export function placeStrips(frames: Frame[], balloons: Line[], ratio: number): Strip[] {
  const shape = frames.map(frame => (frame.bottom - frame.top) * ratio / (frame.right - frame.left));
  let width = area.width, bands: number[] = [];
  // Narrower strips can wrap a balloon once more, so settle the width in a few rounds.
  for (let round = 0; round < 3; round++) {
    bands = frames.map((_, index) => {
      const lines = balloons.filter(line => line.panel === index + 1)
        .map(line => Math.ceil(line.text.length * 1.35 / (balloonWidth(line, balloons) * width / 100 - 4.5)));
      return lines.length ? Math.max(...lines) * 3 + 2.9 - overlap : 0;
    });
    const free = area.height - 2 * gap - bands.reduce((sum, band) => sum + band, 0);
    width = Math.min(area.width, free / shape.reduce((sum, value) => sum + value, 0));
  }
  const used = shape.reduce((sum, value, index) => sum + value * width + bands[index], 2 * gap);
  let top = (area.height - used) / 2;
  return shape.map((value, index) => {
    top += bands[index];
    const strip = { left: (area.width - width) / 2, top, width, height: value * width };
    top += strip.height + gap;
    return strip;
  });
}

/** Reads a page image in the browser; undefined leaves the page as drawn, with its balloons on top. */
export async function readFrames(url: string): Promise<{ frames: Frame[]; ratio: number } | undefined> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = columns; canvas.height = rows;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context || !image.naturalWidth) return;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, columns, rows);
    const frames = findFrames(context.getImageData(0, 0, columns, rows).data);
    return frames && { frames, ratio: image.naturalHeight / image.naturalWidth };
  } catch { return; }
}

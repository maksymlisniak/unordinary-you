import { expect, it } from "bun:test";
import { findFrames, placeStrips, type Line } from "./comic-strips";

const strips = [[8, 250], [260, 480], [490, 760]];
/** A 512×768 page with dark strips on a light paper. */
function page(rows: number[][]) {
  const pixels = new Uint8ClampedArray(512 * 768 * 4).fill(245);
  for (const [top, bottom] of rows) for (let y = top; y < bottom; y++) pixels.fill(40, (y * 512 + 8) * 4, (y * 512 + 504) * 4);
  return pixels;
}

it("finds uneven strips by their gutters and leaves a page without gutters alone", () => {
  expect(findFrames(page(strips))).toEqual(strips.map(([top, bottom]) => ({ left: 8 / 512, right: 504 / 512, top: top / 768, bottom: bottom / 768 })));
  expect(findFrames(page([[8, 760]]))).toBeUndefined();
  expect(findFrames(page([]))).toBeUndefined();
});

it("gives every spoken strip room for its balloon inside the page", () => {
  const frames = findFrames(page(strips))!;
  const line = (panel: number, text: string): Line => ({ panel, side: "left", text });
  const gaps = (lines: Line[]) => {
    const placed = placeStrips(frames, lines, 1.5);
    expect(placed[0].top).toBeGreaterThan(-.01);
    expect(placed[2].top + placed[2].height).toBeLessThan(141.01);
    for (const [index, strip] of placed.entries()) expect(strip.height / strip.width).toBeCloseTo((strips[index][1] - strips[index][0]) * 1.5 / 768 / (496 / 512), 5);
    return [placed[1].top - placed[0].top - placed[0].height, placed[2].top - placed[1].top - placed[1].height];
  };
  expect(gaps([]).map(gap => Math.round(gap * 10) / 10)).toEqual([1.4, 1.4]);
  const [first, second] = gaps([line(2, "Short."), line(3, "A much longer line ".repeat(6))]);
  expect(first).toBeGreaterThan(6);
  expect(second).toBeGreaterThan(first + 3);
  gaps([1, 2, 3].map(panel => line(panel, "x".repeat(110))));
});

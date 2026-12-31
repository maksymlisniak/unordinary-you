import { describe, expect, it } from "bun:test";
import { hasPicture } from "./pencilSketch";

describe("pencil sketch", () => {
  it("notices a canvas on which nothing was drawn, so Safari's empty first draw is repeated", () => {
    const pixels = new Uint8ClampedArray(16);
    expect(hasPicture(pixels)).toBe(false);
    pixels[15] = 255; // One opaque black pixel is a picture.
    expect(hasPicture(pixels)).toBe(true);
  });
});

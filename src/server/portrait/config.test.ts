import { describe, expect, it } from "bun:test";
import { getPortraitModel, selectedPortraitModel } from "./config";

describe("portrait model configuration", () => {
  it("rejects unknown model IDs", () => {
    expect(() => selectedPortraitModel("not-a-model")).toThrow("unsupported_portrait_model");
    expect(() => getPortraitModel("toString")).toThrow("unsupported_portrait_model");
  });
  it("requests 3:4 portrait output matching the style previews", () => {
    const { width, height } = selectedPortraitModel().outputSize;
    expect(width / height).toBe(3 / 4);
    expect(width % 16 + height % 16).toBe(0);
  });
  it("prepares the photo as a JPEG of at most 1024 by 1024", () => {
    expect(selectedPortraitModel().inputImage).toEqual({ format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82 });
  });
});

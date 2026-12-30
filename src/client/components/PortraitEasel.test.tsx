import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { PortraitEasel } from "./PortraitEasel";

const dom = useTestDom();
function TestFrame({ phase }: { phase: "reference" | "developing" | "ready" }) {
  const studio = usePortraitStudio([]);
  return <PortraitEasel studio={studio} phase={phase} preview="blob:watermarked" />;
}

describe("portrait easel", () => {
  it("uses one easel canvas for the upload, the work in progress and the watermarked result, without a caption", () => {
    const view = dom.render(<TestFrame phase="reference" />);
    expect(view.getByRole("button", { name: /add your photo/i })).toBeDefined();
    expect(view.getByLabelText("Upload reference portrait")).toBeDefined();
    const canvas = view.container.querySelector(".portrait-easel-canvas");
    expect(view.container.querySelector(".portrait-easel-stand")).not.toBeNull();
    expect(view.queryByText(/starts here/i)).toBeNull();
    view.rerender(<TestFrame phase="developing" />);
    expect(view.container.querySelector(".portrait-easel-canvas")).toBe(canvas);
    expect(view.queryByRole("button", { name: /add your photo/i })).toBeNull();
    expect(view.getByRole("img", { name: "Your portrait is being drawn on the canvas" })).toBeDefined();
    view.rerender(<TestFrame phase="ready" />);
    expect(view.container.querySelector(".portrait-easel-canvas")).toBe(canvas);
    expect(view.getByAltText(/with an Unordinary You watermark/i).getAttribute("src")).toBe("blob:watermarked");
  });

  it("shows the easel as a decorative picture with reserved space, and keeps the upload usable when it fails to load", () => {
    const view = dom.render(<TestFrame phase="reference" />);
    const stand = view.container.querySelector<HTMLImageElement>("img.portrait-easel-stand")!;
    const clamp = view.container.querySelector<HTMLImageElement>("img.portrait-easel-clamp")!;
    for (const image of [stand, clamp]) {
      expect(image.getAttribute("src")).toBe("/images/portrait/easel-v1.webp");
      expect([image.getAttribute("width"), image.getAttribute("height")]).toEqual(["760", "1221"]);
      expect(image.getAttribute("alt")).toBe("");
      expect(image.getAttribute("aria-hidden")).toBe("true");
      expect(image.getAttribute("loading")).toBeNull();
      dom.fireEvent.error(image);
      expect(image.style.visibility).toBe("hidden");
    }
    expect(view.getByRole("button", { name: /add your photo/i })).toBeDefined();
  });

  it("accepts a dropped photo and shows it on the canvas", async () => {
    const view = dom.render(<TestFrame phase="reference" />);
    const canvas = view.container.querySelector(".portrait-easel-canvas")!;
    dom.fireEvent.drop(canvas, { dataTransfer: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
    expect(await view.findByAltText("Your uploaded reference portrait")).toBeDefined();
    expect(view.getByRole("button", { name: "Replace photo" })).toBeDefined();
  });
});

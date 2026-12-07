import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { PortraitPolaroid } from "./PortraitPolaroid";

const dom = useTestDom();
function TestFrame({ phase }: { phase: "reference" | "developing" | "ready" }) {
  const studio = usePortraitStudio([]);
  return <PortraitPolaroid studio={studio} phase={phase} preview="blob:watermarked" caption="Dream Fragment" />;
}

describe("portrait polaroid", () => {
  it("uses one frame for the upload, developing state and watermarked result", () => {
    const view = dom.render(<TestFrame phase="reference" />);
    expect(view.getByRole("button", { name: /add your photo/i })).toBeDefined();
    const frame = view.container.querySelector(".portrait-polaroid");
    view.rerender(<TestFrame phase="developing" />);
    expect(view.container.querySelector(".portrait-polaroid")).toBe(frame);
    expect(view.queryByRole("button", { name: /add your photo/i })).toBeNull();
    expect(view.queryByRole("img")).toBeNull();
    view.rerender(<TestFrame phase="ready" />);
    expect(view.container.querySelector(".portrait-polaroid")).toBe(frame);
    expect(view.getByAltText(/with an Unordinary You watermark/i).getAttribute("src")).toBe("blob:watermarked");
    expect(view.getByText("Dream Fragment")).toBeDefined();
  });
});

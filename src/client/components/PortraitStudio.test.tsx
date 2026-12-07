import { describe, expect, it } from "bun:test";

import { useTestDom } from "../../../test/dom";
import { PRESET_PORTRAIT_STYLES } from "../../server/db/seed";
import { PUBLIC_STYLE_CATALOG } from "../../server/db/style-catalog";
import DarkroomLanding from "./DarkroomLanding";
import GalleryLanding from "./GalleryLanding";
import ZineLanding from "./ZineLanding";

const dom = useTestDom();
const testStyles = PUBLIC_STYLE_CATALOG.map((style, index) => ({ ...style, id: index + 1 }));

const VARIANTS = [
  { name: "DarkroomLanding", Component: DarkroomLanding },
  { name: "ZineLanding", Component: ZineLanding },
  { name: "GalleryLanding", Component: GalleryLanding },
] as const;

describe("landing variants", () => {
  for (const { name, Component } of VARIANTS) {
    it(`${name} renders style previews and names without exposing prompts`, () => {
      const view = dom.render(
        <Component initialStyles={testStyles} />,
      );

      for (const style of PRESET_PORTRAIT_STYLES) {
        expect(view.getAllByText(style.name).length).toBeGreaterThan(0);
        expect(
          view.getAllByRole("img", { name: name === "ZineLanding" ? `${style.name} portrait style sample` : `${style.name} style preview` })
            .length,
        ).toBeGreaterThan(0);
        expect(dom.document.body.textContent).not.toContain(style.prompt);
        expect(dom.document.body.innerHTML).not.toContain(
          style.prompt.slice(0, 32),
        );
      }
    });

    it(`${name} lets the user select a style, upload a photo, and queue generation`, async () => {
      const view = dom.render(
        <Component initialStyles={testStyles} />,
      );

      const motionOption = name === "ZineLanding"
        ? view.getByRole("button", { name: /Motion Poetry/i })
        : view.getByRole("option", { name: /Motion Poetry/i });
      dom.fireEvent.click(motionOption);
      expect(motionOption.getAttribute(name === "ZineLanding" ? "aria-pressed" : "aria-selected")).toBe("true");

      const fileInput = view.getByLabelText("Upload reference portrait");
      const file = new File(["fake-image-bytes"], "my-selfie.png", {
        type: "image/png",
      });
      dom.fireEvent.change(fileInput, { target: { files: [file] } });
      expect(view.getAllByText("my-selfie.png").length).toBeGreaterThan(0);

      const generateButton = view.getByRole("button", {
        name: /Generate Motion Poetry/i,
      });
      dom.fireEvent.click(generateButton);

      const status = view.getByRole("status");
      expect(status.textContent).toContain("Motion Poetry");
      for (const style of PRESET_PORTRAIT_STYLES) {
        expect(status.textContent).not.toContain(style.prompt);
      }
    });
  }
});

describe("style catalog loading", () => {
  it("loads styles from the API", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ items: testStyles })) as unknown as typeof fetch;
    try {
      const view = dom.render(<ZineLanding />);
      expect(await view.findByRole("button", { name: /Paper Identity/i })).toBeDefined();
    } finally { globalThis.fetch = originalFetch; }
  });

  it("reports an unavailable catalog without displaying fallback styles", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    try {
      const view = dom.render(<ZineLanding />);
      expect((await view.findByRole("alert")).textContent).toContain("Styles are temporarily unavailable");
      expect(view.queryByRole("button", { name: /Paper Identity/i })).toBeNull();
    } finally { globalThis.fetch = originalFetch; }
  });
});

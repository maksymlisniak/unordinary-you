import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { GenerationExperience } from "./GenerationPanel";

const dom = useTestDom();
const getToken = async () => "test-token";

function TestGeneration({ styleId }: { styleId: number }) {
  const studio = usePortraitStudio([]);
  return <GenerationExperience key={styleId} styleId={styleId} styleName={`Style ${styleId}`} studio={studio} getToken={getToken} userId="user" />;
}

describe("portrait recovery", () => {
  it("only restores a legacy portrait for its real style, then keeps it associated with that style", async () => {
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    window.sessionStorage.clear();
    window.sessionStorage.setItem("portrait-job:user", "job-one");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input); requests.push(url);
      if (url.endsWith("/preview")) return new Response(new Blob(["watermarked"], { type: "image/webp" }));
      return Response.json({ status: "completed", styleId: 1, errorCode: null });
    }) as unknown as typeof fetch;
    try {
      const view = dom.render(<TestGeneration styleId={2} />);
      await view.findByRole("button", { name: /create my portrait/i });
      expect(requests).toEqual(["/api/generations/job-one"]);
      expect(view.queryByAltText(/with an Unordinary You watermark/i)).toBeNull();
      expect(window.sessionStorage.getItem("portrait-job:user")).toBe("job-one");
      view.rerender(<TestGeneration styleId={1} />);
      const portrait = await view.findByAltText(/with an Unordinary You watermark/i);
      const download = view.getByRole("link", { name: /download portrait/i });
      expect(download.getAttribute("href")).toBe(portrait.getAttribute("src"));
      expect(download.getAttribute("download")).toBe("unordinary-you-portrait.webp");
      expect(view.getByText("Style 1")).toBeDefined();
      expect(window.sessionStorage.getItem("portrait-job:user:style:1")).toBe("job-one");
      expect(window.sessionStorage.getItem("portrait-job:user")).toBeNull();
      view.rerender(<TestGeneration styleId={2} />);
      await view.findByRole("button", { name: /create my portrait/i });
      expect(view.queryByAltText(/with an Unordinary You watermark/i)).toBeNull();
      expect(window.sessionStorage.getItem("portrait-job:user:style:1")).toBe("job-one");
    } finally { globalThis.fetch = originalFetch; window.sessionStorage.clear(); }
  });
});

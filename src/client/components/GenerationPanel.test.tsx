import { describe, expect, it } from "bun:test";
import { useState } from "react";
import { PortraitPolaroid } from "./PortraitPolaroid";
import { useTestDom } from "../../../test/dom";
import { usePortraitStudio } from "../lib/usePortraitStudio";
import { GenerationExperience } from "./GenerationPanel";

const dom = useTestDom();
const getToken = async () => "test-token";

function TestGeneration({ styleId }: { styleId: number }) {
  const studio = usePortraitStudio([]);
  return <GenerationExperience key={styleId} styleId={styleId} styleName={`Style ${styleId}`} studio={studio} getToken={getToken} userId="user" />;
}

function TestSignInWithPhoto() {
  const studio = usePortraitStudio([]);
  const [signedIn, setSignedIn] = useState(false);
  return signedIn ? <GenerationExperience styleId={1} styleName="Style 1" studio={studio} getToken={getToken} userId="user" /> : <><PortraitPolaroid studio={studio} phase="reference" /><button onClick={() => setSignedIn(true)}>Sign in</button></>;
}

describe("portrait recovery", () => {
  it("only restores a legacy portrait for its real style, then keeps it associated with that style", async () => {
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    window.sessionStorage.clear();
    window.sessionStorage.setItem("portrait-job:user", "job-one");
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input); requests.push(url);
      if (url === "/api/credits") return Response.json({ available: 5, allowance: 5, reserved: 0, resetsAt: Date.UTC(2027, 0, 1) });
      if (url.endsWith("/preview")) return new Response(new Blob(["watermarked"], { type: "image/webp" }));
      return Response.json({ status: "completed", styleId: 1, errorCode: null });
    }) as unknown as typeof fetch;
    try {
      const view = dom.render(<TestGeneration styleId={2} />);
      await view.findByRole("button", { name: /create my profile picture/i });
      expect(requests.filter((url) => url.startsWith("/api/generations/"))).toEqual(["/api/generations/job-one"]);
      expect(view.queryByAltText(/with an Unordinary You watermark/i)).toBeNull();
      expect(view.queryByRole("region", { name: /your picture in a profile/i })).toBeNull();
      expect(window.sessionStorage.getItem("portrait-job:user")).toBe("job-one");
      view.rerender(<TestGeneration styleId={1} />);
      const portrait = await view.findByAltText(/with an Unordinary You watermark/i);
      const download = view.getByRole("link", { name: /download profile picture/i });
      expect(view.queryByRole("dialog")).toBeNull();
      expect(download.getAttribute("href")).toBe(portrait.getAttribute("src"));
      const previews = view.getByRole("region", { name: /your picture in a profile/i });
      expect(previews.querySelectorAll("img")).toHaveLength(1);
      expect(Array.from(previews.querySelectorAll("img")).every((image) => image.getAttribute("src") === portrait.getAttribute("src"))).toBe(true);
      expect(previews.textContent).toContain("your.profile");
      expect(download.getAttribute("download")).toBe("unordinary-you-portrait.webp");
      expect(view.getByText("Style 1")).toBeDefined();
      expect(window.sessionStorage.getItem("portrait-job:user:style:1")).toBe("job-one");
      expect(window.sessionStorage.getItem("portrait-job:user")).toBeNull();
      view.rerender(<TestGeneration styleId={2} />);
      await view.findByRole("button", { name: /create my profile picture/i });
      expect(view.queryByAltText(/with an Unordinary You watermark/i)).toBeNull();
      expect(window.sessionStorage.getItem("portrait-job:user:style:1")).toBe("job-one");
    } finally { globalThis.fetch = originalFetch; window.sessionStorage.clear(); }
  });
  it("keeps an uploaded photo visible after sign-in even if an old portrait exists", async () => {
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    window.sessionStorage.clear();
    window.sessionStorage.setItem("portrait-job:user:style:1", "previous-job");
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input); requests.push(url);
      if (url === "/api/credits") return Response.json({ available: 5, allowance: 5, reserved: 0, resetsAt: Date.UTC(2027, 0, 1) });
      if (url === "/api/generations" && init?.method === "POST") {
        expect((init.body as FormData).get("image")).toMatchObject({ name: "new-photo.jpg" });
        return Response.json({ id: "new-job" });
      }
      if (url.endsWith("/preview")) return new Response(new Blob(["watermarked"], { type: "image/webp" }));
      return Response.json({ status: "completed", styleId: 1, errorCode: null });
    }) as unknown as typeof fetch;
    try {
      const view = dom.render(<TestSignInWithPhoto />);
      const photo = new File([new Uint8Array([1, 2, 3])], "new-photo.jpg", { type: "image/jpeg" });
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [photo] } });
      dom.fireEvent.click(view.getByRole("button", { name: "Sign in" }));
      await view.findByText(/5 of 5 credits available/i);
      await view.findByAltText("Your uploaded reference portrait");
      expect(view.getByText("new-photo.jpg")).toBeDefined();
      expect(requests.some((url) => url.endsWith("/preview"))).toBe(false);
      dom.fireEvent.click(view.getByRole("button", { name: /create my profile picture/i }));
      await view.findByAltText(/with an Unordinary You watermark/i);
      expect(requests).toContain("/api/generations/new-job/preview");
    } finally { globalThis.fetch = originalFetch; window.sessionStorage.clear(); }
  });
  it("shows the monthly balance and prevents a new generation when no credits remain", async () => {
    const originalFetch = globalThis.fetch;
    window.sessionStorage.clear();
    globalThis.fetch = (async () => Response.json({ available: 0, allowance: 5, reserved: 0, resetsAt: Date.UTC(2027, 0, 1) })) as unknown as typeof fetch;
    try {
      const view = dom.render(<TestGeneration styleId={1} />);
      const photo = new File([new Uint8Array([1])], "photo.jpg", { type: "image/jpeg" });
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [photo] } });
      await view.findByText(/0 of 5 credits available/i);
      expect((view.getByRole("button", { name: /create my profile picture/i }) as HTMLButtonElement).disabled).toBe(true);
    } finally { globalThis.fetch = originalFetch; window.sessionStorage.clear(); }
  });

});

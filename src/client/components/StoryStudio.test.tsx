import { describe, expect, it, spyOn } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { StoryWorkspace } from "./StoryStudio";

const dom = useTestDom();
const getToken = async () => "test-token";
const selectedTheme = "A strange dream";

describe("Visualize your story", () => {
  it("offers sign-in in the landing header and displays the account after sign-in", () => {
    const signIn = (_prepare: () => Promise<void>, label: string) => <button type="button">{label}</button>;
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    expect(dom.within(view.getByRole("banner")).getByRole("button", { name: "Sign in" })).toBeDefined();
    view.rerender(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} isSignedIn account={<button>Account</button>} />);
    expect(dom.within(view.getByRole("banner")).getByRole("button", { name: "Account" })).toBeDefined();
    expect(view.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("moves through format, theme, story and photo, preserves draft on Back, then submits and opens the result screen", async () => {
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      if (String(url) === "/api/credits") return Response.json({ available: 4, allowance: 5, reserved: 1, resetsAt: Date.UTC(2027, 0, 1) });
      if (init?.method !== "POST") return Response.json({ jobs: [] });
      expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
      const body = init.body as FormData;
      expect(body.get("format")).toBe("motionStory");
      expect(body.get("mood")).toBe("clay-miniatures");
      expect(body.get("theme")).toBe(selectedTheme);
      expect(body.get("story")).toBe("🌙".repeat(30));
      expect((body.get("photo") as File).name).toBe("photo.jpg");
      return Response.json({ id: "created" }, { status: 202 });
    });
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      const click = (name: string | RegExp) => dom.fireEvent.click(view.getByRole("button", { name }));
      expect(view.queryByLabelText("Your story")).toBeNull();
      click(/motion story/i);
      expect(view.container.ownerDocument.activeElement).toBe(view.getByRole("heading", { name: "What’s the theme?" }));
      expect((view.getByRole("button", { name: "Skip" }) as HTMLButtonElement).disabled).toBe(false);
      click(selectedTheme);
      click("Continue");
      expect(view.getByRole("heading", { name: "Choose a visual mood" })).toBeDefined();
      expect(view.container.querySelector('img[src="/images/story/clay-miniatures.webp"]')).not.toBeNull();
      click("Warm & cinematic");
      expect(view.getByText("30–800 characters")).toBeDefined();
      const entry = view.getByLabelText("Your story");
      dom.fireEvent.input(entry, { target: { value: "🌙".repeat(801) } });
      expect((view.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
      dom.fireEvent.input(entry, { target: { value: "🌙".repeat(30) } });
      click("Back");
      click("Back");
      expect((view.getByLabelText(/Start with a short idea/) as HTMLInputElement).value).toBe(selectedTheme);
      click("Continue");
      click("Warm & cinematic");
      expect((view.getByLabelText("Your story") as HTMLTextAreaElement).value).toBe("🌙".repeat(30));
      click("Continue");
      const upload = view.getByLabelText("Upload a reference photo");
      dom.fireEvent.change(upload, { target: { files: [new File(["bad"], "bad.txt", { type: "text/plain" })] } });
      expect(view.getByRole("alert").textContent).toContain("Choose a JPG");
      dom.fireEvent.change(upload, { target: { files: [new File(["photo"], "photo.jpg", { type: "image/jpeg" })] } });
      await view.findByAltText("Your reference photo");
      click("Back");
      click("Continue");
      await view.findByAltText("Your reference photo");
      await view.findByText(/4 of 5 available · 1 reserved/);
      click("Create story");
      await view.findByRole("heading", { name: "Your story is taking shape" });
    } finally { fetchMock.mockRestore(); }
  });

  it("opens a private result from My stories and provides only the finished download", async () => {
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
      if (String(url).endsWith("/file")) return new Response("video", { headers: { "Content-Type": "video/mp4" } });
      return Response.json({ jobs: [{ id: "video", format: "motionStory", status: "ready" }] });
    });
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      dom.fireEvent.click(view.getByRole("button", { name: "My stories" }));
      dom.fireEvent.click(await view.findByRole("button", { name: "Open result" }));
      const download = await view.findByRole("link", { name: "Download MP4" });
      expect(download.getAttribute("download")).toBe("story.mp4");
      expect(download.getAttribute("href")).toBe(view.container.querySelector("video")!.getAttribute("src"));
      expect(view.queryByRole("link", { name: /frame/i })).toBeNull();
    } finally { fetchMock.mockRestore(); }
  });

  it("reads a finished comic page by page with balloons, keyboard and swipe, and still downloads the PDF", async () => {
    const urls: string[] = [];
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
      urls.push(String(url));
      if (String(url).endsWith("/file")) return new Response("pdf", { headers: { "Content-Type": "application/pdf" } });
      if (String(url).endsWith("/pages")) return Response.json({ format: "comicBook", title: "The Clock Station", language: "en", pages: [
        { kind: "cover" }, { kind: "comic", balloons: [{ panel: 2, side: "right", text: "Wait for me!" }] }, { kind: "comic", balloons: [] }] });
      if (/\/pages\/\d$/.test(String(url))) return new Response("png", { headers: { "Content-Type": "image/png" } });
      return Response.json({ jobs: [{ id: "comic", format: "comicBook", status: "ready" }] });
    });
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      dom.fireEvent.click(view.getByRole("button", { name: "My stories" }));
      dom.fireEvent.click(await view.findByRole("button", { name: "Open result" }));
      expect((await view.findByRole("link", { name: "Download PDF" })).getAttribute("download")).toBe("story.pdf");
      expect(view.container.querySelector("iframe")).toBeNull();
      expect(await view.findByRole("img", { name: "Cover of The Clock Station" })).toBeTruthy();
      expect(urls.filter(url => /\/pages\/\d$/.test(url))).toHaveLength(3);
      const previous = view.getByRole("button", { name: "Previous page" }) as HTMLButtonElement;
      expect(previous.disabled).toBe(true);
      expect(view.getByText(/1 of 3/)).toBeTruthy();
      dom.fireEvent.click(view.getByRole("button", { name: "Next page" }));
      const balloon = await view.findByText("Wait for me!");
      expect(balloon.className).toContain("right");
      expect((balloon as HTMLElement).style.top).toContain("35.33");
      const book = view.getByRole("region", { name: "The Clock Station" });
      dom.fireEvent.keyDown(book, { key: "ArrowRight" });
      expect(view.getByText(/3 of 3/)).toBeTruthy();
      expect((view.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
      dom.fireEvent.touchStart(book, { touches: [{ clientX: 50 }] });
      dom.fireEvent.touchEnd(book, { changedTouches: [{ clientX: 200 }] });
      expect(view.getByText(/2 of 3/)).toBeTruthy();
    } finally { fetchMock.mockRestore(); }
  });
});

import { beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { useTestDom } from "../../../test/dom";
import { storyFormats, type StoryFormat } from "../../shared/story";
import { readFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { StoryWorkspace } from "./StoryStudio";

const dom = useTestDom();
const getToken = async () => "test-token";
const selectedTheme = "A strange dream";
const url = () => window.location.pathname + window.location.search;
const pop = (href: string) => dom.act(() => { window.history.replaceState(null, "", href); window.dispatchEvent(new window.PopStateEvent("popstate")); });
const progress = (view: ReturnType<typeof dom.render>) => view.getByRole("list", { name: "Story progress" });
const jobsOnly = () => spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input =>
  String(input) === "/api/credits" ? Response.json({ available: 6, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } }) : Response.json({ jobs: [] }));
beforeAll(() => { Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() }); });
const motion = { calm: true };
beforeEach(() => {
  // Turns between steps have their own tests; everywhere else a step opens at once.
  motion.calm = true;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: motion.calm }) });
  window.history.replaceState(null, "", "/"); window.sessionStorage.clear();
});

describe("Visualize your story", () => {
  it("offers sign-in in the landing header and displays the account after sign-in", () => {
    const signIn = (_prepare: () => Promise<void>, label: string) => <button type="button">{label}</button>;
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    expect(dom.within(view.getByRole("banner")).getByRole("button", { name: "Sign in" })).toBeDefined();
    view.rerender(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} isSignedIn account={<button>Account</button>} />);
    expect(dom.within(view.getByRole("banner")).getByRole("button", { name: "Account" })).toBeDefined();
    expect(view.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("replaces the account skeleton once sign-in has loaded, and never shows it without Clerk keys", () => {
    const signIn = (_prepare: () => Promise<void>, label: string) => <button type="button">{label}</button>;
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} authLoading />);
    expect(view.getByRole("status", { name: "Loading account" })).toBeDefined();
    view.rerender(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    expect(view.queryByRole("status", { name: "Loading account" })).toBeNull();
    expect(dom.within(view.getByRole("banner")).getByRole("button", { name: "Sign in" })).toBeDefined();
    view.unmount();
    // Without Clerk keys the studio renders the workspace with no auth loading state at all.
    const keyless = dom.render(<StoryWorkspace getToken={async () => null} requestSignIn={(_prepare, label) => <button type="button" disabled>{label}</button>} />);
    expect(keyless.queryByRole("status", { name: "Loading account" })).toBeNull();
    expect(dom.within(keyless.getByRole("banner")).getByRole("button", { name: "Sign in" })).toBeDefined();
    expect(keyless.queryByRole("link", { name: /story studio/i })).toBeNull();
  });

  it("has a hero with the h1 and a link to each of two sections of the same system", () => {
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    expect(view.getAllByRole("heading", { level: 1 }).map(item => item.textContent)).toEqual(["Your ideas and photos, illustrated."]);
    expect(view.getByRole("link", { name: "Create a story" }).getAttribute("href")).toBe("#story");
    expect(view.getByRole("link", { name: "Create a portrait" }).getAttribute("href")).toBe("#portrait");
    expect(view.getAllByRole("heading", { level: 2 }).map(item => item.textContent)).toEqual(["Visualize your story.", "Create your portrait."]);
    for (const name of [/^Visualize your story/, /^Create your portrait/]) expect(dom.within(view.getByRole("region", { name })).getAllByRole("listitem")).toHaveLength(3);
  });

  it("links to the finished examples from the story section only", () => {
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    const link = view.getByRole("link", { name: "See finished examples" });
    expect(link.getAttribute("href")).toBe("/examples");
    expect(view.getByRole("region", { name: /^Visualize your story/ }).contains(link)).toBe(true);
  });

  it("shows every story format as one card with its picture, title and detail", () => {
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    const cards = [...view.container.querySelectorAll("button.landing-card")];
    expect(cards.map(card => card.querySelector("strong")?.textContent)).toEqual(["Comic book", "Children’s book", "Motion story"]);
    for (const card of cards) {
      expect(card.querySelector(".landing-card-picture > img")?.getAttribute("alt")).toBe("");
      expect(card.querySelector(".landing-card-detail")?.textContent).not.toBe("");
      expect(card.querySelector(".landing-card-arrow svg")?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("chooses the format on the landing page, changes it by going back there and moves through the steps in the URL with back/forward", () => {
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    expect(view.queryByRole("list", { name: "Story progress" })).toBeNull();
    dom.fireEvent.click(view.getByRole("button", { name: /comic book/i }));
    expect(url()).toBe("/story?format=comicBook&step=theme");
    expect(dom.within(progress(view)).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Theme", "Mood", "Story", "Photo", "Result"]);
    expect(progress(view).querySelector("[aria-current]")?.textContent).toBe("Theme");
    dom.fireEvent.click(view.getByRole("button", { name: "Back" }));
    dom.fireEvent.click(view.getByRole("button", { name: /motion story/i }));
    expect(url()).toBe("/story?format=motionStory&step=theme");
    dom.fireEvent.click(view.getByRole("button", { name: "Back" }));
    dom.fireEvent.click(view.getByRole("button", { name: /comic book/i }));
    dom.fireEvent.click(view.getByRole("button", { name: "Skip" }));
    expect(url()).toBe("/story?format=comicBook&step=mood");
    pop("/story?format=comicBook&step=theme");
    expect(view.getByRole("heading", { name: "What’s the theme?" })).toBeDefined();
    dom.fireEvent.click(view.getByRole("button", { name: "Skip" }));
    dom.fireEvent.click(view.getByRole("button", { name: "Back to Theme" }));
    expect(view.getByRole("heading", { name: "What’s the theme?" })).toBeDefined();
    expect(view.queryByRole("button", { name: "Back to Mood" })).toBeNull();
    dom.fireEvent.click(view.getByRole("button", { name: "Back" }));
    expect(url()).toBe("/");
    expect(view.getByRole("heading", { name: /Visualize your story/ })).toBeDefined();
    pop("/");
    expect(view.getByRole("heading", { name: /Visualize your story/ })).toBeDefined();
    pop("/story?format=comicBook&step=mood");
    expect(view.getByRole("heading", { name: "Choose a visual mood" })).toBeDefined();
  });

  for (const format of Object.keys(storyFormats) as StoryFormat[]) it(`shows every ${format} step in its own world with existing, decorative pictures`, () => {
    const pictures = (view: ReturnType<typeof dom.render>) => {
      const images = [...view.container.querySelectorAll("img")];
      expect(images.length).toBeGreaterThan(0);
      for (const image of images) {
        expect(image.getAttribute("alt")).toBe("");
        expect(existsSync(join(import.meta.dir, "../../../public", image.getAttribute("src")!))).toBe(true);
      }
      return images.map(image => image.getAttribute("src")!).join();
    };
    for (const [mood, label] of Object.entries(storyFormats[format].moods)) {
      window.history.replaceState(null, "", `/story?format=${format}&step=theme`);
      const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
      const click = (name: string) => dom.fireEvent.click(view.getByRole("button", { name }));
      expect(new Set(pictures(view).match(/themes\/[\w-]+/g)).size).toBe(4);
      click(selectedTheme);
      expect(view.getByRole("button", { name: selectedTheme }).getAttribute("aria-pressed")).toBe("true");
      expect((view.getByLabelText(/Start with a short idea/) as HTMLInputElement).value).toBe(selectedTheme);
      click("Continue");
      for (const other of Object.keys(storyFormats[format].moods)) expect(pictures(view)).toContain(`${other}-door.webp`);
      click(label);
      expect(view.getByRole("heading", { name: "Choose a visual mood" })).toBeDefined();
      expect(view.getAllByRole("button", { pressed: true }).map(item => item.textContent)).toEqual([label]);
      click("Continue");
      expect(pictures(view)).toContain(`/${mood}-`);
      dom.fireEvent.input(view.getByLabelText("Your story"), { target: { value: "A".repeat(60) } });
      click("Continue");
      pictures(view);
      expect(view.getByRole("heading", { name: format === "motionStory" ? "Who’s the star?" : "Who’s our hero?" })).toBeDefined();
      view.unmount();
    }
    window.history.replaceState(null, "", `/story?format=${format}&step=result&result=x`);
    pictures(dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />));
  });

  it("starts a line without ever overwriting what was written", () => {
    window.history.replaceState(null, "", "/story?format=comicBook&step=story");
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    const text = () => (view.getByLabelText("Your story") as HTMLTextAreaElement).value;
    dom.fireEvent.click(view.getByRole("button", { name: "Who’s there?" }));
    expect(text()).toBe("There was once ");
    dom.fireEvent.click(view.getByRole("button", { name: "What happens?" }));
    expect(text()).toBe("Suddenly, ");
    dom.fireEvent.input(view.getByLabelText("Your story"), { target: { value: "Suddenly, it rained." } });
    dom.fireEvent.click(view.getByRole("button", { name: "The ending" }));
    expect(text()).toBe("Suddenly, it rained.\nAnd in the end, ");
  });

  it("keeps the step being left out of reach during a turn, and honours a tap by finishing the turn", async () => {
    motion.calm = false;
    const animate = Object.getOwnPropertyDescriptor(window.Element.prototype, "animate")!;
    Object.defineProperty(window.Element.prototype, "animate", { configurable: true, value: () => ({ finished: new Promise(() => {}), cancel() {} }) });
    try {
      window.history.replaceState(null, "", "/story?format=motionStory&step=theme");
      const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
      dom.fireEvent.click(view.getByRole("button", { name: "Skip" }));
      const layers = () => [...view.container.querySelectorAll<HTMLElement>("[data-layer]")].map(layer => [layer.dataset.layer, layer.hasAttribute("inert")]);
      expect(layers()).toEqual([["1", true], ["2", false]]);
      expect(view.container.ownerDocument.activeElement).toBe(view.getByRole("heading", { name: "Choose a visual mood" }));
      const later = spyOn(performance, "now").mockReturnValue(performance.now() + 350);
      window.document.elementFromPoint = () => null as never;
      dom.fireEvent.pointerDown(view.getByRole("button", { name: "Continue" }));
      later.mockRestore();
      expect(layers()).toEqual([["2", false]]);
    } finally { Object.defineProperty(window.Element.prototype, "animate", animate); }
  });

  it("opens deep links with a preselected format, keeps steps that need a story on the story step, and returns home without a format", () => {
    window.history.replaceState(null, "", "/story?format=childrensBook");
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    expect(view.getByRole("heading", { name: "What’s the theme?" })).toBeDefined();
    expect(url()).toBe("/story?format=childrensBook&step=theme");
    view.unmount();
    window.history.replaceState(null, "", "/story?format=childrensBook&step=photo");
    const clamped = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    expect(clamped.getByRole("heading", { name: "Tell your story" })).toBeDefined();
    expect(url()).toBe("/story?format=childrensBook&step=story");
    clamped.unmount();
    window.history.replaceState(null, "", "/story?format=poster&step=mood");
    const invalid = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} />);
    expect(invalid.getByRole("heading", { name: /Visualize your story/ })).toBeDefined();
    expect(url()).toBe("/");
  });

  it("links signed-in users to My creations and addresses results in the URL", async () => {
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => {
      if (String(input).endsWith("/file")) return new Response("video", { headers: { "Content-Type": "video/mp4" } });
      if (String(input) === "/api/credits") return Response.json({ available: 6, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      return Response.json({ jobs: [{ id: "video", format: "motionStory", status: "ready", createdAt: Date.now() }] });
    });
    try {
      window.history.replaceState(null, "", "/story?format=motionStory&step=result&result=video");
      const deep = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      expect(await deep.findByRole("link", { name: "Download MP4" })).toBeDefined();
      const link = deep.getByRole("link", { name: "My creations" });
      expect(link.getAttribute("href")).toBe("/library");
      expect(deep.queryByRole("button", { name: /My stories|Back to studio/ })).toBeNull();
      deep.unmount();
      const signedOut = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={(_prepare, label) => <button type="button">{label}</button>} />);
      expect(signedOut.queryByRole("link", { name: "My creations" })).toBeNull();
      expect(signedOut.getByRole("heading", { name: "Sign in to see your story" })).toBeDefined();
    } finally { fetchMock.mockRestore(); }
  });

  it("saves every choice and the photo before sign-in and restores the same step after it, then discards the draft", async () => {
    window.history.replaceState(null, "", "/story?format=comicBook&step=theme");
    const signIn = (prepare: () => Promise<void>, label: string) => <button type="button" onClick={() => void prepare()}>{label}</button>;
    const first = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    const click = (name: string | RegExp) => dom.fireEvent.click(first.getByRole("button", { name }));
    click(selectedTheme); click("Continue"); click("Bold & playful"); click("Continue");
    dom.fireEvent.input(first.getByLabelText("Your story"), { target: { value: "A".repeat(60) } });
    click("Continue");
    dom.fireEvent.change(first.getByLabelText("Upload a reference photo"), { target: { files: [new File(["photo"], "photo.jpg", { type: "image/jpeg" })] } });
    expect(url()).toBe("/story?format=comicBook&step=photo");
    click("Sign in to create");
    await dom.waitFor(async () => expect((await readFlowDraft("story"))?.step).toBe("photo"));
    first.unmount();
    const fetchMock = jobsOnly();
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      expect(await view.findByAltText("Your reference photo")).toBeDefined();
      expect(view.getByRole("heading", { name: "Who’s our hero?" })).toBeDefined();
      expect(url()).toBe("/story?format=comicBook&step=photo");
      dom.fireEvent.click(view.getByRole("button", { name: "Back" }));
      expect((view.getByLabelText("Your story") as HTMLTextAreaElement).value).toBe("A".repeat(60));
      await dom.waitFor(async () => expect(await readFlowDraft("story")).toBeNull());
    } finally { fetchMock.mockRestore(); }
  });

  it("does not restore a draft after the account changes", async () => {
    window.history.replaceState(null, "", "/story?format=comicBook&step=theme");
    await saveFlowDraft("story", { step: "theme", values: { format: "comicBook", mood: "newsprint-pop", theme: "Someone else’s idea", story: "" }, photo: null });
    const fetchMock = jobsOnly();
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      await dom.waitFor(async () => expect(await readFlowDraft("story")).toBeNull());
      expect((view.getByLabelText(/Start with a short idea/) as HTMLInputElement).value).toBe("");
    } finally { fetchMock.mockRestore(); }
  });

  it("moves through format, theme, story and photo, preserves draft on Back, then submits and opens the result screen", async () => {
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      if (String(url) === "/api/credits") return Response.json({ available: 6, allowance: 10, reserved: 1, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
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
      click("Warm & cinematic");
      click("Continue");
      expect(view.getByText("30 more to go")).toBeDefined();
      const entry = view.getByLabelText("Your story");
      dom.fireEvent.input(entry, { target: { value: "🌙".repeat(801) } });
      expect((view.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
      expect(view.getByText("1 too many")).toBeDefined();
      dom.fireEvent.input(entry, { target: { value: "🌙".repeat(30) } });
      click("Back");
      click("Back");
      expect((view.getByLabelText(/Start with a short idea/) as HTMLInputElement).value).toBe(selectedTheme);
      click("Continue");
      expect(view.getByRole("button", { name: "Warm & cinematic" }).getAttribute("aria-pressed")).toBe("true");
      click("Continue");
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
      await view.findByText(/6 of 10 available · 1 reserved/);
      click("Create story");
      await view.findByRole("heading", { name: "Your story is taking shape" });
      expect(view.container.querySelector('img[src^="/images/story/adventure/clay-miniatures-"]')).not.toBeNull();
      expect(view.queryByRole("button", { name: /^Back/ })).toBeNull();
      expect(view.getByRole("link", { name: "See finished stories" }).getAttribute("href")).toBe("/examples");
    } finally { fetchMock.mockRestore(); }
  });

  it("never shows an input step while a result deep link waits for sign-in or its job, and reports a missing story", async () => {
    const href = "/story?format=motionStory&step=result&result=gone";
    const noInput = (view: ReturnType<typeof dom.render>) => {
      expect(view.queryByLabelText(/photo/i)).toBeNull();
      expect(view.queryByText(/Add your reference|Your portrait is being drawn|taking shape/)).toBeNull();
      expect(url()).toBe(href);
    };
    window.history.replaceState(null, "", href);
    const loading = dom.render(<StoryWorkspace getToken={getToken} authLoading restoreDraft={false} />);
    noInput(loading);
    expect(loading.getByRole("heading", { name: "Opening your story…" })).toBeDefined();
    loading.unmount();
    let release!: (response: Response) => void;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => {
      if (String(input) === "/api/credits") return Response.json({ available: 6, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      if (String(input) === "/api/stories/gone") return Response.json({ error: "not_found" }, { status: 404 });
      return new Promise<Response>(resolve => { release = resolve; });
    });
    try {
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      noInput(view);
      expect(view.getByRole("heading", { name: "Opening your story…" })).toBeDefined();
      await dom.waitFor(() => expect(release).toBeDefined());
      await dom.act(async () => { release(Response.json({ jobs: [] })); });
      expect(await view.findByRole("heading", { name: "We couldn’t find this story" })).toBeDefined();
      expect(view.getByRole("link", { name: "Go to My creations" }).getAttribute("href")).toBe("/library");
      noInput(view);
    } finally { fetchMock.mockRestore(); }
  });

  it("opens a story that is older than the listed page, keeps following it, and tells a failed lookup from a missing story", async () => {
    let answer = () => new Response("down", { status: 503 });
    const lookups: string[] = [];
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (input, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
      if (String(input) === "/api/stories") return Response.json({ jobs: [{ id: "newer", format: "comicBook", status: "ready" }], nextCursor: "more" });
      if (String(input) === "/api/stories/older") { lookups.push("older"); return answer(); }
      return new Response("video", { headers: { "Content-Type": "video/mp4" } });
    });
    try {
      window.history.replaceState(null, "", "/story?format=motionStory&step=result&result=older");
      const broken = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      await dom.waitFor(() => expect(lookups).toHaveLength(1));
      expect(broken.getByRole("heading", { name: "Opening your story…" })).toBeDefined();
      broken.unmount();
      answer = () => Response.json({ job: { id: "older", format: "motionStory", status: "ready", storyPreview: "An old boat." } });
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      expect(await view.findByRole("link", { name: "Download MP4" })).toBeDefined();
      expect(view.getByText("An old boat.")).toBeDefined();
      expect(view.queryByRole("heading", { name: "We couldn’t find this story" })).toBeNull();
    } finally { fetchMock.mockRestore(); }
  });

  it("opens a private result from its URL and provides only the finished download", async () => {
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
      if (String(url).endsWith("/file")) return new Response("video", { headers: { "Content-Type": "video/mp4" } });
      return Response.json({ jobs: [{ id: "video", format: "motionStory", status: "ready" }] });
    });
    try {
      window.history.replaceState(null, "", "/story?format=motionStory&step=result&result=video");
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      const download = await view.findByRole("link", { name: "Download MP4" });
      expect(download.getAttribute("download")).toBe("story.mp4");
      expect(download.getAttribute("href")).toBe(view.container.querySelector("video")!.getAttribute("src"));
      expect(view.queryByRole("link", { name: /frame/i })).toBeNull();
      expect(view.container.querySelector('img[src*="/adventure/"]')).toBeNull();
    } finally { fetchMock.mockRestore(); }
  });

  describe("details of an opened story", () => {
    const summary = "Grandma’s boat <b>floated</b> away.";
    const open = async (job: Record<string, unknown>, heading: string) => {
      const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input =>
        String(input) === "/api/stories" ? Response.json({ jobs: [{ id: "opened", format: "motionStory", ...job }] }) : new Response("video", { headers: { "Content-Type": "video/mp4" } }));
      window.history.replaceState(null, "", "/story?format=motionStory&step=result&result=opened");
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      await view.findByRole("heading", { name: heading });
      return { view, close: () => { view.unmount(); fetchMock.mockRestore(); } };
    };

    it("shows mood, photo, theme and summary as plain text, with Show more only when the summary is cut off", async () => {
      const prototype = window.HTMLElement.prototype;
      let full = 60;
      Object.defineProperty(prototype, "scrollHeight", { configurable: true, get: () => full });
      Object.defineProperty(prototype, "clientHeight", { configurable: true, get: () => 60 });
      const job = { status: "ready", mood: "clay-miniatures", hasPhoto: true, theme: selectedTheme, storyPreview: summary };
      try {
        const short = await open(job, "Your story is ready");
        expect(short.view.getByText("Warm & cinematic · With photo")).toBeDefined();
        expect(short.view.getByText(selectedTheme)).toBeDefined();
        expect(short.view.getByText(summary)).toBeDefined();
        expect(short.view.queryByRole("button", { name: "Show more" })).toBeNull();
        short.close();
        full = 200;
        const long = await open(job, "Your story is ready");
        const more = long.view.getByRole("button", { name: "Show more" });
        expect(more.getAttribute("aria-expanded")).toBe("false");
        expect(long.view.getByText(summary).id).toBe(more.getAttribute("aria-controls")!);
        dom.fireEvent.click(more);
        expect(long.view.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
        long.close();
      } finally {
        Reflect.deleteProperty(prototype, "scrollHeight");
        Reflect.deleteProperty(prototype, "clientHeight");
      }
    });

    it("shows what a failed older story still has, and nothing without data or while in progress", async () => {
      const partial = await open({ status: "failed", mood: "retired-mood", hasPhoto: null, theme: null, storyPreview: summary }, "Your story couldn’t be completed");
      expect(partial.view.container.querySelector(".studio-details")?.textContent).toBe(summary);
      partial.close();
      for (const [job, heading] of [[{ status: "ready" }, "Your story is ready"], [{ status: "processing", mood: "clay-miniatures", theme: selectedTheme, storyPreview: summary }, "Your story is taking shape"]] as const) {
        const { view, close } = await open(job, heading);
        expect(view.container.querySelector(".studio-details")).toBeNull();
        close();
      }
    });
  });

  it("prints a finished children's book into the open book, with the download beside its cover", async () => {
    let broken = false;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async url => {
      if (String(url).endsWith("/file")) return new Response("pdf", { headers: { "Content-Type": "application/pdf" } });
      if (String(url).endsWith("/pages")) return broken ? new Response("down", { status: 503 }) : Response.json({ format: "childrensBook", title: "The Milk Shop", language: "en", pages: [
        { kind: "cover" }, { kind: "book", text: "A cow sat at the till." }, { kind: "book", text: "Milk, she said." }] });
      if (/\/pages\/\d$/.test(String(url))) return new Response("png", { headers: { "Content-Type": "image/png" } });
      return Response.json({ jobs: [{ id: "book", format: "childrensBook", status: "ready" }] });
    });
    try {
      window.history.replaceState(null, "", "/story?format=childrensBook&step=result&result=book");
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      expect(await view.findByRole("img", { name: "Cover of The Milk Shop" })).toBeTruthy();
      expect(view.getByRole("link", { name: "Download PDF" })).toBeTruthy();
      dom.fireEvent.click(view.getByRole("button", { name: "Open the book" }));
      expect(await view.findByText("A cow sat at the till.")).toBeTruthy();
      expect(view.getByRole("img", { name: "Illustration for page 1" })).toBeTruthy();
      expect(view.queryByRole("link", { name: "Download PDF" })).toBeNull();
      dom.fireEvent.keyDown(document.body, { key: "ArrowRight" });
      expect(await view.findByText("Milk, she said.")).toBeTruthy();
      expect(view.queryByRole("button", { name: "Next page" })).toBeNull();
      dom.fireEvent.keyDown(document.body, { key: "ArrowRight" });
      dom.fireEvent.click(view.getByRole("button", { name: "Previous page" }));
      expect(await view.findByText("A cow sat at the till.")).toBeTruthy();
      dom.fireEvent.click(view.getByRole("button", { name: "Next page" }));
      dom.fireEvent.click(await view.findByRole("button", { name: "To the cover" }));
      expect(await view.findByRole("link", { name: "Download PDF" })).toBeTruthy();
      view.unmount();
      broken = true;
      const failing = dom.render(<StoryWorkspace getToken={getToken} isSignedIn restoreDraft={false} />);
      expect(await failing.findByText(/pages could not load/)).toBeTruthy();
      expect(failing.getByRole("link", { name: "Download PDF" })).toBeTruthy();
    } finally { fetchMock.mockRestore(); }
  });

  it("reads a finished comic page by page with balloons, keyboard and swipe, and still downloads the PDF", async () => {
    const urls: string[] = [];
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (url, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
      urls.push(String(url));
      if (String(url).endsWith("/file")) return new Response("pdf", { headers: { "Content-Type": "application/pdf" } });
      if (String(url).endsWith("/pages")) return Response.json({ format: "comicBook", title: "The Clock Station", language: "en", pages: [
        { kind: "cover" }, { kind: "comic", balloons: [{ panel: 2, side: "right", text: "Wait for me!", outside: true }] }, { kind: "comic", balloons: [
          { panel: 1, side: "left", text: "Here!", at: .25 }, { panel: 1, side: "right", text: "Where?", at: .75 }, { panel: 2, side: "right", text: "Inside!", at: .9, hidden: true }, { panel: 3, side: "left", text: "Old." }] }] });
      if (/\/pages\/\d$/.test(String(url))) return new Response("png", { headers: { "Content-Type": "image/png" } });
      return Response.json({ jobs: [{ id: "comic", format: "comicBook", status: "ready" }] });
    });
    try {
      window.history.replaceState(null, "", "/story?format=comicBook&step=result&result=comic");
      const view = dom.render(<StoryWorkspace getToken={getToken} isSignedIn />);
      expect((await view.findByRole("link", { name: "Download PDF" })).getAttribute("download")).toBe("story.pdf");
      expect(view.container.querySelector("iframe")).toBeNull();
      expect(await view.findByRole("img", { name: "Cover of The Clock Station" })).toBeTruthy();
      expect(urls.filter(url => /\/pages\/\d$/.test(url))).toHaveLength(3);
      const previous = view.getByRole("button", { name: "Previous page" }) as HTMLButtonElement;
      expect(previous.disabled).toBe(true);
      expect(view.getByText(/1 of 3/)).toBeTruthy();
      dom.fireEvent.click(view.getByRole("button", { name: "Next page" }));
      const balloon = await view.findByText("Wait for me!");
      expect(balloon.className).toContain("right outside");
      expect(balloon.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      expect((balloon as HTMLElement).style.top).toContain("32.63");
      const book = view.getByRole("region", { name: "The Clock Station" });
      dom.fireEvent.keyDown(book, { key: "ArrowRight" });
      expect(view.getByText(/3 of 3/)).toBeTruthy();
      const tail = async (text: string) => { const item = await view.findByText(text) as HTMLElement; return [item.className.replace("viewer-balloon ", ""), item.style.getPropertyValue("--at"), item.style.getPropertyValue("--lean")]; };
      expect(await tail("Here!")).toEqual(["left aimed", "25", "1"]);
      expect(await tail("Where?")).toEqual(["right aimed", "25", "1"]);
      expect(await tail("Inside!")).toEqual(["right hidden-voice aimed", "10", ""]);
      expect(await tail("Old.")).toEqual(["left", "", ""]);
      expect((view.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
      dom.fireEvent.touchStart(book, { touches: [{ clientX: 50 }] });
      dom.fireEvent.touchEnd(book, { changedTouches: [{ clientX: 200 }] });
      expect(view.getByText(/2 of 3/)).toBeTruthy();
    } finally { fetchMock.mockRestore(); }
  });
});

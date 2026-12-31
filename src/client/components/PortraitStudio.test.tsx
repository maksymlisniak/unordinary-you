import { beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { useTestDom } from "../../../test/dom";
import { portraitStyles } from "../../shared/portrait";
import { privatePortraitPrompts } from "../../../test/portrait-prompts";
import { readFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { PortraitWorkspace } from "./PortraitStudio";
import { StoryWorkspace } from "./StoryStudio";

const dom = useTestDom();
const getToken = async () => "test-token";
const styles = [...portraitStyles.map((style, index) => ({ id: index + 11, slug: style.slug, name: style.name, description: style.description, sortOrder: index + 1, isActive: true })),
  { id: 99, slug: "unknown-style", name: "Unknown", description: "Not in the public catalogue.", sortOrder: 9, isActive: true }];
const signIn = (prepare: () => Promise<void>, label: string) => <button type="button" onClick={() => void prepare()}>{label}</button>;
const currentStep = (view: ReturnType<typeof dom.render>) => view.getByRole("list", { name: "Portrait progress" }).querySelector("[aria-current]")?.textContent;
const chosen = (view: ReturnType<typeof dom.render>) => (view.getAllByRole("radio") as HTMLInputElement[]).find(radio => radio.checked)?.getAttribute("aria-label");
const url = () => window.location.pathname + window.location.search;
const pop = (href: string) => dom.act(() => { window.history.replaceState(null, "", href); window.dispatchEvent(new window.PopStateEvent("popstate")); });
// Reduced motion: the drawing on the easel is skipped, because the test DOM never finishes an animation.
beforeAll(() => { window.matchMedia = ((media: string) => ({ media, matches: media.includes("reduce") })) as typeof window.matchMedia; });
beforeAll(() => { Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() }); });
beforeEach(() => { window.sessionStorage.clear(); });

describe("portrait flow", () => {
  it("opens at the Photo step for a style chosen on the landing page, with that style chosen in the picker", () => {
    window.history.replaceState(null, "", "/portrait?style=paper-cut-collage");
    const view = dom.render(<PortraitWorkspace getToken={getToken} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    expect(currentStep(view)).toBe("Photo");
    expect(dom.within(view.getByRole("list", { name: "Portrait progress" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Photo", "Result"]);
    expect(view.getAllByRole("radio").map(radio => radio.getAttribute("aria-label"))).toEqual(portraitStyles.map(style => style.name));
    expect(chosen(view)).toBe("Paper Cut Collage");
    expect(view.getByAltText("Example of a Paper Cut Collage portrait")).toBeDefined();
    expect(url()).toBe("/portrait?style=paper-cut-collage&step=photo");
    expect(view.queryByText("Unknown")).toBeNull();
    expect(view.queryByRole("link", { name: /story studio/i })).toBeNull();
    for (const prompt of privatePortraitPrompts) expect(dom.document.body.innerHTML).not.toContain(prompt.slice(0, 40));
  });

  it("returns to the landing portrait section without a catalogue style", () => {
    for (const href of ["/portrait", "/portrait?style=unknown-style"]) {
      window.history.replaceState(null, "", href);
      const replace = spyOn(window.location, "replace").mockImplementation(() => {});
      try {
        const view = dom.render(<PortraitWorkspace getToken={getToken} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
        expect(replace).toHaveBeenCalledWith("/#portrait");
        expect(view.queryByRole("list", { name: "Portrait progress" })).toBeNull();
        view.unmount();
      } finally { replace.mockRestore(); }
    }
  });

  it("submits the chosen style and photo, addresses the result in the URL, and follows back/forward", async () => {
    window.history.replaceState(null, "", "/portrait?style=crayon&step=photo");
    let posted: FormData | undefined;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (input, init) => {
      if (String(input) === "/api/credits") return Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      if (init?.method === "POST") { posted = init.body as FormData; return Response.json({ id: "job-1" }, { status: 202 }); }
      return Response.json({ status: "processing", styleId: 13, errorCode: null });
    });
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn account={<button>Account</button>} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
      expect(await view.findByText("Uses 1 credit. You have 3 of 10. Refreshes Jan 1.")).toBeDefined();
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
      dom.fireEvent.click(view.getByRole("button", { name: /Create my portrait/ }));
      await view.findByRole("heading", { name: "We’re colouring you in" });
      expect(currentStep(view)).toBe("Result");
      expect(posted?.get("styleId")).toBe("13");
      expect((posted?.get("image") as File).name).toBe("me.png");
      await dom.waitFor(() => expect(url()).toBe("/portrait?style=crayon&step=result&result=job-1"));
      pop("/portrait?style=doodle-you&step=photo");
      expect(currentStep(view)).toBe("Photo");
      expect(chosen(view)).toBe("Doodle You");
      pop("/portrait?style=crayon&step=result&result=job-1");
      await view.findByRole("heading", { name: "We’re colouring you in" });
      expect(currentStep(view)).toBe("Result");
    } finally { fetchMock.mockRestore(); }
  });

  it("shows the Result step while the photo is still being sent, and returns to Photo if sending fails", async () => {
    window.history.replaceState(null, "", "/portrait?style=crayon&step=photo");
    let respond!: (response: Response) => void;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "POST") return new Promise<Response>(resolve => { respond = resolve; });
      return Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
    });
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
      await view.findByText(/You have 3 of 10/);
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
      dom.fireEvent.click(view.getByRole("button", { name: /Create my portrait/ }));
      await dom.waitFor(() => expect(respond).toBeDefined());
      expect(view.getByRole("heading", { name: "We’re colouring you in" })).toBeDefined();
      expect(currentStep(view)).toBe("Result");
      expect(url()).toBe("/portrait?style=crayon&step=photo");
      await dom.act(async () => { respond(new Response(null, { status: 503 })); });
      expect((await view.findByRole("alert")).textContent).toContain("We couldn't start your portrait");
      await dom.waitFor(() => expect(currentStep(view)).toBe("Photo"));
      expect(url()).toBe("/portrait?style=crayon&step=photo");
    } finally { fetchMock.mockRestore(); }
  });

  it("opens a result addressed by a deep link", async () => {
    window.history.replaceState(null, "", "/portrait?style=crayon&step=result&result=job-7");
    const requests: string[] = [];
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => {
      requests.push(String(input));
      if (String(input) === "/api/credits") return Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      return Response.json({ status: "processing", styleId: 13, errorCode: null });
    });
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
      await view.findByRole("heading", { name: "We’re colouring you in" });
      expect(requests).toContain("/api/generations/job-7");
      expect(currentStep(view)).toBe("Result");
    } finally { fetchMock.mockRestore(); }
  });

  it("never shows the upload step while a result deep link waits for sign-in or its job", async () => {
    const href = "/portrait?style=crayon&step=result&result=job-8";
    const noUpload = (view: ReturnType<typeof dom.render>) => {
      expect(view.queryByRole("button", { name: /Add your photo/ })).toBeNull();
      expect(view.queryAllByRole("radio")).toEqual([]);
      expect(currentStep(view)).toBe("Result");
      expect(url()).toBe(href);
    };
    window.history.replaceState(null, "", href);
    const loading = dom.render(<PortraitWorkspace getToken={getToken} authLoading initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    noUpload(loading);
    expect(loading.getByRole("heading", { name: "Opening your portrait…" })).toBeDefined();
    loading.unmount();
    const signedOut = dom.render(<PortraitWorkspace getToken={getToken} isSignedIn={false} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    noUpload(signedOut);
    expect(signedOut.getByRole("heading", { name: "Sign in to see your portrait" })).toBeDefined();
    signedOut.unmount();
    let release!: (response: Response) => void;
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => {
      if (String(input) === "/api/credits") return Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      return new Promise<Response>(resolve => { release = resolve; });
    });
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
      noUpload(view);
      expect(view.getByRole("img", { name: "Loading your portrait" })).toBeDefined();
      await dom.waitFor(() => expect(release).toBeDefined());
      noUpload(view);
      await dom.act(async () => { release(Response.json({ error: "not_found" }, { status: 404 })); });
      expect(await view.findByRole("heading", { name: "We couldn’t find this portrait" })).toBeDefined();
      expect(view.getByRole("link", { name: "Go to My creations" }).getAttribute("href")).toBe("/library");
      noUpload(view);
    } finally { fetchMock.mockRestore(); }
  });

  it("saves the style and photo before sign-in, restores both after it, then discards the draft", async () => {
    window.history.replaceState(null, "", "/portrait?style=crayon&step=photo");
    const first = dom.render(<PortraitWorkspace getToken={getToken} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    dom.fireEvent.change(first.getByLabelText("Upload reference portrait"), { target: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
    dom.fireEvent.click(first.getByRole("button", { name: "Sign in to create" }));
    await dom.waitFor(async () => expect((await readFlowDraft("portrait"))?.values).toEqual({ style: "crayon" }));
    first.unmount();
    // The sign-in redirect returns to the same URL in a fresh page.
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async () => Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } }));
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn initialStyles={styles} requestSignIn={signIn} />);
      expect(await view.findByAltText("Your uploaded reference portrait")).toBeDefined();
      expect(currentStep(view)).toBe("Photo");
      expect(url()).toBe("/portrait?style=crayon&step=photo");
      await dom.waitFor(async () => expect(await readFlowDraft("portrait")).toBeNull());
    } finally { fetchMock.mockRestore(); }
  });

  it("does not restore a draft after the account changes", async () => {
    window.history.replaceState(null, "", "/portrait?style=crayon&step=photo");
    await saveFlowDraft("portrait", { step: "photo", values: { style: "crayon" }, photo: new File(["photo"], "someone-else.png", { type: "image/png" }) });
    const fetchMock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async () => Response.json({ available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } }));
    try {
      const view = dom.render(<PortraitWorkspace getToken={getToken} userId="other" isSignedIn initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
      await dom.waitFor(async () => expect(await readFlowDraft("portrait")).toBeNull());
      expect(view.queryByAltText("Your uploaded reference portrait")).toBeNull();
    } finally { fetchMock.mockRestore(); }
  });
});

describe("portrait scene", () => {
  type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
  const balance = { available: 3, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 2, comicBook: 5, childrensBook: 4, motionStory: 6 } };
  const job = (status: string, styleId = 13, errorCode: string | null = null) => Response.json({ status, styleId, errorCode });
  async function withApi(handler: Handler, run: (requests: string[]) => Promise<void>) {
    const requests: string[] = [];
    const mock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      requests.push(`${init?.method ?? "GET"} ${path}`);
      return await handler(path, init) ?? (path === "/api/credits" ? Response.json(balance) : path.endsWith("/preview") ? new Response(new Blob(["art"], { type: "image/webp" })) : new Response(null, { status: 404 }));
    });
    try { await run(requests); } finally { mock.mockRestore(); }
  }
  const open = (href: string, props: Partial<Parameters<typeof PortraitWorkspace>[0]> = {}) => {
    window.history.replaceState(null, "", href);
    return dom.render(<PortraitWorkspace getToken={getToken} userId="user" isSignedIn account={<button>Account</button>} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} {...props} />);
  };
  const photoStep = "/portrait?style=crayon&step=photo";
  const addPhoto = (view: ReturnType<typeof dom.render>, file = new File(["photo"], "me.png", { type: "image/png" })) => dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [file] } });
  const create = (view: ReturnType<typeof dom.render>) => view.getByRole("button", { name: /Create my portrait/ }) as HTMLButtonElement;

  it("changes the example with the style, keeps the photo, and keeps the style in the address without filling the history", async () => {
    await withApi(() => undefined, async () => {
      const view = open(photoStep);
      const entries = window.history.length;
      dom.fireEvent.click(view.getByRole("radio", { name: "Doodle You" }));
      expect(view.getByAltText("Example of a Doodle You portrait")).toBeDefined();
      expect(view.getByText("Example")).toBeDefined();
      expect(url()).toBe("/portrait?style=doodle-you&step=photo");
      addPhoto(view);
      expect(view.getByRole("heading", { name: "Looking good" })).toBeDefined();
      expect(view.queryByText("Example")).toBeNull();
      const photo = view.getByAltText("Your uploaded reference portrait").getAttribute("src");
      dom.fireEvent.click(view.getByRole("radio", { name: "Paper Cut Collage" }));
      expect(view.getByAltText("Your uploaded reference portrait").getAttribute("src")).toBe(photo);
      expect(url()).toBe("/portrait?style=paper-cut-collage&step=photo");
      expect(window.history.length).toBe(entries);
    });
  });

  it("offers the photo first and creating next; the photo can be changed, dropped and removed, and bad files are explained", async () => {
    await withApi(() => undefined, async () => {
      const view = open(photoStep);
      await view.findByText("Uses 2 credits. You have 3 of 10. Refreshes Jan 1.");
      expect(view.getAllByRole("button", { name: "Add your photo" })).toHaveLength(2);
      expect(view.queryByRole("button", { name: /Create my portrait/ })).toBeNull();
      addPhoto(view, new File(["x"], "notes.txt", { type: "text/plain" }));
      expect(view.getByRole("alert").textContent).toBe("Please choose a PNG, JPG, or WebP portrait image.");
      addPhoto(view, new File([new Uint8Array(15 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" }));
      expect(view.getByRole("alert").textContent).toBe("Image must be 15 MB or smaller.");
      dom.fireEvent.drop(view.getByRole("main"), { dataTransfer: { files: [new File(["photo"], "me.webp", { type: "image/webp" })] } });
      expect(view.queryByRole("alert")).toBeNull();
      expect(view.getByRole("button", { name: "Change photo" })).toBeDefined();
      expect(create(view).disabled).toBe(false);
      dom.fireEvent.click(view.getByRole("button", { name: "Remove photo" }));
      expect(view.queryByAltText("Your uploaded reference portrait")).toBeNull();
      expect(view.getAllByRole("button", { name: "Add your photo" })).toHaveLength(2);
    });
  });

  it("explains missing credits, a balance that cannot be read, and a refused request", async () => {
    let available = 1, broken = true, posts = 0;
    await withApi((path, init) => {
      if (init?.method === "POST") { posts++; return new Response(null, { status: 402 }); }
      return path === "/api/credits" ? broken ? new Response(null, { status: 500 }) : Response.json({ ...balance, available, reserved: 1 }) : undefined;
    }, async () => {
      const view = open(photoStep);
      addPhoto(view);
      await view.findByText(/Credits are unavailable/);
      expect(create(view).disabled).toBe(true);
      broken = false;
      dom.fireEvent.click(view.getByRole("button", { name: "Try again" }));
      expect((await view.findByText(/A portrait uses 2 credits, you have 1\. 1 reserved\. Refreshes Jan 1\./)).textContent).toContain("Not enough credits.");
      expect(create(view).disabled).toBe(true);
      view.unmount();
      available = 3;
      const again = open(photoStep);
      addPhoto(again);
      await again.findByText(/You have 3 of 10/);
      dom.fireEvent.click(create(again));
      expect((await again.findByRole("alert")).textContent).toBe("You don’t have enough credits for this portrait.");
      expect(again.getByAltText("Your uploaded reference portrait")).toBeDefined();
      expect(posts).toBe(1);
    });
  });

  it("only promises that leaving is safe once the photo has been sent, then shows the portrait with its download", async () => {
    let send!: (response: Response) => void, status = "processing";
    await withApi((path, init) => init?.method === "POST" ? new Promise<Response>(resolve => { send = resolve; }) : path === "/api/generations/job-1" ? job(status) : undefined, async requests => {
      const view = open(photoStep);
      addPhoto(view);
      await view.findByText(/You have 3 of 10/);
      dom.fireEvent.click(create(view));
      expect(view.getByText("Sending your photo. Please keep this page open for a moment.")).toBeDefined();
      expect(view.queryByText(/leave and come back/)).toBeNull();
      expect(view.queryByText(/%/)).toBeNull();
      expect(dom.document.activeElement).toBe(view.getByRole("heading", { name: "We’re colouring you in" }));
      await dom.waitFor(() => expect(send).toBeDefined());
      status = "completed";
      await dom.act(async () => { send(Response.json({ id: "job-1" }, { status: 202 })); });
      const portrait = await view.findByAltText(/with an Unordinary You watermark/);
      expect(view.getByRole("heading", { name: "There you are" })).toBeDefined();
      const download = view.getByRole("link", { name: /Download portrait/ });
      expect(download.getAttribute("href")).toBe(portrait.getAttribute("src"));
      expect(download.getAttribute("download")).toBe("unordinary-you-portrait.webp");
      expect(view.queryByText("Example")).toBeNull();
      expect(view.getByRole("link", { name: "My creations" }).getAttribute("href")).toBe("/library");
      expect(view.getByRole("button", { name: "Account" })).toBeDefined();
      expect(requests.filter(request => request.startsWith("POST"))).toHaveLength(1);
    });
  });

  it("makes another without losing or repeating the first: the photo stays, a new request gets a new key, and Back reopens the portrait", async () => {
    const keys: (string | null)[] = [];
    await withApi((path, init) => {
      if (init?.method === "POST") { keys.push(new Headers(init.headers).get("Idempotency-Key")); return Response.json({ id: `job-${keys.length}` }, { status: 202 }); }
      return /\/job-\d$/.test(path) ? job("completed") : undefined;
    }, async requests => {
      const view = open(photoStep);
      addPhoto(view);
      await view.findByText(/You have 3 of 10/);
      dom.fireEvent.click(create(view));
      await view.findByRole("heading", { name: "There you are" });
      expect(url()).toBe("/portrait?style=crayon&step=result&result=job-1");
      const entries = window.history.length;
      dom.fireEvent.click(view.getByRole("button", { name: "Make another" }));
      expect(url()).toBe(photoStep);
      expect(window.history.length).toBe(entries + 1);
      expect(window.sessionStorage.getItem("portrait-job:user:style:13")).toBeNull();
      expect(view.getByAltText("Your uploaded reference portrait")).toBeDefined();
      expect(keys).toHaveLength(1);
      pop("/portrait?style=crayon&step=result&result=job-1");
      await view.findByRole("heading", { name: "There you are" });
      expect(url()).toBe("/portrait?style=crayon&step=result&result=job-1");
      dom.fireEvent.click(view.getByRole("button", { name: "Back to Photo" }));
      dom.fireEvent.click(create(view)); // The second tap of a double tap: nothing is spent.
      expect(view.getByRole("heading", { name: "Looking good" })).toBeDefined();
      expect(keys).toHaveLength(1);
      await new Promise(resolve => setTimeout(resolve, 650));
      dom.fireEvent.click(create(view));
      await dom.waitFor(() => expect(url()).toBe("/portrait?style=crayon&step=result&result=job-2"));
      expect(keys[0]).not.toBe(keys[1]);
      expect(requests.some(request => request.startsWith("DELETE"))).toBe(false);
    });
  });

  it("keeps an older finished portrait closed when its style is picked, but resumes one still in progress", async () => {
    window.sessionStorage.setItem("portrait-job:user:style:11", "old");
    window.sessionStorage.setItem("portrait-job:user:style:12", "running");
    let release!: () => void;
    const checked = new Promise<void>(resolve => { release = resolve; });
    await withApi(async path => path.endsWith("/old") ? (await checked, job("completed", 11)) : path.endsWith("/running") ? job("processing", 12) : undefined as never, async () => {
      const view = open(photoStep);
      addPhoto(view);
      await view.findByText(/You have 3 of 10/);
      dom.fireEvent.click(view.getByRole("radio", { name: "Doodle You" }));
      expect(view.getByRole("heading", { name: "Looking good" })).toBeDefined();
      expect(create(view).disabled).toBe(true);
      release();
      await dom.waitFor(() => expect(create(view).disabled).toBe(false));
      expect(view.getByRole("heading", { name: "Looking good" })).toBeDefined();
      dom.fireEvent.click(view.getByRole("radio", { name: "Paper Cut Collage" }));
      await view.findByRole("heading", { name: "Piecing you together" });
      expect(url()).toBe("/portrait?style=paper-cut-collage&step=result&result=running");
      // This job draws another photo, so the one in memory is not shown as its sketch.
      expect(view.getByText("Example")).toBeDefined();
    });
  });

  it("gives a failed, expired and uncertain portrait a place, and never resubmits an uncertain one", async () => {
    for (const [status, text] of [["failed", "We couldn't create your portrait. Please try again."], ["expired", "This portrait has expired."]] as const) {
      await withApi(path => path.endsWith("/job-9") ? job(status) : undefined, async () => {
        const view = open("/portrait?style=crayon&step=result&result=job-9");
        expect((await view.findByRole("alert")).textContent).toBe(text);
        dom.fireEvent.click(view.getByRole("button", { name: "Start a new portrait" }));
        expect(view.getByRole("heading", { name: "Let’s draw you" })).toBeDefined();
        expect(url()).toBe(photoStep);
        view.unmount();
      });
    }
    await withApi(path => path.endsWith("/job-9") ? job("unknown") : undefined, async requests => {
      const view = open("/portrait?style=crayon&step=result&result=job-9");
      expect((await view.findByRole("alert")).textContent).toContain("won't be submitted again automatically");
      expect(view.getByText(/Please contact support before trying again/)).toBeDefined();
      expect(view.getByRole("link", { name: "My creations" })).toBeDefined();
      expect(view.getAllByRole("button").map(button => button.textContent)).toEqual(["Account"]);
      expect(requests.some(request => request.startsWith("POST"))).toBe(false);
    });
  });

  it("lets a signed-out visitor add a photo and offers sign-in for creating only then; the header always holds the account", () => {
    const view = open(photoStep, { isSignedIn: false, userId: null });
    const banner = dom.within(view.getByRole("banner"));
    expect(banner.getByRole("button", { name: "Sign in" })).toBeDefined();
    expect(view.queryByRole("button", { name: "Sign in to create" })).toBeNull();
    addPhoto(view);
    expect(view.getByRole("button", { name: "Sign in to create" })).toBeDefined();
    view.rerender(<PortraitWorkspace getToken={getToken} authLoading initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    expect(create(view).disabled).toBe(true);
    expect(view.getByText("Loading sign-in…")).toBeDefined();
    expect(banner.getByRole("status", { name: "Loading account" })).toBeDefined();
    view.rerender(<PortraitWorkspace getToken={getToken} isSignedIn account={<button>Account</button>} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    expect(banner.getByRole("button", { name: "Account" })).toBeDefined();
    expect(banner.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("says when a style is unavailable and lets another be picked", async () => {
    await withApi(() => undefined, async () => {
      const view = open(photoStep, { initialStyles: styles.filter(style => style.slug !== "crayon") });
      expect(view.getByRole("alert").textContent).toContain("This style is unavailable right now");
      addPhoto(view);
      expect(create(view).disabled).toBe(true);
      dom.fireEvent.click(view.getByRole("radio", { name: "Doodle You" }));
      expect(view.queryByRole("alert")).toBeNull();
      await dom.waitFor(() => expect(create(view).disabled).toBe(false));
    });
  });
});

describe("landing portrait section", () => {
  it("chooses the style on the landing page: each card opens the Photo step, without a separate call to action", () => {
    window.history.replaceState(null, "", "/");
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    const section = view.getByRole("region", { name: /^Create your portrait/ });
    expect(section.id).toBe("portrait");
    const links = dom.within(section).getAllByRole("link").map(link => link.getAttribute("href"));
    expect(links).toEqual(portraitStyles.map(style => `/portrait?style=${style.slug}&step=photo`));
    for (const style of portraitStyles) {
      const card = dom.within(section).getByRole("link", { name: `Create a ${style.name} portrait` });
      expect(card.className).toBe("landing-card");
      expect(dom.within(card).getByText(style.name)).toBeDefined();
      expect(dom.document.getElementById(card.getAttribute("aria-describedby")!)?.textContent).toBe(style.detail);
    }
  });
});

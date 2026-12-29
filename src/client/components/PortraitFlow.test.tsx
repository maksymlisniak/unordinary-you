import { beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { useTestDom } from "../../../test/dom";
import { portraitStyles } from "../../shared/portrait";
import { privatePortraitPrompts } from "../../../test/portrait-prompts";
import { readFlowDraft, saveFlowDraft } from "../lib/signInDraft";
import { PortraitWorkspace } from "./PortraitFlow";
import { StoryWorkspace } from "./StoryStudio";

const dom = useTestDom();
const getToken = async () => "test-token";
const styles = [...portraitStyles.map((style, index) => ({ id: index + 11, slug: style.slug, name: style.name, description: style.description, sortOrder: index + 1, isActive: true })),
  { id: 99, slug: "unknown-style", name: "Unknown", description: "Not in the public catalogue.", sortOrder: 9, isActive: true }];
const signIn = (prepare: () => Promise<void>, label: string) => <button type="button" onClick={() => void prepare()}>{label}</button>;
const currentStep = (view: ReturnType<typeof dom.render>) => view.getByRole("list", { name: "Portrait progress" }).querySelector("[aria-current]")?.textContent;
const url = () => window.location.pathname + window.location.search;
const pop = (href: string) => dom.act(() => { window.history.replaceState(null, "", href); window.dispatchEvent(new window.PopStateEvent("popstate")); });
beforeAll(() => { Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() }); });
beforeEach(() => { window.sessionStorage.clear(); });

describe("portrait flow", () => {
  it("opens at the Photo step for a style chosen on the landing page, with the style and a change link but no style picker", () => {
    window.history.replaceState(null, "", "/portrait?style=paper-cut-collage");
    const view = dom.render(<PortraitWorkspace getToken={getToken} initialStyles={styles} restoreDraft={false} requestSignIn={signIn} />);
    expect(currentStep(view)).toBe("Photo");
    expect(dom.within(view.getByRole("list", { name: "Portrait progress" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Photo", "Result"]);
    expect(view.getByRole("heading", { name: "Paper Cut Collage" })).toBeDefined();
    expect(view.getByRole("link", { name: "Change style" }).getAttribute("href")).toBe("/#portrait");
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
      expect(await dom.within(view.getByRole("banner")).findByText(/3 credits/)).toBeDefined();
      expect(await view.findByText(/3 of 10 credits available/)).toBeDefined();
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
      dom.fireEvent.click(view.getByRole("button", { name: /Create my portrait/ }));
      await view.findByRole("heading", { name: "Your portrait is being drawn" });
      expect(currentStep(view)).toBe("Result");
      expect(posted?.get("styleId")).toBe("13");
      expect((posted?.get("image") as File).name).toBe("me.png");
      await dom.waitFor(() => expect(url()).toBe("/portrait?style=crayon&step=result&result=job-1"));
      pop("/portrait?style=doodle-you&step=photo");
      expect(currentStep(view)).toBe("Photo");
      expect(view.getByRole("heading", { name: "Doodle You" })).toBeDefined();
      pop("/portrait?style=crayon&step=result&result=job-1");
      expect(view.getByRole("heading", { name: "Crayon" })).toBeDefined();
      await view.findByRole("heading", { name: "Your portrait is being drawn" });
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
      await view.findByText(/3 of 10 credits available/);
      dom.fireEvent.change(view.getByLabelText("Upload reference portrait"), { target: { files: [new File(["photo"], "me.png", { type: "image/png" })] } });
      dom.fireEvent.click(view.getByRole("button", { name: /Create my portrait/ }));
      await dom.waitFor(() => expect(respond).toBeDefined());
      expect(view.getByRole("heading", { name: "Your portrait is being drawn" })).toBeDefined();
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
      await view.findByRole("heading", { name: "Your portrait is being drawn" });
      expect(requests).toContain("/api/generations/job-7");
      expect(currentStep(view)).toBe("Result");
    } finally { fetchMock.mockRestore(); }
  });

  it("never shows the upload step while a result deep link waits for sign-in or its job", async () => {
    const href = "/portrait?style=crayon&step=result&result=job-8";
    const noUpload = (view: ReturnType<typeof dom.render>) => {
      expect(view.queryByRole("button", { name: /Add your photo/ })).toBeNull();
      expect(view.queryByText(/Add your reference|Your reference portrait/)).toBeNull();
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

describe("landing portrait section", () => {
  it("chooses the style on the landing page: each card opens the Photo step, without a separate call to action", () => {
    window.history.replaceState(null, "", "/");
    const view = dom.render(<StoryWorkspace getToken={getToken} restoreDraft={false} requestSignIn={signIn} />);
    const section = view.getByRole("region", { name: "Or turn your photo into a portrait" });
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

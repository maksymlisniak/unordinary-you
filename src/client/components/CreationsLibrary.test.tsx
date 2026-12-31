import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { relativeTime } from "../lib/relativeTime";
import { CreationsWorkspace } from "./CreationsLibrary";

const dom = useTestDom();
const getToken = async () => "test-token";
type Fetch = { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> };
let deleteResponse = () => new Response(null, { status: 204 });
const mockApi = (stories: unknown[], generations: unknown[]) => spyOn(globalThis as Fetch, "fetch").mockImplementation(async (input, init) => {
  expect(init?.headers).toMatchObject({ Authorization: "Bearer test-token" });
  const url = String(input);
  if (url === "/api/credits") return Response.json({ available: 4, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
  if (url === "/api/stories") return Response.json({ jobs: stories });
  if (url === "/api/generations") return Response.json({ generations });
  if (url.endsWith("/preview") || url.endsWith("/thumbnail")) return new Response("webp", { headers: { "Content-Type": "image/webp" } });
  if (init?.method === "DELETE") return deleteResponse();
  return new Response(null, { status: 404 });
});

beforeEach(() => { window.history.replaceState(null, "", "/library"); });

describe("My creations", () => {
  it("lists stories and portraits newest first with type labels, thumbnails and result links", async () => {
    const now = Date.now();
    // Just after midnight these are "yesterday", so the expected labels follow the clock.
    const comicDate = relativeTime(now - 2.1 * 3_600_000);
    const crayonDate = relativeTime(now - 60 * 60_000);
    const fetchMock = mockApi([
      { id: "comic", format: "comicBook", status: "processing", stage: 2, total: 5, createdAt: now - 2.1 * 3_600_000, mood: "newsprint-pop", theme: "A secret door", storyPreview: "B".repeat(200), hasPhoto: true },
      { id: "video", format: "motionStory", status: "ready", createdAt: now - 7.5 * 60_000 },
    ], [
      { id: "p-ready", style: { slug: "crayon", name: "Crayon" }, status: "ready", createdAt: now - 60 * 60_000, hasResult: true },
      { id: "p-old", style: { slug: "doodle-you", name: "Doodle You" }, status: "expired", createdAt: now - 3 * 86_400_000, hasResult: false },
    ]);
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn account={<button>Account</button>} />);
      expect(view.getByRole("heading", { name: "My creations" })).toBeDefined();
      const link = dom.within(view.getByRole("banner")).getByRole("link", { name: "My creations" });
      expect(link.getAttribute("aria-current")).toBe("page");
      expect(view.queryByText("Back to studio")).toBeNull();
      await view.findByText("Crayon");
      const items = view.getAllByRole("listitem");
      expect(items.map(item => item.querySelector(".creation-title")?.textContent)).toEqual(["Motion story story", "Crayon portrait", "Comic book story", "Doodle You"]);
      const comic = items[2]!;
      const texts = (item: HTMLElement) => [...item.querySelectorAll("p")].map(line => line.textContent);
      // One line that identifies the story, then the date. The state is said once, in the picture area, and describes the link.
      expect(texts(comic)).toEqual(["A secret door", comicDate]);
      expect(comic.textContent!.match(/In progress/g)).toHaveLength(1);
      const open = dom.within(comic).getByRole("link", { name: "Comic book story" });
      expect(open.getAttribute("href")).toBe("/story?format=comicBook&step=result&result=comic");
      expect(open.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)?.textContent)).toEqual(["In progress: Stage 3 of 5", comicDate]);
      for (const text of ["Bold & playful", "With photo", "Show more"]) expect(dom.within(comic).queryByText(text)).toBeNull();
      const crayon = items[1]!;
      expect(texts(crayon)).toEqual([crayonDate]);
      expect(dom.within(crayon).getByRole("link", { name: "Crayon portrait" }).getAttribute("href")).toBe("/portrait?style=crayon&step=result&result=p-ready");
      await dom.waitFor(() => expect(crayon.querySelector(".creation-thumb img")?.getAttribute("alt")).toBe("Crayon portrait"));
      await dom.waitFor(() => expect(items[0]!.querySelector(".creation-thumb img")?.getAttribute("alt")).toBe("Frame from motion story"));
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/stories/video/thumbnail")).toBe(true);
      // In-progress stories and expired portraits keep the same tile, as a placeholder.
      expect(comic.querySelector(".creation-thumb[data-placeholder]")).toBeTruthy();
      expect(dom.within(comic).queryByRole("button", { name: /Delete/ })).toBeNull();
      expect(dom.within(crayon).getByRole("button", { name: "Delete Crayon portrait" })).toBeDefined();
      expect(items.map(item => item.querySelectorAll("a").length)).toEqual([1, 1, 1, 1]);
      const old = items[3]!;
      expect(dom.within(old).getByText("Image expired")).toBeDefined();
      expect(old.querySelector(".creation-thumb[data-placeholder]")).toBeTruthy();
      expect(old.querySelector("img")).toBeNull();
      expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/generations/p-old/preview")).toBe(false);
      dom.fireEvent.click(view.getByRole("button", { name: "Portraits" }));
      expect(view.getAllByRole("listitem")).toHaveLength(2);
    } finally { fetchMock.mockRestore(); }
  });

  it("deletes after an inline confirm, optimistically, and restores the item if the server refuses", async () => {
    const now = Date.now();
    const fetchMock = mockApi([{ id: "video", format: "motionStory", status: "ready", createdAt: now }],
      [{ id: "p1", style: { slug: "crayon", name: "Crayon" }, status: "ready", createdAt: now - 1000, hasResult: true }]);
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await view.findByText("Crayon");
      const crayon = view.getByText("Crayon").closest("li")!;
      dom.fireEvent.click(dom.within(crayon).getByRole("button", { name: "Delete Crayon portrait" }));
      const confirm = dom.within(crayon).getByRole("group", { name: "Delete this portrait?" });
      expect(document.activeElement === dom.within(confirm).getByRole("button", { name: "Delete" })).toBe(true);
      dom.fireEvent.click(dom.within(confirm).getByRole("button", { name: "Cancel" }));
      await dom.waitFor(() => expect(dom.within(crayon).queryByRole("group")).toBeNull());
      const start = dom.within(crayon).getByRole("button", { name: "Delete Crayon portrait" });
      expect(document.activeElement === start).toBe(true);
      dom.fireEvent.click(start);
      dom.fireEvent.click(dom.within(dom.within(crayon).getByRole("group")).getByRole("button", { name: "Delete" }));
      await dom.waitFor(() => expect(view.queryByText("Crayon")).toBeNull());
      expect(fetchMock.mock.calls.some(([url, init]) => String(url) === "/api/generations/p1" && init?.method === "DELETE")).toBe(true);
      deleteResponse = () => new Response(null, { status: 503 });
      const story = view.getByText("Motion story").closest("li")!;
      dom.fireEvent.click(dom.within(story).getByRole("button", { name: "Delete Motion story" }));
      dom.fireEvent.click(dom.within(dom.within(story).getByRole("group", { name: "Delete this story?" })).getByRole("button", { name: "Delete" }));
      // The message appears in the restored card, wherever it is in the gallery.
      const restored = (await view.findByRole("alert")).closest("li")!;
      expect(dom.within(restored).getByText("Motion story")).toBeDefined();
    } finally { fetchMock.mockRestore(); deleteResponse = () => new Response(null, { status: 204 }); }
  });

  it("offers Make again for failed and expired portraits, which only opens the photo step", async () => {
    const portrait = (id: string, slug: string, name: string, status: string, createdAt: number) => ({ id, style: { slug, name }, status, createdAt, hasResult: false });
    const fetchMock = mockApi([{ id: "s1", format: "comicBook", status: "failed", createdAt: 5 }], [
      portrait("p-expired", "crayon", "Crayon", "expired", 4), portrait("p-failed", "doodle-you", "Doodle You", "failed", 3),
      portrait("p-legacy", "retired-style", "Retired style", "expired", 2), portrait("p-ready", "crayon", "Crayon", "ready", 1),
    ]);
    window.sessionStorage.setItem("portrait-job:user:style:3", "p-ready");
    window.sessionStorage.setItem("portrait-job:user:style:1", "p-failed");
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await view.findByText("Doodle You");
      const [story, expired, failed, legacy] = view.getAllByRole("listitem");
      const again = dom.within(expired!).getByRole("link", { name: "Make again with Crayon" });
      expect(again.getAttribute("href")).toBe("/portrait?style=crayon&step=photo");
      expect(expired!.querySelectorAll("a")).toHaveLength(1);
      // A failed portrait's page can explain more, so it stays reachable.
      expect(dom.within(failed!).getByRole("link", { name: "Doodle You portrait" }).getAttribute("href")).toBe("/portrait?style=doodle-you&step=result&result=p-failed");
      expect(dom.within(failed!).getByRole("link", { name: "Make again with Doodle You" })).toBeDefined();
      expect(dom.within(failed!).getByText("Couldn’t be completed")).toBeDefined();
      for (const item of [story!, legacy!]) expect(dom.within(item).queryByRole("link", { name: /Make again/ })).toBeNull();
      again.addEventListener("click", event => event.preventDefault());
      dom.fireEvent.click(again);
      // This tab's finished Crayon portrait would otherwise reopen instead of the photo step.
      expect(window.sessionStorage.getItem("portrait-job:user:style:3")).toBeNull();
      expect(window.sessionStorage.getItem("portrait-job:user:style:1")).toBe("p-failed");
      expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
    } finally { fetchMock.mockRestore(); window.sessionStorage.clear(); }
  });

  it("falls back to the start of the summary when a story has no theme", async () => {
    const fetchMock = mockApi([{ id: "s1", format: "comicBook", status: "failed", createdAt: 2, theme: null, storyPreview: "Three cows form a band." }, { id: "s2", format: "motionStory", status: "failed", createdAt: 1 }], []);
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      const item = (await view.findByText("Three cows form a band.")).closest("li")!;
      expect(item.querySelector("a")?.getAttribute("href")).toContain("result=s1");
      expect(view.getAllByRole("listitem")[1]!.querySelectorAll("p")).toHaveLength(1);
    } finally { fetchMock.mockRestore(); }
  });

  it("says when a preview could not load", async () => {
    const fetchMock = spyOn(globalThis as Fetch, "fetch").mockImplementation(async input => {
      if (String(input) === "/api/stories") return Response.json({ jobs: [] });
      if (String(input) === "/api/generations") return Response.json({ generations: [{ id: "p1", style: { slug: "crayon", name: "Crayon" }, status: "ready", createdAt: 1, hasResult: true }] });
      return new Response(null, { status: 503 });
    });
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      expect(await view.findByText("Preview unavailable")).toBeDefined();
      expect(view.getByRole("link", { name: "Crayon portrait" })).toBeDefined();
    } finally { fetchMock.mockRestore(); }
  });

  it("shows an empty state per filter that links to where one is started", async () => {
    const fetchMock = mockApi([], []);
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      expect((await view.findByRole("link", { name: "make a portrait" })).getAttribute("href")).toBe("/#portrait");
      for (const [name, text, format] of [["Books", "No books yet.", "childrensBook"], ["Comics", "No comics yet.", "comicBook"], ["Motion stories", "No motion stories yet.", "motionStory"]]) {
        dom.fireEvent.click(view.getByRole("button", { name }));
        expect(view.getByText(text!, { exact: false })).toBeDefined();
        expect(view.getByRole("link", { name: "Start one" }).getAttribute("href")).toBe(`/story?format=${format}&step=theme`);
      }
      dom.fireEvent.click(view.getByRole("button", { name: "Portraits" }));
      expect(view.getByRole("link", { name: "Choose a portrait style" }).getAttribute("href")).toBe("/#portrait");
    } finally { fetchMock.mockRestore(); }
  });

  it("keeps loading, not empty, until both sources have answered", async () => {
    let release!: () => void;
    const portraits = new Promise<void>(resolve => { release = resolve; });
    const requests: string[] = [];
    const fetchMock = spyOn(globalThis as Fetch, "fetch").mockImplementation(async input => {
      requests.push(String(input));
      if (String(input) === "/api/stories") return Response.json({ jobs: [] });
      if (String(input) === "/api/generations") { await portraits; return Response.json({ generations: [{ id: "p1", style: { slug: "crayon", name: "Crayon" }, status: "failed", createdAt: 1, hasResult: false }] }); }
      return new Response(null, { status: 404 });
    });
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await dom.waitFor(() => expect(requests).toContain("/api/generations"));
      await dom.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); // Let the empty stories page render.
      expect(Boolean(view.queryByText(/Nothing here yet/))).toBe(false); // A boolean, because printing an element takes seconds.
      expect(view.getByText("Loading…")).toBeDefined();
      await dom.act(async () => { release(); });
      expect(await view.findByText("Crayon")).toBeDefined();
    } finally { release(); fetchMock.mockRestore(); }
  });

  it("asks signed-out visitors to sign in and hides the header link", () => {
    const view = dom.render(<CreationsWorkspace getToken={async () => null} signIn={<button type="button">Sign in</button>} />);
    expect(view.queryByRole("link", { name: "My creations" })).toBeNull();
    expect(view.getAllByRole("button", { name: "Sign in" }).length).toBeGreaterThan(0);
  });

  it("merges both sources in exact order across pages, buffering the remainder and loading more from the source that is needed", async () => {
    const base = Date.UTC(2026, 0, 1);
    // 30 stories at even minutes, 15 portraits at odd minutes in the newest half, plus one tie on equal createdAt.
    const stories = Array.from({ length: 30 }, (_, index) => ({ id: `s${String(index).padStart(2, "0")}`, format: "comicBook", status: "ready", createdAt: base - index * 120_000 }));
    const portraits = Array.from({ length: 15 }, (_, index) => ({ id: `p${String(index).padStart(2, "0")}`, style: { slug: "crayon", name: `Crayon ${index}` }, status: "failed", createdAt: base - index * 120_000 - 60_000, hasResult: false }));
    portraits.push({ id: "p99", style: { slug: "crayon", name: "Crayon tie" }, status: "failed", createdAt: stories[2]!.createdAt, hasResult: false });
    portraits.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
    const expected = [...stories.map(job => ({ kind: "story", job })), ...portraits.map(job => ({ kind: "portrait", job }))]
      .sort((a, b) => b.job.createdAt - a.job.createdAt || (a.job.id < b.job.id ? 1 : a.job.id > b.job.id ? -1 : a.kind === "story" ? -1 : 1))
      .map(item => item.job.id);
    const requests: string[] = [];
    let failNext = false;
    const page = <T extends { id: string }>(rows: T[], url: URL) => {
      const start = url.searchParams.get("cursor") ? rows.findIndex(row => row.id === atob(url.searchParams.get("cursor")!)) + 1 : 0;
      const items = rows.slice(start, start + 20);
      return { items, nextCursor: start + 20 < rows.length ? btoa(items.at(-1)!.id) : null };
    };
    const fetchMock = spyOn(globalThis as Fetch, "fetch").mockImplementation(async input => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/credits") return Response.json({ available: 4, allowance: 10, reserved: 0, resetsAt: Date.UTC(2027, 0, 1), costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
      if (url.pathname === "/api/stories" || url.pathname === "/api/generations") {
        if (failNext) { failNext = false; return new Response(null, { status: 503 }); }
        requests.push(url.pathname + url.search);
        if (url.pathname === "/api/stories") { const { items, nextCursor } = page(stories, url); return Response.json({ jobs: items, nextCursor }); }
        const { items, nextCursor } = page(portraits, url); return Response.json({ generations: items, nextCursor });
      }
      return new Response(null, { status: 404 });
    });
    const ids = (view: ReturnType<typeof dom.render>) => view.getAllByRole("listitem").map(item => item.querySelector("a")!.getAttribute("href")!.split("result=")[1]);
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(20));
      expect(ids(view)).toEqual(expected.slice(0, 20));
      expect(requests).toEqual(["/api/stories", "/api/generations"]);
      // The next page fails once: the button offers a retry and the shown items stay.
      failNext = true;
      dom.fireEvent.click(view.getByRole("button", { name: "Load more" }));
      expect(await view.findByRole("button", { name: "Try again" })).toBeDefined();
      expect(view.getByText("More creations could not load. Try again.")).toBeDefined();
      expect(view.getAllByRole("listitem")).toHaveLength(20);
      dom.fireEvent.click(view.getByRole("button", { name: "Try again" }));
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(40));
      expect(ids(view)).toEqual(expected.slice(0, 40));
      // Focus moves to the first newly loaded item; the count is announced.
      // The effect that moves it runs just after the items appear. A boolean, because printing an element on each try takes seconds.
      await dom.waitFor(() => expect(document.activeElement === view.getAllByRole("listitem")[20]).toBe(true));
      expect(document.activeElement).toBe(view.getAllByRole("listitem")[20]!);
      expect(view.getByRole("status").textContent).toBe("Loaded 20 more. Showing 40.");
      expect(window.location.search).toBe("?pages=2");
      dom.fireEvent.click(view.getByRole("button", { name: "Load more" }));
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(expected.length));
      expect(ids(view)).toEqual(expected);
      expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
      // Each cursor was requested once, from the source that bounded the merged order.
      expect(new Set(requests.filter(url => url.includes("cursor"))).size).toBe(requests.filter(url => url.includes("cursor")).length);
      dom.fireEvent.click(view.getByRole("button", { name: "Portraits" }));
      expect(window.location.search).toBe("?filter=portraits");
      expect(ids(view)).toEqual(portraits.map(job => job.id));
    } finally { fetchMock.mockRestore(); }
  });

  it("restores the filter and loaded pages from the URL", async () => {
    window.history.replaceState(null, "", "/library?filter=comics&pages=2");
    const stories = Array.from({ length: 45 }, (_, index) => ({ id: `s${String(index).padStart(2, "0")}`, format: "comicBook", status: "ready", createdAt: 1_000_000 - index }));
    const fetchMock = spyOn(globalThis as Fetch, "fetch").mockImplementation(async input => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/stories") {
        const start = url.searchParams.get("cursor") ? Number(url.searchParams.get("cursor")) : 0;
        return Response.json({ jobs: stories.slice(start, start + 20), nextCursor: start + 20 < stories.length ? String(start + 20) : null });
      }
      if (url.pathname === "/api/generations") throw new Error("not requested for a story format");
      return Response.json({ available: 1, allowance: 10, reserved: 0, resetsAt: 0, costs: { portrait: 1, comicBook: 5, childrensBook: 4, motionStory: 6 } });
    });
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(40));
      expect(view.getByRole("button", { name: "Comics" }).getAttribute("aria-pressed")).toBe("true");
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/generations"))).toBe(false);
      expect(view.getByRole("button", { name: "Load more" })).toBeDefined();
    } finally { fetchMock.mockRestore(); }
  });

  it("shows one story format, looking further back when the newest stories are of others", async () => {
    // One book among the first 20 stories, two more on the last page.
    const stories = Array.from({ length: 45 }, (_, index) => ({ id: `s${String(index).padStart(2, "0")}`, format: [3, 41, 44].includes(index) ? "childrensBook" : index % 2 ? "comicBook" : "motionStory", status: "ready", createdAt: 1_000_000 - index }));
    const fetchMock = spyOn(globalThis as Fetch, "fetch").mockImplementation(async input => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/stories") {
        const start = Number(url.searchParams.get("cursor") ?? 0);
        return Response.json({ jobs: stories.slice(start, start + 20), nextCursor: start + 20 < stories.length ? String(start + 20) : null });
      }
      if (url.pathname === "/api/generations") return Response.json({ generations: [{ id: "p1", style: { slug: "crayon", name: "Crayon" }, status: "ready", createdAt: 2_000_000, hasResult: true }] });
      return new Response(null, { status: 404 });
    });
    try {
      const view = dom.render(<CreationsWorkspace getToken={getToken} isSignedIn />);
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(20));
      dom.fireEvent.click(view.getByRole("button", { name: "Books" }));
      expect(window.location.search).toBe("?filter=books");
      await dom.waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(3));
      expect(view.getAllByRole("listitem").map(item => item.querySelector("a")!.getAttribute("href")!.split("result=")[1])).toEqual(["s03", "s41", "s44"]);
      expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
      dom.fireEvent.click(view.getByRole("button", { name: "Motion stories" }));
      expect(view.getAllByRole("listitem")).toHaveLength(20);
      expect(view.getAllByRole("link", { name: "Motion story story" })).toHaveLength(20);
    } finally { fetchMock.mockRestore(); }
  });
});

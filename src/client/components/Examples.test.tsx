import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { ExamplesPage } from "./Examples";

const dom = useTestDom();
const originalObserver = globalThis.IntersectionObserver;
const root = new URL("../../../public", import.meta.url).pathname;
/** Sections being watched, with the callback that brings each one near the screen. */
const watched = new Map<Element, () => void>();
const comeNear = (section: HTMLElement) => dom.act(() => watched.get(section)!());
const mockFetch = (answer: (path: string) => Response | Promise<Response>) => {
  const paths: string[] = [];
  const mock = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async input => { paths.push(String(input)); return answer(String(input)); });
  return { paths, mock };
};
const publicFile = (path: string) => new Response(Bun.file(root + path));
let requests: ReturnType<typeof mockFetch>;

beforeEach(() => {
  watched.clear();
  requests = mockFetch(publicFile);
  globalThis.IntersectionObserver = class {
    private targets: Element[] = [];
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { this.targets.push(target); watched.set(target, () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never)); }
    disconnect() { this.targets.forEach(target => watched.delete(target)); }
  } as never;
});
afterEach(() => { requests.mock.mockRestore(); globalThis.IntersectionObserver = originalObserver; });

describe("Examples page", () => {
  it("shows two titled stories per type in the landing order, with the text each was made from closed", () => {
    const view = dom.render(<ExamplesPage />);
    expect(view.getAllByRole("heading", { level: 1 }).map(item => item.textContent)).toEqual(["Stories made here."]);
    expect(view.getAllByRole("heading", { level: 2 }).map(item => item.textContent)).toEqual(["Comic book", "Children’s book", "Motion story"]);
    expect(view.getAllByRole("heading", { level: 3 }).map(item => item.textContent)).toEqual(["The Cow Who Wanted a Concert", "Behind the Red Door", "Little Red Riding Hood", "Who Ate My Pie?", "The postman", "The dandelion"]);
    const texts = [...view.container.querySelectorAll("details")];
    expect(texts.map(item => [item.open, item.querySelector("summary")?.textContent])).toEqual(Array.from({ length: 6 }, () => [false, "The story it was made from"]));
    expect(texts[5].textContent).toContain("A girl blows on a dandelion and every seed becomes a hot-air balloon.");
  });

  it("opens the matching story type from each section's button", () => {
    const view = dom.render(<ExamplesPage />);
    const href = (name: string) => view.getByRole("link", { name }).getAttribute("href");
    expect(href("Create a comic book")).toBe("/story?format=comicBook&step=theme");
    expect(href("Create a children’s book")).toBe("/story?format=childrensBook&step=theme");
    expect(href("Create a motion story")).toBe("/story?format=motionStory&step=theme");
  });

  it("loads a section's pages only when it comes near the screen, and never asks the API", async () => {
    const view = dom.render(<ExamplesPage />);
    expect(requests.paths).toEqual([]);
    comeNear(view.getByRole("region", { name: "Children’s book" }));
    const book = await view.findByRole("region", { name: "Who Ate My Pie?" });
    await view.findByRole("region", { name: "Little Red Riding Hood" });
    expect(requests.paths.every(path => /^\/examples\/(pie|red-riding-hood)\/(pages\.json|\d\.webp)$/.test(path))).toBe(true);
    expect(requests.paths).toHaveLength(12);
    dom.fireEvent.click(dom.within(book).getByRole("button", { name: "Next page" }));
    expect(dom.within(book).getByText(/Bear baked a blueberry pie/)).toBeDefined();
    expect(dom.within(book).getByRole("img", { name: "Illustration for page 1" })).toBeDefined();
  });

  it("cuts a comic page into its three strips, so that balloons stand above the pictures", async () => {
    // A page with white gutters at one and two thirds of its height, as the browser would decode and draw it.
    const pixels = new Uint8ClampedArray(512 * 768 * 4).fill(40);
    for (const top of [250, 506]) pixels.fill(255, top * 512 * 4, (top + 12) * 512 * 4);
    const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
    Object.defineProperty(globalThis, "Image", { configurable: true, value: class { src = ""; naturalWidth = 1024; naturalHeight = 1536; async decode() {} } });
    const context = { drawImage() {}, getImageData: () => ({ data: pixels }) };
    const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as never);
    try {
      const view = dom.render(<ExamplesPage />);
      comeNear(view.getByRole("region", { name: "Comic book" }));
      const comic = await view.findByRole("region", { name: "The Cow Who Wanted a Concert" });
      dom.fireEvent.click(dom.within(comic).getByRole("button", { name: "Next page" }));
      expect(comic.querySelectorAll(".viewer-strip")).toHaveLength(3);
      expect(dom.within(comic).getByText("Follow me!").closest(".viewer-strip")).not.toBeNull();
    } finally {
      canvas.mockRestore();
      if (originalImage) Object.defineProperty(globalThis, "Image", originalImage); else Reflect.deleteProperty(globalThis, "Image");
    }
  });

  it("says so when a story's pages cannot load, and still shows the other one", async () => {
    requests.mock.mockRestore();
    requests = mockFetch(path => path.includes("cow-concert") ? new Response("", { status: 404 }) : publicFile(path));
    const view = dom.render(<ExamplesPage />);
    comeNear(view.getByRole("region", { name: "Comic book" }));
    expect((await view.findByRole("alert")).textContent).toBe("The pages could not load. Reload the page to try again.");
    expect(await view.findByRole("region", { name: "Behind the Red Door" })).toBeDefined();
  });

  it("offers films with a poster that load only when played, one at a time", () => {
    const view = dom.render(<ExamplesPage />);
    const films = [...view.container.querySelectorAll("video")];
    expect(films.map(film => ["src", "poster", "preload", "autoplay", "aria-label"].map(name => film.getAttribute(name)))).toEqual([
      ["/examples/postman/film.mp4", "/examples/postman/poster.webp", "none", null, "The postman"],
      ["/examples/dandelion/film.mp4", "/examples/dandelion/poster.webp", "none", null, "The dandelion"],
    ]);
    for (const film of films) expect(["controls", "playsinline"].filter(name => !film.hasAttribute(name))).toEqual([]);
    const paused: string[] = [];
    films.forEach(film => { film.pause = () => { paused.push(film.getAttribute("aria-label")!); }; });
    dom.fireEvent.play(films[1]);
    expect(paused).toEqual(["The postman"]);
  });

  it("downloads a film whole when the browser cannot stream it, once", async () => {
    const view = dom.render(<ExamplesPage />);
    const film = view.container.querySelector("video")!;
    let played = 0;
    film.play = async () => { played++; };
    dom.fireEvent.error(film);
    await dom.waitFor(() => expect(played).toBe(1));
    expect(film.src).toStartWith("blob:");
    dom.fireEvent.error(film);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(requests.paths).toEqual(["/examples/postman/film.mp4"]);
  });
});

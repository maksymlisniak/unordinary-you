import { describe, expect, it } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { exampleStories } from "./example-stories";

const root = new URL("../../../public/examples/", import.meta.url).pathname;
const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(file => statSync(root + file).isFile()).sort();

describe("example stories", () => {
  it("has two stories of each type, each in its own art style", () => {
    expect(exampleStories.map(({ title, format, mood }) => [title, format, mood])).toEqual([
      ["The Cow Who Wanted a Concert", "comicBook", "ligne-claire"],
      ["Behind the Red Door", "comicBook", "newsprint-pop"],
      ["Little Red Riding Hood", "childrensBook", "garden-watercolor"],
      ["Who Ate My Pie?", "childrensBook", "felt-theatre"],
      ["The postman", "motionStory", "clay-miniatures"],
      ["The dandelion", "motionStory", "fluid-vector"],
    ]);
    for (const { story } of exampleStories) expect(story.length).toBeGreaterThan(100);
  });

  it("publishes exactly the files each story needs, with less than 3 MB of pictures", () => {
    const pictures = { comicBook: 3, childrensBook: 5 };
    expect(files).toEqual(exampleStories.flatMap(({ slug, format }) => format === "motionStory" ? [`${slug}/film.mp4`, `${slug}/poster.webp`]
      : [`${slug}/pages.json`, ...Array.from({ length: pictures[format] }, (_, page) => `${slug}/${page}.webp`)]).sort());
    expect(files.filter(file => file.endsWith(".webp")).reduce((sum, file) => sum + statSync(root + file).size, 0)).toBeLessThan(3_000_000);
  });

  it("caches the files of the stories for an hour, but not the page itself", async () => {
    const rules = (await Bun.file(new URL("../../../public/_headers", import.meta.url)).text()).split(/\n(?=\/)/).filter(rule => rule.includes("Cache-Control: public, max-age=3600")).map(rule => rule.split("\n")[0]);
    // Cloudflare's patterns: `:name` is one path segment, `*` is anything, also nothing.
    const cached = (path: string) => rules.some(rule => new RegExp(`^${rule.replace(/:\w+/g, "[^/]+").replaceAll("*", ".*")}$`).test(path));
    expect(files.filter(file => !cached(`/examples/${file}`))).toEqual([]);
    expect(["/examples", "/examples/", "/examples/index.html"].filter(cached)).toEqual([]);
  });

  it("publishes only the page data the viewer shows", async () => {
    const allowed = { manifest: ["format", "language", "pages", "title"], cover: ["kind"], comic: ["balloons", "kind"], book: ["kind", "text"], balloon: ["at", "hidden", "outside", "panel", "side", "text"] };
    for (const { slug, format, title } of exampleStories.filter(story => story.format !== "motionStory")) {
      const manifest = await Bun.file(`${root}${slug}/pages.json`).json();
      expect(Object.keys(manifest).sort()).toEqual(allowed.manifest);
      expect(manifest).toMatchObject({ format, title, language: "en" });
      for (const page of manifest.pages) {
        expect(Object.keys(page).sort()).toEqual(allowed[page.kind as "cover" | "comic" | "book"]);
        for (const balloon of page.balloons ?? []) expect(Object.keys(balloon).filter(key => !allowed.balloon.includes(key))).toEqual([]);
      }
    }
  });
});

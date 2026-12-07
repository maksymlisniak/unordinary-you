import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { PUBLIC_STYLE_CATALOG } from "../db/style-catalog";
import { examplesForStyle } from "./examples";

describe("style examples", () => {
  it("provides matching before and after files for every preset", () => {
    for (const style of PUBLIC_STYLE_CATALOG) {
      const pairs = examplesForStyle(style.slug);
      if (pairs.length === 0) continue;
      expect(pairs).toHaveLength(2);
      for (const pair of pairs) {
        expect(existsSync(resolve("public", `.${pair.before}`))).toBe(true);
        expect(existsSync(resolve("public", `.${pair.after}`))).toBe(true);
        const subject = pair.before.split("/").at(-1)!.replace(".webp", "");
        expect(pair.after).toEndWith(`/${subject}-${style.slug}.webp`);
      }
    }
  });
  it("does not invent image paths for unknown styles", () => {
    expect(examplesForStyle("new-style")).toEqual([]);
    expect(examplesForStyle("../unknown")).toEqual([]);
  });
});

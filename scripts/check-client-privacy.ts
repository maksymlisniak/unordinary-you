import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { portraitStyles } from "../src/shared/portrait";
import { composePortraitPrompt, parsePromptRegistry } from "../src/server/prompts/registry";

const registry = parsePromptRegistry(await Bun.file("src/server/prompts/prompts.private.json").text());
const rawPrompts = Object.entries(registry).flatMap(([key, value]) => {
  if (typeof value === "string") return [value];
  if (["styles", "pipeline", "portraitStyles"].includes(key) && value && typeof value === "object") return Object.values(value);
  return [];
});
const privatePhrases = [...portraitStyles.map(style => composePortraitPrompt(registry, style.slug)), ...rawPrompts]
  .filter((value): value is string => typeof value === "string" && value.length >= 30)
  .map(value => value.slice(0, 60));

async function check(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await check(path);
    else if (/\.(?:html|js|mjs|css)$/.test(entry.name)) {
      const contents = await readFile(path, "utf8");
      for (const phrase of privatePhrases) {
        if (contents.includes(phrase) || contents.includes(JSON.stringify(phrase).slice(1, -1))) {
          throw new Error(`Server-only prompt found in client build: ${path}`);
        }
      }
    }
  }
}

await check("dist");
console.log("Client build contains no private prompt text.");

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PRESET_PORTRAIT_STYLES } from "../src/server/db/seed";

async function check(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await check(path);
    else if (/\.(?:html|js|mjs|css)$/.test(entry.name)) {
      const contents = await readFile(path, "utf8");
      for (const style of PRESET_PORTRAIT_STYLES) {
        if (contents.includes(style.prompt) || contents.includes(style.prompt.slice(0, 60))) {
          throw new Error(`Server-only prompt found in client build: ${path}`);
        }
      }
    }
  }
}
await check("dist");
console.log("Client build contains no preset prompts.");

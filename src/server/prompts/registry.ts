import type { R2Bucket } from "@cloudflare/workers-types";
import Mustache from "mustache";

export const registryKey = "config/prompt-registry.json";
type PromptRegistry = Record<string, unknown>;

/** Datasets in the registry are keyed by user-selected format, mood or style. */
export function registryObject(value: unknown): PromptRegistry | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as PromptRegistry
    : undefined;
}

export function parsePromptRegistry(raw: string): PromptRegistry {
  const registry = registryObject(JSON.parse(raw));
  if (!registry) throw new Error("prompt_registry_invalid");
  return registry;
}

export async function loadPromptRegistry(bucket?: R2Bucket): Promise<PromptRegistry> {
  const object = await bucket?.get(registryKey);
  if (!object || object.size > 256_000) throw new Error("prompt_registry_unavailable");
  return parsePromptRegistry(await object.text());
}

export function renderPrompt(template: string, values: Record<string, unknown>): string {
  return Mustache.render(template, values, undefined, { escape: value => value });
}

/** Leave room for the object metadata besides the rendered prompt. */
const maxPortraitPromptBytes = 8_000;

export function composePortraitPrompt(registry: PromptRegistry, slug: string): string {
  const styles = registryObject(registry.portraitStyles);
  const style = styles && Object.hasOwn(styles, slug) ? styles[slug] : undefined;
  const template = registry["portrait.ai"];
  const brand = registry["brand.ai"];
  if (typeof style !== "string" || !style.trim() || typeof template !== "string" || !template.trim()) {
    throw new Error("portrait_prompt_unavailable");
  }
  const prompt = renderPrompt(template, { style });
  const result = typeof brand === "string" ? `${prompt}\n\n${brand}` : prompt;
  if (!prompt.trim() || new TextEncoder().encode(result).byteLength > maxPortraitPromptBytes) {
    throw new Error("portrait_prompt_invalid");
  }
  return result;
}

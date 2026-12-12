import Mustache from "mustache";

export const registryKey = "config/prompt-registry.json";

const templates = ["story.director", "story.reference", "story.image", "story.music"] as const;
type Template = typeof templates[number];
export type PromptSnapshot = {
  templates: Record<Template, string>;
  style: string;
  directives: Record<string, string>;
};

export function snapshotPrompts(raw: string, format: string, mood: string): PromptSnapshot {
  const values = JSON.parse(raw);
  if (!values || typeof values.styles?.[mood] !== "string"
    || !templates.every(key => typeof values[key] === "string")
    || ![format, "cover", "comicPage", "board", "referenceImage", "noText"].every(key => typeof values.pipeline?.[key] === "string")) {
    throw new Error("Story prompt registry is incomplete");
  }
  return {
    templates: Object.fromEntries(templates.map(key => [key, values[key]])) as PromptSnapshot["templates"],
    style: values.styles[mood],
    directives: Object.fromEntries([format, "cover", "comicPage", "board", "referenceImage", "noText"]
      .map(key => [key, values.pipeline[key]]).concat(typeof values.pipeline.photo === "string" ? [["photo", values.pipeline.photo]] : [])),
  };
}

export function prompt(snapshot: PromptSnapshot, key: Template, data: Record<string, unknown>) {
  return Mustache.render(snapshot.templates[key], { style: snapshot.style, ...data }, undefined, {
    escape: value => value,
  });
}

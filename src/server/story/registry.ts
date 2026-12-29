import { StoryError } from "./log";
import { registryObject, renderPrompt } from "../prompts/registry";

const templates = ["story.director", "story.reference", "story.image", "story.music"] as const;
type Template = typeof templates[number];
export type PromptSnapshot = {
  templates: Record<Template, string>;
  style: string;
  directives: Record<string, string>;
};

export function snapshotPrompts(values: Record<string, unknown>, format: string, mood: string): PromptSnapshot {
  const styles = registryObject(values.styles);
  const pipeline = registryObject(values.pipeline);
  const style = styles && Object.hasOwn(styles, mood) ? styles[mood] : undefined;
  const directiveKeys = [format, "cover", "comicPage", "board", "referenceImage", "noText"];
  if (typeof style !== "string" || !style.trim() || !pipeline
    || !templates.every(key => typeof values[key] === "string" && values[key].trim())
    || !directiveKeys.every(key => Object.hasOwn(pipeline, key) && typeof pipeline[key] === "string")) {
    throw new StoryError("Story prompt registry is incomplete");
  }
  return {
    templates: Object.fromEntries(templates.map(key => [key, values[key]])) as PromptSnapshot["templates"],
    style,
    directives: Object.fromEntries(directiveKeys.map(key => [key, pipeline[key]])
      .concat(["photo", "comicLayout", "motionShots", "motionBoard"].filter(key => typeof pipeline[key] === "string").map(key => [key, pipeline[key]]))) as PromptSnapshot["directives"],
  };
}

export function prompt(snapshot: PromptSnapshot, key: Template, data: Record<string, unknown>) {
  return renderPrompt(snapshot.templates[key], { style: snapshot.style, ...data });
}

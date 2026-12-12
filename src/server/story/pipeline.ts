import type { StoryFormat } from "../../shared/story";
import { prompt, type PromptSnapshot } from "./registry";

export type StoryInput = { story: string; theme?: string; photo?: string; registry: PromptSnapshot };
export type CastMember = { name: string; look: string; role?: string };
export type Balloon = { panel: number; side: string; text: string; speaker?: string };
/** `cast` and `speaker` are optional so plans stored before they existed still parse. */
export type Plan = {
  title: string; language: string; cover?: string; music?: string; visualIdentity: string; cast?: CastMember[];
  scenes: { visual: string; text?: string; lettering?: Balloon[] }[];
};
/** Each stage is a group of tasks that only depend on earlier stages, so a group's fal requests run in parallel. */
export const stages: Record<StoryFormat, string[][]> = {
  comicBook: [["plan"], ["reference"], ["cover", "page-1", "page-2"], ["export"]],
  childrensBook: [["plan"], ["reference"], ["cover", "storyboard"], ["split"], ["export"]],
  motionStory: [["plan"], ["reference"], ["storyboard", "music"], ["split"], ["export"]],
};
export const usesReference = (format: StoryFormat) => stages[format].some(group => group.includes("reference"));

export function parsePlan(raw: string, format: StoryFormat): Plan {
  const plan = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, "")) as Plan;
  const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
  if (!plan || !text(plan.title, 150) || !text(plan.language, 35) || !text(plan.visualIdentity, 3500)
    || !Array.isArray(plan.scenes) || plan.scenes.length !== (format === "comicBook" ? 2 : 4)
    || !plan.scenes.every(scene => scene && text(scene.visual, 3500))
    || !(format === "motionStory" ? text(plan.music, 2300) : text(plan.cover, 3500))) throw new Error("Invalid story plan");
  const cast = plan.cast;
  if (cast !== undefined && (!Array.isArray(cast) || cast.length < 1 || cast.length > 8
    || !cast.every(member => member && text(member.name, 40) && text(member.look, 600) && (member.role === undefined || text(member.role, 200)))
    || new Set(cast.map(member => member.name.trim().toLowerCase())).size !== cast.length)) throw new Error("Invalid cast");
  const castName = (speaker: unknown) => typeof speaker === "string"
    ? cast?.find(member => member.name.trim().toLowerCase() === speaker.trim().toLowerCase())?.name : undefined;
  // Models sometimes copy long story sentences into balloons; shorten them instead of discarding paid work.
  const clip = (value: string, max: number) => {
    const chars = [...value.trim()];
    if (value.trim().length <= max) return value.trim();
    while (chars.join("").length > max - 1) chars.pop(); // text() counts UTF-16 units
    const head = chars.join("");
    const cut = head.lastIndexOf(" ");
    return `${(cut > max / 2 ? head.slice(0, cut) : head).replace(/[\s,;:.!?—–-]+$/u, "")}…`;
  };
  for (const scene of plan.scenes) {
    if (format === "comicBook" && Array.isArray(scene.lettering)) {
      for (const line of scene.lettering) if (line && typeof line.text === "string") line.text = clip(line.text, 110);
    }
    if (format === "childrensBook" && !text(scene.text, 400)) throw new Error("Invalid page prose");
    if (format !== "comicBook") continue;
    if (!Array.isArray(scene.lettering) || scene.lettering.length > 6) throw new Error("Invalid dialogue");
    const slots = new Set<string>();
    for (const line of scene.lettering) {
      if (!line || ![1, 2, 3].includes(line.panel) || !["left", "right"].includes(line.side) || !text(line.text, 110)) throw new Error("Invalid balloon");
      const key = `${line.panel}:${line.side}`;
      if (slots.has(key)) throw new Error("Duplicate balloon");
      // With a cast, every balloon must name who says it so the page can stage that speaker under it.
      if (cast) {
        const name = castName(line.speaker);
        if (!name) throw new Error("Unknown speaker");
        line.speaker = name;
      } else if (line.speaker !== undefined && !text(line.speaker, 40)) throw new Error("Invalid balloon");
      slots.add(key);
    }
  }
  return plan;
}

export function submission(format: StoryFormat, stage: string, input: StoryInput, plan?: Plan, reference?: string) {
  const { registry, story } = input;
  const d = registry.directives;
  if (stage === "plan") {
    const count = format === "comicBook" ? 2 : 4;
    const scene = format === "comicBook" ? { visual: "panel instructions", lettering: [{ panel: 1, side: "left", speaker: "cast name", text: "words that cast member says aloud, at most 90 characters, never narration" }] }
      : format === "childrensBook" ? { visual: "illustration instructions", text: "localized prose" }
      : { visual: "single visual moment" };
    const schema = JSON.stringify({ language: "xx", title: "localized title", cover: "cover description",
      music: "music direction", visualIdentity: "art direction",
      cast: [{ name: "short unique name", look: "species or kind, build, colours, clothing, distinctive features", role: "role in the story" }], scenes: Array.from({ length: count }, () => scene) });
    return { endpoint: "openrouter/router", payload: {
      model: "openai/gpt-5.4-mini", max_tokens: 5000,
      prompt: prompt(registry, "story.director", { format, count, rules: d[format], schema, story, theme: input.theme }),
    } };
  }
  if (!plan) throw new Error("Missing plan");
  if (stage === "music") return { endpoint: "fal-ai/ace-step/prompt-to-audio", payload: {
    prompt: prompt(registry, "story.music", { direction: plan.music }), duration: 16, instrumental: true,
  } };
  const page = stage.startsWith("page-") ? plan.scenes[Number(stage.at(-1)) - 1] : undefined;
  const task = stage === "cover" ? d.cover : page ? d.comicPage : d.board;
  const quadrants = ["Top left", "Top right", "Bottom left", "Bottom right"];
  // Character descriptions are data the templates wrap with their own wording; empty for plans without a cast.
  const cast = (plan.cast ?? []).map(member => `${member.name}: ${member.look}${member.role ? ` (${member.role})` : ""}`).join("\n");
  const speakers = (page?.lettering ?? []).filter(line => line.speaker)
    .sort((a, b) => a.panel - b.panel || a.side.localeCompare(b.side))
    .map(line => `Strip ${line.panel}: ${line.speaker} speaks and stands on the ${line.side} side`).join("\n");
  const description = stage === "reference"
    ? prompt(registry, "story.reference", { identity: plan.visualIdentity, cast, photo: input.photo ? d.photo : "" })
    : prompt(registry, "story.image", {
      identity: plan.visualIdentity, task, reference: reference ? d.referenceImage : "",
      content: stage === "cover" ? plan.cover : page ? page.visual : plan.scenes.map((item, index) => `${quadrants[index]}: ${item.visual}`).join("\n"),
      textRules: d.noText, photo: "", cast, speakers,
    });
  const image_size = stage === "reference" ? { width: 1536, height: 1536 }
    : stage !== "storyboard" ? { width: 1024, height: 1536 }
    : format === "motionStory" ? { width: 2560, height: 1440 } : { width: 1536, height: 1536 };
  // The raw photo only feeds the reference sheet; later stages inherit the likeness in-style from it.
  const imageUrls = (stage === "reference" ? [input.photo] : [reference]).filter((image): image is string => Boolean(image));
  const endpoint = imageUrls.length ? "openai/gpt-image-2.5/flare/edit" : "openai/gpt-image-2.5/flare/text-to-image";
  return { endpoint, payload: { prompt: description, ...(imageUrls.length ? { image_urls: imageUrls } : {}),
    image_size, num_images: 1, quality: "medium", output_format: "png" } };
}

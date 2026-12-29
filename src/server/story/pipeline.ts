import type { StoryFormat } from "../../shared/story";
import { comicLayout } from "./comic-layout";
import { StoryError } from "./log";
import { prompt, type PromptSnapshot } from "./registry";

export type StoryInput = { story: string; theme?: string; photo?: string; registry: PromptSnapshot };
export type CastMember = { name: string; look: string; role?: string };
/**
 * `at` is where the tail points: the planned position of the speaker's head, or of the source of a hidden voice, as a fraction of the strip's width.
 * `voice` marks an unseen speaker: "hidden" behind something the picture shows, or "outside" the picture, where the balloon's tail leaves through the side.
 */
export type Balloon = { panel: number; side: string; text: string; speaker?: string; at?: number; voice?: "hidden" | "outside" };
/**
 * The stored plan. `cast`, `speaker`, `figures` and `coverFigures` are optional so plans stored before they existed still parse.
 * `figures` are the cast members visible in a scene; when present, an image prompt describes only them.
 * `heads` places the characters of each comic strip for the layout guide, as fractions of the width.
 */
export type Plan = {
  title: string; language: string; cover?: string; music?: string; visualIdentity: string; cast?: CastMember[]; coverFigures?: string[];
  scenes: { visual: string; text?: string; lettering?: Balloon[]; figures?: string[]; heads?: number[][] }[];
};
/** Each stage is a group of tasks that only depend on earlier stages, so a group's fal requests run in parallel. */
export const stages: Record<StoryFormat, string[][]> = {
  comicBook: [["plan"], ["reference"], ["cover", "page-1", "page-2"], ["export"]],
  childrensBook: [["plan"], ["reference"], ["cover", "storyboard"], ["split"], ["export"]],
  motionStory: [["plan"], ["reference"], ["storyboard", "music"], ["split"], ["export"]],
};
export const usesReference = (format: StoryFormat) => stages[format].some(group => group.includes("reference"));

const stripsPerPage = 3;
const stripCount = 6;
const pageCount = 4;
/** Films by number of shots: seconds of music, and the storyboard's cells and size. Four-shot films were made before the registry asked for six. */
const films = {
  4: { seconds: 16, cells: ["Top left", "Top right", "Bottom left", "Bottom right"], board: { width: 2560, height: 1440 } },
  6: { seconds: 12, cells: ["Top left", "Top right", "Middle left", "Middle right", "Bottom left", "Bottom right"], board: { width: 2048, height: 1728 } },
};
/** Pictures the planner is asked for. The prompt snapshot decides the shots of a film, so a job keeps the count its prompts describe; after planning, the plan's own scenes count. */
export function pictureCount(format: StoryFormat, { directives }: PromptSnapshot) {
  if (format === "motionStory") return directives.motionShots === "6" && directives.motionBoard ? 6 : 4;
  return format === "comicBook" ? stripCount : pageCount;
}

/** Strict-mode schema for the plan request. It mirrors parsePlan, which stays the final validator: lengths, unique names and slots, and known speakers are checked only there. */
export function planSchema(format: StoryFormat, count: number) {
  const string = (description: string) => ({ type: "string", description });
  const object = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
  const list = (items: object, minItems: number, maxItems: number) => ({ type: "array", items, minItems, maxItems });
  const comic = format === "comicBook", book = format === "childrensBook";
  const picture = {
    moment: string("The one instant shown, in English, only what can be seen"),
    setting: string("Place, background and visible props, in English"),
    figures: list(object({
      name: string("Exact name of a cast member"), wearing: string("Everything this character wears at this instant, or 'nothing' for an unclothed animal"),
      // The reference sheet shows the usual look, so an item that came off is drawn anyway unless the picture says it is gone.
      missing: string("Items of this character's look that are taken off, lost or given away at this instant, and what is bare instead, such as 'the usual hat, nothing on the head'; empty when none"),
      doing: string("Pose, expression, gaze and anything held"),
    }), 0, 5),
  };
  // Not every provider enforces array lengths; numbering the entries keeps the model at the right count.
  const numbered = (count: number, properties: Record<string, object>) => list(object({
    number: { type: "integer", enum: Array.from({ length: count }, (_, index) => index + 1) }, ...properties }), count, count);
  const strips = numbered(count, {
    ...picture,
    dialogue: list(object({
      speaker: string("Exact name of a cast member"), text: string("Words said aloud, at most 90 characters"),
      heardFrom: string("Empty when the speaker is visible or outside the picture; otherwise the visible thing the voice comes from"),
    }), 0, 2),
  });
  const shots = numbered(count, picture);
  const pages = numbered(count, { text: string("Localized prose for the page, at most 400 characters, a line break before each new speaker"), ...picture });
  return object({
    language: string("Language code of the story"), title: string("Localized title, at most 150 characters"),
    // Written before the pictures so the model settles the story's shape first; parsePlan drops it.
    outline: string("What each strip, page or shot tells, in story order, one short sentence each"),
    ...(comic || book ? { cover: object(picture) } : {}), ...(comic || book ? {} : { music: string("Music direction") }), visualIdentity: string("Shared art direction"),
    cast: list(object({
      name: string("Short unique name, at most 40 characters"), look: string("Species or kind first, then appearance, at most 600 characters"),
      role: string("Role in the story, at most 200 characters"),
    }), 1, 8),
    ...(comic ? { strips } : book ? { pages } : { shots }),
  });
}

type PlanResult = { output?: unknown; choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }[] } | null;
/** The model's text from a completed plan request. Receipts issued before the chat completions endpoint hold it in `output`. */
export function planOutput(result: PlanResult): string {
  const output = result?.output ?? result?.choices?.[0]?.message?.content;
  if (typeof output !== "string") throw new StoryError("Missing plan output");
  return output;
}

const finishReasons = ["stop", "length", "content_filter", "tool_calls", "error"];
/** Why the model stopped, as loggable values: a refusal or a cut-off answer looks like any other invalid plan otherwise. */
export function planOutcome(result: PlanResult): { finishReason?: string; refused: boolean } {
  if (result?.output != null) return { refused: false }; // this shape has no finish reason
  const choice = result?.choices?.[0];
  return { finishReason: finishReasons.find(reason => reason === choice?.finish_reason) ?? "unknown", refused: Boolean(choice?.message?.refusal) };
}

type Picture = { moment?: unknown; setting?: unknown; figures?: { name?: unknown; wearing?: unknown; missing?: unknown; doing?: unknown }[] };
type Strip = Picture & { dialogue?: { speaker?: unknown; text?: unknown; heardFrom?: unknown }[] };
const words = (value: unknown) => typeof value === "string" ? value.trim() : "";
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A picture as an image instruction, with each character once and its current clothes. `order` holds names from left to right. */
function describe(picture: Picture | undefined, cast: CastMember[], order: string[] = []) {
  if (!picture || !words(picture.moment) || !Array.isArray(picture.figures)) throw new StoryError("Invalid picture");
  const figures = new Map<string, string>();
  for (const figure of picture.figures) {
    const name = cast.find(member => sameName(words(member?.name), words(figure?.name)))?.name;
    if (!name) throw new StoryError("Unknown figure");
    if (!figures.has(name)) figures.set(name, `${name}${words(figure.wearing) ? `, wearing ${words(figure.wearing)}` : ""}${words(figure.missing) ? `; NOT wearing ${words(figure.missing)}` : ""}: ${words(figure.doing)}`);
  }
  const names = [...figures.keys()];
  // Speakers take their balloon's side; everyone else keeps the planned order between them.
  const [first, last] = [order[0], order[1]].map(name => names.includes(name) ? name : undefined);
  const sorted = [first, ...names.filter(name => name !== first && name !== last), last].filter((name): name is string => Boolean(name));
  const text = [words(picture.moment), words(picture.setting) && `Setting: ${words(picture.setting)}`,
    sorted.length ? `Exactly ${sorted.length} character${sorted.length > 1 ? "s" : ""}, from left to right, each drawn once:\n${sorted.map(name => `- ${figures.get(name)}`).join("\n")}`
      : "No characters are visible."].filter(Boolean).join("\n");
  return { text, names: sorted };
}

const rightToLeft = /^(ar|fa|he|iw|ur|ps|yi|dv|ckb|sd|ug)\b/i;

/**
 * Turns the planned strips of one page into the stored scene. Balloons at the same height are read in the language's
 * direction, so the first speaker gets the leading side and the drawing follows the balloons, never the reverse.
 */
function compileStrips(strips: Strip[], cast: CastMember[], language: string) {
  const sides = rightToLeft.test(language) ? ["right", "left"] : ["left", "right"];
  const lettering: Balloon[] = [];
  const figures = new Set<string>();
  const heads: number[][] = [];
  const visual = strips.map((strip, index) => {
    if (!strip || !Array.isArray(strip.dialogue)) throw new StoryError("Invalid dialogue");
    const lines: { speaker: string; text: string; heardFrom: string }[] = [];
    for (const line of strip.dialogue) {
      const speaker = cast.find(member => sameName(words(member?.name), words(line?.speaker)))?.name;
      if (!speaker) throw new StoryError("Unknown speaker");
      const said = words(line.text).replace(/[,،、]$/u, "."); // a line cut before its "she said" keeps the comma
      if (!said) continue;
      const earlier = lines.find(item => item.speaker === speaker);
      if (earlier) earlier.text += ` ${said}`;
      else lines.push({ speaker, text: said, heardFrom: words(line.heardFrom) });
    }
    if (lines.length > 2) throw new StoryError("Invalid dialogue");
    const visible = (name: string) => (strip.figures ?? []).some(figure => sameName(words(figure?.name), name));
    // A lone speaker stands where the plan puts them: the trailing side only when listed last among several figures.
    const planned = strip.figures ?? [];
    const alone = lines.length === 1 && (visible(lines[0].speaker) ? planned.length > 1 && sameName(words(planned.at(-1)?.name), lines[0].speaker) : planned.length > 0);
    const placed = lines.map((line, at) => ({ ...line, side: alone ? "right" : lines.length === 1 ? "left" : sides[at] }));
    const at = (side: string) => placed.find(line => line.side === side)?.speaker ?? "";
    const picture = describe(strip, cast, [at("left"), at("right")]);
    picture.names.forEach(name => figures.add(name));
    // Characters spread evenly; one alone stands under their own balloon, or across from the voice they hear.
    const side = placed.length === 1 && (placed[0].side === "left") === visible(placed[0].speaker) ? 0.33 : placed.length ? 0.67 : 0.5;
    const places = picture.names.length === 1 ? [side] : picture.names.map((_, index) => (index + 0.5) / picture.names.length);
    heads.push(places);
    // A hidden voice comes from the character holding its source ("the radio in Ann's hand"), or from its own edge of the strip, where the prompt puts the source.
    const source = (line: { side: string; heardFrom: string }) => places[picture.names.findIndex(name => line.heardFrom.toLowerCase().includes(`${name.toLowerCase()}'s `))]
      ?? (line.side === "left" ? 0.1 : 0.9);
    const round = (value: number) => Math.round(value * 100) / 100;
    const sources = placed.filter(line => !visible(line.speaker) && line.heardFrom).map(line => `\nOn the ${line.side} side: ${line.heardFrom}.`).join("");
    for (const line of placed) lettering.push({ panel: index + 1, side: line.side, speaker: line.speaker, text: line.text,
      ...(visible(line.speaker) ? { at: round(places[picture.names.indexOf(line.speaker)]) } : line.heardFrom ? { at: round(source(line)), voice: "hidden" } : { voice: "outside" }) });
    return `Strip ${index + 1}: ${picture.text}${sources}`;
  }).join("\n\n");
  return { visual, lettering, figures: [...figures], heads };
}

type PlannedStory = Record<string, unknown> & { cast?: CastMember[]; cover?: Picture; strips?: Strip[]; pages?: (Picture & { text?: string })[]; shots?: Picture[] };
/** The planner answers with one picture per strip, page or shot; images, viewer and renderer read the scene form that is stored. */
function compilePlan(planned: PlannedStory, count: number): Plan {
  const cast = Array.isArray(planned.cast) ? planned.cast : [];
  const pictures = planned.strips ?? planned.pages ?? planned.shots;
  if (!Array.isArray(pictures) || pictures.length !== count) throw new StoryError("Invalid picture count");
  const cover = planned.shots ? undefined : describe(planned.cover, cast);
  return { title: planned.title, language: planned.language, visualIdentity: planned.visualIdentity, cast: planned.cast,
    ...(cover ? { cover: cover.text, coverFigures: cover.names } : { music: planned.music }),
    scenes: planned.strips
      ? [0, stripsPerPage].map(start => compileStrips(planned.strips!.slice(start, start + stripsPerPage), cast, words(planned.language)))
      : (planned.pages ?? planned.shots!).map((page: Picture & { text?: string }) => {
        const picture = describe(page, cast);
        return { visual: picture.text, figures: picture.names, ...(planned.pages ? { text: page.text } : {}) };
      }),
  } as Plan;
}

/** `shots` is the number of shots a new film plan must have; a stored film keeps its own four or six. */
export function parsePlan(raw: string, format: StoryFormat, shots?: number): Plan {
  let plan: Plan;
  try { plan = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, "")) as Plan; }
  catch { throw new StoryError("Invalid plan JSON"); } // the native message quotes the plan
  const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
  if (plan && { comicBook: "strips", childrensBook: "pages", motionStory: "shots" }[format] in plan) {
    const planned = plan as unknown as PlannedStory;
    plan = compilePlan(planned, format === "comicBook" ? stripCount : format === "childrensBook" ? pageCount : shots ?? (planned.shots?.length === 6 ? 6 : 4));
  }
  if (!plan || !text(plan.title, 150) || !text(plan.language, 35) || !text(plan.visualIdentity, 3500)
    || !Array.isArray(plan.scenes) || !(format === "comicBook" ? [2] : format === "childrensBook" ? [pageCount] : shots ? [shots] : [4, 6]).includes(plan.scenes.length)
    || !plan.scenes.every(scene => scene && text(scene.visual, 7000))
    || !(format === "motionStory" ? text(plan.music, 2300) : text(plan.cover, 3500))) throw new StoryError("Invalid story plan");
  // Models sometimes copy long story sentences into balloons or overrun a character description; shorten those instead of discarding paid work.
  const clip = (value: string, max: number) => {
    const chars = [...value.trim()];
    if (value.trim().length <= max) return value.trim();
    while (chars.join("").length > max - 1) chars.pop(); // text() counts UTF-16 units
    const head = chars.join("");
    const cut = head.lastIndexOf(" ");
    return `${(cut > max / 2 ? head.slice(0, cut) : head).replace(/[\s,;:.!?—–-]+$/u, "")}…`;
  };
  const cast = plan.cast;
  // The strict schema requires a role, so a character without one arrives as an empty string.
  if (Array.isArray(cast)) for (const member of cast) if (typeof member?.role === "string" && !member.role.trim()) delete member.role;
  if (Array.isArray(cast)) for (const member of cast) {
    if (typeof member?.look === "string") member.look = clip(member.look, 600);
    if (typeof member?.role === "string") member.role = clip(member.role, 200);
  }
  if (cast !== undefined && (!Array.isArray(cast) || cast.length < 1 || cast.length > 8
    || !cast.every(member => member && text(member.name, 40) && text(member.look, 600) && (member.role === undefined || text(member.role, 200)))
    || new Set(cast.map(member => member.name.trim().toLowerCase())).size !== cast.length)) throw new StoryError("Invalid cast");
  const castName = (speaker: unknown) => typeof speaker === "string"
    ? cast?.find(member => member.name.trim().toLowerCase() === speaker.trim().toLowerCase())?.name : undefined;
  for (const scene of plan.scenes) {
    if (format === "comicBook" && Array.isArray(scene.lettering)) {
      for (const line of scene.lettering) if (line && typeof line.text === "string") line.text = clip(line.text, 110);
    }
    if (format === "childrensBook" && typeof scene.text === "string") scene.text = scene.text.trim().replace(/\s*\n\s*/g, "\n");
    if (format === "childrensBook" && !text(scene.text, 400)) throw new StoryError("Invalid page prose");
    if (format !== "comicBook") continue;
    if (!Array.isArray(scene.lettering) || scene.lettering.length > 6) throw new StoryError("Invalid dialogue");
    const slots = new Set<string>();
    for (const line of scene.lettering) {
      if (!line || ![1, 2, 3].includes(line.panel) || !["left", "right"].includes(line.side) || !text(line.text, 110)) throw new StoryError("Invalid balloon");
      const key = `${line.panel}:${line.side}`;
      if (slots.has(key)) throw new StoryError("Duplicate balloon");
      // With a cast, every balloon must name who says it so the page can stage that speaker under it.
      if (cast) {
        const name = castName(line.speaker);
        if (!name) throw new StoryError("Unknown speaker");
        line.speaker = name;
      } else if (line.speaker !== undefined && !text(line.speaker, 40)) throw new StoryError("Invalid balloon");
      slots.add(key);
    }
  }
  return plan;
}

/** Staging every picture with its clothes and voices needs a planner that reasons; `maxTokens` includes that reasoning. */
const planner = { endpoint: "openrouter/router/openai/v1/chat/completions", model: "anthropic/claude-sonnet-5.6", effort: "medium", maxTokens: 20_000 };
const images = { create: "openai/gpt-image-2.5/flare/text-to-image", edit: "openai/gpt-image-2.5/flare/edit", quality: "medium" };
const music = { endpoint: "fal-ai/ace-step/prompt-to-audio" };

export function submission(format: StoryFormat, stage: string, input: StoryInput, plan?: Plan, reference?: string) {
  const { registry, story } = input;
  const d = registry.directives;
  if (stage === "plan") {
    const count = pictureCount(format, registry);
    const picture = { moment: "the one instant shown", setting: "place, background and visible props",
      figures: [{ name: "cast name", wearing: "everything worn at this instant", missing: "", doing: "pose, expression, gaze, anything held" }] };
    const times = (entry: object) => Array.from({ length: count }, (_, index) => ({ number: index + 1, ...entry }));
    const cast = [{ name: "short unique name", look: "species or kind, build, colours, clothing, distinctive features", role: "role in the story" }];
    const base = { language: "xx", title: "localized title" };
    const schema = JSON.stringify(format === "motionStory"
      ? { ...base, outline: "the parts in order", music: "music direction", visualIdentity: "art direction", cast, shots: times(picture) }
      : { ...base, outline: "the parts in order", cover: picture, visualIdentity: "art direction", cast, ...(format === "comicBook"
        ? { strips: times({ ...picture, dialogue: [{ speaker: "cast name", text: "words said aloud, at most 90 characters, never narration", heardFrom: "" }] }) }
        : { pages: times({ text: "localized prose", ...picture }) }) });
    // OpenAI-compatible passthrough to OpenRouter: unlike `openrouter/router`, it accepts response_format.
    return { endpoint: planner.endpoint, payload: {
      model: planner.model, max_tokens: planner.maxTokens, reasoning: { effort: planner.effort },
      messages: [{ role: "user", content: prompt(registry, "story.director", { format, count, rules: d[format], schema, story, theme: input.theme }) }],
      response_format: { type: "json_schema", json_schema: { name: "story_plan", strict: true, schema: planSchema(format, count) } },
      provider: { require_parameters: true }, // route only to providers that enforce the schema
    } };
  }
  if (!plan) throw new StoryError("Missing plan");
  const film = films[plan.scenes.length === 6 ? 6 : 4];
  if (stage === "music") return { endpoint: music.endpoint, payload: {
    prompt: prompt(registry, "story.music", { direction: plan.music, seconds: film.seconds }), duration: film.seconds, instrumental: true,
  } };
  const page = stage.startsWith("page-") ? plan.scenes[Number(stage.at(-1)) - 1] : undefined;
  const task = stage === "cover" ? d.cover : page ? d.comicPage : plan.scenes.length === 6 ? d.motionBoard : d.board;
  // Character descriptions are data the templates wrap with their own wording; empty for plans without a cast.
  const shown = stage === "cover" ? plan.coverFigures : page?.figures;
  const cast = (plan.cast ?? []).filter(member => !shown || shown.includes(member.name)).map(member => `${member.name}: ${member.look}${member.role ? ` (${member.role})` : ""}`).join("\n");
  const speakers = (page?.lettering ?? []).filter(line => line.speaker)
    .sort((a, b) => a.panel - b.panel || a.side.localeCompare(b.side))
    // An unseen speaker is never named: a name in the prompt is enough for the image model to draw them.
    .map(line => line.voice ? `Strip ${line.panel}: keep the top ${line.side} clear` : `Strip ${line.panel}: ${line.speaker} speaks and stands on the ${line.side} side`).join("\n");
  // Jobs whose prompt snapshot predates the layout guide are drawn without it.
  const layout = Boolean(page?.heads && reference && d.comicLayout);
  const description = stage === "reference"
    ? prompt(registry, "story.reference", { identity: plan.visualIdentity, cast, photo: input.photo ? d.photo : "" })
    : prompt(registry, "story.image", {
      identity: plan.visualIdentity, task, reference: reference ? d.referenceImage : "",
      layout: layout ? d.comicLayout : "",
      content: stage === "cover" ? plan.cover : page ? page.visual : plan.scenes.map((item, index) => `${film.cells[index]}: ${item.visual}`).join("\n"),
      textRules: d.noText, photo: "", cast, speakers,
    });
  const image_size = stage === "reference" ? { width: 1536, height: 1536 }
    : stage !== "storyboard" ? { width: 1024, height: 1536 }
    : format === "motionStory" ? film.board : { width: 1536, height: 1536 };
  // The raw photo only feeds the reference sheet; later stages inherit the likeness in-style from it.
  const imageUrls = (stage === "reference" ? [input.photo] : [reference, layout ? comicLayout(page!.heads!) : undefined]).filter((image): image is string => Boolean(image));
  const endpoint = imageUrls.length ? images.edit : images.create;
  return { endpoint, payload: { prompt: description, ...(imageUrls.length ? { image_urls: imageUrls } : {}),
    image_size, num_images: 1, quality: images.quality, output_format: "png" } };
}

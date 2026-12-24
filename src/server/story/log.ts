/** An error whose message is one of our own constants, so it is safe to log. Never build the message from input or a response body. */
export class StoryError extends Error {
  override name = "StoryError";
  constructor(message: string, readonly httpStatus?: number) { super(message); }
  get code() { return this.message.toLowerCase().replace(/[^a-z\d]+/g, "_"); }
}

/** Plain errors from shared modules whose whole message is a fixed code. */
const knownCodes = ["invalid_fal_daily_limit", "prompt_registry_invalid", "prompt_registry_unavailable", "images_binding_not_configured",
  "reference_input_unavailable", "reference_transform_failed", "reference_transform_empty", "story_storage_unavailable"];

/** Other errors can quote private text (JSON.parse does), so only their type is reported. */
export function errorFields(error: unknown) {
  if (error instanceof StoryError) return { errorType: error.name, errorCode: error.code, ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }) };
  if (!(error instanceof Error)) return { errorType: "unknown", errorCode: "unexpected_error" };
  return { errorType: error.name, errorCode: knownCodes.includes(error.message) ? error.message : "unexpected_error" };
}

/** A story ID taken from a request can be any text; only a UUID is logged. */
export const requestJobId = (id: unknown) => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id : null;

type Fields = Record<string, string | number | boolean | null | undefined>;
/** Structured story logs carry IDs, stages, counters and codes only: no user ids, story text, prompts, bodies or URLs. */
export const logFailure = (event: string, fields: Fields) => console.error({ event, ...fields });
export const logMilestone = (event: string, fields: Fields) => console.info({ event, ...fields });

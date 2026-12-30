/** An error whose message is one of our own constants, so it is safe to log. Never build the message from input or a response body. */
export class SafeError extends Error {
  override name = "SafeError";
  constructor(message: string, readonly httpStatus?: number) { super(message); }
  get code() { return this.message.toLowerCase().replace(/[^a-z\d]+/g, "_"); }
}

/** Plain errors from other modules whose whole message is a fixed code. */
const knownCodes = ["invalid_fal_daily_limit", "prompt_registry_invalid", "prompt_registry_unavailable", "images_binding_not_configured",
  "reference_input_unavailable", "reference_transform_failed", "reference_transform_empty", "story_storage_unavailable",
  "fal_key_not_configured", "unsupported_portrait_model", "paid_generation_disabled", "upload_expired", "portrait_prompt_unavailable", "portrait_prompt_invalid",
  "portrait_storage_unavailable", "watermark_input_unavailable", "watermark_invalid_dimensions", "watermark_transform_failed", "watermark_empty_result"];

/** Other errors can quote private text (JSON.parse does), so only their type is reported. */
export function errorFields(error: unknown) {
  if (error instanceof SafeError) return { errorType: error.name, errorCode: error.code, ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }) };
  if (!(error instanceof Error)) return { errorType: "unknown", errorCode: "unexpected_error" };
  return { errorType: error.name, errorCode: knownCodes.includes(error.message) ? error.message : "unexpected_error" };
}

/** An ID taken from a request or a storage key can be any text; only a UUID is logged. */
export const requestJobId = (id: unknown) => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id : null;

type Fields = Record<string, string | number | boolean | null | undefined>;
/** Structured logs carry IDs, stages, counters and codes only: no user ids, user content, prompts, bodies or URLs. */
export const logFailure = (event: string, fields: Fields) => console.error({ event, ...fields });
export const logMilestone = (event: string, fields: Fields) => console.info({ event, ...fields });

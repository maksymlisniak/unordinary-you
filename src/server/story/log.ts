/** An error whose message is one of our own constants, so it is safe to log. Never build the message from input or a response body. */
export class StoryError extends Error {
  override name = "StoryError";
  constructor(message: string, readonly httpStatus?: number) { super(message); }
  get code() { return this.message.toLowerCase().replace(/[^a-z\d]+/g, "_"); }
}

/** Other errors can quote private text (JSON.parse does), so only their type is reported. */
export function errorFields(error: unknown) {
  if (error instanceof StoryError) return { errorType: error.name, errorCode: error.code, ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }) };
  const badLimit = error instanceof Error && error.message === "invalid_fal_daily_limit";
  return { errorType: error instanceof Error ? error.name : "unknown", errorCode: badLimit ? "invalid_fal_daily_limit" : "unexpected_error" };
}

type Fields = Record<string, string | number | boolean | null | undefined>;
/** Structured story logs carry IDs, stages, counters and codes only: no user ids, story text, prompts, bodies or URLs. */
export const logFailure = (event: string, fields: Fields) => console.error({ event, ...fields });
export const logMilestone = (event: string, fields: Fields) => console.info({ event, ...fields });

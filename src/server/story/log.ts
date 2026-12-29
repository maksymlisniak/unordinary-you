import { SafeError } from "../log";

export class StoryError extends SafeError {
  override name = "StoryError";
}

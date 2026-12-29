import { falAdapter } from "./fal/adapter";
import type { ProviderEnv, ProviderOptions, Providers } from "./types";

export { ProviderError } from "./types";
export type {
  AudioInput, Channel, ImageInput, MediaOutput, ProviderEnv, ProviderOptions, Providers, Result, Submission, TextInput, TextOutput,
} from "./types";
export type { AudioModel, ImageModel, TextModel } from "./models";

/** Every model in the catalog is served by fal today. */
export function createProviders(env: ProviderEnv, options?: ProviderOptions): Providers {
  return falAdapter(env, options);
}

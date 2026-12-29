import { falModels, type FalModelId } from "./fal/models";
import { FalProvider } from "./fal/provider";
import { falAdapter } from "./fal/adapter";
import type { PortraitProvider, ProviderEnv, ProviderOptions, Providers } from "./types";

export { ProviderError, ProviderRejectedError } from "./types";
export type {
  AudioInput, Channel, ImageInput, MediaOutput, PortraitProvider, ProviderEnv, ProviderOptions, Providers, Result, Submission, TextInput, TextOutput,
} from "./types";
export type { AudioModel, ImageModel, TextModel } from "./models";

/** Every model in the catalog is served by fal today. */
export function createProviders(env: ProviderEnv, options?: ProviderOptions): Providers {
  return falAdapter(env, options);
}

export type PortraitModelId = FalModelId;

export function getPortraitModel(id: string) {
  if (Object.hasOwn(falModels, id)) return falModels[id as FalModelId];
  throw new Error("unsupported_portrait_model");
}

/** Resolve a saved model ID to its provider without exposing provider settings to callers. */
export function createPortraitProvider(id: string, env: ProviderEnv): PortraitProvider {
  if (Object.hasOwn(falModels, id)) {
    const key = env.FAL_KEY ?? env.FAL_API_KEY;
    if (!key) throw new Error("fal_key_not_configured");
    return new FalProvider(key, falModels[id as FalModelId]);
  }
  throw new Error("unsupported_portrait_model");
}

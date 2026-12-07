import { falModels, type FalModelId } from "./fal/models";
import { FalProvider } from "./fal/provider";
import type { PortraitProvider } from "./types";

export { ProviderRejectedError } from "./types";
export type { PortraitProvider } from "./types";

/** Bindings used only by the provider registry and its adapters. */
export type ProviderEnv = { FAL_KEY?: string; FAL_API_KEY?: string };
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

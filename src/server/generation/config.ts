import { portraitModels, type PortraitModelId } from "./models";

/** Change the default here or set PORTRAIT_MODEL_ID in the Worker environment. */
export const DEFAULT_PORTRAIT_MODEL: PortraitModelId = "gpt-image-2.5-flare-low";

export function getPortraitModel(id: string) {
  if (!Object.hasOwn(portraitModels, id)) throw new Error("unsupported_portrait_model");
  return portraitModels[id as PortraitModelId];
}

export function selectedPortraitModel(configuredId?: string) {
  return getPortraitModel(configuredId ?? DEFAULT_PORTRAIT_MODEL);
}

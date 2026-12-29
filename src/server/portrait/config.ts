import { getPortraitModel, type PortraitModelId } from "../providers";

/** Change the default here or set PORTRAIT_MODEL_ID in the Worker environment. */
export const DEFAULT_PORTRAIT_MODEL: PortraitModelId = "gpt-image-2.5-flare-low";

export function selectedPortraitModel(configuredId?: string) {
  return getPortraitModel(configuredId ?? DEFAULT_PORTRAIT_MODEL);
}

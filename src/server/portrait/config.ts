/** What a portrait asks for. The preset name, not the model name, is saved in `model_id`. */
const presets = {
  "gpt-image-2.5-flare-low": {
    id: "gpt-image-2.5-flare-low",
    model: "gpt-image-2.5-flare",
    quality: "low",
    // 3:4 portrait to match the style previews; both sides are multiples of 16 as GPT Image custom sizes require.
    outputSize: { width: 960, height: 1280 },
    outputFormat: "webp",
    inputImage: { format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82 },
  },
} as const;

type PortraitModelId = keyof typeof presets;

/** Change the default here or set PORTRAIT_MODEL_ID in the Worker environment. */
export const DEFAULT_PORTRAIT_MODEL: PortraitModelId = "gpt-image-2.5-flare-low";

export function getPortraitModel(id: string) {
  if (Object.hasOwn(presets, id)) return presets[id as PortraitModelId];
  throw new Error("unsupported_portrait_model");
}

export function selectedPortraitModel(configuredId?: string) {
  return getPortraitModel(configuredId ?? DEFAULT_PORTRAIT_MODEL);
}

/** fal model definitions and published pricing metadata. */
export const falModels = {
  "gpt-image-2.5-flare-low": {
    id: "gpt-image-2.5-flare-low",
    name: "GPT Image 2.5 Flare (Low)",
    provider: "fal",
    operation: "image-edit",
    inputImage: { format: "image/jpeg", maxWidth: 1024, maxHeight: 1024, quality: 82 },
    providerModel: "openai/gpt-image-2.5/flare/edit",
    requestNamespace: "openai/gpt-image-2.5",
    quality: "low",
    // 3:4 portrait to match the style previews; both sides are multiples of 16 as GPT Image custom sizes require.
    outputSize: { width: 960, height: 1280 },
    pricing: {
      currency: "USD",
      basis: "token" ,
      textInputPerMillion: 5,
      imageInputPerMillion: 8,
      outputPerMillion: 30,
      cachedTextInputPerMillion: 1.25,
      cachedImageInputPerMillion: 2,
      exampleSquareEditUsd: 0.0142,
      exampleAssumptions: "One 1024x1024 reference image and a short prompt; actual token usage varies; output is 960x1280.",
      source: "https://fal.ai/gpt-image-2.5",
      sourceUpdatedAt: "2026-09-10",
    },
  },
} as const;

export type FalModelId = keyof typeof falModels;

export type FalModel = {
  providerModel: string;
  requestNamespace: string;
  quality: string;
  outputSize: { width: number; height: number };
};

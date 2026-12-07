/** Provider-independent model identifiers and published pricing metadata. */
export const portraitModels = {
  "gpt-image-2.5-flare-low": {
    id: "gpt-image-2.5-flare-low",
    name: "GPT Image 2.5 Flare (Low)",
    provider: "fal",
    operation: "image-edit",
    providerModel: "openai/gpt-image-2.5/flare/edit",
    requestNamespace: "openai/gpt-image-2.5",
    quality: "low",
    outputSize: { width: 1024, height: 1024 },
    pricing: {
      currency: "USD",
      basis: "token" ,
      textInputPerMillion: 5,
      imageInputPerMillion: 8,
      outputPerMillion: 30,
      cachedTextInputPerMillion: 1.25,
      cachedImageInputPerMillion: 2,
      exampleSquareEditUsd: 0.0142,
      exampleAssumptions: "One 1024x1024 reference image and a short prompt; actual token usage varies.",
      source: "https://fal.ai/gpt-image-2.5",
      sourceUpdatedAt: "2026-09-10",
    },
  },
} as const;

export type PortraitModelId = keyof typeof portraitModels;

export type PortraitModel = {
  providerModel: string;
  requestNamespace: string;
  quality: string;
  outputSize: { width: number; height: number };
};

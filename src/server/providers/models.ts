/**
 * The models callers can ask for by name, by output type. Quality, size and reasoning are inputs, not part of an entry.
 * For fal, `requestNamespace` is the part of the endpoint that status and result URLs use.
 */
export const textModels = {
  "claude-sonnet-5.6": {
    provider: "fal",
    endpoint: "openrouter/router/openai/v1/chat/completions",
    providerModel: "anthropic/claude-sonnet-5.6",
    requestNamespace: "openrouter/router",
    // OpenRouter's rate. fal bills this route by tokens without publishing its rate or any markup, so the real charge may differ.
    pricing: {
      currency: "USD", basis: "token", inputPerMillion: 2, outputPerMillion: 10,
      source: "https://openrouter.ai/anthropic/claude-sonnet-5.6", checkedAt: "2026-12-29",
    },
  },
} as const;

export const imageModels = {
  "gpt-image-2.5-flare": {
    provider: "fal",
    endpoints: { withReferences: "openai/gpt-image-2.5/flare/edit", withoutReferences: "openai/gpt-image-2.5/flare/text-to-image" },
    requestNamespace: "openai/gpt-image-2.5",
    pricing: {
      currency: "USD", basis: "token", textInputPerMillion: 5, imageInputPerMillion: 8, outputPerMillion: 30,
      cachedTextInputPerMillion: 1.25, cachedImageInputPerMillion: 2,
      source: "https://fal.ai/gpt-image-2.5", checkedAt: "2026-12-29",
    },
  },
} as const;

export const audioModels = {
  "ace-step": {
    provider: "fal",
    endpoint: "fal-ai/ace-step/prompt-to-audio",
    requestNamespace: "fal-ai/ace-step",
    pricing: {
      currency: "USD", basis: "second", outputPerSecond: 0.0002,
      source: "https://fal.ai/models/fal-ai/ace-step/prompt-to-audio", checkedAt: "2026-12-29",
    },
  },
} as const;

export type TextModel = keyof typeof textModels;
export type ImageModel = keyof typeof imageModels;
export type AudioModel = keyof typeof audioModels;

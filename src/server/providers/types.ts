import { SafeError } from "../log";
import type { AudioModel, ImageModel, TextModel } from "./models";

/** Bindings used only by the provider registry and its adapters. */
export type ProviderEnv = { FAL_KEY?: string; FAL_API_KEY?: string };

export type TextInput = {
  prompt: string;
  /** Strict JSON output. */
  schema?: { name: string; schema: object };
  maxOutputTokens: number;
  reasoning: "none" | "low" | "medium" | "high";
};
export type ImageInput = {
  prompt: string;
  /** Data URLs, in order; empty means text-to-image. */
  references: string[];
  size: { width: number; height: number };
  quality: "low" | "medium" | "high";
  format: "png" | "webp";
};
export type AudioInput = { prompt: string; durationSeconds: number; instrumental: boolean };

export type TextOutput = { text: string | null; finishReason?: string; refused: boolean };
/** `contentType` is the media type without parameters; null when not sent. */
export type MediaOutput = { data: ArrayBuffer; contentType: string | null };

/** `ref` is opaque: callers pass it back, never parse it. `requestId` is the provider's own ID, for storage and logs. */
export type Submission =
  | { outcome: "accepted"; ref: string; requestId: string }
  /** Definitely not accepted, not paid. */
  | { outcome: "rejected"; status: number }
  /** May have been accepted and paid. */
  | { outcome: "uncertain"; code: string; status?: number };

/** `warning` is a safe machine code reported by the provider. */
export type Result<T> =
  | { state: "pending" }
  | { state: "failed"; code: string }
  | { state: "completed"; value: T; warning?: string };

/** The message is a fixed code; `warning` is the provider's own failure code when the result could not be read. */
export class ProviderError extends SafeError {
  override name = "ProviderError";
  constructor(message: string, httpStatus?: number, readonly warning?: string) { super(message, httpStatus); }
}

export interface Channel<Model extends string, Input, Output> {
  /** Never throws for a network or HTTP failure. */
  submit(model: Model, input: Input): Promise<Submission>;
  /** Throws ProviderError on a retryable failure. */
  result(ref: string): Promise<Result<Output>>;
}

/** "primary" (default): only the provider's own media hosts. "all": also its secondary storage. */
export type ProviderOptions = { mediaSources?: "primary" | "all" };

export type Providers = {
  text: Channel<TextModel, TextInput, TextOutput>;
  image: Channel<ImageModel, ImageInput, MediaOutput>;
  audio: Channel<AudioModel, AudioInput, MediaOutput>;
  isConfigured(model: TextModel | ImageModel | AudioModel): boolean;
  /** Builds a ref for a saved bare request ID, using the namespace of the given model. */
  legacyRef(model: TextModel | ImageModel | AudioModel, requestId: string): string;
};

export type PortraitResult =
  | { state: "pending" }
  | { state: "completed"; image: ArrayBuffer; contentType: string };

export interface PortraitProvider {
  submit(input: { prompt: string; image: ArrayBuffer; contentType: string }): Promise<string>;
  result(requestId: string): Promise<PortraitResult>;
}

/** A definite provider rejection, as opposed to an uncertain submission. */
export class ProviderRejectedError extends Error {
  constructor(public readonly status: number) { super("provider_rejected"); }
}

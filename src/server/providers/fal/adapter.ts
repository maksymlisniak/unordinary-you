import { audioModels, imageModels, textModels } from "../models";
import {
  ProviderError, type AudioInput, type ImageInput, type MediaOutput, type ProviderEnv, type ProviderOptions, type Providers, type Result, type Submission,
  type TextInput, type TextOutput,
} from "../types";

const host = "https://queue.fal.run";
const callTimeout = 30_000;
const downloadTimeout = 35_000;
const maxBytes = { submission: 131_072, status: 262_144, result: 524_288, media: 16 * 1024 * 1024 };

const textBody = (providerModel: string, input: TextInput) => ({
  model: providerModel, max_tokens: input.maxOutputTokens, reasoning: { effort: input.reasoning },
  messages: [{ role: "user", content: input.prompt }],
  ...(input.schema ? {
    response_format: { type: "json_schema", json_schema: { name: input.schema.name, strict: true, schema: input.schema.schema } },
    provider: { require_parameters: true }, // route only to providers that enforce the schema
  } : {}),
});
const imageBody = (input: ImageInput) => ({
  prompt: input.prompt, ...(input.references.length ? { image_urls: input.references } : {}),
  image_size: input.size, num_images: 1, quality: input.quality, output_format: input.format,
});
const audioBody = (input: AudioInput) => ({ prompt: input.prompt, duration: input.durationSeconds, instrumental: input.instrumental });

/** Requests made before the chat completions endpoint hold the text in `output`, without a finish reason. */
type TextResult = { output?: unknown; choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }[] } | null;
type MediaResult = { images?: { url?: unknown }[]; audio?: { url?: unknown } } | null;

const finishReasons = ["stop", "length", "content_filter", "tool_calls", "error"];
function textOutput(result: TextResult): TextOutput {
  const choice = result?.choices?.[0];
  const output = result?.output ?? choice?.message?.content;
  const text = typeof output === "string" ? output : null;
  if (result?.output != null) return { text, refused: false };
  return { text, finishReason: finishReasons.find(reason => reason === choice?.finish_reason) ?? "unknown", refused: Boolean(choice?.message?.refusal) };
}

function mediaUrl(value: unknown, sources: ProviderOptions["mediaSources"]) {
  if (typeof value !== "string" || !value) throw new ProviderError("provider_invalid_result");
  const url = URL.parse(value);
  const primary = url?.hostname === "fal.media" || url?.hostname.endsWith(".fal.media");
  const secondary = sources === "all" && url?.hostname === "storage.googleapis.com" && url.pathname.startsWith("/falserverless/");
  if (url?.protocol !== "https:" || !(primary || secondary)) throw new ProviderError("provider_invalid_image_url");
  return url;
}

/** The namespace is stored with the ID, so a request can be read after its model's catalog entry changes. */
const makeRef = (namespace: string, id: string) => JSON.stringify({ v: 1, provider: "fal", namespace, id });
const requestUrl = (ref: string) => {
  const { namespace, id } = JSON.parse(ref) as { namespace: string; id: string };
  return `${host}/${namespace}/requests/${encodeURIComponent(id)}`;
};

/** A request whose network failure and error status have fixed codes. `failure` names both. */
async function request(url: string | URL, init: RequestInit, failure: string, timeout: number) {
  // A refused redirect also ends here.
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeout) })
    .catch(() => { throw new ProviderError(`${failure}_network_error`); });
  if (!response.ok) throw new ProviderError(`${failure}_failed`, response.status);
  return response;
}

async function read(response: Response, failure: string, max: number) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const reader = response.body?.getReader();
  try {
    while (reader) {
      const item = await reader.read().catch(() => { throw new ProviderError(`${failure}_network_error`); });
      if (item.done) break;
      length += item.value.byteLength;
      if (length > max) throw new ProviderError("provider_response_too_large");
      chunks.push(new Uint8Array(item.value));
    }
  } finally { await reader?.cancel().catch(() => undefined); } // expected on an already closed or failed stream
  return new Blob(chunks);
}

async function readJson(response: Response, failure: string, max: number): Promise<unknown> {
  const text = await (await read(response, failure, max)).text();
  try { return JSON.parse(text); }
  catch { throw new ProviderError("provider_invalid_response"); } // the parser's message can quote the response
}

export function falAdapter(env: ProviderEnv, options: ProviderOptions = {}): Providers {
  const key = env.FAL_KEY || env.FAL_API_KEY;
  const authorization = () => {
    if (!key) throw new ProviderError("provider_not_configured");
    return { Authorization: `Key ${key}` };
  };

  async function submit(endpoint: string, namespace: string, body: object): Promise<Submission> {
    const headers = { ...authorization(), "Content-Type": "application/json" };
    try {
      const response = await request(`${host}/${endpoint}`, { method: "POST", headers, body: JSON.stringify(body) }, "provider_submit", callTimeout);
      const accepted = await readJson(response, "provider_submit", maxBytes.submission) as { request_id?: unknown } | null;
      const requestId = accepted?.request_id;
      if (typeof requestId !== "string" || !/^[a-zA-Z0-9-]+$/.test(requestId)) throw new ProviderError("provider_invalid_response");
      return { outcome: "accepted", ref: makeRef(namespace, requestId), requestId };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const { message: code, httpStatus: status } = error;
      if (status === undefined) return { outcome: "uncertain", code };
      return status >= 400 && status < 500 && status !== 408 ? { outcome: "rejected", status } : { outcome: "uncertain", code, status };
    }
  }

  async function result<T>(ref: string, output: (result: unknown) => T | Promise<T>): Promise<Result<T>> {
    const url = requestUrl(ref);
    const statusResponse = await request(`${url}/status`, { headers: authorization() }, "provider_status", callTimeout);
    const status = await readJson(statusResponse, "provider_status", maxBytes.status) as { status?: unknown; error?: unknown; error_type?: unknown } | null;
    if (!status) throw new ProviderError("provider_invalid_response");
    if (status.status === "IN_QUEUE" || status.status === "IN_PROGRESS") return { state: "pending" };
    if (status.status !== "COMPLETED") return { state: "failed", code: "provider_invalid_status" };
    // A completed request can still have failed; `error_type` is a machine code, the `error` text is not passed on.
    const { error, error_type: type } = status;
    const warning = !error && !type ? undefined : typeof type === "string" && /^[a-z_]{1,64}$/.test(type) ? type : "unknown";
    try {
      const response = await request(url, { headers: authorization() }, "provider_result", callTimeout);
      const value = await output(await readJson(response, "provider_result", maxBytes.result));
      return { state: "completed", value, ...(warning ? { warning } : {}) };
    } catch (error) {
      // fal usually answers a failed request with an error here, and the warning is the only reason it gives.
      throw error instanceof ProviderError && warning ? new ProviderError(error.message, error.httpStatus, warning) : error;
    }
  }

  async function download(value: unknown): Promise<MediaOutput> {
    const response = await request(mediaUrl(value, options.mediaSources), {}, "provider_download", downloadTimeout);
    if (!response.body) throw new ProviderError("provider_download_failed", response.status);
    const data = await (await read(response, "provider_download", maxBytes.media)).arrayBuffer();
    return { data, contentType: response.headers.get("content-type")?.split(";")[0].trim() || null };
  }

  return {
    text: {
      submit(name, input) {
        const model = textModels[name];
        return submit(model.endpoint, model.requestNamespace, textBody(model.providerModel, input));
      },
      result: ref => result(ref, value => textOutput(value as TextResult)),
    },
    image: {
      submit(name, input) {
        const { endpoints, requestNamespace } = imageModels[name];
        return submit(input.references.length ? endpoints.withReferences : endpoints.withoutReferences, requestNamespace, imageBody(input));
      },
      result: ref => result(ref, value => download((value as MediaResult)?.images?.[0]?.url)),
    },
    audio: {
      submit(name, input) {
        const model = audioModels[name];
        return submit(model.endpoint, model.requestNamespace, audioBody(input));
      },
      result: ref => result(ref, value => download((value as MediaResult)?.audio?.url)),
    },
    isConfigured: () => Boolean(key),
    legacyRef: (name, requestId) => makeRef({ ...textModels, ...imageModels, ...audioModels }[name].requestNamespace, requestId),
  };
}

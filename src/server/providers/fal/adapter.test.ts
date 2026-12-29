import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import recorded from "../__fixtures__/requests.json";
import { createProviders, ProviderError, type AudioInput, type ImageInput, type ProviderOptions, type TextInput } from "../index";
import { audioModels, imageModels, textModels } from "../models";

type Call = { url: string; method: string; headers: Headers; body: unknown; redirect?: RequestRedirect };

let calls: Call[];
/** What fal answers; a thrown error is a network failure. */
let answer: (url: string) => Response | Promise<Response>;
/** Timeout of each request in milliseconds, in order. */
let timeouts: number[];
let timedOut: boolean;
let spies: { mockRestore(): void }[];

beforeEach(() => {
  [calls, timeouts, timedOut] = [[], [], false];
  answer = () => { throw new Error("no answer was prepared"); };
  spies = [
    spyOn(AbortSignal, "timeout").mockImplementation(ms => {
      timeouts.push(ms);
      return timedOut ? AbortSignal.abort(new DOMException("timed out", "TimeoutError")) : new AbortController().signal;
    }),
    // Like the real fetch: an aborted signal rejects, and so does a redirect with `redirect: "error"`.
    spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> }, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined, redirect: init?.redirect });
      init?.signal?.throwIfAborted();
      const response = await answer(url);
      if (response.status >= 300 && response.status < 400 && init?.redirect === "error") throw new TypeError("unexpected redirect");
      return response;
    }),
  ];
});
afterEach(() => spies.forEach(spy => spy.mockRestore()));

const create = (options?: ProviderOptions) => createProviders({ FAL_KEY: "test-key" }, options);
const textInput: TextInput = { prompt: "Say hi", maxOutputTokens: 500, reasoning: "low" };
const imageInput: ImageInput = { prompt: "A cat", references: [], size: { width: 960, height: 1280 }, quality: "low", format: "webp" };
const audioInput: AudioInput = { prompt: "Slow piano", durationSeconds: 12, instrumental: true };
const queue = "https://queue.fal.run";

describe("submission requests", () => {
  beforeEach(() => { answer = () => Response.json({ request_id: "abc-123" }); });

  it("asks for text with one user message", async () => {
    expect(await create().text.submit("claude-sonnet-5.6", textInput)).toMatchObject({ outcome: "accepted", requestId: "abc-123" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${queue}/openrouter/router/openai/v1/chat/completions`, method: "POST", redirect: "error" });
    expect(calls[0].headers.get("authorization")).toBe("Key test-key");
    expect(calls[0].headers.get("content-type")).toBe("application/json");
    expect(calls[0].body).toEqual({
      model: "anthropic/claude-sonnet-5.6", max_tokens: 500, reasoning: { effort: "low" }, messages: [{ role: "user", content: "Say hi" }],
    });
  });

  it("asks for strict JSON from a model provider that enforces the schema", async () => {
    await create().text.submit("claude-sonnet-5.6", { ...textInput, schema: { name: "answer", schema: { type: "object" } } });
    expect(calls[0].body).toEqual({
      model: "anthropic/claude-sonnet-5.6", max_tokens: 500, reasoning: { effort: "low" }, messages: [{ role: "user", content: "Say hi" }],
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: { type: "object" } } },
      provider: { require_parameters: true },
    });
  });

  it("creates an image without references and edits one with them, in the given order", async () => {
    const { image } = create();
    await image.submit("gpt-image-2.5-flare", imageInput);
    await image.submit("gpt-image-2.5-flare", { ...imageInput, references: ["data:image/png;base64,Ag==", "data:image/png;base64,AQ=="] });
    const body = { prompt: "A cat", image_size: { width: 960, height: 1280 }, num_images: 1, quality: "low", output_format: "webp" };
    expect(calls.map(({ url, body }) => ({ url, body }))).toEqual([
      { url: `${queue}/openai/gpt-image-2.5/flare/text-to-image`, body },
      { url: `${queue}/openai/gpt-image-2.5/flare/edit`, body: { ...body, image_urls: ["data:image/png;base64,Ag==", "data:image/png;base64,AQ=="] } },
    ]);
  });

  it("asks for audio of the given length", async () => {
    await create().audio.submit("ace-step", audioInput);
    expect(calls[0]).toMatchObject({ url: `${queue}/fal-ai/ace-step/prompt-to-audio`, method: "POST" });
    expect(calls[0].body).toEqual({ prompt: "Slow piano", duration: 12, instrumental: true });
  });

  it("can reproduce every recorded request", async () => {
    type Body = {
      prompt: string; image_urls?: string[]; image_size: ImageInput["size"]; quality: ImageInput["quality"]; output_format: ImageInput["format"];
      duration: number; instrumental: boolean; max_tokens: number; reasoning: { effort: TextInput["reasoning"] };
      messages: { content: string }[]; response_format: { json_schema: { name: string; schema: object } };
    };
    const { text, image, audio } = create();
    const requests = Object.values(recorded.requests).flatMap(group => Object.values(group) as unknown as { url: string; body: Body }[]);
    expect(requests.length).toBeGreaterThan(15);
    for (const { url, body } of requests) {
      if (body.messages) await text.submit("claude-sonnet-5.6", {
        prompt: body.messages[0].content, schema: { name: body.response_format.json_schema.name, schema: body.response_format.json_schema.schema },
        maxOutputTokens: body.max_tokens, reasoning: body.reasoning.effort,
      });
      else if (body.image_size) await image.submit("gpt-image-2.5-flare", {
        prompt: body.prompt, references: body.image_urls ?? [], size: body.image_size, quality: body.quality, format: body.output_format,
      });
      else await audio.submit("ace-step", { prompt: body.prompt, durationSeconds: body.duration, instrumental: body.instrumental });
      const sent = calls.at(-1)!;
      expect<unknown>({ url: sent.url, body: sent.body }).toEqual({ url, body });
    }
  });
});

/** One submission per output type. */
const submissions = {
  text: (options?: ProviderOptions) => create(options).text.submit("claude-sonnet-5.6", textInput),
  image: (options?: ProviderOptions) => create(options).image.submit("gpt-image-2.5-flare", imageInput),
  audio: (options?: ProviderOptions) => create(options).audio.submit("ace-step", audioInput),
};
const types = ["text", "image", "audio"] as const;
const network = () => { throw new TypeError("connection lost at a private address"); };
/** A body that never ends; reading it has to stop at the limit. */
const endless = () => {
  let sent = 0;
  const response = new Response(new ReadableStream({ pull(controller) { sent += 65_536; controller.enqueue(new Uint8Array(65_536)); } }, { highWaterMark: 0 }));
  return { response, sent: () => sent };
};
const brokenBody = () => new Response(new ReadableStream({ pull(controller) { controller.error(new TypeError("connection lost")); } }));

for (const type of types) describe(`outcome of a ${type} submission`, () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429, 499]) it(`is rejected for HTTP ${status}`, async () => {
    answer = () => Response.json({ request_id: "abc-123" }, { status });
    expect(await submissions[type]()).toEqual({ outcome: "rejected", status });
  });
  for (const status of [408, 500, 503]) it(`is uncertain for HTTP ${status}`, async () => {
    answer = () => Response.json({ request_id: "abc-123" }, { status });
    expect(await submissions[type]()).toEqual({ outcome: "uncertain", code: "provider_submit_failed", status });
  });
  const unclear: [string, () => Response, string][] = [
    ["a network error", network, "provider_submit_network_error"],
    ["a connection lost while reading the answer", brokenBody, "provider_submit_network_error"],
    ["a redirect", () => new Response(null, { status: 302, headers: { Location: "https://example.com/" } }), "provider_submit_network_error"],
    ["an unreadable answer", () => new Response("<html>"), "provider_invalid_response"],
    ["an empty answer", () => new Response(null), "provider_invalid_response"],
    ["an answer that is not an object", () => Response.json(null), "provider_invalid_response"],
    ["a missing ID", () => Response.json({ status: "IN_QUEUE" }), "provider_invalid_response"],
    ["an empty ID", () => Response.json({ request_id: "" }), "provider_invalid_response"],
    ["an ID that is not text", () => Response.json({ request_id: 5 }), "provider_invalid_response"],
    ["an ID with other characters", () => Response.json({ request_id: "../bad" }), "provider_invalid_response"],
  ];
  for (const [name, reply, code] of unclear) it(`is uncertain for ${name}`, async () => {
    answer = reply;
    expect(await submissions[type]()).toEqual({ outcome: "uncertain", code });
    expect(calls).toHaveLength(1);
  });
  it("is uncertain after 30 seconds without an answer", async () => {
    timedOut = true;
    answer = () => Response.json({ request_id: "abc-123" }); // only the timeout can fail this request
    expect(await submissions[type]()).toEqual({ outcome: "uncertain", code: "provider_submit_network_error" });
    expect(timeouts).toEqual([30_000]);
  });
  it("is uncertain for an answer over 128 KiB", async () => {
    const body = endless();
    answer = () => body.response;
    expect(await submissions[type]()).toEqual({ outcome: "uncertain", code: "provider_response_too_large" });
    expect(body.sent()).toBe(131_072 + 65_536);
  });
});

describe("keys", () => {
  it("sends nothing without a key", async () => {
    const providers = createProviders({ FAL_KEY: "", FAL_API_KEY: "" });
    expect(providers.isConfigured("ace-step")).toBe(false);
    await expect(providers.text.submit("claude-sonnet-5.6", textInput)).rejects.toThrow("provider_not_configured");
    await expect(providers.image.submit("gpt-image-2.5-flare", imageInput)).rejects.toThrow("provider_not_configured");
    await expect(providers.audio.submit("ace-step", audioInput)).rejects.toThrow("provider_not_configured");
    expect(calls).toEqual([]);
  });
  it("prefers FAL_KEY and counts an empty one as missing", async () => {
    answer = () => Response.json({ request_id: "abc-123" });
    for (const env of [{ FAL_KEY: "first", FAL_API_KEY: "second" }, { FAL_KEY: "", FAL_API_KEY: "second" }]) {
      const providers = createProviders(env);
      expect(providers.isConfigured("claude-sonnet-5.6")).toBe(true);
      await providers.audio.submit("ace-step", audioInput);
    }
    expect(calls.map(call => call.headers.get("authorization"))).toEqual(["Key first", "Key second"]);
  });
});

/** Refs of saved bare request IDs. */
const refs = {
  text: (id = "abc-123") => create().legacyRef("claude-sonnet-5.6", id),
  image: (id = "abc-123") => create().legacyRef("gpt-image-2.5-flare", id),
  audio: (id = "abc-123") => create().legacyRef("ace-step", id),
};
const poll = async (type: typeof types[number], options?: ProviderOptions) => create(options)[type].result(refs[type]());
const failure = async (work: Promise<unknown>) => {
  const error = await work.then(() => undefined, (error: unknown) => error);
  expect(error).toBeInstanceOf(ProviderError);
  const { name, message, httpStatus, warning } = error as ProviderError;
  expect(name).toBe("ProviderError");
  return { message, httpStatus, warning };
};
const base = {
  text: `${queue}/openrouter/router/requests/abc-123`,
  image: `${queue}/openai/gpt-image-2.5/requests/abc-123`,
  audio: `${queue}/fal-ai/ace-step/requests/abc-123`,
};
const mediaUrl = "https://v3.fal.media/files/result";
const finished = {
  text: { choices: [{ finish_reason: "stop", message: { content: "Hi" } }] },
  image: { images: [{ url: mediaUrl }] },
  audio: { audio: { url: mediaUrl } },
};
const isStatus = (url: string) => url.endsWith("/status");
/** A completed request with this result; `media` answers the download. */
const completed = (result: unknown, media: () => Response = () => new Response(new Uint8Array([1, 2, 3])), status: object = {}) => (url: string) =>
  isStatus(url) ? Response.json({ status: "COMPLETED", ...status }) : url.startsWith(queue) ? Response.json(result) : media();

for (const type of types) describe(`result of a ${type} request`, () => {
  for (const status of ["IN_QUEUE", "IN_PROGRESS"]) it(`is pending while ${status}`, async () => {
    answer = () => Response.json({ status });
    expect(await poll(type)).toEqual({ state: "pending" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${base[type]}/status`, method: "GET", redirect: "error" });
    expect(calls[0].headers.get("authorization")).toBe("Key test-key");
  });
  for (const body of [{ status: "CANCELLED" }, {}]) it(`is failed for the status ${JSON.stringify(body)}`, async () => {
    answer = () => Response.json(body);
    expect(await poll(type)).toEqual({ state: "failed", code: "provider_invalid_status" });
    expect(calls).toHaveLength(1);
  });
  it("is completed with its value", async () => {
    answer = completed(finished[type], () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp; charset=binary" } }));
    const value = type === "text" ? { text: "Hi", finishReason: "stop", refused: false } : { data: new Uint8Array([1, 2, 3]).buffer, contentType: "image/webp" };
    expect<unknown>(await poll(type)).toEqual({ state: "completed", value });
    expect(calls.map(call => call.url)).toEqual([`${base[type]}/status`, base[type], ...(type === "text" ? [] : [mediaUrl])]);
    expect(timeouts).toEqual([30_000, 30_000, ...(type === "text" ? [] : [35_000])]);
    expect(calls.every(call => call.redirect === "error")).toBe(true);
    if (type !== "text") expect(calls[2].headers.has("authorization")).toBe(false); // the key is only for the API
  });
  it("carries the error type fal reports for a completed request", async () => {
    for (const [status, warning] of [
      [{ error: "private words", error_type: "runner_server_error" }, "runner_server_error"],
      [{ error_type: "Private words" }, "unknown"], [{ error: "private words" }, "unknown"], [{ error_type: 5 }, "unknown"],
    ] as const) {
      answer = completed(finished[type], undefined, status);
      expect(await poll(type)).toMatchObject({ state: "completed", warning });
    }
  });
  it("throws the reported error type when the result answers with an error", async () => {
    answer = url => isStatus(url) ? Response.json({ status: "COMPLETED", error: "private words", error_type: "bad_request" }) : Response.json({ detail: "private words" }, { status: 422 });
    expect(await failure(poll(type))).toEqual({ message: "provider_result_failed", httpStatus: 422, warning: "bad_request" });
  });
  it("throws a fixed code when the status cannot be read", async () => {
    for (const [reply, message, httpStatus] of [
      [network, "provider_status_network_error"], [brokenBody, "provider_status_network_error"],
      [() => new Response(null, { status: 302 }), "provider_status_network_error"],
      [() => new Response("busy", { status: 503 }), "provider_status_failed", 503], [() => new Response("<html>"), "provider_invalid_response"],
      [() => Response.json(null), "provider_invalid_response"],
    ] as [() => Response, string, number?][]) {
      answer = reply;
      expect(await failure(poll(type))).toEqual({ message, httpStatus, warning: undefined });
    }
  });
  it("throws a fixed code when the result cannot be read", async () => {
    for (const [reply, message, httpStatus] of [
      [network, "provider_result_network_error"], [brokenBody, "provider_result_network_error"],
      [() => new Response(null, { status: 302 }), "provider_result_network_error"],
      [() => new Response("busy", { status: 503 }), "provider_result_failed", 503], [() => new Response("<html>"), "provider_invalid_response"],
    ] as [() => Response, string, number?][]) {
      answer = url => isStatus(url) ? Response.json({ status: "COMPLETED" }) : reply();
      expect(await failure(poll(type))).toEqual({ message, httpStatus, warning: undefined });
    }
  });
  it("times out while polling", async () => {
    timedOut = true;
    answer = completed(finished[type]); // only the timeout can fail this request
    expect(await failure(poll(type))).toMatchObject({ message: "provider_status_network_error" });
  });
  it("stops reading a status over 256 KiB and a result over 512 KiB", async () => {
    const status = endless();
    answer = () => status.response;
    expect(await failure(poll(type))).toMatchObject({ message: "provider_response_too_large" });
    expect(status.sent()).toBe(262_144 + 65_536);
    const result = endless();
    answer = url => isStatus(url) ? Response.json({ status: "COMPLETED" }) : result.response;
    expect(await failure(poll(type))).toMatchObject({ message: "provider_response_too_large" });
    expect(result.sent()).toBe(524_288 + 65_536);
  });
});

it("reads text, the reason it ended and a refusal", async () => {
  for (const [result, value] of [
    [{ choices: [{ finish_reason: "length", message: { content: "Cut o" } }] }, { text: "Cut o", finishReason: "length", refused: false }],
    [{ choices: [{ finish_reason: "private words", message: { content: null, refusal: "No." } }] }, { text: null, finishReason: "unknown", refused: true }],
    [{ choices: [] }, { text: null, finishReason: "unknown", refused: false }],
    [null, { text: null, finishReason: "unknown", refused: false }],
    // The shape of requests made before the chat completions endpoint.
    [{ output: "Old text", choices: [] }, { text: "Old text", refused: false }],
    [{ output: { nested: true } }, { text: null, refused: false }],
    [{ output: 5 }, { text: null, refused: false }],
    [{ choices: [{ finish_reason: "stop", message: { content: null, refusal: null } }] }, { text: null, finishReason: "stop", refused: false }],
    ...["content_filter", "tool_calls", "error"].map(reason => [{ choices: [{ finish_reason: reason, message: {} }] }, { text: null, finishReason: reason, refused: false }] as const),
    ...[null, 5, undefined].map(reason => [{ choices: [{ finish_reason: reason, message: {} }] }, { text: null, finishReason: "unknown", refused: false }] as const),
  ] as const) {
    answer = completed(result);
    expect<unknown>(await poll("text")).toEqual({ state: "completed", value });
  }
});

for (const type of ["image", "audio"] as const) describe(`download of ${type} media`, () => {
  const at = (url: unknown) => type === "image" ? { images: [{ url }] } : { audio: { url } };
  it("reports a media type that was not sent as null", async () => {
    answer = completed(finished[type]);
    expect(await poll(type)).toMatchObject({ state: "completed", value: { contentType: null } });
  });
  it("needs a URL in the result", async () => {
    for (const result of [null, {}, at(undefined), at(""), at(5)]) {
      answer = completed(result);
      expect(await failure(poll(type))).toMatchObject({ message: "provider_invalid_result" });
    }
    expect(calls.every(call => call.url.startsWith(queue))).toBe(true);
  });
  const foreign = ["https://evil.example/file", "https://fal.media.evil.example/file", "https://evilfal.media/file", "http://v3.fal.media/file", "not a url"];
  const secondary = "https://storage.googleapis.com/falserverless/file";
  it("requests nothing from another host or over HTTP", async () => {
    for (const mediaSources of ["primary", "all"] as const) for (const url of [...foreign, "https://storage.googleapis.com/other/file", "https://storage.googleapis.com/falserverless-evil/file",
      "https://storage.googleapis.com/falserverless/../other/file", "http://storage.googleapis.com/falserverless/file"]) {
      answer = completed(at(url));
      expect(await failure(poll(type, { mediaSources }))).toMatchObject({ message: "provider_invalid_image_url" });
    }
    expect(calls.every(call => call.url.startsWith(queue))).toBe(true);
  });
  it("uses secondary storage only when asked to", async () => {
    answer = completed(at(secondary));
    for (const options of [undefined, {}, { mediaSources: "primary" }] as const) {
      expect(await failure(poll(type, options))).toMatchObject({ message: "provider_invalid_image_url" });
    }
    expect(calls.some(call => call.url === secondary)).toBe(false);
    expect(await poll(type, { mediaSources: "all" })).toMatchObject({ state: "completed" });
    expect(calls.at(-1)!.url).toBe(secondary);
  });
  it("accepts the bare media host", async () => {
    answer = completed(at("https://fal.media/file"));
    expect(await poll(type)).toMatchObject({ state: "completed" });
  });
  it("throws a fixed code, with the reported error type, when the download fails", async () => {
    for (const [media, message, httpStatus] of [
      [network, "provider_download_network_error"], [brokenBody, "provider_download_network_error"],
      [() => new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }), "provider_download_network_error"],
      [() => new Response("gone", { status: 404 }), "provider_download_failed", 404], [() => new Response(null), "provider_download_failed", 200],
    ] as [() => Response, string, number?][]) {
      answer = completed(finished[type], media, { error_type: "internal_error" });
      expect(await failure(poll(type))).toEqual({ message, httpStatus, warning: "internal_error" });
    }
  });
  it("accepts 16 MiB and stops reading above it", async () => {
    answer = completed(finished[type], () => new Response(new Uint8Array(16 * 1024 * 1024)));
    expect(await poll(type)).toMatchObject({ state: "completed" });
    const body = endless();
    answer = completed(finished[type], () => body.response);
    expect(await failure(poll(type))).toMatchObject({ message: "provider_response_too_large" });
    expect(body.sent()).toBe(16 * 1024 * 1024 + 65_536);
  });
});

describe("refs", () => {
  const accept = async (type: typeof types[number]) => {
    answer = () => Response.json({ request_id: "abc-123" });
    const submission = await submissions[type]();
    if (submission.outcome !== "accepted") throw new Error("expected an accepted submission");
    calls = [];
    answer = completed(finished[type]);
    return submission.ref;
  };
  for (const type of types) it(`polls a saved bare ${type} ID at the same URLs as the ref of the submission`, async () => {
    const expected = [`${base[type]}/status`, base[type], ...(type === "text" ? [] : [mediaUrl])];
    await create()[type].result(await accept(type));
    expect(calls.map(call => call.url)).toEqual(expected);
    calls = [];
    await poll(type);
    expect(calls.map(call => call.url)).toEqual(expected);
  });
  for (const type of types) it(`reads the ref of a ${type} submission after the catalog entry changed`, async () => {
    const ref = await accept(type);
    const entry: { requestNamespace: string } = { text: textModels["claude-sonnet-5.6"], image: imageModels["gpt-image-2.5-flare"], audio: audioModels["ace-step"] }[type];
    const { requestNamespace } = entry;
    try {
      entry.requestNamespace = "other/model";
      expect(await create()[type].result(ref)).toMatchObject({ state: "completed" });
      expect(calls[0].url).toBe(`${base[type]}/status`);
    } finally { entry.requestNamespace = requestNamespace; }
  });
  it("encodes a saved ID that has other characters", async () => {
    answer = () => Response.json({ status: "IN_QUEUE" });
    await create().audio.result(refs.audio("old/id?x=1"));
    expect(calls[0].url).toBe(`${queue}/fal-ai/ace-step/requests/old%2Fid%3Fx%3D1/status`);
  });
});

/** Checked by `tsc`, never run. */
export function modelNamesAreChecked({ text, image, audio, isConfigured, legacyRef }: ReturnType<typeof create>) {
  // @ts-expect-error an unknown model
  void text.submit("unknown-model", textInput);
  // @ts-expect-error an image model asked for text
  void text.submit("gpt-image-2.5-flare", textInput);
  // @ts-expect-error a text model asked for an image
  void image.submit("claude-sonnet-5.6", imageInput);
  // @ts-expect-error an image model asked for audio
  void audio.submit("gpt-image-2.5-flare", audioInput);
  // @ts-expect-error an unknown model
  isConfigured("unknown-model");
  // @ts-expect-error an unknown model
  legacyRef("unknown-model", "abc-123");
}

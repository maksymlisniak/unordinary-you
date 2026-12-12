import { describe, expect, it } from "bun:test";
import { selectedPortraitModel } from "./config";
import { getPortraitModel } from "../providers";
import { FalProvider } from "../providers/fal/provider";

describe("portrait model configuration", () => {
  it("rejects unknown model IDs", () => {
    expect(() => selectedPortraitModel("not-a-model")).toThrow("unsupported_portrait_model");
    expect(() => getPortraitModel("toString")).toThrow("unsupported_portrait_model");
  });
  it("requests 3:4 portrait output matching the style previews", () => {
    const { width, height } = selectedPortraitModel().outputSize;
    expect(width / height).toBe(3 / 4);
    expect(width % 16 + height % 16).toBe(0);
  });
  it("uses the selected model settings for provider submission and status", async () => {
    const model = { ...selectedPortraitModel(), providerModel: "other/image/edit", requestNamespace: "other/image", quality: "medium" as const, outputSize: { width: 768, height: 768 } };
    const requests: { url: string; body?: string }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), body: init?.body as string | undefined });
      return Response.json(requests.length === 1 ? { request_id: "abc-123" } : { status: "IN_QUEUE" });
    }) as unknown as typeof fetch;
    try {
      const provider = new FalProvider("test", model);
      expect(await provider.submit({ prompt: "test", image: new Uint8Array([1]).buffer, contentType: "image/png" })).toBe("abc-123");
      expect(await provider.result("abc-123")).toEqual({ state: "pending" });
      expect(requests[0].url).toBe("https://queue.fal.run/other/image/edit");
      expect(JSON.parse(requests[0].body!)).toMatchObject({ quality: "medium", image_size: { width: 768, height: 768 } });
      expect(requests[1].url).toBe("https://queue.fal.run/other/image/requests/abc-123/status");
    } finally { globalThis.fetch = original; }
  });
  it("downloads completed fal results and returns image bytes to the caller", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input); calls.push(url);
      if (url.endsWith("/status")) return Response.json({ status: "COMPLETED" });
      if (url.includes("/requests/")) return Response.json({ images: [{ url: "https://v3.fal.media/image.webp" }] });
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp" } });
    }) as unknown as typeof fetch;
    try {
      const result = await new FalProvider("test", selectedPortraitModel()).result("abc-123");
      expect(result.state).toBe("completed");
      if (result.state === "completed") {
        expect(Array.from(new Uint8Array(result.image))).toEqual([1, 2, 3]);
        expect(result.contentType).toBe("image/webp");
      }
      expect(calls[2]).toBe("https://v3.fal.media/image.webp");
    } finally { globalThis.fetch = original; }
  });

  it("rejects redirects when downloading a generated image", async () => {
    const original = globalThis.fetch;
    let redirectMode: RequestRedirect | undefined;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/status")) return Response.json({ status: "COMPLETED" });
      if (url.includes("/requests/")) return Response.json({ images: [{ url: "https://v3.fal.media/image.webp" }] });
      redirectMode = init?.redirect;
      return new Response(null, { status: 302, headers: { Location: "https://example.com/" } });
    }) as unknown as typeof fetch;
    try {
      await expect(new FalProvider("test", selectedPortraitModel()).result("req-1")).rejects.toThrow("provider_download_failed");
      expect(redirectMode).toBe("manual");
    } finally { globalThis.fetch = original; }
  });

  it("rejects malformed or untrusted provider output without downloading it", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input); calls.push(url);
      return Response.json(url.endsWith("/status") ? { status: "COMPLETED" } : { images: [{ url: "https://evil.example/secret" }] });
    }) as unknown as typeof fetch;
    try {
      await expect(new FalProvider("test", selectedPortraitModel()).result("req-1")).rejects.toThrow("provider_invalid_image_url");
      expect(calls).toHaveLength(2);
    } finally { globalThis.fetch = original; }
  });
  it("rejects malformed submission responses and propagates network errors", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async () => Response.json({ request_id: "../bad" })) as unknown as typeof fetch;
      const provider = new FalProvider("test", selectedPortraitModel());
      const input = { prompt: "test", image: new Uint8Array([1]).buffer, contentType: "image/png" };
      await expect(provider.submit(input)).rejects.toThrow("provider_invalid_response");
      globalThis.fetch = (async () => { throw new Error("network unavailable"); }) as unknown as typeof fetch;
      await expect(provider.submit(input)).rejects.toThrow("network unavailable");
    } finally { globalThis.fetch = original; }
  });

});

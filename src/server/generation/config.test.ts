import { describe, expect, it } from "bun:test";
import { getPortraitModel, selectedPortraitModel } from "./config";
import { FalProvider } from "./provider";

describe("portrait model configuration", () => {
  it("rejects unknown model IDs", () => {
    expect(() => selectedPortraitModel("not-a-model")).toThrow("unsupported_portrait_model");
    expect(() => getPortraitModel("toString")).toThrow("unsupported_portrait_model");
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
});

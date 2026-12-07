import type { FalModel } from "./models";
import { ProviderRejectedError, type PortraitProvider } from "../types";

export class FalProvider implements PortraitProvider {
  constructor(private readonly key: string, private readonly model: FalModel) {}
  private headers() { return { Authorization: `Key ${this.key}` }; }
  async submit(input: { prompt: string; image: ArrayBuffer; contentType: string }) {
    const bytes = new Uint8Array(input.image);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const response = await fetch(`https://queue.fal.run/${this.model.providerModel}`, {
      method: "POST", headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: input.prompt, image_urls: [`data:${input.contentType};base64,${btoa(binary)}`], quality: this.model.quality, image_size: this.model.outputSize, num_images: 1, output_format: "webp" }),
    });
    if ([400, 401, 403, 404, 422].includes(response.status)) throw new ProviderRejectedError(response.status);
    if (!response.ok) throw new Error("provider_submit_failed");
    const result = await response.json() as { request_id?: string };
    if (!result.request_id || !/^[a-zA-Z0-9-]+$/.test(result.request_id)) throw new Error("provider_invalid_response");
    return result.request_id;
  }
  async result(requestId: string) {
    const base = `https://queue.fal.run/${this.model.requestNamespace}/requests/${encodeURIComponent(requestId)}`;
    const status = await fetch(`${base}/status`, { headers: this.headers() }).catch(() => { throw new Error("provider_status_network_error"); });
    if (!status.ok) throw new Error("provider_status_failed");
    const data = await status.json() as { status?: string };
    if (data.status === "IN_QUEUE" || data.status === "IN_PROGRESS") return { state: "pending" as const };
    if (data.status !== "COMPLETED") throw new Error("provider_invalid_status");
    const response = await fetch(base, { headers: this.headers() }).catch(() => { throw new Error("provider_result_network_error"); });
    if (!response.ok) throw new Error("provider_result_failed");
    const result = await response.json() as { images?: { url?: string }[] };
    const imageUrl = result.images?.[0]?.url;
    if (!imageUrl) throw new Error("provider_invalid_result");
    const url = new URL(imageUrl);
    if (url.protocol !== "https:" || !(url.hostname === "fal.media" || url.hostname.endsWith(".fal.media"))) throw new Error("provider_invalid_image_url");
    const image = await fetch(url, { redirect: "manual" }).catch(() => { throw new Error("provider_download_network_error"); });
    if (!image.ok || !image.body) throw new Error("provider_download_failed");
    return { state: "completed" as const, image: await image.arrayBuffer(), contentType: image.headers.get("content-type")?.split(";")[0] ?? "image/webp" };
  }
}

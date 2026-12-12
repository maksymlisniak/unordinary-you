import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../middlewares/auth";
import { purgeUser, type DeletionEnv } from "../deletion";

const TOLERANCE_SECONDS = 5 * 60;
const encoder = new TextEncoder();

function base64ToBytes(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function timingSafeEqual(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a[index]! ^ b[index]!;
  return diff === 0;
}

/** Verifies a Svix-signed request (Clerk webhooks): HMAC-SHA256 over `id.timestamp.body` with the `whsec_` secret. */
export async function verifySvix(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, body: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!headers.id || !headers.timestamp || !headers.signature || !/^\d+$/.test(headers.timestamp)) return false;
  if (Math.abs(nowSeconds - Number(headers.timestamp)) > TOLERANCE_SECONDS) return false;
  let key: Uint8Array<ArrayBuffer>;
  try { key = base64ToBytes(secret.startsWith("whsec_") ? secret.slice(6) : secret); } catch { return false; }
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(`${headers.id}.${headers.timestamp}.${body}`)));
  return headers.signature.split(" ").some(entry => {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) return false;
    try { return timingSafeEqual(base64ToBytes(value), expected); } catch { return false; }
  });
}

/** Clerk → Worker webhooks. Not behind Clerk session auth; every request must carry a valid Svix signature. */
export function createClerkWebhookRoutes() {
  const routes = new Hono<AppEnv & { Bindings: { CLERK_WEBHOOK_SIGNING_SECRET?: string } }>();
  routes.post("/", bodyLimit({ maxSize: 256 * 1024 }), async c => {
    const secret = c.env.CLERK_WEBHOOK_SIGNING_SECRET;
    if (!secret || !c.env.DB) return c.json({ error: "webhook_unavailable" }, 503);
    const body = await c.req.text();
    const valid = await verifySvix(secret, { id: c.req.header("svix-id"), timestamp: c.req.header("svix-timestamp"), signature: c.req.header("svix-signature") }, body);
    if (!valid) return c.json({ error: "invalid_signature" }, 401);
    let event: { type?: unknown; data?: { id?: unknown } };
    try { event = JSON.parse(body); } catch { return c.json({ error: "invalid_payload" }, 400); }
    if (event.type !== "user.deleted") return c.json({ ok: true, ignored: true });
    const userId = event.data?.id;
    if (typeof userId !== "string" || !userId) return c.json({ error: "invalid_payload" }, 400);
    try {
      await purgeUser(c.env as DeletionEnv, userId);
    } catch {
      console.error({ event: "account_purge_failed" });
      return c.json({ error: "purge_failed" }, 503); // Svix retries with backoff.
    }
    return c.json({ ok: true });
  });
  return routes;
}

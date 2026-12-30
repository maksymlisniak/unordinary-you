import { describe, expect, it } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { app } from "./index";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const clerkEnv = {
  CLERK_SECRET_KEY: "sk_test_dummy",
  CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`,
  CLERK_JWT_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
};
const productionEnv = { ...clerkEnv, CLERK_AUTHORIZED_ORIGIN: "https://site.example.com" };

function sessionToken(claims: object = {}) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = `${encode({ alg: "RS256", typ: "JWT", kid: "test", cat: "cl_B7d4PD111AAA" })}.${encode({ sub: "user_test", sid: "sess_test", iss: "https://clerk.example.com", iat: now, nbf: now - 1, exp: now + 60, ...claims })}`;
  return `${payload}.${sign("RSA-SHA256", Buffer.from(payload), privateKey).toString("base64url")}`;
}

const status = async (path: string, token: string, env: object) =>
  (await app.request(path, { headers: { Authorization: `Bearer ${token}` } }, env)).status;

describe("session authentication", () => {
  it("accepts a signed session and rejects a changed signature", async () => {
    const token = sessionToken();
    expect(await status("/api/me", token, clerkEnv)).toBe(200);
    expect(await status("/api/me", `${token.slice(0, -8)}invalid`, clerkEnv)).toBe(401);
  });

  it("accepts only sessions from the configured site origin", async () => {
    expect(await status("/api/me", sessionToken({ azp: "https://site.example.com" }), productionEnv)).toBe(200);
    expect(await status("/api/me", sessionToken({ azp: "https://other.example.com" }), productionEnv)).toBe(401);
    expect(await status("/api/me", sessionToken(), productionEnv)).toBe(401);
  });

  it("rejects sessions from another origin on every protected area", async () => {
    const token = sessionToken({ azp: "https://other.example.com" });
    for (const path of ["/api/credits", "/api/generations", "/api/stories"])
      expect(await status(path, token, productionEnv)).toBe(401);
  });
});

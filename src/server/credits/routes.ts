import { Hono } from "hono";
import type { AppEnv } from "../middlewares/auth";
import { credits } from "./index";
import { generationCostsFromEnv } from "./config";

export function createCreditRoutes() {
  const routes = new Hono<AppEnv>();
  routes.get("/", async (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!c.env.DB) return c.json({ error: "credits_unavailable" }, 503);
    const balance = await credits(c.env.DB, c.env.MONTHLY_CREDITS).balance(c.get("userId"));
    return c.json({ ...balance, costs: generationCostsFromEnv(c.env) });
  });
  return routes;
}

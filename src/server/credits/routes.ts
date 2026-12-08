import { Hono } from "hono";
import type { AppEnv } from "../middlewares/auth";
import { credits } from "./index";

export function createCreditRoutes() {
  const routes = new Hono<AppEnv>();
  routes.get("/", async (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!c.env.DB) return c.json({ error: "credits_unavailable" }, 503);
    return c.json(await credits(c.env.DB, c.env.MONTHLY_CREDITS).balance(c.get("userId")));
  });
  return routes;
}

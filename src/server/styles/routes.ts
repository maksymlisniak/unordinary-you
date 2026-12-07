import { Hono } from "hono";

import type { AppEnv } from "../middlewares/auth";
import { createStylesService } from "./service";

export function createStylesRoutes() {
  const routes = new Hono<AppEnv>();

  routes.get("/", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!c.env.DB) return c.json({ error: "Database is not configured" }, 503);
    const items = await createStylesService(c.env.DB).listPublic();
    return c.json({ items });
  });

  return routes;
}

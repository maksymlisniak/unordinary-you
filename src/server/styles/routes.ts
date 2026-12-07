import { Hono } from "hono";

import type { AppEnv } from "../middlewares/auth";
import { createStylesService } from "./service";

export function createStylesRoutes() {
  const routes = new Hono<AppEnv>();

  routes.get("/", async (c) => {
    c.header("Cache-Control", "no-store");
    const items = await createStylesService(c.env.DB).listPublic();
    return c.json({ items });
  });

  return routes;
}

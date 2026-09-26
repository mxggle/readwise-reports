import { readFile } from "node:fs/promises";
import path from "node:path";
import { Hono, type Context } from "hono";
import { originGuard } from "./middleware/origin-guard.js";
import { tokenGuard } from "./middleware/token-guard.js";
import { panelDir } from "./paths.js";
import { ok, handle } from "./http.js";
import { importRoutes } from "./routes/import.js";
import { runsRoutes } from "./routes/runs.js";
import { skillsRoutes } from "./routes/skills.js";
import { getHealth } from "./services/health.js";
import { hubRoutes } from "../hub/routes.js";

export function createApp(token: string, hubOptions?: Parameters<typeof hubRoutes>[0]): Hono {
  const app = new Hono();
  app.use("*", originGuard);
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
  });

  const api = new Hono();
  api.use("*", tokenGuard(token));
  api.get("/health", handle(async (c) => ok(c, await getHealth())));
  api.route("/skills", skillsRoutes());
  api.route("/import", importRoutes());
  api.route("/runs", runsRoutes());
  api.route("/hub", hubRoutes(hubOptions));
  app.route("/api", api);

  app.get("/hub", async (c) => {
    const html = await readFile(path.join(panelDir, "hub", "index.html"), "utf8");
    c.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    return c.html(html.replaceAll("__PANEL_TOKEN__", token));
  });
  app.get("/hub/", (c) => c.redirect("/hub"));
  for (const [file, contentType] of [["app.js", "text/javascript"], ["styles.css", "text/css"]]) {
    app.get(`/hub/${file}`, async (c) => c.body(
      await readFile(path.join(panelDir, "hub", file), "utf8"),
      200, { "content-type": `${contentType}; charset=utf-8` },
    ));
  }

  const serveIndex = async (c: Context): Promise<Response> => {
    const html = await readFile(path.join(panelDir, "index.html"), "utf8");
    return c.html(html.replaceAll("__PANEL_TOKEN__", token));
  };
  app.get("/", serveIndex);
  app.get("/index.html", serveIndex);
  app.get("/app.js", async (c) =>
    c.body(await readFile(path.join(panelDir, "app.js"), "utf8"), 200, { "content-type": "text/javascript; charset=utf-8" }),
  );
  app.get("/styles.css", async (c) =>
    c.body(await readFile(path.join(panelDir, "styles.css"), "utf8"), 200, { "content-type": "text/css; charset=utf-8" }),
  );

  return app;
}

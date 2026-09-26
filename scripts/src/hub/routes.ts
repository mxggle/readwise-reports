import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { SOURCE_CATALOG } from "./catalog.js";
import { createHubService, type HubOptions, type HubService } from "./service.js";
import { ApiError, fail, handle, ok, param } from "../server/http.js";

const sourceBody = z.object({ url: z.string().trim().min(1).max(4096), title: z.string().trim().max(300).optional(), category: z.string().trim().max(100).optional() }).strict();
const sourcePatch = sourceBody.omit({ url: true }).extend({ enabled: z.boolean().optional() }).refine((value) => Object.keys(value).length > 0, "Provide a source field to update");
const entryPatch = z.object({ read: z.boolean().optional(), saved: z.boolean().optional() }).strict().refine((value) => Object.keys(value).length > 0, "Provide read or saved");
const querySchema = z.object({
  view: z.enum(["all", "today", "saved"]).optional(), sourceId: z.string().max(128).optional(), category: z.string().max(100).optional(),
  q: z.string().max(500).optional(), unread: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  limit: z.coerce.number().int().min(1).max(100).optional(), offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
async function json(c: Context): Promise<unknown> {
  try { return await c.req.json(); } catch { throw new ApiError(400, "Request body must be valid JSON"); }
}
function required<T>(value: T | undefined, name: string): T {
  if (value == null) throw new ApiError(404, `${name} not found`);
  return value;
}

/** Authentication and same-origin protection are supplied by the existing parent API. */
export function hubRoutes(options: HubOptions = {}): Hono {
  const app = new Hono();
  let instance: HubService | undefined;
  // Existing panel tests and catalog browsing must not create the production database.
  const service = () => instance ??= createHubService(options);
  app.use("*", bodyLimit({ maxSize: 1_100_000, onError: (c) => fail(c, "Request body is too large", 413) }));
  app.get("/catalog", (c) => ok(c, SOURCE_CATALOG));
  app.get("/sources", handle(async (c) => ok(c, service().store.listSources())));
  app.post("/sources", handle(async (c) => {
    const body = sourceBody.parse(await json(c));
    try {
      const result = service().store.addSource(body);
      return ok(c, result.source, result.added ? 201 : 200);
    } catch (error) { throw new ApiError(400, error instanceof Error ? error.message : "Invalid feed URL"); }
  }));
  app.patch("/sources/:id", handle(async (c) => ok(c, required(service().store.updateSource(param(c, "id"), sourcePatch.parse(await json(c))), "Source"))));
  app.post("/import", handle(async (c) => {
    const body = z.object({ opml: z.string().min(1) }).strict().parse(await json(c));
    try { return ok(c, service().importOpml(body.opml)); }
    catch (error) { throw new ApiError(400, error instanceof Error ? error.message : "Invalid OPML"); }
  }));
  app.post("/refresh", handle(async (c) => {
    const body = z.object({ sourceId: z.string().min(1).max(128).optional() }).strict().parse(await json(c));
    if (body.sourceId) required(service().store.getSource(body.sourceId), "Source");
    return ok(c, await service().refresh(body.sourceId));
  }));
  app.get("/entries", handle(async (c) => ok(c, service().store.listEntries(querySchema.parse(c.req.query()), service().timezone))));
  app.get("/entries/:id", handle(async (c) => ok(c, required(service().store.getEntry(param(c, "id")), "Entry"))));
  app.patch("/entries/:id", handle(async (c) => ok(c, required(service().store.updateEntry(param(c, "id"), entryPatch.parse(await json(c))), "Entry"))));
  return app;
}

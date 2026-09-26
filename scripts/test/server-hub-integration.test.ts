import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";

const TOKEN = "integration-token";
let dir: string;
let app: ReturnType<typeof createApp>;
const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>World and ideas</title>
<item><guid>one</guid><link>https://example.com/Article</link><title>Culture and science</title>
<description><![CDATA[<p>日本の文化と科学。独立阅读。</p>]]></description></item>
</channel></rss>`;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "reading-hub-integration-"));
  app = createApp(TOKEN, {
    dbPath: path.join(dir, "hub.sqlite"),
    fetcher: async () => new Response(xml, { headers: { "content-type": "application/rss+xml" } }),
  });
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

function mutation(url: string, body: unknown, method = "POST") {
  return app.request(url, {
    method,
    headers: { "x-panel-token": TOKEN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("reading hub server integration", () => {
  it("serves the reader and token with restrictive content and framing headers", async () => {
    const res = await app.request("/hub");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain(TOKEN);
    expect(html).not.toContain("__PANEL_TOKEN__");
    for (const asset of ["app.js", "styles.css"]) {
      expect((await app.request(`/hub/${asset}`)).status).toBe(200);
    }
  });

  it("protects hub mutations and rejects a different local application origin", async () => {
    expect((await app.request("/api/hub/refresh", { method: "POST" })).status).toBe(401);
    const crossPort = await app.request("/api/hub/sources", {
      headers: { host: "127.0.0.1:4319", origin: "http://127.0.0.1:9999" },
    });
    expect(crossPort.status).toBe(403);
    expect((await app.request("/api/hub/sources", {
      headers: { "sec-fetch-site": "cross-site" },
    })).status).toBe(403);
    expect((await app.request("/hub", {
      headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    })).status).toBe(200);
  });

  it("collects without AI and keeps reading state through repeated collection", async () => {
    const added = await mutation("/api/hub/sources", { url: "https://example.com/feed.xml", category: "Culture" });
    expect(added.ok).toBe(true);
    const source = (await added.json()).data;
    const refresh = await mutation("/api/hub/refresh", { sourceId: source.id });
    expect((await refresh.json()).data.results[0].status).toBe("ok");
    const list = await (await app.request("/api/hub/entries?q=" + encodeURIComponent("日本"))).json();
    expect(list.data.total).toBe(1);
    const entry = list.data.items[0];
    expect(entry.url).toBe("https://example.com/Article");
    await mutation(`/api/hub/entries/${entry.id}`, { read: true, saved: true }, "PATCH");
    await mutation("/api/hub/refresh", { sourceId: source.id });
    const saved = (await (await app.request("/api/hub/entries?view=saved")).json()).data;
    expect(saved.total).toBe(1);
    expect(saved.items[0]).toMatchObject({ id: entry.id, read: true, saved: true });
    const detail = (await (await app.request(`/api/hub/entries/${entry.id}`)).json()).data;
    expect(detail.contentText).toContain("独立阅读");
    expect(detail.contentText).not.toContain("<p>");
  });
});

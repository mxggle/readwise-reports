import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseFeed, parseOpml } from "../src/hub/parser.js";
import { openHubStore, type HubStore } from "../src/hub/store.js";
import { createHubService } from "../src/hub/service.js";
import { hubRoutes } from "../src/hub/routes.js";
import { publicFeedUrl, isPublicAddress, readFeedBody, MAX_FEED_BYTES } from "../src/hub/network.js";

const rss = (body: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture</title>${body}</channel></rss>`;
const item = (id: string, content = "本文 中文 日本語", date = "") => `<item><guid>${id}</guid><title>Title ${id}</title><link>https://example.com/article/${id}</link><description><![CDATA[${content}]]></description>${date ? `<pubDate>${date}</pubDate>` : ""}</item>`;
const temporary: Array<{ dir: string; store: HubStore }> = [];
async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "reading-hub-test-"));
  const store = openHubStore(path.join(dir, "hub.sqlite"));
  temporary.push({ dir, store });
  return store;
}
afterEach(async () => {
  for (const { dir, store } of temporary.splice(0)) { store.close(); await rm(dir, { recursive: true, force: true }); }
});

describe("reading hub parsing", () => {
  it("selects Atom alternate links independent of attribute order and preserves CJK/short entries", () => {
    const entries = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:one</id><title>今日</title>
      <link rel="self" href="https://example.com/api"/><link href="/story" rel="alternate"/>
      <author><name>Writer</name></author><content type="html">&lt;p&gt;短い&lt;/p&gt;</content></entry></feed>`, "https://example.com/feed");
    expect(entries).toEqual([expect.objectContaining({ externalId: "tag:one", url: "https://example.com/story", contentText: "短い", author: "Writer", contentKind: "feed-content", publishedAt: null })]);
  });

  it("retains image-only and undated entries without fabricating a URL from an opaque GUID", () => {
    const entries = parseFeed(rss(`<item><guid>opaque-id</guid><title>Photo</title><description><![CDATA[<img src="https://example.com/p.png">]]></description></item>`), "https://example.com/feed");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ url: "https://example.com/feed", publishedAt: null, contentText: "" });
  });

  it("supports RSS content namespaces, encoded markup and XHTML Atom content", () => {
    const full = parseFeed(rss(`<item><guid>full</guid><title>Full</title><content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>First</p><p>Second</p><script>bad()</script>]]></content:encoded></item>`), "https://example.com/feed");
    expect(full[0]).toMatchObject({ contentText: "First\nSecond", contentKind: "feed-content" });
    const xhtml = parseFeed(`<feed><entry><id>xhtml</id><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>A</p><p>B</p></div></content></entry></feed>`, "https://example.com/feed");
    expect(xhtml[0].contentText).toBe("A\nB");
    const mixed = parseFeed(`<feed><entry><id>mixed</id><content type="xhtml"><div><p>Before <b>bold</b> after.</p></div></content></entry></feed>`, "https://example.com/feed");
    expect(mixed[0].contentText).toBe("Before bold after.");
  });

  it("decodes HTML named/numeric entities in CDATA into inert reading text", () => {
    const entries = parseFeed(rss(item("entities", "<p>It&rsquo;s science &mdash; &#x65E5;&#26412; &lt;img onerror=bad()&gt;</p>")), "https://example.com/feed");
    expect(entries[0].contentText).toBe("It’s science — 日本 <img onerror=bad()>");
  });

  it("normalizes tracking-only URL fallback identity without lowercasing article paths", () => {
    const entries = parseFeed(rss('<item><link>https://example.com/Story?utm_source=a&amp;id=123#part</link></item>'), "https://example.com/feed");
    expect(entries[0].externalId).toBe("https://example.com/Story?id=123");
    expect(entries[0].url).toContain("utm_source=a");
  });

  it("rejects malformed XML, non-feeds, document types and entities", () => {
    for (const xml of ["<rss><channel>", "<html><body>Hello</body></html>", '<!DOCTYPE rss [<!ENTITY x "attack">]><rss/>']) {
      expect(() => parseFeed(xml, "https://example.com/feed")).toThrow();
    }
  });

  it("accepts empty valid feeds and OPML without inventing entries", () => {
    expect(parseFeed("<feed/>", "https://example.com/feed")).toEqual([]);
    expect(parseFeed("<rss><channel/></rss>", "https://example.com/feed")).toEqual([]);
    expect(parseOpml("<opml><body/></opml>")).toEqual([]);
  });

  it("extracts nested OPML categories with encoded URLs", () => {
    expect(parseOpml('<opml><body><outline text="News"><outline text="One" xmlUrl="https://example.com/feed?a=1&amp;b=2"/></outline></body></opml>'))
      .toEqual([{ title: "One", category: "News", url: "https://example.com/feed?a=1&b=2" }]);
  });
});

describe("reading hub persistence", () => {
  it("persists every item, scopes GUIDs to sources, retains reading state and first ingestion", async () => {
    const store = await setup();
    const a = store.addSource({ url: "https://example.com/A", category: "World" }).source;
    const b = store.addSource({ url: "https://example.com/a" }).source;
    expect(a.id).not.toBe(b.id); // URL paths are case-sensitive.
    const entries = parseFeed(rss(Array.from({ length: 180 }, (_, n) => item(String(n))).join("")), a.url);
    expect(store.ingest(a.id, entries, { etag: "one", lastModified: null }, "2026-09-25T00:00:00.000Z")).toBe(180);
    expect(store.ingest(b.id, entries.slice(0, 1), { etag: null, lastModified: null })).toBe(1);
    const first = store.listEntries({ sourceId: a.id }).items[0];
    store.updateEntry(first.id, { read: true, saved: true });
    const updated = entries.map((entry) => ({ ...entry, contentText: "Updated body" }));
    expect(store.ingest(a.id, updated, { etag: "two", lastModified: null })).toBe(0);
    expect(store.getEntry(first.id)).toMatchObject({ read: true, saved: true, contentText: "Updated body", ingestedAt: "2026-09-25T00:00:00.000Z" });
    expect(store.listEntries({ limit: 50, offset: 150 }).items).toHaveLength(31);
    expect(store.listEntries({ view: "saved" }).total).toBe(1);
    expect(store.getSource(a.id)).toMatchObject({ entryCount: 180, unreadCount: 179 });
    store.updateSource(a.id, { enabled: false });
    expect(store.listEntries().total).toBe(181);
  });

  it("supports literal Chinese and Japanese substring search, including SQL wildcard text", async () => {
    const store = await setup();
    const source = store.addSource({ url: "https://example.com/feed" }).source;
    store.ingest(source.id, parseFeed(rss(item("a", "中文新闻 日本語 100% _literal") + item("b", "Other")), source.url), { etag: null, lastModified: null });
    for (const q of ["中文新闻", "日本語", "100%", "_literal"]) expect(store.listEntries({ q }).total).toBe(1);
    expect(store.listEntries({ q: "%' OR 1=1 --" }).total).toBe(0);
    expect(store.listEntries({ q: "%" }).total).toBe(1);
  });

  it("uses the configured timezone for Today and ingestion date only for undated items", async () => {
    const store = await setup();
    const source = store.addSource({ url: "https://example.com/feed" }).source;
    store.ingest(source.id, parseFeed(rss(item("today", "A", "2026-09-25T16:00:00Z") + item("yesterday", "B", "2026-09-25T14:00:00Z") + item("undated")), source.url), { etag: null, lastModified: null }, "2026-09-26T02:00:00.000Z");
    const today = store.listEntries({ view: "today" }, "Asia/Tokyo", new Date("2026-09-26T01:00:00Z"));
    expect(today.total).toBe(2);
  });

  it("rolls back partial ingestion and HTTP validators when persistence fails", async () => {
    const store = await setup();
    const source = store.addSource({ url: "https://example.com/feed" }).source;
    const entries = parseFeed(rss(item("one") + item("two")), source.url);
    expect(() => store.ingest(source.id, [entries[0], { ...entries[1], title: null as any }], { etag: "uncommitted", lastModified: null })).toThrow();
    expect(store.listEntries().total).toBe(0);
    expect(store.validators(source.id).etag).toBeNull();
    store.ingest(source.id, entries, { etag: "committed", lastModified: null });
    const reopened = openHubStore(store.dbPath);
    expect(reopened.listEntries().total).toBe(2);
    expect(reopened.validators(source.id).etag).toBe("committed");
    reopened.close();
  });

  it("preserves collected full content when a later feed contains only an excerpt or no body", async () => {
    const store = await setup();
    const source = store.addSource({ url: "https://example.com/feed" }).source;
    const original = { ...parseFeed(rss(item("one")), source.url)[0], contentText: "Original full text", contentKind: "feed-content" as const };
    const validators = { etag: null, lastModified: null };
    store.ingest(source.id, [original], validators);
    const id = store.listEntries().items[0].id;
    store.updateEntry(id, { saved: true });
    for (const contentText of ["", "Short excerpt"]) {
      store.ingest(source.id, [{ ...original, contentText, contentKind: "excerpt" }], validators);
      expect(store.getEntry(id)).toMatchObject({ contentText: "Original full text", contentKind: "feed-content", saved: true });
    }
    store.ingest(source.id, [{ ...original, contentText: "Revised full text" }], validators);
    expect(store.getEntry(id)?.contentText).toBe("Revised full text");
  });
});

describe("reading hub ingestion", () => {
  it("advances HTTP validators only with persisted entries and isolates outages", async () => {
    const store = await setup();
    const one = store.addSource({ url: "https://example.com/one" }).source;
    const two = store.addSource({ url: "https://example.com/two" }).source;
    let broken = false;
    const fetcher = vi.fn(async (url: string) => {
      if (url === two.url) return new Response("unavailable", { status: 503 });
      return new Response(broken ? "<html>invalid</html>" : rss(item("entry")), { headers: { etag: broken ? "bad" : "good" } });
    });
    const service = createHubService({ store, fetcher });
    const result = await service.refresh();
    expect(result.results.map((result) => result.status).sort()).toEqual(["failed", "ok"]);
    expect(store.listEntries().total).toBe(1);
    expect(store.validators(one.id).etag).toBe("good");
    broken = true;
    expect((await service.refresh(one.id)).results[0].status).toBe("failed");
    expect(store.validators(one.id).etag).toBe("good");
    expect(store.getSource(one.id)?.lastError).toContain("not an RSS");
    expect(store.listEntries().total).toBe(1);
    const conditional = createHubService({ store, fetcher: async (_url, options) => {
      expect(options.headers["if-none-match"]).toBe("good");
      return new Response(null, { status: 304 });
    } });
    expect((await conditional.refresh(one.id)).results[0].status).toBe("not-modified");
    expect(store.getSource(one.id)?.lastError).toBeNull();
  });

  it("bounds hanging fetchers and marks concurrent duplicate refreshes busy", async () => {
    const store = await setup();
    const source = store.addSource({ url: "https://example.com/feed" }).source;
    const service = createHubService({ store, timeoutMs: 20, fetcher: async () => new Promise<Response>(() => {}) });
    const running = service.refresh(source.id);
    expect((await service.refresh(source.id)).results[0].status).toBe("busy");
    expect((await running).results[0]).toMatchObject({ status: "failed", error: "Feed request timed out" });
    expect((await service.refresh(source.id)).results[0].status).toBe("failed"); // lock was released
  });

  it("imports independently, deduplicates repeated URLs and rejects private destinations", async () => {
    const store = await setup();
    const service = createHubService({ store });
    const xml = '<opml><body><outline text="Science"><outline text="A" xmlUrl="https://example.com/feed"/><outline text="Again" xmlUrl="https://example.com/feed"/><outline text="Bad" xmlUrl="http://127.0.0.1/private"/></outline></body></opml>';
    const result = service.importOpml(xml);
    expect(result).toMatchObject({ added: 1, duplicates: 1 });
    expect(result.errors).toHaveLength(1);
    expect(store.listSources()[0].category).toBe("Science");
    expect(service.importOpml(xml)).toMatchObject({ added: 0, duplicates: 2 });
  });

  it("prioritizes previously unattempted sources after the refresh budget expires", async () => {
    const store = await setup();
    for (let i = 0; i < 7; i++) store.addSource({ url: `https://example.com/feed-${i}` });
    const service = createHubService({ store, timeoutMs: 100, refreshBudgetMs: 15, fetcher: async () => new Promise<Response>(() => {}) });
    const first = await service.refresh();
    const skipped = new Set(first.results.filter((result) => result.status === "busy").map((result) => result.sourceId));
    expect(skipped.size).toBeGreaterThan(0);
    const second = await service.refresh();
    expect(second.results.some((result) => skipped.has(result.sourceId) && result.status === "failed")).toBe(true);
  });
});

describe("reading hub API", () => {
  it("supports add/refresh/search/read/save and validates errors without silent mutation", async () => {
    const store = await setup();
    const app = hubRoutes({ store, fetcher: async () => new Response(rss(item("first"))) });
    async function request(url: string, method = "GET", body?: unknown) {
      const response = await app.request(url, { method, headers: { "content-type": "application/json" }, body: body == null ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }
    expect((await request("/catalog")).body.data).toHaveLength(8);
    expect((await request("/sources")).body.data).toEqual([]);
    const added = await request("/sources", "POST", { url: "https://example.com/feed", title: "News" });
    expect(added.status).toBe(201);
    expect((await request("/refresh", "POST", {})).body.data.results[0].added).toBe(1);
    const list = await request("/entries?q=" + encodeURIComponent("日本語"));
    expect(list.body.data.total).toBe(1);
    const id = list.body.data.items[0].id;
    expect((await request(`/entries/${id}`, "PATCH", { read: true, saved: true })).body.data).toMatchObject({ read: true, saved: true });
    expect((await request("/entries?view=saved")).body.data.total).toBe(1);
    expect((await request("/entries?unread=true")).body.data.total).toBe(0);
    expect((await request(`/entries/${id}`, "PATCH", { read: "true" })).status).toBe(400);
    expect((await request("/entries?limit=-2")).status).toBe(400);
    expect((await request("/entries/missing")).status).toBe(404);
    expect((await request("/sources", "POST", { url: "http://localhost:4319/api" })).status).toBe(400);
    expect((await request(`/sources/${added.body.data.id}`, "PATCH", { enabled: false })).body.data.enabled).toBe(false);
    expect((await request("/refresh", "POST", {})).body.data.results).toEqual([]);
    expect((await request("/entries")).body.data.total).toBe(1);
  });
});

describe("reading hub public URL boundary", () => {
  it("rejects alternate IP encodings, credentials, loopback, private IPv4/IPv6 and non-http schemes", () => {
    for (const url of ["http://127.1/feed", "http://2130706433", "http://0x7f000001", "http://192.168.1.1", "http://[::1]", "http://[::ffff:127.0.0.1]", "http://[fc00::1]", "http://foo.local/feed", "file:///etc/passwd", "https://user:secret@example.com/feed"]) {
      expect(() => publicFeedUrl(url), url).toThrow();
    }
    expect(publicFeedUrl("https://example.com/Feed#one")).toBe("https://example.com/Feed");
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
    expect(isPublicAddress("169.254.169.254")).toBe(false);
  });

  it("rejects oversized bodies and decodes XML-declared encodings", async () => {
    await expect(readFeedBody(new Response("small", { headers: { "content-length": String(MAX_FEED_BYTES + 1) } }), new AbortController().signal)).rejects.toThrow("size limit");
    const body = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss>caf'), Buffer.from([0xe9]), Buffer.from("</rss>")]);
    expect(await readFeedBody(new Response(body), new AbortController().signal)).toContain("café");
  });
});

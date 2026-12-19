import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import qiaomu from "../../skills/qiaomu/index.js";
import folo from "../../skills/folo/index.js";
import * as qiaomuReading from "../../skills/qiaomu/lib/reading.js";
import * as foloReading from "../../skills/folo/lib/reading.js";
import * as qiaomuClient from "../../skills/qiaomu/lib/client.js";
import * as foloClient from "../../skills/folo/lib/client.js";
import { findSkill, loadRegistry } from "../src/kernel/registry.js";
import { filterUnprocessed, markProcessedItems, openProcessedStore } from "../src/kernel/processed-store.js";
import type { DedupItem, SkillContext } from "../src/kernel/types.js";

const NOW = new Date("2026-09-26T09:00:00.000Z");
const fixtures = [
  { id: "new", title: "Original English title", url: "https://publisher.example/new", publishedAt: "2026-09-26T08:00:00Z" },
  { id: "old", title: "原始中文标题", url: "https://publisher.example/old", publishedAt: "2026-09-25T08:00:00Z" },
];
function sourceEntries(_id: string, entries = fixtures) { return entries; }

function rss(entries: unknown[]): string {
  return '<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Publisher</title>' +
    entries.map((value) => {
      if (!value || typeof value !== "object") return "<item/>";
      const e = value as Record<string, string>;
      return "<item><guid>" + (e.id || "") + "</guid><title><![CDATA[" + (e.title || "") +
        "]]></title><link><![CDATA[" + (e.url || "") + "]]></link><pubDate>" + (e.publishedAt || "") +
        "</pubDate><dc:creator>Original author</dc:creator><description><![CDATA[AI_SUMMARY REMOTE_CONTENT]]></description></item>";
    }).join("") + "</channel></rss>";
}

function mockSource(id: string, entries: unknown[] = sourceEntries(id)) {
  const fetchMock = vi.fn(async (_input: string | URL) => new Response(rss(entries), { headers: { "Content-Type": "application/rss+xml" } }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function context(id: string): Promise<SkillContext> {
  const config = findSkill(await loadRegistry(), id)!.manifest;
  return {
    config, date: "2026-09-26", timezone: "Asia/Tokyo", dryRun: false,
    ai: { complete: vi.fn(async () => { throw new Error("AI must never be called"); }) },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    paths: { outputDir: `docs/${id}`, rawDir: `generated/raw/${id}`, generatedDir: "generated" },
    writer: { writeRaw: vi.fn(async () => "raw.json"), writeReport: vi.fn(async () => `docs/${id}/2026-09-26.md`) },
    store: {
      filterUnprocessed: vi.fn(async <T extends DedupItem>(items: T[]) => ({ fresh: items, skipped: [] as T[] })) as SkillContext["store"]["filterUnprocessed"],
      markProcessed: vi.fn(async () => {}),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("QIAOMU_SOURCE_IDS", "importai");
  vi.stubEnv("FOLO_SOURCE_IDS", "techcrunch");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each([
  { id: "qiaomu", run: qiaomu, reading: qiaomuReading },
  { id: "folo", run: folo, reading: foloReading },
])("$id original reading", ({ id, run, reading }) => {
  it("fetches only original publisher feeds from the local catalog without aggregator or AI calls", async () => {
    const fetchMock = mockSource(id);
    const ctx = await context(id);
    const result = await run(ctx);
    expect(result.itemsProcessed).toBe(2);
    expect(ctx.ai.complete).not.toHaveBeenCalled();
    const report = vi.mocked(ctx.writer.writeReport).mock.calls[0][0];
    expect(report).toContain("[Original English title](<https://publisher.example/new>)");
    expect(report.indexOf("Original English title")).toBeLessThan(report.indexOf("原始中文标题"));
    const raw = JSON.stringify(vi.mocked(ctx.writer.writeRaw).mock.calls);
    expect(report + raw).not.toMatch(/AI_TRANSLATED_TITLE|AI_REWRITE|AI_SUMMARY|REMOTE_CONTENT/);
    expect(ctx.store.markProcessed).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ title: fixtures[0].title, source: id })]));
    expect(vi.mocked(ctx.writer.writeReport).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(ctx.store.markProcessed).mock.invocationCallOrder[0]);
    for (const call of fetchMock.mock.calls) {
      expect(new URL(call[0]).hostname).toBe(id === "qiaomu" ? "importai.substack.com" : "techcrunch.com");
    }
    for (const [, options] of vi.mocked(fetch).mock.calls) expect(options?.method ?? "GET").toBe("GET");
  });

  it("performs no writes or dedup updates in dry-run", async () => {
    mockSource(id);
    const ctx = await context(id);
    ctx.dryRun = true;
    expect((await run(ctx)).itemsProcessed).toBe(2);
    expect(ctx.writer.writeRaw).not.toHaveBeenCalled();
    expect(ctx.writer.writeReport).not.toHaveBeenCalled();
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
    expect(ctx.ai.complete).not.toHaveBeenCalled();
  });

  it("deduplicates before applying maxItems and marks only emitted articles", async () => {
    mockSource(id, sourceEntries(id, [fixtures[1], fixtures[0], { ...fixtures[0], id: "duplicate-url" }]));
    const ctx = await context(id);
    ctx.config.digest.maxItems = 1;
    ctx.store.filterUnprocessed = vi.fn(async <T extends DedupItem>(items: T[]) => ({ fresh: items.slice(1), skipped: items.slice(0, 1) })) as SkillContext["store"]["filterUnprocessed"];
    expect(await run(ctx)).toMatchObject({ itemsProcessed: 1, itemsSkipped: 1 });
    expect(vi.mocked(ctx.store.filterUnprocessed).mock.calls[0][0]).toHaveLength(2);
    expect(ctx.store.markProcessed).toHaveBeenCalledWith([expect.objectContaining({ title: fixtures[1].title, source: id })]);
  });

  it("leaves entries beyond maxItems unprocessed", async () => {
    mockSource(id);
    const ctx = await context(id);
    ctx.config.digest.maxItems = 1;
    await run(ctx);
    expect(ctx.store.markProcessed).toHaveBeenCalledWith([expect.objectContaining({ title: fixtures[0].title, source: id })]);
  });

  it.each(["writeRaw", "writeReport"] as const)("does not mark articles processed if %s fails", async (method) => {
    mockSource(id);
    const ctx = await context(id);
    vi.mocked(ctx.writer[method]).mockRejectedValueOnce(new Error("disk full"));
    await expect(run(ctx)).rejects.toThrow("disk full");
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });

  it("rejects unsafe URLs, malformed entries, old and future articles", async () => {
    const entries = sourceEntries(id, [
      fixtures[0],
      { ...fixtures[1], id: "unsafe", url: "javascript:alert(1)" },
      { ...fixtures[1], id: "credentials", url: "https://user:secret@publisher.example/" },
      { ...fixtures[1], id: "ancient", publishedAt: "2020-01-01T00:00:00Z" },
      { ...fixtures[1], id: "future", publishedAt: "2026-09-27T00:00:00Z" },
      { ...fixtures[1], id: "bad-date", publishedAt: "not a date" },
    ]);
    mockSource(id, [...entries, null, { id: "incomplete" }]);
    const ctx = await context(id);
    expect((await run(ctx)).itemsProcessed).toBe(1);
    expect(ctx.store.markProcessed).toHaveBeenCalledWith([expect.objectContaining({ title: fixtures[0].title, source: id })]);
  });

  it.each(["empty", "network", "schema", "http"])("preserves reports on %s failure or empty input", async (kind) => {
    if (kind === "empty") mockSource(id, []);
    else vi.stubGlobal("fetch", vi.fn(async () => {
      if (kind === "network") throw new Error("offline");
      if (kind === "http") return new Response("failure", { status: 503 });
      return new Response("<html>Not a feed</html>");
    }));
    const ctx = await context(id);
    expect(await run(ctx)).toEqual({ itemsProcessed: 0, itemsSkipped: 0 });
    expect(ctx.writer.writeReport).not.toHaveBeenCalled();
    expect(ctx.writer.writeRaw).not.toHaveBeenCalled();
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });

  it("keeps same-day reruns and deduplicates following days using real SQLite", async () => {
    mockSource(id);
    const ctx = await context(id);
    const dir = await mkdtemp(path.join(os.tmpdir(), `reading-${id}-`));
    const store = await openProcessedStore(path.join(dir, "dedup.sqlite"));
    try {
      ctx.store = {
        filterUnprocessed: (items) => filterUnprocessed(store, items, ctx.date),
        markProcessed: (items) => markProcessedItems(store, items, ctx.date, NOW.toISOString()),
      };
      expect((await run(ctx)).itemsProcessed).toBe(2);
      expect((await run(ctx)).itemsProcessed).toBe(2);
      vi.setSystemTime(new Date("2026-09-27T09:00:00Z"));
      ctx.date = "2026-09-27";
      expect(await run(ctx)).toEqual({ itemsProcessed: 0, itemsSkipped: 1 });
      expect(ctx.writer.writeReport).toHaveBeenCalledTimes(2);
    } finally { store.db.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("escapes untrusted titles and link delimiters in Markdown", () => {
    const page = reading.renderReadingList("Source", "2026-09-26", [{
      id: "x", source: id, text: "", feedTitle: "<img onerror=alert(1)>",
      title: "[click](javascript:evil) <script>alert(1)</script>",
      url: "https://publisher.example/a(b)", createdAt: NOW.toISOString(),
    }], "");
    expect(page).not.toContain("<script>");
    expect(page).not.toContain("<img");
    expect(page).toContain("\\[click\\]\\(javascript:evil\\)");
    expect(page).toContain("<https://publisher.example/a%28b%29>");
  });

  it("bounds a historical report at local midnight and today's at now", () => {
    const historical = reading.reportWindow("2026-09-24", "Asia/Tokyo", 24);
    expect(new Date(historical.end).toISOString()).toBe("2026-09-24T14:59:59.999Z");
    expect(reading.reportWindow("2026-09-26", "Asia/Tokyo", 24).end).toBe(NOW.getTime());
    expect(new Date(reading.reportWindow("2026-03-08", "America/New_York", 24).end).toISOString()).toBe("2026-03-09T03:59:59.999Z");
  });
});

describe.each([
  { id: "qiaomu", client: qiaomuClient },
  { id: "folo", client: foloClient },
])("$id direct RSS/Atom adapter", ({ id, client }) => {
  const source = { id: "publisher", name: "Publisher", siteUrl: "https://publisher.example/", feedUrls: ["https://publisher.example/feed.xml"], enabled: true };

  it("reads Atom alternate links, relative URLs and original titles", async () => {
    const items = await client.parseFeed(
      '<feed xmlns="http://www.w3.org/2005/Atom"><title>Feed</title><entry><id>urn:post:123</id>' +
      '<title>Research &amp; Engineering</title><link rel="self" href="/api/123"/>' +
      '<link rel="alternate" href="/posts/123"/><published>2026-09-26T08:00:00Z</published>' +
      '<author><name>Author</name></author><summary>AI_SUMMARY</summary></entry></feed>',
      source, source.feedUrls[0],
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "Research & Engineering", url: "https://publisher.example/posts/123", author: "Author", source: id });
    expect(JSON.stringify(items)).not.toContain("AI_SUMMARY");
  });

  it("handles RSS 1.0 and Dublin Core dates", async () => {
    const items = await client.parseFeed(
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
      '<channel rdf:about="https://publisher.example/"><title>Feed</title><link>https://publisher.example/</link><description>Feed</description></channel>' +
      '<item rdf:about="https://publisher.example/post"><title>RSS 1</title><link>https://publisher.example/post</link><dc:date>2026-09-26T08:00:00Z</dc:date></item></rdf:RDF>',
      source, source.feedUrls[0],
    );
    expect(items[0]).toMatchObject({ title: "RSS 1", createdAt: "2026-09-26T08:00:00.000Z" });
  });

  it("does not invent a publisher URL from an opaque GUID", async () => {
    expect(await client.parseFeed(rss([{ ...fixtures[0], url: "" }]), source, source.feedUrls[0])).toEqual([]);
  });

  it("does not expand external XML entities", async () => {
    await expect(client.parseFeed('<!DOCTYPE rss [<!ENTITY secret SYSTEM "file:///etc/passwd">]><rss/>', source, source.feedUrls[0])).rejects.toThrow("entities");
  });

  it("follows a publisher redirect and falls back between native feed URLs", async () => {
    const mock = vi.fn()
      .mockResolvedValueOnce(new Response("bad", { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location: "https://publisher.example/atom.xml" } }))
      .mockResolvedValueOnce(new Response(rss(fixtures)));
    vi.stubGlobal("fetch", mock);
    const result = await client.fetchFeed({ ...source, feedUrls: ["https://publisher.example/broken", ...source.feedUrls] });
    expect(result.items).toHaveLength(2);
    expect(result.feedUrl).toBe("https://publisher.example/atom.xml");
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it.each(["https://api.folo.is/feeds", "https://rss.qiaomu.ai/api/entries", "https://rsshub.app/hackernews"])("blocks an aggregator redirect to %s", async (destination) => {
    const mock = vi.fn(async () => new Response(null, { status: 302, headers: { Location: destination } }));
    vi.stubGlobal("fetch", mock);
    expect((await client.fetchFeed(source)).error).toContain("Aggregator endpoints");
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("enforces a bounded feed response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x".repeat(8 * 1024 * 1024 + 1))));
    expect((await client.fetchFeed(source)).error).toBe("Feed exceeds 8 MiB");
  });

  it("uses an empty selection for unknown source IDs without falling back to a remote reader", async () => {
    vi.stubEnv(id === "qiaomu" ? "QIAOMU_SOURCE_IDS" : "FOLO_SOURCE_IDS", "unknown-source");
    const mock = mockSource(id);
    const ctx = await context(id);
    expect(await client.fetchArticles(ctx.log)).toEqual([]);
    expect(mock).not.toHaveBeenCalled();
    expect(ctx.log.warn).toHaveBeenCalled();
  });

  it("isolates failed native feeds and keeps successful sources", async () => {
    const catalog = (await client.loadSources()).filter(s => s.enabled).slice(0, 2);
    vi.stubEnv(id === "qiaomu" ? "QIAOMU_SOURCE_IDS" : "FOLO_SOURCE_IDS", catalog.map(s => s.id).join(","));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => catalog[0].feedUrls.includes(String(input))
      ? new Response(rss(fixtures)) : new Response("offline", { status: 503 })));
    const ctx = await context(id);
    expect(await client.fetchArticles(ctx.log)).toHaveLength(2);
    expect(ctx.log.warn).toHaveBeenCalled();
  });

  it("keeps enabled catalog URLs free of reader APIs and RSSHub proxies", async () => {
    const sources = await client.loadSources();
    const enabled = sources.filter(s => s.enabled);
    expect(enabled.length).toBeGreaterThan(0);
    expect(new Set(sources.map(s => s.id)).size).toBe(sources.length);
    for (const source of enabled) {
      expect(source.feedUrls.length).toBeGreaterThan(0);
      for (const address of source.feedUrls) {
        const url = new URL(address);
        expect(["http:", "https:"]).toContain(url.protocol);
        expect(url.hostname).not.toMatch(/rsshub|rss\.qiaomu\.ai|(?:api|app)\.(?:folo|follow)\.is/);
      }
    }
  });
});

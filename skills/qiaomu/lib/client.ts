import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import Parser from "rss-parser";
import { z } from "zod";
import type { Logger } from "../../_sdk/index.js";
import { httpUrl, type ReadingItem } from "./reading.js";

const COLLECTION = "qiaomu";
const SOURCE_IDS_ENV = "QIAOMU_SOURCE_IDS";
const MAX_BYTES = 8 * 1024 * 1024;
const Source = z.object({
  id: z.string().min(1), name: z.string().min(1), siteUrl: z.string().url(),
  feedUrls: z.array(z.string().url()), enabled: z.boolean(),
});
const Catalog = z.object({ version: z.literal(1), sources: z.array(Source) });
export type FeedSource = z.infer<typeof Source>;
export interface FeedResult { items: ReadingItem[]; feedUrl?: string; error?: string }

// Discovery is a one-time authoring step. Runtime loads only the local catalog.
export async function loadSources(): Promise<FeedSource[]> {
  return Catalog.parse(JSON.parse(await readFile(new URL("../sources.json", import.meta.url), "utf8"))).sources;
}

function feedUrl(value: string): URL {
  const safe = httpUrl(value);
  if (!safe) throw new Error("Feed URL must be HTTP(S), without credentials");
  const url = new URL(safe);
  if (["rss.qiaomu.ai", "api.folo.is", "api.follow.is", "app.folo.is", "app.follow.is"].includes(url.hostname)
    || url.hostname.includes("rsshub")) throw new Error("Aggregator endpoints are not direct publisher feeds");
  return url;
}

async function readFeed(address: string): Promise<{ xml: string; url: string }> {
  let url = feedUrl(address);
  const signal = AbortSignal.timeout(20_000);
  for (let redirect = 0; redirect <= 5; redirect++) {
    const response = await fetch(url, {
      redirect: "manual", signal,
      headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml", "User-Agent": "readwise-reports/1.0 (RSS reader)" },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error("Redirect without a location");
      url = feedUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error("HTTP " + response.status); }
    if (!response.body) throw new Error("Empty response");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel(); throw new Error("Feed exceeds 8 MiB"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    const declaration = bytes.subarray(0, 200).toString("ascii").match(/encoding\s*=\s*["']([^"']+)/i)?.[1];
    const charset = response.headers.get("content-type")?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1];
    return { xml: new TextDecoder(declaration || charset || "utf-8").decode(bytes), url: url.href };
  }
  throw new Error("Too many redirects");
}

export async function parseFeed(xml: string, source: FeedSource, baseUrl: string): Promise<ReadingItem[]> {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML declarations with entities are not supported");
  const parsed = await new Parser<Record<string, never>, { author?: string }>().parseString(xml);
  const items: ReadingItem[] = [];
  for (const entry of parsed.items) {
    const title = entry.title?.trim();
    const date = Date.parse(entry.isoDate || entry.pubDate || "");
    const address = entry.link || httpUrl(entry.guid);
    let link: string | undefined;
    try { if (address) link = httpUrl(new URL(address, baseUrl).href); } catch { /* malformed link */ }
    if (!title || !link || !Number.isFinite(date)) continue;
    const identity = new URL(link);
    identity.hash = "";
    items.push({
      id: COLLECTION + ":" + createHash("sha256").update(identity.href).digest("hex"),
      title, url: link, source: COLLECTION, sourceUrl: baseUrl,
      feedTitle: source.name, author: entry.creator || entry.author || undefined,
      createdAt: new Date(date).toISOString(), text: "",
    });
  }
  return items;
}

export async function fetchFeed(source: FeedSource): Promise<FeedResult> {
  let error = "No native RSS/Atom feed configured";
  for (const address of source.feedUrls) {
    try {
      const { xml, url } = await readFeed(address);
      return { items: await parseFeed(xml, source, url), feedUrl: url };
    } catch (err) { error = err instanceof Error ? err.message : "Feed request failed"; }
  }
  return { items: [], error };
}

export async function fetchArticles(log: Logger): Promise<ReadingItem[]> {
  let sources: FeedSource[];
  try { sources = await loadSources(); }
  catch { log.warn("Cannot read local sources.json; no articles fetched."); return []; }
  const requested = new Set((process.env[SOURCE_IDS_ENV] || "").split(",").map((s) => s.trim()).filter(Boolean));
  for (const id of requested) {
    if (!sources.some((s) => s.id === id && s.enabled)) log.warn("Unknown or disabled source ID: " + id);
  }
  sources = sources.filter((s) => s.enabled && (!requested.size || requested.has(s.id)));
  const items: ReadingItem[] = [];
  let succeeded = 0;
  for (let offset = 0; offset < sources.length; offset += 6) {
    const batch = sources.slice(offset, offset + 6);
    const results = await Promise.all(batch.map(fetchFeed));
    results.forEach((result, index) => {
      if (result.error) log.warn(batch[index].name + ": " + result.error);
      else { succeeded++; items.push(...result.items); }
    });
  }
  log.info("Direct RSS/Atom: " + succeeded + "/" + sources.length + " feeds available; " + items.length + " articles before date filtering and dedup.");
  return items;
}

import path from "node:path";
import { fetchPublicFeed, FETCH_TIMEOUT_MS, readFeedBody } from "./network.js";
import { parseFeed, parseOpml } from "./parser.js";
import { HubStore, openHubStore } from "./store.js";
import type { FeedFetcher, RefreshResult } from "./types.js";

export interface HubOptions {
  dbPath?: string;
  store?: HubStore;
  fetcher?: FeedFetcher;
  timezone?: string;
  timeoutMs?: number;
  refreshBudgetMs?: number;
}

// Shared across route/service instances in one local server, keyed by database and source.
const refreshing = new Set<string>();
const errorText = (error: unknown) => error instanceof Error ? error.message : "Feed refresh failed";

export class HubService {
  readonly store: HubStore;
  readonly timezone: string;
  private readonly fetcher: FeedFetcher;
  constructor(private readonly options: HubOptions = {}) {
    this.store = options.store ?? openHubStore(options.dbPath ?? process.env.READING_HUB_DB ?? path.resolve("generated/reading-hub.sqlite"));
    this.timezone = options.timezone ?? process.env.REPORT_TIMEZONE ?? "Asia/Tokyo";
    // Fail early for an invalid local configuration instead of breaking only the Today view.
    new Intl.DateTimeFormat("en", { timeZone: this.timezone });
    this.fetcher = options.fetcher ?? fetchPublicFeed;
  }

  close(): void { this.store.close(); }

  importOpml(xml: string): { added: number; duplicates: number; errors: string[] } {
    if (Buffer.byteLength(xml) > 1024 * 1024) throw new Error("OPML exceeds the 1 MB size limit");
    const sources = parseOpml(xml);
    if (sources.length > 500) throw new Error("Import at most 500 subscriptions per OPML file");
    let added = 0;
    let duplicates = 0;
    const errors: string[] = [];
    sources.forEach((source, index) => {
      try {
        const result = this.store.addSource(source);
        if (result.added) added++; else duplicates++;
      } catch (error) { errors.push(`Feed ${index + 1}: ${errorText(error)}`); }
    });
    return { added, duplicates, errors };
  }

  async refresh(sourceId?: string): Promise<{ results: RefreshResult[] }> {
    const sources = sourceId ? [this.store.getSource(sourceId)].filter((source) => source != null) : this.store.listSources().filter((source) => source.enabled)
      .sort((a, b) => (a.lastFetchedAt ?? "").localeCompare(b.lastFetchedAt ?? ""));
    if (sourceId && sources.length === 0) throw new Error("Source not found");
    const deadline = Date.now() + (this.options.refreshBudgetMs ?? 45_000);
    const results: RefreshResult[] = new Array(sources.length);
    let next = 0;
    const worker = async () => {
      while (next < sources.length) {
        const index = next++;
        const source = sources[index];
        const key = `${this.store.dbPath}:${source.id}`;
        if (refreshing.has(key) || Date.now() >= deadline) {
          results[index] = { sourceId: source.id, status: "busy", added: 0, error: "Already refreshing or refresh time budget reached; try again" };
          continue;
        }
        refreshing.add(key);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new Error("Feed request timed out")), Math.min(this.options.timeoutMs ?? FETCH_TIMEOUT_MS, deadline - Date.now()));
        try {
          const validators = this.store.validators(source.id);
          const headers: Record<string, string> = { accept: "application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1" };
          if (validators.etag) headers["if-none-match"] = validators.etag;
          if (validators.lastModified) headers["if-modified-since"] = validators.lastModified;
          const response = await Promise.race([
            this.fetcher(source.url, { headers, signal: controller.signal }),
            new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("Feed request timed out")), { once: true })),
          ]);
          if (response.status === 304) {
            this.store.recordFetch(source.id, null);
            results[index] = { sourceId: source.id, status: "not-modified", added: 0 };
          } else {
            if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}`);
            const xml = await readFeedBody(response, controller.signal);
            const items = parseFeed(xml, response.url || source.url);
            const added = this.store.ingest(source.id, items, { etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified") });
            results[index] = { sourceId: source.id, status: "ok", added };
          }
        } catch (error) {
          const message = controller.signal.aborted ? "Feed request timed out" : errorText(error);
          this.store.recordFetch(source.id, message);
          results[index] = { sourceId: source.id, status: "failed", added: 0, error: message };
        } finally {
          clearTimeout(timeout);
          refreshing.delete(key);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, sources.length) }, worker));
    return { results };
  }
}

export const createHubService = (options: HubOptions = {}): HubService => new HubService(options);

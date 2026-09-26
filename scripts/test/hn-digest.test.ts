import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Article } from "../../skills/hn/lib/types.js";

vi.mock("../../skills/hn/lib/feeds.js", () => ({ RSS_FEEDS: [{ name: "Example" }], fetchAllFeeds: vi.fn() }));
import { fetchAllFeeds } from "../../skills/hn/lib/feeds.js";
import { computeAiStatus, runDigest } from "../../skills/hn/lib/digest.js";
import run from "../../skills/hn/index.js";
import type { SkillContext } from "../../skills/_sdk/index.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const articles: Article[] = [0, 1].map((index) => ({ title: `Article ${index}`, link: `https://example.com/${index}`, pubDate: new Date(Date.now() - (1 - index) * 3_600_000), description: "Source excerpt.", sourceName: "Example", sourceUrl: "https://example.com" }));

function aiWithFailure(stage?: "scoring" | "summary" | "highlights" | "all" | "partial") {
  return { complete: vi.fn(async (prompt: string) => {
    if (stage === "all") throw new Error("offline");
    if (prompt.includes("technical content curator")) {
      if (stage === "scoring") return '{"results":[]}';
      return JSON.stringify({ results: articles.slice(stage === "partial" ? 1 : 0).map((_, index) => ({ index, relevance: 6, quality: 6, timeliness: 6, category: "engineering", keywords: ["testing"] })) });
    }
    if (prompt.includes("technical content summarization")) {
      if (stage === "summary") return '{"results":[]}';
      return JSON.stringify({ results: articles.map((_, index) => ({ index, summary: "Source-based synopsis.", reason: "Useful." })) });
    }
    return stage === "highlights" ? " " : "Today's highlights.";
  }) };
}

describe("hn digest: computeAiStatus", () => {
  it("ok when no batches failed", () => {
    expect(computeAiStatus(0, 5)).toBe("ok");
  });

  it("ok when there were no batches at all", () => {
    expect(computeAiStatus(0, 0)).toBe("ok");
  });

  it("partial when some but not all batches failed", () => {
    expect(computeAiStatus(2, 5)).toBe("partial");
    expect(computeAiStatus(4, 5)).toBe("partial");
  });

  it("failed when every batch failed", () => {
    expect(computeAiStatus(5, 5)).toBe("failed");
  });
});

describe("HN digest end-to-end AI health", () => {
  beforeEach(() => vi.mocked(fetchAllFeeds).mockResolvedValue(articles));

  it.each(["scoring", "summary", "highlights", "partial"] as const)("surfaces %s degradation", async (stage) => {
    const result = await runDigest({ ai: aiWithFailure(stage), log, lookbackHours: 48, maxItems: 2, date: "2026-09-26" });
    expect(result.stats.aiStatus).toBe("partial");
    expect(result.stats.warnings.length).toBeGreaterThan(0);
    expect(result.markdown).toContain("Degraded run");
  });

  it("keeps source excerpts and orders fallback items by date when all AI fails", async () => {
    const result = await runDigest({ ai: aiWithFailure("all"), log, lookbackHours: 48, maxItems: 2, date: "2026-09-26" });
    expect(result.stats.aiStatus).toBe("failed");
    expect(result.topArticles[0].link).toBe(articles[1].link);
    expect(result.markdown).toContain("AI ranking unavailable");
    expect(result.markdown).toContain("Source excerpt (AI summary unavailable)");
    expect(result.markdown).not.toContain("⭐ 15/30");
  });

  it("keeps an undated feed item and labels its unknown date", async () => {
    vi.mocked(fetchAllFeeds).mockResolvedValueOnce([{ ...articles[0], pubDate: null }]);
    const result = await runDigest({ ai: aiWithFailure("all"), log, lookbackHours: 48, maxItems: 2, date: "2026-09-26" });
    expect(result.stats.selectedCount).toBe(1);
    expect(result.markdown).toContain("Publication date unknown");
  });

  it("returns an empty digest without AI when no entries remain in the time window", async () => {
    vi.mocked(fetchAllFeeds).mockResolvedValueOnce([{ ...articles[0], pubDate: new Date("2000-01-01") }]);
    const ai = aiWithFailure();
    const result = await runDigest({ ai, log, lookbackHours: 48, maxItems: 2, date: "2026-09-26" });
    expect(result.stats.selectedCount).toBe(0);
    expect(ai.complete).not.toHaveBeenCalled();
  });

  it.each(["all", "summary"] as const)("persists degraded report/raw output but does not mark entries processed (%s)", async (stage) => {
    const ctx = {
      config: { id: "hn", title: "Tech Blogs", schedule: { lookbackHours: 48 }, digest: { maxItems: 2 } },
      ai: aiWithFailure(stage), log, date: "2026-09-26", dryRun: false,
      writer: { writeRaw: vi.fn(async () => "raw.json"), writeReport: vi.fn(async () => "report.md") },
      store: { filterUnprocessed: vi.fn(async (items) => ({ fresh: items, skipped: [] })), markProcessed: vi.fn() },
    } as unknown as SkillContext;
    const result = await run(ctx);
    expect(["partial", "failed"]).toContain(result.status);
    expect(ctx.writer.writeRaw).toHaveBeenCalled();
    expect(ctx.writer.writeReport).toHaveBeenCalled();
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { SkillContext } from "../_sdk/index.js";
import type { RawNote } from "./lib/types.js";

vi.mock("./lib/notecom.js", async (original) => ({
  ...await original<typeof import("./lib/notecom.js")>(),
  fetchTrendingNotes: vi.fn(),
  fetchNoteBodyHtml: vi.fn(async () => "<p>記事の原文です。</p>"),
}));
import run from "./index.js";
import { fetchTrendingNotes } from "./lib/notecom.js";

const note = (key: string): RawNote => ({
  key, title: `Article ${key}`, authorName: "Writer", authorUrlname: "writer", likeCount: 1,
  publishAt: new Date().toISOString(), price: 0, canReadAll: true,
  url: `https://note.com/writer/n/${key}`, hashtags: ["文化"],
});

function context(): SkillContext {
  return {
    config: JSON.parse(readFileSync(new URL("./skill.json", import.meta.url), "utf8")),
    ai: { complete: vi.fn() },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    date: "2026-09-26", timezone: "Asia/Tokyo", dryRun: false,
    paths: { outputDir: "", rawDir: "", generatedDir: "" },
    writer: { writeReport: vi.fn(async () => "report.md"), writeRaw: vi.fn(async () => "raw.json") },
    store: { filterUnprocessed: async (items) => ({ fresh: items, skipped: [] }), markProcessed: vi.fn() },
  };
}

describe("note report AI health", () => {
  it("preserves fallback output and leaves failed items retryable", async () => {
    vi.mocked(fetchTrendingNotes).mockResolvedValueOnce([note("failed")]);
    const ctx = context();
    vi.mocked(ctx.ai.complete).mockRejectedValue(new Error("Provider unavailable"));
    const result = await run(ctx);
    expect(result.status).toBe("failed");
    expect(result.warnings?.length).toBeGreaterThan(0);
    expect(ctx.writer.writeReport).toHaveBeenCalled();
    expect(ctx.writer.writeRaw).toHaveBeenCalled();
    expect(ctx.store.markProcessed).toHaveBeenCalledWith([]);
  });

  it("reports partial output and marks only fully enriched articles", async () => {
    vi.mocked(fetchTrendingNotes).mockResolvedValueOnce([note("complete"), note("partial")]);
    const ctx = context();
    vi.mocked(ctx.ai.complete)
      .mockResolvedValueOnce("完整摘要").mockResolvedValueOnce("日本語の書き換え")
      .mockResolvedValueOnce("部分摘要").mockResolvedValueOnce("");
    const result = await run(ctx);
    expect(result.status).toBe("partial");
    const marked = vi.mocked(ctx.store.markProcessed).mock.calls[0][0];
    expect(marked.map((item) => item.id)).toEqual(["complete"]);
  });
});

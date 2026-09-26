import { describe, expect, it, vi } from "vitest";
import type { SkillContext } from "../_sdk/index.js";

vi.mock("./lib/readwise-api.js", () => ({
  dedupe: vi.fn((items) => items),
  fetchHighlights: vi.fn(),
  fetchReaderDocuments: vi.fn(),
}));

vi.mock("./lib/analyze.js", () => ({
  analyzeItems: vi.fn(async (_ctx, items) => ({ items, total: 0, completed: 0 })),
}));

import run from "./index.js";
import { fetchHighlights, fetchReaderDocuments } from "./lib/readwise-api.js";
import { analyzeItems } from "./lib/analyze.js";

const mockFetchHighlights = vi.mocked(fetchHighlights);
const mockFetchReaderDocuments = vi.mocked(fetchReaderDocuments);

function makeContext(overrides: Partial<SkillContext> = {}): SkillContext {
  return {
    config: {
      id: "readwise",
      title: "Readwise",
      enabled: true,
      ai: { mode: "auto", outputLanguage: "zh-CN" },
    },
    ai: { complete: vi.fn() },
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    dryRun: false,
    date: "2026-06-02",
    timezone: "Asia/Tokyo",
    paths: {
      outputDir: "docs/readwise",
      rawDir: "generated/raw/readwise",
      generatedDir: "generated",
    },
    writer: {
      writeReport: vi.fn(),
      writeRaw: vi.fn(),
    },
    store: {
      filterUnprocessed: vi.fn(async () => ({ fresh: [], skipped: [] })),
      markProcessed: vi.fn(),
    },
    ...overrides,
  } as SkillContext;
}

describe("readwise skill run", () => {
  it("returns without AI, writes, or processed-state updates when there are no fresh items", async () => {
    mockFetchHighlights.mockResolvedValueOnce([]);
    mockFetchReaderDocuments.mockResolvedValueOnce([
      {
        id: "r-old",
        title: "Already processed",
        source: "reader-document",
        text: "Substantive but already processed content.",
        tags: [],
      },
    ]);
    const ctx = makeContext({
      store: {
        filterUnprocessed: async <T,>(_items: T[]) => ({
          fresh: [] as T[],
          skipped: [
            {
              id: "r-old",
              title: "Already processed",
              source: "reader-document" as const,
              text: "Substantive but already processed content.",
              tags: [],
            },
          ] as T[],
        }),
        markProcessed: vi.fn(),
      },
    });

    const result = await run(ctx);

    expect(result).toEqual({ status: "empty", itemsProcessed: 0, itemsSkipped: 1 });
    expect(ctx.ai.complete).not.toHaveBeenCalled();
    expect(ctx.writer.writeRaw).not.toHaveBeenCalled();
    expect(ctx.writer.writeReport).not.toHaveBeenCalled();
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });

  it.each(["", "   "])("marks empty AI summary as failed and keeps fetched entries retryable (%j)", async (completion) => {
    const item = { id: "new", title: "AI architecture research workflow", url: "https://example.com/new", source: "reader-document" as const, text: "AI architecture research implementation workflow and practice. ".repeat(20), tags: [] };
    mockFetchHighlights.mockResolvedValueOnce([]);
    mockFetchReaderDocuments.mockResolvedValueOnce([item]);
    const ctx = makeContext();
    ctx.store.filterUnprocessed = async <T,>(items: T[]) => ({ fresh: items, skipped: [] });
    ctx.ai.complete = vi.fn().mockResolvedValue(completion);

    const result = await run(ctx);

    expect(result.status).toBe("failed");
    expect(ctx.writer.writeRaw).toHaveBeenCalledWith(expect.objectContaining({ aiStatus: "failed" }));
    expect(ctx.writer.writeReport).toHaveBeenCalledWith(expect.stringContaining("AI 总结暂不可用"));
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });

  it("reports partial article analysis even when the daily summary succeeds", async () => {
    const item = { id: "new", title: "AI architecture research workflow", url: "https://example.com/new", source: "reader-document" as const, text: "AI architecture research implementation workflow and practice. ".repeat(20), tags: [] };
    mockFetchHighlights.mockResolvedValueOnce([]);
    mockFetchReaderDocuments.mockResolvedValueOnce([item]);
    vi.mocked(analyzeItems).mockImplementationOnce(async (_ctx, items) => ({ items, total: 1, completed: 0 }));
    const ctx = makeContext();
    ctx.store.filterUnprocessed = async <T,>(items: T[]) => ({ fresh: items, skipped: [] });
    ctx.ai.complete = vi.fn().mockResolvedValue("Completed daily summary.");

    const result = await run(ctx);

    expect(result.status).toBe("partial");
    expect(result.warnings).toContain("Article analysis completed for 0/1 requested items.");
    expect(ctx.store.markProcessed).not.toHaveBeenCalled();
  });

  it("marks items processed only after complete AI work and persisted output", async () => {
    const item = { id: "new", title: "AI architecture research workflow", url: "https://example.com/new", source: "reader-document" as const, text: "AI architecture research implementation workflow and practice. ".repeat(20), tags: [] };
    mockFetchHighlights.mockResolvedValueOnce([]);
    mockFetchReaderDocuments.mockResolvedValueOnce([item]);
    const ctx = makeContext();
    ctx.store.filterUnprocessed = async <T,>(items: T[]) => ({ fresh: items, skipped: [] });
    ctx.ai.complete = vi.fn().mockResolvedValue("Completed daily summary.");

    expect((await run(ctx)).status).toBe("ok");
    expect(ctx.store.markProcessed).toHaveBeenCalledWith([item]);
  });
});

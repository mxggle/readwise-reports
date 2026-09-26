import { describe, expect, it, vi } from "vitest";
import { generateHighlights, scoreArticlesWithAI, summarizeArticles } from "../../skills/hn/lib/scoring.js";
import type { Article } from "../../skills/hn/lib/types.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const articles: Article[] = [0, 1].map((index) => ({ title: `Article ${index}`, link: `https://example.com/${index}`, pubDate: new Date(), description: "Source excerpt.", sourceName: "Example", sourceUrl: "https://example.com" }));
const score = (index: number) => ({ index, relevance: 7, quality: 8, timeliness: 6, category: "engineering", keywords: ["testing"] });

describe("HN validated AI coverage", () => {
  it.each([
    { results: [] },
    {},
    { results: [{ ...score(0), relevance: "9" }, { ...score(1), quality: 11 }] },
    { results: [{ ...score(0), timeliness: null }, { ...score(1), relevance: 0.5 }] },
    { results: [{ ...score(0), category: "unknown" }, { ...score(1), keywords: [5] }] },
    { results: [score(4), score(-1)] },
    { results: [score(0), score(0), score(1), score(1)] },
  ])("never calls malformed, empty or foreign scores healthy: %j", async (response) => {
    const outcome = await scoreArticlesWithAI(articles, { complete: async () => JSON.stringify(response) }, log);
    expect(outcome.completedItems).toBe(0);
    expect(outcome.totalItems).toBe(2);
    expect(outcome.failedBatches).toBe(1);
    expect(outcome.scores.size).toBe(0);
  });

  it("retains valid partial coverage without filling missing entries with healthy defaults", async () => {
    const outcome = await scoreArticlesWithAI(articles, { complete: async () => JSON.stringify({ results: [score(1)] }) }, log);
    expect(outcome.completedItems).toBe(1);
    expect(outcome.scores.has(0)).toBe(false);
    expect(outcome.failedBatches).toBe(1);
  });

  it("accepts exact unique valid score coverage", async () => {
    const outcome = await scoreArticlesWithAI(articles, { complete: async () => JSON.stringify({ results: articles.map((_, index) => score(index)) }) }, log);
    expect(outcome.completedItems).toBe(2);
    expect(outcome.failedBatches).toBe(0);
  });

  it("counts only nonempty unique in-range summaries as completed", async () => {
    const outcome = await summarizeArticles(articles.map((article, index) => ({ ...article, index })), { complete: async () => JSON.stringify({ results: [
      { index: 0, summary: "Valid", reason: "Useful" },
      { index: 1, summary: " ", reason: "Useful" },
      { index: 9, summary: "Foreign", reason: "Foreign" },
    ] }) }, log);
    expect(outcome.completedItems).toBe(1);
    expect([...outcome.summaries.keys()]).toEqual([0]);
  });

  it("marks whitespace highlights unsuccessful", async () => {
    expect(await generateHighlights([], { complete: async () => "  " }, log)).toEqual({ text: "", completed: false });
  });
});

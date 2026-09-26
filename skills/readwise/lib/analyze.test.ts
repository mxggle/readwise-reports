import { describe, expect, it, vi } from "vitest";
import { analyzeItems } from "./analyze.js";
import type { ClassifiedItem } from "./types.js";
import type { SkillContext } from "../../_sdk/index.js";

const items: ClassifiedItem[] = [0, 1].map((index) => ({ id: String(index), title: `Article ${index}`, text: "Article excerpt", tags: [], source: "reader-document", action: "READ", topic: "Other", score: 80, reason: "Useful" }));
const valid = (idx: number) => ({ idx, synopsis: "Synopsis", keyPoints: ["Point"], novelAngles: [], verdict: "Verdict" });

describe("Readwise article analysis coverage", () => {
  it.each([
    { entries: [] },
    { entries: [valid(0), valid(0), valid(9)] },
    { entries: [{ ...valid(0), keyPoints: [5] }, { ...valid(1), synopsis: " " }] },
  ])("does not mark malformed or ambiguous entries enriched (%j)", async ({ entries }) => {
    const ctx = { ai: { complete: async () => JSON.stringify(entries) }, log: { warn: vi.fn() } } as unknown as SkillContext;
    const outcome = await analyzeItems(ctx, items, "zh-CN");
    expect(outcome.completed).toBe(0);
    expect(outcome.total).toBe(2);
    expect(outcome.items.every((item) => !item.aiAnalysis)).toBe(true);
  });

  it("tracks valid partial enrichment", async () => {
    const ctx = { ai: { complete: async () => JSON.stringify([valid(1)]) }, log: { warn: vi.fn() } } as unknown as SkillContext;
    const outcome = await analyzeItems(ctx, items, "zh-CN");
    expect(outcome.completed).toBe(1);
    expect(outcome.items[0].aiAnalysis).toBeUndefined();
    expect(outcome.items[1].aiAnalysis?.synopsis).toBe("Synopsis");
  });
});

import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { SkillContext } from "../../_sdk/index.js";
import type { ArticleAnalysis, ClassifiedItem } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type RawEntry = {
  idx: number;
  synopsis: string;
  keyPoints: string[];
  novelAngles: string[];
  verdict: string;
};

export interface AnalysisOutcome {
  items: ClassifiedItem[];
  total: number;
  completed: number;
}

export async function analyzeItems(
  ctx: SkillContext,
  items: ClassifiedItem[],
  lang: string,
): Promise<AnalysisOutcome> {
  const toAnalyze = items
    .filter((i) => i.action === "READ" || i.action === "SKIM")
    .slice(0, 8);
  if (toAnalyze.length === 0) return { items, total: 0, completed: 0 };

  try {
    const template = await readFile(
      path.join(__dirname, "..", "prompts", `article-analysis.${lang}.md`),
      "utf8",
    );
    const articlesText = toAnalyze
      .map((item, idx) => {
        const content = (item.summary || item.text).slice(0, 1200);
        return `[${idx}] 标题: ${item.title}\n作者: ${item.author || "Unknown"}\n内容:\n${content}`;
      })
      .join("\n\n---\n\n");

    const prompt = template.replace("{{articles}}", articlesText);
    const raw = await ctx.ai.complete(prompt, { temperature: 0.2, maxTokens: 4000 });
    const entries = parseEntries(raw, toAnalyze.length);

    if (entries.length === 0) {
      ctx.log.warn(`Per-article analysis: AI returned no parseable entries (${raw.length} chars) — skipping enrichment.`);
    } else if (entries.length < toAnalyze.length) {
      ctx.log.warn(`Per-article analysis: only ${entries.length}/${toAnalyze.length} articles enriched.`);
    }

    const analysisMap = new Map<number, ArticleAnalysis>(
      entries.map((e) => [e.idx, { synopsis: e.synopsis, keyPoints: e.keyPoints, novelAngles: e.novelAngles, verdict: e.verdict }]),
    );

    const enriched = new Map<string, ArticleAnalysis>(
      toAnalyze.map((item, idx) => [item.id, analysisMap.get(idx)!]).filter(([, v]) => v != null) as [string, ArticleAnalysis][],
    );

    const enrichedItems = items.map((item) => {
      const analysis = enriched.get(item.id);
      return analysis ? { ...item, aiAnalysis: analysis } : item;
    });
    return { items: enrichedItems, total: toAnalyze.length, completed: entries.length };
  } catch (err) {
    ctx.log.warn(`Per-article analysis failed: ${err instanceof Error ? err.message : String(err)}`);
    return { items, total: toAnalyze.length, completed: 0 };
  }
}

function parseEntries(raw: string, expected: number): RawEntry[] {
  const cleaned = raw.replace(/^```(?:json)?\s*/m, "").replace(/\s*```\s*$/m, "").trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return [];
    const entries = parsed.filter(isRawEntry).filter((entry) => entry.idx >= 0 && entry.idx < expected);
    // A duplicate index is ambiguous; neither result should count as successful coverage.
    const counts = new Map<number, number>();
    for (const entry of entries) counts.set(entry.idx, (counts.get(entry.idx) ?? 0) + 1);
    return entries.filter((entry) => counts.get(entry.idx) === 1);
  } catch {
    return [];
  }
}

function isRawEntry(v: unknown): v is RawEntry {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    Number.isInteger(r.idx) &&
    typeof r.synopsis === "string" && r.synopsis.trim().length > 0 &&
    Array.isArray(r.keyPoints) && r.keyPoints.length > 0 && r.keyPoints.every((p) => typeof p === "string" && p.trim().length > 0) &&
    Array.isArray(r.novelAngles) && r.novelAngles.every((p) => typeof p === "string" && p.trim().length > 0) &&
    typeof r.verdict === "string" && r.verdict.trim().length > 0
  );
}

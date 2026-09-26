import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SkillContext, SkillResult } from "../_sdk/index.js";
import { isoHoursAgo } from "../_sdk/index.js";
import type { ClassifiedItem, ReportData } from "./lib/types.js";
import { classify, keywords } from "./lib/classify.js";
import { analyzeItems } from "./lib/analyze.js";
import { renderDaily } from "./lib/markdown.js";
import { dedupe, fetchHighlights, fetchReaderDocuments } from "./lib/readwise-api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default async function run(ctx: SkillContext): Promise<SkillResult> {
  const { config, date, log, writer, store, timezone } = ctx;
  const lookbackHours = config.schedule?.lookbackHours ?? 24;
  const lang = config.ai?.outputLanguage ?? "zh-CN";

  const now = new Date();
  const windowStart = isoHoursAgo(lookbackHours, now);
  const windowEnd = now.toISOString();

  log.info(`Generating ${config.title} report for ${date}`);
  log.info(`Window: ${windowStart} -> ${windowEnd}`);

  const [highlights, readerDocs] = await Promise.all([
    fetchHighlights(windowStart, log),
    fetchReaderDocuments(windowStart, log),
  ]);
  const deduped = dedupe([...highlights, ...readerDocs]);
  const { fresh, skipped } = await store.filterUnprocessed(deduped);
  if (fresh.length === 0) {
    log.info(`Fetched ${deduped.length} unique items; no new reportable content after dedup.`);
    return { status: "empty", itemsProcessed: 0, itemsSkipped: skipped.length };
  }

  const classified = classify(fresh);
  log.info(`Fetched ${deduped.length} unique items; ${fresh.length} new, ${skipped.length} already processed.`);

  // Independent AI round-trips: analyzeItems enriches items with per-article
  // analysis, summarize writes the day's conclusion. summarize reads only base
  // classified fields (topic/action/title/summary/text), not aiAnalysis, so it
  // runs against `classified` in parallel with analysis instead of waiting on it.
  const [analysis, summary] = await Promise.all([
    analyzeItems(ctx, classified, lang),
    summarize(ctx, classified, lang, log),
  ]);
  const items = analysis.items;
  const completed = analysis.completed + Number(summary.completed);
  const expected = analysis.total + Number(summary.attempted);
  const aiStatus = completed === expected ? "ok" : completed === 0 ? "failed" : "partial";
  const warnings: string[] = [];
  if (analysis.completed < analysis.total) warnings.push(`Article analysis completed for ${analysis.completed}/${analysis.total} requested items.`);
  if (summary.attempted && !summary.completed) warnings.push("Daily AI summary unavailable; showing a source-based fallback.");

  const data: ReportData = {
    date,
    generatedAt: now.toISOString(),
    timezone,
    windowStart,
    windowEnd,
    items,
    keywords: keywords(items),
    aiSummary: summary.text,
    aiStatus,
    aiWarnings: warnings,
  };

  await writer.writeRaw(data);
  const outputPath = await writer.writeReport(renderDaily(data));
  log.info(`Wrote ${outputPath}`);

  if (aiStatus === "ok") await store.markProcessed(fresh);
  if (aiStatus !== "ok") {
    log.warn("AI processing incomplete; items remain eligible for retry within the source lookback window.");
  } else if (ctx.dryRun) {
    log.info("Dry run: dedup state was not updated.");
  } else {
    log.info(`Recorded ${fresh.length} processed items.`);
  }

  const notifications = buildNotifications(ctx, items, data.keywords, aiStatus);

  return {
    status: aiStatus,
    warnings,
    itemsProcessed: fresh.length,
    itemsSkipped: skipped.length,
    outputPath,
    notifications,
  };
}

function buildNotifications(ctx: SkillContext, items: ClassifiedItem[], keywordsList: string[], status: "ok" | "partial" | "failed") {
  const channels = ctx.config.notification?.channels ?? [];
  if (channels.length === 0) return undefined;

  const top = items.filter((i) => i.action === "READ").slice(0, 3);
  const body = [
    ...(status === "ok" ? [] : [`⚠️ AI ${status}: report contains fallback content and needs retry.`]),
    `${items.length} 条内容，${top.length} 条优先读。`,
    top[0] ? `Top 1：${top[0].title}` : "今天没有明显 S 级内容。",
    `关键词：${keywordsList.slice(0, 5).join(" / ") || "暂无"}`,
  ].join("\n");
  const url = ctx.publicSiteUrl ? `${ctx.publicSiteUrl}/${ctx.config.id}/${ctx.date}/` : undefined;
  const title = `${ctx.config.title} Daily｜${ctx.date}${status === "ok" ? "" : " ⚠️"}`;
  return channels.map((channel) => ({ channel, title, body, url }));
}

async function summarize(ctx: SkillContext, items: ClassifiedItem[], lang: string, log: SkillContext["log"]): Promise<{ text: string; attempted: boolean; completed: boolean }> {
  const top = items.filter((i) => i.action !== "IGNORE").slice(0, 8);
  if (top.length === 0) return { text: "本次内容已完整列出，暂无优先阅读推荐。", attempted: false, completed: false };

  try {
    const template = await readFile(path.join(__dirname, "prompts", `summary.${lang}.md`), "utf8");
    const itemsText = top.map((i, idx) => `${idx + 1}. [${i.topic}][${i.action}] ${i.title}\n${i.summary || i.text.slice(0, 500)}`).join("\n\n");
    const prompt = template.replace("{{items}}", itemsText);
    const text = await ctx.ai.complete(prompt, { temperature: 0.3 });
    if (!text.trim()) throw new Error("AI returned an empty summary");
    return { text: text.trim(), attempted: true, completed: true };
  } catch (err) {
    log.warn(`AI summary failed, using fallback: ${err instanceof Error ? err.message : String(err)}`);
    return { text: fallback(top), attempted: true, completed: false };
  }
}

function fallback(items: ClassifiedItem[]): string {
  const topics = [...new Set(items.map((i) => i.topic))].join("、") || "阅读";
  return `AI 总结暂不可用。以下为本地规则分类和来源摘录，涉及 ${topics}。请根据原文判断阅读价值；本次内容已完整保留在报告中。`;
}

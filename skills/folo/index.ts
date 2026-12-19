import type { SkillContext, SkillResult } from "../_sdk/index.js";
import { fetchArticles } from "./lib/client.js";
import { recentUnique, renderReadingList, reportWindow } from "./lib/reading.js";

export default async function run(ctx: SkillContext): Promise<SkillResult> {
  const window = reportWindow(ctx.date, ctx.timezone, ctx.config.schedule.lookbackHours);
  const items = recentUnique(await fetchArticles(ctx.log), window);
  if (!items.length) return { itemsProcessed: 0, itemsSkipped: 0 };
  const { fresh, skipped } = await ctx.store.filterUnprocessed(items);
  const selected = fresh.slice(0, Math.floor(ctx.config.digest.maxItems));
  if (!selected.length) return { itemsProcessed: 0, itemsSkipped: skipped.length };
  if (selected.length < fresh.length) ctx.log.info(`${fresh.length - selected.length} additional articles exceed maxItems and remain unprocessed.`);

  const markdown = renderReadingList(ctx.config.title, ctx.date, selected,
    "订阅清单参考 Folo 来源目录，文章直接来自各原站的 RSS／Atom。保留原始标题与原文链接。",
  );
  if (ctx.dryRun) {
    ctx.log.info(`Dry run: ${selected.length} original links; no AI calls or writes.`);
    return { itemsProcessed: selected.length, itemsSkipped: skipped.length };
  }
  await ctx.writer.writeRaw({ date: ctx.date, generatedAt: new Date().toISOString(), mode: "direct-rss", items: selected });
  const outputPath = await ctx.writer.writeReport(markdown);
  await ctx.store.markProcessed(selected);
  return { itemsProcessed: selected.length, itemsSkipped: skipped.length, outputPath };
}

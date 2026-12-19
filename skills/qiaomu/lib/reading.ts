import type { DedupItem } from "../../_sdk/index.js";

export interface ReadingItem extends DedupItem {
  url: string;
  feedTitle: string;
  createdAt: string;
}

export function httpUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

// End at now for today's report, or local midnight following a historical date.
// Resolve the timezone offset at the boundary (including DST), rather than
// assuming that a local day is always 24 hours long.
export function reportWindow(date: string, timezone: string, hours: number, now = Date.now()) {
  const midnightUtc = Date.parse(`${date}T00:00:00.000Z`) + 86_400_000;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  let boundary = midnightUtc;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(boundary).map((p) => [p.type, p.value]));
    const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    boundary += midnightUtc - localAsUtc;
  }
  const end = Math.min(now, boundary - 1);
  return { start: end - hours * 3_600_000, end };
}

export function recentUnique(items: ReadingItem[], window: { start: number; end: number }): ReadingItem[] {
  const ids = new Set<string>();
  const urls = new Set<string>();
  return items
    .filter((item) => {
      const time = Date.parse(item.createdAt);
      return time >= window.start && time <= window.end;
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id))
    .filter((item) => {
      const url = new URL(item.url);
      url.hash = "";
      if (ids.has(item.id) || urls.has(url.href)) return false;
      ids.add(item.id);
      urls.add(url.href);
      return true;
    });
}

function text(value: string): string {
  return value.replace(/\s+/g, " ").trim()
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_{}\[\]()#+.!|~-]/g, "\\$&");
}

export function renderReadingList(title: string, date: string, items: ReadingItem[], note: string): string {
  return [
    "---",
    `title: ${JSON.stringify(`${title} · ${date}`)}`,
    `summary: ${JSON.stringify(`${items.length} 篇原文，按发布时间排列。`)}`,
    "---", "",
    `# ${text(title)} · ${date}`, "",
    `${items.length} 篇原文，按发布时间从新到旧排列。点击标题阅读原文。`, "",
    note, "",
    ...items.flatMap((item) => [
      `## [${text(item.title)}](<${item.url.replace(/[()<>"\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}>)`, "",
      [text(item.feedTitle), item.author ? text(item.author) : "", text(item.createdAt.replace("T", " ").replace(/\.\d{3}Z$/, " UTC"))]
        .filter(Boolean).join(" · "), "",
    ]),
  ].join("\n");
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAllFeeds, parseRSSItems } from "../../skills/hn/lib/feeds.js";

describe("parseRSSItems", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("parses RSS 2.0 items, stripping HTML from title/description", () => {
    const xml = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <item>
    <title><![CDATA[Hello <b>World</b>]]></title>
    <link>https://example.com/a</link>
    <pubDate>Tue, 27 May 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[<p>Some &amp; body</p>]]></description>
  </item>
</channel></rss>`;
    const items = parseRSSItems(xml);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Hello World");
    expect(items[0].link).toBe("https://example.com/a");
    expect(items[0].description).toBe("Some & body");
  });

  it("parses Atom entries and prefers the alternate link", () => {
    const xml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Atom Post</title>
    <link rel="alternate" href="https://example.com/atom"/>
    <published>2026-05-27T10:00:00Z</published>
    <summary>An atom summary</summary>
  </entry>
</feed>`;
    const items = parseRSSItems(xml);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Atom Post");
    expect(items[0].link).toBe("https://example.com/atom");
    expect(items[0].description).toBe("An atom summary");
  });

  it("falls back to guid when an item has no link", () => {
    const xml = `<rss><channel><item>
      <title>No Link</title>
      <guid>https://example.com/guid</guid>
    </item></channel></rss>`;
    const items = parseRSSItems(xml);
    expect(items[0].link).toBe("https://example.com/guid");
  });

  it.each(["'", '"'])("prefers alternate over self regardless of attribute order (%s)", (quote) => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
      <title>Article</title>
      <link rel="self" href="https://example.com/api/entry" />
      <link href=${quote}https://example.com/article?a=1&amp;b=2${quote} type="text/html" rel=${quote}alternate${quote} />
    </entry></feed>`;
    expect(parseRSSItems(xml)[0].link).toBe("https://example.com/article?a=1&b=2");
  });

  it("does not mistake an Atom self link for an article URL", () => {
    const xml = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Article</title><link rel="self" href="https://example.com/api/entry" /></entry></feed>';
    expect(parseRSSItems(xml)[0].link).toBe("");
  });

  it("preserves missing and invalid feed dates as null instead of the epoch", async () => {
    const xml = '<rss><channel><item><title>Undated</title><link>https://example.com/a</link></item><item><title>Invalid date</title><link>https://example.com/b</link><pubDate>unknown</pubDate></item></channel></rss>';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(xml)));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const articles = await fetchAllFeeds([{ name: "Example", xmlUrl: "https://example.com/rss", htmlUrl: "https://example.com" }], logger);
    expect(articles).toHaveLength(2);
    expect(articles.map((article) => article.pubDate)).toEqual([null, null]);
  });
});

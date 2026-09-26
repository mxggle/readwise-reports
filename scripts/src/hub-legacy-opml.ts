import { RSS_FEEDS } from "../../skills/hn/lib/feeds.js";

const escapeAttribute = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll('"', "&quot;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");

// Export only: importing into the hub is an explicit, non-destructive user action.
process.stdout.write([
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<opml version="2.0">',
  '  <head><title>Existing curated technology blogs</title></head>',
  '  <body><outline text="Technology / AI">',
  ...RSS_FEEDS.map((feed) => `    <outline type="rss" text="${escapeAttribute(feed.name)}" title="${escapeAttribute(feed.name)}" xmlUrl="${escapeAttribute(feed.xmlUrl)}" htmlUrl="${escapeAttribute(feed.htmlUrl)}"/>`),
  '  </outline></body>',
  '</opml>',
  '',
].join("\n"));

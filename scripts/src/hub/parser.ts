import { XMLParser, XMLValidator } from "fast-xml-parser";
import { decodeHTML } from "entities";
import type { FeedEntry } from "./types.js";

type Node = Record<string, any>;
const array = (value: any): any[] => value == null ? [] : Array.isArray(value) ? value : [value];

function parseXml(xml: string): Node {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("XML document types and entities are not allowed");
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error("Invalid XML document");
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    htmlEntities: true,
    // Preserve inline XHTML order instead of merging #text around child elements.
    stopNodes: ["*.content", "*.summary", "*.description", "*.encoded"],
  }).parse(xml) as Node;
}

function feedContent(value: any): string {
  const raw = rawText(value);
  // CDATA already contains HTML; ordinary Atom type=html is XML-escaped HTML.
  const markup = raw.includes("<![CDATA[")
    ? raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    : decodeHTML(raw);
  return plainText(markup);
}

function rawText(value: any): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(rawText).join("\n");
  if (!value || typeof value !== "object") return "";
  return Object.entries(value).filter(([key]) => !key.startsWith("@")).map(([, part]) => rawText(part)).join("\n");
}

export function plainText(value: any): string {
  return decodeHTML(rawText(value)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:br\s*\/?|\/p|\/div|\/li|\/h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, ""))
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function identityUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ["fbclid", "gclid", "msclkid"].includes(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.href;
}

function articleUrl(value: string, base: string): string | null {
  if (!value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

function date(value: any): string | null {
  const raw = rawText(value).trim();
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

/** No age, score, length or item-count filtering: every identifiable feed item survives. */
export function parseFeed(xml: string, feedUrl: string): FeedEntry[] {
  const doc = parseXml(xml);
  const isAtom = Object.hasOwn(doc, "feed");
  const isRss = doc.rss != null && Object.hasOwn(doc.rss, "channel") || Object.hasOwn(doc, "RDF");
  const atom = doc.feed || {};
  const rss = doc.rss?.channel || doc.RDF || {};
  if (!isAtom && !isRss) throw new Error("Document is not an RSS or Atom feed");
  const nodes = array(isAtom ? atom.entry : rss.item);
  return nodes.flatMap((item: Node): FeedEntry[] => {
    if (!item || typeof item !== "object") return [];
    const links = array(item.link);
    const atomLink = links.find((link) => typeof link === "object" && (!link["@rel"] || link["@rel"] === "alternate") && (!link["@type"] || /html/i.test(link["@type"])));
    const rawLink = isAtom ? atomLink?.["@href"] : rawText(item.link);
    const guid = rawText(isAtom ? item.id : item.guid).trim();
    const url = articleUrl(rawLink || "", feedUrl) ?? (/^https?:\/\//i.test(guid) ? articleUrl(guid, feedUrl) : null);
    if (!guid && !url) return [];
    const full = isAtom ? item.content : item.encoded;
    const excerpt = isAtom ? item.summary : item.description;
    const fullText = feedContent(full);
    const excerptText = feedContent(excerpt);
    const useFull = full != null && (fullText.length > 0 || excerptText.length === 0);
    return [{
      externalId: guid || identityUrl(url!),
      title: plainText(item.title) || "Untitled",
      url: url ?? feedUrl,
      author: plainText(item.author?.name ?? item.author ?? item.creator ?? atom?.author?.name) || null,
      publishedAt: date(item.published ?? item.pubDate ?? item.date ?? item.updated),
      contentText: useFull ? fullText : excerptText,
      contentKind: useFull ? "feed-content" : "excerpt",
    }];
  });
}

export interface OpmlSource { url: string; title: string; category: string }
export function parseOpml(xml: string): OpmlSource[] {
  const doc = parseXml(xml);
  if (!doc.opml || !Object.hasOwn(doc.opml, "body")) throw new Error("Document is not an OPML subscription list");
  const sources: OpmlSource[] = [];
  function visit(nodes: any, category: string, depth: number): void {
    if (depth > 40) throw new Error("OPML nesting is too deep");
    for (const node of array(nodes)) {
      if (!node || typeof node !== "object") continue;
      const label = plainText(node["@title"] ?? node["@text"]);
      if (node["@xmlUrl"] || node["@xmlurl"]) {
        sources.push({ url: String(node["@xmlUrl"] ?? node["@xmlurl"]), title: label, category: category || "Uncategorized" });
      }
      visit(node.outline, node["@xmlUrl"] ? category : label || category, depth + 1);
    }
  }
  visit(doc.opml.body.outline, "", 0);
  return sources;
}

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { FeedFetcher } from "./types.js";

export const MAX_FEED_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) !== 6) return false;
  const normalized = address.toLowerCase();
  // Global unicast only; exclude transition and documentation ranges as well.
  const first = parseInt(normalized.split(":")[0], 16);
  return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 &&
    !/^2001:(?:0*:|0*db8:|0*2:|0*10:|0*20:)/.test(normalized);
}

/** Syntactic validation is also used on import; DNS validation happens at every request. */
export function publicFeedUrl(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("Feed URL must be an absolute public HTTP(S) URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Feed URL must use HTTP(S) without credentials");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
    hostname.endsWith(".internal") || !hostname.includes(".") && !isIP(hostname) || (isIP(hostname) && !isPublicAddress(hostname))) {
    throw new Error("Private or local network feed URLs are not allowed");
  }
  url.hash = "";
  return url.href;
}

/** Resolve once, validate every answer, then pin the socket to one validated address. */
async function requestPublic(urlText: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  const url = new URL(publicFeedUrl(urlText));
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const answers = await (async () => {
    try {
      return isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
        lookup(hostname, { all: true }),
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error("Feed request timed out"));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally { if (onAbort) signal.removeEventListener("abort", onAbort); }
  })();
  signal.throwIfAborted();
  if (!answers.length || answers.some(({ address }) => !isPublicAddress(address))) throw new Error("Feed hostname resolves to a private or reserved address");
  const selected = answers[0];
  return new Promise<Response>((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(url, {
      headers: { "user-agent": "ReadingHub/0.1 (+local personal RSS reader)", "accept-encoding": "identity", ...headers },
      signal,
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [selected]);
        else callback(null, selected.address, selected.family);
      },
    }, (res) => {
      try {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) value.forEach((part) => responseHeaders.append(key, part));
          else if (value != null) responseHeaders.set(key, value);
        }
        const status = res.statusCode ?? 502;
        if (status < 200 || status > 599) {
          res.destroy(); req.destroy(); reject(new Error("Feed returned an invalid HTTP status")); return;
        }
        if ([204, 205, 304].includes(status) || (status >= 300 && status < 400)) {
          // Do not drain an unbounded redirect/error body after the next request finishes.
          res.destroy(); req.destroy();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }
        if (Number(res.headers["content-length"]) > MAX_FEED_BYTES) {
          res.destroy(); req.destroy(); reject(new Error("Feed exceeds the 5 MB size limit")); return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_FEED_BYTES) {
          res.destroy(); req.destroy(); reject(new Error("Feed exceeds the 5 MB size limit"));
          } else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try { resolve(new Response(Buffer.concat(chunks), { status, headers: responseHeaders })); }
          catch (error) { reject(error); }
        });
      } catch (error) { res.destroy(); req.destroy(); reject(error); }
    });
    req.on("error", reject);
    req.end();
  });
}

export const fetchPublicFeed: FeedFetcher = async (initialUrl, options) => {
  let url = publicFeedUrl(initialUrl);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await requestPublic(url, options.headers, options.signal);
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Feed redirect is missing its destination");
      url = publicFeedUrl(new URL(location, url).href);
      continue;
    }
    Object.defineProperty(response, "url", { value: url });
    return response;
  }
  throw new Error("Feed exceeded the redirect limit");
};

export async function readFeedBody(response: Response, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get("content-length")) > MAX_FEED_BYTES) throw new Error("Feed exceeds the 5 MB size limit");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_FEED_BYTES) throw new Error("Feed exceeds the 5 MB size limit");
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const encoding = response.headers.get("content-type")?.match(/charset=["']?([^\s;"']+)/i)?.[1]
      ?? bytes.subarray(0, 180).toString("ascii").match(/<\?xml[^>]*encoding=["']([^"']+)/i)?.[1] ?? "utf-8";
    try { return new TextDecoder(encoding).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
}

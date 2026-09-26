import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:http", () => ({ request: mocks.request }));
vi.mock("node:https", () => ({ request: mocks.request }));

import { fetchPublicFeed, MAX_FEED_BYTES } from "../src/hub/network.js";

type Fixture = { status?: number; headers?: Record<string, string>; body?: string };
let fixtures: Fixture[];
let responses: Readable[];
beforeEach(() => {
  responses = [];
  fixtures = [{ status: 200, body: "<rss><channel/></rss>" }];
  mocks.lookup.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
  mocks.request.mockReset().mockImplementation((_url, _options, onResponse) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => {
      const fixture = fixtures.shift()!;
      const stream = Readable.from(fixture.body ? [Buffer.from(fixture.body)] : []) as Readable & { statusCode: number; headers: Record<string, string> };
      stream.statusCode = fixture.status ?? 200;
      stream.headers = fixture.headers ?? {};
      responses.push(stream);
      onResponse(stream);
    });
    return req;
  });
});
const options = () => ({ headers: {}, signal: new AbortController().signal });

describe("feed public network transport", () => {
  it("pins the request lookup to the already validated DNS address", async () => {
    const response = await fetchPublicFeed("https://example.com/feed", options());
    expect(response.status).toBe(200);
    expect(response.url).toBe("https://example.com/feed");
    const lookup = mocks.request.mock.calls[0][1].lookup;
    const callback = vi.fn();
    lookup("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "8.8.8.8", family: 4 }]);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
  });

  it("rejects DNS answers containing any private address before opening a socket", async () => {
    mocks.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]);
    await expect(fetchPublicFeed("https://example.com/feed", options())).rejects.toThrow("private or reserved");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects a redirect to a metadata endpoint without requesting it", async () => {
    fixtures = [{ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }];
    await expect(fetchPublicFeed("https://example.com/feed", options())).rejects.toThrow("Private or local");
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(responses[0].destroyed).toBe(true);
  });

  it("revalidates every redirect and supplies the final URL for relative article links", async () => {
    fixtures = [{ status: 302, headers: { location: "/new/feed" } }, { status: 200, body: "<feed/>" }];
    const response = await fetchPublicFeed("https://example.com/old", options());
    expect(response.url).toBe("https://example.com/new/feed");
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
  });

  it("handles bodyless status codes without an uncaught Response constructor error", async () => {
    for (const status of [204, 205, 304]) {
      fixtures = [{ status }];
      expect((await fetchPublicFeed("https://example.com/feed", options())).status).toBe(status);
    }
  });

  it("rejects invalid HTTP status codes through the promise without crashing the server", async () => {
    fixtures = [{ status: 600, body: "invalid" }];
    await expect(fetchPublicFeed("https://example.com/feed", options())).rejects.toThrow("invalid HTTP status");
    expect(responses[0].destroyed).toBe(true);
  });

  it("bounds network response bytes even without content-length", async () => {
    fixtures = [{ body: "x".repeat(MAX_FEED_BYTES + 1) }];
    await expect(fetchPublicFeed("https://example.com/feed", options())).rejects.toThrow("size limit");
  });

  it("bounds DNS resolution using the same request abort signal", async () => {
    mocks.lookup.mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = fetchPublicFeed("https://example.com/feed", { headers: {}, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow("timed out");
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

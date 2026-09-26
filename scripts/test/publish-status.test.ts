import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("execa", () => ({ execa: vi.fn(async () => ({ exitCode: 0 })) }));
vi.mock("../src/kernel/env.js", () => ({ env: { timezone: "Asia/Tokyo" } }));
vi.mock("../src/kernel/registry.js", () => ({ loadRegistry: vi.fn() }));
vi.mock("../src/kernel/runtime.js", () => ({ invokeSkill: vi.fn() }));

import { execa } from "execa";
import { loadRegistry } from "../src/kernel/registry.js";
import { invokeSkill } from "../src/kernel/runtime.js";

describe("publisher structured skill health", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv("AI_MODE", "api");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit:${code}`); });
    vi.mocked(loadRegistry).mockResolvedValue([
      { manifest: { id: "one", enabled: true } },
      { manifest: { id: "two", enabled: true } },
    ] as Awaited<ReturnType<typeof loadRegistry>>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("aborts before publishing when every skill returns degraded output", async () => {
    vi.mocked(invokeSkill)
      .mockResolvedValueOnce({ status: "partial", warnings: ["Summary unavailable"], itemsProcessed: 3, itemsSkipped: 0 })
      .mockResolvedValueOnce({ status: "failed", itemsProcessed: 3, itemsSkipped: 0 });

    await expect(import("../src/publish-daily.js")).rejects.toThrow("exit:1");
    expect(execa).not.toHaveBeenCalled();
  });

  it("does not report mixed successful and degraded runs as a successful process", async () => {
    vi.mocked(invokeSkill)
      .mockResolvedValueOnce({ status: "ok", itemsProcessed: 3, itemsSkipped: 0 })
      .mockResolvedValueOnce({ status: "partial", itemsProcessed: 3, itemsSkipped: 0 });

    await expect(import("../src/publish-daily.js")).rejects.toThrow("exit:1");
    expect(execa).toHaveBeenCalledWith("pnpm", ["build:index"], { stdio: "inherit" });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("needs attention"));
  });
});

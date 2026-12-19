import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  info: vi.fn(),
  connect: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("ioredis", () => ({
  Redis: vi.fn(function Redis() {
    return {
      on: mocks.on,
      info: mocks.info,
      connect: mocks.connect,
    };
  }),
}));

vi.mock("./config", () => ({
  config: { REDIS_URL: "redis://localhost:6379" },
}));

vi.mock("./logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

import { startRedisEvictionMonitor } from "./redis";

describe("startRedisEvictionMonitor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs a warning when reading Redis eviction stats fails", async () => {
    vi.useFakeTimers();
    mocks.info.mockRejectedValueOnce(new Error("redis down"));

    const timer = startRedisEvictionMonitor(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    clearInterval(timer);

    expect(mocks.info).toHaveBeenCalledWith("stats");
    expect(mocks.loggerWarn).toHaveBeenCalledWith("Failed to read Redis eviction stats", {
      error: "redis down",
    });
  });
});

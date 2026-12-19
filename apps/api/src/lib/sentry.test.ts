import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("./config", () => ({
  config: {
    SENTRY_DSN: "https://key@example.ingest.sentry.io/1",
    NODE_ENV: "test",
  },
}));

vi.mock("./logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

vi.mock("@sentry/node", () => {
  throw new Error("Sentry package unavailable");
});

import { captureException } from "./sentry";

describe("sentry module loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs via the local logger when @sentry/node cannot be imported", async () => {
    await expect(captureException(new Error("boom"))).resolves.toBeUndefined();

    expect(mocks.loggerDebug).toHaveBeenCalledWith(
      "Failed to load @sentry/node module",
      expect.objectContaining({
        error: expect.stringContaining("Sentry package unavailable"),
      })
    );
  });
});

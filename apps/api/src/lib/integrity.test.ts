import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("./config", () => ({
  config: { SESSION_INTEGRITY_KEY: "test-integrity-key" },
}));

vi.mock("./logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

import { verifySessionHmac } from "./integrity";

describe("verifySessionHmac", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs a warning and returns false when timingSafeEqual throws", () => {
    const result = verifySessionHmac(
      "session-1",
      100,
      "2026-01-01T00:00:00.000Z",
      "abcd"
    );

    expect(result).toBe(false);
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      "Session HMAC comparison failed",
      expect.objectContaining({
        sessionId: "session-1",
        error: expect.any(String),
      })
    );
  });
});

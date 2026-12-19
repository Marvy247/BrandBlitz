import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("../lib/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

import { decodeCursor, decodeCursorSafe, encodeCursor } from "./pagination";

describe("cursor decoding logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs and throws when decodeCursor receives malformed input", () => {
    expect(() => decodeCursor("%%%", ["id"])).toThrow("Invalid cursor format");
    expect(mocks.loggerDebug).toHaveBeenCalledWith(
      "Invalid cursor format",
      expect.objectContaining({ expectedKeys: ["id"] })
    );
  });

  it("logs and throws when a required cursor key is missing", () => {
    const cursor = encodeCursor({ id: "1" });

    expect(() => decodeCursor(cursor, ["id", "createdAt"])).toThrow(
      "Cursor missing required key: createdAt"
    );
    expect(mocks.loggerDebug).toHaveBeenCalledWith("Cursor is missing a required key", {
      expectedKeys: ["id", "createdAt"],
      key: "createdAt",
    });
  });

  it("logs and returns null when decodeCursorSafe receives malformed input", () => {
    expect(decodeCursorSafe("%%%", ["id"])).toBeNull();
    expect(mocks.loggerDebug).toHaveBeenCalledWith(
      "Failed to decode cursor; ignoring cursor",
      expect.objectContaining({ expectedKeys: ["id"] })
    );
  });

  it("returns the decoded value without logging for a valid cursor", () => {
    const cursor = encodeCursor({ id: "1" });

    expect(decodeCursorSafe(cursor, ["id"])).toEqual({ id: "1" });
    expect(mocks.loggerDebug).not.toHaveBeenCalled();
  });
});

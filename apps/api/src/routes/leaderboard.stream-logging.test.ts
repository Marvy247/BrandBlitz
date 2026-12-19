import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const mocks = vi.hoisted(() => ({
  getActiveChallenges: vi.fn(),
  getLeaderboard: vi.fn(),
  getLeaderboardForCsvExport: vi.fn(),
  getTopSessionsPerChallenge: vi.fn(),
  getGlobalLeaderboardFromView: vi.fn(),
  getReferralNetworkUserIds: vi.fn(),
  getChallengeTeamLeaderboard: vi.fn(),
  withCoalescing: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("../db/queries/challenges", () => ({
  getActiveChallenges: mocks.getActiveChallenges,
}));

vi.mock("../db/queries/sessions", () => ({
  LEADERBOARD_SORTS: ["score", "earned"],
  LEADERBOARD_WINDOWS: ["all-time", "7d", "30d"],
  getLeaderboard: mocks.getLeaderboard,
  getLeaderboardForCsvExport: mocks.getLeaderboardForCsvExport,
  getTopSessionsPerChallenge: mocks.getTopSessionsPerChallenge,
  getGlobalLeaderboardFromView: mocks.getGlobalLeaderboardFromView,
}));

vi.mock("../db/queries/referrals", () => ({
  getReferralNetworkUserIds: mocks.getReferralNetworkUserIds,
}));

vi.mock("../db/queries/challenge-teams", () => ({
  getChallengeTeamLeaderboard: mocks.getChallengeTeamLeaderboard,
}));

vi.mock("../lib/cache", () => ({
  withCoalescing: mocks.withCoalescing,
}));

vi.mock("../middleware/error", () => ({
  createError: (message: string, code: number, errorCode?: string) => {
    const error: any = new Error(message);
    error.statusCode = code;
    error.code = errorCode;
    return error;
  },
}));

vi.mock("../middleware/authenticate", () => ({
  optionalAuth: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../lib/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

describe("GET /leaderboard/stream snapshot logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLeaderboard.mockRejectedValue(new Error("db down"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs initial and periodic snapshot failures with challengeId", async () => {
    vi.useFakeTimers();

    const { default: router } = await import("./leaderboard");
    const layer = (router as any).stack.find(
      (entry: any) => entry.route?.path === "/stream" && entry.route?.methods?.get
    );
    const handler = layer.route.stack[0].handle;

    const req: any = new EventEmitter();
    req.query = { challengeId: "challenge-1", intervalMs: "500" };
    req.params = {};
    req.headers = {};
    req.method = "GET";
    req.url = "/stream";

    const res: any = {
      setHeader: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
    };

    try {
      await handler(req, res, vi.fn());

      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        "Leaderboard SSE initial snapshot failed",
        expect.objectContaining({
          challengeId: "challenge-1",
          intervalMs: 500,
          error: "db down",
        })
      );

      await vi.advanceTimersByTimeAsync(500);

      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        "Leaderboard SSE snapshot failed",
        expect.objectContaining({
          challengeId: "challenge-1",
          intervalMs: 500,
          error: "db down",
        })
      );
    } finally {
      req.emit("close");
    }
  });
});

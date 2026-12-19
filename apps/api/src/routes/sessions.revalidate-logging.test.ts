import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  getChallengeById: vi.fn(),
  getChallengeQuestions: vi.fn(),
  getSession: vi.fn(),
  getSessionShareCard: vi.fn(),
  markWarmupStarted: vi.fn(),
  markWarmupCompleted: vi.fn(),
  markChallengeStarted: vi.fn(),
  recordRoundScore: vi.fn(),
  finishSession: vi.fn(),
  storeSessionHmac: vi.fn(),
  deleteOpenSession: vi.fn(),
  abandonSession: vi.fn(),
  calculateRoundScore: vi.fn(),
  validateAnswer: vi.fn(),
  validateRoundScore: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  redisDel: vi.fn(),
  computeSessionHmac: vi.fn(),
  updateStreak: vi.fn(),
  checkAndAwardSessionBadges: vi.fn(),
  summarizeAwardedBadges: vi.fn(),
  notifyOvertakenParticipants: vi.fn(),
  revalidateLeaderboard: vi.fn(),
  invalidateLeaderboardCache: vi.fn(),
  query: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock("../db/queries/sessions", () => ({
  getSession: mocks.getSession,
  getSessionShareCard: mocks.getSessionShareCard,
  markWarmupStarted: mocks.markWarmupStarted,
  markWarmupCompleted: mocks.markWarmupCompleted,
  markChallengeStarted: mocks.markChallengeStarted,
  recordRoundScore: mocks.recordRoundScore,
  finishSession: mocks.finishSession,
  storeSessionHmac: mocks.storeSessionHmac,
  deleteOpenSession: mocks.deleteOpenSession,
  abandonSession: mocks.abandonSession,
}));

vi.mock("../db/queries/challenges", () => ({
  getChallengeById: mocks.getChallengeById,
  getChallengeQuestions: mocks.getChallengeQuestions,
}));

vi.mock("../db/queries/fraud-flags", () => ({
  createFraudFlag: vi.fn(),
}));

vi.mock("../db/index", () => ({
  query: mocks.query,
}));

vi.mock("../services/scoring", () => ({
  calculateRoundScore: mocks.calculateRoundScore,
  validateAnswer: mocks.validateAnswer,
  validateRoundScore: mocks.validateRoundScore,
}));

vi.mock("../services/streaks", () => ({
  updateStreak: mocks.updateStreak,
}));

vi.mock("../services/badges", () => ({
  checkAndAwardSessionBadges: mocks.checkAndAwardSessionBadges,
  summarizeAwardedBadges: mocks.summarizeAwardedBadges,
}));

vi.mock("../services/rank-overtaken", () => ({
  notifyOvertakenParticipants: mocks.notifyOvertakenParticipants,
}));

vi.mock("../lib/redis", () => ({
  redis: {
    get: mocks.redisGet,
    set: mocks.redisSet,
    del: mocks.redisDel,
  },
}));

vi.mock("../lib/integrity", () => ({
  computeSessionHmac: mocks.computeSessionHmac,
}));

vi.mock("../lib/revalidate", () => ({
  revalidateLeaderboard: mocks.revalidateLeaderboard,
}));

vi.mock("../lib/cache-tags", () => ({
  invalidateLeaderboardCache: mocks.invalidateLeaderboardCache,
}));

vi.mock("../lib/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: mocks.loggerDebug,
  },
}));

vi.mock("../middleware/authenticate", () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { sub: "user-1", email: "test@example.com", iat: 0, exp: 999999999 };
    next();
  },
  tokenRevocationKey: (token: string) => `revoked:${token}`,
  tokenTtlSeconds: () => 3600,
}));

vi.mock("../middleware/require-active-user", () => ({
  requireActiveUser: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../middleware/anti-cheat", () => ({
  enforceOneSessionPerChallenge: (_req: any, _res: any, next: any) => next(),
  validateReactionTime: (_req: any, _res: any, next: any) => next(),
  validateDeviceFingerprint: (_req: any, _res: any, next: any) => next(),
  detectClockSkew: (_req: any, _res: any, next: any) => next(),
  assertValidTotalScore: vi.fn(),
  requireSessionStartAllowed: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../middleware/rate-limit", () => ({
  challengeStartLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../middleware/error", () => ({
  createError: (message: string, code: number, errorCode?: string) => {
    const error: any = new Error(message);
    error.statusCode = code;
    error.code = errorCode;
    return error;
  },
  errorHandler: (err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode ?? 500).json({ error: err.message });
  },
}));

vi.mock("@brandblitz/stellar", () => ({
  WARMUP_MIN_SECONDS: 20,
}));

describe("POST /sessions/:challengeId/answer/:round revalidation logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getChallengeById.mockResolvedValue({ id: "challenge-1", status: "active" });
    mocks.getSession.mockResolvedValue({
      id: "session-1",
      user_id: "user-1",
      challenge_id: "challenge-1",
      challenge_started_at: "2026-01-01T00:00:00.000Z",
      completed_at: null,
      round_1_answer: "A",
      round_2_answer: "A",
      round_3_answer: null,
      is_flagged: false,
      flagged: false,
    });
    mocks.getChallengeQuestions.mockResolvedValue([{ round: 3, correct_option: "A" }]);
    mocks.calculateRoundScore.mockReturnValue(100);
    mocks.validateRoundScore.mockReturnValue({ valid: true });
    mocks.validateAnswer.mockReturnValue(true);
    mocks.finishSession.mockResolvedValue({
      id: "session-1",
      user_id: "user-1",
      challenge_id: "challenge-1",
      total_score: 300,
      completed_at: "2026-01-01T00:10:00.000Z",
      is_practice: false,
    });
    mocks.computeSessionHmac.mockReturnValue("hmac");
    mocks.checkAndAwardSessionBadges.mockResolvedValue([]);
    mocks.summarizeAwardedBadges.mockReturnValue([]);
    mocks.revalidateLeaderboard.mockRejectedValue(new Error("revalidate down"));
  });

  it("logs a warning with challengeId and still returns 200 when revalidation fails", async () => {
    const app = express();
    app.use(express.json());
    const { default: sessionsRouter } = await import("./sessions");
    app.use("/sessions", sessionsRouter);

    const response = await request(app)
      .post("/sessions/challenge-1/answer/3")
      .set("Authorization", "Bearer test-token")
      .send({ selectedOption: "A", reactionTimeMs: 100 });

    expect(response.status).toBe(200);
    expect(mocks.revalidateLeaderboard).toHaveBeenCalledTimes(1);
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      "Leaderboard revalidation failed after session completion",
      expect.objectContaining({
        challengeId: "challenge-1",
        sessionId: "session-1",
        error: "revalidate down",
      })
    );
  });
});

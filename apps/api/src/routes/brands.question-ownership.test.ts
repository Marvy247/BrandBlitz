import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import brandsRouter from "./brands";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getBrandById: vi.fn(),
  deleteChallengeQuestion: vi.fn(),
  insertChallengeQuestion: vi.fn(),
  generateChallengeQuestions: vi.fn(),
}));

vi.mock("../db/index", () => ({ query: mocks.query }));
vi.mock("../middleware/authenticate", () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { sub: "owner-a" } as express.Request["user"];
    next();
  },
}));
vi.mock("../db/queries/brand-members", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db/queries/brand-members")>()),
  getBrandMemberRole: vi.fn(async () => "owner"),
}));
vi.mock("../db/queries/brands", () => ({
  createBrand: vi.fn(),
  getBrandsByOwner: vi.fn(),
  getBrandById: mocks.getBrandById,
  getPublicBrandById: vi.fn(),
  getPublicBrands: vi.fn(),
  getBrandMetaById: vi.fn(),
  getActiveDistractorBrands: vi.fn(async () => []),
  getRecentDistractorBrands: vi.fn(async () => []),
  toBrandApi: vi.fn(),
  toPublicBrandApi: vi.fn(),
  updateBrand: vi.fn(),
  deleteBrand: vi.fn(),
  getBrandChallengeStats: vi.fn(),
}));
vi.mock("../db/queries/challenges", () => ({
  createChallenge: vi.fn(),
  insertChallengeQuestions: vi.fn(),
  getChallengeQuestions: vi.fn(),
  getChallengesByBrandId: vi.fn(),
  deleteChallengeQuestion: mocks.deleteChallengeQuestion,
  insertChallengeQuestion: mocks.insertChallengeQuestion,
}));
vi.mock("../services/questions", () => ({
  generateChallengeQuestions: mocks.generateChallengeQuestions,
  generateQuestionPreview: vi.fn(),
}));
vi.mock("@brandblitz/storage", () => ({
  optimizeImage: vi.fn(),
  StorageError: class StorageError extends Error {},
}));
vi.mock("@brandblitz/stellar", () => ({ MIN_POOL_STROOPS: 1_000_000_000 }));
vi.mock("../lib/config", () => ({ config: {} }));

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/brands", brandsRouter);
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.statusCode ?? 500).json({ error: err.message });
  });
  return app;
}

const brandA = { id: "brand-a", owner_user_id: "owner-a", name: "Acme" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getBrandById.mockResolvedValue(brandA);
  mocks.generateChallengeQuestions.mockReturnValue([{ round: 1, question_text: "Q" }]);
  mocks.insertChallengeQuestion.mockResolvedValue({ id: "q-new", round: 1 });
});

describe("POST /brands/:id/questions/:questionId/regenerate", () => {
  it("returns 404 for a question on another brand's challenge", async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });

    const res = await request(createApp()).post("/brands/brand-a/questions/q-of-b/regenerate");

    expect(res.status).toBe(404);
    expect(mocks.query.mock.calls[0][1]).toEqual(["q-of-b", "brand-a"]);
    expect(mocks.deleteChallengeQuestion).not.toHaveBeenCalled();
    expect(mocks.insertChallengeQuestion).not.toHaveBeenCalled();
  });

  it("regenerates a question on the brand's own challenge", async () => {
    mocks.query.mockResolvedValue({
      rows: [{ id: "q-of-a", challenge_id: "challenge-a", round: 1 }],
      rowCount: 1,
    });

    const res = await request(createApp()).post("/brands/brand-a/questions/q-of-a/regenerate");

    expect(res.status).toBe(200);
    expect(mocks.deleteChallengeQuestion).toHaveBeenCalledWith("q-of-a");
    expect(mocks.insertChallengeQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ challenge_id: "challenge-a" })
    );
  });
});

describe.each([
  ["approve", true],
  ["flag", false],
])("POST /brands/:id/questions/:questionId/%s", (action, approved) => {
  it("returns 404 for a question on another brand's challenge", async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });

    const res = await request(createApp()).post(`/brands/brand-a/questions/q-of-b/${action}`);

    expect(res.status).toBe(404);
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toContain("c.brand_id = $2");
    expect(params).toEqual(["q-of-b", "brand-a", approved]);
  });

  it("updates a question on the brand's own challenge", async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 1 });

    const res = await request(createApp()).post(`/brands/brand-a/questions/q-of-a/${action}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(mocks.query.mock.calls[0][1]).toEqual(["q-of-a", "brand-a", approved]);
  });
});

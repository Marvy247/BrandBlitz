import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const store = new Map<string, string>();
const mockSend = vi.fn();
const mockGetSignedUrl = vi.fn();
const mockQuery = vi.fn();

vi.mock("../middleware/authenticate", () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { sub: "user-1", email: "u@example.com" };
    next();
  },
  optionalAuth: (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../middleware/rate-limit", () => ({
  uploadLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock("@brandblitz/storage", () => ({
  s3: { send: mockSend },
  BUCKETS: { BRAND_ASSETS: "brand-assets", SHARE_CARDS: "share-cards" },
  PRESIGNED_URL_TTL_SECONDS: 60,
  getPublicUrl: (b: string, k: string) => `https://public/${b}/${k}`,
  optimizeImage: vi.fn(async (k: string) => k),
}));
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: mockGetSignedUrl }));
vi.mock("../lib/redis", () => ({
  redis: {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => { store.set(k, v); return "OK"; },
    del: async (k: string) => (store.delete(k) ? 1 : 0),
  },
}));
vi.mock("../db/index", () => ({ query: mockQuery }));

import { errorHandler } from "../middleware/error";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const RESOURCE_ID = "11111111-1111-4111-8111-111111111111";
let app: express.Express;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  const { default: router } = await import("./upload");
  app.use("/upload", router);
  app.use(errorHandler);
});

beforeEach(() => {
  store.clear();
  mockSend.mockReset();
  mockQuery.mockReset();
  mockGetSignedUrl.mockResolvedValue("https://signed");
  mockSend.mockImplementation(async (cmd: any) => {
    const name = cmd.constructor.name;
    if (name === "HeadObjectCommand") return { ContentType: "image/png", ContentLength: 100 };
    if (name === "GetObjectCommand") return { Body: { transformToByteArray: async () => PNG } };
    return {};
  });
});

async function presign(): Promise<string> {
  const res = await request(app)
    .post("/upload/presign")
    .send({ type: "brand-logo", contentType: "image/png", contentLength: 100 })
    .expect(200);
  return res.body.key;
}

describe("upload presign -> verify -> complete", () => {
  it("completes after verify with the real presigned key (#719, #720)", async () => {
    const key = await presign();
    await request(app).post("/upload/verify").send({ key }).expect(200);

    const res = await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "brand-logo", resourceId: RESOURCE_ID })
      .expect(200);
    expect(res.body.optimizedKey).toBe(key);
  });

  it("completes without verify while the pending key is still set", async () => {
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "brand-logo", resourceId: RESOURCE_ID })
      .expect(200);
  });

  it("rejects a bare UUID uploadId as invalid (#719)", async () => {
    await request(app)
      .post("/upload/complete")
      .send({
        uploadId: "3f9e1c2a-1b2c-4d5e-8f90-1234567890ab",
        resourceType: "brand-logo",
        resourceId: RESOURCE_ID,
      })
      .expect(400);
  });

  it("abort still works after presign and clears ownership", async () => {
    const key = await presign();
    await request(app).delete("/upload/abort").send({ key }).expect(204);
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "brand-logo", resourceId: RESOURCE_ID })
      .expect(403);
  });
});

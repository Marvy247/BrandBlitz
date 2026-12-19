import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const { store, mockSend, mockGetSignedUrl, mockQuery, mockGetBrandMemberRole, auth } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  mockSend: vi.fn(),
  mockGetSignedUrl: vi.fn(),
  mockQuery: vi.fn(),
  mockGetBrandMemberRole: vi.fn(),
  auth: { sub: "user-1" },
}));

vi.mock("../middleware/authenticate", () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { sub: auth.sub, email: "u@example.com" };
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
vi.mock("../db/queries/brand-members", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../db/queries/brand-members")>()),
  getBrandMemberRole: mockGetBrandMemberRole,
}));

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
  mockQuery.mockResolvedValue({ rows: [], rowCount: 1 });
  mockGetBrandMemberRole.mockReset();
  mockGetBrandMemberRole.mockResolvedValue("owner");
  auth.sub = "user-1";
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

describe("upload complete resource ownership (#718)", () => {
  const OTHER_ID = "22222222-2222-4222-8222-222222222222";

  function updates() {
    return mockQuery.mock.calls.filter(([sql]) => String(sql).startsWith("UPDATE"));
  }

  it("rejects overwriting another user's avatar", async () => {
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "user-avatar", resourceId: OTHER_ID })
      .expect(403);
    expect(updates()).toHaveLength(0);
  });

  it("rejects a brand logo for a brand the caller cannot edit", async () => {
    mockGetBrandMemberRole.mockResolvedValue(null);
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "brand-logo", resourceId: OTHER_ID })
      .expect(403);
    expect(mockGetBrandMemberRole).toHaveBeenCalledWith(OTHER_ID, "user-1", "u@example.com");
    expect(updates()).toHaveLength(0);
  });

  it("rejects a brand logo when the caller is only a viewer", async () => {
    mockGetBrandMemberRole.mockResolvedValue("viewer");
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "brand-logo", resourceId: OTHER_ID })
      .expect(403);
    expect(updates()).toHaveLength(0);
  });

  it("rejects a challenge asset for a challenge on another brand", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ brand_id: "brand-b" }], rowCount: 1 });
    mockGetBrandMemberRole.mockResolvedValue(null);
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "challenge-asset", resourceId: OTHER_ID })
      .expect(403);
    expect(mockGetBrandMemberRole).toHaveBeenCalledWith("brand-b", "user-1", "u@example.com");
    expect(updates()).toHaveLength(0);
  });

  it("rejects a challenge asset for a challenge that does not exist", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "challenge-asset", resourceId: OTHER_ID })
      .expect(403);
    expect(updates()).toHaveLength(0);
  });

  it("still lets a user update their own avatar", async () => {
    auth.sub = RESOURCE_ID;
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "user-avatar", resourceId: RESOURCE_ID })
      .expect(200);
    expect(updates()).toEqual([
      ["UPDATE users SET avatar_url = $1 WHERE id = $2", [expect.any(String), RESOURCE_ID]],
    ]);
  });

  it("still lets a brand editor update a challenge asset on their brand", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ brand_id: "brand-a" }], rowCount: 1 });
    mockGetBrandMemberRole.mockResolvedValue("editor");
    const key = await presign();
    await request(app)
      .post("/upload/complete")
      .send({ uploadId: key, resourceType: "challenge-asset", resourceId: OTHER_ID })
      .expect(200);
    expect(updates()).toEqual([
      ["UPDATE challenges SET asset_url = $1 WHERE id = $2", [expect.any(String), OTHER_ID]],
    ]);
  });
});

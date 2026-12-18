import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockQuery, mockDel } = vi.hoisted(() => ({ mockQuery: vi.fn(), mockDel: vi.fn() }));
vi.mock("../index", () => ({ query: mockQuery }));
vi.mock("../../lib/redis", () => ({ redis: { del: mockDel } }));

import { challengeDetailCacheKey, updateChallengeStatus } from "./challenges";

// #721
describe("updateChallengeStatus cache invalidation", () => {
  beforeEach(() => {
    mockQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 1 });
    mockDel.mockReset().mockResolvedValue(1);
  });

  it("deletes the cached challenge detail after a status change", async () => {
    await updateChallengeStatus("c1", "active", { depositTx: "tx" });
    expect(mockDel).toHaveBeenCalledWith(challengeDetailCacheKey("c1"));
    expect(mockDel).toHaveBeenCalledWith("challenge:detail:c1");
  });

  it("still updates the status when cache invalidation fails", async () => {
    mockDel.mockRejectedValue(new Error("redis down"));
    await expect(updateChallengeStatus("c2", "ended")).resolves.toBeUndefined();
  });
});

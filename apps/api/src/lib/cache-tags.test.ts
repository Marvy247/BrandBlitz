import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ scan: vi.fn(), del: vi.fn(), keys: vi.fn() }));

vi.mock("./redis", () => ({ redis: mocks }));

import { invalidateLeaderboardCache } from "./cache-tags";

describe("invalidateLeaderboardCache", () => {
  beforeEach(() => vi.clearAllMocks());

  it("walks every SCAN page and deletes each batch without calling KEYS", async () => {
    mocks.scan
      .mockResolvedValueOnce(["7", ["leaderboard:global:1", "leaderboard:c1"]])
      .mockResolvedValueOnce(["3", []])
      .mockResolvedValueOnce(["0", ["leaderboard:c2"]]);

    await invalidateLeaderboardCache();

    expect(mocks.scan).toHaveBeenCalledTimes(3);
    expect(mocks.scan).toHaveBeenNthCalledWith(1, 0, "MATCH", "leaderboard:*", "COUNT", 100);
    expect(mocks.scan).toHaveBeenNthCalledWith(2, 7, "MATCH", "leaderboard:*", "COUNT", 100);
    expect(mocks.del).toHaveBeenCalledTimes(2);
    expect(mocks.del).toHaveBeenNthCalledWith(1, "leaderboard:global:1", "leaderboard:c1");
    expect(mocks.del).toHaveBeenNthCalledWith(2, "leaderboard:c2");
    expect(mocks.keys).not.toHaveBeenCalled();
  });
});

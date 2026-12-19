import { redis } from "./redis";

// SCAN walks the keyspace in batches instead of blocking Redis like KEYS does.
export async function deleteKeysMatching(pattern: string): Promise<void> {
  let cursor = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
    cursor = Number(next);
    if (keys.length > 0) {
      await redis.del(...(keys as [string, ...string[]]));
    }
  } while (cursor !== 0);
}

export async function invalidateLeaderboardCache(): Promise<void> {
  await deleteKeysMatching("leaderboard:*");
}

export async function invalidateChallengesCache(): Promise<void> {
  const keys = await redis.keys("challenges:active:*");
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}

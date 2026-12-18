import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/authenticate";
import { requireAdmin } from "../middleware/require-admin";
import { getArchivedChallengeById } from "../db/queries/challenges";
import { setConfig } from "../db/queries/config";
import { ensureLeagueRepeatableJobs } from "../queues/league.queue";
import { decodeCursorSafe, encodeCursor } from "../db/pagination";
import { createError } from "../middleware/error";
import { logger } from "../lib/logger";
import { DLQ_QUEUES, DLQ_SOURCE_QUEUES, type DeadLetterPayload } from "../queues/dlq";
import { feeBumpTransaction } from "@brandblitz/stellar";
import { getStuckPayouts, updatePayoutFeeBumpStatus } from "../db/queries/payouts";
import { metrics } from "../lib/metrics";
import { config } from "../lib/config";
import { pool, query } from "../db/index";
import { sessionTimeoutQueue } from "../queues/session-timeout.queue";

const router = Router();

router.use(authenticate);
router.use(requireAdmin);

const FeeBumpRecoverySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

/**
 * POST /admin/payouts/fee-bump-recovery
 * Retry failed Stellar payouts with fee-bump envelopes.
 */
router.post("/payouts/fee-bump-recovery", async (req, res) => {
  const { limit } = FeeBumpRecoverySchema.parse(req.body ?? {});
  const payouts = await getStuckPayouts(limit);
  const results: Array<{ payoutId: string; status: "completed" | "failed" | "skipped" }> = [];

  for (const payout of payouts) {
    if (!payout.tx_hash) {
      logger.warn("Skipping fee-bump recovery without an original transaction hash", {
        payoutId: payout.id,
      });
      metrics.inc("payout.fee_bump.skipped_total", { reason: "missing_tx_hash" });
      results.push({ payoutId: payout.id, status: "skipped" });
      continue;
    }

    const maxFeeStroops = Math.min(5_000, 200 * 2 ** payout.fee_bump_attempts);
    await updatePayoutFeeBumpStatus(payout.id, "fee_bump_pending", maxFeeStroops, payout.tx_hash);
    logger.info("Attempting payout fee-bump recovery", {
      payoutId: payout.id,
      attempt: payout.fee_bump_attempts + 1,
      maxFeeStroops,
    });
    metrics.inc("payout.fee_bump.attempt_total");

    try {
      const bumped = await feeBumpTransaction(
        payout.tx_hash,
        maxFeeStroops,
        config.HOT_WALLET_SECRET,
        config.STELLAR_NETWORK
      );
      await updatePayoutFeeBumpStatus(
        payout.id,
        "completed",
        maxFeeStroops,
        payout.tx_hash,
        bumped.feeBumpHash
      );
      logger.info("Payout fee-bump recovery completed", {
        payoutId: payout.id,
        feeBumpTxHash: bumped.feeBumpHash,
      });
      metrics.inc("payout.fee_bump.success_total");
      results.push({ payoutId: payout.id, status: "completed" });
    } catch (error) {
      await updatePayoutFeeBumpStatus(payout.id, "fee_bump_failed", maxFeeStroops, payout.tx_hash);
      logger.error("Payout fee-bump recovery failed", {
        payoutId: payout.id,
        error: error instanceof Error ? error.message : String(error),
      });
      metrics.inc("payout.fee_bump.failure_total");
      results.push({ payoutId: payout.id, status: "failed" });
    }
  }

  res.json({
    attempted: results.filter((result) => result.status !== "skipped").length,
    recovered: results.filter((result) => result.status === "completed").length,
    failed: results.filter((result) => result.status === "failed").length,
    skipped: results.filter((result) => result.status === "skipped").length,
    results,
  });
});

const ListUsersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().optional(),
  minFraudScore: z.coerce.number().int().min(0).default(0),
  orderBy: z.enum(["createdAt", "fraudScore"]).default("createdAt"),
});

type AdminUserRow = {
  id: string;
  username: string | null;
  email: string;
  created_at: string;
  suspended_at: string | null;
  fraud_score: number;
  fraud_score_overridden: boolean;
  total_payouts: number;
};

router.get("/users", async (req, res) => {
  const { limit, cursor, minFraudScore, orderBy } = ListUsersQuerySchema.parse(req.query);
  const expectedCursorKeys =
    orderBy === "fraudScore" ? ["fraudScore", "createdAt", "id"] : ["createdAt", "id"];
  const cursorValues = decodeCursorSafe(cursor, expectedCursorKeys);

  const params: unknown[] = [minFraudScore];
  let cursorClause = "";

  if (cursorValues) {
    if (orderBy === "fraudScore") {
      params.push(cursorValues.fraudScore, cursorValues.createdAt, cursorValues.id);
      cursorClause = `
        AND (
          fraud_score < $2
          OR (fraud_score = $2 AND created_at < $3)
          OR (fraud_score = $2 AND created_at = $3 AND id < $4)
        )`;
    } else {
      params.push(cursorValues.createdAt, cursorValues.id);
      cursorClause = `
        AND (
          created_at < $2
          OR (created_at = $2 AND id < $3)
        )`;
    }
  }

  params.push(limit + 1);
  const limitParam = params.length;
  const orderClause =
    orderBy === "fraudScore"
      ? "fraud_score DESC, created_at DESC, id DESC"
      : "created_at DESC, id DESC";

  const result = await query<AdminUserRow>(
    `WITH fraud_totals AS (
       SELECT user_id, COUNT(*)::int AS fraud_score
       FROM fraud_flags
       GROUP BY user_id
     ),
     payout_totals AS (
       SELECT user_id, COUNT(*)::int AS total_payouts
       FROM payouts
       GROUP BY user_id
     ),
     user_metrics AS (
       SELECT u.id,
              u.username,
              u.email,
              u.created_at,
              u.suspended_at,
              -- A manual override (#1010) takes precedence over the computed count.
              COALESCE(u.fraud_score_override, ft.fraud_score, 0)::int AS fraud_score,
              (u.fraud_score_override IS NOT NULL) AS fraud_score_overridden,
              COALESCE(pt.total_payouts, 0)::int AS total_payouts
       FROM users u
       LEFT JOIN fraud_totals ft ON ft.user_id = u.id
       LEFT JOIN payout_totals pt ON pt.user_id = u.id
       WHERE u.deleted_at IS NULL
     )
     SELECT *
     FROM user_metrics
     WHERE fraud_score >= $1
     ${cursorClause}
     ORDER BY ${orderClause}
     LIMIT $${limitParam}`,
    params
  );

  const hasMore = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          ...(orderBy === "fraudScore" ? { fraudScore: last.fraud_score } : {}),
          createdAt: last.created_at,
          id: last.id,
        })
      : null;

  res.json({
    users: rows.map((user) => ({
      id: user.id,
      username: user.username,
      email: user.email,
      createdAt: user.created_at,
      suspendedAt: user.suspended_at,
      fraudScore: user.fraud_score,
      fraudScoreOverridden: user.fraud_score_overridden,
      totalPayouts: user.total_payouts,
    })),
    nextCursor,
  });
});

router.get("/archive/challenges/:id", async (req, res) => {
  const challenge = await getArchivedChallengeById(req.params.id);
  if (!challenge) throw createError("Archived challenge not found", 404);
  res.json({ challenge });
});

const LeagueScheduleSchema = z.object({
  finalizeCron: z
    .string()
    .regex(/^[\d\s\*\/\-\,]+$/)
    .optional(),
  startCron: z
    .string()
    .regex(/^[\d\s\*\/\-\,]+$/)
    .optional(),
});

router.patch("/config/league-schedule", async (req, res) => {
  const body = LeagueScheduleSchema.parse(req.body);

  if (body.finalizeCron) {
    await setConfig("league_cron_finalize", { cron: body.finalizeCron }, req.user!.sub);
  }

  if (body.startCron) {
    await setConfig("league_cron_start", { cron: body.startCron }, req.user!.sub);
  }

  await ensureLeagueRepeatableJobs();

  res.json({
    status: "updated",
    finalizeCron: body.finalizeCron,
    startCron: body.startCron,
  });
});

/**
 * GET /admin/users/:id
 * Full user view with sessions, fraud flags, and payout history.
 * Protected by admin middleware.
 * Response includes profile, recent sessions (last 20), fraud flags, and payout history.
 */
router.get("/users/:id", async (req, res) => {
  const { id: userId } = z.object({ id: z.string().uuid() }).parse(req.params);

  const userResult = await query<{
    id: string;
    email: string;
    display_name: string;
    username: string;
    avatar_url: string | null;
    status: string;
    suspended_at: string | null;
    suspension_reason: string | null;
    created_at: string;
    total_earned_usdc: string;
    challenges_played: number;
  }>(
    `SELECT id, email, display_name, username, avatar_url, status, suspended_at, suspension_reason, created_at, total_earned_usdc, challenges_played
     FROM users
     WHERE id = $1`,
    [userId]
  );

  if (userResult.rows.length === 0) {
    throw createError("User not found", 404);
  }

  const user = userResult.rows[0];

  const sessionsResult = await query<{
    id: string;
    challenge_id: string;
    score: number;
    completed_at: string;
    duration_ms: number;
  }>(
    `SELECT id, challenge_id, total_score as score, completed_at,
            EXTRACT(EPOCH FROM (completed_at - started_at))::int * 1000 as duration_ms
     FROM game_sessions
     WHERE user_id = $1 AND status = 'completed'
     ORDER BY completed_at DESC
     LIMIT 20`,
    [userId]
  );

  const fraudFlagsResult = await query<{
    id: string;
    flag_type: string;
    severity: string | null;
    created_at: string;
    resolved_at: string | null;
  }>(
    `SELECT id, flag_type,
            CASE WHEN flag_type = 'content_report' THEN 'high' ELSE 'medium' END as severity,
            created_at, resolved_at
     FROM fraud_flags
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );

  const payoutsResult = await query<{
    id: string;
    amount_usdc: string;
    status: string;
    created_at: string;
    updated_at: string;
    challenge_id: string;
  }>(
    `SELECT id, (amount_stroops::numeric / 10000000)::numeric(20,7)::text as amount_usdc,
            status, created_at, updated_at, challenge_id
     FROM payouts
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );

  res.json({
    profile: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      username: user.username,
      avatar_url: user.avatar_url,
      status: user.status,
      suspended_at: user.suspended_at,
      suspension_reason: user.suspension_reason,
      created_at: user.created_at,
      total_earned_usdc: user.total_earned_usdc,
      challenges_played: user.challenges_played,
    },
    recentSessions: sessionsResult.rows.map((s) => ({
      sessionId: s.id,
      challengeId: s.challenge_id,
      score: s.score,
      completedAt: s.completed_at,
      durationMs: s.duration_ms,
    })),
    fraudFlags: fraudFlagsResult.rows.map((f) => ({
      id: f.id,
      flagType: f.flag_type,
      severity: f.severity,
      detectedAt: f.created_at,
      resolvedAt: f.resolved_at,
    })),
    payoutHistory: payoutsResult.rows.map((p) => ({
      id: p.id,
      amount_usdc: p.amount_usdc,
      status: p.status,
      created_at: p.created_at,
      updated_at: p.updated_at,
      challenge_id: p.challenge_id,
    })),
  });
});

/**
 * POST /admin/users/:id/suspend
 * Suspend a user account with reason.
 * Sets suspendedAt and suspendReason, enqueues session terminations, logs to audit_log.
 * Protected by admin middleware.
 */
router.post("/users/:id/suspend", async (req, res) => {
  const { id: userId } = z.object({ id: z.string().uuid() }).parse(req.params);

  const bodySchema = z.object({
    reason: z.string().min(1).max(500),
    durationDays: z.number().int().positive().optional(),
  });

  const body = bodySchema.parse(req.body);

  const userResult = await query<{
    id: string;
    status: string;
    suspended_at: string | null;
  }>(`SELECT id, status, suspended_at FROM users WHERE id = $1`, [userId]);

  if (userResult.rows.length === 0) {
    throw createError("User not found", 404);
  }

  const user = userResult.rows[0];

  if (user.status === "suspended" && user.suspended_at) {
    throw createError("User is already suspended", 409);
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `UPDATE users SET status = 'suspended', suspended_at = NOW(), suspension_reason = $1, suspended_by = $2
       WHERE id = $3`,
      [body.reason, req.user!.sub, userId]
    );

    await client.query(
      `INSERT INTO audit_log (actor_id, action, entity, entity_key, after)
       VALUES ($1, 'suspend', 'user', $2, $3::jsonb)`,
      [
        req.user!.sub,
        userId,
        JSON.stringify({
          reason: body.reason,
          duration_days: body.durationDays || null,
        }),
      ]
    );

    const sessionsResult = await client.query(
      `SELECT id FROM game_sessions WHERE user_id = $1 AND status != 'completed'`,
      [userId]
    );

    for (const session of sessionsResult.rows) {
      await sessionTimeoutQueue.add(
        "terminate-session",
        { sessionId: session.id },
        { attempts: 2, removeOnComplete: true }
      );
    }

    await client.query("COMMIT");
    res.status(200).json({ success: true, suspended_user_id: userId });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});

// ── Dead-letter queue inspection / replay ──────────────────────────────────

const DLQ_LIST_STATES = ["waiting", "active", "completed", "failed", "delayed"] as const;

const DlqListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

function getDlq(queueName: string) {
  const dlq = Object.prototype.hasOwnProperty.call(DLQ_QUEUES, queueName)
    ? DLQ_QUEUES[queueName]
    : undefined;
  const source = Object.prototype.hasOwnProperty.call(DLQ_SOURCE_QUEUES, queueName)
    ? DLQ_SOURCE_QUEUES[queueName]
    : undefined;
  if (!dlq || !source) {
    throw createError(`Unknown dead-letter queue '${queueName}'`, 404, "DLQ_NOT_FOUND");
  }
  return { dlq, source };
}

/**
 * GET /admin/dlq/:queueName
 * List dead-lettered jobs (newest first) so operators can inspect stuck
 * payouts / referral bonuses / league jobs.
 */
router.get("/dlq/:queueName", async (req, res) => {
  const { dlq } = getDlq(req.params.queueName);
  const { limit } = DlqListQuerySchema.parse(req.query);

  const jobs = await dlq.getJobs([...DLQ_LIST_STATES], 0, limit - 1, false);
  res.set("Cache-Control", "no-store");
  res.json({
    queue: req.params.queueName,
    jobs: jobs
      .filter((job) => job != null)
      .map((job) => {
        const payload = job.data as DeadLetterPayload;
        return {
          id: String(job.id),
          name: job.name,
          timestamp: job.timestamp ? new Date(job.timestamp).toISOString() : null,
          payload,
        };
      }),
  });
});

/**
 * POST /admin/dlq/:queueName/:jobId/replay
 * Re-add a dead-lettered job's original payload to its source queue, then
 * remove it from the DLQ. Every replay is audit logged.
 */
router.post("/dlq/:queueName/:jobId/replay", async (req, res) => {
  const { dlq, source } = getDlq(req.params.queueName);
  const { jobId } = z.object({ jobId: z.string().min(1).max(200) }).parse(req.params);

  const job = await dlq.getJob(jobId);
  if (!job) {
    throw createError("Dead-lettered job not found", 404, "JOB_NOT_FOUND");
  }

  const payload = job.data as DeadLetterPayload;
  const replayed = await source.add(payload.jobName ?? job.name, payload.data);

  await query(
    `INSERT INTO audit_log (actor_id, action, entity, entity_key, after)
     VALUES ($1, 'dlq_job_replay', 'queue_job', $2, $3::jsonb)`,
    [
      req.user!.sub,
      jobId,
      JSON.stringify({
        dlq: req.params.queueName,
        sourceQueue: source.name,
        dlqJobId: jobId,
        replayedJobId: replayed.id ?? null,
        originalJobId: payload.originalJobId ?? null,
        jobName: payload.jobName,
      }),
    ]
  );

  try {
    await job.remove();
  } catch (err) {
    logger.warn("Replayed DLQ job could not be removed from the DLQ", {
      dlq: req.params.queueName,
      jobId,
      error: (err as Error).message,
    });
  }

  logger.info("Dead-lettered job replayed by admin", {
    dlq: req.params.queueName,
    sourceQueue: source.name,
    jobId,
    replayedJobId: replayed.id,
    adminId: req.user!.sub,
  });

  res.json({
    success: true,
    queue: req.params.queueName,
    sourceQueue: source.name,
    jobId,
    replayedJobId: replayed.id ?? null,
  });
});

/**
 * GET /admin/brands/:id/webhooks/deliveries
 * Admin route to view brand webhook delivery status and history.
 */
router.get("/brands/:id/webhooks/deliveries", async (req, res) => {
  const { getBrandWebhookDeliveries } = await import("../services/brand-webhooks");
  const deliveries = await getBrandWebhookDeliveries(req.params.id);
  res.json({ deliveries });
});

export default router;

import { describe, it, expect, vi, beforeEach } from "vitest";

// ── mocks ────────────────────────────────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  queueAdd: vi.fn(),
  workerOn: vi.fn().mockReturnThis(),
  workerClose: vi.fn().mockResolvedValue(undefined),
  forwardToDlq: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../lib/redis", () => ({
  redis: { connect: vi.fn() },
}));

vi.mock("../db", () => ({
  pool: { connect: vi.fn() },
}));

vi.mock("../lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("./dlq", () => ({
  archiveDlqQueue: {},
  forwardToDlq: mocks.forwardToDlq,
}));

vi.mock("bullmq", async () => {
  const actual = await vi.importActual("bullmq");
  return {
    ...actual,
    Queue: vi.fn().mockImplementation(function (
      _name: string,
      opts?: { defaultJobOptions?: unknown }
    ) {
      // Expose the options passed to the constructor so tests can inspect them.
      return { add: mocks.queueAdd, _opts: opts };
    }),
    Worker: vi.fn().mockImplementation(function () {
      return { on: mocks.workerOn, close: mocks.workerClose };
    }),
  };
});

// ── tests ────────────────────────────────────────────────────────────────────

describe("archive queue — defaultJobOptions retry policy (#735)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("archiveQueue is created with at least 3 retry attempts", async () => {
    const { Queue } = await import("bullmq");
    const { archiveJobOptions } = await import("./archive.queue");

    expect(archiveJobOptions.attempts).toBeGreaterThanOrEqual(3);

    // Verify the Queue constructor was called with defaultJobOptions containing attempts >= 3.
    const ctor = Queue as unknown as ReturnType<typeof vi.fn>;
    const callArgs = ctor.mock.calls.find(
      ([name]: [string]) => name === "archive"
    );
    expect(callArgs).toBeDefined();
    const opts = callArgs?.[1] as { defaultJobOptions?: { attempts?: number } };
    expect(opts?.defaultJobOptions?.attempts).toBeGreaterThanOrEqual(3);
  });

  it("archiveJobOptions includes exponential backoff", async () => {
    const { archiveJobOptions } = await import("./archive.queue");

    expect(archiveJobOptions.backoff).toMatchObject({ type: "exponential" });
  });

  it("scheduleArchiveJob enqueues with correct cron pattern and stable jobId", async () => {
    const { scheduleArchiveJob } = await import("./archive.queue");

    await scheduleArchiveJob();

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      "monthly-archive",
      {},
      expect.objectContaining({
        jobId: "archive-monthly",
        repeat: expect.objectContaining({ cron: expect.any(String) }),
      })
    );
  });
});

describe("archive worker — DLQ forwarding on permanent failure (#734)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers a failed event handler on the worker", async () => {
    const { createArchiveWorker } = await import("./archive.queue");
    createArchiveWorker();

    // workerOn is called for each event registration; ensure 'failed' is among them.
    const registeredEvents = mocks.workerOn.mock.calls.map(([event]: [string]) => event);
    expect(registeredEvents).toContain("failed");
  });
});

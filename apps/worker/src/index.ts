import { Worker } from "bullmq";
import { Redis } from "ioredis";
import mongoose from "mongoose";
import { createLogger, loadEnv } from "@causalloop/shared";

const logger = createLogger("worker-service");

async function main() {
  const env = loadEnv();

  if (env.QUEUE_DRIVER === "local") {
    logger.info("Worker standing by: QUEUE_DRIVER=local runs jobs inside API async queue.");
    return;
  }

  const redis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    connectTimeout: 2000,
    lazyConnect: true,
    retryStrategy: () => null,
  });

  try {
    await redis.connect();
    await redis.ping();
  } catch (err) {
    if (env.QUEUE_DRIVER === "bullmq") {
      throw err;
    }
    logger.warn("Redis unavailable in local dev; worker sleeping while API uses local queue fallback", {
      reason: err instanceof Error ? err.message : String(err),
    });
    // Keep process alive cleanly in concurrently dev mode without crashing
    setInterval(() => undefined, 60_000);
    return;
  }

  await mongoose.connect(env.MONGODB_URI);
  logger.info("Worker connected to MongoDB & Redis; starting BullMQ consumers");

  const apiBase = env.API_BASE_URL.replace(/\/$/, "");

  const workers = [
    new Worker(
      "telemetry-ingest",
      async (job) => {
        logger.info("Processing telemetry-ingest job", { jobId: job.id });
        const res = await fetch(`${apiBase}/api/v1/telemetry/batch?sync=true`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(job.data),
        });
        if (!res.ok) throw new Error(`Telemetry worker HTTP ${res.status}`);
      },
      { connection: redis as unknown as any }
    ),
    new Worker(
      "failure-reconstruct",
      async (job) => {
        logger.info("Processing failure-reconstruct job", { jobId: job.id, data: job.data });
      },
      { connection: redis as unknown as any }
    ),
    new Worker(
      "pr-verify",
      async (job) => {
        logger.info("Processing pr-verify job", { jobId: job.id, data: job.data });
      },
      { connection: redis as unknown as any }
    ),
  ];

  for (const w of workers) {
    w.on("failed", (job, err) => {
      logger.error("BullMQ job failed", { queue: w.name, jobId: job?.id, error: err.message });
    });
  }
}

main().catch((err) => {
  logger.error("Worker startup error", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});

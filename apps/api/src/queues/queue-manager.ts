import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { createLogger, getEnv } from "@causalloop/shared";

const logger = createLogger("queue-manager");

export type QueueJobHandler<T = unknown> = (payload: T) => Promise<void>;

export type CausalLoopQueueName =
  | "telemetry-ingest"
  | "failure-reconstruct"
  | "ai-investigate"
  | "replay-execute"
  | "pr-verify";

class QueueManager {
  private driver: "bullmq" | "local" = "local";
  private redis: Redis | null = null;
  private bullQueues = new Map<string, Queue>();
  private localHandlers = new Map<string, QueueJobHandler<any>>();
  private seenJobKeys = new Set<string>();
  private deadLetterJobs: Array<{ queue: string; jobId: string; error: string; failedAt: string }> = [];

  async init(): Promise<"bullmq" | "local"> {
    const env = getEnv();
    if (env.QUEUE_DRIVER === "local") {
      this.driver = "local";
      logger.info("Queue manager initialized in local async mode (QUEUE_DRIVER=local)");
      return this.driver;
    }

    try {
      const client = new Redis(env.REDIS_URL, {
        maxRetriesPerRequest: null,
        connectTimeout: 1500,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      await client.connect();
      await client.ping();
      this.redis = client;
      this.driver = "bullmq";
      logger.info("Queue manager connected to Redis/BullMQ", { redisUrl: env.REDIS_URL });
      return this.driver;
    } catch (err) {
      if (env.QUEUE_DRIVER === "bullmq") {
        throw err;
      }
      logger.warn("Redis unreachable; using explicit local async queue fallback", {
        reason: err instanceof Error ? err.message : String(err),
      });
      this.driver = "local";
      return this.driver;
    }
  }

  getDriver(): "bullmq" | "local" {
    return this.driver;
  }

  registerLocalHandler<T>(queue: CausalLoopQueueName, handler: QueueJobHandler<T>): void {
    this.localHandlers.set(queue, handler);
  }

  async enqueue<T>(
    queueName: CausalLoopQueueName,
    jobName: string,
    payload: T,
    options?: { deduplicationKey?: string; attempts?: number }
  ): Promise<{ enqueued: boolean; jobId: string; driver: "bullmq" | "local" }> {
    const jobId = options?.deduplicationKey ?? `${jobName}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Idempotency / duplicate background job prevention
    if (options?.deduplicationKey) {
      const cacheKey = `${queueName}:${options.deduplicationKey}`;
      if (this.seenJobKeys.has(cacheKey)) {
        return { enqueued: false, jobId, driver: this.driver };
      }
      this.seenJobKeys.add(cacheKey);
      setTimeout(() => this.seenJobKeys.delete(cacheKey), 60_000).unref();
    }

    if (this.driver === "bullmq" && this.redis) {
      let q = this.bullQueues.get(queueName);
      if (!q) {
        q = new Queue(queueName, { connection: this.redis as unknown as any });
        this.bullQueues.set(queueName, q);
      }
      const jobOpts: JobsOptions = {
        jobId,
        attempts: options?.attempts ?? 3,
        backoff: { type: "exponential", delay: 500 },
        removeOnComplete: 100,
        removeOnFail: 200,
      };
      await q.add(jobName, payload, jobOpts);
      return { enqueued: true, jobId, driver: "bullmq" };
    }

    // Local async execution with exponential retry & dead-letter tracking
    const handler = this.localHandlers.get(queueName);
    if (handler) {
      setImmediate(async () => {
        const maxAttempts = options?.attempts ?? 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            await handler(payload);
            return;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (attempt === maxAttempts) {
              this.deadLetterJobs.push({
                queue: queueName,
                jobId,
                error: msg,
                failedAt: new Date().toISOString(),
              });
              logger.error("Local queue job moved to dead-letter buffer", {
                queueName,
                jobId,
                error: msg,
              });
            } else {
              await new Promise((r) => setTimeout(r, 150 * 2 ** (attempt - 1)));
            }
          }
        }
      });
    }

    return { enqueued: true, jobId, driver: "local" };
  }

  getDeadLetters() {
    return [...this.deadLetterJobs];
  }

  async close(): Promise<void> {
    for (const q of this.bullQueues.values()) {
      await q.close();
    }
    this.bullQueues.clear();
    if (this.redis) {
      await this.redis.quit();
      this.redis = null;
    }
  }
}

export const queueManager = new QueueManager();

import express from "express";
import { z } from "zod";
import { createLogger, failureInjectionSchema, loadEnv } from "@causalloop/shared";
import { executeIsolatedReplay, executeRegressionTestPair } from "./executor.js";

const logger = createLogger("replay-runner");

const executeReplayBodySchema = z.object({
  appPath: z.string().min(1),
  requests: z
    .array(
      z.object({
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        path: z.string().min(1),
        headers: z.record(z.string()).optional(),
        body: z.unknown().optional(),
        expectedStatus: z.number().int().optional(),
      })
    )
    .min(1),
  failureInjections: z.array(failureInjectionSchema).default([]),
  envOverrides: z.record(z.string()).optional(),
  seed: z.number().int().optional(),
  fixedTimestampIso: z.string().optional(),
  timeoutMs: z.number().int().min(500).max(60_000).default(15_000),
});

const executeTestBodySchema = z.object({
  fileName: z.string().min(1),
  code: z.string().min(10),
  targetMode: z.enum(["original", "patched", "both"]).default("both"),
  originalPath: z.string().min(1),
  patchedPath: z.string().optional(),
});

export function createReplayRunnerApp() {
  const env = loadEnv();
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", mode: env.REPLAY_ISOLATION_MODE });
  });

  app.use((req, res, next) => {
    const token = req.header("x-replay-token");
    if (!token || token !== env.REPLAY_INTERNAL_TOKEN) {
      res.status(401).json({ error: "Unauthorized replay runner access" });
      return;
    }
    next();
  });

  app.post("/execute-replay", async (req, res) => {
    try {
      const body = executeReplayBodySchema.parse(req.body);
      const result = await executeIsolatedReplay(body);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Replay execution error",
      });
    }
  });

  app.post("/execute-test", async (req, res) => {
    try {
      const body = executeTestBodySchema.parse(req.body);
      const result = await executeRegressionTestPair(body);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Test execution error",
      });
    }
  });

  return app;
}

if (process.argv[1] && process.argv[1].endsWith("index.ts") || process.argv[1]?.endsWith("index.js")) {
  const env = loadEnv();
  const app = createReplayRunnerApp();
  app.listen(env.REPLAY_RUNNER_PORT, () => {
    logger.info("Replay Runner service listening", { port: env.REPLAY_RUNNER_PORT });
  });
}

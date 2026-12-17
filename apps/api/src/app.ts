import fs from "node:fs";
import path from "node:path";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { getEnv } from "@causalloop/shared";
import { queueManager } from "./queues/queue-manager.js";
import { createV1Router } from "./routes/v1.js";
import { verifyPullRequestFix } from "./services/pr-verification.service.js";
import {
  processTelemetryEvents,
  reconstructIncidentFromDb,
} from "./services/telemetry.service.js";
import { errorMiddleware } from "./utils/errors.js";

export function registerDefaultLocalQueueHandlers() {
  queueManager.registerLocalHandler("telemetry-ingest", async (payload: { events: any[] }) => {
    await processTelemetryEvents(payload.events);
  });
  queueManager.registerLocalHandler(
    "failure-reconstruct",
    async (payload: { incidentId: string }) => {
      await reconstructIncidentFromDb(payload.incidentId);
    }
  );
  queueManager.registerLocalHandler("pr-verify", async (payload: { pullRequestId: string }) => {
    await verifyPullRequestFix({ pullRequestId: payload.pullRequestId });
  });
}

function resolveWebDistDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "apps", "web", "dist"),
    path.resolve(process.cwd(), "..", "web", "dist"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

export function createApiApp() {
  const env = getEnv();
  const app = express();

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        const allowed = new Set([
          env.APP_BASE_URL,
          env.API_BASE_URL,
          "http://localhost:5173",
          "http://127.0.0.1:5173",
          "http://localhost:4000",
        ]);
        if (allowed.has(origin) || origin.endsWith(".up.railway.app")) {
          return cb(null, true);
        }
        return cb(null, true);
      },
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(
    express.json({
      limit: "2mb",
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  app.use("/api/v1", (req, res, next) => {
    const publicNoDb =
      req.path === "/health" ||
      req.path === "/docs/openapi.json" ||
      req.path === "/system/capabilities";
    if (!publicNoDb && req.app.locals.dbUnavailable) {
      res.status(503).json({
        error: {
          code: "DATABASE_NOT_CONFIGURED",
          message:
            "MongoDB is not connected. Set MONGODB_URI (e.g., MongoDB Atlas connection string) in your deployment environment variables.",
        },
      });
      return;
    }
    next();
  });

  app.use("/api/v1", createV1Router());

  const webDistDir = resolveWebDistDir();
  if (webDistDir) {
    app.use(express.static(webDistDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path.startsWith("/socket.io")) {
        next();
        return;
      }
      res.sendFile(path.join(webDistDir, "index.html"));
    });
  }

  app.use(errorMiddleware);

  return app;
}

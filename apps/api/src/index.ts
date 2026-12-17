import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import mongoose from "mongoose";
import { Server as SocketIOServer } from "socket.io";
import { createLogger, loadEnv } from "@causalloop/shared";
import { createApiApp, registerDefaultLocalQueueHandlers } from "./app.js";
import { queueManager } from "./queues/queue-manager.js";
import { setRealtimeBroadcaster } from "./services/telemetry.service.js";

const logger = createLogger("api-server");

function maybeStartOutOfProcessReplayRunner() {
  if (process.env.EMBEDDED_REPLAY_RUNNER !== "true") return;
  const candidates = [
    path.resolve(process.cwd(), "apps", "replay-runner", "dist", "index.js"),
    path.resolve(process.cwd(), "..", "replay-runner", "dist", "index.js"),
  ];
  const entry = candidates.find((p) => fs.existsSync(p));
  if (!entry) {
    logger.warn("EMBEDDED_REPLAY_RUNNER=true but built replay-runner entry not found");
    return;
  }
  const child = spawn(process.execPath, [entry], {
    stdio: "inherit",
    env: { ...process.env },
  });
  child.on("exit", (code) => {
    logger.warn("Replay-runner child process exited", { code });
  });
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  process.on("SIGINT", () => child.kill("SIGINT"));
  logger.info("Started isolated replay-runner child process", { entry });
}

async function main() {
  const env = loadEnv();
  maybeStartOutOfProcessReplayRunner();

  await mongoose.connect(env.MONGODB_URI);
  logger.info("Connected to MongoDB");

  await queueManager.init();
  registerDefaultLocalQueueHandlers();

  const app = createApiApp();
  const server = http.createServer(app);

  const io = new SocketIOServer(server, {
    cors: {
      origin: true,
      credentials: true,
    },
  });

  io.on("connection", (socket) => {
    socket.on("subscribe:project", (projectId: string) => {
      if (typeof projectId === "string" && projectId.length > 0) {
        void socket.join(`project:${projectId}`);
      }
    });
  });

  setRealtimeBroadcaster((room, event, data) => {
    io.to(room).emit(event, data);
  });

  server.listen(env.PORT, "0.0.0.0", () => {
    logger.info("CausalLoop API server listening", {
      port: env.PORT,
      queueDriver: queueManager.getDriver(),
    });
  });
}

main().catch((err) => {
  logger.error("Failed to start API server", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});

import http from "node:http";
import path from "node:path";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitHubSignature } from "@causalloop/security";
import { loadEnv } from "@causalloop/shared";
import { createApiApp, registerDefaultLocalQueueHandlers } from "../src/app.js";
import { queueManager } from "../src/queues/queue-manager.js";
import { createReplayRunnerApp } from "../../replay-runner/src/index.js";

let mongoServer: MongoMemoryServer;
let replayServer: http.Server;
let replayPort: number;
const sampleAppDir = path.resolve(process.cwd(), "../../sample-app");
const samplePatchedDir = path.resolve(process.cwd(), "../../sample-app/patched");

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const replayApp = createReplayRunnerApp();
  replayServer = http.createServer(replayApp);
  await new Promise<void>((resolve) => replayServer.listen(0, "127.0.0.1", resolve));
  replayPort = (replayServer.address() as { port: number }).port;

  loadEnv({
    NODE_ENV: "test",
    MONGODB_URI: mongoServer.getUri(),
    QUEUE_DRIVER: "local",
    GITHUB_WEBHOOK_SECRET: "test-webhook-secret-12345",
    REPLAY_RUNNER_URL: `http://127.0.0.1:${replayPort}`,
    REPLAY_INTERNAL_TOKEN: "dev-replay-internal-token-change-32",
  });

  await mongoose.connect(mongoServer.getUri());
  await queueManager.init();
  registerDefaultLocalQueueHandlers();
}, 60_000);

afterAll(async () => {
  await queueManager.close();
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
  if (replayServer) await new Promise<void>((resolve) => replayServer.close(() => resolve()));
});

describe("CausalLoop API Integration, Security & E2E Flow", () => {
  it("executes full flow: register -> project -> repo AST -> telemetry -> timeline -> replay -> regression test -> PR verify, and enforces tenant isolation", async () => {
    const app = createApiApp();

    // 1. Register User A (Org A) and User B (Org B)
    const regA = await request(app)
      .post("/api/v1/auth/register")
      .send({
        name: "Alice Architect",
        email: "alice@causalloop.test",
        password: "Password123!",
        organizationName: "Alpha Engineering",
      })
      .expect(201);

    const tokenA = regA.body.accessToken as string;
    const refreshA = regA.body.refreshToken as string;
    const orgAId = regA.body.organization.id as string;

    const regB = await request(app)
      .post("/api/v1/auth/register")
      .send({
        name: "Bob Tenant",
        email: "bob@other.test",
        password: "Password123!",
        organizationName: "Beta Corp",
      })
      .expect(201);
    const tokenB = regB.body.accessToken as string;

    // 2. Refresh token rotation & reuse detection
    const rotated = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: refreshA })
      .expect(200);
    expect(rotated.body.accessToken).toBeTruthy();

    // Reusing old refresh token must fail with 401
    await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: refreshA })
      .expect(401);

    // Re-login cleanly
    const loginA = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "alice@causalloop.test", password: "Password123!" })
      .expect(200);
    const activeTokenA = loginA.body.accessToken as string;

    // 3. Create project in Org A
    const projRes = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({
        organizationId: orgAId,
        name: "Orders Platform",
        environment: "production",
      })
      .expect(201);

    const projectId = projRes.body._id as string;
    const ingestKey = projRes.body.ingestKey as string;
    expect(ingestKey).toMatch(/^cl_live_/);

    // Tenant isolation (IDOR) check: User B must receive 403 on User A's project
    await request(app)
      .get(`/api/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(403);

    // 4. Connect sample-app repository & run static TypeScript AST analysis
    const repoRes = await request(app)
      .post(`/api/v1/projects/${projectId}/repositories`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({
        fullName: "causalloop/sample-buggy-app",
        defaultBranch: "main",
        localPath: sampleAppDir,
        provider: "local",
      })
      .expect(201);

    expect(repoRes.body.analysis.fileCount).toBeGreaterThanOrEqual(2);
    expect(repoRes.body.analysis.routes.length).toBeGreaterThanOrEqual(5);
    const repositoryId = repoRes.body.repository._id as string;

    // 5. Ingest telemetry batch using project ingest key
    const traceId = "trace-db-timeout-1";
    const ingestRes = await request(app)
      .post("/api/v1/telemetry/batch?sync=true")
      .set("x-causalloop-key", ingestKey)
      .send({
        events: [
          {
            eventId: "ev-req-1",
            projectId,
            traceId,
            spanId: "span-http-1",
            service: "sample-orders-service",
            environment: "production",
            type: "http_request",
            timestamp: "2026-01-01T00:00:00.000Z",
            method: "POST",
            route: "/api/orders/query",
          },
          {
            eventId: "ev-db-err-1",
            projectId,
            traceId,
            spanId: "span-db-1",
            parentSpanId: "span-http-1",
            service: "sample-orders-service",
            environment: "production",
            type: "error",
            timestamp: "2026-01-01T00:00:05.000Z",
            durationMs: 5000,
            statusCode: 500,
            route: "/api/orders/query",
            errorName: "MongoNetworkTimeoutError",
            errorMessage: "connection timed out after 5000ms",
          },
        ],
      })
      .expect(202);

    expect(ingestRes.body.ingested).toBe(2);
    expect(ingestRes.body.incidentsCreated).toBe(1);

    // 6. Retrieve incident & deterministic reconstructed timeline
    const listInc = await request(app)
      .get(`/api/v1/projects/${projectId}/incidents`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .expect(200);
    expect(listInc.body.items).toHaveLength(1);
    const incidentId = listInc.body.items[0]._id as string;

    const timelineRes = await request(app)
      .get(`/api/v1/incidents/${incidentId}/timeline`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .expect(200);
    expect(timelineRes.body.completeness).toBe("complete");
    expect(timelineRes.body.failureBoundaries).toHaveLength(1);

    // Tenant isolation check on incident
    await request(app)
      .get(`/api/v1/incidents/${incidentId}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(403);

    // 7. Execute isolated deterministic replay comparing original vs patched
    const replayRes = await request(app)
      .post(`/api/v1/incidents/${incidentId}/replay`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({
        targetMode: "compare",
        localAppPath: sampleAppDir,
        patchedAppPath: samplePatchedDir,
        requests: [{ method: "POST", path: "/api/orders/query", expectedStatus: 503 }],
        failureInjections: [{ type: "db_timeout" }],
        timeoutMs: 12_000,
      })
      .expect(201);

    expect(replayRes.body.comparisonSummary.originalReproduced).toBe(true);
    expect(replayRes.body.comparisonSummary.patchedResolved).toBe(true);
    expect(replayRes.body.comparisonSummary.verdict).toBe("verified_fix");

    // 8. Generate regression test & execute against original (fails) and patched (passes)
    const genTest = await request(app)
      .post(`/api/v1/incidents/${incidentId}/generate-tests`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({ framework: "vitest", targetEndpoint: "/api/orders/query" })
      .expect(201);

    const testId = genTest.body._id as string;
    expect(genTest.body.syntaxValid).toBe(true);

    const execTest = await request(app)
      .post(`/api/v1/tests/${testId}/execute`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({ targetMode: "both", originalPath: sampleAppDir, patchedPath: samplePatchedDir })
      .expect(200);

    expect(execTest.body.validationStatus).toBe("validated");
    expect(execTest.body.executionHistory[0].originalPassed).toBe(false);
    expect(execTest.body.executionHistory[0].patchedPassed).toBe(true);

    // 9. GitHub Webhook HMAC validation & Pull Request verification
    const prPayload = JSON.stringify({
      action: "opened",
      repository: { full_name: "causalloop/sample-buggy-app" },
      pull_request: {
        number: 12,
        title: "Fix DB timeout handling in orders query",
        state: "open",
        user: { login: "alice" },
        head: { sha: "abc1234", ref: "fix/db-timeout" },
        base: { sha: "main" },
      },
      changed_files: ["src/app.ts"],
    });

    await request(app)
      .post("/api/v1/webhooks/github")
      .set("x-github-event", "pull_request")
      .set("x-hub-signature-256", "sha256=invalid")
      .set("Content-Type", "application/json")
      .send(prPayload)
      .expect(401);

    const validSig = createGitHubSignature(prPayload, "test-webhook-secret-12345");
    await request(app)
      .post("/api/v1/webhooks/github")
      .set("x-github-event", "pull_request")
      .set("x-hub-signature-256", validSig)
      .set("Content-Type", "application/json")
      .send(prPayload)
      .expect(202);

    // Give local async queue a brief tick or fetch PRs and verify directly
    const prsRes = await request(app)
      .get(`/api/v1/projects/${projectId}/pull-requests`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .expect(200);

    let prId = prsRes.body.items[0]?._id as string | undefined;
    if (!prId) {
      const createdPr = await request(app)
        .post(`/api/v1/projects/${projectId}/pull-requests`)
        .set("Authorization", `Bearer ${activeTokenA}`)
        .send({
          repositoryId,
          prNumber: 12,
          title: "Fix DB timeout handling",
          changedFiles: ["src/app.ts"],
        })
        .expect(201);
      prId = createdPr.body._id;
    }

    const reportRes = await request(app)
      .post(`/api/v1/pull-requests/${prId}/verify`)
      .set("Authorization", `Bearer ${activeTokenA}`)
      .send({ patchedAppPath: samplePatchedDir })
      .expect(200);

    expect(reportRes.body.summary.originalFailureReproduced).toBe(true);
    expect(reportRes.body.summary.patchedScenarioPassed).toBe(true);
    expect(reportRes.body.summary.regressionTestsPassed).toBe(true);
    expect(reportRes.body.markdownComment).toContain("CausalLoop AI Fix Verification Report");
  }, 90_000);
});

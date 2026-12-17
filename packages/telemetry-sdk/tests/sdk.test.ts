import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import type { TelemetryEventInput } from "@causalloop/shared";
import { CausalLoop } from "../src/index.js";

describe("@causalloop/node Telemetry SDK", () => {
  it("captures Express requests, redacts auth/cookies, correlates trace IDs, and captures errors", async () => {
    const captured: TelemetryEventInput[] = [];
    CausalLoop.init({
      projectId: "proj-sdk-test",
      service: "checkout-api",
      environment: "test",
      batchSize: 100,
      flushIntervalMs: 60_000,
      transport: async (events) => {
        captured.push(...events);
      },
    });

    const app = express();
    app.use(express.json());
    app.use(CausalLoop.expressMiddleware());

    app.post("/pay", (_req, res) => {
      CausalLoop.trackDatabaseOperation({
        dbSystem: "mongodb",
        operation: "insertOne",
        collection: "payments",
        durationMs: 12,
        success: true,
      });
      res.status(200).json({ ok: true });
    });

    app.get("/boom", () => {
      throw new Error("Simulated failure with token Bearer secret12345678901234567890");
    });

    app.use(CausalLoop.expressErrorMiddleware());
    app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: "Internal Server Error" });
    });

    await request(app)
      .post("/pay")
      .set("Authorization", "Bearer top-secret-token")
      .set("Cookie", "sid=abc123")
      .send({ password: "secret", amount: 50 })
      .expect(200);

    await request(app).get("/boom").expect(500);

    const flushResult = await CausalLoop.flush();
    expect(flushResult.sent).toBeGreaterThanOrEqual(5);

    const reqEvent = captured.find((e) => e.type === "http_request" && e.route === "/pay");
    expect(reqEvent).toBeDefined();
    const headers = reqEvent?.metadata?.headers as Record<string, unknown>;
    expect(headers.authorization).toBe("[REDACTED]");
    expect(headers.cookie).toBe("[REDACTED]");
    // Unrestricted request bodies are NOT captured by default
    expect(reqEvent?.metadata?.body).toBeUndefined();

    const dbEvent = captured.find((e) => e.type === "db_operation");
    expect(dbEvent?.traceId).toBe(reqEvent?.traceId);
    expect(dbEvent?.parentSpanId).toBe(reqEvent?.spanId);

    const errEvent = captured.find((e) => e.type === "error");
    expect(errEvent?.errorMessage).toContain("Bearer [REDACTED]");

    await CausalLoop.shutdown();
  });

  it("buffers events offline when transport fails and retries on next flush", async () => {
    let shouldFail = true;
    const delivered: TelemetryEventInput[] = [];

    CausalLoop.init({
      projectId: "proj-offline",
      service: "worker",
      maxRetries: 1,
      batchSize: 100,
      flushIntervalMs: 60_000,
      transport: async (events) => {
        if (shouldFail) throw new Error("Network unreachable");
        delivered.push(...events);
      },
    });

    CausalLoop.recordEvent({ type: "custom", metadata: { step: 1 } });
    const first = await CausalLoop.flush();
    expect(first.sent).toBe(0);
    expect(first.buffered).toBe(1);

    shouldFail = false;
    const second = await CausalLoop.flush();
    expect(second.sent).toBe(1);
    expect(second.buffered).toBe(0);
    expect(delivered).toHaveLength(1);

    await CausalLoop.shutdown();
  });
});

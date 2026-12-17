import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import {
  LocalObjectStorage,
  loadEnv,
  sanitizeLogMeta,
  telemetryBatchSchema,
} from "../src/index.js";

describe("Shared package", () => {
  it("validates environment config with defaults", () => {
    const env = loadEnv({ NODE_ENV: "test" });
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe("test");
  });

  it("rejects weak JWT secrets in production mode", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/Production mode requires/);
  });

  it("redacts sensitive keys in log metadata", () => {
    const cleaned = sanitizeLogMeta({
      password: "secret",
      nested: { authorization: "Bearer xyz", count: 3 },
    }) as { password: string; nested: { authorization: string; count: number } };
    expect(cleaned.password).toBe("[REDACTED]");
    expect(cleaned.nested.authorization).toBe("[REDACTED]");
    expect(cleaned.nested.count).toBe(3);
  });

  it("stores and retrieves objects safely and blocks path traversal", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "causalloop-store-"));
    const storage = new LocalObjectStorage(dir);
    await storage.putObject("traces/trace-1.json", JSON.stringify({ ok: true }));
    const fetched = await storage.getObject("traces/trace-1.json");
    expect(fetched?.toString("utf8")).toContain('"ok":true');

    await expect(storage.putObject("../escape.txt", "bad")).rejects.toThrow(/traversal/);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("validates telemetry batch schema", () => {
    const result = telemetryBatchSchema.safeParse({
      events: [
        {
          projectId: "proj-1",
          traceId: "trace-1",
          spanId: "span-1",
          service: "orders-api",
          environment: "production",
          type: "http_request",
          timestamp: new Date().toISOString(),
        },
      ],
    });
    expect(result.success).toBe(true);
  });
});

import path from "node:path";
import { describe, expect, it } from "vitest";
import { synthesizeRegressionTest } from "@causalloop/test-generator";
import { executeIsolatedReplay, executeRegressionTestPair } from "../src/executor.js";

const sampleOriginalDir = path.resolve(process.cwd(), "../../sample-app");
const samplePatchedDir = path.resolve(process.cwd(), "../../sample-app/patched");

describe("Isolated Replay Runner & Original-vs-Patched Verification", () => {
  it("reproduces DB timeout failure on original sample app and verifies fix on patched app", async () => {
    const orig = await executeIsolatedReplay({
      appPath: sampleOriginalDir,
      requests: [{ method: "POST", path: "/api/orders/query", expectedStatus: 503 }],
      failureInjections: [{ type: "db_timeout" }],
      timeoutMs: 12_000,
    });

    expect(orig.reproducedFailure).toBe(true);
    expect(orig.httpResponses[0]?.statusCode).toBe(500);

    const patched = await executeIsolatedReplay({
      appPath: samplePatchedDir,
      requests: [{ method: "POST", path: "/api/orders/query", expectedStatus: 503 }],
      failureInjections: [{ type: "db_timeout" }],
      timeoutMs: 12_000,
    });

    expect(patched.reproducedFailure).toBe(false);
    expect(patched.status).toBe("success");
    expect(patched.httpResponses[0]?.statusCode).toBe(503);
  }, 30_000);

  it("validates generated idempotency regression test fails on original and passes on patched", async () => {
    const candidate = synthesizeRegressionTest({
      incidentId: "inc-dup-pay",
      title: "Duplicate payment without idempotency",
      framework: "vitest",
      method: "POST",
      route: "/api/payments",
      failureCategory: "idempotency",
    });

    const result = await executeRegressionTestPair({
      fileName: candidate.fileName,
      code: candidate.code,
      targetMode: "both",
      originalPath: sampleOriginalDir,
      patchedPath: samplePatchedDir,
      timeoutMs: 25_000,
    });

    expect(result.originalPassed).toBe(false);
    expect(result.patchedPassed).toBe(true);
  }, 45_000);
});

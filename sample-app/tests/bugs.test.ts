import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp as createOriginalApp } from "../src/app.js";
import { createApp as createPatchedApp } from "../patched/src/app.js";

describe("Sample Buggy App vs Patched App (5 Controlled Bugs)", () => {
  it("Bug 1 (DB timeout): original fails with 500, patched degrades gracefully with 503", async () => {
    const orig = createOriginalApp({ enableTelemetry: false });
    const patched = createPatchedApp({ enableTelemetry: false });

    const r1 = await request(orig).post("/api/orders/query").send({ simulateTimeout: true });
    expect(r1.status).toBe(500);

    const r2 = await request(patched).post("/api/orders/query").send({ simulateTimeout: true });
    expect(r2.status).toBe(503);
    expect(r2.body.handledTimeout).toBe(true);
  });

  it("Bug 2 (Idempotency): original double-charges on identical key, patched deduplicates", async () => {
    const orig = createOriginalApp({ enableTelemetry: false });
    const patched = createPatchedApp({ enableTelemetry: false });

    await request(orig).post("/api/payments").set("Idempotency-Key", "k1").send({ orderId: "ord-1", amount: 50 });
    const o2 = await request(orig).post("/api/payments").set("Idempotency-Key", "k1").send({ orderId: "ord-1", amount: 50 });
    expect(o2.body.totalCharges).toBe(2);

    await request(patched).post("/api/payments").set("Idempotency-Key", "k1").send({ orderId: "ord-1", amount: 50 });
    const p2 = await request(patched).post("/api/payments").set("Idempotency-Key", "k1").send({ orderId: "ord-1", amount: 50 });
    expect(p2.body.duplicate).toBe(true);
    expect(p2.body.totalCharges).toBe(1);
  });

  it("Bug 3 (Race condition): original oversells stock under concurrent reserve, patched prevents double reserve", async () => {
    const orig = createOriginalApp({ enableTelemetry: false });
    const patched = createPatchedApp({ enableTelemetry: false });

    const origRes = await Promise.all([
      request(orig).post("/api/orders/reserve").send({ orderId: "ord-1" }),
      request(orig).post("/api/orders/reserve").send({ orderId: "ord-1" }),
    ]);
    expect(origRes.filter((r) => r.status === 200)).toHaveLength(2);

    const patchedRes = await Promise.all([
      request(patched).post("/api/orders/reserve").send({ orderId: "ord-1" }),
      request(patched).post("/api/orders/reserve").send({ orderId: "ord-1" }),
    ]);
    expect(patchedRes.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("Bug 4 (Contract mismatch): original omits invoiceId/totalCents, patched fulfills contract", async () => {
    const orig = createOriginalApp({ enableTelemetry: false });
    const patched = createPatchedApp({ enableTelemetry: false });

    const r1 = await request(orig).get("/api/invoices/inv-9");
    expect(r1.body.invoiceId).toBeUndefined();

    const r2 = await request(patched).get("/api/invoices/inv-9");
    expect(r2.body.invoiceId).toBe("inv-9");
    expect(typeof r2.body.totalCents).toBe("number");
  });

  it("Bug 5 (Retry storm on 4xx): original retries 5 times, patched fails fast in 1 attempt", async () => {
    const orig = createOriginalApp({ enableTelemetry: false });
    const patched = createPatchedApp({ enableTelemetry: false });

    const r1 = await request(orig).post("/api/webhooks/dispatch").send({ upstreamStatus: 400 });
    expect(r1.body.attempts).toBe(5);

    const r2 = await request(patched).post("/api/webhooks/dispatch").send({ upstreamStatus: 400 });
    expect(r2.status).toBe(400);
    expect(r2.body.attempts).toBe(1);
  });
});

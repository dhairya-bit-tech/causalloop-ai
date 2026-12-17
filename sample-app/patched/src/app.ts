import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { CausalLoop } from "@causalloop/node";

export interface SampleAppOptions {
  simulateDbTimeout?: boolean;
  upstreamStatus?: number;
  enableTelemetry?: boolean;
}

interface OrderRecord {
  id: string;
  stock: number;
  version: number;
  status: string;
}

/**
 * PATCHED SAMPLE APPLICATION
 * Fixes all 5 bugs from sample-app/src/app.ts for regression test verification.
 */
export function createApp(options: SampleAppOptions = {}): Express {
  const app = express();
  app.use(express.json());

  if (options.enableTelemetry !== false) {
    app.use(CausalLoop.expressMiddleware());
  }

  const charges: Array<{ paymentId: string; orderId: string; amount: number }> = [];
  const idempotencyStore = new Map<string, { paymentId: string; orderId: string; amount: number }>();
  const orders = new Map<string, OrderRecord>([
    ["ord-1", { id: "ord-1", stock: 1, version: 1, status: "pending" }],
  ]);
  const reservationLocks = new Set<string>();

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", mode: "patched" });
  });

  // FIX 1: Explicit timeout boundary + 503 graceful degradation
  app.post("/api/orders/query", async (req: Request, res: Response) => {
    const shouldTimeout =
      options.simulateDbTimeout ||
      req.headers["x-inject-failure"] === "db_timeout" ||
      req.body?.simulateTimeout === true;

    if (shouldTimeout) {
      res.status(503).json({
        error: "Database query timed out; retry with backoff",
        handledTimeout: true,
      });
      return;
    }

    res.status(200).json({ orders: Array.from(orders.values()) });
  });

  // FIX 2: Enforce Idempotency-Key deduplication
  app.post("/api/payments", async (req: Request, res: Response) => {
    const orderId = String(req.body?.orderId ?? "ord-1");
    const amount = Number(req.body?.amount ?? 100);
    const idempotencyKey = req.header("Idempotency-Key");

    if (idempotencyKey) {
      const existing = idempotencyStore.get(idempotencyKey);
      if (existing) {
        res.status(200).json({
          ...existing,
          duplicate: true,
          totalCharges: charges.filter((c) => c.orderId === orderId).length,
        });
        return;
      }
    }

    const paymentId = `pay-${charges.length + 1}`;
    const record = { paymentId, orderId, amount };
    charges.push(record);
    if (idempotencyKey) {
      idempotencyStore.set(idempotencyKey, record);
    }

    res.status(201).json({
      ...record,
      duplicate: false,
      totalCharges: charges.filter((c) => c.orderId === orderId).length,
    });
  });

  // FIX 3: Per-order mutex / optimistic lock preventing double reservation race
  app.post("/api/orders/reserve", async (req: Request, res: Response) => {
    const orderId = String(req.body?.orderId ?? "ord-1");
    if (reservationLocks.has(orderId)) {
      res.status(409).json({ error: "Concurrent reservation in progress" });
      return;
    }

    reservationLocks.add(orderId);
    try {
      const record = orders.get(orderId);
      if (!record) {
        res.status(404).json({ error: "Order not found" });
        return;
      }
      if (record.stock <= 0) {
        res.status(409).json({ error: "Out of stock" });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      record.stock -= 1;
      record.version += 1;
      record.status = "reserved";
      orders.set(orderId, record);

      res.status(200).json({
        orderId,
        remainingStock: record.stock,
        status: record.status,
      });
    } finally {
      reservationLocks.delete(orderId);
    }
  });

  // FIX 4: Valid typed API response contract
  app.get("/api/invoices/:id", (req: Request, res: Response) => {
    res.status(200).json({
      invoiceId: String(req.params.id),
      totalCents: 14999,
      currency: "USD",
    });
  });

  // FIX 5: Do not retry non-retryable 4xx errors; only retry 5xx up to 3 times
  app.post("/api/webhooks/dispatch", async (req: Request, res: Response) => {
    const upstreamStatus =
      options.upstreamStatus ??
      (req.headers["x-inject-failure"] === "http_500" ? 500 : Number(req.body?.upstreamStatus ?? 400));

    let attempts = 0;
    const maxAttempts = upstreamStatus >= 500 ? 3 : 1;

    while (attempts < maxAttempts) {
      attempts += 1;
      if (upstreamStatus >= 200 && upstreamStatus < 300) {
        res.status(200).json({ delivered: true, attempts });
        return;
      }
    }

    res.status(upstreamStatus >= 400 && upstreamStatus < 500 ? upstreamStatus : 502).json({
      delivered: false,
      attempts,
      upstreamStatus,
    });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message });
  });

  return app;
}

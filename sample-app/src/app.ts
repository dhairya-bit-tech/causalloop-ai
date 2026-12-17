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
 * ORIGINAL BUGGY SAMPLE APPLICATION
 * Intentionally contains 5 controlled, reproducible production bugs for CausalLoop verification.
 */
export function createApp(options: SampleAppOptions = {}): Express {
  const app = express();
  app.use(express.json());

  if (options.enableTelemetry !== false) {
    app.use(CausalLoop.expressMiddleware());
  }

  const charges: Array<{ paymentId: string; orderId: string; amount: number }> = [];
  const orders = new Map<string, OrderRecord>([
    ["ord-1", { id: "ord-1", stock: 1, version: 1, status: "pending" }],
  ]);

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", mode: "original-buggy" });
  });

  // BUG 1: Database timeout handling failure (unhandled rejection / uncaught 500 without timeout guard)
  app.post("/api/orders/query", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const shouldTimeout =
        options.simulateDbTimeout ||
        req.headers["x-inject-failure"] === "db_timeout" ||
        req.body?.simulateTimeout === true;

      if (shouldTimeout) {
        CausalLoop.trackDatabaseOperation({
          dbSystem: "mongodb",
          operation: "find",
          collection: "orders",
          durationMs: 5000,
          success: false,
          error: new Error("MongoNetworkTimeoutError: connection timed out after 5000ms"),
        });
        // BUG: Throws unhandled internal DB error directly -> crashes / returns raw 500
        throw new Error("MongoNetworkTimeoutError: connection timed out after 5000ms");
      }

      CausalLoop.trackDatabaseOperation({
        dbSystem: "mongodb",
        operation: "find",
        collection: "orders",
        durationMs: 8,
        success: true,
      });
      res.status(200).json({ orders: Array.from(orders.values()) });
    } catch (err) {
      next(err);
    }
  });

  // BUG 2: Duplicate payment processing due to missing Idempotency-Key deduplication
  app.post("/api/payments", async (req: Request, res: Response) => {
    const orderId = String(req.body?.orderId ?? "ord-1");
    const amount = Number(req.body?.amount ?? 100);
    // BUG: Ignores req.headers["idempotency-key"] and creates a duplicate charge every time
    const paymentId = `pay-${charges.length + 1}`;
    charges.push({ paymentId, orderId, amount });

    CausalLoop.trackDatabaseOperation({
      dbSystem: "mongodb",
      operation: "insertOne",
      collection: "payments",
      durationMs: 11,
      success: true,
    });

    res.status(201).json({
      paymentId,
      orderId,
      amount,
      duplicate: false,
      totalCharges: charges.filter((c) => c.orderId === orderId).length,
    });
  });

  // BUG 3: Race condition in order inventory updates (non-atomic read-modify-write across await)
  app.post("/api/orders/reserve", async (req: Request, res: Response) => {
    const orderId = String(req.body?.orderId ?? "ord-1");
    const record = orders.get(orderId);
    if (!record) {
      res.status(404).json({ error: "Order not found" });
      return;
    }

    // Read before async yield
    const currentStock = record.stock;
    if (currentStock <= 0) {
      res.status(409).json({ error: "Out of stock" });
      return;
    }

    // Async gap triggers race condition for concurrent callers
    await new Promise((resolve) => setTimeout(resolve, 25));

    record.stock = currentStock - 1;
    record.status = "reserved";
    orders.set(orderId, record);

    res.status(200).json({
      orderId,
      remainingStock: record.stock,
      status: record.status,
    });
  });

  // BUG 4: Invalid API response contract (returns totalAmount as string & missing invoiceId)
  app.get("/api/invoices/:id", (req: Request, res: Response) => {
    res.status(200).json({
      id: req.params.id,
      // BUG: Contract expects invoiceId (string) and totalCents (number)
      totalAmount: "149.99",
      currency: "USD",
    });
  });

  // BUG 5: Incorrect retry behavior (retries non-retryable 400 client errors in a tight loop)
  app.post("/api/webhooks/dispatch", async (req: Request, res: Response) => {
    const upstreamStatus =
      options.upstreamStatus ??
      (req.headers["x-inject-failure"] === "http_500" ? 500 : Number(req.body?.upstreamStatus ?? 400));

    let attempts = 0;
    const maxAttempts = 5;
    // BUG: Retries even on 400 Bad Request, amplifying load and returning wrong status
    while (attempts < maxAttempts) {
      attempts += 1;
      if (upstreamStatus >= 200 && upstreamStatus < 300) {
        res.status(200).json({ delivered: true, attempts });
        return;
      }
    }

    CausalLoop.recordEvent({
      type: "external_call",
      statusCode: upstreamStatus,
      route: "/api/webhooks/dispatch",
      errorMessage: `Retry storm exhausted ${attempts} attempts on status ${upstreamStatus}`,
    });

    res.status(502).json({
      delivered: false,
      attempts,
      upstreamStatus,
    });
  });

  if (options.enableTelemetry !== false) {
    app.use(CausalLoop.expressErrorMiddleware());
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({
      error: err.message,
      handledTimeout: false,
    });
  });

  return app;
}

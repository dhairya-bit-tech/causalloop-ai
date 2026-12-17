# CausalLoop AI — Demo Walkthrough & Verification Guide

This walkthrough demonstrates the complete end-to-end CausalLoop workflow against the standalone buggy sample Express application (`sample-app/`) and its patched counterpart (`sample-app/patched/`).

## Included Reproducible Production Bugs (`sample-app/src/app.ts`)

1. **Database Timeout Handling Failure** (`POST /api/orders/query`): Uncaught `MongoNetworkTimeoutError` leaks as HTTP `500` instead of graceful `503` timeout degradation.
2. **Duplicate Payment Processing** (`POST /api/payments`): Ignores `Idempotency-Key` header and creates duplicate charges on retries.
3. **Order Reservation Race Condition** (`POST /api/orders/reserve`): Non-atomic read-modify-write across an `await` allows concurrent requests to oversell `stock: 1`.
4. **Invalid API Response Contract** (`GET /api/invoices/:id`): Returns `totalAmount` as string and omits `invoiceId` and `totalCents`.
5. **Retry Storm on 4xx** (`POST /api/webhooks/dispatch`): Retries non-retryable `400` client responses 5 times instead of failing fast.

## Running the Automated End-to-End Demo Script

Make sure MongoDB, the CausalLoop API (`:4000`), and Replay Runner (`:4001`) are running (or run `npm run dev`), then execute:

```bash
npm run sample:demo
```

The script (`infrastructure/scripts/run-demo.ts`) will:
1. Register a demo user and organization.
2. Create a project and retrieve its `ingestKey`.
3. Connect `sample-app` and run TypeScript Compiler API AST analysis.
4. Send real telemetry from `sample-app` using `@causalloop/node` while triggering the bugs.
5. Fetch the reconstructed incident timeline and causal graph.
6. Run isolated replay comparing `sample-app` (original) vs `sample-app/patched` (fixed).
7. Generate a regression test, execute it against both original (fails) and patched (passes), and mark the test `validated`.
8. Trigger Pull Request verification and print the resulting Markdown verification report.

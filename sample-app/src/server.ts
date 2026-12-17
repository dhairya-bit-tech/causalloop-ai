import { CausalLoop } from "@causalloop/node";
import { createApp } from "./app.js";

const projectId = process.env.CAUSALLOOP_PROJECT_ID || "sample-project";
const endpoint = process.env.CAUSALLOOP_INGEST_URL || "http://localhost:4000/api/v1/telemetry/batch";
const port = Number(process.env.SAMPLE_APP_PORT || 4050);

CausalLoop.init({
  projectId,
  endpoint,
  service: "sample-orders-service",
  version: "1.0.0-buggy",
  environment: process.env.NODE_ENV || "development",
  captureErrors: true,
  captureRequests: true,
  batchSize: 5,
  flushIntervalMs: 1000,
});

const app = createApp();
app.listen(port, () => {
  console.log(JSON.stringify({ service: "sample-orders-service", port, mode: "original-buggy" }));
});

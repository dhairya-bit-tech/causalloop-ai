import type { Config } from "@netlify/functions";
import mongoose from "mongoose";
import serverless from "serverless-http";
import { loadEnv } from "@causalloop/shared";
import { createApiApp, registerDefaultLocalQueueHandlers } from "../../apps/api/src/app.js";
import { queueManager } from "../../apps/api/src/queues/queue-manager.js";

let appInstance: ReturnType<typeof createApiApp> | null = null;
let handlerFn: ReturnType<typeof serverless> | null = null;
let queueInitialized = false;

async function ensureInit() {
  loadEnv({
    QUEUE_DRIVER: "local",
    REPLAY_ISOLATION_MODE: "subprocess",
  });

  if (!appInstance) {
    appInstance = createApiApp();
  }

  const mongoUri = process.env.MONGODB_URI;
  if (mongoUri && !mongoUri.includes("127.0.0.1") && !mongoUri.includes("localhost")) {
    if (mongoose.connection.readyState !== 1) {
      try {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
      } catch {
        // Handled dynamically below via readyState check
      }
    }
    appInstance.locals.dbUnavailable = mongoose.connection.readyState !== 1;
  } else {
    appInstance.locals.dbUnavailable = true;
  }

  if (!queueInitialized) {
    await queueManager.init();
    registerDefaultLocalQueueHandlers();
    queueInitialized = true;
  }

  if (!handlerFn) {
    handlerFn = serverless(appInstance);
  }
  return handlerFn;
}

export default async (req: Request) => {
  const fn = await ensureInit();
  const url = new URL(req.url);
  const body =
    req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();

  const event = {
    httpMethod: req.method,
    path: url.pathname,
    rawUrl: req.url,
    rawQuery: url.search.replace(/^\?/, ""),
    queryStringParameters: Object.fromEntries(url.searchParams.entries()),
    headers: Object.fromEntries(req.headers.entries()),
    body: body ?? null,
    isBase64Encoded: false,
  };

  const result = (await fn(event as any, {} as any)) as {
    statusCode?: number;
    headers?: Record<string, string | number | boolean>;
    multiValueHeaders?: Record<string, Array<string | number | boolean>>;
    body?: string;
    isBase64Encoded?: boolean;
  };

  const headers = new Headers();
  if (result.headers) {
    for (const [k, v] of Object.entries(result.headers)) {
      headers.set(k, String(v));
    }
  }
  if (result.multiValueHeaders) {
    for (const [k, arr] of Object.entries(result.multiValueHeaders)) {
      for (const v of arr) headers.append(k, String(v));
    }
  }

  const rawBody =
    result.isBase64Encoded && result.body
      ? Buffer.from(result.body, "base64")
      : (result.body ?? "");

  return new Response(rawBody, {
    status: result.statusCode ?? 200,
    headers,
  });
};

export const config: Config = {
  path: "/api/*",
};

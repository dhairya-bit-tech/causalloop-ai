import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import { redactHeaders, redactObject, redactString } from "@causalloop/security";
import type { TelemetryEventInput, TelemetryEventType } from "@causalloop/shared";
import type { NextFunction, Request, Response } from "express";

export interface CausalLoopConfig {
  projectId: string;
  endpoint?: string;
  apiKey?: string;
  service?: string;
  version?: string;
  environment?: string;
  captureErrors?: boolean;
  captureRequests?: boolean;
  captureRequestBody?: boolean;
  sampleRate?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  offlineBufferFile?: string;
  maxOfflineBufferSize?: number;
  transport?: (events: TelemetryEventInput[]) => Promise<void>;
}

interface TraceContextState {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
}

const traceStorage = new AsyncLocalStorage<TraceContextState>();

function randomId(bytes = 8): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function getActiveTraceContext(): TraceContextState {
  const local = traceStorage.getStore();
  if (local) return local;

  const activeSpan = otelTrace.getSpan(otelContext.active());
  if (activeSpan) {
    const spanCtx = activeSpan.spanContext();
    return {
      traceId: spanCtx.traceId,
      spanId: spanCtx.spanId,
    };
  }

  return {
    traceId: randomId(16),
    spanId: randomId(8),
  };
}

class CausalLoopClient {
  private config: Required<
    Omit<CausalLoopConfig, "apiKey" | "offlineBufferFile" | "transport">
  > & {
    apiKey?: string;
    offlineBufferFile?: string;
    transport?: (events: TelemetryEventInput[]) => Promise<void>;
  } | null = null;

  private queue: TelemetryEventInput[] = [];
  private offlineBuffer: TelemetryEventInput[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private hooksRegistered = false;

  init(config: CausalLoopConfig): void {
    this.config = {
      projectId: config.projectId,
      endpoint: config.endpoint ?? "http://localhost:4000/api/v1/telemetry/batch",
      apiKey: config.apiKey,
      service: config.service ?? "node-service",
      version: config.version ?? "1.0.0",
      environment: config.environment ?? process.env.NODE_ENV ?? "production",
      captureErrors: config.captureErrors ?? true,
      captureRequests: config.captureRequests ?? true,
      captureRequestBody: config.captureRequestBody ?? false,
      sampleRate: Math.min(1, Math.max(0, config.sampleRate ?? 1)),
      batchSize: Math.max(1, config.batchSize ?? 20),
      flushIntervalMs: Math.max(200, config.flushIntervalMs ?? 2000),
      maxRetries: Math.max(0, config.maxRetries ?? 3),
      offlineBufferFile: config.offlineBufferFile,
      maxOfflineBufferSize: config.maxOfflineBufferSize ?? 500,
      transport: config.transport,
    };

    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.config.flushIntervalMs);
    this.flushTimer.unref();

    if (this.config.captureErrors && !this.hooksRegistered) {
      this.hooksRegistered = true;
      process.on("uncaughtExceptionMonitor", (err) => {
        this.captureError(err, { mechanism: "uncaughtExceptionMonitor" });
      });
      process.on("unhandledRejection", (reason) => {
        const err = reason instanceof Error ? reason : new Error(String(reason));
        this.recordEvent({
          type: "unhandled_rejection",
          errorName: err.name,
          errorMessage: redactString(err.message),
          stackTrace: err.stack ? redactString(err.stack) : undefined,
        });
      });
    }
  }

  getTraceContext(): TraceContextState {
    return getActiveTraceContext();
  }

  runWithTrace<T>(ctx: Partial<TraceContextState>, fn: () => T): T {
    const parent = traceStorage.getStore();
    const next: TraceContextState = {
      traceId: ctx.traceId ?? parent?.traceId ?? randomId(16),
      spanId: ctx.spanId ?? randomId(8),
      parentSpanId: ctx.parentSpanId ?? parent?.spanId,
    };
    return traceStorage.run(next, fn);
  }

  recordEvent(
    partial: Omit<Partial<TelemetryEventInput>, "projectId" | "environment" | "service"> & {
      type: TelemetryEventType;
    }
  ): void {
    if (!this.config) return;
    if (this.config.sampleRate < 1 && Math.random() > this.config.sampleRate) {
      return;
    }
    const traceCtx = getActiveTraceContext();
    const sanitizedMeta = partial.metadata
      ? (redactObject(partial.metadata) as Record<string, unknown>)
      : undefined;

    const event: TelemetryEventInput = {
      eventId: partial.eventId ?? randomId(12),
      projectId: this.config.projectId,
      traceId: partial.traceId ?? traceCtx.traceId,
      spanId: partial.spanId ?? traceCtx.spanId,
      parentSpanId: partial.parentSpanId ?? traceCtx.parentSpanId,
      service: this.config.service,
      version: this.config.version,
      environment: this.config.environment,
      type: partial.type,
      timestamp: partial.timestamp ?? new Date().toISOString(),
      durationMs: partial.durationMs,
      statusCode: partial.statusCode,
      method: partial.method,
      route: partial.route,
      errorName: partial.errorName,
      errorMessage: partial.errorMessage ? redactString(partial.errorMessage) : undefined,
      stackTrace: partial.stackTrace ? redactString(partial.stackTrace) : undefined,
      dbSystem: partial.dbSystem,
      dbOperation: partial.dbOperation,
      dbCollection: partial.dbCollection,
      metadata: sanitizedMeta,
    };

    this.queue.push(event);
    if (this.queue.length >= this.config.batchSize) {
      void this.flush();
    }
  }

  captureError(error: unknown, metadata?: Record<string, unknown>): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.recordEvent({
      type: "error",
      errorName: err.name,
      errorMessage: redactString(err.message),
      stackTrace: err.stack ? redactString(err.stack) : undefined,
      metadata,
    });
  }

  trackDatabaseOperation(params: {
    dbSystem: string;
    operation: string;
    collection?: string;
    durationMs: number;
    success: boolean;
    error?: unknown;
  }): void {
    const childSpanId = randomId(8);
    const parent = getActiveTraceContext();
    this.recordEvent({
      type: "db_operation",
      traceId: parent.traceId,
      spanId: childSpanId,
      parentSpanId: parent.spanId,
      dbSystem: params.dbSystem,
      dbOperation: params.operation,
      dbCollection: params.collection,
      durationMs: params.durationMs,
      statusCode: params.success ? 200 : 500,
      errorName: params.error instanceof Error ? params.error.name : undefined,
      errorMessage:
        params.error instanceof Error
          ? params.error.message
          : params.error
            ? String(params.error)
            : undefined,
    });
  }

  expressMiddleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!this.config || !this.config.captureRequests) {
        next();
        return;
      }

      const incomingTraceId =
        (req.headers["x-trace-id"] as string | undefined) ?? randomId(16);
      const incomingParentSpanId = req.headers["x-span-id"] as string | undefined;
      const requestSpanId = randomId(8);
      const startedAt = performance.now();

      res.setHeader("x-trace-id", incomingTraceId);

      traceStorage.run(
        {
          traceId: incomingTraceId,
          spanId: requestSpanId,
          parentSpanId: incomingParentSpanId,
        },
        () => {
          const safeHeaders = redactHeaders(
            req.headers as Record<string, string | string[] | undefined>
          );
          const metadata: Record<string, unknown> = {
            headers: safeHeaders,
            query: redactObject(req.query),
          };
          // Never capture unrestricted request bodies by default
          if (this.config?.captureRequestBody && req.body && typeof req.body === "object") {
            metadata.body = redactObject(req.body);
          }

          this.recordEvent({
            type: "http_request",
            traceId: incomingTraceId,
            spanId: requestSpanId,
            parentSpanId: incomingParentSpanId,
            method: req.method,
            route: req.originalUrl || req.url,
            metadata,
          });

          res.on("finish", () => {
            const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
            this.recordEvent({
              type: "http_response",
              traceId: incomingTraceId,
              spanId: `${requestSpanId}-res`,
              parentSpanId: requestSpanId,
              method: req.method,
              route: req.route?.path ?? req.originalUrl ?? req.url,
              statusCode: res.statusCode,
              durationMs,
            });
          });

          next();
        }
      );
    };
  }

  expressErrorMiddleware() {
    return (err: unknown, req: Request, _res: Response, next: NextFunction): void => {
      if (this.config?.captureErrors) {
        this.captureError(err, {
          method: req.method,
          route: req.originalUrl || req.url,
        });
      }
      next(err);
    };
  }

  private async sendWithRetry(batch: TelemetryEventInput[]): Promise<void> {
    if (!this.config) return;
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= this.config.maxRetries) {
      try {
        if (this.config.transport) {
          await this.config.transport(batch);
          return;
        }
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        if (this.config.apiKey) {
          headers["x-causalloop-key"] = this.config.apiKey;
        }
        const res = await fetch(this.config.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({ events: batch }),
        });
        if (!res.ok) {
          throw new Error(`Telemetry ingestion returned HTTP ${res.status}`);
        }
        return;
      } catch (err) {
        lastError = err;
        attempt += 1;
        if (attempt <= this.config.maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
        }
      }
    }
    throw lastError;
  }

  private async persistOfflineBuffer(events: TelemetryEventInput[]): Promise<void> {
    if (!this.config) return;
    const combined = [...this.offlineBuffer, ...events];
    this.offlineBuffer = combined.slice(-this.config.maxOfflineBufferSize);
    if (this.config.offlineBufferFile) {
      try {
        await fs.mkdir(path.dirname(this.config.offlineBufferFile), { recursive: true });
        await fs.writeFile(
          this.config.offlineBufferFile,
          JSON.stringify(this.offlineBuffer),
          "utf8"
        );
      } catch {
        // Ignore disk errors in SDK buffer
      }
    }
  }

  async flush(): Promise<{ sent: number; buffered: number }> {
    if (!this.config || this.isFlushing) {
      return { sent: 0, buffered: this.offlineBuffer.length + this.queue.length };
    }
    if (this.queue.length === 0 && this.offlineBuffer.length === 0) {
      return { sent: 0, buffered: 0 };
    }

    this.isFlushing = true;
    const toSend = [...this.offlineBuffer, ...this.queue];
    this.offlineBuffer = [];
    this.queue = [];

    try {
      await this.sendWithRetry(toSend);
      if (this.config.offlineBufferFile) {
        await fs.rm(this.config.offlineBufferFile, { force: true }).catch(() => undefined);
      }
      return { sent: toSend.length, buffered: 0 };
    } catch {
      await this.persistOfflineBuffer(toSend);
      return { sent: 0, buffered: this.offlineBuffer.length };
    } finally {
      this.isFlushing = false;
    }
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  getQueueLength(): number {
    return this.queue.length + this.offlineBuffer.length;
  }
}

export const CausalLoop = new CausalLoopClient();

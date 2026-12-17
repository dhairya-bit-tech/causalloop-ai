export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /^(password|pass|secret|token|authorization|cookie|set-cookie|api[_-]?key|access[_-]?key|secret[_-]?key|credit[_-]?card|card[_-]?number|cvv|ssn)$/i;

export function sanitizeLogMeta(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[MaxDepth]";
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: process.env.NODE_ENV === "production" ? undefined : value.stack,
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeLogMeta(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogMeta(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export interface StructuredLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): StructuredLogger;
}

export function createLogger(
  service: string,
  minLevel: LogLevel = (process.env.LOG_LEVEL as LogLevel) || "info",
  bindings: Record<string, unknown> = {}
): StructuredLogger {
  const effectiveMin = LEVEL_WEIGHT[minLevel] ?? LEVEL_WEIGHT.info;

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    if (LEVEL_WEIGHT[level] < effectiveMin) return;
    const record = {
      timestamp: new Date().toISOString(),
      level,
      service,
      message,
      ...(sanitizeLogMeta(bindings) as Record<string, unknown>),
      ...(meta ? (sanitizeLogMeta(meta) as Record<string, unknown>) : {}),
    };
    const serialized = JSON.stringify(record);
    if (level === "error") {
      console.error(serialized);
    } else if (level === "warn") {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
  };

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
    child: (extra) => createLogger(service, minLevel, { ...bindings, ...extra }),
  };
}

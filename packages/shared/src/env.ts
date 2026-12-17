import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  REPLAY_RUNNER_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  APP_BASE_URL: z.string().url().default("http://localhost:5173"),
  API_BASE_URL: z.string().url().default("http://localhost:4000"),
  MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/causalloop"),
  REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
  QUEUE_DRIVER: z.enum(["auto", "bullmq", "local"]).default("auto"),
  JWT_ACCESS_SECRET: z.string().min(16).default("dev-access-secret-change-in-production-32"),
  JWT_REFRESH_SECRET: z.string().min(16).default("dev-refresh-secret-change-in-production-32"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL: z.string().default("7d"),
  COOKIE_SECURE: z
    .string()
    .transform((v) => v === "true")
    .default("false"),
  GEMINI_API_KEY: z.string().optional().default(""),
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  GITHUB_CLIENT_ID: z.string().optional().default(""),
  GITHUB_CLIENT_SECRET: z.string().optional().default(""),
  GITHUB_OAUTH_CALLBACK_URL: z
    .string()
    .default("http://localhost:4000/api/v1/github/oauth/callback"),
  GITHUB_WEBHOOK_SECRET: z.string().optional().default(""),
  OBJECT_STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  OBJECT_STORAGE_LOCAL_DIR: z.string().default(".causalloop-storage"),
  OBJECT_STORAGE_ENDPOINT: z.string().optional().default(""),
  OBJECT_STORAGE_BUCKET: z.string().default("causalloop-artifacts"),
  OBJECT_STORAGE_ACCESS_KEY: z.string().optional().default(""),
  OBJECT_STORAGE_SECRET_KEY: z.string().optional().default(""),
  REPLAY_ISOLATION_MODE: z.enum(["auto", "docker", "subprocess"]).default("auto"),
  REPLAY_EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  REPLAY_MEMORY_LIMIT_MB: z.coerce.number().int().min(64).max(2048).default(256),
  REPLAY_CPU_LIMIT: z.coerce.number().min(0.1).max(4).default(0.5),
  REPLAY_RUNNER_URL: z.string().url().default("http://localhost:4001"),
  REPLAY_INTERNAL_TOKEN: z.string().min(16).default("dev-replay-internal-token-change-32"),
  TELEMETRY_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function loadEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.safeParse(merged);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  if (parsed.data.NODE_ENV === "production") {
    if (
      parsed.data.JWT_ACCESS_SECRET.includes("change-in-production") ||
      parsed.data.JWT_REFRESH_SECRET.includes("change-in-production")
    ) {
      throw new Error("Production mode requires strong non-default JWT secrets.");
    }
  }
  cachedEnv = parsed.data;
  return parsed.data;
}

export function getEnv(): AppEnv {
  return cachedEnv ?? loadEnv();
}

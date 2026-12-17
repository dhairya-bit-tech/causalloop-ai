import { z } from "zod";

export const organizationRoleSchema = z.enum(["owner", "admin", "developer", "viewer"]);

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().toLowerCase(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
    .regex(/[A-Z]/, "Password must contain an uppercase letter")
    .regex(/[a-z]/, "Password must contain a lowercase letter")
    .regex(/[0-9]/, "Password must contain a number"),
  organizationName: z.string().trim().min(2).max(100).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16),
  newPassword: registerSchema.shape.password,
});

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/)
    .min(2)
    .max(60)
    .optional(),
});

export const updateMemberRoleSchema = z.object({
  userId: z.string().min(1).optional(),
  email: z.string().trim().email().toLowerCase().optional(),
  role: organizationRoleSchema,
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  environment: z.string().trim().min(1).max(40).default("production"),
  retentionDays: z.number().int().min(1).max(365).default(30),
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
});

export const telemetryEventSchema = z.object({
  eventId: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(128),
  traceId: z.string().min(1).max(128),
  spanId: z.string().min(1).max(128),
  parentSpanId: z.string().min(1).max(128).optional(),
  service: z.string().trim().min(1).max(100),
  version: z.string().trim().max(64).optional(),
  environment: z.string().trim().min(1).max(40).default("production"),
  type: z.enum([
    "http_request",
    "http_response",
    "error",
    "unhandled_rejection",
    "db_operation",
    "external_call",
    "custom",
  ]),
  timestamp: z.string().datetime({ offset: true }).or(z.string().min(10)),
  durationMs: z.number().min(0).max(3_600_000).optional(),
  statusCode: z.number().int().min(100).max(599).optional(),
  method: z.string().max(16).optional(),
  route: z.string().max(512).optional(),
  errorName: z.string().max(200).optional(),
  errorMessage: z.string().max(2000).optional(),
  stackTrace: z.string().max(16000).optional(),
  dbSystem: z.string().max(64).optional(),
  dbOperation: z.string().max(64).optional(),
  dbCollection: z.string().max(128).optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const telemetryBatchSchema = z.object({
  events: z.array(telemetryEventSchema).min(1).max(500),
});

export const createHypothesisSchema = z.object({
  description: z.string().trim().min(5).max(2000),
  supportingEvidence: z.array(z.string()).default([]),
  contradictoryEvidence: z.array(z.string()).default([]),
  relevantFiles: z
    .array(
      z.object({
        file: z.string(),
        lineStart: z.number().int().min(1).optional(),
        lineEnd: z.number().int().min(1).optional(),
      })
    )
    .default([]),
  confidenceScore: z.number().min(0).max(1).default(0.5),
  proposedExperiment: z.string().trim().max(1000).default(""),
});

export const updateHypothesisSchema = z.object({
  status: z
    .enum(["proposed", "investigating", "supported", "reproduced", "refuted", "inconclusive"])
    .optional(),
  confidenceScore: z.number().min(0).max(1).optional(),
  supportingEvidence: z.array(z.string()).optional(),
  contradictoryEvidence: z.array(z.string()).optional(),
});

export const failureInjectionSchema = z.object({
  type: z.enum([
    "db_timeout",
    "network_delay",
    "http_500",
    "dependency_unavailable",
    "invalid_response",
    "request_timeout",
  ]),
  targetPattern: z.string().max(200).optional(),
  delayMs: z.number().int().min(0).max(30000).optional(),
  statusCode: z.number().int().min(400).max(599).optional(),
  probability: z.number().min(0).max(1).optional(),
  payload: z.unknown().optional(),
});

export const replayRequestSchema = z.object({
  commitSha: z.string().max(64).default("HEAD"),
  targetMode: z.enum(["original", "patched", "compare"]).default("original"),
  localAppPath: z.string().max(500).optional(),
  patchedAppPath: z.string().max(500).optional(),
  requests: z
    .array(
      z.object({
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        path: z.string().min(1).max(512),
        headers: z.record(z.string()).optional(),
        body: z.unknown().optional(),
        expectedStatus: z.number().int().min(100).max(599).optional(),
      })
    )
    .min(1)
    .max(50),
  failureInjections: z.array(failureInjectionSchema).default([]),
  envOverrides: z.record(z.string()).optional(),
  seed: z.number().int().optional(),
  fixedTimestampIso: z.string().optional(),
  timeoutMs: z.number().int().min(500).max(60000).default(15000),
});

export const generateTestSchema = z.object({
  framework: z.enum(["vitest", "jest", "supertest"]).default("vitest"),
  hypothesisId: z.string().optional(),
  scenarioId: z.string().optional(),
  targetEndpoint: z.string().optional(),
  useAi: z.boolean().default(true),
});

export const executeTestSchema = z.object({
  targetMode: z.enum(["original", "patched", "both"]).default("both"),
  originalPath: z.string().optional(),
  patchedPath: z.string().optional(),
  codeOverride: z.string().optional(),
});

export const connectRepositorySchema = z.object({
  fullName: z.string().trim().min(3).max(200),
  defaultBranch: z.string().trim().min(1).max(100).default("main"),
  localPath: z.string().trim().max(500).optional(),
  provider: z.enum(["github", "local"]).default("github"),
});

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

import express, { type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { verifyGitHubSignature } from "@causalloop/security";
import {
  connectRepositorySchema,
  createHypothesisSchema,
  createOrganizationSchema,
  createProjectSchema,
  executeTestSchema,
  forgotPasswordSchema,
  generateTestSchema,
  getEnv,
  loginSchema,
  paginationSchema,
  registerSchema,
  replayRequestSchema,
  resetPasswordSchema,
  telemetryBatchSchema,
  telemetryEventSchema,
  updateHypothesisSchema,
  updateMemberRoleSchema,
  updateProjectSchema,
} from "@causalloop/shared";
import { buildOpenApiSpec } from "../docs/openapi.js";
import {
  assertIncidentAccess,
  assertOrgAccess,
  assertProjectAccess,
  assertPullRequestAccess,
  assertRepositoryAccess,
  assertTestArtifactAccess,
  authenticate,
  type AuthenticatedRequest,
} from "../middleware/auth.js";
import {
  HypothesisModel,
  IncidentModel,
  ProjectModel,
  PullRequestModel,
  ReplayRunModel,
  TelemetryEventModel,
  TestArtifactModel,
  UserModel,
  VerificationReportModel,
} from "../models/index.js";
import { queueManager } from "../queues/queue-manager.js";
import {
  completePasswordReset,
  loginUser,
  logoutSession,
  registerUser,
  requestPasswordReset,
  rotateRefreshToken,
} from "../services/auth.service.js";
import {
  exchangeGitHubOAuthCode,
  fetchGitHubCommitsAndPrs,
  getGitHubOAuthUrl,
  getLatestRepositoryAnalysis,
  listAvailableGitHubRepositories,
  listProjectRepositories,
  runRepositoryAnalysis,
  connectRepository,
} from "../services/github.service.js";
import { runAiInvestigation } from "../services/investigation.service.js";
import {
  createOrganization,
  getOrganizationDetails,
  getOrganizationUsage,
  listAuditLogs,
  listUserOrganizations,
  upsertOrganizationMember,
} from "../services/organization.service.js";
import {
  upsertPullRequestFromWebhook,
  verifyPullRequestFix,
} from "../services/pr-verification.service.js";
import {
  createProject,
  deleteProject,
  listProjectsForUser,
  listProjectServices,
  updateProject,
} from "../services/project.service.js";
import { executeIncidentReplay } from "../services/replay.service.js";
import {
  processTelemetryEvents,
  reconstructIncidentFromDb,
} from "../services/telemetry.service.js";
import {
  executeTestArtifact,
  generateRegressionTestForIncident,
  updateTestArtifactCode,
} from "../services/test-artifact.service.js";
import { AppError, asyncHandler } from "../utils/errors.js";

function setRefreshCookie(res: Response, token: string) {
  const env = getEnv();
  res.cookie("causalloop_refresh", token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "lax",
    maxAge: 7 * 86_400_000,
    path: "/api/v1/auth",
  });
}

export function createV1Router() {
  const router = express.Router();

  const authLimiter = rateLimit({
    windowMs: 60_000,
    limit: process.env.NODE_ENV === "test" ? 1000 : 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });

  // ---------------------------------------------------------------------------
  // System & OpenAPI
  // ---------------------------------------------------------------------------
  router.get("/health", (_req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    res.json({
      status: dbReady ? "ok" : "degraded",
      databaseConnected: dbReady,
      queueDriver: queueManager.getDriver(),
      timestamp: new Date().toISOString(),
    });
  });

  router.get("/docs/openapi.json", (_req, res) => {
    const env = getEnv();
    res.json(buildOpenApiSpec(env.API_BASE_URL));
  });

  router.get("/system/capabilities", (_req, res) => {
    const env = getEnv();
    const dbReady = mongoose.connection.readyState === 1;
    res.json({
      databaseConnected: dbReady,
      databaseConfigured:
        Boolean(process.env.MONGODB_URI) && !env.MONGODB_URI.includes("127.0.0.1"),
      geminiConfigured: Boolean(env.GEMINI_API_KEY),
      geminiModel: env.GEMINI_MODEL,
      githubOAuthConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      githubWebhookConfigured: Boolean(env.GITHUB_WEBHOOK_SECRET),
      queueDriver: queueManager.getDriver(),
      objectStorageDriver: env.OBJECT_STORAGE_DRIVER,
      replayIsolationMode: env.REPLAY_ISOLATION_MODE,
    });
  });

  // ---------------------------------------------------------------------------
  // Authentication
  // ---------------------------------------------------------------------------
  router.post(
    "/auth/register",
    authLimiter,
    asyncHandler(async (req, res) => {
      const body = registerSchema.parse(req.body);
      const result = await registerUser(body);
      setRefreshCookie(res, result.refreshToken);
      res.status(201).json(result);
    })
  );

  router.post(
    "/auth/login",
    authLimiter,
    asyncHandler(async (req, res) => {
      const body = loginSchema.parse(req.body);
      const result = await loginUser(body);
      setRefreshCookie(res, result.refreshToken);
      res.json(result);
    })
  );

  router.post(
    "/auth/refresh",
    asyncHandler(async (req, res) => {
      const rawToken =
        (req.body?.refreshToken as string | undefined) ??
        (req.cookies?.causalloop_refresh as string | undefined);
      if (!rawToken) {
        throw new AppError(401, "NO_REFRESH_TOKEN", "Refresh token is required");
      }
      const tokens = await rotateRefreshToken(rawToken);
      setRefreshCookie(res, tokens.refreshToken);
      res.json(tokens);
    })
  );

  router.post(
    "/auth/logout",
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const rawToken =
        (req.body?.refreshToken as string | undefined) ??
        (req.cookies?.causalloop_refresh as string | undefined);
      await logoutSession(rawToken, req.user?.id);
      res.clearCookie("causalloop_refresh", { path: "/api/v1/auth" });
      res.json({ loggedOut: true });
    })
  );

  router.get(
    "/auth/me",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = await UserModel.findById(req.user!.id).lean();
      if (!user) throw new AppError(404, "USER_NOT_FOUND", "User not found");
      const organizations = await listUserOrganizations(req.user!.id);
      res.json({
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          githubUsername: user.githubUsername,
        },
        organizations,
      });
    })
  );

  router.post(
    "/auth/forgot-password",
    authLimiter,
    asyncHandler(async (req, res) => {
      const body = forgotPasswordSchema.parse(req.body);
      const result = await requestPasswordReset(body.email);
      res.json(result);
    })
  );

  router.post(
    "/auth/reset-password",
    authLimiter,
    asyncHandler(async (req, res) => {
      const body = resetPasswordSchema.parse(req.body);
      const result = await completePasswordReset(body.token, body.newPassword);
      res.json(result);
    })
  );

  // ---------------------------------------------------------------------------
  // Organizations
  // ---------------------------------------------------------------------------
  router.get(
    "/organizations",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const orgs = await listUserOrganizations(req.user!.id);
      res.json({ items: orgs });
    })
  );

  router.post(
    "/organizations",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const body = createOrganizationSchema.parse(req.body);
      const org = await createOrganization(req.user!.id, body.name, body.slug);
      res.status(201).json(org);
    })
  );

  router.get(
    "/organizations/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      await assertOrgAccess(req.user!.id, String(req.params.id), "viewer");
      const details = await getOrganizationDetails(String(req.params.id));
      res.json(details);
    })
  );

  router.patch(
    "/organizations/:id/members",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const orgId = String(req.params.id);
      await assertOrgAccess(req.user!.id, orgId, "admin");
      const body = updateMemberRoleSchema.parse(req.body);
      const member = await upsertOrganizationMember({
        organizationId: orgId,
        actorUserId: req.user!.id,
        targetUserId: body.userId,
        targetEmail: body.email,
        role: body.role,
      });
      res.json(member);
    })
  );

  router.get(
    "/organizations/:id/audit-logs",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const orgId = String(req.params.id);
      await assertOrgAccess(req.user!.id, orgId, "admin");
      const { page, limit } = paginationSchema.parse(req.query);
      const logs = await listAuditLogs(orgId, page, limit);
      res.json(logs);
    })
  );

  router.get(
    "/organizations/:id/usage",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const orgId = String(req.params.id);
      await assertOrgAccess(req.user!.id, orgId, "viewer");
      const usage = await getOrganizationUsage(orgId);
      res.json({ items: usage });
    })
  );

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------
  router.post(
    "/projects",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const body = createProjectSchema.parse(req.body);
      let orgId = req.body?.organizationId as string | undefined;
      if (!orgId) {
        const orgs = await listUserOrganizations(req.user!.id);
        if (orgs.length === 0) {
          throw new AppError(400, "NO_ORGANIZATION", "Create an organization first");
        }
        orgId = orgs[0]!.id;
      }
      await assertOrgAccess(req.user!.id, orgId, "developer");
      const project = await createProject({
        userId: req.user!.id,
        organizationId: orgId,
        ...body,
      });
      res.status(201).json(project);
    })
  );

  router.get(
    "/projects",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { page, limit } = paginationSchema.parse(req.query);
      const organizationId = req.query.organizationId as string | undefined;
      const result = await listProjectsForUser({
        userId: req.user!.id,
        organizationId,
        page,
        limit,
      });
      res.json(result);
    })
  );

  router.get(
    "/projects/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { project } = await assertProjectAccess(req.user!.id, String(req.params.id), "viewer");
      res.json(project.toObject());
    })
  );

  router.patch(
    "/projects/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "admin"
      );
      const body = updateProjectSchema.parse(req.body);
      const updated = await updateProject({
        projectId: String(req.params.id),
        organizationId,
        userId: req.user!.id,
        ...body,
      });
      res.json(updated);
    })
  );

  router.delete(
    "/projects/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "owner"
      );
      const result = await deleteProject({
        projectId: String(req.params.id),
        organizationId,
        userId: req.user!.id,
      });
      res.json(result);
    })
  );

  router.get(
    "/projects/:id/services",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await listProjectServices(String(req.params.id), organizationId);
      res.json({ items });
    })
  );

  router.post(
    "/projects/:id/seed-demo",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const projectId = String(req.params.id);
      const { organizationId } = await assertProjectAccess(req.user!.id, projectId, "developer");
      const traceId = `demo-trace-${Date.now()}`;
      const baseTime = Date.now();

      await processTelemetryEvents([
        {
          eventId: `demo-req-${baseTime}`,
          projectId,
          traceId,
          spanId: "span-gateway-1",
          service: "api-gateway (demo)",
          version: "1.0.0-buggy",
          environment: "production",
          type: "http_request",
          timestamp: new Date(baseTime).toISOString(),
          method: "POST",
          route: "/api/orders/query",
          durationMs: 5012,
        },
        {
          eventId: `demo-db-${baseTime}`,
          projectId,
          traceId,
          spanId: "span-orders-db-1",
          parentSpanId: "span-gateway-1",
          service: "orders-service (demo)",
          version: "1.0.0-buggy",
          environment: "production",
          type: "db_operation",
          timestamp: new Date(baseTime + 8).toISOString(),
          dbSystem: "mongodb",
          dbOperation: "find",
          dbCollection: "orders",
          durationMs: 5001,
          statusCode: 500,
        },
        {
          eventId: `demo-err-${baseTime}`,
          projectId,
          traceId,
          spanId: "span-orders-err-1",
          parentSpanId: "span-orders-db-1",
          service: "orders-service (demo)",
          version: "1.0.0-buggy",
          environment: "production",
          type: "error",
          timestamp: new Date(baseTime + 5010).toISOString(),
          durationMs: 5002,
          statusCode: 500,
          method: "POST",
          route: "/api/orders/query",
          errorName: "MongoNetworkTimeoutError",
          errorMessage: "[DEMO] MongoNetworkTimeoutError: connection timed out after 5000ms",
          stackTrace:
            "MongoNetworkTimeoutError: connection timed out after 5000ms\n    at queryOrders (sample-app/src/app.ts:46:15)\n    at Layer.handle [as handle_request] (express/lib/router/layer.js:95:5)",
        },
      ]);

      const incident = await IncidentModel.findOne({ projectId, traceIds: traceId });
      if (incident) {
        await reconstructIncidentFromDb(incident._id.toString());
        await HypothesisModel.create({
          organizationId,
          projectId,
          incidentId: incident._id,
          description:
            "[DEMO] Unhandled MongoNetworkTimeoutError in POST /api/orders/query leaks raw HTTP 500 instead of graceful 503 degradation.",
          supportingEvidence: [
            "Observed db_operation span-orders-db-1 durationMs=5001ms",
            "Observed error span-orders-err-1 HTTP 500 on /api/orders/query",
          ],
          contradictoryEvidence: [],
          relevantFiles: [{ file: "sample-app/src/app.ts", lineStart: 36, lineEnd: 56 }],
          confidenceScore: 0.91,
          proposedExperiment:
            "Replay POST /api/orders/query with db_timeout failure injection against original vs patched service.",
          status: "investigating",
          source: "human",
          grounded: true,
        });
        await generateRegressionTestForIncident({
          incidentId: incident._id.toString(),
          userId: req.user!.id,
          framework: "vitest",
          targetEndpoint: "/api/orders/query",
        });
      }

      res.status(201).json({
        seeded: true,
        incidentId: incident?._id.toString() ?? null,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // GitHub & Repositories
  // ---------------------------------------------------------------------------
  router.get(
    "/github/oauth/url",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      res.json(getGitHubOAuthUrl(req.user!.id));
    })
  );

  router.get(
    "/github/oauth/callback",
    asyncHandler(async (req, res) => {
      const code = String(req.query.code ?? "");
      const state = String(req.query.state ?? "");
      if (!code || !state) {
        throw new AppError(400, "INVALID_OAUTH_CALLBACK", "Missing code or state");
      }
      const result = await exchangeGitHubOAuthCode(code, state);
      res.json(result);
    })
  );

  router.get(
    "/github/repositories",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const result = await listAvailableGitHubRepositories(req.user!.id);
      res.json(result);
    })
  );

  router.get(
    "/projects/:id/repositories",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await listProjectRepositories(String(req.params.id), organizationId);
      res.json({ items });
    })
  );

  router.post(
    "/projects/:id/repositories",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const body = connectRepositorySchema.parse(req.body);
      const result = await connectRepository({
        userId: req.user!.id,
        organizationId,
        projectId: String(req.params.id),
        ...body,
      });
      res.status(201).json(result);
    })
  );

  router.get(
    "/repositories/:id/analysis",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertRepositoryAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const analysis = await getLatestRepositoryAnalysis(String(req.params.id), organizationId);
      res.json({ analysis });
    })
  );

  router.post(
    "/repositories/:id/analyze",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      await assertRepositoryAccess(req.user!.id, String(req.params.id), "developer");
      const analysis = await runRepositoryAnalysis(String(req.params.id), req.user!.id);
      res.json({ analysis });
    })
  );

  router.get(
    "/repositories/:id/commits",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      await assertRepositoryAccess(req.user!.id, String(req.params.id), "viewer");
      const data = await fetchGitHubCommitsAndPrs(String(req.params.id), req.user!.id);
      res.json(data);
    })
  );

  router.post(
    "/webhooks/github",
    asyncHandler(async (req: Request, res: Response) => {
      const env = getEnv();
      const signature = req.header("x-hub-signature-256");
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody ?? JSON.stringify(req.body);

      if (!env.GITHUB_WEBHOOK_SECRET) {
        throw new AppError(
          422,
          "WEBHOOK_SECRET_UNCONFIGURED",
          "GITHUB_WEBHOOK_SECRET is not configured"
        );
      }

      if (!verifyGitHubSignature(rawBody, signature, env.GITHUB_WEBHOOK_SECRET)) {
        throw new AppError(401, "INVALID_SIGNATURE", "Invalid GitHub webhook signature");
      }

      const eventType = req.header("x-github-event");
      if (eventType === "pull_request") {
        const prPayload = req.body?.pull_request;
        const repoFullName = req.body?.repository?.full_name;
        if (prPayload && repoFullName) {
          const pr = await upsertPullRequestFromWebhook({
            repositoryFullName: repoFullName,
            prNumber: prPayload.number,
            title: prPayload.title,
            author: prPayload.user?.login ?? "unknown",
            headSha: prPayload.head?.sha ?? "HEAD",
            baseSha: prPayload.base?.sha ?? "main",
            branch: prPayload.head?.ref ?? "fix",
            changedFiles: req.body?.changed_files ?? [],
            state: prPayload.merged ? "merged" : prPayload.state === "closed" ? "closed" : "open",
            htmlUrl: prPayload.html_url,
          });
          if (pr) {
            await queueManager.enqueue(
              "pr-verify",
              "verify-pr",
              { pullRequestId: pr._id.toString() },
              { deduplicationKey: `pr:${pr._id.toString()}:${pr.headSha}` }
            );
          }
        }
      }

      res.status(202).json({ accepted: true, eventType });
    })
  );

  // ---------------------------------------------------------------------------
  // Telemetry Ingestion
  // ---------------------------------------------------------------------------
  async function authorizeTelemetryIngest(req: AuthenticatedRequest, projectIds: string[]) {
    const ingestKey = req.header("x-causalloop-key");
    if (ingestKey) {
      const matched = await ProjectModel.findOne({ ingestKey }).lean();
      if (!matched) {
        throw new AppError(401, "INVALID_INGEST_KEY", "Invalid x-causalloop-key");
      }
      if (!projectIds.every((id) => id === matched._id.toString())) {
        throw new AppError(403, "PROJECT_MISMATCH", "Ingest key does not match event projectId");
      }
      return;
    }

    // Otherwise require bearer auth + developer access on each project
    await new Promise<void>((resolve, reject) => {
      authenticate(req, {} as Response, (err) => (err ? reject(err) : resolve()));
    });
    for (const pid of projectIds) {
      await assertProjectAccess(req.user!.id, pid, "developer");
    }
  }

  router.post(
    "/telemetry/events",
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const event = telemetryEventSchema.parse(req.body);
      await authorizeTelemetryIngest(req, [event.projectId]);
      const immediate = req.query.sync === "true" || queueManager.getDriver() === "local";
      if (immediate) {
        const result = await processTelemetryEvents([event]);
        res.status(202).json({ accepted: true, ...result });
        return;
      }
      const queued = await queueManager.enqueue("telemetry-ingest", "ingest-batch", {
        events: [event],
      });
      res.status(202).json({ accepted: true, queued });
    })
  );

  router.post(
    "/telemetry/batch",
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { events } = telemetryBatchSchema.parse(req.body);
      const uniqueProjectIds = Array.from(new Set(events.map((e) => e.projectId)));
      await authorizeTelemetryIngest(req, uniqueProjectIds);

      if (req.query.sync === "true" || queueManager.getDriver() === "local") {
        const result = await processTelemetryEvents(events);
        res.status(202).json({ accepted: true, ...result });
        return;
      }

      const queued = await queueManager.enqueue("telemetry-ingest", "ingest-batch", {
        events,
      });
      res.status(202).json({ accepted: true, queued });
    })
  );

  // ---------------------------------------------------------------------------
  // Incidents & Reconstruction
  // ---------------------------------------------------------------------------
  router.get(
    "/projects/:id/incidents",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const { page, limit } = paginationSchema.parse(req.query);
      const status = req.query.status as string | undefined;
      const filter: Record<string, unknown> = {
        projectId: String(req.params.id),
        organizationId,
      };
      if (status) filter.status = status;

      const [items, total] = await Promise.all([
        IncidentModel.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        IncidentModel.countDocuments(filter),
      ]);
      res.json({ items, total, page, limit });
    })
  );

  router.post(
    "/projects/:id/incidents",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const incident = await IncidentModel.create({
        organizationId,
        projectId: String(req.params.id),
        title: String(req.body?.title ?? "Untitled Incident"),
        summary: String(req.body?.summary ?? ""),
        severity: req.body?.severity ?? "high",
        route: req.body?.route,
        traceIds: Array.isArray(req.body?.traceIds) ? req.body.traceIds : [],
        services: Array.isArray(req.body?.services) ? req.body.services : [],
      });
      res.status(201).json(incident.toObject());
    })
  );

  router.get(
    "/incidents/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const [hypotheses, replays, tests, events] = await Promise.all([
        HypothesisModel.find({ incidentId: incident._id }).sort({ confidenceScore: -1 }).lean(),
        ReplayRunModel.find({ incidentId: incident._id }).sort({ createdAt: -1 }).lean(),
        TestArtifactModel.find({ incidentId: incident._id }).sort({ createdAt: -1 }).lean(),
        TelemetryEventModel.find({
          projectId: incident.projectId,
          traceId: { $in: incident.traceIds },
        })
          .sort({ timestamp: 1 })
          .limit(100)
          .lean(),
      ]);

      res.json({
        incident: incident.toObject(),
        hypotheses,
        replays,
        tests,
        events,
      });
    })
  );

  router.get(
    "/incidents/:id/timeline",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const reconstruction = await reconstructIncidentFromDb(incident._id.toString());
      res.json(reconstruction);
    })
  );

  router.post(
    "/incidents/:id/investigate",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const result = await runAiInvestigation({
        incidentId: incident._id.toString(),
        userId: req.user!.id,
        geminiApiKeyOverride: req.header("x-gemini-api-key") || undefined,
      });
      res.json(result);
    })
  );

  // ---------------------------------------------------------------------------
  // Hypotheses
  // ---------------------------------------------------------------------------
  router.get(
    "/incidents/:id/hypotheses",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await HypothesisModel.find({ incidentId: incident._id })
        .sort({ confidenceScore: -1 })
        .lean();
      res.json({ items });
    })
  );

  router.post(
    "/incidents/:id/hypotheses",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const body = createHypothesisSchema.parse(req.body);
      const created = await HypothesisModel.create({
        organizationId: incident.organizationId,
        projectId: incident.projectId,
        incidentId: incident._id,
        ...body,
        source: "human",
      });
      res.status(201).json(created.toObject());
    })
  );

  router.patch(
    "/hypotheses/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const hyp = await HypothesisModel.findById(String(req.params.id));
      if (!hyp) throw new AppError(404, "HYPOTHESIS_NOT_FOUND", "Hypothesis not found");
      await assertOrgAccess(req.user!.id, hyp.organizationId.toString(), "developer");
      const body = updateHypothesisSchema.parse(req.body);
      Object.assign(hyp, body);
      await hyp.save();
      res.json(hyp.toObject());
    })
  );

  // ---------------------------------------------------------------------------
  // Replay Engine
  // ---------------------------------------------------------------------------
  router.post(
    "/incidents/:id/replay",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const body = replayRequestSchema.parse(req.body);
      const run = await executeIncidentReplay({
        incidentId: incident._id.toString(),
        userId: req.user!.id,
        ...body,
      });
      res.status(201).json(run);
    })
  );

  router.get(
    "/replays/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const run = await ReplayRunModel.findById(String(req.params.id)).lean();
      if (!run) throw new AppError(404, "REPLAY_NOT_FOUND", "Replay run not found");
      await assertOrgAccess(req.user!.id, run.organizationId.toString(), "viewer");
      res.json(run);
    })
  );

  router.get(
    "/incidents/:id/replays",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await ReplayRunModel.find({ incidentId: incident._id })
        .sort({ createdAt: -1 })
        .lean();
      res.json({ items });
    })
  );

  // ---------------------------------------------------------------------------
  // Regression Tests
  // ---------------------------------------------------------------------------
  router.post(
    "/incidents/:id/generate-tests",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { incident } = await assertIncidentAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const body = generateTestSchema.parse(req.body ?? {});
      const artifact = await generateRegressionTestForIncident({
        incidentId: incident._id.toString(),
        userId: req.user!.id,
        framework: body.framework,
        hypothesisId: body.hypothesisId,
        targetEndpoint: body.targetEndpoint,
      });
      res.status(201).json(artifact);
    })
  );

  router.get(
    "/projects/:id/tests",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await TestArtifactModel.find({
        projectId: String(req.params.id),
        organizationId,
      })
        .sort({ createdAt: -1 })
        .lean();
      res.json({ items });
    })
  );

  router.get(
    "/tests/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { test } = await assertTestArtifactAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      res.json(test.toObject());
    })
  );

  router.patch(
    "/tests/:id",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertTestArtifactAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const code = String(req.body?.code ?? "");
      if (!code) throw new AppError(400, "MISSING_CODE", "Test code is required");
      const updated = await updateTestArtifactCode({
        testId: String(req.params.id),
        code,
        userId: req.user!.id,
        organizationId,
      });
      res.json(updated);
    })
  );

  router.post(
    "/tests/:id/execute",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      await assertTestArtifactAccess(req.user!.id, String(req.params.id), "developer");
      const body = executeTestSchema.parse(req.body ?? {});
      const updated = await executeTestArtifact({
        testId: String(req.params.id),
        userId: req.user!.id,
        ...body,
      });
      res.json(updated);
    })
  );

  // ---------------------------------------------------------------------------
  // Pull Request Verification
  // ---------------------------------------------------------------------------
  router.get(
    "/projects/:id/pull-requests",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const items = await PullRequestModel.find({
        projectId: String(req.params.id),
        organizationId,
      })
        .sort({ createdAt: -1 })
        .lean();
      res.json({ items });
    })
  );

  router.post(
    "/projects/:id/pull-requests",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { organizationId } = await assertProjectAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const pr = await PullRequestModel.create({
        organizationId,
        projectId: String(req.params.id),
        repositoryId: req.body.repositoryId,
        prNumber: Number(req.body.prNumber ?? 1),
        title: String(req.body.title ?? "Fix production failure"),
        author: String(req.body.author ?? "developer"),
        headSha: String(req.body.headSha ?? "HEAD"),
        baseSha: String(req.body.baseSha ?? "main"),
        branch: String(req.body.branch ?? "fix/production-bug"),
        changedFiles: Array.isArray(req.body.changedFiles) ? req.body.changedFiles : [],
      });
      res.status(201).json(pr.toObject());
    })
  );

  router.post(
    "/pull-requests/:id/verify",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { pr } = await assertPullRequestAccess(
        req.user!.id,
        String(req.params.id),
        "developer"
      );
      const report = await verifyPullRequestFix({
        pullRequestId: pr._id.toString(),
        userId: req.user!.id,
        patchedAppPath: req.body?.patchedAppPath,
      });
      res.json(report);
    })
  );

  router.get(
    "/pull-requests/:id/report",
    authenticate,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const { pr } = await assertPullRequestAccess(
        req.user!.id,
        String(req.params.id),
        "viewer"
      );
      const report = await VerificationReportModel.findOne({ pullRequestId: pr._id })
        .sort({ createdAt: -1 })
        .lean();
      res.json({ report });
    })
  );

  return router;
}

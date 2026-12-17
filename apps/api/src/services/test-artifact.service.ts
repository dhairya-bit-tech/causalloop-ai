import { getEnv, type TestFramework } from "@causalloop/shared";
import { synthesizeRegressionTest, validateTestSyntax } from "@causalloop/test-generator";
import {
  HypothesisModel,
  IncidentModel,
  RepositoryModel,
  TelemetryEventModel,
  TestArtifactModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog, recordUsage } from "./audit.service.js";
import { emitProjectEvent } from "./telemetry.service.js";

function inferFailureCategory(incidentTitle: string, route?: string) {
  const text = `${incidentTitle} ${route ?? ""}`.toLowerCase();
  if (text.includes("timeout") || text.includes("query")) return "db_timeout" as const;
  if (text.includes("payment") || text.includes("idempoten") || text.includes("duplicate"))
    return "idempotency" as const;
  if (text.includes("race") || text.includes("reserve") || text.includes("concurrent"))
    return "race_condition" as const;
  if (text.includes("invoice") || text.includes("contract")) return "contract_mismatch" as const;
  if (text.includes("webhook") || text.includes("retry")) return "retry_storm" as const;
  return "generic" as const;
}

export async function generateRegressionTestForIncident(params: {
  incidentId: string;
  userId?: string;
  framework: TestFramework;
  hypothesisId?: string;
  targetEndpoint?: string;
}) {
  const incident = await IncidentModel.findById(params.incidentId);
  if (!incident) {
    throw new AppError(404, "INCIDENT_NOT_FOUND", "Incident not found");
  }

  const firstReq = await TelemetryEventModel.findOne({
    projectId: incident.projectId,
    traceId: { $in: incident.traceIds },
    type: "http_request",
  }).lean();

  const route = params.targetEndpoint ?? incident.route ?? firstReq?.route ?? "/api/orders/query";
  const method = firstReq?.method ?? (route.includes("/invoices") ? "GET" : "POST");
  const category = inferFailureCategory(`${incident.title} ${incident.summary}`, route);

  const candidate = synthesizeRegressionTest({
    incidentId: incident._id.toString(),
    title: incident.title,
    framework: params.framework,
    method,
    route,
    failureCategory: category,
    expectedStatus: 200,
  });

  const artifact = await TestArtifactModel.create({
    organizationId: incident.organizationId,
    projectId: incident.projectId,
    incidentId: incident._id,
    hypothesisId: params.hypothesisId,
    framework: candidate.framework,
    fileName: candidate.fileName,
    code: candidate.code,
    syntaxValid: candidate.syntaxValid,
    syntaxDiagnostics: candidate.syntaxDiagnostics,
    generationSource: candidate.generationSource,
    validationStatus: candidate.validationStatus,
  });

  await recordUsage({
    organizationId: incident.organizationId.toString(),
    projectId: incident.projectId.toString(),
    metric: "tests_generated",
  });

  if (params.userId) {
    await recordAuditLog({
      organizationId: incident.organizationId.toString(),
      actorUserId: params.userId,
      action: "test.generate",
      resourceType: "test_artifact",
      resourceId: artifact._id.toString(),
    });
  }

  return artifact.toObject();
}

export async function updateTestArtifactCode(params: {
  testId: string;
  code: string;
  userId: string;
  organizationId: string;
}) {
  const test = await TestArtifactModel.findById(params.testId);
  if (!test) {
    throw new AppError(404, "TEST_NOT_FOUND", "Test artifact not found");
  }

  const syntax = validateTestSyntax(params.code, test.fileName);
  test.code = params.code;
  test.syntaxValid = syntax.valid;
  test.syntaxDiagnostics = syntax.diagnostics;
  test.validationStatus = syntax.valid ? "candidate" : "syntax_invalid";
  await test.save();

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    action: "test.update",
    resourceType: "test_artifact",
    resourceId: test._id.toString(),
  });

  return test.toObject();
}

export async function executeTestArtifact(params: {
  testId: string;
  userId?: string;
  targetMode: "original" | "patched" | "both";
  originalPath?: string;
  patchedPath?: string;
  codeOverride?: string;
}) {
  const test = await TestArtifactModel.findById(params.testId);
  if (!test) {
    throw new AppError(404, "TEST_NOT_FOUND", "Test artifact not found");
  }

  const codeToRun = params.codeOverride ?? test.code;
  const syntax = validateTestSyntax(codeToRun, test.fileName);
  if (!syntax.valid) {
    throw new AppError(400, "INVALID_TEST_SYNTAX", "Test contains syntax errors", syntax.diagnostics);
  }

  const repo = await RepositoryModel.findOne({ projectId: test.projectId }).lean();
  const resolvedOriginal = params.originalPath ?? repo?.localPath;
  if (!resolvedOriginal) {
    throw new AppError(
      422,
      "EXECUTION_SOURCE_REQUIRED",
      "A local repository path is required to execute regression tests."
    );
  }
  const resolvedPatched = params.patchedPath ?? `${resolvedOriginal}/patched`;

  const env = getEnv();
  let res: Response;
  try {
    res = await fetch(`${env.REPLAY_RUNNER_URL}/execute-test`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-replay-token": env.REPLAY_INTERNAL_TOKEN,
      },
      body: JSON.stringify({
        fileName: test.fileName,
        code: codeToRun,
        targetMode: params.targetMode,
        originalPath: resolvedOriginal,
        patchedPath: resolvedPatched,
      }),
    });
  } catch (err) {
    throw new AppError(
      503,
      "REPLAY_RUNNER_UNAVAILABLE",
      `Isolated test runner is unreachable at ${env.REPLAY_RUNNER_URL}. Run the replay-runner service locally or via Docker Compose to execute tests in a sandbox.`,
      { cause: err instanceof Error ? err.message : String(err) }
    );
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new AppError(502, "TEST_EXECUTION_ERROR", `Runner returned ${res.status}: ${errText}`);
  }

  const execResult = (await res.json()) as {
    originalPassed: boolean;
    patchedPassed: boolean;
    originalOutput: string;
    patchedOutput: string;
    durationMs: number;
  };

  test.executionHistory.push({
    executedAt: new Date(),
    ...execResult,
  });

  // A generated test is validated ONLY if original fails AND patched passes
  if (params.targetMode === "both") {
    test.validationStatus =
      !execResult.originalPassed && execResult.patchedPassed
        ? "validated"
        : "failed_validation";
  }

  await test.save();

  if (test.validationStatus === "validated") {
    await IncidentModel.updateOne(
      { _id: test.incidentId, status: { $in: ["open", "investigating", "reproduced"] } },
      { status: "resolved", resolvedAt: new Date() }
    );
    if (test.hypothesisId) {
      await HypothesisModel.updateOne(
        { _id: test.hypothesisId },
        { status: "reproduced" }
      );
    }
  }

  if (params.userId) {
    await recordAuditLog({
      organizationId: test.organizationId.toString(),
      actorUserId: params.userId,
      action: "test.execute",
      resourceType: "test_artifact",
      resourceId: test._id.toString(),
      metadata: {
        validationStatus: test.validationStatus,
        originalPassed: execResult.originalPassed,
        patchedPassed: execResult.patchedPassed,
      },
    });
  }

  emitProjectEvent(test.projectId.toString(), "test:executed", {
    testId: test._id.toString(),
    incidentId: test.incidentId.toString(),
    validationStatus: test.validationStatus,
  });

  return test.toObject();
}

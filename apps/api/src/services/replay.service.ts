import {
  createObjectStorage,
  getEnv,
  type FailureInjectionConfig,
  type ReplayExecutionResult,
} from "@causalloop/shared";
import {
  HypothesisModel,
  IncidentModel,
  ReplayRunModel,
  ReplayScenarioModel,
  RepositoryModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog, recordUsage } from "./audit.service.js";
import { emitProjectEvent } from "./telemetry.service.js";

export interface ReplayTriggerInput {
  incidentId: string;
  userId?: string;
  commitSha: string;
  targetMode: "original" | "patched" | "compare";
  localAppPath?: string;
  patchedAppPath?: string;
  requests: Array<{
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
    expectedStatus?: number;
  }>;
  failureInjections: FailureInjectionConfig[];
  envOverrides?: Record<string, string>;
  seed?: number;
  fixedTimestampIso?: string;
  timeoutMs: number;
}

async function callReplayRunner(payload: {
  appPath: string;
  requests: ReplayTriggerInput["requests"];
  failureInjections: FailureInjectionConfig[];
  envOverrides?: Record<string, string>;
  seed?: number;
  fixedTimestampIso?: string;
  timeoutMs: number;
}): Promise<ReplayExecutionResult> {
  const env = getEnv();
  let res: Response;
  try {
    res = await fetch(`${env.REPLAY_RUNNER_URL}/execute-replay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-replay-token": env.REPLAY_INTERNAL_TOKEN,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new AppError(
      503,
      "REPLAY_RUNNER_UNAVAILABLE",
      `Isolated replay runner is unreachable at ${env.REPLAY_RUNNER_URL}. Run the replay-runner service locally or via Docker Compose for sandboxed execution.`,
      { cause: err instanceof Error ? err.message : String(err) }
    );
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new AppError(
      502,
      "REPLAY_RUNNER_ERROR",
      `Replay runner returned ${res.status}: ${errText}`
    );
  }

  return (await res.json()) as ReplayExecutionResult;
}

export async function executeIncidentReplay(input: ReplayTriggerInput) {
  const incident = await IncidentModel.findById(input.incidentId);
  if (!incident) {
    throw new AppError(404, "INCIDENT_NOT_FOUND", "Incident not found");
  }

  const repo = await RepositoryModel.findOne({ projectId: incident.projectId }).lean();
  const resolvedOriginalPath = input.localAppPath ?? repo?.localPath;
  if (!resolvedOriginalPath) {
    throw new AppError(
      422,
      "REPLAY_SOURCE_REQUIRED",
      "A connected repository localPath or localAppPath is required for isolated replay execution."
    );
  }

  const scenario = await ReplayScenarioModel.create({
    organizationId: incident.organizationId,
    projectId: incident.projectId,
    incidentId: incident._id,
    repositoryId: repo?._id,
    commitSha: input.commitSha,
    requests: input.requests,
    failureInjections: input.failureInjections,
    envOverrides: input.envOverrides,
    seed: input.seed,
    fixedTimestampIso: input.fixedTimestampIso,
    timeoutMs: input.timeoutMs,
  });

  const run = await ReplayRunModel.create({
    organizationId: incident.organizationId,
    projectId: incident.projectId,
    incidentId: incident._id,
    scenarioId: scenario._id,
    targetMode: input.targetMode,
    status: "running",
    startedAt: new Date(),
  });

  try {
    let originalResult: ReplayExecutionResult | undefined;
    let patchedResult: ReplayExecutionResult | undefined;

    if (input.targetMode === "original" || input.targetMode === "compare") {
      originalResult = await callReplayRunner({
        appPath: resolvedOriginalPath,
        requests: input.requests,
        failureInjections: input.failureInjections,
        envOverrides: input.envOverrides,
        seed: input.seed,
        fixedTimestampIso: input.fixedTimestampIso,
        timeoutMs: input.timeoutMs,
      });
    }

    if (input.targetMode === "patched" || input.targetMode === "compare") {
      const patchedPath =
        input.patchedAppPath ?? `${resolvedOriginalPath}/patched`;
      patchedResult = await callReplayRunner({
        appPath: patchedPath,
        requests: input.requests,
        failureInjections: input.failureInjections,
        envOverrides: input.envOverrides,
        seed: input.seed,
        fixedTimestampIso: input.fixedTimestampIso,
        timeoutMs: input.timeoutMs,
      });
    }

    let comparisonSummary: {
      originalReproduced: boolean;
      patchedResolved: boolean;
      verdict: "verified_fix" | "still_failing" | "not_reproduced" | "inconclusive";
    } | undefined;

    if (originalResult && patchedResult) {
      const originalReproduced = originalResult.reproducedFailure;
      const patchedResolved =
        !patchedResult.reproducedFailure &&
        (patchedResult.status === "success" ||
          patchedResult.httpResponses.every((r) => r.statusCode < 500));
      const verdict =
        originalReproduced && patchedResolved
          ? "verified_fix"
          : originalReproduced && !patchedResolved
            ? "still_failing"
            : !originalReproduced
              ? "not_reproduced"
              : "inconclusive";
      comparisonSummary = { originalReproduced, patchedResolved, verdict };
    }

    const env = getEnv();
    const storage = createObjectStorage({
      driver: env.OBJECT_STORAGE_DRIVER,
      localDir: env.OBJECT_STORAGE_LOCAL_DIR,
    });
    const artifactKey = `replays/${incident.projectId.toString()}/${run._id.toString()}.json`;
    await storage.putObject(
      artifactKey,
      JSON.stringify({ scenario: scenario.toObject(), originalResult, patchedResult, comparisonSummary }, null, 2)
    );

    run.originalResult = originalResult;
    run.patchedResult = patchedResult;
    run.comparisonSummary = comparisonSummary;
    run.artifactKey = artifactKey;
    run.status = "completed";
    run.completedAt = new Date();
    await run.save();

    if (originalResult?.reproducedFailure) {
      incident.status = "reproduced";
      await incident.save();
      await HypothesisModel.updateMany(
        { incidentId: incident._id, status: { $in: ["proposed", "investigating"] } },
        { status: "reproduced" }
      );
    }

    await recordUsage({
      organizationId: incident.organizationId.toString(),
      projectId: incident.projectId.toString(),
      metric: "replay_runs",
    });

    if (input.userId) {
      await recordAuditLog({
        organizationId: incident.organizationId.toString(),
        actorUserId: input.userId,
        action: "replay.execute",
        resourceType: "replay_run",
        resourceId: run._id.toString(),
        metadata: {
          targetMode: input.targetMode,
          reproducedFailure: originalResult?.reproducedFailure,
        },
      });
    }

    emitProjectEvent(incident.projectId.toString(), "replay:completed", {
      incidentId: incident._id.toString(),
      replayRunId: run._id.toString(),
      reproducedFailure: originalResult?.reproducedFailure,
      comparisonSummary,
    });

    return run.toObject();
  } catch (err) {
    run.status = "failed";
    run.completedAt = new Date();
    await run.save();
    throw err;
  }
}

import { GeminiNotConfiguredError, InvestigationOrchestrator } from "@causalloop/ai-engine";
import { getEnv, type TelemetryEventInput } from "@causalloop/shared";
import {
  HypothesisModel,
  IncidentModel,
  RepositoryModel,
  TelemetryEventModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog, recordUsage } from "./audit.service.js";
import { extractRelevantCodeSnippets } from "./github.service.js";
import { emitProjectEvent, reconstructIncidentFromDb } from "./telemetry.service.js";

export async function runAiInvestigation(params: {
  incidentId: string;
  userId?: string;
  geminiApiKeyOverride?: string;
}) {
  const incident = await IncidentModel.findById(params.incidentId);
  if (!incident) {
    throw new AppError(404, "INCIDENT_NOT_FOUND", "Incident not found");
  }

  const env = getEnv();
  const apiKey = params.geminiApiKeyOverride || env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new AppError(
      422,
      "GEMINI_NOT_CONFIGURED",
      "GEMINI_API_KEY is not configured. Add a valid Gemini API key in environment settings to run AI root-cause investigation."
    );
  }

  const reconstruction =
    incident.reconstruction ?? (await reconstructIncidentFromDb(incident._id.toString()));

  const rawEvents = await TelemetryEventModel.find({
    projectId: incident.projectId,
    traceId: { $in: incident.traceIds },
  })
    .sort({ timestamp: 1 })
    .limit(60)
    .lean();

  const events: TelemetryEventInput[] = rawEvents.map((e) => ({
    eventId: e.eventId,
    projectId: e.projectId.toString(),
    traceId: e.traceId,
    spanId: e.spanId,
    parentSpanId: e.parentSpanId,
    service: e.service,
    version: e.version,
    environment: e.environment,
    type: e.type,
    timestamp: e.timestamp.toISOString(),
    durationMs: e.durationMs,
    statusCode: e.statusCode,
    method: e.method,
    route: e.route,
    errorName: e.errorName,
    errorMessage: e.errorMessage,
    stackTrace: e.stackTrace,
    dbSystem: e.dbSystem,
    dbOperation: e.dbOperation,
    dbCollection: e.dbCollection,
  }));

  const codeSnippets = await extractRelevantCodeSnippets(
    incident.projectId.toString(),
    incident.organizationId.toString(),
    incident.route
  );

  const repo = await RepositoryModel.findOne({ projectId: incident.projectId }).lean();

  let result;
  try {
    const orchestrator = new InvestigationOrchestrator({
      apiKey,
      model: env.GEMINI_MODEL,
    });
    result = await orchestrator.investigate({
      incidentId: incident._id.toString(),
      title: incident.title,
      events,
      reconstruction,
      codeSnippets,
      repositoryMetadata: repo
        ? { fullName: repo.fullName, defaultBranch: repo.defaultBranch }
        : undefined,
    });
  } catch (err) {
    if (err instanceof GeminiNotConfiguredError) {
      throw new AppError(422, "GEMINI_NOT_CONFIGURED", err.message);
    }
    throw new AppError(
      502,
      "AI_INVESTIGATION_FAILED",
      err instanceof Error ? err.message : "Gemini investigation failed"
    );
  }

  const savedHypotheses = [];
  for (const h of result.hypotheses) {
    const doc = await HypothesisModel.create({
      organizationId: incident.organizationId,
      projectId: incident.projectId,
      incidentId: incident._id,
      description: h.description,
      supportingEvidence: h.supportingEvidence,
      contradictoryEvidence: h.contradictoryEvidence,
      relevantFiles: h.relevantFiles,
      confidenceScore: h.confidenceScore,
      proposedExperiment: h.proposedExperiment,
      status: h.status === "supported" ? "investigating" : h.status,
      source: "ai",
      promptVersion: result.promptVersion,
      aiModel: result.model,
      grounded: h.grounded,
      validationWarnings: h.validationWarnings,
    });
    savedHypotheses.push(doc.toObject());
  }

  incident.status = "investigating";
  await incident.save();

  await recordUsage({
    organizationId: incident.organizationId.toString(),
    projectId: incident.projectId.toString(),
    metric: "ai_investigations",
  });

  if (params.userId) {
    await recordAuditLog({
      organizationId: incident.organizationId.toString(),
      actorUserId: params.userId,
      action: "incident.investigate",
      resourceType: "incident",
      resourceId: incident._id.toString(),
      metadata: { hypothesesCount: savedHypotheses.length, promptVersion: result.promptVersion },
    });
  }

  emitProjectEvent(incident.projectId.toString(), "incident:investigated", {
    incidentId: incident._id.toString(),
    hypothesesCount: savedHypotheses.length,
  });

  return {
    investigation: result,
    hypotheses: savedHypotheses,
  };
}
